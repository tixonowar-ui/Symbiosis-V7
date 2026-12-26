import { prepareCampaignBoundary } from '../persistence/campaign-checkpoint-ledger.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import type Database from 'better-sqlite3';
import type { ActionKey } from '@generated/types/atlas.js';
import { loadDeviceId } from '../persistence/index.js';
import type { CampaignPrivateOwnerValidator } from '../persistence/campaign-creation.js';
import {
  readCampaignLobbyCommand,
  commitCampaignLobbyCommand,
} from '../persistence/campaign-lobby.js';
import {
  admissionDecisionStorage,
  type AdmissionPublicationRules,
} from '../persistence/campaign-admission-decision.js';
import {
  prepareImportedAdmission,
  processImportedAdmission,
  readLocalImportAdmissions,
  readLocalImportDecisionReceipt,
} from '../persistence/campaign-admission-import.js';
import {
  readLocalImportOfferReceipt,
  readLocalImportRecipient,
  decideLocalImportOwner,
} from '../persistence/gm-character-import.js';
import {
  beginHostImportHandoff,
  returnHostImportHandoff,
  readHostImportIssuer,
  promoteHostLocalSeat,
  hasHostImportAdmissionSeat,
  type HostSeatOrigin,
  type HostLocalSeatTarget,
  type HostLocalSeatHandoff,
} from '../persistence/host-local-seat.js';
import {
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  READY_IMPORT,
  localImportDeliveryValue,
  localImportCommandValue,
  localImportBrowserCommand,
  type LocalImportAddress,
  type LocalImportCommand,
  type LocalImportReceipt,
} from '../shared/import-recipient.js';
import { reconnectFingerprint } from '../shared/reconnect-fingerprint.js';
import { HOST_SEAT_ACK } from '../shared/host-seat.js';
import type {
  JsonObject,
  WorkflowCommandRequestMessage,
  WorkflowCommandId,
} from '../shared/wire-protocol.js';
import type { ProjectionSnapshotV2Message } from '../shared/wire-v2-protocol.js';
import type { CampaignConnection } from './campaign-creation.js';
import { validateMasterSecretVerifier } from './campaign-secret.js';
import {
  hostSeatVector,
  hostSeatRecipient,
  hostSeatLayer,
} from './host-local-seat-presentation.js';

export interface HostImportDependencies {
  rules(): AdmissionPublicationRules;
  offer(
    c: CampaignConnection,
    command: WorkflowCommandRequestMessage,
    handoffId: string,
  ): {
    receiptId: string;
    address: LocalImportAddress;
    candidateId: string;
    offerId: string;
    offerRevision: number;
    handoffIdOrNull: string;
  };
}
type Seat = HostLocalSeatHandoff;
type Snapshot = ProjectionSnapshotV2Message;
type Owner = Extract<HostLocalSeatTarget, { kind: 'CANDIDATE' | 'PLAYER' }>;
type Pending = { commandId: string; requestSha256: string };
type PlayerTarget = Extract<Owner, { kind: 'PLAYER' }>;
type Verify = () => void;
const validate: CampaignPrivateOwnerValidator = (o) => {
  validateMasterSecretVerifier(o.verifier);
};
function denied(): never {
  throw new Error('Invalid local import handoff or delivery');
}
export function importedSeat(t: HostLocalSeatTarget | null) {
  return t?.kind === 'PLAYER' || t?.kind === 'CANDIDATE' ? t.imported : undefined;
}

function receipt(p: Pending, receiptId: string, revision: number): LocalImportReceipt {
  return {
    commandId: p.commandId,
    receiptId,
    revisions: hostSeatVector(revision),
    result: { requestSha256: p.requestSha256 },
  };
}

function actionOf(m: LocalImportCommand): ActionKey {
  switch (m.workflowCommandId) {
    case CLAIM_IMPORT:
      return m.payload.decision === 'CLAIM' ? 'NET-028::CTA::001' : 'NET-028::CTA::002';
    case DECIDE_IMPORT:
      return m.payload.decision === 'ACCEPT' ? 'NET-027::CTA::003' : 'NET-027::CTA::004';
    case READY_IMPORT:
      return m.payload.ready ? 'NET-006::CTA::003' : 'NET-006::CTA::004';
  }
}

export function importCapabilities(view: Snapshot): readonly WorkflowCommandId[] {
  const { availableActionKeys: keys, roleFilteredPayload: p } = view.presentation.base;
  const { admissionOrNull: a } = localImportDeliveryValue(p['localImport']);
  const result: WorkflowCommandId[] = [HOST_SEAT_ACK];
  if (keys.includes('NET-028::CTA::001')) result.push(CLAIM_IMPORT);
  if (keys.includes('NET-027::CTA::004')) result.push(DECIDE_IMPORT);
  if (
    a?.formId === 'NET-006' &&
    a.lobbyOrNull?.includedCampaignCharacterIds.length &&
    !a.lobbyOrNull.campaignStarted
  )
    result.push(READY_IMPORT);
  return result;
}

export function createLocalImportHandoff(db: Database.Database, d: HostImportDependencies) {
  const owner = () => loadDeviceId(db);
  const scope = (origin: HostSeatOrigin) => ({
    ownerDeviceId: owner(),
    gmLocalContextId: origin.gmContextId,
    campaignId: origin.campaignId,
  });
  function available(origin: HostSeatOrigin) {
    return readLocalImportAdmissions(db, scope(origin), validate, d.rules()).filter(
      ({ current, receipt }) =>
        (current?.formId === 'NET-027' || current?.result === 'GM_REJECTED') &&
        !hasHostImportAdmissionSeat(db, owner(), receipt.ownerClaimReceiptId),
    );
  }
  function applicants(origin: HostSeatOrigin) {
    return available(origin).map(({ address, receipt }) => ({
      targetLocalOwnerId: address.claimingPlayerId,
      targetProfileLabel: address.label,
      candidateId: receipt.candidateId,
      ownerClaimReceiptId: receipt.ownerClaimReceiptId,
    }));
  }
  const mutation = (s: Seat, commandId: string) => ({
    commandId,
    expectedRevision: s.revision,
    activeProof: s.activeProof ?? denied(),
  });
  function offer(c: CampaignConnection, s: Seat, m: WorkflowCommandRequestMessage, guard: Verify) {
    if (s.active?.kind !== 'GM') return denied();
    const campaignId = s.active.origin.campaignId;
    return db
      .transaction(() => {
        guard();
        const saveVersion = prepareCampaignBoundary(db, campaignId);
        const { receiptId, ...link } = d.offer(c, m, randomUUID());
        beginHostImportHandoff(
          db,
          owner(),
          {
            ...mutation(s, 'host-import:' + m.commandId),
            imported: {
              ...link,
              deliveryId: randomUUID(),
              destinationFormId: 'NET-028',
              ownerClaimReceiptIdOrNull: null,
            },
          },
          guard,
        );
        saveVersion?.();
        return receipt(
          { commandId: m.commandId, requestSha256: reconnectFingerprint(m) },
          receiptId,
          s.revision,
        );
      })
      .immediate();
  }
  function deliver(s: Seat, id: string, claim: string, guard: Verify) {
    if (s.active?.kind !== 'GM') return denied();
    const { address, offer, current } =
      available(s.active.origin).find((row) => row.receipt.ownerClaimReceiptId === claim) ??
      denied();
    if (!current || current.formId === 'NET-006') return denied();
    beginHostImportHandoff(
      db,
      owner(),
      {
        ...mutation(s, 'host-import-deliver:' + id),
        imported: {
          address,
          candidateId: offer.candidateId,
          offerId: offer.offerId,
          offerRevision: offer.offerRevision,
          handoffIdOrNull: offer.handoffIdOrNull,
          deliveryId: randomUUID(),
          destinationFormId: current.formId,
          ownerClaimReceiptIdOrNull: claim,
        },
      },
      guard,
    );
  }
  function read(t: Owner, handoffId: string, handoffReceiptId: string) {
    const imported = t.imported ?? denied();
    const { address, deliveryId, ownerClaimReceiptIdOrNull: claimId } = imported;
    if (
      t.origin.campaignId !== address.campaignId ||
      t.profile.targetLocalOwnerId !== address.claimingPlayerId ||
      address.controllingDeviceId !== owner()
    )
      return denied();
    const offer = readLocalImportRecipient(db, address, imported.handoffIdOrNull) ?? denied();
    if (
      offer.offerId !== imported.offerId ||
      offer.offerRevision !== imported.offerRevision ||
      offer.candidateId !== imported.candidateId ||
      (offer.receiptOrNull?.ownerClaimReceiptId ?? null) !== claimId
    )
      return denied();
    const admissionOrNull =
      claimId === null
        ? null
        : (processImportedAdmission(
            db,
            scope(t.origin),
            validate,
            d.rules(),
            address,
            offer.receiptOrNull ?? denied(),
            null,
            denied,
            handoffId,
          ).current ?? denied());
    if ((t.kind === 'PLAYER') !== (admissionOrNull?.formId === 'NET-006')) return denied();
    return localImportDeliveryValue({
      address,
      offer,
      admissionOrNull,
      handoffId,
      deliveryId,
      handoffReceiptId,
    });
  }
  function checkTarget(target: Owner, handoffId: string) {
    // A provisional handoff has no ACK receipt yet. Only re-read its address and publication.
    const imported = target.imported ?? denied();
    const live =
      readLocalImportRecipient(db, imported.address, imported.handoffIdOrNull) ?? denied();
    if (
      live.candidateId !== imported.candidateId ||
      live.offerId !== imported.offerId ||
      live.offerRevision !== imported.offerRevision
    )
      return denied();
    if (target.kind === 'PLAYER') {
      if (!live.receiptOrNull || target.localControllerSeatId !== imported.address.controllerSeat)
        denied();
      return;
    }
    if (!live.receiptOrNull) {
      if (imported.destinationFormId !== 'NET-028' || imported.ownerClaimReceiptIdOrNull !== null)
        denied();
      return;
    }
    const current = processImportedAdmission(
      db,
      scope(target.origin),
      validate,
      d.rules(),
      imported.address,
      live.receiptOrNull,
      null,
      denied,
      handoffId,
    ).current;
    if (
      !current ||
      current.formId !== imported.destinationFormId ||
      live.receiptOrNull.ownerClaimReceiptId !== imported.ownerClaimReceiptIdOrNull
    )
      denied();
  }
  function active(s: Seat) {
    const t = s.active;
    if (!t || (t.kind !== 'PLAYER' && t.kind !== 'CANDIDATE') || !t.imported) return denied();
    const delivery = read(
      t,
      s.activeHandoffIdOrNull ?? denied(),
      s.activeReceiptIdOrNull ?? denied(),
    );
    return { t, delivery };
  }
  function projection(
    s: Seat,
    id: string,
    reason: Snapshot['presentation']['assignment']['reason'],
    diff = false,
  ): Snapshot {
    const { t, delivery } = active(s);
    const { offer, admissionOrNull: a, address, handoffReceiptId } = delivery;
    const contextId =
      t.kind === 'PLAYER' ? t.profile.targetLocalOwnerId : (s.candidateContextIdOrNull ?? denied());
    const scene = a?.lobbyOrNull?.peaceOrNull;
    if (
      t.kind === 'PLAYER' &&
      ((scene?.sceneId ?? null) !== t.sceneIdOrNull ||
        (t.destinationFormId === 'PLY-001') !== Boolean(scene))
    )
      return denied();
    const current = scene ? 'PLY-001' : (a?.formId ?? 'NET-028');
    if (diff && (!a?.proposalOrNull || current === 'NET-027' || scene)) return denied();
    const formId = diff ? 'NET-027' : current;
    const keys: ActionKey[] = [];
    if (diff) keys.push(current === 'NET-006' ? 'NET-027::CTA::001' : 'NET-027::CTA::002');
    else if (scene) keys.push('PLY-001::CTA::015');
    else if (!a) keys.push('NET-028::CTA::001', 'NET-028::CTA::002');
    else if (a.formId === 'NET-027') {
      if (a.canAccept) keys.push('NET-027::CTA::003');
      keys.push('NET-027::CTA::004');
    } else if (a.formId === 'NET-007') {
      if (a.proposalOrNull) keys.push('NET-007::CTA::001');
      keys.push('NET-007::CTA::004');
    } else {
      const lobby = a.lobbyOrNull ?? denied();
      keys.push('NET-006::CTA::001');
      if (!lobby.campaignStarted && lobby.includedCampaignCharacterIds.length)
        keys.push(lobby.ready ? 'NET-006::CTA::004' : 'NET-006::CTA::003');
      keys.push('NET-006::CTA::005');
    }
    const values = [address.campaignId];
    if (formId === 'NET-028') values.push(offer.candidateId);
    if (formId === 'PLY-001') values.push(a?.campaignCharacterId ?? denied());
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'player',
      // The signed proposal and lobby digest travel in the request itself.
      revisions: hostSeatVector(s.revision),
      presentation: {
        assignment: { correlationId: id, reason },
        base: {
          formId,
          formType: 'screen',
          availableActionKeys: keys,
          routeTemplate:
            formId === 'PLY-001'
              ? '/campaigns/:campaignId/player/:campaignCharacterId'
              : formId === 'NET-028'
                ? '/campaigns/:campaignId/imported-candidate/:candidateId/owner-link'
                : '/player/campaigns/:campaignId/network/' + formId.toLowerCase(),
          routeBindings: values.map((value, parameterIndex) => ({
            value,
            parameterIndex,
            source: 'inherited',
          })),
          roleFilteredPayload: {
            contextId,
            campaignId: address.campaignId,
            deviceId: owner(),
            controllerSeat: address.controllerSeat,
            localImport: delivery as unknown as JsonObject,
          },
        },
        layers: [
          hostSeatLayer(
            'PLY-029',
            {
              hostSeatView: 'ACTIVE',
              revision: s.revision,
              target: hostSeatRecipient(t),
              receiptId: handoffReceiptId,
              importHandoffId: delivery.handoffId,
              contextId,
              networkScopeIdOrNull: null,
            },
            [],
          ),
        ],
      },
    };
  }

  function finishRefusal(s: Seat, id: string, guard: Verify) {
    const {
      delivery: { offer, admissionOrNull: a },
    } = active(s);
    if (a?.formId !== 'NET-007') return denied();
    returnHostImportHandoff(
      db,
      owner(),
      {
        ...mutation(s, 'host-import-refusal:' + id),
        receipt: offer.receiptOrNull ?? denied(),
        admissionReceiptId: a.decisionReceiptId,
      },
      guard,
    );
  }
  function recovered(s: Seat, proof: string, p: Pending): LocalImportReceipt | null {
    const { commandId, requestSha256 } = p;
    const previous = readHostImportIssuer(db, owner(), proof, commandId);
    if (previous?.role === 'GM') {
      const saved =
        readLocalImportOfferReceipt(db, previous.origin.campaignId, commandId, requestSha256) ??
        denied();
      const f = previous.imported;
      if (
        saved.offerId !== f.offerId ||
        saved.candidateId !== f.candidateId ||
        saved.handoffId !== f.handoffIdOrNull ||
        !same(saved.address, f.address)
      )
        return denied();
      return receipt(p, saved.receiptId, previous.revision);
    }
    const current = s.activeProof === proof ? s.active : null;
    const f = previous?.imported ?? importedSeat(current);
    if (!f) return null;
    const origin = previous?.origin ?? current?.origin ?? denied();
    const saved = readLocalImportDecisionReceipt(db, origin.campaignId, commandId, requestSha256);
    if (saved) {
      if (
        saved.candidateId !== f.candidateId ||
        !same(saved.address, f.address) ||
        (saved.workflowCommandId === CLAIM_IMPORT
          ? previous?.role !== 'CANDIDATE' || saved.handoffId !== f.handoffIdOrNull
          : saved.ownerClaimReceiptId !== f.ownerClaimReceiptIdOrNull ||
            saved.handoffId !== (previous?.handoffId ?? s.activeHandoffIdOrNull))
      )
        return denied();
      return receipt(p, saved.receiptId, previous?.revision ?? s.revision);
    }
    if (previous || current?.kind !== 'PLAYER' || !current.imported) return null;
    const old = readCampaignLobbyCommand(db, scope(origin), commandId, validate, d.rules());
    if (!old) return null;
    const { authority, request } = old.event;
    if (
      request.workflowCommandId !== READY_IMPORT ||
      authority.kind !== 'PLAYER' ||
      authority.binding.deviceId !== owner() ||
      authority.binding.localControllerSeatId !== f.address.controllerSeat ||
      current.localControllerSeatId !== f.address.controllerSeat
    )
      return denied();
    const { workflowCommandId, ...intent } = request;
    const { commandId: original, ...fields } = intent;
    const originalRequest: LocalImportCommand = {
      protocolVersion: 1,
      messageType: 'command.request',
      commandKind: 'workflow-command',
      workflowCommandId,
      role: 'player',
      commandId: original,
      expectedRevisions: hostSeatVector(s.revision),
      payload: {
        ...fields,
        deliveryId: f.deliveryId,
        handoffId: s.activeHandoffIdOrNull ?? denied(),
        handoffReceiptId: s.activeReceiptIdOrNull ?? denied(),
      },
    };
    if (reconnectFingerprint(originalRequest) !== requestSha256) return denied();
    return receipt(p, old.event.receipt.receiptId, s.revision);
  }
  function apply(
    s: Seat,
    request: unknown,
    guard: Verify,
    permitted: (action: ActionKey, revision: number) => void,
  ) {
    const m = localImportCommandValue(request);
    const action = actionOf(m);
    permitted(action, m.expectedRevisions.projectionRevision);
    const view = projection(s, m.commandId, 'COMMAND_DESTINATION');
    const base = view.presentation.base;
    if (
      !base.availableActionKeys.includes(action) ||
      !same(
        m,
        localImportBrowserCommand(action, m.commandId, view.revisions, base.roleFilteredPayload),
      )
    )
      return denied();
    const delivery = localImportDeliveryValue(base.roleFilteredPayload['localImport']);
    const { address, offer, handoffId, admissionOrNull: a } = delivery;
    const { commandId } = m,
      requestSha256 = reconnectFingerprint(m),
      p = { commandId, requestSha256 };
    const change = mutation(s, 'host-import:' + commandId);
    const t = s.active;
    if (!t || (t.kind !== 'CANDIDATE' && t.kind !== 'PLAYER') || !t.imported) return denied();
    const own = scope(t.origin),
      rules = d.rules();
    guard();
    switch (m.workflowCommandId) {
      case CLAIM_IMPORT: {
        if (t.kind !== 'CANDIDATE' || !s.importDelivered || a !== null) return denied();
        const { candidateId, offerId, offerRevision, authorityRevision, signature, decision } =
          m.payload;
        const saved = decideLocalImportOwner(
          db,
          address,
          offer.handoffIdOrNull,
          {
            commandId,
            requestSha256,
            candidateId,
            offerId,
            offerRevision,
            authorityRevision,
            signature,
            decision,
          },
          (value) => prepareImportedAdmission(db, own, value, validate, rules, randomUUID),
          (value) => {
            returnHostImportHandoff(db, owner(), { ...change, receipt: value }, guard);
          },
        );
        return receipt(p, saved.ownerClaimReceiptId, s.revision);
      }
      case DECIDE_IMPORT: {
        if (t.kind !== 'CANDIDATE' || a?.formId !== 'NET-027') return denied();
        const {
          campaignId,
          ownerClaimReceiptId,
          admissionBatchId,
          proposalRevision,
          proposalChecksum,
          expectedCampaignRevision,
          decision,
        } = m.payload;
        const imported = t.imported;
        const { receiptOrNull: saved } = processImportedAdmission(
          db,
          own,
          validate,
          rules,
          address,
          offer.receiptOrNull ?? denied(),
          {
            decision: {
              commandId,
              campaignId,
              ownerClaimReceiptId,
              admissionBatchId,
              proposalRevision,
              proposalChecksum,
              expectedCampaignRevision,
              decision,
            },
            requestSha256,
            recovery: false,
          },
          () => {
            guard();
            const { controllers } = admissionDecisionStorage.readHistory(db, own, validate, rules);
            for (const bound of controllers.values()) {
              if (
                bound.deviceId === owner() &&
                (bound.inputLaneId === address.controllerSeat ||
                  bound.localControllerSeatId === address.controllerSeat)
              )
                denied();
            }
          },
          handoffId,
          (value) => {
            guard();
            if (value.decision === 'ACCEPT') {
              const binding = value.copies[0].controllerBindingOrNull ?? denied();
              if (
                binding.localControllerSeatId !== address.controllerSeat ||
                binding.deviceId !== address.controllingDeviceId ||
                binding.inputLaneId !== address.controllerSeat
              )
                denied();
              const target: PlayerTarget = {
                kind: 'PLAYER',
                profile: t.profile,
                origin: t.origin,
                networkScopeId: imported.deliveryId,
                localControllerSeatId: binding.localControllerSeatId,
                admissionReceiptId: value.receiptId,
                destinationFormId: 'NET-006',
                sceneIdOrNull: null,
                imported,
              };
              promoteHostLocalSeat(db, owner(), { ...change, target }, guard);
            }
          },
        );
        return receipt(p, saved?.receiptId ?? denied(), s.revision);
      }
      case READY_IMPORT: {
        if (t.kind !== 'PLAYER' || !a?.lobbyOrNull) return denied();
        const lobby = a.lobbyOrNull;
        const { controller, campaignCharacterId, admissionBatchId } = lobby.selectedCopy;
        const claim = offer.receiptOrNull ?? denied();
        if (
          lobby.campaignStarted ||
          controller.deviceId !== owner() ||
          lobby.ownerDeviceId !== owner() ||
          controller.localControllerSeatId !== address.controllerSeat ||
          controller.inputLaneId !== address.controllerSeat ||
          campaignCharacterId !== claim.campaignCharacterId ||
          admissionBatchId !== claim.admissionBatchId
        )
          return denied();
        const { campaignId, expectedLobbySnapshotRevision, ready } = m.payload;
        if (readCampaignLobbyCommand(db, own, commandId, validate, rules)) return denied();
        const saved = commitCampaignLobbyCommand(
          db,
          own,
          { kind: 'PLAYER', binding: controller },
          {
            commandId,
            workflowCommandId: READY_IMPORT,
            campaignId,
            expectedLobbySnapshotRevision,
            ready,
          },
          {
            receiptId: randomUUID(),
            committedAt: new Date().toISOString(),
            sceneIdOrNull: null,
            checkpointIdOrNull: null,
          },
          validate,
          rules,
          guard,
        );
        return receipt(p, saved.receipt.receiptId, s.revision);
      }
    }
  }
  return { apply, offer, deliver, projection, finishRefusal, applicants, checkTarget, recovered };
}
