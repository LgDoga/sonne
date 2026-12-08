# Sonne Original Development Roadmap

Status: preserved project roadmap. This is the approved direction, not a claim that the listed capabilities already work.

Source: `Sonne plan.docx`, read on 2026-12-08. The original wording and sequence below are retained so that implementation and audit work do not replace the product plan. Audit findings are tracked separately in `AUDIT.md`; the current checkpoint is in `PROGRESS.md`.

## Status rule

A stage is complete only when its stated readiness criterion is demonstrated on the current commit. Existing modules, historical commits, or a source-only audit are not sufficient evidence.

## Stage 0 — Fix the real baseline

**Goal:** avoid reimplementing what already works.

- Compare the local working copy with GitHub HEAD.
- Inspect uncommitted changes and backups.
- Run existing tests and record results.
- Exercise one end-to-end PDF, DOCX, XLSX, and PPTX path.
- Create a working / partial / broken / absent matrix.

**Ready when:** a reproducible baseline exists, actual blockers are known, and the team knows what not to touch.

## Stage 1 — Reliable processing architecture

- Move the heavy OfficeParser work from the main WebView to an isolated Worker or process.
- Fix Tauri main-thread blocking by long Agent Runtime commands.
- Implement real task cancellation.
- Reconcile Rust task storage with Mastra workflow recovery.
- Add reliable checkpoints with individual batch results.
- Close critical file-import, CSP, and permission issues.

**Ready when:** large tasks do not block the UI, cancellation actually stops work, and restart can continue from the latest checkpoint.

## Stage 2 — Universal File Engine

- One format-detection and routing mechanism.
- Support PDF, DOCX, DOC, XLSX, XLS, PPTX, PPT, CSV, TSV, TXT, MD, HTML, JSON, EPUB, and images.
- Preserve headings, tables, pages, slides, sheets, formulas, and metadata.
- Detect UTF-8, UTF-16, CP1251, and other required text encodings.
- Align the resolver with the formats actually supported by extractors.
- Provide fallback adapters where the primary parser does not support a format.

**Ready when:** every advertised format has a real-file test, and unsupported input is never presented as successfully read.

## Stage 3 — OCR, Vision, and embedded assets

- Inventory every image in a document.
- Extract images without an artificial four-image limit.
- OCR scanned PDFs and images.
- Analyze charts, diagrams, schemes, screenshots, and illustrations.
- Track page, sheet, slide, or other source location for every image.
- Process in parallel with memory and Ollama control.
- Cache Vision results and retry failed assets.
- Support OCR languages that have installed resources.

**Ready when:** every asset has `processed`, `failed`, or `unsupported` status; no image disappears silently; Vision output is available to later analysis.

## Stage 4 — Large documents and performance

- Use streaming and chunk-based processing where library APIs permit it.
- Eliminate unnecessary full-file RAM copies.
- Index incrementally.
- Apply adaptive chunking by content type.
- Control memory and load.
- Continue large batches automatically rather than silently truncating them.
- Support cancellation, retries, and crash recovery.

**Ready when:** large documents complete without blocking the app, losing ready results, or reporting false completion.

## Stage 5 — Intelligent document work

- Implement full Map-Reduce or hierarchical analysis.
- Retrieve original evidence, not only condensed summaries.
- Use hybrid FTS5 and sqlite-vec retrieval.
- Answer over individual documents and document groups.
- Compare documents and locate contradictions.
- Link answers to pages, tables, sheets, and sources.
- Validate citations and factual coverage.
- Include Vision results correctly in the final answer.

**Ready when:** the AI can answer specific document questions with sources and clearly state when evidence is absent.

## Stage 6 — Tables, calculations, and data work

- Read large XLSX and CSV correctly.
- Preserve cell, row, column, and sheet relationships.
- Handle formulas and calculated results.
- Analyze numerical datasets.
- Use local Python, DuckDB, or another approved tool for complex calculations.
- Run calculations in an isolated environment with limits and permissions.

**Ready when:** the AI can perform verifiable calculations over the data rather than merely paraphrasing a table.

## Stage 7 — Archives and complex file sets

- Recursively inspect archives.
- Account for nested archives and every contained item.
- Process documents and images inside archives.
- Protect against path traversal, symlinks, and archive bombs.
- Apply resource budgets to the entire archive tree.
- Recover fully after interruption.

**Ready when:** an archive is treated as a source set rather than an opaque file.

## Stage 8 — Result generation

- Create DOCX, XLSX, PPTX, and PDF.
- Produce reports, tables, summaries, and analytical documents.
- Validate generated files after generation.
- Provide a workspace for editing code and documents.
- Require user confirmation before applying file changes.

**Ready when:** Sonne can create correct outputs as well as read and analyze files.

## Stage 9 — Final verification and optimization

- Run a large mixed benchmark corpus.
- Test large and damaged files.
- Test restart/resume, cancellation, and reindexing.
- Measure memory, speed, and parallelism.
- Verify offline operation.
- Verify macOS Apple Silicon packaging.
- Verify Windows separately before claiming support.

**Ready when:** every promised capability is confirmed by tests and every limitation is explicitly documented.

## Execution order

The current work starts from the open remediation of F-016 in `PROGRESS.md`, then returns to the remaining Stage 1 acceptance work. Do not skip directly to a later roadmap stage because a partial implementation already exists.
