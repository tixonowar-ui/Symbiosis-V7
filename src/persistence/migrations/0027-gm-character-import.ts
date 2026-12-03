/** The import retains its independent source before any owner claim, admission or PC exists. */
export const GM_IMPORT_IDENTITIES = [
  ['gm_import_event', ['request_id', 'opened_import_id']],
  ['gm_import_candidate', ['candidate_id', 'receipt_id']],
] as const;

export const migration0027 = {
  version: 27,
  name: 'gm-character-import',
  sql: `CREATE TABLE gm_import_event (
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 gm_context_id TEXT NOT NULL REFERENCES local_gm_context(context_id),
 revision INTEGER NOT NULL CHECK(revision > 0),
 request_id TEXT NOT NULL UNIQUE,
 opened_import_id TEXT UNIQUE,
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64 AND record_sha256 NOT GLOB '*[^0-9a-f]*'),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 PRIMARY KEY(campaign_id,gm_context_id,revision)
) STRICT;
CREATE TABLE gm_import_head (
 campaign_id TEXT NOT NULL,
 gm_context_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64 AND record_sha256 NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(campaign_id,gm_context_id),
 FOREIGN KEY(campaign_id,gm_context_id,revision) REFERENCES gm_import_event(campaign_id,gm_context_id,revision)
) STRICT;
CREATE TABLE gm_import_candidate (
 candidate_id TEXT PRIMARY KEY NOT NULL,
 import_id TEXT NOT NULL UNIQUE REFERENCES gm_import_event(opened_import_id),
 command_id TEXT NOT NULL UNIQUE REFERENCES gm_import_event(request_id),
 receipt_id TEXT NOT NULL UNIQUE,
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 source_uuid TEXT NOT NULL,
 document_text TEXT NOT NULL,
 UNIQUE(campaign_id,source_uuid)
) STRICT;`,
} as const;
