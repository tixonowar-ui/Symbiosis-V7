import type Database from 'better-sqlite3';
import {
  admissionDecisionStorage,
  type AdmissionPublicationRules,
} from './campaign-admission-decision.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import {
  readActiveLocalGmContext,
  type CampaignPrivateOwnerValidator,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import type { CampaignCheckpoint } from './store.js';

/** The live visit and every historical root must be proven on the same connection
 * and read snapshot. Neither archived nor recovery scopes can enter via CMP-008. */
export function readCampaignCheckpointHistory(
  db: Database.Database,
  scope: GmRequestReviewScope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
) {
  return s.read(db, scope.ownerDeviceId, () => {
    const { campaignId, gmLocalContextId, ownerDeviceId } = scope;
    const active = readActiveLocalGmContext(db, ownerDeviceId);
    if (active?.gmLocalContextId !== gmLocalContextId) return s.fail('FOREIGN_OWNER');
    const proof: { roots?: ReadonlyMap<number, CampaignCheckpoint> } = {};
    const { source, historyOrNull } = admissionDecisionStorage.readSourceAndHistory(
      db,
      scope,
      validate,
      () => rules,
      (roots) => {
        proof.roots = roots;
      },
    );
    const { cursor, viewOrNull } = source;
    if (
      cursor.kind !== 'QUEUE' ||
      cursor.targetId !== campaignId ||
      cursor.formId !== 'CMP-008' ||
      cursor.ownerDeviceId !== ownerDeviceId ||
      cursor.gmLocalContextId !== gmLocalContextId ||
      viewOrNull?.formId !== 'CMP-008' ||
      !s.same(cursor.revisions, s.vectorOf(viewOrNull))
    )
      return s.fail('UNAVAILABLE');
    const history = historyOrNull ?? s.fail();
    const lobby = history.lobbyOrNull ?? s.fail();
    const { current, versions, authority } = verifiedCheckpointVersions(
      db,
      history.checkpoint,
      proof.roots ?? s.fail(),
    );
    if (
      authority.masterProfileId !== active.masterProfileId ||
      authority.gmLocalContextId !== gmLocalContextId ||
      authority.ownerDeviceId !== ownerDeviceId ||
      source.currentCampaign.checkpointSha256 !== s.sha(history.checkpoint.snapshotJson) ||
      current.campaignStatus === 'IMMUTABLE_ARCHIVE'
    )
      return s.fail('FOREIGN_OWNER');
    if (lobby.sceneOrNull !== null) {
      if (
        current.timeState !== 'STARTED' ||
        lobby.sceneOrNull.campaignTimestamp !== current.campaignTimestamp ||
        lobby.sceneOrNull.dayPhase !== current.dayPhase ||
        lobby.sceneOrNull.clockMode !== current.clockMode
      )
        return s.fail();
    } else if (lobby.initialCampaignTimeOrNull !== null) {
      if (
        current.timeState !== 'INITIAL_TIME' ||
        lobby.initialCampaignTimeOrNull.campaignTimestamp !== current.campaignTimestamp
      )
        return s.fail();
    } else if (current.timeState !== 'UNSET') return s.fail();
    return { campaignId, versions, current };
  });
}
