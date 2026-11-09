# Деплой SportSignal на VPS

Приложение — один процесс Node.js без npm-зависимостей и без сборки. Ниже два рабочих варианта:
**Docker** (быстрее всего) и **systemd + nginx** (без Docker). Оба слушают `:80` снаружи и
`127.0.0.1:3000` внутри.

> ⚠️ **Из песочницы Arena SSH недоступен**: проверил `139.28.240.127:22` — TCP-порт отвечает, но
> SSH-обмен ключами сбрасывается (`Connection reset by peer`), и то же самое происходит с `github.com:22`.
> Поэтому **ключи и пароли мне присылать бессмысленно — я всё равно не смогу подключиться**, а секреты
> в чат отправлять нельзя. Ниже — команды, которые нужно выполнить в своём терминале; они не требуют
> передавать мне доступы.

---

## 0. TL;DR — одна команда

В своём терминале, из корня репозитория `pymax` (нужен `ssh`/`scp` на вашей машине):

```bash
HOST=139.28.240.127 bash apps/sportsignal/deploy/install-remote.sh
# или с Docker:
HOST=139.28.240.127 bash apps/sportsignal/deploy/install-remote.sh --docker
```

Скрипт соберёт архив, зальёт его в `/opt/sportsignal`, создаст `.env` с `PUBLIC_URL=http://139.28.240.127`
и `PREDICTIONS_SOURCE=live`, поставит systemd+nginx (или Docker), проверит `/api/health` и покажет URL.
Пароль/keychain спрашивает сам `ssh`, в аргументах секреты не нужны. Для нестандартного ключа/порта:

```bash
HOST=139.28.240.127 USER=ubuntu PORT=2222 KEY=~/.ssh/id_ed25519   bash apps/sportsignal/deploy/install-remote.sh
```

Если репозитория под рукой нет — скачайте `apps/sportsignal/deploy/sportsignal-upload.tar.gz` из
workspace и загрузите вручную по шагам ниже.

---

## 0.1 Оглавление

- [Что понадобится](#что-понадобится) · [Загрузить код](#1-загрузить-код) · [.env](#2-настроить-env)
- [Docker](#3-вариант-a--docker-рекомендуется) · [systemd+nginx](#4-вариант-b--systemd--nginx-без-docker)
- [Проверка](#5-проверка-после-деплоя) · [Telegram и платежи](#6-telegram-и-платежи)
- [HTTPS](#7-https-когда-будет-домен) · [Обслуживание](#8-обслуживание) · [Проблемы](#9-частые-проблемы)
- [Автодеплой](#10-автодеплой-из-github-actions-опционально)

---

## Что понадобится

- Ubuntu 22.04 / 24.04, root или sudo.
- Открытые порты: `22` (SSH), `80` (HTTP). Позже `443` для HTTPS.
- Домен — **не обязателен** для работы приложения и бота (бот работает через long polling).
  Но для вебхуков платёжных систем и Telegram-webhook нужен HTTPS-домен (см. §6).

Проверка доступа к серверу:

```bash
ssh root@139.28.240.127 'uname -a; free -h; df -h /'
```

---

## 1. Загрузить код

С локальной машины (из корня репозитория `pymax`):

```bash
# вариант «архив» — без git на сервере
scp apps/sportsignal/deploy/sportsignal-upload.tar.gz root@139.28.240.127:/tmp/
ssh root@139.28.240.127 'tar xzf /tmp/sportsignal-upload.tar.gz -C /opt'   # → /opt/sportsignal

# вариант «rsync» — удобно для обновлений
rsync -az --delete --exclude data --exclude .env --exclude 'deploy/*.tar.gz' \
  apps/sportsignal/ root@139.28.240.127:/opt/sportsignal/
```

Проверка, что файлы на месте:

```bash
ssh root@139.28.240.127 'ls /opt/sportsignal; ls /opt/sportsignal/core | head'
```

---

## 2. Настроить `.env`

```bash
ssh root@139.28.240.127
cd /opt/sportsignal
cp .env.example .env
nano .env
```

Минимум для запуска на этом IP:

```env
PORT=3000
PUBLIC_URL=http://139.28.240.127

# Реальные матчи из открытых API (нужен исходящий интернет с сервера)
PREDICTIONS_SOURCE=live
PANDASCORE_TOKEN=            # опционально: CS2 / Dota 2 / LoL / VALORANT

# Telegram (без токена приложение работает в демо-режиме)
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=SportSignalBot
TELEGRAM_CHANNEL_ID=         # публичный канал с исходами
TELEGRAM_CHAT_ID=            # закрытый чат (бот — админ с правом приглашать)

# Платежи (без ключей работает демо-касса)
CRYPTOBOT_TOKEN=
XROCKET_TOKEN=
PLATEGA_MERCHANT_ID=
PLATEGA_SECRET=
```

`PUBLIC_URL` используется в реферальных ссылках и в `return`-ссылках платёжных систем — укажите IP
(или домен, когда появится HTTPS).

---

## 3. Вариант A — Docker (рекомендуется)

```bash
ssh root@139.28.240.127
command -v docker || curl -fsSL https://get.docker.com | sh
cd /opt/sportsignal
docker compose -f deploy/docker-compose.prod.yml up -d --build
docker compose -f deploy/docker-compose.prod.yml ps
curl -s http://127.0.0.1/api/health
```

Что делает compose-файл: собирает образ из `Dockerfile`, публикует `80 → 3000`, монтирует
`/opt/sportsignal/data` (JSON-база переживает перезапуск и пересборку), берёт переменные из `.env`,
по умолчанию включает `PREDICTIONS_SOURCE=live`.

Логи:

```bash
docker compose -f deploy/docker-compose.prod.yml logs -f --tail=100
```

Обновление после изменения кода:

```bash
rsync -az --delete --exclude data --exclude .env apps/sportsignal/ root@139.28.240.127:/opt/sportsignal/
ssh root@139.28.240.127 'cd /opt/sportsignal && docker compose -f deploy/docker-compose.prod.yml up -d --build'
```

---

## 4. Вариант B — systemd + nginx (без Docker)

Скрипт идемпотентный: ставит Node.js 22 (если нужно), nginx, создаёт системного пользователя
`sportsignal`, поднимает сервис, подключает конфиг nginx, открывает 80/443 и проверяет здоровье.

```bash
ssh root@139.28.240.127 'cd /opt/sportsignal && bash deploy/deploy.sh'
```

Руками то же самое:

```bash
# сервис
install -m 644 /opt/sportsignal/deploy/sportsignal.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now sportsignal

# nginx
install -m 644 /opt/sportsignal/deploy/nginx.conf /etc/nginx/sites-available/sportsignal
ln -sf /etc/nginx/sites-available/sportsignal /etc/nginx/sites-enabled/sportsignal
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
```

Обновление:

```bash
rsync -az --delete --exclude data --exclude .env apps/sportsignal/ root@139.28.240.127:/opt/sportsignal/
ssh root@139.28.240.127 'systemctl restart sportsignal && sleep 1 && curl -s http://127.0.0.1:3000/api/health'
```

Логи и статус:

```bash
ssh root@139.28.240.127 'journalctl -u sportsignal -n 100 --no-pager; systemctl status sportsignal'
```

---

## 5. Проверка после деплоя

```bash
curl -i http://139.28.240.127/api/health          # {"ok":true,...}
curl -s http://139.28.240.127/api/bootstrap | head -c 300
curl -s -o /dev/null -w '%{http_code}\n' http://139.28.240.127/js/icons.js
```

Откройте `http://139.28.240.127/`:

1. Лендинг → «Войти в демо-режиме» → онбординг → лента.
2. «Демо-админ» → `/admin` → вкладка **Публикации**:
   - статус источников (`ESPN`, `PandaScore`) и кнопка **«Обновить»** — при `PREDICTIONS_SOURCE=live`
     и рабочем исходящем интернете появятся реальные матчи;
   - журнал публикаций (в демо-режиме помечается «Демо»).
3. Раздел **Чат** → оплата демо-кассой → одноразовая ссылка.
4. Карточка прогноза «+» на 2–5 событиях → **собрать экспресс**.

`/api/health` отдаёт `events` — на живой линии число будет меняться после синхронизации (каждые 30 минут).

---

## 6. Telegram и платежи

**Бот.** Достаточно `TELEGRAM_BOT_TOKEN` — используется long polling, домен и HTTPS не нужны.
Вход в приложение, `/chat` (выдать ссылку), уведомления о результатах работают сразу.

**Канал и закрытый чат.** Бот — администратор канала и чата, в чате включено право
**«Приглашать пользователей»**. ID можно вписать в `.env` (`TELEGRAM_CHANNEL_ID`, `TELEGRAM_CHAT_ID`)
или в админке → **Публикации**, там же кнопки «Тест канала» / «Тест чата».

**Вебхуки платёжных систем.** CryptoBot, xRocket и Platega присылают вебхук на публичный HTTPS-адрес,
т.е. на голом HTTP-IP автоматическое подтверждение оплаты не сработает. Варианты:

- поставить домен и TLS (§7) и прописать вебхуки на `https://<домен>/api/webhooks/...`;
- либо подтверждать оплату вручную: `/admin` → **Платежи** → «Подтвердить» (деньги при этом
  приходят на ваш мерчант-аккаунт, приложение только фиксирует факт оплаты).

**Telegram-webhook (опционально).** Вместо polling можно указать
`https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<домен>/api/telegram/webhook/<TELEGRAM_WEBHOOK_SECRET>`.
Не включайте webhook и polling одновременно — Telegram вернёт конфликт `409`.

---

## 7. HTTPS (когда будет домен)

```bash
apt-get install -y certbot python3-certbot-nginx
certbot --nginx -d example.com --redirect -m you@example.com --agree-tos
```

Затем в `.env`: `PUBLIC_URL=https://example.com`, перезапуск
(`systemctl restart sportsignal` или `docker compose ... up -d`), и можно включать вебхуки.
Кука сессии сейчас без флага `Secure` — она работает и по HTTPS; после переезда на домен флаг можно
добавить в `core/auth.js` (`cookieSetHeader`).

---

## 8. Обслуживание

```bash
# бэкап базы (JSON) — раз в сутки
ssh root@139.28.240.127 'mkdir -p /var/backups/sportsignal && cp /opt/sportsignal/data/db.json /var/backups/sportsignal/db-$(date +%F).json'

# сбросить базу (пересоздастся с новой линией)
ssh root@139.28.240.127 'rm -f /opt/sportsignal/data/db.json && systemctl restart sportsignal'

# порты
ss -ltnp | grep -E ':(80|3000)\b'
```

---

## 9. Частые проблемы

| Симптом | Причина / решение |
|---|---|
| `502 Bad Gateway` | сервис не поднялся: `journalctl -u sportsignal -n 80`, `node --check /opt/sportsignal/server.js` |
| Порт 80 занят | остановите apache/другой nginx-сайт: `rm /etc/nginx/sites-enabled/default` |
| Сайт открывается, но API 401 | блокируются куки → приложение уже использует токен в `localStorage` как fallback; проверьте, что запросы идут на тот же origin |
| В ленте демо-фикстуры | `PREDICTIONS_SOURCE=demo` или сервер не может достучаться до API: `/admin` → Публикации → «Обновить» покажет ошибку |
| `409 Conflict` в логах бота | включены и webhook, и polling — оставьте что-то одно |
| Ссылка в чат «демо» | нет `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` или бот не админ чата с правом приглашать |

---

## 10. Автодеплой из GitHub Actions (опционально)

В репозитории лежит `.github/workflows/deploy.yml`: по пушу в `main` (или вручную через
**Actions → Deploy SportSignal → Run workflow**) код уезжает на сервер по `rsync` и переустанавливается.

Нужны секреты репозитория:

| Секрет | Значение |
|---|---|
| `DEPLOY_HOST` | `139.28.240.127` |
| `DEPLOY_USER` | `root` (или пользователь с sudo без пароля на `bash deploy/deploy.sh`) |
| `DEPLOY_SSH_KEY` | приватный ключ, публичная часть — в `~/.ssh/authorized_keys` на сервере |
| `DEPLOY_PORT` | `22` (опционально) |

Workflow рассчитан на вариант B (systemd + nginx). Для Docker замените шаг «Install / restart» на
`ssh … 'cd /opt/sportsignal && docker compose -f deploy/docker-compose.prod.yml up -d --build'`.

Если деплой идёт не от root, добавьте на сервере право:
`echo 'deploy ALL=(root) NOPASSWD: /bin/bash /opt/sportsignal/deploy/deploy.sh' > /etc/sudoers.d/sportsignal`.
