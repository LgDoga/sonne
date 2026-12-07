# SONNE — Стабілізація файлової системи та проєкту за 1–3 дні

- Статус: оперативний план перевірки та стабілізації, не звіт про вже виконані виправлення.
- Репозиторій: LgDoga/sonne.
- Документаційна гілка: audit/sonne-full-project-audit.
- Source baseline аудиту: fix/agent-coverage-integrity-20261202 @ 01672a87985bb4b9a932060cfa4ce68e39a19f9e.
- Повний реєстр дефектів: SONNE_AUDIT/FINDINGS_REGISTER.md.
- Повний продуктовий план: Sonne plan.docx (10 етапів); детальний технічний roadmap: SONNE_AUDIT/16_REMEDIATION_ROADMAP.md.
- Мета: за 1–3 робочі дні отримати перевірений стан усього проєкту та усунути найкритичніші підтверджені проблеми файлового конвеєра, зберігання, обробки завдань та інтеграції компонентів. Це пріоритетний стабілізаційний цикл, а не обіцянка повністю реалізувати всі 10 продуктових етапів за три дні.

## 1. Вихідний стан: що вже відомо

Sonne запускається нормально. Повідомлення про зависання стосувалося того, що попередня розмова не завантажилася; це не було зависанням самого застосунку. Не створювати startup-freeze incident і не витрачати час на неіснуюче відновлення запуску.

Під час останньої ручної перевірки користувач підтвердив:
- PDF — preview відображається;
- DOCX — preview відображається;
- XLSX — preview відображається;
- PPTX — preview відображається.

Це підтверджене спостереження на UI-рівні для відкриття preview цих чотирьох типів. Не переписувати й не замінювати відповідні preview-шляхи без конкретного відтворюваного дефекту.

Водночас поява preview не доводить повну справність імпорту, збереження blob/version, extraction, структури й provenance, embedded assets, OCR, Vision, embeddings, FTS5/sqlite-vec, document Q&A, retry/cancellation або recovery. Ці ланки треба перевірити окремо.

Не робити висновків про дефект Sonne з того, що попередній чат не завантажився: наразі це не підтверджений інцидент усередині застосунку.

## 2. Ціль на 1–3 дні

### Обов'язковий результат
1. Зафіксовано фактичний стан GitHub source, локальної копії, тестів, build-ів, конфігурації та залежностей.
2. Є наскрізна матриця стану основних підсистем Sonne: працює / частково / не працює / не перевірено / відсутнє.
3. Перевірено повний життєвий цикл файлу: import → storage → extraction → assets → indexing/embeddings → retrieval/AI context → preview → повторна обробка → delete/recovery.
4. Збережено вже працюючі можливості, включно з підтвердженими PDF/DOCX/XLSX/PPTX previews.
5. Першими виправлено підтверджені дефекти, що створюють ризик втрати даних, неправдивого completed-статусу, неможливості cancellation/recovery або пошкодження результатів.
6. Перевірено взаємодію frontend, Tauri/Rust, Agent Runtime/Node, SQLite, Ollama та локальних ресурсів.
7. Є регресійні тести, результати перевірок, перелік залишкових ризиків і commit SHA для кожного завершеного batch.

### Що не обіцяємо за 1–3 дні
Не вважати весь продуктовий план завершеним лише тому, що пройшли базові тести або відкрилися чотири preview. Повна підтримка кожного формату, OCR/Vision, advanced document Q&A, spreadsheet compute engine, повна архівна рекурсія, генерація DOCX/XLSX/PPTX/PDF, security hardening і cross-platform packaging можуть вимагати наступних етапів. У звіті чітко відділяти зроблене від запланованого.

## 3. Правила роботи

1. Джерело істини для коду — актуальна GitHub-гілка та її commit SHA. Перед роботою звірити remote/local branch, HEAD, upstream, diff, untracked files і backups.
2. Не робити reset, clean, force checkout, масове видалення або інші дії, що можуть знищити незакомічену роботу.
3. Не торкатися реальних storage blobs, SQLite DB, attachments, backups чи benchmark corpus під час діагностики. E2E перевірки спочатку виконувати на копіях fixtures та ізольованій тестовій БД.
4. Кожна команда, що перезаписує файл, спочатку створює backup цільового файла в межах тієї самої команди.
5. Спочатку відтворити дефект і зафіксувати докази; потім змінювати код. Не робити speculative refactor.
6. Зберігати робочі реалізації. Не переписувати PDF/DOCX/XLSX/PPTX preview без тесту, який доводить конкретну проблему.
7. Перевага перевіреним безкоштовним бібліотекам і готовим рішенням. Перед новою залежністю перевірити документацію потрібної версії, license, maintenance, offline operation, сумісність із Tauri/Node/macOS Apple Silicon та packaging.
8. Усі file/OCR/Vision/embedding/retrieval операції залишаються локальними. Жодних cloud fallback, платних API або обов'язкових віддалених сервісів.
9. Не додавати голосові, аудіо- чи відеофункції — вони поза scope.
10. UI redesign відкладений. У scope лише необхідні функціональні стани: progress, error, cancel, retry, recovery та доступність результатів.
11. Один batch — цілісний контракт/причина з regression tests. Не змішувати несумісні зміни лише заради великого commit.
12. Commit/push — лише після перевірок batch; після push звірити remote HEAD.

## 4. План робіт на 1–3 дні

# День 1 — Повний baseline проєкту та аудит реального стану файлової системи

Мета дня — зрозуміти, що вже працює, що зламано, що відсутнє і що не перевірено. Не починати з переписування коду.

### Batch 1. Git, середовище, архітектура та безпечна фіксація стану
- Звірити актуальний GitHub HEAD, source branch, audit branch та pinned audit baseline.
- Локально перевірити branch, HEAD, upstream, staged/unstaged/untracked changes, backups і локальні commits.
- Перевірити структуру репозиторію та межі основних компонентів: React frontend, Tauri/Rust, Agent Runtime/Node, SQLite/storage, Ollama/model routing, локальні assets.
- Зіставити package manifests, lockfiles, версії runtime/toolchain, build scripts, Tauri config, capabilities/CSP, CI та validation scripts.
- Перевірити, які команди реально входять до root check/test/build, а які підсистеми залишаються поза загальним gate.
- Зафіксувати результати наявних тестів і build-ів; не запускати руйнівні або масові data operations.
- Перевірити документацію на розбіжності з фактичним кодом, але не переписувати її до завершення інвентаризації.

Вихід: відтворюваний baseline із commit SHA, станом робочої копії, результатами перевірок і переліком зон ризику.

### Batch 2. Наскрізний аудит файлового конвеєра
Перевірити реальний ланцюг кожного файла, а не лише факт появи preview:
1. File picker та import validation.
2. Передача файлу через frontend → Tauri/Rust/Agent Runtime.
3. Створення blob, SHA-256, attachment version і references.
4. Визначення формату та вибір parser/adapter.
5. Extraction тексту, таблиць, формул, сторінок, аркушів, слайдів і метаданих.
6. Витягування embedded assets та збереження source locators.
7. OCR/Vision і локальні ресурси.
8. Chunking, embeddings, FTS5 та sqlite-vec.
9. Retrieval і передавання evidence у контекст AI.
10. Preview, повторне відкриття, re-import, re-index, retry, cancel, restart/recovery та delete.

Для кожної ланки записати: вхід, вихід, власника даних, статус, помилки, логування, тестове покриття та залежності.

Контрольні fixtures:
- PDF із цифровим текстом, сканований і змішаний PDF;
- DOCX із таблицями та embedded images;
- XLSX із кількома аркушами, формулами й числовими даними;
- PPTX із текстом і візуальними слайдами;
- TXT/MD/CSV;
- зображення для OCR/Vision;
- ZIP із вкладеними документами;
- пошкоджений або граничний файл для негативного сценарію.

Підтверджені preview PDF/DOCX/XLSX/PPTX зафіксувати як робочі спостереження; решту ланцюга перевірити окремо.

### Batch 3. Матриця стану та пріоритизація всього проєкту

Створити таблицю за кожною підсистемою та продуктовими можливостями:

| Підсистема | Статус | Доказ | Дефект / ризик | Пріоритет | Наступна дія |
|---|---|---|---|---|---|
| Запуск і базова інтерактивність | Працює за останнім спостереженням | Sonne стартує нормально | Не вигадувати startup incident | — | Не чіпати без доказів |
| PDF preview | Працює на UI-рівні | Preview відкрився | Extraction/indexing окремо не підтверджені | Перевірити | E2E fixture |
| DOCX preview | Працює на UI-рівні | Preview відкрився | Structure/assets окремо не підтверджені | Перевірити | E2E fixture |
| XLSX preview | Працює на UI-рівні | Preview відкрився | Sheets/formulas/provenance окремо не підтверджені | Перевірити | E2E fixture |
| PPTX preview | Працює на UI-рівні | Preview відкрився | Slide extraction/Vision окремо не підтверджені | Перевірити | E2E fixture |
| Storage/import | Не оцінювати без E2E | Результати Batch 2 | Blob/version/reference integrity | За доказами | Regression tests |
| OCR/Vision/assets | Не оцінювати без E2E | Результати Batch 2 | Asset coverage, retries, provenance | За доказами | Asset pipeline |
| Indexing/retrieval | Не оцінювати без E2E | Результати Batch 2 | Embedding/FTS/vector consistency | За доказами | Retrieval tests |
| Task lifecycle/recovery | Зіставити аудит і runtime | Logs/tests | Cancel/checkpoint/recovery | Високий за підтвердження | State-machine tests |
| Інші підсистеми проєкту | Перевірити за інвентаризацією | Build/tests/source | Реальні дефекти | За доказами | Окремі batches |

Для кожної знахідки:
- відділити confirmed від provisional;
- вказати severity і вплив на дані/коректність/безпеку/продуктивність;
- прив'язати до файлів коду, тесту та відтворення;
- не оголошувати дефект підтвердженим лише за статичним припущенням;
- визначити, що не чіпаємо, бо воно вже працює.

**Acceptance criteria дня 1**
- Є remote/local baseline і збережений стан робочої копії.
- Є карта основних компонентів та їхніх меж.
- Є матриця файлового конвеєра й статуси підтверджених сценаріїв.
- Preview чотирьох форматів збережено як працюючу поведінку.
- Є ранжований список реальних проблем від дрібних до критичних.
- Немає непідтвердженого startup freeze або іншого вигаданого інциденту.
- Немає змін коду без конкретної причини й критеріїв перевірки.

# День 2 — Усунення критичних проблем цілісності даних та надійності обробки

Мета дня — виправляти найнебезпечніші підтверджені проблеми в наскрізних контрактах. Точний порядок визначається результатами Дня 1.

### Batch 4. Storage, persistence, task lifecycle та recovery

У першу чергу перевірити:
- F-002 — помилки persistence повідомлень приховуються;
- F-008 — синхронні Tauri command waits блокують main thread;
- F-009 — IPC timeout не скасовує фактичне виконання Node;
- F-019 — recovery повторно використовує completed steps без відновлення реальних outputs;
- F-018 — planning recovery;
- F-021 — streamed output не checkpoint-иться до завершення;
- F-016 — Agent Runtime обходить спільну координацію Ollama;
- F-003/F-004 — send/restore error handling.

Вимоги:
- узгоджена модель станів task/workflow між frontend, Rust і Agent Runtime;
- стабільний task ID, progress, deadline, cancellation і terminal state;
- timeout не маскується під cancellation;
- cancellation доходить до виконавця й має підтверджений результат;
- завершені outputs зберігаються та відновлюються без повторного виконання;
- persistence errors не видаються за успішне збереження;
- checkpoint містить фактичний результат і посилання на нього;
- recovery перевіряє наявність і цілісність output перед reuse;
- Ollama concurrency узгоджена між усіма локальними викликами.

Не переписувати весь Agent Runtime: виправляти конкретні порушені контракти й додавати тести на crash/restart, timeout, cancellation та partial completion.

### Batch 5. File Engine, storage references та цілісність extraction

Перевірити/виправити за фактичними результатами:
- F-006 — file picker import guard (provisional до runtime-перевірки);
- F-011 — legacy Office format routing;
- F-012 — обмеження provenance;
- F-013/F-014 — archive ownership/depth;
- F-020 — інвалідація застарілих summaries після повторного extraction;
- F-025 — N+1 attachment hydration;
- F-026 — зайві копії великих binary buffers;
- F-033 — race condition у preview архівів.

Ключові інваріанти:
- один фізичний blob для однакового SHA-256 відповідно до чинної storage-моделі;
- attachment versions та references не губляться й не видаляють shared data;
- повторний імпорт/re-index ідемпотентний;
- extraction зберігає структуру та provenance;
- parser не заявляє успіх для вмісту, який не прочитав;
- preview не залежить від завершення background indexing;
- зміна source version інвалідує похідні дані, що більше не відповідають документу;
- видалення очищає лише справді невикористані записи;
- помилки та partial results видимі й відновлювані.

### Batch 6. Безпечна інтеграція бібліотек і середовищ виконання

- Звірити parser/resolver/format registry з реальною підтримкою OfficeParser та інших наявних бібліотек.
- Перевірити локальні assets PDF.js, Tesseract traineddata, моделі Ollama та інші runtime resources.
- Для кожної нової бібліотеки зробити compatibility/license/maintenance/offline/package review.
- Перевірити Rust ↔ Node IPC payload limits, error propagation та resource ownership.
- Перевірити CSP і Tauri capabilities на мінімально необхідні дозволи.
- Переконатися, що file workflows не мають cloud/network fallback.
- Не додавати альтернативний parser або compute engine без доведеного gap у чинному стеку.

**Acceptance criteria дня 2**
- Критичні дефекти цілісності даних виправлені або ізольовані з конкретним workaround та планом.
- Cancel/timeout/retry/recovery перевіряються тестами, а не лише UI-станом.
- Storage references, blobs і attachment versions проходять повторний import/delete/restart tests.
- Підтверджені preview не регресували.
- Extraction results і provenance звірені з контрольними fixtures.
- Немає неправдивих completed states та втрати завершених outputs.

# День 3 — Assets, індексація, продуктивність, безпека та повна перевірка проєкту

Мета дня — закрити найважливіші проблеми повного file pipeline та перевірити інтеграцію компонентів. Якщо обсяг перевищує доступний час, незавершені задачі залишаються відкритими, без зниження критеріїв якості.

### Batch 7. OCR, Vision, embedded assets та індексація

Пріоритетні findings:
- F-032 — Vision timeout/retry/progress;
- F-015 — vector self-repair без canonical embeddings;
- F-031 — sqlite-vec tiny-vector risk (provisional);
- F-007 — preview search cancellation.

Вимоги:
- інвентаризувати та зберігати всі embedded images;
- не вводити штучний ліміт у 4 зображення для явного запиту користувача про аналіз документа;
- background Vision може використовувати обмежену concurrency, але всі assets мають залишатися доступними для on-demand analysis;
- кожен asset зберігає source locator (page/sheet/slide/section), статус, attempts, результат або помилку;
- retry повторює лише failed/retryable assets, не перераховує успішні без потреби;
- успішний результат asset зберігається одразу;
- OCR використовує лише локально доступні мовні ресурси;
- embeddings створюються локально через Ollama;
- self-repair не вигадує відсутні canonical embeddings;
- FTS5/sqlite-vec синхронізовані з canonical chunks;
- Vision results доступні подальшому retrieval/AI analysis із provenance.

### Batch 8. Великі документи, Map-Reduce та ресурси

Перевірити:
- F-024 — повторне сканування transcript;
- F-037 — відсутність глобального deadline/progress для Map-Reduce;
- F-001 — надмірна orchestration відповідальність App.tsx;
- F-026 — memory amplification через binary copies.

Вимоги:
- streaming/chunked processing там, де це підтримують бібліотеки;
- adaptive chunking за типом контенту;
- поступова індексація;
- контроль RAM/CPU та concurrency;
- автоматичне продовження великих batch-ів замість прихованого truncation;
- checkpoint після кожної завершеної частини;
- загальний deadline та чесний progress;
- retry не перезапускає вже успішні частини;
- partial result не позначається complete;
- explicit full-document analysis відокремлений від фонового extraction/indexing.

### Batch 9. Безпека, CI, тестове покриття та проєктна цілісність

- F-005 — frontend integration test gaps;
- F-010 — bounded JSONL allocation (provisional);
- F-028 — CSP;
- F-029 — root validation не охоплює Agent Runtime;
- F-035/F-036 — CI coverage та write permissions;
- F-030 — unused Mammoth dependency (після usage/format verification);
- F-034 — застаріла документація;
- F-023 — chat selection/reopen UI (оцінити як project-level gap, не змішувати з file pipeline);
- F-031 — sqlite-vec numerical risk (лише після цільового test).

Перевірки:
- root validation охоплює frontend, Agent Runtime та Rust;
- окремо запускаються tests/build/smoke checks кожної підсистеми;
- CI має мінімальні permissions і не мутує source branches;
- IPC frames обмежені до алокації/передачі;
- archive path traversal, symlink, recursion, decompression ratio/size та shared resource budgets мають adversarial tests;
- CSP/capabilities перевірені у реальному Tauri WebView;
- документація відповідає фактичній архітектурі, командам, моделям і локальним ресурсам;
- dependency cleanup робиться лише після перевірки непрямих usage та round-trip fixtures.

### Batch 10. Повний regression gate та звіт

- Root tests, Agent Runtime tests/build/smoke, Rust fmt/check/tests.
- Production build і перевірка packaged app, якщо середовище дозволяє.
- Повторний E2E прогін контрольного corpus.
- Перевірка restart/resume, cancellation, retry, повторної індексації, delete та storage recovery.
- Перевірка offline-режиму з мережевою блокадою для file/OCR/Vision/embedding/retrieval.
- Тести великих, пошкоджених, змішаних і граничних файлів.
- Вимірювання RAM, часу обробки та concurrency для representative fixtures.
- Збереження логів/артефактів тестів, версій, commit SHA, відомих обмежень і наступних робіт.

**Acceptance criteria дня 3**
- Всі P1 findings повторно перевірені на актуальному source HEAD.
- File pipeline має підтверджені результати на контрольному corpus.
- Assets, chunks, embeddings та worker outputs не губляться при retry/restart.
- Offline workflow підтверджений.
- Root validation охоплює всі основні runtime components.
- Усі partial/unsupported результати явно позначені.
- Залишкові P2/P3 і продуктові етапи мають конкретний наступний план.

## 5. Пріоритети від дрібних до критичних

Це розподіл findings із pinned audit baseline, а не твердження, що всі вони вже відтворені на поточному runtime. Перед кожним fix перевірити актуальність finding на source HEAD.

| Рівень | Findings / напрям | Основна дія |
|---|---|---|
| P3 / низький | F-030 unused Mammoth; F-034 stale docs | Usage audit, документація, cleanup після перевірки |
| P2 / якість та UX | F-001 App.tsx; F-003/F-004 chat errors; F-005 tests; F-023 chat navigation | Контракти, інтеграційні тести, обмежений refactor |
| P2 / ingestion та preview | F-006, F-007, F-011, F-012, F-033 | Picker guard, cancellation, format routing, provenance, race |
| P2 / storage та archive | F-013, F-014, F-020, F-025, F-026 | Ownership, depth, invalidation, hydration, memory |
| P2 / retrieval та AI | F-015, F-016, F-031, F-032, F-037 | Canonical embeddings, scheduler, Vision, Map-Reduce |
| P2 / security та CI | F-010, F-028, F-029, F-035, F-036 | Bounded IPC, CSP, permissions, validation coverage |
| P1 / критичний reliability | F-002, F-008, F-009, F-019 | Persistence, main-thread blocking, real cancellation, recovery outputs |

Канонічний scope аудиту: 34 активні findings — 4 P1, 28 P2, 2 P3; 31 confirmed і 3 provisional (F-006, F-010, F-031). Історичні aliases F-017, F-022, F-027 не рахуються окремо. Ці числа належать pinned audit snapshot і мають бути повторно звірені, якщо source HEAD змінився.

## 6. Зв'язок із 10 продуктовими етапами з Sonne plan.docx

Початкові десять етапів зберігаються як повний scope продукту. Оперативні 1–3 дні не замінюють і не скорочують цей план.

| Продуктовий етап | Зміст із продуктового плану | Місце в оперативному плані |
|---|---|---|
| 0. Фіксація реального стану | Git/local state, тести, наскрізні PDF/DOCX/XLSX/PPTX, матриця status | День 1 / Batches 1–3 |
| 1. Надійна архітектура обробки | Worker/process isolation, async Tauri, cancellation, Rust/Mastra recovery, checkpoints, CSP/permissions | День 2 / Batches 4, 6; продовження за потреби |
| 2. Універсальний File Engine | Format routing, Office/PDF/text/data formats, structure, encoding, fallback adapters | День 1 audit + День 2 / Batch 5 |
| 3. OCR, Vision та embedded assets | Asset inventory, OCR, Vision, provenance, concurrency, cache/retry | День 3 / Batch 7 |
| 4. Великі документи та продуктивність | Streaming, adaptive chunking, memory, incremental indexing, resume | День 3 / Batch 8 |
| 5. Інтелектуальна робота з документами | Map-Reduce, evidence retrieval, FTS5/sqlite-vec, Q&A, comparison, citations | Після стабілізації ingestion/indexing; основа перевіряється в Batch 8–10 |
| 6. Таблиці, обчислення та дані | XLSX/CSV structure, formulas, numeric analysis, local Python/DuckDB sandbox | Окремий наступний продуктовий етап після надійного extraction |
| 7. Архіви та комплексні набори | Recursive archives, nested entries, safety budgets, recovery | Базова перевірка День 1–2; повне покриття — окремий етап |
| 8. Генерація результатів | DOCX/XLSX/PPTX/PDF generation, validation, editing, approval | Окремий етап після стабілізації читання та аналізу |
| 9. Фінальна перевірка та оптимізація | Benchmark, damaged/large files, restart/resume, offline, packaging, platform checks | День 3 / Batch 10 і наступні release iterations |

## 7. Definition of Done для кожного batch

- Зафіксований актуальний source branch/HEAD і стан локальної робочої копії.
- Finding підтверджений кодом + reproduction/test/log або позначений provisional.
- Backup створений до кожного overwrite.
- Є короткий опис root cause, data/API contract, failure behavior і migration impact.
- Додані позитивні, негативні, boundary, cancellation та recovery tests відповідно до зміни.
- Перевірені format/provenance/data integrity, якщо batch стосується файлів.
- git diff --check, fmt, typecheck, tests і build проходять у відповідному scope.
- Не зламані підтверджені робочі сценарії, зокрема чотири preview.
- Немає cloud fallback або неочікуваного мережевого доступу.
- Commit містить завершений логічний batch; push підтверджений remote HEAD.
- Findings Register і цей roadmap оновлені test evidence та commit SHA.

## 8. Порядок старту

Починати з **Дня 1 / Batch 1 — повний baseline проєкту**, далі Batch 2 — наскрізний файловий аудит, потім Batch 3 — матриця стану та пріоритети. Не починати з переписування preview, storage чи parser-ів навмання.

Після отримання доказів виконувати цілісні batches у пріоритетному порядку: спочатку data integrity та task/recovery contracts, далі file engine/assets/indexing, потім performance/security/CI та повний regression gate.

**Головний критерій успіху:** Sonne зберігає вже робочі можливості, надійно обробляє файли від імпорту до використання AI, не втрачає дані й результати, коректно скасовує та відновлює завдання, а стан усього проєкту підтверджений тестами й доказами — без вигаданих інцидентів і без поверхневого позначення незавершених функцій як готових.
