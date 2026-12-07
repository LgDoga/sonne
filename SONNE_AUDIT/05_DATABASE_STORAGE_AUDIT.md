# SONNE — Database & Storage Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Evidence method: static inspection of Rust/SQLite schema, migrations, storage modules and embedded tests through GitHub.
- Execution: no migrations, database commands, tests or runtime storage operations were executed.

## 1. Executive assessment

The persistence layer is a comparatively mature local-storage design. SQLite is the authoritative store for chats, messages, attachment references, extraction metadata, document structure, text chunks, embeddings, FTS5, summaries, archive-entry graphs, agent tasks, coverage and evidence. Physical bytes are stored separately in a content-addressed SHA-256 blob store. Import, document replacement and blob deletion use an operation journal; SQLite runs in WAL mode; long-running storage work can use independently opened worker connections; extraction and embedding workers use token-based leases.

Positive design properties confirmed in source:
- Foreign-key enforcement is explicitly enabled on the primary and worker connections.
- Schema upgrades are executed within one SQLite transaction and guarded by `PRAGMA user_version`.
- A newer unsupported schema version is rejected rather than opened as if compatible.
- SQLite is configured for WAL, `synchronous=NORMAL`, a 10-second busy timeout, memory temp storage and a 256 MiB mmap setting.
- sqlite-vec is registered as a SQLite auto-extension and checked on both primary and worker connections.
- Worker connections verify WAL mode, SQLite version >= 3.54.0 and exact schema version before use.
- Attachment versions are immutable identities linked to one blob; chat references distinguish composer drafts from sent-message references.
- FTS5 insert/update/delete triggers synchronize `chunk_search` with canonical `document_chunks`.
- Embedding writes persist canonical float32 vectors and sqlite-vec rows in the same transaction.
- Blob paths are validated against the SHA-256 identity and symlinked storage roots, prefixes and files are rejected.
- Blob cleanup checks all principal file owners before deleting metadata, and filesystem deletion is journaled so startup recovery can finish interrupted operations.
- Document extraction and embedding work use renewable processing tokens; startup recovery requeues stale claims.
- Document replacement removes old chunks, sections, assets and vector rows within a transaction; asset blob cleanup occurs after commit and is journaled for recovery.
- Archive entry extraction stores nested archives as separate extracted-document records, allowing independent indexing and browsing.

Three confirmed issues were added to the central register:
- F-013: deleting/rebuilding parent archive-entry rows does not delete the nested extracted-document records they previously referenced, leaving unreachable cached document trees and retained blobs.
- F-014: runtime permits nested archive depth up to 32, while the SQLite CHECK constraint only permits persisted depth 0–2; the third nested archive level reaches a DB constraint failure.
- F-015: embedding recovery detects missing sqlite-vec rows but its batch selector excludes chunks that already have canonical embeddings, so it cannot repair the missing vector row from the stored canonical vector.

The main limitation of this audit is that it is source-based. The tests were inspected but not run; no database was opened, no migration was executed and no crash/race scenario was reproduced.

## 2. Database initialization and schema lifecycle

### 2.1 SQLite initialization

`src-tauri/src/storage/mod.rs:1–83` registers sqlite-vec, creates the storage directories and opens `storage/sonne.db` using read/write/create/full-mutex flags. It verifies `vec_version()`, sets a 10-second busy timeout and configures:
- `PRAGMA foreign_keys = ON`
- `PRAGMA journal_mode = WAL`
- `PRAGMA synchronous = NORMAL`
- `PRAGMA temp_store = MEMORY`
- `PRAGMA mmap_size = 268435456`

It reads `PRAGMA user_version`, rejects versions newer than the application schema, and migrates older versions inside a transaction. Startup then calls filesystem-operation recovery and stale document-processing recovery before returning the Storage instance (`mod.rs:84–238`).

### 2.2 Schema versions and migration path

Current schema version is 8 (`schema.rs:1`). The migration history adds:
- v1: chats, messages, blobs, attachment records/references, extracted documents, chunks, canonical embeddings, FTS5 and storage operation journal.
- v2: document sections, chunk provenance/type/metadata, document assets and archive-entry graph; extracted-document metadata and processing fields.
- v3: sqlite-vec `document_vectors_nomic` with 768-dimensional cosine vectors.
- v4: document summaries and staged summary parts.
- v5: storage journal no longer has a foreign key to `blobs`, preserving the SHA-256 recovery identity after blob metadata deletion.
- v6: extraction processing token.
- v7: independent per-model document embedding jobs and migration of historical embedding state.
- v8: agent tasks, task steps/events, document evidence and document coverage units.

The version routing supports fresh databases and versions 1 through 7. All required migration SQL is applied in one transaction and `user_version` is advanced only before commit (`mod.rs:84–235`). The v4→v5 journal-table rebuild intentionally removes the blob foreign key so the journal can retain the hash needed for filesystem recovery (`schema.rs:327–365`).

### 2.3 Migration risk / verification

The migration code is explicit and transactional, and a focused v7→v8 migration test verifies creation and basic use of task/evidence/coverage tables (`schema.rs`, `orchestration_migration_tests`). Storage initialization tests also inspect the final schema version, sqlite-vec availability and vector table behavior (`mod.rs`, `sqlite_vec_integration_tests`).

NOT VERIFIED:
- Running the full migration chain against representative real v1–v7 database snapshots.
- Upgrade behavior with populated legacy data, malformed historical rows, large databases and interrupted upgrades.
- Backup/restore behavior around schema migration.
- Compatibility across all supported SQLite builds/platforms.
- Actual rollback behavior under disk-full, I/O errors and process termination.

No migration was run during this audit.

## 3. Table and relationship inventory

The current schema contains these principal domains:

| Domain | Tables | Main lifecycle / relationships |
|---|---|---|
| Conversations | `chats`, `messages` | Messages cascade with chat; task message references become NULL if message is removed |
| Physical storage | `blobs`, `storage_operations`, `storage_metadata` | SHA-256 keyed physical blobs; operation journal retains filesystem intent |
| Attachments | `attachments`, `attachment_versions`, `attachment_references` | Immutable versions point to blobs; references connect versions to chat drafts or messages |
| Extraction | `extracted_documents`, `document_sections`, `document_chunks`, `document_assets` | Document owns sections/chunks/assets; chunk FTS triggers; asset blobs reference physical storage |
| Semantic search | `embeddings`, `document_vectors_nomic`, `document_embedding_jobs` | Canonical model-specific vector BLOBs plus sqlite-vec index and independent job state |
| Full-text search | `chunk_search` | FTS5 virtual table synchronized from document chunks by triggers |
| Archives | `archive_entries` | Parent archive document owns entry rows; entries can point to extracted nested documents |
| Summaries | `document_summaries`, `document_summary_parts` | Summary and staged parts cascade with extracted document |
| Agent persistence | `agent_tasks`, `agent_task_steps`, `agent_task_events` | Chat-owned task, steps/events cascade with task |
| Evidence / coverage | `document_evidence`, `document_coverage_units` | Evidence tied to extracted document and source blobs; coverage units tied to task/document/evidence |

Important deletion policies:
- Chat deletion cascades messages, references and chat-owned tasks.
- Attachment versions are RESTRICTed from deletion while a reference points to them.
- Extracted documents cascade their sections/chunks/assets/summaries/summary parts/embedding jobs/evidence/coverage units.
- Chunks cascade canonical embeddings.
- Archive entries cascade with their parent document and with parent entry rows; their nested document pointer is `ON DELETE SET NULL`, not ownership cascade.
- Evidence source and asset blob references are `ON DELETE RESTRICT`.
- Storage journal blob hash is intentionally not a foreign key after v5.

The schema does not enforce that an attachment reference's `chat_id` equals the chat of its optional `message_id` through a composite foreign key. The helper `add_attachment_reference_in_transaction` validates the chat and purpose/message shape in application code (`attachments.rs:140–180` onward). Direct SQL writers would need to preserve that invariant. This is recorded as an architectural observation, not a confirmed exploitable bug in the inspected command paths.

## 4. Indexes, FTS5 and vector search

### 4.1 Relational indexes

Indexes cover message chronology, attachment blob/reference lookups, document chunks by document/ordinal and section, document sections by document/parent, document assets by document, archive entries by document/parent, storage journal state, summary status/parts, embedding job status, agent task status/chat, step lease/status, event chronology, evidence by document/task and coverage by task/document.

The inspected schema does not define a broad set of redundant secondary indexes. Query-plan performance on production-sized data was not benchmarked.

### 4.2 FTS5 synchronization

`chunk_search` is an FTS5 virtual table with `unicode61 remove_diacritics 2`. Three triggers maintain it:
- `document_chunks_ai`: inserts the chunk ID and content after canonical chunk insertion.
- `document_chunks_ad`: deletes its FTS row after canonical chunk deletion.
- `document_chunks_au`: deletes and reinserts the FTS row after content updates.

Because the trigger operations occur in the same SQLite statement/transaction as the canonical row mutation, ordinary insert/update/delete paths remain atomic at the database level. No explicit FTS rebuild or `integrity-check` command was found in the inspected storage initialization path. A recovery/diagnostic path for externally corrupted FTS shadow tables is therefore NOT VERIFIED.

### 4.3 Canonical embeddings and sqlite-vec

Canonical embeddings are stored in `embeddings` as float32 byte blobs keyed by (chunk_id, model_name). The vector index is a separate sqlite-vec virtual table. `save_document_embedding_batch` validates vector dimension, finite values, unique chunk IDs and ownership; it upserts both canonical and vec0 rows inside one transaction (`processing.rs:2958–3075`). Finalization checks that every document chunk has both a canonical embedding and a vector row (`processing.rs:3077–3155`).

Unlike FTS5, no SQL triggers synchronize canonical embeddings with sqlite-vec. The application explicitly dual-writes and explicitly deletes vector rows when replacing chunks. This is workable but means every future mutation path must preserve both representations.

A recovery inconsistency exists and is registered as F-015. The completed-job integrity check reopens a job if either canonical embedding or vec0 row is missing (`processing.rs:2687–2731`). However, the batch selector only returns chunks missing a canonical embedding (`processing.rs:2908–2955`). A chunk with a valid canonical vector and missing vec0 row is therefore excluded from repair; finalization still rejects the incomplete index. The existing test around `processing.rs:3655–3705` proves that such a job is reopened, but does not test successful restoration.

## 5. Blob store and content-addressed identity

### 5.1 Blob write path

`blobs.rs:253–528` writes input streams to a UUID temporary file using bounded buffers, enforces a size limit, hashes bytes with SHA-256, syncs the temporary file, then checks whether the hash already exists. Valid duplicates reuse the existing physical blob; invalid/missing existing targets are repaired from the new temporary bytes. New content is moved into `blobs/<first-two-hash-chars>/<sha256>.blob`. The blob metadata and completed journal state are committed in a SQLite transaction after the physical file is ready.

The code checks existing target file type and content hash, and avoids following symlinks. The relative path parser requires exactly the expected three path components and checks that the directory prefix matches the hash (`blobs.rs:90–250`).

### 5.2 Reference-aware cleanup

`delete_unreferenced_blob` checks for references from attachment versions, document assets, archive entries and extracted documents before deleting blob metadata (`blobs.rs:530–642`). The deletion is journaled and the physical file is removed only after the metadata transaction commits. If the process exits between the database commit and physical deletion, startup recovery can finish the deletion.

The chat deletion path gathers attachment blob candidates, deletes chat rows and unreferenced versions, checks all four primary blob-owner tables, journals eligible blob deletions in the same transaction, then removes physical files after commit (`records.rs:519–670`).

### 5.3 Reconciliation

`reconciliation.rs` implements a read-only reconciliation report that scans registered blob rows, validates their canonical relative paths, checks symlinks, hashes physical files, compares sizes, identifies missing files and scans the blob tree for unregistered files. It reports orphan files, missing files, invalid paths, hash/size mismatches and scan errors. This is diagnostic only; no automatic destructive reconciliation was performed or invoked in this audit.

### 5.4 Durability and crash recovery

The operation journal records blob writes, deletes, imports and document asset batches. Startup recovery processes interrupted states (`PENDING`, `PROCESSING`, `VERIFYING`, `COMMITTING`) and failed batch operations. It validates temp/target paths and hashes before cleanup, preserves referenced blobs, and uses child blob journals to recover a crash that occurred after a child blob operation completed but before the parent import journal recorded its hash (`blobs.rs:700–1205`).

This is a strong recovery design, but actual power-loss durability and filesystem semantics on APFS/Windows were not exercised. Blob directory fsync behavior after rename is NOT VERIFIED; the code syncs file contents before rename, but this static review did not establish parent-directory metadata durability on every target filesystem.

## 6. Attachment lifecycle and chat deletion

Attachment creation validates a non-empty filename and an existing blob, computes the next version number within a transaction, inserts a new immutable version and updates the parent attachment timestamp (`attachments.rs:49–137`). References validate purpose and message ID pairing, chat existence and position. Composer references are promoted to message references as part of `start_turn`; rewinding a user message restores its attachment references to composer state before truncating later messages (`records.rs:95–225`).

Removing one reference deletes the reference, checks whether the version remains referenced, removes the version only when unshared, removes an empty attachment row, commits, then attempts blob cleanup (`attachments.rs:405–490`). Chat deletion similarly removes all chat-owned references and only removes versions that have no remaining references (`records.rs:519–670`).

The design correctly distinguishes a logical attachment from its immutable versions and physical content. Deduplication is at the blob layer, so different attachments/versions can share the same physical bytes without sharing attachment identity.

NOT VERIFIED: behavior with concurrent import/removal across multiple app processes, crash between attachment transaction commit and blob cleanup, and full lifecycle semantics when the same version is referenced by several chats/messages.

## 7. Confirmed findings

### F-013 — Re-indexing or deleting a parent archive leaves nested extracted-document trees orphaned

- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed lifecycle mismatch; storage accumulation not runtime-measured
- **Affected files and lines:** `src-tauri/src/storage/schema.rs:263–284`; `src-tauri/src/storage/archive.rs:157–219`, `417–462`.
- **Evidence:** `archive_entries.document_id` and `archive_entries.parent_id` cascade, but `nested_document_id` references `extracted_documents` with `ON DELETE SET NULL`. Re-indexing the same archive calls `DELETE FROM archive_entries WHERE document_id = ?1` after resolving/reusing the root archive document. The deleted entry rows no longer reference their nested documents; those nested extracted-document rows and their sections/chunks/assets/embeddings/summaries remain.
- **Mechanism:** Nested archive documents are separately cached with an extractor version derived from the parent entry ID. Rebuilding entries creates new parent-entry IDs and therefore new nested-document identities. The previous nested records are no longer reachable through the root archive tree but continue to own blob references.
- **Root cause:** Runtime treats nested archive documents as children owned by archive entries, while schema models the nested-document relation as a nullable pointer with `SET NULL`; re-index cleanup deletes entry rows without pruning unowned nested document graphs.
- **Impact:** Repeated re-indexing can accumulate unreachable nested extracted documents and retained blobs. The root archive browser exposes only the current tree, while old cache data remains allocated.
- **Trigger:** Re-index an archive containing one or more nested archives, or delete a root archive document with nested document rows.
- **Recommended direction:** Define explicit ownership/reuse semantics for nested archive records. Collect old nested IDs before deleting entry rows; delete only those no longer referenced by another parent entry or task/evidence relationship, then perform normal reference-aware blob cleanup. Consider stable nested identities independent of ephemeral parent-entry IDs.
- **Acceptance criteria:** Repeated re-index of the same nested archive does not grow the count of unreachable nested documents; deleting a parent removes only nested documents without another owner; every retained blob has a live documented owner.
- **Related stages:** 9 performance/storage growth; 11 archive fixtures; 13 integration.

### F-014 — Archive nesting limit in code (32) exceeds SQLite nested_depth constraint (2)

- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed cross-layer constraint mismatch; third-level fixture not executed
- **Affected files and lines:** `src-tauri/src/storage/schema.rs:263–284`; `src-tauri/src/storage/archive.rs:16–20`, `273–302`, `417–462`.
- **Evidence:** Runtime declares `MAX_NESTED_ARCHIVE_DEPTH = 32`, and `process_nested` calls nested processing with `depth + 1`. Every archive entry stores the runtime depth. The schema permits only `nested_depth BETWEEN 0 AND 2`.
- **Mechanism:** The root archive's entries are depth 0; entries inside its first nested archive are depth 1; entries inside a second nested archive are depth 2. A third nested archive document is entered at depth 3, and its first entry insert violates the schema CHECK constraint. The runtime depth guard still considers this level allowed.
- **Root cause:** The runtime depth policy and persistent schema constraint were not kept aligned.
- **Impact:** Nested archives deeper than two nested levels fail during entry persistence even though the runtime limit advertises a much greater supported depth. The nested branch becomes failed/partial rather than reaching the intended limit.
- **Trigger:** A supported archive containing a nested archive chain deep enough to persist an entry at depth 3 or above.
- **Recommended direction:** Align runtime and schema depth policy in one place, including a migration if the persistent limit changes; return an explicit depth-limit diagnostic.
- **Acceptance criteria:** Runtime and schema accept the same maximum; fixtures at depth 2, 3, configured maximum and maximum+1 have deterministic outcomes without unexpected CHECK failures.
- **Related stages:** 11 archive regression fixtures; 13 archive integration.

### F-015 — Missing sqlite-vec rows are detected but embedding batch retrieval skips their existing canonical embeddings

- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed control-flow mismatch; runtime corruption not injected
- **Affected files and lines:** `src-tauri/src/storage/processing.rs:2687–2731`, `2908–2955`, `2958–3075`, `3117–3140`; test around `3655–3705`.
- **Evidence:** The integrity check reopens a completed embedding job if any chunk lacks a canonical embedding, has wrong dimensions, or lacks a vec0 row. The subsequent batch query returns only chunks for which no canonical embedding exists for the model. A chunk with a canonical embedding but no vec0 row is excluded. The save command writes both records together; finalization requires chunk, embedding and vec0 counts to match. Existing tests assert that missing vec0 state reopens/claims a job but do not prove it can be repaired.
- **Mechanism:** The job returns to pending/processing, but the embedding worker receives no work for the affected chunk because the canonical embedding row already exists. The missing vec0 record remains absent, so finalization fails the count invariant.
- **Root cause:** Recovery detects inconsistency across both representations, but the work selector only handles missing canonical embeddings and has no rebuild-from-canonical-vector branch.
- **Impact:** The semantic index cannot self-heal this split state through the normal batch API; vector retrieval remains incomplete for affected chunks and retries cannot make progress. FTS5 remains available.
- **Trigger:** A completed document has a canonical `embeddings` row but its corresponding `document_vectors_nomic` row is missing.
- **Recommended direction:** Add a repair path that validates the persisted float32 canonical vector and inserts the missing vec0 row under the active job claim, or return a batch contract that distinguishes embedding generation from vector-index restoration.
- **Acceptance criteria:** A missing vec0 row is restored without another Ollama embedding request; finalization succeeds only after both representations exist for every chunk; a regression test covers the exact split state.
- **Related stages:** 6 AI/embedding flow; 9 recovery/performance; 11 consistency tests; 13 retrieval integration.

## 8. Tests and evidence reviewed

Tests inspected (not executed):
- `src-tauri/src/storage/mod.rs`: SQLite version gate tests; sqlite-vec initialization/vector-search integration tests; schema version and table checks.
- `src-tauri/src/storage/schema.rs`: v7→v8 task/evidence/coverage migration test.
- `src-tauri/src/storage/processing.rs`: document/embedding claim concurrency tests; stale lease recovery; missing canonical/vector coverage reopening; attachment search scoping; document asset rollback preservation; summary persistence.
- `src-tauri/src/storage/blobs.rs`: storage directory and symlink/path-safety tests; document asset batch journal parsing and recovery helper tests.
- `src-tauri/src/storage/reconciliation.rs`: blob path identity, orphan/missing/hash/size/symlink reconciliation tests.
- `src-tauri/src/storage/records.rs`: chat deletion and attachment cleanup behavior tests are present in the module; not executed.
- `src-tauri/src/storage/import.rs`: import journal and atomic attachment commit paths were inspected; no test suite run.

The test sources show meaningful coverage for several failure modes, but test existence is not evidence that the current commit passes. In particular, the existing missing-vector test stops after proving the job is claimed and does not execute the subsequent batch selector/finalization sequence.

## 9. Additional observations and NOT VERIFIED items

1. **No FTS repair command identified:** FTS triggers cover ordinary writes, but an explicit FTS integrity check/rebuild path was not established in the inspected initialization and recovery flow.
2. **No sqlite-vec triggers:** vector consistency relies on application dual-write/delete logic. All future chunk/vector mutation paths must preserve that contract.
3. **SQLite WAL concurrency:** the main connection is protected by a Rust mutex; worker connections use FULL_MUTEX, WAL and 10-second busy timeout. SQLite still serializes writers. Lock contention, busy timeout frequency and checkpoint behavior were not measured.
4. **SQLite minimum version:** worker connections require SQLite >= 3.54.0. The exact SQLite version shipped by each macOS/Windows release artifact was not verified in this stage.
5. **Blob directory durability:** blob bytes are synced before rename; parent-directory fsync after rename was not identified. Power-loss behavior on APFS/NTFS is NOT VERIFIED.
6. **Reconciliation integration:** the reconciliation module can report physical/database divergence, but whether it is exposed as an operational diagnostic or run automatically in the product lifecycle was not established.
7. **Archive indexing transactionality:** archive entry and nested-document writes occur through multiple storage calls rather than one encompassing transaction. Error states are written, but interruption at every individual write boundary needs crash-injection testing. F-013/F-014 cover concrete lifecycle/schema mismatches.
8. **Agent evidence retention:** evidence rows retain source blob references with RESTRICT semantics and are linked to extracted documents. Task deletion nulls the task pointer rather than deleting evidence while the source document remains. This appears intentional for evidence provenance; long-term retention/cleanup policy is NOT VERIFIED.
9. **Attachment cross-column integrity:** message/chat ownership is validated by application helpers rather than a composite database constraint. Direct SQL or future write paths must preserve the invariant.
10. **Full migration compatibility:** no real historical database snapshots were available to execute the migration chain in this read-only stage.
11. **No runtime diagnostics:** no `PRAGMA integrity_check`, `foreign_key_check`, FTS integrity command, sqlite-vec row-count scan, reconciliation run or disk-failure simulation was executed.
12. **No user database access:** no personal Sonne database, blob store or index was opened or modified.

## 10. Stage 5 conclusion

The database/storage foundation has sound core patterns: transactional schema migration, WAL, FK enforcement, immutable attachment versions, SHA-256 CAS storage, explicit journal recovery, FTS triggers, transactional canonical/vector writes, document processing leases and rollback-aware asset replacement. No evidence supports rewriting SQLite or the storage layer wholesale.

The confirmed issues are localized but meaningful:
- nested archive document ownership is incomplete and can leak unreachable cached data (F-013);
- archive runtime and schema depth limits disagree (F-014);
- embedding recovery cannot rebuild a missing sqlite-vec row when the canonical vector is present (F-015).

The next audit stage is **Stage 6 — AI and Ollama Integration**. Trace all model calls and embedding calls, request/stream lifecycle, routing, timeouts, cancellation, retries, context limits, concurrent model use and the frontend-to-Rust embedding workflow. Specifically carry F-015 into Stage 6 to inspect how the embedding worker responds when the backend returns an empty batch while finalization remains incomplete. Revalidate F-013/F-014 only if cross-system evidence changes their scope.
