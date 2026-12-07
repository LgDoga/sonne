# SONNE — Supplemental Audit Review (Stage 15)

- Review date: 2026-12-07
- Documentation branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Review mode: read-only source and test inspection; no product source changes
- Status: supplemental audit in progress; this document does not declare the whole repository audit complete

## 1. Why this supplement exists

The previous final synthesis marked Stages 0–13 complete, but its own stage reports contain substantial NOT VERIFIED items. A recursive Git tree review also found that the audit documents do not provide explicit path-level review evidence for every tracked text/code/config file. This supplement records additional review and must be extended until all production source/configuration areas have an explicit disposition.

The pinned source branch still points to the audited commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`; the audit branch points to `4ca9e96655e94ede9b007501fe8264978b7bedb6`. The two branch heads are separate: audit documentation is not product source.

## 2. Repository coverage reconciliation

Recursive Git tree at the pinned source commit:
- 445 tree entries, 405 tracked files; tree response was not truncated.
- 149 tracked text/code/config/documentation files matched the supplemental inventory filters (excluding binary assets and vendored resource payloads).
- 78 of those paths appear explicitly in the existing 14 stage reports; 71 do not appear as exact paths in those reports.
- This is a documentation traceability measure, not proof that every unmentioned path was never read. The earlier reports often describe components without enumerating every file. The audit is therefore not yet demonstrably file-complete.

High-level areas requiring explicit disposition include root prompt/model policy documents, project documentation, benchmark harnesses, remaining Agent Runtime modules/tests, remaining UI components (functional behavior only; visual polish remains out of scope), and Rust storage/attachment modules.

## 3. New confirmed source finding

### F-032 — Vision worker serializes per-image 120-second requests and retries the entire stale batch

- **Category:** AI orchestration / Performance / Recovery
- **Component:** Agent Runtime Vision worker and task step retry loop
- **Severity:** P2 — Medium (confirmed source behavior; user-visible timing not yet runtime-reproduced)
- **Status:** CONFIRMED (source-level control flow)
- **Evidence:**
  - `agent-runtime/src/workers/vision.ts:88–129`: each Ollama Vision request has an independent 120,000 ms timeout.
  - `agent-runtime/src/workers/vision.ts:132–158`: assets are traversed in a sequential `for...of` loop; each image is fully read and analyzed before the next begins.
  - `agent-runtime/src/workers/vision.ts:159–175`: evidence is persisted per image, and progress is reported only after the successful image result has been saved.
  - `agent-runtime/src/runtime.ts:264–267`: timeout/network failures are classified as retryable.
  - `agent-runtime/src/runtime.ts:403–404`: each task step defaults to three attempts.
  - `agent-runtime/src/runtime.ts:440–485`: on retryable failure, the worker step is reset and the worker runner is called again.
  - `agent-runtime/src/runtime.ts:348–359`: the document manifest is loaded once into the worker context before the step loop. A retry receives the same in-memory document/asset metadata snapshot.
  - `agent-runtime/test/vision-worker.test.ts:7–94`: tests cover one successful image, hash mismatch and empty inventory only; no multi-image timeout, partial-batch retry, persisted-result reuse or progress-latency test.
  - `agent-runtime/test/task-execution.test.ts:118–142`: retry behavior is tested using an injected generic worker, not the real Vision worker.
- **Mechanism:** Five sequential images that each reach the per-image timeout can consume approximately 600 seconds in one Vision attempt, excluding image reads and retry delays. A later-image failure causes the outer task-step retry to invoke the whole Vision worker again. Because the retry uses the previously loaded manifest snapshot, evidence saved earlier in the failed attempt is not necessarily reflected in the in-memory `metadata.visionDescription` cache check; completed images can be analyzed again. Progress is emitted only after successful persistence, so the UI may not receive a new Vision progress event during a long-running image request.
- **Impact:** Long, apparently stalled AI processing; repeated local inference for images whose evidence may already be durable; delayed or failed completion for documents with several embedded images.
- **Important limitation:** This proves the timeout/retry structure in source. It does not prove that this exact path caused the user's observed 600-second failure. The Rust↔Node 120-second IPC timeout (F-009) is a separate boundary and must be traced together with the actual UI invocation and task logs before attributing a particular run.
- **Recommended direction (audit only):** Define a bounded batch-level deadline and per-image budget; persist/reload per-asset completion state between attempts; retry only failed assets; emit started/heartbeat/progress events while a model call is in flight; make retry policy aware of model load/unavailability versus transient transport failures; add deterministic tests with multiple assets, a timeout on a later asset, durable earlier evidence, cancellation and retry.
- **Acceptance criteria:** A multi-image task never silently restarts completed Vision work; each asset has explicit queued/processing/processed/failed/unsupported state; total task duration is bounded and visible; timeout/cancellation stops the corresponding local request; retry resumes only unresolved assets; tests prove this behavior without requiring a live Ollama model.
- **Related findings:** F-009 (Rust/Node timeout and host-scope lifetime), F-016 (Agent Runtime bypasses frontend Ollama scheduler), F-019 (recovered worker output restoration).

## 4. Additional file reviewed

### `src-tauri/src/storage/attachments.rs`

Reviewed all 699 lines at the pinned source commit:
- Attachment version creation validates blob existence and uses a transaction.
- Reference creation validates purpose/message pairing, chat existence, version existence and message/chat ownership.
- Removal deletes the reference/version/attachment transactionally, then prunes an unreferenced blob.
- Preview reads bind reference, chat and immutable version identity; file reads occur in `spawn_blocking`.
- Composer-to-message promotion validates the target message and updates all composer references for the chat in one transaction.

No new confirmed defect is registered from this source review alone. Runtime concurrency, crash-between-DB-commit-and-blob-prune, and multi-process behavior remain covered by the existing Stage 5 NOT VERIFIED limitations.

## 5. Audit status after this supplement

- The previous 28-finding register remains the historical baseline; F-032 is an additional canonical finding.
- No product code, dependencies, configuration, migrations, user data or generated build artifacts were changed.
- No document corpus was imported during this review.
- The complete audit remains OPEN until the remaining production files and all relevant NOT VERIFIED items receive explicit review/disposition, the findings register and final synthesis are reconciled, and the resulting reports are committed to this audit branch.


## 6. Additional frontend files reviewed

### `src/components/ArchiveBrowser.tsx` — all 453 lines

Reviewed archive listing, virtual directory construction, nested archive navigation, chunked entry reads and preview/context insertion.

#### F-033 — Concurrent archive-entry previews can associate stale content with the newly selected entry

- **Category:** UI async lifecycle / Data provenance
- **Component:** `ArchiveBrowser`
- **Severity:** P2 — Medium
- **Status:** CONFIRMED (source-level race)
- **Evidence:**
  - `src/components/ArchiveBrowser.tsx:153–225`: `openTextEntry` starts an asynchronous sequence of chunk IPC reads and a `readFile` extraction without a request identity or cancellation controller.
  - `src/components/ArchiveBrowser.tsx:310–365`: every completed archive entry remains clickable while another entry is being read; `readingId` is used for display only and does not disable other entries.
  - `src/components/ArchiveBrowser.tsx:222–224`: whichever request finishes last writes its content into the shared `preview` state and clears the shared `readingId`.
  - `src/components/ArchiveBrowser.tsx:400–412`: the context action combines the currently selected entry's ID/path with the shared preview string.
- **Mechanism:** Start previewing entry A, then select entry B before A's chunk reads/extraction finish. If A finishes after B, A's content can replace B's preview while B remains selected. The user can then add A's content to context while the context metadata names B. An earlier request can also clear `readingId` while the newer request is still active.
- **Impact:** Incorrect archive content can be attached to the conversation under another entry's source path, undermining source attribution and answer correctness.
- **Recommended direction (audit only):** Use a monotonically increasing request token or AbortController per selection; commit preview/error/loading state only if the request still owns the current selection. Clear preview immediately on selection change and bind preview content to the exact entry ID. Consider disabling competing selections if cancellation is unavailable.
- **Acceptance criteria:** Deterministic test with delayed A and fast B proves only B can update the preview; add-to-context always carries content and metadata from the same entry; stale completion cannot clear the active loading state.
- **Related findings:** F-007 (preview request cancellation), F-005 (frontend integration test coverage), archive lifecycle findings F-013/F-014.

### `src/components/MarkdownText.tsx` — all 466 lines

Reviewed code-fence parsing, inline formatting, headings, blockquotes, tables, lists and React rendering.
- Text is rendered as React text nodes; this file does not inject document-derived HTML through `dangerouslySetInnerHTML`.
- Raw HTML documents are extracted as fenced HTML code for display rather than executed in this renderer.
- The parser is intentionally lightweight: nested lists, Markdown links/images, strikethrough and richer CommonMark edge cases are not implemented here. This is a renderer capability limitation, not a security finding from this review.
- Table parsing treats subsequent lines containing `|` as table rows until a line without a pipe; pipe-containing prose immediately following a table can therefore be consumed as a row. This is a low-confidence formatting edge case and is not promoted without a focused fixture.
- No new confirmed finding is registered from this file.

## 7. Updated audit status

The canonical finding inventory now has two supplemental findings beyond the historical 28: F-032 and F-033. The full repository audit remains OPEN. Remaining path-level review and runtime validation gaps must be closed before the final report and remediation roadmap are declared authoritative.


## 8. Primary frontend Vision path — cross-layer revalidation of F-032

The initial F-032 review identified the Agent Runtime Vision worker. Reviewing the actual user-facing full-document-analysis path in `src/App.tsx` and its shared Ollama client found a second, directly invoked Vision path that is more immediately relevant to the observed long wait:

- `src/App.tsx:1980–2300` enumerates embedded image assets for the exact current/historical attachment versions, then processes `visionAssets` in a sequential `for...of` loop.
- `src/ollamaClient.ts:249–318` gives every `createVisionDescription` call an independent 120,000 ms timeout and uses the frontend Ollama interactive lease.
- `src/App.tsx:2140–2200` reads one image, invokes Vision, persists the description immediately, then advances to the next asset. The progress update for the asset occurs after its processing attempt.
- `src/App.tsx:2185–2195` explicitly rethrows a 120-second Vision timeout, aborting the enclosing full-document analysis rather than recording it as an ordinary per-asset failure and continuing.
- The frontend path therefore has no batch-wide deadline or per-asset parallelism. Five sequential requests each reaching the 120-second limit can account for approximately 600 seconds before the overall operation fails. This is a direct source-level explanation compatible with the user's reported duration, but the exact failing import/run logs have not been provided, so causal attribution remains unproven.
- The same App.tsx path records detailed `perAssetTimings` and logs a `[Sonne Vision] Batch performance` object only after the loop reaches its end. A thrown timeout bypasses that final batch log, leaving incomplete diagnostics for the failed batch.
- This frontend path differs from the Agent Runtime Vision path: Agent Runtime also has sequential per-image 120-second requests, but its outer task-step retry loop classifies timeout errors as retryable and can rerun the whole Vision step up to the persisted attempt limit. The frontend direct path does not use that worker retry loop.

**Updated F-032 mechanism:** Two independent production paths serialize per-image Vision calls with 120-second per-call deadlines. The frontend full-document-analysis path can accumulate those deadlines and then fail the whole operation on a timeout. The Agent Runtime path adds an outer retry mechanism that can repeat earlier work after a later asset fails. Both paths persist successful asset descriptions individually, but their retry/cache behavior differs and must be tested separately.

**Required verification to attribute the user's exact 600-second failure:** obtain the failed task's timestamps/status events and the console entries around `[Sonne Vision]`, `[Sonne Agent]`, and the final Ollama/IPC error. Until those logs are available, F-032 is a confirmed architectural timing/retry defect, not a confirmed explanation of a specific recorded run.


## 9. Product documentation and model-policy review

Reviewed current-source documentation and root model instruction files:
- `README.md`, `Core_System_Rules.md`, `Instruction_Hierarchy.md`, `Model_Configuration_Architecture.md`, `Model_Parameters_Specification.md`, `Gemma_Intelligence.md`, `Gemma_Final_Instructions.md`, `Pro_AI_Intelligence.md`, `Pro_AI_Final_Instructions.md`, `Sonne_Voice.md`, `PATCH_NOTES.md`.
- `docs/MASTER_SPECIFICATION.md`, `docs/AI_WORKING_RULES.md`, `docs/DEVELOPMENT_ROADMAP.md`, `docs/LOCAL_AGENT_FILE_ENGINE_REWRITE.md`, `docs/ARCHITECTURE.md`.
- `agent-runtime/README.md`, `agent-runtime/THIRD_PARTY_NOTICES.md`.

### F-034 — Product architecture and model specification documents are materially stale against the audited source

- **Category:** Documentation / Configuration governance
- **Component:** Root specifications and `docs/`
- **Severity:** P3 — Low
- **Status:** CONFIRMED
- **Evidence:**
  - `docs/MASTER_SPECIFICATION.md` describes durable chats/history as missing and messages as React in-memory only, while the audited source includes Rust/SQLite chat, message, attachment and history storage.
  - `docs/ARCHITECTURE.md` describes the older architecture: `App.tsx` owns transport and state, messages are lost on restart, no test script exists, and only opener is registered. These statements conflict with the current Rust storage, Ollama client, test scripts, Agent Runtime and current Tauri plugins.
  - `Model_Configuration_Architecture.md`, `Model_Parameters_Specification.md` and `docs/MASTER_SPECIFICATION.md` identify the base models as `qwen3:30b-a3b` and `gemma3:12b`; current `src/modelRouting.ts` routes through `sonne-pro-ai:latest`, the Qwen3 Instruct model and `sonne-gemma:latest`.
  - `README.md` documents root test/build commands but does not document the separate Agent Runtime test/typecheck/build/integration checks; the prior Stage 11 report already identifies the root validation-gate omission as F-029.
- **Impact:** Developers and future agents can make incorrect architectural assumptions, duplicate already implemented features, use stale model identifiers or choose unsafe implementation order. Historical docs can also make the product appear less complete than it is.
- **Recommended direction (audit only):** Mark historical snapshots with their source commit/date; designate one current architecture/spec source; update current-state claims and model IDs only after the implementation roadmap is approved; link each feature claim to current code/tests. Do not delete historical design decisions.
- **Acceptance criteria:** No current document describes already implemented persistence/runtime features as absent; current model IDs/roles/parameters match the actual router and Modelfiles; historical documents are clearly labeled; README lists all required deterministic validation commands.
- **Related findings:** F-001, F-029, F-030 and audit coverage traceability.
- **Discovered during:** Stage 15 — Supplemental Review.



## 10. CI, integration harness and repository automation review

Reviewed `.github/workflows/agent-runtime.yml`, `.github/workflows/macos-check.yml`, root and Agent Runtime package scripts, Tauri build configuration, capabilities, and all 414 lines of `agent-runtime/scripts/local-smoke.mjs`.

### F-035 — CI workflows do not run the complete validation matrix on the active source branch

- **Category:** CI/CD / Validation coverage
- **Component:** GitHub Actions branch/path filters and validation scripts
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence:**
  - `.github/workflows/agent-runtime.yml:4–30` limits push and pull-request branch filters to a fixed set of historical branch names; the audited active source branch `fix/agent-coverage-integrity-20261202` is not included.
  - `.github/workflows/macos-check.yml:4–14` also limits push/PR branches to a fixed set and omits the active source branch from push and PR target filters.
  - `package.json:11–15` root `npm run check` runs root tests, frontend build, Rust fmt, Rust tests and cargo check, but not Agent Runtime tests/build/local integration.
  - `agent-runtime/package.json:14–15` defines Agent Runtime tests/build separately. The Agent Runtime workflow runs those checks but does not run the root `npm test` or root frontend `npm run build` as explicit gates.
  - The macOS workflow runs root `npm run check` and prepares the Agent Runtime bundle, but does not explicitly run Agent Runtime tests or the local integration smoke.
- **Impact:** No single required CI workflow guarantees all frontend, Rust, Agent Runtime and cross-boundary tests for every active branch. Regressions can merge or be pushed without the complete matrix being automatically exercised.
- **Recommended direction (audit only):** Define a single required validation matrix for all supported branches/PRs, or compose explicit reusable workflows so every PR gets root tests/build, Agent Runtime tests/build, Rust fmt/tests/check, and appropriate integration gates. Keep macOS packaging/runtime validation as a separate platform job.
- **Acceptance criteria:** A pull request against every supported development/release branch runs the agreed complete matrix; branch filters cannot silently exclude active work; CI status checks are required before merge.
- **Related findings:** F-029 and Stage 11/13 validation gaps.
- **Discovered during:** Stage 15 — Supplemental Review.

### F-036 — Agent Runtime CI automatically commits and pushes Rust formatting changes

- **Category:** CI/CD / Repository mutation
- **Component:** `.github/workflows/agent-runtime.yml`
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence:**
  - `.github/workflows/agent-runtime.yml:37–38` grants `contents: write`.
  - `.github/workflows/agent-runtime.yml:78–94` runs `cargo fmt` (mutating), and after successful checks automatically stages `src-tauri`, commits any diff and pushes directly to the triggering branch.
- **Impact:** CI can create and push commits without a human reviewing the exact formatting diff. It can race with concurrent developer pushes or alter a branch after the original commit was reviewed. The workflow's write permission also increases the impact of workflow compromise.
- **Recommended direction (audit only):** Make formatting verification read-only (`cargo fmt -- --check`) and fail CI on differences; have formatting corrections occur in a reviewed developer/automation PR. Remove `contents: write` unless another narrowly scoped job demonstrably requires it.
- **Acceptance criteria:** CI does not mutate or push to user branches; formatting drift fails with a clear diagnostic; workflow permissions are read-only by default.
- **Related findings:** F-029, release integrity and branch protection.
- **Discovered during:** Stage 15 — Supplemental Review.

### Local integration smoke test scope

`agent-runtime/scripts/local-smoke.mjs` is a real child-process/Ollama/Mastra workflow smoke test, but its task HostBridge is a synthetic in-memory fixture. The smoke test verifies Ollama reachability/model presence, synthetic tool calling, synthetic plan persistence, deterministic execution against mocked coverage, and workflow suspend/restart/resume. It explicitly logs that planning/execution are not real-document tests. It does not import an actual attachment, call the production Rust HostBridge/storage, or exercise OfficeParser/OCR/asset persistence/embedding. This is an important integration coverage boundary, not a defect in the smoke test itself.

## 11. Audit status update

The supplemental register now includes F-032 through F-037. All 77 tracked application source/test/configuration paths in the current inventory are either referenced in the prior stage reports or have now been individually opened during this supplemental pass. This is path-level traceability, not a claim that every test scenario or runtime branch has been executed. External dependency internals, generated bundles, binary resources, full packaged-app behavior, and real-document import remain separate validation items.


## 12. Full-document Map-Reduce duration path — 600-second symptom correlation

Reviewing the actual caller in `src/App.tsx` together with `src/documentSummaries.ts` identified another independent long-duration path. This path is especially relevant when the user asks for a full analysis of all newly attached documents.

### F-037 — Full-document Map-Reduce has per-request timeouts but no total deadline or fine-grained progress

- **Category:** AI orchestration / Performance / UX observability
- **Component:** Full-document analysis and Map-Reduce summary engine
- **Severity:** P2 — Medium
- **Status:** CONFIRMED source behavior; exact user run not runtime-reproduced.
- **Evidence:**
  - `src/App.tsx:1590–1685`: when `fullDocumentSummaryRequest` is true, the frontend iterates `processableAttachments` sequentially and awaits `generateDocumentSummary` for each file. The UI progress is updated before and after each whole document summary, not for each Map/Reduce model request.
  - `src/documentSummaries.ts:198–245`: each individual model generation has its own 120,000 ms timeout.
  - `src/documentSummaries.ts:430–495`: Map-stage groups are generated sequentially; each call may take up to 120 seconds.
  - `src/documentSummaries.ts:506–604`: Reduce stages and groups are also generated sequentially, with a per-request timeout but no overall document deadline.
  - `src/documentSummaries.ts:164–231`: output-limit recovery recursively bisects groups and may create multiple additional sequential model calls, up to configured depth/part bounds.
  - `src/App.tsx:1660–1680`: if any document summary fails, the full-document analysis is rejected after collecting the per-file failures; previously persisted summary parts remain in storage for possible reuse.
- **Mechanism:** A single full-document request can require several sequential Map calls plus Reduce calls per document, and the frontend processes multiple attached documents sequentially. Each individual call can consume up to 120 seconds. Five calls reaching their timeout can therefore produce approximately 600 seconds of apparent AI activity; a large 12-document batch can take longer. Because progress is emitted only at the document boundary, the UI can continue showing the same file-level “forming evidence summary” message throughout multiple model calls.
- **Impact:** Very long apparent stalls and eventual all-or-nothing failure of the full analysis even though some Map/Reduce parts may already be durably saved. Users cannot distinguish active model generation, a slow stage, repeated adaptive splitting or an impending timeout from the current coarse progress message.
- **Important distinction:** This is separate from the 120-second per-image Vision path in F-032. File extraction/import and full-document AI analysis are different phases. F-037 applies when the user request is classified as a full-document summary/analysis; it does not prove that background attachment extraction alone runs for 600 seconds.
- **Recommended direction (audit only):** Add per-document and whole-request time budgets with clear policy; report Map/Reduce stage, group index, elapsed time and last successful checkpoint; preserve resumable partial summaries and surface exactly which documents/stages failed; consider a bounded global queue and explicit continuation rather than silently implying the whole batch is one model request.
- **Acceptance criteria:** A multi-document request reports progress within each Map/Reduce stage; overall duration and per-call timeouts are bounded/configurable; timeout returns a structured partial result with completed document summaries and durable stage checkpoints; retry resumes only missing/invalid parts; cancellation stops the active Ollama stream and does not discard saved summaries.
- **Related findings:** F-016, F-020, F-032, F-029.
- **Discovered during:** Stage 15 — Supplemental Review.

