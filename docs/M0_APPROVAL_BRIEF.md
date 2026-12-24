# M0-00 — короткая сводка для утверждения

**Статус:** справочная сводка для решения владельца; не нормативный документ. Если сводка расходится с [DECISIONS.md](<C:/mlmvpn/docs/DECISIONS.md>) или [WORKBOARD.yaml](<C:/mlmvpn/docs/WORKBOARD.yaml>), действуют они.
**Дата:** 2026-12-24.

## 1. Что именно утверждается

Речь о пакете **M0-00** в board: «Owner approval of system, decisions and M0 plan». Он просит принять DEC-0001..DEC-0005 (DEC-0006 уже принят 2026-12-24) и план этапа M0.

| Решение | Коротко |
|---|---|
| DEC-0001 | Режим работы: владелец-архитектор + DSH; один оркестратор, свежие исполнители и ревьюеры; board — источник состояния; единая карта документов. |
| DEC-0002 | Backend-стек для базы 10 000: Node 24, TypeScript 6, NestJS 12, PostgreSQL 18.7, Drizzle 0.45, BullMQ 6 + Valkey/Redis, API и worker отдельно. |
| DEC-0003 | Ready-made first: официальные пакеты NestJS (auth, authorization, outbox, mail) — кандидаты после spike; сами пишем доменное ядро и адаптеры; fallback не предвыбран и проверяется тем же набором сценариев. |
| DEC-0004 | «Первая версия» — production-контур для 10 000 пользователей, а не прототип; backup/PITR, monitoring, migrations, security и review-гейты входят сразу; admin/CRM/BI вне scope без нового решения. |
| DEC-0005 | Владелец зафиксировал ограничения: база 10 000, команда — владелец-архитектор, который не пишет код, + DSH как технический исполнитель. |
| DEC-0006 | **Принято 2026-12-24.** Критические пакеты ревьюятся так же, как некритические: один независимый clean-context ревьюер; критичность увеличивает объём тестов/проверок, но не создаёт второй слой review. Второй provider/внешний аудит не обязателен; владелец осознанно принял остаточный риск single-review. |

## 2. План M0

| Пакет | Что делает | Зависит от |
|---|---|---|
| M0-00 | Это утверждение: DEC-0001..DEC-0005 и M0 plan (DEC-0006 уже принят) | — |
| M0-01 | git init, канонизация baseline, AGENTS.md, 3 стартовых skills | M0-00 |
| M0-02 | Окружение, CI-каркас, секреты, backup-план | M0-01 |
| M0-03 | Runtime spike: NestJS 12 + Drizzle + PostgreSQL + Zod/OpenAPI + Jest/Testcontainers | M0-02 |
| M0-04 | Auth spike: официальный Nest auth/authorization, magic link/код, Telegram OIDC, session store, linking | M0-03, M0-06, M0-07 |
| M0-05 | Reliability spike: `@nestjs/outbox` + BullMQ/Valkey + `@nestjs/mail`/Resend; at-least-once и идемпотентность | M0-03, M0-06 |
| M0-06 | Полные контракты и тестовые доступы CYV/Lava/Telegram/email | M0-02 |
| M0-07 | P0/NFR-решения владельца: «месяц», состояния аккаунта, хостинг/152-ФЗ, домены, SLO/RPO/RTO, какие auth-возможности отключаем | M0-00 |
| M0-08 | Board-валидатор, генерация STATUS, CI-проверка board | M0-01 |
| M0-10 | Staging, секреты, deploy/rollback-каркас; production не трогаем | M0-02, M0-07 |

**Гейт M0:** все пакеты M0 `done`, CI зелёный, staging готов, критические spike прошли, решения записаны, владелец принял отчёт. Только после этого начинается M1.

## 3. Что НЕ означает M0-00

- Это **не разрешение тратить деньги** и не выбор тарифов. M0-07 (хостинг/бюджет) вернётся с вариантами стоимости; M0-06 проверит email-провайдера.
- Это не разрешение production-деплоя. Production — только в M8 после M6/M7-гейтов.
- Это не детализация пакетов M1–M8: их package plan появится перед активацией соответствующего milestone.
- Это не создание `AGENTS.md`, skills или git-репозитория прямо сейчас: это M0-01 после утверждения.

## 4. Build vs Buy и деньги

**Build vs Buy** в наших документах — это «сделать самим или взять готовое», а не обязательно «купить». Большинство выбранных компонентов — бесплатные open-source библиотеки. Плата появляется там, где нужен сервис, инфраструктура или внешняя экспертиза.

### 4.1 Бесплатные open-source компоненты

Проверено по лицензиям npm на 2026-12-24:

| Компонент | Лицензия |
|---|---|
| NestJS, `@nestjs/authentication`, `@nestjs/authorization`, `@nestjs/outbox`, `@nestjs/mail`, `@nestjs/swagger`, `@nestjs/bullmq`, `@nestjs/config`, `@nestjs/terminus`, `@nestjs/throttler` | MIT |
| Drizzle ORM | Apache-2.0 |
| Drizzle Kit | MIT |
| BullMQ, `ioredis` | MIT |
| Zod, grammy, Luxon, Pino, nestjs-pino, Sentry SDK, Testcontainers, Jest, Supertest, fast-check, Better Auth | MIT |
| rate-limiter-flexible | ISC |
| prom-client, OpenTelemetry SDK | Apache-2.0 |
| PostgreSQL | PostgreSQL License |
| Valkey | BSD-3-Clause |

Это не значит «бесплатно в эксплуатации»: обновления, security-патчи, тесты и миграции — наша работа. Но лицензионной платы за них нет. `@nestjs/observe` мы сейчас не берём (0.x и отдельная лицензия в пакете).

### 4.2 Что может стоить денег

| Статья | Когда | Комментарий |
|---|---|---|
| Хостинг/сервер или PaaS | M0-07/M0-10 | managed или VPS; бюджет выбирает владелец |
| Managed PostgreSQL/Valkey | M0-07 | альтернатива self-hosted; backup/PITR/HA входят в тариф |
| Домен, TLS | M0-10 | TLS можно бесплатно через платформу/Caddy |
| Email-провайдер (Resend/Postmark/SES) | M0-06/M1 | есть free-tier/платные тарифы; лимиты и доставляемость проверить |
| Ошибки/логи/uptime (Sentry, Better Stack, Grafana Cloud) | M6 | free-tier или платный тариф; нужно для эксплуатации |
| Внешний security-аудит/пентест | M6 (опционально) | разовый платёж; проектное решение владельца, не гейт каждого пакета |
| CYV API | до M4 | по официальной документации нужен тариф Max; точная цена — в панели CYV |
| Lava.top | до M3 | комиссия/условия платежей — по договору Lava |
| GitHub/Actions | с M0 | private repo/минуты Actions: free-tier или платный план |

**Правило:** никакая покупка не происходит без отдельного решения владельца. M0-00 утверждает только план и техническую политику.

## 5. Где смотреть детали

| Что | Где |
|---|---|
| DEC-0001..DEC-0006 | [DECISIONS.md](<C:/mlmvpn/docs/DECISIONS.md>) — разделы `DEC-0001`..`DEC-0006` |
| M0 plan и статусы | [WORKBOARD.yaml](<C:/mlmvpn/docs/WORKBOARD.yaml>) — packages `M0-00`..`M0-08`, `M0-10` (M0-09 удалён по решению владельца) |
| Процесс, роли, review | [DEVELOPMENT_SYSTEM.md](<C:/mlmvpn/docs/DEVELOPMENT_SYSTEM.md>) |
| Что берём/что пишем | [BUILD_VS_BUY.md](<C:/mlmvpn/docs/BUILD_VS_BUY.md>) |
| Карта документов | [INDEX.md](<C:/mlmvpn/docs/INDEX.md>) |

## 6. Как утвердить

Напиши: **«Принимаю DEC-0001..DEC-0005 и M0 plan»** — или укажи, какой пункт изменить. После этого M0-00 получает статус `accepted`, и я начинаю M0-01: `git init`, канонизация baseline, `AGENTS.md`, 3 стартовых skills. До этого ничего не активировано.
