import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  campaignCheckpointActions,
  campaignCheckpointHistoryValue,
  checkpointNavigationId,
  checkpointNavigationValue,
  type CampaignCheckpointHistoryView,
  type CampaignCheckpointVersion,
} from './campaign-checkpoint-history.js';

const first: CampaignCheckpointVersion = {
  versionIndex: 1,
  versionHash: 'a'.repeat(64),
  checkpointHash: 'b'.repeat(64),
  acceptedReceiptFrontierHash: 'c'.repeat(64),
  stateRevision: 1,
  projectionRevision: 1,
  actorVisibilityRevision: 1,
  completeness: 'COMPLETE',
  campaignStatus: 'PAUSED',
  timeState: 'UNSET',
};
const initial: CampaignCheckpointVersion = {
  ...first,
  versionIndex: 2,
  versionHash: 'd'.repeat(64),
  acceptedReceiptFrontierHash: 'e'.repeat(64),
  timeState: 'INITIAL_TIME',
  campaignTimestamp: 360,
  dayPhase: 'DAY',
};
const started: CampaignCheckpointVersion = {
  ...initial,
  versionIndex: 3,
  versionHash: 'f'.repeat(64),
  checkpointHash: '0'.repeat(64),
  acceptedReceiptFrontierHash: '1'.repeat(64),
  stateRevision: 2,
  projectionRevision: 2,
  actorVisibilityRevision: 2,
  campaignStatus: 'HOSTING',
  timeState: 'STARTED',
  clockMode: 'STOPPED',
};
const history: CampaignCheckpointHistoryView = {
  contextId: randomUUID(),
  campaignId: randomUUID(),
  hostDeviceId: randomUUID(),
  masterAuthorityRevision: 0,
  stateRevision: 8,
  projectionRevision: 12,
  actorVisibilityRevision: 5,
  formId: 'CMP-010',
  checkpointViewContext: 'GM_AUTHORIZED',
  checkpointInspection: '2'.repeat(64),
  visitRequestId: randomUUID(),
  readOnly: true,
  campaignStatus: 'PAUSED',
  timeState: 'UNSET',
  versions: [first, initial, started],
  selectedVersionOrNull: first,
  replicas: [],
};

describe('CMP-010 ordinary signed history', () => {
  it('distinguishes receipt boundaries at one root and retains the live cursor', () => {
    expect(campaignCheckpointHistoryValue(history)).toEqual(history);
    expect(campaignCheckpointActions(history)).toEqual(['CMP-010::CTA::001', 'CMP-010::CTA::005']);
    const active = campaignCheckpointHistoryValue({
      ...history,
      selectedVersionOrNull: started,
      campaignStatus: 'HOSTING',
      timeState: 'STARTED',
      campaignTimestamp: 360,
      dayPhase: 'DAY',
      clockMode: 'STOPPED',
    });
    expect(active.stateRevision).toBe(8);
    expect(active.selectedVersionOrNull?.stateRevision).toBe(2);
    const legacy = campaignCheckpointHistoryValue({
      ...history,
      versions: [],
      selectedVersionOrNull: null,
    });
    expect(campaignCheckpointActions(legacy)).toEqual(['CMP-010::CTA::001']);
  });

  it.each([
    { campaignTimestamp: 0 },
    { dayPhase: 'NIGHT' },
    { clockMode: 'STOPPED' },
    { timeState: 'INITIAL_TIME' },
    { campaignStatus: 'HOSTING' },
    { versions: [{ ...first, completeness: 'INCOMPLETE' }] },
    { versions: [first, { ...initial, clockMode: 'STOPPED' }] },
    { versions: [first, { ...initial, dayPhase: 'NIGHT' }] },
    { versions: [first, { ...initial, campaignTimestamp: -1 }] },
    { versions: [first, { ...initial, versionHash: first.versionHash }] },
    { versions: [first, { ...initial, versionIndex: 3 }] },
    { versions: [first, { ...initial, acceptedReceiptFrontierHash: 'A'.repeat(64) }] },
    { versions: [first, { ...initial, stateRevision: 0 }, started] },
    { versions: [first, { ...initial, projectionRevision: 3 }] },
    { versions: [first, { ...initial, actorVisibilityRevision: 2 }] },
    { versions: [first, { ...initial, stateRevision: 2 }] },
    { versions: [first, { ...initial, checkpointHash: '5'.repeat(64) }] },
    {
      versions: [
        first,
        { ...initial, acceptedReceiptFrontierHash: first.acceptedReceiptFrontierHash },
      ],
    },
    { versions: [first, initial, { ...first, versionIndex: 3, versionHash: '5'.repeat(64) }] },
    { versions: [first, initial, { ...started, campaignTimestamp: 361 }] },
    { versions: [first, { ...started, versionIndex: 2 }] },
    { versions: [first, { ...initial, checkpointHash: '0' }] },
    { versions: [first, { ...initial, privateOwner: 'foreign' }] },
    { versions: [first, initial, { ...started, clockMode: 'RUNNING' }] },
    {
      versions: [
        first,
        initial,
        started,
        { ...initial, versionIndex: 4, versionHash: '3'.repeat(64) },
      ],
    },
    { versions: [] },
    { selectedVersionOrNull: null },
    { selectedVersionOrNull: initial },
    { selectedVersionOrNull: { ...first, actorVisibilityRevision: 42 } },
    { readOnly: false },
    { checkpointViewContext: 'FROZEN_RECOVERY_READ_ONLY' },
    { checkpointInspection: '' },
    { replicas: [{ status: 'UNVERIFIED' }] },
    { diagnostics: 'not public' },
  ])('rejects unknown, partial or inconsistent evidence %#', (invalid) => {
    expect(() => campaignCheckpointHistoryValue({ ...history, ...invalid })).toThrow();
  });

  it('binds a pick and return to the exact visit and refuses ambiguous encodings', () => {
    const next = randomUUID();
    const id = checkpointNavigationId(history, next, initial.versionHash);
    expect(checkpointNavigationValue(id)).toEqual({
      requestId: next,
      contextId: history.contextId,
      campaignId: history.campaignId,
      checkpointInspection: history.checkpointInspection,
      visitRequestIdOrNull: history.visitRequestId,
      versionHashOrNull: initial.versionHash,
    });
    expect(
      checkpointNavigationValue(checkpointNavigationId(history, next)).versionHashOrNull,
    ).toBeNull();
    for (const invalid of [
      id + '/',
      id.replace('checkpoint/', 'export-copy/'),
      id.replace(history.visitRequestId, '-'),
      id.replace(next, history.visitRequestId),
      id.replace(initial.versionHash, 'not-a-hash'),
    ])
      expect(() => checkpointNavigationValue(invalid)).toThrow();
  });
});
