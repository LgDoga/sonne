# SONNE — Frontend Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Scope: React/TypeScript frontend, user-facing chat lifecycle, UI components, frontend IPC, Ollama client coordination, context routing, attachment/preview interactions, and available frontend tests.
- Evidence method: GitHub remote source inspection at the pinned commit, line-range review, repository test-file inventory and package-script review. No local test/build/runtime execution was available in this audit session.

## 1. Executive assessment

The frontend is a functional orchestration layer, not a thin presentation client. It owns chat restoration, model discovery, context construction, attachment-processing coordination, document retrieval and summarization, optional Agent Runtime workflows, Ollama request scheduling, streaming UI updates, cancellation, and persistence of assistant output.

The code contains useful protective mechanisms:
- chat-session generation guards prevent some stale async results from overwriting a newer chat;
- message sending is guarded by a synchronous ref lock;
- generation has an AbortController, explicit stream abort, an idle watchdog and request disposal;
- Ollama calls share a FIFO lease and interactive work can reserve priority over background embeddings;
- document extraction uses shared-operation/single-flight coordination and cancellable queue helpers;
- attachment preview object URLs are revoked during effect cleanup;
- attachment processing UI prevents duplicate processing for an attachment ID within the mounted component;
- history selection is separated into a tested helper and the full conversation remains stored separately from the reduced model context.

However, critical error boundaries are incomplete. Some persistence and startup failures are swallowed into console logs, while pre-generation IPC failures can escape the async event handler without a user-visible error. The frontend test suite validates several pure helpers, but does not exercise the React application, components, chat restoration, Tauri IPC lifecycle, generation/stream cancellation, or preview interactions.

## 2. Reviewed frontend structure

### Main application
- `src/main.tsx`: React root and StrictMode mount.
- `src/App.tsx`: 2,972 lines; central state and orchestration for chat, attachments, model routing, context, document processing, agent workflows, Ollama streaming and UI composition.

### Domain helpers
- `src/modelRouting.ts`: intent classification, mode/model/backend selection and request-body construction.
- `src/ollamaClient.ts`: local Ollama request serialization, abortable fetch, interactive/background leases, chat streaming, Vision and embeddings.
- `src/ollamaLifecycle.ts`: model unload selection.
- `src/contextManager.ts`: context budget estimation, history selection and truncation helpers.
- `src/fileReader.ts`: attachment reading, archive/document extraction coordination, chunk/asset preparation and embedding job coordination.
- `src/attachmentResolver.ts`: historical attachment reference resolution.
- `src/documentBinaryIpc.ts`: binary IPC payload encoding.
- `src/documentChunking.ts`, `src/documentSummaries.ts`, `src/documentSummaryBudget.ts`, `src/officeAssetMapping.ts`: document context helpers.

### UI components reviewed
- `ChatHeader.tsx`, `ChatInput.tsx`, `ChatMessage.tsx`;
- `FileAttachments.tsx`, `FilePreviewPane.tsx`, `ArchiveBrowser.tsx`;
- supporting message/preview components referenced by the main app.

## 3. State ownership and React lifecycle

### 3.1 State concentration

The App component owns a large cross-domain state surface: model list/loading, model and mode selection, thinking toggle, messages, composer text, attachments, selected attachment, archive context, chat ID, edit index, generation status, model activity, elapsed time and generated preview. Refs separately coordinate send locking, chat-session identity, active generation and generation IDs.

This confirms the Stage 1 architecture finding F-001. The additional frontend review establishes that these states are coupled to multiple async lifecycles and direct Tauri commands. Extraction should be responsibility-based and follow behavior coverage, not be a blind file split.

### 3.2 Chat restoration

At `src/App.tsx:613–696`, startup restoration:
1. requests chat list;
2. checks an `active` flag and captured chat-session number;
3. creates a new chat if the list is empty, otherwise selects `chats[0]`;
4. concurrently fetches messages and composer attachments;
5. fetches message attachments for every non-system message through a nested `Promise.all`;
6. restores React message/composer state.

The effect cleanup sets `active = false`, and checks are present after the main asynchronous boundaries. This is a useful stale-result guard.

**Gap:** the catch at approximately `src/App.tsx:689–691` only writes to the developer console. There is no startup error state, retry action or visible recovery UI. If `list_chats`, `create_chat`, or any restore IPC call fails, `chatId` can remain empty or the restored conversation can remain unavailable while the UI still renders the normal empty chat surface. The send path then only logs that the chat is not initialized and returns. This is F-004.

The implementation also assumes the first returned chat is the intended latest chat (`chats[0]`). Whether the backend guarantees ordering must be checked in Stage 3; this is not classified as a frontend defect until that contract is inspected.

The nested per-message attachment lookup is unbounded fan-out. Large histories could create many concurrent IPC calls; actual contention and user impact require runtime measurement and backend lock analysis, so this remains a performance lead rather than a finding.

### 3.3 Other effects

- Prism language modules load asynchronously; failures are silently ignored. Syntax highlighting may be incomplete without affecting chat content.
- Ollama model discovery calls `GET /api/tags`. A non-OK response or thrown error is swallowed; `modelsLoaded` is still set true in `finally`. There is no retry or explicit offline state in this effect. A never-settling local request has no explicit timeout. This needs runtime verification before severity is assigned.
- Generation elapsed time uses a 100 ms interval and cleans it up when generation stops.
- Auto-scroll runs whenever `messages` or `isGenerating` changes, using smooth scrolling. Since streaming updates message state repeatedly, animation churn and long-history cost should be benchmarked; no performance defect is claimed without measurement.
- No App-level unmount cleanup was found for an active generation. The application root is normally long-lived, so this is a lifecycle lead rather than a confirmed user-path failure.

## 4. Send lifecycle, errors and persistence

### 4.1 Pre-generation IPC failure — F-003

`handleSend()` at `src/App.tsx:922–932` sets the synchronous send lock, awaits `handleSendInternal()`, and resets the lock in `finally`; it has no `catch`.

Two branches in `handleSendInternal()` invoke `start_turn` before entering the main generation `try/catch`:
- unavailable-model branch: around `src/App.tsx:999–1010`;
- normal/image branch: around `src/App.tsx:1100–1113`.

Both calls can reject. `ChatInput.tsx` invokes the async callback with `void onSend()` from both the button and Enter-key path, without attaching a rejection handler. Consequently, a rejected `start_turn` (for example, a database/IPC failure) escapes the UI handler as an unhandled Promise rejection; no inline chat error or retry state is created. The send lock is reset, but the user receives no reliable explanation. This is confirmed from the call chain; runtime reproduction was not run.

### 4.2 Assistant response persistence failure — F-002

`src/App.tsx:1293–1308` defines `persistAssistantMessage()`. It calls `invoke("update_message", ...)` but catches any failure and only logs it. It does not return a failure status, rethrow, update UI state, or schedule retry.

The normal text turn first creates the assistant row with empty content through `start_turn` (around lines 1100–1113). After streaming, the UI is updated with the generated content and `persistAssistantMessage(extractAnswer(rawFull))` is awaited. Since the helper suppresses persistence errors, the flow can complete with the answer visible in the current in-memory UI even though the durable assistant message remains empty. After app restart/restoration, the generated answer may therefore be missing from history. The same helper is used for cancellation/partial output and generation-error persistence.

This is a confirmed durability/error-reporting defect with potentially high impact on generated user work. No actual SQLite failure was induced in this read-only audit, so the failure condition is established by control flow rather than a reproduced database incident.

### 4.3 Generation and streaming

The reviewed stream path has several positive safeguards:
- generation is assigned an ID and AbortController;
- active generation is stored in a ref;
- pending output is coalesced through `requestAnimationFrame`;
- content updates are ignored if the chat-session changed or the generation ID is stale;
- thinking-channel content is not displayed;
- an idle watchdog aborts after 120 seconds without stream data;
- the Ollama stream exposes abort/dispose and is disposed in `finally`;
- normal completion, cancellation and error branches update the assistant UI and attempt persistence.

Remaining questions for Stage 6/13:
- whether all internal model calls made before the final chat stream receive the same cancellation signal;
- whether every path releasing the interactive Ollama reservation is reached when errors occur before the main `try`;
- whether cancellation of Agent Runtime tasks is durable and acknowledged before the frontend treats the request as cancelled;
- whether partial output semantics are consistent between UI and SQLite.

The main generation `try/finally` begins only after `start_turn`, message-state setup, generation setup and reservation creation. Therefore, the earlier IPC failure finding is not covered by the later catch/finally.

## 5. Ollama client and local request scheduling

`src/ollamaClient.ts` provides:
- parent-signal forwarding and timeout composition;
- one FIFO lease shared across Ollama operations;
- interactive waiter/active counters;
- explicit interactive session reservations;
- abort propagation into the SDK's fetch implementation;
- best-effort unloading of the previous model;
- separate chat, Vision, embedding and background-embedding operations.

This is a deliberate resource-control layer for a local machine with constrained unified memory. Background embeddings yield when interactive work is active or queued. The App reserves an interactive session across the complete user turn, rather than only around the final chat stream.

Observed limitations/questions:
- `createEmbeddings()` has a 60-second timeout but callers such as preview search do not pass an AbortSignal.
- model unloading uses a separate raw `fetch` with a 10-second timeout; unload failures are logged and the next model request proceeds.
- model discovery in App uses a separate raw fetch path rather than a shared health/discovery abstraction.
- actual FIFO fairness, timeout behavior under queued cancellation, and model residency under simultaneous UI activity require runtime tests; the helper test suite includes Ollama lifecycle selection but does not exercise this full client concurrency behavior.

No cloud API path was found in the reviewed frontend Ollama client; all displayed host constants target loopback. This does not replace the separate Agent Runtime endpoint review in Stage 6.

## 6. Attachments, file preview and archive UI

### 6.1 Attachment processing coordination

`FileAttachments.tsx` tracks attachment IDs in a ref set to avoid starting the same processing operation twice in the mounted component. Its effect marks the component disposed on cleanup and suppresses state updates from late processing callbacks. The underlying shared processing operation is not cancelled merely because the component unmounts; this appears intentional because another consumer may await the same shared operation.

The component also subscribes to `attachments-imported`, `attachments-import-error` and webview drag/drop events. The listener setup handles unmount during asynchronous registration by immediately unregistering listeners after setup completes. This is a good lifecycle safeguard.

**Provisional lead — native file-picker import guard:** `importPaths()` sets `importInProgress.current = true` and `isImporting = true`, but `openFileDialog()` only checks the ref and invokes `import_attachments`; it never sets either busy value. The attach button is disabled only when `isImporting` is true. Repeated clicks can therefore invoke the picker command more than once from the frontend. Whether Rust serializes/rejects duplicate picker invocations is not yet verified; recheck against the command implementation in Stage 3 before confirming impact.

### 6.2 Preview search cancellation — F-007

`FilePreviewPane.tsx:43–88` performs a local embedding request followed by a Tauri document-search command. The function has no AbortController or mounted/request-generation guard. The component's preview-loading effect does have a `cancelled` flag and object-URL cleanup, but that cleanup does not cover `searchDocuments()`.

Closing the pane unmounts the component but does not cancel the in-flight `createEmbeddings()` request or the subsequent `search_attachment_documents` IPC call. The embedding helper accepts a signal but the preview does not supply one; the helper can wait up to its 60-second timeout and participates in the shared interactive Ollama queue. A closed preview can therefore continue consuming Ollama/IPC resources and can delay a later user generation. This is source-confirmed cancellation absence; the exact user-visible delay depends on timing and needs a runtime test.

### 6.3 Preview loading and object URLs

The file-preview loading effect uses a cancellation flag to avoid state updates after cleanup and revokes a created object URL. The dependency list includes reference ID, chat ID, filename, MIME type and original size, but does not include `attachmentVersionId` or `versionNumber`. If the same reference ID can point to a changed immutable version without changing those other fields, the preview may remain stale. Whether this state transition is reachable depends on storage semantics and is deferred to Stage 5; not registered as a finding.

### 6.4 Clipboard import feedback

The chat input intercepts image paste, reads the image into an ArrayBuffer and invokes `import_clipboard_image`. Failure is only logged to the console; there is no error callback/inline state from ChatInput. This is a low-severity UX/error-feedback gap and is recorded as a review note, not a separate finding, to avoid inflating the register with minor symptoms.

### 6.5 Archive browser

Archive entry listing uses an effect-local active flag and suppresses state updates after cleanup. Archive preview reads content in bounded chunks and checks returned byte counts. The full archive import/entry identity and backend error contracts are reserved for Stage 4/5. Interactive entry reads do not show an equivalent per-operation cancellation token in the reviewed portion; test before classifying.

## 7. Context and history

The App retains full UI history and builds a model-only history from messages explicitly marked `includeInHistory`. It uses `promptContent` where present, preserving the user-visible message separately from the model context. `selectHistory()` then reduces older history against a computed context budget. If fixed system + current-user content exceeds the estimated budget, the code logs a warning and sends without history rather than silently truncating the current request.

The context manager is a separate pure helper with tests. The frontend test suite covers context-budget behavior, but not the integration that assembles fullHistory, document context sections, image payloads and final Ollama messages. This integration remains unverified.

## 8. Tests and coverage

Root `package.json` defines the frontend test script as Node's built-in test runner over:
- `contextManager.test.ts`;
- `modelRouting.test.mjs`;
- `routerV2.test.mjs`;
- `ollamaLifecycle.test.ts`;
- `ollamaMetrics.test.ts`;
- `attachmentResolver.test.ts`;
- `documentSummaryBudget.test.ts`;
- `documentPipeline.test.ts`.

The repository tree at the pinned source commit contains no frontend React component or App integration test files. Root package dependencies do not include a React component testing library or browser E2E framework. Thus there is no automated coverage visible for:
- startup chat restoration and failure recovery;
- send handler / Tauri IPC rejection behavior;
- React state transitions during streaming;
- cancellation and unmount cleanup;
- FileAttachments listener lifecycle and duplicate imports;
- FilePreviewPane search cancellation/object URL behavior;
- end-to-end attachment-to-answer context assembly.

This is F-005: a confirmed frontend verification gap. It does not imply that the pure helper tests are ineffective; rather, they do not cover the critical React/IPC workflows that own most frontend orchestration risk.

No test command was executed during this remote-only stage. The existence of test files is not evidence that they currently pass.

## 9. Findings

### F-002 — Assistant response persistence failures are swallowed

- Severity: P1 — High.
- Status: CONFIRMED.
- Evidence: `src/App.tsx:1293–1308`; helper call sites after successful stream completion and cancellation/error handling around lines 2820–2850.
- Mechanism: failed `update_message` is caught and logged; the helper resolves normally.
- Root cause: durable persistence failure is treated as a non-fatal logging event even though SQLite contains the only restored history source.
- Impact: generated assistant output may be visible only in current React memory and disappear after restart.
- Trigger: `update_message` rejects after an assistant response/partial response has been generated.
- Fix direction: propagate a typed persistence result; distinguish generated-but-not-saved from saved; keep retry/recovery possible; do not report durable completion until persistence is confirmed.
- Acceptance criteria: injected `update_message` failure is visible in UI and recoverable; no silent loss after restart; successful responses still persist exactly once.
- Related stages: 3, 5, 8, 11, 13.

### F-003 — Pre-generation turn creation failures escape the UI handler

- Severity: P2 — Medium.
- Status: CONFIRMED.
- Evidence: `src/App.tsx:922–932` (`try/finally` without catch); `src/App.tsx:999–1010` and `1100–1113` (`start_turn` before generation try); `src/components/ChatInput.tsx:60–74` and send button handler (async callback invoked with `void`).
- Mechanism: rejected Tauri IPC promise propagates through `handleSend` into an event callback that does not observe the rejection.
- Root cause: the send boundary protects the lock but not the whole operation's error contract.
- Impact: no user-visible explanation or retry state for a failure that prevents the turn from being created; unhandled rejection in the WebView.
- Trigger: `start_turn` or another pre-generation awaited operation rejects.
- Fix direction: make the top-level send boundary own typed error presentation for every stage, including turn creation.
- Acceptance criteria: mocked IPC rejection produces a visible recoverable error, no unhandled rejection, and the send lock is released.
- Related stages: 3, 5, 11, 13.

### F-004 — Chat restoration failures are only logged and leave the app without a usable session

- Severity: P2 — Medium.
- Status: CONFIRMED.
- Evidence: `src/App.tsx:613–696`, catch around `689–691`; `chatId` initially empty; send flow checks empty `chatId` and only logs/returns.
- Mechanism: any restore IPC failure exits the effect without setting a visible error/retry state or guaranteeing a fallback chat.
- Root cause: startup restoration has no explicit UI state machine for loading, failed, recovered and ready.
- Impact: user can see an empty-looking chat while existing history was not restored; sending is blocked by an internal console-only check.
- Trigger: failure in `list_chats`, `create_chat`, `list_messages`, `list_composer_attachments` or per-message attachment lookup.
- Fix direction: model startup as explicit loading/ready/error states; surface retry and safe fallback behavior without creating duplicate chats.
- Acceptance criteria: each startup failure has visible actionable feedback; a recoverable session is established or send remains explicitly disabled; no duplicate empty chat on retry/StrictMode.
- Related stages: 3, 5, 8, 11, 13.

### F-005 — Critical React/IPC workflows have no automated frontend integration coverage

- Severity: P2 — Medium.
- Status: CONFIRMED.
- Evidence: root `package.json` test script and recursive tree at pinned source SHA; test files cover pure helpers, while no App/component/E2E frontend tests are present.
- Mechanism: core UI orchestration paths have no automated regression tests in the repository.
- Root cause: tests are concentrated on pure helper functions and do not mount React components or exercise the Tauri boundary.
- Impact: changes to chat restoration, send/persistence errors, streaming, cancellation and attachment UI can regress without a frontend test detecting it.
- Trigger: future change to any of the untested workflows.
- Fix direction: introduce a minimal test seam for Tauri IPC and add focused component/integration tests before broad frontend extraction. Select test libraries only after the dependency audit.
- Acceptance criteria: tests cover restore success/failure, start_turn failure, persisted response failure, streaming/cancel, file import event lifecycle and preview unmount cancellation; CI runs them.
- Related stages: 3, 11, 13.

### F-006 — Native file-picker path does not activate the frontend import guard

- Severity: P2 — Medium.
- Status: PROVISIONAL.
- Evidence: `src/components/FileAttachments.tsx:287–302` sets the guard for drag/drop path imports; `305–319` checks the guard but does not set it or set `isImporting`; attach button is disabled only by `isImporting`.
- Mechanism: repeated button clicks can dispatch multiple `import_attachments` commands before an import event resets the guard.
- Root cause: the native picker path does not participate in the same in-progress state transition as drag/drop imports.
- Impact: possible overlapping dialogs/import requests; backend behavior and user-visible duplication are not verified.
- Trigger: user activates the attach button repeatedly while the native picker command is pending.
- Fix direction: unify picker and drag/drop import lifecycle behind one explicit state machine after verifying the Rust command contract.
- Acceptance criteria: repeated activation while pending cannot start a second import; success/failure always releases busy state.
- Related stages: 3, 4, 11, 13.

### F-007 — Preview document search is not cancelled when the preview pane closes

- Severity: P2 — Medium.
- Status: CONFIRMED.
- Evidence: `src/components/FilePreviewPane.tsx:43–88`; `src/ollamaClient.ts:330–378` (60-second embedding timeout and optional signal); preview search calls `createEmbeddings(OLLAMA_HOST, [query])` without a signal.
- Mechanism: unmount cleanup only cancels preview loading and revokes image URL; it does not own the search promise or cancel its Ollama/IPC requests.
- Root cause: search lifecycle is not tied to the component lifetime.
- Impact: a closed preview can continue occupying the shared Ollama interactive queue and later issue a database search; this can delay other interactive model work.
- Trigger: start a preview search, then close the preview before embedding/search completes.
- Fix direction: give each search a cancellable lifecycle and suppress stale results after unmount or query replacement.
- Acceptance criteria: closing preview aborts the embedding and prevents later search IPC; no state updates after unmount; later chat generation is not blocked by abandoned preview work.
- Related stages: 3, 6, 9, 11, 13.

## 10. Additional review leads (not promoted to findings)

1. **Model discovery:** no explicit timeout/retry/offline UI in the App effect; verify whether the local fetch can remain pending and whether there is a deliberate refresh path.
2. **History attachment fan-out:** nested `Promise.all` creates one IPC request per restored message; benchmark large histories and inspect backend connection/lock behavior.
3. **Smooth auto-scroll during streaming:** effect runs on every message state change; benchmark long responses and large conversations.
4. **Preview version dependencies:** preview effect omits `attachmentVersionId` and `versionNumber`; verify whether a reference can change versions without changing the other dependencies.
5. **App unmount:** no top-level cleanup aborts the active generation; verify lifecycle expectations for hot reload/window close.
6. **Archive entry read cancellation:** list-loading effect is guarded, but interactive entry reads should be tested during close/nested navigation.
7. **Clipboard import errors:** image paste errors are console-only; improve user-visible feedback if this path is retained.
8. **Message list keys:** `messages.map` uses array index as key. Inspect child-local state and edit/rewind scenarios before deciding whether stable message IDs are required.

## 11. Verification limits

- No local checkout, working tree or user data was accessed.
- No source files, dependency manifests or application configuration were modified.
- No tests/build/typecheck were executed.
- No Ollama server or Tauri WebView was launched.
- No IPC fault injection, long-chat benchmark, cancellation race test or restart persistence test was performed.
- Findings F-002 through F-005 and F-007 are source-confirmed control-flow/coverage findings, not runtime-reproduced incidents.
- F-006 remains PROVISIONAL pending backend command review.
- The exact latest-chat ordering contract, attachment-version semantics and Agent Runtime cancellation acknowledgement remain deferred to backend/storage/agent/integration stages.

## 12. Stage 2 conclusion

The frontend has nontrivial safeguards for generation cancellation, stale chat sessions, attachment single-flight processing and Ollama memory contention. The main reliability concern is that these safeguards do not cover the entire user workflow: initial turn creation errors can escape without UI handling, assistant persistence errors are silently swallowed, and startup restoration has no visible failure state. Preview search is also not tied to component cancellation. The current test suite is helper-focused and does not cover the React/IPC workflows where these defects occur.

Stage 2 is complete at static source-inspection level only. The next stage is **Stage 3 — Backend, Rust and Tauri**, starting by tracing the frontend command contracts and error semantics for `start_turn`, `update_message`, chat restore, file import and document search, then auditing command concurrency, lock ownership, sidecar lifecycle and frontend/backend completion guarantees.
