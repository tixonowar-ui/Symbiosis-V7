import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { CampaignArchiveSummary } from '@shared/campaign-archive.js';
import type { JsonObject, RevisionVector } from '@shared/wire-protocol.js';
import {
  readActiveLocalGmContext,
  readCampaignOwnerBinding,
  readLocalGmProfile,
  readCampaignCreationCursor,
  type CampaignCreationCursor,
  type CampaignPrivateOwnerValidator,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import {
  admissionDecisionStorage,
  type AdmissionPublicationRules,
} from './campaign-admission-decision.js';
import { campaignCheckpointParts } from './campaign-lifecycle-state.js';
import {
  campaignLifecycleEventKind,
  readCampaignLifecycleLedger,
} from './campaign-lifecycle-ledger.js';
import { checkImportSeal, sealImport } from './gm-character-import.js';
import { readAppliedMigrationVersion } from './migrations/index.js';
import {
  networkApplicationStorage as s,
  type NetworkStoreGuard,
} from './network-local-application.js';
import {
  advanceRevisions,
  commitCampaignCheckpoint,
  loadCampaignCheckpoint,
  type CampaignCheckpoint,
} from './store.js';

type Db = Database.Database;
type Scope = GmRequestReviewScope;
const PURPOSE = 'UI-CMD-CAMPAIGN-FINISH/v1';

/** Private to the authenticated host. Only the counts and public hash go to CMP-013. */
export interface CampaignFinishGuardSource {
  readonly campaignRevision: number;
  readonly finalCheckpointHash: string;
  readonly effectiveVerifier: JsonObject;
  readonly masterProfileId: string;
  readonly masterAuthorityRevision: number;
}
export interface CampaignFinishPreview extends CampaignFinishGuardSource {
  readonly activeCopyCount: number;
  readonly totalCopyCount: number;
}
export interface CampaignFinishRequest {
  readonly campaignId: string;
  readonly commandId: string;
  readonly expectedRevisions: RevisionVector;
  readonly expectedCampaignRevision: number;
  readonly finalCheckpointHash: string;
}
interface Allocations {
  readonly archiveId: string;
  readonly receiptId: string;
  readonly checkpointId: string;
  readonly completedAt: string;
}
export interface CampaignFinishReceipt extends Allocations {
  readonly commandId: string;
  readonly campaignId: string;
  readonly finalCheckpointHash: string;
  readonly campaignRevision: number;
}
interface Finished {
  readonly masterProfileId: string;
  readonly masterAuthorityRevision: number;
  readonly effectiveVerifier: JsonObject;
  readonly request: CampaignFinishRequest;
  readonly receipt: CampaignFinishReceipt;
}

interface FinishEvent {
  readonly schemaVersion: 1;
  readonly scope: Scope;
  readonly cursor: CampaignCreationCursor;
  readonly contextProjectionRevision: number;
  readonly masterProfileId: string;
  readonly masterAuthorityRevision: number;
  readonly verifierSha256: string;
  readonly request: CampaignFinishRequest;
  readonly beforeCheckpoint: CampaignCheckpoint;
  readonly beforeCheckpointSha256: string;
  readonly afterCheckpointSha256: string;
  readonly historySha256: string;
  readonly receipt: CampaignFinishReceipt;
}
function checkedScope(value: Scope): Scope {
  const x = s.object(value, ['ownerDeviceId', 'gmLocalContextId', 'campaignId']);
  return {
    ownerDeviceId: s.uuid(x['ownerDeviceId']),
    gmLocalContextId: s.text(x['gmLocalContextId']),
    campaignId: s.uuid(x['campaignId']),
  };
}
function checkedRequest(value: CampaignFinishRequest): CampaignFinishRequest {
  const x = s.object(value, [
    'campaignId',
    'commandId',
    'expectedRevisions',
    'expectedCampaignRevision',
    'finalCheckpointHash',
  ]);
  const expectedRevisions = s.vector(x['expectedRevisions']);
  for (const n of [
    expectedRevisions.stateRevision,
    expectedRevisions.projectionRevision,
    expectedRevisions.actorVisibilityRevision,
  ])
    s.increment(n);
  return {
    campaignId: s.uuid(x['campaignId']),
    commandId: s.uuid(x['commandId']),
    expectedRevisions,
    expectedCampaignRevision: s.integer(x['expectedCampaignRevision']),
    finalCheckpointHash: s.hash(x['finalCheckpointHash']),
  };
}
function identities(commandId: string, values: Allocations) {
  const completedAt = s.text(values.completedAt);
  if (
    !Number.isFinite(Date.parse(completedAt)) ||
    new Date(completedAt).toISOString() !== completedAt
  )
    return s.fail();
  const ids = [
    commandId,
    s.uuid(values.receiptId),
    s.uuid(values.checkpointId),
    s.uuid(values.archiveId),
  ];
  if (new Set(ids).size !== ids.length) return s.fail('IDEMPOTENCY_CONFLICT');
  return ids;
}

/** Preserve the field order of buildCampaignSnapshot and every embedded payload byte.
 * Only ACTIVE advances to ARCHIVED in the campaign copy lifecycle (Atlas, ADR 0101). */
function plan(before: CampaignCheckpoint) {
  const { campaign, snapshot, payload } = campaignCheckpointParts(before);
  if (payload['campaignId'] !== before.campaignId) return s.fail();
  const copies = snapshot['campaignCharacterCopies'];
  if (!Array.isArray(copies)) return s.fail();
  let activeCopyCount = 0;
  const campaignCharacterCopies = copies.map((value: unknown) => {
    const row = s.object(value, [
      'campaignCharacterId',
      'sourceUuid',
      'lifecycleState',
      'payloadJson',
    ]);
    const state = row['lifecycleState'];
    if (state !== 'ACTIVE' && state !== 'PROPOSED' && state !== 'DECLINED') return s.fail();
    if (state === 'ACTIVE') activeCopyCount++;
    return {
      campaignCharacterId: s.text(row['campaignCharacterId']),
      sourceUuid: s.text(row['sourceUuid']),
      lifecycleState: state === 'ACTIVE' ? 'ARCHIVED' : state,
      payloadJson: s.text(row['payloadJson']),
    };
  });
  const snapshotJson = JSON.stringify({
    campaign: {
      campaignId: before.campaignId,
      lifecycleState: 'IMMUTABLE_ARCHIVE',
      payloadJson: s.text(campaign['payloadJson']),
    },
    campaignCharacterCopies,
  });
  const checkpoint: CampaignCheckpoint = {
    campaignId: before.campaignId,
    snapshotJson,
    stateRevision: s.increment(before.stateRevision),
    projectionRevision: s.increment(before.projectionRevision),
    actorVisibilityRevision: s.increment(before.actorVisibilityRevision),
  };
  return {
    checkpoint,
    title: s.text(s.object(payload['metadata'])['title']),
    baselineVersion: s.text(payload['baselineVersion']),
    activeCopyCount,
    totalCopyCount: copies.length,
    finalCheckpointHash: s.sha(snapshotJson),
  };
}

/** Live admission and NPC readers deliberately require a live checkpoint.
 * Bind the relational evidence they verified at Finish so that offline reads can
 * detect changed rows, missing links and orphan appends without reviving that scope.
 * Sorting digests avoids depending on SQL rowid or a particular query plan. */
const DIRECT = [
  'campaign_creation_command',
  'campaign_private_owner',
  'gm_request_queue_view',
  'gm_request_queue_event',
  'gm_admission_view',
  'gm_admission_view_event',
  'hosted_device_request',
  'hosted_device_request_decision',
  'hosted_device_request_lane_binding',
  'hosted_technical_session',
  'hosted_network_command',
  'hosted_import_recipient',
  'campaign_admission_batch',
  'campaign_admission_gm_decision',
  'campaign_admission_player_decision',
  'campaign_admission_checkpoint_event',
  'campaign_admission_copy',
  'campaign_admission_group',
  'campaign_admission_controller',
  'campaign_lobby_event',
  'campaign_lobby_head',
  'campaign_peace_scene',
  'campaign_lifecycle_event',
  'campaign_lifecycle_head',
  'campaign_disconnect_retry',
  'npc_attempt_event',
  'npc_attempt_head',
  'npc_identity_reservation',
  'npc_child_identity',
  'npc_art',
  'npc_version',
  'npc_current_head',
  'npc_library_checkpoint',
  'npc_operation',
  'campaign_enemy_template',
  'campaign_enemy_version',
  'campaign_enemy_history',
  'campaign_enemy_art_upload',
  'gm_import_event',
  'gm_import_head',
  'gm_import_candidate',
  'gm_import_link',
  'gm_import_link_event',
  'master_admission_event',
  'master_admission_head',
  'master_admission_identity',
  'master_admission_controller',
];
const TABLES = [
  ...DIRECT.map((name) => name + ' WHERE campaign_id=?'),
  // A peer key is pinned on first OPEN and reused by other campaigns on this installation.
  'hosted_network_peer WHERE (host_owner_device_id,peer_device_id) IN (SELECT host_owner_device_id,peer_device_id FROM hosted_technical_session WHERE campaign_id=?)',
  ...['campaign_admission_event', 'campaign_admission_identity', 'campaign_admission_head'].map(
    (name) =>
      name +
      ' WHERE admission_batch_id IN (SELECT admission_batch_id FROM campaign_admission_batch WHERE campaign_id=?)',
  ),
  'campaign_admission_inventory WHERE campaign_character_id IN (SELECT campaign_character_id FROM campaign_admission_copy WHERE campaign_id=?)',
  'campaign_enemy_current_version WHERE template_id IN (SELECT template_id FROM campaign_enemy_template WHERE campaign_id=?)',
  'campaign_draft WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
  'campaign_draft_update WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
];
function historyHash(db: Db, id: string) {
  const tables = TABLES.map((query) => {
    const hashes: string[] = [];
    for (const row of db
      .prepare<[string], Record<string, unknown>>('SELECT * FROM ' + query)
      .iterate(id)) {
      if (Buffer.isBuffer(row['bytes'])) {
        const digest = createHash('sha256').update(row['bytes']).digest('hex');
        if (digest !== row['sha256']) return s.fail();
        row['bytes'] = digest;
      }
      hashes.push(s.sha(s.canonical(row)));
    }
    return [query.split(' ')[0], hashes.sort()];
  });
  return s.sha(s.canonical(tables));
}

function owner(db: Db, scope: Scope) {
  const binding = readCampaignOwnerBinding(db, scope.gmLocalContextId, scope.campaignId);
  const profile = readLocalGmProfile(db, scope.ownerDeviceId) ?? s.fail('FOREIGN_OWNER');
  if (
    binding.ownerDeviceId !== scope.ownerDeviceId ||
    profile.masterProfileId !== binding.masterProfileId
  )
    return s.fail('FOREIGN_OWNER');
  return { profile, binding };
}
function active(db: Db, scope: Scope) {
  if (
    readActiveLocalGmContext(db, scope.ownerDeviceId)?.gmLocalContextId !== scope.gmLocalContextId
  )
    return s.fail('FOREIGN_OWNER');
}
function source(
  db: Db,
  scope: Scope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
) {
  if (readAppliedMigrationVersion(db) !== 31) return s.fail('UNAVAILABLE');
  if (s.at(db, 'campaign_finish', 'campaign_id', scope.campaignId) !== undefined)
    return s.fail('UNAVAILABLE');
  active(db, scope);
  const { profile } = owner(db, scope);
  const { source: current, historyOrNull } = admissionDecisionStorage.readSourceAndHistory(
    db,
    scope,
    validate,
    () => rules,
  );
  const { cursor } = current;
  if (cursor.kind !== 'QUEUE' || cursor.targetId !== scope.campaignId || cursor.formId !== 'GM-001')
    return s.fail('UNAVAILABLE');
  const history = historyOrNull ?? s.fail();
  const before = history.checkpoint;
  if (before.stateRevision !== current.currentCampaign.stateRevision)
    return s.fail('SOURCE_CHANGED');
  const { checkpoint, activeCopyCount, totalCopyCount, finalCheckpointHash } = plan(before);
  const proof: CampaignFinishGuardSource = {
    masterProfileId: profile.masterProfileId,
    masterAuthorityRevision: profile.masterAuthorityRevision,
    effectiveVerifier: history.lifecycleOrNull?.effectiveVerifier ?? s.fail(),
    campaignRevision: before.stateRevision,
    finalCheckpointHash,
  };
  return { cursor, before, checkpoint, activeCopyCount, totalCopyCount, proof };
}
export function readCampaignFinishPreview(
  db: Db,
  value: Scope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
): CampaignFinishPreview {
  const scope = s.input(() => checkedScope(value));
  return s.read(db, scope.ownerDeviceId, () => {
    const { proof, activeCopyCount, totalCopyCount } = source(db, scope, validate, rules);
    return { ...proof, activeCopyCount, totalCopyCount };
  });
}

/** Routing hint only. Even a damaged archive must still reach verification. */
export function hasCampaignFinishEvidence(db: Db, gmLocalContextId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM campaign_private_owner o
       JOIN campaign c ON c.campaign_id=o.campaign_id
       LEFT JOIN campaign_finish f ON f.campaign_id=o.campaign_id
       WHERE o.context_id=? AND (f.campaign_id IS NOT NULL OR c.lifecycle_state='IMMUTABLE_ARCHIVE')
       LIMIT 1`,
      )
      .get(gmLocalContextId) !== undefined
  );
}

/** Startup and APP-011 have no pending GM command. They still verify the whole seal
 * and historical owner without selecting an active profile on someone else's behalf. */
export function verifiedCampaignFinish(
  db: Db,
  value: Scope,
):
  | (Finished & {
      readonly cursor: CampaignCreationCursor;
      readonly contextProjectionRevision: number;
      readonly baselineVersion: string;
      readonly historySha256: string;
      readonly archive: CampaignArchiveSummary;
    })
  | null {
  if (!db.inTransaction) return db.transaction(() => verifiedCampaignFinish(db, value)).deferred();
  if (!db.prepare('SELECT 1 FROM schema_migration WHERE version=31').get()) return null;
  const id = value.campaignId;
  const row = s.at(db, 'campaign_finish', 'campaign_id', id);
  if (row === undefined) {
    if (s.at(db, 'campaign', 'campaign_id', id)?.['lifecycle_state'] === 'IMMUTABLE_ARCHIVE')
      return s.fail();
    return null;
  }
  const scope = checkedScope(value);
  if (readAppliedMigrationVersion(db) !== 31) return s.fail();
  const event = s.parseCanonicalObject(s.text(row['record_json'])) as unknown as FinishEvent;
  checkImportSeal(db, scope.ownerDeviceId, PURPOSE, event, s.text(row['signature']));
  const { binding, profile } = owner(db, scope);
  if (
    !s.same(scope, event.scope) ||
    event.masterProfileId !== profile.masterProfileId ||
    event.masterAuthorityRevision !== profile.masterAuthorityRevision
  )
    return s.fail('FOREIGN_OWNER');
  const { cursor, receipt, beforeCheckpoint: before } = event;
  const request = checkedRequest(event.request);
  identities(request.commandId, receipt);
  const {
    checkpoint,
    finalCheckpointHash,
    baselineVersion,
    title,
    activeCopyCount,
    totalCopyCount,
  } = plan(before);
  const ledger = readCampaignLifecycleLedger(db, id);
  const effectiveVerifier =
    ledger.findLast((e) => e.passwordTransitionOrNull !== null)?.passwordTransitionOrNull
      ?.afterVerifier ?? binding.verifier;
  if (
    event.schemaVersion !== 1 ||
    before.campaignId !== id ||
    request.campaignId !== id ||
    request.expectedCampaignRevision !== before.stateRevision ||
    request.finalCheckpointHash !== finalCheckpointHash ||
    cursor.ownerDeviceId !== scope.ownerDeviceId ||
    cursor.gmLocalContextId !== scope.gmLocalContextId ||
    cursor.kind !== 'QUEUE' ||
    cursor.targetId !== id ||
    cursor.formId !== 'GM-001' ||
    receipt.campaignId !== id ||
    receipt.commandId !== request.commandId ||
    receipt.campaignRevision !== checkpoint.stateRevision ||
    receipt.finalCheckpointHash !== finalCheckpointHash ||
    row['archive_id'] !== receipt.archiveId ||
    row['checkpoint_id'] !== receipt.checkpointId ||
    row['receipt_id'] !== receipt.receiptId ||
    row['command_id'] !== request.commandId ||
    row['completed_at'] !== receipt.completedAt ||
    row['final_checkpoint_hash'] !== finalCheckpointHash ||
    event.verifierSha256 !== s.sha(s.canonical(effectiveVerifier)) ||
    event.beforeCheckpointSha256 !== s.sha(s.canonical(before)) ||
    event.afterCheckpointSha256 !== s.sha(s.canonical(checkpoint)) ||
    !s.same(checkpoint, loadCampaignCheckpoint(db, id)) ||
    event.historySha256 !== historyHash(db, id)
  )
    return s.fail();
  return {
    request,
    receipt,
    cursor,
    contextProjectionRevision: s.integer(event.contextProjectionRevision),
    baselineVersion,
    historySha256: event.historySha256,
    archive: {
      archiveId: receipt.archiveId,
      campaignId: id,
      title,
      completedAt: receipt.completedAt,
      finalCheckpointHash,
      campaignRevision: receipt.campaignRevision,
      archivedCopyCount: activeCopyCount,
      totalCopyCount,
      history: ledger.map((entry) => {
        const { campaignRevision } = entry.receipt;
        if (!s.same(entry.scope, scope) || campaignRevision >= receipt.campaignRevision)
          return s.fail();
        return { kind: campaignLifecycleEventKind(entry), campaignRevision };
      }),
    },
    effectiveVerifier,
    masterProfileId: profile.masterProfileId,
    masterAuthorityRevision: profile.masterAuthorityRevision,
  };
}

/** A physical seat can still refer to A when its GM created and completed B
 * without binding another player. Only a later signed visit of that same GM
 * can justify the native menu. Timestamps and SQL row order are not authority. */
function latestFinishedVisit(
  db: Db,
  ownerDeviceId: string,
  gmLocalContextId: string,
  previousCampaignId?: string,
) {
  if (!db.prepare('SELECT 1 FROM schema_migration WHERE version=31').get()) return null;
  return s.read(db, ownerDeviceId, () => {
    const activeContext = readActiveLocalGmContext(db, ownerDeviceId);
    if (activeContext?.gmLocalContextId !== gmLocalContextId) return null;
    const cursor = readCampaignCreationCursor(db, gmLocalContextId);
    if (cursor.kind !== 'MENU' && cursor.kind !== 'DRAFT') return null;
    const rows = db
      .prepare<[string], { campaign_id: string }>(
        'SELECT campaign_id FROM campaign_private_owner WHERE context_id=?',
      )
      .all(gmLocalContextId);
    let latest: ReturnType<typeof verifiedCampaignFinish> = null;
    let previousFound = previousCampaignId === undefined;
    const seen = new Set<number>();
    for (const { campaign_id: campaignId } of rows) {
      const saved = verifiedCampaignFinish(db, { ownerDeviceId, gmLocalContextId, campaignId });
      if (!saved) continue;
      if (campaignId === previousCampaignId) previousFound = true;
      if (seen.has(saved.contextProjectionRevision)) return s.fail();
      seen.add(saved.contextProjectionRevision);
      if (!latest || saved.contextProjectionRevision > latest.contextProjectionRevision)
        latest = saved;
    }
    if (
      !latest ||
      !previousFound ||
      latest.receipt.campaignId === previousCampaignId ||
      latest.contextProjectionRevision >= activeContext.projectionRevision
    )
      return null;
    return latest.receipt.campaignId;
  });
}
export function readLaterFinishedVisit(db: Db, previous: Scope) {
  return latestFinishedVisit(
    db,
    previous.ownerDeviceId,
    previous.gmLocalContextId,
    previous.campaignId,
  );
}
export function hasFinishedGmVisit(
  db: Db,
  ownerDeviceId: string,
  gmLocalContextId: string,
): boolean {
  return latestFinishedVisit(db, ownerDeviceId, gmLocalContextId) !== null;
}

/** A terminal reply can only be delivered to the same current authenticated visit. */
export function readCampaignFinish(db: Db, value: Scope): Finished | null {
  const scope = s.input(() => checkedScope(value));
  return s.read(db, scope.ownerDeviceId, () => {
    const saved = verifiedCampaignFinish(db, scope);
    if (!saved) return null;
    active(db, scope);
    if (
      readActiveLocalGmContext(db, scope.ownerDeviceId)?.projectionRevision !==
        saved.contextProjectionRevision ||
      !s.same(saved.cursor, readCampaignCreationCursor(db, scope.gmLocalContextId))
    )
      return s.fail('UNAVAILABLE');
    return {
      request: saved.request,
      receipt: saved.receipt,
      masterProfileId: saved.masterProfileId,
      masterAuthorityRevision: saved.masterAuthorityRevision,
      effectiveVerifier: saved.effectiveVerifier,
    };
  });
}

/** A second tab may leave CMP-012 while the issuer is still recovering its receipt.
 * A later draft or campaign has its own cursor. This lookup grants no campaign authority. */
export function readReleasedFinishReceipt(
  db: Db,
  ownerDeviceId: string,
  gmLocalContextId: string,
  commandId: string,
) {
  return s.read(db, ownerDeviceId, () => {
    const cursor = readCampaignCreationCursor(db, gmLocalContextId);
    if (
      cursor.ownerDeviceId !== ownerDeviceId ||
      !['MENU', 'DRAFT', 'CAMPAIGN', 'QUEUE', 'ADMISSION'].includes(cursor.kind)
    )
      return null;
    const hit = db
      .prepare<[string], { campaign_id: string }>(
        'SELECT campaign_id FROM campaign_finish WHERE command_id=?',
      )
      .get(commandId);
    if (!hit) return null;
    if (cursor.kind !== 'MENU' && cursor.kind !== 'DRAFT' && cursor.targetId === hit.campaign_id)
      return null;
    const scope = { ownerDeviceId, gmLocalContextId, campaignId: hit.campaign_id };
    const visit = readActiveLocalGmContext(db, ownerDeviceId);
    if (visit?.gmLocalContextId !== gmLocalContextId) return null;
    const saved = verifiedCampaignFinish(db, scope) ?? s.fail();
    if (
      saved.receipt.commandId !== commandId ||
      saved.contextProjectionRevision >= visit.projectionRevision
    )
      return s.fail();
    return {
      scope,
      receipt: saved.receipt,
      request: saved.request,
      masterAuthorityRevision: saved.masterAuthorityRevision,
    };
  });
}

/** The privileged verifier and the signed child-panel vector are rechecked
 * by the synchronous host guard inside this transaction. No password crosses it. */
export function commitCampaignFinish(
  db: Db,
  value: Scope,
  requestValue: CampaignFinishRequest,
  allocations: Allocations,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
  guard: NetworkStoreGuard<CampaignFinishGuardSource>,
  afterCheckpoint?: (checkpoint: CampaignCheckpoint, receipt: CampaignFinishReceipt) => void,
): { receipt: CampaignFinishReceipt; replayed: boolean } {
  if (
    db.inTransaction ||
    (afterCheckpoint !== undefined &&
      Object.prototype.toString.call(afterCheckpoint) !== '[object Function]')
  )
    return s.fail('INVALID_INPUT');
  const scope = s.input(() => checkedScope(value));
  const request = s.input(() => checkedRequest(requestValue));
  if (scope.campaignId !== request.campaignId) return s.fail('FOREIGN_OWNER');
  const id = scope.campaignId;
  const known = s.read(db, scope.ownerDeviceId, () => {
    const old = readCampaignFinish(db, scope);
    if (!old) return null;
    if (!s.same(old.request, request)) return s.fail('IDEMPOTENCY_CONFLICT');
    s.guarded(
      db,
      guard,
      {
        masterProfileId: old.masterProfileId,
        masterAuthorityRevision: old.masterAuthorityRevision,
        effectiveVerifier: old.effectiveVerifier,
        campaignRevision: request.expectedCampaignRevision,
        finalCheckpointHash: request.finalCheckpointHash,
      },
      'REPLAY',
    );
    return { receipt: old.receipt, replayed: true };
  });
  if (known !== null) return known;
  const fresh = s.input(() => {
    const x = s.object(allocations, ['archiveId', 'receiptId', 'checkpointId', 'completedAt']);
    return {
      archiveId: s.uuid(x['archiveId']),
      receiptId: s.uuid(x['receiptId']),
      checkpointId: s.uuid(x['checkpointId']),
      completedAt: s.text(x['completedAt']),
    };
  });
  const ids = s.input(() => identities(request.commandId, fresh));
  return s.safe(() => {
    const { result } = commitCampaignCheckpoint<{
      receipt: CampaignFinishReceipt;
      checkpoint: CampaignCheckpoint;
      expectedWrites: number;
    }>(
      db,
      id,
      () => {
        const { proof, before, cursor, checkpoint, activeCopyCount } = source(
          db,
          scope,
          validate,
          rules,
        );
        if (
          request.expectedCampaignRevision !== proof.campaignRevision ||
          request.finalCheckpointHash !== proof.finalCheckpointHash
        )
          return s.fail('STALE_REVISION');
        for (const identity of ids) s.assertUnused(db, identity);
        const receipt: CampaignFinishReceipt = {
          ...fresh,
          commandId: request.commandId,
          campaignId: id,
          finalCheckpointHash: proof.finalCheckpointHash,
          campaignRevision: checkpoint.stateRevision,
        };
        const event: FinishEvent = {
          schemaVersion: 1,
          scope,
          cursor,
          contextProjectionRevision: (readActiveLocalGmContext(db, scope.ownerDeviceId) ?? s.fail())
            .projectionRevision,
          masterProfileId: proof.masterProfileId,
          masterAuthorityRevision: proof.masterAuthorityRevision,
          verifierSha256: s.sha(s.canonical(proof.effectiveVerifier)),
          request,
          beforeCheckpoint: before,
          beforeCheckpointSha256: s.sha(s.canonical(before)),
          afterCheckpointSha256: s.sha(s.canonical(checkpoint)),
          historySha256: historyHash(db, id),
          receipt,
        };
        const signature = sealImport(db, scope.ownerDeviceId, PURPOSE, event);
        s.guarded(db, guard, proof, 'APPLY');
        const writes = s.changes(db);
        const { campaign } = campaignCheckpointParts(before);
        const copies = db
          .prepare(
            "UPDATE campaign_character_copy SET lifecycle_state='ARCHIVED' WHERE campaign_id=? AND lifecycle_state='ACTIVE'",
          )
          .run(id);
        if (copies.changes !== activeCopyCount) return s.fail('SOURCE_CHANGED');
        // The archived state itself also fences writes if the terminal row is lost.
        advanceRevisions(
          db,
          { entity: 'campaign', entityId: id },
          { stateChanged: true, projectionChanged: true, actorVisibilityChanged: true },
        );
        const updated = db
          .prepare(
            "UPDATE campaign SET lifecycle_state='IMMUTABLE_ARCHIVE' WHERE campaign_id=? AND lifecycle_state=? AND payload_json=?",
          )
          .run(id, campaign['lifecycleState'], campaign['payloadJson']);
        if (updated.changes !== 1) return s.fail('SOURCE_CHANGED');
        const inserted = db
          .prepare('INSERT INTO campaign_finish VALUES (?,?,?,?,?,?,?,?,?)')
          .run(
            id,
            fresh.archiveId,
            request.commandId,
            fresh.receiptId,
            fresh.checkpointId,
            fresh.completedAt,
            proof.finalCheckpointHash,
            s.canonical(event),
            signature,
          );
        if (
          inserted.changes !== 1 ||
          !db.inTransaction ||
          s.changes(db) !== writes + activeCopyCount + 3
        )
          return s.fail('SOURCE_CHANGED');
        return { receipt, checkpoint, expectedWrites: writes + activeCopyCount + 4 };
      },
      (saved, actual) => {
        // One additional UPSERT is owned by commitCampaignCheckpoint. Verify its
        // physical row before allowing the seat journal to acknowledge a release.
        if (
          !db.inTransaction ||
          s.changes(db) !== saved.expectedWrites ||
          !s.same(saved.checkpoint, actual) ||
          !s.same(loadCampaignCheckpoint(db, id), actual)
        )
          return s.fail('SOURCE_CHANGED');
        if (afterCheckpoint !== undefined) {
          const response: unknown = afterCheckpoint(
            Object.freeze({ ...actual }),
            Object.freeze({ ...saved.receipt }),
          );
          if (response !== undefined || !db.inTransaction) return s.fail('INVALID_INPUT');
        }
        const verified = readCampaignFinish(db, scope);
        if (
          !verified ||
          !s.same(verified.receipt, saved.receipt) ||
          !s.same(verified.request, request)
        )
          return s.fail('SOURCE_CHANGED');
      },
    );
    return { receipt: result.receipt, replayed: false };
  });
}
