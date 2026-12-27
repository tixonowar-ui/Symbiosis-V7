import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  allow,
  connected,
  directories,
  installation,
  paired,
  sites,
  snapshot,
  insertBackupParts,
} from '../../tests/fixtures/replica-sites.js';
import {
  answerReplicaReport,
  assignReplica,
  readReplicaChallenge,
  readReplicaVeto,
  type AssignmentCommand,
} from './campaign-replica-sender.js';
import { proofHash } from './campaign-replica-claims.js';
import {
  assertReplicaParticipation,
  assertReplicaWritable,
  readReplicaJournal,
} from './campaign-replica-journal.js';
import { replicaVersionHeader } from './campaign-replica-parts.js';
import { createReplicaReport, receiveReplicaDelivery } from './campaign-replica-receiver.js';
import { advanceRevisions, commitCampaignCheckpoint } from './store.js';
import { openPersistenceDatabase } from './database.js';
import { assertNoReplicaFailure, initializeReplicaStorage } from './replica-storage-witness.js';
import { initializeNetworkInstallation } from '../host/network-installation.js';
import { bootstrapDeviceIdentity, resetDeviceIdentity } from './device-identity.js';
import { readCampaignCreationCursor, returnFinishedCampaignToMenu } from './campaign-creation.js';
import { commitCampaignFinish, readCampaignFinishPreview } from './campaign-finish.js';
import { createGmImportStore } from './gm-character-import.js';
import { commitGmRequestReviewNavigation } from './network-device-request.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import {
  assertReplicaPeerBinding,
  readHostedReplicaPeer,
  readLocalReplicaPeer,
} from './campaign-replica-peer.js';

describe('ADR 0107 authenticated OPEN for a replica', () => {
  it('rejects a locator inconsistent with the original OPEN without changing either journal', () => {
    const other = 'http://127.0.0.1:30112';
    for (const address of [
      { payload: other },
      { payload: '127.0.0.1:30111' },
      { origin: other },
      ...['203.0.113.1', '[::ffff:203.0.113.1]', '[2001:db8::1]'].map((host) => ({
        draft: `http://${host}:30111`,
        origin: `http://${host.startsWith('[::ffff:') ? '203.0.113.1' : host}:30111`,
      })),
      {
        draft: 'http://127.0.0.1:30111/?campaignId=' + randomUUID(),
        selectedCampaignIdOrNull: null,
      },
    ]) {
      const p = connected(sites(), 'COMMITTED', address);
      const local = p.local.db.serialize();
      const host = p.host.db.serialize();
      expect(p.readLocal).toThrow();
      expect(p.local.db.serialize().equals(local)).toBe(true);
      expect(p.host.db.serialize().equals(host)).toBe(true);
    }
  });

  it('uses the original manual or QR locator after later address edits', () => {
    const source = sites();
    for (const draft of [
      '127.0.0.1:30111',
      '[::ffff:127.0.0.1]:30111',
      'http://127.0.0.1:30111/?campaignId=' + source.principal.campaignId,
    ]) {
      const p = connected(source, 'RECOVERED', {
        draft,
        selectedCampaignIdOrNull: null,
        afterOpen: '127.0.0.1:30112',
      });
      assertReplicaPeerBinding(p.readLocal(), p.readHosted());
    }
  });

  it.each(['COMMITTED', 'REPLAY', 'RECOVERED'] as const)(
    'compares both journals after %s without a hero or a write',
    (mode) => {
      const { host, local, principal, readLocal, readHosted, receipt, technicalSessionId } =
        connected(sites(), mode);
      const hostBytes = host.db.serialize();
      const localBytes = local.db.serialize();
      const left = readLocal();
      const right = readHosted();
      expect(left).toEqual({
        pair: {
          campaignId: principal.campaignId,
          hostDeviceId: host.ownerDeviceId,
          hostFingerprint: host.identity.keyFingerprintSha256,
          peerDeviceId: local.ownerDeviceId,
          peerFingerprint: local.identity.keyFingerprintSha256,
        },
        technicalSessionId,
        attemptId: receipt.session.attemptId,
        commandId: receipt.commandId,
        receiptId: receipt.receiptId,
        semanticBodySha256: receipt.semanticBodySha256,
        campaignProofSha256: s.sha(s.canonical(receipt.session.campaignProof)),
      });
      expect(right).toEqual(left);
      assertReplicaPeerBinding(left, right);
      expect(host.db.prepare('SELECT * FROM hosted_device_request').all()).toEqual([]);
      expect(local.db.prepare('SELECT * FROM local_network_outbox').all()).toHaveLength(1);
      expect(host.db.serialize().equals(hostBytes)).toBe(true);
      expect(local.db.serialize().equals(localBytes)).toBe(true);
    },
  );

  it('accepts a new matching OPEN on an assigned pair without accepting stale or foreign evidence', () => {
    const source = sites();
    const first = connected(source);
    const original = first.readHosted();
    const next = connected(source, 'RECOVERED');
    const { host, principal, technicalSessionId } = next;
    const remote = readHostedReplicaPeer(
      host.db,
      principal,
      technicalSessionId,
      allow,
      original.pair,
    );
    expect(remote.technicalSessionId).not.toBe(original.technicalSessionId);
    expect(remote.pair).toEqual(original.pair);
    assertReplicaPeerBinding(next.readLocal(), remote, original.pair);
    expect(() => assertReplicaPeerBinding(first.readLocal(), remote, original.pair)).toThrow();
    expect(() => assertReplicaPeerBinding(next.readLocal(), original, original.pair)).toThrow();
    for (const pair of [
      { ...original.pair, campaignId: randomUUID() },
      { ...original.pair, hostFingerprint: '0'.repeat(64) },
      { ...original.pair, peerDeviceId: randomUUID() },
    ]) {
      expect(() =>
        readHostedReplicaPeer(host.db, principal, technicalSessionId, allow, pair),
      ).toThrow();
      expect(() => assertReplicaPeerBinding(next.readLocal(), remote, pair)).toThrow();
    }
  });

  it.each(['WRONG_ACK', 'WRONG_BODY', 'WRONG_SCOPE', 'PENDING'] as const)(
    'rejects a consistent local journal with %s',
    (mode) => {
      const p = connected(sites(), mode);
      const before = p.local.db.serialize();
      expect(p.readLocal).toThrow();
      if (mode === 'WRONG_BODY') expect(p.readHosted).toThrow();
      expect(p.local.db.serialize().equals(before)).toBe(true);
    },
  );

  it('requires the current principal, host pin, campaign, session and logical tab', () => {
    const { host, local, scope, principal, technicalSessionId } = connected();
    const other = installation();
    const { campaignId } = principal;
    expect(() => readLocalReplicaPeer(local.db, scope, other.identity, campaignId)).toThrow();
    expect(() => readLocalReplicaPeer(local.db, scope, host.identity, randomUUID())).toThrow();
    expect(() =>
      readLocalReplicaPeer(
        local.db,
        { ...scope, networkScopeId: randomUUID() },
        host.identity,
        campaignId,
      ),
    ).toThrow();
    expect(() => readLocalReplicaPeer(local.db, scope, local.identity, campaignId)).toThrow();
    expect(() => readHostedReplicaPeer(host.db, principal, randomUUID(), allow)).toThrow();
    expect(() =>
      readHostedReplicaPeer(
        host.db,
        { ...principal, peerIdentity: other.identity },
        technicalSessionId,
        allow,
      ),
    ).toThrow();
    expect(() =>
      readHostedReplicaPeer(
        host.db,
        { ...principal, campaignId: randomUUID() },
        technicalSessionId,
        allow,
      ),
    ).toThrow();
    expect(() =>
      readHostedReplicaPeer(host.db, principal, technicalSessionId, () => {
        throw new Error('Rejected campaign owner');
      }),
    ).toThrow();
    resetDeviceIdentity(local.db, allow);
    bootstrapDeviceIdentity(local.db);
    initializeNetworkInstallation(local.db);
    expect(() => readLocalReplicaPeer(local.db, scope, host.identity, campaignId)).toThrow();
  });

  it('re-reads each side in the enclosing IMMEDIATE transaction before accepting a write', () => {
    const { local, host, readLocal, readHosted } = connected();
    for (const [db, read, damage] of [
      [host.db, readHosted, 'DELETE FROM hosted_network_peer'],
      [host.db, readHosted, 'DELETE FROM hosted_network_command'],
      [host.db, readHosted, 'DELETE FROM hosted_technical_session'],
      [host.db, readHosted, 'DELETE FROM device_installation_identity'],
      [local.db, readLocal, 'DELETE FROM local_network_host_pin'],
      [local.db, readLocal, 'DELETE FROM local_network_outbox'],
      [local.db, readLocal, 'DELETE FROM device_installation_identity'],
    ] as const) {
      const expected = read();
      const before = db.serialize();
      const rollback = new Error('rollback intentional damage');
      expect(() =>
        db
          .transaction(() => {
            expect(read()).toEqual(expected);
            db.exec(damage);
            const damaged = db.serialize();
            expect(read).toThrow();
            expect(db.inTransaction).toBe(true);
            expect(db.serialize().equals(damaged)).toBe(true);
            throw rollback;
          })
          .immediate(),
      ).toThrow(rollback);
      expect(db.serialize().equals(before)).toBe(true);
      expect(read()).toEqual(expected);
    }
  });

  it.each([
    'NONE',
    'ACCEPT',
    'STORE',
    'CONFIRMED',
    'PREFIX',
    'FORK',
    'FORK AFTER DECLINE',
  ] as const)('only honors existing obligations after verified Finish from %s', (stage) => {
    const fork = stage === 'FORK' || stage === 'FORK AFTER DECLINE';
    const restored = stage === 'PREFIX' || fork;
    const temp = restored ? mkdtempDisposableSync(join(tmpdir(), 'replica-archive-')) : null;
    if (temp) directories.push(temp);
    const p = paired(temp?.path, false);
    const {
      host,
      principal,
      gmLocalContextId,
      masterProfileId,
      technicalSessionId,
      readHosted,
      readLocal,
    } = p.sitesAndSession;
    const before = readHosted();
    assertReplicaPeerBinding(readLocal(), before);
    const other = restored ? connected(p.sitesAndSession) : null;
    if (stage === 'FORK AFTER DECLINE') {
      const previous = p.propose();
      p.exchange('OFFER');
      previous.decide('DECLINE');
      p.exchange('DECLINED');
    }
    const priorJournal = host.db.transaction(() => readReplicaJournal(host.db)).deferred();
    const restore = restored ? snapshot(host) : null;
    if (fork) {
      p.enterSettings();
      p.time();
    }
    if (stage !== 'NONE') {
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      if (stage === 'STORE') expect(p.answer().kind).toBe('STORE');
      if (stage === 'CONFIRMED' || restored) {
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
    }
    if (restore) {
      restore();
      p.reopen();
    }
    const { db, ownerDeviceId } = host;
    const { campaignId } = principal;
    const scope = { ownerDeviceId, campaignId, gmLocalContextId };
    const completedAt = '2026-12-27T00:00:00.000Z';
    const unexpected = (): never => {
      throw new Error('Empty campaign has no proposals');
    };
    const rules = {
      verifyInitial: unexpected,
      reduce: unexpected,
      buildProposal: unexpected,
      lifecycle: { validateSettings: allow, validateVerifier: allow },
    };
    function navigate(
      actionKey: 'CMP-006::CTA::001' | 'CMP-007::CTA::004',
      navigationRequestId: string,
    ) {
      const cursor = readCampaignCreationCursor(db, gmLocalContextId);
      return commitGmRequestReviewNavigation(
        db,
        scope,
        {
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId,
          sourceFormId: cursor.formId,
          actionKey,
          expectedProjectionRevision: cursor.revisions.projectionRevision,
        },
        allow,
        allow,
      );
    }
    const parentEntryIdOrNull = randomUUID();
    navigate('CMP-006::CTA::001', randomUUID());
    const revisions = s.vectorOf(navigate('CMP-007::CTA::004', parentEntryIdOrNull).current);
    const child = createGmImportStore(
      db,
      () => ({
        ...scope,
        revisions,
        masterProfileId,
        masterAuthorityRevision: 0,
        parentEntryIdOrNull,
      }),
      () => completedAt,
    );
    const panel = child.openPanel(randomUUID())!;
    const dialog = child.openFinish(randomUUID(), panel.revision)!;
    const preview = readCampaignFinishPreview(db, scope, allow, rules);
    const { receipt } = commitCampaignFinish(
      db,
      scope,
      {
        campaignId,
        commandId: randomUUID(),
        expectedRevisions: {
          ...revisions,
          projectionRevision: revisions.projectionRevision + dialog.revision,
        },
        expectedCampaignRevision: preview.campaignRevision,
        finalCheckpointHash: preview.finalCheckpointHash,
      },
      {
        completedAt,
        archiveId: randomUUID(),
        checkpointId: randomUUID(),
        receiptId: randomUUID(),
      },
      allow,
      rules,
      allow,
    );
    returnFinishedCampaignToMenu(db, scope, receipt.archiveId, allow);
    const archived = db.serialize();
    const archiveRows = () =>
      db
        .prepare(
          'SELECT * FROM campaign_finish JOIN campaign_checkpoint USING(campaign_id) WHERE campaign_id=?',
        )
        .get(campaignId);
    const originalArchive = archiveRows();
    expect(originalArchive).toBeDefined();
    expect(readHosted).toThrow();
    expect(() =>
      readHostedReplicaPeer(db, principal, technicalSessionId, allow, {
        ...before.pair,
        peerDeviceId: randomUUID(),
      }),
    ).toThrow();
    expect(readHostedReplicaPeer(db, principal, technicalSessionId, allow, before.pair)).toEqual(
      before,
    );
    expect(db.serialize().equals(archived)).toBe(true);
    if (other) {
      const peer = p.local.db.serialize();
      const alternate = { ...p.server, technicalSessionId: other.technicalSessionId };
      const probe = readReplicaChallenge(db, alternate, randomUUID());
      expect(probe).toMatchObject({ offerHash: null, comparisonIndex: null });
      const report = createReplicaReport(
        p.local.db,
        { ...p.client, scope: other.scope },
        probe.challengeId,
        probe.offerHash,
      );
      expect(report.body.binding).toEqual(probe.binding);
      expect(report.body.original?.body.binding).toEqual(before);
      expect(() => readReplicaChallenge(db, alternate, randomUUID(), report)).toThrow(
        'FOREIGN_OWNER',
      );
      expect(() => answerReplicaReport(db, alternate, probe.challengeId, report)).toThrow(
        'FOREIGN_OWNER',
      );
      expect(db.serialize().equals(archived)).toBe(true);
      expect(p.local.db.serialize().equals(peer)).toBe(true);
      const retained = p.prior();
      if (stage === 'PREFIX') {
        p.exchange('UNVERIFIED');
        expect(db.serialize().equals(archived)).toBe(true);
        expect(p.local.db.serialize().equals(peer)).toBe(true);
      } else {
        p.exchange('DIVERGENT');
        expect(() => assertNoReplicaFailure(db, campaignId)).toThrow();
        expect(() => assertNoReplicaFailure(p.local.db, campaignId)).toThrow();
        p.exchange('DIVERGENT');
        expect(readReplicaVeto(db, alternate)).toBeNull();
        expect(readReplicaChallenge(db, alternate, randomUUID())).toMatchObject({
          offerHash: null,
          comparisonIndex: null,
        });
        expect(() => answerReplicaReport(db, alternate, probe.challengeId, report)).toThrow(
          'FOREIGN_OWNER',
        );
      }
      const journal = db.transaction(() => readReplicaJournal(db)).deferred();
      expect(journal.assignments).toEqual(priorJournal.assignments);
      expect(journal.commands).toEqual(priorJournal.commands);
      expect(journal.observedConflicts.size).toBe(fork ? 1 : 0);
      expect(p.prior()).toEqual(retained);
    } else if (stage === 'NONE') {
      p.exchange('UNVERIFIED');
      expect(db.serialize().equals(archived)).toBe(true);
    } else if (stage === 'ACCEPT') {
      expect(p.answer().kind).toBe('WITHDRAW');
      p.exchange('WITHDRAW');
      expect(p.prior()).toHaveLength(0);
    } else {
      if (stage === 'STORE') {
        p.exchange('STORE');
        p.exchange('RECHECK');
      }
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      expect(p.prior()).toHaveLength(p.source().target.point.versionIndex);
    }
    expect(archiveRows()).toEqual(originalArchive);
    expect(() => p.propose()).toThrow();
    db.prepare('UPDATE campaign_finish SET final_checkpoint_hash=?').run('0'.repeat(64));
    expect(() =>
      readHostedReplicaPeer(db, principal, technicalSessionId, allow, before.pair),
    ).toThrow();
  });
});

describe('replica custody across separate installations', () => {
  it('requires both explicit decisions and accepts only their exact replay', () => {
    const p = paired();
    p.exchange('NO_OFFER');
    const { offer, run, decide } = p.propose();
    expect(run()).toEqual(offer);
    expect(p.prior()).toHaveLength(0);
    expect(() => decide('ACCEPT')).toThrow();
    p.exchange('OFFER');
    const id = randomUUID();
    const refusal = decide('DECLINE', id);
    expect(decide('DECLINE', id)).toEqual(refusal);
    expect(() => decide('ACCEPT', id)).toThrow();
    p.exchange('DECLINED');
    p.exchange('NO_OFFER');
    expect(p.prior()).toHaveLength(0);
    const second = p.propose();
    p.exchange('OFFER');
    const unchanged = p.local.db.serialize();
    expect(decide('DECLINE', id)).toEqual(refusal);
    expect(() => decide('ACCEPT', id)).toThrow();
    expect(() => second.decide('ACCEPT', id)).toThrow();
    expect(p.local.db.serialize().equals(unchanged)).toBe(true);
    second.decide('ACCEPT');
    p.blockAssignment();
    p.exchange('WITHDRAW');
    expect(p.prior()).toHaveLength(0);
    expect(() => p.propose()).toThrow();
  });

  it('withdraws an obsolete proposal despite a peer refusal using an occupied host ID', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-refusal-'));
    directories.push(temp);
    const p = paired(temp.path);
    const id = randomUUID();
    const receipt = p.time(id);
    const { decide } = p.propose();
    p.exchange('OFFER');
    const refusal = decide('DECLINE', id);
    const before = p.host.db.serialize();
    expect(p.answer).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.host.db.serialize().equals(before)).toBe(true);
    p.time();
    p.reopen();
    p.exchange('WITHDRAW');
    expect(decide('DECLINE', id)).toEqual(refusal);
    expect(p.prior()).toHaveLength(0);
    expect(p.source().versions[1]!.parts.some((body) => body.includes(receipt.commandId))).toBe(
      true,
    );
    p.propose();
    p.exchange('OFFER');
  });

  it('invalidates an offer when an additional receipt changes only the frontier', () => {
    const p = paired();
    p.time();
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    const before = p.source();
    p.time();
    const after = p.source();
    expect(before.target.point.versionIndex + 1).toBe(after.target.point.versionIndex);
    expect(s.parseCanonicalObject(after.versions.at(-1)!.recordJson)['checkpoint']).toEqual(
      s.parseCanonicalObject(before.versions.at(-1)!.recordJson)['checkpoint'],
    );
    p.exchange('WITHDRAW');
    expect(p.prior()).toHaveLength(0);
  });

  it('persists and checks the promised bytes first, then catches up without replay or replacing previous receipts', () => {
    const p = paired();
    const { decide } = p.propose();
    p.exchange('OFFER');
    const command = randomUUID();
    const decision = decide('ACCEPT', command);
    const lost = p.answer();
    expect(lost.kind).toBe('STORE');
    expect(p.prior()).toHaveLength(0);
    const first = p.time();
    expect(p.answer()).toEqual(lost);
    p.receive(lost);
    const prefix = p.prior();
    expect(prefix).toHaveLength(1);
    p.receive(lost);
    expect(p.prior()).toEqual(prefix);
    expect(decide('ACCEPT', command)).toEqual(decision);
    const lostAck = p.poll().report.body.receipt;
    expect(lostAck).not.toBeNull();
    expect(p.poll().report.body.receipt).toEqual(lostAck);
    p.exchange('RECHECK');
    p.exchange('STORE');
    const second = p.time();
    p.exchange('RECHECK');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const retained = p.prior();
    expect(retained.slice(0, 1)).toEqual(prefix);
    expect(retained).toHaveLength(3);
    const db = p.local.db;
    for (const receipt of [first, second])
      expect(s.canonical(retained)).toContain(receipt.receiptId);
    expect(s.canonical(retained)).not.toContain('campaign-only');
    for (const table of [
      'campaign',
      'campaign_lobby_event',
      'campaign_private_owner',
      'campaign_checkpoint_version',
    ])
      expect(db.prepare('SELECT * FROM ' + table).all()).toEqual([]);
    const snapshot = db.serialize();
    p.exchange('CONFIRMED');
    expect(db.serialize().equals(snapshot)).toBe(true);
    expect(p.host.db.prepare('SELECT * FROM campaign_lobby_event').all()).toHaveLength(2);
    expect(() => p.propose()).toThrow();
  });

  it.each(['foreign campaign', 'changed bytes', 'different receipts'] as const)(
    'freezes both sides after %s and preserves evidence after a file reopen',
    (damage) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-replica-'));
      directories.push(temp);
      const dir = temp.path;
      const p = paired(dir);
      p.time();
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.reopen();
      p.exchange('CONFIRMED');
      const local = p.local.db;
      const last = p.prior().length;
      const record = local
        .prepare<[number], { version_json: string }>(
          'SELECT version_json FROM replica_retained_version WHERE version_index=?',
        )
        .get(last)!;
      const item = s.parseCanonicalObject(record.version_json);
      const root = s.parseCanonicalObject(s.text(item['recordJson']));
      if (damage === 'changed bytes') item['contentJson'] = s.text(item['contentJson']) + ' ';
      if (damage === 'foreign campaign') root['campaignId'] = randomUUID();
      if (damage === 'different receipts')
        root['acceptedReceiptFrontier'] = s.parseCanonicalObject(
          p.source().versions[0]!.recordJson,
        )['acceptedReceiptFrontier'];
      item['recordJson'] = s.canonical(root);
      local
        .prepare('UPDATE replica_retained_version SET version_json=? WHERE version_index=?')
        .run(s.canonical(item), last);
      const evidence = p.prior();
      p.reopen();
      p.exchange('DIVERGENT');
      p.reopen();
      expect(p.time).toThrow();
      let entered = false;
      const previous = p.host.db.serialize();
      expect(() =>
        commitCampaignCheckpoint(p.host.db, p.campaignId, () => {
          entered = true;
        }),
      ).toThrow();
      expect(entered).toBe(false);
      expect(() =>
        advanceRevisions(
          p.host.db,
          { entity: 'campaign', entityId: p.campaignId },
          { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
        ),
      ).toThrow();
      expect(p.host.db.serialize().equals(previous)).toBe(true);
      p.exchange('DIVERGENT');
      expect(p.prior()).toEqual(evidence);
      expect(p.host.db.prepare('SELECT * FROM campaign_lobby_event').all()).toHaveLength(1);
    },
  );

  it('delivers a lost veto only to its registered offer when missing bytes prevent reports', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'replica-veto-'));
    directories.push(temp);
    const p = paired(temp.path);
    const unknown = snapshot(p.local);
    const { offer, decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const read = () => readReplicaVeto(p.host.db, p.server);
    expect(read()).toBeNull();
    p.host.db.exec("UPDATE campaign_replica_source SET content_json='{}'");
    const lost = p.answer();
    if (lost.kind !== 'DIVERGENT') throw new Error('Expected a host veto');
    p.local.db.exec('DELETE FROM replica_retained_version');
    p.reopen();
    expect(p.poll).toThrow('UNAVAILABLE');
    const damaged = snapshot(p.local);
    const host = p.host.db.serialize();
    expect(() =>
      readReplicaVeto(p.host.db, {
        ...p.server,
        current: () => {
          throw new Error('Expired OPEN');
        },
      }),
    ).toThrow();
    const veto = read();
    if (!veto) throw new Error('Missing host veto');
    expect(veto).toEqual({ offerHash: proofHash(offer), conflict: lost.conflict });
    expect(p.host.db.serialize().equals(host)).toBe(true);
    const deliver = () => p.receive({ kind: 'DIVERGENT', conflict: veto.conflict });

    unknown();
    p.reopen();
    const empty = p.local.db.serialize();
    expect(deliver).toThrow('UNAVAILABLE');
    expect(p.local.db.serialize().equals(empty)).toBe(true);
    assertNoReplicaFailure(p.local.db, p.campaignId);

    damaged();
    p.reopen();
    expect(p.poll).toThrow('UNAVAILABLE');
    deliver();
    p.reopen();
    expect(() => assertNoReplicaFailure(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
    expect(p.poll().report.body.conflict).toEqual(veto.conflict);
    const frozen = p.local.db.serialize();
    deliver();
    expect(p.local.db.serialize().equals(frozen)).toBe(true);
    expect(p.prior()).toHaveLength(0);
    expect(read()).toEqual(veto);
  });

  it('endorses an existing peer veto without a new report or journal entry', () => {
    const p = paired();
    const { offer, decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    p.local.db.exec("UPDATE replica_retained_version SET version_json='{}'");
    const reply = p.answer();
    if (reply.kind !== 'DIVERGENT') throw new Error('Expected a peer veto');
    expect(reply.conflict.body.side).toBe('peer');
    const before = p.host.db.serialize();
    const veto = readReplicaVeto(p.host.db, p.server);
    expect(veto).toMatchObject({
      offerHash: proofHash(offer),
      conflict: { body: { side: 'host', evidenceHash: proofHash(reply.conflict) } },
    });
    expect(p.host.db.serialize().equals(before)).toBe(true);
  });

  it('preserves the independent host fence when a failed command rolls back before sync', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-rollback-'));
    directories.push(temp);
    const p = paired(temp.path);
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const normal = p.source().versions[0]!.contentJson;
    const replace = p.host.db.prepare(
      'UPDATE campaign_replica_source SET content_json=? WHERE version_index=1',
    );
    replace.run('{}');
    expect(p.time).toThrow();
    replace.run(normal);
    p.reopen();
    expect(p.time).toThrow();
    expect(p.answer).toThrow();
    expect(p.host.db.prepare('SELECT * FROM campaign_lobby_event').all()).toHaveLength(0);
  });

  it.each(['local', 'host'] as const)(
    're-proves damage after %s failed to commit FREEZE',
    (site) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-freeze-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const db = p[site].db;
      if (site === 'local') {
        const record = db
          .prepare<[], { version_json: string }>(
            'SELECT version_json FROM replica_retained_version',
          )
          .get()!;
        const item = s.parseCanonicalObject(record.version_json);
        item['contentJson'] = '{}';
        db.prepare('UPDATE replica_retained_version SET version_json=?').run(s.canonical(item));
      } else {
        db.prepare("UPDATE campaign_replica_source SET content_json='{}'").run();
      }
      db.exec(
        "CREATE TEMP TRIGGER fail_freeze BEFORE INSERT ON replica_storage_event BEGIN SELECT RAISE(ABORT,'write interrupted'); END",
      );
      const damaged = db.serialize();
      expect(p.answer).toThrow();
      expect(db.serialize().equals(damaged)).toBe(true);
      p.reopen();
      p.exchange('DIVERGENT');
      p.reopen();
      expect(p.time).toThrow();
      p.exchange('DIVERGENT');
    },
  );

  it('refuses to extend a damaged host prefix even before the next peer check', () => {
    const p = paired();
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const normal = p.source();
    const retained = p.prior();
    p.host.db
      .prepare("UPDATE campaign_replica_source SET content_json='{}' WHERE version_index=1")
      .run();
    const damaged = p.host.db.serialize();
    expect(p.time).toThrow();
    expect(p.host.db.serialize().equals(damaged)).toBe(true);
    p.exchange('DIVERGENT');
    p.host.db
      .prepare('UPDATE campaign_replica_source SET content_json=? WHERE version_index=1')
      .run(normal.versions[0]!.contentJson);
    expect(p.time).toThrow();
    p.exchange('DIVERGENT');
    expect(p.prior()).toEqual(retained);
  });

  it('refuses unproven gaps, expired guards and incorrect targets without writes', () => {
    const p = paired();
    const { report, challengeId, binding } = p.poll();
    const cmd = {
      assignmentId: randomUUID(),
      commandId: randomUUID(),
      target: p.source().target,
      binding,
    };
    const before = p.host.db.serialize();
    const run = (c: string, order: AssignmentCommand) =>
      assignReplica(p.host.db, p.server, order, c, report, allow);
    expect(() => run(randomUUID(), cmd)).toThrow();
    expect(() =>
      run(challengeId, { ...cmd, target: { ...cmd.target, versionsHash: 'f'.repeat(64) } }),
    ).toThrow();
    expect(() =>
      assignReplica(
        p.host.db,
        {
          ...p.server,
          current: () => {
            throw new Error('offline');
          },
        },
        cmd,
        challengeId,
        report,
        allow,
      ),
    ).toThrow();
    expect(p.host.db.serialize().equals(before)).toBe(true);
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    const delivery = p.answer();
    if (delivery.kind !== 'STORE') throw new Error('Expected bytes');
    const local = p.local.db;
    const previous = local.serialize();
    expect(() =>
      receiveReplicaDelivery(local, { ...p.client, acceptBaseline: () => false }, delivery),
    ).toThrow();
    expect(() => p.receive({ ...delivery, versions: [] })).toThrow();
    expect(local.serialize().equals(previous)).toBe(true);
    p.receive(delivery);
    p.exchange('CONFIRMED');
    local.exec('DELETE FROM replica_retained_version');
    expect(p.poll).toThrow();
    p.time();
    expect(p.prior()).toHaveLength(0);
  });

  it.each(['header', 'part', 'two histories'] as const)(
    'blocks a restored accepted area after withdrawal without reviving it (%s)',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'replica-closed-area-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, offer, decide } = p.propose();
      p.exchange('OFFER');
      const decision = decide('ACCEPT');
      const restore = [snapshot(p.host), snapshot(p.local)];
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const earlier = p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      type Row = Record<string, string | number>;
      const versions = p.local.db
        .prepare<[], Row>('SELECT * FROM replica_retained_version ORDER BY version_index')
        .all();
      const parts = p.local.db
        .prepare<[], Row>(
          "SELECT * FROM replica_content_part WHERE side='peer' ORDER BY first_version,part_hash",
        )
        .all();
      expect(versions.map((row) => row['storage_sequence'])).toEqual([3, 5]);
      expect(parts.length).toBeGreaterThan(0);

      for (const reset of restore) reset();
      p.reopen();
      expect(p.time().receiptId).not.toBe(earlier.receiptId);
      p.exchange('WITHDRAW');
      const local = () => p.local.db.transaction(() => readReplicaJournal(p.local.db)).deferred();
      const closed = local().assignments.get(cmd.assignmentId)!;
      expect(closed.withdrawal).toBeTruthy();
      const participate = () => assertReplicaParticipation(p.local.db, p.campaignId);
      participate();
      const replacement = phase === 'two histories' ? p.propose() : null;
      if (replacement) {
        p.exchange('OFFER');
        replacement.decide('ACCEPT');
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      const other = replacement && local().assignments.get(replacement.cmd.assignmentId);
      const { db } = p.local;
      if (phase !== 'part') {
        const insert = db.prepare(
          'INSERT INTO replica_retained_version VALUES (@assignment_id,@version_index,@storage_sequence,@version_json)',
        );
        for (const row of replacement ? versions : versions.slice(0, 1)) insert.run(row);
      }
      if (phase !== 'header') {
        const insert = db.prepare(
          'INSERT INTO replica_content_part VALUES (@side,@owner_id,@part_hash,@first_version,@body_json,@placement_json)',
        );
        for (const row of replacement ? parts : parts.slice(0, 1)) insert.run(row);
      }
      expect(db.pragma('foreign_key_check')).toEqual([]);
      const retained = p.prior();
      const remaining = () =>
        p.local.db
          .prepare(
            "SELECT * FROM replica_content_part WHERE side='peer' ORDER BY owner_id,part_hash",
          )
          .all();
      const bytes = remaining();
      p.reopen();
      if (phase === 'header') expect(participate).toThrow('UNAVAILABLE');
      if (phase === 'part') p.receive({ kind: 'WITHDRAW', withdrawal: closed.withdrawal! });
      const { report } = p.poll();
      expect(report.body).toMatchObject({
        decision,
        withdrawal: closed.withdrawal,
        receipt: null,
        conflict: { body: { side: 'peer', offerHash: proofHash(offer) } },
      });
      const reply = p.exchange('DIVERGENT');
      p.reopen();
      expect(p.time).toThrow();
      expect(participate).toThrow('UNAVAILABLE');
      expect(p.exchange('DIVERGENT')).toEqual(reply);
      expect(local().assignments.get(cmd.assignmentId)).toEqual({
        ...closed,
        conflict: report.body.conflict,
      });
      if (replacement) expect(local().assignments.get(replacement.cmd.assignmentId)).toEqual(other);
      expect(p.prior()).toEqual(retained);
      expect(remaining()).toEqual(bytes);
    },
  );

  it('communicates a host veto even when its comparison index cannot be represented', () => {
    const p = paired();
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    const { db } = p.host;
    db.exec(`INSERT INTO campaign_checkpoint_version
      SELECT v.campaign_id,9007199254740993,v.record_json,v.version_hash,v.signature
      FROM campaign_checkpoint_version v JOIN campaign_checkpoint_head h USING(campaign_id,version_index);
      UPDATE campaign_checkpoint_head SET version_index=9007199254740993;`);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(readReplicaChallenge(db, p.server, randomUUID()).comparisonIndex).toBeNull();
    expect(() => assertReplicaWritable(db, p.campaignId)).toThrow('UNAVAILABLE');
    p.exchange('DIVERGENT');
    expect(readReplicaVeto(db, p.server)).not.toBeNull();
    expect(() => assertNoReplicaFailure(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
    expect(
      db
        .prepare('SELECT CAST(version_index AS TEXT) AS original FROM campaign_checkpoint_head')
        .get(),
    ).toEqual({ original: '9007199254740993' });
  });

  it('keeps the original integer evidence when a retained row moves outside the safe range', () => {
    const p = paired();
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    p.local.db.exec('UPDATE replica_retained_version SET version_index=9007199254740993');
    p.exchange('DIVERGENT');
    expect(p.time).toThrow();
    expect(
      p.local.db
        .prepare('SELECT CAST(version_index AS TEXT) AS original FROM replica_retained_version')
        .get(),
    ).toEqual({ original: '9007199254740993' });
  });

  it.each([
    ['peer', 'obligation'],
    ['host', 'obligation'],
    ['peer', 'successor'],
    ['host', 'successor'],
    ['host', 'missing source'],
  ] as const)(
    'compares a surviving authentic %s row to its %s after a gap',
    async (side, proof) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-branches-'));
      directories.push(temp);
      const p = paired(temp.path);
      const host = p.host.db;
      const alternate = join(temp.path, 'branch.sqlite');
      await host.backup(alternate);
      // Both branches originate from the same registered installation before
      // any offer. Repeating the same in-game time creates distinct receipts.
      const branch = openPersistenceDatabase(alternate);
      const alternateVersions = (() => {
        try {
          expect(
            initializeReplicaStorage(branch, {
              kind: 'FILE',
              path: host.name + '.witness',
              fresh: false,
            }),
          ).not.toBeNull();
          p.host.db = branch;
          p.time();
          p.time();
          return p.source().versions;
        } finally {
          p.host.db = host;
          branch.close();
        }
      })();
      p.time();
      p.time();
      const other = alternateVersions[2]!;
      if (proof === 'successor') p.time();
      expect(p.source().versions[2]!.sourceHash).not.toBe(other.sourceHash);
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      // Install an intact alternate third version, including precisely its
      // own parts. Only the surrounding authenticated links distinguish it.
      const storage = side === 'peer' ? p.local.db : host;
      const owner = storage
        .prepare<[string], { owner_id: string }>(
          'SELECT owner_id FROM replica_content_part WHERE side=? AND first_version=3',
        )
        .get(side)!.owner_id;
      storage
        .prepare('DELETE FROM replica_content_part WHERE side=? AND first_version=3')
        .run(side);
      insertBackupParts(storage, side, owner, alternateVersions, other.parts);
      if (side === 'peer') {
        p.local.db.exec('DELETE FROM replica_retained_version WHERE version_index=2');
        p.local.db
          .prepare('UPDATE replica_retained_version SET version_json=? WHERE version_index=3')
          .run(s.canonical(replicaVersionHeader(other)));
      } else {
        host.exec('DELETE FROM campaign_replica_source WHERE version_index=2');
        host
          .prepare(
            'UPDATE campaign_checkpoint_version SET record_json=?,version_hash=?,signature=? WHERE version_index=3',
          )
          .run(other.recordJson, s.sha(other.recordJson), other.versionSignature);
        if (proof === 'missing source')
          host.exec('DELETE FROM campaign_replica_source WHERE version_index=3');
        else
          host
            .prepare(
              `UPDATE campaign_replica_source SET previous_source_hash=?,content_json=?,source_hash=?,signature=?,head_signature=?
        WHERE version_index=3`,
            )
            .run(
              other.previousSourceHash,
              other.contentJson,
              other.sourceHash,
              other.sourceSignature,
              other.headSignature,
            );
      }
      const prior = p.prior();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side } } });
      p.reopen();
      expect(p.time).toThrow();
      p.exchange('DIVERGENT');
      expect(p.prior()).toEqual(prior);
    },
  );

  it.each([
    ['host', 1, 'split'],
    ['peer', 1, 'split'],
    ['host', 1, 'together'],
    ['peer', 1, 'together'],
    ['host', 3, 'together'],
    ['peer', 3, 'together'],
    ['host', 3, 'split'],
    ['peer', 3, 'split'],
    ['host', 3, 'seal'],
    ['peer', 3, 'seal'],
  ] as const)(
    'detects damage on %s at version %i despite missing version 2 (%s delivery)',
    (side, index, batch) => {
      const p = paired();
      if (batch !== 'split') {
        p.time();
        p.time();
      }
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      if (batch === 'split') {
        p.exchange('STORE');
        p.exchange('CONFIRMED');
        p.time();
        p.time();
      }
      const original = p.source().versions[index - 1]!;
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      expect(p.prior()).toHaveLength(3);

      const host = p.host.db;
      const peer = p.local.db;
      if (side === 'host') host.exec('DELETE FROM campaign_replica_source WHERE version_index=2');
      else peer.exec('DELETE FROM replica_retained_version WHERE version_index=2');
      const hostBefore = host.serialize();
      const peerBefore = peer.serialize();
      if (side === 'host') p.exchange('UNVERIFIED');
      else expect(p.poll).toThrow();
      expect(host.serialize().equals(hostBefore)).toBe(true);
      expect(peer.serialize().equals(peerBefore)).toBe(true);

      const seal = '!'.repeat(original.sourceSignature.length);
      if (side === 'host') {
        if (batch === 'seal')
          host
            .prepare('UPDATE campaign_replica_source SET signature=? WHERE version_index=?')
            .run(seal, index);
        else
          host
            .prepare("UPDATE campaign_replica_source SET content_json='{}' WHERE version_index=?")
            .run(index);
      } else {
        const damaged =
          batch === 'seal'
            ? { ...original, sourceSignature: seal }
            : { ...original, contentJson: '{}' };
        peer
          .prepare('UPDATE replica_retained_version SET version_json=? WHERE version_index=?')
          .run(s.canonical(replicaVersionHeader(damaged)), index);
      }
      const retained = p.prior();
      const reply = p.exchange('DIVERGENT');
      if (reply.kind !== 'DIVERGENT') throw new Error('Expected evidence of divergence');
      expect(reply.conflict.body.side).toBe(side);
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(reply);
      expect(p.prior()).toEqual(retained);
    },
  );
});
