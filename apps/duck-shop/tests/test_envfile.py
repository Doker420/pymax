from __future__ import annotations

import os

from duck_shop.config import load_env_file, parse_env_file


def test_parse_env_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text(
        "# комментарий\n"
        "BOT_TOKEN=123:ABC\n"
        "export MANAGER_CHAT_ID=-100123\n"
        'MANAGER_IDS="111,222"\n'
        "EMPTY=\n"
        "URL=https://example.com/?a=1&b=2\n",
        encoding="utf-8",
    )
    values = parse_env_file(env)
    assert values["BOT_TOKEN"] == "123:ABC"
    assert values["MANAGER_CHAT_ID"] == "-100123"
    assert values["MANAGER_IDS"] == "111,222"
    assert values["EMPTY"] == ""
    assert values["URL"] == "https://example.com/?a=1&b=2"


def test_load_env_file_does_not_override(monkeypatch, tmp_path):
    env = tmp_path / ".env"
    env.write_text("BOT_TOKEN=from-file\nTEST_MODE=1\n", encoding="utf-8")
    monkeypatch.setenv("BOT_TOKEN", "from-env")
    monkeypatch.delenv("TEST_MODE", raising=False)

    loaded = load_env_file(env)

    assert loaded == env
    assert os.environ["BOT_TOKEN"] == "from-env"   # существующее не перетираем
    assert os.environ["TEST_MODE"] == "1"          # недостающее добавляем


def test_load_env_file_missing(tmp_path):
    assert load_env_file(tmp_path / "nope.env") is None
