# SONNE — Final Technical Audit & Prioritized Remediation Roadmap

- Audit date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit/documentation branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Source tree SHA: `dfd1ca8405b68bc4ab4e090f143a12c995e69bc5`
- Audit coverage: Stages 0–15, including supplemental source-path, Vision timeout, archive preview, documentation and CI reviews
- Canonical finding source: `SONNE_AUDIT/FINDINGS_REGISTER.md`
- Source modifications: none

## 1. Executive summary

The original 13-stage read-only audit has been supplemented by Stage 15 source-path and cross-layer reviews. The report is updated to include the additional confirmed findings; runtime and packaged-app validation limitations remain explicit. It reviewed the pinned repository source across architecture, frontend, Rust/Tauri backend, document intelligence, database/blob storage, Ollama, Agent Runtime, memory/context, performance, security/reliability, tests/CI, dependencies and end-to-end integration.

Sonne has a substantial local-first implementation: the inspected source includes a Tauri/React desktop shell, Rust-owned SQLite and content-addressed blob storage, local OfficeParser/Tesseract resources, Ollama integration, hybrid FTS5/vector retrieval and a separate Node/Mastra Agent Runtime. Important identity and durability boundaries are deliberately implemented, including immutable attachment versions, transactional turn creation/attachment promotion, scoped document reads, local processing resources and persisted agent task/evidence state.

However, the audit found material gaps in reliability and integration. The most consequential are:
- Agent task execution can outlive the Rust IPC timeout while its host task scope is cleared (F-009).
- A planning task interrupted before its plan is persisted has no complete recovery route across React, Rust and Mastra (F-018).
- A recovered agent task can omit already-persisted worker outputs from the result returned to React (F-019).
- Assistant responses can be visible without durable storage confirmation (F-002), and partial streamed output is not checkpointed during generation (F-021).
- The root validation gate does not include the Agent Runtime's own required checks (F-029).

This is a source-based audit, not a release-readiness claim. No full application test/build matrix, crash-injection campaign, local Ollama workload, packaged platform run, offline packet capture, adversarial archive/frame test or real-world document fixture suite was executed during these stages. The exact pinned source commit remains the audit baseline; newer source commits require revalidation.

## 2. Finding inventory and severity

After duplicate consolidation and Stage 15 supplements, the register contains **34 canonical active findings**:
- **P1 — High:** 4
- **P2 — Medium:** 28
- **P3 — Low:** 2
- **P0 — Critical:** 0 identified

Status among canonical active findings:
- **CONFIRMED:** 31
- **PROVISIONAL:** 3 (F-006, F-010, F-031)

Three historical aliases are retained as `MERGED`, not counted separately:
- F-017 → F-009
- F-022 → F-002
- F-027 → F-010

### 2.1 Findings ordered from smallest/lowest severity to largest/highest severity

This table is ordered by severity P3 → P2 → P1 and approximately by implementation scope within each tier. It is a sizing/prioritization view, not the recommended dependency order; see section 3.

| ID | Severity / status | Finding | Recommended work |
|---|---|---|---|
| F-030 | P3 / CONFIRMED | Mammoth is declared but unused | Remove direct dependency after repository-wide reference check; regenerate lockfile and verify DOCX path |
| F-034 | P3 / CONFIRMED | Product architecture and model specification documents are materially stale | Label historical snapshots; reconcile current architecture/model identifiers |
| F-032 | P2 / CONFIRMED source behavior | Vision worker serializes per-image 120-second requests and can retry stale batches | Add per-asset durable retry, batch deadline, in-flight progress and cancellation |
| F-033 | P2 / CONFIRMED source race | Concurrent archive previews can mismatch displayed content and selected source path | Bind preview state to request and entry identity; cancel stale requests |
| F-035 | P2 / CONFIRMED | CI does not run complete validation matrix on active source branches | Require full root + Agent Runtime + Rust matrix on supported branches |
| F-036 | P2 / CONFIRMED | Agent Runtime CI automatically commits and pushes Rust formatting changes | Make formatting CI read-only and remove unnecessary write permission |
| F-037 | P2 / CONFIRMED source behavior | Full-document Map-Reduce has per-request timeouts but no total deadline or fine-grained progress | Add overall/document budgets, Map/Reduce progress and resumable partial-result reporting |

| F-006 | P2 / PROVISIONAL | Native file picker does not activate frontend import guard | Verify native dialog concurrency; add a shared busy/guard lifecycle if needed |
| F-007 | P2 / CONFIRMED | Preview document search is not cancelled when pane closes | Propagate AbortSignal/cancel request and test close/unmount cleanup |
| F-011 | P2 / CONFIRMED | Legacy binary Office types are selectable but have no extraction dispatch | Implement a supported local parser path or disable unsupported types with explicit UI messaging |
| F-012 | P2 / CONFIRMED | Chunk-to-section mapper caps provenance at 900 while pipeline permits 9,000 sections | Remove mismatch or make the bound explicit and lossless; add high-section-count tests |
| F-018 | P2 / CONFIRMED | Planning task has no functioning cross-system recovery route | Add startup reconciliation across Rust task state, Mastra run state and authorized host scope |
| F-029 | P2 / CONFIRMED | Root validation gate omits Agent Runtime checks | Compose deterministic Agent Runtime checks into root gate and CI |
| F-005 | P2 / CONFIRMED | Critical React/IPC workflows lack frontend integration coverage | Add tests for chat send, startup restore, attachment lifecycle, cancellation and persistence |
| F-001 | P2 / CONFIRMED | App.tsx is an oversized orchestration boundary | Extract bounded application services/hooks only after behavior tests exist |
| F-003 | P2 / CONFIRMED | Pre-generation turn creation failures escape the UI handler | Make the entire send boundary own and display all IPC errors |
| F-004 | P2 / CONFIRMED | Chat restoration failures are only logged | Add explicit startup/session states, retry and safe fallback behavior |
| F-023 | P2 / CONFIRMED | Older persisted chats cannot be selected/reopened in UI | Add chat navigation/list and reopen flow with session race protection |
| F-024 | P2 / CONFIRMED | Streaming flush rescans full response and re-renders transcript repeatedly | Use incremental append/batching and isolate streaming message rendering |
| F-025 | P2 / CONFIRMED | Startup attachment hydration performs one IPC request per message | Add batched attachment hydration with bounded payloads |
| F-026 | P2 / CONFIRMED | Binary asset upload/decode creates simultaneous aggregate byte copies | Stream/chunk decode or reduce copy count and measure peak memory |
| F-028 | P2 / CONFIRMED | Main Tauri WebView has no configured CSP | Design least-privilege production/dev CSP and verify packaged WebView behavior |
| F-010 | P2 / PROVISIONAL | Incoming Agent Runtime JSONL line is allocated before 8 MiB validation | Use bounded incremental frame reading; confirm practical memory behavior with adversarial tests |
| F-031 | P2 / PROVISIONAL | sqlite-vec cosine distance has an upstream tiny-vector numerical risk | Measure actual Ollama embedding norms and run exact-version numerical regression tests |
| F-013 | P2 / CONFIRMED | Nested extracted-document trees can remain orphaned after parent archive re-index/delete | Implement recursive lifecycle cleanup tied to parent archive version and references |
| F-014 | P2 / CONFIRMED | Archive nesting code limit (32) exceeds SQLite constraint (2) | Align schema and runtime policy; migrate only after compatibility and data review |
| F-015 | P2 / CONFIRMED | Embedding self-repair detects missing vector rows but skips canonical embedding retrieval | Repair batch path and test interrupted/missing vector index recovery |
| F-016 | P2 / CONFIRMED | Agent Runtime Ollama calls bypass frontend scheduler/model lifecycle | Introduce cross-process inference coordination or one authoritative scheduler/lease service |
| F-020 | P2 / CONFIRMED | Re-extraction leaves stale Map-Reduce summaries cached | Key summaries to immutable document/extractor identity and invalidate/rebuild on source change |
| F-021 | P2 / CONFIRMED | Partial assistant stream is not durably checkpointed | Persist bounded checkpoints and interrupted-generation state without writing per token |
| F-002 | P1 / CONFIRMED | Final assistant response persistence failure is swallowed | Propagate typed persistence result; expose unsaved state and retry exact response |
| F-008 | P1 / CONFIRMED | Agent Runtime Tauri commands synchronously block while waiting for sidecar | Move blocking waits off the Tauri main thread and test responsiveness under slow runtime |
| F-009 | P1 / CONFIRMED | Agent execution timeout abandons caller without cancelling Node work or preserving host scope | Implement acknowledged cancellation/termination and bind host-scope lifetime to actual task lifetime |
| F-019 | P1 / CONFIRMED | Recovered completed worker outputs are not restored to React | Return canonical persisted step outputs when reusing completed steps and test final answer assembly |

**Interpretation:** P2 does not mean optional. Data integrity, security hardening, file provenance and recovery defects can materially affect correctness. The table is ordered by severity and approximate size for planning visibility; it does not mean easy cosmetic changes should be implemented ahead of foundational lifecycle work.

### 2.2 No P0 finding

No audited source finding met the P0 threshold based on available evidence. This is not proof that no critical vulnerability or data-loss scenario exists: runtime exploitability, packaged WebView behavior, hostile file inputs, concurrent-process races and power-loss behavior were not exhaustively tested.

## 3. Recommended dependency-aware implementation order

The sequence below is the recommended order for fixing the project safely. It deliberately differs from the low-to-high sizing table. Foundational testability and state ownership should be established before broad refactors; Agent Runtime lifecycle and persistence should be fixed before adding more agent features.

### Phase A — Establish a trustworthy validation baseline

**Findings:** F-005, F-029, F-035, F-036; supporting coverage for all later phases.

1. Define deterministic offline test commands separately from optional Ollama/model-dependent smoke tests.
2. Make the root validation gate include Agent Runtime typecheck/build/unit tests and appropriate integration checks. Ensure CI runs the full matrix on active branches and cannot silently skip them.
3. Add frontend integration tests around Tauri IPC contracts and state transitions.
4. Add shared fixtures/mocks for Rust host bridge, Node JSONL protocol, Ollama and storage boundaries.
5. Record baseline test/build results on the exact implementation branch before changing lifecycle code.

**Exit criteria:** One documented root validation sequence; deterministic CI checks for frontend, Rust and Agent Runtime; failures identify the owning subsystem; optional model smoke tests remain explicitly separated.

### Phase B — Repair Agent Runtime task lifecycle and recovery

**Findings:** F-008, F-009, F-018, F-019, F-016, F-032; validation via F-005/F-029.

1. Define a canonical task state machine and ownership contract between Rust SQLite, Node/Mastra and React.
2. Replace caller-only timeout behavior with explicit cancel/terminate/acknowledge semantics. Do not clear task scope while the Node operation can still issue host RPCs.
3. Move blocking sidecar waits away from the Tauri main thread.
4. Implement startup reconciliation: match active Mastra runs to canonical Rust task rows, establish an authorized task scope before resume, and restart planning when no recoverable workflow exists.
5. Restore persisted outputs for completed worker steps into the resumed result contract.
6. Coordinate Ollama/model scheduling across frontend and Agent Runtime processes.
7. Repair Vision batch deadlines/retries: persist per-asset completion, retry only unresolved assets, and expose in-flight progress. Test both the frontend direct Vision path and Agent Runtime Vision path separately.
8. Add crash injection at planning creation, plan persistence, step claim, worker output persistence, verification, cancellation and timeout boundaries.

**Exit criteria:** Every task after restart either resumes exactly once with valid host scope and original durable outputs, or enters an explicit retryable/terminal state. No orphaned execution continues after cancellation/timeout; the UI receives accurate progress and final results.

### Phase C — Make chat generation durable and errors visible

**Findings:** F-002, F-021, F-003, F-004; test support F-005.

1. Define explicit message lifecycle states: placeholder, generating, checkpointed, interrupted, completed, unsaved and saved.
2. Add bounded stream checkpoints and startup recovery of interrupted assistant messages.
3. Propagate final `update_message` failures; retain exact generated text for retry and do not claim saved state before SQLite confirms it.
4. Catch errors from all pre-generation `start_turn` operations at the top-level send boundary.
5. Make startup/chat restoration failure visible and retryable.

**Exit criteria:** Crash during streaming restores the last durable partial answer with interrupted status; terminal persistence failure is visible and retryable; no unhandled pre-generation rejection; message/turn identity remains exact-once.

### Phase D — Restore source/data consistency across file intelligence

**Findings:** F-013, F-014, F-015, F-020, F-011, F-012, F-031.

1. Specify archive parent/child lifecycle and reference ownership before changing deletion logic.
2. Reconcile archive nesting policy with schema constraints through a reviewed migration plan; do not silently widen limits in code alone.
3. Repair vector-index self-healing so canonical embeddings are actually reinserted when vector rows are missing.
4. Bind document summaries to immutable source version and extractor version; invalidate stale map/reduce layers deterministically.
5. Align selectable legacy Office types with actual local extraction support.
6. Correct section provenance limits without losing section-to-chunk associations.
7. Benchmark real local Ollama embedding norms and run tiny-vector tests against the exact bundled SQLite/sqlite-vec build before changing vector validation or dependency versions.

**Exit criteria:** Re-index/delete/archive operations leave no orphaned child trees; schema and parser nesting policies agree; vector index can rebuild from canonical embeddings; cached summaries always match the source version; every selectable format has a tested path or explicit unsupported status; section provenance is preserved.

### Phase E — Apply IPC and WebView security/resource boundaries

**Findings:** F-028, F-010; supporting security verification from Stage 10.

1. Define separate development and production CSP policies from the actual required Tauri APIs, local assets and loopback Ollama access.
2. Validate CSP in packaged WebViews on each supported OS; do not use a permissive wildcard as a shortcut.
3. Replace unbounded JSONL line materialization with a bounded byte-oriented frame reader and enforce limits before Node writes.
4. Test exact-limit, over-limit, no-newline, malformed JSON and invalid UTF-8 cases; define deterministic pending-request failure and reader recovery behavior.
5. Complete deferred filesystem/archive adversarial validation from Stage 10 before release.

**Exit criteria:** Main WebView enforces a tested least-privilege policy; oversized frames cannot cause unbounded line allocation; malformed IPC fails closed without corrupting pending request correlation.

### Phase F — Complete core navigation, preview lifecycle and performance work

**Findings:** F-007, F-023, F-024, F-025, F-026, F-001, F-006, F-033, F-037.

1. Cancel preview retrieval on close/unmount and test that no stale UI update occurs.
2. Bind archive preview content to the exact selected entry/request so stale asynchronous completions cannot be attributed to another archive entry.
3. Add fine-grained Map/Reduce progress, total analysis budgets and resumable partial-result reporting for multi-document summaries.
4. Add persisted-chat selection/reopen navigation.
5. Batch attachment hydration during startup.
6. Reduce streaming transcript rescans and isolate incremental message rendering.
7. Reduce aggregate binary asset copies and benchmark peak memory.
8. Verify native picker concurrency and only then finalize F-006.
9. Refactor App.tsx into bounded services/hooks after behavioral contracts are covered by tests.

**Exit criteria:** Older chats reopen reliably; preview work cancels cleanly; startup IPC count and memory scale with batches rather than message count; streaming cost is incremental; native picker behavior is deterministic; refactoring does not change workflow semantics.

### Phase G — Dependency cleanup and release verification

**Findings:** F-030 plus all remaining open acceptance criteria.

1. Remove unused Mammoth dependency only after repository-wide reference checks; regenerate lockfile and verify DOCX fixtures.
2. Reconcile stale current-state and model configuration documentation while preserving historical design records (F-034).
2. Reassess PDF.js asset provenance/version alignment and dependency inventory from Stage 12.
3. Complete clean-clone install/build and offline packaging verification.
4. Run macOS Apple Silicon, macOS Intel if supported, Windows and Linux build/runtime matrix.
5. Run offline network-denial/packet-capture checks for extraction, OCR, Vision, embeddings and agent inference.
6. Complete transitive license/SBOM and vulnerability scans.

**Exit criteria:** Reproducible supported-platform builds; all declared features work with local resources and no cloud fallback; dependency/license/security inventory is complete; all P1 and release-blocking P2 acceptance criteria pass.

## 4. Suggested work-batch sizing

| Batch | Scope | Findings | Why grouped |
|---|---|---|---|
| 1 | Test harness and validation gate | F-005, F-029 | Establishes confidence and regression detection before lifecycle changes |
| 2 | Agent task lifecycle/recovery | F-008, F-009, F-018, F-019 | One shared state machine and host-scope contract |
| 3 | Cross-process model scheduling | F-016 | Depends on Agent Runtime lifecycle and cancellation contracts |
| 4 | Durable chat generation | F-002, F-021, F-003, F-004 | One end-to-end message state machine |
| 5 | File/storage consistency | F-013, F-014, F-015, F-020 | Shared document/archive/vector identity and migration concerns |
| 6 | File-format/provenance correctness | F-011, F-012, F-031 | Extraction and retrieval fidelity; F-031 gated on measurement |
| 7 | IPC/WebView hardening | F-028, F-010 | Security and bounded resource boundaries |
| 8 | Navigation, preview and performance | F-007, F-023, F-024, F-025, F-026 | UI lifecycle and measurable efficiency improvements |
| 9 | Architecture refactor and cleanup | F-001, F-006, F-030 | Safer after contracts/tests; F-006 requires behavior verification |

Batches may be combined when implementation dependencies and test coverage permit, but do not combine schema migrations, task lifecycle changes and large UI refactors into one unreviewable change.

## 5. Project-wide strengths to preserve

- Local-first architecture: Ollama loopback, local parser/OCR assets, Rust-owned SQLite/blob store and file-backed Agent Runtime persistence.
- Immutable attachment versions and scoped attachment/document reads.
- Transactional user-turn creation and attachment-reference promotion.
- Content-addressed blob identity and reference-aware cleanup for the covered paths.
- Hybrid lexical/vector retrieval with lexical fallback.
- Durable agent task/step/evidence records and task-scoped host bridge authorization.
- Explicit cancellation propagation for the normal agent task path.
- Dependency selection largely uses established maintained libraries rather than custom replacements; Stage 12 recommends keeping the core stack, with targeted cleanup/guardrails.

Preserve these strengths during fixes. Avoid a broad rewrite or replacing OfficeParser/Ollama/Mastra/sqlite-vec without a reproduced incompatibility and documented compatibility tests.

## 6. Audit limitations and release gates

The audit did not run the full application or validate real hardware/runtime behavior. The following remain unverified and must not be represented as passed:

- All 13-stage findings against source commits newer than `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- Actual app startup and sidecar packaging on each target OS.
- Full npm, Rust and Agent Runtime test/build results on the pinned source SHA.
- Crash recovery and cancellation at every Agent Runtime planning/worker/persistence boundary.
- SQLite busy/locked behavior under concurrent import, indexing, task progress and message writes.
- Archive traversal/bomb/fuzzing and filesystem race behavior.
- Real-world DOCX/PDF/XLSX/PPTX/EPUB/CSV/archive/image fixture fidelity and OCR/Vision quality.
- Ollama performance, context estimator accuracy, embedding norm distribution and sqlite-vec numerical ordering on the actual local model.
- Offline network-denial/packet-capture verification and complete transitive license/SBOM/vulnerability review.
- macOS/Windows/Linux packaged WebView CSP and capability behavior.
- User data migration and recovery behavior on an existing production database.

**Release recommendation:** Do not treat this audit as a release sign-off. Resolve all P1 findings, complete required P2 security/data-integrity/recovery work, run the full deterministic validation gate and packaged platform/offline test matrix, and document consciously accepted residual risks.

## 7. Source-of-truth and change policy

This report describes the source tree at the pinned SHA above. If the source branch has advanced, findings must be revalidated against the new commit before implementation planning is treated as current. This audit branch contains documentation only.

No source code, dependency manifest, lockfile, Tauri configuration, database schema, migration, user data or generated application asset was modified by the audit.

## 8. Canonical audit artifacts

- Baseline: `00_BASELINE.md`
- Stages 1–13: `01_REPOSITORY_ARCHITECTURE.md` through `13_INTEGRATION_AUDIT.md`
- Canonical findings and merge map: `FINDINGS_REGISTER.md`
- Stage checkpoints: `CHECKPOINTS/CHECKPOINT_00_BASELINE.md` through `CHECKPOINT_13_INTEGRATION.md`
- Final continuation checkpoint: `CHECKPOINTS/CHECKPOINT_14_FINAL_SYNTHESIS.md`


## 8. Stage 15 supplemental findings and audit limitations

The supplemental review added F-032–F-037 and opened additional source files that were not path-enumerated in the original stage reports. The active inventory is now 34 findings: 4 P1, 28 P2, 2 P3; 31 source-confirmed and 3 provisional. The three historical merged aliases remain unchanged.

The 600-second symptom has two independently confirmed source-level timing paths. First, explicit Vision analysis processes embedded images sequentially with a 120-second timeout per image (F-032); five timed-out images can accumulate approximately 600 seconds. Second, full-document Map-Reduce processes attached documents and model groups sequentially, also with a 120-second timeout per model call and no total analysis deadline (F-037); five timed-out model calls can likewise accumulate approximately 600 seconds. The exact user's failed run has not been reproduced from logs. F-037 applies to full-document summary/analysis requests, not background extraction alone. Do not present either mechanism as proven causation for a particular import.

Stage 15 also confirmed an archive preview stale-result race (F-033), stale architecture/model documents (F-034), incomplete CI branch/matrix coverage (F-035), CI branch mutation through automatic formatting commits (F-036), and missing overall progress/deadline for Map-Reduce (F-037).

### Remaining validation required before implementation sign-off

- The actual 12-file corpus has not been imported through the running app in this audit; it is reserved as a regression suite after the architecture fixes.
- No live Ollama timing/failure campaign has measured the 120-second Vision timeout or reproduced the exact 600-second failure.
- No real Rust HostBridge + Node Agent Runtime + SQLite document-analysis end-to-end run has been executed; the existing local smoke uses synthetic in-memory host fixtures.
- Crash injection, concurrent multi-window/process behavior, hostile archive and JSONL frame fuzzing, packaged macOS Apple Silicon run, Windows validation, and offline network-denial checks remain outstanding.
- The source baseline is pinned to `01672a87985bb4b9a932060cfa4ce68e39a19f9e`; re-pin and compare the live source HEAD before implementation.

This report is the current source-based audit and dependency-aware remediation roadmap. The implementation roadmap can now be planned against the 33-finding inventory, while the listed runtime/release checks remain explicit acceptance gates rather than silently assumed passes.
