import type Database from 'better-sqlite3';
import { replicaVersionHeader } from './campaign-replica-parts.js';
import {
  networkApplicationStorage as s,
  type LocalNetworkScope,
  type NetworkPublicIdentity,
} from './network-local-application.js';
import {
  readLocalReplicaPeer,
  readArchiveReplicaPeer,
  type ReplicaArchiveSelection,
  assertReplicaPeerBinding,
  type ReplicaPeerBinding,
} from './campaign-replica-peer.js';
import {
  hasReplicaVersionArray,
  replicaBoundary,
  replicaPublicIdentity,
  replicaPublicKey,
  verifyReplicaRow,
  verifyReplicaVersions,
  type ReplicaVersion,
} from './campaign-replica-version.js';
import {
  changeReplicaJournal,
  readReplicaJournal,
  replicaActive,
  unexpectedReplicaStorage,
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
  obligationForAssignment,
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
  type ReplicaComparison,
} from './campaign-replica-history.js';
import { readRecordedCampaignConnection } from './local-campaign-connection.js';
import { assertNoReplicaFailure, fenceReplicaFailure } from './replica-storage-witness.js';

type Db = Database.Database;

export interface LocalReplicaScope {
  /** Private archive channel only. Never inferred from a failed live OPEN. */
  readonly archive?: ReplicaArchiveSelection;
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

export function blockReplica(
  db: Db,
  a: Pick<ReplicaAssignment, 'offer' | 'parties' | 'side'>,
  evidence: string | ReplicaConflict,
) {
  const { offer, parties, side } = a;
  let conflict: ReplicaConflict;
  if (typeof evidence === 'string') {
    const body = {
      kind: 'DIVERGENT' as const,
      side,
      offerHash: proofHash(offer),
      evidenceHash: s.hash(evidence),
    };
    try {
      conflict = makeReplicaProof(db, parties[side].ownerDeviceId, body);
      verifyReplicaConflict(conflict, offer, parties);
    } catch (error) {
      // Local evidence was already verified before this signing attempt.
      fenceReplicaFailure(db, offer.body.binding.pair.campaignId);
      throw error;
    }
  } else {
    verifyReplicaConflict(evidence, offer, parties);
    conflict = evidence;
  }
  const event: ReplicaChange = { kind: 'FREEZE', assignmentId: offer.body.assignmentId, conflict };
  return { conflict, event };
}

function local(db: Db, context: LocalReplicaScope) {
  const { scope, host, campaignId } = context;
  const { binding, retired } = context.archive
    ? readArchiveReplicaPeer(db, scope, host, campaignId, context.archive)
    : { binding: readLocalReplicaPeer(db, scope, host, campaignId), retired: false };
  s.guarded(db, context.current, binding, 'APPLY');
  const peer = replicaPublicIdentity(db, scope.ownerDeviceId);
  return { binding, retired, parties: { host, peer } };
}

function find(journal: ReplicaJournal, binding: ReplicaPeerBinding, hash: string | null) {
  let active: ReplicaAssignment | null = null;
  let veto: ReplicaAssignment | null = null;
  let exact: ReplicaAssignment | null = null;
  for (const a of journal.assignments.values()) {
    const pair = a.offer.body.binding.pair;
    if (pair.campaignId !== binding.pair.campaignId) continue;
    if (!s.same(pair, binding.pair) || a.side !== 'peer') return s.fail('FOREIGN_OWNER');
    if (replicaActive(a)) active = a;
    if (a.conflict) veto = a;
    if (hash !== null && proofHash(a.offer) === hash) exact = a;
  }
  // A restored branch can retain a signed conflict on an already closed
  // offer. Its withdrawal stays effective even when a newer offer exists.
  return exact ?? veto ?? active;
}

/** Never announce a successful write until a separate transaction has read the
 * committed versions, attachments, receipt frontier and independent witness. */
function verifyStored(db: Db, context: LocalReplicaScope) {
  changeReplicaJournal(db, (journal) => {
    const { binding, parties } = local(db, context);
    const current = find(journal, binding, null);
    if (current?.conflict) return { result: undefined };
    const a = unexpectedReplicaStorage(db, journal, binding.pair.campaignId) ?? current;
    if (!a) return { result: undefined };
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
  if (context.archive && requestedOfferHash !== context.archive.offerHash)
    return s.fail('FOREIGN_OWNER');
  verifyStored(db, context);
  return db
    .transaction(() => {
      const before = s.changes(db);
      const { binding } = local(db, context);
      const journal = readReplicaJournal(db);
      // A stale request for a closed offer cannot hide a current conflict
      // or the receipt needed to detect one on the other installation.
      const active = find(journal, binding, null);
      const a =
        requestedOfferHash === null || active?.conflict || active?.confirmed
          ? active
          : find(journal, binding, requestedOfferHash);
      let boundary: ReturnType<typeof replicaBoundary> | null = null;
      if (!a?.conflict) {
        // A signed retirement can retain a permanent veto even if the
        // restored files no longer include the original external marker.
        if (journal.frozen.has(context.campaignId)) return s.fail('UNAVAILABLE');
        assertNoReplicaFailure(db, context.campaignId);
        assertReplicaArea(db, journal.assignments);
        if (a) {
          const checked = inspectRetainedReplica(db, a, context.acceptBaseline);
          if (a.pending || checked.status !== 'CONFIRMED') return s.fail('UNAVAILABLE');
          if (
            a.confirmed &&
            comparisonIndex !== null &&
            s.integer(comparisonIndex) < checked.versions.length
          )
            boundary = replicaBoundary(
              checked.versions[comparisonIndex - 1] ?? s.fail(),
              comparisonIndex,
            );
        }
      }
      // A conflict may leave a later RETAIN pending. The last confirmed
      // receipt still identifies the preceding obligation in that case.
      const retained = a?.confirmed
        ? { obligation: a.writes.at(a.pending ? -2 : -1)?.obligation ?? s.fail(), boundary }
        : null;
      if (s.at(db, 'campaign', 'campaign_id', context.campaignId)) return s.fail('FOREIGN_OWNER');
      if (s.changes(db) !== before || !db.inTransaction) return s.fail('SOURCE_CHANGED');
      // Checking the retained baseline may set a failure marker outside
      // SQLite. Only the conflict itself may still be reported in that case.
      if (!a?.conflict) assertNoReplicaFailure(db, binding.pair.campaignId);
      return makeReplicaProof(db, context.scope.ownerDeviceId, {
        kind: 'REPORT' as const,
        challengeId: s.uuid(challengeId),
        binding,
        witness: journal.witness,
        offerHash: a ? proofHash(a.offer) : null,
        // A withdrawal supersedes consent. Only a signed peer veto carries
        // both records, as evidence of the original custody boundary.
        decision: a?.withdrawal && a.conflict?.body.side !== 'peer' ? null : (a?.decision ?? null),
        ...(a?.withdrawal ? { withdrawal: a.withdrawal } : {}),
        receipt: a?.confirmed ?? null,
        conflict: a?.conflict ?? null,
        ...(retained ? { retained } : {}),
        ...(a && (a.confirmed || a.conflict) && proofHash(a.offer) !== requestedOfferHash
          ? { original: a.offer }
          : {}),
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
  if (context.archive) return s.fail('UNAVAILABLE');
  return changeReplicaJournal(db, (journal) => {
    const { binding, parties } = local(db, context);
    const a = find(journal, binding, s.hash(offerHash)) ?? s.fail('NOT_FOUND');
    if (proofHash(a.offer) !== offerHash || a.conflict) return s.fail('SOURCE_CHANGED');
    assertNoReplicaFailure(db, context.campaignId);
    s.guarded(db, verifyContext, a.offer, a.decision ? 'REPLAY' : 'APPLY');
    assertNoReplicaFailure(db, binding.pair.campaignId);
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

// A delayed STORE may no longer follow the current receipt. Its independently
// sealed positions can still disprove the retained history. Untrusted wire
// bytes must not enter the local corruption classifier.
function compareDelivery(
  a: ReplicaAssignment,
  obligation: ReplicaObligation,
  versions: readonly ReplicaVersion[],
): ReplicaComparison {
  const { offer, parties } = a;
  const { target } = obligationForAssignment(
    obligation,
    offer,
    a.decision ?? s.fail(),
    parties.host,
  );
  const origin = assignmentOrigin(a);
  const key = replicaPublicKey(parties.host);
  const start = target.point.versionIndex - versions.length;
  if (start < 0 || !versions.length) return s.fail('INVALID_INPUT');
  const headers: { index: number; contentJson: string; recordJson: string }[] = [];
  const positions = versions.map((value, offset) => {
    const index = start + offset + 1;
    const v = { ...value };
    const versionHash = verifyReplicaRow(key, origin, index, v);
    headers.push({ index, contentJson: v.contentJson, recordJson: v.recordJson });
    if (offset && v.previousSourceHash !== versions[offset - 1]?.sourceHash)
      return s.fail('SOURCE_CHANGED');
    return {
      index,
      versionHash,
      sourceHash: v.sourceHash,
      previousSourceHash: v.previousSourceHash,
    };
  });
  const last = positions.at(-1) ?? s.fail();
  if (last.versionHash !== target.point.versionHash || last.sourceHash !== target.point.sourceHash)
    return s.fail('SOURCE_CHANGED');
  return { targets: [target], positions, headers };
}

function acceptBytes(
  db: Db,
  context: LocalReplicaScope,
  a: ReplicaAssignment,
  addressed: ReplicaAssignment,
  obligation: ReplicaObligation,
  versions: readonly ReplicaVersion[],
): ReplicaChange | null {
  const { decision, confirmed, pending, offer, parties } = a;
  if (!decision || decision.body.kind !== 'ACCEPT' || !hasReplicaVersionArray(versions))
    return s.fail('UNAVAILABLE');
  // Another backup can have a SEND for a proposal we withdrew before
  // replacing it. Authenticate that SEND against its own preserved ACCEPT.
  const replaced = addressed !== a;
  if (
    replaced &&
    (!addressed.withdrawal ||
      !a.writes.length ||
      !s.same(assignmentOrigin(addressed), assignmentOrigin(a)))
  )
    return s.fail('SOURCE_CHANGED');
  const late = pending
    ? !s.same(pending, obligation)
    : confirmed &&
      confirmed.body.obligationHash !== proofHash(obligation) &&
      (obligation.body.previousReceiptHash !== proofHash(confirmed) ||
        obligation.body.target.point.versionIndex <= confirmed.body.target.point.versionIndex);
  let incoming = replaced || late ? compareDelivery(addressed, obligation, versions) : undefined;
  let existing = inspectRetainedReplica(db, a, context.acceptBaseline, incoming);
  if (!incoming && existing.status === 'UNVERIFIED') {
    // Replaying the same STORE cannot repair a gap. Its authenticated rows
    // may still contradict surviving positions inside the original delivery.
    incoming = compareDelivery(a, obligation, versions);
    existing = inspectRetainedReplica(db, a, context.acceptBaseline, incoming);
  }
  if (existing.status === 'UNVERIFIED') return s.fail('UNAVAILABLE');
  if (existing.status === 'DIVERGENT')
    return blockReplica(
      db,
      a,
      incoming
        ? s.sha(
            s.canonical({
              observed: { targets: incoming.targets, positions: incoming.positions },
              commitment: proofHash(obligation),
              retained: existing.evidenceHash,
            }),
          )
        : existing.evidenceHash,
    ).event;
  // Only a contradiction can affect the replacement. Never acknowledge or
  // retain an old delivery, even if its entire prefix is compatible.
  if (replaced) return s.fail('SOURCE_CHANGED');
  assertNoReplicaFailure(db, offer.body.binding.pair.campaignId);
  const old = existing.versions;
  if (pending || confirmed?.body.obligationHash === proofHash(obligation)) {
    if (pending && !s.same(pending, obligation)) return s.fail('SOURCE_CHANGED');
    const prior = a.writes.at(-2)?.obligation.body.target.point.versionIndex ?? 0;
    if (old.length - prior !== versions.length) return s.fail('SOURCE_CHANGED');
    for (const [i, v] of versions.entries()) {
      const saved = old[prior + i] ?? s.fail();
      if (
        !s.same(replicaVersionHeader(saved), replicaVersionHeader(v)) ||
        saved.parts.length !== v.parts.length ||
        saved.parts.some((part, n) => part !== v.parts[n])
      )
        return s.fail('SOURCE_CHANGED');
    }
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
  if (
    context.archive &&
    (delivery.kind === 'OFFER' ||
      delivery.kind === 'NO_OFFER' ||
      (delivery.kind === 'WITHDRAW' &&
        delivery.withdrawal.body.offerHash !== context.archive.offerHash))
  )
    return s.fail('UNAVAILABLE');
  return changeReplicaJournal(db, (journal) => {
    const { binding, parties, retired } = local(db, context);
    const a = find(journal, binding, null);
    // A prior SEND may have lost its very first packet. The archive host
    // cannot make a new assignment. acceptBytes verifies the signed obligation
    // against this exact ACCEPT and the previously agreed version.
    if (
      retired &&
      delivery.kind === 'STORE' &&
      (!context.archive ||
        !a ||
        a.offer.body.assignmentId !== context.archive.assignmentId ||
        proofHash(a.offer) !== context.archive.offerHash ||
        a.decision?.body.kind !== 'ACCEPT')
    )
      return s.fail('UNAVAILABLE');
    if (a?.conflict) return { result: undefined };
    if (delivery.kind === 'DIVERGENT') {
      const { conflict } = delivery;
      const matched = find(journal, binding, conflict.body.offerHash);
      if (
        !matched ||
        proofHash(matched.offer) !== conflict.body.offerHash ||
        (conflict.body.side !== 'host' && matched.decision?.body.kind !== 'ACCEPT')
      )
        return s.fail('UNAVAILABLE');
      return { result: undefined, event: blockReplica(db, matched, conflict).event };
    }
    const unexpected = unexpectedReplicaStorage(db, journal, binding.pair.campaignId);
    if (unexpected) {
      const prior = inspectRetainedReplica(db, unexpected, context.acceptBaseline);
      if (prior.status !== 'DIVERGENT') return s.fail('UNAVAILABLE');
      return { result: undefined, event: blockReplica(db, unexpected, prior.evidenceHash).event };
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
      if (offer.body.archiveOrigin !== undefined) {
        // Check the host's address against this exact acknowledged OPEN or the
        // latest verified move. A future draft and a retry are not evidence.
        const { delivery, observed } = s.readDeliveryWith(
          db,
          context.scope,
          { kind: 'COMMAND', commandId: binding.commandId },
          (journal) => readRecordedCampaignConnection(db, journal),
        );
        const intent = delivery.outbox?.intent;
        if (
          intent?.operation !== 'OPEN' ||
          intent.campaignId !== context.campaignId ||
          (observed && observed.campaignId !== context.campaignId) ||
          (observed?.statusOrNull ? observed.lastAuthenticatedEndpoint : intent.canonicalOrigin) !==
            offer.body.archiveOrigin
        )
          return s.fail('FOREIGN_OWNER');
      }
      if (!s.same(offer.body.peerStorage.registration, journal.witness.registration))
        return s.fail('FOREIGN_OWNER');
      return { result: undefined, event: { kind: 'OPEN', parties, offer } };
    }
    if (delivery.kind === 'WITHDRAW') {
      const known = find(journal, binding, delivery.withdrawal.body.offerHash);
      if (known?.withdrawal && s.same(known.withdrawal, delivery.withdrawal))
        return { result: undefined };
      if (!a) return { result: undefined };
      verifyReplicaWithdrawal(delivery.withdrawal, a.offer, parties.host);
      // The area can change after the ACCEPT poll but before a delayed
      // withdrawal arrives. Inspect it inside this very write transaction.
      if (a.decision?.body.kind === 'ACCEPT') {
        const checked = inspectRetainedReplica(db, a, context.acceptBaseline);
        if (checked.status === 'DIVERGENT')
          return { result: undefined, event: blockReplica(db, a, checked.evidenceHash).event };
        if (checked.status === 'UNVERIFIED') return s.fail('UNAVAILABLE');
      }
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
      const { obligation, versions } = delivery;
      const addressed = find(journal, binding, obligation.body.offerHash);
      if (!a || !addressed || proofHash(addressed.offer) !== obligation.body.offerHash)
        return s.fail('UNAVAILABLE');
      const event = acceptBytes(db, context, a, addressed, obligation, versions);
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
