# Состояние модулей

## Передача существующих персонажей — #264

На общем компьютере CMP-009 открывает выбор профиля по метке и постоянному
идентификатору. После подтверждения шторки PLY-030 в APP-004 появляются
неназначенные оригиналы FINAL этой установки. В APP-003 человек видит
получателя и выбранные листы и подтверждает их передачу. До этого момента
выбор можно отменить и вернуть устройство мастеру.

Хост сверяет установку, профиль, квитанцию шторки, ревизии выбора и каждого
оригинала. Одна транзакция SQLite закрепляет весь набор за профилем и
записывает квитанцию. Оригиналы сохраняют UUID, содержимое и происхождение.
После привязки список и открытие листов учитывают принадлежность профилю.
Для допуска в кампанию по-прежнему требуется отдельная заявка.

После «Позже» мастер подтверждает возврат устройства. Продолжение той же
передачи после перезапуска снова показывает шторку получателя. Его
подтверждение открывает APP-004 с принадлежащими ему листами. Подтверждения
рассчитаны на добровольную передачу общего устройства между людьми.

## Повторный вход в локальную библиотеку — #264

Atlas 1.25/B20 и [ADR 0097](../adr/0097-existing-owner-library-reentry.md)
задают вход из нейтральной APP-003 в собственную APP-004. Хост проверяет
принадлежность сохранённого FINAL выбранному профилю и выдаёт новую адресованную
передачу в текущей кампании. После просмотра владелец может вернуть устройство
мастеру с пустым выбором. Для перехода из завершённой кампании А хост сверяет
её сохранённое состояние, отсутствие незавершённых операций, квитанцию создания
Б и действующий контекст мастера Б. Профиль выбирают по постоянному ID, в том
числе при совпадении меток. До подтверждения PLY-030 на экране виден адресат
передачи. Имена персонажей появляются в APP-004 после подтверждения. Возврат
через APP-003::014 требует отдельного подтверждения мастера Б.
[Проверка с двумя владельцами](../../tests/e2e/host-local-owner-library-reentry.spec.ts).

## Игрок на компьютере мастера — #263

Из настроек кампании мастер открывает CMP-009. У нового профиля есть собственные
метка и идентификатор. До подтверждения в PLY-030 получатель видит адресата
передачи. После подтверждения он попадает в свою APP-004. Первая запись
персонажа в SQLite связывает оригинал с этим профилем в транзакции сохранения
чекпойнта. Локальные персонажи прежней библиотеки устройства сохраняют своего
владельца. [Журнал передачи и привязок](../../src/persistence/host-local-seat.ts).

В NET-017 мастер работает с заявкой выбранного профиля. Игрок принимает
предложение в NET-027. Связь квитанции допуска с контроллером определяет, какая
вкладка открывает NET-006. Мастер задаёт время и выполняет первый Start в своей
NET-016. При физической передаче хост закрывает выдачу прежней роли, включая
фоновые вкладки. После перезапуска браузер предъявляет подтверждение передачи,
а хост проверяет адресата и восстанавливает доступ.
[Контракт передачи](../adr/0096-host-local-admission-and-lobby-handoff.md).

После подтверждённой отмены заявки возврат из NET-003 освобождает временную
вкладку. После окончательного отказа мастера или игрока её освобождает возврат
из NET-007. После трёх таких возвратов следующий профиль может подать заявку.
Профили, их FINAL и квитанции сохраняются. [Проверка отмен](../../src/host/host-local-application-returns.test.ts).

Мастер может выбрать в NET-017 прежнюю заявку с окончательным отказом. Адресат
подтверждает свою шторку PLY-030 и читает исходное решение в NET-007. При
`PLAYER_DECLINED` он также может открыть прежнее предложение в NET-027 и
вернуться к решению. Просмотр сохраняет исходный журнал и обходится без новой
вкладки и игрового контроллера. [Проверка повторного просмотра](../../src/host/host-local-seat-runtime.test.ts).

## Передача устройства в лобби — источник #297

Atlas 1.24/B19 определяет выбор локальной заявки в NET-017, возврат мастеру
до отправки, после отмены или отказа, а также передачу между NET-006 и NET-016
до первого Start. Для допущенной заблокированной копии после Start доступны
собственная NET-006 и адресный возврат к мирной GM-001. Экранные действия,
хранение и восстановление на общем компьютере реализуются в #263.
[Решение и связь с готовностью устройства](../adr/0096-host-local-admission-and-lobby-handoff.md).

## Игровые места обычного устройства — #262

До допуска PLY-027 показывает пустой список. Из него игрок может вернуться в APP-003,
выбрать в библиотеке APP-004 от одного до трёх своих FINAL и продолжить в NET-003.
Этот выбор меняет черновик заявки. Игровое место появляется после допуска #172,
когда квитанция связывает канал ввода и контроллера с конкретным персонажем кампании.
После отмены ожидающей заявки NET-003 показывает текущий статус кампании.
Возврат к подбору персонажей доступен в PAUSED после завершения команды.

После Start единственный допущенный игрок видит своё место рядом с листом в PLY-001.
Если в той же кампании доступно другое место, открытие PLY-027 удаляет прежний лист.
В других открытых вкладках хост убирает личные данные. Если вкладка с библиотекой
потеряла соединение раньше, она сама удаляет имена и кнопки открытия персонажей.
При восстановлении связи хост заново определяет, какой экран ей доступен.
Если перезагрузка страницы закрыла прежнее соединение во время восстановления,
новое соединение получает экран по сохранённой квитанции допуска.
При выборе места хост подтверждает исходную сцену у мастера. Если оба места
вошли в игру по одной квитанции допуска, хост сверяет их со списком участников
сцены и показывает в PLY-030 номер получателя. Когда получатель подтверждает
передачу, хост проверяет его место и отправляет PLY-029 и мирную сцену
его персонажа в подтвердивший браузер. Если во время чтения оборвался действующий
канал к мастеру, хост один раз восстанавливает соединение и повторяет чтение.
Отказ мастера завершает попытку передачи. Ожидающая команда остаётся у своего места.
Миграция 0026 сохраняет открытие списка мест, начало передачи и подтверждение
в локальной SQLite. После F5 в списке игрок снова видит выбор места. При потере
ответа браузер получателя повторяет ту же команду после
перезапуска хоста. Профили, привязка сохранённых FINAL и игровые вкладки
устройства мастера относятся к #263–#265.
[Контракт](../../src/shared/ordinary-seat.ts),
[сценарии Chrome](../../tests/e2e/ordinary-local-seats.spec.ts).

## Источник привязки сохранённых FINAL — #249

Atlas 1.23/B18 задаёт два подтверждения при передаче существующих персонажей.
Первое открывает выбирающему только неназначенные FINAL устройства. После явной
привязки второе подтверждение открывает получателю его собственную библиотеку.
При выборе «Позже» назначение сохраняется. Возобновить передачу можно с меткой и
идентификатором адресата, в том числе после перезапуска. Связь оригинала с реальной
вкладкой возникает по подтверждённой строке допуска #171/#172. Реализация профиля,
привязки и игровых вкладок закреплена за #263, #264 и #265 соответственно.
[Контракт и границы поставки](../adr/0095-local-owner-binding-for-existing-finals.md).

## Портреты версий врагов — #261

После поставки #260 в PR #293 мастер использует тот же редактор и для портрета
обоих видов врагов. Выбор файла и очистка доступны в ENM-005/011 и ENM-017.
Хост проверяет тип, размер и содержимое, фиксирует SHA-256 и привязывает
изображение к попытке. Миграция 0025 хранит загрузки отдельно от журнала
команд, поэтому чтение истории команд не загружает в память все изображения.
ENM-020 берёт байты для выбранной версии. Бросок монстра сохраняет хэш
портрета на момент операции. Общая приёмка #188 и #113 охватывает
[31 мастерскую форму](master-authoring-acceptance-261.md).

## Снимок перед фиксацией R4 — 2026-11-15

#260 ещё не поставлена; #259/PR292 поставлена, #188/#113 открыты. Clean01/02
остаются FAILED. Clean03 R3 `0c16028f/e2039755` прерван без итогового результата
и блоков ошибок: девять строк отказов в семи файлах не определяют их категории;
device-worker сообщил о превышении времени завершения.

Владелец разрешил локальный beforeEach 90 с только для двух сценариев подтверждённой поставки
атласа; глобальный hook/default прежний. Семь индивидуальных строк: NPC —
90/120 с, два identity — по 90 с, Советник — 120 с, weapon MANUAL/AUTO — по 90 с.
Device metadata — 120 с, source-hygiene — 30 с, monster AUTO/MANUAL —
300/120 с, MECHANICAL — 900 с, displayed costs — 360 с и replacement —
5400 с сохранены, как и производственный код, фикстуры и проверки,
общие настройки/workers/retries/CI. Правка пяти тестовых файлов — только
бюджеты/комментарии (+14/−8), Prettier без дополнительного переформатирования.

После правки целевой набор: 13 PASS / 255 отфильтрованы и не выполнялись,
восемь файлов / 268 строк, 82,747 с от npm spawn до закрытия, естественный exit 0.
Наблюдались пять разных рабочих процессов, максимум четыре одновременно; финальных
процессов/наблюдателей нет. Первый wrapper не запустил тесты из-за предела
OS-observer4 с и сохранён неуспешным; во втором лишь первоначальный внешний
OS-запрос получил 15 с, периодические — прежние 4 с. Это не тестовый/hook бюджет.
Ресурсные выборки не устанавливают прежнюю причину, истинные пики, запас полного
набора или наличие/отсутствие утечки. Категории девяти clean03 строк и каскад
не доказаны. [Точные границы](monster-stat-roll-once-260.md).

Датированный снимок до фиксации R4: новый окончательный SHA, полные 318 файлов,
пять независимых чистых этапов и CI ещё ожидаются; их факты войдут в PR/журналы,
без обязательного post-gate коммита. После подтверждённой поставки #260 —
остановка и промпт для нового чата с усилием «Очень высокое»; #261 не начата и не запускается.

## Историческое состояние до R4 — характеристики CUSTOM_MONSTER #260

На поставленном #259 переиспользованы enemy application/store, sealed QUEUE,
known-command replay и GM controls. ENM012/017 → ENM018 даёт семь независимых
натуральных R20; ENM019 отделяет исходную квитанцию от текущих ручных правок.
Технический черновик не заменяет принятый body и не забывает знания до его
явного принятия. Migration0024 расширяет только разрешённые child cursors;
старые record/receipt JSON и исторические schemas21/22/23 сохраняются.

Один целевой production Chrome case с двумя полными потоками прошёл за125,333с
без retry: CREATE/V1 и N+1/V2, lost ACK, reconnect, physical restart,
история, PLAYER wire/DOM/реальный aria snapshot. Первая попытка сохранена FAILED:
после изменённых stats тест не подтвердил заново состав и ждал отсутствующий NEW.
Root независимо принял scoped raw report/steps/wire/четыре PNG; это не полный
verify/E2E/clean5/CI окончательного SHA. [Контракт и пределы доказательств](monster-stat-roll-once-260.md).
#260 остаётся открытой; #261 ещё не начата, #188/#113 остаются открытыми.

### Снимок перед фиксацией R3 — 2026-11-15

Clean02 кандидата `e5154081` завершился FAILED: 7660 PASS / 9 FAIL, 318 файлов;
два превышения лимита подготовительных функций и семь — тела теста.
Общая причина не установлена. В отдельном измеряемом AUTO три вызова общего
механизма сравнения суммарно заняли 9,383 с, сериализация — 1,53 мс.
Только в двух тестовых файлах изменены 33 статических места проверки байтовых
снимков; проверки объектов/DTO и производственный код сохранены. AUTO получил
конечный лимит 300 с, MANUAL остался 120 с; общие функции подготовки/завершения,
настройки по умолчанию, рабочие процессы и повторы не менялись. Целевой набор
со штатными четырьмя рабочими процессами прошёл 10 сценариев в 6 файлах;
47 сценариев отфильтрованы и не выполнялись. От запуска до завершения — 214,166 с.
Наблюдались пять разных рабочих процессов, максимум четыре одновременно;
завершение прошло без ошибок. Это не доказательство выполнения всех 33 мест
и не полный прогон. Новый окончательный SHA R3, полные проверки и CI ещё
ожидаются; фактические результаты будут записаны в PR и внешних журналах.

### Исторический снимок после clean01, до R2

Первый кандидат `6710a491` сохранил FAILED clean01:7654 PASS/14 FAIL,
318 files;13 body timeouts, stale protocol oracle и отдельный cleanup EPERM.
Последующая коррекция ограничивает existing checked NPC poison predecessor
одним N+1 owner window, сохраняя fresh SQL/history/callback guards и finally
restoration. Один Buffer assertion теперь сравнивает полные serialized bytes
через native equals; protocol oracle и конечные именные body budgets уточнены,
общие настройки не менялись. Scoped12 protocol,1 новый N+1,5 прежних controls,
1 displayed-cost и42 budget cases прошли в отдельных областях. Весь исходный
replacement-case прошёл за48м33,683с при прежнем body5400с; root подтвердил
полные native-reopen/replay tails и пустые финальные process lists.
Новый исправленный SHA, независимый clean5/CI и поставка #260 ещё ожидаются;
исходный clean01 остаётся FAIL. Подробные границы — в статусе выше.

## Фактическая поставка #259 — PR292

Protected squash дал main `fe61e291635f30cf0f5437e9692d8f92f896104f`, tree
`bfee221e7a2ce1b319bbf9f34a2e9c365eaea5c5`; #259 закрыта COMPLETED.
Независимые clean5 и CI43540979409 прошли на проверенном дереве:
7607 tests/312 files,52 production E2E/21 files без retry; size43540979459 прошёл.
Ниже сохранён исторический снимок кандидата с его отдельными отказами и scoped
проверками; он не заменён будущими результатами #260.

## Исторический снимок runtime #259 до protected merge PR292

Существующие GM каталог/host/store/widgets расширены до полных обеих kind копий
ENM017, reason/diff и source-bound explicit replacement, затем атомарного N+1 и
отдельного immutable history view ENM020. `enemy-version-configuration`,
`enemy-version-source` и registered0023 сохраняют исходные records/receipts и
owning-prefix provenance. Current accounting/mandatory card facts разделены по
ADR0094; это не новая NPC lifetime модель.
[Scope, проверки и текущий blocker](enemy-template-versions-259.md).

Host protocol registration017, final NEW dispatch/reason и actual resume capability
подключены. Два целевых полных Chrome cases прошли с первой попытки на dirty source;
Root независимо проверил этот scoped отчёт и изображения; это не полный
E2E/clean5/CI окончательного SHA.
Общий42codefiles отдельно поставлен process #290 / PR291; текущая runtime база —
main `3a35f5229a6a581333454cc666e1db5a33cfc330`, tree `cfd598d6`.
После backup/retained stash/FF-only/apply все63 code/test bytes прежние;
CI/AGENTS исключены из runtime diff. Первый независимый runtime clean01 на
`de06e696` завершился FAILED:7592PASS/15FAIL,303PASS/9FAIL files.
Исправлены только test/fixture oracles и пять именных body budgets;
production, общие hooks/defaults/workers/retries сохранены. Целевой WIP run
прошёл ровно15 cases/9 files,252 filtered, включая полный NET BIND restart/replay;
node/web typecheck, scoped lint/format и diffcheck прошли. Новые независимые
full clean5/CI/E2E окончательного SHA ещё ожидаются.
Поставки259 нет. Source288 уже поставлен,
#188/#113 остаются открыты;260/261 не начаты.

## Исторический снимок source #288 до protected merge PR289

Atlas1.22/B17 и ADR0094 задают явную замену текущих choices для SENTIENT и
CUSTOM own-card при обязательном reason/diff/confirmation, сохраняя mandatory
RNG/card provenance и immutable старые версии. Текущая ENM020 получает только
nullable read-only summary, без stored upgrade или runtime259 policy.
B0–B16→B17 разрешены точными seals; настоящие старые256/257/258 fixtures
проверяют physical reopen/receipt replay. [Текущее scoped состояние](enemy-version-configuration-source-288.md);
финальные clean5/CI ожидаются, #259 остаётся заблокированным до source delivery.

## Исторический снимок runtime #258 до protected merge PR287

Поставленный #257/PR286 — main `44c5dd8`, tree `ab05f2fc`; #257 закрыта.
Новый CUSTOM_MONSTER использует существующие CMP-007 → GM-001 → ENM-001 и
technical workflow/storage/receipt. ENM-011–016/020 имеют реальные controls для
manual body, 11 CORE-205 definitions, TORSO-only physics, fixed melee attack,
NONE/одного ordinary symbiont и полного host-derived листа. ROLL_ONCE отключён.

Новые `custom-monster` shared/domain/host/widget модули сохраняют закрытую kind,
а migration0022 расширяет прежние таблицы с точным копированием старых records.
Graph/native/passive contributions переиспользованы без NPC race/baseHP=100,
inventory/host skills или lifetime journal. Advisor имеет отдельную карточку,
обязательные acquisition receipts и irreversible permanent losses на принятом
body/graph boundary. Every-prefix source/identity proof охватывает также
cancelled NAV-only monster history; 44 system и canonical catalog неизменны.

Целевые 96 node tests и UI/production NONE proof прошли в указанном в
[status](custom-monster-258.md) scope. Genuine #256/#257 physical compatibility,
authority loss, stale/foreign/changed source, atomic rollback и private PLAYER
проверены отдельно; новые bytes ещё требуют финального clean five-stage и CI.
#258/#188/#113 остаются открытыми; следующие children не начаты.

## Исторический снимок runtime #257 до protected merge PR286

Авторский кандидат использует поставленный #284 (main `54f1bfd`, Atlas 1.21/B16)
и прежнюю GM оболочку ENM-005–010/020. ENM-008 даёт взаимоисключающий ordinary
состав или разрешённый UNITED monster profile с реальными видами, уровнями,
nodes и привязками. Host проверяет capacity, distinct species, mandatory L1,
AND/OR/XOR, target level после взаимодействий и явное AQA-005 подтверждение.
Обязательные FREE/Advisor acquisition rolls имеют собственные неизменяемые
причины/receipts; это не PC XP или RNG исходных семи характеристик.

`sentient-composition` переиспользует source arithmetic/topology и публикует
постоянные характеристики, HP, surviving specimens с currentOE=maxOE, passives,
skills и пустые специальные истории. `sentient-skill-plan` хранит actual
START/SYM-166 mixed payments, overflow и permanent losses. Успешный ENM-009
разрешает знания по настоящему body/Nate; временная armor M не забывает навык.
Технический ADR 0093 связывает modern generation и каждый prepared prefix с
owning cause; legacy ABSENT остаётся старым до явного upgrade.

ENM-007 принимает полный initial input. Rebuild требует отдельного расчёта и
подтверждения показанных последствий: прежние знания/платежи, composition,
inventory и current own Advisor choices становятся неактивны. Исходный signed
FREE loss, Advisor card/I/W/suppression/initial fills и receipts сохраняются;
GROSS считается по новому initial basis один раз, без stacking. Back, одинаковое
сохранение, preview/discard и exact replay сами план не меняют.

Целевые owning/domain/client и три production browser paths проверяют source,
authority, history, rollback, lost reply и restart; [границы доказательств](sentient-composition-257.md).
Старый populated #256 fixture читается/повторяется физически без изменения
исходных строк и V1. Артефакты, generated, source guards и Runtime Pack44 не
меняются. Финальный clean five-stage cycle, CI и поставка учитываются отдельно;
#257/#188/#113 пока не объявлены завершёнными. N+1, instantiation, placement,
combat и следующие дочерние задачи не реализуются здесь.

## Источниковая граница initial skill plan #284

Владелец утвердил вариант A: полный initial input и отдельный явный rebuild
до V1, включая same-build и changed ENM-006→007. ADR 0092 / Atlas 1.21/B16
готовят source prerequisite #257; это ещё не runtime новой composition.
В пределах одного плана known skills/actual START/SYM-166 charges и losses
сохраняются. Rebuild делает прежнюю derivation неактивной и инвалидирует
cached composition/inventory/current own choices, сохраняя mandatory FREE
signed loss, Advisor card/RNG/history и исходные receipts. SYM-079 применяется
к новому initial basis один раз без stacking. Actual ENM-009 body/Nate отделён
от provisional состава и temporary armor M; безопасный Back после R6 доступен.

Изменяются локальные Atlas формы/QA/PATCH/journey witnesses и точные guards.
Frozen B15 manifest, Runtime Pack44, 23 non-Atlas строки, replay catalogs и
runtime tuple сохраняются. B16 использует только exact forward пары и sealed
real Git patch в обоих направлениях; настоящий старый #256 disk fixture
проверяет исходные строки до owning open и original replay без новых полей.
Авторские targeted результаты относятся к dirty bytes; independent review,
окончательный clean five-stage и CI/merge учитываются отдельно. #257/#188/#113
не выполнены этой source-поставкой. После merge/acceptance #284 следующая
порученная работа — завершение runtime #257 в сохранённом отдельном checkout.

## V1 мыслящего врага runtime #256

ENM-001::CTA003 использует прежнюю owning GM оболочку и QUEUE. ENM-005–010
подтверждают отдельную техническую попытку; ENM-010::CTA004 атомарно создаёт
SENTIENT template/version/history/current pointer и открывает ENM-020.
Identity не содержит sex, использует ORDINARY_SENTIENT и массу 30–500/0,1;
база — семь целых 1–35, без суммы/RNG/clamp. Источниковые общие валидаторы
связывают расу/класс/навыки/требования и точные слоты. Preview показывает
полный лист, фактическое имущество, source profiles, свойства одежды/качество
и penalties/поправки экипировки. Предметы по умолчанию не выдаются.

ADR 0091 описывает immutable V1 и CORE-214 audit реального master/campaign,
полный before/after/provenance/art и отсутствие RNG. Back сбрасывает зависимые
стадии при смене базы/build, сохраняя старые события. Source observer проверяет
все исторические попытки/версии/выборы после выхода из ENM; prepared callbacks
остаются read-only в SQL/source fence. Миграция 0021 сохраняет старые bytes и
birth-v1/v2/pin, не добавляет новый GM context или actor.
Старые character/checkpoint/campaign/device, post-save и network-tab allocators
видят занятые enemy IDs, включая отменённые попытки. Целые affected suites и
точные collision/fresh-ID controls проверяют отказ без записи; смена настоящего
active GM context отказывает новым PATCH/COMMIT и известному replay до receipt.

Пользовательские V1 текущей кампании отделены от 44 SYSTEM_DEFAULT_SENTIENT и
16/17 canonical, видны только на SENTIENT_ENEMIES и читаются через CTA007/020.
ENM-003 по-прежнему относится только к 44 Runtime Pack записям. Placeholder
закреплён в V1; системные payloads/арт и artifacts/CHECKSUMS не меняются.
PLAYER authority/privacy и закрытый decoder защищают новые PATCH/COMMIT/NAV.
Непустая композиция требует следующего среза #257; N+1, upload, instantiation,
группа/карта/бой/PC XP не включены. Авторские targeted evidence относятся к
dirty source; clean exact-SHA, CI и merge пока не объявляются пройденными.

После CI c265 два отдельных LIFECYCLE waits имеют конечный budget 30 с только
для этого случая. Сравнительная диагностика не показала устойчивого замедления;
runtime не изменён. [Отказ, измерения и ограничения](ci-lifecycle-256.md).

## Каталог врагов runtime #255

Прежний GM ingress и cursor подключают ENM-001/003, без новой оболочки GM.
Host loader сверяет 44 sentient payloads/арты с Runtime Pack и отдельные
канонические 16 видов/17 статблоков с их явными mappings. Две настоящие вкладки
сохраняют source selection. ENM-003 открывается только для выбранного
SYSTEM_DEFAULT_SENTIENT; MONSTERS показывает канонические строки и их факты,
не подменяя их арт/identity системными. Пользовательские шаблоны пока пусты.

CORE-191 pin записывается при CREATE в закрытую birth-v2/result и проверяется
CMP-005 receipt decoder. Legacy-v1 восстанавливается через точный исходный
baseline без перезаписи старых birth/FINAL/snapshots/receipts. Миграция 0020
добавляет только формы и ENEMY_SELECTION в прежние CHECK/QUEUE. Общий GM
source observer проверяет весь prefix, включая скрытые поздним выбором
чужие identities; exact NAV replay использует исторические предпосылки.
Owner/baseline/pin проверяются всегда, а catalog file freshness — при текущем
ENM/выборе или любом историческом ENEMY_SELECTION, даже null. Первый вход
проверяет tentative NAV с rollback; обычный NPC prefix без enemy facts не
перечитывает 17 МБ pack на каждом guard. Измеренный исходный V1-профиль дал
201 повторение/3,49 ГБ/9,275 с read/hash; immutable observation сохранено.

Wire v3 и закрытый decoder связывают ACK с correlated source projection;
ACK сам по себе не подтверждает UI. Русская карточка показывает навыки,
экипировку, характеристики, уровни и ОЭ без clone/provenance/runtime полей.
Source/host/codec tests и scoped production browser проверяют restart, art,
потерю ACK и PLAYER payload/DOM/a11y privacy. Авторские targeted результаты
принадлежат dirty evidence-255; окончательные SHA, clean gate и CI фиксируются
отдельно по ADR 0088. Это не полное завершение #188/#113 или очереди #256+.
Placement/создание/версии/генератор/RNG/группы/карта/бой отсутствуют.

## Source #244 — SYSTEM_LIBRARY

Atlas 1.20/B15 и ADR 0089 задают read-only ENM-003 из настоящей PAUSED кампании
до Start без placement. Убраны ровно три requiredFields; ABSENT явно закреплён
в acceptance/QA/Markdown. Реальные selected template/catalog/art, campaign и
GM/revision проверки, существующие CTA/переходы сохранены. Guards и точные
B0–B14→B15 пары не разрешают менять non-Atlas, Runtime Pack или payloads.
Source acceptance #244 завершена на main; runtime #255 описан выше.
Full #188/#113 остаётся незавершённым.

## NPC runtime #187

Поверх A/B/C подключены owning application/readers, dispatcher/server/WS,
wire v3 и controls всех 11 NPC-форм. GM получает библиотеку, полный лист,
историю, V1/N+1 и приватный арт. PAUSED ingress не выполняет Start.
Клиент передаёт намерение; host проверяет полномочия, очередь, ревизии,
календарь и identities. Pending/read-only/несохранённый ввод блокируют
изменения, сохраняя исторический readback.

Состав/навыки, inventory/custom profiles, эффекты, life/Weaver и покрытия
сохраняют происхождение. Legacy-отсутствие не становится подтверждением.
ITEM_RESTORE сохраняет identities/profile/createdAt; updatedAt относится
к новому COMMIT. Старые snapshots и receipts неизменны. Завершённые prefix
проверяют полную связь предшественников, свежий SQL и исходные
calendar/source/callable/result witnesses. Отдельно повторно используется
только неизменяемая каноническая структура attempt внутри синхронного вызова;
hash, SQL/scope, request и domain-проверки остаются обязательными. Кодирование
коротких строк переиспользуется в пределах вызова; это не кеш SQL-строк
или изменяемых объектов.

Owning/UI проверки охватывают механики и mass boundaries; production E2E —
V1/N+1, lost reply, reconnect, restart, историю и отдельный PLAYER
payload/DOM/a11y, включая private art/navigation refusal. Независимое ревью
фиксирует прочитанные участки и поздние дельты. Итоговый committed SHA,
полный clean5/CI и результаты производительности фиксируются в PR;
squash и проверка main tree завершают приёмку.

## Подготовка и GM-проекции NPC #187 — поддерживающая часть C

Host-адаптеры подготавливают состав, предметы/custom profiles, восстановление,
раны, жизнь, Weaver и poison по переданным owning данным и источникам.
Отдельный art adapter проверяет bytes/hash и явные source mappings.
`npc-presentation.ts` и codec задают закрытую GM-проекцию; неизвестные поля,
чужие bindings и отсутствующие обязательные сведения отвергаются.
Shared DTO редактора не импортирует domain или generated character types.
Отдельный контракт типов связывает его закрытые поля с исходными типами;
бренд проверки ключа навыка остаётся на хосте, по сети передаётся строка.

Проекции читают подтверждённые interactions, reached/included и signed legacy
Трогра, исходный множитель жизни отдельно от текущей дееспособности,
происхождение и точные сроки life/Weaver, источник и версию custom profile.
Подготовленный профиль отличим от сохранённого; историческое отсутствие
не превращается в выдуманный вид, COMMIT или нулевой ledger.

Это 15 production- и 8 тестовых файлов. Owning application/readers относятся
к D, dispatcher/server и web controls — к E. Проверка supported workflows
в лобби сохраняется; готовность полного NPC wizard и privacy через реальный
браузер этой частью не заявляется. #187 остаётся открытой. Статическое ревью
не заменяет ожидающие выполнения author verify, clean5 и CI итогового C.

## Хранение NPC и контракты команд #187 — поддерживающая часть B

Миграции 0015–0019 и `src/persistence/npc-*` задают durable попытки,
резервации, immutable версии/квитанции, дочерние связи и checkpoint библиотеки.
Запись и recovery сверяют историю с фактическим GM queue prefix и календарём;
сохранение версии требует синхронных owning readers механики. SQL FK,
клиентская ссылка или hash не заменяют эту проверку. Подготовленный факт
отделён от опубликованной версии; exact replay возвращает прежнюю квитанцию.
Чистые расчёты canonical JSON повторно используются только в синхронной
области с ограниченным объёмом удерживаемых строк; этот кэш не хранит parsed объекты.
Текущие строки SQLite, hash, scope и доменные условия проверяются заново.

`src/shared/npc-command.ts` задаёт закрытую грамматику workflow и технических
намерений, без клиентских результатов и назначения новых identities.
Общий dispatcher, NPC host application, проекции и web controls в B не
подключаются. Полный сценарий #187 и runtime-требования зависимых source
issues остаются открытыми.
Авторские проверки B, независимый clean gate и CI требуют её итогового SHA;
проверки части A не являются проверками этого слоя.

## Чистая модель NPC #187 — поддерживающая часть A

Добавлена источниковая основа ordinary composition/skill history,
equipment/item publication, formal initial effects/life и poison mode/coating.
Подготовительные tokens и внешние history contexts отделяют ещё не
опубликованное состояние от immutable опубликованных версий. Неподтверждённые
источники, чужие identities и изменённые snapshots отвергаются; старые поля
ABSENT сохраняются.

Это не готовый NPC workflow: owning journal/SQLite, GM projection и реальные
controls поставляются следующими частями. Существующая граница supported
workflows остаётся закрытой для новой функциональности. #187 не закрывается
этой зависимостью. Проверки окончательного SHA фиксируются в PR и внешних
журналах; изменение этой записи после каждого прогона не требуется.

## Source #240 — 2026-11-07

Atlas 1.19/B14 и [ADR 0087](../adr/0087-initial-taipan-poison-and-coatings.md) определяют
явный initial activePoisonType нового Тайпана, сохранение retained mode/pending
timer и приготовленную дозу на отдельной source-bound поверхности. Новая доза
совпадает с действующим mode; future value использует current L доступного
источника либо последнее доказанное значение после его утраты. Original
snapshot неизменен. Target dice/Z/anatomy отсутствуют, coating expiry
не придумывается. Controls входят в NPC-015/016, readback — в лист/историю.
Это поставка источников, не завершение runtime #187/#240 или future delivery.

## Source #237/#239 — 2026-11-06

Atlas 1.18/B13 и [ADR 0085](../adr/0085-initial-npc-life-state.md) определяют
явное ALIVE/SEVERELY_WOUNDED/DEAD без defaults. Новый severe assignment
использует один реальный host D6, явный точный остаток и действительный
duplicate/time proof. Retained N+1 сохраняет original timer/source;
обычная правка не воскрешает DEAD и не реанимирует retained severe.
NPC-016/017, лист и история получают controls/readback контракт.
[ADR 0086](../adr/0086-formal-npc-weaver-states.md) дополняет ту же
поставку тремя formal состояниями Ткача. Actual source, причина и точный
остаток 5/7/10 обязательны; original R20 отсутствует. RECOVERY требует
совместимого неизменного death deadline; retained origins не меняются.
Это поставка источников, не завершение runtime #187/#237/#239; другие реестры,
старые версии/FINAL/receipts и прежняя совместимость неизменны.

## Source #236 — 2026-11-06

Atlas 1.17/B12 и [ADR 0084](../adr/0084-campaign-custom-item-source.md)
закрывают идентичность нового произвольного custom item: campaign profile
с host UUID/version, явные bonus controls и реальный backpack binding.
Каталожная ветвь сохраняет FK и исходную механику; предметный слой не
подменяет базу или постоянный вклад. NPC-015/017, лист и история обязаны
показывать источник, версию, действующий бонус и причину. Старые snapshots,
receipts, FINAL и non-Atlas артефакты неизменны. B12 добавляет точную forward
совместимость; runtime #187/#236 эта source-поставка не завершает.

## Source #234 — 2026-11-06

Atlas 1.16/B11 и [ADR 0083](../adr/0083-fresh-trogr-death.md) уточняют
гибель нового Трогра внутри первого подтверждения состава: новый статовый
вклад и reached/included не возникают, прежнее наследие сохраняется.
Поглощения, дуэль и самостоятельный SYM-079 следуют своим источникам.
Контракт включает preview/подтверждение в существующем wizard и readback;
runtime #187/#234 пока не объявлен завершённым. B11 добавляет точные forward
пары от B0–B10 и identity, не меняя старые snapshots или другие реестры.

## Source #224/#226/#227/#232 — 2026-11-06

Atlas 1.15/B10 и [ADR 0082](../adr/0082-npc-source-consequences.md) закрывают
фазу первого алкогольного тика, signed наследие и reached strength Трогра,
совместные Hunger/Regeneration HP и отдельный lifetime пул SYM-166.
Controls, proofs, preview и версия N+1 заданы в существующем NPC wizard;
их runtime подключение этим source PR не объявляется завершённым.
Принятые решения отменяют прежний статус этих четырёх пробелов как вопросов,
но не снимают fail-closed ограничения ещё не изменённой реализации core.

B10 принимает только точные B0–B9→B10 и identity при сохранении прежних
forward-пар. B9 manifest и девять старых patches неизменны; десятый patch
произведён Git diff. Предметные XLSX, Runtime Pack, 23 non-Atlas пути,
mechanical replay inputs и старые committed sheets не переписываются.
Результаты финального импорта и exact-SHA gates фиксируются в PR.

## Ядро NPC #230 — 2026-11-06

`src/domain/rules/npc-authoring` содержит чистые контракты и вычисления
для #187; `src/host/npc-catalog.ts` загружает их поставленные источники.
Новые модули не импортируются существующими runtime entrypoints.
Команды, SQLite migration, GM authority, проекции и controls остаются
в #187; родительская #113 и задача врагов #188 не завершены.

Поддержанные компоненты и ограничения описаны в [npc-core.md](npc-core.md).
В частности, отдельный корректный компонент не объявляет завершённой
полную композицию NPC. Неподдержанные комбинации отклоняются явно,
а решения #224/#226/#227/#232 требуют отдельного runtime подключения по ADR0082.
Итоговые независимые review/clean5/CI привязываются к окончательному SHA в PR.

## Source #228, исходные травмы NPC — 2026-11-06

Atlas 1.14/B9 отделяет current initial state от нового применения травмы.
TORSO не уменьшает уже введённый итоговый HP; HEAD имеет явные независимые
penalty/stun, ACTIVE только при traumaValue>6 и точном 0<r<=5 минут.
Closed facts сохраняют original COMMIT/source/calendar evidence.
[ADR 0081](../adr/0081-initial-npc-trauma-source.md). GM-014 и CORE handlers
не получают новых полномочий; runtime #187 и родительская #113 не завершены.

B8 сохранён отдельным manifest, приняты только B0–B8→B9 и identity вместе
со старыми парами. 23 non-Atlas пути, 24 mechanical replay inputs, runtime
tuple, старые versions/FINAL/receipts остаются неизменными. Состав Atlas
прежний: 376/1721/66/91/115/2452, 1283 CTA. Авторский import подтвердил
115 array tables, 20357 rows и 10 metadata. Import:verify подтвердил одинаковые
пути и SHA-256 всех 324 generated files, включая media и SQLite seed.
Проверки окончательного SHA и независимое ревью фиксируются в PR.

## Source #221, аварийное восстановление — 2026-11-05

Atlas 1.13/B8 закрывает источник frozen recovery: полный checkpoint и receipts,
текущий пароль GM, successor ACK и доказанная единственная authority до commit.
NET-026/CMP-010 показывают только scoped evidence; недостаточное доказательство
сохраняет freeze. Обычные transfer и pinned-identity guards не ослаблены.
[ADR 0080](../adr/0080-frozen-master-recovery-source.md).

B7 сохраняется отдельным manifest; добавляются точные B0–B7 → B8 и identity.
23 non-Atlas пути, 24 mechanical replay inputs, runtime tuple и saved bytes
не меняются. Источник: 1721 transitions, 115 workflows, 2452 QA и 1283 CTA;
Авторский import подтвердил 20357 seed rows, 115 array tables и 10 metadata.
Runtime #215 не реализован.
Приёмка B8 и закрытие #221 требуют отдельных clean gate, exact-SHA CI и squash.

## Source #221, штатная передача — 2026-11-05

Atlas 1.12/B7 фиксирует selector преемника, его отдельный ACK и новый пароль,
отмену до commit, единственную authority и явный переход доверия к собственной
installation identity преемника. Реальные controls и terminal return contexts
закреплены источником; runtime handlers и экраны остаются задачей #215.
[ADR 0079](../adr/0079-normal-master-transfer-source.md).

B6 сохранён отдельным manifest; добавлены только точные forward-пары к B7.
24 mechanical replay inputs, runtime tuple, 23 non-Atlas paths и старые
данные неизменны. Аварийное recovery поставляется отдельно; #221 открыта
до завершения третьей части. Проверки окончательного SHA фиксируются в PR.

## Source #221 — 2026-11-05

Atlas 1.11 поставляет первую часть принятых решений #221: календарный NPC
фиксирует начальную минуту первым успешным save; GM-002 имеет пустой вариант
импорта, HANDOFF-ACK сохраняет отдельную ветвь imported owner claim.
[ADR 0078](../adr/0078-queue-source-closure.md). Передача мастера и аварийное
recovery следуют отдельными поставками в обычном лимите artifacts 2000 строк.

Это поставка источников и exact B6 compatibility, без новых runtime handlers
или публичных capabilities. Controls этой части реализуются в #187/#212; старые
данные не переписываются. Independent review и окончательные gates — в PR.

## Стоимость проверок #204 — 2026-11-05

GM structural reads используют один закрытый синхронный контекст; новое
чтение после записи или await заново проверяет все журналы. Локальный fold
сохраняет уже вычисленный SHA только до следующего шага того же прохода.
Сетевые тесты разделены на пять файлов с прежними 89 сценариями, настоящими
FINAL/SQLite и независимым cleanup. В штатном логе доступны фазовые метрики;
[измерения и ограничения](test-cycle-stability.md). Итоги exact-SHA gates — в PR.

## Source #186 — 2026-11-04

Atlas 1.10 поставляет принятые A/B/C/D: NPC sex/mass/art, technical attempts,
двухфазную N+1 и отдельное monster roll right каждой версии. Шесть новых
CTA дают bound child/receipt/return paths без нового host RNG. Текущие
NET/CHR и единая GM-панель сохранены. [ADR 0077](../adr/0077-gm-entity-source-closure.md).

Новый gm-entity-portraits importer создаёт каталог восьми mappings и копирует
только две новые PNG. Все двадцать прежних non-Atlas paths неизменны; B5
содержит 25 артефактов. Exact compatibility сохраняет B0–B4 и старые данные.
Это source-поставка: экранные реализации NPC и врагов ещё относятся к #187/#188;
#113 остаётся открытой. Итоги финального SHA и всех merge gates фиксируются в PR.

## Runtime #174 — объединён, 2026-11-04

В существующий GM context встроены CMP-008/014/015/016 и NET-023. Атомарный
lifecycle journal сохраняет status/settings, checkpoint и receipt; exact
replay отделён от текущего состояния. Capacity меняется до Start без вытеснения
PC; пароль проверяется приватно и очищается из DOM перед отправкой.

Технические NET-008/009/010 используют прежние admission/controller bindings,
последний опубликованный own snapshot и отдельный durable reconnect intent.
Новый endpoint проверяется против прежней host identity. Поздний ответ и старый
retry receipt не снимают более поздний disconnect. NET-010 требует успешно
опубликованный paired RECONNECT, охватывающий settlement.

Сеть следующего запуска и действующий listener показаны раздельно. Clock
остаётся STOPPED; готовые sheets, группы, FINAL и исторические snapshots
не переписываются. Новые игровые shared mutations не добавлены.
[ADR 0076](../adr/0076-campaign-lifecycle-runtime.md).

Runtime #174 объединён squash PR #217: main 9a06d44a3cdd77ee243e54a88106cafabc97b597,
дерево 7bea62a5bc17a8bdcdf247ee094b2e060d8b3d7b совпало с проверенным 719533d.
Независимые review/clean-copy пять этапов и exact-SHA CI 41738795009 прошли;
4854 Vitest и 44 E2E без retries. #174/#208 фактически закрыты. Предыдущие
отказы сохранены в #204, которая этим успешным прогоном не объявляется исправленной.

## Source #208 — 2026-11-02

Atlas 1.9 закрывает принятый пробел CMP-008: команда безопасных настроек,
сеть следующего запуска listener и pinned reconnect NET-009. Точная
совместимость B0/B1/B2/B3→B4, JSON/Markdown mirrors и mutation guards
сохраняют отказ при неутверждённом дрейфе. [ADR 0075](../adr/0075-campaign-settings-source.md).
Прикладные controls и lifecycle #174 ещё в работе; source-поставка сама
по себе не выполняет их приёмку. Runtime #173 объединён через PR #209.

Честная карта: где готовый код, который трогать не надо, а где дыра.
Обновляется в каждом PR, меняющем состояние модуля.

## Runtime #173 — 2026-11-02

NET-006 предоставляет Ready/Unready для точного ACTIVE-набора устройства;
blocked PROPOSED явно остаются вне сцены. NET-016 требует три введённых GM
значения времени и Ready всех включённых устройств. Start атомарно сохраняет
один PEACE context, receipt и checkpoint; повтор и restart сохраняют их ID
и timestamp. Начальные часы STOPPED, DAY/NIGHT следуют источнику.

CMP-007/GM-001/GRP-001 продолжают существующие GM authority, cursor и queue.
Панель работает при нуле PC; показывает реальные группы/локации и существующий
арт без picker. Owner-only PLY-001 выводит committed admission sheet,
initialRuntime, действующий controller и явное отсутствие маркера/боя.
Исторические FINAL, receipts и snapshots не переписываются.

Миграция 0013 и новые события прежнего local admission journal описаны в
[ADR 0074](../adr/0074-campaign-lobby-runtime.md). Authenticated peer transport
и executor общие; lost Ready ACK и lost observation восстанавливаются
раздельно, до свежего observation controls сохраняют ожидание. Возможности
NPC / mutations групп и карты относятся к #187 и последующим срезам.
Pause/resume, безопасные настройки и disconnect относятся к следующей #174.
Окончательные SHA, независимое ревью, clean-copy прогон и CI фиксируются в PR.

## Source #206 — 2026-11-02

Atlas 1.8 поставляет принятые Ready/Unready, явный ввод начального времени,
Start один раз, owner-only PEACE_SNAPSHOT и общие CMP-007/GM-001/GRP-001
варианты. Controls обязательны, готовность считается по полному ACTIVE-набору
устройства; blocked PROPOSED остаются в лобби. Реальные groups/location labels
переиспользуются, отсутствующие combat/marker поля не фабрикуются.

[ADR 0073](../adr/0073-campaign-lobby-start-source.md) закрепляет source closure
и точные B0/B1/B2→B3 пары. Новые object/Markdown seals и mutation tests
сохраняют старые guards. На момент source-поставки runtime #173 ещё не был
реализован; #174 следует после его полного merge. Результаты финальных SHA/review/clean-copy gates/CI
фиксируются в PR поставки и не выводятся из наличия этих контрактов.

## Runtime #172 — 2026-11-01

На базе поставленного Atlas 1.7 реализованы отдельная рабочая копия до
финального ID, source-backed механический пересчёт, review имущества/денег,
admission-only оружейные решения и назначения группы/локации. GM публикует
полный набор; игрок принимает или отклоняет его целиком. Capacity/controller
перепроверяются на авторитетном хосте. Принятый персонаж с blockers занимает
место; исходный FINAL не меняется. Ready/Start и общий runtime инвентаря
остаются за последующими задачами.

Forward migration 0012 хранит review, предложения, копии, квитанции и локальный
журнал доставки. Recovery отличает подтверждённое решение, доказанное
неприменение и неопределённый исход. Закрытые проекции и реальные вкладки
сохраняют разделение GM/owner и отдельные controller lanes.

Результаты окончательных авторского и независимого полных прогонов,
ревью и CI фиксируются в PR финального допуска. Наличие реализации
не заменяет эти обязательные gates.

## Source #199 — 2026-11-01

После merge #185 в main `10eb5b1` поставлен согласованный Atlas 1.7:
376 форм, 1694 перехода, 109 workflow, 2446 QA и 1258 CTA. Закрыты контракты
рабочей review copy до final ID, полного diff, правок навыков/оружия,
назначения группы/локации и admitted lobby. Принятый персонаж с blockers
занимает место; PROPOSED не резервирует вместимость.

Импорт и кросс-реестровая валидация проходят; seed содержит 20 310 строк.
Добавлены строгие JSON/Markdown guards и точные B0/B1→B2 baseline pairs.
Результаты полных авторских/независимых проверок и CI окончательного SHA
фиксируются в PR поставки #199; промежуточный импорт не заменяет эти gates.
Runtime #172, Ready/Start #173 и общий инвентарь этой поставкой не реализованы.
Далее — полный runtime #172 после merge source prerequisite #199.

## Исторический снимок Application #171 — перед merge #185

На базе main `7568488a13` (#190, Atlas 1.6 / #177, source contracts #195 и
исключение #197 только для PR #185) реализованы player NET entry/connect/batch,
GM CMP-006↔NET-017, предварительные accept/reject, owner-only delivery,
CANCEL race, legacy lane recovery и forward0011. Common technical view head
отделён от неизменяемого campaign birth; copies, admitted seats и Start
остаются за последующими задачами. Shared encoder redaction сохранён.

Точные browser reproducers проходят, включая reject→safe return→новый SUBMIT
и CANCEL выбранной GM строки. Owner publication имеет отдельный token
последнего успешного публичного send для каждого scope/context; failed send
и второе собственное соединение не теряют уже сохранённое решение. Полный
verify, все 38 production E2E,
независимые final-SHA проверки и CI остаются обязательными merge gates.
Их текущий результат фиксируется в handoff и PR; прежние успешные запуски
не считаются проверкой изменённого снимка. После merge #185 работа останавливается.

## Source-снимок #177 — 2026-10-30

База `24c726c`: #190 смёржена через PR #193 после независимого полного
verify 150/3211, 34/34 production E2E без retry и зелёного CI на том же SHA.
Первый CI timeout старого AUTO Advisor не объявлен исправленным: локальная
парная диагностика прошла, один повтор CI без изменений дал 3211/3211 и 34/34.

Поставлен Atlas 1.6: 376 forms, 1688 transitions, 108 workflows, 2445 QA,
1252 CTA. NET-017 описывает отдельный preliminary request review; изменённые
NET-003/005 и CMP-006 согласованы с ним. NET-018–022/027 и конечный admission
сохранены. Новые JSON/Markdown guards защищают контракт и зеркала, прежние
семантические проверки сохранены. [ADR 0069](../adr/0069-device-request-review-atlas-amendment.md).

Это source/guard-поставка: GM queue/decisions не опубликованы в приложении,
draft PR #185 остаётся неполным до завершения #171. Проверки текущей поставки
фиксируются в PR и [handoff](handoff.md); перед merge обязательны независимый
полный verify/E2E окончательного committed SHA и зелёный CI.

## Исторический срез #190

База `fe5823d`: PR #189 (#184) и тестовый PR #192 (#191) смёржены. Политика
и native binary comparisons подтянуты в #185. Независимые проверки базы: 148 файлов /
3199 тестов, 34 production E2E без retry; CI зелёный. Ниже сохранён прежний
снимок инфраструктуры #182; прикладной #171 пока находится в отдельном draft.

В #190 loader/resolver отличает current baseline от запечатанного исторического
context B0/B1. Archive/candidate и read/replay сохранённой кампании сохраняют
исходные ID/bytes/receipts; проверяются manifests, 24 catalog inputs, tuple и
authority context. Точные filesystem freshness guards сохраняются. SQL/schema,
артефакты и опубликованные формы не меняются. [ADR 0068](../adr/0068-verified-artifact-baseline-lineage.md).

Поставка Atlas 1.6 #177 ещё не применена: её реальные bytes используются только
в проверяемом patch fixture. Application-only integration peer/SQL/discovery
остаётся в #171. Полные verify/E2E и независимый final-SHA review обязательны
до merge текущего среза; результаты фиксируются в PR и [handoff](handoff.md).

## Предыдущий снимок #182

- Снимок: `2026-10-30`, инфраструктурная предпосылка #182 для #171 поверх PR #180 (#179).
- Подтверждённая база `03bf13b`: 134 файла / 2499 Vitest-тестов и 34 Chrome E2E
  без retry; независимый final-SHA прогон и CI прошли перед merge.
- Текущий срез добавляет LAN parser/discovery, private installation keys,
  authenticated peer channel, FINAL evidence, current campaign reader и local tabs.
  NET UI, application request runtime и решения GM ещё не опубликованы.
  Полные проверки текущей подготовки фиксируются в [handoff](handoff.md).
- Артефакты и конвейер не менялись. Воспроизводимость проверяется отдельным
  CI-гейтом на чистом checkout.
- Vitest выполняет не более четырёх suites одновременно; причина и измерения
  native Atlas clone allocation — [issue #160](vitest-atlas-memory.md).

## Легенда

| Метка        | Значение                                          |
| ------------ | ------------------------------------------------- |
| **готов**    | работает, покрыт тестами, менять только по задаче |
| **частично** | работает не полностью, границы описаны ниже       |
| **заглушка** | файл или каталог есть, содержимого нет            |
| **не начат** | пусто                                             |

---

## tools/ — инструменты

| Модуль                        | Состояние    | Тесты    | Примечание                                                                                |
| ----------------------------- | ------------ | -------- | ----------------------------------------------------------------------------------------- |
| `tools/checksums`             | **готов**    | косвенно | SHA-256 манифест, гейт перед импортом. Проверен на срабатывание                           |
| `tools/import/lib`            | **готов**    | 18       | чтение xlsx и zip, fail-closed JSON, детерминированная запись, медиа по якорям OOXML      |
| `tools/import/atlas`          | **готов**    | 467      | Atlas v1.6; единственный полный `forms-by-id`; 1 252 actionKey/label, 3 renderer-индекса  |
| `tools/import/rules`          | **готов**    | 11       | 739 карточек, 699 активных, 40 tombstone                                                  |
| `tools/import/character`      | **готов**    | 12       | 1144 payload-сущности, 9 секций XP-контракта                                              |
| `tools/import/items`          | **готов**    | 11       | 64 типа предметов, 64 иконки в `generated/media`                                          |
| `tools/import/effects`        | **готов**    | 15       | 67 типов эффектов, 66 моделируемых                                                        |
| `tools/import/bestiary`       | **готов**    | 12       | 16 видов, 17 статблоков, 16 артов                                                         |
| `tools/import/sentient`       | **готов**    | 16       | 44 замороженных шаблона, 44 арта, Runtime Pack                                            |
| `tools/import/portraits`      | **готов**    | 9        | exact пакет из 6 портретов локального персонажа по ADR 0036                               |
| `tools/import/symbiont-media` | **готов**    | 16       | 23 SpeciesKey, 23 арта и 23 изображения деревьев; exact anchors и PNG bytes               |
| `tools/import/qna`            | **готов**    | 11       | 444 вопроса, 411 адресуемых кодов, алиас `Q-MON-089` по ADR 0017                          |
| `tools/import/seed`           | **готов**    | 5        | 114 таблиц, 20 302 строки, 9 паспортов; детерминизм на SQLite 3.53.4                      |
| `tools/validate`              | **готов**    | 376      | forms/QA и JSON/md guard-зеркала, raw guard, renderer-каталоги и кросс-реестровые ссылки. |
| `tools/traceability`          | **готов**    | 17       | детерминированная матрица ID, покрытия и расхождений из renderer-каталога форм            |
| `tools/reproducibility`       | **готов**    | 11       | два импорта, полный состав файлов и SHA-256, включая игнорируемые media и seed            |
| `tools/package`               | **не начат** | —        | portable-сборка под Windows x64. Веха M9                                                  |

Трассируемость, воспроизводимость и непустые тестовые прогоны проверяются в CI;
диагностика E2E сохраняется и после успешного retry. Порядок проверки и чтения
отчётов — [проверки CI](../process/ci-checks.md).

## src/ — приложение

Shared wire v1, exact v2 navigation/reconnect и exact v3 identity-draft готовы;
минимальный roll contract и каркас handler-реестров также готовы. Persistence
реализует первый V1-срез, web собирается в self-contained статику, а штатный
`npm start` замыкает подтверждённый presentation-путь
`APP-001 → APP-002 → CHR-001 → APP-004 → APP-002`. Первый срез identity-draft
подтверждает на host full replacement с nullable `MALE|FEMALE` sex и
восстанавливает outstanding update после reconnect того же mounted instance.
Подтверждённый Continue атомарно сохраняет exact десятиполевый первый checkpoint:
host отправляет terminal result/replay wire v1 перед exact `CHR-010` snapshot
wire v2, а reconnect и restart восстанавливают то же durable назначение. Локальная
библиотека читается при каждой проекции и получает отдельную runtime-ревизию,
поэтому сохранённый черновик виден в `APP-004` без перезапуска host. Web после
checkpoint замораживает идентичность, а `CHR-010::CTA::004..006` меняют только
client-local выбор расы без wire-трафика. `CHR-010`, `CHR-016` и `CHR-002`
получают host-signed каталоги последствий и до подтверждения сравнивают
source-backed race/mode/method facts; условные race modifiers остаются двумя
целыми ветвями `MANUAL|RANDOM`, `GrantedSkillRefs` показывается именованным
бесплатным навыком либо положительным отсутствием, а player payload не раскрывает
внутренний провенанс каталогов. `CHR-001` выбирает exact catalog
placeholder либо локальный PNG/JPEG по сигнатуре, допускает замену и снятие и
показывает host-отказ как ошибку поля. `SET-DECIDE` затем сохраняет три
append-only решения и проводит normal path через `CHR-016`, `CHR-036` до
initial `CHR-002`; `PURE` host-authoritatively минует `CHR-016`. Селекторы
метода на `CHR-002` local-only до подтверждения: оно атомарно создаёт первый
addressed set request и открывает `CHR-003`. Первый показ семи D20 и очередь
подтверждений натуральных `1/20` durable и необратимы. `CHR-005`–`CHR-008`
принимают набор либо открывают `CHR-028` поверх исходного screen: `CANCEL`
закрывает dialog presentation-only, а `CONFIRM` сохраняет abandonment и
следующую попытку либо point-buy. Ordered attempts сохраняют provenance;
пятая попытка `ALL_OR_NOTHING` допускает только принятие. `CHR-009` назначает
набор по индексам либо проверяет point-buy 90/85, сохраняя provenance каждого
критического штрафа. `UNITED` и `FREE` переходят прямо на read-only `CHR-012`,
а `PURE` сначала выбирает класс на `CHR-011`; host выводит обязательный навык и
пересчитывает base + race + class существующим domain-каталогом. Следующий
checkpoint фиксирует eligibility baseline и открывает очищенный каталог
`CHR-013`; его карточки и eligible options `CHR-015` дословно несут поставленную
область действия и явное наличие либо отсутствие штрафа без навыка. Addressable
`CHR-014` восстанавливает host-signed `skillId` после reconnect/restart, объясняет
failed requirements без internal IDs и добавляет навык только после явного
signed level. После partial add карточку следующего навыка можно открыть через
safe-return из `CHR-015/PARTIAL`, включая read-only ineligible навык; `NONE` и
`EXACT` этого safe-return не получают. Повторный `CHR-013::CTA::002` возвращает
в существующий `CHR-015/PARTIAL` без protocol-error и новых receipts; начальный
`NONE` требует пустой набор, а `EXACT` и пустой `PARTIAL` отклоняются.
`CHR-015` различает `NONE|PARTIAL|EXACT`: card add сохраняет полный canonical
набор и возвращает mutable partial presentation, а финальный durable checkpoint
по-прежнему требует exact-fill и остаётся actionless. Последовательные
добавления сохраняют обе card-add записи и восстанавливаются после
replay/restart. Классовый навык
учитывается один раз, бесплатный навык `UNITED` не занимает слот. Random slice
#135 продолжает путь: `CHR-017` публикует sanitized catalog и открывает `CHR-020`
с append-only physical records, duplicates, critical/monster outcomes и
binding-only commit. Random Advisor получает durable I/W и exact-fill через
`CHR-041`; read-only `CHR-019` показывает composition, interactions и
modifier-only breakdown без generic effective-stat engine.
Replay/refresh/reconnect/restart и historic recovery сохраняют
sequence/receipts без нового seed или sampler. Web рисует все четыре формы
random slice и local drafts. #147 добавляет отдельный будущий минимум
интеллекта: RANDOM records не изменились, MANUAL получил B-specific stage с
host-signed composition, двумя I/W и exact-fill навыков. Один addressed B
request/receipt восстанавливается после replay/refresh/reconnect/restart/SQLite
reopen без нового sampler; подтверждение навыков до B блокируется. Web строго
различает RANDOM/MANUAL и показывает назначение и результат без seed/RNG state.
B-specific fixture #147 сам по себе не был playable manual composition. #145
создаёт `manualCompositionStage` лениво на первом валидном add и добавляет
полные replacement checkpoints, addressable `CHR-018` с art/tree и bindings,
Advisor I/W/B/skills с continuity после remove/re-add и exact-diff `CHR-042`.
#146 добавляет стартовый armorBundle: атомарное подтверждение взаимодействий уже
с первой composition record, transactional rollback, RANDOM/MANUAL
safe-return/resume с persisted presentation validation и source-backed
read-only preview брони без внутренних Rule IDs. Bundle остаётся
`OWNED_NOT_EQUIPPED`. Локальное удаление не сохраняется как неполный
состав и сбрасывается после reconnect; presentation migration `0005` не хранит
вторую composition authority. Одиннадцать production Playwright-сценариев проходят
RANDOM FREE EEL и UNITED ADVISER, карточки `CHR-014`, ручной FREE
replacement/restart, UNITED Advisor, TROGR+ADVISER, а также MANUAL/UNITED/RANDOM
armorBundle через Fastify+WS/SQLite.
#151 продолжает этот путь на CHR-022: атомарно создаёт запрос качества оружия,
публикует совместимый с расой каталог типа/варианта и read-only требования.
Один D20 сохраняется навсегда, качество остаётся рекомендацией; safe-return к
броне и resume сохраняют оба результата. Старые armor checkpoints получают
явный entry без переписывания прежних receipts.
#152 публикует CHR-023/024/031 и атомарно связывает profile request с weapon
checkpoint. Проверка 22 формул требует один общий L/Lw/Ls, все независимые
значения дайсов и заявленные выходы без RNG. Полный эффективный профиль,
proof и свидетельства `PLAYER_WITNESS` сохраняются и пересчитываются при
загрузке; min/max не заменяют достижимость. PURE получает явный пустой состав
и pending броню на существующем финальном checkpoint навыков, а исторические
записи требуют явного reconfirm без замены старого receipt. Fixed-профиль
read-only. INVALID восстанавливает CHR-031 и подписанный возврат; safe-return
сохраняет броню, оружие и ввод. [ADR 0059](../adr/0059-weapon-profiles-and-pure-entry.md).
#153 публикует CHR-038: отдельный immutable D20 AUTO/MANUAL даёт только
рекомендацию достатка. Точная денежная шкала CORE-172 проверяется по источнику;
сумма не вычисляется, `gmFinalizationRequired=true` сохраняется. Новый profile
receipt атомарно связывает pending money request; у исторического профиля
адрес продолжения детерминирован и материализуется первым money roll без
повторного submit и без записи при чтении. Safe-return через CHR-022 и свою
ветвь профиля, replay и restart сохраняют результаты.
[ADR 0060](../adr/0060-starting-money.md).
#154 публикует CHR-037: ровно пять позиций с положительным целым количеством,
каждая с отдельным D20 и immutable receipt. Доступны 62 типа с явным разрешением
инвентаря и описательная категория GEN-010. Выбор остальных позиций остаётся
редактируемым после первого броска; уже зафиксированные не заменяются.
Safe-return к деньгам и SQLite reopen сохраняют весь набор.
[ADR 0061](../adr/0061-five-starting-positions.md).
#155 публикует CHR-032 с восемью физическими receipts и CHR-025 с вычисленными
blockers. Исправления связаны с текущим checkpoint и головой append-only
журнала; раса, класс, навыки и состав пересчитываются без повторного броска
принятой базы и без потери имущественных результатов. Активные механики,
постоянные grants и ledger обучения проверяются по источникам. Кэши RANDOM,
MANUAL и Советника восстанавливаются при переключениях. Финальный save
атомарно фиксирует snapshot, receipt и FINAL того же localCharacterId;
replay и SQLite reopen не создают второго персонажа.
[ADR 0062](../adr/0062-creation-validation-and-final-save.md).
#156 публикует финальный лист CHR-040: его механика и история создания
неизменны, локальные имя, описание и арт версионируются отдельно. CHR-026 и
APP-009 восстанавливают только доказанный полный checkpoint, включая его
подписанный экран и слой CHR-031. Диагностика повреждённого незавершённого
intent появляется после его фактического удаления. CHR-039 показывает
неизменяемые версии веток и возвращает к исходному шагу без активации ветки.
Подписанный выбор строки APP-004 связан с владельцем устройства; null в
публичном localOwnerIdOrNull обычной библиотеки сохраняется. APP-010 создаёт
вариант с новым UUID и только тремя полями метаданных либо экспортирует
канонические UTF-8 байты с baseline, provenance и SHA-256. Первый IDENTITY
checkpoint варианта проверяет birth receipt и инициализирует обычный DRAFT.
Post-save scope фиксирует конкретный вход; receipt cursor записывается
атомарно и закрывается следующим подтверждённым checkpoint. GM export
поддержан через отдельный доверенный архивный fixture; CMP-012 и campaign
runtime этим не реализованы.
[ADR 0063](../adr/0063-local-character-recovery-and-export.md) принят в PR #176.
Срез #170 реализует APP-011 и CMP-001–006: отдельный durable GM context,
черновик, write-only секрет, actual bind/baseline preflight и атомарный
CREATE. QR реально декодируется; восстановление сохраняет campaign/receipt.
Финальный допуск в кампанию, Start, игровой clock и сцены ещё не реализованы.

#182 слита в PR #183 и реализует технический фундамент: private installation identity
и peer channel, LAN discovery, immutable FINAL evidence и owner-bound local tab
entry/close. Source assertions NET-001–005/009–012 и CHR-027 не регистрируют формы
и не расширяют player authority. [ADR 0067](../adr/0067-private-campaign-network-foundation.md)
принят для APIs; прикладной [ADR 0066](../adr/0066-device-connection-and-admission-request.md)
вступает в силу с merge #185 после финальных gates.

В #171 реализация связывает этот фундамент с player NET UI, local/host
журналами и ограниченным peer executor. APP-002 и текущий FINAL CHR-040
дают явные входы. Адрес или QR заполняют ввод, OPEN подтверждает только
техническую сессию, SUBMIT передаёт один pinned batch из 1–3 собственных FINAL,
CANCEL требует подтверждённую локальную причину. Сессия и input lane не
являются campaign seat и не резервируют вместимость. Исходная контрольная
сумма механики отделена от контрольной суммы безопасного экспорта.
Resume использует известный opaque scope, сохраняет command ID и различает
immutable ACK от текущего состояния; неизвестный исход удерживает pending
команду. После подтверждённого выхода восстанавливается собственный APP-002
или CHR-040 без создания нового входа. NET-017 и две preliminary GM-команды
подключены по смёрженной поставке #177. Финальная приёмка полного среза
требует проверок одного окончательного committed SHA.

Текущее поручение — завершить и смёржить #171 / PR #185, затем остановиться.
#172, #173, #174, #113 и подготовка #186 сейчас не продолжаются.
Остальные прикладные слои остаются частичными, заглушками или не начаты.

| Слой                         | Состояние    | Что нужно / реализовано                                                                                              | Веха |
| ---------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------- | ---- |
| `src/shared`                 | **частично** | прежние wire v1/v2/v3 готовы; closed NET projection/draft/resume contracts добавлены в #171                          | M4   |
| `src/domain/rules`           | **частично** | создание, итоговая механика, удержание навыков, постоянные grants и начальное runtime                                | M3   |
| `src/domain/entities`        | **частично** | roll source/face/replay contract; lifecycle-переходов ещё нет                                                        | M3   |
| `src/persistence`            | **частично** | character/post-save; local application/outbox и hosted request journals в #171                                       | M2   |
| `src/persistence/migrations` | **частично** | `0010` сохраняет NET sidecars; forward `0011` добавляет GM queue, решения и lane provenance                          | M2   |
| `src/host`                   | **частично** | character/post-save, CREATE PAUSED; local NET coordinator и peer runtime в #171                                      | M4   |
| `src/host/projections`       | **частично** | прежние APP/CHR/CMP; NET-001–005/011/017 и CHR-027 подключены в #171                                                 | M4   |
| `src/web`                    | **частично** | character/post-save/CMP; player/GM NET UI и recovery в #171; точные browser reproducers прошли, full gates ожидаются | M5   |
| `src/web/renderer`           | **частично** | NET-001–005/011/017 и CHR-027 зарегистрированы в #171; неизвестные формы fail-closed                                 | M5   |
| `src/web/forms`              | **частично** | character/CMP и player NET inputs, confirmed CANCEL_REASON, local QR decoder в #171                                  | M6   |

### Модули полного сценария #171

| Модуль                                                                                                 | Текущее состояние                                                                                             |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `src/shared/network-application*.ts`                                                                   | Закрытые public DTO и deep validator семи форм; NET draft/resume wire v3.                                     |
| `src/persistence/network-local-application.ts`, `network-device-request.ts`                            | Local intent/outbox/ACK, pins и pinned FINAL batch; отдельные hosted sessions/requests/receipts.              |
| `src/host/campaign-network-endpoint.ts`, `campaign-network-executor.ts`, `campaign-network-runtime.ts` | Реальные held listeners, ограниченные transport leases и lifecycle сетевой кампании.                          |
| `src/host/device-admission-peer-runtime.ts`, `device-admission-peer-response.ts`                       | OPEN/SUBMIT/CANCEL/RECOVER через authenticated Node channel, current view отдельно от immutable receipt.      |
| `src/host/network-local-peer.ts`, `network-application.ts`                                             | Локальный coordinator, explicit entry/resume/exit, discovery/locator, проверка FINAL и восстановление outbox. |
| `src/host/projections/net-application.ts`                                                              | Отдельные player/GM projections, точные bindings/source CTAs, owner-only текущие результаты.                  |
| `src/web/forms/net`, `src/web/ws-client.ts`                                                            | Подтверждённые player/GM drafts, FINAL/QR, immutable receipt/current view, live delivery и recovery.          |

Это реализованный прикладной срез #171. Полный verify, production E2E и
независимая проверка окончательного SHA обязательны до merge. Покрытие форм
перегенерировано штатным traceability CLI.

## generated/ — вывод конвейера

| Каталог           | Состояние | В git | Объём                                    |
| ----------------- | --------- | ----- | ---------------------------------------- |
| `generated/spec`  | **готов** | да    | 129 JSON-файлов, 29,71 МиБ               |
| `generated/types` | **готов** | да    | 10 TS-файлов                             |
| `generated/media` | **готов** | нет   | 176 изображений, 73,16 МиБ               |
| `generated/seed`  | **готов** | нет   | 1 SQLite-файл, 22,39 МиБ; пересобирается |

## tests/

| Каталог             | Состояние    | Примечание                                                                                                  |
| ------------------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| `tests/integration` | **не начат** | кросс-слойные тесты. Появятся с M2                                                                          |
| `tests/e2e`         | **частично** | 38 production-сценариев; четыре NET с отдельными Node/SQLite и Chrome проверяют player/GM review и recovery |
| `tests/fixtures`    | **частично** | source-backed fixtures, изолированный SQLite host harness; новый двухпроцессный NET harness в #171          |

---

## Срезанные углы и осознанные упрощения

Это не недоработки — это решения. Не «чинить» без обсуждения.

| Что                                                             | Почему так                                                                                                                                                                                                                                             | Где записано                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 12 типов связи правил не нормализованы                          | `уточняет` и `Уточняет / имеет приоритет` выглядят синонимами, но склейка была бы придуманной эквивалентностью                                                                                                                                         | [ADR 0015](../adr/0015-import-pipeline-guarantees.md)                   |
| Тексты правил перенесены как данные                             | превращение «Итогового алгоритма» в код — это M3, там каждое правило требует своего решения                                                                                                                                                            | [ROADMAP](../ROADMAP.md)                                                |
| `16_Отбор_автоматизации` не сверяется с каталогом правил        | колонки содержат составные (`SYM-131#MI_MI_MI`) и многозначные (`SYM-084; SYM-085`) строки                                                                                                                                                             | комментарий в `tools/import/character.ts`                               |
| Колонки `Rule refs` в Effects не сверяются                      | многозначные и с диапазонами (`CORE-155–156; CQA-001`)                                                                                                                                                                                                 | комментарий в `tools/import/effects.ts`                                 |
| `10_Иммунитеты / Effect family` не сверяется                    | другой словарь (`POISON`, `FIRE`), а не `FamilyCode`; наивная сверка дала бы 14 ложных промахов из 20                                                                                                                                                  | комментарий в `tools/import/effects.ts`                                 |
| `00_Паспорт` Effects и `00_Сводка` Бестиария не импортируются   | дублирующиеся имена колонок в шапке                                                                                                                                                                                                                    | `meta.json` соответствующих разделов                                    |
| Wire v1 принимает последний member при повторённом имени в JSON | значение проходит полную проверку, encoder дублей не создаёт; запрет потребовал бы второй реализации грамматики. Формулировка «в v1» намеренная: это версия протокола, а не правка задачи                                                              | [ADR 0020](../adr/0020-wire-protocol-and-shared-contracts.md), раздел 1 |
| 15 полей `PLY-030` не типизированы на wire-границе              | их формирует host projector внутри opaque projection payload, а не клиентская мутация; wire защищает отдельно server-issued `returnContext` и не принимает client-supplied authority. Типизация в `src/shared` пригласила бы клиента их конструировать | [ADR 0020](../adr/0020-wire-protocol-and-shared-contracts.md), раздел 5 |

## Замечание по данным артефакта

`15_Иконки_предметов` в собственном описании называет два визуальных статуса,
но две строки (`RES-MAG-001`, `RES-MAG-002`) несут третий —
`PROVISIONAL_ENTITY`, не определённый ни в преамбуле, ни в справочнике.
Значение перенесено как есть. Если оно важно для UI — вопрос к автору
артефакта, не к коду.

В Q&A-реестре код `Q-MON-083` занят двумя несвязанными закрытыми вопросами —
строками №248 и №367. Строка №367 переносится дословно, но в индексе адресуется
как `Q-MON-089` по [ADR 0017](../adr/0017-qna-question-code-alias.md); область
алиаса намеренно ограничена этой строкой.
