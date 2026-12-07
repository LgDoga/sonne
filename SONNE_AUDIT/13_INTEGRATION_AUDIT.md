# SONNE — Cross-System Integration Audit

- Audit date: 2026-12-07
- Repository: \`LgDoga/sonne\`
- Audit branch: \`audit/sonne-full-project-audit\`
- Audited source branch: \`fix/agent-coverage-integrity-20261202\`
- Pinned source HEAD: \`01672a87985bb4b9a932060cfa4ce68e39a19f9e\`
- Source tree SHA: \`dfd1ca8405b68bc4ab4e090f143a12c995e69bc5\`
- Scope: end-to-end chat, attachment, document intelligence, retrieval, Vision, Ollama generation, Agent Runtime, persistence, cancellation, restart/recovery and deletion flows.
- Method: static cross-reference of frontend, Tauri command registration, Rust storage/runtime host, Node IPC, Mastra workflow and persistence code at the pinned source SHA. Existing findings F-001–F-031 were correlated to avoid duplicates.
- Execution: no application launch, test, build, model call, database operation, migration, fixture processing or crash injection was performed. All runtime-dependent behavior remains unverified.

## 1. Executive assessment

Sonne's major subsystems are connected through real application paths; this is not merely a set of isolated modules. The normal chat path crosses React state, Tauri IPC, transactional SQLite message/attachment promotion, immutable attachment-version reads, OfficeParser/Tesseract extraction, document chunks/assets, FTS5/sqlite-vec retrieval, Ollama streaming and assistant-message persistence. Comprehensive document requests add Map-Reduce summaries, image Vision and a separate durable Agent Runtime task workflow.

The strongest integration properties are:
- \`start_turn\` transactionally creates the user message and assistant placeholder while promoting the exact composer attachment references to the new message.
- Extraction and retrieval use immutable attachment identity (chat/reference/version), and backend reads remain scoped to the originating message.
- The file pipeline persists extracted document records, chunks and asset blobs in Rust-owned SQLite/blob storage; retrieval and Vision consume those persisted records rather than trusting transient UI file names.
- Embedding failure can degrade to lexical retrieval; search failure has additional exact-version document-read fallbacks.
- Explicit Vision enumerates stored image assets and persists each successful description before moving to the next asset.
- Agent task plans, step state, leases, checkpoints, evidence and outputs are persisted in the canonical Rust SQLite store. The Node runtime does not own the canonical task record.
- Agent cancellation is bridged from the frontend AbortSignal to a durable Rust cancellation flag, which planning and execution poll.
- Task completion is guarded by canonical evidence verification in Rust, not only by model-generated claims.

The audit also confirms that several previously identified defects are not local to one module: they break cross-layer contracts. In particular, the fixed Rust execution timeout can outlive the Node operation (F-017), recovered completed worker outputs are not returned to React (F-019), and assistant response durability is not guaranteed at stream or final-persistence boundaries (F-021/F-022).

**Stage 13 reclassification:** F-018 is upgraded from PROVISIONAL to CONFIRMED. The recovery path for a task interrupted during planning has no working reconciliation route across Mastra, Rust task scope and React startup recovery. The exact crash scenario was not executed, but the source-level control flow leaves neither a usable canonical-task restart path nor a valid host scope for Mastra's automatic workflow recovery.

No additional finding ID was created: the new cross-system evidence strengthens the existing F-018 rather than duplicating it.

## 2. System boundaries and source-of-truth map

| Concern | Runtime owner / source of truth | Cross-system interface |
|---|---|---|
| Chat/message records | Rust \`Storage\` + SQLite | React \`invoke()\` → Tauri commands |
| Attachment identity | SQLite attachment references and immutable versions | React attachment records; Rust-scoped read commands |
| Original bytes | Content-addressed blob store | Chunked Tauri reads; archive reads |
| Extracted document/chunks/assets | Rust SQLite + blob store | \`fileReader.ts\` processing commands; document search/context commands |
| OCR and parser execution | Frontend File Engine using local OfficeParser/Tesseract assets | Binary document-asset IPC and extraction persistence |
| Embeddings and semantic retrieval | Local Ollama + Rust vector index | \`ollamaClient.ts\` and SQLite embedding commands |
| Conversation context | React context assembly + \`contextManager.ts\` | Bounded prompt sent to Ollama |
| Agent task/steps/evidence | Rust SQLite task tables | JSONL sidecar host bridge |
| Agent workflow orchestration | Node/Mastra runtime | Rust↔Node JSON-lines IPC |
| Final assistant response | SQLite message row; React is transient presentation state | \`update_message\` |
| Local model inference | Ollama loopback endpoint | Browser client / Agent Runtime local gateway |

The separation is generally coherent: SQLite is canonical for chat, attachment, document and agent-task state; Mastra's file-backed store is workflow-runtime state; Ollama is the local inference provider. The main integration risks arise where one subsystem assumes another subsystem has restored state or completed a write.

## 3. End-to-end workflow traces

### 3.1 Application startup and chat restoration

1. Tauri setup resolves the app-data directory and initializes Rust \`Storage\`; database schema and interrupted blob/document-processing recovery run before the service is managed.
2. Tauri setup then spawns the Node Agent Runtime sidecar. A missing Node executable or runtime entrypoint is returned as a setup error, so Agent Runtime packaging/startup is currently a dependency of the whole Tauri startup path.
3. Node initializes the local Mastra store/workers and calls \`restartAllActiveWorkflowRuns()\`.
4. React independently calls \`list_chats\`, creates a chat if none exists, otherwise restores the first (newest) chat, its messages and composer attachments. It fetches message attachments for each restored message.
5. A separate React effect requests up to 25 recoverable agent tasks and attempts to resume them.

**Integration observations**
- Chat ordering is consistent: Rust \`list_chats\` sorts by \`updated_at DESC\`; React selects \`chats[0]\`.
- Session-generation guards prevent some stale restore completions from replacing a later chat session.
- Startup restore failures are caught only to the console; there is no visible retry/recovery state (F-004).
- Existing chats are stored but the frontend has no switch-to-existing-chat path (F-023).
- Agent Runtime startup recovery has a separate and confirmed planning-state gap (F-018; detailed in section 7).
- Runtime startup, chat restoration and agent recovery are initiated by separate effects; there is no single startup coordinator that reports a coherent ready/degraded state.

### 3.2 Attachment import → immutable message reference

1. The file attachment UI starts a native picker or drag/drop import.
2. Rust import commands validate file and batch limits, store source bytes as content-addressed blobs, journal the operation and create attachment-version/reference records.
3. Import completion is reported asynchronously through Tauri events; the frontend listens for completion/error events.
4. On send, React calls \`start_turn\`. The Rust transaction validates the chat, optionally rewinds the edited turn, inserts the user message, promotes composer references to that message, creates the assistant placeholder and returns the promoted attachment records.
5. Subsequent processing uses the returned immutable attachment identity rather than resolving a same-named file.

**Integration observations**
- The import event model is correctly distinct from the picker command's immediate return. The UI must rely on the completion event, not treat command acceptance as import completion.
- The \`start_turn\` transaction prevents a message from being committed without its promoted attachment references (or vice versa).
- The frontend's two pre-generation \`start_turn\` call sites are outside the main generation error boundary. A rejected Tauri call can escape the event handler without a user-visible failure (F-003).
- The attachment picker busy-state gap remains provisional as documented in the earlier audit; this stage did not reproduce duplicate native dialogs.
- Editing a user message reuses the original message's attachments by restoring them to composer purpose before deleting the old turn. The exact references are promoted into the replacement turn.

### 3.3 Extraction → durable document records → retrieval

1. React waits for \`processStoredAttachment\` on each exact promoted attachment. The shared-operation layer avoids launching a duplicate extraction when the attachment component already started the same work.
2. Stored bytes are read through bounded Tauri chunks. The File Engine dispatches text/code, Office/PDF/EPUB, image OCR and archive paths to the configured local processors.
3. Extracted document metadata, sections, chunks, spreadsheet inventory, assets and warnings are sent to Rust. Large asset bytes use the framed binary IPC path.
4. Rust validates document/asset data and persists the document, chunk/index data and asset blobs. Processing and embedding jobs use durable claims/leases and recovery.
5. React requests hybrid document search scoped to the current message and extractor version. A valid query embedding enables semantic search; when embedding is unavailable or invalid, the query can proceed lexically. If search fails or returns no hit for a particular attachment, the frontend attempts exact-version indexed context and then a direct exact-version local read.
6. The selected fragments are inserted into the bounded model context with file, version, section and chunk provenance.

**Integration observations**
- The exact immutable version and message association are propagated across import, extraction, search and fallback reads. This is a strong authorization/provenance invariant.
- A retrieval hit for one attachment does not suppress fallback for another; the frontend calculates fallback per attachment.
- Search and direct-read fallbacks improve availability but do not make the result comprehensive. Targeted retrieval can return only selected chunks; full-document requests use a separate all-chunk summary path and reject incomplete summary/context coverage.
- Existing File Intelligence findings remain relevant at this boundary: legacy \`.doc/.xls/.ppt\` resolution/dispatch mismatch and section provenance truncation (Stage 4); vector numerical risk remains provisional (F-031).
- Document re-extraction versus cached summary invalidation remains a confirmed cross-store consistency problem (F-020).
- Actual parser fidelity, OCR quality, retrieval ranking and index completeness were not runtime-tested.

### 3.4 Full-document analysis → Vision → Agent Runtime → final answer

For comprehensive analysis of promoted attachments, the observed frontend path is:

1. Process every selected promoted attachment and require a completed extraction/document ID.
2. Generate a Map-Reduce summary for each selected document; reject the full-analysis path if any summary fails or is empty.
3. Resolve relevant current and historical attachment sources with exact message/reference/version identity.
4. Enumerate persisted image assets; read each image through the scoped binary asset command; call local Gemma Vision; persist each successful description and queue embedding re-indexing.
5. Create a Rust-backed agent task linked to the chat and user message, with prompt, extractor identity/version and source attachment IDs.
6. Register an AbortSignal listener that persists a cancellation request. Poll the task manifest to update progress.
7. Invoke the Node/Mastra planning workflow. The workflow reads the task from Rust, persists the run ID/status, checks local Ollama/model availability, generates a plan and persists plan/steps through the host bridge.
8. Invoke Agent Runtime execution. Node loads the canonical manifest, inventories and verifies evidence, claims steps with leases, executes document/data/Vision/archive/verification workers, checkpoints progress/output and performs final coverage verification.
9. React consumes document/data worker output batches, requires non-empty analysis, and adds them to the bounded context before final Ollama chat generation.

**Integration observations**
- There are two complementary but distinct analysis products: document summaries and agent-produced source-chunk analysis. They should not be conflated; the final prompt can contain both.
- The agent worker output is a strict frontend contract. A completed task without returned document/data analysis is not sufficient for React to construct the final answer (F-019).
- Evidence coverage is metadata/source-integrity verification, not proof that the model's narrative is factually correct. The worker output and final answer still require source-grounded evaluation.
- The agent task is durable in Rust SQLite, but the result object returned to React is assembled in the Node process. Recovery must therefore restore both durable task state and the original result payload.
- The startup planning recovery path violates this cross-system contract (F-018).

### 3.5 Ollama request, streaming and message persistence

1. React resolves model/profile/backend and builds a bounded system/user/history prompt.
2. The Ollama client serializes local chat requests and exposes abortable streaming; a shared scheduler prioritizes interactive work over background embedding operations.
3. React appends streamed content to transient UI state, coalescing updates through animation frames.
4. On normal completion, cancellation or handled generation failure, React calls \`persistAssistantMessage\`, which invokes Rust \`update_message\`.
5. Rust updates the canonical assistant message row transactionally and returns the persisted record.

**Integration observations**
- The model stream is local and the frontend retains the full displayed conversation separately from reduced model history.
- Streaming output is not durably checkpointed as it arrives; abrupt exit can lose visible partial output (F-021).
- Final persistence errors are swallowed by the frontend helper, so UI completion does not prove SQLite durability (F-022).
- Pre-generation \`start_turn\` failures occur before the main generation try/catch (F-003).
- The final response is therefore not protected by a single end-to-end state machine with explicit states such as generating, interrupted, saved and unsaved.

### 3.6 Cancellation, restart, deletion and shutdown

- Normal generation cancellation aborts the frontend controller and Ollama stream; the full-document Agent Runtime path also writes a durable cancellation request.
- Planning polls the task cancellation flag; execution polls it and relays cancellation to worker AbortSignals. Step status and leases are persisted through Rust.
- Agent step execution uses 90-second leases with 25-second heartbeat renewal; retryable worker failures use bounded retry/backoff. Final evidence verification is repeated before task completion.
- Rust storage initialization recovers interrupted blob operations and document-processing claims. Agent task recovery is separate and has the F-018/F-017/F-019 limitations.
- Chat deletion cascades chat/message/reference records and prunes only unreferenced attachment versions/blobs; in-flight document and task behavior across deletion was not exercised in this audit.
- On sidecar shutdown/drop, the child process is stopped and pending Rust requests are failed. Durable task state remains in SQLite, so restart behavior depends on the recovery paths above.

**Cross-system risks**
- Rust's fixed 120-second execution wait is not a cancellation protocol. A still-running Node task can outlive the caller and lose its assigned host scope (F-017).
- Cancellation and timeout are not equivalent: user cancellation is persisted/polled; Rust IPC timeout abandons the caller without stopping Node execution.
- A crash after a worker has persisted its output but before the whole task completes exposes the F-019 output restoration defect.
- Chat deletion while a task or extraction is active needs explicit policy and race testing; static inspection did not establish a new defect or safe cancellation guarantee.

## 4. Integration contract matrix

| Boundary | Expected contract | Static result | Existing finding / status |
|---|---|---|---|
| React → \`start_turn\` | User turn, assistant placeholder and attachment promotion commit atomically | Implemented in one Rust transaction | Positive |
| Import event → React | UI waits for completion/error event | Listener-based completion path present | Picker guard remains provisional |
| Attachment → extraction | Exact immutable version is processed once per shared operation | Identity and single-flight coordination present | Positive |
| Extraction → SQLite | Document/chunks/assets are validated and persisted | Rust validation and persistence path present | Stage 4/5 findings |
| SQLite → retrieval | Search is scoped to chat/message/reference/version | Scoped query and exact-version fallback paths present | Positive; F-031 provisional |
| Retrieval → prompt | Context is provenance-labelled and bounded | Implemented; comprehensive requests reject incomplete coverage | Positive; F-020 confirmed |
| Vision → asset persistence | Each successful description persists before next asset | Implemented sequentially | Positive; runtime not verified |
| React → Agent task | Task linked to chat/message and cancellation persisted | Implemented | Positive |
| Mastra → Rust host | Every host RPC has a valid assigned task scope | Valid for explicitly invoked planning/execution; missing during automatic workflow restart | F-018 confirmed |
| Rust timeout → Node execution | Timeout must cancel or retain operation scope | Caller abandons wait; Node can continue | F-017 confirmed |
| Persisted worker output → React | Recovery returns original completed output | Completed-step branch returns reuse marker only | F-019 confirmed |
| Stream → SQLite | User-visible output is durably recoverable | Only terminal persistence | F-021 confirmed |
| SQLite persistence error → UI | UI reflects unsaved state and permits retry | Error swallowed/logged | F-022 confirmed |
| Chat storage → navigation | Existing chats can be reopened | Storage exists; UI selection flow absent | F-023 confirmed |
| Startup/restore errors → UI | User can see/retry failure | Console-only catches | F-004 confirmed |

## 5. Cross-system findings revalidated

### 5.1 F-018 — planning recovery has no functioning cross-system path

**Updated status: CONFIRMED (source-level cross-system control-flow defect).** The full revalidation and replacement finding text are in the findings register.

Evidence chain:
- \`src-tauri/src/storage/tasks.rs:2377–2407\` filters recoverable tasks to queued/planning/running/verifying, but adds \`status = 'queued' OR plan_json IS NOT NULL\`. A task in \`planning\` with no persisted plan is therefore excluded from the canonical Rust recovery list.
- \`src/App.tsx:700–742\` calls that list with limit 25. The frontend explicitly starts planning only for \`queued && !plan\`. For a returned task with status \`planning\` and no plan, it reads the task, sees no plan and breaks; it does not restart planning.
- \`agent-runtime/src/mastra.ts:14–20\` enables automatic workflow recovery and configures the task-planning workflow.
- \`agent-runtime/src/runtime.ts\` calls \`mastra.startWorkers()\` and \`mastra.restartAllActiveWorkflowRuns()\` during runtime creation, before any Tauri task-planning command assigns an active task scope.
- \`src-tauri/src/agent_runtime.rs:174–190\` rejects every Node host request unless \`RuntimeShared.active_task_id\` is set and matches the request's taskId. That field starts as \`None\` and is assigned only around explicit \`start_task_planning\` / \`execute_task\` calls.
- \`agent-runtime/src/workflows/task-planning.ts:100–128\` begins a planning workflow by calling Rust host methods to read the task and persist runtime/status state. A Mastra workflow automatically resumed during sidecar startup therefore has no valid Rust task scope for these calls.

Result: the React/Rust recovery route omits planning-without-plan tasks; the Mastra route, if it resumes the run automatically, cannot use the Rust host bridge because no task scope has been restored. The exact timing and Mastra restart result were not reproduced, but neither configured recovery route supplies the required end-to-end task context.

Recommended direction: add a startup reconciliation handshake that enumerates active Mastra runs and canonical Rust tasks, assigns a validated task scope before resuming a run, and restarts planning when no recoverable run exists. Do not infer task scope from an untrusted Node-supplied task ID. Add crash-injection tests before run creation, after run creation, after status transition, during model generation and around plan persistence.

### 5.2 Existing high-impact integration findings

- **F-017 (P1, CONFIRMED):** Rust's 120-second execution wait can expire while Node continues. Rust clears the active task scope when the call returns, so later host RPCs from the still-running worker are rejected. This is a timeout/cancellation/scope-lifetime contract failure.
- **F-019 (P1, CONFIRMED):** Rust returns persisted step outputs in the manifest, but Node's completed-step reuse branch emits only \`{ reused: true }\`. React requires \`batches[].analysis\`; a resumed task can finish verification but fail final answer assembly.
- **F-021 (P2, CONFIRMED):** streamed assistant text is transient until terminal persistence; abrupt exit loses partial output.
- **F-022 (P2, CONFIRMED):** assistant persistence errors are swallowed, so visible completion can diverge from SQLite.
- **F-003/F-004 (frontend error boundary):** pre-generation turn creation and startup restore failures are not surfaced through a reliable UI recovery path.
- **F-020 (P2, CONFIRMED):** extraction replacement can leave cached summaries/parts associated with old source content.
- **F-023 (P2, CONFIRMED):** stored conversations cannot be selected/reopened through the current UI.

These findings are retained under their original IDs; this stage does not duplicate them.

## 6. Reliability and validation limitations

The source establishes intended control flow, not operational success. The following were not executed:
- clean application startup with and without a valid packaged Node sidecar;
- startup with Ollama stopped, a model missing, or Ollama becoming unavailable mid-request;
- actual PDF/DOCX/XLSX/PPTX/EPUB/archive/image fixtures through import, extraction, indexing, search and preview;
- a full-document request combining Map-Reduce, Vision, Agent Runtime, cancellation and final answer;
- long-running agent execution beyond 120 seconds;
- process termination at each planning/step/persistence boundary;
- SQLite busy/locked failures during concurrent import, indexing, task progress and message persistence;
- chat deletion while extraction, indexing or agent work is active;
- packaged macOS/Windows/Linux behavior or offline network-denial verification.

The current audit is read-only against GitHub. It cannot inspect local uncommitted files, installed Ollama models, actual user database state, current process state, or local hardware behavior.

## 7. Stage 13 conclusion

The principal integration architecture is coherent, but its strongest reliability claims are limited by recovery and durability seams:
1. Agent workflow recovery does not restore the Rust task scope required by the host bridge (F-018).
2. Agent execution timeout is not coordinated cancellation (F-017).
3. Recovered completed workers do not restore their durable output to the frontend (F-019).
4. Assistant streaming and final persistence do not provide an end-to-end durable completion contract (F-021/F-022).
5. Startup, pre-generation and chat-navigation failures lack complete user-facing recovery paths (F-003/F-004/F-023).

No source, configuration, dependency, database, asset or user-data file was changed. Only audit documentation is being added/updated on \`audit/sonne-full-project-audit\`.

## 8. Recommended implementation order after audit

This is a sequencing recommendation, not an implementation performed in this stage.

| Order | Work package | Related findings | Reason |
|---:|---|---|---|
| 1 | Agent task lifecycle and recovery protocol | F-017, F-018, F-019 | Prevent stranded tasks, scope loss and missing recovered results |
| 2 | Durable chat generation state machine | F-021, F-022, F-003 | Prevent lost answers and false saved/completed state |
| 3 | Startup and chat navigation recovery | F-004, F-023 | Make persisted chats and startup failures actionable |
| 4 | Document cache/source identity reconciliation | F-020, F-031 | Prevent stale summaries and guard semantic retrieval correctness |
| 5 | Cross-system integration test harness | F-029 plus all above | Exercise full workflows and crash boundaries rather than isolated helpers |
| 6 | Remaining file-pipeline, security and packaging findings | Stages 4–12 | Resolve according to the consolidated severity register |

