---
name: mlmvpn-integration-verification
description: Verification checklist for CYV, Lava, Telegram and email integrations: full contracts, idempotency, unknown outcomes, webhook replay and reconciliation. Use when touching provider adapters, webhooks, commands or reconciliation.
whenToUse: Any work on CYV/Lava/Telegram/email adapters, webhook endpoints, provider commands or reconciliation.
---

# Integration verification

## Sources

- Business and integration rules: `docs/ARCHITECTURE_BASELINE.md` sections 7–8 (CYV/Lava), 12 (Telegram/frontend), 16 (open production checks).
- Current component choices: `docs/BUILD_VS_BUY.md`.
- Public contracts: CYV Partner API docs/Postman and Lava developer portal, as recorded in the research file and package inputs.
- Do not treat an endpoint, field or guarantee as production contract until the package's contract inventory confirms it.

## Verification checklist

- Authentication/scopes/rate limits are enforced; secrets stay server-side.
- Idempotency key is stable per business event and stored before the external call; same key on retry.
- Timeout/unknown result is a state, not a failure: do not blindly repeat write commands; reconcile first.
- Webhook raw body/headers/auth are verified before ACK; raw event stored; async processing; duplicates/out-of-order handled.
- Correlation uses the provider's actual identifiers (e.g. `contractId`, `parentContractId`, external ID); no assumed universal event id.
- `desired` and `observed` provider state are separate; commands do not become applied without confirmation.
- Reconciliation covers missed/unknown events and produces an incident/alert, not a silent fix.
- Tests include duplicate delivery, retry after timeout, concurrent consumers, out-of-order events, provider error mapping and unknown-state recovery.
- Mail/Telegram sends are idempotent and go through outbox/BullMQ; provider rate limits are respected.

## Current state

M0 is preparation: the external contract inventory is M0-06; no production provider calls or adapter implementation before its gate. Use test keys only and record evidence in the board.
