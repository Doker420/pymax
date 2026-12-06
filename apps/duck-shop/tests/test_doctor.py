from __future__ import annotations

import dataclasses

from duck_shop.tools.doctor import check_link, diagnose, mask, parse_env_file


def test_parse_env_file(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "# комментарий\n"
        "BOT_TOKEN=123456:ABC\n"
        "export MANAGER_CHAT_ID=-1001234567890\n"
        "MANAGER_IDS=\"111,222\"\n"
        "EMPTY=\n",
        encoding="utf-8",
    )
    values = parse_env_file(env_file)
    assert values["BOT_TOKEN"] == "123456:ABC"
    assert values["MANAGER_CHAT_ID"] == "-1001234567890"
    assert values["MANAGER_IDS"] == "111,222"
    assert values["EMPTY"] == ""


def test_mask_hides_token():
    assert mask("123456:ABCDEFGHIJKLMNOP") == "1234…MNOP"
    assert mask("") == "—"
    assert mask("short") == "***"


def test_check_link_accepts_platega_com(cfg):
    assert check_link("https://payment.platega.com?id=1&mh=2", cfg).startswith("✅")
    assert "Platega" in check_link("https://payment.platega.com?id=1", cfg)


def test_check_link_rejects_spoofed(cfg):
    assert check_link("https://payment.platega.com.evil.io/x", cfg).startswith("❌")


async def test_diagnose_warns_when_domain_missing(cfg, tmp_path):
    narrow = dataclasses.replace(
        cfg,
        payment_domains=("qr.nspk.ru", "sbp.nspk.ru", "nspk.ru"),
        db_path=str(tmp_path / "doctor.db"),
    )
    lines = await diagnose(narrow)
    text = "\n".join(lines)
    assert "В списке нет" in text
    assert "platega.com" in text


async def test_diagnose_reports_ok(cfg, tmp_path):
    full = dataclasses.replace(cfg, db_path=str(tmp_path / "doctor-ok.db"))
    lines = await diagnose(full, "https://payment.platega.com?id=1&mh=2")
    text = "\n".join(lines)
    assert "В списке нет" not in text
    assert "✅" in text
    assert "Platega" in text
