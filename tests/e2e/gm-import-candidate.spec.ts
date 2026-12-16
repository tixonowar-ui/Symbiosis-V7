import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test';
import { GM_IMPORT_CHECK_KEYS, gmImportReportValue } from '../../src/shared/gm-import-report.js';
import { wireCodecPrimitives } from '../../src/shared/wire-codec.js';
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

type ImportDelivery = 'lose-original' | 'live-alias' | 'lose-alias' | 'idle';

function wireText(frame: JsonObject, key: string): string {
  return wireCodecPrimitives.string(frame[key], `$.${key}`);
}

async function importWire(page: Page, delivery: ImportDelivery = 'lose-original') {
  let holdNext = false;
  let held: { id: string; text: string; server: WebSocketRoute } | undefined;
  let withheld: JsonObject | undefined;
  let onOriginalCommit: (() => void) | undefined;
  const snapshots = new Map<string, JsonObject>();
  const destinations = new Map<string, JsonObject>();
  const commands: string[] = [];
  let committedRefresh:
    { correlationId: string; role: string; revisions: unknown; payload: JsonObject } | undefined;
  const resumes: { id: string; commands: readonly string[] }[] = [];
  const reconnects = new Map<string, JsonObject>();
  const replays: JsonObject[] = [],
    refused: string[] = [],
    refusedIds: string[] = [];
  const events: { type: string; id: string }[] = [],
    transportErrors: string[] = [];
  let closedAfterLostReplay: Promise<void> | undefined;
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    let cut = false;
    route.onMessage((message) => {
      const request = JSON.parse(String(message)) as JsonObject;
      if (request['messageType'] === 'command.request')
        commands.push(wireText(request, 'commandId'));
      if (request['messageType'] === 'protocol.refusal') {
        const reason = request['refusal'] as JsonObject;
        events.push({ type: 'browser-refusal', id: wireText(reason, 'path') });
      }
      if (request['messageType'] === 'campaign.local-context.resume') {
        resumes.push({
          id: wireText(request, 'reconnectRequestId'),
          commands: request['unacknowledgedCommandIds'] as readonly string[],
        });
      }
      if (request['workflowCommandId'] === 'UI-CMD-CHAR-IMPORT-COMMIT' && holdNext) {
        holdNext = false;
        const id = wireText(request, 'commandId');
        held = { id, text: String(message), server };
        events.push({ type: 'held-browser-command', id });
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (cut) return;
      const frame = JSON.parse(String(message)) as JsonObject;
      const receipt = frame['receipt'] as JsonObject | undefined;
      const type = frame['messageType'];
      if (
        !withheld &&
        receipt &&
        (receipt['result'] as JsonObject)['status'] === 'PENDING_OWNER_LINK' &&
        ((delivery === 'lose-original' && type === 'command.result') ||
          (delivery === 'lose-alias' && type === 'command.replay'))
      ) {
        withheld = receipt;
        cut = true;
        events.push({ type: 'lost-' + type, id: wireText(receipt, 'commandId') });
        if (delivery === 'lose-alias') {
          closedAfterLostReplay = Promise.all([
            route.close({ code: 1012, reason: 'Import reply transport interrupted' }),
            server.close(),
          ])
            .then(() => undefined)
            .catch((error: unknown) => {
              transportErrors.push(String(error));
            });
        } else onOriginalCommit?.();
        return;
      }
      // The live recipient receives every server frame, including the immutable receipt and its addressed destination.
      route.send(message);
      if (type === 'command.replay' && receipt) {
        replays.push(receipt);
        events.push({ type: 'delivered-replay', id: wireText(receipt, 'commandId') });
      }
      if (type === 'projection.snapshot' && frame['protocolVersion'] === 2) {
        const { assignment, base } = frame['presentation'] as {
          assignment: JsonObject;
          base: JsonObject;
        };
        const payload = base['roleFilteredPayload'] as JsonObject;
        snapshots.set(wireText(base, 'formId'), payload);
        const reason = wireText(assignment, 'reason');
        const journal = payload['importJournalRevision'];
        if (reason === 'HOST_SYSTEM_EVENT' && typeof journal === 'number')
          events.push({ type: 'journal-' + wireText(base, 'formId'), id: String(journal) });
        if (base['formId'] === 'GM-002' && reason === 'HOST_SYSTEM_EVENT')
          events.push({ type: 'panel-system-event', id: wireText(assignment, 'correlationId') });
        const committed = payload['committedReceiptOrNull'] as JsonObject | null | undefined;
        if (base['formId'] === 'CHR-045' && committed && reason === 'HOST_SYSTEM_EVENT') {
          const correlationId = wireText(assignment, 'correlationId');
          committedRefresh = {
            correlationId,
            role: wireText(frame, 'projectionRole'),
            revisions: frame['revisions'],
            payload,
          };
          events.push({ type: 'committed-system-event', id: correlationId });
        }
        if (committed)
          events.push({
            type: 'delivered-' + reason,
            id:
              reason === 'HOST_SYSTEM_EVENT'
                ? wireText(committed, 'commandId')
                : wireText(assignment, 'correlationId'),
          });
        if (reason === 'COMMAND_DESTINATION')
          destinations.set(wireText(assignment, 'correlationId'), payload);
        if (reason === 'RECONNECT') reconnects.set(wireText(assignment, 'correlationId'), payload);
      }
      if (type === 'command.refusal' || type === 'network.gm-import.refusal') {
        refused.push(type);
        if (type === 'command.refusal') refusedIds.push(wireText(frame, 'commandId'));
      }
    });
  });
  return {
    snapshot: (id: string) => snapshots.get(id),
    withheld: () => withheld,
    refusals: refused,
    refusedIds,
    committedRefresh: () => committedRefresh,
    diagnostics: { events, transportErrors, resumes, refusedIds, commands },
    async finishInterruption() {
      if (!closedAfterLostReplay) throw new Error('No lost replay interrupted this socket');
      await closedAfterLostReplay;
      expect(transportErrors).toEqual([]);
    },
    destinations,
    reconnects,
    resumes,
    replays,
    holdNextCommit() {
      held = undefined;
      holdNext = true;
    },
    heldCommit: () => held?.text,
    deliverHeldCommit() {
      if (!held) throw new Error('Missing delayed GM command');
      const current = held;
      held = undefined;
      events.push({ type: 'sent-browser-command', id: current.id });
      current.server.send(current.text);
    },
    onOriginalCommit(callback: () => void) {
      onOriginalCommit = callback;
    },
  };
}

async function preparePreviewPage(
  master: Page,
  baseURL: string,
  delivery: Exclude<ImportDelivery, 'lose-original'>,
  bytes: Buffer,
  current: JsonObject,
  timeout: number,
) {
  const opening = master.waitForEvent('popup', { timeout });
  // Chrome copies the opener's own session ticket into its new tab. Bootstrap and file validation run independently.
  await master.evaluate("void window.open('about:blank', '_blank')");
  const page = await opening;
  const wire = await importWire(page, delivery);
  await page.goto(baseURL);
  await expect(networkForm(page, 'CHR-043')).toBeVisible({ timeout });
  expect(wire.snapshot('CHR-043')).toMatchObject({
    contextId: current['contextId'],
    campaignId: current['campaignId'],
    masterAuthorityRevision: current['masterAuthorityRevision'],
    importId: current['importId'],
    selectedFileOrNull: null,
    reportOrNull: null,
  });
  await upload(page, 'external-final.json', bytes);
  await atlasControl(page, 'CHR-044::CTA::001').click();
  await expect(networkForm(page, 'CHR-045')).toBeVisible({ timeout });
  expect(wire.snapshot('CHR-045')).toEqual(current);
  return { page, wire };
}

async function prepareAliasPage(
  master: Page,
  baseURL: string,
  delivery: 'live-alias' | 'lose-alias',
  bytes: Buffer,
  current: JsonObject,
  timeout: number,
) {
  const { page, wire } = await preparePreviewPage(
    master,
    baseURL,
    delivery,
    bytes,
    current,
    timeout,
  );
  wire.holdNextCommit();
  await atlasControl(page, 'CHR-045::CTA::004').click();
  await expect.poll(wire.heldCommit, { timeout }).toBeDefined();
  const request = JSON.parse(wire.heldCommit()!) as JsonObject;
  return { page, wire, request };
}

async function expectCommittedPage(page: Page, receipt: JsonObject, timeout: number) {
  const result = receipt['result'] as JsonObject;
  const form = networkForm(page, 'CHR-045');
  await expect(form.getByText(wireText(receipt, 'receiptId'), { exact: true })).toBeVisible({
    timeout,
  });
  await expect(form.getByText(wireText(result, 'candidateId'), { exact: true })).toBeVisible();
  await expect(atlasControl(page, 'CHR-045::CTA::003')).toBeEnabled();
  await expect(atlasControl(page, 'CHR-045::CTA::004')).toHaveCount(0);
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
  const observations: Record<string, Awaited<ReturnType<typeof importWire>>['diagnostics']> = {};
  const playerFrames: string[] = [],
    errors: string[] = [];
  try {
    expect(new Set([gm.deviceId, player.deviceId, sourceDeviceId]).size).toBe(3);
    const wire = await importWire(masterPage);
    observations['original'] = wire.diagnostics;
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
    await expect(networkForm(masterPage, 'CHR-045')).toBeVisible({
      timeout: gm.operationTimeoutMs,
    });
    await expect(atlasControl(masterPage, 'CHR-045::CTA::004')).toBeEnabled();
    const preview = wire.snapshot('CHR-045')!;
    const signedScope = {
      contextId: preview['contextId'],
      campaignId: preview['campaignId'],
      masterAuthorityRevision: preview['masterAuthorityRevision'],
    };
    const live = await prepareAliasPage(
      masterPage,
      gm.baseURL,
      'live-alias',
      bytes,
      preview,
      gm.operationTimeoutMs,
    );
    const lost = await prepareAliasPage(
      masterPage,
      gm.baseURL,
      'lose-alias',
      bytes,
      preview,
      gm.operationTimeoutMs,
    );
    observations['live'] = live.wire.diagnostics;
    observations['lost'] = lost.wire.diagnostics;
    for (const page of [live.page, lost.page])
      page.on('pageerror', (error) => errors.push(error.message));
    // This tab has validated the same document, but never submits a command.
    const beforeIdle = gm.inspectGmImport(true);
    const idle = await preparePreviewPage(
      masterPage,
      gm.baseURL,
      'idle',
      bytes,
      preview,
      gm.operationTimeoutMs,
    );
    observations['idle'] = idle.wire.diagnostics;
    idle.page.on('pageerror', (error) => errors.push(error.message));
    await expect(atlasControl(idle.page, 'CHR-045::CTA::004')).toBeEnabled();
    await expect(networkForm(idle.page, 'CHR-045').getByText('external-final.json')).toBeVisible();
    expect(idle.wire.committedRefresh()).toBeUndefined();
    const idleResumeCount = idle.wire.resumes.length;
    expect(gm.inspectGmImport(true)).toEqual(beforeIdle);
    const liveId = wireText(live.request, 'commandId'),
      lostId = wireText(lost.request, 'commandId');
    wire.holdNextCommit();
    await atlasControl(masterPage, 'CHR-045::CTA::004').click();
    await expect.poll(wire.heldCommit, { timeout: gm.operationTimeoutMs }).toBeDefined();
    const request = JSON.parse(wire.heldCommit()!) as JsonObject;
    const originalId = wireText(request, 'commandId');
    expect(new Set([originalId, liveId, lostId]).size).toBe(3);
    expect(live.request).toEqual({ ...request, commandId: liveId });
    expect(lost.request).toEqual({ ...request, commandId: lostId });
    let beforeAliases: ReturnType<typeof gm.inspectGmImport> | undefined;
    wire.onOriginalCommit(() => {
      beforeAliases = gm.inspectGmImport(true);
      live.wire.deliverHeldCommit();
      lost.wire.deliverHeldCommit();
    });
    wire.deliverHeldCommit();
    await expect.poll(wire.withheld, { timeout: gm.operationTimeoutMs }).toBeDefined();
    const receipt = wire.withheld()!;
    const outcome = receipt['result'] as JsonObject;
    expect(receipt['commandId']).toBe(originalId);
    expect(outcome['commandId']).toBe(originalId);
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
    expect(beforeAliases?.journalSha256).toMatch(/^[a-f0-9]{64}$/u);
    await expect
      .poll(idle.wire.committedRefresh, { timeout: gm.operationTimeoutMs })
      .toMatchObject({
        role: 'gm',
        correlationId: expect.stringMatching(/^network-gm-view:[0-9a-f]{64}$/u),
        revisions: receipt['revisions'],
        payload: {
          ...signedScope,
          formId: 'CHR-045',
          importId: outcome['importId'],
          reportOrNull: passed,
          selectedFileOrNull: null,
          committedReceiptOrNull: outcome,
        },
      });
    await expectCommittedPage(idle.page, receipt, gm.operationTimeoutMs);
    await expect(networkForm(idle.page, 'CHR-045').getByText('external-final.json')).toHaveCount(0);
    expect(idle.wire.diagnostics.commands).toEqual([]);
    expect(idle.wire.diagnostics.events).not.toContainEqual(
      expect.objectContaining({ type: 'browser-refusal' }),
    );
    expect(idle.wire.resumes).toHaveLength(idleResumeCount);
    expect(idle.wire.destinations.size).toBe(0);
    expect(idle.wire.replays).toEqual([]);
    expect(idle.wire.refusals).toEqual([]);
    await idle.page.close();
    expect(gm.inspectGmImport(true)).toEqual(beforeAliases);
    await expect
      .poll(() => live.wire.replays, { timeout: gm.operationTimeoutMs })
      .toEqual([receipt]);
    await expect
      .poll(() => live.wire.destinations.get(liveId)?.['committedReceiptOrNull'], {
        timeout: gm.operationTimeoutMs,
      })
      .toEqual(outcome);
    await expectCommittedPage(live.page, receipt, gm.operationTimeoutMs);
    expect(live.wire.refusals).toEqual([]);
    expect(gm.inspectGmImport(true)).toEqual(beforeAliases);
    await expect.poll(lost.wire.withheld, { timeout: gm.operationTimeoutMs }).toEqual(receipt);
    await lost.wire.finishInterruption();
    expect(lost.wire.replays).toEqual([]);
    expect(lost.wire.destinations.has(lostId)).toBe(false);
    expect(gm.inspectGmImport(true)).toEqual(beforeAliases);
    const forbidden = [
      name,
      wireText(file, 'sourceUuid'),
      wireText(file, 'checksum'),
      wireText(file, 'sourceSnapshotId'),
      wireText(outcome, 'candidateId'),
      wireText(outcome, 'importId'),
      wireText(outcome, 'receiptId'),
      originalId,
      liveId,
      lostId,
      'pickerProjectionRevision',
      'PENDING_OWNER_LINK',
      'GM_IMPORT_CANDIDATE',
      'pendingCandidates',
      'committedReceiptOrNull',
      'external-final.json',
    ];
    expect(playerFrames.length).toBeGreaterThan(0);
    await assertPlayerPrivacy(playerPage, playerFrames, forbidden);
    const pid = gm.pid;
    const liveResumeCount = live.wire.resumes.length;
    await gm.restart();
    expect(gm.pid).not.toBe(pid);
    await masterPage
      .getByRole('button', { name: 'Переподключиться', exact: true })
      .click({ timeout: gm.operationTimeoutMs });
    await expectCommittedPage(masterPage, receipt, gm.operationTimeoutMs);
    expect(wire.resumes.some((r) => r.commands.length === 1 && r.commands[0] === originalId)).toBe(
      true,
    );
    expect(wire.replays).toEqual([receipt]);
    expect(gm.inspectGmImport(true)).toEqual(beforeAliases);
    await masterPage.reload();
    await expectCommittedPage(masterPage, receipt, gm.operationTimeoutMs);
    await expect.poll(() => wire.snapshot('CHR-045')?.['committedReceiptOrNull']).toEqual(outcome);
    expect(gm.inspectGmImport(true)).toEqual(beforeAliases);
    await live.page
      .getByRole('button', { name: 'Переподключиться', exact: true })
      .click({ timeout: gm.operationTimeoutMs });
    await expectCommittedPage(live.page, receipt, gm.operationTimeoutMs);
    const liveRecovery = live.wire.resumes.slice(liveResumeCount);
    expect(liveRecovery.map((r) => r.commands)).toEqual([[]]);
    expect(live.wire.reconnects.get(liveRecovery[0]!.id)).toMatchObject({
      ...signedScope,
      formId: 'CHR-045',
      importId: outcome['importId'],
      committedReceiptOrNull: outcome,
    });
    const panelEventCount = () =>
      live.wire.diagnostics.events.filter((event) => event.type === 'panel-system-event').length;
    const beforeReturn = panelEventCount();
    await atlasControl(masterPage, 'CHR-045::CTA::003').click();
    await expect(networkForm(masterPage, 'GM-002')).toBeVisible();
    const afterReturn = gm.inspectGmImport(true);
    expect(afterReturn.journalSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(afterReturn.journalSha256).not.toBe(beforeAliases?.journalSha256);
    const returnedPanel = {
      ...signedScope,
      formId: 'GM-002',
      characterPanelVariant: 'EMPTY_NO_CHARACTER',
      pendingCandidates: [{ ...outcome, name }],
    };
    expect(wire.snapshot('GM-002')).toMatchObject(returnedPanel);
    await expect(networkForm(masterPage, 'GM-002').getByText(name)).toBeVisible();
    expect(gm.inspectGmImport()).toEqual(committed);
    await expect
      .poll(panelEventCount, { timeout: gm.operationTimeoutMs })
      .toBeGreaterThan(beforeReturn);
    await expect(networkForm(live.page, 'GM-002').getByText(name)).toBeVisible({
      timeout: gm.operationTimeoutMs,
    });
    await expect(atlasControl(live.page, 'GM-002::CTA::006')).toBeEnabled();
    await expect(networkForm(live.page, 'CHR-045')).toHaveCount(0);
    expect(live.wire.snapshot('GM-002')).toMatchObject(returnedPanel);
    expect(live.wire.refusals).toEqual([]);
    await lost.page
      .getByRole('button', { name: 'Переподключиться', exact: true })
      .click({ timeout: gm.operationTimeoutMs });
    await expect(networkForm(lost.page, 'GM-002').getByText(name)).toBeVisible({
      timeout: gm.operationTimeoutMs,
    });
    await expect(atlasControl(lost.page, 'GM-002::CTA::006')).toBeEnabled();
    await expect(networkForm(lost.page, 'CHR-045')).toHaveCount(0);
    const recovery = lost.wire.resumes.filter((r) => r.commands.length > 0);
    expect(recovery.map((r) => r.commands)).toEqual([[lostId], [originalId]]);
    expect(lost.wire.refusedIds).toEqual([lostId]);
    expect(lost.wire.replays).toEqual([receipt]);
    expect(lost.wire.diagnostics.commands).toEqual([lostId]);
    expect(live.wire.diagnostics.commands).toEqual([liveId]);
    for (const { id } of recovery)
      expect(lost.wire.reconnects.get(id)).toMatchObject(returnedPanel);
    expect(gm.inspectGmImport(true)).toEqual(afterReturn);
    await live.page.close();
    await lost.page.close();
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
    await testInfo.attach('gm-import-deliveries', {
      contentType: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          originalId,
          liveId,
          lostId,
          receiptId: receipt['receiptId'],
          candidateId: outcome['candidateId'],
          journalSha256: beforeAliases?.journalSha256,
          returnedJournalSha256: afterReturn.journalSha256,
          observations,
        }),
      ),
    });
  } catch (error) {
    failure = error;
    await testInfo.attach('gm-import-diagnostics', {
      contentType: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          durable: gm.inspectGmImport(),
          playerFrameCount: playerFrames.length,
          observations,
          errors,
        }),
      ),
    });
  } finally {
    await scenario.close(failure);
  }
});

test('GM tabs follow a shared panel, cancellation and commit without sharing local preview reads', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const { bytes, file, sourceDeviceId } = await downloadExternalFinal(browser);
  const scenario = await createNetworkBrowserScenario(browser, 0);
  const { gm, masterPage } = scenario;
  const timeout = gm.operationTimeoutMs;
  const traces: Record<string, Awaited<ReturnType<typeof importWire>>['diagnostics']> = {};
  const errors: string[] = [];
  let phase = 'empty campaign';
  let failure: unknown;
  try {
    expect(gm.deviceId).not.toBe(sourceDeviceId);
    masterPage.on('pageerror', (error) => errors.push('master/' + error.name));
    const master = await importWire(masterPage, 'idle');
    traces['master'] = master.diagnostics;
    await createNetworkCampaign(masterPage, gm.baseURL);
    await atlasControl(masterPage, 'CMP-006::CTA::001').click();
    await atlasControl(masterPage, 'CMP-007::CTA::004').click();
    await expect(networkForm(masterPage, 'GM-001')).toBeVisible({ timeout });
    expect(gm.inspect().requests).toEqual([]);
    expect(gm.inspect().copies).toEqual([]);

    phase = 'second GM-001';
    const opening = masterPage.waitForEvent('popup', { timeout });
    await masterPage.evaluate("void window.open('about:blank', '_blank')");
    const peerPage = await opening;
    peerPage.on('pageerror', (error) => errors.push('peer/' + error.name));
    const peer = await importWire(peerPage, 'idle');
    traces['peer'] = peer.diagnostics;
    const both = async (form: string, action: string) => {
      for (const page of [masterPage, peerPage]) {
        await expect(networkForm(page, form)).toBeVisible({ timeout });
        await expect(atlasControl(page, action)).toBeEnabled({ timeout });
      }
    };
    await peerPage.goto(gm.baseURL);
    await both('GM-001', 'GM-001::CTA::001');
    const parent = master.snapshot('GM-001')!;
    const scope = {
      contextId: wireText(parent, 'contextId'),
      campaignId: wireText(parent, 'campaignId'),
    };
    expect(peer.snapshot('GM-001')).toMatchObject({ ...scope, gmImportAvailable: true });
    const resumeCount = master.resumes.length;
    const setupCommands = master.diagnostics.commands.length;
    expect(peer.resumes.map((resume) => resume.commands)).toEqual([[]]);
    const initial = gm.inspectGmImport();
    expect(initial.candidates).toEqual([]);
    expect(initial.commits).toEqual([]);

    const checkPanel = (pendingCandidates: readonly JsonObject[]) => {
      const current = master.snapshot('GM-002')!;
      expect(current).toMatchObject({
        ...scope,
        characterPanelVariant: 'EMPTY_NO_CHARACTER',
        selectedCampaignCharacterIdOrNull: null,
        selectedCharacterOrNull: null,
        characters: [],
        pendingCandidates,
      });
      expect(peer.snapshot('GM-002')).toEqual(current);
    };
    const panel = async (pendingCandidates: readonly JsonObject[]) => {
      await both('GM-002', 'GM-002::CTA::006');
      checkPanel(pendingCandidates);
    };
    const begin = async () => {
      await atlasControl(masterPage, 'GM-002::CTA::006').click();
      await expect(networkForm(masterPage, 'CHR-043')).toBeVisible({ timeout });
      const picker = master.snapshot('CHR-043')!;
      await expect.poll(() => peer.snapshot('CHR-043'), { timeout }).toEqual(picker);
      await both('CHR-043', 'CHR-043::CTA::004');
      checkPanel([]);
      expect(picker).toMatchObject({
        ...scope,
        ownerContext: 'GM_IMPORT_CANDIDATE',
        originFormId: 'GM-002',
        returnFormId: 'GM-002',
        selectedFileOrNull: null,
        reportOrNull: null,
        committedReceiptOrNull: null,
      });
      expect(peer.snapshot('CHR-043')).toEqual(picker);
      return wireText(picker, 'importId');
    };
    phase = 'open empty panel';
    await atlasControl(masterPage, 'GM-001::CTA::001').click();
    // Click through before waiting for a peer. A periodic poll can miss the whole panel.
    phase = 'first picker';
    const cancelled = await begin();
    phase = 'cancel without a file';
    await atlasControl(masterPage, 'CHR-043::CTA::004').click();
    phase = 'new picker';
    const importId = await begin();
    expect(importId).not.toBe(cancelled);
    expect(gm.inspectGmImport()).toEqual(initial);
    expect(peer.diagnostics.events.filter((entry) => entry.type.startsWith('journal-'))).toEqual([
      { type: 'journal-GM-002', id: '1' },
      { type: 'journal-CHR-043', id: '2' },
      { type: 'journal-GM-002', id: '3' },
      { type: 'journal-CHR-043', id: '4' },
    ]);
    const before = gm.inspectGmImport(true);
    const localOnly = async () => {
      await expect(networkForm(peerPage, 'CHR-043')).toBeVisible();
      await expect(peerPage.getByLabel('Файл персонажа', { exact: true })).toHaveValue('');
      expect(peer.snapshot('CHR-043')).toMatchObject({
        importId,
        selectedFileOrNull: null,
        reportOrNull: null,
      });
      expect(peer.snapshot('CHR-044')).toBeUndefined();
      expect(peer.snapshot('CHR-045')).toBeUndefined();
      const html = await peerPage.content();
      const markers = ['private-preview.json', wireText(file, 'checksum')];
      expect(markers.some((value) => html.includes(value))).toBe(false);
      expect(gm.inspectGmImport(true)).toEqual(before);
    };
    phase = 'local report';
    await upload(masterPage, 'private-preview.json', bytes);
    const report = gmImportReportValue(master.snapshot('CHR-044')?.['reportOrNull']);
    expect(report.validationStatus).toBe('COMPATIBLE');
    await localOnly();
    phase = 'local confirmation';
    await atlasControl(masterPage, 'CHR-044::CTA::001').click();
    await expect(atlasControl(masterPage, 'CHR-045::CTA::004')).toBeEnabled();
    await localOnly();

    phase = 'commit while peer has no file';
    await atlasControl(masterPage, 'CHR-045::CTA::004').click();
    await both('CHR-045', 'CHR-045::CTA::003');
    const committed = master.snapshot('CHR-045')!;
    const receipt = committed['committedReceiptOrNull'] as JsonObject;
    expect(receipt).toMatchObject({
      importId,
      sourceUuid: file['sourceUuid'],
      documentChecksum: file['checksum'],
      status: 'PENDING_OWNER_LINK',
    });
    const commandId = wireText(receipt, 'commandId');
    expect(master.destinations.get(commandId)).toEqual(committed);
    expect(peer.committedRefresh()).toMatchObject({ role: 'gm', payload: committed });
    expect(peer.snapshot('CHR-045')).toEqual(committed);
    expect(committed).toMatchObject({ selectedFileOrNull: null, reportOrNull: report });
    for (const page of [masterPage, peerPage]) {
      const form = networkForm(page, 'CHR-045');
      for (const key of ['candidateId', 'receiptId'])
        await expect(form.getByText(wireText(receipt, key), { exact: true })).toBeVisible();
      await expect(atlasControl(page, 'CHR-045::CTA::004')).toHaveCount(0);
    }
    const saved = gm.inspectGmImport();
    expect(saved.authoritySha256).toBe(initial.authoritySha256);
    expect(saved.candidates).toEqual([
      {
        importId,
        commandId,
        candidateId: receipt['candidateId'],
        receiptId: receipt['receiptId'],
        sourceUuid: file['sourceUuid'],
        fileSha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ]);
    expect(saved.commits).toEqual([{ commandId, recordSha256: expect.any(String) }]);

    phase = 'return to panel';
    const queue = [{ ...receipt, name }];
    await atlasControl(masterPage, 'CHR-045::CTA::003').click();
    await panel(queue);
    phase = 'close panel';
    await atlasControl(masterPage, 'GM-002::CTA::005').click();
    await both('GM-001', 'GM-001::CTA::001');
    phase = 'reopen panel';
    await atlasControl(masterPage, 'GM-001::CTA::001').click();
    await panel(queue);
    for (const page of [masterPage, peerPage])
      await expect(networkForm(page, 'GM-002').getByText(name)).toBeVisible();
    expect(gm.inspectGmImport()).toEqual(saved);
    expect(gm.inspect().copies).toEqual([]);
    expect(gm.inspect().requests).toEqual([]);
    expect(master.diagnostics.commands.slice(setupCommands)).toEqual([commandId]);
    expect(master.resumes).toHaveLength(resumeCount);
    expect(peer.resumes.map((resume) => resume.commands)).toEqual([[]]);
    expect(peer.diagnostics.commands).toEqual([]);
    expect(peer.destinations.size).toBe(0);
    for (const wire of [master, peer]) {
      expect(wire.refusals).toEqual([]);
      expect(wire.replays).toEqual([]);
      expect(wire.diagnostics.events).not.toContainEqual(
        expect.objectContaining({ type: 'browser-refusal' }),
      );
    }
    expect(errors).toEqual([]);
    phase = 'complete';
  } catch (error) {
    failure = error;
  } finally {
    try {
      await testInfo.attach('gm-import-peer', {
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify({ phase, traces, errors })),
      });
    } finally {
      await scenario.close(failure);
    }
  }
});
