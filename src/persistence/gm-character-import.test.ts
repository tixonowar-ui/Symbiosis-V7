import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import { hasCampaignCharacterSource } from './campaign-admission-decision.js';
import { readLocalGmProfile, type GmRequestReviewScope } from './campaign-creation.js';
import { openPersistenceDatabase } from './database.js';
import {
  createGmImportStore,
  type GmImportAuthority,
  type GmImportCommit,
} from './gm-character-import.js';

let db: Database.Database, directory: string, filename: string;
let authority: GmImportAuthority;
const revisions = { stateRevision: 0, projectionRevision: 9, actorVisibilityRevision: 3 };
const documentChecksum = createHash('sha256').update('verified export body').digest('hex');
// #156 also emits opaque completed-copy identifiers such as "archive-copy".
const sourceUuid = 'archive-copy';
const documentText = '\ufeff{ "sourceUuid": "archive-copy", "name": "Архив" }\r\n';
const verified = () => ({ sourceUuid, documentChecksum });
const store = () => createGmImportStore(db, () => authority);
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
function openImport() {
  const owner = store(),
    panel = owner.openPanel(randomUUID())!,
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
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'symbiosis-gm-import-'));
  filename = join(directory, 'campaign.sqlite');
  writeFileSync(
    filename,
    gunzipSync(readFileSync('tests/fixtures/enemy-custom-v1/schema22-custom-v1.sqlite.gz')),
  );
  db = openPersistenceDatabase(filename);
  const scope = db
    .prepare<[], GmRequestReviewScope>(
      'SELECT owner_device_id AS ownerDeviceId,context_id AS gmLocalContextId,campaign_id AS campaignId FROM gm_request_queue_view',
    )
    .get()!;
  const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
  initializeNetworkInstallation(db);
  authority = {
    ...scope,
    masterProfileId: profile.masterProfileId,
    masterAuthorityRevision: profile.masterAuthorityRevision,
    revisions,
  };
});
afterEach(() => {
  try {
    if (db?.open) db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('binds the private picker before file selection, returns to its confirmed context and reserves no character on refusal or cancellation', () => {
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
        throw new Error('BLOCKED');
      },
      picker.revision,
    ),
  ).toThrow('BLOCKED');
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

it('restores a signed candidate, exact bytes and receipt after cold reopen and replays without reopening the old picker', () => {
  const before = domainRows();
  const { owner, picker, request } = openImport();
  const receipt = owner.commit(request, verified, picker.revision);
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
  expect(hasCampaignCharacterSource(db, authority.campaignId, sourceUuid)).toBe(true);
  expect(hasCampaignCharacterSource(db, randomUUID(), sourceUuid)).toBe(false);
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
  expect(cold.readPanel()).toBeNull();
  expect(cold.commit(request, noValidation, picker.revision)).toEqual(receipt);
  expect(cold.committed(request.commandId)?.receipt).toEqual(receipt);
  expect(noValidation).not.toHaveBeenCalled();
  for (const changed of [
    { ...request, commandId: randomUUID() },
    { ...request, documentText: documentText.trim() },
    { ...request, expectedRevisions: authority.revisions },
    { ...request, origin: { ...request.origin, signature: 'wrong' } },
  ]) {
    expect(() => cold.commit(changed, verified, picker.revision)).toThrow();
  }
  expect(db.serialize().equals(preReplay)).toBe(true);
  expect(domainRows()).toEqual(before);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('rolls back event, head, document and receipt on write failures or a mutable validation callback and permits exact retry', () => {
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
});

it('requires the current GM for candidate, source and outcome reads and fails closed on damaged private documents', () => {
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
