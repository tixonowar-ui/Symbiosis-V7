import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { campaignLobbyPlayerProjectionValue } from '../../src/shared/campaign-lobby-presentation.js';
import {
  campaignReadyReceiptValue,
  type CampaignReadyReceipt,
} from '../../src/shared/campaign-lobby.js';
import type { HostToClientMessage } from '../../src/shared/wire-protocol.js';
import { hostAdmittedCopyProjectionValue } from '../../src/shared/host-admitted-copy.js';
import { hostSeatViewValue } from '../../src/shared/host-seat.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import {
  createProfile,
  manage,
  selectOriginals,
  submitBoundOwner,
} from '../fixtures/host-local-owner-browser.js';
import {
  peacePayload,
  seatSurfaces,
  verifyNeutralSurface,
} from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  networkForm,
  reviewNetworkAdmissionCopies,
  watchAdmissionWire,
  type GmReviewMonitor,
} from '../fixtures/network-admission-browser.js';
import { createHostLocalBrowserScenario } from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });
type Host = Awaited<ReturnType<typeof createHostLocalBrowserScenario>>['host'];
type Seat = ReturnType<Host['inspectHostLocalRoster']>[number];
const click = (page: Page, key: string) => atlasControl(page, key).click();
const seats = (page: Page) =>
  page.getByRole('combobox', { name: 'Место для передачи', exact: true });

function switchFrame(raw: string) {
  const frame = JSON.parse(raw) as {
    messageType: string;
    operation?: string;
    actionKey?: string;
    targetSeatId?: string;
    requestId?: string;
    reconnectRequestId?: string;
    navigationRequestId?: string;
    commandId?: string;
    receipt?: { commandId?: string };
    refusal?: { code?: string };
    expectedProjectionRevision?: number;
    revisions?: { projectionRevision: number };
    presentation?: ProjectionSnapshotV2Message['presentation'];
  };
  const p = frame.presentation;
  return {
    type: frame.messageType,
    operation: frame.operation ?? frame.actionKey,
    targetSeatId: frame.targetSeatId,
    correlation:
      p?.assignment.correlationId ??
      frame.requestId ??
      frame.navigationRequestId ??
      frame.reconnectRequestId ??
      frame.commandId ??
      frame.receipt?.commandId,
    refusal: frame.refusal?.code,
    base: p?.base.formId,
    layers: p?.layers.map((layer) => layer.formId),
    reason: p?.assignment.reason,
    revision: frame.revisions?.projectionRevision ?? frame.expectedProjectionRevision,
  };
}

type TraceSwitch = (direction: 'send' | 'receive', raw: string) => void;

async function observe(page: Page, delayReady = false) {
  let collecting = false;
  let trace: TraceSwitch | undefined;
  const frames: string[] = [];
  const record = (raw: string) => {
    if (collecting) frames.push(raw);
  };
  let bound = false,
    armed = false,
    commandId: string | undefined;
  let readyReceipt: CampaignReadyReceipt | undefined;
  const held: (() => void)[] = [];
  if (delayReady) {
    await page.routeWebSocket('**/state', (route) => {
      const server = route.connectToServer();
      bound = true;
      route.onMessage((message) => {
        trace?.('send', String(message));
        if (armed) {
          const request = JSON.parse(String(message)) as {
            workflowCommandId?: string;
            commandId?: string;
          };
          if (request.workflowCommandId === 'UI-CMD-CAMPAIGN-READY-SET')
            commandId = request.commandId;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const raw = String(message);
        trace?.('receive', raw);
        const deliver = () => {
          record(raw);
          route.send(message);
        };
        if (commandId === undefined) return deliver();
        const frame = JSON.parse(raw) as HostToClientMessage;
        if (frame.messageType === 'command.result' && frame.receipt.commandId === commandId)
          readyReceipt = campaignReadyReceiptValue(frame.receipt.result['remoteReceipt']);
        held.push(deliver);
      });
    });
  } else {
    page.on('websocket', (socket) => {
      if (new URL(socket.url()).pathname !== '/state') return;
      socket.on('framesent', ({ payload }) => trace?.('send', String(payload)));
      socket.on('framereceived', ({ payload }) => {
        const raw = String(payload);
        trace?.('receive', raw);
        record(raw);
      });
    });
  }
  return {
    page,
    frames,
    traceSwitch(listener?: TraceSwitch) {
      trace = listener;
    },
    holdReady() {
      expect(bound).toBe(true);
      armed = true;
    },
    receipt: () => readyReceipt,
    releaseReady() {
      armed = false;
      commandId = undefined;
      for (const deliver of held.splice(0)) deliver();
    },
    reset() {
      frames.length = 0;
      collecting = true;
    },
  };
}

function seatView(raw: string) {
  const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
  if (frame.messageType !== 'projection.snapshot' || frame.protocolVersion !== 2) return;
  const form = [...frame.presentation.layers, frame.presentation.base].find((part) =>
    Object.hasOwn(part.roleFilteredPayload, 'hostSeatView'),
  );
  return form && hostSeatViewValue(form.roleFilteredPayload);
}

function lobbyPayload(raw: string) {
  if (!raw.includes('"projectionVariant":"LOBBY_SNAPSHOT"')) return null;
  const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
  if (frame.messageType !== 'projection.snapshot' || frame.protocolVersion !== 2) return null;
  const base = frame.presentation.base;
  return base.formId === 'NET-006'
    ? campaignLobbyPlayerProjectionValue(base.roleFilteredPayload)
    : null;
}

async function verifyPlayerSurfaces(page: Page, frames: string[], foreign: string[]) {
  for (const [surface, contents] of Object.entries(await seatSurfaces(page, frames))) {
    for (const secret of foreign) expect(contents, surface).not.toContain(secret);
    expect(contents, surface).not.toMatch(
      /"projectionRole"\s*:\s*"gm"|"fullCampaignCopyDiffs"\s*:|Network-test-master-secret/u,
    );
  }
}

function resultFrame(raw: string) {
  const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
  return frame.messageType === 'projection.snapshot' &&
    frame.protocolVersion === 2 &&
    frame.presentation.base.formId === 'NET-027'
    ? frame
    : undefined;
}

async function verifyAdmittedResult(
  owner: Page,
  frames: string[],
  entry: Seat,
  others: Seat[],
  requestId: string,
  timeout: number,
) {
  const form = owner.getByRole('group', { name: 'AtlasForm NET-027', exact: true });
  await expect(form).toBeVisible({ timeout });
  const diff = form.getByRole('region', {
    name: 'Изменения: ' + entry.diff.characterName,
    exact: true,
  });
  await expect(diff).toContainText(entry.location!);
  await expect(form.getByText('После — полный кампанийный лист', { exact: true })).toHaveCount(1);
  const start = frames.findIndex((raw) => resultFrame(raw) !== undefined);
  expect(start).toBeGreaterThanOrEqual(0);
  const roster = [entry, ...others];
  const ownIds = roster
    .filter((seat) => seat.profileOwnerId === entry.profileOwnerId)
    .map((seat) => seat.campaignCharacterId)
    .sort();
  for (const raw of frames.slice(0, start)) {
    const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
    const base =
      frame.messageType === 'projection.snapshot' && frame.protocolVersion === 2
        ? frame.presentation.base
        : undefined;
    let outside = raw;
    let foreignContent = raw;
    let siblingContent = raw;
    if (base?.formId === 'NET-006') {
      const payload = base.roleFilteredPayload;
      outside = JSON.stringify(frame, (_key, value: unknown) => (value === payload ? null : value));
      expect(seatView(raw)).toMatchObject({
        hostSeatView: 'ACTIVE',
        networkScopeIdOrNull: entry.networkScopeId,
        target: {
          kind: 'PLAYER',
          targetLocalOwnerId: entry.profileOwnerId,
          localControllerSeatId: entry.localControllerSeatId,
        },
      });
      expect(payload).toMatchObject({
        requestIdOrNull: requestId,
        targetLocalOwnerId: entry.profileOwnerId,
        controllerSeat: entry.localControllerSeatId,
        networkScopeId: entry.networkScopeId,
      });
      if (payload['projectionVariant'] === 'LOBBY_SNAPSHOT') {
        const view = campaignLobbyPlayerProjectionValue(payload);
        expect(view.lobby.ownCopies.map((copy) => copy.campaignCharacterId).sort()).toEqual(ownIds);
        expect(view.lobby.selectedCopy.campaignCharacterId).toBe(entry.campaignCharacterId);
        expect(isDeepStrictEqual(view.lobby.selectedCopy.sheet, entry.sheet)).toBe(true);
        expect(roster.map((seat) => seat.campaignCharacterId)).toEqual(
          expect.arrayContaining([...view.lobby.includedCampaignCharacterIds]),
        );
        // The readiness list alone can name other profiles' opaque campaign IDs.
        foreignContent = JSON.stringify([
          outside,
          {
            ...view,
            lobby: { ...view.lobby, includedCampaignCharacterIds: [] },
          },
        ]);
        siblingContent = outside;
      } else {
        const view = hostAdmittedCopyProjectionValue(payload);
        expect(view.admissionReceiptId).toBe(entry.admissionReceiptId);
        expect(isDeepStrictEqual(view.selectedDiff, entry.diff)).toBe(true);
      }
    }
    expect(raw).not.toMatch(
      /"projectionRole"\s*:\s*"gm"|"fullCampaignCopyDiffs"\s*:|Network-test-master-secret/u,
    );
    expect(outside).not.toMatch(
      /"(?:sheet|mechanicalSheet|beforeSheet|afterSheet|selectedDiff)"\s*:/u,
    );
    for (const other of others) {
      expect(raw).not.toContain(other.sourceUuid);
      expect(raw).not.toContain(other.networkScopeId);
      const content =
        other.profileOwnerId === entry.profileOwnerId ? siblingContent : foreignContent;
      for (const secret of [
        other.diff.characterName,
        other.location!,
        other.localControllerSeatId,
        other.campaignCharacterId,
      ])
        expect(content).not.toContain(secret);
    }
  }
  const delivered = frames.slice(start);
  for (const raw of delivered) {
    const frame = resultFrame(raw);
    if (frame === undefined) continue;
    expect(frame.presentation.base.availableActionKeys).toContain('NET-027::CTA::001');
    const view = hostAdmittedCopyProjectionValue(frame.presentation.base.roleFilteredPayload);
    expect(isDeepStrictEqual(view.selectedDiff, entry.diff)).toBe(true);
    expect(view).toMatchObject({
      requestIdOrNull: requestId,
      admissionReceiptId: entry.admissionReceiptId,
      targetLocalOwnerId: entry.profileOwnerId,
      networkScopeId: entry.networkScopeId,
      controllerSeat: entry.localControllerSeatId,
      selectedCopy: {
        campaignCharacterId: entry.campaignCharacterId,
        controllerBindingOrNull: { localControllerSeatId: entry.localControllerSeatId },
      },
    });
  }
  await verifyPlayerSurfaces(
    owner,
    delivered,
    others.flatMap((other) => [
      other.sourceUuid,
      other.diff.characterName,
      other.location!,
      other.localControllerSeatId,
      other.networkScopeId,
      other.campaignCharacterId,
    ]),
  );
}

async function accept(
  master: Page,
  owner: Page,
  request: string,
  siblingRequest: string,
  locations: readonly string[],
  host: Host,
  monitor: GmReviewMonitor,
) {
  const previousSeats = host.inspectOrdinarySeats().controllers;
  // Both owners are waiting. Let the shared device's idle peer channel expire before GM writes the queue.
  const queue = master.getByRole('group', { name: 'AtlasForm NET-017', exact: true });
  for (const id of [request, siblingRequest]) {
    const row = queue.getByRole('article', { name: 'Заявка ' + id, exact: true });
    await expect(row.getByText('Связь потеряна.', { exact: true })).toBeVisible({
      timeout: host.operationTimeoutMs,
    });
  }
  await master.getByRole('radio', { name: 'Выбрать заявку ' + request, exact: true }).check();
  await click(master, 'NET-017::CTA::007');
  await click(master, 'NET-017::CTA::010');
  await reviewNetworkAdmissionCopies(master, true, locations, host.operationTimeoutMs, monitor);
  await click(master, 'NET-018::CTA::004');
  await click(master, 'NET-021::CTA::005');
  await expect
    .poll(() => host.inspect().copies.filter((c) => c['lifecycle_state'] === 'PROPOSED').length, {
      timeout: host.operationTimeoutMs,
    })
    .toBe(locations.length);
  await click(master, 'NET-021::CTA::001');
  await master
    .getByRole('combobox', { name: 'Локальная заявка для передачи', exact: true })
    .selectOption(request);
  await click(master, 'NET-017::CTA::011');
  await click(owner, 'PLY-030::CTA::001');
  await expect(networkForm(owner, 'NET-027')).toBeVisible({ timeout: host.operationTimeoutMs });
  expect(host.inspectOrdinarySeats().controllers).toEqual(previousSeats);
  await click(owner, 'NET-027::CTA::003');
  await expect(networkForm(owner, 'NET-006')).toBeVisible({ timeout: host.operationTimeoutMs });
  expect(host.inspectOrdinarySeats().controllers).toHaveLength(
    previousSeats.length + locations.length,
  );
}

async function returnFromLobby(
  master: Page,
  owner: Page,
  host: Host,
  monitor: GmReviewMonitor,
  observers: Awaited<ReturnType<typeof observe>>[],
  campaignId: string,
  privateMarkers: string[],
) {
  const from = monitor.length;
  const previous = host.inspectOrdinarySeats();
  const markers = [...privateMarkers, ...previous.controllers.map((c) => c.campaign_character_id)];
  for (const observer of observers) observer.reset();
  await click(owner, 'NET-006::CTA::005');
  await click(master, 'PLY-030::CTA::001');
  try {
    await expect(networkForm(master, 'NET-016')).toBeVisible({ timeout: host.operationTimeoutMs });
  } catch (error) {
    await test.info().attach('gm-lobby-return', {
      contentType: 'application/json',
      body: JSON.stringify(
        monitor.slice(from).map(({ type, form, reason }) => ({ type, form, reason })),
      ),
    });
    throw error;
  }
  const events = host.inspectOrdinarySeats().events.slice(previous.events.length);
  const begins = events.filter((event) => event.kind === 'BEGIN');
  const acknowledgements = events.filter((event) => event.kind === 'ACK');
  expect(begins).toHaveLength(1);
  expect(acknowledgements).toHaveLength(1);
  const ack = acknowledgements[0]!;
  expect(ack.handoff_id).toBe(begins[0]!.handoff_id);
  const reply = { timeout: host.operationTimeoutMs };
  await Promise.all(
    observers.map(async ({ page, frames }) => {
      const curtainIndex = () =>
        frames.findIndex((raw) => {
          const view = seatView(raw);
          return (
            view?.hostSeatView === 'CURTAIN' &&
            view.handoffId === ack.handoff_id &&
            view.target.kind === 'GM'
          );
        });
      await expect.poll(curtainIndex, reply).toBeGreaterThanOrEqual(0);
      const curtain = curtainIndex();
      await expect
        .poll(
          () =>
            frames.slice(curtain + 1).some((raw) => {
              const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
              if (
                frame.messageType !== 'projection.snapshot' ||
                frame.protocolVersion !== 2 ||
                frame.presentation.assignment.reason !== 'RECONNECT'
              )
                return false;
              const view = seatView(raw);
              if (!view || view.revision < ack.revision) return false;
              return page === master
                ? frame.presentation.base.formId === 'NET-016' &&
                    frame.presentation.base.roleFilteredPayload['campaignId'] === campaignId &&
                    view.hostSeatView === 'ACTIVE' &&
                    view.target.kind === 'GM' &&
                    view.receiptId === ack.receipt_id
                : view.hostSeatView === 'WAITING';
            }),
          reply,
        )
        .toBe(true);
      if (page === master) {
        const result = frames
          .map((raw) => JSON.parse(raw) as HostToClientMessage)
          .find(
            (frame) =>
              frame.messageType === 'command.result' && frame.receipt.commandId === ack.command_id,
          );
        expect(result).toMatchObject({
          lifecycleState: 'COMMITTED',
          receipt: {
            receiptId: ack.receipt_id,
            revisions: { projectionRevision: ack.revision },
            result: { handoffId: ack.handoff_id, decision: 'ACTIVATE_TARGET' },
          },
        });
        await expect(networkForm(master, 'NET-016')).toBeVisible(reply);
      } else {
        await expect(page.getByText('Ожидание передачи устройства.', { exact: true })).toBeVisible(
          reply,
        );
        await verifyNeutralSurface(page, frames.slice(curtain), markers);
      }
    }),
  );
  const gm = observers.find(({ page }) => page === master)!;
  // A passive peer may have changed the native cursor while the four documents were reconnecting.
  await expect
    .poll(() => {
      const latest = gm.frames
        .map((raw) => JSON.parse(raw) as ProjectionSnapshotV2Message)
        .findLast(
          (frame) => frame.messageType === 'projection.snapshot' && frame.protocolVersion === 2,
        );
      if (latest?.presentation.base.formId !== 'NET-016') return false;
      const cursor = host.inspectHostSwitch(campaignId).gmCursor;
      return cursor?.form === 'NET-016' && cursor.revision === latest.revisions.projectionRevision;
    }, reply)
    .toBe(true);
}

test('two local owners accept two plus one characters and manually switch and restore their three admitted seats', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const {
    host,
    master,
    participant: selector,
    openPage,
    close,
  } = await createHostLocalBrowserScenario(browser, 3);
  let failure: unknown;
  try {
    const x = await openPage();
    const y = await openPage();
    const observers = await Promise.all(
      [master, selector, x, y].map((page) => observe(page, page === x)),
    );
    const gmWire = watchAdmissionWire(master);
    const reply = { timeout: host.operationTimeoutMs };
    const originalDigest = host.inspectOwnerBinding().originalsSha256;
    const [first, second, third] = host.sourceIds as [string, string, string];
    await manage(master, host);
    const campaign = host.inspect().campaigns[0]?.['campaign_id'];
    if (typeof campaign !== 'string') throw Error('Missing persisted campaign');

    const xProfile = await createProfile(master, host);
    await click(master, 'APP-003::CTA::007');
    await selector.goto(host.baseURL);
    await click(selector, 'PLY-030::CTA::003');
    const names = new Map<string, string>();
    for (const id of host.sourceIds) {
      const label = selector.getByRole('checkbox', { name: new RegExp(id, 'u') }).locator('..');
      const text = (await label.innerText()).trim();
      const suffix = ' (' + id + ')';
      expect(text.endsWith(suffix)).toBe(true);
      names.set(id, text.slice(0, -suffix.length));
    }
    expect(new Set(names.values()).size).toBe(3);
    await selectOriginals(selector, [first, second]);
    await click(selector, 'APP-003::CTA::008');
    await x.goto(host.baseURL);
    await click(x, 'PLY-030::CTA::004');
    await expect(networkForm(x, 'APP-004')).toBeVisible(reply);
    await expect(x.getByRole('checkbox')).toHaveCount(2);
    const xRequest = await submitBoundOwner(
      master,
      x,
      [names.get(first)!, names.get(second)!],
      host,
    );
    await click(master, 'NET-017::CTA::006');
    const yProfile = await createProfile(master, host);
    expect(yProfile.targetProfileLabel).toBe(xProfile.targetProfileLabel);
    expect(yProfile.targetLocalOwnerId).not.toBe(xProfile.targetLocalOwnerId);
    await click(master, 'APP-003::CTA::007');
    await click(selector, 'PLY-030::CTA::003');
    await selectOriginals(selector, [third]);
    await click(selector, 'APP-003::CTA::008');
    await y.goto(host.baseURL);
    await click(y, 'PLY-030::CTA::004');
    await expect(networkForm(y, 'APP-004')).toBeVisible(reply);
    await expect(y.getByRole('checkbox')).toHaveCount(1);
    const yRequest = await submitBoundOwner(master, y, [names.get(third)!], host);
    expect(yRequest).not.toBe(xRequest);
    expect(host.inspectOrdinarySeats().controllers).toEqual([]);
    const xLocations = ['Северный маяк', 'Восточная башня'];
    const yLocations = ['Южная пристань'];
    const privateMarkers = [...host.sourceIds, ...names.values(), ...xLocations, ...yLocations];
    const returnToMaster = (owner: Page) =>
      returnFromLobby(master, owner, host, gmWire, observers, campaign, privateMarkers);
    await accept(master, x, xRequest, yRequest, xLocations, host, gmWire);
    await returnToMaster(x);
    for (const key of ['NET-016::CTA::001', 'CMP-007::CTA::006', 'CMP-006::CTA::002'])
      await click(master, key);
    await accept(master, y, yRequest, xRequest, yLocations, host, gmWire);
    await returnToMaster(y);

    const roster = host.inspectHostLocalRoster(campaign);
    const controllers = host.inspectOrdinarySeats().controllers;
    const binding = host.inspectOwnerBinding();
    const { tabs, copies } = host.inspect();
    expect(tabs).toHaveLength(3);
    expect(copies).toHaveLength(3);
    expect(controllers).toHaveLength(3);
    expect(roster).toHaveLength(3);
    expect(new Set(roster.map((entry) => entry.networkScopeId)).size).toBe(3);
    expect(new Set(roster.map((entry) => entry.localControllerSeatId)).size).toBe(3);
    expect(new Set(roster.map((entry) => entry.campaignCharacterId)).size).toBe(3);
    const bySource = (id: string) => {
      const match = roster.find((entry) => entry.sourceUuid === id);
      if (!match) throw Error('Missing admitted source ' + id);
      return match;
    };
    const firstSeat = bySource(first),
      secondSeat = bySource(second),
      thirdSeat = bySource(third);
    expect(firstSeat.admissionReceiptId).toBe(secondSeat.admissionReceiptId);
    expect(thirdSeat.admissionReceiptId).not.toBe(firstSeat.admissionReceiptId);
    expect([firstSeat.location, secondSeat.location].sort()).toEqual([...xLocations].sort());
    expect(thirdSeat.location).toBe(yLocations[0]);
    expect(binding.originalsSha256).toBe(originalDigest);
    for (const entry of roster) {
      const profile = entry.sourceUuid === third ? yProfile : xProfile;
      expect(entry.profileOwnerId).toBe(profile.targetLocalOwnerId);
      expect(binding.memberships).toContainEqual({
        sourceUuid: entry.sourceUuid,
        ownerId: entry.profileOwnerId,
      });
      expect(tabs).toContainEqual(
        expect.objectContaining({
          tab_id: entry.localControllerSeatId,
          network_scope_id: entry.networkScopeId,
        }),
      );
      expect(controllers).toContainEqual({
        campaign_id: campaign,
        campaign_character_id: entry.campaignCharacterId,
        local_controller_seat_id: entry.localControllerSeatId,
        owner_device_id: host.deviceId,
        input_lane_id: entry.localControllerSeatId,
      });
      expect(copies).toContainEqual(
        expect.objectContaining({
          campaign_character_id: entry.campaignCharacterId,
          source_uuid: entry.sourceUuid,
          lifecycle_state: 'ACTIVE',
        }),
      );
    }

    await master.getByLabel('День календаря', { exact: true }).fill('2');
    await master.getByLabel('Час', { exact: true }).fill('21');
    await master.getByLabel('Минута', { exact: true }).fill('7');
    await click(master, 'NET-016::CTA::004');
    const ownerPage = (entry: Seat) =>
      entry.profileOwnerId === xProfile.targetLocalOwnerId ? x : y;
    for (const entry of [firstSeat, secondSeat, thirdSeat]) {
      const owner = ownerPage(entry);
      const monitor = observers.find((observer) => observer.page === owner)!;
      const ownIds = roster
        .filter((other) => other.profileOwnerId === entry.profileOwnerId)
        .map((other) => other.campaignCharacterId)
        .sort();
      const otherOwners = roster.filter((other) => other.profileOwnerId !== entry.profileOwnerId);
      await seats(master).selectOption(entry.localControllerSeatId);
      await click(master, 'NET-016::CTA::006');
      await expect(networkForm(owner, 'PLY-030')).toBeVisible(reply);
      monitor.reset();
      await click(owner, 'PLY-030::CTA::001');
      await expect(networkForm(owner, 'NET-006')).toBeVisible(reply);
      const lobbyFrames = () => monitor.frames.map(lobbyPayload).filter((view) => view !== null);
      const allIncluded = roster.map((other) => other.campaignCharacterId).sort();
      await expect
        .poll(() => lobbyFrames().at(-1)?.lobby.includedCampaignCharacterIds.toSorted(), reply)
        .toEqual(allIncluded);
      for (const lobby of lobbyFrames()) {
        expect(lobby).toMatchObject({
          requestIdOrNull: entry.sourceUuid === third ? yRequest : xRequest,
          networkScopeId: entry.networkScopeId,
          controllerSeat: entry.localControllerSeatId,
          targetLocalOwnerId: entry.profileOwnerId,
          lobby: { selectedCopy: { campaignCharacterId: entry.campaignCharacterId } },
        });
        expect(lobby.lobby.ownCopies.map((copy) => copy.campaignCharacterId).sort()).toEqual(
          ownIds,
        );
        expect(lobby.ownCampaignCopies.map((copy) => copy.campaignCharacterId).sort()).toEqual(
          ownIds,
        );
        expect(
          lobby.controllerBindings.map((controller) => controller.campaignCharacterId).sort(),
        ).toEqual(ownIds);
        expect(isDeepStrictEqual(lobby.lobby.selectedCopy.sheet, entry.sheet)).toBe(true);
      }
      // Included IDs belong to device-wide readiness. Only this owner's request can disclose sheets, names or controller addresses.
      const privateMarkers = otherOwners.flatMap((other) => [
        other.sourceUuid,
        names.get(other.sourceUuid)!,
        other.location!,
        other.localControllerSeatId,
        other.networkScopeId,
      ]);
      await verifyPlayerSurfaces(owner, monitor.frames, privateMarkers);
      monitor.reset();
      await click(owner, 'NET-006::CTA::001');
      const others = roster.filter((other) => other !== entry);
      const requestId = entry.sourceUuid === third ? yRequest : xRequest;
      await verifyAdmittedResult(
        owner,
        monitor.frames,
        entry,
        others,
        requestId,
        host.operationTimeoutMs,
      );
      if (entry === secondSeat) {
        // Restore the historical view on the prepared sibling tab, with its original admission channel.
        await host.restart();
        for (const observer of observers) {
          observer.reset();
          await observer.page.reload({ waitUntil: 'commit' });
        }
        await verifyAdmittedResult(
          owner,
          monitor.frames,
          entry,
          others,
          requestId,
          host.operationTimeoutMs,
        );
      }
      await click(owner, 'NET-027::CTA::001');
      await expect(networkForm(owner, 'NET-006')).toBeVisible(reply);
      const ready = owner.getByText('Ваше устройство готово.', { exact: true });
      if (entry === firstSeat) {
        const transfer = atlasControl(owner, 'NET-006::CTA::005');
        await expect(transfer).toBeEnabled(reply);
        const active = monitor.frames.map(seatView).findLast((v) => v?.hostSeatView === 'ACTIVE');
        if (active?.hostSeatView !== 'ACTIVE') throw Error('Missing confirmed owner before Ready');
        expect(active.target).toMatchObject({
          kind: 'PLAYER',
          localControllerSeatId: entry.localControllerSeatId,
          targetLocalOwnerId: entry.profileOwnerId,
        });
        const events = host.inspectOrdinarySeats().events;
        const beforeReady = monitor.frames.length;
        monitor.holdReady();
        try {
          await click(owner, 'NET-006::CTA::003');
          await expect.poll(monitor.receipt, reply).toBeDefined();
          const receipt = monitor.receipt()!;
          expect(receipt).toMatchObject({ ready: true, ownerDeviceId: host.deviceId });
          expect(host.inspectLobbyReceipt(campaign, receipt.commandId)).toEqual(receipt);
          await expect(
            owner.locator('[data-atlas-action-key="NET-006::CTA::005"]:enabled'),
          ).toHaveCount(0);
          await expect(ready).toHaveCount(0);
          await expect(networkForm(owner, 'NET-006')).toBeVisible();
          await expect(networkForm(owner, 'PLY-030')).toHaveCount(0);
          expect(host.inspectOrdinarySeats().events).toEqual(events);
        } finally {
          monitor.releaseReady();
        }
        await expect(ready).toBeVisible(reply);
        await expect(transfer).toBeEnabled(reply);
        const resumed = monitor.frames
          .slice(beforeReady)
          .map(seatView)
          .findLast((v) => v?.hostSeatView === 'ACTIVE');
        expect(resumed).toMatchObject({ receiptId: active.receiptId, target: active.target });
        expect(host.inspectOrdinarySeats().events).toEqual(events);
      } else if (!(await ready.isVisible())) await click(owner, 'NET-006::CTA::003');
      await expect(ready).toBeVisible(reply);
      await returnToMaster(owner);
    }
    await click(master, 'NET-016::CTA::002');
    await expect(networkForm(master, 'GM-001')).toBeVisible(reply);

    function secrets(entries: Seat[]) {
      return entries.flatMap((entry) => [
        entry.campaignCharacterId,
        entry.sourceUuid,
        names.get(entry.sourceUuid)!,
        entry.location!,
      ]);
    }
    async function verifyPlayer(entry: Seat) {
      const owner = ownerPage(entry);
      const monitor = observers.find((item) => item.page === owner)!;
      await expect(networkForm(owner, 'PLY-001')).toBeVisible(reply);
      const scene = owner.getByRole('region', { name: 'Мирная сцена персонажа' });
      await expect(scene).toContainText(entry.location!);
      await expect(scene).toContainText('День 2, 21:07');
      const peace = monitor.frames.map(peacePayload).filter((value) => value !== null);
      expect(peace.length).toBeGreaterThan(0);
      for (const view of peace) {
        expect(isDeepStrictEqual(view.mechanicalSheet, entry.sheet)).toBe(true);
        expect(view).toMatchObject({
          requestIdOrNull: entry.sourceUuid === third ? yRequest : xRequest,
          campaignCharacterId: entry.campaignCharacterId,
          controllerSeat: entry.localControllerSeatId,
          campaignId: campaign,
          networkScopeId: entry.networkScopeId,
          deviceId: host.deviceId,
          effectiveController: {
            localControllerSeatId: entry.localControllerSeatId,
            inputLaneId: entry.localControllerSeatId,
          },
          location: { location: entry.location },
        });
      }
      const grant = monitor.frames.map(seatView).findLast((v) => v?.hostSeatView === 'ACTIVE');
      expect(grant).toMatchObject({
        target: {
          kind: 'PLAYER',
          localControllerSeatId: entry.localControllerSeatId,
          targetLocalOwnerId: entry.profileOwnerId,
        },
        networkScopeIdOrNull: entry.networkScopeId,
      });
      const foreign = secrets(roster.filter((other) => other !== entry));
      await verifyPlayerSurfaces(owner, monitor.frames, foreign);
      if (grant?.hostSeatView !== 'ACTIVE') throw Error('Missing active seat receipt');
      return grant.receiptId;
    }

    async function switchFrom(from: Page, entry?: Seat) {
      const target = entry ? ownerPage(entry) : master;
      const peers = observers.filter(({ page }) => [master, from, target].includes(page));
      const wire: (ReturnType<typeof switchFrame> & { page: string; direction: string })[] = [];
      for (const observer of peers) {
        const page = observer.page === master ? 'gm' : observer.page === x ? 'owner-x' : 'owner-y';
        observer.traceSwitch((direction, raw) => {
          if (wire.length === 20) wire.shift();
          wire.push({ page, direction, ...switchFrame(raw) });
        });
      }
      let before: ReturnType<Host['inspectHostSwitch']> | undefined;
      try {
        await click(from, from === master ? 'GM-001::CTA::012' : 'PLY-001::CTA::015');
        await click(from, 'PLY-027::CTA::004');
        await expect(networkForm(from, 'PLY-028')).toBeVisible(reply);
        if (entry) await seats(from).selectOption(entry.localControllerSeatId);
        before = host.inspectHostSwitch(firstSeat.campaignId);
        for (const observer of observers) observer.reset();
        await click(from, entry ? 'PLY-028::CTA::003' : 'PLY-028::CTA::002');
        await expect(networkForm(target, 'PLY-030')).toBeVisible(reply);
        const transition = host.inspectOrdinarySeats().events.at(-1)!;
        expect(transition.kind).toBe('BEGIN');
        const markers = secrets(roster);
        for (const observer of observers) {
          const curtain = () =>
            observer.frames.findIndex((raw) => {
              const view = seatView(raw);
              return view?.hostSeatView === 'CURTAIN' && view.handoffId === transition.handoff_id;
            });
          await expect.poll(curtain, reply).toBeGreaterThanOrEqual(0);
          await expect(networkForm(observer.page, 'PLY-030')).toBeVisible(reply);
          await verifyNeutralSurface(observer.page, observer.frames.slice(curtain()), markers);
          observer.reset();
        }
        await click(target, 'PLY-030::CTA::001');
        if (entry) await verifyPlayer(entry);
        else await expect(networkForm(master, 'GM-001')).toBeVisible(reply);
        for (const observer of observers.filter((o) => o.page !== target)) {
          await expect
            .poll(
              () => observer.frames.some((raw) => seatView(raw)?.hostSeatView === 'WAITING'),
              reply,
            )
            .toBe(true);
          await verifyNeutralSurface(observer.page, observer.frames, markers);
        }
      } catch (error) {
        const after = host.inspectHostSwitch(firstSeat.campaignId);
        await test.info().attach('host-seat-switch', {
          contentType: 'application/json',
          body: JSON.stringify(
            {
              targetSeatId: entry?.localControllerSeatId,
              before,
              after,
              newBegin: before && after.lastBegin?.revision !== before.lastBegin?.revision,
              wire,
            },
            null,
            2,
          ),
        });
        throw error;
      } finally {
        for (const peer of peers) peer.traceSwitch();
      }
    }

    await switchFrom(master, firstSeat);
    await switchFrom(x, secondSeat);
    const secondGrant = await verifyPlayer(secondSeat);
    const durableEvents = host.inspectOrdinarySeats().events;
    const admission = host.inspectAdmissionHistory();
    for (const observer of observers) observer.reset();
    await host.restart();
    // Reload all four documents. Only the last acknowledged owner can restore the active PC.
    for (const observer of observers) await observer.page.reload({ waitUntil: 'commit' });
    expect(await verifyPlayer(secondSeat)).toBe(secondGrant);
    for (const observer of observers.filter((o) => o.page !== x)) {
      await expect
        .poll(() => observer.frames.some((raw) => seatView(raw)?.hostSeatView === 'WAITING'), reply)
        .toBe(true);
      await verifyNeutralSurface(observer.page, observer.frames, secrets(roster));
    }
    expect(host.inspectOrdinarySeats().events).toEqual(durableEvents);
    expect(
      isDeepStrictEqual(host.inspectAdmissionHistory(), admission),
      'admission history after restart',
    ).toBe(true);
    await switchFrom(x, thirdSeat);
    const afterY = host.inspectAdmissionHistory();
    const { journals: beforeJournals, ...beforeImmutable } = admission;
    const { journals: afterJournals, ...afterImmutable } = afterY;
    expect(afterImmutable).toEqual(beforeImmutable);
    expect(beforeJournals.map((journal) => journal.requestId).sort()).toEqual(
      [xRequest, yRequest].sort(),
    );
    expect(afterJournals.map((journal) => journal.requestId)).toEqual(
      beforeJournals.map((journal) => journal.requestId),
    );
    const xBefore = beforeJournals.find((journal) => journal.requestId === xRequest)!;
    const yBefore = beforeJournals.find((journal) => journal.requestId === yRequest)!;
    const yAfter = afterJournals.find((journal) => journal.requestId === yRequest)!;
    expect(
      isDeepStrictEqual(
        afterJournals.find((journal) => journal.requestId === xRequest),
        xBefore,
      ),
      'unchanged first owner',
    ).toBe(true);
    expect(yAfter.receipt).toEqual(yBefore.receipt);
    expect(yAfter.receipt).toMatchObject({
      requestId: yRequest,
      campaignId: campaign,
      receiptId: thirdSeat.admissionReceiptId,
      decision: 'ACCEPT',
    });
    expect(yAfter.events.slice(0, -1)).toEqual(yBefore.events);
    const appended = yAfter.lastEvent;
    expect(appended).toMatchObject({
      eventId: yAfter.events.at(-1)!.eventId,
      eventIndex: yBefore.events.length + 1,
      previousSha256: yBefore.events.at(-1)!.sha256,
      payload: { kind: 'LOBBY_OBSERVATION' },
    });
    const previousSeat = yBefore.observations.find(
      (v) => v.selectedCopy.controller.localControllerSeatId === thirdSeat.localControllerSeatId,
    );
    const started = xBefore.observations.find(
      (v) => v.selectedCopy.controller.localControllerSeatId === secondSeat.localControllerSeatId,
    );
    const peace = observers
      .find((o) => o.page === y)!
      .frames.map(peacePayload)
      .findLast((v) => v !== null);
    if (!previousSeat || !started || !peace || appended?.payload.kind !== 'LOBBY_OBSERVATION')
      throw Error('Missing addressed lobby or PEACE observation');
    expect(previousSeat).toMatchObject({ campaignStarted: false, peaceOrNull: null });
    expect(started.campaignStarted).toBe(true);
    expect(peace).toMatchObject({
      requestIdOrNull: yRequest,
      admissionBatchId: yAfter.receipt.admissionBatchId,
      networkScopeId: thirdSeat.networkScopeId,
      controllerSeat: thirdSeat.localControllerSeatId,
      campaignCharacterId: thirdSeat.campaignCharacterId,
    });
    // Both owners see the same post-Start device state. Y's first PEACE read selects its own admitted copy.
    expect(appended.payload.observation).toEqual({
      ...started,
      selectedCopy: previousSeat.selectedCopy,
      groupNameOrNull: previousSeat.groupNameOrNull,
      peaceOrNull: {
        sceneId: peace.sceneId,
        campaignTimestamp: peace.campaignTimestamp,
        clockMode: peace.clockMode,
        dayPhase: peace.dayPhase,
      },
    });
    await switchFrom(y);
    expect(
      isDeepStrictEqual(host.inspectAdmissionHistory(), afterY),
      'admission history after GM return',
    ).toBe(true);
    expect(host.inspectHostLocalRoster(campaign)).toEqual(roster);
    expect(host.inspectOrdinarySeats().controllers).toEqual(controllers);
    expect(host.inspectOwnerBinding()).toEqual(binding);
    expect(host.inspect().copies).toEqual(copies);
  } catch (error) {
    failure = error;
  } finally {
    await close(failure);
  }
});
