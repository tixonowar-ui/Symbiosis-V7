import { expect, test, type Page } from '@playwright/test';
import {
  campaignLifecycleGmAnchorValue,
  campaignLifecycleGmProjectionValue,
} from '../../src/shared/campaign-lifecycle.js';
import { campaignCheckpointHistoryValue } from '../../src/shared/campaign-checkpoint-history.js';
import { campaignLobbyPlayerProjectionValue } from '../../src/shared/campaign-lobby-presentation.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import {
  admitAndStart,
  connectOrdinaryPlayer,
  seatSurfaces,
} from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  createNetworkCampaign,
  networkForm,
  watchAdmissionWire,
} from '../fixtures/network-admission-browser.js';
import {
  createNetworkBrowserProcess,
  createNetworkBrowserScenario,
} from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });

type Version = ReturnType<
  Awaited<ReturnType<typeof createNetworkBrowserProcess>>['inspectCheckpointHistory']
>['versions'][number];

function watch(page: Page) {
  const sent: string[] = [];
  const received: string[] = [];
  const snapshots: ProjectionSnapshotV2Message[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => sent.push(String(payload)));
    socket.on('framereceived', ({ payload }) => {
      const text = String(payload);
      received.push(text);
      if (text.includes('"messageType":"projection.snapshot"'))
        snapshots.push(JSON.parse(text) as ProjectionSnapshotV2Message);
    });
  });
  return {
    sent,
    received,
    snapshots,
    latest: (id: string) => snapshots.findLast((s) => s.presentation.base.formId === id),
  };
}

function gmPayload(frame: ProjectionSnapshotV2Message) {
  const { currentCampaignLifecycle, ...payload } = frame.presentation.base.roleFilteredPayload;
  const anchor = campaignLifecycleGmAnchorValue(currentCampaignLifecycle);
  expect(frame.projectionRole).toBe('gm');
  expect(anchor).toMatchObject({ ...frame.revisions });
  expect(payload).toMatchObject({
    campaignId: anchor.campaignId,
    contextId: anchor.contextId,
    ...frame.revisions,
  });
  return payload;
}

const history = (page: Page) =>
  page.getByRole('region', { name: 'Снимки и синхронизация кампании' });
const picker = (page: Page) =>
  history(page).getByRole('combobox', { name: 'Версия для просмотра' });
const press = (page: Page, action: string) => atlasControl(page, action).press('Enter');

async function checkVersion(page: Page, expected: Version, current: boolean) {
  const panel = history(page);
  await expect(
    panel.getByRole('heading', {
      name: `${current ? 'Текущая' : 'Историческая'} версия ${expected.versionIndex}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(panel).toContainText(expected.campaignId);
  await expect(panel.locator('code')).toHaveText([
    expected.versionHash,
    expected.checkpointHash,
    expected.acceptedReceiptFrontierHash,
  ]);
  await expect(panel).toContainText('Подтверждённых реплик нет.');
  await expect(panel).toContainText('Только чтение.');
  await expect(picker(page)).toHaveValue(String(expected.versionIndex));
  await expect(networkForm(page, 'CMP-010').getByRole('button')).toHaveText([
    'Вернуться к «Настройки кампании»',
    'Выбрать версию снимка',
  ]);
}

async function selectEarlier(page: Page, version: Version) {
  await picker(page).selectOption(String(version.versionIndex));
  await press(page, 'CMP-010::CTA::005');
  await checkVersion(page, version, false);
}

function checkPrivateSurfaces(surfaces: Record<string, string>, versions: readonly Version[]) {
  const markers = [
    'CMP-010',
    'CMP-008::CTA::002',
    'Снимки и синхронизация кампании',
    'Выбрать версию снимка',
    'checkpointInspection',
    'checkpointViewContext',
    'acceptedReceiptFrontierHash',
    ...versions.flatMap((v) => [v.versionHash, v.checkpointHash, v.acceptedReceiptFrontierHash]),
  ];
  for (const [name, data] of Object.entries(surfaces))
    expect(
      markers.some((marker) => data.includes(marker)),
      `Private checkpoint in ${name}`,
    ).toBe(false);
}

test('GM inspects current and historical checkpoints read-only across restart', async ({
  browser,
}) => {
  // Two real installations, admission through Start, live pause and physical host restart.
  test.setTimeout(360_000);
  const scenario = await createNetworkBrowserScenario(browser, 1);
  const { gm, player, masterPage: page, playerPage } = scenario;
  const master = watch(page);
  const owner = watch(playerPage);
  const review = watchAdmissionWire(page);
  const playerWire = watchAdmissionWire(playerPage);
  let failure: unknown;
  try {
    await createNetworkCampaign(page, gm.baseURL);
    await connectOrdinaryPlayer(scenario);
    await admitAndStart(scenario, ['Лагерь'], review, playerWire, () => {
      const lobby = owner.latest('NET-006');
      return lobby
        ? campaignLobbyPlayerProjectionValue(lobby.presentation.base.roleFilteredPayload)
        : null;
    });
    await atlasControl(page, 'GM-001::CTA::013').click();
    await atlasControl(page, 'CMP-007::CTA::003').click();
    const title = page.getByLabel('Название кампании', { exact: true });
    const draft = 'Черновик только в настройках';
    await title.fill(draft);
    const before = gm.inspectCheckpointHistory();
    const first = before.versions[0]!;
    const started = before.versions.at(-1)!;
    const sentAt = master.sent.length;
    await press(page, 'CMP-008::CTA::002');
    await checkVersion(page, started, true);
    await expect(history(page)).toContainText(
      'Мирная сцена. День 2, 21:07 — ночь. Часы остановлены.',
    );
    await expect(picker(page).getByRole('option')).toHaveCount(before.versions.length);
    const frame = master.latest('CMP-010')!;
    const p = campaignCheckpointHistoryValue(gmPayload(frame));
    expect(p.replicas).toEqual([]);
    expect(p.checkpointViewContext).toBe('GM_AUTHORIZED');
    expect(p.readOnly).toBe(true);
    expect(
      p.versions.map((v) => ({
        campaignId: p.campaignId,
        versionIndex: v.versionIndex,
        versionHash: v.versionHash,
        checkpointHash: v.checkpointHash,
        acceptedReceiptFrontierHash: v.acceptedReceiptFrontierHash,
      })),
    ).toEqual(before.versions);
    for (const forbidden of ['snapshotJson', 'record_json', 'signature', 'acceptedReceiptFrontier'])
      expect(
        Object.hasOwn(p, forbidden) || p.versions.some((v) => Object.hasOwn(v, forbidden)),
      ).toBe(false);
    const initial = p.versions.filter((v) => v.timeState === 'INITIAL_TIME');
    expect(initial.length).toBeGreaterThanOrEqual(2);
    const time = initial[0]!;
    const ready = initial.at(-1)!;
    expect(time.checkpointHash).toBe(ready.checkpointHash);
    expect(time.stateRevision).toBe(ready.stateRevision);
    expect(time.acceptedReceiptFrontierHash).not.toBe(ready.acceptedReceiptFrontierHash);
    expect(time.versionHash).not.toBe(ready.versionHash);
    await selectEarlier(page, before.versions[time.versionIndex - 1]!);
    await expect(history(page)).toContainText('Начальное время. День 2, 21:07 — ночь.');
    await expect(history(page)).not.toContainText('Часы остановлены');
    await selectEarlier(page, before.versions[ready.versionIndex - 1]!);
    await selectEarlier(page, first);
    await expect(history(page)).toContainText('Начальное время не задано.');
    await expect(history(page)).not.toContainText('21:07');
    await expect(title).toHaveCount(0);
    await expect(networkForm(playerPage, 'PLY-001')).toBeVisible();
    checkPrivateSurfaces(
      await seatSurfaces(playerPage, [...owner.received, ...owner.sent]),
      before.versions,
    );
    await press(page, 'CMP-010::CTA::001');
    await expect(title).toHaveValue(draft);
    await expect(history(page)).toHaveCount(0);
    expect(master.sent.slice(sentAt).some((raw) => raw.includes(draft))).toBe(false);
    expect(gm.inspectCheckpointHistory()).toEqual(before);
    await atlasControl(page, 'CMP-008::CTA::004').click();
    await page.getByLabel('Причина паузы', { exact: true }).fill('Перерыв за столом');
    await atlasControl(page, 'CMP-016::CTA::002').click();
    await expect(playerPage.getByText('Кампания на паузе.', { exact: true })).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    await atlasControl(page, 'CMP-007::CTA::003').click();
    await expect(title).toHaveValue('Два независимых устройства');
    const saved = gm.inspectCheckpointHistory();
    expect(saved.versions.slice(0, before.versions.length)).toEqual(before.versions);
    await press(page, 'CMP-008::CTA::002');
    await checkVersion(page, saved.versions.at(-1)!, true);
    await expect(history(page)).toContainText('На паузе');
    await expect(history(page)).toContainText(
      'Мирная сцена. День 2, 21:07 — ночь. Часы остановлены.',
    );
    await selectEarlier(page, started);
    await expect(history(page)).toContainText('Игра идёт');
    expect(gm.inspectCheckpointHistory()).toEqual(saved);
    const pid = gm.pid;
    const reconnectFrom = master.sent.length;
    await gm.restart(async () => {
      await expect(history(page)).toHaveCount(0);
      checkPrivateSurfaces(await seatSurfaces(page, []), saved.versions);
    });
    expect(gm.pid).not.toBe(pid);
    // The device connection belongs to the signed CMP-008 parent. Prove the
    // new connection at both ends before opening a fresh read-only visit.
    await player.restart();
    await playerPage.reload();
    await expect(playerPage.locator('[data-campaign-peer-state="CONNECTED"]')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    await expect(networkForm(playerPage, 'PLY-001')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    const restoredFrom = master.snapshots.length;
    await page.reload();
    await expect(title).toBeVisible({ timeout: gm.operationTimeoutMs });
    await expect
      .poll(
        () => {
          const recent = master.snapshots
            .slice(restoredFrom)
            .findLast((m) => m.presentation.base.formId === 'CMP-008');
          if (!recent) return false;
          const settings = campaignLifecycleGmProjectionValue(gmPayload(recent));
          return (
            settings.safeBoundary &&
            !!settings.checkpointInspection &&
            settings.devices.some(
              (d) =>
                d.deviceId === player.deviceId && d.connected && d.pendingOwnedCommandCount === 0,
            )
          );
        },
        { timeout: gm.operationTimeoutMs },
      )
      .toBe(true);
    await expect(history(page)).toHaveCount(0);
    checkPrivateSurfaces(
      { reconnect: master.sent.slice(reconnectFrom).join('\n') },
      saved.versions,
    );
    expect(gm.inspectCheckpointHistory().history).toEqual(saved.history);
    const reopened = gm.inspectCheckpointHistory();
    await press(page, 'CMP-008::CTA::002');
    await checkVersion(page, saved.versions.at(-1)!, true);
    await selectEarlier(page, started);
    await press(page, 'CMP-010::CTA::001');
    await expect(title).toBeVisible();
    checkPrivateSurfaces(
      await seatSurfaces(playerPage, [...owner.received, ...owner.sent]),
      saved.versions,
    );
    expect(gm.inspectCheckpointHistory()).toEqual(reopened);
    expect(gm.errors).toEqual([]);
    expect(player.errors).toEqual([]);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await scenario.close(failure);
  }
});

test('Checkpoint history refuses a damaged historical record without exposing hashes', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const gm = await createNetworkBrowserProcess(0);
  const wire = watch(page);
  try {
    await createNetworkCampaign(page, gm.baseURL);
    await atlasControl(page, 'CMP-006::CTA::001').click();
    await atlasControl(page, 'CMP-007::CTA::003').click();
    await press(page, 'CMP-008::CTA::002');
    const initial = gm.inspectCheckpointHistory();
    const first = initial.versions[0]!;
    await checkVersion(page, first, true);
    await expect(history(page)).toContainText('Начальное время не задано.');
    await press(page, 'CMP-010::CTA::001');
    await page.getByLabel('Название кампании', { exact: true }).fill('Изменение названия');
    await atlasControl(page, 'CMP-008::CTA::008').click();
    await expect
      .poll(() => gm.inspectCheckpointHistory().versions.length)
      .toBeGreaterThan(initial.versions.length);
    await expect(atlasControl(page, 'CMP-008::CTA::002')).toBeVisible();
    const valid = gm.inspectCheckpointHistory();
    gm.damageHistoricalCheckpoint(first.campaignId, first.versionIndex);
    const damaged = gm.inspectCheckpointHistory();
    expect(damaged.versions).toEqual(valid.versions);
    expect(damaged.history.versions).not.toBe(valid.history.versions);
    expect(damaged.history.root).toBe(valid.history.root);
    const from = wire.received.length;
    await press(page, 'CMP-008::CTA::002');
    await expect(page.getByRole('alert')).toContainText('Просмотр снимков недоступен', {
      timeout: gm.operationTimeoutMs,
    });
    const denied = wire.received.slice(from);
    expect(
      denied.some((raw) => raw.includes('"messageType":"navigation.form-action.refusal"')),
    ).toBe(true);
    await expect(history(page)).toHaveCount(0);
    await expect(picker(page)).toHaveCount(0);
    checkPrivateSurfaces(await seatSurfaces(page, denied), valid.versions);
    expect(gm.inspectCheckpointHistory()).toEqual(damaged);
  } finally {
    await gm.close();
  }
});
