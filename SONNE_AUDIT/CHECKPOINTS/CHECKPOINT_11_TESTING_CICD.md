# CHECKPOINT 11 — Testing, CI/CD & Release

- Date: 2026-12-07
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Report: SONNE_AUDIT/11_TESTING_CICD_AUDIT.md
- Register: SONNE_AUDIT/FINDINGS_REGISTER.md
- Method: read-only GitHub source inspection. No builds, tests, installs, workflow reruns or local environment mutations.

## Files inspected

- package.json — root test/build/check scripts and dependencies.
- agent-runtime/package.json — Agent Runtime test/build/check/local integration scripts.
- src-tauri/Cargo.toml — Rust crate and dependency manifest.
- src-tauri/tauri.conf.json — Tauri beforeDev/beforeBuild hooks, frontend output, sidecar and resource packaging.
- vite.config.ts — frontend dev server configuration.
- README.md — documented local validation commands and requirements.
- scripts/prepare-agent-runtime.mjs — runtime bundle and Node sidecar preparation.
- tests/contextManager.test.ts — context budget/history/document prompt test examples.
- tests/modelRouting.test.mjs — exact model identity and intent routing test examples.
- package-lock.json, agent-runtime/package-lock.json, src-tauri/Cargo.lock — lockfile presence and metadata.
- Conventional workflow paths queried: .github/workflows/ci.yml, test.yml, build.yml, release.yml, tauri.yml (all NOT_FOUND).

## Main conclusions

- Root npm check includes root Node tests, TypeScript/Vite build, Rust formatting, Rust tests and cargo check.
- Root test script explicitly lists eight test files; no automatic discovery is implied.
- Agent Runtime separately defines test, build, check and integration:local scripts.
- Root npm check does not invoke Agent Runtime test/build/check or integration:local. Registered F-029 (P2, CONFIRMED).
- Tauri beforeDev builds Agent Runtime; beforeBuild builds frontend and runs prepare:agent-runtime.
- prepare-agent-runtime.mjs mutates generated bundle/sidecar paths and runs npm install; it must not be used during this read-only audit.
- Sidecar preparation requires Node >=24.12 and rejects cross-target sidecar generation.
- Root, Agent Runtime and Cargo lockfiles are present.
- No CI workflow config was found at five conventional paths. Workflow-run lookup for the pinned source commit returned no push or pull_request runs. Full repository tree enumeration was unavailable, so repository-wide absence of CI is NOT VERIFIED.
- No tests/builds were executed. No passing status or platform readiness is claimed.

## Findings registered

- F-029 — Root validation gate omits Agent Runtime test and integration checks (P2, CONFIRMED).

## Commands/tests

- Read-only GitHub file fetches and workflow-run lookups.
- No npm test/build/install, cargo test/check/fmt, local smoke, CI rerun, clean-clone test, offline test or packaging command was executed.

## NOT VERIFIED

- Complete Rust and Agent Runtime test inventory.
- Whether all existing tests pass at the pinned source SHA.
- Complete GitHub Actions workflow tree and nonstandard workflow names.
- Clean clone, npm ci, cargo --locked and offline build.
- Actual Agent Runtime local smoke behavior and Ollama prerequisites.
- Apple Silicon, Intel macOS, Windows and Linux native builds.
- Packaged sidecar signing/notarization, runtime launch and release artifacts.
- E2E/UI coverage, coverage thresholds and actual CI run history.

## Next stage

Stage 12 — Dependencies & Libraries.

## Exact continuation instruction

Continue from this checkpoint. Audit all important dependencies actually present in root and Agent Runtime manifests/lockfiles and Rust Cargo.toml/Cargo.lock. Prioritize OfficeParser, Mammoth, PDF.js, Tesseract.js, sqlite-vec, rusqlite, Tauri, Ollama JS client, Mastra and AI SDK provider packages. Trace actual imports and call sites before rating a dependency. Research official documentation, repository maintenance/release activity, license, offline/local compatibility, Apple Silicon/macOS/Windows support, known limitations and alternatives. Use current authoritative sources and clearly separate code facts from external research. Do not recommend replacement without a concrete integration or capability gap. Produce SONNE_AUDIT/12_DEPENDENCIES_AUDIT.md, update FINDINGS_REGISTER.md only with evidence-backed unique IDs, and create CHECKPOINT_12_DEPENDENCIES.md. Keep all writes exclusively in SONNE_AUDIT/ on audit/sonne-full-project-audit; no source/config/dependency changes.
