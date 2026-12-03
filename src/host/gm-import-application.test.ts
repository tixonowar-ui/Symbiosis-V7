import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createCreationFinalizationSetup,
  creationFinalSaveRequest,
  creationPropertySummaryRequest,
} from '../../tests/fixtures/creation-finalization-stage.js';
import { createEnemyLibraryFixture } from '../../tests/fixtures/enemy-library.js';
import {
  readCampaignCreationCursor,
  readLocalGmProfile,
} from '../persistence/campaign-creation.js';
import { gmImportProjectionValue } from '../shared/gm-import.js';
import type { FormActionIntentV2Message } from '../shared/wire-v2-protocol.js';
import { createGmImportApplication, type GmImportPreview } from './gm-import-application.js';
import { commitCreationFinalization } from './creation-finalization.js';
import { loadEnemySourceCatalog } from './enemy-catalog.js';
import {
  deriveLocalFinalExport,
  loadLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { initializeNetworkInstallation } from './network-installation.js';

async function externalFinal(baseline: LocalCharacterExportBaseline) {
  const source = await createCreationFinalizationSetup({
    prefix: 'gm-import-command-gate',
    raceChoice: 'FREE',
    diceInputMode: 'MANUAL',
  });
  try {
    const { database } = source.setup;
    const summary = commitCreationFinalization(
      database,
      creationPropertySummaryRequest(source.current, 'summary'),
      'summary-receipt',
      source.dependencies,
    );
    const final = commitCreationFinalization(
      database,
      creationFinalSaveRequest(summary, 'save'),
      'save-receipt',
      source.dependencies,
    );
    return deriveLocalFinalExport(
      final,
      { name: 'Внешний персонаж', description: null, artAssetKeyOrLocalFile: null },
      0,
      {
        ownerContext: 'PLAYER_LOCAL',
        sourceKind: 'LOCAL_FINAL',
        originFormId: 'CHR-040',
        returnFormId: 'CHR-040',
        activeLocalOwnerIdOrNull: 'original-owner',
        masterAuthorityRevisionOrNull: null,
      },
      baseline,
    ).contentText;
  } finally {
    source.setup.database.close();
  }
}

it('keeps the file review private to its GM connection and only advertises or executes a safe commit', async () => {
  const baseline = await loadLocalCharacterExportBaseline(process.cwd());
  const site = createEnemyLibraryFixture(loadEnemySourceCatalog(process.cwd(), baseline), baseline);
  try {
    site.nav('ENM-001::CTA::013');
    const { scope, db } = site;
    initializeNetworkInstallation(db);
    const native = readCampaignCreationCursor(db, scope.gmLocalContextId);
    expect(native.formId).toBe('GM-001');
    const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
    const authority = { ...scope, ...profile, revisions: native.revisions };
    let safe = true;
    const connect = (preview: GmImportPreview) =>
      createGmImportApplication({
        db,
        baseline,
        preview,
        authority: () => authority,
        available: () => safe,
        panel: () => ({
          campaignStatus: 'PAUSED',
          characterPanelVariant: 'EMPTY_NO_CHARACTER',
          selectedCampaignCharacterIdOrNull: null,
          selectedCharacterOrNull: null,
          characters: [],
        }),
      });
    const owner = connect({});
    const nav = (
      sourceFormId: FormActionIntentV2Message['sourceFormId'],
      actionKey: FormActionIntentV2Message['actionKey'],
    ) =>
      owner.navigation({
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId,
        actionKey,
        expectedProjectionRevision:
          owner.project()?.revisions.projectionRevision ?? native.revisions.projectionRevision,
      });
    nav('GM-001', 'GM-001::CTA::001');
    nav('GM-002', 'GM-002::CTA::006');
    const picker = owner.project()!;
    const p = gmImportProjectionValue(picker.base.roleFilteredPayload);
    if (p.formId !== 'CHR-043') throw Error('Expected the signed picker');
    const file = {
      messageType: 'network.gm-import.file',
      protocolVersion: 3,
      operationId: randomUUID(),
      contextId: scope.gmLocalContextId,
      campaignId: scope.campaignId,
      masterAuthorityRevision: profile.masterAuthorityRevision,
      expectedRevisions: picker.revisions,
      importId: p.importId,
      fileName: 'broken.json',
      fileBytesBase64: Buffer.from([0xc3, 0x28]).toString('base64'),
    } as const;
    const before = db.serialize();
    expect(() => owner.technical({ ...file, contextId: randomUUID() })).toThrow();
    expect(() => owner.technical({ ...file, importId: randomUUID() })).toThrow();
    expect(() =>
      owner.technical({ ...file, masterAuthorityRevision: profile.masterAuthorityRevision + 1 }),
    ).toThrow();
    safe = false;
    expect(owner.project()?.base.availableActionKeys).toEqual([]);
    expect(() => owner.technical(file)).toThrow();
    safe = true;
    owner.technical(file);
    const checked = owner.project()!;
    expect(checked.base.roleFilteredPayload).toMatchObject({
      formId: 'CHR-044',
      importId: p.importId,
      reportOrNull: { validationStatus: 'INCOMPATIBLE', checks: { schema: { status: 'FAIL' } } },
      selectedFileOrNull: { name: 'broken.json', sizeBytes: 2 },
      committedReceiptOrNull: null,
    });
    expect(checked.base.availableActionKeys).toEqual(['CHR-044::CTA::002']);
    expect(() => nav('CHR-044', 'CHR-044::CTA::001')).toThrow();
    expect(() => owner.technical(file)).toThrow();
    const newConnection = connect({}).project();
    expect(newConnection?.base.roleFilteredPayload).toMatchObject({
      formId: 'CHR-043',
      importId: p.importId,
      selectedFileOrNull: null,
      reportOrNull: null,
    });
    expect(db.serialize().equals(before)).toBe(true);
    nav('CHR-044', 'CHR-044::CTA::002');
    const restored = owner.project()!;
    owner.technical({
      ...file,
      operationId: randomUUID(),
      expectedRevisions: restored.revisions,
      fileName: 'final.json',
      fileBytesBase64: Buffer.from(await externalFinal(baseline), 'utf8').toString('base64'),
    });
    expect(owner.project()?.base.roleFilteredPayload['reportOrNull']).toMatchObject({
      validationStatus: 'COMPATIBLE',
      sourceUuidCollision: false,
      checks: {
        schema: { status: 'PASS' },
        baseline: { status: 'PASS' },
        checksum: { status: 'PASS' },
        provenance: { status: 'PASS' },
        sourceUuidCollision: { status: 'PASS' },
      },
    });
    nav('CHR-044', 'CHR-044::CTA::001');
    const preview = owner.project()!;
    const confirmation = gmImportProjectionValue(preview.base.roleFilteredPayload);
    if (confirmation.formId !== 'CHR-045' || !confirmation.reportOrNull?.checksum)
      throw Error('Expected the compatible commit preview');
    expect(preview.base.availableActionKeys).toEqual(['CHR-045::CTA::004']);
    const commit = {
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'gm',
      workflowCommandId: 'UI-CMD-CHAR-IMPORT-COMMIT',
      commandId: randomUUID(),
      expectedRevisions: preview.revisions,
      payload: {
        contextId: p.contextId,
        campaignId: p.campaignId,
        masterAuthorityRevision: p.masterAuthorityRevision,
        importId: p.importId,
        fileChecksum: confirmation.reportOrNull.checksum,
      },
    } as const;
    safe = false;
    expect(owner.project()?.base.availableActionKeys).toEqual([]);
    expect(() => owner.command(commit)).toThrow();
    expect(owner.currentRevisions(true)).toEqual(preview.revisions);
    expect(owner.currentRevisions(false)).toEqual(native.revisions);
    safe = true;
    const reopened = connect({});
    expect(() => reopened.command(commit)).toThrow();
    expect(reopened.currentRevisions(true)).toEqual(picker.revisions);
    expect(db.serialize().equals(before)).toBe(true);
    reopened.navigation({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId: 'CHR-043',
      actionKey: 'CHR-043::CTA::004',
      expectedProjectionRevision: reopened.project()!.revisions.projectionRevision,
    });
    expect(owner.project()?.base.roleFilteredPayload).toMatchObject({
      formId: 'GM-002',
      characterPanelVariant: 'EMPTY_NO_CHARACTER',
      pendingCandidates: [],
    });
    nav('GM-002', 'GM-002::CTA::005');
    expect(owner.project()).toBeNull();
    expect(readCampaignCreationCursor(db, scope.gmLocalContextId)).toEqual(native);
  } finally {
    site.close();
  }
});
