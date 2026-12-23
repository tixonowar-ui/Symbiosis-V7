import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { JsonObject } from '../../src/shared/wire-protocol.js';
import {
  CAMPAIGN_FINISH,
  campaignArchiveConfirmationValue,
} from '../../src/shared/campaign-finish.js';
import { loadNetworkApplicationConfig } from '../../src/host/network-application-config.js';
import { initializeNetworkInstallation } from '../../src/host/network-installation.js';
import { connectCampaignPeerChannel } from '../../src/host/campaign-peer-channel.js';
import { parseCampaignLanAddress } from '../../src/host/campaign-lan-address.js';
import {
  encodeDeviceAdmissionPeerCommand,
  type DeviceAdmissionPeerCommand,
} from '../../src/host/device-admission-peer-commands.js';
import { decodeDeviceAdmissionPeerResponse } from '../../src/host/device-admission-peer-response.js';
import { prepareOwnedFinalAdmissionCandidate } from '../../src/host/device-admission-candidate.js';
import { commitCreationFinalization } from '../../src/host/creation-finalization.js';
import { loadCreationWizardCheckpoint } from '../../src/host/creation-set-decide.js';
import {
  loadLocalCharacterExportBaseline,
  canonicalPostSaveJson,
  postSaveSha256,
} from '../../src/host/local-character-export.js';
import { loadDeviceId } from '../../src/persistence/index.js';
import {
  createCreationFinalizationSetup,
  creationFinalSaveRequest,
  creationPropertySummaryRequest,
} from '../fixtures/creation-finalization-stage.js';
import {
  atlasControl,
  createNetworkCampaign,
  createNetworkCampaignFromMenu,
  networkForm,
} from '../fixtures/network-admission-browser.js';
import { createHostLocalBrowserScenario } from '../fixtures/network-application-e2e.js';

test.use({ channel: 'chrome' });
type Master = Awaited<ReturnType<typeof createHostLocalBrowserScenario>>['host'];
const secret = 'Network-test-master-secret';
const secondSecret = 'Separate-campaign-secret';
const wrong = 'campaign-finish-wrong-password';
const finishAction = 'CMP-013::CTA::002';
const password = (page: Page) => page.getByLabel('Пароль мастера', { exact: true });

// Keep a real authenticated transfer between BEGIN and the first body frame.
// A paused JS click alone would leave the server's pending count at zero.
async function admissionPeer(host: Master, campaignId: string) {
  const config = await loadNetworkApplicationConfig(process.cwd());
  const owner = await createCreationFinalizationSetup({
    prefix: 'finish-owner',
    raceChoice: 'FREE',
    diceInputMode: 'AUTO',
  });
  const database = owner.setup.database,
    catalog = owner.setup.catalog;
  try {
    const summary = commitCreationFinalization(
      database,
      creationPropertySummaryRequest(owner.current, randomUUID()),
      randomUUID(),
      owner.dependencies,
    );
    const final = commitCreationFinalization(
      database,
      creationFinalSaveRequest(summary, randomUUID()),
      randomUUID(),
      owner.dependencies,
    );
    const material = initializeNetworkInstallation(database);
    const candidate = prepareOwnedFinalAdmissionCandidate(
      {
        database,
        baseline: await loadLocalCharacterExportBaseline(process.cwd()),
        symbiontCatalog: catalog,
        loadCheckpoint: (id) =>
          loadCreationWizardCheckpoint(database, id, catalog.skillStage, catalog),
        resumeForm: (c) => c.nextStageEnvelope.formId,
      },
      loadDeviceId(database),
      final.localCharacter.localCharacterId,
      { maxWitnessBytes: config.transfer.maxWitnessBytes },
    );
    const options = {
      target: parseCampaignLanAddress(host.baseURL),
      campaignId,
      deviceMaterial: material,
      limits: config.channel,
    };
    const discovery = await connectCampaignPeerChannel({
      ...options,
      hostTrust: { kind: 'FIRST_EXPLICIT_CONNECT' },
    });
    const identity = discovery.hostIdentity;
    discovery.close();
    expect(identity).toMatchObject(host.publicHostIdentity());
    const peer = await connectCampaignPeerChannel({
      ...options,
      hostTrust: { kind: 'PINNED', identity },
    });
    try {
      expect(peer.deviceIdentity.ownerDeviceId).not.toBe(host.deviceId);
      const { maxSubmitBodyBytes, maxWitnessBytes, maxChunkBytes } = config.transfer;
      const call = async (command: DeviceAdmissionPeerCommand) =>
        decodeDeviceAdmissionPeerResponse(
          await peer.call(
            encodeDeviceAdmissionPeerCommand(command, {
              maxSubmitBodyBytes,
              maxWitnessBytes,
              maxChunkBytes,
            }),
          ),
        );
      const reply = await call({
        schemaVersion: 1,
        operation: 'CONNECTION_OPEN',
        commandId: randomUUID(),
        attemptId: randomUUID(),
        campaignCheckpointSha256: peer.campaign.checkpointSha256,
      });
      if (reply.outcome !== 'ACK' || reply.receipt.operation !== 'OPEN')
        throw new Error('Authenticated peer did not open a technical session');
      const session = reply.receipt.session;
      const batch = {
        schemaVersion: 2,
        localControllerSeatId: randomUUID(),
        requestId: randomUUID(),
        technicalSessionId: session.technicalSessionId,
        connectionRevision: session.connectionRevision,
        campaignProof: session.campaignProof,
        candidates: [candidate],
      };
      const body = canonicalPostSaveJson({
        ...batch,
        batchSha256: postSaveSha256(canonicalPostSaveJson(batch)),
      });
      return {
        close: () => peer.close(),
        async begin() {
          const pending = await call({
            schemaVersion: 1,
            operation: 'DEVICE_REQUEST_BEGIN',
            commandId: randomUUID(),
            requestId: batch.requestId,
            technicalSessionId: batch.technicalSessionId,
            connectionRevision: batch.connectionRevision,
            campaignCheckpointSha256: batch.campaignProof.checkpointSha256,
            candidates: [
              {
                descriptor: candidate.descriptor,
                witnessSha256: candidate.witnessSha256,
                witnessByteLength: candidate.byteLength,
              },
            ],
            submitBodySha256: postSaveSha256(body),
            submitBodyByteLength: Buffer.byteLength(body, 'utf8'),
          });
          expect(pending.outcome).toBe('TRANSFER_READY');
        },
      };
    } catch (error) {
      peer.close();
      throw error;
    }
  } finally {
    database.close();
  }
}

async function observeFinish(page: Page, loseCommit: boolean) {
  let committed: JsonObject | undefined;
  let created: JsonObject | undefined;
  const views: JsonObject[] = [];
  const replays: JsonObject[] = [],
    requests: string[] = [],
    refusals: string[] = [],
    resumes: string[][] = [];
  let secretLeak = false;
  const containsSecret = (message: string) =>
    [secret, wrong, secondSecret].some((value) => message.includes(value));
  function commandId(frame: JsonObject) {
    const id = frame['commandId'];
    if (typeof id !== 'string' || !id) throw new Error('Missing command ID on Finish frame');
    return id;
  }
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  await page.routeWebSocket('**/state', (route) => {
    const server = route.connectToServer();
    let cut = false;
    route.onMessage((message) => {
      const frame = JSON.parse(String(message)) as JsonObject;
      if (frame['workflowCommandId'] === CAMPAIGN_FINISH) requests.push(commandId(frame));
      if (frame['messageType'] === 'campaign.local-context.resume') {
        resumes.push(frame['unacknowledgedCommandIds'] as string[]);
        if (containsSecret(String(message))) secretLeak = true;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (cut) return;
      const frame = JSON.parse(String(message)) as JsonObject;
      if (containsSecret(String(message))) secretLeak = true;
      if (frame['messageType'] === 'projection.snapshot') {
        const base = (frame['presentation'] as JsonObject)['base'] as JsonObject;
        const payload = base['roleFilteredPayload'] as JsonObject;
        views.push({
          role: frame['projectionRole'] ?? null,
          formId: base['formId'] ?? null,
          hostDeviceId: payload['hostDeviceId'] ?? null,
          gmLocalContextId: payload['gmLocalContextId'] ?? null,
          masterAuthorityRevision: payload['masterAuthorityRevision'] ?? null,
          campaignDraftId: payload['campaignDraftId'] ?? null,
          campaignId: payload['campaignId'] ?? null,
          creationReceiptId: payload['creationReceiptId'] ?? null,
          creationCommandId: payload['creationCommandId'] ?? null,
          archive: base['formId'] === 'CMP-012' ? payload : null,
        });
      }
      if (frame['messageType'] === 'command.refusal') refusals.push(commandId(frame));
      const receipt = frame['receipt'] as JsonObject | undefined;
      if (
        receipt &&
        frame['messageType'] === 'command.result' &&
        (receipt['result'] as JsonObject)['stage'] === 'CAMPAIGN_CREATE'
      )
        created = receipt;
      if (
        receipt &&
        (frame['messageType'] === 'command.result' || frame['messageType'] === 'command.replay') &&
        (receipt['result'] as JsonObject)['formId'] === 'CMP-012'
      ) {
        if (frame['messageType'] === 'command.replay') replays.push(receipt);
        if (frame['messageType'] === 'command.result') {
          committed = receipt;
          if (loseCommit) {
            cut = true;
            return;
          }
        }
      }
      route.send(message);
    });
  });
  return {
    views,
    requests,
    refusals,
    resumes,
    replays,
    errors,
    created: () => created,
    committed: () => committed,
    secretLeak: () => secretLeak,
  };
}

async function openFinish(page: Page) {
  for (const action of [
    'CMP-006::CTA::001',
    'CMP-007::CTA::004',
    'GM-001::CTA::001',
    'GM-002::CTA::004',
  ])
    await atlasControl(page, action).click();
  await expect(password(page)).toBeVisible();
}

async function recoverAfterArchiveExit(
  browser: Browser,
  destination: 'APP-011' | 'CMP-001' | 'CMP-006' | 'CMP-012',
) {
  test.setTimeout(180_000);
  const scenario = await createHostLocalBrowserScenario(browser, 0);
  const { host, master } = scenario;
  const timeout = host.operationTimeoutMs;
  let failure: unknown;
  try {
    const wire = await observeFinish(master, true);
    await createNetworkCampaign(master, host.baseURL);
    await openFinish(master);
    const opening = master.waitForEvent('popup', { timeout });
    await master.evaluate("void window.open('about:blank', '_blank')");
    const sibling = await opening;
    const observer = await observeFinish(sibling, false);
    await sibling.goto(host.baseURL);
    await expect(atlasControl(sibling, finishAction)).toBeEnabled({ timeout });
    await password(master).fill(secret);
    await atlasControl(master, finishAction).click();
    await expect.poll(wire.committed, { timeout }).toBeDefined();
    const receipt = wire.committed()!;
    const result = campaignArchiveConfirmationValue(receipt['result']);
    await expect(networkForm(sibling, 'CMP-012')).toContainText(result.archiveId, { timeout });
    const archived = host.inspect();
    await atlasControl(sibling, 'CMP-012::CTA::002').click();
    await expect(networkForm(sibling, 'APP-011')).toBeVisible({ timeout });
    const hasSecondCampaign = destination === 'CMP-006' || destination === 'CMP-012';
    if (destination === 'CMP-001') {
      await atlasControl(sibling, 'APP-011::CTA::006').click();
      await expect(networkForm(sibling, destination)).toBeVisible({ timeout });
    } else if (hasSecondCampaign) {
      await createNetworkCampaignFromMenu(sibling, host.baseURL, secondSecret);
    }
    const entry = observer.views.at(-1);
    expect(entry).toMatchObject({
      role: 'gm',
      formId: hasSecondCampaign ? 'CMP-006' : destination,
      hostDeviceId: host.deviceId,
      gmLocalContextId: result.contextId,
      masterAuthorityRevision: result.masterAuthorityRevision,
    });
    if (destination === 'CMP-001') expect(entry?.['campaignDraftId']).toMatch(/.+/u);
    let second: ReturnType<typeof campaignArchiveConfirmationValue> | undefined;
    if (destination === 'CMP-012') {
      await openFinish(sibling);
      await password(sibling).fill(secondSecret);
      await atlasControl(sibling, finishAction).click();
      await expect(networkForm(sibling, 'CMP-012')).toBeVisible({ timeout });
      const completed = observer.committed();
      if (!completed) throw new Error('Missing second campaign Finish receipt');
      second = campaignArchiveConfirmationValue(completed['result']);
      expect(second).toMatchObject({
        campaignId: entry?.['campaignId'],
        contextId: result.contextId,
        masterAuthorityRevision: result.masterAuthorityRevision,
        receiptId: completed['receiptId'],
        commandId: completed['commandId'],
      });
      const ids = [result, second].flatMap((a) => [
        a.campaignId,
        a.archiveId,
        a.checkpointId,
        a.commandId,
        a.receiptId,
      ]);
      expect(new Set(ids).size).toBe(ids.length);
      await expect(networkForm(sibling, 'CMP-012')).toContainText(second.archiveId);
    }
    const current = observer.views.at(-1);
    if (second) expect(current).toMatchObject({ role: 'gm', formId: 'CMP-012', archive: second });
    const before = hasSecondCampaign ? host.inspect() : archived;
    if (hasSecondCampaign) {
      const creation = observer.created();
      if (!creation) throw new Error('Missing second campaign CREATE receipt');
      const created = creation['result'] as JsonObject;
      expect(created['campaignId']).not.toBe(result.campaignId);
      expect(entry).toMatchObject({
        campaignId: created['campaignId'],
        creationCommandId: creation['commandId'],
        creationReceiptId: created['creationReceiptId'],
      });
      expect(before.campaigns).toMatchObject([
        { campaign_id: result.campaignId, lifecycle_state: 'IMMUTABLE_ARCHIVE' },
        {
          campaign_id: created['campaignId'],
          lifecycle_state: second ? 'IMMUTABLE_ARCHIVE' : 'PAUSED',
        },
      ]);
      if (second) {
        expect(before.checkpoints).toHaveLength(2);
        for (const archive of [result, second]) {
          const row = before.checkpoints.find((r) => r['campaign_id'] === archive.campaignId);
          const bytes = row?.['snapshot_json'];
          if (typeof bytes !== 'string') throw new Error('Missing archived checkpoint');
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(
            archive.finalCheckpointHash,
          );
        }
      }
      for (const table of ['campaigns', 'checkpoints', 'copies'] as const)
        expect(before[table].filter((row) => row['campaign_id'] === result.campaignId)).toEqual(
          archived[table],
        );
    }
    await expect(networkForm(master, 'CMP-012')).toHaveCount(0);
    await expect(networkForm(master, 'APP-011')).toHaveCount(0);
    await expect(networkForm(master, 'CMP-001')).toHaveCount(0);
    await expect(networkForm(master, 'CMP-006')).toHaveCount(0);
    const boundary = wire.views.length;
    const resumeBoundary = wire.resumes.length;
    const pid = host.pid;
    await host.restart();
    expect(host.pid).not.toBe(pid);
    await master.getByRole('button', { name: 'Переподключиться', exact: true }).click({ timeout });
    await expect(networkForm(master, destination)).toBeVisible({ timeout });
    const action = {
      'APP-011': 'APP-011::CTA::006',
      'CMP-001': 'CMP-001::CTA::002',
      'CMP-006': 'CMP-006::CTA::001',
      'CMP-012': 'CMP-012::CTA::002',
    }[destination];
    await expect(atlasControl(master, action)).toBeEnabled({ timeout });
    if (second) {
      const screen = networkForm(master, 'CMP-012');
      for (const value of [
        second.campaignId,
        second.archiveId,
        second.receiptId,
        second.checkpointId,
        second.finalCheckpointHash,
      ])
        await expect(screen).toContainText(value);
      await expect(screen).not.toContainText(result.archiveId);
      await expect(screen.locator('[data-atlas-action-key]')).toHaveCount(1);
    }
    // The issuing tab must receive only the sibling's current GM view, even on the wire.
    // B is independently resumed without A's command before its controls are enabled.
    expect(wire.views.slice(boundary)).toEqual(hasSecondCampaign ? [current, current] : [current]);
    if (hasSecondCampaign)
      expect(wire.resumes.slice(resumeBoundary)).toEqual([[result.commandId], []]);
    expect(wire.requests).toEqual([result.commandId]);
    expect(wire.resumes).toContainEqual([result.commandId]);
    expect(wire.replays).toEqual([receipt]);
    expect(observer.requests).toEqual(second ? [second.commandId] : []);
    expect(observer.replays).toEqual([]);
    expect(observer.refusals).toEqual([]);
    expect(wire.secretLeak() || observer.secretLeak()).toBe(false);
    expect([...wire.errors, ...observer.errors, ...wire.refusals]).toEqual([]);
    const after = host.inspect();
    expect(after.checkpoints).toEqual(before.checkpoints);
    expect(after.campaigns).toEqual(before.campaigns);
    expect(after.copies).toEqual(before.copies);
  } catch (error) {
    failure = error;
  } finally {
    await scenario.close(failure);
  }
}

test('GM recovers the exact Finish receipt after a second tab left the archive before restart', async ({
  browser,
}) => {
  await recoverAfterArchiveExit(browser, 'APP-011');
});

test('GM recovers the exact Finish receipt after a second tab opened a campaign draft before restart', async ({
  browser,
}) => {
  await recoverAfterArchiveExit(browser, 'CMP-001');
});

test('GM recovers the first Finish receipt after a second tab created another campaign before restart', async ({
  browser,
}) => {
  await recoverAfterArchiveExit(browser, 'CMP-006');
});

test('GM recovers the first Finish receipt after a second tab finished another campaign before restart', async ({
  browser,
}) => {
  await recoverAfterArchiveExit(browser, 'CMP-012');
});

test('GM blocks Finish during an admission transfer and recovers one immutable archive after a lost reply and host restart', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const scenario = await createHostLocalBrowserScenario(browser, 0);
  const { host, master } = scenario;
  const timeout = host.operationTimeoutMs;
  let failure: unknown;
  try {
    const wire = await observeFinish(master, true);
    await createNetworkCampaign(master, host.baseURL);
    const initial = host.inspect();
    const campaignId = initial.campaigns[0]?.['campaign_id'];
    if (typeof campaignId !== 'string') throw new Error('Campaign was not persisted');
    await atlasControl(master, 'CMP-006::CTA::001').click();
    await atlasControl(master, 'CMP-007::CTA::004').click();
    await atlasControl(master, 'GM-001::CTA::001').click();
    await atlasControl(master, 'GM-002::CTA::004').click();
    await expect(password(master)).toBeVisible();
    await password(master).fill(wrong);
    await atlasControl(master, 'CMP-013::CTA::003').click();
    await expect(networkForm(master, 'GM-001')).toBeVisible();
    expect(wire.requests).toEqual([]);

    const peer = await admissionPeer(host, campaignId);
    try {
      await atlasControl(master, 'GM-001::CTA::001').click();
      await atlasControl(master, 'GM-002::CTA::004').click();
      await expect(password(master)).toHaveValue('');
      await master.reload();
      await expect(atlasControl(master, finishAction)).toBeEnabled({ timeout });
      await password(master).fill(wrong);
      await peer.begin();
      await expect(networkForm(master, 'CMP-013')).toContainText('Завершение пока недоступно', {
        timeout,
      });
      await expect(atlasControl(master, finishAction)).toHaveCount(0);
      await expect(password(master)).toHaveCount(0);
      expect(wire.requests).toEqual([]);
      expect(host.inspect().checkpoints).toEqual(initial.checkpoints);
    } finally {
      peer.close();
    }
    await expect(atlasControl(master, finishAction)).toBeEnabled({ timeout });
    await expect(password(master)).toHaveValue('');
    await password(master).fill(wrong);
    await atlasControl(master, finishAction).click();
    await expect(networkForm(master, 'CMP-013')).toContainText('Кампания не завершена', {
      timeout,
    });
    await expect(password(master)).toHaveValue('');
    expect(wire.requests).toHaveLength(1);
    expect(wire.refusals).toEqual(wire.requests);
    expect(host.inspect().checkpoints).toEqual(initial.checkpoints);

    const popup = master.waitForEvent('popup', { timeout });
    await master.evaluate("void window.open('about:blank', '_blank')");
    const second = await popup;
    const observer = await observeFinish(second, false);
    await second.goto(host.baseURL);
    await expect(atlasControl(second, finishAction)).toBeEnabled({ timeout });
    const preview = await networkForm(master, 'CMP-013').locator('code').innerText();
    expect(preview).toMatch(/^[a-f0-9]{64}$/u);
    await password(master).fill(secret);
    await atlasControl(master, finishAction).click();
    await expect.poll(wire.committed, { timeout }).toBeDefined();
    const receipt = wire.committed()!;
    const result = campaignArchiveConfirmationValue(receipt['result']);
    expect(result).toMatchObject({
      campaignId,
      finalCheckpointHash: preview,
      readOnly: true,
      receiptId: receipt['receiptId'],
    });
    expect(wire.requests).toHaveLength(2);
    expect(new Set(wire.requests).size).toBe(2);
    expect(wire.requests.at(-1)).toBe(result.commandId);
    const assertArchive = async (page: Page) => {
      const confirmed = networkForm(page, 'CMP-012');
      await expect(confirmed).toBeVisible({ timeout });
      for (const value of [
        campaignId,
        result.completedAt,
        result.archiveId,
        result.receiptId,
        result.checkpointId,
        preview,
      ])
        await expect(confirmed).toContainText(value);
      await expect(confirmed.locator('[data-atlas-action-key]')).toHaveCount(1);
      await expect(atlasControl(page, 'CMP-012::CTA::002')).toBeEnabled();
      await expect(networkForm(page, 'CMP-013')).toHaveCount(0);
      await expect(networkForm(page, 'GM-002')).toHaveCount(0);
      const cache = await page.evaluate(() =>
        JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
      );
      expect(cache.includes(secret) || cache.includes(wrong)).toBe(false);
    };
    await assertArchive(second);
    expect(observer.requests).toEqual([]);
    await expect(networkForm(master, 'CMP-012')).toHaveCount(0);
    const committed = host.inspect();
    expect(committed.campaigns).toMatchObject([
      { campaign_id: campaignId, lifecycle_state: 'IMMUTABLE_ARCHIVE' },
    ]);
    expect(committed.checkpoints).toHaveLength(1);
    const bytes = committed.checkpoints[0]?.['snapshot_json'];
    if (typeof bytes !== 'string') throw new Error('No final checkpoint');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(preview);
    expect(
      JSON.stringify(committed).includes(secret) || JSON.stringify(committed).includes(wrong),
    ).toBe(false);
    const pid = host.pid;
    await host.restart();
    expect(host.pid).not.toBe(pid);
    await master.getByRole('button', { name: 'Переподключиться', exact: true }).click({ timeout });
    await assertArchive(master);
    expect(wire.resumes).toContainEqual([result.commandId]);
    expect(wire.replays).toEqual([receipt]);
    expect(wire.requests).toHaveLength(2);
    await master.reload();
    await assertArchive(master);
    expect(wire.resumes.at(-1)).toEqual([]);
    await second.reload();
    await assertArchive(second);
    expect(observer.errors).toEqual([]);
    expect(wire.errors).toEqual([]);
    expect(wire.secretLeak() || observer.secretLeak()).toBe(false);
    expect(host.inspect().checkpoints).toEqual(committed.checkpoints);
    await atlasControl(master, 'CMP-012::CTA::002').click();
    await expect(networkForm(master, 'APP-011')).toBeVisible({ timeout });
    await expect(networkForm(second, 'APP-011')).toBeVisible({ timeout });
    expect(observer.requests).toEqual([]);
    expect(host.inspect().campaigns).toEqual(committed.campaigns);
  } catch (error) {
    failure = error;
  } finally {
    await scenario.close(failure);
  }
});
