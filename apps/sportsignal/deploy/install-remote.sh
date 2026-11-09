#!/usr/bin/env bash
# Запускается НА ВАШЕЙ машине (не на сервере). Копирует SportSignal на VPS и устанавливает.
#
#   HOST=139.28.240.127 bash deploy/install-remote.sh              # systemd + nginx
#   HOST=139.28.240.127 bash deploy/install-remote.sh --docker     # Docker, порт 80
#   HOST=139.28.240.127 USER=ubuntu PORT=22 KEY=~/.ssh/id_ed25519 bash deploy/install-remote.sh
#
# Скрипт ничего не пишет в чат и не требует пароля в аргументах: аутентификация — ваш ssh-ключ
# или интерактивный ввод пароля самим ssh.
set -euo pipefail

HOST="${HOST:-}"
USER="${USER:-root}"
PORT="${PORT:-22}"
KEY="${KEY:-}"
MODE="systemd"
[ "${1:-}" = "--docker" ] && MODE="docker"

[ -n "$HOST" ] || { echo "Укажите сервер: HOST=1.2.3.4 bash deploy/install-remote.sh"; exit 1; }

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

SSH_OPTS=(-p "$PORT" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)
[ -n "$KEY" ] && SSH_OPTS+=(-i "$KEY")
remote() { ssh "${SSH_OPTS[@]}" "$USER@$HOST" "$@"; }

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

step "Проверка соединения с $USER@$HOST:$PORT"
remote 'echo connected: $(hostname)'

step "Сборка архива"
TMP_TAR="$(mktemp -t sportsignal.XXXXXX.tar.gz)"
tar czf "$TMP_TAR" -C "$(dirname "$APP_DIR")" \
  --exclude="$(basename "$APP_DIR")/data" \
  --exclude="$(basename "$APP_DIR")/.env" \
  --exclude="$(basename "$APP_DIR")/deploy/*.tar.gz" \
  "$(basename "$APP_DIR")"
ls -lh "$TMP_TAR"

step "Загрузка на сервер"
scp -P "$PORT" ${KEY:+-i "$KEY"} -o StrictHostKeyChecking=accept-new "$TMP_TAR" "$USER@$HOST:/tmp/sportsignal-upload.tar.gz"
rm -f "$TMP_TAR"

step "Распаковка в /opt/sportsignal"
remote "mkdir -p /opt && tar xzf /tmp/sportsignal-upload.tar.gz -C /opt && rm -f /tmp/sportsignal-upload.tar.gz && ls /opt/sportsignal | head"

step "Настройка .env (создаётся один раз)"
remote "cd /opt/sportsignal && if [ ! -f .env ]; then cp .env.example .env; sed -i 's|^PUBLIC_URL=.*|PUBLIC_URL=http://$HOST|; s|^PREDICTIONS_SOURCE=.*|PREDICTIONS_SOURCE=live|' .env; echo 'created .env'; else echo '.env already exists — оставляю как есть'; fi"

if [ "$MODE" = "docker" ]; then
  step "Docker: установка и запуск"
  remote "command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh; cd /opt/sportsignal && docker compose -f deploy/docker-compose.prod.yml up -d --build && docker compose -f deploy/docker-compose.prod.yml ps"
else
  step "systemd + nginx: установка"
  remote "cd /opt/sportsignal && (sudo -n bash deploy/deploy.sh || bash deploy/deploy.sh)"
fi

step "Проверка"
remote "curl -fsS http://127.0.0.1/api/health || true; echo; curl -fsS -o /dev/null -w 'nginx → HTTP %{http_code}\n' http://127.0.0.1/ || true"

step "Готово"
echo "Откройте http://$HOST/  (демо-вход: кнопка «Войти в демо-режиме», админка: /admin)"
echo "Дальше: добавьте в /opt/sportsignal/.env токены Telegram/платежей и перезапустите сервис."
