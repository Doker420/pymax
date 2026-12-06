"""Демо-каталог: товары и ключи. Запуск: python -m duck_shop.seed --db data/duck.db"""

from __future__ import annotations

import argparse
import asyncio
import random
import string

from .config import ensure_db_dir
from .db import Database, utcnow

DEMO_PRODUCTS = [
    # sku, title, description, price_kop, keys
    ("duck-pro-1m", "Утка PRO · 1 месяц", "Доступ к PRO-функциям на 30 дней.", 99_000, 10),
    ("duck-pro-3m", "Утка PRO · 3 месяца", "Доступ к PRO-функциям на 90 дней.", 249_000, 10),
    ("duck-key-500", "Ключ на 500 ₽", "Универсальный ключ номиналом 500 ₽.", 50_000, 20),
]


def _key(prefix: str) -> str:
    alphabet = string.ascii_uppercase + string.digits
    body = "-".join("".join(random.choices(alphabet, k=4)) for _ in range(4))
    return f"{prefix}-{body}"


async def seed(db_path: str) -> None:
    ensure_db_dir(db_path)
    db = Database(db_path)
    await db.connect()
    try:
        for sku, title, description, price, keys_count in DEMO_PRODUCTS:
            await db.execute(
                "INSERT INTO products(sku, title, description, price_kop, delivery_type, is_active) "
                "VALUES (?, ?, ?, ?, 'auto', 1) "
                "ON CONFLICT(sku) DO UPDATE SET title = excluded.title, "
                "description = excluded.description, price_kop = excluded.price_kop",
                (sku, title, description, price),
            )
            row = await db.fetchone("SELECT id FROM products WHERE sku = ?", (sku,))
            assert row is not None
            product_id = int(row["id"])
            have = await db.fetchone(
                "SELECT COUNT(*) AS n FROM product_keys WHERE product_id = ?", (product_id,)
            )
            if have and int(have["n"]) >= keys_count:
                print(f"· {title}: ключей уже {have['n']}, пропускаем")
                continue
            for _ in range(keys_count):
                await db.execute(
                    "INSERT OR IGNORE INTO product_keys(product_id, value) VALUES (?, ?)",
                    (product_id, _key(sku.split("-")[1].upper())),
                )
            print(f"· {title}: добавлено ключей до {keys_count}")
    finally:
        await db.close()
    print("Готово", utcnow())


def main() -> None:
    parser = argparse.ArgumentParser(description="Наполнить каталог демо-товарами")
    parser.add_argument("--db", default="data/duck.db")
    args = parser.parse_args()
    asyncio.run(seed(args.db))


if __name__ == "__main__":
    main()
