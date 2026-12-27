import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import {
  BASELINE_FIXTURE_IDS,
  createBaselineLineageFixture,
} from '../../tests/fixtures/baseline-lineage.js';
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
import { GmImportReplayConflict } from '../persistence/gm-character-import.js';
import { commitGmRequestReviewConnectionRefresh } from '../persistence/network-device-request.js';
import { gmImportProjectionValue, gmImportReturnPrefix } from '../shared/gm-import.js';
import type { FormActionIntentV2Message } from '../shared/wire-v2-protocol.js';
import {
  createGmImportApplication,
  gmImportParentEntry,
  type GmImportPreview,
} from './gm-import-application.js';
import { commitCreationFinalization } from './creation-finalization.js';
import { loadEnemySourceCatalog } from './enemy-catalog.js';
import {
  deriveLocalFinalExport,
  postSaveSha256,
  loadLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { initializeNetworkInstallation } from './network-installation.js';

let currentBaseline: LocalCharacterExportBaseline;
let final: ReturnType<typeof commitCreationFinalization>;

beforeAll(async () => {
  currentBaseline = await loadLocalCharacterExportBaseline(process.cwd());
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
    final = commitCreationFinalization(
      database,
      creationFinalSaveRequest(summary, 'save'),
      'save-receipt',
      source.dependencies,
    );
  } finally {
    source.setup.database.close();
  }
});

function externalFinal(baseline: LocalCharacterExportBaseline) {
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
}

it('keeps the file review private to its GM connection and only advertises or executes a safe commit', () => {
  verifyImport(process.cwd(), currentBaseline);
});

it.each([
  ['B20', 'B21'],
  ['B20', 'B22'],
  ['B21', 'B22'],
  ['B20', 'B23'],
  ['B21', 'B23'],
  ['B22', 'B23'],
] as const)(
  'restores a %s pending import from disk under %s without replacing its receipt',
  async (source, target) => {
    const previous = createBaselineLineageFixture(target === 'B23' ? source : target);
    try {
      let installed = currentBaseline;
      if (target !== 'B23') {
        installed = await loadLocalCharacterExportBaseline(previous.projectRoot);
        previous.apply(source);
      }
      const baseline = await loadLocalCharacterExportBaseline(previous.projectRoot);
      expect(baseline.baselineVersion).toBe(BASELINE_FIXTURE_IDS[source]);
      expect(installed.baselineVersion).toBe(BASELINE_FIXTURE_IDS[target]);
      verifyImport(previous.projectRoot, baseline, installed);
    } finally {
      previous.close();
    }
  },
);

function verifyImport(
  root: string,
  baseline: LocalCharacterExportBaseline,
  afterRestart?: LocalCharacterExportBaseline,
) {
  const site = createEnemyLibraryFixture(loadEnemySourceCatalog(root, baseline), baseline);
  try {
    site.nav('ENM-001::CTA::013');
    const { scope, db } = site;
    initializeNetworkInstallation(db);
    const native = readCampaignCreationCursor(db, scope.gmLocalContextId);
    expect(native.formId).toBe('GM-001');
    const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
    const authority = () => {
      let parentEntryIdOrNull: string | null = null;
      const source = site.readCurrent((current, state) => {
        parentEntryIdOrNull = gmImportParentEntry(current, state.events);
      });
      return { ...scope, ...profile, revisions: source.cursor.revisions, parentEntryIdOrNull };
    };
    let safe = true;
    const connect = (preview: GmImportPreview, installed = baseline) =>
      createGmImportApplication({
        db: site.db,
        baseline: installed,
        preview,
        authority,
        available: () => safe,
        panel: () => ({
          campaignStatus: 'PAUSED',
          characterPanelVariant: 'EMPTY_NO_CHARACTER',
          selectedCampaignCharacterIdOrNull: null,
          selectedCharacterOrNull: null,
          characters: [],
        }),
      });
    let owner = connect({});
    const nav = (
      sourceFormId: FormActionIntentV2Message['sourceFormId'],
      actionKey: FormActionIntentV2Message['actionKey'],
    ) =>
      owner.navigation({
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId:
          actionKey === 'CHR-045::CTA::003'
            ? gmImportReturnPrefix(owner.project()!.base.roleFilteredPayload['importId']) +
              randomUUID()
            : randomUUID(),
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
    expect(p).toMatchObject({
      pickerProjectionRevision: picker.revisions.projectionRevision,
      selectedCampaignCharacterIdOrNull: null,
    });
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
    const delayedCancel = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: gmImportReturnPrefix(p.importId) + randomUUID(),
      sourceFormId: 'CHR-043',
      actionKey: 'CHR-043::CTA::004',
      expectedProjectionRevision: restored.revisions.projectionRevision,
    } as const;
    const exportedFile = Buffer.from(externalFinal(baseline), 'utf8').toString('base64');
    owner.technical({
      ...file,
      operationId: randomUUID(),
      expectedRevisions: restored.revisions,
      fileName: 'final.json',
      fileBytesBase64: exportedFile,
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
    expect(preview.revisions.projectionRevision).toBe(picker.revisions.projectionRevision + 4);
    expect(preview.base.roleFilteredPayload['pickerProjectionRevision']).toBe(
      picker.revisions.projectionRevision,
    );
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
    if (afterRestart !== undefined) {
      const saved = owner.command(commit);
      expect(saved.replayed).toBe(false);
      expect(saved.receipt.result).toMatchObject({
        status: 'PENDING_OWNER_LINK',
        importId: p.importId,
        documentChecksum: commit.payload.fileChecksum,
      });
      site.restartFromDisk();
      const beforeReplay = site.db.serialize();
      owner = connect({}, afterRestart);
      // Replaying the signed receipt alone would skip validation of the stored document.
      expect(owner.project()?.base.roleFilteredPayload).toMatchObject({
        formId: 'CHR-045',
        selectedFileOrNull: null,
        committedReceiptOrNull: saved.receipt.result,
        reportOrNull: {
          validationStatus: 'COMPATIBLE',
          declaredBaselineVersion: baseline.baselineVersion,
          checksum: commit.payload.fileChecksum,
        },
      });
      for (const repeat of [commit, { ...commit, commandId: randomUUID() }]) {
        expect(owner.command(repeat)).toEqual({ replayed: true, receipt: saved.receipt });
      }
      expect(site.db.serialize().equals(beforeReplay)).toBe(true);
      nav('CHR-045', 'CHR-045::CTA::003');
      expect(owner.project()?.base.roleFilteredPayload['pendingCandidates']).toEqual([
        { ...saved.receipt.result, name: 'Внешний персонаж' },
      ]);
      return;
    }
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
      navigationRequestId: gmImportReturnPrefix(p.importId) + randomUUID(),
      sourceFormId: 'CHR-043',
      actionKey: 'CHR-043::CTA::004',
      expectedProjectionRevision: reopened.project()!.revisions.projectionRevision,
    });
    expect(owner.project()?.base.roleFilteredPayload).toMatchObject({
      formId: 'GM-002',
      characterPanelVariant: 'EMPTY_NO_CHARACTER',
      pendingCandidates: [],
    });
    // Two journal events (RETURN/BEGIN) cost the same as FILE/Back on the old socket.
    const peer = connect({});
    peer.navigation({
      ...delayedCancel,
      navigationRequestId: randomUUID(),
      sourceFormId: 'GM-002',
      actionKey: 'GM-002::CTA::006',
      expectedProjectionRevision: peer.project()!.revisions.projectionRevision,
    });
    const another = peer.project()!;
    const other = gmImportProjectionValue(another.base.roleFilteredPayload);
    if (other.formId !== 'CHR-043') throw Error('Expected the next picker');
    expect(other.importId).not.toBe(p.importId);
    expect(another.revisions).toEqual(restored.revisions);
    peer.technical({
      ...file,
      operationId: randomUUID(),
      importId: other.importId,
      expectedRevisions: another.revisions,
    });
    const reviewing = peer.project()!;
    expect(reviewing.base.formId).toBe('CHR-044');
    const active = db.serialize();
    expect(() => owner.navigation(delayedCancel)).toThrow();
    for (const navigationRequestId of [
      randomUUID(),
      gmImportReturnPrefix(other.importId),
      gmImportReturnPrefix(other.importId) + randomUUID() + '/extra',
    ])
      expect(() => owner.navigation({ ...delayedCancel, navigationRequestId })).toThrow();
    expect(db.serialize().equals(active)).toBe(true);
    expect(peer.project()).toEqual(reviewing);
    expect(owner.project()).toEqual(another);
    owner.navigation({
      ...delayedCancel,
      navigationRequestId: gmImportReturnPrefix(other.importId) + randomUUID(),
    });
    nav('GM-002', 'GM-002::CTA::005');
    expect(owner.project()).toBeNull();
    expect(readCampaignCreationCursor(db, scope.gmLocalContextId)).toEqual(native);

    nav('GM-001', 'GM-001::CTA::001');
    nav('GM-002', 'GM-002::CTA::006');
    const newPicker = owner.project()!;
    const next = gmImportProjectionValue(newPicker.base.roleFilteredPayload);
    if (next.formId !== 'CHR-043') throw Error('Expected the new signed picker');
    owner.technical({
      ...file,
      importId: next.importId,
      operationId: randomUUID(),
      expectedRevisions: newPicker.revisions,
      fileBytesBase64: exportedFile,
    });
    nav('CHR-044', 'CHR-044::CTA::001');
    const original = owner.project()!;
    const request = {
      ...commit,
      commandId: randomUUID(),
      payload: { ...commit.payload, importId: next.importId },
      expectedRevisions: original.revisions,
    };
    const initialParentEntry = authority().parentEntryIdOrNull;
    expect(initialParentEntry).toBeTruthy();
    const refreshId = randomUUID();
    // The isolated installation has no connected device applications.
    commitGmRequestReviewConnectionRefresh(
      db,
      scope,
      { eventId: refreshId, connectionFactsSha256: postSaveSha256('[]') },
      () => undefined,
      (current) => {
        expect(current.scope).toEqual(scope);
      },
    );
    const updated = owner.project()!;
    expect(authority().parentEntryIdOrNull).toBe(initialParentEntry);
    expect(updated.base.roleFilteredPayload).toEqual({
      ...original.base.roleFilteredPayload,
      pickerProjectionRevision: newPicker.revisions.projectionRevision + 1,
      projectionRevision: original.revisions.projectionRevision + 1,
    });
    const beforeCommit = db.serialize();
    expect(() => owner.command(request)).toThrow();
    expect(db.serialize().equals(beforeCommit)).toBe(true);
    const currentRequest = { ...request, expectedRevisions: updated.revisions };
    const created = owner.command(currentRequest);
    expect(owner.project()?.base.roleFilteredPayload['pickerProjectionRevision']).toBe(
      newPicker.revisions.projectionRevision + 1,
    );
    expect(created.replayed).toBe(false);
    const alias = { ...currentRequest, commandId: randomUUID() };
    const afterCommit = db.serialize();
    for (const repeat of [currentRequest, alias]) {
      expect(reopened.command(repeat)).toEqual({ replayed: true, receipt: created.receipt });
      expect(() => reopened.command({ ...repeat, expectedRevisions: original.revisions })).toThrow(
        GmImportReplayConflict,
      );
      for (const changed of [
        { contextId: randomUUID() },
        { campaignId: randomUUID() },
        { fileChecksum: postSaveSha256('changed') },
        { masterAuthorityRevision: currentRequest.payload.masterAuthorityRevision + 1 },
      ]) {
        expect(() =>
          reopened.command({ ...repeat, payload: { ...repeat.payload, ...changed } }),
        ).toThrow(GmImportReplayConflict);
      }
    }
    expect(() => reopened.command({ ...alias, commandId: refreshId })).toThrow(
      GmImportReplayConflict,
    );
    expect(db.serialize().equals(afterCommit)).toBe(true);
    expect(() =>
      owner.navigation({
        ...delayedCancel,
        sourceFormId: 'CHR-045',
        actionKey: 'CHR-045::CTA::003',
        expectedProjectionRevision: owner.project()!.revisions.projectionRevision,
      }),
    ).toThrow();
    expect(db.serialize().equals(afterCommit)).toBe(true);
    nav('CHR-045', 'CHR-045::CTA::003');
    expect(owner.project()?.revisions).toEqual(updated.revisions);
    expect(owner.project()?.base.roleFilteredPayload['pendingCandidates']).toEqual([
      { ...created.receipt.result, name: 'Внешний персонаж' },
    ]);
    site.nav('GM-001::CTA::005');
    expect(owner.project()).toBeNull();
    site.nav('ENM-001::CTA::013');
    expect(authority().parentEntryIdOrNull).not.toBe(initialParentEntry);
    expect(owner.project()).toBeNull();
    expect(reopened.command(alias).receipt).toEqual(created.receipt);
    site.loseAuthority();
    expect(() => reopened.command(alias)).toThrow();
  } finally {
    site.close();
  }
}
