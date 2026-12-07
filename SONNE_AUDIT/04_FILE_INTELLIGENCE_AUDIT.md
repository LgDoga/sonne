# SONNE — File Intelligence System Audit

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Scope: frontend attachment type detection and import-to-extraction path; stored attachment reads; OfficeParser parsing and chunking; Tesseract OCR; embedded asset extraction and persistence; archive traversal; spreadsheet cell inventory; document chunking; SQLite FTS5/sqlite-vec retrieval; document context and Map/Reduce summaries; explicit Vision analysis and persistence.
- Evidence method: GitHub remote source inspection at the pinned source SHA. Relevant tests were read but not executed. No actual document fixtures, Tauri runtime, Ollama model, OCR worker, or database was run in this audit stage.

## 1. Executive assessment

Sonne has a substantial, connected File Intelligence implementation rather than a simple "read file as text" helper. The inspected path covers attachment version reads, OfficeParser AST parsing, structured chunk extraction, spreadsheet cell/formula inventory, image/chart asset extraction, local OCR, raw-binary asset IPC, durable blob storage, document processing leases, full-text indexing, optional semantic indexing, scoped hybrid retrieval, document summaries, archive indexing and explicit on-demand Vision.

The architecture preserves important provenance and security properties:
- Stored file reads are scoped to an exact chat/reference/immutable attachment version.
- Large stored attachments and archive entries are transferred in bounded 4 MiB IPC reads.
- OfficeParser remote assets are disabled and parser resources are referenced from local application resources.
- OCR uses locally packaged Tesseract worker/core and English/Ukrainian trained data.
- Image/chart bytes are sent in a framed raw-binary IPC payload rather than JSON Base64, with explicit per-asset and aggregate limits.
- Rust validates document structure, metadata, chunk sizes, asset types and payload lengths before persistence.
- Asset bytes are stored in the content-addressed blob store and linked to document assets in the document transaction.
- Document processing and embedding use leases, heartbeats and recovery.
- FTS5 retrieval is available independently of semantic embeddings; sqlite-vec search is additive and scoped to authorized attachment references.
- Explicit Vision enumerates all persisted image assets and processes them sequentially; no fixed four-image cap was found in the inspected path. Each successful description is persisted before moving to the next image, so the operation can resume from cached descriptions.

Two confirmed issues were registered:
1. The conversational attachment resolver recognizes legacy `.doc`, `.xls`, and `.ppt` as Word/spreadsheet/presentation types, but the actual extractor dispatch does not support those extensions. Direct extraction rejects them, and archive traversal skips them as unsupported.
2. The OfficeParser chunk-to-section mapper silently stops creating provenance sections at 900 while the extraction pipeline budget is 9,000 and backend validation accepts 10,000. Later chunks continue to be indexed but can be attached to an ancestor/root section, losing their intended page/sheet/slide/heading association.

This stage is a static code audit, not proof of format fidelity across real-world files. The exact parser behavior for each format, OCR quality, embedded asset completeness, and search relevance still require fixture-based tests and runtime measurements.

## 2. End-to-end pipeline traced

### 2.1 Import and immutable source identity

The backend import layer validates regular files, batch count and size, writes source bytes into content-addressed blob storage, journals import progress, and creates attachment version/reference rows. The file-processing frontend receives an immutable attachment identity: chat ID, reference ID, attachment version ID and version number. `loadStoredAttachment` reads the exact attachment in chunks of at most 4 MiB through `read_attachment_chunk`, validates every returned ArrayBuffer and verifies the final byte count equals the recorded original size.

This prevents an extraction request from silently reading a different version that happens to have the same filename.

### 2.2 Type detection and extraction dispatch

`src/fileReader.ts` determines the parser path from the filename extension:
- Plain-text extensions use `File.text()`.
- PDF, modern Office/OpenDocument formats, CSV/TSV and EPUB use OfficeParser.
- Image extensions use Tesseract OCR.
- Archive files are recognized separately and traversed by the archive extraction pipeline.

The extension inventory includes a broad set of source/code/text formats (TXT, Markdown, JSON/JSONC, HTML, CSS/JS/TS, common programming languages, SQL, XML, YAML, TOML, shell files, SVG and others). This is plain text ingestion, not semantic parsing of each programming or markup language.

The OfficeParser dispatch includes:
- PDF: `pdf`
- Word-like: `docx`, `docm`, `odt`, `rtf`
- Spreadsheet: `xlsx`, `xlsm`, `ods`, `csv`, `tsv` (TSV is passed to OfficeParser as CSV)
- Presentation: `pptx`, `pptm`, `odp`
- EPUB: `epub`

Legacy binary `.doc`, `.xls`, and `.ppt` are not in the actual `FILE_TYPES` map. The separate attachment resolver does recognize them in its natural-language file-type matching, which is the mismatch registered as F-011.

### 2.3 OfficeParser parsing and structure

Both the simple read path and persistent extraction path call `OfficeParser.parseOffice` with:
- `abortSignal`;
- `allowRemoteAssets: false`;
- local PDF.js worker, CMaps and decoder paths;
- `ocr: true`;
- `extractAttachments: true`;
- Tesseract OCR language `eng+ukr`;
- local Tesseract worker/core/language paths;
- explicit worker-load, recognition and auto-termination timeouts;
- layout preservation.

The persistent path requests Markdown output with `includeImages: "ocr-text-only"` and separately requests OfficeParser native chunks using document-structure strategy, format-specific `splitBy`, row-based table splitting, metadata and start offsets. If native chunks are missing or chunk conversion fails, it falls back to character/paragraph boundary splitting of the Markdown text. Parser and conversion warnings are retained in document metadata.

AST sections are separately collected with a 9,000-section traversal cap and depth cap 32. Native OfficeParser chunks are mapped into page/sheet/slide/heading section records by `mapOfficeChunksToIndex`. The latter has a lower, independent 900-section cap; see F-012.

### 2.4 Spreadsheet-specific inventory

For XLSX/XLSM/ODS/CSV/TSV, the frontend traverses OfficeParser AST cells and emits searchable chunks containing:
- sheet name;
- cell address where row/column coordinates are available;
- displayed/cached value;
- formula;
- number format;
- value type metadata.

It also emits a per-sheet used-range summary. The inventory is explicitly bounded to 100,000 cell chunks and 12 MiB of generated cell text, and records warnings when truncated or when cells lack coordinates. This is useful supplemental cell-level search data; it does not prove preservation of every spreadsheet semantic (for example, formatting, merged cells, charts, external links, named ranges, calculation engine behavior or all formula dependencies).

### 2.5 Embedded images and charts

OfficeParser attachments of type image/chart are decoded from Base64 into binary assets. The extraction code retains filename, MIME type, alt/description text, OCR text, chart data and an AST section association when resolvable. It validates Base64 syntax, asset size, metadata size, count and aggregate bytes.

Current frontend extraction budgets:
- maximum 1,000 assets;
- maximum 16 MiB per asset;
- maximum 64 MiB aggregate document asset bytes;
- bounded warning collection.

The backend independently enforces the same per-asset, count and aggregate size constraints. If the extractor sees more assets or bytes than the storage contract accepts, it reports omissions rather than claiming all assets were persisted. This is a deliberate resource limit, not automatically a defect; however, a product requirement of "all images regardless of total size/count" would need a different staged/streamed asset storage design and must be assessed separately from the current bounded contract.

Image assets are also represented as searchable chunks from filename, alt text, OCR text and chart data. Vision descriptions are added later as separate persisted searchable chunks.

### 2.6 Standalone images and OCR

Standalone image files are passed to Tesseract.js with English and Ukrainian trained data. The OCR worker is loaded from packaged local resources, has a 30-second load timeout and a 60-second recognition timeout, and is terminated in the cleanup path. OCR text is retained even if the original image exceeds the 16 MiB document-asset limit; in that case the source image is not stored as a document asset and an explicit warning is recorded.

For embedded Office images, OfficeParser is configured for OCR and its attachment metadata can carry `ocrText`. The standalone Tesseract path is explicit and visible in the source; the actual OCR quality and exact coverage of all OfficeParser embedded image cases need fixture/runtime verification.

### 2.7 Raw binary IPC and durable asset storage

`documentBinaryIpc.ts` builds an `SNDA` frame:
- 8-byte prefix containing magic and header length;
- JSON metadata header without raw asset bytes;
- concatenated binary asset payloads.

The frontend validates at most 1,000 assets, 16 MiB per asset and 64 MiB aggregate bytes. Rust checks the signature, header length, asset count correspondence, each asset length, aggregate body length and exact trailing payload length before restoring bytes.

The Rust persistence path opens a worker Storage connection and runs the save operation on `spawn_blocking`. It verifies that the processing lease and source blob identity are still valid. It stores assets as blobs, writes the document metadata, sections, chunks and asset references transactionally, and journals the asset batch so orphaned newly stored blobs can be cleaned during rollback/recovery. Invalid or over-budget assets are skipped with bounded diagnostics rather than invalidating otherwise valid document text.

### 2.8 Chunking and extraction bounds

The fallback text splitter targets approximately 800 tokens with 120-token overlap, using a conservative three-characters-per-token estimate and preferring paragraph/line/sentence/whitespace boundaries. Native OfficeParser chunks use a maximum size based on the same target. The pipeline caps document sections at 9,000, chunks at 50,000 and extracted chunk text at 32 MiB; backend validation independently allows up to 10,000 sections, 50,000 chunks, 32 MiB total text and 256 KiB per chunk.

These are explicit engineering limits. They are not evidence of an arbitrary four-image limit or a silent file-count truncation: the relevant asset and archive caps produce warning metadata. The 900-section mapping cap is the exception because it silently degrades section provenance.

### 2.9 Archive indexing

Backend archive indexing supports ZIP, TAR, TAR.GZ/TGZ and GZIP. It does not claim RAR/7z/BZip2/XZ/Zstandard/LZ4/LZMA support. Archive traversal enforces:
- 10,000 entries;
- 1 GiB total extracted bytes;
- 512 MiB per entry;
- nested archive depth 32;
- path traversal rejection;
- ZIP encrypted-entry and symlink rejection;
- TAR symlink/hard-link/special-entry rejection;
- bounded extraction into temporary files and blob storage.

The frontend then reads completed archive entries in 4 MiB chunks and extracts supported text, Office, image and EPUB formats using the same extraction functions. Archive indexing has its own 30 MiB text, 9,000 section and 48,000 chunk budgets and stores diagnostics for skipped/failed entries. An unsupported or failed entry is not silently represented as successfully extracted.

### 2.10 FTS5, embeddings and hybrid retrieval

After extraction is durably saved, a background embedding job is started. It is serialized through a one-at-a-time stored-extraction queue and uses the local Ollama embedding model `nomic-embed-text:latest`, 768 dimensions, batch requests and a renewable database claim. The backend validates vector dimension and finite values, chunk ownership and job lease. The embedding job can be retried independently of extraction.

FTS5 remains available when embeddings are not yet present or the local embedding model is unavailable. Search validates the exact chat/message/attachment reference/version scope, builds a bounded OR query from up to 32 terms, retrieves lexical candidates with BM25, optionally adds sqlite-vec KNN candidates, and combines rankings with reciprocal-rank fusion. The final result count is clamped to 1–50; the frontend currently asks for 12 results for targeted attachment questions.

The semantic embedding is optional/additive; it is not a prerequisite for text extraction or lexical search.

### 2.11 AI context and complete-document summaries

For current attachments, App.tsx waits for extraction of all selected attachments and refuses to start analysis when one of those extraction operations failed. Targeted questions use scoped hybrid retrieval; if a document has no search hits, the frontend attempts exact-version document context and then a direct exact-version local read. The direct read is bounded by the frontend fallback budget, and the backend document-context API defaults to 2 MiB with an 8 MiB maximum and returns a `truncated` flag.

Full-document summary requests use the persisted chunk list and a Map/Reduce process. The summary code groups chunks by estimated actual prompt budget rather than only fixed counts, stores intermediate stages, validates source chunk coverage and refuses to finalize unless the final part accounts for all source chunks. This provides a more complete path than simply concatenating a truncated context response. A real model output can still omit or distort source details; semantic completeness requires benchmark/fixture evaluation.

Historical attachment retrieval is scoped to the exact prior user message and immutable attachment version. The resolver's ordinary shortlist is eight, but explicit "all previous files" requests bypass that default; the App layer checks omitted counts before full-document analysis.

### 2.12 Explicit Vision analysis

App.tsx enumerates persisted image assets for the exact selected attachment references, deduplicates by asset ID, then processes the resulting list sequentially. Cached descriptions are reused only when the Vision prompt version matches. Otherwise it reads the exact binary asset, calls the local Gemma Vision helper, persists the description and creates a searchable chunk before proceeding to the next image. Failures are counted and reported; the prompt context explicitly warns when analysis is partial or no images were found.

No hard four-image cap was found in this explicit Vision loop. This conclusion is limited to the inspected source path: the number of assets is already bounded by extraction/storage (1,000 assets and 64 MiB aggregate), and Vision throughput/runtime on real documents was not measured. The Vision helper's model routing and image resize/encoding details are deferred to Stage 6.

## 3. Format support matrix

| Format / family | Actual path in source | Audit assessment |
|---|---|---|
| PDF | OfficeParser + local PDF.js resources + OCR option + page-oriented chunks | Implemented; real text/scanned/hybrid PDF fixture coverage NOT VERIFIED |
| DOCX / DOCM | OfficeParser document path | Implemented; fidelity of tracked changes, fields, embedded objects and complex layouts NOT VERIFIED |
| ODT / RTF | OfficeParser document path | Implemented; format fidelity NOT VERIFIED |
| DOC (legacy binary) | Resolver recognizes type; extractor dispatch has no `doc` entry | Unsupported by current extractor; F-011 |
| XLSX / XLSM | OfficeParser + cell/formula inventory + sheet chunks | Implemented with bounded supplemental cell inventory; fidelity for workbook features NOT VERIFIED |
| ODS | OfficeParser + cell inventory | Implemented; fidelity NOT VERIFIED |
| XLS (legacy binary) | Resolver recognizes type; extractor dispatch has no `xls` entry | Unsupported by current extractor; F-011 |
| CSV / TSV | OfficeParser CSV path; TSV is passed as CSV; cell inventory | Implemented; delimiter/encoding/quoted multiline edge cases NOT VERIFIED |
| PPTX / PPTM | OfficeParser + slide-oriented chunks | Implemented; notes, masters and embedded objects fidelity NOT VERIFIED |
| ODP | OfficeParser presentation path | Implemented; fidelity NOT VERIFIED |
| PPT (legacy binary) | Resolver recognizes type; extractor dispatch has no `ppt` entry | Unsupported by current extractor; F-011 |
| EPUB | OfficeParser EPUB path and chapter-oriented section normalization | Implemented; navigation/footnote/image fidelity NOT VERIFIED |
| TXT / MD / JSON / HTML / source code | Plain `File.text()` extraction and fallback chunking | Text ingestion implemented; no language-aware parsing or HTML DOM extraction |
| PNG / JPG / JPEG / WEBP / GIF / BMP / TIFF | Tesseract standalone OCR; embedded images retained as assets when parser exposes them | Implemented with asset size limits; image decoding/animated formats NOT VERIFIED |
| AVIF / HEIC / HEIF | Included in image extension inventory and import MIME mapping | Dispatch exists, but WebView decode/Tesseract compatibility NOT VERIFIED |
| ZIP | Rust ZIP parser, nested traversal, frontend content extraction | Implemented with entry/size/depth limits |
| TAR | Rust TAR parser, nested traversal, frontend content extraction | Implemented with entry/size/depth limits |
| TAR.GZ / TGZ | GZIP/TAR archive path | Implemented; nested combinations need fixtures |
| GZIP (.gz) | Single decompressed entry path | Implemented; not a general multi-entry archive |
| RAR / 7z / BZip2 / XZ / Zstandard / LZ4 / LZMA | Explicitly excluded from supported archive classifier/backend extension support | Unsupported; explicit rejection/diagnostics intended |

## 4. Main strengths

1. **Exact attachment identity:** extraction, context reads, asset reads and retrieval are tied to chat/reference/version identities rather than filename matching.
2. **Offline resource strategy:** PDF.js and Tesseract resources are packaged under `public/resources`; OfficeParser remote assets are disabled; OCR uses local eng/ukr trained data.
3. **Durable binary asset path:** raw bytes avoid Base64 expansion at the IPC boundary and are persisted through the content-addressed blob store.
4. **Transactional document replacement:** previous sections/chunks/assets/vectors are replaced under the document transaction, with a storage journal for asset blobs and rollback cleanup.
5. **Explicit partial-result diagnostics:** parser, asset, spreadsheet and archive warnings are carried into metadata or persisted records.
6. **Search resilience:** FTS5 is independent of the optional embedding model; vector retrieval is scoped to authorized attachment versions.
7. **Vision completeness intent:** explicit Vision iterates every returned image asset and persists each result immediately, with cached resume behavior.
8. **Full-document summary accounting:** Map/Reduce validates the number of source chunks represented in each stage and final output.

## 5. Confirmed findings

### F-011 — Legacy binary Office formats are selectable as document types but have no extraction dispatch

- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence:** `src/attachmentResolver.ts:62–66`; `src/fileReader.ts:84–103`, `112–120`, `132–136`, `1324–1330`.
- **Mechanism:** natural-language type matching includes DOC/XLS/PPT, but `FILE_TYPES` has no matching dispatch entries. Direct file extraction rejects them and archive indexing skips them.
- **Root cause:** separate type inventories are inconsistent.
- **Impact:** legacy Office files cannot be extracted/indexed despite resolver recognition.
- **Fix direction:** either verify and add offline parser support with real fixtures, or stop treating the extensions as supported and provide explicit diagnostics.
- **Acceptance criteria:** all declared supported formats pass direct and archive fixture tests; unsupported formats fail explicitly.
- **Related stages:** 11, 12 and 13.

### F-012 — OfficeParser chunk-to-section mapper silently caps provenance sections at 900 despite 9,000-section pipeline budget

- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence:** `src/documentChunking.ts:5`, `20–31`, `43–67`; `src/fileReader.ts:277`, `1540–1644`; backend limits `src-tauri/src/storage/processing.rs:19–20`.
- **Mechanism:** when the mapper reaches 900 section records, it returns the current parent key but continues appending chunks. Later chunks therefore lose their intended page/sheet/slide/heading section association without a truncation warning.
- **Root cause:** local mapping cap is not aligned with extraction/backend section budgets and the cap path has no diagnostic.
- **Impact:** text can remain searchable while source provenance becomes flattened or inaccurate for later regions in large structured documents.
- **Fix direction:** align the limits or persist an explicit provenance-truncated warning/fallback mapping; add a >900-section test.
- **Acceptance criteria:** large-document section provenance is retained within a documented limit or its loss is explicitly represented and visible; no silent flattening.
- **Related stages:** 5, 8, 11 and 13.

## 6. Additional review leads (not promoted to findings)

1. **Large source ArrayBuffer copies:** persistent Office extraction calls `file.arrayBuffer()` and then constructs a `Uint8Array`; archive entry extraction first reads the full entry into a `File` and then into an ArrayBuffer. Peak memory under large Office/archive files needs measurement. This is a performance lead, not a measured memory defect.
2. **Plain text size amplification:** source text can be read in full with `File.text()` before later chunk/document limits apply. Determine peak memory and UX behavior near the 512 MiB import ceiling in Stage 9.
3. **AST section traversal cap:** `collectAstSections` stops at 9,000 sections/depth 32. The source inventory catches some page/sheet/slide mismatches, but not every possible AST node/provenance loss. Test generated large/irregular ASTs.
4. **OfficeParser version behavior:** the code assumes the pinned 8.9.x API for AST shape, `to("chunks")`, attachment Base64 data and OCR fields. Dependency audit and real fixtures are required before asserting compatibility across all format variants.
5. **AVIF/HEIC/HEIF:** extension routing exists, but the actual WebView decoder/Tesseract input compatibility has not been verified on macOS and Windows.
6. **PDF OCR coverage:** OfficeParser is configured with OCR and local Tesseract paths, but no real scanned PDF, mixed text/image PDF, rotated page or multilingual fixture was executed in this stage.
7. **Spreadsheet completeness:** cell inventory has explicit 100,000-cell/12 MiB limits and depends on OfficeParser AST metadata. Validate hidden sheets, sparse cells, formulas, cached values, merged ranges, dates, chart data, CSV delimiters and encodings.
8. **Asset retention limits:** extraction/storage intentionally limits a document to 1,000 assets / 64 MiB aggregate and 16 MiB per asset. The current code records warnings; product acceptance of this bounded behavior must be checked against the requirement for all document images.
9. **Archive frontend aggregate budgets:** the frontend limits extracted archive text to 30 MiB, sections to 9,000 and chunks to 48,000. It stops processing subsequent files after a budget is reached and adds warnings. Verify warning visibility in the final UI and ensure no consumer mistakes partial indexing for full archive coverage.
10. **Vision helper:** the explicit loop processes all enumerated images, but the actual model request, image resizing, model fallback behavior, timeout, and image input semantics require Stage 6 and real runtime tests.
11. **Retrieval relevance:** the SQL implements scoped BM25 plus optional sqlite-vec reciprocal-rank fusion, but no relevance benchmark was executed. Verify multilingual Ukrainian/English queries, exact values, table cells and image OCR/vision chunks in Stage 11.
12. **Citation fidelity:** search results carry file name, immutable version, chunk ordinal/type and section title. The full mapping from these records into the final user-visible citations/source UI must be traced in Stage 13.
13. **Summary fidelity:** source chunk coverage accounting proves all chunks are fed through Map/Reduce groups, not that generated summaries preserve every factual detail. Add evidence-retention and numeric/table consistency benchmarks.
14. **Error visibility:** extraction stores parser and asset warnings in metadata, but user-visible surfacing of all warning categories is not established by this stage. Check preview and attachment UI in Stage 13.
15. **Test fixtures:** repository has helper tests for chunk provenance, binary IPC, asset section occurrence mapping, queue cancellation and attachment resolution, but no checked-in representative Office/PDF/image/archive fixture corpus was found in the inspected tree. Test coverage should be expanded before claiming format completeness.

## 7. Tests and evidence reviewed

Relevant checked-in tests inspected (not executed):
- `tests/documentPipeline.test.ts`: OfficeParser chunk provenance mapping, binary asset IPC framing/limits, repeated attachment occurrence mapping, extraction queue cancellation and shared-operation behavior.
- `tests/attachmentResolver.test.ts`: historical attachment ownership, type matching, ambiguity, all-file selection and explicit full-comparison intent.
- `tests/documentSummaryBudget.test.ts`: summary token-budget helpers.
- Rust tests embedded in `src-tauri/src/storage/processing.rs`: binary document payload validation and raw asset byte restoration; further processing/storage tests are in the same module.
- Archive path/budget and ZIP/TAR safety tests are located in archive/storage test modules; they were not run in this stage.

No test/build/typecheck or runtime execution was performed. Test source inspection does not establish passing tests at the audited commit.

## 8. Verification limits

- All source evidence is pinned to `01672a87985bb4b9a932060cfa4ce68e39a19f9e`; audit documentation is committed separately.
- No source, dependency, configuration or user-data files were modified.
- No npm tests, TypeScript build, Rust tests, Tauri build or packaging command was run.
- No Ollama model was called; no local Vision request was made.
- No PDF, DOCX, XLSX, PPTX, EPUB, image or archive fixture was processed.
- No measured OCR accuracy, extraction fidelity, peak RAM, throughput or retrieval relevance is claimed.
- The source tree includes packaged PDF.js worker/CMaps/WASM resources and Tesseract worker/core plus English and Ukrainian trained data. Runtime load success in a packaged Tauri build remains NOT VERIFIED.
- Format support labels describe code dispatch, not guaranteed fidelity for every feature inside a format.

## 9. Stage 4 conclusion

The File Intelligence subsystem is architecturally substantial and has explicit local/offline processing paths, bounded IPC, transactional persistence, structured indexing, scoped retrieval and resumable Vision metadata. It should not be rewritten based on this static review. The immediate confirmed defects are narrower: the legacy Office extension dispatch mismatch (F-011) and silent section-provenance degradation after 900 mapped sections (F-012).

The most important remaining validation work is fixture-driven: prove extraction fidelity for each claimed format, verify all expected embedded images and spreadsheet cells are exposed by OfficeParser, test OCR with scanned Ukrainian/English PDFs and images, validate archive nesting/budget behavior, and measure memory/latency on large documents. Search and Map/Reduce need content-quality benchmarks, not just unit tests.

Stage 4 is complete at static source-inspection level for the scope described above. Next: **Stage 5 — Database and Storage**, with focus on schema/migrations, foreign-key and index integrity, FTS5 triggers, sqlite-vec synchronization, document assets, archive entries, extraction/embedding/summary jobs, journal recovery, cleanup and concurrent access. Revalidate F-011/F-012 only if later cross-system evidence changes their scope.
