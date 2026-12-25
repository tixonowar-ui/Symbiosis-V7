import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  archiveNavigationId,
  archiveReadRequest,
  archiveSelection,
  campaignArchiveViewValue,
  requestedArchive,
  type CampaignArchiveView,
} from './campaign-archive.js';

describe('offline archive boundaries', () => {
  const first = {
    archiveId: randomUUID(),
    campaignId: randomUUID(),
    title: 'Campaign',
    completedAt: '2026-01-02T03:04:05.000Z',
    finalCheckpointHash: 'a'.repeat(64),
  };
  const second = {
    ...first,
    archiveId: randomUUID(),
    campaignId: randomUUID(),
    finalCheckpointHash: 'b'.repeat(64),
  };
  const view: CampaignArchiveView = {
    ...first,
    mode: 'BROWSE',
    formId: 'CMP-012',
    readOnly: true,
    masterAuthorityRevision: 0,
    hostDeviceId: randomUUID(),
    contextId: randomUUID(),
    archives: [first, second],
    campaignRevision: 5,
    archivedCopyCount: 2,
    totalCopyCount: 3,
    history: [
      { kind: 'PAUSE', campaignRevision: 1 },
      { kind: 'RESUME', campaignRevision: 4 },
    ],
    stateRevision: 0,
    projectionRevision: 12,
    actorVisibilityRevision: 0,
  };
  it('distinguishes equally named archives at the same instant and disallows write fields', () => {
    expect(campaignArchiveViewValue(view)).toEqual(view);
    for (const override of [
      { mode: 'FINISH' },
      { receiptId: randomUUID() },
      { readOnly: false },
      { contextId: first.archiveId },
      { archives: [] },
      { archives: [first, first] },
      { archives: [first, { ...second, campaignId: first.campaignId }] },
      { archives: [first, { ...second, password: 'private' }] },
      { archiveId: second.archiveId },
      { completedAt: second.completedAt.slice(0, -1) },
      { title: 'substitution' },
      { finalCheckpointHash: second.finalCheckpointHash },
      { archivedCopyCount: 4 },
      { history: [...view.history].reverse() },
      { history: [{ kind: 'RESUME', campaignRevision: 5 }] },
      { history: [{ kind: 'START', campaignRevision: 1 }] },
      { history: [{ kind: 'PASSWORD', campaignRevision: 1, verifier: 'secret' }] },
    ])
      expect(() => campaignArchiveViewValue({ ...view, ...override })).toThrow();
  });
  it('binds the navigation nonce and read to the presented visit and offered row', () => {
    const nav = archiveNavigationId('browse', second.archiveId, randomUUID());
    expect(archiveSelection(nav, 'browse', view.archives)).toEqual(second);
    for (const invalid of [
      nav + '/',
      nav.toUpperCase(),
      nav.replace('browse', 'browse-menu'),
      randomUUID(),
    ])
      expect(() => archiveSelection(invalid, 'browse', view.archives)).toThrow();
    expect(() => archiveSelection(nav, 'browse', [first])).toThrow();
    const m = archiveReadRequest(view, second.archiveId, randomUUID());
    expect(requestedArchive(view, m)).toBe(second.archiveId);
    for (const patch of [
      { contextId: randomUUID() },
      { sourceArchiveId: second.archiveId },
      { hostDeviceId: randomUUID() },
      { masterAuthorityRevision: 1 },
      { archiveId: randomUUID() },
      { localOwnerId: randomUUID() },
    ])
      expect(() =>
        requestedArchive(view, { ...m, parameters: { ...m.parameters, ...patch } }),
      ).toThrow();
    expect(() => requestedArchive(view, { ...m, role: 'player' })).toThrow();
    expect(() =>
      requestedArchive(view, { ...m, transition: { ...m.transition, trigger: 'other' } }),
    ).toThrow();
    expect(() =>
      requestedArchive(view, { ...m, knownRevisions: { ...m.knownRevisions, stateRevision: 1 } }),
    ).toThrow();
  });
});
