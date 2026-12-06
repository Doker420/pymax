"""Тексты сообщений (RU)."""

from __future__ import annotations

from datetime import datetime, timezone

from .domain.requests import STATUS_LABELS
from .money import fmt_rub

TITLE = "🦆 Утка-магазин"

START = (
    "🦆 <b>Утка-магазин</b>\n\n"
    "Здесь можно купить товар или пополнить баланс.\n"
    "Оплата — по ссылке СБП: менеджер пришлёт её прямо в этот чат.\n\n"
    "<i>Оплата подтверждается менеджером вручную, поэтому ссылка не гарантирует мгновенную выдачу.</i>"
)

HELP = (
    "🦆 <b>Как это работает</b>\n\n"
    "1. Выбираете товар или сумму пополнения.\n"
    "2. Заявка уходит менеджеру.\n"
    "3. Менеджер присылает ссылку СБП сюда, в этот чат — открывайте её на этом же телефоне.\n"
    "4. После оплаты нажмите «Я оплатил».\n"
    "5. Менеджер проверяет поступление и подтверждает — товар выдаётся, баланс пополняется.\n\n"
    "Команды: /start — меню, /help — эта справка.\n"
    "Вопросы по заявке — менеджеру в чат поддержки."
)

DISCLAIMER = "<i>Проверка платежа ручная: срок зависит от менеджера. Ссылка действует ограниченное время.</i>"

PAYMENT_WARNING = (
    "⚠️ <b>Важно:</b> бот не принимает данные карт и не подтверждает оплату автоматически — "
    "поступление проверяет менеджер. Сохраняйте чек до выдачи товара."
)


def _parse(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _time(value: str | None) -> str:
    if not value:
        return "—"
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        return "—"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%H:%M")


def menu_text(user, balance_kop: int) -> str:
    return (
        f"🦆 <b>Утка-магазин</b>\n\n"
        f"👤 @{user['username'] or user['tg_id']} · id <code>{user['tg_id']}</code>\n"
        f"💰 Баланс: <b>{fmt_rub(balance_kop)}</b>\n\n"
        "Выберите действие:"
    )


def product_card(product, stock: int) -> str:
    desc = product["description"] or ""
    return (
        f"🛍 <b>{product['title']}</b>\n\n"
        f"{desc}\n\n"
        f"Цена: <b>{fmt_rub(product['price_kop'])}</b>\n"
        f"В наличии: {stock} шт."
    )


def request_created(request, product=None) -> str:
    kind = "Пополнение баланса" if request["kind"] == "topup" else f"Покупка: {product['title'] if product else 'товар'}"
    return (
        f"🧾 <b>Заявка #{request['id']} создана</b>\n\n"
        f"{kind}\n"
        f"Сумма: <b>{fmt_rub(request['amount_kop'])}</b>\n\n"
        "Менеджер готовит ссылку на оплату — она придёт сюда, в этот чат.\n"
        f"{DISCLAIMER}"
    )


def _remaining_minutes(expires_at: str | None) -> int | None:
    dt = _parse(expires_at)
    if dt is None:
        return None
    return int((dt - datetime.now(timezone.utc)).total_seconds() // 60)


def _progress_bar(remaining: int, total: int = 30, width: int = 10) -> str:
    total = max(1, total)
    ratio = max(0.0, min(1.0, remaining / total))
    filled = int(round(ratio * width))
    return "▰" * filled + "▱" * (width - filled)


def deadline_block(expires_at: str | None) -> str:
    """Таймер оплаты: «осталось ~28 мин (до 13:05)» + полоска."""
    remaining = _remaining_minutes(expires_at)
    if remaining is None:
        return ""
    if remaining <= 0:
        return "⌛ <b>Время оплаты вышло</b>"
    return f"🕐 Осталось ~<b>{remaining} мин</b> (до {_time(expires_at)})\n{_progress_bar(remaining)}"


def details_message(request, product=None, provider: str | None = None) -> str:
    what = "пополнение баланса" if request["kind"] == "topup" else f"товар «{product['title']}»" if product else "покупка"
    pay_line = f"Оплата: <b>{provider}</b>\n" if provider and provider != "ссылка" else ""
    return (
        f"💳 <b>К оплате {fmt_rub(request['amount_kop'])}</b> · заявка #{request['id']}\n"
        f"Назначение: {what}\n"
        f"{pay_line}\n"
        f"{deadline_block(request['expires_at'])}\n\n"
        "Откройте ссылку на этом телефоне — банковское приложение подхватит её.\n"
        "После оплаты нажмите <b>«Я оплатил»</b>.\n\n"
        f"{PAYMENT_WARNING}\n\n"
        f"{DISCLAIMER}"
    )


def expired_details_message(request) -> str:
    return (
        f"⌛ <b>Заявка #{request['id']} закрыта по таймеру</b>\n\n"
        "Время на оплату (30 минут) истекло, ссылка больше не действует.\n"
        "Если вы всё-таки оплатили — напишите менеджеру: платёж проверят вручную "
        "и зачислят, если он действительно поступил.\n\n"
        "Можно создать новую заявку в меню."
    )


def payment_confirmed_topup(amount_kop: int, balance_kop: int) -> str:
    return (
        f"✅ <b>Баланс пополнен на {fmt_rub(amount_kop)}</b>\n"
        f"Текущий баланс: <b>{fmt_rub(balance_kop)}</b>"
    )


def payment_confirmed_purchase(product_title: str, payload: str) -> str:
    return (
        f"🎉 <b>Оплата подтверждена, заказ выполнен</b>\n\n"
        f"Товар: <b>{product_title}</b>\n"
        f"Ваш ключ:\n<code>{payload}</code>\n\n"
        "Если ключ не подошёл — напишите менеджеру, приложите чек."
    )


def request_status_line(request) -> str:
    label = STATUS_LABELS.get(str(request["status"]), str(request["status"]))
    text = f"#{request['id']} · {fmt_rub(request['amount_kop'])} · {label}"
    if request["status"] == "declined" and request["decline_reason"]:
        text += f" ({request['decline_reason']})"
    return text


def my_requests(requests) -> str:
    if not requests:
        return "🧾 Заявок пока нет."
    lines = ["🧾 <b>Последние заявки</b>", ""]
    lines.extend(request_status_line(row) for row in requests)
    return "\n".join(lines)


def balance_text(balance_kop: int) -> str:
    return f"💰 <b>Баланс: {fmt_rub(balance_kop)}</b>\n\nПополнить можно в меню."


def ask_amount(cfg) -> str:
    return (
        "💰 <b>Пополнение баланса</b>\n\n"
        f"Введите сумму в рублях (от {fmt_rub(cfg.min_topup_kop)} до {fmt_rub(cfg.max_topup_kop)}).\n"
        "Например: <code>1000</code> или <code>1500,50</code>\n\n"
        "Отмена: /cancel"
    )


def amount_invalid(cfg) -> str:
    return (
        f"Не понял сумму. Введите число от {fmt_rub(cfg.min_topup_kop)} "
        f"до {fmt_rub(cfg.max_topup_kop)} или /cancel."
    )


# ---------- карточка для менеджера ----------

def manager_card(request, user, product, balance_kop: int, orders_count: int) -> str:
    kind = "ПОПОЛНЕНИЕ" if request["kind"] == "topup" else "ПОКУПКА"
    status = STATUS_LABELS.get(str(request["status"]), str(request["status"]))
    lines = [
        f"🧾 <b>#{request['id']} · {kind} · {fmt_rub(request['amount_kop'])}</b>",
        f"Клиент: @{user['username'] or '—'} (id <code>{user['tg_id']}</code>) · "
        f"баланс {fmt_rub(balance_kop)} · заказов {orders_count}",
    ]
    if product is not None:
        lines.append(f"Товар: {product['title']}")
    lines.append(f"Создана: {_time(request['created_at'])} · статус: {status}")
    if request["assignee_tg_id"]:
        lines.append(f"Менеджер: <code>{request['assignee_tg_id']}</code>")
    if request["status"] == "declined" and request["decline_reason"]:
        lines.append(f"Причина: {request['decline_reason']}")
    if request["expires_at"] and request["status"] in ("pending_review", "in_review",
                                                        "details_sent", "awaiting_payment",
                                                        "payment_reported"):
        remaining = _remaining_minutes(request["expires_at"])
        timer = f" · осталось {max(0, remaining)} мин" if remaining is not None else ""
        lines.append(f"Истекает: {_time(request['expires_at'])}{timer}")
    if request["status"] == "expired":
        lines.append("⌛ Закрыта по таймеру — ссылка недействительна")
    if request["status"] == "payment_reported":
        lines.append("💸 <b>Клиент сообщил об оплате — сверьте поступление.</b>")
    if request["late_payment"]:
        lines.append("⚠️ Оплата пришла после истечения срока.")
    return "\n".join(lines)


def manager_card_with_details(request, details, provider: str | None = None) -> str:
    if details is None:
        return ""
    if details["kind"] == "nspk_link":
        label = f" ({provider})" if provider and provider != "ссылка" else ""
        return f"🔗 Ссылка{label}: <code>{details['url']}</code>"
    return "🖼 QR отправлен клиенту картинкой"


def client_canceled(request) -> str:
    return f"🚫 Заявка #{request['id']} отменена."


def client_declined(request) -> str:
    reason = request["decline_reason"] or "без указания причины"
    return (
        f"❌ <b>Заявка #{request['id']} отклонена</b>\n"
        f"Причина: {reason}\n\n"
        "Если это ошибка — напишите менеджеру."
    )


def client_expired(request) -> str:
    return (
        f"⌛ <b>Заявка #{request['id']} истекла и закрыта</b>\n"
        "Ссылка на оплату больше не действует. Создайте новую заявку в меню.\n"
        "Если вы уже оплатили — напишите менеджеру: платёж проверят вручную."
    )


def client_nopay(request) -> str:
    return (
        f"🤔 По заявке #{request['id']} платёж пока не виден.\n"
        "Если вы уже перевели деньги — подождите пару минут или пришлите чек менеджеру."
    )


def client_revoked(request) -> str:
    return (
        f"↩️ Ссылка по заявке #{request['id']} отозвана.\n"
        "Менеджер пришлёт новую."
    )


# ---------- корзина / выкуп витрины ----------

def cart_preview(items, total_kop: int, balance_kop: int) -> str:
    lines = ["🛒 <b>Выкуп витрины</b>", ""]
    for item in items:
        lines.append(
            f"• {item['title']} × {item['qty']} = {fmt_rub(item['amount_kop'])}"
        )
    lines += [
        "",
        f"Итого: <b>{fmt_rub(total_kop)}</b>",
        f"Баланс: {fmt_rub(balance_kop)}",
    ]
    if balance_kop < total_kop:
        lines.append(
            f"Не хватает <b>{fmt_rub(total_kop - balance_kop)}</b> — пополните баланс."
        )
    else:
        lines.append("Остаток после покупки: <b>%s</b>" % fmt_rub(balance_kop - total_kop))
    lines += ["", "<i>Покупка атомарная: либо всё, либо ничего. Ключи выдаются сразу.</i>"]
    return "\n".join(lines)


def cart_limits(cfg) -> str:
    return (
        "⚠️ <b>Заказ не проходит по лимитам</b>\n\n"
        f"• максимум на один заказ: {fmt_rub(cfg.max_order_kop)}\n"
        f"• максимум в сутки: {fmt_rub(cfg.max_daily_kop)}\n"
        f"• не больше {cfg.max_qty_per_sku} шт. одного товара за раз\n\n"
        "Можно купить частями или написать менеджеру для оптовой закупки."
    )


def cart_success(result) -> str:
    lines = [
        "🎉 <b>Покупка оформлена</b>",
        "",
        f"Списано: <b>{fmt_rub(result['total_kop'])}</b>",
        f"Остаток на балансе: <b>{fmt_rub(result['balance_kop'])}</b>",
        "",
        "Ключи отправлены отдельными сообщениями ниже 👇",
    ]
    return "\n".join(lines)


def purchase_header(result) -> str:
    return (
        f"🎉 <b>Покупка на {fmt_rub(result['total_kop'])}</b>\n"
        f"Остаток на балансе: <b>{fmt_rub(result['balance_kop'])}</b>\n"
    )


def low_stock_alert(items) -> str:
    lines = ["📦 <b>Заканчивается товар</b>", ""]
    for title, left in items:
        mark = "❌" if left == 0 else "⚠️"
        lines.append(f"{mark} {title}: осталось {left}")
    lines += ["", "Пополните склад: <code>python -m duck_shop.import_keys</code>"]
    return "\n".join(lines)


def bulk_purchase_notice(username: str | None, user_id: int, result) -> str:
    items = ", ".join(f"{i['title']} ×{i['qty']}" for i in result["items"])
    return (
        f"🛒 Крупная покупка с баланса: <b>{fmt_rub(result['total_kop'])}</b>\n"
        f"Клиент: @{username or '—'} (id <code>{user_id}</code>)\n"
        f"{items}"
    )


def client_paid_no_stock(request) -> str:
    return (
        f"💸 <b>Оплата по заявке #{request['id']} получена</b>\n"
        "Товар на складе временно закончился. Мы выдадим его сразу после пополнения "
        "или вернём деньги — менеджер свяжется с вами."
    )


# ---------- админка ----------

TEST_MODE_TEXT = (
    "🛠 <b>Бот на тестировании</b>\n\n"
    "Доступ к магазину временно открыт только администраторам.\n"
    "Мы сообщим, когда тест завершится."
)

ADMIN_HELP = (
    "🛠 <b>Админка</b>\n\n"
    "/user &lt;id&gt; — карточка клиента и кнопки управления\n"
    "/approve &lt;id&gt; — открыть пополнения (снять 24-часовую проверку)\n"
    "/resetlimit &lt;id&gt; — сбросить лимит «1 пополнение в 24 часа»\n"
    "/block &lt;id&gt; · /unblock &lt;id&gt; — блокировка\n"
    "/backup — отправить бэкап архива сюда\n"
    "/diag — конфигурация, лимиты, домены и статистика базы\n"
    "/check &lt;url&gt; — примет ли бот платёжную ссылку\n\n"
    "Тестовый режим включается в <code>.env</code>: <code>TEST_MODE=1</code> — только админы, "
    "<code>0</code> — открыт всем."
)


def diag_report(
    cfg,
    *,
    users: int,
    active: int,
    by_status: list[tuple[str, int]],
    python_version: str,
    aiogram_version: str,
) -> str:
    """Сводка о конфигурации и базе для админа (без секретов)."""
    missing = [d for d in ("platega.com", "roskassa.net", "paritypay.net") if d not in cfg.payment_domains]
    statuses = ", ".join(f"{STATUS_LABELS.get(s, s)}={n}" for s, n in by_status) or "—"
    lines = [
        "🩺 <b>Диагностика</b>",
        f"Python {python_version} · aiogram {aiogram_version}",
        f"TEST_MODE: {'вкл (только админы)' if cfg.test_mode else 'выкл'}",
        f"Чат менеджеров: <code>{cfg.manager_chat_id}</code> · "
        f"менеджеры: {', '.join(str(i) for i in cfg.manager_ids)}",
        f"Админы: {', '.join(str(i) for i in cfg.admin_ids)}",
        "",
        f"Таймер оплаты: {cfg.request_ttl_min} мин",
        f"Пополнение: {fmt_rub(cfg.min_topup_kop)}–{fmt_rub(cfg.max_topup_kop)} · "
        f"{cfg.topup_limit_per_day}/24 ч · новичок {cfg.new_user_hold_hours} ч",
        "",
        f"Платёжные домены ({len(cfg.payment_domains)}):",
        f"<code>{', '.join(cfg.payment_domains)}</code>",
    ]
    if missing:
        lines.append(f"⚠️ Нет в списке: {', '.join(missing)} — проверьте PAYMENT_DOMAINS")
    lines += [
        "",
        f"Пользователей: {users} · активных заявок: {active}",
        f"По статусам: {statuses}",
    ]
    return "\n".join(lines)


def _ago(iso_ts: str | None) -> str:
    dt = datetime.fromisoformat(iso_ts) if iso_ts else None
    if dt is None:
        return "—"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    seconds = max(0, (datetime.now(timezone.utc) - dt).total_seconds())
    if seconds < 3600:
        return f"{int(seconds // 60)} мин назад"
    if seconds < 86400:
        return f"{int(seconds // 3600)} ч назад"
    return f"{int(seconds // 86400)} дн назад"


def admin_user_card(snapshot, usage, cfg) -> str:
    user = snapshot["user"]
    verified = "✅ проверен" if usage["verified"] else "⏳ не проверен"
    hold = ""
    if not usage["verified"] and usage["hold_until"]:
        hold = f" (авто через {_ago_until(usage['hold_until'])})"
    limit_line = f"{usage['used']}/{usage['limit']} за 24 ч"
    if usage["next_at"]:
        limit_line += f" · следующее {_ago_until(usage['next_at'])}"
    return (
        f"👤 <b>@{user['username'] or '—'}</b> · id <code>{user['tg_id']}</code>\n\n"
        f"Создан: {_ago(user['created_at'])}\n"
        f"Проверка: {verified}{hold}\n"
        f"Пополнения: {limit_line}\n"
        f"Баланс: <b>{fmt_rub(snapshot['balance_kop'])}</b>\n"
        f"Заказов: {snapshot['orders']} · пополнений всего: {snapshot['topups_total']}\n"
        f"Статус: {'🚫 заблокирован' if user['is_blocked'] else '✅ активен'}"
    )


def _ago_until(iso_ts: str | None) -> str:
    if not iso_ts:
        return "—"
    dt = datetime.fromisoformat(iso_ts)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    seconds = (dt - datetime.now(timezone.utc)).total_seconds()
    if seconds <= 0:
        return "сейчас"
    if seconds < 3600:
        return f"через {int(seconds // 60)} мин"
    if seconds < 86400:
        return f"через {int(seconds // 3600)} ч"
    return f"через {int(seconds // 86400)} дн"


def admin_action_done(text: str) -> str:
    return f"✅ {text}"


def topup_blocked_text(exc) -> str:
    return f"⛔️ <b>Пополнение недоступно</b>\n\n{exc}"


def paid_details_message(request) -> str:
    return (
        f"✅ <b>Оплата по заявке #{request['id']} подтверждена</b>\n"
        "Спасибо! Дальнейшие детали — в следующем сообщении."
    )
