# CHECKPOINT 10 — Security & Reliability

- Date: 2026-12-07
- Stage: 10 — Security & Reliability
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Report: SONNE_AUDIT/10_SECURITY_RELIABILITY_AUDIT.md
- Register: SONNE_AUDIT/FINDINGS_REGISTER.md
- Evidence type: read-only GitHub source/configuration inspection plus official Tauri v2 security documentation. No source/config/dependency writes and no runtime tests.

## Files and components inspected

- src-tauri/tauri.conf.json — main WebView CSP configuration.
- src-tauri/capabilities/default.json — main-window capability and permission list.
- src-tauri/src/lib.rs — registered Tauri commands, plugin initialization and application setup.
- src-tauri/src/storage/preview.rs — custom preview URI scheme, reference authorization, MIME handling, CSP, range limits.
- src-tauri/src/storage/mod.rs — storage root, SQLite initialization and schema migration boundary.
- src-tauri/src/storage/blobs.rs — storage directory, symlink and blob path validation.
- src-tauri/src/storage/import.rs — selected-file validation, import size limits, import journal and transaction.
- src-tauri/src/storage/archive.rs — ZIP/TAR/GZIP extraction, traversal checks, symlink/special-file handling, recursive budgets.
- src-tauri/src/storage/attachments.rs — attachment reference authorization and preview lookup.
- src-tauri/src/storage/processing.rs — exact attachment asset authorization and 16 MiB asset read limit.
- src-tauri/src/agent_runtime.rs — Node sidecar process launch, environment, JSONL framing, host task scope.
- agent-runtime/src/index.ts — Node JSONL input line handling and telemetry startup order.
- agent-runtime/src/protocol.ts — Zod runtime command schemas and secondary frame-size validation.
- agent-runtime/src/host-bridge.ts — host method allowlist, response validation, task scope.
- agent-runtime/src/privacy.ts — telemetry opt-out defaults.
- package.json, agent-runtime/package.json, package-lock.json, src-tauri/Cargo.toml, Cargo.lock — dependency manifests and lockfiles.

## Main conclusions

- Confirmed security hardening gap F-028: main WebView CSP is explicitly null in Tauri configuration. The preview response has its own restrictive CSP, which does not replace the main document policy.
- F-027 remains PROVISIONAL for practical exploitability: both Rust and Node receive line-based strings before enforcing frame-size limits. The source ordering is confirmed; oversized/no-newline behavior and actual memory impact were not tested.
- Positive controls: main-window capability is narrowly declared; no shell/filesystem plugin permission is present in the inspected capability; blob storage rejects symlinked directories/targets and validates canonical containment; preview resolves authorized references rather than raw paths and limits MIME/ranges; archive extraction has traversal checks, link/special-file rejection, 10k entry limit, 512 MiB per-entry cap, 1 GiB recursive total cap and depth 32; sidecar is spawned without a shell; host calls use a method allowlist and Rust-assigned task scope; telemetry defaults are disabled before dynamic Mastra imports.
- No remote exploit, arbitrary code execution or data exfiltration was demonstrated.
- Dependency lockfiles are present, but vulnerability/advisory scans were not run.
- No runtime security certification is claimed.

## Findings registered

- F-028 — Main Tauri WebView has no configured Content Security Policy (P2, CONFIRMED).

## Commands and tests

- Read-only GitHub fetches at pinned source branch/ref.
- Read official Tauri v2 CSP and configuration documentation.
- No npm audit, cargo audit, OSV scan, build, test, fuzzing, WebView runtime inspection, network capture, crash injection or symlink race test was run.
- No migration, destructive command, source change, dependency change or configuration change was made.

## NOT VERIFIED

- Effective CSP response headers in development and packaged macOS/Windows WebViews.
- Complete inventory of platform-specific capabilities and generated permissions.
- Full bounds/authorization audit for every registered Tauri command.
- Adversarial archive fuzzing, ZIP64 and pathological decompression CPU behavior.
- Symlink/reparse-point race behavior under concurrent local mutation.
- Rust/Node IPC oversized/no-newline frame memory bounds.
- HTML/Markdown/PDF preview rendering behavior for malicious documents.
- Network capture proving all model/agent traffic remains local.
- npm/Cargo vulnerability advisory scans and dependency reachability.
- Release sidecar provenance/signature and file permissions.
- Crash/cancellation fault injection across storage and agent workflows.

## Next stage

Stage 11 — Testing, CI/CD & Release.

## Exact continuation instruction

Continue from this checkpoint and inspect the pinned source branch at 01672a87985bb4b9a932060cfa4ce68e39a19f9e. Audit frontend, Rust, Agent Runtime and integration test inventories; fixtures; offline behavior; CI workflows; build/release scripts; lockfile reproducibility; clean-clone build assumptions; macOS Apple Silicon packaging and Windows support claims. Inspect workflow YAML and scripts rather than inferring behavior from names. Check actual CI run evidence if GitHub exposes it, but do not run builds or tests that mutate the checkout or install dependencies. Record what is configured versus what has actually passed. Carry F-028 into release/security acceptance criteria and F-027 into adversarial IPC tests. Create SONNE_AUDIT/11_TESTING_CICD_AUDIT.md, update FINDINGS_REGISTER.md only with evidence-backed unique IDs, and create CHECKPOINT_11_TESTING_CICD.md. Keep all writes exclusively under SONNE_AUDIT/ on audit/sonne-full-project-audit; do not modify application source, configuration, dependencies or user data.
