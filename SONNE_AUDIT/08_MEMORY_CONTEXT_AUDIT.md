# SONNE — Memory, Context & Conversation History Audit

- Audit date: 2026-12-07
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audit branch HEAD at stage start: b7ddae57e03d6c55c4fff3ad581d9b6b0a1af0b4
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Method: static source/schema/command/test inspection through GitHub at the pinned source commit.
- Execution: no tests, builds, database operations, migrations, runtime or crash-recovery experiments were run.

## 1. Executive assessment

Sonne has a persistent conversation-history foundation and a non-persistent, per-request context-selection layer. SQLite stores chats and messages; message rows preserve displayed content and a separate prompt_content field, model/mode metadata and creation timestamps. Tauri exposes create/list/get chat, start-turn, list/update message, rewind and delete operations. React restores the most recently updated chat on startup, loads its messages and attachment references, and builds model history from messages marked includeInHistory.

The context layer is more sophisticated than simple truncation:
- model-specific context windows and output reserves are resolved from request options or a known-model table;
- history is selected recent-first by whole turns;
- an oversized newest turn is salvaged in bounded form;
- fixed system/current-user prompts are not silently truncated;
- document, Vision, archive and agent evidence are assembled as prioritized bounded sections;
- explicit comprehensive-document requests use per-document hierarchical Map-Reduce summaries;
- targeted file questions use chat/message/version-scoped hybrid FTS5 + sqlite-vec retrieval;
- historical attachment resolution requires explicit references and exact chat/message/version identity.

Four confirmed gaps were identified:
- F-020 (P2): Reprocessing a document replaces its chunks and assets but does not invalidate persisted Map-Reduce summaries or summary parts. Cache validation checks model/version and non-empty status, and intermediate parts check counts but not source-content identity. Reprocessing changed content into the same document identity can therefore reuse stale summary data.
- F-021 (P2): Streaming assistant text is held in React state and persisted only after generation ends or an error/cancel handler runs. An abrupt application/process exit during streaming leaves the durable assistant row empty or incomplete while the user may have seen partial output.
- F-022 (P2): Final assistant-message persistence errors are caught and only logged. The UI continues to display the response as completed even though SQLite did not confirm that it was saved.
- F-023 (P2): Multiple chats are stored, but the UI only restores the latest chat and exposes a New Chat action; no chat list or switch-to-existing-chat flow is wired. Older conversations cannot be reopened through the current UI.

No dedicated long-term personal-memory subsystem was found in the inspected source/schema/registered Tauri command surface. Current capabilities are conversation history, bounded recent-history replay, document summaries and attachment RAG. This is recorded as a verified scope gap, not as a fifth bug finding, because the product's intended semantics for persistent user-profile memory are not specified in the inspected code.

## 2. Conversation storage model

### 2.1 SQLite schema

Source: src-tauri/src/storage/schema.rs.

The initial schema defines:
- chats: id, title, created_at, updated_at;
- messages: id, chat_id, role, content, prompt_content, model_used, mode_used, created_at;
- message foreign key to chats with ON DELETE CASCADE;
- index idx_messages_chat_created on (chat_id, created_at).

There is no dedicated user-memory/profile/fact table in the schema. Document summaries and summary parts are separate derived-document tables and are not conversation memory.

### 2.2 Rust storage operations

Source: src-tauri/src/storage/records.rs.

- create_chat inserts a UUID chat with timestamps.
- list_chats orders by updated_at DESC.
- get_chat fetches one chat.
- start_turn uses a SQLite transaction to validate the chat, optionally rewind from a user message, restore its attachment references to composer purpose, delete that message and later messages, insert the new user message, promote composer attachments to the new user message, insert an assistant placeholder and update chat.updated_at.
- save_message validates role, inserts a message and updates the chat timestamp transactionally.
- list_messages orders by created_at ASC, rowid ASC. The rowid tie-breaker preserves insertion order when a turn's user and assistant rows share the same millisecond timestamp.
- update_message updates content, prompt_content, model_used and mode_used, and updates chat.updated_at in a transaction.
- rewind_chat only accepts a user message belonging to the specified chat, restores attachment references and deletes that message and all later rows in the chat.
- delete_chat relies on cascading chat/message/reference deletion and performs orphan attachment/blob cleanup while retaining blobs referenced by other attachment versions, document assets, archive entries or extracted documents.

The start_turn transaction is a strong design choice: user message, assistant placeholder and attachment-reference promotion are committed as one operation. Editing also rewinds the conversation in the same transaction as the next turn is created.

### 2.3 Frontend restore lifecycle

Source: src/App.tsx:611–690.

At startup, React:
1. invokes list_chats;
2. creates a new chat if the database is empty;
3. otherwise selects chats[0], i.e. the most recently updated chat;
4. loads list_messages for that chat and list_composer_attachments;
5. loads message attachments for each restored message;
6. restores message content, promptContent, model/mode metadata and timestamps;
7. sets includeInHistory=true on every restored non-system message.

A session-generation ref guards asynchronous restore results against stale completion. The app does not load a selected chat by user choice because no chat selection UI or handler is wired.

### 2.4 Message editing and turn identity

Source: src/App.tsx:898–920, 935–1115; src-tauri/src/storage/records.rs:120–297 and 470–517.

The frontend stores a DB message ID for each persisted row and sends rewindMessageId when a user edits a previous message. Rust verifies that the target is a user message in the requested chat, restores its attachment references to composer state, and deletes the target and later messages before inserting the replacement turn. This prevents stale assistant replies after an edited prompt from remaining in the canonical transcript.

The UI uses array indexes as React keys for rendered messages (src/App.tsx:2914–2930), while durable identity is the SQLite message UUID. The index key is not itself a database consistency defect, but it can make component-local UI state follow positions rather than message identity after a rewind or replacement. No specific user-visible failure was reproduced; treat this as a UI lifecycle review item for a later frontend pass, not a registered finding in this stage.

## 3. Smart History and context budgeting

Source: src/contextManager.ts.

### 3.1 Model window resolution

- Request-level options.num_ctx take precedence.
- Known Sonne models use an explicit model table: sonne-gemma 8192 and sonne-pro-ai 12288.
- Unknown models use a 4096-token fallback.
- Output reserve is 25% normally and 35% when thinking, with a 512-token minimum.
- A 5% safety margin is removed from the input budget.
- A positive request-level num_predict caps the output reserve.

These values are local configuration/estimates. The file explicitly states that its character-weight estimator is not Ollama's tokenizer; Ollama's prompt_eval_count is the actual reported prompt count.

### 3.2 History selection

selectHistory:
- receives a copy-oriented history input;
- estimates message costs, including per-message overhead;
- reserves space for system prompt and current user prompt;
- removes oldest turns first while retaining complete user/assistant turns;
- does not include orphaned leading assistant messages;
- preserves the complete newest user prompt when possible;
- if the newest turn is too large, truncates its user/assistant content with an explicit notice;
- does not mutate the source history array or message objects;
- returns detailed estimated-token and omitted-message statistics.

App.tsx builds fullHistory from baseMessages where includeInHistory is true and uses promptContent when available, otherwise visible content. It calls selectHistory only after document/Vision/archive/agent context is assembled, and sends system prompt + selected history + current user prompt to Ollama.

If the fixed system prompt and current user prompt alone exceed the estimated input budget, selectHistory omits all history and returns fixed-content-exceeds-budget. The caller logs a warning but does not truncate those fixed prompts. This is explicit and preferable to silently altering the user's request, although the actual Ollama request can still reject an oversized fixed prompt.

### 3.3 Context section packing

buildBoundedContextPrompt sorts sections by priority, assigns remaining token budget, truncates ordinary sections with an explicit notice, tracks omitted/truncated counts and checks a final estimated-budget invariant. preserveWhole sections are kept intact when possible; when they do not fit, they are marked truncated rather than being presented as complete. Full-document requests subsequently fail if any required section was truncated or omitted.

This is a strong transparency property: the context manager reports partial coverage instead of silently treating a truncated source as fully analyzed.

### 3.4 Limits of the estimator

The estimator uses weighted character counts rather than a tokenizer matching each selected Ollama model. This is explicitly documented in source and telemetry compares estimated prompt counts with Ollama prompt_eval_count. No measured error distribution or language/model benchmark was run in this stage. Therefore the adequacy of the 5% safety margin is NOT VERIFIED; do not classify it as a confirmed defect without benchmark evidence.

## 4. Document summaries and context memory

### 4.1 Persistent Map-Reduce summaries

Source: src/documentSummaries.ts; src-tauri/src/storage/schema.rs; src-tauri/src/storage/processing.rs.

Document summaries are persistent derived artifacts, not general conversation memory:
- document_summaries stores final summary, model name, summarizer version, status and source chunk count;
- document_summary_parts stores intermediate Map/Reduce stages, part ordinal, content, source chunk count, model and summarizer version;
- Map-Reduce reads source chunks in cursor batches, plans bounded groups, generates summaries, persists intermediate parts, validates expected part counts and source chunk counts, and reduces hierarchically;
- finalization checks that the current document chunk count equals source_chunk_count before storing the completed summary;
- the frontend cache returns a completed summary when model name and summarizer version match and summary text is non-empty.

The design supports restart continuation because intermediate parts are persisted and validated before being reused. It has bounded batch sizes, adaptive split-and-retry for output truncation, explicit failure for unsplittable chunks and checks that source text splitting preserves every character.

### 4.2 Confirmed finding F-020 — re-extraction does not invalidate cached summaries

**Severity:** P2 — Medium  
**Status:** CONFIRMED

Evidence:
- src-tauri/src/storage/processing.rs:1226–1287: save_extracted_document updates the existing extracted_documents row, deletes document_assets, deletes old vector rows, deletes document_chunks and deletes document_sections. It then reopens the embedding job.
- The same transaction does not delete document_summary_parts or document_summaries.
- src-tauri/src/storage/processing.rs:2174–2187: explicit invalidation exists in the separate Vision-description update path, demonstrating that summaries are derived from document_chunks and require invalidation when those chunks change.
- src/documentSummaries.ts:330–339: validParts validates model name, summarizer version, ordinal, expected sourceChunkCount and non-empty content; it does not validate source chunk IDs, content hashes or a document-content revision.
- src/documentSummaries.ts:341–372: an existing completed summary is returned when status, model name, summarizer version and non-empty summary match; it does not compare a source revision/content fingerprint or current chunk count.
- src-tauri/src/storage/schema.rs:314–328: summary parts reference extracted_documents, not document_chunks, so deleting/replacing chunks does not cascade-delete those parts.

Mechanism:
1. A document has a completed summary and intermediate Map/Reduce parts.
2. The same extracted_documents identity is reprocessed (same blob hash, extractor and extractor version).
3. save_extracted_document replaces chunks/sections/assets but leaves summary rows and parts.
4. A later request sees a completed summary with matching model/summarizer version and returns it immediately. If the final summary is absent/incomplete but chunk counts happen to match, old intermediate parts can also pass the current validation.
5. The model context can therefore contain facts from an earlier extraction rather than the current canonical chunks.

Impact:
- AI responses may rely on stale document facts after reprocessing.
- The issue is conditional on a document being reprocessed under the same extracted-document identity and on its extracted content changing. It is not claimed that ordinary immutable same-version imports always trigger it.
- The finalization chunk-count check does not protect the cache-hit path because that path returns before finalization.

Root cause:
Summary cache identity is keyed by document ID + model + summarizer version, while the source document's chunk revision/content fingerprint is not part of the cache validity contract. The extraction replacement transaction omits summary invalidation.

Recommended direction:
Invalidate final summaries and every intermediate stage in the same transaction that replaces document chunks/sections/assets, or bind all summary artifacts to a source content revision/fingerprint and validate that fingerprint on cache hits and part reuse.

Acceptance criteria:
- Create a document summary and persist intermediate stages.
- Reprocess the same document identity with changed source chunks but the same chunk count.
- A subsequent summary request must not return the old final summary or reuse old parts.
- Reprocessing failure/rollback must leave the prior canonical document and summary state consistent.
- Add a Rust persistence test for summary invalidation and a TypeScript cache/recovery test for source-revision mismatch.

## 5. Hybrid document retrieval and attachment-scoped context

### 5.1 Retrieval path

Source: src/App.tsx:1340–1700; src-tauri/src/storage/processing.rs:2260–2601; src/ollamaClient.ts.

For current-message attachments:
- React processes the exact promoted immutable attachment versions before retrieval.
- For prompts up to 512 UTF-8 bytes, it attempts a local nomic-embed-text query embedding; if unavailable/invalid, it falls back to FTS5.
- Longer prompts use FTS5 only.
- Rust search limits results (frontend requests 12; backend clamps 1–50 and retrieves a bounded candidate set).
- FTS5 uses BM25; semantic results use sqlite-vec cosine KNN; the two ranked lists are merged using reciprocal-rank-style scores.
- If a file has no search hit, React independently falls back to exact-version document context and then a direct stored-file read, with a bounded aggregate fallback budget.

For historical attachments:
- resolveConversationAttachmentReferences considers only earlier user messages in the same chat;
- candidate attachment references must match chat ID, message ID, message purpose and immutable version identity;
- explicit filename, file type, ordinal and all-file intent are interpreted separately;
- ambiguous requests return candidates and an instruction to clarify rather than selecting an arbitrary file;
- non-comprehensive references are capped at eight by default; explicit all-file requests bypass that ordinary shortlist, and omittedCount is checked before full analysis;
- historical retrieval is scoped by the original chat ID, user message ID, exact attachment reference and immutable version.

### 5.2 Rust-side authorization

The Rust search path validates exact attachment scope before constructing the authorized document CTE. Message-scoped search verifies that the message belongs to the specified chat and is a user message. The SQL joins authorized documents through references attached to that exact message. The semantic query also applies the authorized-document/chunk filter inside the sqlite-vec KNN query so unrelated vectors do not consume the top-K candidate set.

The separate direct-context command resolves exact blob hash, reference ID, chat ID, version ID, version number, message ID and user-message role before reading chunks. This is a strong data-isolation design.

### 5.3 Retrieval limitations

- Search result count is capped; targeted questions are retrieval, not full-document analysis.
- The query embedding path has a 512-byte threshold, so long user prompts use lexical search only.
- No query decomposition or multi-query expansion was found in the inspected path.
- A query can fall back to a bounded document text read if retrieval yields no hit; that fallback is explicitly labelled as fallback context.
- Ranking quality, recall and precision were not benchmarked in this stage.
- Citation rendering and whether every generated source reference is checked against a persisted source record were not fully traced here; verify in Stage 13.

These are capability/measurement limits, not confirmed bugs in this stage.

## 6. Conversation lifecycle and gaps

### 6.1 Confirmed finding F-021 — streaming assistant content is not durably checkpointed

**Severity:** P2 — Medium  
**Status:** CONFIRMED

Evidence:
- src-tauri/src/storage/records.rs:120–297: start_turn transaction inserts an assistant row with assistant_content (normally an empty string for text generation).
- src/App.tsx:1230–1270: streamed content is appended to rawFull/pendingContent and applied to React state through updateAssistant; this path does not call the SQLite update command.
- src/App.tsx:1293–1304: persistAssistantMessage is defined as a separate update_message call.
- src/App.tsx:2784–2788 and 2826–2841: update_message is called only after the stream finishes or inside cancellation/error handling.

Mechanism:
A process/app crash or forced termination after some streamed tokens are visible but before the final persistence call leaves the assistant row with its original empty content (or whatever content had been explicitly written by a prior terminal path). The visible partial answer exists only in frontend memory and is lost on restart.

Impact:
The user can lose a substantial partial answer after a crash or forced quit. On restore, the assistant placeholder appears empty; no durable partial-generation checkpoint is available.

Root cause:
Persistence is deferred until the generation's terminal path rather than checkpointing the stream or recording an explicit interrupted-generation state.

Recommended direction:
Persist assistant output incrementally at a bounded cadence/batch size or maintain a durable generation checkpoint, while avoiding one SQLite write per token. On startup, mark incomplete generations explicitly and distinguish interrupted output from a successful completed answer.

Acceptance criteria:
- Simulate app termination after partial streamed output but before terminal completion.
- On restart, the partial response is either restored with an explicit interrupted status or intentionally discarded with a clear persisted cancellation/failure state; it must not silently masquerade as an ordinary empty completed assistant message.
- Bounded persistence does not cause excessive SQLite writes or block streaming.
- Tests cover normal completion, cancel, model error and abrupt process termination.

### 6.2 Confirmed finding F-022 — final message persistence failure is swallowed

**Severity:** P2 — Medium  
**Status:** CONFIRMED

Evidence:
- src/App.tsx:1293–1304: persistAssistantMessage catches update_message failures, logs console.error and returns normally.
- src/App.tsx:2784–2788: the normal success path awaits persistAssistantMessage but cannot distinguish persistence success from failure because the helper absorbs the exception.
- src/App.tsx:2826–2841: cancellation and error paths use the same helper and also continue after a failed write.

Mechanism:
If SQLite update_message fails, the frontend still keeps the streamed/final answer in React state and proceeds through the normal cleanup path. There is no visible persistence error state and no retry queue. The user can reasonably believe the answer is safely in conversation history even though the database still contains the empty assistant placeholder or an older value.

Impact:
Silent loss of a completed response from durable conversation history. This is separate from F-021: F-021 is the crash window before the write is attempted; F-022 is the explicit write failure after the terminal path has attempted persistence.

Root cause:
The persistence helper treats database update as best-effort logging rather than a required part of successful turn completion.

Recommended direction:
Return a typed persistence result to the generation state machine, surface a clear unsaved indicator, and offer a bounded retry or recovery mechanism. Do not report durable completion until the database confirms the update.

Acceptance criteria:
- Force update_message to fail after a complete model response.
- UI must show that the response is not saved, preserve the text locally for retry, and must not claim durable completion.
- Retrying after storage recovery persists the exact response once.
- Tests cover failure on success, cancellation and model-error paths.

### 6.3 Confirmed finding F-023 — older chats cannot be selected or reopened in the UI

**Severity:** P2 — Medium  
**Status:** CONFIRMED (missing functionality)

Evidence:
- src-tauri/src/storage/records.rs:86–109 exposes list_chats sorted by updated_at DESC.
- src/App.tsx:624–686 invokes list_chats only during startup and restores only chats[0].
- src/components/ChatHeader.tsx:13–24 and 48–80 exposes onNewChat but no chat-list, selected-chat or onSelectChat props/control.
- src/App.tsx:2882–2907 creates a new chat and clears the current view; no handler loads a previously existing chat by ID.

Mechanism:
Older chats remain in SQLite but the frontend has no route/list/control that lets the user select one. Restart always restores the most recently updated chat; creating a new chat switches to the new chat without an in-app route back to an older one.

Impact:
Conversation history is persisted but not fully navigable. Users cannot reopen older chats through the current UI, so practical access to multiple saved conversations is incomplete.

Root cause:
The persistence API supports multiple chats, but frontend chat navigation/switching has not been implemented.

Recommended direction:
Add a chat-selection/navigation flow that loads the selected chat's messages and composer attachments, invalidates prior session work, and preserves the existing session-generation guard. This is a feature completion direction, not a request to change the current audit branch.

Acceptance criteria:
- Create multiple chats, send messages in each, restart and reopen any of them.
- Switching chats must not allow late async results from the prior chat to mutate the newly selected chat.
- Message order, promptContent and exact attachment references are restored.
- Deleting one chat must not affect other chats or shared attachment blobs.

## 7. Long-term memory assessment

No dedicated persistent user-memory subsystem was found in the inspected source tree, schema and registered Tauri command list at the pinned source commit.

Present mechanisms:
- conversation transcript persistence in chats/messages;
- bounded recent-turn replay through selectHistory;
- per-document Map-Reduce summaries and persisted intermediate parts;
- attachment retrieval through FTS5 and sqlite-vec;
- explicit historical attachment resolution within one chat;
- Agent Runtime task/step/checkpoint state (covered in Stage 7).

Not found:
- durable user facts/preferences/profile memory records;
- memory extraction/consolidation from conversations;
- user-memory embeddings or retrieval independent of document attachments;
- memory update/conflict-resolution policy;
- user-facing review/edit/forget lifecycle for stored facts;
- cross-chat memory retrieval with explicit privacy/isolation policy.

This does not mean Sonne has no memory in the broad sense: it has persistent conversation history and document-derived knowledge. It means that the specific long-term personal-memory layer is not implemented in the inspected code. Whether it is a required product feature and what its privacy/retention contract should be must be confirmed in the product specification before designing it.

## 8. Deletion, edit and isolation semantics

- Deleting a chat cascades its messages and attachment references. Rust then removes attachment versions only when no references remain and removes a blob only when no attachment version, document asset, archive entry or extracted document still references it.
- Rewinding a chat preserves attachment references by converting references attached to the edited user message back to composer references before deleting that message and later rows.
- Historical attachment resolution is scoped to the current chat and only prior user messages.
- Rust retrieval validates message/chat ownership and exact immutable attachment version.
- Conversation history itself is not used as a global retrieval corpus; the current frontend explicitly chooses which chat's transcript to send to the model.

This provides a good baseline for cross-chat isolation. Runtime deletion/recovery races and task-to-chat deletion semantics remain for Stage 13.

## 9. Tests inspected

Source tests inspected; not executed:
- tests/contextManager.test.ts: history within/over budget; oldest-turn removal; whole-turn retention and no orphaned assistant prefix; no mutation of original history; oversized newest turn salvage; fixed prompt overflow; context window/output reserve resolution; bounded document context and preserveWhole behavior; explicit full-document/all-file/image intent classification; token-bounded splitting and surrogate-pair safety; summary group packing and output truncation detection.
- tests/documentSummaryBudget.test.ts: adaptive split/retry; source order/coverage preservation; no retry for ordinary model errors; explicit failure for unsplittable truncated input.
- src-tauri/src/storage/processing.rs Rust tests: document summary part persistence/upsert; message-scoped search excludes older messages and other chats even when filenames match; other retrieval/embedding state tests.
- src-tauri/src/storage/records.rs has no dedicated #[test] block in the inspected file.

### Test gaps

No inspected tests cover:
- summary cache invalidation when save_extracted_document replaces chunks;
- same chunk count but changed chunk content with stale summary parts;
- app termination after partial assistant streaming;
- update_message failure and frontend unsaved state;
- UI selection/reopening of older chats;
- startup restoration of multiple chat choices;
- end-to-end long conversation with actual Ollama prompt_eval_count compared against local token estimates;
- personal-memory extraction/retrieval/update/deletion because no such subsystem was found.

## 10. NOT VERIFIED

- No test/build/runtime execution was performed.
- No real SQLite database was opened or queried; conclusions come from schema and source control flow.
- No crash injection was run to reproduce F-021.
- No forced update_message failure was run to reproduce F-022.
- No interactive UI session was run to confirm the chat-navigation gap beyond the inspected component wiring.
- No retrieval quality benchmark was run for FTS5, sqlite-vec or their merged ranking.
- No empirical token-estimator calibration was run across Ukrainian, English, code, JSON, tables or model families.
- No specification was found defining whether long-term personal memory is required, what it may store or how users control it.
- Citation rendering and source verification in final user-visible responses remain for Stage 13.

## 11. Stage 8 conclusion

Sonne has a good foundation for durable chat records, exact turn/attachment association, bounded context assembly and local document RAG. The context manager deliberately preserves complete turns and explicit user prompts, and the Rust retrieval layer enforces exact chat/message/version scope. Document Map-Reduce is persisted and designed to resume from intermediate stages.

The primary weaknesses are lifecycle durability and incomplete navigation: streaming responses are not checkpointed, persistence errors do not change the visible success state, older saved chats cannot be selected, and document summary artifacts can survive replacement of their source chunks. A separate long-term personal-memory subsystem is absent from the inspected source commit and should be treated as a product-scope decision rather than assumed to exist.

Next stage: Stage 9 — Performance and Scalability. Examine large-file and long-chat costs, memory/CPU allocation patterns, synchronous frontend work, ArrayBuffer copies, worker isolation, queues, concurrent SQLite access, retrieval limits, embedding batch sizes, Vision throughput, summary Map/Reduce complexity and Agent Runtime task scale. Carry F-017 (long execution timeout), F-019 (recovered outputs), F-020 (stale summary cache), F-021/F-022 (conversation persistence durability) and F-023 (chat navigation) into Stage 13 where relevant. Do not modify source code.
