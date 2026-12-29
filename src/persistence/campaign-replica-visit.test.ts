import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allow,
  connected,
  directories,
  paired,
  sites,
  snapshot,
} from '../../tests/fixtures/replica-sites.js';
import { proofHash } from './campaign-replica-claims.js';
import { assertReplicaParticipation, readReplicaJournal } from './campaign-replica-journal.js';
import { createReplicaReport } from './campaign-replica-receiver.js';
import { readReplicaVisit, saveReplicaVisit, type ReplicaVisit } from './campaign-replica-visit.js';
import { openPersistenceDatabase } from './database.js';
import { sealImport } from './gm-character-import.js';
import {
  commitLocalNetworkMutation,
  networkApplicationStorage as s,
  readLocalNetworkApplication,
} from './network-local-application.js';
import {
  commitReplicaStorageHead,
  fenceReplicaFailure,
  hasDurableReplicaFailure,
  initializeReplicaStorage,
} from './replica-storage-witness.js';

type Db = Database.Database;
const digest = (value: unknown) => s.sha(s.canonical(value));
const journal = (db: Db) => db.transaction(() => readReplicaJournal(db)).deferred();

function filePair() {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'replica-visit-'));
  directories.push(temp);
  return paired(temp.path);
}

function anotherCampaign(local: ReturnType<typeof paired>['local']) {
  const second = sites();
  return enter(
    connected({
      ...second,
      local,
      principal: { ...second.principal, peerIdentity: local.identity },
    }),
  );
}

function enter(source: ReturnType<typeof connected>): ReplicaVisit {
  const { local, scope, principal, readLocal } = source;
  const { campaignId } = principal;
  const contextId = randomUUID();
  const logicalTabId = randomUUID();
  const sessionId = randomUUID();
  const binding = readLocal();
  const app = readLocalNetworkApplication(local.db, scope);
  const { tabId } = app;
  const originDigest = digest([
    'NET-003',
    contextId,
    scope.networkScopeId,
    scope.ownerDeviceId,
    tabId,
    campaignId,
    binding.technicalSessionId,
    null,
  ]);
  const address = digest({
    originDigest,
    logicalTabId,
    contextId: sessionId,
    binding,
    tabId,
    scope,
  });
  return {
    scope,
    contextId,
    logicalTabId,
    campaignId,
    origin: 'NET-003',
    originDigest,
    sessionId,
    address,
    revisions: { ...s.vectorOf(app), projectionRevision: app.projectionRevision + 1 },
    phase: 'ENTER',
    lastCommand: null,
    issuedCommand: randomUUID(),
    issuedFor: 'CURTAIN',
    decision: null,
  };
}

function advance(
  v: ReplicaVisit,
  patch: Partial<ReplicaVisit> = {},
  changed = false,
): ReplicaVisit {
  return {
    ...v,
    revisions: {
      ...v.revisions,
      projectionRevision: v.revisions.projectionRevision + 1,
      stateRevision: v.revisions.stateRevision + (changed ? 1 : 0),
    },
    issuedCommand: randomUUID(),
    issuedFor: patch.issuedCommand === null ? null : 'CURTAIN',
    ...patch,
  };
}

function returned(v: ReplicaVisit): ReplicaVisit {
  return {
    ...v,
    phase: 'RETURNED',
    lastCommand: v.issuedCommand,
    issuedCommand: null,
    issuedFor: null,
  };
}

function persist(db: Db, previous: ReplicaVisit | null, v: ReplicaVisit) {
  saveReplicaVisit(db, previous, v, allow);
  expect(readReplicaVisit(db)).toEqual(v.phase === 'RELEASED' ? null : v);
}

function appendSealed(db: Db, sequence: number, event: unknown) {
  // Exercise the reader independently of the event writer's validation.
  commitReplicaStorageHead(db, ({ registration, headHash }) => {
    const body = {
      schemaVersion: 1,
      registrationId: registration.registrationId,
      sequence,
      previousHash: headHash,
      event,
    };
    const json = s.canonical(body);
    const nextHeadHash = s.sha(json);
    const signature = sealImport(db, registration.ownerDeviceId, 'REPLICA-STORAGE-EVENT/v1', body);
    db.prepare('INSERT INTO replica_storage_event VALUES (?,?,?,?,?)').run(
      sequence,
      headHash,
      json,
      nextHeadHash,
      signature,
    );
    return { result: undefined, nextHeadHash };
  });
}

describe('local replica handoff recovery', () => {
  it('survives lost entry, NET-029 and both return replies without publishing an address', () => {
    const p = filePair();
    const local = p.local;
    const first = enter(p.sitesAndSession);
    expect(readReplicaVisit(local.db)).toBeNull();
    persist(local.db, null, first);
    p.reopen();
    expect(readReplicaVisit(local.db)).toEqual(first);
    persist(local.db, null, first);
    expect(journal(local.db).length).toBe(1);
    expect(readReplicaVisit(p.host.db)).toBeNull();
    expect(journal(p.host.db).length).toBe(0);
    expect(s.canonical(p.poll().report)).not.toContain(first.logicalTabId);
    expect(s.canonical(p.poll().report)).not.toContain(first.address);

    const resumed = advance(first);
    persist(local.db, first, resumed);
    const opened = advance(resumed, { lastCommand: resumed.issuedCommand, issuedCommand: null });
    persist(local.db, resumed, opened);
    p.reopen();
    expect(readReplicaVisit(local.db)).toEqual(opened);
    const retry = advance(opened);
    persist(local.db, opened, retry);
    const back = advance(retry, { phase: 'RETURN', lastCommand: null });
    persist(local.db, retry, back);
    p.reopen();
    expect(readReplicaVisit(local.db)).toEqual(back);
    const newBack = advance(back, { lastCommand: back.issuedCommand });
    persist(local.db, back, newBack);
    const ack = returned(newBack);
    persist(local.db, newBack, ack);
    p.reopen();
    expect(readReplicaVisit(local.db)).toEqual(ack);
    const again = advance(ack, { phase: 'RETURN' });
    persist(local.db, ack, again);
    const final = returned(again);
    persist(local.db, again, final);
    const done = { ...final, phase: 'RELEASED' as const };
    persist(local.db, final, done);
    p.reopen();
    expect(readReplicaVisit(local.db)).toBeNull();
    expect(() => saveReplicaVisit(local.db, null, first, allow)).toThrow();
    expect(() => saveReplicaVisit(local.db, final, again, allow)).toThrow();
    persist(local.db, null, enter(p.sitesAndSession));
    expect(journal(local.db).assignments.size).toBe(0);
    expect(journal(local.db).commands.size).toBe(0);
  });

  it('retires an unacknowledged return only against the exact saved snapshot', () => {
    const source = connected();
    const { db } = source.local;
    const first = enter(source);
    persist(db, null, first);
    const back = advance(first, { phase: 'RETURN' });
    persist(db, first, back);
    const ack = returned(back);
    persist(db, back, ack);
    const next = enter(source);
    expect(() => saveReplicaVisit(db, null, next, allow)).toThrow();
    expect(() =>
      saveReplicaVisit(db, { ...ack, lastCommand: randomUUID() }, next, allow),
    ).toThrow();
    persist(db, ack, next);
    expect(() => saveReplicaVisit(db, ack, advance(ack, { phase: 'RETURN' }), allow)).toThrow();
    expect(readReplicaVisit(db)).toEqual(next);
  });

  it.each(['ACCEPT', 'DECLINE'] as const)(
    'rejects a fresh command for %s while an exact offer intent is pending',
    (kind) => {
      const p = filePair();
      const { local } = p;
      const proposal = p.propose();
      p.exchange('OFFER');
      const first = enter(p.sitesAndSession);
      persist(local.db, null, first);
      const offerHash = proofHash(proposal.offer);
      const offer = advance(first, {
        lastCommand: first.issuedCommand,
        issuedFor: { offerHash },
      });
      persist(local.db, first, offer);
      const commandId = offer.issuedCommand!;
      const pending = {
        ...offer,
        lastCommand: commandId,
        decision: {
          commandId,
          offerHash,
          kind: 'ACCEPT' as const,
          requestHash: s.sha(commandId),
          receiptId: null,
        },
      };
      persist(local.db, offer, pending);
      p.reopen();
      const before = journal(local.db);
      const bytes = local.db.serialize();
      const other = randomUUID();
      expect(() => proposal.decide(kind, other)).toThrow(
        expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }),
      );
      expect(local.db.serialize().equals(bytes)).toBe(true);
      p.reopen();
      expect(journal(local.db)).toEqual(before);
      expect(readReplicaVisit(local.db)).toEqual(pending);
      const signed = proposal.decide('ACCEPT', commandId);
      p.reopen();
      expect(proposal.decide('ACCEPT', commandId)).toEqual(signed);
      expect(journal(local.db).commands.has(other)).toBe(false);
    },
  );

  it('refuses a decision before intent, during return and on replay of a sealed event', () => {
    const p = filePair();
    const { local } = p;
    const proposal = p.propose();
    p.exchange('OFFER');
    const restore = snapshot(local);
    const decision = proposal.decide('ACCEPT');
    restore();
    p.reopen();
    const first = enter(p.sitesAndSession);
    persist(local.db, null, first);
    const refuse = () => {
      const before = journal(local.db);
      expect(() => proposal.decide('ACCEPT', decision.body.commandId)).toThrow(
        expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }),
      );
      expect(journal(local.db)).toEqual(before);
    };
    refuse();
    const offer = advance(first, {
      lastCommand: first.issuedCommand,
      issuedFor: { offerHash: proofHash(proposal.offer) },
    });
    persist(local.db, first, offer);
    refuse();
    const back = advance(offer, { phase: 'RETURN', lastCommand: null });
    persist(local.db, offer, back);
    refuse();
    persist(local.db, back, returned(back));
    p.reopen();
    refuse();
    appendSealed(local.db, journal(local.db).length + 1, {
      kind: 'DECIDE',
      assignmentId: proposal.cmd.assignmentId,
      decision,
    });
    p.reopen();
    expect(() => journal(local.db)).toThrow(
      expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }),
    );
  });

  it.each(['before DECIDE', 'after DECIDE', 'after receipt'] as const)(
    'restores exact intent or proves its absence after interruption %s',
    (point) => {
      const p = filePair();
      const { local } = p;
      const proposal = p.propose();
      p.exchange('OFFER');
      expect(readReplicaVisit(local.db)).toBeNull();
      const first = enter(p.sitesAndSession);
      persist(local.db, null, first);
      const offer = advance(first, {
        lastCommand: first.issuedCommand,
        issuedFor: { offerHash: proofHash(proposal.offer) },
      });
      persist(local.db, first, offer);
      const commandId = offer.issuedCommand!;
      const decision = {
        commandId,
        offerHash: proofHash(proposal.offer),
        kind: 'ACCEPT' as const,
        requestHash: s.sha(commandId),
        receiptId: null,
      };
      const pending = { ...offer, decision, lastCommand: commandId };
      expect(() =>
        saveReplicaVisit(
          local.db,
          offer,
          {
            ...pending,
            decision: { ...decision, offerHash: s.sha('other offer') },
          },
          allow,
        ),
      ).toThrow();
      persist(local.db, offer, pending);
      for (const id of [first.logicalTabId, first.sessionId, first.issuedCommand!, commandId]) {
        expect(() => s.assertUnused(local.db, id)).toThrow();
        expect(() => s.assertUnusedInCampaignJournals(local.db, id)).toThrow();
      }
      const app = readLocalNetworkApplication(local.db, pending.scope);
      const mutation = {
        kind: 'NAVIGATE',
        targetFormId: 'NET-002',
        plannedAttemptIdOrNull: null,
        singleCandidateOrNull: null,
      } as const;
      expect(() =>
        commitLocalNetworkMutation(
          local.db,
          {
            ...pending.scope,
            expectedRevisions: s.vectorOf(app),
            expectedDraftRevision: app.draftRevision,
            eventId: commandId,
            receiptId: randomUUID(),
            clientRequestJsonOrNull: s.canonical({ mutation }),
            mutation,
          },
          allow,
        ),
      ).toThrow(expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }));
      expect(readReplicaVisit(local.db)).toEqual(pending);
      expect(() => proposal.decide('DECLINE', commandId)).toThrow();
      const signed = point === 'before DECIDE' ? null : proposal.decide('ACCEPT', commandId);
      const confirmed = signed && { ...decision, receiptId: proofHash(signed) };
      const published = advance(pending, { issuedCommand: null, decision: confirmed }, true);
      if (point === 'after receipt') persist(local.db, pending, published);
      p.reopen();
      const current = point === 'after receipt' ? published : pending;
      expect(readReplicaVisit(local.db)).toEqual(current);
      const retry = advance(current, { lastCommand: commandId, decision: confirmed });
      expect(() =>
        saveReplicaVisit(
          local.db,
          current,
          {
            ...retry,
            decision: { ...decision, receiptId: s.sha('other receipt') },
          },
          allow,
        ),
      ).toThrow();
      if (signed && confirmed) {
        expect(() =>
          saveReplicaVisit(local.db, current, { ...retry, decision: null }, allow),
        ).toThrow();
        expect(() =>
          saveReplicaVisit(
            local.db,
            current,
            {
              ...retry,
              decision: { ...confirmed, requestHash: s.sha('changed request') },
            },
            allow,
          ),
        ).toThrow();
      }
      persist(local.db, current, retry);
      const gate = journal(local.db);
      expect(gate.commands.has(commandId)).toBe(!!signed);
      expect(gate.assignments.get(proposal.cmd.assignmentId)?.decision).toEqual(signed);
      if (signed) {
        expect(proposal.decide('ACCEPT', commandId)).toEqual(signed);
        expect(journal(local.db).length).toBe(gate.length);
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      } else {
        expect(() => proposal.decide('ACCEPT', commandId)).toThrow();
      }
      expect(readReplicaVisit(local.db)).toEqual(retry);
      expect(readReplicaVisit(p.host.db)).toBeNull();
    },
  );

  it('cannot turn a resumed curtain or a withdrawn command into a decision', () => {
    const p = filePair();
    const { local } = p;
    const proposal = p.propose();
    p.exchange('OFFER');
    const first = enter(p.sitesAndSession);
    persist(local.db, null, first);
    const curtain = advance(first, { lastCommand: first.issuedCommand });
    persist(local.db, first, curtain);
    p.reopen();
    const intent = (v: ReplicaVisit, offerHash: string): ReplicaVisit => {
      const commandId = v.issuedCommand!;
      return {
        ...v,
        lastCommand: commandId,
        issuedFor: { offerHash },
        decision: {
          commandId,
          offerHash,
          kind: 'ACCEPT',
          requestHash: s.sha(commandId),
          receiptId: null,
        },
      };
    };
    const offerHash = proofHash(proposal.offer);
    expect(() => saveReplicaVisit(local.db, curtain, intent(curtain, offerHash), allow)).toThrow();
    expect(() => proposal.decide('ACCEPT', curtain.issuedCommand!)).toThrow();
    const offer = advance(curtain, {
      lastCommand: curtain.issuedCommand,
      issuedFor: { offerHash },
    });
    persist(local.db, curtain, offer);
    const withdrawn = advance(
      offer,
      {
        issuedCommand: offer.issuedCommand,
        issuedFor: 'WITHDRAWN',
      },
      true,
    );
    expect(() => saveReplicaVisit(local.db, offer, withdrawn, allow)).toThrow();
    p.time();
    p.exchange('WITHDRAW');
    persist(local.db, offer, withdrawn);
    const replacement = p.propose();
    p.exchange('OFFER');
    const changed = intent(withdrawn, proofHash(replacement.offer));
    expect(() => saveReplicaVisit(local.db, withdrawn, changed, allow)).toThrow();
    expect(readReplicaVisit(local.db)).toEqual(withdrawn);
    const resumed = advance(withdrawn, { lastCommand: withdrawn.issuedCommand });
    persist(local.db, withdrawn, resumed);
  });

  it('keeps the previous decline separate from a later offer', () => {
    const p = filePair();
    const proposal = p.propose();
    p.exchange('OFFER');
    const { local } = p;
    const first = enter(p.sitesAndSession);
    persist(local.db, null, first);
    const opened = advance(first, {
      lastCommand: first.issuedCommand,
      issuedFor: { offerHash: proofHash(proposal.offer) },
    });
    persist(local.db, first, opened);
    const commandId = opened.issuedCommand!;
    const expected = {
      commandId,
      offerHash: proofHash(proposal.offer),
      kind: 'DECLINE' as const,
      requestHash: s.sha(commandId),
      receiptId: null,
    };
    const pending = { ...opened, lastCommand: commandId, decision: expected };
    persist(local.db, opened, pending);
    const receiptId = proofHash(proposal.decide('DECLINE', commandId));
    p.exchange('DECLINED');
    const other = p.propose();
    p.exchange('OFFER');
    p.reopen();
    const decision = { ...expected, receiptId };
    const restored = advance(pending, { decision });
    expect(() =>
      saveReplicaVisit(
        local.db,
        pending,
        {
          ...restored,
          decision: { ...decision, offerHash: proofHash(other.offer) },
        },
        allow,
      ),
    ).toThrow();
    persist(local.db, pending, restored);
    const openedAgain = advance(restored, {
      lastCommand: restored.issuedCommand,
      issuedCommand: null,
    });
    persist(local.db, restored, openedAgain);
    persist(
      local.db,
      openedAgain,
      advance(openedAgain, {
        phase: 'RETURN',
        decision: null,
        lastCommand: null,
      }),
    );
    expect(p.prior()).toHaveLength(0);
  });

  it('rejects a foreign owner, an altered OPEN, stale revisions and extra payload', () => {
    const source = connected();
    const { db } = source.local;
    const v = enter(source);
    expect(() => saveReplicaVisit(source.host.db, null, v, allow)).toThrow();
    const wrong = [
      { ...v, address: s.sha('other binding') },
      { ...v, originDigest: s.sha('other origin') },
      { ...v, scope: { ...v.scope, networkScopeId: randomUUID() } },
      { ...v, campaignId: randomUUID() },
      { ...v, contextId: randomUUID() },
      { ...v, logicalTabId: randomUUID() },
      { ...v, sessionId: randomUUID() },
      { ...v, issuedCommand: null },
      { ...v, issuedCommand: source.technicalSessionId },
      { ...v, issuedCommand: source.readLocal().commandId },
      { ...v, lastCommand: randomUUID() },
      { ...v, phase: 'RETURN' as const },
      { ...v, origin: 'PLY-001' as const },
      { ...v, origin: 'NET-006' as const },
      { ...v, scope: { ...v.scope, other: 'private' } },
      { ...v, revisions: { ...v.revisions, stateRevision: v.revisions.stateRevision + 1 } },
      { ...v, revisions: { ...v.revisions, projectionRevision: -1 } },
      { ...v, revisions: { ...v.revisions, other: 'private' } },
      { ...v, title: 'private' },
      { ...v, screen: { role: 'gm' } },
    ];
    for (const bad of wrong) expect(() => saveReplicaVisit(db, null, bad, allow)).toThrow();
    expect(readReplicaVisit(db)).toBeNull();
    expect(journal(db).length).toBe(0);
    persist(db, null, v);
    const next = advance(v);
    for (const bad of [
      advance(next),
      { ...next, issuedCommand: v.issuedCommand },
      { ...next, lastCommand: randomUUID() },
      { ...next, phase: 'RETURNED' as const },
      { ...next, phase: 'RELEASED' as const },
      { ...next, revisions: { ...next.revisions, actorVisibilityRevision: 100 } },
      { ...next, originDigest: s.sha('changed digest') },
    ])
      expect(() => saveReplicaVisit(db, v, bad, allow)).toThrow();
    expect(() => saveReplicaVisit(db, null, enter(source), allow)).toThrow();
    persist(db, v, next);
    expect(() => saveReplicaVisit(db, v, advance(v), allow)).toThrow();
    expect(journal(db).length).toBe(2);
  });

  it('rechecks the guard on replay and rolls back a database write during validation', () => {
    const source = connected();
    const { db } = source.local;
    const v = enter(source);
    persist(db, null, v);
    const next = advance(v);
    const reject = () => {
      throw new Error('expired controller');
    };
    expect(() => saveReplicaVisit(db, null, v, reject)).toThrow();
    expect(() =>
      saveReplicaVisit(db, v, next, () => {
        db.prepare('DELETE FROM replica_storage_event').run();
      }),
    ).toThrow();
    const mutable = { ...next };
    expect(() =>
      saveReplicaVisit(db, v, mutable, () => {
        mutable.issuedCommand = randomUUID();
      }),
    ).toThrow();
    expect(readReplicaVisit(db)).toEqual(v);
    expect(journal(db).length).toBe(1);
    persist(db, v, next);
    expect(() =>
      saveReplicaVisit(db, next, advance(next), () => {
        fenceReplicaFailure(db, next.campaignId);
      }),
    ).toThrow();
    expect(journal(db).length).toBe(2);
    expect(readReplicaVisit(db)).toBeNull();
  });

  it('checks the live route even when the original OPEN is still verifiable', () => {
    const source = connected();
    const { db } = source.local;
    const v = enter(source);
    persist(db, null, v);
    const app = readLocalNetworkApplication(db, source.scope);
    const mutation = {
      kind: 'NAVIGATE',
      targetFormId: 'NET-002',
      plannedAttemptIdOrNull: null,
      singleCandidateOrNull: null,
    } as const;
    commitLocalNetworkMutation(
      db,
      {
        ...source.scope,
        expectedRevisions: s.vectorOf(app),
        expectedDraftRevision: app.draftRevision,
        eventId: randomUUID(),
        receiptId: randomUUID(),
        mutation,
        clientRequestJsonOrNull: s.canonical({ mutation }),
      },
      allow,
    );
    expect(source.readLocal().technicalSessionId).toBe(source.technicalSessionId);
    expect(() => readReplicaVisit(db)).toThrow();
    expect(() => saveReplicaVisit(db, v, advance(v), allow)).toThrow();
    expect(journal(db).length).toBe(1);
  });

  it.each(['skipped curtain', 'extra payload', 'spurious veto', 'invalid flag'] as const)(
    'rejects a correctly sealed malformed first step on replay (%s)',
    (fault) => {
      const source = connected();
      const { db } = source.local;
      const v = enter(source);
      const visit =
        fault === 'extra payload'
          ? { ...v, screen: { campaignTitle: 'private' } }
          : fault === 'skipped curtain'
            ? { ...v, phase: 'RETURN' }
            : v;
      const retiredByVeto = fault === 'invalid flag' ? 'false' : fault === 'spurious veto';
      appendSealed(db, 1, { kind: 'VISIT', visit, retiredByVeto });
      expect(() => readReplicaVisit(db)).toThrow();
    },
  );

  it('distinguishes an unregistered database from damaged signed history', () => {
    const empty = sites().local.db;
    expect(readReplicaVisit(empty)).toBeNull();
    expect(empty.transaction(() => readReplicaVisit(empty)).deferred()).toBeNull();
    const blank = openPersistenceDatabase(':memory:');
    try {
      expect(readReplicaVisit(blank)).toBeNull();
    } finally {
      blank.close();
    }
    const p = filePair();
    const first = enter(p.sitesAndSession);
    persist(p.local.db, null, first);
    p.local.db.prepare('DELETE FROM replica_storage_event').run();
    p.reopen();
    expect(() => readReplicaVisit(p.local.db)).toThrow();
    expect(() => saveReplicaVisit(p.local.db, null, enter(p.sitesAndSession), allow)).toThrow();
  });

  it.each(['header on read', 'part on write'] as const)(
    'fences retained bytes from a later backup before RETAIN (%s)',
    (fault) => {
      const p = filePair();
      const { local } = p;
      const proposal = p.propose();
      p.exchange('OFFER');
      proposal.decide('ACCEPT');
      const restore = snapshot(local);
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      type Row = Record<string, string | number>;
      const header = local.db
        .prepare<[], Row>('SELECT * FROM replica_retained_version ORDER BY version_index LIMIT 1')
        .get()!;
      const part = local.db
        .prepare<[], Row>(
          "SELECT * FROM replica_content_part WHERE side='peer' ORDER BY first_version,part_hash LIMIT 1",
        )
        .get()!;
      restore();
      p.reopen();
      const { db } = local;
      const first = enter(p.sitesAndSession);
      if (fault === 'header on read') {
        // The restored branch has a VISIT instead of RETAIN at this sequence.
        persist(db, null, first);
        db.prepare(
          'INSERT INTO replica_retained_version VALUES (@assignment_id,@version_index,@storage_sequence,@version_json)',
        ).run(header);
        expect(readReplicaVisit(db)).toBeNull();
      } else {
        db.prepare(
          'INSERT INTO replica_content_part VALUES (@side,@owner_id,@part_hash,@first_version,@body_json,@placement_json)',
        ).run(part);
        let checked = false;
        expect(() =>
          saveReplicaVisit(db, null, first, () => {
            checked = true;
          }),
        ).toThrow('UNAVAILABLE');
        expect(checked).toBe(true);
        expect(journal(db).visit).toBeNull();
      }
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(hasDurableReplicaFailure(db, first.campaignId)).toBe(true);
      p.reopen();
      expect(readReplicaVisit(local.db)).toBeNull();
      expect(() => saveReplicaVisit(local.db, null, first, allow)).toThrow('UNAVAILABLE');
    },
  );

  it.each([
    { phase: 'RETURNED', timing: 'after' },
    { phase: 'RETURNED', timing: 'before' },
    { phase: 'RETURNED', timing: 'during' },
    { phase: 'RELEASED', timing: 'after' },
    { phase: 'RELEASED', timing: 'before' },
  ] as const)(
    'keeps the exact predecessor for $phase when a veto arrives $timing replacement',
    ({ phase, timing }) => {
      const p = filePair();
      const { local } = p;
      const first = enter(p.sitesAndSession);
      persist(local.db, null, first);
      const back = advance(first, { phase: 'RETURN' });
      persist(local.db, first, back);
      const ack = returned(back);
      persist(local.db, back, ack);
      const prior = { ...ack, phase };
      if (phase === 'RELEASED') persist(local.db, ack, prior);
      const next = anotherCampaign(local);
      const fence = () => {
        expect(fenceReplicaFailure(local.db, first.campaignId)).toBe(true);
      };
      if (timing === 'before') fence();
      if (timing === 'during') {
        expect(() => saveReplicaVisit(local.db, ack, next, fence)).toThrow('UNAVAILABLE');
        expect(journal(local.db).visit).toEqual(ack);
      }
      const expected = phase === 'RETURNED' && timing === 'after' ? ack : null;
      expect(readReplicaVisit(local.db)).toEqual(expected);
      persist(local.db, expected, next);
      const length = journal(local.db).length;
      if (timing === 'after') fence();
      const replay = () => {
        expect(journal(local.db).previousVisit).toEqual(expected);
        persist(local.db, expected, next);
        expect(() => saveReplicaVisit(local.db, expected ? null : prior, next, allow)).toThrow();
        expect(journal(local.db).length).toBe(length);
      };
      replay();
      p.reopen();
      replay();
      if (timing === 'before' && phase === 'RETURNED') {
        // A restored SQL snapshot and its witness have the exact same
        // signed predecessor even if the old independent marker is absent.
        const path = local.db.name + '.copy';
        writeFileSync(path, local.db.serialize(), { flag: 'wx' });
        copyFileSync(local.db.name + '.witness', path + '.witness');
        const copy = openPersistenceDatabase(path);
        try {
          expect(
            initializeReplicaStorage(copy, {
              kind: 'FILE',
              path: path + '.witness',
              fresh: false,
            }),
          ).not.toBeNull();
          expect(hasDurableReplicaFailure(copy, first.campaignId)).toBe(false);
          expect(journal(copy).previousVisit).toBeNull();
          persist(copy, null, next);
          expect(journal(copy).length).toBe(length);
          expect(() => assertReplicaParticipation(copy, first.campaignId)).toThrow('UNAVAILABLE');
          expect(() => createReplicaReport(copy, p.client, randomUUID(), null)).toThrow(
            'UNAVAILABLE',
          );
          assertReplicaParticipation(copy, next.campaignId);
          persist(copy, next, advance(next));
          expect(() => assertReplicaParticipation(copy, first.campaignId)).toThrow('UNAVAILABLE');
          expect(journal(copy).observedConflicts.size).toBe(0);
        } finally {
          copy.close();
        }
      }
    },
  );

  it('refuses to retire a visit on a transient file failure alone', () => {
    const p = filePair();
    const { local } = p;
    const first = enter(p.sitesAndSession);
    persist(local.db, null, first);
    const next = anotherCampaign(local);
    const suffix = '.replica-frozen-' + digest(first.campaignId);
    mkdirSync(local.db.name + '.witness' + suffix);
    mkdirSync(local.db.name + suffix);
    expect(fenceReplicaFailure(local.db, first.campaignId)).toBe(false);
    expect(hasDurableReplicaFailure(local.db, first.campaignId)).toBe(false);
    expect(readReplicaVisit(local.db)).toBeNull();
    expect(() => saveReplicaVisit(local.db, null, next, allow)).toThrow('UNAVAILABLE');
    expect(journal(local.db).visit).toEqual(first);
  });

  it.each(['FREEZE', 'independent veto'] as const)(
    'a %s retires only the affected campaign after a restart',
    (kind) => {
      const p = filePair();
      const { local } = p;
      const proposal = p.propose();
      p.exchange('OFFER');
      proposal.decide('ACCEPT');
      p.exchange('STORE');
      p.exchange('CONFIRMED');
      const first = enter(p.sitesAndSession);
      persist(local.db, null, first);
      const next = anotherCampaign(local);
      expect(() => saveReplicaVisit(local.db, null, next, allow)).toThrow();
      if (kind === 'FREEZE') {
        p.host.db.exec("UPDATE campaign_replica_source SET content_json='{}'");
        p.exchange('DIVERGENT');
        expect(journal(local.db).frozen.has(first.campaignId)).toBe(true);
      } else expect(fenceReplicaFailure(local.db, first.campaignId)).toBe(true);
      p.reopen();
      expect(readReplicaVisit(local.db)).toBeNull();
      expect(() => saveReplicaVisit(local.db, first, advance(first), allow)).toThrow();
      persist(local.db, null, next);
      p.reopen();
      expect(readReplicaVisit(local.db)).toEqual(next);
    },
  );
});
