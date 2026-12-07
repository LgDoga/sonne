# SONNE — Agent Runtime & Orchestration Audit

- Audit date: 2026-12-07
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Evidence method: static source inspection across React, Tauri/Rust, Node IPC, Mastra workflows, worker execution, task persistence, evidence/coverage validation and relevant tests.
- Execution: tests, builds, runtime workflows and crash/recovery scenarios were not executed.

## 1. Executive assessment

Sonne's Agent Runtime is a substantial local orchestration subsystem rather than a thin prompt wrapper. The design separates planning from evidence execution, uses typed Zod schemas, persists plans and step state in Rust-owned SQLite, communicates through a JSON-lines Rust↔Node protocol, scopes host operations to one assigned task, uses step leases with heartbeat/expiry, stores progress checkpoints and outputs, retries selected transient worker errors, and independently verifies source evidence before task completion.

The main execution path is coherent:
1. React creates a durable task linked to the user's message and attachment references.
2. Tauri invokes the Node runtime for planning.
3. Mastra's task-planning workflow asks a local model to persist a validated ordered plan.
4. Rust persists the plan and idempotent step records.
5. React invokes task execution.
6. Node loads the persisted task and execution manifest, inventories/verifies coverage, claims each step, executes document/data/Vision/archive/verification workers, persists step output/checkpoints, and renews leases.
7. Final coverage is rechecked and Rust rejects completion unless every required unit is verified.
8. React consumes document/data worker output and adds source-grounded analysis to the final chat context.

The audit found two confirmed orchestration defects and one recovery concern requiring runtime validation:
- F-017 (P1, CONFIRMED): The Rust 120-second execution IPC timeout does not cancel the Node task, but clears the host bridge's active task scope. A still-running worker subsequently loses its ability to read/persist task state and the task can be stranded in a running state.
- F-018 (P2, PROVISIONAL): A task that remains in planning without a persisted plan is excluded from the Rust recoverable-task query and is not restarted by the React recovery loop. Mastra has automatic workflow recovery configured, so whether this state is actually stranded depends on Mastra's persisted-run recovery behavior and crash timing; this was not runtime-tested.
- F-019 (P1, CONFIRMED): When execution resumes with already-completed document/data steps, the runtime returns only {reused:true} instead of the persisted step output. React relies on those returned batches to assemble the final answer, so a recovered task can complete its evidence workflow but then fail because no document analysis was returned to the frontend.

## 2. Architecture and component boundaries

### 2.1 React frontend

Relevant paths:
- src/App.tsx:700–770: startup recovery of queued/planning/running/verifying tasks.
- src/App.tsx:2360–2378: durable task creation and cancellation listener.
- src/App.tsx:2380–2450: progress polling, planning, execution, extraction of document/data analyses and insertion into the final model context.

React creates the task with chat ID, user message ID, task type, request metadata, source attachment IDs, extractor identity/version and selected model. It listens for AbortSignal to persist a cancellation request. It polls the task manifest and displays task status, active step, chunk progress and evidence coverage. After execution returns completed, it extracts output.batches[].analysis from document/data workers, requires at least one non-empty analysis, and appends those analyses to the context used to generate the final answer.

This is an important end-to-end contract: task status alone is not sufficient; the frontend also requires actual analysis text in the execution response.

### 2.2 Tauri and Rust process host

src-tauri/src/agent_runtime.rs starts a separate Node child process with stdin/stdout/stderr pipes, injects a local model name and local data directory, disables telemetry environment variables, and routes JSON-lines messages. Runtime requests are correlated by ID and wait on a per-request channel. Host requests are dispatched synchronously against the Rust-owned SQLite storage under a mutex.

The Rust host:
- rejects oversized IPC frames;
- correlates runtime responses to pending requests;
- fails pending requests when stdout closes;
- validates that a child host request has an active assigned task ID;
- rejects requests whose task ID differs from the active task;
- delegates only to dispatch_agent_host_request, which uses a narrow method allowlist;
- terminates the child process in Drop.

The process boundary and allowlisted host bridge are sensible security and data-ownership decisions.

### 2.3 Node runtime and Mastra

agent-runtime/src/index.ts parses JSON-lines input, validates runtime commands with Zod, serializes command execution through a promise queue, handles host responses out of band, and keeps stdout reserved for protocol messages while sending diagnostics to stderr.

agent-runtime/src/mastra.ts configures:
- file-backed Mastra storage under the Agent Runtime data directory;
- the local Ollama gateway;
- automatic workflow recovery;
- workflow concurrency of one;
- a 15-second workflow scan interval and 2-second grace period;
- supervisor agent and task-planning/checkpoint workflows.

The task execution loop itself is a direct runtime method, not a Mastra workflow. Its durable execution state is therefore in Sonne SQLite task/step records, not solely in Mastra workflow snapshots.

## 3. Planning, schema validation and dependencies

agent-runtime/src/workflows/task-planning.ts:10–93 defines TaskPlanSchema and validatePlan.

The plan schema constrains:
- schema version;
- objective length;
- step key format and length;
- allowed worker kinds: document, vision, data, archive, verification;
- title/description lengths;
- dependencies and optional input records.

Validation rejects duplicate keys, unknown/forward dependencies and plans without a document worker. It allows at most one explicit verification worker and appends mandatory Vision, data, archive and final verification steps when omitted. The final verification step depends on the last content worker. At execution time, the runtime also checks the actual document manifest and requires Vision/data/archive workers when corresponding source inventory exists.

The planner uses the task's selected model when present, otherwise the Agent Runtime default. It checks local Ollama availability, uses a bounded model timeout, passes an AbortSignal, polls the canonical task cancellation flag, restricts active tools to the plan persistence tool and requires an actual tool result before returning planned.

Plan persistence is performed through a tool that writes the plan and idempotently upserts every step into SQLite. Step idempotency keys are deterministic SHA-256 values derived from task ID and step key.

The planner's contract is appropriately separated from execution: it may describe work and persist a plan, but it cannot claim evidence processing is complete.

## 4. Worker execution and orchestration

agent-runtime/src/runtime.ts:59–263 contains worker implementations:
- document worker reads extracted chunks in pages of eight and runs local model analysis with source chunk IDs in the prompt;
- data worker selects table/row/cell/chart chunks and fails when tables were inventoried but no corresponding chunks exist;
- Vision worker checks parser/OCR/asset warnings, reads image assets through the scoped host bridge, runs local Vision and requires the worker inventory to match the canonical image count;
- archive worker rejects warnings and incomplete/unsupported archive entries;
- verification worker calls canonical evidence verification and fails closed on inventory warnings, failed/pending/unsupported units or mismatched totals.

Document/data worker outputs contain analysis batches with document identity, ordinal range, chunk count and analysis text. Each batch is accumulated in memory and ultimately returned as a step output. Progress checkpoints persist the number of chunks processed, total chunks and batches completed.

### 4.1 Step lifecycle

executePlannedTask:
- validates the plan again before execution;
- loads the canonical task manifest;
- verifies source evidence before starting;
- requires document and final verification workers;
- checks required workers against document inventory;
- creates missing step records idempotently;
- enforces plan dependencies in order;
- claims each step with a unique lease token;
- renews the lease every 25 seconds with a 90-second lease duration;
- writes running/completed/skipped/failed/cancelled transitions through the host;
- retries only selected transient network/timeout/5xx/429 errors, up to the persisted attempt limit;
- applies bounded exponential delay between retries;
- releases leases in finally;
- performs final evidence coverage validation before marking the task completed.

The Rust storage layer independently validates step lease ownership and expiry before accepting status writes. Stale lease owners cannot update a step after another runtime reclaims it.

### 4.2 Evidence and coverage

The Rust storage layer inventories coverage units, persists evidence, verifies evidence against canonical source records and refreshes task progress counters. Task completion for document/file/indexing task types triggers another canonical coverage verification and requires all required coverage units to be verified and linked to documents attached to the task message.

Host RPC is allowlisted. The Rust dispatcher checks the assigned task ID on every call, checks document membership for chunk and image reads, and bounds asset read sizes/chunks. The Node scoped bridge injects the assigned task ID and rejects attempts to override it.

This is a strong defense-in-depth design. The tests include cross-task access rejection, allowlist rejection, task lease ownership, stale lease rejection, evidence/source reconciliation and completion rejection when required coverage is incomplete.

## 5. Confirmed finding F-017 — execution IPC timeout does not cancel the underlying task

**Severity:** P1 — High  
**Status:** CONFIRMED

### Evidence

- src-tauri/src/agent_runtime.rs:294–362: request waits with receiver.recv_timeout(timeout). On timeout it removes the pending response entry and returns an error. It does not send a cancellation command to Node and does not terminate the child process.
- src-tauri/src/agent_runtime.rs:401–424: execute_task sets active_task_id, calls the request with a 120-second timeout, then clears active_task_id after the request returns — including timeout.
- agent-runtime/src/index.ts:45–119: incoming commands are serialized through commandQueue; a running task.execute is awaited before the next command can run. There is no runtime command for cancelling a task execution.
- agent-runtime/src/runtime.ts:747–781: execution has a cancellation poll only for the persisted user cancellation flag; it does not receive a cancellation signal from the timed-out Rust request.
- src-tauri/src/agent_runtime.rs:174–208: subsequent host requests are rejected if there is no active task assignment or if the request task ID differs from the current assignment.

### Mechanism

A task can take longer than 120 seconds when processing many document chunks, images, archive entries or slow local model generations. Rust stops waiting and clears the active task scope, but the Node command remains in progress because no cancellation signal is sent. The Node runtime may continue a local model request and later issue host bridge calls. Those calls are then rejected because the task scope has been cleared (or may mismatch if another task has since been assigned). The Node command queue remains occupied until the original operation exits.

### Impact

The frontend receives a timeout even though the worker is still running. The runtime can lose its ability to persist progress, step output or terminal status. The durable task can remain in running with an expired lease until a later recovery attempt. A second task may be rejected at the Rust active-task guard or queued behind the still-running Node command.

### Reproduction conditions

An Agent Runtime execution lasts longer than the fixed 120-second Rust wait. No runtime reproduction was performed.

### Root cause

The IPC request timeout is implemented as caller-side abandonment rather than a coordinated cancellation protocol. The active host task scope is tied to the lifetime of the Rust wait, not the lifetime of the Node operation.

### Recommended direction

Use an explicit task execution cancellation/timeout protocol with acknowledgement and a stable host scope that remains valid until the Node operation actually exits. A timeout must not clear the task scope while the child can still issue host requests. Ensure process termination, task cancellation, lease release and durable terminal state are coordinated. Consider operation-specific/renewable deadlines rather than a fixed two-minute wall clock for long local document tasks.

### Acceptance criteria

- A deliberately slow worker exceeds the current 120-second boundary.
- The host and Node runtime agree whether the operation is still active, cancelled or completed.
- The worker cannot continue issuing writes under a cleared or reassigned task scope.
- The task reaches a durable terminal state or remains explicitly recoverable with a valid lease/checkpoint.
- A subsequent task can start without being blocked by an orphaned command.
- Tests cover timeout, cancellation acknowledgement, late response, child exit and host bridge cleanup.

## 6. Provisional finding F-018 — planning tasks without a saved plan may be omitted from recovery

**Severity:** P2 — Medium  
**Status:** PROVISIONAL

### Evidence

- agent-runtime/src/workflows/task-planning.ts:128–150: the planner persists the runtime run ID and changes the canonical task status to planning before the model generates and persists a plan.
- src-tauri/src/storage/tasks.rs:2377–2407: list_recoverable_agent_tasks selects queued/planning/running/verifying tasks but adds AND (status = 'queued' OR plan_json IS NOT NULL). A task with status planning and no plan is excluded.
- src/App.tsx:700–742: startup recovery invokes planning only when the task status is queued and no plan exists. If the returned task has no plan, it breaks without restarting planning.
- agent-runtime/src/mastra.ts:14–20: Mastra automatic workflow recovery is enabled, with periodic workflow scanning.

### Mechanism and uncertainty

If the process/application stops after the task status changes to planning but before the plan is saved, the canonical task has no plan. The SQLite recovery query excludes it, and the React recovery loop does not restart planning for a planning task without a plan. However, Mastra's automatic workflow recovery may independently resume the persisted planning workflow. The exact behavior for this crash window depends on Mastra's persisted run state and recovery semantics, which were not exercised.

### Impact if Mastra does not recover this state

The task remains non-terminal and invisible to the app's recoverable-task startup loop. The user cannot resume the planning phase through the normal recovery path.

### Recommended direction

Define one authoritative recovery contract for planner state. Reconcile canonical SQLite task state with Mastra workflow run state on startup. If a planning task has no persisted plan and no active/recoverable Mastra run, restart planning or mark it failed with an explicit recoverable reason. Add crash-injection tests around run creation, status transition and plan persistence.

### Acceptance criteria

- Simulate process termination at each boundary: before Mastra run creation, after run creation, after SQLite status becomes planning, during model generation and immediately before/after plan persistence.
- On restart, each task is either resumed exactly once or transitioned to an explicit terminal/retryable state.
- No task remains indefinitely in planning without an active workflow or a persisted plan.

This finding remains provisional until Mastra auto-recovery behavior is verified for the installed version and the relevant crash windows.

## 7. Confirmed finding F-019 — recovered completed worker outputs are not returned to React

**Severity:** P1 — High  
**Status:** CONFIRMED

### Evidence

- src-tauri/src/storage/tasks.rs:633–850: the execution manifest reads each step's output_json, parses it and returns it as the step's output field.
- agent-runtime/src/runtime.ts:349–380: the runtime loads manifestBefore.steps into priorSteps.
- agent-runtime/src/runtime.ts:390–396: when a prior step is already completed or skipped, it marks the dependency complete but pushes output: { reused: true } into the execution response instead of the persisted output.
- src/App.tsx:2420–2448: frontend response assembly scans returned document/data worker outputs for output.batches[].analysis; it throws if no non-empty analysis is returned.

### Mechanism

If execution is interrupted after a document or data worker has completed and persisted its output, startup recovery calls agent_runtime_execute_task again. The runtime skips already-completed steps, but does not include their persisted output in the returned outputs array. React therefore cannot reconstruct the analysis batches, even though those batches remain in SQLite. The final verification worker can complete and the task can be marked completed, after which React throws because no analysis was returned.

### Impact

A recovered task can be marked completed while its document/data analysis is unavailable to the frontend response builder. This breaks the core end-to-end contract between durable worker output and final AI answer assembly and can make a successful evidence workflow appear to have failed.

### Root cause

The recovery path treats completed steps as dependency markers only and does not restore their persisted output into the execution result contract.

### Recommended direction

When reusing a completed step, return its persisted output from the canonical execution manifest. Treat the step output as the durable source of truth; do not rerun completed model work merely to reconstruct the response. Add a recovery integration test where the document step has persisted analysis output, later steps are incomplete, and a resumed execution must return the original batches unchanged.

### Acceptance criteria

- Persist a completed document/data step output.
- Interrupt execution before final task completion.
- Resume the task.
- The resumed execution response contains the same document/data batch payloads from SQLite.
- React response assembly receives at least one valid analysis batch and does not falsely report that the agent returned no analysis.
- No completed worker is unnecessarily re-executed.

## 8. Cancellation, leases, retries and recovery

### Cancellation

User cancellation is persisted by request_agent_task_cancel. Planning polls the task manifest every second and relays cancellation into an AbortController. Execution also polls the task cancellation flag every second and aborts worker operations. Workers check AbortSignal and the execution loop checks the persisted cancellation flag before each step. This is a sound cooperative cancellation model, but F-017 demonstrates that the Rust IPC timeout path is not connected to it.

### Leases and checkpoints

The runtime claims each step with a random lease token and a 90-second lease, renews every 25 seconds and rejects writes after lease expiry. On restart, an interrupted running/waiting/verifying step is transitioned through failed to queued, unless the retry count is exhausted. Document chunk progress is persisted in checkpoints. Step output and checkpoint JSON are bounded before storage.

### Retry behavior

Only errors matching timeout/network/connection/5xx/429 patterns are retryable. Other errors fail immediately. Retry attempts and transitions are persisted. This policy is explicit, though no runtime benchmark established whether its error classification covers all local Ollama/Mastra failure modes.

### Recovery

React asks for up to 25 recoverable tasks once at startup. The database API supports a maximum page size of 100 but this call has no pagination/offset. This is a potential operational limitation if more than 25 recoverable tasks can accumulate; the audit did not establish that such a backlog is a supported or realistic product state, so it is not registered as a confirmed finding.

Recovery reuses completed step state, but F-019 shows that durable output is not restored into the response. Planning recovery also has the provisional F-018 gap.

## 9. Tools, supervisor, host bridge and citations

The supervisor is explicitly local-only and is currently configured with a synthetic coverage-manifest tool used to prove model tool calling. It is not the production document orchestrator. The probe validates the actual tool result rather than fabricating expected values.

The separate agent-runtime/src/tools/task-planning-tools.ts schema describes a different plan shape and worker vocabulary from the production TaskPlanSchema. It was not found imported by the inspected runtime path; the production workflow uses createPersistTaskPlanTool in workflows/task-planning.ts. This appears to be legacy/unused parallel planning code and should be rechecked during Stage 1/12 dependency and dead-code review; it is not registered as a functional bug in this stage.

Document analysis instructions require exact source chunk IDs in factual claims. React preserves the chunk IDs and document/ordinal provenance when adding worker analysis to final context. However, the audit did not verify a separate user-visible citation renderer or validate every generated citation against source records; that belongs to the cross-system integration and file-intelligence stages.

## 10. Tests reviewed

Test sources inspected; not executed:
- agent-runtime/test/task-execution.test.ts: worker dispatch, step claims/releases, transient retry, chunk pagination/checkpoints, required Vision worker insertion, fail-closed Vision and coverage checks.
- agent-runtime/test/task-planning.test.ts: mandatory worker insertion and missing document worker rejection.
- agent-runtime/test/host-bridge.test.ts: correlated requests, host errors, allowlist and bridge closure.
- agent-runtime/test/scoped-host-bridge.test.ts: task ID injection, override rejection and malformed ID rejection.
- agent-runtime/test/protocol.test.ts: supported/unknown commands, malformed identities, frame limits, loopback-only Ollama endpoints, model validation and Mastra storage.
- agent-runtime/test/coverage-manifest.test.ts: synthetic fixture consistency.
- Rust task tests in src-tauri/src/storage/tasks.rs: task transitions, coverage-gated completion, step idempotency, lease ownership/expiry, evidence/source reconciliation, terminal mutation rejection, task-document membership, host allowlist and task-scope isolation.

### Important test gaps

No inspected test covers:
- Rust recv_timeout while a Node worker continues running, followed by active task scope clearing;
- cancellation acknowledgement after a Rust IPC timeout;
- process crash between task status becoming planning and plan persistence, including Mastra recovery;
- resuming execution with completed document/data steps and restoring their persisted output into the returned outputs;
- React final answer assembly after task recovery;
- concurrent or queued task execution across Rust and Node boundaries;
- a full local Ollama-backed end-to-end document task with cancellation/restart.

## 11. NOT VERIFIED

- Actual Mastra 1.86.0 recovery behavior for every planner crash window.
- Runtime cancellation latency for model calls and Vision asset reads.
- Whether the 120-second IPC timeout is reached on real large-document/multi-image tasks.
- Actual process startup, packaged sidecar and production resource resolution on macOS/Apple Silicon and Windows.
- Real end-to-end evidence/citation correctness in the rendered final answer.
- Whether more than 25 recoverable tasks can accumulate in supported use.
- Whether the unused alternate task-planning tool module is referenced by any build-time generated or external entrypoint.
- All tests/builds were inspected only; none were run.

## 12. Stage 7 conclusion

The Agent Runtime has a strong foundation: canonical Rust-owned task persistence, scoped host operations, typed planning, ordered dependencies, step leases, retry limits, progress checkpoints, source-grounded worker instructions and independent evidence verification. It is not yet fully reliable across process timeouts and interrupted execution.

F-017 and F-019 affect the most important operational promises: a long-running local task must not lose its host scope merely because the caller stopped waiting, and a recovered task must return its persisted worker results to the frontend. F-018 remains provisional because Mastra auto-recovery may cover the planner state gap, but that must be proven with crash-window tests.

Next stage: Stage 8 — Memory, Context and Conversation History. Continue from this report/checkpoint and inspect conversation persistence, session restore, memory layers, retrieval, summarization, context handoff, task/chat isolation, deletion/update semantics and long-session behavior. Carry F-017/F-019 into the cross-system integration audit; revalidate F-018 against the installed Mastra recovery behavior. Do not modify source code.
