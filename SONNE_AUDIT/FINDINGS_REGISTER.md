# SONNE — Findings Register

- Audit branch: `audit/sonne-full-project-audit`
- Source baseline: `fix/agent-coverage-integrity-20261202` @ `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Last updated: 2026-12-07
- New audit IDs start at `F-001`.

## Status definitions

- **CONFIRMED** — supported by current source evidence and/or reproducible test.
- **PROVISIONAL** — credible evidence exists, but impact, reachability, or reproduction is not established.
- **FALSE POSITIVE** — investigated and disproved.
- **MERGED** — duplicate/alias retained for traceability; canonical active finding is named in its detail block.

Severity: P0 Critical, P1 High, P2 Medium, P3 Low.

## Register

## Duplicate consolidation map

The following historical IDs remain for traceability but are not separate active findings:

| Historical ID | Canonical ID | Consolidation rationale |
|---|---|---|
| F-017 | F-009 | Same Rust↔Node execution timeout, missing cancellation, host-scope clearing and inability to persist task progress |
| F-022 | F-002 | Same swallowed `update_message` failure in the assistant persistence helper; canonical severity remains P1 |
| F-027 | F-010 | Same incoming JSONL line allocation before size validation; practical impact remains provisional |

**Canonical inventory (reconciled 2026-12-07):** 34 active findings; 31 CONFIRMED (including source-confirmed findings whose exact user-visible runtime impact has not been reproduced), 3 PROVISIONAL (F-006, F-010, F-031), and 3 MERGED historical aliases (F-017, F-022, F-027; excluded from active totals). Severity among active findings: 0 P0, 4 P1, 28 P2, 2 P3. The active register rows below contain F-001–F-037 excluding the three merged aliases.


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


| F-013 | Re-indexing or deleting a parent archive leaves nested extracted-document trees orphaned | Storage lifecycle / Archive indexing | Nested archive document lifecycle | P2 | CONFIRMED | 05 — Database & Storage | [05_DATABASE_STORAGE_AUDIT.md](05_DATABASE_STORAGE_AUDIT.md#7-confirmed-findings) |
| F-014 | Archive nesting limit in code (32) exceeds SQLite nested_depth constraint (2) | Schema / Cross-layer consistency | Archive entry persistence | P2 | CONFIRMED | 05 — Database & Storage | [05_DATABASE_STORAGE_AUDIT.md](05_DATABASE_STORAGE_AUDIT.md#7-confirmed-findings) |
| F-015 | Missing sqlite-vec rows are detected but embedding batch retrieval skips their existing canonical embeddings | Index consistency / Recovery | Embedding self-repair | P2 | CONFIRMED | 05 — Database & Storage | [05_DATABASE_STORAGE_AUDIT.md](05_DATABASE_STORAGE_AUDIT.md#7-confirmed-findings) |

### F-013 — Re-indexing or deleting a parent archive leaves nested extracted-document trees orphaned

- **Category:** Storage lifecycle / Archive indexing
- **Component:** Archive document graph, extracted document cache and blob retention
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed lifecycle mismatch; accumulation not runtime-measured
- **Scope:** Nested archive documents are separate rows in `extracted_documents`; their ownership is represented by `archive_entries.nested_document_id`.
- **Affected files and lines:** `src-tauri/src/storage/schema.rs:263–284`; `src-tauri/src/storage/archive.rs:157–219`, `417–462`.
- **Technical evidence:** `archive_entries.document_id` cascades when its parent extracted document is deleted, and `archive_entries.parent_id` cascades for entry trees. However, `archive_entries.nested_document_id` points to `extracted_documents(id)` with `ON DELETE SET NULL`, not ownership cascade. During re-indexing, `create_document` executes `DELETE FROM archive_entries WHERE document_id = ?1` (archive.rs:211–217) before rebuilding the entry graph. This deletes the only parent-entry links to prior nested archive documents but leaves those nested `extracted_documents` rows and their child sections/chunks/assets/embeddings/summary rows intact. Nested archive identity is keyed with an extractor version containing the parent entry ID (`1:<parent-id>`), so rebuilt parent entries use new IDs and create new nested document identities rather than reusing the now-orphaned records.
- **Trigger / reproduction conditions:** Index an archive containing a nested archive, then re-index the same root archive; or delete a root archive document while nested archive documents exist.
- **Mechanism:** Deleting parent archive-entry rows does not delete the nested extracted documents they referenced. The nested documents continue referencing their blobs, preventing blob cleanup; their document data is no longer reachable through the rebuilt parent archive tree.
- **Root cause:** The schema models the nested-document link as nullable reference cleanup (`SET NULL`) while the runtime treats nested archive documents as owned children of archive entries. No explicit orphan-pruning path was found in the inspected storage modules.
- **System impact:** Repeated re-indexing can accumulate unreachable nested extracted documents, chunks, sections, embeddings, summaries and retained blobs. Parent archive browsing no longer reaches old trees, but storage remains allocated.
- **Potential consequences:** Unbounded growth proportional to repeated nested-archive re-indexing; stale extraction records remain in the global content cache.
- **Recommended fix direction (not implementation):** Define explicit ownership and reuse semantics for nested archive documents. Before removing parent entry rows, collect nested document IDs and delete only those no longer referenced by any other archive entry or task/evidence relationship; perform graph cleanup transactionally and then run reference-aware blob cleanup. Alternatively use a stable nested-document identity independent of ephemeral entry IDs.
- **Dependencies / related findings:** F-014; Stage 9 performance/storage growth; Stage 13 archive lifecycle integration.
- **Acceptance criteria:** Re-indexing a nested archive repeatedly does not increase unreachable nested-document count; deleting a parent removes only nested documents with no remaining owners; all retained blobs have a live documented owner.
- **Discovered during:** Stage 5 — Database and Storage.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-014 — Archive nesting limit in code (32) exceeds SQLite nested_depth constraint (2)

- **Category:** Schema / Cross-layer consistency
- **Component:** Archive entry persistence
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed constraint mismatch; third-level nested fixture not executed
- **Affected files and lines:** `src-tauri/src/storage/schema.rs:263–284`; `src-tauri/src/storage/archive.rs:16–20`, `273–302`, `417–462`.
- **Technical evidence:** Runtime declares `MAX_NESTED_ARCHIVE_DEPTH: u8 = 32` and passes `depth + 1` into nested archive processing. Every entry insert writes `i64::from(depth)` to `archive_entries.nested_depth`. The schema CHECK constraint accepts only values between 0 and 2. The third nested archive level attempts to persist an entry with `nested_depth = 3`, which SQLite rejects with a CHECK constraint failure even though the runtime depth guard allows it.
- **Trigger / reproduction conditions:** A ZIP/TAR/GZIP archive chain deep enough to process an entry at depth 3 or greater.
- **Mechanism:** Archive traversal reaches a level permitted by the Rust constant but its first persisted entry violates the database constraint; the nested document processing returns an error and the nested archive is marked failed.
- **Root cause:** The archive depth policy was changed or widened in runtime code without aligning the persisted schema constraint.
- **System impact:** Effective supported nested archive depth is lower than the advertised/runtime limit. A sufficiently nested archive is only partially indexed and the nested branch fails at the database write boundary.
- **Potential consequences:** Users receive incomplete archive contents; diagnostics report archive indexing failure rather than a clear configured-depth limit.
- **Recommended fix direction (not implementation):** Align the schema constraint and runtime limit in one documented policy, including migration for existing databases if the accepted limit changes; add nested fixtures at boundary depths 2, 3 and the configured maximum.
- **Dependencies / related findings:** F-013; Stage 11 archive regression fixtures; Stage 13 archive-to-document integration.
- **Acceptance criteria:** The highest accepted depth is identical in runtime and schema; boundary fixtures at limit and limit+1 produce deterministic, explicit outcomes with no unexpected SQLite CHECK failure.
- **Discovered during:** Stage 5 — Database and Storage.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-015 — Missing sqlite-vec rows are detected but embedding batch retrieval skips their existing canonical embeddings

- **Category:** Index consistency / Recovery
- **Component:** Per-document embedding job recovery and sqlite-vec synchronization
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed control-flow mismatch; no runtime database corruption injected
- **Affected files and lines:** `src-tauri/src/storage/processing.rs:2687–2731`, `2908–2955`, `2958–3075`, `3117–3140`; regression test around `3655–3705`.
- **Technical evidence:** `reopen_completed_embedding_job_if_incomplete` explicitly treats a missing `document_vectors_nomic` row as incomplete and reopens a completed embedding job (processing.rs:2692–2729). But `get_document_embedding_batch` returns only chunks for which no canonical `embeddings` row exists for the model (2929–2938); it does not select chunks whose canonical embedding exists but whose sqlite-vec row is missing. `save_document_embedding_batch` writes both canonical embedding and vec0 row together (3041–3067), and finalization requires counts for chunks, canonical embeddings and vector rows all to match (3117–3139). The existing test verifies only that a missing vector causes the job to be reopened/claimed; it does not verify that the missing vector can then be rebuilt.
- **Trigger / reproduction conditions:** A document is marked embedding-complete, then a vector row is absent while the matching `embeddings` row remains (for example, after external/index-level loss or partial legacy state). Beginning indexing reopens the job.
- **Mechanism:** The reopened worker asks for an embedding batch, but the chunk is excluded because its canonical embedding already exists. No vector is regenerated or reinserted; finalization continues to fail the vector-count check.
- **Root cause:** Recovery completeness checks both canonical and vector tables, but work selection considers only canonical embedding absence. The self-healing state machine does not include a path to rebuild the secondary index from stored canonical vectors.
- **System impact:** The semantic index cannot self-heal this inconsistent state through the exposed batch workflow. Affected chunks remain unavailable to vector retrieval; repeated retries can leave the job pending/processing and fail finalization. FTS5 remains available.
- **Potential consequences:** Partial semantic retrieval and repeated background work without progress when a vec0 row is missing but the canonical embedding is intact.
- **Recommended fix direction (not implementation):** Add an explicit vector-repair path that reads and validates the persisted float32 vector from `embeddings` and inserts the missing vec0 row, or change the batch contract to return canonical vectors needing only vector-index restoration. Preserve claim ownership and transactionally verify both representations.
- **Dependencies / related findings:** Stage 6 AI/embedding flow; Stage 9 recovery/performance; Stage 11 index consistency tests; Stage 13 retrieval integration.
- **Acceptance criteria:** With canonical embedding present and vec0 row absent, a retry restores the vec0 row without requiring a new Ollama embedding call; finalization succeeds only after every chunk has both records; a regression test covers this exact split-brain state.
- **Discovered during:** Stage 5 — Database and Storage.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-016 | Agent Runtime Ollama calls bypass the frontend's process-local inference scheduler and model lifecycle tracking | AI integration / Resource scheduling | Cross-process Ollama coordination | P2 | CONFIRMED | 06 — AI & Ollama | [06_AI_OLLAMA_AUDIT.md](06_AI_OLLAMA_AUDIT.md#6-agent-runtime-ollama-path) |

### F-016 — Agent Runtime Ollama calls bypass the frontend's process-local inference scheduler and model lifecycle tracking

- **Category:** AI integration / Resource scheduling
- **Component:** React Ollama client, Node Agent Runtime, Mastra local gateway and Vision worker
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed architectural boundary; concurrent resource impact not runtime-measured
- **Scope:** The frontend's FIFO lease, interactive priority reservations, background-yield mechanism and last-model tracking coordinate only calls made through the React process. Agent Runtime is a separate Node child process and makes model requests through its own gateway and direct Vision fetch.
- **Affected files and lines:**
  - `src/ollamaClient.ts:47–130, 169–231, 256–430`
  - `src/App.tsx:1308–1312, 2684–2700`
  - `src-tauri/src/agent_runtime.rs:20–100`
  - `agent-runtime/src/config.ts:3–19`
  - `agent-runtime/src/local-gateway.ts:1–60`
  - `agent-runtime/src/mastra.ts:1–32`
  - `agent-runtime/src/runtime.ts:59–80, 122–127, 682–706`
  - `agent-runtime/src/workers/vision.ts:27–28, 90–125`
- **Technical evidence:** The frontend module owns an in-memory FIFO promise tail, interactive waiters/active operation counters, interactive session reservations, background operation guard and `lastOllamaModel`. The main chat turn reserves this scheduler for its lifecycle. The Tauri backend starts Agent Runtime as a distinct Node child process. Agent Runtime creates an OpenAI-compatible local Ollama gateway at `127.0.0.1:11434/v1`, used by planning, supervisor, document/data workers and tool-calling probe. Its Vision worker makes a separate raw `fetch` to `127.0.0.1:11434/api/chat`. None of these paths imports or calls the frontend scheduler, and no shared IPC lease with that scheduler is present in the inspected host bridge.
- **Trigger / reproduction conditions:** A frontend chat/embedding/Vision operation and an Agent Runtime planning, document/data, probe or Vision model request execute concurrently; or another process/client uses Ollama while the frontend believes its local scheduler owns the model.
- **Mechanism:** The frontend FIFO lease serializes only its own JavaScript calls. The Node child and any other Ollama client are outside that in-memory queue. Each process may request/load a different model, while the frontend's `lastOllamaModel` cannot observe the Agent Runtime model. The frontend's interactive reservation therefore does not reserve the Ollama server globally.
- **Root cause:** Inference resource coordination and model lifecycle state are implemented as process-local frontend state, while AI inference is also performed by a separate Agent Runtime process and by direct HTTP paths.
- **System impact:** The application cannot guarantee its stated one-model-at-a-time scheduling invariant across all Sonne inference paths. Concurrent model residency or inference may increase unified-memory pressure and resource contention.
- **Potential consequences:** Model eviction/reload churn, slower responses, increased RAM/CPU/GPU pressure or resource exhaustion on constrained devices. These consequences are plausible but were not measured in this static audit.
- **Recommended fix direction (not implementation):** Establish one authoritative cross-process Ollama scheduling/model-lifecycle coordinator, or explicitly redesign the resource policy around server-side model residency and bounded concurrency. Route Agent Runtime and Vision inference through a host-owned request/lease service or a shared IPC protocol; ensure cancellation, lease expiry and process crash release are covered. Avoid assuming a frontend-only mutex can coordinate independent processes.
- **Dependencies / related findings:** Stage 7 Agent Runtime orchestration; Stage 9 performance/scalability; Stage 11 concurrency and integration tests. Related to F-015 only as a separate model-workflow concern; no shared root cause.
- **Acceptance criteria:** Tests demonstrate that frontend chat, foreground query embeddings, background embeddings, Agent Runtime planning/document/data inference and Agent Runtime Vision cannot exceed the explicitly chosen global concurrency/residency policy; cancellation and child-process termination release leases; no process maintains stale model-residency state after another process unloads/loads a model.
- **Discovered during:** Stage 6 — AI and Ollama Integration.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-017 | Merged duplicate of F-009 — Rust execution timeout and task-scope loss | Agent Runtime / IPC / Cancellation | Rust↔Node task execution | P1 | MERGED | 07 — Agent Runtime | [F-009 canonical finding](FINDINGS_REGISTER.md#f-009--agent-execution-timeout-clears-task-host-scope-without-cancelling-the-runtime-execution) |
| F-018 | Planning task without persisted plan has no functioning cross-system recovery path | Agent Runtime / Recovery / Host bridge scope | Mastra restart, Rust task scope and React recovery | P2 | CONFIRMED | 13 — Cross-System Integration | [13_INTEGRATION_AUDIT.md](13_INTEGRATION_AUDIT.md#51-f-018--planning-recovery-has-no-functioning-cross-system-path) |
| F-019 | Recovered completed worker outputs are replaced with a reuse marker instead of restored | Agent Runtime / Result integrity | Worker recovery and frontend response assembly | P1 | CONFIRMED | 07 — Agent Runtime | [07_AGENT_RUNTIME_AUDIT.md](07_AGENT_RUNTIME_AUDIT.md#7-confirmed-finding-f-019--recovered-completed-worker-outputs-are-not-returned-to-react) |

### F-017 — Rust execution IPC timeout abandons the caller but does not cancel Node execution or preserve host task scope

- **Status:** MERGED — canonical finding: **F-009**.
- **Reason:** Same root cause, trigger, affected Rust↔Node execution boundary and impact as F-009. F-009 remains canonical because it was registered first; the richer cross-process evidence from this entry is retained in F-009.
- **Canonical severity/status:** P1 / CONFIRMED.
- **Historical source:** Stage 7 — Agent Runtime; revalidated during Stage 13.
- **Do not count F-017 separately.** Historical stage reports may continue to cite this ID.

### F-018 — Planning task without persisted plan has no functioning cross-system recovery path

- **Category:** Agent Runtime / Recovery / Host bridge scope
- **Component:** Mastra planning workflow, Rust task recovery query, Rust AgentRuntimeService task scope, React startup recovery
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed cross-system control-flow defect; crash/restart scenario not runtime-reproduced
- **Affected files and lines:**
  - `agent-runtime/src/workflows/task-planning.ts:100–128`
  - `agent-runtime/src/mastra.ts:14–20`
  - `agent-runtime/src/runtime.ts` — runtime initialization and `restartAllActiveWorkflowRuns()`
  - `src-tauri/src/storage/tasks.rs:2377–2407`
  - `src/App.tsx:700–742`
  - `src-tauri/src/agent_runtime.rs:174–190, 386–424`
- **Technical evidence:**
  1. The Rust recoverable-task query selects queued/planning/running/verifying tasks but further requires `status = 'queued' OR plan_json IS NOT NULL`. A task in planning without a persisted plan is excluded.
  2. React's startup recovery loop explicitly starts planning only for queued tasks without a plan. For a planning task with no plan, it reads the task, observes no plan and exits that recovery attempt without restarting planning.
  3. Mastra automatic workflow recovery is enabled. Runtime initialization starts Mastra workers and calls `restartAllActiveWorkflowRuns()` before an explicit Tauri planning/execution call assigns `RuntimeShared.active_task_id`.
  4. The Rust host-request dispatcher rejects all Node host requests unless `active_task_id` exists and matches the task ID. The field is initialized to `None`; only the explicit Rust `start_task_planning` and `execute_task` methods assign it.
  5. The task-planning workflow begins by calling the Rust host to read the task and persist runtime/status state. An automatically resumed workflow during sidecar startup therefore has no valid host task scope.
- **Trigger / reproduction conditions:** The application or Agent Runtime stops after canonical task status becomes planning but before the plan is persisted; the application is then restarted.
- **Mechanism:** The canonical Rust/React recovery path omits the planning-without-plan row. The alternative Mastra auto-recovery path starts before the Rust host task scope is restored, so the first task-scoped host RPC is rejected. The source does not contain a startup reconciliation step that binds the active Mastra run to the corresponding Rust task before resumption.
- **Root cause:** Recovery ownership is split between Mastra workflow snapshots and Rust task records, while Rust host authorization depends on an in-memory task scope that is only established by explicit Tauri commands. Startup workflow recovery bypasses that scope-establishment path.
- **System impact:** A task interrupted during planning can remain indefinitely in planning without a usable plan or an executable recovery path. It may never progress to evidence execution or final answer assembly.
- **Potential consequences:** Stuck task state, user-visible full-document analysis that cannot resume, and stale task records. The exact Mastra restart timing and failure result were not exercised.
- **Recommended fix direction:** Add a startup reconciliation handshake: enumerate active Mastra runs and canonical Rust tasks, validate their relationship, establish the authorized task scope before resuming a workflow, and restart planning when no recoverable workflow exists. Never trust a task ID supplied by Node as authorization by itself. Provide an explicit recoverable failure state if reconciliation cannot safely resume.
- **Dependencies / related findings:** F-017 execution timeout/scope lifetime; F-019 recovered worker output contract; Stage 8 task/history recovery; Stage 11 crash-injection validation; Stage 13 integration.
- **Acceptance criteria:** Inject termination before run creation, after run creation, after canonical planning status, during model generation and immediately before/after plan persistence. On restart, each task must either resume exactly once with a valid scoped host bridge or enter an explicit retryable/terminal state. No task may remain indefinitely in planning without a recoverable run or plan.
- **Discovered during:** Stage 7 — Agent Runtime; revalidated and upgraded during Stage 13 — Cross-System Integration.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- **Status rationale:** CONFIRMED because both configured recovery paths have a source-confirmed gap: React/Rust excludes the no-plan planning state, while Mastra automatic recovery starts without the Rust in-memory task scope required for host RPC. Runtime crash/restart reproduction remains NOT VERIFIED.
### F-019 — Recovered completed worker outputs are replaced with a reuse marker instead of restored

- **Category:** Agent Runtime / Result integrity
- **Component:** Worker recovery and React final-answer assembly
- **Severity:** P1 — High
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed cross-layer result-contract defect
- **Affected files and lines:**
  - `src-tauri/src/storage/tasks.rs:633–850`
  - `agent-runtime/src/runtime.ts:349–380`
  - `agent-runtime/src/runtime.ts:390–396`
  - `src/App.tsx:2420–2448`
- **Technical evidence:** Rust's execution manifest reads and returns persisted `output_json` for each task step. Runtime builds a map of prior steps. For a step already completed or skipped, it marks the dependency complete but appends an output object containing only `{ reused: true }`, discarding the output already returned in the manifest. React scans returned document/data worker outputs for `batches[].analysis` and throws if no non-empty analysis is found.
- **Trigger / reproduction conditions:** Execution is interrupted after a document or data step has completed and persisted output, but before the entire task is completed; startup recovery then resumes the task.
- **Mechanism:** The completed worker is skipped correctly for idempotency, but its persisted result is not included in the resumed execution response. Later verification can complete and the task can be marked completed, while React cannot reconstruct the original analysis batches.
- **Root cause:** The recovery branch treats completed steps only as dependency markers and fails to restore the durable step output into the runtime result contract.
- **System impact:** A recovered task can complete its evidence workflow but fail final-answer assembly because the frontend receives no analysis from completed document/data workers.
- **Potential consequences:** User sees a failed/incomplete answer despite persisted successful analysis; re-running completed model work is not currently used as a fallback.
- **Recommended fix direction (not implementation):** Return the canonical persisted step output when reusing completed steps. Keep SQLite as the source of truth and add a recovery integration test covering persisted document/data batches and final frontend assembly.
- **Dependencies / related findings:** F-017 timeout path can create interrupted execution windows; Stage 8 task/chat history; Stage 13 cross-system integration.
- **Acceptance criteria:** Persist completed document/data output, interrupt before task completion, resume, and assert the exact original batches are returned unchanged; React receives at least one valid analysis batch and final answer assembly succeeds; completed worker inference is not repeated.
- **Discovered during:** Stage 7 — Agent Runtime and Orchestration.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-020 | Re-extraction replaces document chunks but leaves final and intermediate Map-Reduce summaries cached | Memory / Context / Document summaries | Extraction-to-summary cache invalidation | P2 | CONFIRMED | 08 — Memory & Context | [08_MEMORY_CONTEXT_AUDIT.md](08_MEMORY_CONTEXT_AUDIT.md#42-confirmed-finding-f-020--re-extraction-does-not-invalidate-cached-summaries) |
| F-021 | Assistant stream output is persisted only at terminal completion/cancel/error, not during generation | Conversation persistence / Reliability | Streaming response durability | P2 | CONFIRMED | 08 — Memory & Context | [08_MEMORY_CONTEXT_AUDIT.md](08_MEMORY_CONTEXT_AUDIT.md#61-confirmed-finding-f-021--streaming-assistant-content-is-not-durably-checkpointed) |
| F-022 | Merged duplicate of F-002 — final assistant-message persistence failure is swallowed | Conversation persistence / Error handling | Assistant message persistence | P2 | MERGED | 08 — Memory & Context | [F-002 canonical finding](FINDINGS_REGISTER.md#f-002--assistant-response-persistence-failures-are-swallowed) |
| F-023 | Existing chats are persisted but there is no UI flow to select or reopen older chats | Conversation history / Missing functionality | Chat navigation | P2 | CONFIRMED | 08 — Memory & Context | [08_MEMORY_CONTEXT_AUDIT.md](08_MEMORY_CONTEXT_AUDIT.md#63-confirmed-finding-f-023--older-chats-cannot-be-selected-or-reopened-in-the-ui) |

### F-020 — Re-extraction does not invalidate cached summaries

- **Category:** Memory / Context / Document summaries
- **Component:** Document extraction persistence and Map-Reduce summary cache
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed persistence/cache invalidation defect; runtime reproduction not executed
- **Scope:** Reprocessing an extracted document under the same document identity while its content changes.
- **Affected files and lines:**
  - `src-tauri/src/storage/processing.rs:1226–1301`
  - `src-tauri/src/storage/processing.rs:2174–2192`
  - `src/documentSummaries.ts:330–372`
  - `src-tauri/src/storage/schema.rs:314–328`
- **Technical evidence:** The document save transaction updates the existing extracted document and deletes old assets, vectors, chunks and sections before saving replacement content. It reopens the embedding job but does not delete document_summary_parts or document_summaries. The Vision description update path explicitly deletes both summary tables when it changes document_chunks. The TypeScript cache returns a completed summary when model name and summarizer version match and summary text is non-empty. Intermediate-part validation checks ordinal, model, summarizer version, expected source chunk count and non-empty content, but not a source content revision or chunk fingerprint. Summary tables reference extracted_documents, not individual document_chunks, so replacing chunks does not cascade-delete the summary artifacts.
- **Trigger / reproduction conditions:** A document has a persisted completed summary and/or intermediate parts, then the same extracted_documents identity is reprocessed with changed chunks. Stale final summary is reused when model/version still match; stale intermediate parts may also be reused if their counts still match.
- **Mechanism:** The summary cache identity is document ID + model + summarizer version, while the underlying chunk set can be replaced without changing that identity. The cache-hit path returns before finalization's chunk-count check.
- **Root cause:** Summary artifacts are not bound to an immutable source-content revision, and the extraction replacement transaction omits summary invalidation.
- **System impact:** AI can receive facts from an earlier extraction instead of the current canonical document chunks. This is conditional; ordinary imports of an immutable same-version blob do not necessarily trigger it.
- **Recommended fix direction (not implementation):** Delete final summary and all intermediate stages in the same transaction that replaces chunks/sections/assets, or persist and validate a source-content revision/fingerprint for every summary artifact.
- **Dependencies / related findings:** File Intelligence extraction identity; Stage 5 storage consistency; Stage 13 extraction-to-summary integration.
- **Acceptance criteria:** Create summary and intermediate parts; reprocess the same document identity with changed chunks but identical chunk count; subsequent request must not return old summary or parts; rollback/failure must preserve consistent old state; add Rust invalidation and TypeScript cache-revision tests.
- **Discovered during:** Stage 8 — Memory, Context and Conversation History.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-021 — Streaming assistant content is not durably checkpointed

- **Category:** Conversation persistence / Reliability
- **Component:** React streaming response lifecycle and SQLite message row
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed control-flow gap; crash reproduction not executed
- **Affected files and lines:**
  - `src-tauri/src/storage/records.rs:120–297`
  - `src/App.tsx:1230–1270`
  - `src/App.tsx:1293–1304`
  - `src/App.tsx:2784–2788`
  - `src/App.tsx:2826–2841`
- **Technical evidence:** start_turn creates the assistant placeholder, normally with empty assistant_content. Stream chunks are accumulated in rawFull/pendingContent and reflected through React state updates. The SQLite update_message call is isolated in persistAssistantMessage and is called only after normal stream completion or cancellation/error handling.
- **Trigger / reproduction conditions:** App/process exits unexpectedly after one or more chunks have been displayed but before a terminal persistence call occurs.
- **Mechanism:** Partial answer text exists only in frontend memory until the terminal path invokes update_message. Abrupt exit bypasses that call, leaving the durable assistant row empty or at its last explicitly persisted content.
- **Root cause:** Streaming state and durable message state are separate, with no bounded checkpoint/flush during generation and no durable interrupted-generation marker.
- **System impact:** A user may lose visible partial assistant output after a crash or forced quit; restored chat can show an empty/incomplete assistant placeholder.
- **Recommended fix direction (not implementation):** Persist accumulated output periodically at a bounded cadence/batch size or maintain a durable generation checkpoint; mark unfinished generations explicitly on startup. Avoid a database write per token.
- **Dependencies / related findings:** F-022 terminal persistence failure; Stage 3 Tauri storage/IPC; Stage 9 performance/write amplification; Stage 13 generation lifecycle.
- **Acceptance criteria:** Terminate after partial visible output but before normal completion; restart must restore the partial text with interrupted status or show an explicit persisted cancellation/failure state; normal completion/cancel/error/crash cases tested; checkpoint frequency must not block streaming or create excessive writes.
- **Discovered during:** Stage 8 — Memory, Context and Conversation History.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-022 — Final message persistence failure is swallowed

- **Status:** MERGED — canonical finding: **F-002**.
- **Reason:** Same `persistAssistantMessage()` helper, same rejected `update_message` operation, same swallowed error and same unsaved-response impact. F-002 remains canonical and retains the higher P1 severity assigned in the earlier frontend audit; the P2 duplicate does not reduce it.
- **Canonical severity/status:** P1 / CONFIRMED.
- **Historical source:** Stage 8 — Memory, Context and Conversation History.
- **Do not count F-022 separately.** F-021 is distinct: it concerns the crash window before terminal persistence, not a failed terminal write.

### F-023 — Older chats cannot be selected or reopened in the UI

- **Category:** Conversation history / Missing functionality
- **Component:** Chat navigation in React frontend
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed missing UI capability; interactive runtime not executed
- **Affected files and lines:**
  - `src-tauri/src/storage/records.rs:86–109`
  - `src/App.tsx:624–686`
  - `src/App.tsx:2882–2907`
  - `src/components/ChatHeader.tsx:13–24`
  - `src/components/ChatHeader.tsx:48–80`
- **Technical evidence:** Rust exposes list_chats ordered by updated_at DESC. React calls list_chats only during startup and restores chats[0]. ChatHeader accepts onNewChat but has no selected-chat/list/onSelectChat interface. The new-chat handler creates a chat and clears the current view; no handler loads a prior chat by ID.
- **Trigger / reproduction conditions:** User creates multiple chats and wants to reopen a chat other than the latest one or the one currently displayed.
- **Mechanism:** Data remains in SQLite, but frontend exposes no navigation path to select it. Startup always restores only the most recently updated chat.
- **Root cause:** Multi-chat persistence exists without a corresponding chat-list/switching feature in the frontend.
- **System impact:** Older saved conversations are inaccessible through the current app UI, limiting practical use of persistent multi-chat history.
- **Recommended fix direction (not implementation):** Implement chat navigation that loads messages and composer attachments for the selected chat and invalidates prior session work while retaining session-generation guards.
- **Dependencies / related findings:** Stage 2 frontend lifecycle; Stage 3 command API; Stage 13 chat-switch and stale-async integration.
- **Acceptance criteria:** Create multiple chats, populate each, restart, select and reopen any chat; switching must prevent late results from prior chats mutating the selected chat; preserve message order, promptContent and exact attachment references; deleting one chat must not affect others/shared blobs.
- **Discovered during:** Stage 8 — Memory, Context and Conversation History.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


| F-024 | Streaming flush rescans the full accumulated response and updates the full transcript on every frame | Performance / Frontend | React streaming and transcript rendering | P2 | CONFIRMED | 09 — Performance & Scalability | [09_PERFORMANCE_AUDIT.md](09_PERFORMANCE_AUDIT.md#31-streaming-response-update-path) |
| F-025 | Chat startup restores attachments through one IPC request per message, fanning out over full history | Performance / Startup | Chat restoration and attachment hydration | P2 | CONFIRMED | 09 — Performance & Scalability | [09_PERFORMANCE_AUDIT.md](09_PERFORMANCE_AUDIT.md#33-startup-history-restoration) |
| F-026 | Binary asset upload and Rust decode create simultaneous copies of aggregate asset bytes | Performance / Memory | Document binary IPC bridge | P2 | CONFIRMED | 09 — Performance & Scalability | [09_PERFORMANCE_AUDIT.md](09_PERFORMANCE_AUDIT.md#43-binary-asset-upload-and-decode) |
| F-027 | Merged duplicate of F-010 — incoming Agent Runtime frame is allocated before size validation | Performance / Resource exhaustion | Agent Runtime stdout framing | P2 | MERGED | 09 — Performance & Scalability | [F-010 canonical finding](FINDINGS_REGISTER.md#f-010--agent-runtime-stdout-frame-limit-is-checked-after-unbounded-line-allocation) |

### F-024 — Streaming UI repeatedly scans the full accumulated response and re-renders the transcript

- **Category:** Performance / Frontend
- **Component:** React streaming response update and transcript rendering
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed repeated-work pattern; runtime performance impact not measured
- **Scope:** Long assistant responses, especially in long chats or with Markdown/code-heavy output.
- **Affected files and lines:**
  - `src/App.tsx:1224–1227`
  - `src/App.tsx:1229–1247`
  - `src/App.tsx:1250–1281`
  - `src/App.tsx:177–193`
  - `src/App.tsx:2724–2759`
  - `src/App.tsx:2911–2927`
  - `src/components/ChatMessage.tsx:34–43, 102–109`
- **Technical evidence:** Stream chunks are coalesced until requestAnimationFrame, which avoids one state update per transport chunk. Each flush appends pending text to rawFull, calls extractAnswer(rawFull), and calls updateAssistant. updateAssistant maps the complete messages array. The component tree maps all messages; ChatMessageItem is not memoized in the inspected source and parses assistant content on render.
- **Trigger / reproduction conditions:** Long-running generation that produces many visible flushes, especially with a large existing transcript and a growing assistant message.
- **Mechanism:** Each flush rescans an increasingly large accumulated string and traverses/copies the message array. The parent renders all transcript entries and assistant content parsing can repeat for unchanged messages. Repeated work grows with both response length and transcript size.
- **Root cause:** Streaming rendering is driven by whole-message state updates and full-transcript rendering rather than delta-local updates and stable unchanged message rendering.
- **System impact:** Potential increased CPU use, allocation/GC pressure and dropped UI frames for long responses/history. Actual frame drops or user-visible latency have not been measured.
- **Potential consequences:** Sluggish streaming, delayed input/UI response and degraded usability on resource-constrained devices.
- **Recommended fix direction (not implementation):** Make response extraction incremental where safe, isolate active-message updates, preserve stable message identities and avoid reparsing unchanged transcript entries. Consider virtualization only after large-history measurements.
- **Dependencies / related findings:** F-021/F-022 conversation durability; Stage 2 frontend rendering; Stage 13 streaming end-to-end integration.
- **Acceptance criteria:** Benchmark 1k/10k/50k-character streamed outputs in 10/100/1,000-message histories; record render counts, frame times, CPU and allocations; verify thinking-tag handling, cancellation, final flush, Markdown/code output and chat-session guards; unchanged historical messages should not reparse on every stream flush.
- **Discovered during:** Stage 9 — Performance & Scalability.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-025 — Chat restore issues one attachment IPC request per stored message

- **Category:** Performance / Startup
- **Component:** Startup chat restoration and attachment hydration
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed N+1 IPC pattern; runtime latency not measured
- **Scope:** Restoring chats with many stored messages and/or message attachments.
- **Affected files and lines:**
  - `src/App.tsx:617–655`
  - `src/App.tsx:659–684`
  - `src-tauri/src/storage/commands.rs:6–11, 133–139`
- **Technical evidence:** After list_messages returns the stored history, the frontend maps every non-system message and calls list_message_attachments separately for each message through Promise.all. The Rust command locks the shared Mutex<Storage> before querying the attachment rows.
- **Trigger / reproduction conditions:** Startup restores a chat with M non-system messages.
- **Mechanism:** The frontend creates M IPC calls and launches them concurrently. Each command competes for the same storage mutex, creating a burst of IPC requests around a serialized storage connection.
- **Root cause:** Attachment hydration is modeled as a per-message command instead of a batched history read.
- **System impact:** Startup hydration work and IPC/lock contention grow with message count. No specific latency threshold is claimed.
- **Potential consequences:** Slow startup/restore for long conversations and increased transient work while the UI waits to display the full restored history.
- **Recommended fix direction (not implementation):** Provide a bounded batched attachment hydration query keyed by chat/message IDs, or stage loading so the UI can display messages before resolving all attachment metadata. Preserve exact attachment version, ordering and purpose semantics.
- **Dependencies / related findings:** F-023 inaccessible older chats; Stage 5 storage/query behavior; Stage 13 chat restore and switching.
- **Acceptance criteria:** Measure 50/250/1,000/5,000-message restore with zero, sparse and dense attachments; compare IPC count, wall time, query count and lock wait; ensure exact attachment/message/version associations and graceful handling of deleted/missing references.
- **Discovered during:** Stage 9 — Performance & Scalability.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-026 — Binary document asset upload and decode create simultaneous asset-byte copies

- **Category:** Performance / Memory
- **Component:** Frontend binary IPC encoder and Rust binary document decoder
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed byte-copy operations; peak RSS not measured
- **Scope:** Extracted documents with embedded image/assets, especially near the 64 MiB aggregate asset limit.
- **Affected files and lines:**
  - `src/fileReader.ts:2319–2341`
  - `src/documentBinaryIpc.ts:11–33`
  - `src-tauri/src/storage/processing.rs:911–986`
  - `src-tauri/src/storage/processing.rs:989–1013`
- **Technical evidence:** The frontend encoder allocates one contiguous payload sized as prefix + JSON header + aggregate asset bytes, then copies each asset into it with payload.set. The Rust decoder deserializes the header and copies each corresponding payload slice into a new Vec using to_vec. The request body is decoded before it is dropped and before the storage worker is spawned. Limits permit up to 64 MiB aggregate assets.
- **Trigger / reproduction conditions:** A document with one or more embedded assets is uploaded for extracted-document persistence; impact is greatest near the aggregate asset-byte ceiling.
- **Mechanism:** The frontend payload contains a contiguous copy of all asset bytes. During Rust decoding, individual Vec copies are created while the raw IPC request body is still in scope. The source code therefore allows two representations of the aggregate asset bytes to coexist during decode, in addition to parser-owned buffers and metadata structures.
- **Root cause:** Binary IPC framing requires a contiguous frontend payload and the decoder materializes owned asset Vecs rather than retaining or streaming slices through the persistence operation.
- **System impact:** Peak transient memory can be materially higher than the source asset size during the transfer/decode boundary. Exact peak memory depends on WebView/Tauri transport and allocator behavior and has not been measured; do not interpret this as a measured 128 MiB RSS figure.
- **Potential consequences:** Memory pressure or allocation failure when processing asset-heavy documents on devices with constrained unified memory.
- **Recommended fix direction (not implementation):** Evaluate streaming/staged asset transfer or ownership/zero-copy alternatives where supported; keep per-asset and aggregate validation, attachment authorization, cancellation and atomic document persistence.
- **Dependencies / related findings:** Stage 4 asset extraction; Stage 5 blob storage; Stage 10 untrusted binary input; Stage 13 file pipeline integration.
- **Acceptance criteria:** Measure peak RSS on 16/32/64 MiB aggregate payloads; demonstrate reduced duplicate-byte residency; malformed lengths, count/size limits, cancellation, interrupted transfer and atomic rollback remain safe; no asset bytes are silently omitted.
- **Discovered during:** Stage 9 — Performance & Scalability.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-027 — Agent Runtime line reader allocates incoming frame before applying the 8 MiB limit

- **Status:** MERGED — canonical finding: **F-010**.
- **Reason:** Same `BufRead::lines()` / line-materialization-before-size-check mechanism, same 8 MiB configured limit and same unverified practical memory impact. F-010 remains canonical because it was registered first; Stage 9/10 evidence remains in the stage reports and canonical entry.
- **Canonical severity/status:** P2 / PROVISIONAL.
- **Historical source:** Stage 9 — Performance & Scalability; cross-referenced in Stage 10.
- **Do not count F-027 separately.** Runtime exploitability and memory impact remain unverified.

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

## Historical leads awaiting revalidation

The previous audit artifacts in `docs/TECHNICAL_AUDIT_2026-12-02.md`, `docs/AUDIT_FINDINGS_INDEX_2026-12-02.md` and `docs/AUDIT_CHECKPOINTS_2026-12-02.md` contain many `S*`, `R*`, `C*`, `D*` and `ST*` records. They are not copied into this register as confirmed findings. Each relevant item must be traced against the current source commit, checked for fixes/regressions/duplicates, then assigned a new `F-###` ID only if it remains valid.

## Required finding template

### F-XXX — [short title]

- **Category:**
- **Component:**
- **Severity:** P0 / P1 / P2 / P3
- **Status:** CONFIRMED / PROVISIONAL / FALSE POSITIVE / MERGED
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

| F-028 | Main Tauri WebView has no configured Content Security Policy | Security / WebView hardening | Tauri main application WebView | P2 | CONFIRMED | 10 — Security & Reliability | [10_SECURITY_RELIABILITY_AUDIT.md](10_SECURITY_RELIABILITY_AUDIT.md#10-findings) |

### F-028 — Main Tauri WebView has no configured Content Security Policy

- **Category:** Security / WebView hardening
- **Component:** Tauri main application WebView
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source/configuration confirmed; no exploit demonstrated.
- **Affected files and locations:** `src-tauri/tauri.conf.json` — `app.security.csp = null`; `src-tauri/src/storage/preview.rs` — separate preview-only CSP.
- **Technical evidence:** Main app configuration explicitly sets CSP to null. Tauri v2 official documentation states CSP protection is enabled only when configured. The preview handler's `default-src 'none'; sandbox` header applies to preview responses, not the main application document.
- **Trigger / reproduction conditions:** Static configuration inspection; effective packaged response headers still require runtime verification.
- **Mechanism:** The primary WebView document has no application-defined CSP, removing an important defense-in-depth layer against script injection.
- **Root cause:** Main WebView security policy was left unset.
- **System impact:** Any existing or future XSS/unsafe-rendering defect would have less browser-enforced containment. No injection path or exploit was established in this audit.
- **Potential consequences:** Increased impact of a separate script-injection vulnerability.
- **Recommended fix direction:** Design a least-privilege CSP for production and a constrained dev CSP based on actual Tauri IPC, local assets, custom scheme and required local Ollama connections; verify packaged behavior before shipping.
- **Dependencies / related findings:** F-007 preview lifecycle; F-027 IPC frame allocation; Stages 11 and 13.
- **Acceptance criteria:** Packaged WebView receives the intended policy; required local app functionality continues to work; untrusted/remote origins and inline execution are blocked unless explicitly justified; preview remains sandboxed.
- **Discovered during:** Stage 10 — Security & Reliability.
- **External reference:** https://v2.tauri.app/security/csp/

| F-029 | Root validation gate omits Agent Runtime test and integration checks | Testing / CI validation gap | Root scripts / Agent Runtime | P2 | CONFIRMED | 11 — Testing, CI/CD & Release | [11_TESTING_CICD_AUDIT.md](11_TESTING_CICD_AUDIT.md#4-agent-runtime-tests-and-local-smoke) |

### F-029 — Root validation gate omits Agent Runtime test and integration checks

- **Category:** Testing / CI validation gap
- **Component:** Root validation scripts and Agent Runtime
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence:** Root `package.json` `check` script runs root tests, frontend build, Rust formatting, Rust tests and cargo check. It does not invoke `npm --prefix agent-runtime run check` or `npm --prefix agent-runtime run integration:local`. `agent-runtime/package.json` separately defines those commands.
- **Mechanism:** A developer/automation invoking only the root validation gate can get a green result without running the Agent Runtime's own tests/build and local integration smoke.
- **Root cause:** Validation gates are split between manifests and are not composed into the root gate.
- **Impact:** Agent-specific regressions can evade the standard top-level validation sequence.
- **Reproduction:** Compare the scripts in both package manifests.
- **Recommended direction:** Compose required Agent Runtime tests/build into the root gate or document a mandatory separate command. Keep Ollama-dependent smoke explicitly separated from deterministic offline tests.
- **Acceptance criteria:** The documented validation sequence includes all required Agent Runtime checks; CI runs them; integration tests clearly identify local mock versus Ollama/model prerequisites.
- **Related findings:** F-008, F-009, F-016–F-019, F-027.
- **Discovered during:** Stage 11 — Testing, CI/CD & Release.

| F-030 | Mammoth is a declared but unused DOCX dependency | Dependencies / Unused dependency | Root npm dependencies | P3 | CONFIRMED | 12 — Dependencies & Libraries | [12_DEPENDENCIES_AUDIT.md](12_DEPENDENCIES_AUDIT.md#13-registered-findings) |
| F-031 | sqlite-vec 0.1.9 cosine distance has an upstream small-norm numerical risk | Dependency correctness / Vector retrieval | sqlite-vec + embedding boundary | P2 | PROVISIONAL | 12 — Dependencies & Libraries | [12_DEPENDENCIES_AUDIT.md](12_DEPENDENCIES_AUDIT.md#13-registered-findings) |

### F-030 — Mammoth is a declared but unused DOCX dependency

- **Category:** Dependencies / Unused dependency
- **Component:** Root npm dependencies
- **Severity:** P3 — Low
- **Status:** CONFIRMED
- **Evidence level:** Root manifest/lockfile and application runtime source inspection.
- **Affected files:** `package.json`, `package-lock.json`, active parser `src/fileReader.ts`.
- **Technical evidence:** Root manifest declares Mammoth 1.13.0. No Mammoth import or call was found in the inspected frontend/Agent Runtime application source. DOCX processing uses OfficeParser.
- **Mechanism:** A package is installed and locked without an observed runtime role.
- **Root cause:** An alternative DOCX parser remains after OfficeParser became the unified parser.
- **System impact:** Unnecessary dependency graph, installation surface and maintenance/license inventory.
- **Recommended fix direction:** Remove the direct dependency in a later implementation stage after a final repository-wide reference check; regenerate the lockfile and run clean install/build/tests. Do not add Mammoth as a fallback without a reproduced OfficeParser gap.
- **Acceptance criteria:** No Mammoth import/call remains or is required; manifest/lockfile no longer include it; DOCX fixtures still pass through OfficeParser; offline build remains successful.
- **Related findings:** Stage 4 File Intelligence; Stage 11 clean install/build validation.
- **Discovered during:** Stage 12 — Dependencies & Libraries.

### F-031 — sqlite-vec 0.1.9 cosine distance has an upstream small-norm numerical risk

- **Category:** Dependency correctness / Vector retrieval
- **Component:** sqlite-vec cosine KNN and Sonne embedding boundary
- **Severity:** P2 — Medium
- **Status:** PROVISIONAL
- **Evidence level:** Upstream issue/reproducer reported; Sonne runtime embedding distribution not measured.
- **Affected files:** `src-tauri/Cargo.toml`; `src-tauri/src/storage/schema.rs` (cosine vec0 table); `src-tauri/src/storage/processing.rs:2270–2285, 2960–2995`; `src/ollamaClient.ts:330–379`.
- **Technical evidence:** Upstream issue #324 reports non-finite cosine distances for very small but finite float32 vectors in sqlite-vec 0.1.9. The issue remains open in the inspected upstream state; PR #338 proposing double-precision accumulation was open. Sonne rejects non-finite values and wrong dimensions but does not enforce a minimum vector norm.
- **Mechanism:** Float32 squared-magnitude accumulation may underflow, producing non-finite cosine distances and incorrect KNN ordering.
- **Root cause:** Numerical limitation in the pinned vector extension combined with an application boundary that validates finite components but not vector norm.
- **System impact:** Potentially incorrect semantic retrieval if the configured Ollama embedding model returns vectors in the affected range.
- **Trigger:** A stored/query vector has finite components but a sufficiently small nonzero L2 norm.
- **Recommended fix direction:** Measure actual local Ollama embedding norms; add deterministic tiny-vector regression tests; verify finite distances and ordering; consider rejecting near-zero vectors or adopting a stable upstream fix after compatibility testing. Do not switch to an alpha build solely to address this.
- **Acceptance criteria:** Real model norm distribution is documented; stored/query vectors pass dimension, finite and safe-norm validation; tiny finite vectors cannot silently corrupt KNN ordering; FTS5 fallback remains usable; tests run against exact bundled SQLite/sqlite-vec.
- **Related findings:** File retrieval, FTS5 fallback, AI context retrieval, Stage 13 integration.
- **External evidence:** https://github.com/asg017/sqlite-vec/issues/324 ; https://github.com/asg017/sqlite-vec/pull/338
- **Discovered during:** Stage 12 — Dependencies & Libraries.


| F-032 | Vision worker serializes per-image 120-second requests and retries the entire stale batch | AI orchestration / Performance / Recovery | Agent Runtime Vision worker | P2 | CONFIRMED (source behavior; runtime impact not reproduced) | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#3-new-confirmed-source-finding) |
| F-033 | Concurrent archive-entry previews can associate stale content with the newly selected entry | UI async lifecycle / Data provenance | ArchiveBrowser | P2 | CONFIRMED (source-level race) | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#6-additional-frontend-files-reviewed) |

### F-032 — Vision worker serializes per-image 120-second requests and retries the entire stale batch

- **Category:** AI orchestration / Performance / Recovery
- **Component:** Agent Runtime Vision worker and task step retry loop
- **Severity:** P2 — Medium
- **Status:** CONFIRMED source behavior; exact user-observed 600-second failure not runtime-reproduced.
- **Affected files:** `agent-runtime/src/workers/vision.ts:88–175`; `agent-runtime/src/runtime.ts:264–267, 348–359, 403–485`; `agent-runtime/test/vision-worker.test.ts`; `agent-runtime/test/task-execution.test.ts`.
- **Technical evidence:** Vision makes one sequential Ollama request per image, each with a 120-second timeout. Task steps default to three attempts, and timeout/network failures are retryable. The document manifest is loaded before the worker step and reused during retries. Existing tests cover one successful image and generic retry behavior, but not a multi-image timeout on a later asset or retry from durable per-asset evidence.
- **Mechanism:** Multiple sequential image timeouts accumulate. A later-asset failure retries the complete worker using the old in-memory manifest, so assets successfully persisted earlier in the attempt may be analyzed again. Progress is only emitted after a successful asset is persisted.
- **Impact:** Long apparent stalls, duplicate local inference and delayed/failing completion for multi-image documents.
- **Recommended fix direction:** Add bounded batch deadlines, per-asset durable status/reload, failed-asset-only retries, in-flight progress/heartbeat and explicit cancellation/timeout semantics.
- **Acceptance criteria:** A retry resumes only unresolved assets; each asset has explicit status; total duration and current asset are observable; deterministic tests cover later-asset timeout, cancellation and persisted earlier evidence.
- **Related findings:** F-009, F-016, F-019.
- **Discovered during:** Stage 15 — Supplemental Review.

### F-033 — Concurrent archive-entry previews can associate stale content with the newly selected entry

- **Category:** UI async lifecycle / Data provenance
- **Component:** `src/components/ArchiveBrowser.tsx`
- **Severity:** P2 — Medium
- **Status:** CONFIRMED source-level race; runtime reproduction not performed.
- **Affected files:** `src/components/ArchiveBrowser.tsx:153–225, 310–365, 400–412`.
- **Technical evidence:** Multiple archive entries remain selectable while a preview request is in flight. Each asynchronous read writes to shared preview/loading state without a request token or AbortController. The add-to-context action combines the currently selected entry metadata with the shared preview content.
- **Mechanism:** If entry A's request finishes after entry B is selected, A's content can be displayed/added to context with B's path and entry ID.
- **Impact:** Incorrect archive evidence can enter chat context with false source attribution.
- **Recommended fix direction:** Bind preview content to exact entry ID and commit state only for the active request; cancel or supersede stale requests.
- **Acceptance criteria:** A deterministic delayed-A/fast-B test proves only B content is displayed and added to context; stale completions cannot clear active loading state.
- **Related findings:** F-005, F-007, F-013, F-014.
- **Discovered during:** Stage 15 — Supplemental Review.


| F-034 | Product architecture and model specification documents are materially stale against audited source | Documentation / Configuration governance | Root specifications and docs | P3 | CONFIRMED | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#9-product-documentation-and-model-policy-review) |

### F-034 — Product architecture and model specification documents are materially stale against the audited source

- **Category:** Documentation / Configuration governance
- **Component:** Root specifications and `docs/`
- **Severity:** P3 — Low
- **Status:** CONFIRMED
- **Affected files:** `docs/MASTER_SPECIFICATION.md`, `docs/ARCHITECTURE.md`, `README.md`, `Model_Configuration_Architecture.md`, `Model_Parameters_Specification.md`, `src/modelRouting.ts`, `Modelfile.pro-ai`, `Modelfile.gemma`.
- **Technical evidence:** The master specification and architecture document describe chats/history as missing or in-memory-only and describe an older app without current storage/test/runtime boundaries. The current source contains Rust/SQLite persistence, Agent Runtime, separate Ollama client, and root tests. Model documents identify base model IDs that differ from the active routing identifiers in `src/modelRouting.ts`.
- **Impact:** Stale design assumptions can cause duplicated implementation, incorrect model configuration, and unsafe planning decisions.
- **Recommended fix direction:** Preserve historical documents but label their source date/commit; designate one current architecture source; update current-state and model-ID claims after implementation decisions are approved.
- **Acceptance criteria:** Current docs accurately describe persisted chat/file/task architecture and active model IDs; historical snapshots are clearly labeled; README documents all required validation gates.
- **Related findings:** F-001, F-029, F-030.
- **Discovered during:** Stage 15 — Supplemental Review.


| F-035 | CI does not run the complete validation matrix on the active source branch | CI/CD / Validation coverage | GitHub Actions workflows | P2 | CONFIRMED | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#10-ci-integration-harness-and-repository-automation-review) |
| F-036 | Agent Runtime CI automatically commits and pushes Rust formatting changes | CI/CD / Repository mutation | agent-runtime.yml | P2 | CONFIRMED | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#10-ci-integration-harness-and-repository-automation-review) |

### F-035 — CI does not run the complete validation matrix on the active source branch

- **Category:** CI/CD / Validation coverage
- **Component:** GitHub Actions branch/path filters and validation scripts
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Affected files:** `.github/workflows/agent-runtime.yml`, `.github/workflows/macos-check.yml`, `package.json`, `agent-runtime/package.json`.
- **Technical evidence:** Workflow branch filters are fixed to historical branches and omit `fix/agent-coverage-integrity-20261202`. Root `npm run check` does not run Agent Runtime tests/build. Agent Runtime CI does not run the root test/build suite. macOS CI prepares the Agent Runtime bundle but does not run Agent Runtime tests or local integration.
- **Impact:** No single CI path guarantees the full frontend + Rust + Agent Runtime validation matrix on every active branch.
- **Recommended fix direction:** Define a complete required PR validation matrix for all supported branches; separate macOS packaged validation.
- **Acceptance criteria:** Every supported PR branch runs root tests/build, Agent Runtime tests/build, Rust fmt/tests/check and required integration gates.
- **Related findings:** F-029.
- **Discovered during:** Stage 15 — Supplemental Review.

### F-036 — Agent Runtime CI automatically commits and pushes Rust formatting changes

- **Category:** CI/CD / Repository mutation
- **Component:** `.github/workflows/agent-runtime.yml`
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Affected files:** `.github/workflows/agent-runtime.yml:37–38, 78–94`.
- **Technical evidence:** The workflow grants `contents: write`, runs mutating `cargo fmt`, then stages `src-tauri`, creates a commit and pushes it directly to the triggering branch when checks pass.
- **Impact:** CI mutates reviewed branches without human review of the diff and can race with developer pushes; write permissions expand workflow compromise impact.
- **Recommended fix direction:** Use read-only `cargo fmt -- --check`; require a reviewed correction commit; remove write permissions unless separately justified.
- **Acceptance criteria:** CI does not push to user branches; formatting drift fails with a clear diagnostic; default workflow permissions are read-only.
- **Related findings:** F-029 and release integrity.
- **Discovered during:** Stage 15 — Supplemental Review.


| F-037 | Full-document Map-Reduce has per-request timeouts but no total deadline or fine-grained progress | AI orchestration / Performance / UX observability | Full-document analysis pipeline | P2 | CONFIRMED source behavior; exact run not reproduced | 15 — Supplemental Review | [15_SUPPLEMENTAL_REVIEW.md](15_SUPPLEMENTAL_REVIEW.md#12-full-document-map-reduce-duration-path--600-second-symptom-correlation) |

### F-037 — Full-document Map-Reduce has per-request timeouts but no total deadline or fine-grained progress

- **Category:** AI orchestration / Performance / UX observability
- **Component:** Full-document analysis and Map-Reduce summary engine
- **Severity:** P2 — Medium
- **Status:** CONFIRMED source behavior; exact user run not runtime-reproduced.
- **Affected files:** `src/App.tsx:1590–1685`; `src/documentSummaries.ts:164–245, 430–604`.
- **Technical evidence:** Full-document analysis loops over attached documents sequentially. Each document summary performs sequential Map and Reduce model calls. Each individual call has a 120-second timeout, but the complete document or multi-document operation has no total deadline. Adaptive output-limit splitting can add further model calls. Frontend progress updates occur at document boundaries, not at each Map/Reduce group.
- **Mechanism:** Five model calls each reaching their 120-second timeout can account for approximately 600 seconds; multi-document analysis can take longer. The user sees the same coarse document-level progress while several sequential model requests execute. If a document fails, the full request returns an error even though prior summary parts may already be durable.
- **Impact:** Long apparent stalls and eventual full-analysis failure with partially completed summary work.
- **Recommended fix direction:** Add total request/document budgets, stage/group progress, resumable partial-result reporting and continuation from durable Map/Reduce checkpoints.
- **Acceptance criteria:** Progress identifies document, stage and group; global/per-document deadlines are bounded; failures return structured partial results; retries reuse valid saved parts and only regenerate missing stages; cancellation terminates the active stream.
- **Related findings:** F-016, F-020, F-032, F-029.
- **Discovered during:** Stage 15 — Supplemental Review.

