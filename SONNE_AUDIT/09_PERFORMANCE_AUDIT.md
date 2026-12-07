# 09 — Performance & Scalability Audit

- **Date:** 2026-12-07
- **Repository:** `LgDoga/sonne`
- **Audit branch:** `audit/sonne-full-project-audit`
- **Audited source branch:** `fix/agent-coverage-integrity-20261202`
- **Pinned source HEAD:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- **Audit baseline before this stage:** audit branch HEAD `b450b2d531f0e22ec744c6c9fcfcdd8c26e1f87d`
- **Status:** Source review completed; runtime performance and benchmark validation NOT VERIFIED.
- **Scope:** Frontend streaming/rendering, long-chat restore, file and archive memory lifecycle, extraction/embedding queues, Ollama scheduling, document Map-Reduce, SQLite worker connections, Agent Runtime IPC, test/CI performance evidence.

## 1. Executive summary

The inspected implementation has several deliberate resource controls: stored-document extraction concurrency is one; Ollama operations share a FIFO lease; background embeddings use batches of 16 and yield to interactive work; document-summary reads are paginated in batches of 128; Rust storage work for extracted-document writes and asset reads uses `spawn_blocking`; SQLite uses WAL, a 10-second busy timeout and independent worker connections for extracted-document writes.

These are useful controls, but they do not establish a measured scalability envelope. Three source-confirmed performance/memory issues were registered:

- **F-024 (P2, CONFIRMED):** each streaming UI flush scans the full accumulated assistant response and updates the complete message array; every message component is then rendered again. This creates growing repeated work during long generations.
- **F-025 (P2, CONFIRMED):** restoring a chat performs one attachment-list IPC call per stored message, launched concurrently for the entire history. Startup cost and IPC/storage lock contention grow with message count.
- **F-026 (P2, CONFIRMED):** document binary upload creates a contiguous copy of all extracted asset bytes in the frontend; Rust decoding then copies each asset again while the original IPC request body is still alive. The configured aggregate asset ceiling is 64 MiB, so the bridge can temporarily hold multiple representations of the same asset bytes.

A further cross-cutting risk is **F-027 (P2, PROVISIONAL):** Agent Runtime stdout reads an entire newline-delimited frame into a String before checking its 8 MiB frame limit. The limit therefore does not bound the allocation performed by the line reader itself. Runtime reachability and practical impact were not reproduced.

No RAM/CPU figures, timings, throughput claims or hardware benchmark results are asserted. No application, Ollama, SQLite, crash, stress or benchmark tests were executed in this stage.

## 2. Evidence and methodology

The audit used read-only GitHub source inspection pinned to source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`. Exact line references below refer to that commit.

Files inspected:

- `src/App.tsx`: streaming buffer/flush, response extraction, React message updates, generation loop, timer, auto-scroll, startup history restoration, full transcript rendering, performance diagnostics.
- `src/components/ChatMessage.tsx`: assistant content parsing and component render behavior.
- `src/fileReader.ts`: Office input materialization, OCR worker lifecycle, archive entry reads, stored extraction queue, embedding batches, extraction payload assembly.
- `src/documentBinaryIpc.ts`: binary payload framing and asset concatenation.
- `src/abortableQueue.ts`: FIFO queue and waiter lifecycle.
- `src/ollamaClient.ts`: global FIFO model lease, interactive reservation, Vision and embedding operations, background embedding behavior.
- `src/documentSummaries.ts` and `src/documentSummaryBudget.ts`: paged chunk reads, map/reduce grouping, sequential generation, output accumulation and budgets.
- `src/contextManager.ts`: character-based token estimator and bounded context construction.
- `src-tauri/src/storage/mod.rs`: SQLite initialization, WAL, busy timeout, worker connection configuration.
- `src-tauri/src/storage/commands.rs`: storage mutex access for message and attachment operations.
- `src-tauri/src/storage/processing.rs`: binary IPC decoding, worker connection and blocking storage jobs, asset reads, embedding batch limits.
- `src-tauri/src/storage/tasks.rs`: task document pagination and bounded coverage inventory.
- `src-tauri/src/agent_runtime.rs`: sidecar stdout/stderr readers and IPC frame handling.
- `package.json`, `src-tauri/Cargo.toml`, `.github/workflows/macos-check.yml`, `.github/workflows/agent-runtime.yml`, `tests/documentPipeline.test.ts`, `tests/contextManager.test.ts`, `scripts/run-router-benchmark.mjs`.

Method limitations:
- This was a source-level audit, not a runtime benchmark.
- GitHub source inspection does not expose the user's local working tree, active memory pressure, real database size, installed Ollama model state or device thermal/power conditions.
- Tests were inspected but not executed. CI workflow definitions are not evidence that a workflow passed for the pinned source commit.

## 3. Frontend performance

### 3.1 Streaming response update path

Evidence:
- `src/App.tsx:1224–1227`: full response and pending stream text are retained in strings.
- `src/App.tsx:1229–1247`: `updateAssistant` calls `setMessages` and maps the complete message array.
- `src/App.tsx:1250–1281`: each flush appends pending text to `rawFull`, calls `extractAnswer(rawFull)`, then updates assistant state.
- `src/App.tsx:177–193`: `extractAnswer` performs string searches and slicing over the supplied full response.
- `src/App.tsx:2724–2759`: incoming stream chunks are coalesced until a requestAnimationFrame, then flushed.
- `src/App.tsx:2911–2927`: every message is rendered by mapping the full messages array.
- `src/components/ChatMessage.tsx:34–43, 102–109`: ChatMessageItem is an ordinary function component and reparses assistant content with `parseContent` when rendered.

The requestAnimationFrame coalescing is beneficial: the UI does not intentionally call setState once per network chunk. However, the flush still processes the complete accumulated response on each animation frame and maps the full transcript. As the answer grows, earlier output is repeatedly scanned. At the same time, the parent maps all chat messages and assistant components parse their content again. This is a source-confirmed repeated-work pattern; its user-visible severity depends on output length, message count, Markdown/code complexity and WebView hardware.

**Finding:** F-024.

### 3.2 Long chat rendering and scrolling

- `src/App.tsx:2911–2927` renders the complete message list; no windowing/virtualization boundary is present in this render path.
- `src/App.tsx:838–840` invokes smooth `scrollIntoView` whenever `messages` or `isGenerating` changes. Streaming updates change `messages`, so auto-scroll is retriggered during output.
- `src/components/ChatMessage.tsx:102–109` reparses the assistant content on render.

These facts compound F-024. No separate finding is registered for the absence of virtualization because the current project has no measured threshold showing that the chosen transcript size is already unacceptable. A benchmark should compare short, medium and very long histories, including code-heavy Markdown and streaming.

### 3.3 Startup history restoration

Evidence:
- `src/App.tsx:617–655`: startup lists chats, chooses the latest chat, and loads its messages and composer attachments.
- `src/App.tsx:659–684`: after loading all messages, it maps every message and invokes `list_message_attachments` separately for each one through `Promise.all`.
- `src-tauri/src/storage/commands.rs:133–139`: each attachment-list command locks the shared `Mutex<Storage>` before querying.

For a chat with M stored messages, the visible source path makes at least M per-message attachment IPC requests in addition to the message/composer reads. The calls are launched concurrently from the frontend, while the command handler serializes access to the single shared Storage mutex. This creates N+1 IPC overhead and can turn a large history restore into a burst of queued storage work. It is not established that all calls run strictly serially at every layer, but the shared mutex is a serialization point.

**Finding:** F-025.

No pagination or incremental rendering is visible in this startup restoration path. This should be validated with realistic large histories and attachment-heavy conversations.

## 4. File and archive memory lifecycle

### 4.1 Office parser input

Evidence:
- `src/fileReader.ts:128–134`: Office parsing calls `file.arrayBuffer()`, wraps the full byte buffer in a Uint8Array, then passes it to OfficeParser.
- `src/fileReader.ts:1507–1538`: stored-file extraction repeats full-file materialization before OfficeParser parsing.
- `src-tauri/src/storage/mod.rs:20–22`: import limits permit an individual file up to 512 MiB and a batch up to 1 GiB.

The source proves full-file input materialization before parsing. It does not prove the parser's internal copy count or actual peak resident memory. Parsing also creates an AST, extracted text/chunks, sections and assets, so a large input can coexist with substantial derived structures. No 512 MiB parsing benchmark was run.

### 4.2 Archive entry reconstruction

Evidence:
- `src/fileReader.ts:1183–1187`: an archive entry can be as large as 512 MiB.
- `src/fileReader.ts:1189–1216`: the frontend repeatedly requests 4 MiB chunks, stores each returned ArrayBuffer in `parts`, then constructs a new File from the accumulated parts.
- `src/fileReader.ts:269`: `STORED_READ_CHUNK_SIZE` is 4 MiB.

This avoids a single giant IPC read but still materializes the complete uncompressed entry in memory before parsing. The ArrayBuffer parts remain referenced until File construction returns. Whether File construction copies or shares storage is runtime/engine dependent and was not asserted. A large entry therefore has a memory footprint proportional to its uncompressed size, in addition to parser/extraction structures.

### 4.3 Binary asset upload and decode

Evidence:
- `src/fileReader.ts:2319–2341`: extracted sections, chunks and assets are assembled into a binary payload and sent via `save_extracted_document_binary`.
- `src/documentBinaryIpc.ts:11–33`: metadata is JSON-encoded, one contiguous Uint8Array is allocated for the full frame, and every asset's bytes are copied into that payload with `payload.set`.
- `src-tauri/src/storage/processing.rs:923–986`: Rust validates the raw request, deserializes the header, then copies every asset slice into a new Vec using `to_vec()`.
- `src-tauri/src/storage/processing.rs:994–1013`: the request body is decoded before the request is dropped and the extracted-document worker is started.
- `src-tauri/src/storage/processing.rs:19–27`: storage permits up to 1,000 assets, 16 MiB per asset and 64 MiB aggregate asset bytes; document text and chunk limits are also bounded.

This is a confirmed structural duplication: the frontend payload includes a contiguous copy of asset bytes; during Rust decoding, each asset is copied to its own Vec while the raw request body is still in scope. At the configured 64 MiB aggregate limit, those two representations can coexist before the request is dropped. This is not a measured 128 MiB resident-memory claim: allocator overhead, IPC transport copies and runtime ownership are not measured. The parser's original asset buffers and other extraction structures may add further memory.

**Finding:** F-026.

### 4.4 Extraction queue and shared operations

Evidence:
- `src/fileReader.ts:1845–1848`: stored extraction queue concurrency is fixed at 1.
- `src/fileReader.ts:1916–1920`: each distinct stored attachment operation enters that FIFO queue.
- `src/abortableQueue.ts:10–18, 32–45, 47–75`: the queue maintains active count and a FIFO waiter array, supports abort removal and has no explicit maximum waiter count.
- `src/fileReader.ts:1885–1902`: identical attachment/version operations share a single in-flight entry.

Concurrency 1 is a deliberate memory/CPU safety choice for expensive parsing. It also means different attachments do not extract in parallel, so total batch time is bounded by the sum of their extraction times plus queue wait. The queue supports cancellation and duplicate-work sharing, but does not itself impose a global maximum pending count. Existing import limits (up to 100 files per batch) bound one import batch, not necessarily all pending work across independent UI requests.

No finding is registered solely for concurrency 1: a throughput trade-off is not automatically a defect without measured user impact.

## 5. Embeddings, Vision and Ollama scheduling

### 5.1 Global model lease

Evidence:
- `src/ollamaClient.ts:47–54`: one global FIFO operation tail tracks local Ollama work and interactive reservations.
- `src/ollamaClient.ts:56–94`: all operations acquire/release the same serialized lease.
- `src/ollamaClient.ts:193–245`: chat streaming holds the interactive lease until disposed.
- `src/ollamaClient.ts:256–313`: Vision also acquires the interactive lease and uses Gemma.
- `src/ollamaClient.ts:330–375`: query embeddings acquire the interactive lease.
- `src/ollamaClient.ts:382–430`: background embeddings refuse to start while interactive work is active/queued and allow only one background batch pending/active.

This intentionally prevents concurrent model loads and unified-memory pressure. The trade-off is that all model tasks share one serialized lane; long generation or repeated interactive requests delay background embedding work. This is a policy/throughput trade-off, not a confirmed bug.

### 5.2 Embedding batch sizing and yielding

Evidence:
- `src/fileReader.ts:2051–2087`: the worker fetches 16 chunks per batch, embeds them, saves the vectors and waits 500 ms before the next batch.
- `src/ollamaClient.ts:382–419`: only one background batch is sent at a time.
- `src-tauri/src/storage/processing.rs:2603–2605`: Rust validates an embedding batch up to 64 items; frontend currently requests 16.

The frontend batch of 16 is within the backend limit. Each batch incurs a DB fetch, Ollama embedding request, DB save and deliberate 500 ms yield. This bounds batch memory and gives interactive work priority, but adds fixed inter-batch delay and request overhead. No alternative batch-size benchmark was run. Vision requests are serialized through the same model lease and use one image per call; no throughput measurement for documents with many images was performed.

### 5.3 Context estimation

Evidence:
- `src/contextManager.ts:10–11, 56–80`: token counts are character-weight estimates, not actual model tokenization.
- `src/contextManager.ts:124–169`: truncation uses binary search and repeatedly estimates candidate prefixes.
- `src/contextManager.ts:177–285`: bounded context filters, sorts and estimates each section.

The estimator is linear in input character count per call. The binary-search truncation path can re-scan candidate prefixes repeatedly, which is a potential CPU cost for very large sections. It is not measured and the configured context windows normally constrain the final model prompt. Estimator accuracy is a correctness/context-budget concern already documented in Stage 8; performance calibration across languages and content types remains NOT VERIFIED.

## 6. Document Map-Reduce scalability

Evidence:
- `src/documentSummaries.ts:22–25`: DB batch size 128, save batch size 16, map group size 6, reduce group size 4, maximum 32 reduce stages.
- `src/documentSummaries.ts:70–96`: source chunks are read in cursor-based DB batches.
- `src/documentSummaries.ts:98–129`: intermediate summary parts are read in batches but accumulated into one result array for a stage.
- `src/documentSummaries.ts:390–410`: a first pass computes deterministic map group boundaries.
- `src/documentSummaries.ts:418–495`: a second pass reads chunks and sequentially awaits map-group generation; intermediate parts are persisted in groups of 16.
- `src/documentSummaries.ts:506–570`: reduce stages run in a loop until one part remains, with a maximum depth.
- `src/documentSummaries.ts:187–229`: each summary model call streams and accumulates the full output string before returning.

The pipeline avoids loading all source document chunks into one JS array during Map planning/generation, and DB reads are paged. However, it reads the source document at least twice for Map planning and execution. Map groups are awaited sequentially, and each Reduce stage depends on the previous stage. The number of model calls therefore grows with the number of map groups and reduce groups; the single Ollama lease further serializes model execution. Intermediate parts for one stage are accumulated in memory. The configured source limits allow up to 50,000 chunks, so a theoretical upper-end document could require many sequential model calls. This is a design-level scalability concern, not a proven unacceptable latency.

No end-to-end summary benchmark was run for 1k, 10k or 50k chunks, nor for large tables, image-heavy documents or many-document synthesis.

## 7. SQLite and Rust storage concurrency

Evidence:
- `src-tauri/src/storage/mod.rs:73–99`: the primary connection uses FULL_MUTEX, a 10-second busy timeout, WAL, synchronous NORMAL, temp_store MEMORY and mmap_size 256 MiB.
- `src-tauri/src/storage/mod.rs:244–310`: open_worker creates an independent connection, applies a 10-second busy timeout, enables foreign keys, verifies WAL, SQLite version, sqlite-vec and schema compatibility.
- `src-tauri/src/storage/processing.rs:989–1013`: binary and structured extracted-document writes acquire a worker connection and run the save job with `spawn_blocking`.
- `src-tauri/src/storage/processing.rs:1890–1912`: document asset reads use `spawn_blocking` and allocate a bounded Vec.
- `src-tauri/src/storage/commands.rs:6–11, 133–139`: normal message/attachment commands access the shared Storage mutex.
- `src-tauri/src/storage/tasks.rs:575–630`: agent document chunk reads are paginated with a maximum page size of 50.

The worker-connection approach keeps long extracted-document writes and file reads off the async executor and avoids holding the global Storage mutex for the full file-write operation. WAL permits readers while a writer prepares data, though SQLite still serializes writers. Other commands continue to use the single shared Storage mutex and can queue behind work performed while holding it. The 256 MiB mmap_size is a SQLite mapping configuration, not proof that 256 MiB of resident RAM is consumed. No lock-wait telemetry, query-plan analysis, WAL growth measurement or concurrent import/search benchmark was run.

## 8. Agent Runtime resource observations

Evidence:
- `src-tauri/src/agent_runtime.rs:103–153`: stdout is read using `BufReader::lines()`; only after a complete line has been returned as a String does code compare its length to `MAX_IPC_FRAME_BYTES` (8 MiB) at lines 121–124.
- `src-tauri/src/agent_runtime.rs:156–171`: stderr is also read line-by-line and emitted to stderr.
- `src-tauri/src/agent_runtime.rs:320–325`: outgoing requests are serialized and bounded before writing.
- `src-tauri/src/agent_runtime.rs:327–364`: pending request channels are stored in a HashMap and callers wait with a timeout.

The outgoing request size is checked before writing. The incoming line-size check is later than allocation: `lines()` has to produce the String before the 8 MiB check can reject it. A malformed or runaway sidecar line could therefore allocate more memory than the advertised frame limit. The sidecar is a locally spawned process, and no oversized-line reproduction or malicious sidecar test was performed; this is therefore **PROVISIONAL** rather than a confirmed user-facing failure.

**Finding:** F-027.

Agent task document chunk paging is bounded to 50 records per page. Coverage inventory has a separate maximum of 500 units per operation (see `src-tauri/src/storage/tasks.rs:21, 1959–1961`), so it is not treated as an unbounded single operation based on this inspection.

## 9. Tests, CI and performance observability

- `package.json:5–13` defines functional tests, TypeScript/Vite build and Rust checks. The listed test command includes context manager, routing, Ollama lifecycle/metrics, attachment resolution, summary-budget and document-pipeline tests.
- `tests/documentPipeline.test.ts:9–200` includes mapping, binary IPC, queue cancellation and shared-operation tests. These are functional/unit tests, not large-file memory or throughput benchmarks.
- `tests/contextManager.test.ts` tests context selection and bounded prompt behavior with synthetic data; it is not an actual tokenizer calibration or long-chat UI benchmark.
- `scripts/run-router-benchmark.mjs:13–82, 139–150` measures routing selection accuracy and explicitly notes context/fixture limitations. It is not a CPU/RAM/latency benchmark for application workloads.
- `.github/workflows/macos-check.yml:23–40` runs the general check suite on selected branches. The inspected branch list does not include the pinned source branch `fix/agent-coverage-integrity-20261202`.
- `.github/workflows/agent-runtime.yml:40–95` runs Agent Runtime checks on selected branches; its Rust job includes formatting, tests and cargo check. This workflow also does not list the pinned source branch.
- No CI performance benchmark, memory regression threshold, large-chat render test, large-file peak-memory test, Vision throughput test, embedding throughput test or Map-Reduce scalability test was found in the inspected paths.

This does not prove that no external/local benchmark has ever been run; no corresponding benchmark artifact or result was present in the inspected repository paths.

## 10. Findings registered

| ID | Finding | Severity | Status |
|---|---|---:|---|
| F-024 | Streaming UI repeatedly scans the full accumulated response and re-renders the full transcript | P2 | CONFIRMED |
| F-025 | Chat restore performs one attachment IPC request per stored message | P2 | CONFIRMED |
| F-026 | Binary document asset payload is copied frontend-side and again during Rust decoding | P2 | CONFIRMED |
| F-027 | Agent Runtime line reader allocates the complete frame before applying the 8 MiB limit | P2 | PROVISIONAL |

Detailed evidence, trigger conditions, root cause, impact, fix direction, dependencies and acceptance criteria are in `FINDINGS_REGISTER.md`.

## 11. NOT VERIFIED / required benchmarks

The following require execution on representative hardware and real datasets:

1. Peak RSS and memory pressure while parsing 100 MiB, 250 MiB and near-limit Office/PDF files with varied asset counts.
2. Peak memory for archive entries from 4 MiB through the configured 512 MiB limit.
3. Peak memory during 64 MiB aggregate asset IPC transfer, Rust decode and SQLite persistence.
4. Chat restore latency and IPC call count for 50, 250, 1,000 and 5,000 messages, with and without attachments.
5. UI frame time, dropped frames and CPU during 1k/10k/50k-character streamed responses in short and long chats.
6. DOM node count and render time for large histories; compare code-heavy and table-heavy messages.
7. Embedding throughput for batch sizes 8/16/32/64 on the supported local model/hardware; measure impact on interactive chat latency and RAM.
8. Vision throughput for documents with 1, 10, 50 and hundreds of eligible assets, including cancellation and user-interactive chat contention.
9. Map-Reduce wall time, model-call count, intermediate-part memory and completeness for 1k/10k/50k chunks.
10. SQLite lock wait, transaction duration, WAL growth/checkpoint behavior and simultaneous read/write latency under import/search/task workloads.
11. Agent Runtime behavior with oversized/no-newline stdout frames, large task manifests and many concurrent pending requests.
12. Thermal throttling and sustained throughput on Apple Silicon; no performance claims should be extrapolated from desktop CI.

## 12. Recommendations (audit only; no source changes)

Priority order for later fix planning:

1. Address F-024 by making streaming update work proportional to the new delta and the active message, and avoid reparsing/re-rendering unchanged transcript entries on every flush. Any change must preserve thinking-channel filtering, cancellation, final flush, and session guards.
2. Address F-025 by replacing per-message attachment IPC fan-out with a bounded/batched history hydration API or staged loading. Preserve exact attachment-version associations and partial-failure behavior.
3. Address F-026 by reducing simultaneous binary representations where practical: evaluate transfer/ownership strategy, staged asset transfer or backend streaming, while retaining current validation and atomic persistence semantics. Validate on the 64 MiB aggregate boundary.
4. Address F-027 by enforcing the incoming frame limit during bounded reading rather than after unbounded line materialization; include a no-newline oversized-frame test.
5. Keep the serial extraction and single-model scheduling policies until measurements show they are the bottleneck. If changed, preserve memory safety and interactive model priority.
6. Establish repeatable benchmark fixtures and record environment, model quantization, device, input size, cold/warm state, peak RSS, CPU, wall time and throughput. Do not set thresholds from unmeasured assumptions.

## 13. Stage 9 conclusion

Sonne has meaningful resource-control mechanisms and avoids some obvious unbounded operations: document extraction is serialized, background embeddings are small and yield to interactive requests, summary chunk reads are paged, task chunk reads are paged, and heavy Rust storage work is offloaded with `spawn_blocking`.

The strongest source-level scalability weaknesses are in repeated frontend work during streaming, chat restoration's per-message IPC pattern and memory amplification in the binary asset bridge. The Agent Runtime incoming-frame limit also needs review because it is applied after the line has been allocated.

Overall performance readiness is **NOT VERIFIED**. The source contains instrumentation for Ollama timing/token metrics, but there is no repository-backed performance benchmark suite or hardware result sufficient to claim acceptable RAM/CPU/latency at the configured maximum sizes.

Next stage: **Stage 10 — Security & Reliability**. Revisit F-027 there because the incoming frame bound is also an input-validation/resource-exhaustion concern. Carry F-024/F-025/F-026 into Stage 13 cross-system integration and later fix-roadmap analysis. Do not modify application source code.
