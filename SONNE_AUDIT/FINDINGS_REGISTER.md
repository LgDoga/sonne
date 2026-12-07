# SONNE — Findings Register

- Audit branch: `audit/sonne-full-project-audit`
- Source baseline: `fix/agent-coverage-integrity-20261202` @ `01672a87985bb4b9a932060cfa4ce68e39a19f9e`
- Last updated: 2026-12-07
- New audit IDs start at `F-001`.

## Status definitions

- **CONFIRMED** — supported by current source evidence and/or reproducible test.
- **PROVISIONAL** — credible evidence exists, but impact, reachability, or reproduction is not established.
- **FALSE POSITIVE** — investigated and disproved.

Severity: P0 Critical, P1 High, P2 Medium, P3 Low.

## Register

| ID | Title | Category | Component | Severity | Status | Audit stage | Detail |
|---|---|---|---|---|---|---|---|
| F-001 | App.tsx is an oversized application orchestration boundary | Architecture / Maintainability | React frontend | P2 | CONFIRMED | 01 — Architecture | [01_REPOSITORY_ARCHITECTURE.md](01_REPOSITORY_ARCHITECTURE.md#5-confirmed-architecture-finding) |

### F-001 — App.tsx is an oversized application orchestration boundary

- **Category:** Architecture / Maintainability
- **Component:** React frontend / application orchestration
- **Severity:** P2 — Medium
- **Status:** CONFIRMED
- **Evidence level:** source-confirmed (static inspection; not a runtime failure)
- **Scope:** The top-level React application owns chat/session restoration, agent recovery, model loading, message-send orchestration, persistence coordination, attachment processing, Ollama stream lifecycle, cancellation and progress polling.
- **Affected files and lines:** `src/App.tsx` (2,972 lines at audited source SHA); App component begins around line 592; chat restore around 617–699; agent recovery 700–770; send orchestration 922 onward; attachment processing call sites around 1408–1419 and 1712; agent lifecycle 2374–2435; Ollama stream 2697 onward.
- **Technical evidence:** The above responsibilities and direct Tauri/Ollama calls are implemented inside the same top-level component. The component imports file processing, document summaries, attachment resolution, model routing, context management, Ollama client/lifecycle and multiple UI components.
- **Trigger / reproduction conditions:** Structural finding; inspect the top-level component and its async orchestration call sites. No user-visible runtime reproduction is asserted.
- **Mechanism:** Multiple domain workflows and lifecycle responsibilities are coordinated from one React component and share its state/ref/effect environment.
- **Root cause:** Application orchestration is concentrated in the top-level view rather than separated behind cohesive application services and narrower state owners.
- **System impact:** High change coupling, difficult isolated testing, greater cognitive load, and increased risk of regressions across unrelated chat/file/agent/stream workflows when the top-level component changes.
- **Potential consequences:** Async cleanup or cancellation regressions, state synchronization defects, and slower/less reliable feature development as the application grows. These are risks, not separately confirmed runtime bugs.
- **Recommended fix direction:** In a later implementation roadmap, extract bounded services/hooks for chat/session, generation, attachments/document workflow and agent task lifecycle. Preserve current IPC/data contracts and add behavior tests before refactoring; do not perform a broad rewrite.
- **Dependencies / related findings:** Stages 2 (frontend lifecycle), 3 (IPC/backend), 4 (file pipeline), 7 (agent runtime), 13 (cross-system integration).
- **Acceptance criteria:** The top-level view primarily composes UI; extracted orchestration boundaries have explicit inputs/outputs; async cleanup and cancellation are owned by the relevant workflow; unit/integration tests cover chat, attachment, agent and streaming paths; no behavior regressions.
- **Discovered during:** Stage 1 — Repository Architecture.
- **Last revalidated at commit:** `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.


## Historical leads awaiting revalidation

The previous audit artifacts in `docs/TECHNICAL_AUDIT_2026-12-02.md`, `docs/AUDIT_FINDINGS_INDEX_2026-12-02.md` and `docs/AUDIT_CHECKPOINTS_2026-12-02.md` contain many `S*`, `R*`, `C*`, `D*` and `ST*` records. They are not copied into this register as confirmed findings. Each relevant item must be traced against the current source commit, checked for fixes/regressions/duplicates, then assigned a new `F-###` ID only if it remains valid.

## Required finding template

### F-XXX — [short title]

- **Category:**
- **Component:**
- **Severity:** P0 / P1 / P2 / P3
- **Status:** CONFIRMED / PROVISIONAL / FALSE POSITIVE
- **Evidence level:** source-confirmed / test-reproduced / runtime-reproduced / not verified
- **Scope:**
- **Affected files and lines:**
- **Technical evidence:**
- **Trigger / reproduction conditions:**
- **Mechanism:**
- **Root cause:**
- **System impact:**
- **Potential consequences:**
- **Recommended fix direction (not implementation):**
- **Dependencies / related findings:**
- **Acceptance criteria:**
- **Discovered during:**
- **Last revalidated at commit:**
