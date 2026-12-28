import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { campaignPeerPublicIdentity } from '../host/campaign-peer-identity.js';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import { openPersistenceDatabase } from './database.js';
import { bootstrapDeviceIdentity, resetDeviceIdentity } from './device-identity.js';
import {
  assertNoReplicaFailure,
  commitReplicaStorageHead,
  fenceReplicaFailure,
  hasReplicaStorageHistory,
  initializeReplicaStorage,
  readReplicaStorageWitness,
  replicaStorageGenesis,
  verifyReplicaStorageWitness,
} from './replica-storage-witness.js';

type Db = Database.Database;
const databases: Db[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function installation(filename = ':memory:') {
  const db = openPersistenceDatabase(filename);
  databases.push(db);
  bootstrapDeviceIdentity(db);
  const keys = initializeNetworkInstallation(db);
  return { db, keys, identity: campaignPeerPublicIdentity(keys) };
}

function disk() {
  const directory = mkdtempSync(join(tmpdir(), 'symbiosis-replica-'));
  directories.push(directory);
  const path = join(directory, 'registration.witness');
  const filename = join(directory, 'local.sqlite');
  const pending = `${path}.pending`;
  const start = (db: Db, fresh = false) =>
    initializeReplicaStorage(db, { kind: 'FILE', path, fresh });
  return { directory, filename, path, pending, start };
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const operations = (db: Db) => db.prepare('SELECT * FROM test_operation ORDER BY rowid').all();
function advance(db: Db, operation: string) {
  return commitReplicaStorageHead(db, (previous) => {
    db.prepare('INSERT INTO test_operation VALUES (?)').run(operation);
    return { result: operation, nextHeadHash: digest(previous.headHash + operation) };
  });
}

// Capture actual signed records on both sides of one commit. Reassemble the
// crash states without a special production fault-injection interface.
function branch() {
  const files = disk();
  const prior = join(files.directory, 'earlier.sqlite');
  const first = installation(files.filename);
  const initial = files.start(first.db, true);
  expect(initial).not.toBeNull();
  first.db.exec('CREATE TABLE test_operation (operation TEXT NOT NULL)');
  const oldRecord = readFileSync(files.path);
  first.db.close();
  copyFileSync(files.filename, prior);
  const { db } = installation(files.filename);
  expect(files.start(db)).toEqual(initial);
  expect(advance(db, 'assign')).toBe('assign');
  const committed = readReplicaStorageWitness(db);
  expect(committed?.registration).toEqual(initial?.registration);
  expect(committed?.headHash).toBe(digest(initial!.headHash + 'assign'));
  const newRecord = readFileSync(files.path);
  expect(newRecord.equals(oldRecord)).toBe(false);
  db.close();
  return { ...files, prior, oldRecord, newRecord, initial, committed };
}

describe('replica storage generation and independent commitment witness', () => {
  it('requires explicit bootstrap and binds both signatures to the authenticated installation', () => {
    const a = installation();
    const b = installation();
    expect(hasReplicaStorageHistory(a.db)).toBe(false);
    expect(readReplicaStorageWitness(a.db)).toBeNull();
    expect(() => advance(a.db, 'too early')).toThrow();
    const witness = initializeReplicaStorage(a.db, { kind: 'MEMORY' })!;
    const other = initializeReplicaStorage(b.db, { kind: 'MEMORY' })!;
    expect(hasReplicaStorageHistory(a.db)).toBe(true);
    expect(witness.registration.registrationId).not.toBe(other.registration.registrationId);
    expect(witness.headHash).toBe(replicaStorageGenesis(witness.registration));
    expect(verifyReplicaStorageWitness(witness, a.identity)).toEqual(witness);
    expect(() => verifyReplicaStorageWitness(witness, b.identity)).toThrow();
    for (const changed of [
      { ...witness, registration: { ...witness.registration, registrationId: randomUUID() } },
      { ...witness, registrationSignature: other.registrationSignature },
      { ...witness, headSignature: witness.registrationSignature },
      { ...witness, headHash: other.headHash },
      { ...witness, ownerDeviceId: a.identity.ownerDeviceId },
    ])
      expect(() => verifyReplicaStorageWitness(changed, a.identity)).toThrow();
    resetDeviceIdentity(a.db, () => undefined);
    bootstrapDeviceIdentity(a.db);
    initializeNetworkInstallation(a.db);
    expect(readReplicaStorageWitness(a.db)).toBeNull();
    expect(initializeReplicaStorage(a.db, { kind: 'MEMORY' })).toBeNull();
    expect(hasReplicaStorageHistory(a.db)).toBe(true);
  });

  it('does not enroll an existing file or leak key material into a fresh registration', () => {
    const files = disk();
    const legacy = installation(files.filename);
    expect(files.start(legacy.db)).toBeNull();
    expect(files.start(legacy.db, true)).toBeNull();
    expect(hasReplicaStorageHistory(legacy.db)).toBe(false);
    expect(existsSync(files.path)).toBe(false);
    expect(existsSync(files.pending)).toBe(false);
    const current = installation(join(files.directory, 'new.sqlite'));
    expect(files.start(current.db, true)).not.toBeNull();
    expect(readFileSync(files.path, 'utf8').includes(current.keys.privateKeyPkcs8Base64)).toBe(
      false,
    );
    expect(initializeReplicaStorage(current.db, { kind: 'MEMORY' })).toBeNull();
    legacy.db.close();
    const reopened = installation(files.filename);
    expect(files.start(reopened.db, true)).toBeNull();
    expect(hasReplicaStorageHistory(reopened.db)).toBe(true);
    expect(readReplicaStorageWitness(reopened.db)).toBeNull();
  });

  it('allows exact read-only replay and rolls back false repeats or failed SQL verification', () => {
    const files = disk();
    const { db } = installation(files.filename);
    const witness = files.start(db, true);
    expect(witness).not.toBeNull();
    db.exec('CREATE TABLE test_operation (operation TEXT NOT NULL)');
    const initial = readFileSync(files.path);
    const changes = () => db.prepare('SELECT total_changes()').pluck().get();
    const before = changes();
    expect(
      commitReplicaStorageHead(db, (w) => ({ result: 'repeat', nextHeadHash: w.headHash })),
    ).toBe('repeat');
    expect(changes()).toBe(before);
    expect(() =>
      commitReplicaStorageHead(db, (w) => {
        db.prepare('INSERT INTO test_operation VALUES (?)').run('unexpected');
        return { result: null, nextHeadHash: w.headHash };
      }),
    ).toThrow();
    expect(() =>
      commitReplicaStorageHead(db, () => ({ result: null, nextHeadHash: digest('no op') })),
    ).toThrow();
    db.exec(`CREATE TRIGGER unexpected_write AFTER UPDATE ON replica_storage_registration
       BEGIN INSERT INTO test_operation VALUES ('trigger'); END`);
    expect(() => advance(db, 'rejected')).toThrow();
    expect(operations(db)).toEqual([]);
    expect(readReplicaStorageWitness(db)).toEqual(witness);
    expect(readFileSync(files.path).equals(initial)).toBe(true);
    expect(existsSync(files.pending)).toBe(false);
  });

  it('preserves the external head when reopening a stale SQL branch or a new identity', () => {
    const files = branch();
    for (const filename of [files.prior, join(files.directory, 'replacement.sqlite')]) {
      const { db } = installation(filename);
      expect(files.start(db, true)).toBeNull();
      expect(hasReplicaStorageHistory(db)).toBe(true);
      let entered = false;
      expect(() =>
        commitReplicaStorageHead(db, (w) => {
          entered = true;
          return { result: null, nextHeadHash: w.headHash };
        }),
      ).toThrow();
      expect(entered).toBe(false);
      expect(readFileSync(files.path).equals(files.newRecord)).toBe(true);
      db.close();
    }
    const { db } = installation(files.filename);
    expect(files.start(db)).toEqual(files.committed);
    expect(operations(db)).toEqual([{ operation: 'assign' }]);
    expect(advance(db, 'confirmed')).toBe('confirmed');
    expect(operations(db)).toEqual([{ operation: 'assign' }, { operation: 'confirmed' }]);
  });

  it('finishes only the matching committed advance, never a prepared but uncertain one', () => {
    const files = branch();
    renameSync(files.path, files.pending);
    writeFileSync(files.path, files.oldRecord);
    const old = installation(files.prior);
    expect(files.start(old.db)).toBeNull();
    expect(hasReplicaStorageHistory(old.db)).toBe(true);
    expect(readFileSync(files.pending).equals(files.newRecord)).toBe(true);
    expect(readFileSync(files.path).equals(files.oldRecord)).toBe(true);
    const { db } = installation(files.filename);
    expect(readReplicaStorageWitness(db)).toBeNull();
    expect(files.start(db)).toEqual(files.committed);
    expect(existsSync(files.pending)).toBe(false);
    expect(readFileSync(files.path).equals(files.newRecord)).toBe(true);
    expect(operations(db)).toEqual([{ operation: 'assign' }]);
  });

  it('refuses missing, damaged or stale evidence without rebuilding it from SQL', () => {
    const files = branch();
    const { db } = installation(files.filename);
    expect(files.start(db)).toEqual(files.committed);
    for (const bytes of [
      files.oldRecord,
      Buffer.from('{}'),
      Buffer.concat([files.newRecord, Buffer.from(' ')]),
    ]) {
      writeFileSync(files.path, bytes);
      expect(readReplicaStorageWitness(db)).toBeNull();
      expect(() => advance(db, 'overwrite')).toThrow();
    }
    renameSync(files.path, `${files.path}.lost`);
    expect(readReplicaStorageWitness(db)).toBeNull();
    expect(hasReplicaStorageHistory(db)).toBe(true);
    db.close();
    const reopened = installation(files.filename);
    expect(files.start(reopened.db, true)).toBeNull();
    expect(hasReplicaStorageHistory(reopened.db)).toBe(true);
    expect(existsSync(files.path)).toBe(false);
    expect(operations(reopened.db)).toEqual([{ operation: 'assign' }]);
  });

  it('remembers an independent obligation even after the registration row is lost', () => {
    const files = branch();
    const original = installation(files.filename);
    original.db.exec('DELETE FROM replica_storage_registration');
    original.db.close();
    const { db } = installation(files.filename);
    expect(files.start(db, true)).toBeNull();
    expect(hasReplicaStorageHistory(db)).toBe(true);
    expect(readReplicaStorageWitness(db)).toBeNull();
    expect(readFileSync(files.path).equals(files.newRecord)).toBe(true);
  });
});

describe('campaign-specific replica failure barrier', () => {
  it('survives a rejected SQL commit and still allows the signed FREEZE write', () => {
    const campaignId = randomUUID();
    const other = randomUUID();
    const files = disk();
    const original = installation(files.filename);
    const first = files.start(original.db, true);
    expect(first).not.toBeNull();
    original.db.exec(`CREATE TABLE test_operation (operation TEXT NOT NULL);
      CREATE TRIGGER reject_freeze BEFORE UPDATE ON replica_storage_registration
      BEGIN SELECT RAISE(ABORT,'write refused'); END`);
    expect(fenceReplicaFailure(original.db, campaignId)).toBe(true);
    expect(() => advance(original.db, 'freeze')).toThrow();
    expect(operations(original.db)).toEqual([]);
    expect(readReplicaStorageWitness(original.db)).toEqual(first);
    expect(() => assertNoReplicaFailure(original.db, campaignId)).toThrow();
    expect(() => assertNoReplicaFailure(original.db, other)).not.toThrow();
    original.db.close();

    // Reopen under new absolute paths so no process-local memory can satisfy this check.
    const marker = readdirSync(files.directory).find((name) =>
      name.startsWith('registration.witness.replica-frozen-'),
    )!;
    const copy = disk();
    copyFileSync(files.filename, copy.filename);
    copyFileSync(files.path, copy.path);
    copyFileSync(join(files.directory, marker), join(copy.directory, marker));
    const { db } = installation(copy.filename);
    expect(copy.start(db)).toEqual(first);
    expect(() => assertNoReplicaFailure(db, campaignId)).toThrow();
    expect(() => assertNoReplicaFailure(db, other)).not.toThrow();
    db.exec('DROP TRIGGER reject_freeze');
    expect(advance(db, 'freeze')).toBe('freeze');
    expect(fenceReplicaFailure(db, campaignId)).toBe(true);
    expect(() => assertNoReplicaFailure(db, campaignId)).toThrow();
    expect(() => assertNoReplicaFailure(db, other)).not.toThrow();
  });

  it('uses the secondary path when the independent directory is unavailable', () => {
    const files = disk();
    const campaignId = randomUUID();
    const external = join(files.directory, 'external');
    const offline = join(files.directory, 'offline');
    mkdirSync(external);
    const original = installation(files.filename);
    const path = join(external, 'registration.witness');
    const first = initializeReplicaStorage(original.db, { kind: 'FILE', path, fresh: true });
    expect(first).not.toBeNull();
    renameSync(external, offline);
    expect(fenceReplicaFailure(original.db, campaignId)).toBe(true);
    renameSync(offline, external);
    original.db.close();
    const marker = readdirSync(files.directory).find((name) =>
      name.startsWith('local.sqlite.replica-frozen-'),
    )!;
    expect(readFileSync(join(files.directory, marker), 'utf8')).toContain(campaignId);
    const copy = disk();
    copyFileSync(files.filename, copy.filename);
    copyFileSync(path, copy.path);
    // Even an interrupted marker write provides no permission to reopen the campaign.
    writeFileSync(join(copy.directory, marker), '');
    const { db } = installation(copy.filename);
    expect(copy.start(db)).toEqual(first);
    expect(() => assertNoReplicaFailure(db, campaignId)).toThrow();
    expect(() => assertNoReplicaFailure(db, randomUUID())).not.toThrow();
  });

  it('keeps a memory barrier after both paths refuse a file without disabling head commits', () => {
    const files = disk();
    const campaignId = randomUUID();
    const { db } = installation(files.filename);
    expect(files.start(db, true)).not.toBeNull();
    db.exec('CREATE TABLE test_operation (operation TEXT NOT NULL)');
    const paths = [files.path, files.filename].map(
      (root) => `${root}.replica-frozen-${digest(JSON.stringify(campaignId))}`,
    );
    for (const path of paths) mkdirSync(path);
    expect(fenceReplicaFailure(db, campaignId)).toBe(false);
    for (const path of paths) renameSync(path, `${path}.moved`);
    expect(() => assertNoReplicaFailure(db, campaignId)).toThrow();
    expect(advance(db, 'freeze')).toBe('freeze');
    expect(() => assertNoReplicaFailure(db, randomUUID())).not.toThrow();
    db.close();
    const restarted = installation(files.filename);
    expect(files.start(restarted.db)).not.toBeNull();
    expect(() => assertNoReplicaFailure(restarted.db, campaignId)).toThrow();
  });

  it('isolates identical campaign identifiers across independent memory installations', () => {
    const campaignId = randomUUID();
    const first = installation();
    const second = installation();
    for (const { db } of [first, second])
      expect(initializeReplicaStorage(db, { kind: 'MEMORY' })).not.toBeNull();
    expect(fenceReplicaFailure(first.db, campaignId)).toBe(false);
    expect(() => assertNoReplicaFailure(first.db, campaignId)).toThrow();
    expect(() => assertNoReplicaFailure(first.db, randomUUID())).not.toThrow();
    expect(() => assertNoReplicaFailure(second.db, campaignId)).not.toThrow();
  });
});
