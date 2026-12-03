import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';

/** Separate read-only connection. Diagnostics identify the imported bytes without copying them. */
export function inspectGmImportCandidate(databasePath: string, includeJournal = false) {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const candidates = db
      .prepare<
        [],
        {
          candidateId: string;
          receiptId: string;
          importId: string;
          commandId: string;
          sourceUuid: string;
          document: string;
        }
      >(
        'SELECT candidate_id AS candidateId,receipt_id AS receiptId,import_id AS importId,command_id AS commandId,source_uuid AS sourceUuid,document_text AS document FROM gm_import_candidate ORDER BY rowid',
      )
      .all()
      .map(({ document, ...identity }) => ({
        ...identity,
        fileSha256: createHash('sha256').update(document, 'utf8').digest('hex'),
      }));
    const commits = db
      .prepare<[], { commandId: string; recordSha256: string }>(
        "SELECT request_id AS commandId, record_sha256 AS recordSha256 FROM gm_import_event WHERE json_extract(record_json,'$.operation.kind')='COMMIT' ORDER BY revision",
      )
      .all();
    const authority = createHash('sha256');
    for (const table of [
      'local_character',
      'local_character_owner',
      'local_gm_profile',
      'local_gm_context',
      'campaign',
      'campaign_checkpoint',
      'campaign_character_copy',
      'campaign_admission_controller',
    ]) {
      authority.update(
        JSON.stringify([table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
      );
    }
    const journal = createHash('sha256');
    if (includeJournal) {
      for (const table of ['gm_import_event', 'gm_import_head', 'gm_import_candidate']) {
        journal.update(
          JSON.stringify([table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
        );
      }
    }
    return {
      candidates,
      commits,
      authoritySha256: authority.digest('hex'),
      ...(includeJournal ? { journalSha256: journal.digest('hex') } : {}),
    };
  } finally {
    db.close();
  }
}
