"""Интеграционный тест: живой Dispatcher + фейковый Bot API (без интернета)."""

from __future__ import annotations

import time

import pytest
import pytest_asyncio
from aiohttp import web
from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.enums import ParseMode
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.types import Update

from duck_shop import jobs
from duck_shop.bot import DedupMiddleware, TestModeMiddleware
from duck_shop.domain import requests as rq
from duck_shop.handlers import admin as admin_handlers
from duck_shop.handlers import client as client_handlers
from duck_shop.handlers import manager as manager_handlers

from .fake_tg import FakeTelegram, Sequencer

USER_ID = 5001
MANAGER_ID = 111


@pytest_asyncio.fixture
async def env(db, cfg):
    fake = FakeTelegram()
    runner = web.AppRunner(fake.app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]

    session = AiohttpSession(api=TelegramAPIServer.from_base(f"http://127.0.0.1:{port}"))
    bot = Bot(cfg.bot_token, session=session, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    dp = Dispatcher(storage=MemoryStorage())
    dp.update.middleware(DedupMiddleware(db))
    dp.include_router(admin_handlers.build_router(db, cfg))
    dp.include_router(manager_handlers.build_router(db, cfg))
    dp.include_router(client_handlers.build_router(db, cfg))

    seq = Sequencer()

    def chat(chat_id: int) -> dict:
        return {
            "id": chat_id,
            "type": "private" if chat_id > 0 else "supergroup",
            "title": "Managers",
        }

    def user(user_id: int) -> dict:
        return {"id": user_id, "is_bot": False, "first_name": "U", "username": f"u{user_id}"}

    def message_payload(chat_id: int, from_id: int, text: str | None = None,
                        reply_to: dict | None = None, photo: str | None = None) -> dict:
        payload = {
            "message_id": seq.message_id(),
            "date": int(time.time()),
            "chat": chat(chat_id),
            "from": user(from_id),
        }
        if text is not None:
            payload["text"] = text
        if photo is not None:
            payload["photo"] = [
                {"file_id": photo, "file_unique_id": "uniq1", "width": 300, "height": 300},
                {"file_id": photo + "_big", "file_unique_id": "uniq2", "width": 800, "height": 800},
            ]
        if reply_to is not None:
            payload["reply_to_message"] = reply_to
        return payload

    async def feed_message(chat_id: int, from_id: int, text: str | None = None,
                           reply_to: dict | None = None, photo: str | None = None) -> dict:
        payload = message_payload(chat_id, from_id, text, reply_to, photo)
        await dp.feed_update(bot, Update.model_validate({"update_id": seq.next(), "message": payload}))
        return payload

    async def feed_callback(from_id: int, chat_id: int, data: str) -> None:
        payload = {
            "id": str(seq.next()),
            "from": user(from_id),
            "chat_instance": "ci",
            "data": data,
            "message": message_payload(chat_id, 42, text="card"),
        }
        await dp.feed_update(
            bot, Update.model_validate({"update_id": seq.next(), "callback_query": payload})
        )

    class Env:
        pass

    e = Env()
    e.fake = fake
    e.bot = bot
    e.dp = dp
    e.cfg = cfg
    e.feed_message = feed_message
    e.feed_callback = feed_callback
    e.card = None
    yield e

    await bot.session.close()
    await runner.cleanup()


async def _open_topup_request(env, amount: str = "1000") -> int:
    await env.feed_message(USER_ID, USER_ID, "/start")
    await env.feed_callback(USER_ID, USER_ID, "menu:topup")
    await env.feed_message(USER_ID, USER_ID, amount)

    request = (await rq.list_for_user(env.db_ref, USER_ID))[0]  # type: ignore[attr-defined]
    return int(request["id"])


async def test_full_topup_via_telegram(env, db):
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg

    card = env.fake.last_to(cfg.manager_chat_id)
    assert "ПОПОЛНЕНИЕ" in card["text"]
    assert "1 000 ₽" in card["text"]

    request = await rq.get_request(db, request_id)
    assert request["card_message_id"] is not None
    assert request["status"] == rq.PENDING_REVIEW

    # менеджер принимает заявку
    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:take")
    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.IN_REVIEW
    prompt = env.fake.last_to(cfg.manager_chat_id)
    assert "QR" in prompt["text"]

    # менеджер отвечает на карточку ссылкой СБП
    card_message = {
        "message_id": int(request["card_message_id"]),
        "date": int(time.time()),
        "chat": {"id": cfg.manager_chat_id, "type": "supergroup"},
        "from": {"id": 42, "is_bot": True, "first_name": "DuckBot"},
        "text": "card",
    }
    await env.feed_message(
        cfg.manager_chat_id, MANAGER_ID,
        "https://qr.nspk.ru/AS1A0000000000000000000000000",
        reply_to=card_message,
    )

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.AWAITING_PAYMENT

    details = env.fake.last_to(USER_ID)
    assert "К оплате" in details["text"]
    assert "Осталось" in details["text"], "у клиента должен быть таймер оплаты"
    assert f"pay:{request_id}" in str(details["reply_markup"])

    # клиент нажимает «Я оплатил»
    await env.feed_callback(USER_ID, USER_ID, f"pay:{request_id}")
    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.PAYMENT_REPORTED

    # менеджер подтверждает оплату
    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:paid")
    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.COMPLETED

    confirmation = env.fake.last_to(USER_ID)
    assert "Баланс пополнен" in confirmation["text"]
    assert "1 000 ₽" in confirmation["text"]
    assert await rq.get_balance(db, USER_ID) == 100_000


async def test_foreign_link_is_rejected(env, db):
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg
    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:take")

    request = await rq.get_request(db, request_id)
    card_message = {
        "message_id": int(request["card_message_id"]),
        "date": int(time.time()),
        "chat": {"id": cfg.manager_chat_id, "type": "supergroup"},
        "from": {"id": 42, "is_bot": True, "first_name": "DuckBot"},
        "text": "card",
    }
    await env.feed_message(
        cfg.manager_chat_id, MANAGER_ID, "https://example.com/pay", reply_to=card_message
    )

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.IN_REVIEW
    assert "Домен не из списка" in env.fake.last_to(cfg.manager_chat_id)["text"]


async def test_decline_notifies_client(env, db):
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg
    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:dr:fraud")

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.DECLINED
    assert "подозрение на фрод" in request["decline_reason"]
    assert "отклонена" in env.fake.last_to(USER_ID)["text"].lower()


async def test_large_amount_requires_attention(env, db):
    """Сумма сверх лимита отклоняется на этапе ввода."""
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")
    await env.feed_callback(USER_ID, USER_ID, "menu:topup")
    await env.feed_message(USER_ID, USER_ID, "999999999")
    assert "Не понял сумму" in env.fake.last_to(USER_ID)["text"]
    assert not await rq.list_for_user(db, USER_ID)


async def test_qr_photo_is_forwarded_to_client(env, db):
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg
    request = await rq.get_request(db, request_id)

    card_message = {
        "message_id": int(request["card_message_id"]),
        "date": int(time.time()),
        "chat": {"id": cfg.manager_chat_id, "type": "supergroup"},
        "from": {"id": 42, "is_bot": True, "first_name": "DuckBot"},
        "text": "card",
    }
    await env.feed_message(cfg.manager_chat_id, MANAGER_ID, reply_to=card_message, photo="QR_FILE_ID")

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.AWAITING_PAYMENT

    photos = [p for method, p in env.fake.calls if method == "sendPhoto"]
    assert photos, "QR должен уйти клиенту картинкой"
    assert int(photos[-1]["chat_id"]) == USER_ID
    assert photos[-1]["photo"].endswith("_big")  # берём максимальное разрешение


async def test_run_starts_polling_against_fake_api(tmp_path):
    """Проверяем реальный путь запуска: Bot + Dispatcher + polling + планировщик."""
    import asyncio

    from aiohttp import web

    from duck_shop.bot import run
    from duck_shop.config import Config
    from duck_shop.db import Database

    fake = FakeTelegram()
    runner = web.AppRunner(fake.app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]

    cfg = Config(
        bot_token="123456:TEST",
        manager_chat_id=-1001234567890,
        manager_ids=(111,),
        db_path=str(tmp_path / "bot.db"),
        api_base_url=f"http://127.0.0.1:{port}",
    )

    task = asyncio.create_task(run(cfg))
    try:
        for _ in range(50):
            await asyncio.sleep(0.1)
            if any(method == "getUpdates" for method, _ in fake.calls):
                break
        assert any(method == "getUpdates" for method, _ in fake.calls), "polling не стартовал"
        assert any(method == "deleteWebhook" for method, _ in fake.calls)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        await runner.cleanup()


async def test_buy_whole_showcase_and_no_double_spend(env, db):
    """Сценарий: клиент с балансом выкупает всю витрину; двойной клик не списывает дважды."""
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")

    await db.execute(
        "INSERT INTO products(sku, title, description, price_kop, delivery_type, is_active) "
        "VALUES ('whale', 'Витрина', 'd', ?, 'auto', 1)",
        (10_000,),
    )
    row = await db.fetchone("SELECT id FROM products WHERE sku = 'whale'")
    pid = int(row["id"])
    for i in range(2):
        await db.execute(
            "INSERT INTO product_keys(product_id, value) VALUES (?, ?)", (pid, f"WHALE-{i}")
        )
    await db.execute("UPDATE balances SET amount_kop = ? WHERE tg_id = ?", (100_000, USER_ID))

    await env.feed_callback(USER_ID, USER_ID, "menu:catalog")
    await env.feed_callback(USER_ID, USER_ID, "cart:preview")

    preview = env.fake.last_edit()
    assert "Выкуп витрины" in preview["text"]

    token_row = await db.fetchone("SELECT token FROM cart_tokens ORDER BY rowid DESC LIMIT 1")
    token = token_row["token"]

    await env.feed_callback(USER_ID, USER_ID, f"cart:ok:{token}")

    messages = env.fake.to_chat(USER_ID)
    assert any("<code>WHALE-" in m["text"] for m in messages), "ключи должны прийти клиенту"
    assert await rq.get_balance(db, USER_ID) == 80_000

    orders = await db.fetchall("SELECT * FROM orders WHERE user_id = ?", (USER_ID,))
    assert len(orders) == 1
    assert orders[0]["status"] == "fulfilled"

    # повторное нажатие той же кнопки (или двойной клик) — без второго списания
    await env.feed_callback(USER_ID, USER_ID, f"cart:ok:{token}")
    assert await rq.get_balance(db, USER_ID) == 80_000
    orders = await db.fetchall("SELECT * FROM orders WHERE user_id = ?", (USER_ID,))
    assert len(orders) == 1

    # склад кончился → менеджеру пришёл алерт
    alerts = [m for m in env.fake.to_chat(env.cfg.manager_chat_id) if "Заканчивается товар" in m["text"]]
    assert alerts, "должен быть алерт о низком остатке"
    assert "осталось 0" in alerts[-1]["text"]


async def test_admin_panel_approves_and_resets(env, db):
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")

    await env.feed_message(MANAGER_ID, MANAGER_ID, f"/user {USER_ID}")
    card = env.fake.last_to(MANAGER_ID)
    assert str(USER_ID) in card["text"]

    await env.feed_callback(MANAGER_ID, MANAGER_ID, f"adm:approve:{USER_ID}")
    user = await rq.get_user(db, USER_ID)
    assert user["verified_at"] is not None

    await env.feed_callback(MANAGER_ID, MANAGER_ID, f"adm:reset:{USER_ID}")
    user = await rq.get_user(db, USER_ID)
    assert user["topup_reset_at"] is not None


async def test_admin_commands_are_ignored_for_regular_users(env, db):
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")
    await env.feed_message(USER_ID, USER_ID, "/approve 999999")
    assert not any("Пополнения открыты" in p.get("text", "") for _, p in env.fake.calls)


async def test_test_mode_hides_bot_from_non_admins(tmp_path):
    """TEST_MODE=1: обычный пользователь видит только заглушку, админ работает как обычно."""
    import asyncio

    from aiohttp import web

    from aiogram import Bot, Dispatcher
    from aiogram.client.default import DefaultBotProperties
    from aiogram.client.session.aiohttp import AiohttpSession
    from aiogram.client.telegram import TelegramAPIServer
    from aiogram.enums import ParseMode
    from aiogram.fsm.storage.memory import MemoryStorage
    from aiogram.types import Update

    from duck_shop.config import Config
    from duck_shop.db import Database

    fake = FakeTelegram()
    runner = web.AppRunner(fake.app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]

    cfg = Config(
        bot_token="123456:TEST",
        manager_chat_id=-1001234567890,
        manager_ids=(111,),
        admin_id=111,
        db_path=str(tmp_path / "mode.db"),
        api_base_url=f"http://127.0.0.1:{port}",
        test_mode=True,
    )
    session = AiohttpSession(api=TelegramAPIServer.from_base(cfg.api_base_url))
    bot = Bot(cfg.bot_token, session=session, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    dp = Dispatcher(storage=MemoryStorage())
    gate = TestModeMiddleware(cfg)
    dp.message.middleware(gate)
    dp.callback_query.middleware(gate)
    dp.include_router(client_handlers.build_router(_db := Database(":memory:"), cfg))
    await _db.connect()

    async def feed(chat_id: int, user_id: int) -> None:
        payload = {
            "update_id": chat_id * 10 + user_id,
            "message": {
                "message_id": 1,
                "date": 1700000000,
                "chat": {"id": chat_id, "type": "private"},
                "from": {"id": user_id, "is_bot": False, "first_name": "U"},
                "text": "/start",
            },
        }
        await dp.feed_update(bot, Update.model_validate(payload))

    try:
        await feed(5001, 5001)
        texts_to_user = [p.get("text", "") for p in fake.to_chat(5001)]
        assert any("тестировании" in t for t in texts_to_user)
        assert not any("Утка-магазин" in t for t in texts_to_user)

        await feed(111, 111)
        texts_to_admin = [p.get("text", "") for p in fake.to_chat(111)]
        assert any("Утка-магазин" in t for t in texts_to_admin)
    finally:
        await bot.session.close()
        await runner.cleanup()
        await _db.close()


async def test_expiry_closes_request_and_removes_pay_button(env, db):
    """Таймер 30 минут: по истечении заявка закрывается, кнопка «Я оплатил» исчезает."""
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg

    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:take")
    request = await rq.get_request(db, request_id)
    card_message = {
        "message_id": int(request["card_message_id"]),
        "date": int(time.time()),
        "chat": {"id": cfg.manager_chat_id, "type": "supergroup"},
        "from": {"id": 42, "is_bot": True, "first_name": "DuckBot"},
        "text": "card",
    }
    await env.feed_message(
        cfg.manager_chat_id, MANAGER_ID, "https://qr.nspk.ru/TIMER", reply_to=card_message
    )

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.AWAITING_PAYMENT
    assert request["client_message_id"] is not None

    await db.execute(
        "UPDATE requests SET expires_at = '2000-01-01T00:00:00+00:00' WHERE id = ?",
        (request_id,),
    )
    await jobs.tick(env.bot, cfg, db)

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.EXPIRED
    assert request["closed_at"] is not None

    client_texts = [p.get("text", "") for p in env.fake.to_chat(USER_ID)]
    assert any("истекла и закрыта" in t for t in client_texts)

    edits = env.fake.edits()
    expired_edits = [e for e in edits if "закрыта по таймеру" in e.get("text", "")]
    assert expired_edits, "сообщение клиента должно быть обновлено"
    markup = str(expired_edits[-1].get("reply_markup", ""))
    assert "pay:" not in markup
    assert "menu:catalog" in markup

    manager_edits = [e for e in edits if "Закрыта по таймеру" in e.get("text", "")]
    assert manager_edits, "карточка менеджера должна показать, что заявка закрыта"


@pytest.mark.parametrize(
    "link,label",
    [
        ("https://pay.platega.io/pay/abc123", "Platega"),
        ("https://payment.platega/pay/abc123", "Platega"),
        ("https://pay.paritypay.net/inv/1", "ParityPay"),
        ("https://roskassa.net/pay/2", "Roskassa"),
    ],
)
async def test_manager_can_send_non_sbp_links(env, db, link, label):
    """Менеджер может прислать не только НСПК: Platega, ParityPay, Roskassa."""
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg
    await env.feed_callback(MANAGER_ID, cfg.manager_chat_id, f"rq:{request_id}:take")

    request = await rq.get_request(db, request_id)
    card_message = {
        "message_id": int(request["card_message_id"]),
        "date": int(time.time()),
        "chat": {"id": cfg.manager_chat_id, "type": "supergroup"},
        "from": {"id": 42, "is_bot": True, "first_name": "DuckBot"},
        "text": "card",
    }
    await env.feed_message(cfg.manager_chat_id, MANAGER_ID, link, reply_to=card_message)

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.AWAITING_PAYMENT

    client_message = env.fake.last_to(USER_ID)
    assert label in client_message["text"]
    assert link in str(client_message.get("reply_markup", ""))

    card_text = env.fake.last_edit()["text"]
    assert label in card_text
    assert link in card_text


async def test_link_without_reply_attaches_to_single_request(env, db):
    """Менеджер кинул ссылку в чат без reply — привязываем к единственной заявке."""
    env.db_ref = db
    request_id = await _open_topup_request(env)
    cfg = env.cfg

    await env.feed_message(
        cfg.manager_chat_id,
        MANAGER_ID,
        "https://payment.platega.com?id=a81f9e4a-f1e5-4748-8b45-ba0cf10c4262&mh=b50f2869",
    )

    request = await rq.get_request(db, request_id)
    assert request["status"] == rq.AWAITING_PAYMENT
    client_message = env.fake.last_to(USER_ID)
    assert "Platega" in client_message["text"]
    assert "payment.platega.com" in str(client_message.get("reply_markup", ""))


async def test_link_without_reply_and_many_requests_asks_to_reply(env, db):
    env.db_ref = db
    cfg = env.cfg
    await rq.ensure_user(db, 5001, "u1")
    await rq.ensure_user(db, 5002, "u2")
    await rq.create_topup(db, cfg, 5001, 10_000)
    await rq.create_topup(db, cfg, 5002, 10_000)

    await env.feed_message(
        cfg.manager_chat_id, MANAGER_ID, "https://qr.nspk.ru/AMBIGUOUS"
    )

    warning = env.fake.last_to(cfg.manager_chat_id)["text"]
    assert "к какой заявке" in warning
    requests = await rq.list_awaiting_details(db, limit=5)
    assert len(requests) == 2
    assert all(row["status"] == rq.PENDING_REVIEW for row in requests)


async def test_admin_diag_shows_config(env, db):
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")
    await env.feed_message(MANAGER_ID, MANAGER_ID, "/diag")

    text = env.fake.last_to(MANAGER_ID)["text"]
    assert "Диагностика" in text
    assert "aiogram" in text
    assert "Таймер оплаты: 30 мин" in text
    assert "platega.com" in text
    assert "Нет в списке" not in text


async def test_admin_diag_is_ignored_for_regular_users(env, db):
    env.db_ref = db
    await env.feed_message(USER_ID, USER_ID, "/start")
    await env.feed_message(USER_ID, USER_ID, "/diag")
    assert not any("Диагностика" in p.get("text", "") for _, p in env.fake.calls)


async def test_admin_check_link_accepts_and_rejects(env, db):
    env.db_ref = db

    await env.feed_message(MANAGER_ID, MANAGER_ID, "/check https://payment.platega.com?id=1&mh=2")
    ok = env.fake.last_to(MANAGER_ID)["text"]
    assert "принята" in ok and "Platega" in ok

    await env.feed_message(MANAGER_ID, MANAGER_ID, "/check https://payment.platega.com.evil.io/x")
    bad = env.fake.last_to(MANAGER_ID)["text"]
    assert "не принята" in bad
    assert "platega.com" in bad  # подсказка со списком доменов


async def test_admin_check_link_usage(env, db):
    env.db_ref = db
    await env.feed_message(MANAGER_ID, MANAGER_ID, "/check")
    assert "Использование" in env.fake.last_to(MANAGER_ID)["text"]
