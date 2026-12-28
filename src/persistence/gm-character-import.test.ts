import {
  applyMigrationSequence,
  knownMigration,
  readAppliedMigrationVersion,
} from './migrations/index.js';
import { openSchema31, removeEmptyImportSchema } from '../../tests/fixtures/empty-import-schema.js';
import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import { canonicalPostSaveJson, postSaveSha256 } from '../host/local-character-export.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import { localImportBrowserCommand, type LocalImportAddress } from '@shared/import-recipient.js';
import { createLocalImportHandoff, importCapabilities } from '../host/local-import-handoff.js';
import type { ImportSourceChallenge } from './import-source.js';
import {
  ackHostLocalSeatHandoff,
  beginHostImportHandoff,
  createHostSeatProfile,
  markHostImportDelivered,
  openHostLocalSeatSetup,
  readHostLocalSeatHandoff,
  returnHostImportHandoff,
  returnHostSeatSetup,
} from './host-local-seat.js';
import { readLocalImportDecisionReceipt } from './campaign-admission-import.js';
import { readLocalGmProfile, type GmRequestReviewScope } from './campaign-creation.js';
import { openPersistenceDatabase } from './database.js';
import {
  createGmImportStore,
  acceptImportProof,
  decideLocalImportOwner,
  readImportRecipient,
  readLocalImportAddresses,
  readLocalImportOfferReceipt,
  readLocalImportRecipient,
  campaignSourcesInUse,
  GmImportReplayConflict,
  type GmImportAuthority,
  type GmImportCommit,
} from './gm-character-import.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { fenceReplicaFailure } from './replica-storage-witness.js';

let db: Database.Database, directory: string, filename: string;
let authority: GmImportAuthority;
const revisions = { stateRevision: 0, projectionRevision: 9, actorVisibilityRevision: 3 };
const documentChecksum = createHash('sha256').update('verified export body').digest('hex');
// #156 also emits opaque completed-copy identifiers such as "archive-copy".
const sourceUuid = 'archive-copy';
const documentText = '\ufeff{ "sourceUuid": "archive-copy", "name": "Архив" }\r\n';
const verified = () => ({ sourceUuid, documentChecksum });
const committedAt = '2026-11-02T01:02:03.456Z';
const store = (clock: () => string = () => committedAt) =>
  createGmImportStore(db, () => authority, clock);
function eventRow(id: string) {
  return db
    .prepare<[string], { record_json: string; signature: string }>(
      'SELECT record_json, signature FROM gm_import_event WHERE request_id=?',
    )
    .get(id)!;
}
const reopen = () => {
  db.close();
  db = openPersistenceDatabase(filename);
};
function domainRows() {
  return [
    'local_character',
    'local_character_owner',
    'campaign_character_copy',
    'campaign',
    'campaign_checkpoint',
    'campaign_admission_copy',
    'campaign_admission_gm_decision',
    'campaign_admission_player_decision',
    'gm_request_queue_view',
  ].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}
function openImport(owner = store()) {
  const panel = owner.openPanel(randomUUID())!,
    picker = owner.beginImport(randomUUID(), panel.revision)!;
  const request: GmImportCommit = {
    origin: picker.origin!,
    commandId: randomUUID(),
    expectedRevisions: revisions,
    sourceUuid,
    documentChecksum,
    documentText,
  };
  return { owner, panel, picker, request };
}
function openFixture(schema: 31 | 'CURRENT' | 'LATE_IDENTITY' = 'CURRENT') {
  directory = mkdtempSync(join(tmpdir(), 'symbiosis-gm-import-'));
  filename = join(directory, 'campaign.sqlite');
  writeFileSync(
    filename,
    gunzipSync(readFileSync('tests/fixtures/enemy-custom-v1/schema22-custom-v1.sqlite.gz')),
  );
  // The archived schema-22 fixture predates installation setup. A writable
  // upgrade needs the same installation on both sides of migration 32.
  db = schema === 'LATE_IDENTITY' ? openPersistenceDatabase(filename) : openSchema31(filename);
  const scope = db
    .prepare<[], GmRequestReviewScope>(
      'SELECT owner_device_id AS ownerDeviceId,context_id AS gmLocalContextId,campaign_id AS campaignId FROM gm_request_queue_view',
    )
    .get()!;
  const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
  initializeNetworkInstallation(db);
  if (schema === 'CURRENT') reopen();
  expect(readAppliedMigrationVersion(db)).toBe(schema === 31 ? 31 : 33);
  authority = {
    ...scope,
    masterProfileId: profile.masterProfileId,
    masterAuthorityRevision: profile.masterAuthorityRevision,
    parentEntryIdOrNull: randomUUID(),
    revisions,
  };
}
afterEach(() => {
  try {
    if (db?.open) db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps the original GM panel readable after a replica freeze without opening a new dialog', () => {
  openFixture();
  const id = randomUUID();
  const panel = store().openPanel(id)!;
  const nextId = randomUUID();
  const guarded = createGmImportStore(
    db,
    () => {
      if (db.prepare('SELECT 1 FROM gm_import_event WHERE request_id=?').get(nextId))
        expect(fenceReplicaFailure(db, authority.campaignId)).toBe(true);
      return authority;
    },
    () => committedAt,
  );
  expect(() => guarded.beginImport(nextId, panel.revision)).toThrow('UNAVAILABLE');
  reopen();
  const owner = store();
  const before = db.serialize();
  expect(owner.openPanel(id)).toEqual(panel);
  expect(() => owner.beginImport(randomUUID(), panel.revision)).toThrow('UNAVAILABLE');
  expect(() => owner.openFinish(randomUUID(), panel.revision)).toThrow('UNAVAILABLE');
  expect(() => owner.closePanel(randomUUID(), panel.revision)).toThrow('UNAVAILABLE');
  expect(owner.readPanel()).toEqual(panel);
  expect(db.serialize().equals(before)).toBe(true);
});

it('binds the private picker before file selection, returns to its confirmed context and reserves no character on refusal or cancellation', () => {
  openFixture();
  const before = domainRows();
  const { owner, picker, request } = openImport();
  expect(picker).toMatchObject({
    formId: 'CHR-043',
    selectedCampaignCharacterIdOrNull: null,
    receipt: null,
    origin: {
      ...authority,
      ownerContext: 'GM_IMPORT_CANDIDATE',
      originFormId: 'GM-002',
      returnFormId: 'GM-002',
    },
  });
  expect(Buffer.from(request.origin.signature, 'base64')).toHaveLength(64);
  expect(owner.listCandidates(() => 'unexpected')).toEqual([]);
  expect(owner.hasSourceCollision(sourceUuid)).toBe(false);
  const state = db.serialize();
  for (const forged of [
    { ...request, origin: { ...request.origin, signature: 'invalid' } },
    { ...request, origin: { ...request.origin, campaignId: randomUUID() } },
    { ...request, origin: { ...request.origin, gmLocalContextId: randomUUID() } },
  ]) {
    expect(() => owner.commit(forged, verified, picker.revision)).toThrow();
  }
  expect(() =>
    owner.commit(
      request,
      () => {
        throw new Error('import verification refused');
      },
      picker.revision,
    ),
  ).toThrow('import verification refused');
  expect(() =>
    owner.commit(request, () => ({ ...verified(), sourceUuid: 'different' }), picker.revision),
  ).toThrow();
  expect(db.serialize().equals(state)).toBe(true);
  const returned = owner.returnToPanel(randomUUID(), request.origin.importId, picker.revision)!;
  expect(returned).toMatchObject({
    formId: 'GM-002',
    origin: null,
    receipt: null,
    selectedCampaignCharacterIdOrNull: null,
  });
  expect(() => owner.commit(request, verified, picker.revision)).toThrow();
  expect(owner.closePanel(randomUUID(), returned.revision)).toBeNull();
  reopen();
  expect(store().readPanel()).toBeNull();
  expect(store().committed(request.commandId)).toBeNull();
  expect(store().listCandidates(() => 'unexpected')).toEqual([]);
  expect(store().hasSourceCollision(sourceUuid)).toBe(false);
  expect(domainRows()).toEqual(before);
});

it('cannot certify an old campaign by initializing the installation after migration 32', () => {
  openFixture('LATE_IDENTITY');
  const { owner, picker, request } = openImport();
  const marker = () =>
    db
      .prepare('SELECT * FROM campaign_checkpoint_origin WHERE campaign_id=?')
      .get(authority.campaignId);
  expect(marker()).toMatchObject({
    origin_kind: 'LEGACY',
    legacy_evidence_json: null,
    legacy_signature: null,
  });
  const original = marker();
  const checkRefusal = (current: ReturnType<typeof store>) => {
    expect(current.readPanel()).toEqual(picker);
    const before = db.serialize();
    const validate = vi.fn(verified);
    expect(() => current.commit(request, validate, picker.revision)).toThrow('CORRUPT_STORAGE');
    expect(validate).not.toHaveBeenCalled();
    expect(current.committed(request.commandId)).toBeNull();
    expect(marker()).toEqual(original);
    expect(db.serialize().equals(before)).toBe(true);
  };
  checkRefusal(owner);
  reopen();
  checkRefusal(store());
});

it('restores a signed candidate, exact bytes and receipt after cold reopen and replays without reopening the old picker', () => {
  openFixture();
  const before = domainRows();
  const { owner, picker, request } = openImport();
  const receipt = owner.commit(request, verified, picker.revision);
  expect(
    db
      .prepare('SELECT origin_kind FROM campaign_checkpoint_origin WHERE campaign_id=?')
      .get(authority.campaignId),
  ).toEqual({ origin_kind: 'MIGRATED' });
  expect(
    db
      .prepare('SELECT version_index FROM campaign_checkpoint_version WHERE campaign_id=?')
      .all(authority.campaignId),
  ).toEqual([{ version_index: 1 }]);
  expect(receipt).toMatchObject({
    status: 'PENDING_OWNER_LINK',
    importId: request.origin.importId,
    sourceUuid,
    documentChecksum,
  });
  expect(
    new Set([receipt.importId, receipt.candidateId, receipt.receiptId, receipt.commandId]).size,
  ).toBe(4);
  reopen();
  const cold = store();
  const result = cold.readPanel()!;
  expect(result).toMatchObject({ formId: 'CHR-045', origin: request.origin, receipt });
  expect(cold.readCommittedDocument(receipt.importId)).toBe(documentText);
  expect(cold.committed(request.commandId)).toEqual({
    receipt,
    expectedRevisions: revisions,
    parentRevisions: revisions,
    origin: request.origin,
    commitRevision: result.revision,
  });
  const name = vi.fn((text: string) => {
    expect(text).toBe(documentText);
    return 'Архив';
  });
  expect(cold.listCandidates(name)).toEqual([{ ...receipt, name: 'Архив' }]);
  expect(name).toHaveBeenCalledOnce();
  expect(cold.hasSourceCollision(sourceUuid)).toBe(true);
  expect(campaignSourcesInUse(db, authority, [sourceUuid])).toBe(true);
  expect(campaignSourcesInUse(db, { ...authority, campaignId: randomUUID() }, [sourceUuid])).toBe(
    false,
  );
  const panel = cold.returnToPanel(randomUUID(), receipt.importId, result.revision)!;
  const newer = cold.beginImport(randomUUID(), panel.revision)!;
  expect(newer.origin?.importId).not.toBe(receipt.importId);
  const duplicate = { ...request, origin: newer.origin!, commandId: randomUUID() };
  expect(() => cold.commit(duplicate, verified, newer.revision)).toThrow();
  expect(() => cold.readCommittedDocument(receipt.importId)).toThrow();
  expect(cold.readPanel()).toEqual(newer);
  authority = {
    ...authority,
    revisions: { ...revisions, projectionRevision: revisions.projectionRevision + 1 },
  };
  const preReplay = db.serialize();
  const noValidation = vi.fn(() => {
    throw Error('replay must use the sealed result');
  });
  expect(cold.readPanel()).toEqual(newer);
  expect(cold.commit(request, noValidation, picker.revision)).toEqual(receipt);
  const alias = randomUUID();
  expect(cold.commit({ ...request, commandId: alias }, noValidation, picker.revision)).toEqual(
    receipt,
  );
  expect(cold.committedByImport(receipt.importId, alias)).toEqual(
    cold.committed(request.commandId),
  );
  expect(cold.committed(alias)).toBeNull();
  expect(() => cold.committedByImport(receipt.importId, newer.origin!.importId)).toThrow(
    GmImportReplayConflict,
  );
  expect(cold.committed(request.commandId)?.receipt).toEqual(receipt);
  expect(noValidation).not.toHaveBeenCalled();
  for (const changed of [
    { ...request, commandId: newer.origin!.importId },
    { ...request, commandId: alias, documentText: documentText.trim() },
    { ...request, commandId: alias, documentChecksum: 'a'.repeat(64) },
    { ...request, expectedRevisions: authority.revisions },
    { ...request, origin: { ...request.origin, signature: 'wrong' } },
  ]) {
    expect(() => cold.commit(changed, verified, picker.revision)).toThrow(GmImportReplayConflict);
  }
  expect(db.serialize().equals(preReplay)).toBe(true);
  expect(domainRows()).toEqual(before);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('samples host UTC only for a new COMMIT and never exposes or refreshes it on replay', () => {
  openFixture();
  const clock = vi.fn(() => committedAt);
  const { owner, picker, request } = openImport(store(clock));
  expect(clock).not.toHaveBeenCalled();
  const before = db.serialize();
  for (const invalid of ['invalid', '2026-02-29T00:00:00.000Z', '2026-11-02T01:02:03Z']) {
    clock.mockReturnValueOnce(invalid);
    expect(() => owner.commit(request, verified, picker.revision)).toThrow();
    expect(db.serialize().equals(before)).toBe(true);
  }
  clock.mockClear();
  const receipt = owner.commit(request, verified, picker.revision);
  expect(clock).toHaveBeenCalledOnce();
  expect(receipt).not.toHaveProperty('committedAt');
  const row = eventRow(request.commandId);
  expect(s.parseCanonicalObject(row.record_json)).toMatchObject({
    committedAt,
    operation: { kind: 'COMMIT' },
  });
  reopen();
  const cold = store(() => {
    throw Error('recovery cannot consult the clock');
  });
  const saved = db.serialize();
  expect(cold.readPanel()?.receipt).toEqual(receipt);
  expect(cold.committed(request.commandId)?.receipt).toEqual(receipt);
  for (const commandId of [request.commandId, randomUUID()]) {
    expect(cold.commit({ ...request, commandId }, verified, picker.revision)).toEqual(receipt);
  }
  expect(eventRow(request.commandId)).toEqual(row);
  expect(db.serialize().equals(saved)).toBe(true);
});

it('authenticates the time, rejects malformed signed values and replays legacy commits', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  const receipt = owner.commit(request, verified, picker.revision);
  const row = eventRow(request.commandId);
  const { committedAt: _original, ...legacy } = s.parseCanonicalObject(row.record_json);
  const identity = readDeviceInstallationIdentity(db, authority.ownerDeviceId)!;
  const key = createPrivateKey({
    key: Buffer.from(identity.privateKeyPkcs8Base64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  // Rebuild both hashes so they cannot mask a missing signature or time check.
  function replaceTail(body: unknown, signature?: string) {
    const json = s.canonical(body);
    const digest = s.sha(json);
    const bytes = Buffer.from(s.canonical({ purpose: 'SYMBIOSIS_GM_IMPORT_EVENT_V1', body }));
    db.prepare(
      'UPDATE gm_import_event SET record_json=?,record_sha256=?,signature=? WHERE request_id=?',
    ).run(json, digest, signature ?? sign(null, bytes, key).toString('base64'), request.commandId);
    db.prepare('UPDATE gm_import_head SET record_sha256=? WHERE campaign_id=?').run(
      digest,
      authority.campaignId,
    );
  }
  replaceTail(legacy, row.signature);
  expect(() => owner.committed(request.commandId)).toThrow();
  for (const malformed of [null, '2026-02-29T00:00:00.000Z', '2026-11-02T01:02:03Z']) {
    replaceTail({ ...legacy, committedAt: malformed });
    const corrupt = db.serialize();
    expect(() => owner.readPanel()).toThrow();
    expect(() => owner.commit(request, verified, picker.revision)).toThrow();
    expect(db.serialize().equals(corrupt)).toBe(true);
  }
  replaceTail(legacy);
  reopen();
  const saved = db.serialize();
  const cold = store();
  expect(cold.readPanel()?.receipt).toEqual(receipt);
  expect(cold.commit(request, verified, picker.revision)).toEqual(receipt);
  expect(eventRow(request.commandId).record_json).toBe(s.canonical(legacy));
  expect(db.serialize().equals(saved)).toBe(true);
});

it('preserves the current GM child across a background parent advance, rejects the stale apply and expires a child after navigation to a different visit', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  const original = authority;
  authority = {
    ...authority,
    revisions: {
      ...revisions,
      stateRevision: revisions.stateRevision + 1,
      projectionRevision: revisions.projectionRevision + 1,
    },
  };
  expect(owner.readPanel()).toEqual(picker);
  const noValidation = vi.fn(verified),
    before = db.serialize();
  expect(() => owner.commit(request, noValidation, picker.revision, original.revisions)).toThrow();
  expect(() => owner.commit(request, noValidation, picker.revision, authority.revisions)).toThrow();
  expect(noValidation).not.toHaveBeenCalled();
  expect(db.serialize().equals(before)).toBe(true);
  const live = {
    ...request,
    expectedRevisions: {
      ...authority.revisions,
      projectionRevision: authority.revisions.projectionRevision + picker.revision + 2,
    },
  };
  const receipt = owner.commit(live, verified, picker.revision, authority.revisions);
  const atCommit = authority.revisions;
  expect(atCommit).not.toEqual(request.origin.revisions);
  expect(atCommit).not.toEqual(live.expectedRevisions);
  expect(owner.committed(live.commandId)?.parentRevisions).toEqual(atCommit);
  authority = { ...authority, parentEntryIdOrNull: null };
  expect(owner.readPanel()).toBeNull();
  expect(() => owner.openPanel(randomUUID())).toThrow();
  authority = { ...authority, parentEntryIdOrNull: randomUUID() };
  expect(owner.readPanel()).toBeNull();
  expect(owner.committedByImport(receipt.importId, randomUUID())).toMatchObject({
    receipt,
    parentRevisions: atCommit,
    expectedRevisions: live.expectedRevisions,
  });
  expect(owner.openPanel(randomUUID())?.formId).toBe('GM-002');
});

it('rolls back event, head, document and receipt on write failures or a mutable validation callback and permits exact retry', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  db.exec(
    "CREATE TRIGGER stop_gm_import BEFORE INSERT ON gm_import_candidate BEGIN SELECT RAISE(ABORT,'FAILED_CANDIDATE'); END",
  );
  const initial = db.serialize();
  expect(() => owner.commit(request, verified, picker.revision)).toThrow('FAILED_CANDIDATE');
  expect(db.serialize().equals(initial)).toBe(true);
  expect(owner.readPanel()).toEqual(picker);
  expect(owner.committed(request.commandId)).toBeNull();
  db.exec('DROP TRIGGER stop_gm_import');
  const clean = db.serialize();
  expect(() =>
    owner.commit(
      request,
      () => {
        db.prepare(
          'UPDATE campaign SET projectionRevision=projectionRevision+1 WHERE campaign_id=?',
        ).run(authority.campaignId);
        return verified();
      },
      picker.revision,
    ),
  ).toThrow();
  expect(db.serialize().equals(clean)).toBe(true);
  db.prepare("INSERT INTO campaign_character_copy VALUES(?,?,?,'PROPOSED','{}')").run(
    randomUUID(),
    authority.campaignId,
    sourceUuid,
  );
  expect(owner.hasSourceCollision(sourceUuid)).toBe(true);
  expect(() => owner.commit(request, verified, picker.revision)).toThrow();
  db.prepare('DELETE FROM campaign_character_copy WHERE campaign_id=? AND source_uuid=?').run(
    authority.campaignId,
    sourceUuid,
  );
  expect(owner.commit(request, verified, picker.revision).status).toBe('PENDING_OWNER_LINK');
  const saved = eventRow(request.commandId);
  expect(s.parseCanonicalObject(saved.record_json)).toMatchObject({ committedAt });
});

it('requires the current GM for candidate, source and outcome reads and fails closed on damaged private documents', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  const receipt = owner.commit(request, verified, picker.revision);
  const current = authority;
  for (const foreign of [
    { ...current, ownerDeviceId: randomUUID() },
    { ...current, campaignId: randomUUID() },
    { ...current, gmLocalContextId: randomUUID() },
    { ...current, masterProfileId: randomUUID() },
    { ...current, masterAuthorityRevision: current.masterAuthorityRevision + 1 },
  ]) {
    authority = foreign;
    expect(() => owner.listCandidates(() => 'private')).toThrow();
    expect(() => owner.committed(receipt.commandId)).toThrow();
    expect(() => owner.committedByImport(receipt.importId, randomUUID())).toThrow();
    expect(() => owner.hasSourceCollision(sourceUuid)).toThrow();
    expect(() => owner.commit(request, verified, picker.revision)).toThrow();
  }
  authority = current;
  db.prepare('UPDATE gm_import_candidate SET document_text=? WHERE import_id=?').run(
    documentText.trim(),
    receipt.importId,
  );
  reopen();
  expect(() => store().readPanel()).toThrow();
  expect(() => store().committed(receipt.commandId)).toThrow();
  expect(() => store().listCandidates(() => 'private')).toThrow();
  db.prepare('DELETE FROM gm_import_candidate WHERE import_id=?').run(receipt.importId);
  expect(() => store().hasSourceCollision(sourceUuid)).toThrow();
  expect(() => store().readPanel()).toThrow();
});

it('upgrades a populated schema 27 without rewriting any signed import, file or reserved UUID', () => {
  openFixture(31);
  removeEmptyImportSchema(db);
  expect(
    applyMigrationSequence(
      db,
      Array.from({ length: 27 }, (_, index) => knownMigration(index + 1)!),
    ),
  ).toBe(27);
  const { owner, picker, request } = openImport();
  const receipt = owner.commit(request, verified, picker.revision);
  const before = domainRows();
  const original = eventRow(request.commandId);
  expect(owner.readCommittedDocument(receipt.importId)).toBe(documentText);
  reopen();
  expect(readAppliedMigrationVersion(db)).toBe(33);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  const after = store();
  expect(domainRows()).toEqual(before);
  expect(eventRow(request.commandId)).toEqual(original);
  expect(after.committed(request.commandId)?.receipt).toEqual(receipt);
  expect(after.readCommittedDocument(receipt.importId)).toBe(documentText);
  expect(after.hasSourceCollision(receipt.sourceUuid)).toBe(true);
  expect(after.linkHistory()).toMatchObject([
    { receipt, status: 'WAITING', revision: 0, verified: false },
  ]);
  expect(after.commit(request, verified, picker.revision)).toEqual(receipt);
  expect(db.prepare('SELECT candidate_id,reserved_source_uuid FROM gm_import_link').all()).toEqual([
    { candidate_id: receipt.candidateId, reserved_source_uuid: sourceUuid },
  ]);
  expect(db.prepare('SELECT * FROM gm_import_link_event').all()).toEqual([]);
});

function prepareLocalOffer() {
  openFixture();
  const { ownerDeviceId: device, gmLocalContextId: gmContextId, campaignId } = authority;
  const origin = { gmContextId, campaignId, returnFormId: 'CMP-009', gmDeliveryProof: s.sha('gm') };
  const allow = () => undefined;
  const state = () => readHostLocalSeatHandoff(db, device);
  const mutation = () => ({
    commandId: randomUUID(),
    expectedRevision: state().revision,
    activeProof: state().activeProof,
  });
  openHostLocalSeatSetup(db, device, { ...mutation(), origin, setupProof: s.sha('setup') }, allow);
  for (const id of [randomUUID(), randomUUID()])
    createHostSeatProfile(
      db,
      device,
      {
        ...mutation(),
        origin,
        profile: { targetLocalOwnerId: id, targetProfileLabel: 'Одна метка' },
      },
      allow,
    );
  returnHostSeatSetup(db, device, { ...mutation(), formId: 'CMP-009' }, allow);
  const [first, second] = readLocalImportAddresses(db, campaignId);
  const address = first!;
  expect(second!.label).toBe(address.label);
  expect(second!.controllerSeat).not.toBe(address.controllerSeat);
  const { owner, picker, request } = openImport();
  const text = JSON.stringify({ metadata: { name: 'Ива' } });
  const { candidateId } = owner.commit(
    { ...request, documentText: text },
    verified,
    picker.revision,
  );
  const command = (revision: number) => ({
    commandId: randomUUID(),
    requestSha256: s.sha(randomUUID()),
    expectedRevisions: revisions,
    revision,
    candidateId,
  });
  // The host owns the proof validator. This fixture isolates the signed
  // candidate, seat and decision journals behind that callback.
  const source = { ownerDeviceId: randomUUID(), keyFingerprintSha256: s.sha('source') };
  const challenge: ImportSourceChallenge = {
    schemaVersion: 1,
    challengeId: randomUUID(),
    campaignId,
    candidateId,
    host: { ownerDeviceId: device, keyFingerprintSha256: s.sha('host') },
    source,
    sourceKind: 'LOCAL_FINAL',
    descriptor: {
      sourceUuid,
      sourceSnapshotId: randomUUID(),
      finalSnapshotVersion: 1,
      metadataRevision: 1,
      sourceChecksum: s.sha('source'),
      exportChecksum: documentChecksum,
      exportBytesSha256: s.sha(text),
      baselineVersion: s.sha('fixture'),
    },
    signatureBase64: 'fixture',
  };
  const issued = owner.manage(command(0), () => ({ kind: 'CHALLENGE', challenge }), allow);
  acceptImportProof(
    db,
    campaignId,
    candidateId,
    challenge,
    {
      challengeId: challenge.challengeId,
      commandId: randomUUID(),
      exportCommandId: randomUUID(),
      exportReceiptId: randomUUID(),
      sourceIdentity: {
        ...source,
        schemaVersion: 1,
        algorithm: 'ED25519',
        publicKeySpkiBase64: 'fixture',
      },
      canonicalWitnessText: 'private history',
      signatureBase64: 'fixture',
    },
    allow,
  );
  const handoffId = randomUUID();
  const offer = (selected: LocalImportAddress, clock?: () => string) => {
    const message = { campaignId, selection: selected, candidateId, expectedRevisions: revisions };
    const requestSha256 = postSaveSha256(canonicalPostSaveJson(message));
    expect(requestSha256).toBe(reconnectFingerprint(message));
    return store(clock).manage(
      { ...command(2), requestSha256 },
      () => ({ kind: 'OFFER', address: selected, handoffId }),
      allow,
    );
  };
  return { address, second, state, mutation, allow, candidateId, handoffId, offer, issued };
}

it('rolls back a nested local OFFER fenced by its clock and preserves the old receipt', () => {
  const { address, offer, issued } = prepareLocalOffer();
  const before = db.serialize();
  const clock = () => {
    expect(fenceReplicaFailure(db, authority.campaignId)).toBe(true);
    return committedAt;
  };
  expect(() => db.transaction(() => offer(address, clock)).immediate()).toThrow('UNAVAILABLE');
  expect(() => db.transaction(() => offer(address)).immediate()).toThrow('UNAVAILABLE');
  expect(store().managementReceipt(issued.commandId)).toEqual(issued);
  expect(db.serialize().equals(before)).toBe(true);
});

it('binds a local offer to a seat, rolls back a failed return and replays only the original NET-028 answer', () => {
  const { address, second, state, mutation, allow, candidateId, handoffId, offer } =
    prepareLocalOffer();
  const { ownerDeviceId: device, gmLocalContextId: gmContextId, campaignId } = authority;
  expect(() => offer({ ...address, controllerSeat: second!.controllerSeat })).toThrow();
  const saved = offer(address);
  const read = () => readLocalImportRecipient(db, address, handoffId)!;
  const { offerId, offerRevision, authorityRevision, signature } = read();
  expect(readLocalImportAddresses(db, campaignId)).toEqual([second]);
  expect(() =>
    readImportRecipient(db, {
      ...address,
      technicalSessionId: randomUUID(),
      registrationRevision: 1,
    }),
  ).toThrow();
  expect(readLocalImportRecipient(db, second!, handoffId)).toBeNull();
  expect(readLocalImportRecipient(db, address, randomUUID())).toBeNull();
  const wrongDigest = s.sha('different-envelope');
  expect(() => readLocalImportOfferReceipt(db, campaignId, saved.commandId, wrongDigest)).toThrow();
  expect(JSON.stringify(read())).not.toContain('private history');
  const decision = {
    candidateId,
    offerId,
    offerRevision,
    authorityRevision,
    signature,
    commandId: randomUUID(),
    requestSha256: s.sha('decline'),
    decision: 'DECLINE' as const,
  };
  const noCopy = () => {
    throw Error('DECLINE cannot create a copy');
  };
  const decline = () =>
    decideLocalImportOwner(db, address, handoffId, decision, noCopy, (receipt) => {
      returnHostImportHandoff(
        db,
        device,
        {
          ...mutation(),
          commandId: 'host-import:' + decision.commandId,
          receipt,
        },
        allow,
      );
    });
  expect(decline).toThrow();
  beginHostImportHandoff(
    db,
    device,
    {
      ...mutation(),
      commandId: 'host-import:' + saved.commandId,
      imported: {
        address,
        candidateId,
        offerId,
        offerRevision,
        handoffIdOrNull: handoffId,
        deliveryId: randomUUID(),
        ownerClaimReceiptIdOrNull: null,
        destinationFormId: 'NET-028',
      },
    },
    allow,
  );
  expect(decline).toThrow();
  const curtain = state().pending!;
  const acknowledged = ackHostLocalSeatHandoff(
    db,
    device,
    {
      commandId: randomUUID(),
      expectedRevision: state().revision,
      role: 'player',
      handoffId,
      signedReturnContext: curtain.signedReturnContext,
      decision: 'ACTIVATE_TARGET',
      recipientProof: s.sha('owner ack'),
    },
    allow,
  );
  markHostImportDelivered(
    db,
    device,
    {
      ...mutation(),
      commandId: 'host-import-shown:' + acknowledged.receipt.receiptId,
    },
    allow,
  );
  const unexpected = (): never => {
    throw Error('A foreign handoff reached admission');
  };
  const handoff = () => createLocalImportHandoff(db, { rules: unexpected, offer: unexpected });
  const shown = state();
  const view = handoff().projection(shown, randomUUID(), 'RECONNECT');
  expect(importCapabilities(view)).toEqual([
    'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK',
    'UI-CMD-IMPORTED-OWNER-CLAIM',
  ]);
  expect(view.presentation.layers.map((layer) => layer.formId)).toEqual(['PLY-029']);
  const projection = JSON.stringify(view);
  for (const secret of [
    'private history',
    gmContextId,
    second!.claimingPlayerId,
    second!.controllerSeat,
  ])
    expect(projection).not.toContain(secret);
  const fresh = localImportBrowserCommand(
    'NET-028::CTA::002',
    decision.commandId,
    view.revisions,
    view.presentation.base.roleFilteredPayload,
  );
  decision.requestSha256 = reconnectFingerprint(fresh);
  const pristine = db.serialize();
  for (const key of ['handoffId', 'deliveryId', 'handoffReceiptId', 'candidateId']) {
    const changed = { ...fresh, payload: { ...fresh.payload, [key]: randomUUID() } };
    expect(() => handoff().apply(shown, changed, unexpected, allow)).toThrow(
      'Invalid local import handoff or delivery',
    );
  }
  expect(db.serialize().equals(pristine)).toBe(true);
  const before = domainRows();
  db.exec(
    "CREATE TRIGGER reject_return BEFORE INSERT ON local_seat_handoff_event BEGIN SELECT RAISE(ABORT,'FAILED_RETURN'); END",
  );
  expect(decline).toThrow();
  db.exec('DROP TRIGGER reject_return');
  expect(read().receiptOrNull).toBeNull();
  expect(store().hasSourceCollision(sourceUuid)).toBe(true);
  const receipt = decline();
  expect(receipt.campaignCharacterId).toBeNull();
  expect(state().pending?.importPhase).toBe('GM_RETURN');
  reopen();
  const snapshot = db.serialize();
  expect(read().receiptOrNull).toEqual(receipt);
  expect(decline()).toEqual(receipt);
  expect(
    readLocalImportDecisionReceipt(db, campaignId, decision.commandId, decision.requestSha256),
  ).toMatchObject({ receiptId: receipt.ownerClaimReceiptId, handoffId, address });
  const pending = { commandId: decision.commandId, requestSha256: decision.requestSha256 };
  expect(handoff().recovered(state(), shown.activeProof!, pending)).toEqual({
    commandId: decision.commandId,
    receiptId: receipt.ownerClaimReceiptId,
    revisions: view.revisions,
    result: { requestSha256: decision.requestSha256 },
  });
  expect(handoff().recovered(state(), s.sha('another owner'), pending)).toBeNull();
  expect(() =>
    handoff().recovered(state(), shown.activeProof!, { ...pending, requestSha256: wrongDigest }),
  ).toThrow();
  expect(
    readLocalImportOfferReceipt(db, campaignId, saved.commandId, saved.requestSha256),
  ).toMatchObject({ receiptId: saved.receiptId, address, offerId });
  expect(() =>
    decideLocalImportOwner(
      db,
      address,
      handoffId,
      { ...decision, decision: 'CLAIM' },
      noCopy,
      allow,
    ),
  ).toThrow();
  expect(() =>
    readLocalImportDecisionReceipt(db, campaignId, decision.commandId, wrongDigest),
  ).toThrow();
  expect(db.serialize().equals(snapshot)).toBe(true);
  expect(domainRows()).toEqual(before);
  expect(store().hasSourceCollision(sourceUuid)).toBe(false);
});

it('closes only the selected pre-copy reservation and preserves both import receipts over physical reopen', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  const first = owner.commit(request, verified, picker.revision);
  const panel = owner.returnToPanel(randomUUID(), first.importId, owner.readPanel()!.revision)!;
  const restored = owner.restoreCandidate(randomUUID(), first.candidateId, panel.revision)!;
  expect(restored.receipt).toEqual(first);
  expect(restored.origin).toEqual(request.origin);
  expect(owner.hasSourceCollision(sourceUuid)).toBe(true);
  const close = {
    commandId: randomUUID(),
    candidateId: first.candidateId,
    revision: 0,
    expectedRevisions: revisions,
    requestSha256: s.sha('close'),
  };
  const apply = () =>
    owner.manage(
      close,
      () => ({ kind: 'CLOSE' }),
      () => {
        throw Error('unexpected history for completed archive');
      },
    );
  db.exec(
    "CREATE TRIGGER stop_close BEFORE UPDATE ON gm_import_link BEGIN SELECT RAISE(ABORT,'FAILED_CLOSE'); END",
  );
  expect(apply).toThrow('FAILED_CLOSE');
  expect(owner.managementReceipt(close.commandId)).toBeNull();
  expect(owner.hasSourceCollision(sourceUuid)).toBe(true);
  db.exec('DROP TRIGGER stop_close');
  const closed = apply();
  expect(owner.hasSourceCollision(sourceUuid)).toBe(false);
  expect(owner.listCandidates(() => sourceUuid)).toHaveLength(0);
  expect(apply).toThrow();
  expect(owner.commit(request, verified, picker.revision)).toEqual(first);
  const secondPanel = owner.returnToPanel(randomUUID(), first.importId, restored.revision)!;
  expect(() =>
    owner.restoreCandidate(randomUUID(), first.candidateId, secondPanel.revision),
  ).toThrow();
  const replaceOriginal = (bytes: string) =>
    db
      .prepare('UPDATE gm_import_candidate SET document_text=? WHERE import_id=?')
      .run(bytes, first.importId);
  replaceOriginal(documentText.trim());
  reopen();
  const damaged = store();
  const before = db.serialize();
  expect(() => damaged.hasSourceCollision(sourceUuid)).toThrow();
  expect(() => campaignSourcesInUse(db, authority, [sourceUuid])).toThrow();
  expect(() => damaged.beginImport(randomUUID(), secondPanel.revision)).toThrow();
  expect(db.serialize().equals(before)).toBe(true);
  replaceOriginal(documentText);
  reopen();
  const valid = store();
  expect(valid.hasSourceCollision(sourceUuid)).toBe(false);
  const secondPicker = valid.beginImport(randomUUID(), secondPanel.revision)!;
  const second = valid.commit(
    { ...request, commandId: randomUUID(), origin: secondPicker.origin! },
    verified,
    secondPicker.revision,
  );
  expect(second.candidateId).not.toBe(first.candidateId);
  reopen();
  const after = store();
  expect(after.managementReceipt(close.commandId)).toEqual(closed);
  expect(after.commit(request, verified, picker.revision)).toEqual(first);
  expect(after.hasSourceCollision(sourceUuid)).toBe(true);
  expect(after.listCandidates(() => sourceUuid)).toEqual([{ ...second, name: sourceUuid }]);
  expect(after.linkHistory().map((item) => item.status)).toEqual(['CLOSED', 'WAITING']);
  expect(
    db.prepare('SELECT document_text FROM gm_import_candidate ORDER BY rowid').pluck().all(),
  ).toEqual([documentText, documentText]);
  db.prepare('DELETE FROM gm_import_link_event WHERE candidate_id=?').run(first.candidateId);
  expect(() => after.hasSourceCollision(sourceUuid)).toThrow();
});

it('does not release the imported UUID when a relational reservation disappears without a signed decision', () => {
  openFixture();
  const { owner, picker, request } = openImport();
  const first = owner.commit(request, verified, picker.revision);
  db.prepare(
    "UPDATE gm_import_link SET reserved_source_uuid=NULL,status='CLOSED' WHERE candidate_id=?",
  ).run(first.candidateId);
  expect(() => campaignSourcesInUse(db, authority, [sourceUuid])).toThrow();
  expect(() => owner.readPanel()).toThrow();
  expect(() => owner.committed(request.commandId)).toThrow();
});
