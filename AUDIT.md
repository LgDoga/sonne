# Sonne Audit Ledger

Status: evidence index and revalidation ledger. This file does not replace the full audit or claim a new full audit was performed.

## Primary audit source

The canonical historical audit is [`SONNE_AUDIT`](https://github.com/LgDoga/sonne/tree/audit/sonne-full-project-audit/SONNE_AUDIT) on branch `audit/sonne-full-project-audit`, documentation HEAD `cc08a3feb90df1461de592badde50f4738fa32c9`.

Its audited source baseline was `fix/agent-coverage-integrity-20261202` at `01672a87985bb4b9a932060cfa4ce68e39a19f9e`. The primary summary, finding register, and dependency-aware remediation plan are:

- [`14_FINAL_AUDIT_SUMMARY.md`](https://github.com/LgDoga/sonne/blob/audit/sonne-full-project-audit/SONNE_AUDIT/14_FINAL_AUDIT_SUMMARY.md)
- [`FINDINGS_REGISTER.md`](https://github.com/LgDoga/sonne/blob/audit/sonne-full-project-audit/SONNE_AUDIT/FINDINGS_REGISTER.md)
- [`16_REMEDIATION_ROADMAP.md`](https://github.com/LgDoga/sonne/blob/audit/sonne-full-project-audit/SONNE_AUDIT/16_REMEDIATION_ROADMAP.md)

The audit was source-based. It explicitly did not prove packaged-app behavior, a complete test/build matrix, crash injection, local Ollama workload behavior, offline operation, hostile-file handling, or platform packaging. The original baseline is an ancestor of this branch's documentation baseline, but every finding still needs current-HEAD revalidation before closure.

## Audit inventory at the pinned audit baseline

The final audit recorded 34 canonical active findings: 4 P1, 28 P2, and 2 P3. Thirty-one were source-confirmed and three were provisional (`F-006`, `F-010`, `F-031`). There were no identified P0 findings. That is historical evidence, not a release-readiness claim.

The P1 findings were:

- `F-002` — final assistant-response persistence failure can be swallowed.
- `F-008` — Tauri waits synchronously for the Agent Runtime sidecar.
- `F-009` — Agent timeout can abandon Node work while clearing its host scope.
- `F-019` — recovered worker outputs are not restored to React.

The audit grouped the most relevant open work into validation/CI, Agent Runtime lifecycle and recovery, durable chat generation, file/storage consistency, WebView/IPC hardening, and UI/performance. The full register remains authoritative for finding detail, source locations, root cause, and acceptance criteria.

## Current branch boundary

This documentation checkpoint targets `fix/ollama-global-scheduler-20261208` at `f284e77dfaf67b8ea9d8f94f44d27c204089b502` before this documentation commit. It is later than the audit baseline. A later commit can be an implementation candidate, but does not automatically close the corresponding audit item.

| Finding or area | Later source evidence | Current documentation status |
|---|---|---|
| `F-019` recovery output | `c382314` | Implementation candidate; behavior not reverified here. |
| `F-008` main-thread wait | `3c2fe34` | Implementation candidate; responsiveness not reverified here. |
| `F-009` timeout cancellation | `a616552`, `0faed29` | Implementation candidate; acknowledged stop and host-scope lifetime not reverified here. |
| `F-021` stream checkpoints | `7688f39` | Implementation candidate; restart behavior not reverified here. |
| `F-004` restoration failures | `3fc0b83` | Implementation candidate; UI recovery behavior not reverified here. |
| `F-018` workflow recovery | `7f9b02a` | Implementation candidate; cross-system recovery not reverified here. |
| `F-016` shared inference coordination | `0d0069c`, `dc87668`, `2286e30`, `26b0ab7`, `f284e77` | Partially implemented; critical heartbeat defects remain open below. |

No row in this table is a closure decision.

## F-016 — global Ollama scheduler

The audit found that Agent Runtime and Vision calls could bypass the frontend scheduler and model lifecycle. The current branch introduces a Rust scheduler, priority queues, lease acquire/renew/release/cancel commands, frontend integration, Agent Runtime fetch integration, and unit coverage. The implementation is therefore present, but F-016 is **not closed**.

Current source inspection at `f284e77` identified these defects:

1. In `src/ollamaClient.ts`, a failed `ollama_scheduler_renew` is only logged. The active frontend HTTP request is not aborted. The scheduler may therefore expire and reassign a lease while the old request still reaches Ollama.
2. In `agent-runtime/src/local-gateway.ts`, a hung renewal keeps `renewing` true. Later heartbeat ticks are skipped and there is no independent renewal deadline. With a scheduler lease lifetime of 120 seconds, the request can continue until expiry before the Agent Runtime observes the loss.
3. Existing Agent Runtime coverage tests an immediate renewal rejection, but not a renewal promise that never settles. The frontend needs equivalent failure and hang coverage.

Required acceptance evidence is documented in `TESTING.md`. Until it exists, retain `F-016` as **partially implemented / open**.

Implementation commit `c2f9eb4` adds rejected and hung-renewal handling and regression tests for frontend and Agent Runtime. Root and Agent Runtime gates passed locally after user-authorized Rust formatting. The real cross-process competing-request smoke test has not been performed, so this is not closure evidence. See `PROGRESS.md`.

## Audit update rule

When resolving a finding, append the current commit SHA, exact test names and results, platform/environment, and remaining limitation to `PROGRESS.md`. Change the finding state in this file only after that evidence is available. Preserve the original audit branch and do not rewrite historical findings to make progress look cleaner.
