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
