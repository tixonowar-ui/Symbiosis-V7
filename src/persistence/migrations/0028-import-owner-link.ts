import { IMPORT_SOURCE_SQL } from '../import-source.js';

export const IMPORT_OWNER_IDENTITIES = [
  ['import_source_consent', ['command_id', 'challenge_id']],
  ['gm_import_link_event', ['command_id', 'receipt_id', 'challenge_id', 'offer_id']],
  ['gm_import_link', ['admission_batch_id', 'campaign_character_id']],
] as const;

// 0027 used the immutable candidate itself as the reservation. Old receipts and
// file bytes survive a release. Only an independently checked link can free a UUID.
export const migration0028 = {
  version: 28,
  name: 'import-owner-link',
  sql: `ALTER TABLE gm_import_candidate RENAME TO gm_import_candidate_0027;
CREATE TABLE gm_import_candidate (
 candidate_id TEXT PRIMARY KEY NOT NULL,
 import_id TEXT NOT NULL UNIQUE REFERENCES gm_import_event(opened_import_id),
 command_id TEXT NOT NULL UNIQUE REFERENCES gm_import_event(request_id),
 receipt_id TEXT NOT NULL UNIQUE,
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 source_uuid TEXT NOT NULL,
 document_text TEXT NOT NULL
) STRICT;
INSERT INTO gm_import_candidate SELECT candidate_id,import_id,command_id,receipt_id,campaign_id,source_uuid,document_text FROM gm_import_candidate_0027;
DROP TABLE gm_import_candidate_0027;
CREATE TABLE gm_import_link (
 candidate_id TEXT PRIMARY KEY NOT NULL,
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 reserved_source_uuid TEXT,
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 digest TEXT,
 status TEXT NOT NULL DEFAULT 'WAITING' CHECK(status IN ('WAITING','OFFERED','DECLINE','CLAIM','CLOSED')),
 owner_claim_receipt_id TEXT UNIQUE,
 admission_batch_id TEXT UNIQUE,
 campaign_character_id TEXT UNIQUE,
 UNIQUE(campaign_id,reserved_source_uuid),
 CHECK ((digest IS NULL) = (revision=0)),
 CHECK ((reserved_source_uuid IS NULL) = (status IN ('DECLINE','CLOSED'))),
 CHECK ((owner_claim_receipt_id IS NOT NULL) = (status IN ('CLAIM','DECLINE'))),
 CHECK ((admission_batch_id IS NOT NULL) = (status='CLAIM')),
 CHECK ((campaign_character_id IS NOT NULL) = (status='CLAIM'))
) STRICT;
INSERT INTO gm_import_link(candidate_id,campaign_id,reserved_source_uuid)
 SELECT candidate_id,campaign_id,source_uuid FROM gm_import_candidate;
CREATE TABLE gm_import_link_event (
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 candidate_id TEXT NOT NULL REFERENCES gm_import_link(candidate_id),
 revision INTEGER NOT NULL CHECK(revision>0),
 command_id TEXT NOT NULL UNIQUE,
 receipt_id TEXT NOT NULL UNIQUE,
 challenge_id TEXT UNIQUE,
 offer_id TEXT UNIQUE,
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 PRIMARY KEY(candidate_id,revision)
) STRICT;
${IMPORT_SOURCE_SQL}`,
} as const;
