"""Хендлеры чата менеджеров: карточки заявок, выдача QR/ссылки, подтверждение оплаты."""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, ForceReply, Message

from .. import keyboards, nspk, texts, ui
from ..config import Config
from ..db import Database
from ..domain import catalog, requests as rq
from ..money import fmt_rub

log = logging.getLogger(__name__)

IMAGE_MIME = ("image/png", "image/jpeg", "image/jpg", "image/webp")


def _is_manager(cfg: Config, user_id: int) -> bool:
    return user_id in cfg.manager_ids


def _extract_details(message: Message) -> dict | None:
    """Достаёт QR-картинку или ссылку из сообщения менеджера."""
    if message.photo:
        return {"kind": "qr", "file_id": message.photo[-1].file_id, "url": None}
    if message.document and (message.document.mime_type or "") in IMAGE_MIME:
        return {"kind": "qr", "file_id": message.document.file_id, "url": None}
    text = message.text or message.caption or ""
    link = nspk.extract_link(text)
    if link:
        return {"kind": "nspk_link", "file_id": None, "url": link}
    return None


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


def build_router(db: Database, cfg: Config) -> Router:
    router = Router(name="manager")
    router.message.filter(F.chat.id == cfg.manager_chat_id)
    router.callback_query.filter(F.message.chat.id == cfg.manager_chat_id)

    # ---------- кнопки карточки ----------

    @router.callback_query(F.data.startswith("rq:"))
    async def card_action(cb: CallbackQuery) -> None:
        parts = (cb.data or "").split(":")
        if len(parts) < 3:
            await cb.answer()
            return
        if not _is_manager(cfg, cb.from_user.id):
            await cb.answer("Нет доступа", show_alert=True)
            return

        request_id = int(parts[1])
        action = parts[2]
        request = await rq.get_request(db, request_id)
        if request is None:
            await cb.answer("Заявка не найдена", show_alert=True)
            return

        if action == "take":
            try:
                request = await rq.accept(db, request_id, cb.from_user.id)
            except rq.InvalidTransition as exc:
                await cb.answer(str(exc), show_alert=True)
                return
            await ui.refresh_card(cb.bot, cfg, db, request_id)
            prompt_kwargs = dict(
                chat_id=request["chat_id"] or cfg.manager_chat_id,
                text=(
                    f"Ответьте на это сообщение QR-кодом или ссылкой на оплату "
                    f"(СБП, Platega, Roskassa, ParityPay) для заявки "
                    f"#{request_id} · {fmt_rub(request['amount_kop'])}"
                ),
                reply_to_message_id=request["card_message_id"],
                allow_sending_without_reply=True,
                reply_markup=ForceReply(
                    selective=True, input_field_placeholder="QR-фото или ссылка на оплату"
                ),
            )
            if cfg.manager_topic_id:
                prompt_kwargs["message_thread_id"] = cfg.manager_topic_id
            prompt = await cb.bot.send_message(**prompt_kwargs)
            await rq.set_prompt_message(db, request_id, prompt.message_id)
            await cb.answer("Заявка принята")
            return

        if action == "decline":
            await cb.message.edit_reply_markup(reply_markup=keyboards.decline_reasons(request_id))
            await cb.answer("Выберите причину")
            return

        if action == "back":
            await ui.refresh_card(cb.bot, cfg, db, request_id)
            await cb.answer()
            return

        if action == "dr" and len(parts) >= 4:
            code = parts[3]
            reason = keyboards.DECLINE_REASONS.get(code, "отклонена менеджером")
            try:
                request = await rq.decline(db, request_id, cb.from_user.id, reason)
            except rq.InvalidTransition as exc:
                await cb.answer(str(exc), show_alert=True)
                return
            await ui.refresh_card(cb.bot, cfg, db, request_id)
            await ui.notify_client(cb.bot, int(request["user_id"]), texts.client_declined(request))
            await ui.close_client_message(cb.bot, db, request, texts.client_declined(request))
            await cb.answer("Заявка отклонена")
            return

        if action == "paid":
            try:
                result = await rq.confirm_paid(db, request_id, cb.from_user.id)
            except catalog.OutOfStock:
                try:
                    request = await rq.mark_paid_no_stock(db, request_id, cb.from_user.id)
                except rq.InvalidTransition:
                    await cb.answer("Ключей всё ещё нет — пополните склад", show_alert=True)
                    return
                await ui.refresh_card(cb.bot, cfg, db, request_id)
                await ui.notify_client(
                    cb.bot, int(request["user_id"]), texts.client_paid_no_stock(request)
                )
                await cb.answer("Деньги приняты, товара нет — ждём склад", show_alert=True)
                await ui.reply_to_manager(
                    cb.bot, cfg, request,
                    f"⚠️ Заявка #{request_id}: оплата подтверждена, но ключей нет. "
                    "Пополните склад и нажмите «Выдать товар».",
                )
                return
            except rq.DomainError as exc:
                await cb.answer(str(exc), show_alert=True)
                return

            request = await rq.get_request(db, request_id)
            if request is not None:
                if result["kind"] == "topup":
                    await ui.notify_client(
                        cb.bot,
                        int(request["user_id"]),
                        texts.payment_confirmed_topup(result["amount_kop"], result["balance_kop"]),
                        markup=keyboards.main_menu(),
                    )
                else:
                    product = await rq.request_product(db, request)
                    title = product["title"] if product else "товар"
                    await ui.notify_client(
                        cb.bot,
                        int(request["user_id"]),
                        texts.payment_confirmed_purchase(title, result["payload"]),
                        markup=keyboards.main_menu(),
                    )
                await ui.close_client_message(
                    cb.bot, db, request, texts.paid_details_message(request)
                )
                await ui.refresh_card(cb.bot, cfg, db, request_id)
            await cb.answer("Оплата подтверждена")
            return

        if action == "nopay":
            try:
                request = await rq.mark_not_paid(db, request_id, cb.from_user.id)
            except rq.InvalidTransition as exc:
                await cb.answer(str(exc), show_alert=True)
                return
            await ui.refresh_card(cb.bot, cfg, db, request_id)
            await ui.notify_client(cb.bot, int(request["user_id"]), texts.client_nopay(request))
            await cb.answer("Отмечено: оплата не найдена")
            return

        if action == "revoke":
            try:
                request = await rq.revoke_details(db, request_id, cb.from_user.id)
            except rq.InvalidTransition as exc:
                await cb.answer(str(exc), show_alert=True)
                return
            await ui.refresh_card(cb.bot, cfg, db, request_id)
            await ui.notify_client(cb.bot, int(request["user_id"]), texts.client_revoked(request))
            await ui.close_client_message(cb.bot, db, request, texts.client_revoked(request))
            await cb.answer("Ссылка отозвана")
            return

        if action == "nudge":
            await ui.reply_to_manager(
                cb.bot, cfg, request, f"⏰ Напоминание: заявка #{request_id} ждёт ссылку."
            )
            await cb.answer("Напомнили")
            return

        if action == "history":
            rows = await rq.list_for_user(db, int(request["user_id"]), limit=10)
            await cb.message.answer(texts.my_requests(rows))
            await cb.answer()
            return

        await cb.answer()

    # ---------- менеджер отвечает на карточку QR/ссылкой ----------

    # реплай на карточку, фото QR или сообщение со ссылкой (команды сюда не попадают)
    @router.message(F.reply_to_message | F.photo | F.document | F.text.regexp(r"https?://"))
    async def manager_reply(message: Message) -> None:
        if not _is_manager(cfg, message.from_user.id):
            return

        details = _extract_details(message)

        request = None
        if message.reply_to_message is not None:
            request = await rq.find_by_message(
                db, message.chat.id, message.reply_to_message.message_id
            )
        if request is None:
            if details is None:
                return  # обычная переписка в чате — не мешаем
            awaiting = await rq.list_awaiting_details(db, limit=2)
            if len(awaiting) != 1:
                await message.reply(
                    "⚠️ Не понял, к какой заявке относится эта ссылка.\n"
                    "Ответьте на карточку заявки (или на вопрос «пришлите ссылку»)."
                )
                return
            request = awaiting[0]

        if details is None:
            await message.reply(
                "Пришлите QR-картинку (фото/документ) или платёжную ссылку "
                f"({', '.join(cfg.payment_domains)}) ответом на карточку."
            )
            return

        amount_hint = None
        if details["kind"] == "nspk_link":
            try:
                details["url"] = nspk.validate_link(details["url"] or "", cfg.payment_domains)
            except nspk.LinkRejected as exc:
                await message.reply(f"❌ {exc}. Ссылка не отправлена клиенту.")
                return
            amount_hint = nspk.amount_hint(details["url"])
            if amount_hint and amount_hint != int(request["amount_kop"]):
                await message.reply(
                    f"❌ Сумма в ссылке {fmt_rub(amount_hint)} не совпадает с заявкой "
                    f"{fmt_rub(request['amount_kop'])}. Проверьте ссылку."
                )
                return

        try:
            request, saved = await rq.attach_details(
                db,
                cfg,
                int(request["id"]),
                kind=details["kind"],
                file_id=details["file_id"],
                url=details["url"],
                actor_tg_id=message.from_user.id,
                amount_hint_kop=amount_hint,
            )
        except rq.InvalidTransition as exc:
            await message.reply(f"❌ {exc}")
            return

        try:
            await ui.send_details_to_client(message.bot, cfg, db, int(request["id"]))
        except ui.ClientUnreachable as exc:
            await message.reply(f"⚠️ Не удалось отправить клиенту: {exc}")
        await ui.refresh_card(message.bot, cfg, db, int(request["id"]))
        hint = ""
        if message.reply_to_message is None:
            hint = " (заявка определена автоматически)"
        await message.reply(
            f"✅ Ссылка по заявке #{request['id']} отправлена клиенту. Ждём оплату.{hint}"
        )

    # ---------- команды ----------

    @router.message(Command("queue"))
    async def queue(message: Message) -> None:
        if not _is_manager(cfg, message.from_user.id):
            return
        rows = await rq.list_active(db)
        if not rows:
            await message.answer("Очередь пуста ✅")
            return
        lines = ["📋 <b>Активные заявки</b>", ""]
        for row in rows:
            age = _age_minutes(row["created_at"])
            lines.append(
                f"#{row['id']} · {row['kind']} · {fmt_rub(row['amount_kop'])} · "
                f"{rq.STATUS_LABELS.get(row['status'], row['status'])} · {age} мин"
            )
        await message.answer("\n".join(lines))

    @router.message(Command("find"))
    async def find(message: Message) -> None:
        if not _is_manager(cfg, message.from_user.id):
            return
        parts = (message.text or "").split()
        if len(parts) < 2 or not parts[1].isdigit():
            await message.answer("Использование: /find 1042")
            return
        request = await rq.get_request(db, int(parts[1]))
        if request is None:
            await message.answer("Заявка не найдена")
            return
        user = await rq.get_user(db, int(request["user_id"]))
        product = await rq.request_product(db, request)
        balance = await rq.get_balance(db, int(request["user_id"]))
        orders = await rq.get_orders_count(db, int(request["user_id"]))
        if user is None:
            await message.answer("Клиент не найден")
            return
        await message.answer(texts.manager_card(request, user, product, balance, orders))

    @router.message(Command("stats"))
    async def stats(message: Message) -> None:
        if not _is_manager(cfg, message.from_user.id):
            return
        data = await rq.stats_today(db)
        if not data:
            await message.answer("Сегодня заявок ещё не было.")
            return
        lines = ["📊 <b>Статистика за сегодня</b>", ""]
        for status, count in sorted(data.items()):
            lines.append(f"{rq.STATUS_LABELS.get(status, status)}: <b>{count}</b>")
        await message.answer("\n".join(lines))

    @router.message(Command("help"))
    async def manager_help(message: Message) -> None:
        if not _is_manager(cfg, message.from_user.id):
            return
        await message.answer(
            "🛠 <b>Памятка менеджера</b>\n\n"
            "1. Заявка приходит карточкой: <b>Принять</b> → ответьте на карточку QR или ссылкой СБП.\n"
            "2. Клиент нажимает «Я оплатил» — карточка подсвечивается.\n"
            "3. Сверьте поступление в банке: сумма и время. Совпало → <b>Оплата пришла</b>.\n"
            "4. Нет денег → <b>Не пришло</b> (клиент получит сообщение).\n"
            "5. Неверная ссылка → <b>Отозвать ссылку</b> и прислать новую.\n\n"
            "Команды: /queue — очередь, /find 1042 — заявка, /stats — статистика за день.\n\n"
            "⚠️ Подтверждайте оплату только после сверки с выпиской. Товар выдаётся автоматически."
        )

    return router
