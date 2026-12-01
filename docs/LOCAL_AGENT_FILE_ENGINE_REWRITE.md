# Sonne Local Agent & File Intelligence Architecture

Status: active rewrite plan for `work/mastra-orchestrator-spike-20261201`.
Baseline: `949daa37d1d515c202ab3052ee5cac1775a47049`.
This branch is isolated from `main` and the previous Stage 2 branch.

## Non-negotiable product constraints

- Local-first and offline-capable. No hosted LLM/API, subscription, or permanently running remote server.
- No arbitrary user-facing file, document, image, page, or archive item caps. Resource bounds are operation-level and adaptive.
- Preserve original blobs and extracted structure. Summaries are derived indexes, never the sole source of truth.
- Every completion must be backed by explicit task state, coverage accounting, source provenance, and verification.
- Resume from persisted checkpoints after app crash, model failure, cancellation, or restart.
- UI redesign is explicitly out of scope during the engine rewrite; keep existing user-facing behavior where practical.
- Avoid concurrent heavyweight Ollama model loads on 24GB unified-memory hardware; central scheduler owns inference concurrency and priorities.
- Do not commit/push to `main`, merge, or delete preserved branches.

## Current baseline assessment

The baseline has a frontend-driven full-analysis flow in `src/App.tsx`: attachment extraction/summary generation is orchestrated by frontend code, per-document Map/Reduce is serial, multi-document synthesis may condense summaries, and the final answer is packed into a bounded prompt. This is not durable agent execution and does not guarantee complete source coverage. Rust storage already provides SQLite, blob references, extracted documents/chunks, sections, assets, archive entries, embeddings, summary records/parts, and extraction jobs. Reuse these where valid; do not build a second source-of-truth database.

## Target runtime

```
React UI (existing; no redesign)
  | typed Tauri commands/events
Rust application boundary
  | durable task records, permissions, filesystem, blob/evidence store, recovery
Local Agent Runtime (Node sidecar, evaluated Mastra)
  | supervisor/planner/workflows/checkpoints/tools
Local Ollama
  | serialized model scheduler; tool-calling compatibility must be proven
File adapters
  | officeparser baseline; Docling candidate; fallback converters; OCR; archive adapters
Evidence/Knowledge SQLite
  | source spans, page/sheet/slide/block IDs, asset references, extraction versions
```

Mastra is a candidate runtime to evaluate and integrate, not a presumed cure. The spike must prove real local Qwen tool-calling, local-only routing, persistence, interruption, restart/resume, bounded retries, and no hidden cloud calls. If it fails these acceptance tests, evaluate LangGraph before committing to framework-dependent architecture. MCP is a tool protocol, not the workflow runtime; add it only after the internal tool contract is stable.

## Required task contract

A task has a stable ID, chat/request association, task type, state, plan version, model/runtime identity, progress counters, cancellation signal, error/retry metadata, timestamps, and checkpoints. States must be explicit (queued, planning, running, waiting-for-tool, verifying, completed, failed, cancelled). Updates are transactional. Recovery on startup finds incomplete tasks and resumes or marks them safely.

Task plan units have stable IDs, input/output schemas, retry policy, dependencies, idempotency key, checkpoint, and state. Never mark a unit completed solely because an LLM returned text.

## Coverage manifest

Track and reconcile expected/processed/failed/unsupported/verified counts and source identifiers for every relevant source type: documents, pages, sections, chunks, tables, sheets/cells or ranges, slides, figures/images, archive entries, OCR regions, and code files as applicable. Unknown totals remain unknown until enumerated. Coverage is not inferred from a summary length.

A task cannot claim complete if required coverage items remain pending, failed, or unsupported. Unsupported items must be visible in the result, not silently skipped.

## Evidence and provenance

Store evidence independently from summaries, linked to original blob/document IDs and extraction run/version. Evidence records retain source coordinates (page, section, sheet/range, slide, block, chunk, asset) and raw/structured content. Search and summaries may point to evidence IDs. Final answer claims should cite/resolve those evidence records internally and provide source navigation where UI supports it.

## Workers and resource policy

- Document worker: parsing, structural inventory, chunking, coverage.
- Vision/OCR worker: image inventory, OCR, image analysis; all assets accounted for.
- Data worker: spreadsheets, formulas, datasets, calculations, Python/SQL tools.
- Archive worker: recursive inventory/extraction, traversal/symlink/size/decompression protections.
- Research worker: only local sources by default; internet tools require explicit capability/policy.
- Verification worker: coverage, output validity, source/evidence spot-check, conflicts.

LLM calls share a scheduler with explicit priorities, cancellation, model-load tracking, memory-aware serialization, and bounded per-operation retries. Non-LLM CPU/I/O work can run in a separately bounded worker pool.

## File engine strategy

Keep proven OfficeParser/Tesseract baseline initially. Use the existing parser-bakeoff corpus and strict gates to compare Docling/PDF/OCR/converters before integrating. Prefer adapters and fallback routes over replacing every parser with one monolith. Archive libraries must stream, preserve entry metadata, and reject path traversal, symlinks, unsafe expansion, and resource exhaustion. Individual operation limits must trigger split/continuation—not silently cap the user's dataset.

## Implementation phases and acceptance criteria

### Phase 0 — baseline and contracts
- Preserve branch baseline and capture current tests/build.
- Review current frontend orchestration and storage contracts.
- Define runtime boundary, task/evidence/coverage schemas, events, and cancellation/recovery semantics.
- No UI redesign.

### Phase 1 — local agent runtime spike
- Compare Mastra and LangGraph against the exact Node/runtime/local-Ollama constraints and licenses.
- Integrate only the selected framework into an isolated Node sidecar.
- Prove Qwen tool calling through local Ollama OpenAI-compatible endpoint with no remote traffic.
- Add a synthetic tool/workflow and durable checkpoint; force interruption and resume by run/task ID.
- Instrument model latency, token/output limits, retry behavior, and resource scheduler.
- Gate: end-to-end tool call + persistence + restart/resume tests pass on target Mac before framework is relied upon.

### Phase 2 — durable task/workflow infrastructure
- Rust/SQLite is authoritative for task, task-step, checkpoint, and event records.
- Define typed sidecar protocol, schema validation, events, error mapping, permissions, cancellation, recovery.
- Implement idempotent step execution, leases, retry/backoff, dead-letter/unsupported outcomes, task audit log.
- Test crash points and duplicate delivery.

### Phase 3 — complete document intelligence
- Replace summary-first flow with workflow that inventories, extracts, accounts for every source unit, stores evidence, retrieves targeted context, analyzes iteratively, verifies, and synthesizes final answer.
- Existing extraction/chunking/summary APIs are reused or retired behind adapter boundary.
- Full analysis uses evidence retrieval, not a single compressed summary as source truth.
- Gate: mixed corpus (digital/scanned/mixed PDF, DOCX with tables and image assets, multi-sheet XLSX, PPTX, nested archive, markdown/CSV) passes explicit coverage and content correctness checks, including restart/resume.

### Phase 4 — adapters and archive completeness
- Adapter registry for format detection, extraction, structural metadata, capabilities, confidence, errors.
- Compare parser options via benchmark before integrating. OfficeParser remains baseline; Docling/PDF/OCR alternatives tested in isolated environment.
- Archive adapters are stream-based, recursive, safety-limited and coverage-accounted.
- Unsupported format/item must be explicit and recoverable.

### Phase 5 — knowledge/evidence and retrieval
- Canonical document/page/block/table/figure/source-span/evidence model.
- Hybrid search over SQLite FTS5 + sqlite-vec, dedup and source trace.
- Search, retrieve, compare, cross-document analysis, and fact verification target original evidence.

### Phase 6 — computation and tools
- Python sidecar/runtime with project-scoped files, packages, execution time/memory bounds, explicit permission, cancellation and reproducible environments.
- DuckDB/Polars/Pandas/NumPy/SciPy/SymPy/Matplotlib evaluated against concrete use cases and licenses.
- Tool registry with typed schemas, validation, permissions, timeouts, idempotency and telemetry.
- No arbitrary code execution in the UI process.

### Phase 7 — artifact builder and workspace
- Document/spreadsheet/slide/PDF/report generation and validation via established libraries.
- Code workspace stages edits, presents diff, backs up and requires user approval; no auto-commit/push.

### Phase 8 — extended agents, MCP, exports
- Multi-agent delegation only when measured benefits justify it; serialized LLM access remains default on this hardware.
- MCP connector added after internal tools stabilize, with per-server permissions and trust boundaries.
- Offline Notion-compatible Markdown/CSV/ZIP export; no API/cloud dependency.

## Global definition of done

- Unit/integration/e2e tests for success, malformed data, cancellation, crash/restart, duplicate tasks, truncation, missing assets, unsupported formats, and safety limits.
- Explicit coverage reconciliation and evidence/source traceability.
- No false success: failures, partial coverage, unsupported items and warnings are visible.
- npm check, Rust fmt/test/check, package/sidecar smoke tests pass.
- macOS Apple Silicon runtime/package verified; Windows packaging/validation tracked separately before claiming cross-platform.
- Dependencies, transitive dependencies, licenses, maintenance, packaging footprint and offline behavior reviewed.
