import {
  setupNetworkFixture,
  registerTransportAndReview,
  hostLocalNetworkFixture,
} from '../../tests/fixtures/network-application-scenarios.js';
import { expect, it, vi } from 'vitest';
import { campaignQrPayload } from '@shared/campaign-creation.js';
import { commitFixtureFinalBinding } from '../../tests/fixtures/host-existing-final-binding.js';
import { readHostLocalOwnedCharacters } from '../persistence/host-local-seat.js';
import { loadDeviceId } from '../persistence/device-identity.js';

setupNetworkFixture('network-application-transport');
registerTransportAndReview();

it.each(['NET-003', 'CHR-027', 'NET-004', 'NET-005', 'NET-003 with two selected FINALs'] as const)(
  'reconciles an ordinary %s after a FINAL is assigned and preserves previously submitted copies',
  async (form) => {
    const retainSecond = form === 'NET-003 with two selected FINALs';
    const p = await hostLocalNetworkFixture.client(retainSecond);
    const device = loadDeviceId(p.db);
    const originals = p.runtimeForTest.listUnassignedBindingFinals();
    expect(originals).toHaveLength(retainSecond ? 2 : 1);
    const { name: _name, ...original } = originals[0]!;
    const bind = () => {
      const bound = commitFixtureFinalBinding(p.db, device, [original]);
      expect(readHostLocalOwnedCharacters(p.db, device, bound.profile.targetLocalOwnerId)).toEqual([
        original.sourceUuid,
      ]);
    };
    if (form === 'CHR-027') {
      p.final(original.sourceUuid);
      await p.nav('CHR-040::CTA::002', 'CHR-040');
      expect(p.payload()['localCharacterUuid']).toBe(original.sourceUuid);
      bind();
      await p.restart();
      expect(p.state()).toMatchObject({
        formId: 'NET-001',
        selectedCandidates: [],
        preparedBatchOrNull: null,
        selectedCampaignIdOrNull: null,
        requestedControllerSeatOrNull: null,
      });
      expect(p.payload()).toMatchObject({
        activeRole: 'PLAYER',
        connectionState: 'NO_TECHNICAL_SESSION',
      });
      expect(JSON.stringify(p.sent)).not.toContain(original.sourceUuid);
      return;
    }
    const h = await hostLocalNetworkFixture.host();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    const selectedCandidates = originals.map(({ name: _label, ...ref }) => ({
      ...ref,
      requestedControllerSeat: p.state().tabId,
    }));
    await p.replace('SELECTION', { selectedCandidates });
    expect(p.state().selectedCandidates).toEqual(selectedCandidates);
    if (form === 'NET-003' || retainSecond) {
      bind();
    } else {
      await p.nav('NET-003::CTA::001');
      const batch = p.state().preparedBatchOrNull!;
      const submit = () =>
        p.command('UI-CMD-DEVICE-REQUEST-SUBMIT', {
          requestId: batch.requestId,
          technicalSessionId: batch.technicalSessionId,
          connectionRevision: batch.connectionRevision,
          selectedCandidates,
        });
      if (form === 'NET-004') {
        const peer = p.peerForTest;
        const refresh = peer.refreshAdmissionCapacity.bind(peer);
        const midSubmit = vi
          .spyOn(peer, 'refreshAdmissionCapacity')
          .mockImplementationOnce(async (...args) => {
            const response = await refresh(...args);
            bind();
            return response;
          });
        try {
          const issued = await submit();
          expect(midSubmit).toHaveBeenCalledOnce();
          expect(p.sent).toContainEqual(
            expect.objectContaining({
              messageType: 'command.refusal',
              commandId: issued.commandId,
            }),
          );
          expect(
            p.db
              .prepare('SELECT 1 FROM local_network_outbox WHERE command_id=?')
              .get(issued.commandId),
          ).toBeUndefined();
          expect(
            h.db.prepare("SELECT 1 FROM hosted_network_command WHERE operation='SUBMIT'").get(),
          ).toBeUndefined();
        } finally {
          midSubmit.mockRestore();
        }
      } else {
        const issued = await submit();
        const result = p.sent.find((m) => m.messageType === 'command.result');
        if (!result || result.messageType !== 'command.result')
          throw new Error('Missing SUBMIT receipt');
        bind();
        await p.restart([issued.commandId]);
        expect(p.sent).toContainEqual(
          expect.objectContaining({ messageType: 'command.replay', receipt: result.receipt }),
        );
        expect(p.state().formId).toBe('NET-005');
        expect(p.state().requestOrNull?.requestId).toBe(batch.requestId);
        expect(p.state().preparedBatchOrNull?.batchSha256).toBe(batch.batchSha256);
        return;
      }
    }
    await p.restart();
    const retained = selectedCandidates.slice(1);
    expect(p.state()).toMatchObject({
      formId: 'NET-003',
      selectedCandidates: retained,
      preparedBatchOrNull: null,
    });
    expect(p.payload()['selectedCandidates']).toEqual(retained);
    const eligible = p.payload()['eligibleFinalCandidates'];
    expect(eligible).toHaveLength(retained.length);
    expect(eligible).toMatchObject(retained);
    expect(JSON.stringify(p.sent)).not.toContain(original.sourceUuid);
    await p.replace('SELECTION', { selectedCandidates });
    expect(p.sent).toContainEqual(
      expect.objectContaining({ messageType: 'network.draft.refusal' }),
    );
    expect(p.state().selectedCandidates).toEqual(retained);
    if (retainSecond) {
      const reconciled = p.state();
      await p.restart();
      expect(p.state()).toEqual(reconciled);
      expect(p.payload()['selectedCandidates']).toEqual(retained);
      expect(JSON.stringify(p.sent)).not.toContain(original.sourceUuid);
    }
  },
);
