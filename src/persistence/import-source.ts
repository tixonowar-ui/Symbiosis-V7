import type Database from 'better-sqlite3';

export function sourceSignedInput(purpose: string, canonicalBody: string): string {
  return 'SYMBIOSIS_IMPORT_SOURCE_V1/' + purpose + '\n' + canonicalBody;
}

export interface ImportSourcePeer {
  readonly ownerDeviceId: string;
  readonly keyFingerprintSha256: string;
}
export interface ImportSourceIdentity extends ImportSourcePeer {
  readonly schemaVersion: 1;
  readonly algorithm: 'ED25519';
  readonly publicKeySpkiBase64: string;
}
export interface ImportSourceChallenge {
  readonly schemaVersion: 1;
  readonly challengeId: string;
  readonly campaignId: string;
  readonly candidateId: string;
  readonly host: ImportSourcePeer;
  readonly source: ImportSourcePeer;
  readonly sourceKind: 'LOCAL_FINAL';
  readonly descriptor: {
    readonly sourceUuid: string;
    readonly sourceSnapshotId: string;
    readonly finalSnapshotVersion: number;
    readonly metadataRevision: number;
    readonly sourceChecksum: string;
    readonly exportChecksum: string;
    readonly exportBytesSha256: string;
    readonly baselineVersion: string;
  };
  readonly signatureBase64: string;
}
export interface ImportSourceProof {
  readonly challengeId: string;
  readonly commandId: string;
  readonly exportCommandId: string;
  readonly exportReceiptId: string;
  readonly sourceIdentity: ImportSourceIdentity;
  readonly canonicalWitnessText: string;
  readonly signatureBase64: string;
}

/** The author can be a third installation with no network tab or campaign application. */
export const IMPORT_SOURCE_SQL = `
CREATE TABLE import_source_pin (
  device_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  PRIMARY KEY(device_id, campaign_id)
) STRICT;

CREATE TABLE import_source_consent (
  command_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  source_uuid TEXT NOT NULL REFERENCES local_character(local_character_id),
  challenge_id TEXT NOT NULL UNIQUE,
  export_command_id TEXT NOT NULL REFERENCES local_character_post_save_command(command_id),
  consent_json TEXT NOT NULL CHECK (json_valid(consent_json)),
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  FOREIGN KEY(device_id, campaign_id) REFERENCES import_source_pin(device_id, campaign_id)
) STRICT;
`;

export function listSourceExports(db: Database.Database, device: string, character: string) {
  return db
    .prepare(
      `SELECT c.command_id FROM local_character_post_save_command c
    JOIN local_character_post_save_head h ON h.scope_id=c.scope_id
    WHERE h.owner_device_id=? AND h.entity_id=? AND h.entity_kind='LOCAL_FINAL'
    AND h.owner_context='PLAYER_LOCAL' AND c.command_kind='UI-CMD-CHAR-EXPORT'
    ORDER BY c.rowid DESC`,
    )
    .pluck()
    .all(device, character) as string[];
}

export function sourcePin(
  db: Database.Database,
  device: string,
  campaign: string,
  insert?: string,
) {
  if (insert !== undefined)
    db.prepare(
      'INSERT INTO import_source_pin(device_id,campaign_id,record_json) VALUES(?,?,?)',
    ).run(device, campaign, insert);
  return db
    .prepare('SELECT record_json FROM import_source_pin WHERE device_id=? AND campaign_id=?')
    .pluck()
    .get(device, campaign) as string | undefined;
}

export interface SourceConsentRow {
  readonly command_id: string;
  readonly device_id: string;
  readonly campaign_id: string;
  readonly source_uuid: string;
  readonly challenge_id: string;
  readonly export_command_id: string;
  readonly consent_json: string;
  readonly result_json: string | null;
}

export function sourceConsent(db: Database.Database, id: string) {
  return db.prepare('SELECT * FROM import_source_consent WHERE command_id=?').get(id) as
    SourceConsentRow | undefined;
}

export function listSourceConsents(db: Database.Database, device: string, character: string) {
  return db
    .prepare(
      'SELECT * FROM import_source_consent WHERE device_id=? AND source_uuid=? ORDER BY rowid DESC',
    )
    .all(device, character) as SourceConsentRow[];
}

export function insertSourceConsent(
  db: Database.Database,
  row: Omit<SourceConsentRow, 'result_json'>,
) {
  db.prepare(
    `INSERT INTO import_source_consent
    (command_id,device_id,campaign_id,source_uuid,challenge_id,export_command_id,consent_json)
    VALUES(@command_id,@device_id,@campaign_id,@source_uuid,@challenge_id,@export_command_id,@consent_json)`,
  ).run(row);
}

export function confirmSourceConsent(
  db: Database.Database,
  id: string,
  consent: string,
  result: string,
) {
  if (
    db
      .prepare(
        `UPDATE import_source_consent SET result_json=? WHERE command_id=? AND consent_json=? AND result_json IS NULL`,
      )
      .run(result, id, consent).changes !== 1
  )
    throw new Error('Source confirmation unavailable');
}
