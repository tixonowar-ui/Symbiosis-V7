import { enemyStoredArtPatchValue } from '@shared/enemy-art.js';
import { enemyAuthoringMutationValue, enemyVersionIdentityValue } from '@shared/enemy-authoring.js';
import { localImageMediaType } from '@shared/local-image.js';
import type { CheckedFact, Facts } from './campaign-replica-content.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import type { Fields } from './campaign-replica-facts.js';
import { npcSourceCauseValue, npcSourceEventId } from './npc-gm-source.js';
import {
  npcArtBlobValue,
  npcAttemptEventEnvelopeValue,
  npcLibraryBlockValue,
  npcScopeValue,
} from './npc-library-records.js';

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
    const after = fact['versionOrNull'] === null ? null : s.object(fact['afterCheckpoint']);
    return {
      fields: { ...fields, record_json: null },
      fact: {
        ...fact,
        beforeCheckpoint: null,
        afterCheckpoint: null,
        afterRevision: after?.['stateRevision'] ?? null,
        afterDigest: after ? s.sha(s.canonical(after)) : null,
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
