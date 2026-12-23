import { admissionCodecReaders } from './campaign-admission-codec.js';
import { reconnectFingerprint } from './reconnect-fingerprint.js';
import { wireCodecPrimitives } from './wire-codec.js';
import type { JsonObject, WorkflowCommandCapabilityId } from './wire-protocol.js';
import {
  bindingChecksum,
  hostBindingRowsValue,
  type HostBindingContinuation,
  type HostBindingRow,
} from './host-owner-binding.js';
export {
  HOST_OWNER_BIND_FINALS,
  hostOwnerBindPayloadValue,
  hostBindingReceiptValue,
} from './host-owner-binding.js';
export type {
  HostBindingFinal,
  HostBindingRow,
  HostBindingContinuation,
  HostOwnerBindPayload,
  HostBindingReceipt,
} from './host-owner-binding.js';

export const HOST_OWNER_PROFILE_CREATE = 'UI-CMD-LOCAL-OWNER-PROFILE-CREATE' as const;
export const HOST_SEAT_ACK = 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK' as const;

/** A correlation ID can be broadcast. Only the originating socket holds the art key. */
export function nativeGmArtRequestId(key: string): string {
  if (!/^[0-9a-f]{64}$/u.test(key)) throw new Error('Invalid native GM artwork key');
  return 'reconnect-' + reconnectFingerprint(['native-gm-campaign-art-v1', key]);
}

export interface HostSeatProfile extends JsonObject {
  readonly targetLocalOwnerId: string;
  readonly targetProfileLabel: string;
}
export interface HostSeatEntry extends HostSeatProfile {
  readonly localControllerSeatId: string;
  readonly ordinal: number;
}
export interface HostSeatApplicant extends HostSeatProfile {
  readonly requestId: string;
}
export interface HostSeatImportApplicant extends HostSeatProfile {
  readonly candidateId: string;
  readonly ownerClaimReceiptId: string;
}
export type HostSeatImportPhase = 'CLAIM' | 'ADMISSION' | 'GM_RETURN';
export type HostSeatRecipient =
  | { readonly kind: 'GM' }
  | ({ readonly kind: 'SELECTOR' } & HostSeatProfile)
  | ({ readonly kind: 'CANDIDATE' } & HostSeatProfile)
  | ({ readonly kind: 'PLAYER'; readonly localControllerSeatId: string } & HostSeatProfile);
export type HostSeatView = JsonObject & { readonly revision: number } & (
    | { readonly hostSeatView: 'WAITING' }
    | { readonly hostSeatView: 'GM_ONLY' }
    | { readonly hostSeatView: 'SWITCH' }
    | {
        readonly hostSeatView: 'MANAGE';
        readonly campaignId: string;
        readonly gmContextId: string;
        readonly seats: readonly HostSeatEntry[];
        readonly returnedProfiles?: readonly HostSeatProfile[];
        readonly continuations?: readonly HostBindingContinuation[];
      }
    | {
        readonly hostSeatView: 'SETUP';
        readonly profiles: readonly HostSeatProfile[];
        readonly selectedProfileOrNull: HostSeatProfile | null;
        readonly bindingExisting?: true;
      }
    | {
        readonly hostSeatView: 'BIND_SELECTOR';
        readonly selectorHandoffReceiptId: string;
        readonly profile: HostSeatProfile;
        readonly rows: readonly HostBindingRow[];
        readonly selectedSourceUuids: readonly string[];
      }
    | {
        readonly hostSeatView: 'BIND_CONFIRM';
        readonly profile: HostSeatProfile;
        readonly rows: readonly HostBindingRow[];
        readonly installationId: string;
        readonly deviceId: string;
        readonly selectorHandoffReceiptId: string;
        readonly signedReturnContext: string;
        readonly selectionRevision: number;
      }
    | {
        readonly hostSeatView: 'DEFERRED';
        readonly continuations: readonly HostBindingContinuation[];
      }
    | {
        readonly hostSeatView: 'ADMISSION';
        readonly profile: HostSeatProfile;
        readonly selectedSourceUuids: readonly string[];
      }
    | {
        readonly hostSeatView: 'ROSTER';
        readonly seats: readonly HostSeatEntry[];
        readonly activeSeatIdOrNull: string | null;
      }
    | {
        readonly hostSeatView: 'CURTAIN';
        readonly handoffId: string;
        readonly signedReturnContext: string;
        readonly target: HostSeatRecipient;
        readonly decision: HostSeatDecision;
        readonly bindingPhase?: 'SELECTOR' | 'TARGET' | 'GM_RETURN';
        readonly importPhase?: HostSeatImportPhase;
      }
    | {
        readonly hostSeatView: 'ACTIVE';
        readonly target: HostSeatRecipient;
        readonly receiptId: string;
        readonly contextId: string;
        readonly networkScopeIdOrNull: string | null;
        readonly importHandoffId?: string;
        readonly seats?: readonly HostSeatEntry[];
        readonly applicants?: readonly HostSeatApplicant[];
        readonly imports?: readonly HostSeatImportApplicant[];
        readonly selectedSourceUuids?: readonly string[];
        readonly terminalResultReadOnly?: true;
      }
  );
export type HostSeatDecision = 'ACTIVATE_TARGET' | 'RETURN_INITIATOR';
export type HostSeatControlV3Message = {
  readonly messageType: 'host.seat.control';
  readonly protocolVersion: 3;
  readonly requestId: string;
} & (
  | {
      readonly operation: 'RESUME';
      readonly deliveryKeyOrNull: string | null;
      readonly supportedWorkflowCommandIds: readonly WorkflowCommandCapabilityId[];
      readonly unacknowledgedCommandIds: readonly string[];
      readonly pendingImport?: { readonly commandId: string; readonly requestSha256: string };
    }
  | ({ readonly expectedProjectionRevision: number } & (
      | { readonly operation: 'ENTER_SETUP'; readonly deliveryKey: string }
      | { readonly operation: 'ENTER_BIND_SETUP'; readonly deliveryKey: string }
      | { readonly operation: 'RESUME_BINDING'; readonly pendingContinuationId: string }
      | {
          readonly operation: 'SELECT_BIND_FINALS';
          readonly selectedSourceUuids: readonly string[];
        }
      | { readonly operation: 'SELECT_PROFILE'; readonly targetLocalOwnerId: string }
      | { readonly operation: 'RESUME_PROFILE'; readonly targetLocalOwnerId: string }
      | { readonly operation: 'SELECT_SEAT'; readonly targetSeatId: string }
      | { readonly operation: 'SELECT_FINALS'; readonly selectedSourceUuids: readonly string[] }
      | { readonly operation: 'SELECT_APPLICANT'; readonly selectedRequestId: string }
      | { readonly operation: 'SELECT_IMPORT'; readonly ownerClaimReceiptId: string }
    ))
);
export interface HostSeatAckPayload extends JsonObject {
  readonly handoffId: string;
  readonly signedReturnContext: string;
  readonly decision: HostSeatDecision;
  readonly deliveryKey: string;
}
const { exact, integer, invalid, list, nullable, oneOf, text, unique, uuid, validated } =
  admissionCodecReaders;

function digest(value: unknown, path: string) {
  const key = text(value, path);
  return /^[0-9a-f]{64}$/u.test(key) ? key : invalid(path, '32-byte delivery key', null);
}
function profile(row: Record<string, unknown>, path: string) {
  uuid(row['targetLocalOwnerId'], path + '.targetLocalOwnerId');
  const label = text(row['targetProfileLabel'], path + '.targetProfileLabel');
  if (!label.trim()) invalid(path + '.targetProfileLabel', 'nonempty profile label', null);
}
function readProfile(v: unknown, path: string): HostSeatProfile {
  const r = exact(v, 'targetLocalOwnerId targetProfileLabel', path);
  profile(r, path);
  return validated(r);
}
function uuidSelection(v: unknown, path: string) {
  const ids = list(v, path).map((item) => uuid(item, path + '[]'));
  if (ids.length > 3) invalid(path, 'zero to three owned FINALs', null);
  unique(ids, path);
}
function bindingSelection(value: unknown, path: string) {
  const ids = list(value, path).map((item) => text(item, path + '[]'));
  if (ids.length > 3) invalid(path, 'zero to three selected FINALs', null);
  unique(ids, path);
  return ids;
}
function continuations(value: unknown, path: string) {
  const entries = list(value, path);
  if (!entries.length) invalid(path, 'pending owner continuation', null);
  const ids = entries.map((item) => {
    const row = exact(
      item,
      'targetLocalOwnerId targetProfileLabel pendingContinuationId',
      path + '[]',
    );
    profile(row, path + '[]');
    return uuid(row['pendingContinuationId'], path + '[].pendingContinuationId');
  });
  unique(ids, path);
}
function recipient(v: unknown, path: string) {
  const kind = oneOf(
    wireCodecPrimitives.record(v, path)['kind'],
    ['GM', 'CANDIDATE', 'PLAYER', 'SELECTOR'] as const,
    path + '.kind',
  );
  const row = exact(
    v,
    kind === 'GM'
      ? 'kind'
      : kind === 'CANDIDATE' || kind === 'SELECTOR'
        ? 'kind targetLocalOwnerId targetProfileLabel'
        : 'kind targetLocalOwnerId targetProfileLabel localControllerSeatId',
    path,
  );
  if (kind !== 'GM') profile(row, path);
  if (kind === 'PLAYER') uuid(row['localControllerSeatId'], path + '.localControllerSeatId');
  return kind;
}
function decision(value: unknown, path: string) {
  return oneOf(value, ['ACTIVATE_TARGET', 'RETURN_INITIATOR'] as const, path);
}
export function hostSeatControlValue(value: unknown): HostSeatControlV3Message {
  const p = '$.hostSeatControl';
  const operation = oneOf(
    wireCodecPrimitives.record(value, p)['operation'],
    [
      'RESUME',
      'ENTER_SETUP',
      'ENTER_BIND_SETUP',
      'RESUME_BINDING',
      'SELECT_BIND_FINALS',
      'SELECT_PROFILE',
      'RESUME_PROFILE',
      'SELECT_SEAT',
      'SELECT_FINALS',
      'SELECT_APPLICANT',
      'SELECT_IMPORT',
    ] as const,
    p + '.operation',
  );
  const pendingImport =
    operation === 'RESUME' && Object.hasOwn(wireCodecPrimitives.record(value, p), 'pendingImport');
  const fields = {
    RESUME:
      'deliveryKeyOrNull supportedWorkflowCommandIds unacknowledgedCommandIds' +
      (pendingImport ? ' pendingImport' : ''),
    ENTER_SETUP: 'deliveryKey',
    ENTER_BIND_SETUP: 'deliveryKey',
    RESUME_BINDING: 'pendingContinuationId',
    SELECT_BIND_FINALS: 'selectedSourceUuids',
    SELECT_PROFILE: 'targetLocalOwnerId',
    RESUME_PROFILE: 'targetLocalOwnerId',
    SELECT_SEAT: 'targetSeatId',
    SELECT_FINALS: 'selectedSourceUuids',
    SELECT_APPLICANT: 'selectedRequestId',
    SELECT_IMPORT: 'ownerClaimReceiptId',
  };
  const r = exact(
    value,
    'protocolVersion messageType requestId operation ' +
      (operation === 'RESUME' ? '' : 'expectedProjectionRevision ') +
      fields[operation],
    p,
  );
  if (r['protocolVersion'] !== 3 || r['messageType'] !== 'host.seat.control')
    invalid(p, 'host.seat.control version 3', null);
  text(r['requestId'], p + '.requestId');
  if (operation !== 'RESUME')
    integer(r['expectedProjectionRevision'], p + '.expectedProjectionRevision', 0);
  if (operation === 'RESUME') {
    nullable(r['deliveryKeyOrNull'], p + '.deliveryKeyOrNull', digest);
    if (pendingImport) {
      const request = exact(r['pendingImport'], 'commandId requestSha256', p + '.pendingImport');
      uuid(request['commandId'], p + '.pendingImport.commandId');
      digest(request['requestSha256'], p + '.pendingImport.requestSha256');
      if (r['deliveryKeyOrNull'] === null) invalid(p, 'import issuer delivery key', null);
      const ids = list(r['unacknowledgedCommandIds'], p + '.unacknowledgedCommandIds');
      if (ids.length !== 1 || ids[0] !== request['commandId'])
        invalid(p, 'the pending import command only', null);
    }
    for (const field of ['supportedWorkflowCommandIds', 'unacknowledgedCommandIds']) {
      const ids = list(r[field], p + '.' + field).map((id) => text(id, p + '.' + field + '[]'));
      if (
        field === 'supportedWorkflowCommandIds' &&
        ids.some((id) => !/^UI-CMD-[A-Z0-9-]+$/u.test(id))
      )
        invalid(p + '.' + field, 'workflow command IDs', null);
      unique(ids, p + '.' + field);
    }
  } else if (operation === 'ENTER_SETUP' || operation === 'ENTER_BIND_SETUP')
    digest(r['deliveryKey'], p + '.deliveryKey');
  else if (operation === 'SELECT_BIND_FINALS')
    bindingSelection(r['selectedSourceUuids'], p + '.selectedSourceUuids');
  else if (operation === 'SELECT_FINALS')
    uuidSelection(r['selectedSourceUuids'], p + '.selectedSourceUuids');
  else uuid(r[fields[operation]], p + '.' + fields[operation]);
  return validated(r);
}
export function hostSeatAckPayloadValue(value: unknown): HostSeatAckPayload {
  const p = '$.hostSeatAck',
    r = exact(value, 'handoffId signedReturnContext decision deliveryKey', p);
  uuid(r['handoffId'], p + '.handoffId');
  text(r['signedReturnContext'], p + '.signedReturnContext');
  decision(r['decision'], p + '.decision');
  digest(r['deliveryKey'], p + '.deliveryKey');
  return validated(r);
}
export function hostSeatViewValue(value: unknown): HostSeatView {
  const p = '$.hostSeatView';
  const kind = oneOf(
    wireCodecPrimitives.record(value, p)['hostSeatView'],
    [
      'WAITING',
      'GM_ONLY',
      'SWITCH',
      'MANAGE',
      'SETUP',
      'BIND_SELECTOR',
      'BIND_CONFIRM',
      'DEFERRED',
      'ADMISSION',
      'ROSTER',
      'CURTAIN',
      'ACTIVE',
    ] as const,
    p + '.hostSeatView',
  );
  const fields = {
    WAITING: '',
    GM_ONLY: '',
    SWITCH: '',
    MANAGE: ' campaignId gmContextId seats',
    SETUP: ' profiles selectedProfileOrNull',
    BIND_SELECTOR: ' profile rows selectedSourceUuids selectorHandoffReceiptId',
    BIND_CONFIRM:
      ' profile rows installationId deviceId selectorHandoffReceiptId signedReturnContext selectionRevision',
    DEFERRED: ' continuations',
    ADMISSION: ' profile selectedSourceUuids',
    ROSTER: ' seats activeSeatIdOrNull',
    CURTAIN: ' handoffId signedReturnContext target decision',
    ACTIVE: ' target receiptId contextId networkScopeIdOrNull',
  };
  const hasSeats =
    kind === 'ACTIVE' && Object.hasOwn(wireCodecPrimitives.record(value, p), 'seats');
  const hasSelection =
    kind === 'ACTIVE' && Object.hasOwn(wireCodecPrimitives.record(value, p), 'selectedSourceUuids');
  const hasApplicants =
    kind === 'ACTIVE' && Object.hasOwn(wireCodecPrimitives.record(value, p), 'applicants');
  const hasTerminal =
    kind === 'ACTIVE' &&
    Object.hasOwn(wireCodecPrimitives.record(value, p), 'terminalResultReadOnly');
  const hasReturnedProfiles =
    kind === 'MANAGE' && Object.hasOwn(wireCodecPrimitives.record(value, p), 'returnedProfiles');
  const raw = wireCodecPrimitives.record(value, p);
  const hasContinuations = kind === 'MANAGE' && Object.hasOwn(raw, 'continuations');
  const hasBindingSetup = kind === 'SETUP' && Object.hasOwn(raw, 'bindingExisting');
  const hasBindingPhase = kind === 'CURTAIN' && Object.hasOwn(raw, 'bindingPhase');
  const hasImportPhase = kind === 'CURTAIN' && Object.hasOwn(raw, 'importPhase');
  const hasImports = kind === 'ACTIVE' && Object.hasOwn(raw, 'imports');
  const hasImportDelivery = kind === 'ACTIVE' && Object.hasOwn(raw, 'importHandoffId');
  const r = exact(
    value,
    'hostSeatView revision' +
      fields[kind] +
      (hasSeats ? ' seats' : '') +
      (hasSelection ? ' selectedSourceUuids' : '') +
      (hasReturnedProfiles ? ' returnedProfiles' : '') +
      (hasContinuations ? ' continuations' : '') +
      (hasBindingSetup ? ' bindingExisting' : '') +
      (hasBindingPhase ? ' bindingPhase' : '') +
      (hasImportPhase ? ' importPhase' : '') +
      (hasImports ? ' imports' : '') +
      (hasImportDelivery ? ' importHandoffId' : '') +
      (hasTerminal ? ' terminalResultReadOnly' : '') +
      (hasApplicants ? ' applicants' : ''),
    p,
  );
  integer(r['revision'], p + '.revision', 0);
  if (hasContinuations || kind === 'DEFERRED')
    continuations(r['continuations'], p + '.continuations');
  if (hasBindingSetup && r['bindingExisting'] !== true)
    invalid(p + '.bindingExisting', 'existing FINAL setup', null);
  if (kind === 'MANAGE' || kind === 'ROSTER' || hasSeats) {
    const seats = list(r['seats'], p + '.seats');
    if (seats.length > 3) invalid(p + '.seats', 'at most three admitted seats', null);
    const ids = seats.map((seat, i) => {
      const s = exact(
        seat,
        'targetLocalOwnerId targetProfileLabel localControllerSeatId ordinal',
        p + '.seats[]',
      );
      profile(s, p + '.seats[]');
      if (s['ordinal'] !== i + 1) invalid(p + '.seats[].ordinal', 'ordered seat ordinal', null);
      return uuid(s['localControllerSeatId'], p + '.seats[].localControllerSeatId');
    });
    unique(ids, p + '.seats');
    if (kind === 'MANAGE') {
      uuid(r['campaignId'], p + '.campaignId');
      uuid(r['gmContextId'], p + '.gmContextId');
      if (hasReturnedProfiles) {
        const profiles = list(r['returnedProfiles'], p + '.returnedProfiles').map((x) =>
          readProfile(x, p + '.returnedProfiles[]'),
        );
        if (!profiles.length)
          invalid(p + '.returnedProfiles', 'previous provisional recipients', null);
        unique(
          profiles.map((x) => x.targetLocalOwnerId),
          p + '.returnedProfiles',
        );
      }
    } else if (kind === 'ROSTER') {
      const id = nullable(r['activeSeatIdOrNull'], p + '.activeSeatIdOrNull', uuid);
      if (id !== null && !ids.includes(id)) invalid(p, 'an admitted active seat', null);
    }
  }
  if (kind === 'SETUP') {
    const profiles = list(r['profiles'], p + '.profiles').map((x) =>
      readProfile(x, p + '.profiles[]'),
    );
    unique(
      profiles.map((x) => x.targetLocalOwnerId),
      p + '.profiles',
    );
    const selected = nullable(
      r['selectedProfileOrNull'],
      p + '.selectedProfileOrNull',
      readProfile,
    );
    if (
      selected !== null &&
      !profiles.some(
        (x) =>
          x.targetLocalOwnerId === selected.targetLocalOwnerId &&
          x.targetProfileLabel === selected.targetProfileLabel,
      )
    )
      invalid(p, 'an existing exact profile', null);
  } else if (kind === 'BIND_SELECTOR' || kind === 'BIND_CONFIRM') {
    readProfile(r['profile'], p + '.profile');
    uuid(r['selectorHandoffReceiptId'], p + '.selectorHandoffReceiptId');
    const rows = hostBindingRowsValue(r['rows'], p + '.rows');
    if (kind === 'BIND_SELECTOR') {
      const ids = new Set(rows.map((row) => row.sourceUuid));
      const selection = bindingSelection(r['selectedSourceUuids'], p + '.selectedSourceUuids');
      if (selection.some((id) => !ids.has(id))) invalid(p, 'selection from offered FINALs', null);
    } else {
      if (rows.length < 1 || rows.length > 3)
        invalid(p + '.rows', 'one to three selected FINALs', null);
      bindingChecksum(r['installationId'], p + '.installationId');
      uuid(r['deviceId'], p + '.deviceId');
      text(r['signedReturnContext'], p + '.signedReturnContext');
      integer(r['selectionRevision'], p + '.selectionRevision', 0);
    }
  } else if (kind === 'ADMISSION') {
    readProfile(r['profile'], p + '.profile');
    uuidSelection(r['selectedSourceUuids'], p + '.selectedSourceUuids');
  } else if (kind === 'CURTAIN') {
    uuid(r['handoffId'], p + '.handoffId');
    text(r['signedReturnContext'], p + '.signedReturnContext');
    const target = recipient(r['target'], p + '.target');
    const ack = decision(r['decision'], p + '.decision');
    if (hasImportPhase) {
      const phase = oneOf(
        r['importPhase'],
        ['CLAIM', 'ADMISSION', 'GM_RETURN'] as const,
        p + '.importPhase',
      );
      if (
        hasBindingPhase ||
        target !== (phase === 'GM_RETURN' ? 'GM' : 'CANDIDATE') ||
        ack !== (phase === 'GM_RETURN' ? 'RETURN_INITIATOR' : 'ACTIVATE_TARGET')
      )
        invalid(p, 'matching imported curtain and recipient', null);
    } else if (hasBindingPhase) {
      const phase = oneOf(
        r['bindingPhase'],
        ['SELECTOR', 'TARGET', 'GM_RETURN'] as const,
        p + '.bindingPhase',
      );
      const expected = { SELECTOR: 'SELECTOR', TARGET: 'CANDIDATE', GM_RETURN: 'GM' } as const;
      if (
        expected[phase] !== target ||
        ack !== (phase === 'GM_RETURN' ? 'RETURN_INITIATOR' : 'ACTIVATE_TARGET')
      )
        invalid(p, 'matching binding curtain and recipient', null);
    } else if (target === 'SELECTOR') invalid(p, 'addressed selector curtain', null);
  } else if (kind === 'ACTIVE') {
    const role = recipient(r['target'], p + '.target');
    if (role === 'SELECTOR') invalid(p, 'a dedicated selector view', null);
    if (hasSeats && role !== 'GM') invalid(p + '.seats', 'GM-only seat selection', null);
    if (
      hasTerminal &&
      (role !== 'CANDIDATE' ||
        r['networkScopeIdOrNull'] === null ||
        r['terminalResultReadOnly'] !== true ||
        hasSelection ||
        hasSeats ||
        hasApplicants)
    )
      invalid(p, 'addressed terminal candidate result', null);
    if (hasImports) {
      if (role !== 'GM' || hasSeats) invalid(p, 'GM-only local import selection', null);
      const rows = list(r['imports'], p + '.imports').map((x) => {
        const path = p + '.imports[]';
        const item = exact(
          x,
          'targetLocalOwnerId targetProfileLabel candidateId ownerClaimReceiptId',
          path,
        );
        profile(item, path);
        return {
          candidateId: uuid(item['candidateId'], path + '.candidateId'),
          receiptId: uuid(item['ownerClaimReceiptId'], path + '.ownerClaimReceiptId'),
        };
      });
      unique(
        rows.map((x) => x.candidateId),
        p + '.imports',
      );
      unique(
        rows.map((x) => x.receiptId),
        p + '.imports',
      );
    }
    if (hasApplicants) {
      if (role !== 'GM' || hasSeats) invalid(p, 'GM-only request selection', null);
      const ids = list(r['applicants'], p + '.applicants').map((x) => {
        const a = exact(x, 'targetLocalOwnerId targetProfileLabel requestId', p + '.applicants[]');
        profile(a, p + '.applicants[]');
        return uuid(a['requestId'], p + '.applicants[].requestId');
      });
      unique(ids, p + '.applicants');
    }
    if (hasSelection) {
      if (role !== 'CANDIDATE' || r['networkScopeIdOrNull'] !== null)
        invalid(p, 'own candidate library selection', null);
      uuidSelection(r['selectedSourceUuids'], p + '.selectedSourceUuids');
    }
    uuid(r['receiptId'], p + '.receiptId');
    uuid(r['contextId'], p + '.contextId');
    const scope = nullable(r['networkScopeIdOrNull'], p + '.networkScopeIdOrNull', uuid);
    if (hasImportDelivery) {
      uuid(r['importHandoffId'], p + '.importHandoffId');
      if (role === 'GM' || scope !== null || hasSelection || hasTerminal)
        invalid(p, 'a local import recipient without an application scope', null);
    } else if ((role === 'GM' && scope !== null) || (role === 'PLAYER' && scope === null))
      invalid(p, 'matching active scope', null);
  }
  return validated(r);
}
