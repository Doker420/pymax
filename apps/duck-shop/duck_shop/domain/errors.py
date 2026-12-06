"""Базовые ошибки домена (без зависимостей, чтобы избежать циклов импорта)."""

from __future__ import annotations


class DomainError(RuntimeError):
    """Действие отклонено бизнес-правилом."""


class InvalidTransition(DomainError):
    """Недопустимый переход статуса (или действие уже выполнено)."""


class NotFound(DomainError):
    """Заявка/пользователь не найден."""


class TopupBlocked(DomainError):
    """Пополнение запрещено: новый пользователь, лимит или блокировка."""

    def __init__(self, reason: str, message: str, next_at: str | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.next_at = next_at
