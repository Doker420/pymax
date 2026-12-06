"""Конечный автомат заявок: пополнение и покупка через менеджера."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

import aiosqlite

from ..config import Config
from ..db import Database, utcnow
from . import users
from .catalog import OutOfStock, _take_key
from .errors import DomainError, InvalidTransition, NotFound, TopupBlocked


class LimitExceeded(DomainError):
    """Слишком много активных заявок."""


PENDING_REVIEW = "pending_review"
IN_REVIEW = "in_review"
DETAILS_SENT = "details_sent"
AWAITING_PAYMENT = "awaiting_payment"
PAYMENT_REPORTED = "payment_reported"
PAID = "paid"
COMPLETED = "completed"
DECLINED = "declined"
EXPIRED = "expired"
CANCELED = "canceled"
DISPUTED = "disputed"

ACTIVE_STATUSES: tuple[str, ...] = (
    PENDING_REVIEW,
    IN_REVIEW,
    DETAILS_SENT,
    AWAITING_PAYMENT,
    PAYMENT_REPORTED,
    PAID,
)

# статусы, которые закрываются по таймеру (оплата не подтверждена)
EXPIRABLE_STATUSES: tuple[str, ...] = (
    PENDING_REVIEW,
    IN_REVIEW,
    DETAILS_SENT,
    AWAITING_PAYMENT,
    PAYMENT_REPORTED,
)

STATUS_LABELS: dict[str, str] = {
    PENDING_REVIEW: "🕒 ждёт менеджера",
    IN_REVIEW: "✋ принята, готовим ссылку",
    DETAILS_SENT: "🔗 ссылка выдана",
    AWAITING_PAYMENT: "⏳ ждём оплату",
    PAYMENT_REPORTED: "💸 клиент сообщил об оплате",
    PAID: "💸 оплата получена, товар ожидается",
    COMPLETED: "🎉 завершена",
    DECLINED: "❌ отклонена",
    EXPIRED: "⌛ истекла",
    CANCELED: "🚫 отменена",
    DISPUTED: "⚠️ спор",
}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _plus_minutes(minutes: int) -> str:
    return (_now() + timedelta(minutes=minutes)).isoformat(timespec="seconds")


async def _event(
    conn: aiosqlite.Connection,
    request_id: int,
    actor_tg_id: int | None,
    event_type: str,
    payload: dict[str, Any] | None = None,
) -> None:
    await conn.execute(
        "INSERT INTO request_events(request_id, actor_tg_id, type, payload, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (request_id, actor_tg_id, event_type, json.dumps(payload or {}, ensure_ascii=False), utcnow()),
    )


async def ensure_user(db: Database, tg_id: int, username: str | None) -> aiosqlite.Row:
    now = utcnow()
    await db.execute(
        "INSERT INTO users(tg_id, username, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT(tg_id) DO UPDATE SET username = COALESCE(excluded.username, users.username)",
        (tg_id, username, now),
    )
    await db.execute(
        "INSERT INTO balances(tg_id, amount_kop, updated_at) VALUES (?, 0, ?) "
        "ON CONFLICT(tg_id) DO NOTHING",
        (tg_id, now),
    )
    user = await get_user(db, tg_id)
    if user is None:  # pragma: no cover - защита от гонки
        raise NotFound("Пользователь не создан")
    return user


async def get_user(db: Database, tg_id: int) -> aiosqlite.Row | None:
    return await db.fetchone("SELECT * FROM users WHERE tg_id = ?", (tg_id,))


async def get_balance(db: Database, tg_id: int) -> int:
    row = await db.fetchone("SELECT amount_kop FROM balances WHERE tg_id = ?", (tg_id,))
    return int(row["amount_kop"]) if row else 0


async def get_request(db: Database, request_id: int) -> aiosqlite.Row | None:
    return await db.fetchone("SELECT * FROM requests WHERE id = ?", (request_id,))


async def get_orders_count(db: Database, user_id: int) -> int:
    row = await db.fetchone(
        "SELECT COUNT(*) AS n FROM orders WHERE user_id = ? AND status = 'fulfilled'", (user_id,)
    )
    return int(row["n"]) if row else 0


async def latest_details(db: Database, request_id: int) -> aiosqlite.Row | None:
    return await db.fetchone(
        "SELECT * FROM request_details WHERE request_id = ? AND is_revoked = 0 "
        "ORDER BY id DESC LIMIT 1",
        (request_id,),
    )


async def _count_active(db: Database, user_id: int) -> int:
    placeholders = ",".join("?" for _ in ACTIVE_STATUSES)
    row = await db.fetchone(
        f"SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND status IN ({placeholders})",
        (user_id, *ACTIVE_STATUSES),
    )
    return int(row["n"]) if row else 0


async def _create(
    db: Database,
    cfg: Config,
    user_id: int,
    kind: str,
    amount_kop: int,
    ref_id: int | None,
    product: aiosqlite.Row | None = None,
) -> aiosqlite.Row:
    if await _count_active(db, user_id) >= cfg.max_active_requests:
        raise LimitExceeded("У вас уже есть активная заявка")

    async with db.tx() as conn:
        async with conn.execute(
            "INSERT INTO requests(user_id, kind, ref_id, amount_kop, status, created_at, expires_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (user_id, kind, ref_id, amount_kop, PENDING_REVIEW, utcnow(), _plus_minutes(cfg.request_ttl_min)),
        ) as cur:
            request_id = int(cur.lastrowid)
        await _event(
            conn,
            request_id,
            user_id,
            "created",
            {"kind": kind, "amount_kop": amount_kop, "product_id": product["id"] if product else None},
        )

    request = await get_request(db, request_id)
    if request is None:  # pragma: no cover
        raise NotFound("Заявка не создана")
    return request


async def create_topup(db: Database, cfg: Config, user_id: int, amount_kop: int) -> aiosqlite.Row:
    if amount_kop > cfg.max_topup_kop:
        rubles = f"{cfg.max_topup_kop // 100:,}".replace(",", " ")
        raise DomainError(f"Максимум за одно пополнение — {rubles} ₽")
    if amount_kop < cfg.min_topup_kop:
        raise DomainError("Сумма меньше минимальной")
    user = await get_user(db, user_id)
    if user is None:
        raise NotFound("Пользователь не найден")
    await users.check_topup_allowed(db, cfg, user)
    return await _create(db, cfg, user_id, "topup", amount_kop, None)


async def create_purchase(
    db: Database, cfg: Config, user_id: int, product: aiosqlite.Row
) -> aiosqlite.Row:
    async with db.tx() as conn:
        async with conn.execute(
            "INSERT INTO orders(user_id, product_id, amount_kop, status, created_at) "
            "VALUES (?, ?, ?, 'pending', ?)",
            (user_id, product["id"], product["price_kop"], utcnow()),
        ) as cur:
            order_id = int(cur.lastrowid)
    return await _create(
        db, cfg, user_id, "purchase", int(product["price_kop"]), order_id, product=product
    )


async def set_card_message(db: Database, request_id: int, chat_id: int, message_id: int) -> None:
    await db.execute(
        "UPDATE requests SET chat_id = ?, card_message_id = ? WHERE id = ?",
        (chat_id, message_id, request_id),
    )


async def set_prompt_message(db: Database, request_id: int, message_id: int) -> None:
    await db.execute("UPDATE requests SET prompt_message_id = ? WHERE id = ?", (message_id, request_id))


async def list_awaiting_details(db: Database, limit: int = 2) -> list[aiosqlite.Row]:
    """Заявки, которым ещё не выдали ссылку (для режима «просто прислали ссылку в чат»)."""
    return await db.fetchall(
        "SELECT * FROM requests WHERE status IN ('pending_review','in_review') "
        "ORDER BY created_at LIMIT ?",
        (limit,),
    )


async def find_by_message(db: Database, chat_id: int, message_id: int) -> aiosqlite.Row | None:
    """Заявка по карточке или по промпту «пришлите ссылку»."""
    return await db.fetchone(
        "SELECT * FROM requests WHERE chat_id = ? AND (card_message_id = ? OR prompt_message_id = ?) "
        "AND status IN ('pending_review','in_review','details_sent','awaiting_payment','payment_reported')",
        (chat_id, message_id, message_id),
    )


async def accept(db: Database, request_id: int, actor_tg_id: int) -> aiosqlite.Row:
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ?, assignee_tg_id = ?, accepted_at = ? "
            "WHERE id = ? AND status = ?",
            (IN_REVIEW, actor_tg_id, utcnow(), request_id, PENDING_REVIEW),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Заявку уже приняли или она закрыта")
        await _event(conn, request_id, actor_tg_id, "accepted")
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def attach_details(
    db: Database,
    cfg: Config,
    request_id: int,
    *,
    kind: str,
    file_id: str | None,
    url: str | None,
    actor_tg_id: int,
    amount_hint_kop: int | None = None,
) -> tuple[aiosqlite.Row, aiosqlite.Row]:
    """Сохраняет QR/ссылку, переводит заявку в awaiting_payment."""
    now = utcnow()
    async with db.tx() as conn:
        async with conn.execute(
            "SELECT * FROM requests WHERE id = ? AND status IN ('pending_review','in_review','details_sent')",
            (request_id,),
        ) as cur:
            request = await cur.fetchone()
        if request is None:
            raise InvalidTransition("Заявка уже закрыта или ссылка уже у клиента")

        await conn.execute(
            "UPDATE request_details SET is_revoked = 1 WHERE request_id = ? AND is_revoked = 0",
            (request_id,),
        )
        async with conn.execute(
            "INSERT INTO request_details(request_id, kind, file_id, url, amount_hint_kop, created_by, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (request_id, kind, file_id, url, amount_hint_kop, actor_tg_id, now),
        ) as cur:
            details_id = int(cur.lastrowid)

        await conn.execute(
            "UPDATE requests SET status = ?, details_sent_at = ?, expires_at = ?, "
            "assignee_tg_id = COALESCE(assignee_tg_id, ?), accepted_at = COALESCE(accepted_at, ?) "
            "WHERE id = ?",
            (AWAITING_PAYMENT, now, _plus_minutes(cfg.request_ttl_min), actor_tg_id, now, request_id),
        )
        await _event(conn, request_id, actor_tg_id, "details_sent", {"kind": kind, "url": url})

        async with conn.execute("SELECT * FROM request_details WHERE id = ?", (details_id,)) as cur:
            details = await cur.fetchone()

    updated = await get_request(db, request_id)
    assert updated is not None
    assert details is not None
    return updated, details


async def revoke_details(db: Database, request_id: int, actor_tg_id: int) -> aiosqlite.Row:
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ?, prompt_message_id = NULL "
            "WHERE id = ? AND status IN ('awaiting_payment','payment_reported','expired','paid')",
            (IN_REVIEW, request_id),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Ссылку уже нельзя отозвать")
        await conn.execute(
            "UPDATE request_details SET is_revoked = 1 WHERE request_id = ? AND is_revoked = 0",
            (request_id,),
        )
        await _event(conn, request_id, actor_tg_id, "details_revoked")
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def report_paid(db: Database, request_id: int, user_id: int) -> aiosqlite.Row:
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ? WHERE id = ? AND user_id = ? AND status = ?",
            (PAYMENT_REPORTED, request_id, user_id, AWAITING_PAYMENT),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Заявка не ждёт оплату")
        await _event(conn, request_id, user_id, "payment_reported")
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def mark_paid_no_stock(
    db: Database, request_id: int, actor_tg_id: int
) -> aiosqlite.Row:
    """Деньги подтверждены, но ключей нет: заявка ждёт пополнения склада."""
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ?, paid_at = ? "
            "WHERE id = ? AND status IN ('awaiting_payment','payment_reported','expired','paid')",
            (PAID, utcnow(), request_id),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Заявка не ждёт подтверждения")
        await _event(conn, request_id, actor_tg_id, "paid_no_stock")
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def mark_not_paid(db: Database, request_id: int, actor_tg_id: int) -> aiosqlite.Row:
    """Менеджер не нашёл поступление: возвращаем заявку в ожидание оплаты."""
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ? WHERE id = ? AND status = ?",
            (AWAITING_PAYMENT, request_id, PAYMENT_REPORTED),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Заявка не в статусе «клиент сообщил об оплате»")
        await _event(conn, request_id, actor_tg_id, "payment_not_found")
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def confirm_paid(db: Database, request_id: int, actor_tg_id: int) -> dict[str, Any]:
    """Подтверждение оплаты менеджером: зачисление баланса или выдача товара."""
    now = utcnow()
    async with db.tx() as conn:
        async with conn.execute("SELECT * FROM requests WHERE id = ?", (request_id,)) as cur:
            request = await cur.fetchone()
        if request is None:
            raise NotFound("Заявка не найдена")
        status = str(request["status"])
        if status == COMPLETED:
            raise InvalidTransition("Оплата уже подтверждена")
        if status not in (AWAITING_PAYMENT, PAYMENT_REPORTED, EXPIRED, PAID):
            raise InvalidTransition("Заявка не ждёт подтверждения")

        kind = str(request["kind"])
        amount = int(request["amount_kop"])
        user_id = int(request["user_id"])
        late = status == EXPIRED

        if kind == "topup":
            async with conn.execute(
                "SELECT amount_kop FROM balances WHERE tg_id = ?", (user_id,)
            ) as cur:
                row = await cur.fetchone()
            balance = int(row["amount_kop"]) if row else 0
            new_balance = balance + amount
            await conn.execute(
                "UPDATE balances SET amount_kop = ?, updated_at = ? WHERE tg_id = ?",
                (new_balance, now, user_id),
            )
            await conn.execute(
                "INSERT INTO ledger(user_id, delta_kop, reason, request_id, balance_after, created_at) "
                "VALUES (?, ?, 'topup', ?, ?, ?)",
                (user_id, amount, request_id, new_balance, now),
            )
            result: dict[str, Any] = {
                "kind": "topup",
                "amount_kop": amount,
                "balance_kop": new_balance,
            }
        else:
            async with conn.execute(
                "SELECT * FROM orders WHERE id = ?", (request["ref_id"],)
            ) as cur:
                order = await cur.fetchone()
            if order is None:
                raise NotFound("Заказ не найден")
            if str(order["status"]) == "fulfilled":
                raise InvalidTransition("Товар уже выдан")
            key = await _take_key(conn, int(order["product_id"]), int(order["id"]))
            await conn.execute(
                "UPDATE orders SET status = 'fulfilled', payload_delivered = ?, delivered_at = ? "
                "WHERE id = ?",
                (key, now, order["id"]),
            )
            result = {
                "kind": "purchase",
                "amount_kop": amount,
                "payload": key,
                "order_id": int(order["id"]),
            }

        await conn.execute(
            "UPDATE requests SET status = ?, paid_at = ?, closed_at = ?, late_payment = ? WHERE id = ?",
            (COMPLETED, now, now, 1 if late else 0, request_id),
        )
        await _event(
            conn, request_id, actor_tg_id, "payment_confirmed", {"late": late, "kind": kind}
        )

    return result


async def decline(
    db: Database, request_id: int, actor_tg_id: int, reason: str
) -> aiosqlite.Row:
    placeholders = ",".join("?" for _ in ACTIVE_STATUSES)
    async with db.tx() as conn:
        async with conn.execute(
            f"UPDATE requests SET status = ?, decline_reason = ?, closed_at = ? "
            f"WHERE id = ? AND status IN ({placeholders})",
            (DECLINED, reason, utcnow(), request_id, *ACTIVE_STATUSES),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Заявка уже закрыта")
        await _event(conn, request_id, actor_tg_id, "declined", {"reason": reason})
        async with conn.execute(
            "SELECT ref_id FROM requests WHERE id = ?", (request_id,)
        ) as cur:
            row = await cur.fetchone()
        if row and row["ref_id"]:
            await conn.execute(
                "UPDATE orders SET status = 'canceled' WHERE id = ? AND status = 'pending'",
                (row["ref_id"],),
            )
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def cancel(db: Database, request_id: int, actor_tg_id: int) -> aiosqlite.Row:
    async with db.tx() as conn:
        async with conn.execute(
            "UPDATE requests SET status = ?, closed_at = ?, decline_reason = 'отменена клиентом' "
            "WHERE id = ? AND status IN ('pending_review','in_review')",
            (CANCELED, utcnow(), request_id),
        ) as cur:
            if cur.rowcount == 0:
                raise InvalidTransition("Ссылка уже выдана — напишите менеджеру")
        await _event(conn, request_id, actor_tg_id, "canceled")
        async with conn.execute(
            "SELECT ref_id FROM requests WHERE id = ?", (request_id,)
        ) as cur:
            row = await cur.fetchone()
        if row and row["ref_id"]:
            await conn.execute(
                "UPDATE orders SET status = 'canceled' WHERE id = ? AND status = 'pending'",
                (row["ref_id"],),
            )
    request = await get_request(db, request_id)
    assert request is not None
    return request


async def expire_due(db: Database) -> list[aiosqlite.Row]:
    """Закрывает заявки по таймеру оплаты и возвращает их для уведомлений."""
    now = utcnow()
    placeholders = ",".join("?" for _ in EXPIRABLE_STATUSES)
    async with db.tx() as conn:
        async with conn.execute(
            f"SELECT * FROM requests WHERE status IN ({placeholders}) AND expires_at IS NOT NULL "
            f"AND expires_at < ?",
            (*EXPIRABLE_STATUSES, now),
        ) as cur:
            rows = list(await cur.fetchall())
        expired: list[aiosqlite.Row] = []
        for row in rows:
            async with conn.execute(
                "UPDATE requests SET status = ?, closed_at = ? WHERE id = ? AND status = ?",
                (EXPIRED, now, row["id"], row["status"]),
            ) as cur:
                if cur.rowcount:
                    await _event(conn, row["id"], None, "expired")
                    if row["ref_id"]:
                        await conn.execute(
                            "UPDATE orders SET status = 'canceled' WHERE id = ? AND status = 'pending'",
                            (row["ref_id"],),
                        )
                    expired.append(row)
    return expired


async def set_client_message(db: Database, request_id: int, message_id: int) -> None:
    await db.execute(
        "UPDATE requests SET client_message_id = ? WHERE id = ?", (message_id, request_id)
    )


async def due_countdown(db: Database, interval_min: int = 5, limit: int = 50) -> list[aiosqlite.Row]:
    """Активные заявки, у которых пора обновить таймер в сообщении клиента."""
    now = _now()
    threshold = (now - timedelta(minutes=interval_min)).isoformat(timespec="seconds")
    return await db.fetchall(
        "SELECT * FROM requests WHERE status IN ('awaiting_payment','payment_reported') "
        "AND client_message_id IS NOT NULL AND expires_at > ? "
        "AND (countdown_edited_at IS NULL OR countdown_edited_at < ?) "
        "ORDER BY expires_at LIMIT ?",
        (now.isoformat(timespec="seconds"), threshold, limit),
    )


async def mark_countdown_edited(db: Database, request_id: int) -> None:
    await db.execute(
        "UPDATE requests SET countdown_edited_at = ? WHERE id = ?", (utcnow(), request_id)
    )


async def due_reminders(db: Database, cfg: Config, limit: int = 20) -> list[aiosqlite.Row]:
    """Заявки, которые слишком долго ждут менеджера."""
    threshold = (_now() - timedelta(minutes=cfg.accept_sla_min)).isoformat(timespec="seconds")
    return await db.fetchall(
        "SELECT * FROM requests WHERE status = ? AND created_at < ? AND reminded_at IS NULL "
        "ORDER BY created_at LIMIT ?",
        (PENDING_REVIEW, threshold, limit),
    )


async def mark_reminded(db: Database, request_id: int) -> None:
    await db.execute("UPDATE requests SET reminded_at = ? WHERE id = ?", (utcnow(), request_id))


async def list_active(db: Database) -> list[aiosqlite.Row]:
    placeholders = ",".join("?" for _ in ACTIVE_STATUSES)
    return await db.fetchall(
        f"SELECT * FROM requests WHERE status IN ({placeholders}) ORDER BY created_at",
        ACTIVE_STATUSES,
    )


async def list_for_user(db: Database, user_id: int, limit: int = 10) -> list[aiosqlite.Row]:
    return await db.fetchall(
        "SELECT * FROM requests WHERE user_id = ? ORDER BY id DESC LIMIT ?",
        (user_id, limit),
    )


async def stats_today(db: Database) -> dict[str, int]:
    start = _now().replace(hour=0, minute=0, second=0, microsecond=0).isoformat(timespec="seconds")
    rows = await db.fetchall(
        "SELECT status, COUNT(*) AS n FROM requests WHERE created_at >= ? GROUP BY status",
        (start,),
    )
    return {str(row["status"]): int(row["n"]) for row in rows}


async def request_product(db: Database, request: aiosqlite.Row) -> aiosqlite.Row | None:
    if not request["ref_id"]:
        return None
    return await db.fetchone(
        "SELECT p.* FROM products p JOIN orders o ON o.product_id = p.id WHERE o.id = ?",
        (request["ref_id"],),
    )


def is_active(request: aiosqlite.Row) -> bool:
    return str(request["status"]) in ACTIVE_STATUSES


def statuses_contains(status: str, statuses: Iterable[str]) -> bool:
    return status in tuple(statuses)
