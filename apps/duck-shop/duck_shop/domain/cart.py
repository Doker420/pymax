"""Одноразовые токены корзины: защита от двойного нажатия «Оплатить»."""

from __future__ import annotations

import json
import secrets

from ..db import Database, utcnow
from .catalog import CatalogError


async def create_token(db: Database, user_id: int, items: list[tuple[int, int]]) -> str:
    token = secrets.token_urlsafe(9)
    await db.execute(
        "INSERT INTO cart_tokens(token, user_id, payload, created_at) VALUES (?, ?, ?, ?)",
        (token, user_id, json.dumps(items), utcnow()),
    )
    return token


async def consume_token(db: Database, token: str, user_id: int) -> list[tuple[int, int]] | None:
    """Атомарно «сжигает» токен. None — токен уже использован или чужой."""
    used = await db.execute(
        "UPDATE cart_tokens SET used_at = ? WHERE token = ? AND user_id = ? AND used_at IS NULL",
        (utcnow(), token, user_id),
    )
    if used == 0:
        return None
    row = await db.fetchone("SELECT payload FROM cart_tokens WHERE token = ?", (token,))
    if row is None:  # pragma: no cover
        return None
    try:
        raw = json.loads(row["payload"])
    except json.JSONDecodeError as exc:  # pragma: no cover
        raise CatalogError("Повреждённая корзина") from exc
    return [(int(pid), int(qty)) for pid, qty in raw]


async def cleanup_tokens(db: Database, days: int = 1) -> None:
    await db.execute(
        "DELETE FROM cart_tokens WHERE created_at < datetime('now', ?)", (f"-{days} day",)
    )
