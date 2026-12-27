import { randomUUID } from 'node:crypto';
import {
  readLocalAdmissionTerminal,
  returnHostLocalTerminalAdmission,
} from './local-campaign-admission.js';
import type Database from 'better-sqlite3';
import { loadDeviceId } from './device-identity.js';
import { assertReplicaWritable } from './campaign-replica-journal.js';
import { assertNoReplicaFailure } from './replica-storage-witness.js';
import {
  networkApplicationStorage as s,
  type NetworkStoreGuard,
} from './network-local-application.js';
import {
  localAdmissionTabStorage,
  readOwnedLocalNetworkTabAnchor,
  readLocalNetworkTabCloseByCommandId,
  type LocalNetworkTabEntryInput,
  type LocalNetworkTabEntryGuard,
} from './network-local-tab.js';
import { readLocalCharacterOwner, readPostSaveHeadById } from './local-character-post-save.js';
import {
  isRecordingHostLocalBirth,
  loadCampaignCheckpoint,
  loadLocalCharacterCheckpoint,
} from './store.js';
import {
  readActiveLocalGmContext,
  readCampaignCreationCursor,
  readCampaignCreationOrigin,
} from './campaign-creation.js';
import {
  ordinaryHandoffPresentAtStartup,
  seatHandoffJournalPresent,
} from './local-seat-handoff.js';
import { readHostLocalRoster } from './local-seat-roster.js';
import { readLocalImportRecipient } from './gm-character-import.js';
import { readLocalImportResult } from './campaign-admission-import.js';
import {
  importOwnerReceiptValue,
  localImportAddressValue,
  type ImportOwnerReceipt,
  type LocalImportAddress,
} from '@shared/import-recipient.js';
import type { HostSeatImportPhase } from '@shared/host-seat.js';
import { hostLocalCampaignOperationsSettled } from './host-local-campaign-operations.js';
import { FORM_IDS, type FormId } from '@generated/types/atlas.js';
import { appendSeatEvent, readSeatEvents, type SeatEventReceipt } from './seat-event-journal.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  hostBindingFinalsValue,
  hostOwnerBindPayloadValue,
  type HostBindingContinuation,
  type HostBindingFinal,
  type HostOwnerBindPayload,
} from '@shared/host-owner-binding.js';

export interface HostSeatOrigin {
  readonly gmContextId: string;
  readonly campaignId: string;
  readonly returnFormId: string;
  readonly gmDeliveryProof: string;
}
export interface HostSeatProfile {
  readonly targetLocalOwnerId: string;
  readonly targetProfileLabel: string;
}
export interface HostSeatImport {
  readonly address: LocalImportAddress;
  readonly candidateId: string;
  readonly offerId: string;
  readonly offerRevision: number;
  /** The original signed offer stays bound to its first curtain, even on a later delivery. */
  readonly handoffIdOrNull: string;
  readonly deliveryId: string;
  readonly destinationFormId: 'NET-028' | 'NET-027' | 'NET-007';
  readonly ownerClaimReceiptIdOrNull: string | null;
}
interface ImportReturnProof {
  readonly imported: HostSeatImport;
  readonly receiptOrNull: ImportOwnerReceipt | null;
  readonly admissionReceiptId?: string;
}
interface ImportIssuer {
  readonly origin: HostSeatOrigin;
  readonly imported: HostSeatImport;
  readonly role: 'GM' | 'CANDIDATE' | 'PLAYER';
  readonly revision: number;
  readonly contextId: string;
  readonly handoffId: string | null;
  readonly receiptId: string | null;
}
export interface HostSeatRequest {
  readonly technicalSessionId: string;
  readonly requestId: string;
  readonly requestRevision: number;
  readonly submitReceiptId: string;
  readonly proposalOrNull: {
    readonly admissionBatchId: string;
    readonly proposalRevision: number;
    readonly proposalChecksum: string;
  } | null;
}
export type HostLocalSeatTarget =
  | { readonly kind: 'GM'; readonly origin: HostSeatOrigin; readonly destinationFormId: string }
  | {
      readonly kind: 'SELECTOR';
      readonly origin: HostSeatOrigin;
      readonly profile: HostSeatProfile;
    }
  | {
      readonly kind: 'CANDIDATE';
      readonly basis?: 'EXISTING_OWNER_LIBRARY' | 'IMPORTED_OWNER_CLAIM';
      readonly imported?: HostSeatImport;
      readonly origin: HostSeatOrigin;
      readonly profile: HostSeatProfile;
      readonly networkScopeIdOrNull: string | null;
      readonly requestOrNull: HostSeatRequest | null;
    }
  | {
      readonly kind: 'PLAYER';
      readonly imported?: HostSeatImport;
      readonly origin: HostSeatOrigin;
      readonly profile: HostSeatProfile;
      readonly networkScopeId: string;
      readonly localControllerSeatId: string;
      readonly admissionReceiptId: string;
      readonly destinationFormId: 'NET-006' | 'PLY-001';
      readonly sceneIdOrNull: string | null;
    };
export interface HostLocalSeatPending {
  readonly handoffId: string;
  readonly signedReturnContext: string;
  readonly target: HostLocalSeatTarget;
  readonly source: HostLocalSeatTarget;
  readonly pendingContinuationId?: string;
  readonly bindingPhase?: 'GM_RETURN';
  readonly importPhase?: HostSeatImportPhase;
  readonly importReturn?: ImportReturnProof;
}
export interface HostLocalSeatHandoff {
  readonly revision: number;
  readonly importDelivered?: boolean;
  readonly active: HostLocalSeatTarget | null;
  readonly activeProof: string | null;
  readonly activeReceiptIdOrNull: string | null;
  readonly activeHandoffIdOrNull: string | null;
  readonly gmDestinationConfirmed: boolean;
  readonly setupReturnReceiptIdOrNull: string | null;
  readonly candidateContextIdOrNull: string | null;
  readonly candidateAckReceiptIdOrNull: string | null;
  readonly candidateFromBinding: boolean;
  readonly setupOrNull: {
    readonly origin: HostSeatOrigin;
    readonly setupProof: string;
    readonly selectedProfileOrNull: HostSeatProfile | null;
    readonly mode?: 'BIND_EXISTING';
  } | null;
  readonly selectorOrNull: {
    readonly contextId: string;
    readonly selectorHandoffReceiptId: string;
    readonly signedReturnContext: string;
    readonly selectionRevision: number;
    readonly formId: 'APP-004' | 'APP-003';
    readonly selectedFinals: readonly HostBindingFinal[];
  } | null;
  readonly bindingContinuations: readonly HostBindingContinuation[];
  readonly candidateSelectionOrNull: {
    readonly selectedSourceUuids: readonly string[];
    readonly formId: 'APP-003' | 'APP-004' | 'NET-003';
    readonly networkEntry?: {
      readonly navigationRequestId: string;
      readonly expectedProjectionRevision: number;
    };
  } | null;
  readonly pending: HostLocalSeatPending | null;
  readonly profiles: readonly HostSeatProfile[];
}
type Guard = NetworkStoreGuard<HostLocalSeatHandoff>;
type Db = Database.Database;
type Mutator = {
  readonly commandId: string;
  readonly expectedRevision: number;
  readonly activeProof: string | null;
};
type Setup = Mutator & {
  readonly origin: HostSeatOrigin;
  readonly setupProof: string;
  readonly mode?: 'BIND_EXISTING';
  readonly releaseFrom?: { readonly origin: HostSeatOrigin; readonly checkpointSha256: string };
};
type Create = Mutator & { readonly origin: HostSeatOrigin; readonly profile: HostSeatProfile };
type Begin = Mutator & {
  readonly target: HostLocalSeatTarget;
  readonly retireReturnFrom?: 'NET-003' | 'NET-007';
  readonly retireNavigation?: {
    readonly navigationRequestId: string;
    readonly expectedProjectionRevision: number;
  };
};
type Ack = {
  readonly role: 'gm' | 'player';
  readonly commandId: string;
  readonly expectedRevision: number;
  readonly handoffId: string;
  readonly signedReturnContext: string;
  readonly decision: 'ACTIVATE_TARGET' | 'RETURN_INITIATOR';
  readonly recipientProof: string;
};
type Attach = Mutator & { readonly networkScopeId: string; readonly candidateAckReceiptId: string };
type BeginImport = Mutator & { readonly imported: HostSeatImport };
type ReturnImport = Mutator & {
  readonly receipt: ImportOwnerReceipt;
  readonly admissionReceiptId?: string;
};
type Birth = Mutator & {
  readonly localCharacterId: string;
  readonly checkpointId: string;
  readonly candidateAckReceiptId: string;
};
type Promote = Mutator & { readonly target: Extract<HostLocalSeatTarget, { kind: 'PLAYER' }> };
type Selection = Mutator & {
  readonly selectedSourceUuids: readonly string[];
  readonly formId: 'APP-003' | 'APP-004' | 'NET-003';
};
type CharacterCursor = {
  readonly localCharacterId: string;
  readonly formId: FormId;
  readonly postSaveScopeId?: string;
};
type Cursor = Mutator & {
  readonly localCharacterId: string | null;
  readonly formId: string;
  readonly postSaveScopeId?: string;
};
type GmDestination = Mutator &
  ({ readonly ackReceiptId: string } | { readonly setupReturnReceiptId: string });
type ReturnSetup = Mutator & { readonly formId: 'CMP-009' | 'PLY-027' };
type CancelCurtain = Pick<
  Ack,
  'commandId' | 'expectedRevision' | 'handoffId' | 'signedReturnContext'
>;
type SelectBinding = Mutator & { readonly selectedFinals: readonly HostBindingFinal[] };
type Bind = Mutator & { readonly payload: HostOwnerBindPayload };
type DeferBinding = CancelCurtain & { readonly pendingContinuationId: string };
type ResumeBinding = Mutator & {
  readonly origin: HostSeatOrigin;
  readonly continuation: HostBindingContinuation;
};
type Command =
  | (Setup & { operation: 'SETUP' })
  | (Create & { operation: 'PROFILE' })
  | (Begin & { operation: 'BEGIN' })
  | (BeginImport & { operation: 'BEGIN_IMPORT' })
  | (ReturnImport & { operation: 'RETURN_IMPORT' })
  | (Mutator & { operation: 'RESTORE_IMPORT' })
  | (Mutator & { operation: 'SHOW_IMPORT' })
  | (Ack & { operation: 'ACK' })
  | (Attach & { operation: 'SCOPE' })
  | (Birth & { operation: 'BIRTH' })
  | (Promote & { operation: 'PROMOTE' })
  | (GmDestination & { operation: 'GM_DESTINATION' })
  | (Selection & { operation: 'SELECTION' })
  | (Cursor & { operation: 'CURSOR' })
  | (ReturnSetup & { operation: 'RETURN_SETUP' })
  | (CancelCurtain & { operation: 'CANCEL_CURTAIN' })
  | (SelectBinding & { operation: 'SELECT_BINDING' })
  | (Bind & { operation: 'BIND' })
  | (DeferBinding & { operation: 'DEFER_BINDING' })
  | (ResumeBinding & { operation: 'RESUME_BINDING' })
  | (Mutator & { operation: 'SELECT_PROFILE'; targetLocalOwnerId: string });
interface HostBody {
  ownerDeviceId: string;
  previousSha256: string | null;
  hostLocal: 1;
  command: Command;
  receipt: SeatEventReceipt;
}
interface Scope {
  fromBinding?: true;
  released?: true;
  terminal?: Extract<HostLocalSeatTarget, { kind: 'CANDIDATE' }>;
  networkScopeId: string;
  candidateAckReceiptId: string;
  campaignId: string;
  ownerId: string;
}
interface History {
  state: HostLocalSeatHandoff;
  profileSeats: Map<string, string>;
  importOffers: Set<string>;
  importClaims: Map<string, { origin: HostSeatOrigin; imported: HostSeatImport }>;
  importAdmissions: Map<string, { imported: HostSeatImport; handoffId: string }>;
  importIssuers: Map<string, { proof: string; issuer: ImportIssuer }>;
  importAck: SeatEventReceipt | null;
  scopes: Scope[];
  returnedProfiles: Map<string, HostSeatOrigin>;
  bindingOrigins: Map<string, HostSeatOrigin>;
  bindingReceipts: Map<
    string,
    { selectorProof: string; installationId: string; receipt: SeatEventReceipt }
  >;
  characters: Map<string, string>;
  cursors: Map<string, CharacterCursor>;
  usedProofs: Set<string>;
  gmOriginProofs: Set<string>;
  cancelledLibraryReturnId: string | null;
  setupAuthority: { receipt: string | null; handoff: string | null } | null;
  found: HostBody | null;
  digest: string | null;
}
function empty(): HostLocalSeatHandoff {
  return {
    revision: 0,
    active: null,
    activeProof: null,
    gmDestinationConfirmed: false,
    setupReturnReceiptIdOrNull: null,
    activeReceiptIdOrNull: null,
    activeHandoffIdOrNull: null,
    candidateContextIdOrNull: null,
    candidateAckReceiptIdOrNull: null,
    candidateFromBinding: false,
    setupOrNull: null,
    candidateSelectionOrNull: null,
    selectorOrNull: null,
    bindingContinuations: [],
    pending: null,
    profiles: [],
  };
}
function checkOrigin(origin: HostSeatOrigin) {
  s.object(origin, ['gmContextId', 'campaignId', 'returnFormId', 'gmDeliveryProof']);
  s.uuid(origin.gmContextId);
  s.uuid(origin.campaignId);
  s.text(origin.returnFormId);
  s.hash(origin.gmDeliveryProof);
}
function checkProfile(profile: HostSeatProfile) {
  s.object(profile, ['targetLocalOwnerId', 'targetProfileLabel']);
  s.uuid(profile.targetLocalOwnerId);
  s.text(profile.targetProfileLabel);
  if (!profile.targetProfileLabel.trim()) return s.fail('INVALID_INPUT');
}
function importProfile(address: LocalImportAddress): HostSeatProfile {
  return { targetLocalOwnerId: address.claimingPlayerId, targetProfileLabel: address.label };
}
function checkImport(imported: HostSeatImport, origin: HostSeatOrigin, profile: HostSeatProfile) {
  s.object(imported, [
    'address',
    'candidateId',
    'offerId',
    'offerRevision',
    'handoffIdOrNull',
    'deliveryId',
    'destinationFormId',
    'ownerClaimReceiptIdOrNull',
  ]);
  const address = localImportAddressValue(imported.address);
  const ids = [
    address.controllingDeviceId,
    address.claimingPlayerId,
    address.controllerSeat,
    address.campaignId,
    s.uuid(imported.candidateId),
    s.uuid(imported.offerId),
    s.uuid(imported.handoffIdOrNull),
    s.uuid(imported.deliveryId),
  ];
  if (imported.ownerClaimReceiptIdOrNull !== null)
    ids.push(s.uuid(imported.ownerClaimReceiptIdOrNull));
  if (
    new Set(ids).size !== ids.length ||
    !Number.isSafeInteger(imported.offerRevision) ||
    imported.offerRevision < 1 ||
    !['NET-028', 'NET-027', 'NET-007'].includes(imported.destinationFormId) ||
    (imported.ownerClaimReceiptIdOrNull === null) !== (imported.destinationFormId === 'NET-028')
  )
    return s.fail('INVALID_INPUT');
  if (!s.same(importProfile(address), profile) || origin.campaignId !== address.campaignId)
    return s.fail('FOREIGN_OWNER');
}
function sameOffer(
  imported: HostSeatImport,
  other: Pick<HostSeatImport, 'candidateId' | 'offerId' | 'offerRevision'>,
) {
  return (
    imported.candidateId === other.candidateId &&
    imported.offerId === other.offerId &&
    imported.offerRevision === other.offerRevision
  );
}
function rememberIssuer(h: History, c: Mutator, imported: HostSeatImport) {
  const st = h.state;
  const active = st.active;
  if (!st.activeProof || !active || active.kind === 'SELECTOR') return s.fail('FOREIGN_OWNER');
  // The issuer's old proof can recover its own receipt. It cannot authorize a fresh projection.
  h.importIssuers.set(c.commandId, {
    proof: st.activeProof,
    issuer: {
      role: active.kind,
      revision: st.revision,
      origin: active.origin,
      contextId:
        active.kind === 'GM' ? active.origin.gmContextId : s.uuid(st.candidateContextIdOrNull),
      handoffId: st.activeHandoffIdOrNull,
      receiptId: st.activeReceiptIdOrNull,
      imported,
    },
  });
}
function importCurtain(
  st: HostLocalSeatHandoff,
  receipt: SeatEventReceipt,
  signature: string,
  source: HostLocalSeatTarget,
  target: HostLocalSeatTarget,
  importPhase: HostSeatImportPhase,
  importReturn?: ImportReturnProof,
): HostLocalSeatHandoff {
  return {
    ...st,
    revision: receipt.revision,
    active: null,
    activeProof: null,
    activeReceiptIdOrNull: null,
    activeHandoffIdOrNull: null,
    gmDestinationConfirmed: false,
    candidateAckReceiptIdOrNull: null,
    candidateSelectionOrNull: null,
    importDelivered: false,
    pending: {
      source,
      target,
      handoffId: receipt.handoffId,
      signedReturnContext: signature,
      importPhase,
      ...(importReturn ? { importReturn } : {}),
    },
  };
}
function beginImport(
  h: History,
  c: BeginImport,
  r: SeatEventReceipt,
  signature: string,
): HostLocalSeatHandoff {
  const { imported } = c;
  const st = h.state;
  const source = st.active;
  if (source?.kind !== 'GM' || !c.activeProof || st.setupOrNull) return s.fail('FOREIGN_OWNER');
  const profile = importProfile(imported.address);
  const id = profile.targetLocalOwnerId;
  const claim = imported.ownerClaimReceiptIdOrNull;
  checkImport(imported, source.origin, profile);
  verifiedProfile(st, profile);
  if (
    h.profileSeats.get(id) !== imported.address.controllerSeat ||
    pendingBinding(h, id, source.origin.campaignId) ||
    pendingImport(h, id, source.origin.campaignId, claim) ||
    h.scopes.some(
      (row) => row.campaignId === source.origin.campaignId && row.ownerId === id && !row.released,
    )
  )
    return s.fail('FOREIGN_OWNER');
  if (claim === null) {
    if (r.handoffId !== imported.handoffIdOrNull || h.importOffers.has(imported.offerId))
      return s.fail('FOREIGN_OWNER');
    h.importOffers.add(imported.offerId);
  } else {
    const first = h.importClaims.get(claim);
    if (
      !first ||
      h.importAdmissions.has(claim) ||
      !s.same(first.origin, source.origin) ||
      !sameOffer(first.imported, imported) ||
      !s.same(first.imported.address, imported.address) ||
      first.imported.handoffIdOrNull !== imported.handoffIdOrNull ||
      first.imported.deliveryId === imported.deliveryId ||
      r.handoffId === imported.handoffIdOrNull
    )
      return s.fail('FOREIGN_OWNER');
  }
  rememberIssuer(h, c, imported);
  return importCurtain(
    st,
    r,
    signature,
    source,
    {
      kind: 'CANDIDATE',
      basis: 'IMPORTED_OWNER_CLAIM',
      profile,
      origin: source.origin,
      networkScopeIdOrNull: imported.deliveryId,
      requestOrNull: null,
      imported,
    },
    claim === null ? 'CLAIM' : 'ADMISSION',
  );
}
function checkTarget(target: HostLocalSeatTarget) {
  checkOrigin(target.origin);
  if (target.kind === 'GM') {
    s.object(target, ['kind', 'origin', 'destinationFormId']);
    s.text(target.destinationFormId);
    return;
  }
  checkProfile(target.profile);
  if (target.kind === 'SELECTOR') {
    s.object(target, ['kind', 'origin', 'profile']);
    return;
  }
  if (target.kind === 'PLAYER') {
    s.object(target, [
      'kind',
      'origin',
      'profile',
      'networkScopeId',
      'localControllerSeatId',
      'admissionReceiptId',
      'destinationFormId',
      'sceneIdOrNull',
      ...('imported' in target ? ['imported'] : []),
    ]);
    s.uuid(target.networkScopeId);
    s.uuid(target.localControllerSeatId);
    s.text(target.admissionReceiptId);
    if ('imported' in target) {
      checkImport(target.imported, target.origin, target.profile);
      if (
        target.imported.destinationFormId !== 'NET-027' ||
        target.imported.deliveryId !== target.networkScopeId ||
        target.imported.address.controllerSeat !== target.localControllerSeatId
      )
        return s.fail('FOREIGN_OWNER');
    }
    if (target.destinationFormId === 'PLY-001') s.uuid(target.sceneIdOrNull);
    else if (target.destinationFormId !== 'NET-006' || target.sceneIdOrNull !== null)
      return s.fail('INVALID_INPUT');
    return;
  }
  if (target.kind !== 'CANDIDATE') return s.fail('INVALID_INPUT');
  s.object(target, [
    'kind',
    'origin',
    'profile',
    'networkScopeIdOrNull',
    'requestOrNull',
    ...('basis' in target ? ['basis'] : []),
    ...(target.basis === 'IMPORTED_OWNER_CLAIM' ? ['imported'] : []),
  ]);
  if (target.basis === 'IMPORTED_OWNER_CLAIM') {
    if (
      !target.imported ||
      target.requestOrNull !== null ||
      target.networkScopeIdOrNull !== target.imported.deliveryId
    )
      return s.fail('INVALID_INPUT');
    checkImport(target.imported, target.origin, target.profile);
    return;
  }
  if ('basis' in target && target.basis !== 'EXISTING_OWNER_LIBRARY')
    return s.fail('INVALID_INPUT');
  if (target.networkScopeIdOrNull !== null) s.uuid(target.networkScopeIdOrNull);
  const request = target.requestOrNull;
  if (request !== null) {
    if (!target.networkScopeIdOrNull) return s.fail('INVALID_INPUT');
    s.object(request, [
      'technicalSessionId',
      'requestId',
      'requestRevision',
      'submitReceiptId',
      'proposalOrNull',
    ]);
    s.uuid(request.technicalSessionId);
    s.uuid(request.requestId);
    s.integer(request.requestRevision);
    s.text(request.submitReceiptId);
    const proposal = request.proposalOrNull;
    if (proposal !== null) {
      s.object(proposal, ['admissionBatchId', 'proposalRevision', 'proposalChecksum']);
      s.uuid(proposal.admissionBatchId);
      s.integer(proposal.proposalRevision);
      s.hash(proposal.proposalChecksum);
    }
  }
}
function verifiedProfile(state: HostLocalSeatHandoff, profile: HostSeatProfile) {
  if (!state.profiles.some((p) => s.same(p, profile))) return s.fail('FOREIGN_OWNER');
}
function checkBindingFinals(
  rows: readonly HostBindingFinal[],
  owners: ReadonlyMap<string, string>,
) {
  for (const row of hostBindingFinalsValue(rows, '$.selectedFinals'))
    if (owners.has(row.sourceUuid)) return s.fail('FOREIGN_OWNER');
}
function verifiedSelector(state: HostLocalSeatHandoff, command: Bind | SelectBinding) {
  const selector = state.selectorOrNull;
  const active = state.active;
  if (command.expectedRevision !== state.revision) return s.fail('STALE_REVISION');
  if (
    !selector ||
    active?.kind !== 'SELECTOR' ||
    !command.activeProof ||
    command.activeProof !== state.activeProof
  )
    return s.fail('FOREIGN_OWNER');
  if ('payload' in command) {
    const p = hostOwnerBindPayloadValue(command.payload);
    if (
      selector.formId !== 'APP-003' ||
      p.commandId !== command.commandId ||
      p.selectorHandoffReceiptId !== selector.selectorHandoffReceiptId ||
      p.signedReturnContext !== selector.signedReturnContext ||
      p.targetLocalOwnerId !== active.profile.targetLocalOwnerId ||
      p.targetProfileLabel !== active.profile.targetProfileLabel ||
      !s.same(p.selectedFinals, selector.selectedFinals)
    )
      return s.fail('FOREIGN_OWNER');
    if (
      p.selectionRevision !== selector.selectionRevision ||
      p.stateRevision !== state.revision ||
      p.projectionRevision !== state.revision
    )
      return s.fail('STALE_REVISION');
  } else if (selector.formId !== 'APP-004') return s.fail('FOREIGN_OWNER');
  return { active, selector };
}

function bindingTarget(
  source: Extract<HostLocalSeatTarget, { kind: 'GM' | 'SELECTOR' }>,
  profile: HostSeatProfile,
  pendingContinuationId: string,
  receipt: SeatEventReceipt,
  signature: string,
): HostLocalSeatPending {
  return {
    handoffId: receipt.handoffId,
    signedReturnContext: signature,
    source,
    target: {
      kind: 'CANDIDATE',
      origin: source.origin,
      profile,
      networkScopeIdOrNull: null,
      requestOrNull: null,
    },
    pendingContinuationId,
  };
}
function networkEntry(c: Attach | Selection, prefix: string) {
  return c.commandId.startsWith(prefix)
    ? {
        networkEntry: {
          navigationRequestId: s.text(c.commandId.slice(prefix.length)),
          expectedProjectionRevision: c.expectedRevision,
        },
      }
    : {};
}
function releasedCandidateScope(h: History, c: Command) {
  const active = h.state.active;
  if (
    c.operation === 'BEGIN' &&
    (c.retireReturnFrom !== undefined || c.retireNavigation !== undefined)
  ) {
    if (
      (c.retireReturnFrom !== 'NET-003' && c.retireReturnFrom !== 'NET-007') ||
      !c.retireNavigation ||
      c.commandId !== 'host-seat-begin:' + s.text(c.retireNavigation.navigationRequestId) ||
      !Number.isSafeInteger(c.retireNavigation.expectedProjectionRevision) ||
      c.retireNavigation.expectedProjectionRevision < 0 ||
      c.target.kind !== 'GM' ||
      c.target.destinationFormId !== 'NET-017' ||
      active?.kind !== 'CANDIDATE' ||
      !active.requestOrNull ||
      !active.networkScopeIdOrNull ||
      !s.same(active.origin, c.target.origin)
    )
      return s.fail('FOREIGN_OWNER');
    const archived = h.scopes.find(
      (q) => q.networkScopeId === active.networkScopeIdOrNull,
    )?.terminal;
    if (archived) {
      if (c.retireReturnFrom !== 'NET-007' || !s.same(archived, active))
        return s.fail('FOREIGN_OWNER');
      return null;
    }
    return active.networkScopeIdOrNull;
  }
  if (
    c.operation !== 'BEGIN' ||
    c.target.kind !== 'GM' ||
    c.target.destinationFormId !== 'CMP-009' ||
    active?.kind !== 'CANDIDATE'
  )
    return null;
  if (
    active.requestOrNull ||
    h.state.candidateFromBinding ||
    (active.basis === 'EXISTING_OWNER_LIBRARY' &&
      h.state.candidateSelectionOrNull?.formId !== 'APP-003') ||
    c.target.origin.returnFormId !== 'CMP-009' ||
    !s.same(active.origin, c.target.origin)
  )
    return s.fail('FOREIGN_OWNER');
  return active.networkScopeIdOrNull;
}
function closeIds(receiptId: string, source?: Begin['retireReturnFrom']) {
  const prefix =
    source === 'NET-003'
      ? 'host-local-cancelled-'
      : source === 'NET-007'
        ? 'host-local-terminal-'
        : 'host-local-pre-submit-';
  return {
    closeCommandId: prefix + 'close:' + receiptId,
    closeReceiptId: prefix + 'closed:' + receiptId,
  };
}
function bindingSubmitReturn(h: History, c: Command) {
  const active = h.state.active;
  if (
    c.operation !== 'BEGIN' ||
    c.target.kind !== 'GM' ||
    active?.kind !== 'CANDIDATE' ||
    (!h.state.candidateFromBinding &&
      !(active.basis === 'EXISTING_OWNER_LIBRARY' && c.target.destinationFormId !== 'CMP-009')) ||
    active.requestOrNull
  )
    return null;
  const prefix = 'host-seat-begin:';
  if (
    !active.networkScopeIdOrNull ||
    c.target.destinationFormId !== 'NET-017' ||
    !s.same(c.target.origin, active.origin) ||
    !c.commandId.startsWith(prefix)
  )
    return s.fail('FOREIGN_OWNER');
  return {
    networkScopeId: active.networkScopeIdOrNull,
    commandId: s.text(c.commandId.slice(prefix.length)),
  };
}
function acknowledgedEventsHash(db: Db, device: string, scope: string, ...eventIds: string[]) {
  const hashes = eventIds.map((id) => {
    const row = s.at(db, 'local_network_application_event', 'event_id', id);
    if (!row || row['owner_device_id'] !== device || row['network_scope_id'] !== scope)
      return s.fail();
    s.checked(row);
    return s.hash(row['record_sha256']);
  });
  return s.sha(s.canonical(hashes));
}
function transition(h: History, c: Command, r: SeatEventReceipt, signature: string) {
  const st = h.state;
  if (c.expectedRevision !== st.revision || r.revision !== st.revision + 1)
    return s.fail('STALE_REVISION');
  if (
    c.operation !== 'ACK' &&
    c.operation !== 'CANCEL_CURTAIN' &&
    c.operation !== 'DEFER_BINDING' &&
    (st.pending !== null || st.activeProof !== c.activeProof)
  )
    return s.fail('FOREIGN_OWNER');
  // An import ACK must never become an APP-004 grant, a local FINAL birth or an ordinary SUBMIT.
  if (
    st.active?.kind === 'CANDIDATE' &&
    st.active.imported &&
    c.operation !== 'RETURN_IMPORT' &&
    c.operation !== 'RESTORE_IMPORT' &&
    c.operation !== 'SHOW_IMPORT' &&
    c.operation !== 'PROMOTE'
  )
    return s.fail('FOREIGN_OWNER');
  let next: HostLocalSeatHandoff = { ...st, revision: r.revision };
  switch (c.operation) {
    case 'SETUP':
      checkOrigin(c.origin);
      if (
        c.mode !== undefined &&
        (c.mode !== 'BIND_EXISTING' || c.origin.returnFormId !== 'CMP-009')
      )
        return s.fail('INVALID_INPUT');
      s.hash(c.setupProof);
      if (h.usedProofs.has(c.setupProof)) return s.fail('FOREIGN_OWNER');
      if (c.releaseFrom !== undefined) {
        s.object(c.releaseFrom, ['origin', 'checkpointSha256']);
        checkOrigin(c.releaseFrom.origin);
        s.hash(c.releaseFrom.checkpointSha256);
        if (
          c.mode !== 'BIND_EXISTING' ||
          st.active?.kind !== 'GM' ||
          !s.same(st.active.origin, c.releaseFrom.origin) ||
          c.releaseFrom.origin.campaignId === c.origin.campaignId ||
          c.releaseFrom.origin.gmDeliveryProof === c.origin.gmDeliveryProof ||
          h.usedProofs.has(c.origin.gmDeliveryProof) ||
          h.gmOriginProofs.has(c.origin.gmDeliveryProof)
        )
          return s.fail('FOREIGN_OWNER');
      }
      h.usedProofs.add(c.setupProof);
      h.gmOriginProofs.add(c.origin.gmDeliveryProof);
      if (
        st.setupOrNull ||
        (st.active &&
          (st.active.kind !== 'GM' || (!c.releaseFrom && !s.same(st.active.origin, c.origin))))
      )
        return s.fail('FOREIGN_OWNER');
      h.setupAuthority = c.releaseFrom
        ? { receipt: null, handoff: null }
        : { receipt: st.activeReceiptIdOrNull, handoff: st.activeHandoffIdOrNull };
      next = {
        ...next,
        setupOrNull: {
          origin: c.origin,
          setupProof: c.setupProof,
          selectedProfileOrNull: null,
          ...(c.mode ? { mode: c.mode } : {}),
        },
        active: null,
        activeProof: c.setupProof,
        activeReceiptIdOrNull: null,
        activeHandoffIdOrNull: null,
        candidateAckReceiptIdOrNull: null,
        candidateSelectionOrNull: null,
      };
      break;
    case 'GM_DESTINATION': {
      if (st.gmDestinationConfirmed || st.active?.kind !== 'GM' || !st.activeProof)
        return s.fail('FOREIGN_OWNER');
      const issued = 'ackReceiptId' in c;
      s.object(c, [
        'operation',
        'commandId',
        'expectedRevision',
        'activeProof',
        issued ? 'ackReceiptId' : 'setupReturnReceiptId',
      ]);
      if (issued) {
        if (
          !st.activeHandoffIdOrNull ||
          !st.activeReceiptIdOrNull ||
          st.activeReceiptIdOrNull !== c.ackReceiptId ||
          c.commandId !== 'host-local-shown:' + c.ackReceiptId
        )
          return s.fail('FOREIGN_OWNER');
      } else if (
        !st.setupReturnReceiptIdOrNull ||
        c.setupReturnReceiptId !== st.setupReturnReceiptIdOrNull ||
        c.commandId !== 'host-local-setup-shown:' + c.setupReturnReceiptId
      )
        return s.fail('FOREIGN_OWNER');
      next = { ...next, gmDestinationConfirmed: true };
      break;
    }
    case 'PROFILE':
      checkProfile(c.profile);
      if (
        !st.setupOrNull ||
        !s.same(st.setupOrNull.origin, c.origin) ||
        st.profiles.some((p) => p.targetLocalOwnerId === c.profile.targetLocalOwnerId)
      )
        return s.fail('FOREIGN_OWNER');
      // The signed PROFILE event already has a distinct durable UUID on every installation.
      // Using it to address the input lane creates neither a tab nor a controller binding.
      h.profileSeats.set(c.profile.targetLocalOwnerId, s.uuid(r.receiptId));
      next = {
        ...next,
        profiles: [...st.profiles, c.profile],
        setupOrNull: { ...st.setupOrNull, selectedProfileOrNull: c.profile },
      };
      break;
    case 'RETURN_SETUP': {
      const setup = st.setupOrNull;
      if (
        !setup ||
        !c.activeProof ||
        !h.setupAuthority ||
        setup.mode === 'BIND_EXISTING' ||
        !['CMP-009', 'PLY-027'].includes(c.formId)
      )
        return s.fail('FOREIGN_OWNER');
      next = {
        ...next,
        setupOrNull: null,
        active: { kind: 'GM', origin: setup.origin, destinationFormId: c.formId },
        activeReceiptIdOrNull: h.setupAuthority.receipt,
        activeHandoffIdOrNull: h.setupAuthority.handoff,
        setupReturnReceiptIdOrNull: r.receiptId,
      };
      h.setupAuthority = null;
      break;
    }
    case 'SELECT_PROFILE': {
      const profile = st.profiles.find((p) => p.targetLocalOwnerId === c.targetLocalOwnerId);
      if (
        !st.setupOrNull ||
        !profile ||
        pendingImport(h, profile.targetLocalOwnerId, st.setupOrNull.origin.campaignId)
      )
        return s.fail('FOREIGN_OWNER');
      next = { ...next, setupOrNull: { ...st.setupOrNull, selectedProfileOrNull: profile } };
      break;
    }
    case 'BEGIN_IMPORT':
      next = beginImport(h, c, r, signature);
      break;
    case 'SHOW_IMPORT':
    case 'RESTORE_IMPORT':
    case 'RETURN_IMPORT': {
      const source = st.active;
      if (
        source?.kind !== 'CANDIDATE' ||
        !source.imported ||
        !c.activeProof ||
        !st.activeHandoffIdOrNull ||
        !st.activeReceiptIdOrNull
      )
        return s.fail('FOREIGN_OWNER');
      const imported = source.imported;
      const first = imported.destinationFormId === 'NET-028';
      if (c.operation === 'SHOW_IMPORT') {
        if (
          !first ||
          st.importDelivered ||
          c.commandId !== 'host-import-shown:' + st.activeReceiptIdOrNull
        )
          return s.fail('FOREIGN_OWNER');
        next = { ...next, importDelivered: true };
        break;
      }
      if (c.operation === 'RESTORE_IMPORT') {
        if (!first) return s.fail('FOREIGN_OWNER');
        next = importCurtain(
          st,
          r,
          signature,
          { kind: 'GM', origin: source.origin, destinationFormId: 'GM-002' },
          source,
          'CLAIM',
        );
        break;
      }
      const receipt = importOwnerReceiptValue(c.receipt);
      if (
        !sameOffer(imported, receipt) ||
        (first
          ? !st.importDelivered || 'admissionReceiptId' in c
          : receipt.decision !== 'CLAIM' ||
            receipt.ownerClaimReceiptId !== imported.ownerClaimReceiptIdOrNull ||
            !c.admissionReceiptId)
      )
        return s.fail('FOREIGN_OWNER');
      if (first && receipt.decision === 'CLAIM')
        h.importClaims.set(receipt.ownerClaimReceiptId, { origin: source.origin, imported });
      rememberIssuer(h, c, imported);
      next = importCurtain(
        st,
        r,
        signature,
        source,
        {
          kind: 'GM',
          origin: source.origin,
          destinationFormId: receipt.decision === 'CLAIM' ? 'NET-017' : 'GM-002',
        },
        'GM_RETURN',
        {
          imported,
          receiptOrNull: receipt,
          ...(first ? {} : { admissionReceiptId: s.uuid(c.admissionReceiptId) }),
        },
      );
      break;
    }
    case 'BEGIN': {
      checkTarget(c.target);
      if (c.target.kind === 'CANDIDATE' && c.target.imported) return s.fail('FOREIGN_OWNER');
      const origin = st.setupOrNull?.origin ?? st.active?.origin;
      if (!origin || !s.same(origin, c.target.origin)) return s.fail('FOREIGN_OWNER');
      if (
        (c.target.kind === 'SELECTOR' &&
          (st.setupOrNull?.mode !== 'BIND_EXISTING' ||
            !s.same(st.setupOrNull.selectedProfileOrNull, c.target.profile))) ||
        (st.setupOrNull?.mode === 'BIND_EXISTING' &&
          c.target.kind === 'CANDIDATE' &&
          !s.same(st.setupOrNull.selectedProfileOrNull, c.target.profile)) ||
        ((st.active?.kind === 'SELECTOR' || st.setupOrNull?.mode === 'BIND_EXISTING') &&
          c.target.kind === 'GM' &&
          c.target.destinationFormId !== origin.returnFormId)
      )
        return s.fail('FOREIGN_OWNER');
      const released = releasedCandidateScope(h, c);
      if (released !== null) {
        const binding = h.scopes.find((scope) => scope.networkScopeId === released);
        if (
          st.candidateSelectionOrNull?.formId !== (c.retireReturnFrom ? 'NET-003' : 'APP-003') ||
          st.active?.kind !== 'CANDIDATE' ||
          !binding ||
          binding.released ||
          binding.ownerId !== st.active.profile.targetLocalOwnerId ||
          binding.candidateAckReceiptId !== st.candidateAckReceiptIdOrNull
        )
          return s.fail('FOREIGN_OWNER');
        binding.released = true;
        if (c.retireReturnFrom === 'NET-007') binding.terminal = st.active;
      }
      const source: HostLocalSeatTarget = st.active ?? {
        kind: 'GM',
        origin,
        destinationFormId: origin.returnFormId,
      };
      if (c.target.kind !== 'GM') {
        verifiedProfile(st, c.target.profile);
        if (pendingImport(h, c.target.profile.targetLocalOwnerId, origin.campaignId))
          return s.fail('FOREIGN_OWNER');
        if (
          st.setupOrNull?.selectedProfileOrNull &&
          !s.same(st.setupOrNull.selectedProfileOrNull, c.target.profile)
        )
          return s.fail('FOREIGN_OWNER');
        if (
          !st.setupOrNull &&
          source.kind !== 'GM' &&
          !(
            source.kind === 'PLAYER' &&
            c.target.kind === 'PLAYER' &&
            st.activeReceiptIdOrNull &&
            st.activeHandoffIdOrNull &&
            source.localControllerSeatId !== c.target.localControllerSeatId
          )
        )
          return s.fail('FOREIGN_OWNER');
        if (st.setupOrNull && c.target.kind !== 'CANDIDATE' && c.target.kind !== 'SELECTOR')
          return s.fail('FOREIGN_OWNER');
        if (c.target.kind === 'CANDIDATE') {
          const scope = c.target.networkScopeIdOrNull;
          const linked = h.scopes.find((q) => q.networkScopeId === scope);
          const ownerId = c.target.profile.targetLocalOwnerId;
          const usedScope = h.scopes.some(
            (q) => !q.released && q.ownerId === ownerId && q.campaignId === origin.campaignId,
          );
          const returned = h.returnedProfiles.get(ownerId + '/' + origin.campaignId);
          const canResume =
            source.kind === 'GM' && !!returned && s.same(origin, returned) && !usedScope;
          if (c.target.basis === 'EXISTING_OWNER_LIBRARY') {
            if (
              st.setupOrNull?.mode !== 'BIND_EXISTING' ||
              !s.same(st.setupOrNull.selectedProfileOrNull, c.target.profile) ||
              scope !== null ||
              c.target.requestOrNull !== null ||
              pendingBinding(h, ownerId, origin.campaignId) ||
              !Array.from(h.characters.values()).includes(ownerId)
            )
              return s.fail('FOREIGN_OWNER');
          }
          if (
            (st.setupOrNull &&
              (scope !== null ||
                c.target.requestOrNull !== null ||
                (c.target.basis === undefined &&
                  (usedScope || Array.from(h.characters.values()).includes(ownerId))))) ||
            (!st.setupOrNull &&
              (!scope || !c.target.requestOrNull) &&
              !(scope === null && c.target.requestOrNull === null && canResume)) ||
            (scope !== null &&
              (!linked ||
                (linked.released && !s.same(linked.terminal ?? null, c.target)) ||
                linked.ownerId !== c.target.profile.targetLocalOwnerId ||
                linked.campaignId !== origin.campaignId))
          )
            return s.fail('FOREIGN_OWNER');
        }
      } else if (!st.setupOrNull && source.kind === 'GM') return s.fail('FOREIGN_OWNER');
      h.setupAuthority = null;
      next = {
        ...next,
        setupOrNull: null,
        active: null,
        activeProof: null,
        activeReceiptIdOrNull: null,
        activeHandoffIdOrNull: null,
        candidateAckReceiptIdOrNull: null,
        candidateSelectionOrNull: null,
        pending: {
          handoffId: r.handoffId,
          signedReturnContext: signature,
          source,
          target: c.target,
          ...(c.target.kind === 'GM' &&
          (source.kind === 'SELECTOR' || st.setupOrNull?.mode === 'BIND_EXISTING')
            ? { bindingPhase: 'GM_RETURN' as const }
            : {}),
        },
      };
      break;
    }
    case 'DEFER_BINDING':
    case 'CANCEL_CURTAIN': {
      const p = st.pending;
      if (p?.importPhase) {
        if (
          c.operation !== 'CANCEL_CURTAIN' ||
          p.importPhase !== 'CLAIM' ||
          p.source.kind !== 'GM' ||
          p.target.kind !== 'CANDIDATE' ||
          p.target.imported?.destinationFormId !== 'NET-028' ||
          p.handoffId !== c.handoffId ||
          p.signedReturnContext !== c.signedReturnContext
        )
          return s.fail('FOREIGN_OWNER');
        next = importCurtain(
          st,
          r,
          signature,
          p.source,
          { kind: 'GM', origin: p.source.origin, destinationFormId: 'GM-002' },
          'GM_RETURN',
          { imported: p.target.imported, receiptOrNull: null },
        );
        break;
      }
      if (
        !p ||
        p.handoffId !== c.handoffId ||
        p.signedReturnContext !== c.signedReturnContext ||
        (p.source.kind !== 'GM' &&
          !(c.operation === 'DEFER_BINDING' && p.source.kind === 'SELECTOR')) ||
        p.source.origin.returnFormId !== 'CMP-009' ||
        (p.target.kind !== 'SELECTOR' &&
          (p.target.kind !== 'CANDIDATE' ||
            p.target.requestOrNull !== null ||
            p.target.networkScopeIdOrNull !== null)) ||
        (c.operation === 'DEFER_BINDING'
          ? !p.pendingContinuationId ||
            p.pendingContinuationId !== c.pendingContinuationId ||
            !st.bindingContinuations.some(
              (row) => row.pendingContinuationId === c.pendingContinuationId,
            )
          : p.pendingContinuationId !== undefined) ||
        !s.same(p.source.origin, p.target.origin)
      )
        return s.fail('FOREIGN_OWNER');
      // Cancellation keeps the GM as both endpoints. The signed original curtain identifies its basis.
      h.cancelledLibraryReturnId =
        c.operation === 'CANCEL_CURTAIN' &&
        p.target.kind === 'CANDIDATE' &&
        p.target.basis === 'EXISTING_OWNER_LIBRARY'
          ? r.handoffId
          : null;
      next = {
        ...next,
        pending: {
          handoffId: r.handoffId,
          signedReturnContext: signature,
          source: p.source,
          ...(p.target.kind === 'SELECTOR' || c.operation === 'DEFER_BINDING'
            ? { bindingPhase: 'GM_RETURN' as const }
            : {}),
          target: {
            kind: 'GM',
            origin: p.source.origin,
            destinationFormId: p.source.origin.returnFormId,
          },
        },
      };
      break;
    }
    case 'ACK': {
      const pending = st.pending;
      if (
        !pending ||
        pending.handoffId !== c.handoffId ||
        pending.signedReturnContext !== c.signedReturnContext ||
        r.handoffId !== c.handoffId
      )
        return s.fail('FOREIGN_OWNER');
      s.hash(c.recipientProof);
      if (c.decision !== 'ACTIVATE_TARGET' && c.decision !== 'RETURN_INITIATOR')
        return s.fail('INVALID_INPUT');
      const active = pending.target;
      h.importAck = pending.importPhase || active.kind === 'PLAYER' ? r : null;
      if (pending.importPhase === 'ADMISSION') {
        if (active.kind !== 'CANDIDATE' || !active.imported) return s.fail('FOREIGN_OWNER');
        const { imported } = active;
        // A GM rejection is a terminal delivery too. It must not reappear in NET-017.
        h.importAdmissions.set(s.uuid(imported.ownerClaimReceiptIdOrNull), {
          imported,
          handoffId: c.handoffId,
        });
        next = { ...next, importDelivered: true };
      }
      if (pending.pendingContinuationId !== undefined) {
        const continuation = st.bindingContinuations.find(
          (row) => row.pendingContinuationId === pending.pendingContinuationId,
        );
        if (
          !continuation ||
          active.kind !== 'CANDIDATE' ||
          continuation.targetLocalOwnerId !== active.profile.targetLocalOwnerId ||
          continuation.targetProfileLabel !== active.profile.targetProfileLabel ||
          !s.same(h.bindingOrigins.get(continuation.pendingContinuationId), active.origin)
        )
          return s.fail('FOREIGN_OWNER');
        next = {
          ...next,
          bindingContinuations: st.bindingContinuations.filter((row) => row !== continuation),
        };
        h.bindingOrigins.delete(continuation.pendingContinuationId);
      }
      if (active.kind === 'SELECTOR')
        next = {
          ...next,
          selectorOrNull: {
            contextId: s.uuid(r.selectorContextId),
            selectorHandoffReceiptId: r.receiptId,
            signedReturnContext: pending.signedReturnContext,
            selectionRevision: r.revision,
            formId: 'APP-004',
            selectedFinals: [],
          },
        };
      if (c.role !== (active.kind === 'GM' ? 'gm' : 'player') || h.usedProofs.has(c.recipientProof))
        return s.fail('FOREIGN_OWNER');
      h.usedProofs.add(c.recipientProof);
      const gmReturn =
        active.kind === 'GM' &&
        (pending.importPhase === 'GM_RETURN' ||
          (active.destinationFormId === 'CMP-009' && active.origin.returnFormId === 'CMP-009'));
      if ((c.decision === 'RETURN_INITIATOR') !== gmReturn) return s.fail('FOREIGN_OWNER');
      h.cancelledLibraryReturnId = null;
      if (
        gmReturn &&
        pending.source.kind === 'CANDIDATE' &&
        pending.source.basis === undefined &&
        !pending.source.requestOrNull
      )
        h.returnedProfiles.set(
          pending.source.profile.targetLocalOwnerId + '/' + active.origin.campaignId,
          active.origin,
        );
      if (active.kind === 'CANDIDATE' && !active.imported)
        h.returnedProfiles.delete(
          active.profile.targetLocalOwnerId + '/' + active.origin.campaignId,
        );
      const linked =
        active.kind === 'CANDIDATE'
          ? h.scopes.find((q) => q.networkScopeId === active.networkScopeIdOrNull)
          : undefined;
      const candidateAck =
        active.kind === 'CANDIDATE' ? (linked?.candidateAckReceiptId ?? r.receiptId) : null;
      const selection =
        active.kind === 'CANDIDATE' && !active.imported
          ? {
              formId:
                active.networkScopeIdOrNull === null ? ('APP-004' as const) : ('NET-003' as const),
              selectedSourceUuids: [],
            }
          : null;
      if (active.kind === 'CANDIDATE' && !active.imported)
        h.cursors.delete(active.profile.targetLocalOwnerId);
      next = {
        ...next,
        pending: null,
        active,
        activeProof: c.recipientProof,
        activeReceiptIdOrNull: r.receiptId,
        activeHandoffIdOrNull: c.handoffId,
        candidateAckReceiptIdOrNull: candidateAck,
        candidateFromBinding:
          active.kind === 'CANDIDATE' &&
          (pending.pendingContinuationId !== undefined || linked?.fromBinding === true),
        candidateSelectionOrNull: selection,
      };
      break;
    }
    case 'SELECT_BINDING': {
      const { selector } = verifiedSelector(st, c);
      checkBindingFinals(c.selectedFinals, h.characters);
      next = {
        ...next,
        selectorOrNull: {
          ...selector,
          selectedFinals: c.selectedFinals,
          selectionRevision: r.revision,
          formId: 'APP-003',
        },
      };
      break;
    }
    case 'BIND': {
      const { active: target } = verifiedSelector(st, c);
      const p = c.payload,
        binding = r.binding;
      if (
        !binding ||
        binding.bindingReceiptId !== r.receiptId ||
        binding.targetLocalOwnerId !== p.targetLocalOwnerId ||
        binding.targetProfileLabel !== p.targetProfileLabel ||
        !s.same(binding.selectedFinals, p.selectedFinals)
      )
        return s.fail('FOREIGN_OWNER');
      checkBindingFinals(p.selectedFinals, h.characters);
      s.uuid(binding.grantId);
      const id = s.uuid(binding.pendingContinuationId);
      for (const row of p.selectedFinals) h.characters.set(row.sourceUuid, p.targetLocalOwnerId);
      h.bindingOrigins.set(id, target.origin);
      h.returnedProfiles.delete(p.targetLocalOwnerId + '/' + target.origin.campaignId);
      next = {
        ...next,
        active: null,
        activeProof: null,
        activeReceiptIdOrNull: null,
        activeHandoffIdOrNull: null,
        bindingContinuations: [
          ...st.bindingContinuations,
          { ...target.profile, pendingContinuationId: id },
        ],
        pending: bindingTarget(target, target.profile, id, r, signature),
      };
      break;
    }
    case 'RESUME_BINDING': {
      const continuation = st.bindingContinuations.find((row) => s.same(row, c.continuation));
      const gm = st.active;
      if (
        !continuation ||
        gm?.kind !== 'GM' ||
        !s.same(gm.origin, c.origin) ||
        pendingImport(h, continuation.targetLocalOwnerId, c.origin.campaignId) ||
        !s.same(h.bindingOrigins.get(continuation.pendingContinuationId), c.origin)
      )
        return s.fail('FOREIGN_OWNER');
      const { targetLocalOwnerId, targetProfileLabel } = continuation;
      next = {
        ...next,
        active: null,
        activeProof: null,
        activeReceiptIdOrNull: null,
        activeHandoffIdOrNull: null,
        gmDestinationConfirmed: false,
        pending: bindingTarget(
          gm,
          { targetLocalOwnerId, targetProfileLabel },
          continuation.pendingContinuationId,
          r,
          signature,
        ),
      };
      break;
    }
    case 'BIRTH':
    case 'SCOPE': {
      if (
        st.active?.kind !== 'CANDIDATE' ||
        !c.activeProof ||
        st.candidateAckReceiptIdOrNull !== c.candidateAckReceiptId
      )
        return s.fail('FOREIGN_OWNER');
      const ownerId = st.active.profile.targetLocalOwnerId;
      if (c.operation === 'BIRTH') {
        s.uuid(c.localCharacterId);
        s.text(c.checkpointId);
        if (h.characters.has(c.localCharacterId)) return s.fail('FOREIGN_OWNER');
        h.characters.set(c.localCharacterId, ownerId);
        h.cursors.set(ownerId, { localCharacterId: c.localCharacterId, formId: 'CHR-010' });
      } else {
        s.uuid(c.networkScopeId);
        if (
          h.scopes.some(
            (q) =>
              q.networkScopeId === c.networkScopeId ||
              q.candidateAckReceiptId === c.candidateAckReceiptId,
          )
        )
          return s.fail('FOREIGN_OWNER');
        h.scopes.push({
          networkScopeId: c.networkScopeId,
          candidateAckReceiptId: c.candidateAckReceiptId,
          ownerId,
          campaignId: st.active.origin.campaignId,
          ...(st.candidateFromBinding ? { fromBinding: true } : {}),
        });
        next = {
          ...next,
          candidateSelectionOrNull: {
            formId: 'NET-003',
            selectedSourceUuids: st.candidateSelectionOrNull?.selectedSourceUuids ?? [],
            ...networkEntry(c, 'host-local-scope:'),
          },
          active: { ...st.active, networkScopeIdOrNull: c.networkScopeId },
        };
      }
      break;
    }
    case 'PROMOTE':
      checkTarget(c.target);
      if (
        st.active?.kind !== 'CANDIDATE' ||
        !c.activeProof ||
        !s.same(st.active.profile, c.target.profile) ||
        !s.same(st.active.origin, c.target.origin) ||
        !s.same(st.active.imported ?? null, c.target.imported ?? null) ||
        !st.active.networkScopeIdOrNull
      )
        return s.fail('FOREIGN_OWNER');
      if (st.active.imported) {
        if (c.target.destinationFormId !== 'NET-006') return s.fail('FOREIGN_OWNER');
        rememberIssuer(h, c, st.active.imported);
      }
      next = {
        ...next,
        active: c.target,
        candidateAckReceiptIdOrNull: null,
        candidateSelectionOrNull: null,
      };
      break;
    case 'CURSOR': {
      if (st.active?.kind !== 'CANDIDATE' || !c.activeProof) return s.fail('FOREIGN_OWNER');
      const owner = st.active.profile.targetLocalOwnerId;
      if (c.localCharacterId === null) {
        if (c.formId !== 'APP-004' || c.postSaveScopeId !== undefined)
          return s.fail('INVALID_INPUT');
        h.cursors.delete(owner);
      } else {
        const formId = FORM_IDS.find(
          (f) =>
            f === c.formId &&
            (f.startsWith('CHR-') ||
              (c.postSaveScopeId !== undefined && (f === 'APP-009' || f === 'APP-010'))),
        );
        if (!formId || h.characters.get(c.localCharacterId) !== owner)
          return s.fail('FOREIGN_OWNER');
        h.cursors.set(owner, {
          localCharacterId: c.localCharacterId,
          formId,
          ...(c.postSaveScopeId === undefined
            ? {}
            : { postSaveScopeId: s.text(c.postSaveScopeId) }),
        });
      }
      break;
    }
    case 'SELECTION': {
      const active = st.active;
      if (
        active?.kind !== 'CANDIDATE' ||
        !c.activeProof ||
        !Array.isArray(c.selectedSourceUuids) ||
        c.selectedSourceUuids.length > 3 ||
        new Set(c.selectedSourceUuids).size !== c.selectedSourceUuids.length ||
        !['APP-003', 'APP-004', 'NET-003'].includes(c.formId) ||
        (c.formId === 'NET-003' && !active.networkScopeIdOrNull) ||
        c.selectedSourceUuids.some(
          (id: unknown) =>
            typeof id !== 'string' || h.characters.get(id) !== active.profile.targetLocalOwnerId,
        )
      )
        return s.fail('FOREIGN_OWNER');
      h.cursors.delete(active.profile.targetLocalOwnerId);
      next = {
        ...next,
        candidateSelectionOrNull: {
          selectedSourceUuids: c.selectedSourceUuids,
          formId: c.formId,
          ...(c.formId === 'NET-003' ? networkEntry(c, 'host-local-network:') : {}),
        },
      };
      break;
    }
    default:
      return s.fail();
  }
  if (c.operation === 'ACK' || c.operation === 'SETUP' || c.operation === 'BEGIN')
    next = { ...next, gmDestinationConfirmed: false };
  if (c.operation !== 'RETURN_SETUP' && next.setupReturnReceiptIdOrNull !== null)
    next = { ...next, setupReturnReceiptIdOrNull: null };
  if (next.active?.kind !== 'SELECTOR') next = { ...next, selectorOrNull: null };
  if (next.active?.kind !== 'CANDIDATE') {
    next = { ...next, candidateContextIdOrNull: null, candidateFromBinding: false };
  } else if (c.operation === 'ACK' && next.active?.kind === 'CANDIDATE') {
    next = { ...next, candidateContextIdOrNull: s.uuid(r.candidateContextId) };
  }
  h.state = next;
}
function history(db: Db, device: string, commandId?: string): History {
  let installationId: string | undefined;
  const h: History = {
    state: empty(),
    profileSeats: new Map(),
    importOffers: new Set(),
    importClaims: new Map(),
    importAdmissions: new Map(),
    importIssuers: new Map(),
    importAck: null,
    scopes: [],
    returnedProfiles: new Map(),
    bindingOrigins: new Map(),
    bindingReceipts: new Map(),
    characters: new Map(),
    cursors: new Map(),
    usedProofs: new Set(),
    gmOriginProofs: new Set(),
    cancelledLibraryReturnId: null,
    found: null,
    digest: null,
    setupAuthority: null,
  };
  for (const event of readSeatEvents(db, device)) {
    if ('hostLocal' in event.body) {
      const body = event.body as HostBody;
      if (body.hostLocal !== 1) return s.fail();
      if (
        body.command.operation === 'BEGIN_IMPORT' &&
        (body.command.imported.address.controllingDeviceId !== device ||
          body.command.imported.deliveryId !== body.receipt.receiptId)
      )
        return s.fail('FOREIGN_OWNER');
      const libraryEntry =
        body.command.operation === 'BEGIN' &&
        body.command.target.kind === 'CANDIDATE' &&
        body.command.target.basis === 'EXISTING_OWNER_LIBRARY';
      if (libraryEntry !== (body.receipt.ownerLibraryInstallationId !== undefined)) return s.fail();
      if (libraryEntry) {
        installationId ??= readDeviceInstallationIdentity(db, device)?.keyFingerprintSha256;
        if (body.receipt.ownerLibraryInstallationId !== installationId)
          return s.fail('FOREIGN_OWNER');
      }
      if ((body.command.operation === 'BIND') !== (body.receipt.binding !== undefined))
        return s.fail();
      if (body.command.operation === 'BIND' && body.command.payload.deviceId !== device)
        return s.fail('FOREIGN_OWNER');
      const released = releasedCandidateScope(h, body.command);
      const submitted = bindingSubmitReturn(h, body.command);
      const bindingAck = body.receipt.bindingSubmitAck;
      if (
        Boolean(submitted) !== Boolean(bindingAck) ||
        (submitted &&
          bindingAck &&
          acknowledgedEventsHash(db, device, submitted.networkScopeId, bindingAck.eventId) !==
            bindingAck.eventsSha256)
      )
        return s.fail();
      const source = body.command.operation === 'BEGIN' ? body.command.retireReturnFrom : undefined;
      const cancelled = source === 'NET-003';
      const proof = body.receipt.cancelledRequest;
      if (
        cancelled !== (proof !== undefined) ||
        (source === 'NET-007' && released !== null) !==
          (body.receipt.terminalReturnSha256 !== undefined)
      )
        return s.fail();
      if (
        body.receipt.terminalReturnSha256 &&
        body.command.operation === 'BEGIN' &&
        body.command.retireNavigation
      ) {
        const e = s.at(
          db,
          'local_admission_event',
          'event_id',
          'navigation:' + body.command.retireNavigation.navigationRequestId,
        );
        if (
          !e ||
          h.state.active?.kind !== 'CANDIDATE' ||
          e['request_id'] !== h.state.active.requestOrNull?.requestId ||
          s.sha(s.canonical(s.checked(e))) !== body.receipt.terminalReturnSha256
        )
          return s.fail();
      }
      if (released !== null) {
        if (
          proof &&
          acknowledgedEventsHash(
            db,
            device,
            released,
            proof.submitAckEventId,
            proof.cancelAckEventId,
          ) !== proof.acknowledgedEventsSha256
        )
          return s.fail();
        const ids = closeIds(body.receipt.receiptId, source);
        const close = readLocalNetworkTabCloseByCommandId(db, device, ids.closeCommandId);
        if (
          !close ||
          close.receipt.networkScopeId !== released ||
          close.receipt.closeReceiptId !== ids.closeReceiptId
        )
          return s.fail();
        if (s.sha(s.canonical(close)) !== body.receipt.closedTabReceiptSha256) return s.fail();
      } else if (body.receipt.closedTabReceiptSha256 !== undefined) return s.fail();
      transition(h, body.command, body.receipt, event.signature);
      if (body.command.operation === 'BIND') {
        h.bindingReceipts.set(body.command.commandId, {
          selectorProof: s.hash(body.command.activeProof),
          installationId: body.command.payload.installationId,
          receipt: body.receipt,
        });
      }
      if (body.receipt.commandId === commandId) h.found = body;
    } else {
      if (event.body.receipt.commandId === commandId) return s.fail('IDEMPOTENCY_CONFLICT');
      if (event.body.receipt.kind === 'ACK')
        h.usedProofs.add(s.hash(s.object(event.body.command)['recipientProof']));
      h.state = {
        ...empty(),
        profiles: h.state.profiles,
        bindingContinuations: h.state.bindingContinuations,
        revision: event.body.receipt.revision,
      };
      h.setupAuthority = null;
    }
    h.digest = event.digest;
  }
  return h;
}
export function readHostLocalSeatHandoff(db: Db, device: string): HostLocalSeatHandoff {
  return structuredClone(ownershipIndex(db, device)?.state ?? empty());
}
export function hostLocalSeatPresentAtStartup(db: Db): boolean {
  const probe = () => {
    if (!ordinaryHandoffPresentAtStartup(db)) return false;
    // Device reset keeps old journals and keys. Only the current installation
    // can authenticate its chain or supply an active delivery.
    const device = loadDeviceId(db);
    const state = readHostLocalSeatHandoff(db, device);
    return Boolean(state.active || state.setupOrNull || state.pending);
  };
  return s.safe(() => (db.inTransaction ? probe() : db.transaction(probe).deferred()));
}
type OwnershipIndex = Pick<
  History,
  | 'state'
  | 'profileSeats'
  | 'importClaims'
  | 'importAdmissions'
  | 'importIssuers'
  | 'importAck'
  | 'scopes'
  | 'characters'
  | 'returnedProfiles'
  | 'cursors'
  | 'bindingOrigins'
  | 'bindingReceipts'
> & {
  terminalRead: { requestId: string; value: ReturnType<typeof readLocalAdmissionTerminal> } | null;
};
const ownershipIndexes = new WeakMap<
  Db,
  { device: string; changes: bigint; version: bigint; schema: bigint; index: OwnershipIndex | null }
>();
function withOwnershipIndex<T>(
  db: Db,
  device: string,
  select: (index: OwnershipIndex | null, cacheable: boolean) => T,
): T {
  const nested = db.inTransaction;
  const read = () => {
    // total_changes covers this connection (even on rollback); data_version covers other writers.
    // Only publish a cache entry from our own read transaction, never from a caller's tentative writes.
    const stamp = db
      .prepare<[], { changes: bigint; version: bigint; schema: bigint }>(
        'SELECT total_changes() AS changes, data_version AS version,schema_version AS schema FROM pragma_data_version,pragma_schema_version',
      )
      .safeIntegers()
      .get();
    if (!stamp) return s.fail();
    const known = ownershipIndexes.get(db);
    if (
      known?.device === device &&
      known.changes === stamp.changes &&
      known.version === stamp.version &&
      known.schema === stamp.schema
    )
      return select(known.index, !nested);
    const index = seatHandoffJournalPresent(db)
      ? s.read(db, device, () => {
          const {
            profileSeats,
            importClaims,
            importAdmissions,
            importIssuers,
            importAck,
            scopes,
            characters,
            returnedProfiles,
            state,
            cursors,
            bindingOrigins,
            bindingReceipts,
          } = history(db, device);
          return {
            profileSeats,
            importClaims,
            importAdmissions,
            importIssuers,
            importAck,
            scopes,
            characters,
            returnedProfiles,
            state,
            cursors,
            bindingOrigins,
            bindingReceipts,
            terminalRead: null,
          };
        })
      : null;
    const result = select(index, !nested);
    if (!nested) ownershipIndexes.set(db, { device, ...stamp, index });
    return result;
  };
  return nested ? read() : db.transaction(read).deferred();
}
function ownershipIndex(db: Db, device: string) {
  return withOwnershipIndex(db, device, (index) => index);
}
/** A PROFILE is local to this installation. The offer layer checks availability in this campaign. */
export function readHostImportRecipients(
  db: Db,
  campaignId: string,
): readonly (HostSeatProfile & { localControllerSeatId: string })[] {
  s.uuid(campaignId);
  if (!seatHandoffJournalPresent(db)) return [];
  const device = loadDeviceId(db);
  return withOwnershipIndex(db, device, (index) => {
    if (!index) return [];
    const seats = new Set<string>();
    return index.state.profiles.map((profile) => {
      const localControllerSeatId =
        index.profileSeats.get(profile.targetLocalOwnerId) ?? s.fail('FOREIGN_OWNER');
      if (seats.has(localControllerSeatId)) return s.fail('FOREIGN_OWNER');
      seats.add(localControllerSeatId);
      return { ...profile, localControllerSeatId };
    });
  });
}
export function readHostImportIssuer(
  db: Db,
  device: string,
  activeProof: string,
  commandId: string,
) {
  const saved = ownershipIndex(db, device)?.importIssuers.get('host-import:' + commandId);
  return saved && saved.proof === activeProof ? structuredClone(saved.issuer) : null;
}
export function readHostImportAck(
  db: Db,
  device: string,
  recipientProof: string,
  commandId: string,
) {
  const index = ownershipIndex(db, device);
  if (!index?.importAck) return null;
  const { state, importAck } = index;
  return state.activeProof === recipientProof &&
    state.activeHandoffIdOrNull === importAck.handoffId &&
    state.activeReceiptIdOrNull === importAck.receiptId &&
    importAck.commandId === commandId
    ? structuredClone(importAck)
    : null;
}
export function hasHostImportAdmissionSeat(db: Db, device: string, ownerClaimReceiptId: string) {
  return ownershipIndex(db, device)?.importAdmissions.has(ownerClaimReceiptId) === true;
}
export function readHostImportAdmissionSeat(
  db: Db,
  device: string,
  ownerClaimReceiptId: string,
  admissionHandoffId: string,
) {
  const ack = ownershipIndex(db, device)?.importAdmissions.get(ownerClaimReceiptId);
  return ack?.handoffId === admissionHandoffId && ack.imported.destinationFormId === 'NET-027'
    ? structuredClone(ack.imported)
    : null;
}
/** A lost reply can be read by its issuing selector without granting that selector a current delivery. */
export function readHostBindingReceiptForSelector(
  db: Db,
  device: string,
  commandId: string,
  selectorProof: string,
) {
  const saved = ownershipIndex(db, device)?.bindingReceipts.get(commandId);
  if (
    !saved ||
    saved.selectorProof !== selectorProof ||
    readDeviceInstallationIdentity(db, device)?.keyFingerprintSha256 !== saved.installationId
  )
    return null;
  return structuredClone(saved.receipt);
}
export function readHostBindingContinuations(
  db: Db,
  device: string,
  origin: HostSeatOrigin,
): readonly HostBindingContinuation[] {
  const index = ownershipIndex(db, device);
  if (!index) return [];
  return structuredClone(
    index.state.bindingContinuations.filter(
      (row) =>
        s.same(index.bindingOrigins.get(row.pendingContinuationId), origin) &&
        !pendingImport(index, row.targetLocalOwnerId, origin.campaignId),
    ),
  );
}
/** A GM rejection is still owed to this profile until the addressed NET-007 ACK.
 * The matching admission delivery itself must be allowed to settle that claim. */
function pendingImport(
  index: Pick<History, 'importClaims' | 'importAdmissions'>,
  profileId: string,
  campaignId: string,
  deliveringClaimId: string | null = null,
) {
  for (const [claimId, { imported, origin }] of index.importClaims)
    if (
      claimId !== deliveringClaimId &&
      origin.campaignId === campaignId &&
      imported.address.claimingPlayerId === profileId &&
      !index.importAdmissions.has(claimId)
    )
      return true;
  return false;
}
export function hostLocalProfileHasPendingImport(
  db: Db,
  device: string,
  profileId: string,
  campaignId: string,
): boolean {
  const index = ownershipIndex(db, device);
  return index !== null && pendingImport(index, profileId, campaignId);
}
function pendingBinding(
  index: Pick<History, 'state' | 'bindingOrigins'>,
  profileId: string,
  campaignId: string,
) {
  return index.state.bindingContinuations.some(
    (row) =>
      row.targetLocalOwnerId === profileId &&
      index.bindingOrigins.get(row.pendingContinuationId)?.campaignId === campaignId,
  );
}
export function hostLocalProfileHasPendingBinding(
  db: Db,
  device: string,
  profileId: string,
  campaignId: string,
) {
  const index = ownershipIndex(db, device);
  return index !== null && pendingBinding(index, profileId, campaignId);
}
function currentDeviceFinal(db: Db, device: string, id: string): boolean {
  const final = db.prepare<[string], { lifecycle_state: string }>(
    'SELECT lifecycle_state FROM local_character WHERE local_character_id=?',
  );
  if (
    final.get(id)?.lifecycle_state !== 'FINAL' ||
    readLocalCharacterOwner(db, id)?.ownerDeviceId !== device
  )
    return false;
  loadLocalCharacterCheckpoint(db, id);
  return true;
}
function hasFinal(
  db: Db,
  device: string,
  characters: ReadonlyMap<string, string>,
  profileId: string,
) {
  for (const [id, owner] of characters)
    if (owner === profileId && currentDeviceFinal(db, device, id)) return true;
  return false;
}
export function hostLocalProfileHasFinal(db: Db, device: string, profileId: string) {
  return withOwnershipIndex(
    db,
    device,
    (index) => index !== null && hasFinal(db, device, index.characters, profileId),
  );
}
export function readHostLocalSelectedFinals(
  db: Db,
  device: string,
  profileId: string,
  selected: readonly string[],
): readonly string[] {
  if (!selected.length) return [];
  return withOwnershipIndex(db, device, (index) =>
    selected.filter(
      (id) => index?.characters.get(id) === profileId && currentDeviceFinal(db, device, id),
    ),
  );
}
function verifyCampaignCreator(db: Db, device: string, origin: HostSeatOrigin) {
  readCampaignCreationOrigin(db, origin.gmContextId, origin.campaignId, (owner) => {
    if (owner.ownerDeviceId !== device) s.fail('FOREIGN_OWNER');
  });
}
function verifyCurrentCampaign(db: Db, device: string, origin: HostSeatOrigin, advancing = false) {
  const cursor = readCampaignCreationCursor(db, origin.gmContextId);
  // During the CLAIM/ACCEPT writer the old checkpoint has already been checked, and the next
  // one will be sealed by commitCampaignCheckpoint after this callback. Read the actual root.
  const lifecycle = advancing
    ? s.at(db, 'campaign', 'campaign_id', origin.campaignId)?.['lifecycle_state']
    : s.object(
        s.object(JSON.parse(loadCampaignCheckpoint(db, origin.campaignId).snapshotJson) as unknown)[
          'campaign'
        ],
      )['lifecycleState'];
  if (
    (lifecycle !== 'PAUSED' && lifecycle !== 'HOSTING') ||
    readActiveLocalGmContext(db, device)?.gmLocalContextId !== origin.gmContextId ||
    cursor.ownerDeviceId !== device ||
    !['QUEUE', 'ADMISSION', 'CAMPAIGN'].includes(cursor.kind) ||
    cursor.targetId !== origin.campaignId
  )
    return s.fail('FOREIGN_OWNER');
  verifyCampaignCreator(db, device, origin);
}
export function hostLocalCampaignBoundarySafe(db: Db, device: string, campaignId: string): boolean {
  // An acknowledged request can wait for the GM of this campaign while another profile uses the device.
  return hostLocalCampaignOperationsSettled(db, device, campaignId, () => false);
}
function profileCanReenter(
  db: Db,
  device: string,
  index: Pick<
    History,
    'scopes' | 'state' | 'characters' | 'bindingOrigins' | 'importClaims' | 'importAdmissions'
  >,
  profileId: string,
  campaignId: string,
) {
  return (
    !pendingBinding(index, profileId, campaignId) &&
    !pendingImport(index, profileId, campaignId) &&
    hasFinal(db, device, index.characters, profileId) &&
    hostLocalCampaignOperationsSettled(db, device, campaignId, (id) =>
      index.scopes.some(
        (scope) =>
          scope.networkScopeId === id &&
          scope.ownerId === profileId &&
          scope.campaignId === campaignId &&
          !scope.released,
      ),
    )
  );
}
export function hostLocalProfileCanReenter(
  db: Db,
  device: string,
  profileId: string,
  campaignId: string,
) {
  return withOwnershipIndex(
    db,
    device,
    (index) => index !== null && profileCanReenter(db, device, index, profileId, campaignId),
  );
}
function campaignRelease(
  db: Db,
  device: string,
  index: Pick<History, 'state'>,
  origin: HostSeatOrigin,
) {
  if (
    index.state.pending ||
    index.state.setupOrNull ||
    index.state.active?.kind !== 'GM' ||
    !s.same(index.state.active.origin, origin)
  )
    return null;
  verifyCampaignCreator(db, device, origin);
  const checkpoint = loadCampaignCheckpoint(db, origin.campaignId);
  const snapshot = s.object(JSON.parse(checkpoint.snapshotJson) as unknown);
  const lifecycle = s.object(snapshot['campaign'])['lifecycleState'];
  if (lifecycle !== 'COMPLETED' && lifecycle !== 'IMMUTABLE_ARCHIVE') return null;
  if (!hostLocalCampaignOperationsSettled(db, device, origin.campaignId)) return null;
  return { origin, checkpointSha256: s.sha(s.canonical(checkpoint)) };
}
export function readHostLocalCampaignRelease(db: Db, device: string, origin: HostSeatOrigin) {
  return withOwnershipIndex(
    db,
    device,
    (index) => index && campaignRelease(db, device, index, origin),
  );
}
export function readHostLocalScopeOwner(db: Db, device: string, scope: string): string | null {
  return (
    ownershipIndex(db, device)?.scopes.find((q) => q.networkScopeId === scope)?.ownerId ?? null
  );
}
export function readHostLocalProfileScope(
  db: Db,
  device: string,
  ownerId: string,
  campaignId?: string,
) {
  const scope = ownershipIndex(db, device)?.scopes.findLast(
    (q) =>
      !q.released &&
      q.ownerId === ownerId &&
      (campaignId === undefined || q.campaignId === campaignId),
  );
  return scope ? { ...scope } : null;
}
export function readHostLocalTerminalApplicants(db: Db, device: string, campaignId: string) {
  return (ownershipIndex(db, device)?.scopes ?? []).flatMap((q) =>
    q.campaignId === campaignId && q.terminal?.requestOrNull
      ? [{ ownerId: q.ownerId, requestId: q.terminal.requestOrNull.requestId }]
      : [],
  );
}
function terminalTarget(
  index: OwnershipIndex | null,
  ownerId: string,
  campaignId: string,
  requestId: string,
) {
  return (
    index?.scopes.find(
      (q) =>
        q.ownerId === ownerId &&
        q.campaignId === campaignId &&
        q.terminal?.requestOrNull?.requestId === requestId,
    )?.terminal ?? null
  );
}
export function readHostLocalTerminalTarget(
  db: Db,
  device: string,
  ownerId: string,
  campaignId: string,
  requestId: string,
) {
  return structuredClone(
    terminalTarget(ownershipIndex(db, device), ownerId, campaignId, requestId),
  );
}
export function readHostLocalTerminalApplicant(
  db: Db,
  device: string,
  ownerId: string,
  campaignId: string,
  requestId: string,
) {
  return withOwnershipIndex(db, device, (index, cacheable) => {
    const target = terminalTarget(index, ownerId, campaignId, requestId);
    if (!index || !target?.networkScopeIdOrNull) return null;
    const cached = index.terminalRead;
    if (cached?.requestId === requestId) return structuredClone({ target, ...cached.value });
    const verified = readLocalAdmissionTerminal(
      db,
      { ownerDeviceId: device, networkScopeId: target.networkScopeIdOrNull },
      requestId,
    );
    if (cacheable) index.terminalRead = { requestId, value: verified };
    return structuredClone({ target, ...verified });
  });
}
export function hostLocalProfileReturnedBeforeSubmit(
  db: Db,
  device: string,
  ownerId: string,
  campaignId: string,
): boolean {
  const index = ownershipIndex(db, device),
    origin = index?.returnedProfiles.get(ownerId + '/' + campaignId);
  return (
    !!index &&
    !!origin &&
    index.state.active?.kind === 'GM' &&
    s.same(index.state.active.origin, origin) &&
    !pendingImport(index, ownerId, campaignId) &&
    !index.scopes.some((q) => !q.released && q.ownerId === ownerId && q.campaignId === campaignId)
  );
}
export function readHostLocalCharacterOwner(db: Db, device: string, id: string): string | null {
  return ownershipIndex(db, device)?.characters.get(id) ?? null;
}
export function readHostLocalOwnedCharacters(
  db: Db,
  device: string,
  ownerId: string,
): readonly string[] {
  return Array.from(ownershipIndex(db, device)?.characters ?? [])
    .filter(([, owner]) => owner === ownerId)
    .map(([id]) => id);
}
export function readHostLocalCharacterCursor(
  db: Db,
  device: string,
  ownerId: string,
): CharacterCursor | null {
  const h = ownershipIndex(db, device);
  return h?.state.active?.kind === 'CANDIDATE' &&
    h.state.active.profile.targetLocalOwnerId === ownerId
    ? structuredClone(h.cursors.get(ownerId) ?? null)
    : null;
}
/** Only APPLY consults the current import links. An old ACK cannot require today's status:
 * the very next event may have settled or revoked the offer. */
function verifyImportMutation(
  db: Db,
  device: string,
  st: HostLocalSeatHandoff,
  c: Command,
  nested: boolean,
) {
  const pending = st.pending;
  const active = st.active;
  const returning =
    c.operation === 'RETURN_IMPORT'
      ? { receiptOrNull: c.receipt, admissionReceiptId: c.admissionReceiptId }
      : c.operation === 'ACK'
        ? pending?.importReturn
        : undefined;
  const imported =
    c.operation === 'BEGIN_IMPORT'
      ? c.imported
      : pending?.importPhase
        ? pending.target.kind === 'CANDIDATE'
          ? pending.target.imported
          : pending.importReturn?.imported
        : active?.kind === 'CANDIDATE'
          ? active.imported
          : undefined;
  if (!imported) return;
  const origin = active?.origin ?? pending?.source.origin;
  const address = imported.address;
  if (!origin || address.controllingDeviceId !== device || address.campaignId !== origin.campaignId)
    return s.fail('FOREIGN_OWNER');
  const advancing =
    nested &&
    (c.operation === 'PROMOTE' ||
      (c.operation === 'RETURN_IMPORT' &&
        c.receipt.decision === 'CLAIM' &&
        imported.destinationFormId === 'NET-028'));
  verifyCurrentCampaign(db, device, origin, advancing);
  if (!hostLocalCampaignBoundarySafe(db, device, origin.campaignId)) return s.fail('UNAVAILABLE');
  const current = readLocalImportRecipient(db, address, imported.handoffIdOrNull);
  if (
    !current ||
    !sameOffer(imported, current) ||
    current.handoffIdOrNull !== imported.handoffIdOrNull ||
    (returning && !s.same(returning.receiptOrNull, current.receiptOrNull))
  )
    return s.fail('FOREIGN_OWNER');
  const claimId = imported.ownerClaimReceiptIdOrNull;
  if (claimId === null) {
    if (!returning && current.receiptOrNull !== null) return s.fail('FOREIGN_OWNER');
  } else {
    const result = readLocalImportResult(db, origin.campaignId, claimId);
    if (
      current.receiptOrNull?.decision !== 'CLAIM' ||
      current.receiptOrNull.ownerClaimReceiptId !== claimId ||
      !result ||
      (returning
        ? result.formId !== 'NET-007' || returning.admissionReceiptId !== result.decisionReceiptId
        : c.operation === 'PROMOTE'
          ? result.formId !== 'NET-006' || c.target.admissionReceiptId !== result.decisionReceiptId
          : result.formId !== imported.destinationFormId)
    )
      return s.fail('FOREIGN_OWNER');
  }
  if (
    c.operation !== 'PROMOTE' &&
    !returning &&
    readHostLocalRoster(db, device, origin.campaignId).some(
      ({ binding, profileOwnerId }) =>
        binding.localControllerSeatId === address.controllerSeat ||
        profileOwnerId === address.claimingPlayerId,
    )
  )
    return s.fail('FOREIGN_OWNER');
}
function commit(db: Db, device: string, c: Command, guard: Guard) {
  const nested = db.inTransaction;
  return s.safe(() =>
    db
      .transaction(() => {
        s.owner(db, device);
        s.text(c.commandId);
        s.integer(c.expectedRevision);
        const h = history(db, device, c.commandId);
        if (h.found) {
          if (!s.same(c, h.found.command)) return s.fail('IDEMPOTENCY_CONFLICT');
          s.guarded(db, guard, h.state, 'REPLAY');
          return { receipt: h.found.receipt, replayed: true };
        }
        // SETUP may leave a finished campaign. All later grants belong to
        // the signed seat history, even while the curtain hides both roles.
        const origin =
          c.operation === 'SETUP'
            ? c.origin
            : (h.state.pending?.target.origin ??
              h.state.setupOrNull?.origin ??
              h.state.active?.origin ??
              s.fail('FOREIGN_OWNER'));
        assertReplicaWritable(db, origin.campaignId);
        if (c.operation === 'SETUP' && c.releaseFrom !== undefined) {
          const prior = campaignRelease(db, device, h, c.releaseFrom.origin);
          if (!prior || !s.same(prior, c.releaseFrom)) return s.fail('FOREIGN_OWNER');
          verifyCurrentCampaign(db, device, c.origin);
        }
        // The BEGIN receipt identifies this delivery in the existing unique journal namespace.
        const receiptId =
          c.operation === 'BEGIN_IMPORT' ? s.uuid(c.imported.deliveryId) : randomUUID();
        let r: SeatEventReceipt = {
          commandId: c.commandId,
          receiptId,
          kind:
            c.operation === 'ACK'
              ? 'ACK'
              : c.operation === 'BEGIN' ||
                  c.operation === 'BEGIN_IMPORT' ||
                  c.operation === 'RETURN_IMPORT' ||
                  c.operation === 'RESTORE_IMPORT' ||
                  c.operation === 'CANCEL_CURTAIN' ||
                  c.operation === 'DEFER_BINDING' ||
                  c.operation === 'RESUME_BINDING' ||
                  c.operation === 'BIND'
                ? 'BEGIN'
                : 'ROSTER',
          revision: h.state.revision + 1,
          handoffId:
            c.operation === 'ACK'
              ? c.handoffId
              : c.operation === 'PROFILE'
                ? c.profile.targetLocalOwnerId
                : c.operation === 'BEGIN_IMPORT' && c.imported.destinationFormId === 'NET-028'
                  ? s.uuid(c.imported.handoffIdOrNull)
                  : randomUUID(),
          ...(c.operation === 'ACK' && h.state.pending?.target.kind === 'CANDIDATE'
            ? { candidateContextId: randomUUID() }
            : {}),
          ...(c.operation === 'ACK' && h.state.pending?.target.kind === 'SELECTOR'
            ? { selectorContextId: randomUUID() }
            : {}),
          ...(c.operation === 'BIND'
            ? {
                binding: {
                  bindingReceiptId: receiptId,
                  grantId: randomUUID(),
                  pendingContinuationId: randomUUID(),
                  targetLocalOwnerId: c.payload.targetLocalOwnerId,
                  targetProfileLabel: c.payload.targetProfileLabel,
                  selectedFinals: c.payload.selectedFinals,
                },
              }
            : {}),
        };
        if (c.operation === 'BIND' || c.operation === 'SELECT_BINDING') {
          verifiedSelector(h.state, c);
          if (c.operation === 'BIND') {
            if (
              c.payload.deviceId !== device ||
              c.payload.installationId !==
                readDeviceInstallationIdentity(db, device)?.keyFingerprintSha256
            )
              return s.fail('FOREIGN_OWNER');
          }
          const rows = c.operation === 'BIND' ? c.payload.selectedFinals : c.selectedFinals;
          checkBindingFinals(rows, h.characters);
          const final = db.prepare<[string], { lifecycle_state: string }>(
            'SELECT lifecycle_state FROM local_character WHERE local_character_id=?',
          );
          for (const row of rows)
            if (
              final.get(row.sourceUuid)?.lifecycle_state !== 'FINAL' ||
              readLocalCharacterOwner(db, row.sourceUuid)?.ownerDeviceId !== device
            )
              return s.fail('FOREIGN_OWNER');
        }
        s.guarded(db, guard, h.state, 'APPLY');
        verifyImportMutation(db, device, h.state, c, nested);
        const submitted = bindingSubmitReturn(h, c);
        if (submitted) {
          const delivery = s.deliveryHistory(
            db,
            { ownerDeviceId: device, networkScopeId: submitted.networkScopeId },
            submitted.commandId,
          );
          const header = delivery.current.requestOrNull;
          const ack = delivery.outbox?.acknowledgementOrNull;
          const event = delivery.acknowledgementEvent;
          if (
            !header ||
            header.closureOrNull ||
            header.submitCommandId !== submitted.commandId ||
            delivery.outbox?.intent.operation !== 'SUBMIT' ||
            ack?.operation !== 'SUBMIT' ||
            !event ||
            ack.request.submitReceiptId !== header.submitReceiptId ||
            delivery.outbox.intent.requestId !== header.requestId
          )
            return s.fail('FOREIGN_OWNER');
          r = {
            ...r,
            bindingSubmitAck: {
              eventId: event.input.eventId,
              eventsSha256: acknowledgedEventsHash(
                db,
                device,
                submitted.networkScopeId,
                event.input.eventId,
              ),
            },
          };
        }
        const released = releasedCandidateScope(h, c);
        if (released !== null) {
          const scope = { ownerDeviceId: device, networkScopeId: released };
          if (c.operation !== 'BEGIN') return s.fail();
          const history = s.admissionHistory(db, scope);
          let app = history.current;
          if (
            c.retireNavigation &&
            c.retireNavigation.expectedProjectionRevision !== app.projectionRevision
          )
            return s.fail('STALE_REVISION');
          if (c.retireReturnFrom === 'NET-003') {
            const target = h.state.active?.kind === 'CANDIDATE' && h.state.active.requestOrNull;
            const header = app.requestOrNull;
            if (
              !target ||
              !header?.closureOrNull ||
              app.pendingCommandIdOrNull ||
              app.formId !== 'NET-003' ||
              header.requestId !== target.requestId ||
              header.submitReceiptId !== target.submitReceiptId ||
              header.technicalSessionId !== target.technicalSessionId ||
              target.proposalOrNull
            )
              return s.fail('FOREIGN_OWNER');
            const submitted = s.deliverySnapshot(history, header.submitCommandId);
            const cancellation = s.deliverySnapshot(history, header.closureOrNull.commandId);
            const request = cancellation.requestCurrentOrNull;
            const ack = request?.proof.cancelledReceiptOrNull;
            if (
              !submitted.acknowledgementEvent ||
              !cancellation.acknowledgementEvent ||
              !ack ||
              request?.requestStatus !== 'CANCELLED' ||
              request.requestRevision !== target.requestRevision + 1 ||
              request.proof.submittedReceipt.receiptId !== target.submitReceiptId ||
              ack.receiptId !== header.closureOrNull.receiptId ||
              !s.same(ack.request, header)
            )
              return s.fail('FOREIGN_OWNER');
            const submitAckEventId = submitted.acknowledgementEvent.input.eventId;
            const cancelAckEventId = cancellation.acknowledgementEvent.input.eventId;
            r = {
              ...r,
              cancelledRequest: {
                submitAckEventId,
                cancelAckEventId,
                acknowledgedEventsSha256: acknowledgedEventsHash(
                  db,
                  device,
                  released,
                  submitAckEventId,
                  cancelAckEventId,
                ),
              },
            };
          } else if (c.retireReturnFrom === 'NET-007' && c.retireNavigation) {
            const active = h.state.active,
              target = active?.kind === 'CANDIDATE' ? active.requestOrNull : null;
            if (
              !target ||
              !app.requestOrNull ||
              app.pendingCommandIdOrNull ||
              target.requestId !== app.requestOrNull.requestId ||
              target.submitReceiptId !== app.requestOrNull.submitReceiptId ||
              target.technicalSessionId !== app.sessionOrNull?.technicalSessionId
            )
              return s.fail('FOREIGN_OWNER');
            const forwarded = s.canonical({
              messageType: 'navigation.form-action',
              protocolVersion: 2,
              ...c.retireNavigation,
              sourceFormId: 'NET-007',
              actionKey: 'NET-007::CTA::005',
            });
            const admitted = returnHostLocalTerminalAdmission(
              db,
              scope,
              {
                requestId: target.requestId,
                expectedRevisions: s.vectorOf(app),
                expectedDraftRevision: app.draftRevision,
                clientRequestJson: forwarded,
              },
              randomUUID,
            );
            const proposal = admitted.record.publication.proposalOrNull;
            if (
              !s.same(
                target.proposalOrNull,
                proposal && {
                  admissionBatchId: proposal.admissionBatchId,
                  proposalRevision: proposal.proposalRevision,
                  proposalChecksum: proposal.proposalChecksum,
                },
              )
            )
              return s.fail('FOREIGN_OWNER');
            const event = admitted.events.at(-1);
            if (!event || event.payload.kind !== 'RETURN' || event.payload.mode !== 'HOST_GM')
              return s.fail();
            r = { ...r, terminalReturnSha256: s.sha(s.canonical(event)) };
            app = s.admissionHistory(db, scope).current;
          } else if (app.requestOrNull || app.requestReviewOrNull || app.pendingCommandIdOrNull)
            return s.fail('FOREIGN_OWNER');
          const close = localAdmissionTabStorage.hostCandidateClose(db, {
            ...scope,
            expectedRevisions: s.vectorOf(app),
            ...closeIds(r.receiptId, c.retireReturnFrom),
          });
          r = { ...r, closedTabReceiptSha256: s.sha(s.canonical(close)) };
        }
        if (c.operation === 'CURSOR' && c.postSaveScopeId !== undefined) {
          const head = readPostSaveHeadById(db, c.postSaveScopeId, device);
          if (
            !head ||
            head.scope.ownerContext !== 'PLAYER_LOCAL' ||
            head.scope.entityId !== c.localCharacterId ||
            head.presentation['formId'] !== c.formId
          )
            return s.fail('FOREIGN_OWNER');
        }
        if (c.operation === 'BIRTH') {
          const birth = db
            .prepare<[string, string], { checkpoint_revision: number }>(
              'SELECT checkpoint_revision FROM local_character_checkpoint WHERE local_character_id=? AND checkpoint_id=?',
            )
            .get(c.localCharacterId, c.checkpointId);
          const original = readLocalCharacterOwner(db, c.localCharacterId);
          if (
            !isRecordingHostLocalBirth(db, c.localCharacterId, c.checkpointId) ||
            !birth ||
            birth.checkpoint_revision !== 0 ||
            original?.ownerDeviceId !== device ||
            original.variantBirthCommandId !== null
          )
            return s.fail('FOREIGN_OWNER');
        }
        if (c.operation === 'SCOPE') {
          const tab = readOwnedLocalNetworkTabAnchor(db, device, c.networkScopeId);
          const entered =
            tab && localAdmissionTabStorage.entryAnchor(db, device, tab.entryCommandId)?.request;
          const nav =
            entered?.applicationEntry &&
            s.object(JSON.parse(entered.applicationEntry.clientRequestJson) as unknown);
          if (
            h.state.active?.kind !== 'CANDIDATE' ||
            !entered ||
            entered.sourceContextId !== h.state.active.profile.targetLocalOwnerId ||
            entered.sourceRevisions.projectionRevision !== c.expectedRevision ||
            (c.commandId.startsWith('host-local-scope:') &&
              c.commandId !== 'host-local-scope:' + s.text(nav?.['navigationRequestId'])) ||
            nav?.['sourceFormId'] !== 'APP-003' ||
            nav['actionKey'] !== 'APP-003::CTA::009'
          )
            return s.fail('FOREIGN_OWNER');
        }
        if (c.operation === 'SELECTION') {
          for (const id of c.selectedSourceUuids)
            if (!currentDeviceFinal(db, device, id)) return s.fail('FOREIGN_OWNER');
        }
        if (
          c.operation === 'RETURN_SETUP' &&
          c.formId === 'PLY-027' &&
          (!h.state.setupOrNull ||
            readHostLocalRoster(db, device, h.state.setupOrNull.origin.campaignId).length)
        )
          return s.fail('FOREIGN_OWNER');
        const target =
          c.operation === 'BEGIN' || c.operation === 'PROMOTE'
            ? c.target
            : c.operation === 'ACK'
              ? h.state.pending?.target
              : null;
        const source = c.operation === 'ACK' ? h.state.pending?.source : h.state.active;
        if (
          (c.operation === 'BEGIN' || c.operation === 'ACK') &&
          target?.kind === 'GM' &&
          ((source?.kind === 'CANDIDATE' && source.basis === 'EXISTING_OWNER_LIBRARY') ||
            (c.operation === 'ACK' && h.cancelledLibraryReturnId === c.handoffId))
        ) {
          verifyCurrentCampaign(db, device, target.origin);
          if (
            target.destinationFormId === 'CMP-009' &&
            !hostLocalCampaignBoundarySafe(db, device, target.origin.campaignId)
          )
            return s.fail('UNAVAILABLE');
        }
        if (
          c.operation === 'BEGIN' &&
          c.target.kind === 'GM' &&
          c.target.destinationFormId === 'CMP-009' &&
          source?.kind === 'CANDIDATE' &&
          source.basis === 'EXISTING_OWNER_LIBRARY'
        ) {
          for (const id of h.state.candidateSelectionOrNull?.selectedSourceUuids ?? []) {
            if (
              h.characters.get(id) !== source.profile.targetLocalOwnerId ||
              !currentDeviceFinal(db, device, id)
            )
              return s.fail('FOREIGN_OWNER');
          }
        }
        if (target?.kind === 'CANDIDATE' && target.basis === 'EXISTING_OWNER_LIBRARY') {
          const profileId = target.profile.targetLocalOwnerId;
          if (!profileCanReenter(db, device, h, profileId, target.origin.campaignId))
            return s.fail('FOREIGN_OWNER');
          verifyCurrentCampaign(db, device, target.origin);
          if (c.operation === 'BEGIN')
            r = {
              ...r,
              ownerLibraryInstallationId:
                readDeviceInstallationIdentity(db, device)?.keyFingerprintSha256 ?? s.fail(),
            };
        }
        if (
          target?.kind === 'PLAYER' &&
          !readHostLocalRoster(db, device, target.origin.campaignId).some(
            ({ binding, profileOwnerId, imported }) =>
              binding.localControllerSeatId === target.localControllerSeatId &&
              binding.networkScopeId === target.networkScopeId &&
              binding.admissionReceiptId === target.admissionReceiptId &&
              s.same(imported ?? null, target.imported ?? null) &&
              profileOwnerId === target.profile.targetLocalOwnerId,
          )
        )
          return s.fail('FOREIGN_OWNER');
        for (const id of [
          c.commandId,
          r.receiptId,
          ...(c.operation === 'ACK' ? [] : [r.handoffId]),
          ...(r.binding ? [r.binding.grantId, r.binding.pendingContinuationId] : []),
        ])
          s.assertUnused(db, id);
        const body: HostBody = {
          ownerDeviceId: device,
          previousSha256: h.digest,
          hostLocal: 1,
          command: c,
          receipt: r,
        };
        const { signature } = appendSeatEvent(db, body);
        transition(h, c, r, signature);
        if (!s.same(history(db, device).state, h.state)) return s.fail('SOURCE_CHANGED');
        assertNoReplicaFailure(db, origin.campaignId);
        return { receipt: r, replayed: false };
      })
      .immediate(),
  );
}
export const markHostLocalGmDestination = (
  db: Db,
  device: string,
  c: GmDestination,
  guard: Guard,
) => commit(db, device, { ...c, operation: 'GM_DESTINATION' }, guard);
export const openHostLocalSeatSetup = (db: Db, device: string, c: Setup, guard: Guard) =>
  commit(db, device, { ...c, operation: 'SETUP' }, guard);
export const returnHostSeatSetup = (db: Db, device: string, c: ReturnSetup, guard: Guard) =>
  commit(db, device, { ...c, operation: 'RETURN_SETUP' }, guard);
export const cancelHostLocalCandidateCurtain = (
  db: Db,
  device: string,
  c: CancelCurtain,
  guard: Guard,
) => commit(db, device, { ...c, operation: 'CANCEL_CURTAIN' }, guard);
export const selectHostBindingFinals = (db: Db, device: string, c: SelectBinding, guard: Guard) =>
  commit(db, device, { ...c, operation: 'SELECT_BINDING' }, guard);
export const bindHostLocalFinals = (db: Db, device: string, c: Bind, guard: Guard) =>
  commit(db, device, { ...c, operation: 'BIND' }, guard);
export const deferHostLocalBinding = (db: Db, device: string, c: DeferBinding, guard: Guard) =>
  commit(db, device, { ...c, operation: 'DEFER_BINDING' }, guard);
export const resumeHostLocalBinding = (db: Db, device: string, c: ResumeBinding, guard: Guard) =>
  commit(db, device, { ...c, operation: 'RESUME_BINDING' }, guard);
export const createHostSeatProfile = (db: Db, device: string, c: Create, guard: Guard) =>
  commit(db, device, { ...c, operation: 'PROFILE' }, guard);
export const selectHostSeatProfile = (
  db: Db,
  device: string,
  c: Mutator & { targetLocalOwnerId: string },
  guard: Guard,
) => commit(db, device, { ...c, operation: 'SELECT_PROFILE' }, guard);
export const selectHostLocalFinals = (db: Db, device: string, c: Selection, guard: Guard) =>
  commit(db, device, { ...c, operation: 'SELECTION' }, guard);
export const saveHostLocalCharacterCursor = (db: Db, device: string, c: Cursor, guard: Guard) =>
  commit(db, device, { ...c, operation: 'CURSOR' }, guard);
export const beginHostLocalSeatHandoff = (db: Db, device: string, c: Begin, guard: Guard) =>
  commit(db, device, { ...c, operation: 'BEGIN' }, guard);
export const beginHostImportHandoff = (db: Db, device: string, c: BeginImport, guard: Guard) =>
  commit(db, device, { ...c, operation: 'BEGIN_IMPORT' }, guard);
export const returnHostImportHandoff = (db: Db, device: string, c: ReturnImport, guard: Guard) =>
  commit(db, device, { ...c, operation: 'RETURN_IMPORT' }, guard);
export const restoreHostImportCurtain = (db: Db, device: string, c: Mutator, guard: Guard) =>
  commit(db, device, { ...c, operation: 'RESTORE_IMPORT' }, guard);
export const markHostImportDelivered = (db: Db, device: string, c: Mutator, guard: Guard) =>
  commit(db, device, { ...c, operation: 'SHOW_IMPORT' }, guard);
export const ackHostLocalSeatHandoff = (db: Db, device: string, c: Ack, guard: Guard) =>
  commit(db, device, { ...c, operation: 'ACK' }, guard);
export const attachHostLocalScope = (db: Db, device: string, c: Attach, guard: Guard) =>
  commit(db, device, { ...c, operation: 'SCOPE' }, guard);
export function openHostLocalProfileScope(
  db: Db,
  device: string,
  c: Attach,
  tab: LocalNetworkTabEntryInput,
  guard: Guard,
  tabGuard: LocalNetworkTabEntryGuard,
) {
  if (
    tab.ownerDeviceId !== device ||
    tab.networkScopeId !== c.networkScopeId ||
    tab.admissionEntry !== undefined ||
    db.inTransaction
  )
    return s.fail('INVALID_INPUT');
  return s.safe(() =>
    db
      .transaction(() => {
        localAdmissionTabStorage.hostEntry(db, tab, tabGuard);
        return attachHostLocalScope(db, device, c, guard);
      })
      .immediate(),
  );
}
export const recordHostLocalCharacterBirth = (db: Db, device: string, c: Birth, guard: Guard) =>
  commit(db, device, { ...c, operation: 'BIRTH' }, guard);
export const promoteHostLocalSeat = (db: Db, device: string, c: Promote, guard: Guard) =>
  commit(db, device, { ...c, operation: 'PROMOTE' }, guard);
