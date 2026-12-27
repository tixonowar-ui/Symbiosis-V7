import { campaignLobbyCommandValue } from '@shared/campaign-lobby.js';
import { storedCampaignLifecycleCommandValue } from '@shared/campaign-lifecycle.js';
import { enemyAuthoringMutationValue, enemyAuthoringReceipt } from '@shared/enemy-authoring.js';
import { networkApplicationStorage as s } from './network-local-application.js';

export type Fields = Record<string, unknown>;

/** Project the verified local evidence into campaign facts, never a modified
 * original. The version seal authenticates these facts and their source hashes.
 * Reapplying this projection to an incoming fact must be an identity. */
function pick(value: unknown, keys: string): Fields {
  const row = s.object(value);
  return Object.fromEntries(
    keys.split(' ').map((key) => {
      if (!Object.hasOwn(row, key)) return s.fail();
      return [key, row[key]];
    }),
  );
}

// Never relay arbitrary nested data through a scalar receipt or descriptor.
// The original issuer's witness and client journal belong to its own store.
function flat(value: unknown, keys: string) {
  const fields = pick(value, keys);
  for (const v of Object.values(fields)) {
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) return s.fail();
  }
  return fields;
}

function submission(value: unknown) {
  const r = s.object(value);
  const batch = s.object(r['batch']);
  const candidates = batch['candidates'];
  if (!Array.isArray(candidates)) return s.fail();
  return {
    ...flat(
      r,
      'requestId technicalSessionId submitCommandId submitReceiptId requestRevision status',
    ),
    closureOrNull:
      r['closureOrNull'] === null ? null : flat(r['closureOrNull'], 'commandId receiptId reason'),
    batch: {
      batchSha256: s.hash(batch['batchSha256']),
      ...(Object.hasOwn(batch, 'localControllerSeatId')
        ? flat(batch, 'localControllerSeatId')
        : {}),
      candidates: candidates.map((candidate: unknown) => ({
        descriptor: flat(
          s.object(candidate)['descriptor'],
          'sourceUuid sourceSnapshotId sourceChecksum baselineVersion',
        ),
      })),
    },
  };
}

function networkReceipt(value: unknown) {
  const r = s.object(value);
  const base = flat(r, 'operation commandId receiptId semanticBodySha256');
  switch (r['operation']) {
    case 'OPEN':
      return {
        ...base,
        session: flat(r['session'], 'technicalSessionId attemptId connectionRevision'),
      };
    case 'SUBMIT':
    case 'CANCEL':
      return { ...base, request: submission(r['request']) };
    default:
      return s.fail();
  }
}

function queueFact(r: Fields) {
  const mutation = s.object(r['mutation']);
  const kind = s.text(mutation['kind']);
  const previousEventSha256OrNull = r['previousEventSha256OrNull'];
  if (kind === 'ENEMY_AUTHORING') {
    // Includes committed rolls, reservations and prepared results, not the GM view.
    const cause = enemyAuthoringMutationValue(mutation['cause']);
    const view = s.vector(
      pick(r['view'], 'stateRevision projectionRevision actorVisibilityRevision'),
    );
    return {
      previousEventSha256OrNull,
      mutation: { kind, cause },
      view,
      receipt: enemyAuthoringReceipt(cause, view),
    };
  }
  switch (kind) {
    case 'LOBBY_SOURCE':
    case 'LIFECYCLE_SOURCE':
      return {
        previousEventSha256OrNull,
        mutation: { kind, cause: flat(mutation['cause'], 'commandId recordSha256') },
      };
    case 'SOURCE_ADVANCE':
      return {
        previousEventSha256OrNull,
        mutation: {
          kind,
          cause: flat(mutation['cause'], 'kind admissionBatchId commandId recordSha256'),
        },
      };
    case 'NPC_SOURCE':
      return {
        previousEventSha256OrNull,
        mutation: { kind, cause: flat(mutation['cause'], 'operationId recordSha256') },
      };
    case 'REQUEST_REFRESH':
      return {
        previousEventSha256OrNull,
        mutation: flat(mutation, 'kind causeCommandId causeReceiptId'),
      };
    case 'NAV':
    case 'DRAFT':
    case 'CONNECTION_REFRESH':
    case 'ADMISSION_RETURN':
    case 'NPC_SELECTION':
    case 'ENEMY_SELECTION':
      return { previousEventSha256OrNull, mutation: { kind } };
    default:
      return s.fail();
  }
}

function importFact(r: Fields) {
  const operation = s.object(r['operation']);
  const kind = s.text(operation['kind']);
  const base = {
    ...pick(r, 'previousSha256'),
    ...(Object.hasOwn(r, 'committedAt') ? pick(r, 'committedAt') : {}),
  };
  switch (kind) {
    case 'COMMIT':
      return {
        ...base,
        operation: flat(operation, 'kind sourceUuid documentChecksum fileSha256'),
        cursor: {
          receipt: flat(
            s.object(r['cursor'])['receipt'],
            'candidateId receiptId importId commandId sourceUuid documentChecksum status',
          ),
        },
      };
    case 'BEGIN':
    case 'OPEN':
    case 'CLOSE':
    case 'OPEN_FINISH':
    case 'CANCEL_FINISH':
    case 'RETURN':
    case 'RESTORE':
      return { ...base, operation: { kind } };
    default:
      return s.fail();
  }
}

function linkFact(r: Fields) {
  const action = s.object(r['action']);
  const base = {
    ...flat(r, 'masterAuthorityRevision previousSha256 committedAt requestSha256'),
    expectedRevisions: r['expectedRevisions'] === null ? null : s.vector(r['expectedRevisions']),
  };
  const kind = s.text(action['kind']);
  switch (kind) {
    case 'CHALLENGE':
      return {
        ...base,
        action: {
          kind,
          challenge: {
            ...flat(action['challenge'], 'challengeId candidateId campaignId sourceKind'),
            descriptor: flat(
              s.object(action['challenge'])['descriptor'],
              'sourceUuid sourceSnapshotId finalSnapshotVersion metadataRevision sourceChecksum exportChecksum exportBytesSha256 baselineVersion',
            ),
          },
        },
      };
    case 'PROOF':
      return {
        ...base,
        action: {
          kind,
          confirmation: flat(action['proof'] ?? action['confirmation'], 'challengeId commandId'),
        },
      };
    case 'OFFER':
      return { ...base, action: flat(action, 'kind offerId returnMode') };
    case 'REVOKE':
      return { ...base, action: flat(action, 'kind offerId') };
    case 'CLOSE':
      return { ...base, action: { kind } };
    case 'DECIDE':
      return {
        ...base,
        action: {
          kind,
          receipt: flat(
            action['receipt'],
            'commandId candidateId decision offerRevision offerId requestSha256 ownerClaimReceiptId admissionBatchId campaignCharacterId',
          ),
        },
      };
    default:
      return s.fail();
  }
}

function masterFact(r: Fields) {
  const operation = s.object(r['operation']);
  const base = {
    ...pick(
      r,
      'previousSha256 campaignCharacterId ownerClaimReceiptId timestamp observedRevision allocated stateSha256',
    ),
    ...(Object.hasOwn(r, 'localRosterSha256') ? pick(r, 'localRosterSha256') : {}),
  };
  switch (operation['kind']) {
    case 'CLAIM':
      return { ...base, operation: { kind: 'CLAIM' } };
    case 'GM':
      return {
        ...base,
        operation: pick(operation, 'kind operation sourceFormId proposalRevision revisions'),
      };
    case 'PLAYER':
      return { ...base, operation: pick(operation, 'kind decision requestSha256') };
    default:
      return s.fail();
  }
}

export function replicaFact(family: string, fields: Fields, record: Fields): Fields {
  switch (family) {
    case 'campaign_private_owner':
      return flat(record, 'ownerDeviceId');
    case 'campaign_draft':
      return flat(record, 'committedCampaignId draftRevision');
    case 'campaign_draft_update':
      return {
        ...flat(record, 'changed appliedDraftRevision'),
        appliedRevisions: s.vector(record['appliedRevisions']),
      };
    case 'gm_request_queue_view':
    case 'gm_admission_view':
      return flat(record, 'formId stateRevision projectionRevision actorVisibilityRevision');
    case 'gm_admission_view_event':
      return flat(record, 'previousSha256OrNull');
    case 'gm_request_queue_event':
      return queueFact(record);
    case 'hosted_network_peer':
      return flat(record, 'hostOwnerDeviceId');
    case 'hosted_technical_session':
      return flat(record, 'commandId receiptId connectionRevision');
    case 'hosted_network_command':
      return { receipt: networkReceipt(record['receipt']) };
    case 'hosted_device_request':
      return submission(record);
    case 'hosted_device_request_lane_binding':
      return {
        receipt:
          fields['kind'] === 'SUBMITTED_BATCH'
            ? networkReceipt(record['receipt'])
            : {
                ...flat(record['receipt'], 'operation commandId receiptId semanticBodySha256'),
                binding: flat(
                  s.object(record['receipt'])['binding'],
                  'campaignId requestOwnerDeviceId requestId technicalSessionId submitCommandId batchSha256 localControllerSeatId',
                ),
              },
      };
    case 'hosted_import_recipient':
      return {
        binding: flat(record['binding'], 'technicalSessionId receiptId controllerSeat'),
        registration: flat(record['registration'], 'commandId receiptId requestSha256'),
      };
    case 'campaign_admission_event':
      return pick(
        record,
        'request mutation receiptId authoritativeGmActorId timestamp beforeStateSha256 afterStateSha256 reviewRevision',
      );
    case 'campaign_admission_gm_decision':
      return pick(record, 'request receipt reviewStateSha256 proposalOrNull copies');
    case 'campaign_lobby_event':
      return {
        ...pick(record, 'previousSha256OrNull campaignRevision authority receipt'),
        request: campaignLobbyCommandValue(record['request']),
      };
    case 'campaign_lifecycle_event':
      return {
        ...flat(record, 'previousEventSha256OrNull beforeCheckpointSha256 afterCheckpointSha256'),
        receipt: flat(
          record['receipt'],
          'commandId receiptId campaignId workflowCommandId committedAt campaignRevision campaignStatus pauseReasonOrNull settingsRevision checkpointId',
        ),
        request: storedCampaignLifecycleCommandValue(record['request']),
      };
    case 'gm_import_event':
      return importFact(record);
    case 'gm_import_candidate':
      return { fileSha256: s.hash(record['fileSha256']) };
    case 'gm_import_link_event':
      return linkFact(record);
    case 'master_admission_event':
      return masterFact(record);
    case 'campaign_finish': {
      const request = s.object(record['request']);
      return {
        ...flat(
          record,
          'masterProfileId masterAuthorityRevision beforeCheckpointSha256 afterCheckpointSha256 historySha256',
        ),
        request: {
          ...flat(request, 'campaignId commandId expectedCampaignRevision finalCheckpointHash'),
          expectedRevisions: s.vector(request['expectedRevisions']),
        },
        receipt: flat(
          record['receipt'],
          'archiveId receiptId checkpointId completedAt commandId campaignId finalCheckpointHash campaignRevision',
        ),
      };
    }
    default:
      return s.fail();
  }
}

/** SQL selects the original accepted subsets. Independently reclassify their
 * portable evidence so a navigation row can never stand in for a receipt. */
export function acceptedFact(family: string, fields: Fields, fact: Fields) {
  switch (family) {
    case 'gm_request_queue_event':
      return s.object(fact['mutation'])['kind'] === 'ENEMY_AUTHORING';
    case 'master_admission_event': {
      const op = s.object(fact['operation']);
      return op['kind'] !== 'GM' || s.object(op['operation'])['kind'] !== 'NAV';
    }
    case 'gm_import_event':
      return s.object(fact['operation'])['kind'] === 'COMMIT';
    case 'hosted_network_command':
      return fields['operation'] !== 'OPEN';
    default:
      return false;
  }
}
