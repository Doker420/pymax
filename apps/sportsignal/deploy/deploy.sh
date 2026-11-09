#!/usr/bin/env bash
# SportSignal — идемпотентная установка/обновление на VPS (Ubuntu/Debian).
# Запуск: sudo bash deploy/deploy.sh
# Переменные: APP_DIR (по умолчанию /opt/sportsignal), APP_USER (sportsignal), PORT (3000).
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/sportsignal}"
APP_USER="${APP_USER:-sportsignal}"
PORT="${PORT:-3000}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Запустите от root: sudo bash deploy/deploy.sh"
[ -f "$APP_DIR/server.js" ] || die "Нет $APP_DIR/server.js — сначала скопируйте код приложения в $APP_DIR"

log "Node.js ≥ 20"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

log "nginx"
if ! command -v nginx >/dev/null 2>&1; then
  apt-get update && apt-get install -y nginx
fi

log "Системный пользователь $APP_USER"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$APP_DIR/data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

log ".env"
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  PUBLIC_IP="${PUBLIC_IP:-$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)}"
  sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=http://${PUBLIC_IP:-127.0.0.1}|" "$APP_DIR/.env"
  sed -i "s|^PREDICTIONS_SOURCE=.*|PREDICTIONS_SOURCE=live|" "$APP_DIR/.env"
  echo "Создан $APP_DIR/.env — добавьте TELEGRAM_* и ключи платежей."
fi

log "systemd"
install -m 644 "$APP_DIR/deploy/sportsignal.service" /etc/systemd/system/sportsignal.service
sed -i "s|/opt/sportsignal|$APP_DIR|g; s|^User=.*|User=$APP_USER|; s|^Group=.*|Group=$APP_USER|" /etc/systemd/system/sportsignal.service
systemctl daemon-reload
systemctl enable sportsignal >/dev/null 2>&1 || true
systemctl restart sportsignal
sleep 2
systemctl --no-pager --lines=6 status sportsignal || true

log "nginx"
install -m 644 "$APP_DIR/deploy/nginx.conf" /etc/nginx/sites-available/sportsignal
ln -sf /etc/nginx/sites-available/sportsignal /etc/nginx/sites-enabled/sportsignal
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx 2>/dev/null || systemctl restart nginx

log "Firewall"
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH >/dev/null 2>&1 || true
  ufw allow 80/tcp  >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
fi

log "Проверка"
sleep 1
curl -fsS "http://127.0.0.1:$PORT/api/health" && echo
curl -fsS -o /dev/null -w "nginx → HTTP %{http_code}\n" "http://127.0.0.1/"

printf '\n\033[1;32mГотово.\033[0m Откройте http://%s/ — демо-вход в приложении, /admin для админки.\n' \
  "$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || echo '<IP>')"
