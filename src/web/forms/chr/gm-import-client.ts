import { admissionJsonEqual } from '@shared/campaign-admission-codec.js';
import { campaignLifecycleGmAnchorMonotonic } from '@shared/campaign-lifecycle.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import {
  GM_IMPORT_NAV_TARGETS,
  gmImportProjectionValue,
  isGmImportForm,
} from '@shared/gm-import.js';
import type {
  CommandReceipt,
  RevisionVector,
  WorkflowCommandRequestMessage,
} from '@shared/wire-protocol.js';
import type { FormActionIntentV2Message } from '@shared/wire-v2-protocol.js';
import type { ConfirmedProjectionSnapshot } from '../../ws-client.js';

export const GM_IMPORT_COMMAND = 'UI-CMD-CHAR-IMPORT-COMMIT';
export type GmImportCommitRequest = WorkflowCommandRequestMessage<
  typeof GM_IMPORT_COMMAND,
  {
    contextId: string;
    campaignId: string;
    masterAuthorityRevision: number;
    importId: string;
    fileChecksum: string;
  }
>;
export interface GmImportFileInput {
  readonly name: string;
  readonly bytesBase64: string;
  readonly importId: string;
}

export function gmImportCommitRequest(
  source: ConfirmedProjectionSnapshot,
  commandId: string,
): GmImportCommitRequest {
  const p = gmImportProjectionValue(source.projection);
  if (
    p.formId !== 'CHR-045' ||
    !source.availableActionKeys.includes('CHR-045::CTA::004') ||
    p.committedReceiptOrNull !== null ||
    p.reportOrNull?.validationStatus !== 'COMPATIBLE' ||
    !p.reportOrNull.checksum
  )
    throw new Error('GM import decision unavailable');
  return {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    workflowCommandId: GM_IMPORT_COMMAND,
    role: 'gm',
    commandId,
    expectedRevisions: source.revisions,
    payload: {
      contextId: p.contextId,
      campaignId: p.campaignId,
      masterAuthorityRevision: p.masterAuthorityRevision,
      importId: p.importId,
      fileChecksum: p.reportOrNull.checksum,
    },
  };
}

function gmImportReceiptRevisions(request: GmImportCommitRequest): RevisionVector {
  return {
    ...request.expectedRevisions,
    stateRevision: request.expectedRevisions.stateRevision + 1,
    projectionRevision: request.expectedRevisions.projectionRevision + 1,
  };
}

export function gmImportReceiptMatches(
  receipt: CommandReceipt,
  request: GmImportCommitRequest,
  source: ConfirmedProjectionSnapshot,
  delivery: 'command.result' | 'command.replay' = 'command.result',
) {
  const p = gmImportProjectionValue({
    ...source.projection,
    selectedFileOrNull: null,
    committedReceiptOrNull: receipt.result,
  });
  const result = p.formId === 'CHR-045' ? p.committedReceiptOrNull : null;
  return (
    result !== null &&
    admissionJsonEqual(request, gmImportCommitRequest(source, request.commandId)) &&
    (delivery === 'command.replay' || result.commandId === request.commandId) &&
    receipt.commandId === result.commandId &&
    receipt.receiptId === result.receiptId &&
    admissionJsonEqual(receipt.revisions, gmImportReceiptRevisions(request))
  );
}

export function gmImportScopeMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return (
    source.projection['contextId'] === next.projection['contextId'] &&
    source.projection['campaignId'] === next.projection['campaignId'] &&
    (!isGmImportForm(source.formId) ||
      !isGmImportForm(next.formId) ||
      source.projection['masterAuthorityRevision'] ===
        next.projection['masterAuthorityRevision']) &&
    (!source.currentCampaignLifecycle ||
      (!!next.currentCampaignLifecycle &&
        campaignLifecycleGmAnchorMonotonic(
          next.currentCampaignLifecycle,
          source.currentCampaignLifecycle,
        )))
  );
}

export function gmImportReadAdvanced(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return (
    next.revisions.stateRevision === source.revisions.stateRevision &&
    next.revisions.actorVisibilityRevision === source.revisions.actorVisibilityRevision &&
    next.revisions.projectionRevision === source.revisions.projectionRevision + 1
  );
}

export function gmImportRefreshMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  if (
    !isGmImportForm(source.formId) ||
    next.formId !== source.formId ||
    !gmImportScopeMatches(source, next)
  )
    return false;
  if (source.formId === 'GM-002')
    return (
      next.projection['selectedCampaignCharacterIdOrNull'] ===
      source.projection['selectedCampaignCharacterIdOrNull']
    );
  return (
    next.projection['importId'] === source.projection['importId'] &&
    ['reportOrNull', 'selectedFileOrNull', 'committedReceiptOrNull'].every((key) =>
      admissionJsonEqual(source.projection[key], next.projection[key]),
    )
  );
}

function gmImportCommittedViewMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  floor: RevisionVector,
) {
  return (
    source.formId === 'CHR-045' &&
    next.formId === 'CHR-045' &&
    gmImportScopeMatches(source, next) &&
    next.projection['importId'] === source.projection['importId'] &&
    next.projection['selectedFileOrNull'] === null &&
    admissionJsonEqual(next.projection['reportOrNull'], source.projection['reportOrNull']) &&
    next.revisions.stateRevision >= floor.stateRevision &&
    next.revisions.projectionRevision >= floor.projectionRevision &&
    next.revisions.actorVisibilityRevision >= floor.actorVisibilityRevision
  );
}

export function gmImportDestinationMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  receipt: CommandReceipt,
) {
  return (
    gmImportCommittedViewMatches(source, next, receipt.revisions) &&
    admissionJsonEqual(next.projection['committedReceiptOrNull'], receipt.result)
  );
}

/** A committed view identifies a receipt to read. Its outer vector is current, while
 * the original receipt must still match the exact precommit vector supplied in the request. */
export function gmImportCommitObservation(
  source: ConfirmedProjectionSnapshot,
  request: GmImportCommitRequest,
  next: ConfirmedProjectionSnapshot,
) {
  if (
    !next.projection['committedReceiptOrNull'] ||
    !gmImportCommittedViewMatches(source, next, gmImportReceiptRevisions(request))
  )
    return null;
  const view = gmImportProjectionValue(next.projection);
  if (view.formId !== 'CHR-045' || !view.committedReceiptOrNull) return null;
  const receipt = view.committedReceiptOrNull;
  return {
    originalCommandId: receipt.commandId,
    matchesReceipt: (result: CommandReceipt['result']) => admissionJsonEqual(result, receipt),
    matchesSnapshot: gmImportResumeProof(next),
  };
}

export function gmImportNavigationMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  action: FormActionIntentV2Message,
) {
  const key = action.actionKey;
  if (
    !Object.hasOwn(GM_IMPORT_NAV_TARGETS, key) ||
    action.sourceFormId !== source.formId ||
    action.expectedProjectionRevision !== source.revisions.projectionRevision ||
    !source.availableActionKeys.includes(key) ||
    next.formId !== GM_IMPORT_NAV_TARGETS[key as keyof typeof GM_IMPORT_NAV_TARGETS] ||
    !gmImportScopeMatches(source, next)
  )
    return false;
  if (
    (source.formId === 'CHR-044' || key === 'GM-002::CTA::006') &&
    !gmImportReadAdvanced(source, next)
  )
    return false;
  if (
    key === 'GM-001::CTA::001' &&
    (next.revisions.stateRevision !== source.revisions.stateRevision ||
      next.revisions.actorVisibilityRevision !== source.revisions.actorVisibilityRevision ||
      next.revisions.projectionRevision <= source.revisions.projectionRevision)
  )
    return false;
  if (source.formId === 'CHR-044') {
    if (source.projection['importId'] !== next.projection['importId']) return false;
    if (next.formId === 'CHR-045')
      return (
        next.projection['committedReceiptOrNull'] === null &&
        admissionJsonEqual(source.projection['reportOrNull'], next.projection['reportOrNull']) &&
        admissionJsonEqual(
          source.projection['selectedFileOrNull'],
          next.projection['selectedFileOrNull'],
        )
      );
  }
  if (source.formId === 'CHR-045' && source.projection['committedReceiptOrNull']) {
    const panel = gmImportProjectionValue(next.projection);
    if (panel.formId !== 'GM-002') return false;
    return panel.pendingCandidates.some(({ name: _name, ...receipt }) =>
      admissionJsonEqual(receipt, source.projection['committedReceiptOrNull']),
    );
  }
  return true;
}

/** Uncommitted previews are connection-local. Their sole durable predecessor is the same signed picker. */
export function gmImportPickerRestored(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return (
    ['CHR-043', 'CHR-044', 'CHR-045'].includes(source.formId) &&
    next.formId === 'CHR-043' &&
    !source.projection['committedReceiptOrNull'] &&
    source.projection['importId'] === next.projection['importId'] &&
    gmImportScopeMatches(source, next) &&
    next.revisions.stateRevision === source.revisions.stateRevision &&
    next.revisions.actorVisibilityRevision === source.revisions.actorVisibilityRevision
  );
}

/** Transport loss drops filenames, reports and candidate rows. Keep only the identity of the durable cursor. */
export function gmImportResumeProof(source: ConfirmedProjectionSnapshot) {
  const p = gmImportProjectionValue(source.projection);
  const contextId = p.contextId,
    campaignId = p.campaignId,
    authority = p.masterAuthorityRevision,
    lifecycle = source.currentCampaignLifecycle;
  const importId = p.formId === 'GM-002' ? null : p.importId;
  const committedProof =
    p.formId === 'CHR-045' && p.committedReceiptOrNull
      ? reconnectFingerprint([p.committedReceiptOrNull, p.reportOrNull])
      : null;
  const selectedId = p.formId === 'GM-002' ? p.selectedCampaignCharacterIdOrNull : null;
  const floor = source.revisions;
  return (next: ConfirmedProjectionSnapshot) => {
    if (
      !isGmImportForm(next.formId) ||
      (lifecycle &&
        (!next.currentCampaignLifecycle ||
          !campaignLifecycleGmAnchorMonotonic(next.currentCampaignLifecycle, lifecycle)))
    )
      return false;
    const restored = gmImportProjectionValue(next.projection);
    if (
      restored.contextId !== contextId ||
      restored.campaignId !== campaignId ||
      restored.masterAuthorityRevision !== authority ||
      next.revisions.stateRevision < floor.stateRevision ||
      next.revisions.actorVisibilityRevision < floor.actorVisibilityRevision
    )
      return false;
    if (restored.formId === 'GM-002')
      return (
        importId === null &&
        restored.selectedCampaignCharacterIdOrNull === selectedId &&
        next.revisions.projectionRevision >= floor.projectionRevision
      );
    return (
      restored.importId === importId &&
      (committedProof === null
        ? restored.formId === 'CHR-043'
        : restored.formId === 'CHR-045' &&
          restored.committedReceiptOrNull !== null &&
          next.revisions.projectionRevision >= floor.projectionRevision &&
          reconnectFingerprint([restored.committedReceiptOrNull, restored.reportOrNull]) ===
            committedProof)
    );
  };
}
