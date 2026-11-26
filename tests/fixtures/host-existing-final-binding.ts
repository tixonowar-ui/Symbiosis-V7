import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { HostBindingFinal } from '../../src/shared/host-owner-binding.js';
import { readDeviceInstallationIdentity } from '../../src/persistence/network-installation-identity.js';
import {
  ackHostLocalSeatHandoff,
  beginHostLocalSeatHandoff,
  bindHostLocalFinals,
  createHostSeatProfile,
  openHostLocalSeatSetup,
  readHostLocalSeatHandoff,
  selectHostBindingFinals,
} from '../../src/persistence/host-local-seat.js';

/** Commit the same membership an independent selector would record while an ordinary client is open. */
export function commitFixtureFinalBinding(
  db: Database.Database,
  deviceId: string,
  selectedFinals: readonly HostBindingFinal[],
) {
  const allow = () => undefined;
  const proof = () => createHash('sha256').update(randomUUID()).digest('hex');
  const state = () => readHostLocalSeatHandoff(db, deviceId);
  const mutation = () => {
    const saved = state();
    return {
      commandId: randomUUID(),
      expectedRevision: saved.revision,
      activeProof: saved.activeProof,
    };
  };
  const installationId = readDeviceInstallationIdentity(db, deviceId)!.keyFingerprintSha256;
  const origin = {
    campaignId: randomUUID(),
    gmContextId: randomUUID(),
    returnFormId: 'CMP-009',
    gmDeliveryProof: proof(),
  };
  const profile = {
    targetLocalOwnerId: randomUUID(),
    targetProfileLabel: 'Владелец выбранных листов',
  };
  openHostLocalSeatSetup(
    db,
    deviceId,
    { ...mutation(), mode: 'BIND_EXISTING', origin, setupProof: proof() },
    allow,
  );
  createHostSeatProfile(db, deviceId, { ...mutation(), origin, profile }, allow);
  beginHostLocalSeatHandoff(
    db,
    deviceId,
    { ...mutation(), target: { kind: 'SELECTOR', origin, profile } },
    allow,
  );
  const curtain = state().pending!;
  ackHostLocalSeatHandoff(
    db,
    deviceId,
    {
      commandId: randomUUID(),
      expectedRevision: state().revision,
      handoffId: curtain.handoffId,
      recipientProof: proof(),
      signedReturnContext: curtain.signedReturnContext,
      role: 'player',
      decision: 'ACTIVATE_TARGET',
    },
    allow,
  );
  selectHostBindingFinals(db, deviceId, { ...mutation(), selectedFinals }, allow);
  const selector = state().selectorOrNull!;
  const fields = mutation();
  const result = bindHostLocalFinals(
    db,
    deviceId,
    {
      ...fields,
      payload: {
        commandId: fields.commandId,
        installationId,
        deviceId,
        ...profile,
        selectorHandoffReceiptId: selector.selectorHandoffReceiptId,
        signedReturnContext: selector.signedReturnContext,
        selectionRevision: selector.selectionRevision,
        stateRevision: fields.expectedRevision,
        projectionRevision: fields.expectedRevision,
        selectedFinals,
      },
    },
    allow,
  );
  return { profile, receipt: result.receipt.binding! };
}
