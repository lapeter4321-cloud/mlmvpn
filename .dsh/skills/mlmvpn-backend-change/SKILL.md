---
name: mlmvpn-backend-change
description: Procedure for a backend work package in mlmvpn: scope, invariants, tests, handoff and independent review. Use before any backend edit or review.
whenToUse: Before a backend code/test/migration change or a backend review in mlmvpn.
---

# Backend change — procedure

## Before editing

1. Read the package in `docs/WORKBOARD.yaml`; confirm it is `ready`/`in_progress`, its `depends_on` are done and the scope is clear.
2. Read the relevant sections of `docs/ARCHITECTURE_BASELINE.md`, the accepted decisions in `docs/DECISIONS.md`, and the component choice in `docs/BUILD_VS_BUY.md`.
3. Do not start product code outside the package; do not change accepted business rules or API silently.
4. Executor: work on branch `wp/<id>` (or the orchestrator-provided worktree); update only `write_scope`; do not edit canonical docs or the board.

## Implementation guardrails

- PostgreSQL is the source of truth; Valkey is queue/rate-limit/cache, not business state.
- Use `@nestjs/outbox` for transactional messages; do not write a second outbox/inbox.
- Idempotency and unknown-state rules come from the baseline and the package acceptance; do not invent provider endpoints, payloads or retry semantics.
- No blind retry of write commands after timeout; preserve command/intent before the external call.
- Migrations are checked with a dry run; constraints/invariants belong in the database where possible.
- Use `livedocs` for library APIs; do not rely on memory for current versions/signatures.

## Tests and handoff

- Run the commands in the package acceptance/tests, not just a subset.
- Commit message starts with `<package-id>:` and summarises the result.
- Handoff: changed files, commands and results, test evidence, risks, unresolved items, what was deliberately left out of scope.
- Do not write a separate handoff document; the orchestrator records the evidence in the board.
- Reviewer gets the exact commit, runs tests independently, checks diff/acceptance and returns APPROVE or CHANGES_REQUESTED.

## Boundary

M0 is preparation; no product code until the relevant package is approved. If the package requires a decision, stop and let the orchestrator create/route a decision package.
