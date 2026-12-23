import type { ConfirmedProjectionSnapshot as Snapshot } from '../../ws-client.js';
import type { ProjectionSnapshotV2Message } from '@shared/wire-v2-protocol.js';
import type { JsonObject, WorkflowCommandId } from '@shared/wire-protocol.js';
import {
  admissionCodecReaders as r,
  admissionJsonEqual as same,
} from '@shared/campaign-admission-codec.js';
import {
  type ImportBrowserCommand,
  type ImportOwnerForm,
  type ImportPeerCurrent,
  REGISTER_IMPORT,
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  READY_IMPORT,
  invalidRecipient as fail,
  importActions,
  recipientPresentationValue,
  importPeerCurrentValue,
  importAcknowledgementValue,
  verifyImportedProposalDigest,
} from '@shared/import-recipient.js';
import type { OwnerCommandWitness, OwnerReceiptWitness } from './owner-reconnect-witness.js';
import type { OwnerBrowserCommand } from './admission-client.js';
import { reconnectFingerprint as fingerprint } from '@shared/reconnect-fingerprint.js';

export function decodeRecipientPresentation(
  message: ProjectionSnapshotV2Message,
  caps: readonly WorkflowCommandId[],
): JsonObject {
  const { base, layers } = message.presentation;
  const p = recipientPresentationValue(base.formId, base.roleFilteredPayload);
  const a = p.importedRecipient;
  verifyImportedProposalDigest(a, fingerprint);
  if (
    message.projectionRole !== 'player' ||
    layers.length !== 0 ||
    !caps.includes(REGISTER_IMPORT) ||
    !caps.includes(CLAIM_IMPORT) ||
    !caps.includes(DECIDE_IMPORT) ||
    message.revisions.stateRevision !== p.stateRevision ||
    message.revisions.projectionRevision !== p.projectionRevision ||
    message.revisions.actorVisibilityRevision !== p.actorVisibilityRevision ||
    base.routeBindings.length !== (base.formId === 'NET-028' ? 2 : 1) ||
    base.routeBindings[0]?.value !== p.campaignId ||
    base.routeBindings.some(
      (binding, index) => binding.parameterIndex !== index || binding.source !== 'inherited',
    ) ||
    (base.formId === 'NET-028' && base.routeBindings[1]?.value !== a.offerOrNull?.candidateId) ||
    !same(base.availableActionKeys, importActions(base.formId as ImportOwnerForm, a, caps))
  )
    fail();
  return base.roleFilteredPayload;
}
function identity(snapshot: Snapshot) {
  const p = snapshot.projection;
  return fingerprint([p['deviceId'], p['networkScopeId'], p['campaignId'], p['controllerSeat']]);
}
function registration(p: ImportPeerCurrent) {
  return fingerprint(p.registration);
}
function immutableOffer(p: ImportPeerCurrent) {
  return p.offerOrNull ? fingerprint({ ...p.offerOrNull, receiptOrNull: null }) : null;
}
export function lobbyBasis(current: Pick<ImportPeerCurrent, 'admissionOrNull'>) {
  const lobby = current.admissionOrNull?.lobbyOrNull;
  return (
    lobby && {
      events: lobby.lobbyEventRevision,
      snapshot: lobby.lobbySnapshotRevision,
      revision: lobby.readinessRevision,
      campaign: lobby.campaignRevision,
      included: fingerprint(lobby.includedCampaignCharacterIds),
      ready: lobby.ready,
    }
  );
}
type LobbyBasis = NonNullable<ReturnType<typeof lobbyBasis>>;

/** The receipt proves one particular roster. Later admissions may replace that
 * roster without advancing readiness or adding an event to the lobby journal. */
export function matchesImportedReady(
  before: LobbyBasis,
  latest: LobbyBasis,
  confirmedRevision: number,
  requested: boolean,
) {
  if (
    latest.revision < confirmedRevision ||
    latest.events <= before.events ||
    latest.campaign < before.campaign
  )
    return false;
  const laterDecision = latest.revision > confirmedRevision;
  if (latest.snapshot !== before.snapshot)
    return (
      (latest.campaign > before.campaign || latest.events > before.events + 1) &&
      (laterDecision || !latest.ready)
    );
  return latest.included === before.included && (laterDecision || latest.ready === requested);
}

function continuity(source: Snapshot, confirmedDecline?: (next: Snapshot) => boolean) {
  const p = importPeerCurrentValue(source.projection['importedRecipient']);
  const receipt = p.offerOrNull?.receiptOrNull;
  const a = p.admissionOrNull;
  const before = {
    identity: identity(source),
    device: source.projection['deviceId'],
    context: source.projection['contextId'],
    registration: registration(p),
    form: source.formId,
    revision: source.revisions,
    offer: immutableOffer(p),
    offerId: p.offerOrNull?.offerId,
    receipt: receipt ? fingerprint(receipt) : null,
    proposal: a ? fingerprint([a.proposalOrNull, a.gmDecision]) : null,
    campaignRevision: a?.campaignRevision ?? null,
    decision: a?.playerDecisionOrNull ? fingerprint(a.playerDecisionOrNull) : null,
    lobby: lobbyBasis(p),
    value: fingerprint(p),
  };
  return (next: Snapshot, reconnect = false) => {
    const n = next.projection;
    if (next.formId === 'APP-002')
      return (
        reconnect &&
        n['deviceId'] === before.device &&
        (before.form === 'NET-007' ||
          (before.form === 'NET-028' && !before.receipt && confirmedDecline?.(next) === true))
      );
    if (
      !n['importedRecipient'] ||
      identity(next) !== before.identity ||
      (!reconnect && n['contextId'] !== before.context)
    )
      return false;
    const c = importPeerCurrentValue(n['importedRecipient']);
    const old = before.revision,
      revision = next.revisions;
    if (
      registration(c) !== before.registration ||
      revision.actorVisibilityRevision !== old.actorVisibilityRevision ||
      revision.projectionRevision < old.projectionRevision ||
      revision.stateRevision < old.stateRevision ||
      ((revision.projectionRevision === old.projectionRevision ||
        revision.stateRevision === old.stateRevision) &&
        (!reconnect ||
          before.value !== fingerprint(c) ||
          next.formId !== before.form ||
          !same(old, revision)))
    )
      return false;
    const current = c.offerOrNull;
    if (current && current.offerId === before.offerId && immutableOffer(c) !== before.offer)
      return false;
    if (
      before.receipt &&
      (!current?.receiptOrNull || fingerprint(current.receiptOrNull) !== before.receipt)
    )
      return false;
    const admission = c.admissionOrNull;
    if (before.lobby) {
      const lobby = lobbyBasis(c);
      if (
        !lobby ||
        lobby.events < before.lobby.events ||
        lobby.campaign < before.lobby.campaign ||
        lobby.revision < before.lobby.revision
      )
        return false;
      if (lobby.snapshot === before.lobby.snapshot) {
        if (
          lobby.included !== before.lobby.included ||
          (lobby.revision === before.lobby.revision && lobby.ready !== before.lobby.ready)
        )
          return false;
      } else if (lobby.events === before.lobby.events && lobby.campaign === before.lobby.campaign)
        return false;
    }
    if (
      before.campaignRevision !== null &&
      (!admission || admission.campaignRevision < before.campaignRevision)
    )
      return false;
    return (
      (!before.proposal ||
        (!!admission &&
          fingerprint([admission.proposalOrNull, admission.gmDecision]) === before.proposal)) &&
      (!before.decision ||
        (!!admission?.playerDecisionOrNull &&
          fingerprint(admission.playerDecisionOrNull) === before.decision))
    );
  };
}
export function importedReconnect(
  previous: Snapshot,
  readPending?: () => {
    request: OwnerBrowserCommand | ImportBrowserCommand;
    witness: OwnerCommandWitness;
    receipt: OwnerReceiptWitness | null;
  } | null,
) {
  const request = readPending?.()?.request;
  const decline =
    request?.workflowCommandId === CLAIM_IMPORT && request.payload['decision'] === 'DECLINE'
      ? fingerprint(request)
      : null;
  // Replay or refusal arrives before the capabilities/snapshot pair. Re-read the live
  // command so a refusal cannot leave a suspended exit permission behind.
  const matches = continuity(previous, (next) => {
    const pending = readPending?.();
    return (
      decline !== null &&
      !!pending &&
      fingerprint(pending.request) === decline &&
      pending.receipt !== null &&
      pending.witness.matchesDestination(next, pending.receipt, true)
    );
  });
  return (next: Snapshot) => matches(next, true);
}
export function importRefresh(previous: Snapshot, next: Snapshot, id: string) {
  return (
    !!previous.projection['importedRecipient'] &&
    !!next.projection['importedRecipient'] &&
    id === 'import-view:' + fingerprint(next.projection['importedRecipient']) &&
    continuity(previous)(next)
  );
}
export function importNavigation(previous: Snapshot, next: Snapshot) {
  return (
    continuity(previous)(next) &&
    same(previous.projection['importedRecipient'], next.projection['importedRecipient'])
  );
}

export function importedCommandWitness(
  source: Snapshot,
  request: ImportBrowserCommand,
): OwnerCommandWitness {
  const p = source.projection;
  const contextId = r.uuid(p['contextId'], 'contextId');
  const scope = p['networkScopeId'],
    device = p['deviceId'],
    seat = p['controllerSeat'],
    campaign = p['campaignId'];
  const session = p['sessionId'];
  const target = identity(source);
  const continues = p['importedRecipient'] ? continuity(source) : null;
  const lobby =
    request.workflowCommandId === READY_IMPORT
      ? lobbyBasis(importPeerCurrentValue(p['importedRecipient']))
      : null;
  let acknowledged: string | null = null;
  return {
    contextId,
    executableWorkflowCommandIds: source.executableWorkflowCommandIds,
    checkReceipt(receipt) {
      const o = r.exact(receipt.result, 'networkScopeId acknowledgement', 'import');
      const ack = importAcknowledgementValue(o['acknowledgement']);
      const result = ack.kind === 'REGISTER' ? ack.registration : ack.receipt;
      if (
        o['networkScopeId'] !== scope ||
        receipt.commandId !== request.commandId ||
        result.commandId !== request.commandId ||
        (ack.kind !== 'READY' &&
          (ack.kind === 'REGISTER' ? ack.registration : ack.receipt).requestSha256 !==
            fingerprint(request)) ||
        receipt.revisions.stateRevision < request.expectedRevisions.stateRevision + 2 ||
        receipt.revisions.projectionRevision < request.expectedRevisions.projectionRevision + 2 ||
        receipt.revisions.actorVisibilityRevision !==
          request.expectedRevisions.actorVisibilityRevision
      )
        fail();
      const payload = request.payload;
      if (ack.kind === 'REGISTER') {
        const { address } = ack.registration;
        if (
          request.workflowCommandId !== REGISTER_IMPORT ||
          receipt.receiptId !== ack.registration.receiptId ||
          address.label !== payload['label'] ||
          address.campaignId !== campaign ||
          address.controllerSeat !== seat ||
          address.controllingDeviceId !== device ||
          address.technicalSessionId !== session
        )
          fail();
      } else if (ack.kind === 'READY') {
        const remote = ack.receipt;
        if (
          !lobby ||
          request.workflowCommandId !== READY_IMPORT ||
          receipt.receiptId !== remote.receiptId ||
          remote.ownerDeviceId !== device ||
          remote.campaignId !== campaign ||
          remote.ready !== payload['ready'] ||
          remote.ready === lobby.ready ||
          remote.lobbySnapshotRevision !== lobby.snapshot ||
          remote.lobbySnapshotRevision !== payload['expectedLobbySnapshotRevision'] ||
          remote.readinessRevision <= lobby.revision ||
          fingerprint(remote.includedCampaignCharacterIds) !== lobby.included
        )
          fail();
      } else if (ack.kind === 'CLAIM') {
        const a = ack.receipt;
        if (
          request.workflowCommandId !== CLAIM_IMPORT ||
          receipt.receiptId !== a.ownerClaimReceiptId ||
          a.candidateId !== payload['candidateId'] ||
          a.offerId !== payload['offerId'] ||
          a.offerRevision !== payload['offerRevision'] ||
          a.decision !== payload['decision']
        )
          fail();
      } else {
        const a = ack.receipt;
        if (
          request.workflowCommandId !== DECIDE_IMPORT ||
          receipt.receiptId !== a.receiptId ||
          a.campaignId !== campaign ||
          a.decision !== payload['decision'] ||
          a.ownerClaimReceiptId !== payload['ownerClaimReceiptId'] ||
          a.admissionBatchId !== payload['admissionBatchId'] ||
          a.proposalChecksum !== payload['proposalChecksum'] ||
          a.proposalRevision !== payload['proposalRevision'] ||
          a.expectedCampaignRevision !== payload['expectedCampaignRevision']
        )
          fail();
      }
      acknowledged = fingerprint(result);
      return {
        fingerprint: fingerprint(receipt),
        revisions: receipt.revisions,
        copy: null,
        readinessRevision: ack.kind === 'READY' ? ack.receipt.readinessRevision : null,
      };
    },
    matchesDestination(next, receipt, reconnecting, currentContextId = contextId) {
      if (!receipt || !acknowledged) return false;
      if (request.workflowCommandId === CLAIM_IMPORT && request.payload['decision'] === 'DECLINE')
        return (
          next.formId === 'APP-002' &&
          next.layers.length === 0 &&
          next.projection['deviceId'] === device
        );
      if (
        !next.projection['importedRecipient'] ||
        identity(next) !== target ||
        (!reconnecting && next.projection['contextId'] !== currentContextId) ||
        (continues && !continues(next, reconnecting)) ||
        next.revisions.stateRevision < receipt.revisions.stateRevision ||
        next.revisions.projectionRevision < receipt.revisions.projectionRevision
      )
        return false;
      const view = importPeerCurrentValue(next.projection['importedRecipient']);
      if (request.workflowCommandId === READY_IMPORT) {
        const latest = lobbyBasis(view);
        if (
          !latest ||
          !lobby ||
          receipt.readinessRevision === null ||
          (next.formId !== 'NET-006' && !(reconnecting && next.formId === 'NET-027'))
        )
          return false;
        return matchesImportedReady(
          lobby,
          latest,
          receipt.readinessRevision,
          request.payload['ready'] === true,
        );
      }
      const result =
        request.workflowCommandId === REGISTER_IMPORT
          ? view.registration
          : request.workflowCommandId === CLAIM_IMPORT
            ? view.offerOrNull?.receiptOrNull
            : view.admissionOrNull?.playerDecisionOrNull;
      return !!result && fingerprint(result) === acknowledged;
    },
  };
}
