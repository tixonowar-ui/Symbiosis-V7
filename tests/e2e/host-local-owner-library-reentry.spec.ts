import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { GM_CONTEXT_STORAGE_KEY } from '../../src/web/forms/cmp/campaign-create.js';
import {
  HOST_OWNER_BIND_FINALS,
  HOST_OWNER_PROFILE_CREATE,
  HOST_SEAT_ACK,
  hostSeatViewValue,
} from '../../src/shared/host-seat.js';
import type { CampaignLocalContextResumeV3Message } from '../../src/shared/campaign-creation.js';
import type { JsonObject } from '../../src/shared/wire-protocol.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import { createHostLocalBrowserScenario } from '../fixtures/network-application-e2e.js';
import {
  createProfile,
  deferAndReturn,
  manage,
  selectOriginals,
} from '../fixtures/host-local-owner-browser.js';
import { atlasControl, networkForm } from '../fixtures/network-admission-browser.js';
import { verifyNeutralSurface } from '../fixtures/local-seat-browser.js';

test.use({ channel: 'chrome' });
const click = (page: Page, key: string) => atlasControl(page, key).click();
type Host = Awaited<ReturnType<typeof createHostLocalBrowserScenario>>['host'];
type Profile = Awaited<ReturnType<typeof createProfile>>;

function seat(raw: string) {
  const snapshot = JSON.parse(raw) as ProjectionSnapshotV2Message;
  if (snapshot.messageType !== 'projection.snapshot' || snapshot.protocolVersion !== 2) return;
  const part = [...snapshot.presentation.layers, snapshot.presentation.base].find((item) =>
    Object.hasOwn(item.roleFilteredPayload, 'hostSeatView'),
  );
  return part && hostSeatViewValue(part.roleFilteredPayload);
}

async function observe(page: Page) {
  const received: string[] = [];
  const bindCommands: string[] = [];
  const nativeResumes: { id: string; context: string }[] = [];
  const resumesWithProof: string[] = [];
  const requests: { raw: string; commandId: string; decision: string; handoffId: string }[] = [];
  let socket: WebSocketRoute | undefined;
  let replayId: string | undefined;
  const historical: JsonObject[] = [];
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    socket = server;
    route.onMessage((message) => {
      const raw = String(message),
        frame = JSON.parse(raw) as JsonObject;
      if (
        frame['messageType'] === 'campaign.local-context.resume' &&
        typeof frame['reconnectRequestId'] === 'string' &&
        typeof frame['gmLocalContextId'] === 'string'
      )
        nativeResumes.push({ id: frame['reconnectRequestId'], context: frame['gmLocalContextId'] });
      if (
        frame['messageType'] === 'host.seat.control' &&
        frame['operation'] === 'RESUME' &&
        typeof frame['deliveryKeyOrNull'] === 'string' &&
        typeof frame['requestId'] === 'string'
      )
        resumesWithProof.push(frame['requestId']);
      if (
        frame['messageType'] === 'command.request' &&
        frame['workflowCommandId'] === HOST_OWNER_BIND_FINALS &&
        typeof frame['commandId'] === 'string'
      )
        bindCommands.push(frame['commandId']);
      if (
        frame['messageType'] === 'command.request' &&
        frame['workflowCommandId'] === HOST_SEAT_ACK
      ) {
        const payload = frame['payload'] as JsonObject;
        if (
          typeof frame['commandId'] !== 'string' ||
          typeof payload['decision'] !== 'string' ||
          typeof payload['handoffId'] !== 'string'
        )
          throw Error('Malformed handoff acknowledgement');
        requests.push({
          raw,
          commandId: frame['commandId'],
          decision: payload['decision'],
          handoffId: payload['handoffId'],
        });
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const raw = String(message),
        frame = JSON.parse(raw) as JsonObject;
      received.push(raw);
      const receipt = frame['receipt'] as JsonObject | undefined;
      // The harness sends this one historical request. Its real response has no pending UI action.
      if (
        replayId &&
        frame['messageType'] === 'command.replay' &&
        receipt?.['commandId'] === replayId
      ) {
        historical.push(receipt);
        return;
      }
      route.send(message);
    });
  });
  return {
    received,
    requests,
    bindCommands,
    nativeResumes,
    resumesWithProof,
    receipt(id: string) {
      for (const raw of received) {
        const f = JSON.parse(raw) as JsonObject;
        const receipt = f['receipt'] as JsonObject | undefined;
        if (f['messageType'] === 'command.result' && receipt?.['commandId'] === id) return receipt;
      }
      throw Error('Missing committed ACK receipt');
    },
    async replay(ack: (typeof requests)[number]) {
      if (!socket) throw Error('Missing real owner connection');
      replayId = ack.commandId;
      socket.send(ack.raw);
      await expect.poll(() => historical.length).toBe(1);
      return historical[0]!;
    },
  };
}

async function verifyExpiredNativeTicket(
  page: Page,
  host: Host,
  context: string,
  secrets: string[],
) {
  const probe = await page.context().newPage();
  try {
    await probe.goto(new URL('/device-identity', host.baseURL).href);
    const request = {
      messageType: 'campaign.local-context.resume',
      protocolVersion: 3,
      gmLocalContextId: context,
      reconnectRequestId: randomUUID(),
      knownRevisions: { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 },
      supportedWorkflowCommandIds: [
        HOST_SEAT_ACK,
        HOST_OWNER_PROFILE_CREATE,
        HOST_OWNER_BIND_FINALS,
      ],
      unacknowledgedCommandIds: [],
    } satisfies CampaignLocalContextResumeV3Message;
    const frames = await probe.evaluate(
      ({ endpoint, request, timeout }) =>
        new Promise<string[]>((resolve, reject) => {
          const socket = new WebSocket(endpoint);
          const replies: string[] = [];
          const timer = setTimeout(() => {
            reject(Error('Timed out waiting for the native reconnect projection'));
            socket.close();
          }, timeout);
          socket.onopen = () => socket.send(JSON.stringify(request));
          socket.onmessage = (event) => {
            if (typeof event.data !== 'string') return;
            const frame = JSON.parse(event.data) as JsonObject;
            replies.push(event.data);
            if (frame['messageType'] === 'projection.snapshot') {
              resolve(replies);
              socket.close();
            }
            if (frame['messageType'] === 'protocol.refusal') socket.close();
          };
          socket.onclose = () => {
            clearTimeout(timer);
            reject(Error('Native reconnect closed before projection'));
          };
          socket.onerror = () => {
            clearTimeout(timer);
            reject(Error('Native reconnect failed'));
          };
        }),
      {
        endpoint: host.baseURL.replace(/^http/u, 'ws') + '/state',
        request,
        timeout: host.operationTimeoutMs,
      },
    );
    const capabilities = frames
      .map((raw) => JSON.parse(raw) as JsonObject)
      .find((frame) => frame['messageType'] === 'session.reconnect.capabilities');
    expect(capabilities?.['reconnectRequestId']).toBe(request.reconnectRequestId);
    // A neutral peer may negotiate ACK for a future curtain. No command is available on WAITING.
    expect([[], [HOST_SEAT_ACK]]).toContainEqual(capabilities?.['executableWorkflowCommandIds']);
    expect(JSON.parse(frames.at(-1)!) as ProjectionSnapshotV2Message).toMatchObject({
      projectionRole: 'player',
      presentation: {
        assignment: { reason: 'RECONNECT', correlationId: request.reconnectRequestId },
        base: {
          formId: 'APP-003',
          availableActionKeys: [],
          roleFilteredPayload: { hostSeatView: 'WAITING' },
        },
        layers: [],
      },
    });
    await verifyNeutralSurface(probe, frames, secrets);
  } finally {
    await probe.close();
  }
}

function acknowledgedCurtain(
  raw: string,
  expected: { handoffId: string; signedReturnContext: string },
) {
  const { payload } = JSON.parse(raw) as { payload: JsonObject };
  return (
    payload['handoffId'] === expected.handoffId &&
    payload['signedReturnContext'] === expected.signedReturnContext
  );
}

async function verifyWaitingPeer(
  page: Page,
  frames: string[],
  from: number,
  secrets: readonly string[],
) {
  await expect
    .poll(() => frames.slice(from).some((raw) => seat(raw)?.hostSeatView === 'WAITING'))
    .toBe(true);
  await expect(networkForm(page, 'APP-004')).toHaveCount(0);
  await verifyNeutralSurface(page, frames.slice(from), secrets);
}

async function selectProfile(master: Page, profile: Profile) {
  await click(master, 'CMP-009::CTA::005');
  await master.getByLabel('Существующий профиль').selectOption(profile.targetLocalOwnerId);
  await click(master, 'APP-003::CTA::012');
  await expect(master.getByText(/Выбран профиль/u)).toContainText(profile.targetLocalOwnerId);
}

async function bind(master: Page, owner: Page, ids: readonly string[]) {
  await click(master, 'APP-003::CTA::007');
  await click(owner, 'PLY-030::CTA::003');
  await selectOriginals(owner, ids);
  await click(owner, 'APP-003::CTA::008');
}

async function submitBoundOwner(master: Page, participant: Page, name: string, host: Host) {
  const previous = host.inspect().requests.map((row) => row['request_id']);
  await participant.getByRole('checkbox', { name, exact: true }).check();
  for (const key of [
    'APP-004::CTA::002',
    'APP-003::CTA::009',
    'NET-003::CTA::001',
    'NET-004::CTA::002',
  ])
    await click(participant, key);
  await click(master, 'PLY-030::CTA::001');
  await expect(networkForm(master, 'NET-017')).toBeVisible();
  const added = host.inspect().requests.filter((row) => !previous.includes(row['request_id']));
  expect(added).toHaveLength(1);
  const id = added[0]!['request_id'];
  if (typeof id !== 'string') throw Error('Missing submitted owner request');
  return id;
}

async function finishRejectedOwner(master: Page, participant: Page, requestId: string, host: Host) {
  await master.getByRole('radio', { name: 'Выбрать заявку ' + requestId, exact: true }).check();
  for (const key of [
    'NET-017::CTA::007',
    'NET-017::CTA::010',
    'NET-018::CTA::004',
    'NET-021::CTA::002',
  ])
    await click(master, key);
  await master
    .getByLabel('Причина окончательного отказа', { exact: true })
    .fill('Нужен другой состав');
  await master.getByRole('button', { name: 'Сохранить причину', exact: true }).click();
  await click(master, 'NET-022::CTA::003');
  await click(master, 'NET-022::CTA::001');
  await click(master, 'NET-021::CTA::001');
  await master
    .getByRole('combobox', { name: 'Локальная заявка для передачи', exact: true })
    .selectOption(requestId);
  await click(master, 'NET-017::CTA::011');
  await click(participant, 'PLY-030::CTA::001');
  // The ACK commits first. A separate RESUME fetches the owner's decision from the host.
  await expect(networkForm(participant, 'NET-007')).toBeVisible({
    timeout: host.operationTimeoutMs,
  });
  await click(participant, 'NET-007::CTA::005');
  await click(master, 'PLY-030::CTA::001');
  await expect(networkForm(master, 'NET-017')).toBeVisible();
}

function counters(host: Host) {
  const { copies, requests, decisions, sessions, tabs } = host.inspect();
  return {
    copies,
    requests,
    decisions,
    sessions,
    tabs,
    controllers: host.inspectOrdinarySeats().controllers,
  };
}

test('two existing owners re-enter their own libraries in campaign B after the signed campaign A grants are consumed', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const { host, master, participant, close } = await createHostLocalBrowserScenario(browser, 3);
  let failure: unknown;
  try {
    const observer = await observe(participant);
    const oldMaster = await observe(master);
    const originalDigest = host.inspectOwnerBinding().originalsSha256;
    const [first, second, third] = host.sourceIds as [string, string, string];
    await manage(master, host);
    const firstCampaign = host.inspect().campaigns[0]?.['campaign_id'];
    if (typeof firstCampaign !== 'string') throw Error('Missing saved campaign A');
    const x = await createProfile(master, host);
    await click(master, 'APP-003::CTA::007');
    await participant.goto(host.baseURL);
    const beforeSelector = observer.received.length;
    await click(participant, 'PLY-030::CTA::003');
    await expect(networkForm(participant, 'APP-004')).toBeVisible();
    await expect(participant.getByRole('checkbox')).toHaveCount(host.sourceIds.length);
    const selector = observer.received
      .slice(beforeSelector)
      .map(seat)
      .findLast((v) => v?.hostSeatView === 'BIND_SELECTOR');
    if (selector?.hostSeatView !== 'BIND_SELECTOR')
      throw Error('Missing real original catalogue in A');
    expect(selector.rows.map((row) => row.sourceUuid).sort()).toEqual([...host.sourceIds].sort());
    const names = new Map(selector.rows.map((row) => [row.sourceUuid, row.name]));
    await selectOriginals(participant, [first, second]);
    await click(participant, 'APP-003::CTA::008');
    await deferAndReturn(master, participant);
    const y = await createProfile(master, host);
    expect(y.targetProfileLabel).toBe(x.targetProfileLabel);
    expect(y.targetLocalOwnerId).not.toBe(x.targetLocalOwnerId);
    await bind(master, participant, [third]);
    await click(participant, 'PLY-030::CTA::004');
    const yRequest = await submitBoundOwner(master, participant, names.get(third)!, host);
    await host.assertOpenOwnerRequestBlocksRelease(firstCampaign);
    await finishRejectedOwner(master, participant, yRequest, host);
    await click(master, 'NET-017::CTA::006');
    const pending = host.inspectOwnerBinding().continuations;
    expect(pending).toHaveLength(1);
    await master.getByLabel('Отложенная передача').selectOption(pending[0]!.pendingContinuationId);
    await click(master, 'CMP-009::CTA::006');
    await click(participant, 'PLY-030::CTA::004');
    await expect(networkForm(participant, 'APP-004')).toBeVisible();
    const xRequest = await submitBoundOwner(master, participant, names.get(first)!, host);
    await finishRejectedOwner(master, participant, xRequest, host);
    expect(host.inspectAdmissionPublication().gmDecisions).toMatchObject([
      { decision: 'REJECT' },
      { decision: 'REJECT' },
    ]);
    const baseline = host.inspectOwnerBinding();
    expect(baseline.originalsSha256).toBe(originalDigest);
    expect(baseline.continuations).toEqual([]);
    expect(baseline.memberships).toEqual([
      { sourceUuid: first, ownerId: x.targetLocalOwnerId },
      { sourceUuid: second, ownerId: x.targetLocalOwnerId },
      { sourceUuid: third, ownerId: y.targetLocalOwnerId },
    ]);
    const counts = counters(host);
    const priorBind = [...observer.bindCommands];
    expect(priorBind).toHaveLength(2);
    const secrets = [
      ...host.sourceIds,
      ...names.values(),
      'Возвращение владельца',
      'Два независимых устройства',
    ];

    // Park the A tab without clearing its own host delivery on the final return to the GM.
    await master.goto(new URL('/device-identity', host.baseURL).href);
    const next = await host.startNextOwnerLibraryCampaign(firstCampaign);
    expect(next.campaignId).not.toBe(firstCampaign);
    expect(next.gmLocalContextId).not.toBe(next.previousGmLocalContextId);
    const closedEvents = host.inspectOrdinarySeats().events.map((row) => row.record_sha256);
    await verifyExpiredNativeTicket(participant, host, next.previousGmLocalContextId, secrets);
    const previousResumes = oldMaster.resumesWithProof.length;
    const expiredFrom = oldMaster.received.length;
    await master.goto(host.baseURL);
    await expect.poll(() => oldMaster.resumesWithProof.length).toBe(previousResumes + 1);
    const expiredId = oldMaster.resumesWithProof.at(-1)!;
    await expect
      .poll(() =>
        oldMaster.received.slice(expiredFrom).some((raw) => {
          if (seat(raw)?.hostSeatView !== 'WAITING') return false;
          const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
          return frame.presentation.assignment.correlationId === expiredId;
        }),
      )
      .toBe(true);
    await expect(master.locator('[data-atlas-action-key]')).toHaveCount(0);
    await master.keyboard.press('Escape');
    await master.keyboard.press('Enter');
    await verifyNeutralSurface(master, oldMaster.received.slice(expiredFrom), secrets);
    expect(host.inspectOrdinarySeats().events.map((row) => row.record_sha256)).toEqual(
      closedEvents,
    );
    expect(host.inspectOwnerBinding()).toEqual(baseline);
    expect(counters(host)).toEqual(counts);

    const gm = await master.context().newPage();
    const gmTraffic = await observe(gm);
    await gm.goto(new URL('/device-identity', host.baseURL).href);
    await gm.evaluate(({ key, ticket }) => sessionStorage.setItem(key, ticket), {
      key: GM_CONTEXT_STORAGE_KEY,
      ticket: next.gmLocalContextId,
    });
    await gm.goto(host.baseURL);
    await expect(networkForm(gm, 'CMP-009')).toBeVisible();
    await expect(atlasControl(gm, 'CMP-009::CTA::005')).toBeEnabled();
    expect(gmTraffic.nativeResumes).toMatchObject([{ context: next.gmLocalContextId }]);
    const firstView = gmTraffic.received
      .map((raw) => JSON.parse(raw) as ProjectionSnapshotV2Message)
      .find((frame) => frame.messageType === 'projection.snapshot');
    expect(firstView).toMatchObject({
      projectionRole: 'gm',
      presentation: {
        assignment: { correlationId: gmTraffic.nativeResumes[0]!.id, reason: 'RECONNECT' },
        base: {
          formId: 'CMP-009',
          roleFilteredPayload: {
            hostSeatView: 'MANAGE',
            campaignId: next.campaignId,
            gmContextId: next.gmLocalContextId,
          },
          availableActionKeys: expect.arrayContaining(['CMP-009::CTA::005']),
        },
        layers: [],
      },
    });
    let mark = observer.received.length;
    await participant.reload();
    await verifyWaitingPeer(participant, observer.received, mark, secrets);

    async function offer(profile: Profile) {
      const from = gmTraffic.received.length;
      await selectProfile(gm, profile);
      await expect(atlasControl(gm, 'APP-003::CTA::015')).toBeEnabled();
      await expect(gm.getByRole('checkbox')).toHaveCount(0);
      const setupFrames = gmTraffic.received.slice(from);
      const start = setupFrames.findIndex((raw) => seat(raw)?.hostSeatView === 'SETUP');
      expect(start).toBeGreaterThanOrEqual(0);
      const selected = setupFrames.map(seat).findLast((v) => v?.hostSeatView === 'SETUP');
      expect(selected?.selectedProfileOrNull).toEqual(profile);
      expect(selected?.profiles).toEqual(expect.arrayContaining([x, y]));
      expect(
        Object.entries(selected ?? {}).filter(
          ([key, value]) => key !== 'revision' && typeof value === 'number',
        ),
      ).toEqual([]);
      await expect(
        gm.getByText(/^(?:Количество листов|Всего листов|FINAL)\s*:\s*\d+$/iu),
      ).toHaveCount(0);
      await verifyNeutralSurface(gm, setupFrames.slice(start), secrets);
      const end = observer.received.length;
      await click(gm, 'APP-003::CTA::015');
      await expect(atlasControl(participant, 'PLY-030::CTA::004')).toBeVisible();
      const view = observer.received
        .slice(end)
        .map(seat)
        .findLast((v) => v?.hostSeatView === 'CURTAIN');
      if (view?.hostSeatView !== 'CURTAIN') throw Error('Missing current addressed curtain');
      expect(view.target).toMatchObject({ kind: 'CANDIDATE', ...profile });
      expect(view.decision).toBe('ACTIVATE_TARGET');
      await verifyNeutralSurface(participant, observer.received.slice(end), secrets);
      return view;
    }
    async function returnToGm() {
      await expect(atlasControl(gm, 'PLY-030::CTA::006')).toBeEnabled();
      const curtain = gmTraffic.received
        .map(seat)
        .findLast((view) => view?.hostSeatView === 'CURTAIN');
      if (curtain?.hostSeatView !== 'CURTAIN') throw Error('Missing signed GM return');
      expect(curtain.target).toEqual({ kind: 'GM' });
      expect(curtain.decision).toBe('RETURN_INITIATOR');
      const before = gmTraffic.requests.length;
      const beforeReturn = gmTraffic.received.length;
      await click(gm, 'PLY-030::CTA::006');
      await expect(networkForm(gm, 'CMP-009')).toBeVisible();
      const restored = gmTraffic.received
        .slice(beforeReturn)
        .map((raw) => JSON.parse(raw) as ProjectionSnapshotV2Message)
        .findLast((frame) => frame.messageType === 'projection.snapshot');
      expect(restored?.presentation.base).toMatchObject({
        formId: 'CMP-009',
        roleFilteredPayload: {
          hostSeatView: 'MANAGE',
          campaignId: next.campaignId,
          gmContextId: next.gmLocalContextId,
        },
      });
      expect(gmTraffic.requests.slice(before)).toMatchObject([{ decision: 'RETURN_INITIATOR' }]);
      expect(acknowledgedCurtain(gmTraffic.requests[before]!.raw, curtain)).toBe(true);
    }
    const cancelled = await offer(x);
    await click(participant, 'PLY-030::CTA::008');
    await returnToGm();
    const addressed = await offer(x);
    expect(addressed.handoffId).not.toBe(cancelled.handoffId);
    expect(addressed.signedReturnContext === cancelled.signedReturnContext).toBe(false);
    await host.restart();
    mark = observer.received.length;
    await participant.reload();
    await expect(atlasControl(participant, 'PLY-030::CTA::004')).toBeVisible();
    expect(
      observer.received
        .slice(mark)
        .map(seat)
        .findLast((v) => v?.hostSeatView === 'CURTAIN'),
    ).toMatchObject({ handoffId: addressed.handoffId });
    await verifyNeutralSurface(participant, observer.received.slice(mark), secrets);
    await gm.reload();
    await expect(atlasControl(gm, 'PLY-030::CTA::004')).toBeVisible();
    const gmBeforeX = gmTraffic.received.length;
    await click(participant, 'PLY-030::CTA::004');
    await expect(participant.getByRole('checkbox')).toHaveCount(2);
    for (const id of [first, second])
      await expect(
        participant.getByRole('checkbox', { name: names.get(id)!, exact: true }),
      ).toBeVisible();
    const originalAck = observer.requests.findLast((a) => a.handoffId === addressed.handoffId)!;
    expect(originalAck.decision).toBe('ACTIVATE_TARGET');
    expect(acknowledgedCurtain(originalAck.raw, addressed)).toBe(true);
    const originalReceipt = observer.receipt(originalAck.commandId);
    await verifyWaitingPeer(gm, gmTraffic.received, gmBeforeX, secrets);
    await verifyNeutralSurface(participant, observer.received.slice(mark), [
      third,
      names.get(third)!,
    ]);
    await click(participant, 'APP-004::CTA::002');
    await expect(atlasControl(participant, 'APP-003::CTA::009')).toHaveCount(0);
    await click(participant, 'APP-003::CTA::014');
    await returnToGm();

    const secondDelivery = await offer(y);
    expect(secondDelivery.handoffId).not.toBe(addressed.handoffId);
    expect(secondDelivery.signedReturnContext === addressed.signedReturnContext).toBe(false);
    mark = gmTraffic.received.length;
    const participantBeforeY = observer.received.length;
    await click(gm, 'PLY-030::CTA::004');
    await expect(gm.getByRole('checkbox')).toHaveCount(1);
    await expect(gm.getByRole('checkbox', { name: names.get(third)!, exact: true })).toBeVisible();
    expect(gmTraffic.requests.at(-1)).toMatchObject({
      handoffId: secondDelivery.handoffId,
      decision: 'ACTIVATE_TARGET',
    });
    expect(acknowledgedCurtain(gmTraffic.requests.at(-1)!.raw, secondDelivery)).toBe(true);
    await verifyWaitingPeer(participant, observer.received, participantBeforeY, secrets);
    await verifyNeutralSurface(gm, gmTraffic.received.slice(mark), [
      first,
      second,
      names.get(first)!,
      names.get(second)!,
    ]);
    const heads = host.inspectOrdinarySeats().events.map((r) => r.record_sha256);
    mark = observer.received.length;
    expect(await observer.replay(originalAck)).toEqual(originalReceipt);
    await expect(networkForm(participant, 'APP-004')).toHaveCount(0);
    await verifyNeutralSurface(participant, observer.received.slice(mark), secrets);
    await host.restart();
    await gm.reload();
    await expect(gm.getByRole('checkbox', { name: names.get(third)!, exact: true })).toBeVisible();
    await expect(gm.getByRole('checkbox')).toHaveCount(1);
    expect(host.inspectOrdinarySeats().events.map((r) => r.record_sha256)).toEqual(heads);
    await gm.getByRole('checkbox', { name: names.get(third)!, exact: true }).check();
    await click(gm, 'APP-004::CTA::002');
    await expect(atlasControl(gm, 'APP-003::CTA::009')).toBeEnabled();
    await click(gm, 'APP-003::CTA::014');
    await returnToGm();
    expect(host.inspectOwnerBinding()).toEqual(baseline);
    expect(counters(host)).toEqual(counts);
    expect(observer.bindCommands).toEqual(priorBind);
    expect(gmTraffic.bindCommands).toEqual([]);
  } catch (error) {
    failure = error;
  } finally {
    await close(failure);
  }
});
