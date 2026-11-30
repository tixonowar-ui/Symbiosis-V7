import type Database from 'better-sqlite3';
import {
  localLobbyPendingCommandId,
  localLobbyState,
  readLocalAdmission,
  type LocalAdmissionRead,
} from './local-campaign-admission.js';
import { readRecordedCampaignConnection } from './local-campaign-connection.js';
import {
  networkApplicationStorage as s,
  type LocalNetworkScope,
} from './network-local-application.js';

function admissionSettled(admission: LocalAdmissionRead, requireRequestOutcome: boolean) {
  const lobby = localLobbyState(admission);
  if (
    admission.pendingDecisionOrNull ||
    lobby.pendingOrNull ||
    (requireRequestOutcome &&
      admission.record.publication.gmDecision.decision !== 'REJECT' &&
      !admission.receiptOrNull)
  )
    return false;
  const ack = lobby.acknowledgedOrNull;
  if (!ack) return true;
  const source = admission.events.findLast(
    ({ payload }) => payload.kind === 'READY_INTENT' && payload.request.commandId === ack.commandId,
  )?.payload;
  if (source?.kind !== 'READY_INTENT') return s.fail();
  return localLobbyPendingCommandId(admission, source.admittedTabId) === null;
}

function hostLocalScopeOperationsSettled(
  db: Database.Database,
  scope: LocalNetworkScope,
  campaignId: string,
  requireRequestOutcome: boolean,
) {
  const history = s.admissionHistory(db, scope);
  const { outboxes, review } = history;
  for (const { intent, acknowledgementOrNull } of outboxes.values()) {
    if (intent.operation === 'OPEN' && intent.campaignId === campaignId && !acknowledgementOrNull)
      return false;
    if (intent.operation !== 'SUBMIT' || intent.batch.campaignProof.campaignId !== campaignId)
      continue;
    const id = intent.requestId;
    if (!acknowledgementOrNull || review.lanes.get(id)?.receiptOrNull === null) return false;
    // CANCEL_SETTLE records an authenticated superseding decision without writing a CANCEL ACK.
    if (
      [...outboxes.values()].some(
        (outbox) =>
          outbox.intent.operation === 'CANCEL' &&
          outbox.intent.requestId === id &&
          !outbox.acknowledgementOrNull &&
          !review.settlements.has(outbox.intent.commandId),
      )
    )
      return false;
    const admission = readLocalAdmission(db, scope, id);
    if (admission) {
      if (!admissionSettled(admission, requireRequestOutcome)) return false;
    } else if (requireRequestOutcome) {
      const status = s.deliverySnapshot(history, intent.commandId).requestCurrentOrNull
        ?.requestStatus;
      if (status !== 'CANCELLED' && status !== 'REJECTED') return false;
    }
  }
  const connection = readRecordedCampaignConnection(db, history);
  return connection?.campaignId !== campaignId || connection.pendingOrNull === null;
}

export function hostLocalCampaignOperationsSettled(
  db: Database.Database,
  ownerDeviceId: string,
  campaignId: string,
  requireRequestOutcome: (networkScopeId: string) => boolean = () => true,
) {
  return s.read(db, ownerDeviceId, () => {
    // Retired and ordinary tabs remain owners of their own journals after the active pointer moves.
    const entries = db.prepare<[string], { network_scope_id: string }>(
      'SELECT network_scope_id FROM local_network_tab_entry WHERE owner_device_id=?',
    );
    for (const row of entries.iterate(ownerDeviceId))
      if (
        !hostLocalScopeOperationsSettled(
          db,
          { ownerDeviceId, networkScopeId: row.network_scope_id },
          campaignId,
          requireRequestOutcome(row.network_scope_id),
        )
      )
        return false;
    return true;
  });
}
