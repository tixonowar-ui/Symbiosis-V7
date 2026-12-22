# Architecture Decision Records

Решения проекта. Это **высший источник правды** — выше поставленных артефактов
(см. [ADR 0003](0003-source-of-truth-order.md)).

## Формат

Один файл — одно решение. Имя: `NNNN-краткое-название.md`, номер сквозной,
четыре цифры, не переиспользуется.

Обязательные разделы:

- **Статус** — предложено / принято / заменено ADR NNNN / отклонено
- **Дата**
- **Контекст** — какая проблема и почему решается сейчас
- **Решение** — что именно решено, в утвердительной форме
- **Обоснование** — почему так, с проверяемыми фактами
- **Последствия** — что это меняет, включая неприятное

Принятый ADR не редактируется по существу. Изменение решения — новый ADR,
старый переводится в статус «заменено ADR NNNN».

## Правила

- Утверждение о поведении инструмента или платформы должно быть **проверено**,
  а не взято по памяти. В ADR идёт результат проверки.
- ADR, уточняющий игровое правило, обязан сослаться на артефакт-источник и
  объяснить расхождение. Выдумывать значения нельзя и здесь.
- Отвергнутые альтернативы записываются вместе с причиной отказа.

## Реестр

| №                                                                    | Решение                                                                     | Статус                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------- |
| [0001](0001-target-platforms.md)                                     | Целевые платформы                                                           | принято                                     |
| [0002](0002-stack.md)                                                | Технологический стек                                                        | принято                                     |
| [0003](0003-source-of-truth-order.md)                                | Порядок источников правды                                                   | принято; Atlas/digests уточнены 0037        |
| [0004](0004-gm-xp-award-is-irreversible.md)                          | Начисление опыта мастером необратимо                                        | принято                                     |
| [0005](0005-balanced-enemy-group-generator.md)                       | Генератор сбалансированной группы                                           | принято                                     |
| [0006](0006-night-starts-at-21.md)                                   | Игровая ночь начинается в 21:00                                             | принято                                     |
| [0007](0007-frozen-runtime-pack-forward-compatibility.md)            | Замороженный Runtime Pack                                                   | принято                                     |
| [0008](0008-hidden-actor-visibility.md)                              | Скрытый актор не утекает игроку                                             | принято                                     |
| [0009](0009-roll-request-queue-per-command.md)                       | Очередь бросков привязана к команде                                         | принято                                     |
| [0010](0010-local-seat-limit.md)                                     | Лимит локальных мест                                                        | принято                                     |
| [0011](0011-not-modeled-stays-tombstone.md)                          | NOT_MODELED остаётся tombstone                                              | принято                                     |
| [0012](0012-release-hash-model.md)                                   | Модель хеширования выпуска                                                  | принято                                     |
| [0013](0013-missing-music-silent-fallback.md)                        | Отсутствующая музыка: тихий fallback                                        | принято                                     |
| [0014](0014-artifact-reading.md)                                     | Чтение артефактов в конвейере                                               | принято                                     |
| [0015](0015-import-pipeline-guarantees.md)                           | Гарантии конвейера импорта                                                  | принято                                     |
| [0016](0016-what-generated-is-committed.md)                          | Что из `generated/` хранится в git                                          | принято; seed 0019; atlas array 0038        |
| [0017](0017-qna-question-code-alias.md)                              | Код `Q-MON-089` восстановлен алиасом                                        | принято                                     |
| [0018](0018-current-state-storage-and-checkpoints.md)                | Модель хранения и checkpoint                                                | принято; список owners дополнен 0031        |
| [0019](0019-seed-is-rebuilt-not-committed.md)                        | Seed пересобирается, а не хранится                                          | принято                                     |
| [0020](0020-wire-protocol-and-shared-contracts.md)                   | Wire-протокол и контракты shared                                            | принято; identity v3 применён 0037          |
| [0021](0021-roll-model.md)                                           | Модель броска AUTO и MANUAL                                                 | принято                                     |
| [0022](0022-operation-and-rule-handler-registries.md)                | Раздельные реестры операций и правил                                        | принято                                     |
| [0023](0023-stat-modifier-source-key.md)                             | Источник модификатора характеристики                                        | принято                                     |
| [0024](0024-stat-map-integer-values.md)                              | Целочисленные значения `StatMap`                                            | принято                                     |
| [0025](0025-character-draft-checkpoint-scope.md)                     | Checkpoint черновика персонажа                                              | принято                                     |
| [0026](0026-form-authority-and-navigation-wire.md)                   | Назначение формы и навигация                                                | принято                                     |
| [0027](0027-local-shell-context.md)                                  | Контекст локальной оболочки                                                 | принято; APP-002-часть заменена 0030        |
| [0028](0028-wire-v2-reconnect.md)                                    | Инициация reconnect в wire v2                                               | принято; identity-v2 cases сняты 0037       |
| [0029](0029-wizard-draft-initial-payload.md)                         | Начальный payload wizard-черновика                                          | принято; CHR-001 дополнен 0037              |
| [0030](0030-atlas-supersedes-app-002-prerequisites.md)               | `APP-002` без seat/connection                                               | принято                                     |
| [0031](0031-shell-revision-scope.md)                                 | Владелец shell-ревизий                                                      | принято                                     |
| [0032](0032-local-character-library-projection.md)                   | Ревизия локальной библиотеки                                                | принято                                     |
| [0033](0033-chr-001-identity-input-contract.md)                      | Ввод идентичности `CHR-001`                                                 | принято; name 0035; asset 0036; sex/v3 0037 |
| [0034](0034-chr-010-initial-projection.md)                           | Начальная проекция `CHR-010`                                                | принято                                     |
| [0035](0035-identity-draft-name-refusals.md)                         | Отказы имени identity draft                                                 | принято; envelope version заменена 0037     |
| [0036](0036-local-character-portrait-catalog.md)                     | Каталог портретов `CHR-001`                                                 | принято; пол 0037; таблица 0040             |
| [0037](0037-atlas-v1-3-character-sex-and-mass-bounds.md)             | Пол персонажа и границы массы                                               | принято; 0038; md 0039; арт 0040            |
| [0038](0038-remove-redundant-atlas-forms-array.md)                   | Удаление избыточного массива форм                                           | принято                                     |
| [0039](0039-atlas-markdown-companion-v1-3.md)                        | Markdown-компаньон Atlas v1.3                                               | принято                                     |
| [0040](0040-character-portrait-default-at-final-save.md)             | Заглушка арта при final save                                                | принято                                     |
| [0041](0041-character-wizard-set-decide.md)                          | Фиксация первых развилок персонажа                                          | принято                                     |
| [0042](0042-character-creation-stats-and-rolls.md)                   | Наборы характеристик и броски                                               | принято                                     |
| [0043](0043-character-set-decision-and-abandonment.md)               | Решение о наборе и необратимый отказ                                        | принято                                     |
| [0044](0044-character-stat-assignment-and-pure-class.md)             | Распределение и класс Чистого                                               | принято                                     |
| [0045](0045-character-decision-consequences.md)                      | Последствия первых решений                                                  | принято                                     |
| [0046](0046-character-starting-skills.md)                            | Каталог и стартовый выбор навыков                                           | принято; CHR-012 часть заменяет 0044 §8     |
| [0047](0047-delivered-character-facts.md)                            | Поставленные факты выбора                                                   | принято                                     |
| [0048](0048-random-symbiont-draw.md)                                 | Случайное получение симбионтов                                              | принято                                     |
| [0049](0049-atlas-missing-decision-channels.md)                      | Каналы пяти решений персонажа                                               | принято                                     |
| [0050](0050-addressable-skill-card.md)                               | Адресуемая карточка навыка CHR-014                                          | принято                                     |
| [0051](0051-symbiont-art-and-tree-delivery.md)                       | Арт симбионтов и изображения деревьев                                       | принято                                     |
| [0052](0052-advisor-intelligence-floor-roll.md)                      | Отдельный бросок неснижаемого остатка I                                     | принято                                     |
| [0053](0053-partial-skill-card-navigation.md)                        | Повторный CHR-014 после partial add                                         | принято; PARTIAL уточняет 0050              |
| [0054](0054-manual-symbiont-composition.md)                          | Ручной состав и preview симбионтов                                          | принято                                     |
| [0055](0055-starting-armor-bundle.md)                                | Стартовый armorBundle CHR-021                                               | принято                                     |
| [0056](0056-armor-interaction-confirmation-and-recovery.md)          | Подтверждение взаимодействий и recovery                                     | принято; начальная запись и recovery 0057   |
| [0057](0057-armor-initial-interactions-and-presentation-recovery.md) | Начальные взаимодействия и presentation recovery                            | принято                                     |
| [0058](0058-starting-weapon.md)                                      | Стартовое оружие CHR-022                                                    | принято                                     |
| [0059](0059-weapon-profiles-and-pure-entry.md)                       | Профили оружия и пустой состав PURE                                         | принято; расширяет вход 0055/0058           |
| [0060](0060-starting-money.md)                                       | Стартовые деньги CHR-038                                                    | принято                                     |
| [0061](0061-five-starting-positions.md)                              | Пять произвольных стартовых позиций CHR-037                                 | принято                                     |
| [0062](0062-creation-validation-and-final-save.md)                   | Итог имущества, исправления и финальный save                                | принято                                     |
| [0063](0063-local-character-recovery-and-export.md)                  | Восстановление, локальный лист, варианты и экспорт                          | Принято                                     |
| [0064](0064-paused-campaign-creation.md)                             | Локальный мастер и создание paused-кампании                                 | принято                                     |
| [0065](0065-host-local-app-transport-boundary.md)                    | Граница транспорта локального приложения                                    | принято                                     |
| [0066](0066-device-connection-and-admission-request.md)              | Подключение установки и заявка устройства                                   | с merge #185 после финальных gates          |
| [0067](0067-private-campaign-network-foundation.md)                  | Закрытый сетевой фундамент установки                                        | принято; #182                               |
| [0068](0068-verified-artifact-baseline-lineage.md)                   | Проверенная совместимость исторического baseline                            | принято; #190, предпосылка #177             |
| [0069](0069-device-request-review-atlas-amendment.md)                | Предварительное рассмотрение заявки в Atlas                                 | принято; #177                               |
| [0070](0070-network-request-source-contracts.md)                     | Отдельная библиотека сетевых контрактов заявки                              | принято; #195                               |
| [0071](0071-campaign-admission-source-closure.md)                    | Рабочие копии, финальный допуск и лобби в Atlas                             | принято; #199                               |
| [0072](0072-campaign-copy-admission-runtime.md)                      | Runtime рабочих копий и решения владельца                                   | принято                                     |
| [0073](0073-campaign-lobby-start-source.md)                          | Ready, начальное время и первая мирная проекция                             | принято; #206                               |
| [0074](0074-campaign-lobby-runtime.md)                               | Журнал Ready, атомарный Start и продолжение owner-проекций                  | реализация #173                             |
| [0075](0075-campaign-settings-source.md)                             | Безопасные настройки и сеть следующего запуска listener                     | принято; #208                               |
| [0076](0076-campaign-lifecycle-runtime.md)                           | Журнал lifecycle и восстановление отключённого устройства                   | реализация #174                             |
| [0077](0077-gm-entity-source-closure.md)                             | Полные NPC, user enemy templates, арт и B5                                  | принято владельцем, source #186             |
| [0078](0078-queue-source-closure.md)                                 | Время NPC и первый импорт; B6, первая часть #221                            | принято владельцем, source #221             |
| [0079](0079-normal-master-transfer-source.md)                        | Штатная передача мастера и доверие преемнику; B7                            | принято владельцем, source #221             |
| [0080](0080-frozen-master-recovery-source.md)                        | Аварийное frozen recovery; B8                                               | принято владельцем, source #221             |
| [0081](0081-initial-npc-trauma-source.md)                            | Исходные травмы постоянного NPC; Atlas 1.14/B9                              | принято владельцем, source #228             |
| [0082](0082-npc-source-consequences.md)                              | Календарь, наследие, HP и пулы NPC; Atlas 1.15/B10                          | принято владельцем, #224/#226/#227/#232     |
| [0083](0083-fresh-trogr-death.md)                                    | Гибель нового Трогра до первого статового состояния; Atlas 1.16/B11         | принято владельцем, #234                    |
| [0084](0084-campaign-custom-item-source.md)                          | Произвольный предмет кампании и предметный бонус; Atlas 1.17/B12            | принято владельцем, #236                    |
| [0085](0085-initial-npc-life-state.md)                               | Исходное тяжёлое ранение и смерть NPC; Atlas 1.18/B13                       | принято владельцем, #237                    |
| [0086](0086-formal-npc-weaver-states.md)                             | Формальные текущие состояния Ткача у NPC; общая поставка Atlas 1.18/B13     | принято владельцем, #239                    |
| [0087](0087-initial-taipan-poison-and-coatings.md)                   | Исходный режим Тайпана и приготовленные покрытия NPC; Atlas 1.19/B14        | принято владельцем, #240                    |
| [0088](0088-verification-throughput-and-integration-budgets.md)      | Один чистый локальный gate, бюджеты сценариев и задержки первого релиза     | принято владельцем, уточнено ADR 0098       |
| [0089](0089-system-library-without-placement.md)                     | Read-only SYSTEM_LIBRARY без placement; Atlas 1.20/B15                      | принято владельцем, source #244             |
| [0090](0090-campaign-enemy-library-cursor-and-pin.md)                | Pin при CREATE и прежний GM cursor библиотеки врагов                        | техническая реализация CORE-191, #255       |
| [0091](0091-sentient-enemy-v1.md)                                    | Попытка, полный лист и атомарная V1 мыслящего врага                         | техническая реализация #256                 |
| [0092](0092-sentient-initial-skill-plan-rebuild.md)                  | Явный полный pre-V1 rebuild плана навыков SENTIENT; Atlas 1.21/B16          | принято владельцем, вариант A #284          |
| [0093](0093-sentient-attempt-generation-and-skill-plan-proof.md)     | Версия SENTIENT attempt, pending upgrade и owning proof плана/учёта         | техническая реализация #257                 |
| [0094](0094-enemy-version-configuration-replacement.md)              | Явная полная конфигурация N+1 и own-card choices обоих kinds; Atlas1.22/B17 | принято владельцем, вариант A #288          |
| [0095](0095-local-owner-binding-for-existing-finals.md)              | Первая привязка сохранённых FINAL к локальному профилю                      | принято владельцем, #249                    |
| [0096](0096-host-local-admission-and-lobby-handoff.md)               | Передача общего компьютера при допуске и в лобби                            | принято владельцем, #297                    |
| [0097](0097-existing-owner-library-reentry.md)                       | Новый вход владельца в сохранённую библиотеку и возврат мастеру кампании    | принято владельцем, #300                    |
| [0098](0098-risk-based-local-verification.md)                        | Выбор локальных проверок по риску и полный CI каждого PR                    | принято владельцем, #305                    |
| [0099](0099-imported-owner-claim.md)                                 | Выбор получателя импорта, подтверждение истории и допуск персонажа          | принято владельцем, #309                    |
| [0100](0100-remote-import-admission.md)                              | Удалённое подтверждение и допуск импортированного персонажа                 | реализация #267                             |

## Перенос решений аудита

`Symbiosis_V7_Cross_Registry_Audit_Report_v1.2.xlsx` перенесён 2026-08-07.
Аудит содержит 27 расхождений (`AUD-`), 14 изменений реестров (`CHG-`),
12 runtime-контрактов (`RTC-`), 17 проверок (`CHK-`) и 3 закрытых вопроса
(`Q-`). Итоговый release gate — PASS, открытых вопросов 0.

В ADR перенесено то, что **связывает реализацию**. Соответствие:

| ADR  | Источники в аудите                                           |
| ---- | ------------------------------------------------------------ |
| 0004 | AUD-002, AUD-003, CHG-001, CHG-002, RTC-001…004, Q-GM-XP-001 |
| 0005 | AUD-005, AUD-011, CHG-003, CHG-004, RTC-005…008, Q-ENEMY-B14 |
| 0006 | AUD-004, CHG-011, RTC-009, Q-SOUND-NIGHT-001                 |
| 0007 | AUD-001, AUD-009, RTC-010, RTC-011                           |
| 0008 | AUD-017                                                      |
| 0009 | AUD-016                                                      |
| 0010 | AUD-015                                                      |
| 0011 | AUD-018                                                      |
| 0012 | AUD-025, RTC-012                                             |
| 0013 | AUD-024                                                      |

### Что намеренно не перенесено

Эти записи аудита — гигиена самих артефактов, а не решения проекта. ADR из них
не делается; они остаются в артефакте:

| Записи                                                        | Почему                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------ |
| AUD-007, AUD-008, AUD-026, AUD-027, CHG-005, CHG-013, CHG-014 | исправления формул и контролей внутри книг                         |
| AUD-021, CHG-010                                              | синхронизация метаданных Бестиария, содержимое не менялось         |
| AUD-022, CHG-009                                              | синхронизация трассировки Items, только trace                      |
| AUD-006, CHG-008                                              | пополнение Q&A до 444 строк — полнота, а не новое решение          |
| AUD-023                                                       | перечисление артефактов в манифесте — состав поставки              |
| AUD-010, AUD-012…014, AUD-019, AUD-020, CHG-012               | покрытие атласа формами и маршрутами; контракт — сам атлас         |
| CHG-006, CHG-007                                              | расширение операций и payload вслед за 0004 и 0005                 |
| CHK-001…CHK-017                                               | проверки, а не решения; величины отражены в `docs/TRACEABILITY.md` |

Перенос ничего не изменил по существу: формулировки и значения взяты из
артефакта как есть. Аудит остаётся уровнем 8 в иерархии источников
([ADR 0003](0003-source-of-truth-order.md)) — свидетельством консистентности,
а не источником механик. Теперь связывающая часть его содержимого поднята на
уровень 1 в виде ADR 0004–0013.
