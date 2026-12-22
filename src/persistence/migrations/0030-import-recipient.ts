/** A registration identifies a logical input tab. It never counts as an admitted controller. */
export const IMPORT_RECIPIENT_IDENTITIES = [
  ['hosted_import_recipient', ['player_id', 'command_id', 'receipt_id']],
  ['local_import_recipient_event', ['operation_id']],
] as const;

export const migration0030 = {
  version: 30,
  name: 'import-recipient',
  sql: `CREATE TABLE hosted_import_recipient (
 technical_session_id TEXT PRIMARY KEY NOT NULL REFERENCES hosted_technical_session(technical_session_id),
 campaign_id TEXT NOT NULL REFERENCES campaign(campaign_id),
 device_id TEXT NOT NULL,
 tab_id TEXT NOT NULL,
 player_id TEXT NOT NULL UNIQUE,
 command_id TEXT NOT NULL UNIQUE,
 receipt_id TEXT NOT NULL UNIQUE,
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 UNIQUE(campaign_id,device_id,tab_id)
) STRICT;
CREATE TABLE local_import_recipient_event (
 network_scope_id TEXT NOT NULL REFERENCES local_network_tab(network_scope_id),
 revision INTEGER NOT NULL CHECK(revision>0),
 operation_id TEXT UNIQUE,
 record_json TEXT NOT NULL CHECK(json_valid(record_json) AND json_type(record_json)='object'),
 signature TEXT NOT NULL CHECK(length(signature)=88),
 PRIMARY KEY(network_scope_id,revision)
) STRICT;
CREATE TABLE local_import_recipient_head (
 network_scope_id TEXT PRIMARY KEY NOT NULL,
 revision INTEGER NOT NULL,
 signature TEXT NOT NULL CHECK(length(signature)=88),
 FOREIGN KEY(network_scope_id,revision) REFERENCES local_import_recipient_event(network_scope_id,revision)
) STRICT;`,
} as const;
