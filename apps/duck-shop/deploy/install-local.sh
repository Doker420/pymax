#!/usr/bin/env bash
# Установка/обновление Duck Shop НА ЭТОМ сервере (без SSH, без git-клона).
#
#   sudo bash deploy/install-local.sh
#   sudo ENV_SRC=/root/duck-old/.env bash deploy/install-local.sh
#
# Запускать из каталога apps/duck-shop (или указать APP_SRC=/путь/к/приложению).
set -Eeuo pipefail

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC="${APP_SRC:-$(cd "$SELF_DIR/.." && pwd)}"
APP_DIR="${APP_DIR:-/opt/duck-shop}"
SERVICE="${SERVICE:-duck-shop}"

die() { echo "❌ $*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "нужен root: sudo bash $0"
[[ -f "$APP_SRC/duck_shop/bot.py" ]] || die "не вижу код приложения в $APP_SRC (запустите из apps/duck-shop)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ARCHIVE="$WORK/duck-shop.tar.gz"

echo "==> собираю архив из $APP_SRC"
tar czf "$ARCHIVE" \
  --exclude='__pycache__' --exclude='.venv' --exclude='data' \
  --exclude='backups' --exclude='.env' --exclude='.pytest_cache' \
  -C "$APP_SRC" duck_shop deploy requirements.txt requirements-dev.txt \
  .env.example README.md DEPLOY.md Dockerfile docker-compose.yml pytest.ini

echo "==> устанавливаю"
ARCHIVE="$ARCHIVE" APP_DIR="$APP_DIR" SERVICE="$SERVICE" \
  ENV_SRC="${ENV_SRC:-}" HAVE_LOCAL_ENV=0 STOP_OLD="${STOP_OLD:-1}" \
  bash "$SELF_DIR/install.sh"
