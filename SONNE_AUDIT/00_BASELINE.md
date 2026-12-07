# SONNE — Baseline / Етап 0: фіксація реального стану

- Дата перевірки: 2026-12-07
- Репозиторій: [LgDoga/sonne](https://github.com/LgDoga/sonne)
- Audit branch: `audit/sonne-full-project-audit`
- Базова гілка коду: `fix/agent-coverage-integrity-20261202`
- Зафіксований HEAD: [`01672a87985bb4b9a932060cfa4ce68e39a19f9e`](https://github.com/LgDoga/sonne/commit/01672a87985bb4b9a932060cfa4ce68e39a19f9e)
- HEAD commit date: 2026-12-06T22:37:52Z
- HEAD commit message: `wip(agent): checkpoint coverage integrity changes (tests pending)`
- Tree SHA: `dfd1ca8405b68bc4ab4e090f143a12c995e69bc5`
- Джерело: GitHub remote repository API; локальна робоча копія недоступна цій сесії.

## 1. Межі та метод перевірки

Цей baseline фіксує віддалений стан GitHub на момент початку нового аудиту. У цій сесії підтверджено доступ до читання та запису GitHub: права репозиторію включають `admin`, `maintain`, `pull`, `push`. Створено окрему гілку для документації аудиту.

**Заборона на зміни вихідного коду діє протягом усього аудиту.** У цій гілці дозволено додавати лише документи в `SONNE_AUDIT/`. Немає запуску міграцій, модифікації застосунку чи користувацьких даних.

GitHub API не надає відомостей про незакомічені локальні зміни на Mac. Тому:
- локальний branch/HEAD не звірено;
- локальний `git status`, staged/unstaged changes та untracked files не перевірено;
- локальні резервні копії та локальні індекси не перевірено;
- локальна наявність залежностей, моделей Ollama та тестових fixtures не підтверджена.

Ці пункти мають статус **NOT VERIFIED** і не можуть бути виведені з віддаленого дерева Git.

## 2. Репозиторій та Git baseline

### 2.1. Репозиторій

| Поле | Значення |
|---|---|
| Full name | `LgDoga/sonne` |
| Visibility | Public |
| Default branch | `main` |
| Default branch HEAD | `79a44460259524995b443c8e82d1804f3e017b74` |
| Audit source branch | `fix/agent-coverage-integrity-20261202` |
| Audit source HEAD | `01672a87985bb4b9a932060cfa4ce68e39a19f9e` |
| Audit source parent | `9e2559b1702c87cde3373a08abddf69a9a2ebbf7` |
| Repository size (GitHub metadata) | 22,653 KB |
| Branch protection on new audit branch | disabled |
| GitHub code search index | unavailable/not indexed |

### 2.2. Гілки, які були виявлені

| Branch | HEAD | Примітка |
|---|---|---|
| `main` | `79a4446` | Default branch; не використовується як кодова база нового аудиту |
| `audit/full-project-20261202` | `9e2559b` | Містить попередній аудит станом на 02.12 |
| `fix/agent-coverage-integrity-20261202` | `01672a8` | Найновіша з перевірених робочих гілок; базова точка нового аудиту |
| `feat/document-coverage-stage2-20261202` | `01d0218` | Попередній етап |
| `fix/agent-runtime-reliability-stage1-20261201` | `6c9a917` | Попередній етап |
| `fix/full-file-pipeline-20261201` | `cd54102` | Попередній етап |
| `work/mastra-orchestrator-spike-20261201` | `2671b48` | Дослідницька гілка |
| `audit/sonne-full-project-audit` | `01672a87985bb4b9a932060cfa4ce68e39a19f9e` | Створена для цього аудиту; стартує з перевіреного source HEAD |

Важливо: `main` відстає від актуальної робочої гілки за вмістом і не відображає поточний стан розробки. Усі подальші висновки цього аудиту мають бути прив'язані до зафіксованого source SHA або до явно зазначеного пізнішого SHA.

### 2.3. Поточний commit

Останній commit на базовій гілці змінює `src-tauri/src/storage/tasks.rs` (654 additions, 119 deletions) і має явне повідомлення `tests pending`. Отже, результати попередніх тестів не можна автоматично переносити на цей HEAD. Потрібна повторна перевірка на актуальному коді.

## 3. Структура репозиторію

Recursive Git tree для зафіксованого commit повернув 445 entries; `truncated=false`.

| Top-level path | Entries |
|---|---:|
| `.github` | 4 |
| `agent-runtime` | 37 |
| `backups` | 8 |
| `benchmark` | 49 |
| `docs` | 10 |
| `public` | 218 |
| `src` | 37 |
| `src-tauri` | 42 |
| `tests` | 9 |
| Інші кореневі файли/директорії | решта |

Ключові області:
- Frontend: `src/` — React/TypeScript, головний `App.tsx`, UI-компоненти, контекст, routing, Ollama client, file reader, document chunking/summaries.
- Native backend: `src-tauri/src/` — Rust/Tauri bootstrap, Agent Runtime bridge, storage, import, archive, attachments, blobs, processing, schema, reconciliation, tasks.
- Agent Runtime: `agent-runtime/src/` — TypeScript runtime, Mastra integration, host bridge, workflows, tools, Vision worker.
- Tests: root `tests/` і `agent-runtime/test/`.
- CI: `.github/workflows/agent-runtime.yml`, `.github/workflows/macos-check.yml`.
- Benchmarks: `benchmark/`, включно з parser bake-off та OfficeParser/OCR diagnostics.
- Documentation/specification: `docs/` та root-level prompt/model documents.
- Assets: `public/` — 218 tracked entries.
- Backups: tracked `backups/prompt-before-optimization/`; також є tracked файл `src/modelRouting.ts.router-v2-backup`. Наявність цих tracked backup artifacts зафіксована; їхня актуальність/потрібність ще не оцінювалась.

## 4. Технологічний стек, підтверджений конфігураціями

### Frontend
- React `^19.1.0`, React DOM `^19.1.0`.
- TypeScript `~6.0.3`.
- Vite `^8.0.16`, React plugin `^6.0.2`.
- Tauri JS API `^2`, opener plugin `^2`.
- Ollama JS client `^0.6.4`.
- OfficeParser `^8.9.0`, Mammoth `^1.13.0`, PDF.js `^6.5.438`.
- Tesseract.js і tesseract.js-core `7.0.0`.
- PrismJS `^1.30.0`.

### Rust/Tauri
- Tauri `2`, edition Rust `2024`.
- rusqlite `0.43.0` з bundled SQLite.
- sqlite-vec `=0.1.9`.
- zip `9.8.2`, tar `0.4.46`, flate2 `1.1.11`.
- sha2 `0.11.1`, uuid `1.29.3`.
- Tauri opener і dialog plugins.

### Agent Runtime
- Node.js engine requirement `>=24.12.0`.
- Mastra core `1.86.0`, Mastra LibSQL `1.32.0`.
- `@ai-sdk/openai-compatible` `3.0.96`, Zod `4.6.7`.
- Runtime має окремі scripts для build, test, local integration smoke.

Точні транзитивні версії зафіксовані в `package-lock.json`, `agent-runtime/package-lock.json`, `src-tauri/Cargo.lock`; ліцензії, CVE, підтримка та offline-поведінка будуть окремо досліджені на етапі 12.

## 5. Entry points та конфігураційні поверхні

- Frontend entry: `src/main.tsx`; основний application surface: `src/App.tsx`.
- Tauri executable entry: `src-tauri/src/main.rs`; library/bootstrap: `src-tauri/src/lib.rs`.
- Agent Runtime entry: `agent-runtime/src/index.ts`; runtime core: `agent-runtime/src/runtime.ts`.
- Root package scripts включають `test`, `build`, Rust formatting/checks та загальний `check`.
- Tauri config задає dev/build commands, external Node sidecar та Agent Runtime bundle resources.
- Tauri security config у поточному source commit має `csp: null` — це baseline fact для окремого security review, не завершений security verdict.
- Default capability manifest містить `core:default` і `opener:default`.
- Model configuration включає два tracked Modelfiles і model/prompt specification documents.

## 6. Test/CI baseline — лише інвентаризація

З конфігурацій видно:
- root `npm test` запускає 8 явно перелічених test files через Node test runner;
- Agent Runtime має окремий `tsx --test test/*.test.ts` набір;
- root `npm run check` поєднує root tests, frontend build, Rust fmt check, Rust tests і cargo check;
- Agent Runtime workflow запускає Agent Runtime tests/build, Rust tests/check і production dependency audit;
- macOS workflow запускає root `npm run check` на `macos-15`.

**Жоден тест, build, benchmark чи package build під час створення цього baseline не запускався.** GitHub workflow YAML лише описує CI; це не доказ успішного запуску на зафіксованому SHA. Статус workflow runs і гілкові фільтри будуть перевірені на етапі 11.

## 7. Попередні аудити та їхній статус

На source branch присутні попередні документи:
- `docs/TECHNICAL_AUDIT_2026-12-02.md`
- `docs/AUDIT_FINDINGS_INDEX_2026-12-02.md`
- `docs/AUDIT_CHECKPOINTS_2026-12-02.md`
- `docs/ARCHITECTURE.md`
- `docs/DEVELOPMENT_ROADMAP.md`
- `docs/LOCAL_AGENT_FILE_ENGINE_REWRITE.md`

Попередній індекс позначає низку security, Agent Runtime, storage, indexing, retrieval та UI lifecycle findings як source-confirmed, а інші — provisional/policy/merged/false positive. Ці записи є **historical leads**, а не автоматично чинними findings нового аудиту. Кожен суттєвий пункт потрібно звірити з актуальним кодом на SHA `01672a87985bb4b9a932060cfa4ce68e39a19f9e`, врахувати подальші зміни та усунути дублікати. Нумерацію нового реєстру `F-001...` вести незалежно.

## 8. Baseline status matrix

| Область | Що підтверджено зараз | Статус функціональної працездатності |
|---|---|---|
| Repository/GitHub access | Віддалене читання, branch creation і push permissions доступні | VERIFIED (remote access only) |
| Local working tree | Немає доступу до локального Mac/git status | NOT VERIFIED |
| Frontend stack | React/TS/Vite entry/config/dependencies присутні | IMPLEMENTATION PRESENT; behavior NOT VERIFIED |
| Rust/Tauri backend | Rust crate, Tauri config, storage modules присутні | IMPLEMENTATION PRESENT; behavior NOT VERIFIED |
| File Intelligence | Import, parsers, OCR, assets, chunking, indexing-related modules/configs присутні | IMPLEMENTATION PRESENT; end-to-end NOT VERIFIED |
| Database/storage | rusqlite, sqlite-vec, schema/storage modules і lockfile присутні | IMPLEMENTATION PRESENT; recovery/integrity NOT VERIFIED |
| Ollama | Client/routing/lifecycle modules і Ollama dependency присутні | IMPLEMENTATION PRESENT; runtime NOT VERIFIED |
| Agent Runtime | Окремий Node/Mastra runtime, host bridge, workers, workflows присутні | IMPLEMENTATION PRESENT; current HEAD tests pending |
| Memory/context | context manager, document summaries, retrieval/storage-related code present | IMPLEMENTATION PRESENT; semantics NOT VERIFIED |
| Performance | Benchmark tooling and fixtures/artifacts present | MEASUREMENTS NOT RE-RUN |
| Security | Tauri capability/config surfaces present; CSP is null in current config | SECURITY REVIEW PENDING |
| Tests/CI | Test files and two workflow definitions present | TEST EXECUTION NOT VERIFIED |
| Dependencies | npm and Cargo lockfiles present | LICENSE/CVE/maintenance review PENDING |
| Cross-system integration | Code components exist across frontend/Rust/Node | END-TO-END NOT VERIFIED |

## 9. Initial constraints and risks to validate (not findings yet)

1. The source HEAD commit explicitly says tests are pending; run/retrieve verifiable checks before making reliability claims.
2. The audit must distinguish `main` from the newer feature/fix branch; do not report a main-only snapshot as current product state.
3. Prior audit contains many detailed leads. Revalidate against current source and avoid duplicate findings.
4. GitHub remote inspection cannot establish local uncommitted changes, backup files outside Git, installed Ollama models, actual local runtime behavior, or hardware performance.
5. No claim of end-to-end PDF/DOCX/XLSX/PPTX success is made at baseline.
6. No claim of local/offline compliance, platform packaging success, or runtime security is made at baseline.

## 10. Audit rules

- Read-only with respect to application source and user data.
- Only add/update files under `SONNE_AUDIT/` on `audit/sonne-full-project-audit`.
- No merges, releases, migrations, source patches, dependency changes, or cleanup.
- Every finding must have evidence, exact source location, mechanism, impact, reproduction conditions, root cause, recommendation direction, dependencies, and acceptance criteria.
- Use `CONFIRMED`, `PROVISIONAL`, `FALSE POSITIVE`; source-confirmed and runtime-reproduced are distinct evidence levels.
- If runtime, hardware, local data, or platform access is unavailable, mark `NOT VERIFIED`.

## 11. Next step

Proceed to Stage 1 — repository architecture. Re-enumerate the current branch tree at its pinned SHA, read all relevant frontend, Rust, Agent Runtime, configuration and documentation entry points, and trace module boundaries and call paths. Do not fix code. Record architecture findings only after checking actual implementations and cross-references.
