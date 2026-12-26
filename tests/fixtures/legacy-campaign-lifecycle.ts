import assert from 'node:assert/strict';
import type Database from 'better-sqlite3';
import { loadCampaignCheckpoint } from '../../src/persistence/store.js';

/** Exercise the legacy reader with coherent SQL bytes outside the live
 * command vocabulary. A current host cannot issue or sign these transitions. */
export function seedUnsupportedLifecycle(db: Database.Database, campaignId: string, state: string) {
  db.transaction(() => {
    const before = loadCampaignCheckpoint(db, campaignId);
    const snapshot = JSON.parse(before.snapshotJson) as { campaign: { lifecycleState: string } };
    assert.equal(snapshot.campaign.lifecycleState, 'PAUSED');
    snapshot.campaign.lifecycleState = state;
    const json = JSON.stringify(snapshot);
    assert.equal(
      db
        .prepare(
          "UPDATE campaign SET lifecycle_state=?,stateRevision=stateRevision+1,projectionRevision=projectionRevision+1 WHERE campaign_id=? AND lifecycle_state='PAUSED'",
        )
        .run(state, campaignId).changes,
      1,
    );
    assert.equal(
      db
        .prepare(
          'UPDATE campaign_checkpoint SET snapshot_json=?,stateRevision=stateRevision+1,projectionRevision=projectionRevision+1 WHERE campaign_id=? AND snapshot_json=?',
        )
        .run(json, campaignId, before.snapshotJson).changes,
      1,
    );
    assert.deepEqual(loadCampaignCheckpoint(db, campaignId), {
      ...before,
      snapshotJson: json,
      stateRevision: before.stateRevision + 1,
      projectionRevision: before.projectionRevision + 1,
    });
  }).immediate();
}
