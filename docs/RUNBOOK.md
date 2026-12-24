# RUNBOOK — mlmvpn

**Статус:** создан в M0-02; дополняется по мере появления окружений и эксплуатации. Не заменяет baseline и решения.
**Дата:** 2026-12-24.

## 1. Локальное окружение

- Node: **24.24.0**, portable-копия в `C:\dev\node-v24.24.0-win-x64`; пользовательский `PATH` обновлён, новые сессии после перезапуска DSH подхватят её.
- Текущий процесс DSH может оставаться на Node 24.16 до перезапуска; для команд этого репозитория нужно явно добавить portable Node в `PATH`:
  ```powershell
  $env:PATH = "C:\dev\node-v24.24.0-win-x64;$env:PATH"
  node --version
  ```
- pnpm: 12.30.1. Проверка: `pnpm --version`. (M0-02 security review подтвердил GHSA-jg5c-8mvg-5wph для pnpm 12.5.1; обновлено в пределах 12.x, см. DEC-0007/DEC-0008.)
- Установка зависимостей: `pnpm install`; проверка: `pnpm verify` (typecheck, lint, build, tests).
- Версия Node закреплена в `.node-version`; CI использует Node 24.24.0.

## 2. Локальные сервисы

Docker Engine и Compose работают в WSL Ubuntu; Windows-клиента Docker нет.

```powershell
pnpm services:up     # PostgreSQL 18.7 + Valkey 9.2
pnpm services:ps     # статус и health
pnpm services:down   # остановить контейнеры
```

- Compose-файл: `docker-compose.yml`. PostgreSQL: `127.0.0.1:5433`, данные в named volume, монтирование `/var/lib/postgresql` (требование образа PostgreSQL 18+). Valkey: `127.0.0.1:6380`, AOF. Порты 5433/6380 выбраны, чтобы не конфликтовать с локальными сервисами других проектов на 5432/6379.
- Пароль `mlmvpn` в compose — только локальная разработка; не использовать в staging/production.
- После работы: `pnpm services:down`; если WSL был запущен этой сессией — `wsl --shutdown`. Не оставлять контейнеры и WSL работать без необходимости.

## 3. CI

- GitHub Actions workflow: `.github/workflows/ci.yml`; remote `origin` — `https://github.com/lapeter4321-cloud/mlmvpn.git`.
- На push в `main` и PR: Node 24.24.0, pnpm 12.30.1, `pnpm install --frozen-lockfile`, `pnpm verify`, `pnpm migration:check`, `pnpm audit --audit-level=high`, gitleaks.
- Сейчас CI включает реальные `typecheck`/`lint`/`build`/Jest-тесты/smoke, `migration:check` (реальный `drizzle-kit check`), отдельный `integration` job с Testcontainers PostgreSQL 18.7, audit и gitleaks. Stage C (API/worker Compose) ещё впереди. Branch protection пока требует только `verify`; после Stage C/merge нужно добавить `integration` в required checks.
- CI должен быть зелёным до перевода пакета в review. Ветка `main` защищена: обязательный PR, обязательный status check `verify`, force push и deletion запрещены, правила применяются и к администраторам. Репозиторий публичный по DEC-0009; прямые push в `main` запрещены.
- Текущий статус CI и последние run/commit фиксируются в `WORKBOARD.yaml` (evidence); RUNBOOK не дублирует меняющиеся run ID. Проверено, что workflow запускается на push и PR; PR-путь проверялся отдельным тестовым PR (закрыт). Workflow: `actions/checkout@v5` с `fetch-depth: 0`, `pnpm/action-setup@v5`, `actions/setup-node@v6`, `gitleaks/gitleaks-action@v3`; permissions `contents: read`, `pull-requests: read`. Gitleaks использует `.gitleaks.toml` с точечным allowlist для известных синтетических примеров в CYV reference и env-тесте.

## 4. Секреты

- Секретов в репозитории нет. `.env` и любые `.env.*` (кроме `.env.example`) игнорируются Git.
- Локально: скопировать `.env.example` в `.env`, сгенерировать случайный `AUTH_SECRET` (минимум 16 символов; для production — 32+), заполнить только тестовые ключи провайдеров.
- CI: секреты только через GitHub Actions Secrets; не печатать значения, не передавать в prompt, не коммитить `.env`.
- Staging/production: секреты в хранилище выбранной платформы (решение по хостингу — M0-07/M0-10); доступ только у владельца/дежурного; ротация и отзыв при утечке; никаких production-секретов в локальном `.env`.
- Реальные платёжные/провайдерские ключи не используются до M0-06/M0-10.

## 5. Backup / restore (план)

- Сейчас production-данных и production-окружения нет; план фиксируется до production-деплоя.
- Требования к production: ежедневный полный backup PostgreSQL + WAL/PITR, шифрование, отдельное хранилище, retention и restore drill; регулярная проверка восстановления, а не только наличие файла.
- Конкретный провайдер, retention, RPO/RTO и ответственный — решения M0-07/M0-10; без них production не запускается.
- Секреты backup-хранилища не в репозитории и не в обычном `.env` production-хоста.

## 6. Открытые пункты M0-02

- Stage C: Docker Compose API/worker и чистый start/stop; после merge добавить `integration` в required checks; readiness/DB-индикаторы и HOST-привязка — по мере Stage C.
- Обновить глобальный Node или закрепить portable-путь для всех будущих сессий DSH.
