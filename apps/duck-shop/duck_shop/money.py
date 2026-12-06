"""Деньги: всё хранится в копейках (int), форматируется в рубли."""

from __future__ import annotations

import re

_AMOUNT_RE = re.compile(r"^\d{1,3}(?:[ \u00a0]\d{3})*(?:[.,]\d{1,2})?$|^\d+(?:[.,]\d{1,2})?$")


class AmountError(ValueError):
    """Сумма не распознана."""


def parse_amount(raw: str) -> int:
    """'1 000', '1000,50', '999.9' -> копейки. Кидает AmountError."""
    text = (raw or "").strip().replace("\u00a0", " ").replace("₽", "").replace("р.", "").strip()
    if not text:
        raise AmountError("Пустая сумма")
    text = re.sub(r"\s+", " ", text)
    if not _AMOUNT_RE.match(text):
        raise AmountError("Не понял сумму")
    text = text.replace(" ", "").replace(",", ".")
    if "." in text:
        whole, frac = text.split(".", 1)
        frac = (frac + "00")[:2]
    else:
        whole, frac = text, "00"
    kop = int(whole) * 100 + int(frac)
    if kop <= 0:
        raise AmountError("Сумма должна быть больше нуля")
    return kop


def fmt_rub(kop: int, *, with_sign: bool = False) -> str:
    """100042 -> '1 000,42 ₽'."""
    sign = ""
    if with_sign and kop:
        sign = "+" if kop > 0 else "−"
        kop = abs(kop)
    rub, cents = divmod(int(kop), 100)
    groups = f"{rub:,}".replace(",", " ")
    if cents:
        return f"{sign}{groups},{cents:02d} ₽"
    return f"{sign}{groups} ₽"
