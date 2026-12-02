# Sonne — повний технічний аудит

Дата: 2026-12-02  
Гілка: audit/full-project-20261202  
Базовий commit: 01d021853d4abe33aa50e124f869463e8879a43f  
Статус: source-level audit; source code fixes не застосовувалися.

**Повний зведений індекс усіх findings і їхніх статусів:** [AUDIT_FINDINGS_INDEX_2026-12-02.md](./AUDIT_FINDINGS_INDEX_2026-12-02.md). Детальні докази/корекції поетапно записані в [AUDIT_CHECKPOINTS_2026-12-02.md](./AUDIT_CHECKPOINTS_2026-12-02.md).

## 1. Межі аудиту

Переглянуто основні наскрізні шляхи поточної гілки: React/TypeScript, Tauri v2/Rust, SQLite та migrations, blob/storage, import, archive extraction, OfficeParser/PDF/OCR, embeddings/search, Agent Runtime/Mastra, Ollama, IPC, CI, build scripts, документацію й тести.

Візуальний редизайн UI не оцінювався. Функціональні UI-компоненти, які впливають на безпеку, дані, обробку файлів та виконання задач, включені.

Пріоритети:
- P1 — виправити до наступного великого функціонального етапу: безпека, некоректний стан даних, блокування/cancellation/recovery.
- P2 — важлива надійність, масштабування, повнота покриття та відтворюваність.
- P3 — технічний борг, документація й очищення.
- «Підтверджено» означає, що поведінка безпосередньо випливає з поточного коду.
- «Політика» означає, що поведінка підтверджена, але її статус як дефекту залежить від продуктової вимоги.

## 2. Архітектура зараз

1. React 19 / TypeScript / Vite: UI, model routing, prompt/context assembly, file processing, summaries, embeddings і Ollama client. Основні вузли: App.tsx, fileReader.ts, ollamaClient.ts, modelRouting.ts, contextManager.ts, documentChunking.ts, documentSummaries.ts.
2. Tauri v2 / Rust: IPC commands, SQLite, import, blobs, archives, extraction metadata, chunks, FTS5, sqlite-vec, embedding jobs, Agent task/evidence storage. Основні вузли: src-tauri/src/lib.rs, agent_runtime.rs, storage/*.
3. Node Agent Runtime / Mastra: окремий sidecar, planning workflow, document/data/vision/archive workers і host bridge до Rust storage.
4. Persistence розділена між основною Sonne SQLite DB та окремою локальною Mastra/libSQL DB. Це дві системи стану, які треба узгодити.
5. Inference розділений між frontend Ollama client та прямими запитами Agent Runtime до того самого локального Ollama. Спільного scheduler наразі немає.

Позитивні рішення, які потрібно зберегти: local-only inference, локальні OfficeParser/PDF.js/Tesseract assets, SHA-256 blobs, storage operation journal, SQLite transactions, bounded blob reads, task-scoped host bridge, FTS5 + sqlite-vec, source inventory та coverage units.

## 3. Реєстр проблем

### P1 — Security / IPC

#### S1. import_files приймає довільні локальні шляхи з WebView
**Підтверджено.** Tauri command import_files приймає path strings, перевіряє metadata/розмір і відкриває файл, але не доводить, що шлях походить від актуальної native drag/drop події або native picker. metadata слідує symlink. Скрипт у головному WebView може спробувати передати шлях до довільного читабельного файлу, включно з .env та іншими локальними конфігами.
Докази: [import.rs:167](../src-tauri/src/storage/import.rs#L167), [import.rs:252](../src-tauri/src/storage/import.rs#L252), [import.rs:698](../src-tauri/src/storage/import.rs#L698), [lib.rs:93](../src-tauri/src/lib.rs#L93).
**Фікс:** не приймати довільні path strings від WebView. Native picker має відкриватися і оброблятися всередині Rust. Drag/drop — обробляти на Rust side або видавати одноразовий короткоживучий token, прив’язаний до window/event/path. Додати canonicalize, regular-file і symlink policy.
**Acceptance:** invoke з /etc/hosts, ~/.ssh/config, .env і symlink відхиляється; picker та OS drag/drop працюють.

#### S2. CSP головного WebView вимкнено
**Підтверджено.** tauri.conf.json має csp: null. Custom commands зареєстровані, а build.rs не задає AppManifest command restrictions. Це збільшує наслідки XSS/небезпечного рендерингу.
Докази: [tauri.conf.json:21](../src-tauri/tauri.conf.json#L21), [build.rs](../src-tauri/build.rs), [lib.rs:71](../src-tauri/src/lib.rs#L71).
**Фікс:** задати мінімальну CSP для Tauri asset origin, localhost Ollama, blob/data images, локальних workers та потрібного WebAssembly. Звузити custom command exposure. Не копіювати CSP без перевірки Tesseract/PDF workers.

#### S3. LivePreview дозволяє scripts без окремої CSP
**Підтверджено.** iframe має sandbox allow-scripts, але не має власної CSP, що блокує зовнішні запити. Відсутність allow-same-origin ізолює DOM батьківського вікна, але сама по собі не забороняє network requests з preview.
Доказ: [LivePreview.tsx:19](../src/components/LivePreview.tsx#L19).
**Фікс:** CSP всередині preview document: default-src 'none', connect-src 'none', обмежені img/font/media data/blob. Якщо scripts не потрібні — прибрати allow-scripts. Не додавати allow-same-origin.

#### S4. OfficeParser працює в головному WebView і не має процесної ізоляції
**Підтверджено.** fileReader відновлює весь файл у пам’яті, робить arrayBuffer/Uint8Array і запускає parseOffice у renderer thread. Синхронна частина XML/markup parsing не може бути перервана, поки event loop заблокований. Великий або malformed документ може заморозити UI і затримати cancel.
Докази: [fileReader.ts:130](../src/fileReader.ts#L130), [fileReader.ts:132](../src/fileReader.ts#L132).
**Фікс:** dedicated Worker або ізольований Node child process з memory/time budgets. Передавати Blob/stream, де API дозволяє, уникати зайвих повних копій. Явно задати OfficeParser decompressionLimits. Зберегти warnings і fail-closed coverage.

### P1 — Agent Runtime / cancellation / recovery

#### R1. Довгі Agent Runtime commands синхронні
**Підтверджено.** start_task_planning та execute_task — синхронні Tauri commands, які чекають recv_timeout. Вони можуть тривати до 120–130 секунд. Синхронні Tauri commands виконуються на main thread, тому cancel/status commands можуть чекати за ними.
Докази: [agent_runtime.rs:353](../src-tauri/src/agent_runtime.rs#L353), [agent_runtime.rs:375](../src-tauri/src/agent_runtime.rs#L375), [agent_runtime.rs:401](../src-tauri/src/agent_runtime.rs#L401), [lib.rs:77](../src-tauri/src/lib.rs#L77).
**Фікс:** async commands + spawn_blocking для blocking receive або async channel/oneshot. Progress/cancel мають бути незалежні від довгого execute request. Не тримати глобальний Storage mutex під час inference.

#### R2. Cancel request може не зупинити task і залишити його running
**Підтверджено.** Cancel command лише ставить cancel_requested. Execute command займає синхронний main thread. Після timeout Rust очищає active task scope, але Node worker може ще працювати й втратити можливість читати task/cancel через scoped host bridge. Recovery query виключає cancel_requested tasks.
Докази: [tasks.rs:2221-2315](../src-tauri/src/storage/tasks.rs#L2221), [agent_runtime.rs:353](../src-tauri/src/agent_runtime.rs#L353), [App.tsx:2374](../src/App.tsx#L2374).
**Фікс:** async cancel command, окремий cancellation channel/token до Node, не очищати scope до підтвердженого завершення worker. Stale cancel_requested tasks мають reconciliation-ом переводитися в terminal state, а не зникати з recovery.

#### R3. Mastra restart запускається без task-scoped host context
**Підтверджено.** Node runtime викликає restartAllActiveWorkflowRuns під час startup. Rust host bridge вимагає active_task_id для кожного task-scoped request, але після restart in-memory scope порожній. Додатково list_recoverable_agent_tasks не повертає planning tasks без plan_json; frontend recovery запускає planning лише для queued/no-plan.
Докази: [runtime.ts:556](../agent-runtime/src/runtime.ts#L556), [agent_runtime.rs:185-295](../src-tauri/src/agent_runtime.rs#L185), [tasks.rs:2221-2315](../src-tauri/src/storage/tasks.rs#L2221).
**Фікс:** не робити глобальний restart без scope. Відновлювати конкретний workflow після перевірки task у Rust або перевіряти taskId на кожен host request. Додати reconciliation stale planning/running. Обрати одну authoritative state machine: Rust tasks DB або повністю інтегрований Mastra workflow.

#### R4. Completed worker step при resume повертається як reused без output
**Підтверджено.** Для prior completed/skipped step runtime додає {reused:true}, але не повертає prior.output. App очікує output.batches для document/data workers; якщо попередній запуск завершив document step, але впав на наступному, resume не повертає аналіз і може завершитися помилкою через нуль batches.
Докази: [runtime.ts:399](../agent-runtime/src/runtime.ts#L399), [App.tsx:2424-2442](../src/App.tsx#L2424).
**Фікс:** при reuse повертати збережений prior.output із schema/version validation.

#### R5. Checkpoint не зберігає результати batch-ів
**Підтверджено.** Document/data worker тримає analyses у локальному масиві, checkpoint зберігає лише counters. Після interrupted step runtime очищає checkpoint/output і запускає worker з початку.
Докази: [runtime.ts:96-250](../agent-runtime/src/runtime.ts#L96), [runtime.ts:456](../agent-runtime/src/runtime.ts#L456).
**Фікс:** зберігати кожен batch як idempotent result task+step+document+batch; checkpoint має вказувати останній committed batch. На resume завантажувати готові outputs і продовжувати з наступного.

#### R6. 120s execute timeout несумісний з кількістю послідовних inference calls
**Підтверджено як архітектурна несумісність.** Document worker обробляє по 8 chunks на model call. Data worker повторно проходить table/cell chunks, які вже були в document worker. Steps виконуються послідовно. Великий документ закономірно може перевищити 120 секунд; Rust timeout не гарантує зупинки Node/Ollama роботи.
Докази: [runtime.ts:96-250](../agent-runtime/src/runtime.ts#L96), [agent_runtime.rs:401](../src-tauri/src/agent_runtime.rs#L401), [App.tsx:2419](../src/App.tsx#L2419).
**Фікс:** long-running task protocol start/progress/result; timeout per model call, не на весь документ. Прибрати дубльовану обробку spreadsheet chunks. Bounded concurrency тільки через спільний scheduler.

#### R7. Agent Runtime не отримує model profile options і обходить frontend Ollama queue
**Підтверджено.** local-gateway створює OpenAI-compatible provider з localhost baseURL, але не передає профільні num_ctx, temperature, top_p, repeat penalty тощо. Frontend ollamaClient має власний queue/lease, а Node workers і Vision роблять прямі запити до того самого Ollama без цього queue.
Докази: [local-gateway.ts:1-60](../agent-runtime/src/local-gateway.ts#L1), [ollamaClient.ts:56](../src/ollamaClient.ts#L56), [runtime.ts:96-250](../agent-runtime/src/runtime.ts#L96), [vision.ts](../agent-runtime/src/workers/vision.ts).
**Фікс:** один local inference coordinator для chat/Agent Runtime/Vision/embeddings із пріоритетами, cancellation, model unload policy, context/options і bounded concurrency.

#### R8. Step output має ліміт 1 MiB
**Підтверджено.** tasks storage обмежує step output/checkpoint JSON через MAX_STEP_JSON_BYTES = 1 MiB. Document/data worker повертає всі batch analyses лише наприкінці step; великий результат може перевищити ліміт після довгого inference.
Докази: [tasks.rs:18](../src-tauri/src/storage/tasks.rs#L18), [runtime.ts:96-250](../agent-runtime/src/runtime.ts#L96).
**Фікс:** зберігати batch results окремо; у step output залишати summary/references.

### P1/P2 — evidence та coverage

#### D1. Verified coverage unit не перевіряється повторно після зміни evidence
**Підтверджено.** verify_task_document_coverage обробляє лише status=processed. save_document_evidence_record може змінити evidence_id, але зберігає status=verified. Якщо Vision fallback записує vision_description для того самого asset unit_key, pointer переміщується на опис, content_text якого не є file_name, хоча asset verifier очікує source asset metadata. Unit залишається verified без повторної перевірки.
Докази: [tasks.rs:797-870](../src-tauri/src/storage/tasks.rs#L797), [tasks.rs:1945-2100](../src-tauri/src/storage/tasks.rs#L1945), [vision.ts](../agent-runtime/src/workers/vision.ts).
**Фікс:** окремі source asset та vision_description units/evidence; не перезаписувати source evidence pointer; будь-яка зміна evidence після verified повертає unit у processed і запускає verification знову.

#### D2. document_evidence має глобальний unique key, але mutable task_id
**Підтверджено.** UNIQUE ключ не включає task_id, а upsert перепризначає task_id новому task. Водночас manifest шукає Vision evidence за task_id. Повторна задача над тим самим документом може перемістити evidence від старої задачі до нової; старі coverage units залишаються з evidence_id, але task-scoped manifest старої задачі більше не бачить ці записи.
Докази: [schema.rs:558-582](../src-tauri/src/storage/schema.rs#L558), [tasks.rs:448](../src-tauri/src/storage/tasks.rs#L448), [tasks.rs:651-735](../src-tauri/src/storage/tasks.rs#L651).
**Фікс:** розділити document-level evidence cache і task_evidence_links або включити task_id в unique key, якщо evidence task-scoped.

#### D3. Source inventory не виявляє часткове покриття таблиць/рядків
**Підтверджено.** buildOfficeSourceInventory рахує expected.tables/nativeTableChunks та nativeRows, але попереджає лише коли expected tables > 0 і nativeTableChunks = 0. Частково пропущені таблиці не фіксуються; nativeRows не порівнюється. Для cells/formulas перевірки сильніші, але вони не доводять збереження меж кожної таблиці/рядка.
Доказ: [fileReader.ts:580-780](../src/fileReader.ts#L580), [fileReader.ts:760](../src/fileReader.ts#L760).
**Фікс:** stable inventory keys workbook -> sheet -> table -> row -> cell/formula. Перевіряти кожен key, а не raw chunk count.

#### D4. Agent Runtime Vision fallback не потрапляє до final prompt цього ж task
**Підтверджено.** Frontend Vision success path додає visionContextText у contextSections. Але після task.execute App бере лише worker=document/data і ігнорує worker=vision. Якщо frontend Vision не зміг описати зображення, а Agent Runtime Vision зміг, evidence зберігається, але опис не додається до поточного final prompt.
Докази: [App.tsx:2080-2306](../src/App.tsx#L2080), [App.tsx:2424-2447](../src/App.tsx#L2424), [vision.ts](../agent-runtime/src/workers/vision.ts).
**Фікс:** після Agent Runtime завершення повторно зібрати task manifest/evidence і додати нові vision descriptions до contextSections або повернути їх у typed task output.

#### D5. Worker citations не перевіряються проти source chunk IDs
**Підтверджено як validation gap.** Worker prompt просить посилатися на chunk IDs, але App додає analysis text без перевірки, що IDs належать фактично переданому batch. Coverage verifier перевіряє source evidence, але не відповідність claims конкретним chunks.
Докази: [runtime.ts:96-250](../agent-runtime/src/runtime.ts#L96), [App.tsx:2424-2447](../src/App.tsx#L2424).
**Фікс:** структурований output claims/sourceChunkIds/confidence; валідувати IDs проти batch; відхиляти claims без джерела.

#### D6. Archive depth у коді 32, у SQLite schema максимум 2
**Підтверджено.** archive.rs дозволяє рекурсію до 32 рівнів, але archive_entries.nested_depth має CHECK BETWEEN 0 AND 2.
Докази: [archive.rs:19](../src-tauri/src/storage/archive.rs#L19), [archive.rs:429](../src-tauri/src/storage/archive.rs#L429), [schema.rs:270](../src-tauri/src/storage/schema.rs#L270).
**Фікс:** migration schema v9: rebuild archive_entries з depth 0..32; додати fixtures depth 0,1,2,3,32,33.

### P2 — storage та масштабування

#### ST1. Видалення чату/вкладення не очищає extracted document cache
**Підтверджено як поведінка; політика потребує рішення.** delete_unreferenced_blob не видаляє blob, поки існують extracted_documents/document_assets/archive_entries. Не знайдено GC/TTL/purge для extracted documents без активних attachment references. Отже, після видалення останнього чату можуть залишатися original blob, extracted text, chunks, assets, embeddings, vectors і Vision descriptions. Це може бути задуманий dedup cache, але retention має бути явним.
Докази: [blobs.rs:530-570](../src-tauri/src/storage/blobs.rs#L530), [records.rs:519-635](../src-tauri/src/storage/records.rs#L519).
**Рішення:** permanent cache з UI disclosure/manual purge; або delete when last reference disappears; або TTL/LRU. Якщо purge — видаляти sqlite-vec rows до chunks, FTS/embeddings/evidence/assets/archive entries та blobs через journal.

#### ST2. Blob reconciliation реалізовано, але не викликається
**Підтверджено.** reconciliation.rs має scanner/hash/path validation, але startup запускає journal recovery, а не reconcile. Функція не інтегрована в startup/maintenance command.
Докази: [reconciliation.rs](../src-tauri/src/storage/reconciliation.rs), [storage/mod.rs](../src-tauri/src/storage/mod.rs).
**Фікс:** запускати read-only reconciliation після journal recovery або окремою maintenance job; показувати report і repair workflow. Не видаляти orphan automatically без dry-run/backup.

#### ST3. Жорсткі limits блокують великі файли/пакети
**Підтверджено.** Caps включають 100 files/import batch, 512 MiB/file, 1 GiB/batch, 1000 assets, 16 MiB/asset, 64 MiB assets total, 100k spreadsheet cell chunks, 32 MiB document chunk text, 10k archive entries, 1 GiB archive total. Частина — корисні safety budgets, але вони не конфігуруються і створюють функціональні межі.
Докази: [import.rs:19](../src-tauri/src/storage/import.rs#L19), [fileReader.ts:816](../src/fileReader.ts#L816), [archive.rs:19](../src-tauri/src/storage/archive.rs#L19).
**Фікс:** не прибирати всі safety limits. Зробити configurable budgets; автоматично розбивати 100+ files на batches; streaming/range-based spreadsheet indexing; зберігати оригінальні images, для Vision створювати derivatives; при перевищенні budget завжди показувати incomplete coverage.

#### ST4. Resolver розпізнає legacy Office formats, яких не підтримує fileReader
**Підтверджено.** attachmentResolver розпізнає .doc/.xls/.ppt, а fileReader FILE_TYPES не містить цих legacy formats. Такі вкладення можуть бути вибрані як релевантні, але extraction не пройде.
Докази: [attachmentResolver.ts:63-65](../src/attachmentResolver.ts#L63), [fileReader.ts:69-105](../src/fileReader.ts#L69).
**Фікс:** або виключити legacy extensions із supported types/resolver, або додати локальний conversion adapter. LibreOffice headless — offline варіант, але важкий native dependency. Mammoth не вирішує .doc/.xls/.ppt.

#### ST5. FilePreviewPane version dependency — знято з реєстру
**False positive (checkpoint 68).** Після повторного трасування attachment reference є immutable за версією: зміна attachmentVersionId/versionNumber створює інший reference ID. Тому пропущені version-поля в dependency array самі по собі не доводять stale preview. Не реалізовувати цей пункт як окремий фікс; справжні preview lifecycle проблеми залишаються R132/R133/R136.

#### ST6. Повний файл збирається в пам’яті перед parsing/preview
**Підтверджено.** loadStoredAttachment збирає всі chunk ArrayBuffers у File; fileReader потім робить arrayBuffer/Uint8Array copy. Для великих документів peak memory збільшується разом із parser AST/assets.
Докази: [fileReader.ts:130](../src/fileReader.ts#L130), [fileReader.ts:305-380](../src/fileReader.ts#L305).
**Фікс:** parser worker/child, Blob/stream API, memory budget per job, bounded preview і cancellation.

### P2/P3 — CI, tests, docs, repository hygiene

#### C1. Root npm run check не включає Agent Runtime checks
Agent Runtime має окремі tests/build у власному package/workflow. Це легко пропустити локально; audit branch не входить у workflow branch filters.
Докази: [package.json](../package.json), [agent-runtime/package.json](../agent-runtime/package.json), [.github/workflows/agent-runtime.yml](../.github/workflows/agent-runtime.yml), [.github/workflows/macos-check.yml](../.github/workflows/macos-check.yml).
**Фікс:** один root verify script має запускати frontend tests/build, Agent Runtime tests/build, cargo fmt --check, cargo test, cargo clippy, npm audit і cargo audit. Додати audit/* до triggers.

#### C2. CI автоматично змінює Rust code і пушить commit
Agent Runtime workflow має contents:write, запускає cargo fmt, а при diff робить commit/push через GITHUB_REF_NAME. У pull_request context це небезпечна mutating behavior; workflow також використовує npm install замість npm ci.
Доказ: [.github/workflows/agent-runtime.yml](../.github/workflows/agent-runtime.yml).
**Фікс:** cargo fmt --check; прибрати contents:write і git commit/push з CI; npm ci --prefix agent-runtime.

#### C3. Fresh clone dev setup не документує nested Agent Runtime install
beforeDevCommand запускає build Agent Runtime, але root npm install не встановлює agent-runtime/node_modules, бо це не npm workspace. README не описує окремий setup крок.
Докази: [tauri.conf.json:7](../src-tauri/tauri.conf.json#L7), [README.md](../README.md), [agent-runtime/package-lock.json](../agent-runtime/package-lock.json).
**Фікс:** один idempotent setup command або documented npm ci --prefix agent-runtime.

#### C4. Integration tests не покривають критичні межі
Не знайдено достатніх end-to-end tests для Tauri IPC import security, app start/stop sidecar, interrupted task recovery, archive depth >2, evidence mutation after verified, oversized task output, actual Vision fallback -> final prompt, реального OfficeParser fixture pipeline. Windows build matrix відсутня, якщо Windows є target.
**Фікс:** додати інтеграційні suites із synthetic і real fixtures, packaged app smoke test, offline test.

#### C5. Архітектурна документація суперечить коду
docs/ARCHITECTURE.md описує застарілу структуру; MASTER_SPECIFICATION/DEVELOPMENT_ROADMAP не відображають поточні SQLite/storage/Agent Runtime/file pipeline; README лишився шаблоном. sonne-file-pipeline-review.txt та sonne-file-system-audit.txt — старі snapshots, не актуальний audit.
Докази: [ARCHITECTURE.md](../docs/ARCHITECTURE.md), [MASTER_SPECIFICATION.md](../docs/MASTER_SPECIFICATION.md), [DEVELOPMENT_ROADMAP.md](../docs/DEVELOPMENT_ROADMAP.md), [README.md](../README.md), [sonne-file-pipeline-review.txt](../sonne-file-pipeline-review.txt).
**Фікс:** оновити architecture diagram, supported formats, data lifecycle, task lifecycle, model routing, build/test commands. Старі snapshots та sonne_ports.txt з локальними PID/ports прибрати з source repo або перенести поза репозиторій.

#### C6. Невикористані залежності та backup artifacts
mammoth є в root dependencies, але source imports не знайдені. У repo є tracked modelRouting backup/snapshot files. Це збільшує шум і ризик редагування не того source of truth.
**Фікс:** повторно перевірити dependency graph, прибрати mammoth якщо не потрібен, прибрати tracked source backups/snapshots після перевірки. User prompt backups не видаляти без погодження.

### Додаткові findings після наскрізної перевірки (checkpoints 89–96)

#### R136. Пошук у preview може показати результати попереднього файла (P2)
**Підтверджено.** FilePreviewPane перевикористовується без key при зміні attachment; асинхронний searchDocuments не перевіряє identity/token запиту. Пізня відповідь старого файла може перезаписати стан нового preview і залишити його заблокованим у searching.
**Фікс:** скидання стану на attachment identity, request generation token, cancellation, окремі стани для кожного preview.
Докази: [App.tsx](../src/App.tsx), [FilePreviewPane.tsx](../src/components/FilePreviewPane.tsx).

#### R137. Відновлення чату може перезаписати нове повідомлення старим snapshot (P2)
**Підтверджено на рівні коду; потрібен delayed-IPC regression test.** restoreChat публікує chatId до завершення всіх асинхронних читань; composer доступний до встановлення повного snapshot. Пізній setMessages(restoredMessages)/setAttachments може перетерти UI-стан нового turn.
**Фікс:** chatReady gate до завершення restore або merge/reload після snapshot; тест з контрольованими затримками IPC.
Докази: [App.tsx](../src/App.tsx).

#### R138. Надсилання одразу після New Chat може записати turn у попередній чат (P2)
**Підтверджено на рівні коду; потрібен delayed-IPC regression test.** New Chat запускає create_chat асинхронно, але composer не блокується і chatId залишається попереднім до завершення запиту.
**Фікс:** синхронний transition lock, негайний chatReady=false, ігнорування застарілого create result.
Докази: [App.tsx](../src/App.tsx).

#### R139. Document-search IPC не валідує embedding dimensions/finite values (P3)
Rust search command копіює довільний Vec<f32> у Vec<u8>, не перевіряючи 768 вимірів і finite values. Frontend caller перевіряє ці інваріанти, але IPC межа — ні.
**Фікс:** вимагати рівно 768 finite float values до алокації byte buffer; tests 0/767/768/769/NaN/Infinity.
Доказ: [processing.rs](../src-tauri/src/storage/processing.rs).

#### R140. Generic coverage setter обходить canonical verifier (P2)
set_document_coverage_unit_status дозволяє processed → verified, якщо evidence_id існує. Він не запускає canonical source verifier і не вимагає його attestation. Completion gate довіряє status=verified. Setter зареєстрований як Tauri command і дозволений у HostBridge.
**Фікс:** тільки verifier transaction може встановлювати verified; прибрати цю можливість із generic setter або вимагати verifier-generated token.
Доказ: [tasks.rs](../src-tauri/src/storage/tasks.rs), [lib.rs](../src-tauri/src/lib.rs), [host-bridge.ts](../agent-runtime/src/host-bridge.ts).

#### R141. Coverage inventory дозволяє документ поза task source scope (P2)
upsert_document_coverage_units_record перевіряє окремо існування task і document, але не належність document до attachment/message цього task. Host dispatcher фіксує taskId, але передає documentId від worker без перевірки task_document_ids.
**Фікс:** у Rust транзакції вимагати document membership через task_document_ids для кожної task/document mutation; додати cross-task fixtures.
Доказ: [tasks.rs](../src-tauri/src/storage/tasks.rs).

#### R142. Document-summary IPC не має chat/document ownership scope (P2)
Summary chunk/parts/final-summary read/write commands приймають лише document UUID. Вони не вимагають chat/reference/version scope або job token. Знаючи UUID іншого документа, caller може прочитати його source chunks/summary або змінити/видалити summary state. Окрема race між summary jobs уже врахована R66 — не дублювати її тут.
**Фікс:** scope кожної операції через chat/reference/version + source hash; для write/finalize/clear вимагати lease token і перевіряти його транзакційно.
Доказ: [processing.rs](../src-tauri/src/storage/processing.rs).

#### Migration test coverage (C27, уточнення)
Поточні schema tests покривають 5→6, 6→7 та 7→8 в ізольованих synthetic schemas; немає fixture upgrade tests для 0→5 або end-to-end Storage::initialize для історичних DB. Це coverage gap, а не доведений migration data-loss defect. Додати representative fixtures для всіх supported schema versions і перевірити foreign keys, triggers, FTS5/sqlite-vec та blob journal.


## 4. Оцінка бібліотек і готових рішень

| Компонент | Рішення | Оцінка |
|---|---|---|
| OfficeParser 8.9.0 | Залишити, ізолювати | Підтримує Node/browser, AST, DOCX/PPTX/XLSX, ODF, PDF, RTF, CSV, Markdown/HTML, OCR hooks і decompression limits. Переписувати extractor немає сенсу; проблема в execution isolation, implicit limits і incomplete coverage checks. |
| Tesseract.js 7 | Залишити | Підходить для локального OCR з локальними worker/lang assets. Потрібні bounded worker pool, retries та реальні fixtures. |
| PDF.js 6.5.438 | Залишити | Підходить для PDF page/text/rendering; зберегти локальний worker/CMap/decoder і offline tests. |
| sqlite-vec 0.1.9 | Залишити з adapter/tests | Добре підходить до local SQLite/no-server. Але це pre-v1: pin version, тестувати migration/DELETE/rebuild, ізолювати virtual table SQL в одному adapter. |
| Mastra + libSQL | Не викидати автоматично; визначити межу | Дає готові workflows/persistence, але зараз Rust task DB і Mastra DB — дві state stores. Або повністю інтегрувати task lifecycle з Mastra, або залишити Mastra для planning/generation, а execution/recovery зробити Rust-authoritative. |
| @ai-sdk/openai-compatible | Можна залишити після options/scheduler | Працює з локальним Ollama OpenAI-compatible endpoint, але зараз не отримує model profile options і обходить shared queue. |
| LibreOffice headless | Опційно для legacy Office | Offline converter для .doc/.xls/.ppt, але великий native runtime і packaging cost. Додавати лише якщо legacy formats обов’язкові. |
| Mammoth | Не потрібен у поточному вигляді | Не використовується; не вирішує legacy .doc/.xls/.ppt. |
| Apache Tika | Не рекомендую зараз | JVM/runtime packaging складність не виправдана, поки OfficeParser покриває основний форматний набір. |
| Нові OCR/vector libraries | Не додавати зараз | Спершу виправити orchestration, coverage, memory/cancellation та tests; поточні бібліотеки придатні. |

Офіційні джерела:
- OfficeParser: https://github.com/harshankur/officeParser
- Tesseract.js: https://github.com/naptha/tesseract.js
- PDF.js: https://github.com/mozilla/pdf.js
- sqlite-vec: https://github.com/asg017/sqlite-vec
- Mastra workflows: https://mastra.ai/docs/workflows
- Tauri capabilities/security: https://v2.tauri.app/security/capabilities/
- Tauri commands: https://v2.tauri.app/develop/calling-rust/
- Ollama chat API: https://docs.ollama.com/api/chat
- Ollama context length: https://docs.ollama.com/context-length

## 5. План виправлень великими етапами

### Stage A — Security + parser isolation
1. Закрити довільний import_files path access.
2. CSP + custom command policy + sandbox CSP для LivePreview.
3. Перенести OfficeParser із головного WebView у Worker/ізольований Node process; explicit decompression/resource limits.
4. Додати security tests.

**Gate:** arbitrary path/symlink tests fail closed; app працює offline; preview не має network access; великі parser jobs не блокують UI.

### Stage B — Agent Runtime lifecycle/cancellation/recovery
1. Async Tauri commands + spawn_blocking/async IPC.
2. Cancellation channel/token, task scope до підтвердженого завершення.
3. Прибрати глобальний Mastra restart без task scope; відновлювати конкретні tasks.
4. Reconcile stale planning/running/cancel_requested statuses.
5. Per-call timeout + long-running task progress/result protocol.
6. Graceful sidecar shutdown: protocol/SIGTERM, wait, потім force-kill fallback. Поточний Drop kill+wait залишити як safety net.

**Gate:** task >120s завершується; cancel реагує швидко; restart піднімає planning/running tasks; app exit не залишає workflow у неконсистентному стані.

### Stage C — Task output/evidence/coverage correctness
1. Persist batch outputs і відновлювати prior.output; не стирати checkpoints.
2. Batch-level storage, щоб не впиратися в 1 MiB step output.
3. Розділити source asset evidence і Vision description evidence.
4. Повторно перевіряти coverage після зміни evidence.
5. Переробити document_evidence ownership/links між tasks.
6. Stable table/row/cell inventory keys.
7. Включати Agent Runtime Vision fallback у final prompt.
8. Перевіряти chunk citations.
9. Migration для archive depth 32.

**Gate:** повторний task на той самий документ не ламає історичні evidence; interrupted worker продовжується з batch N; Vision fallback впливає на final answer; partial table/archive coverage не проходить verification.

### Stage D — File pipeline scale + shared inference scheduler
1. Один Ollama coordinator для chat/Agent Runtime/Vision/embeddings.
2. Передавати model profile num_ctx/temperature/top_p/repeat penalty/num_predict.
3. Bounded concurrency, priority, cancellation і unload policy.
4. Усунути дубльований аналіз spreadsheet chunks.
5. Паралелити Vision з text/indexing тільки через scheduler.
6. Configurable resource budgets; streaming великих workbook/archive/image collections.
7. Supported format matrix та чітка поведінка legacy formats.

**Gate:** multi-sheet workbook і 6+ images обробляються без дубльованої роботи; Ollama не отримує неконтрольовані одночасні запити; coverage чесно відображає перевищені budgets.

### Stage E — Storage lifecycle
1. Ухвалити retention policy для extracted document cache.
2. Додати safe purge/TTL/LRU, якщо кеш не має зберігатися назавжди.
3. Підключити blob reconciliation до startup/maintenance; спочатку dry-run.
4. При purge видаляти sqlite-vec, FTS, embeddings, chunks, sections, assets, archive entries, evidence і blobs у правильному порядку через journal.

**Gate:** delete/purge перевірено на shared blob, last reference, interrupted delete, restart, missing/orphan blob, vector search.

### Stage F — CI/docs/repository hygiene
1. Root verify script включає Agent Runtime.
2. cargo fmt --check, npm ci, cargo audit, root npm audit; CI не пише у branch.
3. CI triggers для audit branch і platform matrix.
4. Fresh clone setup command.
5. Оновити README/architecture/spec/roadmap.
6. Прибрати stale snapshots/local ports/PIDs/unused dependencies після перевірки.

**Gate:** clean clone -> install -> dev -> tests -> packaged build; CI не мутує branch; docs відповідають коду.

## 6. Acceptance test matrix

- **IPC/security:** довільний path, symlink, hidden config, native picker, OS drag/drop, custom command access, CSP, preview outbound network.
- **Parser:** PDF/DOCX/XLSX/PPTX/ODS/CSV/RTF, malformed ZIP/XML, 512 MiB boundary, huge XML, abort під час parse, offline workers/CMaps/lang assets.
- **Coverage:** кілька таблиць, partial table, empty rows, formulas without cached value, >100k cells, images >16 MiB, >1000 assets, chart/image/page mismatches.
- **Archive:** ZIP/TAR/GZIP, depth 0/1/2/3/32/33, traversal, symlink/hardlink, 10k+ entries, decompression bomb.
- **Task runtime:** planning interrupted before plan save, process restart, worker crash mid-batch, completed step reuse, >1 MiB result, task >120s, cancel during model call, lease expiry, runtime process crash.
- **Evidence:** Vision fallback success, evidence mutation after verified, same document across two tasks, delete task/chat, source hash mismatch.
- **Ollama:** chat + embedding + Vision + Agent Runtime contention, model profile options, context window, model unload, Ollama unavailable/restart, queue priority.
- **Storage:** last attachment delete, shared blob, purge, reconciliation report, crash between journal phases, vector/FTS consistency.
- **Release/CI:** fresh clone, macOS dev, macOS package smoke, Windows build якщо це target, offline runtime, no external requests.

## 7. Що ще не підтверджено live-запуском

Цей audit перевіряє код/архітектуру поточної GitHub гілки. У цьому проході локальний Mac app та реальні Ollama inference benchmarks не запускалися. Тому peak memory OfficeParser на великих DOCX/XLSX, фактичний час Vision/embeddings, Ollama contention, packaged sidecar lifecycle і Windows packaging залишаються unverified до acceptance tests. Також треба ухвалити retention policy для extracted cache.

## 8. Git стан

- audit/full-project-20261202 створена від Stage 2 commit 01d0218.
- Локальна гілка перемкнута на audit/full-project-20261202; робоче дерево було чистим.
- HEAD збігався з origin; додаткових локальних комітів/файлів для upload не було.
- PR #1/#2/#3 та їхні head branches залишаються незлитими; їх не видаляти.
- Після видалення 11 старих refs локальний список origin/* був не повністю оновлений; синхронізувати через git fetch --prune origin.
- GitHub workflows наразі не мають audit/full-project-20261202 у branch filters, тому автоматичні checks на цій гілці не запускаються.

**У цьому commit додано лише audit-документ. Source code fixes та PR merges не виконувалися.**
