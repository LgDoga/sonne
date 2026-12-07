# CHECKPOINT 01 — Repository Architecture

- Date: 2026-12-07
- Stage: 01 — Repository Architecture
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD audited: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Audit report: `SONNE_AUDIT/01_REPOSITORY_ARCHITECTURE.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Scope inspected

- Frontend entry and orchestration: `src/main.tsx`, `src/App.tsx`, `src/modelRouting.ts`, `src/ollamaClient.ts`, `src/contextManager.ts`, `src/documentChunking.ts`, `src/fileReader.ts`.
- Rust/Tauri bootstrap and command registry: `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/agent_runtime.rs`.
- Storage boundaries: `src-tauri/src/storage/mod.rs`, `commands.rs`, `import.rs`, `processing.rs`, `tasks.rs`, `records.rs`, `schema.rs`.
- Agent Runtime: `agent-runtime/src/index.ts`, `config.ts`, `protocol.ts`, `host-bridge.ts`, `local-gateway.ts`, `runtime.ts`, `mastra.ts`, `agents/supervisor.ts`, `workflows/task-planning.ts`.
- Configuration: root `package.json`, `src-tauri/Cargo.toml`, `tauri.conf.json`, capabilities manifest and Agent Runtime package/config.
- Cross-flow excerpts: chat restore, task recovery, send/stream lifecycle, task planning/execution, host RPC dispatch, worker DB connection.

## Main architecture conclusions

- Sonne has four principal execution areas: React/WebView, Rust/Tauri host and canonical SQLite/file store, Node/Mastra Agent Runtime, local Ollama.
- Rust owns canonical chat, attachment, document, task and evidence records.
- Mastra LibSQL is a separate local workflow snapshot store; Rust SQLite remains authoritative for Sonne task/evidence records.
- Frontend chat uses its Ollama client path; Agent Runtime uses a separate OpenAI-compatible local Ollama adapter.
- Agent Runtime is a child process connected to Rust by JSON-lines IPC; host requests are allowlisted and task-scoped.
- Frontend top-level `App.tsx` is an oversized orchestration boundary with chat/session restore, agent recovery, model loading, send orchestration, file processing coordination, agent task lifecycle and streaming.

## Finding

- **F-001 — App.tsx is an oversized application orchestration boundary**
- Severity: P2
- Status: CONFIRMED (source-structure finding; no runtime defect asserted)
- Detailed evidence, root cause, impact and acceptance criteria: `SONNE_AUDIT/01_REPOSITORY_ARCHITECTURE.md` section 5.
- Register updated: `SONNE_AUDIT/FINDINGS_REGISTER.md`.

## Unverified questions

- No local Git status or local uncommitted files can be observed from this remote-only audit.
- No local tests, builds, clippy, rustfmt, runtime launch or benchmarks were run.
- Full automated import/cycle/dead-code analysis was not run.
- Mastra/Rust dual-store crash consistency needs integration/recovery tests.
- Frontend and Agent Runtime Ollama client behavior parity needs Stage 6.
- Sidecar lifecycle and packaging need Stages 3 and 11.
- CSP/capability security implications need Stage 10.
- No claim is made that the architecture is runtime-verified.

## Tests and commands

- GitHub source file retrieval and line-range inspection only.
- No shell commands or project tests executed.
- No source/config/dependency/user-data changes made.

## Next stage

Stage 2 — Frontend Audit.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/01_REPOSITORY_ARCHITECTURE.md`. Audit the frontend in depth: component and hook boundaries, state ownership, effects, async cleanup, chat/session restore, direct Tauri IPC calls, error handling, streaming, cancellation, attachment/document orchestration, long chat behavior and loading/error/empty states. Trace each relevant frontend call into Rust/Agent Runtime where necessary. Revalidate historical frontend findings against source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`. Assign new F-IDs only for supported findings, update `FINDINGS_REGISTER.md`, write `02_FRONTEND_AUDIT.md`, and create `CHECKPOINT_02_FRONTEND.md`. Continue writing only documentation under `SONNE_AUDIT/` on `audit/sonne-full-project-audit`; do not modify application source, dependencies, configuration or user data.