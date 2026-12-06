from __future__ import annotations

import pytest

from duck_shop.keyboards import (
    DECLINE_REASONS,
    decline_reasons,
    details_keyboard,
    manager_card_keyboard,
    main_menu,
)
from duck_shop.money import AmountError, parse_amount
from duck_shop import nspk

DOMAINS = (
    "qr.nspk.ru",
    "sbp.nspk.ru",
    "nspk.ru",
    "platega.io",
    "platega.com",
    "payment.platega",
    "roskassa.net",
    "paritypay.net",
)


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("1000", 100_000),
        ("1 000", 100_000),
        ("1 000,50", 100_050),
        ("999.9", 99_990),
        (" 150 ", 15_000),
        ("10₽", 1_000),
    ],
)
def test_parse_amount(raw, expected):
    assert parse_amount(raw) == expected


@pytest.mark.parametrize("raw", ["", "abc", "-100", "0", "1.234", "1000 000 500"])
def test_parse_amount_bad(raw):
    with pytest.raises(AmountError):
        parse_amount(raw)


def test_extract_and_validate_link():
    text = "Оплата: https://qr.nspk.ru/AS1A0000000000000000000000000. Спасибо!"
    link = nspk.extract_link(text)
    assert link == "https://qr.nspk.ru/AS1A0000000000000000000000000"
    assert nspk.validate_link(link, DOMAINS) == link

    assert nspk.validate_link("qr.nspk.ru/abc", DOMAINS) == "https://qr.nspk.ru/abc"
    assert nspk.is_allowed("https://sub.qr.nspk.ru/x", DOMAINS)
    assert not nspk.is_allowed("https://qr.nspk.ru.evil.com/x", DOMAINS)
    assert not nspk.is_allowed("https://evil.com/qr.nspk.ru", DOMAINS)


def test_validate_link_rejects_foreign_domain():
    with pytest.raises(nspk.LinkRejected):
        nspk.validate_link("https://example.com/pay", DOMAINS)


def test_amount_hint():
    assert nspk.amount_hint("https://qr.nspk.ru/x?sum=1500") == 150_000
    assert nspk.amount_hint("https://qr.nspk.ru/x?amount=1500.50") == 150_050
    assert nspk.amount_hint("https://qr.nspk.ru/x") is None


def test_callback_data_fits_telegram_limit():
    class FakeRequest(dict):
        def __getitem__(self, item):
            return dict.__getitem__(self, item)

    for status in ("pending_review", "in_review", "awaiting_payment", "payment_reported", "completed"):
        request = FakeRequest(id=123456, status=status)
        kb = manager_card_keyboard(request, has_details=True)
        for row in kb.inline_keyboard:
            for button in row:
                if button.callback_data:
                    assert len(button.callback_data.encode()) <= 64

    for kb in (main_menu(), details_keyboard(123456, "https://qr.nspk.ru/x"), decline_reasons(123456)):
        for row in kb.inline_keyboard:
            for button in row:
                if button.callback_data:
                    assert len(button.callback_data.encode()) <= 64


def test_decline_reason_codes_are_stable():
    assert set(DECLINE_REASONS) == {"empty", "sum", "fraud", "other"}


BUSINESS_LINKS = [
    ("https://qr.nspk.ru/AS1A0000000000000000000000000", "СБП"),
    ("https://pay.platega.io/pay/abc123", "Platega"),
    (
        "https://payment.platega.com?id=a81f9e4a-f1e5-4748-8b45-ba0cf10c4262"
        "&mh=b50f2869-513b-4fef-9c19-7bdd8ad6ad74",
        "Platega",
    ),
    ("https://payment.platega/pay/abc123", "Platega"),
    ("https://app.platega.io/invoice/7", "Platega"),
    ("https://roskassa.net/pay/12345", "Roskassa"),
    ("https://pay.paritypay.net/invoice/xyz", "ParityPay"),
]


@pytest.mark.parametrize("url,provider", BUSINESS_LINKS)
def test_business_payment_links_allowed(url, provider):
    assert nspk.validate_link(url, DOMAINS) == url
    assert nspk.provider_of(url) == provider


@pytest.mark.parametrize(
    "url",
    [
        "https://pay.platega.io.evil.com/x",
        "https://roskassa.net.evil.com/pay",
        "https://notparitypay.net/x",
        "https://platega.io.attacker.dev/x",
        "https://payment.platega.com.evil.io/x",
    ],
)
def test_spoofed_provider_domains_rejected(url):
    assert not nspk.is_allowed(url, DOMAINS)
    with pytest.raises(nspk.LinkRejected):
        nspk.validate_link(url, DOMAINS)


def test_provider_of_unknown_domain():
    assert nspk.provider_of("https://example.com/pay") == "ссылка"
    assert nspk.provider_of("") == "ссылка"
