/** The owner link is not a device submission. A claimed copy exists before its final diff. */
export const MASTER_IMPORT_IDENTITIES = [
  ['master_admission_event', ['command_id', 'receipt_id']],
  ['master_admission_identity', ['identity_id']],
] as const;

export const migration0029 = {
  version: 29,
  name: 'master-import-admission',
  sql: `CREATE TABLE master_admission_event (
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 sequence INTEGER NOT NULL CHECK(sequence > 0),
 admission_batch_id TEXT NOT NULL,
 candidate_id TEXT NOT NULL REFERENCES gm_import_candidate(candidate_id),
 command_id TEXT NOT NULL UNIQUE,
 receipt_id TEXT NOT NULL UNIQUE,
 checkpoint_revision INTEGER CHECK(checkpoint_revision IS NULL OR checkpoint_revision>0),
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64 AND record_sha256 NOT GLOB '*[^0-9a-f]*'),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 PRIMARY KEY(campaign_id,sequence),
 UNIQUE(campaign_id,checkpoint_revision)
) STRICT;
CREATE TABLE master_admission_head (
 campaign_id TEXT PRIMARY KEY NOT NULL,
 sequence INTEGER NOT NULL,
 record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64 AND record_sha256 NOT GLOB '*[^0-9a-f]*'),
 FOREIGN KEY(campaign_id,sequence) REFERENCES master_admission_event(campaign_id,sequence)
) STRICT;
CREATE TABLE master_admission_identity (
 identity_id TEXT PRIMARY KEY NOT NULL,
 campaign_id TEXT NOT NULL,
 sequence INTEGER NOT NULL,
 FOREIGN KEY(campaign_id,sequence) REFERENCES master_admission_event(campaign_id,sequence)
) STRICT;
CREATE TABLE master_admission_controller (
 campaign_character_id TEXT PRIMARY KEY NOT NULL REFERENCES campaign_character_copy(campaign_character_id),
 campaign_id TEXT NOT NULL,
 sequence INTEGER NOT NULL,
 owner_device_id TEXT NOT NULL,
 local_controller_seat_id TEXT NOT NULL,
 input_lane_id TEXT NOT NULL,
 UNIQUE(owner_device_id,local_controller_seat_id),
 UNIQUE(owner_device_id,input_lane_id),
 FOREIGN KEY(campaign_id,sequence) REFERENCES master_admission_event(campaign_id,sequence)
) STRICT;`,
} as const;
