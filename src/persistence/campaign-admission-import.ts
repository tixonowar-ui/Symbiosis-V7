import { commitReceiptBoundary } from './campaign-checkpoint-ledger.js';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { assertReplicaWritable } from './campaign-replica-journal.js';
import type {
  AdmissionMechanicalSheetV1,
  AdmissionMechanicalCore,
  AdmissionReviewInputs,
  AdmissionWeaponResolutionInput,
} from '@shared/campaign-admission.js';
import { admissionReviewInputsValue } from '@shared/campaign-admission-codec.js';
import { admissionMechanicalSheetValue } from '@shared/campaign-admission-sheet.js';
import {
  admissionWeaponResolutionInputValue,
  type AdmissionReviewCopyState,
  type AdmissionGmViewFormId,
  type ImportedEdit,
  type ImportedReviewBinding,
} from '@shared/campaign-admission-review.js';
import { ADMISSION_GM_NAV_TARGETS } from '@shared/campaign-admission-presentation.js';
import type { AdmissionControllerBinding } from '@shared/campaign-admission-proposal.js';
import {
  importedAdmissionDecisionValue,
  importedPlayerDecisionReceiptValue,
  importedOwnerAdmissionValue,
  localImportedOwnerAdmissionValue,
  type ImportedOwnerAdmission,
  type ImportedOwnerProvenance,
  type ImportedPlayerDecisionReceipt,
  type ImportedProposal,
  type ImportedAdmissionDecision,
} from '@shared/campaign-admission-import.js';
import {
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  importOfferAddressValue,
  isLocalImportAddress,
  type ImportOfferAddress,
  type ImportOwnerReceipt,
  type LocalImportAddress,
} from '@shared/import-recipient.js';
import type { RevisionVector } from '@shared/wire-protocol.js';
import type { ValidatedFinalAdmissionReviewSource } from '../host/device-admission-candidate.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { campaignCheckpointParts } from './campaign-lifecycle-state.js';
import {
  admissionPlayerStorage,
  planPlacement,
  assertNoImportedController,
  type AdmissionHistory,
} from './campaign-admission-player.js';
import {
  admissionDecisionStorage,
  type AdmissionPublicationRules,
  type AdmissionInventoryInstance,
} from './campaign-admission-decision.js';
import {
  readImportedClaims,
  readImportOwnerReceipt,
  readLocalImportClaims,
  readLocalImportDecisions,
  readLocalImportOwnerReceipt,
  assertImportedClaimReservation,
  sealImport,
  checkImportSeal,
  type ImportedClaim,
} from './gm-character-import.js';
import { readHostLocalSeatHandoff } from './host-local-seat.js';
import { loadDeviceId } from './device-identity.js';
import { MAX_LOCAL_PLAYER_TABS, roomForLocalImport } from './network-local-tab.js';
import {
  appendGmAdmissionSourceInTransaction,
  readCampaignCreationCursor,
  readActiveLocalGmContext,
  readLocalGmProfile,
  type CampaignPrivateOwnerValidator,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import { advanceRevisions, commitCampaignCheckpoint, type CampaignCheckpoint } from './store.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
type Copy = Omit<AdmissionReviewCopyState, 'reviewCopyId'>;
type CopyChange =
  | { kind: 'EDIT'; inputs: AdmissionReviewInputs }
  | { kind: 'ALLOCATE_ITEM'; reviewItemId: string }
  | { kind: 'WEAPON'; input: AdmissionWeaponResolutionInput };
export interface ImportedAdmissionRules {
  readonly items: ImportedOwnerAdmission['itemLabels'];
  open(
    db: Db,
    claim: ImportedClaim,
    allocate: () => string,
  ): { source: ValidatedFinalAdmissionReviewSource; copy: Copy };
  reduce(state: ImportedReview, mutation: CopyChange, receiptId: string): Copy;
  sheets(state: ImportedReview): {
    beforeSheet: AdmissionMechanicalSheetV1;
    afterCore: AdmissionMechanicalCore;
  };
  proposal(state: ImportedReview): ImportedProposal;
}
export interface ImportedReview {
  readonly claim: ImportedClaim;
  readonly source: ValidatedFinalAdmissionReviewSource;
  readonly ownerProvenance: ImportedOwnerProvenance;
  readonly copy: Copy;
  readonly proposalRevision: number;
  readonly groupDraftIds: readonly string[];
  readonly rejectionReason: string;
  readonly weaponDraftOrNull: AdmissionWeaponResolutionInput | null;
  readonly gmDecision: ImportedOwnerAdmission['gmDecision'] | null;
  readonly proposalOrNull: ImportedProposal | null;
  readonly inventoryInstances: readonly AdmissionInventoryInstance[];
  readonly playerDecisionOrNull: ImportedPlayerDecisionReceipt | null;
}
export type ImportedGmOperation =
  | ImportedEdit
  | { kind: 'NAV'; actionKey: keyof typeof ADMISSION_GM_NAV_TARGETS }
  | { kind: 'WEAPON'; input: AdmissionWeaponResolutionInput }
  | { kind: 'ACCEPT'; previewChecksum: string }
  | { kind: 'REJECT'; reason: string };
type Operation =
  | { kind: 'CLAIM' }
  | {
      kind: 'GM';
      operation: ImportedGmOperation;
      sourceFormId: string;
      clientRequestJson: string;
      proposalRevision: number;
      revisions: RevisionVector;
    }
  | {
      kind: 'PLAYER';
      decision: ImportedAdmissionDecision;
      requestSha256: string;
      localHandoffId?: string;
    };
interface Event {
  readonly scope: GmRequestReviewScope;
  readonly sequence: number;
  readonly previousSha256: string | null;
  readonly admissionBatchId: string;
  readonly ownerClaimReceiptId: string;
  readonly candidateId: string;
  readonly campaignCharacterId: string;
  readonly commandId: string;
  readonly receiptId: string;
  readonly timestamp: string;
  readonly operation: Operation;
  readonly observedRevision: number;
  readonly checkpointRevisionOrNull: number | null;
  readonly allocated: readonly string[];
  readonly stateSha256: string;
  readonly localRosterSha256?: string;
}
export interface ImportedAdmissionHistory {
  readonly batches: Map<string, ImportedReview>;
  readonly events: Map<string, Event>;
  readonly createdGroupIds: Set<string>;
  readonly activeControllers: Map<
    string,
    { binding: AdmissionControllerBinding; sequence: number }
  >;
  active: { admissionBatchId: string; formId: AdmissionGmViewFormId } | null;
  sha256: string | null;
}
const purpose = 'SYMBIOSIS_MASTER_ADMISSION_EVENT_V1';
const digest = (value: unknown) => s.sha(s.canonical(value));
function maxPlaces(h: AdmissionHistory) {
  return s.integer(
    s.object(campaignCheckpointParts(h.checkpoint).payload['host'])['activePlayerCapacity'],
  );
}
function bindingFor(state: ImportedReview): AdmissionControllerBinding {
  const owner = state.ownerProvenance;
  return {
    campaignCharacterId: state.claim.campaignCharacterId,
    deviceId: owner.controllingDeviceId,
    localControllerSeatId: owner.controllerSeat,
    inputLaneId: owner.controllerSeat,
  };
}
function hostSeatAvailable(db: Db, h: AdmissionHistory, state: ImportedReview) {
  if (state.claim.returnMode !== 'LOCAL_HANDOFF') return true;
  const device = state.ownerProvenance.controllingDeviceId;
  const total = [...h.controllers.values()].filter((b) => b.deviceId === device).length;
  if (total >= MAX_LOCAL_PLAYER_TABS) return false;
  const imported = [...(h.imported?.activeControllers.values() ?? [])].filter(
    ({ binding }) => binding.deviceId === device,
  ).length;
  return roomForLocalImport(db, device, imported);
}
function placementReview(db: Db, h: AdmissionHistory, state: ImportedReview) {
  const binding = bindingFor(state);
  const valid =
    hostSeatAvailable(db, h, state) &&
    ![...h.controllers.values()].some(
      (old) =>
        old.deviceId === binding.deviceId &&
        (old.localControllerSeatId === binding.localControllerSeatId ||
          old.inputLaneId === binding.inputLaneId),
    );
  const activePlayerCapacity = maxPlaces(h),
    evaluatedCampaignRevision = h.checkpoint.stateRevision;
  const fitsCurrentCapacity = h.occupiedCampaignPlaceCount < activePlayerCapacity;
  return {
    capacityRecheck: {
      activePlayerCapacity,
      occupiedCampaignPlaceCount: h.occupiedCampaignPlaceCount,
      activePcCount: h.activePcCount,
      candidateCount: 1,
      fitsCurrentCapacity,
      evaluatedCampaignRevision,
    },
    controllerDeviceRecheck: {
      ownerProvenance: state.ownerProvenance,
      controllerBindings: [binding],
      valid,
      evaluatedCampaignRevision,
    },
    canAccept: !h.lobbyOrNull?.sceneOrNull && valid && fitsCurrentCapacity,
  };
}
function playerDecision(
  state: ImportedReview,
  h: AdmissionHistory,
  op: Extract<Operation, { kind: 'PLAYER' }>,
  receiptId: string,
  timestamp: string,
  allocate: () => string,
  sequence: number,
) {
  if (state.claim.returnMode === 'LOCAL_HANDOFF') {
    if (s.uuid(op.localHandoffId) === state.claim.handoffIdOrNull) return s.fail('FOREIGN_OWNER');
  } else if ('localHandoffId' in op) return s.fail('FOREIGN_OWNER');
  const request = importedAdmissionDecisionValue(op.decision),
    proposal = state.proposalOrNull ?? s.fail('UNAVAILABLE');
  if (
    state.playerDecisionOrNull ||
    request.campaignId !== proposal.campaignId ||
    request.ownerClaimReceiptId !== state.ownerProvenance.ownerClaimReceiptId ||
    request.admissionBatchId !== proposal.admissionBatchId ||
    request.proposalRevision !== proposal.proposalRevision ||
    request.proposalChecksum !== proposal.proposalChecksum ||
    request.expectedCampaignRevision !== h.checkpoint.stateRevision
  )
    return s.fail('STALE_REVISION');
  const diff = proposal.fullCampaignCopyDiffs[0],
    binding = request.decision === 'ACCEPT' ? bindingFor(state) : null;
  const { capacity, createdGroups, groupIds } = planPlacement(
    h,
    proposal,
    [{ sheet: diff.afterSheet }],
    binding ? [binding] : null,
    allocate,
    state.claim.returnMode === 'LOCAL_HANDOFF' ? state.claim.address.controllingDeviceId : null,
  );
  const receipt = importedPlayerDecisionReceiptValue({
    ...request,
    receiptId,
    timestamp,
    requestSha256: op.requestSha256,
    workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
    capacityProofOrNull: capacity,
    controllerProofOrNull: binding
      ? {
          ownerProvenance: proposal.ownerProvenance,
          controllerBindings: [binding],
          valid: true,
          evaluatedCampaignRevision: h.checkpoint.stateRevision,
        }
      : null,
    copies: [
      {
        campaignCharacterId: state.claim.campaignCharacterId,
        lifecycleState: binding ? (diff.blockers.length ? 'PROPOSED' : 'ACTIVE') : 'DECLINED',
        occupiesCampaignPlace: !!binding,
        groupIdOrNull: groupIds[0] ?? null,
        locationAssignmentOrNull: binding ? diff.afterSheet.locationAssignmentOrNull : null,
        controllerBindingOrNull: binding,
      },
    ],
    campaignRevision: s.increment(h.checkpoint.stateRevision),
  });
  const master = h.imported ?? s.fail();
  admissionPlayerStorage.advance(h, { receipt, createdGroups });
  for (const g of createdGroups) master.createdGroupIds.add(g.groupId);
  if (binding) master.activeControllers.set(binding.campaignCharacterId, { binding, sequence });
  return { ...state, playerDecisionOrNull: receipt };
}
function reviewNavigationTarget(
  form: string,
  action: keyof typeof ADMISSION_GM_NAV_TARGETS,
  decided: boolean,
) {
  if (!action.startsWith(form + '::CTA::') || !Object.hasOwn(ADMISSION_GM_NAV_TARGETS, action))
    return s.fail('UNAVAILABLE');
  const target = ADMISSION_GM_NAV_TARGETS[action];
  if (decided && target !== 'NET-017' && target !== 'NET-021' && target !== 'NET-018')
    return s.fail('UNAVAILABLE');
  return target;
}
function gmReview(
  master: ImportedAdmissionHistory,
  h: AdmissionHistory,
  state: ImportedReview,
  command: Extract<Operation, { kind: 'GM' }>,
  rules: ImportedAdmissionRules,
  receiptId: string,
  allocate: () => string,
): ImportedReview {
  const op = command.operation,
    admissionBatchId = state.claim.admissionBatchId;
  if (command.proposalRevision !== state.proposalRevision) return s.fail('STALE_REVISION');
  if (op.kind === 'OPEN') {
    if (master.active || command.sourceFormId !== 'NET-017' || state.gmDecision)
      return s.fail('UNAVAILABLE');
    master.active = { admissionBatchId, formId: 'NET-018' };
    return state;
  }
  if (
    master.active?.admissionBatchId !== admissionBatchId ||
    master.active.formId !== command.sourceFormId
  )
    return s.fail('STALE_REVISION');
  const form = master.active.formId;
  if (op.kind === 'NAV') {
    const target = reviewNavigationTarget(form, op.actionKey, state.gmDecision !== null);
    master.active = target === 'NET-017' ? null : { admissionBatchId, formId: target };
    return state;
  }
  if (state.gmDecision) return s.fail('UNAVAILABLE');
  if (op.kind === 'ACCEPT' || op.kind === 'REJECT') {
    if (op.kind === 'REJECT') {
      if (form !== 'NET-022' || !op.reason.trim() || state.rejectionReason !== op.reason)
        return s.fail('INVALID_INPUT');
      return { ...state, gmDecision: { decision: 'REJECT', receiptId, reasonOrNull: op.reason } };
    }
    const group = state.copy.inputs.groupAssignmentOrNull;
    if (
      form !== 'NET-021' ||
      (group?.kind === 'EXISTING' &&
        h.groups.get(group.groupId)?.campaignId !== state.claim.campaignId)
    )
      return s.fail('INVALID_INPUT');
    const proposal = rules.proposal(state);
    if (proposal.proposalChecksum !== op.previewChecksum) return s.fail('STALE_REVISION');
    const inventoryInstances =
      proposal.fullCampaignCopyDiffs[0].afterSheet.inventoryReview.entries.map((entry) => ({
        instanceId: allocate(),
        reviewItemId: entry.reviewItemId,
        weaponProfileOrNull:
          entry.weaponProfileOrNull === null
            ? null
            : { profileId: allocate(), version: 1 as const, profile: entry.weaponProfileOrNull },
      }));
    return {
      ...state,
      proposalOrNull: proposal,
      inventoryInstances,
      gmDecision: { decision: 'ACCEPT', receiptId, reasonOrNull: null },
    };
  }
  if (op.kind === 'REASON') {
    if (form !== 'NET-022' || typeof op.reason !== 'string') return s.fail('INVALID_INPUT');
    return { ...state, rejectionReason: op.reason };
  }
  if (op.kind === 'WEAPON_DRAFT') {
    if (form !== 'GM-019') return s.fail('INVALID_INPUT');
    const input = admissionWeaponResolutionInputValue(op.input);
    rules.reduce(state, { kind: 'WEAPON', input }, receiptId);
    return { ...state, weaponDraftOrNull: input };
  }
  const proposalRevision = s.increment(state.proposalRevision);
  if (op.kind === 'ALLOCATE_GROUP') {
    if (form !== 'NET-020') return s.fail('INVALID_INPUT');
    return { ...state, groupDraftIds: [...state.groupDraftIds, allocate()], proposalRevision };
  }
  if (op.kind === 'EDIT') {
    const inputs = admissionReviewInputsValue(op.inputs),
      old = state.copy.inputs;
    const allowed =
      form === 'NET-019'
        ? inputs
        : form === 'NET-020'
          ? {
              ...old,
              groupAssignmentOrNull: inputs.groupAssignmentOrNull,
              locationAssignmentOrNull: inputs.locationAssignmentOrNull,
            }
          : form === 'GM-020'
            ? { ...old, startingSkills: inputs.startingSkills }
            : s.fail('INVALID_INPUT');
    const group = inputs.groupAssignmentOrNull;
    if (
      !s.same(inputs, allowed) ||
      (group?.kind === 'EXISTING' &&
        h.groups.get(group.groupId)?.campaignId !== state.claim.campaignId) ||
      (group?.kind === 'NEW' && !state.groupDraftIds.includes(group.groupDraftId))
    )
      return s.fail('INVALID_INPUT');
  } else if (op.kind === 'WEAPON') {
    if (form !== 'GM-019' || !s.same(op.input, state.weaponDraftOrNull))
      return s.fail('INVALID_INPUT');
    master.active = { admissionBatchId, formId: 'NET-019' };
  } else if (form !== 'NET-019' || op.kind !== 'ALLOCATE_ITEM') return s.fail('INVALID_INPUT');
  const copy = rules.reduce(
    state,
    op.kind === 'ALLOCATE_ITEM' ? { kind: op.kind, reviewItemId: allocate() } : op,
    receiptId,
  );
  return { ...state, copy, proposalRevision, weaponDraftOrNull: null };
}
type EventInput = Pick<Event, 'operation' | 'commandId' | 'receiptId' | 'timestamp'>;
/** Correlate immutable client bytes with the interpreted operation again on recovery. */
function verifyGmIntent(
  scope: GmRequestReviewScope,
  claim: ImportedClaim,
  commandId: string,
  command: Extract<Operation, { kind: 'GM' }>,
  campaignRevision: number,
) {
  const { sourceFormId, revisions, proposalRevision, operation: op } = command;
  const common = {
    admissionOrigin: 'MASTER_IMPORT',
    contextId: scope.gmLocalContextId,
    campaignId: scope.campaignId,
    admissionBatchId: claim.admissionBatchId,
    candidateId: claim.candidateId,
    campaignCharacterId: claim.campaignCharacterId,
    ownerClaimReceiptId: claim.ownerClaimReceiptId,
    proposalRevision,
  };
  const request =
    op.kind === 'NAV'
      ? {
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId: commandId,
          sourceFormId,
          actionKey: op.actionKey,
          expectedProjectionRevision: revisions.projectionRevision,
        }
      : op.kind === 'ACCEPT' || op.kind === 'REJECT' || op.kind === 'WEAPON'
        ? {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'gm',
            commandId,
            expectedRevisions: revisions,
            workflowCommandId:
              op.kind === 'WEAPON'
                ? 'UI-CMD-GM-WEAPON-REQUEST-RESOLVE'
                : op.kind === 'ACCEPT'
                  ? 'UI-CMD-ADMISSION-GM-ACCEPT'
                  : 'UI-CMD-ADMISSION-GM-REJECT',
            payload:
              op.kind === 'WEAPON'
                ? { ...common, input: op.input }
                : {
                    ...common,
                    expectedCampaignRevision: campaignRevision,
                    previewChecksumOrNull: op.kind === 'ACCEPT' ? op.previewChecksum : null,
                    reasonOrNull: op.kind === 'REJECT' ? op.reason : null,
                  },
          }
        : {
            ...common,
            messageType: 'network.admission-view.replace',
            protocolVersion: 3,
            draftUpdateId: commandId,
            sourceFormId,
            expectedRevisions: revisions,
            values: op,
          };
  if (command.clientRequestJson !== s.canonical(request)) return s.fail('INVALID_INPUT');
}
function evaluate(
  db: Db,
  scope: GmRequestReviewScope,
  h: AdmissionHistory,
  rules: ImportedAdmissionRules,
  claim: ImportedClaim,
  input: EventInput,
  nextId: () => string,
) {
  const master = h.imported ?? s.fail(),
    before = h.checkpoint,
    op = input.operation;
  const sequence = s.increment(master.events.size),
    allocated: string[] = [];
  const allocate = () => {
    const id = s.uuid(nextId());
    allocated.push(id);
    return id;
  };
  const { campaignId, admissionBatchId, campaignCharacterId, candidateId, ownerClaimReceiptId } =
    claim;
  if (
    scope.campaignId !== campaignId ||
    master.events.has(input.commandId) ||
    h.decisions.has(admissionBatchId)
  )
    return s.fail('IDEMPOTENCY_CONFLICT');
  let state: ImportedReview;
  if (op.kind === 'CLAIM') {
    if (
      master.batches.has(admissionBatchId) ||
      input.commandId !== claim.commandId ||
      input.receiptId !== ownerClaimReceiptId
    )
      return s.fail('IDEMPOTENCY_CONFLICT');
    const { claimingPlayerId, controllingDeviceId, controllerSeat } = claim.address;
    state = {
      claim,
      ...rules.open(db, claim, allocate),
      ownerProvenance: {
        kind: 'MASTER_IMPORT',
        candidateId,
        ownerClaimReceiptId,
        claimingPlayerId,
        controllingDeviceId,
        controllerSeat,
      },
      proposalRevision: 1,
      groupDraftIds: [],
      rejectionReason: '',
      weaponDraftOrNull: null,
      gmDecision: null,
      proposalOrNull: null,
      playerDecisionOrNull: null,
      inventoryInstances: [],
    };
  } else {
    const old = master.batches.get(admissionBatchId) ?? s.fail();
    if (!s.same(old.claim, claim)) return s.fail('FOREIGN_OWNER');
    if (op.kind === 'GM') verifyGmIntent(scope, claim, input.commandId, op, before.stateRevision);
    state =
      op.kind === 'GM'
        ? gmReview(master, h, old, op, rules, input.receiptId, allocate)
        : playerDecision(old, h, op, input.receiptId, input.timestamp, allocate, sequence);
  }
  const change =
    op.kind !== 'GM' || op.operation.kind === 'ACCEPT' || op.operation.kind === 'REJECT';
  const event: Event = {
    scope,
    sequence,
    previousSha256: master.sha256,
    admissionBatchId,
    campaignCharacterId,
    candidateId,
    ownerClaimReceiptId,
    ...input,
    observedRevision: before.stateRevision,
    checkpointRevisionOrNull: change ? s.increment(before.stateRevision) : null,
    allocated,
    // The local seat transition observes the exact admitted sheet before
    // commitCampaignCheckpoint writes its next checkpoint. Seal that input.
    ...(claim.returnMode === 'LOCAL_HANDOFF' && state.playerDecisionOrNull?.decision === 'ACCEPT'
      ? {
          localRosterSha256: digest({
            sheet: state.proposalOrNull!.fullCampaignCopyDiffs[0].afterSheet,
            lifecycleState: state.playerDecisionOrNull.copies[0].lifecycleState,
          }),
        }
      : {}),
    stateSha256: digest({
      active: master.active,
      copy: state.copy,
      proposalRevision: state.proposalRevision,
      groupDraftIds: state.groupDraftIds,
      rejectionReason: state.rejectionReason,
      weapon: state.weaponDraftOrNull,
      gmDecision: state.gmDecision,
      proposal: state.proposalOrNull,
      inventory: state.inventoryInstances,
      playerDecision: state.playerDecisionOrNull,
    }),
  };
  master.events.set(event.commandId, event);
  master.sha256 = digest(event);
  master.batches.set(admissionBatchId, state);
  if (!change) return { event, copy: null };
  const result = state.playerDecisionOrNull?.copies[0];
  const lifecycleState =
    result?.lifecycleState ?? (state.gmDecision?.decision === 'REJECT' ? 'DECLINED' : 'PROPOSED');
  const copy = {
    campaignCharacterId,
    sourceUuid: claim.sourceUuid,
    lifecycleState,
    payloadJson: s.canonical({
      schemaVersion: 1,
      campaignId,
      campaignCharacterId,
      admissionBatchId,
      sourceUuid: claim.sourceUuid,
      sourceSnapshotId: state.copy.sourceSnapshotId,
      sourceSnapshotChecksum: state.copy.snapshotChecksum,
      ownerProvenance: state.ownerProvenance,
      ownerDeviceId: claim.address.controllingDeviceId,
      sheet:
        state.proposalOrNull?.fullCampaignCopyDiffs[0].afterSheet ??
        rules.sheets(state).beforeSheet,
      inventoryInstances: state.inventoryInstances,
      proposalChecksum: state.proposalOrNull?.proposalChecksum ?? null,
      gmDecision: state.gmDecision,
      admission: result
        ? { ...result, playerCommandId: state.playerDecisionOrNull!.commandId }
        : null,
    }),
  };
  const root = s.object(JSON.parse(before.snapshotJson) as unknown, [
    'campaign',
    'campaignCharacterCopies',
  ]);
  const list = root['campaignCharacterCopies'];
  if (!Array.isArray(list)) return s.fail();
  const copies = list.map((entry: unknown) => s.object(entry));
  const owned = copies.filter(
    (c) => c['campaignCharacterId'] === campaignCharacterId || c['sourceUuid'] === claim.sourceUuid,
  );
  if (op.kind === 'CLAIM') {
    if (owned.length) return s.fail('IDEMPOTENCY_CONFLICT');
    copies.push(copy);
  } else {
    if (
      owned.length !== 1 ||
      owned[0]!['campaignCharacterId'] !== campaignCharacterId ||
      owned[0]!['sourceUuid'] !== claim.sourceUuid ||
      owned[0]!['lifecycleState'] !== 'PROPOSED'
    )
      return s.fail('SOURCE_CHANGED');
    Object.assign(owned[0]!, copy);
  }
  copies.sort((a, b) =>
    s.text(a['campaignCharacterId']) < s.text(b['campaignCharacterId']) ? -1 : 1,
  );
  h.checkpoint = {
    campaignId,
    snapshotJson: JSON.stringify({ campaign: root['campaign'], campaignCharacterCopies: copies }),
    stateRevision: s.increment(before.stateRevision),
    projectionRevision: s.increment(before.projectionRevision),
    actorVisibilityRevision: s.increment(before.actorVisibilityRevision),
  };
  return { event, copy };
}

/** Imported events enter the ordinary checkpoint fold at their own historical revision. */
export function importedCampaignStream(
  db: Db,
  scope: GmRequestReviewScope,
  rules: ImportedAdmissionRules | undefined,
) {
  const state: ImportedAdmissionHistory = {
    batches: new Map(),
    events: new Map(),
    createdGroupIds: new Set(),
    activeControllers: new Map(),
    active: null,
    sha256: null,
  };
  const { campaignId } = scope;
  const enabled = db.prepare('SELECT 1 FROM schema_migration WHERE version=29').get() !== undefined;
  const rows = enabled
    ? (db
        .prepare('SELECT * FROM master_admission_event WHERE campaign_id=? ORDER BY sequence')
        .all(campaignId) as Row[])
    : [];
  const changes = rows.flatMap((row) =>
    row['checkpoint_revision'] === null
      ? []
      : [
          {
            kind: 'MASTER_IMPORT' as const,
            revision: s.integer(row['checkpoint_revision']),
            sequence: s.integer(row['sequence']),
          },
        ],
  );
  const claims = enabled ? readImportedClaims(db, campaignId) : [];
  const byClaim = new Map(claims.map((c) => [c.ownerClaimReceiptId, c]));
  let position = 0;
  let pending: Event | undefined;
  function peek(row: Row): Event {
    if (pending) return pending;
    const raw = s.checked(row) as Event;
    checkImportSeal(db, scope.ownerDeviceId, purpose, raw, s.text(row['signature']));
    pending = raw;
    return raw;
  }
  function replay(sequence: number, h: AdmissionHistory): CampaignCheckpoint {
    if (sequence !== s.increment(position)) return s.fail();
    const row = rows[position] ?? s.fail();
    const raw = peek(row);
    pending = undefined;
    position = sequence;
    const claim = byClaim.get(raw.ownerClaimReceiptId) ?? s.fail();
    if (
      raw.sequence !== position ||
      row['sequence'] !== position ||
      row['candidate_id'] !== claim.candidateId ||
      row['command_id'] !== raw.commandId ||
      row['receipt_id'] !== raw.receiptId ||
      row['admission_batch_id'] !== claim.admissionBatchId ||
      row['checkpoint_revision'] !== raw.checkpointRevisionOrNull ||
      raw.observedRevision !== h.checkpoint.stateRevision ||
      !Array.isArray(raw.allocated)
    )
      return s.fail();
    let index = 0;
    const result = evaluate(
      db,
      scope,
      h,
      rules ?? s.fail(),
      claim,
      {
        commandId: s.text(raw.commandId),
        receiptId: s.uuid(raw.receiptId),
        timestamp: s.text(raw.timestamp),
        operation: raw.operation,
      },
      () => raw.allocated[index++] ?? s.fail(),
    );
    if (!s.same(result.event, raw) || state.sha256 !== row['record_sha256']) return s.fail();
    return h.checkpoint;
  }
  // Edits and navigation observe the campaign without advancing it. Consume
  // them before any other ledger can change the groups, capacity or revision.
  function replayPending(h: AdmissionHistory): void {
    const before = h.checkpoint;
    while (position < rows.length) {
      const row = rows[position]!;
      if (row['checkpoint_revision'] !== null || peek(row).observedRevision > before.stateRevision)
        break;
      replay(s.increment(position), h);
    }
    if (before !== h.checkpoint) return s.fail();
  }
  function finish() {
    if (!enabled) return;
    if (position !== rows.length) return s.fail();
    for (const claim of claims) {
      if (!s.same(state.batches.get(claim.admissionBatchId)?.claim, claim)) return s.fail();
    }
    verifyIndexes(db, campaignId, state);
  }
  return { state, changes, replay, replayPending, finish };
}
function verifyIndexes(
  db: Db,
  campaignId: string,
  master: Pick<ImportedAdmissionHistory, 'events' | 'sha256' | 'activeControllers'>,
) {
  const head = s.at(db, 'master_admission_head', 'campaign_id', campaignId);
  if (
    master.events.size === 0
      ? head !== undefined
      : head?.['sequence'] !== master.events.size || head['record_sha256'] !== master.sha256
  )
    return s.fail();
  const ids = new Map<string, number>();
  for (const event of master.events.values())
    for (const id of event.allocated) {
      if (ids.has(id)) return s.fail();
      ids.set(id, event.sequence);
    }
  const allocations = db
    .prepare('SELECT * FROM master_admission_identity WHERE campaign_id=?')
    .all(campaignId) as Row[];
  if (
    allocations.length !== ids.size ||
    allocations.some((row) => ids.get(s.uuid(row['identity_id'])) !== row['sequence'])
  )
    return s.fail();
  const controllers = db
    .prepare('SELECT * FROM master_admission_controller WHERE campaign_id=?')
    .all(campaignId) as Row[];
  if (controllers.length !== master.activeControllers.size) return s.fail();
  for (const row of controllers) {
    const { binding, sequence } =
      master.activeControllers.get(s.uuid(row['campaign_character_id'])) ?? s.fail();
    if (
      row['sequence'] !== sequence ||
      row['owner_device_id'] !== binding.deviceId ||
      row['local_controller_seat_id'] !== binding.localControllerSeatId ||
      row['input_lane_id'] !== binding.inputLaneId
    )
      return s.fail();
  }
}
/** A seat transition can run inside commitCampaignCheckpoint, after admission
 * writes but before the new checkpoint exists. Only signed decisions and their
 * indexes are needed here. Full replay remains mandatory for publication. */
function seatDecisions(db: Db, campaignId: string) {
  const owner = loadDeviceId(db);
  const claims = readImportedClaims(db, campaignId);
  const byClaim = new Map(claims.map((claim) => [claim.ownerClaimReceiptId, claim]));
  const events = new Map<string, Event>();
  const approvals = new Map<string, Event>();
  const results = new Map<string, Event>();
  const started = new Set<string>();
  const activeControllers: ImportedAdmissionHistory['activeControllers'] = new Map();
  let sha256: string | null = null;
  const rows = db
    .prepare<[string], Row>(
      'SELECT * FROM master_admission_event WHERE campaign_id=? ORDER BY sequence',
    )
    .all(campaignId);
  for (const row of rows) {
    const event = s.checked(row) as Event;
    checkImportSeal(db, owner, purpose, event, s.text(row['signature']));
    const { ownerClaimReceiptId: id, operation: op, commandId, sequence } = event;
    const claim = byClaim.get(id) ?? s.fail();
    if (
      event.scope.campaignId !== campaignId ||
      event.scope.ownerDeviceId !== owner ||
      event.previousSha256 !== sha256 ||
      events.has(commandId) ||
      sequence !== events.size + 1 ||
      row['sequence'] !== sequence ||
      row['command_id'] !== commandId ||
      row['receipt_id'] !== event.receiptId ||
      row['checkpoint_revision'] !== event.checkpointRevisionOrNull ||
      row['candidate_id'] !== event.candidateId ||
      row['admission_batch_id'] !== event.admissionBatchId ||
      event.candidateId !== claim.candidateId ||
      event.admissionBatchId !== claim.admissionBatchId ||
      event.campaignCharacterId !== claim.campaignCharacterId
    )
      return s.fail();
    events.set(commandId, event);
    sha256 = s.hash(row['record_sha256']);
    if (op.kind === 'CLAIM') {
      if (started.has(id) || event.receiptId !== id || commandId !== claim.commandId)
        return s.fail();
      started.add(id);
      continue;
    }
    if (!started.has(id)) return s.fail();
    // Returning to NET-017 after a decision advances the signed journal only.
    if (op.kind === 'GM' && op.operation.kind === 'NAV') {
      reviewNavigationTarget(
        op.sourceFormId,
        op.operation.actionKey,
        approvals.has(id) || results.has(id),
      );
      continue;
    }
    if (results.has(id)) return s.fail();
    if (op.kind === 'GM') {
      if (approvals.has(id)) return s.fail();
      if (op.operation.kind === 'ACCEPT') approvals.set(id, event);
      else if (op.operation.kind === 'REJECT') results.set(id, event);
      continue;
    }
    if (op.kind !== 'PLAYER' || !approvals.has(id)) return s.fail();
    const decision = importedAdmissionDecisionValue(op.decision);
    if (
      decision.ownerClaimReceiptId !== id ||
      decision.admissionBatchId !== event.admissionBatchId ||
      decision.commandId !== commandId ||
      decision.campaignId !== campaignId ||
      (claim.returnMode === 'LOCAL_HANDOFF'
        ? s.uuid(op.localHandoffId) === claim.handoffIdOrNull
        : 'localHandoffId' in op)
    )
      return s.fail();
    if (decision.decision === 'ACCEPT') {
      activeControllers.set(claim.campaignCharacterId, {
        sequence,
        binding: {
          campaignCharacterId: claim.campaignCharacterId,
          deviceId: claim.address.controllingDeviceId,
          localControllerSeatId: claim.address.controllerSeat,
          inputLaneId: claim.address.controllerSeat,
        },
      });
    }
    results.set(id, event);
  }
  if (started.size !== claims.length) return s.fail();
  verifyIndexes(db, campaignId, { events, sha256, activeControllers });
  return { claims, approvals, results };
}

/** Both remote and local recipients retain the signed ACCEPT after Finish.
 * The archive caller checks the exact terminal checkpoint in this transaction. */
export function readArchivedImportInTransaction(
  db: Db,
  campaignId: string,
  ownerClaimReceiptId: string,
) {
  if (!db.inTransaction || !s.at(db, 'campaign_finish', 'campaign_id', campaignId))
    return s.fail('UNAVAILABLE');
  const { claims, approvals, results } = seatDecisions(db, campaignId);
  const claim = claims.find((c) => c.ownerClaimReceiptId === ownerClaimReceiptId) ?? s.fail();
  const approval = approvals.get(ownerClaimReceiptId) ?? s.fail();
  const accepted = results.get(ownerClaimReceiptId) ?? s.fail();
  if (
    accepted.operation.kind !== 'PLAYER' ||
    accepted.operation.decision.decision !== 'ACCEPT' ||
    approval.operation.kind !== 'GM' ||
    approval.operation.operation.kind !== 'ACCEPT' ||
    approval.operation.operation.previewChecksum !== accepted.operation.decision.proposalChecksum
  )
    return s.fail();
  return {
    claim,
    decision: accepted.operation.decision,
    approvalReceiptId: approval.receiptId,
    allocations: approval.allocated,
  };
}
export function readLocalImportResult(db: Db, campaignId: string, ownerClaimReceiptId: string) {
  return s.read(db, loadDeviceId(db), () => {
    const { claims, approvals, results } = seatDecisions(db, campaignId);
    const claim = claims.find((c) => c.ownerClaimReceiptId === ownerClaimReceiptId);
    if (claim?.returnMode !== 'LOCAL_HANDOFF') return s.fail('FOREIGN_OWNER');
    const final = results.get(ownerClaimReceiptId);
    const decision = final ?? approvals.get(ownerClaimReceiptId);
    if (!decision) return null;
    const formId: ImportedOwnerAdmission['formId'] = !final
      ? 'NET-027'
      : final.operation.kind === 'PLAYER' && final.operation.decision.decision === 'ACCEPT'
        ? 'NET-006'
        : 'NET-007';
    return { formId, decisionReceiptId: decision.receiptId };
  });
}

export function readLocalImportRoster(db: Db, owner: string, campaignId: string) {
  return s.read(db, owner, () => {
    if (!db.prepare('SELECT 1 FROM schema_migration WHERE version=29').get()) return [];
    if (
      !db
        .prepare(
          `SELECT 1 FROM gm_import_link_event WHERE campaign_id=?
        UNION ALL SELECT 1 FROM master_admission_event WHERE campaign_id=?
        UNION ALL SELECT 1 FROM master_admission_controller WHERE campaign_id=? LIMIT 1`,
        )
        .get(campaignId, campaignId, campaignId)
    )
      return [];
    const { claims, results } = seatDecisions(db, campaignId);
    return claims.flatMap((claim) => {
      const { address, ownerClaimReceiptId, candidateId, campaignCharacterId } = claim;
      const accepted = results.get(ownerClaimReceiptId);
      if (
        !isLocalImportAddress(address) ||
        accepted?.operation.kind !== 'PLAYER' ||
        accepted.operation.decision.decision !== 'ACCEPT'
      )
        return [];
      if (address.controllingDeviceId !== owner) return s.fail('FOREIGN_OWNER');
      const row = s.at(db, 'campaign_character_copy', 'campaign_character_id', campaignCharacterId);
      if (
        row?.['campaign_id'] !== campaignId ||
        row['source_uuid'] !== claim.sourceUuid ||
        (row['lifecycle_state'] !== 'ACTIVE' && row['lifecycle_state'] !== 'PROPOSED')
      )
        return s.fail('SOURCE_CHANGED');
      const payload = s.parseCanonicalObject(s.text(row['payload_json']));
      const afterSheet = admissionMechanicalSheetValue(payload['sheet']);
      if (
        payload['campaignCharacterId'] !== campaignCharacterId ||
        payload['admissionBatchId'] !== claim.admissionBatchId ||
        payload['sourceUuid'] !== claim.sourceUuid ||
        accepted.localRosterSha256 !==
          digest({ sheet: afterSheet, lifecycleState: row['lifecycle_state'] })
      )
        return s.fail('SOURCE_CHANGED');
      return [
        {
          binding: {
            networkScopeId: claim.admissionBatchId,
            localControllerSeatId: address.controllerSeat,
            campaignId,
            campaignCharacterId,
            admissionReceiptId: accepted.receiptId,
          },
          profileOwnerId: address.claimingPlayerId,
          diff: {
            sourceUuid: claim.sourceUuid,
            characterName: afterSheet.identity.name,
            afterSheet,
          },
          ownerClaimReceiptId,
          candidateId,
          address,
          offerId: claim.offerId,
          offerRevision: claim.offerRevision,
          handoffIdOrNull: claim.handoffIdOrNull ?? s.fail(),
          admissionHandoffId: s.uuid(accepted.operation.localHandoffId),
        },
      ];
    });
  });
}

interface LocalDecisionRecord {
  readonly workflowCommandId: typeof CLAIM_IMPORT | typeof DECIDE_IMPORT;
  readonly commandId: string;
  readonly receiptId: string;
  readonly ownerClaimReceiptId: string;
  readonly candidateId: string;
  readonly address: LocalImportAddress;
  readonly handoffId: string;
}

export function readLocalImportDecisionReceipt(
  db: Db,
  campaignId: string,
  commandId: string,
  requestSha256: string,
): LocalDecisionRecord | null {
  return s.read(db, loadDeviceId(db), () => {
    s.uuid(commandId);
    s.hash(requestSha256);
    const { results } = seatDecisions(db, campaignId);
    for (const { address, receipt, offer } of readLocalImportDecisions(db, campaignId)) {
      const { ownerClaimReceiptId, candidateId } = receipt;
      const common = { address, commandId, ownerClaimReceiptId, candidateId };
      if (receipt.commandId === commandId) {
        if (receipt.requestSha256 !== requestSha256) return s.fail('IDEMPOTENCY_CONFLICT');
        return {
          ...common,
          workflowCommandId: CLAIM_IMPORT,
          receiptId: ownerClaimReceiptId,
          handoffId: offer.handoffIdOrNull,
        };
      }
      const event = results.get(ownerClaimReceiptId);
      if (event?.operation.kind !== 'PLAYER' || event.commandId !== commandId) continue;
      if (event.operation.requestSha256 !== requestSha256) return s.fail('IDEMPOTENCY_CONFLICT');
      return {
        ...common,
        workflowCommandId: DECIDE_IMPORT,
        receiptId: event.receiptId,
        handoffId: s.uuid(event.operation.localHandoffId),
      };
    }
    return null;
  });
}

function writeEvent(
  db: Db,
  scope: GmRequestReviewScope,
  h: AdmissionHistory,
  rules: ImportedAdmissionRules,
  claim: ImportedClaim,
  input: EventInput,
  allocate: () => string,
) {
  const master = h.imported ?? s.fail();
  if (!db.inTransaction || h.lobbyOrNull?.sceneOrNull) return s.fail('UNAVAILABLE');
  if (
    readActiveLocalGmContext(db, scope.ownerDeviceId)?.gmLocalContextId !==
      scope.gmLocalContextId ||
    readLocalGmProfile(db, scope.ownerDeviceId)?.masterAuthorityRevision !==
      claim.masterAuthorityRevision
  )
    return s.fail('FOREIGN_OWNER');
  assertImportedClaimReservation(db, claim);
  const old = s.changes(db);
  const { event, copy } = evaluate(db, scope, h, rules, claim, input, allocate);
  const ids =
    input.operation.kind === 'CLAIM'
      ? event.allocated
      : [event.commandId, event.receiptId, ...event.allocated];
  if (new Set(ids).size !== ids.length) return s.fail('IDEMPOTENCY_CONFLICT');
  for (const id of ids) s.assertUnused(db, id);
  const { campaignId } = scope;
  const json = s.canonical(event),
    sha = s.sha(json),
    signature = sealImport(db, scope.ownerDeviceId, purpose, event);
  if (s.changes(db) !== old || sha !== master.sha256) return s.fail('SOURCE_CHANGED');
  db.prepare('INSERT INTO master_admission_event VALUES (?,?,?,?,?,?,?,?,?,?)').run(
    campaignId,
    event.sequence,
    event.admissionBatchId,
    event.candidateId,
    event.commandId,
    event.receiptId,
    event.checkpointRevisionOrNull,
    json,
    sha,
    signature,
  );
  db.prepare(
    'INSERT INTO master_admission_head VALUES (?,?,?) ON CONFLICT(campaign_id) DO UPDATE SET sequence=excluded.sequence,record_sha256=excluded.record_sha256',
  ).run(campaignId, event.sequence, sha);
  for (const id of event.allocated)
    db.prepare('INSERT INTO master_admission_identity VALUES (?,?,?)').run(
      id,
      campaignId,
      event.sequence,
    );
  let changes = 2 + event.allocated.length;
  if (copy) {
    if (input.operation.kind === 'CLAIM') {
      db.prepare('INSERT INTO campaign_character_copy VALUES (?,?,?,?,?)').run(
        copy.campaignCharacterId,
        campaignId,
        copy.sourceUuid,
        copy.lifecycleState,
        copy.payloadJson,
      );
    } else if (
      db
        .prepare(
          "UPDATE campaign_character_copy SET lifecycle_state=?,payload_json=? WHERE campaign_character_id=? AND campaign_id=? AND source_uuid=? AND lifecycle_state='PROPOSED'",
        )
        .run(
          copy.lifecycleState,
          copy.payloadJson,
          copy.campaignCharacterId,
          campaignId,
          copy.sourceUuid,
        ).changes !== 1
    )
      return s.fail('SOURCE_CHANGED');
    const active = master.activeControllers.get(copy.campaignCharacterId);
    if (active && active.sequence === event.sequence) {
      const binding = active.binding;
      assertNoImportedController(db, binding);
      if (
        db
          .prepare(
            'SELECT 1 FROM campaign_admission_controller WHERE owner_device_id=? AND (local_controller_seat_id=? OR input_lane_id=?)',
          )
          .get(binding.deviceId, binding.localControllerSeatId, binding.inputLaneId)
      )
        return s.fail('IDEMPOTENCY_CONFLICT');
      db.prepare('INSERT INTO master_admission_controller VALUES (?,?,?,?,?,?)').run(
        copy.campaignCharacterId,
        campaignId,
        event.sequence,
        binding.deviceId,
        binding.localControllerSeatId,
        binding.inputLaneId,
      );
      changes++;
    }
    advanceRevisions(
      db,
      { entity: 'campaign', entityId: campaignId },
      { stateChanged: true, projectionChanged: true, actorVisibilityChanged: true },
    );
    changes += 2;
    const row =
      s.at(db, 'campaign_character_copy', 'campaign_character_id', copy.campaignCharacterId) ??
      s.fail();
    if (
      row['lifecycle_state'] !== copy.lifecycleState ||
      row['payload_json'] !== copy.payloadJson ||
      row['source_uuid'] !== copy.sourceUuid ||
      row['campaign_id'] !== campaignId
    )
      return s.fail();
  }
  const stored = s.at(db, 'master_admission_event', 'command_id', event.commandId) ?? s.fail();
  if (
    s.changes(db) !== old + changes ||
    !s.same(s.checked(stored), event) ||
    stored['signature'] !== signature ||
    !db.inTransaction
  )
    return s.fail('SOURCE_CHANGED');
  verifyIndexes(db, campaignId, master);
  appendGmAdmissionSourceInTransaction(db, scope, {
    kind: 'MASTER_IMPORT',
    commandId: event.commandId,
    admissionBatchId: event.admissionBatchId,
    recordSha256: sha,
  });
  return event;
}
/** NPC calendar validation independently replays the admission ledger. Both reads
 * must see the same complete history before the first half of CLAIM is written. */
export function prepareImportedAdmission(
  db: Db,
  scope: GmRequestReviewScope,
  receipt: ImportOwnerReceipt,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
  allocateId: () => string,
): (claim: ImportedClaim) => void {
  const imported = rules.imported;
  if (!db.inTransaction || !imported || receipt.decision !== 'CLAIM') return s.fail('UNAVAILABLE');
  const before = s.changes(db);
  const expected = { ...receipt };
  const history = admissionDecisionStorage.readHistory(db, scope, validate, rules);
  if (!db.inTransaction || s.changes(db) !== before) return s.fail('SOURCE_CHANGED');
  let consumed = false;
  return (claim) => {
    // appendLink inserts one signed event and updates its index. No other write
    // may intervene between the checked history and its matching copy.
    if (
      consumed ||
      !db.inTransaction ||
      s.changes(db) !== before + 2 ||
      claim.campaignId !== scope.campaignId ||
      claim.ownerClaimReceiptId !== expected.ownerClaimReceiptId ||
      !s.same(claimReceipt(db, claim, expected), expected)
    )
      return s.fail('SOURCE_CHANGED');
    consumed = true;
    writeEvent(
      db,
      scope,
      history,
      imported,
      claim,
      {
        commandId: claim.commandId,
        receiptId: claim.ownerClaimReceiptId,
        operation: { kind: 'CLAIM' },
        timestamp: new Date().toISOString(),
      },
      allocateId,
    );
  };
}
function claimReceipt(db: Db, claim: ImportedClaim, receipt: ImportOwnerReceipt) {
  const { address } = claim;
  return isLocalImportAddress(address)
    ? readLocalImportOwnerReceipt(
        db,
        address,
        claim.handoffIdOrNull ?? s.fail(),
        receipt.commandId,
        receipt.requestSha256,
      )
    : readImportOwnerReceipt(db, address, receipt.commandId, receipt.requestSha256);
}

function publication(
  db: Db,
  h: AdmissionHistory,
  state: ImportedReview,
  rules: ImportedAdmissionRules,
  handoffId: string | null,
): ImportedOwnerAdmission | null {
  const gm = state.gmDecision;
  if (!gm) return null;
  const { campaignId, campaignCharacterId, admissionBatchId } = state.claim;
  const player = state.playerDecisionOrNull,
    owner = state.ownerProvenance;
  const local = state.claim.returnMode === 'LOCAL_HANDOFF';
  const formId =
    gm.decision === 'REJECT' || player?.decision === 'DECLINE'
      ? 'NET-007'
      : player
        ? 'NET-006'
        : 'NET-027';
  const assignment =
    state.proposalOrNull?.fullCampaignCopyDiffs[0].afterSheet.groupAssignmentOrNull;
  const groupLabels =
    assignment?.kind === 'EXISTING'
      ? [
          {
            groupId: assignment.groupId,
            name: h.groups.get(assignment.groupId)?.nameOrNull ?? 'Стартовая группа',
          },
        ]
      : [];
  const lobby = () => {
    const source = h.lobbyOrNull ?? s.fail();
    const own = source.copies.filter(
      (copy) => copy.controller.deviceId === owner.controllingDeviceId,
    );
    const selected =
      own.find(
        (copy) =>
          copy.controller.localControllerSeatId === owner.controllerSeat &&
          copy.admissionBatchId === admissionBatchId &&
          copy.campaignCharacterId === campaignCharacterId,
      ) ?? s.fail();
    const scene = source.sceneOrNull;
    const included = scene?.includedCopies.some(
      (copy) => copy.campaignCharacterId === campaignCharacterId,
    );
    const readiness = source.readyByDevice.find(
      (proof) => proof.deviceId === owner.controllingDeviceId,
    );
    return {
      schemaVersion: 1,
      campaignId,
      ownerDeviceId: owner.controllingDeviceId,
      campaignRevision: h.checkpoint.stateRevision,
      lobbyEventRevision: source.eventRevision,
      lobbySnapshotRevision: source.lobbySnapshotRevision,
      readinessRevision: source.readinessRevision,
      initialCampaignTimeOrNull: source.initialCampaignTimeOrNull,
      campaignStarted: scene !== null,
      // ADR 0096: Ready covers the device's exact ACTIVE IDs. Only the
      // acknowledged profile's own summary and blockers can leave the host.
      ownCopies: (local ? [selected] : own).map((copy) => ({
        campaignCharacterId: copy.campaignCharacterId,
        name: copy.name,
        lifecycleState: copy.lifecycleState,
        blockers: copy.blockers,
      })),
      includedCampaignCharacterIds: readiness?.includedCampaignCharacterIds ?? [],
      ready: readiness?.ready ?? false,
      selectedCopy: selected,
      groupNameOrNull: h.groups.get(selected.groupId)?.nameOrNull ?? null,
      peaceOrNull:
        scene && included
          ? {
              sceneId: scene.sceneId,
              campaignTimestamp: scene.campaignTimestamp,
              clockMode: scene.clockMode,
              dayPhase: scene.dayPhase,
            }
          : null,
    };
  };
  if (local !== (handoffId !== null)) return s.fail('FOREIGN_OWNER');
  const validate = local ? localImportedOwnerAdmissionValue : importedOwnerAdmissionValue;
  return validate({
    formId,
    campaignId,
    campaignCharacterId,
    admissionBatchId,
    requestIdOrNull: null,
    reviewRevisionOrNull: null,
    reviewCopyIdOrNull: null,
    admissionOrigin: 'MASTER_IMPORT',
    ownerProvenance: owner,
    campaignRevision: h.checkpoint.stateRevision,
    proposalOrNull: state.proposalOrNull,
    gmDecision: gm,
    playerDecisionOrNull: player,
    lobbyOrNull: formId === 'NET-006' ? lobby() : null,
    groupLabels,
    itemLabels: state.proposalOrNull ? rules.items : [],
    signedReturnContextOrNull: local
      ? { returnMode: 'LOCAL_HANDOFF', returnFormId: 'PLY-030', handoffIdOrNull: handoffId }
      : { returnMode: 'REMOTE_PLAYER', returnFormId: 'APP-002', handoffIdOrNull: null },
    result:
      gm.decision === 'REJECT'
        ? 'GM_REJECTED'
        : player?.decision === 'DECLINE'
          ? 'PLAYER_DECLINED'
          : player
            ? 'PLAYER_ACCEPTED'
            : 'AWAITING_PLAYER',
    decisionReceiptId: player?.receiptId ?? gm.receiptId,
    gmReasonOrNull: gm.reasonOrNull,
    ...(formId === 'NET-027'
      ? placementReview(db, h, state)
      : { capacityRecheck: null, controllerDeviceRecheck: null, canAccept: false }),
  });
}
/** Internal NET-017 selection. A subsequent address-confirmed delivery must
 * replace the original curtain ID before publishing anything to a player. */
export function readLocalImportAdmissions(
  db: Db,
  scope: GmRequestReviewScope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
) {
  return s.read(db, scope.ownerDeviceId, () => {
    const claims = readLocalImportClaims(db, scope.campaignId);
    if (!claims.length) return [];
    const h = admissionDecisionStorage.readHistory(db, scope, validate, rules);
    return claims.map((record) => {
      const { receipt, address, offer } = record;
      const state = h.imported?.batches.get(receipt.admissionBatchId ?? s.fail()) ?? s.fail();
      if (
        !s.same(state.claim.address, address) ||
        state.claim.ownerClaimReceiptId !== receipt.ownerClaimReceiptId
      )
        return s.fail('FOREIGN_OWNER');
      return {
        ...record,
        current: publication(db, h, state, rules.imported ?? s.fail(), offer.handoffIdOrNull),
      };
    });
  });
}

export function processImportedAdmission(
  db: Db,
  scope: GmRequestReviewScope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
  address: ImportOfferAddress,
  receipt: ImportOwnerReceipt,
  intentOrNull: {
    decision: ImportedAdmissionDecision;
    requestSha256: string;
    recovery: boolean;
  } | null,
  recheckController: () => void,
  handoffId: string | null = null,
  onLocalCommit?: (receipt: ImportedPlayerDecisionReceipt) => void,
): { current: ImportedOwnerAdmission | null; receiptOrNull: ImportedPlayerDecisionReceipt | null } {
  const imported = rules.imported ?? s.fail();
  importOfferAddressValue(address);
  if (isLocalImportAddress(address) !== (handoffId !== null)) return s.fail('FOREIGN_OWNER');
  const handoff = handoffId === null ? {} : { localHandoffId: s.uuid(handoffId) };
  const load = () => {
    if (
      receipt.decision !== 'CLAIM' ||
      !receipt.admissionBatchId ||
      scope.campaignId !== address.campaignId
    )
      return s.fail('FOREIGN_OWNER');
    const h = admissionDecisionStorage.readHistory(db, scope, validate, rules);
    const state = h.imported?.batches.get(receipt.admissionBatchId) ?? s.fail(),
      claim = state.claim;
    if (
      claim.ownerClaimReceiptId !== receipt.ownerClaimReceiptId ||
      claim.commandId !== receipt.commandId ||
      claim.candidateId !== receipt.candidateId ||
      claim.campaignCharacterId !== receipt.campaignCharacterId ||
      claim.offerId !== receipt.offerId ||
      claim.offerRevision !== receipt.offerRevision ||
      !s.same(address, claim.address) ||
      (handoffId !== null && handoffId === claim.handoffIdOrNull) ||
      !s.same(receipt, claimReceipt(db, claim, receipt))
    )
      return s.fail('FOREIGN_OWNER');
    return { h, state, claim };
  };
  const read = () => {
    const { h, state } = load();
    let receiptOrNull: ImportedPlayerDecisionReceipt | null = null;
    if (intentOrNull) {
      const decision = importedAdmissionDecisionValue(intentOrNull.decision);
      if (
        decision.campaignId !== scope.campaignId ||
        decision.admissionBatchId !== state.claim.admissionBatchId ||
        decision.ownerClaimReceiptId !== state.claim.ownerClaimReceiptId
      )
        return s.fail('FOREIGN_OWNER');
      const old = h.imported?.events.get(decision.commandId);
      if (state.playerDecisionOrNull?.commandId === decision.commandId) {
        if (
          !old ||
          !s.same(old.operation, {
            kind: 'PLAYER',
            decision,
            requestSha256: intentOrNull.requestSha256,
            ...handoff,
          })
        )
          return s.fail('IDEMPOTENCY_CONFLICT');
        receiptOrNull = state.playerDecisionOrNull;
      } else if (!intentOrNull.recovery) {
        // The signed history already proves absence for this owner on RECOVER.
        // Global ID availability is required only when creating a new decision.
        if (old || state.playerDecisionOrNull) return s.fail('IDEMPOTENCY_CONFLICT');
        s.assertUnused(db, decision.commandId);
        return null;
      }
    }
    return { current: publication(db, h, state, imported, handoffId), receiptOrNull };
  };
  const old = s.read(db, scope.ownerDeviceId, read);
  if (old) return old;
  const intent = intentOrNull ?? s.fail();
  commitCampaignCheckpoint(db, scope.campaignId, () => {
    const { h, claim, state } = load();
    if (isLocalImportAddress(address)) {
      const seat = readHostLocalSeatHandoff(db, address.controllingDeviceId);
      const target = seat.active;
      if (
        target?.kind !== 'CANDIDATE' ||
        target.basis !== 'IMPORTED_OWNER_CLAIM' ||
        !seat.importDelivered ||
        seat.activeHandoffIdOrNull !== handoffId ||
        target.imported?.destinationFormId !== 'NET-027' ||
        target.imported.ownerClaimReceiptIdOrNull !== claim.ownerClaimReceiptId ||
        target.imported.candidateId !== claim.candidateId ||
        target.imported.offerId !== claim.offerId ||
        target.imported.offerRevision !== claim.offerRevision ||
        target.imported.handoffIdOrNull !== claim.handoffIdOrNull ||
        !s.same(target.imported.address, address)
      )
        return s.fail('FOREIGN_OWNER');
    }
    if (intent.decision.decision === 'ACCEPT') {
      if (!hostSeatAvailable(db, h, state)) return s.fail('CAPACITY_EXCEEDED');
      const before = s.changes(db),
        checked: unknown = recheckController();
      if (checked !== undefined || s.changes(db) !== before || !db.inTransaction)
        return s.fail('SOURCE_CHANGED');
    }
    writeEvent(
      db,
      scope,
      h,
      imported,
      claim,
      {
        commandId: intent.decision.commandId,
        receiptId: randomUUID(),
        timestamp: new Date().toISOString(),
        operation: {
          kind: 'PLAYER',
          decision: intent.decision,
          requestSha256: intent.requestSha256,
          ...handoff,
        },
      },
      randomUUID,
    );
    if (isLocalImportAddress(address)) {
      const receipt =
        h.imported?.batches.get(claim.admissionBatchId)?.playerDecisionOrNull ?? s.fail();
      const result: unknown = (onLocalCommit ?? s.fail('UNAVAILABLE'))(structuredClone(receipt));
      if (result !== undefined || !db.inTransaction) return s.fail('SOURCE_CHANGED');
      const seat = readHostLocalSeatHandoff(db, address.controllingDeviceId);
      if (
        receipt.decision === 'ACCEPT' &&
        (seat.active?.kind !== 'PLAYER' ||
          seat.active.localControllerSeatId !== address.controllerSeat ||
          seat.active.admissionReceiptId !== receipt.receiptId)
      )
        return s.fail('FOREIGN_OWNER');
    }
  });
  return s.read(db, scope.ownerDeviceId, read) ?? s.fail();
}

export function importedAppliedRevisions(event: Event): RevisionVector {
  if (event.operation.kind !== 'GM') return s.fail('FOREIGN_OWNER');
  const r = event.operation.revisions;
  return {
    stateRevision: s.increment(r.stateRevision),
    projectionRevision: s.increment(r.projectionRevision),
    actorVisibilityRevision:
      event.checkpointRevisionOrNull === null
        ? r.actorVisibilityRevision
        : s.increment(r.actorVisibilityRevision),
  };
}
export function importedGmReceipt(e: Event) {
  if (e.operation.kind !== 'GM') return null;
  const op = e.operation.operation;
  if (op.kind !== 'WEAPON' && op.kind !== 'ACCEPT' && op.kind !== 'REJECT') return null;
  return {
    commandId: e.commandId,
    receiptId: e.receiptId,
    revisions: importedAppliedRevisions(e),
    result: {
      workflowCommandId:
        op.kind === 'WEAPON'
          ? 'UI-CMD-GM-WEAPON-REQUEST-RESOLVE'
          : op.kind === 'ACCEPT'
            ? 'UI-CMD-ADMISSION-GM-ACCEPT'
            : 'UI-CMD-ADMISSION-GM-REJECT',
      contextId: e.scope.gmLocalContextId,
      campaignId: e.scope.campaignId,
      admissionBatchId: e.admissionBatchId,
      candidateId: e.candidateId,
      ownerClaimReceiptId: e.ownerClaimReceiptId,
      campaignCharacterId: e.campaignCharacterId,
      proposalRevision: e.operation.proposalRevision,
      admissionOrigin: 'MASTER_IMPORT',
      timestamp: e.timestamp,
      proposalChecksumOrNull: op.kind === 'ACCEPT' ? op.previewChecksum : null,
      reasonOrNull: op.kind === 'REJECT' ? op.reason : null,
      campaignCharacterIds: [e.campaignCharacterId],
    },
  };
}
export function commitImportedGm(
  db: Db,
  scope: GmRequestReviewScope,
  validate: CampaignPrivateOwnerValidator,
  rules: AdmissionPublicationRules,
  input: {
    commandId: string;
    operation: ImportedGmOperation;
    sourceFormId: string;
    clientRequestJson: string;
    binding: ImportedReviewBinding;
    revisions: RevisionVector;
    expectedCampaignRevision?: number;
  },
  guard: () => void,
) {
  const { operation, commandId, clientRequestJson, binding, revisions, sourceFormId } = input;
  const read = () => admissionDecisionStorage.readHistory(db, scope, validate, rules);
  const old = s.read(db, scope.ownerDeviceId, () => read().imported?.events.get(commandId));
  if (old) {
    if (
      old.operation.kind !== 'GM' ||
      old.operation.clientRequestJson !== clientRequestJson ||
      !s.same(old.scope, scope)
    )
      return s.fail('IDEMPOTENCY_CONFLICT');
    return { event: old, replayed: true };
  }
  const decision = operation.kind === 'ACCEPT' || operation.kind === 'REJECT';
  const write = () => {
    // NAV writes a master admission event before advancing the GM queue.
    if (operation.kind === 'NAV') assertReplicaWritable(db, scope.campaignId);
    const h = read(),
      state = h.imported?.batches.get(binding.admissionBatchId) ?? s.fail('UNAVAILABLE');
    const cursor = readCampaignCreationCursor(db, scope.gmLocalContextId);
    if (
      cursor.kind !== 'QUEUE' ||
      cursor.targetId !== scope.campaignId ||
      cursor.formId !== 'NET-017' ||
      !s.same(cursor.revisions, revisions) ||
      state.claim.candidateId !== binding.candidateId ||
      state.claim.campaignCharacterId !== binding.campaignCharacterId ||
      state.claim.ownerClaimReceiptId !== binding.ownerClaimReceiptId ||
      state.proposalRevision !== binding.proposalRevision ||
      (decision && input.expectedCampaignRevision !== h.checkpoint.stateRevision)
    )
      return s.fail('STALE_REVISION');
    guard();
    const event = writeEvent(
      db,
      scope,
      h,
      rules.imported ?? s.fail(),
      state.claim,
      {
        timestamp: new Date().toISOString(),
        commandId,
        receiptId: randomUUID(),
        operation: {
          kind: 'GM',
          operation,
          clientRequestJson,
          sourceFormId,
          revisions,
          proposalRevision: binding.proposalRevision,
        },
      },
      randomUUID,
    );
    const after = readCampaignCreationCursor(db, scope.gmLocalContextId);
    if (!s.same(after.revisions, importedAppliedRevisions(event))) return s.fail('SOURCE_CHANGED');
    return event;
  };
  return {
    event: decision
      ? commitCampaignCheckpoint(db, scope.campaignId, write).result
      : operation.kind === 'NAV'
        ? db.transaction(write).immediate()
        : commitReceiptBoundary(db, scope.campaignId, write),
    replayed: false,
  };
}
