import { admissionCodecReaders as r, admissionJsonEqual } from './campaign-admission-codec.js';
import {
  admissionExistingGroupIds,
  admissionFullCopyDiffValue,
  admissionGroupLabelsValue,
  type AdmissionFullCopyDiff,
  type AdmissionGroupLabel,
  type AdmissionPlayerCopyResult,
} from './campaign-admission-proposal.js';
import type { JsonObject, RevisionVector } from './wire-protocol.js';

/** Read-only result of ACCEPT for one acknowledged PC tab on the host. */
export interface HostAdmittedCopyProjection extends RevisionVector {
  readonly projectionVariant: 'HOST_ADMITTED_COPY';
  readonly contextId: string;
  readonly targetLocalOwnerId: string;
  readonly networkScopeId: string;
  readonly controllerSeat: string;
  readonly deviceId: string;
  readonly campaignId: string;
  readonly requestIdOrNull: string;
  readonly admissionBatchId: string;
  readonly admissionReceiptId: string;
  readonly proposalRevision: number;
  readonly proposalChecksum: string;
  readonly selectedDiff: AdmissionFullCopyDiff;
  readonly selectedCopy: AdmissionPlayerCopyResult;
  readonly itemLabels: readonly { itemTypeId: string; name: string }[];
  readonly groupLabels: readonly AdmissionGroupLabel[];
  readonly campaignStatus: 'PAUSED' | 'HOSTING';
  readonly technicalSessionAvailable: boolean;
  readonly pendingCommandIdOrNull: null;
}

export const isHostAdmittedCopyProjection = (value: JsonObject): boolean =>
  value['projectionVariant'] === 'HOST_ADMITTED_COPY';

export function admittedDiffItemIds(diff: AdmissionFullCopyDiff): ReadonlySet<string> {
  return new Set(
    [diff.beforeSheet, diff.afterSheet].flatMap((sheet) =>
      sheet.inventoryReview.entries.flatMap(({ item }) =>
        item.kind === 'CATALOG' ? [item.itemTypeId] : [],
      ),
    ),
  );
}

export function hostAdmittedCopyProjectionValue(value: unknown): HostAdmittedCopyProjection {
  const row = r.exact(
    value,
    'projectionVariant contextId targetLocalOwnerId networkScopeId controllerSeat deviceId campaignId requestIdOrNull admissionBatchId admissionReceiptId proposalRevision proposalChecksum selectedDiff selectedCopy itemLabels groupLabels campaignStatus technicalSessionAvailable pendingCommandIdOrNull stateRevision projectionRevision actorVisibilityRevision',
    '$.hostAdmittedCopy',
  );
  r.oneOf(row['projectionVariant'], ['HOST_ADMITTED_COPY'], '$.projectionVariant');
  for (const key of [
    'contextId',
    'networkScopeId',
    'controllerSeat',
    'deviceId',
    'campaignId',
    'admissionBatchId',
    'admissionReceiptId',
  ])
    r.uuid(row[key], '$.' + key);
  r.text(row['requestIdOrNull'], '$.requestIdOrNull');
  if (row['targetLocalOwnerId'] !== row['contextId'])
    r.invalid('$.targetLocalOwnerId', 'acknowledged owner context', null);
  const state = r.integer(row['stateRevision'], '$.stateRevision', 0);
  r.integer(row['projectionRevision'], '$.projectionRevision', state);
  if (row['actorVisibilityRevision'] !== 0)
    r.invalid('$.actorVisibilityRevision', 'local owner revision', null);
  r.integer(row['proposalRevision'], '$.proposalRevision', 1);
  if (!/^[a-f0-9]{64}$/u.test(r.text(row['proposalChecksum'], '$.proposalChecksum')))
    r.invalid('$.proposalChecksum', 'canonical SHA-256', null);
  r.oneOf(row['campaignStatus'], ['PAUSED', 'HOSTING'], '$.campaignStatus');
  if (
    typeof row['technicalSessionAvailable'] !== 'boolean' ||
    row['pendingCommandIdOrNull'] !== null
  )
    r.invalid('$.hostAdmittedCopy', 'settled admission and current connection state', null);
  const diff = admissionFullCopyDiffValue(row['selectedDiff'], '$.selectedDiff');
  const id = r.uuid(diff.campaignCharacterIdOrNull, '$.selectedDiff.campaignCharacterIdOrNull');
  const copy = r.exact(
    row['selectedCopy'],
    'campaignCharacterId lifecycleState occupiesCampaignPlace groupIdOrNull locationAssignmentOrNull controllerBindingOrNull',
    '$.selectedCopy',
  );
  const assignment = diff.afterSheet.groupAssignmentOrNull;
  const groupId = r.uuid(copy['groupIdOrNull'], '$.selectedCopy.groupIdOrNull');
  if (
    copy['campaignCharacterId'] !== id ||
    copy['occupiesCampaignPlace'] !== true ||
    copy['lifecycleState'] !== (diff.blockers.length === 0 ? 'ACTIVE' : 'PROPOSED') ||
    (assignment?.kind === 'EXISTING' && assignment.groupId !== groupId) ||
    !admissionJsonEqual(
      copy['locationAssignmentOrNull'],
      diff.afterSheet.locationAssignmentOrNull,
    ) ||
    !admissionJsonEqual(copy['controllerBindingOrNull'], {
      campaignCharacterId: id,
      deviceId: row['deviceId'],
      localControllerSeatId: row['controllerSeat'],
      inputLaneId: row['controllerSeat'],
    })
  )
    r.invalid(
      '$.selectedCopy',
      'admitted copy of the selected diff bound to this controller',
      null,
    );
  const items = r.list(row['itemLabels'], '$.itemLabels').map((entry) => {
    const item = r.exact(entry, 'itemTypeId name', '$.itemLabel');
    r.text(item['name'], '$.itemLabel.name');
    return r.text(item['itemTypeId'], '$.itemLabel.itemTypeId');
  });
  if (!admissionJsonEqual(items.sort(), [...admittedDiffItemIds(diff)].sort()))
    r.invalid('$.itemLabels', 'labels for the selected character', null);
  admissionGroupLabelsValue(row['groupLabels'], admissionExistingGroupIds([diff]));
  return r.validated(row);
}
