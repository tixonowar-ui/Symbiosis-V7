import { admissionCodecReaders as r, admissionJsonEqual } from './campaign-admission-codec.js';
import { wireCodecPrimitives as w } from './wire-codec.js';
import type { JsonObject, ReadRequestMessage, RevisionVector } from './wire-protocol.js';

export type CampaignArchiveRow = {
  readonly archiveId: string;
  readonly campaignId: string;
  readonly title: string;
  readonly completedAt: string;
  readonly finalCheckpointHash: string;
};
const kinds = ['SETTINGS', 'CAPACITY', 'PASSWORD', 'PAUSE', 'RESUME', 'DISCONNECT'] as const;
export type CampaignArchiveSummary = CampaignArchiveRow & {
  readonly campaignRevision: number;
  readonly archivedCopyCount: number;
  readonly totalCopyCount: number;
  readonly history: readonly {
    readonly kind: (typeof kinds)[number];
    readonly campaignRevision: number;
  }[];
};
export interface CampaignArchiveView extends CampaignArchiveSummary, RevisionVector, JsonObject {
  readonly mode: 'BROWSE';
  readonly formId: 'CMP-012';
  readonly readOnly: true;
  readonly contextId: string;
  readonly hostDeviceId: string;
  readonly masterAuthorityRevision: number;
  readonly archives: readonly CampaignArchiveRow[];
  readonly characters?: readonly { readonly campaignCharacterId: string; readonly name: string }[];
}

const rowKeys = 'archiveId campaignId title completedAt finalCheckpointHash';
export function campaignArchiveRow({
  archiveId,
  campaignId,
  title,
  completedAt,
  finalCheckpointHash,
}: CampaignArchiveRow): CampaignArchiveRow {
  return { archiveId, campaignId, title, completedAt, finalCheckpointHash };
}

export function campaignArchiveRowsValue(value: unknown): readonly CampaignArchiveRow[] {
  const rows = r.list(value, '$.archives').map((raw): CampaignArchiveRow => {
    const row = r.exact(raw, rowKeys, '$.archives[]');
    const archiveId = r.uuid(row['archiveId'], '$.archiveId');
    const campaignId = r.uuid(row['campaignId'], '$.campaignId');
    const title = r.text(row['title'], '$.title');
    const completedAt = r.text(row['completedAt'], '$.completedAt');
    const finalCheckpointHash = r.text(row['finalCheckpointHash'], '$.finalCheckpointHash');
    if (!title.trim()) r.invalid('$.title', 'non-empty title', null);
    if (
      !Number.isFinite(Date.parse(completedAt)) ||
      new Date(completedAt).toISOString() !== completedAt
    )
      r.invalid('$.completedAt', 'UTC completion time', null);
    if (!/^[a-f0-9]{64}$/u.test(finalCheckpointHash))
      r.invalid('$.finalCheckpointHash', 'SHA-256', null);
    return { archiveId, campaignId, title, completedAt, finalCheckpointHash };
  });
  if (!rows.length) r.invalid('$.archives', 'at least one archive', null);
  r.unique(
    rows.flatMap((row) => [row.archiveId, row.campaignId]),
    '$.archives',
  );
  return rows;
}

export function campaignArchiveViewValue(value: unknown): CampaignArchiveView {
  const withCharacters = Object.hasOwn(w.record(value, '$.archive'), 'characters');
  const p = r.exact(
    value,
    rowKeys +
      (withCharacters ? ' characters' : '') +
      ' campaignRevision archivedCopyCount totalCopyCount history mode formId readOnly contextId hostDeviceId masterAuthorityRevision archives stateRevision projectionRevision actorVisibilityRevision',
    '$.archive',
  );
  w.literal(p['mode'], 'BROWSE', '$.mode');
  w.literal(p['formId'], 'CMP-012', '$.formId');
  w.literal(p['readOnly'], true, '$.readOnly');
  const rows = campaignArchiveRowsValue(p['archives']);
  const contextId = r.uuid(p['contextId'], '$.contextId');
  const deviceId = r.uuid(p['hostDeviceId'], '$.hostDeviceId');
  r.unique(
    [contextId, deviceId, ...rows.flatMap((row) => [row.archiveId, row.campaignId])],
    '$.archive',
  );
  for (const key of [
    'masterAuthorityRevision',
    'stateRevision',
    'projectionRevision',
    'actorVisibilityRevision',
  ])
    r.integer(p[key], '$.' + key, 0);
  const selected = rows.find((row) => row.archiveId === p['archiveId']);
  if (!selected || !Object.entries(selected).every(([key, v]) => p[key] === v))
    r.invalid('$.archiveId', 'exact archive list entry', null);
  const revision = r.integer(p['campaignRevision'], '$.campaignRevision', 1);
  const archived = r.integer(p['archivedCopyCount'], '$.archivedCopyCount', 0);
  r.integer(p['totalCopyCount'], '$.totalCopyCount', archived);
  if (withCharacters) {
    const ids = r.list(p['characters'], '$.characters').map((entry) => {
      const item = r.exact(entry, 'campaignCharacterId name', '$.characters[]');
      if (!r.text(item['name'], '$.name').trim()) r.invalid('$.name', 'non-empty name', null);
      return r.uuid(item['campaignCharacterId'], '$.campaignCharacterId');
    });
    if (!ids.length || ids.length !== archived)
      r.invalid('$.characters', 'all archived characters', null);
    r.unique(
      [...ids, contextId, deviceId, ...rows.flatMap((row) => [row.campaignId, row.archiveId])],
      '$.characters',
    );
  }
  let previous = 0;
  for (const event of r.list(p['history'], '$.history')) {
    const item = r.exact(event, 'kind campaignRevision', '$.history[]');
    r.oneOf(item['kind'], kinds, '$.kind');
    previous = r.integer(item['campaignRevision'], '$.history[].campaignRevision', previous + 1);
    if (previous >= revision) r.invalid('$.history', 'history before Finish', null);
  }
  return w.validated(p);
}

export const ARCHIVE_READ_TRANSITION = {
  from: 'CMP-012',
  kind: 'read-only-command',
  to: 'CMP-012',
  trigger: 'Открыть архив read-only',
} as const;

export function archiveViewActions(view: CampaignArchiveView) {
  return view.characters
    ? (['CMP-012::CTA::001', 'CMP-012::CTA::002', 'CMP-012::CTA::003'] as const)
    : (['CMP-012::CTA::002', 'CMP-012::CTA::003'] as const);
}

export function archiveCopyNavigationId(
  direction: 'export-copy' | 'return-copy',
  archiveId: string,
  campaignCharacterId: string,
  requestId: string,
) {
  return [
    direction,
    r.uuid(archiveId, '$.archiveId'),
    r.uuid(campaignCharacterId, '$.campaignCharacterId'),
    r.uuid(requestId, '$.requestId'),
  ].join('/');
}
export function selectedArchiveCopy(
  view: CampaignArchiveView,
  direction: 'export-copy' | 'return-copy',
  id: string,
) {
  const [, , characterId, nonce] = id.split('/');
  const row = view.characters?.find((item) => item.campaignCharacterId === characterId);
  if (
    !row ||
    !nonce ||
    archiveCopyNavigationId(direction, view.archiveId, row.campaignCharacterId, nonce) !== id
  )
    return r.invalid('$.navigationRequestId', 'selected archived character', null);
  return row;
}

export function archiveNavigationId(
  direction: 'browse' | 'browse-menu',
  archiveId: string,
  requestId: string,
): string {
  return (
    direction + '/' + r.uuid(archiveId, '$.archiveId') + '/' + r.uuid(requestId, '$.requestId')
  );
}

export function archiveSelection(
  id: string,
  direction: 'browse' | 'browse-menu',
  rows: readonly CampaignArchiveRow[],
): CampaignArchiveRow {
  const [, archiveId, requestId] = id.split('/');
  const row = rows.find((item) => item.archiveId === archiveId);
  if (!row || !requestId || id !== archiveNavigationId(direction, row.archiveId, requestId))
    return r.invalid('$.navigationRequestId', 'selected archive', null);
  return row;
}

export function archiveReadRequest(
  p: CampaignArchiveView,
  archiveId: string,
  requestId: string,
): ReadRequestMessage {
  const {
    contextId,
    hostDeviceId,
    masterAuthorityRevision,
    stateRevision,
    projectionRevision,
    actorVisibilityRevision,
  } = p;
  if (!p.archives.some((row) => row.archiveId === archiveId))
    r.invalid('$.archiveId', 'offered entry', null);
  return {
    messageType: 'read.request',
    protocolVersion: 1,
    commandKind: 'read-only-command',
    role: 'gm',
    transition: ARCHIVE_READ_TRANSITION,
    requestId: r.uuid(requestId, '$.requestId'),
    parameters: {
      contextId,
      hostDeviceId,
      masterAuthorityRevision,
      sourceArchiveId: p.archiveId,
      archiveId,
    },
    knownRevisions: { stateRevision, projectionRevision, actorVisibilityRevision },
  };
}

export function requestedArchive(p: CampaignArchiveView, m: ReadRequestMessage): string {
  const id = r.uuid(m.parameters['archiveId'], '$.archiveId');
  if (!admissionJsonEqual(m, archiveReadRequest(p, id, m.requestId)))
    r.invalid('$.parameters', 'current archive visit', null);
  return id;
}
