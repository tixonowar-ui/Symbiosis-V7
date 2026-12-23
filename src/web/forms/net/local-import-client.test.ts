import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOST_SEAT_ACK, type HostSeatView } from '@shared/host-seat.js';
import {
  CLAIM_IMPORT,
  localImportBrowserCommand,
  type LocalImportDelivery,
} from '@shared/import-recipient.js';
import { reconnectFingerprint as fingerprint } from '@shared/reconnect-fingerprint.js';
import type { ProjectionSnapshotV2Message } from '@shared/wire-v2-protocol.js';
import type { JsonObject, WorkflowCommandRequestMessage } from '@shared/wire-protocol.js';
import {
  connectProjection,
  type ConfirmedProjectionSnapshot,
  type WebClientState,
} from '../../ws-client.js';
import { hostSeatLayer, hostSeatSnapshot } from '../../../host/host-local-seat-presentation.js';
import {
  checkedHostView,
  hostAckDelivery,
  hostAckReceipt,
  matchesHostRecipient,
  readHostDelivery,
  writeHostDelivery,
  type ActiveHostSeat,
} from '../ply/host-seat-client.js';
import {
  confirmLocalImport,
  decodeLocalImportPresentation,
  localImportDestination,
  localImportWitness,
} from './local-import-client.js';

const caps = [HOST_SEAT_ACK, CLAIM_IMPORT] as const;
const rev = (n: number) => ({
  stateRevision: n,
  projectionRevision: n,
  actorVisibilityRevision: n,
});

function fixture() {
  const campaignId = randomUUID();
  const contextId = randomUUID();
  const deviceId = randomUUID();
  const controllerSeat = randomUUID();
  const address = {
    returnMode: 'LOCAL_HANDOFF',
    campaignId,
    controllingDeviceId: deviceId,
    controllerSeat,
    claimingPlayerId: randomUUID(),
    label: 'Игрок у окна',
  } as const;
  const handoffId = randomUUID();
  const localImport: LocalImportDelivery = {
    handoffId,
    deliveryId: randomUUID(),
    handoffReceiptId: randomUUID(),
    address,
    offer: {
      candidateId: randomUUID(),
      sourceUuid: 'private-original-id',
      documentChecksum: 'b'.repeat(64),
      name: 'Частный лист',
      offerId: randomUUID(),
      offerRevision: 4,
      authorityRevision: 2,
      signature: 'A'.repeat(86) + '==',
      returnMode: 'LOCAL_HANDOFF',
      returnFormId: 'PLY-030',
      handoffIdOrNull: handoffId,
      receiptOrNull: null,
    },
    admissionOrNull: null,
  };
  const target = {
    kind: 'CANDIDATE',
    targetLocalOwnerId: address.claimingPlayerId,
    targetProfileLabel: address.label,
  } as const;
  const curtain = {
    hostSeatView: 'CURTAIN',
    importPhase: 'CLAIM',
    revision: 3,
    target,
    decision: 'ACTIVATE_TARGET',
    handoffId,
    signedReturnContext: 'signed-return',
  } as const;
  const active: ActiveHostSeat = {
    hostSeatView: 'ACTIVE',
    revision: 4,
    target,
    contextId,
    importHandoffId: handoffId,
    receiptId: localImport.handoffReceiptId,
    networkScopeIdOrNull: null,
  };
  const payload = { contextId, deviceId, campaignId, controllerSeat, localImport };
  const frame: ProjectionSnapshotV2Message = {
    protocolVersion: 2,
    messageType: 'projection.snapshot',
    projectionRole: 'player',
    revisions: rev(4),
    presentation: {
      assignment: { reason: 'RECONNECT', correlationId: randomUUID() },
      layers: [],
      base: {
        formId: 'NET-028',
        formType: 'screen',
        routeTemplate: '/campaigns/:campaignId/imported-candidate/:candidateId/owner-link',
        routeBindings: [campaignId, localImport.offer.candidateId].map((value, parameterIndex) => ({
          value,
          parameterIndex,
          source: 'inherited',
        })),
        availableActionKeys: ['NET-028::CTA::001', 'NET-028::CTA::002'],
        roleFilteredPayload: payload as unknown as JsonObject,
      },
    },
  };
  const snapshot: ConfirmedProjectionSnapshot = {
    hostSeat: active,
    formId: 'NET-028',
    path: '',
    layers: [],
    availableActionKeys: frame.presentation.base.availableActionKeys,
    projection: decodeLocalImportPresentation(frame, caps, active),
    revisions: frame.revisions,
    executableWorkflowCommandIds: caps,
  };
  return { frame, active, snapshot, curtain, localImport };
}

function neutral(view: HostSeatView): ConfirmedProjectionSnapshot {
  return {
    hostSeat: view,
    formId: 'APP-003',
    path: '/local/app-003',
    layers: [],
    availableActionKeys: [],
    projection: { hostSeatView: 'WAITING', revision: view.revision },
    revisions: rev(view.revision),
    executableWorkflowCommandIds: [HOST_SEAT_ACK],
  };
}

function stubOwnerSockets(deviceId: string) {
  const sockets: OwnerSocket[] = [];
  class OwnerSocket {
    static readonly OPEN = 1;
    readyState = 0;
    sent: JsonObject[] = [];
    onopen?: () => void;
    onclose?: (event: { code: number; reason: string }) => void;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      sockets.push(this);
    }
    open() {
      this.readyState = OwnerSocket.OPEN;
      this.onopen?.();
      return this.sent[0]!['requestId'] as string;
    }
    close() {
      this.readyState = 3;
    }
    send(text: string) {
      this.sent.push(JSON.parse(text) as JsonObject);
    }
    receive(message: unknown) {
      this.onmessage?.({ data: JSON.stringify(message) });
    }
    reconnect(next: ProjectionSnapshotV2Message, capabilities: readonly string[]) {
      this.receive({
        messageType: 'session.reconnect.capabilities',
        protocolVersion: 2,
        reconnectRequestId: next.presentation.assignment.correlationId,
        revisions: next.revisions,
        executableWorkflowCommandIds: capabilities,
      });
      this.receive(next);
    }
  }
  vi.stubGlobal('WebSocket', OwnerSocket);
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
  return sockets;
}

afterEach(() => sessionStorage.clear());

describe('host-local imported owner at PLY-030 and NET-028', () => {
  it('lets a neutral waiting tab recover the cancellation curtain without activating its recipient', async () => {
    const { curtain, localImport } = fixture();
    const states: WebClientState[] = [];
    writeHostDelivery({ kind: 'NEUTRAL' });
    const sockets = stubOwnerSockets(localImport.address.controllingDeviceId);
    const client = connectProjection((state) => states.push(state));
    try {
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      const waiting = sockets[0]!;
      const id = waiting.open();
      waiting.reconnect(
        hostSeatSnapshot(
          { hostSeatView: 'WAITING', revision: curtain.revision - 1 },
          id,
          'RECONNECT',
        ),
        [HOST_SEAT_ACK],
      );
      expect(states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: { hostSeat: { hostSeatView: 'WAITING' } },
      });
      const actions = ['PLY-030::CTA::001', 'PLY-030::CTA::008'] as const;
      waiting.receive(hostSeatSnapshot(curtain, randomUUID(), 'HOST_SYSTEM_EVENT', actions));
      const recovery = sockets[1]!;
      const resumeId = recovery.open();
      expect(recovery.sent[0]).toMatchObject({
        operation: 'RESUME',
        deliveryKeyOrNull: null,
        unacknowledgedCommandIds: [],
      });
      recovery.reconnect(hostSeatSnapshot(curtain, resumeId, 'RECONNECT', actions), [
        HOST_SEAT_ACK,
      ]);
      expect(states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: {
          hostSeat: curtain,
          layers: [{ formId: 'PLY-030', availableActionKeys: actions }],
        },
      });
      expect(readHostDelivery()).toEqual({ kind: 'NEUTRAL' });
      expect(sockets.every((s) => s.sent.length === 1)).toBe(true);
      expect(JSON.stringify(states)).not.toContain(localImport.offer.candidateId);
    } finally {
      client.disconnect();
      vi.unstubAllGlobals();
    }
  });

  it.each(['CLAIM', 'ADMISSION', 'PLAYER'] as const)(
    'restores an interrupted %s ACK before publishing any projection and retains the grant through a busy socket',
    async (phase) => {
      const { curtain, localImport, frame, active } = fixture();
      const { controllingDeviceId, controllerSeat } = localImport.address;
      const pending = hostAckDelivery(
        phase === 'PLAYER'
          ? {
              hostSeatView: 'CURTAIN',
              revision: curtain.revision,
              handoffId: curtain.handoffId,
              decision: 'ACTIVATE_TARGET',
              signedReturnContext: curtain.signedReturnContext,
              target: { ...curtain.target, kind: 'PLAYER', localControllerSeatId: controllerSeat },
            }
          : { ...curtain, importPhase: phase },
        rev(curtain.revision),
        randomUUID(),
      );
      writeHostDelivery(pending);
      const states: WebClientState[] = [];
      const sockets = stubOwnerSockets(controllingDeviceId);
      const client = connectProjection((state) => states.push(state));
      try {
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        const probe = sockets[0]!;
        probe.open();
        const commandId = pending.request.commandId;
        const receiptId = active.receiptId;
        const receipt = {
          commandId,
          receiptId,
          revisions: rev(curtain.revision + 1),
          result: { receiptId, handoffId: curtain.handoffId, decision: curtain.decision },
        };
        expect(probe.sent[0]).toMatchObject({
          operation: 'RESUME',
          deliveryKeyOrNull: pending.key,
          unacknowledgedCommandIds: [commandId],
        });
        probe.receive({
          messageType: 'command.replay',
          protocolVersion: 1,
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt,
        });
        const grant = hostAckReceipt(pending, receipt);
        expect(readHostDelivery()).toEqual(grant);
        const resume = {
          operation: 'RESUME',
          deliveryKeyOrNull: pending.key,
          unacknowledgedCommandIds: [],
        };
        const blocked = sockets[1]!;
        blocked.open();
        expect(blocked.sent[0]).toMatchObject(resume);
        vi.useFakeTimers();
        blocked.close();
        blocked.onclose?.({ code: 1013, reason: 'Seat in use' });
        expect(states.at(-1)).toMatchObject({ kind: 'disconnected', code: 1013, snapshot: null });
        expect(readHostDelivery()).toEqual(grant);
        await vi.advanceTimersByTimeAsync(1_000);
        const retry = sockets[2]!;
        const correlationId = retry.open();
        expect(retry.sent[0]).toMatchObject(resume);
        expect(states.some((s) => s.kind === 'ready')).toBe(false);
        expect(sockets.every((s) => s.sent.length === 1)).toBe(true);
        if (phase === 'CLAIM') {
          retry.reconnect(
            {
              ...frame,
              presentation: {
                ...frame.presentation,
                assignment: { correlationId, reason: 'RECONNECT' },
                layers: [hostSeatLayer('PLY-029', active, [])],
              },
            },
            caps,
          );
          expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: active } });
          expect(states.filter((s) => s.kind === 'ready')).toHaveLength(1);
        }
      } finally {
        client.disconnect();
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    },
  );

  it.each(['confirmed', 'absent', 'missing replay', 'forged digest'] as const)(
    'retires NET-028 before writing to the wire and resolves an interrupted command on reload (%s)',
    async (outcome) => {
      const { frame, active, curtain, localImport } = fixture();
      const sockets = stubOwnerSockets(localImport.address.controllingDeviceId);
      const states: WebClientState[] = [];
      const key = 'b'.repeat(64);
      writeHostDelivery({
        kind: 'ACTIVE',
        key,
        receiptId: active.receiptId,
        revision: active.revision,
        targetFingerprint: fingerprint(active.target),
        importFingerprint: fingerprint(curtain.handoffId),
      });
      const open = () => connectProjection((state) => states.push(state));
      let client = open();
      try {
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        const first = sockets[0]!;
        const correlationId = first.open();
        first.reconnect(
          {
            ...frame,
            presentation: {
              ...frame.presentation,
              assignment: { correlationId, reason: 'RECONNECT' },
              layers: [hostSeatLayer('PLY-029', active, [])],
            },
          },
          caps,
        );
        expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'NET-028' } });
        expect(client.requestFormAction('NET-028::CTA::001')).toEqual({ ok: true });
        expect(states.at(-1)).toMatchObject({ kind: 'awaiting-snapshot', localHandoff: true });
        expect(client.requestFormAction('NET-028::CTA::002').ok).toBe(false);
        const command = first.sent[1]!;
        expect(command).toMatchObject({ workflowCommandId: CLAIM_IMPORT, role: 'player' });
        client.disconnect();
        states.length = 0;
        client = open();
        await vi.waitFor(() => expect(sockets).toHaveLength(2));
        const resumed = sockets[1]!;
        const id = resumed.open();
        const commandId = command['commandId'];
        expect(resumed.sent[0]).toMatchObject({
          operation: 'RESUME',
          deliveryKeyOrNull: key,
          pendingImport: { commandId, requestSha256: fingerprint(command) },
          unacknowledgedCommandIds: [commandId],
        });
        if (outcome === 'absent') {
          resumed.receive({
            protocolVersion: 1,
            messageType: 'command.refusal',
            commandId,
            lastLifecycleState: null,
            refusal: { code: 'GUARD_REJECTED' },
            revisions: rev(5),
          });
        } else if (outcome !== 'missing replay') {
          resumed.receive({
            messageType: 'command.replay',
            protocolVersion: 1,
            lifecycleState: 'IDEMPOTENT_REPLAY',
            receipt: {
              commandId,
              receiptId: randomUUID(),
              revisions: rev(4),
              result: {
                requestSha256: outcome === 'forged digest' ? 'f'.repeat(64) : fingerprint(command),
              },
            },
          });
        }
        expect(states.some((s) => s.kind === 'ready')).toBe(false);
        const next =
          outcome === 'absent'
            ? {
                ...curtain,
                revision: 5,
                handoffId: randomUUID(),
              }
            : {
                ...curtain,
                revision: 5,
                handoffId: randomUUID(),
                importPhase: 'GM_RETURN' as const,
                decision: 'RETURN_INITIATOR' as const,
                target: { kind: 'GM' as const },
              };
        resumed.reconnect(
          hostSeatSnapshot(
            next,
            id,
            'RECONNECT',
            outcome === 'absent'
              ? ['PLY-030::CTA::001', 'PLY-030::CTA::008']
              : ['PLY-030::CTA::002'],
          ),
          [HOST_SEAT_ACK],
        );
        if (outcome === 'confirmed' || outcome === 'absent') {
          expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: next } });
          expect(readHostDelivery()).toEqual({ kind: 'NEUTRAL' });
        } else {
          expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
          expect(readHostDelivery()).toMatchObject({ pendingImport: { commandId } });
        }
        expect(resumed.sent.some((m) => m['messageType'] === 'command.request')).toBe(false);
      } finally {
        client.disconnect();
        vi.unstubAllGlobals();
      }
    },
  );

  it('requires the assigned curtain decision and confines cancellation to an unanswered claim', () => {
    const { curtain } = fixture();
    const keys = ['PLY-030::CTA::001', 'PLY-030::CTA::008'] as const;
    expect(checkedHostView(curtain, 'PLY-030', keys, [HOST_SEAT_ACK])).toEqual(curtain);
    for (const invalid of [
      { ...curtain, importPhase: 'ADMISSION' },
      { ...curtain, importPhase: 'GM_RETURN' },
      { ...curtain, decision: 'RETURN_INITIATOR' },
      { ...curtain, bindingPhase: 'TARGET' },
      { ...curtain, candidateId: randomUUID() },
    ])
      expect(() => checkedHostView(invalid, 'PLY-030', keys, [HOST_SEAT_ACK])).toThrow();
    expect(() =>
      checkedHostView(curtain, 'PLY-030', ['PLY-030::CTA::001'], [HOST_SEAT_ACK]),
    ).toThrow();
    const ack = hostAckDelivery(curtain, rev(3), randomUUID());
    writeHostDelivery(ack);
    expect(readHostDelivery()).toEqual(ack);
    expect(ack.request.payload).toMatchObject({
      decision: 'ACTIVATE_TARGET',
      handoffId: curtain.handoffId,
    });
  });

  it('binds a later player transfer to the new ACK without exposing the original import phase', () => {
    const { curtain, active, localImport } = fixture();
    const target = {
      ...curtain.target,
      kind: 'PLAYER' as const,
      localControllerSeatId: localImport.address.controllerSeat,
    };
    const handoffId = randomUUID();
    const commandId = randomUUID();
    const pending = hostAckDelivery(
      {
        hostSeatView: 'CURTAIN',
        revision: 3,
        handoffId,
        target,
        signedReturnContext: curtain.signedReturnContext,
        decision: 'ACTIVATE_TARGET',
      },
      rev(3),
      commandId,
    );
    expect(pending.importPhase).toBeUndefined();
    writeHostDelivery(pending);
    expect(readHostDelivery()).toEqual(pending);
    const player = {
      ...active,
      target,
      contextId: target.targetLocalOwnerId,
      importHandoffId: handoffId,
    };
    const receiptId = active.receiptId;
    const grant = hostAckReceipt(pending, {
      commandId,
      receiptId,
      revisions: rev(4),
      result: { receiptId, handoffId, decision: 'ACTIVATE_TARGET' },
    });
    writeHostDelivery(grant);
    expect(readHostDelivery()).toEqual(grant);
    expect(JSON.stringify(grant)).not.toContain(handoffId);
    for (const proof of [pending, grant]) {
      expect(matchesHostRecipient(proof, player)).toBe(true);
      expect(matchesHostRecipient(proof, { ...player, importHandoffId: curtain.handoffId })).toBe(
        false,
      );
      expect(
        matchesHostRecipient(proof, {
          ...player,
          target: { ...target, localControllerSeatId: randomUUID() },
        }),
      ).toBe(false);
    }
    expect(matchesHostRecipient(grant, { ...player, receiptId: randomUUID() })).toBe(false);
  });

  it('rejects a matching label with another ACK, a private GM field or a remote registration', () => {
    const { active, frame, curtain } = fixture();
    const grant = {
      kind: 'ACTIVE',
      key: 'a'.repeat(64),
      revision: active.revision,
      targetFingerprint: fingerprint(active.target),
      receiptId: active.receiptId,
    } as const;
    expect(matchesHostRecipient(grant, active)).toBe(false);
    expect(
      matchesHostRecipient({ ...grant, importFingerprint: fingerprint(randomUUID()) }, active),
    ).toBe(false);
    expect(
      matchesHostRecipient({ ...grant, importFingerprint: fingerprint(curtain.handoffId) }, active),
    ).toBe(true);
    for (const recipient of [
      undefined,
      { ...active, revision: active.revision + 1 },
      { ...active, target: { ...curtain.target, targetLocalOwnerId: randomUUID() } },
      { ...active, receiptId: randomUUID() },
      { ...active, importHandoffId: randomUUID() },
      { ...active, contextId: randomUUID() },
      { ...active, networkScopeIdOrNull: randomUUID() },
    ])
      expect(() => decodeLocalImportPresentation(frame, caps, recipient)).toThrow();
    for (const field of [
      'stateRevision',
      'projectionRevision',
      'actorVisibilityRevision',
    ] as const) {
      const revisions = { ...frame.revisions, [field]: active.revision - 1 };
      expect(() => decodeLocalImportPresentation({ ...frame, revisions }, caps, active)).toThrow();
    }
    for (const extra of ['gmLocalContextId', 'importedRecipient', 'networkScopeId', 'ownerLink']) {
      const bad = structuredClone(frame);
      Object.assign(bad.presentation.base.roleFilteredPayload, { [extra]: randomUUID() });
      expect(() => decodeLocalImportPresentation(bad, caps, active)).toThrow();
    }
    expect(() =>
      decodeLocalImportPresentation(frame, [...caps, 'UI-CMD-CHAR-IMPORT-COMMIT'], active),
    ).toThrow();
    expect(() => decodeLocalImportPresentation(frame, [HOST_SEAT_ACK], active)).toThrow();
  });

  it('pins the setup issuer from the original OFFER replay and permits a later neutral GM return', () => {
    const { curtain, localImport } = fixture();
    const { address } = localImport;
    const source: ConfirmedProjectionSnapshot = {
      formId: 'CHR-045',
      path: '',
      layers: [],
      hostSetupGm: true,
      revisions: rev(72),
      availableActionKeys: ['CHR-045::CTA::005'],
      projection: {
        campaignId: address.campaignId,
        contextId: randomUUID(),
        importId: randomUUID(),
      },
      executableWorkflowCommandIds: ['UI-CMD-IMPORT-OWNER-OFFER'],
    };
    const command: WorkflowCommandRequestMessage = {
      commandId: randomUUID(),
      protocolVersion: 1,
      messageType: 'command.request',
      role: 'gm',
      commandKind: 'workflow-command',
      workflowCommandId: 'UI-CMD-IMPORT-OWNER-OFFER',
      payload: { selection: { ...address } },
      expectedRevisions: source.revisions,
    };
    const witness = localImportWitness(source, command);
    expect(witness.issuerRevision).toBeNull();
    const receipt = {
      commandId: command.commandId,
      receiptId: randomUUID(),
      revisions: rev(curtain.revision - 1),
      result: { requestSha256: fingerprint(command) },
    };
    const replay = {
      messageType: 'command.replay',
      protocolVersion: 1,
      lifecycleState: 'IDEMPOTENT_REPLAY',
      receipt,
    };
    const confirmed = confirmLocalImport(witness, replay);
    expect(confirmed.issuerRevision).toBe(curtain.revision - 1);
    expect(confirmLocalImport(confirmed, replay)).toEqual(confirmed);
    expect(localImportDestination(confirmed, neutral(curtain), curtain)).toBe(true);
    const gm = {
      ...curtain,
      revision: curtain.revision + 3,
      handoffId: randomUUID(),
      importPhase: 'GM_RETURN',
      decision: 'RETURN_INITIATOR',
      target: { kind: 'GM' },
    } as const;
    expect(localImportDestination(witness, neutral(gm), gm)).toBe(false);
    expect(localImportDestination(confirmed, neutral(gm), gm)).toBe(true);
    const deferred = {
      hostSeatView: 'DEFERRED',
      revision: gm.revision + 1,
      continuations: [
        {
          targetLocalOwnerId: randomUUID(),
          targetProfileLabel: 'Отложенный профиль',
          pendingContinuationId: randomUUID(),
        },
      ],
    } as const;
    expect(localImportDestination(confirmed, neutral(deferred), deferred)).toBe(true);
    expect(localImportDestination(witness, neutral(deferred), deferred)).toBe(false);
    const forged = { ...gm, revision: curtain.revision };
    expect(localImportDestination(confirmed, neutral(forged), forged)).toBe(false);
    expect(localImportDestination(confirmed, source, gm)).toBe(false);
    expect(
      localImportDestination(confirmed, { ...neutral(gm), executableWorkflowCommandIds: caps }, gm),
    ).toBe(false);
    expect(() =>
      confirmLocalImport(confirmed, {
        ...replay,
        receipt: { ...receipt, revisions: rev(curtain.revision) },
      }),
    ).toThrow();
  });

  it.each(['NET-028::CTA::001', 'NET-028::CTA::002'] as const)(
    'restores only the original receipt before returning to the GM on %s',
    (action) => {
      const { snapshot, curtain, localImport, active } = fixture();
      const request = localImportBrowserCommand(
        action,
        randomUUID(),
        snapshot.revisions,
        snapshot.projection,
      );
      const witness = localImportWitness(snapshot, request);
      expect(request.payload).toMatchObject({
        handoffId: curtain.handoffId,
        deliveryId: localImport.deliveryId,
        handoffReceiptId: active.receiptId,
        decision: action === 'NET-028::CTA::001' ? 'CLAIM' : 'DECLINE',
      });
      const grant = {
        kind: 'ACTIVE',
        revision: active.revision,
        key: 'a'.repeat(64),
        receiptId: active.receiptId,
        targetFingerprint: fingerprint(active.target),
        importFingerprint: fingerprint(curtain.handoffId),
        pendingImport: witness,
      } as const;
      writeHostDelivery(grant);
      expect(readHostDelivery()).toEqual(grant);
      const saved = JSON.stringify(Object.entries(sessionStorage));
      for (const privateValue of [
        localImport.offer.name,
        localImport.offer.sourceUuid,
        localImport.offer.candidateId,
        localImport.address.claimingPlayerId,
        localImport.address.label,
        localImport.offer.signature,
      ])
        expect(saved).not.toContain(privateValue);
      const gm = {
        ...curtain,
        revision: 5,
        handoffId: randomUUID(),
        importPhase: 'GM_RETURN',
        decision: 'RETURN_INITIATOR',
        target: { kind: 'GM' },
      } as const;
      expect(localImportDestination(witness, neutral(gm), gm)).toBe(false);
      expect(localImportDestination(witness, neutral(curtain), curtain)).toBe(false);
      const restored = { ...curtain, revision: active.revision + 1, handoffId: randomUUID() };
      expect(localImportDestination(witness, neutral(restored), restored)).toBe(true);
      const receipt = {
        commandId: request.commandId,
        receiptId: randomUUID(),
        revisions: rev(4),
        result: { requestSha256: fingerprint(request) },
      };
      const replay = {
        messageType: 'command.replay',
        protocolVersion: 1,
        lifecycleState: 'IDEMPOTENT_REPLAY',
        receipt,
      };
      const confirmed = confirmLocalImport(witness, replay);
      expect(localImportDestination(confirmed, neutral(curtain), curtain)).toBe(false);
      expect(localImportDestination(confirmed, neutral(restored), restored)).toBe(false);
      expect(localImportDestination(confirmed, neutral(gm), gm)).toBe(true);
      const later = { ...restored, revision: gm.revision + 2, importPhase: 'ADMISSION' as const };
      expect(localImportDestination(confirmed, neutral(later), later)).toBe(true);
      expect(localImportDestination(witness, neutral(later), later)).toBe(false);
      const anotherClaim = { ...restored, revision: later.revision, handoffId: randomUUID() };
      expect(localImportDestination(witness, neutral(anotherClaim), anotherClaim)).toBe(false);
      const stale = { ...gm, revision: active.revision };
      expect(localImportDestination(confirmed, neutral(stale), stale)).toBe(false);
      for (const changed of [
        { ...receipt, commandId: randomUUID() },
        { ...receipt, receiptId: randomUUID() },
        { ...receipt, result: { requestSha256: fingerprint({ ...request, payload: {} }) } },
        { ...receipt, result: { ...receipt.result, offer: localImport.offer } },
      ])
        expect(() => confirmLocalImport(confirmed, { ...replay, receipt: changed })).toThrow();
    },
  );
});
