import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test';
import { GM_IMPORT_CHECK_KEYS, gmImportReportValue } from '../../src/shared/gm-import-report.js';
import type { JsonObject } from '../../src/shared/wire-protocol.js';
import { connectOrdinaryPlayer } from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  createNetworkCampaign,
  networkForm,
} from '../fixtures/network-admission-browser.js';
import {
  createNetworkBrowserProcess,
  createNetworkBrowserScenario,
  disposeNetworkResources,
} from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });
const name = 'Лист из отдельной установки';

/** Download before opening the destination installations. Their GM and observing PLAYER have never owned this sheet. */
async function downloadExternalFinal(browser: Browser) {
  const source = await createNetworkBrowserProcess(1);
  const cleanup = [() => source.close()];
  let failure: unknown;
  try {
    const context = await browser.newContext();
    cleanup.unshift(() => context.close());
    const page = await context.newPage();
    await page.goto(source.baseURL);
    await expect(networkForm(page, 'CHR-040')).toBeVisible();
    await page.getByLabel('Локальное имя', { exact: true }).fill(name);
    await page
      .getByRole('button', { name: 'Сохранить локальные имя, описание или арт', exact: true })
      .click();
    await expect(
      page.getByText('Локальные имя, описание и арт сохранены.', { exact: true }),
    ).toBeVisible();
    await atlasControl(page, 'CHR-040::CTA::001').click();
    await expect(networkForm(page, 'APP-010')).toBeVisible();
    const download = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Экспортировать версионированный файл', exact: true })
      .click();
    const path = await (await download).path();
    if (!path) throw new Error('The FINAL export did not create its download');
    const bytes = await readFile(path);
    const file = JSON.parse(bytes.toString('utf8')) as JsonObject;
    expect(file).toMatchObject({
      format: 'SYMBIOSIS_CHARACTER_EXPORT',
      schemaVersion: 1,
      sourceKind: 'LOCAL_FINAL',
      ownerContext: 'PLAYER_LOCAL',
      sourceUuid: source.sourceIds[0],
      metadata: { name },
    });
    return { file, bytes, sourceDeviceId: source.deviceId };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await disposeNetworkResources(cleanup, failure);
  }
}

async function upload(page: Page, filename: string, buffer: Buffer) {
  const selecting = page.waitForEvent('filechooser');
  await page.getByLabel('Файл персонажа', { exact: true }).click();
  await (await selecting).setFiles({ name: filename, mimeType: 'application/json', buffer });
  await atlasControl(page, 'CHR-043::CTA::001').click();
  await expect(networkForm(page, 'CHR-044')).toBeVisible();
}

async function importWire(page: Page) {
  let serverSocket: WebSocketRoute | undefined, original: string | undefined;
  let withheld: JsonObject | undefined,
    heldCommit: string | undefined,
    holdNext = false;
  let replay: JsonObject | undefined,
    replayCorrelation: string | undefined,
    replayDestination: JsonObject | undefined;
  const snapshots = new Map<string, JsonObject>();
  const refused: string[] = [];
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    serverSocket = server;
    let cut = false;
    route.onMessage((message) => {
      const request = JSON.parse(String(message)) as JsonObject;
      if (request['workflowCommandId'] === 'UI-CMD-CHAR-IMPORT-COMMIT' && holdNext) {
        holdNext = false;
        heldCommit = String(message);
        return;
      }
      if (request['workflowCommandId'] === 'UI-CMD-CHAR-IMPORT-COMMIT' && !original)
        original = String(message);
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as JsonObject;
      const receipt = frame['receipt'] as JsonObject | undefined;
      if (
        !withheld &&
        frame['messageType'] === 'command.result' &&
        receipt &&
        (receipt['result'] as JsonObject)['status'] === 'PENDING_OWNER_LINK'
      ) {
        withheld = receipt;
        // The real server already committed. Hold all subsequent publications on this socket
        // until the physical restart, so the browser cannot accidentally learn the outcome.
        cut = true;
      }
      if (cut) return;
      if (
        replayCorrelation &&
        frame['messageType'] === 'command.replay' &&
        receipt?.['commandId'] === withheld?.['commandId']
      ) {
        replay = receipt;
        return;
      }
      if (frame['messageType'] === 'projection.snapshot') {
        const presentation = frame['presentation'] as JsonObject;
        const assignment = presentation['assignment'] as JsonObject;
        if (
          replayCorrelation &&
          assignment['reason'] === 'COMMAND_DESTINATION' &&
          assignment['correlationId'] === replayCorrelation
        ) {
          replayDestination = (presentation['base'] as JsonObject)[
            'roleFilteredPayload'
          ] as JsonObject;
          return;
        }
        const base = presentation['base'] as JsonObject;
        if (typeof base['formId'] === 'string')
          snapshots.set(base['formId'], base['roleFilteredPayload'] as JsonObject);
      }
      if (
        frame['messageType'] === 'command.refusal' ||
        frame['messageType'] === 'network.gm-import.refusal'
      )
        refused.push(String(frame['messageType']));
      route.send(message);
    });
  });
  return {
    snapshot: (id: string) => snapshots.get(id),
    withheld: () => withheld,
    refusals: refused,
    holdNextCommit() {
      holdNext = true;
    },
    heldCommit: () => heldCommit,
    deliverHeldCommit() {
      if (!heldCommit || !serverSocket) throw new Error('Missing delayed GM command');
      serverSocket.send(heldCommit);
    },
    async replayAfterRestore(alias?: string) {
      if (!serverSocket || !original || !withheld)
        throw new Error('Missing original import delivery');
      const request = JSON.parse(original) as JsonObject;
      const commandId = request['commandId'];
      if (typeof commandId !== 'string') throw new Error('Missing original import command ID');
      replayCorrelation = alias ?? commandId;
      replay = undefined;
      replayDestination = undefined;
      serverSocket.send(alias ? JSON.stringify({ ...request, commandId: alias }) : original);
      await expect.poll(() => replay).toEqual(withheld);
      await expect
        .poll(() => replayDestination?.['committedReceiptOrNull'])
        .toEqual(withheld['result']);
      replayCorrelation = undefined;
    },
  };
}

async function expectImportRefresh(
  wire: Awaited<ReturnType<typeof importWire>>,
  form: 'CHR-044' | 'CHR-045',
  before: JsonObject,
  timeout: number,
) {
  await expect
    .poll(() => wire.snapshot(form)?.['stateRevision'], { timeout })
    .toBeGreaterThan(Number(before['stateRevision']));
  const updated = wire.snapshot(form)!;
  expect(updated['projectionRevision']).toBeGreaterThan(Number(before['projectionRevision']));
  for (const key of [
    'contextId',
    'campaignId',
    'masterAuthorityRevision',
    'importId',
    'selectedFileOrNull',
    'reportOrNull',
    'committedReceiptOrNull',
  ])
    expect(updated[key]).toEqual(before[key]);
}

async function assertPlayerPrivacy(
  page: Page,
  frames: readonly string[],
  forbidden: readonly string[],
) {
  const cachesOnPage = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  const shortcuts = await page.locator('[accesskey], [aria-keyshortcuts]').evaluateAll((nodes) => {
    const elements = nodes as unknown as readonly {
      getAttribute(name: string): string | null;
      readonly outerHTML: string;
    }[];
    return elements
      .map((node) => [
        node.getAttribute('accesskey'),
        node.getAttribute('aria-keyshortcuts'),
        node.outerHTML,
      ])
      .join('\n');
  });
  const surfaces = [
    frames.join('\n'),
    await page.content(),
    await page.locator('body').ariaSnapshot(),
    cachesOnPage,
    shortcuts,
  ];
  for (const [index, surface] of surfaces.entries()) {
    expect(
      forbidden.some((value) => surface.includes(value)),
      `private GM data on player surface ${index}`,
    ).toBe(false);
  }
  await expect(
    page.locator(
      '[data-atlas-form-id="GM-002"], [data-atlas-form-id^="CHR-04"] input[type=file], [data-atlas-action-key^="CHR-045::"]',
    ),
  ).toHaveCount(0);
}

test('GM imports a real external FINAL with zero PCs, preserves privacy and replays one pending candidate after lost delivery and host restart', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const { bytes, file, sourceDeviceId } = await downloadExternalFinal(browser);
  const scenario = await createNetworkBrowserScenario(browser, 1);
  const { gm, player, masterPage, playerPage } = scenario;
  let failure: unknown;
  const playerFrames: string[] = [],
    errors: string[] = [];
  try {
    expect(new Set([gm.deviceId, player.deviceId, sourceDeviceId]).size).toBe(3);
    const wire = await importWire(masterPage);
    playerPage.on('websocket', (socket) =>
      socket.on('framereceived', ({ payload }) => playerFrames.push(String(payload))),
    );
    for (const page of [masterPage, playerPage])
      page.on('pageerror', (e) => errors.push(e.message));
    await createNetworkCampaign(masterPage, gm.baseURL);
    await connectOrdinaryPlayer(scenario);
    await playerPage.getByRole('checkbox').check();
    await atlasControl(playerPage, 'NET-003::CTA::001').click();
    await atlasControl(playerPage, 'NET-004::CTA::002').click();
    await expect(networkForm(playerPage, 'NET-005')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    expect(gm.inspect().requests).toHaveLength(1);
    expect(gm.inspect().copies).toEqual([]);
    const playerSources = player.inspect().sources;
    await atlasControl(masterPage, 'CMP-006::CTA::001').click();
    await atlasControl(masterPage, 'CMP-007::CTA::004').click();
    await expect(networkForm(masterPage, 'GM-001')).toBeVisible();
    await atlasControl(masterPage, 'GM-001::CTA::001').click();
    await expect(networkForm(masterPage, 'GM-002')).toBeVisible();
    const initial = gm.inspectGmImport();
    expect(initial.candidates).toEqual([]);
    expect(initial.commits).toEqual([]);
    const panel = wire.snapshot('GM-002');
    expect(panel).toMatchObject({
      characterPanelVariant: 'EMPTY_NO_CHARACTER',
      selectedCampaignCharacterIdOrNull: null,
      selectedCharacterOrNull: null,
      pendingCandidates: [],
    });
    for (const field of [
      'currentHP',
      'maxHP',
      'currentOE',
      'maxOE',
      'groupId',
      'markerRevision',
      'sceneId',
      'controllerSeat',
      'connectionState',
    ])
      expect(panel).not.toHaveProperty(field);
    await atlasControl(masterPage, 'GM-002::CTA::006').click();
    await expect(networkForm(masterPage, 'CHR-043')).toBeVisible();
    const corrupt = {
      ...file,
      checksum: file['checksum'] === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64),
    };
    await upload(masterPage, 'broken.json', Buffer.from(JSON.stringify(corrupt)));
    const invalid = gmImportReportValue(wire.snapshot('CHR-044')?.['reportOrNull']);
    expect(invalid).toMatchObject({
      validationStatus: 'INCOMPATIBLE',
      checks: { checksum: { status: 'FAIL' } },
    });
    await expect(
      networkForm(masterPage, 'CHR-044').getByText(invalid.checks.checksum.reason),
    ).toBeVisible();
    await expect(atlasControl(masterPage, 'CHR-044::CTA::001')).toHaveCount(0);
    await atlasControl(masterPage, 'CHR-044::CTA::002').click();
    await atlasControl(masterPage, 'CHR-043::CTA::004').click();
    await expect(networkForm(masterPage, 'GM-002')).toBeVisible();
    expect(gm.inspectGmImport()).toEqual(initial);
    await atlasControl(masterPage, 'GM-002::CTA::006').click();
    await upload(masterPage, 'external-final.json', bytes);
    const beforeCancel = wire.snapshot('CHR-044')!;
    const passed = gmImportReportValue(beforeCancel['reportOrNull']);
    expect(passed.validationStatus).toBe('COMPATIBLE');
    for (const key of GM_IMPORT_CHECK_KEYS)
      await expect(
        networkForm(masterPage, 'CHR-044').getByText(passed.checks[key].reason),
      ).toBeVisible();
    await playerPage.getByLabel('Причина отмены', { exact: true }).fill('Повторю выбор состава');
    await atlasControl(playerPage, 'NET-005::CTA::001').click();
    await expect(networkForm(playerPage, 'NET-003')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    expect(gm.inspect().requests[0]?.['closed']).toBe(1);
    await expectImportRefresh(wire, 'CHR-044', beforeCancel, gm.operationTimeoutMs);
    await expect(networkForm(masterPage, 'CHR-044')).toBeVisible();
    await atlasControl(masterPage, 'CHR-044::CTA::001').click();
    await expect(networkForm(masterPage, 'CHR-045')).toBeVisible();
    // Hold the real command across a second remote queue mutation. Its revision was valid at click time.
    const beforeSubmit = wire.snapshot('CHR-045')!;
    wire.holdNextCommit();
    await atlasControl(masterPage, 'CHR-045::CTA::004').click();
    await expect.poll(wire.heldCommit).toBeDefined();
    await atlasControl(playerPage, 'NET-003::CTA::002').click();
    await atlasControl(playerPage, 'CHR-027::CTA::002').click();
    await expect(networkForm(playerPage, 'CHR-040')).toBeVisible();
    await connectOrdinaryPlayer(scenario);
    await playerPage.getByRole('checkbox').check();
    await atlasControl(playerPage, 'NET-003::CTA::001').click();
    await atlasControl(playerPage, 'NET-004::CTA::002').click();
    await expect(networkForm(playerPage, 'NET-005')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    expect(gm.inspect().requests).toHaveLength(2);
    await expectImportRefresh(wire, 'CHR-045', beforeSubmit, gm.operationTimeoutMs);
    wire.deliverHeldCommit();
    await expect(networkForm(masterPage, 'CHR-043')).toBeVisible({
      timeout: gm.operationTimeoutMs,
    });
    expect(wire.snapshot('CHR-043')).toMatchObject({
      importId: beforeSubmit['importId'],
      contextId: beforeSubmit['contextId'],
      masterAuthorityRevision: beforeSubmit['masterAuthorityRevision'],
      reportOrNull: null,
      selectedFileOrNull: null,
    });
    expect(wire.refusals).toEqual(['command.refusal']);
    const beforeCommit = gm.inspectGmImport();
    expect(beforeCommit.authoritySha256).toBe(initial.authoritySha256);
    expect(beforeCommit.candidates).toEqual([]);
    expect(beforeCommit.commits).toEqual([]);
    await upload(masterPage, 'external-final.json', bytes);
    expect(wire.snapshot('CHR-044')?.['reportOrNull']).toEqual(passed);
    await atlasControl(masterPage, 'CHR-044::CTA::001').click();
    await atlasControl(masterPage, 'CHR-045::CTA::004').click();
    await expect.poll(wire.withheld).toBeDefined();
    const receipt = wire.withheld()!;
    const outcome = receipt['result'] as JsonObject;
    expect(outcome).toMatchObject({
      status: 'PENDING_OWNER_LINK',
      sourceUuid: file['sourceUuid'],
      documentChecksum: file['checksum'],
    });
    const committed = gm.inspectGmImport();
    expect(committed.authoritySha256).toBe(beforeCommit.authoritySha256);
    expect(committed.candidates).toEqual([
      {
        candidateId: outcome['candidateId'],
        importId: outcome['importId'],
        sourceUuid: file['sourceUuid'],
        receiptId: receipt['receiptId'],
        commandId: receipt['commandId'],
        fileSha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ]);
    expect(committed.commits).toEqual([
      { commandId: receipt['commandId'], recordSha256: expect.any(String) },
    ]);
    const forbidden = [
      name,
      file['sourceUuid'],
      file['checksum'],
      file['sourceSnapshotId'],
      outcome['candidateId'],
      outcome['importId'],
      'PENDING_OWNER_LINK',
      'GM_IMPORT_CANDIDATE',
      'pendingCandidates',
      'committedReceiptOrNull',
      'external-final.json',
    ].map(String);
    expect(playerFrames.length).toBeGreaterThan(0);
    await assertPlayerPrivacy(playerPage, playerFrames, forbidden);
    const pid = gm.pid;
    await gm.restart();
    expect(gm.pid).not.toBe(pid);
    await masterPage.reload();
    await expect(networkForm(masterPage, 'CHR-045')).toBeVisible({
      timeout: gm.operationTimeoutMs,
    });
    await expect.poll(() => wire.snapshot('CHR-045')?.['committedReceiptOrNull']).toEqual(outcome);
    await wire.replayAfterRestore();
    expect(gm.inspectGmImport()).toEqual(committed);
    const freshCommandId = randomUUID();
    expect(freshCommandId).not.toBe(receipt['commandId']);
    await wire.replayAfterRestore(freshCommandId);
    expect(gm.inspectGmImport()).toEqual(committed);
    await atlasControl(masterPage, 'CHR-045::CTA::003').click();
    await expect(networkForm(masterPage, 'GM-002')).toBeVisible();
    expect(wire.snapshot('GM-002')).toMatchObject({
      characterPanelVariant: 'EMPTY_NO_CHARACTER',
      pendingCandidates: [{ ...outcome, name }],
    });
    await expect(networkForm(masterPage, 'GM-002').getByText(name)).toBeVisible();
    expect(gm.inspectGmImport()).toEqual(committed);
    const frameCount = playerFrames.length;
    await playerPage.reload();
    await expect(networkForm(playerPage, 'NET-005')).toBeVisible({
      timeout: player.operationTimeoutMs,
    });
    await expect.poll(() => playerFrames.length).toBeGreaterThan(frameCount);
    await assertPlayerPrivacy(playerPage, playerFrames, forbidden);
    expect(player.inspect().sources).toEqual(playerSources);
    expect(wire.refusals).toEqual(['command.refusal']);
    expect(errors).toEqual([]);
  } catch (error) {
    failure = error;
    await testInfo.attach('gm-import-diagnostics', {
      contentType: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          durable: gm.inspectGmImport(),
          playerFrameCount: playerFrames.length,
          errors,
        }),
      ),
    });
  } finally {
    await scenario.close(failure);
  }
});
