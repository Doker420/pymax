#!/usr/bin/env bash
# Переводит простой бот (`venv/bin/python run.py`) на этот код (duck_shop),
# сохраняя .env и делая резервные копии. Запуск: sudo bash deploy/takeover.sh
#
#   TARGET=/home/bot            каталог бота (по умолчанию /home/bot)
#   RESTART=1                   сразу запустить бота после замены
#   APP_SRC=...                 откуда брать новый код (по умолчанию — этот репозиторий)
set -Eeuo pipefail

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_SRC="${APP_SRC:-$(cd "$SELF_DIR/.." && pwd)}"
TARGET="${TARGET:-/home/bot}"
RESTART="${RESTART:-0}"

say() { echo "    → $*"; }
info() { echo "==> $*"; }
die() { echo "❌ $1" >&2; exit "${2:-1}"; }

[[ -f "$APP_SRC/duck_shop/bot.py" ]] || die "не вижу код в $APP_SRC"
[[ -d "$TARGET" ]] || die "нет каталога $TARGET — укажите TARGET=/путь/к/боту"

VENV=""
for cand in "$TARGET/venv" "$TARGET/.venv"; do
  [[ -x "$cand/bin/python" ]] && VENV="$cand" && break
done
[[ -n "$VENV" ]] || die "не нашёл venv в $TARGET (ожидал $TARGET/venv или $TARGET/.venv)"

if [[ $EUID -ne 0 && ! -w "$TARGET" ]]; then
  die "нужен root (или запуск от владельца $TARGET): sudo bash $0"
fi

TS="$(date -u +%Y%m%d-%H%M%S)"
BK="$TARGET/backups"
install -d -m 700 "$BK"

echo
echo "Каталог:  $TARGET"
echo "venv:     $VENV"
echo "новый код: $APP_SRC"
echo

# ---------- 1. бэкап ----------
info "Сохраняю текущее состояние"
BACKUP="$BK/pre-takeover-$TS.tar.gz"
ITEMS=()
for f in "$TARGET"/*.py "$TARGET"/.env "$TARGET"/*.db; do
  [[ -e "$f" ]] && ITEMS+=("$(basename "$f")")
done
[[ ${#ITEMS[@]} -gt 0 ]] || die "в $TARGET нет ни .py, ни .env — это точно каталог бота?"
tar czf "$BACKUP" -C "$TARGET" "${ITEMS[@]}"
chmod 600 "$BACKUP"
say "архив: $BACKUP"

# ---------- 2. гасим текущий процесс ----------
PIDS=()
for pid in $(pgrep -f "python.*$TARGET/" 2>/dev/null || true); do
  exe="$(readlink -f "/proc/$pid/exe" 2>/dev/null || true)"
  [[ "$(basename "${exe:-}")" == python* ]] && PIDS+=("$pid")
done
if [[ ${#PIDS[@]} -gt 0 ]]; then
  info "Останавливаю текущий бот (pid ${PIDS[*]})"
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  sleep 2
  for pid in "${PIDS[@]}"; do kill -9 "$pid" 2>/dev/null || true; done
else
  say "запущенного процесса не видно — продолжаю"
fi
UNIT="$(systemctl list-units --type=service --state=running --no-legend 2>/dev/null \
        | awk '{print $1}' | grep -iE 'bot|shop|duck' | head -1 || true)"
[[ -n "$UNIT" ]] && say "если бот под systemd — после замены: systemctl restart $UNIT"

# ---------- 3. кладём новый код ----------
info "Копирую новый код"
OLD_RUN="$TARGET/run.py.old-$TS"
[[ -f "$TARGET/run.py" ]] && cp -p "$TARGET/run.py" "$OLD_RUN" && say "прежний run.py → $(basename "$OLD_RUN")"
rm -rf "$TARGET/duck_shop"
cp -a "$APP_SRC/duck_shop" "$TARGET/"
cp -a "$APP_SRC/run.py" "$TARGET/run.py"
cp -a "$APP_SRC/requirements.txt" "$TARGET/requirements.txt"
cp -a "$APP_SRC/.env.example" "$TARGET/.env.example"
say "код на месте: $TARGET/duck_shop, $TARGET/run.py"

# ---------- 4. зависимости ----------
info "Ставлю зависимости в $VENV"
"$VENV/bin/pip" install -q --upgrade pip
"$VENV/bin/pip" install -q -r "$TARGET/requirements.txt"
"$VENV/bin/python" -c "import duck_shop.bot, duck_shop.config" \
  || die "код не импортируется — смотрите вывод выше"
say "импорт работает"

# ---------- 5. .env ----------
info "Проверяю .env"
if [[ ! -f "$TARGET/.env" ]]; then
  cp "$TARGET/.env.example" "$TARGET/.env"
  chmod 600 "$TARGET/.env"
  say "создан $TARGET/.env из примера"
  die "заполните BOT_TOKEN, MANAGER_CHAT_ID, MANAGER_IDS, ADMIN_TG_ID и запустите: cd $TARGET && $VENV/bin/python run.py" 3
fi
chmod 600 "$TARGET/.env" 2>/dev/null || true
grep -qE '^BOT_TOKEN=.+' "$TARGET/.env" \
  || die "в $TARGET/.env пустой BOT_TOKEN — заполните и запустите снова" 3

grep -qE '^PAYMENT_DOMAINS=' "$TARGET/.env" || {
  echo 'PAYMENT_DOMAINS=qr.nspk.ru,sbp.nspk.ru,nspk.ru,platega.io,platega.com,payment.platega,roskassa.net,paritypay.net' >> "$TARGET/.env"
  say "добавил PAYMENT_DOMAINS (Platega/Roskassa/ParityPay)"
}
grep -qE '^DB_PATH=' "$TARGET/.env" || {
  echo 'DB_PATH=data/duck.db' >> "$TARGET/.env"
  say "добавил DB_PATH=data/duck.db (новая база, старая не тронута)"
}
install -d -o "$(stat -c %U "$TARGET")" -g "$(stat -c %G "$TARGET")" -m 750 "$TARGET/data" 2>/dev/null \
  || install -d -m 750 "$TARGET/data"

# ---------- 6. запуск ----------
if [[ "$RESTART" == "1" ]]; then
  info "Запускаю бота"
  cd "$TARGET"
  nohup "$VENV/bin/python" run.py </dev/null >> "$TARGET/bot.log" 2>&1 &
  echo $! > "$TARGET/bot.pid"
  cd - >/dev/null
  OK=0
  for _ in $(seq 1 20); do
    grep -q "Бот запущен" "$TARGET/bot.log" 2>/dev/null && OK=1 && break
    sleep 1
  done
  if [[ $OK -eq 1 ]]; then
    echo "✅ Бот запущен (pid $(cat "$TARGET/bot.pid" 2>/dev/null))"
  else
    echo "⚠️ не дождался строки «Бот запущен», последние строки:"
    tail -n 30 "$TARGET/bot.log" 2>/dev/null
    exit 6
  fi
else
  echo
  echo "Готово. Запуск:"
  echo "  cd $TARGET && $VENV/bin/python run.py"
  echo "  # или сразу: RESTART=1 sudo bash $0"
fi

echo
echo "Бэкап прежнего бота: $BACKUP"
echo "Важно: база прежнего бота не переносится автоматически — этот бот создаёт свою ($TARGET/data/duck.db)."
echo "Каталог/цены задаются через python -m duck_shop.seed и /admin."
