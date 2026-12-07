# SONNE — AI & Ollama Integration Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Evidence method: static inspection of frontend Ollama client, routing/context code, Tauri embedding commands, Agent Runtime gateway/workers, configuration and tests.
- Execution: no Ollama requests, local model loads/unloads, benchmarks or tests were run.

## 1. Executive assessment

Sonne has a well-defined local Ollama integration for its primary React application. The normal chat stream, interactive query embeddings, document-summary generation, interactive Vision descriptions and background document embeddings use `src/ollamaClient.ts`. That module implements a FIFO operation lease, interactive priority reservations, background yielding, abort propagation, request timeouts for non-streaming Vision/embedding calls, and model unload tracking. Chat streaming is protected by an application-level idle watchdog. Model routing is explicit and exact-name based; unavailable backends produce an error instead of silently substituting another model.

Context management is also explicit: model context windows are taken from request options or a model table, output reserve and safety margin are deducted, document context is bounded, and older history turns are removed before the current user request is truncated. Token counts are explicitly treated as estimates, with Ollama's final `prompt_eval_count` used for observed prompt metrics.

The principal confirmed integration weakness is that the Agent Runtime runs as a separate Node process and sends its model requests through a separate Mastra/OpenAI-compatible gateway. Its document/data workers and planning/supervisor agents therefore bypass the frontend module's in-memory FIFO lease and model-unload state. The Vision worker bypasses the gateway as well and calls `/api/chat` directly. Consequently, the scheduler's “one local model at a time” invariant is only enforced for calls made through the React process. Agent Runtime work can overlap with a normal chat, query embedding, Vision call or document indexing operation.

This is recorded as **F-016 (P2, CONFIRMED)**. The resource-pressure consequence is plausible and relevant to the application's single-device/local-model design, but actual simultaneous model residency, memory pressure, latency or OOM behavior was not measured.

Stage 5 finding F-015 was re-traced through the frontend embedding worker. The failure path is consistent with the earlier diagnosis: an empty backend batch ends the loop, finalization then fails the vector completeness check, and the worker marks the embedding job failed. A retry can reclaim the job but repeats the same empty-batch/finalization sequence while the canonical embedding remains present and the sqlite-vec row remains missing. F-015 remains confirmed; no new ID is created for the same root cause.

## 2. Model inventory and routing

### 2.1 Declared backends

`src/modelRouting.ts:1–80` defines three exact execution backends across two user-facing profiles:

| Backend | Ollama model | Thinking | Context / output configuration |
|---|---|---|---|
| Pro AI Thinking | `sonne-pro-ai:latest` | Always on | Modelfile: 12,288 context / 8,192 output |
| Pro AI Instruct | `qwen3:30b-a3b-instruct-2507-q4_K_M` | Always off | Request options: 12,288 context / 8,192 output; temperature 0.65, top_p 0.9, repeat penalty 1.08 |
| Gemma | `sonne-gemma:latest` | User toggle, Code mode only | Modelfile: 8,192 context / 4,096 output |

The Modelfiles and `Model_Parameters_Specification.md` agree with the Pro AI and Gemma context settings. Instruct explicitly sends its context/output values per request because it does not use a Sonne Modelfile.

### 2.2 Selection and missing-model behavior

- Model lookup is exact, not fuzzy (`modelRouting.ts:90–94`).
- The selector presents one entry per profile when any backend in that profile is installed (`modelRouting.ts:98–118`).
- Pro AI backend selection is complexity-aware unless the Thinking toggle explicitly forces Thinking (`modelRouting.ts:690–735`).
- Manual profile selection has priority over automatic profile detection.
- The final route checks whether the exact chosen backend is installed and returns a clear error when it is not (`modelRouting.ts:779–800`).
- Request assembly puts the selected model, stream flag, resolved `think` value and applicable options into one typed body (`modelRouting.ts:843–878`).

The tests intentionally assert no silent fallback when a selected backend is unavailable (`tests/modelRouting.test.mjs:100–117`, `298–321`, `516+`). This is an explicit product policy, not registered as a bug. The selector's “profile available if either backend exists” behavior can still leave a visible profile whose particular complexity-selected backend is absent; the route surfaces an explicit error. Whether the UI should communicate per-backend availability more clearly is a product/UX question and is not a confirmed defect in this stage.

### 2.3 Agent Runtime model selection

Agent Runtime uses a separate setting, `SONNE_AGENT_MODEL`, defaulting to `sonne-pro-ai:latest` (`agent-runtime/src/config.ts:3–19`). Rust injects that environment variable when it starts the child process (`src-tauri/src/agent_runtime.rs:20–60`). The setting is validated for empty/invalid values and cloud suffixes, and the runtime checks model presence through local `/api/tags` before planning.

This model setting is independent of the currently selected chat profile/backend. That is a separate agent-model policy rather than an automatic inheritance of the active chat model. The user-visible contract for whether agent tasks should follow the selected chat model is NOT VERIFIED in this stage.

## 3. Primary Ollama client and resource scheduling

### 3.1 Centralized frontend client

`src/ollamaClient.ts:1–432` imports the official `ollama/browser` client. The following primary application paths use it:
- Chat streaming: `createChatStream` (`App.tsx:2684–2697`).
- Interactive retrieval/query embeddings: `createEmbeddings` (`App.tsx:1460, 1690`).
- Interactive image descriptions: `createVisionDescription` (`App.tsx:2153`).
- Summary Map/Reduce generation: `documentSummaries.ts:3, 203–210`.
- Background document embeddings: `createBackgroundEmbeddings` (`fileReader.ts:2062`).

### 3.2 FIFO lease and interactive priority

The module maintains a promise-tail FIFO lease and tracks:
- queued interactive operations;
- active interactive operations;
- interactive session reservations;
- whether a background embedding request is pending or active.

The entire user turn reserves an interactive session in `App.tsx` before model work starts and releases it in `finally`. Background indexing checks the reservation and yields instead of queuing more work. A single small embedding batch is sent per background lease, after which the worker pauses before attempting the next batch (`ollamaClient.ts:47–130, 382–431`; `fileReader.ts:2050–2075`).

This is a sensible in-process scheduling policy for a device where model weights and KV caches compete for unified memory. It is not a process-wide or Ollama-server-wide lock.

### 3.3 Model unload tracking

The frontend module tracks only the last model requested through that module. Before switching, it tries to unload the previous/configured models through `POST /api/generate` with `keep_alive: 0` and a 10-second timeout (`ollamaClient.ts:169–190, 216–230`). Unload failures are logged and generation proceeds; therefore unload is best-effort, not a guarantee that the previous model has been evicted.

The tracking variable is in-memory and process-local. It cannot observe or coordinate models loaded by the Agent Runtime process or other Ollama clients. F-016 captures this boundary.

## 4. Request lifecycle, streaming and cancellation

### 4.1 Chat generation

`App.tsx:2680–2890`:
1. Builds a typed chat request using the chosen backend and bounded output token reserve.
2. Starts a 120-second idle watchdog before awaiting stream setup.
3. Creates the stream through `createChatStream`, passing the generation AbortSignal.
4. Iterates the SDK's abortable async iterator.
5. Resets the watchdog when chunks arrive.
6. Ignores the private thinking channel and appends only normal message content.
7. Flushes buffered content to UI and persists the final assistant message.
8. Disposes the watchdog, releases the interactive session and disposes the request in `finally`.

The custom fetch wrapper links the app AbortSignal and SDK signal to the underlying fetch controller and registers cleanup callbacks (`ollamaClient.ts:132–167`). `createChatStream` releases its FIFO lease on abort/dispose and on setup errors (`ollamaClient.ts:193–248`).

This gives the stream both an initial-response timeout and an idle timeout, rather than imposing a fixed total duration on a long but active generation. The code handles cancellation and cleanup explicitly.

NOT VERIFIED:
- SDK behavior when the server sends malformed/truncated NDJSON mid-stream.
- Whether every SDK iterator error preserves partial output and final metrics as intended.
- Runtime cancellation latency during a stalled socket read.
- Whether the 120-second idle threshold is appropriate for the slowest supported local model/prompt.
- Actual Ollama stream behavior for all supported model versions.

### 4.2 Summary generation

`documentSummaries.ts` also uses `createChatStream` and `createOperationTimeout`; it is not an independent raw Ollama client. Its request therefore shares the frontend FIFO lease and abortable fetch path. Static source inspection confirms the shared client; runtime completion/truncation behavior was not exercised here.

### 4.3 Vision and embeddings

Frontend single-image Vision uses a 120-second operation timeout, interactive lease, abortable fetch and a fixed Gemma model request. Interactive embeddings use a 60-second timeout and the same lease. Background embeddings use a 60-second timeout and return `null` when interactive work is queued/active; their worker waits 500 ms and retries without submitting another queued request.

The frontend client returns raw embedding arrays; the caller validates batch count, 768 dimensions and finite values before persistence (`fileReader.ts:2050–2085`). Backend save/finalize behavior is detailed in Stage 5 and F-015.

## 5. Context assembly and token budgeting

### 5.1 Context-window source of truth

`src/contextManager.ts:25–48, 330–370`:
- Gemma context window: 8,192, from its Modelfile.
- Pro AI Thinking context window: 12,288, from its Modelfile.
- Pro AI Instruct context window: request-level `options.num_ctx = 12,288`.
- Unknown models use a conservative 4,096 fallback.
- Output reserve is 25% of context for non-thinking and 35% for thinking, with a 512-token minimum.
- A 5% safety margin is deducted.

The budget therefore uses the actual model's declared context configuration rather than one global limit.

### 5.2 Token estimation and document context

The context manager explicitly documents that token counts are local estimates, not Ollama tokenizer counts (`contextManager.ts:1–11, 56–80`). It uses a weighted character heuristic rather than the model tokenizer. Document context is assembled under a bounded budget with priorities, truncation notices and a fixed-content overflow state. Full-document analysis is fail-closed when summaries are missing, omitted or truncated (`App.tsx:2458–2675`).

Vision image inputs reserve an additional estimated 512 tokens per image in the app's context budget (`App.tsx:2458–2465`). This is a fixed heuristic; the actual image token/context cost is model-dependent and not measured. The final Ollama response exposes prompt evaluation counts, and Sonne records `prompt_eval_count`, cached prompt tokens and output `eval_count` for diagnostics (`App.tsx:135–143, 397–443`; `ollamaMetrics.ts`).

### 5.3 Conversation history

History selection retains the newest complete turns first and removes older turns when necessary. If the newest turn alone is too large, the user's question is preserved where possible and the latest assistant response may be truncated with an explicit notice (`contextManager.ts:400–546`). The stored/displayed conversation is not modified by the selection function; the request gets a copied, bounded history.

### 5.4 Context risks / unverified behavior

- The heuristic is not a tokenizer and can under/overestimate particular languages, code, JSON, tables, image inputs and model-specific templates. This is an acknowledged design limitation, not a proven budget overflow.
- Actual `prompt_eval_count` can be compared with estimates in diagnostic logs, but no representative benchmark corpus was run in this stage.
- No stress test established behavior when the system prompt plus current prompt alone exceeds the budget; source code throws an explicit error rather than silently truncating fixed content.
- No test of all model-specific thinking/template token overhead was run.

## 6. Agent Runtime Ollama path

### 6.1 Separate process and gateway

Rust starts Agent Runtime as a separate Node child process with piped JSON-lines IPC (`src-tauri/src/agent_runtime.rs:20–100`). The Node process dynamically imports the runtime and creates the Mastra instance (`agent-runtime/src/index.ts:1–60`). Mastra registers a local Ollama gateway backed by `@ai-sdk/openai-compatible` at `http://127.0.0.1:11434/v1` (`agent-runtime/src/config.ts:1–19`; `local-gateway.ts:1–60`; `mastra.ts:1–32`).

The gateway is used by:
- the supervisor agent (`agents/supervisor.ts:1–22`);
- task planning (`workflows/task-planning.ts:6–7, 156–196`);
- document/data analysis workers (`runtime.ts:13, 59–80, 122–127));
- tool-calling probe (`runtime.ts:682–706)).

These are valid local Ollama calls, but they do not pass through the frontend process's `ollamaOperationTail`, interactive reservation counters or `lastOllamaModel` tracker.

### 6.2 Agent Vision direct endpoint

The Agent Runtime Vision worker uses raw `fetch` to `http://127.0.0.1:11434/api/chat` (`workers/vision.ts:27–28, 90–125)). It has its own 120-second AbortController timeout, sends one image with a local Gemma default, uses `keep_alive: "5m"`, validates the returned description and persists evidence through the host bridge.

This direct call bypasses both the frontend Ollama SDK wrapper and the Agent Runtime's OpenAI-compatible gateway. It does not participate in the frontend FIFO lease or model unload tracking. The worker loops through the assets sequentially, but that only serializes its own image loop; it does not serialize with the main chat process or the other Agent Runtime model requests.

### 6.3 Confirmed finding F-016

See the central findings register. The mismatch is confirmed by the process boundary and call graph. The potential consequence is concurrent loading/use of models by separate clients, undermining the explicit one-model-at-a-time scheduling objective. Runtime memory impact is not claimed as measured.

## 7. F-015 cross-stage revalidation — embedding repair

The complete path was re-traced:

1. `processing.rs:2687–2728` reopens a completed job if a chunk is missing either its canonical embedding or its sqlite-vec row.
2. `processing.rs:2908–2955` selects only chunks with no canonical `embeddings` row for the model.
3. `fileReader.ts:2050–2075` calls that selector and breaks the worker loop when the returned batch is empty.
4. The frontend then calls `finalize_document_embedding_index`.
5. Backend finalization checks chunk, canonical embedding and vector row counts (`processing.rs:3079–3155`); a missing vector row makes the finalization fail.
6. The catch path calls `mark_document_embedding_failed` (`fileReader.ts:2095–2110`).
7. A later retry can claim the failed job, but the same selector still excludes the chunk because the canonical embedding is present.

This confirms the failure is not merely theoretical at the backend API boundary: the current frontend worker consumes an empty batch as end-of-work and then reaches finalization, which cannot satisfy the missing-vector invariant. No live database was altered to reproduce it. F-015 remains the single finding for this root cause.

## 8. Tests and evidence reviewed

Tests inspected, not executed:
- `tests/modelRouting.test.mjs`: exact model identities, backend routing, no silent fallback, profile selection, thinking behavior and task-intent cases.
- `tests/contextManager.test.ts`: fallback/model context budgets, bounded document context, history selection, Vision context and summary output truncation.
- `tests/ollamaLifecycle.test.ts`: model unload queue deduplication and exclusion of the requested model.
- `tests/ollamaMetrics.test.ts`: prompt token cache/uncached metrics.
- `agent-runtime/test/vision-worker.test.ts`: chunked image reads, SHA-256 validation, evidence persistence, bad hash rejection and empty inventory.
- `agent-runtime/test/task-execution.test.ts`: worker retries, task plan completeness and Vision coverage gates.

Coverage gaps observed for later Stage 11:
- No dedicated test file for `src/ollamaClient.ts` FIFO lease, cancellation races, abortable fetch cleanup, timeout and model unload behavior was found in the package test script.
- No test proves the Agent Runtime and frontend share a process-wide scheduler; source shows they do not.
- Vision worker tests mock the fetch boundary and do not exercise concurrent frontend/Agent Runtime model requests.
- No live Ollama integration, model residency, context estimate calibration, or resource-pressure test was run.

## 9. NOT VERIFIED / limitations

- Actual Ollama version and API behavior on the target installation.
- Whether the configured model tags are installed and match the Modelfiles on a clean machine.
- Whether both frontends can load separate models concurrently and the resulting RAM/CPU/GPU impact.
- Real-world stream interruption, cancellation latency and timeout behavior.
- Actual tokenization/context consumption for Ukrainian, code, tables and image-heavy requests.
- Performance of Map/Reduce summaries and multi-document context assembly.
- Agent Runtime's effective model identity under all environment/build configurations.
- Whether Agent Runtime should inherit the active user-selected chat backend or intentionally keep a dedicated model.
- No tests, builds, Ollama calls, benchmarks, model unloads or local database operations were run.

## 10. Stage 6 conclusion

The primary frontend Ollama path is reasonably centralized and includes useful local-resource controls, cancellation and bounded context assembly. Routing is explicit, model identities are exact, missing-model behavior is transparent, and token estimates are not misrepresented as actual tokenizer counts.

The major architectural gap is process separation: the Agent Runtime talks to the same local Ollama server through its own gateway and a raw Vision endpoint, outside the frontend's scheduling and model lifecycle controls. This is now registered as F-016. The practical severity depends on concurrent task/chat behavior and the target machine's available unified memory, which must be benchmarked later.

F-015 was revalidated end-to-end through the frontend worker and remains confirmed.

Next stage: **Stage 7 — Agent Runtime and Orchestration**. Audit planning, workflow execution, task lifecycle, worker dependencies, lease/recovery, tool calls, host bridge, evidence/citations, output aggregation, cancellation and the final answer path. Carry F-016 forward to determine whether orchestration can actually overlap Agent Runtime inference with chat/embedding work and whether any task state or result is falsely marked successful. Do not modify code.
