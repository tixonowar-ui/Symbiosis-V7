import type Database from 'better-sqlite3';
import { networkApplicationStorage as s } from './network-local-application.js';
import type { HostedNetworkPrincipal } from './network-device-request.js';
import {
  readHostedReplicaPeer,
  type ReplicaPeerBinding,
  type ReplicaPair,
} from './campaign-replica-peer.js';
import {
  changeReplicaJournal,
  readReplicaJournal,
  replicaActive,
  type ReplicaAssignment,
  type ReplicaJournal,
  type ReplicaChange,
} from './campaign-replica-journal.js';
import { replicaPublicIdentity } from './campaign-replica-version.js';
import {
  makeReplicaProof,
  proofHash,
  verifyReplicaObservation,
  detachedReplicaEvidence,
  type ReplicaParties,
  verifyReplicaReport,
  verifyReplicaConfirmation,
  type ReplicaConflict,
  type ReplicaOffer,
  type ReplicaReport,
  type ReplicaTarget,
  type ReplicaObligation,
  type ReplicaWithdrawal,
} from './campaign-replica-claims.js';
import {
  divergentHostEvidence,
  readVerifiedReplicaSource,
  inspectReplicaSource,
  isReplicaPrefix,
  inspectPromisedReplica,
  type ReplicaSourceScope,
  type ReplicaHistory,
} from './campaign-replica-history.js';
import { assertNoReplicaFailure } from './replica-storage-witness.js';
import { blockReplica, type ReplicaDelivery } from './campaign-replica-receiver.js';

type Db = Database.Database;

export interface HostedReplicaScope extends ReplicaSourceScope {
  readonly principal: HostedNetworkPrincipal;
  readonly technicalSessionId: string;
  readonly current: (binding: ReplicaPeerBinding) => void;
  readonly safeForAssignment: () => boolean;
}

export interface AssignmentCommand {
  readonly archiveOrigin?: string;
  readonly gmRequestJson?: string;
  readonly assignmentId: string;
  readonly commandId: string;
  readonly target: ReplicaTarget;
  readonly binding: ReplicaPeerBinding;
}

function safe(db: Db, c: HostedReplicaScope): boolean {
  let result: unknown;
  s.guarded(
    db,
    () => {
      result = c.safeForAssignment();
    },
    {},
    'APPLY',
  );
  if (typeof result !== 'boolean') return s.fail('INVALID_INPUT');
  return result;
}

function address(
  db: Db,
  c: HostedReplicaScope,
  journal: ReplicaJournal,
  purpose: 'COMPARE' | 'ASSIGN' | 'VETO',
) {
  const { principal, scope, technicalSessionId } = c;
  if (
    scope.ownerDeviceId !== principal.hostOwnerDeviceId ||
    scope.campaignId !== principal.campaignId
  )
    return s.fail('FOREIGN_OWNER');
  const parties = {
    host: replicaPublicIdentity(db, scope.ownerDeviceId),
    peer: s.identity(principal.peerIdentity),
  };
  const pair: ReplicaPair = {
    campaignId: scope.campaignId,
    hostDeviceId: scope.ownerDeviceId,
    hostFingerprint: parties.host.keyFingerprintSha256,
    peerDeviceId: parties.peer.ownerDeviceId,
    peerFingerprint: parties.peer.keyFingerprintSha256,
  };
  const addressed = [...journal.assignments.values()].filter(
    (a) => a.side === 'host' && s.same(a.offer.body.binding.pair, pair),
  );
  const active = addressed.find(replicaActive);
  // A lost veto can concern a withdrawn offer or even one predating our
  // restored ledger. It takes precedence over a later assignment of this pair.
  const observed = [...journal.observedConflicts.values()].filter(({ offer }) =>
    s.same(offer.body.binding.pair, pair),
  );
  const retained = addressed.length > 0 || observed.length > 0;
  // A different, closed assignment for this pair cannot establish the OPEN
  // of a lost offer. Require the exact archived session even after a veto.
  const archived = !!s.at(db, 'campaign_finish', 'campaign_id', scope.campaignId);
  const probe = purpose === 'COMPARE' && !retained && archived;
  const binding = readHostedReplicaPeer(
    db,
    principal,
    technicalSessionId,
    c.validate,
    probe || retained ? pair : undefined,
  );
  if (!s.same(binding.pair, pair)) return s.fail('FOREIGN_OWNER');
  s.guarded(db, c.current, binding, 'APPLY');
  const vetoes = observed.filter(({ offer }) => !archived || s.same(offer.body.binding, binding));
  for (const { offer, conflict } of addressed) if (conflict) vetoes.push({ offer, conflict });
  const requested = vetoes[0] ?? active;
  return { parties, binding, active, addressed, requested, vetoes, archived, probe };
}

function hostVeto(
  db: Db,
  parties: ReplicaParties,
  veto: { offer: ReplicaOffer; conflict: ReplicaConflict },
) {
  const { offer, conflict } = veto;
  if (conflict.body.side === 'host') return conflict;
  // A restored recipient may lack the ACCEPT needed to honor a peer veto.
  // Endorse its original signed proof without appending another event.
  return blockReplica(db, { offer, parties, side: 'host' }, proofHash(conflict)).conflict;
}

/** Missing retained bytes can prevent even a diagnostic report. The recipient
 * must still match this veto to its registered, signed offer before freezing. */
export function readReplicaVeto(db: Db, c: HostedReplicaScope) {
  return s.read(db, c.scope.ownerDeviceId, () => {
    const { parties, vetoes } = address(db, c, readReplicaJournal(db), 'VETO');
    const veto = vetoes[0];
    if (!veto) return null;
    const conflict = hostVeto(db, parties, veto);
    return { offerHash: conflict.body.offerHash, conflict };
  });
}

/** A fresh challenge per authenticated poll prevents an earlier absence report
 * from authorizing delivery after the recipient has acquired an obligation. */
export function readReplicaChallenge(
  db: Db,
  c: HostedReplicaScope,
  challengeId: string,
  previous?: ReplicaReport,
) {
  return s.read(db, c.scope.ownerDeviceId, () => {
    const journal = readReplicaJournal(db);
    const { binding, parties, requested, addressed, archived } = address(db, c, journal, 'COMPARE');
    // Reveal a comparison index only to a pair with a known assignment or
    // a verified retained receipt. Never rely on the index as evidence.
    let compare = archived
      ? !!requested && s.same(requested.offer.body.binding, binding)
      : addressed.length > 0;
    if (previous?.body.original && previous.body.receipt && (!compare || archived)) {
      verifyReplicaReport(previous, parties.peer, previous.body.challengeId, binding);
      const known = addressed.some((a) => proofHash(a.offer) === previous.body.offerHash);
      compare = !!detachedReplicaEvidence(previous, parties, journal.witness, archived && !known)
        .observed;
    }
    const tip = compare
      ? s.at(db, 'campaign_checkpoint_head', 'campaign_id', c.scope.campaignId)
      : undefined;
    // The index is only a comparison hint. Even a damaged head must reach
    // inspectPromisedReplica, so the resulting veto can reach the recipient.
    const index = tip?.['version_index'];
    return {
      challengeId: s.uuid(challengeId),
      binding,
      offerHash: requested ? proofHash(requested.offer) : null,
      comparisonIndex:
        typeof index === 'number' && Number.isSafeInteger(index) && index > 0 ? index : null,
    };
  });
}

export function assignReplica(
  db: Db,
  c: HostedReplicaScope,
  cmd: AssignmentCommand,
  challengeId: string,
  report: ReplicaReport,
  authorize: (command: AssignmentCommand) => void,
): ReplicaOffer {
  return changeReplicaJournal(db, (journal) => {
    const { parties, binding, active, addressed } = address(db, c, journal, 'ASSIGN');
    const { campaignId } = binding.pair;
    assertNoReplicaFailure(db, campaignId);
    if (journal.frozen.has(campaignId)) return s.fail('UNAVAILABLE');
    const { gmRequestJson, ...order } = cmd;
    const client = Object.hasOwn(cmd, 'gmRequestJson')
      ? { gmRequestJson: s.text(gmRequestJson) }
      : {};
    const route = Object.hasOwn(order, 'archiveOrigin')
      ? { archiveOrigin: s.text(order.archiveOrigin) }
      : {};
    s.object(order, ['assignmentId', 'commandId', 'binding', 'target', ...Object.keys(route)]);
    if (gmRequestJson !== undefined && !order.archiveOrigin) return s.fail('INVALID_INPUT');
    if (!s.same(cmd.binding, binding)) return s.fail('SOURCE_CHANGED');
    const old = addressed.find((a) => a.offer.body.commandId === cmd.commandId);
    s.guarded(db, authorize, cmd, old ? 'REPLAY' : 'APPLY');
    if (old) {
      const { assignmentId, commandId, target, binding } = old.offer.body;
      if (
        !s.same(order, { assignmentId, commandId, binding, target, ...route }) ||
        old.offer.body.archiveOrigin !== order.archiveOrigin ||
        old.gmRequestJson !== gmRequestJson
      )
        return s.fail('INVALID_INPUT');
      assertNoReplicaFailure(db, campaignId);
      return { result: old.offer };
    }
    verifyReplicaReport(report, parties.peer, challengeId, binding);
    if (s.at(db, 'campaign_finish', 'campaign_id', campaignId)) return s.fail('UNAVAILABLE');
    if (active || report.body.offerHash !== null || !safe(db, c)) return s.fail('UNAVAILABLE');
    const { target } = readVerifiedReplicaSource(db, c);
    if (!s.same(cmd.target, target)) return s.fail('SOURCE_CHANGED');
    const offer: ReplicaOffer = makeReplicaProof(db, c.scope.ownerDeviceId, {
      kind: 'OFFER',
      ...order,
      hostStorage: journal.witness,
      peerStorage: report.body.witness,
      availability: report,
    });
    return { result: offer, event: { kind: 'OPEN', parties, offer, ...client } };
  });
}

type Answer = { result: ReplicaDelivery; event?: ReplicaChange };
function withdraw(db: Db, a: ReplicaAssignment): Answer {
  const { offer, parties } = a;
  const withdrawal: ReplicaWithdrawal = makeReplicaProof(db, parties.host.ownerDeviceId, {
    kind: 'WITHDRAW',
    offerHash: proofHash(offer),
  });
  return {
    result: { kind: 'WITHDRAW', withdrawal },
    event: { kind: 'WITHDRAW', assignmentId: offer.body.assignmentId, withdrawal },
  };
}

function store(
  a: ReplicaAssignment,
  source: ReplicaHistory,
  obligation: ReplicaObligation,
): ReplicaDelivery {
  const start = a.confirmed?.body.target.point.versionIndex ?? 0;
  return {
    kind: 'STORE',
    obligation,
    versions: source.versions.slice(start, obligation.body.target.point.versionIndex),
  };
}

function compareHistory(
  source: ReplicaHistory,
  observed: NonNullable<ReturnType<typeof verifyReplicaObservation>>,
) {
  const { target, boundary } = observed;
  const ahead = target.point.versionIndex > source.versions.length;
  const overlap = boundary ? source.versions[boundary.index - 1] : undefined;
  const divergent =
    !!(boundary && overlap && boundary.sourceHash !== overlap.sourceHash) ||
    (!ahead && !isReplicaPrefix(source.versions, target));
  return { ahead, divergent };
}

function conflictingRecord(
  db: Db,
  journal: ReplicaJournal,
  offer: ReplicaOffer,
  parties: ReplicaParties,
  observed: NonNullable<ReturnType<typeof verifyReplicaObservation>>,
) {
  const { target, boundary } = observed;
  return divergentHostEvidence(
    db,
    {
      registrationId: offer.body.hostStorage.registration.registrationId,
      host: parties.host,
      campaignId: offer.body.binding.pair.campaignId,
    },
    journal.assignments.values(),
    {
      targets: [offer.body.target, target],
      positions: boundary ? [boundary] : [],
    },
  );
}

// The original signed proposal only explains an observation. Never insert an
// OPEN or reuse the offer, command or decision IDs in this installation.
function detachedAnswer(
  db: Db,
  c: HostedReplicaScope,
  journal: ReplicaJournal,
  parties: ReplicaParties,
  report: ReplicaReport,
  archived: boolean,
): Answer {
  const { offer, observed } = detachedReplicaEvidence(report, parties, journal.witness, archived);
  if (!report.body.conflict) {
    if (!observed || journal.frozen.has(c.scope.campaignId))
      return { result: { kind: 'UNVERIFIED' } };
    if (!conflictingRecord(db, journal, offer, parties, observed)) {
      const source = readVerifiedReplicaSource(db, c);
      const { ahead, divergent } = compareHistory(source, observed);
      const initial = offer.body.target;
      const differentStart =
        initial.point.versionIndex <= source.versions.length &&
        !isReplicaPrefix(source.versions, initial);
      if (!divergent && !differentStart) {
        if (ahead && !observed.boundary) return { result: { kind: 'RECHECK' } };
        return { result: { kind: 'UNVERIFIED' } };
      }
    }
  }
  const { conflict } = blockReplica(
    db,
    { offer, parties, side: 'host' },
    report.body.conflict ?? proofHash(report),
  );
  return {
    result: { kind: 'DIVERGENT', conflict },
    event: { kind: 'OBSERVED_CONFLICT', parties, report, conflict },
  };
}

/** This runs in the same executor as campaign changes. A second version may
 * already exist while we are waiting for an earlier receiver acknowledgement. */
export function answerReplicaReport(
  db: Db,
  c: HostedReplicaScope,
  challengeId: string,
  report: ReplicaReport,
): ReplicaDelivery {
  return changeReplicaJournal<ReplicaDelivery>(db, (journal): Answer => {
    const { binding, parties, active, addressed, vetoes, archived, probe } = address(
      db,
      c,
      journal,
      'COMPARE',
    );
    verifyReplicaReport(report, parties.peer, challengeId, binding);
    const { offerHash, decision, receipt, conflict, witness } = report.body;
    const known = addressed.find((x) => proofHash(x.offer) === offerHash);
    const unavailable: Answer = { result: { kind: 'UNVERIFIED' } };
    if (probe && !report.body.original) return unavailable;
    if (vetoes.length) {
      const matching = vetoes.filter(({ offer }) =>
        s.same(witness.registration, offer.body.peerStorage.registration),
      );
      const exact = matching.find((v) => v.conflict.body.offerHash === offerHash);
      const veto = exact ?? matching[0];
      if (!veto || !offerHash) return unavailable;
      // The receiver may prioritize a newer confirmed receipt. Verify that
      // report on its own terms, but never transfer the veto to its offer.
      const reported = known?.offer ?? exact?.offer;
      if (reported) {
        if (!s.same(witness.registration, reported.body.peerStorage.registration))
          return unavailable;
        verifyReplicaObservation(report, reported, parties);
      } else if (report.body.original)
        detachedReplicaEvidence(report, parties, journal.witness, archived);
      else return unavailable;
      const proof =
        exact && decision?.body.kind === 'ACCEPT' ? veto.conflict : hostVeto(db, parties, veto);
      return { result: { kind: 'DIVERGENT', conflict: proof } };
    }
    if (!known && report.body.original)
      return detachedAnswer(db, c, journal, parties, report, archived);
    const a = known ?? active;
    if (!a) return { result: { kind: offerHash === null ? 'NO_OFFER' : 'UNVERIFIED' } };
    const { offer, pending, confirmed } = a;
    const { assignmentId, peerStorage } = offer.body;
    if (!s.same(witness.registration, peerStorage.registration)) return unavailable;
    const observed = known ? verifyReplicaObservation(report, offer, parties) : null;
    if (conflict) {
      if (!known) return unavailable;
      // A peer may not have received an earlier withdrawn offer. Its evidence
      // must survive even if the decision ID names a different local command.
      const blocked = blockReplica(db, a, conflict);
      return {
        result: { kind: 'DIVERGENT', conflict },
        event: { ...blocked.event, report },
      };
    }
    if (journal.frozen.has(c.scope.campaignId)) return unavailable;
    // A known SEND proves the tip, not every intermediate position. A
    // shorter restored host may disagree with the peer at the signed boundary.
    if (
      observed &&
      (observed.boundary ||
        !a.writes.some((w) => s.same(w.obligation, report.body.retained?.obligation))) &&
      conflictingRecord(db, journal, offer, parties, observed)
    ) {
      const blocked = blockReplica(db, a, proofHash(report));
      return {
        result: { kind: 'DIVERGENT', conflict: blocked.conflict },
        event: { ...blocked.event, report },
      };
    }
    // Check our own sealed bytes even if a stale report names a different
    // offer. A broken source may no longer support full authoritative replay.
    if (active?.writes.length) {
      const prior = inspectPromisedReplica(db, active);
      if (prior.status === 'DIVERGENT') {
        const blocked = blockReplica(db, active, prior.evidenceHash);
        return { result: { kind: 'DIVERGENT', conflict: blocked.conflict }, event: blocked.event };
      }
      if (prior.status === 'UNVERIFIED') return unavailable;
    }
    if (offerHash !== null && !known) return unavailable;
    if (!observed) {
      assertNoReplicaFailure(db, c.scope.campaignId);
      if (a.withdrawal) return { result: { kind: 'WITHDRAW', withdrawal: a.withdrawal } };
      if (report.body.withdrawal) {
        // Both signatures and the original pair were checked above. A
        // restored outstanding offer can only close. An existing obligation
        // or a different terminal outcome must never be replaced.
        if (!known || a.decision || pending || confirmed) return unavailable;
        const { withdrawal } = report.body;
        return {
          result: { kind: 'WITHDRAW', withdrawal },
          event: { kind: 'WITHDRAW', assignmentId, withdrawal },
        };
      }
      if (a.decision?.body.kind === 'DECLINE')
        return s.same(a.decision, decision) ? { result: { kind: 'DECLINED' } } : unavailable;
      if (!pending && !confirmed && s.at(db, 'campaign_finish', 'campaign_id', c.scope.campaignId))
        return withdraw(db, a);
      if (decision && a.decision && !s.same(a.decision, decision)) return unavailable;
      if (decision?.body.kind === 'DECLINE' && (pending || confirmed)) return unavailable;
    }
    const source = readVerifiedReplicaSource(db, c);
    const checked = inspectReplicaSource(a, source);
    if (checked.status === 'DIVERGENT') {
      const blocked = blockReplica(db, a, checked.evidenceHash);
      return { result: { kind: 'DIVERGENT', conflict: blocked.conflict }, event: blocked.event };
    }
    if (checked.status === 'UNVERIFIED') return unavailable;
    if (observed) {
      // The requested boundary is historical. A new checkpoint between poll
      // and answer cannot invalidate the proof at the earlier index.
      const { ahead, divergent } = compareHistory(source, observed);
      if (divergent) {
        const blocked = blockReplica(db, a, proofHash(report));
        return {
          result: { kind: 'DIVERGENT', conflict: blocked.conflict },
          event: { ...blocked.event, report },
        };
      }
      // Neither compatibility nor an independently restored receipt grants
      // permission to recreate an obligation, decision or withdrawn assignment.
      if (ahead || (!pending && !confirmed) || !s.same(a.decision, decision)) return unavailable;
    }
    // Source callbacks can fence the campaign without changing SQLite. Replaying
    // OFFER or STORE writes no event, so the journal cannot recheck it for us.
    assertNoReplicaFailure(db, binding.pair.campaignId);
    if (!pending && !confirmed) {
      if (!s.same(binding, offer.body.binding) || !s.same(source.target, offer.body.target))
        return withdraw(db, a);
      if (!decision) return { result: { kind: 'OFFER', offer } };
      // A stale offer is already closed by the host. Do not try to reserve
      // an independent peer command ID after the terms have changed.
      if (decision.body.kind === 'DECLINE')
        return { result: { kind: 'DECLINED' }, event: { kind: 'DECIDE', assignmentId, decision } };
      if (!safe(db, c)) return withdraw(db, a);
    }
    if (!decision || known !== a) return unavailable;
    if (pending) {
      if (receipt && !s.same(receipt, confirmed)) {
        if (receipt.body.obligationHash !== proofHash(pending)) return unavailable;
        verifyReplicaConfirmation(receipt, offer, pending, parties.peer);
        return {
          result: { kind: s.same(receipt.body.target, source.target) ? 'CONFIRMED' : 'RECHECK' },
          event: { kind: 'CONFIRM', assignmentId, receipt },
        };
      }
      if (!s.same(receipt, confirmed)) return unavailable;
      return { result: store(a, source, pending) };
    }
    if (!s.same(receipt, confirmed)) return unavailable;
    if (confirmed && s.same(confirmed.body.target, source.target))
      return { result: { kind: 'CONFIRMED' } };
    const obligation: ReplicaObligation = makeReplicaProof(db, c.scope.ownerDeviceId, {
      kind: 'OBLIGATION',
      offerHash: proofHash(offer),
      acceptanceHash: proofHash(decision),
      previousReceiptHash: confirmed ? proofHash(confirmed) : null,
      target: source.target,
    });
    return {
      result: store(a, source, obligation),
      event: { kind: 'SEND', assignmentId, decision, obligation },
    };
  });
}
