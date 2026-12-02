import type { ActionKey } from '@generated/types/atlas.js';
import { campaignLobbyPlayerProjectionValue } from '../shared/campaign-lobby-presentation.js';
import {
  admissionExistingGroupIds,
  admissionOwnerPublicationValue,
  admissionPlayerDecisionReceiptValue,
} from '../shared/campaign-admission-proposal.js';
import {
  admittedDiffItemIds,
  hostAdmittedCopyProjectionValue,
} from '../shared/host-admitted-copy.js';
import type { HostSeatRecipient, HostSeatView } from '../shared/host-seat.js';
import type { HostLocalSeatTarget } from '../persistence/host-local-seat.js';
import type { JsonObject, RevisionVector } from '../shared/wire-protocol.js';
import type {
  PresentationAssignmentReason,
  PresentedBaseForm,
  PresentedLayerForm,
  ProjectionSnapshotV2Message,
} from '../shared/wire-v2-protocol.js';

export const hostSeatVector = (revision: number): RevisionVector => ({
  stateRevision: revision,
  projectionRevision: revision,
  actorVisibilityRevision: revision,
});
export function hostPlayerPayload(
  base: PresentedBaseForm,
  target: Extract<HostLocalSeatTarget, { kind: 'PLAYER' }>,
): JsonObject {
  const payload = base.roleFilteredPayload;
  const targetLocalOwnerId = target.profile.targetLocalOwnerId;
  if (base.formId === 'NET-006' && payload['projectionVariant'] === 'LOBBY_SNAPSHOT') {
    const device = campaignLobbyPlayerProjectionValue(payload);
    const admitted = new Set(device.ownCampaignCopies.map((copy) => copy.campaignCharacterId));
    // Named rows belong to the acknowledged applicant. Ready still covers the entire device.
    return campaignLobbyPlayerProjectionValue({
      ...device,
      targetLocalOwnerId,
      lobby: {
        ...device.lobby,
        ownCopies: device.lobby.ownCopies.filter((copy) => admitted.has(copy.campaignCharacterId)),
      },
    }) as unknown as JsonObject;
  }
  if (base.formId !== 'NET-006' && base.formId !== 'NET-027') return payload;

  // The same durable proposal serves the applicant before ACCEPT and any admitted tab
  // afterwards. Only its selected row belongs in the admitted tab's review or offline lobby.
  const publication = admissionOwnerPublicationValue(payload['publication']);
  const receipt = admissionPlayerDecisionReceiptValue(payload['receiptOrNull'], publication);
  const selectedCopy = receipt.copies.find(
    (copy) => copy.controllerBindingOrNull?.localControllerSeatId === target.localControllerSeatId,
  );
  const selectedDiff = publication.proposalOrNull?.fullCampaignCopyDiffs.find(
    (diff) => diff.campaignCharacterIdOrNull === selectedCopy?.campaignCharacterId,
  );
  if (
    receipt.decision !== 'ACCEPT' ||
    receipt.receiptId !== target.admissionReceiptId ||
    receipt.campaignId !== target.origin.campaignId ||
    !selectedCopy ||
    !selectedDiff
  )
    throw new Error('No accepted proposal row for the acknowledged local player seat');
  const items = admittedDiffItemIds(selectedDiff);
  const groups = admissionExistingGroupIds([selectedDiff]);
  const labels = payload['itemLabels'] as readonly { itemTypeId: string; name: string }[];
  return hostAdmittedCopyProjectionValue({
    projectionVariant: 'HOST_ADMITTED_COPY',
    targetLocalOwnerId,
    contextId: payload['contextId'],
    networkScopeId: target.networkScopeId,
    controllerSeat: target.localControllerSeatId,
    deviceId: receipt.requestOwnerDeviceId,
    campaignId: receipt.campaignId,
    requestIdOrNull: receipt.requestId,
    admissionBatchId: receipt.admissionBatchId,
    admissionReceiptId: receipt.receiptId,
    proposalRevision: receipt.proposalRevision,
    proposalChecksum: receipt.proposalChecksum,
    selectedDiff,
    selectedCopy,
    itemLabels: labels.filter((label) => items.has(label.itemTypeId)),
    groupLabels: publication.groupLabels.filter((label) => groups.includes(label.groupId)),
    campaignStatus: payload['campaignStatus'],
    technicalSessionAvailable: payload['technicalSessionAvailable'],
    pendingCommandIdOrNull: payload['pendingCommandIdOrNull'],
    stateRevision: payload['stateRevision'],
    projectionRevision: payload['projectionRevision'],
    actorVisibilityRevision: payload['actorVisibilityRevision'],
  }) as unknown as JsonObject;
}
export function hostSeatRecipient(t: HostLocalSeatTarget): HostSeatRecipient {
  if (t.kind === 'GM') return { kind: 'GM' };
  if (t.kind === 'SELECTOR') return { kind: 'SELECTOR', ...t.profile };
  if (t.kind === 'PLAYER')
    return { kind: 'PLAYER', ...t.profile, localControllerSeatId: t.localControllerSeatId };
  return { kind: 'CANDIDATE', ...t.profile };
}
export function hostSeatLayer(
  formId: 'PLY-027' | 'PLY-028' | 'PLY-029' | 'PLY-030',
  view: HostSeatView,
  availableActionKeys: readonly ActionKey[],
): PresentedLayerForm {
  return {
    formId,
    formType: 'component',
    routeTemplate: '@component/' + formId.toLowerCase(),
    routeBindings: [],
    roleFilteredPayload: view,
    availableActionKeys,
  };
}
export function hostSeatSnapshot(
  view: HostSeatView,
  correlationId: string,
  reason: PresentationAssignmentReason,
  actions: readonly ActionKey[] = [],
): ProjectionSnapshotV2Message {
  const overlay =
    view.hostSeatView === 'CURTAIN' || view.hostSeatView === 'DEFERRED'
      ? 'PLY-030'
      : view.hostSeatView === 'ROSTER'
        ? 'PLY-028'
        : view.hostSeatView === 'GM_ONLY' || view.hostSeatView === 'SWITCH'
          ? 'PLY-027'
          : null;
  const manage = view.hostSeatView === 'MANAGE';
  return {
    messageType: 'projection.snapshot',
    protocolVersion: 2,
    projectionRole:
      manage || (view.hostSeatView === 'SETUP' && !view.bindingExisting) ? 'gm' : 'player',
    revisions: hostSeatVector(view.revision),
    presentation: {
      assignment: { correlationId, reason },
      base: manage
        ? {
            formId: 'CMP-009',
            formType: 'screen',
            routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-009',
            routeBindings: [{ parameterIndex: 0, source: 'inherited', value: view.campaignId }],
            roleFilteredPayload: view,
            availableActionKeys: actions,
          }
        : view.hostSeatView === 'BIND_SELECTOR'
          ? {
              formId: 'APP-004',
              formType: 'screen',
              routeTemplate: '/player/characters',
              routeBindings: [],
              roleFilteredPayload: view,
              availableActionKeys: actions,
            }
          : {
              formId: 'APP-003',
              formType: 'screen',
              routeTemplate: '/local/app-003',
              routeBindings: [],
              roleFilteredPayload:
                overlay === null ? view : { hostSeatView: 'WAITING', revision: view.revision },
              availableActionKeys: overlay === null ? actions : [],
            },
      layers: overlay === null ? [] : [hostSeatLayer(overlay, view, actions)],
    },
  };
}
