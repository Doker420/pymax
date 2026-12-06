"""Разбор и валидация платёжных ссылок: СБП (НСПК), Platega, Roskassa, ParityPay."""

from __future__ import annotations

import re
from urllib.parse import urlparse

_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


class LinkRejected(ValueError):
    """Ссылка не подходит для выдачи клиенту."""


def extract_link(text: str | None) -> str | None:
    """Достаёт первую ссылку из текста, обрезает хвостовую пунктуацию."""
    if not text:
        return None
    match = _URL_RE.search(text)
    if not match:
        return None
    url = match.group(0).strip().rstrip(".,;:!?)»\"'")
    return url


def is_allowed(url: str, domains: tuple[str, ...]) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    host = parsed.netloc.split("@")[-1].split(":")[0].lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    for domain in domains:
        domain = domain.lower().lstrip(".")
        if host == domain or host.endswith("." + domain):
            return True
    return False


def validate_link(url: str, domains: tuple[str, ...]) -> str:
    """Нормализует ссылку или кидает LinkRejected с понятной причиной."""
    url = url.strip()
    if len(url) > 512:
        raise LinkRejected("Слишком длинная ссылка")
    if not url.lower().startswith(("http://", "https://")):
        url = "https://" + url
    if not is_allowed(url, domains):
        allowed = ", ".join(domains) or "qr.nspk.ru"
        raise LinkRejected(f"Домен не из списка платёжных ссылок ({allowed})")
    return url


def amount_hint(url: str) -> int | None:
    """Пытается вытащить сумму из параметров ссылки (в копейках)."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    from urllib.parse import parse_qs

    qs = parse_qs(parsed.query)
    for key in ("sum", "amount", "am", "summa"):
        for raw in qs.get(key, []):
            raw = raw.replace(",", ".")
            try:
                value = float(raw)
            except ValueError:
                continue
            if value <= 0:
                continue
            return int(round(value * 100))
    return None


# Провайдер по домену — для понятных подписей клиенту и менеджеру.
PROVIDERS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("qr.nspk.ru", "sbp.nspk.ru", "nspk.ru"), "СБП"),
    (("platega.io", "platega.com", "payment.platega"), "Platega"),
    (("roskassa.net",), "Roskassa"),
    (("paritypay.net",), "ParityPay"),
)


def provider_of(url: str | None) -> str:
    """'https://pay.paritypay.net/x' -> 'ParityPay'."""
    if not url:
        return "ссылка"
    try:
        parsed = urlparse(url)
    except ValueError:
        return "ссылка"
    host = (parsed.netloc or "").split("@")[-1].split(":")[0].lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    for domains, label in PROVIDERS:
        for domain in domains:
            if host == domain or host.endswith("." + domain):
                return label
    return "ссылка"
