"""Выкуп витрины: атомарность, лимиты, одноразовые токены."""

from __future__ import annotations

import dataclasses

import pytest

from duck_shop.domain import cart as cart_tokens
from duck_shop.domain import catalog
from duck_shop.domain import requests as rq

USER = 6001


async def _prepare(db, balance: int = 1_000_000):
    await rq.ensure_user(db, USER, "whale")
    await db.execute("UPDATE balances SET amount_kop = ? WHERE tg_id = ?", (balance, USER))


async def _product(db, sku: str, price: int, keys: int) -> int:
    await db.execute(
        "INSERT INTO products(sku, title, description, price_kop, delivery_type, is_active) "
        "VALUES (?, ?, 'd', ?, 'auto', 1)",
        (sku, f"Товар {sku}", price),
    )
    row = await db.fetchone("SELECT id FROM products WHERE sku = ?", (sku,))
    assert row is not None
    pid = int(row["id"])
    for i in range(keys):
        await db.execute(
            "INSERT INTO product_keys(product_id, value) VALUES (?, ?)", (pid, f"{sku}-{i}")
        )
    return pid


async def test_bulk_purchase_is_atomic(db, cfg):
    await _prepare(db, 1_000_000)
    p1 = await _product(db, "a", 100_000, 5)
    p2 = await _product(db, "b", 200_000, 3)

    result = await catalog.buy_cart(db, cfg, USER, [(p1, 2), (p2, 1)])

    assert result["total_kop"] == 400_000
    assert result["balance_kop"] == 600_000
    assert [item["qty"] for item in result["items"]] == [2, 1]
    assert len(result["items"][0]["keys"]) == 2
    assert await catalog.stock_of(db, p1) == 3
    assert await catalog.stock_of(db, p2) == 2

    orders = await db.fetchall("SELECT * FROM orders WHERE user_id = ?", (USER,))
    assert len(orders) == 2
    assert all(row["status"] == "fulfilled" for row in orders)

    ledger = await db.fetchall("SELECT * FROM ledger WHERE user_id = ?", (USER,))
    assert len(ledger) == 1
    assert ledger[0]["delta_kop"] == -400_000
    assert await rq.get_balance(db, USER) == 600_000


async def test_missing_stock_rolls_back_everything(db, cfg):
    await _prepare(db, 1_000_000)
    p1 = await _product(db, "a", 100_000, 5)
    p2 = await _product(db, "b", 200_000, 0)

    with pytest.raises(catalog.OutOfStock) as exc:
        await catalog.buy_cart(db, cfg, USER, [(p1, 2), (p2, 1)])
    assert "Товар b" in str(exc.value)

    assert await rq.get_balance(db, USER) == 1_000_000
    assert await catalog.stock_of(db, p1) == 5
    assert not await db.fetchall("SELECT * FROM orders")


async def test_qty_per_sku_limit(db, cfg):
    await _prepare(db)
    p1 = await _product(db, "a", 10_000, 10)
    with pytest.raises(catalog.LimitExceeded):
        await catalog.buy_cart(db, cfg, USER, [(p1, cfg.max_qty_per_sku + 1)])


async def test_order_amount_limit(db, cfg):
    await _prepare(db)
    p1 = await _product(db, "a", 1_000_000, 5)
    tight = dataclasses.replace(cfg, max_order_kop=1_500_000)
    with pytest.raises(catalog.LimitExceeded):
        await catalog.buy_cart(db, tight, USER, [(p1, 2)])


async def test_daily_limit(db, cfg):
    await _prepare(db)
    p1 = await _product(db, "a", 100_000, 10)
    tight = dataclasses.replace(cfg, max_daily_kop=150_000)

    await catalog.buy_cart(db, tight, USER, [(p1, 1)])
    with pytest.raises(catalog.LimitExceeded):
        await catalog.buy_cart(db, tight, USER, [(p1, 1)])


async def test_cooldown_between_purchases(db, cfg):
    await _prepare(db)
    p1 = await _product(db, "a", 10_000, 10)
    slow = dataclasses.replace(cfg, purchase_cooldown_sec=60)
    await catalog.buy_cart(db, slow, USER, [(p1, 1)])
    with pytest.raises(catalog.LimitExceeded):
        await catalog.buy_cart(db, slow, USER, [(p1, 1)])


async def test_stock_before_after_reported(db, cfg):
    await _prepare(db)
    p1 = await _product(db, "a", 10_000, 2)
    result = await catalog.buy_cart(db, cfg, USER, [(p1, 1)])
    item = result["items"][0]
    assert item["stock_before"] == 2
    assert item["stock_after"] == 1


async def test_cart_token_is_single_use(db, cfg):
    await _prepare(db)
    await _product(db, "a", 10_000, 3)

    token = await cart_tokens.create_token(db, USER, [(1, 1)])
    assert await cart_tokens.consume_token(db, token, USER) == [(1, 1)]
    assert await cart_tokens.consume_token(db, token, USER) is None


async def test_cart_token_belongs_to_user(db, cfg):
    await _prepare(db)
    token = await cart_tokens.create_token(db, USER, [(1, 1)])
    assert await cart_tokens.consume_token(db, token, 999999) is None
    assert await cart_tokens.consume_token(db, token, USER) == [(1, 1)]
