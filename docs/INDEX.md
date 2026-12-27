# mlmvpn — Documentation Index

**Статус:** система утверждена владельцем 2026-12-24; M0 active; текущее состояние — в WORKBOARD.
**Дата:** 2026-12-24.
**Правило:** если документа нет в этом INDEX, он не является нормативным для разработки. Оркестратор — единственный, кто добавляет документы и меняет INDEX.

## 1. Порядок авторитета

1. Принятые решения владельца в [DECISIONS.md](<C:/mlmvpn/docs/DECISIONS.md>) (действуют только записи со статусом `accepted`; `proposed` — не действуют; новое решение может заменить baseline только через новую запись).
2. [ARCHITECTURE_BASELINE.md](<C:/mlmvpn/docs/ARCHITECTURE_BASELINE.md>) — бизнес-правила и архитектура, не изменённые принятым решением.
3. [BUILD_VS_BUY.md](<C:/mlmvpn/docs/BUILD_VS_BUY.md>) — что берём готовое, что пишем сами, в рамках принятых решений.
4. [DEVELOPMENT_SYSTEM.md](<C:/mlmvpn/docs/DEVELOPMENT_SYSTEM.md>) — как работаем: роли, board, review, гейты.
5. [WORKBOARD.yaml](<C:/mlmvpn/docs/WORKBOARD.yaml>) — единственный источник состояния работ.
6. [STATUS.md](<C:/mlmvpn/docs/STATUS.md>) — сгенерированная сводка (создана в M0-08; руками не редактируется).
7. [RUNBOOK.md](<C:/mlmvpn/docs/RUNBOOK.md>) — эксплуатация, окружение, секреты и восстановление (создан в M0-02; дополняется).

`docs/BACKEND_AND_DSH_RESEARCH.md` — исследовательский снимок; не нормативный, используется как справка.

## 2. Канонические файлы

| Файл | Состояние | Назначение |
|---|---|---|
| [INDEX.md](<C:/mlmvpn/docs/INDEX.md>) | есть | эта карта |
| [ARCHITECTURE_BASELINE.md](<C:/mlmvpn/docs/ARCHITECTURE_BASELINE.md>) | есть | каноническая копия baseline |
| [DECISIONS.md](<C:/mlmvpn/docs/DECISIONS.md>) | есть (accepted) | журнал решений |
| [BUILD_VS_BUY.md](<C:/mlmvpn/docs/BUILD_VS_BUY.md>) | есть (утверждено, DEC-0003) | карта компонентов |
| [DEVELOPMENT_SYSTEM.md](<C:/mlmvpn/docs/DEVELOPMENT_SYSTEM.md>) | есть (утверждено 2026-12-24) | процесс разработки |
| [WORKBOARD.yaml](<C:/mlmvpn/docs/WORKBOARD.yaml>) | есть (active) | состояние работ |
| [STATUS.md](<C:/mlmvpn/docs/STATUS.md>) | есть (M0-08) | генерируемая сводка |
| [RUNBOOK.md](<C:/mlmvpn/docs/RUNBOOK.md>) | есть (M0-02) | эксплуатация |
| `AGENTS.md` | есть | краткая точка входа для DSH |
| [BACKEND_AND_DSH_RESEARCH.md](<C:/mlmvpn/docs/BACKEND_AND_DSH_RESEARCH.md>) | есть | исследование, не нормативно |
| [M0_APPROVAL_BRIEF.md](<C:/mlmvpn/docs/M0_APPROVAL_BRIEF.md>) | есть | историческая сводка M0-00; не нормативна |

### 2.1. Проектные skills

- [mlmvpn-development-rules](<C:/mlmvpn/.dsh/skills/mlmvpn-development-rules/SKILL.md>) — карта чтения и текущего состояния.
- [mlmvpn-backend-change](<C:/mlmvpn/.dsh/skills/mlmvpn-backend-change/SKILL.md>) — процедура backend-изменения.
- [mlmvpn-integration-verification](<C:/mlmvpn/.dsh/skills/mlmvpn-integration-verification/SKILL.md>) — проверка CYV/Lava/Telegram/email.

Skills — навигация и процедуры, а не источник бизнес-правил; правила только в baseline.

### 2.2. Внешние справочные документы

Это входные материалы провайдеров; они не нормативны. Актуальный контракт и unknowns фиксируются в M0-06A/M0-06B.

- [EXTERNAL_CONTRACTS.md](<C:/mlmvpn/docs/EXTERNAL_CONTRACTS.md>) — публичный инвентарь M0-06A; live-проверки в M0-06B.
- [api CYV.md](<C:/mlmvpn/api CYV.md>)
- [api CYV (2).md](<C:/mlmvpn/api CYV (2).md>)

## 3. Где что искать

| Тема | Канонический источник |
|---|---|
| Бизнес-правила, trial, paid period, entitlement, рефералы, возвраты | `ARCHITECTURE_BASELINE.md` |
| Принятые технические/процессные решения | `DECISIONS.md` |
| Что покупаем/берём готовое, что пишем сами | `BUILD_VS_BUY.md` |
| Роли, пакеты, review, гейты | `DEVELOPMENT_SYSTEM.md` |
| Текущий статус, следующий пакет, блокеры | `WORKBOARD.yaml` / `STATUS.md` |
| Эксплуатация, восстановление, инциденты | `RUNBOOK.md` |
| Быстрый старт для агента | `AGENTS.md` → `INDEX.md` |

## 4. Правила документации

1. Один факт — одно место. Бизнес-правило — только baseline; решение — только DECISIONS; состояние — только board.
2. Не копировать правила в `AGENTS.md`, skills, промпты и board; только ссылки на разделы/ID.
3. Не создавать документ на каждый пакет/фичу/модуль. Пакет живёт в `WORKBOARD.yaml`.
4. `STATUS.md` генерируется; ручная правка запрещена.
5. Исполнители и ревьюеры не пишут документы; их результат фиксирует оркестратор.
6. Новый нормативный документ добавляется только через INDEX и только оркестратором.
7. Молчаливая правка baseline запрещена; изменение — через новое решение.
8. `docs/BACKEND_AND_DSH_RESEARCH.md` и прочие research/справочные файлы (включая `M0_APPROVAL_BRIEF.md`) не являются источником правил; при расхождении действуют DECISIONS/WORKBOARD.

## 5. Что будет добавлено по мере работы

- Новые записи в `DECISIONS.md` — по мере решений.

## 6. Владение

- **Владелец:** принимает решения, milestone-отчёты, бюджет/юридические вопросы.
- **Оркестратор:** ведёт INDEX, board, STATUS, DECISIONS, BUILD_VS_BUY, DEVELOPMENT_SYSTEM, RUNBOOK.
- **Исполнитель/ревьюер:** только читает канонические документы; не редактирует их.
