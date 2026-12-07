# SONNE — Remediation Roadmap

- Статус: план реалізації, не дозвіл на негайне масове переписування.
- Джерело аудиту: `audit/sonne-full-project-audit`.
- Аудитований source baseline: `fix/agent-coverage-integrity-20261202` @ `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- Базовий план продукту: `Sonne plan.docx` (етапи 0–9).
- Обсяг: усі 34 канонічні знахідки F-001–F-037; F-017, F-022 і F-027 — злиті історичні дублікати, окремо не виправляються.
- Важливо: перед реалізацією обов'язково переприв'язати кожну знахідку до актуального HEAD. Якщо код змінився після pinned SHA, спочатку перевірити, чи проблема ще існує.

## 1. Правила реалізації

1. Не переписувати підсистему, поки не перевірено її поточний стан на актуальній гілці.
2. Не замінювати OfficeParser, Ollama, Mastra, sqlite-vec або інші основні компоненти лише через наявність альтернативи. Спочатку — відтворюваний дефект, перевірка документації, ліцензії, offline-роботи, платформ і fixture-тест.
3. Усі операції з файлами, OCR, Vision, embeddings, retrieval та аналізом мають залишатися локальними. Жодного cloud fallback або обов'язкового платного сервісу.
4. Rust/SQLite мають залишатися власником канонічних записів Sonne (файли, attachment versions, chat/message/task IDs та їхні зв'язки). Mastra може зберігати workflow snapshots, але не створювати другу суперечливу правду про стан задач.
5. Не вважати timeout рівнозначним cancellation. Завершення задачі підтверджується лише після фактичної зупинки/завершення виконавця та фіксації terminal state.
6. Кожен batch має мати backup перед перезаписом файлів, тести, перевірку diff і окремий commit. Не видаляти незакомічені зміни, backup-каталоги або користувацькі дані.
7. Спочатку виправляти цілісність даних, керування життєвим циклом і безпечність; потім оптимізувати та розширювати функції.
8. Усі ліміти (розмір, час, паралельність, глибина архіву, кількість assets) мають бути явними, узгодженими між шарами та видимими користувачу. Не можна мовчки обрізати дані або повідомляти про успіх часткової роботи.

## 2. Залежності та порядок

Рекомендований порядок реалізації:

- **0. Baseline і перевірка актуальності аудиту.**
- **1. Тестовий фундамент та наскрізна модель задач / cancellation.**
- **2. Надійність Agent Runtime і відновлення.**
- **3. Надійність чату та збереження результатів.**
- **4. File Engine, формати та provenance.**
- **5. OCR, Vision та embedded assets.**
- **6. Великі документи, продуктивність та Map-Reduce.**
- **7. SQLite, індекси, кеші й архівне дерево.**
- **8. Безпека IPC/WebView та CI/release gates.**
- **9. Продуктові можливості, фінальний benchmark і пакування.**

Етапи 4–7 частково можна виконувати паралельно після стабілізації cancellation, task ownership і тестового фундаменту. Міграції SQLite не об'єднувати з великим рефакторингом UI або Agent Runtime в один нерозбірливий batch.

---

# Етап 0. Фіксація реального стану

## Мета
Не виправляти те, що вже виправлено, і не переносити помилкові припущення з аудиту на новий код.

## Роботи

1. Отримати актуальні GitHub HEAD для source-гілки та audit-гілки. Зафіксувати SHA, порівняти з audited SHA.
2. Звірити локальний стан, якщо робота ведеться з локального Mac: branch, HEAD, upstream, staged/unstaged/untracked files, backup directories. Нічого не скидати й не чистити.
3. Для кожної F-знахідки поставити актуальний статус: `OPEN`, `FIXED`, `CHANGED`, `NOT REPRODUCIBLE`, `NEEDS RUNTIME TEST`.
4. Перевірити наявні root, Agent Runtime та Rust команди тестів, typecheck, build, fmt, clippy/check. Записати фактичні результати й версії середовища.
5. Перевірити безпечний наскрізний шлях для PDF, DOCX, XLSX, PPTX, зображення та ZIP на тестових копіях. Не використовувати єдиний масовий імпорт як перший діагностичний тест.
6. Зафіксувати performance baseline: час імпорту, індексації, першого запиту, Vision на asset, Map-Reduce, restore chat, peak RAM, кількість IPC-викликів.
7. Перевірити, чи доступний тестовий corpus та чи відповідає він ground-truth. Сам corpus не змінювати.

## Де перевіряти
- Усі файли з Findings Register; першочергово `src/App.tsx`, `src/fileReader.ts`, `src/documentSummaries.ts`, `src-tauri/src/agent_runtime.rs`, `src-tauri/src/storage/**`, `agent-runtime/src/**`, `.github/workflows/**`.
- `package.json`, `agent-runtime/package.json`, Cargo manifests/lockfiles, `tauri.conf.json`, capabilities, build/package scripts.

## Вихідні артефакти
- Актуальний source SHA.
- Таблиця всіх 34 findings з поточним статусом і доказом.
- Baseline test/build/performance report.
- Матриця форматів: supported / partial / unsupported.
- Список того, що не чіпаємо, бо воно вже працює.

## Критерій завершення
Немає планування фіксу без перевірки його актуальності; усі подальші batch-и мають точку відліку та відтворювані тести.

---

# Етап 1. Тестовий фундамент та наскрізна модель задач

## Мета
Перед змінами lifecycle створити тести, які виявляють регресії на межах React ↔ Tauri ↔ Rust ↔ Node ↔ SQLite ↔ Ollama.

## Проблеми та конкретні місця
- **F-005:** немає достатнього frontend integration coverage — `tests/`, React-компоненти, Tauri IPC boundary, root scripts.
- **F-029:** root validation gate не запускає повний набір Agent Runtime перевірок — root `package.json`, Agent Runtime scripts.
- **F-035:** CI branch filters/matrix не гарантують повної перевірки активної гілки — `.github/workflows/**`.
- **F-036:** Agent Runtime CI має write-доступ і виконує автоматичні Git mutations — `.github/workflows/agent-runtime.yml`.
- Підтримка наступних етапів: F-002–F-010, F-013–F-021, F-032–F-037.

## План фіксу

1. Ввести тестову межу для Tauri IPC: mock/adapter для `invoke`, подій, storage та sidecar, щоб React тести не запускали повний desktop runtime.
2. Додати інтеграційні тести на найризикованіші сценарії: старт/restore chat, `start_turn` rejection, `update_message` rejection, streaming/cancel, import listener, preview close, chat switch.
3. Для Rust↔Node створити протокольні fixtures: valid frame, malformed JSON, timeout, duplicate response ID, child exit, oversized frame, disconnect.
4. Додати тести на SQLite із реальною тимчасовою БД, а не лише mock storage. Конкурентні сценарії мають запускати кілька операцій одночасно.
5. Зробити один root validation command, який запускає frontend tests, Agent Runtime typecheck/build/tests, Rust fmt/check/tests. Повільні hardware/Ollama smoke-тести винести в окрему явно названу команду.
6. Переписати CI як read-only: без `git commit`, `git push`, форматування файлів у робочому checkout та зайвих `contents: write` permissions. CI перевіряє форматування, а не виправляє його.
7. Увімкнути workflow для всіх активних гілок/PR або чітко задокументувати дозволені branch filters. Не залишати активну робочу гілку поза повною матрицею.

## Готові рішення та оцінка
- **Vitest + React Testing Library** — кандидат для компонентних та integration tests; спочатку перевірити поточний тестовий стек і сумісність з React 19/Vite 8. Не переносити весь набір тестів без потреби.
- **Rust test modules + tempfile/SQLite test DB** — використовувати наявні Rust засоби, не додавати важкий test framework.
- **GitHub Actions permissions** — мінімальні права за принципом least privilege; CI не повинен змінювати branch.
- **Contract tests** — звичайні JSONL fixtures і deterministic fake sidecar достатні; не потрібен зовнішній сервіс.

## Acceptance criteria
- Один локальний deterministic validation command і той самий набір у CI.
- CI не змінює Git history або файли source tree.
- Всі критичні UI/IPC lifecycle сценарії мають автоматичні тести.
- Падаючий тест показує конкретну межу, де порушено контракт.

---

# Етап 2. Надійність Agent Runtime, cancellation і recovery

## Мета
Одна задача повинна мати один зрозумілий lifecycle, реальне скасування та точне відновлення результатів після timeout/crash/restart.

## Проблеми та конкретні місця
- **F-008 (P1):** синхронні Tauri handlers блокують main thread — `src-tauri/src/agent_runtime.rs:353–365, 401–425, 503–531`.
- **F-009 (P1):** timeout Rust не зупиняє Node execution, але очищає task host scope — `src-tauri/src/agent_runtime.rs:401–425`, `agent-runtime/src/runtime.ts:288–384, 739–797`, `agent-runtime/src/index.ts:47–50, 83–150`.
- **F-018:** planning task без збереженого plan не має повного recovery path — перевірити task planning/recovery в `agent-runtime/src/**` та Rust task storage.
- **F-019 (P1):** completed worker outputs не повертаються у відновлений результат — Agent Runtime recovery/result assembly.
- **F-016:** Agent Runtime Ollama запити обходять frontend scheduler/model lifecycle — Agent Runtime model/tool path і `src/ollamaClient.ts`/scheduler boundary.
- **F-032:** Vision повтори можуть повторно виконувати вже завершену роботу; per-image timeout і прогрес — `src/ollamaClient.ts`, `src/App.tsx`, `agent-runtime/src/workers/vision.ts`, `agent-runtime/src/runtime.ts`.

## Цільова модель

- Rust SQLite task/step records — канонічна історія стану та зовнішніх side effects.
- Mastra — workflow execution, snapshots і resume; не паралельна неузгоджена task database.
- Кожна задача має `task_id`, `run_id`, cancellation token, deadline, progress, attempt, idempotency key, terminal status.
- Кожен worker step має persisted input/output, status і source/evidence references.
- Host bridge scope живе рівно стільки, скільки реально виконується відповідна task; caller timeout не закриває його автоматично.

## План фіксу

1. Спроєктувати state machine: `queued → planning → planned → running → checkpointed → completed`; окремі `cancelling`, `cancelled`, `failed`, `timed_out`, `interrupted/recoverable`. Заборонити невалідні переходи.
2. Зробити Tauri command handlers асинхронними. Синхронні channel/process waits переносити в blocking boundary/worker, не блокувати WebView main thread. Зберегти request correlation і shutdown semantics.
3. Замінити caller-only timeout на протокол: `cancel(task_id, reason)` → Node abort/stop → worker acknowledgment → persist terminal status → release host scope. Якщо graceful stop не підтверджено за grace period — terminate/restart sidecar, потім reconcile task.
4. Передавати cancellation від UI до Rust, з Rust до Node, а з Node — у кожен worker/model request. Для Rust можна використати `tokio_util::sync::CancellationToken`, якщо це узгоджується з поточним runtime та залежностями; для Node — стандартний `AbortController/AbortSignal`. Це не магічне переривання CPU-функції: worker/parser, який не підтримує signal, треба завершувати окремо.
5. Визначити єдину політику deadline: task deadline, step deadline, model-request timeout та cancellation grace period — різні поняття. Таймаут одного запиту не повинен непомітно знищувати весь task state.
6. Відновлення: на старті зіставити Rust task/step rows з Mastra workflow snapshots; відновлювати лише дозволений state, відновити host scope, повернути справжні persisted outputs для completed steps. Якщо snapshot відсутній або несумісний — перейти у явний recoverable/failed стан, не створювати вигадані outputs.
7. Забезпечити idempotency для кожного зовнішнього side effect (запис asset, chunk batch, summary part, evidence record, task completion). Повторний запуск після crash не має дублювати дані.
8. Для F-016 обрати один inference coordinator/lease owner між frontend і Agent Runtime. Спочатку описати priority та правила: interactive chat, Vision, embeddings, background indexing. Не запускати два незалежні scheduler-и, які не знають один про одного.
9. Для F-032 зробити per-asset state: `pending/running/processed/failed/retryable/unsupported`; після retry обробляти тільки unresolved assets, зберігати результат одразу після кожного завершеного asset.
10. Додати crash/fault injection на кожній межі: створення plan, persist plan, claim step, model request, worker output, verification, cancellation, timeout, process exit, final task commit.

## Готові рішення та оцінка
- **Tauri v2 async commands** — офіційний механізм винесення command execution з main thread. Для синхронного блокуючого коду окремо потрібен blocking worker boundary; просто додати `async` до функції, яка всередині блокує executor, недостатньо.
- **Tokio `CancellationToken`** — готовий сигнал cancellation між async tasks; перевірити сумісність з поточним Tokio runtime. Для sidecar потрібен окремий IPC cancel message/termination handshake.
- **Node `AbortController`** — стандартний механізм поширення cancellation у Node API, які приймають AbortSignal. Для OfficeParser/OCR треба перевірити реальну підтримку; інакше worker process termination.
- **Mastra durable workflow storage / snapshots / resume** — використовувати наявну механіку persisted workflow state, якщо поточна встановлена версія підтримує потрібні сценарії. Перед зміною перевірити version-specific API та storage adapter. Кроки з side effects мають бути idempotent, бо interrupted step може бути запущений повторно.
- **Не вводити** Redis, зовнішній queue service або cloud workflow engine: це суперечить локальному desktop/offline профілю та не потрібно для першого фіксу.

## Acceptance criteria
- UI лишається інтерактивним при 130-секундному fake sidecar delay.
- Cancel реально зупиняє Node task/worker або завершує sidecar; після acknowledgment немає подальших host requests.
- Timeout не лишає task/step у нескінченному `running`.
- Після crash/restart completed outputs повертаються і не генеруються повторно.
- Recovery тестується з реальною SQLite та sidecar protocol fixtures.

---

# Етап 3. Надійність чату, повідомлень і сесій

## Мета
Не втрачати відповіді та не показувати користувачу неправдивий стан збереження.

## Проблеми та конкретні місця
- **F-002 (P1):** помилка `update_message` ковтається — `src/App.tsx:1293–1308`, terminal call sites близько `2820–2850`.
- **F-021:** частковий stream не checkpoint-иться до завершення — `src/App.tsx:1230–1270, 2784–2788, 2826–2841`; `src-tauri/src/storage/records.rs:120–297`.
- **F-003:** `start_turn` rejection виходить з handler без UI error — `src/App.tsx:922–932, 999–1010, 1100–1113`; `src/components/ChatInput.tsx:60–74`.
- **F-004:** restore errors лише логуються — `src/App.tsx:613–696`.
- **F-023:** немає вибору/відкриття старих чатів — `src/App.tsx:624–686, 2882–2907`, `src/components/ChatHeader.tsx`.

## План фіксу

1. Визначити message lifecycle: `placeholder`, `generating`, `checkpointed`, `interrupted`, `completed`, `unsaved`, `saved`, `failed`.
2. Зробити persistence helper таким, що повертає typed result або кидає контрольовану помилку. Не вважати повідомлення saved до підтвердження SQLite.
3. При terminal persistence failure залишити точний generated text у локальному стані, показати unsaved/retry UI, повторювати запис з тим самим message ID, не створюючи дублікат.
4. Для streaming persistence додати bounded checkpoint cadence (за часом/розміром буфера) та flush перед terminal state. Не писати в SQLite на кожен token. При startup виявляти generation без terminal state і відновлювати як interrupted.
5. Огорнути повний `handleSend` єдиним error boundary, включно з усіма `start_turn` операціями. Гарантувати release send lock у `finally`.
6. Додати startup/session state machine: `loading/ready/failed/retrying`; показувати помилку restore, retry і безпечне створення нового чату без дублювання.
7. Додати chat navigation/list, вибір і повторне відкриття чату. На switch збільшувати session generation/request token, скасовувати або ігнорувати пізні результати попередньої сесії. Зберігати точні message order, prompt content і attachment references.

## Готові рішення та оцінка
- Використати наявний SQLite persistence і Tauri IPC; окремий хмарний синхронізатор не потрібен.
- Для stream checkpoint — application-level batching із debounce/max interval і гарантованим terminal flush; не покладатися на React state як durable storage.
- React Testing Library/Vitest — для тестів станів restore/send/persist; E2E через desktop harness додавати лише якщо наявна інфраструктура це підтримує.

## Acceptance criteria
- Injected `update_message` failure видно, текст можна зберегти повторно, після restart він є рівно один раз.
- Kill app під час streaming відновлює останній durable partial text зі статусом interrupted.
- `start_turn` failure показує повідомлення про помилку, не створює unhandled rejection і звільняє send lock.
- Restore failure не виглядає як порожня нова історія.
- Користувач може відкрити будь-який persisted chat; late response старого чату не змінює новий.

---

# Етап 4. Універсальний File Engine і форматна коректність

## Мета
Єдиний реєстр форматів і маршрутизація без ситуацій, коли resolver обіцяє підтримку, а extractor відхиляє файл.

## Проблеми та конкретні місця
- **F-011:** `.doc/.xls/.ppt` розпізнаються resolver-ом, але не мають extractor dispatch — `src/attachmentResolver.ts:62–66`, `src/fileReader.ts:84–103, 112–120, 1324–1330`.
- **F-012:** section mapper має cap 900 при pipeline budget 9,000 — `src/documentChunking.ts:5, 20–67`, `src/fileReader.ts:277, 1540–1644`, backend validator у `src-tauri/src/storage/processing.rs:19–20`.
- **F-006 (provisional):** native picker не використовує спільний import guard — `src/components/FileAttachments.tsx:287–319`.
- Потрібно зберегти підтримку структури, яку вже дає OfficeParser, не зводячи документи до plain text.

## План фіксу

1. Створити єдиний declarative format registry: extension, MIME/magic detection, parser adapter, archive support, extraction capabilities, OCR/Vision support, explicit unsupported reason.
2. Resolver, import validation, archive extraction і fileReader мають брати підтримку з одного registry, а не підтримувати незалежні списки.
3. Для `.doc/.xls/.ppt` прийняти свідоме рішення: або локально підтримати через перевірений parser/converter з fixtures, або прибрати обіцянку підтримки та повертати чіткий unsupported status. Не вважати перейменування розширення конвертацією.
4. Перевірити LibreOffice headless як локальний optional adapter для legacy binary Office conversion: встановлення/наявність, ліцензія, offline operation, версії macOS/Windows, sandbox/child process, timeout, пошкоджені файли. Це кандидат, а не автоматичний dependency.
5. Узгодити section budget на всіх шарах. Не просто збільшити число: оцінити RAM/SQLite footprint і зберегти section identity. Якщо cap досягнуто — persisted warning + provenance fallback, а не silent flattening.
6. Уніфікувати picker, drag/drop і programmatic import в одну import state machine з idempotency key та backend guard. Для F-006 спочатку перевірити, чи backend уже серіалізує команду.
7. Для кожного заявленого формату додати real fixture і ground-truth перевірки: headings, tables, formulas, pages/slides/sheets, metadata, embedded assets, encoding, unsupported content.
8. Для текстових файлів реалізувати явне визначення кодування з детермінованими правилами й зберігати original bytes/hash; не вгадувати CP1251/UTF-16 без запису діагностики.

## Готові рішення та оцінка
- **OfficeParser 8.9.0** — залишити основним parser-кандидатом: він уже є в стеку та має AST/attachments/chunks для багатьох Office/PDF/EPUB/HTML/CSV форматів. Перевіряти конкретну capability matrix, а не робити висновок «підтримує всі Office». Його документація вказує, що images потребують `extractAttachments`, а формати мають різну глибину структурного extraction.
- **LibreOffice headless** — можливий локальний conversion adapter для legacy binary formats, але не додавати до core без перевірки інсталяції, platform packaging, performance та безпечного запуску.
- **PDF.js** — зберегти для PDF parsing/rendering; не дублювати його можливості іншим parser-ом без доказу прогалини.
- Не додавати платні/remote conversion APIs.

## Acceptance criteria
- Кожен формат із UI має чітко задокументований support level.
- `.doc/.xls/.ppt` або реально проходять fixtures, або позначаються unsupported ще до аналізу.
- Понад 900 section identities зберігають provenance або повертають явне попередження.
- Picker повторно не запускає паралельний імпорт.
- Немає втрати таблиць/формул/сторінок/слайдів без явного partial status.

---

# Етап 5. OCR, Vision та embedded assets

## Мета
Жодне зображення не зникає, кожен asset має provenance та окремий статус, а повторна спроба не повторює завершену роботу.

## Проблеми та конкретні місця
- **F-032:** послідовна Vision обробка з 120-секундним timeout на image і повтором завершеної роботи в окремих recovery paths — `src/App.tsx`, `src/ollamaClient.ts`, `agent-runtime/src/workers/vision.ts`, `agent-runtime/src/runtime.ts`.
- **F-026:** великі asset bytes копіюються на frontend і Rust bridge — `src/fileReader.ts:2319–2341`, `src/documentBinaryIpc.ts:11–33`, `src-tauri/src/storage/processing.rs:911–1013`.
- Додатково перевірити OCR languages, PDF image extraction, Tesseract worker lifecycle та збереження source references на сторінку/слайд/аркуш.

## План фіксу

1. Відокремити extraction/inventory assets від Vision analysis. Спочатку зберегти всі assets і metadata, потім за запитом запускати OCR/Vision.
2. Для кожного asset зберігати стабільний ID, content hash, MIME, dimensions, document version, page/slide/sheet/section locator, extraction method, OCR/Vision status, model/version, attempts, timestamps, error.
3. Прибрати штучний hard cap на чотири зображення. У background indexing можна мати конфігурований concurrency budget, але explicit user request повинен уміти пройти всі релевантні assets батчами з прогресом.
4. Перейти від одного великого timeout на весь процес до per-request timeout + task deadline + cancellation. Відрізняти timeout конкретного asset від fail усього документа.
5. Запускати bounded concurrency, узгоджену з Ollama scheduler та реальною пам'яттю. Почати з послідовної обробки з checkpoint-ами, потім виміряти 2-way concurrency; не запускати всі зображення паралельно.
6. Після кожного успішного asset негайно persist результат і status. Retry має брати тільки failed/retryable assets. Для невдалих зберігати error category та дозволяти повторити.
7. Перевірити image bytes transfer: чи можна передавати blob reference/path і декодувати/читати в Rust без дублювання aggregate byte buffers; якщо ні — chunked transfer з backpressure. Не вводити zero-copy складність без benchmark.
8. Tesseract.js: використовувати керований worker lifecycle/reuse, локальні traineddata та language configuration. Перевірити, що worker не намагається завантажувати language packs з мережі.
9. Vision results додавати як evidence з посиланням на asset ID, а не як неперевірений текст без provenance.

## Готові рішення та оцінка
- **Tesseract.js** — лишити локальним OCR кандидатом; reuse worker-и/керувати їх завершенням, language data постачати локально.
- **OfficeParser attachments API** — використати для embedded images/charts/assets, де parser вже їх експортує; окремо перевіряти, що bytes реально збережені, не лише ім'я.
- **Ollama native vision** — залишити для локального image understanding; контролювати model routing, memory budget і queue.
- **Worker Threads / child process** — для CPU-heavy extraction або parser, якщо вимірювання покаже блокування event loop. Для native/large parser memory isolation child process може бути надійнішим за worker thread.
- Не вводити зовнішні OCR/Vision API.

## Acceptance criteria
- Всі embedded assets інвентаризовані, навіть якщо Vision не запускався.
- Кожен asset має processed/failed/unsupported status і provenance.
- Явний запит аналізує всі потрібні assets, показує progress і може відновитися.
- Timeout на одному asset не втрачає попередні результати.
- Retry не запускає повторно completed assets.
- Peak RAM та throughput виміряні на corpus, без штучного cap 4.

---

# Етап 6. Великі документи, продуктивність і Map-Reduce

## Мета
Великі набори файлів не блокують застосунок, не втрачають готові результати й не зависають на серії 120-секундних запитів.

## Проблеми та конкретні місця
- **F-037:** немає загального deadline/progress для повного Map-Reduce; послідовні документи та map/reduce calls з timeout до 120 секунд — `src/App.tsx:1590–1685`, `src/documentSummaries.ts:198–245, 430–604`.
- **F-024:** кожен stream flush сканує весь response і оновлює весь transcript — `src/App.tsx:1224–1281, 2724–2759, 2911–2927`, `src/components/ChatMessage.tsx:34–43, 102–109`.
- **F-025:** attachment hydration робить IPC call на кожне повідомлення — `src/App.tsx:617–684`, `src-tauri/src/storage/commands.rs:6–11, 133–139`.
- **F-026:** duplicate byte copies — див. Етап 5.
- **F-007:** preview search не скасовується при закритті — `src/components/FilePreviewPane.tsx:43–88`, `src/ollamaClient.ts:330–378`.
- **F-033:** async archive preview може показати stale result під identity іншого entry — `src/components/ArchiveBrowser.tsx`.
- **F-001:** надмірна оркестрація в `src/App.tsx` (2,972 рядки на audited SHA); рефакторинг тільки після тестів.

## План фіксу

1. Ввести єдиний analysis job із загальним deadline, per-call timeout, cancellation, progress events і persisted partial results.
2. Map-Reduce: persist кожен map part окремо; reduce працює лише з готовими частинами; помилка одного batch не стирає попередні. Додати resume з першого незавершеного batch.
3. Додати progress на рівнях document → chunk group → map request → reduce group → final verification. Повідомляти про частковий результат і failed groups.
4. Визначити політику adaptive chunking за токенами/типом контенту, а не тільки довжиною символів. Зберігати зв'язок chunk → source section → asset/evidence.
5. Встановити concurrency budgets окремо для extraction, embeddings, Vision, map/reduce і chat generation; усі локальні inference tasks мають проходити спільний scheduler.
6. Для preview search створювати AbortController/request ID; close/unmount скасовує embeddings та наступний IPC search. Не дозволяти stale completion оновлювати стан.
7. Для archive preview пов'язати результат із конкретним selected entry ID + archive version + request generation. Старий promise ігнорується, якщо selection змінилася.
8. Для streaming зберігати delta buffer, уникати повторного extractAnswer по всьому response, оновлювати лише active message. Історичні повідомлення мають бути стабільними/memoized. Віртуалізацію додавати лише після вимірювання великих history.
9. Замість N+1 attachment hydration зробити bounded batch query по chat/message IDs. Перевірити порядок, purpose та exact attachment version.
10. Рефакторити `App.tsx` на невеликі workflow services/hooks: chat session, generation/persistence, attachment import, document workflow, agent lifecycle. Спершу characterization tests, потім переносити один bounded domain за раз.

## Готові рішення та оцінка
- **Mastra workflows** — використовувати persisted step outputs/resume для workflow orchestration, але узгодити з Rust task source-of-truth і idempotency.
- **Node worker_threads** — підходять для CPU-intensive JavaScript, не для I/O-intensive роботи; OfficeParser потрібно перевірити на worker compatibility, transfer/copy cost і native module constraints.
- **AbortController** — для скасування fetch/Ollama/embedding запитів, якщо API підтримує signal; для Tauri IPC search потрібен request ID або backend cancellation command.
- **React memoization / incremental parsing** — спочатку локальна оптимізація активного message, не повний UI rewrite.
- Не вводити зовнішній distributed queue.

## Acceptance criteria
- Full-document job має загальний deadline, деталізований progress, cancellation і resume.
- 5 послідовних 120s timeouts не можуть мовчки тримати користувача без прогресу приблизно 10 хвилин.
- Вже завершені map parts залишаються доступними після failure/restart.
- Закриття preview припиняє невикористану роботу.
- Archive preview ніколи не приписує результат іншому entry.
- Streaming benchmark на великих відповідях/history показує менше повторної роботи; unchanged messages не reparsed на кожному flush.

---

# Етап 7. SQLite, індекси, кеші та архівне дерево

## Мета
Усі дані мають узгоджений lifecycle; re-index/delete/recovery не залишають orphan records або stale search/summary data.

## Проблеми та конкретні місця
- **F-013:** nested extracted-document trees залишаються orphaned після re-index/delete — `src-tauri/src/storage/schema.rs:263–284`, `src-tauri/src/storage/archive.rs:157–219, 417–462`.
- **F-014:** code nesting limit 32 не збігається з SQLite `nested_depth` constraint 2 — archive code/schema.
- **F-015:** vector self-repair знаходить missing sqlite-vec rows, але не дістає canonical embeddings — storage embedding/index repair.
- **F-020:** re-extraction лишає stale Map-Reduce summaries — `src-tauri/src/storage/processing.rs:1226–1301, 2174–2192`, `src/documentSummaries.ts:330–372`, `src-tauri/src/storage/schema.rs:314–328`.
- **F-031 (provisional):** tiny-vector cosine numerical risk у sqlite-vec — vector validation/query path; потрібен benchmark до зміни.

## План фіксу

1. Описати ownership graph: root archive document → archive entry → nested document → sections/chunks/assets/embeddings/summaries. Відокремити owned child від shared reference.
2. Для re-index/delete виконувати recursive prune у транзакції або через durable cleanup job з journal/recovery. Не покладатися на `ON DELETE SET NULL`, якщо runtime вважає запис дочірнім owned object.
3. Перед зміною schema nesting depth провести migration design: existing DB inventory, migration forward/backward policy, constraints, rollback і backup. Узгодити одне policy value в code, schema та UI.
4. Виправити vector repair: якщо vector row відсутній, отримати canonical embedding з основного storage, перевірити dimension/model/version і вставити у vec index. Якщо canonical vector відсутній — enqueue re-embedding локально, не маскувати як repaired.
5. Прив'язати summary cache до immutable source revision/fingerprint + extractor version + model + summarizer version. Альтернатива для простішого першого фіксу — атомарно видаляти всі summary parts при заміні chunks/assets у тій самій транзакції.
6. Для F-031 зібрати distribution norm реальних embeddings від встановленої Ollama моделі, тестувати tiny/zero/near-zero vectors та cosine ordering на точній версії sqlite-vec. Не міняти математичну логіку за непідтвердженим upstream ризиком.
7. Перевірити SQLite busy/locked під concurrent import, indexing, chat persistence і task progress. Визначити busy_timeout, bounded retry з jitter для transient lock, transaction duration і правила єдиного writer. Не робити нескінченний retry і не приховувати database locked.
8. Додати startup reconciliation для blob refs, extracted document tree, embedding jobs, vectors, summary cache та pending cleanup journal.

## Готові рішення та оцінка
- **SQLite transactions + foreign keys + WAL** — залишити основою; WAL не усуває всі `SQLITE_BUSY` випадки, тому потрібні короткі транзакції та контрольовані retries.
- **sqlite-vec** — не замінювати без реального numerical benchmark; перевірити точну версію, dimensions, normalization та fallback на FTS5.
- **FTS5** — зберегти lexical retrieval як незалежний fallback.
- **Hash/revision keyed cache** — простий і надійний спосіб уникнути stale summaries.
- Не додавати окрему базу або cloud vector store.

## Acceptance criteria
- Повторна індексація й видалення архіву не залишають unreachable nested documents/assets.
- Schema і runtime мають однакову nesting policy.
- Missing vector rows відновлюються з canonical data або чітко ставляться на re-embedding.
- Зміна source revision гарантовано інвалідовує summary cache.
- SQLite contention tests проходять; lock errors або retry-яться bounded-способом, або видимі як контрольована помилка.
- F-031 закривається лише після вимірювання, не припущенням.

---

# Етап 8. Безпека IPC/WebView, CI та залежності

## Мета
Захистити межі довіри та зробити релізний процес відтворюваним, не ламаючи локальну роботу.

## Проблеми та конкретні місця
- **F-028:** CSP не налаштований — `src-tauri/tauri.conf.json`.
- **F-010 (provisional):** JSONL line повністю алокується до перевірки 8 MiB — `src-tauri/src/agent_runtime.rs:108–125`, `agent-runtime/src/index.ts:25–38`.
- **F-035/F-036:** CI matrix/branch coverage і автоматичні write mutations — `.github/workflows/**`.
- **F-030:** Mammoth dependency оголошена, але не використовується — package manifest/lockfile; low priority.
- Додаткові release/security перевірки з audit limitations: archive traversal/bomb, filesystem races, offline network denial, packaging, licenses/SBOM.

## План фіксу

1. Сформувати CSP для dev і production окремо. Дозволяти лише реально потрібні джерела: app assets, Tauri IPC, loopback Ollama та потрібні локальні ресурси. Не ставити wildcard або `unsafe-eval` без підтвердженої потреби.
2. Перевірити всі Tauri capabilities/permissions: які windows мають доступ, які plugin commands дозволені, які filesystem scopes потрібні. Не розширювати ACL «про всяк випадок».
3. Переробити JSONL reader на bounded byte framing: читати не більше max+1 bytes до newline, одразу відхиляти oversized frame, без повної алокації рядка. Визначити, як reader відновлюється/закриває sidecar після порушення протоколу.
4. Додати симетричний outbound frame cap у Node до `stdout.write`. Ліміти мають бути однакові в Rust і Node.
5. Перевірити malformed JSON, invalid UTF-8, missing newline, exact cap, cap+1, huge frame, duplicate correlation IDs і pending request cleanup.
6. Додати adversarial archive tests: path traversal, absolute paths, symlink, nested bombs, decompression ratio, entry count, total uncompressed bytes, recursion depth, CPU/time budget. Shared budgets мають діяти на все archive tree.
7. Прибрати Mammoth лише після repo-wide usage check, DOCX fixture check і lockfile regeneration. Не видаляти, якщо він потрібен непрямо/для іншого сценарію.
8. Виправити CI permissions/branch filters та включити full validation matrix.
9. Зробити offline package verification: заблокувати мережу під час extraction/OCR/Vision/embeddings/search і переконатися, що все працює з локальними resources.

## Готові рішення та оцінка
- **Tauri CSP** — офіційний механізм, вмикається в tauri config; policy треба будувати за реальною мережею та assets Sonne.
- **Tauri capabilities** — granular permissions для windows/plugins/commands. Вони доповнюють, а не замінюють перевірки доступу всередині Rust commands.
- **Bounded framing** — краще невеликий власний byte-oriented JSONL reader, ніж залежність, яка все одно матеріалізує unbounded line. Можна розглянути tokio-util codec, але перевірити сумісність з newline-delimited protocol і поведінку oversize frames.
- **GitHub Actions** — least privilege, read-only validation workflow, artifacts тільки за потреби.
- Не завантажувати OCR/models/assets під час runtime; усе потрібне має бути локально упаковане або явно встановлене користувачем.

## Acceptance criteria
- Production CSP увімкнена й перевірена в packaged WebView.
- Capabilities дають лише необхідні дозволи.
- Oversized frame не алокується повністю до відмови.
- CI не комітить і не пушить у source branches.
- Archive adversarial suite та offline test проходять.
- Усі dependency changes мають license, maintenance, platform, offline і compatibility review.

---

# Етап 9. Інтелектуальні можливості, генерація, фінальний benchmark і пакування

## Мета
Після стабілізації ingestion, storage, lifecycle і retrieval завершити повний локальний file workflow та перевірити його на реальних сценаріях.

## Обсяг функціональності з продуктового плану
- Пошук по evidence з FTS5 + sqlite-vec, а не лише по summary.
- Q&A за одним/кількома документами з page/sheet/slide/table/asset citations.
- Document comparison, contradictions, coverage verification.
- Коректне використання Vision evidence.
- Аналіз XLSX/CSV і перевірювані обчислення.
- Архіви як дерево джерел.
- Генерація DOCX/XLSX/PPTX/PDF з перевіркою output.
- Повний mixed benchmark та packaging.

## Додаткові проблеми
- **F-034:** поточна документація описує застарілу архітектуру/history/model IDs — актуальні docs, model routing.
- **F-030:** dependency cleanup — див. Етап 8.
- **F-023:** chat navigation — див. Етап 3.
- **F-001:** App.tsx refactor — після behavior tests, див. Етап 6.

## План робіт

1. **Retrieval/evidence:** кожен chunk і Vision result має стабільне посилання на source version + section locator. Відповідь має повертати evidence references, а не тільки summary text.
2. **Citation validation:** перевіряти, що цитований chunk реально існує, належить потрібному document version і підтверджує наведений фрагмент. Якщо evidence немає — явно сказати, що даних недостатньо.
3. **Map-Reduce verification:** фінальний reduce має перевіряти coverage map parts, пропущені групи, дублікати та невирішені помилки. Partial result не позначати як complete.
4. **Spreadsheet analysis:** спочатку зберегти cell/row/column/sheet provenance і formula/value semantics. Для складних обчислень провести spike з локальним DuckDB Node API або Python subprocess — порівняти packaging, startup, memory, supported OS, license, offline behavior. Не додавати engine, доки звичайні XLSX extraction tests не доведуть потребу.
5. **Execution sandbox:** якщо додається Python/DuckDB execution, він має працювати в окремому обмеженому процесі з read-only input copies, workspace allowlist, resource limits, no network, timeout/cancel, stdout/stderr capture і явним approval перед записом результату. Не виконувати довільний код у головному процесі.
6. **Document generation:** вибрати бібліотеки окремо для DOCX/XLSX/PPTX/PDF; перевірити таблиці, стилі, формули, шрифти, pagination, embedded images, fonts/license і offline. Генерований файл повторно відкрити parser-ом і перевірити структуру/значення.
7. **Docs:** виправити актуальні architecture, data flow, model routing, file formats, local resource installation, limits, recovery/cancellation, test commands. Історичні документи не переписувати так, ніби вони ніколи не були актуальними — позначити як historical.
8. **Benchmark corpus:** запустити 12-file corpus як regression suite; звірити ground-truth для text, tables, formulas, slides, OCR, embedded images, nested archives, provenance, citations. Зберігати machine-readable report.
9. **Fault/performance suite:** пошкоджені файли, великі файли, repeated import, re-index, cancel, restart, interrupted Vision, partial Map-Reduce, SQLite contention, peak RAM, throughput.
10. **Packaging/offline:** macOS Apple Silicon packaging; інші платформи лише ті, які офіційно заявляємо. Перевірити clean install, bundled Node sidecar, local models/resources, CSP, capabilities, network-denial.
11. **Release gate:** усі P1 закриті; P2 з data-integrity/security/recovery закриті; provisional findings виміряні; залишкові обмеження явно задокументовані.

## Готові рішення та оцінка
- **DuckDB Node API** — кандидат для локальної аналітики табличних даних; потрібен окремий compatibility/package spike до включення.
- **Python subprocess** — гнучкий варіант для обчислень, але збільшує packaging/runtime surface; не використовувати як implicit dependency без bundled/managed runtime plan.
- **OfficeParser** — повторно використовувати для round-trip validation, де його parser покриває формат.
- Генерацію не прив'язувати до cloud document services.

## Acceptance criteria
- Q&A повертає перевірювані source references і показує нестачу evidence.
- Spreadsheet calculations відтворювані й тестуються на known values.
- Генеровані документи повторно парсяться і проходять structural validation.
- Усі 12 benchmark files відповідають ground-truth у визначених межах.
- Offline network-denial проходить для всіх локальних file/AI workflows.
- Пакування перевірене на кожній заявленій платформі.

---

## 3. Повний розподіл знахідок за етапами

| Finding | Severity / status | Основний етап | Додаткові залежності |
|---|---|---:|---|
| F-001 App.tsx orchestration boundary | P2 confirmed | 6 | 1, 3, 9 |
| F-002 assistant persistence swallowed | P1 confirmed | 3 | 1 |
| F-003 pre-generation errors escape | P2 confirmed | 3 | 1 |
| F-004 restore failures only logged | P2 confirmed | 3 | 1 |
| F-005 frontend integration coverage | P2 confirmed | 1 | all |
| F-006 native picker import guard | P2 provisional | 4 | 1, 9 |
| F-007 preview search cancellation | P2 confirmed | 6 | 1 |
| F-008 synchronous Tauri command waits | P1 confirmed | 2 | 1 |
| F-009 timeout without runtime cancellation | P1 confirmed | 2 | 1 |
| F-010 unbounded JSONL frame allocation | P2 provisional | 8 | 1 |
| F-011 legacy Office dispatch mismatch | P2 confirmed | 4 | 9 |
| F-012 section provenance cap mismatch | P2 confirmed | 4 | 7, 9 |
| F-013 orphaned nested archive docs | P2 confirmed | 7 | 1 |
| F-014 archive depth/schema mismatch | P2 confirmed | 7 | 1 |
| F-015 vector self-repair incomplete | P2 confirmed | 7 | 9 |
| F-016 Agent Runtime bypasses model scheduler | P2 confirmed | 2 | 5, 6 |
| F-018 planning recovery gap | P2 confirmed | 2 | 1 |
| F-019 recovered outputs not restored | P1 confirmed | 2 | 1 |
| F-020 stale summaries after re-extraction | P2 confirmed | 7 | 4, 9 |
| F-021 stream not durably checkpointed | P2 confirmed | 3 | 1 |
| F-023 no chat selection/reopen UI | P2 confirmed | 3 | 1 |
| F-024 repeated full transcript work | P2 confirmed | 6 | 1, 3 |
| F-025 N+1 attachment hydration | P2 confirmed | 6 | 3, 7 |
| F-026 aggregate binary byte copies | P2 confirmed | 5 | 6 |
| F-028 CSP missing | P2 confirmed | 8 | 9 |
| F-029 root gate omits Agent Runtime | P2 confirmed | 1 | 8 |
| F-030 unused Mammoth dependency | P3 confirmed | 8 | 9 |
| F-031 sqlite-vec tiny-vector numerical risk | P2 provisional | 7 | 9 |
| F-032 Vision timeout/retry/progress | P2 confirmed | 5 | 2, 6 |
| F-033 archive preview stale async result | P2 confirmed | 6 | 1 |
| F-034 stale architecture/model docs | P3 confirmed | 9 | all |
| F-035 CI incomplete branch/matrix | P2 confirmed | 1 | 8 |
| F-036 CI mutates source branch | P2 confirmed | 1 | 8 |
| F-037 Map-Reduce no global deadline/progress | P2 confirmed | 6 | 2, 5, 7 |

**Історичні дублікати:** F-017 → F-009, F-022 → F-002, F-027 → F-010. Їх не рахувати як окремі роботи.

## 4. Розмір робочих batch-ів

Не виконувати весь етап одним гігантським commit. Пропонований розмір — цілісний вертикальний slice з тестами:

1. Test harness + root gate + CI read-only (F-005, F-029, F-035, F-036).
2. Agent Runtime state machine + async Tauri boundary + cancellation protocol (F-008, F-009, F-018).
3. Agent recovery outputs + scheduler coordination + Vision retry semantics (F-019, F-016, частина F-032).
4. Chat durable lifecycle (F-002, F-003, F-004, F-021).
5. File format registry + legacy format decision + section provenance (F-011, F-012, F-006).
6. Vision/asset lifecycle + bounded memory transfer (F-032, F-026).
7. Map-Reduce deadline/progress/resume + preview cancellation/race guards (F-037, F-007, F-033).
8. Archive ownership + schema migration + vector repair + summary invalidation (F-013, F-014, F-015, F-020, F-031 gated).
9. CSP + bounded IPC framing + adversarial security tests (F-028, F-010).
10. Chat navigation + streaming/startup performance + App.tsx bounded refactor (F-023, F-024, F-025, F-001).
11. Dependency/docs cleanup + benchmark + packaging (F-030, F-034 + release gates).

Batch-и можна об'єднувати лише якщо спільна state machine/API і acceptance tests дозволяють перевірити їх як одну завершену зміну. Не об'єднувати schema migration, task cancellation protocol та UI refactor в один batch.

## 5. Ризики, які не можна приховати

- **600 секунд:** аудит виявив два можливі source-level шляхи до приблизно 600 секунд — Vision із послідовними 120s per-image waits (F-032) та повний Map-Reduce з послідовними 120s model-call timeouts (F-037). Конкретний запуск користувача не був відтворений за runtime logs. F-037 стосується explicit full-document summary/analysis, не звичайного background extraction. Причину конкретного 600s failure можна підтвердити лише після instrumentation і відтворення.
- **Runtime coverage:** 12-file corpus не було імпортовано через running app у межах аудиту. Реальний Ollama timing/failure campaign та повний Rust HostBridge + Node + SQLite E2E також не виконані.
- **Platform/offline:** packaged macOS/Windows/Linux, CSP у реальному WebView та network-denial ще мають бути перевірені.
- **Provisional findings:** F-006, F-010, F-031 не переводити в confirmed/false-positive без цільового тесту.
- **Audit count inconsistency:** верхній canonical inventory у Findings Register ще показує старий підрахунок 28, тоді як supplemental review вказує 34 (4 P1, 28 P2, 2 P3; 31 confirmed, 3 provisional). Перед реалізацією синхронізувати audit register/summary/checkpoints; робочий scope цього roadmap — 34 активні findings, 3 merged aliases не рахуються.

## 6. Готові офіційні технічні джерела для spike-ів

Ці посилання — стартові точки для перевірки API конкретної версії, а не автоматичне схвалення нової залежності:

- Tauri v2 async commands: https://v2.tauri.app/develop/calling-rust/
- Tauri v2 CSP: https://v2.tauri.app/security/csp/
- Tauri v2 capabilities: https://v2.tauri.app/security/capabilities/
- Tokio CancellationToken: https://docs.rs/tokio-util/latest/tokio_util/sync/struct.CancellationToken.html
- Mastra workflow overview/recovery: https://mastra.ai/docs/workflows/overview
- Mastra storage: https://mastra.ai/docs/storage
- Node.js worker_threads: https://nodejs.org/api/worker_threads.html
- OfficeParser package/docs and format matrix: https://www.npmjs.com/package/officeparser
- SQLite WAL and SQLITE_BUSY behavior: https://www.sqlite.org/wal.html
- DuckDB Node API (candidate for spreadsheet analytics): https://duckdb.org/docs/stable/clients/node_neo/overview

## 7. Definition of Done для кожного batch

- Актуальний branch/HEAD зафіксований; findings revalidated.
- Backup створено до будь-якого overwrite.
- Є короткий design note: root cause, API/data contract, failure behavior, migration impact.
- Використані бібліотеки перевірені за версією, license, maintenance, local/offline, macOS/Windows compatibility та packaging.
- Додані позитивні, негативні, boundary, cancellation і recovery tests.
- `git diff --check`, fmt, typecheck, tests і build проходять у межах batch.
- Перевірено, що немає cloud/network fallback.
- Не зламано вже робочі сценарії; benchmark порівняний з baseline.
- Commit/push робиться лише після повного проходження acceptance criteria; backup та незакомічені користувацькі зміни зберігаються.
- Roadmap та Findings Register оновлені: fixed finding має commit SHA, test evidence і посилання на regression test.

**Фінальний принцип:** спочатку відновлюємо передбачуваність системи (стани, cancellation, persistence, recovery), потім коректність даних (formats, assets, provenance, storage), потім продуктивність та нові можливості. Це зменшує ризик, що швидкий локальний фікс приховає глибшу втрату даних або створить нову проблему в іншому шарі.

## 8. Source branch revalidation — 2026-12-07

- GitHub remote branch checked: `fix/agent-coverage-integrity-20261202`.
- Current remote HEAD: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- Pinned source SHA used by the audit: `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- Result: exact SHA match. The remote source branch has no commit drift relative to the audited baseline; the 34 findings remain tied to the same source snapshot. No source-code rebase or finding-by-finding drift adjustment is currently indicated by GitHub branch history.
- Audit branch at this verification: `audit/sonne-full-project-audit`; this roadmap and the reconciled register are documentation-only commits.
- **Not verified:** the user's local working tree, local branch checkout, staged/unstaged/untracked files, local backups and local-only commits cannot be inferred from GitHub. These must be checked locally before implementation, without reset/clean operations.
- This is a remote branch/SHA reconciliation, not a runtime retest. The limitations in Sections 5 and the final audit summary remain in force.
