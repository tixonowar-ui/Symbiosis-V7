import { admissionCodecReaders } from './campaign-admission-codec.js';
import type { HostSeatProfile } from './host-seat.js';
import type { JsonObject } from './wire-protocol.js';

export const HOST_OWNER_BIND_FINALS = 'UI-CMD-LOCAL-OWNER-BIND-FINALS' as const;

export interface HostBindingFinal extends JsonObject {
  readonly sourceUuid: string;
  readonly finalSnapshotVersion: number;
  readonly metadataRevision: number;
  readonly candidateSnapshotChecksum: string;
}

export interface HostBindingRow extends HostBindingFinal {
  readonly name: string;
}

export interface HostBindingContinuation extends HostSeatProfile {
  readonly pendingContinuationId: string;
}

export interface HostOwnerBindPayload extends HostSeatProfile {
  readonly commandId: string;
  readonly installationId: string;
  readonly deviceId: string;
  readonly selectorHandoffReceiptId: string;
  readonly signedReturnContext: string;
  readonly selectionRevision: number;
  readonly stateRevision: number;
  readonly projectionRevision: number;
  readonly selectedFinals: readonly HostBindingFinal[];
}

export interface HostBindingReceipt extends HostBindingContinuation {
  readonly bindingReceiptId: string;
  readonly grantId: string;
  readonly selectedFinals: readonly HostBindingFinal[];
}

const { exact, integer, invalid, list, text, unique, uuid, validated } = admissionCodecReaders;
const FINAL_FIELDS = 'sourceUuid finalSnapshotVersion metadataRevision candidateSnapshotChecksum';

export function bindingChecksum(value: unknown, path: string): string {
  const checksum = text(value, path);
  return /^[0-9a-f]{64}$/u.test(checksum) ? checksum : invalid(path, 'lowercase SHA-256', null);
}

function readFinalFields(row: Record<string, unknown>, path: string) {
  text(row['sourceUuid'], path + '.sourceUuid');
  integer(row['finalSnapshotVersion'], path + '.finalSnapshotVersion', 0);
  integer(row['metadataRevision'], path + '.metadataRevision', 0);
  bindingChecksum(row['candidateSnapshotChecksum'], path + '.candidateSnapshotChecksum');
}

export function hostBindingRowsValue(value: unknown, path: string): readonly HostBindingRow[] {
  const rows = list(value, path).map((item, index): HostBindingRow => {
    const at = path + '[' + String(index) + ']';
    const row = exact(item, FINAL_FIELDS + ' name', at);
    readFinalFields(row, at);
    text(row['name'], at + '.name');
    return validated(row);
  });
  unique(
    rows.map((row) => row.sourceUuid),
    path,
  );
  return rows;
}

export function hostBindingFinalsValue(value: unknown, path: string): readonly HostBindingFinal[] {
  const finals = list(value, path);
  // The Atlas binding workflow takes one atomic batch of one to three originals.
  if (finals.length < 1 || finals.length > 3) invalid(path, 'one to three selected FINALs', null);
  const rows = finals.map((item, index): HostBindingFinal => {
    const at = path + '[' + String(index) + ']';
    const row = exact(item, FINAL_FIELDS, at);
    readFinalFields(row, at);
    return validated(row);
  });
  unique(
    rows.map((row) => row.sourceUuid),
    path,
  );
  return rows;
}

function ownerFields(row: Record<string, unknown>, path: string) {
  uuid(row['targetLocalOwnerId'], path + '.targetLocalOwnerId');
  const label = text(row['targetProfileLabel'], path + '.targetProfileLabel');
  if (!label.trim()) invalid(path + '.targetProfileLabel', 'nonempty profile label', null);
}

export function hostOwnerBindPayloadValue(value: unknown): HostOwnerBindPayload {
  const path = '$.hostOwnerBind';
  const row = exact(
    value,
    'commandId installationId deviceId targetLocalOwnerId targetProfileLabel selectorHandoffReceiptId signedReturnContext selectionRevision stateRevision projectionRevision selectedFinals',
    path,
  );
  ownerFields(row, path);
  text(row['commandId'], path + '.commandId');
  bindingChecksum(row['installationId'], path + '.installationId');
  uuid(row['deviceId'], path + '.deviceId');
  uuid(row['selectorHandoffReceiptId'], path + '.selectorHandoffReceiptId');
  text(row['signedReturnContext'], path + '.signedReturnContext');
  for (const field of ['selectionRevision', 'stateRevision', 'projectionRevision']) {
    integer(row[field], path + '.' + field, 0);
  }
  hostBindingFinalsValue(row['selectedFinals'], path + '.selectedFinals');
  return validated(row);
}

export function hostBindingReceiptValue(value: unknown): HostBindingReceipt {
  const path = '$.hostBindingReceipt';
  const row = exact(
    value,
    'bindingReceiptId grantId targetLocalOwnerId targetProfileLabel selectedFinals pendingContinuationId',
    path,
  );
  ownerFields(row, path);
  for (const field of ['bindingReceiptId', 'grantId', 'pendingContinuationId'])
    uuid(row[field], path + '.' + field);
  hostBindingFinalsValue(row['selectedFinals'], path + '.selectedFinals');
  return validated(row);
}
