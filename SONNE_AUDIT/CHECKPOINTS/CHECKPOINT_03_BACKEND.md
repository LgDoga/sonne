# CHECKPOINT 03 — Backend, Rust and Tauri Audit

- Date: 2026-12-07
- Stage: 03 — Backend, Rust and Tauri
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Audit report: `SONNE_AUDIT/03_BACKEND_AUDIT.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Files and components inspected

- `src-tauri/src/lib.rs`: Tauri setup, managed state, plugins, URI protocol and command registration.
- `src-tauri/src/storage/mod.rs`: SQLite initialization, migrations, WAL, busy timeout, worker connections and recovery entrypoints.
- `src-tauri/src/storage/commands.rs`: chat/message/attachment IPC contracts, turn creation, update, delete and rewind.
- `src-tauri/src/storage/records.rs`: transactional start-turn and update-message implementation.
- `src-tauri/src/storage/import.rs`: import gates, file validation, operation journal, worker preparation, archive indexing, atomic attachment-reference commit, import events, clipboard raw-body path.
- `src-tauri/src/storage/attachments.rs`: attachment promotion and bounded chunk reads.
- `src-tauri/src/storage/archive.rs`: archive listing and bounded chunk reads.
- `src-tauri/src/storage/processing.rs`: processing/indexing command surface, validation limits and embedding persistence paths (partial; detailed stages deferred).
- `src-tauri/src/storage/tasks.rs`: agent task, step lease, cancellation, coverage/evidence and host RPC dispatcher.
- `src-tauri/src/agent_runtime.rs`: Node process spawn, stdout/stderr readers, RPC correlation, host task scope, timeouts and Drop lifecycle.
- `agent-runtime/src/index.ts`, `protocol.ts`, `host-bridge.ts`, `runtime.ts`, `workflows/task-planning.ts`: JSONL transport, validation, command queue, host bridge, task planning/execution and cancellation polling.

## Main conclusions

- Tauri app setup initializes Storage and starts the Agent Runtime sidecar; either initialization failure prevents setup from completing.
- SQLite is configured with WAL, foreign keys, FULL_MUTEX and a 10-second busy timeout.
- Dedicated worker connections are used for long import/blob work and chunk reads; do not characterize all storage work as globally serialized merely because the primary connection is mutex-protected.
- Import uses explicit gates, journaling and a transaction for final attachment reference creation; frontend command success means scheduling/acceptance, with final state delivered through events.
- Chat turn creation and assistant message update are transactional in Rust. F-002 is specifically a frontend swallowed-error defect, not a confirmed Rust persistence implementation failure.
- Agent host RPC is allowlisted and scoped to the assigned task ID; agent steps use persistent leases and heartbeat/recovery mechanisms.
- Four Agent Runtime Tauri commands are synchronous and block waiting for sidecar responses up to 120–130 seconds.
- Rust-side execution timeout is not coupled to remote Node task cancellation; task host scope is cleared when the request returns.
- Rust checks stdout frame size only after `BufRead::lines()` has allocated the complete line.

## Findings registered

- F-008 — Agent Runtime Tauri commands synchronously block the main thread while waiting for the sidecar (P1, CONFIRMED).
- F-009 — Agent execution timeout clears task host scope without cancelling runtime execution (P1, CONFIRMED).
- F-010 — Agent Runtime stdout frame limit is checked after unbounded line allocation (P2, PROVISIONAL).
- F-006 remains PROVISIONAL: backend permits multiple picker callbacks to schedule serialized import batches; no data corruption claim was established.

Detailed evidence, mechanisms, root causes, impacts, triggers, recommendations and acceptance criteria are recorded in `SONNE_AUDIT/03_BACKEND_AUDIT.md` and the findings register.

## Tests and commands

- Remote GitHub source inspection only.
- No cargo check/test, Node tests, frontend tests, build or package command was executed.
- No Tauri WebView, sidecar, Ollama process or user SQLite database was started.
- No IPC oversized-frame, long-running task, cancellation, concurrent-import, shutdown or clipboard-memory fault injection was performed.
- No source files, dependency manifests, configuration or user data were modified.

## Unverified questions

- Runtime UI freeze duration under delayed sidecar responses (F-008).
- Exact persisted task/step state after execution exceeds the Rust 120-second wait (F-009).
- Peak allocation/exploitability for oversized stdout frames (F-010).
- Tauri raw IPC body allocation limits for clipboard image payloads.
- Reader thread shutdown/join semantics and partial spawn failure handling.
- Actual worker/main-mutex contention under worst-case embedding/evidence batches.
- Import event delivery when the frontend unmounts or switches chat.
- Archive gate ordering across every archive and deletion path.
- Full document-processing and task dispatcher correctness are not completed in this stage.

## Next stage

Stage 4 — File Intelligence System.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/03_BACKEND_AUDIT.md`. Audit the full file pipeline at pinned source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`: frontend import/attachment coordination; Rust validation and blob storage; fileReader extraction dispatch; OfficeParser, PDF.js and Tesseract integration; OCR/Vision selection and all-image asset retention; document structure/tables/metadata; chunking; embeddings; FTS5/sqlite-vec indexing; retrieval; document context assembly; citations/source mapping; AI and Agent Runtime handoff. Inspect every supported format against actual code paths and fixtures, distinguish implemented/partial/declarative/unsupported. Trace payloads and metadata end-to-end to identify information loss. Cross-check relevant commands in `src-tauri/src/storage/processing.rs`, `archive.rs`, `import.rs`, frontend `src/fileReader.ts`, `src/App.tsx`, and related helpers. Do not run destructive or mutating operations and do not modify source. Add only evidence-backed findings with the next unique IDs, update the register, create `04_FILE_INTELLIGENCE_AUDIT.md` and `CHECKPOINT_04_FILE_INTELLIGENCE.md`. Keep all writes inside `SONNE_AUDIT/` on `audit/sonne-full-project-audit`.