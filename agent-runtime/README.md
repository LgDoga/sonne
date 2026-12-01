# Sonne Agent Runtime (local spike)

This is an isolated proof-of-integration package. It is deliberately not yet wired into the React UI or Tauri command registry.

## Purpose

Prove four prerequisites before the runtime becomes a production dependency:

1. Mastra supervisor can execute a typed tool through the selected local Ollama model.
2. All model traffic is routed to the fixed loopback endpoint `127.0.0.1:11434`.
3. A Mastra workflow checkpoint survives process exit and can be resumed by the same run ID.
4. The runtime communicates through a strict JSON-lines protocol suitable for a future Tauri sidecar.

The manifest tool is synthetic. Passing this spike does **not** prove real document ingestion or complete source coverage.

## Runtime and storage

- Node.js >= 24.12.0.
- Ollama must be running locally.
- Default model: `sonne-pro-ai:latest`; override with `SONNE_AGENT_MODEL`.
- Mastra workflow snapshots use a separate file-backed database, `mastra-runtime.db`.
- The existing Rust-owned `sonne.db` remains the canonical store for files, blobs, chats, and (in the next integration phase) durable Sonne task/evidence records.
- Set `SONNE_AGENT_DATA_DIR` to Tauri's app-data subdirectory before launching the process. During a manual local run, it defaults to `agent-runtime/.data`.

No hosted Mastra Gateway, cloud LLM provider, telemetry exporter, MCP server, or external service is configured.

## Install and validate

From the repository root:

```bash
npm install --prefix agent-runtime
npm run check --prefix agent-runtime
```

List local Ollama models and verify that the configured model exists:

```bash
ollama list
```

Start the runtime:

```bash
SONNE_AGENT_DATA_DIR="$PWD/agent-runtime/.data" npm run dev --prefix agent-runtime
```

The process reads one JSON command per line and writes one JSON response per line. Diagnostics go to stderr.

### 1. Health

```json
{"id":"health-1","method":"health"}
```

### 2. Real local tool-calling probe

```json
{"id":"tool-1","method":"probe.toolCalling"}
```

Expected: `ok: true`, `modelToolCalling: "passed"`, and counts from the synthetic tool result. The probe intentionally fails if the model returns text without actually executing the tool.

### 3. Start a persistent workflow and stop the process

```json
{"id":"workflow-start-1","method":"workflow.start","params":{"taskId":"restart-proof-001"}}
```

Expected: status `suspended`. Now terminate the runtime process (Ctrl+C). Do not delete `mastra-runtime.db`.

### 4. Restart and resume

Start the runtime again with the same `SONNE_AGENT_DATA_DIR` and send:

```json
{"id":"workflow-resume-1","method":"workflow.resume","params":{"taskId":"restart-proof-001","resumeToken":"approved-after-restart"}}
```

Expected: status `success` and the original checkpoint marker `prepared-before-process-exit`.

Optionally inspect the state before resuming:

```json
{"id":"workflow-status-1","method":"workflow.status","params":{"taskId":"restart-proof-001"}}
```

## Limits and security

The 1 MiB IPC frame and per-command schema are transport safety limits, not document or user file-count limits. The spike exposes no generic filesystem, shell, or arbitrary code-execution tool. Future file tools must be registered individually, validated, scoped to Rust-owned permissions, cancellable, idempotent, and coverage-accounted.

## Current phase boundary

This package does not yet replace `src/App.tsx` summary orchestration, does not modify the existing storage schema, and does not yet bundle Node as a Tauri sidecar. Those changes depend on proving local tool calling and restart/resume first. Tauri sidecar packaging will be validated for Apple Silicon and Windows separately before any production claim.


## One-command local integration test

Run the end-to-end local smoke test from the repository root:

\`\`\`bash
npm run integration:local --prefix agent-runtime
\`\`\`

The script checks that the Ollama loopback endpoint is available and the selected model is installed; verifies that the model executes the typed readCoverageManifest tool; creates a suspended Mastra workflow checkpoint; forcibly terminates the runtime with SIGKILL; starts a fresh process against the same isolated SQLite file; and resumes the original workflow run.

Each run creates a unique directory below agent-runtime/.data/. It never touches Sonne's main storage database or production documents. The fixture is synthetic: passing this smoke test proves local tool calling and checkpoint persistence, not yet the production document-analysis pipeline.

The default model is sonne-pro-ai:latest. Override it by setting SONNE_AGENT_MODEL before running the command.
