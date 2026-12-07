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

No new findings have been finalized at baseline. This does **not** mean the project has no defects; the detailed stages have not yet been completed.

| ID | Title | Category | Component | Severity | Status | Audit stage | Detail |
|---|---|---|---|---|---|---|---|
| — | — | — | — | — | — | — | No entries yet |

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
