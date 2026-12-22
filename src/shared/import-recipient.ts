import type { ActionKey } from '@generated/types/atlas.js';
import { admissionCodecReaders as r, admissionJsonEqual } from './campaign-admission-codec.js';
import {
  importedAdmissionDecisionValue,
  importedOwnerAdmissionValue,
  importedPlayerDecisionReceiptValue,
  type ImportedAdmissionDecision,
  type ImportedOwnerAdmission,
  type ImportedPlayerDecisionReceipt,
} from './campaign-admission-import.js';
import type { WorkflowCommandRequestMessage, RevisionVector, JsonObject } from './wire-protocol.js';
import {
  campaignLobbyCommandValue,
  campaignReadyReceiptValue,
  type CampaignReadyCommand,
  type CampaignReadyReceipt,
} from './campaign-lobby.js';
import { campaignReadyBrowserRequestValue } from './campaign-lobby-presentation.js';

export const REGISTER_IMPORT = 'UI-CMD-IMPORT-RECIPIENT-REGISTER';
export const CLAIM_IMPORT = 'UI-CMD-IMPORTED-OWNER-CLAIM';
export const DECIDE_IMPORT = 'UI-CMD-ADMISSION-PLAYER-DECIDE';
export const READY_IMPORT = 'UI-CMD-CAMPAIGN-READY-SET';
export type ImportBrowserCommand = WorkflowCommandRequestMessage<
  typeof REGISTER_IMPORT | typeof CLAIM_IMPORT | typeof DECIDE_IMPORT | typeof READY_IMPORT
>;

export interface ImportRecipientAddress {
  readonly campaignId: string;
  readonly technicalSessionId: string;
  readonly claimingPlayerId: string;
  readonly controllingDeviceId: string;
  readonly controllerSeat: string;
  readonly registrationRevision: number;
  readonly label: string;
}

interface Offer {
  readonly candidateId: string;
  readonly offerId: string;
  readonly offerRevision: number;
}
interface SignedOffer extends Offer {
  readonly authorityRevision: number;
  readonly signature: string;
}
interface Intent {
  readonly commandId: string;
  readonly requestSha256: string;
}
export interface ImportOwnerDecision extends SignedOffer, Intent {
  readonly decision: 'CLAIM' | 'DECLINE';
}
export interface ImportOwnerReceipt extends Offer, Intent {
  readonly ownerClaimReceiptId: string;
  readonly decision: 'CLAIM' | 'DECLINE';
  readonly campaignCharacterId: string | null;
  readonly admissionBatchId: string | null;
}
export interface ImportRecipientCurrent extends SignedOffer {
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly name: string;
  readonly returnMode: 'REMOTE_PLAYER';
  readonly returnFormId: 'APP-002';
  readonly handoffIdOrNull: null;
  readonly receiptOrNull: ImportOwnerReceipt | null;
}
export interface ImportRegistration extends Intent {
  readonly receiptId: string;
  readonly address: ImportRecipientAddress;
}
export type ImportAcknowledgement =
  | { kind: 'REGISTER'; registration: ImportRegistration }
  | { kind: 'CLAIM'; receipt: ImportOwnerReceipt }
  | { kind: 'DECIDE'; receipt: ImportedPlayerDecisionReceipt }
  | { kind: 'READY'; receipt: CampaignReadyReceipt };
export type ImportIntent =
  | ({ kind: 'REGISTER'; label: string } & Intent)
  | { kind: 'CLAIM'; decision: ImportOwnerDecision }
  | { kind: 'DECIDE'; decision: ImportedAdmissionDecision; requestSha256: string }
  | {
      kind: 'READY';
      decision: CampaignReadyCommand;
      requestSha256: string;
      includedCampaignCharacterIds: readonly string[];
      readinessRevision: number;
    };
export interface ImportPeerCurrent {
  readonly registration: ImportRegistration;
  readonly offerOrNull: ImportRecipientCurrent | null;
  readonly admissionOrNull: ImportedOwnerAdmission | null;
}
/** A valid transport frame must still contain the exact independently
 * addressable proposal that the player's command will acknowledge. */
export function verifyImportedProposalDigest(
  current: ImportPeerCurrent,
  digest: (value: unknown) => string,
) {
  const proposal = current.admissionOrNull?.proposalOrNull;
  if (!proposal) return;
  const { proposalChecksum, ...content } = proposal;
  if (digest(content) !== proposalChecksum) invalidRecipient();
}
export type ImportOwnerForm = 'NET-003' | 'NET-028' | 'NET-027' | 'NET-006' | 'NET-007';
export function invalidRecipient(): never {
  throw new Error('Unconfirmed import recipient');
}
export function recipientHash(value: unknown): string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value : invalidRecipient();
}
function identities(o: Record<string, unknown>, fields: string) {
  for (const field of fields.split(' ')) r.uuid(o[field], field);
}
export function importLabel(value: unknown): string {
  const label = r.text(value, 'label');
  if (label.trim() !== label || !label || Array.from(label).some((c) => c.charCodeAt(0) < 32))
    invalidRecipient();
  return label;
}
export function importRecipientAddressValue(value: unknown): ImportRecipientAddress {
  const ids = 'campaignId technicalSessionId claimingPlayerId controllingDeviceId controllerSeat';
  const o = r.exact(value, ids + ' registrationRevision label', 'address');
  identities(o, ids);
  if (new Set(ids.split(' ').map((k) => o[k])).size !== 5) invalidRecipient();
  r.integer(o['registrationRevision'], 'registrationRevision', 1);
  importLabel(o['label']);
  return r.validated(o);
}
export function importRegistrationValue(value: unknown): ImportRegistration {
  const o = r.exact(value, 'commandId receiptId requestSha256 address', 'registration');
  identities(o, 'commandId receiptId');
  recipientHash(o['requestSha256']);
  importRecipientAddressValue(o['address']);
  return r.validated(o);
}
const signedFields = 'candidateId offerId offerRevision authorityRevision signature';
function signedOffer(o: Record<string, unknown>) {
  identities(o, 'candidateId offerId');
  r.integer(o['offerRevision'], 'offerRevision', 1);
  r.integer(o['authorityRevision'], 'authorityRevision', 0);
  if (!/^[A-Za-z0-9+/]{86}==$/u.test(r.text(o['signature'], 'signature'))) invalidRecipient();
}
export function importOwnerReceiptValue(value: unknown): ImportOwnerReceipt {
  const o = r.exact(
    value,
    'candidateId offerId offerRevision ownerClaimReceiptId decision commandId requestSha256 campaignCharacterId admissionBatchId',
    'receipt',
  );
  identities(o, 'candidateId offerId ownerClaimReceiptId commandId');
  r.integer(o['offerRevision'], 'offerRevision', 1);
  recipientHash(o['requestSha256']);
  const decision = r.oneOf(o['decision'], ['CLAIM', 'DECLINE'], 'decision');
  if (decision === 'CLAIM') identities(o, 'campaignCharacterId admissionBatchId');
  else if (o['campaignCharacterId'] !== null || o['admissionBatchId'] !== null) invalidRecipient();
  return r.validated(o);
}
export function importRecipientCurrentValue(value: unknown): ImportRecipientCurrent {
  const o = r.exact(
    value,
    signedFields +
      ' sourceUuid documentChecksum name returnMode returnFormId handoffIdOrNull receiptOrNull',
    'offer',
  );
  signedOffer(o);
  // The FINAL source identifier is opaque (including pre-UUIDv4 exports).
  // Preserve the same identity accepted by the signed GM import and full diff.
  r.text(o['sourceUuid'], 'sourceUuid');
  recipientHash(o['documentChecksum']);
  r.text(o['name'], 'name');
  if (
    o['returnMode'] !== 'REMOTE_PLAYER' ||
    o['returnFormId'] !== 'APP-002' ||
    o['handoffIdOrNull'] !== null
  )
    invalidRecipient();
  if (o['receiptOrNull'] !== null) {
    const receipt = importOwnerReceiptValue(o['receiptOrNull']);
    if (
      receipt.candidateId !== o['candidateId'] ||
      receipt.offerId !== o['offerId'] ||
      receipt.offerRevision !== o['offerRevision']
    )
      invalidRecipient();
  }
  return r.validated(o);
}
export function importPeerCurrentValue(value: unknown): ImportPeerCurrent {
  const o = r.exact(value, 'registration offerOrNull admissionOrNull', 'current');
  const { address } = importRegistrationValue(o['registration']);
  const offer = o['offerOrNull'] === null ? null : importRecipientCurrentValue(o['offerOrNull']);
  if (o['admissionOrNull'] !== null) {
    const admission = importedOwnerAdmissionValue(o['admissionOrNull']);
    const receipt = offer?.receiptOrNull;
    if (
      receipt?.decision !== 'CLAIM' ||
      admission.campaignId !== address.campaignId ||
      (admission.proposalOrNull &&
        admission.proposalOrNull.fullCampaignCopyDiffs[0].sourceUuid !== offer?.sourceUuid) ||
      admission.admissionBatchId !== receipt.admissionBatchId ||
      admission.campaignCharacterId !== receipt.campaignCharacterId ||
      !admissionJsonEqual(admission.ownerProvenance, {
        kind: 'MASTER_IMPORT',
        candidateId: receipt.candidateId,
        ownerClaimReceiptId: receipt.ownerClaimReceiptId,
        claimingPlayerId: address.claimingPlayerId,
        controllingDeviceId: address.controllingDeviceId,
        controllerSeat: address.controllerSeat,
      })
    )
      invalidRecipient();
  }
  return r.validated(o);
}
export function importIntentValue(value: unknown): ImportIntent {
  const kind = (value as Record<string, unknown>)['kind'];
  if (kind === 'REGISTER') {
    const o = r.exact(value, 'kind commandId requestSha256 label', 'registration');
    identities(o, 'commandId');
    recipientHash(o['requestSha256']);
    importLabel(o['label']);
  } else if (kind === 'CLAIM') {
    const o = r.exact(value, 'kind decision', 'owner');
    const decision = r.exact(
      o['decision'],
      signedFields + ' commandId requestSha256 decision',
      'decision',
    );
    signedOffer(decision);
    identities(decision, 'commandId');
    recipientHash(decision['requestSha256']);
    r.oneOf(decision['decision'], ['CLAIM', 'DECLINE'], 'decision');
  } else if (kind === 'DECIDE') {
    const o = r.exact(value, 'kind requestSha256 decision', 'admission');
    recipientHash(o['requestSha256']);
    importedAdmissionDecisionValue(o['decision']);
  } else if (kind === 'READY') {
    const o = r.exact(
      value,
      'kind requestSha256 decision includedCampaignCharacterIds readinessRevision',
      'ready',
    );
    recipientHash(o['requestSha256']);
    if (campaignLobbyCommandValue(o['decision']).workflowCommandId !== READY_IMPORT)
      invalidRecipient();
    r.integer(o['readinessRevision'], 'readinessRevision', 0);
    const ids = r
      .list(o['includedCampaignCharacterIds'], 'includedCampaignCharacterIds')
      .map((id) => r.uuid(id, 'campaignCharacterId'));
    // Same exact nonempty device roster as campaignReadyReceiptValue.
    if (!ids.length || ids.length > 5 || ids.some((id, i) => i > 0 && ids[i - 1]! >= id))
      invalidRecipient();
  } else invalidRecipient();
  return r.validated(value);
}
export function importAcknowledgementValue(value: unknown): ImportAcknowledgement {
  const kind = (value as Record<string, unknown>)['kind'];
  if (kind === 'REGISTER')
    importRegistrationValue(r.exact(value, 'kind registration', 'registration')['registration']);
  else if (kind === 'CLAIM')
    importOwnerReceiptValue(r.exact(value, 'kind receipt', 'owner')['receipt']);
  else if (kind === 'DECIDE')
    importedPlayerDecisionReceiptValue(r.exact(value, 'kind receipt', 'admission')['receipt']);
  else if (kind === 'READY')
    campaignReadyReceiptValue(r.exact(value, 'kind receipt', 'ready')['receipt']);
  else invalidRecipient();
  return r.validated(value);
}

export function importActions(
  formId: ImportOwnerForm,
  current: ImportPeerCurrent,
  supported: readonly string[] = [],
): ActionKey[] {
  const admission = current.admissionOrNull;
  switch (formId) {
    case 'NET-003':
      return [];
    case 'NET-028':
      return current.offerOrNull?.receiptOrNull === null
        ? ['NET-028::CTA::001', 'NET-028::CTA::002']
        : [];
    case 'NET-006': {
      const lobby = admission?.lobbyOrNull;
      const keys: ActionKey[] = ['NET-006::CTA::001'];
      if (
        lobby &&
        !lobby.campaignStarted &&
        lobby.includedCampaignCharacterIds.length > 0 &&
        supported.includes(READY_IMPORT)
      )
        keys.push(lobby.ready ? 'NET-006::CTA::004' : 'NET-006::CTA::003');
      return keys;
    }
    case 'NET-007':
      return admission?.proposalOrNull
        ? ['NET-007::CTA::001', 'NET-007::CTA::003']
        : ['NET-007::CTA::003'];
    case 'NET-027':
      return admission?.formId === 'NET-006'
        ? ['NET-027::CTA::001']
        : admission?.formId === 'NET-007'
          ? ['NET-027::CTA::002']
          : admission?.canAccept
            ? ['NET-027::CTA::003', 'NET-027::CTA::004']
            : ['NET-027::CTA::004'];
  }
}
export interface RecipientPresentation extends RevisionVector {
  readonly contextId: string;
  readonly networkScopeId: string;
  readonly controllerSeat: string;
  readonly deviceId: string;
  readonly campaignId: string;
  readonly importedRecipient: ImportPeerCurrent;
}

export function recipientPresentationValue(form: string, value: unknown): RecipientPresentation {
  const o = r.exact(
    value,
    'contextId networkScopeId controllerSeat deviceId campaignId importedRecipient stateRevision projectionRevision actorVisibilityRevision',
    'recipient',
  );
  identities(o, 'contextId networkScopeId controllerSeat deviceId campaignId');
  for (const k of ['stateRevision', 'projectionRevision', 'actorVisibilityRevision'])
    r.integer(o[k], k, 0);
  const current = importPeerCurrentValue(o['importedRecipient']);
  const { address } = current.registration;
  const admission = current.admissionOrNull;
  if (
    o['controllerSeat'] !== address.controllerSeat ||
    o['deviceId'] !== address.controllingDeviceId ||
    o['campaignId'] !== address.campaignId ||
    current.offerOrNull?.receiptOrNull?.decision === 'DECLINE' ||
    (form !== recipientForm(current, false) && !(form === 'NET-027' && admission?.proposalOrNull))
  )
    invalidRecipient();
  return r.validated(o);
}
export function recipientForm(current: ImportPeerCurrent, diff: boolean): ImportOwnerForm {
  if (!current.offerOrNull) return 'NET-003';
  const admission = current.admissionOrNull;
  if (!admission) return 'NET-028';
  if (diff && admission.proposalOrNull) return 'NET-027';
  return admission.formId;
}

/** Reconstruct the complete request from the authority's prior delivery. No browser address fields. */
export function importBrowserCommand(
  action: ActionKey,
  id: string,
  revision: RevisionVector,
  p: JsonObject,
  label?: unknown,
): ImportBrowserCommand {
  const commandId = r.uuid(id, 'commandId');
  const common = {
    role: 'player',
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    commandId,
    expectedRevisions: revision,
  } as const;
  const scope = {
    contextId: r.uuid(p['contextId'], 'contextId'),
    networkScopeId: r.uuid(p['networkScopeId'], 'networkScopeId'),
    campaignId: r.uuid(p['campaignId'], 'campaignId'),
  };
  if (action === 'NET-003::CTA::006')
    return {
      ...common,
      workflowCommandId: REGISTER_IMPORT,
      payload: { ...scope, label: importLabel(label) },
    };
  const current = importPeerCurrentValue(p['importedRecipient']);
  const offer = current.offerOrNull ?? invalidRecipient();
  if (action === 'NET-028::CTA::001' || action === 'NET-028::CTA::002') {
    if (offer.receiptOrNull) invalidRecipient();
    return {
      ...common,
      workflowCommandId: CLAIM_IMPORT,
      payload: {
        ...scope,
        candidateId: offer.candidateId,
        offerId: offer.offerId,
        offerRevision: offer.offerRevision,
        authorityRevision: offer.authorityRevision,
        signature: offer.signature,
        decision: action === 'NET-028::CTA::001' ? 'CLAIM' : 'DECLINE',
      },
    };
  }
  const admission = current.admissionOrNull ?? invalidRecipient();
  if (action === 'NET-006::CTA::003' || action === 'NET-006::CTA::004') {
    const lobby = admission.lobbyOrNull ?? invalidRecipient();
    if (
      admission.formId !== 'NET-006' ||
      !importActions('NET-006', current, [READY_IMPORT]).includes(action)
    )
      invalidRecipient();
    return campaignReadyBrowserRequestValue({
      ...common,
      workflowCommandId: READY_IMPORT,
      payload: {
        campaignId: scope.campaignId,
        expectedLobbySnapshotRevision: lobby.lobbySnapshotRevision,
        ready: action === 'NET-006::CTA::003',
      },
    });
  }
  const proposal = admission.proposalOrNull ?? invalidRecipient();
  if (
    (action !== 'NET-027::CTA::003' && action !== 'NET-027::CTA::004') ||
    admission.formId !== 'NET-027'
  )
    invalidRecipient();
  return {
    ...common,
    workflowCommandId: DECIDE_IMPORT,
    payload: {
      ...scope,
      ownerClaimReceiptId: admission.ownerProvenance.ownerClaimReceiptId,
      admissionBatchId: admission.admissionBatchId,
      proposalRevision: proposal.proposalRevision,
      proposalChecksum: proposal.proposalChecksum,
      expectedCampaignRevision: admission.campaignRevision,
      decision: action === 'NET-027::CTA::003' ? 'ACCEPT' : 'DECLINE',
    },
  };
}
