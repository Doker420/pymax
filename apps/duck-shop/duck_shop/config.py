"""Конфигурация приложения (переменные окружения)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


class ConfigError(RuntimeError):
    """Невалидная или неполная конфигурация."""


def _int_list(raw: str) -> tuple[int, ...]:
    values: list[int] = []
    for chunk in raw.replace(";", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            values.append(int(chunk))
        except ValueError as exc:  # pragma: no cover - защита от опечаток
            raise ConfigError(f"Ожидался telegram id, получено: {chunk!r}") from exc
    return tuple(values)


def _rub_to_kop(raw: str) -> int:
    return int(round(float(raw.replace(",", ".")) * 100))


@dataclass(frozen=True)
class Config:
    bot_token: str
    manager_chat_id: int
    manager_ids: tuple[int, ...]
    admin_id: int | None = None
    db_path: str = "data/duck.db"
    manager_topic_id: int | None = None

    request_ttl_min: int = 30
    accept_sla_min: int = 10
    min_topup_kop: int = 10_000
    max_topup_kop: int = 1_000_000        # 10 000 ₽ — максимум через обменник
    max_active_requests: int = 1

    # антифрод пополнений
    new_user_hold_hours: int = 24         # новичок: пополнение только после проверки админом
    topup_limit_per_day: int = 1          # пополнений на аккаунт за 24 часа

    payment_domains: tuple[str, ...] = (
        "qr.nspk.ru",
        "sbp.nspk.ru",
        "nspk.ru",
        "platega.io",
        "platega.com",
        "payment.platega",
        "roskassa.net",
        "paritypay.net",
    )
    large_amount_kop: int = 5_000_000

    # защита витрины от выкупа одним клиентом
    max_order_kop: int = 1_500_000          # максимум одна покупка с баланса
    max_daily_kop: int = 3_000_000          # максимум покупок с баланса за сутки
    max_qty_per_sku: int = 3                # штук одного товара в одной покупке
    purchase_cooldown_sec: int = 5          # пауза между покупками с баланса
    low_stock_threshold: int = 3            # алерт менеджеру, когда остаток <= N
    bulk_notify_kop: int = 500_000          # крупная покупка: сообщить в чат менеджеров

    api_base_url: str | None = None
    test_mode: bool = False
    backup_chat_id: int | None = None
    log_level: str = "INFO"
    extra: dict = field(default_factory=dict)

    @property
    def nspk_domains(self) -> tuple[str, ...]:
        """Обратная совместимость: раньше allowlist назывался NSPK_DOMAINS."""
        return self.payment_domains

    @property
    def admin_ids(self) -> tuple[int, ...]:
        """Кто видит админку и проходит в тестовом режиме."""
        if self.admin_id:
            return (self.admin_id,)
        return self.manager_ids


def load_config(env: dict[str, str] | None = None) -> Config:
    env = dict(os.environ if env is None else env)

    token = (env.get("BOT_TOKEN") or "").strip()
    if not token:
        raise ConfigError("BOT_TOKEN не задан")

    chat_raw = (env.get("MANAGER_CHAT_ID") or "").strip()
    if not chat_raw:
        raise ConfigError("MANAGER_CHAT_ID не задан")
    try:
        manager_chat_id = int(chat_raw)
    except ValueError as exc:
        raise ConfigError(f"MANAGER_CHAT_ID должен быть числом: {chat_raw!r}") from exc

    manager_ids = _int_list(env.get("MANAGER_IDS", ""))
    if not manager_ids:
        raise ConfigError("MANAGER_IDS не задан (хотя бы один telegram id менеджера)")

    admin_raw = (env.get("ADMIN_TG_ID") or "").strip()
    admin_id = int(admin_raw) if admin_raw else None

    topic_raw = (env.get("MANAGER_TOPIC_ID") or "").strip()

    domains_raw = (
        env.get("PAYMENT_DOMAINS")
        or env.get("NSPK_DOMAINS")
        or "qr.nspk.ru,sbp.nspk.ru,nspk.ru,platega.io,payment.platega,roskassa.net,paritypay.net"
    )
    domains = tuple(d.strip().lower() for d in domains_raw.split(",") if d.strip())

    backup_raw = (env.get("BACKUP_TG_ID") or "").strip()

    return Config(
        bot_token=token,
        manager_chat_id=manager_chat_id,
        manager_ids=manager_ids,
        admin_id=admin_id,
        db_path=env.get("DB_PATH", "data/duck.db"),
        manager_topic_id=int(topic_raw) if topic_raw else None,
        request_ttl_min=int(env.get("REQUEST_TTL_MIN", "30")),
        accept_sla_min=int(env.get("ACCEPT_SLA_MIN", "10")),
        min_topup_kop=_rub_to_kop(env.get("MIN_TOPUP_RUB", "100")),
        max_topup_kop=_rub_to_kop(env.get("MAX_TOPUP_RUB", "10000")),
        new_user_hold_hours=int(env.get("NEW_USER_HOLD_HOURS", "24")),
        topup_limit_per_day=int(env.get("TOPUP_LIMIT_PER_DAY", "1")),
        max_active_requests=int(env.get("MAX_ACTIVE_REQUESTS", "1")),
        payment_domains=domains,
        large_amount_kop=_rub_to_kop(env.get("LARGE_AMOUNT_RUB", "50000")),
        max_order_kop=_rub_to_kop(env.get("MAX_ORDER_RUB", "15000")),
        max_daily_kop=_rub_to_kop(env.get("MAX_DAILY_RUB", "30000")),
        max_qty_per_sku=int(env.get("MAX_QTY_PER_SKU", "3")),
        purchase_cooldown_sec=int(env.get("PURCHASE_COOLDOWN_SEC", "5")),
        low_stock_threshold=int(env.get("LOW_STOCK_THRESHOLD", "3")),
        bulk_notify_kop=_rub_to_kop(env.get("BULK_NOTIFY_RUB", "5000")),
        api_base_url=(env.get("BOT_API_BASE") or "").strip() or None,
        test_mode=(env.get("TEST_MODE", "0").strip().lower() in ("1", "true", "yes", "on")),
        backup_chat_id=int(backup_raw) if backup_raw else None,
        log_level=env.get("LOG_LEVEL", "INFO"),
    )


def parse_env_file(path: Path) -> dict[str, str]:
    """Мини-парсер .env: KEY=VALUE, # комментарии, export, кавычки."""
    values: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def load_env_file(path: Path | None = None) -> Path | None:
    """Подхватывает .env, не перетирая уже заданные переменные.

    Ищет указанный файл, затем ./.env и <проект>/.env рядом с пакетом.
    Нужен для запуска без systemd EnvironmentFile (nohup, screen, run.py).
    """
    candidates: list[Path] = []
    if path is not None:
        candidates.append(path)
    candidates.append(Path.cwd() / ".env")
    candidates.append(Path(__file__).resolve().parent.parent / ".env")

    for candidate in candidates:
        if not candidate.is_file():
            continue
        for key, value in parse_env_file(candidate).items():
            os.environ.setdefault(key, value)
        return candidate
    return None


def ensure_db_dir(path: str) -> None:
    if path == ":memory:":
        return
    parent = Path(path).expanduser().resolve().parent
    parent.mkdir(parents=True, exist_ok=True)
