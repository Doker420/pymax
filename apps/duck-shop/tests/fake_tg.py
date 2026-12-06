"""Мини-сервер Telegram Bot API для интеграционных тестов (без сети)."""

from __future__ import annotations

import json
import time
from typing import Any

from aiohttp import web


class FakeTelegram:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.raw_bodies: list[tuple[str, str]] = []
        self._message_id = 1000
        self.app = web.Application()
        self.app.router.add_post("/bot{token}/{method}", self._handle)

    async def _handle(self, request: web.Request) -> web.Response:
        method = request.match_info["method"]
        if (request.content_type or "").startswith("application/json"):
            payload = json.loads(await request.text() or "{}")
        else:
            payload = dict(await request.post())
        self.raw_bodies.append((method, request.content_type or ""))
        self.calls.append((method, payload))
        return web.json_response({"ok": True, "result": self._result(method, payload)})

    def _next_message(self, payload: dict[str, Any], text: str | None = None) -> dict[str, Any]:
        self._message_id += 1
        chat_id = payload.get("chat_id", 0)
        return {
            "message_id": self._message_id,
            "date": int(time.time()),
            "chat": {
                "id": int(chat_id),
                "type": "private" if int(chat_id) > 0 else "supergroup",
                "title": "Managers",
            },
            "from": {"id": 42, "is_bot": True, "first_name": "DuckBot", "username": "duck_bot"},
            "text": text if text is not None else payload.get("text", ""),
        }

    def _result(self, method: str, payload: dict[str, Any]) -> Any:
        if method in ("sendMessage", "editMessageText", "sendPhoto"):
            return self._next_message(payload)
        if method in ("editMessageReplyMarkup", "deleteMessage"):
            return True
        if method == "answerCallbackQuery":
            return True
        if method == "getMe":
            return {"id": 42, "is_bot": True, "first_name": "DuckBot", "username": "duck_bot"}
        if method == "deleteWebhook":
            return True
        if method == "getUpdates":
            return []
        return True

    # ---------- helpers ----------

    def sent_messages(self) -> list[dict[str, Any]]:
        return [payload for method, payload in self.calls if method == "sendMessage"]

    def to_chat(self, chat_id: int) -> list[dict[str, Any]]:
        return [p for p in self.sent_messages() if int(p.get("chat_id", 0)) == chat_id]

    def edits(self) -> list[dict[str, Any]]:
        return [payload for method, payload in self.calls if method == "editMessageText"]

    def last_edit(self) -> dict[str, Any]:
        edits = self.edits()
        assert edits, "нет вызовов editMessageText"
        return edits[-1]

    def last_to(self, chat_id: int) -> dict[str, Any]:
        messages = self.to_chat(chat_id)
        assert messages, f"нет сообщений в чат {chat_id}"
        return messages[-1]


class Sequencer:
    def __init__(self) -> None:
        self._n = 0

    def next(self) -> int:
        self._n += 1
        return self._n

    def message_id(self) -> int:
        self._n += 1
        return self._n + 500
