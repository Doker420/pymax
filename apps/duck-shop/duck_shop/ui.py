"""Отправка и обновление сообщений: карточка менеджера, сообщения клиенту."""

from __future__ import annotations

import logging

from aiogram.exceptions import TelegramBadRequest, TelegramForbiddenError, TelegramRetryAfter
from aiogram.types import InlineKeyboardMarkup

from . import nspk, texts
from .config import Config
from .db import Database
from .domain import requests as rq
from .keyboards import completed_card_keyboard, details_keyboard, manager_card_keyboard

log = logging.getLogger(__name__)


class ClientUnreachable(RuntimeError):
    """Клиент заблокировал бота или удалил чат."""


async def _card_context(db: Database, request_id: int):
    request = await rq.get_request(db, request_id)
    if request is None:
        return None, None, None, 0, 0
    user = await rq.get_user(db, int(request["user_id"]))
    product = await rq.request_product(db, request)
    balance = await rq.get_balance(db, int(request["user_id"]))
    orders = await rq.get_orders_count(db, int(request["user_id"]))
    return request, user, product, balance, orders


def _card_text(request, user, product, balance: int, orders: int, details) -> str:
    text = texts.manager_card(request, user, product, balance, orders)
    provider = nspk.provider_of(details["url"]) if details is not None else None
    extra = texts.manager_card_with_details(request, details, provider)
    if extra:
        text = f"{text}\n{extra}"
    return text


async def post_card(bot, cfg: Config, db: Database, request_id: int) -> None:
    request, user, product, balance, orders = await _card_context(db, request_id)
    if request is None or user is None:
        log.warning("post_card: заявка %s не найдена", request_id)
        return
    details = await rq.latest_details(db, request_id)
    text = _card_text(request, user, product, balance, orders, details)
    markup = manager_card_keyboard(request, has_details=details is not None)
    kwargs = {"chat_id": cfg.manager_chat_id, "text": text, "reply_markup": markup}
    if cfg.manager_topic_id:
        kwargs["message_thread_id"] = cfg.manager_topic_id
    try:
        message = await bot.send_message(**kwargs)
    except (TelegramForbiddenError, TelegramBadRequest) as exc:
        log.error("Не удалось отправить карточку в чат менеджеров: %s", exc)
        return
    await rq.set_card_message(db, request_id, message.chat.id, message.message_id)


async def refresh_card(bot, cfg: Config, db: Database, request_id: int) -> None:
    request, user, product, balance, orders = await _card_context(db, request_id)
    if request is None or not request["card_message_id"]:
        return
    details = await rq.latest_details(db, request_id)
    text = _card_text(request, user, product, balance, orders, details)
    if request["status"] == rq.COMPLETED:
        markup: InlineKeyboardMarkup | None = completed_card_keyboard(request_id)
    else:
        markup = manager_card_keyboard(request, has_details=details is not None)
    try:
        await bot.edit_message_text(
            chat_id=request["chat_id"],
            message_id=request["card_message_id"],
            text=text,
            reply_markup=markup,
        )
    except TelegramBadRequest as exc:
        if "message is not modified" in str(exc).lower():
            return
        log.warning("Не удалось обновить карточку #%s: %s", request_id, exc)


async def send_details_to_client(
    bot, cfg: Config, db: Database, request_id: int
) -> None:
    request, user, product, _, _ = await _card_context(db, request_id)
    if request is None or user is None:
        return
    details = await rq.latest_details(db, request_id)
    if details is None:
        return
    provider = nspk.provider_of(details["url"]) if details["kind"] == "nspk_link" else None
    text = texts.details_message(request, product, provider)
    markup = details_keyboard(
        request_id,
        details["url"] if details["kind"] == "nspk_link" else None,
        provider=provider,
    )
    try:
        if details["kind"] == "qr" and details["file_id"]:
            message = await bot.send_photo(
                chat_id=user["tg_id"],
                photo=details["file_id"],
                caption=text,
                reply_markup=markup,
            )
        else:
            message = await bot.send_message(chat_id=user["tg_id"], text=text, reply_markup=markup)
    except TelegramForbiddenError as exc:
        raise ClientUnreachable(f"клиент {user['tg_id']} заблокировал бота") from exc
    except TelegramRetryAfter as exc:
        raise ClientUnreachable(f"слишком часто, retry after {exc.retry_after}") from exc
    await rq.set_client_message(db, request_id, message.message_id)


async def _edit_client_message(bot, chat_id: int, message_id: int, text: str, markup) -> bool:
    """Правит сообщение клиента: текст или подпись к QR-картинке."""
    try:
        await bot.edit_message_text(
            chat_id=chat_id, message_id=message_id, text=text, reply_markup=markup
        )
        return True
    except TelegramBadRequest as exc:
        message_text = str(exc).lower()
        if "message is not modified" in message_text:
            return True
        if "no text" in message_text or "caption" in message_text:
            try:
                await bot.edit_message_caption(
                    chat_id=chat_id, message_id=message_id, caption=text, reply_markup=markup
                )
                return True
            except TelegramBadRequest:
                return False
        return False


async def update_client_countdown(bot, db: Database, request) -> None:
    """Обновляет таймер в сообщении клиента (раз в 5 минут)."""
    message_id = request["client_message_id"]
    if not message_id:
        return
    request = await rq.get_request(db, int(request["id"]))
    if request is None:
        return
    product = await rq.request_product(db, request)
    details = await rq.latest_details(db, int(request["id"]))
    url = details["url"] if details is not None and details["kind"] == "nspk_link" else None
    await _edit_client_message(
        bot,
        int(request["user_id"]),
        int(message_id),
        texts.details_message(request, product, nspk.provider_of(url) if url else None),
        details_keyboard(int(request["id"]), url, provider=nspk.provider_of(url) if url else None),
    )
    await rq.mark_countdown_edited(db, int(request["id"]))


async def expire_client_message(bot, db: Database, request) -> None:
    message_id = request["client_message_id"]
    if not message_id:
        return
    await _edit_client_message(
        bot,
        int(request["user_id"]),
        int(message_id),
        texts.expired_details_message(request),
        details_keyboard(int(request["id"]), None, alive=False),
    )


async def close_client_message(bot, db: Database, request, text: str) -> None:
    message_id = request["client_message_id"]
    if not message_id:
        return
    await _edit_client_message(
        bot, int(request["user_id"]), int(message_id), text, None
    )


async def notify_client(bot, tg_id: int, text: str, markup=None) -> bool:
    try:
        await bot.send_message(chat_id=tg_id, text=text, reply_markup=markup)
        return True
    except TelegramForbiddenError:
        log.info("Клиент %s недоступен (заблокировал бота)", tg_id)
        return False
    except TelegramBadRequest as exc:
        log.warning("Не удалось написать клиенту %s: %s", tg_id, exc)
        return False


async def reply_to_manager(bot, cfg: Config, request, text: str) -> None:
    """Короткий ответ в чат менеджеров — ответом на карточку."""
    if not request["card_message_id"]:
        return
    try:
        await bot.send_message(
            chat_id=request["chat_id"] or cfg.manager_chat_id,
            text=text,
            reply_to_message_id=request["card_message_id"],
            allow_sending_without_reply=True,
        )
    except TelegramBadRequest as exc:
        log.warning("Не удалось ответить в чат менеджеров: %s", exc)


async def deliver_purchase(bot, cfg: Config, db: Database, user, result) -> None:
    """Выдаёт ключи клиенту (с разбивкой по лимиту сообщения) и шлёт алерты менеджеру."""
    blocks: list[str] = []
    for item in result["items"]:
        title = item["title"] if item["qty"] == 1 else f"{item['title']} ×{item['qty']}"
        keys = item["keys"]
        head = f"<b>{title}</b>"
        chunk_lines = []
        size = 0
        for key in keys:
            line = f"<code>{key}</code>"
            if size + len(line) > 3000:
                blocks.append(head + "\n" + "\n".join(chunk_lines))
                head = f"<b>{title}</b> (продолжение)"
                chunk_lines, size = [], 0
            chunk_lines.append(line)
            size += len(line) + 1
        blocks.append(head + "\n" + "\n".join(chunk_lines))

    header = texts.purchase_header(result)
    messages: list[str] = []
    current = header
    for block in blocks:
        candidate = f"{current}\n\n{block}" if current else block
        if len(candidate) > 3500:
            messages.append(current)
            current = block
        else:
            current = candidate
    if current:
        messages.append(current)

    for message in messages:
        ok = await notify_client(bot, int(user["tg_id"]), message)
        if not ok:
            break

    # алерт о низком остатке (только когда остаток пересёк порог)
    low = [
        (item["title"], item["stock_after"])
        for item in result["items"]
        if item["stock_before"] > cfg.low_stock_threshold >= item["stock_after"]
    ]
    if low:
        try:
            await bot.send_message(chat_id=cfg.manager_chat_id, text=texts.low_stock_alert(low))
        except Exception:  # noqa: BLE001 - алерт не должен ломать выдачу
            log.warning("Не удалось отправить алерт о низком остатке", exc_info=True)

    # крупная покупка — сообщаем в чат менеджеров
    if result["total_kop"] >= cfg.bulk_notify_kop:
        try:
            await bot.send_message(
                chat_id=cfg.manager_chat_id,
                text=texts.bulk_purchase_notice(user["username"], int(user["tg_id"]), result),
            )
        except Exception:  # noqa: BLE001
            log.warning("Не удалось отправить уведомление о крупной покупке", exc_info=True)
