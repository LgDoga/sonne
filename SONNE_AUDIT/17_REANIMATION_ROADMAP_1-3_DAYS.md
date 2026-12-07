# SONNE — Реанімація проєкту та файлової системи за 1–3 дні

- Статус: оперативний план стабілізації та відновлення, не звіт про вже виконані виправлення.
- Репозиторій: `LgDoga/sonne`.
- Документаційна гілка: `audit/sonne-full-project-audit`.
- Source baseline аудиту: `fix/agent-coverage-integrity-20261202` @ `01672a87985bb4b9a932060cfa4ce68e39a19f9e`.
- Повний реєстр відомих дефектів: `SONNE_AUDIT/FINDINGS_REGISTER.md`.
- Детальний довгостроковий план: `SONNE_AUDIT/16_REMEDIATION_ROADMAP.md`.
- Мета цього документа: за 1–3 робочі дні повернути застосунок у стабільний стан, відновити базовий наскрізний файловий workflow та усунути підтверджені блокери. Це цільовий аварійний план, а не гарантія закриття всіх 34 findings або реалізації всіх майбутніх можливостей за цей строк.

## 1. Що вважаємо поточним інцидентом

За повідомленням користувача: Sonne було запущено, після запуску застосунок одразу намертво завис. Користувач не натискав жодних елементів інтерфейсу, не відкривав file picker і не вибирав файл.

Отже:
- інцидент класифікується як **startup freeze**;
- не можна приписувати його PDF, OfficeParser, OCR, Vision або імпорту — жоден із цих шляхів не був запущений користувачем у цьому відтворенні;
- PDF preview, який міг бути видимим раніше, не доводить причину поточного зависання;
- першопричина невідома до збору startup logs, stack/sample та відтворення;
- будь-яка зміна коду до встановлення фактичного блокуючого шляху є передчасною.

## 2. Ціль на 1–3 дні

### Обов'язковий результат
1. Застосунок стабільно запускається, не зависає під час старту та залишається інтерактивним.
2. Відомо, який саме startup крок спричинив зависання, або є чітко обмежений список гіпотез із вимірюваннями.
3. Відновлено базовий файловий цикл на контрольних fixtures: вибір/додавання → збереження → extraction → індексація → preview → запит до документа → видалення без втрати спільних даних.
4. Підтверджено, що вже збережені файли, attachment versions, assets, chunks та індекси не пошкоджуються повторними запусками чи recovery.
5. Критичні P1 findings або виправлені, або ізольовані безпечним workaround із зафіксованим ризиком.
6. Є зелений набір перевірок, короткий звіт і commit SHA з regression tests.

### Що не обіцяємо за 1–3 дні
Повна реалізація всіх форматів, бездоганний OCR/Vision для кожного документа, advanced document Q&A, spreadsheet compute engine, генерація всіх Office/PDF форматів, повний security hardening та cross-platform packaging можуть потребувати окремих наступних ітерацій. Їх не можна імітувати «успішним» статусом або небезпечним великим переписуванням.

## 3. Правила аварійної роботи

1. Перед початком зафіксувати актуальні remote/local branch, HEAD, upstream, diff і всі untracked файли. Не робити reset, clean, force checkout або видалення backup-каталогів.
2. Не торкатися користувацьких storage blobs, SQLite DB, attachments, backups або benchmark corpus під час діагностики.
3. До кожного перезапису файлу створювати backup у тій самій команді.
4. Один batch — одна логічна причина/контракт, тести й окремий commit. Не змішувати startup, SQLite schema migration і великий UI refactor в один diff.
5. Спочатку відтворити та виміряти; потім змінювати. Не робити speculative refactor.
6. Перевага наявним бібліотекам і механізмам. Нові залежності — лише після перевірки документації конкретної версії, ліцензії, підтримки macOS Apple Silicon, offline operation, packaging та maintenance.
7. Усі file/OCR/Vision/embedding/retrieval процеси залишаються локальними. Заборонені cloud fallback, платні API та обов'язкові віддалені сервіси.
8. UI redesign не входить у цей аварійний scope. Входять тільки необхідні функціональні стани: loading/progress, error, cancel, recovery та відсутність зависання.
9. Не запускати масовий імпорт чи destructive recovery на єдиній копії реальних даних. Перші E2E перевірки — на копіях fixtures/ізольованій тестовій БД.
10. Після кожного batch: diff review, regression tests, build, перевірка відсутності випадкових змін даних; commit/push тільки після проходження acceptance criteria.

## 4. План робіт по днях

# День 1 — Відновити запуск і керованість застосунку

## Batch 1. Безпечна фіксація стану
- Перевірити remote HEAD source та audit branches; зіставити з pinned baseline.
- На локальній машині перевірити branch, HEAD, upstream, staged/unstaged/untracked changes і backups.
- Зберегти поточні startup logs та конфігурацію запуску до будь-яких змін.
- Зафіксувати точний спосіб запуску (dev чи packaged), час до freeze, чи з'являється вікно, чи оновлюється UI, CPU/RAM процесів.
- Не запускати ще один важкий тест, поки не збережено докази поточного стану.

**Вихід:** незмінений baseline і пакет діагностичних доказів.

## Batch 2. Startup trace та локалізація блокування
Пройти запуск по контрольних точках, додаючи тимчасову/структуровану діагностику без зміни логіки:
1. процес Tauri створений;
2. WebView завантажив frontend bundle;
3. React mount завершився;
4. стартова ініціалізація state/context завершилась;
5. SQLite open/migrations/recovery завершились;
6. Ollama health/model discovery завершились або коректно перейшли в degraded state;
7. Agent Runtime sidecar стартував/відповів або коректно позначився unavailable;
8. chat/session restore завершився;
9. головний екран став інтерактивним.

Для кожного кроку записати timestamp, duration, результат і correlation ID. Не чекати синхронно нескінченно на Ollama, sidecar, file scan чи recovery. Не припускати, що всі ці кроки реально виконуються під час старту — перевірити код і логи.

**Діагностичні інструменти macOS:** системний Activity Monitor; process sampling для завислого процесу; unified/app logs; Rust/Node logs. Знімати stack/sample до force quit, якщо це можливо. Не публікувати приватні шляхи/вміст документів у логах.

## Batch 3. Мінімальний startup fix
Виправляти тільки підтверджений блокуючий шлях. Потенційні області для перевірки, не твердження про причину:
- синхронна робота на Tauri main thread;
- блокуючий IPC або очікування sidecar;
- нескінченний/довгий startup recovery;
- SQLite lock contention або migration;
- синхронний filesystem scan/rehydration;
- необроблена Promise rejection або deadlock у startup state;
- Ollama/model discovery, який блокує готовність UI;
- React effect/listener loop або повторна ініціалізація.

Потрібний принцип: показати основний shell і зробити його інтерактивним якомога раніше; залежні сервіси запускати керовано, із таймаутом, cancellation і degraded state. Не приховувати помилки й не оголошувати систему готовою, якщо критична функція недоступна.

**Acceptance criteria дня 1**
- Застосунок запускається 3 рази поспіль без freeze.
- Основний UI інтерактивний до завершення необов'язкових сервісів.
- Startup trace показує тривалість усіх контрольних точок.
- Відсутні необмежені synchronous waits на головному потоці.
- Є regression test для знайденої причини.
- Дані користувача не змінювалися під час діагностики.

# День 2 — Відновити надійність задач, чату та базового File Engine

## Batch 4. Task lifecycle, IPC та recovery
Пріоритетні findings:
- F-008 — синхронні Tauri command waits;
- F-009 — timeout не зупиняє Node execution;
- F-018 — неповне відновлення planning;
- F-019 — completed worker outputs не повертаються;
- F-016 — Agent Runtime обходить спільну координацію Ollama;
- F-002 — помилки збереження повідомлень ковтаються;
- F-003/F-004 — помилки send/restore не мають надійного UI recovery;
- F-021 — stream не checkpoint-иться до завершення.

Мінімальний необхідний контракт:
- кожна задача має стабільний ID, стан, progress, deadline та cancellation;
- timeout не прирівнюється до cancellation;
- cancellation проходить UI → Rust → Node/worker і завершується acknowledgment або явним failed-to-stop станом;
- completed outputs зберігаються і відновлюються, а не перегенеровуються;
- persistence errors показуються явно, не маскуються як успіх;
- частковий stream зберігається checkpoint-ами;
- Ollama requests координуються через узгоджений локальний scheduler/lease.

Не переписувати весь Agent Runtime. Виправити мінімальну наскрізну state machine та її порушені контракти.

## Batch 5. Базовий наскрізний файловий workflow
Перевірити і виправити на окремих тестових копіях:
- PDF із цифровим текстом;
- PDF зі сканованими сторінками;
- DOCX з таблицею та embedded image;
- XLSX із кількома аркушами;
- PPTX із текстом і візуальними слайдами;
- TXT/MD/CSV;
- ZIP з одним рівнем вкладених документів.

Перевірки:
1. file picker/import command не блокує UI;
2. file size/type/duplicate validation узгоджені між frontend і Rust;
3. файл зберігається як blob і attachment version з правильними посиланнями;
4. extraction повертає текст і структуру з provenance;
5. кожен asset має стан processed/failed/unsupported або pending;
6. preview відкривається незалежно від фонового indexing;
7. повторний імпорт не створює зайвих blob/version/asset записів;
8. delete chat прибирає лише непотрібні references, не спільні blobs;
9. після restart дані та preview відновлюються.

Знахідки, що належать сюди:
- F-006 — picker import guard (поки provisional, потрібен runtime test);
- F-011 — legacy Office dispatch;
- F-012 — provenance limit;
- F-013/F-014 — archive ownership/depth;
- F-020 — stale summaries;
- F-025 — N+1 attachment hydration;
- F-026 — зайві копії binary data;
- F-033 — archive preview race.

**Acceptance criteria дня 2**
- Кожен із контрольних форматів має явний результат supported/partial/unsupported.
- Для supported fixtures текст/структура/provenance збігаються з очікуванням.
- Не губляться attachments/assets після restart.
- Delete/re-import не пошкоджує shared data.
- Cancel/timeout/retry не залишає фальшивих completed/running states.
- Root test gate запускає frontend, Agent Runtime і Rust checks.

# День 3 — Vision, індексація, великі документи та фінальна перевірка

## Batch 6. OCR/Vision/assets та індексація
Пріоритет:
- F-032 — serial Vision waits, retry повторює завершені assets, недостатній progress;
- F-015 — vector self-repair без canonical embeddings;
- F-031 — sqlite-vec tiny-vector ризик (provisional);
- F-007 — preview search cancellation.

Обов'язкові властивості:
- усі embedded images інвентаризуються і зберігаються; жодного штучного чотиризображеневого cap для explicit user-requested analysis;
- background Vision може мати контрольовану concurrency, але всі assets залишаються доступними для on-demand analysis;
- OCR працює лише з локальними мовними ресурсами, які реально встановлені;
- кожен asset має source locator (page/sheet/slide/section), status, attempt та result/error;
- retry обробляє тільки failed/retryable assets;
- результат кожного успішного asset зберігається одразу;
- embeddings створюються локально через Ollama, а repair не вигадує embeddings, яких немає;
- FTS5 і sqlite-vec узгоджені з canonical chunk records.

## Batch 7. Великі документи та Map-Reduce
- F-024 — зайве повторне сканування transcript;
- F-037 — Map-Reduce без загального deadline/progress;
- F-001 — надмірна orchestration відповідальність App.tsx (лише мінімальне розділення, якщо потрібне для безпечного фіксу).

Вимоги:
- chunked/streaming processing там, де parser це підтримує;
- не копіювати великі binary buffers без потреби;
- загальний deadline і видимий progress для повного аналізу;
- checkpoint після кожної завершеної частини;
- не позначати partial result як complete;
- не перезапускати успішні частини при retry;
- explicit full-document analysis відокремлений від фонового extraction/indexing.

## Batch 8. Release gate і звіт
- Root tests + Agent Runtime tests/build + Rust fmt/check/tests.
- Production build.
- Regression tests на startup freeze, task cancellation, crash/restart, chat persistence, storage recovery, file fixtures, OCR/Vision retry.
- Перевірка offline: заблокувати мережу для file/OCR/Vision/embedding/retrieval flows і переконатися, що вони використовують локальні ресурси.
- Перевірити CSP/capabilities і CI least privilege (F-028, F-035, F-036).
- Перевірити archive traversal/decompression limits та IPC frame limits (F-010, F-014).
- Зберегти результати, версії, commit SHA, відомі обмеження і наступні задачі.

**Acceptance criteria дня 3**
- Усі P1 findings повторно перевірені; кожен закритий або має безпечний workaround і власника наступного кроку.
- Startup regression suite проходить.
- Контрольний file corpus проходить визначені checks.
- Немає втрати вже завершених asset/chunk/worker outputs після retry/restart.
- Offline file workflow підтверджений.
- Звіт не приховує unsupported/partial результати.

## 5. Повний перелік findings і їхній пріоритет

Це не нові висновки про поточний runtime; це розподіл findings із pinned audit baseline. Кожну знахідку повторно перевірити на актуальному HEAD перед виправленням.

| Пріоритет | Findings | Робота |
|---|---|---|
| Негайно: startup/reliability | Новий runtime incident: startup freeze; F-008, F-009, F-002, F-019 | Відтворення, instrumentation, unblock main thread, task/persistence/recovery |
| Високий: core file pipeline | F-006, F-011, F-012, F-013, F-014, F-020, F-026, F-032, F-033 | Import, routing, provenance, archive ownership, assets, memory, preview |
| Високий: orchestration/performance | F-016, F-018, F-021, F-024, F-025, F-037 | scheduler, planning/recovery, checkpoints, transcript, hydration, Map-Reduce |
| Середній: quality/security | F-003, F-004, F-005, F-007, F-010, F-015, F-028, F-029, F-031, F-035, F-036 | chat errors, tests, cancellation, IPC, vector repair, CSP, CI |
| Після стабілізації | F-001, F-023, F-030, F-034 | App.tsx decomposition, chat navigation, dependency/docs cleanup |

Канонічний scope аудиту: 34 активні findings — 4 P1, 28 P2, 2 P3; 31 confirmed і 3 provisional (F-006, F-010, F-031). Історичні дублікати F-017, F-022, F-027 окремо не рахуються. Ці цифри належать pinned audit snapshot і мають бути перевірені при зміні source HEAD.

## 6. Як використовувати продуктовий план із 10 етапів

Початковий `Sonne plan.docx` зберігається як повний продуктовий scope:
- Етап 0 — фіксація реального стану: День 1 / Batch 1.
- Етап 1 — архітектура надійної обробки: День 1–2 / Batches 2–4.
- Етап 2 — Universal File Engine: День 2 / Batch 5.
- Етап 3 — OCR, Vision, embedded assets: День 3 / Batch 6.
- Етап 4 — великі документи та продуктивність: День 3 / Batch 7.
- Етап 5 — інтелектуальна робота з документами: після стабілізації core pipeline; частина перевірок у Batch 7.
- Етап 6 — таблиці, обчислення та дані: наступна окрема фаза.
- Етап 7 — архіви та комплексні набори: базова безпечність у День 2, повне покриття після цього.
- Етап 8 — генерація результатів: після стабілізації читання/аналізу.
- Етап 9 — benchmark, оптимізація та packaging: Batch 8 і подальші release iterations.

Таким чином 1–3 дні — це аварійна реанімація й підтвердження основного workflow, а не скорочення всіх десяти продуктових етапів до поверхневого «done».

## 7. Definition of Done

Для кожного batch:
- актуальний source HEAD та стан робочої копії зафіксовані;
- причина дефекту підтверджена логами, тестом або мінімальним reproduction;
- backup створений до overwrite;
- додані regression, negative, boundary, cancellation та recovery tests відповідно до зміни;
- diff перевірений, форматування/typecheck/tests/build проходять;
- немає cloud fallback і неочікуваного мережевого доступу;
- user data та backup-и збережені;
- commit містить лише завершений batch;
- push підтверджений перевіркою remote HEAD;
- roadmap/findings register оновлені commit SHA та test evidence.

## 8. Порядок старту

Починати з **Дня 1 / Batch 1**, а не з масового виправлення findings. Не запускати підряд усі тести та імпорти до збереження startup evidence. Після Batch 1 перейти до Batch 2; будь-який code fix дозволений тільки після встановлення конкретного блокуючого шляху.

**Головний критерій успіху:** Sonne знову надійно запускається, залишається інтерактивною, зберігає дані та може безпечно пройти базовий локальний файловий workflow. Усе інше планується поверх стабільного фундаменту.
