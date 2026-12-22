import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS } from '@shared/device-admission.js';
import { reconnectFingerprint as fingerprint } from '@shared/reconnect-fingerprint.js';
import {
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  REGISTER_IMPORT,
  importActions,
  importBrowserCommand,
  recipientForm,
  recipientPresentationValue,
  type ImportPeerCurrent,
  type ImportRecipientCurrent,
  type ImportOwnerReceipt,
} from '@shared/import-recipient.js';
import type { ProjectionSnapshotV2Message } from '@shared/wire-v2-protocol.js';
import type { JsonObject, CommandReceipt } from '@shared/wire-protocol.js';
import {
  connectProjection,
  type ConfirmedProjectionSnapshot,
  type WebClientState,
} from '../../ws-client.js';
import { presentedFormDefinition } from '../index.js';
import { NETWORK_CONTEXT_STORAGE_KEY } from './network-application.js';
import {
  decodeRecipientPresentation,
  importRefresh,
  importedCommandWitness,
  importedReconnect,
  matchesImportedReady,
} from './import-recipient-client.js';

const caps = [REGISTER_IMPORT, CLAIM_IMPORT, DECIDE_IMPORT] as const;
const rev = (n: number) => ({
  stateRevision: n,
  projectionRevision: n,
  actorVisibilityRevision: 0,
});
function fixture() {
  const values = {
    contextId: randomUUID(),
    networkScopeId: randomUUID(),
    deviceId: randomUUID(),
    campaignId: randomUUID(),
    controllerSeat: randomUUID(),
    sessionId: randomUUID(),
  };
  const entry: ConfirmedProjectionSnapshot = {
    projection: values,
    formId: 'NET-003',
    path: '',
    layers: [],
    availableActionKeys: ['NET-003::CTA::006'],
    executableWorkflowCommandIds: caps,
    revisions: rev(2),
  };
  const request = importBrowserCommand(
    'NET-003::CTA::006',
    randomUUID(),
    entry.revisions,
    values,
    'Первый',
  );
  const registration = {
    commandId: request.commandId,
    requestSha256: fingerprint(request),
    receiptId: randomUUID(),
    address: {
      campaignId: values.campaignId,
      claimingPlayerId: randomUUID(),
      controllerSeat: values.controllerSeat,
      registrationRevision: 1,
      label: 'Первый',
      controllingDeviceId: values.deviceId,
      technicalSessionId: values.sessionId,
    },
  };
  const ack: CommandReceipt = {
    commandId: request.commandId,
    receiptId: registration.receiptId,
    revisions: rev(4),
    result: {
      networkScopeId: values.networkScopeId,
      acknowledgement: { kind: 'REGISTER', registration },
    },
  };
  const offer: ImportRecipientCurrent = {
    candidateId: randomUUID(),
    sourceUuid: 'historical-final-identity',
    documentChecksum: 'b'.repeat(64),
    name: 'Владелец',
    offerId: randomUUID(),
    offerRevision: 4,
    authorityRevision: 2,
    signature: 'A'.repeat(86) + '==',
    returnMode: 'REMOTE_PLAYER',
    returnFormId: 'APP-002',
    handoffIdOrNull: null,
    receiptOrNull: null,
  };
  function message(
    revision: number,
    offerOrNull: ImportRecipientCurrent | null = null,
    admissionOrNull: ImportPeerCurrent['admissionOrNull'] = null,
  ) {
    const current = { registration, offerOrNull, admissionOrNull };
    const formId = recipientForm(current, false);
    const revisions = rev(revision);
    const { campaignId, networkScopeId, deviceId, controllerSeat, contextId } = values;
    const payload = {
      campaignId,
      networkScopeId,
      deviceId,
      controllerSeat,
      contextId,
      ...revisions,
      importedRecipient: current,
    };
    const frame: ProjectionSnapshotV2Message = {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'player',
      revisions,
      presentation: {
        assignment: {
          reason: 'HOST_SYSTEM_EVENT',
          correlationId: 'import-view:' + fingerprint(current),
        },
        layers: [],
        base: {
          formId,
          formType: 'screen',
          availableActionKeys: importActions(formId, current),
          routeTemplate:
            formId === 'NET-028'
              ? '/campaigns/:campaignId/imported-candidate/:candidateId/owner-link'
              : '/player/campaigns/:campaignId/network/' + formId.toLowerCase(),
          routeBindings: (formId === 'NET-028'
            ? [campaignId, offer.candidateId]
            : [campaignId]
          ).map((value, parameterIndex) => ({ value, parameterIndex, source: 'inherited' })),
          roleFilteredPayload: payload as unknown as JsonObject,
        },
      },
    };
    const snapshot: ConfirmedProjectionSnapshot = {
      formId,
      revisions,
      projection: decodeRecipientPresentation(frame, caps),
      layers: [],
      path: '',
      availableActionKeys: frame.presentation.base.availableActionKeys,
      executableWorkflowCommandIds: caps,
    };
    return { snapshot, frame, id: frame.presentation.assignment.correlationId };
  }
  return { values, entry, request, registration, ack, offer, message };
}

describe('addressed import recipient presentation', () => {
  it.each(['unproven exit', 'same offer', 'closed reload'] as const)(
    'checks the NET-028 scope across live refusal socket replacement: %s',
    async (scenario) => {
      const f = fixture();
      const { networkScopeId, deviceId } = f.values;
      const { frame } = f.message(6, f.offer);
      const states: WebClientState[] = [];
      const sockets: Socket[] = [];
      class Socket {
        static readonly OPEN = 1;
        readyState = 0;
        onopen: WebSocket['onopen'] = null;
        onmessage: WebSocket['onmessage'] = null;
        onclose: WebSocket['onclose'] = null;
        sent: JsonObject[] = [];
        constructor() {
          sockets.push(this);
        }
        send(text: string) {
          this.sent.push(JSON.parse(text) as JsonObject);
        }
        close() {
          this.readyState = 3;
        }
        receive(message: unknown) {
          this.onmessage?.call(
            this as unknown as WebSocket,
            new MessageEvent('message', { data: JSON.stringify(message) }),
          );
        }
        resume(menu: boolean) {
          this.readyState = Socket.OPEN;
          this.onopen?.call(this as unknown as WebSocket, new Event('open'));
          expect(this.sent[0]).toMatchObject({
            messageType: 'network.local-context.resume',
            networkScopeId,
            unacknowledgedCommandIds: [],
          });
          const correlationId = this.sent[0]!['reconnectRequestId'] as string;
          const revisions = menu ? rev(8) : frame.revisions;
          this.receive({
            messageType: 'session.reconnect.capabilities',
            protocolVersion: 2,
            reconnectRequestId: correlationId,
            revisions,
            executableWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
          });
          this.receive({
            ...frame,
            revisions,
            presentation: {
              assignment: { correlationId, reason: 'RECONNECT' },
              layers: [],
              base: menu
                ? {
                    formId: 'APP-002',
                    formType: 'screen',
                    routeTemplate: presentedFormDefinition('APP-002')!.route,
                    routeBindings: [],
                    availableActionKeys: ['APP-002::CTA::003'],
                    roleFilteredPayload: {
                      contextId: randomUUID(),
                      deviceId,
                      stateRevision: revisions.stateRevision,
                      projectionRevision: revisions.projectionRevision,
                    },
                  }
                : frame.presentation.base,
            },
          });
        }
      }
      window.sessionStorage.setItem(NETWORK_CONTEXT_STORAGE_KEY, networkScopeId);
      vi.stubGlobal('WebSocket', Socket);
      vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
      const client = connectProjection((state) => states.push(state));
      try {
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        const first = sockets[0]!;
        first.resume(scenario === 'closed reload');
        if (scenario === 'closed reload') {
          expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-002' } });
          return;
        }
        expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'NET-028' } });
        expect(client.requestFormAction('NET-028::CTA::002')).toEqual({ ok: true });
        const command = first.sent.at(-1)!;
        expect(command).toMatchObject({
          workflowCommandId: CLAIM_IMPORT,
          payload: { decision: 'DECLINE' },
        });
        first.receive({
          messageType: 'command.refusal',
          protocolVersion: 1,
          commandId: command['commandId'],
          lastLifecycleState: null,
          refusal: { code: 'GUARD_REJECTED' },
          revisions: frame.revisions,
        });
        expect(sockets).toHaveLength(2);
        first.onclose?.call(first as unknown as WebSocket, new CloseEvent('close', { code: 1000 }));
        sockets[1]!.resume(scenario === 'unproven exit');
        if (scenario === 'unproven exit') {
          expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
          expect(states.some((s) => s.kind === 'ready' && s.snapshot.formId === 'APP-002')).toBe(
            false,
          );
        } else {
          expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'NET-028' } });
        }
      } finally {
        client.disconnect();
        window.sessionStorage.removeItem(NETWORK_CONTEXT_STORAGE_KEY);
        vi.unstubAllGlobals();
      }
    },
  );

  it('recovers a lost Ready receipt after another ACTIVE admission without extending readiness to the new roster', () => {
    const first = randomUUID();
    const initial = {
      events: 0,
      campaign: 3,
      revision: 0,
      ready: false,
      snapshot: fingerprint(['initial', first]),
      included: fingerprint([first]),
    };
    const original = { ...initial, events: 1, revision: 1, ready: true };
    const ids = [first, randomUUID()].sort();
    const enlarged = {
      ...original,
      campaign: 4,
      ready: false,
      snapshot: fingerprint(['expanded', ...ids]),
      included: fingerprint(ids),
    };
    const accepts = (now: typeof initial) => matchesImportedReady(initial, now, 1, true);
    expect(accepts(original)).toBe(true);
    expect(accepts(enlarged)).toBe(true);
    expect(accepts({ ...enlarged, campaign: initial.campaign })).toBe(false);
    expect(accepts({ ...enlarged, snapshot: initial.snapshot })).toBe(false);
    expect(accepts({ ...enlarged, ready: true })).toBe(false);
    expect(accepts({ ...enlarged, revision: 2, events: 2, ready: true })).toBe(true);
    expect(accepts({ ...original, ready: false })).toBe(false);
  });

  it('pins the receipt to the authenticated device, logical seat, registration and request bytes', () => {
    const f = fixture();
    const witness = importedCommandWitness(f.entry, f.request);
    const waiting = f.message(5);
    expect(witness.matchesDestination(waiting.snapshot, null, false)).toBe(false);
    const accepted = witness.checkReceipt(f.ack);
    expect(witness.matchesDestination(waiting.snapshot, accepted, false)).toBe(true);
    for (const field of [
      'controllerSeat',
      'controllingDeviceId',
      'technicalSessionId',
      'campaignId',
    ]) {
      const registration = {
        ...f.registration,
        address: { ...f.registration.address, [field]: randomUUID() },
      };
      expect(() =>
        witness.checkReceipt({
          ...f.ack,
          result: { ...f.ack.result, acknowledgement: { kind: 'REGISTER', registration } },
        }),
      ).toThrow();
    }
    const registration = { ...f.registration, requestSha256: 'c'.repeat(64) };
    expect(() =>
      witness.checkReceipt({
        ...f.ack,
        result: { ...f.ack.result, acknowledgement: { kind: 'REGISTER', registration } },
      }),
    ).toThrow();
    expect(() =>
      importBrowserCommand('NET-003::CTA::006', randomUUID(), f.entry.revisions, f.values, '  '),
    ).toThrow();
    expect(f.request.payload).toEqual({
      contextId: f.values.contextId,
      campaignId: f.values.campaignId,
      networkScopeId: f.values.networkScopeId,
      label: 'Первый',
    });
  });
  it('withdraws a revoked offer and rejects stale, ambiguous, or cross-tab frames', () => {
    const f = fixture(),
      waiting = f.message(5),
      offer = f.message(6, f.offer),
      revoked = f.message(7);
    expect(importRefresh(waiting.snapshot, offer.snapshot, offer.id)).toBe(true);
    expect(importRefresh(offer.snapshot, revoked.snapshot, revoked.id)).toBe(true);
    expect(importRefresh(revoked.snapshot, offer.snapshot, offer.id)).toBe(false);
    expect(importedReconnect(revoked.snapshot)(offer.snapshot)).toBe(false);
    expect(importedReconnect(offer.snapshot)(offer.snapshot)).toBe(true);
    expect(importRefresh(waiting.snapshot, offer.snapshot, waiting.id)).toBe(false);
    const altered = f.message(7, { ...f.offer, documentChecksum: 'c'.repeat(64) });
    expect(importRefresh(offer.snapshot, altered.snapshot, altered.id)).toBe(false);
    expect(() => decodeRecipientPresentation(offer.frame, [REGISTER_IMPORT])).toThrow();
    expect(() =>
      decodeRecipientPresentation({ ...offer.frame, projectionRole: 'gm' }, caps),
    ).toThrow();
    const presentation = offer.frame.presentation;
    const bad = {
      ...presentation.base,
      routeBindings: presentation.base.routeBindings.slice(0, 1),
    };
    expect(() =>
      decodeRecipientPresentation(
        { ...offer.frame, presentation: { ...presentation, base: bad } },
        caps,
      ),
    ).toThrow();
    for (const changes of [
      { deviceId: randomUUID() },
      { controllerSeat: randomUUID() },
      { campaignId: randomUUID() },
      { privateKey: 'secret' },
    ]) {
      expect(() =>
        recipientPresentationValue('NET-028', { ...offer.snapshot.projection, ...changes }),
      ).toThrow();
    }
  });
  it('requires an exact claim before revealing the GM rejection and permits no later offer replacement', () => {
    const f = fixture(),
      source = f.message(6, f.offer).snapshot;
    const request = importBrowserCommand(
      'NET-028::CTA::001',
      randomUUID(),
      source.revisions,
      source.projection,
    );
    const witness = importedCommandWitness(source, request);
    const receipt: ImportOwnerReceipt = {
      candidateId: f.offer.candidateId,
      offerId: f.offer.offerId,
      offerRevision: f.offer.offerRevision,
      commandId: request.commandId,
      requestSha256: fingerprint(request),
      ownerClaimReceiptId: randomUUID(),
      decision: 'CLAIM',
      admissionBatchId: randomUUID(),
      campaignCharacterId: randomUUID(),
    };
    const ack = witness.checkReceipt({
      commandId: request.commandId,
      receiptId: receipt.ownerClaimReceiptId,
      revisions: rev(8),
      result: {
        networkScopeId: f.values.networkScopeId,
        acknowledgement: { kind: 'CLAIM', receipt } as unknown as JsonObject,
      },
    });
    const claimed = { ...f.offer, receiptOrNull: receipt };
    const waiting = f.message(9, claimed);
    expect(waiting.snapshot.availableActionKeys).toEqual([]);
    expect(witness.matchesDestination(waiting.snapshot, ack, false)).toBe(true);
    expect(witness.matchesDestination(f.message(10).snapshot, ack, false)).toBe(false);
    const decisionReceiptId = randomUUID(),
      gmReasonOrNull = 'Решение мастера';
    const rejected: NonNullable<ImportPeerCurrent['admissionOrNull']> = {
      result: 'GM_REJECTED',
      decisionReceiptId,
      gmReasonOrNull,
      capacityRecheck: null,
      controllerDeviceRecheck: null,
      formId: 'NET-007',
      campaignId: f.values.campaignId,
      admissionBatchId: receipt.admissionBatchId!,
      campaignCharacterId: receipt.campaignCharacterId!,
      canAccept: false,
      requestIdOrNull: null,
      reviewRevisionOrNull: null,
      reviewCopyIdOrNull: null,
      admissionOrigin: 'MASTER_IMPORT',
      campaignRevision: 10,
      ownerProvenance: {
        kind: 'MASTER_IMPORT',
        candidateId: f.offer.candidateId,
        ownerClaimReceiptId: receipt.ownerClaimReceiptId,
        claimingPlayerId: f.registration.address.claimingPlayerId,
        controllerSeat: f.values.controllerSeat,
        controllingDeviceId: f.values.deviceId,
      },
      proposalOrNull: null,
      gmDecision: {
        decision: 'REJECT',
        receiptId: decisionReceiptId,
        reasonOrNull: gmReasonOrNull,
      },
      playerDecisionOrNull: null,
      lobbyOrNull: null,
      groupLabels: [],
      itemLabels: [],
      signedReturnContextOrNull: {
        returnMode: 'REMOTE_PLAYER',
        returnFormId: 'APP-002',
        handoffIdOrNull: null,
      },
    };
    const result = f.message(10, claimed, rejected);
    expect(importRefresh(waiting.snapshot, result.snapshot, result.id)).toBe(true);
    expect(result.snapshot.availableActionKeys).toEqual(['NET-007::CTA::003']);
    expect(importedReconnect(result.snapshot)(f.message(11, claimed).snapshot)).toBe(false);
    expect(() => f.message(10, f.offer, rejected)).toThrow();
    expect(() =>
      f.message(10, claimed, {
        ...rejected,
        ownerProvenance: {
          ...rejected.ownerProvenance,
          claimingPlayerId: randomUUID(),
        },
      }),
    ).toThrow();
  });
  it('only accepts menu recovery for a pending decline and waits for its own receipt', () => {
    const f = fixture(),
      source = f.message(6, f.offer).snapshot;
    const menu: ConfirmedProjectionSnapshot = {
      ...f.entry,
      formId: 'APP-002',
      availableActionKeys: [],
      projection: { deviceId: f.values.deviceId },
    };
    const request = importBrowserCommand(
      'NET-028::CTA::002',
      randomUUID(),
      source.revisions,
      source.projection,
    );
    const witness = importedCommandWitness(source, request);
    expect(importedReconnect(source)(menu)).toBe(false);
    const sent = { request, witness, receipt: null };
    let pending: typeof sent | null = sent;
    const refused = importedReconnect(source, () => pending);
    expect(refused(menu)).toBe(false);
    pending = null; // command.refusal before the reconnect capabilities/snapshot pair
    expect(refused(menu)).toBe(false);
    expect(refused(source)).toBe(true);
    expect(witness.matchesDestination(menu, null, true)).toBe(false);
    const receipt = {
      candidateId: f.offer.candidateId,
      offerId: f.offer.offerId,
      offerRevision: f.offer.offerRevision,
      commandId: request.commandId,
      requestSha256: fingerprint(request),
      ownerClaimReceiptId: randomUUID(),
      decision: 'DECLINE',
      admissionBatchId: null,
      campaignCharacterId: null,
    };
    let replay: ReturnType<typeof witness.checkReceipt> | null = null;
    const recovered = importedReconnect(source, () => ({ request, witness, receipt: replay }));
    expect(recovered(menu)).toBe(false);
    const ack = witness.checkReceipt({
      commandId: request.commandId,
      receiptId: receipt.ownerClaimReceiptId,
      revisions: rev(8),
      result: {
        networkScopeId: f.values.networkScopeId,
        acknowledgement: { kind: 'CLAIM', receipt },
      },
    });
    replay = ack;
    expect(recovered(menu)).toBe(true);
    expect(refused(menu)).toBe(false);
    expect(witness.matchesDestination(menu, ack, true)).toBe(true);
    expect(
      witness.matchesDestination({ ...menu, projection: { deviceId: randomUUID() } }, ack, true),
    ).toBe(false);
  });
});
