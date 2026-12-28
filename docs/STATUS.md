<!-- СГЕНЕРИРОВАНО из docs/WORKBOARD.yaml командой `pnpm status:generate`. НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ. -->
# mlmvpn — STATUS

> Сгенерировано из `docs/WORKBOARD.yaml` (updated_at: 2026-12-28). Не редактировать вручную: измените board и выполните `pnpm status:generate`.

- Проект: mlmvpn
- Состояние: active
- Текущий milestone: M3 — Billing and Lava (active)
- Пакетов: 36

## Сводка по статусам

| Статус | Пакетов |
| --- | ---: |
| backlog | 0 |
| blocked | 3 |
| ready | 0 |
| in_progress | 1 |
| in_review | 0 |
| changes_requested | 0 |
| approved | 0 |
| merged | 0 |
| done | 32 |
| Итого | 36 |

## Пакеты

| ID | Milestone | Title | Status | Зависимости | Review verdict |
| --- | --- | --- | --- | --- | --- |
| M0-00 | M0 | Owner approval of system, decisions and M0 plan | done | — | — |
| M0-01 | M0 | Repository and documentation foundation | done | M0-00 | APPROVE |
| M0-02 | M0 | Environment, CI and secrets baseline | done | M0-01 | APPROVE |
| M0-03 | M0 | Core runtime spike | done | M0-02 | APPROVE |
| M0-04 | M0 | Auth spike: official Nest auth/authorization | done | M0-03, M0-06A, M0-07 | APPROVE |
| M0-05 | M0 | Reliability spike: outbox, mail, BullMQ | done | M0-03, M0-06A | APPROVE |
| M0-06A | M0 | External contract inventory — public sources | done | M0-02 | APPROVE |
| M0-06B | M0 | External contract live access validation | blocked | M0-06A | — |
| M0-07 | M0 | P0 product and NFR decisions | done | M0-00 | — |
| M0-08 | M0 | Workboard automation and STATUS | done | M0-01 | APPROVE |
| M0-10 | M0 | Staging, secrets and deployment skeleton | done | M0-02, M0-07 | APPROVE |
| M0-11 | M0 | Lava 1.24 baseline alignment and access timing | done | M0-06A | APPROVE |
| M0-12 | M0 | Baseline reconciliation with DEC-0011/12/13 | done | M0-11 | APPROVE |
| M0-13 | M0 | Baseline update: Lava subscription cancellation on account deletion | done | M0-12 | APPROVE |
| M1-01 | M1 | User and account model: email fields, status, identities | done | M0-04, M0-07 | APPROVE |
| M1-02 | M1 | Auth production wiring: magic link/code, sessions, CSRF, mail | done | M1-01, M0-05, M0-10 | APPROVE |
| M1-03 | M1 | Telegram OIDC and explicit account linking | done | M1-02 | APPROVE |
| M1-04 | M1 | Account deletion, session revocation and identity release | done | M1-01, M1-03, M0-13 | APPROVE |
| M1-05 | M1 | Rate limiting, auth hardening and local staging smoke | done | M1-02, M1-03, M1-04 | APPROVE |
| M2-01 | M2 | Referral forest model, history and deletion cleanup | done | M1-04 | APPROVE |
| M2-02 | M2 | Referral links and explicit attach/reparent | done | M2-01 | APPROVE |
| M2-03 | M2 | Qualification engine and history with funding-fact port | done | M2-01 | APPROVE |
| M2-04 | M2 | Qualification recalculation, concurrency/property tests and staging smoke | done | M2-02, M2-03, M1-04 | APPROVE |
| M2-05 | M2 | New-account registration through referral token | done | M1-02, M1-03, M2-02 | APPROVE |
| M2-06 | M2 | M2 hardening: atomic registration, qualification backfill and cleanup | done | M2-04, M2-05 | APPROVE |
| M3-01 | M3 | Payment Ledger and billing model | done | M2-06 | APPROVE |
| M3-02 | M3 | Lava API v1.24/v3 adapter and invoice/payment creation | done | M3-01, M0-06A | APPROVE |
| M3-03 | M3 | Lava webhook v3 inbox, signature and quarantine | done | M3-01, M3-02 | APPROVE |
| M3-04 | M3 | Paid periods, subscriptions and renewals | done | M3-01, M3-02, M3-03 | APPROVE |
| M3-05 | M3 | Refunds, chargebacks, real FundingFactPort and deletion cancellation | done | M3-04, M2-04, M2-06, M1-04, M0-13 | APPROVE |
| M3-06 | M3 | Reconciliation and integration incidents | done | M3-05 | APPROVE |
| M3-07 | M3 | Lava test-mode E2E and public HTTPS staging | blocked | M3-06, M0-06B | — |
| M3-08 | M3 | M3 exit: lifecycle financial events and missed-webhook reconciliation | done | M3-06 | APPROVE |
| M3-09 | M3 | Production payment initiation and billing email | done | M3-01, M3-02, M3-04, M3-06, M3-08 | APPROVE |
| M3-10 | M3 | Automatic refund/chargeback closure | blocked | M3-07 | — |
| M3-11 | M3 | M3 hardening and M3-07 preflight | in_progress | M3-09 | — |

## В работе (in_progress)

- M3-11 — M3 hardening and M3-07 preflight (owner: orchestrator; с 2026-12-28)

## На ревью (in_review)

- нет

## Заблокировано (blocked)

- M0-06B — External contract live access validation (причина: Ожидает: владелец предоставит CYV-доступ, когда он реально понадобится (2-месячное окно начнётся с момента предоставления); тестовый аккаунт/оффер Lava; Telegram-бот/HTTPS; домен/DNS Resend; публичный HTTPS staging для внешних callback'ов (локальный M0-10 staging для этого не подходит).)
- M3-07 — Lava test-mode E2E and public HTTPS staging (причина: M0-06B is blocked: owner must provide Lava test account/offer, public HTTPS staging/callback, and the remaining live provider access. M3-07 cannot produce live evidence until then.)
- M3-10 — Automatic refund/chargeback closure (причина: No operator path by owner decision. Lava contract currently exposes only chargeback.initiated and no refund initiation API; automatic confirmed-chargeback/refund behavior must be confirmed in M3-07/M0-06B.)

## Следующие eligible пакеты

- нет
