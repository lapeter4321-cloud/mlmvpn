<!-- СГЕНЕРИРОВАНО из docs/WORKBOARD.yaml командой `pnpm status:generate`. НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ. -->
# mlmvpn — STATUS

> Сгенерировано из `docs/WORKBOARD.yaml` (updated_at: 2026-12-27). Не редактировать вручную: измените board и выполните `pnpm status:generate`.

- Проект: mlmvpn
- Состояние: active
- Текущий milestone: M0 — Foundation and decisions (active)
- Пакетов: 14

## Сводка по статусам

| Статус | Пакетов |
| --- | ---: |
| backlog | 3 |
| blocked | 1 |
| ready | 0 |
| in_progress | 1 |
| in_review | 0 |
| changes_requested | 0 |
| approved | 0 |
| merged | 0 |
| done | 9 |
| Итого | 14 |

## Пакеты

| ID | Milestone | Title | Status | Зависимости | Review verdict |
| --- | --- | --- | --- | --- | --- |
| M0-00 | M0 | Owner approval of system, decisions and M0 plan | done | — | — |
| M0-01 | M0 | Repository and documentation foundation | done | M0-00 | APPROVE |
| M0-02 | M0 | Environment, CI and secrets baseline | done | M0-01 | APPROVE |
| M0-03 | M0 | Core runtime spike | done | M0-02 | APPROVE |
| M0-04 | M0 | Auth spike: official Nest auth/authorization | backlog | M0-03, M0-06A, M0-07 | — |
| M0-05 | M0 | Reliability spike: outbox, mail, BullMQ | backlog | M0-03, M0-06A | — |
| M0-06A | M0 | External contract inventory — public sources | done | M0-02 | APPROVE |
| M0-06B | M0 | External contract live access validation | blocked | M0-06A | — |
| M0-07 | M0 | P0 product and NFR decisions | done | M0-00 | — |
| M0-08 | M0 | Workboard automation and STATUS | done | M0-01 | APPROVE |
| M0-10 | M0 | Staging, secrets and deployment skeleton | backlog | M0-02, M0-07 | — |
| M0-11 | M0 | Lava 1.24 baseline alignment and access timing | done | M0-06A | APPROVE |
| M0-12 | M0 | Baseline reconciliation with DEC-0011/12/13 | done | M0-11 | APPROVE |
| M0-13 | M0 | Baseline update: Lava subscription cancellation on account deletion | in_progress | M0-12 | — |

## В работе (in_progress)

- M0-13 — Baseline update: Lava subscription cancellation on account deletion (owner: orchestrator; с 2026-12-27)

## На ревью (in_review)

- нет

## Заблокировано (blocked)

- M0-06B — External contract live access validation (причина: Ожидает: владелец предоставит CYV-доступ, когда он реально понадобится (2-месячное окно начнётся с момента предоставления); тестовый аккаунт/оффер Lava; Telegram-бот/HTTPS; домен/DNS Resend.)

## Следующие eligible пакеты

- M0-04 — Auth spike: official Nest auth/authorization (backlog; зависимости выполнены)
- M0-05 — Reliability spike: outbox, mail, BullMQ (backlog; зависимости выполнены)
- M0-10 — Staging, secrets and deployment skeleton (backlog; зависимости выполнены)
