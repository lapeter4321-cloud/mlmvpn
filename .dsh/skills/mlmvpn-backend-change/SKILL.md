---
name: mlmvpn-backend-change
description: "Procedure for one backend work package: read the package contract, edit only its scope, run its checks, commit and hand off for review."
whenToUse: "Before any backend code, test or migration change, or a backend review."
---

# Backend change — procedure

1. Read the package in `docs/WORKBOARD.yaml`: status, dependencies, `write_scope`, acceptance and tests. Stop if it is not ready or its dependencies are not done.
2. Read the package inputs (relevant baseline sections, decisions, component choices) and the applicable project skills. Do not restate or change business rules.
3. Work in the orchestrator-provided branch/worktree; touch only `write_scope`. Do not edit the board or canonical docs.
4. Run the package acceptance/tests and the migration checks the package requires. Use `livedocs` for external library APIs.
5. Commit with a message starting `<package-id>:`. Handoff: files, commands and results, evidence, risks, unresolved items. Do not create a handoff document.
6. Stop after handoff; the reviewer decides whether the package is approved.
