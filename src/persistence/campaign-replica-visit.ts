import type Database from 'better-sqlite3';
import { campaignConnectionGate } from '@shared/campaign-lifecycle.js';
import type { RevisionVector } from '@shared/wire-protocol.js';
import { proofHash } from './campaign-replica-claims.js';
import {
  assertEmptyReplicaStorage,
  assertExpectedReplicaStorage,
  changeReplicaJournal,
  readReplicaJournal,
  type ReplicaJournal,
} from './campaign-replica-journal.js';
import { readLocalReplicaPeer } from './campaign-replica-peer.js';
import {
  localLobbyPendingCommandId,
  localLobbyState,
  readLocalAdmissionDelivery,
} from './local-campaign-admission.js';
import { readLocalCampaignConnection } from './local-campaign-connection.js';
import {
  hasReplicaSchema,
  networkApplicationStorage as s,
  NetworkApplicationStoreError,
  readLocalNetworkHostPin,
  type LocalNetworkScope,
} from './network-local-application.js';
import { readOwnedLocalNetworkTab } from './network-local-tab.js';
import { assertNoReplicaFailure, hasReplicaStorageHistory } from './replica-storage-witness.js';

type Db = Database.Database;

/** A local return address can only lead to a fresh curtain. The host must
 * re-establish the connection and authorize both the visit and the return. */
export interface ReplicaVisit {
  readonly contextId: string;
  readonly logicalTabId: string;
  readonly scope: LocalNetworkScope;
  readonly campaignId: string;
  readonly origin: 'NET-003' | 'NET-006' | 'PLY-001';
  readonly originDigest: string;
  readonly sessionId: string;
  readonly address: string;
  readonly revisions: RevisionVector;
  readonly phase: 'ENTER' | 'RETURN' | 'RETURNED' | 'RELEASED';
  readonly lastCommand: string | null;
  readonly issuedCommand: string | null;
  readonly issuedFor: 'CURTAIN' | { readonly offerHash: string } | 'WITHDRAWN' | null;
  readonly decision: {
    readonly commandId: string;
    readonly offerHash: string;
    readonly kind: 'ACCEPT' | 'DECLINE';
    readonly requestHash: string;
    readonly receiptId: string | null;
  } | null;
}

function checkShape(v: ReplicaVisit) {
  s.object(v, [
    'contextId',
    'logicalTabId',
    'scope',
    'campaignId',
    'origin',
    'originDigest',
    'sessionId',
    'address',
    'revisions',
    'phase',
    'lastCommand',
    'issuedCommand',
    'issuedFor',
    'decision',
  ]);
  s.object(v.scope, ['networkScopeId', 'ownerDeviceId']);
  const ids = [
    v.contextId,
    v.logicalTabId,
    v.scope.networkScopeId,
    v.scope.ownerDeviceId,
    v.campaignId,
    v.sessionId,
  ];
  for (const id of ids) s.uuid(id);
  if (new Set(ids).size !== ids.length) return s.fail('INVALID_INPUT');
  s.hash(v.originDigest);
  s.hash(v.address);
  s.vector(v.revisions);
  if (
    !['NET-003', 'NET-006', 'PLY-001'].includes(v.origin) ||
    !['ENTER', 'RETURN', 'RETURNED', 'RELEASED'].includes(v.phase)
  )
    return s.fail('INVALID_INPUT');
  for (const id of [v.lastCommand, v.issuedCommand]) {
    if (id !== null && ids.includes(s.uuid(id))) return s.fail('INVALID_INPUT');
  }
  const target = v.issuedFor;
  if (
    (target === null) !== (v.issuedCommand === null) ||
    (v.phase === 'RETURN' && target !== 'CURTAIN') ||
    ((v.phase === 'RETURNED' || v.phase === 'RELEASED') && target !== null)
  )
    return s.fail();
  if (target !== null && target !== 'CURTAIN' && target !== 'WITHDRAWN') {
    s.object(target, ['offerHash']);
    s.hash(target.offerHash);
  }
  const d = v.decision;
  if (d !== null) {
    s.object(d, ['commandId', 'offerHash', 'kind', 'requestHash', 'receiptId']);
    s.uuid(d.commandId);
    s.hash(d.offerHash);
    s.hash(d.requestHash);
    if (d.receiptId !== null) s.hash(d.receiptId);
    if (v.phase !== 'ENTER' || (d.kind !== 'ACCEPT' && d.kind !== 'DECLINE')) return s.fail();
  }
}

function forbidden(db: Db, journal: ReplicaJournal, campaignId: string) {
  try {
    assertNoReplicaFailure(db, campaignId);
    assertExpectedReplicaStorage(db, journal, campaignId);
    return false;
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError && error.code === 'UNAVAILABLE') return true;
    throw error;
  }
}

function reserve(journal: ReplicaJournal, id: string | null) {
  if (
    !id ||
    id === journal.witness.registration.registrationId ||
    journal.visitIds.has(id) ||
    journal.commands.has(id)
  )
    return s.fail('INVALID_INPUT');
  journal.visitIds.add(id);
}

function assignment(journal: ReplicaJournal, v: ReplicaVisit, offerHash: string) {
  const a = [...journal.assignments.values()].find((a) => proofHash(a.offer) === offerHash);
  if (!a || a.side !== 'peer' || a.offer.body.binding.pair.campaignId !== v.campaignId)
    return s.fail('FOREIGN_OWNER');
  return a;
}

// The intent precedes DECIDE. A crash can leave either no command at all,
// or a signed decision whose receipt was not yet attached to the visit.
function verifyDecision(journal: ReplicaJournal, old: ReplicaVisit, v: ReplicaVisit) {
  const d = v.decision;
  if (d === null) {
    const prior = old.decision;
    if (prior && (prior.receiptId !== null || journal.commands.has(prior.commandId)))
      return s.fail();
    return;
  }
  const a = assignment(journal, v, d.offerHash);
  if (!old.decision) {
    // Resuming can preserve the last command ID, but the new curtain
    // can never stand in for the particular offer it is hiding.
    if (
      !old.issuedFor ||
      typeof old.issuedFor !== 'object' ||
      old.issuedFor.offerHash !== d.offerHash ||
      !s.same(v.issuedFor, old.issuedFor) ||
      d.commandId !== old.issuedCommand ||
      d.commandId !== v.lastCommand ||
      v.issuedCommand !== d.commandId ||
      d.receiptId !== null ||
      a.withdrawal ||
      a.decision ||
      journal.commands.has(d.commandId)
    )
      return s.fail('SOURCE_CHANGED');
    return;
  }
  const signed = a.decision ?? s.fail('SOURCE_CHANGED');
  if (
    signed.body.commandId !== d.commandId ||
    signed.body.kind !== d.kind ||
    signed.body.offerHash !== d.offerHash ||
    proofHash(signed) !== d.receiptId ||
    !s.same({ ...old.decision, receiptId: d.receiptId }, d)
  )
    return s.fail('SOURCE_CHANGED');
}

function transition(journal: ReplicaJournal, old: ReplicaVisit, v: ReplicaVisit) {
  const { phase, lastCommand, issuedCommand, issuedFor, decision, revisions } = v;
  const previous = old.revisions;
  // These are the only fields the host may ever replace in this session.
  if (!s.same({ ...old, phase, lastCommand, issuedCommand, issuedFor, decision, revisions }, v))
    return s.fail('FOREIGN_OWNER');
  if (phase === 'RELEASED') {
    if (old.phase !== 'RETURNED' || !s.same({ ...old, phase }, v)) return s.fail();
    return;
  }
  if (phase === 'RETURNED') {
    if (
      old.phase !== 'RETURN' ||
      lastCommand !== old.issuedCommand ||
      issuedCommand !== null ||
      !s.same(previous, revisions)
    )
      return s.fail();
    return;
  }
  if (phase === 'ENTER' && old.phase === 'ENTER' && decision && !old.decision) {
    if (!s.same(previous, revisions)) return s.fail();
    verifyDecision(journal, old, v);
    return;
  }
  if (
    old.phase === 'RELEASED' ||
    revisions.actorVisibilityRevision !== previous.actorVisibilityRevision ||
    revisions.projectionRevision !== s.increment(previous.projectionRevision) ||
    (lastCommand !== null && lastCommand !== old.lastCommand && lastCommand !== old.issuedCommand)
  )
    return s.fail('SOURCE_CHANGED');
  if (phase === 'RETURN') {
    if (
      revisions.stateRevision !== previous.stateRevision ||
      (old.phase === 'ENTER' && (lastCommand !== null || old.decision?.receiptId === null))
    )
      return s.fail();
    return reserve(journal, issuedCommand);
  }
  if (old.phase !== 'ENTER') return s.fail();
  verifyDecision(journal, old, v);
  if (revisions.stateRevision !== previous.stateRevision) {
    // Publishing a decision or a changed status does not issue another command.
    const committed = old.decision?.receiptId === null;
    if (
      old.lastCommand === null ||
      old.issuedFor === 'CURTAIN' ||
      old.issuedFor === 'WITHDRAWN' ||
      revisions.stateRevision !== s.increment(previous.stateRevision) ||
      lastCommand !== old.lastCommand ||
      (committed ? !decision || issuedCommand !== null : issuedCommand !== old.issuedCommand)
    )
      return s.fail();
    if (
      !committed &&
      old.issuedFor !== null &&
      (issuedFor !== 'WITHDRAWN' || !assignment(journal, old, old.issuedFor.offerHash).withdrawal)
    )
      return s.fail();
    return;
  }
  if (issuedFor === 'CURTAIN') return reserve(journal, issuedCommand);
  if (old.issuedFor !== 'CURTAIN' || lastCommand !== old.issuedCommand) return s.fail();
  if (issuedFor === null) return;
  if (issuedFor === 'WITHDRAWN' || decision) return s.fail();
  const a = assignment(journal, v, issuedFor.offerHash);
  if (a.decision || a.withdrawal) return s.fail('SOURCE_CHANGED');
  reserve(journal, issuedCommand);
}

export function reduceReplicaVisit(
  journal: ReplicaJournal,
  v: ReplicaVisit,
  retiredByVeto: boolean,
): void {
  checkShape(v);
  if (typeof retiredByVeto !== 'boolean') return s.fail();
  if (
    v.scope.ownerDeviceId !== journal.witness.registration.ownerDeviceId ||
    journal.frozen.has(v.campaignId)
  )
    return s.fail('FOREIGN_OWNER');
  const old = journal.visit;
  if (old && old.sessionId === v.sessionId) {
    if (retiredByVeto) return s.fail();
    transition(journal, old, v);
    journal.previousVisit = old;
  } else {
    // The writer verified the permanent veto. Markers appearing or disappearing
    // after that commit cannot change the signed predecessor on replay.
    const previous = old?.phase === 'RELEASED' ? null : old;
    if (retiredByVeto) {
      if (!previous || previous.campaignId === v.campaignId) return s.fail('UNAVAILABLE');
      // Preserve the local veto even after restoring the database elsewhere.
      // A retired route supplies no conflict claim about a remote assignment.
      journal.frozen.add(previous.campaignId);
    } else if (
      previous &&
      (previous.phase !== 'RETURNED' || journal.frozen.has(previous.campaignId))
    )
      return s.fail('UNAVAILABLE');
    if (
      v.phase !== 'ENTER' ||
      v.issuedFor !== 'CURTAIN' ||
      v.lastCommand !== null ||
      v.decision !== null ||
      v.revisions.projectionRevision === 0
    )
      return s.fail('UNAVAILABLE');
    reserve(journal, v.logicalTabId);
    reserve(journal, v.sessionId);
    reserve(journal, v.issuedCommand);
    journal.previousVisit = retiredByVeto ? null : previous;
  }
  journal.visit = v;
}

/** Bind only a current address to the live OPEN and tab. Older journal steps
 * must remain replayable when that tab or admission has since been closed. */
export function assertReplicaVisitRoute(
  db: Db,
  journal: ReplicaJournal,
  v: ReplicaVisit,
  previous: ReplicaVisit | null = v,
): void {
  if (v.phase === 'RELEASED') return;
  const { scope, campaignId, origin, contextId, logicalTabId, originDigest } = v;
  const { ownerDeviceId, networkScopeId } = scope;
  const { delivery, presentation: observed } = readLocalAdmissionDelivery(db, scope);
  // DECLINE followed by RESELECT preserves the OPEN. Its returned admission
  // is historical evidence while NET-003 uses the current tab and scope.
  const presentation = observed?.admission.returnedOrNull === null ? observed : null;
  const app = presentation?.application ?? delivery.current;
  const root = presentation?.admission.record.scope ?? scope;
  const session = app.sessionOrNull ?? s.fail('UNAVAILABLE');
  const tabId = presentation?.tab.tabId ?? delivery.current.tabId;
  const tab = readOwnedLocalNetworkTab(db, ownerDeviceId, networkScopeId);
  const pin = readLocalNetworkHostPin(db, ownerDeviceId, campaignId) ?? s.fail('KEY_CONFLICT');
  const binding = readLocalReplicaPeer(db, root, pin.identity, campaignId);
  const offerHash =
    v.issuedFor && typeof v.issuedFor === 'object' ? v.issuedFor.offerHash : v.decision?.offerHash;
  const anchorIds = [
    tabId,
    root.networkScopeId,
    binding.pair.hostDeviceId,
    binding.technicalSessionId,
    binding.commandId,
    binding.receiptId,
    binding.attemptId,
  ];
  for (const id of [v.sessionId, v.logicalTabId, v.issuedCommand]) {
    if (id && anchorIds.includes(id)) return s.fail('IDEMPOTENCY_CONFLICT');
  }
  if (
    !tab ||
    tab.tabId !== tabId ||
    tab.networkScopeId !== networkScopeId ||
    app.ownerDeviceId !== ownerDeviceId ||
    root.ownerDeviceId !== ownerDeviceId ||
    app.networkScopeId !== root.networkScopeId ||
    session.campaignProof.campaignId !== campaignId ||
    binding.technicalSessionId !== session.technicalSessionId ||
    binding.pair.peerFingerprint !== journal.witness.registration.installationFingerprint ||
    binding.pair.peerDeviceId !== journal.witness.registration.ownerDeviceId ||
    (offerHash && !s.same(binding, assignment(journal, v, offerHash).offer.body.binding))
  )
    return s.fail('FOREIGN_OWNER');
  const fresh = previous?.sessionId !== v.sessionId;
  if (fresh) {
    const expected = s.vectorOf(app);
    if (
      !s.same(v.revisions, {
        ...expected,
        projectionRevision: s.increment(expected.projectionRevision),
      })
    )
      return s.fail('SOURCE_CHANGED');
    s.assertUnused(db, logicalTabId);
    s.assertUnused(db, v.sessionId);
  }
  if (v.issuedCommand && v.issuedCommand !== previous?.issuedCommand)
    s.assertUnused(db, v.issuedCommand);
  const source = [origin, contextId, networkScopeId, ownerDeviceId, tabId, campaignId];
  if (origin === 'NET-003') {
    if (observed) {
      const { record, returnedOrNull } = observed.admission;
      if (
        returnedOrNull?.mode !== 'RESELECT' ||
        record.originalTabId !== tabId ||
        !s.same(record.scope, scope) ||
        record.technicalSessionId !== session.technicalSessionId
      )
        return s.fail('UNAVAILABLE');
    }
    if (
      app.formId !== 'NET-003' ||
      app.requestOrNull?.closureOrNull === null ||
      app.shellExitOrNull ||
      app.pendingCommandIdOrNull !== null
    )
      return s.fail('UNAVAILABLE');
    source.push(binding.technicalSessionId);
    if (originDigest !== s.sha(s.canonical([...source, null]))) return s.fail('SOURCE_CHANGED');
  } else {
    const admission = presentation?.admission ?? s.fail('UNAVAILABLE');
    const receipt = admission.receiptOrNull;
    const connection = readLocalCampaignConnection(db, root);
    if (
      receipt?.decision !== 'ACCEPT' ||
      admission.returnedOrNull ||
      admission.pendingDecisionOrNull ||
      app.requestOrNull?.requestId !== receipt.requestId ||
      localLobbyPendingCommandId(admission, tabId) !== null ||
      connection.campaignId !== campaignId ||
      connection.pendingOrNull ||
      (connection.statusOrNull && campaignConnectionGate(connection.statusOrNull) === null)
    )
      return s.fail('UNAVAILABLE');
    const observation =
      localLobbyState(admission).observations.find(
        (o) => o.selectedCopy.controller.localControllerSeatId === tabId,
      ) ?? s.fail('UNAVAILABLE');
    const copy = observation.selectedCopy;
    const included =
      copy.lifecycleState === 'ACTIVE' &&
      observation.includedCampaignCharacterIds.includes(copy.campaignCharacterId);
    const peace = observation.peaceOrNull !== null;
    // Start can arrive during an existing visit. It cannot retroactively
    // authorize entry from a lobby which never included this copy.
    if (
      observation.campaignId !== campaignId ||
      observation.ownerDeviceId !== ownerDeviceId ||
      (origin === 'PLY-001' && !peace) ||
      (peace && (!included || (fresh && origin !== 'PLY-001'))) ||
      originDigest !==
        s.sha(
          s.canonical([
            ...source,
            [receipt.admissionBatchId, receipt.requestId],
            [copy.campaignCharacterId, included],
          ]),
        )
    )
      return s.fail('SOURCE_CHANGED');
  }
  if (
    v.address !==
    s.sha(
      s.canonical({
        originDigest,
        logicalTabId,
        contextId: v.sessionId,
        binding,
        tabId,
        scope: root,
      }),
    )
  )
    return s.fail('SOURCE_CHANGED');
}

function currentVisit(db: Db, journal: ReplicaJournal) {
  const v = journal.visit;
  if (!v || v.phase === 'RELEASED' || forbidden(db, journal, v.campaignId)) return null;
  return v;
}

export function readReplicaVisit(db: Db): ReplicaVisit | null {
  if (!db.inTransaction) return db.transaction(() => readReplicaVisit(db)).deferred();
  if (!hasReplicaSchema(db)) return null;
  if (!hasReplicaStorageHistory(db)) {
    assertEmptyReplicaStorage(db);
    return null;
  }
  const journal = readReplicaJournal(db);
  const v = currentVisit(db, journal);
  // After a return ACK the ordinary tab might already have moved on. A
  // request to resume must still revalidate this address before re-issuing.
  if (v && v.phase !== 'RETURNED') assertReplicaVisitRoute(db, journal, v);
  return v;
}

export function saveReplicaVisit(
  db: Db,
  previous: ReplicaVisit | null,
  next: ReplicaVisit,
  guard: () => void,
): void {
  if (previous !== null) checkShape(previous);
  checkShape(next);
  if (
    typeof guard !== 'function' ||
    Object.prototype.toString.call(guard) === '[object AsyncFunction]'
  )
    return s.fail('INVALID_INPUT');
  changeReplicaJournal<void>(db, (journal) => {
    const current = currentVisit(db, journal);
    const replay = s.same(journal.visit, next);
    assertNoReplicaFailure(db, next.campaignId);
    if (
      journal.frozen.has(next.campaignId) ||
      (replay
        ? !s.same(previous, journal.visit) && !s.same(previous, journal.previousVisit)
        : !s.same(previous, current))
    )
      return s.fail('SOURCE_CHANGED');
    s.guarded(db, () => guard(), { previous, next }, replay ? 'REPLAY' : 'APPLY');
    assertNoReplicaFailure(db, next.campaignId);
    if (replay) {
      assertExpectedReplicaStorage(db, journal, next.campaignId);
      assertReplicaVisitRoute(db, journal, next);
      return { result: undefined };
    }
    const retiredByVeto =
      previous === null && journal.visit !== null && journal.visit.phase !== 'RELEASED';
    return { result: undefined, event: { kind: 'VISIT', visit: next, retiredByVeto } };
  });
  db.transaction(() => {
    const stored = readReplicaJournal(db);
    if (!s.same(stored.visit, next) || forbidden(db, stored, next.campaignId))
      return s.fail('SOURCE_CHANGED');
    assertReplicaVisitRoute(db, stored, next);
  }).deferred();
}
