"""Фоновые задачи: истечение заявок, напоминания менеджеру."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from . import texts, ui
from .config import Config
from .db import Database, utcnow
from .domain import requests as rq

log = logging.getLogger(__name__)

TICK_SECONDS = 20


def _age_minutes(iso_ts: str | None) -> int:
    if not iso_ts:
        return 0
    try:
        dt = datetime.fromisoformat(iso_ts)
    except ValueError:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, int((datetime.now(timezone.utc) - dt).total_seconds() // 60))


async def tick(bot, cfg: Config, db: Database) -> None:
    # 1. Истёкшие заявки: закрываем, уведомляем, гасим кнопку оплаты
    for row in await rq.expire_due(db):
        await ui.notify_client(bot, int(row["user_id"]), texts.client_expired(row))
        await ui.refresh_card(bot, cfg, db, int(row["id"]))
        await ui.expire_client_message(bot, db, row)

    # 1b. Таймер оплаты в сообщении клиента (каждые 5 минут)
    for row in await rq.due_countdown(db, interval_min=5):
        await ui.update_client_countdown(bot, db, row)

    # 2. Заявки, которые слишком долго ждут менеджера
    for row in await rq.due_reminders(db, cfg):
        await rq.mark_reminded(db, int(row["id"]))
        await ui.reply_to_manager(
            bot,
            cfg,
            row,
            f"⏰ Заявка #{row['id']} ждёт менеджера {_age_minutes(row['created_at'])} мин.",
        )

    # 3. Чистка журнала апдейтов (идемпотентность нужна только на коротком горизонте)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat(timespec="seconds")
    await db.execute("DELETE FROM processed_updates WHERE seen_at < ?", (cutoff,))


async def run_scheduler(bot, cfg: Config, db: Database) -> None:
    log.info("Планировщик запущен (tick=%ss)", TICK_SECONDS)
    while True:
        try:
            await tick(bot, cfg, db)
        except asyncio.CancelledError:  # pragma: no cover
            raise
        except Exception:  # noqa: BLE001 - планировщик не должен падать
            log.exception("Ошибка в планировщике")
        await asyncio.sleep(TICK_SECONDS)
