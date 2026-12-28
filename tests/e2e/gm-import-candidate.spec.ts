import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  expect,
  test,
  type Browser,
  type Download,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
import { GM_IMPORT_CHECK_KEYS, gmImportReportValue } from '../../src/shared/gm-import-report.js';
import { wireCodecPrimitives } from '../../src/shared/wire-codec.js';
import type { JsonObject } from '../../src/shared/wire-protocol.js';
import { admitToPausedLobby, connectOrdinaryPlayer } from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  createNetworkCampaign,
  createNetworkCampaignFromMenu,
  loseFirstExportReply,
  networkForm,
  openFinishFromPanel,
  watchAdmissionWire,
} from '../fixtures/network-admission-browser.js';
import {
  createHostLocalBrowserScenario,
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
    return await downloadFromAuthor(page, source);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await disposeNetworkResources(cleanup, failure);
  }
}

async function downloadFromAuthor(
  page: Page,
  source: Awaited<ReturnType<typeof createNetworkBrowserProcess>>,
) {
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
}

async function prepareSource(
  browser: Browser,
  resources: (() => Promise<unknown>)[],
  finished: boolean,
  watch?: (page: Page) => void,
) {
  if (!finished) {
    const author = await createNetworkBrowserProcess(1);
    resources.unshift(() => author.close());
    const context = await browser.newContext();
    resources.unshift(() => context.close());
    const source = await context.newPage();
    watch?.(source);
    const { bytes, file } = await downloadFromAuthor(source, author);
    return { author, source, bytes, file, archive: null };
  }
  // The keeper, original player and new campaign all have distinct installations.
  const scenario = await createNetworkBrowserScenario(browser, 1);
  resources.unshift(() => scenario.close());
  const { gm: author, masterPage: source, player, playerPage } = scenario;
  const timeout = { timeout: author.operationTimeoutMs };
  const original = player.inspectOwnerBinding().originalsSha256;
  const library = author.inspectOwnerBinding().originalsSha256;
  const receipts: { commandId: string; receiptId: string }[] = [];
  const approvals: JsonObject[] = [];
  const location = 'Стоянка в завершённой кампании';
  const review = watchAdmissionWire(source);
  const proposals = watchAdmissionWire(playerPage);
  watch?.(source);
  for (const page of [source, playerPage]) page.setDefaultTimeout(timeout.timeout);
  source.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/state') return;
    socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(String(payload)) as JsonObject;
      const receipt = frame['receipt'] as JsonObject | undefined;
      const result = receipt?.['result'] as JsonObject | undefined;
      if (receipt && result?.['variant'] === 'EXPORT')
        receipts.push({
          commandId: wireText(receipt, 'commandId'),
          receiptId: wireText(receipt, 'receiptId'),
        });
    });
    socket.on('framesent', ({ payload }) => {
      const frame = JSON.parse(String(payload)) as JsonObject;
      if (frame['workflowCommandId'] === 'UI-CMD-IMPORT-SOURCE-PROVE') approvals.push(frame);
    });
  });
  await createNetworkCampaign(source, author.baseURL);
  await connectOrdinaryPlayer(scenario);
  await admitToPausedLobby(scenario, [location], review, proposals);
  await atlasControl(source, 'NET-016::CTA::001').click();
  await openFinishFromPanel(source);
  await source.getByLabel('Пароль мастера', { exact: true }).fill('Network-test-master-secret');
  await atlasControl(source, 'CMP-013::CTA::002').click();
  await atlasControl(source, 'CMP-012::CTA::002').click();
  await expect(atlasControl(source, 'APP-011::CTA::006')).toBeEnabled(timeout);
  const saved = author.inspect();
  expect(saved.copies).toMatchObject([
    { lifecycle_state: 'ARCHIVED', source_uuid: player.sourceIds[0] },
  ]);
  const copyId = saved.copies[0]?.['campaign_character_id'];
  if (typeof copyId !== 'string') throw new Error('Missing archived source copy');
  const immutable = author.archiveFingerprints();
  const archives = source.getByRole('combobox', { name: 'Архив кампании', exact: true });
  await archives.selectOption({ index: 1 });
  const archiveId = await archives.inputValue();
  await atlasControl(source, 'APP-011::CTA::008').click();
  await source.getByRole('combobox', { name: 'Копия персонажа', exact: true }).selectOption(copyId);
  await atlasControl(source, 'CMP-012::CTA::001').click();
  await expect(networkForm(source, 'APP-010')).toBeVisible(timeout);
  const download = async () => {
    const pending = source.waitForEvent('download', timeout);
    await source
      .getByRole('button', { name: 'Экспортировать версионированный файл', exact: true })
      .click();
    const path = await (await pending).path();
    if (!path) throw new Error('Missing keeper download');
    return readFile(path);
  };
  const bytes = await download();
  const file = JSON.parse(bytes.toString('utf8')) as JsonObject;
  expect(file).toMatchObject({
    sourceKind: 'COMPLETED_CAMPAIGN_COPY',
    ownerContext: 'GM_ARCHIVE_EXPORT',
    sourceUuid: copyId,
    mechanicsSnapshot: {
      kind: 'COMPLETED_CAMPAIGN_COPY',
      final: { moneyReview: { status: 'FINAL', amountOrNull: 42 } },
    },
  });
  // Equal bytes do not identify a receipt. Exercise an explicit choice of the older one.
  expect((await download()).equals(bytes)).toBe(true);
  expect(receipts).toHaveLength(2);
  expect(receipts[0]!.receiptId).not.toBe(receipts[1]!.receiptId);
  expect(receipts[0]!.commandId).not.toBe(receipts[1]!.commandId);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const archive = {
    playerPage,
    approvals,
    selected: receipts[0]!,
    privateMarkers: [
      archiveId,
      location,
      player.sourceIds[0]!,
      ...receipts.map((r) => r.receiptId),
    ],
    verifyUnchanged() {
      expect(author.archiveFingerprints()).toEqual(immutable);
      expect(author.inspectOwnerBinding().originalsSha256).toBe(library);
      expect(player.inspectOwnerBinding().originalsSha256).toBe(original);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
    },
  };
  return { author, source, bytes, file, archive };
}

const privateEvidence = [
  'canonicalWitnessText',
  'privateKeyPkcs8Base64',
  'previousStepSha256',
  'unchangedSinceFinish',
  'historySha256',
  'copyPayloadSha256',
  'exportSignature',
];

async function confirmSource(
  prepared: Awaited<ReturnType<typeof prepareSource>>,
  master: Page,
  host: Awaited<ReturnType<typeof createNetworkBrowserProcess>>,
  record: { candidateId: string; sourceUuid: string; fileSha256: string },
) {
  const { archive, source, file } = prepared;
  const timeout = { timeout: host.operationTimeoutMs };
  const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });
  const button = (label: string) => source.getByRole('button', { name: label, exact: true });
  await expect(
    master.getByText(
      archive ? /Ожидается подтверждение хранителя архива/u : /Ожидается подтверждение автора/u,
    ),
  ).toBeVisible(timeout);
  const receipts = field(source, 'Квитанция экспорта');
  if (archive) {
    expect(record.sourceUuid).toBe(file['sourceUuid']);
    await expect(receipts.locator('option')).toHaveCount(3, timeout);
    await receipts.selectOption(archive.selected.commandId);
    await expect(receipts.locator('option:checked')).toContainText(archive.selected.receiptId);
    await expect(source.getByText(record.fileSha256, { exact: true })).toBeVisible(timeout);
  } else await receipts.selectOption({ index: 1 });
  await field(source, 'Адрес хоста').fill(host.baseURL);
  await field(source, 'Отпечаток хоста').fill(await field(master, 'Отпечаток хоста').inputValue());
  await field(source, 'Кандидат').fill(record.candidateId);
  await button('Запросить сведения о проверке').click();
  await expect(source.getByText(host.deviceId, { exact: true })).toBeVisible(timeout);
  const confirmation = button('Подтвердить историю экспорта');
  if (archive) {
    await expect(confirmation).toBeDisabled();
    await expect(atlasControl(master, 'CHR-045::CTA::005')).toHaveCount(0);
    await expect(master.getByRole('combobox', { name: 'Получатель', exact: true })).toHaveCount(0);
    expect(archive.approvals).toEqual([]);
    expect(host.inspect().copies).toEqual([]);
    expect(host.inspectOwnerLink()).toMatchObject({
      links: [
        {
          candidate_id: record.candidateId,
          reserved_source_uuid: record.sourceUuid,
          status: 'WAITING',
          owner_claim_receipt_id: null,
          campaign_character_id: null,
        },
      ],
      offers: [],
      controllers: [],
    });
  }
  await field(source, 'Я сверил обе установки и разрешаю проверку этой версии').check();
  await confirmation.click();
  await expect(source.getByText(/История подтверждена\. Квитанция/u)).toBeVisible(timeout);
  await expect(master.getByText(/История создания подтверждена/u)).toBeVisible(timeout);
  if (archive) {
    expect(archive.approvals).toMatchObject([
      {
        role: 'gm',
        payload: {
          confirmed: true,
          preview: {
            candidateId: record.candidateId,
            exportCommandId: archive.selected.commandId,
            exportReceiptId: archive.selected.receiptId,
            hostDeviceId: host.deviceId,
          },
        },
      },
    ]);
    archive.verifyUnchanged();
  }
}

async function publishImportedAdmission(
  master: Page,
  reply: { timeout: number },
  sheetName: string,
  finished: boolean,
) {
  const action = (page: Page, key: string) => atlasControl(page, key).click();
  const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  await button(master, 'Проверить лист — ' + sheetName).click();
  await action(master, 'NET-018::CTA::002');
  await label(master, 'Масса одобрена').check();
  await label(master, 'Деньги определены').check();
  await label(master, 'Сумма стартовых денег').fill(finished ? '0' : '42');
  await label(master, 'Состав имущества подтверждён').check();
  const unresolved = button(master, 'Исходные неопределённые позиции разобраны');
  if (await unresolved.count()) await unresolved.click();
  await button(master, 'Сохранить правки копии').click();
  await expect(atlasControl(master, 'NET-019::CTA::002')).toBeEnabled(reply);
  while (await atlasControl(master, 'NET-019::CTA::004').count()) {
    await action(master, 'NET-019::CTA::004');
    await master
      .getByRole('combobox', { name: 'Исходная заявка', exact: true })
      .selectOption({ index: 1 });
    await button(master, 'Проверить и сохранить решение по оружию').click();
    await action(master, 'GM-019::CTA::005');
    await expect(networkForm(master, 'NET-019')).toBeVisible(reply);
  }
  await action(master, 'NET-019::CTA::002');
  await action(master, 'NET-018::CTA::003');
  await master.getByRole('combobox', { name: 'Группа', exact: true }).selectOption('START');
  await label(master, 'Локация').fill('Лагерь');
  await button(master, 'Сохранить правки копии').click();
  await action(master, 'NET-020::CTA::002');
  await action(master, 'NET-018::CTA::004');
  await expect(networkForm(master, 'NET-021')).toBeVisible(reply);
  await action(master, 'NET-021::CTA::005');
}

async function checkArchiveDiff(owner: Page) {
  const region = owner.getByRole('region', { name: 'Допуск импортированной копии' });
  const changes = region.getByRole('table', { name: 'Что изменилось', exact: true });
  const money = changes.getByRole('row').filter({
    has: owner.getByRole('rowheader', { name: 'Стартовые деньги', exact: true }),
  });
  await expect(money.getByRole('cell')).toHaveText(['42', '0']);
  const before = region
    .locator('details')
    .filter({ has: owner.getByText('До — исходный лист из файла', { exact: true }) });
  const after = region
    .locator('details')
    .filter({ has: owner.getByText('После — полный кампанийный лист', { exact: true }) });
  await before.locator('summary').first().click();
  const balance = 'h4:text-is("Стартовые деньги") + p';
  await expect(before.locator(balance)).toBeVisible();
  await expect(before.locator(balance)).toHaveText('42.');
  await expect(after.locator(balance)).toHaveText('0.');
  await expect(before).not.toContainText('Лагерь');
  await expect(after).toContainText('Лагерь');
}

async function importAdmissionScenario(browser: Browser, accept: boolean, finished = false) {
  const resources: (() => Promise<unknown>)[] = [];
  let failure: unknown;
  const errors: string[] = [];
  const playerFrames: string[] = [],
    observerFrames: string[] = [],
    gmFrames: string[] = [],
    sourceFrames: string[] = [];
  const wireSequence: string[] = [];
  let inspect: () => unknown = () => null;
  function diagnostic(event: string, payload: string | Buffer) {
    const frame = JSON.parse(String(payload)) as JsonObject;
    const presentation = frame['presentation'] as JsonObject | undefined;
    const base = presentation?.['base'] as JsonObject | undefined;
    const refusal = frame['refusal'] as JsonObject | undefined;
    wireSequence.push(
      [event, frame['messageType'], frame['workflowCommandId'], base?.['formId'], refusal?.['code']]
        .filter((entry): entry is string => typeof entry === 'string')
        .join(' '),
    );
  }
  const watch = (page: Page, frames: string[]) => {
    page.on('pageerror', () => errors.push('browser runtime error'));
    page.on('websocket', (socket) => {
      const tag =
        frames === playerFrames
          ? 'player'
          : frames === gmFrames
            ? 'gm'
            : frames === observerFrames
              ? 'observer'
              : null;
      if (tag) {
        socket.on('close', () => wireSequence.push(tag + ' closed'));
        socket.on('framesent', ({ payload }) => diagnostic(tag + ' sent', payload));
      }
      socket.on('framereceived', ({ payload }) => {
        frames.push(String(payload));
        if (tag) diagnostic(tag + ' got', payload);
      });
    });
  };
  const action = (page: Page, key: string) => atlasControl(page, key).click();
  const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  try {
    const prepared = await prepareSource(browser, resources, finished, (page) =>
      watch(page, sourceFrames),
    );
    const { author, source, bytes, file, archive } = prepared;
    const sheetName = wireText(file['metadata'] as JsonObject, 'name');
    // Only the keeper participates in the import. Keep both original databases
    // for the byte checks without retaining a fifth browser renderer.
    if (archive) await archive.playerPage.context().close();
    const scenario = await createNetworkBrowserScenario(browser, 0);
    resources.unshift(() => scenario.close());
    const { gm, player, masterPage: master, playerPage: owner } = scenario;
    inspect = () => ({
      links: gm.inspectOwnerLink().links.map((l) => l.status),
      copies: gm.inspect().copies.length,
      controllers: gm.inspectOwnerLink().controllers.length,
      commands: player.inspectOwnerLink().playerEvents,
    });
    const reply = { timeout: player.operationTimeoutMs };
    const foreign = await browser.newContext();
    resources.unshift(() => foreign.close());
    const observer = await foreign.newPage();
    watch(observer, observerFrames);
    watch(master, gmFrames);
    watch(owner, playerFrames);
    // Drop one command before SQLite sees it. In the other scenario the real
    // host receives a well-formed but incorrect fingerprint and answers live.
    const sent: string[] = [];
    const lookups: string[][] = [];
    const refusals: string[] = [];
    let interrupted: JsonObject | null = null;
    const restored: JsonObject[] = [];
    await master.routeWebSocket('**/state', (route) => {
      const server = route.connectToServer();
      let cut = false;
      const interrupt = (reason: string) => {
        cut = true;
        void Promise.all([route.close({ code: 1012, reason }), server.close()]).catch(
          (error: unknown) => errors.push(String(error)),
        );
      };
      route.onMessage((message) => {
        if (cut) return;
        const request = JSON.parse(String(message)) as JsonObject;
        if (request['messageType'] === 'campaign.local-context.resume')
          lookups.push(request['unacknowledgedCommandIds'] as string[]);
        if (request['workflowCommandId'] === 'UI-CMD-IMPORT-SOURCE-REQUEST') {
          sent.push(wireText(request, 'commandId'));
          if (accept && sent.length === 1) {
            interrupt('Lost before write');
            return;
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        if (cut) return;
        const frame = JSON.parse(String(message)) as JsonObject;
        if (frame['messageType'] === 'command.refusal') refusals.push(wireText(frame, 'commandId'));
        const receipt = frame['receipt'] as JsonObject | undefined;
        if (!accept && receipt && sent.length === 2 && receipt['commandId'] === sent[1]) {
          if (frame['messageType'] === 'command.result' && !interrupted) {
            interrupted = receipt;
            interrupt('Lost after write');
            return;
          }
          if (frame['messageType'] === 'command.replay') restored.push(receipt);
        }
        route.send(message);
      });
    });
    expect(new Set([author.deviceId, gm.deviceId, player.deviceId]).size).toBe(3);
    await createNetworkCampaign(master, gm.baseURL);
    if (accept) {
      await observer.goto(player.baseURL);
      await expect(networkForm(observer, 'APP-001')).toBeVisible();
      await action(observer, 'APP-001::CTA::001');
      await expect(networkForm(observer, 'APP-002')).toBeVisible();
    }
    await connectOrdinaryPlayer(scenario);
    expect(player.inspect().sources).toEqual([]);
    const mark = accept ? 'Стол у окна' : 'Стол у двери';
    await label(owner, 'Метка места для сверки с мастером').fill(mark);
    await action(owner, 'NET-003::CTA::006');
    await expect(owner.getByText('Место предложено мастеру', { exact: true })).toBeVisible(reply);
    const seat = await owner
      .locator('dt')
      .filter({ hasText: /^Место ввода$/u })
      .locator('+ dd')
      .innerText();
    await action(master, 'CMP-006::CTA::001');
    await action(master, 'CMP-007::CTA::004');
    await action(master, 'GM-001::CTA::001');
    await action(master, 'GM-002::CTA::006');
    await upload(master, 'external.json', bytes);
    await action(master, 'CHR-044::CTA::001');
    await action(master, 'CHR-045::CTA::004');
    await expect(label(master, 'Идентификатор кандидата')).toBeVisible(reply);
    const record = gm.inspectGmImport().candidates[0]!;
    expect(record.fileSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    await action(master, 'CHR-045::CTA::003');
    await action(master, 'GM-002::CTA::007');
    await expect(label(master, 'Идентификатор кандидата')).toHaveValue(record.candidateId);
    await expect(atlasControl(master, 'CHR-045::CTA::004')).toHaveCount(0);
    await expect(atlasControl(master, 'CHR-045::CTA::005')).toHaveCount(0);
    await button(source, 'Обновить квитанции').click();
    await expect(label(source, 'Идентификатор источника')).toHaveValue(author.deviceId, reply);
    const fingerprint = await label(source, 'Отпечаток источника').inputValue();
    const requestSource = async (id: string, hash: string) => {
      await label(master, 'Идентификатор источника').fill(id);
      await label(master, 'Отпечаток источника').fill(hash);
      await label(master, 'Я сверил обе установки и отпечатки ключей').check();
      await action(master, 'CHR-045::CTA::008');
    };
    const unchanged = gm.inspectOwnerLink();
    const resumes = lookups.length;
    await requestSource(
      accept ? author.deviceId : gm.deviceId,
      accept ? fingerprint : '0'.repeat(64),
    );
    if (accept) await button(master, 'Переподключиться').click(reply);
    await expect.poll(() => lookups.length, reply).toBeGreaterThan(resumes);
    await expect(label(master, 'Идентификатор кандидата')).toHaveValue(record.candidateId, reply);
    await expect(atlasControl(master, 'CHR-045::CTA::003')).toBeEnabled(reply);
    expect(sent).toHaveLength(1);
    expect(lookups.slice(resumes)).toEqual([accept ? sent : []]);
    expect(refusals).toEqual(sent);
    expect(gm.inspectOwnerLink()).toEqual(unchanged);
    let second: Page | undefined;
    if (!accept) {
      const opening = master.waitForEvent('popup', reply);
      await master.evaluate("void window.open('about:blank', '_blank')");
      second = await opening;
      watch(second, gmFrames);
      await second.goto(gm.baseURL);
      await expect(label(second, 'Идентификатор кандидата')).toHaveValue(record.candidateId, reply);
    }
    await requestSource(author.deviceId, fingerprint);
    if (second) {
      await expect(button(master, 'Переподключиться')).toBeVisible(reply);
      expect(interrupted).not.toBeNull();
      await expect(second.getByText(/Ожидается подтверждение автора/u)).toBeVisible(reply);
      await action(second, 'CHR-045::CTA::003');
      await action(second, 'GM-002::CTA::007');
      await expect(label(second, 'Идентификатор кандидата')).toHaveValue(record.candidateId, reply);
      const signed = gm.inspectOwnerLink();
      expect(signed.events).toEqual([{ command_id: sent[1], revision: 1 }]);
      await second.close();
      await button(master, 'Переподключиться').click(reply);
      await expect(master.getByText(/Ожидается подтверждение автора/u)).toBeVisible(reply);
      expect(lookups.at(-1)).toEqual([sent[1]]);
      expect(restored).toEqual([interrupted]);
      expect(gm.inspectOwnerLink()).toEqual(signed);
    }
    await expect(networkForm(owner, 'NET-028')).toHaveCount(0);
    await confirmSource(prepared, master, gm, record);
    if (archive) {
      await assertSurfacePrivacy(source, sourceFrames, privateEvidence);
      await assertSurfacePrivacy(master, gmFrames, [...privateEvidence, ...archive.privateMarkers]);
    }
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(2);
    // Keep an unrelated menu open on CLAIM. On DECLINE let two more seats
    // register the very same label after proof, while the GM stays on CHR-045.
    let other: Page | undefined;
    const otherFrames: string[] = [];
    if (!accept) {
      const guest = await createNetworkBrowserProcess(0);
      resources.unshift(() => guest.close());
      expect(new Set([author.deviceId, gm.deviceId, player.deviceId, guest.deviceId]).size).toBe(4);
      const guestContext = await browser.newContext();
      resources.unshift(() => guestContext.close());
      other = await guestContext.newPage();
      watch(other, otherFrames);
      const seats = new Set([seat]);
      // Starting another host can consume the whole idle RPC window. Keep
      // each registration next to its own OPEN, before connecting the next seat.
      for (const [peer, installation] of [
        [observer, player],
        [other, guest],
      ] as const) {
        peer.setDefaultTimeout(reply.timeout);
        await connectOrdinaryPlayer({ ...scenario, player: installation, playerPage: peer });
        await label(peer, 'Метка места для сверки с мастером').fill(mark);
        await action(peer, 'NET-003::CTA::006');
        await expect(peer.getByText('Место предложено мастеру', { exact: true })).toBeVisible(
          reply,
        );
        seats.add(
          await peer
            .locator('dt')
            .filter({ hasText: /^Место ввода$/u })
            .locator('+ dd')
            .innerText(),
        );
      }
      expect(seats.size).toBe(3);
    }
    const offer = async () => {
      const selector = master.getByRole('combobox', { name: 'Получатель', exact: true });
      await expect(selector).toBeVisible(reply);
      const matching = selector.locator('option').filter({ hasText: mark });
      await expect(matching).toHaveCount(accept ? 1 : 3, reply);
      const option = matching.filter({ hasText: seat });
      await expect(option).toContainText(seat, reply);
      await selector.selectOption(await option.getAttribute('value'));
      await action(master, 'CHR-045::CTA::005');
      await expect(networkForm(owner, 'NET-028')).toBeVisible(reply);
      await expect(owner.getByText(sheetName, { exact: true })).toBeVisible();
    };
    await offer();
    if (other) {
      for (const peer of [observer, other]) {
        await expect(networkForm(peer, 'NET-003')).toBeVisible();
        await expect(networkForm(peer, 'NET-028')).toHaveCount(0);
        await assertPlayerPrivacy(peer, peer === observer ? observerFrames : otherFrames, [
          sheetName,
          record.sourceUuid,
          record.candidateId,
          record.receiptId,
          'NET-028::CTA::',
        ]);
      }
    }
    if (accept) {
      const first = gm.inspectOwnerLink();
      await action(master, 'CHR-045::CTA::006');
      await expect(networkForm(owner, 'NET-003')).toBeVisible(reply);
      await assertPlayerPrivacy(
        owner,
        [],
        [record.candidateId, sheetName, wireText(file, 'sourceUuid')],
      );
      await offer();
      expect(gm.inspectOwnerLink().offers).toHaveLength(2);
      expect(new Set(gm.inspectOwnerLink().offers).size).toBe(2);
      expect(first.offers).toHaveLength(1);
    }
    expect(gm.inspect().requests).toEqual([]);
    expect(gm.inspect().copies).toEqual([]);
    expect(gm.inspectOwnerLink().controllers).toEqual([]);
    await action(owner, accept ? 'NET-028::CTA::001' : 'NET-028::CTA::002');
    if (!accept) {
      await expect(networkForm(owner, 'APP-002')).toBeVisible(reply);
      await expect(master.getByText(/Игрок отказался от персонажа/u)).toBeVisible(reply);
      expect(gm.inspect().copies).toEqual([]);
      expect(gm.inspectOwnerLink().links).toMatchObject([
        {
          status: 'DECLINE',
          reserved_source_uuid: null,
          admission_batch_id: null,
          campaign_character_id: null,
        },
      ]);
      expect(gm.inspectOwnerLink().links[0]?.owner_claim_receipt_id).toBeTruthy();
      await action(master, 'CHR-045::CTA::003');
      await expect(atlasControl(master, 'GM-002::CTA::007')).toHaveCount(0);
      await action(master, 'GM-002::CTA::005');
      await action(master, 'GM-001::CTA::001');
      await action(master, 'GM-002::CTA::006');
      await upload(master, 'same-source.json', bytes);
      await expect(atlasControl(master, 'CHR-044::CTA::001')).toBeVisible();
      await assertPlayerPrivacy(owner, [], [record.candidateId, sheetName, record.sourceUuid]);
    } else {
      await expect(owner.getByText(/Владение подтверждено/u)).toBeVisible(reply);
      await expect(master.getByText(/Игрок подтвердил владение/u)).toBeVisible(reply);
      const claim = gm.inspectOwnerLink().links[0]!;
      expect(claim).toMatchObject({
        status: 'CLAIM',
        reserved_source_uuid: record.sourceUuid,
        candidate_id: record.candidateId,
      });
      expect(claim.owner_claim_receipt_id).toBeTruthy();
      expect(gm.inspect().copies).toMatchObject([
        {
          campaign_character_id: claim.campaign_character_id,
          source_uuid: record.sourceUuid,
          lifecycle_state: 'PROPOSED',
        },
      ]);
      expect(gm.inspectOwnerLink().controllers).toEqual([]);
      await action(master, 'CHR-045::CTA::003');
      await action(master, 'GM-002::CTA::005');
      await action(master, 'GM-001::CTA::013');
      await action(master, 'CMP-007::CTA::006');
      await action(master, 'CMP-006::CTA::002');
      await expect(networkForm(master, 'NET-017')).toBeVisible(reply);
      await publishImportedAdmission(master, reply, sheetName, finished);
      await expect(networkForm(owner, 'NET-027')).toBeVisible(reply);
      if (archive) await checkArchiveDiff(owner);
      await expect(
        owner.getByRole('region', { name: 'Допуск импортированной копии' }),
      ).toContainText('Лагерь');
      expect(gm.inspectOwnerLink().controllers).toEqual([]);
      await action(owner, 'NET-027::CTA::003');
      await expect(networkForm(owner, 'NET-006')).toBeVisible(reply);
      const accepted = gm.inspectOwnerLink(),
        copies = gm.inspect().copies;
      expect(accepted.controllers).toEqual([
        {
          campaign_character_id: claim.campaign_character_id,
          owner_device_id: player.deviceId,
          input_lane_id: seat,
          local_controller_seat_id: seat,
        },
      ]);
      expect(copies).toMatchObject([
        { campaign_character_id: claim.campaign_character_id, lifecycle_state: 'ACTIVE' },
      ]);
      await expect(atlasControl(owner, 'NET-006::CTA::003')).toBeEnabled(reply);
      await expect(atlasControl(owner, 'NET-006::CTA::004')).toHaveCount(0);
      await action(owner, 'NET-006::CTA::003');
      await expect(atlasControl(owner, 'NET-006::CTA::004')).toBeEnabled(reply);
      await expect(owner.getByText('Ваше устройство готово.', { exact: true })).toBeVisible(reply);
      await expect(atlasControl(owner, 'NET-006::CTA::003')).toHaveCount(0);
      const lobbySightings = () =>
        playerFrames.filter((s) => s.includes('"formId":"NET-006"')).length;
      const beforeRestart = lobbySightings();
      await gm.restart();
      await player.restart();
      await expect(owner.getByText(/Место занято\. Управление закреплено/u)).toBeVisible(reply);
      await expect.poll(lobbySightings, reply).toBeGreaterThan(beforeRestart);
      await expect(atlasControl(owner, 'NET-006::CTA::004')).toBeEnabled(reply);
      await action(owner, 'NET-006::CTA::004');
      await expect(atlasControl(owner, 'NET-006::CTA::003')).toBeEnabled(reply);
      await expect(owner.getByText('Ваше устройство не готово.', { exact: true })).toBeVisible(
        reply,
      );
      await expect(atlasControl(owner, 'NET-006::CTA::004')).toHaveCount(0);
      expect(gm.inspectOwnerLink()).toEqual(accepted);
      expect(gm.inspect().copies).toEqual(copies);
    }
    expect(gm.inspect().requests).toHaveLength(0);
    expect(gm.inspectGmImport().candidates).toEqual([record]);
    expect(player.inspect().sources).toEqual([]);
    if (other)
      await assertPlayerPrivacy(other, otherFrames, [
        sheetName,
        record.sourceUuid,
        record.candidateId,
        record.receiptId,
        'NET-028::CTA::',
        ...privateEvidence,
        ...(archive?.privateMarkers ?? []),
      ]);
    await assertPlayerPrivacy(observer, observerFrames, [
      sheetName,
      ...(accept ? [mark] : []),
      record.sourceUuid,
      record.candidateId,
      record.receiptId,
      ...privateEvidence,
      ...(archive?.privateMarkers ?? []),
    ]);
    await assertPlayerPrivacy(owner, playerFrames, [
      'pendingCandidates',
      'completedCandidates',
      'importedReviews',
      'gmLocalContextId',
      'masterAuthorityRevision',
      ...privateEvidence,
      'sourceProvenanceAndNaturalRolls',
      ...(archive?.privateMarkers ?? []),
    ]);
    archive?.verifyUnchanged();
    expect(
      [...gmFrames, ...sourceFrames].some(
        (frame) =>
          frame.includes('canonicalWitnessText') || frame.includes('privateKeyPkcs8Base64'),
      ),
    ).toBe(false);
    expect(errors).toEqual([]);
  } catch (error) {
    failure = error;
    if (error instanceof Error)
      error.message += '\n' + JSON.stringify({ states: inspect(), wire: wireSequence.slice(-24) });
    throw error;
  } finally {
    await disposeNetworkResources(resources, failure);
  }
}

test('Remote import binds a proven external FINAL to one claimant and restores the admitted copy after both nodes restart', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  await importAdmissionScenario(browser, true);
});
test('QA-IMPORT-ARCHIVE remote admits a finished copy and restores the lobby after restart', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await importAdmissionScenario(browser, true, true);
});
test('Remote import decline returns to the player menu and frees only the unclaimed source', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await importAdmissionScenario(browser, false);
});

type LocalOutcome = 'accept' | 'decline' | 'decline-admission' | 'gm-reject';

async function localOwnerWire(
  page: Page,
  host: Awaited<ReturnType<typeof createHostLocalBrowserScenario>>['host'],
  outcome: LocalOutcome,
) {
  const commands: string[] = [];
  const acknowledgements: string[] = [];
  const overlap = { observed: false, released: false };
  let releaseLookup: (() => Promise<void>) | undefined;
  const frames: string[] = [];
  const failures: string[] = [];
  const lookups: string[] = [];
  const loss: { receipt?: JsonObject; restart?: Promise<void> } = {};
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    let interrupted = false;
    route.onMessage((raw) => {
      if (interrupted) return;
      const request = JSON.parse(String(raw)) as JsonObject;
      if (request['workflowCommandId'] === 'UI-CMD-IMPORTED-OWNER-CLAIM')
        commands.push(wireText(request, 'commandId'));
      if (request['workflowCommandId'] === 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK')
        acknowledgements.push(wireText(request, 'commandId'));
      if (request['pendingImport']) {
        const lookup = request['pendingImport'] as JsonObject;
        lookups.push(wireText(lookup, 'commandId'));
      }
      if (request['messageType'] === 'protocol.refusal') failures.push('protocol refusal');
      server.send(raw);
    });
    server.onMessage((raw) => {
      if (interrupted) return;
      const frame = JSON.parse(String(raw)) as JsonObject;
      const receipt = frame['receipt'] as JsonObject | undefined;
      const interrupt =
        outcome === 'accept'
          ? commands
          : outcome === 'decline-admission'
            ? acknowledgements
            : outcome === 'gm-reject'
              ? acknowledgements.slice(1)
              : [];
      if (
        !loss.receipt &&
        frame['messageType'] === 'command.result' &&
        receipt &&
        interrupt.includes(wireText(receipt, 'commandId'))
      ) {
        // The authorized command committed, but no byte of the answer reaches the browser.
        interrupted = true;
        loss.receipt = receipt;
        loss.restart = Promise.all([
          route.close({ code: 1012, reason: 'Lost handoff receipt' }),
          server.close(),
          outcome === 'accept' ? host.restart() : Promise.resolve(),
        ])
          .then(() => undefined)
          .catch((error: unknown) => {
            failures.push(String(error));
          });
        return;
      }
      if (
        outcome === 'gm-reject' &&
        frame['messageType'] === 'command.replay' &&
        receipt &&
        wireText(receipt, 'commandId') === acknowledgements[1]
      ) {
        // Keep the replay transport open on the server until the *next* connection
        // has received the private result. The lookup must own no live delivery.
        route.onClose(() => {
          overlap.observed = true;
        });
        releaseLookup = () => server.close();
      }
      if (
        releaseLookup &&
        frame['messageType'] === 'projection.snapshot' &&
        ((frame['presentation'] as JsonObject)['base'] as JsonObject)['formId'] === 'NET-007'
      ) {
        void releaseLookup()
          .then(() => {
            overlap.released = true;
          })
          .catch((error: unknown) => failures.push(String(error)));
        releaseLookup = undefined;
      }
      frames.push(String(raw));
      route.send(raw);
    });
  });
  return { commands, acknowledgements, frames, failures, lookups, loss, overlap };
}

async function observeSharedScreen(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', () => errors.push('Browser runtime error'));
  page.on('console', (event) => {
    if (event.text() === 'overlapping local roles') errors.push(event.text());
  });
  // Observe each DOM change, including the turns between two Playwright assertions.
  await page.addInitScript(`
    new MutationObserver(() => {
      const visible = (s) => document.querySelector(s);
      const gm = visible('[data-atlas-form-id^="GM-"],[data-atlas-form-id^="CHR-04"],[data-atlas-form-id="NET-017"],[data-atlas-form-id="NET-018"],[data-atlas-form-id="NET-019"],[data-atlas-form-id="NET-020"],[data-atlas-form-id="NET-021"],[data-atlas-form-id="NET-022"],[data-atlas-form-id="APP-010"],[data-atlas-form-id="CMP-012"]');
      const owner = visible('[data-atlas-form-id="NET-028"],[data-atlas-form-id="NET-027"],[data-atlas-form-id="NET-007"],[data-atlas-form-id="NET-006"],[data-atlas-form-id="PLY-001"]');
      const curtain = visible('[data-atlas-form-id="PLY-030"]');
      if ((gm && owner) || (curtain && (gm || owner))) console.error('overlapping local roles');
    }).observe(document, { subtree: true, childList: true, attributes: true });
  `);
  return errors;
}

async function localImportScenario(browser: Browser, outcome: LocalOutcome, finished = false) {
  const resources: (() => Promise<unknown>)[] = [];
  let failure: unknown;
  const click = (page: Page, key: string) => atlasControl(page, key).click();
  const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });
  const button = (page: Page, label: string) =>
    page.getByRole('button', { name: label, exact: true });
  try {
    const sourceFrames: string[] = [];
    const prepared = await prepareSource(browser, resources, finished, (page) => {
      page.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname === '/state')
          socket.on('framereceived', ({ payload }) => sourceFrames.push(String(payload)));
      });
    });
    const { author, source, bytes, file, archive } = prepared;
    const sheetName = wireText(file['metadata'] as JsonObject, 'name');
    const original = author.inspectOwnerBinding().originalsSha256;
    const scenario = await createHostLocalBrowserScenario(browser, 0);
    resources.unshift(() => scenario.close());
    const { host, master } = scenario;
    let owner = scenario.participant;
    expect(author.deviceId).not.toBe(host.deviceId);
    const timeout = { timeout: host.operationTimeoutMs };
    const screen = (page: Page, form: string) =>
      expect(networkForm(page, form)).toBeVisible(timeout);
    const gmErrors = await observeSharedScreen(master);
    let ownerErrors = await observeSharedScreen(owner);
    let wire = await localOwnerWire(owner, host, outcome);
    const masterFrames: string[] = [];
    let recordingViaRoute = false;
    master.on('websocket', (socket) => {
      if (!recordingViaRoute && new URL(socket.url()).pathname === '/state')
        socket.on('framereceived', ({ payload }) => masterFrames.push(String(payload)));
    });
    await createNetworkCampaign(master, host.baseURL);
    const profile = 'Владелец за общим столом';
    for (const key of [
      'CMP-006::CTA::001',
      'CMP-007::CTA::003',
      'CMP-008::CTA::001',
      'CMP-009::CTA::002',
    ])
      await click(master, key);
    await field(master, 'Метка нового профиля').fill(profile);
    await click(master, 'APP-003::CTA::011');
    await expect(master.getByText('Выбран профиль:', { exact: false })).toContainText(profile);
    for (const key of [
      'APP-003::CTA::005',
      'CMP-009::CTA::001',
      'CMP-008::CTA::009',
      'CMP-007::CTA::004',
      'GM-001::CTA::001',
      'GM-002::CTA::006',
    ])
      await click(master, key);
    const ownerBaseline = host.inspectOwnerBinding();
    expect(ownerBaseline.profiles).toHaveLength(1);
    await upload(master, 'external.json', bytes);
    await click(master, 'CHR-044::CTA::001');
    await click(master, 'CHR-045::CTA::004');
    await expect(field(master, 'Идентификатор кандидата')).toBeVisible(timeout);
    const record = host.inspectGmImport().candidates[0]!;
    expect(record.fileSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    await expect(atlasControl(master, 'CHR-045::CTA::005')).toHaveCount(0);
    await button(source, 'Обновить квитанции').click();
    await expect(field(source, 'Идентификатор источника')).toHaveValue(author.deviceId, timeout);
    await field(master, 'Идентификатор источника').fill(author.deviceId);
    await field(master, 'Отпечаток источника').fill(
      await field(source, 'Отпечаток источника').inputValue(),
    );
    await field(master, 'Я сверил обе установки и отпечатки ключей').check();
    await click(master, 'CHR-045::CTA::008');
    await confirmSource(prepared, master, host, record);
    await assertSurfacePrivacy(source, sourceFrames, privateEvidence);
    await assertSurfacePrivacy(master, masterFrames, [
      ...privateEvidence,
      ...(archive?.privateMarkers ?? []),
    ]);

    const forbidden = [
      'pendingCandidates',
      'importedReviews',
      'gmLocalContextId',
      'masterAuthorityRevision',
      ...privateEvidence,
      'privateKey',
      'Network-test-master-secret',
      'APP-004',
      'UI-CMD-CHAR-IMPORT-COMMIT',
      'ownerLink',
      record.receiptId,
      ...(archive?.privateMarkers ?? []),
    ];
    const privateSheet = [record.candidateId, record.sourceUuid, sheetName, 'localImport'];
    const offer = async () => {
      const select = master.getByRole('combobox', { name: 'Получатель', exact: true });
      const row = select.locator('option').filter({ hasText: profile });
      await expect(row).toContainText('На этом компьютере', timeout);
      const option = await row.getAttribute('value');
      if (!option) throw new Error('No addressed local profile');
      await select.selectOption(option);
      await click(master, 'CHR-045::CTA::005');
      await expect(networkForm(master, 'PLY-030')).toContainText(profile, timeout);
      await assertPlayerPrivacy(master, [], [...forbidden, ...privateSheet]);
    };
    await offer();
    await owner.goto(host.baseURL);
    await expect(networkForm(owner, 'PLY-030')).toContainText(profile, timeout);
    await assertPlayerPrivacy(owner, wire.frames, [...forbidden, ...privateSheet]);
    const receive = async () => {
      await click(owner, 'PLY-030::CTA::001');
      await screen(owner, 'NET-028');
      await expect(owner.getByText(sheetName, { exact: true })).toBeVisible();
      await assertPlayerPrivacy(owner, wire.frames, forbidden);
      expect(host.inspect().requests).toEqual([]);
      expect(host.inspect().copies).toEqual([]);
      expect(host.inspectOwnerLink().controllers).toEqual([]);
    };
    const returnToMaster = async (target: 'GM-002' | 'NET-017') => {
      await expect(networkForm(master, 'PLY-030')).toContainText('Мастер', timeout);
      await expect(networkForm(owner, 'PLY-030')).toContainText('Мастер', timeout);
      await assertPlayerPrivacy(owner, [], [...forbidden, ...privateSheet, profile]);
      await click(master, 'PLY-030::CTA::002');
      await screen(master, target);
      await expect(networkForm(owner, target)).toHaveCount(0);
    };
    let gmMark = masterFrames.length;
    await receive();
    if (outcome === 'decline-admission') {
      expect(wire.acknowledgements).toHaveLength(1);
      expect(wire.loss.receipt).toBeDefined();
      const replay = wire.frames
        .map((raw) => JSON.parse(raw) as JsonObject)
        .find(
          (f) =>
            f['messageType'] === 'command.replay' &&
            (f['receipt'] as JsonObject)['commandId'] === wire.acknowledgements[0],
        );
      expect(replay?.['receipt']).toEqual(wire.loss.receipt);
    }
    if (outcome === 'decline') {
      const firstOffer = host.inspectOwnerLink();
      const checkpoint = wire.frames.length;
      await owner.reload();
      await expect(networkForm(owner, 'PLY-030')).toContainText(profile, timeout);
      await assertPlayerPrivacy(owner, wire.frames.slice(checkpoint), [
        ...forbidden,
        ...privateSheet,
      ]);
      expect(host.inspectOwnerLink()).toEqual(firstOffer);
      await receive();
      await expect(networkForm(master, 'PLY-030')).toHaveCount(0);
      const end = masterFrames.length;
      await owner.close();
      // The surviving window must recover without a reload or a new connection
      // initiated by the test. The replacement tab has no session storage.
      await expect(networkForm(master, 'PLY-030')).toContainText(profile, timeout);
      await assertPlayerPrivacy(master, masterFrames.slice(end), [...forbidden, ...privateSheet]);
      expect([...ownerErrors, ...wire.failures, ...wire.commands]).toEqual([]);
      owner = await scenario.openPage();
      ownerErrors = await observeSharedScreen(owner);
      wire = await localOwnerWire(owner, host, outcome);
      await owner.goto(host.baseURL);
      await expect(networkForm(owner, 'PLY-030')).toContainText(profile, timeout);
      await assertPlayerPrivacy(owner, wire.frames, [...forbidden, ...privateSheet]);
      expect(host.inspectOwnerLink()).toEqual(firstOffer);
      await click(owner, 'PLY-030::CTA::008');
      await returnToMaster('GM-002');
      expect(wire.commands).toEqual([]);
      expect(host.inspectOwnerLink()).toEqual(firstOffer);
      await click(master, 'GM-002::CTA::007');
      await click(master, 'CHR-045::CTA::006');
      await offer();
      expect(new Set(host.inspectOwnerLink().offers).size).toBe(2);
      gmMark = masterFrames.length;
      await receive();
    }
    await assertPlayerPrivacy(master, masterFrames.slice(gmMark), [...forbidden, ...privateSheet]);
    const ownerMark = wire.frames.length;
    await click(owner, outcome === 'decline' ? 'NET-028::CTA::002' : 'NET-028::CTA::001');
    if (outcome === 'accept') {
      await expect.poll(() => !!wire.loss.receipt, timeout).toBe(true);
      await wire.loss.restart;
      await screen(owner, 'PLY-030');
      expect(wire.lookups).toContain(wire.commands[0]);
      const replay = wire.frames
        .map((raw) => JSON.parse(raw) as JsonObject)
        .find(
          (f) =>
            f['messageType'] === 'command.replay' &&
            (f['receipt'] as JsonObject)['commandId'] === wire.commands[0],
        );
      expect(replay?.['receipt']).toEqual(wire.loss.receipt);
    }
    await expect(networkForm(owner, 'PLY-030')).toContainText('Мастер', timeout);
    expect(wire.commands).toHaveLength(1);
    const link = host.inspectOwnerLink();
    const claim = link.links[0]!;
    expect(claim.owner_claim_receipt_id).toBeTruthy();
    expect(link.controllers).toEqual([]);
    await assertPlayerPrivacy(owner, wire.frames.slice(ownerMark), [
      ...forbidden,
      ...privateSheet,
      profile,
    ]);
    if (outcome === 'decline') {
      await returnToMaster('GM-002');
      await expect(atlasControl(master, 'GM-002::CTA::007')).toHaveCount(0);
      expect(claim).toMatchObject({
        status: 'DECLINE',
        reserved_source_uuid: null,
        admission_batch_id: null,
        campaign_character_id: null,
      });
      expect(host.inspect().copies).toEqual([]);
    } else {
      expect(claim.status).toBe('CLAIM');
      expect(host.inspect().copies).toMatchObject([
        {
          campaign_character_id: claim.campaign_character_id,
          source_uuid: record.sourceUuid,
          lifecycle_state: 'PROPOSED',
        },
      ]);
      const journal = host.inspectOrdinarySeats().events;
      await owner.reload();
      await screen(owner, 'PLY-030');
      expect(host.inspectOrdinarySeats().events).toEqual(journal);
      await returnToMaster('NET-017');
      expect(host.inspectOwnerLink()).toEqual(link);
      const reason = 'Состав группы пока не согласован';
      if (outcome === 'gm-reject') {
        await button(master, 'Проверить лист — ' + sheetName).click();
        await click(master, 'NET-018::CTA::004');
        await click(master, 'NET-021::CTA::002');
        await field(master, 'Причина окончательного отказа').fill(reason);
        await button(master, 'Сохранить причину').click();
        await click(master, 'NET-022::CTA::003');
        await click(master, 'NET-022::CTA::001');
      } else await publishImportedAdmission(master, timeout, sheetName, finished);
      await click(master, 'NET-021::CTA::001');
      const selector = master.getByRole('combobox', {
        name: 'Получатель импорта на этом компьютере',
        exact: true,
      });
      await expect(selector).toContainText(profile, timeout);
      await selector.selectOption(claim.owner_claim_receipt_id);
      await click(master, 'NET-017::CTA::012');
      await expect(networkForm(master, 'PLY-030')).toContainText(profile, timeout);
      await expect(networkForm(owner, 'PLY-030')).toContainText(profile, timeout);
      await assertPlayerPrivacy(owner, wire.frames.slice(ownerMark), [
        ...forbidden,
        ...privateSheet,
      ]);
      gmMark = masterFrames.length;
      await click(owner, 'PLY-030::CTA::001');
      if (outcome === 'gm-reject') {
        await screen(owner, 'NET-007');
        expect(wire.acknowledgements).toHaveLength(2);
        expect(wire.loss.receipt?.['commandId']).toEqual(wire.acknowledgements[1]);
        await expect.poll(() => wire.overlap, timeout).toEqual({ observed: true, released: true });
        const replay = wire.frames
          .map((raw) => JSON.parse(raw) as JsonObject)
          .find(
            (frame) =>
              frame['messageType'] === 'command.replay' &&
              (frame['receipt'] as JsonObject)['commandId'] === wire.acknowledgements[1],
          );
        expect(replay?.['receipt']).toEqual(wire.loss.receipt);
        await expect(owner.getByRole('region', { name: 'Решение мастера' })).toContainText(reason);
        await expect(atlasControl(owner, 'NET-007::CTA::001')).toHaveCount(0);
        await assertPlayerPrivacy(master, masterFrames.slice(gmMark), [
          ...forbidden,
          ...privateSheet,
          reason,
        ]);
        const rejected = host.inspectOwnerLink();
        expect(rejected.controllers).toEqual([]);
        expect(rejected.links).toEqual(link.links);
        await click(owner, 'NET-007::CTA::004');
        await returnToMaster('NET-017');
        await expect(atlasControl(master, 'NET-017::CTA::012')).toHaveCount(0);
        expect(host.inspectOwnerLink()).toEqual(rejected);
      } else {
        await screen(owner, 'NET-027');
        if (archive) await checkArchiveDiff(owner);
        await expect(
          owner.getByRole('region', { name: 'Допуск импортированной копии' }),
        ).toContainText('Лагерь');
        await assertPlayerPrivacy(owner, wire.frames, forbidden);
        await assertPlayerPrivacy(master, masterFrames.slice(gmMark), [
          ...forbidden,
          ...privateSheet,
          'Лагерь',
        ]);
        expect(host.inspectOwnerLink().controllers).toEqual([]);
        await click(owner, outcome === 'accept' ? 'NET-027::CTA::003' : 'NET-027::CTA::004');
        const result = outcome === 'accept' ? 'NET-006' : 'NET-007';
        await screen(owner, result);
        const decided = host.inspectOwnerLink();
        const copies = host.inspect().copies;
        expect(decided.links).toEqual(link.links);
        await click(owner, result + '::CTA::001');
        await screen(owner, 'NET-027');
        await expect(atlasControl(owner, 'NET-027::CTA::003')).toHaveCount(0);
        await expect(atlasControl(owner, 'NET-027::CTA::004')).toHaveCount(0);
        await click(owner, outcome === 'accept' ? 'NET-027::CTA::001' : 'NET-027::CTA::002');
        await screen(owner, result);
        if (outcome === 'accept') {
          expect(copies).toMatchObject([
            { campaign_character_id: claim.campaign_character_id, lifecycle_state: 'ACTIVE' },
          ]);
          expect(decided.controllers).toMatchObject([
            { campaign_character_id: claim.campaign_character_id, owner_device_id: host.deviceId },
          ]);
          await click(owner, 'NET-006::CTA::003');
          await expect(atlasControl(owner, 'NET-006::CTA::004')).toBeEnabled(timeout);
          await host.restart();
          await owner.reload();
          await expect(atlasControl(owner, 'NET-006::CTA::004')).toBeEnabled(timeout);
          await assertPlayerPrivacy(owner, wire.frames, forbidden);
          await click(owner, 'NET-006::CTA::005');
          await click(master, 'PLY-030::CTA::001');
          await screen(master, 'NET-016');
          const seatId = wireText(decided.controllers[0] as JsonObject, 'local_controller_seat_id');
          const transfer = async (action: 'NET-016::CTA::006' | 'PLY-028::CTA::003') => {
            await master
              .getByRole('combobox', { name: 'Место для передачи', exact: true })
              .selectOption(seatId);
            await click(master, action);
            await screen(owner, 'PLY-030');
            await click(owner, 'PLY-030::CTA::001');
          };
          // The time change invalidates Ready. A new curtain must address the
          // admitted seat, without replaying either of the two prior answers.
          await field(master, 'День календаря').fill('2');
          await field(master, 'Час').fill('21');
          await field(master, 'Минута').fill('7');
          await click(master, 'NET-016::CTA::004');
          await expect(
            master.getByText('Устройство ' + host.deviceId + ': не готово.', { exact: false }),
          ).toBeVisible(timeout);
          await transfer('NET-016::CTA::006');
          await screen(owner, 'NET-006');
          await click(owner, 'NET-006::CTA::003');
          await expect(atlasControl(owner, 'NET-006::CTA::004')).toBeEnabled(timeout);
          await click(owner, 'NET-006::CTA::005');
          await click(master, 'PLY-030::CTA::001');
          await click(master, 'NET-016::CTA::002');
          await screen(master, 'GM-001');
          await click(master, 'GM-001::CTA::012');
          await click(master, 'PLY-027::CTA::004');
          await transfer('PLY-028::CTA::003');
          await screen(owner, 'PLY-001');
          await expect(owner.getByRole('region', { name: 'Мирная сцена персонажа' })).toContainText(
            'День 2, 21:07',
          );
          await assertPlayerPrivacy(owner, wire.frames, forbidden);
          await click(owner, 'PLY-001::CTA::015');
          await click(owner, 'PLY-027::CTA::004');
          await click(owner, 'PLY-028::CTA::002');
          await click(master, 'PLY-030::CTA::001');
          await screen(master, 'GM-001');
          expect(wire.commands).toHaveLength(1);
        } else {
          expect(decided.controllers).toEqual([]);
          await click(owner, 'NET-007::CTA::004');
          await returnToMaster('NET-017');
        }
        expect(host.inspectOwnerLink()).toEqual(decided);
        expect(host.inspect().copies).toEqual(copies);
      }
    }
    await assertPlayerPrivacy(owner, wire.frames, forbidden);
    expect(await owner.evaluate('Promise.all([indexedDB.databases(), caches.keys()])')).toEqual([
      [],
      [],
    ]);
    expect(host.inspectOwnerBinding()).toEqual(ownerBaseline);
    expect(author.inspectOwnerBinding().originalsSha256).toBe(original);
    expect(host.inspectGmImport().candidates).toEqual([record]);
    expect(host.inspect().requests).toEqual([]);
    if (outcome === 'accept') {
      // The master is still the acknowledged recipient of the shared installation.
      // Neither the final scene nor the next campaign belongs to the old player.
      const beforeFinish = wire.frames.length;
      const secret = 'Network-test-master-secret';
      await click(master, 'GM-001::CTA::001');
      await click(master, 'GM-002::CTA::004');
      await field(master, 'Пароль мастера').fill(secret);
      await click(master, 'CMP-013::CTA::002');
      await screen(master, 'CMP-012');
      expect(host.inspect().copies).toMatchObject([{ lifecycle_state: 'ARCHIVED' }]);
      await owner.reload();
      await screen(owner, 'APP-003');
      await expect(networkForm(owner, 'PLY-001')).toHaveCount(0);
      await master.reload();
      await screen(master, 'CMP-012');
      await click(master, 'CMP-012::CTA::002');
      await screen(master, 'APP-011');
      await host.restart();
      const archiveWire = await loseFirstExportReply(master, masterFrames);
      // The route records every server frame on subsequent connections, including
      // the lost result. A second listener could count a single reply twice.
      recordingViaRoute = true;
      await master.reload();
      await screen(master, 'APP-011');
      const archiveChoice = master.getByRole('combobox', { name: 'Архив кампании', exact: true });
      const summary = master.getByRole('region', { name: 'Сведения об архиве', exact: true });
      const immutable = host.archiveFingerprints();
      await expect(archiveChoice).toHaveValue('');
      await expect(archiveChoice.locator('option')).toHaveCount(2);
      const firstArchive = await archiveChoice.locator('option').nth(1).getAttribute('value');
      if (!firstArchive) throw new Error('No finished archive for the acknowledged GM');
      await archiveChoice.selectOption(firstArchive);
      await click(master, 'APP-011::CTA::008');
      await screen(master, 'CMP-012');
      await expect(summary).toContainText(firstArchive);
      await expect(summary).toContainText('1 из 1');
      // The released GM still owns this installation. The former controller
      // must not see the archive or its download on the adjacent physical tab.
      const copyId = host.inspect().copies[0]?.['campaign_character_id'];
      if (typeof copyId !== 'string') throw new Error('Missing archived import');
      await master
        .getByRole('combobox', { name: 'Копия персонажа', exact: true })
        .selectOption(copyId);
      await click(master, 'CMP-012::CTA::001');
      await screen(master, 'APP-010');
      const archiveDownloads: Download[] = [];
      master.on('download', (file) => archiveDownloads.push(file));
      await master
        .getByRole('button', { name: 'Экспортировать версионированный файл', exact: true })
        .click();
      await expect.poll(() => archiveWire.committed()?.commandId, timeout).toBeTruthy();
      // This GM holds a shared seat. Its automatic RESUME can remove the
      // reconnect button as soon as the new host starts listening.
      const previousPid = host.pid;
      await host.restart(async () => {
        await expect(button(master, 'Переподключиться')).toBeVisible(timeout);
        await expect(networkForm(master, 'APP-010')).toHaveCount(0);
        expect(archiveDownloads).toHaveLength(0);
      });
      expect(host.pid).not.toBe(previousPid);
      await screen(master, 'APP-010');
      await expect.poll(() => archiveDownloads.length, timeout).toBe(1);
      expect(archiveWire.resumes.at(-1)).toEqual([archiveWire.committed()!.commandId]);
      expect(archiveWire.replays).toEqual([archiveWire.committed()]);
      expect(archiveWire.commands).toHaveLength(1);
      const exportPath = await archiveDownloads[0]!.path();
      if (!exportPath) throw new Error('Missing archived import download');
      const exportedBytes = await readFile(exportPath);
      const exported = JSON.parse(exportedBytes.toString('utf8')) as JsonObject;
      expect(exported).toMatchObject({
        sourceUuid: copyId,
        sourceKind: 'COMPLETED_CAMPAIGN_COPY',
        ownerContext: 'GM_ARCHIVE_EXPORT',
        mechanicsSnapshot: { kind: 'COMPLETED_CAMPAIGN_COPY' },
      });
      if (archive) {
        expect(exported['sourceUuid']).not.toBe(file['sourceUuid']);
        expect(exported['mechanicsSnapshot']).toMatchObject({
          kind: 'COMPLETED_CAMPAIGN_COPY',
          final: { moneyReview: { status: 'FINAL', amountOrNull: 0 } },
        });
        expect((exported['mechanicsSnapshot'] as JsonObject)['creation']).toEqual(
          (file['mechanicsSnapshot'] as JsonObject)['creation'],
        );
        const training = (document: JsonObject) => {
          const snapshot = document['mechanicsSnapshot'] as JsonObject;
          const core = (snapshot['final'] as JsonObject)['core'] as JsonObject;
          return core['trainingSlotLedger'];
        };
        expect(training(file)).toHaveProperty('maxPermanentWisdom');
        expect(training(exported)).toEqual(training(file));

        // A fresh third campaign must verify both Finish steps without querying the
        // first GM's browser or granting a seat. Keep the original databases for
        // the final byte comparisons, but release both now idle Chrome contexts.
        await archive.playerPage.context().close();
        await source.context().close();
        archive.verifyUnchanged();
        const next = await createNetworkBrowserProcess(0);
        const cleanup = [() => next.close()];
        let nextFailure: unknown;
        try {
          expect(new Set([author.deviceId, host.deviceId, next.deviceId]).size).toBe(3);
          const nextContext = await browser.newContext();
          cleanup.unshift(() => nextContext.close());
          const recipient = await nextContext.newPage();
          recipient.setDefaultTimeout(next.operationTimeoutMs);
          const frames: string[] = [];
          recipient.on('websocket', (socket) => {
            if (new URL(socket.url()).pathname === '/state')
              socket.on('framereceived', ({ payload }) => frames.push(String(payload)));
          });
          await createNetworkCampaign(recipient, next.baseURL);
          for (const key of [
            'CMP-006::CTA::001',
            'CMP-007::CTA::004',
            'GM-001::CTA::001',
            'GM-002::CTA::006',
          ])
            await click(recipient, key);
          await upload(recipient, 'second-finish.json', exportedBytes);
          await click(recipient, 'CHR-044::CTA::001');
          await click(recipient, 'CHR-045::CTA::004');
          await expect(field(recipient, 'Идентификатор кандидата')).toBeVisible(timeout);
          const candidate = next.inspectGmImport().candidates[0]!;
          expect(candidate.sourceUuid).toBe(copyId);
          expect(candidate.fileSha256).toBe(
            createHash('sha256').update(exportedBytes).digest('hex'),
          );
          await expect(field(recipient, 'Идентификатор кандидата')).toHaveValue(
            candidate.candidateId,
          );
          await expect(field(recipient, 'Идентификатор хоста')).toHaveValue(next.deviceId);
          await expect(field(recipient, 'Отпечаток хоста')).toHaveValue(
            next.publicHostIdentity().keyFingerprintSha256,
          );
          const keeper = master.getByRole('region', { name: 'Подтверждение источника' });
          await button(master, 'Обновить квитанции').click();
          await expect(keeper.getByLabel('Идентификатор источника')).toHaveValue(
            host.deviceId,
            timeout,
          );
          const sourceFingerprint = keeper.getByLabel('Отпечаток источника');
          await expect(sourceFingerprint).toHaveValue(
            host.publicHostIdentity().keyFingerprintSha256,
          );
          const selected = archiveWire.committed()!;
          const receipts = keeper.getByLabel('Квитанция экспорта');
          await receipts.selectOption(selected.commandId);
          await expect(receipts.locator('option:checked')).toContainText(selected.receiptId);
          await expect(keeper.getByText(candidate.fileSha256, { exact: true })).toBeVisible(
            timeout,
          );
          await field(recipient, 'Идентификатор источника').fill(host.deviceId);
          await field(recipient, 'Отпечаток источника').fill(await sourceFingerprint.inputValue());
          await field(recipient, 'Я сверил обе установки и отпечатки ключей').check();
          await click(recipient, 'CHR-045::CTA::008');
          await expect(
            recipient.getByText(/Ожидается подтверждение хранителя архива/u),
          ).toBeVisible(timeout);
          await field(master, 'Адрес хоста').fill(next.baseURL);
          await field(master, 'Отпечаток хоста').fill(
            await field(recipient, 'Отпечаток хоста').inputValue(),
          );
          await field(master, 'Кандидат').fill(candidate.candidateId);
          await button(master, 'Запросить сведения о проверке').click();
          await expect(keeper.getByText(next.deviceId, { exact: true })).toBeVisible(timeout);
          const challengeId = await keeper
            .getByText('Подписанный запрос', { exact: true })
            .locator('+ dd')
            .innerText();
          const pending = next.inspectOwnerLink();
          expect(pending.events).toHaveLength(1);
          expect(pending.links).toMatchObject([
            { status: 'WAITING', candidate_id: candidate.candidateId },
          ]);
          const mark = masterFrames.length;
          await field(master, 'Я сверил обе установки и разрешаю проверку этой версии').check();
          await button(master, 'Подтвердить историю экспорта').click();
          const confirmation = keeper.getByText(/История подтверждена\. Квитанция/u);
          await expect(confirmation).toBeVisible(timeout);
          const verified = recipient.getByText(/История создания подтверждена/u);
          await expect(verified).toBeVisible(timeout);
          const results = masterFrames
            .slice(mark)
            .map((raw) => JSON.parse(raw) as JsonObject)
            .filter((frame) => frame['messageType'] === 'command.result');
          expect(results).toMatchObject([
            {
              receipt: {
                result: {
                  stage: 'IMPORT_SOURCE_CONFIRMED',
                  exportReceiptId: selected.receiptId,
                  challengeId,
                },
              },
            },
          ]);
          await expect(confirmation).toContainText(
            wireText(results[0]!['receipt'] as JsonObject, 'receiptId'),
          );
          const signed = next.inspectOwnerLink();
          expect(signed.events).toEqual([
            ...pending.events,
            { command_id: expect.any(String), revision: 2 },
          ]);
          expect(signed.controllers).toEqual([]);
          expect(signed.offers).toEqual([]);
          await recipient.reload();
          await expect(verified).toBeVisible(timeout);
          expect(next.inspectOwnerLink()).toEqual(signed);
          expect(next.inspectGmImport().candidates).toEqual([candidate]);
          expect(next.inspect().copies).toEqual([]);
          expect(host.archiveFingerprints()).toEqual(immutable);
          await assertSurfacePrivacy(master, masterFrames.slice(mark), privateEvidence);
          await assertSurfacePrivacy(recipient, frames, [
            ...privateEvidence,
            ...archive.privateMarkers,
            firstArchive,
          ]);
        } catch (error) {
          nextFailure = error;
          throw error;
        } finally {
          await disposeNetworkResources(cleanup, nextFailure);
        }
      }
      await click(master, 'APP-010::CTA::003');
      await expect(summary).toContainText(firstArchive);
      expect(archiveDownloads).toHaveLength(1);
      await owner.reload();
      await screen(owner, 'APP-003');
      await assertPlayerPrivacy(owner, wire.frames.slice(beforeFinish), [
        ...forbidden,
        firstArchive,
        'GM_ARCHIVE_EXPORT',
        exported['checksum'] as string,
      ]);
      await click(master, 'CMP-012::CTA::002');
      await screen(master, 'APP-011');
      expect(host.archiveFingerprints()).toEqual(immutable);
      await click(master, 'APP-011::CTA::001');
      await screen(master, 'APP-001');
      await expect(atlasControl(master, 'APP-001::CTA::001')).toHaveCount(0);
      await click(master, 'APP-001::CTA::002');
      await click(master, 'APP-011::CTA::006');
      await screen(master, 'CMP-001');
      await master.reload();
      await screen(master, 'CMP-001');
      await click(master, 'CMP-001::CTA::002');
      await screen(master, 'APP-011');
      const newSecret = 'Separate-campaign-secret';
      await createNetworkCampaignFromMenu(master, host.baseURL, newSecret);
      await master.reload();
      await screen(master, 'CMP-006');
      const live = host.inspect().campaigns.filter((row) => row['lifecycle_state'] === 'PAUSED');
      expect(live).toHaveLength(1);
      const secondCampaignId = live[0]?.['campaign_id'];
      if (typeof secondCampaignId !== 'string') throw new Error('Missing second campaign');
      await expect(networkForm(master, 'PLY-029')).toHaveCount(0);
      expect(host.inspectOwnerBinding()).toEqual(ownerBaseline);
      // This campaign has never taken over the shared seat. Its native GM can
      // still finish, recover the confirmation without a listener and return.
      for (const action of [
        'CMP-006::CTA::001',
        'CMP-007::CTA::004',
        'GM-001::CTA::001',
        'GM-002::CTA::004',
      ])
        await click(master, action);
      await field(master, 'Пароль мастера').fill(newSecret);
      await click(master, 'CMP-013::CTA::002');
      await screen(master, 'CMP-012');
      await host.restart();
      await master.reload();
      await screen(master, 'CMP-012');
      await click(master, 'CMP-012::CTA::002');
      await screen(master, 'APP-011');
      await master.reload();
      await screen(master, 'APP-011');
      // The released native GM can browse the earlier seat's archive only after
      // the new signed menu has been confirmed on this installation.
      const afterSecond = host.archiveFingerprints();
      await expect(archiveChoice.locator('option')).toHaveCount(3);
      const secondArchive = await archiveChoice.locator('option').nth(1).getAttribute('value');
      if (!secondArchive || secondArchive === firstArchive)
        throw new Error('Incorrect archive order');
      await archiveChoice.selectOption(secondArchive);
      await click(master, 'APP-011::CTA::003');
      await screen(master, 'CMP-012');
      await expect(summary).toContainText(secondArchive);
      await archiveChoice.selectOption(firstArchive);
      await click(master, 'CMP-012::CTA::003');
      await expect(summary).toContainText(firstArchive);
      await click(master, 'CMP-012::CTA::002');
      await screen(master, 'APP-011');
      expect(host.archiveFingerprints()).toEqual(afterSecond);
      await click(master, 'APP-011::CTA::001');
      await screen(master, 'APP-001');
      await expect(atlasControl(master, 'APP-001::CTA::001')).toHaveCount(0);
      await click(master, 'APP-001::CTA::002');
      await screen(master, 'APP-011');
      await owner.reload();
      await screen(owner, 'APP-003');
      await assertPlayerPrivacy(owner, wire.frames.slice(beforeFinish), [
        ...forbidden,
        firstArchive,
        secondArchive,
        ...privateSheet,
        newSecret,
        'CMP-013',
        'CMP-012',
        'APP-011',
        'CMP-006',
      ]);
      expect(masterFrames.join('')).not.toContain(secret);
      expect(masterFrames.join('')).not.toContain(newSecret);

      // The earlier seat release is still valid. It cannot replace a damaged
      // later visit when the native GM tries to switch back to that archive.
      await expect(atlasControl(master, 'APP-011::CTA::006')).toBeEnabled(timeout);
      await archiveChoice.selectOption(secondArchive);
      await click(master, 'APP-011::CTA::003');
      await screen(master, 'CMP-012');
      await expect(summary).toContainText(secondArchive);
      await archiveChoice.selectOption(firstArchive);
      const mark = masterFrames.length;
      host.damageArchiveCheckpoint(secondCampaignId);
      const damaged = host.archiveFingerprints();
      await click(master, 'CMP-012::CTA::003');
      await expect(master.locator('[data-client-state="host-refusal"]')).toContainText(
        'Не удалось подтвердить права мастера или целостность архива',
      );
      await expect(summary).toHaveCount(0);
      await expect(archiveChoice).toHaveCount(0);
      const replies = masterFrames.slice(mark);
      expect(replies.map((frame) => JSON.parse(frame) as JsonObject)).toContainEqual(
        expect.objectContaining({
          messageType: 'protocol.refusal',
          refusal: { code: 'UNRECOGNIZED', path: '$.hostSeatContext', value: null },
        }),
      );
      await assertPlayerPrivacy(master, replies, [firstArchive, secondArchive, secondCampaignId]);
      expect(host.archiveFingerprints()).toEqual(damaged);
    }
    archive?.verifyUnchanged();
    expect([...gmErrors, ...ownerErrors, ...wire.failures]).toEqual([]);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await disposeNetworkResources(resources, failure);
  }
}

test('Host-local imported owner reads the GM rejection once and returns without receiving a seat', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await localImportScenario(browser, 'gm-reject');
});

test('Host-local imported owner recovers a lost CLAIM receipt, checks the diff and returns the admitted lobby to the GM', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  await localImportScenario(browser, 'accept');
});

test('QA-IMPORT-ARCHIVE host-local recovers the claim and admits a finished copy on a shared installation', async ({
  browser,
}) => {
  test.setTimeout(1_200_000);
  await localImportScenario(browser, 'accept', true);
});

test('Host-local imported owner can cancel interrupted delivery, then DECLINE a fresh offer without opening a player library', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await localImportScenario(browser, 'decline');
});

test('Host-local imported owner recovers a lost ACK, declines admission and returns the private result to the initiating GM through PLY-030', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  await localImportScenario(browser, 'decline-admission');
});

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

async function assertSurfacePrivacy(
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
      `private data on browser surface ${index}`,
    ).toBe(false);
  }
}

async function assertPlayerPrivacy(
  page: Page,
  frames: readonly string[],
  forbidden: readonly string[],
) {
  await assertSurfacePrivacy(page, frames, forbidden);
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
    // A concurrent refresh on the resumed GM tab can precede this navigation response.
    await expect(networkForm(masterPage, 'GM-002')).toBeVisible({ timeout: 10_000 });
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
