# CHECKPOINT 08 — Memory, Context and Conversation History

- Date: 2026-12-07
- Stage: 08 — Memory, Context and Conversation History
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Report: SONNE_AUDIT/08_MEMORY_CONTEXT_AUDIT.md
- Findings register: SONNE_AUDIT/FINDINGS_REGISTER.md

## Files and components inspected

- src/App.tsx: startup chat restoration, generation/session guards, message editing/rewind, start_turn, full history assembly, document retrieval, historical attachment resolution, bounded context construction, selectHistory, streaming response updates, terminal persistence, new-chat action.
- src/components/ChatHeader.tsx: available chat navigation controls and props.
- src/contextManager.ts: context-window resolution, token estimation, bounded context sections, full-document intent detection, recent-first whole-turn history selection.
- src/documentSummaries.ts: persisted Map/Reduce summary cache, intermediate stage validation, generation/reduction and multi-document synthesis.
- src/documentSummaryBudget.ts: token-bounded splitting, group packing and adaptive truncation recovery.
- src/attachmentResolver.ts: explicit historical attachment reference resolution, ambiguity handling, same-chat/message/version constraints.
- src/ollamaClient.ts: local embeddings and Ollama operation scheduling surface.
- src-tauri/src/storage/schema.rs: chats/messages, FTS5, sqlite-vec, document summaries/parts and embedding jobs.
- src-tauri/src/storage/records.rs: create/list/get chat, start_turn, save/list/update messages, rewind and delete chat semantics.
- src-tauri/src/storage/commands.rs and src-tauri/src/lib.rs: registered Tauri command surface.
- src-tauri/src/storage/processing.rs: exact attachment context reads, scoped FTS5/vector retrieval, document re-extraction, Vision-derived chunk updates and summary persistence APIs.
- Tests inspected: tests/contextManager.test.ts, tests/documentSummaryBudget.test.ts and relevant Rust tests in processing.rs.

## Main conclusions

- Durable conversation history exists in SQLite. Chats and messages have stable UUIDs; messages preserve visible content and a separate prompt_content field plus model/mode metadata.
- start_turn creates user and assistant rows and promotes composer attachment references in one transaction. Editing rewinds the target user message and subsequent messages transactionally.
- Startup restores only the most recently updated chat. Existing chats are stored but the current frontend has no chat list or switch-to-existing-chat path.
- Smart History removes older turns first, keeps complete turns where possible, preserves the current request, salvages an oversized newest turn with explicit truncation notice and reports token estimates.
- Context budgeting uses configured model windows, output reserve and safety margin. Token estimates are character-weight heuristics, not model tokenization; adequacy is not benchmark-verified.
- Document Map-Reduce summaries and intermediate parts are persisted in SQLite and support continuation. They are document-derived memory, not personal user memory.
- Attachment retrieval uses chat/message/exact immutable attachment version scoping. FTS5 BM25 and sqlite-vec semantic results are merged; FTS5 remains available without query embeddings.
- Historical attachment resolution requires explicit reference intent, filters to earlier user messages in the same chat and handles ambiguous references instead of selecting arbitrarily.
- No dedicated long-term personal-memory/profile/fact subsystem was found in the inspected source/schema/registered command surface. Conversation history and document RAG are present; personal memory semantics are not.

## Findings registered

- F-020 — Re-extraction replaces document chunks but leaves final and intermediate Map-Reduce summaries cached (P2, CONFIRMED).
- F-021 — Assistant stream output is persisted only at terminal completion/cancel/error, not during generation (P2, CONFIRMED).
- F-022 — update_message persistence errors are swallowed and UI continues as if response were saved (P2, CONFIRMED).
- F-023 — Existing chats are persisted but there is no UI flow to select or reopen older chats (P2, CONFIRMED).

Detailed evidence, exact files/lines, trigger conditions, mechanism, root cause, impact, recommendations and acceptance criteria are in SONNE_AUDIT/08_MEMORY_CONTEXT_AUDIT.md and SONNE_AUDIT/FINDINGS_REGISTER.md.

## Tests and commands

- GitHub source inspection only.
- Relevant TypeScript and Rust test sources were inspected; none were executed.
- No build, runtime Ollama request, SQLite database operation, migration, crash injection, UI interaction or benchmark was run.
- No source code, dependencies, configuration or user data were modified.

## Unverified questions

- Actual crash behavior after partial streamed output (F-021).
- Actual user-visible behavior when update_message fails (F-022).
- Interactive chat switching/reopening behavior; current source contains no switching path (F-023).
- Summary staleness after reprocessing same document identity with changed chunks (F-020).
- Empirical token-estimator accuracy across Ukrainian, English, code, JSON, tables and selected model families.
- Retrieval recall/precision and ranking quality.
- Whether product requirements call for a dedicated personal-memory layer, and its retention/privacy/edit/forget contract.
- Final citation rendering and source-reference verification remain for Stage 13.

## Next stage

Stage 9 — Performance and Scalability.

## Exact continuation instruction

Continue from this checkpoint and SONNE_AUDIT/08_MEMORY_CONTEXT_AUDIT.md. Audit large-file and long-chat costs, RAM/CPU allocation patterns, synchronous frontend work, ArrayBuffer copies, worker isolation, queues, SQLite connection/concurrency patterns, retrieval and candidate limits, embedding batch sizes, Vision throughput, document Map-Reduce complexity, Agent Runtime task scale, streaming/rendering overhead and memory retention. Separate source-proven complexity from measured performance; do not invent timings or resource figures. Inspect benchmarks and CI evidence, but do not assume tests passed unless run records prove it on the pinned source commit. Carry F-017/F-019 (Agent Runtime timeouts/recovery), F-020 (stale summary cache), F-021/F-022 (conversation durability) and F-023 (chat navigation) into Stage 13 where relevant. Add only evidence-backed findings with the next unique IDs, update SONNE_AUDIT/FINDINGS_REGISTER.md, create SONNE_AUDIT/09_PERFORMANCE_AUDIT.md and SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_09_PERFORMANCE.md. All writes must remain exclusively under SONNE_AUDIT/ on audit/sonne-full-project-audit. Do not modify source code, dependencies, configs or user data; do not run migrations or destructive commands.
