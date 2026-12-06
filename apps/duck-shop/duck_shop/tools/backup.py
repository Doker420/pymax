"""Создание архива проекта для бэкапа."""

from __future__ import annotations

import tarfile
from datetime import datetime, timezone
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2]      # apps/duck-shop
REPO_ROOT = APP_DIR.parents[1]                     # корень репозитория

APP_ITEMS = [
    "duck_shop",
    "tests",
    "deploy",
    "README.md",
    "requirements.txt",
    "requirements-dev.txt",
    ".env.example",
    "Dockerfile",
    "docker-compose.yml",
    "pytest.ini",
    ".gitignore",
]
EXCLUDE_DIRS = {"__pycache__", ".pytest_cache", "backups", "data", ".venv", ".git"}
EXCLUDE_SUFFIXES = {".pyc", ".db", ".db-wal", ".db-shm"}


def _filter(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
    parts = Path(info.name).parts
    if any(part in EXCLUDE_DIRS for part in parts):
        return None
    if info.name.endswith(".env") and not info.name.endswith(".env.example"):
        return None
    if any(info.name.endswith(suffix) for suffix in EXCLUDE_SUFFIXES):
        return None
    return info


def create_backup(dest_dir: Path | None = None, app_dir: Path | None = None) -> Path:
    app_dir = app_dir or APP_DIR
    dest = Path(dest_dir) if dest_dir else app_dir / "backups"
    dest.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    archive = dest / f"duck-shop-{stamp}.tar.gz"

    with tarfile.open(archive, "w:gz") as tar:
        for name in APP_ITEMS:
            path = app_dir / name
            if path.exists():
                tar.add(path, arcname=name, filter=_filter)

        docs = REPO_ROOT / "docs"
        if docs.is_dir():
            for doc in sorted(docs.glob("*.md")):
                tar.add(doc, arcname=f"docs/{doc.name}", filter=_filter)

    return archive


def main() -> None:  # pragma: no cover - CLI
    archive = create_backup()
    print(archive)


if __name__ == "__main__":
    main()
