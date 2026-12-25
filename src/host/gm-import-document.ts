import { isDeepStrictEqual } from 'node:util';
import {
  GM_IMPORT_CHECK_KEYS,
  GM_IMPORT_CHECKS,
  type GmImportCheck,
  type GmImportReport,
} from '@shared/gm-import-report.js';
import type { JsonObject, JsonValue } from '@shared/wire-protocol.js';
import { recommendArmorQuality } from '../domain/rules/item-stage/armor-bundle.js';
import {
  recommendPositionQuality,
  validateFiveStartingPositions,
  type ValidatedFiveStartingPosition,
} from '../domain/rules/item-stage/five-starting-positions.js';
import { recommendStartingWealth } from '../domain/rules/item-stage/starting-money.js';
import { recommendStartingWeaponQuality } from '../domain/rules/item-stage/starting-weapon.js';
import { isApprovedBaselineLineagePair } from './baseline-lineage.js';
import { canonicalFiveStartingPositionsCatalog } from './five-starting-positions-catalog.js';
import {
  characterCreationMechanics,
  matchesCharacterExportProvenance,
  validateCharacterExportProjection,
} from './local-character-archive-export.js';
import {
  canonicalPostSaveJson,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { canonicalStartingMoneyCatalog } from './starting-money-catalog.js';

export type GmImportDocumentResult =
  | { readonly validationStatus: 'INCOMPATIBLE'; readonly report: GmImportReport }
  | {
      readonly validationStatus: 'COMPATIBLE';
      readonly report: GmImportReport;
      readonly document: JsonObject;
      readonly fileText: string;
      readonly sourceUuid: string;
      readonly sourceSnapshotId: string;
      readonly checksum: string;
      readonly baselineVersion: string;
      readonly name: string;
    };

const checks = GM_IMPORT_CHECKS;
const textOrNull = (value: unknown) =>
  typeof value === 'string' && value.length > 0 ? value : null;
function unreadable(schema: GmImportCheck): GmImportDocumentResult {
  return {
    validationStatus: 'INCOMPATIBLE',
    report: {
      validationStatus: 'INCOMPATIBLE',
      declaredSchemaVersion: null,
      declaredBaselineVersion: null,
      checksum: null,
      sourceUuid: null,
      sourceUuidCollision: null,
      checks: {
        schema,
        baseline: checks.baseline.unavailable,
        checksum: checks.checksum.unavailable,
        provenance: checks.provenance.unavailable,
        sourceUuidCollision: checks.sourceUuidCollision.unavailable,
      },
    },
  };
}

/** JSON.parse keeps the last duplicate. Count member separators outside strings against the
 * members that survived parsing, so even escaped spellings of a repeated name are refused. */
function parseDocument(fileText: string): JsonObject | null {
  const json = fileText.startsWith('\uFEFF') ? fileText.slice(1) : fileText;
  let retained = 0;
  try {
    const value: unknown = JSON.parse(json, (_key: string, entry: unknown) => {
      if (typeof entry === 'number' && !Number.isFinite(entry))
        throw new Error('non-finite number');
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry))
        retained += Object.keys(entry).length;
      return entry;
    });
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    let quoted = false;
    for (let i = 0; i < json.length; i++) {
      const char = json[i];
      if (quoted && char === '\\') i++;
      else if (char === '"') quoted = !quoted;
      else if (!quoted && char === ':') retained--;
    }
    return retained === 0 ? (value as JsonObject) : null;
  } catch {
    return null;
  }
}

const propertyReceiptKinds: Readonly<Record<string, string>> = {
  ARMOR_BUNDLE: 'ARMOR_BUNDLE_QUALITY',
  WEAPON: 'STARTING_WEAPON_QUALITY',
  MONEY: 'STARTING_MONEY',
  POSITION: 'FIVE_STARTING_POSITION_QUALITY',
};

/** The closed export schema has already bound each ordered reference to its physical D20 receipt. */
function importPropertyMatches(property: JsonObject, refs: readonly JsonObject[]): boolean {
  const positions = property[
    'fivePositions'
  ] as unknown as readonly (ValidatedFiveStartingPosition & {
    readonly qualityRecommendation: JsonValue;
  })[];
  validateFiveStartingPositions(
    canonicalFiveStartingPositionsCatalog(),
    positions.map(
      ({ positionId, itemTypeIdOrStoryType, quantity, storyDescriptionOrNull, kind, name }) => ({
        positionId,
        itemTypeIdOrStoryType,
        quantity,
        storyDescriptionOrNull,
        kind,
        name,
      }),
    ),
  );
  const face = (index: number) => refs[index]!['rawFace'] as number;
  return (
    isDeepStrictEqual(
      (property['armorBundle'] as JsonObject)['qualityRecommendation'],
      recommendArmorQuality(face(0)),
    ) &&
    isDeepStrictEqual(
      (property['weapon'] as JsonObject)['qualityRecommendation'],
      recommendStartingWeaponQuality(face(1)),
    ) &&
    isDeepStrictEqual(
      (property['moneyRecommendation'] as JsonObject)['wealthRecommendation'],
      recommendStartingWealth(face(2), canonicalStartingMoneyCatalog()),
    ) &&
    positions.every((position, index) =>
      isDeepStrictEqual(position.qualityRecommendation, recommendPositionQuality(face(3 + index))),
    )
  );
}

/** The export derives all physical rolls from one dice mode and every property reference from
 * its owning operation. The shared archive validator also checks receipt IDs, requests and faces. */
function importReceiptsMatch(document: JsonObject): boolean {
  const rolls = document['creationRandomReceipts'] as readonly JsonObject[];
  const mechanics = characterCreationMechanics(document['mechanicsSnapshot'] as JsonObject);
  const property = mechanics['property'] as JsonObject;
  const refs = property['propertyRollReceipts'] as readonly JsonObject[];
  const manufacturing = mechanics['manufacturingReceipts'] as readonly JsonObject[];
  const rollKinds = new Map(rolls.map((r) => [r['rollReceiptId'], r['kind']]));
  return (
    rolls.every((r) => r['diceInputMode'] === rolls[0]?.['diceInputMode']) &&
    refs.every(
      (r) => rollKinds.get(r['rollReceiptId']) === propertyReceiptKinds[r['block'] as string],
    ) &&
    importPropertyMatches(property, refs) &&
    new Set(manufacturing.map((r) => r['receiptId'])).size === manufacturing.length &&
    new Set(manufacturing.map((r) => r['variable'])).size === manufacturing.length &&
    manufacturing.every(
      (r) =>
        r['requestId'] === manufacturing[0]?.['requestId'] &&
        r['submitCommandId'] === manufacturing[0]?.['submitCommandId'],
    )
  );
}

function schemaResult(
  document: JsonObject,
  baseline: LocalCharacterExportBaseline | null,
): GmImportCheck {
  const kind = document['sourceKind'];
  if (
    document['format'] !== 'SYMBIOSIS_CHARACTER_EXPORT' ||
    document['schemaVersion'] !== 1 ||
    !(
      (kind === 'LOCAL_FINAL' && document['ownerContext'] === 'PLAYER_LOCAL') ||
      (kind === 'COMPLETED_CAMPAIGN_COPY' && document['ownerContext'] === 'GM_ARCHIVE_EXPORT')
    )
  )
    return checks.schema.format;
  if (baseline === null) return checks.schema.noBaseline;
  try {
    validateCharacterExportProjection(document, baseline, kind);
    return importReceiptsMatch(document) ? checks.schema.valid : checks.schema.projection;
  } catch {
    return checks.schema.projection;
  }
}

/** The callback reads only the signed destination campaign. Write-time callers repeat the
 * collision check inside their transaction after handling a known exact import receipt. */
export function validateGmImportDocument(
  fileText: string,
  current: LocalCharacterExportBaseline,
  hasSourceCollision: (sourceUuid: string) => boolean,
): GmImportDocumentResult {
  const document = parseDocument(fileText);
  if (document === null) return unreadable(checks.schema.json);
  const version = document['schemaVersion'];
  const declaredSchemaVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : null;
  const declaredBaselineVersion = textOrNull(document['baselineVersion']);
  const baseline =
    declaredBaselineVersion !== null &&
    (declaredBaselineVersion === current.baselineVersion ||
      isApprovedBaselineLineagePair(declaredBaselineVersion, current.baselineVersion))
      ? resolveStoredLocalCharacterExportBaseline(current, declaredBaselineVersion)
      : null;
  const { checksum: declaredChecksum, ...body } = document;
  const checksum = textOrNull(declaredChecksum);
  let checksumResult = checks.checksum.invalid;
  try {
    if (checksum !== null && postSaveSha256(canonicalPostSaveJson(body)) === checksum)
      checksumResult = checks.checksum.valid;
  } catch {
    // A JSON tree too deeply nested to canonicalize cannot be verified.
  }
  const sourceUuid = textOrNull(document['sourceUuid']);
  const sourceUuidCollision = sourceUuid === null ? null : hasSourceCollision(sourceUuid);
  const results = {
    schema: schemaResult(document, baseline),
    baseline: baseline === null ? checks.baseline.invalid : checks.baseline.valid,
    checksum: checksumResult,
    provenance:
      baseline === null
        ? checks.provenance.unavailable
        : matchesCharacterExportProvenance(document, baseline)
          ? checks.provenance.valid
          : checks.provenance.invalid,
    sourceUuidCollision:
      sourceUuidCollision === null
        ? checks.sourceUuidCollision.unavailable
        : sourceUuidCollision
          ? checks.sourceUuidCollision.conflict
          : checks.sourceUuidCollision.clear,
  };
  const compatible = GM_IMPORT_CHECK_KEYS.every((key) => results[key].status === 'PASS');
  const report: GmImportReport = {
    validationStatus: compatible ? 'COMPATIBLE' : 'INCOMPATIBLE',
    declaredSchemaVersion,
    declaredBaselineVersion,
    checksum,
    sourceUuid,
    sourceUuidCollision,
    checks: results,
  };
  if (!compatible || sourceUuid === null || checksum === null || declaredBaselineVersion === null)
    return { validationStatus: 'INCOMPATIBLE', report };
  return {
    validationStatus: 'COMPATIBLE',
    report,
    document,
    fileText,
    checksum,
    sourceUuid,
    sourceSnapshotId: document['sourceSnapshotId'] as string,
    baselineVersion: declaredBaselineVersion,
    name: (document['metadata'] as JsonObject)['name'] as string,
  };
}

export function validateGmImportBytes(
  bytes: Uint8Array,
  baseline: LocalCharacterExportBaseline,
  hasSourceCollision: (sourceUuid: string) => boolean,
): GmImportDocumentResult {
  let text: string;
  try {
    // Keep an optional UTF-8 signature in fileText for exact payload identity and replay.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return unreadable(checks.schema.encoding);
  }
  return validateGmImportDocument(text, baseline, hasSourceCollision);
}
