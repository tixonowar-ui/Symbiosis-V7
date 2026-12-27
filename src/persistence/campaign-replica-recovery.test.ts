import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  connected,
  directories,
  installation,
  paired,
  snapshot,
} from '../../tests/fixtures/replica-sites.js';
import { openPersistenceDatabase } from './database.js';
import { initializeReplicaStorage, replicaStorageGenesis } from './replica-storage-witness.js';
import { sealImport } from './gm-character-import.js';
import { makeReplicaProof, proofHash } from './campaign-replica-claims.js';
import { answerReplicaReport, readReplicaChallenge } from './campaign-replica-sender.js';
import { replicaVersionHeader } from './campaign-replica-parts.js';
import {
  assertReplicaParticipation,
  assertReplicaWritable,
  readReplicaJournal,
} from './campaign-replica-journal.js';
import { networkApplicationStorage as s } from './network-local-application.js';

type Pair = ReturnType<typeof paired>;

function assignment({ db }: Pair['host'], id: string) {
  const a = db.transaction(() => readReplicaJournal(db).assignments.get(id)).deferred();
  if (!a) throw new Error('Missing assignment');
  return a;
}

function expectHostConflict(p: Pair, id: string, { challengeId, report } = p.poll()) {
  const previous = assignment(p.host, id);
  const retained = p.prior();
  const reply = answerReplicaReport(p.host.db, p.server, challengeId, report);
  if (reply.kind !== 'DIVERGENT') throw new Error(`Expected DIVERGENT, got ${reply.kind}`);
  expect(reply.conflict.body.side).toBe('host');
  p.receive(reply);
  expect(p.time).toThrow();
  p.reopen();
  expect(p.time).toThrow();
  expect(assignment(p.host, id)).toEqual({ ...previous, conflict: reply.conflict });
  expect(p.poll().report.body.conflict).toEqual(reply.conflict);
  expect(p.exchange('DIVERGENT')).toEqual(reply);
  expect(p.prior()).toEqual(retained);
}

function expectUnverified(p: Pair, { challengeId, report } = p.poll()) {
  const host = p.host.db.serialize();
  const peer = p.local.db.serialize();
  const reply = answerReplicaReport(p.host.db, p.server, challengeId, report);
  expect(reply.kind).toBe('UNVERIFIED');
  p.receive(reply);
  expect(p.host.db.serialize().equals(host)).toBe(true);
  expect(p.local.db.serialize().equals(peer)).toBe(true);
}

// The same installation can restore two independently valid histories.
// A shorter matching backup alone establishes no conflict.
function forkAtSecond() {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-positions-'));
  directories.push(temp);
  const p = paired(temp.path);
  const restore = snapshot(p.host);
  p.time();
  const other = p.source().versions[1]!;
  restore();
  p.reopen();
  p.time();
  const second = p.source().versions[1]!;
  expect(second.sourceHash).not.toBe(other.sourceHash);
  return { p, other, second };
}

function writeHead(p: Pair, version: ReturnType<Pair['source']>['versions'][number], index = 2) {
  p.host.db
    .prepare(
      'UPDATE campaign_checkpoint_head SET version_index=?,version_hash=?,signature=? WHERE campaign_id=?',
    )
    .run(index, s.sha(version.recordJson), version.headSignature, p.campaignId);
}

describe('independent commitments inside a single delivery', () => {
  it.each(['pending', 'confirmed'] as const)(
    'compares a repeated %s STORE to an authentic intermediate row despite a lost tip',
    (phase) => {
      const { p, other } = forkAtSecond();
      p.time();
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      const delivery = p.exchange('STORE');
      if (phase === 'confirmed') p.exchange('CONFIRMED');
      const db = p.local.db;
      db.exec(`DELETE FROM replica_retained_version WHERE version_index=3;
        DELETE FROM replica_content_part WHERE side='peer' AND first_version=3`);
      expect(() => p.receive(delivery)).toThrow();
      expect(assignment(p.local, cmd.assignmentId).conflict).toBeNull();
      db.exec("DELETE FROM replica_content_part WHERE side='peer' AND first_version=2");
      for (const json of other.parts)
        db.prepare("INSERT INTO replica_content_part VALUES ('peer',?,?,2,?)").run(
          cmd.assignmentId,
          s.sha(json),
          json,
        );
      db.prepare('UPDATE replica_retained_version SET version_json=? WHERE version_index=2').run(
        s.canonical(replicaVersionHeader(other)),
      );
      expect(p.poll).toThrow();
      const prior = p.prior();
      p.receive(delivery);
      p.reopen();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
      expect(p.time).toThrow();
      expect(p.prior()).toEqual(prior);
    },
  );

  it.each(['matching', 'different'] as const)(
    'checks a %s boundary inside a known SEND even after the host loses its tip',
    (branch) => {
      const { p, other, second } = forkAtSecond();
      p.time();
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const db = p.host.db;
      const replacement = branch === 'different' ? other : second;
      writeHead(p, replacement);
      db.exec(`DELETE FROM campaign_replica_source WHERE version_index=3;
        DELETE FROM campaign_checkpoint_version WHERE version_index=3;
        DELETE FROM replica_content_part WHERE side='host' AND first_version=3`);
      db.prepare(
        'UPDATE campaign_checkpoint_version SET record_json=?,version_hash=?,signature=? WHERE version_index=2',
      ).run(replacement.recordJson, s.sha(replacement.recordJson), replacement.versionSignature);
      db.prepare(
        'UPDATE campaign_replica_source SET previous_source_hash=?,content_json=?,source_hash=?,signature=?,head_signature=? WHERE version_index=2',
      ).run(
        replacement.previousSourceHash,
        replacement.contentJson,
        replacement.sourceHash,
        replacement.sourceSignature,
        replacement.headSignature,
      );
      db.exec("DELETE FROM replica_content_part WHERE side='host' AND first_version=2");
      for (const json of replacement.parts)
        db.prepare("INSERT INTO replica_content_part VALUES ('host',?,?,2,?)").run(
          p.campaignId,
          s.sha(json),
          json,
        );
      const request = p.poll();
      expect(request.report.body.retained?.boundary?.index).toBe(2);
      expect(request.report.body.retained?.obligation).toEqual(
        assignment(p.host, cmd.assignmentId).writes.at(-1)?.obligation,
      );
      if (branch === 'matching') expectUnverified(p, request);
      else expectHostConflict(p, cmd.assignmentId, request);
    },
  );

  it.each(['sync', 'write', 'older'] as const)(
    'compares the separately sealed head to a complete promised prefix on %s',
    (path) => {
      const { p, other, second } = forkAtSecond();
      const first = p.source().versions[0]!;
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      if (path === 'older') {
        writeHead(p, first, 1);
        expectUnverified(p);
      } else {
        writeHead(p, other);
        if (path === 'sync')
          expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'host' } } });
        else expect(() => assertReplicaWritable(p.host.db, p.campaignId)).toThrow();
      }
      writeHead(p, second);
      p.reopen();
      if (path === 'older') expect(p.time).not.toThrow();
      else expect(p.time).toThrow();
    },
  );
});

describe('replica recovery across independent backups', () => {
  it.each(['PENDING', 'ACCEPT'] as const)(
    'restores a withdrawal instead of sending a previously %s offer again',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-withdrawn-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      if (phase === 'ACCEPT') decide('ACCEPT');
      const beforeWithdrawal = snapshot(p.host);
      p.time();
      const closed = p.exchange('WITHDRAW');
      if (closed.kind !== 'WITHDRAW') throw new Error('Expected withdrawal');
      beforeWithdrawal();
      p.reopen();
      const peer = p.local.db.serialize();
      expect(p.poll().report.body).toMatchObject({
        withdrawal: closed.withdrawal,
        decision: null,
        receipt: null,
      });
      expect(p.exchange('WITHDRAW')).toEqual(closed);
      expect(p.local.db.serialize().equals(peer)).toBe(true);
      p.reopen();
      expect(assignment(p.host, cmd.assignmentId)).toMatchObject({
        withdrawal: closed.withdrawal,
        writes: [],
        pending: null,
        confirmed: null,
      });
      p.exchange('NO_OFFER');
      expect(p.prior()).toHaveLength(0);
      const current = p.propose();
      p.exchange('OFFER');
      const prior = p.local.db.serialize();
      p.receive(closed);
      expect(p.local.db.serialize().equals(prior)).toBe(true);
      expect(p.answer().kind).toBe('OFFER');
      current.decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      expect(assignment(p.host, cmd.assignmentId).writes).toHaveLength(0);
      expect(assignment(p.host, current.cmd.assignmentId).confirmed).not.toBeNull();
    },
  );

  it.each(['OPEN', 'DECLINE', 'WITHDRAW', 'REPLACEMENT'] as const)(
    'retains a signed host veto on the exact offer after the recipient restores %s',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-veto-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      const originalHost = snapshot(p.host);
      const originalPeer = snapshot(p.local);
      if (phase === 'DECLINE') {
        decide('DECLINE');
        p.exchange('DECLINED');
      }
      if (phase === 'WITHDRAW' || phase === 'REPLACEMENT') {
        decide('ACCEPT');
        p.time();
        p.exchange('WITHDRAW');
      }
      const newer = phase === 'REPLACEMENT' ? p.propose() : null;
      if (newer) p.exchange('OFFER');
      const restore = snapshot(p.local);
      originalHost();
      originalPeer();
      p.reopen();
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      p.host.db
        .prepare("UPDATE campaign_replica_source SET content_json='{}' WHERE version_index=1")
        .run();
      restore();
      p.reopen();
      const prior = assignment(p.local, cmd.assignmentId);
      const other = newer ? assignment(p.local, newer.cmd.assignmentId) : null;
      const result = p.answer();
      if (result.kind !== 'DIVERGENT') throw new Error('Expected signed host conflict');
      const invalid = { ...result, conflict: { ...result.conflict, signature: 'invalid' } };
      const untouched = p.local.db.serialize();
      expect(() => p.receive(invalid)).toThrow();
      expect(p.local.db.serialize().equals(untouched)).toBe(true);
      assertReplicaParticipation(p.local.db, p.campaignId);
      p.receive(result);
      p.reopen();
      expect(() => assertReplicaParticipation(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
      expect(assignment(p.local, cmd.assignmentId)).toEqual({
        ...prior,
        conflict: result.conflict,
      });
      if (newer) expect(assignment(p.local, newer.cmd.assignmentId)).toEqual(other);
      const frozen = p.local.db.serialize();
      const report = p.poll().report;
      expect(report.body.conflict).toEqual(result.conflict);
      expect(report.body.decision).toEqual(prior.withdrawal ? null : prior.decision);
      expect(report.body.withdrawal ?? null).toEqual(prior.withdrawal);
      expect(p.exchange('DIVERGENT')).toEqual(result);
      expect(p.local.db.serialize().equals(frozen)).toBe(true);
      expect(p.prior()).toHaveLength(0);
    },
  );

  it.each(['withdrawn', 'replacement', 'confirmed replacement', 'missing assignment'] as const)(
    'redelivers a lost host veto for a withdrawn offer after restoring the peer (%s)',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-veto-replay-'));
      directories.push(temp);
      const p = paired(temp.path);
      const beforeOffer = snapshot(p.host);
      const beforeDelivery = snapshot(p.local);
      const { cmd, offer, decide } = p.propose();
      p.exchange('OFFER');
      const host = snapshot(p.host);
      const peer = snapshot(p.local);
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const first = p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const retained = snapshot(p.local);
      host();
      peer();
      p.reopen();
      expect(p.time().receiptId).not.toBe(first.receiptId);
      p.exchange('WITHDRAW');
      const newer = phase.endsWith('replacement') ? p.propose() : null;
      if (newer) {
        p.exchange('OFFER');
        if (phase === 'confirmed replacement') {
          newer.decide('ACCEPT');
          p.exchange('STORE');
          p.exchange('CONFIRMED');
        }
      }
      const original = assignment(p.local, cmd.assignmentId);
      const other = newer ? assignment(p.local, newer.cmd.assignmentId) : null;
      const previous = p.prior();
      const withdrawn = snapshot(p.local);
      if (phase === 'missing assignment') beforeOffer();
      retained();
      p.reopen();
      if (phase === 'missing assignment') p.time();
      const lost = p.answer();
      if (lost.kind !== 'DIVERGENT') throw new Error('Expected host veto');
      expect(lost.conflict.body).toMatchObject({ side: 'host', offerHash: proofHash(offer) });
      if (phase === 'withdrawn') {
        beforeDelivery();
        p.reopen();
        expectUnverified(p);
      }
      withdrawn();
      p.reopen();
      const frozen = p.host.db.serialize();
      assertReplicaParticipation(p.local.db, p.campaignId);
      expect(readReplicaChallenge(p.host.db, p.server, randomUUID()).offerHash).toBe(
        proofHash(offer),
      );
      expect(p.poll().report.body.offerHash).toBe(
        phase === 'confirmed replacement' ? proofHash(newer!.offer) : proofHash(offer),
      );
      expect(p.exchange('DIVERGENT')).toEqual(lost);
      p.reopen();
      expect(() => assertReplicaParticipation(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
      expect(assignment(p.local, cmd.assignmentId)).toEqual({
        ...original,
        conflict: lost.conflict,
      });
      if (newer) expect(assignment(p.local, newer.cmd.assignmentId)).toEqual(other);
      const blocked = p.local.db.serialize();
      expect(p.exchange('DIVERGENT')).toEqual(lost);
      expect(p.local.db.serialize().equals(blocked)).toBe(true);
      expect(p.host.db.serialize().equals(frozen)).toBe(true);
      expect(p.prior()).toEqual(previous);
    },
  );

  it.each(['accepted', 'withdrawn'] as const)(
    'replays the peer veto on a restored %s branch without changing the host journal',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-peer-veto-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, offer, decide } = p.propose();
      p.exchange('OFFER');
      // Give the other branch its own independent failure marker.
      const original = p.local.db;
      const path = join(temp.path, 'other.sqlite');
      writeFileSync(path, original.serialize());
      copyFileSync(original.name + '.witness', path + '.witness');
      if (phase === 'accepted') decide('ACCEPT');
      else {
        p.time();
        p.exchange('WITHDRAW');
      }
      const prior = assignment(p.local, cmd.assignmentId);
      const branch = openPersistenceDatabase(path);
      try {
        const witness = path + '.witness';
        expect(
          initializeReplicaStorage(branch, { kind: 'FILE', path: witness, fresh: false }),
        ).not.toBeNull();
        p.local.db = branch;
        decide('ACCEPT');
        const insert = branch.prepare("INSERT INTO replica_retained_version VALUES (?,1,1,'{}')");
        insert.run(cmd.assignmentId);
        const reply = p.answer();
        expect(reply).toMatchObject({ kind: 'DIVERGENT', conflict: { body: { side: 'peer' } } });
        expect(p.answer()).toEqual(reply);
      } finally {
        p.local.db = original;
        branch.close();
      }
      p.reopen();
      const frozen = p.host.db.serialize();
      const signed = assignment(p.host, cmd.assignmentId).conflict!;
      assertReplicaParticipation(p.local.db, p.campaignId);
      const replay = p.exchange('DIVERGENT');
      if (replay.kind !== 'DIVERGENT') throw new Error('Expected veto');
      if (phase === 'accepted') expect(replay.conflict).toEqual(signed);
      else
        expect(replay.conflict.body).toMatchObject({
          side: 'host',
          offerHash: proofHash(offer),
          evidenceHash: proofHash(signed),
        });
      p.reopen();
      expect(() => assertReplicaParticipation(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
      expect(assignment(p.local, cmd.assignmentId)).toEqual({
        ...prior,
        conflict: replay.conflict,
      });
      expect(p.exchange('DIVERGENT')).toEqual(replay);
      expect(p.host.db.serialize().equals(frozen)).toBe(true);
    },
  );

  it('keeps a veto scoped to the original pair and storage registration', () => {
    const p = paired();
    const local = installation();
    const principal = { ...p.server.principal, peerIdentity: local.identity };
    const { technicalSessionId } = connected({ ...p.sitesAndSession, local, principal });
    const { decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    p.exchange('STORE');
    p.exchange('CONFIRMED');
    p.host.db.exec("UPDATE campaign_replica_source SET content_json='{}' WHERE version_index=1");
    expect(p.answer().kind).toBe('DIVERGENT');
    const frozen = p.host.db.serialize();
    const other = { ...p.server, principal, technicalSessionId };
    expect(readReplicaChallenge(p.host.db, other, randomUUID())).toMatchObject({
      offerHash: null,
      comparisonIndex: null,
    });
    const { challengeId, report } = p.poll();
    const { db, ownerDeviceId: id } = p.local;
    const registration = { ...report.body.witness.registration, registrationId: randomUUID() };
    const headHash = replicaStorageGenesis(registration);
    const witness = {
      registration,
      headHash,
      registrationSignature: sealImport(db, id, 'REPLICA-STORAGE-REGISTRATION/v1', registration),
      headSignature: sealImport(db, id, 'REPLICA-STORAGE-HEAD/v1', { registration, headHash }),
    };
    const replaced = makeReplicaProof(db, id, { ...report.body, witness });
    expect(answerReplicaReport(p.host.db, p.server, challengeId, replaced)).toEqual({
      kind: 'UNVERIFIED',
    });
    expect(p.host.db.serialize().equals(frozen)).toBe(true);
    assertReplicaParticipation(p.local.db, p.campaignId);
  });

  it('keeps an existing obligation unresolved when the other installation restored a withdrawal', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-withdrawn-obligation-'));
    directories.push(temp);
    const p = paired(temp.path);
    const { cmd, decide } = p.propose();
    p.exchange('OFFER');
    decide('ACCEPT');
    const original = snapshot(p.host);
    const originalPeer = snapshot(p.local);
    p.time();
    p.exchange('WITHDRAW');
    const withdrawal = snapshot(p.local);
    original();
    originalPeer();
    p.reopen();
    expect(p.answer().kind).toBe('STORE');
    const assignmentBefore = assignment(p.host, cmd.assignmentId);
    withdrawal();
    p.reopen();
    expectUnverified(p);
    expect(assignment(p.host, cmd.assignmentId)).toEqual(assignmentBefore);
    expect(p.prior()).toHaveLength(0);
  });

  it.each(['earlier', 'later'] as const)(
    'checks a part moved %s against signed records when both manifests are lost',
    (direction) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-record-only-'));
      directories.push(temp);
      const p = paired(temp.path);
      p.time();
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const db = p.host.db;
      db.exec('DELETE FROM campaign_replica_source');
      expectUnverified(p);
      const earlier = direction === 'earlier';
      const family = earlier ? 'campaign_lobby_event' : 'campaign_creation_command';
      expect(
        db
          .prepare(
            `UPDATE replica_content_part SET first_version=? WHERE side='host'
      AND first_version=? AND json_extract(body_json,'$.family')=?`,
          )
          .run(earlier ? 1 : 2, earlier ? 2 : 1, family).changes,
      ).toBe(1);
      const retained = p.prior();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'host' } } });
      p.reopen();
      expect(p.time).toThrow();
      expect(p.prior()).toEqual(retained);
    },
  );

  it.each(['record only', 'missing host record', 'missing peer record'] as const)(
    'compares a surviving TIME part to the first possible signed frontier (%s)',
    (hole) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-first-time-'));
      directories.push(temp);
      const p = paired(temp.path);
      const restore = snapshot(p.host);
      p.time();
      const different = p
        .source()
        .versions[1]!.parts.find(
          (json) => s.parseCanonicalObject(json)['family'] === 'campaign_lobby_event',
        )!;
      restore();
      p.reopen();
      p.time();
      p.time();
      expect(p.source().versions[1]!.parts).not.toContain(different);
      const { decide, cmd } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const side = hole === 'missing peer record' ? 'peer' : 'host';
      const db = side === 'peer' ? p.local.db : p.host.db;
      if (side === 'peer') {
        db.exec('DELETE FROM replica_retained_version WHERE version_index=2');
        expect(p.poll).toThrow();
      } else {
        db.exec('DELETE FROM campaign_replica_source WHERE version_index=2');
        if (hole === 'missing host record')
          db.exec('DELETE FROM campaign_checkpoint_version WHERE version_index=2');
        expectUnverified(p);
      }
      const owner = side === 'peer' ? cmd.assignmentId : p.campaignId;
      db.prepare('INSERT INTO replica_content_part VALUES (?,?,?,2,?)').run(
        side,
        owner,
        s.sha(different),
        different,
      );
      const prior = p.prior();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side } } });
      p.reopen();
      expect(p.time).toThrow();
      expect(p.prior()).toEqual(prior);
    },
  );

  it.each(['peer', 'host'] as const)(
    'compares immutable receipts across a missing version on the %s',
    (side) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-sparse-'));
      directories.push(temp);
      const p = paired(temp.path);
      const restore = snapshot(p.host);
      p.time();
      const other = p.source().versions[1]!;
      restore();
      p.reopen();
      p.time();
      p.time();
      p.time();
      expect(p.source().versions[1]!.sourceHash).not.toBe(other.sourceHash);
      const { decide, cmd } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      // Only v4 was promised. A valid v2 from another branch has the right
      // predecessor, but its accepted TIME receipt is missing from v4.
      if (side === 'peer') {
        const db = p.local.db;
        db.exec('DELETE FROM replica_retained_version WHERE version_index=3');
        expect(p.poll).toThrow();
        db.exec("DELETE FROM replica_content_part WHERE side='peer' AND first_version=2");
        for (const json of other.parts)
          db.prepare("INSERT INTO replica_content_part VALUES ('peer',?,?,2,?)").run(
            cmd.assignmentId,
            s.sha(json),
            json,
          );
        db.prepare('UPDATE replica_retained_version SET version_json=? WHERE version_index=2').run(
          s.canonical(replicaVersionHeader(other)),
        );
      } else {
        const db = p.host.db;
        db.exec('DELETE FROM campaign_replica_source WHERE version_index IN (2,3)');
        db.exec('DELETE FROM campaign_checkpoint_version WHERE version_index=3');
        expectUnverified(p);
        db.prepare(
          'UPDATE campaign_checkpoint_version SET record_json=?,version_hash=?,signature=? WHERE version_index=2',
        ).run(other.recordJson, s.sha(other.recordJson), other.versionSignature);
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
    ['host', 'foreign'],
    ['peer', 'foreign'],
    ['peer', 'invalid'],
    ['host', 'unknown'],
  ] as const)(
    'rejects a surviving %s part with a missing manifest and %s contents',
    (side, damage) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-part-'));
      directories.push(temp);
      const p = paired(temp.path);
      p.time();
      p.time();
      const { decide, cmd } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const storage = side === 'host' ? p.host.db : p.local.db;
      if (side === 'host') {
        storage.exec('DELETE FROM campaign_replica_source WHERE version_index=2');
        expectUnverified(p);
      } else {
        storage.exec('DELETE FROM replica_retained_version WHERE version_index=2');
        expect(p.poll).toThrow();
      }
      const other = paired();
      const row = other
        .source()
        .versions[0]!.parts.find(
          (json) => s.parseCanonicalObject(json)['family'] === 'campaign_creation_command',
        )!;
      const json =
        damage === 'foreign'
          ? row
          : damage === 'invalid'
            ? '{}'
            : s.canonical({ ...s.parseCanonicalObject(row), family: 'unknown' });
      const owner = side === 'host' ? p.campaignId : cmd.assignmentId;
      storage
        .prepare('INSERT INTO replica_content_part VALUES (?,?,?,2,?)')
        .run(side, owner, s.sha(json), json);
      const prior = p.prior();
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side } } });
      p.reopen();
      expect(p.time).toThrow();
      p.exchange('DIVERGENT');
      expect(p.prior()).toEqual(prior);
    },
  );

  it.each([
    'pending',
    'confirmed',
    'shorter',
    'longer',
    'old compatible',
    'ahead compatible',
  ] as const)(
    'compares the independently retained branch to the host before syncing (%s)',
    (branch) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-branches-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      // The restored pair shares the decision and the first acknowledged point.
      const origin = [snapshot(p.host), snapshot(p.local)];
      if (branch !== 'old compatible') {
        p.time();
        if (branch === 'longer') p.time();
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      const restorePeer = snapshot(p.local);
      for (const restore of origin) restore();
      p.reopen();
      if (branch !== 'ahead compatible') {
        p.time();
        if (branch === 'shorter') p.time();
        p.exchange('STORE');
        if (branch !== 'pending') p.exchange('CONFIRMED');
      }
      restorePeer();
      p.reopen();
      const rows = p.prior();
      if (branch === 'old compatible' || branch === 'ahead compatible') {
        const host = p.host.db.serialize();
        const peer = p.local.db.serialize();
        p.exchange('UNVERIFIED');
        expect(p.host.db.serialize().equals(host)).toBe(true);
        expect(p.local.db.serialize().equals(peer)).toBe(true);
        if (branch === 'old compatible') expect(p.time).not.toThrow();
      } else {
        const result = p.exchange('DIVERGENT');
        expect(result).toMatchObject({ conflict: { body: { side: 'host' } } });
        p.reopen();
        expect(p.time).toThrow();
        expect(p.poll().report.body.conflict).toEqual(
          result.kind === 'DIVERGENT' ? result.conflict : null,
        );
        expect(p.exchange('DIVERGENT')).toEqual(result);
      }
      expect(p.prior()).toEqual(rows);
    },
  );

  it.each(['OPEN', 'DECLINE', 'WITHDRAW', 'different ACCEPT'] as const)(
    'detects divergent retained history after restoring the host to %s for the same offer',
    (phase) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-offer-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      const restoreHost = snapshot(p.host);
      const restorePeer = snapshot(p.local);
      const accepted = decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const first = p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const restoreRetained = snapshot(p.local);

      restoreHost();
      restorePeer();
      p.reopen();
      if (phase === 'DECLINE') {
        decide('DECLINE');
        p.exchange('DECLINED');
      } else if (phase === 'different ACCEPT') {
        expect(decide('ACCEPT').body.commandId).not.toBe(accepted.body.commandId);
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      const second = p.time();
      if (phase === 'WITHDRAW') p.exchange('WITHDRAW');
      expect(second.receiptId).not.toBe(first.receiptId);
      restoreRetained();
      p.reopen();
      expect(p.source().target.point.versionIndex).toBe(2);
      expect(p.prior()).toHaveLength(2);
      const request = p.poll();
      expect(request.report.body.decision).toEqual(accepted);
      expect(request.report.body.receipt?.body.target.point.versionIndex).toBe(2);
      expectHostConflict(p, cmd.assignmentId, request);
    },
  );

  it.each([1, 2])(
    'does not recreate a lost SEND or freeze on a compatible receipt for version %i',
    (version) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-lost-send-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { decide } = p.propose();
      p.exchange('OFFER');
      const restoreHost = snapshot(p.host);
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      if (version === 2) {
        p.time();
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      restoreHost();
      p.reopen();
      const request = p.poll();
      expect(request.report.body.receipt?.body.target.point.versionIndex).toBe(version);
      expectUnverified(p, request);
      p.reopen();
      expectUnverified(p);
      expect(p.time).not.toThrow();
    },
  );

  it.each(['matching', 'different'] as const)(
    'checks a %s signed boundary at 2 when the host advances to 3 and the peer holds 4',
    (boundary) => {
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-boundary-'));
      directories.push(temp);
      const p = paired(temp.path);
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      if (boundary === 'matching') p.time();
      const restoreHost = snapshot(p.host);
      if (boundary === 'different') p.time();
      const peerSecond = p.source().target.point.sourceHash;
      p.time();
      p.time();
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      restoreHost();
      p.reopen();
      if (boundary === 'different') p.time();
      expect(p.source().target.point.sourceHash === peerSecond).toBe(boundary === 'matching');
      const request = p.poll();
      expect(request.report.body.retained?.boundary?.index).toBe(2);
      expect(request.report.body.receipt?.body.target.point.versionIndex).toBe(4);
      p.time();
      expect(p.source().target.point.versionIndex).toBe(3);
      if (boundary === 'matching') {
        // Only a new poll can reveal that the third records differ.
        expectUnverified(p, request);
        expectHostConflict(p, cmd.assignmentId);
      } else expectHostConflict(p, cmd.assignmentId, request);
    },
  );

  it('freezes the accepting peer before a delayed withdrawal can hide a retained row', () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-late-withdrawal-'));
    directories.push(temp);
    const p = paired(temp.path);
    const { cmd, decide } = p.propose();
    p.exchange('OFFER');
    const decision = decide('ACCEPT');
    p.time();
    const late = p.answer();
    expect(late.kind).toBe('WITHDRAW');
    p.local.db
      .prepare("INSERT INTO replica_retained_version VALUES (?,1,1,'{}')")
      .run(cmd.assignmentId);
    const original = p.prior();
    p.receive(late);
    // Polling can itself detect damage. Check the committed event first.
    const { conflict, withdrawal } = assignment(p.local, cmd.assignmentId);
    expect(conflict?.body.side).toBe('peer');
    expect(withdrawal).toBeNull();
    p.reopen();
    expect(p.poll().report.body).toMatchObject({ decision, conflict, receipt: null });
    const result = p.exchange('DIVERGENT');
    expect(result).toEqual({ kind: 'DIVERGENT', conflict });
    p.reopen();
    expect(p.time).toThrow();
    expect(p.exchange('DIVERGENT')).toEqual(result);
    expect(p.prior()).toEqual(original);
  });

  it.each(['before send', 'lost withdrawal', 'reused command', 'reused assignment'] as const)(
    'freezes both journals on a retained row after ACCEPT before SEND (%s)',
    (phase) => {
      const lost = phase === 'lost withdrawal';
      const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-pre-send-'));
      directories.push(temp);
      const p = paired(temp.path);
      let command: string | undefined;
      if (phase === 'reused command' || phase === 'reused assignment') {
        const first = p.propose().cmd;
        p.time();
        p.exchange('WITHDRAW');
        command = phase === 'reused command' ? first.commandId : first.assignmentId;
      }
      const { cmd, decide } = p.propose();
      p.exchange('OFFER');
      const accepted = decide('ACCEPT', command);
      if (lost) {
        p.time();
        expect(p.answer().kind).toBe('WITHDRAW');
        p.reopen();
      }
      p.local.db
        .prepare("INSERT INTO replica_retained_version VALUES (?,1,1,'{}')")
        .run(cmd.assignmentId);
      const original = p.prior();
      const peer = p.poll().report.body;
      expect(peer.decision).toEqual(accepted);
      expect(peer.conflict?.body.side).toBe('peer');
      expect(peer.receipt).toBeNull();
      p.reopen();
      const previous = assignment(p.host, cmd.assignmentId);
      const { challengeId, report } = p.poll();
      const result = answerReplicaReport(p.host.db, p.server, challengeId, report);
      expect(result).toEqual({ kind: 'DIVERGENT', conflict: peer.conflict });
      p.receive(result);
      p.reopen();
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(result);
      expect(p.prior()).toEqual(original);
      const history = p.host.db
        .prepare<[], { record_json: string }>(
          'SELECT record_json FROM replica_storage_event ORDER BY sequence',
        )
        .all()
        .map((row) => s.object(s.parseCanonicalObject(row.record_json)['event']));
      expect(history.map((e) => e['kind'])).toEqual([
        ...(command ? ['OPEN', 'WITHDRAW'] : []),
        'OPEN',
        ...(lost ? ['WITHDRAW'] : []),
        'FREEZE',
      ]);
      expect(assignment(p.host, cmd.assignmentId)).toEqual({
        ...previous,
        conflict: peer.conflict,
      });
      expect(history.at(-1)).toEqual({
        kind: 'FREEZE',
        assignmentId: cmd.assignmentId,
        report,
        conflict: peer.conflict,
      });
    },
  );
});
