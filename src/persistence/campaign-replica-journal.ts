import type Database from 'better-sqlite3';
import {
  assertReplicaVisitRoute,
  reduceReplicaVisit,
  type ReplicaVisit,
} from './campaign-replica-visit.js';
import { replicaVersionHeader, retainReplicaParts } from './campaign-replica-parts.js';
import { inspectPromisedReplica } from './campaign-replica-history.js';
import { hasReplicaSchema, networkApplicationStorage as s } from './network-local-application.js';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import {
  proofHash,
  verifyReplicaOffer,
  verifyReplicaReport,
  verifyReplicaObservation,
  detachedReplicaEvidence,
  verifyReplicaDecision,
  verifyReplicaWithdrawal,
  verifyReplicaObligation,
  verifyReplicaConfirmation,
  verifyReplicaConflict,
  type ReplicaOffer,
  type ReplicaReport,
  type ReplicaDecision,
  type ReplicaWithdrawal,
  type ReplicaObligation,
  type ReplicaConfirmation,
  type ReplicaConflict,
  type ReplicaParties,
} from './campaign-replica-claims.js';
import {
  assertNoReplicaFailure,
  commitReplicaStorageHead,
  fenceReplicaFailure,
  hasDurableReplicaFailure,
  hasReplicaStorageHistory,
  readReplicaStorageWitness,
  replicaStorageGenesis,
  type ReplicaStorageWitness,
} from './replica-storage-witness.js';
import {
  replicaPublicIdentity,
  replicaPublicKey,
  type ReplicaVersion,
} from './campaign-replica-version.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
type Side = 'host' | 'peer';

export interface ReplicaAssignment {
  /** Private, signed with the local OPEN. Never part of the transmitted offer. */
  readonly gmRequestJson?: string;
  readonly side: Side;
  readonly parties: ReplicaParties;
  readonly offer: ReplicaOffer;
  decision: ReplicaDecision | null;
  withdrawal: ReplicaWithdrawal | null;
  pending: ReplicaObligation | null;
  confirmed: ReplicaConfirmation | null;
  conflict: ReplicaConflict | null;
  readonly writes: { sequence: number; obligation: ReplicaObligation }[];
}

export type ReplicaChange =
  | { kind: 'VISIT'; visit: ReplicaVisit; retiredByVeto: boolean }
  | { kind: 'OPEN'; parties: ReplicaParties; offer: ReplicaOffer; gmRequestJson?: string }
  | {
      kind: 'OBSERVED_CONFLICT';
      parties: ReplicaParties;
      report: ReplicaReport;
      conflict: ReplicaConflict;
    }
  | { kind: 'DECIDE'; assignmentId: string; decision: ReplicaDecision }
  | { kind: 'WITHDRAW'; assignmentId: string; withdrawal: ReplicaWithdrawal }
  | { kind: 'SEND'; assignmentId: string; decision: ReplicaDecision; obligation: ReplicaObligation }
  | { kind: 'RETAIN'; assignmentId: string; obligation: ReplicaObligation }
  | { kind: 'CONFIRM'; assignmentId: string; receipt: ReplicaConfirmation }
  | {
      kind: 'FREEZE';
      assignmentId: string;
      conflict: ReplicaConflict;
      report?: ReplicaReport;
    };

const EVENT = 'REPLICA-STORAGE-EVENT/v1';
export type ReplicaJournal = {
  readonly witness: ReplicaStorageWitness;
  visit: ReplicaVisit | null;
  previousVisit: ReplicaVisit | null;
  readonly visitIds: Set<string>;
  readonly assignments: Map<string, ReplicaAssignment>;
  readonly commands: Set<string>;
  readonly frozen: Set<string>;
  readonly observedConflicts: Map<string, { offer: ReplicaOffer; conflict: ReplicaConflict }>;
  length: number;
};

export function replicaActive(a: ReplicaAssignment) {
  return !a.withdrawal && a.decision?.body.kind !== 'DECLINE';
}

function unique(
  journal: ReplicaJournal,
  id: string,
  local?: { campaignId: string; decision: ReplicaDecision },
) {
  if (journal.commands.has(id)) return s.fail('INVALID_INPUT');
  const reserved = journal.visitIds.has(id);
  const visit = local && journal.visit?.campaignId === local.campaignId ? journal.visit : null;
  // A fresh UUID must not bypass the intent already displayed or saved on
  // this installation. The same restriction applies when replaying the log.
  if (reserved || (visit && visit.phase !== 'RELEASED')) {
    const pending = visit?.decision;
    if (
      !local ||
      !reserved ||
      visit?.phase !== 'ENTER' ||
      pending?.receiptId !== null ||
      pending.commandId !== id ||
      pending.kind !== local.decision.body.kind ||
      pending.offerHash !== local.decision.body.offerHash
    )
      return s.fail('IDEMPOTENCY_CONFLICT');
  }
  journal.commands.add(id);
}

function open(journal: ReplicaJournal, event: Extract<ReplicaChange, { kind: 'OPEN' }>) {
  const request = Object.hasOwn(event, 'gmRequestJson') ? s.text(event.gmRequestJson) : null;
  s.object(event, ['kind', 'parties', 'offer', ...(request === null ? [] : ['gmRequestJson'])]);
  const { parties, offer } = event;
  verifyReplicaOffer(offer, parties);
  const {
    binding: { pair },
    assignmentId,
    commandId,
    hostStorage,
    peerStorage,
  } = offer.body;
  const { registration } = journal.witness;
  const side = registration.ownerDeviceId === pair.hostDeviceId ? 'host' : 'peer';
  if (request !== null) {
    const command = s.object(s.parseCanonicalObject(request), [
      'commandId',
      'messageType',
      'protocolVersion',
      'role',
      'expectedRevisions',
      'commandKind',
      'workflowCommandId',
      'payload',
    ]);
    const payload = s.object(command['payload'], [
      'contextId',
      'campaignId',
      'deviceId',
      'signedSelection',
      'checkpointInspection',
      'confirmed',
    ]);
    s.vector(command['expectedRevisions']);
    s.uuid(payload['contextId']);
    s.hash(payload['signedSelection']);
    s.hash(payload['checkpointInspection']);
    if (
      side !== 'host' ||
      !offer.body.archiveOrigin ||
      command['role'] !== 'gm' ||
      command['messageType'] !== 'command.request' ||
      command['protocolVersion'] !== 1 ||
      command['commandKind'] !== 'workflow-command' ||
      command['workflowCommandId'] !== 'UI-CMD-REPLICA-ASSIGN' ||
      command['commandId'] !== commandId ||
      payload['campaignId'] !== pair.campaignId ||
      payload['deviceId'] !== pair.peerDeviceId ||
      payload['confirmed'] !== true
    )
      return s.fail();
  }
  if (
    !s.same(registration, (side === 'host' ? hostStorage : peerStorage).registration) ||
    journal.frozen.has(pair.campaignId)
  )
    return s.fail('FOREIGN_OWNER');
  // A changed device key or a replaced storage registration is not a blank slot.
  for (const other of journal.assignments.values()) {
    const existing = other.offer.body.binding.pair;
    if (existing.campaignId !== pair.campaignId || !replicaActive(other)) continue;
    if (
      side === 'peer' ||
      other.side === 'peer' ||
      existing.peerDeviceId === pair.peerDeviceId ||
      existing.peerFingerprint === pair.peerFingerprint
    )
      return s.fail('UNAVAILABLE');
  }
  unique(journal, assignmentId);
  unique(journal, commandId);
  journal.assignments.set(assignmentId, {
    ...(request === null ? {} : { gmRequestJson: request }),
    side,
    parties,
    offer,
    decision: null,
    withdrawal: null,
    pending: null,
    confirmed: null,
    conflict: null,
    writes: [],
  });
}

function reduce(journal: ReplicaJournal, event: ReplicaChange) {
  journal.length = s.increment(journal.length);
  if (event.kind === 'VISIT') {
    s.object(event, ['kind', 'visit', 'retiredByVeto']);
    return reduceReplicaVisit(journal, event.visit, event.retiredByVeto);
  }
  if (event.kind === 'OPEN') return open(journal, event);
  if (event.kind === 'OBSERVED_CONFLICT') {
    s.object(event, ['kind', 'parties', 'report', 'conflict']);
    const { report, parties, conflict } = event;
    verifyReplicaReport(report, parties.peer, report.body.challengeId, report.body.binding);
    const { offer, observed } = detachedReplicaEvidence(report, parties, journal.witness);
    const hash = proofHash(offer);
    if (
      journal.observedConflicts.has(hash) ||
      [...journal.assignments.values()].some((a) => proofHash(a.offer) === hash)
    )
      return s.fail();
    verifyReplicaConflict(conflict, offer, parties);
    if (report.body.conflict) {
      if (!s.same(report.body.conflict, conflict)) return s.fail();
    } else if (
      !observed ||
      conflict.body.side !== 'host' ||
      conflict.body.evidenceHash !== proofHash(report)
    )
      return s.fail();
    journal.observedConflicts.set(hash, { offer, conflict });
    journal.frozen.add(offer.body.binding.pair.campaignId);
    return;
  }
  const a = journal.assignments.get(s.uuid(event.assignmentId)) ?? s.fail();
  const { parties, offer, decision, pending, confirmed, side } = a;
  const { campaignId } = offer.body.binding.pair;
  // A restored peer may have stored a different branch of a closed offer.
  // The only late transition is a permanent veto, never reactivation.
  const hostVeto =
    event.kind === 'FREEZE' && side === 'peer' && event.conflict.body.side === 'host';
  const lateConflict =
    event.kind === 'FREEZE' &&
    ((side === 'host' && event.report !== undefined) ||
      hostVeto ||
      (side === 'peer' && a.withdrawal !== null && decision?.body.kind === 'ACCEPT'));
  if (
    (!replicaActive(a) && !lateConflict) ||
    a.conflict ||
    (journal.frozen.has(campaignId) && event.kind !== 'FREEZE')
  )
    return s.fail('UNAVAILABLE');
  const keys = ['kind', 'assignmentId'];
  switch (event.kind) {
    case 'DECIDE':
      s.object(event, [...keys, 'decision']);
      if (decision || (side === 'host' && event.decision.body.kind !== 'DECLINE')) return s.fail();
      verifyReplicaDecision(event.decision, offer, parties.peer);
      unique(
        journal,
        event.decision.body.commandId,
        side === 'peer' ? { campaignId, decision: event.decision } : undefined,
      );
      a.decision = event.decision;
      return;
    case 'WITHDRAW':
      s.object(event, [...keys, 'withdrawal']);
      if (pending || confirmed) return s.fail();
      verifyReplicaWithdrawal(event.withdrawal, offer, parties.host);
      a.withdrawal = event.withdrawal;
      return;
    case 'SEND':
    case 'RETAIN': {
      const sending = event.kind === 'SEND';
      s.object(event, [...keys, 'obligation', ...(sending ? ['decision'] : [])]);
      if (sending !== (side === 'host') || pending) return s.fail();
      if (sending) {
        if (!decision) {
          verifyReplicaDecision(event.decision, offer, parties.peer);
          unique(journal, event.decision.body.commandId);
          a.decision = event.decision;
        } else if (!s.same(event.decision, decision)) return s.fail();
      }
      verifyReplicaObligation(
        event.obligation,
        offer,
        a.decision ?? s.fail(),
        confirmed,
        parties.host,
      );
      a.pending = event.obligation;
      a.writes.push({ sequence: journal.length, obligation: event.obligation });
      return;
    }
    case 'CONFIRM':
      s.object(event, [...keys, 'receipt']);
      verifyReplicaConfirmation(event.receipt, offer, pending ?? s.fail(), parties.peer);
      a.confirmed = event.receipt;
      a.pending = null;
      return;
    case 'FREEZE':
      if (event.report) {
        // A decision on a different branch is evidence, not a local command.
        // In particular it must never replace a DECLINE or consume another ID.
        s.object(event, [...keys, 'conflict', 'report']);
        const { report, conflict } = event;
        if (side !== 'host') return s.fail();
        verifyReplicaReport(report, parties.peer, report.body.challengeId, report.body.binding);
        const stored = verifyReplicaObservation(report, offer, parties);
        if (report.body.conflict) {
          if (!s.same(report.body.conflict, conflict)) return s.fail();
        } else if (
          !stored ||
          conflict.body.side !== 'host' ||
          conflict.body.evidenceHash !== proofHash(report)
        )
          return s.fail();
      } else {
        s.object(event, [...keys, 'conflict']);
        // A host can prove its own conflict even if this installation's
        // restored history predates consent or records a different decision.
        if (!hostVeto && decision?.body.kind !== 'ACCEPT') return s.fail();
      }
      verifyReplicaConflict(event.conflict, offer, parties);
      a.conflict = event.conflict;
      journal.frozen.add(campaignId);
      return;
    default:
      return s.fail();
  }
}

/** Re-read the complete local assignment chain. Never export this log: distinct
 * campaigns and the two roles on the same installation share its sequence. */
export function readReplicaJournal(db: Db): ReplicaJournal {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  const witness = readReplicaStorageWitness(db) ?? s.fail('UNAVAILABLE');
  const { registration } = witness;
  const key = replicaPublicKey(replicaPublicIdentity(db, registration.ownerDeviceId));
  const result: ReplicaJournal = {
    witness,
    visit: null,
    previousVisit: null,
    visitIds: new Set(),
    assignments: new Map(),
    commands: new Set(),
    frozen: new Set(),
    observedConflicts: new Map(),
    length: 0,
  };
  let previousHash = replicaStorageGenesis(registration);
  for (const row of db
    .prepare<[], Row>('SELECT * FROM replica_storage_event ORDER BY sequence')
    .iterate()) {
    const sequence = s.increment(result.length);
    const json = s.text(row['record_json']);
    const hash = s.sha(json);
    if (
      row['sequence'] !== sequence ||
      row['previous_hash'] !== previousHash ||
      row['record_hash'] !== hash
    )
      return s.fail();
    const event = s.object(s.parseCanonicalObject(json)['event']);
    const body = {
      schemaVersion: 1,
      registrationId: registration.registrationId,
      sequence,
      previousHash,
      event,
    };
    if (s.canonical(body) !== json) return s.fail();
    checkPublicImportSeal(key, EVENT, body, s.text(row['signature']));
    reduce(result, event as ReplicaChange);
    previousHash = hash;
  }
  if (previousHash !== witness.headHash) return s.fail('SOURCE_CHANGED');
  return result;
}

interface WritePlan<T> {
  readonly result: T;
  readonly event?: ReplicaChange;
  readonly versions?: readonly ReplicaVersion[];
}

function persistVersions(
  db: Db,
  a: ReplicaAssignment,
  sequence: number,
  versions: readonly ReplicaVersion[],
) {
  const start = a.confirmed?.body.target.point.versionIndex ?? 0;
  if (!versions.length || start + versions.length !== a.pending?.body.target.point.versionIndex)
    return s.fail();
  const id = a.offer.body.assignmentId;
  const before = s.changes(db);
  const write = db.prepare('INSERT INTO replica_retained_version VALUES (?,?,?,?)');
  const read = db.prepare<[string, number], Row>(
    'SELECT * FROM replica_retained_version WHERE assignment_id=? AND version_index=?',
  );
  const retain = retainReplicaParts(db, id, start, a.offer.body.peerStorage.registration);
  let added = 0;
  for (const [offset, v] of versions.entries()) {
    const index = start + offset + 1;
    const json = s.canonical(replicaVersionHeader(v));
    added += retain(index, v);
    if (
      write.run(id, index, sequence, json).changes !== 1 ||
      !s.same(read.get(id, index), {
        assignment_id: id,
        version_index: index,
        storage_sequence: sequence,
        version_json: json,
      })
    )
      return s.fail('SOURCE_CHANGED');
  }
  if (s.changes(db) !== before + versions.length + added) return s.fail('SOURCE_CHANGED');
}

/** One local decision at a time. Neither signing a proposal nor replaying an
 * earlier request is evidence that bytes have reached the other installation. */
export function changeReplicaJournal<T>(
  db: Db,
  plan: (journal: ReplicaJournal) => WritePlan<T>,
): T {
  return commitReplicaStorageHead(db, (previous) => {
    const stamp = s.changes(db);
    const journal = readReplicaJournal(db);
    if (!s.same(journal.witness, previous)) return s.fail('SOURCE_CHANGED');
    const { result, event, versions } = plan(journal);
    if (s.changes(db) !== stamp || !db.inTransaction) return s.fail('SOURCE_CHANGED');
    if (!event) {
      if (versions) return s.fail();
      return { result, nextHeadHash: previous.headHash };
    }
    const now = readReplicaJournal(db);
    const reserved = new Set(now.commands);
    const previousVisit = now.visit;
    const alreadyFrozen = previousVisit !== null && now.frozen.has(previousVisit.campaignId);
    const { registration, headHash: previousHash } = previous;
    reduce(now, event);
    // Validate the entire transition before fencing. Any subsequent failure,
    // including an interrupted signature or SQL write, must preserve the veto.
    if (event.kind === 'FREEZE') {
      const a = now.assignments.get(event.assignmentId) ?? s.fail();
      fenceReplicaFailure(db, a.offer.body.binding.pair.campaignId);
    } else if (event.kind === 'OBSERVED_CONFLICT') {
      fenceReplicaFailure(db, event.report.body.binding.pair.campaignId);
    } else if (event.kind === 'VISIT') {
      assertExpectedReplicaStorage(db, now, event.visit.campaignId);
      assertReplicaVisitRoute(db, now, event.visit, previousVisit);
      // The guard can fence the previous campaign without changing SQLite.
      // A replacement prepared against its RETURNED snapshot must then retry.
      if (event.retiredByVeto) {
        const id = previousVisit?.campaignId ?? s.fail();
        if (!alreadyFrozen && !hasDurableReplicaFailure(db, id)) return s.fail('UNAVAILABLE');
      } else if (previousVisit?.phase === 'RETURNED')
        assertNoReplicaFailure(db, previousVisit.campaignId);
      assertNoReplicaFailure(db, event.visit.campaignId);
    } else {
      // A caller can establish a veto without changing SQLite. Recheck after
      // all plan callbacks and before advancing either durable witness.
      const offer =
        event.kind === 'OPEN'
          ? event.offer
          : (now.assignments.get(event.assignmentId) ?? s.fail()).offer;
      for (const id of now.commands) {
        if (reserved.has(id)) continue;
        if (event.kind === 'DECIDE' && now.visitIds.has(id) && id === event.decision.body.commandId)
          s.assertReplicaDecisionSlot(db, event.decision.body);
        else s.assertUnused(db, id);
      }
      assertNoReplicaFailure(db, offer.body.binding.pair.campaignId);
    }
    const sequence = now.length;
    const body = {
      schemaVersion: 1,
      registrationId: registration.registrationId,
      sequence,
      previousHash,
      event,
    };
    const json = s.canonical(body);
    const hash = s.sha(json);
    const signature = sealImport(db, registration.ownerDeviceId, EVENT, body);
    checkPublicImportSeal(
      replicaPublicKey(replicaPublicIdentity(db, registration.ownerDeviceId)),
      EVENT,
      body,
      signature,
    );
    const saved = db
      .prepare('INSERT INTO replica_storage_event VALUES (?,?,?,?,?) RETURNING *')
      .get(sequence, previousHash, json, hash, signature);
    if (
      !s.same(saved, {
        sequence,
        previous_hash: previousHash,
        record_json: json,
        record_hash: hash,
        signature,
      }) ||
      s.changes(db) !== stamp + 1
    )
      return s.fail('SOURCE_CHANGED');
    if (event.kind === 'RETAIN')
      persistVersions(
        db,
        now.assignments.get(event.assignmentId) ?? s.fail(),
        sequence,
        versions ?? s.fail(),
      );
    else if (versions) return s.fail();
    return { result, nextHeadHash: hash };
  });
}

/** A locally accepted assignment has a dedicated area. RETAIN must be
 * atomic with its rows. Even after WITHDRAW, surviving bytes with no such
 * journal entry contradict that history. An unrelated area proves nothing. */
export function unexpectedReplicaStorage(db: Db, journal: ReplicaJournal, campaignId: string) {
  for (const [id, a] of journal.assignments) {
    if (
      a.side !== 'peer' ||
      a.decision?.body.kind !== 'ACCEPT' ||
      a.writes.length ||
      a.offer.body.binding.pair.campaignId !== campaignId
    )
      continue;
    if (
      db
        .prepare(
          `SELECT 1 FROM replica_retained_version WHERE assignment_id=?
        UNION ALL SELECT 1 FROM replica_content_part WHERE side='peer' AND owner_id=? LIMIT 1`,
        )
        .get(id, id)
    )
      return a;
  }
  return null;
}

// A VISIT already owns a verified journal in the caller's transaction.
// Recursing through the full participation reader could re-enter its OPEN.
export function assertExpectedReplicaStorage(db: Db, journal: ReplicaJournal, campaignId: string) {
  if (!db.inTransaction) return s.fail('INVALID_INPUT');
  if (journal.frozen.has(campaignId)) return s.fail('UNAVAILABLE');
  if (unexpectedReplicaStorage(db, journal, campaignId)) {
    fenceReplicaFailure(db, campaignId);
    return s.fail('UNAVAILABLE');
  }
}

/** Earlier schemas have no replica history. A partial registration or a broken
 * independent seal cannot be treated as an empty ledger after a restart. */
export function assertReplicaWritable(db: Db, campaignId: string): void {
  checkAccess(db, campaignId, true);
}

// The holder can still use its own seat while the game is healthy. This
// check never grants a right to mutate the replicated campaign itself.
export function assertReplicaParticipation(db: Db, campaignId: string): void {
  checkAccess(db, campaignId, false);
}

function checkAccess(db: Db, campaignId: string, writing: boolean): void {
  if (!db.inTransaction)
    return db.transaction(() => checkAccess(db, campaignId, writing)).deferred();
  assertNoReplicaFailure(db, campaignId);
  if (!hasReplicaSchema(db)) return;
  if (hasReplicaStorageHistory(db)) {
    const journal = readReplicaJournal(db);
    assertExpectedReplicaStorage(db, journal, campaignId);
    for (const a of journal.assignments.values()) {
      if (a.offer.body.binding.pair.campaignId !== campaignId || !replicaActive(a)) continue;
      if (a.side === 'peer') {
        if (writing) return s.fail('UNAVAILABLE');
        continue;
      }
      if (!a.writes.length) continue;
      const { status } = inspectPromisedReplica(db, a);
      // The enclosing campaign transaction must roll back. Preserve a proven
      // conflict outside it even if the damaged bytes are restored before sync.
      if (status === 'DIVERGENT') fenceReplicaFailure(db, campaignId);
      if (status !== 'CONFIRMED') return s.fail('UNAVAILABLE');
    }
    return;
  }
  assertEmptyReplicaStorage(db);
}

export function assertEmptyReplicaStorage(db: Db): void {
  if (
    db
      .prepare(
        'SELECT 1 FROM replica_storage_event UNION ALL SELECT 1 FROM replica_retained_version UNION ALL SELECT 1 FROM replica_content_part UNION ALL SELECT 1 FROM campaign_replica_source LIMIT 1',
      )
      .get()
  )
    return s.fail('UNAVAILABLE');
}
