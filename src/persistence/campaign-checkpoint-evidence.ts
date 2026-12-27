import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { networkApplicationStorage as s } from './network-local-application.js';

/** Live admission and NPC readers deliberately require a live checkpoint.
 * Bind the relational evidence they verified at Finish so that offline reads can
 * detect changed rows, missing links and orphan appends without reviving that scope.
 * Sorting digests avoids depending on SQL rowid or a particular query plan. */
const DIRECT = [
  'campaign_creation_command',
  'campaign_private_owner',
  'gm_request_queue_view',
  'gm_request_queue_event',
  'gm_admission_view',
  'gm_admission_view_event',
  'hosted_device_request',
  'hosted_device_request_decision',
  'hosted_device_request_lane_binding',
  'hosted_technical_session',
  'hosted_network_command',
  'hosted_import_recipient',
  'campaign_admission_batch',
  'campaign_admission_gm_decision',
  'campaign_admission_player_decision',
  'campaign_admission_checkpoint_event',
  'campaign_admission_copy',
  'campaign_admission_group',
  'campaign_admission_controller',
  'campaign_lobby_event',
  'campaign_lobby_head',
  'campaign_peace_scene',
  'campaign_lifecycle_event',
  'campaign_lifecycle_head',
  'campaign_disconnect_retry',
  'npc_attempt_event',
  'npc_attempt_head',
  'npc_identity_reservation',
  'npc_child_identity',
  'npc_art',
  'npc_version',
  'npc_current_head',
  'npc_library_checkpoint',
  'npc_operation',
  'campaign_enemy_template',
  'campaign_enemy_version',
  'campaign_enemy_history',
  'campaign_enemy_art_upload',
  'gm_import_event',
  'gm_import_head',
  'gm_import_candidate',
  'gm_import_link',
  'gm_import_link_event',
  'master_admission_event',
  'master_admission_head',
  'master_admission_identity',
  'master_admission_controller',
];
const TABLES = [
  ...DIRECT.map((name) => name + ' WHERE campaign_id=?'),
  // A peer key is pinned on first OPEN and reused by other campaigns on this installation.
  'hosted_network_peer WHERE (host_owner_device_id,peer_device_id) IN (SELECT host_owner_device_id,peer_device_id FROM hosted_technical_session WHERE campaign_id=?)',
  ...['campaign_admission_event', 'campaign_admission_identity', 'campaign_admission_head'].map(
    (name) =>
      name +
      ' WHERE admission_batch_id IN (SELECT admission_batch_id FROM campaign_admission_batch WHERE campaign_id=?)',
  ),
  'campaign_admission_inventory WHERE campaign_character_id IN (SELECT campaign_character_id FROM campaign_admission_copy WHERE campaign_id=?)',
  'campaign_enemy_current_version WHERE template_id IN (SELECT template_id FROM campaign_enemy_template WHERE campaign_id=?)',
  'campaign_draft WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
  'campaign_draft_update WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
];
export type CampaignEvidence = readonly (readonly [string, readonly string[]])[];

export const campaignEvidenceFamilies = TABLES.map((query) => query.split(' ')[0]!);

/** Reuse the exact campaign-scoped joins. Callers must never serialize private rows. */
export function* campaignEvidenceRows(
  db: Database.Database,
  id: string,
  mode: 'read' | 'capture' = 'read',
) {
  for (const [index, query] of TABLES.entries()) {
    const family = campaignEvidenceFamilies[index]!;
    if (mode === 'capture') {
      // better-sqlite3 cannot INSERT with a live iterator. Materialize only
      // row locators inside the transaction, never a table of large images.
      // These locators are private to the query and never part of a digest.
      if (!db.inTransaction) return s.fail();
      const ids = db
        .prepare<[string], bigint>('SELECT rowid FROM ' + query)
        .safeIntegers(true)
        .pluck()
        .all(id);
      if (ids.length) {
        const get = db.prepare<[bigint], Record<string, unknown>>(
          'SELECT * FROM ' + family + ' WHERE rowid=?',
        );
        for (const rowid of ids) yield { family, row: get.get(rowid) ?? s.fail('SOURCE_CHANGED') };
      }
      continue;
    }
    for (const row of db
      .prepare<[string], Record<string, unknown>>('SELECT * FROM ' + query)
      .iterate(id))
      yield { family, row };
  }
}

export function campaignEvidenceRowHash(row: Record<string, unknown>): string {
  if (!Buffer.isBuffer(row['bytes'])) return s.sha(s.canonical(row));
  const digest = createHash('sha256').update(row['bytes']).digest('hex');
  if (digest !== row['sha256']) return s.fail();
  return s.sha(s.canonical({ ...row, bytes: digest }));
}

/** Keep the original table order and digest algorithm for every existing Finish seal. */
export function campaignEvidence(db: Database.Database, id: string): CampaignEvidence {
  const hashes = new Map(campaignEvidenceFamilies.map((family) => [family, [] as string[]]));
  for (const { family, row } of campaignEvidenceRows(db, id))
    hashes.get(family)!.push(campaignEvidenceRowHash(row));
  return campaignEvidenceFamilies.map((family) => [family, hashes.get(family)!.sort()] as const);
}

// Only approved operations in mixed journals advance the receipt frontier.
// Bind their exact set independently so restoring an older signed head cannot
// hide an intervening operation among ordinary navigation records.
const ACCEPTED = [
  ['gm_request_queue_event', "json_extract(record_json,'$.mutation.kind')='ENEMY_AUTHORING'"],
  ['master_admission_event', "json_extract(record_json,'$.operation.operation.kind') IS NOT 'NAV'"],
  ['gm_import_event', "json_extract(record_json,'$.operation.kind')='COMMIT'"],
  ['hosted_network_command', "json_extract(record_json,'$.input.operation') IS NOT 'OPEN'"],
] as const;
export function acceptedOperations(db: Database.Database, id: string): CampaignEvidence {
  return ACCEPTED.map(([table, filter]) => {
    const hashes: string[] = [];
    for (const row of db
      .prepare<[string], Record<string, unknown>>(
        'SELECT * FROM ' + table + ' WHERE campaign_id=? AND ' + filter,
      )
      .iterate(id))
      hashes.push(s.sha(s.canonical(row)));
    return [table + '.accepted', hashes.sort()] as const;
  });
}

// The owning ledgers retain the inputs of these materialized heads. Each
// version binds the exact head seen at its own boundary, never the next one.
const REPLACEABLE = new Set([
  'hosted_device_request',
  'campaign_admission_gm_decision',
  'campaign_lobby_head',
  'campaign_lifecycle_head',
  'npc_attempt_head',
  'npc_current_head',
  'gm_import_link',
  'campaign_admission_head',
  'campaign_enemy_current_version',
]);

// Navigation, transport and delivery can extend these journals but never
// replace a committed receipt or require another snapshot on their own.
const AUXILIARY = new Set([
  'gm_request_queue_event',
  'gm_admission_view_event',
  'hosted_technical_session',
  'hosted_network_command',
  'hosted_network_peer',
  'campaign_disconnect_retry',
  'gm_import_event',
  'master_admission_event',
]);
const CURSORS = new Set([
  'gm_request_queue_view',
  'gm_admission_view',
  'gm_import_head',
  'master_admission_head',
]);

export function immutableEvidenceFamily(name: string) {
  return !CURSORS.has(name) && !REPLACEABLE.has(name);
}

export function assertEvidencePrefix(
  previous: CampaignEvidence,
  current: CampaignEvidence,
  atHead: boolean,
) {
  if (previous.length !== current.length) return s.fail();
  for (const [index, [name, hashes]] of previous.entries()) {
    const [nextName, next] = current[index] ?? s.fail();
    if (name !== nextName) return s.fail();
    if (atHead ? CURSORS.has(name) : !immutableEvidenceFamily(name)) continue;
    if (atHead && !AUXILIARY.has(name) && hashes.length !== next.length) return s.fail();
    // Digests are sorted. Count equal entries individually.
    let cursor = 0;
    for (const hash of hashes) {
      while (cursor < next.length && next[cursor]! < hash) cursor++;
      if (next[cursor++] !== hash) return s.fail();
    }
  }
}
