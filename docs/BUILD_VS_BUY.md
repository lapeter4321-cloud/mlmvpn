# Build vs Buy — карта компонентов mlmvpn

**Статус:** утверждено владельцем 2026-12-24 в составе M0-00; решения, помеченные «spike», требуют проверки в M0-03/M0-04/M0-05.
**Дата:** 2026-12-24.
**Термин «buy»:** здесь означает «взять готовое», а не обязательно «купить». Большинство компонентов — бесплатные open-source библиотеки (MIT/Apache/BSD); платными могут быть сервисы, инфраструктура и внешняя экспертиза. Стоимость и что именно платно — в [M0_APPROVAL_BRIEF.md](<C:/mlmvpn/docs/M0_APPROVAL_BRIEF.md>). Покупки не входят в M0-00 и требуют отдельного решения владельца.
**Версии:** таблицы ниже — проверенный снимок на 2026-12-24; точные версии после утверждения фиксируются в DEC-0002 и lockfile. Если версия в таблице и DEC расходится, действует DEC.
**Связанные документы:** [INDEX.md](<C:/mlmvpn/docs/INDEX.md>), [DECISIONS.md](<C:/mlmvpn/docs/DECISIONS.md>), [DEVELOPMENT_SYSTEM.md](<C:/mlmvpn/docs/DEVELOPMENT_SYSTEM.md>), [WORKBOARD.yaml](<C:/mlmvpn/docs/WORKBOARD.yaml>).

## 1. Политика

1. **Готовое — по умолчанию для всего, что не является нашим доменным преимуществом.** Мы не пишем свою очередь, БД, ORM, криптографию, email-транспорт, OIDC-проверку, outbox-релей, мониторинг, CI или платёжную страницу.
2. **Сами пишем только домен и тонкие адаптеры:** реферальный лес, квалификацию, entitlement, ledger/периоды/подписки, CYV/Lava-адаптеры, trial, support tickets, уведомления, аудит, API-контракт.
3. **Официальные пакеты NestJS — предпочтительный кандидат** для generic-задач (auth, outbox, mail), потому что они уже находятся в экосистеме фреймворка и уменьшают объём самописного критического кода. Но они новые (ноябрь 2026), поэтому:
   - используются только после профильного spike (M0-03/M0-04/M0-05);
   - версии фиксируются точно;
   - для критических путей остаётся документированный fallback, и fallback проверяется тем же набором сценариев, а не принимается на веру;
   - новая зависимость не появляется без записи в этом файле и в DECISIONS.
4. **Не использовать 0.x-пакеты на критическом пути** (auth, деньги, очередь, миграции), если есть стабильная альтернатива. Это сигнал риска, а не догма: Drizzle 0.45/Drizzle Kit 0.31 и транзитивные 0.x-зависимости официальных Nest-пакетов допускаются как документированное исключение (DEC-0002); транзитивный граф проверяется security-сканом.
5. **Один источник истины:** бизнес-состояние — PostgreSQL; очередь/кэш — Valkey; outbox — `@nestjs/outbox`; никаких параллельных «вторых» систем для того же факта.
6. **Критические пакеты** (auth, деньги, миграции, реферальный лес, внешние команды) ревьюятся так же, как некритические: один независимый clean-context ревьюер, те же проверки diff/acceptance. Критичность увеличивает объём тестов/проверок, но не создаёт второй слой review; второй provider/внешний аудит не является обязательным гейтом (DEC-0006).

## 2. Ключевые решения (сводка)

| Область | Решение | Компонент | Статус |
|---|---|---|---|
| Runtime/язык | брать | Node.js 24.24 LTS, TypeScript 6.0.3, pnpm 12.30.1 | accepted (DEC-0002; pnpm patched by DEC-0007) |
| Framework | брать | NestJS 12.7.x, ESM | accepted (DEC-0002) |
| БД | брать | PostgreSQL 18.7 | accepted (DEC-0002) |
| ORM | брать | Drizzle ORM 0.45.4 + Drizzle Kit 0.31.11 | accepted (DEC-0002) |
| Очередь | брать | BullMQ 6.9.1 + Valkey 9.2.x (Redis backend) | accepted (DEC-0002); не PG backend |
| Auth | брать | `@nestjs/authentication` 1.1.0 + `@nestjs/authorization` 1.0.0 | accepted (M0-04, DEC-0023) |
| Outbox/inbox | брать | `@nestjs/outbox` 1.0.1 | accepted (M0-05, DEC-0024) |
| Email | брать | `@nestjs/mail` 1.0.1 + ResendTransport | accepted (M0-05, DEC-0024); live domain M0-06B |
| Telegram bot | брать | grammy 1.48.0 | кандидат, spike |
| Даты/периоды | брать | Luxon 3.7.2 | кандидат, spike |
| Rate limit | брать | `rate-limiter-flexible` 11.9.0 + Valkey + тонкий Nest guard | accepted (M1-05, DEC-0029); `@nestjs/throttler` 6.8.0 несовместим с Nest 12 ESM/Jest |
| Наблюдаемость | брать | Pino, Sentry, OpenTelemetry, prom-client, managed backend | кандидат |
| Домен | писать самим | referral/qualification/entitlement/ledger/periods/providers | решение |
| Админка/CRM | не строить | Telegram-поддержка + CLI/runbooks | решение baseline |

## 3. Официальные пакеты NestJS (ноябрь 2026)

Это главное изменение относительно раннего исследования. NestJS выпустил пакеты для auth, outbox, workflows, idempotency, locks, webhooks, mail, resilience, observe. Для проекта без человека-ревьюера это предпочтительнее самописных auth/outbox-реализаций, **если** spike подтверждает совместимость.

| Пакет | Версия | Решение | Комментарий |
|---|---:|---|---|
| `@nestjs/authentication` | 1.1.0 | **взять (M0-04, DEC-0023)** | Сессии, magic link + код, OIDC, CSRF, API keys; свой `User` и свой store. M0-04 подтвердил magic-link code + Telegram-shaped OIDC + account linking; живой Telegram/provider и реальная почта — M0-06B/M0-05. |
| `@nestjs/authorization` | 1.0.0 | **взять (M0-04, DEC-0023)** | Type-safe policies для API/операторов; entitlement остаётся доменным. |
| `@nestjs/outbox` | 1.0.1 | **взять (M0-05, DEC-0024)** | `add(tx)`, relay, retries, DLQ, inbox, leases/fencing; Drizzle/Postgres. `OutboxTransport` к BullMQ с `jobId = message id`; live Valkey restart/AOF и outage-tolerant metrics — M0-06B/M6. |
| `@nestjs/mail` | 1.0.1 | **взять (M0-05, DEC-0024)** | Транспорты SMTP/Resend/Postmark/SendGrid/SES; шаблоны; интеграция с outbox. M0-05 проверил ResendTransport через loopback mock; реальный домен/доставляемость — M0-06B. |
| `@nestjs/webhooks` | 1.0.1 | **не брать для Lava** | Пакет ждёт Standard Webhooks/Stripe-схему; у Lava v3 своя `Lava-Signature` (HMAC-SHA256, `t`/`v1`) и `Lava-Event-Id`, но не Standard Webhooks headers/подпись. Lava webhook делаем тонким endpoint + outbox. |
| `@nestjs/workflows` | 1.0.1 | **не в первой версии** | Долгие процессы с wait/signal/compensation; может пригодиться позже, но не тащить второй оркестратор в первую версию. |
| `@nestjs/idempotency` | 1.0.1 | **spike, не критический путь** | HTTP-level `Idempotency-Key`; доменная идемпотентность всё равно на БД-ограничениях и командах. |
| `@nestjs/locks` | 1.0.1 | **не сейчас** | BullMQ Job Schedulers + PostgreSQL advisory locks покрывают наши задачи; не добавлять третий механизм. |
| `@nestjs/resilience` | 1.0.0 | **spike для read-only вызовов** | Таймауты/retry/circuit breaker для GET; для денежных write-команд — только наша политика unknown/reconciliation. |
| `@nestjs/observe` | 0.3.32 | **подождать** | 0.x на критическом пути; используем Pino + Sentry + OTel, позже можно перейти. |
| `@nestjs/drizzle` | 0.0.2 | **не брать** | Только DI-обвязка/auto-close; для одного Pool достаточно тонкого провайдера `pg.Pool` + Drizzle (DEC-0010). |
| `@nestjs/config` | 12.1.2 | **взять** | Конфиг + Zod-валидация env. |
| `@nestjs/terminus` | 12.2.1 | **взять** | Health checks. |
| `@nestjs/throttler` | 6.8.0 | **не брать в M1-05 (DEC-0029)** | CJS-пакет требует ESM `@nestjs/common` 12; под Jest ESM падает `require(esm) cycle` (upstream #2713/#2714). Заменён тонким guard на `rate-limiter-flexible`/Valkey; вернуться к пакету после ESM-релиза upstream. |

**Почему не Better Auth как основной:** Better Auth 1.7.32 — сильный кандидат, но его social callback требует email-shaped пользователя; для Telegram-only аккаунтов появляется synthetic email (известная проблема/обход). Наша модель допускает аккаунт без email; официальный `@nestjs/authentication` принимает наш `User` и наш store. Better Auth не считается готовым fallback: его можно проверить только отдельным spike с тем же набором сценариев, включая Telegram-only, linking и CSRF. Если он не проходит — M1 блокируется до решения владельца; нельзя стартовать на непроверенном fallback. Не смешивать две auth-системы.

**Почему не кастомный outbox:** `@nestjs/outbox` уже решает leases, fencing, порядок по ключу, DLQ, inbox, миграции и конкурентные сценарии, которые агент обычно реализует с ошибками. Это ровно тот класс кода, который нельзя писать заново без человека-ревьюера. Fallback — тонкий собственный outbox только если пакет не подойдёт; решение фиксируется в DECISIONS.

## 4. Карта по областям

### 4.1 Платформа, БД, очередь

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| Runtime | брать | Node 24.24 LTS | Совместимость с DSH/нативными модулями; Node 26 LTS позже |
| Язык | брать | TypeScript 6.0.3 | Nest 12/schematics требуют TS 6; TS 7 пока не поддержан tooling |
| Framework | брать | NestJS 12.7.x | ESM, Standard Schema, официальные пакеты, структура |
| БД | брать | PostgreSQL 18.7 | `uuidv7()`, транзакции, exclusion constraints, recursive CTE |
| ORM | брать | Drizzle 0.45.4 + Drizzle Kit | SQL-first; не 1.0 RC |
| Драйвер | брать | `pg` 8.23.x | Стандартный, предсказуемый |
| Валидация | брать | Zod 4.6.x | Standard Schema, один контракт с OpenAPI |
| OpenAPI | брать | `@nestjs/swagger` 12.2.x | Генерация контракта, типы для frontend |
| Очередь | брать | BullMQ 6.9.1 + `@nestjs/bullmq` 12.1.0 | Проверенный Redis backend; Job Schedulers, retries, concurrency |
| Брокер | брать | Valkey 9.2.x (или managed Redis-compatible) | BSD, Redis-совместимый; persistence/HA по бюджету |
| Redis client | брать | `ioredis` 5.x | BullMQ 6 требует явной установки; 6.x проверить в spike |
| Outbox | брать | `@nestjs/outbox` | At-least-once publish + inbox/DB idempotency; не писать релей самим |
| Jobs | брать | BullMQ | Таймеры, повторы, конкурентность, расписания |
| Логи | брать | Pino + nestjs-pino | Структурные логи; без самописного логгера |
| Метрики/трейсы | брать | OpenTelemetry + prom-client + managed backend | Не поднимать свой ELK/Prometheus на старте |
| Health | брать | `@nestjs/terminus` | `/health`, `/ready` |

### 4.2 Auth, identity, security

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| Сессии/вход | брать | `@nestjs/authentication` | `__Host-sid`, CSRF, magic link + код, OIDC, API keys, session store |
| Политики доступа | брать | `@nestjs/authorization` | Type-safe policies для API/операторов; не для entitlement |
| User-модель | писать сами | `users`, `external_identities` | `verified_login_email` vs `billing_email`, states, без автослияния |
| Magic link/код | брать | `@nestjs/authentication` + `@nestjs/mail` | Готовые TTL/одноразовость/защита от перебора |
| Telegram OIDC | брать + интеграция | `@nestjs/authentication` OIDC + наш resolver | Проверить `id` vs `sub`, создать/привязать пользователя; не legacy widget |
| Email OTP/ссылки | брать | `@nestjs/mail` + ResendTransport | Провайдер Resend/Postmark/SES; magic-link через Mailer напрямую, токен не в outbox (DEC-0027); M0-06B |
| CSRF | брать | `@nestjs/authentication` + `app.enableCsrfProtection()` | Не писать самостоятельно |
| Auth surface | ограничить | magic link/код + Telegram OIDC; password/TOTP/passkey/API keys/refresh tokens выключены по умолчанию | Меньше attack surface; включать только отдельным решением |
| CORS | брать | Nest/Express config | `trustedOrigins`, same-site домены |
| Rate limit | брать | `rate-limiter-flexible` + Valkey + тонкий Nest guard (DEC-0029) | Не писать лимитер самим; `@nestjs/throttler` несовместим с Nest 12 ESM/Jest |
| Заголовки безопасности | брать | `helmet` 9.x | Стандартный middleware |
| Секреты | брать | CI secret store + env/secret manager | Не в репозитории и не в prompt |
| Криптография | не писать | Node crypto + проверенные пакеты | Запрет самописной криптографии |

**Feature-flag:** не вводить в первой версии; окружения (dev/staging/prod) и конфиг достаточны. Если понадобится — отдельный ADR.

### 4.3 Деньги, Lava, подписки

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| Checkout | брать | Lava.top hosted page | Не строить платёжную страницу |
| Payment API | писать адаптер | Lava Public API 1.24.0 (OpenAPI 3.0.3) | Провайдер-специфичная семантика; типы/контракт — из официальной схемы |
| Payment intents | писать сами | PostgreSQL | Доменная корреляция до вызова Lava |
| Webhook Lava | писать endpoint | `rawBody`, `Lava-Signature` v3 (HMAC, `t`/`v1`), `webhook_events`, `eventId` | v3 даёт стабильный eventId, но корреляция и quarantine остаются нашими |
| Webhook inbox | брать | `@nestjs/outbox` inbox + `webhook_events` | Быстрый ACK, raw payload, async processing |
| Payment Ledger | писать сами | PostgreSQL append-only | Ядро бизнеса; готового нет |
| Периоды/подписки | писать сами | PostgreSQL + Luxon | Правила baseline; готового нет |
| Refund/chargeback | писать сами | ledger adjustments | Провайдер-специфичные payloads |
| Recurring | брать у Lava, коррелировать сами | Lava recurring + наша подписка | Lava делает списание; мы связываем `subscriptionId` и `renewal id` |
| Reconciliation | писать сами | BullMQ repeatable + Lava API | Нельзя слепо повторять unknown |
| Idempotency | писать сами для домена | DB unique constraints/command id | `@nestjs/idempotency` можно для HTTP-уровня отдельно |
| Деньги/валюты | брать примитивы | integer minor units; без float | `dinero.js` не обязателен; важнее тесты и контракт |

### 4.4 CYV и доступ

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| CYV Partner API | писать адаптер | официальная Postman-коллекция | Нет официального SDK; не тащить community-клиент без аудита |
| Rate limit CYV | брать | `rate-limiter-flexible` + Valkey | 120/min и 10/min GET /users; не опрашивать списком |
| Write commands | писать сами | `vpn_commands` + worker + outbox | `unknown` и reconcile — наша логика |
| Trial | писать сами | `trial_started_at/expires_at` | Baseline; точный способ отключения — открытый вопрос |
| Access Controller | писать сами | desired/observed state machine | Нельзя считать команду применённой без ответа/сверки |
| Reconciliation/incidents | писать сами | workers + `integration_incidents` | Baseline |
| Очередь команд | брать | BullMQ | Повторы/конкурентность, но без слепого retry write-команд |

### 4.5 Telegram и поддержка

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| Bot API | брать | grammy 1.48 | Webhook, типы, middleware; не писать HTTP-клиент бота |
| Bot business logic | писать сами | use cases общие с сайтом | Один аккаунт/логика, baseline |
| Telegram OIDC | брать | `@nestjs/authentication` OIDC | Новый официальный flow; проверить numeric `id` |
| Support tickets | писать сами | `support_tickets/messages` | Telegram-группа как UI; CRM не строить |
| Operator allowlist | писать сами | конфиг/БД | Ограниченный доступ |
| Notifications | писать оркестрацию | outbox + BullMQ + mail/Telegram | Не писать свой транспорт |
| Email deliverability | брать/ops | Resend/Postmark/SES + SPF/DKIM/DMARC, bounce/complaint | Не строить почтовый сервер; проверять домен |
| Идемпотентность updates | писать сами | `telegram_updates`/inbox | Повторная доставка Telegram |
| Bot sessions | писать сами/БД | состояние в PostgreSQL | Не хранить важное в памяти процесса |

### 4.6 Наблюдаемость, инфраструктура, CI

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| Error tracking | брать | Sentry 11.x | Не строить свою систему ошибок |
| Logs/metrics/uptime | брать | managed (Better Stack/Grafana Cloud и т.п.) | Solo-команде не поднимать свой стек |
| Traces | брать | OpenTelemetry SDK | Вендор-нейтрально; не писать своё |
| Metrics | брать | prom-client | Стандарт |
| Health | брать | `@nestjs/terminus` | Готовые индикаторы |
| Queue dashboard | опционально | Bull Board / аналог | Только internal; не админка пользователей |
| CI | брать | GitHub Actions | Не строить CI |
| Dependency updates | брать | Renovate/Dependabot | Автоматизация |
| Security scans | брать | OSV/gitleaks/`pnpm audit` | В CI |
| Test DB | брать | Testcontainers 12.2.3 + `@testcontainers/postgresql` | Реальный PostgreSQL 18.7 в integration CI; не мокать БД |
| External security audit | опционально | внешний аудит/пентест | Проектное решение M6; не гейт каждого пакета |
| Audit log | писать сами | append-only audit table | Доменный/финансовый аудит; не admin-панель |
| Analytics | писать SQL-агрегаты | Postgres views; BI-платформа позже при необходимости | Не строить BI/admin-панель |
| Backups | брать | managed PITR или pgBackRest | Проверять restore, не только backup |
| Deploy | брать | Docker Compose локально; managed/PaaS/VPS позже | M0-10 local staging (DEC-0025); внешний провайдер ещё не выбран |
| Reverse proxy/TLS | брать | Caddy 2.11.9 (локальный staging); production — платформа/Caddy | M0-10 local internal CA; публичный TLS — M0-06B/M6 |
| Secrets | брать | CI/secret manager; локальный staging — owner-only файл вне репо | Production-секреты не на dev-машине; DEC-0025 — локальное исключение |
| K8s | не сейчас | Docker/Compose + managed | Преждевременно для 10k |

### 4.7 Frontend (уже утверждённый стек)

| Компонент | Решение | Выбор | Почему |
|---|---|---|---|
| UI | брать/генерировать | Lovable + React + TanStack | Утверждено владельцем; не строить свой UI-фреймворк |
| API client types | брать | OpenAPI → `openapi-typescript`/`openapi-fetch` (или Orval) | Не писать типы руками |
| UI primitives | брать | готовые компоненты Lovable/shadcn | Не строить дизайн-систему с нуля |
| Бизнес-логика | не дублировать | entitlement/qualification только backend | Baseline |

## 5. Что пишем сами (ядро)

- `users`/`external_identities`, состояния аккаунта, `verified_login_email`/`billing_email`.
- Referral links/edges/history, cycle prevention, reparent, closure при необходимости.
- Qualification Engine + history, пересчёт вверх по лесу.
- Entitlement Engine, Access Controller, desired/observed state.
- Payment intents, Payment Ledger, paid periods, subscriptions, renewals, refunds/chargebacks.
- Lava adapter + webhook endpoint + reconciliation.
- CYV adapter + `vpn_commands` + trial + reconciliation/incidents.
- Telegram use cases, support tickets/messages, notifications orchestration.
- OpenAPI-контракт, Zod-схемы, миграции доменных таблиц.
- Аудит, аналитические SQL-агрегаты, operator CLI/runbooks.
- Board/CI/process tooling (тонкий, не продукт).

Это наше доменное преимущество и единственная часть, которую нельзя «купить».

## 6. Что не строим

- Платёжную страницу/checkout — Lava.
- VPN-инфраструктуру — CYV.
- Auth-криптографию, сессии, OIDC-проверку — официальный Nest auth/библиотеки.
- Outbox/inbox-релей — `@nestjs/outbox`.
- Очередь, БД, кэш — BullMQ/Valkey/PostgreSQL.
- Email-транспорт/шаблонизатор — `@nestjs/mail`.
- Telegram Bot API-клиент — grammy.
- Мониторинг/лог-платформу — Pino/Sentry/OTel/managed.
- CI/CD-платформу — GitHub Actions/платформа.
- Админ-панель, CRM, BI-платформу — по baseline не нужны; операторы в Telegram, отчёты SQL/BI при необходимости.
- Feature flags, workflow-движок, Kubernetes, GraphQL, микросервисы — преждевременно.

## 7. Evaluate в M0 (spike/decision packages)

1. `@nestjs/authentication`: **M0-04 пройден (DEC-0023)** — User без email (Telegram-only), magic link + код, Telegram-shaped OIDC `id` vs `sub`, account linking, CSRF/trusted origins, Drizzle store contract, `__Host-sid`; живой Telegram/provider — M0-06B.
2. `@nestjs/outbox`: **M0-05 пройден (DEC-0024)** — Drizzle/Postgres 18.7, миграции, `OutboxTransport` → BullMQ с `jobId`, DLQ/лаг, inbox prune, поведение при отказе Valkey через loopback-прокси; live restart/AOF — M0-06B/M6.
3. `@nestjs/mail`: **M0-05 пройден (DEC-0024)** — ResendTransport, интеграция с outbox; живой Resend/домен и доставляемость — M0-06B/M1.
4. `@nestjs/drizzle` 0.0.2 vs тонкий провайдер.
5. `@nestjs/idempotency`: нужен ли HTTP-уровень поверх доменной идемпотентности.
6. `@nestjs/resilience`: только read-only вызовы; не ломает ли unknown-политику.
7. `@nestjs/workflows`: нужен ли для trial/команд или это лишний оркестратор.
8. `@nestjs/observe`: стоит ли ждать 1.0 и не менять ли Pino/Sentry/OTel.
9. Fallback auth: **не требуется** — M0-04 принял официальные пакеты (DEC-0023). Better Auth остаётся не выбранным; вторую auth-систему не добавляем.
10. Managed vs VPS: PostgreSQL/Valkey, бюджет, backup/PITR.

| Вопрос | Пакет / владелец |
|---|---|
| 1, 9 | M0-04, оркестратор; решение adopt/fallback в DECISIONS |
| 2, 3, 5 | M0-05, оркестратор; решение adopt/fallback в DECISIONS |
| 4 | M0-03, оркестратор |
| 6 | M3/M4 provider planning gate, оркестратор; до первого adapter |
| 7, 8 | M6 planning gate; не в первой версии |
| 10 | M0-07 и M0-10, владелец |
| Threat model / внешний security-аудит | M6 (опционально, проектное решение), владелец |

## 8. Что сознательно не выбираем сейчас

- **Better Auth** как основную auth-систему (email-required для social; Nest auth лучше ложится на наш User).
- **Prisma 8** (очень свежий мажор; `@prisma/client` 7.10.1; Drizzle стабильнее для нашего SQL).
- **BullMQ PostgreSQL backend** (новее и менее проверен; для 10k-проекта без ревьюера не рискуем).
- **`@nestjs/webhooks` для Lava** (Lava v3 использует собственную `Lava-Signature`/`Lava-Event-Id`, а не Standard Webhooks/Stripe-формат).
- **`@nestjs/workflows`** в первой версии (два оркестратора: BullMQ + outbox уже достаточны).
- **`@nestjs/observe`** 0.x (подождём 1.0).
- **Redis 8 как обязательный** (Valkey BSD; managed Redis-compatible допустим).
- **Микросервисы, GraphQL, Kubernetes, свой admin/CRM, свой платёжный checkout.**
- **Кастомная криптография, сессии, OIDC, очередь, outbox, email-транспорт.**

## 9. Правила добавления зависимости/сервиса

1. Запись в `BUILD_VS_BUY.md`: что, версия, зачем, альтернатива, fallback.
2. Запись в `DECISIONS.md` для существенного выбора.
3. Проверка: лицензия (MIT/BSD/Apache предпочтительно), активность, совместимость с NestJS 12/Node 24/ESM, наличие типов, документация, тесты, безопасность.
4. Для критического пути — spike и pin точной версии; не использовать 0.x.
5. Обновление `pnpm-lock.yaml`; Renovate/Dependabot; отдельный PR на upgrade.
6. Никаких production-секретов в репозитории, тестах, логах и prompt.

## 10. Открытые вопросы

- Точный auth-flow Telegram-only и привязка email ↔ Telegram.
- Судьба `@nestjs/workflows` после M3/M4 (нужен ли он для trial/команд).
- Managed vs VPS и бюджет observability/Redis.
- Необходимость BI/отчётов владельцу (не админка).

## 11. Источники

- Официальные пакеты NestJS:
  - Authentication: <https://docs.nestjs.com/security/authentication>
  - Authorization: <https://docs.nestjs.com/security/authorization>
  - Outbox: <https://docs.nestjs.com/reliability/outbox>
  - Mail: <https://docs.nestjs.com/application/mail>
  - Webhooks: <https://docs.nestjs.com/http/webhooks>
  - Workflows: <https://docs.nestjs.com/reliability/workflows>
  - Idempotency: <https://docs.nestjs.com/reliability/idempotency>
  - Locks: <https://docs.nestjs.com/reliability/locks>
  - Resilience: <https://docs.nestjs.com/reliability/resilience>
  - Observe: <https://docs.nestjs.com/observability/overview>
  - Drizzle: <https://docs.nestjs.com/data/drizzle>
- Анонсы: <https://trilon.io/blog/why-nestjs-is-becoming-batteries-included>, <https://trilon.io/blog/introducing-nestjs-authentication-and-authorization>, <https://trilon.io/blog/meet-nestjs-outbox>, <https://trilon.io/blog/durable-workflows-with-nestjs-workflows>
- Better Auth: <https://www.better-auth.com/docs/plugins/generic-oauth>, <https://www.better-auth.com/docs/plugins/email-otp>
- Telegram Login OIDC: <https://core.telegram.org/bots/telegram-login>
- BullMQ: <https://docs.bullmq.io/guide/postgresql>, <https://docs.bullmq.io/guide/job-schedulers>
- Версии проверены через npm registry 2026-12-24; см. также [BACKEND_AND_DSH_RESEARCH.md](<C:/mlmvpn/docs/BACKEND_AND_DSH_RESEARCH.md>).
