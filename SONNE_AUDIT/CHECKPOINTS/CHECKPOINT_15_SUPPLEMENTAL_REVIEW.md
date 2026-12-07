# CHECKPOINT 15 — Supplemental Source and Cross-Layer Review

- Date: 2026-12-07
- Audit branch: `audit/sonne-full-project-audit`
- Source branch reviewed: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Mode: read-only source review and audit-document updates; no product source changes

## Scope completed in this checkpoint

1. Re-opened the prior final summary, findings register, stage reports and source tree.
2. Reconciled 77 tracked application source/test/configuration paths against prior stage-report path references. Twenty previously unreferenced paths were opened during this supplemental review, including Agent Runtime worker/supervisor/test files, attachment storage, frontend components, utility modules, CI workflows and project policy/specification documents.
3. Traced both production Vision paths:
   - Frontend direct Vision in `src/App.tsx` and `src/ollamaClient.ts`.
   - Agent Runtime Vision in `agent-runtime/src/workers/vision.ts` and task retry orchestration in `agent-runtime/src/runtime.ts`.
4. Confirmed the per-image 120-second serial Vision request structure and the Agent Runtime whole-step retry behavior.
5. Reviewed `src/components/ArchiveBrowser.tsx` and confirmed a stale async preview race that can mismatch content and source identity.
6. Reviewed the architecture/model specification docs and confirmed material drift from current source.
7. Reviewed both CI workflows and confirmed incomplete branch/matrix coverage plus automatic Rust formatting commit/push behavior.
8. Reviewed the 414-line local Agent Runtime smoke test; it exercises real Ollama/Mastra process behavior but uses a synthetic in-memory HostBridge for planning/execution and does not ingest real documents.
9. Traced full-document Map-Reduce call loops and per-call 120-second deadlines against the App.tsx caller.
10. Updated the canonical findings register and final report.

## New findings

| ID | Severity | Status | Finding |
|---|---|---|---|
| F-032 | P2 | CONFIRMED source behavior; exact user run not reproduced | Serial 120-second Vision calls and stale whole-batch retries can accumulate long waits and duplicate work |
| F-033 | P2 | CONFIRMED source race | Archive preview can display/add stale content under another entry's source identity |
| F-034 | P3 | CONFIRMED | Architecture/model specification documents are materially stale |
| F-035 | P2 | CONFIRMED | CI does not run the complete validation matrix on the active source branch |
| F-036 | P2 | CONFIRMED | Agent Runtime CI automatically commits and pushes Rust formatting changes |
| F-037 | P2 | CONFIRMED source behavior; exact run not reproduced | Sequential multi-document Map-Reduce has per-call 120-second deadlines but no overall deadline or fine-grained progress |

## Updated inventory

- 34 canonical active findings.
- P1: 4; P2: 28; P3: 2; P0: 0 identified.
- CONFIRMED: 31; PROVISIONAL: 3 (F-006, F-010, F-031).
- Historical merged aliases remain: F-017 → F-009, F-022 → F-002, F-027 → F-010.

## Validation limitations retained

- The 12-file corpus has not been imported through the running app; it remains a future regression suite after fixes.
- The exact 600-second user failure has not been reproduced from run logs. Two plausible source-level sequences are confirmed: sequential per-image Vision calls (F-032) and sequential Map/Reduce model calls across full-document analysis (F-037). F-037 does not apply to background extraction alone; causation for the specific run remains unproven.
- No live Ollama performance/failure campaign, real Rust HostBridge + Node + SQLite document E2E, crash injection, hostile archive/frame fuzzing, packaged macOS run, Windows validation or offline network-denial test was executed.
- Existing root/Agent Runtime/Rust test results remain as recorded in the prior Stage 0 report; this checkpoint did not rerun builds or tests.

## Outcome

The prior final report and register have been updated to include the five new findings and revised totals. The source-based audit and dependency-aware roadmap are now reconciled. Runtime and release checks above remain explicit acceptance gates; they are not represented as completed.
