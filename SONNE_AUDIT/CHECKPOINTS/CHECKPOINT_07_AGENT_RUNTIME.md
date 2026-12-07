# CHECKPOINT 07 — Agent Runtime and Orchestration Audit

- Date: 2026-12-07
- Stage: 07 — Agent Runtime and Orchestration
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Report: SONNE_AUDIT/07_AGENT_RUNTIME_AUDIT.md
- Findings register: SONNE_AUDIT/FINDINGS_REGISTER.md

## Files and components inspected

- src/App.tsx: task creation, cancellation request, progress polling, planning/execution invocation, startup recovery and final-answer assembly.
- src-tauri/src/agent_runtime.rs: Node child lifecycle, JSON-lines IPC, request correlation, host bridge dispatch, timeout behavior, active task scope and shutdown.
- src-tauri/src/storage/tasks.rs: canonical task/step state, transitions, plan persistence, idempotency, leases, heartbeat renewal, checkpoints, cancellation, evidence/coverage, completion gates, host RPC allowlist and Rust tests.
- agent-runtime/src/index.ts: input parsing, command queue, host response routing, shutdown.
- agent-runtime/src/protocol.ts: Zod runtime command schemas and frame limits.
- agent-runtime/src/host-bridge.ts: request correlation, timeout, closure and scoped task bridge.
- agent-runtime/src/runtime.ts: worker implementations, planning/execution orchestration, retries, cancellation polling, recovery and result return.
- agent-runtime/src/workflows/task-planning.ts: plan schema, validation, mandatory workers, plan persistence and Mastra planning workflow.
- agent-runtime/src/workflows/checkpoint-probe.ts.
- agent-runtime/src/tools/task-planning-tools.ts and coverage-manifest.ts.
- agent-runtime/src/agents/supervisor.ts and mastra.ts.
- Tests inspected: task-execution, task-planning, host-bridge, scoped-host-bridge, protocol, coverage-manifest, and Rust task storage tests.

## Main conclusions

- Agent Runtime is a distinct local Node process orchestrated by Tauri/Rust and Mastra.
- The production path separates model-generated planning from evidence execution.
- Plans are schema-validated, ordered, persisted into Rust-owned SQLite and expanded with required worker kinds.
- Execution uses idempotent step records, dependency checks, leases, heartbeat renewal, progress checkpoints, bounded retry and persisted outputs.
- Rust host RPC is allowlisted and task-scoped. Image/chunk reads are constrained to documents attached to the task.
- Evidence and coverage are independently verified. Rust rejects completion of document/file/indexing tasks unless all required coverage units are verified and linked to task documents.
- React requires actual document/data analysis batches in the execution response before assembling the final answer.
- Two confirmed findings affect timeout safety and recovery result integrity. A third planning-recovery issue remains provisional due to configured Mastra automatic recovery.

## Findings registered

- F-017 — Rust execution IPC timeout abandons the caller but does not cancel Node execution or preserve host task scope (P1, CONFIRMED).
- F-018 — Planning task without persisted plan may be omitted from startup recovery (P2, PROVISIONAL; Mastra auto-recovery not verified).
- F-019 — Recovered completed worker outputs are replaced with a reuse marker instead of restored (P1, CONFIRMED).

Detailed evidence, affected files/lines, trigger conditions, root cause, impact, recommendation and acceptance criteria are in SONNE_AUDIT/07_AGENT_RUNTIME_AUDIT.md and SONNE_AUDIT/FINDINGS_REGISTER.md.

## Tests and commands

- GitHub source inspection only.
- Relevant Rust and TypeScript test sources were inspected; none were executed.
- No build, live Ollama call, workflow execution, crash test, benchmark, migration or local database operation was run.
- No source code, dependencies, configuration or user data were modified.

## Unverified questions

- Whether the fixed 120-second IPC timeout is reached in normal long-document/multi-image workloads.
- Actual behavior of a Node worker continuing after Rust's wait times out.
- Exact Mastra 1.86.0 automatic workflow recovery behavior for the planning-without-plan crash window.
- Runtime cancellation latency for model calls and image reads.
- Packaged Node sidecar and resource-path behavior on supported production platforms.
- Actual user-visible citation rendering and source-ID validation in final answers.
- Whether the startup recovery page limit of 25 is sufficient for supported usage.
- Whether the alternate task-planning-tools module is referenced by any generated/external entrypoint.
- All test and build results remain NOT VERIFIED because they were not run.

## Next stage

Stage 8 — Memory, Context and Conversation History.

## Exact continuation instruction

Continue from this checkpoint and SONNE_AUDIT/07_AGENT_RUNTIME_AUDIT.md. Audit conversation persistence, chat creation/switching/restoration, message ordering and identity, short/long-term memory, context retrieval, embeddings/RAG, summarization/compression, context handoff between chat and Agent Runtime, chat/task isolation, deletion/update semantics, retention and long-session behavior. Trace actual frontend and Rust/SQLite data paths rather than inferring from names. Carry F-017 and F-019 into Stage 13 cross-system integration; revalidate F-018 against Mastra automatic recovery and startup behavior. Inspect relevant tests but do not assume they pass. Add only evidence-backed findings with the next unique IDs, update SONNE_AUDIT/FINDINGS_REGISTER.md, create SONNE_AUDIT/08_MEMORY_CONTEXT_AUDIT.md and SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_08_MEMORY_CONTEXT.md. All writes must remain exclusively under SONNE_AUDIT/ on audit/sonne-full-project-audit. Do not modify source code, dependencies, configs or user data; do not run migrations or destructive commands.
