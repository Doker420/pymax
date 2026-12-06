"""Инлайн-клавиатуры."""

from __future__ import annotations

from aiogram.types import InlineKeyboardButton as Btn
from aiogram.types import InlineKeyboardMarkup as Kb

from .domain.requests import (
    AWAITING_PAYMENT,
    DETAILS_SENT,
    EXPIRED,
    IN_REVIEW,
    PAID,
    PAYMENT_REPORTED,
    PENDING_REVIEW,
)
from .money import fmt_rub


def main_menu() -> Kb:
    return Kb(inline_keyboard=[
        [Btn(text="🛍 Каталог", callback_data="menu:catalog"),
         Btn(text="💰 Пополнить", callback_data="menu:topup")],
        [Btn(text="👤 Баланс", callback_data="menu:balance"),
         Btn(text="🧾 Мои заявки", callback_data="menu:orders")],
        [Btn(text="❓ Как это работает", callback_data="menu:help")],
    ])


def catalog(products, *, with_cart: bool = True) -> Kb:
    rows = [
        [Btn(text=f"{p['title']} · {fmt_rub(p['price_kop'])}", callback_data=f"prod:{p['id']}")]
        for p in products
    ]
    if with_cart and len(products) > 1:
        rows.append([Btn(text="🛒 Выкупить всё доступное", callback_data="cart:preview")])
    rows.append([Btn(text="⬅️ В меню", callback_data="menu:main")])
    return Kb(inline_keyboard=rows)


def cart_confirm(token: str) -> Kb:
    return Kb(inline_keyboard=[
        [Btn(text="✅ Оплатить с баланса", callback_data=f"cart:ok:{token}")],
        [Btn(text="⬅️ Каталог", callback_data="menu:catalog")],
    ])


def product_card(product_id: int, price_kop: int) -> Kb:
    return Kb(inline_keyboard=[
        [Btn(text=f"Купить за {fmt_rub(price_kop)}", callback_data=f"buy:{product_id}")],
        [Btn(text="⬅️ Каталог", callback_data="menu:catalog")],
    ])


def details_keyboard(
    request_id: int, url: str | None, *, alive: bool = True, provider: str | None = None
) -> Kb:
    if not alive:
        return Kb(inline_keyboard=[
            [Btn(text="🛍 В каталог", callback_data="menu:catalog")],
            [Btn(text="💰 Пополнить заново", callback_data="menu:topup")],
        ])
    rows = []
    if url:
        label = "🏦 Открыть в банке" if provider in (None, "СБП") else "💳 Перейти к оплате"
        rows.append([Btn(text=label, url=url)])
    rows.append([Btn(text="✅ Я оплатил", callback_data=f"pay:{request_id}")])
    rows.append([Btn(text="🚫 Отменить заявку", callback_data=f"payc:{request_id}")])
    return Kb(inline_keyboard=rows)


def manager_card_keyboard(request, has_details: bool) -> Kb:
    rid = request["id"]
    status = str(request["status"])
    rows: list[list[Btn]] = []

    if status == PENDING_REVIEW:
        rows.append([
            Btn(text="✋ Принять", callback_data=f"rq:{rid}:take"),
            Btn(text="❌ Отклонить", callback_data=f"rq:{rid}:decline"),
        ])
    elif status == IN_REVIEW:
        rows.append([Btn(text="❌ Отклонить", callback_data=f"rq:{rid}:decline")])
        rows.append([Btn(text="🔄 Напомнить про ссылку", callback_data=f"rq:{rid}:nudge")])
    elif status == EXPIRED:
        rows.append([Btn(text="💸 Оплата пришла (после срока)", callback_data=f"rq:{rid}:paid")])
    elif status == PAID:
        rows.append([Btn(text="✅ Выдать товар", callback_data=f"rq:{rid}:paid")])
        rows.append([Btn(text="↩️ Вернуть в ожидание", callback_data=f"rq:{rid}:revoke")])
    elif status in (DETAILS_SENT, AWAITING_PAYMENT, PAYMENT_REPORTED):
        rows.append([
            Btn(text="✅ Оплата пришла", callback_data=f"rq:{rid}:paid"),
            Btn(text="🚫 Не пришло", callback_data=f"rq:{rid}:nopay"),
        ])
        if has_details:
            rows.append([Btn(text="↩️ Отозвать ссылку", callback_data=f"rq:{rid}:revoke")])
        rows.append([Btn(text="❌ Отклонить заявку", callback_data=f"rq:{rid}:decline")])
    return Kb(inline_keyboard=rows)


DECLINE_REASONS = {
    "empty": "не поступила оплата",
    "sum": "неверная сумма",
    "fraud": "подозрение на фрод",
    "other": "другое (уточните клиенту)",
}


def decline_reasons(request_id: int) -> Kb:
    rid = request_id
    return Kb(inline_keyboard=[
        [Btn(text="💸 Оплата не поступила", callback_data=f"rq:{rid}:dr:empty")],
        [Btn(text="❓ Неверная сумма", callback_data=f"rq:{rid}:dr:sum")],
        [Btn(text="🚨 Подозрение на фрод", callback_data=f"rq:{rid}:dr:fraud")],
        [Btn(text="✖️ Другое", callback_data=f"rq:{rid}:dr:other")],
        [Btn(text="⬅️ Назад", callback_data=f"rq:{rid}:back")],
    ])


def completed_card_keyboard(request_id: int) -> Kb:
    return Kb(inline_keyboard=[
        [Btn(text="ℹ️ История клиента", callback_data=f"rq:{request_id}:history")],
    ])


def admin_user_actions(user_id: int, *, verified: bool, blocked: bool) -> Kb:
    rows = []
    if verified:
        rows.append([Btn(text="↩️ Снять проверку", callback_data=f"adm:unverify:{user_id}")])
    else:
        rows.append([Btn(text="✅ Открыть пополнения", callback_data=f"adm:approve:{user_id}")])
    rows.append([Btn(text="🔄 Сбросить лимит 24 ч", callback_data=f"adm:reset:{user_id}")])
    if blocked:
        rows.append([Btn(text="🔓 Разблокировать", callback_data=f"adm:unblock:{user_id}")])
    else:
        rows.append([Btn(text="⛔️ Заблокировать", callback_data=f"adm:block:{user_id}")])
    rows.append([Btn(text="🔄 Обновить", callback_data=f"adm:card:{user_id}")])
    return Kb(inline_keyboard=rows)
