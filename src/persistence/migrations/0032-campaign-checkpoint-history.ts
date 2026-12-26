/** Migration can prove that a root existed, never its past receipt boundaries. */
export const CAMPAIGN_CHECKPOINT_HISTORY_TABLES = [
  'campaign_checkpoint_origin',
  'campaign_checkpoint_version',
  'campaign_checkpoint_head',
] as const;

export const migration0032 = {
  version: 32,
  name: 'campaign-checkpoint-history',
  sql: `CREATE TABLE campaign_checkpoint_origin (
 campaign_id TEXT PRIMARY KEY NOT NULL REFERENCES campaign(campaign_id),
 origin_kind TEXT NOT NULL CHECK(origin_kind IN ('LEGACY','MIGRATED','CREATED')),
 legacy_creation_sha256 TEXT CHECK(legacy_creation_sha256 IS NULL OR length(legacy_creation_sha256)=64),
 legacy_evidence_json TEXT CHECK(legacy_evidence_json IS NULL OR json_valid(legacy_evidence_json)),
 legacy_signature TEXT CHECK(legacy_signature IS NULL OR length(legacy_signature)=88)
) STRICT;
INSERT INTO campaign_checkpoint_origin(campaign_id,origin_kind,legacy_creation_sha256)
 SELECT campaign_id,'LEGACY',journal_sha256 FROM campaign_creation_command;
CREATE TABLE campaign_checkpoint_version (
 campaign_id TEXT NOT NULL REFERENCES campaign_checkpoint_origin(campaign_id),
 version_index INTEGER NOT NULL CHECK(version_index>=1),
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 version_hash TEXT NOT NULL CHECK(length(version_hash)=64),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 PRIMARY KEY(campaign_id,version_index)
) STRICT;
CREATE TABLE campaign_checkpoint_head (
 campaign_id TEXT PRIMARY KEY NOT NULL REFERENCES campaign_checkpoint_origin(campaign_id),
 version_index INTEGER NOT NULL CHECK(version_index>=1),
 version_hash TEXT NOT NULL CHECK(length(version_hash)=64),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 FOREIGN KEY(campaign_id,version_index) REFERENCES campaign_checkpoint_version(campaign_id,version_index)
) STRICT;`,
} as const;
