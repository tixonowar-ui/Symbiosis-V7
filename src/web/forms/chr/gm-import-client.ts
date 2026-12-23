import { admissionJsonEqual } from '@shared/campaign-admission-codec.js';
import { campaignLifecycleGmAnchorMonotonic } from '@shared/campaign-lifecycle.js';
import {
  campaignArchiveConfirmationValue,
  campaignFinishProjectionValue,
} from '@shared/campaign-finish.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import {
  GM_IMPORT_NAV_TARGETS,
  GM_LINK_COMMANDS,
  linkInput,
  reopenPrefix,
  type LinkAction,
  type LinkWorkflow,
  type GmImportReceipt,
  gmImportProjectionValue,
  isGmImportForm,
} from '@shared/gm-import.js';
import type {
  CommandReceipt,
  JsonValue,
  RevisionVector,
  WorkflowCommandRequestMessage,
} from '@shared/wire-protocol.js';
import type { FormActionIntentV2Message } from '@shared/wire-v2-protocol.js';
import type { ConfirmedProjectionSnapshot } from '../../ws-client.js';

export const GM_IMPORT_COMMAND = 'UI-CMD-CHAR-IMPORT-COMMIT';
export type LinkRequest = WorkflowCommandRequestMessage<LinkWorkflow>;
export function linkRequest(
  snapshot: ConfirmedProjectionSnapshot,
  key: LinkAction,
  selection: unknown,
  commandId: string,
): LinkRequest {
  const p = gmImportProjectionValue(snapshot.projection),
    workflow = GM_LINK_COMMANDS[key];
  if (
    p.formId !== 'CHR-045' ||
    !p.ownerLink ||
    !p.committedReceiptOrNull ||
    !snapshot.availableActionKeys.includes(key) ||
    !snapshot.executableWorkflowCommandIds.includes(workflow)
  )
    throw new Error('Unconfirmed candidate');
  const option = linkInput(workflow, selection, p.campaignId);
  if (
    (option.kind === 'OFFER' &&
      !p.ownerLink.recipients.some((address) => admissionJsonEqual(address, option.address))) ||
    (option.kind === 'REVOKE' && option.offerId !== p.ownerLink.offer?.offerId)
  )
    throw new Error('Recipient or offer is unavailable');
  return {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    role: 'gm',
    workflowCommandId: workflow,
    commandId,
    expectedRevisions: snapshot.revisions,
    payload: {
      contextId: p.contextId,
      campaignId: p.campaignId,
      masterAuthorityRevision: p.masterAuthorityRevision,
      candidateId: p.committedReceiptOrNull.candidateId,
      importId: p.importId,
      linkRevision: p.ownerLink.revision,
      importJournalRevision: p.importJournalRevision,
      selection: selection as JsonValue,
    },
  };
}

export function linkReceiptMatches(
  value: CommandReceipt,
  request: WorkflowCommandRequestMessage,
  source: ConfirmedProjectionSnapshot,
) {
  const p = gmImportProjectionValue(source.projection);
  if (
    p.formId !== 'CHR-045' ||
    !p.ownerLink ||
    !p.committedReceiptOrNull ||
    value.commandId !== request.commandId ||
    value.commandId === value.receiptId
  )
    return false;
  return (
    admissionJsonEqual(value.revisions, gmImportReceiptRevisions(request)) &&
    admissionJsonEqual(value.result, {
      workflowCommandId: request.workflowCommandId,
      candidateId: p.committedReceiptOrNull.candidateId,
      linkRevision: p.ownerLink.revision + 1,
      campaignId: p.campaignId,
      masterAuthorityRevision: p.masterAuthorityRevision,
      requestSha256: reconnectFingerprint(request),
    })
  );
}

export function linkDestinationMatches(
  next: ConfirmedProjectionSnapshot,
  source: ConfirmedProjectionSnapshot,
  receipt: CommandReceipt,
  replay: boolean,
  request: WorkflowCommandRequestMessage,
) {
  if (!gmImportResumeProof(source)(next) || !linkReceiptMatches(receipt, request, source))
    return false;
  const before = gmImportProjectionValue(source.projection);
  if (before.formId !== 'CHR-045' || !before.ownerLink) return false;
  const p = gmImportProjectionValue(next.projection);
  if (p.formId === 'GM-002') {
    // An intervening RETURN can hide the child vector. The panel still counts every link event.
    return (
      replay &&
      p.candidateRevision !== undefined &&
      p.candidateRevision >= Number(receipt.result['linkRevision'])
    );
  }
  if (!p.ownerLink || p.committedReceiptOrNull?.candidateId !== receipt.result['candidateId'])
    return false;
  if (
    (!replay &&
      (p.importJournalRevision !== before.importJournalRevision ||
        !admissionJsonEqual(next.revisions, receipt.revisions))) ||
    !admissionJsonEqual(p.ownerLink.host, before.ownerLink.host) ||
    p.ownerLink.sourceKind !== before.ownerLink.sourceKind
  )
    return false;
  const revision = Number(receipt.result['linkRevision']);
  if (p.ownerLink.revision !== revision) return replay && p.ownerLink.revision > revision;
  if (
    request.workflowCommandId !== 'UI-CMD-IMPORT-SOURCE-REQUEST' &&
    (!admissionJsonEqual(p.ownerLink.source, before.ownerLink.source) ||
      p.ownerLink.verified !== before.ownerLink.verified ||
      p.ownerLink.challengeId !== before.ownerLink.challengeId)
  )
    return false;
  switch (receipt.result['workflowCommandId']) {
    case 'UI-CMD-IMPORT-SOURCE-REQUEST':
      return (
        !!p.ownerLink.challengeId &&
        p.ownerLink.challengeId !== before.ownerLink.challengeId &&
        p.ownerLink.status === 'WAITING' &&
        !p.ownerLink.verified &&
        admissionJsonEqual(p.ownerLink.source, request.payload['selection'])
      );
    case 'UI-CMD-IMPORT-OWNER-OFFER':
      return (
        p.ownerLink.status === 'OFFERED' &&
        !!p.ownerLink.offer &&
        admissionJsonEqual(p.ownerLink.offer.address, request.payload['selection'])
      );
    case 'UI-CMD-IMPORT-OWNER-REVOKE':
      return p.ownerLink.status === 'WAITING' && p.ownerLink.verified;
    case 'UI-CMD-IMPORT-CLOSE-WAITING':
      return p.ownerLink.status === 'CLOSED';
    default:
      return false;
  }
}

function linkRevision(p: ConfirmedProjectionSnapshot) {
  const payload = p.projection['ownerLink'];
  return payload && typeof payload === 'object' && 'revision' in payload
    ? Number(payload.revision)
    : 0;
}
function matchesRestoration(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  candidateId?: unknown,
) {
  const p = gmImportProjectionValue(source.projection),
    view = gmImportProjectionValue(next.projection);
  if (
    p.formId !== 'GM-002' ||
    view.formId !== 'CHR-045' ||
    !view.committedReceiptOrNull ||
    !view.ownerLink ||
    view.importJournalRevision !== p.importJournalRevision + 1
  )
    return false;
  const candidate = p.pendingCandidates.find(
    (item) => item.candidateId === (candidateId ?? view.committedReceiptOrNull?.candidateId),
  );
  if (!candidate) return false;
  const { name: _name, ...receipt } = candidate;
  return admissionJsonEqual(receipt, view.committedReceiptOrNull);
}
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

function gmImportReceiptRevisions(
  request: Pick<GmImportCommitRequest, 'expectedRevisions'>,
): RevisionVector {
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
    ...gmImportReceiptRevisions(request),
    importJournalRevision: importPosition(source).journal + 1,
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

// Parent polls and connection-local file reads are independent of durable panel navigation.
// A RETURN can lower the visible vector while the journal advances. Compare each axis separately.
function importPosition(s: ConfirmedProjectionSnapshot) {
  const panel = s.formId === 'GM-002';
  const lobby = s.formId === 'GM-001';
  const committed = !!s.projection['committedReceiptOrNull'];
  const updates = panel ? Number(s.projection['candidateRevision'] ?? 0) : linkRevision(s);
  const journal = lobby ? 0 : Number(s.projection['importJournalRevision']);
  const durable =
    panel || lobby
      ? s.revisions.projectionRevision
      : Number(s.projection['pickerProjectionRevision']);
  return {
    journal,
    state: s.revisions.stateRevision - Number(committed) - updates,
    projection: durable - journal + Number(committed) - (panel ? updates : 0),
    visibility: s.revisions.actorVisibilityRevision,
  };
}

function importScopeProof(source: ConfirmedProjectionSnapshot) {
  const floor = importPosition(source);
  const lifecycle = source.currentCampaignLifecycle;
  const panel = source.formId === 'GM-002';
  const preview =
    panel && source.layers[0]?.formId === 'CMP-013'
      ? reconnectFingerprint(source.layers[0].projection['finalCheckpointPreview'])
      : null;
  const contextId = source.projection['contextId'],
    campaignId = source.projection['campaignId'],
    masterAuthorityRevision = source.projection['masterAuthorityRevision'],
    selected = source.projection['selectedCampaignCharacterIdOrNull'] ?? null;
  const valid =
    isGmImportForm(source.formId) ||
    (source.formId === 'GM-001' && source.projection['gmImportAvailable'] === true);
  return (next: ConfirmedProjectionSnapshot) => {
    if (
      !valid ||
      (!isGmImportForm(next.formId) &&
        !(next.formId === 'GM-001' && next.projection['gmImportAvailable'] === true))
    )
      return false;
    const position = importPosition(next);
    if (panel && next.formId === 'GM-002') {
      const dialog = next.layers[0];
      // Entering or leaving the dialog requires a signed journal move. A change
      // of connection status alone cannot replace the checkpoint being confirmed.
      if ((preview === null) !== !dialog && position.journal <= floor.journal) return false;
      if (
        preview &&
        dialog &&
        lifecycle?.campaignRevision === next.currentCampaignLifecycle?.campaignRevision &&
        preview !== reconnectFingerprint(dialog.projection['finalCheckpointPreview'])
      )
        return false;
    }
    return (
      next.projection['contextId'] === contextId &&
      next.projection['campaignId'] === campaignId &&
      next.projection['masterAuthorityRevision'] === masterAuthorityRevision &&
      (next.projection['selectedCampaignCharacterIdOrNull'] ?? null) === selected &&
      position.state >= floor.state &&
      position.projection >= floor.projection &&
      position.visibility >= floor.visibility &&
      (!lifecycle ||
        (!!next.currentCampaignLifecycle &&
          campaignLifecycleGmAnchorMonotonic(next.currentCampaignLifecycle, lifecycle) &&
          (position.state > floor.state ||
            next.currentCampaignLifecycle.campaignRevision === lifecycle.campaignRevision)))
    );
  };
}

/** An idle tab may observe another GM connection's journal moves. Never transfer its
 * private FILE or preview, nor infer a successful command from a bare panel. */
function peerNavigationProof(source: ConfirmedProjectionSnapshot) {
  const inScope = importScopeProof(source);
  const { journal } = importPosition(source);
  const form = source.formId;
  const importId = source.projection['importId'];
  const committed = !!source.projection['committedReceiptOrNull'];
  return (next: ConfirmedProjectionSnapshot) => {
    if (committed || !inScope(next)) return false;
    const delta = importPosition(next).journal - journal;
    if (form === 'GM-001') return next.formId === 'GM-002';
    if (form === 'GM-002' && next.formId === 'CHR-045') return matchesRestoration(source, next);
    if (form === 'GM-002')
      return (
        next.formId === 'GM-001' ||
        (next.formId === 'CHR-043' &&
          delta === 1 &&
          next.revisions.projectionRevision === next.projection['pickerProjectionRevision'])
      );
    if (typeof importId !== 'string') return false;
    if (next.formId === 'GM-002') {
      const row = panelReceipt(next, importId);
      // A cancellation appends exactly one RETURN. COMMIT + RETURN requires its row.
      return row === null ? delta === 1 : form === 'CHR-043' && delta === 2;
    }
    return (
      form === 'CHR-043' &&
      next.formId === 'CHR-045' &&
      delta === 1 &&
      next.projection['importId'] === importId &&
      !!next.projection['committedReceiptOrNull']
    );
  };
}

export function gmImportPeerNavigation(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return peerNavigationProof(source)(next);
}

export function gmImportScopeMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return importScopeProof(source)(next);
}

export function gmImportReadAdvanced(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  const opening = source.formId === 'GM-002';
  const parent = importPosition(source);
  const destination = importPosition(next);
  return (
    destination.state === parent.state &&
    next.revisions.actorVisibilityRevision === source.revisions.actorVisibilityRevision &&
    (opening
      ? destination.projection === parent.projection
      : next.revisions.projectionRevision === source.revisions.projectionRevision + 1) &&
    destination.journal === parent.journal + Number(opening) &&
    next.projection['pickerProjectionRevision'] ===
      (source.formId === 'GM-002'
        ? next.revisions.projectionRevision
        : source.projection['pickerProjectionRevision'])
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
    return importPosition(next).journal >= importPosition(source).journal;
  return (
    importPosition(next).journal === importPosition(source).journal &&
    next.projection['importId'] === source.projection['importId'] &&
    linkRevision(next) >= linkRevision(source) &&
    next.revisions.projectionRevision -
      Number(next.projection['pickerProjectionRevision']) -
      linkRevision(next) ===
      source.revisions.projectionRevision -
        Number(source.projection['pickerProjectionRevision']) -
        linkRevision(source) &&
    ['reportOrNull', 'selectedFileOrNull', 'committedReceiptOrNull'].every((key) =>
      admissionJsonEqual(source.projection[key], next.projection[key]),
    )
  );
}

function panelReceipt(next: ConfirmedProjectionSnapshot, importId: string): GmImportReceipt | null {
  const panel = gmImportProjectionValue(next.projection);
  if (panel.formId !== 'GM-002') return null;
  // The decoder enforces unique import, command, receipt, source and candidate IDs.
  const row = panel.pendingCandidates.find((candidate) => candidate.importId === importId);
  if (!row) return panel.completedCandidates?.find((c) => c.importId === importId) ?? null;
  const { name: _name, ...receipt } = row;
  return receipt;
}

/** Only the import child adds local reads and a synthetic state increment. Compare the
 * durable BEGIN position instead: COMMIT and RETURN advance the journal twice. */
function committedProof(source: ConfirmedProjectionSnapshot, sentId?: string) {
  if (source.formId !== 'CHR-044' && source.formId !== 'CHR-045') return null;
  const p = gmImportProjectionValue(source.projection);
  if (p.formId === 'GM-002' || p.reportOrNull?.validationStatus !== 'COMPATIBLE') return null;
  const { importId, pickerProjectionRevision, importJournalRevision } = p;
  const inScope = importScopeProof(source);
  const { checksum, sourceUuid } = p.reportOrNull;
  const report = reconnectFingerprint(p.reportOrNull);
  const receipt = p.committedReceiptOrNull && reconnectFingerprint(p.committedReceiptOrNull);
  const commitRevision = importJournalRevision + (receipt ? 0 : 1);
  const resultOffset =
    p.projectionRevision -
    pickerProjectionRevision +
    (receipt ? 0 : 1) -
    (p.ownerLink?.revision ?? 0);
  const expectedResult = pickerProjectionRevision + resultOffset;
  return (next: ConfirmedProjectionSnapshot): GmImportReceipt | null => {
    if ((next.formId !== 'CHR-045' && next.formId !== 'GM-002') || !inScope(next)) return null;
    let result: GmImportReceipt | null;
    if (next.formId === 'GM-002') {
      if (importPosition(next).journal <= commitRevision) return null;
      result = panelReceipt(next, importId);
    } else {
      const picker = Number(next.projection['pickerProjectionRevision']);
      // RETURN + RESTORE cost two journal entries. Additional complete trips
      // through GM-002 cost at least two more. Only an already committed view
      // can prove a reopened link by its original immutable receipt.
      const moves = importPosition(next).journal - commitRevision;
      const reopened =
        receipt !== null &&
        p.ownerLink !== undefined &&
        (moves === 2 || moves >= 4) &&
        picker >= pickerProjectionRevision + moves;
      if (
        next.projection['importId'] !== importId ||
        next.projection['selectedFileOrNull'] !== null ||
        !next.projection['committedReceiptOrNull'] ||
        (moves !== 0 && !reopened) ||
        (sentId !== undefined && next.revisions.projectionRevision < expectedResult) ||
        reconnectFingerprint(next.projection['reportOrNull']) !== report
      )
        return null;
      const view = gmImportProjectionValue(next.projection);
      if (view.formId !== 'CHR-045') return null;
      if (
        p.ownerLink &&
        (!view.ownerLink ||
          !admissionJsonEqual(p.ownerLink.host, view.ownerLink.host) ||
          p.ownerLink.sourceKind !== view.ownerLink.sourceKind)
      )
        return null;
      result = view.committedReceiptOrNull;
      // Another tab can have fewer local reads at the same expected revision if the
      // parent advanced. Its original receipt still has to match the request exactly.
      if (linkRevision(next) < (p.ownerLink?.revision ?? 0)) return null;
      const offset = next.revisions.projectionRevision - picker - linkRevision(next);
      if (receipt || sentId === result?.commandId) {
        if (offset !== resultOffset) return null;
      } else if (sentId !== undefined && offset > resultOffset) return null;
    }
    return result &&
      result.documentChecksum === checksum &&
      result.sourceUuid === sourceUuid &&
      (!receipt || reconnectFingerprint(result) === receipt)
      ? result
      : null;
  };
}

export function gmImportPeerCommit(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
) {
  return !!committedProof(source)?.(next);
}

export function gmImportDestinationMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  receipt: CommandReceipt,
  sentId: string = receipt.commandId,
) {
  const result = committedProof(source, sentId)?.(next);
  return (
    !!result &&
    admissionJsonEqual(result, receipt.result) &&
    admissionJsonEqual(
      receipt.revisions,
      gmImportReceiptRevisions({ expectedRevisions: source.revisions }),
    )
  );
}

/** A committed view identifies a receipt to read. Its outer vector is current, while
 * the original receipt must still match the exact precommit vector supplied in the request. */
export function gmImportCommitObservation(
  source: ConfirmedProjectionSnapshot,
  request: GmImportCommitRequest,
  next: ConfirmedProjectionSnapshot,
) {
  const receipt = committedProof(source, request.commandId)?.(next);
  if (!receipt || !admissionJsonEqual(source.revisions, request.expectedRevisions)) return null;
  const resume = gmImportResumeProof(next);
  const fingerprint = reconnectFingerprint(receipt);
  const { commandId: originalCommandId, importId } = receipt;
  return {
    originalCommandId,
    matchesReceipt: (result: CommandReceipt['result']) =>
      reconnectFingerprint(result) === fingerprint,
    matchesSnapshot: (snapshot: ConfirmedProjectionSnapshot) =>
      resume(snapshot) &&
      (snapshot.formId !== 'GM-002' ||
        reconnectFingerprint(panelReceipt(snapshot, importId)) === fingerprint),
  };
}

export function gmImportNavigationMatches(
  source: ConfirmedProjectionSnapshot,
  next: ConfirmedProjectionSnapshot,
  action: FormActionIntentV2Message,
) {
  const key = action.actionKey;
  if (key === 'GM-002::CTA::004' || key === 'CMP-013::CTA::003') {
    const active = source.layers.at(-1) ?? source;
    if (
      source.formId !== 'GM-002' ||
      active.formId !== action.sourceFormId ||
      !active.availableActionKeys.includes(key) ||
      action.expectedProjectionRevision !== source.revisions.projectionRevision ||
      !gmImportScopeMatches(source, next)
    )
      return false;
    if (key === 'CMP-013::CTA::003')
      return active.formId === 'CMP-013' && next.formId === 'GM-001' && next.layers.length === 0;
    return (
      active.formId === 'GM-002' &&
      next.formId === 'GM-002' &&
      next.layers[0]?.formId === 'CMP-013' &&
      importPosition(next).journal === importPosition(source).journal + 1 &&
      next.revisions.projectionRevision > source.revisions.projectionRevision
    );
  }
  if (
    source.layers.some((layer) => layer.formId === 'CMP-013') ||
    next.layers.some((layer) => layer.formId === 'CMP-013') ||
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
    (importPosition(next).state !== importPosition(source).state ||
      next.revisions.actorVisibilityRevision !== source.revisions.actorVisibilityRevision ||
      next.revisions.projectionRevision <= source.revisions.projectionRevision)
  )
    return false;
  if (key === 'GM-002::CTA::007') {
    const id = action.navigationRequestId.split('/')[1];
    return (
      !!id &&
      action.navigationRequestId.startsWith(reopenPrefix(id)) &&
      matchesRestoration(source, next, id)
    );
  }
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
    return gmImportPeerCommit(source, next);
  }
  if (next.formId === 'GM-002' && (source.formId === 'CHR-043' || source.formId === 'CHR-045')) {
    const importId = source.projection['importId'];
    return (
      typeof importId === 'string' &&
      importPosition(next).journal === importPosition(source).journal + 1 &&
      panelReceipt(next, importId) === null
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
    importPosition(next).journal === importPosition(source).journal &&
    next.revisions.projectionRevision === next.projection['pickerProjectionRevision'] &&
    next.revisions.projectionRevision >= Number(source.projection['pickerProjectionRevision']) &&
    gmImportScopeMatches(source, next) &&
    next.revisions.stateRevision === source.revisions.stateRevision &&
    next.revisions.actorVisibilityRevision === source.revisions.actorVisibilityRevision
  );
}

/** A second tab can observe the terminal checkpoint without having issued Finish.
 * Bind it to the last observed GM scope. A pending command must still prove its own receipt. */
export function archiveConfirmationProof(source: ConfirmedProjectionSnapshot) {
  const { formId, revisions, currentCampaignLifecycle: current } = source;
  const contextId = source.projection['contextId'];
  const campaignId = source.projection['campaignId'];
  const authority = source.projection['masterAuthorityRevision'];
  const dialog = source.layers[0];
  const preview =
    dialog?.formId === 'CMP-013'
      ? campaignFinishProjectionValue(dialog.projection).finalCheckpointPreview.finalCheckpointHash
      : null;
  const terminal = formId === 'CMP-012' ? reconnectFingerprint(source.projection) : null;
  const revision = current?.campaignRevision;
  return (next: ConfirmedProjectionSnapshot): boolean => {
    if (next.formId !== 'CMP-012') return false;
    if (terminal !== null) return reconnectFingerprint(next.projection) === terminal;
    if ((formId !== 'GM-002' && formId !== 'GM-001') || revision === undefined) return false;
    try {
      const archive = campaignArchiveConfirmationValue(next.projection);
      return (
        archive.contextId === contextId &&
        archive.campaignId === campaignId &&
        archive.masterAuthorityRevision === authority &&
        archive.campaignRevision > revision &&
        archive.stateRevision > revisions.stateRevision &&
        archive.projectionRevision > revisions.projectionRevision &&
        archive.actorVisibilityRevision > revisions.actorVisibilityRevision &&
        (preview === null ||
          archive.campaignRevision > revision + 1 ||
          archive.finalCheckpointHash === preview)
      );
    } catch {
      return false;
    }
  };
}

/** Live blockers may change on a poll without a write to the campaign or panel.
 * The decoder has already checked exactly which actions those guards allow. */
export function gmPanelCheckpoint(snapshot: ConfirmedProjectionSnapshot) {
  const dialog = snapshot.layers[0];
  if (!dialog) {
    const { finishAvailable, ...panel } = snapshot.projection;
    return reconnectFingerprint([panel, typeof finishAvailable === 'boolean']);
  }
  const { safeBoundary: _safe, pendingOperationCount: _pending, ...confirmed } = dialog.projection;
  return reconnectFingerprint([snapshot.projection, dialog.formId, confirmed]);
}

/** Transport loss drops filenames, reports and candidate rows. Keep only the identity of the durable cursor. */
export function gmImportResumeProof(source: ConfirmedProjectionSnapshot, idle = false) {
  const p = gmImportProjectionValue(source.projection);
  const inScope = importScopeProof(source);
  const archive = idle && p.formId === 'GM-002' ? archiveConfirmationProof(source) : null;
  const peerNavigation = idle ? peerNavigationProof(source) : null;
  const journal = p.importJournalRevision;
  const importId = p.formId === 'GM-002' ? null : p.importId;
  const committed = p.formId === 'CHR-045' && p.committedReceiptOrNull !== null;
  const matchCommit = committed || idle ? committedProof(source) : null;
  const picker = p.formId === 'GM-002' ? null : p.pickerProjectionRevision;
  const panel = p.formId === 'GM-002' ? gmPanelCheckpoint(source) : null;
  const floor = source.revisions;
  return (next: ConfirmedProjectionSnapshot) => {
    if (next.formId === 'CMP-012') return archive?.(next) ?? false;
    if (matchCommit?.(next) || peerNavigation?.(next)) return true;
    if (committed || !isGmImportForm(next.formId) || !inScope(next)) return false;
    const restored = gmImportProjectionValue(next.projection);
    if (restored.formId === 'GM-002')
      return (
        importId === null &&
        restored.importJournalRevision >= journal &&
        next.revisions.projectionRevision >= floor.projectionRevision &&
        (!admissionJsonEqual(next.revisions, floor) || gmPanelCheckpoint(next) === panel)
      );
    return (
      restored.importId === importId &&
      restored.importJournalRevision === journal &&
      restored.formId === 'CHR-043' &&
      picker !== null &&
      restored.pickerProjectionRevision >= picker &&
      restored.projectionRevision === restored.pickerProjectionRevision
    );
  };
}
