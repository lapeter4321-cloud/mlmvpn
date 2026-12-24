---
name: mlmvpn-development-rules
description: Map of the mlmvpn development system: canonical documents, roles, work-package flow, review gates and current state. Use at the start of every mlmvpn session and before any change.
whenToUse: First action in an mlmvpn session, or before any change or review in this project.
---

# Development rules — map

This skill carries no product rules. They live in `docs/ARCHITECTURE_BASELINE.md` and must be read from there.

## Read in this order

1. `docs/INDEX.md` — normative documents and single source of truth.
2. `docs/DEVELOPMENT_SYSTEM.md` — roles, work packages, review and gates.
3. `docs/WORKBOARD.yaml` — current milestone and package state.
4. `docs/DECISIONS.md` — accepted decisions.
5. `docs/BUILD_VS_BUY.md` — components we take or build.
6. Relevant sections of `docs/ARCHITECTURE_BASELINE.md` for the current package.

Do not rely on chat history as state. The board is the state; `STATUS.md` is generated.

## Roles

- Owner/architect: business rules, budget, legal, production access, milestone acceptance.
- Orchestrator (root DSH): board, dependencies, assignments, review gates, integration, canonical docs. Does not implement feature packages.
- Executor (fresh subagent): one work package; code/tests/migrations; no board or docs edits.
- Reviewer (fresh subagent, clean context): independent diff/test/acceptance review; no product-code edits.

Critical packages use the same single review as all packages (DEC-0006). Criticality may increase test depth, not reviewer count.

## Working rules

- No package starts without `ready`, dependencies `done`, accepted decisions and DoR.
- One writer per package; shared files sequentially.
- Commit message starts with `<package-id>:`.
- Next package only after review APPROVE, merge and integration checks.
- Do not copy baseline rules into prompts, skills, AGENTS or board.
- No secrets in repo/logs/prompts; production ops only with owner approval.
- Use `livedocs` before writing against a third-party library API; use `dsh-doc` only for DSH itself.

## Current state

M0 is active; M0-00 is approved; M0-01 is in progress. Product code has not started. Always confirm the current package in `docs/WORKBOARD.yaml`; do not assume the next step from chat.
