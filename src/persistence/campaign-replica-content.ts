import type Database from 'better-sqlite3';
import { LOCAL_IMAGE_MAX_BYTES, localImageMediaType } from '@shared/local-image.js';
import {
  admissionReviewStateValue,
  admissionReviewMutationValue,
} from '@shared/campaign-admission-review.js';
import {
  admissionProposalValue,
  admissionGmDecisionRequestValue,
  admissionPlayerDecisionRequestValue,
} from '@shared/campaign-admission-proposal.js';
import {
  importedAdmissionDecisionValue,
  importedPlayerDecisionReceiptValue,
} from '@shared/campaign-admission-import.js';
import { loadCampaignCheckpoint, type CampaignCheckpoint } from './store.js';
import {
  campaignEvidenceFamilies,
  campaignEvidenceRowHash,
  campaignEvidenceRows,
  immutableEvidenceFamily,
  type CampaignEvidence,
} from './campaign-checkpoint-evidence.js';
import {
  campaignCreationHash,
  gmRequestReviewRefreshEventId,
  type GmLobbySourceCause,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import {
  networkApplicationStorage as s,
  validatePeerLaneBindingReceipt,
} from './network-local-application.js';
import {
  replicaFact,
  acceptedFact,
  assertReplicaAssets,
  checkedAttachment,
  type Fields,
} from './campaign-replica-facts.js';
import type { replicaProgress, ReplicaOrigin } from './campaign-replica-version.js';
import { captureReplicaParts } from './campaign-replica-parts.js';
import { npcSourceEventId } from './npc-gm-source.js';
import { npcLibraryBlockValue, npcScopeValue } from './npc-library-records.js';

export interface ReplicaEntry {
  readonly family: string;
  readonly sourceHash: string;
  readonly fields: Fields;
  readonly fact: Fields | null;
  readonly factHash: string;
}
export interface ReplicaContent {
  readonly campaignId: string;
  readonly versionIndex: number;
  readonly entries: readonly ReplicaEntry[];
}

// A closed list of campaign-owned rows. Only these rows can be verified by
// hashing the original representation on both installations.
const DOC = ' record_json record_sha256';
const exact = new Map<string, string>([
  [
    'campaign_creation_command',
    'command_id campaign_id draft_id receipt_id request_json receipt_json journal_sha256',
  ],
  [
    'hosted_device_request_decision',
    'command_id receipt_id host_owner_device_id campaign_id request_id peer_device_id request_revision' +
      DOC,
  ],
  [
    'campaign_admission_batch',
    'admission_batch_id campaign_id request_id owner_device_id context_id open_command_id open_receipt_id' +
      DOC,
  ],
  [
    'campaign_admission_player_decision',
    'admission_batch_id campaign_id command_id receipt_id decision' + DOC,
  ],
  [
    'campaign_admission_checkpoint_event',
    'campaign_id state_revision admission_batch_id command_id kind' + DOC,
  ],
  [
    'campaign_admission_copy',
    'campaign_character_id campaign_id admission_batch_id review_copy_id source_uuid' + DOC,
  ],
  [
    'campaign_admission_group',
    'group_id campaign_id admission_batch_id origin group_draft_id' + DOC,
  ],
  [
    'campaign_admission_controller',
    'campaign_character_id campaign_id admission_batch_id owner_device_id local_controller_seat_id input_lane_id' +
      DOC,
  ],
  [
    'campaign_admission_head',
    'admission_batch_id head_command_id event_index terminal_command_id terminal_record_sha256' +
      DOC,
  ],
  ['campaign_admission_identity', 'identity_id admission_batch_id kind' + DOC],
  [
    'campaign_admission_inventory',
    'instance_id campaign_character_id review_item_id profile_id' + DOC,
  ],
  ['campaign_lobby_head', 'campaign_id event_index command_id record_sha256'],
  ['campaign_peace_scene', 'campaign_id scene_id checkpoint_id start_command_id' + DOC],
  ['campaign_lifecycle_head', 'campaign_id event_index command_id record_sha256'],
  ['campaign_disconnect_retry', 'command_id campaign_id device_id disconnect_command_id' + DOC],
  ['npc_attempt_event', 'campaign_id draft_id revision operation_id' + DOC],
  ['npc_attempt_head', 'campaign_id draft_id revision record_sha256'],
  ['npc_identity_reservation', 'candidate_npc_uuid campaign_id draft_id create_operation_id'],
  [
    'npc_child_identity',
    'child_id campaign_id owner_npc_uuid origin_draft_id origin_operation_id ordinal kind item_instance_id weapon_variant_id',
  ],
  ['npc_art', 'campaign_id asset_sha256' + DOC],
  ['npc_version', 'campaign_id npc_uuid version library_revision operation_id' + DOC],
  ['npc_current_head', 'campaign_id npc_uuid version record_sha256'],
  ['npc_library_checkpoint', 'campaign_id library_revision checkpoint_id' + DOC],
  ['npc_operation', 'operation_id campaign_id receipt_id kind' + DOC],
  ['campaign_enemy_template', 'template_id campaign_id kind' + DOC],
  ['campaign_enemy_version', 'version_id template_id campaign_id version' + DOC],
  ['campaign_enemy_history', 'history_id template_id version_id campaign_id' + DOC],
  ['campaign_enemy_current_version', 'template_id version_id'],
  ['campaign_enemy_art_upload', 'command_id campaign_id media_type sha256 bytes'],
  ['gm_import_head', 'campaign_id gm_context_id revision record_sha256'],
  [
    'gm_import_link',
    'candidate_id campaign_id reserved_source_uuid revision digest status owner_claim_receipt_id admission_batch_id campaign_character_id',
  ],
  ['master_admission_head', 'campaign_id sequence record_sha256'],
  ['master_admission_identity', 'identity_id campaign_id sequence'],
  [
    'master_admission_controller',
    'campaign_character_id campaign_id sequence owner_device_id local_controller_seat_id input_lane_id',
  ],
]);

// The version seal, not a purported hash of a redacted SQL row, authenticates
// the link from each of these local facts to its sourceHash.
const local = new Map<string, string>([
  ['campaign_private_owner', 'campaign_id context_id profile_id'],
  ['campaign_draft', 'draft_id context_id status record_sha256'],
  ['campaign_draft_update', 'update_id draft_id journal_sha256'],
  ['gm_request_queue_view', 'context_id campaign_id owner_device_id head_event_id record_sha256'],
  [
    'gm_request_queue_event',
    'event_id context_id campaign_id owner_device_id event_index kind record_sha256',
  ],
  ['gm_admission_view', 'context_id campaign_id owner_device_id head_event_id record_sha256'],
  [
    'gm_admission_view_event',
    'event_id context_id campaign_id owner_device_id event_index kind open_command_id open_receipt_id record_sha256',
  ],
  [
    'hosted_device_request',
    'request_id host_owner_device_id campaign_id peer_device_id technical_session_id submit_command_id closed record_sha256',
  ],
  [
    'hosted_device_request_lane_binding',
    'request_id host_owner_device_id campaign_id peer_device_id command_id receipt_id kind record_sha256',
  ],
  ['hosted_network_peer', 'host_owner_device_id peer_device_id key_fingerprint record_sha256'],
  [
    'hosted_technical_session',
    'technical_session_id host_owner_device_id campaign_id peer_device_id attempt_id opening_command_id record_sha256',
  ],
  [
    'hosted_network_command',
    'command_id receipt_id host_owner_device_id campaign_id peer_device_id operation record_sha256',
  ],
  [
    'hosted_import_recipient',
    'technical_session_id campaign_id device_id tab_id player_id command_id receipt_id',
  ],
  [
    'campaign_admission_event',
    'command_id receipt_id admission_batch_id event_index kind record_sha256',
  ],
  [
    'campaign_admission_gm_decision',
    'admission_batch_id campaign_id command_id receipt_id decision player_command_id player_record_sha256 record_sha256',
  ],
  ['campaign_lobby_event', 'campaign_id event_index command_id receipt_id kind record_sha256'],
  [
    'campaign_lifecycle_event',
    'campaign_id event_index state_revision command_id receipt_id checkpoint_id kind record_sha256',
  ],
  [
    'gm_import_event',
    'campaign_id gm_context_id revision request_id opened_import_id record_sha256',
  ],
  ['gm_import_candidate', 'candidate_id import_id command_id receipt_id campaign_id source_uuid'],
  [
    'gm_import_link_event',
    'campaign_id candidate_id revision command_id receipt_id challenge_id offer_id',
  ],
  [
    'master_admission_event',
    'campaign_id sequence admission_batch_id candidate_id command_id receipt_id checkpoint_revision record_sha256',
  ],
  [
    'campaign_finish',
    'campaign_id archive_id command_id receipt_id checkpoint_id completed_at final_checkpoint_hash',
  ],
]);

const mixed = [
  'gm_request_queue_event',
  'master_admission_event',
  'gm_import_event',
  'hosted_network_command',
];
const families = [...campaignEvidenceFamilies, 'campaign_finish'];
const digest = (value: unknown) => s.sha(s.canonical(value));
const columns = (family: string) => (exact.get(family) ?? local.get(family) ?? s.fail()).split(' ');

function entry(
  campaignId: string,
  versionIndex: number,
  family: string,
  row: Fields,
): ReplicaEntry {
  const sourceHash = campaignEvidenceRowHash(row);
  const fields: Fields = {};
  for (const key of columns(family)) {
    const value = row[key];
    fields[key] = key === 'bytes' && Buffer.isBuffer(value) ? value.toString('base64') : value;
  }
  let fact: Fields | null = null;
  if (local.has(family)) {
    const record =
      family === 'gm_import_candidate'
        ? { fileSha256: s.sha(s.text(row['document_text'])) }
        : family === 'campaign_draft_update'
          ? s.parseCanonicalObject(s.text(row['event_json']))
          : row['record_sha256'] === undefined
            ? s.parseCanonicalObject(s.text(row['record_json']))
            : s.object(s.checked(row));
    fact = replicaFact(family, fields, record);
    if (family === 'gm_import_link_event')
      fields['record_sha256'] = s.sha(s.text(row['record_json']));
  }
  const body = { family, sourceHash, fields, fact };
  return { ...body, factHash: digest({ campaignId, versionIndex, ...body }) };
}

/** Capture at append, before mutable heads or navigation can advance. No SQL
 * from the receiving installation participates in the portable verification. */
function collectReplicaEntries<T extends Pick<ReplicaEntry, 'family' | 'sourceHash'>>(
  db: Database.Database,
  campaignId: string,
  versionIndex: number,
  encode: (item: ReplicaEntry) => T,
) {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  const entries: T[] = [];
  for (const { family, row } of campaignEvidenceRows(db, campaignId, 'capture'))
    entries.push(encode(entry(campaignId, versionIndex, family, row)));
  const finish = s.at(db, 'campaign_finish', 'campaign_id', campaignId);
  if (finish) entries.push(encode(entry(campaignId, versionIndex, 'campaign_finish', finish)));
  entries.sort(
    (a, b) =>
      families.indexOf(a.family) - families.indexOf(b.family) ||
      (a.sourceHash < b.sourceHash ? -1 : a.sourceHash > b.sourceHash ? 1 : 0),
  );
  return { campaignId, versionIndex, entries };
}

export function buildReplicaContent(
  db: Database.Database,
  campaignId: string,
  versionIndex: number,
  frontier: CampaignEvidence,
): ReplicaContent {
  const content = collectReplicaEntries(db, campaignId, versionIndex, (item) => item);
  assertReplicaContent(
    content,
    campaignId,
    versionIndex,
    frontier,
    loadCampaignCheckpoint(db, campaignId),
  );
  return content;
}

export function saveReplicaContent(
  db: Database.Database,
  campaignId: string,
  versionIndex: number,
  frontier: CampaignEvidence,
) {
  const archive = captureReplicaParts(db, campaignId, versionIndex);
  const content = collectReplicaEntries(db, campaignId, versionIndex, archive.capture);
  checkReplicaEntries(
    content,
    campaignId,
    versionIndex,
    frontier,
    loadCampaignCheckpoint(db, campaignId),
    archive.resolve,
  );
  const introduced = archive.added();
  return {
    json: s.canonical({ ...content, introduced }),
    added: introduced.length,
    persist: archive.persist,
  };
}

function readEntry(
  value: unknown,
  campaignId: string,
  versionIndex: number,
  family: string,
  hash: string,
) {
  const r = s.object(value, ['family', 'sourceHash', 'fields', 'fact', 'factHash']);
  const { factHash, ...body } = r;
  if (
    body['family'] !== family ||
    body['sourceHash'] !== hash ||
    digest({ campaignId, versionIndex, ...body }) !== factHash
  )
    return s.fail();
  return readReplicaPart(body, campaignId);
}

// A lost manifest removes proof of membership. It does not conceal an
// invalid row format or an explicit link to a different campaign.
export function readReplicaPart(value: unknown, campaignId: string) {
  const r = s.object(value, ['family', 'sourceHash', 'fields', 'fact']);
  const family = s.text(r['family']);
  const hash = s.hash(r['sourceHash']);
  const names = columns(family);
  if (family === 'gm_import_link_event') names.push('record_sha256');
  const fields = s.object(r['fields'], names);
  for (const [key, v] of Object.entries(fields)) {
    if (v !== null) {
      if (typeof v === 'number') s.integer(v);
      else if (key.endsWith('sha256')) s.hash(v);
      else s.text(v);
    }
  }
  if (Object.hasOwn(fields, 'campaign_id') && fields['campaign_id'] !== campaignId) return s.fail();
  if (local.has(family)) {
    const fact = s.object(r['fact']);
    if (!s.same(replicaFact(family, fields, fact), fact)) return s.fail();
    checkPartCampaign(campaignId, family, fields, fact);
    return { fields, fact };
  }
  const raw =
    family === 'campaign_enemy_art_upload'
      ? { ...fields, bytes: Buffer.from(s.text(fields['bytes']), 'base64') }
      : fields;
  if (r['fact'] !== null || campaignEvidenceRowHash(raw) !== hash) return s.fail();
  const fact = Object.hasOwn(fields, 'record_json') ? s.object(s.checked(fields)) : {};
  checkPartCampaign(campaignId, family, fields, fact);
  return checkedAttachment(family, fields, fact, raw['bytes']);
}

// Check the owning envelopes before attachment projection discards the roots.
// Imported source documents and user-authored values have independent provenance.
function checkPartCampaign(id: string, family: string, fields: Fields, fact: Fields) {
  function own(value: unknown) {
    if (s.object(value)['campaignId'] !== id) return s.fail();
  }
  if (Object.hasOwn(fact, 'campaignId')) own(fact);
  switch (family) {
    case 'campaign_draft':
      if (fields['status'] !== 'COMMITTED' || fact['committedCampaignId'] !== id) return s.fail();
      break;
    case 'campaign_creation_command':
      own(s.parseCanonicalObject(s.text(fields['receipt_json']))['result']);
      break;
    case 'hosted_device_request_decision':
    case 'campaign_admission_batch':
      own(fact['scope']);
      own(s.object(fact['request'])['payload']);
      if (family === 'campaign_admission_batch') own(fact['receipt']);
      else own(s.object(fact['receipt'])['result']);
      break;
    case 'hosted_device_request_lane_binding':
      if (fields['kind'] === 'BIND_LANE') own(s.object(fact['receipt'])['binding']);
      break;
    case 'campaign_admission_gm_decision':
    case 'campaign_admission_player_decision':
    case 'campaign_lobby_event':
    case 'campaign_lifecycle_event':
    case 'campaign_finish': {
      const request = s.object(fact['request']);
      const receipt = matching({ fields, fact }, fact['receipt']);
      own(request);
      own(receipt);
      if (request['commandId'] !== receipt['commandId']) return s.fail();
      if (family === 'campaign_lobby_event' && fields['kind'] === 'START') own(receipt['scene']);
      if (family === 'campaign_admission_gm_decision') {
        if (fact['proposalOrNull'] !== null) own(fact['proposalOrNull']);
        if (!Array.isArray(fact['copies'])) return s.fail();
        fact['copies'].forEach(own);
      }
      if (family === 'campaign_admission_player_decision') {
        own(fact['scope']);
        if (request['controllerPreparationOrNull'] !== null)
          own(request['controllerPreparationOrNull']);
        if (!Array.isArray(fact['createdGroups'])) return s.fail();
        fact['createdGroups'].forEach(own);
      }
      break;
    }
    case 'gm_import_link_event': {
      const action = s.object(fact['action']);
      if (action['kind'] === 'CHALLENGE') own(action['challenge']);
      break;
    }
    case 'master_admission_event': {
      const op = s.object(fact['operation']);
      if (op['kind'] === 'PLAYER') own(op['decision']);
      break;
    }
    case 'npc_attempt_event':
      own(s.object(fact['attempt'])['scope']);
      break;
    case 'npc_version':
    case 'npc_operation':
      own(fact['scope']);
      if (family === 'npc_operation') {
        own(fact['beforeCheckpoint']);
        own(fact['afterCheckpoint']);
      }
      break;
    case 'campaign_enemy_version':
      own(fact['identity']);
      own(fact['attempt']);
      break;
    case 'campaign_enemy_history':
      own(s.object(fact['after'])['identity']);
      if (fact['before'] !== null) own(fact['before']);
      break;
    case 'gm_request_queue_event': {
      const mutation = s.object(fact['mutation']);
      if (mutation['kind'] === 'ENEMY_AUTHORING') {
        const cause = s.object(mutation['cause']);
        own(s.object(cause['request'])['payload']);
        if (cause['committedVersionOrNull'] !== null) own(cause['committedVersionOrNull']);
      }
      break;
    }
  }
}

export interface CheckedFact {
  readonly fields: Fields;
  readonly fact: Fields;
}
export type Facts = (name: string) => CheckedFact[];

// Primary and alternate keys within one campaign (migrations 7–31). A space
// joins columns of one key. NULLs in optional UNIQUE columns reserve no slot.
const commandKeys = ['command_id', 'receipt_id'];
const controllerKeys = [
  'campaign_character_id',
  'owner_device_id local_controller_seat_id',
  'owner_device_id input_lane_id',
];
const immutableKeys = new Map<string, string[]>([
  ['campaign_creation_command', ['campaign_id']],
  ['campaign_private_owner', ['campaign_id']],
  ['campaign_draft', ['draft_id']],
  ['campaign_draft_update', ['update_id']],
  ['gm_request_queue_event', ['event_id', 'event_index']],
  ['gm_admission_view_event', ['event_id', 'event_index', 'open_command_id', 'open_receipt_id']],
  ['hosted_network_peer', ['peer_device_id', 'key_fingerprint']],
  [
    'hosted_technical_session',
    ['technical_session_id', 'opening_command_id', 'peer_device_id attempt_id'],
  ],
  ['hosted_network_command', commandKeys],
  [
    'hosted_import_recipient',
    [...commandKeys, 'technical_session_id', 'player_id', 'device_id tab_id'],
  ],
  ['hosted_device_request_decision', [...commandKeys, 'request_id request_revision']],
  ['hosted_device_request_lane_binding', [...commandKeys, 'request_id']],
  [
    'campaign_admission_batch',
    ['admission_batch_id', 'request_id', 'open_command_id', 'open_receipt_id'],
  ],
  ['campaign_admission_event', [...commandKeys, 'admission_batch_id event_index']],
  ['campaign_admission_identity', ['identity_id']],
  ['campaign_admission_player_decision', [...commandKeys, 'admission_batch_id']],
  ['campaign_admission_checkpoint_event', ['command_id', 'state_revision']],
  ['campaign_admission_copy', ['campaign_character_id', 'review_copy_id', 'source_uuid']],
  ['campaign_admission_group', ['group_id', 'group_draft_id']],
  ['campaign_admission_inventory', ['instance_id', 'review_item_id', 'profile_id']],
  ['campaign_admission_controller', controllerKeys],
  ['campaign_lobby_event', [...commandKeys, 'event_index']],
  ['campaign_peace_scene', ['campaign_id']],
  ['campaign_lifecycle_event', [...commandKeys, 'event_index', 'checkpoint_id']],
  ['campaign_disconnect_retry', ['command_id', 'disconnect_command_id']],
  ['npc_attempt_event', ['operation_id', 'draft_id revision']],
  ['npc_identity_reservation', ['candidate_npc_uuid', 'create_operation_id', 'draft_id']],
  ['npc_child_identity', ['child_id', 'origin_operation_id ordinal']],
  ['npc_art', ['asset_sha256']],
  ['npc_version', ['npc_uuid version', 'library_revision', 'operation_id']],
  ['npc_library_checkpoint', ['library_revision', 'checkpoint_id']],
  ['npc_operation', ['operation_id', 'receipt_id']],
  ['campaign_enemy_template', ['template_id']],
  ['campaign_enemy_version', ['version_id', 'template_id version']],
  ['campaign_enemy_history', ['history_id', 'version_id']],
  ['campaign_enemy_art_upload', ['command_id']],
  ['gm_import_event', ['revision', 'request_id', 'opened_import_id']],
  ['gm_import_candidate', [...commandKeys, 'candidate_id', 'import_id']],
  ['gm_import_link_event', [...commandKeys, 'candidate_id revision', 'challenge_id', 'offer_id']],
  ['master_admission_event', [...commandKeys, 'sequence']],
  ['master_admission_identity', ['identity_id']],
  ['master_admission_controller', controllerKeys],
  ['campaign_finish', ['campaign_id']],
]);

const admissionCauses = new Map([
  ['campaign_admission_event', 'REVIEW_EDIT'],
  ['campaign_admission_gm_decision', 'GM_DECISION'],
  ['campaign_admission_player_decision', 'PLAYER_DECISION'],
  ['master_admission_event', 'MASTER_IMPORT'],
]);

function admissionCause(kind: string, fields: Fields) {
  return {
    kind,
    commandId: s.text(fields['command_id']),
    admissionBatchId: fields['admission_batch_id'],
    recordSha256: fields['record_sha256'],
  };
}

// Only CREATED histories can be replicated. The creation transaction seals
// the draft, its updates and the private owner before any post-birth command.
const birthFamilies = new Set([
  'campaign_creation_command',
  'campaign_private_owner',
  'campaign_draft',
  'campaign_draft_update',
]);

const materializedKeys = new Map([
  ['campaign_lobby_head', 'campaign_id'],
  ['campaign_lifecycle_head', 'campaign_id'],
  ['gm_request_queue_view', 'context_id'],
  ['gm_admission_view', 'context_id'],
  ['hosted_device_request', 'request_id'],
  ['campaign_admission_head', 'admission_batch_id'],
  ['campaign_admission_gm_decision', 'admission_batch_id'],
  ['gm_import_head', 'campaign_id'],
  ['gm_import_link', 'candidate_id'],
  ['master_admission_head', 'campaign_id'],
  ['npc_attempt_head', 'draft_id'],
  ['npc_current_head', 'npc_uuid'],
  ['campaign_enemy_current_version', 'template_id'],
]);

// These writers commit one version per position. Navigation in mixed
// journals can instead share a version with the operation that follows it.
const separateVersions = new Set([
  'campaign_admission_event',
  'campaign_admission_gm_decision',
  'campaign_checkpoint',
  'hosted_device_request',
  'requestReview',
  'campaign_lobby_event',
  'campaign_lifecycle_event',
  'gm_import_link_event',
  'npc_attempt_event',
  'npc_version',
  'npc_library_checkpoint',
  'campaign_enemy_version',
]);

type PhaseSource = 'LOBBY_SOURCE' | 'LIFECYCLE_SOURCE';
interface PhaseLink {
  scope?: GmRequestReviewScope;
  source?:
    | { kind: PhaseSource; cause: GmLobbySourceCause }
    | { kind: 'REQUEST_REFRESH'; id: string; receipt: string }
    | { kind: 'SOURCE_ADVANCE'; cause: Fields };
}

function refreshIdentity(event: CheckedFact, scope: GmRequestReviewScope) {
  const mutation = s.object(event.fact['mutation']);
  const id = s.text(mutation['causeCommandId']);
  const receipt = s.text(mutation['causeReceiptId']);
  if (
    mutation['kind'] !== 'REQUEST_REFRESH' ||
    event.fields['event_id'] !== gmRequestReviewRefreshEventId(scope, id, receipt)
  )
    return s.fail();
  return { id, receipt };
}

// A checkpoint absorbs pending navigation, OPEN and materialized cursors.
// Only tables written by one *committing* operation identify the writer.
// Several rows may describe that operation (notably a CLAIM and its link).
function versionWriter(family: string, fields: Fields, fact: Fields) {
  switch (family) {
    case 'campaign_lobby_event':
    case 'campaign_lobby_head':
    case 'campaign_peace_scene':
      return 'LOBBY_SOURCE';
    case 'campaign_lifecycle_event':
    case 'campaign_lifecycle_head':
      return 'LIFECYCLE_SOURCE';
    case 'campaign_finish':
      return 'FINISH';
    case 'hosted_device_request':
    case 'hosted_device_request_lane_binding':
    case 'hosted_device_request_decision':
      return 'REQUEST_REFRESH';
    case 'hosted_network_command':
      return acceptedFact(family, fields, fact) ? 'REQUEST_REFRESH' : null;
    case 'hosted_import_recipient':
      return 'REGISTRATION';
    case 'campaign_admission_batch':
      return 'REVIEW_OPEN';
    case 'campaign_admission_head':
      if (fields['terminal_command_id'] !== null) return 'GM_DECISION';
      return fields['event_index'] === 0 ? 'REVIEW_OPEN' : 'REVIEW_EDIT';
    case 'campaign_admission_event':
      return 'REVIEW_EDIT';
    case 'campaign_admission_checkpoint_event':
      return fields['kind'] === 'GM_ACCEPT' ? 'GM_DECISION' : 'PLAYER_DECISION';
    case 'campaign_admission_gm_decision':
      return fields['player_command_id'] === null ? 'GM_DECISION' : 'PLAYER_DECISION';
    case 'campaign_admission_copy':
    case 'campaign_admission_inventory':
      return 'GM_DECISION';
    case 'campaign_admission_player_decision':
    case 'campaign_admission_group':
    case 'campaign_admission_controller':
      return 'PLAYER_DECISION';
    case 'gm_request_queue_event': {
      const kind = fields['kind'];
      if (
        kind === 'LOBBY_SOURCE' ||
        kind === 'LIFECYCLE_SOURCE' ||
        kind === 'NPC_SOURCE' ||
        kind === 'ENEMY_AUTHORING' ||
        kind === 'REQUEST_REFRESH'
      )
        return kind;
      if (kind === 'SOURCE_ADVANCE') {
        const source = s.object(s.object(fact['mutation'])['cause'])['kind'];
        // MASTER_IMPORT also advances this cursor for navigation.
        if (source === 'REVIEW_EDIT' || source === 'GM_DECISION' || source === 'PLAYER_DECISION')
          return source;
      }
      return null;
    }
    case 'gm_import_event':
      return acceptedFact(family, fields, fact) ? 'IMPORT_COMMIT' : null;
    case 'gm_import_candidate':
      return 'IMPORT_COMMIT';
    case 'gm_import_link':
      if (fields['revision'] === 0) return 'IMPORT_COMMIT';
      return fields['status'] === 'CLAIM' ? 'MASTER_IMPORT' : 'IMPORT_LINK';
    case 'gm_import_link_event': {
      const action = s.object(fact['action']);
      return action['kind'] === 'DECIDE' && s.object(action['receipt'])['decision'] === 'CLAIM'
        ? 'MASTER_IMPORT'
        : 'IMPORT_LINK';
    }
    case 'master_admission_identity':
    case 'master_admission_controller':
      return 'MASTER_IMPORT';
    case 'master_admission_event':
      return acceptedFact(family, fields, fact) ? 'MASTER_IMPORT' : null;
    default:
      if (family.startsWith('npc_')) return 'NPC_SOURCE';
      if (family.startsWith('campaign_enemy_')) return 'ENEMY_AUTHORING';
      return null;
  }
}

// Each surviving link constrains a specific slot even if the linked row
// arrives later or never arrives. Never compare two versions of a cursor.
export function partialReplicaEvidence(
  campaignId: string,
  surviving?: {
    headers: readonly ReturnType<typeof replicaProgress>[];
    through: number;
    host: ReplicaOrigin['host'];
    authorityRevisions: readonly number[];
  },
): (body: Fields, first: number) => void {
  const known = new Map<string, string>();
  const chains = new Map<string, { index: number; offset: number; last: boolean }[]>();
  const phaseLinks = new Map<number, PhaseLink>();
  const reviewLimits = new Map<string, { index: number; offset: number }>();
  const sessionUses = new Map<string, number>();
  const openedSessions = new Map<string, number>();
  function bind(value: string, ...position: unknown[]) {
    const key = s.canonical(position);
    const previous = known.get(key);
    if (previous !== undefined && previous !== value) return s.fail('SOURCE_CHANGED');
    known.set(key, value);
  }
  function order(stream: string, scope: unknown, index: number, first: number, last = false) {
    const key = s.canonical([stream, scope]);
    const chain = chains.get(key) ?? [];
    // Keep room for missing positions even if neither neighbour survived.
    // Subtracting the index makes the required spacing a monotonicity check.
    const offset = separateVersions.has(stream) ? first - index : first;
    let low = 0;
    let high = chain.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (chain[mid]!.index < index) low = mid + 1;
      else high = mid;
    }
    const before = chain[low - 1];
    const same = chain[low]?.index === index;
    const after = chain[same ? low + 1 : low];
    // In a mixed journal NAV can precede a writer in the same version,
    // but no later entry can follow the final head in that version.
    if (
      (before && (before.offset > offset || (before.last && before.offset === offset))) ||
      (after && (after.offset < offset || (last && after.offset === offset)))
    )
      return s.fail('SOURCE_CHANGED');
    if (same) {
      if (chain[low]!.offset !== offset) return s.fail('SOURCE_CHANGED');
      if (last) chain[low]!.last = true;
      return;
    }
    chain.splice(low, 0, { index, offset, last });
    chains.set(key, chain);
  }
  // A checkpoint version can advance either counter by zero or one.
  // Both the counter and the number of skipped increments are monotone.
  function observe(axis: 'state' | 'lobby', version: number, revision: number) {
    if (revision < 0 || revision >= version) return s.fail('SOURCE_CHANGED');
    order('progress', axis, version, revision);
    order('skipped', axis, version, version - revision);
  }
  let through = surviving?.through ?? 0;
  let terminal: number | undefined;
  function observeVersion(version: number, archived: boolean) {
    through = Math.max(through, version);
    if (archived) {
      if (terminal !== undefined && terminal !== version) return s.fail('SOURCE_CHANGED');
      terminal = version;
    }
    if (terminal !== undefined && terminal < through) return s.fail('SOURCE_CHANGED');
  }
  if (surviving) {
    bind(surviving.host.ownerDeviceId, 'gmOwner');
    for (const rev of surviving.authorityRevisions) bind(String(rev), 'authorityRevision');
    for (const header of surviving.headers) {
      const { versionIndex, authority, state, lobby } = header;
      observeVersion(versionIndex, header.archived);
      bind(String(header.archived), 'archived', versionIndex);
      if (header.archived) bind('FINISH', 'writer', versionIndex);
      observe('state', versionIndex, state);
      observe('lobby', versionIndex, lobby);
      // The event links cover the entire checkpoint. START and Finish also
      // name the narrower snapshot digest carried in the same signed record.
      bind(header.rootHash, 'checkpoint', state);
      bind(header.checkpointHash, 'snapshot', state);
      bind(digest(header.checkpointId), 'checkpointId', state);
      bind(s.text(authority['masterProfileId']), 'gmProfile');
      bind(String(s.integer(authority['masterAuthorityRevision'])), 'authorityRevision');
      const ownerDeviceId = s.text(authority['ownerDeviceId']);
      const gmLocalContextId = s.text(authority['gmLocalContextId']);
      bind(ownerDeviceId, 'gmOwner');
      bind(gmLocalContextId, 'gmContext');
      if (authority['installationFingerprint'] !== surviving.host.keyFingerprintSha256)
        return s.fail();
      phaseLinks.set(versionIndex, { scope: { campaignId, ownerDeviceId, gmLocalContextId } });
    }
  }
  return (body, first) => {
    const { fields, fact } = readReplicaPart(body, campaignId);
    const family = s.text(body['family']);
    const source = s.hash(body['sourceHash']);
    const command = fields['command_id'];
    const batch = fields['admission_batch_id'];
    const record = fields['record_sha256'];
    const kind = fields['kind'];
    const candidate = fields['candidate_id'];
    const draft = fields['draft_id'];
    const npc = fields['npc_uuid'];
    const template = fields['template_id'];
    if (!s.integer(first) || birthFamilies.has(family) !== (first === 1)) return s.fail();
    observeVersion(first, family === 'campaign_finish');
    const writer = versionWriter(family, fields, fact);
    if (writer !== null) {
      bind(writer, 'writer', first);
      bind(String(writer === 'FINISH'), 'archived', first);
      if (batch !== undefined && batch !== null) bind(s.text(batch), 'writerBatch', first);
      if (candidate !== undefined && candidate !== null)
        bind(s.text(candidate), 'writerCandidate', first);
    }
    if (immutableEvidenceFamily(family)) {
      for (const key of immutableKeys.get(family) ?? s.fail()) {
        const values = key.split(' ').map((name) => fields[name]);
        if (!values.includes(null)) bind(source, family, key, ...values);
      }
    } else {
      // Two different values for a single materialized row cannot both
      // have been introduced in the same version, even without its manifest.
      const owner = s.text(fields[materializedKeys.get(family) ?? s.fail()]);
      bind(source, 'materialized', family, owner, first);
    }
    const causeKind = admissionCauses.get(family);
    if (causeKind) {
      const cause = admissionCause(causeKind, fields);
      bind(digest(cause), 'admission', command);
      if (family !== 'campaign_admission_gm_decision' || fields['player_command_id'] === null) {
        introduced('admission', command);
        if (writer !== null) phaseLink({ source: { kind: 'SOURCE_ADVANCE', cause } });
      }
    }
    if (family === 'campaign_draft_update' && fact['changed'] === true)
      bind(source, 'draftRevision', s.integer(fact['appliedDraftRevision']));
    if (Object.hasOwn(fields, 'context_id')) bind(s.text(fields['context_id']), 'gmContext');
    if (family === 'campaign_private_owner') {
      bind(s.text(fact['ownerDeviceId']), 'gmOwner');
      bind(s.text(fields['profile_id']), 'gmProfile');
    }
    if (Object.hasOwn(fields, 'host_owner_device_id'))
      bind(s.text(fields['host_owner_device_id']), 'gmOwner');

    function introduced(...position: unknown[]) {
      bind(String(first), 'introduced', ...position);
    }
    // A materialized head and its event first appear together. A predecessor
    // or a library reference proves a digest, not a date of introduction.
    function position(stream: string, scope: unknown, index: number, hash: unknown, start = 1) {
      if (index < start) return s.fail();
      bind(s.hash(hash), 'chain', stream, scope, index);
      const last =
        mixed.includes(stream) &&
        (family !== stream ||
          acceptedFact(family, fields, fact) ||
          kind === 'LOBBY_SOURCE' ||
          kind === 'LIFECYCLE_SOURCE' ||
          kind === 'NPC_SOURCE' ||
          kind === 'REQUEST_REFRESH');
      order(stream, scope, index, first, last);
      if (stream === 'npc_attempt_event' || stream === 'npc_version')
        bind(String(index), 'npcHead', stream, scope, first);
    }
    function link(column: string, previous: string, start: number, scope: unknown = null) {
      const index = s.integer(fields[column]);
      if ((index === start) !== (fact[previous] === null)) return s.fail();
      position(family, scope, index, record, start);
      if (index > start) bind(s.hash(fact[previous]), 'chain', family, scope, index - 1);
    }
    // Both views carry the scope needed to reproduce the queue ID. A lost
    // queue event leaves this direct link from a phase to its final cursor.
    function phaseLink(proof: PhaseLink) {
      const link = { ...phaseLinks.get(first), ...proof };
      phaseLinks.set(first, link);
      if (!link.scope || !link.source) return;
      const { scope, source } = link;
      if (source.kind === 'REQUEST_REFRESH') {
        bindHeads(gmRequestReviewRefreshEventId(scope, source.id, source.receipt));
        return;
      }
      const prefix =
        source.kind === 'SOURCE_ADVANCE'
          ? 'gm-admission-source:'
          : source.kind === 'LOBBY_SOURCE'
            ? 'gm-lobby-source:'
            : 'gm-lifecycle-source:';
      bindHeads(prefix + campaignCreationHash({ scope, cause: source.cause }));
    }
    function bindHeads(id: string) {
      bind(id, 'queueHead', first);
      bind('gm-admission-view-source:' + id, 'admissionHead', first);
    }
    function cursor(stream: string, id: unknown) {
      const ownerDeviceId = s.text(fields['owner_device_id']);
      bind(ownerDeviceId, 'gmOwner');
      const gmLocalContextId = s.text(fields['context_id']);
      phaseLink({ scope: { campaignId, ownerDeviceId, gmLocalContextId } });
      introduced(stream, 'eventId', s.text(id));
    }
    function mirror(stream: PhaseSource | 'NPC_SOURCE', id: unknown, hash: unknown) {
      bind(s.hash(hash), stream, s.text(id));
      bind(s.text(id), 'operation', stream, first);
      introduced(stream, id);
      if (stream === 'LIFECYCLE_SOURCE') order('disconnectRetry', id, 0, first, true);
      if (stream !== 'NPC_SOURCE') {
        bind(stream, 'phase', first);
        const cause = { commandId: s.text(id), recordSha256: s.hash(hash) };
        phaseLink({ source: { kind: stream, cause } });
      }
    }
    function phase(stream: PhaseSource, event: string) {
      const index = s.integer(fields['event_index']);
      if (!index || index >= first) return s.fail();
      if (family !== event) position(event, null, index, record);
      bind(s.text(command), 'command', event, index);
      bind(String(index), 'index', event, command);
      mirror(stream, command, record);
    }
    function checkReviewEnd() {
      const last = chains.get(s.canonical(['campaign_admission_event', batch]))?.at(-1);
      const limit = reviewLimits.get(s.text(batch));
      if (last && limit && (last.index > limit.index || last.offset >= limit.offset))
        return s.fail('SOURCE_CHANGED');
    }
    function reviewAt(index: number, id: unknown, hash: unknown, terminal = false) {
      if (index >= first - 1) return s.fail();
      bind(s.text(id), 'reviewCommand', batch, index);
      bind(s.hash(hash), 'review', batch, index);
      // The terminal flag changes without another review edit.
      if (!terminal) {
        order('campaign_admission_event', batch, index, first);
        checkReviewEnd();
      }
    }
    function terminalAt(index: number, id: unknown, hash: unknown) {
      bind(digest([index, s.text(id), s.hash(hash)]), 'gmDecision', batch);
      // The update to the GM row belongs to the player's later decision.
      const player =
        family === 'campaign_admission_gm_decision' && fields['player_command_id'] !== null;
      order('campaign_admission_gm_decision', batch, Number(player), first);
      // The decision follows even a lost final edit. A surviving player
      // pointer gives only an upper bound on the GM decision's version.
      const offset = first - Number(player) - index;
      const prior = reviewLimits.get(s.text(batch));
      if (!prior || offset < prior.offset) reviewLimits.set(s.text(batch), { index, offset });
      checkReviewEnd();
    }
    // A request can predate the first GM view. If a refresh survives, it
    // identifies the same receipt and first version as its writer.
    function refreshAt(id: unknown, receipt: unknown, current = true) {
      bind(s.text(receipt), 'refreshReceipt', s.text(id));
      if (current) {
        bind(s.text(id), 'refresh', first);
        introduced('refresh', id);
        phaseLink({
          source: { kind: 'REQUEST_REFRESH', id: s.text(id), receipt: s.text(receipt) },
        });
      }
    }
    function requestAt(id: string, revision: number, writer: unknown) {
      if (revision >= first - 1) return s.fail();
      bind(s.text(writer), 'requestWriter', id, revision);
      order('hosted_device_request', id, revision, first);
    }
    // OPEN can share a boundary with the first SUBMIT. One session can
    // serve several requests, so only its earliest surviving use constrains it.
    function sessionAt(session: string, opening: boolean) {
      if (opening) openedSessions.set(session, first);
      else sessionUses.set(session, Math.min(first, sessionUses.get(session) ?? first));
      const start = openedSessions.get(session);
      const used = sessionUses.get(session);
      if (start !== undefined && used !== undefined && start > used)
        return s.fail('SOURCE_CHANGED');
    }
    function submissionAt(request: Fields) {
      const id = s.text(request['requestId']);
      const peer = s.text(fields['peer_device_id']);
      const session = s.text(request['technicalSessionId']);
      const submit = s.text(request['submitCommandId']);
      const receipt = s.text(request['submitReceiptId']);
      sessionAt(session, false);
      bind(peer, 'sessionPeer', session);
      bind(peer, 'requestPeer', id);
      bind(session, 'requestSession', id);
      bind(submit, 'requestSubmit', id);
      const submittedBatch = s.object(request['batch']);
      bind(s.hash(submittedBatch['batchSha256']), 'requestBatch', id);
      bind(String(Object.hasOwn(submittedBatch, 'localControllerSeatId')), 'boundAtSubmit', id);
      bind('SUBMIT', 'networkOperation', submit);
      bind(submit, 'networkReceipt', receipt);
      bind(id, 'networkRequest', submit);
      const closed = request['closureOrNull'] !== null;
      // A cancellation repeats the original receipt, not its introduction date.
      refreshAt(submit, receipt, !closed);
      if (closed) {
        bind('CANCELLED', 'requestStatus', id, 1);
        const closure = s.object(request['closureOrNull']);
        const cancel = s.text(closure['commandId']);
        const cancellation = s.text(closure['receiptId']);
        bind('CANCEL', 'networkOperation', cancel);
        bind(cancel, 'networkReceipt', cancellation);
        bind(id, 'networkRequest', cancel);
        refreshAt(cancel, cancellation);
        requestAt(id, 1, cancel);
      } else {
        requestAt(id, 0, submit);
        order('requestReview', id, 0, first);
      }
      const submitted = { ...request, requestRevision: 0, closureOrNull: null };
      bind(digest([fields['peer_device_id'], submitted]), 'submission', id);
      bind(digest(request), 'request', id, closed);
      if (request['requestRevision'] !== Number(closed)) return s.fail();
      return closed;
    }
    function claim(receipt: unknown, character: unknown, admissionBatch: unknown) {
      bind(digest([receipt, character, admissionBatch]), 'claim', candidate);
      if (family !== 'master_admission_event' || s.object(fact['operation'])['kind'] === 'CLAIM')
        introduced('claim', candidate);
    }
    function reservation(id: string, candidateId: string) {
      introduced('NPC_SOURCE', id);
      bind(id, 'operation', 'NPC_SOURCE', first);
      bind('CREATE_V1', 'npcDraftMode', draft);
      bind(id, 'reserveDraft', draft);
      bind(digest([draft, candidateId]), 'reserveNpc', id);
    }
    function enemyUpload(id: string, patch: Fields | null) {
      introduced('ENEMY_AUTHORING', id);
      bind(id, 'operation', 'ENEMY_AUTHORING', first);
      bind(digest(patch), 'enemyUpload', id);
    }
    function importedFile(id: string, importId: unknown, file: unknown) {
      bind(id, 'writerCandidate', first);
      bind(s.text(importId), 'importId', id);
      bind(s.hash(file), 'importFile', id);
      order('gm_import_link_event', id, 0, first);
    }
    function enemyHead(templateId: unknown, versionId: unknown) {
      const id = s.text(versionId);
      bind(s.text(templateId), 'enemyTemplate', id);
      bind(id, 'enemyHead', templateId, first);
      introduced('enemy', id);
    }
    function enemyVersion(templateId: unknown, versionId: unknown, version: number) {
      if (!version || version >= first) return s.fail();
      enemyHead(templateId, versionId);
      bind(s.text(versionId), 'enemy', templateId, version);
      order('campaign_enemy_version', templateId, version, first);
    }
    function library(revision: number) {
      if (!revision || revision >= first) return s.fail();
      order('npc_library_checkpoint', null, revision, first);
    }
    function checkpoint(revision: unknown) {
      const index = s.integer(revision);
      // The CREATED root has revision zero. A version adds at most one write.
      if (!index || index >= first) return s.fail();
      observe('state', first - 1, index - 1);
      observe('state', first, index);
      bind(source, 'write', index);
      bind(source, 'writeVersion', first);
      order('campaign_checkpoint', null, index, first);
      if (Object.hasOwn(fact, 'beforeCheckpointSha256')) {
        bind(s.hash(fact['beforeCheckpointSha256']), 'checkpoint', index - 1);
        bind(s.hash(fact['afterCheckpointSha256']), 'checkpoint', index);
      }
      if (family === 'campaign_lobby_event') {
        const receipt = s.object(fact['receipt']);
        bind(s.hash(receipt['checkpointSha256']), 'snapshot', index);
        bind(digest(s.text(s.object(receipt['scene'])['checkpointId'])), 'checkpointId', index);
      } else if (family === 'campaign_lifecycle_event' || family === 'campaign_finish') {
        const receipt = s.object(fact['receipt']);
        const request = s.object(fact['request']);
        if (
          receipt['checkpointId'] !== fields['checkpoint_id'] ||
          (Object.hasOwn(request, 'expectedCampaignRevision') &&
            request['expectedCampaignRevision'] !== index - 1)
        )
          return s.fail();
        bind(digest(s.text(receipt['checkpointId'])), 'checkpointId', index);
      } else bind(digest(null), 'checkpointId', index);
    }
    switch (family) {
      case 'campaign_creation_command': {
        const receipt = s.parseCanonicalObject(s.text(fields['receipt_json']));
        bind(s.text(s.object(receipt['result'])['gmLocalContextId']), 'gmContext');
        bind(s.text(draft), 'draft');
        break;
      }
      case 'campaign_draft':
      case 'campaign_draft_update':
        bind(s.text(draft), 'draft');
        break;
      case 'gm_request_queue_view': {
        cursor('gm_request_queue_event', fields['head_event_id']);
        bind(s.text(fields['head_event_id']), 'queueHead', first);
        const { formId: _formId, ...revisions } = fact;
        bind(digest(s.vector(revisions)), 'queueView', fields['head_event_id']);
        break;
      }
      case 'gm_admission_view':
        cursor('gm_admission_view_event', fields['head_event_id']);
        bind(s.text(fields['head_event_id']), 'admissionHead', first);
        break;
      case 'gm_request_queue_event': {
        link('event_index', 'previousEventSha256OrNull', 0);
        cursor(family, fields['event_id']);
        const mutation = s.object(fact['mutation']);
        if (kind !== mutation['kind']) return s.fail();
        if (kind === 'REQUEST_REFRESH') {
          const { id, receipt } = refreshIdentity(
            { fields, fact },
            {
              campaignId,
              gmLocalContextId: s.text(fields['context_id']),
              ownerDeviceId: s.text(fields['owner_device_id']),
            },
          );
          refreshAt(id, receipt);
          bindHeads(s.text(fields['event_id']));
          break;
        }
        if (kind === 'LOBBY_SOURCE' || kind === 'LIFECYCLE_SOURCE' || kind === 'NPC_SOURCE') {
          const cause = s.object(mutation['cause']);
          const id = cause[kind === 'NPC_SOURCE' ? 'operationId' : 'commandId'];
          mirror(kind, id, cause['recordSha256']);
          // Each of these writers finishes its own boundary at this mirror.
          // Earlier navigation in the same version is not a competing head.
          bind(s.text(fields['event_id']), 'queueHead', first);
          if (kind !== 'NPC_SOURCE')
            bind('gm-admission-view-source:' + s.text(fields['event_id']), 'admissionHead', first);
        } else if (kind === 'SOURCE_ADVANCE') {
          const cause = s.object(mutation['cause']);
          bind(digest(cause), 'admission', cause['commandId']);
          introduced('admission', cause['commandId']);
          if (writer !== null) {
            phaseLink({ source: { kind: 'SOURCE_ADVANCE', cause } });
            bindHeads(s.text(fields['event_id']));
          }
        } else if (kind === 'ENEMY_AUTHORING') {
          bind(s.text(fields['event_id']), 'queueHead', first);
          bind(digest(fact['view']), 'queueView', fields['event_id']);
          const cause = s.object(mutation['cause']);
          const request = s.object(cause['request']);
          if (request['commandId'] !== fields['event_id']) return s.fail();
          const payload = s.object(request['payload']);
          const art = payload['stage'] === 'ART' ? s.object(payload['data']) : null;
          enemyUpload(s.text(request['commandId']), art?.['operation'] === 'UPLOAD' ? art : null);
          const committed = cause['committedVersionOrNull'];
          if (committed !== null) {
            const identity = s.object(committed);
            enemyVersion(
              identity['templateId'],
              identity['versionId'],
              s.integer(identity['version']),
            );
          }
        }
        break;
      }
      case 'gm_admission_view_event':
        link('event_index', 'previousSha256OrNull', 0);
        cursor(family, fields['event_id']);
        if (kind === 'SOURCE_ADVANCE') {
          const prefix = 'gm-admission-view-source:';
          const id = s.text(fields['event_id']);
          if (!id.startsWith(prefix)) return s.fail();
          const sourceId = id.slice(prefix.length);
          introduced('gm_request_queue_event', 'eventId', sourceId);
          // Admission NAV can share this version with a later command.
          if (!sourceId.startsWith('gm-admission-source:')) bindHeads(sourceId);
        }
        if (fields['open_command_id'] !== null)
          bind(s.text(fields['open_receipt_id']), 'openReview', fields['open_command_id']);
        break;
      case 'hosted_network_peer':
        bind(s.text(fact['hostOwnerDeviceId']), 'gmOwner');
        break;
      case 'hosted_import_recipient': {
        const binding = s.object(fact['binding']);
        const session = s.text(fields['technical_session_id']);
        if (
          binding['technicalSessionId'] !== session ||
          binding['controllerSeat'] !== fields['tab_id']
        )
          return s.fail();
        matching({ fields, fact }, fact['registration']);
        bind(s.text(fields['device_id']), 'sessionPeer', session);
        bind(s.text(binding['receiptId']), 'sessionReceipt', session);
        break;
      }
      case 'hosted_device_request':
        if (
          fields['request_id'] !== fact['requestId'] ||
          fields['technical_session_id'] !== fact['technicalSessionId'] ||
          fields['submit_command_id'] !== fact['submitCommandId'] ||
          fields['closed'] !== Number(submissionAt(fact))
        )
          return s.fail();
        break;
      case 'hosted_device_request_decision':
      case 'hosted_device_request_lane_binding': {
        const receipt = matching({ fields, fact }, fact['receipt']);
        const id = s.text(fields['request_id']);
        const peer = s.text(fields['peer_device_id']);
        bind(peer, 'requestPeer', id);
        if (family === 'hosted_device_request_decision') {
          const result = matching({ fields, fact }, receipt['result']);
          if (
            result['requestRevision'] !== fields['request_revision'] ||
            result['requestOwnerDeviceId'] !== peer ||
            result['requestId'] !== id
          )
            return s.fail();
          const revision = s.integer(fields['request_revision']);
          requestAt(id, revision, command);
          const status = s.text(result['afterRequestStatus']);
          bind(status, 'requestStatus', id, revision);
          if (status === 'IN_REVIEW') order('requestReview', id, revision, first);
        } else if (kind === 'SUBMITTED_BATCH') {
          const request = s.object(receipt['request']);
          if (
            receipt['operation'] !== 'SUBMIT' ||
            submissionAt(request) ||
            id !== request['requestId'] ||
            command !== request['submitCommandId'] ||
            fields['receipt_id'] !== request['submitReceiptId']
          )
            return s.fail();
          break;
        } else if (kind === 'BIND_LANE') {
          const { binding } = validatePeerLaneBindingReceipt(receipt);
          if (binding.requestOwnerDeviceId !== peer || binding.requestId !== id) return s.fail();
          bind(binding.technicalSessionId, 'requestSession', id);
          bind(binding.submitCommandId, 'requestSubmit', id);
          bind(binding.batchSha256, 'requestBatch', id);
          bind('false', 'boundAtSubmit', id);
          bind(peer, 'sessionPeer', binding.technicalSessionId);
        } else return s.fail();
        refreshAt(command, fields['receipt_id']);
        break;
      }
      case 'hosted_technical_session':
      case 'hosted_network_command': {
        const operation = fields['operation'];
        if (family === 'hosted_technical_session' || operation === 'OPEN') {
          // Both rows are inserted atomically, even when OPEN does not
          // advance the checkpoint. Either one proves the same binding.
          const open = opening({ fields, fact });
          sessionAt(open.sessionId, true);
          introduced('opening', open.commandId);
          bind('OPEN', 'networkOperation', open.commandId);
          bind(open.commandId, 'networkReceipt', open.receiptId);
          bind(digest(open), 'opening', open.commandId);
          bind(open.commandId, 'sessionCommand', open.sessionId);
          bind(open.commandId, 'openingAttempt', open.peer, open.attemptId);
          bind(open.peer, 'sessionPeer', open.sessionId);
          bind(open.receiptId, 'sessionReceipt', open.sessionId);
          break;
        }
        const receipt = matching({ fields, fact }, fact['receipt']);
        if (operation !== 'SUBMIT' && operation !== 'CANCEL') return s.fail();
        if (receipt['operation'] !== operation) return s.fail();
        const request = s.object(receipt['request']);
        if (submissionAt(request) !== (operation === 'CANCEL')) return s.fail();
        if (operation === 'CANCEL') matching({ fields, fact }, request['closureOrNull']);
        else if (
          command !== request['submitCommandId'] ||
          fields['receipt_id'] !== request['submitReceiptId']
        )
          return s.fail();
        break;
      }
      case 'campaign_lobby_head':
        observe('lobby', first, s.integer(fields['event_index']));
        observe('lobby', first - 1, s.integer(fields['event_index']) - 1);
        phase('LOBBY_SOURCE', 'campaign_lobby_event');
        break;
      case 'campaign_lobby_event': {
        const authority = s.object(fact['authority']);
        if (authority['kind'] === 'GM') {
          bind(s.text(authority['ownerDeviceId']), 'gmOwner');
          bind(s.text(authority['gmLocalContextId']), 'gmContext');
        }
        observe('lobby', first, s.integer(fields['event_index']));
        observe('lobby', first - 1, s.integer(fields['event_index']) - 1);
        observe('state', first - 1, s.integer(fact['campaignRevision']));
        link('event_index', 'previousSha256OrNull', 1);
        phase('LOBBY_SOURCE', family);
        // Earlier lobby events are READY/TIME. None writes a root before START.
        if (s.integer(fact['campaignRevision']) >= first - s.integer(fields['event_index']))
          return s.fail();
        if (kind === 'START') {
          const receipt = s.object(fact['receipt']);
          if (receipt['campaignRevision'] !== s.increment(s.integer(fact['campaignRevision'])))
            return s.fail();
          bind(s.text(command), 'start');
          bind(digest(receipt['scene']), 'scene');
          introduced('scene');
          checkpoint(receipt['campaignRevision']);
        } else observe('state', first, s.integer(fact['campaignRevision']));
        break;
      }
      case 'campaign_peace_scene':
        bind(s.text(fields['start_command_id']), 'start');
        bind(s.hash(record), 'scene');
        introduced('scene');
        break;
      case 'campaign_lifecycle_head':
        phase('LIFECYCLE_SOURCE', 'campaign_lifecycle_event');
        break;
      case 'campaign_disconnect_retry': {
        const original = s.text(fields['disconnect_command_id']);
        const device = s.text(fields['device_id']);
        if (
          first < 3 ||
          command !== fact['commandId'] ||
          original !== fact['disconnectCommandId'] ||
          device !== fact['deviceId'] ||
          command === original
        )
          return s.fail();
        bind('DISCONNECT', 'lifecycleKind', original);
        bind(device, 'disconnectDevice', original);
        // Retry observes an already committed disconnect. It is captured
        // only at the next checkpoint, never by the disconnect transaction.
        order('disconnectRetry', original, 1, first);
        break;
      }
      case 'campaign_lifecycle_event':
        link('event_index', 'previousEventSha256OrNull', 1);
        phase('LIFECYCLE_SOURCE', family);
        bind(s.text(kind), 'lifecycleKind', command);
        if (kind === 'DISCONNECT')
          bind(s.text(s.object(fact['request'])['deviceId']), 'disconnectDevice', command);
        if (
          s.integer(fields['event_index']) > s.integer(fields['state_revision']) ||
          fields['state_revision'] !== s.object(fact['receipt'])['campaignRevision']
        )
          return s.fail();
        checkpoint(fields['state_revision']);
        break;
      case 'campaign_finish': {
        const receipt = s.object(fact['receipt']);
        const revision = s.integer(receipt['campaignRevision']);
        checkpoint(revision);
        if (
          fields['archive_id'] !== receipt['archiveId'] ||
          fields['completed_at'] !== receipt['completedAt'] ||
          fields['final_checkpoint_hash'] !== receipt['finalCheckpointHash'] ||
          s.object(fact['request'])['finalCheckpointHash'] !== receipt['finalCheckpointHash']
        )
          return s.fail();
        bind(s.hash(receipt['finalCheckpointHash']), 'snapshot', revision);
        bind(s.text(fact['masterProfileId']), 'gmProfile');
        bind(String(s.integer(fact['masterAuthorityRevision'])), 'authorityRevision');
        break;
      }
      case 'campaign_admission_batch': {
        const open = fields['open_command_id'];
        const id = s.text(fields['request_id']);
        const request = s.object(s.object(fact['request'])['payload']);
        const receipt = s.object(fact['receipt']);
        const revision = s.integer(request['requestRevision']);
        if (
          !revision ||
          request['requestId'] !== id ||
          receipt['requestId'] !== id ||
          s.object(fact['initialState'])['requestId'] !== id
        )
          return s.fail();
        bind(s.text(receipt['requestOwnerDeviceId']), 'requestPeer', id);
        bind(s.hash(fact['submittedBatchSha256']), 'requestBatch', id);
        bind('IN_REVIEW', 'requestStatus', id, revision);
        // A new batch needs its own boundary after the preliminary decision,
        // including when the decision itself was lost between SUBMIT and OPEN.
        order('requestReview', id, s.increment(revision), first);
        bind(s.text(fields['owner_device_id']), 'gmOwner');
        bind(s.text(fields['open_receipt_id']), 'openReview', open);
        reviewAt(0, open, digest(fact['initialState']));
        break;
      }
      case 'campaign_admission_head': {
        const index = s.integer(fields['event_index']);
        const terminal = fields['terminal_command_id'];
        if (
          fact['reviewRevision'] !== index ||
          fact['admissionBatchId'] !== batch ||
          (terminal === null) !== (fields['terminal_record_sha256'] === null)
        )
          return s.fail();
        reviewAt(index, fields['head_command_id'], record, terminal !== null);
        if (terminal !== null) {
          terminalAt(index, terminal, fields['terminal_record_sha256']);
          introduced('admission', terminal);
        }
        break;
      }
      case 'campaign_admission_event': {
        const index = s.integer(fields['event_index']);
        if (!index || fact['reviewRevision'] !== index) return s.fail();
        bind(s.hash(fact['beforeStateSha256']), 'review', batch, index - 1);
        reviewAt(index, command, fact['afterStateSha256']);
        break;
      }
      case 'campaign_admission_checkpoint_event':
        checkpoint(fields['state_revision']);
        introduced('admission', command);
        order('campaign_admission_gm_decision', batch, Number(kind !== 'GM_ACCEPT'), first);
        if (kind === 'GM_ACCEPT') bind(s.text(command), 'gmWrite', batch);
        else if (kind === 'PLAYER_ACCEPT' || kind === 'PLAYER_DECLINE') {
          bind(s.text(command), 'playerWrite', batch);
          bind(String(s.integer(fields['state_revision'])), 'playerRevision', batch);
        } else return s.fail();
        bind(s.text(kind), 'decisionKind', batch, command);
        bind(s.text(fact['receiptId']), 'decisionReceipt', command);
        break;
      case 'campaign_admission_group':
        if (fields['origin'] === 'START') bind(source, 'startGroup');
        break;
      case 'campaign_admission_gm_decision': {
        // The player pointer is added later. The GM record itself stays fixed.
        const review = s.integer(s.object(fact['request'])['reviewRevision']);
        terminalAt(review, command, record);
        bind(s.text(command), 'gmWrite', batch);
        bind('GM_' + s.text(fields['decision']), 'decisionKind', batch, command);
        bind(s.text(fields['receipt_id']), 'decisionReceipt', command);
        bind(s.hash(fact['reviewStateSha256']), 'review', batch, review);
        if ((fields['player_command_id'] === null) !== (fields['player_record_sha256'] === null))
          return s.fail();
        if (fields['player_command_id'] !== null) {
          const player = [fields['player_command_id'], fields['player_record_sha256']];
          bind(digest(player), 'playerDecision', batch);
          introduced('admission', fields['player_command_id']);
        } else if (fields['decision'] === 'ACCEPT') {
          const prior = s.integer(s.object(fact['request'])['expectedCampaignRevision']);
          order('campaign_checkpoint', null, s.increment(prior), first);
        }
        break;
      }
      case 'campaign_admission_player_decision': {
        const revision = s.integer(s.object(fact['receipt'])['campaignRevision']);
        if (!revision || revision >= first) return s.fail();
        order('campaign_checkpoint', null, revision, first);
        order('campaign_admission_gm_decision', batch, 1, first);
        bind(s.text(command), 'playerWrite', batch);
        bind(String(revision), 'playerRevision', batch);
        bind('PLAYER_' + s.text(fields['decision']), 'decisionKind', batch, command);
        bind(s.text(fields['receipt_id']), 'decisionReceipt', command);
        bind(digest([command, record]), 'playerDecision', batch);
        break;
      }
      case 'gm_import_head':
        bind(s.text(fields['gm_context_id']), 'gmContext');
        position('gm_import_event', null, s.integer(fields['revision']), record);
        bind(s.hash(record), 'importHead', first);
        break;
      case 'gm_import_event': {
        link('revision', 'previousSha256', 1);
        bind(s.text(fields['gm_context_id']), 'gmContext');
        const operation = s.object(fact['operation']);
        if (operation['kind'] === 'COMMIT') {
          bind(s.hash(record), 'importHead', first);
          const receipt = s.object(s.object(fact['cursor'])['receipt']);
          const id = s.text(receipt['candidateId']);
          if (
            receipt['commandId'] !== fields['request_id'] ||
            receipt['sourceUuid'] !== operation['sourceUuid'] ||
            receipt['documentChecksum'] !== operation['documentChecksum']
          )
            return s.fail();
          bind(s.text(receipt['sourceUuid']), 'importSource', id);
          bind(s.text(fields['request_id']), 'importCommand', id);
          bind(s.text(receipt['receiptId']), 'importReceipt', id);
          importedFile(id, receipt['importId'], operation['fileSha256']);
        }
        break;
      }
      case 'gm_import_candidate':
        bind(s.text(fields['source_uuid']), 'importSource', candidate);
        bind(s.text(command), 'importCommand', candidate);
        bind(s.text(fields['receipt_id']), 'importReceipt', candidate);
        importedFile(s.text(candidate), fields['import_id'], fact['fileSha256']);
        break;
      case 'gm_import_link': {
        const revision = s.integer(fields['revision']);
        const status = s.text(fields['status']);
        if (revision >= first - 1 || (revision === 0) !== (fields['digest'] === null))
          return s.fail();
        if (revision) position('gm_import_link_event', candidate, revision, fields['digest']);
        else {
          if (status !== 'WAITING') return s.fail();
          order('gm_import_link_event', candidate, 0, first);
        }
        bind(status, 'linkStatus', candidate, revision);
        if (status !== 'CLOSED' && status !== 'DECLINE')
          bind(s.text(fields['reserved_source_uuid']), 'importSource', candidate);
        if (status === 'CLAIM' || status === 'DECLINE')
          claim(fields['owner_claim_receipt_id'], fields['campaign_character_id'], batch);
        break;
      }
      case 'gm_import_link_event': {
        if (s.integer(fields['revision']) >= first - 1) return s.fail();
        link('revision', 'previousSha256', 1, candidate);
        const action = s.object(fact['action']);
        const status = (value: string) => bind(value, 'linkStatus', candidate, fields['revision']);
        switch (action['kind']) {
          case 'DECIDE': {
            const result = s.object(action['receipt']);
            status(s.text(result['decision']));
            claim(
              result['ownerClaimReceiptId'],
              result['campaignCharacterId'],
              result['admissionBatchId'],
            );
            break;
          }
          case 'OFFER':
            status('OFFERED');
            break;
          case 'CLOSE':
            status('CLOSED');
            break;
          case 'CHALLENGE':
          case 'PROOF':
          case 'REVOKE':
            status('WAITING');
            break;
          default:
            return s.fail();
        }
        break;
      }
      case 'master_admission_head':
        position('master_admission_event', null, s.integer(fields['sequence']), record);
        bind(s.hash(record), 'masterHead', first);
        break;
      case 'master_admission_event': {
        link('sequence', 'previousSha256', 1);
        // NAV may share an introduction with later events. A committed
        // operation owns the boundary and is therefore the head at that time.
        if (acceptedFact(family, fields, fact)) bind(s.hash(record), 'masterHead', first);
        const observed = s.integer(fact['observedRevision']);
        if (observed >= first) return s.fail();
        if (fields['checkpoint_revision'] !== null) {
          if (fields['checkpoint_revision'] !== s.increment(observed)) return s.fail();
          checkpoint(fields['checkpoint_revision']);
        }
        claim(fact['ownerClaimReceiptId'], fact['campaignCharacterId'], batch);
        break;
      }
      case 'npc_attempt_head':
        if (s.integer(fields['revision']) >= first - 1) return s.fail();
        position('npc_attempt_event', draft, s.integer(fields['revision']), record, 0);
        break;
      case 'npc_identity_reservation':
        reservation(s.text(fields['create_operation_id']), s.text(fields['candidate_npc_uuid']));
        break;
      case 'npc_attempt_event': {
        if (s.integer(fields['revision']) >= first - 1) return s.fail();
        link('revision', 'previousSha256OrNull', 0, draft);
        bind(s.hash(record), 'attempt', fields['operation_id']);
        introduced('NPC_SOURCE', fields['operation_id']);
        const attempt = s.object(fact['attempt']);
        if (
          attempt['npcDraftId'] !== draft ||
          attempt['revision'] !== fields['revision'] ||
          fact['operationId'] !== fields['operation_id']
        )
          return s.fail();
        bind(s.text(attempt['mode']), 'npcDraftMode', draft);
        if (attempt['mode'] === 'CREATE_V1' && fields['revision'] === 0)
          reservation(s.text(fields['operation_id']), s.text(attempt['candidateNpcUuid']));
        break;
      }
      case 'npc_operation': {
        const scope = npcScopeValue(fact['scope']);
        const operationId = s.text(fields['operation_id']);
        if (operationId !== fact['operationId']) return s.fail();
        const cause = { operationId, recordSha256: s.hash(record) };
        mirror('NPC_SOURCE', operationId, record);
        bind(npcSourceEventId(scope, cause), 'queueHead', first);
        bind(s.hash(fact['attemptEventSha256']), 'attempt', operationId);

        // Even a draft observes the full root on both sides of its boundary.
        // Only a commit owns a write and advances the library.
        const before = s.integer(fact['beforeRevision']);
        const after = s.integer(fact['afterRevision']);
        bind(s.hash(fact['beforeDigest']), 'checkpoint', before);
        bind(s.hash(fact['afterDigest']), 'checkpoint', after);
        if (fact['versionOrNull'] === null) {
          if (before !== after) return s.fail();
          observe('state', first - 1, before);
          observe('state', first, after);
        } else {
          if (after !== s.increment(before)) return s.fail();
          checkpoint(after);
          library(s.integer(s.object(fact['anchorOrNull'])['libraryRevision']));
          const ref = s.object(fact['versionOrNull']);
          position('npc_version', ref['npcUuid'], s.integer(ref['version']), ref['sha256']);
        }
        break;
      }
      case 'npc_current_head':
        if (s.integer(fields['version']) >= first) return s.fail();
        position('npc_version', npc, s.integer(fields['version']), record);
        break;
      case 'npc_version': {
        const revision = s.integer(fields['library_revision']);
        if (revision < s.integer(fields['version'])) return s.fail();
        link('version', 'previousVersionSha256OrNull', 1, npc);
        library(revision);
        introduced('NPC_SOURCE', fields['operation_id']);
        break;
      }
      case 'npc_library_checkpoint': {
        const block = npcLibraryBlockValue(fact);
        if (block.libraryRevision !== fields['library_revision']) return s.fail();
        library(block.libraryRevision);
        for (const ref of [...block.versions, ...block.heads])
          bind(ref.sha256, 'chain', 'npc_version', ref.npcUuid, ref.version);
        break;
      }
      case 'campaign_enemy_art_upload':
        enemyUpload(s.text(command), {
          operation: 'UPLOAD',
          mediaType: fields['media_type'],
          byteLength: fields['byteLength'],
          sha256: fields['sha256'],
        });
        break;
      case 'campaign_enemy_current_version':
        enemyHead(template, fields['version_id']);
        break;
      case 'campaign_enemy_template':
        order('campaign_enemy_version', template, 1, first);
        break;
      case 'campaign_enemy_version':
        enemyVersion(template, fields['version_id'], s.integer(fields['version']));
        break;
      case 'campaign_enemy_history': {
        const version = s.integer(s.object(s.object(fact['after'])['identity'])['version']);
        enemyVersion(template, fields['version_id'], version);
        if ((version === 1) !== (fact['before'] === null)) return s.fail();
        if (version > 1) {
          const previous = s.object(fact['before']);
          if (previous['version'] !== version - 1) return s.fail();
          bind(s.text(previous['versionId']), 'enemy', fields['template_id'], version - 1);
        }
        break;
      }
    }
  };
}

/** This verifies structure and evidence, not sender identity. The caller must
 * authenticate the complete canonical envelope against the pinned authority. */
export function assertReplicaContent(
  value: unknown,
  campaignId: string,
  versionIndex: number,
  frontier: CampaignEvidence,
  checkpoint?: CampaignCheckpoint,
): asserts value is ReplicaContent {
  checkReplicaEntries(value, campaignId, versionIndex, frontier, checkpoint, (item) => item);
}

export function checkReplicaEntries(
  value: unknown,
  campaignId: string,
  versionIndex: number,
  frontier: CampaignEvidence,
  checkpoint: CampaignCheckpoint | undefined,
  resolve: (value: unknown) => unknown,
) {
  const content = s.object(value, ['campaignId', 'versionIndex', 'entries']);
  const entries = content['entries'];
  const names = [
    ...campaignEvidenceFamilies,
    ...mixed.map((f) => f + '.accepted'),
    'campaign_finish',
  ];
  if (
    content['campaignId'] !== s.text(campaignId) ||
    content['versionIndex'] !== s.integer(versionIndex) ||
    !versionIndex ||
    !Array.isArray(entries) ||
    !Array.isArray(frontier) ||
    frontier.length !== names.length
  )
    return s.fail();
  const byFamily = new Map<string, CheckedFact[]>();
  const accepted = new Map(mixed.map((f) => [f + '.accepted', [] as string[]]));
  let position = 0;
  for (const [index, family] of names.entries()) {
    const expected: unknown = frontier[index];
    if (
      !Array.isArray(expected) ||
      expected.length !== 2 ||
      expected[0] !== family ||
      !Array.isArray(expected[1])
    )
      return s.fail();
    const hashes: readonly unknown[] = expected[1] as unknown[];
    const subset = accepted.get(family);
    if (subset) {
      if (!s.same(subset, hashes)) return s.fail();
      continue;
    }
    const rows: CheckedFact[] = [];
    let previous = '';
    for (const candidate of hashes) {
      const hash = s.hash(candidate);
      if (hash < previous) return s.fail();
      previous = hash;
      const item = readEntry(resolve(entries[position++]), campaignId, versionIndex, family, hash);
      rows.push(item);
      if (acceptedFact(family, item.fields, item.fact))
        (accepted.get(family + '.accepted') ?? s.fail()).push(hash);
    }
    byFamily.set(family, rows);
  }
  if (position !== entries.length) return s.fail();
  const all: Facts = (family) => byFamily.get(family) ?? s.fail();
  verifyRelations(campaignId, all, frontier);
  if (checkpoint) verifyRoot(campaignId, all, checkpoint);
}

function one(rows: CheckedFact[]) {
  if (rows.length !== 1) return s.fail();
  return rows[0]!;
}

function by(rows: CheckedFact[], key: string, value: unknown) {
  return one(rows.filter((r) => r.fields[key] === value));
}

function matching(event: CheckedFact, receipt: unknown) {
  const record = s.object(receipt);
  if (
    s.text(record['commandId']) !== event.fields['command_id'] ||
    s.text(record['receiptId']) !== event.fields['receipt_id']
  )
    return s.fail();
  return record;
}

function chain(
  events: CheckedFact[],
  head: CheckedFact[],
  index: 'event_index' | 'revision' | 'sequence',
  previous: string,
  cursor = false,
) {
  const sorted = [...events].sort(
    (a, b) => s.integer(a.fields[index]) - s.integer(b.fields[index]),
  );
  let prev: string | null = null;
  for (const [i, row] of sorted.entries()) {
    if (row.fields[index] !== i + (cursor ? 0 : 1) || row.fact[previous] !== prev) return s.fail();
    prev = s.hash(row.fields['record_sha256']);
  }
  const last = sorted.at(-1);
  if (head.length !== Number(!!last)) return s.fail();
  if (last) {
    const { fields } = one(head);
    if (cursor) {
      if (fields['head_event_id'] !== last.fields['event_id']) return s.fail();
    } else {
      if (fields[index] !== last.fields[index] || fields['record_sha256'] !== prev) return s.fail();
      // Lobby and lifecycle heads repeat the command. The import head owns
      // its GM context. Migration 0029 binds a claim by sequence and digest,
      // with the command checked independently by its queue source event.
      if (index === 'event_index' && fields['command_id'] !== last.fields['command_id'])
        return s.fail();
      if (index === 'revision' && fields['gm_context_id'] !== last.fields['gm_context_id'])
        return s.fail();
    }
  }
  return sorted;
}

function verifyAdmissionMirrors(all: Facts, queue: CheckedFact[]) {
  // Partial batches have no checkpoint yet. Their edits still require one
  // source event each, including imported edits on the same campaign.
  const expected = new Map<string, Fields>();
  for (const [family, kind] of admissionCauses) {
    for (const { fields } of all(family)) {
      const cause = admissionCause(kind, fields);
      if (expected.has(cause.commandId)) return s.fail();
      expected.set(cause.commandId, cause);
    }
  }
  for (const event of queue) {
    const mutation = s.object(event.fact['mutation']);
    if (mutation['kind'] !== event.fields['kind']) return s.fail();
    if (mutation['kind'] !== 'SOURCE_ADVANCE') continue;
    const cause = s.object(mutation['cause']);
    const commandId = s.text(cause['commandId']);
    if (!s.same(expected.get(commandId) ?? s.fail(), cause)) return s.fail();
    expected.delete(commandId);
  }
  if (expected.size) return s.fail();
}

function verifyRelations(campaignId: string, all: Facts, frontier: CampaignEvidence) {
  const birth = one(all('campaign_creation_command'));
  const request = s.parseCanonicalObject(s.text(birth.fields['request_json']));
  const receipt = matching(birth, s.parseCanonicalObject(s.text(birth.fields['receipt_json'])));
  const creationResult = s.object(receipt['result']);
  const owner = one(all('campaign_private_owner'));
  const draft = one(all('campaign_draft'));
  if (
    digest({ request, receipt }) !== birth.fields['journal_sha256'] ||
    request['commandId'] !== receipt['commandId'] ||
    creationResult['campaignId'] !== campaignId ||
    creationResult['creationReceiptId'] !== receipt['receiptId'] ||
    creationResult['status'] !== 'PAUSED' ||
    creationResult['gmLocalContextId'] !== owner.fields['context_id'] ||
    draft.fields['context_id'] !== owner.fields['context_id'] ||
    draft.fields['draft_id'] !== birth.fields['draft_id'] ||
    draft.fields['status'] !== 'COMMITTED' ||
    draft.fact['committedCampaignId'] !== campaignId ||
    all('campaign_draft_update').some((e) => e.fields['draft_id'] !== draft.fields['draft_id'])
  )
    return s.fail();
  const queue = chain(
    all('gm_request_queue_event'),
    all('gm_request_queue_view'),
    'event_index',
    'previousEventSha256OrNull',
    true,
  );
  const scope = {
    campaignId,
    gmLocalContextId: s.text(owner.fields['context_id']),
    ownerDeviceId: s.text(owner.fact['ownerDeviceId']),
  };
  for (const { fields } of queue) {
    if (
      fields['context_id'] !== scope.gmLocalContextId ||
      fields['owner_device_id'] !== scope.ownerDeviceId
    )
      return s.fail();
  }
  chain(
    all('gm_admission_view_event'),
    all('gm_admission_view'),
    'event_index',
    'previousSha256OrNull',
    true,
  );
  for (const phase of ['lobby', 'lifecycle']) {
    const events = chain(
      all('campaign_' + phase + '_event'),
      all('campaign_' + phase + '_head'),
      'event_index',
      phase === 'lobby' ? 'previousSha256OrNull' : 'previousEventSha256OrNull',
    );
    const mirrors = queue.filter((e) => e.fields['kind'] === phase.toUpperCase() + '_SOURCE');
    if (events.length !== mirrors.length) return s.fail();
    for (const [index, event] of events.entries()) {
      const result = matching(event, event.fact['receipt']);
      const command = s.object(event.fact['request']);
      const cause = s.object(s.object(mirrors[index]!.fact['mutation'])['cause']);
      if (
        cause['commandId'] !== result['commandId'] ||
        command['commandId'] !== result['commandId'] ||
        cause['recordSha256'] !== event.fields['record_sha256'] ||
        command['campaignId'] !== campaignId ||
        result['campaignId'] !== campaignId ||
        result['workflowCommandId'] !== command['workflowCommandId'] ||
        (phase === 'lifecycle' &&
          (event.fields['checkpoint_id'] !== result['checkpointId'] ||
            event.fields['state_revision'] !== result['campaignRevision']))
      )
        return s.fail();
    }
    if (phase === 'lobby') {
      const starts = events.filter((e) => e.fields['kind'] === 'START');
      const scenes = all('campaign_peace_scene');
      if (starts.length !== scenes.length || starts.length > 1) return s.fail();
      if (starts.length) {
        const start = one(starts);
        if (
          events.at(-1) !== start ||
          one(scenes).fields['start_command_id'] !== start.fields['command_id'] ||
          !s.same(one(scenes).fact, s.object(start.fact['receipt'])['scene'])
        )
          return s.fail();
      }
    }
  }
  for (const retry of all('campaign_disconnect_retry')) {
    const origin = by(
      all('campaign_lifecycle_event'),
      'command_id',
      retry.fields['disconnect_command_id'],
    );
    if (
      origin.fields['kind'] !== 'DISCONNECT' ||
      s.object(origin.fact['request'])['deviceId'] !== retry.fields['device_id'] ||
      retry.fact['commandId'] !== retry.fields['command_id']
    )
      return s.fail();
  }
  for (const finish of all('campaign_finish')) {
    const r = matching(finish, finish.fact['receipt']);
    if (
      r['archiveId'] !== finish.fields['archive_id'] ||
      r['checkpointId'] !== finish.fields['checkpoint_id'] ||
      r['finalCheckpointHash'] !== finish.fields['final_checkpoint_hash'] ||
      finish.fact['historySha256'] !== digest(frontier.slice(0, campaignEvidenceFamilies.length))
    )
      return s.fail();
  }
  verifyRequests(all, queue, scope);
  verifyAdmissionMirrors(all, queue);
  verifyAdmissions(all);
  verifyImports(all);
  assertReplicaAssets(campaignId, all, queue);
}

function opening(row: CheckedFact) {
  const { fields, fact } = row;
  const isSession = Object.hasOwn(fields, 'opening_command_id');
  const receipt = isSession ? fact : matching(row, fact['receipt']);
  if (isSession) {
    if (fields['opening_command_id'] !== receipt['commandId']) return s.fail();
  } else if (fields['operation'] !== 'OPEN' || receipt['operation'] !== 'OPEN') return s.fail();
  const session = isSession
    ? {
        technicalSessionId: fields['technical_session_id'],
        attemptId: fields['attempt_id'],
        connectionRevision: fact['connectionRevision'],
      }
    : s.object(receipt['session']);
  return {
    commandId: s.text(receipt['commandId']),
    receiptId: s.text(receipt['receiptId']),
    host: s.text(fields['host_owner_device_id']),
    peer: s.text(fields['peer_device_id']),
    sessionId: s.text(session['technicalSessionId']),
    attemptId: s.text(session['attemptId']),
    connectionRevision: s.integer(session['connectionRevision']),
  };
}

function verifyRequests(all: Facts, queue: CheckedFact[], scope: GmRequestReviewScope) {
  const commands = all('hosted_network_command');
  const sessions = all('hosted_technical_session');
  const requests = all('hosted_device_request');
  const causes = new Map<string, string>();
  const addCause = ({ fields }: CheckedFact) => {
    const id = s.text(fields['command_id']);
    if (causes.has(id) || fields['host_owner_device_id'] !== scope.ownerDeviceId) return s.fail();
    causes.set(id, s.text(fields['receipt_id']));
  };
  for (const session of sessions) {
    const { fields } = session;
    const peer = by(all('hosted_network_peer'), 'peer_device_id', fields['peer_device_id']);
    const open = by(commands, 'command_id', fields['opening_command_id']);
    if (
      peer.fields['host_owner_device_id'] !== fields['host_owner_device_id'] ||
      !s.same(opening(session), opening(open))
    )
      return s.fail();
  }
  for (const { fields, fact } of all('hosted_import_recipient')) {
    const session = by(sessions, 'technical_session_id', fields['technical_session_id']);
    const binding = s.object(fact['binding']);
    if (
      session.fields['peer_device_id'] !== fields['device_id'] ||
      binding['technicalSessionId'] !== fields['technical_session_id'] ||
      binding['receiptId'] !== session.fact['receiptId'] ||
      binding['controllerSeat'] !== fields['tab_id']
    )
      return s.fail();
    matching({ fields, fact }, fact['registration']);
  }
  for (const command of commands) {
    const receipt = matching(command, command.fact['receipt']);
    if (receipt['operation'] !== command.fields['operation']) return s.fail();
    if (receipt['operation'] === 'OPEN') {
      by(sessions, 'opening_command_id', command.fields['command_id']);
      continue;
    }
    const result = s.object(receipt['request']);
    const request = by(requests, 'request_id', result['requestId']);
    if (
      command.fields['peer_device_id'] !== request.fields['peer_device_id'] ||
      result['submitCommandId'] !== request.fields['submit_command_id'] ||
      !s.same(result['batch'], request.fact['batch'])
    )
      return s.fail();
    if (receipt['operation'] === 'CANCEL') {
      if (!s.same(result, request.fact)) return s.fail();
      matching(command, result['closureOrNull']);
    } else if (
      receipt['operation'] !== 'SUBMIT' ||
      result['submitCommandId'] !== command.fields['command_id'] ||
      result['submitReceiptId'] !== command.fields['receipt_id'] ||
      !s.same(result, { ...request.fact, requestRevision: 0, closureOrNull: null })
    )
      return s.fail();
    addCause(command);
  }
  for (const { fields, fact } of requests) {
    const session = by(sessions, 'technical_session_id', fields['technical_session_id']);
    const submit = by(commands, 'command_id', fields['submit_command_id']);
    if (
      fields['peer_device_id'] !== session.fields['peer_device_id'] ||
      fields['request_id'] !== fact['requestId'] ||
      fact['technicalSessionId'] !== fields['technical_session_id'] ||
      submit.fields['operation'] !== 'SUBMIT' ||
      submit.fields['receipt_id'] !== fact['submitReceiptId'] ||
      fields['closed'] !== Number(fact['closureOrNull'] !== null)
    )
      return s.fail();
    if (fact['closureOrNull'] !== null) {
      const cancel = by(commands, 'command_id', s.object(fact['closureOrNull'])['commandId']);
      if (cancel.fields['operation'] !== 'CANCEL') return s.fail();
      matching(cancel, fact['closureOrNull']);
    }
  }
  for (const name of ['hosted_device_request_decision', 'hosted_device_request_lane_binding']) {
    for (const row of all(name)) {
      const request = by(requests, 'request_id', row.fields['request_id']);
      const receipt = matching(row, row.fact['receipt']);
      if (request.fields['peer_device_id'] !== row.fields['peer_device_id']) return s.fail();
      if (name === 'hosted_device_request_decision') {
        const result = matching(row, receipt['result']);
        if (
          result['requestRevision'] !== row.fields['request_revision'] ||
          result['campaignId'] !== scope.campaignId ||
          result['requestOwnerDeviceId'] !== row.fields['peer_device_id'] ||
          result['requestId'] !== row.fields['request_id']
        )
          return s.fail();
      } else if (row.fields['kind'] === 'SUBMITTED_BATCH') {
        // The current batch binds its lane in SUBMIT, with no second command or refresh.
        const submit = by(commands, 'command_id', request.fields['submit_command_id']);
        if (!s.same(receipt, submit.fact['receipt'])) return s.fail();
        continue;
      } else if (row.fields['kind'] === 'BIND_LANE') {
        const { binding } = validatePeerLaneBindingReceipt(receipt);
        const batch = s.object(request.fact['batch']);
        if (
          Object.hasOwn(batch, 'localControllerSeatId') ||
          binding.campaignId !== scope.campaignId ||
          binding.requestOwnerDeviceId !== row.fields['peer_device_id'] ||
          binding.requestId !== row.fields['request_id'] ||
          binding.technicalSessionId !== request.fields['technical_session_id'] ||
          binding.submitCommandId !== request.fields['submit_command_id'] ||
          binding.batchSha256 !== batch['batchSha256']
        )
          return s.fail();
      } else return s.fail();
      addCause(row);
    }
  }
  for (const event of queue) {
    if (event.fields['kind'] !== 'REQUEST_REFRESH') continue;
    const { id, receipt } = refreshIdentity(event, scope);
    if (causes.get(id) !== receipt) return s.fail();
    causes.delete(id);
  }
  // SUBMIT, CANCEL and legacy BIND_LANE can predate the first GM view.
  // Decisions require that view and always append their own refresh.
  for (const { fields } of all('hosted_device_request_decision'))
    if (causes.has(s.text(fields['command_id']))) return s.fail();
}

function verifyReview(
  batch: CheckedFact,
  request: CheckedFact,
  head: CheckedFact,
  identities: CheckedFact[],
) {
  const submitted = s.object(request.fact['batch']);
  const candidates = submitted['candidates'];
  const opened = admissionReviewStateValue(batch.fact['initialState']);
  const current = admissionReviewStateValue(head.fact);
  const receipt = s.object(batch.fact['receipt']);
  if (
    !Array.isArray(candidates) ||
    candidates.length !== opened.copies.length ||
    current.copies.length !== opened.copies.length ||
    current.admissionBatchId !== batch.fields['admission_batch_id'] ||
    opened.admissionBatchId !== current.admissionBatchId ||
    opened.requestId !== request.fields['request_id'] ||
    current.requestId !== opened.requestId ||
    opened.reviewRevision !== 0 ||
    receipt['campaignId'] !== batch.fields['campaign_id'] ||
    receipt['admissionBatchId'] !== current.admissionBatchId ||
    receipt['requestId'] !== current.requestId ||
    receipt['requestOwnerDeviceId'] !== request.fields['peer_device_id']
  )
    return s.fail();
  const expected = new Map<string, Fields>();
  const reserve = (identityId: string, kind: string, reviewCopyIdOrNull: string | null) => {
    if (expected.has(identityId)) return s.fail();
    expected.set(identityId, {
      admissionBatchId: current.admissionBatchId,
      identityId,
      kind,
      reviewCopyIdOrNull,
    });
  };
  const reviewed = current.copies.map((copy, i) => {
    const original = opened.copies[i]!;
    const descriptor = s.object(s.object(candidates[i])['descriptor']);
    const { reviewCopyId, sourceUuid, sourceSnapshotId, snapshotChecksum } = copy;
    if (
      reviewCopyId !== original.reviewCopyId ||
      sourceUuid !== original.sourceUuid ||
      sourceSnapshotId !== original.sourceSnapshotId ||
      snapshotChecksum !== original.snapshotChecksum ||
      sourceUuid !== descriptor['sourceUuid'] ||
      sourceSnapshotId !== descriptor['sourceSnapshotId'] ||
      snapshotChecksum !== descriptor['sourceChecksum']
    )
      return s.fail();
    reserve(reviewCopyId, 'REVIEW_COPY', null);
    for (const item of copy.reviewItemIdentities)
      reserve(item.reviewItemId, 'REVIEW_ITEM', reviewCopyId);
    return { reviewCopyId, sourceUuid, sourceSnapshotId, snapshotChecksum };
  });
  for (const id of current.groupDraftIds) reserve(id, 'GROUP_DRAFT', null);
  if (!s.same(receipt['reviewCopies'], reviewed)) return s.fail();
  for (const item of identities) {
    const id = s.text(item.fields['identity_id']);
    const original = expected.get(id) ?? s.fail();
    if (original['kind'] !== item.fields['kind'] || !s.same(original, item.fact)) return s.fail();
    expected.delete(id);
  }
  if (expected.size) return s.fail();
  return current;
}

function verifyBinding(row: CheckedFact, binding: Fields) {
  if (
    row.fields['campaign_character_id'] !== binding['campaignCharacterId'] ||
    row.fields['owner_device_id'] !== binding['deviceId'] ||
    row.fields['local_controller_seat_id'] !== binding['localControllerSeatId'] ||
    row.fields['input_lane_id'] !== binding['inputLaneId']
  )
    return s.fail();
}

function verifyAdmissions(all: Facts) {
  const batches = all('campaign_admission_batch');
  const transitions = all('campaign_admission_checkpoint_event');
  const copies = all('campaign_admission_copy');
  for (const family of [
    'campaign_admission_event',
    'campaign_admission_head',
    'campaign_admission_identity',
    'campaign_admission_gm_decision',
    'campaign_admission_player_decision',
    'campaign_admission_checkpoint_event',
    'campaign_admission_copy',
    'campaign_admission_group',
    'campaign_admission_controller',
  ]) {
    for (const row of all(family))
      by(batches, 'admission_batch_id', row.fields['admission_batch_id']);
  }
  for (const item of all('campaign_admission_inventory'))
    by(copies, 'campaign_character_id', item.fields['campaign_character_id']);
  for (const batch of batches) {
    const id = batch.fields['admission_batch_id'];
    const scope = (name: string) => all(name).filter((r) => r.fields['admission_batch_id'] === id);
    const head = one(scope('campaign_admission_head'));
    const req = by(all('hosted_device_request'), 'request_id', batch.fields['request_id']);
    const receipt = s.object(batch.fact['receipt']);
    if (
      s.object(req.fact['batch'])['batchSha256'] !== batch.fact['submittedBatchSha256'] ||
      receipt['commandId'] !== batch.fields['open_command_id'] ||
      receipt['receiptId'] !== batch.fields['open_receipt_id']
    )
      return s.fail();
    const review = verifyReview(batch, req, head, scope('campaign_admission_identity'));
    let state = digest(s.object(batch.fact['initialState']));
    let command = receipt['commandId'];
    const edits = scope('campaign_admission_event').sort(
      (a, b) => s.integer(a.fields['event_index']) - s.integer(b.fields['event_index']),
    );
    for (const [index, { fields, fact }] of edits.entries()) {
      const mutation = admissionReviewMutationValue(fact['mutation']);
      if (
        fields['event_index'] !== index + 1 ||
        fact['reviewRevision'] !== index + 1 ||
        mutation.kind !== fields['kind'] ||
        fact['beforeStateSha256'] !== state ||
        fact['receiptId'] !== fields['receipt_id'] ||
        s.object(fact['request'])['commandId'] !== fields['command_id']
      )
        return s.fail();
      state = s.hash(fact['afterStateSha256']);
      command = fields['command_id'];
    }
    if (
      head.fields['event_index'] !== edits.length ||
      review.reviewRevision !== edits.length ||
      head.fields['head_command_id'] !== command ||
      head.fields['record_sha256'] !== state
    )
      return s.fail();
    const decisions = scope('campaign_admission_gm_decision');
    const players = scope('campaign_admission_player_decision');
    const copies = scope('campaign_admission_copy');
    const changes = scope('campaign_admission_checkpoint_event');
    const controllers = scope('campaign_admission_controller');
    const groups = scope('campaign_admission_group');
    if (!players.length && (controllers.length || groups.length)) return s.fail();
    if (!decisions.length) {
      if (
        head.fields['terminal_command_id'] !== null ||
        head.fields['terminal_record_sha256'] !== null ||
        players.length ||
        changes.length ||
        copies.length
      )
        return s.fail();
      continue;
    }
    const gm = one(decisions);
    const result = matching(gm, gm.fact['receipt']);
    const request = admissionGmDecisionRequestValue(gm.fact['request']);
    const published = gm.fact['copies'];
    const accepted = gm.fields['decision'] === 'ACCEPT';
    if (
      head.fields['terminal_command_id'] !== gm.fields['command_id'] ||
      head.fields['terminal_record_sha256'] !== gm.fields['record_sha256'] ||
      gm.fact['reviewStateSha256'] !== state ||
      request.campaignId !== batch.fields['campaign_id'] ||
      request.admissionBatchId !== id ||
      request.decision !== gm.fields['decision'] ||
      request.commandId !== gm.fields['command_id'] ||
      request.reviewRevision !== review.reviewRevision ||
      result['requestOwnerDeviceId'] !== receipt['requestOwnerDeviceId'] ||
      result['requestId'] !== review.requestId ||
      result['decision'] !== request.decision ||
      result['reviewRevision'] !== review.reviewRevision ||
      result['campaignId'] !== request.campaignId ||
      result['admissionBatchId'] !== id ||
      players.length !== Number(gm.fields['player_command_id'] !== null) ||
      players.length !== Number(gm.fields['player_record_sha256'] !== null) ||
      changes.length !== Number(accepted) + players.length ||
      !Array.isArray(published) ||
      published.length !== copies.length ||
      accepted !== copies.length > 0
    )
      return s.fail();
    if (!accepted) {
      if (
        players.length ||
        gm.fact['proposalOrNull'] !== null ||
        result['proposalChecksumOrNull'] !== null ||
        !s.same(result['campaignCharacterIds'], [])
      )
        return s.fail();
      continue;
    }
    const proposal = admissionProposalValue(gm.fact['proposalOrNull']);
    const { proposalChecksum, ...proposalBody } = proposal;
    if (
      digest(proposalBody) !== proposalChecksum ||
      proposal.campaignId !== request.campaignId ||
      proposal.admissionBatchId !== id ||
      proposal.reviewRevision !== review.reviewRevision ||
      proposal.ownerProvenance.requestId !== review.requestId ||
      proposal.ownerProvenance.requestOwnerDeviceId !== receipt['requestOwnerDeviceId'] ||
      proposal.fullCampaignCopyDiffs.length !== copies.length ||
      copies.length !== review.copies.length ||
      proposalChecksum !== result['proposalChecksumOrNull'] ||
      proposal.proposalRevision !== result['proposalRevisionOrNull'] ||
      !s.same(
        result['campaignCharacterIds'],
        proposal.fullCampaignCopyDiffs.map((c) => c.campaignCharacterIdOrNull),
      )
    )
      return s.fail();
    {
      const change = by(transitions, 'command_id', gm.fields['command_id']);
      if (
        change.fields['kind'] !== 'GM_ACCEPT' ||
        change.fields['admission_batch_id'] !== id ||
        change.fact['receiptId'] !== gm.fields['receipt_id']
      )
        return s.fail();
    }
    for (const [index, value] of (published as unknown[]).entries()) {
      const copy = s.object(value);
      const character = copy['campaignCharacterId'];
      const row = by(copies, 'campaign_character_id', character);
      const diff = proposal.fullCampaignCopyDiffs[index]!;
      const source = review.copies[index]!;
      if (
        character !== diff.campaignCharacterIdOrNull ||
        diff.reviewCopyIdOrNull !== source.reviewCopyId ||
        diff.sourceUuid !== source.sourceUuid ||
        diff.sourceSnapshotChecksum !== source.snapshotChecksum ||
        copy['reviewCopyId'] !== source.reviewCopyId ||
        copy['sourceUuid'] !== source.sourceUuid ||
        row.fields['review_copy_id'] !== source.reviewCopyId ||
        row.fields['source_uuid'] !== source.sourceUuid ||
        copy['sourceSnapshotId'] !== source.sourceSnapshotId ||
        copy['sourceSnapshotChecksum'] !== source.snapshotChecksum ||
        copy['proposalChecksum'] !== proposalChecksum ||
        copy['ownerDeviceId'] !== receipt['requestOwnerDeviceId'] ||
        !s.same(copy['sheet'], diff.afterSheet)
      )
        return s.fail();
      const items = copy['inventoryInstances'];
      const instances = all('campaign_admission_inventory').filter(
        (r) => r.fields['campaign_character_id'] === character,
      );
      if (!s.same(copy, row.fact) || !Array.isArray(items) || items.length !== instances.length)
        return s.fail();
      if (instances.length !== diff.afterSheet.inventoryReview.entries.length) return s.fail();
      for (const [i, item] of (items as unknown[]).entries()) {
        const instance = s.object(item);
        const saved = by(instances, 'instance_id', instance['instanceId']);
        const reviewItem = diff.afterSheet.inventoryReview.entries[i]!;
        const profile =
          instance['weaponProfileOrNull'] === null
            ? null
            : s.object(instance['weaponProfileOrNull']);
        if (
          !s.same(saved.fact, item) ||
          saved.fields['review_item_id'] !== reviewItem.reviewItemId ||
          instance['reviewItemId'] !== reviewItem.reviewItemId ||
          saved.fields['profile_id'] !== (profile?.['profileId'] ?? null) ||
          !s.same(profile?.['profile'] ?? null, reviewItem.weaponProfileOrNull)
        )
          return s.fail();
      }
    }
    for (const player of players) {
      const answer = matching(player, player.fact['receipt']);
      const decision = admissionPlayerDecisionRequestValue(player.fact['request']);
      const accepts = decision.decision === 'ACCEPT';
      const created = player.fact['createdGroups'];
      const outcomes = answer['copies'];
      const bindings = decision.controllerPreparationOrNull?.controllerBindings ?? [];
      const change = by(changes, 'command_id', player.fields['command_id']);
      if (
        decision.commandId !== player.fields['command_id'] ||
        decision.decision !== player.fields['decision'] ||
        decision.campaignId !== proposal.campaignId ||
        decision.admissionBatchId !== id ||
        decision.proposalRevision !== proposal.proposalRevision ||
        decision.proposalChecksum !== proposalChecksum ||
        answer['proposalChecksum'] !== proposalChecksum ||
        answer['decision'] !== decision.decision ||
        answer['campaignId'] !== proposal.campaignId ||
        answer['admissionBatchId'] !== id ||
        change.fields['kind'] !== (accepts ? 'PLAYER_ACCEPT' : 'PLAYER_DECLINE') ||
        change.fields['state_revision'] !== s.increment(decision.expectedCampaignRevision) ||
        change.fields['state_revision'] !== answer['campaignRevision'] ||
        !Array.isArray(outcomes) ||
        outcomes.length !== copies.length ||
        !Array.isArray(created) ||
        created.length !== groups.length ||
        bindings.length !== (accepts ? copies.length : 0) ||
        controllers.length !== bindings.length ||
        gm.fields['player_command_id'] !== player.fields['command_id'] ||
        gm.fields['player_record_sha256'] !== player.fields['record_sha256'] ||
        change.fact['receiptId'] !== player.fields['receipt_id']
      )
        return s.fail();
      for (const item of created as unknown[]) {
        const group = s.object(item);
        const row = by(groups, 'group_id', group['groupId']);
        if (
          !s.same(group, row.fact) ||
          group['admissionBatchId'] !== id ||
          row.fields['origin'] !== group['origin'] ||
          row.fields['group_draft_id'] !== group['groupDraftIdOrNull']
        )
          return s.fail();
      }
      for (const [i, outcome] of (outcomes as unknown[]).entries()) {
        const controller = bindings[i] ?? null;
        const diff = proposal.fullCampaignCopyDiffs[i]!;
        const copy = s.object(outcome);
        if (
          copy['campaignCharacterId'] !== diff.campaignCharacterIdOrNull ||
          copy['occupiesCampaignPlace'] !== accepts ||
          copy['lifecycleState'] !==
            (!accepts ? 'DECLINED' : diff.blockers.length ? 'PROPOSED' : 'ACTIVE') ||
          !s.same(copy['controllerBindingOrNull'], controller)
        )
          return s.fail();
        if (!controller) continue;
        const row = by(controllers, 'campaign_character_id', copy['campaignCharacterId']);
        verifyBinding(row, s.object(controller));
        if (
          !s.same(row.fact, {
            schemaVersion: 1,
            campaignId: proposal.campaignId,
            admissionBatchId: id,
            playerCommandId: decision.commandId,
            binding: controller,
          })
        )
          return s.fail();
      }
    }
  }
}

function verifyImports(all: Facts) {
  const commits = chain(
    all('gm_import_event'),
    all('gm_import_head'),
    'revision',
    'previousSha256',
  ).filter((r) => s.object(r.fact['operation'])['kind'] === 'COMMIT');
  const candidates = all('gm_import_candidate');
  const events = chain(
    all('master_admission_event'),
    all('master_admission_head'),
    'sequence',
    'previousSha256',
  );
  const links = all('gm_import_link');
  if (commits.length !== candidates.length || links.length !== candidates.length) return s.fail();
  for (const event of all('gm_import_link_event'))
    by(candidates, 'candidate_id', event.fields['candidate_id']);
  for (const { fields, fact } of candidates) {
    const id = fields['candidate_id'];
    const commit = by(commits, 'request_id', fields['command_id']);
    const result = matching({ fields, fact }, s.object(commit.fact['cursor'])['receipt']);
    const operation = s.object(commit.fact['operation']);
    if (
      result['candidateId'] !== id ||
      result['importId'] !== fields['import_id'] ||
      result['sourceUuid'] !== fields['source_uuid'] ||
      operation['sourceUuid'] !== fields['source_uuid'] ||
      result['status'] !== 'PENDING_OWNER_LINK' ||
      result['documentChecksum'] !== operation['documentChecksum'] ||
      operation['fileSha256'] !== fact['fileSha256']
    )
      return s.fail();
    const link = by(links, 'candidate_id', id);
    const stream = all('gm_import_link_event')
      .filter((e) => e.fields['candidate_id'] === id)
      .sort((a, b) => s.integer(a.fields['revision']) - s.integer(b.fields['revision']));
    let previous: string | null = null;
    let offer: CheckedFact | null = null;
    let challenge: CheckedFact | null = null;
    let proof = false;
    let status = 'WAITING';
    for (const [index, event] of stream.entries()) {
      if (
        event.fact['previousSha256'] !== previous ||
        event.fields['revision'] !== index + 1 ||
        (status !== 'WAITING' && status !== 'OFFERED')
      )
        return s.fail();
      const action = s.object(event.fact['action']);
      previous = s.hash(event.fields['record_sha256']);
      switch (action['kind']) {
        case 'CHALLENGE': {
          const value = s.object(action['challenge']);
          const descriptor = s.object(value['descriptor']);
          if (
            proof ||
            value['candidateId'] !== id ||
            value['challengeId'] !== event.fields['challenge_id'] ||
            value['campaignId'] !== fields['campaign_id'] ||
            descriptor['exportChecksum'] !== result['documentChecksum'] ||
            descriptor['exportBytesSha256'] !== fact['fileSha256'] ||
            descriptor['sourceUuid'] !== fields['source_uuid']
          )
            return s.fail();
          challenge = event;
          break;
        }
        case 'PROOF': {
          const confirmation = s.object(action['confirmation']);
          if (
            !challenge ||
            proof ||
            confirmation['challengeId'] !== challenge.fields['challenge_id'] ||
            confirmation['commandId'] !== event.fields['command_id']
          )
            return s.fail();
          proof = true;
          break;
        }
        case 'OFFER':
          if (!proof || offer || action['offerId'] !== event.fields['offer_id']) return s.fail();
          offer = event;
          status = 'OFFERED';
          break;
        case 'REVOKE':
          if (!offer || action['offerId'] !== offer.fields['offer_id']) return s.fail();
          offer = null;
          status = 'WAITING';
          break;
        case 'CLOSE':
          if (proof || offer) return s.fail();
          status = 'CLOSED';
          break;
        case 'DECIDE': {
          const r = s.object(action['receipt']);
          if (
            !offer ||
            r['offerId'] !== offer.fields['offer_id'] ||
            r['offerRevision'] !== offer.fields['revision'] ||
            r['candidateId'] !== id ||
            r['requestSha256'] !== event.fact['requestSha256'] ||
            r['commandId'] !== event.fields['command_id'] ||
            r['ownerClaimReceiptId'] !== event.fields['receipt_id'] ||
            r['ownerClaimReceiptId'] !== link.fields['owner_claim_receipt_id'] ||
            r['admissionBatchId'] !== link.fields['admission_batch_id'] ||
            r['campaignCharacterId'] !== link.fields['campaign_character_id']
          )
            return s.fail();
          status = s.text(r['decision']);
          if (status === 'CLAIM') {
            const claim = by(events, 'command_id', r['commandId']);
            if (
              claim.fields['receipt_id'] !== r['ownerClaimReceiptId'] ||
              s.object(claim.fact['operation'])['kind'] !== 'CLAIM'
            )
              return s.fail();
          } else if (status !== 'DECLINE') return s.fail();
          break;
        }
        default:
          return s.fail();
      }
    }
    if (
      link.fields['digest'] !== previous ||
      link.fields['reserved_source_uuid'] !==
        (status === 'DECLINE' || status === 'CLOSED' ? null : fields['source_uuid']) ||
      (link.fields['owner_claim_receipt_id'] !== null) !==
        (status === 'CLAIM' || status === 'DECLINE') ||
      (link.fields['campaign_character_id'] !== null) !== (status === 'CLAIM') ||
      (link.fields['admission_batch_id'] !== null) !== (status === 'CLAIM') ||
      link.fields['revision'] !== stream.length ||
      link.fields['status'] !== status
    )
      return s.fail();
  }
  const allocations = new Map<string, number>();
  for (const { fields, fact } of events) {
    const link = by(links, 'candidate_id', fields['candidate_id']);
    const ids = fact['allocated'];
    const operation = s.object(fact['operation']);
    const writesCheckpoint =
      operation['kind'] !== 'GM' ||
      ['ACCEPT', 'REJECT'].includes(s.text(s.object(operation['operation'])['kind']));
    if (
      writesCheckpoint !== (fields['checkpoint_revision'] !== null) ||
      link.fields['status'] !== 'CLAIM' ||
      link.fields['admission_batch_id'] !== fields['admission_batch_id'] ||
      link.fields['campaign_character_id'] !== fact['campaignCharacterId'] ||
      link.fields['owner_claim_receipt_id'] !== fact['ownerClaimReceiptId'] ||
      !Array.isArray(ids)
    )
      return s.fail();
    for (const id of ids as unknown[]) {
      if (allocations.has(s.text(id))) return s.fail();
      allocations.set(s.text(id), s.integer(fields['sequence']));
    }
  }
  for (const { fields } of all('master_admission_identity')) {
    const id = s.text(fields['identity_id']);
    if (allocations.get(id) !== fields['sequence'] || !allocations.delete(id)) return s.fail();
  }
  if (allocations.size) return s.fail();
  for (const { fields } of all('master_admission_controller')) {
    const event = by(events, 'sequence', fields['sequence']);
    if (
      event.fact['campaignCharacterId'] !== fields['campaign_character_id'] ||
      s.object(event.fact['operation'])['kind'] !== 'PLAYER'
    )
      return s.fail();
  }
}

// No ordering across independent journals is inferred here. Only transitions
// that actually wrote a root own a campaign state revision.
function verifyRoot(campaignId: string, all: Facts, checkpoint: CampaignCheckpoint) {
  const snapshot = s.object(JSON.parse(checkpoint.snapshotJson) as unknown, [
    'campaign',
    'campaignCharacterCopies',
  ]);
  const campaign = s.object(snapshot['campaign'], ['campaignId', 'lifecycleState', 'payloadJson']);
  const payload = s.parseCanonicalObject(s.text(campaign['payloadJson']));
  // The cover is embedded in the root and must pass the same byte checks as the original draft.
  const cover = s.object(payload['metadata'], ['title', 'description', 'art'])['art'];
  if (cover !== null) {
    const art = s.object(cover, ['kind', 'mediaType', 'bytesBase64']);
    const encoded = s.text(art['bytesBase64']);
    if (art['kind'] !== 'local-file' || encoded.length > 4 * Math.ceil(LOCAL_IMAGE_MAX_BYTES / 3))
      return s.fail();
    const bytes = Buffer.from(encoded, 'base64');
    const mediaType = localImageMediaType(bytes);
    if (
      !mediaType ||
      mediaType !== art['mediaType'] ||
      bytes.length > LOCAL_IMAGE_MAX_BYTES ||
      bytes.toString('base64') !== encoded
    )
      return s.fail();
  }
  const birth = one(all('campaign_creation_command'));
  const receipt = s.parseCanonicalObject(s.text(birth.fields['receipt_json']));
  const initial = s.object(receipt['result']);
  const scenes = all('campaign_peace_scene');
  const finish = all('campaign_finish');
  const terminal = campaign['lifecycleState'] === 'IMMUTABLE_ARCHIVE';
  if (
    checkpoint.campaignId !== campaignId ||
    campaign['campaignId'] !== campaignId ||
    payload['campaignId'] !== campaignId ||
    payload['creationCommandId'] !== birth.fields['command_id'] ||
    payload['creationReceiptId'] !== birth.fields['receipt_id'] ||
    payload['baselineVersion'] !== initial['baselineVersion'] ||
    payload['createdAt'] !== initial['createdAt'] ||
    finish.length !== Number(terminal) ||
    scenes.length !== Number(Object.hasOwn(payload, 'peaceScene')) ||
    (scenes.length && !s.same(one(scenes).fact, payload['peaceScene']))
  )
    return s.fail();

  const revisions = new Set<number>();
  const note = (raw: unknown, after?: unknown) => {
    const revision = s.integer(raw);
    if (
      !revision ||
      revisions.has(revision) ||
      revision > checkpoint.stateRevision ||
      (revision === checkpoint.stateRevision &&
        after !== undefined &&
        digest(checkpoint) !== s.hash(after))
    )
      return s.fail();
    revisions.add(revision);
    return revision;
  };
  for (const e of [
    ...all('campaign_admission_checkpoint_event'),
    ...all('campaign_lifecycle_event'),
  ])
    note(e.fields['state_revision'], e.fact['afterCheckpointSha256']);
  for (const e of all('master_admission_event')) {
    if (
      e.fields['checkpoint_revision'] !== null &&
      note(e.fields['checkpoint_revision']) !== s.increment(s.integer(e.fact['observedRevision']))
    )
      return s.fail();
  }
  for (const e of all('campaign_lobby_event')) {
    if (s.integer(e.fact['campaignRevision']) > checkpoint.stateRevision) return s.fail();
    if (e.fields['kind'] !== 'START') continue;
    const r = s.object(e.fact['receipt']);
    const revision = note(r['campaignRevision']);
    if (
      revision !== s.increment(s.integer(e.fact['campaignRevision'])) ||
      (revision === checkpoint.stateRevision &&
        r['checkpointSha256'] !== s.sha(checkpoint.snapshotJson))
    )
      return s.fail();
  }
  for (const e of all('npc_operation')) {
    if (e.fact['versionOrNull'] === null) continue;
    note(e.fact['afterRevision'], e.fact['afterDigest']);
  }
  if (terminal) {
    const e = one(finish);
    const r = s.object(e.fact['receipt']);
    if (
      note(r['campaignRevision'], e.fact['afterCheckpointSha256']) !== checkpoint.stateRevision ||
      r['finalCheckpointHash'] !== s.sha(checkpoint.snapshotJson)
    )
      return s.fail();
  }
  if (revisions.size !== checkpoint.stateRevision) return s.fail();

  const copies = snapshot['campaignCharacterCopies'];
  if (!Array.isArray(copies)) return s.fail();
  const byId = new Map<string, Fields>();
  for (const value of copies as unknown[]) {
    const row = s.object(value, [
      'campaignCharacterId',
      'sourceUuid',
      'lifecycleState',
      'payloadJson',
    ]);
    const data = s.parseCanonicalObject(s.text(row['payloadJson']));
    const id = s.text(row['campaignCharacterId']);
    if (
      byId.has(id) ||
      id !== data['campaignCharacterId'] ||
      row['sourceUuid'] !== data['sourceUuid'] ||
      data['campaignId'] !== campaignId
    )
      return s.fail();
    const admission = data['admission'] == null ? null : s.object(data['admission']);
    const rejected =
      data['gmDecision'] != null && s.object(data['gmDecision'])['decision'] === 'REJECT';
    const state = admission?.['lifecycleState'] ?? (rejected ? 'DECLINED' : 'PROPOSED');
    if (row['lifecycleState'] !== (terminal && state === 'ACTIVE' ? 'ARCHIVED' : state))
      return s.fail();
    byId.set(id, data);
  }
  for (const copy of all('campaign_admission_copy')) {
    const id = s.text(copy.fields['campaign_character_id']);
    const observed = byId.get(id) ?? s.fail();
    const decision = all('campaign_admission_player_decision').find(
      (e) => e.fields['admission_batch_id'] === copy.fields['admission_batch_id'],
    );
    if (decision) {
      const results = s.object(decision.fact['receipt'])['copies'];
      if (!Array.isArray(results)) return s.fail();
      const result =
        (results as unknown[])
          .map((v) => s.object(v))
          .find((v) => v['campaignCharacterId'] === id) ?? s.fail();
      if (
        !s.same(observed, {
          ...copy.fact,
          admission: { ...result, playerCommandId: decision.fields['command_id'] },
        })
      )
        return s.fail();
    } else if (!s.same(observed, copy.fact)) return s.fail();
    byId.delete(id);
  }
  const master = all('master_admission_event');
  for (const claim of master.filter((e) => s.object(e.fact['operation'])['kind'] === 'CLAIM')) {
    const id = s.text(claim.fact['campaignCharacterId']);
    const data = byId.get(id) ?? s.fail();
    const owner = s.object(data['ownerProvenance']);
    const batch = claim.fields['admission_batch_id'];
    const events = master.filter((e) => e.fields['admission_batch_id'] === batch);
    const player = events.find((e) => s.object(e.fact['operation'])['kind'] === 'PLAYER');
    if (
      data['admissionBatchId'] !== batch ||
      owner['ownerClaimReceiptId'] !== claim.fields['receipt_id'] ||
      owner['candidateId'] !== claim.fields['candidate_id'] ||
      (data['admission'] !== null) !== !!player
    )
      return s.fail();
    if (data['gmDecision'] !== null) {
      const gm = s.object(data['gmDecision']);
      const event = by(events, 'receipt_id', gm['receiptId']);
      const op = s.object(s.object(event.fact['operation'])['operation']);
      if (
        op['kind'] !== gm['decision'] ||
        (op['kind'] === 'ACCEPT' && op['previewChecksum'] !== data['proposalChecksum'])
      )
        return s.fail();
    }
    if (player) verifyImportedResult(all, player, data, initial, snapshot);
    byId.delete(id);
  }
  if (byId.size) return s.fail();
}

// MASTER_IMPORT stores its player result in the admitted copy. The receipt
// also depends on seats and capacity at that revision, before later admissions.
function verifyImportedResult(
  all: Facts,
  event: CheckedFact,
  copy: Fields,
  initial: Fields,
  snapshot: Fields,
) {
  const op = s.object(event.fact['operation']);
  const decision = importedAdmissionDecisionValue(op['decision']);
  const evaluatedCampaignRevision = s.integer(event.fact['observedRevision']);
  const { playerCommandId, ...result } = s.object(copy['admission']);
  const accepted = decision.decision === 'ACCEPT';
  const controllers = all('master_admission_controller').filter(
    (c) => c.fields['sequence'] === event.fields['sequence'],
  );
  if (
    controllers.length !== Number(accepted) ||
    result['campaignCharacterId'] !== copy['campaignCharacterId']
  )
    return s.fail();
  if (accepted) verifyBinding(one(controllers), s.object(result['controllerBindingOrNull']));
  if (
    playerCommandId !== decision.commandId ||
    decision.commandId !== event.fields['command_id'] ||
    decision.proposalChecksum !== copy['proposalChecksum'] ||
    decision.expectedCampaignRevision !== evaluatedCampaignRevision ||
    decision.admissionBatchId !== event.fields['admission_batch_id'] ||
    decision.ownerClaimReceiptId !== event.fact['ownerClaimReceiptId']
  )
    return s.fail();
  let activePlayerCapacity = s.integer(initial['activePlayerCapacity']);
  const capacityEvents = all('campaign_lifecycle_event')
    .filter(
      (e) =>
        e.fields['kind'] === 'CAPACITY' &&
        s.integer(e.fields['state_revision']) <= evaluatedCampaignRevision,
    )
    .sort((a, b) => s.integer(a.fields['state_revision']) - s.integer(b.fields['state_revision']));
  for (const e of capacityEvents)
    activePlayerCapacity = s.integer(s.object(e.fact['request'])['newCapacity']);
  const prior = new Set(
    [
      ...all('campaign_admission_checkpoint_event').filter(
        (e) =>
          e.fields['kind'] === 'PLAYER_ACCEPT' &&
          s.integer(e.fields['state_revision']) <= evaluatedCampaignRevision,
      ),
      ...all('master_admission_event').filter(
        (e) =>
          s.object(e.fact['operation'])['kind'] === 'PLAYER' &&
          s.integer(e.fields['checkpoint_revision']) <= evaluatedCampaignRevision,
      ),
    ].map((e) => s.text(e.fields['command_id'])),
  );
  let occupiedCampaignPlaceCount = 0,
    activePcCount = 0;
  for (const row of snapshot['campaignCharacterCopies'] as unknown[]) {
    const data = s.parseCanonicalObject(s.text(s.object(row)['payloadJson']));
    if (data['admission'] == null) continue;
    const admission = s.object(data['admission']);
    if (!prior.has(s.text(admission['playerCommandId']))) continue;
    if (admission['occupiesCampaignPlace']) occupiedCampaignPlaceCount++;
    if (admission['lifecycleState'] === 'ACTIVE') activePcCount++;
  }
  importedPlayerDecisionReceiptValue({
    ...decision,
    receiptId: event.fields['receipt_id'],
    timestamp: event.fact['timestamp'],
    requestSha256: op['requestSha256'],
    workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
    capacityProofOrNull: accepted
      ? {
          activePlayerCapacity,
          occupiedCampaignPlaceCount,
          activePcCount,
          candidateCount: 1,
          fitsCurrentCapacity: occupiedCampaignPlaceCount < activePlayerCapacity,
          evaluatedCampaignRevision,
        }
      : null,
    controllerProofOrNull: accepted
      ? {
          ownerProvenance: copy['ownerProvenance'],
          controllerBindings: [result['controllerBindingOrNull']],
          valid: true,
          evaluatedCampaignRevision,
        }
      : null,
    campaignRevision: event.fields['checkpoint_revision'],
    copies: [result],
  });
  if (
    Object.hasOwn(event.fact, 'localRosterSha256') &&
    event.fact['localRosterSha256'] !==
      digest({ sheet: copy['sheet'], lifecycleState: result['lifecycleState'] })
  )
    return s.fail();
}
