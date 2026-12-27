import { createPublicKey } from 'node:crypto';
import { verifiedCampaignRetries } from './campaign-lifecycle.js';
import { verifyCheckpointEnemyEvidence } from './enemy-authoring-store.js';
import { verifyCheckpointSessions } from './network-device-request.js';
import { verifyCheckpointRegistrations } from './import-recipient.js';
import type Database from 'better-sqlite3';
import type {
  CampaignCheckpointState,
  CampaignCheckpointVersion,
} from '@shared/campaign-checkpoint-history.js';
import { campaignDayPhase, initialCampaignTimeValue } from '@shared/campaign-lobby.js';
import {
  acceptedOperations,
  assertEvidencePrefix,
  campaignEvidence,
  type CampaignEvidence,
} from './campaign-checkpoint-evidence.js';
import { readCampaignOwnerBinding, readLocalGmProfile } from './campaign-creation.js';
import { saveReplicaSource } from './campaign-replica-version.js';
import { assertReplicaSourcePrefix } from './campaign-replica-history.js';
import { assertReplicaWritable } from './campaign-replica-journal.js';
import { readCampaignLifecycleLedger } from './campaign-lifecycle-ledger.js';
import { campaignCheckpointParts } from './campaign-lifecycle-state.js';
import { readCampaignLobbyLedger } from './campaign-lobby.js';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import { readAppliedMigrationVersion } from './migrations/index.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import {
  loadCampaignCheckpoint,
  validateCheckpointAdvance,
  type CampaignCheckpoint,
} from './store.js';

type Db = Database.Database;
type Origin = 'CREATED' | 'MIGRATED';
const VERSION = 'CAMPAIGN-CHECKPOINT-VERSION/v1';
const HEAD = 'CAMPAIGN-CHECKPOINT-HEAD/v1';
const LEGACY = 'CAMPAIGN-CHECKPOINT-MIGRATION-32/v1';
function legacyBody(checkpoint: CampaignCheckpoint, creation: string, json: string) {
  return {
    campaignId: checkpoint.campaignId,
    creation,
    checkpointSha256: s.sha(s.canonical(checkpoint)),
    frontierSha256: s.sha(json),
  };
}

/** Called only inside migration 32. This authenticates the absence of earlier
 * versions on that installation, not the semantic validity of the old data.
 * An installation without its original identity cannot certify an origin. */
export function bindLegacyCheckpointOrigins(db: Db) {
  if (!enabled(db)) return s.fail('INVALID_INPUT');
  const legacy = db
    .prepare<[], { campaign_id: string; legacy_creation_sha256: string; owner_device_id: string }>(
      `SELECT o.campaign_id,o.legacy_creation_sha256,p.owner_device_id
     FROM campaign_checkpoint_origin o JOIN campaign_private_owner b USING(campaign_id)
     JOIN local_gm_profile p USING(profile_id) JOIN device_installation_identity i USING(owner_device_id)
     WHERE o.origin_kind='LEGACY'`,
    )
    .all();
  for (const row of legacy) {
    const id = row.campaign_id;
    const checkpoint = loadCampaignCheckpoint(db, id);
    const json = s.canonical(evidence(db, id));
    const signature = sealImport(
      db,
      row.owner_device_id,
      LEGACY,
      legacyBody(checkpoint, row.legacy_creation_sha256, json),
    );
    const before = s.changes(db);
    const changed = db
      .prepare(
        "UPDATE campaign_checkpoint_origin SET legacy_evidence_json=?, legacy_signature=? WHERE campaign_id=? AND origin_kind='LEGACY' AND legacy_evidence_json IS NULL AND legacy_signature IS NULL",
      )
      .run(json, signature, id);
    if (changed.changes !== 1 || s.changes(db) !== before + 1) return s.fail('SOURCE_CHANGED');
  }
}

function enabled(db: Db) {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  const version = readAppliedMigrationVersion(db);
  if (version === 32 || version === 33) return true;
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name IN ('campaign_checkpoint_origin','campaign_checkpoint_version','campaign_checkpoint_head')",
      )
      .get()
  )
    return s.fail();
  return false;
}

function source(db: Db, campaignId: string) {
  const owner = s.at(db, 'campaign_private_owner', 'campaign_id', campaignId) ?? s.fail();
  const gmLocalContextId = s.text(owner['context_id']);
  const binding = readCampaignOwnerBinding(db, gmLocalContextId, campaignId);
  const profile = readLocalGmProfile(db, binding.ownerDeviceId) ?? s.fail();
  if (profile.masterProfileId !== binding.masterProfileId) return s.fail('FOREIGN_OWNER');
  const identity =
    readDeviceInstallationIdentity(db, profile.ownerDeviceId) ?? s.fail('UNAVAILABLE');
  const publicKey = createPublicKey({
    key: Buffer.from(identity.publicKeySpkiBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const authority = {
    ...profile,
    gmLocalContextId,
    installationFingerprint: identity.keyFingerprintSha256,
  };
  const lobby = readCampaignLobbyLedger(db, campaignId);
  const lifecycle = readCampaignLifecycleLedger(db, campaignId);
  verifiedCampaignRetries(db, campaignId, lifecycle);
  const scope = { ownerDeviceId: profile.ownerDeviceId, gmLocalContextId, campaignId };
  verifyCheckpointRegistrations(db, campaignId, verifyCheckpointSessions(db, scope));
  verifyCheckpointEnemyEvidence(db, scope);
  const finish = s.at(db, 'campaign_finish', 'campaign_id', campaignId);

  // The checkpoint used at Start is distinct from a later PAUSE that keeps the scene.
  function describe(checkpoint: CampaignCheckpoint, lobbyLength: number) {
    if (checkpoint.campaignId !== campaignId || s.integer(lobbyLength) > lobby.length)
      return s.fail();
    const archived =
      finish !== undefined &&
      s.object(s.object(JSON.parse(checkpoint.snapshotJson) as unknown)['campaign'])[
        'lifecycleState'
      ] === 'IMMUTABLE_ARCHIVE';
    const { campaign, payload } = archived
      ? archivedParts(checkpoint)
      : campaignCheckpointParts(checkpoint);
    const campaignStatus = campaign['lifecycleState'];
    if (
      campaignStatus !== 'PAUSED' &&
      campaignStatus !== 'HOSTING' &&
      campaignStatus !== 'IMMUTABLE_ARCHIVE'
    )
      return s.fail();
    if (payload['campaignId'] !== campaignId) return s.fail();
    let state: CampaignCheckpointState = { campaignStatus, timeState: 'UNSET' };
    let checkpointIdOrNull: string | null = null;
    for (const event of lobby.slice(0, lobbyLength)) {
      const { receipt, request } = event;
      if (event.campaignRevision > checkpoint.stateRevision) return s.fail();
      if (receipt.workflowCommandId === 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET') {
        if (request.workflowCommandId !== receipt.workflowCommandId) return s.fail();
        const { dayNumber, hour, minute } = request;
        const value = initialCampaignTimeValue({ dayNumber, hour, minute });
        if (!s.same(value, receipt.initialCampaignTime)) return s.fail();
        state = {
          campaignStatus,
          timeState: 'INITIAL_TIME',
          campaignTimestamp: value.campaignTimestamp,
          dayPhase: campaignDayPhase(value.campaignTimestamp),
        };
      }
      if (receipt.workflowCommandId === 'UI-CMD-CAMPAIGN-START') {
        const { scene } = receipt;
        if (
          !s.same(payload['peaceScene'], scene) ||
          state.timeState !== 'INITIAL_TIME' ||
          scene.campaignTimestamp !== state.campaignTimestamp ||
          scene.dayPhase !== state.dayPhase ||
          scene.clockMode !== 'STOPPED' ||
          receipt.campaignRevision > checkpoint.stateRevision
        )
          return s.fail();
        state = { ...state, timeState: 'STARTED', clockMode: scene.clockMode };
        if (receipt.campaignRevision === checkpoint.stateRevision) {
          if (receipt.checkpointSha256 !== s.sha(checkpoint.snapshotJson)) return s.fail();
          checkpointIdOrNull = scene.checkpointId;
        }
      }
    }
    if (Object.hasOwn(payload, 'peaceScene') !== (state.timeState === 'STARTED')) return s.fail();
    const transition = lifecycle.find(
      (e) => e.receipt.campaignRevision === checkpoint.stateRevision,
    );
    if (transition) {
      if (
        checkpointIdOrNull !== null ||
        transition.afterCheckpointSha256 !== s.sha(s.canonical(checkpoint))
      )
        return s.fail();
      checkpointIdOrNull = transition.receipt.checkpointId;
    }
    if (archived) {
      if (
        checkpointIdOrNull !== null ||
        finish['final_checkpoint_hash'] !== s.sha(checkpoint.snapshotJson)
      )
        return s.fail();
      checkpointIdOrNull = s.uuid(finish['checkpoint_id']);
    }
    return { state, checkpointIdOrNull, baselineVersion: s.text(payload['baselineVersion']) };
  }

  return {
    publicKey,
    authority,
    describe,
    lobbyLength: lobby.length,
    finished: finish !== undefined,
  };
}

// The original signed Finish and its full history are verified by verifiedCampaignFinish.
// Reading an archive must never turn it into a live lifecycle source.
function archivedParts(checkpoint: CampaignCheckpoint) {
  const root = s.object(JSON.parse(checkpoint.snapshotJson) as unknown, [
    'campaign',
    'campaignCharacterCopies',
  ]);
  const campaign = s.object(root['campaign'], ['campaignId', 'lifecycleState', 'payloadJson']);
  if (
    campaign['campaignId'] !== checkpoint.campaignId ||
    !Array.isArray(root['campaignCharacterCopies'])
  )
    return s.fail();
  return { campaign, payload: s.object(JSON.parse(s.text(campaign['payloadJson'])) as unknown) };
}

function evidence(db: Db, id: string): CampaignEvidence {
  const finish = s.at(db, 'campaign_finish', 'campaign_id', id);
  return [
    ...campaignEvidence(db, id),
    ...acceptedOperations(db, id),
    ['campaign_finish', finish ? [s.sha(s.canonical(finish))] : []],
  ];
}

type Source = ReturnType<typeof source>;
type Link = { versionIndex: number; versionHash: string };
type Stored = {
  schemaVersion: 1;
  storageVersion: 32;
  origin: Origin;
  authority: Source['authority'];
  campaignId: string;
  versionIndex: number;
  previousVersionHashOrNull: string | null;
  checkpoint: CampaignCheckpoint;
  checkpointHash: string;
  lobbyLength: number;
  acceptedReceiptFrontier: CampaignEvidence;
  acceptedReceiptFrontierHash: string;
} & ReturnType<Source['describe']>;

function record(
  current: Source,
  origin: Origin,
  previous: Link | null,
  checkpoint: CampaignCheckpoint,
  lobbyLength: number,
  acceptedReceiptFrontier: CampaignEvidence,
): Stored {
  return {
    schemaVersion: 1,
    storageVersion: 32,
    origin,
    authority: current.authority,
    campaignId: checkpoint.campaignId,
    versionIndex: s.increment(previous?.versionIndex ?? 0),
    previousVersionHashOrNull: previous?.versionHash ?? null,
    checkpoint,
    checkpointHash: s.sha(checkpoint.snapshotJson),
    ...current.describe(checkpoint, lobbyLength),
    lobbyLength,
    acceptedReceiptFrontier,
    acceptedReceiptFrontierHash: s.sha(s.canonical(acceptedReceiptFrontier)),
  };
}

function signatureBody(campaignId: string, link: Link) {
  return { campaignId, versionIndex: link.versionIndex, versionHash: link.versionHash };
}
function verifyHead(db: Db, id: string, current: Source, link: Link | null) {
  const head = s.at(db, 'campaign_checkpoint_head', 'campaign_id', id);
  if (link === null) {
    if (head) return s.fail();
    return;
  }
  if (
    !head ||
    head['version_index'] !== link.versionIndex ||
    head['version_hash'] !== link.versionHash
  )
    return s.fail();
  checkPublicImportSeal(
    current.publicKey,
    HEAD,
    signatureBody(id, link),
    s.text(head['signature']),
  );
}

type Row = Record<string, unknown>;
function versionRows(db: Db, id: string) {
  return db
    .prepare<[string], Row>(
      'SELECT * FROM campaign_checkpoint_version WHERE campaign_id=? ORDER BY version_index',
    )
    .iterate(id);
}

function storedTag(row: Row) {
  const digest = s.sha(s.text(row['record_json']));
  if (row['version_hash'] !== digest) return s.fail();
  return {
    versionIndex: s.integer(row['version_index']),
    versionHash: digest,
    signature: s.text(row['signature']),
  };
}
export function verifiedCheckpointVersions(
  db: Db,
  checkpoint: CampaignCheckpoint,
  rebuilt?: ReadonlyMap<number, CampaignCheckpoint>,
) {
  const id = checkpoint.campaignId;
  if (
    !enabled(db) ||
    !s.at(db, 'campaign_creation_command', 'campaign_id', id) ||
    !s.same(checkpoint, loadCampaignCheckpoint(db, id))
  )
    return s.fail();
  const marker = s.at(db, 'campaign_checkpoint_origin', 'campaign_id', id) ?? s.fail();
  const origin = marker['origin_kind'];
  const legacy = marker['legacy_creation_sha256'];
  if (
    origin === 'LEGACY'
      ? s.hash(legacy) !==
        s.at(db, 'campaign_creation_command', 'campaign_id', id)?.['journal_sha256']
      : legacy !== null ||
        marker['legacy_evidence_json'] !== null ||
        marker['legacy_signature'] !== null
  )
    return s.fail();
  if (origin !== 'LEGACY' && origin !== 'CREATED' && origin !== 'MIGRATED') return s.fail();
  const current = source(db, id);
  const versions: CampaignCheckpointVersion[] = [];
  let link: Link | null = null;
  let previous: Stored | null = null;
  const tags: ReturnType<typeof storedTag>[] = [];
  for (const row of versionRows(db, id)) {
    tags.push(storedTag(row));
    const json = s.text(row['record_json']);
    const next = { versionIndex: versions.length + 1, versionHash: s.sha(json) };
    if (
      origin === 'LEGACY' ||
      row['version_index'] !== next.versionIndex ||
      row['version_hash'] !== next.versionHash
    )
      return s.fail();
    checkPublicImportSeal(
      current.publicKey,
      VERSION,
      signatureBody(id, next),
      s.text(row['signature']),
    );
    const stored = JSON.parse(json) as Stored;
    const { checkpoint: root, lobbyLength, acceptedReceiptFrontier: frontier } = stored;
    const expected = record(current, origin, link, root, lobbyLength, frontier);
    if (
      s.canonical(expected) !== json ||
      (rebuilt && !s.same(rebuilt.get(root.stateRevision), root))
    )
      return s.fail();
    if (previous) {
      validateCheckpointAdvance(previous.checkpoint, root);
      if (
        previous.state.campaignStatus === 'IMMUTABLE_ARCHIVE' ||
        lobbyLength < previous.lobbyLength ||
        lobbyLength > previous.lobbyLength + 1 ||
        (s.same(root, previous.checkpoint) &&
          expected.acceptedReceiptFrontierHash === previous.acceptedReceiptFrontierHash)
      )
        return s.fail();
      assertEvidencePrefix(previous.acceptedReceiptFrontier, frontier, false);
    } else if (
      origin === 'CREATED' &&
      (root.stateRevision !== 0 ||
        root.projectionRevision !== 0 ||
        root.actorVisibilityRevision !== 0 ||
        expected.state.campaignStatus !== 'PAUSED' ||
        lobbyLength !== 0)
    )
      return s.fail();
    versions.push({
      ...next,
      ...s.vectorOf(root),
      ...expected.state,
      checkpointHash: expected.checkpointHash,
      acceptedReceiptFrontierHash: expected.acceptedReceiptFrontierHash,
      completeness: 'COMPLETE',
    });
    previous = expected;
    link = next;
  }
  verifyHead(db, id, current, link);
  const state = current.describe(checkpoint, current.lobbyLength).state;
  if (
    (state.campaignStatus === 'IMMUTABLE_ARCHIVE') !== current.finished ||
    (previous === null) !== (origin === 'LEGACY')
  )
    return s.fail();
  const frontier = evidence(db, id);
  if (previous) {
    if (!s.same(previous.checkpoint, checkpoint) || previous.lobbyLength !== current.lobbyLength)
      return s.fail();
    assertEvidencePrefix(previous.acceptedReceiptFrontier, frontier, true);
  } else {
    const json = s.text(marker['legacy_evidence_json']);
    checkPublicImportSeal(
      current.publicKey,
      LEGACY,
      legacyBody(checkpoint, s.hash(legacy), json),
      s.text(marker['legacy_signature']),
    );
    assertEvidencePrefix(JSON.parse(json) as CampaignEvidence, frontier, true);
  }
  // A callback or a trigger on the root UPSERT could replace earlier rows
  // before the version writer starts counting its own changes.
  function assertUnchanged() {
    if (!enabled(db) || !s.same(s.at(db, 'campaign_checkpoint_origin', 'campaign_id', id), marker))
      return s.fail('SOURCE_CHANGED');
    verifyHead(db, id, current, link);
    let count = 0;
    for (const row of versionRows(db, id)) {
      if (count >= tags.length || !s.same(storedTag(row), tags[count]))
        return s.fail('SOURCE_CHANGED');
      count++;
    }
    if (count !== tags.length) return s.fail('SOURCE_CHANGED');
  }
  return {
    versions,
    current: state,
    authority: current.authority,
    link,
    frontier,
    origin,
    assertUnchanged,
  };
}

export function assertCampaignCheckpointHistory(db: Db, checkpoint: CampaignCheckpoint): void {
  if (enabled(db)) verifiedCheckpointVersions(db, checkpoint);
}

// Finish must seal the archive before a seat can be released. A release
// or a trigger can still change its source rows before the outer commit.
export function assertSealedCampaignBoundary(db: Db, checkpoint: CampaignCheckpoint): void {
  const { origin, link, authority } = verifiedCheckpointVersions(db, checkpoint);
  if (origin === 'CREATED' && readAppliedMigrationVersion(db) === 33) {
    if (!link) return s.fail('SOURCE_CHANGED');
    assertReplicaSourcePrefix(
      db,
      checkpoint.campaignId,
      authority.ownerDeviceId,
      link.versionIndex,
    );
  }
  assertReplicaWritable(db, checkpoint.campaignId);
}

function append(
  db: Db,
  checkpoint: CampaignCheckpoint,
  origin: Origin,
  previous: Link | null,
  current: Source,
  frontier: CampaignEvidence,
) {
  const id = checkpoint.campaignId;
  if (!db.inTransaction || !s.same(loadCampaignCheckpoint(db, id), checkpoint))
    return s.fail('SOURCE_CHANGED');
  const body = record(current, origin, previous, checkpoint, current.lobbyLength, frontier);
  if ((body.state.campaignStatus === 'IMMUTABLE_ARCHIVE') !== current.finished) return s.fail();
  const json = s.canonical(body);
  const link = { versionIndex: body.versionIndex, versionHash: s.sha(json) };
  const signed = signatureBody(id, link);
  const owner = current.authority.ownerDeviceId;
  const signature = sealImport(db, owner, VERSION, signed);
  const headSignature = sealImport(db, owner, HEAD, signed);
  checkPublicImportSeal(current.publicKey, VERSION, signed, signature);
  checkPublicImportSeal(current.publicKey, HEAD, signed, headSignature);
  verifyHead(db, id, current, previous);
  const capture = origin === 'CREATED' && readAppliedMigrationVersion(db) === 33;
  if (capture && previous) assertReplicaSourcePrefix(db, id, owner, previous.versionIndex);
  const before = s.changes(db);
  if (!previous) {
    const changed =
      origin === 'CREATED'
        ? db
            .prepare("INSERT INTO campaign_checkpoint_origin VALUES (?,'CREATED',NULL,NULL,NULL)")
            .run(id)
        : db
            .prepare(
              "UPDATE campaign_checkpoint_origin SET origin_kind='MIGRATED',legacy_creation_sha256=NULL,legacy_evidence_json=NULL,legacy_signature=NULL WHERE campaign_id=? AND origin_kind='LEGACY'",
            )
            .run(id);
    if (changed.changes !== 1) return s.fail('SOURCE_CHANGED');
  }
  const saved = db
    .prepare('INSERT INTO campaign_checkpoint_version VALUES (?,?,?,?,?)')
    .run(id, link.versionIndex, json, link.versionHash, signature);
  const moved = previous
    ? db
        .prepare(
          'UPDATE campaign_checkpoint_head SET version_index=?,version_hash=?,signature=? WHERE campaign_id=? AND version_index=? AND version_hash=?',
        )
        .run(
          link.versionIndex,
          link.versionHash,
          headSignature,
          id,
          previous.versionIndex,
          previous.versionHash,
        )
    : db
        .prepare('INSERT INTO campaign_checkpoint_head VALUES (?,?,?,?)')
        .run(id, link.versionIndex, link.versionHash, headSignature);
  const persisted = db
    .prepare<[string, number], Row>(
      'SELECT * FROM campaign_checkpoint_version WHERE campaign_id=? AND version_index=?',
    )
    .get(id, link.versionIndex);
  if (
    saved.changes !== 1 ||
    moved.changes !== 1 ||
    !db.inTransaction ||
    s.changes(db) !== before + (previous ? 2 : 3) ||
    persisted?.['record_json'] !== json ||
    persisted['version_hash'] !== link.versionHash ||
    persisted['signature'] !== signature ||
    !s.same(s.at(db, 'campaign_checkpoint_origin', 'campaign_id', id), {
      campaign_id: id,
      origin_kind: origin,
      legacy_creation_sha256: null,
      legacy_evidence_json: null,
      legacy_signature: null,
    })
  )
    return s.fail('SOURCE_CHANGED');
  verifyHead(db, id, current, link);
  if (capture) saveReplicaSource(db, id, owner, link, frontier, headSignature);
}

// Generic persistence callers can create roots outside the campaign runtime.
// Only real births have the paired command and private owner; a partial pair is corruption.
function owned(db: Db, id: string) {
  const command = s.at(db, 'campaign_creation_command', 'campaign_id', id);
  const owner = s.at(db, 'campaign_private_owner', 'campaign_id', id);
  if (
    !!command !== !!owner ||
    (!command &&
      [
        'campaign_checkpoint_origin',
        'campaign_checkpoint_head',
        'campaign_checkpoint_version',
      ].some((table) => s.at(db, table, 'campaign_id', id) !== undefined))
  )
    return s.fail();
  return command !== undefined;
}
export function saveCampaignBirth(db: Db, checkpoint: CampaignCheckpoint) {
  const id = checkpoint.campaignId;
  if (!enabled(db) || !owned(db, id)) return;
  assertReplicaWritable(db, id);
  const current = source(db, id);
  if (current.finished || current.lobbyLength !== 0) return s.fail();
  append(db, checkpoint, 'CREATED', null, current, evidence(db, id));
}

/** Capture the old materialized heads before their owner replaces them. Invoke
 * the returned writer only after its complete command and all mirror checks. */
export function prepareCampaignBoundary(db: Db, id: string) {
  assertReplicaWritable(db, id);
  if (!enabled(db) || !owned(db, id)) return undefined;
  const before = loadCampaignCheckpoint(db, id);
  const previous = verifiedCheckpointVersions(db, before);
  if (previous.current.campaignStatus === 'IMMUTABLE_ARCHIVE') return s.fail('UNAVAILABLE');
  return () => {
    if (!db.inTransaction) return s.fail('SOURCE_CHANGED');
    assertReplicaWritable(db, id);
    previous.assertUnchanged();
    const checkpoint = loadCampaignCheckpoint(db, id);
    const frontier = evidence(db, id);
    if (s.same(before, checkpoint) && s.same(previous.frontier, frontier)) return;
    validateCheckpointAdvance(before, checkpoint);
    assertEvidencePrefix(previous.frontier, frontier, false);
    const current = source(db, id);
    if (!s.same(current.authority, previous.authority)) return s.fail('FOREIGN_OWNER');
    append(
      db,
      checkpoint,
      previous.origin === 'CREATED' ? 'CREATED' : 'MIGRATED',
      previous.link,
      current,
      frontier,
    );
  };
}

export function commitReceiptBoundary<T>(db: Db, id: string, write: () => T): T {
  if (db.inTransaction) return s.fail('INVALID_INPUT');
  return db
    .transaction(() => {
      const save = prepareCampaignBoundary(db, id);
      const result = write();
      save?.();
      return result;
    })
    .immediate();
}
