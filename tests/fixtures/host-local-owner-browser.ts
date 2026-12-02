import { expect, type Page } from '@playwright/test';
import { atlasControl, createNetworkCampaign, networkForm } from './network-admission-browser.js';
import type { createHostLocalBrowserScenario } from './network-application-e2e.js';

type Host = Awaited<ReturnType<typeof createHostLocalBrowserScenario>>['host'];
const click = (page: Page, key: string) => atlasControl(page, key).click();
const profileLabel = 'Игрок у окна';
export async function manage(master: Page, host: Host) {
  await createNetworkCampaign(master, host.baseURL);
  for (const key of ['CMP-006::CTA::001', 'CMP-007::CTA::003', 'CMP-008::CTA::001'])
    await click(master, key);
  await expect(atlasControl(master, 'CMP-009::CTA::005')).toBeVisible();
}

export async function createProfile(master: Page, host: Host) {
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

export async function selectOriginals(selector: Page, sourceIds: readonly string[]) {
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

export async function deferAndReturn(master: Page, target: Page) {
  await click(target, 'PLY-030::CTA::005');
  await click(master, 'PLY-030::CTA::006');
  await expect(networkForm(master, 'CMP-009')).toBeVisible();
}

export async function submitBoundOwner(
  master: Page,
  participant: Page,
  names: readonly string[],
  host: Host,
) {
  const previous = host.inspect().requests.map((row) => row['request_id']);
  for (const name of names) await participant.getByRole('checkbox', { name, exact: true }).check();
  for (const key of [
    'APP-004::CTA::002',
    'APP-003::CTA::009',
    'NET-003::CTA::001',
    'NET-004::CTA::002',
  ])
    await click(participant, key);
  await click(master, 'PLY-030::CTA::001');
  await expect(networkForm(master, 'NET-017')).toBeVisible({ timeout: host.operationTimeoutMs });
  const added = host.inspect().requests.filter((row) => !previous.includes(row['request_id']));
  expect(added).toHaveLength(1);
  const id = added[0]!['request_id'];
  if (typeof id !== 'string') throw Error('Missing submitted owner request');
  return id;
}
