import { createHash, randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionKey } from '@generated/types/atlas.js';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { directories, paired, sites, snapshot } from '../../tests/fixtures/replica-sites.js';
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
  type GmRequestReviewScope,
  type RedactedCampaignDraftRequest,
} from './campaign-creation.js';
import { campaignEvidenceRowHash } from './campaign-checkpoint-evidence.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import { commitCampaignFinish, readCampaignFinishPreview } from './campaign-finish.js';
import { commitCampaignLifecycleCommand, commitCampaignReconnect } from './campaign-lifecycle.js';
import {
  assertReplicaContent,
  buildReplicaContent,
  partialReplicaEvidence,
  readReplicaPart,
} from './campaign-replica-content.js';
import { replicaFact } from './campaign-replica-facts.js';
import {
  inspectPromisedReplica,
  inspectRetainedReplica,
  readVerifiedReplicaSource,
} from './campaign-replica-history.js';
import { assertReplicaWritable, readReplicaJournal } from './campaign-replica-journal.js';
import { storedReplicaParts } from './campaign-replica-parts.js';
import { createReplicaReport } from './campaign-replica-receiver.js';
import { openPersistenceDatabase } from './database.js';
import { bootstrapDeviceIdentity } from './device-identity.js';
import { createGmImportStore } from './gm-character-import.js';
import {
  commitGmRequestReviewNavigation,
  commitHostedNetworkCommand,
  readGmRequestReviewSource,
} from './network-device-request.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { loadCampaignCheckpoint } from './store.js';
import { replicaProgress, replicaPublicIdentity } from './campaign-replica-version.js';
import {
  assertNoReplicaFailure,
  initializeReplicaStorage,
  readReplicaStorageWitness,
} from './replica-storage-witness.js';

const cover = {
  kind: 'local-file',
  mediaType: 'image/png',
  bytesBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]).toString(
    'base64',
  ),
} as const;

function birth(db: Database.Database, art: typeof cover = cover) {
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
    ['METADATA', { title: 'Witness', description: null, art }, 'CMP-002'],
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

function confirmedPair(root?: string, openSettings = true) {
  const pair = paired(root, openSettings);
  const { decide } = pair.propose();
  pair.exchange('OFFER');
  decide('ACCEPT');
  pair.exchange('STORE');
  pair.exchange('CONFIRMED');
  return pair;
}

function navigateGm(p: ReturnType<typeof paired>, actionKey: ActionKey, id = randomUUID()) {
  const { db } = p.host;
  const { scope, validate: allow } = p.server;
  const cursor = readCampaignCreationCursor(db, scope.gmLocalContextId);
  return commitGmRequestReviewNavigation(
    db,
    scope,
    {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: id,
      sourceFormId: cursor.formId,
      actionKey,
      expectedProjectionRevision: cursor.revisions.projectionRevision,
    },
    allow,
    allow,
  ).current;
}

function changeCapacity(p: ReturnType<typeof paired>, newCapacity = 4) {
  const { db } = p.host;
  const { scope, rules, validate: allow } = p.server;
  const steps = ['NET-016::CTA::001', 'CMP-007::CTA::003', 'CMP-008::CTA::005'] as const;
  for (const actionKey of steps) navigateGm(p, actionKey);
  return commitCampaignLifecycleCommand(
    db,
    scope,
    {
      workflowCommandId: 'UI-CMD-CAMPAIGN-CAPACITY-SET',
      campaignId: p.campaignId,
      commandId: randomUUID(),
      expectedCampaignRevision: 0,
      newCapacity,
    },
    {
      receiptId: randomUUID(),
      checkpointId: randomUUID(),
      committedAt: '2026-12-27T02:00:00.000Z',
    },
    null,
    allow,
    rules,
    allow,
  ).receipt;
}

function disconnectAndRetry(p: ReturnType<typeof paired>) {
  const { db } = p.host;
  const { scope, principal, technicalSessionId, rules, validate: allow } = p.server;
  // OPEN alone does not put a device in the GM queue. As in the admission
  // store tests the candidate has already passed host-side FINAL verification.
  const requestId = randomUUID();
  const commandId = randomUUID();
  const witness = s.canonical({ id: randomUUID() });
  const body = {
    schemaVersion: 2 as const,
    requestId,
    technicalSessionId,
    localControllerSeatId: randomUUID(),
    connectionRevision: 0,
    campaignProof: p.sitesAndSession.receipt.session.campaignProof,
    candidates: [
      {
        descriptor: {
          sourceUuid: randomUUID(),
          sourceSnapshotId: randomUUID(),
          finalSnapshotVersion: 1,
          metadataRevision: 0,
          sourceChecksum: s.sha('snapshot'),
          exportChecksum: s.sha('export'),
          exportBytesSha256: s.sha('file'),
          baselineVersion: 'baseline',
        },
        exportDocument: { name: 'Verified fixture' },
        canonicalWitnessText: witness,
        witnessSha256: s.sha(witness),
        byteLength: Buffer.byteLength(witness),
      },
    ],
  };
  commitHostedNetworkCommand(
    db,
    principal,
    {
      operation: 'SUBMIT',
      commandId,
      receiptId: randomUUID(),
      requestId,
      technicalSessionId,
      expectedConnectionRevision: 0,
      batch: { ...body, batchSha256: s.sha(s.canonical(body)) },
      semanticBodyJson: s.canonical({ requestId, commandId, candidates: body.candidates }),
    },
    allow,
    allow,
  );
  navigateGm(p, 'CMP-006::CTA::001');
  navigateGm(p, 'CMP-007::CTA::003');
  navigateGm(p, 'CMP-008::CTA::007');
  const disconnectCommandId = randomUUID();
  commitCampaignLifecycleCommand(
    db,
    scope,
    {
      workflowCommandId: 'UI-CMD-CLIENT-DISCONNECT',
      commandId: disconnectCommandId,
      campaignId: p.campaignId,
      deviceId: p.local.ownerDeviceId,
      selectedControllerSeatOrNull: null,
      reason: 'Connection test',
      expectedCampaignRevision: 0,
    },
    {
      receiptId: randomUUID(),
      checkpointId: randomUUID(),
      committedAt: '2026-12-27T01:00:00.000Z',
    },
    null,
    allow,
    rules,
    allow,
  );
  const { receipt, replayed } = commitCampaignReconnect(
    db,
    scope,
    principal,
    { commandId: randomUUID(), disconnectCommandId },
    '2026-12-27T01:00:01.000Z',
    allow,
    rules,
    allow,
  );
  expect(replayed).toBe(false);
  // The retry is a separate transaction but does not publish a version.
  expect(p.source().versions).toHaveLength(3);
  navigateGm(p, 'NET-023::CTA::001');
  navigateGm(p, 'GM-001::CTA::013');
  navigateGm(p, 'CMP-007::CTA::001');
  p.time();
  return receipt;
}

function prepareFinish(p: ReturnType<typeof paired>) {
  const { db } = p.host;
  const { scope, rules, validate: allow } = p.server;
  const completedAt = '2026-12-27T02:00:00.000Z';
  navigateGm(p, 'NET-016::CTA::001');
  const parentEntryIdOrNull = randomUUID();
  const revisions = s.vectorOf(navigateGm(p, 'CMP-007::CTA::004', parentEntryIdOrNull));
  const child = createGmImportStore(
    db,
    () => ({
      ...scope,
      revisions,
      masterProfileId: p.sitesAndSession.masterProfileId,
      masterAuthorityRevision: 0,
      parentEntryIdOrNull,
    }),
    () => completedAt,
  );
  const panel = child.openPanel(randomUUID())!;
  const dialog = child.openFinish(randomUUID(), panel.revision)!;
  const preview = readCampaignFinishPreview(db, scope, allow, rules);
  expect(preview.totalCopyCount).toBe(0);
  return (afterCheckpoint?: () => void) =>
    commitCampaignFinish(
      db,
      scope,
      {
        campaignId: p.campaignId,
        commandId: randomUUID(),
        expectedRevisions: {
          ...revisions,
          projectionRevision: revisions.projectionRevision + dialog.revision,
        },
        expectedCampaignRevision: preview.campaignRevision,
        finalCheckpointHash: preview.finalCheckpointHash,
      },
      { completedAt, archiveId: randomUUID(), checkpointId: randomUUID(), receiptId: randomUUID() },
      allow,
      rules,
      allow,
      afterCheckpoint,
    );
}

function finishPart(p: ReturnType<typeof paired>) {
  prepareFinish(p)();
  const { versions } = p.source();
  expect(versions).toHaveLength(2);
  const parts = versions[1]!.parts.filter(
    (part) => s.parseCanonicalObject(part)['family'] === 'campaign_finish',
  );
  expect(parts).toHaveLength(1);
  return parts[0]!;
}

function inspectLocal(p: ReturnType<typeof paired>) {
  const { db } = p.local;
  return db
    .transaction(() => {
      const [assignment] = readReplicaJournal(db).assignments.values();
      return inspectRetainedReplica(db, assignment!, p.client.acceptBaseline);
    })
    .deferred();
}

function firstHeaderAndReceipt(db: Database.Database) {
  return db
    .transaction(() => {
      const [assignment] = readReplicaJournal(db).assignments.values();
      const point = assignment!.confirmed!.body.target.point;
      const first = db
        .prepare<[string], string>(
          `SELECT json_extract(version_json,'$.recordJson') FROM replica_retained_version
           WHERE assignment_id=? AND version_index=1`,
        )
        .pluck()
        .get(assignment!.offer.body.assignmentId);
      return {
        host: assignment!.parties.host,
        headers: [replicaProgress(s.parseCanonicalObject(first!))],
        through: point.versionIndex,
        authorityRevisions: [point.masterAuthorityRevision],
      };
    })
    .deferred();
}

function expectPeerConflict(p: ReturnType<typeof paired>, count: 1 | 2 = 2, afterVersion = 1) {
  const rows = p.local.db.prepare<[number], { first_version: number; body_json: string }>(
    "SELECT * FROM replica_content_part WHERE side='peer' AND first_version>? ORDER BY part_hash",
  );
  const surviving = rows.all(afterVersion);
  expect(surviving).toHaveLength(count);
  for (const parts of count === 2 ? [surviving, surviving.toReversed()] : [surviving]) {
    const verify = partialReplicaEvidence(p.campaignId);
    const check = (i: number) => {
      const { first_version, body_json } = parts[i]!;
      verify(s.parseCanonicalObject(body_json), first_version);
    };
    check(0);
    if (count === 2) expect(() => check(1)).toThrow('SOURCE_CHANGED');
  }
  expect(inspectLocal(p).status).toBe('DIVERGENT');
  const stopped = p.exchange('DIVERGENT');
  expect(stopped).toMatchObject({ conflict: { body: { side: 'peer' } } });
  expect(rows.all(afterVersion)).toEqual(surviving);
  p.reopen();
  expect(p.time).toThrow();
  expect(p.exchange('DIVERGENT')).toEqual(stopped);
}

describe('campaign-scoped replica evidence', () => {
  it.each(['source', 'part', 'previous'] as const)(
    'rolls back Finish if a seat release changes the %s after sealing the archive',
    (damage) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'replica-archive-transaction-'));
      directories.push(temp);
      const p = damage === 'part' ? confirmedPair(temp.path) : paired(temp.path);
      const { db } = p.host;
      const finish = prepareFinish(p);
      const before = db.serialize();
      let affected = 0;
      expect(() =>
        finish(() => {
          affected =
            damage === 'part'
              ? db
                  .prepare(
                    `DELETE FROM replica_content_part WHERE side='host' AND owner_id=?
             AND first_version=2 AND json_extract(body_json,'$.family')='campaign_finish'`,
                  )
                  .run(p.campaignId).changes
              : db
                  .prepare(
                    'DELETE FROM campaign_replica_source WHERE campaign_id=? AND version_index=?',
                  )
                  .run(p.campaignId, damage === 'previous' ? 1 : 2).changes;
        }),
      ).toThrow();
      expect(affected).toBe(1);
      expect(db.serialize().equals(before)).toBe(true);
      expect(finish().replayed).toBe(false);
      expect(p.source().versions).toHaveLength(2);
      if (damage === 'part') {
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
    },
  );

  it.each(['lost part', 'prior source', 'latest source'] as const)(
    'refuses a second introduction or a broken chain before first assignment (%s)',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'replica-pre-assignment-'));
      directories.push(temp);
      const p = paired(temp.path);
      p.time();
      const before = p.source();
      p.reopen();
      expect(p.sitesAndSession.readLocal()).toEqual(p.sitesAndSession.readHosted());
      const db = p.host.db;
      const undo = snapshot(p.host);
      if (phase === 'lost part') {
        expect(
          db
            .prepare(
              `DELETE FROM replica_content_part WHERE side='host' AND first_version=2
          AND json_extract(body_json,'$.family')='campaign_lobby_event'`,
            )
            .run().changes,
        ).toBe(1);
      } else {
        expect(
          db
            .prepare('UPDATE campaign_replica_source SET source_hash=? WHERE version_index=?')
            .run('0'.repeat(64), phase === 'prior source' ? 1 : 2).changes,
        ).toBe(1);
      }
      const damaged = db.serialize();
      expect(p.time).toThrow();
      expect(p.source).toThrow();
      expect(db.serialize().equals(damaged)).toBe(true);
      undo();
      p.reopen();
      expect(p.source()).toEqual(before);
      p.time();
      expect(p.source().versions).toHaveLength(3);
    },
  );

  it('stores the exact first occurrence of each row and commits only unseen rows on catch-up', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-parts-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    const first = p.source().versions[0]!;
    expect(first.parts.length).toBeGreaterThan(0);
    const old = new Set(first.parts.map((part) => s.sha(part)));
    const receipt = p.time();
    const delivery = p.answer();
    if (delivery.kind !== 'STORE') throw new Error('Expected the next committed version');
    expect(delivery.versions).toHaveLength(1);
    const next = delivery.versions[0]!;
    expect(next.parts.length).toBeGreaterThan(0);
    expect(next.parts.some((part) => old.has(s.sha(part)))).toBe(false);
    expect(next.parts.some((part) => part.includes(receipt.receiptId))).toBe(true);
    expect(next.contentJson).not.toContain(receipt.receiptId);
    const before = p.local.db.serialize();
    for (const parts of [
      next.parts.slice(1),
      [...next.parts, first.parts[0]!],
      [...next.parts].reverse(),
      next.parts.map((v, i) => (i === 0 ? v + ' ' : v)),
    ]) {
      expect(() => p.receive({ ...delivery, versions: [{ ...next, parts }] })).toThrow();
      expect(p.local.db.serialize().equals(before)).toBe(true);
    }
    p.receive(delivery);
    p.reopen();
    p.exchange('CONFIRMED');
    const read = (db: Database.Database, side: string) =>
      db
        .prepare(
          'SELECT first_version,part_hash,body_json FROM replica_content_part WHERE side=? ORDER BY first_version,part_hash',
        )
        .all(side);
    const retained = read(p.local.db, 'peer');
    expect(retained).toEqual(read(p.host.db, 'host'));
    expect(retained).toHaveLength(first.parts.length + next.parts.length);
    expect(p.source().versions).toEqual([first, next]);
  });

  it.each(['host', 'peer'] as const)(
    'distinguishes missing data and changed bytes of a %s part across a gap',
    (side) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-part-gap-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const db = p[side === 'host' ? 'host' : 'local'].db;
      expect(
        db
          .prepare(
            'DELETE FROM replica_content_part WHERE part_hash=(SELECT part_hash FROM replica_content_part WHERE first_version=1 LIMIT 1)',
          )
          .run().changes,
      ).toBe(1);
      const missing = db.serialize();
      if (side === 'host') p.exchange('UNVERIFIED');
      else expect(p.poll).toThrow();
      expect(db.serialize().equals(missing)).toBe(true);
      expect(
        db
          .prepare(
            "UPDATE replica_content_part SET body_json=body_json||' ' WHERE part_hash=(SELECT part_hash FROM replica_content_part WHERE first_version=2 LIMIT 1)",
          )
          .run().changes,
      ).toBe(1);
      const rows = db.prepare('SELECT * FROM replica_content_part').all();
      const delivery = p.exchange('DIVERGENT');
      expect(delivery).toMatchObject({ conflict: { body: { side } } });
      expect(db.prepare('SELECT * FROM replica_content_part').all()).toEqual(rows);
      p.reopen();
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(delivery);
    },
  );

  it.each([
    ['host', 'earlier'],
    ['peer', 'earlier'],
    ['host', 'future'],
    ['peer', 'future'],
  ] as const)(
    'compares %s part placement to surviving references when moved into a missing %s version',
    (side, placement) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-part-placement-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      p.time();
      p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const db = side === 'host' ? p.host.db : p.local.db;
      const manifests = p.source().versions.map((v) => v.contentJson);
      const later = placement === 'future';
      const source = later ? 1 : 2;
      const destination = later ? 3 : 1;
      const hash = db
        .prepare<[number, string], string>(
          'SELECT part_hash FROM replica_content_part WHERE first_version=? AND instr(?,part_hash)>0 LIMIT 1',
        )
        .pluck()
        .get(source, manifests[1]!)!;
      expect(hash).toMatch(/^[a-f0-9]{64}$/u);
      const headers = side === 'host' ? 'campaign_replica_source' : 'replica_retained_version';
      db.exec('DELETE FROM ' + headers + ' WHERE version_index=1');
      if (later) db.exec('DELETE FROM ' + headers + ' WHERE version_index=3');
      if (side === 'host') p.exchange('UNVERIFIED');
      else expect(p.poll).toThrow();
      expect(
        db
          .prepare('UPDATE replica_content_part SET first_version=? WHERE part_hash=?')
          .run(destination, hash).changes,
      ).toBe(1);
      const snapshot = db.prepare('SELECT * FROM replica_content_part').all();
      const stopped = p.exchange('DIVERGENT');
      expect(stopped).toMatchObject({ conflict: { body: { side } } });
      expect(db.prepare('SELECT * FROM replica_content_part').all()).toEqual(snapshot);
      p.reopen();
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(stopped);
    },
  );

  it.each(['campaign_lobby_event', 'campaign_lobby_head'] as const)(
    'compares a lone %s with the signed manifest of a repeated STORE',
    (family) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-repeat-manifest-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      const restore = snapshot(p.host);
      const restorePeer = snapshot(p.local);
      const other = p.time();
      p.exchange('STORE');
      const different = p.local.db
        .prepare<[string], { part_hash: string; body_json: string; placement_json: string }>(
          "SELECT * FROM replica_content_part WHERE first_version=2 AND json_extract(body_json,'$.family')=?",
        )
        .get(family)!;
      restore();
      restorePeer();
      p.reopen();
      expect(p.time().commandId).not.toBe(other.commandId);
      // The surviving local seal proves the intermediate position. Only
      // the final position, three, is covered by this delivery's obligation.
      p.time();
      const delivery = p.exchange('STORE');
      if (delivery.kind !== 'STORE') throw new Error('Expected signed delivery');
      p.exchange('CONFIRMED');
      const { db } = p.local;
      db.exec(
        'DELETE FROM replica_retained_version WHERE version_index>=2; DELETE FROM replica_content_part WHERE first_version=3',
      );
      db.prepare(
        `DELETE FROM replica_content_part WHERE first_version=2
        AND json_extract(body_json,'$.family')<>?`,
      ).run(family);
      const rows = db.prepare('SELECT * FROM replica_content_part WHERE first_version=2');
      expect(rows.all()).toHaveLength(1);
      expect(() => p.receive(delivery)).toThrow();
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      expect(
        db
          .prepare(
            'UPDATE replica_content_part SET part_hash=?,body_json=?,placement_json=? WHERE first_version=2',
          )
          .run(different.part_hash, different.body_json, different.placement_json).changes,
      ).toBe(1);
      const conflict = rows.all();
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      const version = delivery.versions[0]!;
      expect(() =>
        p.receive({
          ...delivery,
          versions: [
            { ...version, contentJson: version.contentJson + ' ' },
            ...delivery.versions.slice(1),
          ],
        }),
      ).toThrow();
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      p.receive(delivery);
      expect(rows.all()).toEqual(conflict);
      p.reopen();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
      expect(p.time).toThrow();
    },
  );

  it.each([
    ['campaign_lobby_event', 'campaign_lobby_head'],
    ['gm_request_queue_event', 'gm_request_queue_view'],
    ['campaign_lobby_event', 'gm_request_queue_view'],
    ['campaign_lifecycle_event', 'gm_request_queue_view'],
  ] as const)('compares a surviving %s to a genuine %s from a fork', (event, head) => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-orphan-head-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    const restore = snapshot(p.host);
    const commit = () => (event === 'campaign_lifecycle_event' ? changeCapacity(p) : p.time());
    const other = commit();
    const replacement = p
      .source()
      .versions[1]!.parts.find((part) => s.parseCanonicalObject(part)['family'] === head)!;
    restore();
    p.reopen();
    expect(commit().commandId).not.toBe(other.commandId);
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec('DELETE FROM replica_retained_version WHERE version_index=2');
    // Keep only the cursor and the event. When these belong to different
    // ledgers the intermediate queue event is lost as well.
    db.prepare(
      `DELETE FROM replica_content_part WHERE first_version=2 AND
       NOT (json_extract(body_json,'$.family')=? OR
         (json_extract(body_json,'$.family')=? AND
          json_extract(body_json,'$.fields.kind') IN ('TIME','LOBBY_SOURCE','CAPACITY')))`,
    ).run(head, event);
    const rows = db.prepare('SELECT * FROM replica_content_part WHERE first_version=2');
    expect(rows.all()).toHaveLength(2);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE first_version=2 AND json_extract(body_json,'$.family')=?",
        )
        .run(s.sha(replacement), replacement, head).changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it('checks a lone CAPACITY predecessor against signed v1 after header loss', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-capacity-predecessor-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    const first = s.parseCanonicalObject(p.source().versions[0]!.recordJson);
    changeCapacity(p);
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec(`
      DELETE FROM replica_retained_version WHERE version_index=2;
      DELETE FROM replica_content_part WHERE side='peer' AND first_version=2
        AND json_extract(body_json,'$.family')<>'campaign_lifecycle_event';
    `);
    const remaining = db
      .prepare<[], string>(
        "SELECT body_json FROM replica_content_part WHERE side='peer' AND first_version=2",
      )
      .pluck()
      .all();
    expect(remaining).toHaveLength(1);
    const body = s.parseCanonicalObject(remaining[0]!);
    expect(body).toMatchObject({
      fields: { kind: 'CAPACITY', state_revision: 1 },
      fact: { beforeCheckpointSha256: s.sha(s.canonical(first['checkpoint'])) },
    });
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });

    // Both roots have revision zero. Only the signed one can precede this write.
    const other = sites();
    const checkpoint = loadCampaignCheckpoint(other.host.db, other.principal.campaignId);
    const beforeCheckpointSha256 = s.sha(s.canonical(checkpoint));
    const changed = s.canonical({
      ...body,
      fact: { ...s.object(body['fact']), beforeCheckpointSha256 },
    });
    // Isolate the predecessor check before the stale placement seal can reject the edit.
    const context = firstHeaderAndReceipt(db);
    expect(context.through).toBe(2);
    const otherBody = s.parseCanonicalObject(changed);
    partialReplicaEvidence(p.campaignId, context)(body, 2);
    partialReplicaEvidence(p.campaignId, { ...context, headers: [] })(otherBody, 2);
    const check = partialReplicaEvidence(p.campaignId, context);
    expect(() => check(otherBody, 2)).toThrow('SOURCE_CHANGED');
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=2",
        )
        .run(s.sha(changed), changed).changes,
    ).toBe(1);
    expectPeerConflict(p, 1);
  });

  it('rejects two independent writers of the same version even when only a lifecycle head survives', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-writers-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    const restore = snapshot(p.host);
    const finish = finishPart(p);
    restore();
    p.reopen();
    changeCapacity(p);
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec(`
      DELETE FROM replica_retained_version WHERE version_index=2;
      DELETE FROM replica_content_part WHERE side='peer' AND first_version=2
        AND json_extract(body_json,'$.family') NOT IN ('campaign_lifecycle_head','campaign_lifecycle_event');
    `);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    expect(
      db
        .prepare(
          `UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=2
      AND json_extract(body_json,'$.family')='campaign_lifecycle_event'`,
        )
        .run(s.sha(finish), finish).changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it.each(['TIME event', 'signed receipt alone'] as const)(
    'rejects Finish v2 contradicted by a v3 %s after header loss',
    (evidence) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-terminal-part-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      const restore = snapshot(p.host);
      const finish = finishPart(p);
      restore();
      p.reopen();
      p.time();
      p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const { db } = p.local;
      const withEvent = evidence === 'TIME event';
      db.exec('DELETE FROM replica_retained_version WHERE version_index IN (2,3)');
      db.prepare(
        `DELETE FROM replica_content_part WHERE side='peer' AND first_version>1 AND
         (json_extract(body_json,'$.family')<>'campaign_lobby_event' OR first_version>?)`,
      ).run(withEvent ? 3 : 2);
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      // The receipt alone rules out an otherwise valid Finish, even without the v3 event.
      const context = firstHeaderAndReceipt(db);
      expect(context.through).toBe(3);
      const body = s.parseCanonicalObject(finish);
      partialReplicaEvidence(p.campaignId, { ...context, through: 2 })(body, 2);
      const check = partialReplicaEvidence(p.campaignId, context);
      expect(() => check(body, 2)).toThrow('SOURCE_CHANGED');
      expect(
        db
          .prepare(
            "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=2",
          )
          .run(s.sha(finish), finish).changes,
      ).toBe(1);
      expectPeerConflict(p, withEvent ? 2 : 1);
    },
  );

  it.each([
    [2, 1],
    [3, 2],
  ] as const)('rejects a TIME first seen at v%i when moved into missing v%i', (from, to) => {
    const p = confirmedPair();
    p.time();
    p.time();
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.prepare('DELETE FROM replica_retained_version WHERE version_index BETWEEN ? AND ?').run(
      to,
      from,
    );
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    // Remove the matching mirror and head as well, so only the event's
    // intrinsic lower bound remains. v3 still references TIME 1 in case one.
    db.prepare(
      `DELETE FROM replica_content_part WHERE first_version BETWEEN ? AND ?
       AND NOT (first_version=? AND json_extract(body_json,'$.family')='campaign_lobby_event')`,
    ).run(to, from, from);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    expect(
      db
        .prepare('UPDATE replica_content_part SET first_version=? WHERE first_version=?')
        .run(to, from).changes,
    ).toBe(1);
    expect(inspectLocal(p).status).toBe('DIVERGENT');
    expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
  });

  it.each([
    [2, 4],
    [3, 3],
  ] as const)('checks TIME 1 against TIME %i after moving its introduction to v%i', (next, to) => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-time-order-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    p.time();
    p.time();
    p.time();
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec('DELETE FROM replica_retained_version WHERE version_index BETWEEN 2 AND 4');
    // The navigation entries before the first TIME can all appear in v2.
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    db.prepare(
      `DELETE FROM replica_content_part WHERE side='peer' AND first_version>1 AND NOT (
         json_extract(body_json,'$.family')='campaign_lobby_event' AND
         json_extract(body_json,'$.fields.event_index') IN (1,?))`,
    ).run(next);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    // TIME 1 cannot follow TIME 2, or leave no version for a missing TIME 2.
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET first_version=? WHERE side='peer' AND first_version=2",
        )
        .run(to).changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it.each(['same version', 'different device'] as const)(
    'rejects a retry contradicting its DISCONNECT after header loss (%s)',
    (conflict) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-disconnect-retry-'));
      directories.push(temp);
      const p = confirmedPair(temp.path, false);
      const receipt = disconnectAndRetry(p);
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const { db } = p.local;
      db.exec(`
        DELETE FROM replica_retained_version WHERE version_index IN (3,4);
        DELETE FROM replica_content_part WHERE side='peer' AND first_version>2
          AND json_extract(body_json,'$.family') NOT IN ('campaign_lifecycle_event','campaign_disconnect_retry');
      `);
      const parts = db
        .prepare<[], { first_version: number; body_json: string }>(
          "SELECT * FROM replica_content_part WHERE side='peer' AND first_version>2 ORDER BY first_version",
        )
        .all()
        .map(({ first_version, body_json }) => ({
          first: first_version,
          body: s.parseCanonicalObject(body_json),
        }));
      expect(parts).toMatchObject([
        {
          first: 3,
          body: {
            family: 'campaign_lifecycle_event',
            fields: { kind: 'DISCONNECT', command_id: receipt.disconnectCommandId },
            fact: { request: { deviceId: p.local.ownerDeviceId } },
          },
        },
        {
          first: 4,
          body: {
            family: 'campaign_disconnect_retry',
            fields: {
              device_id: p.local.ownerDeviceId,
              disconnect_command_id: receipt.disconnectCommandId,
              record_json: s.canonical(receipt),
            },
          },
        },
      ]);
      for (const order of [parts, parts.toReversed()]) {
        const verify = partialReplicaEvidence(p.campaignId);
        for (const { body, first } of order) verify(body, first);
      }
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      if (conflict === 'same version') {
        expect(
          db
            .prepare(
              "UPDATE replica_content_part SET first_version=3 WHERE side='peer' AND first_version=4",
            )
            .run().changes,
        ).toBe(1);
      } else {
        // Keep the receipt internally consistent. Only the surviving
        // DISCONNECT can prove that a different device was targeted.
        const retry = parts[1]!.body;
        const deviceId = randomUUID();
        const record = s.canonical({ ...receipt, deviceId });
        const fields = {
          ...s.object(retry['fields']),
          device_id: deviceId,
          record_json: record,
          record_sha256: s.sha(record),
        };
        const changed = s.canonical({
          ...retry,
          fields,
          sourceHash: campaignEvidenceRowHash(fields),
        });
        expect(
          db
            .prepare(
              "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=4",
            )
            .run(s.sha(changed), changed).changes,
        ).toBe(1);
      }
      expectPeerConflict(p, 2, 2);
    },
  );

  it('compares OPEN and its technical session even without their first version header', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-open-session-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    p.time();
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec(`
      DELETE FROM replica_retained_version WHERE version_index=2;
      DELETE FROM replica_content_part WHERE side='peer' AND first_version=2 AND
        json_extract(body_json,'$.family') NOT IN ('hosted_network_command','hosted_technical_session');
    `);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    const original = db
      .prepare<[], string>(
        "SELECT body_json FROM replica_content_part WHERE side='peer' AND json_extract(body_json,'$.family')='hosted_technical_session'",
      )
      .pluck()
      .get()!;
    const body = s.parseCanonicalObject(original);
    const changed = s.canonical({
      ...body,
      fields: { ...s.object(body['fields']), technical_session_id: randomUUID() },
    });
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND part_hash=?",
        )
        .run(s.sha(changed), changed, s.sha(original)).changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it('rolls back both the retained version and the journal if a part cannot be stored', () => {
    const p = confirmedPair();
    p.time();
    const next = p.answer();
    const db = p.local.db;
    db.exec(
      "CREATE TRIGGER stop_part BEFORE INSERT ON replica_content_part WHEN new.side='peer' BEGIN SELECT RAISE(ABORT,'storage failure'); END",
    );
    const before = db.serialize();
    expect(() => p.receive(next)).toThrow();
    expect(db.serialize().equals(before)).toBe(true);
    db.exec('DROP TRIGGER stop_part');
    p.receive(next);
    p.exchange('CONFIRMED');
  });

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

  it.each([
    ['unsent', 'missing'],
    ['confirmed', 'missing'],
    ['unsent', 'intact'],
  ] as const)(
    'blocks writes without fencing when %s host version headers are lost and the head is %s',
    (delivery, head) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-host-tail-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      p.time();
      if (delivery === 'confirmed') {
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      const { db } = p.host;
      const versions = p.source().versions;
      expect(versions[1]!.parts.length).toBeGreaterThan(0);
      const parts = db.prepare('SELECT * FROM replica_content_part ORDER BY part_hash');
      const before = parts.all();
      db.exec('BEGIN');
      try {
        // Keep a genuine head pointing at the missing version until rollback.
        if (head === 'intact') db.pragma('defer_foreign_keys = ON');
        else expect(db.prepare('DELETE FROM campaign_checkpoint_head').run().changes).toBe(1);
        for (const table of ['campaign_replica_source', 'campaign_checkpoint_version']) {
          const remove = db.prepare('DELETE FROM ' + table + ' WHERE version_index=2');
          expect(remove.run().changes).toBe(1);
        }
        expect(() => assertReplicaWritable(db, p.campaignId)).toThrow('UNAVAILABLE');
        const [assignment] = readReplicaJournal(db).assignments.values();
        expect(inspectPromisedReplica(db, assignment!)).toEqual({ status: 'UNVERIFIED' });
        assertNoReplicaFailure(db, p.campaignId);
        expect(parts.all()).toEqual(before);
      } finally {
        // Restores the exact headers but cannot undo an independent failure marker.
        db.exec('ROLLBACK');
      }
      p.reopen();
      expect(p.source().versions).toEqual(versions);
      p.time();
      expect(p.source().versions).toHaveLength(3);
    },
  );

  it('checks a confirmed prefix from verified placements without returning any transferable body', () => {
    const p = confirmedPair();
    p.time();
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.host;
    const source = p.source();
    const before = db.serialize();
    const commitments = source.versions.map(({ parts, ...header }) =>
      s.sha(
        s.canonical({
          header,
          partHashes: parts.map((body) => s.sha(body)),
        }),
      ),
    );
    expect(source.target.versionsHash).toBe(s.sha(s.canonical(commitments)));
    db.transaction(() => {
      const [a] = readReplicaJournal(db).assignments.values();
      expect(a!.writes.at(-1)!.obligation.body.target).toEqual(source.target);
      expect(inspectPromisedReplica(db, a!)).toEqual({ status: 'CONFIRMED' });
      const index = storedReplicaParts(
        db,
        'host',
        p.campaignId,
        source.origin.registrationId,
        source.origin.host,
        'CHECK',
      );
      const readable = storedReplicaParts(
        db,
        'host',
        p.campaignId,
        source.origin.registrationId,
        source.origin.host,
      );
      const fromSecond = source.versions[1]!.parts.map((part) => s.sha(part));
      expect(fromSecond.length).toBeGreaterThan(0);
      expect(() => readable.materialize(1, fromSecond)).toThrow('SOURCE_CHANGED');
      for (const [offset, v] of source.versions.entries()) {
        const n = offset + 1;
        const actual = index.forVersion(n, v.contentJson);
        expect(actual).toEqual({ complete: true, partHashes: v.parts.map((body) => s.sha(body)) });
        expect(() => index.materialize(n, actual.partHashes)).toThrow('INVALID_INPUT');
      }
      const expected = source.versions.flatMap((v, i) => v.parts.map((body) => [i + 1, body]));
      expect(Array.from(index.bodies(), ([n, part]) => [n, s.canonical(part)])).toEqual(expected);
    }).deferred();
    expect(db.serialize().equals(before)).toBe(true);
    expect(p.source()).toEqual(source);
  });

  it('rechecks the original bytes during an incomplete history inspection', () => {
    const p = confirmedPair();
    p.time();
    const source = p.source();
    const { db } = p.host;
    const body = source.versions[1]!.parts[0]!;
    expect(body.length).toBeGreaterThan(0);
    db.exec('BEGIN');
    try {
      const original = storedReplicaParts(
        db,
        'host',
        p.campaignId,
        source.origin.registrationId,
        source.origin.host,
        'CHECK',
      );
      expect(
        db
          .prepare("UPDATE replica_content_part SET body_json=body_json||' ' WHERE part_hash=?")
          .run(s.sha(body)).changes,
      ).toBe(1);
      expect(() => Array.from(original.bodies())).toThrow('SOURCE_CHANGED');
      const [a] = readReplicaJournal(db).assignments.values();
      expect(inspectPromisedReplica(db, a!).status).toBe('DIVERGENT');
    } finally {
      db.exec('ROLLBACK');
    }
    expect(p.source()).toEqual(source);
  });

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

  async function npcDraftWriter() {
    const catalog = await loadNpcAuthoringSourceCatalog(process.cwd());
    const art = await loadNpcArtCatalog(process.cwd());
    return (db: Database.Database, gmScope: GmRequestReviewScope, enterLobby: ActionKey) => {
      const allow = () => undefined;
      const source = () => readGmRequestReviewSource(db, gmScope, allow);
      for (const actionKey of [enterLobby, 'CMP-007::CTA::004', 'GM-001::CTA::004'] as const) {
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
          lifecycle: { validateSettings: allow, validateVerifier: allow },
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
      return operationId;
    };
  }

  function npcOperationPart(p: ReturnType<typeof paired>, version: number) {
    const parts = p.source().versions[version - 1]!.parts;
    return parts.find((part) => s.parseCanonicalObject(part)['family'] === 'npc_operation')!;
  }

  it.each(['TIME', 'CAPACITY'] as const)(
    'checks a headerless NPC draft against the root signed by %s at v2',
    async (prior) => {
      const createDraft = await npcDraftWriter();
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-npc-root-'));
      directories.push(temp);
      const p = confirmedPair(temp.path);
      const restore = snapshot(p.host);
      changeCapacity(p);
      createDraft(p.host.db, p.server.scope, 'CMP-008::CTA::009');
      const other = npcOperationPart(p, 3);
      const fields = s.object(s.parseCanonicalObject(other)['fields']);
      expect(s.parseCanonicalObject(s.text(fields['record_json']))).toMatchObject({
        kind: 'CREATE',
        versionOrNull: null,
        beforeCheckpoint: { stateRevision: 1 },
        afterCheckpoint: { stateRevision: 1 },
      });

      restore();
      p.reopen();
      if (prior === 'TIME') {
        p.time();
        p.time();
      } else {
        // Same state revision as the fork, different root bytes.
        changeCapacity(p, 3);
        createDraft(p.host.db, p.server.scope, 'CMP-008::CTA::009');
      }
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const { db } = p.local;
      db.exec('DELETE FROM replica_retained_version WHERE version_index=3');
      db.prepare(
        "DELETE FROM replica_content_part WHERE side='peer' AND first_version=3 AND json_extract(body_json,'$.family')<>?",
      ).run(prior === 'TIME' ? 'campaign_lobby_event' : 'npc_operation');
      expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
      expect(
        db
          .prepare(
            "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=3",
          )
          .run(s.sha(other), other).changes,
      ).toBe(1);
      expect(inspectLocal(p).status).toBe('DIVERGENT');
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
    },
  );

  it('requires the NPC reservation to appear at CREATE even if both headers are lost', async () => {
    const createDraft = await npcDraftWriter();
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-npc-reservation-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    changeCapacity(p);
    createDraft(p.host.db, p.server.scope, 'CMP-008::CTA::009');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec(`
      DELETE FROM replica_retained_version WHERE version_index>1;
      DELETE FROM replica_content_part WHERE side='peer' AND first_version>1
        AND json_extract(body_json,'$.family') NOT IN ('npc_attempt_event','npc_identity_reservation');
    `);
    const parts = db
      .prepare<[], string>(
        "SELECT body_json FROM replica_content_part WHERE side='peer' AND first_version=3",
      )
      .pluck()
      .all()
      .map((json) => s.parseCanonicalObject(json));
    expect(parts).toHaveLength(2);
    for (const order of [parts, parts.toReversed()]) {
      const check = partialReplicaEvidence(p.campaignId);
      for (const part of order) check(part, 3);
    }
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET first_version=2 WHERE side='peer' AND json_extract(body_json,'$.family')='npc_identity_reservation'",
        )
        .run().changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it('compares CREATE with the GM queue head without a header or NPC_SOURCE event', async () => {
    const createDraft = await npcDraftWriter();
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-npc-head-'));
    directories.push(temp);
    const p = confirmedPair(temp.path);
    const restore = snapshot(p.host);
    const first = createDraft(p.host.db, p.server.scope, 'NET-016::CTA::001');
    const other = npcOperationPart(p, 2);
    restore();
    p.reopen();
    expect(createDraft(p.host.db, p.server.scope, 'NET-016::CTA::001')).not.toBe(first);
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.local;
    db.exec(`
      DELETE FROM replica_retained_version WHERE version_index=2;
      DELETE FROM replica_content_part WHERE side='peer' AND first_version=2
        AND json_extract(body_json,'$.family') NOT IN ('npc_operation','gm_request_queue_view');
    `);
    expect(inspectLocal(p)).toEqual({ status: 'UNVERIFIED' });
    expect(
      db
        .prepare(
          "UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer' AND first_version=2 AND json_extract(body_json,'$.family')='npc_operation'",
        )
        .run(s.sha(other), other).changes,
    ).toBe(1);
    expectPeerConflict(p);
  });

  it('links NPC_SOURCE to CREATE before the first NPC commit', async () => {
    const createDraft = await npcDraftWriter();
    const db = openPersistenceDatabase(':memory:');
    try {
      // One operation already includes two complete roots. Use a cover larger
      // than this manifest so inlining either copy would break the assertion.
      const large = Buffer.concat([
        Buffer.from(cover.bytesBase64, 'base64'),
        Buffer.alloc(96 * 1024, 23),
      ]).toString('base64');
      const { campaignId, gmScope } = birth(db, { ...cover, bytesBase64: large });
      const operationId = createDraft(db, gmScope, 'CMP-006::CTA::001');
      const { checkpoint, frontier, versionIndex, content } = db
        .transaction(() => {
          const checkpoint = loadCampaignCheckpoint(db, campaignId);
          const { frontier, link } = verifiedCheckpointVersions(db, checkpoint);
          const versionIndex = link!.versionIndex;
          const content = buildReplicaContent(db, campaignId, versionIndex, frontier);
          return { checkpoint, frontier, versionIndex, content };
        })
        .deferred();
      const fragment = partialReplicaEvidence(campaignId);
      const registration = readReplicaStorageWitness(db)!.registration;
      const parts = storedReplicaParts(
        db,
        'host',
        campaignId,
        registration.registrationId,
        replicaPublicIdentity(db, registration.ownerDeviceId),
      );
      const positions = new Map<string, number>();
      for (const [first, part] of parts.bodies()) positions.set(s.sha(s.canonical(part)), first);
      for (const { family, sourceHash, fields, fact } of content.entries.toReversed()) {
        const body = { family, sourceHash, fields, fact };
        fragment(body, positions.get(s.sha(s.canonical(body))) ?? s.fail());
      }
      const operation = content.entries.find((e) => e.family === 'npc_operation')!;
      const manifest = db
        .prepare<[number], string>(
          'SELECT content_json FROM campaign_replica_source WHERE version_index=?',
        )
        .pluck()
        .get(versionIndex)!;
      expect(manifest.length).toBeLessThan(large.length);
      expect(manifest).not.toContain(large);
      db.transaction(() => {
        const audit = storedReplicaParts(
          db,
          'host',
          campaignId,
          registration.registrationId,
          replicaPublicIdentity(db, registration.ownerDeviceId),
          'CHECK',
        );
        const result = audit.forVersion(versionIndex, manifest);
        expect(result.complete).toBe(true);
        expect(result.partHashes.length).toBeGreaterThan(0);
        expect(s.canonical(result).length).toBeLessThan(large.length);
        expect(() => audit.materialize(versionIndex, result.partHashes)).toThrow('INVALID_INPUT');
      }).deferred();
      const original = s.text(operation.fields['record_json']);
      expect(original.split(large).length).toBe(3);
      const stored = db
        .prepare<[string, number], string>(
          "SELECT body_json FROM replica_content_part WHERE side='host' AND owner_id=? AND first_version=? AND json_extract(body_json,'$.family')='npc_operation'",
        )
        .pluck()
        .get(campaignId, versionIndex)!;
      expect(manifest).toContain(s.sha(stored));
      const row = s.parseCanonicalObject(stored);
      expect(s.object(row['fields'])['record_json'] === original).toBe(true);
      const projected = readReplicaPart(row, campaignId);
      const root = s.sha(s.canonical(checkpoint));
      expect(projected).toMatchObject({
        fields: { record_json: null },
        fact: {
          beforeCheckpoint: null,
          afterCheckpoint: null,
          beforeRevision: checkpoint.stateRevision,
          afterRevision: checkpoint.stateRevision,
          beforeDigest: root,
          afterDigest: root,
        },
      });
      expect(s.canonical(projected)).not.toContain(large);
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

  it('matches a headerless ART upload to the file committed by the queue event', () => {
    const campaignId = randomUUID();
    const commandId = randomUUID();
    const bytes = Buffer.from(cover.bytesBase64, 'base64');
    const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    const upload = (data: Buffer, id = commandId) => {
      const row = {
        campaign_id: campaignId,
        command_id: id,
        media_type: cover.mediaType,
        sha256: hash(data),
        bytes: data,
      };
      return {
        family: 'campaign_enemy_art_upload',
        sourceHash: campaignEvidenceRowHash(row),
        fields: { ...row, bytes: data.toString('base64') },
        fact: null,
      };
    };
    const sha256 = hash(bytes);
    const request = {
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'gm',
      commandId,
      workflowCommandId: 'UI-CMD-ENEMY-DRAFT-PATCH',
      expectedRevisions: s.zero(),
      payload: {
        campaignId,
        creationAttemptId: randomUUID(),
        expectedAttemptRevision: 0,
        stage: 'ART',
        data: { operation: 'UPLOAD', mediaType: cover.mediaType, sha256, byteLength: bytes.length },
      },
    };
    const cause = {
      request,
      receiptId: randomUUID(),
      authorMasterProfileId: randomUUID(),
      timestamp: '2026-12-27T02:00:00.000Z',
      sourceBaselineVersion: 'fixture',
      preparedArt: { assetKey: 'enemy-upload:' + sha256, sha256 },
      artSourceFormId: 'ENM-005',
      itemTemplateKeys: [],
      committedVersionOrNull: null,
    };
    const record = {
      previousEventSha256OrNull: s.sha('navigation'),
      mutation: { kind: 'ENEMY_AUTHORING', cause },
      view: s.zero(),
    };
    const fields = {
      campaign_id: campaignId,
      context_id: randomUUID(),
      owner_device_id: randomUUID(),
      event_id: commandId,
      event_index: 1,
      kind: 'ENEMY_AUTHORING',
      record_sha256: s.sha(s.canonical(record)),
    };
    const family = 'gm_request_queue_event';
    const event = {
      family,
      fields,
      sourceHash: campaignEvidenceRowHash({ ...fields, record_json: s.canonical(record) }),
      fact: replicaFact(family, fields, record),
    };
    const check = (...parts: Record<string, unknown>[]) => {
      const accept = partialReplicaEvidence(campaignId);
      for (const part of parts) accept(part, 2);
    };
    check(event, upload(bytes));
    check(upload(bytes), event);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = 2;
    for (const other of [upload(changed), upload(bytes, randomUUID())]) {
      check(other);
      expect(() => check(event, other)).toThrow('SOURCE_CHANGED');
      expect(() => check(other, event)).toThrow('SOURCE_CHANGED');
    }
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
    // The first lifecycle event can follow a write by another journal.
    // Its receipt proves a stronger lower bound than its own event index.
    const body = {
      family: 'campaign_lifecycle_event',
      sourceHash: s.sha('source'),
      fields: {
        campaign_id: request.campaignId,
        event_index: 1,
        state_revision: receipt.campaignRevision,
        command_id: request.commandId,
        receipt_id: receipt.receiptId,
        checkpoint_id: receipt.checkpointId,
        kind: 'PASSWORD',
        record_sha256: s.sha(s.canonical(original)),
      },
      fact,
    };
    expect(() => partialReplicaEvidence(request.campaignId)(body, 3)).not.toThrow();
    expect(() => partialReplicaEvidence(request.campaignId)(body, 2)).toThrow();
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
