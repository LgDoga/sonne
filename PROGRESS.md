# Sonne Progress

Updated: 2026-12-08

## Current checkpoint

| Item | Evidence | Status |
|---|---|---|
| Target branch | `fix/ollama-global-scheduler-20261208` | Verified. |
| GitHub HEAD before this documentation commit | `f284e77dfaf67b8ea9d8f94f44d27c204089b502` — `feat: add global Ollama scheduler integration` | Verified. |
| Local clone checked during documentation preparation | `HEAD` matched `origin/fix/ollama-global-scheduler-20261208`; its working tree was clean before documentation work | Verified local Git state only. |
| Audit baseline | `01672a87985bb4b9a932060cfa4ce68e39a19f9e`; full audit is in `audit/sonne-full-project-audit/SONNE_AUDIT` | Historical source audit. |
| Current runtime, package, and full regression result | No new execution was performed for this documentation-only checkpoint | Not verified. |

Historical chat notes mention successful test totals from earlier checkpoints, including root and Agent Runtime results. No attached log proves those totals on the current HEAD, so they are not used as current verification evidence.

## Roadmap status

| Roadmap stage | Current evidence-based status | Notes |
|---|---|---|
| 0 — baseline | Partial | Git branch, HEAD, status, plan, and audit sources were rechecked. Current tests and the PDF/DOCX/XLSX/PPTX end-to-end matrix were not run. |
| 1 — reliable architecture | Partial | Several remediation commits exist, including cancellation/recovery work and the shared scheduler. The F-016 heartbeat defect blocks calling the scheduler complete. Parser isolation, security/CSP, and full Stage 1 acceptance remain unverified. |
| 2 — File Engine | Implementation present in parts | The audit identifies format-routing, encoding, provenance, and unsupported-format gaps. No complete current fixture matrix was run. |
| 3 — OCR, Vision, assets | Implementation present in parts | Audit evidence records reliability, retry, provenance, and Vision integration gaps; no current end-to-end confirmation. |
| 4 — large documents | Partial / unverified | Chunking and persistence-related code exists, but performance, memory, crash recovery, and truthful completion have not been revalidated. |
| 5 — document intelligence | Partial / unverified | Evidence, FTS5, sqlite-vec, and coverage code exist; citation, source coverage, cache identity, and final-answer behavior remain open. |
| 6 — data and calculations | Unverified | There is no current proof of the required isolated, verifiable calculation workflow. |
| 7 — archives | Partial / unverified | Archive code exists; audit findings include recursive lifecycle and schema/runtime depth concerns. |
| 8 — result generation | Not verified | No evidence is recorded here that the full DOCX/XLSX/PPTX/PDF generation acceptance criterion is met. |
| 9 — final verification | Not started as a final gate | No full mixed corpus, offline, package, macOS Apple Silicon, or Windows evidence is attached to this checkpoint. |

## Post-audit implementation candidates

These commits are useful starting evidence, not completion claims:

- `c382314` — restore persisted task outputs during recovery (`F-019` candidate).
- `3c2fe34` — move Agent Runtime IPC waits off the blocking path (`F-008` candidate).
- `a616552` and `0faed29` — timeout cancellation/control event work (`F-009` candidate).
- `7688f39` — persist assistant streaming checkpoints and surface failures (`F-021` candidate).
- `3fc0b83` — expose turn and history restoration failures (`F-004` candidate).
- `7f9b02a` — reconcile workflow recovery from SQLite tasks (`F-018` candidate).
- `0d0069c` through `f284e77` — shared Ollama scheduler and its integration (`F-016`, still open).

## Next Codex task — finish F-016 heartbeat safety

Do not start a new roadmap stage before this task is complete.

**Objective:** preserve exclusive access to Ollama even when heartbeat renewal rejects, times out, or never settles.

**Allowed implementation scope:**

1. `src/ollamaClient.ts`: connect scheduler-lease loss to the active frontend request's `AbortController`; stop the heartbeat and release exactly once.
2. `agent-runtime/src/local-gateway.ts`: add an independent, bounded renewal deadline that fires safely before the 120-second lease expires; a hung renewal must cause request abort and one release, not permanently suppress future heartbeats.
3. Add frontend and Agent Runtime regression coverage for rejected and hung renewals, stream abort, and exactly-once release.
4. Add or extend Rust scheduler tests only where needed to prove a lost/expired lease cannot remain concurrently active.
5. Update this file and `AUDIT.md` only after the required checks are actually run.

**Out of scope without a new decision:** model changes, dependency changes, scheduler policy redesign, database/migration changes, unrelated refactors, and closure of other audit findings.

**Done only when:** the F-016 acceptance matrix in `TESTING.md` passes on the implementation commit and the final report records exact results. Otherwise retain the status `partially implemented / open`.

### F-016 working-tree checkpoint

Heartbeat failure and timeout handling was implemented in commit `c2f9eb4`. On macOS, `agent-runtime/node_modules/.bin/tsx --test tests/ollamaSchedulerHeartbeat.test.ts` passed 3 tests; `npm run check --prefix agent-runtime` passed 36 tests and its build; `npm run check` passed 205 root tests, frontend build, Rust formatting, 90 Rust tests and Cargo check. Ollama was reachable, but a real competing frontend/Agent/Vision smoke test was not performed: no running Sonne application or scheduler test interface was available. F-016 remains open pending that cross-process verification.

## 2026-12-09 — V2 Block 1 working-tree checkpoint

On `feat/sonne-v2` at base `0fb90d92b7e2b6765145ea0207f5a92e401d773f`, the backend chat path is implemented locally. One intermediate headless run streamed a synthetic reply from the installed Gemma through Rust and Node. The user took over further validation before the full gates. No implementation commit or push was made. See [V2 progress](docs/v2/PROGRESS.md) for the per-command results, remaining checks and desktop smoke. Historical roadmap and audit findings retain their previous status.

## V2 file engine checkpoint, 2026-12-09

Implementation present on `feat/sonne-v2`, uncommitted on `19b0d05c5c6d934e23ea017363cf10f809832197`. The additive v9 file-stage path is gated to prepared SQLite copies. Tests were written and left for user execution. The current scope, changed files, backup, commands and unresolved acceptance criteria are in [the V2 progress record](docs/v2/PROGRESS.md#block-2-implementation-handoff-2026-12-09).

2026-12-11 · Block 3.1 retrieval integrity implementation present in the uncommitted working tree based on
`27f5e9e3868d88e1f1feeb029db0f861f21adebf`. User-run validation pending. The detailed checkpoint,
backup and verification commands are in [V2 progress](docs/v2/PROGRESS.md#block-31-retrieval-integrity-and-evidence-grounding-2026-12-11).
