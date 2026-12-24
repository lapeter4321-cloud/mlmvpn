---
name: mlmvpn-integration-verification
description: "Navigation and evidence checklist for CYV, Lava, Telegram and email work: where contracts live and what evidence the package must produce."
whenToUse: "When touching provider adapters, webhook endpoints, provider commands or reconciliation."
---

# Integration verification

1. Read the relevant parts of `docs/ARCHITECTURE_BASELINE.md` (§7–8, §12, §16), the package acceptance, and `docs/BUILD_VS_BUY.md`.
2. Use only contracts confirmed by the package's contract inventory; record unknowns as blockers instead of inventing endpoints or fields.
3. Follow the package's declared acceptance/tests and collect evidence for the failure scenarios it requires. Use test credentials; do not call production providers without owner approval.
4. Hand off commands, results and unresolved items to the orchestrator; the orchestrator records the evidence in the board. Do not create a separate document.
