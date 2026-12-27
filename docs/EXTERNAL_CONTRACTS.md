# Внешние контракты — M0-06A

**Статус:** публичный инвентарь M0-06A; не нормативный документ; live-проверки и тестовые доступы — M0-06B.
**Дата снимка:** 2026-12-27.
**Правило:** здесь только публичные источники и явно помеченные unknowns. Ни один endpoint не считается production-контрактом без подтверждения в M0-06B и интеграционного теста. Секреты и ключи в документ не попадают.

## 1. Источники

- **CYV:** [Partner API (official)](https://createyourvpn.com/academy/partner-api), [публичная Postman-коллекция](https://documenter.getpostman.com/view/57492368/2sBYAq1Dvf#efb24ad1-da9c-442c-9855-e9b4baf27cb9), локальные снимки [api CYV.md](<C:/mlmvpn/api CYV.md>) и [api CYV (2).md](<C:/mlmvpn/api CYV (2).md>).
- **Lava:** официальная документация Lava.top Public API (OpenAPI 3.0.3, версия 1.23.8), [developers.lava.top](https://developers.lava.top/en), [gate.lava.top/docs](https://gate.lava.top/docs); подробности в [ARCHITECTURE_BASELINE.md](<C:/mlmvpn/docs/ARCHITECTURE_BASELINE.md>) §8.
- **Telegram:** [Log In With Telegram (OIDC)](https://core.telegram.org/bots/telegram-login), [Bot API](https://core.telegram.org/bots/api).
- **Resend:** [документация](https://resend.com/docs), [Add and verify a domain](https://resend.com/docs/add-a-domain), [Create an API key](https://resend.com/docs/create-an-api-key).

## 2. CYV

### 2.1 Подтверждено публичными источниками

- Base URL: `https://api.createyourvpn.com/api/v1/partner-api`.
- Авторизация: `Authorization: Bearer <key>` или `X-API-Key`. Ключ только server-to-server; браузерные заголовки дают `403 browser_forbidden`.
- Scopes: `config:read`, `users:read`, `users:write`; ключ на тарифе Max, до 5 активных ключей, срок действия 30/90/365 дней или бессрочно.
- Лимиты: 120 запросов/мин на ключ; отдельно 10 запросов/мин на `GET /users`; `429 rate_limited` + `Retry-After`.
- Публичные операции: `GET /me`; чтение/создание/обновление пользователей; `POST /users/{id}/grant`; `POST /users/{id}/subscription/rotate`; удаление через `POST /users/{id}/delete/request` + код в `CYV-Confirmation-Code`; `DELETE /users/{id}`.
- `POST /users` создаёт пользователя с уже истёкшим сроком; доступ появляется после `grant` или при `activate: true`.
- `Idempotency-Key` требуется для grant, rotate, delete; публичная страница также упоминает корректировку баланса. Ключ хранится 24 часа; повтор с тем же ключом возвращает сохранённый результат.
- Ошибки имеют стабильный `error.code`; `402 max_required` при отсутствии активного Max, `403 forbidden_scope`, `409 conflict`, `429 rate_limited`.
- `users:write` включает изменение баланса и удаление по коду из email; email клиента — часть сценария удаления.

### 2.2 Unknowns / что проверить в M0-06B

- Точный срок и дата истечения выданного нам доступа (владелец сообщил: 2 месяца с даты старта; дата старта не зафиксирована).
- Фактические scopes и лимиты именно нашего ключа (`GET /me`, `key.scopes`, `key.rateLimitPerMinute`).
- Публичные источники расходятся по числу операций с обязательным `Idempotency-Key` (3 или 4, включая баланс); проверить на тестовом ключе.
- Точная механика trial: `activate:true`, срок 5 дней, событие/поле подтверждения активации, способ отключения доступа.
- Семантика `grant`: назначение плана, повторный grant, продление и перекрытие сроков.
- `POST /users`: поддержка `Idempotency-Key`, уникальность email, поведение при повторном создании и поиск после timeout.
- Точные схемы subscription и subscription link; rotate/delete/device limits/статусы.
- Наличие и контракт CYV webhook (если будем использовать).
- Нужны тестовые данные: ключ с `config:read/users:read/users:write`, тестовый пользователь, доступ к email для delete-кода.

## 3. Lava

### 3.1 Подтверждено публичной документацией

- Создание invoice: `POST /api/v3/invoice`; чтение созданного invoice: `GET /api/v2/invoices/{id}`; список invoice: `GET /api/v2/invoices`; подписка: `GET /api/v1/subscriptions/{id}`; продажи: `GET /api/v1/sales/{productId}`.
- Авторизация API: `X-Api-Key`.
- Поля `CreateInvoiceV3Request`: `email`, `offerId`, `currency`, `paymentProvider`, `paymentMethod`, `buyerLanguage`, `periodicity`, `clientUtm`, `amount`, `promoCode`, `fullName`, `walletId`, return URLs.
- Webhook-события: `payment.success`, `payment.failed`, `subscription.recurring.payment.success`, `subscription.recurring.payment.failed`, `subscription.cancelled`, `refund.success`, `chargeback.initiated`.
- Для платежных событий есть `contractId` и `parentContractId`; recurring-события связываются с подпиской через `parentContractId`.
- Webhook-аутентификация: HTTP Basic или `X-Api-Key`; конкретный вариант и credentials настраиваются в Lava.

### 3.2 Unknowns / что проверить в M0-06B

- Нет тестового аккаунта/оффера Lava; тестовый offer, `offerId`, валюта, `periodicity`, payment provider/method не подтверждены.
- Точные webhook credentials, подпись, IP allowlist, ротация секретов; фактический ACK/retry/timeout.
- Стабильный event ID для отдельных event types; полные payloads refund/chargeback.
- Доступность API инициирования возврата; фактическая схема `GET /api/v2/invoices/{id}` для V3-контракта.
- Фактические recurring, failed renewal, cancellation и сдвиг даты после ручной оплаты.
- Реальный тестовый платёж и получение webhook на публичный HTTPS endpoint.

## 4. Telegram

### 4.1 Подтверждено публичной документацией

- Telegram Login поддерживает **OpenID Connect** (Authorization Code Flow, PKCE рекомендуется) и Telegram Login library.
- Нужен Telegram-бот; в @BotFather → Login Widget регистрируются **Allowed URLs** (origin сайта и redirect URI), выдаются **Client ID** и **Client Secret**.
- OIDC discovery: `https://oauth.telegram.org/.well-known/openid-configuration`; authorization: `https://oauth.telegram.org/auth`; token: `https://oauth.telegram.org/token`; JWKS: `https://oauth.telegram.org/.well-known/jwks.json`.
- Scope `openid` обязателен; доступны `profile`, `phone`, `telegram:bot_access`. `id_token` проверяется по подписи, `iss`, `aud` и `exp`.
- В `id_token` есть `sub` и числовой `id`; baseline требует хранить числовой Telegram ID отдельно от `sub`.
- Bot API webhook требует публичный HTTPS URL; локальный `localhost` для Telegram webhook не подходит.

### 4.2 Что нужно для тестов и unknowns

- **Тестовый бот** через @BotFather; имя/username; токен бота (секрет).
- **Client ID и Client Secret** из BotFather Login Widget для OIDC.
- **Allowed URLs** и redirect URI; публичный HTTPS для staging/auth callback и вебхука бота.
- Тестовый Telegram-аккаунт владельца для проверки входа; позже — тестовая операторская группа.
- Проверить: точный flow (OIDC vs библиотека), набор scopes, валидацию `id_token`/JWKS, привязку Telegram к существующему аккаунту, deep links, webhook updates и идемпотентность.
- Сейчас ничего из этого не подключаем; для M0-06A достаточно публичных источников.

## 5. Resend

### 5.1 Подтверждено публичной документацией

- Resend отправляет email только с домена, который добавлен и подтверждён в аккаунте; для доставляемости рекомендуется subdomain (например, `notifications.<domain>`).
- Нужны API key и DNS-записи для верификации домена: SPF, DKIM; DMARC настраивается в DNS и проверяется отдельно.
- После верификации домена отправка идёт с адреса этого домена/subdomain; несовпадение даёт ошибку домена.
- Resend предоставляет REST API, SDK, CLI, вебхуки и логи доставки.

### 5.2 Unknowns / что нужно

- Тестовый API key; аккаунт есть, ключ в работу пока не берём.
- Домен/subdomain и DNS-доступы; домен будет выбран позже.
- Фактические DNS-записи SPF/DKIM/DMARC, регион отправки, From-адрес, тестовая доставка и обработка bounce/complaint.
- Шаблоны писем и ссылки magic link/код; подпись/срок действия.
- Решить, нужны ли Resend webhooks для доставки/ошибок.

## 6. Матрица тестовых доступов для M0-06B

| Провайдер | Что нужно | Текущий статус |
|---|---|---|
| CYV | Ключ с нужными scopes, дата старта/истечения 2-месячного окна, тестовый пользователь, доступ к email для delete-кода | Доступ есть, но ограничен; ключ не используем |
| Lava | Тестовый аккаунт, offerId, валюта/periodicity/payment method, webhook credentials, тестовый платёж | Доступа пока нет |
| Telegram | Тестовый бот, токен, Client ID/Secret, Allowed URLs, HTTPS endpoint, тестовый аккаунт | Не настроено; нужно позже |
| Resend | Тестовый API key, домен/subdomain, DNS-записи SPF/DKIM/DMARC, тестовый получатель | Аккаунт есть; домен позже |

## 7. Блокеры и следующий шаг

- M0-06A не делает живых вызовов и не требует ключей.
- M0-06B закрывает unknowns по провайдерам; до этого ни один endpoint не считается production-подтверждённым.
- M0-06B не блокирует M0-04/M0-05; он нужен перед соответствующими adapter-этапами (CYV — M4, Lava — M3, Telegram — M5/тесты входа, Resend — тесты mail).
