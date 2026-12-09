# Acceptance and testing
Use existing root npm run check and explicit npm run check --prefix agent-runtime while old runtime exists; add new runtime tests to root gate, Cargo tests, integration and real Tauri smoke. Preserve corpus (historical 520/520 report, not V2 evidence). Record commit, platform, model, fixture, command, exact outcome and skips.
Core: ordinary chat, streaming, manual model selection/thinking, queued/active cancellation, hung worker, runtime crash/restart, no stale writes, nested tool inference without deadlock, actual Ollama concurrency/abort. Files: photo without OCR/embedding prerequisite; small DOCX direct context; PDF with >4 images and large page count, scanned pages, partial failures and coverage; archives traversal/bombs; duplicate imports; independent chat during indexing. Retrieval: Ukrainian/English exact and semantic queries, citations resolve, no vector dependency, full audit coverage. Data: known spreadsheet totals, formulas cached vs calculated, SQL external access blocked. Artifacts: reopen generated DOCX/XLSX/PPTX/PDF. Storage: migration copy, rollback/recovery, shared blob deletion, disk full. Security: permissions, prompt injection, no outbound traffic in offline mode. Packaging: clean macOS ARM64 and Windows machines, no dev dependencies; Windows unverified until tested.
Targets (not measurements): UI Send/Stop response <=100ms, warm backend overhead <=200ms, small cached document <=1s, no heavy workers idle. Compare direct Ollama vs Sonne same model/context/settings; queue/load/TTFT/decode/cancel, RAM/swap/CPU, model switches. Benchmark embedding quality and resource cost. Manual smoke by user, automated by Codex. Never mark skipped checks passed.

## Execution ownership

The user executes all automated tests, builds, benchmarks
and manual smoke checks. Coding agents prepare tests and
commands but must not execute them without explicit approval.
Unavailable UI scenarios are deferred to the UI implementation stage.
