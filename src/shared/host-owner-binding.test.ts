import { describe, expect, it } from 'vitest';
import { hostBindingReceiptValue, hostOwnerBindPayloadValue } from './host-owner-binding.js';
import { hostSeatViewValue } from './host-seat.js';

const owner = '4e0835c0-f5a4-440d-8f8b-9d1b478556a2';
const handoff = 'ca4e56a1-16a6-43fb-9a28-da56b991d976';
const profile = { targetLocalOwnerId: owner, targetProfileLabel: 'Вера' };
const selected = {
  sourceUuid: 'original-1',
  finalSnapshotVersion: 0,
  metadataRevision: 1,
  candidateSnapshotChecksum: 'a'.repeat(64),
};
const payload = {
  commandId: 'bind-originals',
  installationId: 'b'.repeat(64),
  deviceId: handoff,
  ...profile,
  selectorHandoffReceiptId: handoff,
  signedReturnContext: 'signed-return',
  selectionRevision: 2,
  stateRevision: 3,
  projectionRevision: 4,
  selectedFinals: [selected],
};
const receipt = {
  bindingReceiptId: owner,
  grantId: handoff,
  ...profile,
  selectedFinals: [selected],
  pendingContinuationId: handoff,
};

describe('existing FINAL binding wire contract', () => {
  it('pins the exact original descriptor on both sides and keeps private selection metadata out of receipts', () => {
    expect(hostOwnerBindPayloadValue(payload)).toEqual(payload);
    expect(hostBindingReceiptValue(receipt)).toEqual(receipt);
    for (const batch of [
      [],
      [selected, selected],
      Array.from({ length: 4 }, (_, i) => ({ ...selected, sourceUuid: String(i) })),
      [{ ...selected, name: 'Private character' }],
      [{ ...selected, finalSnapshotVersion: -1 }],
      [{ ...selected, candidateSnapshotChecksum: 'not a digest' }],
      [{ ...selected, exportBytesSha256: selected.candidateSnapshotChecksum }],
    ]) {
      expect(() => hostOwnerBindPayloadValue({ ...payload, selectedFinals: batch })).toThrow();
      expect(() => hostBindingReceiptValue({ ...receipt, selectedFinals: batch })).toThrow();
    }
    for (const field of Object.keys(payload)) {
      expect(() =>
        hostOwnerBindPayloadValue(
          Object.fromEntries(Object.entries(payload).filter(([key]) => key !== field)),
        ),
      ).toThrow();
    }
    expect(() => hostBindingReceiptValue({ ...receipt, signedReturnContext: 'private' })).toThrow();
  });

  it('requires each selected row to be offered and keeps original references out of neutral continuation choices', () => {
    const selector = {
      hostSeatView: 'BIND_SELECTOR',
      revision: 4,
      profile,
      selectorHandoffReceiptId: handoff,
      rows: [{ ...selected, name: 'Оригинал' }],
      selectedSourceUuids: [selected.sourceUuid],
    };
    expect(hostSeatViewValue(selector)).toEqual(selector);
    expect(() =>
      hostSeatViewValue({ ...selector, selectedSourceUuids: ['outside-selection'] }),
    ).toThrow();
    const choice = { ...profile, pendingContinuationId: handoff };
    const parked = { hostSeatView: 'DEFERRED', revision: 9, continuations: [choice] };
    expect(hostSeatViewValue(parked)).toEqual(parked);
    expect(() =>
      hostSeatViewValue({ ...parked, continuations: [{ ...choice, selectedFinals: [selected] }] }),
    ).toThrow();
  });
});
