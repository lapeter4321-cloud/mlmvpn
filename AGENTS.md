# mlmvpn — agent entrypoint

This file is a pointer, not a rule book. The canonical product rules are in [docs/ARCHITECTURE_BASELINE.md](<docs/ARCHITECTURE_BASELINE.md>); the process is in [docs/DEVELOPMENT_SYSTEM.md](<docs/DEVELOPMENT_SYSTEM.md>); the state is in [docs/WORKBOARD.yaml](<docs/WORKBOARD.yaml>). The map of normative documents is [docs/INDEX.md](<docs/INDEX.md>).

## Read first

1. `docs/INDEX.md` — what is normative and where each fact lives.
2. `docs/DEVELOPMENT_SYSTEM.md` — roles, work packages, review, gates.
3. `docs/WORKBOARD.yaml` — current milestone/packages and next action.
4. `docs/DECISIONS.md` — accepted decisions.
5. `docs/BUILD_VS_BUY.md` — components we take vs build.
6. Only the relevant sections of `docs/ARCHITECTURE_BASELINE.md` for the package.

Do not read the whole baseline for every task. Do not rely on chat history as state.

## Roles

- **Owner/architect:** business rules, scope, budget, legal, production access, milestone acceptance.
- **Orchestrator (root DSH session):** owns board, dependencies, contracts, assignments, review gates, integration, canonical docs; does not implement feature packages.
- **Executor (fresh subagent):** one work package; code, tests, migrations, handoff; no board/docs edits.
- **Reviewer (fresh subagent, clean context):** independent diff/test/acceptance review; no product-code edits; returns APPROVE or CHANGES_REQUESTED.

Critical packages use the same single clean-context review as all other packages (DEC-0006); criticality may increase test depth, not the number of reviewers.

## Working rules

- No package starts without `ready`, dependencies `done`, accepted decisions and DoR.
- One writer per package; shared files are changed sequentially.
- Executor commit message starts with `<package-id>:`; handoff includes commands, results, risks, unresolved.
- Next package only after review APPROVE, merge and integration checks; milestone only after owner acceptance.
- `STATUS.md` is generated; `WORKBOARD.yaml` is the source of state.
- Executors/reviewers do not write canonical docs. Only the orchestrator updates docs/board; package branches do not change `docs/*`.
- One fact — one place. Do not copy baseline rules into AGENTS, skills, prompts or board.
- No secrets in repo/logs/prompts; production ops only with owner approval; test keys for providers.
- No product code outside the current package; no silent changes to agreed business rules/API.
- Before library code, use the `livedocs` skill; for DSH changes use `dsh-doc`.

## Current state

M0 is active. M0-00 is approved; M0-01 is in progress. Product code has not started. Start from `docs/WORKBOARD.yaml`; the next package is not assumed.

## Documentation

- Normative files are only those listed in `docs/INDEX.md`.
- `docs/BACKEND_AND_DSH_RESEARCH.md` and `docs/M0_APPROVAL_BRIEF.md` are reference, not normative.
- Do not create new normative documents without the orchestrator and an INDEX entry.
