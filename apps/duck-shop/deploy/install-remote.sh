#!/usr/bin/env bash
# Установка/обновление Duck Shop на удалённом сервере одной командой.
#
#   HOST=139.28.240.127 bash apps/duck-shop/deploy/install-remote.sh
#   HOST=1.2.3.4 SSH_USER=ubuntu PORT=2222 KEY=~/.ssh/id_ed25519 bash .../install-remote.sh
#
# Пароли и ключи не запрашиваются скриптом: аутентификацию делает ваш ssh (agent/ключ/ввод пароля).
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
command -v tar >/dev/null || die "нет tar"

TARGET="${SSH_USER}@${HOST}"
SSH_OPTS=(-p "$PORT" -o ConnectTimeout=10 -o ServerAliveInterval=15
          -o StrictHostKeyChecking=accept-new -o LogLevel=ERROR)
[[ -n "$KEY" ]] && SSH_OPTS+=(-i "$KEY")

WORK="$(mktemp -d)"
ARCHIVE="$WORK/duck-shop-$(date -u +%Y%m%d-%H%M%S).tar.gz"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

info "1/6 Проверяю SSH до $TARGET:$PORT"
ssh "${SSH_OPTS[@]}" "$TARGET" "echo ok" >/dev/null || die \
"SSH не отвечает. Проверьте IP, ключ (ssh-add -l) и порт. Для отладки: ssh -v $TARGET"

info "2/6 Собираю архив приложения"
tar czf "$ARCHIVE" \
  --exclude='__pycache__' --exclude='.venv' --exclude='data' \
  --exclude='backups' --exclude='.env' --exclude='.pytest_cache' \
  -C "$APP_SRC" duck_shop deploy requirements.txt requirements-dev.txt \
  .env.example README.md Dockerfile docker-compose.yml pytest.ini
info "    $(du -h "$ARCHIVE" | cut -f1) — $ARCHIVE"

info "3/6 Загружаю на сервер"
scp -P "$PORT" -o LogLevel=ERROR ${KEY:+-i "$KEY"} "$ARCHIVE" "$TARGET:/tmp/" >/dev/null

if [[ -f "$APP_SRC/.env" ]]; then
  info "    нашёл локальный .env — загружаю его"
  scp -P "$PORT" -o LogLevel=ERROR ${KEY:+-i "$KEY"} "$APP_SRC/.env" "$TARGET:/tmp/duck-shop.env" >/dev/null
  HAVE_LOCAL_ENV=1
else
  HAVE_LOCAL_ENV=0
fi

info "4/6 Ставлю приложение, venv и systemd-сервис"
set +e
ssh "${SSH_OPTS[@]}" "$TARGET" \
  "APP_DIR='$APP_DIR' SERVICE='$SERVICE' HAVE_LOCAL_ENV='$HAVE_LOCAL_ENV' ARCHIVE='$(basename "$ARCHIVE")' bash -s" <<'REMOTE'
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive

say() { echo "    → $*"; }

# --- python 3.10+ и venv ---
if ! command -v python3 >/dev/null; then
  say "устанавливаю python3"
  apt-get update -qq && apt-get install -y -qq python3 python3-venv python3-pip
fi
PY_OK=$(python3 - <<'PY'
import sys
print(1 if sys.version_info >= (3, 10) else 0)
PY
)
[[ "$PY_OK" == "1" ]] || { echo "нужен Python 3.10+ (установлен $(python3 -V))"; exit 4; }
if ! python3 -c "import venv" 2>/dev/null; then
  say "устанавливаю python3-venv"
  apt-get install -y -qq python3-venv
fi

# --- пользователь сервиса ---
if ! id -u duckshop >/dev/null 2>&1; then
  say "создаю пользователя duckshop"
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin duckshop
fi

# --- распаковка (data/ и .env не трогаем) ---
install -d -m 755 "$APP_DIR"
tar xzf "/tmp/$ARCHIVE" -C "$APP_DIR"
say "код в $APP_DIR"

# --- .env ---
if [[ "$HAVE_LOCAL_ENV" == "1" && -f /tmp/duck-shop.env ]]; then
  install -m 600 -o root -g root /tmp/duck-shop.env "$APP_DIR/.env"
  rm -f /tmp/duck-shop.env
  say ".env обновлён с вашей машины"
elif [[ ! -f "$APP_DIR/.env" ]]; then
  install -m 600 -o root -g root "$APP_DIR/.env.example" "$APP_DIR/.env"
  say ".env создан из примера (нужно заполнить BOT_TOKEN и др.)"
else
  say ".env на сервере уже есть — оставляю как есть"
fi

chown root:root "$APP_DIR/.env" 2>/dev/null || true
chmod 600 "$APP_DIR/.env"

if ! grep -qE '^BOT_TOKEN=.+' "$APP_DIR/.env"; then
  if [[ "$HAVE_LOCAL_ENV" == "1" ]]; then
    echo "BOT_TOKEN пуст в загруженном .env"
  fi
  exit 3
fi

# --- venv и зависимости ---
if [[ ! -x "$APP_DIR/.venv/bin/python" ]]; then
  say "создаю venv"
  python3 -m venv "$APP_DIR/.venv"
fi
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"
say "зависимости установлены"

# --- данные и права ---
install -d -o duckshop -g duckshop -m 750 "$APP_DIR/data"
chown -R duckshop:duckshop "$APP_DIR/duck_shop" "$APP_DIR/data" 2>/dev/null || true

# --- systemd ---
sed "s#/opt/duck-shop#$APP_DIR#g" "$APP_DIR/deploy/duck-shop.service" > "/etc/systemd/system/$SERVICE.service"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
systemctl restart "$SERVICE"
say "сервис $SERVICE перезапущен"

# --- проверка ---
sleep 4
if ! systemctl is-active --quiet "$SERVICE"; then
  echo "СЕРВИС НЕ ЗАПУСТИЛСЯ"
  journalctl -u "$SERVICE" -n 40 --no-pager || true
  exit 5
fi

for _ in $(seq 1 10); do
  if journalctl -u "$SERVICE" -n 60 --no-pager 2>/dev/null | grep -q "Бот запущен"; then
    echo "БОТ ЗАПУЩЕН"
    exit 0
  fi
  sleep 1
done

echo "СЕРВИС РАБОТАЕТ, но в логе нет строки «Бот запущен»"
journalctl -u "$SERVICE" -n 40 --no-pager || true
exit 6
REMOTE
RC=$?
set -e

case "$RC" in
  0)
    info "5/6 Готово"
    info "6/6 Проверка на сервере:"
    echo
    echo "  ssh ${SSH_USER}@${HOST} 'cd $APP_DIR && .venv/bin/python -m duck_shop.tools.doctor --env-file .env'"
    echo "  ssh ${SSH_USER}@${HOST} 'systemctl status $SERVICE --no-pager -n 20'"
    echo
    echo "Дальше в Telegram: клиент создаёт заявку → менеджер присылает ссылку."
    echo "Команды админа: /user <id>, /approve <id>, /resetlimit <id>, /backup"
    ;;
  3)
    echo
    echo "⚠️ На сервере нет рабочего .env (BOT_TOKEN пуст)."
    echo "   Отредактируйте его и перезапустите:"
    echo "   ssh ${SSH_USER}@${HOST} 'nano $APP_DIR/.env && systemctl restart $SERVICE'"
    echo
    echo "   Минимально нужно: BOT_TOKEN, MANAGER_CHAT_ID, MANAGER_IDS, ADMIN_TG_ID."
    ;;
  4)
    die "На сервере старый Python — нужен 3.10+ (Debian 12/Ubuntu 22.04+)"
    ;;
  5)
    die "Сервис не стартовал — смотрите лог выше"
    ;;
  6)
    die "Сервис поднялся, но бот не отрапортовал о запуске — смотрите лог выше"
    ;;
  *)
    die "Установка прервалась (код $RC)"
    ;;
esac
