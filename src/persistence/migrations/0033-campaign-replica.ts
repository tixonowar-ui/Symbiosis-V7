/** ADR 0107. A new installation registers outside this migration. An older
 * database cannot prove that it has never held a copy by creating empty tables. */
export const CAMPAIGN_REPLICA_TABLES = [
  'replica_content_part',
  'campaign_replica_source',
  'replica_retained_version',
  'replica_storage_event',
  'replica_storage_registration',
] as const;

export const migration0033 = {
  version: 33,
  name: 'campaign-replica',
  sql: `CREATE TABLE replica_storage_registration (
  slot INTEGER PRIMARY KEY NOT NULL CHECK(slot=1),
  registration_json TEXT NOT NULL CHECK(json_valid(registration_json) AND json_type(registration_json)='object'),
  registration_signature TEXT NOT NULL CHECK(length(registration_signature)=88),
  head_hash TEXT NOT NULL CHECK(length(head_hash)=64 AND head_hash NOT GLOB '*[^0-9a-f]*'),
  head_signature TEXT NOT NULL CHECK(length(head_signature)=88)
) STRICT;
CREATE TABLE campaign_replica_source (
  campaign_id TEXT NOT NULL,
  version_index INTEGER NOT NULL CHECK(version_index>=1),
  registration_id TEXT NOT NULL,
  previous_source_hash TEXT CHECK(previous_source_hash IS NULL OR length(previous_source_hash)=64),
  content_json TEXT NOT NULL CHECK(json_valid(content_json) AND json_type(content_json)='object'),
  source_hash TEXT NOT NULL CHECK(length(source_hash)=64),
  signature TEXT NOT NULL CHECK(length(signature)=88),
  head_signature TEXT NOT NULL CHECK(length(head_signature)=88),
  PRIMARY KEY(campaign_id,version_index),
  FOREIGN KEY(campaign_id,version_index) REFERENCES campaign_checkpoint_version(campaign_id,version_index),
  CHECK((version_index=1)=(previous_source_hash IS NULL))
) STRICT;
CREATE TABLE replica_storage_event (
  sequence INTEGER PRIMARY KEY NOT NULL CHECK(sequence>=1),
  previous_hash TEXT NOT NULL CHECK(length(previous_hash)=64),
  record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
  record_hash TEXT NOT NULL UNIQUE CHECK(length(record_hash)=64),
  signature TEXT NOT NULL CHECK(length(signature)=88)
) STRICT;
CREATE INDEX replica_offer_command ON replica_storage_event(json_extract(record_json,'$.event.offer.body.commandId'));
CREATE INDEX replica_offer_assignment ON replica_storage_event(json_extract(record_json,'$.event.offer.body.assignmentId'));
CREATE INDEX replica_decision_command ON replica_storage_event(json_extract(record_json,'$.event.decision.body.commandId'));
CREATE TABLE replica_retained_version (
  assignment_id TEXT NOT NULL,
  version_index INTEGER NOT NULL CHECK(version_index>=1),
  storage_sequence INTEGER NOT NULL REFERENCES replica_storage_event(sequence),
  version_json TEXT NOT NULL CHECK(json_valid(version_json) AND json_type(version_json)='object'),
  PRIMARY KEY(assignment_id,version_index)
) STRICT;
CREATE TABLE replica_content_part (
  side TEXT NOT NULL CHECK(side IN ('host','peer')),
  owner_id TEXT NOT NULL,
  part_hash TEXT NOT NULL CHECK(length(part_hash)=64 AND part_hash NOT GLOB '*[^0-9a-f]*'),
  first_version INTEGER NOT NULL CHECK(first_version>=1),
  body_json TEXT NOT NULL CHECK(json_valid(body_json) AND json_type(body_json)='object'),
  placement_json TEXT NOT NULL CHECK(json_valid(placement_json) AND json_type(placement_json)='object'),
  PRIMARY KEY(side,owner_id,part_hash)
) STRICT;`,
} as const;
