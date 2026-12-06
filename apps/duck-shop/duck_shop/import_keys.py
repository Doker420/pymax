"""Импорт ключей из файла: по одному на строку.

python -m duck_shop.import_keys --sku duck-pro-1m keys.txt --db data/duck.db
"""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from .config import ensure_db_dir
from .db import Database


async def import_keys(db_path: str, sku: str, file_path: str) -> tuple[int, int]:
    ensure_db_dir(db_path)
    lines = [
        line.strip()
        for line in Path(file_path).read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    if not lines:
        raise SystemExit("Файл пуст")

    db = Database(db_path)
    await db.connect()
    try:
        product = await db.fetchone("SELECT id, title FROM products WHERE sku = ?", (sku,))
        if product is None:
            raise SystemExit(f"Товар со sku={sku!r} не найден. Добавьте его через seed или SQL.")
        added = 0
        for value in lines:
            added += await db.execute(
                "INSERT OR IGNORE INTO product_keys(product_id, value) VALUES (?, ?)",
                (product["id"], value),
            )
        free = await db.fetchone(
            "SELECT COUNT(*) AS n FROM product_keys WHERE product_id = ? AND is_used = 0",
            (product["id"],),
        )
        print(f"{product['title']}: добавлено {added} из {len(lines)}, свободно {free['n']}")
        return added, len(lines)
    finally:
        await db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Импорт ключей товара")
    parser.add_argument("--sku", required=True)
    parser.add_argument("file")
    parser.add_argument("--db", default="data/duck.db")
    args = parser.parse_args()
    asyncio.run(import_keys(args.db, args.sku, args.file))


if __name__ == "__main__":
    main()
