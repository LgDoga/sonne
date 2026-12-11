# V2 progress

## Frontend architecture refactor — 2026-12-10

**Implementation present, verification pending.** Working tree on `feat/sonne-v2-ui-foundation`, base `c2aec18`. The 188-line App composes the existing Foundation UI. Chat navigation and send admission are in `features/chat`. Startup and navigation use one restoration path that overlays GenerationManager snapshots on stored messages. The send hook persists one turn for routed text, unavailable models and Image Mode. Navigation can continue while routing or generation proceeds for the originating chat.

Generation registration, reservation, streaming, Stop and finalization use the existing GenerationManager, Ollama session and chat runtime. The attachment feature coordinates native File Engine V2 reports, archive members, retrieval, legacy Vision, document-agent evidence and bounded prompts. Model settings, workspace preferences and message presentation have separate hooks. Changes are local. Pre-edit copies are in `/private/tmp/sonne-app-refactor.js3Hiy`.

The manager test suite now covers restoring the latest streaming snapshot by stored assistant ID. Parser regression source references follow the extracted modules. The user owns verification. No checks, builds, or desktop smoke were run for this checkpoint. Run `npm run check`, then open the isolated desktop profile with `npm run tauri -- dev --config '{"identifier":"com.sonne.block2fixture"}'`. Switch A → B → A during preparation and streaming, use Stop in B, and exercise edited messages, manual models, Thinking, Image Mode and document/archive follow-ups.

2026-12-09: architecture and stack proposal documented; no V2 implementation or benchmarks yet. Baseline 65a37d0a44d1560aa1a9ba0a2d6e8337fcc4fcda. Historical F-016 fix c2f9eb4; automated checks reported passing, real concurrent frontend/agent/vision smoke not performed. Photo embedding wait observed; exact cause unresolved. Research based on selected code and documentation, not exhaustive audit.
Block 1–4: not started. Next: inspect exact current schema/runtime, resolve core ADRs, implement cohesive Block 1 with tests. Record each checkpoint: commit, files, commands/results, manual checks, blockers, next step. Do not claim completion from code presence.

## UI Foundation integration — 2026-12-10

**Implementation present, validation pending.** Branch `feat/sonne-v2-ui-foundation`, base `8079d8c`. The 15 Foundation source files are integrated into the React frontend. The existing App send path owns routing, file reports, archive references, cancellation and persistence. The shell adds Dashboard, Assistant and searchable SQLite chat history. The compact sidebar starts collapsed at 800×600 when no preference exists; the toggle and history remain available. Dashboard also exposes Stop during a running turn.

The chat repository restores composer references and message references separately and checks ownership. Navigation fences pending results by session and waits for an earlier send in the destination chat before restoring it. Clipboard/import callbacks are scoped to the current conversation, Preview searches are cancellable, and untagged native import failures use an application-level notice. Sidebar Studio and Projects entries are placeholders. Native changes and the separate Block 2 follow-up patch are outside this integration.

Pre-edit copies are in `/private/tmp/sonne-ui-foundation-7ehj3_x5`. Codex did not run tests, builds, benchmarks or desktop smoke. Start the existing isolated profile with `npm run tauri -- dev --config '{"identifier":"com.sonne.block2fixture"}'`. At 800×600, expand the sidebar, open two conversations, switch during streaming and import, exercise Stop, then return and check message and composer attachments, archive preview, manual model selection and Thinking. Repository regression cases can be run with `node --test tests/chatRepository.test.ts`. Desktop interaction and platform behavior await user verification.

## Block 1 checkpoint — 2026-12-09

**Implementation present, acceptance pending.** The working tree began clean at `0fb90d92b7e2b6765145ea0207f5a92e401d773f` on `feat/sonne-v2`. Changes are local and uncommitted. The baseline snapshot is in `/private/tmp/sonne-block1.GUWQsg` on the development machine. Dependencies, lockfiles, model definitions, SQLite schema and Tauri permissions were preserved. Automated storage checks used disposable databases.

### Code at the checkpoint

- The existing Rust supervisor starts the existing Node sidecar on demand, negotiates the protocol, correlates requests, supervises deadlines, reaps a stopped child and obtains a fresh process for the next caller. Native worker threads handle IPC waits. The Rust scheduler still grants each individual model request its lease. Chat uses interactive priority and Mastra uses agent priority.
- The Node chat engine routes manual and automatic requests, selects history from the persisted conversation, assembles the request, reads the Ollama stream and returns sequenced visible snapshots plus final output. Diagnostics include task and request/trace IDs, queue wait, first token, total time and Ollama load/decode counters. The existing context and routing implementations live under `agent-runtime/src/shared`.
- Rust creates the task and message pair in one transaction. Checkpoints and terminal writes are fenced to the assistant message and execution attempt. Startup reconciles interrupted chat attempts using native session ownership. Only eligible Mastra document work enters automatic recovery.
- React retains the composer, model picker, rendering and attachment preprocessing. Ordinary turns bypass file preparation when no attachment context applies. All final chat generations go through the same backend. Raw Vision originals reach Node through scoped, bounded native reads.

### Recorded checks before the user paused validation

All results below are from intermediate working-tree snapshots on macOS ARM64, Node v24.22.3 and rustc 1.100.0. None is a full gate on the final checkpoint.

| Command | Observed result |
| --- | --- |
| `npm run build` and `npm run build --prefix agent-runtime` | Both exited 0 after moving routing and startup recovery. Vite warned about the size of the application bundle. Later edits to the attachment fast path and gate scripts remain unchecked. |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Exited 0 on an earlier snapshot. The final native recovery changes have not run through this gate. |
| `cargo test --manifest-path src-tauri/Cargo.toml backend_v2 -- --nocapture` | 4 passed, 0 failed, 1 ignored. Real native supervisor, compiled Node, scheduler and temporary SQLite exercised with a fixture transport. Covered streaming/persistence, duplicate admission, active/queued cancellation, process death, follow-up generation, live-owner protection and stale-write rejection. The subsequent hung-child/invalid-command test has not run. |
| `cargo test --manifest-path src-tauri/Cargo.toml backend_v2::real_ollama_chat -- --ignored --nocapture` | 1 passed, 0 failed. Synthetic text generated through Rust, Node and installed `sonne-gemma:latest`; at least one nonempty content snapshot and successful terminal result. One run emitted 3 tokens, 4563 ms to first token and 4618 ms total. |
| `cd agent-runtime && node_modules/.bin/tsx --test test/chat-engine.test.ts` | 6 passed, 0 failed using mock inference. Covered four manual model/thinking combinations, byte bounds/truncated frames, and a real Mastra tool invoking a nested model through the shared gateway. |

### Resume here

Run the commands below from the repository root. The dedicated backend gate builds the sidecar consumed by Cargo. Root and nested full gates have not run on this checkpoint. Inspect any failures before committing or pushing.

```sh
npm run check:backend-v2
npm run check --prefix agent-runtime
npm run check
cargo test --manifest-path src-tauri/Cargo.toml backend_v2::real_ollama_chat -- --ignored --nocapture
```

Start the desktop smoke with `npm run tauri -- dev`. Check manual Gemma and Pro AI with thinking on/off, Stop during active generation and queue wait, chat switch/edit during generation, restart with partial output, image input and a mixed document/agent turn. Confirm actual server-side cancellation under contention and UI responsiveness manually. An IPC response during generation was observed in the fixture. Desktop latency, real Pro AI/thinking, real Vision contention, complete safe document-task recovery after the native startup refactor, packaged sidecar behavior and Windows remain unverified. F-016 remains open.

## Block 1 — user verification (2026-12-09)

- Frontend/Core: 205 passed.
- Node Runtime/Mastra: 42 passed.
- Rust: 95 passed plus 1 real Ollama integration test passed.
- Total unique tests: 343 passed, 0 failed.
- TypeScript, Vite, Rust formatting and cargo check: passed.
- Manual smoke: 9 passed, 0 failed, 1 N/A.
- Chat switching deferred: current UI has no chat history navigation.
- Vision after Pro AI: passed in manual smoke.
- Real Ollama TTFT: 2283.42 ms.
- Real Ollama queue: 1.22 ms.
- Real Ollama total: 2338.82 ms for 3 generated tokens.
- Non-blocking warnings: Rust unused code and large Vite bundle.
- Packaged builds, Windows and real concurrent inference remain unverified.
- Commit, push and independent source review remain pending.

## Block 2 implementation handoff, 2026-12-09

**Implementation present. Acceptance pending.** The working tree started clean on `feat/sonne-v2` at `19b0d05c5c6d934e23ea017363cf10f809832197`. The pre-edit snapshot of tracked files is `/private/tmp/sonne-block2.XIX10a`. No commit or push. The user owns verification. No tests, compilers, builds, benchmarks, smoke runs or database migrations were executed for this checkpoint. Earlier Block 1 results apply to their recorded baseline.

### Implementation and changed files

| Area | Paths relative to repository root | Implementation present |
| --- | --- | --- |
| Application Runtime | `agent-runtime/src/{index,protocol,host-bridge,local-gateway}.ts`, `agent-runtime/src/files/runtime.ts` | Typed file commands, cancellation and CPU admission. Background and required model work use the existing scheduler. |
| Parsers | `agent-runtime/workers/{extract,file-worker}.mjs` | Text encodings, quoted CSV/TSV with coordinates, Office AST and Mammoth fallback, PDF page text/locators/rendered derivatives and raster occurrence records, image originals and offline OCR. Bounded batches and per-member archive provenance. |
| Native lifecycle | `src-tauri/src/agent_runtime.rs`, `src-tauri/src/agent_runtime/files.rs`, `src-tauri/src/lib.rs` | Scoped start, join, status, preview, detach and model RPCs. Child lifecycle and deadlines, checkpointed resume, use of existing ZIP/TAR/GZ index and validated blob paths. |
| SQLite | `src-tauri/src/storage/{mod,processing,file_engine}.rs`, `src-tauri/src/storage/migrations/009_file_stages.sql` | Optional v9 ledger, generation fencing, atomic units and search updates, per-asset enrichment, existing document tables and vec0 index, independently readable committed text. Live startup still targets v8. |
| Desktop integration | `src/{fileRuntime,fileReader,documentSummaries}.ts`, `src/App.tsx`, `src/components/{ArchiveBrowser,FileAttachments,FilePreviewPane}.tsx` | Runtime client, original-image chat shortcut, enrichment before full summary, file/entry preview and search. v9 bypasses legacy parser claims and frontend Ollama file requests. React still selects evidence and coordinates summary groups. |
| Packaging | `package.json`, `agent-runtime/{package.json,package-lock.json}`, `scripts/prepare-agent-runtime.mjs` | Pin existing parser closure in runtime, copy worker scripts and local compressed language files, install production dependencies from the runtime lock. Root parsers still serve v8. |
| Tests | `agent-runtime/test/file-engine.test.ts`, `agent-runtime/test/fixtures/file-transport.mjs`, `src-tauri/src/storage/file_engine/tests.rs`, native tests in `agent_runtime/files.rs` | Copy migration/rollback, dedup and deletion across chats, atomic batch rollback, stale-generation rejection, recovery, queue cancellation, real child exit/stall, scoped FTS and one synthetic embedding, existing corpus DOCX/PDF and opt-in bilingual OCR. |
| Record | `docs/v2/{DECISIONS,PROGRESS}.md`, root `PROGRESS.md` | Decisions, handoff, limitations and commands. |

### User-run checks

Use Node 24.22.1 or newer in the 24.x line. The one attempted dependency operation was an offline, lockfile-only install. npm reported `ENOTCACHED` for Mammoth. Parser entries were then sourced from the existing root lock, including integrity digests and optional platform entries. Installation and lockfile consistency remain unverified. Prepare dependencies with access to the package registry or a fully populated cache. All application processing should work offline once packaged.

```sh
cd ~/Projects/sonne
npm ci
npm ci --prefix agent-runtime
export SONNE_FILE_CORPUS="$PWD/../sonne-benchmark-corpus-v2/source"
export SONNE_FILE_OCR=1
npm run check:files-v2
npm run check --prefix agent-runtime
npm run check:backend-v2
npm run check
cargo test --manifest-path src-tauri/Cargo.toml backend_v2::real_ollama_chat -- --ignored --nocapture
```

The existing corpus was present beside this checkout. Without the corpus environment variable, the corpus cases skip. The final Cargo command uses installed local Ollama/Gemma. The file transport fixture returns a synthetic vector.

### Desktop and packaged smoke, isolated from live data

Use a fresh fixture identifier for each rehearsal. The ignored Rust fixture starts with a synthetic, closed v8 database, copies it into a **new** destination, applies SQL there in a transaction and checks integrity and foreign keys. It refuses an existing destination. The commands below use the macOS application data location for that identifier.

```sh
cd ~/Projects/sonne
export SONNE_BLOCK2_FIXTURE_DIR="$HOME/Library/Application Support/com.sonne.block2fixture"
cargo test --manifest-path src-tauri/Cargo.toml prepare_v9_fixture -- --ignored --nocapture
npm run tauri -- dev --config '{"identifier":"com.sonne.block2fixture"}'
```

Quit the development instance before using the packaged application. Prepare the package on each native target. On macOS, with the isolated fixture above, run locally with external network access disabled and local Ollama available.

```sh
npm run tauri -- build --config '{"identifier":"com.sonne.block2fixture","productName":"Sonne Block 2 Fixture"}'
open "src-tauri/target/release/bundle/macos/Sonne Block 2 Fixture.app"
```

On Windows x64, use PowerShell in the repository with Node 24, Rust and Tauri prerequisites available. Use a fresh identifier/destination and install or run the resulting fixture package. Windows build and runtime remain unverified.

```powershell
$env:SONNE_BLOCK2_FIXTURE_DIR = Join-Path $env:APPDATA 'com.sonne.block2fixture'
cargo test --manifest-path src-tauri/Cargo.toml prepare_v9_fixture -- --ignored --nocapture
'{"identifier":"com.sonne.block2fixture","productName":"Sonne Block 2 Fixture"}' | Set-Content -Encoding ascii "$env:TEMP/sonne-block2-config.json"
npm run tauri -- build --config "$env:TEMP/sonne-block2-config.json"
```

Keep the live v8 database closed during any future backup rehearsal. Preserve the entire app-data directory including blobs and SQLite WAL/SHM files as a consistent backup, then use a separate copy. Applying SQL to live data requires separate approval.

### Acceptance work still open

- On the isolated profile, import `05-images.docx`, `02-scanned.pdf`, `03-mixed-content.pdf` and `12-nested-archive.zip`. Compare text, occurrence count, source location, OCR and archive entries to the corpus truth. Repeat with malformed, password-protected, mixed-encoding and large inputs. Check unsupported and failed coverage in partial previews and full-analysis errors.
- Send a single original image to Gemma while an embedding is queued, then send text to Pro AI and test Stop, manual selection, thinking and streaming during OCR. Repeat identical attachments and delete one chat. Interrupt the runtime while processing a multi-page document, resume and inspect both FTS and vectors for duplicates. Verify actual Ollama server behavior under cancellation and desktop responsiveness.
- Whole-document Office parsing and whole-file PDF input remain memory-bound. PDF raster records point to rendered page derivatives. Original raster recovery, region/tile rendering and fine-detail coverage remain incomplete. Unsupported Office assets and fallback parsing can produce partial results. Some Office auxiliary structures still need corpus coverage.
- Archive member bytes come only from the existing native safety-checked index. The runtime reads one member at a time, but requesting preview of an unprocessed archive member can trigger traversal of the whole archive. Recovery can reread the interrupted page, member or Office AST. Consumer sharing is per supervisor; separate app instances wait for ownership rather than registering a durable shared consumer.
- The scheduler controls request admission. The current implementation does not demonstrate server-side cancellation, strict process-tree or OS memory confinement, cleanup after abrupt termination of the native app, or fairness under sustained load. Full chat evidence selection and Map/Reduce group coordination still run in the frontend.
- Native canvas notices, offline installation, both packaged targets, real OCR/Vision accuracy and the complete Block 1 regression matrix need user evidence. No pass count for Block 2. Resume with the first failing verification command and its output.

## Block 2 manual results and corrective implementation, 2026-12-10

**Prior snapshot, user-reported on the isolated v9 profile.** Dependency installation and all automated gates passed. The copy migration passed integrity and foreign-key checks. Ordinary chat passed. Gemma analyzed an original image after Pro AI in 20 s. TXT analysis returned correct data in 36.9 s. The six-image DOCX was partial in 152.3 s and the six-page digital PDF failed in 49.7 s. No test totals or separate commit SHA for that working tree were supplied. The local SHA-256 and Rust formatting fixes are present.

**Read-only diagnosis.** In the isolated test database the digital PDF had 96 ordered native text chunks, including six page IDs and six control values. The stored user prompt contained six search hits with the single word “сторінки”. The previous whole-document classifier had routed the page-by-page question to ranked search. In the DOCX, six OCR records and six Vision descriptions were durable. The old prompt combined per-asset evidence with overlapping search hits and context truncation. It contained all six OCR markers. The model omitted number five from its answer. The prior TXT control code was absent from that DOCX prompt, present in two earlier same-chat rows eligible for history, and present in the DOCX answer. Those observations explain the paths for missing evidence and cross-file contamination. They do not establish the factual accuracy of the stored model descriptions.

**Implementation present on the current uncommitted tree.**

- Explicit requests for each page or each illustration use scoped source enumeration in the existing chat runtime. Rust resolves immutable references, confirms page inventory and fixes a chunk cursor for the generation. Node pulls ordered, bounded evidence batches. Existing v9 cache rows remain usable. Page text is reconstructed from PDF.js text items in source order. Long source text is processed in bounded model calls. Regular targeted PDF search also expands word hits with nearby same-page text.
- The application emits a section for every Office image occurrence. Its stored source description, OCR and model interpretation are distinguished. Missing evidence stays visible. The final synthesis cannot remove an occurrence from the delivered report. Exact short native page text and its control identifiers remain visible alongside page analysis. Ordinary chat retains history. V9 file turns explicitly scope the evidence to selected attachments, including explicitly resolved historical references.
- Parser batches now require a native commit acknowledgement. Parent pipe closure is monitored outside the parsing thread. Last-consumer cancellation fences writes, and native finalization waits for the parser to terminate. Opening an isolated v9 database reconciles abandoned running stages under their existing ownership locks.
- Additional paths include `agent-runtime/src/files/report.ts`, `agent-runtime/src/{chat-engine,shared/contextManager}.ts`, `src-tauri/src/agent_runtime/{chat,chat_report}.rs`, `src-tauri/src/storage/chat.rs` and `src/chatRuntime.ts`. Regression cases are in the existing file suite and the native chat report module. Pre-edit backups for resumed work are `/private/tmp/sonne-block2-resume-p4bu4ttd` and `/private/tmp/sonne-block2-report-oll0b41m`.

**Current verification status.** No tests, builds, benchmarks or live migrations were executed by Codex. The earlier successful gates predate these edits. The next user checks are:

```sh
cd ~/Projects/sonne
export SONNE_FILE_CORPUS="$PWD/../sonne-benchmark-corpus-v2/source"
export SONNE_FILE_OCR=1
npm run check:files-v2
npm run check:backend-v2
npm run check --prefix agent-runtime
npm run check
npm run tauri -- dev --config '{"identifier":"com.sonne.block2fixture"}'
```

Reuse the existing isolated profile and issue new turns with the original prompts. Check PDF pages 1–6 against their respective title, DIGITAL-PDF-PAGE marker and values 1001–1006. After the TXT turn, check six distinct DOCX sections including image five, source-bound OCR and absence of the unrelated TXT control code. Repeat the Gemma original image, plain chat and Stop cases for regression. No migration or reimport is needed just to consume the recorded file cache. Visual accuracy, ambiguous-language routing, repeated annotations, multi-column PDF reading order, hard process death and packaged targets still require evaluation. Explicit image-by-image region analysis within PDF remains incomplete. Numerical section coverage does not verify a model description. No Block 3 work, commit or push.

The native `file_engine_report_tests` case also drives the compiled runtime through the chat supervisor using a synthetic transport. It records six page-analysis requests and a conclusion, then checks the terminal answer against the persisted assistant message. This is an authored regression case and has not been executed on the corrective snapshot.

## Block 2 stabilization handoff (2026-12-10)

Implementation present in checkpoint cdce2d8b9a514293a042d551cc1bd9080d968e7a. The user reported 360 automated passes and manual results of 6 PASS, 5 PARTIAL, 2 FAIL and 1 SKIP before stabilization. There is no recorded run of the new snapshot. User runs the commands above on the isolated v9 profile. The previous seven-call fixture expectation has been replaced by one inference carrying six pages. Added cases cover 100 mixed pages, exact lookups, source selection, archive paths, Stop and WAL contention.

Static follow-up found a missing normal admission path for new v9 vector indexes. The follow-up patch lets the composer own optional indexing after extraction and detaches on promotion/removal. Explicit semantic retrieval can finish a missing index using the same coordinator. A new assertion covers persisted 768-dimensional vectors and reuse without another inference. Ordinary file reports need no embedding. Archive member access starts from the exact chat/reference/version and a completed root index. Tests include a foreign archive with the same member path and a mismatched version. Message update acquires the SQLite writer before its first read; the concurrent writer regression exercises that specific WAL upgrade conflict. The manual failure did not include an extended SQLite result code.

Manual acceptance still requires real Ollama, post-Stop latency, warm/cold model timings, complete evidence and isolation across follow-ups, nested preview and repeated 100-page writes. PDF region extraction, Office/PDF whole-input memory bounds and packaged Windows remain limitations. No live migration, dependency changes or assistant commit/push. Backup for follow-up edits: /private/tmp/sonne-block2-handoff.wAopQ4/before.


## Generation Manager — Block 1 implementation (2026-12-10)

- Added `src/generation/GenerationManager.ts` as an app-lifetime registry for per-chat generation sessions.
- Session identity is the persisted assistant task/message ID; each session also records its chat ID and transient UI ID.
- Added lifecycle states (`preparing`, `running`, `cancelling`, `completed`, `cancelled`, `failed`), per-task cancellation, per-chat active lookup, bounded terminal snapshot retention, and isolated subscribers.
- Integrated `App.tsx` so switching conversations detaches the view without calling Stop. Returning to a chat waits only for any in-flight `start_turn` commit (not the full generation), then restores the latest manager snapshot over SQLite-loaded messages.
- Stop now targets the latest active task in the selected chat. The existing AbortSignal continues through File Engine and `chatRuntime`, preserving the current native `chat_cancel` path.
- Added `tests/generationManager.test.ts` and included it in the root test script.
- This block does not yet extract the large document preparation pipeline from `App.tsx`; that is the next application-layer refactoring block.
- Validation in the isolated audit workspace: GenerationManager strict TypeScript check passed; 5 manager tests passed under Node 22 type stripping. Full application build was not available because the archive intentionally excludes `node_modules` and the container does not have the project's dependencies installed. Native Tauri/manual validation remains required.

## Block 3.1 — Hybrid Retrieval (2026-12-10)

**Implementation present; not verified.** Working tree on `feat/sonne-v2-ui-foundation`,
base `97260bad72c68951f1d6efbed9517ee12e8f55a9`, macOS. Pre-edit copies:
`.sonne-backups/block-3.1-20261210-222013/`. Base tree was clean.

- New Node service `files/retrieval.ts` performs canonical chunk deduplication,
  global reciprocal rank fusion (k=60), a provisional cosine distance gate
  (<=0.65), a 40-candidate cap per channel, 12 default final hits (max 20),
  whole-record context admission and explicit omission reporting. No full
  coverage claims. The exact threshold requires a real bilingual benchmark.
- Native `storage/retrieval.rs` selects FTS5/BM25 and sqlite-vec KNN candidates
  within the native authorized document set before ranking. The vector query
  requires matching Nomic 768-dimensional embedding metadata. Shared document
  chunks rank once; all matching reference/version aliases stay attached.
  Returned records include original chunk ID, ordinal, section and chunk
  locators, offsets, modality and reference/version. Neighboring page text
  from older PDF caches retains its own original IDs and offsets.
- V9 targeted file turns use the existing native chat scope and immutable
  reference/version selection, including explicitly resolved history, then
  the Node service. A bounded query embedding uses the existing file model
  gateway/cache with a 15-second optional timeout. No vector index claim,
  wait, or extra scheduler; FTS-only fallback on missing/unavailable vectors.
  Standard chat and the V9 full report/count/Vision path remain separate.
  V8 legacy behavior is retained until its separately approved retirement.
- Existing Mastra document-analysis worker registers a scoped supplemental
  retrieval tool; the Rust task dispatch derives root sources from the
  existing assigned task/message and selected attachment predicate. Full
  worker traversal is not replaced. Nested archive task retrieval is not
  enabled in this tool; the existing full archive traversal remains.
- Added Node regression cases in `agent-runtime/test/retrieval.test.ts`
  and native candidate regression in `storage/processing.rs`. No tests,
  builds, benchmarks, migrations, git commits or pushes were executed.
  Rust source was formatted, not validated. No dependencies, model settings
  or UI appearance changed.

User checks (in order):

```sh
cd ~/Projects/sonne
cd agent-runtime && node --import tsx --test test/retrieval.test.ts && cd ..
cargo test --manifest-path src-tauri/Cargo.toml v2_retrieval_candidates
npm run check --prefix agent-runtime
npm run check
npm run check:files-v2
```

On the existing isolated v9 profile, test two large TXT/PDF/DOCX files with
identical names or overlapping values, an explicitly named historical
attachment, another chat with identical names, current vs old versions,
semantic queries with ready/unready vectors, missing embedding model,
Stop while awaiting query embedding, plain chat during background indexing,
and all-page/all-image requests. Check source IDs and exact locations against
stored chunks; check that omitted evidence is disclosed. Real Ollama,
bilingual retrieval quality, cancellation latency, actual context fit,
large-source transport limits and Windows remain not verified. No Block 3
closure is claimed. Data Engine, Artifact Engine, Projects, new agents and
embedding-model benchmarking remain out of scope.

## Block 3.1 retrieval integrity and evidence grounding, 2026-12-11

**Implementation present. Runtime behavior and acceptance not verified.** Local working tree on
`fix/block-3.1-retrieval-integrity`, based on
`27f5e9e3868d88e1f1feeb029db0f861f21adebf`. The pre-edit tracked-file snapshot is
`/private/tmp/sonne-block31-me8mv7df`. The pre-existing MarkdownText.tsx edit matches
its backup byte for byte (SHA-256 `6ebeb5c81d3c9d637e6dcb8da00455152bc8337997f216c0888a997e2e008550`).

Static inspection identified the global native channel cap followed by global Node context admission,
the SQL error-to-false conversion, the frontend prompt/size gate, filename-only historical
version selection, and unchecked general/comparative answers and free-text reductions.
These are code paths on the baseline. Individual manual failures still need reproduction.

- Rust reports model/config, document watermark, eligible and valid vector counts, read/job errors,
  and sanitized extraction/OCR/Vision stage status. FTS can return committed matches after a vector read error.
  The native source set fences optional per-document lookups. Ordered reads check message ownership.
- Node retains global channel ranks, supplements missing documents on saturated channels, and admits the
  strongest eligible evidence per matching document before filling remaining context. Report generation
  can split both document groups and oversized text. The Mastra tool uses its bounded supplemental budget.
- Shared routing guards whole-document enumeration. Focused V9 questions can use retrieval without keywords
  or a size measurement. Native archive and raw-image routes remain. Historical lookup recognizes explicit
  numbered versions. V8 has no OCR/Vision stage ledger and reports unknown stage coverage to the tool.
- Report sections accept model-selected verbatim lines. Invalid IDs, quotes and unverified prose use a
  source-bound extractive fallback. A deterministic comparison can present identical/different text for
  unambiguous labelled fields across every represented physical document. No generated free-form final reduction.
  Metrics carry source coverage, channel counts, exclusions, validation counts, budgets, fallbacks and timings.
  Targeted provenance is returned separately from logged metrics.
- Regression and integration cases extend Node retrieval/report tests, frontend attachment resolution,
  Rust storage candidate tests and the native report/real sidecar/mock inference fixture. The latter inspects
  the actual model input for the historical revision in the presence of a newer same-name upload.

No automated tests, builds, benchmarks, smoke checks, live migrations, commits or pushes were run.
The user owns execution. From the repository root:

```sh
node --test tests/attachmentResolver.test.ts
(cd agent-runtime && node --import tsx --test test/retrieval.test.ts test/file-engine.test.ts)
cargo test --manifest-path src-tauri/Cargo.toml v2_retrieval_candidates
npm run check:files-v2
npm run check --prefix agent-runtime
npm run check
```

On the existing isolated V9 profile, check a three-document price comparison, an irrelevant source,
partial OCR, missing Nomic, Stop during embedding, explicit old vs current versions, and a full-page request.
Real precision/recall, long-input latency, semantic equivalence and Windows behavior remain unverified.
The similarity cutoff is provisional. Estimated context and native transport/output limits still apply.
V8 can validate the stored model and shape but cannot establish a historical model weight digest.
A comparison of differently phrased facts may produce only source quotations. No finding or phase closure.
