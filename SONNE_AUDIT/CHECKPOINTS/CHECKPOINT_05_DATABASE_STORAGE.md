# CHECKPOINT 05 — Database and Storage Audit

- Date: 2026-12-07
- Stage: 05 — Database and Storage
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Report: `SONNE_AUDIT/05_DATABASE_STORAGE_AUDIT.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Files and components inspected

- `src-tauri/src/storage/schema.rs`: schema version 8, initial schema, migrations 1→2 through 7→8, FTS5 triggers, blob/attachment/document/archive/summary/embedding/task/evidence/coverage tables and foreign-key policies.
- `src-tauri/src/storage/mod.rs`: SQLite initialization, PRAGMAs, schema upgrade transaction, sqlite-vec extension registration, worker connections, SQLite version and schema checks, startup recovery.
- `src-tauri/src/storage/blobs.rs`: blob hashing, content-addressed paths, temp-file writes, deduplication, blob repair, reference-aware deletion, journal operations, interrupted-operation recovery, child operation recovery, path/symlink validation.
- `src-tauri/src/storage/reconciliation.rs`: read-only blob/filesystem reconciliation, SHA-256/size checks, orphan/missing files and path validation.
- `src-tauri/src/storage/attachments.rs`: immutable attachment versions, composer/message references, reference removal, version cleanup and blob cleanup.
- `src-tauri/src/storage/records.rs`: atomic turn persistence, rewind behavior and chat deletion.
- `src-tauri/src/storage/import.rs`: import serialization gates, import journal, bounded streaming blob write, attachment transaction and archive indexing handoff.
- `src-tauri/src/storage/archive.rs`: archive document identity, archive-entry graph, nested archive processing, extraction blobs, archive listing and bounded reads.
- `src-tauri/src/storage/processing.rs`: extraction leases/recovery, transactional document replacement, asset batch journaling, canonical embeddings, sqlite-vec synchronization, FTS search, vector repair checks, embedding finalization and summary persistence.
- `src-tauri/src/storage/tasks.rs`: task evidence and coverage persistence; evidence references source blobs and extracted documents.
- Related test modules embedded in the above Rust files.

## Main conclusions

- SQLite schema version is 8. Schema migrations are run inside one transaction; future unsupported versions are rejected.
- Primary and worker connections enable foreign keys, use WAL and 10-second busy timeouts. Worker connections verify SQLite >= 3.54.0, sqlite-vec availability and exact schema version.
- The schema models conversations, attachment versions/references, blob registry and journal, extracted documents/sections/chunks/assets, FTS5, canonical embeddings and sqlite-vec, archive entries, summaries, agent tasks/steps/events, evidence and coverage.
- FTS5 has insert/delete/content-update triggers for canonical document chunks.
- Canonical embeddings and sqlite-vec rows are dual-written in one transaction; no automatic SQL trigger maintains the vector index.
- Blob writes stream to temp files, hash SHA-256, deduplicate by content, verify/repair existing paths and journal filesystem operations. Blob cleanup checks attachment versions, document assets, archive entries and extracted documents before removing metadata and physical bytes.
- Startup recovery handles interrupted blob writes/deletes, import batches, document-asset batches and stale extraction/embedding leases. A read-only reconciliation module can report filesystem/database divergence.
- Chat deletion and attachment-reference removal preserve shared versions/blobs and clean up only unreferenced data.
- Archive nesting is modeled through archive entry rows that reference separate nested extracted documents. The schema uses `ON DELETE SET NULL` for nested-document pointers, while re-indexing removes parent entry rows without pruning prior nested documents (F-013).
- Runtime archive depth is 32, while schema CHECK permits 0–2 (F-014).
- Embedding integrity recovery detects missing vec0 rows, but the batch selector skips chunks with existing canonical embeddings, so it cannot rebuild the secondary index row (F-015).

## Findings registered

- F-013 — Re-indexing or deleting a parent archive leaves nested extracted-document trees orphaned (P2, CONFIRMED).
- F-014 — Archive nesting limit in code (32) exceeds SQLite nested_depth constraint (2) (P2, CONFIRMED).
- F-015 — Missing sqlite-vec rows are detected but embedding batch retrieval skips their existing canonical embeddings (P2, CONFIRMED).

Detailed evidence, exact affected paths/lines, root cause, impact, trigger, recommendation and acceptance criteria are in `SONNE_AUDIT/05_DATABASE_STORAGE_AUDIT.md` and the findings register.

## Tests and commands

- GitHub source inspection only.
- Relevant Rust test code was inspected; no tests were executed.
- No migrations were executed.
- No `PRAGMA integrity_check`, `foreign_key_check`, FTS integrity/rebuild, sqlite-vec consistency scan or reconciliation run was executed.
- No real user database or blob directory was opened.
- No crash, disk-full, multi-process concurrency or power-loss simulation was performed.
- No source, dependency, configuration, database or user-data files were modified.

## Unverified questions

- Full upgrade chain against populated historical v1–v7 database snapshots.
- Actual migration rollback under interrupted process, disk-full and filesystem I/O failure.
- FTS5 shadow-table corruption detection/rebuild.
- Runtime SQLite version bundled in every packaged macOS/Windows release.
- sqlite-vec repair behavior after an actual missing-row injection.
- Query plans, WAL checkpoint behavior, write contention and timeout rates at production data volume.
- Parent-directory fsync and power-loss durability after blob rename on APFS/NTFS.
- Multi-process import/delete races and all crash windows between SQLite commits and filesystem cleanup.
- Archive re-index growth measured against a real nested archive fixture.
- Agent evidence retention and eventual cleanup policy.
- Operational exposure and scheduling of the read-only reconciliation module.

## Next stage

Stage 6 — AI and Ollama Integration.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/05_DATABASE_STORAGE_AUDIT.md`. Audit the complete AI/Ollama path at source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`: enumerate every Ollama client/request call site and determine whether all calls use the intended integration layer; inspect model discovery, model routing, model parameters, chat and embedding requests, streaming parsers, cancellation/abort, timeouts, retries, error mapping, concurrent generation, model unload/load and local memory pressure. Trace exact context assembly from chat history, document retrieval, summaries, image assets and agent handoffs through prompt-budget enforcement. Inspect the embedding worker around `src/fileReader.ts` and `src-tauri/src/storage/processing.rs:2687–3155`, explicitly carry F-015 forward: when a canonical embedding exists but sqlite-vec row is missing, determine whether the frontend worker sees an empty batch and how it reacts to failed finalization/retry. Inspect tests but do not assume they pass. Add only evidence-backed findings using the next unique IDs, update `SONNE_AUDIT/FINDINGS_REGISTER.md`, create `SONNE_AUDIT/06_AI_OLLAMA_AUDIT.md` and `SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_06_AI_OLLAMA.md`. All writes must remain exclusively under `SONNE_AUDIT/` on `audit/sonne-full-project-audit`. Do not modify source, dependencies, configs or user data; do not run migrations or destructive commands.
