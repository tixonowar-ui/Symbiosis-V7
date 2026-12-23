import {
  admissionCodecReaders as r,
  admissionJsonEqual,
  admissionLocationAssignmentValue,
} from './campaign-admission-codec.js';
import {
  admissionGroupLabelsValue,
  importedFullCopyDiffValue,
  type ImportedFullCopyDiff,
  type AdmissionCapacityProof,
  type AdmissionControllerBinding,
  type AdmissionPlayerCopyResult,
  type AdmissionGroupLabel,
} from './campaign-admission-proposal.js';
import {
  campaignLobbyOwnerObservationValue,
  campaignLobbyProfileObservationValue,
  type CampaignLobbyOwnerObservation,
} from './campaign-lobby-presentation.js';
import { wireCodecPrimitives as w } from './wire-codec.js';

export interface ImportedOwnerProvenance {
  readonly kind: 'MASTER_IMPORT';
  readonly candidateId: string;
  readonly ownerClaimReceiptId: string;
  readonly claimingPlayerId: string;
  readonly controllingDeviceId: string;
  readonly controllerSeat: string;
}
export interface ImportedAdmissionDecision {
  readonly commandId: string;
  readonly campaignId: string;
  readonly ownerClaimReceiptId: string;
  readonly admissionBatchId: string;
  readonly proposalRevision: number;
  readonly proposalChecksum: string;
  readonly expectedCampaignRevision: number;
  readonly decision: 'ACCEPT' | 'DECLINE';
}
export interface ImportedProposal {
  readonly campaignId: string;
  readonly admissionBatchId: string;
  readonly admissionOrigin: 'MASTER_IMPORT';
  readonly ownerProvenance: ImportedOwnerProvenance;
  readonly reviewRevisionOrNull: null;
  readonly proposalRevision: number;
  readonly fullCampaignCopyDiffs: readonly [ImportedFullCopyDiff];
  readonly blockers: ImportedFullCopyDiff['blockers'];
  readonly proposalChecksum: string;
}
export interface ImportedPlayerDecisionReceipt extends ImportedAdmissionDecision {
  readonly receiptId: string;
  readonly requestSha256: string;
  readonly workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE';
  readonly capacityProofOrNull: AdmissionCapacityProof | null;
  readonly controllerProofOrNull: {
    readonly ownerProvenance: ImportedOwnerProvenance;
    readonly controllerBindings: readonly [AdmissionControllerBinding];
    readonly valid: true;
    readonly evaluatedCampaignRevision: number;
  } | null;
  readonly campaignRevision: number;
  readonly copies: readonly [AdmissionPlayerCopyResult];
  readonly timestamp: string;
}
export interface ImportedOwnerAdmission {
  readonly result: 'GM_REJECTED' | 'PLAYER_DECLINED' | 'PLAYER_ACCEPTED' | 'AWAITING_PLAYER';
  readonly decisionReceiptId: string;
  readonly gmReasonOrNull: string | null;
  readonly capacityRecheck: AdmissionCapacityProof | null;
  readonly controllerDeviceRecheck: {
    readonly ownerProvenance: ImportedOwnerProvenance;
    readonly controllerBindings: readonly [AdmissionControllerBinding];
    readonly valid: boolean;
    readonly evaluatedCampaignRevision: number;
  } | null;
  readonly canAccept: boolean;
  readonly formId: 'NET-027' | 'NET-006' | 'NET-007';
  readonly campaignId: string;
  readonly admissionBatchId: string;
  readonly campaignCharacterId: string;
  readonly requestIdOrNull: null;
  readonly reviewRevisionOrNull: null;
  readonly reviewCopyIdOrNull: null;
  readonly admissionOrigin: 'MASTER_IMPORT';
  readonly ownerProvenance: ImportedOwnerProvenance;
  readonly campaignRevision: number;
  readonly proposalOrNull: ImportedProposal | null;
  readonly gmDecision: {
    readonly decision: 'ACCEPT' | 'REJECT';
    readonly receiptId: string;
    readonly reasonOrNull: string | null;
  };
  readonly playerDecisionOrNull: ImportedPlayerDecisionReceipt | null;
  readonly lobbyOrNull: CampaignLobbyOwnerObservation | null;
  readonly groupLabels: readonly AdmissionGroupLabel[];
  readonly itemLabels: readonly { itemTypeId: string; name: string }[];
  readonly signedReturnContextOrNull:
    | { returnMode: 'REMOTE_PLAYER'; returnFormId: 'APP-002'; handoffIdOrNull: null }
    | { returnMode: 'LOCAL_HANDOFF'; returnFormId: 'PLY-030'; handoffIdOrNull: string };
}
function same(value: unknown, expected: unknown, path: string) {
  if (!admissionJsonEqual(value, expected)) r.invalid(path, 'matching imported admission', null);
}
function hash(value: unknown, path: string) {
  if (!/^[a-f0-9]{64}$/u.test(r.text(value, path))) r.invalid(path, 'SHA-256', null);
}
export function importedProvenanceValue(value: unknown): ImportedOwnerProvenance {
  const x = r.exact(
    value,
    'kind candidateId ownerClaimReceiptId claimingPlayerId controllingDeviceId controllerSeat',
    '$.ownerProvenance',
  );
  w.literal(x['kind'], 'MASTER_IMPORT', '$.ownerProvenance.kind');
  for (const key of [
    'candidateId',
    'ownerClaimReceiptId',
    'claimingPlayerId',
    'controllingDeviceId',
    'controllerSeat',
  ])
    r.uuid(x[key], '$.' + key);
  return r.validated(x);
}
export function importedProposalValue(value: unknown): ImportedProposal {
  const p = r.exact(
    value,
    'campaignId admissionBatchId admissionOrigin ownerProvenance reviewRevisionOrNull proposalRevision fullCampaignCopyDiffs blockers proposalChecksum',
    '$.proposal',
  );
  r.uuid(p['campaignId'], '$.campaignId');
  r.uuid(p['admissionBatchId'], '$.admissionBatchId');
  w.literal(p['admissionOrigin'], 'MASTER_IMPORT', '$.admissionOrigin');
  importedProvenanceValue(p['ownerProvenance']);
  w.literal(p['reviewRevisionOrNull'], null, '$.reviewRevisionOrNull');
  r.integer(p['proposalRevision'], '$.proposalRevision', 1);
  hash(p['proposalChecksum'], '$.proposalChecksum');
  const list = r.list(p['fullCampaignCopyDiffs'], '$.diffs');
  if (list.length !== 1) r.invalid('$.diffs', 'single claimed campaign copy', null);
  const diff = importedFullCopyDiffValue(list[0]);
  same(p['blockers'], diff.blockers, '$.blockers');
  return r.validated(p);
}
const DECISION =
  'commandId campaignId ownerClaimReceiptId admissionBatchId proposalRevision proposalChecksum expectedCampaignRevision decision';
function decisionFields(x: Record<string, unknown>) {
  r.text(x['commandId'], '$.commandId');
  for (const key of ['campaignId', 'ownerClaimReceiptId', 'admissionBatchId'])
    r.uuid(x[key], '$.' + key);
  for (const key of ['proposalRevision', 'expectedCampaignRevision'])
    r.integer(x[key], '$.' + key, 1);
  hash(x['proposalChecksum'], '$.proposalChecksum');
  return r.oneOf(x['decision'], ['ACCEPT', 'DECLINE'], '$.decision');
}
export function importedAdmissionDecisionValue(value: unknown): ImportedAdmissionDecision {
  const row = r.exact(value, DECISION, '$.decision');
  decisionFields(row);
  return r.validated(row);
}
export function importedPlayerDecisionReceiptValue(value: unknown): ImportedPlayerDecisionReceipt {
  const x = r.exact(
    value,
    DECISION +
      ' receiptId requestSha256 workflowCommandId capacityProofOrNull controllerProofOrNull campaignRevision copies timestamp',
    '$.receipt',
  );
  const accepted = decisionFields(x) === 'ACCEPT';
  r.uuid(x['receiptId'], '$.receiptId');
  r.text(x['timestamp'], '$.timestamp');
  hash(x['requestSha256'], '$.requestSha256');
  w.literal(x['workflowCommandId'], 'UI-CMD-ADMISSION-PLAYER-DECIDE', '$.workflowCommandId');
  same(x['campaignRevision'], Number(x['expectedCampaignRevision']) + 1, '$.campaignRevision');
  const copies = r.list(x['copies'], '$.copies');
  if (copies.length !== 1) r.invalid('$.copies', 'single copy', null);
  const result = r.exact(
    copies[0],
    'campaignCharacterId lifecycleState occupiesCampaignPlace groupIdOrNull locationAssignmentOrNull controllerBindingOrNull',
    '$.copy',
  );
  const id = r.uuid(result['campaignCharacterId'], '$.campaignCharacterId');
  same(result['occupiesCampaignPlace'], accepted, '$.occupied');
  if (!accepted) {
    same(result['lifecycleState'], 'DECLINED', '$.lifecycleState');
    for (const key of ['groupIdOrNull', 'locationAssignmentOrNull', 'controllerBindingOrNull'])
      same(result[key], null, '$.' + key);
    same(x['capacityProofOrNull'], null, '$.capacity');
    same(x['controllerProofOrNull'], null, '$.controller');
  } else {
    r.oneOf(result['lifecycleState'], ['ACTIVE', 'PROPOSED'], '$.lifecycleState');
    r.uuid(result['groupIdOrNull'], '$.groupId');
    admissionLocationAssignmentValue(result['locationAssignmentOrNull'], '$.location');
    const proof = r.exact(
      x['controllerProofOrNull'],
      'ownerProvenance controllerBindings valid evaluatedCampaignRevision',
      '$.controller',
    );
    const owner = importedProvenanceValue(proof['ownerProvenance']);
    same(owner.ownerClaimReceiptId, x['ownerClaimReceiptId'], '$.claim');
    same(proof['valid'], true, '$.valid');
    same(proof['evaluatedCampaignRevision'], x['expectedCampaignRevision'], '$.revision');
    const binding = {
      campaignCharacterId: id,
      deviceId: owner.controllingDeviceId,
      localControllerSeatId: owner.controllerSeat,
      inputLaneId: owner.controllerSeat,
    };
    same(proof['controllerBindings'], [binding], '$.controllerBindings');
    same(result['controllerBindingOrNull'], binding, '$.controllerBindingOrNull');
    const capacity = r.exact(
      x['capacityProofOrNull'],
      'activePlayerCapacity occupiedCampaignPlaceCount activePcCount candidateCount fitsCurrentCapacity evaluatedCampaignRevision',
      '$.capacity',
    );
    const max = r.integer(capacity['activePlayerCapacity'], '$.limit', 1),
      occupied = r.integer(capacity['occupiedCampaignPlaceCount'], '$.occupied', 0);
    if (
      occupied >= max ||
      max > 5 ||
      r.integer(capacity['activePcCount'], '$.activePcCount', 0) > occupied
    )
      r.invalid('$.capacity', 'free campaign place', null);
    same(capacity['fitsCurrentCapacity'], true, '$.capacity');
    same(capacity['candidateCount'], 1, '$.count');
    same(capacity['evaluatedCampaignRevision'], x['expectedCampaignRevision'], '$.revision');
  }
  return r.validated(x);
}
export function importedOwnerAdmissionValue(value: unknown): ImportedOwnerAdmission {
  return ownerAdmission(value, false);
}
export function localImportedOwnerAdmissionValue(value: unknown): ImportedOwnerAdmission {
  return ownerAdmission(value, true);
}
function ownerAdmission(value: unknown, local: boolean): ImportedOwnerAdmission {
  const row = r.exact(
    value,
    'formId campaignId admissionBatchId campaignCharacterId requestIdOrNull reviewRevisionOrNull reviewCopyIdOrNull admissionOrigin ownerProvenance campaignRevision proposalOrNull gmDecision playerDecisionOrNull lobbyOrNull groupLabels itemLabels signedReturnContextOrNull canAccept result gmReasonOrNull decisionReceiptId capacityRecheck controllerDeviceRecheck',
    '$.importedAdmission',
  );
  if (typeof row['canAccept'] !== 'boolean' || (row['canAccept'] && row['formId'] !== 'NET-027'))
    r.invalid('$.canAccept', 'pending proposal with available controller and capacity', null);
  const owner = importedProvenanceValue(row['ownerProvenance']);
  for (const key of ['campaignId', 'admissionBatchId', 'campaignCharacterId'])
    r.uuid(row[key], '$.' + key);
  for (const key of ['requestIdOrNull', 'reviewRevisionOrNull', 'reviewCopyIdOrNull'])
    same(row[key], null, '$.' + key);
  r.integer(row['campaignRevision'], '$.campaignRevision', 1);
  same(row['admissionOrigin'], 'MASTER_IMPORT', '$.origin');
  const context = r.exact(
    row['signedReturnContextOrNull'],
    'returnMode returnFormId handoffIdOrNull',
    '$.return',
  );
  same(context['returnMode'], local ? 'LOCAL_HANDOFF' : 'REMOTE_PLAYER', '$.returnMode');
  same(context['returnFormId'], local ? 'PLY-030' : 'APP-002', '$.returnFormId');
  if (local) r.uuid(context['handoffIdOrNull'], '$.handoffIdOrNull');
  else same(context['handoffIdOrNull'], null, '$.handoffIdOrNull');
  const gm = r.exact(row['gmDecision'], 'decision receiptId reasonOrNull', '$.gmDecision');
  r.uuid(gm['receiptId'], '$.receiptId');
  const groups = admissionGroupLabelsValue(row['groupLabels']);
  r.unique(
    r.list(row['itemLabels'], '$.items').map((item) => {
      const label = r.exact(item, 'itemTypeId name', '$.item');
      r.text(label['name'], '$.item.name');
      return r.text(label['itemTypeId'], '$.item.itemTypeId');
    }),
    '$.items',
  );
  const player =
    row['playerDecisionOrNull'] === null
      ? null
      : importedPlayerDecisionReceiptValue(row['playerDecisionOrNull']);
  same(
    row['result'],
    gm['decision'] === 'REJECT'
      ? 'GM_REJECTED'
      : player?.decision === 'DECLINE'
        ? 'PLAYER_DECLINED'
        : player
          ? 'PLAYER_ACCEPTED'
          : 'AWAITING_PLAYER',
    '$.result',
  );
  same(row['decisionReceiptId'], player?.receiptId ?? gm['receiptId'], '$.decisionReceiptId');
  same(row['gmReasonOrNull'], gm['reasonOrNull'], '$.gmReasonOrNull');
  if (row['formId'] === 'NET-027') {
    const capacity = r.exact(
      row['capacityRecheck'],
      'activePlayerCapacity occupiedCampaignPlaceCount activePcCount candidateCount fitsCurrentCapacity evaluatedCampaignRevision',
      '$.capacity',
    );
    const max = r.integer(capacity['activePlayerCapacity'], '$.limit', 1),
      occupied = r.integer(capacity['occupiedCampaignPlaceCount'], '$.occupied', 0);
    if (
      // CMP-014 can shrink to the ACTIVE count while accepted PROPOSED
      // characters still hold places. The player must still be able to decline.
      occupied > 5 ||
      max > 5 ||
      r.integer(capacity['activePcCount'], '$.activePcCount', 0) > Math.min(occupied, max)
    )
      r.invalid('$.capacity', 'campaign places', null);
    same(capacity['candidateCount'], 1, '$.count');
    same(capacity['fitsCurrentCapacity'], occupied < max, '$.capacity');
    same(capacity['evaluatedCampaignRevision'], row['campaignRevision'], '$.revision');
    const check = r.exact(
      row['controllerDeviceRecheck'],
      'ownerProvenance controllerBindings valid evaluatedCampaignRevision',
      '$.controller',
    );
    if (
      typeof check['valid'] !== 'boolean' ||
      (row['canAccept'] && (!check['valid'] || occupied >= max))
    )
      r.invalid('$.canAccept', 'controller and capacity available', null);
    same(check['ownerProvenance'], owner, '$.controller.owner');
    same(check['evaluatedCampaignRevision'], row['campaignRevision'], '$.controller.revision');
    same(
      check['controllerBindings'],
      [
        {
          campaignCharacterId: row['campaignCharacterId'],
          deviceId: owner.controllingDeviceId,
          localControllerSeatId: owner.controllerSeat,
          inputLaneId: owner.controllerSeat,
        },
      ],
      '$.controller.bindings',
    );
  } else {
    same(row['controllerDeviceRecheck'], null, '$.controller');
    same(row['capacityRecheck'], null, '$.capacity');
  }
  if (gm['decision'] === 'REJECT') {
    if (!r.raw(gm['reasonOrNull'], '$.reason').trim()) r.invalid('$.reason', 'reason', null);
    same(row['proposalOrNull'], null, '$.proposal');
    same(player, null, '$.player');
    same(groups, [], '$.groups');
    same(row['itemLabels'], [], '$.items');
  } else {
    same(gm['decision'], 'ACCEPT', '$.decision');
    same(gm['reasonOrNull'], null, '$.reason');
    const proposal = importedProposalValue(row['proposalOrNull']);
    const diff = proposal.fullCampaignCopyDiffs[0],
      assignment = diff.afterSheet.groupAssignmentOrNull;
    same(
      groups.map((v) => v.groupId),
      assignment?.kind === 'EXISTING' ? [assignment.groupId] : [],
      '$.groups',
    );
    same(proposal.ownerProvenance, owner, '$.owner');
    same(proposal.campaignId, row['campaignId'], '$.campaign');
    same(proposal.admissionBatchId, row['admissionBatchId'], '$.batch');
    same(diff.campaignCharacterIdOrNull, row['campaignCharacterId'], '$.copyId');
    if (player) {
      same(player.ownerClaimReceiptId, owner.ownerClaimReceiptId, '$.claim');
      same(player.copies[0].campaignCharacterId, row['campaignCharacterId'], '$.copyId');
      for (const key of [
        'campaignId',
        'admissionBatchId',
        'proposalRevision',
        'proposalChecksum',
      ] as const)
        same(player[key], proposal[key], '$.' + key);
      if (player.campaignRevision > Number(row['campaignRevision']))
        r.invalid('$.receipt', 'confirmed revision', null);
      if (player.decision === 'ACCEPT') {
        same(player.controllerProofOrNull?.ownerProvenance, owner, '$.owner');
        same(
          player.copies[0].locationAssignmentOrNull,
          diff.afterSheet.locationAssignmentOrNull,
          '$.location',
        );
        same(
          player.copies[0].lifecycleState,
          diff.blockers.length ? 'PROPOSED' : 'ACTIVE',
          '$.state',
        );
        const lobby = local
          ? campaignLobbyProfileObservationValue(row['lobbyOrNull'])
          : campaignLobbyOwnerObservationValue(row['lobbyOrNull']);
        if (local && lobby.ownCopies.length !== 1)
          r.invalid('$.lobby.ownCopies', 'only the acknowledged import', null);
        same(lobby.campaignId, row['campaignId'], '$.campaign');
        same(lobby.campaignRevision, row['campaignRevision'], '$.revision');
        same(
          lobby.selectedCopy.controller,
          player.copies[0].controllerBindingOrNull,
          '$.controller',
        );
        same(lobby.selectedCopy.admissionBatchId, proposal.admissionBatchId, '$.batch');
        same(lobby.selectedCopy.sheet, diff.afterSheet, '$.sheet');
        same(lobby.selectedCopy.blockers, diff.blockers, '$.blockers');
        same(lobby.selectedCopy.groupId, player.copies[0].groupIdOrNull, '$.group');
      }
    }
  }
  if (player?.decision !== 'ACCEPT') same(row['lobbyOrNull'], null, '$.lobby');
  same(
    row['formId'],
    player?.decision === 'ACCEPT'
      ? 'NET-006'
      : player || gm['decision'] === 'REJECT'
        ? 'NET-007'
        : 'NET-027',
    '$.formId',
  );
  return r.validated(row);
}
