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
