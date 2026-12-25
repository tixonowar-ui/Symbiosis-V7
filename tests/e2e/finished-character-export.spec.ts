import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page } from '@playwright/test';
import { validateGmImportBytes } from '../../src/host/gm-import-document.js';
import {
  canonicalPostSaveJson,
  loadLocalCharacterExportBaseline,
} from '../../src/host/local-character-export.js';
import { admissionMechanicalSheetValue } from '../../src/shared/campaign-admission-sheet.js';
import { campaignArchiveViewValue } from '../../src/shared/campaign-archive.js';
import type { PostSaveCommandResult } from '../../src/shared/local-character-post-save.js';
import type { CommandReceipt, JsonObject } from '../../src/shared/wire-protocol.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import { admitToPausedLobby, connectOrdinaryPlayer } from '../fixtures/local-seat-browser.js';
import {
  atlasControl,
  campaignPort,
  connectToCampaign,
  createNetworkCampaignFromMenu,
  networkForm,
  openFinishFromPanel,
  watchAdmissionWire,
} from '../fixtures/network-admission-browser.js';
import { createNetworkBrowserScenario } from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });

type ExportReceipt = CommandReceipt<PostSaveCommandResult>;

async function loseFirstExportReply(page: Page) {
  const commands: JsonObject[] = [];
  const resumes: string[][] = [];
  const projections: ProjectionSnapshotV2Message[] = [];
  const replays: ExportReceipt[] = [];
  let committed: ExportReceipt | undefined;
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    let interrupted = false;
    route.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as JsonObject;
      if (frame['workflowCommandId'] === 'UI-CMD-CHAR-EXPORT') commands.push(frame);
      if (frame['messageType'] === 'campaign.local-context.resume')
        resumes.push(frame['unacknowledgedCommandIds'] as string[]);
      server.send(raw);
    });
    server.onMessage((raw) => {
      if (interrupted) return;
      const frame = JSON.parse(String(raw)) as JsonObject;
      if (frame['messageType'] === 'projection.snapshot')
        projections.push(frame as unknown as ProjectionSnapshotV2Message);
      if (frame['messageType'] === 'command.result' || frame['messageType'] === 'command.replay') {
        const receipt = frame['receipt'] as unknown as ExportReceipt;
        if (receipt.result.variant === 'EXPORT') {
          if (frame['messageType'] === 'command.replay') replays.push(receipt);
          else if (!committed) {
            // SQLite committed before the browser lost the result and destination.
            committed = receipt;
            interrupted = true;
            return;
          }
        }
      }
      route.send(raw);
    });
  });
  return { commands, resumes, projections, replays, committed: () => committed };
}

async function storage(page: Page) {
  return page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
}

test('GM retrieves one finished copy export after a lost reply and offline restart', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const scenario = await createNetworkBrowserScenario(browser, 1);
  const { gm, player, masterPage: master, playerPage: owner } = scenario;
  const timeout = { timeout: gm.operationTimeoutMs };
  const secret = 'Offline-export-master-secret';
  const location = 'Лагерь у озера';
  const downloads: Download[] = [];
  const playerFrames: string[] = [];
  const errors: string[] = [];
  let failure: unknown;
  try {
    const originals = player.inspectOwnerBinding().originalsSha256;
    const gmLibrary = gm.inspectOwnerBinding().originalsSha256;
    expect(gm.deviceId).not.toBe(player.deviceId);
    for (const page of [master, owner]) {
      page.setDefaultTimeout(gm.operationTimeoutMs);
      page.on('pageerror', (error) => errors.push(error.name));
    }
    master.on('download', (file) => downloads.push(file));
    owner.on('websocket', (socket) => {
      if (new URL(socket.url()).pathname === '/state')
        socket.on('framereceived', ({ payload }) => playerFrames.push(String(payload)));
    });
    const review = watchAdmissionWire(master);
    const proposals = watchAdmissionWire(owner);
    const port = await campaignPort();
    const address = new URL(gm.baseURL);
    address.port = String(port);
    await master.goto(gm.baseURL);
    await atlasControl(master, 'APP-001::CTA::002').click();
    await createNetworkCampaignFromMenu(master, address.href, secret);
    await connectToCampaign(port);
    await connectOrdinaryPlayer(scenario, address.href);
    await admitToPausedLobby(scenario, [location], review, proposals);
    await expect(atlasControl(master, 'NET-016::CTA::001')).toBeEnabled(timeout);
    const active = gm.inspect().copies;
    const originalId = player.sourceIds[0]!;
    expect(active).toMatchObject([{ lifecycle_state: 'ACTIVE', source_uuid: originalId }]);
    const copyId = String(active[0]!['campaign_character_id']);
    expect(copyId).not.toBe(originalId);
    const copy = JSON.parse(String(active[0]!['payload_json'])) as JsonObject;
    const sheet = admissionMechanicalSheetValue(copy['sheet']);
    expect(sheet.moneyReview).toEqual({ status: 'FINAL', amountOrNull: 42 });
    await atlasControl(master, 'NET-016::CTA::001').click();
    await openFinishFromPanel(master);
    await master.getByLabel('Пароль мастера', { exact: true }).fill(secret);
    await atlasControl(master, 'CMP-013::CTA::002').click();
    await expect(networkForm(master, 'CMP-012')).toBeVisible(timeout);
    await expect(atlasControl(master, 'CMP-012::CTA::001')).toHaveCount(0);
    await atlasControl(master, 'CMP-012::CTA::002').click();
    await expect(atlasControl(master, 'APP-011::CTA::006')).toBeEnabled(timeout);
    await expect(connectToCampaign(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    const archived = gm.inspect();
    expect(archived.campaigns).toMatchObject([{ lifecycle_state: 'IMMUTABLE_ARCHIVE' }]);
    expect(archived.copies).toEqual([{ ...active[0], lifecycle_state: 'ARCHIVED' }]);
    const unchanged = gm.archiveFingerprints();
    expect(archived.checkpoints).toHaveLength(1);
    const checkpoint = String(archived.checkpoints[0]!['snapshot_json']);
    const hash = createHash('sha256').update(checkpoint).digest('hex');
    const sourceSnapshotId = 'sha256:' + hash;

    // Install the delivery fault on a fresh socket after admission has completed normally.
    const wire = await loseFirstExportReply(master);
    await master.reload();
    await expect(atlasControl(master, 'APP-011::CTA::006')).toBeEnabled(timeout);
    const archives = master.getByRole('combobox', { name: 'Архив кампании', exact: true });
    await archives.selectOption({ index: 1 });
    const archiveId = await archives.inputValue();
    await atlasControl(master, 'APP-011::CTA::008').click();
    const summary = master.getByRole('region', { name: 'Сведения об архиве', exact: true });
    await expect(summary).toContainText(hash, timeout);
    const browse = campaignArchiveViewValue(
      wire.projections.at(-1)!.presentation.base.roleFilteredPayload,
    );
    expect(browse).toMatchObject({
      archiveId,
      campaignId: copy['campaignId'],
      archivedCopyCount: 1,
    });
    const copies = master.getByRole('combobox', { name: 'Копия персонажа', exact: true });
    await expect(copies).toHaveValue('');
    await expect(atlasControl(master, 'CMP-012::CTA::001')).toHaveCount(0);
    await copies.selectOption(copyId);
    await atlasControl(master, 'CMP-012::CTA::001').click();
    const exportButton = master.getByRole('button', {
      name: 'Экспортировать версионированный файл',
      exact: true,
    });
    await expect(exportButton).toBeEnabled(timeout);
    const source = wire.projections.at(-1)!;
    const p = source.presentation.base.roleFilteredPayload;
    expect(source.projectionRole).toBe('gm');
    expect(source.presentation.base.formId).toBe('APP-010');
    expect([...source.presentation.base.availableActionKeys].sort()).toEqual([
      'APP-010::CTA::003',
      'APP-010::CTA::005',
    ]);
    expect(p).toMatchObject({
      ownerContext: 'GM_ARCHIVE_EXPORT',
      sourceKind: 'COMPLETED_CAMPAIGN_COPY',
      originFormId: 'CMP-012',
      returnFormId: 'CMP-012',
      masterAuthorityRevisionOrNull: browse.masterAuthorityRevision,
      activeLocalOwnerIdOrNull: null,
      sourceUuid: copyId,
      sourceSnapshotId,
    });
    const excluded = ['PLAYER_LOCAL', 'Создать вариант с новым UUID', originalId, location];
    for (const surface of [
      JSON.stringify(source),
      await master.content(),
      await master.locator('body').ariaSnapshot(),
    ])
      expect(excluded.some((marker) => surface.includes(marker))).toBe(false);
    await exportButton.click();
    await expect.poll(() => wire.committed()?.commandId, timeout).toBeTruthy();
    const receipt = wire.committed()!;
    expect(wire.commands).toMatchObject([{ role: 'gm', commandId: receipt.commandId }]);
    expect(receipt.result).toMatchObject({
      postSaveScopeId: p['postSaveScopeId'],
      sourceBindingHash: p['sourceBindingHash'],
      sourceEntityId: copyId,
      nextFormId: 'APP-010',
    });
    expect(downloads).toHaveLength(0);
    const pid = gm.pid;
    await gm.restart();
    expect(gm.pid).not.toBe(pid);
    const reconnect = master.getByRole('button', { name: 'Переподключиться', exact: true });
    await expect(reconnect).toBeVisible(timeout);
    await expect(networkForm(master, 'APP-010')).toHaveCount(0);
    await reconnect.click();
    await expect(exportButton).toBeEnabled(timeout);
    await expect.poll(() => downloads.length, timeout).toBe(1);
    expect(wire.resumes.at(-1)).toEqual([receipt.commandId]);
    expect(wire.replays).toEqual([receipt]);
    expect(wire.commands).toHaveLength(1);
    const restored = wire.projections.at(-1)!.presentation.base;
    expect(restored.formId).toBe('APP-010');
    expect(restored.roleFilteredPayload).toMatchObject({
      sourceUuid: copyId,
      sourceSnapshotId,
      checksum: p['checksum'],
      postSaveScopeId: p['postSaveScopeId'],
      sourceBindingHash: p['sourceBindingHash'],
    });

    const file = downloads[0]!;
    const path = testInfo.outputPath('finished-copy.json');
    await file.saveAs(path);
    const bytes = await readFile(path);
    const baseline = await loadLocalCharacterExportBaseline(process.cwd());
    const checked = validateGmImportBytes(bytes, baseline, (id) => player.sourceIds.includes(id));
    expect(checked.validationStatus).toBe('COMPATIBLE');
    if (checked.validationStatus !== 'COMPATIBLE') throw new Error('Rejected finished copy');
    expect(checked.fileText).toBe(canonicalPostSaveJson(checked.document) + '\n');
    expect(checked.document).toMatchObject({
      ownerContext: 'GM_ARCHIVE_EXPORT',
      sourceKind: 'COMPLETED_CAMPAIGN_COPY',
      sourceUuid: copyId,
      sourceSnapshotId,
      checksum: p['checksum'],
      provenance: { sourceUuid: copyId, sourceSnapshotId, sourceChecksum: hash },
    });
    expect(receipt.result.downloadOrNull).toEqual({
      fileName: file.suggestedFilename(),
      mediaType: 'application/json',
      contentText: checked.fileText,
      bytesSha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const mechanics = checked.document['mechanicsSnapshot'] as JsonObject;
    expect(mechanics['kind']).toBe('COMPLETED_CAMPAIGN_COPY');
    const {
      massReview,
      moneyReview,
      inventoryReview,
      groupAssignmentOrNull,
      locationAssignmentOrNull,
      ...core
    } = sheet;
    expect(groupAssignmentOrNull).not.toBeNull();
    expect(locationAssignmentOrNull?.location).toBe(location);
    expect(mechanics['final']).toEqual({
      core,
      massReview,
      moneyReview,
      inventoryReview: {
        status: 'FINAL',
        entries: inventoryReview.entries.map(
          ({ item, quantity, qualityLabel, weaponProfileOrNull, equipmentState }) => ({
            item,
            quantity,
            qualityLabel,
            weaponProfileOrNull,
            equipmentState,
          }),
        ),
      },
    });
    const internal = [secret, location, player.deviceId, gm.deviceId, originalId, archiveId];
    expect(internal.some((marker) => checked.fileText.includes(marker))).toBe(false);
    await atlasControl(master, 'APP-010::CTA::003').click();
    await expect(summary).toContainText(archiveId, timeout);
    await expect(summary).toContainText(hash);
    await expect(copies).toHaveValue('');
    await atlasControl(master, 'CMP-012::CTA::002').click();
    await expect(atlasControl(master, 'APP-011::CTA::006')).toBeEnabled(timeout);
    await expect(connectToCampaign(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(downloads).toHaveLength(1);
    expect(gm.archiveFingerprints()).toEqual(unchanged);
    expect(gm.inspectOwnerBinding().originalsSha256).toBe(gmLibrary);
    expect(player.inspectOwnerBinding().originalsSha256).toBe(originals);
    expect(playerFrames.length).toBeGreaterThan(0);
    const privateMarkers = [
      secret,
      archiveId,
      hash,
      checked.checksum,
      receipt.receiptId,
      'GM_ARCHIVE_EXPORT',
    ];
    for (const surface of [
      playerFrames.join('\n'),
      await owner.content(),
      await owner.locator('body').ariaSnapshot(),
      await storage(owner),
      await storage(master),
    ])
      expect(privateMarkers.some((marker) => surface.includes(marker))).toBe(false);
    expect(errors).toEqual([]);
  } catch (error) {
    failure = error;
  } finally {
    await scenario.close(failure);
  }
});
