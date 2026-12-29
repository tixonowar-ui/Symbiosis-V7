import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allow,
  directories,
  insertBackupParts,
  paired,
  snapshot,
} from '../../tests/fixtures/replica-sites.js';
import { createLocalGmContext, ensureLocalGmProfile } from './campaign-creation.js';
import { readReplicaJournal } from './campaign-replica-journal.js';
import { assertNoReplicaFailure, fenceReplicaFailure } from './replica-storage-witness.js';
import { proofHash } from './campaign-replica-claims.js';
import {
  answerReplicaReport,
  assignReplica,
  readReplicaChallenge,
} from './campaign-replica-sender.js';
import { readArchiveReplicaPeer, readLocalReplicaPeer } from './campaign-replica-peer.js';
import {
  createReplicaReport,
  recordReplicaDecision,
  receiveReplicaDelivery,
} from './campaign-replica-receiver.js';
import { commitPostSaveCommand, createPostSaveHead } from './local-character-post-save.js';
import { CAMPAIGN_REPLICA_TABLES } from './migrations/0033-campaign-replica.js';
import {
  commitLocalNetworkMutation,
  networkApplicationStorage as s,
  readLocalNetworkApplication,
} from './network-local-application.js';
import {
  commitLocalNetworkTabClose,
  commitLocalNetworkTabEntry,
  readLocalNetworkTabClosure,
  readOwnedLocalNetworkTab,
} from './network-local-tab.js';
import { commitNewCampaignCheckpoint, commitNewLocalCharacterCheckpoint } from './store.js';

function setup() {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-versions-'));
  directories.push(temp);
  return paired(temp.path);
}

type Pair = ReturnType<typeof paired>;

function store(p: Pair) {
  const { cmd, decide } = p.propose();
  p.exchange('OFFER');
  decide('ACCEPT');
  p.exchange('STORE');
  p.exchange('CONFIRMED');
  return cmd;
}

function readJournal(p: Pair) {
  return p.host.db.transaction(() => readReplicaJournal(p.host.db)).deferred();
}

function followUp(p: Pair, prior: ReturnType<Pair['poll']>) {
  const { challengeId, offerHash, comparisonIndex } = readReplicaChallenge(
    p.host.db,
    p.server,
    randomUUID(),
    prior.report,
  );
  expect(comparisonIndex).toBe(2);
  const report = createReplicaReport(p.local.db, p.client, challengeId, offerHash, comparisonIndex);
  const reply = answerReplicaReport(p.host.db, p.server, challengeId, report);
  p.receive(reply);
  return reply;
}

describe('host-only assignment receipt and verified archive route', () => {
  it('recovers the exact GM request after restart without sending the settings context', () => {
    const p = setup();
    const { challengeId, binding, report } = p.poll();
    const assignmentId = randomUUID();
    const commandId = randomUUID();
    const payload = {
      campaignId: p.campaignId,
      contextId: p.sitesAndSession.gmLocalContextId,
      deviceId: binding.pair.peerDeviceId,
      signedSelection: s.sha(randomUUID()),
      checkpointInspection: s.sha(randomUUID()),
      confirmed: true,
    };
    const request = {
      messageType: 'command.request',
      protocolVersion: 1,
      commandId,
      commandKind: 'workflow-command',
      role: 'gm',
      workflowCommandId: 'UI-CMD-REPLICA-ASSIGN',
      expectedRevisions: s.zero(),
      payload,
    };
    const gmRequestJson = s.canonical(request);
    const archiveOrigin = 'http://127.0.0.1:' + String(p.sitesAndSession.gamePort);
    const cmd = {
      assignmentId,
      commandId,
      binding,
      target: p.source().target,
      gmRequestJson,
      archiveOrigin,
    };
    const assign = (input: Parameters<typeof assignReplica>[2]) =>
      assignReplica(p.host.db, p.server, input, challengeId, report, allow);
    for (const bad of [
      { ...request, role: 'player' },
      { ...request, commandId: randomUUID() },
      { ...request, payload: { ...payload, confirmed: false } },
      { ...request, payload: { ...payload, deviceId: randomUUID() } },
      { ...request, payload: { ...payload, campaignId: randomUUID() } },
      { ...request, payload: { ...payload, signedSelection: 'unknown' } },
      { ...request, payload: { ...payload, extra: true } },
    ])
      expect(() => assign({ ...cmd, gmRequestJson: s.canonical(bad) })).toThrow();
    expect(readJournal(p).assignments.size).toBe(0);
    const offer = assign(cmd);
    const delivery = p.exchange('OFFER');
    expect(delivery).toEqual({ kind: 'OFFER', offer });
    expect(offer.body.archiveOrigin).toBe(archiveOrigin);
    p.reopen();
    const peer = p.local.db.transaction(() => readReplicaJournal(p.local.db)).deferred();
    expect(peer.assignments.get(assignmentId)).not.toHaveProperty('gmRequestJson');
    for (const label of [
      payload.contextId,
      payload.signedSelection,
      payload.checkpointInspection,
      'gmRequestJson',
    ]) {
      expect(s.canonical(delivery)).not.toContain(label);
      expect(s.canonical(p.poll().report)).not.toContain(label);
      expect(
        s.canonical(p.local.db.prepare('SELECT record_json FROM replica_storage_event').all()),
      ).not.toContain(label);
    }
    expect(readJournal(p).assignments.get(assignmentId)?.gmRequestJson).toBe(gmRequestJson);
    expect(assign(cmd)).toEqual(offer);
    expect(() => assign({ ...cmd, archiveOrigin: 'http://127.0.0.1:30123' })).toThrow();
    const changed = { ...request, payload: { ...payload, contextId: randomUUID() } };
    expect(() => assign({ ...cmd, gmRequestJson: s.canonical(changed) })).toThrow();
    expect(() =>
      assign({ assignmentId, commandId, binding, target: cmd.target, archiveOrigin }),
    ).toThrow();
    expect(readJournal(p).assignments.size).toBe(1);
    expect(assign(cmd)).toEqual(offer);
  });

  it('refuses even a signed offer if the address differs from the acknowledged OPEN', () => {
    const p = setup();
    const foreign = 'http://127.0.0.1:' + String(p.sitesAndSession.gamePort + 1);
    const { offer } = p.propose(foreign);
    expect(offer.body.archiveOrigin).toBe(foreign);
    const delivery = p.answer();
    expect(delivery).toEqual({ kind: 'OFFER', offer });
    expect(() => p.receive(delivery)).toThrow();
    p.reopen();
    expect(() => p.receive(delivery)).toThrow();
    const peer = p.local.db.transaction(() => readReplicaJournal(p.local.db)).deferred();
    expect(peer.assignments.size).toBe(0);
    expect(peer.length).toBe(0);
    expect(p.prior()).toEqual([]);
  });
});

function retireTechnicalTab(p: Pair) {
  const { db } = p.local;
  const { scope } = p.client;
  const before = readLocalNetworkApplication(db, scope);
  expect(before).toMatchObject({
    formId: 'NET-003',
    requestOrNull: null,
    pendingCommandIdOrNull: null,
  });
  const { current } = commitLocalNetworkMutation(
    db,
    {
      ...scope,
      expectedRevisions: s.vectorOf(before),
      expectedDraftRevision: before.draftRevision,
      eventId: randomUUID(),
      receiptId: randomUUID(),
      clientRequestJsonOrNull: null,
      mutation: { kind: 'DIAGNOSTIC', code: 'PEER_UNAVAILABLE' },
    },
    allow,
  );
  expect(current.formId).toBe('NET-011');
  const closeCommandId = randomUUID();
  return commitLocalNetworkTabClose(
    db,
    {
      ...scope,
      closeCommandId,
      closeReceiptId: randomUUID(),
      expectedRevisions: s.vectorOf(current),
      applicationExit: {
        schemaVersion: 1,
        clientRequestJson: s.canonical({
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          sourceFormId: current.formId,
          actionKey: 'NET-011::CTA::005',
          navigationRequestId: closeCommandId,
          expectedProjectionRevision: current.projectionRevision,
        }),
        target: { kind: 'PLAYER_MENU' },
      },
    },
    allow,
  );
}

describe('storage evidence after retiring the original technical tab', () => {
  it('keeps the exact OPEN and previous receipt without restoring a live session', () => {
    const p = setup();
    const { assignmentId, binding } = store(p);
    const a = readJournal(p).assignments.get(assignmentId)!;
    const archive = { assignmentId, offerHash: proofHash(a.offer) };
    const context = { ...p.client, archive };
    const { scope, host, campaignId } = context;
    const live = readArchiveReplicaPeer(p.local.db, scope, host, campaignId, archive);
    expect(live).toMatchObject({ binding, retired: false });
    const before = p.prior();
    p.time();
    const suffix = p.answer();
    expect(suffix.kind).toBe('STORE');
    const closed = retireTechnicalTab(p);
    p.reopen();
    const { db } = p.local;
    const report = () => createReplicaReport(db, context, randomUUID(), archive.offerHash);
    expect(() => readLocalReplicaPeer(db, scope, host, campaignId)).toThrow();
    expect(() => createReplicaReport(db, p.client, randomUUID(), archive.offerHash)).toThrow();
    expect(readArchiveReplicaPeer(db, scope, host, campaignId, archive)).toEqual({
      ...live,
      retired: true,
    });
    expect(() =>
      readArchiveReplicaPeer(db, scope, p.local.identity, campaignId, archive),
    ).toThrow();
    expect(() =>
      readArchiveReplicaPeer(db, scope, host, campaignId, {
        ...archive,
        assignmentId: randomUUID(),
      }),
    ).toThrow();
    expect(() =>
      readArchiveReplicaPeer(db, scope, host, campaignId, {
        ...archive,
        offerHash: '0'.repeat(64),
      }),
    ).toThrow();
    expect(() => createReplicaReport(db, context, randomUUID(), null)).toThrow();
    expect(report().body.receipt).toEqual(a.confirmed);
    receiveReplicaDelivery(db, context, suffix);
    expect(report().body.receipt?.body.target).toEqual(p.source().target);
    expect(p.prior().slice(0, before.length)).toEqual(before);
    expect(readLocalNetworkTabClosure(db, scope.ownerDeviceId, scope.networkScopeId)).toEqual(
      closed,
    );
    expect(readOwnedLocalNetworkTab(db, scope.ownerDeviceId, scope.networkScopeId)).toBeNull();
    expect(() => readLocalNetworkApplication(db, scope)).toThrow();
    const retained = p.prior();
    db.prepare('UPDATE local_network_tab_close SET journal_sha256=? WHERE close_command_id=?').run(
      '0'.repeat(64),
      closed.request.closeCommandId,
    );
    expect(report).toThrow();
    expect(() => receiveReplicaDelivery(db, context, suffix)).toThrow();
    expect(p.prior()).toEqual(retained);
  });

  it.each(['STORE', 'WITHDRAW'] as const)(
    'settles only the signed pre-existing obligation or withdrawal through a retired OPEN (%s)',
    (kind) => {
      const p = setup();
      const { cmd, offer, decide } = p.propose();
      const received = p.exchange('OFFER');
      const archive = { assignmentId: cmd.assignmentId, offerHash: proofHash(offer) };
      const context = { ...p.client, archive };
      const { scope, host, campaignId } = context;
      expect(readArchiveReplicaPeer(p.local.db, scope, host, campaignId, archive).retired).toBe(
        false,
      );
      const id = randomUUID();
      decide('ACCEPT', id);
      if (kind === 'WITHDRAW') p.blockAssignment();
      const delivery = p.answer();
      expect(delivery.kind).toBe(kind);
      retireTechnicalTab(p);
      p.reopen();
      const { db } = p.local;
      expect(() =>
        recordReplicaDecision(db, context, archive.offerHash, id, 'ACCEPT', allow),
      ).toThrow();
      expect(() => receiveReplicaDelivery(db, context, received)).toThrow();
      expect(
        createReplicaReport(db, context, randomUUID(), archive.offerHash).body.receipt,
      ).toBeNull();
      if (delivery.kind === 'STORE') {
        const invalid = {
          ...delivery,
          obligation: {
            ...delivery.obligation,
            body: {
              ...delivery.obligation.body,
              acceptanceHash: '0'.repeat(64),
            },
          },
        };
        expect(() => receiveReplicaDelivery(db, context, invalid)).toThrow();
        expect(p.prior()).toEqual([]);
        receiveReplicaDelivery(db, context, delivery);
        const stored = createReplicaReport(db, context, randomUUID(), archive.offerHash);
        expect(stored.body.receipt?.body.obligationHash).toBe(proofHash(delivery.obligation));
        expect(stored.body.receipt?.body.target).toEqual(offer.body.target);
        expect(p.prior()).toHaveLength(offer.body.target.point.versionIndex);
      } else {
        receiveReplicaDelivery(db, context, delivery);
        const saved = db
          .transaction(() => readReplicaJournal(db).assignments.get(cmd.assignmentId))
          .deferred();
        expect(delivery).toEqual({ kind: 'WITHDRAW', withdrawal: saved?.withdrawal });
        expect(() => readArchiveReplicaPeer(db, scope, host, campaignId, archive)).toThrow();
        expect(p.prior()).toEqual([]);
      }
      expect(readOwnedLocalNetworkTab(db, scope.ownerDeviceId, scope.networkScopeId)).toBeNull();
    },
  );
});

describe('retained evidence after losing an assignment', () => {
  it.each(['declined', 'absent', 'shorter', 'damaged'] as const)(
    'freezes the divergent pair without recreating a missing assignment (%s)',
    (phase) => {
      const p = setup();
      if (phase === 'declined') {
        const first = p.propose();
        p.exchange('OFFER');
        first.decide('DECLINE');
        p.exchange('DECLINED');
      }
      const previous = [...readJournal(p).assignments];
      const restore = snapshot(p.host);
      p.time();
      if (phase !== 'shorter') p.time();
      const cmd = store(p);
      if (phase === 'damaged')
        p.local.db.exec(
          "UPDATE replica_content_part SET body_json=body_json||' ' WHERE first_version=2",
        );
      restore();
      p.reopen();
      p.time();
      const before = p.prior();
      const first = p.poll();
      expect(first.report.body.original?.body.assignmentId).toBe(cmd.assignmentId);
      expect(first.report.body.retained?.boundary?.index ?? null).toBe(
        phase === 'declined' ? 2 : null,
      );
      let reply = answerReplicaReport(p.host.db, p.server, first.challengeId, first.report);
      if (phase === 'absent') {
        expect(reply.kind).toBe('RECHECK');
        expect([...readJournal(p).assignments]).toEqual(previous);
        reply = followUp(p, first);
      } else p.receive(reply);
      expect(reply).toMatchObject({
        kind: 'DIVERGENT',
        conflict: { body: { side: phase === 'damaged' ? 'peer' : 'host' } },
      });
      expect(p.time).toThrow();
      p.reopen();
      const journal = readJournal(p);
      expect([...journal.assignments]).toEqual(previous);
      expect(journal.commands.has(cmd.commandId)).toBe(false);
      expect(journal.frozen.has(p.campaignId)).toBe(true);
      expect(p.exchange('DIVERGENT')).toEqual(reply);
      expect(p.time).toThrow();
      expect(p.prior()).toEqual(before);
    },
  );

  it.each(['equal', 'ahead'] as const)(
    'leaves a compatible %s copy unverified when only the recipient remembers the assignment',
    (phase) => {
      const p = setup();
      p.time();
      const restore = snapshot(p.host);
      store(p);
      if (phase === 'ahead') {
        p.time();
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      restore();
      p.reopen();
      const host = p.host.db.serialize();
      const peer = p.local.db.serialize();
      const first = p.poll();
      const answer = answerReplicaReport(p.host.db, p.server, first.challengeId, first.report);
      if (phase === 'ahead') {
        expect(answer.kind).toBe('RECHECK');
        expect(followUp(p, first).kind).toBe('UNVERIFIED');
      } else expect(answer.kind).toBe('UNVERIFIED');
      expect(p.host.db.serialize().equals(host)).toBe(true);
      expect(p.local.db.serialize().equals(peer)).toBe(true);
      expect(readJournal(p).assignments.size).toBe(0);
      expect(p.propose).toThrow();
      expect(p.time).not.toThrow();
    },
  );
});

function characterWriters({ db, ownerDeviceId }: Pair['local']) {
  const createCharacter = (id: string) =>
    commitNewLocalCharacterCheckpoint(
      db,
      id,
      randomUUID(),
      (create) => create('FINAL', '{"immutable":"creation-proof"}'),
      { bindOwnerToDeviceId: ownerDeviceId },
    );
  const { checkpoint } = createCharacter(randomUUID());
  const { scope } = createPostSaveHead(
    db,
    {
      scopeId: randomUUID(),
      entityId: checkpoint.localCharacterId,
      entityKind: 'LOCAL_FINAL',
      ownerContext: 'PLAYER_LOCAL',
      ownerDeviceId,
      baseSnapshotSha256: checkpoint.snapshotSha256,
      baseRevisions: s.zero(),
      sourceBinding: {
        kind: 'FINAL',
        checkpointId: checkpoint.checkpointId,
        checkpointRevision: checkpoint.checkpointRevision,
      },
    },
    { formId: 'CHR-040' },
    allow,
  );
  const commandId = randomUUID();
  const receiptId = randomUUID();
  const commandKind = 'UI-CMD-CHAR-VARIANT-CREATE';
  const createVariant = (variantCharacterId: string) =>
    commitPostSaveCommand(
      db,
      {
        commandId,
        receiptId,
        commandKind,
        scope,
        expectedRevisions: s.zero(),
        request: {
          commandId,
          workflowCommandId: commandKind,
          payload: { sourceId: scope.entityId },
        },
        impact: { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
      },
      allow,
      (writer, next) => {
        writer.createVariant(variantCharacterId, {
          name: 'Variant',
          description: null,
          artAssetKeyOrLocalFile: null,
        });
        return {
          commandId,
          receiptId,
          revisions: { ...s.vectorOf(next) },
          result: { variantCharacterId },
        };
      },
    );
  return { createCharacter, createVariant };
}

it('reserves command identities in both directions across the campaign and replica journals', () => {
  const p = setup();
  const taken = randomUUID();
  p.time(taken);
  const { binding, challengeId, report } = p.poll();
  const offer = {
    assignmentId: randomUUID(),
    commandId: taken,
    binding,
    target: p.source().target,
  };
  const before = p.host.db.serialize();
  expect(() =>
    assignReplica(p.host.db, p.server, offer, challengeId, report, () => undefined),
  ).toThrow('IDEMPOTENCY_CONFLICT');
  expect(p.host.db.serialize().equals(before)).toBe(true);
  const { cmd, decide } = p.propose();
  p.exchange('OFFER');
  const decision = decide('ACCEPT');
  p.exchange('STORE');
  p.exchange('CONFIRMED');
  p.reopen();
  const { createCharacter, createVariant } = characterWriters(p.local);
  const committed = p.host.db.serialize();
  const peer = p.local.db.serialize();
  const newContext = (gmLocalContextId: string) =>
    createLocalGmContext(
      p.host.db,
      {
        ownerDeviceId: p.host.ownerDeviceId,
        masterProfileId: p.sitesAndSession.masterProfileId,
        gmLocalContextId,
      },
      allow,
    );
  const ownerDeviceId = p.local.ownerDeviceId;
  const createRoot = (id: string) =>
    commitNewCampaignCheckpoint(p.local.db, id, (create) => create('PAUSED', '{}'));
  const newProfile = (masterProfileId: string) =>
    ensureLocalGmProfile(p.local.db, { ownerDeviceId, masterProfileId }, allow);
  const enterTab = (entryCommandId: string) =>
    commitLocalNetworkTabEntry(
      p.local.db,
      {
        ownerDeviceId,
        entryCommandId,
        networkScopeId: randomUUID(),
        tabId: randomUUID(),
        entryReceiptId: randomUUID(),
        sourceContextId: randomUUID(),
        sourceRevisions: s.zero(),
      },
      allow,
    );
  for (const id of [cmd.commandId, cmd.assignmentId, decision.body.commandId]) {
    expect(() => p.time(id)).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() => newContext(id)).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() => newProfile(id)).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() => enterTab(id)).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() => createRoot(id)).toThrow();
    expect(() => createCharacter(id)).toThrow('local character ID already belongs to a replica');
    expect(() => createVariant(id)).toThrow('local character ID already belongs to a replica');
    expect(p.host.db.serialize().equals(committed)).toBe(true);
    expect(p.local.db.serialize().equals(peer)).toBe(true);
  }
  expect(p.time).not.toThrow();
  expect(() => newContext(randomUUID())).not.toThrow();
  expect(() => newProfile(randomUUID())).not.toThrow();
  expect(() => enterTab(randomUUID())).not.toThrow();
  expect(() => createRoot(randomUUID())).not.toThrow();
  const variantId = randomUUID();
  const saved = createVariant(variantId);
  expect(saved.replayed).toBe(false);
  const afterVariant = p.local.db.serialize();
  expect(createVariant(variantId)).toEqual({ ...saved, replayed: true });
  expect(p.local.db.serialize().equals(afterVariant)).toBe(true);
});

describe('standalone storage writes on a replica holder', () => {
  it('refuses a second live root before creation and keeps the original copy confirmable', () => {
    const p = setup();
    store(p);
    const retained = p.prior();
    p.reopen();
    const { db } = p.local;
    const before = db.serialize();
    let entered = false;
    expect(() =>
      commitNewCampaignCheckpoint(db, p.campaignId, (create) => {
        entered = true;
        return create('PAUSED', '{}');
      }),
    ).toThrow('UNAVAILABLE');
    expect(entered).toBe(false);
    expect(db.serialize().equals(before)).toBe(true);
    p.reopen();
    p.exchange('CONFIRMED');
    expect(p.prior()).toEqual(retained);
  });

  it.each(['before', 'write', 'validate'] as const)(
    'honors an independent campaign fence at %s even without a creation journal',
    (phase) => {
      const p = setup();
      const { db } = p.local;
      const id = randomUUID();
      const before = db.serialize();
      let entered = false;
      const fence = () => {
        expect(fenceReplicaFailure(db, id)).toBe(true);
      };
      if (phase === 'before') fence();
      expect(() =>
        commitNewCampaignCheckpoint(
          db,
          id,
          (create) => {
            entered = true;
            const root = create('PAUSED', '{}');
            if (phase === 'write') fence();
            return root;
          },
          () => {
            if (phase === 'validate') fence();
          },
        ),
      ).toThrow('UNAVAILABLE');
      expect(entered).toBe(phase !== 'before');
      expect(db.serialize().equals(before)).toBe(true);
      p.reopen();
      expect(() => assertNoReplicaFailure(p.local.db, id)).toThrow('UNAVAILABLE');
      const createRoot = (key: string) =>
        commitNewCampaignCheckpoint(p.local.db, key, (create) => create('PAUSED', '{}'));
      expect(() => createRoot(id)).toThrow('UNAVAILABLE');
      expect(() => createRoot(randomUUID())).not.toThrow();
    },
  );

  it.each(['migration 33', ...CAMPAIGN_REPLICA_TABLES] as const)(
    'does not allocate from a partial replica schema missing %s',
    (missing) => {
      const p = paired();
      const { assignmentId } = store(p);
      const { createCharacter, createVariant } = characterWriters(p.local);
      const { db } = p.local;
      // Keep the connection open. Reopening would run the migrator before the allocator.
      if (missing === 'migration 33')
        expect(db.prepare('DELETE FROM schema_migration WHERE version=33').run().changes).toBe(1);
      else db.exec(`ALTER TABLE ${missing} RENAME TO displaced`);
      const damaged = db.serialize();
      for (const id of [assignmentId, randomUUID()]) {
        expect(() => createCharacter(id)).toThrow();
        expect(() => createVariant(id)).toThrow();
        expect(() =>
          commitNewCampaignCheckpoint(db, id, (create) => create('PAUSED', '{}')),
        ).toThrow();
        expect(db.serialize().equals(damaged)).toBe(true);
      }
    },
  );
});

describe('authenticated overlap is independent of the delivery cursor', () => {
  it.each(['confirmed', 'lost ACK', 'longer', 'shorter', 'missing assignment'] as const)(
    'persists a fork despite the missing first source header (%s)',
    (phase) => {
      const p = setup();
      if (phase !== 'missing assignment') store(p);
      const restore = [snapshot(p.host), snapshot(p.local)];
      p.time();
      if (phase === 'longer') p.time();
      if (phase === 'missing assignment') store(p);
      else {
        p.exchange('STORE');
        p.exchange('CONFIRMED');
      }
      const other = snapshot(p.local);
      for (const reset of restore) reset();
      p.reopen();
      p.time();
      if (phase === 'shorter') p.time();
      if (phase !== 'missing assignment') {
        p.exchange('STORE');
        if (phase !== 'lost ACK') p.exchange('CONFIRMED');
      }
      other();
      p.reopen();
      const original = p.prior();
      const db = p.host.db;
      db.exec(
        'CREATE TEMP TABLE saved AS SELECT * FROM campaign_replica_source WHERE version_index=1',
      );
      expect(
        db.prepare('DELETE FROM campaign_replica_source WHERE version_index=1').run().changes,
      ).toBe(1);
      const reply = p.exchange('DIVERGENT');
      expect(reply).toMatchObject({ conflict: { body: { side: 'host' } } });
      db.exec('INSERT INTO campaign_replica_source SELECT * FROM saved');
      p.reopen();
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(reply);
      expect(p.prior()).toEqual(original);
    },
  );

  it.each([
    'pending',
    'confirmed',
    'shorter',
    'longer',
    'gap',
    'invalid signature',
    'unchanged',
  ] as const)('compares a delayed delivery at the shared signed positions (%s)', (phase) => {
    const p = setup();
    store(p);
    const restore = [snapshot(p.host), snapshot(p.local)];
    p.time();
    if (phase === 'longer') p.time();
    const late = p.answer();
    if (late.kind !== 'STORE') throw new Error('Missing competing delivery');
    if (phase === 'unchanged') {
      p.receive(late);
      p.exchange('CONFIRMED');
    } else {
      for (const reset of restore) reset();
      p.reopen();
    }
    p.time();
    if (phase === 'shorter') p.time();
    p.exchange('STORE');
    if (phase !== 'pending') p.exchange('CONFIRMED');
    if (phase === 'gap')
      p.local.db.exec('DELETE FROM replica_retained_version WHERE version_index=1');
    const original = p.prior();
    if (phase === 'invalid signature' || phase === 'unchanged') {
      const before = p.local.db.serialize();
      const obligation =
        phase === 'invalid signature'
          ? { ...late.obligation, signature: late.versions[0]!.versionSignature }
          : late.obligation;
      expect(() => p.receive({ ...late, obligation })).toThrow();
      expect(p.local.db.serialize().equals(before)).toBe(true);
      p.exchange('CONFIRMED');
      expect(p.time).not.toThrow();
    } else {
      p.receive(late);
      p.reopen();
      const reply = p.exchange('DIVERGENT');
      expect(reply).toMatchObject({ conflict: { body: { side: 'peer' } } });
      p.reopen();
      expect(p.time).toThrow();
      expect(p.exchange('DIVERGENT')).toEqual(reply);
    }
    expect(p.prior()).toEqual(original);
  });

  it.each(['pending', 'confirmed', 'gap', 'compatible', 'bad seal', 'other ACCEPT'] as const)(
    'compares a withdrawn delivery with its replacement without reopening the old offer (%s)',
    (phase) => {
      const p = setup();
      const first = p.propose();
      p.exchange('OFFER');
      const different = phase === 'other ACCEPT';
      if (!different) first.decide('ACCEPT');
      const restore = [snapshot(p.host), snapshot(p.local)];
      if (different) first.decide('ACCEPT');
      const prefix = p.exchange('STORE');
      p.exchange('CONFIRMED');
      const earlier = p.time();
      const late = p.answer();
      if (late.kind !== 'STORE') throw new Error('Missing competing delivery');
      expect(late.obligation.body.offerHash).toBe(proofHash(first.offer));
      expect(late.obligation.body.target.point.versionIndex).toBe(2);

      for (const reset of restore) reset();
      p.reopen();
      if (different) first.decide('ACCEPT');
      expect(p.time().receiptId).not.toBe(earlier.receiptId);
      p.exchange('WITHDRAW');
      const replacement = p.propose();
      p.exchange('OFFER');
      replacement.decide('ACCEPT');
      p.exchange('STORE');
      if (phase !== 'pending') p.exchange('CONFIRMED');
      if (phase === 'gap')
        p.local.db.exec('DELETE FROM replica_retained_version WHERE version_index=1');

      const local = (id: string) =>
        p.local.db.transaction(() => readReplicaJournal(p.local.db).assignments.get(id)).deferred();
      const closed = local(first.cmd.assignmentId);
      const active = local(replacement.cmd.assignmentId);
      expect(closed?.withdrawal).toBeTruthy();
      expect(closed?.writes).toHaveLength(0);
      expect(active?.writes).toHaveLength(1);
      const retained = p.prior();
      if (phase === 'compatible' || phase === 'bad seal' || different) {
        const before = p.local.db.serialize();
        const obligation =
          phase === 'bad seal'
            ? { ...late.obligation, signature: late.versions[0]!.versionSignature }
            : late.obligation;
        const old = phase === 'compatible' ? prefix : { ...late, obligation };
        expect(() => p.receive(old)).toThrow();
        expect(p.local.db.serialize().equals(before)).toBe(true);
        p.reopen();
        p.exchange('CONFIRMED');
        expect(p.time).not.toThrow();
      } else {
        p.receive(late);
        p.reopen();
        const reply = p.exchange('DIVERGENT');
        if (reply.kind !== 'DIVERGENT') throw new Error('Missing peer veto');
        expect(reply.conflict.body).toMatchObject({
          side: 'peer',
          offerHash: proofHash(replacement.offer),
        });
        expect(local(replacement.cmd.assignmentId)).toEqual({
          ...active,
          conflict: reply.conflict,
        });
        p.reopen();
        expect(p.time).toThrow();
        expect(p.exchange('DIVERGENT')).toEqual(reply);
      }
      expect(local(first.cmd.assignmentId)).toEqual(closed);
      expect(p.prior()).toEqual(retained);
    },
  );

  it.each(['assignment', 'OFFER', 'STORE'] as const)(
    'blocks %s replay when a callback fences the campaign without changing SQLite',
    (route) => {
      const p = setup();
      const { cmd, decide } = p.propose();
      if (route === 'STORE') {
        p.exchange('OFFER');
        decide('ACCEPT');
      }
      // Drop the reply before it reaches the recipient.
      if (route !== 'assignment') expect(p.answer().kind).toBe(route);
      const { challengeId, report } = p.poll();
      expect(report.body.receipt).toBeNull();
      if (route === 'STORE') expect(report.body.decision?.body.kind).toBe('ACCEPT');
      const db = p.host.db;
      const original = db.serialize();
      const fence = () => {
        fenceReplicaFailure(db, p.campaignId);
      };
      const acceptBaseline = (version: string) => {
        fence();
        return p.server.acceptBaseline(version);
      };
      expect(() =>
        route === 'assignment'
          ? assignReplica(db, p.server, cmd, challengeId, report, fence)
          : answerReplicaReport(db, { ...p.server, acceptBaseline }, challengeId, report),
      ).toThrow('UNAVAILABLE');
      expect(db.serialize().equals(original)).toBe(true);
      p.reopen();
      expect(() => assertNoReplicaFailure(p.host.db, p.campaignId)).toThrow('UNAVAILABLE');
    },
  );

  it.each(['REPORT', 'ACCEPT', 'DECLINE', 'STORE'] as const)(
    'withholds %s on a late recipient fence even when no new journal event is needed',
    (route) => {
      const p = setup();
      const { offer, decide } = p.propose();
      p.exchange('OFFER');
      const commandId = randomUUID();
      const choice = route === 'DECLINE' ? 'DECLINE' : 'ACCEPT';
      decide(choice, commandId);
      const stored = route === 'REPORT' || route === 'STORE' ? p.exchange('STORE') : null;
      if (stored) {
        p.exchange('CONFIRMED');
        p.time();
      }
      const db = p.local.db;
      const before = db.serialize();
      const fence = () => {
        fenceReplicaFailure(db, p.campaignId);
      };
      let reads = 0;
      const client = {
        ...p.client,
        current: () => {
          reads++;
        },
        acceptBaseline: (version: string) => {
          // REPORT performs a separate read after verifying committed storage.
          if (route === 'STORE' || reads === 2) fence();
          return p.client.acceptBaseline(version);
        },
      };
      const replay = () => {
        if (route === 'REPORT')
          return createReplicaReport(db, client, randomUUID(), proofHash(offer));
        if (route === 'STORE') return receiveReplicaDelivery(db, client, stored!);
        return recordReplicaDecision(db, client, proofHash(offer), commandId, choice, fence);
      };
      expect(replay).toThrow('UNAVAILABLE');
      expect(db.serialize().equals(before)).toBe(true);
      p.reopen();
      expect(() => assertNoReplicaFailure(p.local.db, p.campaignId)).toThrow('UNAVAILABLE');
    },
  );

  it.each(['host', 'peer'] as const)(
    'rolls back a new %s decision if its callback fences the campaign',
    (side) => {
      const p = setup();
      const db = side === 'host' ? p.host.db : p.local.db;
      const fence = () => {
        fenceReplicaFailure(db, p.campaignId);
      };
      let attempt: () => unknown;
      if (side === 'host') {
        const { binding, challengeId, report } = p.poll();
        const command = {
          binding,
          target: p.source().target,
          assignmentId: randomUUID(),
          commandId: randomUUID(),
        };
        attempt = () => assignReplica(db, p.server, command, challengeId, report, fence);
      } else {
        const { offer } = p.propose();
        p.exchange('OFFER');
        attempt = () =>
          recordReplicaDecision(db, p.client, proofHash(offer), randomUUID(), 'ACCEPT', fence);
      }
      const original = db.serialize();
      expect(attempt).toThrow();
      expect(db.serialize().equals(original)).toBe(true);
      p.reopen();
      expect(() =>
        assertNoReplicaFailure(side === 'host' ? p.host.db : p.local.db, p.campaignId),
      ).toThrow();
    },
  );
});

describe('evidence without the last manifest', () => {
  it.each(['host', 'peer'] as const)(
    'recognizes a foreign committed draft even without any %s headers',
    (side) => {
      const p = setup();
      const cmd = store(p);
      const versions = p.source().versions;
      const db = side === 'host' ? p.host.db : p.local.db;
      if (side === 'host') {
        db.exec(
          'DELETE FROM campaign_checkpoint_head;DELETE FROM campaign_replica_source;DELETE FROM campaign_checkpoint_version',
        );
        p.exchange('UNVERIFIED');
      } else {
        db.exec('DELETE FROM replica_retained_version');
        expect(p.poll).toThrow();
      }
      const original = p.prior();
      const other = paired();
      const part = other
        .source()
        .versions[0]!.parts.find(
          (json) => s.parseCanonicalObject(json)['family'] === 'campaign_draft',
        )!;
      expect(s.object(s.parseCanonicalObject(part)['fact'])['committedCampaignId']).toBe(
        other.campaignId,
      );
      insertBackupParts(db, side, side === 'host' ? p.campaignId : cmd.assignmentId, versions, [
        part,
      ]);
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side } } });
      p.reopen();
      expect(p.time).toThrow();
      expect(p.prior()).toEqual(original);
    },
  );

  it.each(['same position', 'different predecessor'] as const)(
    'rejects a conflicting lobby history on the peer with %s and no later signature',
    (fault) => {
      const p = setup();
      const restore = snapshot(p.host);
      p.time();
      const alternateVersions = p.source().versions;
      const other = alternateVersions[1]!.parts.find(
        (json) => s.parseCanonicalObject(json)['family'] === 'campaign_lobby_event',
      )!;
      restore();
      p.reopen();
      p.time();
      if (fault === 'different predecessor') p.time();
      const cmd = store(p);
      const db = p.local.db;
      db.exec('DELETE FROM replica_retained_version WHERE version_index>=2');
      if (fault === 'different predecessor')
        expect(
          db
            .prepare(
              "DELETE FROM replica_content_part WHERE first_version=2 AND json_extract(body_json,'$.family')='campaign_lobby_event'",
            )
            .run().changes,
        ).toBe(1);
      expect(p.poll).toThrow();
      insertBackupParts(db, 'peer', cmd.assignmentId, alternateVersions, [other]);
      expect(p.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
      p.reopen();
      expect(p.time).toThrow();
      p.exchange('DIVERGENT');
    },
  );
});
