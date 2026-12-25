import { isDeepStrictEqual } from 'node:util';
import type { AdmissionMechanicalSheetV1, AdmissionStats } from '@shared/campaign-admission.js';
import {
  admissionCodecReaders as read,
  admissionItemValue,
  admissionMassReviewValue,
  admissionMoneyReviewValue,
} from '@shared/campaign-admission-codec.js';
import {
  admissionMechanicalCoreValue,
  admissionMechanicalSheetValue,
  admissionPublicWeaponProfileValue,
} from '@shared/campaign-admission-sheet.js';
import type { JsonObject } from '@shared/wire-protocol.js';
import { recommendArmorQuality } from '../domain/rules/item-stage/armor-bundle.js';
import { validateStartingPositionPublicText } from '../domain/rules/item-stage/five-starting-positions.js';
import { calculateStartSkillSlots } from '../domain/rules/skill-stage/skills.js';
import { calculateSkillStageStats } from '../domain/rules/skill-stage/stats.js';
import { canonicalFiveStartingPositionsCatalog } from './five-starting-positions-catalog.js';
import type { LocalCharacterExportBaseline } from './local-character-export.js';
import { canonicalWeaponProfileCatalog } from './weapon-profile-catalog.js';

function fail(detail: string): never {
  throw new Error(`completed campaign mechanics: ${detail}`);
}

/** Match the quality scale used by validateAdmissionInventorySelection (CORE-172/173). */
const qualities = new Set(
  Array.from({ length: 20 }, (_, index) => recommendArmorQuality(index + 1).label),
);
const inventoryPath = '$.mechanicsSnapshot.final.inventoryReview';

function checkInventory(value: unknown, adjustments: AdmissionStats): void {
  const inventory = read.exact(value, 'status entries', inventoryPath);
  if (inventory['status'] !== 'FINAL') fail('inventory review is incomplete');
  const entries = read.list(inventory['entries'], inventoryPath + '.entries');
  // Q-CHAR-019 counts each instance, even after the private instance IDs have been removed.
  const bonuses = { S: 0, D: 0, M: 0, Z: 0, I: 0, W: 0, C: 0 };
  for (const [index, raw] of entries.entries()) {
    const path = `${inventoryPath}.entries[${String(index)}]`;
    const entry = read.exact(
      raw,
      'item quantity qualityLabel weaponProfileOrNull equipmentState',
      path,
    );
    const item = admissionItemValue(entry['item'], path + '.item');
    const quantity = read.integer(entry['quantity'], path + '.quantity', 1);
    if (
      entry['equipmentState'] !== 'UNEQUIPPED' ||
      !qualities.has(read.text(entry['qualityLabel'], path + '.qualityLabel'))
    )
      fail('invalid equipment state or quality');
    const profile = read.nullable(
      entry['weaponProfileOrNull'],
      path + '.weaponProfileOrNull',
      admissionPublicWeaponProfileValue,
    );
    if (item.kind === 'CUSTOM_ITEM') {
      if (profile !== null) fail('custom item cannot carry a weapon profile');
      validateStartingPositionPublicText(item.name);
      if (item.description !== '') validateStartingPositionPublicText(item.description);
      const bonus = item.statBonusOrNull;
      if (bonus !== null) bonuses[bonus.statCode] += quantity * bonus.positiveIntegerBonus;
      continue;
    }
    if (
      !canonicalFiveStartingPositionsCatalog().entries.some(
        (row) => row.kind === 'CATALOGUE' && row.itemTypeIdOrStoryType === item.itemTypeId,
      )
    )
      fail('unknown inventory item');
    if (item.itemTypeId.startsWith('ITM-WPN-') !== (profile !== null))
      fail('inventory weapon profile is missing or unexpected');
    if (
      profile !== null &&
      (profile.weaponTypeId !== item.itemTypeId ||
        !canonicalWeaponProfileCatalog().entries.some(
          (row) =>
            row.weaponTypeId === profile.weaponTypeId &&
            row.weaponVariant === profile.weaponVariantId &&
            row.name === profile.name &&
            row.variantLabel === profile.variantLabel,
        ))
    )
      fail('inventory weapon profile differs from its catalog entry');
  }
  if (!isDeepStrictEqual(bonuses, adjustments)) fail('inventory stat bonuses differ');
}

/** Creation has already passed the closed LOCAL_FINAL mechanics and catalog checks. */
export function validateCompletedCampaignFinal(
  value: unknown,
  creation: JsonObject,
  name: string,
  baseline: LocalCharacterExportBaseline,
): void {
  const final = read.exact(
    value,
    'core massReview moneyReview inventoryReview',
    '$.mechanicsSnapshot.final',
  );
  const core = admissionMechanicalCoreValue(final['core']);
  const original = creation['identity'] as JsonObject;
  if (
    core.identity.name !== name ||
    core.identity.age !== original['age'] ||
    core.identity.sex !== original['sex'] ||
    !isDeepStrictEqual(core.race, creation['race']) ||
    !isDeepStrictEqual(core.classOrNull, creation['classOrNull']) ||
    core.creationMode !== creation['creationMode']
  )
    fail('character identity differs from creation or metadata');
  // AQ2-002 keeps the original skill pool. GM corrections change the skill-stage values,
  // while backpack bonuses enter the stat proof later (Q-CHAR-019).
  const { skillStageStats: originalStats } = calculateSkillStageStats(
    baseline.catalog.symbionts.skillStage,
    {
      baseStats: core.stats.acceptedBase,
      raceCode: core.race.code,
      classCode: core.classOrNull?.code ?? null,
      // PURE has no acquisition mode. Its modifiers are independent of this parameter.
      creationMode: core.creationMode ?? 'MANUAL',
    },
  );
  if (
    !isDeepStrictEqual(originalStats, creation['skillStageStats']) ||
    core.skills.maxSlots !== calculateStartSkillSlots(originalStats) ||
    core.stats.statProof.some(
      ({ statCode }) =>
        core.stats.skillStageStats[statCode] !==
        originalStats[statCode] + core.stats.permanentGmAdjustments[statCode],
    )
  )
    fail('starting stats, permanent adjustments or skill capacity differ from creation');
  for (const skill of [...core.skills.entries, ...(core.advisorOrNull?.skills ?? [])])
    if (
      !baseline.skillCatalog.skillLabels.some(
        (row) => row.skillId === skill.skillKey && row.skillLabel === skill.label,
      )
    )
      fail('unknown skill or label');
  for (const symbiont of core.symbionts)
    if (
      !baseline.catalog.symbionts.species.some(
        (row) => row.speciesKey === symbiont.speciesKey && row.speciesLabel === symbiont.label,
      ) ||
      symbiont.learnedNodes.some(
        (node) =>
          !baseline.catalog.initialNodes.some(
            (row) =>
              row.speciesKey === symbiont.speciesKey &&
              row.label === node.label &&
              row.level === node.level,
          ),
      )
    )
      fail('unknown symbiont or development node');
  const mass = admissionMassReviewValue(
    final['massReview'],
    '$.mechanicsSnapshot.final.massReview',
  );
  const money = admissionMoneyReviewValue(
    final['moneyReview'],
    '$.mechanicsSnapshot.final.moneyReview',
  );
  if (
    mass.decision !== 'APPROVED' ||
    mass.massKg !== core.identity.massKg ||
    money.status !== 'FINAL'
  )
    fail('mass or money review is incomplete or inconsistent');
  checkInventory(final['inventoryReview'], core.stats.backpackItemAdjustments);
}

/** ADR 0103. Only the public sheet is portable. Inventory instance bindings are checked
 * by the archive reader before this projection discards review and campaign identities. */
export function projectCompletedCampaignFinal(
  sheet: AdmissionMechanicalSheetV1,
  creation: JsonObject,
  name: string,
  baseline: LocalCharacterExportBaseline,
): JsonObject {
  const s = admissionMechanicalSheetValue(sheet);
  const final = {
    core: {
      schemaVersion: s.schemaVersion,
      identity: s.identity,
      race: s.race,
      classOrNull: s.classOrNull,
      creationMode: s.creationMode,
      stats: s.stats,
      skills: s.skills,
      symbionts: s.symbionts,
      advisorOrNull: s.advisorOrNull,
      permanentGrants: s.permanentGrants,
      trainingSlotLedger: s.trainingSlotLedger,
      runtime: s.runtime,
    },
    massReview: s.massReview,
    moneyReview: s.moneyReview,
    inventoryReview: {
      status: s.inventoryReview.status,
      entries: s.inventoryReview.entries.map(
        ({ item, quantity, qualityLabel, weaponProfileOrNull, equipmentState }) => ({
          item,
          quantity,
          qualityLabel,
          weaponProfileOrNull,
          equipmentState,
        }),
      ),
    },
  };
  validateCompletedCampaignFinal(final, creation, name, baseline);
  return structuredClone(final) as unknown as JsonObject;
}
