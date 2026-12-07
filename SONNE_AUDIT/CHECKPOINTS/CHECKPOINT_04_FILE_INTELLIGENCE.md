# CHECKPOINT 04 — File Intelligence System Audit

- Date: 2026-12-07
- Stage: 04 — File Intelligence System
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Audit report: `SONNE_AUDIT/04_FILE_INTELLIGENCE_AUDIT.md`
- Findings register: `SONNE_AUDIT/FINDINGS_REGISTER.md`

## Files and components inspected

- `src/fileReader.ts`: supported type dispatch; OfficeParser/Tesseract configuration; stored attachment reads; AST section extraction; fallback/native chunking; spreadsheet cell/formula inventory; embedded image/chart extraction; archive traversal and extraction; standalone image OCR; document persistence; extraction leases and embedding orchestration.
- `src/documentChunking.ts`: OfficeParser native chunk mapping and section provenance.
- `src/documentBinaryIpc.ts`: SNDA raw binary framing and frontend asset limits.
- `src/officeAssetMapping.ts`: repeated attachment occurrence-to-AST-section mapping.
- `src/attachmentResolver.ts`: historical attachment resolution and extension matching.
- `src/documentSummaries.ts`: Map/Reduce document summary grouping, persisted stages and source-chunk accounting.
- `src/App.tsx`: extraction call path, hybrid retrieval, fallback reads, full-document summary and explicit per-image Vision loop.
- `src-tauri/src/storage/import.rs`: import extension/MIME map and source blob import.
- `src-tauri/src/storage/archive.rs`: archive formats, extraction budgets, path validation, nested archives and archive entry persistence.
- `src-tauri/src/storage/attachments.rs`: exact-version attachment references and bounded reads.
- `src-tauri/src/storage/blobs.rs`: content-addressed blob storage and document asset recovery/cleanup.
- `src-tauri/src/storage/processing.rs`: extraction claims, validation, binary payload decoder, document persistence, asset list/read/Vision description persistence, FTS5 and sqlite-vec retrieval, embedding and summary job commands.
- `package.json`, `package-lock.json`, `public/resources/pdfjs/**`, `public/resources/tesseract/**`: declared parser dependencies and packaged local runtime assets.
- `tests/documentPipeline.test.ts`, `tests/attachmentResolver.test.ts`, `tests/documentSummaryBudget.test.ts`: related tests inspected, not executed.

## Main conclusions

- The file pipeline is implemented across frontend and Rust: exact-version import/read, OfficeParser, local OCR resources, AST and structured chunk extraction, spreadsheet cell/formula inventory, embedded asset extraction, raw binary IPC, transactional document/asset persistence, FTS5, optional embeddings/sqlite-vec, scoped retrieval, Map/Reduce summaries and explicit Vision.
- Local resources are present in the source tree: PDF.js worker/CMaps/WASM, Tesseract worker/core and English/Ukrainian trained data. Actual packaged runtime load was not tested.
- Explicit Vision enumerates persisted image assets and processes them sequentially; no fixed four-image cap was found in the inspected loop. Each successful description is persisted before the next image. Existing asset limits remain 1,000 assets / 16 MiB per asset / 64 MiB aggregate.
- FTS5 remains usable without embeddings. Semantic sqlite-vec retrieval is additive and scoped to the exact attachment/message reference and version.
- Full-document Map/Reduce validates that its final stored part accounts for all source chunks; this verifies pipeline coverage accounting, not factual completeness of generated summaries.
- Archive support is ZIP, TAR, TAR.GZ/TGZ and GZIP, with entry/size/depth/path safety limits; RAR/7z and other listed archive families are not supported.
- Legacy binary `.doc`, `.xls`, `.ppt` are recognized by the natural-language attachment resolver but omitted from the actual extractor dispatch. F-011 is CONFIRMED.
- Native OfficeParser chunk mapping silently stops creating provenance sections after 900 while extraction allows 9,000 and backend validation allows 10,000. Later chunks continue under an ancestor/root section. F-012 is CONFIRMED.

## Findings registered

- F-011 — Legacy binary Office formats are selectable as document types but have no extraction dispatch (P2, CONFIRMED).
- F-012 — OfficeParser chunk-to-section mapper silently caps provenance sections at 900 despite 9,000-section pipeline budget (P2, CONFIRMED).

Detailed evidence, affected files/lines, mechanism, root cause, impact, trigger, recommended direction and acceptance criteria are recorded in `SONNE_AUDIT/04_FILE_INTELLIGENCE_AUDIT.md` and the findings register.

## Tests and commands

- Remote GitHub source inspection only.
- Relevant test sources were read; no test command was executed.
- No TypeScript build, Rust test, Tauri build or package command was run.
- No PDF/Office/spreadsheet/presentation/EPUB/image/archive fixture was processed.
- No Ollama, OCR worker or Vision model was started.
- No RAM/CPU/throughput/OCR accuracy/retrieval relevance benchmark was run.
- No source files, manifests, configuration, database or user data were modified.

## Unverified questions

- Real-world extraction fidelity for each declared format and complex format feature.
- OCR coverage and accuracy on scanned/mixed/rotated Ukrainian-English PDFs and standalone images.
- OfficeParser attachment inventory completeness for all embedded image/chart variants.
- AVIF/HEIC/HEIF decoding and OCR behavior in packaged macOS/Windows WebViews.
- Spreadsheet behavior for hidden sheets, sparse cells, formulas/cached values, merged cells, charts, CSV delimiter/encoding variants.
- Runtime load success for packaged PDF.js/Tesseract resources in production Tauri builds.
- Peak memory for full-file ArrayBuffer reads and archive entry materialization.
- User-visible warning behavior for asset and archive partial extraction.
- FTS5/vector relevance and source citation fidelity.
- Whether the product requirement accepts current 1,000 asset / 64 MiB per-document caps.
- Whether summaries preserve all critical facts, numeric values and table relationships under real model output.

## Next stage

Stage 5 — Database and Storage.

## Exact continuation instruction

Continue from this checkpoint and `SONNE_AUDIT/04_FILE_INTELLIGENCE_AUDIT.md`. Audit the database/storage layer at pinned source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e`: inspect all schema definitions and migrations, foreign keys, indexes, FTS5 virtual table/triggers, sqlite-vec table and vector synchronization, blob CAS and SHA-256 invariants, attachment versions/references, document sections/chunks/assets, archive entries, extraction/embedding/summary jobs, task/evidence tables where they share storage, transaction boundaries, journal/recovery, deletion/cleanup and backward compatibility. Trace every insert/update/delete path that can desynchronize canonical rows, FTS, vector rows or blob references. Inspect startup recovery and tests for crash/interrupted operations, then identify race windows and lock/worker interactions. Revalidate existing F-011/F-012 only if storage behavior changes their scope. Add only evidence-backed findings using next unique IDs, update `SONNE_AUDIT/FINDINGS_REGISTER.md`, create `SONNE_AUDIT/05_DATABASE_STORAGE_AUDIT.md` and `SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_05_DATABASE_STORAGE.md`. Keep all writes exclusively in `SONNE_AUDIT/` on `audit/sonne-full-project-audit`. Do not modify source, dependencies, configs or user data; do not run migrations or destructive commands.