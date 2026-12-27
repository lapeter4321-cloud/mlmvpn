# Внешние контракты — M0-06A

**Статус:** публичный инвентарь M0-06A; не нормативный документ; live-проверки и тестовые доступы — M0-06B.
**Дата снимка:** 2026-12-27.
**Правило:** здесь только публичные источники и явно помеченные unknowns. Ни один endpoint не считается production-контрактом без подтверждения в M0-06B и интеграционного теста. Секреты и ключи в документ не попадают.

## 1. Источники и версии

- **CYV:** Partner API v1; [official Partner API](https://createyourvpn.com/academy/partner-api), [публичная Postman-коллекция](https://documenter.getpostman.com/view/57492368/2sBYAq1Dvf#efb24ad1-da9c-442c-9855-e9b4baf27cb9), локальные снимки [api CYV.md](<C:/mlmvpn/api CYV.md>) и [api CYV (2).md](<C:/mlmvpn/api CYV (2).md>). Снимок: 2026-12-27.
- **Lava:** [живая OpenAPI-спецификация](https://gate.lava.top/docs/documentation.yaml) — OpenAPI 3.0.3, **info.version 1.24.0**; [developers.lava.top](https://developers.lava.top/en), [gate.lava.top/docs](https://gate.lava.top/docs). Снимок: 2026-12-27. Подробности baseline — [ARCHITECTURE_BASELINE.md](<C:/mlmvpn/docs/ARCHITECTURE_BASELINE.md>) §8.
- **Telegram:** [Log In With Telegram (OIDC/library)](https://core.telegram.org/bots/telegram-login), Bot API 10.5 (2026-11-22), [Bot API](https://core.telegram.org/bots/api). Снимок Login: 2026-12-27.
- **Resend:** [документация](https://resend.com/docs), [Send Email API](https://resend.com/docs/api-reference/emails/send-email), [Usage Limits](https://resend.com/docs/api-reference/rate-limit), [Runbook домена](https://resend.com/docs/add-a-domain), [API keys](https://resend.com/docs/create-an-api-key). Документация rolling; снимок: 2026-12-27.

## 2. CYV

### 2.1 Подтверждено публичными источниками

- Base URL: `https://api.createyourvpn.com/api/v1/partner-api`.
- Авторизация: `Authorization: Bearer <key>` или `X-API-Key`; ключ только server-to-server, браузерные заголовки дают `403 browser_forbidden`.
- Scopes: `config:read`, `users:read`, `users:write`. API работает на тарифе Max; ключей до 5; срок 30/90/365 дней или бессрочно.
- Лимиты: 120 запросов/мин на ключ; отдельно 10 запросов/мин на `GET /users`; `429 rate_limited` + `Retry-After`.
- Операции: `GET /me`; чтение/создание/обновление пользователей; `POST /users/{id}/grant`; `POST /users/{id}/subscription/rotate`; `POST /users/{id}/delete/request` + код в `CYV-Confirmation-Code`; `DELETE /users/{id}`.
- `POST /users` создаёт пользователя с уже истёкшим сроком; доступ появляется после `grant` или при `activate: true`.
- `Idempotency-Key`: grant, rotate, delete; официальная страница также упоминает корректировку баланса. Ключ хранится 24 часа; повтор с тем же ключом возвращает сохранённый результат.
- Ошибки: стабильный `error.code`; `402 max_required`, `403 forbidden_scope`, `409 conflict`, `429 rate_limited`; объект `error`.
- `users:write` включает изменение баланса и удаление по email-коду.

### 2.2 Unknowns / M0-06B

- Фактический срок и дата истечения доступа, который владелец предоставит по мере реальной необходимости; окно 2 месяца начнётся с момента предоставления; даты старта сейчас нет.
- Фактические scopes/лимиты нашего ключа (`GET /me`, `key.scopes`, `key.rateLimitPerMinute`).
- Расхождение публичных источников: 3 или 4 операции с обязательным `Idempotency-Key` (включая баланс) — проверить на тестовом ключе.
- Точная механика trial: `activate:true`, срок 5 дней, событие/поле подтверждения активации, способ отключения доступа.
- Семантика `grant`: назначение плана, повторный grant, продление и перекрытие сроков.
- `POST /users`: поддержка `Idempotency-Key`, уникальность email, повторное создание, поиск после timeout.
- Точные схемы subscription/subscription link; rotate/delete/device limits/статусы.
- Наличие и контракт CYV webhook (если будем использовать).

## 3. Lava

### 3.1 Подтверждено live-спецификацией 1.24.0

- Создание платежа: `POST /api/v3/invoice`; возвращённый `id` — это **payment intent id**, а не invoice id.
- Поля `CreateInvoiceV3Request`: `email`, `offerId`, `currency`, `paymentProvider`, `paymentMethod`, `buyerLanguage`, `periodicity`, `clientUtm`, `amount`, `promoCode`, `fullName`, `walletId`, return URLs.
- Актуальные read-методы: `GET /api/v1/payment-intents/{id}`, `GET /api/v1/payment-intents`, `GET /api/v1/payment-intents/search`; подписки — `GET /api/v2/subscriptions/{id}`, `GET /api/v2/subscriptions`, `DELETE /api/v2/subscriptions/{id}`; recurring-списания — `GET /api/v1/renewals`; продукты — `GET /api/v2/products`.
- Устаревшие группы: `GET /api/v2/invoices/{id}`, `/api/v2/invoices`, `/api/v1/subscriptions/{id}`, `/api/v1/sales/{productId}` помечены deprecated; их заменяют payment-intents/renewals/subscriptions v2.
- Авторизация API: `X-Api-Key`.
- Связи: `paymentIntentId` — платёжное намерение; `subscriptionId` — подписка; `firstPaymentIntentId` — первый платёж подписки. Correlation в webhooks v3 идёт через `subscriptionId`/`paymentIntentId`, а не через старые `contractId`/`parentContractId`.
- **Webhooks v3** — текущий формат; legacy Basic/`X-Api-Key` оставлен для существующих интеграций. v3 использует HMAC-SHA256 `Lava-Signature` (`t=…,v1=…`), окно replay 5 минут и overlapping secret при ротации 24 часа; есть стабильный `Lava-Event-Id` и envelope `version/eventId/eventType/createdAt/data.object`.
- События v3: `payment.success`, `payment.failed`, `subscription.recurring.payment.success`, `subscription.recurring.payment.failed`, `subscription.cancelled`, `subscription.expired`, `refund.success`, `chargeback.initiated`; также присутствуют `donation.success`/`donation.failure`.
- Доставка v3: 2xx в течение 10 секунд, redirect не следуется; at-least-once, порядок не гарантируется; retry-интервалы 1m/5m/30m/2h/6h, затем 5×12h (~3 дня).
- Legacy webhooks: Basic или `X-Api-Key`, старые `eventType`, `contractId`/`parentContractId`; не использовать для новой интеграции без отдельного решения.

### 3.2 Unknowns / M0-06B

- Нет тестового аккаунта/оффера Lava; не подтверждены `offerId`, валюта, `periodicity`, payment provider/method.
- Точные webhook credentials/secrets, фактическая проверка HMAC и rotation; проверить v3 на реальном тестовом событии.
- Фактические payloads v3 для payment/renewal/subscription/refund/chargeback; фактическая доставка `subscription.expired` на тестовом offer.
- Точный жизненный цикл recurring (failed renewal, cancellation, сдвиг даты после ручной оплаты) на тестовом offer.
- Доступность API инициирования возврата; реальные тестовые платежи и webhook на публичный HTTPS.
- Reconciliation через `payment-intents`/`renewals`/`subscriptions v2` вместо старых invoice endpoints.

### 3.3 Расхождение с baseline и решение DEC-0020

Публичный снимок 1.24.0 отличается от baseline §8.2–8.6/§8.8 и `BUILD_VS_BUY.md §4.3` версии 1.23.8: там были `X-Api-Key` webhooks, `contractId`/`parentContractId`, отсутствие универсального event id и до 20 попыток; в v3 — HMAC, `eventId`, `subscriptionId`/`paymentIntentId`, другой retry-план и deprecated read-методы.

Владелец 2026-12-27 выбрал актуальный контракт: **DEC-0020** принял Lava Public API 1.24.0 / Webhooks v3 и обновил baseline/BUILD_VS_BUY (M0-11). Этот инвентарь остаётся публичным снимком M0-06A; live-проверки и фактические payloads остаются за M0-06B/M3. Legacy-формат не является основой новой интеграции.

## 4. Telegram

### 4.1 Подтверждено публичной документацией

- Telegram Login поддерживает **OpenID Connect** (Authorization Code Flow, PKCE рекомендуется) и Telegram Login library.
- Нужен Telegram-бот; в @BotFather → Login Widget регистрируются **Allowed URLs** (origin сайта и redirect URI), выдаются **Client ID** и **Client Secret**.
- OIDC discovery: `https://oauth.telegram.org/.well-known/openid-configuration`; authorization: `https://oauth.telegram.org/auth`; token: `https://oauth.telegram.org/token`; JWKS: `https://oauth.telegram.org/.well-known/jwks.json`.
- Scope `openid` обязателен и возвращает `sub/iss/iat/exp`; `profile` добавляет числовой `id`, name/username/picture; `phone` — телефон; `telegram:bot_access` — доступ бота к сообщениям. Для хранения числового Telegram ID отдельно от `sub` нужен scope `profile`.
- `id_token` проверяется по подписи, `iss`, `aud` (Bot ID), `exp`; Telegram не предоставляет отдельный `userinfo` endpoint.
- Bot API webhook требует публичный HTTPS URL; локальный `localhost` не подходит.

### 4.2 Что нужно для тестов

- Тестовый бот через @BotFather; имя/username; токен бота (секрет).
- Client ID и Client Secret из BotFather Login Widget; Allowed URLs и redirect URI.
- Публичный HTTPS для auth callback и вебхука бота; тестовый Telegram-аккаунт владельца; позже — операторская группа.
- Проверить: OIDC vs Login library, scopes, `id_token`/JWKS, `profile` scope для numeric ID, linking, deep links, webhook updates и идемпотентность.
- Сейчас ничего не подключаем; для M0-06A достаточно публичных источников.

## 5. Resend

### 5.1 Подтверждено публичной документацией

- **Send Email:** `POST https://api.resend.com/emails`, `Authorization: Bearer <RESEND_API_KEY>`, `Content-Type: application/json`. Обязательные поля: `from`, `to`, `subject`; опционально `html`, `text`, `cc`, `bcc`, `reply_to`, `headers`, `tags`, `attachments`, `template`; `to` до 50 адресов; attachments до 40 MB после Base64.
- **Idempotency-Key** — заголовок для защиты от повторной отправки: ключ на запрос, TTL 24 часа, максимум 256 символов.
- **Rate limit:** по умолчанию 10 запросов/сек на team (общий для API-ключей); при превышении `429`; есть дневные/месячные квоты и `ratelimit-*`/`retry-after` заголовки. Квоты зависят от тарифа.
- **Ключи:** Resend API key показывается один раз; можно выбрать permission `Sending access` и ограничить отправку конкретным доменом; production-ключ — только в secret store.
- **Домен:** Resend отправляет только с добавленного и подтверждённого домена; рекомендуется subdomain (например, `notifications.<domain>`). Нужны DNS-записи DKIM/SPF; DMARC настраивается отдельно. До верификации домена Resend допускает ограниченный тестовый режим (`onboarding@resend.dev` на адреса аккаунта/тестовые адреса), но это не production-отправка.
- Есть SDK, CLI, webhooks, logs, suppression list, метрики доставки.

### 5.2 Unknowns / M0-06B

- Тестовый API key; аккаунт есть, ключ пока не берём.
- Домен/subdomain и DNS-доступы; домен будет выбран позже.
- Фактические DNS-записи SPF/DKIM/DMARC, регион отправки, From/subdomain, тестовая доставка и bounce/complaint.
- Шаблоны magic link/кода, TTL/одноразовость, подпись/ссылка; нужны ли Resend webhooks.
- Проверить `Sending access` + domain restriction; не использовать production-ключ.

## 6. Матрица тестовых доступов для M0-06B

| Провайдер | Что нужно | Текущий статус |
|---|---|---|
| CYV | Ключ с нужными scopes, дата старта/истечения 2-месячного окна, тестовый пользователь, доступ к email для delete-кода | Доступ будет предоставлен владельцем по мере реальной необходимости; окно 2 месяца начнётся с момента предоставления; даты старта сейчас нет; ключ не используем |
| Lava | Тестовый аккаунт, offerId, валюта/periodicity/payment method, webhook credentials, тестовый платёж | Доступа пока нет; контракт 1.24.0/v3 принят в DEC-0020 |
| Telegram | Тестовый бот, токен, Client ID/Secret, Allowed URLs, HTTPS endpoint, тестовый аккаунт | Не настроено |
| Resend | Тестовый API key, домен/subdomain, DNS SPF/DKIM/DMARC, тестовый получатель | Аккаунт есть; домен позже |

## 7. Блокеры, gating и следующий шаг

- **M0-06B остаётся пакетом M0.** M0-04/M0-05 могут начинать после M0-06A, но M0 не закрывается и M1 не стартует, пока M0-06B не закрыт (DEC-0019), если владелец отдельно не вынесет live-проверки из M0.
- **CYV:** владелец предоставит доступ, когда он реально понадобится; двухмесячное окно начнётся с момента предоставления (DEC-0021). Фиксированной даты старта нет; live-проверка должна пройти в пределах этого окна, иначе нужно продление или отдельное решение. Это не фиктивный дедлайн и не блокер для M0-04/M0-05.
- **Lava:** отсутствие тестового аккаунта/оффера — блокер M0-06B и M3. Публичный контракт 1.24.0/v3 принят в DEC-0020 и обновлён в baseline/BUILD_VS_BUY; live-проверки всё ещё нужны.
- **Telegram:** отсутствие тестового бота/Allowed URLs/HTTPS — блокер auth-тестов M0-04 и M5; для M0-06A не блокер.
- **Resend:** отсутствие домена/DNS — блокер полной проверки SPF/DKIM/DMARC и production-отправки; M0-05 может использовать ограниченный тестовый режим, но не production.
- M0-06A не делает живых вызовов и не требует ключей; M0-06B закрывает unknowns по провайдерам. До этого ни один endpoint не считается production-подтверждённым.
