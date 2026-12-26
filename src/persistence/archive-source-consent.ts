import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { checkImportSeal, sealImport } from './gm-character-import.js';
import { archiveChallengeInUse, sourcePin, type SourceConsentRow } from './import-source.js';
import {
  readPostSaveCommandById,
  readPostSaveHead,
  type PostSaveHead,
} from './local-character-post-save.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { campaignEnemyIdentityInUse, npcIdentityInUse } from './npc-identities.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
const CONSENT = 'UI-CMD-IMPORT-SOURCE-PROVE';
const ACK = 'ARCHIVE_IMPORT_SOURCE_ACK';
const PURPOSE = 'SYMBIOSIS_FINISHED_CHARACTER_CONSENT_V1';

// Neither the remote proof command nor the receiver's receipt may become a local
// post-save key. The receiving journal can live on this very installation.
function envelope(
  head: PostSaveHead,
  commandKind: string,
  commandId: string,
  receiptId: string,
  request: string,
) {
  const receipt = s.canonical({ commandId, receiptId, revisions: head.scope.baseRevisions });
  const body = {
    scope: head.scope,
    commandKind,
    requestSha256: s.sha(request),
    receiptSha256: s.sha(receipt),
  };
  return { receipt, body };
}

function readEntry(db: Db, head: PostSaveHead, row: Row) {
  const commandId = s.uuid(row['command_id']);
  const receiptId = s.uuid(row['receipt_id']);
  const kind = s.text(row['command_kind']);
  const request = s.text(row['request_json']);
  const effects = s.text(row['effects_json']);
  const { receipt, body } = envelope(head, kind, commandId, receiptId, request);
  if (
    (kind !== CONSENT && kind !== ACK) ||
    row['request_sha256'] !== body.requestSha256 ||
    row['receipt_json'] !== receipt ||
    row['receipt_sha256'] !== body.receiptSha256 ||
    row['effects_sha256'] !== s.sha(effects)
  )
    return s.fail();
  const seal = s.object(s.parseCanonicalObject(effects), ['archiveConsentSeal']);
  checkImportSeal(db, head.scope.ownerDeviceId, PURPOSE, body, s.text(seal['archiveConsentSeal']));
  checkEntryIds(db, commandId, receiptId, 'READ');
  return { commandId, kind, value: s.parseCanonicalObject(request) };
}

function checkEntryIds(db: Db, commandId: string, receiptId: string, mode: 'READ' | 'INSERT') {
  if (commandId === receiptId) return s.fail('IDEMPOTENCY_CONFLICT');
  for (const id of [commandId, receiptId]) {
    if (mode === 'INSERT') s.assertUnused(db, id);
    else {
      s.assertUnusedInCampaignJournals(db, id);
      if (npcIdentityInUse(db, id) || campaignEnemyIdentityInUse(db, id)) return s.fail();
    }
    if (
      db
        .prepare(
          `SELECT 1 FROM local_character_post_save_command WHERE command_id<>? AND (command_id=? OR receipt_id=?)
          UNION ALL SELECT 1 FROM local_character_post_save_head WHERE scope_id=?
          UNION ALL SELECT 1 FROM local_character_checkpoint WHERE checkpoint_id=? LIMIT 1`,
        )
        .get(commandId, id, id, id, id)
    )
      return s.fail();
  }
}

function checkReferences(db: Db, head: PostSaveHead, entry: SourceConsentRow) {
  const original = readPostSaveCommandById(db, entry.export_command_id, entry.device_id);
  if (
    entry.device_id !== head.scope.ownerDeviceId ||
    entry.source_uuid !== head.scope.entityId ||
    entry.command_id === entry.challenge_id ||
    entry.export_command_id === entry.command_id ||
    original?.command.commandKind !== 'UI-CMD-CHAR-EXPORT' ||
    !s.same(original.head, head) ||
    sourcePin(db, entry.device_id, entry.campaign_id) === undefined ||
    archiveChallengeInUse(db, entry.challenge_id, entry.command_id) ||
    db.prepare('SELECT 1 FROM import_source_consent WHERE challenge_id=?').get(entry.challenge_id)
  )
    return s.fail();
}

/** Rebuild the private outbox from immutable consent and acknowledgement entries.
 * The old import_source_consent FK requires a real player character, which a
 * custodian neither owns nor needs to materialise. */
export function archiveSourceConsents(db: Db, head: PostSaveHead): SourceConsentRow[] {
  const { scope } = head;
  if (
    scope.ownerContext !== 'GM_ARCHIVE_EXPORT' ||
    scope.entityKind !== 'COMPLETED_CAMPAIGN_COPY' ||
    typeof scope.sourceBinding['archiveId'] !== 'string' ||
    !s.same(readPostSaveHead(db, scope), head)
  )
    return s.fail();
  const rows = db
    .prepare<[string], Row>(
      `SELECT * FROM local_character_post_save_command
       WHERE scope_id=? AND command_kind<>'UI-CMD-CHAR-EXPORT' ORDER BY rowid`,
    )
    .all(scope.scopeId);
  const records = new Map<string, SourceConsentRow>();
  for (const row of rows) {
    const { commandId, kind, value } = readEntry(db, head, row);
    if (kind === ACK) {
      s.object(value, ['consentCommandId', 'consentSha256', 'result']);
      const previous = records.get(s.uuid(value['consentCommandId']));
      if (
        !previous ||
        previous.result_json !== null ||
        value['consentSha256'] !== s.sha(previous.consent_json)
      )
        return s.fail();
      records.set(previous.command_id, { ...previous, result_json: s.text(value['result']) });
      continue;
    }
    const entry: SourceConsentRow = {
      command_id: commandId,
      source_uuid: scope.entityId,
      device_id: scope.ownerDeviceId,
      campaign_id: s.uuid(value['campaign_id']),
      challenge_id: s.uuid(value['challenge_id']),
      export_command_id: s.text(value['export_command_id']),
      consent_json: s.text(value['consent_json']),
      result_json: null,
    };
    if (!s.same(entry, value)) return s.fail();
    checkReferences(db, head, entry);
    records.set(commandId, entry);
  }
  return [...records.values()].reverse();
}

/** Called in the same immediate transaction as the host's verified replay. */
export function appendArchiveSourceConsent(db: Db, head: PostSaveHead, row: SourceConsentRow) {
  if (!db.inTransaction) return s.fail();
  const before = s.changes(db);
  const prior = archiveSourceConsents(db, head).find(
    (saved) => saved.command_id === row.command_id,
  );
  const ack = row.result_json !== null;
  if (ack ? !prior || !s.same(prior, { ...row, result_json: null }) : prior !== undefined)
    return s.fail('IDEMPOTENCY_CONFLICT');
  if (!ack) checkReferences(db, head, row);
  const kind = ack ? ACK : CONSENT;
  const commandId = ack ? randomUUID() : s.uuid(row.command_id);
  const receiptId = randomUUID();
  checkEntryIds(db, commandId, receiptId, 'INSERT');
  const request = s.canonical(
    ack
      ? {
          consentCommandId: row.command_id,
          consentSha256: s.sha(row.consent_json),
          result: row.result_json,
        }
      : row,
  );
  const { receipt, body } = envelope(head, kind, commandId, receiptId, request);
  const effects = s.canonical({
    archiveConsentSeal: sealImport(db, head.scope.ownerDeviceId, PURPOSE, body),
  });
  db.prepare(
    `INSERT INTO local_character_post_save_command
    (command_id,receipt_id,scope_id,command_kind,request_json,request_sha256,
     receipt_json,receipt_sha256,effects_json,effects_sha256)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    commandId,
    receiptId,
    head.scope.scopeId,
    kind,
    request,
    body.requestSha256,
    receipt,
    body.receiptSha256,
    effects,
    s.sha(effects),
  );
  const stored = archiveSourceConsents(db, head).find(
    (saved) => saved.command_id === row.command_id,
  );
  if (s.changes(db) !== before + 1 || !s.same(stored, row)) return s.fail();
}
