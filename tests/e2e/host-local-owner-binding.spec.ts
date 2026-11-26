import { expect, test, type Page } from '@playwright/test';
import { hostSeatViewValue } from '../../src/shared/host-seat.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import { verifyNeutralSurface } from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  createNetworkCampaign,
  networkForm,
} from '../fixtures/network-admission-browser.js';
import { createHostLocalBrowserScenario } from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });

type Scenario = Awaited<ReturnType<typeof createHostLocalBrowserScenario>>;
type Host = Scenario['host'];
const click = (page: Page, key: string) => atlasControl(page, key).click();
const campaignName = 'Два независимых устройства';
const profileLabel = 'Игрок у окна';

function watch(page: Page) {
  const frames: string[] = [];
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname === '/state')
      socket.on('framereceived', (event) => frames.push(String(event.payload)));
  });
  return frames;
}

function projection(raw: string) {
  const frame = JSON.parse(raw) as ProjectionSnapshotV2Message;
  if (frame.messageType !== 'projection.snapshot' || frame.protocolVersion !== 2) return;
  const owner = [...frame.presentation.layers, frame.presentation.base].find((part) =>
    Object.hasOwn(part.roleFilteredPayload, 'hostSeatView'),
  );
  return owner && hostSeatViewValue(owner.roleFilteredPayload);
}

function fromCurtain(
  frames: readonly string[],
  after: number,
  phase: 'SELECTOR' | 'TARGET' | 'GM_RETURN',
) {
  const i = frames.findIndex((raw, index) => {
    if (index < after) return false;
    const view = projection(raw);
    return view?.hostSeatView === 'CURTAIN' && view.bindingPhase === phase;
  });
  expect(i, 'the expected privacy curtain was delivered over the WebSocket').toBeGreaterThanOrEqual(
    after,
  );
  return frames.slice(i);
}

async function manage(master: Page, host: Host) {
  await createNetworkCampaign(master, host.baseURL);
  for (const key of ['CMP-006::CTA::001', 'CMP-007::CTA::003', 'CMP-008::CTA::001'])
    await click(master, key);
  await expect(atlasControl(master, 'CMP-009::CTA::005')).toBeVisible();
}

async function createProfile(master: Page, host: Host) {
  await click(master, 'CMP-009::CTA::005');
  await master.getByLabel('Метка нового профиля').fill(profileLabel);
  const previous = host.inspectOwnerBinding().profiles;
  await click(master, 'APP-003::CTA::011');
  const selected = master.getByText('Выбран профиль:', { exact: false });
  await expect(selected).toContainText(profileLabel);
  const added = host
    .inspectOwnerBinding()
    .profiles.filter(
      (p) => !previous.some((old) => old.targetLocalOwnerId === p.targetLocalOwnerId),
    );
  expect(added).toHaveLength(1);
  const profile = added[0]!;
  expect(profile.targetProfileLabel).toBe(profileLabel);
  await expect(selected).toContainText(profile.targetLocalOwnerId);
  return profile;
}

async function selectOriginals(selector: Page, sourceIds: readonly string[]) {
  for (const sourceUuid of sourceIds)
    await selector.getByRole('checkbox', { name: new RegExp(sourceUuid, 'u') }).check();
  await click(selector, 'APP-004::CTA::009');
  const confirmation = selector.getByRole('list', { name: 'Выбранные оригиналы' });
  await expect(confirmation.getByRole('listitem')).toHaveCount(sourceIds.length);
  for (const id of sourceIds) await expect(confirmation).toContainText(id);
  await expect(selector.getByText(/исчезнут из общей библиотеки/u)).toContainText(
    'отдельная заявка',
  );
}

async function deferAndReturn(master: Page, target: Page) {
  await click(target, 'PLY-030::CTA::005');
  await click(master, 'PLY-030::CTA::006');
  await expect(networkForm(master, 'CMP-009')).toBeVisible();
}

function expectNoAdmission(host: Host) {
  const { copies, requests, sessions, tabs } = host.inspect();
  expect([copies.length, requests.length, sessions.length, tabs.length]).toEqual([0, 0, 0, 0]);
  expect(host.inspectOrdinarySeats().controllers).toEqual([]);
}

test('a device-library selector binds two originals and resumes the same owner handoff after restart', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const {
    host,
    master,
    participant: target,
    openPage,
    close,
  } = await createHostLocalBrowserScenario(browser, 3);
  let failure: unknown;
  try {
    const selector = await openPage();
    const selectorFrames = watch(selector),
      targetFrames = watch(target),
      masterFrames = watch(master);
    const [first, second, untouched] = host.sourceIds as [string, string, string];
    const all = [first, second, untouched];
    const originals = host.inspectOwnerBinding();
    expect(originals.memberships.map((m) => m.ownerId)).toEqual([null, null, null]);
    await manage(master, host);
    const profile = await createProfile(master, host);
    const beforeSelector = masterFrames.length;
    await click(master, 'APP-003::CTA::007');
    await expect(atlasControl(master, 'PLY-030::CTA::003')).toBeVisible();
    await verifyNeutralSurface(master, fromCurtain(masterFrames, beforeSelector, 'SELECTOR'), [
      ...all,
      campaignName,
    ]);
    await selector.goto(host.baseURL);
    await target.goto(host.baseURL);
    await expect(atlasControl(target, 'PLY-030::CTA::003')).toBeVisible();
    await verifyNeutralSurface(target, targetFrames, [...all, campaignName]);
    await click(selector, 'PLY-030::CTA::003');
    await expect(networkForm(selector, 'APP-004')).toBeVisible();
    await expect(selector.getByRole('checkbox')).toHaveCount(3);
    const offered = selectorFrames
      .map(projection)
      .findLast((v) => v?.hostSeatView === 'BIND_SELECTOR');
    if (offered?.hostSeatView !== 'BIND_SELECTOR')
      throw Error('Missing selection-only WebSocket projection');
    expect(offered.rows.map((r) => r.sourceUuid).sort()).toEqual([...all].sort());
    const selected = [first, second].map((id) =>
      offered.rows.find((row) => row.sourceUuid === id)!,
    );
    const names = offered.rows.map((row) => row.name);
    await selectOriginals(selector, [first, second]);
    await expect(selector.getByText(/Получатель оригиналов/u)).toContainText(
      profile.targetLocalOwnerId,
    );
    expect(host.inspectOwnerBinding().bindings).toEqual([]);
    await verifyNeutralSurface(target, targetFrames, [...all, ...names, campaignName]);
    const beforeBind = selectorFrames.length;
    await click(selector, 'APP-003::CTA::008');
    await expect(atlasControl(selector, 'PLY-030::CTA::004')).toBeVisible();
    await verifyNeutralSurface(selector, fromCurtain(selectorFrames, beforeBind, 'TARGET'), [
      ...all,
      ...names,
      campaignName,
    ]);
    await expect(atlasControl(target, 'PLY-030::CTA::005')).toBeVisible();
    await verifyNeutralSurface(target, targetFrames, [...all, ...names, campaignName]);
    const bound = host.inspectOwnerBinding();
    expect(bound.originalsSha256).toBe(originals.originalsSha256);
    expect(bound.memberships.map((m) => m.ownerId)).toEqual([
      profile.targetLocalOwnerId,
      profile.targetLocalOwnerId,
      null,
    ]);
    expect(bound.bindings).toHaveLength(1);
    const receipt = bound.bindings[0]!;
    expect(receipt.selectedFinals).toEqual(
      selected.map(
        ({ sourceUuid, finalSnapshotVersion, metadataRevision, candidateSnapshotChecksum }) => ({
          sourceUuid,
          finalSnapshotVersion,
          metadataRevision,
          candidateSnapshotChecksum,
        }),
      ),
    );
    const continuation = { ...profile, pendingContinuationId: receipt.pendingContinuationId };
    expect(bound.continuations).toEqual([continuation]);
    expectNoAdmission(host);
    await deferAndReturn(master, target);
    const resume = master.getByLabel('Отложенная передача');
    await resume.selectOption(continuation.pendingContinuationId);
    await expect(atlasControl(master, 'CMP-009::CTA::006')).toHaveAccessibleName(
      'Продолжить передачу: ' +
        profile.targetProfileLabel +
        ' (' +
        profile.targetLocalOwnerId +
        ')',
    );
    expect(host.inspectOwnerBinding()).toEqual(bound);
    await master.close();
    const oldEvents = host.inspectOrdinarySeats().events.map((event) => event.record_sha256);
    await host.restart();
    await target.reload();
    await expect(target.getByLabel('Отложенная передача')).toBeVisible();
    await target.getByLabel('Отложенная передача').selectOption(continuation.pendingContinuationId);
    await expect(atlasControl(target, 'PLY-030::CTA::007')).toHaveAccessibleName(
      'Продолжить передачу: ' +
        profile.targetProfileLabel +
        ' (' +
        profile.targetLocalOwnerId +
        ')',
    );
    await verifyNeutralSurface(target, targetFrames, [...all, ...names, campaignName]);
    expect(host.inspectOwnerBinding()).toEqual(bound);
    expect(host.inspectOrdinarySeats().events.map((event) => event.record_sha256)).toEqual(
      oldEvents,
    );
    await click(target, 'PLY-030::CTA::007');
    await expect(atlasControl(target, 'PLY-030::CTA::004')).toBeVisible();
    await verifyNeutralSurface(target, targetFrames, [...all, ...names, campaignName]);
    await click(target, 'PLY-030::CTA::004');
    await expect(networkForm(target, 'APP-004')).toBeVisible();
    await expect(target.getByRole('checkbox')).toHaveCount(2);
    for (const row of selected)
      await expect(target.getByRole('checkbox', { name: row.name, exact: true })).toBeVisible();
    await verifyNeutralSurface(target, targetFrames, [
      untouched,
      offered.rows.find((r) => r.sourceUuid === untouched)!.name,
      campaignName,
    ]);
    expect(host.inspectOwnerBinding()).toEqual({ ...bound, continuations: [] });
    expectNoAdmission(host);
  } catch (error) {
    failure = error;
  } finally {
    await close(failure);
  }
});

test('cancelling a selector leaves originals unassigned and same-label profiles see only their own grants', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const {
    host,
    master,
    participant: ownerA,
    openPage,
    close,
  } = await createHostLocalBrowserScenario(browser, 3);
  let failure: unknown;
  try {
    const selectorA = await openPage(),
      selectorB = await openPage(),
      ownerB = await openPage();
    const selectorFrames = watch(selectorA),
      otherSelectorFrames = watch(selectorB);
    const ownerAFrames = watch(ownerA),
      ownerBFrames = watch(ownerB);
    const [first, second, unassigned] = host.sourceIds as [string, string, string];
    const initial = host.inspectOwnerBinding();
    await manage(master, host);
    const a = await createProfile(master, host);
    await click(master, 'APP-003::CTA::007');
    await selectorA.goto(host.baseURL);
    await click(selectorA, 'PLY-030::CTA::003');
    await selectOriginals(selectorA, [first]);
    const originalView = selectorFrames
      .map(projection)
      .findLast((v) => v?.hostSeatView === 'BIND_SELECTOR');
    if (originalView?.hostSeatView !== 'BIND_SELECTOR') throw Error('Missing selector rows');
    const rowA = originalView.rows.find((row) => row.sourceUuid === first)!;
    const rowB = originalView.rows.find((row) => row.sourceUuid === second)!;
    const spare = originalView.rows.find((row) => row.sourceUuid === unassigned)!;
    const allPrivate = [...host.sourceIds, ...originalView.rows.map((r) => r.name), campaignName];
    const beforeCancel = selectorFrames.length;
    await click(selectorA, 'APP-003::CTA::010');
    await expect(atlasControl(selectorA, 'PLY-030::CTA::006')).toBeVisible();
    await verifyNeutralSurface(
      selectorA,
      fromCurtain(selectorFrames, beforeCancel, 'GM_RETURN'),
      allPrivate,
    );
    await click(master, 'PLY-030::CTA::006');
    await expect(networkForm(master, 'CMP-009')).toBeVisible();
    expect(host.inspectOwnerBinding()).toEqual({ ...initial, profiles: [a] });
    const b = await createProfile(master, host);
    expect(b.targetLocalOwnerId).not.toBe(a.targetLocalOwnerId);
    const choose = master.getByLabel('Существующий профиль');
    for (const p of [a, b])
      await expect(choose.locator('option', { hasText: p.targetLocalOwnerId })).toHaveText(
        profileLabel + ' (' + p.targetLocalOwnerId + ')',
      );
    await choose.selectOption(a.targetLocalOwnerId);
    await click(master, 'APP-003::CTA::012');
    await expect(master.getByText(/Выбран профиль/u)).toContainText(a.targetLocalOwnerId);
    await click(master, 'APP-003::CTA::007');
    await click(selectorA, 'PLY-030::CTA::003');
    await selectOriginals(selectorA, [first]);
    await click(selectorA, 'APP-003::CTA::008');
    await deferAndReturn(master, selectorA);
    const assignedA = host.inspectOwnerBinding();
    expect(assignedA.bindings).toHaveLength(1);
    expect(assignedA.memberships.map((m) => m.ownerId)).toEqual([a.targetLocalOwnerId, null, null]);
    await click(master, 'CMP-009::CTA::005');
    await choose.selectOption(b.targetLocalOwnerId);
    await click(master, 'APP-003::CTA::012');
    await expect(master.getByText(/Выбран профиль/u)).toContainText(b.targetLocalOwnerId);
    await click(master, 'APP-003::CTA::007');
    await selectorB.goto(host.baseURL);
    await ownerB.goto(host.baseURL);
    await click(selectorB, 'PLY-030::CTA::003');
    await expect(selectorB.getByRole('checkbox')).toHaveCount(2);
    await verifyNeutralSurface(selectorB, otherSelectorFrames, [first, rowA.name, campaignName]);
    await selectOriginals(selectorB, [second]);
    await click(selectorB, 'APP-003::CTA::008');
    await expect(atlasControl(ownerB, 'PLY-030::CTA::004')).toBeVisible();
    await verifyNeutralSurface(ownerB, ownerBFrames, allPrivate);
    await click(ownerB, 'PLY-030::CTA::004');
    await expect(networkForm(ownerB, 'APP-004')).toBeVisible();
    await expect(ownerB.getByRole('checkbox')).toHaveCount(1);
    await expect(ownerB.getByRole('checkbox', { name: rowB.name, exact: true })).toBeVisible();
    await verifyNeutralSurface(ownerB, ownerBFrames, [
      first,
      rowA.name,
      unassigned,
      spare.name,
      campaignName,
    ]);
    const two = host.inspectOwnerBinding();
    expect(two.originalsSha256).toBe(initial.originalsSha256);
    expect(two.bindings).toHaveLength(2);
    expect(two.bindings[0]).toEqual(assignedA.bindings[0]);
    expect(two.memberships.map((m) => m.ownerId)).toEqual([
      a.targetLocalOwnerId,
      b.targetLocalOwnerId,
      null,
    ]);
    expect(two.continuations).toEqual(assignedA.continuations);
    expectNoAdmission(host);
    await ownerB.getByRole('checkbox', { name: rowB.name, exact: true }).check();
    await click(ownerB, 'APP-004::CTA::002');
    await expect(atlasControl(ownerB, 'APP-003::CTA::014')).toHaveCount(0);
    await click(ownerB, 'APP-003::CTA::009');
    await click(ownerB, 'NET-003::CTA::001');
    await click(ownerB, 'NET-004::CTA::002');
    await click(master, 'PLY-030::CTA::001');
    await expect(networkForm(master, 'NET-017')).toBeVisible();
    await click(master, 'NET-017::CTA::006');
    await master
      .getByLabel('Отложенная передача')
      .selectOption(two.continuations[0]!.pendingContinuationId);
    await click(master, 'CMP-009::CTA::006');
    await ownerA.goto(host.baseURL);
    await expect(atlasControl(ownerA, 'PLY-030::CTA::004')).toBeVisible();
    await verifyNeutralSurface(ownerA, ownerAFrames, allPrivate);
    await click(ownerA, 'PLY-030::CTA::004');
    await expect(networkForm(ownerA, 'APP-004')).toBeVisible();
    await expect(ownerA.getByRole('checkbox')).toHaveCount(1);
    await expect(ownerA.getByRole('checkbox', { name: rowA.name, exact: true })).toBeVisible();
    await verifyNeutralSurface(ownerA, ownerAFrames, [
      second,
      rowB.name,
      unassigned,
      spare.name,
      campaignName,
    ]);
    expect(host.inspectOwnerBinding()).toEqual({ ...two, continuations: [] });
    const afterSubmission = host.inspect();
    expect(afterSubmission.requests).toHaveLength(1);
    expect(afterSubmission.sessions).toHaveLength(1);
    expect(afterSubmission.copies).toHaveLength(0);
    expect(host.inspectOrdinarySeats().controllers).toHaveLength(0);
  } catch (error) {
    failure = error;
  } finally {
    await close(failure);
  }
});
