import type Database from 'better-sqlite3';
import { createPublicKey, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { types } from 'node:util';
import { loadDeviceId } from './device-identity.js';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import { CAMPAIGN_REPLICA_TABLES } from './migrations/0033-campaign-replica.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  networkApplicationStorage as s,
  type NetworkPublicIdentity,
} from './network-local-application.js';

type Db = Database.Database;

export interface ReplicaStorageRegistration {
  readonly schemaVersion: 1;
  readonly registrationId: string;
  readonly ownerDeviceId: string;
  readonly installationFingerprint: string;
}

export interface ReplicaStorageWitness {
  readonly registration: ReplicaStorageRegistration;
  readonly registrationSignature: string;
  readonly headHash: string;
  readonly headSignature: string;
}

type Startup = { kind: 'FILE'; path: string; fresh: boolean } | { kind: 'MEMORY' };

const REGISTRATION = 'REPLICA-STORAGE-REGISTRATION/v1';
const HEAD = 'REPLICA-STORAGE-HEAD/v1';
const ADVANCE = 'REPLICA-STORAGE-ADVANCE/v1';

export function replicaStorageGenesis(registration: ReplicaStorageRegistration): string {
  return s.sha(s.canonical({ purpose: 'REPLICA-STORAGE-GENESIS/v1', registration }));
}

function localIdentity(db: Db): NetworkPublicIdentity {
  const ownerDeviceId = loadDeviceId(db);
  const keys = readDeviceInstallationIdentity(db, ownerDeviceId) ?? s.fail('UNAVAILABLE');
  return {
    schemaVersion: 1,
    algorithm: keys.algorithm,
    ownerDeviceId,
    publicKeySpkiBase64: keys.publicKeySpkiBase64,
    keyFingerprintSha256: keys.keyFingerprintSha256,
  };
}

function publicKey(identity: NetworkPublicIdentity) {
  return createPublicKey({
    key: Buffer.from(identity.publicKeySpkiBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

/** Only an authenticated peer or a local installation supplies the expected identity.
 * The signature proves the claim's origin. Replay of its ledger is a separate check. */
export function verifyReplicaStorageWitness(
  value: unknown,
  identity: NetworkPublicIdentity,
): ReplicaStorageWitness {
  const owner = s.identity(identity);
  const input = s.object(value, [
    'registration',
    'registrationSignature',
    'headHash',
    'headSignature',
  ]);
  const record = s.object(input['registration'], [
    'schemaVersion',
    'registrationId',
    'ownerDeviceId',
    'installationFingerprint',
  ]);
  if (
    record['schemaVersion'] !== 1 ||
    record['ownerDeviceId'] !== owner.ownerDeviceId ||
    record['installationFingerprint'] !== owner.keyFingerprintSha256
  )
    return s.fail('FOREIGN_OWNER');
  const registration: ReplicaStorageRegistration = Object.freeze({
    schemaVersion: 1,
    registrationId: s.uuid(record['registrationId']),
    ownerDeviceId: owner.ownerDeviceId,
    installationFingerprint: owner.keyFingerprintSha256,
  });
  const registrationSignature = s.text(input['registrationSignature']);
  const headHash = s.hash(input['headHash']);
  const headSignature = s.text(input['headSignature']);
  const key = publicKey(owner);
  checkPublicImportSeal(key, REGISTRATION, registration, registrationSignature);
  checkPublicImportSeal(key, HEAD, { registration, headHash }, headSignature);
  return Object.freeze({ registration, registrationSignature, headHash, headSignature });
}

function sqlWitness(db: Db, identity: NetworkPublicIdentity) {
  const rows = db
    .prepare<[], Record<string, unknown>>('SELECT * FROM replica_storage_registration')
    .all();
  const row = rows[0];
  if (rows.length !== 1 || row?.['slot'] !== 1) return s.fail('UNAVAILABLE');
  return verifyReplicaStorageWitness(
    {
      registration: s.parseCanonicalObject(s.text(row['registration_json'])),
      registrationSignature: row['registration_signature'],
      headHash: row['head_hash'],
      headSignature: row['head_signature'],
    },
    identity,
  );
}

// The independent record contains only the registration and two signed hashes.
// A separate preparation file must survive a process exit on either side of COMMIT.
interface Anchor {
  read(pending: boolean): string | null;
  prepare(bytes: string): void;
  promote(): void;
}

function fileAnchor(path: string): Anchor {
  const pendingPath = `${path}.pending`;
  return {
    read(pending) {
      const file = pending ? pendingPath : path;
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      // The fixed UUID, SHA-256 and Ed25519 fields and their JSON keys fit in one KiB.
      if (!stat.isFile() || stat.size > 1024) return s.fail();
      const bytes = readFileSync(file);
      const text = bytes.toString('utf8');
      if (!Buffer.from(text).equals(bytes)) return s.fail();
      return text;
    },
    prepare(bytes) {
      writeFileSync(pendingPath, bytes, { flag: 'wx', mode: 0o600, flush: true });
    },
    promote() {
      renameSync(pendingPath, path);
    },
  };
}

function memoryAnchor(): Anchor {
  let committed: string | null = null;
  let pending: string | null = null;
  return {
    read: (prepared) => (prepared ? pending : committed),
    prepare(bytes) {
      if (pending !== null) return s.fail();
      pending = bytes;
    },
    promote() {
      if (pending === null) return s.fail();
      committed = pending;
      pending = null;
    },
  };
}

const active = new WeakMap<Db, Anchor | null>();
const observed = new WeakSet<Db>();
const witnessPaths = new WeakMap<Db, string>();
const failedCampaigns = new WeakMap<Db, Set<string>>();
const failedPaths = new Set<string>();

function failurePaths(db: Db, campaignId: string): string[] {
  if (db.memory || !db.name) return [];
  const database = resolve(db.name);
  const primary = witnessPaths.get(db) ?? database;
  const suffix = `.replica-frozen-${s.sha(s.canonical(campaignId))}`;
  // The primary marker survives replacement of the data directory. A separate
  // sibling of the database is a last resort if its independent path is offline.
  return [...new Set([primary + suffix, database + suffix])];
}

function rememberFailure(db: Db, campaignId: string, paths: readonly string[]) {
  const campaigns = failedCampaigns.get(db) ?? new Set<string>();
  campaigns.add(campaignId);
  failedCampaigns.set(db, campaigns);
  for (const path of paths) failedPaths.add(path);
}

/** Call before attempting FREEZE. A marker can only prohibit writes, never
 * prove a conflict or grant authority. The signed journal remains the evidence.
 * A failed flush must not prevent the independent SQL attempt. */
export function fenceReplicaFailure(db: Db, campaignId: string): boolean {
  const paths = failurePaths(db, s.text(campaignId));
  rememberFailure(db, campaignId, paths);
  const marker = s.canonical({ purpose: 'REPLICA-CONFLICT/v1', campaignId });
  for (const path of paths) {
    try {
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (!existing) writeFileSync(path, marker, { flag: 'wx', mode: 0o600, flush: true });
      else if (!existing.isFile() || existing.size !== Buffer.byteLength(marker)) continue;
      if (readFileSync(path, 'utf8') === marker) return true;
    } catch {
      // The per-installation memory barrier remains live even if both writes fail.
    }
  }
  return false;
}

/** Only a complete, durable marker may retire an unresolved visit on another
 * campaign. Unreadable paths and in-memory fences still prohibit new writes. */
export function hasDurableReplicaFailure(db: Db, campaignId: string): boolean {
  const paths = failurePaths(db, s.text(campaignId));
  const marker = s.canonical({ purpose: 'REPLICA-CONFLICT/v1', campaignId });
  for (const path of paths) {
    try {
      const entry = lstatSync(path, { throwIfNoEntry: false });
      if (
        entry?.isFile() &&
        entry.size === Buffer.byteLength(marker) &&
        readFileSync(path, 'utf8') === marker
      ) {
        rememberFailure(db, campaignId, paths);
        return true;
      }
    } catch {
      // The independent location may still be readable.
    }
  }
  return false;
}

/** Check the campaign on ordinary writes and recovery. Do not call this from
 * the generic head writer: FREEZE itself must remain committable after fencing. */
export function assertNoReplicaFailure(db: Db, campaignId: string): void {
  if (failedCampaigns.get(db)?.has(campaignId)) return s.fail('UNAVAILABLE');
  const paths = failurePaths(db, s.text(campaignId));
  for (const path of paths) {
    if (!failedPaths.has(path)) {
      try {
        if (!lstatSync(path, { throwIfNoEntry: false })) continue;
      } catch {
        // An unreadable or partially written marker cannot establish permission.
      }
    }
    rememberFailure(db, campaignId, paths);
    return s.fail('UNAVAILABLE');
  }
}

/** This is a conservative write barrier, never evidence of a valid registration. */
export function hasReplicaStorageHistory(db: Db): boolean {
  if (observed.has(db)) return true;
  try {
    if (db.prepare('SELECT 1 FROM replica_storage_registration LIMIT 1').get() === undefined)
      return false;
    observed.add(db);
    return true;
  } catch {
    return true;
  }
}

function document(db: Db, witness: ReplicaStorageWitness, previousHeadHash: string | null) {
  const body = { witness, previousHeadHash };
  return s.canonical({
    ...body,
    signature: sealImport(db, witness.registration.ownerDeviceId, ADVANCE, body),
  });
}

function verifiedDocument(bytes: string, owner: NetworkPublicIdentity) {
  const input = s.object(s.parseCanonicalObject(bytes), [
    'witness',
    'previousHeadHash',
    'signature',
  ]);
  const witness = verifyReplicaStorageWitness(input['witness'], owner);
  const previousHeadHash =
    input['previousHeadHash'] === null ? null : s.hash(input['previousHeadHash']);
  if (
    (previousHeadHash === null) !==
      (witness.headHash === replicaStorageGenesis(witness.registration)) ||
    previousHeadHash === witness.headHash
  )
    return s.fail();
  const body = { witness, previousHeadHash };
  checkPublicImportSeal(publicKey(owner), ADVANCE, body, s.text(input['signature']));
  return body;
}

function confirmed(db: Db, anchor: Anchor) {
  if (anchor.read(true) !== null) return s.fail('UNAVAILABLE');
  const owner = localIdentity(db);
  const actual = sqlWitness(db, owner);
  const record = verifiedDocument(anchor.read(false) ?? s.fail('UNAVAILABLE'), owner);
  if (!s.same(actual, record.witness)) return s.fail('SOURCE_CHANGED');
  return actual;
}

export function readReplicaStorageWitness(db: Db): ReplicaStorageWitness | null {
  const anchor = active.get(db);
  if (!anchor) return null;
  try {
    return db.inTransaction
      ? confirmed(db, anchor)
      : db.transaction(() => confirmed(db, anchor)).deferred();
  } catch {
    // Never repair a missing local witness on a read. Once registered, local
    // writes require it even when the remote installation is offline.
    return null;
  }
}

// An earlier SQL snapshot plus a pending advance cannot prove that the database
// was never rolled back. Only the exact post-commit state can finish promotion.
function recover(db: Db, anchor: Anchor) {
  if (db.inTransaction) return s.fail('INVALID_INPUT');
  const bytes = anchor.read(true);
  if (bytes !== null) {
    const owner = localIdentity(db);
    const next = verifiedDocument(bytes, owner);
    const saved = anchor.read(false);
    const before = saved === null ? null : verifiedDocument(saved, owner).witness;
    if (
      next.previousHeadHash !== (before?.headHash ?? null) ||
      (before && !s.same(before.registration, next.witness.registration)) ||
      !s.same(sqlWitness(db, owner), next.witness)
    )
      return s.fail('SOURCE_CHANGED');
    anchor.promote();
  }
  return confirmed(db, anchor);
}

function stage(db: Db, anchor: Anchor, next: ReplicaStorageWitness, previous: string | null) {
  if (!db.inTransaction || !s.same(sqlWitness(db, localIdentity(db)), next))
    return s.fail('SOURCE_CHANGED');
  const bytes = document(db, next, previous);
  verifiedDocument(bytes, localIdentity(db));
  anchor.prepare(bytes);
  if (anchor.read(true) !== bytes) return s.fail('SOURCE_CHANGED');
}

function register(db: Db, anchor: Anchor) {
  const owner = localIdentity(db);
  for (const table of [
    ...CAMPAIGN_REPLICA_TABLES,
    'campaign',
    'local_network_host_pin',
    'hosted_technical_session',
  ])
    if (db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined)
      return s.fail('UNAVAILABLE');
  const registration: ReplicaStorageRegistration = {
    schemaVersion: 1,
    registrationId: randomUUID(),
    ownerDeviceId: owner.ownerDeviceId,
    installationFingerprint: owner.keyFingerprintSha256,
  };
  const id = owner.ownerDeviceId;
  const headHash = replicaStorageGenesis(registration);
  const registrationSignature = sealImport(db, id, REGISTRATION, registration);
  const headSignature = sealImport(db, id, HEAD, { registration, headHash });
  const before = s.changes(db);
  const result = db
    .prepare('INSERT INTO replica_storage_registration VALUES (1,?,?,?,?)')
    .run(s.canonical(registration), registrationSignature, headHash, headSignature);
  if (result.changes !== 1 || s.changes(db) !== before + 1) return s.fail('SOURCE_CHANGED');
  stage(db, anchor, { registration, registrationSignature, headHash, headSignature }, null);
}

/** Only the first launch, before any application operation, can certify fresh
 * storage. Existing installations are never enrolled by a migration or a read. */
export function initializeReplicaStorage(db: Db, startup: Startup): ReplicaStorageWitness | null {
  if (db.inTransaction || db.memory !== (startup.kind === 'MEMORY')) return null;
  if (active.has(db)) return readReplicaStorageWitness(db);
  // A later call cannot reinterpret an already opened legacy database as fresh.
  active.set(db, null);
  try {
    if (
      startup.kind === 'FILE' &&
      (!isAbsolute(startup.path) || resolve(startup.path) === resolve(db.name))
    )
      return null;
    if (startup.kind === 'FILE') witnessPaths.set(db, resolve(startup.path));
    const anchor = startup.kind === 'MEMORY' ? memoryAnchor() : fileAnchor(startup.path);
    const blank = anchor.read(false) === null && anchor.read(true) === null;
    if (blank && !hasReplicaStorageHistory(db)) {
      if (startup.kind === 'FILE' && !startup.fresh) return null;
      db.transaction(() => register(db, anchor)).immediate();
    }
    observed.add(db);
    const witness = recover(db, anchor);
    active.set(db, anchor);
    return witness;
  } catch {
    observed.add(db);
    return null;
  }
}

export function commitReplicaStorageHead<T>(
  db: Db,
  write: (previous: ReplicaStorageWitness) => { result: T; nextHeadHash: string },
): T {
  if (db.inTransaction || Object.prototype.toString.call(write) === '[object AsyncFunction]')
    return s.fail('INVALID_INPUT');
  const anchor = active.get(db) ?? s.fail('UNAVAILABLE');
  const saved = db
    .transaction(() => {
      const previous = confirmed(db, anchor);
      const before = s.changes(db);
      const outcome = write(previous);
      if (types.isPromise(outcome)) {
        void outcome.catch(() => undefined);
        return s.fail('INVALID_INPUT');
      }
      const { result, nextHeadHash } = outcome;
      if (types.isPromise(result)) {
        void result.catch(() => undefined);
        return s.fail('INVALID_INPUT');
      }
      if (!db.inTransaction || !s.same(confirmed(db, anchor), previous))
        return s.fail('SOURCE_CHANGED');
      const changed = s.changes(db);
      const headHash = s.hash(nextHeadHash);
      if (headHash === previous.headHash) {
        if (changed !== before) return s.fail('SOURCE_CHANGED');
        return { result, witness: previous };
      }
      if (changed === before || headHash === replicaStorageGenesis(previous.registration))
        return s.fail('SOURCE_CHANGED');
      const { registration, registrationSignature } = previous;
      const headSignature = sealImport(db, registration.ownerDeviceId, HEAD, {
        registration,
        headHash,
      });
      const witness = { registration, registrationSignature, headHash, headSignature };
      const moved = db
        .prepare(
          'UPDATE replica_storage_registration SET head_hash=?,head_signature=? WHERE slot=1 AND head_hash=?',
        )
        .run(headHash, headSignature, previous.headHash);
      if (moved.changes !== 1 || s.changes(db) !== changed + 1) return s.fail('SOURCE_CHANGED');
      stage(db, anchor, witness, previous.headHash);
      return { result, witness };
    })
    .immediate();
  if (!s.same(recover(db, anchor), saved.witness)) return s.fail('SOURCE_CHANGED');
  return saved.result;
}
