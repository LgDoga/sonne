# SONNE — Backend, Rust and Tauri Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source ref: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Scope: Tauri v2 host lifecycle, Rust command registration and contracts, SQLite storage access, import and binary IPC, archive/attachment streaming, Agent Runtime child-process bridge, and Node JSONL protocol.
- Evidence method: GitHub source tree and line-range inspection of Rust and TypeScript sources. No local compilation, runtime, sidecar, Ollama or fault-injection test was available.

## 1. Executive assessment

The backend is a single Tauri host with a Rust-owned SQLite database and filesystem blob store. It registers explicit commands for chat/message persistence, attachment import and reading, document extraction/indexing/retrieval, agent task state, evidence and coverage. A Node sidecar hosts the Agent Runtime and communicates with Rust over newline-delimited JSON on stdin/stdout. Agent host requests are narrowly allowlisted and task-scoped.

There are several sound design decisions:
- SQLite is initialized with foreign keys, WAL, a busy timeout, and transactional schema migration.
- Long file imports use a worker connection and `spawn_blocking`, avoiding filesystem hashing/copying while holding the global Storage mutex.
- Import and archive gates serialize operations whose attachment ordering/deletion semantics need coordination.
- Attachment and archive reads resolve the immutable blob and open its file under the database lock, then perform bounded chunk I/O on a blocking worker after releasing the lock.
- `start_turn` is transactional: it rewinds if requested, creates user and assistant rows, promotes composer attachments and updates the chat timestamp in one transaction.
- Agent host requests validate the active task scope and use an allowlisted method dispatcher; task step leases, checkpoints and cancellation state are persisted in SQLite.
- Agent Runtime shutdown kills and waits for the child process and fails pending request waiters.

The principal backend reliability concern is the Agent Runtime command boundary. Long-running sidecar calls are exposed as synchronous Tauri commands and wait on blocking channels for up to 120–130 seconds. In addition, the Rust-side timeout does not cancel the Node execution, but clears the active task scope, leaving the remote operation running without its host authorization context. The JSONL frame limit is also checked only after an entire line has already been allocated by the reader.

The audit is static. These findings are supported by source control flow; no runtime hang, >120-second execution or memory exhaustion was induced.

## 2. Backend structure and ownership

### Tauri host
- `src-tauri/src/main.rs`: delegates to `sonne_lib::run()`.
- `src-tauri/src/lib.rs`: registers plugins, initializes Storage and AgentRuntimeService in setup, manages both as Tauri state, and registers the command surface.

### Storage modules
- `storage/mod.rs`: SQLite initialization, schema migrations, global Storage connection and worker connections.
- `storage/commands.rs`: chat/message and attachment-reference command handlers.
- `storage/records.rs`: chat/message transaction logic.
- `storage/blobs.rs`: blob paths, hashing, storage journal and recovery.
- `storage/import.rs`: dialog/file import, clipboard image import, import/archive gates and async worker flow.
- `storage/attachments.rs`: immutable attachment references, preview reads and chunk streaming.
- `storage/archive.rs`: archive indexing, nested entries and archive chunk reads.
- `storage/processing.rs`: document extraction persistence, assets, embedding and summary job commands, search/context.
- `storage/tasks.rs`: persistent Agent Runtime task, step lease, document coverage and evidence operations.
- `storage/reconciliation.rs`: interrupted storage reconciliation.

### Agent Runtime
- `src-tauri/src/agent_runtime.rs`: Node child process, JSONL reader/writer, request correlation, task scope and host request dispatch.
- `agent-runtime/src/index.ts`: Node JSONL protocol loop and serialized command queue.
- `agent-runtime/src/protocol.ts`: Zod command validation.
- `agent-runtime/src/host-bridge.ts`: host RPC allowlist, request correlation and timeout.
- `agent-runtime/src/runtime.ts`: Mastra lifecycle, planning, task execution, cancellation polling, worker execution and recovery.

## 3. Tauri startup and command registration

`src-tauri/src/lib.rs:49–143` constructs the application:
1. Registers the `sonne-file` asynchronous URI scheme.
2. Initializes opener and dialog plugins.
3. Resolves app data directory and calls `Storage::initialize`.
4. Manages `Mutex<Storage>`.
5. Spawns `AgentRuntimeService` and manages it.
6. Registers the storage and Agent Runtime command handlers.

Startup is fail-fast: Storage initialization or sidecar startup failure aborts setup via `std::io::Error::other`. This avoids a partially initialized app silently running without a required backend. It also means the packaged Agent Runtime binary and entrypoint are startup-critical even if the user does not immediately invoke agent features. Whether that is the desired product availability contract should be assessed in Stage 7/11.

The command registration list includes the frontend's core commands such as `start_turn`, `update_message`, chat list/restore, import, preview reads, document processing/search and agent tasks. No missing registration was established for the commands reviewed.

## 4. Storage locking and concurrency

### 4.1 Global connection and worker connection design

`Storage` owns one rusqlite `Connection` and the storage root path. Tauri manages it as `Mutex<Storage>`. The main connection is opened with `SQLITE_OPEN_FULL_MUTEX`; initialization sets a 10-second busy timeout, foreign keys, WAL, synchronous NORMAL, temp_store MEMORY and mmap_size.

`Storage::open_worker()` opens an independent connection, sets a 10-second busy timeout and connection pragmas, verifies WAL mode, SQLite version (minimum 3.54.0), sqlite-vec availability and schema version. This provides a deliberate separation between app-state locking and longer worker jobs. SQLite still serializes writes; WAL permits readers during worker preparation.

### 4.2 Import gates

`storage/import.rs:20–46` defines async import and archive gates. Import operations use `spawn_blocking` and `blocking_lock`. The selected-path import:
- acquires import gate;
- briefly locks app Storage to open a worker connection;
- releases the global mutex;
- prepares and hashes files through the worker;
- indexes archives under the archive gate, without holding import gate;
- reacquires import gate to commit attachment metadata;
- emits imported/error events.

Deletion acquires archive gate before import gate. The comment explains this order prevents deletion waiting on archive indexing while holding the import gate and stalling `start_turn`. This is a considered lock-ordering design. No deadlock was proven from the inspected paths.

### 4.3 Short database commands

Many commands use synchronous `std::sync::Mutex::lock` and rusqlite operations. Several are explicitly annotated `#[tauri::command(async)]`; others are synchronous. The storage operations inspected are generally bounded SQL work, but synchronous command paths may wait for the global mutex or SQLite busy timeout. The exact UI impact under lock contention was not measured. Revisit during Stage 9 with contention benchmarks rather than treating every synchronous storage command as a confirmed defect.

## 5. Chat/message command contracts

### 5.1 `start_turn`

`storage/commands.rs:32–55` is an async Tauri command and runs under the import gate. It calls the storage transaction in `records.rs`. The transaction:
- validates chat existence;
- optionally rewinds from a user message, returning that message's attachments to composer state and deleting later messages;
- inserts the user message;
- promotes composer attachment references to the new user message;
- inserts the assistant placeholder;
- updates chat timestamp;
- reads the promoted attachment records;
- commits before returning both messages and attachment references.

This is an important atomicity guarantee: the frontend should not observe a partially created turn if the transaction fails.

### 5.2 `update_message`

`storage/commands.rs:160–177` locks Storage and calls `records::update_message`. The record method wraps content/model metadata update and chat timestamp update in a transaction, reads back the updated row, commits, then returns the persisted message. Backend code therefore reports persistence failures as command errors; it does not silently swallow them. F-002 from Stage 2 is specifically the frontend's suppression of this returned error, not a backend failure to report it.

### 5.3 Restore commands

Chat list, message list and attachment-list commands return typed Rust records and map poisoned mutex/database errors into `Result<_, String>`. The frontend startup path's console-only catch remains an error-presentation problem. Whether `list_chats` guarantees newest-first ordering was not established from this review; the SQL in `records.rs` should be explicitly checked alongside UI selection in the history stage if this ordering affects expected restore behavior.

## 6. File import and binary IPC

### 6.1 Selected path imports

The import code validates:
- at most 100 files;
- each file no larger than 512 MiB;
- batch size no larger than 1 GiB;
- regular-file metadata;
- chat existence.

It records a `storage_operations` journal entry before storing blobs. Each prepared file updates journal metadata. Partial preparation marks the operation failed and attempts to clean up unreferenced blobs. Commit creates attachment versions/references and marks the operation completed in a database transaction. The frontend import command is asynchronous by event: `import_attachments` opens the native picker, schedules a blocking worker in its callback, and returns `Ok(())` immediately; final success/error is delivered through `attachments-imported` or `attachments-import-error`.

This contract explains why the frontend's picker handler must not treat the command's immediate `Ok(())` as import completion. The reviewed component instead subscribes to the completion events.

### 6.2 F-006 re-evaluation

The backend `import_attachments` command opens a native picker and returns immediately; it does not keep a Rust-side per-chat picker invocation guard. `import_files` schedules the same selected-path worker. The shared import gate serializes actual preparation/commit work, but it does not prevent multiple picker dialogs from being opened before a selection is returned. Therefore the frontend missing busy transition is a real gap in duplicate-invocation prevention. However, duplicate dialogs or duplicate attachment records were not reproduced, and the plugin's behavior for concurrent picker calls was not verified. F-006 remains PROVISIONAL; backend review does not establish a data-corruption defect.

### 6.3 Clipboard image import

Clipboard upload requires raw binary IPC and validated chat/MIME headers. The body is copied into a Vec before the worker is spawned. The worker connection is opened under the global mutex, then actual import runs on `spawn_blocking` under the import gate. The raw request-body size limit and memory-copy cost must be checked in the security/performance stages; the reviewed excerpt does not establish a clear maximum before `to_vec()`, so this is a review lead rather than a finding.

### 6.4 Attachment/archive chunk reads

Attachment and archive read commands validate chunk length (1–4 MiB), resolve the exact immutable attachment/blob under the Storage mutex, open a file handle, release the lock, then seek/read the requested range in `spawn_blocking`. This avoids holding the database mutex during file I/O and caps each response. This is a positive backend design.

## 7. Agent Runtime sidecar and host bridge

### 7.1 Process lifecycle

`AgentRuntimeService::spawn` resolves a Node executable and entrypoint, creates the runtime data directory, validates the configured model name and rejects cloud-suffixed model names. It sets telemetry-disable environment variables and starts Node with piped stdin/stdout/stderr. Dedicated reader threads route stdout JSONL messages and stderr diagnostics. On service drop, the child is killed and waited if still running, then pending requests are failed.

Startup currently treats a missing Node binary/entrypoint or spawn failure as fatal to Tauri setup. Packaged sidecar path resolution and clean-release packaging need a separate Stage 11 test.

### 7.2 Host request security boundary

A sidecar `host.request` is parsed as JSON, then Rust checks:
- method exists;
- params is an object;
- there is an active task scope;
- request task ID matches the assigned active task;
- the method is dispatched through a narrow allowlist in `tasks::dispatch_agent_host_request`.

Rust injects/validates task ownership and task-scoped operations use the canonical Rust SQLite store. The TypeScript host bridge also validates host method names and schemas and has per-request timeouts. This is a meaningful defense-in-depth boundary.

### 7.3 Blocking Tauri command boundary — F-008

The Agent Runtime Tauri commands are synchronous handlers. Their service methods call `request()`, which waits synchronously on an mpsc receiver with timeouts of 10, 120 or 130 seconds. Under Tauri v2 command semantics, a synchronous command runs on the main thread unless explicitly declared async.

Thus a delayed sidecar response can block the main thread for the entire wait interval. This is not merely a slow operation on a background worker: the blocking wait is inside the synchronous command call chain. F-008 is CONFIRMED by source and Tauri's documented execution semantics. A delayed-response runtime test is still needed to quantify actual WebView freeze behavior in the packaged application.

### 7.4 Timeout and host scope divergence — F-009

Rust `execute_task` sets `active_task_id`, invokes `task.execute` and waits up to 120 seconds. On timeout, `request()` removes the pending response and returns an error. `execute_task` then clears `active_task_id` unconditionally after the request returns.

The Node side's `executeTask` has cancellation polling and an AbortController tied to the persisted cancellation flag, but no matching overall 120-second timeout or Rust-to-Node cancellation message. `executePlannedTask` can continue across multiple steps. Node's JSONL command queue awaits the active command before processing another command. Therefore after the Rust timeout:
- the Node execution may still be running;
- its next task-scoped host requests fail because Rust no longer has an active task ID;
- error/final-state persistence attempted through that host bridge can fail too;
- the JSONL command queue remains occupied until the task promise settles.

This is a cross-process lifecycle inconsistency and is CONFIRMED at source level. Exact stale task state and recovery timing require runtime testing. F-009 is P1 because it affects durable agent task progress and host authorization continuity.

### 7.5 JSONL frame limit — F-010

Rust reads stdout using `BufRead::lines()`, then checks `line.len()` against 8 MiB. The full line has already been allocated by the line reader before this check. The Node input side uses readline's `line` event and checks byte length only after the line has been assembled. Outbound Node JSON serialization is not visibly capped before writing stdout. The configured maximum therefore does not act as a strict memory bound for a hostile or malformed oversized line. F-010 remains PROVISIONAL because practical memory impact and reachable oversized sidecar output were not measured.

## 8. Findings

### F-008 — Agent Runtime Tauri commands synchronously block the main thread

- Severity: P1 — High.
- Status: CONFIRMED.
- Files/lines: `src-tauri/src/agent_runtime.rs:353–365`, `401–425`, `503–531`.
- Root cause: synchronous Tauri command handlers wait on blocking mpsc receive for long-running sidecar operations.
- Impact: UI/main thread can be blocked up to 120–130 seconds, health up to 10 seconds.
- Fix direction: async command boundary and blocking work isolation; retain request correlation and task scope.
- Acceptance: delayed sidecar does not block UI repaint/input or unrelated commands; timeout remains observable.
- Related stages: 2, 7, 9, 11, 13.

### F-009 — Agent execution timeout clears task host scope without cancelling runtime execution

- Severity: P1 — High.
- Status: CONFIRMED.
- Files/lines: `src-tauri/src/agent_runtime.rs:401–425`; `agent-runtime/src/runtime.ts:288–384`, `739–797`; `agent-runtime/src/index.ts:47–50`, `83–150`.
- Root cause: caller timeout is treated as operation termination; no cancellation acknowledgement exists across Rust/Node.
- Impact: continued Node execution loses host bridge scope; progress/error persistence can fail; task state can remain non-terminal until recovery.
- Fix direction: explicit cancellation protocol and terminal-state acknowledgement; keep host scope until confirmed termination.
- Acceptance: a task exceeding the caller wait budget is safely cancelled or continues with valid scope; no stranded running state after termination.
- Related stages: 2, 5, 7, 11, 13.

### F-010 — Agent Runtime frame-size validation occurs after line allocation

- Severity: P2 — Medium.
- Status: PROVISIONAL.
- Files/lines: `src-tauri/src/agent_runtime.rs:108–125`; `agent-runtime/src/index.ts:25–50`.
- Root cause: line-oriented readers materialize full frames before size validation.
- Impact: the 8 MiB transport cap does not strictly bound peak memory for a single oversized line.
- Fix direction: bounded byte-oriented framing and symmetric outbound limits.
- Acceptance: oversized frame rejected without allocation proportional to full frame; normal framing and correlation preserved.
- Related stages: 9, 10, 11.

## 9. Additional review leads (not promoted to findings)

1. **Clipboard payload allocation:** `request.body()` is copied to a Vec before a visible explicit size check in the inspected command. Trace Tauri IPC transport limits and validate raw image payload bounds in Stage 10/9.
2. **Synchronous storage commands:** some commands are synchronous and contend on the global mutex/SQLite busy timeout. Benchmark actual contention before severity assignment.
3. **Agent sidecar stderr/stdout thread startup:** thread creation uses `expect`; OS thread creation failure can panic during service initialization. Evaluate whether startup failure should be propagated rather than panicking.
4. **Node JSONL command queue:** runtime commands are serialized; one long task blocks later health/probe/shutdown commands until it settles. This is visible in source; quantify and determine whether protocol needs out-of-band cancellation/shutdown.
5. **Host request timeout:** TypeScript host bridge removes a pending request after 30 seconds, while Rust dispatch is synchronous on stdout reader thread. A slow host DB operation may cause late responses to be ignored; verify worst-case host operation duration and cancellation semantics.
6. **Sidecar lifecycle on process exit:** stdout EOF fails pending requests, but child process exit/restart and health recovery are not automatically supervised. Assess intended restart policy in Stage 7.
7. **Task recovery and lease expiry:** task step leases and recoverable task listing exist; validate all interrupted status transitions and task-level terminal-state reconciliation in Stage 7/8.
8. **Tauri preview protocol:** `sonne-file` uses asynchronous URI scheme registration; inspect path authorization, range handling and WebView origin policy in Stage 10.

## 10. Verification limits

- No local repository checkout or runtime was available.
- No Rust formatting, cargo check, cargo test, TypeScript build or sidecar smoke test was executed.
- No Tauri WebView was launched and no UI freeze was measured.
- No process timeout, child crash, oversized IPC frame or cancellation race was reproduced.
- No SQLite lock contention or import concurrency benchmark was run.
- Findings are based on source call chains and documented framework semantics, not a claim that the incidents were observed live.
- F-006 remains PROVISIONAL pending native dialog concurrency behavior.
- F-010 remains PROVISIONAL pending practical impact and bounded-reader verification.

## 11. Stage 3 conclusion

The Rust backend has a comparatively deliberate storage architecture: transactional chat writes, WAL and worker connections, import/archive serialization gates, bounded attachment chunk reads and task-scoped host RPC. These mechanisms should be preserved and tested rather than replaced wholesale.

The most important backend defects are concentrated in the Agent Runtime boundary: blocking synchronous Tauri commands and the mismatch between Rust request timeout and Node execution lifetime. The IPC size cap also needs to be made effective before line allocation. Stage 3 is complete at static source-inspection level only.

Next: **Stage 4 — File Intelligence System**, tracing the full import → validation → blob storage → extraction → document assets → OCR/Vision → chunking → embeddings → retrieval → AI context pipeline, including archive paths and unsupported/partially supported formats. Revisit the clipboard IPC size lead and file-preview protocol authorization in Stage 10.
