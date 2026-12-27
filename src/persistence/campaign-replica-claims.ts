import type Database from 'better-sqlite3';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import {
  networkApplicationStorage as s,
  type NetworkPublicIdentity,
} from './network-local-application.js';
import type { ReplicaPeerBinding } from './campaign-replica-peer.js';
import {
  replicaPublicKey,
  type ReplicaPoint,
  type ReplicaVersion,
} from './campaign-replica-version.js';
import {
  verifyReplicaStorageWitness,
  type ReplicaStorageWitness,
} from './replica-storage-witness.js';

type Db = Database.Database;

export interface ReplicaParties {
  readonly host: NetworkPublicIdentity;
  readonly peer: NetworkPublicIdentity;
}

export interface ReplicaTarget {
  readonly point: ReplicaPoint;
  /** A commitment to the exact versions retained, including all original seals. */
  readonly versionsHash: string;
}

export function targetFor(point: ReplicaPoint, versions: readonly ReplicaVersion[]): ReplicaTarget {
  if (point.versionIndex !== versions.length || !versions.length) return s.fail();
  return { point, versionsHash: s.sha(s.canonical(versions.map((v) => s.sha(s.canonical(v))))) };
}

interface Proposal {
  readonly kind: 'OFFER';
  readonly assignmentId: string;
  readonly commandId: string;
  readonly binding: ReplicaPeerBinding;
  readonly hostStorage: ReplicaStorageWitness;
  readonly peerStorage: ReplicaStorageWitness;
  readonly availability: ReplicaReport;
  readonly target: ReplicaTarget;
}

interface Decision {
  readonly kind: 'ACCEPT' | 'DECLINE';
  readonly commandId: string;
  readonly offerHash: string;
}

interface Withdrawal {
  readonly kind: 'WITHDRAW';
  readonly offerHash: string;
}

interface Obligation {
  readonly kind: 'OBLIGATION';
  readonly offerHash: string;
  readonly acceptanceHash: string;
  readonly previousReceiptHash: string | null;
  readonly target: ReplicaTarget;
}

interface Confirmation {
  readonly kind: 'STORED';
  readonly obligationHash: string;
  readonly target: ReplicaTarget;
  readonly witness: ReplicaStorageWitness;
}

interface Conflict {
  readonly kind: 'DIVERGENT';
  readonly offerHash: string;
  readonly side: 'host' | 'peer';
  readonly evidenceHash: string;
}

interface Report {
  readonly kind: 'REPORT';
  readonly challengeId: string;
  readonly binding: ReplicaPeerBinding;
  readonly witness: ReplicaStorageWitness;
  readonly offerHash: string | null;
  readonly decision: ReplicaDecision | null;
  readonly receipt: ReplicaConfirmation | null;
  readonly conflict: ReplicaConflict | null;
}

type Claim = Proposal | Decision | Withdrawal | Obligation | Confirmation | Conflict | Report;
export interface ReplicaProof<T extends Claim> {
  readonly body: T;
  readonly signature: string;
}

export type ReplicaOffer = ReplicaProof<Proposal>;
export type ReplicaReport = ReplicaProof<Report>;
export type ReplicaDecision = ReplicaProof<Decision>;
export type ReplicaWithdrawal = ReplicaProof<Withdrawal>;
export type ReplicaObligation = ReplicaProof<Obligation>;
export type ReplicaConfirmation = ReplicaProof<Confirmation>;
export type ReplicaConflict = ReplicaProof<Conflict>;

const PURPOSE = 'CAMPAIGN-REPLICA-CLAIM/v1';
export const proofHash = (value: ReplicaProof<Claim>): string => s.sha(s.canonical(value));

export function makeReplicaProof<T extends Claim>(
  db: Db,
  deviceId: string,
  body: T,
): ReplicaProof<T> {
  s.owner(db, deviceId);
  return { body, signature: sealImport(db, deviceId, PURPOSE, body) };
}

function check<T extends Claim>(
  value: ReplicaProof<T>,
  signer: NetworkPublicIdentity,
  keys: readonly string[],
) {
  s.object(value, ['body', 'signature']);
  const { body, signature } = value;
  s.object(body, ['kind', ...keys]);
  checkPublicImportSeal(replicaPublicKey(signer), PURPOSE, body, s.text(signature));
  return body;
}

function checkTarget(target: ReplicaTarget) {
  s.object(target, ['point', 'versionsHash']);
  const { point, versionsHash } = target;
  s.object(point, ['versionIndex', 'versionHash', 'sourceHash', 'masterAuthorityRevision']);
  s.hash(versionsHash);
  if (!s.integer(point.versionIndex)) return s.fail();
  s.hash(point.versionHash);
  s.hash(point.sourceHash);
  s.integer(point.masterAuthorityRevision);
}

export function verifyReplicaReport(
  value: ReplicaReport,
  peer: NetworkPublicIdentity,
  challengeId: string,
  binding: ReplicaPeerBinding,
) {
  const b = check(value, peer, [
    'challengeId',
    'binding',
    'witness',
    'offerHash',
    'decision',
    'receipt',
    'conflict',
  ]);
  verifyReplicaStorageWitness(b.witness, peer);
  if (b.kind !== 'REPORT' || b.challengeId !== s.uuid(challengeId) || !s.same(b.binding, binding))
    return s.fail('FOREIGN_OWNER');
  if (b.offerHash === null) {
    if (b.decision !== null || b.receipt !== null || b.conflict !== null) return s.fail();
  } else s.hash(b.offerHash);
}

export function verifyReplicaOffer(offer: ReplicaOffer, parties: ReplicaParties) {
  s.object(parties, ['host', 'peer']);
  const { host, peer } = parties;
  const b = check(offer, host, [
    'assignmentId',
    'commandId',
    'binding',
    'hostStorage',
    'peerStorage',
    'availability',
    'target',
  ]);
  s.uuid(b.assignmentId);
  s.uuid(b.commandId);
  verifyReplicaReport(b.availability, peer, b.availability.body.challengeId, b.binding);
  if (b.availability.body.offerHash !== null || !s.same(b.availability.body.witness, b.peerStorage))
    return s.fail();
  s.object(b.binding, [
    'pair',
    'technicalSessionId',
    'attemptId',
    'commandId',
    'receiptId',
    'semanticBodySha256',
    'campaignProofSha256',
  ]);
  const {
    pair,
    technicalSessionId,
    attemptId,
    commandId,
    receiptId,
    semanticBodySha256,
    campaignProofSha256,
  } = b.binding;
  s.uuid(technicalSessionId);
  s.text(attemptId);
  s.text(commandId);
  s.text(receiptId);
  s.hash(semanticBodySha256);
  s.hash(campaignProofSha256);
  const a = verifyReplicaStorageWitness(b.hostStorage, host);
  const z = verifyReplicaStorageWitness(b.peerStorage, peer);
  if (
    b.kind !== 'OFFER' ||
    b.commandId === b.assignmentId ||
    !s.same(pair, {
      campaignId: s.uuid(pair.campaignId),
      hostDeviceId: host.ownerDeviceId,
      hostFingerprint: host.keyFingerprintSha256,
      peerDeviceId: peer.ownerDeviceId,
      peerFingerprint: peer.keyFingerprintSha256,
    }) ||
    pair.hostDeviceId === pair.peerDeviceId ||
    pair.hostFingerprint === pair.peerFingerprint ||
    a.registration.registrationId === z.registration.registrationId
  )
    return s.fail('FOREIGN_OWNER');
  checkTarget(b.target);
}

export function verifyReplicaDecision(
  value: ReplicaDecision,
  offer: ReplicaOffer,
  peer: NetworkPublicIdentity,
) {
  const b = check(value, peer, ['commandId', 'offerHash']);
  if (
    (b.kind !== 'ACCEPT' && b.kind !== 'DECLINE') ||
    b.offerHash !== proofHash(offer) ||
    [offer.body.assignmentId, offer.body.commandId].includes(s.uuid(b.commandId))
  )
    return s.fail();
}

export function verifyReplicaWithdrawal(
  value: ReplicaWithdrawal,
  offer: ReplicaOffer,
  host: NetworkPublicIdentity,
) {
  const b = check(value, host, ['offerHash']);
  if (b.kind !== 'WITHDRAW' || b.offerHash !== proofHash(offer)) return s.fail();
}

export function verifyReplicaObligation(
  value: ReplicaObligation,
  offer: ReplicaOffer,
  decision: ReplicaDecision,
  previous: ReplicaConfirmation | null,
  host: NetworkPublicIdentity,
) {
  const b = check(value, host, ['offerHash', 'acceptanceHash', 'previousReceiptHash', 'target']);
  checkTarget(b.target);
  if (
    b.kind !== 'OBLIGATION' ||
    decision.body.kind !== 'ACCEPT' ||
    b.offerHash !== proofHash(offer) ||
    b.acceptanceHash !== proofHash(decision) ||
    b.previousReceiptHash !== (previous ? proofHash(previous) : null) ||
    b.target.point.masterAuthorityRevision !== offer.body.target.point.masterAuthorityRevision ||
    (previous
      ? b.target.point.versionIndex <= previous.body.target.point.versionIndex
      : !s.same(b.target, offer.body.target))
  )
    return s.fail();
}

export function verifyReplicaConfirmation(
  value: ReplicaConfirmation,
  offer: ReplicaOffer,
  obligation: ReplicaObligation,
  peer: NetworkPublicIdentity,
) {
  const b = check(value, peer, ['obligationHash', 'target', 'witness']);
  const witness = verifyReplicaStorageWitness(b.witness, peer);
  if (
    b.kind !== 'STORED' ||
    b.obligationHash !== proofHash(obligation) ||
    !s.same(b.target, obligation.body.target) ||
    !s.same(witness.registration, offer.body.peerStorage.registration) ||
    witness.headHash === offer.body.peerStorage.headHash
  )
    return s.fail();
}

export function verifyReplicaConflict(
  value: ReplicaConflict,
  offer: ReplicaOffer,
  parties: ReplicaParties,
) {
  const side = value.body.side;
  if (side !== 'host' && side !== 'peer') return s.fail();
  const b = check(value, parties[side], ['side', 'offerHash', 'evidenceHash']);
  if (b.kind !== 'DIVERGENT' || b.offerHash !== proofHash(offer)) return s.fail();
  s.hash(b.evidenceHash);
}
