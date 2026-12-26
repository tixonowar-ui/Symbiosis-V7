import type { ActionKey } from '@generated/types/atlas.js';
import { admissionCodecReaders as r, admissionJsonEqual } from './campaign-admission-codec.js';
import type { CampaignLifecycleGmProjection } from './campaign-lifecycle.js';
import { campaignDayPhase, type CampaignDayPhase } from './campaign-lobby.js';
import { wireCodecPrimitives as w } from './wire-codec.js';
import type { RevisionVector } from './wire-protocol.js';

type CampaignTime = {
  readonly campaignTimestamp: number;
  readonly dayPhase: CampaignDayPhase;
};
export type CampaignCheckpointState = {
  readonly campaignStatus: 'PAUSED' | 'HOSTING' | 'IMMUTABLE_ARCHIVE';
} & (
  | { readonly timeState: 'UNSET' }
  | (CampaignTime & { readonly timeState: 'INITIAL_TIME' })
  | (CampaignTime & { readonly timeState: 'STARTED'; readonly clockMode: 'STOPPED' })
);

export type CampaignCheckpointVersion = CampaignCheckpointState &
  RevisionVector & {
    readonly versionIndex: number;
    readonly versionHash: string;
    readonly checkpointHash: string;
    readonly acceptedReceiptFrontierHash: string;
    readonly completeness: 'COMPLETE';
  };

/** ADR 0105 keeps the live cursor separate from the selected root's revisions. */
export type CampaignCheckpointHistoryView = CampaignCheckpointState &
  RevisionVector & {
    readonly formId: 'CMP-010';
    readonly contextId: string;
    readonly campaignId: string;
    readonly hostDeviceId: string;
    readonly masterAuthorityRevision: number;
    readonly checkpointInspection: string;
    readonly visitRequestId: string;
    readonly checkpointViewContext: 'GM_AUTHORIZED';
    readonly readOnly: true;
    readonly versions: readonly CampaignCheckpointVersion[];
    readonly selectedVersionOrNull: CampaignCheckpointVersion | null;
    readonly replicas: readonly [];
  };

function sha256(value: unknown, path: string): string {
  const hash = r.text(value, path);
  if (!/^[a-f0-9]{64}$/u.test(hash)) r.invalid(path, 'lowercase SHA-256', null);
  return hash;
}

const axes = ['stateRevision', 'projectionRevision', 'actorVisibilityRevision'] as const;
const stateKeys = 'campaignStatus timeState ' + axes.join(' ');
function readState(value: unknown, keys: string, path: string) {
  const row = w.record(value, path);
  const timeState = r.oneOf(
    row['timeState'],
    ['UNSET', 'INITIAL_TIME', 'STARTED'] as const,
    path + '.timeState',
  );
  // This projection is only reachable through a live CMP-008. Completed
  // campaigns require the separate signed archive context.
  const status = r.oneOf(
    row['campaignStatus'],
    ['PAUSED', 'HOSTING'] as const,
    path + '.campaignStatus',
  );
  if (status === 'HOSTING' && timeState !== 'STARTED')
    r.invalid(path, 'started campaign while hosting', null);
  const timeKeys = timeState === 'UNSET' ? '' : ' campaignTimestamp dayPhase';
  r.exact(
    row,
    keys + ' ' + stateKeys + timeKeys + (timeState === 'STARTED' ? ' clockMode' : ''),
    path,
  );
  for (const key of axes) r.integer(row[key], path + '.' + key, 0);
  if (timeState !== 'UNSET') {
    const timestamp = r.integer(row['campaignTimestamp'], path + '.campaignTimestamp', 0);
    w.literal(row['dayPhase'], campaignDayPhase(timestamp), path + '.dayPhase');
  }
  if (timeState === 'STARTED') w.literal(row['clockMode'], 'STOPPED', path + '.clockMode');
  return row;
}

function checkAdvance(before: CampaignCheckpointVersion, after: CampaignCheckpointVersion) {
  const change = after.stateRevision - before.stateRevision;
  if (
    axes.some((key) => after[key] < before[key] || after[key] - before[key] > 1) ||
    (after.actorVisibilityRevision !== before.actorVisibilityRevision &&
      after.projectionRevision === before.projectionRevision) ||
    (change === 1) !== (after.checkpointHash !== before.checkpointHash) ||
    (change === 0 && after.campaignStatus !== before.campaignStatus) ||
    (axes.every((key) => before[key] === after[key]) &&
      before.acceptedReceiptFrontierHash === after.acceptedReceiptFrontierHash) ||
    (before.timeState !== 'UNSET' && after.timeState === 'UNSET') ||
    (before.timeState === 'STARTED' &&
      (after.timeState !== 'STARTED' || before.campaignTimestamp !== after.campaignTimestamp)) ||
    (after.timeState === 'STARTED' &&
      before.timeState !== 'STARTED' &&
      (before.timeState !== 'INITIAL_TIME' ||
        after.campaignTimestamp !== before.campaignTimestamp ||
        after.campaignStatus !== 'HOSTING' ||
        change !== 1))
  )
    r.invalid(
      '$.versions',
      'adjacent campaign checkpoints with consistent revisions and calendar',
      null,
    );
}

export function campaignCheckpointHistoryValue(value: unknown): CampaignCheckpointHistoryView {
  const row = readState(
    value,
    'formId contextId campaignId hostDeviceId masterAuthorityRevision checkpointInspection visitRequestId checkpointViewContext readOnly versions selectedVersionOrNull replicas',
    '$.checkpointHistory',
  );
  w.literal(row['formId'], 'CMP-010', '$.formId');
  w.literal(row['checkpointViewContext'], 'GM_AUTHORIZED', '$.checkpointViewContext');
  w.literal(row['readOnly'], true, '$.readOnly');
  r.integer(row['masterAuthorityRevision'], '$.masterAuthorityRevision', 0);
  sha256(row['checkpointInspection'], '$.checkpointInspection');
  r.unique(
    ['contextId', 'campaignId', 'hostDeviceId', 'visitRequestId'].map((key) =>
      r.uuid(row[key], '$.' + key),
    ),
    '$.checkpointHistory',
  );
  if (r.list(row['replicas'], '$.replicas').length)
    r.invalid('$.replicas', 'no confirmed replica source', null);
  const versions = r.list(row['versions'], '$.versions');
  const hashes: string[] = [];
  let prior: CampaignCheckpointVersion | undefined;
  for (const [index, raw] of versions.entries()) {
    const version = readState(
      raw,
      'versionIndex versionHash checkpointHash acceptedReceiptFrontierHash completeness',
      '$.versions[]',
    );
    w.literal(version['versionIndex'], index + 1, '$.versionIndex');
    w.literal(version['completeness'], 'COMPLETE', '$.completeness');
    hashes.push(sha256(version['versionHash'], '$.versionHash'));
    sha256(version['checkpointHash'], '$.checkpointHash');
    sha256(version['acceptedReceiptFrontierHash'], '$.acceptedReceiptFrontierHash');
    const current = w.validated<CampaignCheckpointVersion>(version);
    if (prior) checkAdvance(prior, current);
    prior = current;
  }
  r.unique(hashes, '$.versions');
  const selected = row['selectedVersionOrNull'];
  if (versions.length === 0) w.literal(selected, null, '$.selectedVersionOrNull');
  else {
    const item = w.record(selected, '$.selectedVersionOrNull');
    const index = r.integer(item['versionIndex'], '$.selectedVersionOrNull.versionIndex', 1);
    if (
      !admissionJsonEqual(versions[index - 1], selected) ||
      ['campaignStatus', 'timeState', 'campaignTimestamp', 'dayPhase', 'clockMode'].some(
        (key) => item[key] !== row[key],
      )
    )
      r.invalid('$.selectedVersionOrNull', 'exact authorized version and time', null);
  }
  return w.validated(row);
}

export function campaignCheckpointActions(
  view: CampaignCheckpointHistoryView,
): readonly ActionKey[] {
  return view.versions.length ? ['CMP-010::CTA::001', 'CMP-010::CTA::005'] : ['CMP-010::CTA::001'];
}

/** The nonce is a transport correlation only. Selection never allocates campaign IDs. */
export function checkpointNavigationId(
  source: CampaignLifecycleGmProjection | CampaignCheckpointHistoryView,
  requestId: string,
  versionHash?: string,
): string {
  const id = [
    'checkpoint',
    source.contextId,
    source.campaignId,
    source.checkpointInspection,
    'visitRequestId' in source ? source.visitRequestId : '-',
    versionHash ?? '-',
    requestId,
  ].join('/');
  checkpointNavigationValue(id);
  return id;
}

export function checkpointNavigationValue(id: string) {
  const [kind, contextId, campaignId, proof, visit, version, requestId, ...rest] = id.split('/');
  if (kind !== 'checkpoint' || rest.length || (visit === '-' && version !== '-'))
    r.invalid('$.navigationRequestId', 'scoped checkpoint navigation', null);
  const result = {
    contextId: r.uuid(contextId, '$.contextId'),
    campaignId: r.uuid(campaignId, '$.campaignId'),
    checkpointInspection: sha256(proof, '$.checkpointInspection'),
    visitRequestIdOrNull: visit === '-' ? null : r.uuid(visit, '$.visitRequestId'),
    versionHashOrNull: version === '-' ? null : sha256(version, '$.versionHash'),
    requestId: r.uuid(requestId, '$.requestId'),
  };
  r.unique(
    [
      result.contextId,
      result.campaignId,
      result.requestId,
      ...(result.visitRequestIdOrNull ? [result.visitRequestIdOrNull] : []),
    ],
    '$.navigationRequestId',
  );
  return result;
}
