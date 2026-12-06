"""Правила пополнений: новичок, лимит 24 ч, максимум 10 000 ₽, сброс админом."""

from __future__ import annotations

import dataclasses
from datetime import datetime, timedelta, timezone

import pytest

from duck_shop.domain import requests as rq
from duck_shop.domain import users as users_domain
from duck_shop.domain.errors import TopupBlocked

USER = 7001


async def _user(db, tg_id: int = USER):
    return await rq.ensure_user(db, tg_id, "newbie")


async def _complete_topup(db, cfg, amount: int = 50_000):
    request = await rq.create_topup(db, cfg, USER, amount)
    await rq.attach_details(
        db, cfg, int(request["id"]), kind="qr", file_id="F", url=None, actor_tg_id=111
    )
    await rq.confirm_paid(db, int(request["id"]), 111)
    return request


def _hold_cfg(cfg):
    return dataclasses.replace(cfg, new_user_hold_hours=24)


async def test_new_user_cannot_topup_until_approved(db, cfg):
    strict = _hold_cfg(cfg)
    user = await _user(db)

    with pytest.raises(TopupBlocked) as exc:
        await users_domain.check_topup_allowed(db, strict, user)
    assert exc.value.reason == "new_user"

    with pytest.raises(TopupBlocked):
        await rq.create_topup(db, strict, USER, 10_000)

    await users_domain.approve_topups(db, USER, actor_tg_id=111)
    user = await _user(db)
    await users_domain.check_topup_allowed(db, strict, user)  # не кидает

    request = await rq.create_topup(db, strict, USER, 10_000)
    assert request["status"] == rq.PENDING_REVIEW


async def test_new_user_unblocks_automatically_after_hold(db, cfg):
    strict = _hold_cfg(cfg)
    await _user(db)
    old = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat(timespec="seconds")
    await db.execute("UPDATE users SET created_at = ? WHERE tg_id = ?", (old, USER))

    user = await rq.get_user(db, USER)
    await users_domain.check_topup_allowed(db, strict, user)
    request = await rq.create_topup(db, strict, USER, 10_000)
    assert request["kind"] == "topup"


async def test_daily_topup_limit_and_admin_reset(db, cfg):
    await _user(db)
    await _complete_topup(db, cfg, 50_000)

    user = await rq.get_user(db, USER)
    usage = await users_domain.topup_usage(db, cfg, user)
    assert usage["used"] == 1
    assert usage["next_at"] is not None

    with pytest.raises(TopupBlocked) as exc:
        await users_domain.check_topup_allowed(db, cfg, user)
    assert exc.value.reason == "daily_limit"

    # админ сбросил лимит
    await users_domain.reset_topup_limit(db, USER, actor_tg_id=111)
    user = await rq.get_user(db, USER)
    await users_domain.check_topup_allowed(db, cfg, user)
    request = await rq.create_topup(db, cfg, USER, 10_000)
    assert request["status"] == rq.PENDING_REVIEW


async def test_daily_limit_expires_after_24h(db, cfg):
    await _user(db)
    await _complete_topup(db, cfg, 10_000)
    old = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat(timespec="seconds")
    await db.execute("UPDATE requests SET created_at = ? WHERE user_id = ?", (old, USER))

    user = await rq.get_user(db, USER)
    usage = await users_domain.topup_usage(db, cfg, user)
    assert usage["used"] == 0
    await users_domain.check_topup_allowed(db, cfg, user)


async def test_declined_topup_does_not_consume_limit(db, cfg):
    await _user(db)
    request = await rq.create_topup(db, cfg, USER, 10_000)
    await rq.decline(db, int(request["id"]), 111, "не поступила оплата")

    user = await rq.get_user(db, USER)
    usage = await users_domain.topup_usage(db, cfg, user)
    assert usage["used"] == 0


async def test_max_topup_10k(db, cfg):
    await _user(db)
    with pytest.raises(rq.DomainError) as exc:
        await rq.create_topup(db, cfg, USER, 1_000_001)  # 10 000,01 ₽
    assert "10 000" in str(exc.value)

    request = await rq.create_topup(db, cfg, USER, 1_000_000)
    assert int(request["amount_kop"]) == 1_000_000


async def test_blocked_user_cannot_topup(db, cfg):
    await _user(db)
    await users_domain.set_blocked(db, USER, True, actor_tg_id=111)
    user = await rq.get_user(db, USER)
    with pytest.raises(TopupBlocked) as exc:
        await users_domain.check_topup_allowed(db, cfg, user)
    assert exc.value.reason == "blocked"


async def test_user_snapshot_fields(db, cfg):
    await _user(db)
    snapshot = await users_domain.user_snapshot(db, USER)
    assert snapshot is not None
    assert snapshot["balance_kop"] == 0
    assert snapshot["orders"] == 0
    assert snapshot["topups_total"] == 0
