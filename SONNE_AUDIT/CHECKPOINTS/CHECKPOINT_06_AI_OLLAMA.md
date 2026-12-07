# CHECKPOINT 06 — AI and Ollama Integration Audit

- Date: 2026-12-07
- Stage: 06 — AI and Ollama Integration
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Report: `SONNE_AUDIT/06_AI_OLLAMA_AUDIT.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Files and components inspected

- `src/ollamaClient.ts`: official Ollama browser SDK integration, FIFO lease, interactive/background priority, abortable fetch, model unload tracking, chat streaming, Vision and embedding requests/timeouts.
- `src/modelRouting.ts`: exact model identities, profile/backend routing, thinking policy, missing-model behavior and chat request assembly.
- `src/contextManager.ts`: context window selection, estimated token budgets, output reserve, safety margin, document context truncation and history selection.
- `src/ollamaLifecycle.ts`, `src/ollamaMetrics.ts`: unload queue and prompt token metrics.
- `src/App.tsx`: Ollama model discovery, chat turn reservation, context assembly, query embeddings, interactive Vision, stream processing, watchdog, cancellation and persistence.
- `src/fileReader.ts`: background embedding worker, lease renewal, retry and finalization.
- `src/documentSummaries.ts`: streamed summary generation through the shared frontend client.
- `src-tauri/src/agent_runtime.rs`: Node child process, JSON-lines IPC, process lifecycle and request routing.
- `agent-runtime/src/index.ts`, `config.ts`, `local-gateway.ts`, `mastra.ts`, `runtime.ts`, `agents/supervisor.ts`, `workflows/task-planning.ts`, `workers/vision.ts`: Agent Runtime model gateway and inference paths.
- `Modelfile.pro-ai`, `Modelfile.gemma`, `Model_Parameters_Specification.md`.
- Tests: `tests/modelRouting.test.mjs`, `tests/contextManager.test.ts`, `tests/ollamaLifecycle.test.ts`, `tests/ollamaMetrics.test.ts`, `agent-runtime/test/vision-worker.test.ts`, `agent-runtime/test/task-execution.test.ts`.

## Main conclusions

- The primary frontend Ollama path is centralized through `src/ollamaClient.ts`: chat, interactive query embeddings, interactive Vision, document summaries and background embeddings use it.
- The frontend client uses a FIFO lease, interactive priority reservations, background yielding, abortable fetch and explicit non-streaming operation timeouts. Chat uses a 120-second idle watchdog.
- Model routing has three exact backends across two profiles: Pro AI Thinking, Pro AI Instruct and Gemma. Missing selected backends return an explicit error rather than silently falling back.
- Context budgets use 12,288 for Pro AI, 8,192 for Gemma and request-level 12,288 for Pro Instruct; unknown models use 4,096. Output reserve and safety margin are deducted. Token counts are explicitly local estimates; Ollama prompt evaluation metrics are recorded separately.
- Document context is bounded and truncation is surfaced. Full-document analysis fails closed when required summaries/evidence cannot fit or are incomplete. Conversation history is selected newest-first by whole turns.
- Agent Runtime is a separate Node child process and uses a separate Mastra/OpenAI-compatible local Ollama gateway. Agent Vision additionally calls `/api/chat` directly. These paths bypass the frontend process-local FIFO scheduler and model lifecycle tracker.
- F-015 was traced through the frontend worker: an empty embedding batch ends the loop; finalization then fails the vector coverage check; the catch path marks the job failed. Retrying repeats the same mismatch if canonical embedding exists but sqlite-vec row is still missing.

## Findings registered / revalidated

- F-016 — Agent Runtime Ollama calls bypass the frontend's process-local inference scheduler and model lifecycle tracking (P2, CONFIRMED).
- F-015 — Missing sqlite-vec rows cannot be rebuilt when canonical embeddings already exist (P2, CONFIRMED; revalidated from frontend worker to backend finalization).

Detailed evidence, affected paths/lines, root cause, impact, trigger, recommendation and acceptance criteria are in `SONNE_AUDIT/06_AI_OLLAMA_AUDIT.md` and the findings register.

## Tests and commands

- GitHub source inspection only.
- Test sources were inspected; no tests were executed.
- No Ollama HTTP requests were made.
- No models were loaded, unloaded or benchmarked.
- No build, benchmark, migration or local database operation was run.
- No source, dependency, configuration or user-data files were modified.

## Unverified questions

- Actual Ollama version/API behavior on target hardware.
- Installed model tags and exact runtime Modelfile parity on a clean machine.
- Actual concurrent model residency and resource impact across frontend and Agent Runtime.
- Real streaming interruption/cancellation and timeout behavior.
- Token estimator calibration against Ollama's tokenizer for Ukrainian, code, tables, images and mixed contexts.
- Actual Map/Reduce summary performance and multi-document prompt behavior.
- Whether Agent Runtime is intended to inherit the active chat model or deliberately use a dedicated model.
- Whether the local model gateway's OpenAI-compatible path has all needed feature parity for the chosen Ollama version.
- Global scheduling behavior when multiple independent clients/processes use the same Ollama server.

## Next stage

Stage 7 — Agent Runtime and Orchestration.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/06_AI_OLLAMA_AUDIT.md`. Audit the Agent Runtime as a complete system at source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`: task creation, planning schema/validation, workflow graph and dependencies, supervisor, worker execution, retries, task/step statuses, leases and heartbeat, checkpoint/recovery, cancellation propagation, Rust↔Node JSONL IPC, scoped host bridge, tools, evidence/coverage, citations and final answer assembly. Trace end-to-end whether task outputs are persisted and then actually consumed by the frontend response; verify that task/step completion cannot be reported without required evidence and that failure/cancellation states are durable. Carry F-016 forward: determine concrete overlap opportunities between agent inference and frontend Ollama work, including direct Vision. Inspect all relevant Rust/TypeScript tests but do not assume they pass. Add only evidence-backed findings with the next unique IDs, update `SONNE_AUDIT/FINDINGS_REGISTER.md`, create `SONNE_AUDIT/07_AGENT_RUNTIME_AUDIT.md` and `SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_07_AGENT_RUNTIME.md`. All writes must remain exclusively under `SONNE_AUDIT/` on `audit/sonne-full-project-audit`. Do not modify source, dependencies, configs or user data; do not run migrations or destructive commands.
