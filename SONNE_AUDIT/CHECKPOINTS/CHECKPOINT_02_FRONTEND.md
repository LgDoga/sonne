# CHECKPOINT 02 — Frontend Audit

- Date: 2026-12-07
- Stage: 02 — Frontend
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD audited: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Report: `SONNE_AUDIT/02_FRONTEND_AUDIT.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Scope inspected

- `src/App.tsx`: startup chat restoration, recoverable agent task startup, model discovery, send locking, turn creation, assistant persistence, attachment processing and retrieval, context assembly, Vision payload selection, Agent Runtime orchestration, Ollama stream lifecycle, cancellation and rendering.
- `src/ollamaClient.ts`: timeout composition, FIFO model lease, interactive reservations, abortable fetch, model unloading, chat streaming, Vision and embeddings.
- `src/contextManager.ts`, `src/modelRouting.ts`, `src/attachmentResolver.ts`, `src/fileReader.ts`, `src/documentBinaryIpc.ts`.
- UI: `ChatHeader.tsx`, `ChatInput.tsx`, `ChatMessage.tsx`, `FileAttachments.tsx`, `FilePreviewPane.tsx`, `ArchiveBrowser.tsx`.
- Root `package.json` test script and recursive Git tree test-file inventory.

## Main conclusions

- Frontend is a business orchestration layer, not a thin view.
- Positive controls exist: session guards, send lock, generation AbortController, stream abort/dispose, idle watchdog, Ollama FIFO lease/interactive reservation, attachment single-flight operations, listener cleanup and object URL revocation.
- Error handling does not consistently cover the complete user operation.
- Assistant message persistence failures are swallowed after logging; current UI can show generated text that is not durably stored.
- Pre-generation `start_turn` failures occur outside the main generation catch and are not observed by ChatInput's `void onSend()`.
- Chat restoration failures are console-only and leave no visible startup retry/error state.
- Preview search does not pass an AbortSignal or cancel on pane unmount.
- Root frontend tests cover pure helper modules; no React App/component/IPC/E2E frontend tests were found in the pinned tree.
- Native picker import guard gap is a provisional lead pending Rust command review.

## Findings registered

- F-001 — oversized App.tsx orchestration boundary (P2, CONFIRMED, Stage 1).
- F-002 — assistant response persistence failures swallowed (P1, CONFIRMED).
- F-003 — pre-generation turn creation failures escape UI handler (P2, CONFIRMED).
- F-004 — chat restoration failures only logged (P2, CONFIRMED).
- F-005 — critical React/IPC workflows lack frontend integration coverage (P2, CONFIRMED).
- F-006 — native file-picker path does not activate frontend import guard (P2, PROVISIONAL; backend impact unverified).
- F-007 — preview document search is not cancelled when pane closes (P2, CONFIRMED).

Detailed evidence, affected lines, root causes, impacts and acceptance criteria are in `SONNE_AUDIT/02_FRONTEND_AUDIT.md` section 9 and the findings register.

## Tests and commands

- Remote GitHub source retrieval and static source inspection only.
- Test file inventory inspected; no test/build/typecheck command executed.
- No local checkout, runtime, Ollama or Tauri WebView was launched.
- No source, dependency, configuration or user data was modified.

## Unverified questions

- Rust command behavior for `import_attachments` and overlapping picker requests (revisit F-006 in Stage 3).
- Whether chat list ordering is guaranteed by backend.
- Exact attachment version mutation semantics for preview effect dependencies.
- Runtime impact of unbounded attachment lookups during history restoration.
- Actual cancellation latency and queue impact of preview search.
- Runtime persistence failure behavior not fault-injected.
- Whether app-window teardown requires explicit generation abort.
- No claim that any frontend tests currently pass.

## Next stage

Stage 3 — Backend, Rust and Tauri.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/02_FRONTEND_AUDIT.md`. Audit Rust/Tauri backend and host lifecycle at pinned source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`. Start with command contracts and implementations for `start_turn`, `update_message`, `list_chats`, `list_messages`, `list_composer_attachments`, `list_message_attachments`, `import_attachments`, `import_files`, `search_attachment_documents`, document processing and Agent Runtime commands. Trace frontend payload/result expectations into Rust, inspect async/blocking boundaries, mutex/SQLite lock scope, worker connections, event emission, error conversion, sidecar startup/shutdown, cancellation and task recovery. Revisit F-006 against actual backend picker semantics and reclassify only with evidence. Assign new F-IDs only for supported backend findings, update `FINDINGS_REGISTER.md`, write `03_BACKEND_AUDIT.md`, and create `CHECKPOINT_03_BACKEND.md`. Keep all writes under `SONNE_AUDIT/` on `audit/sonne-full-project-audit`; do not modify application source, dependencies, configuration or user data.