# Sonne Current Architecture Snapshot

Status: compact navigation map for the current branch. It is based on repository inspection at `f284e77dfaf67b8ea9d8f94f44d27c204089b502`, not a substitute for a full architecture audit or runtime verification.

## System shape

```text
React and TypeScript WebView
  ├─ UI, chat, routing, document flows, frontend Ollama client
  ├─ Tauri IPC
  └─ local browser-side workers/resources where configured
          │
          ▼
Rust and Tauri backend
  ├─ IPC command boundary and local Ollama scheduler
  ├─ SQLite, blobs, attachments, processing, archives, search metadata
  └─ Agent Runtime bridge and sidecar lifecycle
          │
          ▼
Node Agent Runtime and Mastra sidecar
  ├─ planning and task workflow
  ├─ document, data, Vision, and archive workers
  └─ Host Bridge back to Rust-owned task/storage operations
          │
          ▼
Local Ollama
  └─ chat, Agent Runtime, Vision, embeddings, and background inference
```

## Ownership boundaries

| Layer | Primary responsibility | Important constraint |
|---|---|---|
| `src/` | React UI, model routing, prompt/context assembly, file/document flows, frontend Ollama requests | The WebView is not the permission authority. |
| `src-tauri/src/` | Native commands, scheduler, SQLite storage, blobs, import, archives, processing, task records | Rust must enforce permission, ownership, and data-integrity boundaries. |
| `agent-runtime/src/` | Node/Mastra orchestration, workers, local gateway, Host Bridge | Do not let sidecar lifetime diverge from canonical task state. |
| `tests/`, `agent-runtime/test/`, Rust tests | Layer and regression tests | Cross-layer coverage is still incomplete according to the audit. |
| `.github/workflows/` | Automation definitions | Workflow YAML is not evidence that a check ran for the current branch. |

## Persistence and recovery

Sonne uses Rust-owned SQLite and content-addressed local blobs for application data. The Agent Runtime also has its own Mastra/libSQL state. This means recovery work crosses two state systems plus React UI state; ownership and restart behavior must be explicit.

Relevant native areas include storage schemas, tasks, attachments, blobs, import, archive, processing, reconciliation, and the Agent Runtime bridge. Do not infer durability from a UI update alone: durable persistence and recovery must be verified at the native boundary.

## Local inference boundary

The intended inference model is local-first through Ollama. The current branch includes a Rust `ollama_scheduler` with lease acquire, renew, release, and cancel commands. Frontend and Agent Runtime calls use it, but `AUDIT.md` records why the heartbeat contract is still incomplete. No caller may silently bypass the scheduler once F-016 is complete.

Inference changes must account for priority, cancellation, streaming, model lifecycle, timeouts, exactly-once release, and recovery after lease loss. A lost or uncertain lease must stop the associated request before another owner can infer concurrently.

## File intelligence boundary

The product contains format routing, Office/PDF/OCR resources, extraction, chunking, asset handling, embedding/search, document summaries, and archive paths. The roadmap requires explicit status for every source and asset. The audit identifies gaps around format support, provenance, cache identity, resource bounds, and archive lifecycle; implementation presence is not full-pipeline verification.

## Architectural constraints

- Local data and inference remain local unless the user explicitly authorizes external transmission.
- React presentation, native permission/storage enforcement, and Agent orchestration must remain separable.
- Cross-process operations must have explicit cancellation, timeout, retry, ownership, and cleanup semantics.
- Platform support is evidence-based: macOS success does not establish Windows support.
- Current historical documents in `docs/` are useful context but may be stale; use this snapshot with `AUDIT.md` and current source inspection rather than assuming any older document is current.
