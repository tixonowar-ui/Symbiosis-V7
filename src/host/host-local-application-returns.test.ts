import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hostLocalNetworkFixture as net,
  setupNetworkFixture,
} from '../../tests/fixtures/network-application-scenarios.js';
import { createHostLocalRequestSite } from '../../tests/fixtures/host-local-request-site.js';
import {
  readOwnedLocalNetworkTab,
  readLocalNetworkTabClosure,
} from '../persistence/network-local-tab.js';
import {
  beginHostLocalSeatHandoff,
  readHostLocalScopeOwner,
  readHostLocalCharacterOwner,
  readHostLocalTerminalApplicants,
} from '../persistence/host-local-seat.js';
import { openPersistenceDatabase } from '../persistence/database.js';
import { readHostLocalTerminalApplicant } from '../persistence/host-local-seat.js';
import { readHostLocalRoster } from '../persistence/local-seat-roster.js';
import { readCampaignCreationCursor } from '../persistence/campaign-creation.js';
import { fenceReplicaFailure } from '../persistence/replica-storage-witness.js';
import { readLocalNetworkRequestDeliverySnapshot } from '../persistence/network-local-application.js';
import { campaignLobbyPlayerProjectionValue } from '../shared/campaign-lobby-presentation.js';
import { hostAdmittedCopyProjectionValue } from '../shared/host-admitted-copy.js';
import { HOST_SEAT_ACK } from '../shared/host-seat.js';
import type { CommandReceipt } from '../shared/wire-protocol.js';
import {
  commitLocalLobbyEvent,
  localLobbyState,
  prepareLocalAdmissionDecision,
  readLocalAdmission,
} from '../persistence/local-campaign-admission.js';

setupNetworkFixture('host-local-application-returns');

describe.each([
  'PENDING',
  'CANCELLED',
  'PRELIMINARY_REJECTED',
  'FINAL_REJECTED',
  'FROZEN_ADMISSION',
  'FROZEN_READY',
  'MIXED_START',
] as const)('host-local addressed return after %s', (status) => {
  let site: Awaited<ReturnType<typeof createHostLocalRequestSite>>;
  const mixed =
    status === 'MIXED_START' || status === 'FROZEN_ADMISSION' || status === 'FROZEN_READY';
  beforeEach(async () => {
    site = await createHostLocalRequestSite(mixed ? 2 : 1);
  }, 60_000);
  if (status === 'FINAL_REJECTED' || mixed) {
    net.reviewSubmitted(status === 'FINAL_REJECTED' ? 'REJECT' : 'MIXED', () => ({
      h: site.h,
      p: site.p,
      requestId: site.batch.requestId,
    }));
  }
  if (status === 'FINAL_REJECTED') {
    describe('archived refusal while another peer is uploading', () => {
      let key: string, control: ReturnType<typeof site.coordinator>;
      beforeEach(async () => {
        control = site.coordinator();
        const owner = site.addressApplicant();
        await control.resume(owner.key);
        await control.navigate('NET-007', 'NET-007::CTA::005');
        await control.acceptGmReturn();
        await control.selectApplicant(site.batch.requestId);
        key = (await control.acceptHandoff('CANDIDATE')).key;
      }, 60_000);
      it('restores the signed return action on the same archived delivery when the staged peer releases it', async () => {
        const { h, p, origin, device, networkScopeId } = site;
        const { peer } = await net.stageDeviceRequest(h);
        try {
          const busy = await control.resume(key);
          expect(busy.presentation.base.availableActionKeys).toEqual([]);
          expect(busy.presentation.base.roleFilteredPayload['result']).toBe('GM_REJECTED');
          expect(readOwnedLocalNetworkTab(p.db, device, networkScopeId)).toBeNull();
          peer.close();
          await expect
            .poll(() => control.view().presentation.assignment.reason, { timeout: 20_000 })
            .toBe('HOST_SYSTEM_EVENT');
          const safe = control.view();
          expect(safe.presentation.base.availableActionKeys).toEqual(['NET-007::CTA::005']);
          expect(safe.presentation.base.roleFilteredPayload).toEqual(
            busy.presentation.base.roleFilteredPayload,
          );
          expect(safe.presentation.layers).toEqual(busy.presentation.layers);
          expect(safe.revisions).toEqual(busy.revisions);
          expect(safe.presentation.assignment.correlationId).toMatch(
            /^network-owner-view:[a-f0-9]{64}$/u,
          );
          await control.navigate('NET-007', 'NET-007::CTA::005');
          expect((await control.acceptGmReturn()).snapshot.presentation.base.formId).toBe(
            'NET-017',
          );
          expect(readOwnedLocalNetworkTab(p.db, device, networkScopeId)).toBeNull();
          expect(readHostLocalRoster(p.db, device, origin.campaignId)).toEqual([]);
        } finally {
          peer.close();
        }
      }, 60_000);
    });
    it('invalidates a verified archived result on a second connection write or rolled-back local write', async () => {
      const { p, batch, profile, origin, device } = site;
      const control = site.coordinator(),
        owner = site.addressApplicant();
      await control.resume(owner.key);
      await control.navigate('NET-007', 'NET-007::CTA::005');
      await control.acceptGmReturn();
      const archived = (db = p.db) =>
        readHostLocalTerminalApplicant(
          db,
          device,
          profile.targetLocalOwnerId,
          origin.campaignId,
          batch.requestId,
        );
      const verified = archived()!;
      const id = verified.admission.record.submitCommandId;
      expect(
        Reflect.set(verified.target.profile, 'targetProfileLabel', 'modified read result'),
      ).toBe(true);
      expect(archived()?.target.profile.targetProfileLabel).toBe(profile.targetProfileLabel);
      const other = openPersistenceDatabase(p.path);
      try {
        const checksum = other
          .prepare<[string], { record_sha256: string }>(
            'SELECT record_sha256 FROM local_network_outbox WHERE command_id=?',
          )
          .get(id)!.record_sha256;
        const sql = 'UPDATE local_network_outbox SET record_sha256=? WHERE command_id=?';
        other.prepare(sql).run('0'.repeat(64), id);
        expect(() => archived()).toThrow(expect.objectContaining({ code: 'CORRUPT_STORAGE' }));
        other.prepare(sql).run(checksum, id);
        expect(archived()?.admission.record.publication.gmDecision.decision).toBe('REJECT');
        expect(() =>
          p.db.transaction(() => {
            p.db.prepare(sql).run('f'.repeat(64), id);
            return archived();
          })(),
        ).toThrow(expect.objectContaining({ code: 'CORRUPT_STORAGE' }));
        expect(archived()?.target).toEqual(archived(other)?.target);
      } finally {
        other.close();
      }
    }, 30_000);
  }
  if (status === 'FROZEN_ADMISSION') {
    it('keeps sibling tabs absent when the campaign freezes before or during preparation', async () => {
      const { command } = await site.openPublicationDecision('ACCEPT');
      const { p, batch, origin } = site;
      const allocate = vi.fn(() => randomUUID());
      allocate.mockImplementationOnce(() => {
        fenceReplicaFailure(p.db, origin.campaignId);
        return randomUUID();
      });
      const before = p.db.serialize();
      const prepare = () =>
        prepareLocalAdmissionDecision(
          p.db,
          p.scope(),
          {
            requestId: batch.requestId,
            commandId: command.commandId,
            expectedCampaignRevision: Number(command.payload.expectedCampaignRevision),
            decision: 'ACCEPT',
          },
          allocate,
          () => undefined,
        );
      expect(prepare).toThrow('UNAVAILABLE');
      expect(allocate).toHaveBeenCalled();
      expect(p.db.serialize().equals(before)).toBe(true);
      allocate.mockClear();
      expect(prepare).toThrow('UNAVAILABLE');
      expect(allocate).not.toHaveBeenCalled();
      expect(p.db.serialize().equals(before)).toBe(true);
    }, 30_000);
    return;
  }
  if (!mixed) {
    it('restores the exact submitted owner then hands the existing request back to NET-017 without creating a seat', async () => {
      const { h, p, gm, origin, batch, profile } = site;
      if (status === 'PRELIMINARY_REJECTED') net.gmDecision(h, batch.requestId, true);
      const active = site.addressApplicant(),
        control = site.coordinator();
      let snapshot = await control.resume(active.key);
      expect(snapshot.presentation.base.formId).toBe(
        status === 'FINAL_REJECTED' ? 'NET-007' : 'NET-005',
      );
      const details = snapshot.presentation.base.roleFilteredPayload;
      if (status === 'FINAL_REJECTED')
        expect(details['gmReasonOrNull']).toBe('Нужно другое снаряжение');
      else
        expect(details['requestStatus']).toBe(
          status === 'PRELIMINARY_REJECTED' ? 'REJECTED' : 'PENDING',
        );
      expect(gm.runtime.hostSeatApplicant(origin, batch.requestId)).toMatchObject({
        requestId: batch.requestId,
        technicalSessionId: batch.technicalSessionId,
        submitReceiptId: p.state().requestOrNull!.submitReceiptId,
      });
      if (status === 'CANCELLED') {
        const request = p.state().requestOrNull!;
        await p.replace('CANCEL_REASON', { cancelReason: 'Request withdrawn' });
        await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
          requestId: request.requestId,
          technicalSessionId: request.technicalSessionId,
          requestRevision: request.requestRevision,
          reason: 'Request withdrawn',
        });
        expect(p.sent[0]).toMatchObject({ messageType: 'command.result' });
        snapshot = await control.resume(active.key);
        expect(snapshot.presentation.base.formId).toBe('NET-003');
        expect(p.state().requestOrNull?.closureOrNull).toBeTruthy();
      }
      const key =
        status === 'CANCELLED'
          ? 'NET-003::CTA::005'
          : status === 'FINAL_REJECTED'
            ? 'NET-007::CTA::005'
            : 'NET-005::CTA::004';
      expect(snapshot.presentation.base.availableActionKeys).toContain(key);
      const result = await control.navigate(snapshot.presentation.base.formId, key);
      expect(result.presentation.layers.at(-1)).toMatchObject({
        formId: 'PLY-030',
        roleFilteredPayload: { target: { kind: 'GM' }, decision: 'ACTIVATE_TARGET' },
      });
      expect(site.state()).toMatchObject({
        active: null,
        pending: {
          source: { kind: 'CANDIDATE', profile },
          target: { kind: 'GM', origin, destinationFormId: 'NET-017' },
        },
      });
      const returned = await control.acceptGmReturn();
      expect(returned.snapshot).toMatchObject({
        projectionRole: 'gm',
        presentation: {
          base: { formId: 'NET-017', roleFilteredPayload: { campaignId: origin.campaignId } },
        },
      });
      expect(site.state()).toMatchObject({
        gmDestinationConfirmed: true,
        active: { kind: 'GM', origin, destinationFormId: 'NET-017' },
      });
      const revoked = await control.resume(active.key);
      expect(revoked.presentation.base.roleFilteredPayload).toMatchObject({
        hostSeatView: 'WAITING',
      });
      expect(JSON.stringify(revoked)).not.toContain(batch.requestId);
      expect((await control.resume(returned.key)).presentation.base.formId).toBe('NET-017');
      expect(readHostLocalRoster(p.db, site.device, origin.campaignId)).toEqual([]);
      expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_admission_controller').get()).toEqual(
        { n: 0 },
      );
      expect(h.db.prepare('SELECT request_id FROM hosted_device_request').all()).toEqual([
        { request_id: batch.requestId },
      ]);
    }, 30_000);
  } else {
    let rootKey: string;
    let ownerControl: ReturnType<typeof site.coordinator>;
    const owner = () => ownerControl.resume(rootKey);
    // Both cases exercise the same signed path. Keep their timings separate
    // so the MIXED_START budget is measured independently (ADR 0088).
    const mixedStart = status === 'MIXED_START';
    beforeEach(
      async () => {
        const accepted = await site.acceptPublication(
          mixedStart ? 'mixed-start.accept' : 'frozen-ready.accept',
        );
        rootKey = accepted.key;
        ownerControl = accepted.control;
        expect(
          readLocalAdmission(
            site.p.db,
            site.p.scope(),
            site.batch.requestId,
          )?.receiptOrNull?.copies.map((x) => x.lifecycleState),
        ).toEqual(['ACTIVE', 'PROPOSED']);
      },
      mixedStart ? 40_000 : 30_000,
    );
    for (const [form, action] of [
      ['NET-021', 'NET-021::CTA::001'],
      ['NET-017', 'NET-017::CTA::009'],
      ['CMP-006', 'CMP-006::CTA::001'],
      ['CMP-007', 'CMP-007::CTA::001'],
    ] as const) {
      beforeEach(async () => {
        const { gm } = site,
          view = await gm.runtime.project(gm.c);
        await gm.send({
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId: randomUUID(),
          sourceFormId: form,
          actionKey: action,
          expectedProjectionRevision: view.revisions.projectionRevision,
        });
        expect(gm.sent[0]).toMatchObject({ messageType: 'projection.snapshot' });
        // Browser actions arrive on separate I/O turns, including changes to the active peer channel.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }, 30_000);
    }
    function beforeLobbyPhase(name: string, run: () => Promise<void>) {
      beforeEach(() => net.measure('mixed-start.' + name, run), 30_000);
    }
    async function readyRequest() {
      const commandId = randomUUID(),
        view = await owner();
      const payload = campaignLobbyPlayerProjectionValue(
        view.presentation.base.roleFilteredPayload,
      );
      expect(payload.lobby.ready).toBe(false);
      expect(view.presentation.base.availableActionKeys).toContain('NET-006::CTA::003');
      return {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'player',
        commandId,
        workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
        expectedRevisions: view.revisions,
        payload: {
          campaignId: site.h.campaignId,
          expectedLobbySnapshotRevision: payload.lobby.lobbySnapshotRevision,
          ready: true,
        },
      } as const;
    }
    if (status === 'FROZEN_READY') {
      it('refuses Ready after the lobby read without recording an intent or its network mirror', async () => {
        const command = await readyRequest();
        const { p, batch } = site;
        const admission = () => readLocalAdmission(p.db, p.scope(), batch.requestId);
        const before = admission(),
          application = p.state();
        const intent = before?.events.find((event) => event.payload.kind === 'INTENT')?.payload;
        if (intent?.kind !== 'INTENT') throw Error('Missing accepted admission intent');
        fenceReplicaFailure(site.p.db, site.origin.campaignId);
        await p.send(command);
        expect(p.sent[0]).toMatchObject({
          messageType: 'command.refusal',
          commandId: command.commandId,
          refusal: { code: 'GUARD_REJECTED' },
        });
        expect(admission()).toEqual(before);
        expect(p.state()).toEqual(application);
        expect(
          prepareLocalAdmissionDecision(
            p.db,
            p.scope(),
            {
              requestId: batch.requestId,
              commandId: intent.request.commandId,
              expectedCampaignRevision: intent.request.expectedCampaignRevision,
              decision: intent.request.decision,
            },
            randomUUID,
            () => undefined,
            intent.clientRequestJsonOrNull,
          ),
        ).toEqual(before);
      }, 30_000);
      return;
    }
    async function ready(sibling = false) {
      if (sibling) {
        const { binding } = readHostLocalRoster(site.p.db, site.device, site.origin.campaignId)[1]!;
        const delivered = site.hand({
          kind: 'PLAYER',
          origin: site.origin,
          profile: site.profile,
          networkScopeId: binding.networkScopeId,
          localControllerSeatId: binding.localControllerSeatId,
          admissionReceiptId: binding.admissionReceiptId,
          destinationFormId: 'NET-006',
          sceneIdOrNull: null,
        });
        ownerControl = site.coordinator();
        rootKey = delivered.key;
      }
      const command = await readyRequest();
      const { commandId } = command;
      await site.p.send(command);
      expect(site.p.sent[0]).toMatchObject({ messageType: 'command.result' });
      expect(
        campaignLobbyPlayerProjectionValue((await owner()).presentation.base.roleFilteredPayload)
          .lobby.ready,
      ).toBe(true);
      if (sibling) {
        const root = { ownerDeviceId: site.device, networkScopeId: site.networkScopeId };
        const record = readLocalAdmission(site.p.db, root, site.batch.requestId)!;
        const intent = record.events.find(
          (e) => e.payload.kind === 'READY_INTENT' && e.payload.request.commandId === commandId,
        )?.payload;
        if (intent?.kind !== 'READY_INTENT') throw Error('Missing signed sibling Ready intent');
        expect(intent.sourceNetworkScopeId).toBe(site.p.scope().networkScopeId);
        expect(intent.sourceNetworkScopeId).not.toBe(root.networkScopeId);
        expect(() =>
          commitLocalLobbyEvent(site.p.db, root, commandId, null, intent, () => undefined),
        ).toThrow(expect.objectContaining({ code: 'FOREIGN_OWNER' }));
        expect(readLocalAdmission(site.p.db, root, site.batch.requestId)?.events.length).toBe(
          record.events.length,
        );
      }
    }
    beforeLobbyPhase('unchanged-owner-observation', async () => {
      const send = vi.spyOn(ownerControl.socket, 'send');
      const poll = vi.spyOn(site.p.peerForTest, 'checkLobbyObservation');
      try {
        const confirmed = await owner();
        expect(confirmed.presentation.base.availableActionKeys).toContain('NET-006::CTA::005');
        send.mockClear();
        poll.mockClear();
        // The second authenticated check cannot start until the first poll finished publishing.
        await expect
          .poll(() => poll.mock.calls.length, { timeout: 15_000 })
          .toBeGreaterThanOrEqual(2);
        expect(
          send.mock.calls.filter(
            ([message]) =>
              message.messageType === 'projection.snapshot' &&
              message.protocolVersion === 2 &&
              message.presentation.assignment.reason === 'HOST_SYSTEM_EVENT',
          ),
        ).toEqual([]);
      } finally {
        poll.mockRestore();
        send.mockRestore();
      }
    });
    beforeLobbyPhase('restore-safe-return', async () => {
      const { gm } = site;
      const confirmed = ownerControl.view();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const busy = gm.gmScheduler.wire({ ...gm.c }, () => gate);
      try {
        const blocked = await owner();
        expect(blocked.presentation.base.availableActionKeys).not.toContain('NET-006::CTA::005');
        expect(blocked.revisions).toEqual(confirmed.revisions);
      } finally {
        release();
        await busy;
      }
      await expect
        .poll(() => ownerControl.view().presentation.base.availableActionKeys, { timeout: 15_000 })
        .toContain('NET-006::CTA::005');
      const restored = ownerControl.view();
      expect(restored.presentation.assignment.reason).toBe('HOST_SYSTEM_EVENT');
      expect(restored.revisions).toEqual(confirmed.revisions);
    });
    beforeLobbyPhase('ready-first-seat', () => ready());
    beforeLobbyPhase('publish-initial-time', async () => {
      const { gm, h } = site;
      const confirmed = ownerControl.view();
      const before = campaignLobbyPlayerProjectionValue(
        confirmed.presentation.base.roleFilteredPayload,
      );
      expect(before.lobby).toMatchObject({ ready: true, initialCampaignTimeOrNull: null });
      const receipt = confirmed.presentation.layers.at(-1)?.roleFilteredPayload['receiptId'];
      expect(receipt).toBeTypeOf('string');
      const initialTime = { dayNumber: 2, hour: 21, minute: 0 };
      const view = await gm.runtime.project(gm.c);
      await gm.send({
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
        expectedRevisions: view.revisions,
        payload: {
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: view.base.roleFilteredPayload['lobbySnapshotRevision']!,
          ...initialTime,
        },
      });
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
      const publishedTime = () => {
        const snapshot = ownerControl.view();
        if (snapshot.revisions.projectionRevision <= confirmed.revisions.projectionRevision)
          return null;
        const payload = campaignLobbyPlayerProjectionValue(
          snapshot.presentation.base.roleFilteredPayload,
        );
        return payload.lobby.initialCampaignTimeOrNull;
      };
      await expect.poll(publishedTime, { timeout: 15_000 }).toMatchObject(initialTime);
      const updated = ownerControl.view();
      expect(updated.presentation.assignment.reason).toBe('HOST_SYSTEM_EVENT');
      expect(updated.presentation.base.formId).toBe('NET-006');
      expect(updated.presentation.layers.at(-1)?.roleFilteredPayload['receiptId']).toBe(receipt);
      const after = campaignLobbyPlayerProjectionValue(
        updated.presentation.base.roleFilteredPayload,
      );
      expect(after.lobby).toMatchObject({ ready: false, initialCampaignTimeOrNull: initialTime });
      expect(after.lobby.lobbySnapshotRevision).not.toBe(before.lobby.lobbySnapshotRevision);
    });
    beforeLobbyPhase('ready-sibling-seat', () => ready(true));
    let activeKey: string;
    let activeChannel: NonNullable<ReturnType<typeof site.p.peerForTest.current>>;
    let returnedGmKey: string;
    let peaceRoster: ReturnType<typeof readHostLocalRoster>;
    beforeEach(async () => {
      const { gm, h, origin, p, profile } = site;
      const view = await gm.runtime.project(gm.c),
        payload = view.base.roleFilteredPayload;
      await gm.send({
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-CAMPAIGN-START',
        expectedRevisions: view.revisions,
        payload: {
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: payload['lobbySnapshotRevision']!,
          expectedReadinessRevision: payload['readinessRevision']!,
        },
      });
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
      peaceRoster = readHostLocalRoster(p.db, site.device, h.campaignId);
      expect(peaceRoster.map((x) => x.profileOwnerId)).toEqual([
        profile.targetLocalOwnerId,
        profile.targetLocalOwnerId,
      ]);
      expect(gm.runtime.hostSeatScene(origin)?.included).toEqual([
        peaceRoster[0]!.binding.campaignCharacterId,
      ]);
      const blocked = peaceRoster[1]!.binding,
        control = ownerControl,
        snapshot = await owner();
      expect(snapshot.presentation.base.formId).toBe('NET-006');
      expect(
        campaignLobbyPlayerProjectionValue(snapshot.presentation.base.roleFilteredPayload).lobby,
      ).toMatchObject({
        campaignStarted: true,
        selectedCopy: {
          campaignCharacterId: blocked.campaignCharacterId,
          lifecycleState: 'PROPOSED',
        },
        peaceOrNull: null,
      });
      await control.navigate('NET-006', 'NET-006::CTA::005');
      expect(site.state().pending?.target).toEqual({
        kind: 'GM',
        origin,
        destinationFormId: 'GM-001',
      });
      const returned = await control.acceptGmReturn();
      returnedGmKey = returned.key;
      expect(returned.snapshot).toMatchObject({
        projectionRole: 'gm',
        presentation: {
          base: { formId: 'GM-001', roleFilteredPayload: { campaignId: origin.campaignId } },
        },
      });
      expect((await control.resume(rootKey)).presentation.base.roleFilteredPayload).toMatchObject({
        hostSeatView: 'WAITING',
      });
    }, 30_000);
    beforeLobbyPhase('gm-selects-first-peace-seat', async () => {
      const { gm, h, origin, p, profile } = site;
      const control = ownerControl,
        active = peaceRoster[0]!.binding;
      const confirmedGm = await net.measure('mixed-start.peace.resume-gm', () =>
        control.resume(returnedGmKey),
      );
      const cursor = () => readCampaignCreationCursor(p.db, origin.gmContextId);
      const gmCursor = cursor();
      expect(gmCursor).toMatchObject({
        formId: 'GM-001',
        targetId: h.campaignId,
        revisions: { projectionRevision: confirmedGm.revisions.projectionRevision },
      });
      const switching = await control.navigate('GM-001', 'GM-001::CTA::012');
      expect(switching.presentation.layers.at(-1)).toMatchObject({
        formId: 'PLY-027',
        availableActionKeys: ['PLY-027::CTA::004'],
      });
      const choosing = await control.navigate('PLY-027', 'PLY-027::CTA::004');
      expect(choosing.presentation.layers.at(-1)).toMatchObject({
        formId: 'PLY-028',
        roleFilteredPayload: {
          hostSeatView: 'ROSTER',
          seats: peaceRoster.map(({ binding }) => ({
            targetLocalOwnerId: profile.targetLocalOwnerId,
            localControllerSeatId: binding.localControllerSeatId,
          })),
        },
      });
      expect(choosing.revisions.projectionRevision).toBe(site.state().revision);
      expect(cursor()).toEqual(gmCursor);
      const curtain = await net.measure('mixed-start.peace.select-seat', () =>
        control.selectSeat(active.localControllerSeatId),
      );
      expect(curtain.presentation.layers.at(-1)).toMatchObject({
        formId: 'PLY-030',
        roleFilteredPayload: {
          hostSeatView: 'CURTAIN',
          target: { kind: 'PLAYER', localControllerSeatId: active.localControllerSeatId },
        },
      });
      expect(site.state().pending?.target).toMatchObject({
        kind: 'PLAYER',
        admissionReceiptId: active.admissionReceiptId,
        networkScopeId: active.networkScopeId,
        destinationFormId: 'PLY-001',
        sceneIdOrNull: gm.runtime.hostSeatScene(origin)!.sceneId,
      });
      const acknowledged = await net.measure('mixed-start.peace.ack-seat', () =>
        control.acceptHandoff('PLAYER'),
      );
      activeKey = acknowledged.key;
      expect(acknowledged.snapshot.presentation.base).toMatchObject({
        formId: 'PLY-001',
        roleFilteredPayload: {
          campaignCharacterId: active.campaignCharacterId,
          controllerSeat: active.localControllerSeatId,
          networkScopeId: active.networkScopeId,
        },
      });
      expect(readHostLocalRoster(p.db, site.device, h.campaignId)).toEqual(peaceRoster);
      const channel = p.peerForTest.current(site.networkScopeId);
      if (!channel) throw Error('The acknowledged PEACE seat has no authenticated root channel');
      activeChannel = channel;
      // The new browser coordinator resumes the addressed seat over the same installation transport.
      p.runtimeForTest.disconnect(p.c);
    });
    // All three fault paths share this budget. The closed channel also requires recovery of the original SUBMIT receipt.
    it('selects the first PEACE seat through the GM roster and recovers its addressed view after losing the original read channel', async () => {
      await net.measure('mixed-start.recovery-all', async () => {
        const { p, device, networkScopeId } = site;
        const root = { ownerDeviceId: device, networkScopeId };
        const submit = readLocalNetworkRequestDeliverySnapshot(p.db, root).outbox;
        if (
          submit?.intent.operation !== 'SUBMIT' ||
          submit.acknowledgementOrNull?.operation !== 'SUBMIT'
        )
          throw Error('Missing signed original SUBMIT');
        const ack = submit.acknowledgementOrNull;
        const peer = p.peerForTest;
        const read = peer.checkLobbyObservation.bind(peer);
        const originalAck = {
          outcome: 'ACK',
          operation: 'DEVICE_REQUEST_RECOVER',
          receipt: {
            operation: 'SUBMIT',
            commandId: submit.intent.commandId,
            receiptId: ack.request.submitReceiptId,
            semanticBodySha256: ack.semanticBodySha256,
            request: ack.request,
          },
        };
        let authenticated = activeChannel;
        expect(peer.current(networkScopeId)).toBe(authenticated);
        expect(
          await net.measure('mixed-start.recovery.original-submit', () =>
            peer.recover(root, submit, authenticated),
          ),
        ).toMatchObject(originalAck);
        for (const fault of ['CLOSED', 'WRONG_SEAT', 'REVOKED'] as const) {
          const phase = 'mixed-start.recovery.' + fault;
          await net.measure(phase, async () => {
            const control = site.coordinator();
            const send = vi.spyOn(control.socket, 'send');
            const trust = vi.spyOn(control.socket, 'trusted');
            const pinned = authenticated;
            expect(peer.current(networkScopeId)).toBe(pinned);
            const responsesBefore = p.responses.length;
            const before = p.reconnectCount();
            const check = vi
              .spyOn(peer, 'checkLobbyObservation')
              .mockImplementationOnce((...args) => {
                expect(peer.current(networkScopeId)).toBe(pinned);
                if (fault === 'WRONG_SEAT') return read(args[0], randomUUID(), args[2], args[3]);
                pinned.close();
                if (fault === 'REVOKED') trust.mockReturnValue(false);
                return read(...args);
              });
            try {
              const id = randomUUID();
              expect(
                await net.measure(phase + '.addressed-resume', () =>
                  control.runtime.handle(control.socket, {
                    messageType: 'host.seat.control',
                    protocolVersion: 3,
                    requestId: id,
                    operation: 'RESUME',
                    deliveryKeyOrNull: activeKey,
                    supportedWorkflowCommandIds: [HOST_SEAT_ACK],
                    unacknowledgedCommandIds: [],
                  }),
                ),
              ).toBe(true);
              const frames = send.mock.calls.map(([frame]) => frame);
              if (fault === 'CLOSED') {
                expect(frames.map((frame) => frame.messageType)).toEqual([
                  'session.reconnect.capabilities',
                  'projection.snapshot',
                ]);
                const view = control.view();
                expect(view.presentation.base.formId).toBe('PLY-001');
                expect(view.presentation.assignment).toEqual({
                  reason: 'RECONNECT',
                  correlationId: id,
                });
                expect(view.presentation.layers.at(-1)?.roleFilteredPayload).toMatchObject({
                  receiptId: site.state().activeReceiptIdOrNull,
                  target: { kind: 'PLAYER' },
                });
                expect(check).toHaveBeenCalledTimes(2);
                expect(p.reconnectCount() - before).toBe(1);
                expect(
                  p.responses
                    .slice(responsesBefore)
                    .find((response) => response.operation === 'DEVICE_REQUEST_RECOVER'),
                ).toMatchObject(originalAck);
                // The remaining faults start on the channel that proved this very SUBMIT.
                const recovered = peer.current(networkScopeId);
                if (!recovered)
                  throw Error('PEACE recovery did not authenticate a replacement channel');
                expect(recovered).not.toBe(pinned);
                authenticated = recovered;
                expect(frames[0]).toMatchObject({
                  reconnectRequestId: id,
                  revisions: view.revisions,
                });
              } else {
                expect(check).toHaveBeenCalledTimes(1);
                expect(p.reconnectCount()).toBe(before);
                expect(pinned.closed).toBe(fault === 'REVOKED');
                expect(frames).toMatchObject([
                  {
                    messageType: 'navigation.form-action.refusal',
                    navigationRequestId: id,
                    refusal: { code: 'NAVIGATION_UNAVAILABLE' },
                  },
                ]);
              }
            } finally {
              p.runtimeForTest.disconnect(p.c);
              check.mockRestore();
              trust.mockRestore();
              send.mockRestore();
            }
          });
        }
      });
    }, 45_000);
  }
});

describe('confirmed host-local cancellations on one installation', () => {
  type Site = Awaited<ReturnType<typeof createHostLocalRequestSite>>;
  const sites: Site[] = [];
  beforeEach(() => {
    sites.length = 0;
  });
  for (let turn = 0; turn < 3; turn++) {
    beforeEach(async () => {
      sites.push(await createHostLocalRequestSite(1, sites.at(-1)));
    }, 60_000);
    beforeEach(async () => {
      const site = sites[turn]!,
        { p, device, networkScopeId } = site;
      const addressed = site.addressApplicant(),
        control = site.coordinator();
      expect((await control.resume(addressed.key)).presentation.base.formId).toBe('NET-005');
      const request = p.state().requestOrNull!;
      const previous = site.state(),
        id = randomUUID();
      expect(() =>
        beginHostLocalSeatHandoff(
          p.db,
          device,
          {
            commandId: 'host-seat-begin:' + id,
            expectedRevision: previous.revision,
            activeProof: previous.activeProof,
            target: { kind: 'GM', origin: site.origin, destinationFormId: 'NET-017' },
            retireReturnFrom: 'NET-003',
            retireNavigation: {
              navigationRequestId: id,
              expectedProjectionRevision: p.state().projectionRevision,
            },
          },
          () => undefined,
        ),
      ).toThrow(expect.objectContaining({ code: 'FOREIGN_OWNER' }));
      expect(site.state()).toEqual(previous);
      await p.replace('CANCEL_REASON', { cancelReason: 'Withdraw own request' });
      await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
        requestId: request.requestId,
        technicalSessionId: request.technicalSessionId,
        requestRevision: request.requestRevision,
        reason: 'Withdraw own request',
      });
      expect(p.sent[0]).toMatchObject({ messageType: 'command.result' });
      const cancel = p.state().requestOrNull?.closureOrNull;
      expect(cancel?.receiptId).toEqual(expect.any(String));
      expect(readOwnedLocalNetworkTab(p.db, device, networkScopeId)?.lifecycleState).toBe(
        'UNBOUND',
      );
      expect((await control.resume(addressed.key)).presentation.base.availableActionKeys).toContain(
        'NET-003::CTA::005',
      );
      expect(
        (await control.navigate('NET-003', 'NET-003::CTA::005')).presentation.layers.at(-1)?.formId,
      ).toBe('PLY-030');
      expect((await control.acceptGmReturn()).snapshot.presentation.base.formId).toBe('NET-017');
      expect(readOwnedLocalNetworkTab(p.db, device, networkScopeId)).toBeNull();
      expect(readLocalNetworkTabClosure(p.db, device, networkScopeId)?.receipt.networkScopeId).toBe(
        networkScopeId,
      );
      expect(readHostLocalTerminalApplicants(p.db, device, site.origin.campaignId)).toEqual([]);
    }, 30_000);
  }
  it('submits a fourth applicant after three confirmed cancellations and keeps their original profiles, FINALs and receipts', async () => {
    const fourth = await createHostLocalRequestSite(1, sites.at(-1));
    const { p, h, device, origin } = fourth;
    expect(p.state().requestOrNull).toMatchObject({
      requestId: fourth.batch.requestId,
      closureOrNull: null,
    });
    expect(readOwnedLocalNetworkTab(p.db, device, fourth.networkScopeId)?.lifecycleState).toBe(
      'PROVISIONAL',
    );
    for (const previous of sites) {
      expect(readOwnedLocalNetworkTab(p.db, device, previous.networkScopeId)).toBeNull();
      expect(readHostLocalScopeOwner(p.db, device, previous.networkScopeId)).toBe(
        previous.profile.targetLocalOwnerId,
      );
      expect(readHostLocalCharacterOwner(p.db, device, previous.ids[0]!)).toBe(
        previous.profile.targetLocalOwnerId,
      );
      expect(previous.gm.runtime.hostSeatApplicant(origin, previous.batch.requestId)).toBeNull();
    }
    expect(new Set([...sites, fourth].map((s) => s.networkScopeId)).size).toBe(4);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hosted_device_request').get()).toEqual({ n: 4 });
    expect(readHostLocalRoster(p.db, device, origin.campaignId)).toEqual([]);
  }, 60_000);
});

describe('three host-local seats on one physical installation', () => {
  type Site = Awaited<ReturnType<typeof createHostLocalRequestSite>>;
  let first: Site, second: Site;
  let admitted: Awaited<ReturnType<Site['acceptPublication']>>,
    initial: ReturnType<typeof readHostLocalRoster>;
  const review = (mode: 'MIXED' | 'ACCEPT', get: () => Site) =>
    net.reviewSubmitted(mode, () => {
      const site = get();
      return { h: site.h, p: site.p, requestId: site.batch.requestId };
    });
  beforeEach(async () => {
    first = await createHostLocalRequestSite(2);
  }, 60_000);
  review('MIXED', () => first);
  beforeEach(async () => {
    const { p } = first;
    const { key, control, command } = await first.openPublicationDecision('ACCEPT');
    const fetchAdmission = p.peerForTest.fetchAdmission.bind(p.peerForTest);
    const read = vi
      .spyOn(p.peerForTest, 'fetchAdmission')
      .mockImplementation((...args) =>
        args[1] === undefined
          ? fetchAdmission(...args)
          : Promise.reject(new Error('First lobby observation unavailable')),
      );
    try {
      let receipt: CommandReceipt | undefined;
      for (const outcome of ['command.result', 'command.replay'] as const) {
        await p.send(command);
        const result = p.sent[0];
        if (result?.messageType !== outcome) throw Error('Missing admission ' + outcome);
        if (outcome === 'command.result') receipt = result.receipt;
        else expect(result.receipt).toEqual(receipt);
        const durable = readLocalAdmission(p.db, p.scope(), first.batch.requestId)!;
        expect(result.receipt.result['remoteReceipt']).toEqual(durable.receiptOrNull);
        expect(localLobbyState(durable).observations).toEqual([]);
        const [selected, sibling] = readHostLocalRoster(
          p.db,
          first.device,
          first.origin.campaignId,
        );
        if (!selected || !sibling) throw Error('Missing accepted pair');
        const native = p.sent.findLast(
          (m) => m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
        );
        if (native?.messageType !== 'projection.snapshot' || native.protocolVersion !== 2)
          throw Error('Missing admission command destination');
        const physical = control.runtime.decorate(control.socket, native);
        expect(physical?.presentation.base.formId).toBe('NET-006');
        const view = hostAdmittedCopyProjectionValue(
          physical!.presentation.base.roleFilteredPayload,
        );
        expect(view.selectedDiff).toEqual(selected.diff);
        expect(view.selectedCopy).toEqual(durable.receiptOrNull!.copies[0]);
        expect(view.controllerSeat).toBe(selected.binding.localControllerSeatId);
        const wire = JSON.stringify(physical);
        expect(wire).not.toContain(sibling.diff.sourceUuid);
        expect(wire).not.toContain(sibling.binding.campaignCharacterId);
        expect(wire).not.toContain(sibling.binding.localControllerSeatId);
        expect(wire).not.toContain('"fullCampaignCopyDiffs":');
        if (outcome === 'command.result') {
          for (const incorrect of [
            { selectedDiff: sibling.diff },
            { selectedCopy: durable.receiptOrNull!.copies[1] },
            { controllerSeat: sibling.binding.localControllerSeatId },
            { contextId: first.origin.gmContextId },
            { fullCampaignCopyDiffs: [selected.diff, sibling.diff] },
            { itemLabels: [...view.itemLabels, { itemTypeId: 'other-item', name: 'Other item' }] },
          ])
            expect(() => hostAdmittedCopyProjectionValue({ ...view, ...incorrect })).toThrow();
        }
      }
      expect(read.mock.calls.some((args) => args[1] !== undefined)).toBe(true);
    } finally {
      read.mockRestore();
    }
    const restored = await control.resume(key);
    expect(restored.presentation.base.formId).toBe('NET-006');
    const lobby = campaignLobbyPlayerProjectionValue(
      restored.presentation.base.roleFilteredPayload,
    );
    expect(lobby.lobby.selectedCopy.controller.localControllerSeatId).toBe(p.state().tabId);
    admitted = { key, control };
  }, 60_000);
  beforeEach(async () => {
    await admitted.control.navigate('NET-006', 'NET-006::CTA::005');
    const returned = await admitted.control.acceptGmReturn();
    expect(returned.snapshot.presentation.base.formId).toBe('NET-016');
    await admitted.control.socket.restoreGm(first.origin, 'CMP-006', randomUUID(), 'FORM_ACTION');
  }, 30_000);
  beforeEach(async () => {
    second = await createHostLocalRequestSite(1, first);
  }, 60_000);
  review('ACCEPT', () => second);
  beforeEach(async () => {
    initial = readHostLocalRoster(second.p.db, second.device, second.origin.campaignId);
    expect(initial.map((x) => x.profileOwnerId)).toEqual([
      first.profile.targetLocalOwnerId,
      first.profile.targetLocalOwnerId,
    ]);
    // This includes the authenticated proposal read, decision and lobby reopen
    // after the first two controllers have already populated the shared database.
    admitted = await second.acceptPublication('three-seats.accept-second');
  }, 60_000);
  beforeEach(async () => {
    const view = await admitted.control.resume(admitted.key),
      visible = campaignLobbyPlayerProjectionValue(view.presentation.base.roleFilteredPayload),
      frame = JSON.stringify(view.presentation.base.roleFilteredPayload),
      selected = visible.lobby.selectedCopy.campaignCharacterId,
      included = [initial[0]!.binding.campaignCharacterId, selected].sort();
    expect(visible.targetLocalOwnerId).toBe(second.profile.targetLocalOwnerId);
    expect(visible.lobby.ownCopies.map((copy) => copy.campaignCharacterId)).toEqual([selected]);
    expect(visible.lobby.includedCampaignCharacterIds).toEqual(included);
    for (const { binding, diff } of initial) {
      expect(frame).not.toContain(diff.sourceUuid);
      expect(frame).not.toContain(binding.localControllerSeatId);
    }
    expect(frame).not.toContain(initial[1]!.binding.campaignCharacterId);
    const command = {
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'player',
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
      expectedRevisions: view.revisions,
      payload: {
        campaignId: second.h.campaignId,
        expectedLobbySnapshotRevision: visible.lobby.lobbySnapshotRevision,
        ready: true,
      },
    } as const;
    await second.p.send(command);
    const result = second.p.sent[0];
    if (result?.messageType !== 'command.result') throw Error('Missing device Ready result');
    expect(result.receipt.result['remoteReceipt']).toMatchObject({
      includedCampaignCharacterIds: included,
    });
    await second.p.send(command);
    expect(second.p.sent[0]).toMatchObject({
      messageType: 'command.replay',
      receipt: result.receipt,
    });
    const confirmed = campaignLobbyPlayerProjectionValue(
      (await admitted.control.resume(admitted.key)).presentation.base.roleFilteredPayload,
    );
    expect(confirmed.lobby).toMatchObject({
      ownCopies: visible.lobby.ownCopies,
      includedCampaignCharacterIds: included,
      ready: true,
    });
    // The durable device observation remains complete for exact Ready replay across a file reopen.
    const reopened = openPersistenceDatabase(second.p.path);
    try {
      const record = readLocalAdmission(
        reopened,
        {
          ownerDeviceId: second.device,
          networkScopeId: second.networkScopeId,
        },
        second.batch.requestId,
      )!;
      const durable = localLobbyState(record).observations.find(
        (observation) => observation.selectedCopy.campaignCharacterId === selected,
      )!;
      expect(durable.ownCopies.map((copy) => copy.campaignCharacterId)).toEqual(
        [...initial.map(({ binding }) => binding.campaignCharacterId), selected].sort(),
      );
      expect(durable.includedCampaignCharacterIds).toEqual(included);
      expect(record.events.filter((event) => event.payload.kind === 'READY_ACK')).toHaveLength(1);
    } finally {
      reopened.close();
    }
  }, 60_000);
  it('binds two separate owner admissions and all three controller seats to their exact FINALs', async () => {
    const ordered = readHostLocalRoster(second.p.db, second.device, second.origin.campaignId);
    expect(first.profile.targetProfileLabel).toBe(second.profile.targetProfileLabel);
    expect(first.profile.targetLocalOwnerId).not.toBe(second.profile.targetLocalOwnerId);
    expect(ordered.map((x) => x.diff.sourceUuid)).toEqual([...first.ids, ...second.ids]);
    expect(ordered.map((x) => x.profileOwnerId)).toEqual([
      first.profile.targetLocalOwnerId,
      first.profile.targetLocalOwnerId,
      second.profile.targetLocalOwnerId,
    ]);
    expect(ordered.slice(0, 2)).toEqual(initial);
    expect(new Set(ordered.map((x) => x.binding.localControllerSeatId)).size).toBe(3);
    expect(new Set(ordered.map((x) => x.binding.networkScopeId)).size).toBe(3);
    for (const site of [first, second]) {
      const receipt = readLocalAdmission(
        site.p.db,
        { ownerDeviceId: site.device, networkScopeId: site.networkScopeId },
        site.batch.requestId,
      )?.receiptOrNull;
      expect(receipt?.decision).toBe('ACCEPT');
      const own = ordered.filter((x) => x.profileOwnerId === site.profile.targetLocalOwnerId);
      expect(own.map((x) => x.binding.admissionReceiptId)).toEqual(
        site.ids.map(() => receipt!.receiptId),
      );
      expect(own.map((x) => x.binding.campaignCharacterId)).toEqual(
        receipt!.copies.map((c) => c.campaignCharacterId),
      );
      expect(own.map((x) => x.binding.localControllerSeatId)).toEqual(
        receipt!.copies.map((c) => c.controllerBindingOrNull!.localControllerSeatId),
      );
    }
    await admitted.control.navigate('NET-006', 'NET-006::CTA::005');
    const returned = await admitted.control.acceptGmReturn();
    const badge = returned.snapshot.presentation.layers.at(-1)?.roleFilteredPayload;
    expect(badge?.['seats']).toEqual(
      ordered.map(({ binding, profileOwnerId }, i) => ({
        targetProfileLabel: first.profile.targetProfileLabel,
        targetLocalOwnerId: profileOwnerId,
        localControllerSeatId: binding.localControllerSeatId,
        ordinal: i + 1,
      })),
    );
  }, 30_000);
});
