# CHECKPOINT 09 — Performance and Scalability

- Date: 2026-12-07
- Stage: 09 — Performance & Scalability
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Audit report: SONNE_AUDIT/09_PERFORMANCE_AUDIT.md
- Findings register: SONNE_AUDIT/FINDINGS_REGISTER.md
- Evidence type: read-only GitHub source inspection; no runtime benchmark/test execution.

## Files and components inspected

- src/App.tsx — stream accumulation/flush, whole-message state updates, transcript render, auto-scroll, startup history restoration, performance diagnostics.
- src/components/ChatMessage.tsx — assistant content parsing and render lifecycle.
- src/fileReader.ts — Office full-file reads, archive entry reconstruction, extraction queue, background embedding batches and binary payload assembly.
- src/documentBinaryIpc.ts — contiguous binary payload allocation and asset copies.
- src/abortableQueue.ts — FIFO queue, active/waiting counts, abortable waiters.
- src/ollamaClient.ts — global FIFO model lease, interactive reservations, Vision and embeddings.
- src/documentSummaries.ts and src/documentSummaryBudget.ts — paged chunk reads, Map/Reduce grouping and model-output accumulation.
- src/contextManager.ts — character-based token estimate and bounded context.
- src-tauri/src/storage/mod.rs — SQLite WAL, busy timeout, mmap setting and worker connections.
- src-tauri/src/storage/commands.rs — shared Storage mutex command access.
- src-tauri/src/storage/processing.rs — binary payload decoder, worker storage, asset reads, embedding batch limits.
- src-tauri/src/storage/tasks.rs — task document pagination and coverage inventory bounds.
- src-tauri/src/agent_runtime.rs — sidecar stdout framing and request handling.
- package.json, src-tauri/Cargo.toml, .github/workflows/macos-check.yml, .github/workflows/agent-runtime.yml, tests/documentPipeline.test.ts, tests/contextManager.test.ts, scripts/run-router-benchmark.mjs.

## Main conclusions

- Existing controls: serial stored extraction (concurrency 1); shared Ollama FIFO lease; background embedding batch size 16 with interactive priority/yield; document summary chunk read batches of 128; task chunk pages max 50; SQLite WAL, 10-second busy timeout and worker connections for extracted-document writes; heavy Rust storage tasks use spawn_blocking.
- Confirmed performance weaknesses: streaming flush rescans the full accumulated response and maps the full transcript on each flush; startup restoration performs one attachment IPC request per message; binary asset transfer duplicates aggregate asset bytes between frontend contiguous payload and Rust-owned Vecs during decode.
- Provisional resource concern: Agent Runtime stdout uses BufReader.lines(), and checks the 8 MiB line limit only after a String has been materialized.
- No measured RAM, CPU, throughput, latency, frame time or hardware performance claims were made.
- No source code, configuration, dependencies, local data or migrations were modified.

## Findings registered

- F-024 — Streaming UI repeatedly scans the full accumulated response and re-renders the transcript (P2, CONFIRMED).
- F-025 — Chat restore issues one attachment IPC request per stored message (P2, CONFIRMED).
- F-026 — Binary document asset upload and decode create simultaneous asset-byte copies (P2, CONFIRMED).
- F-027 — Agent Runtime line reader allocates incoming frame before applying 8 MiB limit (P2, PROVISIONAL).

Exact evidence, file/line references, trigger conditions, mechanism, root cause, impact, recommendation and acceptance criteria are in SONNE_AUDIT/09_PERFORMANCE_AUDIT.md and SONNE_AUDIT/FINDINGS_REGISTER.md.

## Commands and tests

- GitHub read-only fetches of the pinned source files and repository tree.
- Inspected test sources and workflow definitions only.
- No tests, build, benchmarks, UI session, Ollama requests, SQLite workload, RSS/CPU profiler or stress test was run.
- Existing test and CI definitions do not constitute evidence of a passing run for the pinned source commit.

## NOT VERIFIED

- Peak memory during large Office/PDF parsing and archive-entry reconstruction.
- Peak memory during binary asset IPC transfer/decode near the 64 MiB aggregate limit.
- Long-chat restore time and IPC/lock contention for large histories.
- Streaming frame time, render count, CPU and allocations for long responses and transcripts.
- Embedding and Vision throughput/interactive latency under sustained workloads.
- Map-Reduce latency and model-call count for 1k/10k/50k chunks.
- SQLite lock wait, WAL growth/checkpoint behavior and concurrent read/write latency.
- Agent Runtime oversized/no-newline frame allocation and recovery.
- Sustained Apple Silicon thermals and throughput.

## Next stage

Stage 10 — Security & Reliability.

## Exact continuation instruction

Continue from this checkpoint and SONNE_AUDIT/09_PERFORMANCE_AUDIT.md. Audit Tauri capabilities, filesystem scope, IPC input validation, path traversal, symlink defenses, archive decompression and expansion limits, untrusted document/parser boundaries, preview/WebView sanitization and CSP, external process execution, local network access, secrets/privacy, dependency advisories, error propagation, crash recovery, cancellation, resource exhaustion and data corruption. Revisit F-027's Agent Runtime frame allocation as a resource-exhaustion/input-validation concern. Carry F-020 (stale derived summaries), F-021/F-022 (conversation durability), F-024/F-025/F-026 (performance and memory amplification) and F-027 into Stage 13 where relevant. Inspect actual configuration and source, distinguish confirmed vulnerabilities from hardening opportunities and provisional hypotheses, and do not claim runtime safety without tests. Create SONNE_AUDIT/10_SECURITY_RELIABILITY_AUDIT.md, update SONNE_AUDIT/FINDINGS_REGISTER.md with new unique F-IDs only for evidence-backed findings, and create SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_10_SECURITY_RELIABILITY.md. All writes must remain exclusively under SONNE_AUDIT/ on audit/sonne-full-project-audit. Do not modify application source code, dependencies, configuration or user data; do not run migrations or destructive commands.
