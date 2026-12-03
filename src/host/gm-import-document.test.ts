import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GM_IMPORT_CHECK_KEYS, gmImportReportValue } from '@shared/gm-import-report.js';
import type { JsonObject } from '@shared/wire-protocol.js';
import {
  createCreationFinalizationSetup,
  creationFinalSaveRequest,
  creationPropertySummaryRequest,
} from '../../tests/fixtures/creation-finalization-stage.js';
import { bootstrapDeviceIdentity, openPersistenceDatabase } from '../persistence/index.js';
import { commitCampaignCheckpoint } from '../persistence/store.js';
import { BASELINE_LINEAGE_SEALS } from './baseline-lineage-seals.js';
import { commitCreationFinalization } from './creation-finalization.js';
import { validateGmImportBytes, validateGmImportDocument } from './gm-import-document.js';
import {
  commitArchivedCharacterExport,
  createArchivedCharacterExportContext,
  projectArchivedCharacterExport,
  validateArchivedLocalExportDocument,
} from './local-character-archive-export.js';
import {
  canonicalPostSaveJson,
  deriveLocalFinalExport,
  loadLocalCharacterExportBaseline,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';

let baseline: LocalCharacterExportBaseline,
  localText: string,
  historicalText: string,
  archiveText: string;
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
    database
      .prepare(
        "INSERT INTO campaign (campaign_id,lifecycle_state,payload_json) VALUES (?, 'IMMUTABLE_ARCHIVE', '{}')",
      )
      .run(authority.campaignId);
    database
      .prepare(
        "INSERT INTO campaign_character_copy (campaign_character_id,campaign_id,source_uuid,lifecycle_state,payload_json) VALUES (?,?,?,'ARCHIVED',?)",
      )
      .run(
        authority.campaignCharacterId,
        authority.campaignId,
        document['sourceUuid'],
        JSON.stringify({
          kind: 'COMPLETED_CHARACTER_EXPORT_SNAPSHOT',
          schemaVersion: 1,
          exportDocument: document,
        }),
      );
    commitCampaignCheckpoint(database, authority.campaignId, () => undefined);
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
    localText = exportAt(baseline);
    historicalText = exportAt(
      resolveStoredLocalCharacterExportBaseline(
        baseline,
        BASELINE_LINEAGE_SEALS.historicalBaselineVersion,
      ),
    );
    archiveText = archivedDownload(JSON.parse(localText) as JsonObject);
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
  const changed = altered(file, (body) =>
    change((body['mechanicsSnapshot'] as { property: PropertyFixture }).property),
  );
  const result = validateGmImportDocument(changed, baseline, available);
  expect(result).toMatchObject({
    validationStatus: 'INCOMPATIBLE',
    report: { checks: { schema: { status: 'FAIL' }, checksum: { status: 'PASS' } } },
  });
  expect(result).not.toHaveProperty('document');
}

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
