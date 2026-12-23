import type { ActionKey } from '@generated/types/atlas.js';
import {
  admissionCodecReaders as r,
  admissionJsonEqual as same,
} from '@shared/campaign-admission-codec.js';
import { HOST_SEAT_ACK, type HostSeatView } from '@shared/host-seat.js';
import {
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  READY_IMPORT,
  invalidRecipient as fail,
  localImportAddressValue,
  localImportDeliveryValue,
  localImportReceiptValue,
  recipientHash,
  verifyImportedProposalDigest,
  type LocalImportDelivery,
} from '@shared/import-recipient.js';
import { reconnectFingerprint as fingerprint } from '@shared/reconnect-fingerprint.js';
import type { ProjectionSnapshotV2Message } from '@shared/wire-v2-protocol.js';
import type { WorkflowCommandRequestMessage, WorkflowCommandId } from '@shared/wire-protocol.js';
import type { ConfirmedProjectionSnapshot as Snapshot } from '../../ws-client.js';
import type { ActiveHostSeat } from '../ply/host-seat-client.js';
import { lobbyBasis, matchesImportedReady } from './import-recipient-client.js';

function importControls(form: string, value: LocalImportDelivery) {
  const a = value.admissionOrNull;
  const actions: ActionKey[] = [];
  const caps: WorkflowCommandId[] = [HOST_SEAT_ACK];
  const lobby = a?.lobbyOrNull;
  if (lobby?.peaceOrNull) {
    if (form !== 'PLY-001' || a?.formId !== 'NET-006' || !lobby.campaignStarted) fail();
    actions.push('PLY-001::CTA::015');
  } else if (!a) {
    if (form !== 'NET-028' || value.offer.receiptOrNull) fail();
    caps.push(CLAIM_IMPORT);
    actions.push('NET-028::CTA::001', 'NET-028::CTA::002');
  } else if (form === 'NET-027') {
    if (!a.proposalOrNull) fail();
    if (a.formId === 'NET-006') {
      actions.push('NET-027::CTA::001');
      if (!lobby) fail();
      if (!lobby.campaignStarted && lobby.includedCampaignCharacterIds.length)
        caps.push(READY_IMPORT);
    } else if (a.formId === 'NET-007') actions.push('NET-027::CTA::002');
    else {
      caps.push(DECIDE_IMPORT);
      if (a.canAccept) actions.push('NET-027::CTA::003');
      actions.push('NET-027::CTA::004');
    }
  } else if (form === 'NET-007' && a.formId === form) {
    if (a.proposalOrNull) actions.push('NET-007::CTA::001');
    actions.push('NET-007::CTA::004');
  } else if (form === 'NET-006' && a.formId === form) {
    if (!lobby) fail();
    actions.push('NET-006::CTA::001');
    if (!lobby.campaignStarted && lobby.includedCampaignCharacterIds.length) {
      caps.push(READY_IMPORT);
      actions.push(lobby.ready ? 'NET-006::CTA::004' : 'NET-006::CTA::003');
    }
    actions.push('NET-006::CTA::005');
  } else fail();
  return { actions, caps };
}

/** The native owner is never a registered remote peer. Bind the entire projection
 * to the profile that actually acknowledged this delivery of PLY-030. */
export function decodeLocalImportPresentation(
  message: ProjectionSnapshotV2Message,
  capabilities: readonly WorkflowCommandId[],
  active: ActiveHostSeat | undefined,
) {
  const { base, layers } = message.presentation;
  const p = r.exact(
    base.roleFilteredPayload,
    'campaignId contextId controllerSeat deviceId localImport',
    'localImport',
  );
  const value = localImportDeliveryValue(p['localImport']);
  const { address, offer } = value;
  verifyImportedProposalDigest(value, fingerprint);
  if (!active) fail();
  const { target } = active;
  const { actions, caps } = importControls(base.formId, value);
  const secondId =
    base.formId === 'NET-028'
      ? offer.candidateId
      : base.formId === 'PLY-001'
        ? (value.admissionOrNull?.lobbyOrNull?.selectedCopy.campaignCharacterId ?? fail())
        : undefined;
  if (
    message.projectionRole !== 'player' ||
    message.revisions.stateRevision !== active.revision ||
    message.revisions.projectionRevision !== active.revision ||
    message.revisions.actorVisibilityRevision !== active.revision ||
    layers.length ||
    target.kind === 'GM' ||
    target.kind === 'SELECTOR' ||
    target.targetLocalOwnerId !== address.claimingPlayerId ||
    target.targetProfileLabel !== address.label ||
    (target.kind === 'PLAYER') !== (value.admissionOrNull?.formId === 'NET-006') ||
    (target.kind === 'PLAYER' &&
      (target.localControllerSeatId !== address.controllerSeat ||
        active.contextId !== target.targetLocalOwnerId)) ||
    active.receiptId !== value.handoffReceiptId ||
    active.importHandoffId !== value.handoffId ||
    active.contextId !== p['contextId'] ||
    active.networkScopeIdOrNull !== null ||
    active.selectedSourceUuids !== undefined ||
    active.terminalResultReadOnly !== undefined ||
    p['deviceId'] !== address.controllingDeviceId ||
    p['campaignId'] !== address.campaignId ||
    p['controllerSeat'] !== address.controllerSeat ||
    base.routeBindings.length !== (secondId === undefined ? 1 : 2) ||
    base.routeBindings[0]?.value !== address.campaignId ||
    base.routeBindings[1]?.value !== secondId ||
    base.routeBindings.some((b, i) => b.parameterIndex !== i || b.source !== 'inherited') ||
    capabilities.length !== caps.length ||
    caps.some((c) => !capabilities.includes(c)) ||
    !same(actions, base.availableActionKeys)
  )
    fail();
  return base.roleFilteredPayload;
}

function ownerState(value: LocalImportDelivery, decision: readonly unknown[] | null) {
  const {
    offer,
    admissionOrNull: admission,
    handoffId,
    deliveryId,
    handoffReceiptId,
    address,
  } = value;
  return fingerprint([
    address,
    handoffId,
    deliveryId,
    handoffReceiptId,
    offer,
    admission?.proposalOrNull ?? null,
    admission?.gmDecision ?? null,
    decision,
  ]);
}

export function localImportState(snapshot: Snapshot) {
  const value = localImportDeliveryValue(snapshot.projection['localImport']);
  const decided = value.admissionOrNull?.playerDecisionOrNull;
  return ownerState(value, decided ? [decided.commandId, decided.decision] : null);
}

function curtainState(phase: string, target: unknown) {
  return fingerprint([phase, target]);
}
function gmState(snapshot: Snapshot) {
  const p = snapshot.projection;
  return fingerprint([snapshot.formId, p['contextId'], p['campaignId'], p['importId']]);
}

/** Persist only opaque comparisons. A lost answer may have irrevocably withdrawn
 * this role, so neither the original request nor its projection can be replayed. */
export interface LocalImportWitness {
  readonly commandId: string;
  readonly requestSha256: string;
  readonly previous: string;
  readonly next: string;
  readonly receipt: string | null;
  readonly issuerRevision: number | null;
  readonly roster:
    | (Omit<NonNullable<ReturnType<typeof lobbyBasis>>, 'ready'> & {
        readonly target: string;
      })
    | null;
}
export function localImportWitnessValue(value: unknown): LocalImportWitness {
  const o = r.exact(
    value,
    'commandId requestSha256 previous next receipt issuerRevision roster',
    'pendingImport',
  );
  const row =
    o['roster'] === null
      ? null
      : r.exact(o['roster'], 'events snapshot revision campaign included target', 'roster');
  return {
    commandId: r.uuid(o['commandId'], 'commandId'),
    requestSha256: recipientHash(o['requestSha256']),
    previous: recipientHash(o['previous']),
    next: recipientHash(o['next']),
    receipt: o['receipt'] === null ? null : recipientHash(o['receipt']),
    issuerRevision:
      o['issuerRevision'] === null ? null : r.integer(o['issuerRevision'], 'issuerRevision', 0),
    roster: row && {
      events: r.integer(row['events'], 'events', 0),
      revision: r.integer(row['revision'], 'revision', 0),
      campaign: r.integer(row['campaign'], 'campaign', 0),
      snapshot: recipientHash(row['snapshot']),
      included: recipientHash(row['included']),
      target: recipientHash(row['target']),
    },
  };
}

export function localImportWitness(
  source: Snapshot,
  request: WorkflowCommandRequestMessage,
): LocalImportWitness {
  const base = {
    commandId: request.commandId,
    requestSha256: fingerprint(request),
    receipt: null,
    issuerRevision: source.hostSeat?.revision ?? null,
    roster: null,
  };
  if (request.workflowCommandId === 'UI-CMD-IMPORT-OWNER-OFFER') {
    const address = localImportAddressValue(request.payload['selection']);
    return {
      ...base,
      previous: gmState(source),
      next: curtainState('CLAIM', {
        kind: 'CANDIDATE',
        targetLocalOwnerId: address.claimingPlayerId,
        targetProfileLabel: address.label,
      }),
    };
  }
  const value = localImportDeliveryValue(source.projection['localImport']);
  if (request.workflowCommandId === CLAIM_IMPORT && source.hostSeat?.hostSeatView === 'ACTIVE')
    return {
      ...base,
      previous: curtainState('CLAIM', source.hostSeat.target),
      next: curtainState('GM_RETURN', { kind: 'GM' }),
    };
  const previous = localImportState(source);
  if (request.workflowCommandId === READY_IMPORT) {
    const { ready, ...before } = lobbyBasis(value) ?? fail();
    return {
      ...base,
      previous,
      next: previous,
      roster: { ...before, target: fingerprint([request.commandId, !ready]) },
    };
  }
  if (request.workflowCommandId !== DECIDE_IMPORT) fail();
  return {
    ...base,
    previous,
    next: ownerState(value, [request.commandId, request.payload['decision']]),
  };
}

export function confirmLocalImport(witness: LocalImportWitness, message: unknown) {
  const r = localImportReceiptValue(message);
  const receipt = fingerprint(r);
  if (
    r.commandId !== witness.commandId ||
    r.commandId === r.receiptId ||
    Object.values(r.revisions).some(
      (n) => n !== (witness.issuerRevision ?? r.revisions.projectionRevision),
    ) ||
    r.result.requestSha256 !== witness.requestSha256 ||
    (witness.receipt !== null && witness.receipt !== receipt)
  )
    fail();
  // The setup GM has no PLY-029. Its first verified receipt fixes the issuer's
  // seat revision even if the neutral reconnect pair is lost a second time.
  return { ...witness, receipt, issuerRevision: r.revisions.projectionRevision };
}

export function localImportDestination(
  witness: LocalImportWitness,
  next: Snapshot,
  view: HostSeatView | undefined,
): boolean {
  const expected = witness.receipt === null ? witness.previous : witness.next;
  if (
    view?.hostSeatView === 'WAITING' ||
    view?.hostSeatView === 'CURTAIN' ||
    view?.hostSeatView === 'DEFERRED'
  ) {
    const issuer = witness.issuerRevision;
    if (
      next.formId !== 'APP-003' ||
      next.projection['hostSeatView'] !== 'WAITING' ||
      next.projection['revision'] !== view.revision ||
      next.executableWorkflowCommandIds.some((id) => id !== HOST_SEAT_ACK) ||
      (witness.receipt !== null && issuer === null) ||
      (issuer !== null && view.revision <= issuer)
    )
      return false;
    if (view.hostSeatView === 'WAITING') return true;
    // The first curtain must be the precise addressed result. Another tab may
    // already have moved past it. Only a verified replay may retire the old
    // proof at a later public boundary. The new recipient still needs an ACK.
    if (issuer === null) return false;
    if (view.revision > issuer + 1) return witness.receipt !== null;
    return (
      view.hostSeatView === 'CURTAIN' &&
      !!view.importPhase &&
      expected === curtainState(view.importPhase, view.target)
    );
  }
  if (next.formId === 'CHR-045') return expected === gmState(next);
  if (view?.hostSeatView !== 'ACTIVE' || !next.projection['localImport']) return false;
  const value = localImportDeliveryValue(next.projection['localImport']);
  const decision = value.admissionOrNull?.playerDecisionOrNull;
  if (witness.receipt && witness.roster) {
    const latest = lobbyBasis(value);
    const requested = witness.roster.target === fingerprint([witness.commandId, true]);
    // The local receipt identifies the handoff journal revision. Ready advances
    // the separate lobby journal once, possibly followed by a newer roster.
    if (
      !latest ||
      witness.roster.target !== fingerprint([witness.commandId, requested]) ||
      !matchesImportedReady(
        { ...witness.roster, ready: !requested },
        latest,
        witness.roster.revision + 1,
        requested,
      )
    )
      return false;
  }
  if (decision && decision.commandId === witness.commandId) {
    const revision = witness.issuerRevision;
    if (
      revision === null ||
      decision.requestSha256 !== witness.requestSha256 ||
      fingerprint({
        commandId: decision.commandId,
        receiptId: decision.receiptId,
        revisions: {
          stateRevision: revision,
          actorVisibilityRevision: revision,
          projectionRevision: revision,
        },
        result: { requestSha256: decision.requestSha256 },
      }) !== witness.receipt
    )
      return false;
  }
  return expected === localImportState(next);
}
