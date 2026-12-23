/** A terminal checkpoint closes the existing campaign, preserving all prior identifiers. */
export const CAMPAIGN_FINISH_IDENTITIES = [
  ['campaign_finish', ['archive_id', 'command_id', 'receipt_id', 'checkpoint_id']],
] as const;

export const migration0031 = {
  version: 31,
  name: 'campaign-finish',
  sql: `CREATE TABLE campaign_finish (
 campaign_id TEXT PRIMARY KEY NOT NULL REFERENCES campaign(campaign_id),
 archive_id TEXT NOT NULL UNIQUE,
 command_id TEXT NOT NULL UNIQUE,
 receipt_id TEXT NOT NULL UNIQUE,
 checkpoint_id TEXT NOT NULL UNIQUE,
 completed_at TEXT NOT NULL,
 final_checkpoint_hash TEXT NOT NULL CHECK(length(final_checkpoint_hash)=64),
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 signature TEXT NOT NULL CHECK(length(signature)=88)
) STRICT;`,
} as const;
