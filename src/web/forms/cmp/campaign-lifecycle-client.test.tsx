import { gmDecisionDestination, type ConfirmedProjectionSnapshot } from '../../ws-client.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject, CommandReceipt } from '@shared/wire-protocol.js';
import { HOST_SEAT_ACK } from '@shared/host-seat.js';
import { reconnectFingerprint } from '@shared/reconnect-fingerprint.js';
import { checkpointNavigationValue } from '@shared/campaign-checkpoint-history.js';
import { hostSeatLayer, hostSeatSnapshot } from '../../../host/host-local-seat-presentation.js';
import { HOST_DELIVERY_STORAGE, readHostDelivery } from '../ply/host-seat-client.js';
import {
  CAMPAIGN_LIFECYCLE_WORKFLOW_IDS as caps,
  campaignLifecycleGmActions,
  campaignLifecycleGmReceipt,
  campaignLifecycleGmRequest,
  campaignLifecyclePendingRequest,
  type CampaignLifecycleForm,
  type CampaignLifecycleGmProjection,
} from '@shared/campaign-lifecycle.js';
import { App } from '../../app.js';
import { presentedFormDefinition } from '../index.js';
import {
  connectProjection,
  type ProjectionConnection,
  type WebClientState,
} from '../../ws-client.js';
import { GM_CONTEXT_STORAGE_KEY } from './campaign-create.js';
import {
  CampaignLifecycleFields,
  type CampaignLifecycleEditor,
} from './campaign-lifecycle-fields.js';

const DEVICE = '123e4567-e89b-42d3-a456-426614174000';
const CONTEXT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAMPAIGN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const COMMAND = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const p: CampaignLifecycleGmProjection = {
  contextId: CONTEXT,
  campaignId: CAMPAIGN,
  stateRevision: 4,
  projectionRevision: 9,
  actorVisibilityRevision: 3,
  campaignRevision: 2,
  settingsRevision: 0,
  campaignStatus: 'PAUSED',
  pauseReasonOrNull: null,
  firstStartCompleted: false,
  title: 'Кампания',
  descriptionOrNull: null,
  defaultFutureRollMode: 'MANUAL',
  networkForNextLaunch: { hostAddress: '127.0.0.1', hostPort: 31770, networkInterface: 'loopback' },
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
};
const json = (value: unknown) => value as JsonObject;
class Socket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: Socket[] = [];
  sent: string[] = [];
  readyState = Socket.CONNECTING;
  onopen: WebSocket['onopen'] = null;
  onmessage: WebSocket['onmessage'] = null;
  onclose: WebSocket['onclose'] = null;
  onerror: WebSocket['onerror'] = null;
  constructor() {
    Socket.instances.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = Socket.CLOSED;
  }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.call(this as unknown as WebSocket, new Event('open'));
  }
  message(value: unknown) {
    this.onmessage?.call(
      this as unknown as WebSocket,
      new MessageEvent('message', { data: JSON.stringify(value) }),
    );
  }
  serverClose() {
    this.readyState = Socket.CLOSED;
    this.onclose?.call(this as unknown as WebSocket, new CloseEvent('close', { code: 1006 }));
  }
}
const roots: Root[] = [],
  connections: ProjectionConnection[] = [];
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
afterEach(() => {
  for (const c of connections.splice(0)) c.disconnect();
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  Socket.instances = [];
  window.sessionStorage.clear();
});
function stub() {
  window.sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, CONTEXT);
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ deviceId: DEVICE }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  );
  vi.stubGlobal('WebSocket', Socket);
  let entropy = 0;
  vi.stubGlobal('crypto', {
    getRandomValues: (values: Uint32Array) => {
      values.set([++entropy, 2, 3, 4]);
      return values;
    },
  });
}
const last = (s: Socket) => JSON.parse(s.sent.at(-1)!) as Record<string, unknown>;
function anchorOf(value: CampaignLifecycleGmProjection) {
  const {
    contextId,
    campaignId,
    stateRevision,
    projectionRevision,
    actorVisibilityRevision,
    campaignRevision,
    settingsRevision,
    campaignStatus,
    pauseReasonOrNull,
    firstStartCompleted,
  } = value;
  return {
    contextId,
    campaignId,
    stateRevision,
    projectionRevision,
    actorVisibilityRevision,
    campaignRevision,
    settingsRevision,
    campaignStatus,
    pauseReasonOrNull,
    firstStartCompleted,
  };
}
function frame(form: CampaignLifecycleForm, value = p, id = COMMAND, reason = 'RECONNECT') {
  const dialog = form === 'CMP-014' || form === 'CMP-015' || form === 'NET-023';
  const baseId = dialog ? 'CMP-008' : form;
  return {
    messageType: 'projection.snapshot',
    protocolVersion: 2,
    projectionRole: 'gm',
    revisions: {
      stateRevision: value.stateRevision,
      projectionRevision: value.projectionRevision,
      actorVisibilityRevision: value.actorVisibilityRevision,
    },
    presentation: {
      assignment: { reason, correlationId: id },
      base: {
        formId: baseId,
        formType: 'screen',
        routeTemplate: '/master/campaigns/:campaignId/campaign/' + baseId.toLowerCase(),
        routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CAMPAIGN }],
        availableActionKeys: dialog ? [] : campaignLifecycleGmActions(form, value, caps),
        roleFilteredPayload: { ...value, currentCampaignLifecycle: anchorOf(value) },
      },
      layers: dialog
        ? [
            {
              formId: form,
              formType: 'dialog',
              routeTemplate: '@dialog/' + form.toLowerCase(),
              routeBindings: [],
              availableActionKeys: campaignLifecycleGmActions(form, value, caps),
              roleFilteredPayload: value,
            },
          ]
        : [],
    },
  };
}
function resume(
  socket: Socket,
  form: CampaignLifecycleForm,
  value = p,
  beforeSnapshot?: () => void,
) {
  socket.open();
  const id = last(socket)['reconnectRequestId'] as string;
  beforeSnapshot?.();
  const snapshot = frame(form, value, id);
  socket.message({
    messageType: 'session.reconnect.capabilities',
    protocolVersion: 2,
    executableWorkflowCommandIds: caps,
    revisions: snapshot.revisions,
    reconnectRequestId: id,
  });
  socket.message(snapshot);
}
async function harness(form: CampaignLifecycleForm, value = p) {
  stub();
  const states: WebClientState[] = [];
  const connection = connectProjection((value) => states.push(value));
  connections.push(connection);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const socket = Socket.instances.at(-1)!;
  resume(socket, form, value);
  expect(states.at(-1)).toMatchObject({ kind: 'ready' });
  return { connection, socket, states };
}

describe('campaign lifecycle browser delivery', () => {
  it.each(['CMP-008', 'CMP-014', 'CMP-015', 'NET-023'] as const)(
    'restores %s in the same GM authority',
    async (form) => {
      const h = await harness(form);
      expect(last(h.socket)).toMatchObject({
        messageType: 'campaign.local-context.resume',
        gmLocalContextId: CONTEXT,
      });
      expect(h.states.at(-1)).toMatchObject({
        snapshot: { projection: { contextId: CONTEXT, campaignId: CAMPAIGN } },
      });
    },
  );
  it('keeps a password out of reconnect and requires re-entry after proven absence', async () => {
    const h = await harness('CMP-015');
    const secret = 'secret-only-in-the-first-send';
    expect(
      h.connection.requestFormAction('CMP-015::CTA::003', undefined, null, {
        currentMasterPassword: secret,
        newMasterPassword: secret + '-new',
        newMasterPasswordConfirmation: secret + '-new',
      }),
    ).toEqual({ ok: true });
    const command = last(h.socket)['commandId'];
    h.socket.serverClose();
    expect(h.connection.reconnect()).toEqual({ ok: true });
    const next = Socket.instances.at(-1)!;
    resume(next, 'CMP-015', p, () =>
      next.message({
        messageType: 'command.refusal',
        protocolVersion: 1,
        commandId: command,
        lastLifecycleState: null,
        refusal: { code: 'GUARD_REJECTED' },
        revisions: {
          stateRevision: p.stateRevision,
          projectionRevision: p.projectionRevision,
          actorVisibilityRevision: p.actorVisibilityRevision,
        },
      }),
    );
    expect(next.sent.join('')).not.toContain(secret);
    expect(next.sent).toHaveLength(1);
    expect(next.sent[0]).toContain(String(command));
    expect(JSON.stringify(h.states)).not.toContain(secret);
    expect(h.states.at(-1)?.kind).not.toBe('protocol-error');
    expect(
      h.connection.requestFormAction('CMP-015::CTA::003', undefined, null, {
        currentMasterPassword: secret,
        newMasterPassword: secret + '-new',
        newMasterPasswordConfirmation: secret + '-new',
      }),
    ).toEqual({ ok: true });
    expect(last(next)['commandId']).not.toBe(command);
  });
  it('refreshes a live refusal without retrying the rejected password or requiring a manual reconnect', async () => {
    const h = await harness('CMP-015');
    const inputs = {
      currentMasterPassword: 'wrong-current-secret',
      newMasterPassword: 'new-valid-secret',
      newMasterPasswordConfirmation: 'new-valid-secret',
    };
    expect(h.connection.requestFormAction('CMP-015::CTA::003', undefined, null, inputs)).toEqual({
      ok: true,
    });
    const commandId = last(h.socket)['commandId'];
    h.socket.message({
      messageType: 'command.refusal',
      protocolVersion: 1,
      commandId,
      lastLifecycleState: null,
      revisions: {
        stateRevision: p.stateRevision,
        projectionRevision: p.projectionRevision,
        actorVisibilityRevision: p.actorVisibilityRevision,
      },
      refusal: { code: 'GUARD_REJECTED' },
    });
    const fresh = Socket.instances.at(-1)!;
    expect(fresh).not.toBe(h.socket);
    resume(fresh, 'CMP-015');
    expect(last(fresh)['unacknowledgedCommandIds']).toEqual([]);
    expect(fresh.sent.join('')).not.toContain(inputs.currentMasterPassword);
    expect(h.states.at(-1)).toMatchObject({ kind: 'ready' });
    expect(
      h.connection.requestFormAction('CMP-015::CTA::003', undefined, null, {
        ...inputs,
        currentMasterPassword: 'correct-current-secret',
      }),
    ).toEqual({ ok: true });
    expect(last(fresh)['commandId']).not.toBe(commandId);
  });
  it('accepts a genuine P-only system refresh with unchanged lifecycle state', async () => {
    const h = await harness('CMP-008');
    h.socket.message(
      frame(
        'CMP-008',
        { ...p, projectionRevision: p.projectionRevision + 1 },
        'network-gm-view:' + 'b'.repeat(64),
        'HOST_SYSTEM_EVENT',
      ),
    );
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { revisions: { projectionRevision: p.projectionRevision + 1 } },
    });
  });
  it.each(['campaign revision', 'settings revision', 'first Start'] as const)(
    'rejects a HOST_SYSTEM_EVENT with a newer P but regressed %s',
    async (regression) => {
      const original = {
        ...p,
        settingsRevision: 1,
        firstStartCompleted: true,
        campaignStatus: 'HOSTING' as const,
        clockMode: 'STOPPED' as const,
      };
      const h = await harness('CMP-008', original);
      const next: CampaignLifecycleGmProjection = {
        ...original,
        projectionRevision: original.projectionRevision + 1,
        ...(regression === 'campaign revision'
          ? {
              campaignRevision: 1,
              checkpointPreview: { ...p.checkpointPreview, campaignRevision: 1 },
            }
          : regression === 'settings revision'
            ? { settingsRevision: 0 }
            : { firstStartCompleted: false, campaignStatus: 'PAUSED', clockMode: null }),
      };
      h.socket.message(
        frame('CMP-008', next, 'network-gm-view:' + 'a'.repeat(64), 'HOST_SYSTEM_EVENT'),
      );
      expect(h.states.at(-1)).toMatchObject({ kind: 'protocol-error' });
    },
  );
  it.each(['missing', 'foreign', 'layer copy', 'unknown key'] as const)(
    'rejects %s lifecycle anchor rather than ignoring it',
    async (mutation) => {
      const h = await harness('CMP-015');
      const incoming = frame(
        'CMP-015',
        { ...p, projectionRevision: p.projectionRevision + 1 },
        'network-gm-view:' + 'c'.repeat(64),
        'HOST_SYSTEM_EVENT',
      );
      const payload = incoming.presentation.base.roleFilteredPayload;
      if (mutation === 'missing') Reflect.deleteProperty(payload, 'currentCampaignLifecycle');
      else if (mutation === 'foreign') payload.currentCampaignLifecycle.contextId = DEVICE;
      else if (mutation === 'layer copy')
        Object.assign(incoming.presentation.layers[0]!.roleFilteredPayload, {
          currentCampaignLifecycle: payload.currentCampaignLifecycle,
        });
      else Object.assign(payload.currentCampaignLifecycle, { privateVerifier: 'never accepted' });
      h.socket.message(incoming);
      expect(h.states.at(-1)).toMatchObject({ kind: 'protocol-error' });
    },
  );
  it('requires receipt semantic revisions even when a later destination has a newer projection revision', () => {
    const snapshot = (value: CampaignLifecycleGmProjection): ConfirmedProjectionSnapshot => ({
      formId: 'CMP-008',
      path: '/',
      projection: json(value),
      layers: [],
      revisions: {
        stateRevision: value.stateRevision,
        projectionRevision: value.projectionRevision,
        actorVisibilityRevision: value.actorVisibilityRevision,
      },
      currentCampaignLifecycle: anchorOf(value),
      availableActionKeys: [],
      executableWorkflowCommandIds: caps,
    });
    const receipt: CommandReceipt = {
      commandId: COMMAND,
      receiptId: DEVICE,
      revisions: { stateRevision: 5, projectionRevision: 10, actorVisibilityRevision: 4 },
      result: {
        workflowCommandId: 'UI-CMD-CAMPAIGN-SETTINGS-SET',
        contextId: CONTEXT,
        campaignId: CAMPAIGN,
        campaignRevision: 3,
        settingsRevision: 1,
        campaignStatus: 'PAUSED',
        pauseReasonOrNull: null,
      },
    };
    const next = { ...p, stateRevision: 5, projectionRevision: 11, actorVisibilityRevision: 4 };
    expect(gmDecisionDestination(snapshot(next), snapshot(p), receipt, true)).toBe(false);
    expect(
      gmDecisionDestination(
        snapshot({
          ...next,
          campaignRevision: 3,
          settingsRevision: 1,
          checkpointPreview: { ...p.checkpointPreview, campaignRevision: 3 },
        }),
        snapshot(p),
        receipt,
        true,
      ),
    ).toBe(true);
  });
  it('checks receipt identity, revisions and pause reason against the original intent', () => {
    const started = {
      ...p,
      firstStartCompleted: true,
      campaignStatus: 'HOSTING' as const,
      clockMode: 'STOPPED' as const,
    };
    const request = campaignLifecycleGmRequest(started, 'CMP-016::CTA::002', COMMAND, {
      reason: 'Перерыв',
    });
    const receipt: CommandReceipt = {
      commandId: COMMAND,
      receiptId: DEVICE,
      revisions: { stateRevision: 5, projectionRevision: 10, actorVisibilityRevision: 4 },
      result: {
        contextId: CONTEXT,
        receiptId: DEVICE,
        commandId: COMMAND,
        campaignId: CAMPAIGN,
        workflowCommandId: request.workflowCommandId,
        campaignRevision: 3,
        settingsRevision: 0,
        campaignStatus: 'PAUSED',
        pauseReasonOrNull: 'Перерыв',
        checkpointId: COMMAND,
        committedAt: '2026-11-02T00:00:00.000Z',
      },
    };
    expect(campaignLifecycleGmReceipt(receipt, request, started)).toEqual(receipt);
    for (const patch of [
      { contextId: DEVICE },
      { campaignRevision: 4 },
      { settingsRevision: 1 },
      { pauseReasonOrNull: 'Чужая причина' },
      { currentMasterPassword: 'leak' },
    ])
      expect(() =>
        campaignLifecycleGmReceipt(
          { ...receipt, result: { ...receipt.result, ...patch } },
          request,
          started,
        ),
      ).toThrow();
    const password = campaignLifecycleGmRequest(p, 'CMP-015::CTA::003', COMMAND, {
      currentMasterPassword: 'old',
      newMasterPassword: 'new',
      newMasterPasswordConfirmation: 'new',
    });
    expect(campaignLifecyclePendingRequest(password).payload).toEqual({
      campaignId: CAMPAIGN,
      expectedCampaignRevision: 2,
    });
  });
});

describe('GM-002 Finish and terminal confirmation', () => {
  const capabilities = [...caps, 'UI-CMD-CHAR-IMPORT-COMMIT', 'UI-CMD-CAMPAIGN-FINISH'] as const;
  const poll = 'network-gm-view:' + 'b'.repeat(64);
  const scope = { contextId: CONTEXT, campaignId: CAMPAIGN, masterAuthorityRevision: 1 };
  const rev = {
    stateRevision: p.stateRevision,
    projectionRevision: p.projectionRevision,
    actorVisibilityRevision: p.actorVisibilityRevision,
  };
  const terminal = { stateRevision: 5, projectionRevision: 10, actorVisibilityRevision: 4 };
  const hash = 'a'.repeat(64);
  const routeBindings = [{ parameterIndex: 0, source: 'inherited', value: CAMPAIGN }];
  const secret = 'finish-private-once';

  function dialog(id: string, pending = 0, reason = 'RECONNECT') {
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: rev,
      presentation: {
        assignment: { reason, correlationId: id },
        base: {
          formId: 'GM-002',
          formType: 'screen',
          routeTemplate: '/master/campaigns/:campaignId/gm-operations/gm-002',
          routeBindings,
          availableActionKeys: [] as string[],
          roleFilteredPayload: {
            ...scope,
            ...rev,
            currentCampaignLifecycle: anchorOf(p),
            formId: 'GM-002',
            campaignStatus: 'PAUSED',
            characterPanelVariant: 'EMPTY_NO_CHARACTER',
            selectedCampaignCharacterIdOrNull: null,
            selectedCharacterOrNull: null,
            importJournalRevision: 2,
            safeBoundary: false,
            finishAvailable: false,
            characters: [],
            pendingCandidates: [],
          },
        },
        layers: [
          {
            formId: 'CMP-013',
            formType: 'dialog',
            routeTemplate: '@dialog/cmp-013',
            routeBindings: [],
            availableActionKeys: pending
              ? ['CMP-013::CTA::003']
              : ['CMP-013::CTA::002', 'CMP-013::CTA::003'],
            roleFilteredPayload: {
              ...scope,
              ...rev,
              formId: 'CMP-013',
              campaignRevision: p.campaignRevision,
              safeBoundary: pending === 0,
              pendingOperationCount: pending,
              finalCheckpointPreview: {
                activeCopyCount: 0,
                totalCopyCount: 0,
                finalCheckpointHash: hash,
              },
            },
          },
        ],
      },
    };
  }
  function confirmation(commandId: string, id: string, reason = 'RECONNECT') {
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: terminal,
      presentation: {
        assignment: { reason, correlationId: id },
        layers: [],
        base: {
          formId: 'CMP-012',
          formType: 'screen',
          routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-012',
          routeBindings,
          availableActionKeys: ['CMP-012::CTA::002'],
          roleFilteredPayload: {
            ...scope,
            ...terminal,
            formId: 'CMP-012',
            campaignRevision: p.campaignRevision + 1,
            commandId,
            receiptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            archiveId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            checkpointId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            completedAt: '2026-12-23T12:00:00.000Z',
            finalCheckpointHash: hash,
            readOnly: true,
          },
        },
      },
    };
  }
  function menu(id: string, reason = 'RECONNECT') {
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: { stateRevision: 0, projectionRevision: 1, actorVisibilityRevision: 0 },
      presentation: {
        assignment: { reason, correlationId: id },
        layers: [],
        base: {
          formId: 'APP-011',
          formType: 'screen',
          routeTemplate: presentedFormDefinition('APP-011')!.route,
          routeBindings: [],
          availableActionKeys: ['APP-011::CTA::001', 'APP-011::CTA::006'],
          roleFilteredPayload: {
            gmLocalContextId: CONTEXT,
            hostDeviceId: DEVICE,
            masterAuthorityRevision: 1,
            campaignLibraryState: { status: 'NO_CAMPAIGNS', draftCount: 0, pausedCampaignCount: 0 },
            masterAuthorityState: {
              status: 'CONFIRMED_LOCAL',
              masterProfileId: COMMAND,
              revision: 1,
            },
          },
        },
      },
    };
  }
  function connect(
    socket: Socket,
    snapshot: ReturnType<typeof dialog> | ReturnType<typeof confirmation> | ReturnType<typeof menu>,
  ) {
    socket.message({
      messageType: 'session.reconnect.capabilities',
      protocolVersion: 2,
      executableWorkflowCommandIds: capabilities,
      revisions: snapshot.revisions,
      reconnectRequestId: snapshot.presentation.assignment.correlationId,
    });
    socket.message(snapshot);
  }
  async function setup() {
    stub();
    const states: WebClientState[] = [];
    const connection = connectProjection((state) => states.push(state));
    connections.push(connection);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = Socket.instances.at(-1)!;
    socket.open();
    connect(socket, dialog(String(last(socket)['reconnectRequestId'])));
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { layers: [{ formId: 'CMP-013' }] },
    });
    const send = () =>
      connection.requestFormAction('CMP-013::CTA::002', undefined, null, {
        gmTransferPassword: secret,
      });
    const reconnect = () => {
      socket.serverClose();
      expect(connection.reconnect()).toEqual({ ok: true });
      const next = Socket.instances.at(-1)!;
      next.open();
      return next;
    };
    return { socket, connection, states, send, reconnect };
  }

  function expectFinishFrames(socket: Socket, sentCommand: boolean, rejected: boolean) {
    const sent = socket.sent.map((text) => JSON.parse(text) as JsonObject);
    expect(sent.map((message) => message['messageType'])).toEqual([
      'campaign.local-context.resume',
      ...(sentCommand ? ['command.request'] : []),
      ...(rejected ? ['protocol.refusal'] : []),
    ]);
    if (rejected)
      expect(sent.at(-1)).toMatchObject({
        protocolVersion: 1,
        relatedCommandId: null,
        refusal: { code: 'UNRECOGNIZED', value: null },
      });
  }

  it('updates live blockers at one checkpoint and keeps the underlying GM panel inert', async () => {
    const h = await setup();
    expect(h.connection.requestFormAction('GM-002::CTA::006').ok).toBe(false);
    h.socket.message(dialog(poll, 1, 'HOST_SYSTEM_EVENT'));
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { layers: [{ availableActionKeys: ['CMP-013::CTA::003'] }] },
    });
    expect(h.send().ok).toBe(false);
    h.socket.message(dialog(poll, 0, 'HOST_SYSTEM_EVENT'));
    expect(h.send()).toEqual({ ok: true });
    expect(h.send().ok).toBe(false);
  });

  it.each(['scope', 'authority', 'hash', 'revision', 'underlay', 'secret'] as const)(
    'rejects changed %s on a same-vector dialog refresh',
    async (change) => {
      const h = await setup();
      const changed = dialog(poll, 1, 'HOST_SYSTEM_EVENT');
      const layer = changed.presentation.layers[0]!.roleFilteredPayload;
      if (change === 'scope') layer.contextId = DEVICE;
      if (change === 'authority') layer.masterAuthorityRevision++;
      if (change === 'revision') layer.actorVisibilityRevision++;
      if (change === 'hash') layer.finalCheckpointPreview.finalCheckpointHash = '0'.repeat(64);
      if (change === 'underlay')
        changed.presentation.base.availableActionKeys.push('GM-002::CTA::006');
      if (change === 'secret') Object.assign(layer, { gmTransferPassword: secret });
      h.socket.message(changed);
      expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expect(JSON.stringify(h.states)).not.toContain(secret);
    },
  );

  it.each(['guard', 'hash', 'hidden'] as const)(
    'checks the idle dialog again after reconnect (%s)',
    async (mode) => {
      const h = await setup();
      const next = h.reconnect();
      const fresh = dialog(String(last(next)['reconnectRequestId']), 1);
      if (mode === 'hash')
        fresh.presentation.layers[0]!.roleFilteredPayload.finalCheckpointPreview.finalCheckpointHash =
          'f'.repeat(64);
      if (mode === 'hidden') fresh.presentation.layers = [];
      connect(next, fresh);
      expect(h.states.at(-1)?.kind).toBe(mode === 'guard' ? 'ready' : 'protocol-error');
      expect(h.send().ok).toBe(false);
      expectFinishFrames(next, false, mode !== 'guard');
    },
  );

  it('rejects a changed preview on a connection-only refresh', async () => {
    const h = await setup();
    const update = dialog(poll, 0, 'HOST_SYSTEM_EVENT');
    update.revisions = { ...rev, projectionRevision: rev.projectionRevision + 1 };
    const panel = update.presentation.base.roleFilteredPayload;
    const layer = update.presentation.layers[0]!.roleFilteredPayload;
    panel.projectionRevision =
      panel.currentCampaignLifecycle.projectionRevision =
      layer.projectionRevision =
        update.revisions.projectionRevision;
    h.socket.message(update);
    expect(h.states.at(-1)?.kind).toBe('ready');
    update.revisions.projectionRevision++;
    panel.projectionRevision =
      panel.currentCampaignLifecycle.projectionRevision =
      layer.projectionRevision =
        update.revisions.projectionRevision;
    layer.finalCheckpointPreview.finalCheckpointHash = 'f'.repeat(64);
    h.socket.message(update);
    expect(h.states.at(-1)?.kind).toBe('protocol-error');
  });

  it.each(['dialog', 'archive'] as const)(
    'keeps a live refusal separate from a successful finish (%s)',
    async (mode) => {
      const h = await setup();
      expect(h.send()).toEqual({ ok: true });
      const commandId = String(last(h.socket)['commandId']);
      h.socket.message({
        messageType: 'command.refusal',
        protocolVersion: 1,
        commandId,
        lastLifecycleState: null,
        revisions: rev,
        refusal: { code: 'GUARD_REJECTED' },
      });
      h.socket.message(
        mode === 'dialog'
          ? dialog(commandId, 0, 'COMMAND_DESTINATION')
          : confirmation(commandId, commandId, 'COMMAND_DESTINATION'),
      );
      if (mode === 'dialog')
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { finishRefused: true } });
      else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expectFinishFrames(h.socket, true, mode === 'archive');
      expect(JSON.stringify(h.states)).not.toContain(secret);
    },
  );

  for (const resume of [false, true]) {
    it.each(['unchanged', 'hash', 'authority'] as const)(
      'revalidates the preview after a ' +
        (resume ? 'replayed' : 'live') +
        ' refusal and a projection advance (%s)',
      async (mode) => {
        const h = await setup();
        expect(h.send().ok).toBe(true);
        const commandId = String(last(h.socket)['commandId']);
        const socket = resume ? h.reconnect() : h.socket;
        const id = resume ? String(last(socket)['reconnectRequestId']) : commandId;
        socket.message({
          messageType: 'command.refusal',
          protocolVersion: 1,
          commandId,
          lastLifecycleState: null,
          revisions: rev,
          refusal: { code: 'GUARD_REJECTED' },
        });
        const update = dialog(id, 0, resume ? 'RECONNECT' : 'COMMAND_DESTINATION');
        update.revisions = { ...rev, projectionRevision: rev.projectionRevision + 1 };
        const panel = update.presentation.base.roleFilteredPayload;
        const layer = update.presentation.layers[0]!.roleFilteredPayload;
        panel.projectionRevision =
          panel.currentCampaignLifecycle.projectionRevision =
          layer.projectionRevision =
            update.revisions.projectionRevision;
        if (mode === 'hash') layer.finalCheckpointPreview.finalCheckpointHash = 'f'.repeat(64);
        if (mode === 'authority') {
          panel.masterAuthorityRevision++;
          layer.masterAuthorityRevision++;
        }
        if (resume) connect(socket, update);
        else socket.message(update);
        if (mode === 'unchanged')
          expect(h.states.at(-1)).toMatchObject({
            kind: 'ready',
            snapshot: { finishRefused: true },
          });
        else {
          expect(h.states.at(-1)?.kind).toBe('protocol-error');
          expect(h.send().ok).toBe(false);
        }
        expect(JSON.stringify(h.states)).not.toContain(secret);
      },
    );
  }

  it('requires an explicit new secret after a confirmed missing command', async () => {
    const h = await setup();
    expect(h.send()).toEqual({ ok: true });
    const commandId = String(last(h.socket)['commandId']);
    const next = h.reconnect();
    expect(last(next)['unacknowledgedCommandIds']).toEqual([commandId]);
    next.message({
      messageType: 'command.refusal',
      protocolVersion: 1,
      commandId,
      lastLifecycleState: null,
      revisions: rev,
      refusal: { code: 'GUARD_REJECTED' },
    });
    connect(next, dialog(String(last(next)['reconnectRequestId'])));
    expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { finishRefused: true } });
    expect(next.sent).toHaveLength(1);
    expect(next.sent.join('')).not.toContain(secret);
    expect(h.connection.requestFormAction('CMP-013::CTA::002').ok).toBe(false);
    expect(h.send()).toEqual({ ok: true });
    expect(last(next)['commandId']).not.toBe(commandId);
    expect(JSON.stringify(h.states)).not.toContain(secret);
  });

  it.each(['exact', 'missing', 'changed', 'foreign', 'stale'] as const)(
    'requires the matching commit and terminal view on resume (%s)',
    async (mode) => {
      const h = await setup();
      expect(h.send()).toEqual({ ok: true });
      const commandId = String(last(h.socket)['commandId']);
      const next = h.reconnect();
      const destination = confirmation(commandId, String(last(next)['reconnectRequestId']));
      const result = { ...destination.presentation.base.roleFilteredPayload };
      if (mode === 'foreign') result.masterAuthorityRevision++;
      if (mode === 'stale') result.campaignRevision--;
      if (mode === 'changed')
        destination.presentation.base.roleFilteredPayload.completedAt = '2026-12-24T12:00:00.000Z';
      if (mode !== 'missing')
        next.message({
          messageType: 'command.replay',
          protocolVersion: 1,
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: { receiptId: result.receiptId, commandId, revisions: terminal, result },
        });
      connect(next, destination);
      if (mode === 'exact') {
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: {
            formId: 'CMP-012',
            projection: result,
            availableActionKeys: ['CMP-012::CTA::002'],
          },
        });
        expect(h.send().ok).toBe(false);
      } else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expectFinishFrames(next, false, mode !== 'exact');
      expect(next.sent.join('')).not.toContain(secret);
      expect(JSON.stringify(h.states)).not.toContain(secret);
    },
  );

  it.each([
    'exact',
    'missing',
    'other context',
    'other authority',
    'other host',
    'other hash',
  ] as const)(
    'requires the exact replay when another tab has already returned to the menu (%s)',
    async (mode) => {
      const h = await setup();
      expect(h.send().ok).toBe(true);
      const commandId = String(last(h.socket)['commandId']);
      const next = h.reconnect();
      const destination = menu(String(last(next)['reconnectRequestId']));
      const target = destination.presentation.base.roleFilteredPayload;
      const result = confirmation(commandId, poll).presentation.base.roleFilteredPayload;
      if (mode === 'other context') target.gmLocalContextId = COMMAND;
      if (mode === 'other authority') {
        target.masterAuthorityRevision++;
        target.masterAuthorityState.revision++;
      }
      if (mode === 'other host') target.hostDeviceId = COMMAND;
      if (mode === 'other hash') result.finalCheckpointHash = 'f'.repeat(64);
      if (mode !== 'missing')
        next.message({
          messageType: 'command.replay',
          protocolVersion: 1,
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: { receiptId: result.receiptId, commandId, revisions: terminal, result },
        });
      connect(next, destination);
      if (mode === 'exact')
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
      else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expectFinishFrames(next, false, mode !== 'exact');
      expect(next.sent.join('')).not.toContain(secret);
      expect(h.send().ok).toBe(false);
    },
  );

  it.each(['confirmed', 'changed campaign', 'changed authority', 'missing receipt'] as const)(
    'does not use a previous Finish receipt to enter a later campaign (%s)',
    async (mode) => {
      const h = await setup();
      expect(h.send().ok).toBe(true);
      const commandId = String(last(h.socket)['commandId']);
      const lookup = h.reconnect();
      const result = confirmation(commandId, poll).presentation.base.roleFilteredPayload;
      if (mode !== 'missing receipt')
        lookup.message({
          messageType: 'command.replay',
          protocolVersion: 1,
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: { receiptId: result.receiptId, commandId, revisions: terminal, result },
        });
      const second = '99999999-9999-4999-8999-999999999999';
      const later = (socket: Socket) => {
        const view = dialog(String(last(socket)['reconnectRequestId']));
        return JSON.parse(JSON.stringify(view).replaceAll(CAMPAIGN, second)) as typeof view;
      };
      connect(lookup, later(lookup));
      expect(JSON.stringify(h.states)).not.toContain(second);
      if (mode === 'missing receipt') {
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        return;
      }
      const fresh = Socket.instances.at(-1)!;
      expect(fresh).not.toBe(lookup);
      expect(lookup.readyState).toBe(Socket.CLOSED);
      fresh.open();
      expect(last(fresh)).toMatchObject({
        messageType: 'campaign.local-context.resume',
        gmLocalContextId: CONTEXT,
        unacknowledgedCommandIds: [],
      });
      const destination =
        mode === 'changed campaign'
          ? dialog(String(last(fresh)['reconnectRequestId']))
          : later(fresh);
      if (mode === 'changed authority') {
        destination.presentation.base.roleFilteredPayload.masterAuthorityRevision++;
        destination.presentation.layers[0]!.roleFilteredPayload.masterAuthorityRevision++;
      }
      connect(fresh, destination);
      if (mode === 'confirmed')
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { projection: { campaignId: second } },
        });
      else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expect(fresh.sent.join('')).not.toContain(secret);
      expect(JSON.stringify(h.states)).not.toContain(secret);
    },
  );

  it.each([
    'confirmed',
    'changed terminal',
    'commandId',
    'archiveId',
    'checkpointId',
    'receiptId',
    'crossed IDs',
    'late collision',
  ] as const)(
    'requires a distinct and independently confirmed second archive (%s)',
    async (mode) => {
      const h = await setup();
      expect(h.send().ok).toBe(true);
      const commandId = String(last(h.socket)['commandId']);
      const lookup = h.reconnect();
      const result = confirmation(commandId, poll).presentation.base.roleFilteredPayload;
      lookup.message({
        messageType: 'command.replay',
        protocolVersion: 1,
        lifecycleState: 'IDEMPOTENT_REPLAY',
        receipt: { receiptId: result.receiptId, commandId, revisions: terminal, result },
      });
      const second = '99999999-9999-4999-8999-999999999999';
      const subsequent = <T,>(view: T) =>
        JSON.parse(JSON.stringify(view).replaceAll(CAMPAIGN, second)) as T;
      const later = (socket: Socket) => {
        const view = subsequent(confirmation(COMMAND, String(last(socket)['reconnectRequestId'])));
        const archive = view.presentation.base.roleFilteredPayload;
        archive.archiveId = '33333333-3333-4333-8333-333333333333';
        archive.receiptId = '44444444-4444-4444-8444-444444444444';
        archive.checkpointId = '55555555-5555-4555-8555-555555555555';
        if (mode === 'crossed IDs') archive.checkpointId = result.archiveId;
        else if (mode === 'late collision') archive.archiveId = result.archiveId;
        else if (mode !== 'confirmed' && mode !== 'changed terminal') archive[mode] = result[mode];
        return view;
      };
      connect(
        lookup,
        mode === 'late collision'
          ? subsequent(dialog(String(last(lookup)['reconnectRequestId'])))
          : later(lookup),
      );
      expect(JSON.stringify(h.states)).not.toContain(second);
      if (mode !== 'confirmed' && mode !== 'changed terminal' && mode !== 'late collision') {
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        return;
      }
      const fresh = Socket.instances.at(-1)!;
      expect(fresh).not.toBe(lookup);
      fresh.open();
      expect(last(fresh)).toMatchObject({
        messageType: 'campaign.local-context.resume',
        gmLocalContextId: CONTEXT,
        unacknowledgedCommandIds: [],
      });
      const destination = later(fresh);
      if (mode === 'changed terminal')
        destination.presentation.base.roleFilteredPayload.completedAt = '2026-12-24T12:00:00.000Z';
      connect(fresh, destination);
      if (mode === 'confirmed')
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: {
            formId: 'CMP-012',
            projection: destination.presentation.base.roleFilteredPayload,
          },
        });
      else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expect(fresh.sent).toHaveLength(mode === 'confirmed' ? 1 : 2);
      expect(fresh.sent.join('')).not.toContain(secret);
    },
  );

  it('binds the archive exit to its ID even when two archives have equal projection revisions', async () => {
    const h = await setup();
    const archive = confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT');
    h.socket.message(archive);
    expect(h.connection.requestFormAction('CMP-012::CTA::002')).toEqual({ ok: true });
    const id = String(last(h.socket)['navigationRequestId']);
    const [prefix, archiveId, uuid] = id.split('/');
    expect(prefix).toBe('archive-menu');
    expect(archiveId).toBe(archive.presentation.base.roleFilteredPayload.archiveId);
    expect(uuid).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
    h.socket.message(menu(id, 'FORM_ACTION'));
    expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
  });

  it.each([
    ['offline', 'confirmation'],
    ['offline', 'menu'],
    ['close', 'confirmation'],
    ['close', 'menu'],
  ])(
    'withdraws Finish on %s and accepts a fresh action after resuming %s',
    async (event, outcome) => {
      const h = await setup();
      h.socket.message(confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT'));
      expect(h.connection.requestFormAction('CMP-012::CTA::002')).toEqual({ ok: true });
      if (event === 'close') h.socket.serverClose();
      else window.dispatchEvent(new Event(event));
      expect(h.states.at(-1)).toMatchObject({
        kind: 'disconnected',
        snapshot: null,
        archiveWithdrawn: true,
      });
      expect(h.connection.reconnect()).toEqual({ ok: true });
      const next = Socket.instances.at(-1)!;
      next.open();
      const id = String(last(next)['reconnectRequestId']);
      connect(next, outcome === 'menu' ? menu(id) : confirmation(COMMAND, id, 'RECONNECT'));
      expect(h.states.at(-1)?.kind).toBe('ready');
      expect(
        h.connection.requestFormAction(
          outcome === 'menu' ? 'APP-011::CTA::006' : 'CMP-012::CTA::002',
        ),
      ).toEqual({ ok: true });
    },
  );

  it.each(['same', 'foreign'] as const)(
    'settles concurrent exits only for the same archive (%s)',
    async (mode) => {
      const h = await setup();
      const view = confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT');
      h.socket.message(view);
      expect(h.connection.requestFormAction('CMP-012::CTA::002')).toEqual({ ok: true });
      const navigationRequestId = last(h.socket)['navigationRequestId'];
      const archiveId =
        mode === 'same' ? view.presentation.base.roleFilteredPayload.archiveId : DEVICE;
      h.socket.message(
        menu('campaign-menu:archive-menu/' + archiveId + '/' + COMMAND, 'HOST_SYSTEM_EVENT'),
      );
      if (mode === 'foreign') {
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        return;
      }
      const next = Socket.instances.at(-1)!;
      expect(next).not.toBe(h.socket);
      expect(h.socket.readyState).toBe(Socket.CLOSED);
      next.open();
      h.socket.message({
        messageType: 'navigation.form-action.refusal',
        protocolVersion: 2,
        navigationRequestId,
        presentationUnchanged: true,
        revisions: terminal,
        refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      });
      connect(next, menu(String(last(next)['reconnectRequestId'])));
      expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
      expect(next.sent).toHaveLength(1);
    },
  );

  it.each(['current', 'other', 'unbound'] as const)(
    'binds the peer menu notification to the %s archive',
    async (mode) => {
      const h = await setup();
      const view = confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT');
      h.socket.message(view);
      const archiveId =
        mode === 'current' ? view.presentation.base.roleFilteredPayload.archiveId : DEVICE;
      const requestId = mode === 'unbound' ? COMMAND : 'archive-menu/' + archiveId + '/' + COMMAND;
      h.socket.message(menu('campaign-menu:' + requestId, 'HOST_SYSTEM_EVENT'));
      if (mode === 'current')
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
      else expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expectFinishFrames(h.socket, false, mode !== 'current');
    },
  );

  for (const kind of ['ACTIVE', 'SETUP'] as const) {
    const key = 'c'.repeat(64);
    const holder = { kind: 'GM' } as const;
    const revision = 4;
    const grant =
      kind === 'ACTIVE'
        ? {
            kind,
            key,
            revision,
            receiptId: DEVICE,
            targetFingerprint: reconnectFingerprint(holder),
          }
        : { kind, key, revision, gmFingerprint: reconnectFingerprint([CAMPAIGN, CONTEXT]) };
    function present(
      socket: Socket,
      snapshot: ReturnType<typeof menu> | ReturnType<typeof confirmation>,
      resume = true,
    ) {
      if (resume)
        socket.message({
          messageType: 'session.reconnect.capabilities',
          protocolVersion: 2,
          executableWorkflowCommandIds: [...capabilities, HOST_SEAT_ACK],
          revisions: snapshot.revisions,
          reconnectRequestId: snapshot.presentation.assignment.correlationId,
        });
      const layers =
        kind === 'ACTIVE'
          ? [
              hostSeatLayer(
                'PLY-029',
                {
                  hostSeatView: 'ACTIVE',
                  revision,
                  target: holder,
                  contextId: CONTEXT,
                  receiptId: DEVICE,
                  networkScopeIdOrNull: null,
                },
                [],
              ),
            ]
          : [];
      socket.message({ ...snapshot, presentation: { ...snapshot.presentation, layers } });
    }
    async function keyed() {
      stub();
      sessionStorage.removeItem(GM_CONTEXT_STORAGE_KEY);
      sessionStorage.setItem(HOST_DELIVERY_STORAGE, JSON.stringify(grant));
      const states: WebClientState[] = [];
      const connection = connectProjection((state) => states.push(state));
      connections.push(connection);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const socket = Socket.instances.at(-1)!;
      socket.open();
      expect(last(socket)).toMatchObject({
        messageType: 'host.seat.control',
        operation: 'RESUME',
        deliveryKeyOrNull: key,
      });
      return { socket, connection, states, id: String(last(socket)['requestId']) };
    }
    it(
      'does not trust an old ' + kind + ' grant alone as a receipt for the archive menu',
      async () => {
        const h = await keyed();
        present(h.socket, menu(h.id));
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBeNull();
      },
    );
    it(
      'binds the ' + kind + ' archive menu to the previous device, GM and authority across reload',
      async () => {
        const h = await keyed();
        present(h.socket, confirmation(COMMAND, h.id));
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-012' } });
        const delivery = readHostDelivery();
        expect(delivery).toMatchObject(grant);
        expect(delivery).toHaveProperty(
          'archiveMenuFingerprint',
          expect.stringMatching(/^[0-9a-f]{64}$/u),
        );
        expect(h.connection.requestFormAction('CMP-012::CTA::002')).toEqual({ ok: true });
        present(
          h.socket,
          menu(String(last(h.socket)['navigationRequestId']), 'FORM_ACTION'),
          false,
        );
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
        const resumed = Socket.instances.at(-1)!;
        resumed.open();
        expect(last(resumed)).toMatchObject({
          messageType: 'host.seat.control',
          operation: 'RESUME',
          deliveryKeyOrNull: key,
        });
        present(resumed, menu(String(last(resumed)['requestId'])));
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
        expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBeNull();
        expect(readHostDelivery()).toMatchObject(grant);
        expect(h.connection.requestFormAction('APP-011::CTA::001')).toEqual({ ok: true });
        resumed.message({
          messageType: 'projection.snapshot',
          protocolVersion: 2,
          projectionRole: null,
          revisions: { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 },
          presentation: {
            assignment: {
              reason: 'FORM_ACTION',
              correlationId: last(resumed)['navigationRequestId'],
            },
            layers: [],
            base: {
              formId: 'APP-001',
              formType: 'screen',
              routeTemplate: presentedFormDefinition('APP-001')!.route,
              routeBindings: [],
              availableActionKeys: ['APP-001::CTA::002'],
              roleFilteredPayload: {
                baselineCompatibility: {
                  builtAgainstTuple: { status: 'PASS', value: 'tuple-test' },
                  catalogVersion: { status: 'PASS', value: 'catalog-test' },
                  registryVersion: { status: 'PASS', value: 'registry-test' },
                },
                bootState: 'READY',
                buildVersion: 'build-test',
                formId: 'APP-001',
                integrityStatus: { changed: [], missing: [], ok: true, tracked: 22, untracked: [] },
              },
            },
          },
        });
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { formId: 'APP-001', availableActionKeys: ['APP-001::CTA::002'] },
        });
        expect(h.connection.requestFormAction('APP-001::CTA::001').ok).toBe(false);
        expect(h.connection.requestFormAction('APP-001::CTA::002')).toEqual({ ok: true });
        present(resumed, menu(String(last(resumed)['navigationRequestId']), 'FORM_ACTION'), false);
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'APP-011' } });
        const next = Socket.instances.at(-1)!;
        next.open();
        const foreign = menu(String(last(next)['requestId']));
        foreign.presentation.base.roleFilteredPayload.masterAuthorityRevision++;
        foreign.presentation.base.roleFilteredPayload.masterAuthorityState.revision++;
        present(next, foreign);
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBeNull();
      },
    );
  }

  it('rejects a replaced archive when an idle terminal tab reconnects', async () => {
    const h = await setup();
    h.socket.message(confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT'));
    const next = h.reconnect();
    const changed = confirmation(COMMAND, String(last(next)['reconnectRequestId']));
    changed.presentation.base.roleFilteredPayload.completedAt = '2026-12-24T12:00:00.000Z';
    connect(next, changed);
    expect(h.states.at(-1)?.kind).toBe('protocol-error');
  });

  it('receives the other GM tab’s completion without creating a local command or reviving the campaign', async () => {
    const h = await setup();
    h.socket.message(confirmation(COMMAND, poll, 'HOST_SYSTEM_EVENT'));
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CMP-012', projection: { commandId: COMMAND } },
    });
    const archiveId = confirmation(COMMAND, poll).presentation.base.roleFilteredPayload.archiveId;
    expect(
      h.connection.requestFormAction('CMP-012::CTA::003', undefined, null, { archiveId }).ok,
    ).toBe(false);
    expect(h.socket.sent).toHaveLength(1);
    h.socket.message(dialog(poll, 0, 'HOST_SYSTEM_EVENT'));
    expect(h.states.at(-1)?.kind).toBe('protocol-error');
  });
});

describe('checkpoint viewing is read-only', () => {
  const settings = { ...p, checkpointInspection: '9'.repeat(64) };
  const opening = 'CMP-008::CTA::002';
  const choose = 'CMP-010::CTA::005';
  const back = 'CMP-010::CTA::001';
  const old = {
    versionIndex: 1,
    versionHash: '1'.repeat(64),
    checkpointHash: '2'.repeat(64),
    acceptedReceiptFrontierHash: '3'.repeat(64),
    stateRevision: 1,
    projectionRevision: 1,
    actorVisibilityRevision: 1,
    completeness: 'COMPLETE',
    campaignStatus: 'PAUSED',
    timeState: 'UNSET',
  };
  const head = {
    ...old,
    versionIndex: 2,
    versionHash: '4'.repeat(64),
    acceptedReceiptFrontierHash: '5'.repeat(64),
    checkpointHash: p.checkpointPreview.checkpointSha256,
    stateRevision: p.campaignRevision,
    projectionRevision: 2,
  };
  const id = (socket: Socket) => String(last(socket)['navigationRequestId']);
  function history(socket: Socket, selected: typeof old | null = head) {
    const response = frame('CMP-008', settings, id(socket), 'FORM_ACTION');
    return {
      ...response,
      presentation: {
        ...response.presentation,
        base: {
          ...response.presentation.base,
          formId: 'CMP-010',
          routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-010',
          availableActionKeys: selected ? [back, choose] : [back],
          roleFilteredPayload: {
            formId: 'CMP-010',
            ...response.revisions,
            campaignId: CAMPAIGN,
            contextId: CONTEXT,
            hostDeviceId: DEVICE,
            masterAuthorityRevision: 1,
            currentCampaignLifecycle: anchorOf(settings),
            visitRequestId: checkpointNavigationValue(id(socket)).requestId,
            checkpointInspection: settings.checkpointInspection,
            checkpointViewContext: 'GM_AUTHORIZED',
            campaignStatus: 'PAUSED',
            timeState: 'UNSET',
            versions: selected ? [{ ...old }, { ...head }] : [],
            readOnly: true,
            selectedVersionOrNull: selected && { ...selected },
            replicas: [],
          },
        },
      },
    };
  }
  async function enter() {
    const h = await harness('CMP-008', settings);
    expect(h.connection.requestFormAction(opening)).toEqual({ ok: true });
    h.socket.message(history(h.socket));
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CMP-010',
        availableActionKeys: [back, choose],
        projection: { selectedVersionOrNull: head },
      },
    });
    return h;
  }
  it.each(['ACTIVE', 'SETUP', 'OTHER_RECIPIENT', 'ROLE_CHANGE'] as const)(
    'limits inspection to the current GM seat (%s)',
    async (mode) => {
      stub();
      const holder = { kind: 'GM' } as const;
      const key = 'b'.repeat(64);
      const revision = 4;
      const grant =
        mode === 'SETUP'
          ? {
              kind: 'SETUP',
              key,
              revision,
              gmFingerprint: reconnectFingerprint([CAMPAIGN, CONTEXT]),
            }
          : {
              kind: 'ACTIVE',
              key,
              revision,
              receiptId: DEVICE,
              targetFingerprint: reconnectFingerprint(holder),
            };
      sessionStorage.removeItem(GM_CONTEXT_STORAGE_KEY);
      sessionStorage.setItem(HOST_DELIVERY_STORAGE, JSON.stringify(grant));
      const states: WebClientState[] = [];
      const connection = connectProjection((state) => states.push(state));
      connections.push(connection);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const socket = Socket.instances.at(-1)!;
      socket.open();
      const resumeId = String(last(socket)['requestId']);
      const parent = frame('CMP-008', settings, resumeId);
      const deliver = (
        snapshot: ReturnType<typeof frame> | ReturnType<typeof history>,
        receiptId = DEVICE,
      ) => {
        const layers =
          mode === 'SETUP'
            ? []
            : [
                hostSeatLayer(
                  'PLY-029',
                  {
                    hostSeatView: 'ACTIVE',
                    revision,
                    target: holder,
                    receiptId,
                    contextId: CONTEXT,
                    networkScopeIdOrNull: null,
                  },
                  [],
                ),
              ];
        socket.message({ ...snapshot, presentation: { ...snapshot.presentation, layers } });
      };
      socket.message({
        messageType: 'session.reconnect.capabilities',
        protocolVersion: 2,
        executableWorkflowCommandIds: [...caps, HOST_SEAT_ACK],
        revisions: parent.revisions,
        reconnectRequestId: resumeId,
      });
      deliver(parent);
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
      expect(connection.requestFormAction(opening).ok).toBe(true);
      deliver(history(socket), mode === 'OTHER_RECIPIENT' ? COMMAND : DEVICE);
      if (mode === 'OTHER_RECIPIENT') {
        expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
        expect(JSON.stringify(states)).not.toContain(head.versionHash);
        return;
      }
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-010' } });
      if (mode === 'ROLE_CHANGE') {
        expect(
          connection.requestFormAction(choose, undefined, null, { versionIndex: '1' }).ok,
        ).toBe(true);
        const staleReply = history(socket, old);
        const waiting = { hostSeatView: 'WAITING', revision: revision + 1 } as const;
        const start = states.length;
        socket.message(hostSeatSnapshot(waiting, COMMAND, 'HOST_SYSTEM_EVENT'));
        const fresh = Socket.instances.at(-1)!;
        expect(fresh).not.toBe(socket);
        fresh.open();
        expect(last(fresh)).toMatchObject({ operation: 'RESUME', deliveryKeyOrNull: null });
        const requestId = String(last(fresh)['requestId']);
        const neutral = hostSeatSnapshot(waiting, requestId, 'RECONNECT');
        fresh.message({
          messageType: 'session.reconnect.capabilities',
          protocolVersion: 2,
          executableWorkflowCommandIds: [],
          revisions: neutral.revisions,
          reconnectRequestId: requestId,
        });
        fresh.message(neutral);
        deliver(staleReply);
        expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { hostSeat: waiting } });
        expect(connection.requestFormAction(choose).ok).toBe(false);
        for (const raw of [
          JSON.stringify(states.slice(start)),
          JSON.stringify(sessionStorage),
          fresh.sent.join(''),
        ])
          for (const marker of [
            'CMP-010',
            old.versionHash,
            head.versionHash,
            settings.checkpointInspection,
          ])
            expect(raw).not.toContain(marker);
        return;
      }
      expect(connection.requestFormAction(back).ok).toBe(true);
      deliver(frame('CMP-008', settings, id(socket), 'FORM_ACTION'));
      expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain(head.versionHash);
      expect(sessionStorage.getItem(GM_CONTEXT_STORAGE_KEY)).toBeNull();
    },
  );
  it.each(['reconnect', 'changed parent', 'live push'] as const)(
    'binds the inspection proof to one transport (%s)',
    async (mode) => {
      const h = await harness('CMP-008', settings);
      const next = {
        ...settings,
        checkpointInspection: '8'.repeat(64),
        title: mode === 'changed parent' ? 'Подмена' : settings.title,
      };
      if (mode === 'live push')
        h.socket.message(
          frame('CMP-008', next, 'network-gm-view:' + '7'.repeat(64), 'HOST_SYSTEM_EVENT'),
        );
      else {
        h.socket.serverClose();
        expect(h.connection.reconnect().ok).toBe(true);
        resume(Socket.instances.at(-1)!, 'CMP-008', next);
      }
      expect(h.states.at(-1)?.kind).toBe(mode === 'reconnect' ? 'ready' : 'protocol-error');
    },
  );
  it.each([
    ['opening', 'rotated proof'],
    ['opening', 'changed title'],
    ['opening', 'changed hash'],
    ['opening', 'rollback'],
    ['history', 'rotated proof'],
    ['history', 'changed title'],
    ['history', 'changed hash'],
    ['history', 'rollback'],
    ['history', 'changed campaign without state'],
    ['history', 'newer campaign'],
    ['returning', 'changed title'],
    ['returning', 'rotated proof'],
  ] as const)(
    'checks the durable settings parent on resume while %s (%s)',
    async (step, change) => {
      const h = step === 'opening' ? await harness('CMP-008', settings) : await enter();
      if (step === 'opening') expect(h.connection.requestFormAction(opening).ok).toBe(true);
      else {
        expect(
          h.connection.requestFormAction(choose, undefined, null, { versionIndex: '1' }).ok,
        ).toBe(true);
        h.socket.message(history(h.socket, old));
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { projection: { selectedVersionOrNull: old } },
        });
        if (step === 'returning') expect(h.connection.requestFormAction(back).ok).toBe(true);
      }
      h.socket.serverClose();
      expect(h.states.at(-1)).toMatchObject({ kind: 'disconnected', snapshot: null });
      expect(h.connection.reconnect().ok).toBe(true);
      const socket = Socket.instances.at(-1)!;
      const campaignRevision =
        change === 'rollback'
          ? settings.campaignRevision - 1
          : change === 'newer campaign' || change === 'changed campaign without state'
            ? settings.campaignRevision + 1
            : settings.campaignRevision;
      const fresh = {
        ...settings,
        checkpointInspection: '8'.repeat(64),
        title: change === 'changed title' ? 'Подмена' : settings.title,
        campaignRevision,
        stateRevision:
          settings.stateRevision + Number(change === 'newer campaign' || change === 'rollback'),
        projectionRevision:
          settings.projectionRevision + Number(campaignRevision !== settings.campaignRevision),
        checkpointPreview: {
          campaignRevision,
          checkpointSha256:
            change === 'changed hash' || campaignRevision !== settings.campaignRevision
              ? '6'.repeat(64)
              : settings.checkpointPreview.checkpointSha256,
        },
      };
      resume(socket, 'CMP-008', fresh);
      for (const field of [old.versionHash, head.versionHash, settings.checkpointInspection])
        expect(socket.sent.join('')).not.toContain(field);
      if (change === 'rotated proof' || change === 'newer campaign') {
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { formId: 'CMP-008', projection: fresh },
        });
        expect(h.connection.requestFormAction(opening).ok).toBe(true);
        expect(checkpointNavigationValue(id(socket)).checkpointInspection).toBe(
          fresh.checkpointInspection,
        );
      } else expect(h.states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
    },
  );
  it('uses the exact version hash and visit while keeping the parent cursor unchanged', async () => {
    const h = await enter();
    const entryId = checkpointNavigationValue(id(h.socket)).requestId;
    for (const action of ['CMP-010::CTA::002', 'CMP-010::CTA::003', 'CMP-010::CTA::004'] as const)
      expect(h.connection.requestFormAction(action).ok).toBe(false);
    const select = (versionIndex: string) =>
      h.connection.requestFormAction(choose, undefined, null, { versionIndex });
    expect(select('3').ok).toBe(false);
    expect(select('1')).toEqual({ ok: true });
    expect(select('2').ok).toBe(false);
    const selection = checkpointNavigationValue(id(h.socket));
    expect(selection).toMatchObject({
      visitRequestIdOrNull: entryId,
      versionHashOrNull: old.versionHash,
    });
    h.socket.message(history(h.socket, old));
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { projection: { selectedVersionOrNull: old } },
    });
    expect(h.connection.requestFormAction(back).ok).toBe(true);
    expect(checkpointNavigationValue(id(h.socket))).toMatchObject({
      visitRequestIdOrNull: selection.requestId,
      versionHashOrNull: null,
    });
    h.socket.message(frame('CMP-008', settings, id(h.socket), 'FORM_ACTION'));
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CMP-008', projection: settings },
    });
    const sent = h.socket.sent.slice(1).map((text) => JSON.parse(text) as Record<string, unknown>);
    expect(sent.map((v) => v['actionKey'])).toEqual([opening, choose, back]);
    for (const intent of sent)
      expect(intent).toMatchObject({
        messageType: 'navigation.form-action',
        expectedProjectionRevision: p.projectionRevision,
      });
  });

  it.each([
    'other host',
    'other visit',
    'changed history',
    'live head',
    'extra action',
    'raw data',
    'player',
    'push',
    'different settings',
    'rotated proof on live return',
  ] as const)('withdraws the previous selection on an invalid reply (%s)', async (change) => {
    const h = await enter();
    const secret = 'private checkpoint bytes';
    if (change === 'different settings' || change === 'rotated proof on live return') {
      expect(h.connection.requestFormAction(back).ok).toBe(true);
      const parent =
        change === 'different settings'
          ? { ...settings, title: secret }
          : { ...settings, checkpointInspection: '8'.repeat(64) };
      h.socket.message(frame('CMP-008', parent, id(h.socket), 'FORM_ACTION'));
    } else {
      expect(
        h.connection.requestFormAction(choose, undefined, null, { versionIndex: '1' }).ok,
      ).toBe(true);
      const reply = history(h.socket, change === 'live head' ? head : old);
      const payload = reply.presentation.base.roleFilteredPayload;
      if (change === 'other host') payload.hostDeviceId = COMMAND;
      if (change === 'other visit') payload.visitRequestId = COMMAND;
      if (change === 'changed history')
        payload.versions[1]!.acceptedReceiptFrontierHash = '6'.repeat(64);
      if (change === 'extra action')
        reply.presentation.base.availableActionKeys.push('CMP-010::CTA::003');
      if (change === 'raw data') Object.assign(payload, { snapshotJson: secret });
      if (change === 'player') reply.projectionRole = 'player';
      if (change === 'push') reply.presentation.assignment.reason = 'HOST_SYSTEM_EVENT';
      h.socket.message(reply);
    }
    expect(h.states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
    expect(JSON.stringify(h.states.at(-1))).not.toContain(secret);
    expect(h.socket.sent.join('')).not.toContain(secret);
  });

  it.each(['close', 'offline', 'pagehide', 'refusal', 'revoked'] as const)(
    'erases GM evidence if a selection cannot be confirmed (%s)',
    async (mode) => {
      const h = await enter();
      expect(
        h.connection.requestFormAction(choose, undefined, null, { versionIndex: '1' }).ok,
      ).toBe(true);
      if (mode === 'close') h.socket.serverClose();
      else if (mode === 'refusal')
        h.socket.message({
          messageType: 'navigation.form-action.refusal',
          protocolVersion: 2,
          navigationRequestId: id(h.socket),
          presentationUnchanged: true,
          revisions: frame('CMP-008').revisions,
          refusal: { code: 'NAVIGATION_UNAVAILABLE' },
        });
      else if (mode === 'revoked')
        h.socket.message({
          messageType: 'protocol.refusal',
          protocolVersion: 1,
          relatedCommandId: null,
          refusal: { code: 'UNRECOGNIZED', path: '$.checkpointContext', value: null },
        });
      else window.dispatchEvent(new Event(mode));
      expect(h.states.at(-1)).toMatchObject({
        kind: mode === 'refusal' || mode === 'revoked' ? 'host-refusal' : 'disconnected',
        checkpointWithdrawn: true,
        snapshot: null,
      });
      for (const storage of [window.localStorage, window.sessionStorage])
        for (const field of [old.versionHash, head.versionHash, settings.checkpointInspection])
          expect(JSON.stringify(storage)).not.toContain(field);
      if (mode === 'close') {
        expect(h.connection.reconnect().ok).toBe(true);
        const next = Socket.instances.at(-1)!;
        resume(next, 'CMP-008', { ...settings, checkpointInspection: '7'.repeat(64) });
        expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { formId: 'CMP-008' } });
        expect(next.sent).toHaveLength(1);
        expect(next.sent[0]).not.toContain(old.versionHash);
      }
    },
  );

  it('explains an incomplete legacy history without a fabricated row or selector', async () => {
    stub();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const socket = Socket.instances.at(-1)!;
    act(() => resume(socket, 'CMP-008', settings));
    const action = (key: string) =>
      container.querySelector<HTMLButtonElement>(`[data-atlas-action-key="${key}"]`);
    act(() => action(opening)!.click());
    act(() => socket.message(history(socket, null)));
    expect(container.textContent).toContain('Полная версия ещё не сохранена');
    expect(container.textContent).toContain('Подтверждённых реплик нет');
    expect(container.querySelector('code, select')).toBeNull();
    expect(action(choose)).toBeNull();
    expect(action(back)).not.toBeNull();
  });
});

describe('visible lifecycle controls', () => {
  it('shows both endpoints, accepts new settings and has no art picker', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    let editor: CampaignLifecycleEditor | null = null;
    act(() =>
      root.render(
        <CampaignLifecycleFields
          formId="CMP-008"
          projection={json(p)}
          onEditor={(value) => {
            editor = value;
          }}
        />,
      ),
    );
    expect(container.textContent).toContain('127.0.0.1:31771');
    expect(container.textContent).toContain('127.0.0.1:31770');
    container.querySelector<HTMLInputElement>('[name="title"]')!.value = 'Новое название';
    expect((editor as CampaignLifecycleEditor | null)?.readInputs()).toMatchObject({
      title: 'Новое название',
      network: p.networkForNextLaunch,
    });
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });
  it('clears password DOM synchronously when the real Atlas CTA sends its command', async () => {
    stub();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const socket = Socket.instances.at(-1)!;
    act(() => resume(socket, 'CMP-015'));
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(inputs).toHaveLength(3);
    for (const input of inputs) input.value = 'first-send-secret';
    // A real P-only host frame decodes a fresh but equal network object.
    act(() =>
      socket.message(
        frame(
          'CMP-015',
          { ...p, projectionRevision: p.projectionRevision + 1 },
          'network-gm-view:' + 'c'.repeat(64),
          'HOST_SYSTEM_EVENT',
        ),
      ),
    );
    expect(inputs.every((input) => input.value === 'first-send-secret')).toBe(true);
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.getAttribute('data-atlas-action-key') === 'CMP-015::CTA::003',
    );
    expect(button).toBeDefined();
    act(() => button!.click());
    expect(last(socket)).toMatchObject({ workflowCommandId: 'UI-CMD-MASTER-PASSWORD-CHANGE' });
    expect(inputs.every((input) => input.value === '')).toBe(true);
  });
});
