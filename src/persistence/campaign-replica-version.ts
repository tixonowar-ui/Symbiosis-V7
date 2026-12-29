import { createPublicKey } from 'node:crypto';
import type Database from 'better-sqlite3';
import { campaignDayPhase } from '@shared/campaign-lobby.js';
import {
  assertEvidencePrefix,
  immutableEvidenceFamily,
  type CampaignEvidence,
} from './campaign-checkpoint-evidence.js';
import { saveReplicaContent, checkReplicaEntries } from './campaign-replica-content.js';
import { replicaPartReader } from './campaign-replica-parts.js';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  networkApplicationStorage as s,
  type NetworkPublicIdentity,
} from './network-local-application.js';
import { readReplicaStorageWitness } from './replica-storage-witness.js';
import { type CampaignCheckpoint, validateCheckpointAdvance } from './store.js';

type Db = Database.Database;
type Row = Record<string, unknown>;

/** The peer identity must come from the authenticated OPEN, never from a bundle. */
export type ReplicaOrigin = {
  readonly campaignId: string;
  readonly registrationId: string;
  readonly host: NetworkPublicIdentity;
};

export type ReplicaPoint = {
  readonly versionIndex: number;
  readonly versionHash: string;
  readonly sourceHash: string;
  readonly masterAuthorityRevision: number;
};

export type ReplicaVersion = {
  readonly recordJson: string;
  readonly versionSignature: string;
  readonly headSignature: string;
  readonly contentJson: string;
  readonly parts: readonly string[];
  readonly previousSourceHash: string | null;
  readonly sourceHash: string;
  readonly sourceSignature: string;
};

const PURPOSE = 'CAMPAIGN-REPLICA-SOURCE/v1';

export function replicaPublicIdentity(db: Db, ownerDeviceId: string): NetworkPublicIdentity {
  const identity = readDeviceInstallationIdentity(db, ownerDeviceId) ?? s.fail('UNAVAILABLE');
  const { schemaVersion, algorithm, publicKeySpkiBase64, keyFingerprintSha256 } = identity;
  return s.identity({
    schemaVersion,
    algorithm,
    ownerDeviceId,
    publicKeySpkiBase64,
    keyFingerprintSha256,
  });
}

export function replicaPublicKey(identity: NetworkPublicIdentity) {
  return createPublicKey({
    key: Buffer.from(s.identity(identity).publicKeySpkiBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

function sourceCommitment(
  origin: ReplicaOrigin,
  versionIndex: number,
  versionHash: string,
  previousSourceHash: string | null,
  contentHash: string,
) {
  return {
    schemaVersion: 1,
    campaignId: origin.campaignId,
    registrationId: origin.registrationId,
    ownerDeviceId: origin.host.ownerDeviceId,
    installationFingerprint: origin.host.keyFingerprintSha256,
    versionIndex,
    versionHash,
    previousSourceHash,
    contentHash,
  };
}

// A replaced head or a local-only journal cannot be reconstructed at send time.
// Capture the scoped facts at the same write boundary as the signed version.
export function saveReplicaSource(
  db: Db,
  campaignId: string,
  ownerDeviceId: string,
  link: { versionIndex: number; versionHash: string },
  frontier: CampaignEvidence,
  headSignature: string,
) {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  const { versionIndex, versionHash } = link;
  const previous = db
    .prepare<[string], Row>(
      'SELECT registration_id, version_index, source_hash FROM campaign_replica_source WHERE campaign_id=? ORDER BY version_index DESC LIMIT 1',
    )
    .get(campaignId);
  const witness = readReplicaStorageWitness(db);
  if (!witness) {
    if (previous) return s.fail('UNAVAILABLE');
    return;
  }
  // Only a new installation with no prior campaigns can register. Losing every
  // previous row is not a reason to silently stop capturing this campaign.
  if (!previous && versionIndex !== 1) return s.fail('SOURCE_CHANGED');
  const { registrationId, installationFingerprint } = witness.registration;
  const host = replicaPublicIdentity(db, ownerDeviceId);
  if (
    host.keyFingerprintSha256 !== installationFingerprint ||
    witness.registration.ownerDeviceId !== ownerDeviceId ||
    (previous &&
      (previous['version_index'] !== versionIndex - 1 ||
        previous['registration_id'] !== registrationId))
  )
    return s.fail('FOREIGN_OWNER');
  const origin = { campaignId, registrationId, host };
  const prior = previous ? s.hash(previous['source_hash']) : null;
  const before = s.changes(db);
  const { json, added, persist } = saveReplicaContent(db, campaignId, versionIndex, frontier);
  const body = sourceCommitment(origin, versionIndex, versionHash, prior, s.sha(json));
  const hash = s.sha(s.canonical(body));
  const signature = sealImport(db, ownerDeviceId, PURPOSE, body);
  checkPublicImportSeal(replicaPublicKey(host), PURPOSE, body, signature);
  persist(witness.registration, versionHash, hash);
  const persisted = db
    .prepare('INSERT INTO campaign_replica_source VALUES (?,?,?,?,?,?,?,?) RETURNING *')
    .get(campaignId, versionIndex, registrationId, prior, json, hash, signature, headSignature);
  if (
    !db.inTransaction ||
    s.changes(db) !== before + added + 1 ||
    !s.same(persisted, {
      campaign_id: campaignId,
      version_index: versionIndex,
      registration_id: registrationId,
      previous_source_hash: prior,
      content_json: json,
      source_hash: hash,
      signature,
      head_signature: headSignature,
    })
  )
    return s.fail('SOURCE_CHANGED');
}

type VerifiedVersion = {
  readonly point: ReplicaPoint;
  readonly checkpoint: CampaignCheckpoint;
  readonly authority: Row;
  readonly frontier: CampaignEvidence;
  readonly lobbyLength: number;
  readonly status: string;
  readonly baselineVersion: string;
};

function readFrontier(value: unknown): CampaignEvidence {
  if (!Array.isArray(value)) return s.fail();
  const names = new Set<string>();
  return value.map((entry: unknown) => {
    if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) return s.fail();
    const name = s.text(entry[0]);
    if (names.has(name)) return s.fail();
    names.add(name);
    const hashes = (entry[1] as unknown[]).map(s.hash);
    if (hashes.some((hash, i) => i > 0 && hash < hashes[i - 1]!)) return s.fail();
    return [name, hashes] as const;
  });
}

// A gap prevents a complete replay, but it does not erase proof that a
// previously accepted receipt must still be present at every later version.
export function replicaProgress(record: Row) {
  const frontier = readFrontier(record['acceptedReceiptFrontier']);
  const root = s.object(record['checkpoint']);
  if (
    root['campaignId'] !== record['campaignId'] ||
    record['checkpointHash'] !== s.sha(s.text(root['snapshotJson'])) ||
    record['acceptedReceiptFrontierHash'] !== s.sha(s.canonical(frontier))
  )
    return s.fail();
  return {
    versionIndex: s.integer(record['versionIndex']),
    authority: s.object(record['authority']),
    baseline: s.text(record['baselineVersion']),
    archived: s.object(record['state'])['campaignStatus'] === 'IMMUTABLE_ARCHIVE',
    state: s.integer(root['stateRevision']),
    projection: s.integer(root['projectionRevision']),
    visibility: s.integer(root['actorVisibilityRevision']),
    lobby: s.integer(record['lobbyLength']),
    checkpointHash: s.hash(record['checkpointHash']),
    rootHash: s.sha(s.canonical(root)),
    checkpointId:
      record['checkpointIdOrNull'] === null ? null : s.text(record['checkpointIdOrNull']),
    frontier,
  };
}

export function checkReplicaProgress(records: readonly ReturnType<typeof replicaProgress>[]) {
  let previous: ReturnType<typeof replicaProgress> | undefined;
  const ordered = [...records].sort((a, b) => a.versionIndex - b.versionIndex);
  const first = new Map<string, number>();
  for (const current of ordered) {
    for (const [family, hashes] of current.frontier)
      for (const hash of hashes) {
        const key = family + '/' + hash;
        if (!first.has(key)) first.set(key, current.versionIndex);
      }
    if (previous) {
      const distance = current.versionIndex - previous.versionIndex;
      const state = current.state - previous.state;
      const projection = current.projection - previous.projection;
      const visibility = current.visibility - previous.visibility;
      const lobby = current.lobby - previous.lobby;
      if (
        distance <= 0 ||
        previous.archived ||
        previous.baseline !== current.baseline ||
        !s.same(previous.authority, current.authority) ||
        [state, projection, visibility, lobby].some((delta) => delta < 0 || delta > distance) ||
        visibility > projection ||
        (state === 0 && previous.checkpointHash !== current.checkpointHash)
      )
        return s.fail();
      assertEvidencePrefix(previous.frontier, current.frontier, false);
    }
    previous = current;
  }
  // With the manifest missing, the checkpoint still signs the row hashes.
  // An immutable receipt must also be present in the next surviving record.
  // A materialized head can already have been replaced at that point.
  return (index: number, family: string, hash: string) => {
    const seen = first.get(family + '/' + hash);
    if (seen !== undefined && seen < index) return s.fail('SOURCE_CHANGED');
    const next = ordered.find((item) => item.versionIndex >= index);
    if (
      next &&
      (next.versionIndex === index || immutableEvidenceFamily(family)) &&
      seen !== next.versionIndex
    )
      return s.fail('SOURCE_CHANGED');
  };
}

function readRoot(campaignId: string, value: unknown, baselineVersion: string, state: Row) {
  const row = s.object(value, [
    'campaignId',
    'snapshotJson',
    'stateRevision',
    'projectionRevision',
    'actorVisibilityRevision',
  ]);
  if (row['campaignId'] !== campaignId) return s.fail();
  const snapshotJson = s.text(row['snapshotJson']);
  const root = s.object(JSON.parse(snapshotJson) as unknown, [
    'campaign',
    'campaignCharacterCopies',
  ]);
  const campaign = s.object(root['campaign'], ['campaignId', 'payloadJson', 'lifecycleState']);
  const payload = s.object(JSON.parse(s.text(campaign['payloadJson'])) as unknown);
  if (
    !Array.isArray(root['campaignCharacterCopies']) ||
    campaign['campaignId'] !== campaignId ||
    campaign['lifecycleState'] !== state['campaignStatus'] ||
    payload['baselineVersion'] !== baselineVersion
  )
    return s.fail();
  return {
    campaignId,
    snapshotJson,
    stateRevision: s.integer(row['stateRevision']),
    projectionRevision: s.integer(row['projectionRevision']),
    actorVisibilityRevision: s.integer(row['actorVisibilityRevision']),
  };
}

export function verifyReplicaRecord(
  key: ReturnType<typeof replicaPublicKey>,
  campaignId: string,
  versionIndex: number,
  recordJson: string,
  signature: string,
) {
  const signed = { campaignId, versionIndex, versionHash: s.sha(s.text(recordJson)) };
  checkPublicImportSeal(key, 'CAMPAIGN-CHECKPOINT-VERSION/v1', signed, s.text(signature));
  return signed;
}

// A surviving row has its own seals. They can prove a mismatch across a
// gap, but on their own they cannot authorize accepting a prefix.
export function verifyReplicaRow(
  key: ReturnType<typeof replicaPublicKey>,
  origin: ReplicaOrigin,
  versionIndex: number,
  item: ReplicaVersion,
) {
  s.object(item, [
    'recordJson',
    'versionSignature',
    'headSignature',
    'contentJson',
    'parts',
    'previousSourceHash',
    'sourceHash',
    'sourceSignature',
  ]);
  return verifyReplicaSeals(key, origin, versionIndex, item);
}

/** Storage-only inspections reconstruct headers from explicit SQL fields.
 * Network rows still require the complete object check in verifyReplicaRow. */
export function verifyReplicaSeals(
  key: ReturnType<typeof replicaPublicKey>,
  origin: ReplicaOrigin,
  versionIndex: number,
  item: Omit<ReplicaVersion, 'parts'>,
) {
  const signed = verifyReplicaRecord(
    key,
    origin.campaignId,
    versionIndex,
    item.recordJson,
    item.versionSignature,
  );
  checkPublicImportSeal(key, 'CAMPAIGN-CHECKPOINT-HEAD/v1', signed, s.text(item.headSignature));
  const prior = versionIndex === 1 ? null : s.hash(item.previousSourceHash);
  const body = sourceCommitment(
    origin,
    versionIndex,
    signed.versionHash,
    prior,
    s.sha(s.text(item.contentJson)),
  );
  if (item.previousSourceHash !== prior || item.sourceHash !== s.sha(s.canonical(body)))
    return s.fail();
  checkPublicImportSeal(key, PURPOSE, body, s.text(item.sourceSignature));
  return signed.versionHash;
}

/** A receiver ahead of this host can attest the overlapping row without
 * sending its contents or a growing list of every historical hash. */
export function replicaBoundary(item: ReplicaVersion, index: number) {
  return {
    index,
    versionHash: s.sha(item.recordJson),
    previousSourceHash: item.previousSourceHash,
    contentHash: s.sha(item.contentJson),
    signature: item.sourceSignature,
  };
}

export function verifiedBoundaryHash(
  origin: ReplicaOrigin,
  row: ReturnType<typeof replicaBoundary>,
) {
  s.object(row, ['index', 'versionHash', 'previousSourceHash', 'contentHash', 'signature']);
  const index = s.integer(row.index);
  if (!index || (index === 1) !== (row.previousSourceHash === null)) return s.fail();
  const body = sourceCommitment(
    origin,
    index,
    s.hash(row.versionHash),
    row.previousSourceHash === null ? null : s.hash(row.previousSourceHash),
    s.hash(row.contentHash),
  );
  checkPublicImportSeal(replicaPublicKey(origin.host), PURPOSE, body, s.text(row.signature));
  return s.sha(s.canonical(body));
}

function verifyOne(
  key: ReturnType<typeof replicaPublicKey>,
  origin: ReplicaOrigin,
  item: ReplicaVersion,
  previous: VerifiedVersion | null,
  restore: ReturnType<typeof replicaPartReader>,
): VerifiedVersion {
  const { campaignId, host } = origin;
  const versionIndex = s.increment(previous?.point.versionIndex ?? 0);
  const versionHash = verifyReplicaRow(key, origin, versionIndex, item);
  if (item.previousSourceHash !== (previous?.point.sourceHash ?? null)) return s.fail();
  const record = s.parseCanonicalObject(item.recordJson);
  s.object(record, [
    'schemaVersion',
    'storageVersion',
    'origin',
    'authority',
    'campaignId',
    'versionIndex',
    'previousVersionHashOrNull',
    'checkpoint',
    'checkpointHash',
    'state',
    'checkpointIdOrNull',
    'baselineVersion',
    'lobbyLength',
    'acceptedReceiptFrontier',
    'acceptedReceiptFrontierHash',
  ]);
  if (
    record['schemaVersion'] !== 1 ||
    record['storageVersion'] !== 32 ||
    record['origin'] !== 'CREATED' ||
    record['versionIndex'] !== versionIndex ||
    record['campaignId'] !== campaignId ||
    record['previousVersionHashOrNull'] !== (previous?.point.versionHash ?? null)
  )
    return s.fail();
  const authority = s.object(record['authority'], [
    'masterProfileId',
    'ownerDeviceId',
    'masterAuthorityRevision',
    'gmLocalContextId',
    'installationFingerprint',
  ]);
  if (
    authority['ownerDeviceId'] !== host.ownerDeviceId ||
    authority['installationFingerprint'] !== host.keyFingerprintSha256
  )
    return s.fail('FOREIGN_OWNER');
  s.text(authority['masterProfileId']);
  s.text(authority['gmLocalContextId']);
  const masterAuthorityRevision = s.integer(authority['masterAuthorityRevision']);
  const point = { versionIndex, versionHash, sourceHash: item.sourceHash, masterAuthorityRevision };
  const baselineVersion = s.text(record['baselineVersion']);
  const state = s.object(record['state']);
  const status = s.text(state['campaignStatus']);
  const time = state['timeState'];
  if (time !== 'UNSET' && time !== 'INITIAL_TIME' && time !== 'STARTED') return s.fail();
  if (status !== 'PAUSED' && status !== 'HOSTING' && status !== 'IMMUTABLE_ARCHIVE')
    return s.fail();
  if (status === 'HOSTING' && time !== 'STARTED') return s.fail();
  if (
    time !== 'UNSET' &&
    state['dayPhase'] !== campaignDayPhase(s.integer(state['campaignTimestamp']))
  )
    return s.fail();
  if (time === 'STARTED' && state['clockMode'] !== 'STOPPED') return s.fail();
  const checkpoint = readRoot(campaignId, record['checkpoint'], baselineVersion, state);
  const frontier = readFrontier(record['acceptedReceiptFrontier']);
  const lobbyLength = s.integer(record['lobbyLength']);
  if (
    record['checkpointHash'] !== s.sha(checkpoint.snapshotJson) ||
    record['acceptedReceiptFrontierHash'] !== s.sha(s.canonical(frontier))
  )
    return s.fail();
  if (previous) {
    if (
      previous.status === 'IMMUTABLE_ARCHIVE' ||
      !s.same(previous.authority, authority) ||
      previous.baselineVersion !== baselineVersion ||
      lobbyLength < previous.lobbyLength ||
      lobbyLength > previous.lobbyLength + 1 ||
      (s.same(previous.checkpoint, checkpoint) && s.same(previous.frontier, frontier))
    )
      return s.fail();
    validateCheckpointAdvance(previous.checkpoint, checkpoint);
    assertEvidencePrefix(previous.frontier, frontier, false);
  } else if (
    status !== 'PAUSED' ||
    lobbyLength !== 0 ||
    checkpoint.stateRevision !== 0 ||
    checkpoint.projectionRevision !== 0 ||
    checkpoint.actorVisibilityRevision !== 0
  )
    return s.fail();
  const { content, resolve } = restore(item);
  checkReplicaEntries(content, campaignId, versionIndex, frontier, checkpoint, resolve);
  return { point, checkpoint, authority, frontier, lobbyLength, status, baselineVersion };
}

// Array.isArray narrows a readonly typed array to a mutable untyped one.
// Check the container without losing the element type used by verifyOne.
export function hasReplicaVersionArray(value: unknown): boolean {
  return Array.isArray(value);
}

export function verifyReplicaVersions(
  origin: ReplicaOrigin,
  versions: readonly ReplicaVersion[],
  acceptBaseline: (baselineVersion: string) => boolean,
): ReplicaPoint {
  s.object(origin, ['campaignId', 'registrationId', 'host']);
  s.text(origin.campaignId);
  s.uuid(origin.registrationId);
  const key = replicaPublicKey(origin.host);
  if (!hasReplicaVersionArray(versions) || !versions.length) return s.fail();
  let current: VerifiedVersion | null = null;
  const restore = replicaPartReader();
  for (const item of versions) current = verifyOne(key, origin, item, current, restore);
  if (!current || acceptBaseline(current.baselineVersion) !== true) return s.fail('UNAVAILABLE');
  return current.point;
}
