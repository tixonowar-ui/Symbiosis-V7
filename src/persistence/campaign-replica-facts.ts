import { campaignLobbyCommandValue } from '@shared/campaign-lobby.js';
import { storedCampaignLifecycleCommandValue } from '@shared/campaign-lifecycle.js';
import { enemyStoredArtPatchValue } from '@shared/enemy-art.js';
import { localImageMediaType } from '@shared/local-image.js';
import type { CheckedFact, Facts } from './campaign-replica-content.js';
import { npcSourceCauseValue, npcSourceEventId } from './npc-gm-source.js';
import {
  npcArtBlobValue,
  npcAttemptEventEnvelopeValue,
  npcLibraryBlockValue,
  npcScopeValue,
} from './npc-library-records.js';
import {
  enemyAuthoringMutationValue,
  enemyVersionIdentityValue,
  enemyAuthoringReceipt,
} from '@shared/enemy-authoring.js';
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

// Project only after checking the exact bytes. Retaining both full roots of
// every NPC edit or every decoded upload would defeat row-wise verification.
export function checkedAttachment(
  family: string,
  fields: Fields,
  fact: Fields,
  bytes: unknown,
): CheckedFact {
  if (family === 'campaign_enemy_art_upload') {
    if (
      !Buffer.isBuffer(bytes) ||
      bytes.toString('base64') !== fields['bytes'] ||
      localImageMediaType(bytes) !== fields['media_type']
    )
      return s.fail();
    return { fields: { ...fields, bytes: null, byteLength: bytes.length }, fact };
  }
  if (family === 'npc_art') {
    if (npcArtBlobValue(fact).sha256 !== fields['asset_sha256']) return s.fail();
    return { fields: { ...fields, record_json: null }, fact: {} };
  }
  if (family === 'npc_operation') {
    const before = s.object(fact['beforeCheckpoint']);
    const after = s.object(fact['afterCheckpoint']);
    return {
      fields: { ...fields, record_json: null },
      fact: {
        ...fact,
        beforeCheckpoint: null,
        afterCheckpoint: null,
        beforeRevision: s.integer(before['stateRevision']),
        beforeDigest: s.sha(s.canonical(before)),
        afterRevision: s.integer(after['stateRevision']),
        afterDigest: s.sha(s.canonical(after)),
      },
    };
  }
  return { fields, fact };
}

function indexBy(rows: CheckedFact[], column: string) {
  const index = new Map(rows.map((row) => [s.text(row.fields[column]), row]));
  if (index.size !== rows.length) return s.fail();
  return index;
}

function verifyEnemies(campaignId: string, all: Facts) {
  const uploads = indexBy(all('campaign_enemy_art_upload'), 'command_id');
  const templates = indexBy(all('campaign_enemy_template'), 'template_id');
  const versions = indexBy(all('campaign_enemy_version'), 'version_id');
  const history = indexBy(all('campaign_enemy_history'), 'version_id');
  const pointers = indexBy(all('campaign_enemy_current_version'), 'template_id');
  const heads = new Map<string, string>();
  const queue = all('gm_request_queue_event')
    .filter((e) => e.fields['kind'] === 'ENEMY_AUTHORING')
    .sort((a, b) => s.integer(a.fields['event_index']) - s.integer(b.fields['event_index']));
  for (const { fields, fact } of queue) {
    const mutation = enemyAuthoringMutationValue(s.object(fact['mutation'])['cause']);
    const { commandId, payload } = mutation.request;
    if (commandId !== fields['event_id'] || campaignId !== payload.campaignId) return s.fail();
    if (payload.stage === 'ART') {
      const patch = enemyStoredArtPatchValue(payload.data);
      if (patch.operation === 'UPLOAD') {
        const { fields: asset } = uploads.get(commandId) ?? s.fail();
        if (
          asset['byteLength'] !== patch.byteLength ||
          asset['media_type'] !== patch.mediaType ||
          asset['sha256'] !== patch.sha256
        )
          return s.fail();
        uploads.delete(commandId);
      }
    }
    const identity = mutation.committedVersionOrNull;
    if (!identity) continue;
    const { versionId, templateId, version, kind } = identity;
    const stored = versions.get(versionId) ?? s.fail();
    const audit = history.get(versionId) ?? s.fail();
    const template = templates.get(templateId) ?? s.fail();
    const before = audit.fact['before'];
    const previous = heads.get(templateId);
    if (
      !s.same(enemyVersionIdentityValue(stored.fact['identity']), identity) ||
      stored.fields['template_id'] !== templateId ||
      stored.fields['version'] !== version ||
      stored.fact['operationId'] !== commandId ||
      stored.fact['actorId'] !== mutation.authorMasterProfileId ||
      stored.fact['historyId'] !== audit.fields['history_id'] ||
      audit.fields['template_id'] !== templateId ||
      audit.fact['operationId'] !== commandId ||
      !s.same(s.object(audit.fact['after'])['identity'], identity) ||
      template.fields['kind'] !== kind ||
      identity.campaignId !== campaignId ||
      (previous === undefined
        ? version !== 1 || before !== null
        : s.object(before)['versionId'] !== previous || s.object(before)['version'] !== version - 1)
    )
      return s.fail();
    heads.set(templateId, versionId);
    versions.delete(versionId);
    history.delete(versionId);
  }
  if (
    uploads.size ||
    history.size ||
    versions.size ||
    heads.size !== templates.size ||
    heads.size !== pointers.size
  )
    return s.fail();
  for (const [id, current] of heads)
    if (pointers.get(id)?.fields['version_id'] !== current) return s.fail();
}

function verifyNpcOperations(campaignId: string, all: Facts, queue: CheckedFact[]) {
  const operations = indexBy(all('npc_operation'), 'operation_id');
  const attempts = indexBy(all('npc_attempt_event'), 'operation_id');
  const heads = indexBy(all('npc_attempt_head'), 'draft_id');
  const reservations = indexBy(all('npc_identity_reservation'), 'draft_id');
  const latest = new Map<string, CheckedFact>();
  const commits = new Map<string, CheckedFact>();
  for (const [id, row] of [...attempts].sort(
    (a, b) => s.integer(a[1].fields['revision']) - s.integer(b[1].fields['revision']),
  )) {
    const { operationId, attempt, previousSha256OrNull } = npcAttemptEventEnvelopeValue(row.fact);
    const prior = latest.get(attempt.npcDraftId);
    const operation = operations.get(id) ?? s.fail();
    // Only CREATE_V1 reserves a new identity. An OPEN of a later version
    // must retain the existing target rather than consume a second reservation.
    if (!prior && attempt.mode === 'CREATE_V1') {
      const reservation = reservations.get(attempt.npcDraftId) ?? s.fail();
      if (
        reservation.fields['candidate_npc_uuid'] !== attempt.candidateNpcUuid ||
        reservation.fields['create_operation_id'] !== id
      )
        return s.fail();
      reservations.delete(attempt.npcDraftId);
    }
    if (
      operationId !== id ||
      attempt.scope.campaignId !== campaignId ||
      row.fields['draft_id'] !== attempt.npcDraftId ||
      row.fields['revision'] !== attempt.revision ||
      operation.fact['operationId'] !== id ||
      operation.fact['receiptId'] !== operation.fields['receipt_id'] ||
      operation.fact['kind'] !== operation.fields['kind'] ||
      operation.fact['attemptEventSha256'] !== row.fields['record_sha256'] ||
      !s.same(operation.fact['scope'], attempt.scope) ||
      (prior && s.object(prior.fact['attempt'])['candidateNpcUuid'] !== attempt.candidateNpcUuid) ||
      (prior
        ? prior.fields['record_sha256'] !== previousSha256OrNull ||
          s.integer(prior.fields['revision']) + 1 !== attempt.revision
        : attempt.revision !== 0 || previousSha256OrNull !== null)
    )
      return s.fail();
    if (operation.fact['versionOrNull'] !== null) commits.set(id, operation);
    latest.set(attempt.npcDraftId, row);
  }
  if (latest.size !== heads.size || reservations.size || operations.size !== attempts.size)
    return s.fail();
  for (const [draftId, row] of latest) {
    const head = heads.get(draftId) ?? s.fail();
    if (
      head.fields['revision'] !== row.fields['revision'] ||
      head.fields['record_sha256'] !== row.fields['record_sha256']
    )
      return s.fail();
  }
  for (const { fields } of all('npc_child_identity')) {
    const source = attempts.get(s.text(fields['origin_operation_id'])) ?? s.fail();
    if (source.fields['draft_id'] !== fields['origin_draft_id']) return s.fail();
  }
  // Every operation, including an uncommitted draft edit, owns the event
  // immediately after its recorded GM prefix. A version has no pending writes.
  for (const [index, event] of queue.entries()) {
    if (event.fields['kind'] !== 'NPC_SOURCE') continue;
    const cause = npcSourceCauseValue(s.object(event.fact['mutation'])['cause']);
    const operation = operations.get(cause.operationId) ?? s.fail();
    const scope = npcScopeValue(operation.fact['scope']);
    const previous = queue[index - 1] ?? s.fail();
    const prefix = s.object(operation.fact['beforeGmSource'])['queuePrefix'];
    if (
      cause.recordSha256 !== operation.fields['record_sha256'] ||
      scope.gmLocalContextId !== event.fields['context_id'] ||
      scope.ownerDeviceId !== event.fields['owner_device_id'] ||
      npcSourceEventId(scope, cause) !== event.fields['event_id'] ||
      !s.same(prefix, {
        eventId: previous.fields['event_id'],
        recordSha256: previous.fields['record_sha256'],
      })
    )
      return s.fail();
    operations.delete(cause.operationId);
  }
  if (operations.size) return s.fail();
  return commits;
}

export function assertReplicaAssets(campaignId: string, all: Facts, queue: CheckedFact[]) {
  verifyEnemies(campaignId, all);
  const commits = verifyNpcOperations(campaignId, all, queue);
  const art = indexBy(all('npc_art'), 'asset_sha256');
  const used = new Set<string>();
  const pointers = indexBy(all('npc_current_head'), 'npc_uuid');
  const heads = new Map<string, CheckedFact>();
  const versions = [...all('npc_version')].sort(
    (a, b) => s.integer(a.fields['library_revision']) - s.integer(b.fields['library_revision']),
  );
  const checkpoints = [...all('npc_library_checkpoint')].sort(
    (a, b) => s.integer(a.fields['library_revision']) - s.integer(b.fields['library_revision']),
  );
  if (versions.length !== checkpoints.length || commits.size !== versions.length) return s.fail();
  for (const [i, row] of versions.entries()) {
    const { fields, fact } = row;
    const id = s.text(fields['npc_uuid']);
    const operation = s.text(fields['operation_id']);
    const commit = commits.get(operation) ?? s.fail();
    const sha256 = s.hash(fields['record_sha256']);
    const hash = s.hash(s.object(fact['art'])['sha256']);
    const checkpoint = checkpoints[i]!;
    const block = npcLibraryBlockValue(checkpoint.fact);
    const prior = heads.get(id);
    if (
      fields['library_revision'] !== i + 1 ||
      fact['libraryRevision'] !== i + 1 ||
      fields['version'] !== fact['version'] ||
      fact['npcUuid'] !== id ||
      fact['operationId'] !== operation ||
      !s.same(commit.fact['versionOrNull'], { npcUuid: id, version: fields['version'], sha256 }) ||
      !art.has(hash) ||
      block.libraryRevision !== i + 1 ||
      checkpoint.fields['library_revision'] !== i + 1 ||
      block.campaignId !== campaignId ||
      checkpoint.fields['checkpoint_id'] !== block.checkpointId ||
      (prior
        ? prior.fields['record_sha256'] !== fact['previousVersionSha256OrNull'] ||
          s.integer(prior.fields['version']) + 1 !== fields['version']
        : fields['version'] !== 1 || fact['previousVersionSha256OrNull'] !== null)
    )
      return s.fail();
    used.add(hash);
    heads.set(id, row);
    commits.delete(operation);
    if (
      block.versions.length !== i + 1 ||
      block.heads.length !== heads.size ||
      !s.same(block.artSha256s, [...used].sort()) ||
      !block.versions.some(
        (v) => v.sha256 === sha256 && v.npcUuid === id && v.version === fields['version'],
      ) ||
      block.heads.some((h) => heads.get(h.npcUuid)?.fields['record_sha256'] !== h.sha256)
    )
      return s.fail();
  }
  if (commits.size || used.size !== art.size || heads.size !== pointers.size) return s.fail();
  for (const [id, row] of heads) {
    const pointer = pointers.get(id) ?? s.fail();
    if (
      pointer.fields['record_sha256'] !== row.fields['record_sha256'] ||
      pointer.fields['version'] !== row.fields['version']
    )
      return s.fail();
  }
}
