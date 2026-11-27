import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { createCampaignBindManager } from '../../src/host/campaign-bind.js';
import {
  prepareMasterSecret,
  validateMasterSecretVerifier,
} from '../../src/host/campaign-secret.js';
import { loadNetworkInstallation } from '../../src/host/network-installation.js';
import {
  readActiveLocalGmContext,
  readHostedCampaignCreationOrigin,
} from '../../src/persistence/campaign-creation.js';
import { readHostedCurrentPausedCampaign } from '../../src/persistence/current-paused-campaign.js';
import { openPersistenceDatabase } from '../../src/persistence/database.js';
import {
  readHostLocalCampaignRelease,
  readHostLocalSeatHandoff,
} from '../../src/persistence/host-local-seat.js';
import { commitGmRequestReviewNavigation } from '../../src/persistence/network-device-request.js';
import {
  advanceRevisions,
  commitCampaignCheckpoint,
  loadCampaignCheckpoint,
} from '../../src/persistence/store.js';
import { createFixtureHostedCampaign } from './hosted-campaign-birth.js';

function saveCompletedCampaign(db: ReturnType<typeof openPersistenceDatabase>, campaignId: string) {
  const { checkpoint } = commitCampaignCheckpoint(db, campaignId, () => {
    assert.equal(
      db
        .prepare(
          "UPDATE campaign SET lifecycle_state='COMPLETED' WHERE campaign_id=? AND lifecycle_state='PAUSED'",
        )
        .run(campaignId).changes,
      1,
    );
    advanceRevisions(
      db,
      { entity: 'campaign', entityId: campaignId },
      { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
    );
  });
  assert.deepEqual(loadCampaignCheckpoint(db, campaignId), checkpoint);
}

function checkedRelease(db: ReturnType<typeof openPersistenceDatabase>, campaignId: string) {
  const device = loadNetworkInstallation(db).ownerDeviceId;
  const seat = readHostLocalSeatHandoff(db, device);
  assert.equal(seat.active?.kind, 'GM');
  assert.equal(seat.active?.origin.campaignId, campaignId);
  assert.equal(seat.pending, null);
  assert.equal(seat.setupOrNull, null);
  return readHostLocalCampaignRelease(db, device, seat.active.origin);
}

// A separate SQLite backup isolates the open-request guard from the PAUSED lifecycle guard.
export async function assertOpenOwnerRequestBlocksRelease(path: string, campaignId: string) {
  const saved = path + '.open-request';
  const live = new Database(path, { readonly: true, fileMustExist: true });
  try {
    await live.backup(saved);
  } finally {
    live.close();
  }
  const db = openPersistenceDatabase(saved);
  try {
    saveCompletedCampaign(db, campaignId);
    assert.equal(checkedRelease(db, campaignId), null);
  } finally {
    db.close();
  }
}

/** ADR 0097 permits a saved completed A, while its production Finish command belongs to #269. */
export async function prepareNextOwnerLibraryCampaign(
  path: string,
  port: number,
  previousId: string,
) {
  const db = openPersistenceDatabase(path);
  const bind = createCampaignBindManager({ readShellListener: () => null });
  try {
    const owner = loadNetworkInstallation(db).ownerDeviceId;
    const validate = (entry: { readonly verifier: unknown }) => {
      validateMasterSecretVerifier(entry.verifier);
    };
    const previous = readHostedCurrentPausedCampaign(db, previousId, validate);
    assert.equal(previous.status, 'PAUSED');
    const origin = readHostedCampaignCreationOrigin(db, previousId, validate);
    assert.equal(
      readActiveLocalGmContext(db, owner)?.gmLocalContextId,
      origin.command.request.payload.gmLocalContextId,
    );
    saveCompletedCampaign(db, previousId);
    assert.ok(checkedRelease(db, previousId), 'Completed A must have a verified release before B');
    assert.deepEqual(readHostedCampaignCreationOrigin(db, previousId, validate), origin);
    const password = randomUUID();
    const next = await createFixtureHostedCampaign(db, bind, {
      owner,
      port,
      capacity: previous.activePlayerCapacity,
      title: 'Возвращение владельца',
      baselineVersion: previous.baselineVersion,
      secret: await prepareMasterSecret(password, password),
      createdAt: new Date().toISOString(),
      owned: () => {
        assert.equal(loadNetworkInstallation(db).ownerDeviceId, owner);
      },
    });
    assert.equal(readHostedCurrentPausedCampaign(db, next.campaignId, validate).status, 'PAUSED');
    assert.equal(readActiveLocalGmContext(db, owner)?.gmLocalContextId, next.gmLocalContextId);
    const scope = { ownerDeviceId: owner, ...next };
    const guard = () => {
      assert.equal(readActiveLocalGmContext(db, owner)?.gmLocalContextId, next.gmLocalContextId);
    };
    const lobby = commitGmRequestReviewNavigation(
      db,
      scope,
      {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: 'CMP-006',
        actionKey: 'CMP-006::CTA::001',
        expectedProjectionRevision: 0,
      },
      validate,
      guard,
    ).current;
    assert.equal(lobby.formId, 'CMP-007');
    const panel = commitGmRequestReviewNavigation(
      db,
      scope,
      {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: 'CMP-007',
        actionKey: 'CMP-007::CTA::003',
        expectedProjectionRevision: lobby.projectionRevision,
      },
      validate,
      guard,
    ).current;
    assert.equal(panel.formId, 'CMP-008');
    return { ...next, previousGmLocalContextId: origin.command.request.payload.gmLocalContextId };
  } finally {
    try {
      await bind.close();
    } finally {
      db.close();
    }
  }
}
