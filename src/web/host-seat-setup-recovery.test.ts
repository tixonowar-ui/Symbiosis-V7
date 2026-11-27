import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_OWNER_BIND_FINALS,
  HOST_OWNER_PROFILE_CREATE,
  HOST_SEAT_ACK,
  nativeGmArtRequestId,
  type HostOwnerBindPayload,
} from '@shared/host-seat.js';
import {
  CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
  campaignLifecycleGmActions,
  type CampaignLifecycleGmProjection,
} from '@shared/campaign-lifecycle.js';
import {
  decodeClientMessage,
  decodeClientMessageV2,
  decodeClientMessageV3,
  encodeHostMessageV2,
} from '@shared/index.js';
import type {
  HostToClientV2Message,
  ProjectionSnapshotV2Message,
  WorkflowCommandId,
} from '@shared/index.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import {
  campaignLobbyGmActions,
  campaignLobbyGmProjectionValue,
} from '@shared/campaign-lobby-presentation.js';
import lobby from '../../tests/fixtures/campaign-lobby-owner.json';
import {
  hostSeatLayer,
  hostSeatSnapshot,
  hostSeatVector,
} from '../host/host-local-seat-presentation.js';
import { GM_CONTEXT_STORAGE_KEY } from './forms/cmp/campaign-create.js';
import { presentedFormDefinition } from './forms/index.js';
import {
  HOST_DELIVERY_STORAGE,
  hostAckDelivery,
  writeHostDelivery,
} from './forms/ply/host-seat-client.js';
import { connectProjection, WEB_PROTOCOL_VOCABULARY } from './ws-client.js';
import type { ProjectionConnection, WebClientState } from './ws-client.js';

const gmContextId = '00000000-0000-4000-8000-000000000001';
const campaignId = '00000000-0000-4000-8000-000000000002';
const receiptId = '00000000-0000-4000-8000-000000000003';
const deviceId = '00000000-0000-4000-8000-000000000004';
const previous = {
  kind: 'ACTIVE',
  key: 'a'.repeat(64),
  targetFingerprint: reconnectFingerprint({ kind: 'GM' }),
  receiptId,
  revision: 4,
} as const;

class Socket {
  static readonly OPEN = 1;
  static latest: Socket;
  readonly sent: string[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    Socket.latest = this;
  }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.();
    return this.request(0);
  }
  close() {
    this.readyState = 3;
  }
  lost() {
    this.close();
    this.onclose?.(new CloseEvent('close', { code: 1006 }));
  }
  send(text: string) {
    this.sent.push(text);
  }
  request(index: number) {
    const request = decodeClientMessageV3(this.sent[index]!, WEB_PROTOCOL_VOCABULARY);
    if (!request.ok) throw new Error(JSON.stringify(request.refusal));
    return request.value;
  }
  publish(message: HostToClientV2Message) {
    const encoded = encodeHostMessageV2(message, WEB_PROTOCOL_VOCABULARY);
    if (!encoded.ok) throw new Error(JSON.stringify(encoded.refusal));
    this.onmessage?.({ data: encoded.text });
  }
  reconnect(
    snapshot: ProjectionSnapshotV2Message,
    capabilities: readonly WorkflowCommandId[] = [HOST_SEAT_ACK],
  ) {
    this.publish({
      messageType: 'session.reconnect.capabilities',
      protocolVersion: 2,
      reconnectRequestId: snapshot.presentation.assignment.correlationId,
      revisions: snapshot.revisions,
      executableWorkflowCommandIds: capabilities,
    });
    this.publish(snapshot);
  }
  refuse(id: string, revision: number) {
    this.publish({
      protocolVersion: 2,
      messageType: 'navigation.form-action.refusal',
      navigationRequestId: id,
      refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      presentationUnchanged: true,
      revisions: hostSeatVector(revision),
    });
  }
}

const clients: ProjectionConnection[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function start(states: WebClientState[]) {
  const client = connectProjection((state) => states.push(state));
  clients.push(client);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return client;
}

describe('interrupted device-library binding', () => {
  const profile = { targetLocalOwnerId: campaignId, targetProfileLabel: 'Владелец у окна' };
  const row = {
    name: 'Приватный оригинал',
    sourceUuid: '00000000-0000-4000-8000-000000000020',
    finalSnapshotVersion: 3,
    metadataRevision: 1,
    candidateSnapshotChecksum: 'c'.repeat(64),
  };
  const confirm = {
    hostSeatView: 'BIND_CONFIRM',
    profile,
    rows: [row],
    deviceId,
    installationId: 'b'.repeat(64),
    selectorHandoffReceiptId: receiptId,
    signedReturnContext: 'signed-selector-only',
    selectionRevision: 5,
    revision: 5,
  } as const;
  const capabilities = [HOST_SEAT_ACK, HOST_OWNER_BIND_FINALS] as const;
  const submit = async () => {
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
    writeHostDelivery({
      ...previous,
      targetFingerprint: reconnectFingerprint({ kind: 'SELECTOR', ...profile }),
    });
    const states: WebClientState[] = [];
    const client = await start(states);
    const s = Socket.latest;
    s.reconnect(
      hostSeatSnapshot(confirm, resumeId(s), 'RECONNECT', ['APP-003::CTA::008']),
      capabilities,
    );
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: confirm } });
    expect(client.requestFormAction('APP-003::CTA::008')).toEqual({ ok: true });
    expect(states.at(-1)).toEqual({ kind: 'awaiting-snapshot', localHandoff: true });
    const bind = JSON.parse(s.sent[1]!) as { commandId: string; payload: HostOwnerBindPayload };
    expect(bind.payload.selectedFinals.map((r) => r.sourceUuid)).toEqual([row.sourceUuid]);
    const storage = sessionStorage.getItem(HOST_DELIVERY_STORAGE);
    expect(storage).toContain(bind.commandId);
    for (const privateValue of [
      row.name,
      row.sourceUuid,
      row.candidateSnapshotChecksum,
      confirm.signedReturnContext,
      profile.targetProfileLabel,
    ])
      expect(storage).not.toContain(privateValue);
    client.disconnect();
    const recovered: WebClientState[] = [];
    await start(recovered);
    const restarted = Socket.latest;
    const probe = restarted.open();
    expect(probe).toMatchObject({
      messageType: 'host.seat.control',
      deliveryKeyOrNull: previous.key,
      unacknowledgedCommandIds: [bind.commandId],
    });
    if (probe.messageType !== 'host.seat.control' || probe.operation !== 'RESUME')
      throw Error('Expected a selector probe');
    return { restarted, recovered, id: probe.requestId, bind, original: s.sent[1] };
  };

  it.each([false, true])(
    'resubmits the same id and payload only for a byte-identical live selector confirmation (changed=%s)',
    async (changed) => {
      const { restarted, recovered, id, original } = await submit();
      const fresh = changed ? { ...confirm, rows: [{ ...row, metadataRevision: 2 }] } : confirm;
      restarted.reconnect(
        hostSeatSnapshot(fresh, id, 'RECONNECT', ['APP-003::CTA::008']),
        capabilities,
      );
      if (changed) {
        expect(restarted.sent).toHaveLength(1);
        expect(recovered.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: fresh } });
        expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain('pendingBinding');
      } else {
        expect(restarted.sent[1]).toBe(original);
        expect(recovered.some((s) => s.kind === 'ready')).toBe(false);
      }
    },
  );

  it.each(['exact', 'other final', 'other recipient', 'already handed on'] as const)(
    'keeps a recovered binding receipt off the neutral surface (%s)',
    async (change) => {
      const { restarted, recovered, id, bind } = await submit();
      const result = {
        ...profile,
        bindingReceiptId: gmContextId,
        grantId: receiptId,
        pendingContinuationId: deviceId,
        selectedFinals:
          change === 'other final'
            ? [{ ...bind.payload.selectedFinals[0], sourceUuid: deviceId }]
            : bind.payload.selectedFinals,
      };
      restarted.onmessage?.({
        data: JSON.stringify({
          messageType: 'command.replay',
          protocolVersion: 1,
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: {
            commandId: bind.commandId,
            receiptId: gmContextId,
            revisions: hostSeatVector(6),
            result,
          },
        }),
      });
      if (change === 'already handed on') {
        restarted.reconnect(
          hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 8 }, id, 'RECONNECT'),
          [],
        );
      } else if (change !== 'other final') {
        const curtain = {
          hostSeatView: 'CURTAIN',
          target: {
            kind: 'CANDIDATE',
            ...profile,
            targetLocalOwnerId:
              change === 'other recipient' ? deviceId : profile.targetLocalOwnerId,
          },
          bindingPhase: 'TARGET',
          handoffId: receiptId,
          signedReturnContext: 'current-target',
          decision: 'ACTIVATE_TARGET',
          revision: 6,
        } as const;
        restarted.reconnect(
          hostSeatSnapshot(curtain, id, 'RECONNECT', ['PLY-030::CTA::004', 'PLY-030::CTA::005']),
        );
      }
      if (change === 'other final' || change === 'other recipient') {
        expect(restarted.sent).toHaveLength(2);
        expect(decodeClientMessage(restarted.sent[1]!, WEB_PROTOCOL_VOCABULARY)).toEqual({
          ok: true,
          value: {
            messageType: 'protocol.refusal',
            protocolVersion: 1,
            refusal: { code: 'UNRECOGNIZED', path: '$.ordinarySeat', value: null },
            relatedCommandId: null,
          },
        });
        expect(restarted.readyState).toBe(3);
      } else {
        expect(restarted.sent).toHaveLength(1);
      }
      if (change === 'exact')
        expect(recovered.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: {
            hostSeat: { hostSeatView: 'CURTAIN', target: { kind: 'CANDIDATE', ...profile } },
          },
        });
      else if (change === 'already handed on')
        expect(recovered.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { hostSeat: { hostSeatView: 'WAITING' }, availableActionKeys: [] },
        });
      else expect(recovered.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      expect(JSON.stringify(recovered)).not.toContain(row.sourceUuid);
      expect(JSON.stringify(recovered)).not.toContain(row.name);
    },
  );
});

function manage(
  id: string,
  active: boolean,
  revision = 4,
  reason: 'RECONNECT' | 'FORM_ACTION' = 'RECONNECT',
  gmReceipt = receiptId,
  scopeCampaignId = campaignId,
) {
  const snapshot = hostSeatSnapshot(
    { hostSeatView: 'MANAGE', revision, gmContextId, campaignId: scopeCampaignId, seats: [] },
    id,
    reason,
    ['CMP-009::CTA::002'],
  );
  const layers = active
    ? [
        hostSeatLayer(
          'PLY-029',
          {
            hostSeatView: 'ACTIVE',
            revision,
            target: { kind: 'GM' },
            receiptId: gmReceipt,
            contextId: gmContextId,
            networkScopeIdOrNull: null,
          },
          [],
        ),
      ]
    : [];
  return { ...snapshot, presentation: { ...snapshot.presentation, layers } };
}

const setupGrant = {
  kind: 'SETUP',
  key: 'b'.repeat(64),
  gmFingerprint: reconnectFingerprint([campaignId, gmContextId]),
  revision: 10,
} as const;

function resumeId(socket: Socket) {
  const resume = socket.open();
  if (resume.messageType === 'host.seat.control' && resume.operation === 'RESUME')
    return resume.requestId;
  if (resume.messageType === 'campaign.local-context.resume') return resume.reconnectRequestId;
  throw new Error('Expected an owned GM reconnect');
}

const capabilities = [HOST_SEAT_ACK, HOST_OWNER_PROFILE_CREATE] as const;
const nativeCapabilities = [...capabilities, ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS];
function menu(
  id: string,
  options: { dialog?: boolean; projectionRevision?: number; reason?: 'FORM_ACTION' } = {},
): ProjectionSnapshotV2Message {
  const revisions = {
    stateRevision: 4,
    projectionRevision: options.projectionRevision ?? 9,
    actorVisibilityRevision: 3,
  };
  const anchor = {
    contextId: gmContextId,
    campaignId,
    ...revisions,
    campaignRevision: 2,
    settingsRevision: 0,
    campaignStatus: 'PAUSED' as const,
    pauseReasonOrNull: null,
    firstStartCompleted: false,
  };
  const value = {
    ...anchor,
    title: 'Кампания',
    descriptionOrNull: null,
    defaultFutureRollMode: 'MANUAL',
    networkForNextLaunch: {
      hostAddress: '127.0.0.1',
      hostPort: 31770,
      networkInterface: 'loopback',
    },
    activeListenerEndpointOrNull: {
      hostAddress: '127.0.0.1',
      hostPort: 31771,
      networkInterface: 'loopback',
    },
    availableNetworkInterfaces: [
      { hostAddress: '127.0.0.1', networkInterface: 'loopback', family: 'IPv4' },
    ],
    campaignArtChecksumOrNull: null,
    currentCapacity: 3,
    activePlayerCount: 0,
    safeBoundary: true,
    pendingOperationCount: 0,
    clockMode: null,
    checkpointPreview: { campaignRevision: 2, checkpointSha256: 'a'.repeat(64) },
    devices: [],
    commandId: null,
  } satisfies CampaignLifecycleGmProjection;
  return {
    protocolVersion: 2,
    messageType: 'projection.snapshot',
    projectionRole: 'gm',
    revisions,
    presentation: {
      assignment: { reason: options.reason ?? 'RECONNECT', correlationId: id },
      layers: options.dialog
        ? [
            {
              formId: 'CMP-014',
              formType: 'dialog',
              routeTemplate: presentedFormDefinition('CMP-014')!.route,
              routeBindings: [],
              roleFilteredPayload: value,
              availableActionKeys: campaignLifecycleGmActions('CMP-014', value, nativeCapabilities),
            },
          ]
        : [],
      base: {
        formId: 'CMP-008',
        formType: 'screen',
        routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-008',
        routeBindings: [{ parameterIndex: 0, source: 'inherited', value: campaignId }],
        availableActionKeys: options.dialog
          ? []
          : [
              ...campaignLifecycleGmActions('CMP-008', value, nativeCapabilities),
              'CMP-008::CTA::001',
            ],
        roleFilteredPayload: { ...value, currentCampaignLifecycle: anchor },
      },
    },
  };
}

describe('existing owner library reentry', () => {
  const caps = capabilities;
  const owner = { targetLocalOwnerId: campaignId, targetProfileLabel: 'Ира' };
  const peer = { ...owner, targetLocalOwnerId: receiptId };
  function browser() {
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
  }

  function lobbyCursor(
    id: string,
    formId: 'CMP-007' | 'NET-016',
    art: string | null = null,
  ): ProjectionSnapshotV2Message {
    const projection = { ...lobby.gmBeforeStart, campaignArtChecksumOrNull: art };
    const { campaignId, stateRevision, actorVisibilityRevision, projectionRevision } = projection;
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: { stateRevision, actorVisibilityRevision, projectionRevision },
      presentation: {
        assignment: { correlationId: id, reason: 'RECONNECT' },
        base: {
          formId,
          formType: 'screen',
          routeTemplate: presentedFormDefinition(formId)!.route,
          routeBindings: [{ parameterIndex: 0, source: 'inherited', value: campaignId }],
          availableActionKeys: campaignLobbyGmActions(
            formId,
            campaignLobbyGmProjectionValue(projection),
            caps,
          ),
          roleFilteredPayload: projection,
        },
        layers: [],
      },
    };
  }

  it.each(['ACK', 'BIND', 'ENTER_SETUP'] as const)(
    'recovers an unresolved %s before considering another GM ticket',
    async (operation) => {
      browser();
      const grant =
        operation === 'ENTER_SETUP'
          ? { ...setupGrant, previous, sourceRevision: setupGrant.revision }
          : operation === 'ACK'
            ? hostAckDelivery(
                {
                  hostSeatView: 'CURTAIN',
                  handoffId: receiptId,
                  decision: 'ACTIVATE_TARGET',
                  signedReturnContext: 'signed-by-host-for-A',
                  revision: 3,
                  target: { kind: 'CANDIDATE', ...owner },
                },
                hostSeatVector(3),
                deviceId,
              )
            : {
                ...previous,
                targetFingerprint: reconnectFingerprint({ kind: 'SELECTOR', ...owner }),
                pendingBinding: {
                  id: deviceId,
                  payloadFingerprint: 'b'.repeat(64),
                  targetFingerprint: reconnectFingerprint({ kind: 'CANDIDATE', ...owner }),
                  selectionFingerprint: 'c'.repeat(64),
                  revision: previous.revision + 1,
                },
              };
      writeHostDelivery(grant);
      sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
      await start([]);
      expect(Socket.latest.open()).toMatchObject({
        messageType: 'host.seat.control',
        operation: 'RESUME',
        deliveryKeyOrNull: grant.key,
      });
    },
  );

  it.each(['verified', 'wrong GM', 'old active', 'unavailable', 'lost reply'] as const)(
    'requires the separate native GM ticket to replace a previous delivery (%s)',
    async (reply) => {
      browser();
      writeHostDelivery(previous);
      sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
      const states: WebClientState[] = [];
      const client = await start(states);
      const socket = Socket.latest;
      const request = socket.open();
      expect(request).toMatchObject({
        messageType: 'campaign.local-context.resume',
        gmLocalContextId: gmContextId,
        unacknowledgedCommandIds: [],
      });
      if (request.messageType !== 'campaign.local-context.resume')
        throw Error('Expected GM resume');
      expect(socket.sent[0]).not.toContain(previous.key);
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toContain(previous.key);
      const id = request.reconnectRequestId;
      if (reply === 'lost reply') {
        client.disconnect();
        await start(states);
        expect(Socket.latest.open()).toMatchObject({
          messageType: 'campaign.local-context.resume',
        });
      } else if (reply === 'unavailable') {
        socket.reconnect(
          hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 9 }, id, 'RECONNECT'),
          [],
        );
        expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
        expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBeNull();
        client.reconnect();
        expect(Socket.latest.open()).toMatchObject({
          messageType: 'host.seat.control',
          deliveryKeyOrNull: previous.key,
        });
      } else {
        const snapshot =
          reply === 'old active'
            ? manage(id, true)
            : hostSeatSnapshot(
                {
                  hostSeatView: 'MANAGE',
                  revision: 1,
                  gmContextId: reply === 'wrong GM' ? receiptId : gmContextId,
                  campaignId,
                  seats: [],
                },
                id,
                'RECONNECT',
                ['CMP-009::CTA::005'],
              );
        socket.reconnect(snapshot, caps);
        if (reply === 'verified') {
          expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-009' } });
          expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toBeNull();
          expect(client.requestFormAction('CMP-009::CTA::005')).toEqual({ ok: true });
          expect(socket.request(1)).toMatchObject({ operation: 'ENTER_BIND_SETUP' });
          return;
        }
        expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      }
      expect(states.some((s) => s.kind === 'ready')).toBe(false);
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toContain(previous.key);
    },
  );

  it.each(['CMP-007', 'NET-016'] as const)(
    'restores the native GM cursor after a previous delivery (%s)',
    async (formId) => {
      browser();
      writeHostDelivery(previous);
      const ticket = lobby.gmBeforeStart.contextId;
      sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, ticket);
      const states: WebClientState[] = [];
      await start(states);
      const socket = Socket.latest;
      socket.reconnect(lobbyCursor(resumeId(socket), formId), caps);
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId } });
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toBeNull();
      expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBe(ticket);
    },
  );

  it('restores the native GM cursor after a previous delivery and navigates from a dialog to management', async () => {
    browser();
    writeHostDelivery(previous);
    sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
    const states: WebClientState[] = [];
    const client = await start(states);
    const socket = Socket.latest;
    socket.reconnect(menu(resumeId(socket), { dialog: true }), nativeCapabilities);
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CMP-008', layers: [{ formId: 'CMP-014' }] },
    });
    expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toBeNull();
    expect(client.requestFormAction('CMP-014::CTA::003')).toEqual({ ok: true });
    const close = decodeClientMessageV2(socket.sent[1]!, WEB_PROTOCOL_VOCABULARY);
    if (!close.ok || close.value.messageType !== 'navigation.form-action')
      throw Error('Expected native modal navigation');
    socket.publish(
      menu(close.value.navigationRequestId, { projectionRevision: 10, reason: 'FORM_ACTION' }),
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CMP-008', layers: [] },
    });
    expect(client.requestFormAction('CMP-008::CTA::001')).toEqual({ ok: true });
    const open = decodeClientMessageV2(socket.sent[2]!, WEB_PROTOCOL_VOCABULARY);
    if (!open.ok || open.value.messageType !== 'navigation.form-action')
      throw Error('Expected management navigation');
    socket.publish(manage(open.value.navigationRequestId, false, 7, 'FORM_ACTION'));
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CMP-009', layers: [] },
    });
    expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBe(gmContextId);
  });

  it.each([
    'different ticket',
    'foreign dialog',
    'stale receipt',
    'stale pair',
    'unpaired',
  ] as const)(
    'rejects an unconfirmed native GM cursor after a previous delivery (%s)',
    async (variant) => {
      browser();
      writeHostDelivery(previous);
      const ticket = variant === 'different ticket' ? deviceId : gmContextId;
      sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, ticket);
      const states: WebClientState[] = [];
      await start(states);
      const socket = Socket.latest;
      const id = resumeId(socket);
      if (variant === 'stale receipt') {
        socket.reconnect(qr(id, 'correct', true), caps);
      } else {
        const snapshot = menu(id, { dialog: true });
        const { presentation } = snapshot;
        const layer = presentation.layers[0]!;
        if (variant === 'foreign dialog')
          socket.reconnect(
            {
              ...snapshot,
              presentation: {
                ...presentation,
                layers: [
                  {
                    ...layer,
                    roleFilteredPayload: { ...layer.roleFilteredPayload, contextId: receiptId },
                  },
                ],
              },
            },
            nativeCapabilities,
          );
        else if (variant === 'stale pair')
          socket.reconnect(menu(receiptId, { dialog: true }), nativeCapabilities);
        else if (variant === 'unpaired') socket.publish(snapshot);
        else socket.reconnect(snapshot, nativeCapabilities);
      }
      expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      expect(states.some((s) => s.kind === 'ready')).toBe(false);
      expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBe(ticket);
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toContain(previous.key);
    },
  );

  it('keeps a proven native GM ticket through a temporary reconnect refusal', async () => {
    browser();
    writeHostDelivery(previous);
    sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
    const first = await start([]);
    const initial = Socket.latest;
    initial.reconnect(manage(resumeId(initial), false), caps);
    expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toBeNull();
    first.disconnect();
    const states: WebClientState[] = [];
    const client = await start(states);
    const paused = Socket.latest;
    paused.refuse(resumeId(paused), 10);
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
    expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBe(gmContextId);
    expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toBeNull();
    expect(client.reconnect().ok).toBe(true);
    const verified = Socket.latest;
    const request = verified.open();
    if (request.messageType !== 'campaign.local-context.resume') throw Error('Expected GM resume');
    expect(request.gmLocalContextId).toBe(gmContextId);
    verified.reconnect(qr(request.reconnectRequestId, 'correct', false), []);
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-006' } });
  });

  it('binds the native GM artwork bearer to the exact visible art and live resume socket', async () => {
    const projection = { ...lobby.gmBeforeStart, campaignArtChecksumOrNull: 'f'.repeat(64) };
    const { contextId } = projection;
    const path = new URL(
      '/campaign-art/' + contextId + '/' + projection.campaignArtChecksumOrNull,
      window.location.href,
    );
    const fetch = vi.fn((_resource: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify({ deviceId }))),
    );
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', fetch);
    sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, contextId);
    const states: WebClientState[] = [];
    const client = await start(states);
    const socket = Socket.latest;
    const requestId = resumeId(socket);
    const signal = new AbortController().signal;
    expect(client.fetchNativeGmArtwork(path, signal)).toBeNull();
    socket.reconnect(lobbyCursor(requestId, 'NET-016', projection.campaignArtChecksumOrNull), caps);
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'NET-016' } });
    for (const invalid of [
      new URL(path.pathname, 'https://other.example'),
      new URL(path.pathname.replace(contextId, deviceId), path),
      new URL(path.pathname.replace(projection.campaignArtChecksumOrNull, '0'.repeat(64)), path),
      new URL(path.href + '?other=1'),
    ])
      expect(client.fetchNativeGmArtwork(invalid, signal)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await client.fetchNativeGmArtwork(path, signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    const key =
      new Headers(fetch.mock.calls[1]?.[1]?.headers)
        .get('Authorization')
        ?.slice('Bearer '.length) ?? '';
    expect(key).toMatch(/^[0-9a-f]{64}$/u);
    expect(nativeGmArtRequestId(key)).toBe(requestId);
    expect(requestId).not.toContain(key);
    expect(() => nativeGmArtRequestId(requestId)).toThrow();
    expect(JSON.stringify(states) + JSON.stringify(sessionStorage)).not.toContain(key);
    socket.lost();
    expect(client.fetchNativeGmArtwork(path, signal)).toBeNull();
    client.disconnect();
    await start([]);
    expect(resumeId(Socket.latest)).not.toBe(requestId);
  });

  it.each(['selected', 'other profile', 'binding target'] as const)(
    'sends standard navigation and checks the selected recipient on the reentry curtain (%s)',
    async (reply) => {
      browser();
      writeHostDelivery(setupGrant);
      const states: WebClientState[] = [];
      const client = await start(states);
      const socket = Socket.latest;
      socket.reconnect(
        hostSeatSnapshot(
          {
            hostSeatView: 'SETUP',
            bindingExisting: true,
            revision: 10,
            profiles: [owner, peer],
            selectedProfileOrNull: owner,
          },
          resumeId(socket),
          'RECONNECT',
          ['APP-003::CTA::015'],
        ),
        caps,
      );
      expect(client.requestFormAction('APP-003::CTA::013').ok).toBe(false);
      expect(client.requestFormAction('APP-003::CTA::015')).toEqual({ ok: true });
      expect(states.at(-1)).toMatchObject({ kind: 'awaiting-snapshot', localHandoff: true });
      const navigation = decodeClientMessageV2(socket.sent[1]!, WEB_PROTOCOL_VOCABULARY);
      if (!navigation.ok || navigation.value.messageType !== 'navigation.form-action')
        throw Error('Expected ordinary navigation');
      expect(navigation.value).toMatchObject({
        sourceFormId: 'APP-003',
        actionKey: 'APP-003::CTA::015',
        expectedProjectionRevision: 10,
      });
      const curtain = {
        hostSeatView: 'CURTAIN',
        revision: 11,
        handoffId: receiptId,
        decision: 'ACTIVATE_TARGET',
        signedReturnContext: 'signed-by-host-for-B',
        target: { kind: 'CANDIDATE', ...(reply === 'other profile' ? peer : owner) },
        ...(reply === 'binding target' ? { bindingPhase: 'TARGET' as const } : {}),
      } as const;
      socket.publish(
        hostSeatSnapshot(curtain, navigation.value.navigationRequestId, 'FORM_ACTION', [
          'PLY-030::CTA::004',
        ]),
      );
      if (reply !== 'selected') {
        expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
        return;
      }
      client.disconnect();
      const afterReload: WebClientState[] = [];
      const fresh = await start(afterReload);
      const resumed = Socket.latest;
      resumed.reconnect(
        hostSeatSnapshot(curtain, resumeId(resumed), 'RECONNECT', [
          'PLY-030::CTA::004',
          'PLY-030::CTA::008',
        ]),
        caps,
      );
      expect(afterReload.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: curtain } });
      expect(resumed.sent).toHaveLength(1);
      expect(fresh.requestFormAction('PLY-030::CTA::004')).toEqual({ ok: true });
      expect(resumed.sent[1]).toContain('ACTIVATE_TARGET');
    },
  );
});

function qr(
  id: string,
  field: 'correct' | 'context' | 'device',
  badge: boolean,
): ProjectionSnapshotV2Message {
  const definition = presentedFormDefinition('CMP-006')!;
  if (definition.type !== 'screen') throw new Error('Expected campaign QR screen');
  return {
    protocolVersion: 2,
    messageType: 'projection.snapshot',
    projectionRole: 'gm',
    revisions: hostSeatVector(0),
    presentation: {
      assignment: { reason: 'RECONNECT', correlationId: id },
      base: {
        formId: 'CMP-006',
        formType: 'screen',
        routeTemplate: definition.route,
        routeBindings: [{ parameterIndex: 0, source: 'inherited', value: campaignId }],
        availableActionKeys: ['CMP-006::CTA::001', 'CMP-006::CTA::002'],
        roleFilteredPayload: {
          gmLocalContextId: field === 'context' ? receiptId : gmContextId,
          hostDeviceId: field === 'device' ? receiptId : deviceId,
          masterAuthorityRevision: 0,
          routeIdentityKind: 'CAMPAIGN',
          campaignId,
          sourceCampaignDraftId: receiptId,
          status: 'PAUSED',
          createdAt: '2026-10-30T00:00:00.000Z',
          hostAddress: '192.168.1.20',
          hostPort: 3000,
          networkInterface: 'actual-fixture-interface',
          qrPayload: `http://192.168.1.20:3000/?campaignId=${campaignId}`,
          activePlayerCapacity: 3,
          creationReceiptId: 'original-create-receipt',
          creationCommandId: 'original-create-command',
          hostBindRecovery: { status: 'RESERVED', reasonCode: null },
        },
      },
      layers: badge
        ? [
            hostSeatLayer(
              'PLY-029',
              {
                hostSeatView: 'ACTIVE',
                revision: 11,
                target: { kind: 'GM' },
                contextId: gmContextId,
                receiptId,
                networkScopeIdOrNull: null,
              },
              [],
            ),
          ]
        : [],
    },
  };
}

it.each(['waiting', 'action', 'layer', 'setup', 'management', 'extra capability'] as const)(
  'accepts only an actionless waiting screen after an empty handoff negotiation (%s)',
  async (variant) => {
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
    writeHostDelivery({ kind: 'NEUTRAL' });
    const states: WebClientState[] = [];
    await start(states);
    const socket = Socket.latest;
    const id = resumeId(socket);
    const revision = 4;
    const waiting = hostSeatSnapshot({ hostSeatView: 'WAITING', revision }, id, 'RECONNECT');
    const snapshot =
      variant === 'management'
        ? manage(id, true, revision)
        : variant === 'setup'
          ? hostSeatSnapshot(
              { hostSeatView: 'SETUP', profiles: [], selectedProfileOrNull: null, revision },
              id,
              'RECONNECT',
            )
          : variant === 'layer'
            ? hostSeatSnapshot({ hostSeatView: 'GM_ONLY', revision }, id, 'RECONNECT', [
                'PLY-027::CTA::001',
              ])
            : variant === 'action'
              ? hostSeatSnapshot({ hostSeatView: 'WAITING', revision }, id, 'RECONNECT', [
                  'APP-003::CTA::005',
                ])
              : waiting;
    socket.reconnect(
      snapshot,
      variant === 'extra capability' ? ['UI-CMD-CAMPAIGN-SETTINGS-SET'] : [],
    );
    if (variant === 'waiting') {
      expect(states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: {
          formId: 'APP-003',
          hostSeat: { hostSeatView: 'WAITING', revision },
          availableActionKeys: [],
          executableWorkflowCommandIds: [],
          layers: [],
        },
      });
      expect(socket.sent).toHaveLength(1);
    } else {
      expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      expect(states.some((s) => s.kind === 'ready')).toBe(false);
    }
  },
);

it.each(['managed setup', 'ordinary GM'] as const)(
  'checks an untagged campaign QR against the actual reconnect negotiation (%s)',
  async (entry) => {
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
    if (entry === 'managed setup') writeHostDelivery(setupGrant);
    else sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
    const states: WebClientState[] = [];
    await start(states);
    const socket = Socket.latest;
    const request = socket.open();
    if (entry === 'managed setup') {
      expect(request).toMatchObject({
        messageType: 'host.seat.control',
        deliveryKeyOrNull: setupGrant.key,
      });
      if (request.messageType !== 'host.seat.control' || request.operation !== 'RESUME')
        throw new Error('Expected a managed resume');
      socket.reconnect(qr(request.requestId, 'correct', false), []);
      expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      expect(states.some((state) => state.kind === 'ready')).toBe(false);
    } else {
      if (request.messageType !== 'campaign.local-context.resume')
        throw new Error('Expected a native GM resume');
      socket.reconnect(qr(request.reconnectRequestId, 'correct', false), []);
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-006' } });
    }
  },
);

describe('ordinary GM disconnected seat privacy', () => {
  function foreground() {
    const channels = new Set<LocalChannel>();
    const notices: unknown[] = [];
    class LocalChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(readonly name: string) {
        channels.add(this);
      }
      close() {
        channels.delete(this);
      }
      postMessage(value: unknown) {
        notices.push(value);
        for (const channel of channels) {
          if (channel !== this && channel.name === this.name)
            channel.onmessage?.(new MessageEvent('message', { data: structuredClone(value) }));
        }
      }
    }
    vi.stubGlobal('BroadcastChannel', LocalChannel);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
    sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
    return { hasFocus, hidden, visibility, notices };
  }
  async function ordinary() {
    const states: WebClientState[] = [];
    const client = await start(states);
    const socket = Socket.latest;
    socket.reconnect(menu(resumeId(socket)), nativeCapabilities);
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
    return { states, client, socket };
  }
  async function enterFromSibling() {
    const sender = await start([]);
    const socket = Socket.latest;
    socket.reconnect(manage(resumeId(socket), false), capabilities);
    expect(sender.requestFormAction('CMP-009::CTA::002')).toEqual({ ok: true });
    const enter = socket.request(1);
    if (enter.messageType !== 'host.seat.control' || enter.operation !== 'ENTER_SETUP')
      throw new Error('Missing GM setup');
    return { socket, enter };
  }
  it('withdraws the private invitation QR even when the disconnected GM window stays in focus', async () => {
    foreground();
    const states: WebClientState[] = [];
    await start(states);
    const socket = Socket.latest;
    socket.reconnect(qr(resumeId(socket), 'correct', false), capabilities);
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-006' } });
    socket.lost();
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
  });
  it.each(['confirmed', 'response lost'] as const)(
    'withdraws a disconnected peer when another window enters setup (%s)',
    async (delivery) => {
      const { notices } = foreground();
      const peer = await ordinary();
      peer.socket.lost();
      expect(peer.states.at(-1)).toMatchObject({
        kind: 'disconnected',
        snapshot: { formId: 'CMP-008' },
      });
      const { socket, enter } = await enterFromSibling();
      const setup = {
        hostSeatView: 'SETUP',
        revision: 5,
        profiles: [],
        selectedProfileOrNull: null,
      } as const;
      if (delivery === 'confirmed') {
        socket.publish(hostSeatSnapshot(setup, enter.requestId, 'FORM_ACTION'));
        const verified = Socket.latest;
        verified.reconnect(hostSeatSnapshot(setup, resumeId(verified), 'RECONNECT'), capabilities);
      } else {
        socket.lost();
      }
      expect(notices.length).toBeGreaterThan(0);
      expect(notices.every((notice) => notice === null)).toBe(true);
      expect(peer.states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
      expect(peer.client.requestFormAction('CMP-008::CTA::001').ok).toBe(false);
      expect(peer.client.reconnect().ok).toBe(true);
      const waiting = Socket.latest;
      const request = waiting.open();
      expect(request).not.toMatchObject({ deliveryKeyOrNull: enter.deliveryKey });
      const id =
        request.messageType === 'campaign.local-context.resume'
          ? request.reconnectRequestId
          : request.messageType === 'host.seat.control' && request.operation === 'RESUME'
            ? request.requestId
            : null;
      if (!id) throw new Error('Missing separate peer reconnect');
      waiting.reconnect(
        hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 5 }, id, 'RECONNECT'),
      );
      expect(peer.states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: { hostSeat: { hostSeatView: 'WAITING' } },
      });
    },
  );
  it('keeps a live GM editor mounted when the host refuses the other window’s setup', async () => {
    const { notices } = foreground();
    const peer = await ordinary();
    const published = peer.states.length;
    const { socket, enter } = await enterFromSibling();
    expect(notices).toEqual([null]);
    socket.refuse(enter.requestId, 4);
    // An intervening state would unmount the editor and discard its unsaved inputs.
    expect(peer.states).toHaveLength(published);
    expect(peer.socket.readyState).toBe(Socket.OPEN);
    expect(peer.client.requestFormAction('CMP-008::CTA::001').ok).toBe(true);
  });

  it('withdraws on transport loss after a notice and trusts a fresh GM resume', async () => {
    foreground();
    const peer = await ordinary();
    await enterFromSibling();
    expect(peer.socket.readyState).toBe(Socket.OPEN);
    peer.socket.lost();
    expect(peer.states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
    expect(peer.client.reconnect().ok).toBe(true);
    const fresh = Socket.latest;
    fresh.reconnect(menu(resumeId(fresh)), nativeCapabilities);
    expect(peer.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
    fresh.lost();
    expect(peer.states.at(-1)).toMatchObject({
      kind: 'disconnected',
      snapshot: { formId: 'CMP-008' },
    });
  });

  it.each(['cold', 'withdrawn'] as const)(
    'withdraws an offline GM reply when setup was announced during a %s resume',
    async (initial) => {
      foreground();
      const states: WebClientState[] = [];
      const client = await start(states);
      let socket = Socket.latest;
      if (initial === 'withdrawn') {
        socket.reconnect(qr(resumeId(socket), 'correct', false), capabilities);
        socket.lost();
        expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
        expect(client.reconnect().ok).toBe(true);
        socket = Socket.latest;
      }
      const request = socket.open();
      if (request.messageType !== 'campaign.local-context.resume')
        throw new Error('Expected a native GM reconnect');
      await enterFromSibling();
      socket.reconnect(menu(request.reconnectRequestId), nativeCapabilities);
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
      socket.lost();
      expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
      expect(client.requestFormAction('CMP-008::CTA::001').ok).toBe(false);

      expect(client.reconnect().ok).toBe(true);
      const fresh = Socket.latest;
      const id = resumeId(fresh);
      if (initial === 'cold') {
        fresh.reconnect(menu(id), nativeCapabilities);
        fresh.lost();
        expect(states.at(-1)).toMatchObject({
          kind: 'disconnected',
          snapshot: { formId: 'CMP-008' },
        });
      } else {
        fresh.reconnect(
          hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 5 }, id, 'RECONNECT'),
        );
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { hostSeat: { hostSeatView: 'WAITING' }, availableActionKeys: [] },
        });
      }
    },
  );

  it('retires a live GM on the host’s WAITING event and resumes the neutral screen', async () => {
    foreground();
    const peer = await ordinary();
    const { enter } = await enterFromSibling();
    expect(peer.socket.readyState).toBe(Socket.OPEN);
    const waiting = { hostSeatView: 'WAITING', revision: 5 } as const;
    peer.socket.publish(hostSeatSnapshot(waiting, enter.requestId, 'HOST_SYSTEM_EVENT'));
    expect(peer.socket.readyState).not.toBe(Socket.OPEN);
    const fresh = Socket.latest;
    const request = fresh.open();
    if (request.messageType !== 'host.seat.control' || request.operation !== 'RESUME')
      throw new Error('Missing neutral resume');
    expect(request.deliveryKeyOrNull).toBeNull();
    fresh.reconnect(hostSeatSnapshot(waiting, request.requestId, 'RECONNECT'));
    expect(peer.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: waiting } });
  });

  it('withdraws the foreground GM on loss when local revocation cannot be observed', async () => {
    foreground();
    vi.stubGlobal('BroadcastChannel', undefined);
    const peer = await ordinary();
    peer.socket.lost();
    expect(peer.states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
  });

  it('hides the retained view while an already requested reconnect awaits its host', async () => {
    foreground();
    const peer = await ordinary();
    peer.socket.lost();
    expect(peer.states.at(-1)).toMatchObject({
      kind: 'disconnected',
      snapshot: { formId: 'CMP-008' },
    });
    expect(peer.client.reconnect().ok).toBe(true);
    const connecting = Socket.latest;
    await enterFromSibling();
    expect(connecting.readyState).toBe(0);
    expect(peer.states.at(-1)).toMatchObject({ kind: 'awaiting-snapshot', localHandoff: true });
    connecting.reconnect(
      hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 5 }, resumeId(connecting), 'RECONNECT'),
    );
    expect(peer.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { hostSeat: { hostSeatView: 'WAITING' } },
    });
  });

  it.each(['blur after loss', 'hidden after loss', 'already blurred', 'already hidden'] as const)(
    'withdraws the private view and waits for host authority when the window was %s',
    async (mode) => {
      const { hasFocus, hidden, visibility } = foreground();
      const { states, client, socket } = await ordinary();
      const setBackground = () => {
        if (mode.includes('blur')) {
          hasFocus.mockReturnValue(false);
          window.dispatchEvent(new Event('blur'));
        } else {
          hidden.mockReturnValue(true);
          visibility.mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        }
      };
      vi.useFakeTimers();
      if (mode.startsWith('already')) setBackground();
      socket.lost();
      if (!mode.startsWith('already')) {
        expect(states.at(-1)).toMatchObject({
          kind: 'disconnected',
          snapshot: { formId: 'CMP-008' },
        });
        setBackground();
      }
      expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
      expect(client.requestFormAction('CMP-008::CTA::001').ok).toBe(false);
      states.length = 0;
      hasFocus.mockReturnValue(true);
      hidden.mockReturnValue(false);
      visibility.mockReturnValue('visible');
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(1100);
      expect(states.some((s) => s.kind === 'ready')).toBe(false);
      let fresh = Socket.latest;
      if (fresh === socket) {
        expect(client.reconnect()).toEqual({ ok: true });
        fresh = Socket.latest;
      }
      fresh.reconnect(
        hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 1 }, resumeId(fresh), 'RECONNECT'),
      );
      expect(states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: { hostSeat: { hostSeatView: 'WAITING' } },
      });
      expect(states.some((s) => s.kind === 'ready' && s.snapshot.formId === 'CMP-008')).toBe(false);
    },
  );
});

describe('setup grant review', () => {
  const states: WebClientState[] = [];
  const open = async () => {
    states.length = 0;
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
    return start(states);
  };
  it.each([
    'waiting',
    'refused',
    'stale after reload',
    'current',
    'stale GM-only',
    'committed after reload',
  ] as const)(
    'checks the seat revision observed before probing the prior GM (%s)',
    async (scenario) => {
      writeHostDelivery({ ...setupGrant, previous });
      const client = await open();
      const probe = Socket.latest;
      const id = resumeId(probe);
      if (scenario === 'refused' || scenario === 'committed after reload') probe.refuse(id, 11);
      else
        probe.reconnect(
          hostSeatSnapshot(
            { hostSeatView: 'WAITING', revision: scenario === 'stale after reload' ? 12 : 11 },
            id,
            'RECONNECT',
          ),
        );
      const fallback = Socket.latest;
      expect(fallback).not.toBe(probe);
      if (scenario === 'stale after reload' || scenario === 'committed after reload') {
        client.disconnect();
        await start(states);
        const again = Socket.latest;
        const probeId = resumeId(again);
        const committed = scenario === 'committed after reload';
        again.reconnect(
          hostSeatSnapshot(
            { hostSeatView: 'SETUP', profiles: [], selectedProfileOrNull: null, revision: 11 },
            probeId,
            'RECONNECT',
          ),
        );
        expect(states.at(-1)?.kind).toBe(committed ? 'ready' : 'protocol-error');
        return;
      }
      const fallbackId = resumeId(fallback);
      if (scenario === 'stale GM-only') {
        fallback.reconnect(
          hostSeatSnapshot({ hostSeatView: 'GM_ONLY', revision: 10 }, fallbackId, 'RECONNECT'),
        );
      } else fallback.reconnect(manage(fallbackId, true, scenario === 'current' ? 11 : 4));
      expect(states.at(-1)?.kind).toBe(scenario === 'current' ? 'ready' : 'protocol-error');
      if (scenario !== 'current') expect(states.some((s) => s.kind === 'ready')).toBe(false);
      if (scenario === 'current') {
        client.disconnect();
        states.length = 0;
        await start(states);
        const returned = Socket.latest;
        returned.reconnect(manage(resumeId(returned), true, 10));
        expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      }
    },
  );
  it.each(['correct', 'context', 'device'] as const)(
    'binds acknowledged GM campaign QR to the installation and context (%s)',
    async (field) => {
      writeHostDelivery(previous);
      await open();
      const socket = Socket.latest;
      socket.reconnect(qr(resumeId(socket), field, true));
      expect(states.at(-1)?.kind).toBe(field === 'correct' ? 'ready' : 'protocol-error');
      if (field !== 'correct') expect(states.some((s) => s.kind === 'ready')).toBe(false);
    },
  );
  it('retains the revision from the original ENTER_SETUP refusal across reload', async () => {
    writeHostDelivery(previous);
    const client = await open();
    const active = Socket.latest;
    active.reconnect(manage(resumeId(active), true, 10));
    expect(client.requestFormAction('CMP-009::CTA::002')).toEqual({ ok: true });
    const enter = active.request(1);
    if (enter.messageType !== 'host.seat.control' || enter.operation !== 'ENTER_SETUP')
      throw new Error('Missing setup control');
    active.refuse(enter.requestId, 12);
    client.disconnect();
    await start(states);
    const probe = Socket.latest;
    probe.reconnect(
      hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 11 }, resumeId(probe), 'RECONNECT'),
    );
    expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
  });
  it.each(['BOOTSTRAP', 'SETUP'] as const)(
    'recovers the original %s QR with its own business revision',
    async (kind) => {
      writeHostDelivery({
        ...setupGrant,
        previous:
          kind === 'BOOTSTRAP' ? { kind, gmContextId } : { ...setupGrant, key: 'c'.repeat(64) },
      });
      await open();
      const probe = Socket.latest;
      probe.refuse(resumeId(probe), 11);
      const fallback = Socket.latest;
      expect(fallback).not.toBe(probe);
      fallback.reconnect(qr(resumeId(fallback), 'correct', false));
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-006' } });
    },
  );
});

describe.each(['bootstrap', 'acknowledged GM'] as const)(
  'ENTER_SETUP delivery from %s',
  (source) => {
    it.each([
      'refused',
      'lost before commit',
      'committed reply lost',
      'foreign recovery scope',
      'inconclusive recovery',
    ] as const)(
      'restores only the host-confirmed holder after the request was %s',
      async (scenario) => {
        vi.stubGlobal('WebSocket', Socket);
        vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
        const active = source === 'acknowledged GM';
        if (active) writeHostDelivery(previous);
        else sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, gmContextId);
        const states: WebClientState[] = [];
        const client = await start(states);
        const socket = Socket.latest;
        const sourceResume = socket.open();
        const id =
          sourceResume.messageType === 'campaign.local-context.resume'
            ? sourceResume.reconnectRequestId
            : sourceResume.messageType === 'host.seat.control' &&
                sourceResume.operation === 'RESUME'
              ? sourceResume.requestId
              : null;
        if (id === null) throw new Error('Unexpected GM resume');
        socket.reconnect(manage(id, active));
        expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-009' } });
        expect(client.requestFormAction('CMP-009::CTA::002')).toEqual({ ok: true });
        const enter = socket.request(1);
        if (enter.messageType !== 'host.seat.control' || enter.operation !== 'ENTER_SETUP')
          throw new Error('Missing setup request');
        expect(states.at(-1)).toMatchObject({ kind: 'awaiting-snapshot' });
        states.length = 0;
        if (scenario === 'refused') socket.refuse(enter.requestId, 4);
        else {
          client.disconnect();
          await start(states);
        }
        const probe = Socket.latest;
        expect(probe).not.toBe(socket);
        const candidate = probe.open();
        if (candidate.messageType !== 'host.seat.control' || candidate.operation !== 'RESUME')
          throw new Error('Missing setup recovery probe');
        expect(candidate.deliveryKeyOrNull).toBe(enter.deliveryKey);
        if (scenario === 'committed reply lost') {
          probe.reconnect(
            hostSeatSnapshot(
              { hostSeatView: 'SETUP', revision: 5, profiles: [], selectedProfileOrNull: null },
              candidate.requestId,
              'RECONNECT',
            ),
          );
          expect(states.at(-1)).toMatchObject({
            kind: 'ready',
            snapshot: { hostSeat: { hostSeatView: 'SETUP' } },
          });
          expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain(
            active ? previous.key : gmContextId,
          );
          return;
        }
        if (active && scenario !== 'inconclusive recovery')
          probe.reconnect(
            hostSeatSnapshot(
              { hostSeatView: 'WAITING', revision: 4 },
              candidate.requestId,
              'RECONNECT',
            ),
          );
        else probe.refuse(candidate.requestId, 4);
        const recovery = Socket.latest;
        expect(recovery).not.toBe(probe);
        const restored = recovery.open();
        const expected = active
          ? {
              messageType: 'host.seat.control',
              operation: 'RESUME',
              deliveryKeyOrNull: previous.key,
            }
          : { messageType: 'campaign.local-context.resume', gmLocalContextId: gmContextId };
        expect(restored).toMatchObject(expected);
        expect(states.some((state) => state.kind === 'ready')).toBe(false);
        const recoveryId =
          restored.messageType === 'campaign.local-context.resume'
            ? restored.reconnectRequestId
            : restored.messageType === 'host.seat.control' && restored.operation === 'RESUME'
              ? restored.requestId
              : null;
        if (!recoveryId) throw new Error('Missing GM proof');
        if (scenario === 'inconclusive recovery') {
          recovery.reconnect(
            hostSeatSnapshot({ hostSeatView: 'WAITING', revision: 4 }, recoveryId, 'RECONNECT'),
          );
          expect(states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
          expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).toContain(enter.deliveryKey);
          return;
        }
        if (scenario === 'foreign recovery scope') {
          recovery.reconnect(manage(recoveryId, active, 4, 'RECONNECT', receiptId, deviceId));
          expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
          expect(states.some((state) => state.kind === 'ready')).toBe(false);
          return;
        }
        recovery.reconnect(manage(recoveryId, active));
        expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-009' } });
        expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE) ?? '').not.toContain(
          enter.deliveryKey,
        );
      },
    );
  },
);

describe('ENTER_SETUP delivery after a prior GM acknowledgement', () => {
  it.each(['cancel setup', 'zero players', 'changed receipt'] as const)(
    'checks the original GM receipt with the new key after reload (%s)',
    async (scenario) => {
      vi.stubGlobal('WebSocket', Socket);
      vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ deviceId }))));
      writeHostDelivery(previous);
      const states: WebClientState[] = [];
      const client = await start(states);
      const socket = Socket.latest;
      const first = socket.open();
      if (first.messageType !== 'host.seat.control' || first.operation !== 'RESUME')
        throw new Error('Missing original grant');
      socket.reconnect(manage(first.requestId, true));
      expect(client.requestFormAction('CMP-009::CTA::002')).toEqual({ ok: true });
      const enter = socket.request(1);
      if (enter.messageType !== 'host.seat.control' || enter.operation !== 'ENTER_SETUP')
        throw new Error('Missing setup request');
      const setup = {
        hostSeatView: 'SETUP',
        revision: 5,
        profiles: [],
        selectedProfileOrNull: null,
      } as const;
      const actions = ['APP-003::CTA::004', 'APP-003::CTA::005'] as const;
      socket.publish(hostSeatSnapshot(setup, enter.requestId, 'FORM_ACTION', actions));
      client.disconnect();
      const reloaded = await start(states);
      let fresh = Socket.latest;
      const probe = fresh.open();
      if (probe.messageType !== 'host.seat.control' || probe.operation !== 'RESUME')
        throw new Error('Missing setup grant');
      expect(probe.deliveryKeyOrNull).toBe(enter.deliveryKey);
      fresh.reconnect(hostSeatSnapshot(setup, probe.requestId, 'RECONNECT', actions));
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain(previous.key);
      const nativeCaps = [HOST_SEAT_ACK, 'UI-CMD-CAMPAIGN-SETTINGS-SET'] as const;
      const reconnectGm = (snapshot: (id: string) => ProjectionSnapshotV2Message) => {
        expect(Socket.latest).not.toBe(fresh);
        fresh = Socket.latest;
        const resume = fresh.open();
        if (resume.messageType !== 'host.seat.control' || resume.operation !== 'RESUME')
          throw new Error('Expected a fresh GM capability negotiation');
        expect(resume.deliveryKeyOrNull).toBe(enter.deliveryKey);
        fresh.reconnect(snapshot(resume.requestId), nativeCaps);
      };
      const navigation = (action: Parameters<ProjectionConnection['requestFormAction']>[0]) => {
        expect(reloaded.requestFormAction(action)).toEqual({ ok: true });
        const decoded = decodeClientMessageV2(fresh.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY);
        if (!decoded.ok || decoded.value.messageType !== 'navigation.form-action')
          throw new Error('Missing navigation');
        return decoded.value.navigationRequestId;
      };
      let id = navigation(scenario === 'zero players' ? 'APP-003::CTA::004' : 'APP-003::CTA::005');
      if (scenario === 'zero players') {
        fresh.publish(
          hostSeatSnapshot({ hostSeatView: 'GM_ONLY', revision: 6 }, id, 'FORM_ACTION', [
            'PLY-027::CTA::001',
          ]),
        );
        reconnectGm((requestId) =>
          hostSeatSnapshot({ hostSeatView: 'GM_ONLY', revision: 6 }, requestId, 'RECONNECT', [
            'PLY-027::CTA::001',
          ]),
        );
        id = navigation('PLY-027::CTA::001');
      }
      fresh.publish(
        manage(id, true, 6, 'FORM_ACTION', scenario === 'changed receipt' ? deviceId : receiptId),
      );
      if (scenario === 'changed receipt') {
        expect(states.at(-1)?.kind).toBe('protocol-error');
        return;
      }
      if (scenario === 'cancel setup') reconnectGm((requestId) => manage(requestId, true, 6));
      expect(states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: {
          formId: 'CMP-009',
          hostActive: { receiptId },
          executableWorkflowCommandIds: nativeCaps,
        },
      });
      reloaded.disconnect();
      const returnedClient = await start(states);
      const returned = Socket.latest;
      const resumed = returned.open();
      if (resumed.messageType !== 'host.seat.control' || resumed.operation !== 'RESUME')
        throw new Error('Missing returned GM proof');
      expect(resumed.deliveryKeyOrNull).toBe(enter.deliveryKey);
      if (scenario === 'zero players') {
        returned.reconnect(
          hostSeatSnapshot(
            { hostSeatView: 'GM_ONLY', revision: 6 },
            resumed.requestId,
            'RECONNECT',
            ['PLY-027::CTA::001'],
          ),
        );
        expect(returnedClient.requestFormAction('PLY-027::CTA::001')).toEqual({ ok: true });
        const decoded = decodeClientMessageV2(returned.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY);
        if (!decoded.ok || decoded.value.messageType !== 'navigation.form-action')
          throw new Error('Missing GM return');
        returned.publish(manage(decoded.value.navigationRequestId, true, 6, 'FORM_ACTION'));
      } else returned.reconnect(manage(resumed.requestId, true, 6));
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-009' } });
    },
  );
});
