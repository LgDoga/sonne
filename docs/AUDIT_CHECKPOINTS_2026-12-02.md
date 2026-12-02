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


## Checkpoint 5 — extended Rust storage, IPC and archive review
- Reviewed complete command registration in `src-tauri/src/lib.rs`: confirms `import_files` is exposed to the WebView along with the native-picker `import_attachments` command. `import_files(app, chat_id, paths)` accepts arbitrary caller-provided path strings and passes them directly to filesystem import; no native-picker token, canonical allowed-root check, or capability-bound path validation is present in that command. S1 is confirmed at source/IPC boundary. Exploitability depends on WebView trust/XSS and Tauri origin/capability threat model, but arbitrary local-file import is a real privilege boundary and must be constrained.
- Confirmed archive-depth mismatch is an actual reachable failure: root archive entries are stored at depth 0; nested archive entries at depth 1, etc.; `process_nested` allows recursion while depth < 32; `insert_entry` writes that depth to SQLite, whose schema CHECK is 0..2. Thus a fourth nested archive level (entry depth 3) fails insertion even though runtime advertises support up to depth 32. Previous D6 is upgraded from mismatch lead to confirmed P2 bug. Exact source: `archive.rs` 19, 429, 540–555; `schema.rs` archive_entries CHECK.
- Confirmed extraction cache retention is a policy/design gap rather than automatically a bug: `extracted_documents` is unique by blob/extractor/version and `delete_unreferenced_blob` refuses to delete a blob while an extracted document references it; FK `extracted_documents.blob_sha256 ON DELETE CASCADE` only runs after the blob row is deleted. This deliberately retains extracted documents and chunks, but no retention/GC policy has been demonstrated. ST1 should be labelled policy/scale risk, not unconditional deletion defect.
- Confirmed startup runs `blobs::recover_interrupted_operations` and `processing::recover_interrupted_document_processing`; reconciliation scan is not called in the inspected startup path. ST2 remains a maintenance/observability gap, not proof of corrupted storage.
- Confirmed processing API enforces exact chat/reference/version and message ownership for message-context and asset reads; this narrows some broad asset-access concerns. Shared blob/document cache means byte-identical uploads intentionally share extraction results.
- New review lead R10 (provisional P2): `recover_interrupted_document_processing` treats any stale extraction with `detected_format IS NOT NULL` and at least one chunk as completed, without validating section completeness, expected inventory, or whether the interrupted parser had fully committed all sections/chunks. Need test interruption points and transaction boundaries before classification.
- New review lead R11 (provisional P2): `process_nested` records nested archive processing failure as an entry-level error but returns `Ok(())` to its parent after `update_nested(..., "failed")`; the top-level archive can therefore be marked completed even when nested archive extraction failed. This may be intentional partial-coverage behavior, but must be surfaced in archive completeness/coverage and user-facing status. Inspect how archive warnings and task manifests propagate it.
- New review lead R12 (provisional P2): archive indexing uses a single `ArchiveBudget` for nested recursion, but `create_document` resets/reuses nested extracted document rows and deletes their previous entries before processing. Verify concurrent/repeated imports of the same archive and shared nested blob references; archive indexing gate serializes imports/deletions but not every path that can touch archive rows.
- New review lead R13 (provisional): `save_extracted_document_binary` first deserializes the full raw IPC body and then copies each asset into a Vec; payload limit is about 128 MiB (64 MiB JSON header + 64 MiB assets), with additional copies during JSON deserialization and asset storage. It is bounded but may have high peak memory. Evaluate actual frontend transfer sizes and worker concurrency; do not conflate with unbounded memory.
- New review lead R14 (provisional P2): `append_event` serializes agent task event payloads without a per-event bound, unlike task/step/evidence inputs. Identify every caller and whether large model/worker outputs can enter event payloads; check database growth and IPC output caps.
- `save_extracted_document_with_storage` skips invalid/oversized/unstoreable assets with warnings and can still mark extraction completed; this is a deliberate partial-extraction contract only if warnings and coverage units are consistently reflected. Cross-check frontend and task coverage before classifying.
- File sizes now confirmed for several large modules: `storage/mod.rs` 1,414 lines; `processing.rs` 4,986 lines; `archive.rs` 1,138 lines; `tasks.rs` at least 770 lines in inspected ranges. These require targeted range-by-range review, not just initial sections.

## Checkpoint 6 — pending
1. Continue full `processing.rs` and `tasks.rs` review: every command, transaction, event, task/step transition, evidence mutation, output bound, recovery path and tests.
2. Finish `blobs.rs` recovery tail and `storage/mod.rs` full public API/tests; inspect all storage commands and migrations with data-preservation cases.
3. Continue frontend complete file review and compare every invoke/listen/event with Rust registration and payload schema.
4. Continue Agent Runtime all source/workers/workflows/protocol and compare with Rust task lifecycle.
5. Extract prior audit/context artifacts' historical finding lists and compare with current branch; no prior finding should disappear without explicit status.
6. CI/build/release/dependency/license and all tracked resource/snapshot/benchmark artifacts remain pending.


## Checkpoint 7 — task/evidence lifecycle verification
- Confirmed D1 more precisely in `tasks.rs`: `save_document_evidence_record` updates the coverage row with `status = CASE WHEN status = 'verified' THEN 'verified' ELSE 'processed' END` even when a new evidence record/content hash is attached. The verification routine only selects units with status='processed'; the explicit status-transition API does not allow `verified -> processing`. Therefore changed evidence can remain marked verified and bypass re-verification. This is a confirmed P1/P2 evidence-integrity defect (priority depends on whether worker can legitimately replace evidence after verification; the API explicitly permits it).
- The same code's `persist_task_coverage_evidence` (inventory refresh) resets a unit to expected and clears its evidence pointer before replacing the evidence; this is safer. Distinguish inventory refresh from later worker evidence writes.
- R14 (unbounded event payload) is downgraded: every current `append_event` call inspected uses a small fixed JSON object (IDs, statuses, counters, run ID, lease expiry); no model-generated output or full worker payload is passed. Keep a low-priority defensive cap suggestion only if event API is generalized, not a current confirmed issue.
- New lead R15 (provisional P2): task/evidence Tauri commands in `tasks.rs` use plain synchronous `#[tauri::command]`, unlike most storage processing commands which use `#[tauri::command(async)]`. Expensive operations include coverage inventory (walks every section/chunk/asset/archive entry and inserts evidence), coverage verification (loads all processed units, hashes evidence and re-queries canonical sources), task manifest assembly, and chunk listing. These execute synchronously on Tauri's main thread under the documented command scheduling. Confirm user-visible freeze and assess moving heavy DB work to async/blocking worker; do not convert blindly because rusqlite connection is not Send.
- R10 is not yet a confirmed bug: normal extraction persistence replaces sections/chunks/assets and marks extraction completed inside one SQLite transaction, so a crash during that transaction rolls back. The stale recovery heuristic could only promote stale processing records with leftover chunks from legacy/interrupted pre-transaction states or other writers. Need historical migration/runtime evidence before keeping it as a defect.
- R11 is a real partial-success semantic: nested archive failures are written as failed/unsupported entry states but swallowed by `process_nested`, allowing parent archive status completed. Task manifest does count failed/pending/processing/unsupported archive entries as incomplete. Classify as intentional partial extraction if frontend/task completion reliably exposes `archiveIncompleteCount`; otherwise it is a reporting/coverage gap, not a parser crash.
- R12 has not yet been proven; archive indexing is serialized by `ARCHIVE_GATE` in import path, but nested-document reuse/reindexing and all callers still require review.
- Agent task host dispatcher call sites currently emit bounded/fixed event payloads and validate assigned task scope. Existing tests cover host allowlist and cross-task scope. This reduces concern about model-generated host RPC crossing task scope.
- Existing task tests cover canonical evidence mismatch, repeat inventory idempotency, unsupported archive evidence, task-scoped source selection, single-owner leases and recovery. Test coverage is useful but does not cover re-saving changed evidence after verified status; add this to the future acceptance matrix.

## Checkpoint 8 — pending
1. Complete task API/transition review and remaining tests; inspect host RPC dispatch allowlist and all task worker state edges.
2. Review remaining `processing.rs` command implementations and test fixtures in targeted ranges; map all frontend callers and payload sizes.
3. Finish `storage/mod.rs`, `blobs.rs`, attachments/commands/archive tests and migration fixtures.
4. Frontend complete pass; then Agent Runtime complete pass and end-to-end state machine.
5. Historical audit extraction, build/release/resources/dependencies and cross-layer tests.


## Checkpoint 9 — task graph and command scheduling
- Confirmed R15: the exported `tasks.rs` Tauri commands are all plain synchronous commands. Heavy host-dispatched operations (coverage inventory/verification) run on the Node host thread, but the same inventory/verification/manifest methods are also exposed directly as sync Tauri commands. Frontend call-site review still needed to determine whether these heavy direct commands are used. Keep as confirmed scheduling risk, with severity based on actual direct callers.
- New R16 (confirmed P2): task-step dependency graph validation only rejects a step depending on itself. New-step creation checks dependency keys exist, but it does not traverse dependencies to detect cycles; updating an existing step bypasses even the dependency-existence validation. Thus a cycle such as A depends on B, then updating B to depend on A is persistable. This can leave a workflow permanently unschedulable or cause planner/runtime retry loops. Existing test covers only self-reference, not multi-node cycles. Evidence: `upsert_agent_task_step_record` around lines 1430–1550.
- New R17 (provisional P2): updating an existing non-completed step changes worker kind, ordinal, dependencies and optional input while preserving its current status and lease owner/expiry. If a worker is already executing that step, the persisted plan can mutate underneath the lease holder. Need check whether runtime calls upsert only during initial planning/replanning and whether idempotency/lease checks prevent it in practice.
- New R18 (provisional): `create_agent_task_record` verifies message belongs to chat but does not require role='user'; document discovery later only follows user messages. This can create tasks bound to assistant/system messages that resolve to zero sources. Verify whether any UI or host path passes such IDs.
- Task API tests cover lease ownership, stale-owner rejection, state transitions, task completion requiring verified coverage, inventory idempotency, evidence source mismatch, host allowlist and task scope. Missing targeted tests: multi-step dependency cycles, dependency mutation while leased, changed evidence after verified, cancel-vs-complete race, and sync-command responsiveness at high coverage counts.
- R14 remains downgraded; task event payloads are currently small fixed records.


## Checkpoint 10 — frontend ↔ Tauri command contract
- Performed a source-level inventory of every literal `invoke(..., "command")` call in App, FileReader, ChatInput, FileAttachments, ArchiveBrowser, FilePreviewPane and documentSummaries, then compared names with `tauri::generate_handler!` in `src-tauri/src/lib.rs`.
- New R19 (confirmed P2 functional defect): `src/App.tsx:2386` invokes `get_task_execution_manifest` for agent progress polling, but this name is not registered in Tauri's command handler. It exists only as an internal Node/Rust host-dispatch method in `tasks.rs`. Every progress poll therefore rejects with command-not-found; App logs warning and breaks the poll loop. This is not a theoretical concern; the source-level contract mismatch is definitive. Either expose a safe task-scoped Tauri command or route the call through an existing registered task manifest API (none currently registered).
- No other literal invoke-name mismatch found in the inspected frontend files against current handler registration. This comparison must be repeated after remaining files and dynamic command names are reviewed.
- New R20 (confirmed P2 cancellation/resource issue): `loadStoredAttachment` reads the complete stored file in 4 MiB IPC chunks but never checks `attachment.signal`, never aborts in-flight IPC, and never checks cancellation between chunks. `processStoredAttachmentOnce` calls `loadStoredAttachment(attachment)` before parser extraction; cancellation while loading a large (up to 512 MiB) file does not stop the repeated IPC reads until all bytes have been assembled. The subsequent parser abort check happens only after full load/extraction. This undermines the shared-operation cancellation/queue guarantees and wastes memory/I/O.
- `getSelectableModels([INSTRUCT, GEMMA])` returns the Pro Thinking selector label even though the selector's model string is not installed. This is explicitly asserted by the current test and appears to be the intended profile abstraction; not a bug by itself. Runtime route selection still correctly fails if the selected backend is unavailable.
- Shared-operation and abortable FIFO queue helpers have sensible per-subscriber cancellation and release semantics at source level. More concurrency tests are needed for races between last-subscriber abort, settled extraction, and detached background embeddings.
- Summary pipeline has deterministic two-pass chunk grouping, persisted Map/Reduce stages, adaptive split-on-output-truncation and invalidation when extracted chunks or Vision chunks change. A remaining concurrency risk is that summary reads are paged across separate DB commands without a snapshot/version token; concurrent re-extraction/Vision mutation could mix source generations. Need decide if UI single-flight/lease prevents this in practice.
- Existing frontend source has large files and significant cross-layer flows. The complete App and FileReader content review remains incomplete despite command inventory.

## Checkpoint 11 — pending
1. Continue FileReader extraction paths: OfficeParser AST, PDF/image OCR, archive traversal, inventory, asset mapping, warnings and chunk/section generation.
2. Finish App flow review from prompt selection through retrieval, full-summary, Vision, Agent Runtime, history persistence, cancellation and new-chat/session changes.
3. Review all components, effect cleanup, stale async results, object URLs, archive selection and attachment events.
4. Complete Ollama client/background queue, summary persistence concurrency and all tests.
5. Continue remaining Rust storage/Agent Runtime and historical audit artifacts.


## Checkpoint 12 — FileReader and component lifecycle
- Confirmed D3 inventory under-detection: `buildOfficeSourceInventory` compares expected vs observed for pages/sheets/slides/headings/images/charts; for tables it warns only when expected tables > 0 and native table chunks == 0, so partial table loss is invisible; it does not compare expected rows against native rows at all. Spreadsheet cell counts are compared, but only against cells with coordinates. This can mark incomplete extraction without an adequate warning. Upgrade D3 to confirmed coverage-detection gap.
- New R21 (confirmed P2 cancellation/resource issue): `readArchiveEntryFile` reads a potentially 512 MiB archive entry in 4 MiB IPC chunks without checking AbortSignal between chunks or passing a cancellation mechanism to the backend. Cancellation during a large entry does not stop I/O until the whole entry is loaded. This is analogous to R20 but a separate path.
- New R22 (provisional P2): archive preview `ArchiveBrowser.openTextEntry` also reads up to 8 MiB in chunks without an AbortController or stale-request identity; selecting/navigating while a preview read is active can allow the old request to overwrite the current preview/error/reading state. Inspect disabled controls and exact event sequences before final classification.
- Confirmed ST5 details: preview effect dependency array excludes immutable `attachmentVersionId` and `versionNumber`, despite constructing the load identity from both. It also does not cancel old reads; stale preview can appear after selecting another version with same attachment id/name/size.
- `LivePreview` iframe uses `sandbox="allow-scripts"` (without same-origin, which is good) but no restrictive CSP; sandbox blocks parent-origin access but does not prevent outbound network requests from generated HTML. Keep S3 as a network-egress/privacy risk, not a same-origin escape claim.
- `FileAttachments` listener registration cleans up correctly after async setup completes; background extraction intentionally survives component unmount because persisted extraction is reusable. Per-subscriber cancellation is separate from background embedding continuation.
- `ArchiveBrowser` preview is capped at 8 MiB and backend chunk reads cap each IPC frame at 4 MiB; this is bounded but still main-WebView parsing/OCR and lacks cancellation.
- `readStoredAttachment` assembles all 4 MiB chunks into a File; Office parsing then copies the full file into ArrayBuffer/Uint8Array and OfficeParser AST in the WebView. A 512 MiB file can cause multiple large simultaneous copies. S4/ST6 are confirmed resource-isolation/peak-memory risks; actual peak must be benchmarked.
- Spreadsheet inventory uses bounded 100,000 cells / 12 MiB and 500,000 AST nodes, but the inventory's `complete` flag does not reflect all independent truncation limits (e.g. 9,000 AST sections and 100,000 spreadsheet cells). It does emit warnings for cell truncation but not for AST section collection hitting its own cap. This is a separate coverage-status candidate to test.
- `extractStoredArchive` catches parser errors per entry and persists diagnostics; it checks AbortSignal before each entry and after entry bytes are read. A cancellation thrown inside an entry parser is caught as an archive warning, but the outer processing pipeline checks the signal before persistence, preventing cancelled data from being committed.
- Root text files use `file.text()` with no streaming decode; final extracted text is later bounded to 32 MiB chunks, but the original file and decoded string coexist in memory. Resource issue under 512 MiB cap.
- `ArchiveBrowser` loads every archive entry for the selected nested archive into React state; backend cap is 10,000 entries. This is bounded but may create a large DOM/state footprint. Performance test needed.


## Checkpoint 13 — retrieval completeness and async UI races
- New R23 (confirmed P2 evidence-transparency defect): current-message fallback retrieval receives `truncated: boolean` from `get_attachment_document_context` but ignores it when appending the content to the model context. The direct-read fallback also slices `direct.content` to `fallbackBudget` without adding a truncation marker. Thus a targeted question can send only a bounded prefix of a document while the prompt labels it merely as a fallback extraction, not explicitly partial. Historical fallback correctly adds a 2 MiB truncation warning, showing the inconsistency. This can lead to unjustified completeness claims. Evidence: `App.tsx` 1548–1600 vs 1811 onward.
- R22 upgraded to confirmed P2 UI race: ArchiveBrowser entry buttons remain enabled during reads; `openTextEntry` does not use a request generation token/AbortController; a previous read can set preview/error and clear `readingId` after the user has selected another entry or navigated elsewhere.
- New R24 (provisional P2): FilePreviewPane search requests are not cancelled or keyed to the active attachment identity; a late embedding/search response can overwrite results for a different selected attachment. The component is keyed by attachment reference ID in current App state, which may reduce occurrence; inspect React unmount/remount and exact identity invariants before final severity.
- ST5 is downgraded pending immutable-reference invariant: although the preview effect omits version fields, attachment references appear immutable (new version creates a new reference ID; all observed updates to `attachment_references` change only message_id/purpose). Since App keys the preview pane by selected reference ID, changing a version while retaining the same reference ID is not currently supported. Do not count ST5 as confirmed unless a code path can mutate the version for an existing reference.
- New R25 (confirmed P2 cancellation/resource issue): FilePreviewPane's cleanup only suppresses stale React state updates and revokes object URLs; it does not abort `loadStoredAttachment` / `readStoredAttachment`, chunk IPC, OfficeParser or OCR. Closing/switching away from a preview can leave full-file reads and parsing running in the WebView. It overlaps the same root cause as R20 but is a separate consumer/lifecycle.
- Current App fallback for newly attached files ignores `document.truncated` and direct fallback truncation; historical fallback includes an explicit warning. Add tests for both branches and multi-file budget splits.
- Vision assets are enumerated for every explicitly selected document and processed sequentially with a persisted cache; no fixed four-image cap remains in this path. Errors are included in the final Vision context, but native Gemma image input has an aggregate 20 MiB cap and silently skips later images once the budget is reached. Determine whether OCR/Vision descriptions always compensate before marking completeness.
- Markdown rendering uses React text nodes for ordinary content and Prism-generated HTML for code blocks. Prism's highlight API escapes source text; no raw model HTML is directly rendered in the main chat. Links are not rendered as clickable links (feature gap, not security defect).
- `LivePreview` sandbox has no same-origin permission; no parent DOM access claim should be made. Network egress remains possible unless CSP is added.


## Checkpoint 14 — embedding recovery and Vision asset identity
- New R26 (confirmed P1/P2 data-integrity defect): embedding recovery detects missing sqlite-vec rows or wrong canonical embedding dimensions in `reopen_completed_embedding_job_if_incomplete`, then reopens the job. But `get_document_embedding_batch` selects only chunks with no canonical `embeddings` row; it does not select chunks with an existing embedding but missing vec row/wrong dimensions. `finalize_document_embedding_index` checks only row counts, not `dimensions = 768` or vector byte length. Therefore:
  - missing vec row + existing canonical embedding => worker receives an empty batch and finalization fails forever due count mismatch;
  - wrong-dimension canonical embedding + existing vec row => worker receives an empty batch, and finalization can mark the job completed because row counts match, despite wrong dimensions.
  Existing test `completed_embedding_job_with_missing_vector_index_row_is_reopened_and_claimed` verifies only the claim, not the ability to repair/finalize. A repair query/API and stronger finalization invariants are required.
- New R27 (provisional P2): Vision chunk replacement identifies existing image chunks by `assetOrdinal + fileName + source`, despite storing stable `assetId` in chunk metadata. Input validation does not enforce unique asset ordinals or filenames. If two assets share the same ordinal/name, re-Vision for one can delete all matching chunks and replace them with one. Verify OfficeParser ordinal uniqueness and add a regression fixture; prefer matching exact assetId.
- Confirmed R23: current attachment fallback omits the explicit truncation warning; historical fallback includes one. Current fallback can send a bounded prefix as if it were ordinary fallback content.
- Summary finalization verifies only total chunk count; it does not bind parts/final summary to a source-generation hash or processing revision. Since Vision invalidates cached summaries transactionally, normal sequential App flow is safe, but concurrent summary generation and Vision/re-extraction could still write a stale final summary after invalidation. Keep as concurrency risk until actual overlapping call paths are tested.
- Embedding index repair and document-summary persistence have no single-owner lease for summary jobs; embedding jobs do have owner leases. Summary parts are upserted by (document, stage, ordinal), and any caller can clear stages/finalize. This is a concurrency/design risk; test whether any current UI path can invoke summaries concurrently before severity.
