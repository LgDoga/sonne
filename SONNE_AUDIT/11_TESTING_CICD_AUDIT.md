# 11 — Testing, CI/CD & Release Audit

- Date: 2026-12-07
- Repository: `LgDoga/sonne`
- Audit branch: `audit/sonne-full-project-audit`
- Audited source branch: `fix/agent-coverage-integrity-20261202`
- Pinned source HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Previous checkpoint: `SONNE_AUDIT/CHECKPOINTS/CHECKPOINT_10_SECURITY_RELIABILITY.md`
- Scope: test scripts and selected test files, Rust test commands, Agent Runtime test/build/smoke commands, build/package scripts, lockfiles, Tauri build hooks, CI workflow discovery and workflow-run evidence.
- Method: read-only GitHub source inspection. No tests, builds, installs, migrations or workflow reruns were executed.

## 1. Executive summary

The repository defines a useful local validation sequence for the root frontend and Rust crate:
- root Node tests;
- TypeScript + Vite production build;
- Rust formatting check;
- Rust tests and `cargo check`.

The Agent Runtime has a separate test/build/check sequence and a separate local smoke script. However, the root `npm run check` does not invoke the Agent Runtime test/build/check sequence or `integration:local`. This leaves the agent subsystem outside the documented single-command root validation gate.

No GitHub Actions workflow files were found at the conventional paths checked (`.github/workflows/ci.yml`, `test.yml`, `build.yml`, `release.yml`, `tauri.yml`), and no workflow runs were returned for the pinned source commit for either `push` or `pull_request`. Because repository tree enumeration was not available in this audit session, this is reported as “no workflow evidence located”, not a definitive proof that no workflow exists anywhere.

No test or build was run. Presence of scripts/tests is not evidence that they currently pass.

## 2. Root frontend test inventory

Evidence: root `package.json`.

Scripts:
- `test`: Node built-in test runner with explicit files:
  - `tests/contextManager.test.ts`
  - `tests/modelRouting.test.mjs`
  - `tests/routerV2.test.mjs`
  - `tests/ollamaLifecycle.test.ts`
  - `tests/ollamaMetrics.test.ts`
  - `tests/attachmentResolver.test.ts`
  - `tests/documentSummaryBudget.test.ts`
  - `tests/documentPipeline.test.ts`
- `build`: `tsc && vite build`.
- `check:rust:fmt`: `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`.
- `check:rust`: `cargo test --manifest-path src-tauri/Cargo.toml && cargo check --manifest-path src-tauri/Cargo.toml`.
- `check`: root test, frontend build, Rust fmt, Rust tests and Rust check in sequence.

At least `tests/contextManager.test.ts` and `tests/modelRouting.test.mjs` were directly fetched and inspected. Context manager tests cover token estimation/budgeting, history trimming, oversized prompts, document context fitting and full-document/image-analysis intent detection. Model routing tests exercise exact model identity and representative intent routes. The remaining six files are explicitly named by the script but were not fully reviewed in this stage.

### Coverage limitations visible from scripts

- Root test command is a fixed explicit list; newly added test files are not automatically discovered unless the script is updated.
- No root E2E/browser test command is declared in the inspected package manifest.
- No frontend component-rendering test framework or test script is declared in the inspected root manifest.
- No coverage collection/threshold command is declared.
- These are inventory observations, not proof that no additional external/manual test process exists.

## 3. Rust test/build validation

Evidence: root `package.json` and `src-tauri/Cargo.toml`.

The root check script includes:
1. `cargo fmt -- --check`;
2. `cargo test`;
3. `cargo check`.

Cargo manifest defines a Tauri Rust library crate and dependencies for Tauri, SQLite, archive processing, hashing and sqlite-vec. A committed `src-tauri/Cargo.lock` exists.

**NOT VERIFIED:** exact Rust test inventory and coverage by module; whether integration tests under `src-tauri/tests` exist; whether all tests pass on the pinned SHA; whether tests require a GUI/display or platform services; clean Cargo cache/offline reproducibility; macOS/Windows/Linux matrix.

No Rust test, format check or build was run in this stage.

## 4. Agent Runtime tests and local smoke

Evidence: `agent-runtime/package.json`.

Agent Runtime declares:
- `test`: `tsx --test test/*.test.ts`;
- `build`: `tsc -p tsconfig.json`;
- `check`: test + build + `node --check scripts/local-smoke.mjs`;
- `integration:local`: build + execute `scripts/local-smoke.mjs`.

The root package has a `prepare:agent-runtime` script, and Tauri's `beforeDevCommand` builds the runtime before starting Vite. Tauri's `beforeBuildCommand` runs root build and `prepare:agent-runtime`.

### F-029 — Root validation gate omits Agent Runtime test and integration checks

- Category: Testing / CI validation gap
- Component: root validation scripts and Agent Runtime
- Severity: P2 — Medium
- Status: CONFIRMED
- Evidence: `package.json` root `check` script includes only root tests, frontend build, Rust formatting, Rust tests and Rust check. It does not call `npm --prefix agent-runtime run check` or `npm --prefix agent-runtime run integration:local`. The separate Agent Runtime manifest defines those commands.
- Mechanism: A developer or automation invoking only the documented root `npm run check` can receive a green result without executing the Agent Runtime's dedicated tests or local integration smoke.
- Root cause: validation gates are split across package manifests and not composed into the root check.
- Impact: Agent-specific regressions can evade the repository's top-level validation sequence.
- Reproduction: inspect the two package manifests; no runtime reproduction is required to establish script composition.
- Recommended direction: decide which Agent Runtime checks belong in the standard gate; add a deterministic offline/mock integration test to normal validation and keep any Ollama-dependent smoke as a separately named opt-in test with explicit prerequisites.
- Acceptance criteria: documented root validation either invokes all required Agent Runtime tests/build checks or clearly reports the separate required commands; CI executes the required set; integration smoke distinguishes local mocked tests from tests requiring Ollama/models.
- Related findings: F-008, F-009, F-016–F-019 and F-027.
- Discovered during: Stage 11 — Testing, CI/CD & Release.

### Local smoke limitations

The script `agent-runtime/scripts/local-smoke.mjs` is syntax-checked by `agent-runtime check` but is executed only by `integration:local`. Its behavior and prerequisites must be inspected and exercised in a dedicated runtime validation environment. The script itself was not available in the fetched source response during this pass; its behavior is NOT VERIFIED.

## 5. Build and release packaging

Evidence:
- `src-tauri/tauri.conf.json`
- `scripts/prepare-agent-runtime.mjs`
- root and Agent Runtime package manifests
- root and Agent Runtime package-lock files
- `src-tauri/Cargo.lock`

Tauri configuration:
- `beforeDevCommand`: builds Agent Runtime then starts Vite.
- `beforeBuildCommand`: builds frontend and invokes `prepare:agent-runtime`.
- frontend output: `../dist`.
- external binary: `binaries/sonne-node`.
- resources: `agent-runtime-bundle/`.
- bundle targets: `all`.

The prepare script:
- installs Agent Runtime development dependencies using `npm install --no-audit --no-fund`;
- compiles the runtime;
- recreates an isolated production bundle directory;
- copies package metadata, lockfile and compiled dist;
- installs production-only dependencies in that bundle;
- copies the current host Node executable into a target-triple-named sidecar;
- verifies size, SHA-256 and Node version;
- rejects cross-compiling the bundled Node sidecar when requested target differs from host.

Important consequences:
- Packaging is not a pure read-only operation: the script removes/recreates `src-tauri/agent-runtime-bundle`, writes a sidecar binary and runs npm installs. It is part of build/release, not an audit-safe command.
- The script uses `npm install`, not an explicitly frozen `npm ci`, for both runtime dependency installation phases. Lockfiles exist, but a strict immutable-install guarantee is not established by the script itself.
- Build depends on Node 24.12+ and on a host-compatible Node executable; cross-target packaging is explicitly rejected.
- A production runtime bundle is generated during build and requires dependency installation. Offline clean-clone packaging is therefore NOT VERIFIED and likely requires pre-populated caches or a different controlled build process; no conclusion of impossibility is made without testing.
- The manifest includes a generated timestamp, so the generated runtime bundle manifest is not byte-for-byte reproducible across builds without normalization.

No build or packaging script was run.

## 6. CI/CD workflow and run evidence

Conventional workflow paths checked on the pinned source branch:
- `.github/workflows/ci.yml`
- `.github/workflows/test.yml`
- `.github/workflows/build.yml`
- `.github/workflows/release.yml`
- `.github/workflows/tauri.yml`

All returned NOT_FOUND. GitHub Actions workflow-run lookup for source commit `01672a87985bb4b9a932060cfa4ce68e39a19f9e` returned no runs for both `push` and `pull_request`.

Because full repository tree enumeration was unavailable, the conclusion is deliberately limited:
- No CI workflow configuration or run evidence was located through the inspected paths/API calls.
- It is NOT VERIFIED whether workflows exist under nonstandard filenames, whether workflows are disabled, or whether runs are associated through another trigger/ref.
- No passing CI status is claimed.

## 7. Lockfiles and clean-clone reproducibility

Observed:
- root `package-lock.json` exists;
- `agent-runtime/package-lock.json` exists (lockfileVersion 3);
- `src-tauri/Cargo.lock` exists (Cargo lockfile version 4).

The lockfiles provide pinned dependency resolution metadata and integrity/checksum fields. Their presence is a positive reproducibility control.

NOT VERIFIED:
- `npm ci` succeeds from clean caches and on supported operating systems;
- Cargo `--locked` build/test succeeds;
- lockfile consistency with manifests;
- install scripts and optional native dependencies across platforms;
- clean clone with no generated `dist`, sidecar or runtime bundle;
- fully offline dependency installation;
- deterministic package artifacts.

The current build hook runs npm install, so clean and offline behavior requires an actual isolated build test.

## 8. Platform support assessment

Tauri bundle target is configured as `all`, and icon resources include macOS `.icns` and Windows `.ico`. The sidecar script names output using the Rust host target triple and explicitly disallows cross-compiling the Node sidecar.

This shows packaging intent, not verified platform support.

NOT VERIFIED:
- successful Apple Silicon arm64 build and launch;
- Intel macOS build;
- Windows x64 build and launch;
- Linux build and launch;
- WebView runtime compatibility;
- SQLite bundled/native extension behavior per platform;
- sidecar executable permissions/signing/notarization;
- Ollama integration on each OS;
- actual release artifacts and smoke tests.

## 9. Findings

- F-029 — Root validation gate omits Agent Runtime test and integration checks (P2, CONFIRMED).

No additional finding was created for missing CI because the full workflow tree could not be enumerated. It remains a documented audit limitation / provisional concern rather than a confirmed absence.

## 10. Required validation before release

1. Run `npm ci` at root and in Agent Runtime from a clean clone.
2. Run root `npm run check` and separately `npm --prefix agent-runtime run check`.
3. Run `npm --prefix agent-runtime run integration:local` with a documented local Ollama/model fixture or deterministic mock.
4. Execute Rust tests/checks with `--locked` and collect test output.
5. Add/inspect CI workflow inventory and require checks for frontend, Rust and Agent Runtime.
6. Build packaged artifacts on native macOS arm64 and Windows x64 hosts; do not rely on cross-compilation for the bundled Node sidecar.
7. Launch each packaged artifact and exercise startup, sidecar spawn, local Ollama, file import/preview, database migrations and shutdown.
8. Verify offline build behavior using an isolated environment with network disabled and pre-provisioned caches.
9. Record artifact hashes, toolchain versions, workflow run IDs and logs.
10. Ensure F-028 CSP and F-027 bounded IPC framing are included in release acceptance.

## 11. Stage conclusion

The project has a meaningful root validation command and separate Agent Runtime checks, committed lockfiles and a deliberate Tauri sidecar packaging pipeline. The most concrete testing gap is that the root validation gate omits the Agent Runtime's own checks (F-029). No CI workflow or run evidence was located, but repository-wide absence cannot be asserted because complete tree enumeration was unavailable. Build, test pass status, clean-clone reproducibility, offline packaging and native platform release readiness remain NOT VERIFIED.

No source code, configuration, dependency, lockfile, migration, generated bundle or user data was modified.
