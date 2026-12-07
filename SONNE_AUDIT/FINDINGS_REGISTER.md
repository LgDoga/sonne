# SONNE — Findings Register

- Audit branch: `audit/sonne-full-project-audit`
- Source baseline: `fix/agent-coverage-integrity-20261202` @ `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Last updated: 2026-12-07
- New audit IDs start at `F-001`.

## Status definitions

- **CONFIRMED** — supported by current source evidence and/or reproducible test.
- **PROVISIONAL** — credible evidence exists, but impact, reachability, or reproduction is not established.
- **FALSE POSITIVE** — investigated and disproved.

Severity: P0 Critical, P1 High, P2 Medium, P3 Low.

## Register

| ID | Title | Category | Component | Severity | Status | Audit stage | Detail |
|---|---|---|---|---|---|---|---|
| F-001 | App.tsx is an oversized application orchestration boundary | Architecture / Maintainability | React frontend | P2 | CONFIRMED | 01 — Architecture | [01_REPOSITORY_ARCHITECTURE.md](01_REPOSITORY_ARCHITECTURE.md#5-confirmed-architecture-finding) |

### F-001 — App.tsx is an oversized application orchestration boundary

- **Category:** Architecture / Maintainability
- **Component:** React frontend / application orchestration
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed (static inspection; not a runtime failure)
- **Scope:** The top-level React application owns chat/session restoration, agent recovery, model loading, message-send orchestration, persistence coordination, attachment processing, Ollama stream lifecycle, cancellation and progress polling.
- **Affected files and lines:** `src/App.tsx` (2,972 lines at audited source SHA); App component begins around line 592; chat restore around 617–699; agent recovery 700–770; send orchestration 922 onward; attachment processing call sites around 1408–1419 and 1712; agent lifecycle 2374–2435; Ollama stream 2697 onward.
- **Technical evidence:** The above responsibilities and direct Tauri/Ollama calls are implemented inside the same top-level component. The component imports file processing, document summaries, attachment resolution, model routing, context management, Ollama client/lifecycle and multiple UI components.
- **Trigger / reproduction conditions:** Structural finding; inspect the top-level component and its async orchestration call sites. No user-visible runtime reproduction is asserted.
- **Mechanism:** Multiple domain workflows and lifecycle responsibilities are coordinated from one React component and share its state/ref/effect environment.
- **Root cause:** Application orchestration is concentrated in the top-level view rather than separated behind cohesive application services and narrower state owners.
- **System impact:** High change coupling, difficult isolated testing, greater cognitive load, and increased risk of regressions across unrelated chat/file/agent/stream workflows when the top-level component changes.
- **Potential consequences:** Async cleanup or cancellation regressions, state synchronization defects, and slower/less reliable feature development as the application grows. These are risks, not separately confirmed runtime bugs.
- **Recommended fix direction:** In a later implementation roadmap, extract bounded services/hooks for chat/session, generation, attachments/document workflow and agent task lifecycle. Preserve current IPC/data contracts and add behavior tests before refactoring; do not perform a broad rewrite.
- **Dependencies / related findings:** Stages 2 (frontend lifecycle), 3 (IPC/backend), 4 (file pipeline), 7 (agent runtime), 13 (cross-system integration).
- **Acceptance criteria:** The top-level view primarily composes UI; extracted orchestration boundaries have explicit inputs/outputs; async cleanup and cancellation are owned by the relevant workflow; unit/integration tests cover chat, attachment, agent and streaming paths; no behavior regressions.
- **Discovered during:** Stage 1 — Repository Architecture.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-002 | Assistant response persistence failures are swallowed | Data integrity / Frontend | Chat generation persistence | P1 | CONFIRMED | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |
| F-003 | Pre-generation turn creation failures escape the UI handler | Error handling / Frontend | Chat send lifecycle | P2 | CONFIRMED | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |
| F-004 | Chat restoration failures are only logged | Reliability / Frontend | Startup and chat session | P2 | CONFIRMED | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |
| F-005 | Critical React/IPC workflows lack frontend integration coverage | Testing | React frontend | P2 | CONFIRMED | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |
| F-006 | Native file-picker path does not activate frontend import guard | Concurrency / Frontend | FileAttachments | P2 | PROVISIONAL | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |
| F-007 | Preview document search is not cancelled when pane closes | Resource lifecycle / Frontend | FilePreviewPane + Ollama client | P2 | CONFIRMED | 02 — Frontend | [02_FRONTEND_AUDIT.md](02_FRONTEND_AUDIT.md#9-findings) |

### F-002 — Assistant response persistence failures are swallowed

- **Category:** Data integrity / Frontend
- **Component:** Chat generation persistence
- **Severity:** P1 — High
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed control flow; no injected runtime failure
- **Scope:** Durable persistence of generated assistant content.
- **Affected files and lines:** `src/App.tsx:1293–1308`; call sites after successful stream completion and cancellation/error handling around `2820–2850`.
- **Technical evidence:** `persistAssistantMessage()` catches rejected `invoke("update_message")`, logs the error, and resolves normally without returning a failure result or changing UI state.
- **Trigger / reproduction conditions:** `update_message` rejects after output has been generated.
- **Mechanism:** In-memory assistant content is updated before persistence; persistence rejection is swallowed, so the caller cannot distinguish saved from unsaved output.
- **Root cause:** Durable write failure is treated as a console-only diagnostic although SQLite is the restored conversation source.
- **System impact:** Generated output may remain visible only in current React memory and disappear after application restart.
- **Potential consequences:** Loss of user-visible generated work and disagreement between current UI and restored conversation history.
- **Recommended fix direction:** Return a typed persistence result or propagate the error; distinguish generated-but-not-saved from durable completion; provide retry/recovery without duplicating messages.
- **Dependencies / related findings:** Backend command semantics (Stage 3), SQLite transaction guarantees (Stage 5), history restoration (Stage 8), failure injection tests (Stage 11), cross-system verification (Stage 13).
- **Acceptance criteria:** An injected `update_message` failure is visible and recoverable; the UI never silently treats unsaved output as durable; after retry/restart the answer is retained exactly once.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-003 — Pre-generation turn creation failures escape the UI handler

- **Category:** Error handling / Frontend
- **Component:** Chat send lifecycle
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed call chain; no runtime IPC rejection injected
- **Affected files and lines:** `src/App.tsx:922–932`, `999–1010`, `1100–1113`; `src/components/ChatInput.tsx:60–74` and send button handler.
- **Technical evidence:** `handleSend()` uses `try/finally` to release the send lock but has no `catch`. Both `start_turn` calls occur before the main generation `try/catch`. ChatInput invokes the async callback using `void onSend()` without observing rejection.
- **Trigger / reproduction conditions:** A pre-generation awaited IPC operation such as `start_turn` rejects.
- **Mechanism:** The rejected promise propagates out of the event handler as an unhandled rejection; no user-facing error state is set.
- **Root cause:** The send boundary protects mutual exclusion but does not own a complete error contract for the entire send operation.
- **System impact:** User receives no reliable feedback or recovery action when a turn cannot be created.
- **Potential consequences:** Confusion about whether the prompt was accepted; repeated submissions may follow.
- **Recommended fix direction:** Make the top-level send boundary convert all pre-generation and generation errors into explicit UI state, preserving lock release.
- **Dependencies / related findings:** Tauri command errors (Stage 3), persistence (Stage 5), automated UI/IPC tests (Stage 11).
- **Acceptance criteria:** Mocked `start_turn` rejection produces visible recoverable feedback, no unhandled rejection, and the send lock is released.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-004 — Chat restoration failures are only logged

- **Category:** Reliability / Frontend
- **Component:** Startup and chat session
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed control flow; no runtime storage failure injected
- **Affected files and lines:** `src/App.tsx:613–696`, catch around `689–691`; send guard checks empty `chatId`.
- **Technical evidence:** Restore catches errors and only calls `console.error`. No visible startup error/retry state is set. `chatId` initially remains empty if restoration/create fails, and the send flow only logs and returns when no chat ID exists.
- **Trigger / reproduction conditions:** Failure in `list_chats`, `create_chat`, `list_messages`, composer/message attachment retrieval.
- **Mechanism:** Startup restoration terminates without transitioning the UI to a visible failed/recoverable state or ensuring a valid chat session.
- **Root cause:** No explicit startup state machine for loading, ready, failed and retry/fallback states.
- **System impact:** The user can see an empty-looking chat surface while existing history is not restored and sending is internally blocked.
- **Potential consequences:** User may assume history is absent or application is ready when initialization has failed.
- **Recommended fix direction:** Introduce explicit startup/session state, visible retry and safe fallback creation that cannot create duplicate chats.
- **Dependencies / related findings:** Backend restore contract (Stage 3), storage (Stage 5), history (Stage 8), integration tests (Stage 11/13).
- **Acceptance criteria:** Every startup failure is visible/actionable; a valid session is restored or sending is explicitly disabled; retries/StrictMode do not create duplicate empty chats.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-005 — Critical React/IPC workflows lack frontend integration coverage

- **Category:** Testing
- **Component:** React frontend
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** repository test inventory and package script at pinned source commit
- **Affected files:** root `package.json`; `tests/`; frontend component tree.
- **Technical evidence:** Root test script runs pure helper tests (context, routing, Ollama lifecycle/metrics, attachment resolution, document summary budget and document pipeline). Recursive repository tree contains no React App/component/E2E frontend integration tests.
- **Trigger / reproduction conditions:** Regression in chat restore, send, IPC, streaming, cancellation, import listener or preview lifecycle; current suite has no frontend integration test that exercises these paths.
- **Mechanism:** Critical UI orchestration paths are not executed by automated frontend tests.
- **Root cause:** Test coverage is concentrated on pure helper modules rather than React components and the Tauri IPC boundary.
- **System impact:** High-risk frontend workflows can regress without a targeted automated failure.
- **Potential consequences:** Silent error-handling, state lifecycle and cancellation regressions reach users.
- **Recommended fix direction:** Add a test seam for Tauri IPC and focused component/integration tests; choose dependencies after Stage 12 rather than adding them during audit.
- **Dependencies / related findings:** Stage 11 testing/CI; Stages 3 and 13 for command contracts and end-to-end flows.
- **Acceptance criteria:** Automated tests cover restore success/failure, turn creation failure, assistant persistence failure, streaming/cancellation, attachment import event lifecycle and preview unmount cancellation; CI executes them.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-006 — Native file-picker path does not activate the frontend import guard

- **Category:** Concurrency / Frontend
- **Component:** `FileAttachments`
- **Severity:** P2 — Medium (provisional)
- **Status:** PROVISIONAL
- **Evidence level:** source-confirmed missing guard; backend impact not verified
- **Affected files and lines:** `src/components/FileAttachments.tsx:287–319`.
- **Technical evidence:** `importPaths()` sets `importInProgress.current = true` and `isImporting = true`; `openFileDialog()` checks the ref but does not set either flag before invoking `import_attachments`. The attach button is disabled only while `isImporting`.
- **Trigger / reproduction conditions:** Repeated activation of the native file-picker button while the first picker command is pending.
- **Mechanism:** Multiple frontend invocations may be dispatched before an import event resets state.
- **Root cause:** Native picker import does not use the same busy-state transition as drag/drop import.
- **System impact:** Possible overlapping picker/import commands; whether backend serializes or rejects them is not yet inspected.
- **Potential consequences:** Duplicate or competing import workflows if backend permits them; not confirmed.
- **Recommended fix direction:** Verify Rust command semantics in Stage 3, then unify picker and drag/drop under one import state machine if required.
- **Dependencies / related findings:** Stage 3 backend command behavior, Stage 4 import pipeline, Stage 11 tests, Stage 13 integration.
- **Acceptance criteria:** A second activation while pending cannot start a duplicate operation; success, cancellation and failure all release busy state.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-007 — Preview document search is not cancelled when the preview pane closes

- **Category:** Resource lifecycle / Frontend
- **Component:** `FilePreviewPane` and Ollama client
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed missing cancellation; no runtime delay measured
- **Affected files and lines:** `src/components/FilePreviewPane.tsx:43–88`; `src/ollamaClient.ts:330–378`.
- **Technical evidence:** Preview search calls `createEmbeddings(OLLAMA_HOST, [query])` without a signal, then invokes `search_attachment_documents`. The embedding API accepts an optional signal and imposes a 60-second timeout. Preview effect cleanup cancels only preview loading and object-URL ownership; it does not cancel search.
- **Trigger / reproduction conditions:** Start a search in the preview pane and close it before embedding/search completes.
- **Mechanism:** The async search continues after component unmount, retains the Ollama lease until completion/timeout and can issue the later IPC search.
- **Root cause:** Search operation lifetime is not tied to the preview component lifecycle.
- **System impact:** Abandoned work can occupy the shared interactive Ollama queue and delay later interactive model work.
- **Potential consequences:** Unnecessary local model use and delayed chat response.
- **Recommended fix direction:** Give preview search its own AbortController/request identity; abort on unmount and suppress stale result commits.
- **Dependencies / related findings:** Stage 3 IPC behavior, Stage 6 Ollama, Stage 9 performance, Stage 11 tests and Stage 13 integration.
- **Acceptance criteria:** Closing preview aborts the embedding request and prevents subsequent search IPC; no stale state updates; new chat generation is not blocked by abandoned preview work.
- **Discovered during:** Stage 2 — Frontend.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-008 | Agent Runtime Tauri commands synchronously block the main thread while waiting for the sidecar | Threading / Reliability | Agent Runtime IPC | P1 | CONFIRMED | 03 — Backend | [03_BACKEND_AUDIT.md](03_BACKEND_AUDIT.md#8-findings) |
| F-009 | Agent execution timeout clears task host scope without cancelling the runtime execution | Agent lifecycle / Reliability | Agent Runtime task execution | P1 | CONFIRMED | 03 — Backend | [03_BACKEND_AUDIT.md](03_BACKEND_AUDIT.md#8-findings) |
| F-010 | Agent Runtime stdout frame limit is checked after unbounded line allocation | Resource exhaustion / IPC | Agent Runtime JSONL reader | P2 | PROVISIONAL | 03 — Backend | [03_BACKEND_AUDIT.md](03_BACKEND_AUDIT.md#8-findings) |

### F-008 — Agent Runtime Tauri commands synchronously block the main thread while waiting for the sidecar

- **Category:** Threading / Reliability
- **Component:** Agent Runtime IPC / Tauri command boundary
- **Severity:** P1 — High
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed call chain plus official Tauri v2 command execution semantics
- **Affected files and lines:** `src-tauri/src/agent_runtime.rs:353–365`, `401–425`, `503–531`.
- **Technical evidence:** The four registered Agent Runtime commands (`agent_runtime_health`, `agent_runtime_probe_tool_calling`, `agent_runtime_start_task_planning`, `agent_runtime_execute_task`) are synchronous `pub fn` handlers annotated only with `#[tauri::command]`. They call synchronous service methods. `AgentRuntimeService::request` blocks on `std::sync::mpsc::Receiver::recv_timeout`; configured waits are 10 seconds for health, 130 seconds for tool probe and planning, and 120 seconds for execution. Tauri v2 documentation states that synchronous commands run on the main thread unless explicitly marked `#[tauri::command(async)]`; async commands run on a separate async task.
- **Trigger / reproduction conditions:** Invoke any Agent Runtime command while the sidecar/model takes time to respond, stalls, or does not respond.
- **Mechanism:** Tauri enters the synchronous command handler and waits in `recv_timeout` on the main thread for the child process response. During this wait, the main thread cannot service normal WebView/UI work.
- **Root cause:** Long-lived sidecar IPC was exposed through synchronous Tauri command handlers rather than an asynchronous command boundary.
- **System impact:** UI can become unresponsive for up to 120–130 seconds on planning/probe/execution paths, or 10 seconds on health checks.
- **Potential consequences:** Frozen interface, delayed repaint/input, apparent application hang and degraded cancellation/feedback during long agent operations.
- **Recommended fix direction:** Make the command boundary genuinely asynchronous and ensure blocking channel waits/process I/O are isolated from the UI/main thread (e.g. async command plus a blocking worker boundary). Preserve request correlation, host-bridge task scoping and deterministic shutdown.
- **Dependencies / related findings:** Frontend progress/cancellation behavior (Stage 2), Agent Runtime orchestration (Stage 7), performance (Stage 9), integration tests (Stages 11 and 13).
- **Acceptance criteria:** A deliberately delayed sidecar response does not prevent WebView repaint/input or unrelated Tauri commands; all four command paths return bounded, typed results; timeout and cancellation remain observable.
- **Discovered during:** Stage 3 — Backend, Rust and Tauri.
- **External reference:** Tauri v2 command documentation — https://v2.tauri.app/develop/calling-rust/ (synchronous commands execute on main thread unless `#[tauri::command(async)]` is used).
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-009 — Agent execution timeout clears task host scope without cancelling the runtime execution

- **Category:** Agent lifecycle / Reliability
- **Component:** Agent Runtime task execution and Rust host bridge
- **Severity:** P1 — High
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed cross-process control flow; long-running runtime reproduction not executed
- **Affected files and lines:** `src-tauri/src/agent_runtime.rs:401–425`; `agent-runtime/src/runtime.ts:288–384`, `739–797`; `agent-runtime/src/index.ts:47–50`, `83–150`.
- **Technical evidence:** Rust `execute_task` assigns `active_task_id`, waits for `task.execute` with a fixed 120-second `recv_timeout`, and clears `active_task_id` as soon as that request returns, including timeout. The timeout path in `request` removes the pending response and returns an error but sends no cancellation command or signal to the Node runtime. The Node `executeTask` path runs `executePlannedTask` without an overall execution timeout; it iterates the plan's steps and continues to issue task-scoped host requests. The JSONL command queue awaits the active task command before processing the next runtime command.
- **Trigger / reproduction conditions:** A valid multi-step task takes longer than 120 seconds end-to-end.
- **Mechanism:** Rust stops waiting and clears the task ID while Node continues the active execution. Subsequent Node host requests are rejected because the Rust host bridge no longer has an assigned active task. The Node error handler also attempts to persist step/task failure through the same now-unscoped bridge, so those updates can be rejected as well. The runtime command queue remains occupied until the task promise settles.
- **Root cause:** Rust request timeout is treated as completion of the task scope, but is not coupled to cancellation or confirmed termination of the remote operation.
- **System impact:** Long-running tasks can be interrupted at the host-bridge boundary after the caller has already timed out; task/step state may remain stale (for example, running) until later recovery logic reconciles it.
- **Potential consequences:** Lost task progress, misleading timeout state, failed checkpoint persistence and delayed ability to start another Agent Runtime command.
- **Recommended fix direction:** Use an explicit cancellation protocol and task lifecycle acknowledgement. Do not clear the active host scope until the runtime confirms cancellation/completion or the process is terminated/restarted; distinguish caller timeout from operation termination and persist terminal state through a still-valid host context.
- **Dependencies / related findings:** Agent task leases and recovery (Stage 7), frontend task state (Stage 2), storage persistence (Stage 5), integration and timeout fault-injection tests (Stages 11 and 13).
- **Acceptance criteria:** A task deliberately exceeding the caller wait budget is either safely cancelled and marked terminal, or continues with its task scope valid and can later complete; no host request is rejected solely because the Rust caller timed out; task/step state is never stranded as running after confirmed termination.
- **Discovered during:** Stage 3 — Backend, Rust and Tauri.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-010 — Agent Runtime stdout frame limit is checked after unbounded line allocation

- **Category:** Resource exhaustion / IPC
- **Component:** Agent Runtime JSONL stdout reader
- **Severity:** P2 — Medium
- **Status:** PROVISIONAL
- **Evidence level:** source-confirmed validation order; exploitability and practical memory impact not measured
- **Affected files and lines:** `src-tauri/src/agent_runtime.rs:108–125`; `agent-runtime/src/index.ts:25–38`.
- **Technical evidence:** Rust reads stdout with `BufRead::lines()`, which constructs the complete line before the loop body can inspect `line.len()`. The 8 MiB `MAX_IPC_FRAME_BYTES` rejection occurs only after that allocation. The Node side writes serialized runtime responses and host requests to stdout without a corresponding outbound frame-size check at the write boundary.
- **Trigger / reproduction conditions:** The sidecar emits a single extremely large JSONL line, whether due to a malformed response, oversized generated result, or runtime defect.
- **Mechanism:** The reader allocates the entire line before rejecting it, so the nominal 8 MiB frame cap does not bound peak allocation for an incoming line.
- **Root cause:** Frame-size validation is performed after a line-oriented API has already materialized the full frame.
- **System impact:** The transport limit does not provide a strict memory bound against oversized sidecar output.
- **Potential consequences:** Excessive memory allocation or process termination under malformed/oversized IPC output. No successful exploit or observed crash is claimed.
- **Recommended fix direction:** Use a bounded byte-oriented frame reader that stops once the limit is exceeded, drains/rejects safely, and enforce the same maximum before Node writes frames.
- **Dependencies / related findings:** Security/reliability (Stage 10), performance (Stage 9), IPC protocol tests (Stage 11).
- **Acceptance criteria:** Oversized frames are rejected without allocating memory proportional to the entire frame; normal JSONL messages remain correctly correlated; malformed/oversized-frame tests pass.
- **Discovered during:** Stage 3 — Backend, Rust and Tauri.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.



| F-011 | Legacy binary Office formats are selectable as document types but have no extraction dispatch | Format support / File Intelligence | Import and extraction dispatch | P2 | CONFIRMED | 04 — File Intelligence | [04_FILE_INTELLIGENCE_AUDIT.md](04_FILE_INTELLIGENCE_AUDIT.md#4-format-support-matrix) |
| F-012 | OfficeParser chunk-to-section mapper silently caps provenance sections at 900 despite 9,000-section pipeline budget | Data fidelity / Indexing | OfficeParser section mapping | P2 | CONFIRMED | 04 — File Intelligence | [04_FILE_INTELLIGENCE_AUDIT.md](04_FILE_INTELLIGENCE_AUDIT.md#8-findings) |

### F-011 — Legacy binary Office formats are selectable as document types but have no extraction dispatch

- **Category:** Format support / File Intelligence
- **Component:** Attachment resolution, file-type detection and archive extraction dispatch
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed dispatch mismatch; no runtime fixture execution
- **Affected files and lines:** `src/attachmentResolver.ts:62–66`; `src/fileReader.ts:84–103`, `112–120`, `132–136`, `1324–1330`.
- **Technical evidence:** The attachment resolver treats `.doc` as a Word document, `.xls` as a spreadsheet and `.ppt` as a presentation when matching a user request. The actual `FILE_TYPES` dispatch map includes `docx/docm/odt/rtf`, `xlsx/xlsm/ods/csv/tsv`, and `pptx/pptm/odp`, but omits the legacy binary `doc`, `xls`, and `ppt` extensions. `getFileType` therefore rejects these extensions before the OfficeParser path is called. Archive extraction also tests `FILE_TYPES` before it passes an entry to the file extractor, so the same formats are skipped inside ZIP/TAR/GZIP archives.
- **Trigger / reproduction conditions:** Import a `.doc`, `.xls` or `.ppt` attachment and request extraction/indexing; or place one of those files in a supported archive and index the archive.
- **Mechanism:** The resolver may select a legacy Office attachment based on requested type, but extraction dispatch has no corresponding type mapping and throws an unsupported-format error. Archive traversal records the entry as unsupported rather than attempting OfficeParser.
- **Root cause:** Format matching and actual parser dispatch use separate extension inventories that are not aligned.
- **System impact:** Legacy binary Office files are not supported by the current file extraction pipeline, despite being recognized by the conversational attachment type matcher. These formats are not silently parsed as modern OOXML.
- **Potential consequences:** User requests targeting previous `.doc/.xls/.ppt` attachments can fail extraction; archive contents in those formats are omitted from indexed document content.
- **Recommended fix direction (not implementation):** Decide whether legacy binary Office formats are in the product support contract. If yes, verify a local/offline parser path and fixtures for each format, then make resolver, import, archive and extractor support matrices agree. If not, remove misleading type matching and surface explicit unsupported-format diagnostics.
- **Dependencies / related findings:** Stage 12 dependency compatibility; Stage 11 real-format fixtures; Stage 13 import-to-AI integration.
- **Acceptance criteria:** Each declared supported extension has a passing real fixture through direct import and archive extraction; unsupported legacy formats fail explicitly and are not presented as supported.
- **Discovered during:** Stage 4 — File Intelligence System.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-012 — OfficeParser chunk-to-section mapper silently caps provenance sections at 900 despite 9,000-section pipeline budget

- **Category:** Data fidelity / Indexing
- **Component:** OfficeParser chunk mapping and document section provenance
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed boundary mismatch; large-document behavior not runtime-reproduced
- **Affected files and lines:** `src/documentChunking.ts:5`, `20–31`, `43–67`; `src/fileReader.ts:277`, `1540–1644`; backend accepts up to `src-tauri/src/storage/processing.rs:19–20`.
- **Technical evidence:** The file extraction pipeline declares `INDEX_MAX_SECTIONS = 9_000` and the Rust persistence validator accepts up to 10,000 sections. However, `mapOfficeChunksToIndex` has an independent `MAX_SECTIONS = 900`. When the mapper reaches that limit, `ensure()` returns the current parent key instead of creating the requested page/sheet/slide/heading section, and it emits no warning or truncation diagnostic. The chunk itself is still appended, so text can remain indexed while its intended section relationship is silently flattened to an ancestor (often root).
- **Trigger / reproduction conditions:** A document whose OfficeParser chunks require more than 900 distinct parent-scoped page/sheet/slide/heading sections, such as a sufficiently large PDF or multi-sheet workbook.
- **Mechanism:** Section creation stops at 900 while chunk mapping continues. Later chunks are retained but point to a pre-existing parent section; the database persists this supplied section key as-is.
- **Root cause:** The helper's local section cap was not aligned with the 9,000-section extractor budget and 10,000-section backend validation limit, and the cap path does not report degraded provenance.
- **System impact:** Text retrieval can still return content, but section titles and page/sheet/slide/heading associations may be missing or incorrect for later document regions. This weakens source navigation and evidence attribution for large documents.
- **Potential consequences:** AI answers can cite a retrieved chunk's filename and ordinal but lack the expected human-readable section provenance; UI consumers of section relationships cannot reconstruct the original structure from the section foreign key alone.
- **Recommended fix direction (not implementation):** Align section budgets across mapping, extraction and persistence, or make the mapper return an explicit truncation diagnostic and preserve provenance in a fallback representation. Add a generated test with more than 900 distinct section identities.
- **Dependencies / related findings:** Stage 5 schema/index persistence; Stage 8 context assembly; Stage 11 large-document regression fixtures; Stage 13 citation/source mapping.
- **Acceptance criteria:** A fixture producing more than 900 distinct section identities either retains every expected section relationship within the documented cap or returns an explicit, persisted partial-provenance warning; no silent flattening occurs.
- **Discovered during:** Stage 4 — File Intelligence System.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

## Historical leads awaiting revalidation

The previous audit artifacts in `docs/TECHNICAL_AUDIT_2026-12-02.md`, `docs/AUDIT_FINDINGS_INDEX_2026-12-02.md` and `docs/AUDIT_CHECKPOINTS_2026-12-02.md` contain many `S*`, `R*`, `C*`, `D*` and `ST*` records. They are not copied into this register as confirmed findings. Each relevant item must be traced against the current source commit, checked for fixes/regressions/duplicates, then assigned a new `F-###` ID only if it remains valid.

## Required finding template

### F-XXX — [short title]

- **Category:**
- **Component:**
- **Severity:** P0 / P1 / P2 / P3
- **Status:** CONFIRMED / PROVISIONAL / FALSE POSITIVE
- **Evidence level:** source-confirmed / test-reproduced / runtime-reproduced / not verified
- **Scope:**
- **Affected files and lines:**
- **Technical evidence:**
- **Trigger / reproduction conditions:**
- **Mechanism:**
- **Root cause:**
- **System impact:**
- **Potential consequences:**
- **Recommended fix direction (not implementation):**
- **Dependencies / related findings:**
- **Acceptance criteria:**
- **Discovered during:**
- **Last revalidated at commit:**
