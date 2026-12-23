import type { ActionKey } from '@generated/types/atlas.js';
import { admissionCodecReaders as r } from './campaign-admission-codec.js';
import { wireCodecPrimitives as w } from './wire-codec.js';
import type {
  CommandReceipt,
  RevisionVector,
  WorkflowCommandRequestMessage,
} from './wire-protocol.js';

export const CAMPAIGN_FINISH = 'UI-CMD-CAMPAIGN-FINISH' as const;
export function archiveMenuPrefix(archiveId: string): string {
  return 'archive-menu/' + r.uuid(archiveId, '$.archiveId') + '/';
}
export type CampaignFinishRequest = WorkflowCommandRequestMessage<typeof CAMPAIGN_FINISH>;

interface FinishContext extends RevisionVector {
  readonly contextId: string;
  readonly campaignId: string;
  readonly masterAuthorityRevision: number;
  readonly campaignRevision: number;
}

export interface CampaignFinishProjection extends FinishContext {
  readonly formId: 'CMP-013';
  readonly safeBoundary: boolean;
  readonly pendingOperationCount: number;
  readonly finalCheckpointPreview: {
    readonly finalCheckpointHash: string;
    readonly activeCopyCount: number;
    readonly totalCopyCount: number;
  };
}

export interface CampaignArchiveConfirmation extends FinishContext {
  readonly formId: 'CMP-012';
  readonly readOnly: true;
  readonly archiveId: string;
  readonly receiptId: string;
  readonly checkpointId: string;
  readonly commandId: string;
  readonly completedAt: string;
  readonly finalCheckpointHash: string;
}

const axes = ['stateRevision', 'projectionRevision', 'actorVisibilityRevision'] as const;
const context =
  'formId contextId campaignId masterAuthorityRevision campaignRevision ' + axes.join(' ');
function readContext(value: unknown, fields: string, form: 'CMP-012' | 'CMP-013') {
  const x = r.exact(value, context + ' ' + fields, '$.finish');
  w.literal(x['formId'], form, '$.formId');
  for (const key of ['contextId', 'campaignId']) r.uuid(x[key], '$.' + key);
  for (const key of ['masterAuthorityRevision', 'campaignRevision', ...axes])
    r.integer(x[key], '$.' + key, 0);
  return x;
}
function hash(value: unknown) {
  const digest = r.text(value, '$.finalCheckpointHash');
  if (!/^[a-f0-9]{64}$/u.test(digest)) r.invalid('$.finalCheckpointHash', 'SHA-256', null);
  return digest;
}
export function campaignFinishProjectionValue(value: unknown): CampaignFinishProjection {
  const p = readContext(
    value,
    'safeBoundary pendingOperationCount finalCheckpointPreview',
    'CMP-013',
  );
  if (typeof p['safeBoundary'] !== 'boolean') r.invalid('$.safeBoundary', 'boolean', null);
  r.integer(p['pendingOperationCount'], '$.pendingOperationCount', 0);
  const preview = r.exact(
    p['finalCheckpointPreview'],
    'finalCheckpointHash activeCopyCount totalCopyCount',
    '$.finalCheckpointPreview',
  );
  hash(preview['finalCheckpointHash']);
  const active = r.integer(preview['activeCopyCount'], '$.activeCopyCount', 0);
  r.integer(preview['totalCopyCount'], '$.totalCopyCount', active);
  return w.validated(p);
}
export function campaignFinishActions(p: CampaignFinishProjection): readonly ActionKey[] {
  return p.safeBoundary && p.pendingOperationCount === 0
    ? ['CMP-013::CTA::002', 'CMP-013::CTA::003']
    : ['CMP-013::CTA::003'];
}

export function campaignArchiveConfirmationValue(value: unknown): CampaignArchiveConfirmation {
  const p = readContext(
    value,
    'archiveId commandId checkpointId receiptId completedAt finalCheckpointHash readOnly',
    'CMP-012',
  );
  w.literal(p['readOnly'], true, '$.readOnly');
  const ids = [
    'contextId',
    'campaignId',
    'archiveId',
    'commandId',
    'checkpointId',
    'receiptId',
  ].map((key) => r.uuid(p[key], '$.' + key));
  if (new Set(ids).size !== ids.length) r.invalid('$.archiveId', 'distinct identities', null);
  hash(p['finalCheckpointHash']);
  const time = r.text(p['completedAt'], '$.completedAt');
  if (!Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time)
    r.invalid('$.completedAt', 'UTC completion time', null);
  return w.validated(p);
}

export function campaignFinishRequest(
  p: CampaignFinishProjection,
  commandId: string,
  gmTransferPassword: string,
): CampaignFinishRequest {
  if (!campaignFinishActions(campaignFinishProjectionValue(p)).includes('CMP-013::CTA::002'))
    r.invalid('$.finish', 'safe boundary without pending operations', null);
  const { stateRevision, projectionRevision, actorVisibilityRevision } = p;
  if (typeof gmTransferPassword !== 'string') r.invalid('$.secret', 'string', null);
  return {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    role: 'gm',
    workflowCommandId: CAMPAIGN_FINISH,
    commandId: r.uuid(commandId, '$.commandId'),
    expectedRevisions: { stateRevision, projectionRevision, actorVisibilityRevision },
    payload: {
      contextId: p.contextId,
      campaignId: p.campaignId,
      masterAuthorityRevision: p.masterAuthorityRevision,
      expectedCampaignRevision: p.campaignRevision,
      finalCheckpointHash: p.finalCheckpointPreview.finalCheckpointHash,
      gmTransferPassword,
    },
  };
}

function binding(request: CampaignFinishRequest, withSecret: boolean) {
  w.literal(request.role, 'gm', '$.role');
  w.literal(request.workflowCommandId, CAMPAIGN_FINISH, '$.workflowCommandId');
  r.uuid(request.commandId, '$.commandId');
  for (const axis of axes)
    r.integer(request.expectedRevisions[axis], '$.expectedRevisions.' + axis, 0);
  const p = r.exact(
    request.payload,
    'contextId campaignId masterAuthorityRevision expectedCampaignRevision finalCheckpointHash' +
      (withSecret ? ' gmTransferPassword' : ''),
    '$.finish',
  );
  return {
    contextId: r.uuid(p['contextId'], '$.contextId'),
    campaignId: r.uuid(p['campaignId'], '$.campaignId'),
    masterAuthorityRevision: r.integer(
      p['masterAuthorityRevision'],
      '$.masterAuthorityRevision',
      0,
    ),
    expectedCampaignRevision: r.integer(
      p['expectedCampaignRevision'],
      '$.expectedCampaignRevision',
      0,
    ),
    finalCheckpointHash: hash(p['finalCheckpointHash']),
  };
}

/** The password is never part of a retained command or a reconnect request. */
export function campaignFinishPendingRequest(
  request: CampaignFinishRequest,
): CampaignFinishRequest {
  if (typeof request.payload['gmTransferPassword'] !== 'string')
    r.invalid('$.secret', 'string', null);
  return { ...request, payload: binding(request, true) };
}
export function campaignFinishReceiptValue(
  receipt: CommandReceipt,
  request: CampaignFinishRequest,
): CommandReceipt {
  const scope = binding(request, Object.hasOwn(request.payload, 'gmTransferPassword'));
  const p = campaignArchiveConfirmationValue(receipt.result);
  w.literal(p.commandId, request.commandId, '$.commandId');
  w.literal(receipt.commandId, p.commandId, '$.receipt.commandId');
  w.literal(receipt.receiptId, p.receiptId, '$.receiptId');
  w.literal(p.campaignRevision, scope.expectedCampaignRevision + 1, '$.campaignRevision');
  for (const key of [
    'contextId',
    'campaignId',
    'masterAuthorityRevision',
    'finalCheckpointHash',
  ] as const)
    w.literal(p[key], scope[key], '$.' + key);
  for (const axis of axes) {
    w.literal(p[axis], request.expectedRevisions[axis] + 1, '$.result.' + axis);
    w.literal(receipt.revisions[axis], p[axis], '$.revisions.' + axis);
  }
  return receipt;
}
