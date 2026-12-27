import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { directories, paired } from '../../tests/fixtures/replica-sites.js';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import { createNpcHostSupport } from '../host/npc-application.js';
import { loadNpcArtCatalog } from '../host/npc-art.js';
import { loadNpcAuthoringSourceCatalog } from '../host/npc-catalog.js';
import { readNpcCalendarContextInTransaction } from './campaign-admission-decision.js';
import {
  createCampaignDraft,
  createLocalGmContext,
  ensureLocalGmProfile,
  commitCampaignCreation,
  commitCampaignDraftUpdate,
  readCampaignDraft,
  readCampaignCreationCursor,
  navigateCampaignDraft,
  type RedactedCampaignDraftRequest,
} from './campaign-creation.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import { assertReplicaContent, buildReplicaContent } from './campaign-replica-content.js';
import { replicaFact } from './campaign-replica-facts.js';
import { readVerifiedReplicaSource } from './campaign-replica-history.js';
import { createReplicaReport } from './campaign-replica-receiver.js';
import { openPersistenceDatabase } from './database.js';
import { bootstrapDeviceIdentity } from './device-identity.js';
import {
  commitGmRequestReviewNavigation,
  readGmRequestReviewSource,
} from './network-device-request.js';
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
  const gmScope = { campaignId, gmLocalContextId: scope.gmLocalContextId, ownerDeviceId };
  return { campaignId, creation, gmScope };
}

function confirmedPair(root?: string) {
  const pair = paired(root);
  const { decide } = pair.propose();
  pair.exchange('OFFER');
  decide('ACCEPT');
  pair.exchange('STORE');
  pair.exchange('CONFIRMED');
  return pair;
}

describe('campaign-scoped replica evidence', () => {
  it.each(['exchange', 'write'] as const)(
    'fences damage beyond the last obligation on the next %s before another STORE',
    (first) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-unsent-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      const retained = p.prior();
      expect(retained).toHaveLength(1);
      p.time();
      const original = p.source().versions[1]!.contentJson;
      const db = p.host.db;
      const replace = db.prepare(
        'UPDATE campaign_replica_source SET content_json=? WHERE version_index=2',
      );
      expect(replace.run('{}').changes).toBe(1);
      const damaged = db.serialize();
      if (first === 'exchange') {
        expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'host' } } });
      } else {
        expect(p.time).toThrow();
        expect(db.serialize().equals(damaged)).toBe(true);
      }
      replace.run(original);
      p.reopen();
      expect(p.time).toThrow();
      expect(p.host.db.prepare('SELECT * FROM campaign_checkpoint_version').all()).toHaveLength(2);
      expect(p.host.db.prepare('SELECT * FROM campaign_lobby_event').all()).toHaveLength(1);
      expect(p.prior()).toEqual(retained);
    },
  );

  it('distinguishes a missing unsent row from damaged bytes beyond the gap', () => {
    const p = confirmedPair();
    p.time();
    p.time();
    const db = p.host.db;
    db.exec('DELETE FROM campaign_replica_source WHERE version_index=2');
    const before = db.serialize();
    p.exchange('UNVERIFIED');
    expect(p.time).toThrow();
    expect(db.serialize().equals(before)).toBe(true);
    db.exec("UPDATE campaign_replica_source SET content_json='{}' WHERE version_index=3");
    p.exchange('DIVERGENT');
  });

  it('rolls back writes by the compatibility check on source and final report reads', () => {
    const p = confirmedPair();
    const host = p.host.db;
    const peer = p.local.db;
    const beforeHost = host.serialize();
    const beforePeer = peer.serialize();
    const mutateSource = () => {
      host.exec("UPDATE campaign_replica_source SET content_json='{}'");
      return true;
    };
    expect(() =>
      readVerifiedReplicaSource(host, { ...p.server, acceptBaseline: mutateSource }),
    ).toThrow();
    expect(host.serialize().equals(beforeHost)).toBe(true);
    let reads = 0;
    const acceptBaseline = (baseline: string) => {
      if (++reads === 2) peer.exec("UPDATE replica_retained_version SET version_json='{}'");
      return p.client.acceptBaseline(baseline);
    };
    expect(() =>
      createReplicaReport(peer, { ...p.client, acceptBaseline }, randomUUID(), null),
    ).toThrow();
    expect(reads).toBe(2);
    expect(peer.serialize().equals(beforePeer)).toBe(true);
    p.exchange('CONFIRMED');
  });

  it('links NPC_SOURCE to CREATE before the first NPC commit', async () => {
    const catalog = await loadNpcAuthoringSourceCatalog(process.cwd());
    const art = await loadNpcArtCatalog(process.cwd());
    const db = openPersistenceDatabase(':memory:');
    try {
      const { campaignId, gmScope } = birth(db);
      const allow = () => undefined;
      const source = () => readGmRequestReviewSource(db, gmScope, allow);
      for (const actionKey of [
        'CMP-006::CTA::001',
        'CMP-007::CTA::004',
        'GM-001::CTA::004',
      ] as const) {
        const cursor = readCampaignCreationCursor(db, gmScope.gmLocalContextId);
        commitGmRequestReviewNavigation(
          db,
          gmScope,
          {
            messageType: 'navigation.form-action',
            protocolVersion: 2,
            navigationRequestId: randomUUID(),
            sourceFormId: cursor.formId,
            actionKey,
            expectedProjectionRevision:
              source().viewOrNull?.projectionRevision ?? cursor.revisions.projectionRevision,
          },
          allow,
          allow,
        );
      }
      const noAdmission = (): never => {
        throw new Error('No admission candidate in the NPC campaign');
      };
      const support = createNpcHostSupport(db, catalog, art, () =>
        readNpcCalendarContextInTransaction(db, gmScope, allow, {
          verifyInitial: noAdmission,
          reduce: noAdmission,
          buildProposal: noAdmission,
        }),
      );
      const operationId = randomUUID();
      const app = support.connect(
        gmScope,
        source,
        (checkpoint, closure) => {
          expect(closure.calendarContext?.checkpoint).toEqual(checkpoint);
        },
        allow,
      );
      app.navigation({
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        sourceFormId: 'NPC-001',
        actionKey: 'NPC-001::CTA::001',
        navigationRequestId: operationId,
        expectedProjectionRevision: source().viewOrNull!.projectionRevision,
      });
      const { checkpoint, frontier, versionIndex, content } = db
        .transaction(() => {
          const checkpoint = loadCampaignCheckpoint(db, campaignId);
          const { frontier, link } = verifiedCheckpointVersions(db, checkpoint);
          const versionIndex = link!.versionIndex;
          const content = buildReplicaContent(db, campaignId, versionIndex, frontier);
          return { checkpoint, frontier, versionIndex, content };
        })
        .deferred();
      const operation = content.entries.find((e) => e.family === 'npc_operation')!;
      const mirror = content.entries.find(
        (e) => e.family === 'gm_request_queue_event' && e.fields['kind'] === 'NPC_SOURCE',
      )!;
      const mutation = s.object(mirror.fact?.['mutation']);
      const cause = s.object(mutation['cause']);
      expect(cause).toEqual({ operationId, recordSha256: operation.fields['record_sha256'] });
      const { family, fields, sourceHash } = mirror;
      for (const change of [
        { recordSha256: s.sha('other operation') },
        { operationId: randomUUID() },
      ]) {
        const fact = { ...mirror.fact, mutation: { ...mutation, cause: { ...cause, ...change } } };
        const body = { family, fields, sourceHash, fact };
        const factHash = s.sha(s.canonical({ campaignId, versionIndex, ...body }));
        const entries = content.entries.map((e) => (e === mirror ? { ...body, factHash } : e));
        const changed = { ...content, entries };
        expect(() =>
          assertReplicaContent(changed, campaignId, versionIndex, frontier, checkpoint),
        ).toThrow();
      }
    } finally {
      db.close();
    }
  });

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
