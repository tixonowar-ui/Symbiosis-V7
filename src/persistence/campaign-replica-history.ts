import type Database from 'better-sqlite3';
import {
  admissionDecisionStorage,
  type AdmissionPublicationRules,
} from './campaign-admission-decision.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import {
  type GmRequestReviewScope,
  type CampaignPrivateOwnerValidator,
  readActiveLocalGmContext,
} from './campaign-creation.js';
import { checkPublicImportSeal } from './gm-character-import.js';
import { verifiedCampaignFinish } from './campaign-finish.js';
import {
  NetworkApplicationStoreError,
  networkApplicationStorage as s,
} from './network-local-application.js';
import { loadCampaignCheckpoint, type CampaignCheckpoint } from './store.js';
import {
  replicaPublicIdentity,
  replicaPublicKey,
  verifyReplicaRecord,
  replicaProgress,
  checkReplicaProgress,
  verifyReplicaSeals,
  verifyReplicaVersions,
  type ReplicaOrigin,
  type ReplicaVersion,
} from './campaign-replica-version.js';
import { partialReplicaEvidence } from './campaign-replica-content.js';
import {
  storedReplicaParts,
  replicaVersionHash,
  replicaCommitmentHash,
} from './campaign-replica-parts.js';
import { targetFor, targetForCommitments, type ReplicaTarget } from './campaign-replica-claims.js';
import { readReplicaStorageWitness } from './replica-storage-witness.js';
import type { ReplicaAssignment } from './campaign-replica-journal.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
export type ReplicaCompatibility = (baselineVersion: string) => boolean;
export type ReplicaSourceScope = {
  readonly scope: GmRequestReviewScope;
  readonly validate: CampaignPrivateOwnerValidator;
  readonly rules: AdmissionPublicationRules;
  readonly acceptBaseline: ReplicaCompatibility;
};

export interface ReplicaHistory {
  readonly origin: ReplicaOrigin;
  readonly target: ReplicaTarget;
  readonly versions: readonly ReplicaVersion[];
}

type Header = Omit<ReplicaVersion, 'parts'>;
type Fragment<T = ReplicaVersion> = readonly [number, T];
type RecordOnly = readonly [number, string, string];

function guardedCompatibility(db: Db, accept: ReplicaCompatibility): ReplicaCompatibility {
  return (baseline) => {
    let accepted = false;
    s.guarded(
      db,
      (value) => {
        accepted = accept(value);
      },
      baseline,
      'REPLAY',
    );
    return accepted;
  };
}

type Position = {
  index: number;
  versionHash: string;
  sourceHash: string;
  previousSourceHash: string | null;
};

export interface ReplicaComparison {
  targets: readonly ReplicaTarget[];
  positions: readonly Position[];
  /** A verified STORE also supplies the signed manifest and checkpoint.
   * REPORT only carries bounded position proofs, never version bodies. */
  headers?: readonly { index: number; contentJson: string; recordJson: string }[];
}

// Bind only attributes proved at the same position. Any matching entries
// rule out that particular contradiction, never establish a complete prefix.
function sealedPositions(proof: ReplicaComparison) {
  const values = new Map<string, string>();
  // A signed delivery or head can outlive every row at that position.
  let through = 0;
  function bind(index: number, field: string, value: string) {
    through = Math.max(through, index);
    const key = index + '/' + field;
    const known = values.get(key);
    if (known !== undefined && known !== value) return s.fail('SOURCE_CHANGED');
    values.set(key, value);
  }
  for (const { point, versionsHash } of proof.targets) {
    bind(point.versionIndex, 'version', point.versionHash);
    bind(point.versionIndex, 'source', point.sourceHash);
    bind(point.versionIndex, 'prefix', versionsHash);
  }
  for (const pos of proof.positions) {
    bind(pos.index, 'version', pos.versionHash);
    bind(pos.index, 'source', pos.sourceHash);
    if (pos.previousSourceHash !== null) bind(pos.index - 1, 'source', pos.previousSourceHash);
  }
  return { bind, through: () => through };
}

function committed(a: ReplicaAssignment) {
  return a.writes.map((w) => w.obligation.body.target);
}

// A restored installation can lack a whole assignment or retain the SEND
// but lose part of its source. Independently signed positions still constrain
// each other in both cases.
export function divergentHostEvidence(
  db: Db,
  origin: ReplicaOrigin,
  assignments: Iterable<ReplicaAssignment>,
  remote: ReplicaComparison,
) {
  const targets = [...remote.targets];
  for (const a of assignments) {
    if (a.side === 'host' && s.same(assignmentOrigin(a), origin)) targets.push(...committed(a));
  }
  const proof = { targets, positions: remote.positions };
  try {
    // Never use this diagnostic read to authorize a delivery or confirmation.
    readOriginalVersions(db, origin, null, proof);
    return false;
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError) return true;
    throw error;
  }
}

// A hole is insufficient evidence. A row failing its own commitment is positive
// evidence even after a gap or beyond the most recent delivery obligation.
function intactFragments(
  origin: ReplicaOrigin,
  proof: ReplicaComparison,
  prefix: readonly Header[],
  tail: readonly Fragment<Header>[],
  parts: Iterable<readonly [number, Row]>,
  records: readonly RecordOnly[] = [],
  head?: Row,
) {
  const key = replicaPublicKey(origin.host);
  try {
    return s.safe(() => {
      // Two individually authentic branches can still be incompatible. Match
      // both ends of every available link, even when the previous item is
      // known only from an obligation or the next row's predecessor field.
      const progress = new Map<number, ReturnType<typeof replicaProgress>>();
      const { bind, through } = sealedPositions(proof);
      if (head) {
        const { campaignId } = origin;
        const versionIndex = s.integer(head['version_index']);
        const versionHash = s.hash(head['version_hash']);
        checkPublicImportSeal(
          key,
          'CAMPAIGN-CHECKPOINT-HEAD/v1',
          { campaignId, versionIndex, versionHash },
          s.text(head['signature']),
        );
        bind(versionIndex, 'version', versionHash);
      }
      function record(index: number, json: string, hash: string) {
        const body = s.parseCanonicalObject(json);
        if (body['versionIndex'] !== index || body['campaignId'] !== origin.campaignId)
          return s.fail();
        bind(index, 'version', hash);
        if (!progress.has(index)) progress.set(index, replicaProgress(body));
        if (index > 1) bind(index - 1, 'version', s.hash(body['previousVersionHashOrNull']));
        else if (body['previousVersionHashOrNull'] !== null) return s.fail();
      }
      function row(index: number, item: Header) {
        record(index, item.recordJson, verifyReplicaSeals(key, origin, index, item));
        bind(index, 'source', item.sourceHash);
        if (index > 1) bind(index - 1, 'source', s.hash(item.previousSourceHash));
      }
      for (const [offset, item] of prefix.entries()) row(offset + 1, item);
      for (const [index, item] of tail) row(index, item);
      for (const [index, json, signature] of records)
        record(
          index,
          json,
          verifyReplicaRecord(key, origin.campaignId, index, json, signature).versionHash,
        );
      for (const { index, recordJson } of proof.headers ?? [])
        record(index, recordJson, s.sha(recordJson));
      const headers = [...progress.values()];
      const checkIntroduction = checkReplicaProgress(headers);
      const checkPart = partialReplicaEvidence(origin.campaignId, {
        headers,
        through: through(),
        host: origin.host,
        authorityRevisions: proof.targets.map(({ point }) => point.masterAuthorityRevision),
      });
      for (const [first, body] of parts) {
        checkPart(body, first);
        checkIntroduction(first, s.text(body['family']), s.hash(body['sourceHash']));
      }
      return true;
    });
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError) return false;
    throw error;
  }
}

/** Validate the prefix while its head is still current. Before any SEND,
 * losing a part or a source header must not allow the same row to be signed
 * with a different introduction point by the next campaign transaction. */
export function assertReplicaSourcePrefix(
  db: Db,
  campaignId: string,
  ownerDeviceId: string,
  count: number,
) {
  const witness = readReplicaStorageWitness(db);
  if (!witness) return;
  const host = replicaPublicIdentity(db, ownerDeviceId);
  const origin = { campaignId, registrationId: witness.registration.registrationId, host };
  const key = replicaPublicKey(host);
  const { versions } = readOriginalVersions(db, origin, count);
  let previous: string | null = null;
  for (const [i, version] of versions.entries()) {
    if (version.previousSourceHash !== previous) return s.fail('SOURCE_CHANGED');
    verifyReplicaSeals(key, origin, i + 1, version);
    previous = version.sourceHash;
  }
}

function readOriginalVersions(
  db: Db,
  origin: ReplicaOrigin,
  count: number | null,
  promised?: ReplicaComparison,
  purpose: 'CHECK' | 'READ' = 'CHECK',
) {
  const versions: Header[] = [];
  const hashes: string[][] = [];
  const id = origin.campaignId;
  const stored = storedReplicaParts(db, 'host', id, origin.registrationId, origin.host, purpose);
  const tail: Fragment<Header>[] = [];
  const records: RecordOnly[] = [];
  const rows = db
    .prepare<[string], Row>(
      `SELECT v.version_index,v.version_hash,v.record_json,v.signature AS version_signature,
            r.registration_id,r.previous_source_hash,r.content_json,r.source_hash,
            r.signature AS source_signature,r.head_signature
     FROM campaign_checkpoint_version v
     LEFT JOIN campaign_replica_source r USING(campaign_id,version_index)
     WHERE v.campaign_id=? ORDER BY v.version_index`,
    )
    .iterate(id);
  for (const row of rows) {
    const index = s.integer(row['version_index']);
    const recordJson = s.text(row['record_json']);
    const versionSignature = s.text(row['version_signature']);
    if (s.sha(recordJson) !== row['version_hash']) return s.fail('SOURCE_CHANGED');
    if (row['registration_id'] === null) {
      records.push([index, recordJson, versionSignature]);
      continue;
    }
    if (row['registration_id'] !== origin.registrationId) return s.fail('SOURCE_CHANGED');
    const contentJson = s.text(row['content_json']);
    const { partHashes, complete } = stored.forVersion(index, contentJson);
    const item = {
      recordJson,
      versionSignature,
      headSignature: s.text(row['head_signature']),
      contentJson,
      previousSourceHash:
        row['previous_source_hash'] === null ? null : s.hash(row['previous_source_hash']),
      sourceHash: s.hash(row['source_hash']),
      sourceSignature: s.text(row['source_signature']),
    };
    stored.check(index, s.sha(recordJson), item.sourceHash);
    if (complete && index === versions.length + 1) {
      versions.push(item);
      hashes.push(partHashes);
    } else tail.push([index, item]);
  }
  // A lost suffix can leave its original parts behind, including versions
  // written after the last SEND. Check those bytes below. Their mere presence
  // proves neither a competing history nor a complete source.
  const contiguous =
    tail.length === 0 &&
    records.length === 0 &&
    ![...stored.indices].some((index) => index > versions.length);
  if (promised) {
    // The campaign transaction may already have changed the live root. Inspect
    // only sealed rows here, including those created since the last SEND.
    const head = s.at(db, 'campaign_checkpoint_head', 'campaign_id', id);
    const last = versions.at(-1);
    // The complete prefix below already commits to its head seal. A separate
    // SQL head can survive a restore from a different branch at the same index.
    const current =
      !!last &&
      head?.['version_index'] === versions.length &&
      head['version_hash'] === s.sha(last.recordJson) &&
      head['signature'] === last.headSignature;
    if (
      (!current || !contiguous || versions.length !== count) &&
      !intactFragments(
        origin,
        { ...promised, positions: [...promised.positions, ...stored.positions()] },
        versions,
        tail,
        stored.bodies(),
        records,
        head,
      )
    )
      return s.fail('SOURCE_CHANGED');
    return { versions, hashes, stored, contiguous: contiguous && current };
  }
  if (!contiguous || versions.length !== count) return s.fail('SOURCE_CHANGED');
  if (
    s.at(db, 'campaign_checkpoint_head', 'campaign_id', id)?.['signature'] !==
      versions.at(-1)?.headSignature ||
    db
      .prepare('SELECT 1 FROM campaign_replica_source WHERE campaign_id=? AND version_index>?')
      .get(id, count)
  )
    return s.fail('SOURCE_CHANGED');
  return { versions, hashes, stored, contiguous };
}

/** Never derive the transferred frontier from live auxiliary navigation.
 * A later OPEN may already exist when a previously promised prefix is sent. */
export function readVerifiedReplicaSource(db: Db, context: ReplicaSourceScope): ReplicaHistory {
  const { scope, validate, rules, acceptBaseline } = context;
  const { ownerDeviceId, gmLocalContextId, campaignId } = scope;
  return s.read(db, ownerDeviceId, () => {
    const witness = readReplicaStorageWitness(db) ?? s.fail('UNAVAILABLE');
    const { registrationId } = witness.registration;
    const host = replicaPublicIdentity(db, ownerDeviceId);
    if (witness.registration.installationFingerprint !== host.keyFingerprintSha256) return s.fail();
    const archived = verifiedCampaignFinish(db, scope);
    const proof: { roots?: ReadonlyMap<number, CampaignCheckpoint> } = {};
    if (!archived) {
      const active = readActiveLocalGmContext(db, ownerDeviceId);
      if (active?.gmLocalContextId !== gmLocalContextId) return s.fail('FOREIGN_OWNER');
      const { historyOrNull, source } = admissionDecisionStorage.readSourceAndHistory(
        db,
        scope,
        validate,
        () => rules,
        (roots) => {
          proof.roots = roots;
        },
        'ALL_BATCHES',
      );
      if (
        !historyOrNull ||
        !proof.roots ||
        source.currentCampaign.checkpointSha256 !== s.sha(historyOrNull.checkpoint.snapshotJson)
      )
        return s.fail('SOURCE_CHANGED');
    }
    const current = verifiedCheckpointVersions(
      db,
      loadCampaignCheckpoint(db, campaignId),
      proof.roots,
    );
    const { authority, link } = current;
    if (
      !link ||
      current.origin !== 'CREATED' ||
      authority.gmLocalContextId !== gmLocalContextId ||
      authority.ownerDeviceId !== ownerDeviceId ||
      authority.installationFingerprint !== host.keyFingerprintSha256 ||
      (current.current.campaignStatus === 'IMMUTABLE_ARCHIVE') !== !!archived
    )
      return s.fail('UNAVAILABLE');
    const origin = { campaignId, registrationId, host };
    const {
      versions: headers,
      hashes,
      stored,
    } = readOriginalVersions(db, origin, link.versionIndex, undefined, 'READ');
    const versions = headers.map((header, i) => ({
      ...header,
      parts: stored.materialize(i + 1, hashes[i] ?? s.fail()),
    }));
    const point = verifyReplicaVersions(origin, versions, guardedCompatibility(db, acceptBaseline));
    if (
      point.masterAuthorityRevision !== authority.masterAuthorityRevision ||
      point.versionHash !== link.versionHash
    )
      return s.fail('SOURCE_CHANGED');
    return { origin, target: targetFor(point, versions), versions };
  });
}

export function assignmentOrigin(a: ReplicaAssignment): ReplicaOrigin {
  const { hostStorage, binding } = a.offer.body;
  return {
    campaignId: binding.pair.campaignId,
    host: a.parties.host,
    registrationId: hostStorage.registration.registrationId,
  };
}

// A commitment is checked against every retained byte and its place in a verified
// sequence. Equality of a checkpoint digest alone says nothing about receipts.
export function isReplicaPrefix(versions: readonly ReplicaVersion[], target: ReplicaTarget) {
  const n = target.point.versionIndex;
  if (n > versions.length) return false;
  const item = versions[n - 1] ?? s.fail();
  return (
    target.point.versionHash === s.sha(item.recordJson) &&
    target.point.sourceHash === item.sourceHash &&
    s.same(target, targetFor(target.point, versions.slice(0, n)))
  );
}

type Inspection =
  | { status: 'CONFIRMED'; versions: readonly ReplicaVersion[] }
  | { status: 'UNVERIFIED' }
  | { status: 'DIVERGENT'; evidenceHash: string };

/** Detect damage even when the live campaign can no longer be replayed. A
 * match here only removes a veto. Sending still needs full authoritative replay. */
export function inspectPromisedReplica(
  db: Db,
  a: ReplicaAssignment,
): Exclude<Inspection, { status: 'CONFIRMED' }> | { status: 'CONFIRMED' } {
  const expected = a.writes.at(-1)?.obligation.body.target;
  if (a.side !== 'host' || !expected) return s.fail('INVALID_INPUT');
  const origin = assignmentOrigin(a);
  const count = expected.point.versionIndex;
  const divergent = (target: ReplicaTarget, observed: string | null): Inspection => ({
    status: 'DIVERGENT',
    evidenceHash: s.sha(s.canonical({ expected: target, observed })),
  });
  let versions: Header[];
  let hashes: string[][];
  let contiguous: boolean;
  try {
    ({ versions, hashes, contiguous } = readOriginalVersions(db, origin, count, {
      targets: committed(a),
      positions: [],
    }));
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError) return divergent(expected, null);
    throw error;
  }
  // The last complete commitment covers every byte before it, even if a later
  // delivery is incomplete. Never compare a partial delivery to its full hash.
  const available = a.writes.findLast(
    (write) => write.obligation.body.target.point.versionIndex <= versions.length,
  );
  if (!available) return { status: 'UNVERIFIED' };
  const { target } = available.obligation.body;
  const n = target.point.versionIndex;
  const last = versions[n - 1] ?? s.fail();
  // Only fully verified, consecutive placements enter this commitment.
  // Missing bytes beyond that boundary never constitute proof of a fork.
  const prefix = versions
    .slice(0, n)
    .map((header, i) => replicaCommitmentHash(header, hashes[i] ?? s.fail()));
  const actual = targetForCommitments(target.point, prefix);
  if (
    target.point.versionHash !== s.sha(last.recordJson) ||
    target.point.sourceHash !== last.sourceHash ||
    !s.same(target, actual)
  )
    return divergent(target, actual.versionsHash);
  if (!contiguous || versions.length < count) return { status: 'UNVERIFIED' };
  return { status: 'CONFIRMED' };
}

export function inspectReplicaSource(a: ReplicaAssignment, source: ReplicaHistory): Inspection {
  const { origin, versions } = source;
  if (a.side !== 'host' || !s.same(origin, assignmentOrigin(a))) return { status: 'UNVERIFIED' };
  for (const item of a.writes) {
    const target = item.obligation.body.target;
    if (target.point.versionIndex > versions.length) return { status: 'UNVERIFIED' };
    if (!isReplicaPrefix(versions, target))
      return {
        status: 'DIVERGENT',
        evidenceHash: s.sha(s.canonical({ target, observed: source.target })),
      };
  }
  return { status: 'CONFIRMED', versions };
}

/** Do not reissue an initial copy over an unowned retained row, even if a
 * changed assignment ID would otherwise leave the requested area empty. */
export function assertReplicaArea(db: Db, assignments: ReadonlyMap<string, ReplicaAssignment>) {
  for (const r of db
    .prepare<[], Row>(
      "SELECT assignment_id FROM replica_retained_version UNION SELECT owner_id FROM replica_content_part WHERE side='peer'",
    )
    .iterate()) {
    const a = assignments.get(s.uuid(r['assignment_id']));
    if (!a || a.side !== 'peer' || !a.writes.length) return s.fail('UNAVAILABLE');
  }
}

export function inspectRetainedReplica(
  db: Db,
  a: ReplicaAssignment,
  acceptBaseline: ReplicaCompatibility,
  incoming?: ReplicaComparison,
): Inspection {
  if (!db.inTransaction || a.side !== 'peer') return s.fail('INVALID_INPUT');
  const id = a.offer.body.assignmentId;
  const origin = assignmentOrigin(a);
  const versions: ReplicaVersion[] = [];
  const expected = a.writes.at(-1)?.obligation.body.target;
  const divergent = (evidence: unknown): Inspection => ({
    status: 'DIVERGENT',
    evidenceHash: s.sha(s.canonical({ id, evidence })),
  });
  const tail: Fragment[] = [];
  let stored: ReturnType<typeof storedReplicaParts>;
  try {
    stored = storedReplicaParts(
      db,
      'peer',
      id,
      a.offer.body.peerStorage.registration.registrationId,
      a.parties.peer,
    );
    // Compare each authenticated manifest with the bytes still present at
    // this installation, even when its own header has been lost. The result
    // is never used to fill the gap or acknowledge a partial delivery.
    for (const { index, contentJson } of incoming?.headers ?? [])
      stored.forVersion(index, contentJson);
    for (const index of stored.indices) {
      if (!expected || index > expected.point.versionIndex)
        return divergent({ extraPartAt: index });
    }
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError) return divergent({ invalidParts: true });
    throw error;
  }
  const rows = db
    .prepare<[string], Row>(
      `SELECT CAST(v.version_index AS TEXT) AS version_index,
        CAST(v.storage_sequence AS TEXT) AS storage_sequence,v.version_json
       FROM replica_retained_version v WHERE assignment_id=? ORDER BY v.version_index`,
    )
    .iterate(id);
  let writeIndex = 0;
  for (const row of rows) {
    try {
      // Keep out-of-range SQLite integers exact in the conflict evidence.
      const index = s.integer(Number(s.text(row['version_index'])));
      const json = s.text(row['version_json']);
      while (
        writeIndex < a.writes.length &&
        index > a.writes[writeIndex]!.obligation.body.target.point.versionIndex
      )
        writeIndex++;
      const write = a.writes[writeIndex];
      if (!write || row['storage_sequence'] !== String(write.sequence)) return divergent(row);
      const header = s.parseCanonicalObject(json);
      s.object(header, [
        'recordJson',
        'versionSignature',
        'headSignature',
        'contentJson',
        'previousSourceHash',
        'sourceHash',
        'sourceSignature',
      ]);
      const contentJson = s.text(header['contentJson']);
      const { partHashes, complete } = stored.forVersion(index, contentJson);
      const parts = stored.materialize(index, partHashes);
      const item: ReplicaVersion = {
        recordJson: s.text(header['recordJson']),
        versionSignature: s.text(header['versionSignature']),
        headSignature: s.text(header['headSignature']),
        contentJson,
        parts,
        previousSourceHash:
          header['previousSourceHash'] === null ? null : s.hash(header['previousSourceHash']),
        sourceHash: s.hash(header['sourceHash']),
        sourceSignature: s.text(header['sourceSignature']),
      };
      stored.check(index, s.sha(item.recordJson), item.sourceHash);
      const record = s.parseCanonicalObject(s.text(item.recordJson));
      if (record['campaignId'] !== origin.campaignId || record['versionIndex'] !== index)
        return divergent(row);
      // Check row ownership beyond a gap, but never shift later bytes into it.
      if (complete && index === versions.length + 1) versions.push(item);
      else tail.push([index, item]);
    } catch {
      return divergent(row);
    }
  }
  if (!expected) return { status: 'CONFIRMED', versions };
  const proof = {
    targets: [...committed(a), ...(incoming?.targets ?? [])],
    positions: [...stored.positions(), ...(incoming?.positions ?? [])],
    headers: incoming?.headers ?? [],
  };
  if (
    (incoming || versions.length !== expected.point.versionIndex) &&
    !intactFragments(origin, proof, versions, tail, stored.bodies())
  ) {
    return divergent({
      expected,
      observed: s.sha(
        s.canonical({
          versions: versions.map(replicaVersionHash),
          tail: tail.map(([index, item]) => [index, replicaVersionHash(item)]),
        }),
      ),
    });
  }
  for (const write of a.writes) {
    const target = write.obligation.body.target;
    if (target.point.versionIndex > versions.length) return { status: 'UNVERIFIED' };
    if (!isReplicaPrefix(versions, target)) {
      const prefix = versions.slice(0, target.point.versionIndex);
      return divergent({
        sequence: write.sequence,
        versionsHash: targetFor(target.point, prefix).versionsHash,
      });
    }
  }
  // An unsupported baseline is not a competing history. The caller must not
  // infer a conflict from an inability to read a complete old version.
  const point = verifyReplicaVersions(origin, versions, guardedCompatibility(db, acceptBaseline));
  if (!s.same(point, expected.point)) return divergent(point);
  return { status: 'CONFIRMED', versions };
}
