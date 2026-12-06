"""Правила доступа к пополнениям и админские действия над пользователем."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from ..config import Config
from ..db import Database, utcnow
from .errors import TopupBlocked

TOPUP_WINDOW = timedelta(hours=24)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:  # pragma: no cover
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _window_start(cfg: Config, user, now: datetime) -> tuple[datetime, bool]:
    """Начало окна лимита и признак «строго после» (после ручного сброса)."""
    start = now - TOPUP_WINDOW
    reset = _parse(user["topup_reset_at"])
    if reset is not None and reset > start:
        return reset, True
    return start, False


async def topup_usage(db: Database, cfg: Config, user) -> dict[str, Any]:
    """Сколько пополнений уже было в окне 24 ч, сколько осталось и когда следующее."""
    now = _now()
    start, strict = _window_start(cfg, user, now)
    op = ">" if strict else ">="

    rows = await db.fetchall(
        f"SELECT created_at FROM requests WHERE user_id = ? AND kind = 'topup' "
        f"AND status = 'completed' AND created_at {op} ? ORDER BY created_at",
        (int(user["tg_id"]), start.isoformat(timespec="seconds")),
    )
    used = len(rows)
    next_at = None
    if rows and used >= cfg.topup_limit_per_day:
        earliest = _parse(rows[0]["created_at"])
        if earliest is not None:
            next_at = (earliest + TOPUP_WINDOW).isoformat(timespec="seconds")

    created = _parse(user["created_at"])
    hold_until = None
    if user["verified_at"] is None and created is not None:
        hold_until = (created + timedelta(hours=cfg.new_user_hold_hours)).isoformat(
            timespec="seconds"
        )

    return {
        "used": used,
        "limit": cfg.topup_limit_per_day,
        "next_at": next_at,
        "verified": user["verified_at"] is not None,
        "hold_until": hold_until,
        "window_start": start.isoformat(timespec="seconds"),
    }


def _human_time(iso_ts: str | None) -> str:
    dt = _parse(iso_ts)
    if dt is None:
        return "позже"
    now = _now()
    delta = dt - now
    if delta.total_seconds() <= 0:
        return "сейчас"
    hours = int(delta.total_seconds() // 3600)
    minutes = int((delta.total_seconds() % 3600) // 60)
    if hours:
        return f"через {hours} ч {minutes:02d} мин"
    return f"через {minutes} мин"


async def check_topup_allowed(db: Database, cfg: Config, user) -> None:
    """Кидает TopupBlocked, если пополнение сейчас запрещено."""
    if user["is_blocked"]:
        raise TopupBlocked("blocked", "Аккаунт заблокирован. Напишите менеджеру.")

    usage = await topup_usage(db, cfg, user)

    if not usage["verified"] and usage["hold_until"] is not None:
        hold = _parse(usage["hold_until"])
        if hold is not None and hold > _now():
            raise TopupBlocked(
                "new_user",
                "Пополнение станет доступно после проверки администратором "
                f"(или автоматически {_human_time(usage['hold_until'])}).",
                next_at=usage["hold_until"],
            )

    if usage["used"] >= usage["limit"]:
        raise TopupBlocked(
            "daily_limit",
            "Лимит пополнений исчерпан: "
            f"{usage['limit']} раз в 24 часа. Следующее — {_human_time(usage['next_at'])}. "
            "Если нужно раньше — напишите менеджеру.",
            next_at=usage["next_at"],
        )


async def approve_topups(db: Database, user_id: int, actor_tg_id: int) -> None:
    await db.execute(
        "UPDATE users SET verified_at = ?, verified_by = ? WHERE tg_id = ?",
        (utcnow(), actor_tg_id, user_id),
    )


async def revoke_verification(db: Database, user_id: int, actor_tg_id: int) -> None:
    await db.execute("UPDATE users SET verified_at = NULL WHERE tg_id = ?", (user_id,))


async def reset_topup_limit(db: Database, user_id: int, actor_tg_id: int) -> None:
    """Сбрасывает окно лимита: счёт идёт заново с текущего момента."""
    await db.execute(
        "UPDATE users SET topup_reset_at = ? WHERE tg_id = ?", (utcnow(), user_id)
    )


async def set_blocked(db: Database, user_id: int, blocked: bool, actor_tg_id: int) -> None:
    await db.execute(
        "UPDATE users SET is_blocked = ? WHERE tg_id = ?", (1 if blocked else 0, user_id)
    )


async def user_snapshot(db: Database, user_id: int) -> dict[str, Any] | None:
    user = await db.fetchone("SELECT * FROM users WHERE tg_id = ?", (user_id,))
    if user is None:
        return None
    balance = await db.fetchone("SELECT amount_kop FROM balances WHERE tg_id = ?", (user_id,))
    orders = await db.fetchone(
        "SELECT COUNT(*) AS n FROM orders WHERE user_id = ? AND status = 'fulfilled'", (user_id,)
    )
    topups = await db.fetchone(
        "SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND kind = 'topup' "
        "AND status = 'completed'",
        (user_id,),
    )
    return {
        "user": user,
        "balance_kop": int(balance["amount_kop"]) if balance else 0,
        "orders": int(orders["n"]) if orders else 0,
        "topups_total": int(topups["n"]) if topups else 0,
    }
