# Деплой Duck Shop на VPS

Бот работает через **long polling**: входящие порты не нужны, достаточно исходящего доступа к `api.telegram.org`.
Установка — одна команда с вашей машины, повторный запуск = обновление.

## TL;DR

```bash
# из корня репозитория pymax
HOST=139.28.240.127 bash apps/duck-shop/deploy/install-remote.sh
```

Скрипт сам: проверит SSH → соберёт архив → загрузит → поставит Python-зависимости в `/opt/duck-shop/.venv`
→ создаст systemd-сервис `duck-shop` → перезапустит → проверит, что в логе появилось «Бот запущен».

Если `.env` лежит рядом с приложением (`apps/duck-shop/.env`), он будет загружен на сервер. Если нет —
на сервере создастся `.env` из примера, и скрипт остановится с подсказкой, что заполнить.

Бот уже работает? Тогда нужен не этот раздел, а «Обновить уже работающий бот» ниже.
Если ставите **на самом сервере** (SSH не нужен) — см. раздел про установку без SSH.

## Обновить уже работающий бот (без переустановки)

Это обычный сценарий: бот где-то запущен, нужно обновить код, сохранив `.env` и базу.

```bash
# свежий код
git clone -b arena/0d7808be-pymax https://github.com/Doker420/pymax /tmp/pymax
# или, если чекаут уже есть: cd /путь/к/pymax && git pull

# 1) посмотреть, что найдено (ничего не меняет)
sudo bash /tmp/pymax/apps/duck-shop/deploy/update-local.sh --dry-run

# 2) обновить
sudo bash /tmp/pymax/apps/duck-shop/deploy/update-local.sh
```

Если скрипт пишет «Установку Duck Shop автоматически найти не удалось», он печатает разведку:
python-процессы, контейнеры docker, юниты systemd, файлы `bot.py`/`main.py` с aiogram/telebot и базы sqlite.
Если среди них нет вашего проекта — значит запущен **другой** бот (не `duck_shop`), обновлять его этим
скриптом нельзя: нужен путь к каталогу (`APP_DIR=…`) либо переезд на эту сборку.

Dry-run печатает:

```
Найдено:
  каталог:   /root/duck-shop
  запуск:    systemd (duck-shop.service) [pid 1234]
  python:    /root/duck-shop/.venv/bin/python
  .env:      600 root:root
  база:      /root/duck-shop/data/duck.db — 1 240 КБ, пользователей 37, заявок 210
  новая версия: /tmp/pymax/apps/duck-shop
```

Что делает обновление:

1. находит запущенный процесс `duck_shop.bot` и его каталог (или `APP_DIR=…` явно);
2. определяет способ запуска: **systemd** (по cgroup + `ExecStart`), **docker** (по `docker ps`) или **nohup**;
3. делает бэкап кода и базы: `$APP_DIR/backups/pre-update-code-*.tar.gz`, `pre-update-db-*.db`;
4. накладывает новый код в тот же каталог, **не трогая** `.env`, `data/` и `backups/`;
5. обновляет зависимости в существующем venv (или в системном python);
6. перезапускает тем же способом и ждёт в журнале «Бот запущен»;
7. если не поднялся — печатает лог и готовые команды отката:

```bash
tar xzf /путь/backups/pre-update-code-*.tar.gz -C /путь/к/приложению
cp -f /путь/backups/pre-update-db-*.db /путь/к/приложению/data/duck.db
systemctl restart duck-shop
```

База обновляется сама: при старте выполняются `CREATE TABLE IF NOT EXISTS` и `ALTER TABLE … ADD COLUMN`,
поэтому старые базы (без `verified_at`, `client_message_id`, `countdown_edited_at`) подхватываются без ручных миграций.

Если бот запущен через `nohup`/`screen`, перезапуск делается командой
`cd $APP_DIR && .venv/bin/python -m duck_shop.bot`, лог — `$APP_DIR/bot.log`, pid — `$APP_DIR/bot.pid`.

## Заменить простой бот (`/home/bot/run.py`) на этот код

Если бот запускается файлом — `venv/bin/python run.py` — этот скрипт заменит его на `duck_shop`,
сохранив `.env` и сделав бэкап:

```bash
git clone -b arena/0d7808be-pymax https://github.com/Doker420/pymax /tmp/pymax
sudo RESTART=1 bash /tmp/pymax/apps/duck-shop/deploy/takeover.sh
```

Переменные: `TARGET=/home/bot` (каталог бота), `RESTART=1` (сразу запустить), `APP_SRC=…` (источник кода).

Что делает скрипт:

1. бэкап `run.py`, `.env`, `*.db` → `/home/bot/backups/pre-takeover-*.tar.gz` (права 600);
2. останавливает текущий процесс, идущий из этого каталога;
3. кладёт рядом `duck_shop/`, новый `run.py` (прежний — `run.py.old-*`), `requirements.txt`, `.env.example`;
4. ставит зависимости в существующий `venv` (`/home/bot/venv`);
5. дописывает в `.env` недостающие `PAYMENT_DOMAINS` и `DB_PATH` (остальные строки не трогает);
6. запускает бота и ждёт в логе «Бот запущен».

> ⚠️ Это замена кода, **не миграция данных**. Прежняя база остаётся на диске (и в бэкапе), но бот создаёт
> свою `data/duck.db`: пользователи, балансы, заказы и ключи из старой базы туда не попадают. Перенос
> делается отдельным скриптом по дампу (`sqlite3 old.db .schema` + выгрузка таблиц).

Откат:

```bash
cd /home/bot
tar xzf backups/pre-takeover-*.tar.gz        # вернуть run.py, .env, старую базу
mv run.py.old-* run.py
kill "$(cat bot.pid)" 2>/dev/null
venv/bin/python run.py                        # запустить прежний бот
```

## Установка на самом сервере (без SSH)

```bash
# код уже лежит на сервере
cd /путь/к/pymax/apps/duck-shop
sudo bash deploy/install-local.sh

# или клонировать с GitHub
git clone -b arena/0d7808be-pymax https://github.com/Doker420/pymax /tmp/pymax
sudo bash /tmp/pymax/apps/duck-shop/deploy/install-local.sh
```

Скрипт сам: проверит Python, создаст `duckshop`, распакует код в `/opt/duck-shop`, **найдёт существующий
`.env`** (ищет в `/root`, `/opt`, `/srv`, `/home`; или укажите `ENV_SRC=/путь/.env`), поставит venv,
погасит старые копии бота (иначе Telegram вернёт `Conflict`) и запустит systemd-сервис.

### Параметры

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `HOST` | — (обязательно) | IP/домен сервера |
| `SSH_USER` | `root` | пользователь SSH |
| `PORT` | `22` | порт SSH |
| `KEY` | ключ из ssh-agent | путь к приватному ключу |
| `APP_DIR` | `/opt/duck-shop` | каталог установки |
| `SERVICE` | `duck-shop` | имя systemd-сервиса |
| `ENV_SRC` | поиск автоматически | готовый `.env`, который надо взять |
| `STOP_OLD` | `1` | гасить старые копии бота и чужие юниты `duck*` |

```bash
HOST=139.28.240.127 SSH_USER=ubuntu PORT=2222 KEY=~/.ssh/id_ed25519 \
  bash apps/duck-shop/deploy/install-remote.sh
```

Пароль/ключ скрипт не запрашивает — аутентификацию делает ваш `ssh`.

## Что делает установщик

1. Проверяет SSH-доступ (падает с понятной ошибкой, если ключ не подходит).
2. Собирает `tar.gz` кода (без `.env`, `data/`, кэшей) и заливает в `/tmp` сервера.
3. Проверяет Python ≥ 3.10 и `venv`, при необходимости ставит `python3-venv` (Debian/Ubuntu).
4. Создаёт системного пользователя `duckshop` (без логина), распаковывает код в `APP_DIR`.
5. `.env`: загружает ваш или создаёт из `.env.example`, ставит права `600 root:root`.
6. Создаёт venv, ставит `requirements.txt`, готовит `data/` под `duckshop`.
7. Ставит и перезапускает systemd-сервис, ждёт строку «Бот запущен» в журнале.

Повторный запуск обновляет код и зависимости, **не трогая** `data/` (база) и существующий `.env`.

## После установки

```bash
ssh root@139.28.240.127 'cd /opt/duck-shop && .venv/bin/python -m duck_shop.tools.doctor --env-file .env'
ssh root@139.28.240.127 'systemctl status duck-shop --no-pager -n 20'
ssh root@139.28.240.127 'journalctl -u duck-shop -f'
```

Проверка без SSH — прямо в Telegram (админ в личке боту): `/diag` — конфигурация, домены, база;
`/check <url>` — примет ли бот платёжную ссылку.

`doctor` покажет замаскированный токен, чат менеджеров, `TEST_MODE`, лимиты и список платёжных доменов
(предупредит, если забыли `platega.com`).

Минимальный `.env`:

```env
BOT_TOKEN=...
MANAGER_CHAT_ID=-100...
MANAGER_IDS=111111
ADMIN_TG_ID=111111
PAYMENT_DOMAINS=qr.nspk.ru,sbp.nspk.ru,nspk.ru,platega.io,platega.com,payment.platega,roskassa.net,paritypay.net
TEST_MODE=0
```

После правки `.env`: `systemctl restart duck-shop`.

## Обновление

```bash
HOST=139.28.240.127 bash apps/duck-shop/deploy/install-remote.sh
```

Если код уже на GitHub и нужен автодеплой по пушу — см. `.github/workflows/deploy.yml` в корне репозитория
(секреты `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PORT`).

## Ручная установка (если скрипт недоступен)

```bash
# локально
cd apps/duck-shop
tar czf /tmp/duck.tar.gz --exclude='.env' --exclude='data' --exclude='__pycache__' \
    duck_shop deploy requirements.txt .env.example README.md
scp /tmp/duck.tar.gz root@139.28.240.127:/tmp/

# на сервере
ssh root@139.28.240.127
mkdir -p /opt/duck-shop && tar xzf /tmp/duck.tar.gz -C /opt/duck-shop
cd /opt/duck-shop
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env && chmod 600 .env && nano .env      # заполнить
useradd --system --home-dir /opt/duck-shop --shell /usr/sbin/nologin duckshop
mkdir -p data && chown -R duckshop:duckshop data duck_shop
cp deploy/duck-shop.service /etc/systemd/system/duck-shop.service
systemctl daemon-reload && systemctl enable --now duck-shop
journalctl -u duck-shop -n 30
```

## Диагностика

| Симптом | Причина / решение |
|---|---|
| `SSH не отвечает` | неверный IP/порт, ключ не в `ssh-agent` (`ssh-add -l`), или сервер закрыл 22 — пробуйте `PORT=2222` |
| `нужен Python 3.10+` | Ubuntu 20.04/Debian 11 — поставьте `python3.11` или обновите ОС |
| Сервис не стартовал | `journalctl -u duck-shop -n 50`: обычно пустой `BOT_TOKEN` или нет прав на `data/` |
| `Unauthorized` в логе | токен неверный/отозван в BotFather |
| `Conflict: terminated by other getUpdates` | где-то ещё запущен тот же бот или стоит webhook: `curl "https://api.telegram.org/bot<TOKEN>/deleteWebhook?drop_pending_updates=false"` |
| Бот молчит у клиентов | `TEST_MODE=1` — видят только админы; поставьте `0` и перезапустите |
| Не принимает ссылку Platega | в `.env` остался старый `NSPK_DOMAINS` — замените на `PAYMENT_DOMAINS` с `platega.com` |
| Кнопка «Взять» не работает | бот должен быть админом группы; `MANAGER_IDS` — реальные id менеджеров |

## Бэкап и восстановление

```bash
# архив в Telegram (нужен BOT_TOKEN)
BOT_TOKEN=... python -m duck_shop.tools.send_backup --to 1451234410

# в боте
/backup        # админская команда, шлёт архив в BACKUP_TG_ID

# база
sqlite3 /opt/duck-shop/data/duck.db ".backup /root/duck-$(date +%F).db"
```

Восстановление: остановить сервис → заменить `data/duck.db` → `systemctl start duck-shop`.

## Безопасность

- сервис работает от `duckshop`, не от root; `.env` — `600 root:root`;
- входящие порты не нужны (long polling), фаервол можно оставить закрытым;
- доступ к `/admin`, `/approve`, `/resetlimit` — только `ADMIN_TG_ID`;
- при переходе на webhook понадобится домен и HTTPS (`certbot`), сейчас это не требуется.
