from __future__ import annotations

import pytest

from duck_shop.domain import catalog
from duck_shop.domain import requests as rq
from duck_shop.money import fmt_rub


async def _make_user(db, tg_id: int = 5001) -> None:
    await rq.ensure_user(db, tg_id, "duck_user")


async def _make_product(db, price: int = 50_000, keys: int = 3) -> int:
    await db.execute(
        "INSERT INTO products(sku, title, description, price_kop, delivery_type, is_active) "
        "VALUES ('sku1', 'Товар', 'desc', ?, 'auto', 1)",
        (price,),
    )
    row = await db.fetchone("SELECT id FROM products WHERE sku = 'sku1'")
    assert row is not None
    product_id = int(row["id"])
    for i in range(keys):
        await db.execute(
            "INSERT INTO product_keys(product_id, value) VALUES (?, ?)",
            (product_id, f"KEY-{i}"),
        )
    return product_id


async def test_full_topup_flow(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 100_000)
    assert request["status"] == rq.PENDING_REVIEW

    request = await rq.accept(db, int(request["id"]), 111)
    assert request["status"] == rq.IN_REVIEW

    request, details = await rq.attach_details(
        db, cfg, int(request["id"]),
        kind="nspk_link", file_id=None, url="https://qr.nspk.ru/abc",
        actor_tg_id=111, amount_hint_kop=100_000,
    )
    assert request["status"] == rq.AWAITING_PAYMENT
    assert details["url"] == "https://qr.nspk.ru/abc"

    request = await rq.report_paid(db, int(request["id"]), 5001)
    assert request["status"] == rq.PAYMENT_REPORTED

    result = await rq.confirm_paid(db, int(request["id"]), 111)
    assert result["kind"] == "topup"
    assert result["balance_kop"] == 100_000

    request = await rq.get_request(db, int(request["id"]))
    assert request["status"] == rq.COMPLETED
    assert await rq.get_balance(db, 5001) == 100_000

    ledger = await db.fetchall("SELECT * FROM ledger WHERE user_id = 5001")
    assert len(ledger) == 1
    assert ledger[0]["delta_kop"] == 100_000


async def test_double_confirm_is_rejected(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 50_000)
    await rq.accept(db, int(request["id"]), 111)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="FILEID", url=None, actor_tg_id=111
    )
    await rq.confirm_paid(db, int(request["id"]), 111)

    with pytest.raises(rq.InvalidTransition):
        await rq.confirm_paid(db, int(request["id"]), 111)

    assert await rq.get_balance(db, 5001) == 50_000
    assert len(await db.fetchall("SELECT * FROM ledger")) == 1


async def test_confirm_directly_from_awaiting_payment(db, cfg):
    """Менеджер увидел платёж, хотя клиент не нажимал «Я оплатил»."""
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 30_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    result = await rq.confirm_paid(db, int(request["id"]), 111)
    assert result["balance_kop"] == 30_000


async def test_purchase_delivers_key(db, cfg):
    await _make_user(db)
    product_id = await _make_product(db, price=99_000, keys=2)
    product = await catalog.get_product(db, product_id)
    assert product is not None

    request = await rq.create_purchase(db, cfg, 5001, product)
    assert request["kind"] == "purchase"
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="nspk_link", file_id=None,
        url="https://qr.nspk.ru/pay", actor_tg_id=111,
    )
    result = await rq.confirm_paid(db, int(request["id"]), 111)
    assert result["kind"] == "purchase"
    assert result["payload"] == "KEY-0"

    order = await db.fetchone("SELECT * FROM orders WHERE id = ?", (result["order_id"],))
    assert order["status"] == "fulfilled"
    assert order["payload_delivered"] == "KEY-0"
    assert await catalog.stock_of(db, product_id) == 1

    # баланс не менялся: покупка оплачена напрямую
    assert await rq.get_balance(db, 5001) == 0


async def test_purchase_without_keys_rolls_back(db, cfg):
    await _make_user(db)
    product_id = await _make_product(db, price=10_000, keys=0)
    product = await catalog.get_product(db, product_id)
    request = await rq.create_purchase(db, cfg, 5001, product)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    with pytest.raises(catalog.OutOfStock):
        await rq.confirm_paid(db, int(request["id"]), 111)

    request = await rq.get_request(db, int(request["id"]))
    assert request["status"] == rq.AWAITING_PAYMENT  # транзакция откатилась
    order = await db.fetchone("SELECT * FROM orders WHERE id = ?", (request["ref_id"],))
    assert order["status"] == "pending"


async def test_instant_purchase_from_balance(db, cfg):
    await _make_user(db)
    await db.execute("UPDATE balances SET amount_kop = ? WHERE tg_id = ?", (100_000, 5001))
    product_id = await _make_product(db, price=60_000, keys=1)

    delivery = await catalog.buy_from_balance(db, cfg, 5001, product_id)
    assert delivery["payload"] == "KEY-0"
    assert delivery["balance_kop"] == 40_000
    assert await catalog.stock_of(db, product_id) == 0

    with pytest.raises(catalog.OutOfStock):
        await catalog.buy_from_balance(db, cfg, 5001, product_id)


async def test_insufficient_funds(db, cfg):
    await _make_user(db)
    product_id = await _make_product(db, price=60_000, keys=1)
    with pytest.raises(catalog.InsufficientFunds):
        await catalog.buy_from_balance(db, cfg, 5001, product_id)


async def test_active_request_limit(db, cfg):
    await _make_user(db)
    await rq.create_topup(db, cfg, 5001, 20_000)
    with pytest.raises(rq.LimitExceeded):
        await rq.create_topup(db, cfg, 5001, 20_000)


async def test_decline_cancels_pending_order(db, cfg):
    await _make_user(db)
    product_id = await _make_product(db, price=10_000, keys=1)
    product = await catalog.get_product(db, product_id)
    request = await rq.create_purchase(db, cfg, 5001, product)

    request = await rq.decline(db, int(request["id"]), 111, "не поступила оплата")
    assert request["status"] == rq.DECLINED
    order = await db.fetchone("SELECT * FROM orders WHERE id = ?", (request["ref_id"],))
    assert order["status"] == "canceled"

    with pytest.raises(rq.InvalidTransition):
        await rq.confirm_paid(db, int(request["id"]), 111)


async def test_cancel_after_details_is_blocked(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 20_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    with pytest.raises(rq.InvalidTransition):
        await rq.cancel(db, int(request["id"]), 5001)


async def test_expire_and_late_payment(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 20_000)
    await db.execute(
        "UPDATE requests SET expires_at = '2000-01-01T00:00:00+00:00' WHERE id = ?",
        (int(request["id"]),),
    )
    expired = await rq.expire_due(db)
    assert [int(row["id"]) for row in expired] == [int(request["id"])]
    assert (await rq.get_request(db, int(request["id"])))["status"] == rq.EXPIRED

    result = await rq.confirm_paid(db, int(request["id"]), 111)
    assert result["balance_kop"] == 20_000
    request = await rq.get_request(db, int(request["id"]))
    assert request["status"] == rq.COMPLETED
    assert request["late_payment"] == 1


async def test_find_by_card_message(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 20_000)
    await rq.set_card_message(db, int(request["id"]), cfg.manager_chat_id, 777)
    found = await rq.find_by_message(db, cfg.manager_chat_id, 777)
    assert found is not None
    assert int(found["id"]) == int(request["id"])

    await rq.set_prompt_message(db, int(request["id"]), 888)
    found = await rq.find_by_message(db, cfg.manager_chat_id, 888)
    assert found is not None

    assert await rq.find_by_message(db, cfg.manager_chat_id, 999) is None


async def test_payment_not_found_returns_to_awaiting(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 20_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    await rq.report_paid(db, int(request["id"]), 5001)
    request = await rq.mark_not_paid(db, int(request["id"]), 111)
    assert request["status"] == rq.AWAITING_PAYMENT


async def test_revoke_details_resets_request(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 20_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="nspk_link", file_id=None,
        url="https://qr.nspk.ru/x", actor_tg_id=111,
    )
    request = await rq.revoke_details(db, int(request["id"]), 111)
    assert request["status"] == rq.IN_REVIEW
    assert await rq.latest_details(db, int(request["id"])) is None


def test_money_formatting():
    assert fmt_rub(100_000) == "1 000 ₽"
    assert fmt_rub(100_042) == "1 000,42 ₽"
    assert fmt_rub(0) == "0 ₽"


async def test_paid_without_stock_then_restock(db, cfg):
    """Деньги пришли, ключей нет: заявка уходит в статус «оплата получена», потом выдаём."""
    await _make_user(db)
    product_id = await _make_product(db, price=10_000, keys=0)
    product = await catalog.get_product(db, product_id)
    request = await rq.create_purchase(db, cfg, 5001, product)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )

    with pytest.raises(catalog.OutOfStock):
        await rq.confirm_paid(db, int(request["id"]), 111)

    request = await rq.mark_paid_no_stock(db, int(request["id"]), 111)
    assert request["status"] == rq.PAID
    assert request["paid_at"] is not None

    # пополнили склад
    await db.execute(
        "INSERT INTO product_keys(product_id, value) VALUES (?, 'RESTOCK-1')", (product_id,)
    )

    result = await rq.confirm_paid(db, int(request["id"]), 111)
    assert result["payload"] == "RESTOCK-1"
    request = await rq.get_request(db, int(request["id"]))
    assert request["status"] == rq.COMPLETED


async def test_expired_purchase_cancels_pending_order(db, cfg):
    await _make_user(db)
    product_id = await _make_product(db, price=10_000, keys=1)
    product = await catalog.get_product(db, product_id)
    request = await rq.create_purchase(db, cfg, 5001, product)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    await db.execute(
        "UPDATE requests SET expires_at = '2000-01-01T00:00:00+00:00' WHERE id = ?",
        (int(request["id"]),),
    )

    expired = await rq.expire_due(db)
    assert [int(row["id"]) for row in expired] == [int(request["id"])]

    request = await rq.get_request(db, int(request["id"]))
    assert request["status"] == rq.EXPIRED
    assert request["closed_at"] is not None
    order = await db.fetchone("SELECT * FROM orders WHERE id = ?", (request["ref_id"],))
    assert order["status"] == "canceled"
    # ключи остались на складе
    assert await catalog.stock_of(db, product_id) == 1


async def test_paid_request_is_not_expired_by_timer(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 10_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    await rq.mark_paid_no_stock(db, int(request["id"]), 111)
    await db.execute(
        "UPDATE requests SET expires_at = '2000-01-01T00:00:00+00:00' WHERE id = ?",
        (int(request["id"]),),
    )
    assert await rq.expire_due(db) == []
    assert (await rq.get_request(db, int(request["id"])))["status"] == rq.PAID


async def test_countdown_update_queue(db, cfg):
    await _make_user(db)
    request = await rq.create_topup(db, cfg, 5001, 10_000)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    await rq.set_client_message(db, int(request["id"]), 555)

    due = await rq.due_countdown(db, interval_min=5)
    assert [int(row["id"]) for row in due] == [int(request["id"])]

    await rq.mark_countdown_edited(db, int(request["id"]))
    assert await rq.due_countdown(db, interval_min=5) == []
