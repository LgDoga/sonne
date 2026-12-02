# Sonne — повний індекс findings аудиту

Дата: 2026-12-02  
Гілка: `audit/full-project-20261202`  
Джерела: `TECHNICAL_AUDIT_2026-12-02.md` та `AUDIT_CHECKPOINTS_2026-12-02.md`.

Цей індекс зводить базовий реєстр і всі додаткові findings контрольних точок. Повні докази, call chains та фікси залишаються в основному аудиті й відповідних checkpoint sections. `Confirmed` означає source-confirmed, а не обов'язково runtime-reproduced. `Provisional` потребує додаткового підтвердження/тесту. `Policy/decision` — поведінка підтверджена, але потрібне продуктове рішення.

| ID | Статус | Пріоритет | Короткий зміст | Контрольна точка |
|---|---|---:|---|---|
| S1 | confirmed | P1 | Arbitrary filesystem paths accepted by import_files without proving native picker/drop authorization | Main registry |
| S2 | confirmed | P1 | Main WebView CSP is null and no custom-command ACL manifest is configured | Main registry |
| S3 | confirmed | P1/P2 | LivePreview scripts can make outbound network requests; iframe lacks its own restrictive CSP | Main registry |
| S4 | confirmed | P1/P2 | OfficeParser runs in the main WebView with full-file materialization and no process isolation | Main registry |
| R1 | confirmed | P1 | Long-running Agent Runtime Tauri commands block the WebView/main command thread | Main registry |
| R2 | confirmed | P1 | Cancellation is a flag, not a reliable worker stop; timeout can leave work running | Main registry |
| R3 | confirmed | P1/P2 | Mastra auto-recovery starts before task-scoped host context is assigned | Main registry |
| R4 | confirmed | P2 | Completed-step reuse does not return persisted output expected by App | Main registry |
| R5 | confirmed | P2 | Batch outputs are not durably checkpointed; interrupted workers restart from the beginning | Main registry |
| R6 | confirmed | P2 | Whole-task timeout conflicts with sequential inference on large documents | Main registry |
| R7 | confirmed | P2 | Agent Runtime bypasses frontend Ollama scheduler and model profile settings | Main registry |
| R8 | confirmed | P2 | Per-step output cap is 1 MiB while workers accumulate batch results | Main registry |
| R9 | provisional | P2 | IPC readers allocate full line before applying the 8 MiB frame cap; stderr lacks a bound | Checkpoint 2 |
| R10 | updated | — | is not yet a confirmed bug: normal extraction persistence replaces sections/chunks/assets and marks extraction completed inside one SQLite transaction, so a crash du | Checkpoint 7 — task/evidence lifecycle verification |
| R11 | updated | — | is a real partial-success semantic: nested archive failures are written as failed/unsupported entry states but swallowed by 'process_nested', allowing parent archive | Checkpoint 7 — task/evidence lifecycle verification |
| R12 | updated | — | has not yet been proven; archive indexing is serialized by 'ARCHIVE_GATE' in import path, but nested-document reuse/reindexing and all callers still require review. | Checkpoint 7 — task/evidence lifecycle verification |
| R13 | provisional | — | 'save_extracted_document_binary' first deserializes the full raw IPC body and then copies each asset into a Vec; payload limit is about 128 MiB (64 MiB JSON header + | Checkpoint 5 — extended Rust storage, IPC and archive review |
| R14 | updated | — | remains downgraded; task event payloads are currently small fixed records. | Checkpoint 9 — task graph and command scheduling |
| R15 | provisional | P2 | task/evidence Tauri commands in 'tasks.rs' use plain synchronous '#[tauri::command]', unlike most storage processing commands which use '#[tauri::command(async)]'. E | Checkpoint 7 — task/evidence lifecycle verification |
| R16 | confirmed | P2 | task-step dependency graph validation only rejects a step depending on itself. New-step creation checks dependency keys exist, but it does not traverse dependencies  | Checkpoint 9 — task graph and command scheduling |
| R17 | provisional | P2 | updating an existing non-completed step changes worker kind, ordinal, dependencies and optional input while preserving its current status and lease owner/expiry. If  | Checkpoint 9 — task graph and command scheduling |
| R18 | provisional | — | 'create_agent_task_record' verifies message belongs to chat but does not require role='user'; document discovery later only follows user messages. This can create ta | Checkpoint 9 — task graph and command scheduling |
| R19 | confirmed | P2 | Merged into R108 (same unregistered get_task_execution_manifest command defect). | Checkpoint 10 — frontend ↔ Tauri command contract |
| R20 | confirmed | P2 | 'loadStoredAttachment' reads the complete stored file in 4 MiB IPC chunks but never checks 'attachment.signal', never aborts in-flight IPC, and never checks cancella | Checkpoint 10 — frontend ↔ Tauri command contract |
| R21 | updated | — | downgrade: exported 'readArchiveEntryFile' has a no-abort chunk loop, but current App/ArchiveBrowser do not import or call it. The live archive preview path is 'Arch | Checkpoint 28 — archive content scope and selection persistence |
| R22 | updated | — | upgraded to confirmed P2 UI race: ArchiveBrowser entry buttons remain enabled during reads; 'openTextEntry' does not use a request generation token/AbortController;  | Checkpoint 13 — retrieval completeness and async UI races |
| R23 | confirmed | P2 | current-message fallback retrieval receives 'truncated: boolean' from 'get_attachment_document_context' but ignores it when appending the content to the model contex | Checkpoint 13 — retrieval completeness and async UI races |
| R24 | updated | — | Superseded by R136 after current App component identity was rechecked. | Checkpoint 23 — preview, edit and send lifecycle |
| R25 | confirmed | P2 | FilePreviewPane's cleanup only suppresses stale React state updates and revokes object URLs; it does not abort 'loadStoredAttachment' / 'readStoredAttachment', chunk | Checkpoint 13 — retrieval completeness and async UI races |
| R26 | confirmed | P1/P2 | embedding recovery detects missing sqlite-vec rows or wrong canonical embedding dimensions in 'reopen_completed_embedding_job_if_incomplete', then reopens the job. B | Checkpoint 14 — embedding recovery and Vision asset identity |
| R27 | provisional | P2 | Vision chunk replacement identifies existing image chunks by 'assetOrdinal + fileName + source', despite storing stable 'assetId' in chunk metadata. Input validation | Checkpoint 14 — embedding recovery and Vision asset identity |
| R28 | confirmed | P2 | archive indexing writes 'extracted_documents.status='processing'' and incrementally inserts 'archive_entries' without an archive-specific journal/transaction/lease.  | Checkpoint 15 — archive crash consistency and lifecycle |
| R29 | provisional | P2 | Superseded by R79 (nested archive cache identity leak confirmed). | Checkpoint 15 — archive crash consistency and lifecycle |
| R30 | confirmed | P2 | 'storage_operations' is append-only in current code; no pruning/retention routine was found. It records every 'store_blob', 'delete_blob', 'import_batch' and 'docume | Checkpoint 16 — blob journal and storage-scale review |
| R31 | confirmed | P1/P2 | editing/rewinding a user message in 'Storage::start_turn' or 'rewind_chat' deletes that message and all later messages. 'agent_tasks.message_id' is 'ON DELETE SET NU | Checkpoint 17 — task ownership versus chat/message lifecycle |
| R32 | confirmed | P1/P2 | 'inventory_task_document_coverage_record' inventories every section, chunk, asset and archive entry for every task document in one SQLite transaction, creating/upser | Checkpoint 18 — task inventory scale and cross-layer size contracts |
| R33 | updated | — | response envelope concern remains: task manifest includes every image asset and each parsed metadata object in one JSON response; each asset metadata is bounded indi | Checkpoint 20 — Agent Runtime startup recovery and IPC lifecycle |
| R35 | confirmed | P2 | FileReader spreadsheet cell inventory permits 100,000 cell chunks (plus range chunks and normal text chunks), but Rust document validation rejects more than 50,000 t | Checkpoint 18 — task inventory scale and cross-layer size contracts |
| R36 | confirmed | P2 | 'collectSpreadsheetCellChunks' creates one chunk per cell and caps only aggregate cell text at 12 MiB; it does not split or cap an individual cell's 'valueText', for | Checkpoint 45 — per-cell and embedding input bounds |
| R38 | provisional | P2 | Node 'parseRuntimeCommand' rejects command lines >1 MiB, but 'index.ts' accepts up to 8 MiB and only assigns 'commandId' after 'parseRuntimeCommand' succeeds. For a  | Checkpoint 20 — Agent Runtime startup recovery and IPC lifecycle |
| R40 | confirmed | P2 | 'agent-runtime/scripts/local-smoke.mjs' runs 'task.execute' after planning, but its mock HostBridge fixture only implements planning methods plus 'get_task_execution | Checkpoint 21 — Agent Runtime tests and local smoke test |
| R43 | confirmed | P2 | Merged into D3 (same partial table/row source-inventory gap). | Checkpoint 27 — spreadsheet coverage and composer-state consistency |
| R44 | updated | — | Broadened by R132 to include all preview types, not only images. | Checkpoint 85 — broaden R132: all previews reload and reparse the full source |
| R45 | confirmed | P2 | 'handleEdit(index)' restores the selected user message's text and attachments but does not clear or restore 'archiveContextFiles'. Editing an older message while the | Checkpoint 23 — preview, edit and send lifecycle |
| R46 | confirmed | P2 | Canonical New Chat transition race; R138 is a duplicate confirmation. | Checkpoint 23 — preview, edit and send lifecycle |
| R47 | confirmed | P2 | 'handleSend' only has 'try/finally', no 'catch'; 'handleSendInternal' calls 'start_turn' before entering its main processing 'try' block (including the model-unavail | Checkpoint 52 — command failure feedback |
| R48 | updated | — | /R102: App's 'handleEdit' does not call 'rewind_chat' immediately; it stores 'rewindMessageId' and the next 'handleSendInternal' passes it to 'start_turn'. 'Storage: | Checkpoint 54 — rewind leak affects the active edit path |
| R50 | confirmed | P2 | 'reconciliation::reconcile' is implemented and unit-tested but is not called at startup and has no Tauri command or other application entry point. It is therefore no | Checkpoint 25 — cross-process storage coordination and reconciliation access |
| R51 | confirmed | P1/P2 | import/archive serialization uses static 'tauri::async_runtime::Mutex' gates ('IMPORT_GATE', 'ARCHIVE_GATE'), which coordinate only within one process. The Tauri bui | Checkpoint 25 — cross-process storage coordination and reconciliation access |
| R53 | confirmed | P2 | 'handleEdit' replaces React 'attachments' state with the edited message's attachments but does not clear/remove existing persisted composer references for the curren | Checkpoint 27 — spreadsheet coverage and composer-state consistency |
| R54 | provisional | P2 | 'extractStoredFile' for Office/PDF calls 'ast.to('md', { includeImages: 'ocr-text-only' })' and throws if Markdown is empty before calling 'extractOfficeAssets(ast)' | Checkpoint 27 — spreadsheet coverage and composer-state consistency |
| R56 | provisional | P2 | selected archive-entry context is held only in React 'archiveContextFiles', passed into the current turn, then cleared. 'start_turn' persists the user text and attac | Checkpoint 28 — archive content scope and selection persistence |
| R57 | updated | — | remains provisional: no aggregate cap on the number/total bytes of selected archive-entry contents in 'archiveContextFiles'; each entry is individually limited to 8  | Checkpoint 28 — archive content scope and selection persistence |
| R58 | confirmed | P2 | archive indexing stores ordinary entries as blob-backed 'archive_entries' and only recursively processes nested archive files. It does not run the normal Office/PDF/ | Checkpoint 28 — archive content scope and selection persistence |
| R60 | confirmed | P2 | Agent Runtime stores Mastra workflow snapshots in a separate 'mastra-runtime.db' under the app data directory. Chat deletion cascades Rust 'agent_tasks' but does not | Checkpoint 29 — deletion semantics and persisted user data |
| R61 | updated | — | App's 'progressPoll' independently calls 'get_task_execution_manifest' every 1.2 seconds while Agent Runtime is active, then reads only 'task.status', progress count | Checkpoint 55 — third full-manifest polling loop in App |
| R63 | confirmed | P2 | 'request_agent_task_cancel_record' only sets 'cancel_requested=1' and emits an event; it never transitions a queued/planning/running task to 'cancelled'. 'list_recov | Checkpoint 32 — cancellation requests without terminalization |
| R64 | confirmed | P2 | 'routeRequest' is called with the current prompt, mode setting, selected model, installed models and thinking toggle; it receives no message history, prior route, ta | Checkpoint 34 — model routing versus product specification |
| R65 | updated | P2 | the Master Specification describes model handoff/delegation, but current chat routing selects one backend for the whole response and Agent Runtime uses the same 'tas | Checkpoint 34 — model routing versus product specification |
| R66 | provisional | P2 | 'generateDocumentSummary' checks for a completed cached summary but does not atomically claim a document/model/version summary job. 'document_summary_parts' is keyed | Checkpoint 35 — document summary concurrency, metadata budget and cancellation |
| R67 | confirmed | P2 | 'chunkSource' injects 'chunkMetadata' and 'sectionMetadata' verbatim into every Map prompt. Rust allows each chunk/section metadata JSON up to 256 KiB, while the Gem | Checkpoint 35 — document summary concurrency, metadata budget and cancellation |
| R68 | confirmed | P2 | the first planning pass in 'generateDocumentSummary' calls 'readChunks' over the entire document and computes map group boundaries without checking the AbortSignal.  | Checkpoint 35 — document summary concurrency, metadata budget and cancellation |
| R69 | provisional | P3 | 'summarySources' deduplicates by attachment reference/version/message ordinal, not by the canonical 'documentId'/blob hash. The same underlying file attached twice t | Checkpoint 35 — document summary concurrency, metadata budget and cancellation |
| R70 | provisional | P2 | 'estimateTokens' is a hand-weighted character heuristic (Latin 0.32, Cyrillic/punctuation 0.5, other scripts 1.0) rather than a model tokenizer. It explicitly acknow | Checkpoint 35 — document summary concurrency, metadata budget and cancellation |
| R72 | confirmed | P2 | 'save_attachment_document_asset_vision_description' merges the new Vision description into existing asset metadata and rejects the update if the combined JSON exceed | Checkpoint 36 — direct-image OCR and Vision metadata limits |
| R74 | confirmed | P2 | direct image extraction calls 'readImageFile(file, signal)' before checking whether the image exceeds 'MAX_ASSET_BYTES' (16 MiB). Imports may be as large as 512 MiB. | Checkpoint 36 — direct-image OCR and Vision metadata limits |
| R75 | confirmed | P2 | direct image extraction stores the entire 'ocrText' string in 'document_assets.metadata_json' without truncating or bounding it, while Rust rejects per-asset metadat | Checkpoint 36 — direct-image OCR and Vision metadata limits |
| R76 | confirmed | P2 | 'readTextFile' uses 'file.text()' without an AbortSignal; 'readOfficeFile'/'extractStoredFile' call 'file.arrayBuffer()' before parser cancellation can take effect.  | Checkpoint 37 — cancellation and preflight ordering in file extraction |
| R77 | confirmed | P2 | generic text extraction calls 'file.text()', then 'splitIntoChunks()' across the entire content, and only afterwards checks the 50,000 chunk / 32 MiB document budget | Checkpoint 37 — cancellation and preflight ordering in file extraction |
| R78 | confirmed | P2 | 'extractStoredArchive' has no AbortSignal parameter and invokes 'index_attachment_archive' as one non-cancellable Tauri operation. 'processStoredAttachmentOnce' can  | Checkpoint 37 — cancellation and preflight ordering in file extraction |
| R79 | confirmed | P2 | 'create_document' assigns nested archive 'extractor_version = "1:{parent_entry_id}"'. Parent archive entries receive new UUIDs each time the root archive is re-index | Checkpoint 38 — nested archive cache identity leak |
| R82 | confirmed | P2 | 'IMAGE_EXTENSIONS' advertises 'tif', 'tiff', 'avif', 'heic', and 'heif' as supported images, and the direct image path sends the original 'File' straight to Tesserac | Checkpoint 39 — OCR format coverage and third-party notices |
| R83 | confirmed | P2 | animated GIF is accepted but Tesseract.js only reads the first frame; the current pipeline has no frame enumeration/sampling, so other frames are not OCRed or descri | Checkpoint 39 — OCR format coverage and third-party notices |
| R84 | confirmed | P2 | local OCR resources include only 'eng' and 'ukr', and OfficeParser/Tesseract are configured for 'eng+ukr'. Other document languages have no traineddata bundle, langu | Checkpoint 39 — OCR format coverage and third-party notices |
| R86 | confirmed | P2 | the planning workflow persists the full 'plan_json' in one 'save_agent_task_plan' transaction, then performs one separate 'upsert_agent_task_step' RPC/SQLite transac | Checkpoint 40 — non-atomic task-plan persistence |
| R89 | confirmed | P2 | 'src/main.tsx' wraps App in React.StrictMode. In development, effects are mounted/cleaned up/remounted. 'FilePreviewPane' cleanup only sets a 'cancelled' boolean; it | Checkpoint 41 — startup recovery and React StrictMode side effects |
| R90 | confirmed | P1 | App's 'resumeInterruptedAgentTasks' startup effect automatically loops over up to 25 recoverable tasks and invokes the synchronous Tauri 'agent_runtime_start_task_pl | Checkpoint 41 — startup recovery and React StrictMode side effects |
| R91 | confirmed | P2 | the same startup effect resumes tasks independently of 'modelsLoaded'/Ollama readiness. Task planning checks '/api/tags' with a 2.5-second timeout and marks failures | Checkpoint 41 — startup recovery and React StrictMode side effects |
| R92 | confirmed | P2 | 'resolveConversationAttachmentReferences' detects explicitly named files into 'named', but for multiple different named files of the same type it later selects only  | Checkpoint 42 — historical attachment resolver correctness |
| R93 | confirmed | P2 | Merged into ST4 (same legacy Office format resolver/extractor mismatch). | Checkpoint 42 — historical attachment resolver correctness |
| R94 | confirmed | P2 | 'isAllRequest' recognizes Ukrainian 'файл/документ' and English 'archives/attachments', 'pdf', 'docx', 'xlsx', 'pptx', but omits English 'file(s)' and 'document(s)'. | Checkpoint 42 — historical attachment resolver correctness |
| R95 | provisional | P2 | 'fullDocumentSummaryRequest' can be triggered entirely by 'historicalAttachmentSources', and the App then reprocesses/Map-Reduces those prior documents and runs the  | Checkpoint 43 — historical full-analysis verification path |
| R96 | confirmed | P2 | current storage/embedding code hardcodes 'nomic-embed-text:latest'. The Ollama library maps this to Nomic Embed Text v1.5; the MTEB model registry lists v1.5 as 'eng | Checkpoint 44 — embedding model language, prefixes and identity |
| R97 | confirmed | P2 | Nomic's official v1.5 model card instructs RAG users to prefix document inputs with 'search_document: ' and query inputs with 'search_query: '. Current 'createBackgr | Checkpoint 44 — embedding model language, prefixes and identity |
| R98 | confirmed | P2 | embedding rows/jobs are keyed by the literal model name 'nomic-embed-text:latest' only. The app does not store/compare the Ollama model digest or Modelfile fingerpri | Checkpoint 44 — embedding model language, prefixes and identity |
| R99 | confirmed | P2 | even a spreadsheet cell that fits the 256 KiB storage limit can exceed the 'nomic-embed-text:latest' Ollama model's 2K-token context. The embedding client sends each | Checkpoint 45 — per-cell and embedding input bounds |
| R100 | confirmed | P2 | 'list_messages' returns the entire chat with no pagination; startup then issues one 'list_message_attachments' Tauri call per message inside an unbounded 'Promise.al | Checkpoint 46 — long-chat rendering and restore scalability |
| R101 | confirmed | P3 | transcript children use 'key={index}' despite messages having stable 'dbId'/'turnId'. Editing/rewinding removes and shifts messages, so React can reuse stateful 'Cod | Checkpoint 46 — long-chat rendering and restore scalability |
| R102 | confirmed | P2 | 'agent_tasks.message_id' is 'ON DELETE SET NULL', while 'rewind_chat' deletes the edited target message and all later messages. It does not cancel/delete the corresp | Checkpoint 50 — rewind also orphans Agent Runtime tasks |
| R103 | confirmed | P2 | 'EXTRACTOR_VERSION' is a manually maintained string containing OfficeParser 8.9.0, Tesseract.js 7.0.0 and generic 'assets-v1', but it does not fingerprint the actual | Checkpoint 47 — extractor and model-derived cache versioning |
| R104 | confirmed | P2 | Vision descriptions are cached by 'visionModel' string + prompt version; document summaries by model name + summarizer version; embeddings by model-name tag. None re | Checkpoint 47 — extractor and model-derived cache versioning |
| R105 | confirmed | P2 | 'records.rs::start_turn' inserts 'user_content' and 'prompt_content' directly without applying the 'MAX_MESSAGE_BYTES' validation used by the separate 'save_message' | Checkpoint 51 — unbounded user turn insertion |
| R106 | confirmed | P3 | 'restoreChat' and 'handleNewChat' catch storage/create errors only with 'console.error'; they do not expose an actionable error in the UI. If SQLite/chat creation fa | Checkpoint 52 — command failure feedback |
| R107 | confirmed | P1/P2 | Tauri distinguishes plain synchronous commands (main thread), '#[tauri::command(async)]' synchronous bodies (async runtime worker), and 'spawn_blocking' (blocking po | Checkpoint 58 — correction to archive cancellation claim; Tauri blocking work |
| R108 | confirmed | P1/P2 | Canonical current finding for R19 (unregistered get_task_execution_manifest command). | Checkpoint 59 — frontend invokes an unregistered Tauri command |
| R109 | confirmed | P1 | even if R108 is fixed, 'progressPoll' cannot update during the task because App immediately awaits 'agent_runtime_start_task_planning' and then 'agent_runtime_execut | Checkpoint 59 — frontend invokes an unregistered Tauri command |
| R110 | confirmed | P2 | 'ChatInput' reads the entire clipboard image into a 'Uint8Array'; 'import_clipboard_image' then clones the raw request body with 'bytes.to_vec()' before the Rust sto | Checkpoint 61 — clipboard image payload preflight and feedback |
| R111 | confirmed | P3 | clipboard image import catches errors only with 'console.error'; the user receives no visible explanation when an unsupported/oversized clipboard image fails. Route  | Checkpoint 61 — clipboard image payload preflight and feedback |
| R113 | confirmed | P1 | each 'index_imported_archive' invocation creates a fresh 'ArchiveBudget' with a 1 GiB uncompressed-total cap. 'process_selected_paths' can process up to 100 archives | Checkpoint 62 — aggregate archive expansion budget is missing |
| R114 | updated | — | is not a claim that the initial Rust archive decompression happens on the WebView thread: 'process_selected_paths' already calls 'index_imported_archive' inside 'spa | Checkpoint 63 — archive frontend extraction cost and hidden limits |
| R115 | confirmed | P2 | archive entries are stored by Rust up to the backend per-entry limit (512 MiB), but the frontend 'readArchiveEntryFile'/'extractStoredArchive' only reads entries up  | Checkpoint 63 — archive frontend extraction cost and hidden limits |
| R116 | confirmed | P2 | 'build_preview_response' explicitly accepts 'HEAD', but when no Range header is present it rejects any file larger than 2 MiB with '416 RANGE_NOT_SATISFIABLE' before | Checkpoint 66 — preview protocol HEAD handling |
| R117 | confirmed | P2 | 'list_recoverable_agent_tasks' returns at most 25 tasks ('LIMIT 25') and App calls it once during startup with no cursor/offset or subsequent drain loop. If more tha | Checkpoint 69 — recoverable-task query hard cap |
| R118 | confirmed | P2 | Rust accepts Agent Runtime stdout frames up to 8 MiB, and Node 'writeResponse' has no output-size guard. Rust limits each persisted step output to 1 MiB, but 'TaskPl | Checkpoint 70 — Agent Runtime aggregate response and host-request timeouts |
| R119 | confirmed | P2 | 'createHostBridge' imposes a fixed 30-second timeout for every Rust host method. On timeout it removes/rejects the pending request but sends no cancellation to Rust; | Checkpoint 70 — Agent Runtime aggregate response and host-request timeouts |
| R120 | confirmed | P2 | App creates each Agent task with the selected 'backendConfig.ollamaModel' ('modelName' is persisted in 'agent_tasks' and returned in the task manifest). However, Age | Checkpoint 71 — Agent Runtime ignores per-task model selection |
| R121 | confirmed | P2 | 'save_document_evidence_record' computes 'content_sha256' by concatenating optional 'content_text', serialized 'structured_content_json', and 'asset_blob_sha256' dir | Checkpoint 72 — evidence hash is not structurally unambiguous |
| R122 | updated | — | to avoid overstating the empty-string case: chunk units are protected by a later canonical-source comparison requiring 'content_text' to equal the actual source chun | Checkpoint 75 — refine R122 after tracing canonical-source verification |
| R124 | confirmed | P1/P2 | 'readTextFile(file)' is only 'return file.text()'; it has no text-specific byte cap or streaming decoder. The general import cap permits files up to 512 MiB, so a la | Checkpoint 77 — text files are fully materialized without a text-specific cap |
| R125 | confirmed | P1/P2 | direct image extraction calls Tesseract.js 'worker.recognize(file)' after only the general 512 MiB file-size check. It does not inspect decoded width×height or enfor | Checkpoint 78 — direct image OCR lacks a pixel-dimension budget |
| R127 | confirmed | P2 | all text extensions use 'File.text()' with UTF-8 decoding only. There is no BOM/encoding detection or fallback for common Windows encodings such as CP1251 and UTF-16 | Checkpoint 79 — plain-text encoding and CSV structure |
| R128 | confirmed | P2 | '.csv' is included in 'TEXT_EXTENSIONS' and routed through 'readTextFile' + generic 'splitIntoChunks', not the spreadsheet/table extraction path. It produces plain t | Checkpoint 79 — plain-text encoding and CSV structure |
| R129 | confirmed | P2 | the frontend direct Vision path uses 'VISION_PROMPT_VERSION = 2', while 'agent-runtime/src/workers/vision.ts' uses 'VISION_PROMPT_VERSION = 1'. Full-document analysi | Checkpoint 80 — two Vision implementations use incompatible cache versions |
| R130 | confirmed | P2 | 'detectIntent' checks 'imageRequests' and returns '"image"' before calling 'isTranslationRequest'. A normal translation request containing a quoted phrase such as 'T | Checkpoint 82 — translation intent loses to image-keyword detection |
| R131 | false positive | P2 | 'imageRequests' includes the standalone English token '"draw"', matched by 'containsTerm'. Ordinary requests such as “draw a conclusion from this table”, “draw a com | Checkpoint 83 — generic “draw” keyword misroutes non-image requests |
| R132 | updated | — | for non-image files 'FilePreviewPane' stores 'result.content.trim()' in component state and renders the entire string in the preview. For a permitted 512 MiB text fi | Checkpoint 86 — preview also renders unbounded text into React |
| R133 | confirmed | P2 | the preview effect cleanup sets 'cancelled=true' and revokes 'objectUrl' only if it has already been created. If the pane closes/changes while 'await loadStoredAttac | Checkpoint 84 — preview reconstructs full binary and leaks late object URLs |
| R135 | confirmed | P2 | 'ChatMessageItem' is exported as a plain function, not memoized. App updates the 'messages' array while streaming assistant tokens; the parent therefore re-renders e | Checkpoint 87 — chat history re-renders and reparses on every token |
| R136 | confirmed | P2 | 'FilePreviewPane' is rendered without a React 'key' in 'App.tsx', so selecting another attachment reuses the same component instance. 'searchDocuments()' captures th | Checkpoint 89 — Markdown/chat input and preview request lifecycle |
| R137 | confirmed | P2 | 'restoreChat()' sets 'chatId' as soon as it has selected the latest chat (line 639), then awaits 'list_messages', 'list_composer_attachments', and per-message attach | Checkpoint 90 — App startup and new-chat transition races |
| R138 | confirmed | P2 | Duplicate confirmation of R46; do not count separately. | Checkpoint 90 — App startup and new-chat transition races |
| R139 | confirmed | P3 | the Rust command accepts 'query_embedding: Option<Vec<f32>>' and converts the entire vector into a second 'Vec<u8>' for sqlite-vec without validating its length or f | Checkpoint 93 — document-search IPC input validation |
| R140 | confirmed | P2 | 'set_document_coverage_unit_status' accepts 'processed -> verified' whenever an evidence_id exists. It does not invoke or require 'verify_task_document_coverage', do | Checkpoint 94 — Agent Task coverage authorization and verification state invariants |
| R141 | confirmed | P2 | 'upsert_document_coverage_units_record(task_id, document_id, ...)' verifies only that the task and extracted document independently exist. It does not verify that 'd | Checkpoint 94 — Agent Task coverage authorization and verification state invariants |
| R142 | confirmed | P2 | summary APIs accept only a document UUID and do not require a chat ID/reference/version, a summary-job lease token, or a task scope. In particular, 'get_document_sum | Checkpoint 95 — document-summary IPC lacks chat scope and write ownership |
| D1 | confirmed | P1/P2 | Evidence mutation can leave a previously verified coverage unit verified | Main registry |
| D2 | confirmed | P2 | Global evidence uniqueness key with mutable task ownership can reassign evidence across tasks | Main registry |
| D3 | confirmed | P2 | Source inventory misses partial table/row omissions | Main registry |
| D4 | confirmed | P2 | Agent Runtime Vision fallback is not merged into the same-turn final prompt | Main registry |
| D5 | confirmed | P2 | Worker citations are not validated against the actual source chunk IDs | Main registry |
| D6 | confirmed | P2 | Archive depth limit in SQLite schema (2) conflicts with runtime depth (32) | Main registry |
| ST1 | policy/decision | P2 | Extracted document cache and source blobs remain after deleting last chat reference; retention policy absent | Main registry |
| ST2 | confirmed | P2 | Blob reconciliation exists but has no application entry point | Main registry |
| ST3 | policy/decision | P2 | Hard resource limits are not configurable and can reject otherwise supported large inputs | Main registry |
| ST4 | confirmed | P2 | Resolver advertises legacy Office formats that the extractor does not support | Main registry |
| ST5 | updated | — | remains downgraded: reference IDs and version IDs are immutable in current storage paths; the preview pane is not keyed, but it reruns its load effect when 'attachme | Checkpoint 23 — preview, edit and send lifecycle |
| ST6 | confirmed | P2 | Full-file materialization creates multiple large in-memory copies before parsing | Main registry |
| C1 | confirmed | P2 | Root verification script omits Agent Runtime tests/build | Main registry |
| C2 | confirmed | P1/P2 | CI formats/mutates source and pushes commits; npm install rather than npm ci | Main registry |
| C3 | confirmed | P2 | Fresh clone setup does not install nested Agent Runtime dependencies | Main registry |
| C4 | confirmed | P2 | Critical cross-layer integration tests are missing | Main registry |
| C5 | confirmed | P2 | Architecture/spec/README documentation is stale or contradictory | Main registry |
| C6 | confirmed | P3 | Unused dependency and tracked backups/snapshots add repository noise | Main registry |
| C7 | confirmed | P3 | tracked 'sonne_ports.txt' contains a local macOS process/port listing, local account name, PIDs and listening ports (including local services). The historical audit/ | Checkpoint 22 — historical artifacts and repository hygiene |
| C9 | confirmed | P1/P2 | no tests exist for 'src/fileReader.ts' or real OfficeParser/Tesseract/PDF extraction, no React/App/IPC integration tests, and no tests for 'import.rs', 'attachments. | Checkpoint 26 — CI, test matrix and release verification |
| C10 | confirmed | P2 | CI only runs macOS 15 and Ubuntu; no Windows job. 'tauri.conf.json' declares all bundle targets, while Windows-specific file paths, Node sidecar executable, archive  | Checkpoint 26 — CI, test matrix and release verification |
| C11 | confirmed | P2 | CI runs 'npm audit' only for Agent Runtime production dependencies. Root frontend dependencies and Rust dependencies have no automated audit ('npm audit' / 'cargo au | Checkpoint 26 — CI, test matrix and release verification |
| C12 | confirmed | P2 | 'macos-check.yml' runs 'npm run prepare:agent-runtime' and 'npm run check' (Vite build, Rust tests/check/fmt) but never runs 'tauri build' or an equivalent bundle va | Checkpoint 26 — CI, test matrix and release verification |
| C15 | confirmed | P2 | 'docs/ARCHITECTURE.md' labels itself an audited current architecture but describes the old MVP: no database/schema, no filesystem service, no tests, no Git metadata; | Checkpoint 33 — architecture/specification drift |
| C16 | confirmed | P2 | 'agent-runtime/README.md' explicitly says the package is not wired into React or Tauri, not bundled as a sidecar, and does not replace frontend summary orchestration | Checkpoint 33 — architecture/specification drift |
| C17 | confirmed | P2 | 'docs/LOCAL_AGENT_FILE_ENGINE_REWRITE.md' still labels itself active for the old 'work/mastra-orchestrator-spike-20261201' branch and baseline commit '949daa...'; it | Checkpoint 33 — architecture/specification drift |
| C18 | confirmed | P2 | vendored Tesseract worker/core/WASM/traineddata under 'public/resources/tesseract' have no adjacent license/notice file. 'tesseract.js' and 'tesseract.js-core' are A | Checkpoint 39 — OCR format coverage and third-party notices |
| C19 | confirmed | P1/P2 | no automated test boots the real Tauri app + Rust storage + Node sidecar + local Ollama as one system. Agent Runtime task tests use a fake HostBridge; root document- | Checkpoint 48 — test-suite coverage and false-positive guardrails |
| C20 | confirmed | P2 | no tests cover 'execute_task' timeout while Node continues, cancellation arriving after 'active_task_id' clears, cancelled-task terminalization, planning restart wit | Checkpoint 48 — test-suite coverage and false-positive guardrails |
| C21 | confirmed | P2 | attachment resolver tests cover Ukrainian all-files phrases and ordinary ambiguity, but do not cover English “all previous files/documents”, multiple explicitly name | Checkpoint 48 — test-suite coverage and false-positive guardrails |
| C27 | confirmed | P1/P2 | the highest-risk user-data/security boundaries have no module-local tests at all: import path authorization/selection ('import.rs'), attachment reference/version lif | Checkpoint 57 — Rust module test inventory |
| C28 | confirmed | P1/P2 | there is no automated test that extracts/compares frontend invoke command names against Tauri registrations. This allowed a user-visible command-not-found defect to  | Checkpoint 60 — frontend/Rust IPC name cross-check |
| C29 | confirmed | P2 | the only tracked third-party notice is 'agent-runtime/THIRD_PARTY_NOTICES.md'. It lists four direct Agent Runtime packages and explicitly says it is not a complete t | Checkpoint 81 — third-party license inventory is explicitly incomplete |

## Об'єднання та корекції, щоб не рахувати дублікати

- **R19:** Merged into R108 (same unregistered get_task_execution_manifest command defect).
- **R24:** Superseded by R136 after current App component identity was rechecked.
- **R29:** Superseded by R79 (nested archive cache identity leak confirmed).
- **R43:** Merged into D3 (same partial table/row source-inventory gap).
- **R46:** Canonical New Chat transition race; R138 is a duplicate confirmation.
- **R93:** Merged into ST4 (same legacy Office format resolver/extractor mismatch).
- **R108:** Canonical current finding for R19 (unregistered get_task_execution_manifest command).
- **R138:** Duplicate confirmation of R46; do not count separately.
- **R44:** Broadened by R132 to include all preview types, not only images.

- **ST5:** false positive, вилучено з підтверджених дефектів у checkpoint 68: attachment reference immutable за версією.
- **R10:** provisional lead; звичайне збереження extracted document виконується однією SQLite-транзакцією, тому partial chunk commit для цього шляху не підтверджено. Потрібен окремий runtime/crash-injection test перш ніж вважати дефектом.
- **R11:** provisional/policy: top-level archive може завершитися з failed nested entry, але manifest/coverage має показувати incomplete entry; перевірити UX контракт.
- **R12:** уточнений/замінений R79 щодо нестабільної ідентичності nested archive cache.
- **R13:** bounded high-peak-memory risk, не unbounded memory defect.
- **R14:** не підтверджено, що великі model outputs потрапляють у event payload; не підвищувати без caller trace.
- **R15:** об'єднано в R107 (командне планування/блокування).
- **R17, R18, R22, R27, R33, R38, R54, R56, R57, R66, R95:** лишаються provisional або policy-dependent до цільових runtime/fixture tests.
- **R116:** protocol defect у невикористаному наразі `sonne-file` scheme; низький пріоритет до появи реального caller.
- **R138:** duplicate of R46, not a separate issue.

## Критичні acceptance gates

1. Security: S1–S4, R51, R113, R140–R142; перевірити Tauri command ACL, CSP, path grants, cross-chat scope.
2. Task integrity/recovery: R1–R8, R16, R31, R32, R40/R86, R61/R63, R90/R91, R102, R108/R109, R117–R122, R140/R141.
3. File pipeline/scale: R20/R21/R25, R26, R28/R79, R35/R36, R74–R84, R99, R110, R113–R115, R124/R125/R127/R128, R132/R133.
4. UI/data correctness: R23, R45/R53, R47/R106, R92/R94, R100/R101/R135–R138.
5. Build/release: C7, C9–C12, C15–C21, C27–C29; include migration fixtures, IPC contract tests, full license/SBOM and packaged offline smoke.

