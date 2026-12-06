"""Отправить бэкап в Telegram.

BOT_TOKEN=<токен> python -m duck_shop.tools.send_backup --to 1451234410
"""

from __future__ import annotations

import argparse
import asyncio
import os
from pathlib import Path

from aiogram import Bot
from aiogram.types import FSInputFile

from .backup import create_backup


async def send(chat_id: int, archive: Path, caption: str | None = None) -> int:
    token = (os.environ.get("BOT_TOKEN") or "").strip()
    if not token:
        raise SystemExit("BOT_TOKEN не задан: BOT_TOKEN=... python -m duck_shop.tools.send_backup --to <id>")
    bot = Bot(token)
    try:
        message = await bot.send_document(
            chat_id=chat_id,
            document=FSInputFile(archive, filename=archive.name),
            caption=caption or f"🦆 Бэкап {archive.name}",
        )
        return message.message_id
    finally:
        await bot.session.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Создать и отправить бэкап в Telegram")
    parser.add_argument("--to", type=int, required=True, help="telegram id получателя")
    parser.add_argument("--file", type=Path, help="готовый архив (по умолчанию создаётся новый)")
    parser.add_argument("--caption", default=None)
    args = parser.parse_args()

    archive = args.file or create_backup()
    print(f"Архив: {archive} ({archive.stat().st_size / 1024:.0f} KB)")
    message_id = asyncio.run(send(args.to, archive, args.caption))
    print(f"Отправлено в {args.to}, message_id={message_id}")


if __name__ == "__main__":
    main()
