"""Диагностика конфигурации без подключения к Telegram.

python -m duck_shop.tools.doctor
python -m duck_shop.tools.doctor --check "https://payment.platega.com?id=...&mh=..."
"""

from __future__ import annotations

import argparse
import asyncio
import os
from pathlib import Path

from .. import nspk
from ..config import Config, ConfigError, load_config
from ..db import Database


def parse_env_file(path: Path) -> dict[str, str]:
    """Мини-парсер .env (KEY=VALUE, # — комментарий), без внешних зависимостей."""
    values: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, value = line.split("=", 1)
        value = value.strip().strip('"').strip("'")
        values[key.strip()] = value
    return values


def mask(value: str) -> str:
    if not value:
        return "—"
    if len(value) <= 8:
        return "***"
    return f"{value[:4]}…{value[-4:]}"


def check_link(url: str, cfg: Config) -> str:
    try:
        normalized = nspk.validate_link(url, cfg.payment_domains)
    except nspk.LinkRejected as exc:
        return f"❌ {exc}"
    return f"✅ принята · провайдер: {nspk.provider_of(normalized)}"


async def db_stats(cfg: Config) -> str:
    db = Database(cfg.db_path)
    try:
        await db.connect()
    except Exception as exc:  # noqa: BLE001
        return f"❌ база недоступна: {exc}"
    try:
        users = await db.fetchone("SELECT COUNT(*) AS n FROM users")
        active = await db.fetchone(
            "SELECT COUNT(*) AS n FROM requests WHERE status IN "
            "('pending_review','in_review','awaiting_payment','payment_reported')"
        )
        return f"✅ {cfg.db_path}: пользователей {users['n']}, активных заявок {active['n']}"
    finally:
        await db.close()


async def diagnose(cfg: Config, check_url: str | None = None) -> list[str]:
    lines = [
        "🩺 Проверка конфигурации",
        "",
        f"BOT_TOKEN: {mask(cfg.bot_token)}",
        f"Чат менеджеров: {cfg.manager_chat_id} · менеджеры: {cfg.manager_ids}",
        f"Админы: {cfg.admin_ids} · TEST_MODE: {'ВКЛ' if cfg.test_mode else 'выкл'}",
        f"База: {cfg.db_path}",
        "",
        f"Таймер оплаты: {cfg.request_ttl_min} мин",
        f"Пополнение: {cfg.min_topup_kop // 100}–{cfg.max_topup_kop // 100} ₽ · "
        f"лимит {cfg.topup_limit_per_day}/24ч · новичок {cfg.new_user_hold_hours} ч",
        f"Витрина: заказ ≤ {cfg.max_order_kop // 100} ₽ · сутки ≤ {cfg.max_daily_kop // 100} ₽ · "
        f"{cfg.max_qty_per_sku} шт/товар",
        "",
        "Платёжные домены:",
    ]
    for domain in cfg.payment_domains:
        lines.append(f"  • {domain}")

    expected = ("platega.com", "roskassa.net", "paritypay.net", "qr.nspk.ru")
    missing = [d for d in expected if d not in cfg.payment_domains]
    if missing:
        lines.append(f"⚠️ В списке нет: {', '.join(missing)} — проверьте PAYMENT_DOMAINS в .env")

    lines.append("")
    lines.append(await db_stats(cfg))

    if check_url:
        lines.append("")
        lines.append(f"Ссылка: {check_url}")
        lines.append(check_link(check_url, cfg))

    return lines


def main() -> None:
    parser = argparse.ArgumentParser(description="Проверка .env и базы перед запуском")
    parser.add_argument("--env-file", type=Path, help="прочитать .env из файла")
    parser.add_argument("--check", help="проверить, примет ли бот эту ссылку")
    args = parser.parse_args()

    env = dict(os.environ)
    if args.env_file:
        if not args.env_file.exists():
            raise SystemExit(f"Файл не найден: {args.env_file}")
        env.update(parse_env_file(args.env_file))

    try:
        cfg = load_config(env)
    except ConfigError as exc:
        raise SystemExit(f"❌ {exc}")

    print("\n".join(asyncio.run(diagnose(cfg, args.check))))


if __name__ == "__main__":
    main()
