# RUNBOOK — mlmvpn

**Статус:** создан в M0-02, обновлён в M0-03, M0-10, M1-02 и M1-05; дополняется по мере появления окружений и эксплуатации. Не заменяет baseline и решения.
**Дата:** 2026-12-24; обновлено 2026-12-27.

## 1. Локальное окружение

- Node: **24.24.0**, portable-копия в `C:\dev\node-v24.24.0-win-x64`; пользовательский `PATH` обновлён, новые сессии после перезапуска DSH подхватят её.
- Текущий процесс DSH может оставаться на Node 24.16 до перезапуска; для команд этого репозитория нужно явно добавить portable Node в `PATH`:
  ```powershell
  $env:PATH = "C:\dev\node-v24.24.0-win-x64;$env:PATH"
  node --version
  ```
- pnpm: 12.30.1. Проверка: `pnpm --version`. (M0-02 security review подтвердил GHSA-jg5c-8mvg-5wph для pnpm 12.5.1; обновлено в пределах 12.x, см. DEC-0007/DEC-0008.)
- Установка зависимостей: `pnpm install`; проверка: `pnpm verify` (typecheck, lint, build, Jest, HTTP/worker smoke).
- Board: `pnpm board:validate`; после изменения board — `pnpm status:generate` (обновляет `docs/STATUS.md`); `pnpm board:check` проверяет board и совпадение STATUS. CI job `verify` запускает `board:check`.
- Версия Node закреплена в `.node-version`; CI использует Node 24.24.0.

## 2. Локальные сервисы

Docker Engine и Compose работают в WSL Ubuntu; Windows-клиента Docker нет.

```powershell
pnpm services:up     # build + PostgreSQL 18.7, Valkey 9.2, migrate, api, worker
pnpm services:ps     # статус и health
pnpm services:down   # остановить контейнеры
```

- Compose-файл: `docker-compose.yml`. PostgreSQL: `127.0.0.1:5433`, данные в named volume, монтирование `/var/lib/postgresql` (требование образа PostgreSQL 18+). Valkey: `127.0.0.1:6380`, AOF. API: `127.0.0.1:3000`; healthcheck `GET /health`. Worker — отдельный Nest-контекст, пока без BullMQ (M0-05).
- Миграции применяет одноразовый сервис `migrate`; API/worker ждут его успешного завершения. Образ `mlmvpn-runtime:m0-03` собирается из `Dockerfile`; миграционный каталог — `drizzle/`.
- Локальный `HOST` по умолчанию `127.0.0.1` (без Windows Firewall-запроса); в Compose API задаёт `HOST=0.0.0.0`.
- `AUTH_SECRET` в Compose имеет локальный дефолт; для любых реальных окружений обязателен override через `.env`/секреты. Пароль `mlmvpn` — только локальная разработка.
- M1-02 добавил в компоуз auth и локальную файловую почту: `MAIL_TRANSPORT=file`, `.eml` пишутся в named volume `maildata` (`/app/mail`). `TELEGRAM_OIDC_*` в Compose — локальные placeholders; реальные Telegram/Resend остаются M0-06B. Для `pnpm start` вне Compose заполнить `TELEGRAM_OIDC_CLIENT_ID/SECRET` (даже placeholder) и `AUTH_SECRET`: auth-конфиг fail-closed без них.
- После работы: `pnpm services:down`; если WSL использовался только для mlmvpn и в нём нет чужих контейнеров — `wsl --shutdown`. Не трогать чужие контейнеры (например, `tcp-*`).

### 2.1. Локальный staging (M0-10, M1-02)

- Публичный VPS не арендуется (DEC-0025); staging работает локально на машине владельца. Это не публичный staging и не подходит для внешних callback'ов M0-06B (Telegram/Resend/CYV/Lava).
- Compose-файл: `docker/compose.staging.yml`; project name `mlmvpn-staging`. Наружу опубликован только `127.0.0.1:8443` (Caddy HTTPS); PostgreSQL, Valkey, API и worker портов на хосте не открывают. Caddy 2.11.9 завершает TLS с внутренним CA.
- Секреты: `bash scripts/staging/init-env.sh` создаёт owner-only файл `/root/.config/mlmvpn/staging.env` (mode `600`, вне репозитория, через `$HOME`; override — `MLMVPN_STAGING_ENV_FILE`). Он не коммитится и не попадает в образ; не копировать значения в `.env.example`, prompt или логи.
- Команды (из WSL, каталог `/mnt/c/mlmvpn`):
  ```bash
  bash scripts/staging/init-env.sh       # один раз; файл уже создан — откажет
  bash scripts/staging/deploy.sh [tag]   # build + up --wait + smoke
  bash scripts/staging/rollback.sh       # предыдущий image tag + smoke
  bash scripts/staging/smoke.sh          # HTTPS /health и /echo
  bash scripts/staging/down.sh [--volumes]
  ```
- URL: `https://localhost:8443`. Сертификат Caddy выдан внутренним CA; для `curl` использовать `tmp/staging/caddy-root.crt` (`--cacert`), для браузера — импортировать этот root в доверенные (CurrentUser) или принять предупреждение. Для Windows `curl.exe` нужен `--ssl-no-revoke`; `https://127.0.0.1:8443` не совпадает с сертификатом `localhost`.
- M1-02 auth/mail: magic link/код и сессии работают через официальный Nest auth; CSRF включён, trusted origin — `https://localhost:8443`; `/health` и `/echo` публичные. Telegram OIDC в локальном staging использует placeholder-креды и не проверяет живого провайдера.
- Локальная почта: `MAIL_TRANSPORT=file`, письма пишутся в owner-local volume `maildata` (`/app/mail`) как `.eml`; Resend не вызывается, live Resend/домен — M0-06B. Сырые magic-link токены лежат в `.eml` (mode 0644 внутри Docker volume), не в outbox и не в логах; не пересылать эти файлы и не вставлять токены в чат/issue.
  ```bash
  export MLMVPN_STAGING_ENV_FILE="$HOME/.config/mlmvpn/staging.env"
  docker compose -f docker/compose.staging.yml --env-file "$MLMVPN_STAGING_ENV_FILE" exec -T api sh -c 'ls -t /app/mail | head'
  docker compose -f docker/compose.staging.yml --env-file "$MLMVPN_STAGING_ENV_FILE" exec -T api sh -c 'cat "/app/mail/<file>"'
  ```
- `deploy.sh` smoke проверяет только `/health` и `/echo`; auth magic link/CSRF/rate limit проверяются Jest auth e2e (InMemoryMailTransport, Valkey) и ручной staging-проверкой. Живой Resend должен быть проверен в M0-06B до production.
- M1-05 auth rate limiting (DEC-0029): `AUTH_RATE_LIMIT_LIMIT` (по умолчанию 60), `AUTH_RATE_LIMIT_TTL_MS`/`AUTH_RATE_LIMIT_BLOCK_MS` (60000) и `AUTH_RATE_LIMIT_KEY_PREFIX` (`mlmvpn:auth`); лимит применяется на auth-маршрут per client IP. `TRUST_PROXY=1` соответствует текущей топологии: наружу опубликован только Caddy, API напрямую недоступен. `429` содержит `Retry-After`; при недоступности Valkey включается per-instance memory fallback (менее строгий, не shared). Не выставлять `TRUST_PROXY` больше 1 без согласования топологии; не публиковать API напрямую в обход Caddy.
- Deploy/rollback state: `tmp/staging/current-image`, `tmp/staging/previous-image`; rollback переключает image tag и не откатывает схему БД. Повторный deploy того же tag может перезаписать previous тем же образом; это ограничение скелета до появления истории деплоев.
- `deploy.sh` собирает образ из рабочего дерева и по умолчанию тегирует его коротким git SHA; незакоммиченные изменения не блокируются. Для воспроизводимого staging использовать чистый commit и явный tag.
- После работы: `down.sh`; named volumes (`mlmvpn-staging_pgdata`, `mlmvpn-staging_valkeydata`, `mlmvpn-staging_maildata`, `caddydata`) сохраняются, `down.sh --volumes` удаляет их (включая `.eml`). Production не затрагивается.

## 3. CI

- GitHub Actions workflow: `.github/workflows/ci.yml`; remote `origin` — `https://github.com/lapeter4321-cloud/mlmvpn.git`.
- На push в `main` и PR: Node 24.24.0, pnpm 12.30.1, `pnpm install --frozen-lockfile`, `pnpm verify`, `pnpm board:check`, `pnpm migration:check`, `pnpm audit --audit-level=high`, gitleaks.
- Сейчас CI включает `verify` (typecheck/lint/build/Jest/smoke, `migration:check` — реальный `drizzle-kit check`, audit, gitleaks), `integration` (Testcontainers PostgreSQL 18.7) и `compose` (build/up/health/migrate/worker SIGTERM/down). Branch protection требует `verify`, `integration` и `compose`.
- CI должен быть зелёным до перевода пакета в review. Ветка `main` защищена: обязательный PR, обязательные status checks `verify`, `integration`, `compose`; force push и deletion запрещены, правила применяются и к администраторам. Репозиторий публичный по DEC-0009; прямые push в `main` запрещены.
- Текущий статус CI и последние run/commit фиксируются в `WORKBOARD.yaml` (evidence); RUNBOOK не дублирует меняющиеся run ID. Проверено, что workflow запускается на push и PR; PR-путь проверялся отдельным тестовым PR (закрыт). Workflow: `actions/checkout@v5` с `fetch-depth: 0`, `pnpm/action-setup@v5`, `actions/setup-node@v6`, `gitleaks/gitleaks-action@v3`; permissions `contents: read`, `pull-requests: read`. Gitleaks использует `.gitleaks.toml` с точечным allowlist для известных синтетических примеров в CYV reference и env-тесте.

## 4. Секреты

- Секретов в репозитории нет. `.env` и любые `.env.*` (кроме `.env.example`) игнорируются Git.
- Локально: скопировать `.env.example` в `.env`, сгенерировать случайный `AUTH_SECRET` (минимум 16 символов; для production — 32+), заполнить только тестовые ключи провайдеров.
- CI: секреты только через GitHub Actions Secrets; не печатать значения, не передавать в prompt, не коммитить `.env`.
- Локальный staging M0-10: owner-only файл `/root/.config/mlmvpn/staging.env` вне репозитория (DEC-0025), создаётся `scripts/staging/init-env.sh`; не коммитить, не передавать в чат/логи. Это локальное хранилище staging-секретов, не production secret manager.
- Публичный staging/production: секреты в хранилище выбранной платформы; провайдер и secret manager ещё не выбраны (DEC-0025, M0-06B/M6); доступ только у владельца/дежурного; ротация и отзыв при утечке; никаких production-секретов в локальном `.env`.
- Реальные платёжные/провайдерские ключи не используются до M0-06/M0-10.

## 5. Backup / restore (план)

- Сейчас production-данных и production-окружения нет; план фиксируется до production-деплоя.
- Требования к production: ежедневный полный backup PostgreSQL + WAL/PITR, шифрование, отдельное хранилище, retention и restore drill; регулярная проверка восстановления, а не только наличие файла.
- Конкретный внешний провайдер, retention, RPO/RTO и ответственный остаются открытыми: M0-10 закрыл только локальный staging (DEC-0025); без публичного staging и этих решений production не запускается.
- Секреты backup-хранилища не в репозитории и не в обычном `.env` production-хоста.

## 6. Открытые пункты M0-03

- DB readiness/health-индикаторы и production-подобные проверки — в следующих пакетах; сейчас `/health` — liveness.
- Заменить worker keep-alive на реальные BullMQ consumers в M0-05.
- Обновить глобальный Node или закрепить portable-путь для всех будущих сессий DSH.
