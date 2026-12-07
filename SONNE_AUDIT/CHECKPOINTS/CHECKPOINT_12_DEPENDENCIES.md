# CHECKPOINT 12 — Dependencies & Libraries

- Date: 2026-12-07
- Repository: LgDoga/sonne
- Audit branch: audit/sonne-full-project-audit
- Audited source branch: fix/agent-coverage-integrity-20261202
- Pinned source HEAD: 01672a87985bb4b9a932060cfa4ce68e39a19f9e
- Audit branch HEAD before this stage: 04a2449e24839c63c259a43a97fd9f0e2426525b
- Report: SONNE_AUDIT/12_DEPENDENCIES_AUDIT.md
- Register: SONNE_AUDIT/FINDINGS_REGISTER.md
- Method: read-only GitHub source/lockfile inspection plus official upstream docs, release notes and issue/license research. No dependency installs, builds, tests, benchmarks or runtime calls.

## Source files/manifests inspected

- Root package.json and package-lock.json.
- agent-runtime/package.json and agent-runtime/package-lock.json.
- src-tauri/Cargo.toml and src-tauri/Cargo.lock.
- src/fileReader.ts — OfficeParser, Tesseract.js, local PDF/OCR paths, parser configuration.
- src/ollamaClient.ts — Ollama browser client, local host, abortable fetch, chat, Vision and embeddings.
- src/documentChunking.ts and src/documentSummaries.ts.
- src/App.tsx and relevant React components.
- agent-runtime/src/index.ts, mastra.ts, config.ts, local-gateway.ts, privacy.ts, supervisor.ts, workers and workflows.
- src-tauri/src/lib.rs, storage/mod.rs, storage/archive.rs, storage/processing.rs and storage/schema.rs.
- Runtime TypeScript/JavaScript source inventory checked for Mammoth imports/calls; no use found.
- Repository tree at source SHA: 405 tracked files; 60 runtime TS/TSX/Rust source files.

## Main conclusions

- OfficeParser 8.9.0 is the active unified parser and is appropriately configured with remote assets disabled and local PDF.js/Tesseract resources.
- Mammoth 1.13.0 is declared in root dependencies but no runtime import/call was found. Registered F-030 (P3, CONFIRMED).
- pdfjs-dist 6.5.438 is OfficeParser's exact dependency and the app points at vendored PDF.js assets. Keep version alignment; add asset provenance/checksum verification.
- Tesseract.js 7.0.0 is directly used for OCR and local worker/core/lang assets exist.
- Ollama JS 0.6.4 is used through its browser client with a custom abort-aware fetch, local loopback host and abortable streams.
- Mastra 1.86.0, LibSQL 1.32.0, AI SDK OpenAI-compatible 3.0.96 and Zod 4.6.7 are actively used. Mastra persistence uses an absolute file-backed LibSQL URL; model provider uses Ollama loopback. No explicit EE import was found; maintain license awareness for Mastra /ee/ modules.
- rusqlite 0.43.0 uses bundled SQLite. sqlite-vec is pinned exactly to 0.1.9 and embedded through the documented Rust auto-extension registration pattern.
- sqlite-vec upstream issue #324 reports non-finite cosine distances for very small finite float32 vectors in v0.1.9; PR #338 proposing double precision accumulation was open at audit time. Sonne rejects non-finite values but does not enforce a lower norm bound; actual Ollama embedding norm distribution was not measured. Registered F-031 (P2, PROVISIONAL).
- Tauri/React/Vite/TypeScript/PrismJS and archive crates are used and no replacement is justified.
- Lockfile metadata provides exact resolved versions and npm package licenses for direct JS dependencies; a full transitive SBOM/legal review remains NOT VERIFIED.

## Findings registered

- F-030 — Mammoth is a declared but unused DOCX dependency (P3, CONFIRMED).
- F-031 — sqlite-vec 0.1.9 cosine distance has an upstream small-norm numerical risk (P2, PROVISIONAL).

## Commands/tests

- Read-only GitHub tree/file/lockfile reads.
- Public upstream documentation, release, license and issue/PR research.
- No npm install/audit/test/build, cargo test/check/audit, local Ollama call, OCR/PDF fixture, offline test or benchmark was run.

## NOT VERIFIED

- Actual runtime network behavior with network disabled.
- PDF.js/Tesseract vendored asset checksums against exact package tarballs.
- Full OfficeParser format/fixture fidelity and OCR quality.
- Actual Nomic embedding norm distribution and numerical KNN behavior on Sonne's bundled SQLite/sqlite-vec.
- Native macOS arm64, Intel macOS, Windows and Linux build/launch.
- Full transitive license/SBOM and vulnerability scan.
- Exact runtime telemetry behavior for all transitive Mastra/OTel packages.
- Clean install and build reproducibility after any dependency removal.

## Next stage

Stage 13 — Cross-System Integration Audit.

## Exact continuation instruction

Continue from this checkpoint. Perform the mandatory cross-system integration audit against the same pinned source SHA unless the user explicitly selects a newer source commit. Trace complete user workflows across React, Tauri IPC, Rust storage, file parsing/OCR/assets, embeddings/FTS5/sqlite-vec retrieval, Ollama, Mastra/Agent Runtime, durable state and final UI persistence. Cover chat create/restore/switch/delete; attachment import, processing, indexing, retrieval and citations; agent planning/execution/recovery/cancellation; errors and shutdown. Correlate findings already registered (F-001–F-031), avoid duplicates, and distinguish confirmed cross-boundary defects from unresolved hypotheses. Produce SONNE_AUDIT/13_INTEGRATION_AUDIT.md, update FINDINGS_REGISTER.md only with evidence-backed new IDs, and create CHECKPOINT_13_INTEGRATION.md. Keep all writes exclusively in SONNE_AUDIT/ on audit/sonne-full-project-audit; do not modify source code, dependencies, configuration, databases, assets or user data.
