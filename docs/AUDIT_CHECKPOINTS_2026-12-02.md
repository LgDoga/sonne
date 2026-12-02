# Sonne audit checkpoints — 2026-12-02

## Source of truth
- Repository: `LgDoga/sonne`
- Branch: `audit/full-project-20261202`
- Base commit: `dce44eedc28f9311a22229c13228f182ee9c389c`
- Audit document: `docs/TECHNICAL_AUDIT_2026-12-02.md`
- Mode: read-only source review. No application source, tests, manifests, migrations, or CI files changed.

## Checkpoint 1 — repository inventory
- GitHub recursive tree returned `truncated=false`.
- 403 tracked blobs in 40 directories.
- Major groups: root app/config/docs, `src/`, `src-tauri/`, `agent-runtime/`, `tests/`, `benchmark/`, `public/resources/`, legacy audit/context snapshots, backup prompt files.
- Notable large artifacts: `sonne-file-pipeline-review.txt` (~392 KB), `sonne-file-system-audit.txt` (~280 KB), `sonne-current-file-system-context.txt` (~187 KB), benchmark JSON (~3.2 MB), vendored PDF.js/Tesseract assets.
- Inventory is complete at tree level; content review is not complete.

## Checkpoint 2 — files inspected in current validation pass
- Root/config: `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`.
- Frontend: `src/main.tsx`, `src/App.tsx` (initial sections; 112 KB total, further targeted review required), `src/modelRouting.ts` (initial section; full review pending), `src/ollamaClient.ts`, `src/ollamaLifecycle.ts`, `src/fileReader.ts` (initial sections; 78 KB total, full targeted review pending), `src/attachmentResolver.ts` (initial sections), `src/documentBinaryIpc.ts`, `src/documentSummaryBudget.ts`, `src/components/FilePreviewPane.tsx`, `src/components/LivePreview.tsx`, `src/components/ArchiveBrowser.tsx`, `src/components/FileAttachments.tsx` (partial).
- Rust: `src-tauri/src/lib.rs`, `src-tauri/src/agent_runtime.rs` (targeted sections), `src-tauri/src/storage/mod.rs`, `schema.rs` (partial), `import.rs` (partial), `blobs.rs` (partial), `archive.rs` (initial sections), `processing.rs` (initial sections).
- Agent Runtime: `agent-runtime/package.json`, `tsconfig.json`, `src/index.ts`, `src/runtime.ts` (targeted sections), `src/host-bridge.ts` (partial), `src/local-gateway.ts`, `src/workers/vision.ts`, `src/workflows/task-planning.ts`.
- Prior artifacts discovered by name/size and headings: `sonne-file-pipeline-review.txt` (12,185 lines), `sonne-file-system-audit.txt` (8,676 lines), `sonne-current-file-system-context.txt` (5,794 lines). They still need historical-findings extraction and reconciliation against current HEAD.

## Carry-forward register from the previous audit (not yet independently revalidated)
- Security/IPC: S1–S4.
- Agent lifecycle/runtime: R1–R8.
- Evidence/coverage: D1–D6.
- Storage/scale: ST1–ST6.
- CI/docs/repository: C1–C6.
These IDs are retained as leads, not treated as final truth until each is traced against current code and tests.

## New lead found during validation
- R9 (provisional, likely P2): IPC line-size checks occur after line-oriented readers have already allocated/read the full line. Rust uses `BufRead::lines()` then checks `line.len()`; Node uses readline's `line` event then checks `Buffer.byteLength`. Therefore the advertised 8 MiB cap does not bound peak memory used to receive a malformed/oversized frame. Rust stderr reader also has no line-size guard. Confirm exact threat model and fix options before final classification.

## Important corrections / cautions
- Do not accept previous audit statements solely because they are written there. In particular, Tauri command scheduling/threading, Mastra restart behavior, archive schema depth, evidence ownership and coverage invalidation require direct call-chain/schema/test verification.
- `FilePreviewPane.tsx` effect dependencies currently include attachment id/chat/file metadata but omit `attachmentVersionId` and `versionNumber`; this reproduces the stale-version concern ST5 at source level.
- The `src/ollamaClient.ts` FIFO lease is frontend-local. Agent Runtime Vision sends direct HTTP requests to Ollama; verify all other direct callers and document the actual scheduling boundary.
- `index.html` still contains Vite starter title/favicon and `lang="en"`; classify as polish/docs unless accessibility/product requirements elevate it.

## Remaining work
1. Reconcile all three historical audit/context artifacts; extract every past finding and status, avoid losing old work.
2. Complete frontend review file-by-file, including all remaining components and full App/fileReader/modelRouting paths.
3. Complete Rust review file-by-file, including every storage module, migration, command, path/IPC boundary and tests.
4. Complete Agent Runtime review file-by-file, including all workers, workflows, protocol, privacy/config and tests.
5. Review CI/build/package/release scripts and dependency/license/security posture.
6. Review benchmark scripts/data, vendored resources, backup/snapshot files and production inclusion.
7. Cross-trace critical scenarios and run/inspect available tests and CI evidence where possible; separate source-confirmed issues from runtime-only hypotheses.
8. Update the main audit with verified/superseded/new findings and exact evidence. No implementation changes until audit verification is complete.


## Checkpoint 3 — Rust/storage + packaging/CI follow-up
- Inspected function/command inventories in `commands.rs`, `attachments.rs`, `preview.rs`, `reconciliation.rs`, `records.rs`, `tasks.rs`; targeted source sections in `agent_runtime.rs`, `storage/mod.rs`, `schema.rs`, `archive.rs`, `tasks.rs`.
- Confirmed R1's exact cause: the four Agent Runtime Tauri commands (`health`, `probe_tool_calling`, `start_task_planning`, `execute_task`) use plain synchronous `#[tauri::command]`; unlike the many storage commands marked `#[tauri::command(async)]`, they call `recv_timeout` synchronously. This is consistent with Tauri's documented command scheduling: plain sync commands run on the main thread; `#[tauri::command(async)]` runs a sync body on the async runtime. R1 remains a confirmed issue, not a false positive. Official reference checked: https://v2.tauri.app/develop/calling-rust/ and https://docs.rs/tauri/latest/tauri/attr.command.html.
- Confirmed ST5 at source level: preview-loading effect dependency list omits `attachmentVersionId` and `versionNumber`, despite using both in the captured input.
- Confirmed C1/C2/C3 leads in current manifests/workflows: root `npm run check` does not call `npm run check --prefix agent-runtime`; Agent Runtime CI grants `contents: write` and can commit/push rustfmt changes; its branch filters omit the audit branch; dev command builds nested runtime without first installing its nested dependencies; root README does not give the nested install as mandatory first step. Need inspect GitHub workflow history/runs and exact setup UX before final priority.
- New documentation drift: `agent-runtime/README.md` calls Agent Runtime an unintegrated spike and says it is not wired to React/Tauri, while current `src-tauri/src/lib.rs` registers its health/probe/planning/execution commands and startup spawns the service. Confirmed stale docs.
- `index.html` still has Vite template title/favicon and `lang="en"`; low-priority product/accessibility cleanup candidate.
- Reconciliation remains not called by startup based on the inspected initialization path; confirm full call graph before final classification.
- Archive schema confirms `nested_depth BETWEEN 0 AND 2` while runtime constant permits 32. Need determine whether the depth field is written for all recursive descendants and whether existing migration alters this constraint; do not call it a confirmed runtime failure until tested.
- The old context/audit artifacts are historical source snapshots (not automatically a canonical findings register). They must be mined for prior changes and known findings, then compared to current source; do not blindly treat every old code excerpt as a current defect.

## Checkpoint 4 — still pending
- Finish every Rust file: full `schema.rs` migrations and table/index constraints; full `import.rs`, `blobs.rs`, `processing.rs`, `tasks.rs`; commands and tests; inspect path authorization and every IPC surface.
- Finish every frontend file and the complete 112 KB `App.tsx`, 78 KB `fileReader.ts`, 28 KB `modelRouting.ts`, 26 KB `documentSummaries.ts`; inspect all component effects, cleanup, stale async results, message persistence, attachment lifecycle, queue semantics and all invoke names.
- Finish every Agent Runtime source/test file and its workflow persistence/recovery state machine.
- Review all remaining 403 tree entries, including scripts, docs/specs, benchmark corpus, vendored binaries/licenses, prompt files, backups and snapshots; distinguish runtime assets from development-only data.
- Validate every prior finding and new candidate against source, schema, tests, docs and (where required) live macOS/Ollama behavior.
