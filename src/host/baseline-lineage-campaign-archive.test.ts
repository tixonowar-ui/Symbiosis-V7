import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  BASELINE_FIXTURE_IDS,
  createBaselineLineageFixture,
} from '../../tests/fixtures/baseline-lineage.js';
import { createEnemyLibraryFixture } from '../../tests/fixtures/enemy-library.js';
import {
  CampaignArchiveIntegrityError,
  readCampaignArchiveLibrary,
} from '../persistence/campaign-archive.js';
import {
  readLocalGmProfile,
  returnFinishedCampaignToMenu,
} from '../persistence/campaign-creation.js';
import {
  commitCampaignFinish,
  readCampaignFinishPreview,
  readReleasedFinishReceipt,
} from '../persistence/campaign-finish.js';
import { createGmImportStore } from '../persistence/gm-character-import.js';
import { loadCampaignCheckpoint } from '../persistence/store.js';
import { loadEnemySourceCatalog } from './enemy-catalog.js';
import { gmImportParentEntry } from './gm-import-application.js';
import {
  loadLocalCharacterExportBaseline,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { initializeNetworkInstallation } from './network-installation.js';

// The campaign fixture uses a private verifier stub and has no admission proposals.
const allow = () => undefined;
const unexpected = (): never => {
  throw new Error('Empty campaign has no proposals');
};
const rules = {
  verifyInitial: unexpected,
  reduce: unexpected,
  buildProposal: unexpected,
  lifecycle: { validateSettings: allow, validateVerifier: allow },
};

function finish(site: ReturnType<typeof createEnemyLibraryFixture>) {
  site.nav('ENM-001::CTA::013');
  const { db, scope } = site;
  initializeNetworkInstallation(db);
  const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
  let parentEntryIdOrNull: string | null = null;
  const source = site.readCurrent((current, state) => {
    parentEntryIdOrNull = gmImportParentEntry(current, state.events);
  });
  const { revisions } = source.cursor;
  const completedAt = new Date().toISOString();
  const child = createGmImportStore(
    db,
    () => ({ ...scope, ...profile, revisions, parentEntryIdOrNull }),
    () => completedAt,
  );
  const panel = child.openPanel(randomUUID())!;
  const dialog = child.openFinish(randomUUID(), panel.revision)!;
  expect(dialog.dialog).toBe('CMP-013');
  const preview = readCampaignFinishPreview(db, scope, allow, rules);
  const request = {
    campaignId: scope.campaignId,
    commandId: randomUUID(),
    expectedRevisions: {
      ...revisions,
      projectionRevision: revisions.projectionRevision + dialog.revision,
    },
    expectedCampaignRevision: preview.campaignRevision,
    finalCheckpointHash: preview.finalCheckpointHash,
  };
  const { receipt } = commitCampaignFinish(
    db,
    scope,
    request,
    { completedAt, archiveId: randomUUID(), checkpointId: randomUUID(), receiptId: randomUUID() },
    allow,
    rules,
    allow,
  );
  returnFinishedCampaignToMenu(db, scope, receipt.archiveId, allow);
  return { receipt, request };
}

it.each([
  ['B21', 'B22'],
  ['B21', 'B23'],
  ['B22', 'B23'],
] as const)(
  'reopens a signed %s Finish under %s with the original archive, receipt and checkpoint',
  reopenArchive,
);

async function reopenArchive(source: 'B21' | 'B22', target: 'B22' | 'B23') {
  const historical = createBaselineLineageFixture(source);
  try {
    const root = historical.projectRoot;
    const previous = await loadLocalCharacterExportBaseline(root);
    expect(previous.baselineVersion).toBe(BASELINE_FIXTURE_IDS[source]);
    const site = createEnemyLibraryFixture(loadEnemySourceCatalog(root, previous), previous);
    try {
      const { ownerDeviceId, gmLocalContextId, campaignId } = site.scope;
      const { receipt, request } = finish(site);
      const checkpoint = loadCampaignCheckpoint(site.db, campaignId);
      expect(postSaveSha256(checkpoint.snapshotJson)).toBe(receipt.finalCheckpointHash);
      const versions: string[] = [];
      const list = (baseline: LocalCharacterExportBaseline, owner: string = ownerDeviceId) =>
        readCampaignArchiveLibrary(site.db, owner, gmLocalContextId, allow, (id) => {
          versions.push(resolveStoredLocalCharacterExportBaseline(baseline, id).baselineVersion);
        });
      const original = list(previous);
      expect(original.archives).toMatchObject([
        {
          archiveId: receipt.archiveId,
          campaignId,
          finalCheckpointHash: receipt.finalCheckpointHash,
        },
      ]);
      if (target === 'B22') historical.apply(target);
      const current = await loadLocalCharacterExportBaseline(
        target === 'B23' ? process.cwd() : root,
      );
      expect(current.baselineVersion).toBe(BASELINE_FIXTURE_IDS[target]);
      site.restartFromDisk();
      const before = site.db.serialize();
      expect(list(current)).toEqual(original);
      expect(versions).toEqual([previous.baselineVersion, previous.baselineVersion]);
      expect(
        readReleasedFinishReceipt(site.db, ownerDeviceId, gmLocalContextId, request.commandId),
      ).toMatchObject({ scope: site.scope, receipt, request });
      expect(() => list(current, randomUUID())).toThrow();
      expect(() => list({ ...current })).toThrow(CampaignArchiveIntegrityError);
      expect(loadCampaignCheckpoint(site.db, campaignId)).toEqual(checkpoint);
      expect(site.db.serialize().equals(before)).toBe(true);
    } finally {
      site.close();
    }
  } finally {
    historical.close();
  }
}
