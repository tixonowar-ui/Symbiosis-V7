import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import {
  createCampaignDraft,
  createLocalGmContext,
  ensureLocalGmProfile,
  commitCampaignCreation,
  commitCampaignDraftUpdate,
  readCampaignDraft,
  navigateCampaignDraft,
  type RedactedCampaignDraftRequest,
} from './campaign-creation.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import { assertReplicaContent, buildReplicaContent } from './campaign-replica-content.js';
import { replicaFact } from './campaign-replica-facts.js';
import { openPersistenceDatabase } from './database.js';
import { bootstrapDeviceIdentity } from './device-identity.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { loadCampaignCheckpoint } from './store.js';
import { initializeReplicaStorage } from './replica-storage-witness.js';

const cover = {
  kind: 'local-file',
  mediaType: 'image/png',
  bytesBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]).toString(
    'base64',
  ),
} as const;

function birth(db: Database.Database) {
  const ownerDeviceId = bootstrapDeviceIdentity(db);
  initializeNetworkInstallation(db);
  expect(initializeReplicaStorage(db, { kind: 'MEMORY' })).not.toBeNull();
  const allow = () => undefined;
  const masterProfileId = randomUUID();
  const scope = { gmLocalContextId: randomUUID(), campaignDraftId: randomUUID() };
  const campaignId = randomUUID();
  ensureLocalGmProfile(db, { ownerDeviceId, masterProfileId }, allow);
  createLocalGmContext(
    db,
    { ownerDeviceId, masterProfileId, gmLocalContextId: scope.gmLocalContextId },
    allow,
  );
  createCampaignDraft(db, { ...scope, expectedRevisions: s.zero() }, allow);
  const current = () => readCampaignDraft(db, scope.gmLocalContextId, scope.campaignDraftId);
  const steps = [
    ['METADATA', { title: 'Witness', description: null, art: cover }, 'CMP-002'],
    [
      'HOST',
      {
        activePlayerCapacity: 1,
        hostAddress: '127.0.0.1',
        hostPort: 31770,
        networkInterface: 'loopback',
      },
      'CMP-003',
    ],
    ['SECRET', { secretProvided: true }, 'CMP-004'],
    ['MODE', { defaultFutureRollMode: 'AUTO' }, 'CMP-005'],
  ] as const;
  for (const [variant, values, targetFormId] of steps) {
    const before = current();
    const request = {
      messageType: 'campaign.draft.replace',
      protocolVersion: 3,
      draftUpdateId: randomUUID(),
      expectedDraftRevision: before.draftRevision,
      expectedRevisions: s.vectorOf(before),
      scope: { ...scope, sourceFormId: before.formId },
      variant,
      values,
    } as RedactedCampaignDraftRequest;
    commitCampaignDraftUpdate(
      db,
      {
        request,
        ...(variant === 'SECRET'
          ? {
              secretUpdate: {
                kind: 'REPLACE' as const,
                preparedVerifier: { verifier: 'private-verifier-value', salt: 'closed-salt' },
              },
            }
          : {}),
      },
      allow,
    );
    const after = current();
    navigateCampaignDraft(
      db,
      {
        ...scope,
        sourceFormId: after.formId,
        targetFormId,
        expectedDraftRevision: after.draftRevision,
        expectedRevisions: s.vectorOf(after),
      },
      allow,
    );
  }
  const draft = current();
  const creation = commitCampaignCreation(
    db,
    {
      request: {
        messageType: 'command.request',
        protocolVersion: 1,
        commandId: randomUUID(),
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CAMPAIGN-CREATE',
        role: 'gm',
        expectedRevisions: s.vectorOf(draft),
        payload: {
          ...scope,
          stage: 'CAMPAIGN_CREATE',
          sourceFormId: 'CMP-005',
          draftRevision: draft.draftRevision,
          preflightLeaseId: randomUUID(),
        },
      },
      campaignId,
      receiptId: randomUUID(),
      createdAt: '2026-12-27T00:00:00.000Z',
      qrPayload: 'http://127.0.0.1:31770/?campaignId=' + campaignId,
      baselineVersion: 'fixture',
    },
    allow,
  );
  return { campaignId, creation };
}

describe('campaign-scoped replica evidence', () => {
  it('round-trips an actual CREATE after the source closes and rejects missing or substituted evidence', () => {
    const db = openPersistenceDatabase(':memory:');
    const capture = () => {
      try {
        const { campaignId, creation } = birth(db);
        return db
          .transaction(() => {
            const checkpoint = loadCampaignCheckpoint(db, campaignId);
            const { frontier } = verifiedCheckpointVersions(db, checkpoint);
            const content = buildReplicaContent(db, campaignId, 1, frontier);
            return { campaignId, creation, content, frontier, checkpoint };
          })
          .deferred();
      } finally {
        db.close();
      }
    };
    const { campaignId, creation, content, frontier, checkpoint } = capture();
    const canonical = s.canonical(content);
    expect(canonical).toContain(creation.receipt.receiptId);
    expect(canonical).not.toMatch(
      /private-verifier-value|closed-salt|verifier_json|verifierSha256|privateKey/iu,
    );
    const decoded: unknown = JSON.parse(canonical);
    assertReplicaContent(decoded, campaignId, 1, frontier, checkpoint);
    const withCover = (art: unknown) => {
      const snapshot = s.object(JSON.parse(checkpoint.snapshotJson) as unknown);
      const campaign = s.object(snapshot['campaign']);
      const payload = s.parseCanonicalObject(s.text(campaign['payloadJson']));
      const payloadJson = s.canonical({
        ...payload,
        metadata: { ...s.object(payload['metadata']), art },
      });
      return {
        ...checkpoint,
        snapshotJson: JSON.stringify({ ...snapshot, campaign: { ...campaign, payloadJson } }),
      };
    };
    for (const bad of [
      { ...cover, mediaType: 'image/jpeg' },
      { ...cover, bytesBase64: cover.bytesBase64 + '\n' },
      { ...cover, privateKey: 'private' },
    ])
      expect(() =>
        assertReplicaContent(decoded, campaignId, 1, frontier, withCover(bad)),
      ).toThrow();
    const { entries } = decoded;
    const owner = entries.find((e) => e.family === 'campaign_private_owner')!;
    const wrong = (candidate: unknown) =>
      expect(() => assertReplicaContent(candidate, campaignId, 1, frontier)).toThrow();
    wrong({ ...decoded, entries: entries.filter((e) => e !== owner) });
    wrong({ ...decoded, entries: [...entries, owner] });
    wrong({
      ...decoded,
      entries: entries.map((e) =>
        e === owner ? { ...e, fact: { ownerDeviceId: randomUUID() } } : e,
      ),
    });
    const changed = frontier.map(
      ([name, hashes]) =>
        [name, name === 'campaign_draft_update' ? hashes.slice(1) : hashes] as const,
    );
    expect(() => assertReplicaContent(decoded, campaignId, 1, changed)).toThrow();
    expect(() => assertReplicaContent(decoded, campaignId, 2, frontier)).toThrow();
    expect(() => assertReplicaContent(decoded, randomUUID(), 1, frontier)).toThrow();
  });

  it('attests the password transition and its receipt without transferring verifiers or the local client journal', () => {
    const request = {
      workflowCommandId: 'UI-CMD-MASTER-PASSWORD-CHANGE',
      commandId: randomUUID(),
      campaignId: randomUUID(),
      expectedCampaignRevision: 1,
    };
    const receipt = {
      commandId: request.commandId,
      receiptId: randomUUID(),
      campaignId: request.campaignId,
      workflowCommandId: request.workflowCommandId,
      committedAt: '2026-12-27T00:00:00.000Z',
      campaignRevision: 2,
      campaignStatus: 'PAUSED',
      pauseReasonOrNull: null,
      settingsRevision: 1,
      checkpointId: randomUUID(),
    };
    const common = {
      request,
      receipt,
      previousEventSha256OrNull: null,
      beforeCheckpointSha256: s.sha('before'),
      afterCheckpointSha256: s.sha('after'),
    };
    const original = {
      ...common,
      clientRequestJsonOrNull: 'private-client',
      passwordTransitionOrNull: {
        beforeVerifier: { secret: 'before' },
        afterVerifier: { secret: 'after' },
      },
    };
    const fact = replicaFact('campaign_lifecycle_event', {}, original);
    expect(fact).toEqual(common);
    expect(
      replicaFact(
        'campaign_lifecycle_event',
        {},
        {
          ...original,
          receipt: {
            ...receipt,
            afterVerifier: { secret: 'closed' },
            clientRequestJson: 'private',
          },
        },
      ),
    ).toEqual(common);
    expect(() =>
      replicaFact(
        'campaign_lifecycle_event',
        {},
        {
          ...original,
          receipt: { ...receipt, pauseReasonOrNull: { afterVerifier: 'private' } },
        },
      ),
    ).toThrow();
    expect(() =>
      replicaFact(
        'campaign_lifecycle_event',
        {},
        {
          ...original,
          request: { ...request, newMasterPassword: 'not-portable' },
        },
      ),
    ).toThrow();
  });

  it('projects only the candidate descriptor and proof outcome, never the document or installation witness', () => {
    const descriptor = {
      sourceUuid: randomUUID(),
      sourceSnapshotId: randomUUID(),
      finalSnapshotVersion: 1,
      metadataRevision: 0,
      sourceChecksum: s.sha('snapshot'),
      exportChecksum: s.sha('document'),
      exportBytesSha256: s.sha('file'),
      baselineVersion: 'baseline',
    };
    const common = {
      masterAuthorityRevision: 0,
      previousSha256: null,
      committedAt: '2026-12-27T00:00:00.000Z',
      expectedRevisions: null,
      requestSha256: s.sha('request'),
    };
    const identifiers = {
      challengeId: randomUUID(),
      candidateId: randomUUID(),
      campaignId: randomUUID(),
      sourceKind: 'LOCAL_FINAL',
    };
    const challenge = replicaFact(
      'gm_import_link_event',
      {},
      {
        ...common,
        action: {
          kind: 'CHALLENGE',
          challenge: {
            ...identifiers,
            host: { privateKey: 'private' },
            descriptor: { ...descriptor, documentText: 'private', canonicalWitnessText: 'private' },
          },
        },
      },
    );
    expect(challenge).toEqual({
      ...common,
      action: { kind: 'CHALLENGE', challenge: { ...identifiers, descriptor } },
    });
    const confirmation = { challengeId: identifiers.challengeId, commandId: randomUUID() };
    const proof = replicaFact(
      'gm_import_link_event',
      {},
      {
        ...common,
        action: {
          kind: 'PROOF',
          proof: {
            ...confirmation,
            canonicalWitnessText: 'private',
            signatureBase64: 'private',
            sourceIdentity: { ownerDeviceId: randomUUID() },
          },
        },
      },
    );
    expect(proof).toEqual({ ...common, action: { kind: 'PROOF', confirmation } });
  });
});
