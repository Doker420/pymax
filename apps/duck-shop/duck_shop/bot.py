"""Точка входа: long polling, роутеры, планировщик."""

from __future__ import annotations

import asyncio
import logging

from aiogram import Bot, Dispatcher, F
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.enums import ParseMode
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.types import Update

from . import texts
from .config import Config, ConfigError, ensure_db_dir, load_config, load_env_file
from .db import Database
from .handlers import admin as admin_handlers
from .handlers import client as client_handlers
from .handlers import manager as manager_handlers
from .jobs import run_scheduler

log = logging.getLogger(__name__)


class TestModeMiddleware:
    """TEST_MODE=1: бот виден только администраторам, остальным — заглушка."""

    __test__ = False  # чтобы pytest не пытался «собирать» класс как тест

    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.warned: set[int] = set()

    async def __call__(self, handler, event, data):
        if not self.cfg.test_mode:
            return await handler(event, data)

        user = getattr(event, "from_user", None)
        if user is None or user.id in self.cfg.admin_ids:
            return await handler(event, data)

        if user.id not in self.warned:
            self.warned.add(user.id)
            try:
                await event.bot.send_message(user.id, texts.TEST_MODE_TEXT)
            except Exception:  # noqa: BLE001 - пользователь мог не начинать диалог
                log.info("Не удалось предупредить %s о тестовом режиме", user.id)
        if hasattr(event, "answer") and event.__class__.__name__ == "CallbackQuery":
            try:
                await event.answer("Идёт тестирование", show_alert=True)
            except Exception:  # noqa: BLE001
                pass
        return None


class DedupMiddleware:
    """Защита от повторной доставки апдейтов (webhook retries / polling overlap)."""

    def __init__(self, db: Database) -> None:
        self.db = db

    async def __call__(self, handler, event, data):
        if isinstance(event, Update):
            fresh = await self.db.mark_update_seen(event.update_id)
            if not fresh:
                log.debug("Дубликат апдейта %s пропущен", event.update_id)
                return None
        return await handler(event, data)


async def run(cfg: Config | None = None) -> None:
    cfg = cfg or load_config()
    logging.basicConfig(
        level=getattr(logging, cfg.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    ensure_db_dir(cfg.db_path)

    db = Database(cfg.db_path)
    await db.connect()

    session = None
    if cfg.api_base_url:
        session = AiohttpSession(api=TelegramAPIServer.from_base(cfg.api_base_url))
        log.info("Используется Bot API по адресу %s", cfg.api_base_url)
    bot = Bot(
        cfg.bot_token,
        session=session,
        default=DefaultBotProperties(parse_mode=ParseMode.HTML),
    )
    dp = Dispatcher(storage=MemoryStorage())
    dp.update.middleware(DedupMiddleware(db))
    gate = TestModeMiddleware(cfg)
    dp.message.middleware(gate)
    dp.callback_query.middleware(gate)

    # порядок важен: админка, затем чат менеджеров, затем клиенты
    dp.include_router(admin_handlers.build_router(db, cfg))
    dp.include_router(manager_handlers.build_router(db, cfg))
    dp.include_router(client_handlers.build_router(db, cfg))

    scheduler = asyncio.create_task(run_scheduler(bot, cfg, db))
    log.info(
        "Бот запущен. Чат менеджеров: %s, менеджеры: %s, админы: %s, TEST_MODE=%s",
        cfg.manager_chat_id,
        cfg.manager_ids,
        cfg.admin_ids,
        "вкл" if cfg.test_mode else "выкл",
    )
    try:
        await bot.delete_webhook(drop_pending_updates=False)
        await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())
    finally:
        scheduler.cancel()
        await db.close()
        await bot.session.close()


def main() -> None:
    load_env_file()
    try:
        asyncio.run(run())
    except ConfigError as exc:
        raise SystemExit(f"Ошибка конфигурации: {exc}") from exc
    except KeyboardInterrupt:  # pragma: no cover
        pass


if __name__ == "__main__":
    main()
