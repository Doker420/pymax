"""Админка в личке: проверка новичков, сброс лимита, блокировки, бэкап."""

from __future__ import annotations

import logging
import platform

import aiogram
from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, FSInputFile, Message

from .. import keyboards, nspk, texts
from ..config import Config
from ..db import Database
from ..domain import users as users_domain
from ..tools.backup import create_backup

log = logging.getLogger(__name__)


def _parse_id(message: Message) -> int | None:
    parts = (message.text or "").split()
    if len(parts) < 2 or not parts[1].strip().isdigit():
        return None
    return int(parts[1].strip())


async def _render_card(db: Database, cfg: Config, user_id: int) -> tuple[str, object] | None:
    snapshot = await users_domain.user_snapshot(db, user_id)
    if snapshot is None:
        return None
    usage = await users_domain.topup_usage(db, cfg, snapshot["user"])
    text = texts.admin_user_card(snapshot, usage, cfg)
    markup = keyboards.admin_user_actions(
        user_id,
        verified=usage["verified"],
        blocked=bool(snapshot["user"]["is_blocked"]),
    )
    return text, markup


def build_router(db: Database, cfg: Config) -> Router:
    router = Router(name="admin")
    admins = cfg.admin_ids
    router.message.filter(F.chat.type == "private", F.from_user.id.in_(admins))
    router.callback_query.filter(F.from_user.id.in_(admins))

    @router.message(Command("admin"))
    async def admin_help(message: Message) -> None:
        await message.answer(texts.ADMIN_HELP)

    @router.message(Command("user"))
    async def user_card(message: Message) -> None:
        user_id = _parse_id(message)
        if user_id is None:
            await message.answer("Использование: /user 812345678")
            return
        card = await _render_card(db, cfg, user_id)
        if card is None:
            await message.answer("Пользователь не найден (он ещё не запускал бота).")
            return
        text, markup = card
        await message.answer(text, reply_markup=markup)

    @router.message(Command("approve"))
    async def approve(message: Message) -> None:
        user_id = _parse_id(message)
        if user_id is None:
            await message.answer("Использование: /approve 812345678")
            return
        if await users_domain.user_snapshot(db, user_id) is None:
            await message.answer("Пользователь не найден.")
            return
        await users_domain.approve_topups(db, user_id, message.from_user.id)
        await message.answer(texts.admin_action_done(f"Пополнения открыты для {user_id}."))
        await _notify_user(message, user_id, "✅ Проверка пройдена — пополнение баланса доступно.")

    @router.message(Command("resetlimit"))
    async def reset_limit(message: Message) -> None:
        user_id = _parse_id(message)
        if user_id is None:
            await message.answer("Использование: /resetlimit 812345678")
            return
        if await users_domain.user_snapshot(db, user_id) is None:
            await message.answer("Пользователь не найден.")
            return
        await users_domain.reset_topup_limit(db, user_id, message.from_user.id)
        await message.answer(texts.admin_action_done(f"Лимит 24 ч сброшен для {user_id}."))
        await _notify_user(message, user_id, "✅ Лимит пополнений сброшен — можно пополнить снова.")

    @router.message(Command("block"))
    async def block(message: Message) -> None:
        user_id = _parse_id(message)
        if user_id is None:
            await message.answer("Использование: /block 812345678")
            return
        await users_domain.set_blocked(db, user_id, True, message.from_user.id)
        await message.answer(texts.admin_action_done(f"{user_id} заблокирован."))

    @router.message(Command("unblock"))
    async def unblock(message: Message) -> None:
        user_id = _parse_id(message)
        if user_id is None:
            await message.answer("Использование: /unblock 812345678")
            return
        await users_domain.set_blocked(db, user_id, False, message.from_user.id)
        await message.answer(texts.admin_action_done(f"{user_id} разблокирован."))

    @router.message(Command("backup"))
    async def backup(message: Message) -> None:
        chat_id = cfg.backup_chat_id or message.from_user.id
        await message.answer("📦 Собираю бэкап…")
        try:
            archive = create_backup()
        except Exception as exc:  # noqa: BLE001
            log.exception("Не удалось собрать бэкап")
            await message.answer(f"❌ Ошибка бэкапа: {exc}")
            return
        try:
            await message.bot.send_document(
                chat_id=chat_id,
                document=FSInputFile(archive, filename=archive.name),
                caption=f"🦆 Бэкап {archive.name}",
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("Не удалось отправить бэкап")
            await message.answer(f"❌ Не удалось отправить файл: {exc}")
            return
        if chat_id != message.from_user.id:
            await message.answer(texts.admin_action_done(f"Бэкап отправлен в {chat_id}."))

    @router.message(Command("diag"))
    async def diag(message: Message) -> None:
        users = await db.fetchone("SELECT COUNT(*) AS n FROM users")
        active = await db.fetchone(
            "SELECT COUNT(*) AS n FROM requests WHERE status IN "
            "('pending_review','in_review','awaiting_payment','payment_reported')"
        )
        rows = await db.fetchall(
            "SELECT status, COUNT(*) AS n FROM requests GROUP BY status ORDER BY n DESC"
        )
        await message.answer(
            texts.diag_report(
                cfg,
                users=users["n"],
                active=active["n"],
                by_status=[(r["status"], r["n"]) for r in rows],
                python_version=platform.python_version(),
                aiogram_version=aiogram.__version__,
            )
        )

    @router.message(Command("check"))
    async def check(message: Message) -> None:
        parts = (message.text or "").split(maxsplit=1)
        if len(parts) < 2 or not parts[1].strip():
            await message.answer("Использование: /check https://payment.platega.com?id=...")
            return
        url = parts[1].strip()
        try:
            normalized = nspk.validate_link(url, cfg.payment_domains)
        except nspk.LinkRejected as exc:
            await message.answer(
                f"❌ Ссылка не принята: {exc}\n\n"
                f"Домены в конфиге: <code>{', '.join(cfg.payment_domains)}</code>"
            )
            return
        await message.answer(
            f"✅ Ссылка принята · провайдер: <b>{nspk.provider_of(normalized)}</b>\n"
            f"<code>{normalized}</code>"
        )

    @router.callback_query(F.data.startswith("adm:"))
    async def admin_callback(cb: CallbackQuery) -> None:
        parts = (cb.data or "").split(":")
        if len(parts) < 3 or not parts[2].isdigit():
            await cb.answer()
            return
        action, user_id = parts[1], int(parts[2])

        if action == "approve":
            await users_domain.approve_topups(db, user_id, cb.from_user.id)
            await _notify_user(cb.message, user_id, "✅ Проверка пройдена — пополнение доступно.")
        elif action == "unverify":
            await users_domain.revoke_verification(db, user_id, cb.from_user.id)
        elif action == "reset":
            await users_domain.reset_topup_limit(db, user_id, cb.from_user.id)
            await _notify_user(cb.message, user_id, "✅ Лимит пополнений сброшен.")
        elif action == "block":
            await users_domain.set_blocked(db, user_id, True, cb.from_user.id)
        elif action == "unblock":
            await users_domain.set_blocked(db, user_id, False, cb.from_user.id)

        card = await _render_card(db, cfg, user_id)
        if card is None:
            await cb.answer("Пользователь не найден", show_alert=True)
            return
        text, markup = card
        try:
            await cb.message.edit_text(text, reply_markup=markup)
        except Exception:  # noqa: BLE001 - «message is not modified» и т.п.
            pass
        await cb.answer("Готово")

    return router


async def _notify_user(source, user_id: int, text: str) -> None:
    """Мягкое уведомление клиенту (не мешает работе, если он закрыл бота)."""
    try:
        await source.bot.send_message(chat_id=user_id, text=text)
    except Exception:  # noqa: BLE001
        log.info("Не удалось уведомить пользователя %s", user_id)
