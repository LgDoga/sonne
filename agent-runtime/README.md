# Sonne Agent Runtime (local spike)

This package is the isolated Node.js/Mastra runtime proof for Sonne. It is not yet wired into the React UI or Tauri command registry.

## Purpose

Prove that Mastra can execute typed tools through the selected local Ollama model, that all model traffic stays on the fixed loopback endpoint, that cloud-backed Ollama model tags are rejected, that workflow checkpoints survive process exit, and that the runtime communicates through a strict JSON-lines protocol suitable for a Tauri sidecar.

The manifest tool is synthetic. Passing this spike does not prove real document ingestion or complete source coverage.

## Runtime and storage

- Node.js >= 24.12.0.
- Ollama must be running locally.
- Default model: `sonne-pro-ai:latest`; override with `SONNE_AGENT_MODEL`.
- Model tags ending in `:cloud` or `-cloud` are rejected.
- Mastra workflow snapshots use a separate file-backed database, `mastra-runtime.db`.
- Existing Rust-owned `sonne.db` remains authoritative for files, blobs, chats, tasks, document evidence, and coverage.
- Set `SONNE_AGENT_DATA_DIR` to Tauri's app-data subdirectory before launching. Manual runs default to `agent-runtime/.data`.

No hosted Mastra Gateway, cloud LLM provider, telemetry exporter, MCP server, or external service is configured. The runtime also forces Mastra telemetry, OpenTelemetry SDK export, and generic Do Not Track defaults off before importing Mastra modules.

## Install and validate

From the repository root:

```bash
npm install --prefix agent-runtime
npm run check --prefix agent-runtime
```

List installed Ollama models:

```bash
ollama list
```

Run the full local integration test:

```bash
npm run integration:local --prefix agent-runtime
```

The test verifies the Ollama loopback endpoint and configured local model, executes the typed `readCoverageManifest` tool, validates the actual tool result and complete fixture unit inventory, creates a suspended Mastra workflow checkpoint, forcibly terminates the runtime with SIGKILL, starts a fresh process against the same isolated SQLite file, and resumes the original workflow run.

Each run creates a unique directory below `agent-runtime/.data/`. It never touches Sonne's main storage database or production documents.

## Ollama tool-selection compatibility

Ollama's documented `/v1/chat/completions` compatibility supports tool definitions and tool calls, but does not support the OpenAI `tool_choice` request field. The runtime therefore omits `toolChoice: "required"`, restricts the active tool list to the single probe tool, and verifies that the model actually executed it. See the [official compatibility matrix](https://github.com/ollama/ollama/blob/main/docs/api/openai-compatibility.mdx#L337-L376).

## Limits and security

The IPC frame and per-command schemas are transport safety limits, not document or user file-count limits. The spike exposes no generic filesystem, shell, or arbitrary code-execution tool. Future file tools must be registered individually, validated, scoped to Rust-owned permissions, cancellable, idempotent, and coverage-accounted.

## Current phase boundary

This package does not yet replace the frontend summary orchestration, connect Mastra workflow snapshots to Rust task records, or bundle Node as a Tauri sidecar. Those are subsequent integration steps. Tauri sidecar packaging will be validated for Apple Silicon and Windows separately before any production claim.
