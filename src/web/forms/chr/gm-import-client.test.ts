import { describe, expect, it } from 'vitest';
import { GM_IMPORT_CHECKS } from '@shared/gm-import-report.js';
import { GM_LINK_COMMANDS, gmImportActions, gmImportProjectionValue } from '@shared/gm-import.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import type { CommandReceipt, JsonObject, RevisionVector } from '@shared/wire-protocol.js';
import type { FormActionIntentV2Message } from '@shared/wire-v2-protocol.js';
import type { ConfirmedProjectionSnapshot } from '../../ws-client.js';
import {
  GM_IMPORT_COMMAND,
  gmImportCommitRequest,
  gmImportCommitObservation,
  gmImportDestinationMatches,
  gmImportNavigationMatches,
  gmImportPeerCommit,
  gmImportPeerNavigation,
  gmImportReadAdvanced,
  gmImportReceiptMatches,
  gmImportRefreshMatches,
  gmImportResumeProof,
  linkRequest,
  linkDestinationMatches,
} from './gm-import-client.js';

const uuid = (suffix: number) => '7d948223-4caa-4825-8454-' + String(suffix).padStart(12, '0');
const revisions = { stateRevision: 4, projectionRevision: 18, actorVisibilityRevision: 3 };
const p = {
  contextId: uuid(1),
  campaignId: uuid(2),
  masterAuthorityRevision: 5,
  safeBoundary: true,
  importId: uuid(3),
  ownerContext: 'GM_IMPORT_CANDIDATE',
  originFormId: 'GM-002',
  returnFormId: 'GM-002',
  selectedCampaignCharacterIdOrNull: null,
  activeLocalOwnerIdOrNull: null,
  selectedFileOrNull: { name: 'character.json', sizeBytes: 379 },
  committedReceiptOrNull: null,
};
const checksum = '1'.repeat(64),
  sourceUuid = 'archive-copy';
const report = {
  validationStatus: 'COMPATIBLE',
  declaredSchemaVersion: 1,
  declaredBaselineVersion: 'sha256:' + checksum,
  checksum,
  sourceUuid,
  sourceUuidCollision: false,
  checks: {
    schema: { ...GM_IMPORT_CHECKS.schema.valid },
    baseline: { ...GM_IMPORT_CHECKS.baseline.valid },
    checksum: { ...GM_IMPORT_CHECKS.checksum.valid },
    provenance: { ...GM_IMPORT_CHECKS.provenance.valid },
    sourceUuidCollision: { ...GM_IMPORT_CHECKS.sourceUuidCollision.clear },
  },
};
const result = {
  importId: p.importId,
  candidateId: uuid(4),
  commandId: uuid(5),
  receiptId: uuid(6),
  sourceUuid,
  documentChecksum: checksum,
  status: 'PENDING_OWNER_LINK',
};
const receipt: CommandReceipt = {
  commandId: result.commandId,
  receiptId: result.receiptId,
  revisions: { ...revisions, stateRevision: 5, projectionRevision: 19 },
  result,
};
function view(
  formId: 'CHR-043' | 'CHR-044' | 'CHR-045',
  vector: RevisionVector = revisions,
  fields: JsonObject = {},
): ConfirmedProjectionSnapshot {
  return {
    formId,
    projection: {
      ...p,
      formId,
      importJournalRevision: fields['committedReceiptOrNull'] ? 3 : 2,
      ...vector,
      pickerProjectionRevision:
        formId === 'CHR-043'
          ? vector.projectionRevision
          : vector.projectionRevision -
            (formId === 'CHR-044' ? 1 : fields['committedReceiptOrNull'] ? 3 : 2),
      reportOrNull: formId === 'CHR-043' ? null : report,
      selectedFileOrNull: formId === 'CHR-043' ? null : p.selectedFileOrNull,
      ...fields,
    },
    revisions: vector,
    availableActionKeys:
      formId === 'CHR-045'
        ? ['CHR-045::CTA::004']
        : formId === 'CHR-044'
          ? ['CHR-044::CTA::001', 'CHR-044::CTA::002']
          : ['CHR-043::CTA::001', 'CHR-043::CTA::004'],
    executableWorkflowCommandIds: [GM_IMPORT_COMMAND],
    layers: [],
    path: '/characters/import',
  };
}

describe('GM character import browser confirmation', () => {
  it('binds owner commands to the exact device and seat, including a lost reply after another GM tab returned', () => {
    const host = { ownerDeviceId: uuid(20), keyFingerprintSha256: '2'.repeat(64) };
    const source = { ownerDeviceId: uuid(21), keyFingerprintSha256: '3'.repeat(64) };
    const address = {
      campaignId: p.campaignId,
      technicalSessionId: uuid(22),
      claimingPlayerId: uuid(23),
      controllingDeviceId: uuid(24),
      controllerSeat: uuid(25),
      registrationRevision: 1,
      label: 'Ива',
    };
    const link = {
      status: 'WAITING',
      sourceKind: 'LOCAL_FINAL',
      host,
      source: null,
      challengeId: null,
      verified: false,
      offer: null,
      recipients: [],
    };
    const key = 'CHR-045::CTA::008';
    const offer = 'CHR-045::CTA::005';
    const step = (
      revision: number,
      fields: JsonObject,
      action: typeof key | typeof offer = key,
    ): ConfirmedProjectionSnapshot => ({
      ...view(
        'CHR-045',
        { ...revisions, stateRevision: 5 + revision, projectionRevision: 19 + revision },
        {
          selectedFileOrNull: null,
          committedReceiptOrNull: result,
          pickerProjectionRevision: 16,
          ownerLink: { ...link, revision, ...fields },
        },
      ),
      availableActionKeys: [action],
      executableWorkflowCommandIds: [GM_LINK_COMMANDS[action]],
    });
    const acknowledgement = (
      request: ReturnType<typeof linkRequest>,
      revision: number,
    ): CommandReceipt => ({
      commandId: request.commandId,
      receiptId: uuid(30 + revision),
      revisions: { ...revisions, stateRevision: 5 + revision, projectionRevision: 19 + revision },
      result: {
        workflowCommandId: request.workflowCommandId,
        candidateId: result.candidateId,
        linkRevision: revision,
        campaignId: p.campaignId,
        masterAuthorityRevision: p.masterAuthorityRevision,
        requestSha256: reconnectFingerprint(request),
      },
    });
    const initial = step(0, {});
    const ask = linkRequest(initial, key, source, uuid(26));
    const ack = acknowledgement(ask, 1);
    const challenge = { source, challengeId: uuid(27) };
    expect(linkDestinationMatches(step(1, challenge), initial, ack, false, ask)).toBe(true);
    // Another tab returned to GM-002 and restored this exact signed candidate.
    const recorded = step(1, challenge);
    if (recorded.formId !== 'CHR-045') throw new Error('Expected the committed import');
    const reopened = {
      ...recorded,
      revisions: { ...recorded.revisions, projectionRevision: 22 },
      projection: {
        ...recorded.projection,
        importJournalRevision: 5,
        pickerProjectionRevision: 18,
        projectionRevision: 22,
      },
    };
    expect(linkDestinationMatches(reopened, initial, ack, true, ask)).toBe(true);
    expect(linkDestinationMatches(reopened, initial, ack, false, ask)).toBe(false);
    const mismatches: JsonObject[] = [
      { importJournalRevision: 4 },
      { pickerProjectionRevision: 17 },
      { masterAuthorityRevision: 6 },
      { committedReceiptOrNull: { ...result, receiptId: uuid(49) } },
      { reportOrNull: { ...report, sourceUuid: 'changed-copy' } },
    ];
    for (const mismatch of mismatches) {
      const altered = { ...reopened, projection: { ...reopened.projection, ...mismatch } };
      expect(linkDestinationMatches(altered, initial, ack, true, ask)).toBe(false);
    }
    expect(
      linkDestinationMatches(step(1, { ...challenge, source: host }), initial, ack, false, ask),
    ).toBe(false);
    const verified = { ...challenge, verified: true };
    const archive = { sourceKind: 'COMPLETED_CAMPAIGN_COPY' };
    const waiting = step(0, archive);
    const pending = step(1, { ...archive, ...challenge });
    const archiveRequest = linkRequest(waiting, key, source, uuid(40));
    const archiveReceipt = acknowledgement(archiveRequest, 1);
    for (const snapshot of [waiting, pending]) {
      expect(gmImportActions(gmImportProjectionValue(snapshot.projection))).toEqual([
        'CHR-045::CTA::003',
        key,
        'CHR-045::CTA::007',
      ]);
    }
    expect(linkDestinationMatches(pending, waiting, archiveReceipt, false, archiveRequest)).toBe(
      true,
    );
    expect(linkDestinationMatches(recorded, waiting, archiveReceipt, false, archiveRequest)).toBe(
      false,
    );
    expect(() =>
      gmImportProjectionValue(
        step(1, { ...archive, ...challenge, recipients: [address] }).projection,
      ),
    ).toThrow();
    const approved = step(2, { ...archive, ...verified, recipients: [address] }, offer);
    expect(gmImportActions(gmImportProjectionValue(approved.projection))).toEqual([
      'CHR-045::CTA::003',
      offer,
    ]);
    const ready = step(2, { ...verified, recipients: [address] }, offer);
    const send = linkRequest(ready, offer, address, uuid(28));
    const sent = acknowledgement(send, 3);
    const offered = (seat: string) =>
      step(3, {
        ...verified,
        status: 'OFFERED',
        offer: {
          offerId: uuid(29),
          offerRevision: 3,
          address: { ...address, controllerSeat: seat },
        },
      });
    expect(linkDestinationMatches(offered(address.controllerSeat), ready, sent, false, send)).toBe(
      true,
    );
    expect(linkDestinationMatches(offered(uuid(39)), ready, sent, false, send)).toBe(false);
    const panel = (candidateRevision: number): ConfirmedProjectionSnapshot => {
      const current = {
        ...revisions,
        stateRevision: 4 + candidateRevision,
        projectionRevision: 18 + candidateRevision,
      };
      return {
        ...initial,
        formId: 'GM-002',
        revisions: current,
        projection: {
          formId: 'GM-002',
          ...current,
          importJournalRevision: 4,
          contextId: p.contextId,
          campaignId: p.campaignId,
          masterAuthorityRevision: p.masterAuthorityRevision,
          safeBoundary: true,
          pendingCandidates: [{ ...result, name: 'Ива' }],
          candidateRevision,
          completedCandidates: [],
          characters: [],
          campaignStatus: 'PAUSED',
          characterPanelVariant: 'EMPTY_NO_CHARACTER',
          selectedCampaignCharacterIdOrNull: null,
          selectedCharacterOrNull: null,
        },
      };
    };
    expect(panel(1).revisions).toEqual(initial.revisions);
    expect(linkDestinationMatches(panel(1), initial, ack, true, ask)).toBe(true);
    expect(linkDestinationMatches(panel(0), initial, ack, true, ask)).toBe(false);
    expect(linkDestinationMatches(panel(1), initial, ack, false, ask)).toBe(false);
    expect(
      linkDestinationMatches(panel(1), initial, { ...ack, commandId: uuid(35) }, true, ask),
    ).toBe(false);
  });

  it('accepts a peer replay when the parent advanced by the cost of a reselection', () => {
    const source = view('CHR-045', revisions, { pickerProjectionRevision: 14 });
    const request = gmImportCommitRequest(source, uuid(26));
    const peer = view('CHR-045', receipt.revisions, {
      pickerProjectionRevision: 16,
      selectedFileOrNull: null,
      committedReceiptOrNull: result,
    });
    expect(gmImportReceiptMatches(receipt, request, source, 'command.replay')).toBe(true);
    expect(gmImportCommitObservation(source, request, peer)?.originalCommandId).toBe(
      result.commandId,
    );
    expect(gmImportDestinationMatches(source, peer, receipt, request.commandId)).toBe(true);
    expect(gmImportDestinationMatches(source, peer, receipt, result.commandId)).toBe(false);
    const stale = view(
      'CHR-045',
      { ...receipt.revisions, projectionRevision: 17 },
      {
        pickerProjectionRevision: 14,
        selectedFileOrNull: null,
        committedReceiptOrNull: result,
      },
    );
    expect(gmImportCommitObservation(source, request, stale)).toBeNull();
    expect(gmImportDestinationMatches(source, stale, receipt, request.commandId)).toBe(false);
  });
  it.each([
    [4, 2],
    [2, 4],
    [4, 4],
  ])('normalizes %i local reads and %i peer reads to the same signed picker', (local, peer) => {
    const pickerProjectionRevision = 14;
    const preview = view(
      'CHR-045',
      { ...revisions, projectionRevision: pickerProjectionRevision + local },
      { pickerProjectionRevision },
    );
    const committed = view(
      'CHR-045',
      {
        ...revisions,
        stateRevision: 5,
        projectionRevision: pickerProjectionRevision + peer + 1,
      },
      { pickerProjectionRevision, selectedFileOrNull: null, committedReceiptOrNull: result },
    );
    const record = { ...receipt, revisions: committed.revisions };
    expect(gmImportPeerCommit(preview, committed)).toBe(true);
    expect(gmImportResumeProof(preview, true)(committed)).toBe(true);
    expect(gmImportResumeProof(preview)(committed)).toBe(false);
    expect(gmImportDestinationMatches(preview, committed, record)).toBe(local === peer);
    const returned = (delta: number, hasCandidate = true): ConfirmedProjectionSnapshot => {
      const current = { ...revisions, projectionRevision: pickerProjectionRevision + 2 + delta };
      return {
        ...preview,
        formId: 'GM-002',
        availableActionKeys: ['GM-002::CTA::005', 'GM-002::CTA::006'],
        revisions: current,
        projection: {
          formId: 'GM-002',
          importJournalRevision: hasCandidate ? 4 : 3,
          contextId: p.contextId,
          campaignId: p.campaignId,
          masterAuthorityRevision: p.masterAuthorityRevision,
          safeBoundary: true,
          ...current,
          pendingCandidates: hasCandidate ? [{ ...result, name: 'Ива' }] : [],
          characters: [],
          campaignStatus: 'PAUSED',
          characterPanelVariant: 'EMPTY_NO_CHARACTER',
          selectedCampaignCharacterIdOrNull: null,
          selectedCharacterOrNull: null,
        },
      };
    };
    const resume = gmImportResumeProof(committed);
    const picker = view('CHR-043', revisions, { pickerProjectionRevision });
    const cancel: FormActionIntentV2Message = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: uuid(20),
      sourceFormId: 'CHR-043',
      actionKey: 'CHR-043::CTA::004',
      expectedProjectionRevision: revisions.projectionRevision,
    };
    const cancelled = (delta: number) => returned(delta, false);
    expect(gmImportNavigationMatches(picker, cancelled(-1), cancel)).toBe(true);
    expect(gmImportNavigationMatches(picker, cancelled(-2), cancel)).toBe(false);
    expect(gmImportNavigationMatches(picker, returned(0), cancel)).toBe(false);
    const blank = gmImportResumeProof(picker, true);
    expect(blank(cancelled(-1))).toBe(true);
    expect(blank(cancelled(-2))).toBe(false);
    expect(blank(committed)).toBe(true);
    expect(blank(returned(0))).toBe(true);
    expect(gmImportResumeProof(picker)(committed)).toBe(false);
    expect(gmImportResumeProof(picker)(cancelled(-1))).toBe(false);
    expect(gmImportResumeProof(preview, true)(cancelled(-1))).toBe(true);
    expect(gmImportResumeProof(committed, true)(cancelled(-1))).toBe(false);
    const nextPicker = view(
      'CHR-043',
      { ...revisions, projectionRevision: pickerProjectionRevision + 2 },
      { importId: uuid(23), importJournalRevision: 4 },
    );
    expect(gmImportResumeProof(cancelled(-1), true)(nextPicker)).toBe(true);
    expect(gmImportResumeProof(cancelled(-1))(nextPicker)).toBe(false);
    const empty = cancelled(-1);
    const change = (
      snapshot: ConfirmedProjectionSnapshot,
      fields: JsonObject,
    ): ConfirmedProjectionSnapshot => {
      const { formId } = snapshot;
      if (
        formId !== 'GM-001' &&
        formId !== 'GM-002' &&
        formId !== 'CHR-043' &&
        formId !== 'CHR-045'
      )
        throw Error('Expected a GM import navigation fixture');
      return { ...snapshot, formId, projection: { ...snapshot.projection, ...fields } };
    };
    const lobby: ConfirmedProjectionSnapshot = {
      ...empty,
      formId: 'GM-001',
      projection: {
        contextId: p.contextId,
        campaignId: p.campaignId,
        masterAuthorityRevision: p.masterAuthorityRevision,
        gmImportAvailable: true,
      },
      revisions: { ...revisions, projectionRevision: pickerProjectionRevision - 2 },
    };
    expect(gmImportPeerNavigation(empty, lobby)).toBe(true);
    expect(gmImportPeerNavigation(lobby, empty)).toBe(true);
    expect(gmImportResumeProof(empty, true)(lobby)).toBe(true);
    expect(gmImportResumeProof(empty)(lobby)).toBe(false);
    expect(gmImportPeerNavigation(empty, nextPicker)).toBe(true);
    expect(gmImportPeerNavigation(nextPicker, empty)).toBe(false);
    expect(gmImportPeerNavigation(empty, preview)).toBe(false);
    expect(gmImportPeerNavigation(empty, change(nextPicker, { importJournalRevision: 3 }))).toBe(
      false,
    );
    expect(gmImportPeerNavigation(empty, change(nextPicker, { importJournalRevision: 5 }))).toBe(
      false,
    );
    expect(
      gmImportPeerNavigation(
        empty,
        change(nextPicker, { pickerProjectionRevision: pickerProjectionRevision }),
      ),
    ).toBe(false);
    expect(blank(change(returned(0), { pendingCandidates: [] }))).toBe(false);
    expect(() => blank(change(committed, { importId: uuid(21) }))).toThrow();
    expect(
      blank(
        change(committed, {
          importId: uuid(21),
          committedReceiptOrNull: { ...result, importId: uuid(21) },
        }),
      ),
    ).toBe(false);
    expect(blank(change(committed, { importJournalRevision: 4 }))).toBe(false);
    expect(gmImportPeerNavigation(empty, change(lobby, { gmImportAvailable: false }))).toBe(false);
    expect(
      gmImportPeerNavigation(empty, {
        ...lobby,
        revisions: { ...lobby.revisions, projectionRevision: pickerProjectionRevision - 3 },
      }),
    ).toBe(false);
    for (const other of [
      { contextId: uuid(22) },
      { campaignId: uuid(22) },
      { masterAuthorityRevision: 6 },
    ]) {
      expect(gmImportPeerNavigation(empty, change(lobby, other))).toBe(false);
      expect(gmImportPeerNavigation(lobby, change(empty, other))).toBe(false);
      expect(gmImportPeerNavigation(empty, change(nextPicker, other))).toBe(false);
      expect(blank(change(committed, other))).toBe(false);
      expect(blank(change(empty, other))).toBe(false);
    }
    for (const delta of [-1, 0, 1]) {
      expect(resume(returned(delta))).toBe(delta >= 0);
      expect(gmImportPeerCommit(preview, returned(delta))).toBe(delta >= 0);
      expect(gmImportPeerCommit(committed, returned(delta))).toBe(delta >= 0);
    }
    const selected = view('CHR-045', committed.revisions, {
      pickerProjectionRevision,
      selectedFileOrNull: null,
      committedReceiptOrNull: result,
      selectedCampaignCharacterIdOrNull: uuid(20),
    });
    expect(gmImportPeerCommit(selected, returned(0))).toBe(false);
    expect(gmImportResumeProof(selected)(returned(0))).toBe(false);
    const other = view('CHR-045', preview.revisions, {
      pickerProjectionRevision,
      reportOrNull: { ...report, checksum: 'f'.repeat(64) },
    });
    expect(gmImportPeerCommit(other, committed)).toBe(false);
    expect(gmImportPeerCommit(other, returned(0))).toBe(false);
  });
  it('binds the commit and destination to one exact receipt, document, authority and revision vector', () => {
    const source = view('CHR-045'),
      request = gmImportCommitRequest(source, result.commandId);
    expect(request.payload).toEqual({
      contextId: p.contextId,
      campaignId: p.campaignId,
      masterAuthorityRevision: p.masterAuthorityRevision,
      importId: p.importId,
      fileChecksum: checksum,
    });
    expect(gmImportReceiptMatches(receipt, request, source)).toBe(true);
    expect(gmImportReceiptMatches({ ...receipt, receiptId: uuid(7) }, request, source)).toBe(false);
    expect(gmImportReceiptMatches({ ...receipt, revisions }, request, source)).toBe(false);
    expect(() =>
      gmImportReceiptMatches(
        { ...receipt, result: { ...result, sourceUuid: 'other' } },
        request,
        source,
      ),
    ).toThrow();
    const committed = (extra: JsonObject = {}, vector: RevisionVector = receipt.revisions) =>
      view('CHR-045', vector, {
        selectedFileOrNull: null,
        committedReceiptOrNull: result,
        ...extra,
      });
    expect(gmImportDestinationMatches(source, committed(), receipt)).toBe(true);
    // External player requests advance the live parent after this immutable receipt was produced.
    const later = { stateRevision: 6, projectionRevision: 20, actorVisibilityRevision: 3 };
    expect(gmImportDestinationMatches(source, committed({}, later), receipt)).toBe(true);
    expect(
      gmImportDestinationMatches(
        source,
        committed({}, { ...later, projectionRevision: 18 }),
        receipt,
      ),
    ).toBe(false);
    const restore = gmImportResumeProof(committed());
    expect(restore(committed({}, later))).toBe(true);
    expect(restore(committed({}, { ...later, actorVisibilityRevision: 2 }))).toBe(false);
    expect(
      gmImportDestinationMatches(
        source,
        committed({ selectedFileOrNull: p.selectedFileOrNull }),
        receipt,
      ),
    ).toBe(false);
    expect(
      gmImportDestinationMatches(source, committed({ masterAuthorityRevision: 6 }), receipt),
    ).toBe(false);
    expect(
      gmImportDestinationMatches(
        source,
        committed({ committedReceiptOrNull: { ...result, candidateId: uuid(7) } }),
        receipt,
      ),
    ).toBe(false);
  });
  it('correlates a review transition with the next read revision and the same selected file', () => {
    const source = view('CHR-044');
    const action: FormActionIntentV2Message = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: uuid(8),
      sourceFormId: 'CHR-044',
      actionKey: 'CHR-044::CTA::001',
      expectedProjectionRevision: 18,
    };
    const next = (fields: JsonObject = {}) =>
      view('CHR-045', { ...revisions, projectionRevision: 19 }, fields);
    expect(gmImportNavigationMatches(source, next(), action)).toBe(true);
    expect(gmImportNavigationMatches(source, view('CHR-045'), action)).toBe(false);
    expect(
      gmImportNavigationMatches(
        source,
        next({ selectedFileOrNull: { name: 'other', sizeBytes: 379 } }),
        action,
      ),
    ).toBe(false);
    expect(gmImportNavigationMatches(source, next({ importId: uuid(7) }), action)).toBe(false);
    expect(gmImportReadAdvanced(source, view('CHR-045', { ...receipt.revisions }))).toBe(false);
    expect(
      gmImportRefreshMatches(source, view('CHR-044', { ...revisions, projectionRevision: 19 })),
    ).toBe(true);
    expect(
      gmImportRefreshMatches(
        source,
        view('CHR-044', revisions, { reportOrNull: { ...report, sourceUuid: 'other' } }),
      ),
    ).toBe(false);
  });
  it('recovers the signed durable picker after a refused or absent precommit, and pins an already committed receipt', () => {
    const before = gmImportResumeProof(
      view('CHR-045', revisions, { pickerProjectionRevision: 14 }),
    );
    const picker = (fields: JsonObject = {}) =>
      view('CHR-043', { ...revisions, projectionRevision: 14 }, fields);
    expect(before(picker())).toBe(true);
    for (const other of [
      { campaignId: uuid(8) },
      { contextId: uuid(8) },
      { importId: uuid(8) },
      { masterAuthorityRevision: 6 },
    ])
      expect(before(picker(other))).toBe(false);
    expect(
      before(
        view('CHR-045', receipt.revisions, {
          selectedFileOrNull: null,
          committedReceiptOrNull: result,
        }),
      ),
    ).toBe(false);
    const committed = view('CHR-045', receipt.revisions, {
      selectedFileOrNull: null,
      committedReceiptOrNull: result,
    });
    const after = gmImportResumeProof(committed);
    expect(after(committed)).toBe(true);
    expect(after(picker())).toBe(false);
    expect(
      after(
        view('CHR-045', receipt.revisions, {
          committedReceiptOrNull: { ...result, receiptId: uuid(8) },
          selectedFileOrNull: null,
        }),
      ),
    ).toBe(false);
  });
});
