import type Database from 'better-sqlite3';
import { advanceRevisions, commitCampaignCheckpoint } from '../../src/persistence/store.js';

/** The pre-Finish export harness supplies a trusted, already completed snapshot.
 * Close it inside the last checkpoint. Even a fixture cannot write to an archive. */
export function seedLegacyArchive(
  db: Database.Database,
  campaignId: string,
  copyId: string,
  sourceUuid: unknown,
  exportDocument: unknown,
) {
  if (typeof sourceUuid !== 'string' || !sourceUuid)
    throw new Error('Missing archived source UUID');
  db.prepare(
    "INSERT INTO campaign (campaign_id, lifecycle_state, payload_json) VALUES (?, 'COMPLETED', '{}')",
  ).run(campaignId);
  commitCampaignCheckpoint(db, campaignId, () => {
    db.prepare(
      `INSERT INTO campaign_character_copy
      (campaign_character_id, campaign_id, source_uuid, lifecycle_state, payload_json)
      VALUES (?, ?, ?, 'ARCHIVED', ?)`,
    ).run(
      copyId,
      campaignId,
      sourceUuid,
      JSON.stringify({
        kind: 'COMPLETED_CHARACTER_EXPORT_SNAPSHOT',
        schemaVersion: 1,
        exportDocument,
      }),
    );
    advanceRevisions(
      db,
      { entity: 'campaign', entityId: campaignId },
      {
        stateChanged: true,
        projectionChanged: true,
        actorVisibilityChanged: true,
      },
    );
    db.prepare("UPDATE campaign SET lifecycle_state='IMMUTABLE_ARCHIVE' WHERE campaign_id=?").run(
      campaignId,
    );
  });
}
