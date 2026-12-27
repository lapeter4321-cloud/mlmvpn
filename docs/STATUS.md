<!-- СГЕНЕРИРОВАНО из docs/WORKBOARD.yaml командой `pnpm status:generate`. НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ. -->
# mlmvpn — STATUS

> Сгенерировано из `docs/WORKBOARD.yaml` (updated_at: 2026-12-27). Не редактировать вручную: измените board и выполните `pnpm status:generate`.

- Проект: mlmvpn
- Состояние: active
- Текущий milestone: M0 — Foundation and decisions (active)
- Пакетов: 11

## Сводка по статусам

| Статус | Пакетов |
| --- | ---: |
| backlog | 4 |
| blocked | 0 |
| ready | 0 |
| in_progress | 1 |
| in_review | 0 |
| changes_requested | 0 |
| approved | 0 |
| merged | 0 |
| done | 6 |
| Итого | 11 |

## Пакеты

| ID | Milestone | Title | Status | Зависимости | Review verdict |
| --- | --- | --- | --- | --- | --- |
| M0-00 | M0 | Owner approval of system, decisions and M0 plan | done | — | — |
| M0-01 | M0 | Repository and documentation foundation | done | M0-00 | APPROVE |
| M0-02 | M0 | Environment, CI and secrets baseline | done | M0-01 | APPROVE |
| M0-03 | M0 | Core runtime spike | done | M0-02 | APPROVE |
| M0-04 | M0 | Auth spike: official Nest auth/authorization | backlog | M0-03, M0-06A, M0-07 | — |
| M0-05 | M0 | Reliability spike: outbox, mail, BullMQ | backlog | M0-03, M0-06A | — |
| M0-06A | M0 | External contract inventory — public sources | in_progress | M0-02 | — |
| M0-06B | M0 | External contract live access validation | backlog | M0-06A | — |
| M0-07 | M0 | P0 product and NFR decisions | done | M0-00 | — |
| M0-08 | M0 | Workboard automation and STATUS | done | M0-01 | APPROVE |
| M0-10 | M0 | Staging, secrets and deployment skeleton | backlog | M0-02, M0-07 | — |

## В работе (in_progress)

- M0-06A — External contract inventory — public sources (owner: orchestrator; с 2026-12-27)

## На ревью (in_review)

- нет

## Заблокировано (blocked)

- нет

## Следующие eligible пакеты

- M0-10 — Staging, secrets and deployment skeleton (backlog; зависимости выполнены)
