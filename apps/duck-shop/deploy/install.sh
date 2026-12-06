#!/usr/bin/env bash
# Установка Duck Shop на ЭТОЙ машине. Запускать от root.
# Вызывается из install-local.sh / install-remote.sh, но можно и вручную:
#   ARCHIVE=/tmp/duck-shop.tar.gz bash deploy/install.sh
#
# Переменные: APP_DIR (по умолчанию /opt/duck-shop), SERVICE (duck-shop),
#             HAVE_LOCAL_ENV (1 — взять /tmp/duck-shop.env), ENV_SRC (путь к готовому .env),
#             STOP_OLD (1 — погасить старые копии бота, чтобы не было Conflict).
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/opt/duck-shop}"
SERVICE="${SERVICE:-duck-shop}"
HAVE_LOCAL_ENV="${HAVE_LOCAL_ENV:-0}"
ENV_SRC="${ENV_SRC:-}"
STOP_OLD="${STOP_OLD:-1}"
ARCHIVE="${ARCHIVE:-}"

say() { echo "    → $*"; }
die() { echo "❌ $1" >&2; exit "${2:-1}"; }

[[ $EUID -eq 0 ]] || die "нужен root: sudo bash $0"
[[ -n "$ARCHIVE" && -f "$ARCHIVE" ]] || die "не найден архив кода (ARCHIVE=$ARCHIVE)"
command -v systemctl >/dev/null || die "нет systemd — используйте Dockerfile или запуск вручную"

export DEBIAN_FRONTEND=noninteractive

# --- Python 3.10+ и venv ---
if ! command -v python3 >/dev/null; then
  say "устанавливаю python3"
  apt-get update -qq && apt-get install -y -qq python3 python3-venv python3-pip
fi
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' \
  || die "нужен Python 3.10+ (сейчас $(python3 -V))" 4
python3 -c 'import venv' 2>/dev/null || { say "ставлю python3-venv"; apt-get install -y -qq python3-venv; }

# --- пользователь сервиса ---
id -u duckshop >/dev/null 2>&1 || { say "создаю пользователя duckshop"; \
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin duckshop; }

# --- распаковка кода (data/ и .env не трогаем) ---
install -d -m 755 "$APP_DIR"
tar xzf "$ARCHIVE" -C "$APP_DIR"
say "код распакован в $APP_DIR"

# --- .env: сначала свой, потом ищем на диске, потом пример ---
if [[ "$HAVE_LOCAL_ENV" == "1" && -f /tmp/duck-shop.env ]]; then
  install -m 600 -o root -g root /tmp/duck-shop.env "$APP_DIR/.env"
  rm -f /tmp/duck-shop.env
  say ".env загружен с вашей машины"
elif [[ -n "$ENV_SRC" && -f "$ENV_SRC" ]]; then
  install -m 600 -o root -g root "$ENV_SRC" "$APP_DIR/.env"
  say ".env взят из $ENV_SRC"
elif [[ -f "$APP_DIR/.env" ]]; then
  say ".env уже есть — оставляю как есть"
else
  FOUND="$(find /root /opt /srv /home -maxdepth 4 -type f -name '.env' \
             -path '*duck*/*' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)"
  if [[ -n "$FOUND" ]]; then
    install -m 600 -o root -g root "$FOUND" "$APP_DIR/.env"
    say ".env найден на сервере: $FOUND"
  else
    install -m 600 -o root -g root "$APP_DIR/.env.example" "$APP_DIR/.env"
    say ".env создан из примера — нужно заполнить"
  fi
fi
chown root:root "$APP_DIR/.env" 2>/dev/null || true
chmod 600 "$APP_DIR/.env"

grep -qE '^BOT_TOKEN=.+' "$APP_DIR/.env" || die \
"в $APP_DIR/.env пустой BOT_TOKEN — заполните (BOT_TOKEN, MANAGER_CHAT_ID, MANAGER_IDS, ADMIN_TG_ID) и запустите: systemctl restart $SERVICE" 3

# --- зависимости ---
if [[ ! -x "$APP_DIR/.venv/bin/python" ]]; then
  say "создаю venv"
  python3 -m venv "$APP_DIR/.venv"
fi
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"
say "зависимости установлены"

install -d -o duckshop -g duckshop -m 750 "$APP_DIR/data"
chown -R duckshop:duckshop "$APP_DIR/duck_shop" "$APP_DIR/data" 2>/dev/null || true

# --- гасим старые копии бота, иначе Telegram отдаст «Conflict» ---
if [[ "$STOP_OLD" == "1" ]]; then
  while read -r unit; do
    [[ -n "$unit" && "$unit" != "$SERVICE.service" ]] || continue
    say "останавливаю старый сервис $unit"
    systemctl stop "$unit" 2>/dev/null || true
    systemctl disable "$unit" >/dev/null 2>&1 || true
  done < <(systemctl list-units --type=service --state=active --no-legend 2>/dev/null \
             | awk '{print $1}' | grep -E '^(duck|duck_shop|duck-shop)' | grep -v "^$SERVICE.service$" || true)

  for pid in $(pgrep -f "duck_shop[.]bot" 2>/dev/null || true); do
    say "останавливаю посторонний процесс бота (pid $pid)"
    kill "$pid" 2>/dev/null || true
  done
  sleep 1
  for pid in $(pgrep -f "duck_shop[.]bot" 2>/dev/null || true); do
    kill -9 "$pid" 2>/dev/null || true
  done
fi

# --- systemd ---
sed "s#/opt/duck-shop#$APP_DIR#g" "$APP_DIR/deploy/duck-shop.service" > "/etc/systemd/system/$SERVICE.service"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
systemctl restart "$SERVICE"
say "сервис $SERVICE перезапущен"

sleep 4
if ! systemctl is-active --quiet "$SERVICE"; then
  echo "❌ сервис не запустился, последние строки журнала:"
  journalctl -u "$SERVICE" -n 40 --no-pager || true
  exit 5
fi

for _ in $(seq 1 10); do
  if journalctl -u "$SERVICE" -n 60 --no-pager 2>/dev/null | grep -q "Бот запущен"; then
    echo "✅ бот запущен ($SERVICE, $APP_DIR)"
    exit 0
  fi
  sleep 1
done

echo "⚠️ сервис работает, но в журнале нет строки «Бот запущен»:"
journalctl -u "$SERVICE" -n 40 --no-pager || true
exit 6
