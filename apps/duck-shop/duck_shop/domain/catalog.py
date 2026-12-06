"""Каталог товаров, склад ключей, покупка с баланса (в т.ч. выкуп всей витрины)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Iterable

import aiosqlite

from ..config import Config
from ..db import Database, utcnow


class CatalogError(RuntimeError):
    """Ошибка каталога/покупки."""


class NotFound(CatalogError):
    pass


class OutOfStock(CatalogError):
    def __init__(self, title: str) -> None:
        super().__init__(title)
        self.title = title


class InsufficientFunds(CatalogError):
    pass


class LimitExceeded(CatalogError):
    """Сработал лимит витрины: сумма заказа, дневной лимит, количество, кулдаун."""


def _day_start() -> str:
    now = datetime.now(timezone.utc)
    return now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat(timespec="seconds")


def _parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:  # pragma: no cover
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


async def list_products(db: Database) -> list[aiosqlite.Row]:
    return await db.fetchall("SELECT * FROM products WHERE is_active = 1 ORDER BY price_kop")


async def get_product(db: Database, product_id: int) -> aiosqlite.Row | None:
    return await db.fetchone("SELECT * FROM products WHERE id = ? AND is_active = 1", (product_id,))


async def stock_of(db: Database, product_id: int) -> int:
    row = await db.fetchone(
        "SELECT COUNT(*) AS n FROM product_keys WHERE product_id = ? AND is_used = 0",
        (product_id,),
    )
    return int(row["n"]) if row else 0


async def stock_map(db: Database) -> dict[int, int]:
    rows = await db.fetchall(
        "SELECT product_id, COUNT(*) AS n FROM product_keys WHERE is_used = 0 GROUP BY product_id"
    )
    return {int(r["product_id"]): int(r["n"]) for r in rows}


async def low_stock_products(db: Database, threshold: int) -> list[tuple[int, str, int]]:
    rows = await db.fetchall(
        "SELECT p.id, p.title, COUNT(k.id) AS free FROM products p "
        "LEFT JOIN product_keys k ON k.product_id = p.id AND k.is_used = 0 "
        "WHERE p.is_active = 1 GROUP BY p.id HAVING free <= ?",
        (threshold,),
    )
    return [(int(r["id"]), str(r["title"]), int(r["free"])) for r in rows]


async def spent_today(db: Database, user_id: int) -> int:
    row = await db.fetchone(
        "SELECT COALESCE(SUM(amount_kop), 0) AS total FROM orders "
        "WHERE user_id = ? AND status = 'fulfilled' AND created_at >= ?",
        (user_id, _day_start()),
    )
    return int(row["total"]) if row else 0


async def _last_purchase_at(conn: aiosqlite.Connection, user_id: int) -> datetime | None:
    async with conn.execute(
        "SELECT created_at FROM orders WHERE user_id = ? AND status = 'fulfilled' "
        "ORDER BY id DESC LIMIT 1",
        (user_id,),
    ) as cur:
        row = await cur.fetchone()
    return _parse_ts(row["created_at"]) if row else None


async def _take_key(conn: aiosqlite.Connection, product_id: int, order_id: int) -> str:
    async with conn.execute(
        "SELECT id, value FROM product_keys WHERE product_id = ? AND is_used = 0 ORDER BY id LIMIT 1",
        (product_id,),
    ) as cur:
        row = await cur.fetchone()
    if row is None:
        raise OutOfStock("товар")
    async with conn.execute(
        "UPDATE product_keys SET is_used = 1, used_order_id = ?, used_at = ? WHERE id = ? AND is_used = 0",
        (order_id, utcnow(), row["id"]),
    ) as cur:
        if cur.rowcount == 0:  # гонка: ключ забрали параллельно
            raise OutOfStock("товар")
    return str(row["value"])


def _normalize_items(items: Iterable[tuple[int, int]]) -> list[tuple[int, int]]:
    merged: dict[int, int] = {}
    for product_id, qty in items:
        merged[int(product_id)] = merged.get(int(product_id), 0) + int(qty)
    return [(pid, qty) for pid, qty in merged.items() if qty > 0]


async def buy_cart(
    db: Database, cfg: Config, user_id: int, items: Iterable[tuple[int, int]]
) -> dict[str, Any]:
    """Покупка с баланса: одна или несколько позиций, всё-или-ничего."""
    cart = _normalize_items(items)
    if not cart:
        raise CatalogError("Корзина пуста")

    now_ts = datetime.now(timezone.utc)
    async with db.tx() as conn:
        # кулдаун между покупками с баланса
        if cfg.purchase_cooldown_sec > 0:
            last = await _last_purchase_at(conn, user_id)
            if last is not None:
                wait = cfg.purchase_cooldown_sec - (now_ts - last).total_seconds()
                if wait > 0:
                    raise LimitExceeded(f"Слишком часто. Подождите {int(wait) + 1} сек.")

        # товары и суммы
        products: dict[int, aiosqlite.Row] = {}
        total = 0
        for product_id, qty in cart:
            if qty > cfg.max_qty_per_sku:
                raise LimitExceeded(
                    f"Не больше {cfg.max_qty_per_sku} шт. одного товара за раз"
                )
            async with conn.execute(
                "SELECT * FROM products WHERE id = ? AND is_active = 1", (product_id,)
            ) as cur:
                product = await cur.fetchone()
            if product is None:
                raise NotFound("Товар недоступен")
            products[product_id] = product
            total += int(product["price_kop"]) * qty

        if total > cfg.max_order_kop:
            raise LimitExceeded("Сумма покупки выше лимита на один заказ")

        async with conn.execute(
            "SELECT COALESCE(SUM(amount_kop), 0) AS total FROM orders "
            "WHERE user_id = ? AND status = 'fulfilled' AND created_at >= ?",
            (user_id, _day_start()),
        ) as cur:
            spent_row = await cur.fetchone()
        spent = int(spent_row["total"]) if spent_row else 0
        if spent + total > cfg.max_daily_kop:
            raise LimitExceeded("Достигнут дневной лимит покупок")

        # склад: всё-или-ничего
        stocks: dict[int, int] = {}
        for product_id, qty in cart:
            async with conn.execute(
                "SELECT COUNT(*) AS n FROM product_keys WHERE product_id = ? AND is_used = 0",
                (product_id,),
            ) as cur:
                row = await cur.fetchone()
            free = int(row["n"]) if row else 0
            if free < qty:
                raise OutOfStock(str(products[product_id]["title"]))
            stocks[product_id] = free

        # баланс
        async with conn.execute(
            "SELECT amount_kop FROM balances WHERE tg_id = ?", (user_id,)
        ) as cur:
            balance_row = await cur.fetchone()
        balance = int(balance_row["amount_kop"]) if balance_row else 0
        if balance < total:
            raise InsufficientFunds("Недостаточно средств")

        # выдача
        now = utcnow()
        purchased: list[dict[str, Any]] = []
        order_ids: list[int] = []
        for product_id, qty in cart:
            product = products[product_id]
            amount = int(product["price_kop"]) * qty
            async with conn.execute(
                "INSERT INTO orders(user_id, product_id, amount_kop, status, created_at) "
                "VALUES (?, ?, ?, 'delivering', ?)",
                (user_id, product_id, amount, now),
            ) as cur:
                order_id = int(cur.lastrowid)
            order_ids.append(order_id)

            keys: list[str] = []
            for _ in range(qty):
                keys.append(await _take_key(conn, product_id, order_id))

            await conn.execute(
                "UPDATE orders SET status = 'fulfilled', payload_delivered = ?, delivered_at = ? "
                "WHERE id = ?",
                ("\n".join(keys), now, order_id),
            )
            purchased.append(
                {
                    "order_id": order_id,
                    "product_id": product_id,
                    "title": str(product["title"]),
                    "qty": qty,
                    "keys": keys,
                    "amount_kop": amount,
                    "stock_before": stocks[product_id],
                    "stock_after": stocks[product_id] - qty,
                }
            )

        new_balance = balance - total
        await conn.execute(
            "UPDATE balances SET amount_kop = ?, updated_at = ? WHERE tg_id = ?",
            (new_balance, now, user_id),
        )
        await conn.execute(
            "INSERT INTO ledger(user_id, delta_kop, reason, request_id, balance_after, created_at) "
            "VALUES (?, ?, 'purchase', NULL, ?, ?)",
            (user_id, -total, new_balance, now),
        )

    return {
        "items": purchased,
        "total_kop": total,
        "balance_kop": new_balance,
        "order_ids": order_ids,
    }


async def buy_from_balance(db: Database, cfg: Config, user_id: int, product_id: int) -> dict[str, Any]:
    """Совместимость: покупка одного товара (1 шт.)."""
    result = await buy_cart(db, cfg, user_id, [(product_id, 1)])
    item = result["items"][0]
    return {
        "order_id": item["order_id"],
        "product_title": item["title"],
        "payload": item["keys"][0],
        "amount_kop": item["amount_kop"],
        "balance_kop": result["balance_kop"],
    }
