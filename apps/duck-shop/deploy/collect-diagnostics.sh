#!/usr/bin/env bash
# Собирает безопасный отчёт о работе бота (без токена) — запускать на сервере.
#   bash deploy/collect-diagnostics.sh            # /opt/duck-shop
#   APP_DIR=/srv/duck SERVICE=duck-shop bash deploy/collect-diagnostics.sh
set -uo pipefail

APP_DIR="${APP_DIR:-/opt/duck-shop}"
SERVICE="${SERVICE:-duck-shop}"
PY="$APP_DIR/.venv/bin/python"

echo "==================== Duck Shop diagnostics ===================="
echo "time:    $(date -u '+%Y-%m-%d %H:%M:%S UTC')"
echo "host:    $(hostname)  kernel $(uname -r)"
echo "os:      $(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME")"
echo "uptime:  $(uptime -p 2>/dev/null || uptime)"
echo

echo "--- python ---"
echo "system:  $(command -v python3 >/dev/null && python3 -V || echo 'нет python3')"
[[ -x "$PY" ]] && echo "venv:    $($PY -V)" || echo "venv:    НЕТ ($PY)"
if [[ -x "$PY" ]]; then
  "$PY" - <<'PYEOF' 2>/dev/null
try:
    import aiogram, aiosqlite
    print(f"aiogram: {aiogram.__version__} | aiosqlite: {aiosqlite.__version__}")
except Exception as exc:
    print(f"import error: {exc}")
PYEOF
fi
echo

echo "--- systemd ---"
echo "is-active:  $(systemctl is-active "$SERVICE" 2>&1)"
echo "is-enabled: $(systemctl is-enabled "$SERVICE" 2>&1)"
systemctl show "$SERVICE" -p ActiveEnterTimestamp -p NRestarts --no-pager 2>/dev/null
echo

echo "--- файлы ---"
ls -la "$APP_DIR" 2>/dev/null | head -20
for f in "$APP_DIR/.env" "$APP_DIR/data" "$APP_DIR/data/duck.db"; do
  [[ -e "$f" ]] && stat -c '%a %U:%G %s %n' "$f" || echo "нет: $f"
done
echo

echo "--- .env (токен скрыт) ---"
if [[ -f "$APP_DIR/.env" ]]; then
  while IFS='=' read -r k v; do
    [[ "$k" =~ ^[A-Z_]+$ ]] || continue
    if [[ "$k" == "BOT_TOKEN" ]]; then
      v="${v:0:4}…${v: -4}"
    fi
    echo "$k=$v"
  done < "$APP_DIR/.env"
else
  echo "нет .env"
fi
echo

echo "--- последние логи ---"
journalctl -u "$SERVICE" -n 40 --no-pager 2>&1 | tail -40
echo

echo "--- doctor ---"
if [[ -x "$PY" ]]; then
  ( cd "$APP_DIR" && "$PY" -m duck_shop.tools.doctor --env-file .env 2>&1 )
else
  echo "venv не найден"
fi
echo

echo "--- база ---"
if [[ -x "$PY" && -f "$APP_DIR/data/duck.db" ]]; then
  ( cd "$APP_DIR" && "$PY" - <<'PYEOF' 2>&1
import asyncio, sqlite3
con = sqlite3.connect("data/duck.db")
for label, sql in [
    ("пользователей", "SELECT COUNT(*) FROM users"),
    ("заявок всего", "SELECT COUNT(*) FROM requests"),
    ("активных", "SELECT COUNT(*) FROM requests WHERE status IN ('pending_review','in_review','awaiting_payment','payment_reported')"),
]:
    try:
        print(f"{label}: {con.execute(sql).fetchone()[0]}")
    except Exception as exc:
        print(f"{label}: ошибка {exc}")
try:
    rows = con.execute("SELECT status, COUNT(*) FROM requests GROUP BY status ORDER BY 2 DESC").fetchall()
    print("по статусам: " + ", ".join(f"{s}={n}" for s, n in rows))
except Exception as exc:
    print(f"статусы: ошибка {exc}")
con.close()
PYEOF
  )
else
  echo "база не найдена"
fi
echo
echo "==================== end ===================="
echo "В отчёте нет BOT_TOKEN. Пришлите вывод целиком."
