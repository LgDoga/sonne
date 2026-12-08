# Sonne Testing and Acceptance Gates

This document defines what evidence is needed before a Sonne task is called complete. It does not claim that the commands below have run for the current documentation commit.

## Current limitation

The root `npm run check` runs root tests, frontend build, Rust formatting, Rust tests, and Cargo check. It does **not** run the nested Agent Runtime check. The historical audit records this as `F-029`; always run the Agent Runtime gate explicitly when that subsystem is affected.

Current GitHub workflows also do not make this branch a reliable proof of a full current matrix. Treat a passing or absent historical workflow as insufficient unless the run is tied to the exact commit and required paths.

## Standard local gates

Install dependencies in both project roots before first use, using the lockfiles. Do not substitute an installation success for validation.

| Scope | Required command | Purpose |
|---|---|---|
| Root unit tests | `npm run test` | Root Node test suite. |
| Frontend typecheck/build | `npm run build` | TypeScript and Vite production build. |
| Rust formatting | `npm run check:rust:fmt` | Read-only formatting validation. |
| Rust tests and check | `npm run check:rust` | Tauri/Rust test and compile validation. |
| Agent Runtime | `npm run check --prefix agent-runtime` | Agent tests, TypeScript build, and local-smoke syntax check. |
| Combined root gate | `npm run check` | Convenience gate only; run the Agent Runtime gate separately. |

Run the smallest relevant subset while developing, then the affected cross-boundary gates before completion. Record command, exit status, commit SHA, and any skipped check in the task report and `PROGRESS.md`.

## F-016 acceptance matrix

F-016 cannot be closed until all applicable checks pass on the same implementation commit.

| Requirement | Evidence |
|---|---|
| Scheduler single-owner behavior | Rust tests cover priority, cancellation, lease expiry, renewal, release, and re-acquisition. An expired/lost token cannot keep an active lease. |
| Frontend renewal rejection | A test proves renewal rejection aborts the active fetch/stream, clears the timer, and releases exactly once. |
| Frontend renewal hang | A test proves a non-settling renewal reaches a bounded deadline before the lease TTL, aborts the active fetch/stream, and releases exactly once. |
| Agent Runtime renewal rejection | `agent-runtime/test/ollama-scheduler-fetch.test.ts` proves active stream abort and exactly-once release. |
| Agent Runtime renewal hang | The same suite proves a never-resolving renew request reaches its watchdog deadline, aborts the stream, releases once, and cannot leave `renewing` stuck. |
| Caller cancellation | Tests prove cancellation while acquiring and while streaming cancels/releases safely without a late-acquire leak. |
| Cross-layer regression | Run root tests/build, Rust checks, and the explicit Agent Runtime check after the implementation. |
| Manual local smoke, if Ollama is available | Start competing frontend/Agent/Vision requests, cancel one, and confirm no concurrent inference survives a lost lease. Mark this skipped rather than fabricating it when Ollama is unavailable. |

The renewal deadline must be derived from and remain safely below the scheduler lease lifetime; do not hard-code a magic value without documenting that relationship.

## Roadmap-stage evidence

| Area | Minimum evidence before completion |
|---|---|
| File formats | Real fixtures for every advertised format; unsupported input must have explicit failure/unsupported status. |
| OCR and Vision | Asset inventory; per-asset status; retry/cancellation tests; source location and final-answer use verified. |
| Storage/recovery | Restart, interrupted write, cancellation, retry, delete, reconciliation, migration, and import/export tests as applicable. |
| Security/permissions | Both allow and deny cases; actual Tauri/packaged WebView checks for CSP/capability changes. |
| Large files/performance | Representative and damaged fixtures; peak-memory/time measurements; cancellation and crash/restart evidence. |
| Cross-platform claim | Separate recorded results for macOS and Windows. |
| Release/offline claim | Packaged-app and network-denial evidence, not only a source build. |

## Documentation-only commits

For a documentation-only commit, verify that the changed Markdown files are complete, links/paths are intentional, the Git diff contains no application code, and the commit targets the intended branch. Do not claim runtime tests passed unless they were run.
