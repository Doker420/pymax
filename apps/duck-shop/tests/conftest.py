from __future__ import annotations

import pytest
import pytest_asyncio

from duck_shop.config import Config
from duck_shop.db import Database


@pytest.fixture
def cfg() -> Config:
    return Config(
        bot_token="123456:TEST",
        manager_chat_id=-1001234567890,
        manager_ids=(111,),
        admin_id=111,
        db_path=":memory:",
        request_ttl_min=30,
        accept_sla_min=10,
        min_topup_kop=10_000,
        max_topup_kop=1_000_000,
        max_active_requests=1,
        payment_domains=(
            "qr.nspk.ru",
            "sbp.nspk.ru",
            "nspk.ru",
            "platega.io",
            "platega.com",
            "payment.platega",
            "roskassa.net",
            "paritypay.net",
        ),
        new_user_hold_hours=0,
        topup_limit_per_day=1,
        purchase_cooldown_sec=0,
        max_qty_per_sku=3,
        low_stock_threshold=1,
    )


@pytest_asyncio.fixture
async def db() -> Database:
    database = Database(":memory:")
    await database.connect()
    yield database
    await database.close()
