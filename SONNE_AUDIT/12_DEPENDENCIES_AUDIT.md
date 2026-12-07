# 12 — Dependencies & Libraries Audit

- Date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Audit branch HEAD before this stage: `04a2449e24839c63c259a43a97fd9f0e2426525b`
- Scope: root and Agent Runtime package manifests/lockfiles; Rust Cargo manifest/lockfile; actual imports and call sites across frontend, Agent Runtime and Rust storage; vendored OCR/PDF assets; official package documentation, licenses and upstream issue/release information.
- Method: read-only GitHub source inspection plus public upstream documentation/release/license research. No install, dependency update, build, test, benchmark or runtime model request was performed.

## 1. Executive summary

The current dependency choices are broadly appropriate for Sonne's local-first architecture. The core document path is built around OfficeParser with locally supplied PDF.js and Tesseract assets; the AI path uses the official Ollama JavaScript client and a custom OpenAI-compatible provider pointing to the local Ollama endpoint; the Rust storage path embeds SQLite and sqlite-vec; and Agent Runtime uses Mastra with a file-backed LibSQL store.

No wholesale parser, database, AI SDK or desktop-framework replacement is justified by the inspected evidence.

Two actionable findings were registered:

- **F-030 (P3, CONFIRMED):** Mammoth is a direct root dependency but no import or call was found in the inspected application runtime source. OfficeParser already handles the DOCX path.
- **F-031 (P2, PROVISIONAL):** sqlite-vec 0.1.9 has an upstream open numerical issue for cosine distance with very small but finite float32 vectors. Sonne rejects non-finite embeddings, but does not enforce a lower bound on vector norm. Whether the configured Ollama embedding model can produce vectors in the affected range has not been measured.

Dependency versions below are lockfile-resolved versions at the pinned source SHA, not claims about the latest available versions.

## 2. Dependency inventory and recommendations

| Dependency | Declared / resolved version | License recorded in package metadata or upstream | Actual use | Recommendation |
|---|---:|---|---|---|
| OfficeParser | `^8.9.0` / 8.9.0 | MIT | Main Office/PDF/EPUB parser, AST, structured chunks, attachments and OCR integration | **KEEP** |
| Mammoth | `^1.13.0` / 1.13.0 | BSD-2-Clause | No runtime import/call found | **REMOVE** |
| pdfjs-dist | `^6.5.438` / 6.5.438 | Apache-2.0 | Exact OfficeParser dependency; local worker/CMap/WASM assets supplied to parser | **FIX INTEGRATION** |
| Tesseract.js | `7.0.0` / 7.0.0 | Apache-2.0 | Direct `createWorker` OCR for images and OfficeParser OCR | **KEEP** |
| tesseract.js-core | `7.0.0` / 7.0.0 | Apache-2.0 | Version pin corresponding to vendored WASM/core assets; no direct source import | **KEEP** |
| Ollama JS | `^0.6.4` / 0.6.4 | MIT | Browser client for chat streaming, embeddings and Vision; abortable fetch | **KEEP** |
| @mastra/core | 1.86.0 | Apache-2.0, with EE-directory carve-outs | Mastra runtime, Agents, tools and durable workflows | **KEEP** |
| @mastra/libsql | 1.32.0 | Apache-2.0 | File-backed Mastra workflow/runtime storage | **KEEP** |
| @ai-sdk/openai-compatible | 3.0.96 | Apache-2.0 | Custom provider targeting local Ollama OpenAI-compatible endpoint | **KEEP** |
| Zod | 4.6.7 | MIT | Agent protocol, workflow, task-plan and tool validation | **KEEP** |
| Tauri JS API | 2.12.5 | Apache-2.0 OR MIT | Frontend IPC and WebView APIs | **KEEP** |
| Tauri Rust | 2.12.7 | MIT OR Apache-2.0 | Desktop runtime, IPC, application lifecycle | **KEEP** |
| Tauri CLI | 2.12.6 | Apache-2.0 OR MIT | Development/build CLI | **KEEP** |
| Tauri opener plugin | 2.7.3 | MIT OR Apache-2.0 | Rust plugin is registered in the Tauri builder | **KEEP / REVALIDATE JS CALL SITES** |
| rusqlite | 0.43.0 | MIT | Canonical SQLite storage, migrations and queries; `bundled` feature | **KEEP** |
| sqlite-vec | exactly 0.1.9 | MIT OR Apache-2.0 | Embedded vector extension and cosine KNN retrieval | **KEEP WITH GUARDRAILS** |
| zip | 9.8.2 | See crate metadata at pinned release | ZIP archive reading | **KEEP** |
| tar | 0.4.46 | See crate metadata at pinned release | TAR archive reading | **KEEP** |
| flate2 | 1.1.11 | See crate metadata at pinned release | GZIP decompression | **KEEP** |
| React / React DOM | 19.3.1 / 19.3.1 | MIT | Frontend runtime | **KEEP** |
| Vite | 8.3.8 | MIT | Frontend dev server and bundler | **KEEP** |
| TypeScript | 6.0.3 | Apache-2.0 | Static type checking and Agent Runtime compilation | **KEEP** |
| PrismJS | 1.30.0 | MIT | Code syntax highlighting; languages dynamically loaded in App.tsx | **KEEP** |

The three dependency manifests are separate: root `package.json`, `agent-runtime/package.json` and `src-tauri/Cargo.toml`. Their committed lockfiles resolve root npm, Agent Runtime npm and Rust dependencies independently.

## 3. OfficeParser, Mammoth and document parsing

### OfficeParser — KEEP

**Repository evidence**
- Root manifest resolves OfficeParser 8.9.0.
- `src/fileReader.ts:4` imports `OfficeParser`.
- `src/fileReader.ts:132` calls `OfficeParser.parseOffice` for the initial read path.
- The stored-attachment pipeline also calls `OfficeParser.parseOffice` around line 1530 and consumes AST/chunk/asset structures later in the same module.
- Parser options explicitly set `allowRemoteAssets: false`, local PDF worker/CMap/WASM paths, OCR enabled, attachment extraction enabled, and local Tesseract worker/core/language paths.
- The configured OCR languages are `eng+ukr`.
- `src/documentChunking.ts` preserves OfficeParser section provenance.
- The extractor identity includes the OfficeParser and Tesseract versions.

**Assessment**
OfficeParser is the right central parser for the current multi-format document pipeline. It already covers the parser boundary Sonne needs: structured Office content, PDF parsing, EPUB and OCR/embedded assets. The source uses its AST and structured chunk APIs rather than treating it as a plain text converter only.

The v8.9.0 upstream release notes include macro-enabled Office formats and a PDF.js 6.5.438 worker compatibility change. This matches the locked PDF.js version. The application still only supports the extensions explicitly accepted by `getFileType`; a parser's theoretical format support does not automatically make every format available through Sonne's import UX.

**Offline/privacy**
The application passes local worker/core/language paths and disables remote assets. The repository contains local PDF.js worker, CMaps and WASM files, Tesseract worker/core WASM files, and English/Ukrainian traineddata. This is strong source evidence for a self-contained offline parsing design. It is not a runtime proof that every parser branch avoids network access; an offline runtime test remains required.

**Limitations / NOT VERIFIED**
- No fresh OfficeParser compatibility fixture suite was executed.
- No performance benchmark or memory profile was run.
- No independent checksum/version audit was performed for every vendored PDF.js/Tesseract asset.
- Exact fidelity for legacy binary `.doc`, `.xls` and `.ppt` is not established by the current extension allowlist; do not infer support from DOCX/XLSX/PPTX support.
- Parser output fidelity for all macro-enabled, encrypted, malformed and uncommon Office features requires fixtures.

### Mammoth — REMOVE

**Repository evidence**
- Root manifest declares Mammoth 1.13.0.
- A scan of the application runtime TypeScript/JavaScript source found no Mammoth import or invocation.
- The active DOCX path is routed through OfficeParser.
- No second DOCX parsing adapter or feature path requiring Mammoth was identified.

**Assessment**
Mammoth is a DOCX-to-HTML converter, not a general Office parser. It duplicates a format already handled by the central OfficeParser path and currently adds dependency surface without an observed runtime role. Its upstream README explicitly warns that it does not sanitize source documents and that crafted input may cause pathological CPU/memory use. Those risks are not currently a demonstrated Sonne vulnerability because the application does not appear to invoke Mammoth.

**Recommendation**
Remove the unused direct dependency in a future implementation stage after a final repository-wide reference check, then regenerate the root lockfile and run clean install/build/tests. Do not introduce Mammoth as a second DOCX pipeline unless a concrete OfficeParser fidelity gap is reproduced with fixtures.

This is registered as **F-030**.

## 4. PDF.js and vendored PDF assets — FIX INTEGRATION

**Repository evidence**
- Root lock resolves `pdfjs-dist@6.5.438`.
- OfficeParser 8.9.0 itself declares `pdfjs-dist: 6.5.438` as a dependency.
- No direct `pdfjs-dist` import was found in the inspected app runtime source.
- `src/fileReader.ts` configures PDF.js worker, CMap and decoder paths under `/resources/pdfjs/`.
- The repository contains `pdf.worker.min.mjs`, CMaps and WASM decoder assets.

**Assessment**
The explicit root dependency appears to be a compatibility/version pin for the locally vendored worker assets rather than an imported application API. The exact match with OfficeParser's PDF.js dependency is sensible and avoids a parser/worker version mismatch.

**Recommendation**
Keep the current version alignment. Add a later asset-provenance/checksum verification step that proves the committed worker/CMap/WASM files correspond to the locked PDF.js version. If the explicit dependency is retained solely as an asset pin, document that purpose; otherwise remove it only after proving no packaging or asset-generation workflow relies on it. Do not independently upgrade PDF.js beyond OfficeParser's tested version.

## 5. Tesseract.js and OCR assets — KEEP

**Repository evidence**
- Root lock resolves Tesseract.js and Tesseract.js Core 7.0.0.
- `src/fileReader.ts:5` imports `createWorker`.
- Direct image OCR creates a worker with `eng+ukr` and explicit local worker/core/language paths.
- OfficeParser OCR is enabled with local worker/core/lang paths and explicit OCR timeouts.
- The repository contains the worker script, multiple WASM core variants and English/Ukrainian traineddata.

**Assessment**
Tesseract.js is a reasonable offline OCR engine for Sonne. The app does not rely on the library's default CDN asset locations in the inspected OCR paths. The core package's exact version pin is useful because the worker and WASM core must remain compatible.

Tesseract.js is an OCR engine, not a document-layout reconstruction system by itself. Layout, page association, table semantics and asset provenance must continue to be handled by OfficeParser and Sonne's document model.

**Limitations / NOT VERIFIED**
- No OCR quality benchmark on Ukrainian/English mixed documents was executed.
- No Apple Silicon/Windows native packaged run was performed.
- No fixture-based comparison of low-resolution, rotated, multi-column or noisy scans was performed.
- No asset checksum comparison against the npm tarball was performed.

## 6. Ollama JavaScript client — KEEP

**Repository evidence**
- Root lock resolves `ollama@0.6.4`.
- `src/ollamaClient.ts` imports from `ollama/browser`.
- Chat, Vision and embedding calls use the same client package.
- The client is instantiated with a custom abort-aware fetch implementation.
- Chat returns the package's abortable async iterator; the app owns request cancellation and cleanup.
- Embedding uses `client.embed` with `truncate: false`.
- Ollama host is configured as loopback `127.0.0.1:11434`.

**Assessment**
Using the official client is preferable to duplicating Ollama's HTTP protocol, stream framing and typed request models. The browser entry point is appropriate for the WebView, and the custom fetch seam allows Sonne to bind transport cancellation and timeouts to its operation lifecycle.

The package is not inherently cloud-only: the same client can address a local Ollama host. The application code reviewed points at loopback rather than Ollama Cloud.

**Recommendation**
KEEP. Preserve one central Ollama client boundary. Any later update must re-run stream abort, reader cleanup, error propagation, embeddings, Vision and local-host tests. Do not replace it with a raw fetch wrapper without a reproduced SDK limitation.

## 7. Mastra, LibSQL and AI SDK provider — KEEP, with license awareness

**Repository evidence**
- Agent Runtime locks `@mastra/core@1.86.0`, `@mastra/libsql@1.32.0`, `@ai-sdk/openai-compatible@3.0.96` and `zod@4.6.7`.
- `agent-runtime/src/mastra.ts` constructs Mastra with `LibSQLStore`, a local Ollama gateway, a supervisor agent and workflows.
- `agent-runtime/src/config.ts` resolves an absolute `mastra-runtime.db` path and returns a `file:` URL.
- `agent-runtime/src/local-gateway.ts` creates an OpenAI-compatible provider with base URL `http://127.0.0.1:11434/v1`.
- The placeholder API key is local and is not an external provider credential.
- Agent Runtime sets privacy defaults before dynamically importing runtime/Mastra modules.

**Assessment**
This is a suitable composition for a local TypeScript agent runtime:
- Mastra provides agent/workflow orchestration and durable workflow state.
- LibSQL file storage avoids requiring a remote database server.
- AI SDK OpenAI-compatible provider adapts Ollama's local OpenAI-compatible endpoint.
- Zod validates protocol and task-plan boundaries.

The Mastra database is separate from the canonical Rust SQLite `sonne.db`. That is an intentional separation of agent workflow/runtime persistence from canonical chat/document/blob storage, not automatically a defect. It does create a cross-database consistency boundary that must be covered by Stage 13 integration tests.

**License**
The npm package reports Apache-2.0, but Mastra's repository has a dual-license mapping: content under directories named `ee/` is under the Mastra Enterprise License; other code is Apache-2.0. The imports inspected by Sonne target the ordinary Mastra, Agent, tools, workflow and LLM entry points; no explicit `/ee/` import was found. Keep the package, but any future imports from EE-designated modules require a separate license review. Do not infer that every symbol shipped in the package has identical licensing merely from the package-level npm badge.

**Recommendation**
KEEP. Pin compatible Mastra core and LibSQL adapter versions together. Do not add Mastra Cloud, Gateway, external provider keys or hosted storage to the local-only runtime. Keep the local endpoint explicit and maintain telemetry opt-out before package initialization.

**NOT VERIFIED**
- The exact installed Mastra module graph and runtime telemetry behavior were not exercised.
- No cross-process restart/recovery integration test was run.
- No independent legal review of every transitive Mastra component was performed.

## 8. SQLite, rusqlite and sqlite-vec

### rusqlite — KEEP

**Repository evidence**
- `src-tauri/Cargo.toml` uses rusqlite 0.43.0 with `bundled`.
- `src-tauri/src/storage/mod.rs` opens the canonical SQLite database, enables foreign keys, WAL and a busy timeout, and registers sqlite-vec as an SQLite auto-extension.
- Cargo.lock pins rusqlite 0.43.0 and its transitive crates.

**Assessment**
Bundled SQLite is a good choice for a desktop app that controls its own database and needs consistent FTS5/vector capabilities across installations. It avoids relying on the OS's arbitrary SQLite version. The upstream rusqlite documentation specifically describes `bundled` as the practical choice for applications controlling their own databases.

**Recommendation**
KEEP. Preserve `bundled` and validate SQLite/extension compatibility on each native target during release builds.

### sqlite-vec — KEEP WITH GUARDRAILS

**Repository evidence**
- Cargo.toml pins `sqlite-vec = "=0.1.9"`.
- Cargo.lock resolves exactly 0.1.9.
- The Rust storage module statically registers `sqlite3_vec_init` with SQLite's auto-extension mechanism.
- Startup verifies `vec_version()`.
- The schema creates `document_vectors_nomic` as `vec0` with `float[768] distance_metric=cosine`.
- Integration tests in the Rust storage module create vectors and perform KNN queries.
- Embedding writes validate dimension and reject non-finite values.
- Search validates query dimension and rejects non-finite values.

**Assessment**
sqlite-vec fits the local embedded database architecture and avoids a separate vector service. The exact pin is important because upstream explicitly describes sqlite-vec as pre-v1 and warns of breaking changes. The Rust integration follows the official documented integration pattern: embed the crate, register `sqlite3_vec_init` through `sqlite3_auto_extension`, and use rusqlite with bundled SQLite.

**Important upstream numerical risk**
Upstream issue #324 reports that sqlite-vec 0.1.9 can return non-finite cosine distances for very small but nonzero float32 vectors due to squared-magnitude underflow. The issue remains open in the inspected upstream issue state; PR #338 proposes accumulating cosine/normalization sums in double precision and was open in the inspected pull-request list.

Sonne's existing checks reject NaN/Infinity and wrong vector dimensions, but they do not reject or normalize extremely small vector norms. The source uses cosine KNN. The configured Ollama embedding model's actual output norm distribution was not measured, so this is **not a confirmed Sonne retrieval defect**. It is a real upstream dependency limitation that warrants an integration guard/test.

Upstream issue #325 separately documents how non-finite vector components can corrupt KNN ordering. Sonne already rejects non-finite values before persisting embeddings and before searching, which mitigates that specific input class.

**Recommendation**
KEEP the current exact version temporarily; do not jump to an alpha build in production. Add deterministic numerical regression tests using finite tiny vectors and actual model-produced embeddings. Record min/max vector norms and verify every cosine distance is finite and correctly ordered. Re-evaluate after the upstream fix is released and tested against Sonne's exact SQLite/rusqlite build. This is registered as **F-031 (P2, PROVISIONAL)**.

## 9. Archive and utility crates

- `zip@9.8.2`, `tar@0.4.46` and `flate2@1.1.11` are directly used by `src-tauri/src/storage/archive.rs`.
- The implementation applies entry-count, per-entry, aggregate decompressed-size and nesting-depth budgets, and validates archive paths.
- `uuid` is used for storage/task identifiers.
- `sha2` is used for content hashing.
- `serde` and `serde_json` are used for IPC and persisted metadata.

These dependencies are aligned with their jobs. No replacement is justified. Archive security depends more on the wrapper's validation and bounded streaming behavior than on changing ZIP/TAR libraries. Stage 10 and Stage 13 remain responsible for validating hostile fixtures and full import-to-storage flows.

## 10. Tauri and frontend framework

### Tauri 2 — KEEP

Tauri Rust, JS API and CLI are all locked to the 2.x line. The Rust application registers the opener and dialog plugins and exposes application-specific commands. The official Tauri architecture documentation lists MIT/Apache-2.0 licensing.

The lock resolves Tauri Rust 2.12.7, JS API 2.12.5 and CLI 2.12.6. These patch-level differences are not, by themselves, evidence of an incompatibility. No platform build was run in this stage; macOS Apple Silicon, Intel macOS, Windows and Linux remain NOT VERIFIED.

### React / Vite / TypeScript / PrismJS — KEEP

The current frontend stack is actively used:
- React/React DOM provide the UI.
- Vite and its React plugin build the WebView frontend.
- TypeScript checks the frontend and Agent Runtime.
- PrismJS is used for syntax highlighting; language components are dynamically imported from the Prism component directory.

No dependency replacement is justified by the code or documentation reviewed.

## 11. Offline, platform and maintenance assessment

| Area | Evidence | Assessment |
|---|---|---|
| Document parser offline | Local PDF.js/Tesseract resources configured; OfficeParser remote assets disabled | Strong design evidence; runtime network-off test NOT VERIFIED |
| OCR offline | Local worker/core/lang paths and committed eng/ukr traineddata | Strong design evidence; package launch test NOT VERIFIED |
| AI inference offline | Ollama loopback URL; no cloud provider in inspected gateway | Strong design evidence; runtime packet capture NOT VERIFIED |
| Agent persistence offline | LibSQL `file:` database URL | Strong design evidence; restart test NOT VERIFIED |
| SQLite/vector local | rusqlite bundled SQLite + embedded sqlite-vec | Strong design evidence; native build matrix NOT VERIFIED |
| macOS Apple Silicon | Tauri and native Rust/C build architecture are compatible in principle | Actual arm64 build NOT VERIFIED |
| Windows | Tauri and Rust targets exist; native sidecar build is host-target-specific | Actual Windows build NOT VERIFIED |
| Linux | Tauri/Rust stack supports desktop Linux in principle | Actual Linux build NOT VERIFIED |
| License compliance | Package lock metadata plus upstream license references | Initial inventory only; full transitive SBOM/legal review NOT VERIFIED |
| Vulnerability status | No npm audit / cargo audit executed | NOT VERIFIED |
| Reproducibility | npm and Cargo lockfiles committed | Helpful but clean-clone/offline build NOT VERIFIED |

## 12. Alternatives considered

| Area | Alternative | Decision |
|---|---|---|
| DOCX parsing | Mammoth | Do not add a second parser; no current integration gap demonstrated, and the dependency is unused |
| PDF parsing | Direct PDF.js integration | Keep PDF.js as OfficeParser's underlying engine/assets; direct rewrite would duplicate parser orchestration |
| OCR | Native Tesseract / other OCR engines | No replacement without comparative Ukrainian/English accuracy and packaging benchmarks |
| Vector store | sqlite-vector, libSQL vector index, standalone vector DB | Do not replace embedded sqlite-vec without a reproducible correctness/performance reason; separate service conflicts with local single-database goals |
| Agent framework | Hand-written orchestration or another agent framework | Mastra is already integrated with durable workflows and local provider; no demonstrated missing capability justifies replacement |
| Ollama client | Raw fetch implementation | Keep official SDK; current code uses its browser API, typed requests and abortable streaming |

## 13. Registered findings

### F-030 — Mammoth is a declared but unused DOCX dependency

- **Category:** Dependencies / Unused dependency
- **Component:** Root npm dependencies
- **Severity:** P3 — Low
- **Status:** CONFIRMED
- **Evidence level:** Source inventory and lockfile confirmed; no runtime import/call found in the inspected application source.
- **Affected files:** `package.json`; `package-lock.json`; active DOCX path in `src/fileReader.ts`.
- **Technical evidence:** Root manifest declares Mammoth 1.13.0. The inspected frontend and Agent Runtime source use OfficeParser for document parsing and contain no Mammoth import or call.
- **Trigger / reproduction conditions:** Static source search for Mammoth imports/calls and inspection of the root manifest.
- **Mechanism:** The package is installed and locked but does not participate in the current runtime path.
- **Root cause:** A previous/alternative DOCX parsing dependency remains after OfficeParser became the unified parser.
- **System impact:** Unnecessary dependency graph, install surface and maintenance/license inventory.
- **Potential consequences:** Increased supply-chain surface and confusion about which DOCX parser is authoritative.
- **Recommended fix direction:** Remove the direct dependency in a later code-change stage after final reference search; regenerate package-lock and run clean install/build/tests. Do not add Mammoth as a fallback absent a demonstrated OfficeParser defect.
- **Dependencies / related findings:** Stage 4 File Intelligence; Stage 11 clean install/build validation.
- **Acceptance criteria:** No Mammoth import/call remains or is required; root manifest and lockfile no longer include it; DOCX fixtures continue passing through OfficeParser; offline build remains successful.
- **Discovered during:** Stage 12 — Dependencies & Libraries.
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

### F-031 — sqlite-vec 0.1.9 cosine distance has an upstream small-norm numerical risk

- **Category:** Dependency correctness / Vector retrieval
- **Component:** sqlite-vec cosine KNN and Sonne embedding boundary
- **Severity:** P2 — Medium
- **Status:** PROVISIONAL
- **Evidence level:** Upstream issue reproducer reported; Sonne runtime vector distribution not measured.
- **Affected files and locations:**
  - `src-tauri/Cargo.toml` — exact sqlite-vec 0.1.9 pin
  - `src-tauri/src/storage/schema.rs` — cosine metric on `document_vectors_nomic`
  - `src-tauri/src/storage/processing.rs:2270–2285` — query vector dimension/finite checks
  - `src-tauri/src/storage/processing.rs:2960–2995` — stored embedding dimension/finite checks
  - `src/ollamaClient.ts:330–379` — returns Ollama embedding vectors without local norm validation
- **Technical evidence:** Upstream sqlite-vec issue #324 reports non-finite cosine distances for very small, finite float32 vectors in v0.1.9, due to magnitude underflow. The issue remains open in the inspected upstream state. PR #338 proposes double-precision accumulation but was open in the inspected PR list. Sonne validates dimensions and finite components, but does not check vector norm.
- **Trigger / reproduction conditions:** A stored or query embedding has finite components but a sufficiently small nonzero L2 norm; exact trigger values are described in upstream issue #324.
- **Mechanism:** Float32 squared-magnitude accumulation may underflow to zero, producing non-finite cosine distances and incorrect KNN ranking.
- **Root cause:** Numerical behavior in the pinned vector extension combined with an application boundary that validates finite components but not norm range.
- **System impact:** Potentially incorrect semantic retrieval ordering if the configured embedding model returns vectors in the affected range.
- **Potential consequences:** Relevant document chunks may be ranked below unrelated chunks, or non-finite distances may enter retrieval ordering.
- **Recommended fix direction:** Measure real `nomic-embed-text:latest` vector norms from the configured Ollama `/api/embed` path; add deterministic tiny-vector regression coverage; verify finite distance and ranking invariants. Consider rejecting zero/near-zero vectors or adopting an upstream stable fix after compatibility testing. Do not switch to an alpha version solely to address the issue.
- **Dependencies / related findings:** FTS5 fallback (Stage 5), semantic retrieval (Stage 4), AI context retrieval (Stage 6/8), performance and integration tests (Stages 9/11/13).
- **Acceptance criteria:** Actual model-produced vectors have documented norm distribution; every persisted/query vector passes dimension, finite and safe-norm validation; adversarial tiny finite vectors cannot silently corrupt KNN ordering; FTS5 fallback remains usable; tests pass against the exact bundled SQLite/sqlite-vec version.
- **Discovered during:** Stage 12 — Dependencies & Libraries.
- **External evidence:** https://github.com/asg017/sqlite-vec/issues/324 and https://github.com/asg017/sqlite-vec/pull/338
- **Last revalidated at source commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.

## 14. Required follow-up validation

1. Run a repository-wide import/reference check before removing Mammoth.
2. Compare vendored PDF.js and Tesseract worker/core/language files against exact locked package artifacts; record hashes and source versions.
3. Run OfficeParser fixtures across every declared format, including malformed, encrypted, macro-enabled, scanned and asset-heavy documents.
4. Run the app with network disabled and verify parsing/OCR still succeeds without attempted CDN access.
5. Collect actual embedding vector norms from the configured Ollama model for representative Ukrainian/English chunks, empty/near-empty content rejection and long chunk boundaries.
6. Add sqlite-vec numerical tests for normal, zero, tiny finite, NaN and Infinity vectors; confirm application-side validation and KNN ordering.
7. Run `npm audit` and `cargo audit` in a controlled validation stage; no vulnerability conclusion is made here.
8. Build and launch on native macOS arm64 and Windows/Linux hosts; verify the bundled SQLite extension and sidecar.
9. Review full third-party license notices/SBOM for all direct and transitive dependencies before distribution.
10. Keep Mastra imports outside `ee/` and re-check license mapping whenever upgrading or adding modules.

## 15. Stage conclusion

The current architecture has a coherent local dependency stack and no evidence supports a broad technology replacement. Keep OfficeParser, Tesseract.js, Ollama JS, Mastra/LibSQL, AI SDK OpenAI-compatible, rusqlite, sqlite-vec, Tauri and the React/Vite/TypeScript stack.

Remove Mammoth in a later implementation stage because it is unused. Treat PDF.js/Tesseract vendored asset version provenance as an integration task. Keep sqlite-vec 0.1.9 pinned for now but add numerical guardrails and test the real embedding norm distribution because an upstream cosine precision issue remains open.

No source code, dependency manifest, lockfile, configuration, database, generated asset, user data or release artifact was changed. No installs, tests, builds, benchmarks or runtime requests were executed.
