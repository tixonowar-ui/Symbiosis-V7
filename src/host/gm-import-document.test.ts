import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AdmissionMechanicalSheetV1,
  AdmissionReviewDraft,
} from '@shared/campaign-admission.js';
import { completeAdmissionReviewInputs } from '@shared/campaign-admission-codec.js';
import { GM_IMPORT_CHECK_KEYS, gmImportReportValue } from '@shared/gm-import-report.js';
import type { JsonObject } from '@shared/wire-protocol.js';
import {
  createCreationFinalizationSetup,
  creationFinalSaveRequest,
  creationPropertySummaryRequest,
} from '../../tests/fixtures/creation-finalization-stage.js';
import {
  bootstrapDeviceIdentity,
  loadDeviceId,
  openPersistenceDatabase,
} from '../persistence/index.js';
import { seedLegacyArchive } from '../../tests/fixtures/legacy-archive.js';
import { BASELINE_LINEAGE_SEALS } from './baseline-lineage-seals.js';
import {
  deriveAdmissionSourceProperties,
  initialAdmissionInventoryReview,
} from './campaign-admission-inventory.js';
import { archivedStartingSkills } from './campaign-admission-mechanics.js';
import {
  deriveAdmissionFullCopyDiff,
  deriveImportedFullCopyDiff,
} from './campaign-admission-proposal.js';
import { initialInputs } from './campaign-admission-review.js';
import {
  admissionStagedWeaponDecision,
  admissionUnresolvedWeapons,
  deriveAdmissionWeaponResolution,
} from './campaign-admission-weapon.js';
import { commitCreationFinalization } from './creation-finalization.js';
import { loadCreationWizardCheckpoint } from './creation-set-decide.js';
import {
  prepareOwnedFinalAdmissionCandidate,
  validateFinalAdmissionReviewSource,
  type ValidatedFinalAdmissionReviewSource,
} from './device-admission-candidate.js';
import { canonicalFiveStartingPositionsCatalog } from './five-starting-positions-catalog.js';
import { validateGmImportBytes, validateGmImportDocument } from './gm-import-document.js';
import {
  commitArchivedCharacterExport,
  createArchivedCharacterExportContext,
  createCompletedCampaignMechanicsSnapshot,
  projectArchivedCharacterExport,
  validateArchivedLocalExportDocument,
  validateCharacterExportProjection,
} from './local-character-archive-export.js';
import {
  canonicalPostSaveJson,
  deriveLocalFinalExport,
  loadLocalCharacterExportBaseline,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { loadNetworkApplicationConfig } from './network-application-config.js';
import { canonicalWeaponProfileCatalog } from './weapon-profile-catalog.js';

let baseline: LocalCharacterExportBaseline,
  localText: string,
  historicalText: string,
  archiveText: string,
  source: ValidatedFinalAdmissionReviewSource,
  historicalSource: ValidatedFinalAdmissionReviewSource;
const available = () => false;
function archivedDownload(document: JsonObject): string {
  const database = openPersistenceDatabase(':memory:');
  const authority = {
    campaignId: 'old-campaign',
    campaignCharacterId: 'old-copy',
    masterAuthorityRevision: 7,
  };
  try {
    bootstrapDeviceIdentity(database);
    seedLegacyArchive(
      database,
      authority.campaignId,
      authority.campaignCharacterId,
      document['sourceUuid'],
      document,
    );
    const deps = { database, baseline, readAuthority: () => authority };
    const head = createArchivedCharacterExportContext(deps);
    const payload = projectArchivedCharacterExport(deps, head).roleFilteredPayload;
    const receipt = commitArchivedCharacterExport(
      deps,
      {
        messageType: 'command.request',
        protocolVersion: 1,
        role: 'gm',
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CHAR-EXPORT',
        commandId: 'download',
        expectedRevisions: {
          stateRevision: head.stateRevision,
          projectionRevision: head.projectionRevision,
          actorVisibilityRevision: head.actorVisibilityRevision,
        },
        payload: {
          stage: 'LOCAL_CHARACTER_POST_SAVE',
          variant: 'EXPORT',
          sourceFormId: 'APP-010',
          postSaveScopeId: head.scope.scopeId,
          sourceBindingHash: payload['sourceBindingHash'] as string,
          sourceEntityId: authority.campaignCharacterId,
          expectedMetadataRevisionOrNull: 0,
        },
      },
      'download-receipt',
    ).command.receipt;
    return ((receipt['result'] as JsonObject)['downloadOrNull'] as JsonObject)[
      'contentText'
    ] as string;
  } finally {
    database.close();
  }
}

beforeAll(async () => {
  baseline = await loadLocalCharacterExportBaseline(process.cwd());
  const p = await createCreationFinalizationSetup({
    prefix: 'import-file',
    raceChoice: 'FREE',
    diceInputMode: 'MANUAL',
  });
  try {
    const summary = commitCreationFinalization(
      p.setup.database,
      creationPropertySummaryRequest(p.current, 'summary'),
      'summary-receipt',
      p.dependencies,
    );
    const final = commitCreationFinalization(
      p.setup.database,
      creationFinalSaveRequest(summary, 'final'),
      'final-receipt',
      p.dependencies,
    );
    const exportAt = (source: LocalCharacterExportBaseline) =>
      deriveLocalFinalExport(
        final,
        { name: 'Персонаж', description: 'Кавычки " и двоеточие :', artAssetKeyOrLocalFile: null },
        0,
        {
          ownerContext: 'PLAYER_LOCAL',
          sourceKind: 'LOCAL_FINAL',
          originFormId: 'CHR-040',
          returnFormId: 'CHR-040',
          activeLocalOwnerIdOrNull: 'original-owner',
          masterAuthorityRevisionOrNull: null,
        },
        source,
      ).contentText;
    const historical = resolveStoredLocalCharacterExportBaseline(
      baseline,
      BASELINE_LINEAGE_SEALS.historicalBaselineVersion,
    );
    localText = exportAt(baseline);
    historicalText = exportAt(historical);
    archiveText = archivedDownload(JSON.parse(localText) as JsonObject);

    // Admission replays the original identity at revision zero, including the owner's metadata.
    const { database, catalog } = p.setup;
    const owner = loadDeviceId(database);
    const { maxWitnessBytes } = (await loadNetworkApplicationConfig(process.cwd())).transfer;
    const candidateAt = (stored: LocalCharacterExportBaseline) => {
      const candidate = prepareOwnedFinalAdmissionCandidate(
        {
          database,
          symbiontCatalog: catalog,
          baseline: stored,
          loadCheckpoint: (id) =>
            loadCreationWizardCheckpoint(database, id, catalog.skillStage, catalog),
          resumeForm: (checkpoint) => checkpoint.nextStageEnvelope.formId,
        },
        owner,
        final.localCharacter.localCharacterId,
        { maxWitnessBytes },
      );
      return validateFinalAdmissionReviewSource(
        candidate.canonicalWitnessText,
        owner,
        candidate.descriptor,
        candidate.exportDocument,
        baseline,
        { maxWitnessBytes },
      );
    };
    source = candidateAt(baseline);
    historicalSource = candidateAt(historical);
  } finally {
    p.setup.database.close();
  }
});

function altered(file: string, change: (body: Record<string, unknown>) => void): string {
  const body = JSON.parse(file) as Record<string, unknown>;
  delete body['checksum'];
  change(body);
  return canonicalPostSaveJson({ ...body, checksum: postSaveSha256(canonicalPostSaveJson(body)) });
}

function approvedSheet(
  source: ValidatedFinalAdmissionReviewSource,
  empty = false,
): AdmissionMechanicalSheetV1 {
  const properties = deriveAdmissionSourceProperties(source);
  const identities = properties.map((p) => ({
    reviewItemId: randomUUID(),
    sourceEntryIdOrNull: p.sourceEntryId,
  }));
  const inventoryReview = initialAdmissionInventoryReview(properties, identities);
  const weapon = properties.find((p) => p.weaponRequestOrNull !== null)!;
  const weaponReviewInput = { kind: 'VALIDATED_REQUEST' as const, ...weapon.weaponRequestOrNull! };
  const reviewCopyId = randomUUID();
  const decision = admissionStagedWeaponDecision(
    randomUUID(),
    deriveAdmissionWeaponResolution(
      source,
      canonicalWeaponProfileCatalog(),
      identities,
      { inventoryReview },
      {
        weaponReviewInput,
        decision: 'APPROVE',
        overrideProfileOrNull: null,
        reasonOrNull: null,
      },
    ),
  );
  const granted = { reviewItemId: randomUUID(), sourceEntryIdOrNull: null };
  const draft: AdmissionReviewDraft = {
    statAdjustments: { S: 1, D: 0, M: 0, Z: 0, I: 0, W: 2, C: 0 },
    startingSkills: { entries: [] },
    massReview: {
      decision: 'APPROVED',
      massKg:
        source.checkpoint.finalizationStage!.finalMechanicsSnapshotOrNull!.identity.massKg + 1,
    },
    moneyReview: { status: 'FINAL', amountOrNull: empty ? 0 : 42 },
    weaponDecisionRefs: [{ ...weaponReviewInput, decisionReceiptId: decision.receiptId }],
    groupAssignment: { kind: 'START' },
    locationAssignment: { location: 'Лагерь', subLocationOrNull: null },
    inventoryReview: {
      status: 'FINAL',
      unresolvedSourceEntryIds: [],
      entries: empty
        ? []
        : [
            {
              ...inventoryReview.entries.find(
                (e) => e.sourceEntryIdOrNull === weapon.sourceEntryId,
              )!,
              weaponDecisionReceiptIdOrNull: decision.receiptId,
            },
            {
              ...granted,
              item: {
                kind: 'CUSTOM_ITEM',
                name: 'Предмет',
                description: '',
                statBonusOrNull: { statCode: 'S', positiveIntegerBonus: 3 },
              },
              quantity: 2,
              qualityLabel: 'Обычное',
              weaponDecisionReceiptIdOrNull: null,
            },
          ],
    },
  };
  const diff = deriveAdmissionFullCopyDiff(
    {
      source,
      reviewCopyId,
      campaignCharacterIdOrNull: randomUUID(),
      identities: empty ? identities : [...identities, granted],
      decisions: [{ ...decision, reviewCopyId }],
      draft,
    },
    baseline,
    canonicalFiveStartingPositionsCatalog(),
  );
  expect(diff.blockers).toEqual([]);
  expect(diff.afterSheet.skills.maxSlots).toBe(diff.beforeSheet.skills.maxSlots);
  expect(diff.afterSheet.stats.skillStageStats.W).toBe(
    diff.beforeSheet.stats.skillStageStats.W + 2,
  );
  expect(diff.afterSheet.stats.skillStageStats.S).toBe(
    diff.beforeSheet.stats.skillStageStats.S + 1,
  );
  return diff.afterSheet;
}

/** Reuse the GM export envelope. Only the nested mechanics change under ADR 0103. */
function completedFile(
  sheet: AdmissionMechanicalSheetV1,
  local = source.candidate.exportDocument,
): string {
  return altered(archivedDownload(local), (body) => {
    body['mechanicsSnapshot'] = createCompletedCampaignMechanicsSnapshot(local, sheet, baseline);
  });
}

/** Pure admission boundary. The real archive proof is checked separately by the host. */
function archivedReview(sheet: AdmissionMechanicalSheetV1) {
  const text = completedFile(sheet) + '\n';
  const exportDocument = JSON.parse(text) as JsonObject;
  const descriptor = {
    ...source.candidate.descriptor,
    sourceUuid: exportDocument['sourceUuid'] as string,
    sourceSnapshotId: exportDocument['sourceSnapshotId'] as string,
    sourceChecksum: (exportDocument['provenance'] as JsonObject)['sourceChecksum'] as string,
    exportChecksum: exportDocument['checksum'] as string,
    exportBytesSha256: postSaveSha256(text),
  };
  const archived = {
    candidate: { descriptor, exportDocument },
    checkpoint: source.checkpoint,
    completedSheet: sheet,
  };
  const properties = deriveAdmissionSourceProperties(archived);
  const identities = properties.map(({ sourceEntryId }) => ({
    reviewItemId: randomUUID(),
    sourceEntryIdOrNull: sourceEntryId,
  }));
  const inputs = initialInputs(archived, identities);
  const draft = completeAdmissionReviewInputs({
    ...inputs,
    groupAssignmentOrNull: { kind: 'START' },
    locationAssignmentOrNull: { location: 'Пристань', subLocationOrNull: null },
  });
  const campaignCharacterIdOrNull = randomUUID();
  const publish = (next: AdmissionReviewDraft) =>
    deriveImportedFullCopyDiff(
      { source: archived, campaignCharacterIdOrNull, identities, decisions: [], draft: next },
      baseline,
      canonicalFiveStartingPositionsCatalog(),
    );
  return { archived, properties, identities, inputs, draft, publish };
}

describe('admission from a completed campaign sheet', () => {
  it('keeps the approved source separate from new decisions, addresses and assignments', () => {
    const sheet = approvedSheet(source);
    const saved = structuredClone(sheet);
    const { archived, properties, identities, inputs, draft, publish } = archivedReview(sheet);
    expect(deriveAdmissionSourceProperties(archived)).toEqual(properties);
    expect(properties).toHaveLength(2);
    expect(inputs).toMatchObject({
      statAdjustments: sheet.stats.permanentGmAdjustments,
      massReview: { massKg: sheet.identity.massKg, decision: 'PENDING_MASTER_APPROVAL' },
      moneyReview: { status: 'PENDING', amountOrNull: null },
      inventoryReview: {
        status: 'PENDING',
        unresolvedSourceEntryIds: properties.map((p) => p.sourceEntryId),
      },
      weaponDecisionRefs: [],
      groupAssignmentOrNull: null,
      locationAssignmentOrNull: null,
    });
    expect(admissionUnresolvedWeapons(properties, inputs.inventoryReview, [])).toEqual({
      requestIds: [],
      reviewItemIds: [],
    });
    const prior = deriveAdmissionSourceProperties(source).find(
      (p) => p.weaponRequestOrNull !== null,
    )!;
    expect(() =>
      deriveAdmissionWeaponResolution(
        archived,
        canonicalWeaponProfileCatalog(),
        identities,
        inputs,
        {
          weaponReviewInput: { kind: 'VALIDATED_REQUEST', ...prior.weaponRequestOrNull! },
          decision: 'APPROVE',
          overrideProfileOrNull: null,
          reasonOrNull: null,
        },
      ),
    ).toThrow(/unknown or changed validated source request/);
    const pending = publish(draft);
    expect(pending.sourceUuid).toBe(archived.candidate.descriptor.sourceUuid);
    expect(pending.sourceSnapshotChecksum).toBe(archived.candidate.descriptor.sourceChecksum);
    expect(pending.blockers.map((b) => b.kind)).toContain('MASS_PENDING');
    expect(pending.beforeSheet).toEqual({
      ...sheet,
      inventoryReview: {
        ...sheet.inventoryReview,
        entries: sheet.inventoryReview.entries.map((entry, i) => ({
          ...entry,
          ...identities[i],
          weaponDecisionReceiptIdOrNull: null,
        })),
      },
      groupAssignmentOrNull: null,
      locationAssignmentOrNull: null,
    });
    const retained = publish({
      ...draft,
      massReview: sheet.massReview,
      moneyReview: sheet.moneyReview,
      inventoryReview: { ...draft.inventoryReview, status: 'FINAL', unresolvedSourceEntryIds: [] },
    });
    expect(retained.blockers).toEqual([]);
    expect(retained.changes.map((c) => c.section)).toEqual(['GROUP_LOCATION', 'GROUP_LOCATION']);
    expect(retained.afterSheet.inventoryReview).toEqual(retained.beforeSheet.inventoryReview);
    const changed = publish({
      ...draft,
      statAdjustments: { ...draft.statAdjustments, W: 0 },
      massReview: sheet.massReview,
      moneyReview: { status: 'FINAL', amountOrNull: 0 },
      inventoryReview: { entries: [], status: 'FINAL', unresolvedSourceEntryIds: [] },
    });
    expect(changed.beforeSheet).toEqual(pending.beforeSheet);
    expect(changed.afterSheet.trainingSlotLedger).toEqual(sheet.trainingSlotLedger);
    expect(changed.afterSheet.stats.backpackItemAdjustments.S).toBe(0);
    expect(changed.afterSheet.stats.permanentGmAdjustments.S).toBe(1);
    expect(changed.changes).toContainEqual({
      section: 'MONEY',
      fieldPath: '/moneyReview/amountOrNull',
      beforeValue: 42,
      afterValue: 0,
    });
    const wire = JSON.stringify([inputs, pending, retained, changed]);
    expect(wire).not.toContain('Лагерь');
    for (const entry of sheet.inventoryReview.entries)
      for (const id of [
        entry.reviewItemId,
        entry.sourceEntryIdOrNull,
        entry.weaponDecisionReceiptIdOrNull,
      ])
        if (id !== null) expect(wire).not.toContain(id);
    expect(sheet).toEqual(saved);
  });

  it('keeps a zero balance and no property, and rejects a missing or misbound archive sheet', () => {
    const sheet = approvedSheet(source, true);
    const { archived, properties, identities, draft, publish } = archivedReview(sheet);
    expect(properties).toEqual([]);
    expect(publish(draft).beforeSheet).toMatchObject({
      moneyReview: { status: 'FINAL', amountOrNull: 0 },
      inventoryReview: { status: 'FINAL', entries: [], unresolvedSourceEntryIds: [] },
    });
    expect(() => initialInputs({ ...source, candidate: archived.candidate }, identities)).toThrow(
      /completed source sheet/,
    );
    expect(() => initialInputs({ ...source, completedSheet: sheet }, identities)).toThrow(
      /completed source sheet/,
    );
    const alteredReview = archivedReview({
      ...sheet,
      runtime: {
        ...sheet.runtime,
        maxHp: sheet.runtime.maxHp + 1,
        currentHp: sheet.runtime.currentHp + 1,
      },
    });
    expect(() => alteredReview.publish(alteredReview.draft)).toThrow(/archived mechanics/);
  });

  it('recovers the paid GROSS selection without charging for the permanent grant', () => {
    const gross = {
      skillKey: 'GROSS',
      source: 'SELECTED' as const,
      label: baseline.skillCatalog.skillLabels.find((s) => s.skillId === 'GROSS')!.skillLabel,
      bonus: 4,
      slotCost: 1,
    };
    expect(archivedStartingSkills([gross]).entries).toEqual([
      { skillKey: 'GROSS', targetBonus: 1 },
    ]);
    expect(
      archivedStartingSkills([{ ...gross, source: 'SYMBIONT_PERMANENT', slotCost: 0 }]).entries,
    ).toEqual([]);
    expect(() => archivedStartingSkills([{ ...gross, bonus: 6, slotCost: 6 }])).toThrow(
      /archived skill cost/,
    );
  });
});

interface PropertyFixture {
  armorBundle: { qualityRecommendation: { rawFace: number; label: string } };
  weapon: PropertyFixture['armorBundle'];
  moneyRecommendation: {
    wealthRecommendation: PropertyFixture['armorBundle']['qualityRecommendation'];
  };
  fivePositions: (PropertyFixture['armorBundle'] & {
    itemTypeIdOrStoryType: string;
    kind: 'STORY' | 'CATALOGUE';
    name: string;
    storyDescriptionOrNull: string | null;
  })[];
}

function expectRejectedProperty(file: string, change: (property: PropertyFixture) => void) {
  const changed = altered(file, (body) => {
    const snapshot = body['mechanicsSnapshot'] as
      { property: PropertyFixture } | { creation: { property: PropertyFixture } };
    change(('creation' in snapshot ? snapshot.creation : snapshot).property);
  });
  expectRejectedSchema(changed);
}

function expectRejectedSchema(changed: string) {
  const result = validateGmImportDocument(changed, baseline, available);
  expect(result).toMatchObject({
    validationStatus: 'INCOMPATIBLE',
    report: { checks: { schema: { status: 'FAIL' }, checksum: { status: 'PASS' } } },
  });
  expect(result).not.toHaveProperty('document');
}

describe('completed campaign mechanics in GM export v1', () => {
  it('preserves the approved copy separately from the original creation and physical rolls', () => {
    const sheet = approvedSheet(source);
    const file = completedFile(sheet);
    const doc = JSON.parse(file) as JsonObject;
    validateCharacterExportProjection(doc, baseline, 'COMPLETED_CAMPAIGN_COPY');
    expect(validateGmImportDocument(file, baseline, available)).toMatchObject({
      validationStatus: 'COMPATIBLE',
      document: doc,
      sourceUuid: 'old-copy',
    });
    const {
      inventoryReview,
      massReview,
      moneyReview,
      groupAssignmentOrNull,
      locationAssignmentOrNull,
      ...core
    } = sheet;
    expect(groupAssignmentOrNull).toEqual({ kind: 'START' });
    expect(locationAssignmentOrNull?.location).toBe('Лагерь');
    expect(core.stats.permanentGmAdjustments.S).toBe(1);
    expect(core.stats.backpackItemAdjustments.S).toBe(6);
    expect(inventoryReview.entries[0]!.weaponProfileOrNull).not.toBeNull();
    expect(doc['mechanicsSnapshot']).toEqual({
      kind: 'COMPLETED_CAMPAIGN_COPY',
      creation: source.candidate.exportDocument['mechanicsSnapshot'],
      final: {
        core,
        massReview,
        moneyReview,
        inventoryReview: {
          status: 'FINAL',
          entries: inventoryReview.entries.map(
            ({ item, quantity, qualityLabel, weaponProfileOrNull, equipmentState }) => ({
              item,
              quantity,
              qualityLabel,
              weaponProfileOrNull,
              equipmentState,
            }),
          ),
        },
      },
    });
    expect(doc['creationRandomReceipts']).toEqual(
      source.candidate.exportDocument['creationRandomReceipts'],
    );
    expect(file).not.toMatch(
      /Лагерь|groupAssignmentOrNull|locationAssignmentOrNull|reviewItemId|sourceEntryIdOrNull|weaponDecisionReceiptIdOrNull|unresolvedSourceEntryIds|instanceId|profileId|privateReplayWitness/,
    );
    for (const entry of inventoryReview.entries)
      for (const id of [
        entry.reviewItemId,
        entry.sourceEntryIdOrNull,
        entry.weaponDecisionReceiptIdOrNull,
      ])
        if (id !== null) expect(file).not.toContain(id);
    expect(() => validateArchivedLocalExportDocument(doc, baseline)).toThrow();
    expect(() => createCompletedCampaignMechanicsSnapshot(doc, sheet, baseline)).toThrow();
    expectRejectedSchema(
      altered(canonicalPostSaveJson(source.candidate.exportDocument), (body) => {
        body['mechanicsSnapshot'] = doc['mechanicsSnapshot'];
      }),
    );
    expectRejectedProperty(file, (p) => {
      p.moneyRecommendation.wealthRecommendation.label += ' другое';
    });
  });

  it('retains the original historical baseline with approved zero money and an empty inventory', () => {
    const file = completedFile(
      approvedSheet(historicalSource, true),
      historicalSource.candidate.exportDocument,
    );
    const doc = JSON.parse(file) as JsonObject;
    const stored = resolveStoredLocalCharacterExportBaseline(
      baseline,
      BASELINE_LINEAGE_SEALS.historicalBaselineVersion,
    );
    validateCharacterExportProjection(doc, stored, 'COMPLETED_CAMPAIGN_COPY');
    expect(() =>
      validateCharacterExportProjection(doc, baseline, 'COMPLETED_CAMPAIGN_COPY'),
    ).toThrow();
    expect(validateGmImportDocument(file, baseline, available)).toMatchObject({
      validationStatus: 'COMPATIBLE',
      baselineVersion: stored.baselineVersion,
      document: {
        mechanicsSnapshot: {
          final: {
            moneyReview: { status: 'FINAL', amountOrNull: 0 },
            inventoryReview: { status: 'FINAL', entries: [] },
          },
        },
      },
    });
  });

  it('refuses unfinished decisions before discarding private review links', () => {
    const sheet = approvedSheet(source);
    const incomplete: AdmissionMechanicalSheetV1[] = [
      { ...sheet, massReview: { ...sheet.massReview, decision: 'PENDING_MASTER_APPROVAL' } },
      { ...sheet, moneyReview: { status: 'PENDING', amountOrNull: null } },
      { ...sheet, inventoryReview: { ...sheet.inventoryReview, status: 'PENDING' } },
      {
        ...sheet,
        inventoryReview: {
          ...sheet.inventoryReview,
          unresolvedSourceEntryIds: [sheet.inventoryReview.entries[0]!.sourceEntryIdOrNull!],
        },
      },
    ];
    for (const changed of incomplete)
      expect(() =>
        createCompletedCampaignMechanicsSnapshot(
          source.candidate.exportDocument,
          changed,
          baseline,
        ),
      ).toThrow();
    expect(() =>
      createCompletedCampaignMechanicsSnapshot(
        { ...source.candidate.exportDocument, checksum: '0'.repeat(64) },
        sheet,
        baseline,
      ),
    ).toThrow();
  });

  it('rejects recomputed checksums over private, recursive or inconsistent mechanics', () => {
    const file = completedFile(approvedSheet(source));
    type Snapshot = {
      kind: string;
      creation: {
        skillStageStats: { S: number };
        property: { propertyRollReceipts: { rollReceiptId: string }[] };
      };
      final: {
        core: {
          identity: { name: string };
          runtime: { currentHp: number };
          skills: { maxSlots: number; remainingSlots: number };
          stats: { acceptedBase: { S: number }; permanentGmAdjustments: { S: number } };
        };
        massReview: { massKg: number };
        moneyReview: { amountOrNull: number };
        inventoryReview: {
          status: string;
          entries: {
            item: Record<string, unknown>;
            quantity: number;
            qualityLabel: string;
            weaponProfileOrNull: Record<string, unknown> | null;
          }[];
        };
      };
    };
    const mutations: ((s: Snapshot) => void)[] = [
      (s) => {
        s.kind = 'LOCAL_FINAL';
      },
      (s) => {
        Object.assign(s, { creation: structuredClone(s) });
      },
      (s) => {
        s.creation.property.propertyRollReceipts[0]!.rollReceiptId = 'foreign';
      },
      (s) => {
        s.creation.skillStageStats.S += 1;
      },
      (s) => {
        s.final.core.stats.acceptedBase.S += 1;
      },
      (s) => {
        s.final.core.stats.permanentGmAdjustments.S += 1;
      },
      (s) => {
        // This would fit the corrected Wisdom and the internal sheet totals, but not the original pool.
        s.final.core.skills.maxSlots += 1;
        s.final.core.skills.remainingSlots += 1;
      },
      (s) => {
        Object.assign(s.final, { groupAssignmentOrNull: { kind: 'START' } });
      },
      (s) => {
        Object.assign(s.final.core, { privateReplayWitness: 'private' });
      },
      (s) => {
        s.final.core.identity.name += ' другой';
      },
      (s) => {
        s.final.core.runtime.currentHp = 0;
      },
      (s) => {
        s.final.massReview.massKg += 1;
      },
      (s) => {
        s.final.moneyReview.amountOrNull = -1;
      },
      (s) => {
        s.final.inventoryReview.status = 'PENDING';
      },
      (s) => {
        Object.assign(s.final.inventoryReview.entries[0]!, { reviewItemId: randomUUID() });
      },
      (s) => {
        s.final.inventoryReview.entries[0]!.weaponProfileOrNull = null;
      },
      (s) => {
        s.final.inventoryReview.entries[0]!.weaponProfileOrNull!['weaponTypeId'] = 'ITM-WPN-003';
      },
      (s) => {
        s.final.inventoryReview.entries[0]!.weaponProfileOrNull!['profileId'] = randomUUID();
      },
      (s) => {
        s.final.inventoryReview.entries[0]!.qualityLabel = 'Неизвестно';
      },
      (s) => {
        s.final.inventoryReview.entries[0]!.quantity = 0;
      },
      (s) => {
        s.final.inventoryReview.entries[1]!.quantity += 1;
      },
      (s) => {
        s.final.inventoryReview.entries[1]!.item['description'] = 'CORE-173';
      },
      (s) => {
        s.final.inventoryReview.entries[1]!.item = { kind: 'CATALOG', itemTypeId: 'RES-MAG-001' };
      },
    ];
    for (const mutate of mutations)
      expectRejectedSchema(altered(file, (body) => mutate(body['mechanicsSnapshot'] as Snapshot)));
  });
});

describe('read-only GM import compatibility', () => {
  it('accepts both real v1 downloads and keeps the original baseline and source identity', () => {
    for (const file of [localText, historicalText, archiveText]) {
      const doc = JSON.parse(file) as JsonObject;
      const lookup = vi.fn(available);
      const result = validateGmImportBytes(Buffer.from(file), baseline, lookup);
      expect(result).toMatchObject({
        validationStatus: 'COMPATIBLE',
        document: doc,
        fileText: file,
        name: 'Персонаж',
        sourceUuid: doc['sourceUuid'],
        baselineVersion: doc['baselineVersion'],
      });
      expect(lookup).toHaveBeenCalledExactlyOnceWith(doc['sourceUuid']);
      expect(gmImportReportValue(result.report)).toEqual(result.report);
      expect(GM_IMPORT_CHECK_KEYS.map((key) => result.report.checks[key].status)).toEqual(
        Array(5).fill('PASS'),
      );
    }
    const archive = JSON.parse(archiveText) as JsonObject;
    expect(archive['sourceUuid']).toBe('old-copy');
    expect((archive['provenance'] as JsonObject)['finalSaveReceiptId']).toBe('final-receipt');
    expect(() => validateArchivedLocalExportDocument(archive, baseline)).toThrow();
  });

  it('reports several independent faults together and never returns their document', () => {
    const body = JSON.parse(localText) as Record<string, unknown>;
    (body['mechanicsSnapshot'] as Record<string, unknown>)['privateTrace'] = ['GM-only'];
    (body['provenance'] as Record<string, unknown>)['sourceUuid'] = 'another-sheet';
    const rejected = validateGmImportDocument(JSON.stringify(body), baseline, () => true);
    expect(rejected).not.toHaveProperty('document');
    expect(rejected.report.validationStatus).toBe('INCOMPATIBLE');
    expect(GM_IMPORT_CHECK_KEYS.map((key) => rejected.report.checks[key].status)).toEqual([
      'FAIL',
      'PASS',
      'FAIL',
      'FAIL',
      'FAIL',
    ]);
    expect(gmImportReportValue(rejected.report)).toEqual(rejected.report);
    expect(JSON.stringify(rejected.report)).not.toContain('privateTrace');
  });

  it('checks all eight property recommendations against their own physical rolls in both downloads', () => {
    for (const file of [localText, archiveText]) {
      for (let index = 0; index < 8; index++) {
        expectRejectedProperty(file, (property) => {
          const recommendations = [
            property.armorBundle.qualityRecommendation,
            property.weapon.qualityRecommendation,
            property.moneyRecommendation.wealthRecommendation,
            ...property.fivePositions.map((p) => p.qualityRecommendation),
          ];
          const chosen = recommendations[index]!;
          chosen.rawFace = chosen.rawFace === 20 ? 19 : chosen.rawFace + 1;
        });
      }
      expectRejectedProperty(file, (property) => {
        property.moneyRecommendation.wealthRecommendation.label += ' другое';
      });
    }
  });

  it('checks the source catalogue and the public description policy for each exported position', () => {
    for (const file of [localText, archiveText]) {
      expectRejectedProperty(file, (property) => {
        property.fivePositions.find((p) => p.kind === 'STORY')!.storyDescriptionOrNull = null;
      });
      expectRejectedProperty(file, (property) => {
        property.fivePositions.find((p) => p.kind === 'STORY')!.storyDescriptionOrNull = 'CORE-173';
      });
      expectRejectedProperty(file, (property) => {
        property.fivePositions.find((p) => p.kind === 'CATALOGUE')!.storyDescriptionOrNull =
          'Чужое описание';
      });
      expectRejectedProperty(file, (property) => {
        const story = property.fivePositions.find((p) => p.kind === 'STORY')!;
        story.kind = 'CATALOGUE';
        story.storyDescriptionOrNull = null;
      });
      expectRejectedProperty(file, (property) => {
        property.fivePositions[0]!.name = 'Другой предмет';
      });
      expectRejectedProperty(file, (property) => {
        // This delivered resource has no inventory permission in the starting-position catalogue.
        property.fivePositions[0]!.itemTypeIdOrStoryType = 'RES-MAG-001';
      });
    }
  });

  it('rejects coherent checksums over invalid schema, lineage and receipt bindings', () => {
    const cases: readonly [string, string, (body: Record<string, unknown>) => void][] = [
      [
        localText,
        'schema',
        (d) => {
          d['ownerContext'] = 'GM_ARCHIVE_EXPORT';
        },
      ],
      [
        localText,
        'schema',
        (d) => {
          d['unexpected'] = 'extra';
        },
      ],
      [
        localText,
        'schema',
        (d) => {
          const rolls = d['creationRandomReceipts'] as Record<string, unknown>[];
          rolls.find((r) => r['kind'] === 'STARTING_MONEY')!['kind'] = 'SPECIES_ORIGIN';
        },
      ],
      [
        localText,
        'schema',
        (d) => {
          const rolls = d['creationRandomReceipts'] as Record<string, unknown>[];
          rolls[1]!['rollReceiptId'] = rolls[0]!['rollReceiptId'];
        },
      ],
      [
        localText,
        'baseline',
        (d) => {
          d['baselineVersion'] = 'sha256:' + '0'.repeat(64);
        },
      ],
      [
        localText,
        'provenance',
        (d) => {
          (d['provenance'] as Record<string, unknown>)['finalSaveReceiptId'] = 'another-final';
        },
      ],
      [
        archiveText,
        'provenance',
        (d) => {
          (d['provenance'] as Record<string, unknown>)['sourceChecksum'] = 'a'.repeat(64);
        },
      ],
      [
        archiveText,
        'schema',
        (d) => {
          (d['mechanicsSnapshot'] as Record<string, unknown>)['learnedNodeRefs'] = ['x'];
        },
      ],
    ];
    for (const [source, field, tamper] of cases) {
      const result = validateGmImportDocument(altered(source, tamper), baseline, available);
      expect(result).toMatchObject({
        validationStatus: 'INCOMPATIBLE',
        report: { checks: { [field]: { status: 'FAIL' }, checksum: { status: 'PASS' } } },
      });
      expect(result).not.toHaveProperty('document');
    }
  });

  it('preserves one optional UTF-8 signature and rejects invalid encoding, duplicate members and malformed JSON', () => {
    const file = '\uFEFF' + JSON.stringify(JSON.parse(localText), null, 2);
    expect(validateGmImportBytes(Buffer.from(file), baseline, available)).toMatchObject({
      validationStatus: 'COMPATIBLE',
      fileText: file,
    });
    const lookup = vi.fn(available);
    for (const bad of [
      Buffer.from([0xc3, 0x28]),
      Buffer.from('\uFEFF' + file),
      Buffer.from('[]'),
      Buffer.from('{'),
      Buffer.from(
        localText.replace('"schemaVersion":1', '"schemaVersion":2,"schema\\u0056ersion":1'),
      ),
    ]) {
      const result = validateGmImportBytes(bad, baseline, lookup);
      expect(gmImportReportValue(result.report)).toEqual(result.report);
      expect(result.validationStatus).toBe('INCOMPATIBLE');
      expect(GM_IMPORT_CHECK_KEYS.map((key) => result.report.checks[key].status)).toEqual([
        'FAIL',
        'NOT_CHECKED',
        'NOT_CHECKED',
        'NOT_CHECKED',
        'NOT_CHECKED',
      ]);
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('decodes only known report checks with a consistent overall decision', () => {
    const report = validateGmImportDocument(localText, baseline, () => true).report;
    expect(report.sourceUuidCollision).toBe(true);
    for (const malformed of [
      { ...report, validationStatus: 'COMPATIBLE' },
      { ...report, sourceUuidCollision: false },
      { ...report, hidden: true },
      {
        ...report,
        checks: { ...report.checks, schema: { status: 'FAIL', reason: 'arbitrary text' } },
      },
      { ...report, checks: { ...report.checks, provenance: undefined } },
    ])
      expect(() => gmImportReportValue(malformed)).toThrow();
  });
});
