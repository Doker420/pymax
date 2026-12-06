#!/usr/bin/env bash
# Установка/обновление Duck Shop на удалённом сервере одной командой.
#
#   HOST=139.28.240.127 bash apps/duck-shop/deploy/install-remote.sh
#   HOST=1.2.3.4 SSH_USER=ubuntu PORT=2222 KEY=~/.ssh/id_ed25519 bash .../install-remote.sh
#
# Если бот уже стоит на самом сервере и SSH не нужен — используйте install-local.sh.
set -Eeuo pipefail

HOST="${HOST:-}"
SSH_USER="${SSH_USER:-root}"
PORT="${PORT:-22}"
KEY="${KEY:-}"
APP_DIR="${APP_DIR:-/opt/duck-shop}"
SERVICE="${SERVICE:-duck-shop}"

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC="$(cd "$SELF_DIR/.." && pwd)"

die() { echo "❌ $*" >&2; exit 1; }
info() { echo "==> $*"; }

[[ -n "$HOST" ]] || die "Укажите сервер: HOST=139.28.240.127 bash $0"
command -v ssh >/dev/null || die "нет ssh"

TARGET="${SSH_USER}@${HOST}"
SSH_OPTS=(-p "$PORT" -o ConnectTimeout=10 -o ServerAliveInterval=15
          -o StrictHostKeyChecking=accept-new -o LogLevel=ERROR)
[[ -n "$KEY" ]] && SSH_OPTS+=(-i "$KEY")

WORK="$(mktemp -d)"
ARCHIVE_NAME="duck-shop-$(date -u +%Y%m%d-%H%M%S).tar.gz"
ARCHIVE="$WORK/$ARCHIVE_NAME"
trap 'rm -rf "$WORK"' EXIT

info "1/5 Проверяю SSH до $TARGET:$PORT"
ssh "${SSH_OPTS[@]}" "$TARGET" "echo ok" >/dev/null \
  || die "SSH не отвечает. Проверьте IP, порт и ключ (ssh-add -l). Отладка: ssh -v $TARGET"

info "2/5 Собираю архив"
tar czf "$ARCHIVE" \
  --exclude='__pycache__' --exclude='.venv' --exclude='data' \
  --exclude='backups' --exclude='.env' --exclude='.pytest_cache' \
  -C "$APP_SRC" duck_shop deploy requirements.txt requirements-dev.txt \
  .env.example README.md DEPLOY.md Dockerfile docker-compose.yml pytest.ini
info "    $(du -h "$ARCHIVE" | cut -f1)"

info "3/5 Загружаю архив и установщик"
scp -P "$PORT" -o LogLevel=ERROR ${KEY:+-i "$KEY"} \
  "$ARCHIVE" "$SELF_DIR/install.sh" "$TARGET:/tmp/" >/dev/null
ssh "${SSH_OPTS[@]}" "$TARGET" "mv /tmp/install.sh /tmp/duck-shop-install.sh"

HAVE_LOCAL_ENV=0
if [[ -f "$APP_SRC/.env" ]]; then
  info "    нашёл локальный .env — загружаю"
  scp -P "$PORT" -o LogLevel=ERROR ${KEY:+-i "$KEY"} "$APP_SRC/.env" "$TARGET:/tmp/duck-shop.env" >/dev/null
  HAVE_LOCAL_ENV=1
fi

info "4/5 Устанавливаю на сервере"
SUDO=""
if [[ "$SSH_USER" != "root" ]]; then
  SUDO="sudo -n"
fi

set +e
ssh "${SSH_OPTS[@]}" "$TARGET" \
  "ARCHIVE=/tmp/$ARCHIVE_NAME APP_DIR='$APP_DIR' SERVICE='$SERVICE' \
   HAVE_LOCAL_ENV='$HAVE_LOCAL_ENV' STOP_OLD='${STOP_OLD:-1}' \
   $SUDO bash /tmp/duck-shop-install.sh"
RC=$?
set -e

case "$RC" in
  0)
    info "5/5 Готово"
    echo
    echo "Проверка:"
    echo "  ssh ${SSH_USER}@${HOST} 'cd $APP_DIR && .venv/bin/python -m duck_shop.tools.doctor --env-file .env'"
    echo "  ssh ${SSH_USER}@${HOST} 'systemctl status $SERVICE --no-pager -n 20'"
    echo
    echo "В Telegram: админ пишет боту /diag, менеджер присылает ссылку клиенту."
    ;;
  3)
    echo
    echo "⚠️ На сервере пустой BOT_TOKEN в $APP_DIR/.env."
    echo "   Заполните и перезапустите:"
    echo "   ssh ${SSH_USER}@${HOST} 'nano $APP_DIR/.env && systemctl restart $SERVICE'"
    ;;
  4) die "на сервере Python старее 3.10 (нужен Debian 12 / Ubuntu 22.04+)" ;;
  5) die "сервис не стартовал — журнал выше" ;;
  6) die "сервис поднялся, но бот не отрапортовал о запуске — журнал выше" ;;
  *) die "установка прервалась (код $RC)" ;;
esac
