import type Database from 'better-sqlite3';
import {
  networkApplicationStorage as s,
  type LocalNetworkScope,
  type NetworkPublicIdentity,
} from './network-local-application.js';
import {
  readLocalReplicaPeer,
  assertReplicaPeerBinding,
  type ReplicaPeerBinding,
} from './campaign-replica-peer.js';
import {
  hasReplicaVersionArray,
  replicaBoundary,
  replicaPublicIdentity,
  verifyReplicaVersions,
  type ReplicaVersion,
} from './campaign-replica-version.js';
import {
  changeReplicaJournal,
  readReplicaJournal,
  replicaActive,
  type ReplicaAssignment,
  type ReplicaJournal,
  type ReplicaChange,
} from './campaign-replica-journal.js';
import {
  makeReplicaProof,
  proofHash,
  targetFor,
  verifyReplicaOffer,
  verifyReplicaObligation,
  verifyReplicaConflict,
  verifyReplicaWithdrawal,
  type ReplicaOffer,
  type ReplicaDecision,
  type ReplicaObligation,
  type ReplicaConflict,
  type ReplicaWithdrawal,
  type ReplicaReport,
  type ReplicaConfirmation,
} from './campaign-replica-claims.js';
import {
  assignmentOrigin,
  inspectRetainedReplica,
  assertReplicaArea,
  type ReplicaCompatibility,
} from './campaign-replica-history.js';
import { assertNoReplicaFailure, fenceReplicaFailure } from './replica-storage-witness.js';

type Db = Database.Database;

export interface LocalReplicaScope {
  readonly scope: LocalNetworkScope;
  readonly campaignId: string;
  readonly host: NetworkPublicIdentity;
  readonly acceptBaseline: ReplicaCompatibility;
  /** A verified technical connection is required even if there is no player seat. */
  readonly current: (binding: ReplicaPeerBinding) => void;
}

export type ReplicaDelivery =
  | { kind: 'OFFER'; offer: ReplicaOffer }
  | { kind: 'WITHDRAW'; withdrawal: ReplicaWithdrawal }
  | { kind: 'STORE'; obligation: ReplicaObligation; versions: readonly ReplicaVersion[] }
  | { kind: 'DIVERGENT'; conflict: ReplicaConflict }
  | { kind: 'CONFIRMED' | 'NO_OFFER' | 'DECLINED' | 'UNVERIFIED' | 'RECHECK' };

export function blockReplica(db: Db, a: ReplicaAssignment, evidence: string | ReplicaConflict) {
  const { offer, parties, side } = a;
  const conflict: ReplicaConflict =
    typeof evidence === 'string'
      ? makeReplicaProof(db, parties[side].ownerDeviceId, {
          kind: 'DIVERGENT',
          side,
          offerHash: proofHash(offer),
          evidenceHash: evidence,
        })
      : evidence;
  verifyReplicaConflict(conflict, offer, parties);
  // Persist the independent barrier before attempting the SQL record. A failed
  // transaction cannot leave an already observed conflict writable on restart.
  fenceReplicaFailure(db, offer.body.binding.pair.campaignId);
  const event: ReplicaChange = { kind: 'FREEZE', assignmentId: offer.body.assignmentId, conflict };
  return { conflict, event };
}

function local(db: Db, context: LocalReplicaScope) {
  const { scope, host, campaignId } = context;
  const binding = readLocalReplicaPeer(db, scope, host, campaignId);
  s.guarded(db, context.current, binding, 'APPLY');
  const peer = replicaPublicIdentity(db, scope.ownerDeviceId);
  return { binding, parties: { host, peer } };
}

function find(journal: ReplicaJournal, binding: ReplicaPeerBinding, hash: string | null) {
  let active: ReplicaAssignment | null = null;
  let exact: ReplicaAssignment | null = null;
  for (const a of journal.assignments.values()) {
    const pair = a.offer.body.binding.pair;
    if (pair.campaignId !== binding.pair.campaignId) continue;
    if (!s.same(pair, binding.pair) || a.side !== 'peer') return s.fail('FOREIGN_OWNER');
    if (replicaActive(a)) active = a;
    if (hash !== null && proofHash(a.offer) === hash) exact = a;
  }
  return exact ?? active;
}

/** Never announce a successful write until a separate transaction has read the
 * committed versions, attachments, receipt frontier and independent witness. */
function verifyStored(db: Db, context: LocalReplicaScope) {
  changeReplicaJournal(db, (journal) => {
    const { binding, parties } = local(db, context);
    const a = find(journal, binding, null);
    if (!a || a.conflict) return { result: undefined };
    const checked = inspectRetainedReplica(db, a, context.acceptBaseline);
    if (checked.status === 'DIVERGENT') {
      if (!a.pending && !a.confirmed && a.decision?.body.kind !== 'ACCEPT') return s.fail();
      return { event: blockReplica(db, a, checked.evidenceHash).event, result: undefined };
    }
    // A previous FREEZE may have rolled back after the independent marker
    // was flushed. Only re-proving the conflict may advance that journal.
    assertNoReplicaFailure(db, context.campaignId);
    if (checked.status === 'UNVERIFIED') return s.fail('UNAVAILABLE');
    if (!a.pending) return { result: undefined };
    const receipt: ReplicaConfirmation = makeReplicaProof(db, parties.peer.ownerDeviceId, {
      kind: 'STORED',
      obligationHash: proofHash(a.pending),
      target: a.pending.body.target,
      witness: journal.witness,
    });
    const event: ReplicaChange = {
      kind: 'CONFIRM',
      assignmentId: a.offer.body.assignmentId,
      receipt,
    };
    return { event, result: undefined };
  });
}

/** Sent directly to the paired host, never through an application projection. */
export function createReplicaReport(
  db: Db,
  context: LocalReplicaScope,
  challengeId: string,
  requestedOfferHash: string | null,
  comparisonIndex: number | null = null,
): ReplicaReport {
  if (db.inTransaction) return s.fail('INVALID_INPUT');
  verifyStored(db, context);
  return db
    .transaction(() => {
      const before = s.changes(db);
      const { binding } = local(db, context);
      const journal = readReplicaJournal(db);
      const a = find(journal, binding, requestedOfferHash);
      let retained: ReplicaReport['body']['retained'];
      if (!a?.conflict) {
        assertNoReplicaFailure(db, context.campaignId);
        assertReplicaArea(db, journal.assignments);
        if (a) {
          const checked = inspectRetainedReplica(db, a, context.acceptBaseline);
          if (a.pending || checked.status !== 'CONFIRMED') return s.fail('UNAVAILABLE');
          if (a.confirmed)
            retained = {
              obligation: a.writes.at(-1)?.obligation ?? s.fail(),
              boundary:
                comparisonIndex !== null && s.integer(comparisonIndex) < checked.versions.length
                  ? replicaBoundary(
                      checked.versions[comparisonIndex - 1] ?? s.fail(),
                      comparisonIndex,
                    )
                  : null,
            };
        }
      }
      if (s.at(db, 'campaign', 'campaign_id', context.campaignId)) return s.fail('FOREIGN_OWNER');
      if (s.changes(db) !== before || !db.inTransaction) return s.fail('SOURCE_CHANGED');
      return makeReplicaProof(db, context.scope.ownerDeviceId, {
        kind: 'REPORT' as const,
        challengeId: s.uuid(challengeId),
        binding,
        witness: journal.witness,
        offerHash: a ? proofHash(a.offer) : null,
        decision: a?.decision ?? null,
        receipt: a?.confirmed ?? null,
        conflict: a?.conflict ?? null,
        ...(retained ? { retained } : {}),
      });
    })
    .deferred();
}

export function recordReplicaDecision(
  db: Db,
  context: LocalReplicaScope,
  offerHash: string,
  commandId: string,
  kind: 'ACCEPT' | 'DECLINE',
  verifyContext: (offer: ReplicaOffer) => void,
): ReplicaDecision {
  return changeReplicaJournal(db, (journal) => {
    const { binding, parties } = local(db, context);
    const a = find(journal, binding, s.hash(offerHash)) ?? s.fail('NOT_FOUND');
    if (proofHash(a.offer) !== offerHash || a.conflict) return s.fail('SOURCE_CHANGED');
    assertNoReplicaFailure(db, context.campaignId);
    s.guarded(db, verifyContext, a.offer, a.decision ? 'REPLAY' : 'APPLY');
    const decision: ReplicaDecision = makeReplicaProof(db, parties.peer.ownerDeviceId, {
      kind,
      offerHash,
      commandId: s.uuid(commandId),
    });
    if (a.decision) {
      if (!s.same(a.decision, decision)) return s.fail('INVALID_INPUT');
      return { result: a.decision };
    }
    if (!s.same(binding, a.offer.body.binding) || a.withdrawal) return s.fail('SOURCE_CHANGED');
    assertReplicaArea(db, journal.assignments);
    return {
      result: decision,
      event: { kind: 'DECIDE', assignmentId: a.offer.body.assignmentId, decision },
    };
  });
}

function acceptBytes(
  db: Db,
  context: LocalReplicaScope,
  a: ReplicaAssignment,
  obligation: ReplicaObligation,
  versions: readonly ReplicaVersion[],
): ReplicaChange | null {
  const { decision, confirmed, pending, offer, parties } = a;
  if (!decision || decision.body.kind !== 'ACCEPT' || !hasReplicaVersionArray(versions))
    return s.fail('UNAVAILABLE');
  const existing = inspectRetainedReplica(db, a, context.acceptBaseline);
  if (existing.status === 'UNVERIFIED') return s.fail('UNAVAILABLE');
  if (existing.status === 'DIVERGENT') return blockReplica(db, a, existing.evidenceHash).event;
  const old = existing.versions;
  if (pending || confirmed?.body.obligationHash === proofHash(obligation)) {
    if (pending && !s.same(pending, obligation)) return s.fail('SOURCE_CHANGED');
    const prior = a.writes.at(-2)?.obligation.body.target.point.versionIndex ?? 0;
    if (!s.same(old.slice(prior), versions)) return s.fail('SOURCE_CHANGED');
    return null;
  }
  verifyReplicaObligation(obligation, offer, decision, confirmed, parties.host);
  const full = [...old, ...versions];
  if (!versions.length || full.length !== obligation.body.target.point.versionIndex)
    return s.fail('UNAVAILABLE');
  const point = verifyReplicaVersions(assignmentOrigin(a), full, context.acceptBaseline);
  if (!s.same(targetFor(point, full), obligation.body.target)) return s.fail('SOURCE_CHANGED');
  return { kind: 'RETAIN', assignmentId: offer.body.assignmentId, obligation };
}

export function receiveReplicaDelivery(
  db: Db,
  context: LocalReplicaScope,
  delivery: ReplicaDelivery,
) {
  return changeReplicaJournal(db, (journal) => {
    const { binding, parties } = local(db, context);
    const a = find(journal, binding, null);
    if (a?.conflict) return { result: undefined };
    if (delivery.kind === 'DIVERGENT') {
      if (!a || a.decision?.body.kind !== 'ACCEPT') return s.fail('UNAVAILABLE');
      return { result: undefined, event: blockReplica(db, a, delivery.conflict).event };
    }
    assertNoReplicaFailure(db, context.campaignId);
    if (s.at(db, 'campaign', 'campaign_id', context.campaignId)) return s.fail('FOREIGN_OWNER');
    if (delivery.kind === 'OFFER') {
      const { offer } = delivery;
      verifyReplicaOffer(offer, parties);
      assertReplicaPeerBinding(binding, offer.body.binding);
      if (a) {
        if (!s.same(offer, a.offer)) return s.fail('SOURCE_CHANGED');
        return { result: undefined };
      }
      assertReplicaArea(db, journal.assignments);
      if (!s.same(offer.body.peerStorage.registration, journal.witness.registration))
        return s.fail('FOREIGN_OWNER');
      return { result: undefined, event: { kind: 'OPEN', parties, offer } };
    }
    if (delivery.kind === 'WITHDRAW') {
      if (!a) return { result: undefined };
      verifyReplicaWithdrawal(delivery.withdrawal, a.offer, parties.host);
      return {
        result: undefined,
        event: {
          kind: 'WITHDRAW',
          assignmentId: a.offer.body.assignmentId,
          withdrawal: delivery.withdrawal,
        },
      };
    }
    if (delivery.kind === 'STORE') {
      if (!a) return s.fail('UNAVAILABLE');
      const event = acceptBytes(db, context, a, delivery.obligation, delivery.versions);
      if (!event) return { result: undefined };
      if (event.kind !== 'RETAIN') return { result: undefined, event };
      assertReplicaArea(db, journal.assignments);
      return { result: undefined, event, versions: delivery.versions };
    }
    if (!['NO_OFFER', 'CONFIRMED', 'UNVERIFIED', 'DECLINED', 'RECHECK'].includes(delivery.kind))
      return s.fail('INVALID_INPUT');
    return { result: undefined };
  });
}
