#!/usr/bin/env bash
# Обновление УЖЕ РАБОТАЮЩЕГО бота: находит текущую установку, обновляет код в ней же,
# сохраняет .env и базу, перезапускает тем же способом, которым бот был запущен.
#
#   sudo bash deploy/update-local.sh --dry-run   # только показать, что найдено
#   sudo bash deploy/update-local.sh             # обновить
#   sudo APP_DIR=/root/duck-shop bash deploy/update-local.sh
#
# Запускать из свежего чекаута: git clone -b arena/0d7808be-pymax https://github.com/Doker420/pymax /tmp/pymax
set -Eeuo pipefail

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC="${APP_SRC:-$(cd "$SELF_DIR/.." && pwd)}"

APP_DIR="${APP_DIR:-}"
SERVICE="${SERVICE:-}"
DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

say() { echo "    → $*"; }
info() { echo "==> $*"; }
die() { echo "❌ $1" >&2; exit "${2:-1}"; }

[[ $EUID -eq 0 ]] || die "нужен root: sudo bash $0"
[[ -f "$APP_SRC/duck_shop/bot.py" ]] || die "не вижу код новой версии в $APP_SRC"

# ---------- 1. находим работающую установку ----------
PIDS=()
DIRS=()
for pid in $(pgrep -f python 2>/dev/null || true); do
  [[ "$pid" == "$$" ]] && continue
  exe="$(readlink -f "/proc/$pid/exe" 2>/dev/null || true)"
  # только настоящие интерпретаторы, и только те, где реально python (не наши сборки)
  [[ "$(basename "${exe:-}")" == python* ]] || continue
  cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  d="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  if [[ "$cmd" == *duck* ]] || [[ -n "$d" && -f "$d/duck_shop/bot.py" ]]; then
    PIDS+=("$pid")
    [[ -n "$d" && -d "$d" ]] && DIRS+=("$d")
  fi
done

if [[ -z "$APP_DIR" && ${#DIRS[@]} -gt 0 ]]; then
  APP_DIR="$(printf '%s\n' "${DIRS[@]}" | sort -u | head -1)"
  [[ $(printf '%s\n' "${DIRS[@]}" | sort -u | wc -l) -gt 1 ]] && \
    die "бот запущен из нескольких каталогов: $(printf '%s ' "${DIRS[@]}")— укажите APP_DIR=/нужный"
fi

if [[ -z "$APP_DIR" ]]; then
  info "запущенного бота не видно, ищу установку на диске"
  APP_DIR="$(find /root /opt /srv /home /usr/local -maxdepth 4 -type f -path '*/duck_shop/bot.py' 2>/dev/null \
             | sed 's|/duck_shop/bot.py||' | head -1 || true)"
fi
if [[ -z "$APP_DIR" ]]; then
  echo "❌ Установку Duck Shop автоматически найти не удалось. Что видно на сервере:"
  echo
  echo "--- python-процессы:"
  ps -eo pid,comm,args 2>/dev/null | awk '$2 ~ /^python/ { $2=""; print "  "$0 }' | head -10 || true
  echo "--- docker:"
  if command -v docker >/dev/null 2>&1; then
    docker ps -a --format '  {{.Names}} | {{.Image}} | {{.Status}} | {{.Command}}' 2>/dev/null | head -10 || echo "  docker не отвечает"
  else
    echo "  docker не установлен"
  fi
  echo "--- юниты systemd (duck/bot/shop/ytka/order):"
  systemctl list-units --type=service --all --no-legend 2>/dev/null \
    | awk '{print "  "$1" "$4}' | grep -Ei 'duck|bot|shop|ytka|order|magazin' | head -10 || echo "  нет"
  echo "--- файлы bot.py / main.py / run.py с aiogram или telebot:"
  find /root /opt /srv /home /var/www /usr/local -maxdepth 6 -type f \
       \( -name 'bot.py' -o -name 'main.py' -o -name 'app.py' -o -name 'run.py' \) 2>/dev/null \
    | while read -r f; do grep -lqsE 'aiogram|telebot|python-telegram-bot' "$f" && echo "  $f"; done | head -10
  echo "--- базы sqlite (крупнее 4 КБ):"
  find /root /opt /srv /home /var/www -maxdepth 6 -type f -name '*.db' 2>/dev/null | head -10 | sed 's/^/  /'
  echo
  echo "Чужой бот (если нашёлся выше): это ДРУГОЙ проект — этот скрипт его не обновляет."
  echo "Если бот запущен из другого каталога: sudo APP_DIR=/полный/путь bash $0 --dry-run"
  echo "Если бот — другой проект (не duck_shop), обновлять его этим скриптом нельзя."
  exit 1
fi
[[ -f "$APP_DIR/duck_shop/bot.py" ]] || die "в $APP_DIR нет duck_shop/bot.py"

# ---------- 2. как он запущен ----------
PID="${PIDS[0]:-}"
MODE="none"
UNIT=""
CONTAINER=""
if [[ -n "$PID" ]]; then
  cand_unit="$( (cat "/proc/$PID/cgroup" 2>/dev/null || true) | grep -oE '[^/]+\.service' | head -1 || true)"
  # берём юнит только если он действительно запускает наш бот (а не ssh.service/systemd-logind)
  if [[ -n "$cand_unit" ]] && systemctl show -p ExecStart "$cand_unit" 2>/dev/null | grep -q 'duck_shop'; then
    UNIT="$cand_unit"
    MODE="systemd"
  fi
fi
if [[ "$MODE" == "none" ]] && command -v docker >/dev/null 2>&1; then
  CONTAINER="$(docker ps --format '{{.Names}} {{.Command}}' 2>/dev/null | grep -i 'duck' | awk '{print $1}' | head -1 || true)"
  [[ -n "$CONTAINER" ]] && MODE="docker"
fi
if [[ "$MODE" == "none" && -n "$PID" ]]; then
  MODE="process"
fi
if [[ "$MODE" == "none" ]]; then
  UNIT="$(systemctl list-unit-files --type=service --no-legend 2>/dev/null \
            | awk '{print $1}' | grep -E '^(duck-shop|duck_shop|duck)\.service$' | head -1 || true)"
  if [[ -n "$UNIT" ]]; then
    [[ -n "$SERVICE" ]] && UNIT="$SERVICE.service"
    MODE="systemd"
  fi
fi
[[ -n "$SERVICE" && "$MODE" == "systemd" ]] && UNIT="$SERVICE.service"

# ---------- 3. python, .env, база ----------
PY=""
for cand in "$APP_DIR/.venv/bin/python" "$APP_DIR/venv/bin/python"; do
  [[ -x "$cand" ]] && PY="$cand" && break
done
if [[ -z "$PY" && -n "$PID" ]]; then
  exe="$(readlink -f "/proc/$PID/exe" 2>/dev/null || true)"
  [[ "$exe" == *"/.venv/"* || "$exe" == *"/venv/"* ]] && PY="$exe"
fi
[[ -z "$PY" ]] && PY="$(command -v python3)"

DB_PATH="data/duck.db"
if [[ -f "$APP_DIR/.env" ]]; then
  val="$(grep -E '^DB_PATH=' "$APP_DIR/.env" | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
  [[ -n "$val" ]] && DB_PATH="$val"
fi
[[ "$DB_PATH" != /* ]] && DB_PATH="$APP_DIR/$DB_PATH"

db_info="нет файла"
if [[ -f "$DB_PATH" ]]; then
  db_info="$("$PY" - "$DB_PATH" <<'PY' 2>/dev/null || echo "не читается"
import sqlite3, sys, os
p = sys.argv[1]
con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
u = con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
r = con.execute("SELECT COUNT(*) FROM requests").fetchone()[0]
con.close()
print(f"{os.path.getsize(p)//1024} КБ, пользователей {u}, заявок {r}")
PY
)"
fi

# ---------- 4. отчёт ----------
echo
echo "Найдено:"
echo "  каталог:   $APP_DIR"
echo "  запуск:    $MODE${UNIT:+ ($UNIT)}${CONTAINER:+ (docker: $CONTAINER)}${PID:+ [pid $PID]}"
echo "  python:    $PY"
echo "  .env:      $([[ -f "$APP_DIR/.env" ]] && stat -c '%a %U:%G' "$APP_DIR/.env" || echo 'НЕТ')"
echo "  база:      $DB_PATH — $db_info"
echo "  новая версия: $APP_SRC"
echo

if [[ -f "$APP_DIR/.env" ]] && ! grep -qE '^BOT_TOKEN=.+' "$APP_DIR/.env"; then
  die "в $APP_DIR/.env пустой BOT_TOKEN — обновлять нечего, сначала заполните .env"
fi

if [[ $DRY_RUN -eq 1 ]]; then
  echo "Это --dry-run: ничего не изменено. Запустите без флага, чтобы обновить."
  exit 0
fi

# ---------- 5. бэкап кода и базы ----------
BK="$APP_DIR/backups"
install -d "$BK"
TS="$(date -u +%Y%m%d-%H%M%S)"
CODE_BK="$BK/pre-update-code-$TS.tar.gz"
DB_BK=""
tar czf "$CODE_BK" -C "$APP_DIR" duck_shop deploy requirements.txt requirements-dev.txt 2>/dev/null \
  || tar czf "$CODE_BK" -C "$APP_DIR" duck_shop
say "код сохранён: $CODE_BK"
if [[ -f "$DB_PATH" ]]; then
  DB_BK="$BK/pre-update-db-$TS.db"
  "$PY" - "$DB_PATH" "$DB_BK" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close(); src.close()
PY
  say "база сохранена: $DB_BK"
fi

# ---------- 6. новый код поверх старого ----------
OWNER="$(stat -c '%U:%G' "$APP_DIR/duck_shop")"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
ARCHIVE="$WORK/update.tar.gz"
info "Собираю архив новой версии"
tar czf "$ARCHIVE" \
  --exclude='__pycache__' --exclude='.venv' --exclude='data' \
  --exclude='backups' --exclude='.env' --exclude='.pytest_cache' \
  -C "$APP_SRC" duck_shop deploy requirements.txt requirements-dev.txt \
  .env.example README.md DEPLOY.md Dockerfile docker-compose.yml pytest.ini

info "Обновляю код в $APP_DIR (.env и data/ не трогаю)"
tar xzf "$ARCHIVE" -C "$APP_DIR"
chown -R "$OWNER" "$APP_DIR/duck_shop"
[[ -d "$APP_DIR/deploy" ]] && chown -R "$OWNER" "$APP_DIR/deploy"
say "код обновлён"

# ---------- 7. зависимости ----------
info "Обновляю зависимости"
if [[ -x "$APP_DIR/.venv/bin/pip" ]]; then
  "$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"
elif [[ -x "$APP_DIR/venv/bin/pip" ]]; then
  "$APP_DIR/venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"
else
  python3 -m pip install -q -r "$APP_DIR/requirements.txt" 2>/dev/null \
    || python3 -m pip install -q --break-system-packages -r "$APP_DIR/requirements.txt"
fi
say "зависимости готовы"

# ---------- 8. перезапуск тем же способом ----------
info "Перезапускаю ($MODE)"
MAIL_LOG=""
case "$MODE" in
  systemd)
    systemctl daemon-reload 2>/dev/null || true
    systemctl restart "$UNIT"
    MAIL_LOG="journalctl"
    ;;
  docker)
    docker restart "$CONTAINER" >/dev/null
    MAIL_LOG="docker"
    ;;
  process)
    LOG_BEFORE=0
    [[ -f "$APP_DIR/bot.log" ]] && LOG_BEFORE="$(stat -c %s "$APP_DIR/bot.log")"
    for p in "${PIDS[@]}"; do
      kill "$p" 2>/dev/null || true
    done
    sleep 2
    for p in "${PIDS[@]}"; do
      kill -9 "$p" 2>/dev/null || true
    done
    OLD_ARGS=()
    [[ -n "$PID" ]] && mapfile -d '' -t OLD_ARGS < "/proc/$PID/cmdline" 2>/dev/null || true
    if [[ ${#OLD_ARGS[@]} -gt 1 ]]; then
      RUN_ARGS=("${OLD_ARGS[@]:1}")
    else
      RUN_ARGS=(-m duck_shop.bot)
    fi
    say "запускаю: $PY ${RUN_ARGS[*]}"
    cd "$APP_DIR"
    nohup "$PY" "${RUN_ARGS[@]}" </dev/null >> "$APP_DIR/bot.log" 2>&1 &
    echo $! > "$APP_DIR/bot.pid"
    cd - >/dev/null
    MAIL_LOG="file"
    ;;
  *)
    die "не понял, как бот был запущен. Запустите вручную: cd $APP_DIR && $PY -m duck_shop.bot"
    ;;
esac

show_log() {
  case "$MAIL_LOG" in
    journalctl) journalctl -u "$UNIT" -n 40 --no-pager ;;
    docker) docker logs --tail 40 "$CONTAINER" 2>&1 ;;
    file) tail -n 40 "$APP_DIR/bot.log" 2>/dev/null ;;
  esac
}

# ---------- 9. проверка ----------
OK=0
for _ in $(seq 1 15); do
  case "$MAIL_LOG" in
    journalctl) journalctl -u "$UNIT" -n 60 --no-pager 2>/dev/null | grep -q "Бот запущен" && OK=1 ;;
    docker) docker logs --tail 60 "$CONTAINER" 2>&1 | grep -q "Бот запущен" && OK=1 ;;
    file)
      pid_alive=0
      [[ -f "$APP_DIR/bot.pid" ]] && kill -0 "$(cat "$APP_DIR/bot.pid")" 2>/dev/null && pid_alive=1
      [[ $pid_alive -eq 1 ]] && tail -c +$((LOG_BEFORE + 1)) "$APP_DIR/bot.log" 2>/dev/null | grep -q "Бот запущен" && OK=1
      ;;
  esac
  [[ $OK -eq 1 ]] && break
  sleep 1
done

if [[ $OK -ne 1 ]]; then
  echo
  echo "⚠️ бот не отрапортовал о запуске. Последние строки:"
  show_log
  echo
  echo "Откат:"
  echo "  tar xzf $CODE_BK -C $APP_DIR"
  [[ -n "$DB_BK" ]] && echo "  cp -f $DB_BK $DB_PATH"
  echo "  systemctl restart ${UNIT:-duck-shop}   # или запустите как раньше"
  exit 6
fi

echo
echo "✅ Обновлено и запущено: $APP_DIR"
echo "   .env и база сохранены (бэкапы: $CODE_BK${DB_BK:+, $DB_BK})"
echo
echo "Проверка в Telegram: админ пишет боту /diag и /check <ссылка>."
