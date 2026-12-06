"""Совместимая точка входа: запускает Duck Shop из этого каталога.

Нужна для проектов, где бот стартует файлом (`venv/bin/python run.py`) — systemd, nohup, screen.
`.env` подхватывается автоматически (см. duck_shop.config.load_env_file).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from duck_shop.bot import main  # noqa: E402

if __name__ == "__main__":
    main()
