"""SQLite-слой: подключение, схема, транзакции."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Sequence

import aiosqlite

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    tg_id           INTEGER PRIMARY KEY,
    username        TEXT,
    created_at      TEXT NOT NULL,
    is_blocked      INTEGER NOT NULL DEFAULT 0,
    risk_level      TEXT NOT NULL DEFAULT 'low',
    verified_at     TEXT,
    verified_by     INTEGER,
    topup_reset_at  TEXT
);

CREATE TABLE IF NOT EXISTS balances (
    tg_id       INTEGER PRIMARY KEY REFERENCES users(tg_id),
    amount_kop  INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    sku             TEXT NOT NULL UNIQUE,
    title           TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    price_kop       INTEGER NOT NULL,
    delivery_type   TEXT NOT NULL DEFAULT 'auto',
    is_active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS product_keys (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id     INTEGER NOT NULL REFERENCES products(id),
    value          TEXT NOT NULL UNIQUE,
    is_used        INTEGER NOT NULL DEFAULT 0,
    used_order_id  INTEGER,
    used_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_keys_free ON product_keys(product_id, is_used);

CREATE TABLE IF NOT EXISTS orders (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER NOT NULL REFERENCES users(tg_id),
    product_id        INTEGER NOT NULL REFERENCES products(id),
    amount_kop        INTEGER NOT NULL,
    status            TEXT NOT NULL,
    request_id        INTEGER,
    payload_delivered TEXT,
    created_at        TEXT NOT NULL,
    delivered_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);

CREATE TABLE IF NOT EXISTS requests (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER NOT NULL REFERENCES users(tg_id),
    kind              TEXT NOT NULL CHECK (kind IN ('topup', 'purchase')),
    ref_id            INTEGER,
    amount_kop        INTEGER NOT NULL,
    status            TEXT NOT NULL,
    assignee_tg_id    INTEGER,
    chat_id           INTEGER,
    card_message_id   INTEGER,
    prompt_message_id INTEGER,
    created_at        TEXT NOT NULL,
    accepted_at       TEXT,
    details_sent_at   TEXT,
    paid_at           TEXT,
    closed_at         TEXT,
    expires_at        TEXT,
    decline_reason    TEXT,
    late_payment      INTEGER NOT NULL DEFAULT 0,
    reminded_at       TEXT,
    client_message_id INTEGER,
    countdown_edited_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_requests_user ON requests(user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_card
    ON requests(chat_id, card_message_id) WHERE card_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS request_details (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id     INTEGER NOT NULL REFERENCES requests(id),
    kind           TEXT NOT NULL CHECK (kind IN ('qr', 'nspk_link')),
    file_id        TEXT,
    url            TEXT,
    amount_hint_kop INTEGER,
    created_by     INTEGER NOT NULL,
    created_at     TEXT NOT NULL,
    is_revoked     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_details_request ON request_details(request_id);

CREATE TABLE IF NOT EXISTS request_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id   INTEGER NOT NULL REFERENCES requests(id),
    actor_tg_id  INTEGER,
    type         TEXT NOT NULL,
    payload      TEXT,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_request ON request_events(request_id);

CREATE TABLE IF NOT EXISTS ledger (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(tg_id),
    delta_kop      INTEGER NOT NULL,
    reason         TEXT NOT NULL,
    request_id     INTEGER UNIQUE,
    balance_after  INTEGER NOT NULL,
    created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id, created_at);

CREATE TABLE IF NOT EXISTS cart_tokens (
    token       TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(tg_id),
    payload     TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    used_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_cart_tokens_user ON cart_tokens(user_id, created_at);

CREATE TABLE IF NOT EXISTS processed_updates (
    update_id  INTEGER PRIMARY KEY,
    seen_at    TEXT NOT NULL
);
"""


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:  # pragma: no cover - защита от битых данных
        return None


class Database:
    def __init__(self, path: str = "data/duck.db") -> None:
        self.path = path
        self.conn: aiosqlite.Connection | None = None

    @property
    def _conn(self) -> aiosqlite.Connection:
        if self.conn is None:
            raise RuntimeError("Database.connect() не вызван")
        return self.conn

    async def connect(self) -> "Database":
        self.conn = await aiosqlite.connect(self.path, isolation_level=None)
        self.conn.row_factory = aiosqlite.Row
        await self.conn.execute("PRAGMA journal_mode=WAL")
        await self.conn.execute("PRAGMA foreign_keys=ON")
        await self.conn.execute("PRAGMA busy_timeout=5000")
        await self.conn.executescript(SCHEMA)
        await self._migrate()
        return self

    async def _ensure_column(self, table: str, column: str, ddl: str) -> None:
        async with self._conn.execute(f"PRAGMA table_info({table})") as cur:
            rows = await cur.fetchall()
        if column not in {row["name"] for row in rows}:
            await self._conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")

    async def _migrate(self) -> None:
        """Лёгкие миграции для баз, созданных до появления новых правил."""
        await self._ensure_column("users", "verified_at", "verified_at TEXT")
        await self._ensure_column("users", "verified_by", "verified_by INTEGER")
        await self._ensure_column("users", "topup_reset_at", "topup_reset_at TEXT")
        await self._ensure_column("requests", "client_message_id", "client_message_id INTEGER")
        await self._ensure_column("requests", "countdown_edited_at", "countdown_edited_at TEXT")

    async def close(self) -> None:
        if self.conn is not None:
            await self.conn.close()
            self.conn = None

    @asynccontextmanager
    async def tx(self) -> AsyncIterator[aiosqlite.Connection]:
        conn = self._conn
        await conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            await conn.rollback()
            raise
        else:
            await conn.commit()

    async def fetchone(self, sql: str, params: Sequence[Any] = ()) -> aiosqlite.Row | None:
        async with self._conn.execute(sql, params) as cur:
            return await cur.fetchone()

    async def fetchall(self, sql: str, params: Sequence[Any] = ()) -> list[aiosqlite.Row]:
        async with self._conn.execute(sql, params) as cur:
            return list(await cur.fetchall())

    async def execute(self, sql: str, params: Sequence[Any] = ()) -> int:
        async with self._conn.execute(sql, params) as cur:
            return cur.rowcount or 0

    async def mark_update_seen(self, update_id: int) -> bool:
        """True, если апдейт новый (идемпотентность вебхуков)."""
        try:
            await self._conn.execute(
                "INSERT INTO processed_updates(update_id, seen_at) VALUES (?, ?)",
                (update_id, utcnow()),
            )
        except aiosqlite.IntegrityError:
            return False
        return True
