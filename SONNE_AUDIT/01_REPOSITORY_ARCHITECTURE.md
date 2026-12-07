# SONNE — Repository Architecture Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Audited source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Audit branch commit at inspection: `78d5d0f2724bec843b3399e4c3251d7c5b927c0e`
- Scope: architecture and module boundaries; no source changes.
- Evidence method: GitHub remote source inspection, recursive tree, entrypoint/configuration review, selected cross-module call tracing. No local build, static dependency-graph tool or runtime tests were run.

## 1. Executive assessment

Sonne is implemented as a multi-runtime desktop application rather than a conventional single-process React/Tauri app. The current architecture has four primary execution areas:

1. React + TypeScript WebView frontend.
2. Rust/Tauri native host and canonical SQLite/file storage.
3. A separately built Node.js Agent Runtime process using Mastra.
4. A local Ollama service accessed by the frontend and Agent Runtime through separate client/provider paths.

This separation is meaningful: Rust owns durable chat, attachment, document and task records; the Node runtime performs planning/workflow/worker orchestration; the frontend handles interactive chat, direct model streaming and document-processing coordination. The system has explicit IPC protocols and task-scoped host RPC rather than allowing the Node runtime to access the database directly.

The largest confirmed architectural weakness in the reviewed surface is concentration of application orchestration in `src/App.tsx`. The file is 2,972 lines and the `App` component itself owns chat restoration, agent task recovery, model loading, send orchestration, persistence coordination, attachment processing, Ollama streaming, cancellation and progress presentation. This is confirmed architecture/maintainability debt, not proof of a current user-visible functional defect.

No cyclic dependency, unreachable module or dead-code claim is made from this partial static review. A complete import graph and whole-repository dead-code analysis were not run.

## 2. Repository architecture map

### 2.1 Frontend

Entry point: `src/main.tsx` → `src/App.tsx`.

The React root is mounted under `React.StrictMode`. The frontend is divided into reusable presentation components under `src/components/` and domain/helper modules at `src/`:

- Chat and presentation: `components/ChatHeader.tsx`, `ChatInput.tsx`, `ChatMessage.tsx`, `MarkdownText.tsx`, `CodeBlock.tsx`, `GenerationIndicator.tsx`, `ModelActivity.tsx`.
- File UX: `FileAttachments.tsx`, `FilePreviewPane.tsx`, `ArchiveBrowser.tsx`, `LivePreview.tsx`.
- Model and context: `modelRouting.ts`, `ollamaClient.ts`, `ollamaLifecycle.ts`, `ollamaMetrics.ts`, `contextManager.ts`.
- File/document processing: `fileReader.ts`, `documentChunking.ts`, `documentSummaries.ts`, `documentSummaryBudget.ts`, `officeAssetMapping.ts`, `attachmentResolver.ts`, `documentBinaryIpc.ts`.
- Coordination helpers: `abortableQueue.ts`, `sharedOperation.ts`, `clipboard.ts`.

The frontend has clear helper modules, but `App.tsx` still imports and coordinates most of the domain surfaces directly. It also invokes Tauri commands directly and calls the Ollama client directly. There is no single visible frontend application-service/facade layer in the reviewed entry path.

### 2.2 Rust/Tauri host

Entrypoint: `src-tauri/src/main.rs` calls `sonne_lib::run()`; `src-tauri/src/lib.rs` builds the Tauri application.

The Tauri bootstrap:
- registers the `sonne-file` asynchronous URI scheme and delegates preview requests to storage;
- initializes opener and dialog plugins;
- initializes Rust storage under the application data directory and manages it as `Mutex<Storage>`;
- starts `AgentRuntimeService` and manages it as application state;
- registers chat, attachment, archive, document-processing, indexing, summary, agent-task and document-coverage commands.

Storage is grouped under `src-tauri/src/storage/`: schema/migrations and connection setup, records, blobs, import, attachments, archive, preview, processing, reconciliation and tasks. `Storage` owns a rusqlite connection and storage root. A worker connection can be opened separately for bounded storage work.

This is the canonical native persistence boundary. Tauri commands are the frontend-facing API, while the Agent Runtime reaches selected storage/task operations through a separate host-RPC allowlist.

### 2.3 Agent Runtime

Entry point: `agent-runtime/src/index.ts`; runtime orchestration: `agent-runtime/src/runtime.ts`.

The Node process:
- establishes privacy-related environment defaults before importing Mastra;
- redirects console output to stderr so stdout remains a JSON-lines IPC channel;
- validates incoming runtime commands with Zod;
- serializes command execution through a promise queue;
- exposes runtime health, tool-calling probe, workflow and task planning/execution commands.

The runtime is separated into:
- `config.ts`, `protocol.ts`, `privacy.ts`;
- `host-bridge.ts` for typed/scoped host requests;
- `local-gateway.ts` for local Ollama's OpenAI-compatible API;
- `mastra.ts` for Mastra, LibSQL workflow storage, gateway, agents and workflows;
- `agents/`, `workflows/`, `tools/`, `workers/`.

The supervisor agent is a registered Mastra agent. Task planning and execution also create task-specific agents/workers in runtime code. The workflow planner persists plans through host tools rather than owning the canonical task database.

### 2.4 Ollama

There are two observed local model access paths:

- Frontend chat/document work uses `src/ollamaClient.ts` and `src/modelRouting.ts`.
- Agent Runtime uses `agent-runtime/src/local-gateway.ts`, `@ai-sdk/openai-compatible` and the local endpoint `http://127.0.0.1:11434/v1`; model discovery/health uses the local tags endpoint.

Both target loopback Ollama and both include local/cloud-model validation, but they are separate clients and configuration surfaces. The exact parity of timeout, cancellation, model availability and request options is outside the scope of this architecture-only stage and must be checked in Stage 6.

## 3. Main data and control flows

### 3.1 Chat lifecycle

1. React mounts `App`.
2. The app restores chat metadata, messages and composer attachments through Tauri `invoke` commands.
3. Rust storage reads/writes chat and message records in SQLite.
4. On send, frontend routing resolves the model/mode and builds context.
5. The frontend persists the user/assistant turn through `start_turn` and streams the model response using `createChatStream`.
6. The assistant content is persisted through storage commands.

The frontend is therefore not merely a view: it coordinates business workflow, model routing, context selection and persistence.

### 3.2 File/document lifecycle

1. Frontend file helpers classify/read/process attachment data and call Tauri commands.
2. Rust import/storage code validates and stores file blobs and attachment references.
3. Rust processing commands persist extracted documents, chunks, assets, embeddings and summaries.
4. Frontend retrieval/context helpers request indexed content and build model context.
5. Vision/image analysis is coordinated through frontend Ollama calls and stored document assets.
6. Agent task workflows can access document chunks and image assets through task-scoped host RPC.

The complete pipeline behavior, format coverage and losslessness are reserved for Stage 4 and Stage 13.

### 3.3 Agent task lifecycle

1. Frontend creates a durable task through `create_agent_task`.
2. Frontend invokes `agent_runtime_start_task_planning`.
3. Rust bridge sends a JSON-lines `task.plan` command to the Node child process.
4. Node/Mastra reads task state through the host bridge, generates a plan with local Ollama and persists it back through host RPC.
5. Frontend invokes `agent_runtime_execute_task`.
6. Node runtime executes planned workers; host requests are dispatched by Rust to the canonical SQLite task/document APIs.
7. Frontend polls the task execution manifest for progress and collects worker outputs.

The design deliberately separates durable Sonne task/evidence state from Mastra workflow state. Mastra uses a separate local LibSQL database for workflow snapshots; Rust SQLite remains authoritative for task records, document evidence and coverage. This creates a cross-store consistency boundary that must be explicitly tested in the integration and reliability stages; no inconsistency is asserted here.

## 4. Architectural strengths observed

- Clear native persistence ownership: Rust/SQLite is documented and implemented as the authoritative store for chats, files, tasks and evidence.
- Agent Runtime is process-isolated from the WebView and communicates over a framed JSON-lines protocol.
- Runtime command schemas and host-method allowlists exist; task scope is assigned by Rust and checked on host requests.
- Agent Runtime uses local Ollama endpoints and rejects cloud-tagged model names in the reviewed configuration paths.
- Mastra workflow persistence is separated from canonical user/task data.
- File processing and storage responsibilities are split into dedicated modules rather than implemented entirely inside the React component.
- The Tauri command registry makes the frontend/native surface explicit and reviewable.
- There are separate root and Agent Runtime test suites and dedicated CI workflow definitions (execution status not tested in this stage).

## 5. Confirmed architecture finding

### F-001 — App.tsx is an oversized application orchestration boundary

- Severity: P2 — Medium.
- Status: CONFIRMED.
- Evidence: source structure and responsibility concentration.
- Affected file: `src/App.tsx`, 2,972 lines at audited source SHA.
- Relevant locations:
  - lines 592 onward: main `App` component and broad state ownership;
  - lines 617–699: chat restoration through storage IPC;
  - lines 700–770: interrupted agent task recovery;
  - lines 922 onward: send orchestration;
  - lines 1408–1419 and 1712: stored attachment processing coordination;
  - lines 2374–2435: agent task cancellation, progress polling, planning and execution;
  - lines 2697 onward: direct Ollama stream setup and stream processing.
- Mechanism: a single React component coordinates chat lifecycle, persistence, model routing/context, document processing, agent lifecycle, progress UI and stream consumption while also owning much of the corresponding UI state.
- Root cause: application orchestration responsibilities are concentrated in the top-level view rather than being separated behind domain/application services and narrower state owners.
- Impact: high cognitive load, harder isolation and testing, increased risk that changes to one workflow affect unrelated UI and lifecycle behavior, and difficult reasoning about cleanup/cancellation across many asynchronous operations.
- Reproduction: not a runtime bug; inspect the component and its responsibility/call surface.
- Recommended direction: later roadmap should extract cohesive application services/hooks by bounded responsibility (chat/session, generation, attachments/document workflow, agent task lifecycle) while preserving current contracts. Do not perform a broad rewrite before dependency and behavior tests exist.
- Dependencies: frontend lifecycle, IPC contract and integration coverage findings from Stages 2, 3, 4, 7 and 13.
- Acceptance criteria: top-level view becomes primarily composition/presentation; orchestration boundaries have explicit inputs/outputs; async cleanup/cancellation is locally owned; extracted services/hooks have unit/integration tests; no regression in chat, attachment, agent and streaming workflows.

## 6. Architecture risks requiring later verification (not findings yet)

1. **Dual local persistence engines:** Rust SQLite owns canonical task/document records while Mastra LibSQL stores workflow snapshots. Verify crash/restart consistency, workflow/task state reconciliation, retention and backup semantics.
2. **Two Ollama client stacks:** frontend Ollama JS client and Agent Runtime AI SDK adapter are separately configured. Compare model discovery, cloud rejection, timeout, cancellation, streaming and memory/concurrency behavior.
3. **Synchronous Tauri command surface:** the command registry is broad. Inspect each command's async/blocking behavior, lock duration and frontend error handling in Stages 2–3.
4. **Node sidecar startup dependency:** Tauri setup starts the Agent Runtime as part of application setup. Verify development and packaged startup behavior, Node sidecar resolution, failure handling and shutdown in Stages 3, 7 and 11.
5. **Large domain modules:** `src/fileReader.ts` (2,395 lines), `src-tauri/src/storage/processing.rs` (4,986 lines), `src-tauri/src/storage/tasks.rs` (4,205 lines) and `src-tauri/src/storage/mod.rs` (1,414 lines) are substantial. Their internal cohesion and module-level boundaries need dedicated domain audits; size alone is not classified as a defect.
6. **Direct frontend IPC calls:** `App.tsx` invokes numerous Tauri commands directly. Verify type-safety, payload parity, error normalization and command coverage in Stage 2.
7. **No visible CSP policy:** `src-tauri/tauri.conf.json` currently sets `app.security.csp` to `null`. This is a security review lead for Stage 10, not a final vulnerability assessment in this architecture stage.

## 7. Dependency and cycle review

- The top-level direction is identifiable: React UI → Tauri IPC → Rust host/storage; React and Agent Runtime independently call local Ollama; Agent Runtime → Rust host RPC for canonical task/document data.
- No cyclic dependency is confirmed from the inspected files.
- No dead-code or orphan-module conclusion is made.
- A complete graph of all TypeScript/Rust imports, all command call sites and all module exports was not generated. This remains NOT VERIFIED.
- GitHub code search was unavailable for this repository/default-branch index; targeted source retrieval was used instead.

## 8. Verification limitations

Not performed:
- local `git status`, local build, tests, clippy, rustfmt, typecheck or runtime launch;
- automated import/cycle/dead-code analysis;
- full call-site inventory for every Tauri command;
- runtime process crash/restart testing;
- cross-database consistency tests;
- performance measurements.

These are not inferred as passing. They are explicitly deferred to the relevant audit stages or require local execution.

## 9. Stage 1 conclusion

The project has a recognizable multi-process architecture with meaningful boundaries between React, Rust storage and Node/Mastra orchestration. The core design is not a single undifferentiated codebase, but the frontend top-level component remains an oversized orchestration hub. Several cross-system seams—dual persistence, duplicate Ollama client stacks, sidecar lifecycle and direct IPC orchestration—deserve focused verification.

Stage 1 is complete at source-inspection level, not runtime-verification level. The next stage is **Stage 2 — Frontend Audit**, beginning with state ownership, effects, async lifecycle, direct IPC, generation streaming and attachment/document orchestration.

