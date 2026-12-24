import type Database from 'better-sqlite3';
import type { CampaignArchiveSummary } from '@shared/campaign-archive.js';
import {
  readActiveLocalGmContext,
  readCampaignCreationCursor,
  readCampaignCreationOrigin,
  readLocalGmProfile,
  type CampaignPrivateOwnerValidator,
} from './campaign-creation.js';
import { verifiedCampaignFinish } from './campaign-finish.js';
import { readAppliedMigrationVersion } from './migrations/index.js';
import {
  networkApplicationStorage as s,
  CampaignArchiveIntegrityError,
} from './network-local-application.js';

export { CampaignArchiveIntegrityError };

interface ArchiveCandidate {
  readonly campaign_id: string;
  readonly owner_context: string | null;
  readonly draft_context: string | null;
  readonly claimed_context: unknown;
}

/** Routing only. A committed draft can outlive both CREATE and owner rows.
 * The checkpoint can still identify an archive after loss of both other markers.
 * Standalone historical fixtures have no such creation or ownership evidence. */
export function readCampaignArchiveCandidates(db: Database.Database): readonly ArchiveCandidate[] {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  if (readAppliedMigrationVersion(db) < 31) return [];
  return db
    .prepare<[], ArchiveCandidate>(
      `WITH origins AS (
         SELECT b.campaign_id, d.context_id
           FROM campaign_creation_command b LEFT JOIN campaign_draft d ON d.draft_id=b.draft_id
         UNION ALL
         SELECT CASE WHEN json_valid(d.record_json)
                     THEN json_extract(d.record_json,'$.committedCampaignId') END, d.context_id
           FROM campaign_draft d
          WHERE d.status='COMMITTED'
            AND NOT EXISTS (SELECT 1 FROM campaign_creation_command b WHERE b.draft_id=d.draft_id)
       )
       SELECT i.campaign_id, o.context_id AS owner_context, d.context_id AS draft_context,
              CASE WHEN json_valid(f.record_json)
                   THEN json_extract(f.record_json,'$.scope.gmLocalContextId') END AS claimed_context
       FROM (SELECT campaign_id FROM campaign_private_owner
             UNION SELECT campaign_id FROM origins
             UNION SELECT campaign_id FROM campaign_finish) i
       LEFT JOIN campaign c ON c.campaign_id=i.campaign_id
       LEFT JOIN campaign_finish f ON f.campaign_id=i.campaign_id
       LEFT JOIN campaign_private_owner o ON o.campaign_id=i.campaign_id
       LEFT JOIN origins d ON d.campaign_id=i.campaign_id
       LEFT JOIN campaign_checkpoint k ON k.campaign_id=i.campaign_id
       WHERE f.campaign_id IS NOT NULL OR c.lifecycle_state='IMMUTABLE_ARCHIVE'
          OR CASE WHEN json_valid(k.snapshot_json)
                  THEN json_extract(k.snapshot_json,'$.campaign.lifecycleState') END='IMMUTABLE_ARCHIVE'`,
    )
    .all();
}

/** APP-011 only. The host checks the trusted local connection and physical seat
 * separately. A verified past visit cannot select a GM context or change its cursor. */
export function readCampaignArchiveLibrary(
  db: Database.Database,
  ownerDeviceId: string,
  gmLocalContextId: string,
  validatePrivateOwner: CampaignPrivateOwnerValidator,
  assertStoredBaseline: (version: string) => void,
): { masterAuthorityRevision: number; archives: readonly CampaignArchiveSummary[] } {
  // APP-011 predates network applications. Check installation and MENU even on
  // older databases, without requiring the network tables introduced in 0010.
  const read = () => {
    s.owner(db, ownerDeviceId);
    const context = readActiveLocalGmContext(db, ownerDeviceId);
    const profile = readLocalGmProfile(db, ownerDeviceId);
    if (
      !profile ||
      context?.gmLocalContextId !== gmLocalContextId ||
      context.masterProfileId !== profile.masterProfileId
    )
      return s.fail('FOREIGN_OWNER');
    if (readCampaignCreationCursor(db, gmLocalContextId).kind !== 'MENU')
      return s.fail('UNAVAILABLE');

    const visits = new Map<number, CampaignArchiveSummary>();
    for (const candidate of readCampaignArchiveCandidates(db)) {
      const { campaign_id: campaignId, owner_context: owner, draft_context: draft } = candidate;
      // The untrusted claim can force a check, never grant access. A damaged
      // binding must not silently remove one of this menu's signed visits.
      if (
        owner !== gmLocalContextId &&
        draft !== gmLocalContextId &&
        candidate.claimed_context !== gmLocalContextId &&
        (owner !== null || draft !== null)
      )
        continue;
      try {
        const { payload } = readCampaignCreationOrigin(
          db,
          gmLocalContextId,
          campaignId,
          validatePrivateOwner,
        );
        const saved = verifiedCampaignFinish(db, { ownerDeviceId, gmLocalContextId, campaignId });
        if (
          !saved ||
          saved.masterProfileId !== profile.masterProfileId ||
          saved.masterAuthorityRevision !== profile.masterAuthorityRevision ||
          saved.baselineVersion !== payload.baselineVersion ||
          saved.contextProjectionRevision >= context.projectionRevision ||
          visits.has(saved.contextProjectionRevision)
        )
          return s.fail();
        s.guarded(db, assertStoredBaseline, saved.baselineVersion, 'REPLAY');
        visits.set(saved.contextProjectionRevision, saved.archive);
      } catch {
        throw new CampaignArchiveIntegrityError();
      }
    }
    return {
      masterAuthorityRevision: profile.masterAuthorityRevision,
      archives: [...visits].sort(([a], [b]) => b - a).map(([, archive]) => archive),
    };
  };
  return s.safe(() => db.transaction(read).deferred());
}
