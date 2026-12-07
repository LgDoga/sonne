# CHECKPOINT 13 — Cross-System Integration Audit

- Date: 2026-12-07
- Repository: \`LgDoga/sonne\`
- Audit branch: \`audit/sonne-full-project-audit\`
- Audited source branch: \`fix/agent-coverage-integrity-20261202\`
- Pinned source HEAD: \`01672a87985bb4b9a932060cfa4ce68e39a19f9e\`
- Source tree SHA: \`dfd1ca8405b68bc4ab4e090f143a12c995e69bc5\`
- Report: \`SONNE_AUDIT/13_INTEGRATION_AUDIT.md\`
- Register: \`SONNE_AUDIT/FINDINGS_REGISTER.md\`
- Method: read-only cross-system source inspection of React, Tauri command registration, Rust storage and Agent Runtime host, Node JSONL protocol, Mastra workflows, document processing and relevant prior audit reports.

## Components and files checked

- React/application: \`src/App.tsx\`, \`src/fileReader.ts\`, \`src/ollamaClient.ts\`, \`src/contextManager.ts\`, \`src/documentChunking.ts\`, \`src/documentSummaries.ts\`, attachment resolver and UI attachment/preview components.
- Tauri/bootstrap: \`src-tauri/src/lib.rs\`, \`src-tauri/src/agent_runtime.rs\`.
- Rust storage: \`src-tauri/src/storage/mod.rs\`, \`records.rs\`, \`commands.rs\`, \`processing.rs\`, \`archive.rs\`, \`tasks.rs\`, schema/reconciliation and blob-related modules.
- Node runtime: \`agent-runtime/src/index.ts\`, \`protocol.ts\`, \`host-bridge.ts\`, \`runtime.ts\`, \`mastra.ts\`, \`workflows/task-planning.ts\`, workers and tests.
- Prior reports correlated: Stages 2–12, especially file intelligence, storage, Ollama, Agent Runtime, memory/context and CI/dependency findings.
- Canonical source was pinned to the source SHA above; no source branch updates were silently incorporated.

## End-to-end flows traced

1. App startup → Rust storage initialization/recovery → Node sidecar/Mastra startup → React chat restoration and agent-task recovery.
2. File picker/drag-drop → import events → content-addressed blob/version/reference persistence → transactional \`start_turn\` promotion.
3. Exact immutable attachment read → OfficeParser/Tesseract/archive extraction → document/chunk/asset persistence → embeddings/FTS5/sqlite-vec.
4. Current/historical attachment resolution → scoped hybrid search → exact-version indexed/direct-read fallback → bounded provenance-labelled model context.
5. Comprehensive analysis → Map-Reduce summaries → persisted image assets → local Gemma Vision → durable Rust agent task → Mastra planning → leased worker execution → evidence verification → React analysis assembly.
6. Local Ollama streaming → transient React output → terminal SQLite assistant-message persistence.
7. User cancellation → AbortSignal → durable task cancellation flag → planning/execution polling and worker cancellation.
8. Restart, task recovery, chat deletion and sidecar shutdown boundaries.

## Commands/tests

- GitHub source reads at the pinned SHA and audit-branch report/register reads.
- No local shell commands or repository modifications.
- No \`npm test\`, Agent Runtime test/build, \`cargo test\`, \`cargo check\`, frontend build, benchmark or CI workflow was run.
- No application launch, Ollama request, OCR/Vision call, file fixture, database operation, migration, cancellation experiment or crash injection was run.

## Confirmed findings / changes

- **F-018 upgraded from PROVISIONAL to CONFIRMED (P2).** Planning tasks without a persisted plan are excluded from the canonical Rust/React recovery path. Mastra auto-recovery starts before an in-memory Rust task scope is assigned, while the host bridge rejects task RPCs without that scope. The exact restart behavior was not runtime-reproduced, but the source-level recovery paths are incomplete.
- **F-017 remains CONFIRMED (P1):** Rust execution IPC timeout does not cancel Node work and can clear host task scope while the worker remains active.
- **F-019 remains CONFIRMED (P1):** recovered completed step outputs are replaced with a reuse marker; React cannot rebuild the final analysis batches.
- **F-021/F-022 remain CONFIRMED (P2):** streaming output is not durably checkpointed and final assistant-message persistence failures are swallowed.
- **F-003/F-004/F-020/F-023 remain confirmed as documented in the register.**
- F-031 remains PROVISIONAL pending measurement of actual local Ollama embedding norms and exact bundled sqlite-vec behavior.
- No new finding ID was created; the cross-system recovery evidence strengthens F-018 and avoids duplicate records.

## Conclusions

The major application flows are connected and have useful identity, provenance, transactional persistence, local-only processing and evidence-validation controls. The main integration weaknesses are recovery across the Mastra↔Rust task-scope boundary, timeout/cancellation coordination, restoration of durable worker output, and durable assistant-message completion. Static review cannot establish actual end-to-end runtime success.

## NOT VERIFIED

- Actual Mastra workflow auto-restart behavior and crash timing.
- Runtime behavior for the F-017 >120-second timeout and task-scope loss.
- Recovered completed-worker output behavior in a real interrupted execution.
- Startup with missing Node sidecar, Ollama offline or selected model absent.
- Full real-world document fixture coverage and OCR/Vision/search quality.
- Concurrent SQLite lock behavior and deletion while background work is active.
- macOS/Windows/Linux packaged runtime and offline network-denial behavior.
- Local uncommitted working-tree changes and user database state.

## Next step

Stage 13 completes the 13-stage technical audit. The next step is a **final audit synthesis**: reconcile all stage reports and the findings register, remove duplicate/obsolete records, rank every valid finding from P0 to P3, group implementation work by dependency and risk, and produce a single prioritized remediation roadmap. Do not modify application source code until the user explicitly begins the implementation phase.

## Exact continuation instruction

Continue from this checkpoint. Read all 13 stage reports, all checkpoints and the complete findings register on \`audit/sonne-full-project-audit\`. Verify that every finding has one canonical ID, consistent severity/status, exact evidence and acceptance criteria; resolve duplicates and contradictions without deleting valid history. Produce the final master audit summary and prioritized remediation plan under \`SONNE_AUDIT/\`, with a table ordered from low-severity/small fixes to critical/large work and a separate recommended dependency-aware implementation order. Keep the source branch read-only and write only audit documentation to the audit branch.