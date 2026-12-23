import { describe, expect, it } from 'vitest';
import { GM_IMPORT_CHECKS } from './gm-import-report.js';
import {
  gmImportActions,
  gmImportFileRequestValue,
  gmImportProjectionValue,
  linkInput,
} from './gm-import.js';
import {
  CLAIM_IMPORT,
  importRecipientAddressValue,
  importRecipientCurrentValue,
  localImportBrowserCommand,
  localImportCommandValue,
  localImportDeliveryValue,
  localImportReceiptValue,
} from './import-recipient.js';

const campaignId = 'c0000000-0000-4000-8000-000000000001';
const contextId = 'c0000000-0000-4000-8000-000000000002';
const importId = 'c0000000-0000-4000-8000-000000000003';
const operationId = 'c0000000-0000-4000-8000-000000000004';
const campaignCharacterId = 'c0000000-0000-4000-8000-000000000005';
const revisions = { projectionRevision: 7, actorVisibilityRevision: 2, stateRevision: 4 };

describe('host import handoff isolation', () => {
  const address = {
    returnMode: 'LOCAL_HANDOFF',
    campaignId,
    claimingPlayerId: contextId,
    controllingDeviceId: importId,
    controllerSeat: operationId,
    label: 'Второй профиль',
  };
  const signed = {
    candidateId: 'c0000000-0000-4000-8000-000000000011',
    offerId: 'c0000000-0000-4000-8000-000000000012',
    offerRevision: 3,
    authorityRevision: 1,
    signature: 'A'.repeat(86) + '==',
  };
  const offer = {
    ...signed,
    name: 'Ива',
    sourceUuid: 'opaque-source',
    documentChecksum: 'e'.repeat(64),
    returnMode: 'LOCAL_HANDOFF',
    returnFormId: 'PLY-030',
    handoffIdOrNull: 'c0000000-0000-4000-8000-000000000013',
    receiptOrNull: null,
  };
  const delivery = {
    handoffId: offer.handoffIdOrNull,
    deliveryId: 'c0000000-0000-4000-8000-000000000014',
    handoffReceiptId: 'c0000000-0000-4000-8000-000000000015',
  };
  const localImport = { ...delivery, address, offer, admissionOrNull: null };
  const commandId = 'c0000000-0000-4000-8000-000000000016';
  const receipt = {
    commandId,
    receiptId: 'c0000000-0000-4000-8000-000000000017',
    revisions,
    result: { requestSha256: '6'.repeat(64) },
  };

  it('requires an exact local profile on CHR-045 and keeps remote codecs closed', () => {
    const select = (value: unknown) => linkInput('UI-CMD-IMPORT-OWNER-OFFER', value, campaignId);
    expect(select(address)).toEqual({ kind: 'OFFER', address });
    for (const invalid of [
      { ...address, technicalSessionId: commandId },
      { ...address, campaignId: commandId },
      { ...address, controllerSeat: contextId },
      { ...address, returnMode: 'REMOTE_PLAYER' },
      { ...address, label: '  ' },
    ])
      expect(() => select(invalid)).toThrow();
    expect(() => importRecipientAddressValue(address)).toThrow();
    expect(() => importRecipientCurrentValue(offer)).toThrow();
    expect(() => localImportDeliveryValue({ ...localImport, gmContext: contextId })).toThrow();
    expect(() =>
      localImportDeliveryValue({
        ...localImport,
        offer: { ...offer, returnFormId: 'APP-002' },
      }),
    ).toThrow();
  });

  it('binds NET-028 to a current curtain and omits address, source and GM data from decisions', () => {
    for (const [action, decision] of [
      ['NET-028::CTA::001', 'CLAIM'],
      ['NET-028::CTA::002', 'DECLINE'],
    ] as const) {
      const command = localImportBrowserCommand(action, commandId, revisions, { localImport });
      expect(command.workflowCommandId).toBe(CLAIM_IMPORT);
      expect(command.payload).toEqual({ ...delivery, campaignId, ...signed, decision });
      for (const tampered of [
        { address },
        { claimingPlayerId: contextId },
        { handoffReceiptId: null },
        { deliveryId: delivery.handoffId },
        { decision: 'ACCEPT' },
      ])
        expect(() =>
          localImportCommandValue({ ...command, payload: { ...command.payload, ...tampered } }),
        ).toThrow();
    }
    const renewed = { ...localImport, handoffId: campaignCharacterId };
    const retry = localImportBrowserCommand('NET-028::CTA::002', commandId, revisions, {
      localImport: renewed,
    });
    expect(retry.payload.handoffId).toBe(campaignCharacterId);
    expect(() =>
      localImportBrowserCommand('NET-027::CTA::003', commandId, revisions, { localImport }),
    ).toThrow();
  });

  it('accepts only a minimal matching receipt envelope even on replay', () => {
    const answer = {
      protocolVersion: 1,
      messageType: 'command.result',
      lifecycleState: 'COMMITTED',
      receipt,
    };
    expect(localImportReceiptValue(answer)).toEqual(receipt);
    const replay = {
      ...answer,
      messageType: 'command.replay',
      lifecycleState: 'IDEMPOTENT_REPLAY',
    };
    expect(localImportReceiptValue(replay)).toEqual(receipt);
    expect(() => localImportReceiptValue({ ...replay, messageType: 'command.result' })).toThrow();
    expect(() =>
      localImportReceiptValue({
        ...answer,
        receipt: { ...receipt, result: { ...receipt.result, offer } },
      }),
    ).toThrow();
  });
});
const context = {
  campaignId,
  contextId,
  masterAuthorityRevision: 1,
  safeBoundary: true,
  ...revisions,
};
const panel = {
  importJournalRevision: 1,
  formId: 'GM-002',
  ...context,
  campaignStatus: 'PAUSED',
  characterPanelVariant: 'EMPTY_NO_CHARACTER',
  selectedCampaignCharacterIdOrNull: null,
  selectedCharacterOrNull: null,
  characters: [{ campaignCharacterId, name: 'Ива' }],
  pendingCandidates: [],
};
const picker = {
  importJournalRevision: 2,
  formId: 'CHR-043',
  ...context,
  importId,
  ownerContext: 'GM_IMPORT_CANDIDATE',
  originFormId: 'GM-002',
  selectedCampaignCharacterIdOrNull: null,
  pickerProjectionRevision: revisions.projectionRevision,
  returnFormId: 'GM-002',
  activeLocalOwnerIdOrNull: null,
  selectedFileOrNull: null,
  reportOrNull: null,
  committedReceiptOrNull: null,
};

describe('GM import projection boundaries', () => {
  it('keeps an existing campaign character unselected until a complete selection is confirmed', () => {
    expect(gmImportProjectionValue(panel)).toEqual(panel);
    expect(() =>
      gmImportProjectionValue({ ...panel, selectedCampaignCharacterIdOrNull: campaignCharacterId }),
    ).toThrow();
    expect(() => gmImportProjectionValue({ ...panel, sceneId: 'fabricated-scene' })).toThrow();
    const selected = {
      ...panel,
      characterPanelVariant: 'SELECTED_CHARACTER',
      selectedCampaignCharacterIdOrNull: campaignCharacterId,
      selectedCharacterOrNull: {
        currentHP: 11,
        maxHP: 15,
        derivedCondition: {
          alive: true,
          conscious: true,
          stunned: false,
          bound: false,
          burning: false,
          poisoned: false,
          diseased: false,
          wounds: [],
          injuries: [],
          bleeding: [],
        },
        symbiontInstanceId: 'c0000000-0000-4000-8000-000000000006',
        currentOE: 2,
        maxOE: 6,
        groupId: 'c0000000-0000-4000-8000-000000000007',
        location: 'Мост',
        subLocationOrNull: null,
        markerRevision: 4,
        deviceId: 'c0000000-0000-4000-8000-000000000008',
        controllerSeat: 'c0000000-0000-4000-8000-000000000009',
        connectionState: 'CONNECTED',
      },
    };
    expect(gmImportProjectionValue(selected)).toEqual(selected);
    const unconscious = { ...selected.selectedCharacterOrNull.derivedCondition, conscious: false };
    const injured = {
      ...selected,
      selectedCharacterOrNull: {
        ...selected.selectedCharacterOrNull,
        derivedCondition: unconscious,
      },
    };
    expect(gmImportProjectionValue(injured)).toEqual(injured);
    expect(() => gmImportProjectionValue({ ...selected, characters: [] })).toThrow();
    expect(() =>
      gmImportProjectionValue({ ...selected, selectedCharacterOrNull: { currentHP: 11 } }),
    ).toThrow();
  });

  it('restores a committed archive source without retaining the file selection or allowing another commit', () => {
    const sourceUuid = 'archive-copy';
    const checksum = 'a'.repeat(64);
    const report = {
      validationStatus: 'COMPATIBLE',
      declaredSchemaVersion: 1,
      declaredBaselineVersion: 'sha256:' + 'b'.repeat(64),
      checksum,
      sourceUuid,
      sourceUuidCollision: false,
      checks: {
        schema: GM_IMPORT_CHECKS.schema.valid,
        baseline: GM_IMPORT_CHECKS.baseline.valid,
        checksum: GM_IMPORT_CHECKS.checksum.valid,
        provenance: GM_IMPORT_CHECKS.provenance.valid,
        sourceUuidCollision: GM_IMPORT_CHECKS.sourceUuidCollision.clear,
      },
    };
    const receipt = {
      importId,
      candidateId: 'c0000000-0000-4000-8000-000000000010',
      commandId: 'c0000000-0000-4000-8000-000000000011',
      receiptId: 'c0000000-0000-4000-8000-000000000012',
      sourceUuid,
      documentChecksum: checksum,
      status: 'PENDING_OWNER_LINK',
    };
    const restored = {
      ...picker,
      importJournalRevision: 3,
      formId: 'CHR-045',
      projectionRevision: revisions.projectionRevision + 3,
      reportOrNull: report,
      committedReceiptOrNull: receipt,
    };
    expect(gmImportActions(gmImportProjectionValue(restored))).toEqual(['CHR-045::CTA::003']);
    for (const invalid of [
      { ...panel, importJournalRevision: 0 },
      { ...panel, importJournalRevision: 8 },
      { ...picker, importJournalRevision: 1 },
      { ...restored, importJournalRevision: 2 },
      { ...restored, importJournalRevision: 9 },
      { ...restored, stateRevision: 0 },
    ])
      expect(() => gmImportProjectionValue(invalid)).toThrow();
    for (const delta of [0, 1, 2, 4])
      expect(() =>
        gmImportProjectionValue({
          ...restored,
          projectionRevision: revisions.projectionRevision + delta,
        }),
      ).toThrow();
    const first = { ...receipt, name: 'Ива' };
    const second = {
      ...first,
      candidateId: campaignCharacterId,
      commandId: contextId,
      receiptId: campaignId,
      sourceUuid: 'different-source',
      importId: operationId,
      documentChecksum: 'b'.repeat(64),
    };
    const candidates = (other: typeof second) =>
      gmImportProjectionValue({
        ...panel,
        pendingCandidates: [first, other],
      });
    expect(() => candidates(second)).not.toThrow();
    for (const key of ['candidateId', 'commandId', 'receiptId', 'sourceUuid', 'importId'] as const)
      expect(() => candidates({ ...second, [key]: first[key] })).toThrow();
    expect(() =>
      gmImportProjectionValue({
        ...restored,
        selectedFileOrNull: { name: 'stale.json', sizeBytes: 2 },
      }),
    ).toThrow();
    expect(() =>
      gmImportProjectionValue({
        ...restored,
        committedReceiptOrNull: { ...receipt, importId: operationId },
      }),
    ).toThrow();
    expect(() =>
      gmImportProjectionValue({
        ...restored,
        committedReceiptOrNull: { ...receipt, sourceUuid: 'another-copy' },
      }),
    ).toThrow();
  });

  it('requires the empty picker to retain the GM origin, return and owner boundary', () => {
    expect(gmImportActions(gmImportProjectionValue(picker))).toEqual([
      'CHR-043::CTA::001',
      'CHR-043::CTA::004',
    ]);
    expect(gmImportActions(gmImportProjectionValue({ ...picker, safeBoundary: false }))).toEqual(
      [],
    );
    for (const change of [
      { activeLocalOwnerIdOrNull: campaignCharacterId },
      { ownerContext: 'PLAYER_LOCAL' },
      { returnFormId: 'CHR-001' },
      { selectedFileOrNull: { name: 'stale.json', sizeBytes: 1 } },
      { sourceSnapshot: {} },
    ])
      expect(() => gmImportProjectionValue({ ...picker, ...change })).toThrow();
  });

  it('allows the exact bytes of an empty file and rejects noncanonical base64 and extra fields', () => {
    const file = {
      messageType: 'network.gm-import.file',
      protocolVersion: 3,
      contextId,
      campaignId,
      masterAuthorityRevision: 1,
      importId,
      operationId,
      expectedRevisions: revisions,
      fileName: 'персонаж.json',
      fileBytesBase64: '',
    };
    for (const bytes of ['', 'AA==', 'AAA=', 'AAAA', '/w==', '//8=']) {
      expect(gmImportFileRequestValue({ ...file, fileBytesBase64: bytes }).fileBytesBase64).toBe(
        bytes,
      );
    }
    for (const bytes of ['A', 'AB==', 'AAB=', 'AA=A', 'AA==\n', 'C===']) {
      expect(() => gmImportFileRequestValue({ ...file, fileBytesBase64: bytes })).toThrow();
    }
    expect(() => gmImportFileRequestValue({ ...file, activeLocalOwnerId: contextId })).toThrow();
  });
});
