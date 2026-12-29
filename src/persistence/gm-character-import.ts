import { prepareCampaignBoundary, commitReceiptBoundary } from './campaign-checkpoint-ledger.js';
import { assertReplicaWritable } from './campaign-replica-journal.js';
import { assertNoReplicaFailure } from './replica-storage-witness.js';
import type Database from 'better-sqlite3';
import {
  importRecipientAddressValue,
  importRecipientCurrentValue,
  isLocalImportAddress,
  localImportAddressValue,
  localImportCurrentValue,
  type ImportOfferAddress,
  type ImportRecipientAddress,
  type ImportRecipientCurrent,
  type LocalImportAddress,
  type LocalImportCurrent,
  type ImportOwnerDecision,
  type ImportOwnerReceipt,
} from '../shared/import-recipient.js';
import {
  hostLocalProfileHasPendingBinding,
  hostLocalProfileHasPendingImport,
  readHostImportRecipients,
  readHostLocalProfileScope,
  readHostLocalSeatHandoff,
} from './host-local-seat.js';
import { readLocalImportResult } from './campaign-admission-import.js';
import type { ImportSourceChallenge, ImportSourceProof } from './import-source.js';
import { loadDeviceId } from './device-identity.js';
import { commitCampaignCheckpoint, isCampaignFinished } from './store.js';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { RevisionVector } from '../shared/wire-protocol.js';
import {
  readActiveLocalGmContext,
  readCampaignOwnerBinding,
  readLocalGmProfile,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  NetworkApplicationStoreError,
  networkApplicationStorage as s,
} from './network-local-application.js';

export interface GmImportAuthority extends GmRequestReviewScope {
  readonly masterProfileId: string;
  readonly masterAuthorityRevision: number;
  readonly revisions: RevisionVector;
  readonly parentEntryIdOrNull: string | null;
  readonly selectedCampaignCharacterIdOrNull?: string | null;
}

export interface GmImportOrigin extends GmImportAuthority {
  readonly importId: string;
  readonly ownerContext: 'GM_IMPORT_CANDIDATE';
  readonly originFormId: 'GM-002';
  readonly returnFormId: 'GM-002';
  readonly signature: string;
}

export interface GmImportReceipt {
  readonly candidateId: string;
  readonly receiptId: string;
  readonly importId: string;
  readonly commandId: string;
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly status: 'PENDING_OWNER_LINK';
}

export interface GmImportCommit {
  readonly origin: GmImportOrigin;
  readonly commandId: string;
  readonly expectedRevisions: RevisionVector;
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly documentText: string;
}

export interface GmImportCursor {
  readonly formId: 'GM-002' | 'CHR-043' | 'CHR-045';
  readonly dialog?: 'CMP-013';
  readonly selectedCampaignCharacterIdOrNull: string | null;
  readonly origin: GmImportOrigin | null;
  readonly receipt: GmImportReceipt | null;
  readonly revision: number;
}

type ImportOperation =
  | { kind: 'OPEN' | 'CLOSE' | 'BEGIN' | 'OPEN_FINISH' | 'CANCEL_FINISH' }
  | { kind: 'RETURN'; importId: string }
  | { kind: 'RESTORE'; candidateId: string }
  | {
      kind: 'COMMIT';
      origin: GmImportOrigin;
      expectedRevisions: RevisionVector;
      sourceUuid: string;
      documentChecksum: string;
      fileSha256: string;
    };
interface Event {
  readonly requestId: string;
  readonly authority: GmImportAuthority;
  readonly expectedRevision: number | null;
  readonly operation: ImportOperation;
  // Earlier signed imports have no wall time. It is never part of replay identity or the receipt.
  readonly committedAt?: string;
  readonly revision: number;
  readonly previousSha256: string | null;
  readonly cursor: GmImportCursor | null;
}

type EventRow = {
  gm_context_id: string;
  request_id: string;
  opened_import_id: string | null;
  revision: number;
  record_json: string;
  record_sha256: string;
  signature: string;
};
type CandidateIndex = {
  candidate_id: string;
  import_id: string;
  receipt_id: string;
  command_id: string;
  source_uuid: string;
};

function unavailable(): never {
  throw new Error('GM character import is unavailable for this context or revision');
}

const equal = (actual: unknown, expected: unknown) => {
  if (!s.same(actual, expected)) unavailable();
};

function auditTime(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    unavailable();
  return value;
}

function subject(authority: GmImportAuthority) {
  return [
    authority.ownerDeviceId,
    authority.gmLocalContextId,
    authority.campaignId,
    authority.masterProfileId,
    authority.masterAuthorityRevision,
  ];
}

function identity(db: Database.Database, owner: string) {
  return readDeviceInstallationIdentity(db, owner) ?? unavailable();
}

function seal(db: Database.Database, owner: string, purpose: string, body: unknown) {
  const keys = identity(db, owner);
  const key = createPrivateKey({
    key: Buffer.from(keys.privateKeyPkcs8Base64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  if (key.asymmetricKeyType !== 'ed25519') unavailable();
  return sign(null, Buffer.from(s.canonical({ purpose, body })), key).toString('base64');
}

function checkSeal(
  publicKey: ReturnType<typeof createPublicKey>,
  purpose: string,
  body: unknown,
  signature: string,
) {
  const bytes = Buffer.from(signature, 'base64');
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    bytes.length !== 64 ||
    bytes.toString('base64') !== signature ||
    !verify(null, Buffer.from(s.canonical({ purpose, body })), publicKey, bytes)
  )
    unavailable();
}

const EVENT_PURPOSE = 'SYMBIOSIS_GM_IMPORT_EVENT_V1';
const ORIGIN_PURPOSE = 'SYMBIOSIS_GM_IMPORT_ORIGIN_V1';

function readImportJournal(db: Database.Database, a: GmRequestReviewScope) {
  const rows = db
    .prepare<[string], EventRow>(
      'SELECT * FROM gm_import_event WHERE campaign_id=? ORDER BY revision',
    )
    .all(a.campaignId);
  let digest: string | null = null;
  const events: Event[] = [];
  if (rows.length) {
    const pub = createPublicKey({
      key: Buffer.from(identity(db, a.ownerDeviceId).publicKeySpkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    for (const row of rows) {
      const event = JSON.parse(row.record_json) as Event;
      if (
        row.record_json !== s.canonical(event) ||
        s.sha(row.record_json) !== row.record_sha256 ||
        row.revision !== events.length + 1 ||
        event.revision !== row.revision ||
        event.requestId !== row.request_id ||
        event.previousSha256 !== digest ||
        event.authority.ownerDeviceId !== a.ownerDeviceId ||
        row.gm_context_id !== a.gmLocalContextId ||
        event.authority.gmLocalContextId !== a.gmLocalContextId ||
        event.authority.campaignId !== a.campaignId ||
        (event.cursor !== null && event.cursor.revision !== event.revision) ||
        row.opened_import_id !==
          (event.operation.kind === 'BEGIN' ? event.cursor?.origin?.importId : null)
      )
        unavailable();
      checkSeal(pub, EVENT_PURPOSE, event, row.signature);
      if (Object.hasOwn(event, 'committedAt')) {
        if (event.operation.kind !== 'COMMIT') unavailable();
        auditTime(event.committedAt);
      }
      if (event.operation.kind === 'BEGIN') {
        const { signature, ...origin } = event.cursor?.origin ?? unavailable();
        checkSeal(pub, ORIGIN_PURPOSE, origin, signature);
      }
      events.push(event);
      digest = row.record_sha256;
    }
  }
  const last = events.at(-1);
  const heads = db
    .prepare<[string], { gm_context_id: string; revision: number; record_sha256: string }>(
      'SELECT gm_context_id,revision,record_sha256 FROM gm_import_head WHERE campaign_id=?',
    )
    .all(a.campaignId);
  const head = heads[0];
  if (
    heads.length !== (last ? 1 : 0) ||
    (last &&
      (head?.gm_context_id !== a.gmLocalContextId ||
        head.revision !== last.revision ||
        head.record_sha256 !== digest))
  )
    unavailable();
  // The relational queue and signed journal are co-owned. A missing candidate must never free its source UUID.
  const saved = db
    .prepare<[string], CandidateIndex>(
      'SELECT candidate_id,import_id,receipt_id,command_id,source_uuid FROM gm_import_candidate WHERE campaign_id=?',
    )
    .all(a.campaignId);
  const byCommand = new Map(saved.map((row) => [row.command_id, row]));
  const { links, enabled } = readLinks(db, a, events);
  const reserved = new Set<string>();
  for (const event of events) {
    if (event.operation.kind !== 'COMMIT') continue;
    const receipt = event.cursor?.receipt ?? unavailable();
    const row = byCommand.get(event.requestId) ?? unavailable();
    if (
      row.candidate_id !== receipt.candidateId ||
      row.import_id !== receipt.importId ||
      row.receipt_id !== receipt.receiptId ||
      row.source_uuid !== receipt.sourceUuid
    )
      unavailable();
    const link = links.get(receipt.candidateId) ?? unavailable();
    if (indexOfLink(link).reserved_source_uuid !== null) {
      if (reserved.has(receipt.sourceUuid)) unavailable();
      reserved.add(receipt.sourceUuid);
    } else {
      // A damaged historical import must not authorize reuse of its source UUID.
      linkDocument(db, link);
    }
    byCommand.delete(event.requestId);
  }
  if (byCommand.size !== 0) unavailable();
  return { events, digest, reserved, links, enabled };
}

export { seal as sealImport, checkSeal as checkPublicImportSeal };

export function checkImportSeal(
  db: Database.Database,
  owner: string,
  purpose: string,
  body: unknown,
  signature: string,
) {
  const key = createPublicKey({
    key: Buffer.from(identity(db, owner).publicKeySpkiBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  checkSeal(key, purpose, body, signature);
}

type LinkOperation =
  | { kind: 'CHALLENGE'; challenge: ImportSourceChallenge }
  | { kind: 'PROOF'; proof: ImportSourceProof }
  | {
      kind: 'OFFER';
      offerId: string;
      address: ImportRecipientAddress;
      returnMode: 'REMOTE_PLAYER';
      returnFormId: 'APP-002';
      handoffIdOrNull: null;
    }
  | {
      kind: 'OFFER';
      offerId: string;
      address: LocalImportAddress;
      returnMode: 'LOCAL_HANDOFF';
      returnFormId: 'PLY-030';
      handoffIdOrNull: string;
    }
  | { kind: 'REVOKE'; offerId: string }
  | { kind: 'CLOSE' }
  | { kind: 'DECIDE'; decision: ImportOwnerDecision; receipt: ImportOwnerReceipt };

interface LinkEvent {
  campaignId: string;
  candidateId: string;
  masterAuthorityRevision: number;
  commandId: string;
  receiptId: string;
  revision: number;
  previousSha256: string | null;
  committedAt: string;
  requestSha256: string;
  expectedRevisions: RevisionVector | null;
  action: LinkOperation;
}

interface LinkIndex {
  campaign_id: string;
  candidate_id: string;
  reserved_source_uuid: string | null;
  revision: number;
  digest: string | null;
  status: 'WAITING' | 'OFFERED' | 'CLAIM' | 'DECLINE' | 'CLOSED';
  owner_claim_receipt_id: string | null;
  admission_batch_id: string | null;
  campaign_character_id: string | null;
}

interface OwnerLink {
  commit: Event;
  receipt: GmImportReceipt;
  entries: LinkEvent[];
  digest: string | null;
  status: LinkIndex['status'];
  challenge: ImportSourceChallenge | null;
  proof: ImportSourceProof | null;
  offer:
    | (Extract<LinkOperation, { kind: 'OFFER' }> & { signature: string; offerRevision: number })
    | null;
  decision: Extract<LinkOperation, { kind: 'DECIDE' }> | null;
}

const LINK_PURPOSE = 'SYMBIOSIS_GM_IMPORT_LINK_V1';
const pending = (link: OwnerLink) => link.status === 'OFFERED' || link.status === 'WAITING';
function indexOfLink(link: OwnerLink): LinkIndex {
  const owner = link.decision?.receipt;
  return {
    campaign_id: link.commit.authority.campaignId,
    candidate_id: link.receipt.candidateId,
    reserved_source_uuid:
      link.status === 'DECLINE' || link.status === 'CLOSED' ? null : link.receipt.sourceUuid,
    revision: link.entries.length,
    digest: link.digest,
    status: link.status,
    owner_claim_receipt_id: owner?.ownerClaimReceiptId ?? null,
    campaign_character_id: owner?.campaignCharacterId ?? null,
    admission_batch_id: owner?.admissionBatchId ?? null,
  };
}

/** Apply exactly the same state transitions before insertion and during recovery. */
function foldLink(link: OwnerLink, event: LinkEvent, signature: string) {
  const { authority } = link.commit;
  if (
    !pending(link) ||
    event.masterAuthorityRevision !== authority.masterAuthorityRevision ||
    event.candidateId !== link.receipt.candidateId ||
    event.campaignId !== authority.campaignId ||
    event.previousSha256 !== link.digest ||
    event.revision !== link.entries.length + 1
  )
    unavailable();
  auditTime(event.committedAt);
  const a = event.action;
  switch (a.kind) {
    case 'CHALLENGE':
      if (
        link.offer ||
        link.proof ||
        a.challenge.campaignId !== event.campaignId ||
        a.challenge.candidateId !== event.candidateId ||
        a.challenge.host.ownerDeviceId !== authority.ownerDeviceId ||
        a.challenge.descriptor.sourceUuid !== link.receipt.sourceUuid ||
        a.challenge.descriptor.exportChecksum !== link.receipt.documentChecksum ||
        link.commit.operation.kind !== 'COMMIT' ||
        a.challenge.descriptor.exportBytesSha256 !== link.commit.operation.fileSha256
      )
        unavailable();
      link.challenge = a.challenge;
      break;
    case 'PROOF':
      if (
        link.proof ||
        !link.challenge ||
        a.proof.challengeId !== link.challenge.challengeId ||
        event.commandId !== a.proof.commandId ||
        a.proof.sourceIdentity.ownerDeviceId !== link.challenge.source.ownerDeviceId ||
        a.proof.sourceIdentity.keyFingerprintSha256 !== link.challenge.source.keyFingerprintSha256
      )
        unavailable();
      link.proof = a.proof;
      break;
    case 'CLOSE':
      if (link.proof || link.offer) unavailable();
      link.status = 'CLOSED';
      break;
    case 'OFFER':
      if (link.offer || !link.proof || a.address.campaignId !== authority.campaignId) unavailable();
      if (a.returnMode === 'LOCAL_HANDOFF') {
        if (
          localImportAddressValue(a.address).controllingDeviceId !== authority.ownerDeviceId ||
          a.returnFormId !== 'PLY-030' ||
          s.uuid(a.handoffIdOrNull) === a.offerId
        )
          unavailable();
      } else {
        importRecipientAddressValue(a.address);
        if (
          a.returnMode !== 'REMOTE_PLAYER' ||
          a.returnFormId !== 'APP-002' ||
          a.handoffIdOrNull !== null
        )
          unavailable();
      }
      link.offer = { ...a, signature, offerRevision: event.revision };
      link.status = 'OFFERED';
      break;
    case 'REVOKE':
      if (!link.offer || link.offer.offerId !== a.offerId) unavailable();
      link.offer = null;
      link.status = 'WAITING';
      break;
    case 'DECIDE': {
      const { decision: d, receipt: r } = a;
      const offer = link.offer ?? unavailable();
      if (
        (d.decision !== 'CLAIM' && d.decision !== 'DECLINE') ||
        d.authorityRevision !== event.masterAuthorityRevision ||
        d.candidateId !== event.candidateId ||
        d.commandId !== event.commandId ||
        d.requestSha256 !== event.requestSha256 ||
        d.offerId !== offer.offerId ||
        d.offerRevision !== offer.offerRevision ||
        d.signature !== offer.signature ||
        r.commandId !== d.commandId ||
        r.candidateId !== d.candidateId ||
        r.decision !== d.decision ||
        r.offerRevision !== d.offerRevision ||
        r.offerId !== d.offerId ||
        r.requestSha256 !== d.requestSha256 ||
        r.ownerClaimReceiptId !== event.receiptId ||
        (r.admissionBatchId === null) !== (d.decision === 'DECLINE') ||
        (r.campaignCharacterId === null) !== (d.decision === 'DECLINE')
      )
        unavailable();
      link.status = d.decision;
      link.decision = a;
      break;
    }
    default:
      unavailable();
  }
  link.entries.push(event);
  link.digest = s.sha(s.canonical(event));
}

function readLinks(db: Database.Database, scope: GmRequestReviewScope, events: Event[]) {
  const links = new Map<string, OwnerLink>();
  for (const commit of events) {
    if (commit.operation.kind !== 'COMMIT') continue;
    const receipt = commit.cursor?.receipt ?? unavailable();
    links.set(receipt.candidateId, {
      commit,
      receipt,
      entries: [],
      digest: null,
      status: 'WAITING',
      challenge: null,
      proof: null,
      offer: null,
      decision: null,
    });
  }
  const enabled = db.prepare('SELECT 1 FROM schema_migration WHERE version=28').get() !== undefined;
  if (!enabled) {
    if (
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name IN ('gm_import_link','gm_import_link_event')",
        )
        .get()
    )
      unavailable();
    return { enabled, links };
  }
  const records = db
    .prepare<
      [string],
      {
        candidate_id: string;
        revision: number;
        command_id: string;
        receipt_id: string;
        challenge_id: string | null;
        offer_id: string | null;
        record_json: string;
        signature: string;
      }
    >('SELECT * FROM gm_import_link_event WHERE campaign_id=? ORDER BY candidate_id, revision')
    .all(scope.campaignId);
  for (const row of records) {
    const link = links.get(row.candidate_id) ?? unavailable();
    const event = JSON.parse(row.record_json) as LinkEvent;
    if (
      s.canonical(event) !== row.record_json ||
      row.revision !== event.revision ||
      row.command_id !== event.commandId ||
      row.receipt_id !== event.receiptId ||
      row.challenge_id !==
        (event.action.kind === 'CHALLENGE' ? event.action.challenge.challengeId : null) ||
      row.offer_id !== (event.action.kind === 'OFFER' ? event.action.offerId : null)
    )
      unavailable();
    checkImportSeal(db, scope.ownerDeviceId, LINK_PURPOSE, event, row.signature);
    foldLink(link, event, row.signature);
  }
  const indices = db
    .prepare<[string], LinkIndex>('SELECT * FROM gm_import_link WHERE campaign_id=?')
    .all(scope.campaignId);
  if (indices.length !== links.size) unavailable();
  for (const row of indices) equal(row, indexOfLink(links.get(row.candidate_id) ?? unavailable()));
  return { enabled, links };
}

function appendLink(
  db: Database.Database,
  link: OwnerLink,
  request: Pick<LinkEvent, 'commandId' | 'action' | 'requestSha256' | 'expectedRevisions'>,
  receiptId: string,
  now: string,
) {
  const { authority } = link.commit;
  const event: LinkEvent = {
    ...request,
    commandId: s.uuid(request.commandId),
    requestSha256: s.hash(request.requestSha256),
    campaignId: authority.campaignId,
    candidateId: link.receipt.candidateId,
    masterAuthorityRevision: authority.masterAuthorityRevision,
    receiptId,
    revision: s.increment(link.entries.length),
    previousSha256: link.digest,
    committedAt: auditTime(now),
  };
  const action = event.action;
  const challenge = action.kind === 'CHALLENGE' ? action.challenge.challengeId : null;
  const offer = action.kind === 'OFFER' ? action.offerId : null;
  const copy = action.kind === 'DECIDE' ? action.receipt : null;
  const ids = [
    event.commandId,
    event.receiptId,
    challenge,
    offer,
    copy?.admissionBatchId ?? null,
    copy?.campaignCharacterId ?? null,
  ].filter((id): id is string => id !== null);
  if (new Set(ids).size !== ids.length || ids.includes(link.receipt.sourceUuid)) unavailable();
  for (const id of ids) s.assertUnused(db, s.uuid(id));
  const signature = seal(db, authority.ownerDeviceId, LINK_PURPOSE, event);
  foldLink(link, event, signature);
  const before = s.changes(db);
  db.prepare(
    'INSERT INTO gm_import_link_event(campaign_id,candidate_id,revision,command_id,receipt_id,challenge_id,offer_id,record_json,signature) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(
    event.campaignId,
    event.candidateId,
    event.revision,
    event.commandId,
    receiptId,
    challenge,
    offer,
    s.canonical(event),
    signature,
  );
  const changed = db
    .prepare(
      `UPDATE gm_import_link SET reserved_source_uuid=@reserved_source_uuid,revision=@revision,digest=@digest,
      status=@status,owner_claim_receipt_id=@owner_claim_receipt_id,admission_batch_id=@admission_batch_id,campaign_character_id=@campaign_character_id
      WHERE candidate_id=@candidate_id AND campaign_id=@campaign_id AND revision=@revision-1`,
    )
    .run(indexOfLink(link));
  if (changed.changes !== 1 || s.changes(db) !== before + 2) unavailable();
  equal(readImportJournal(db, authority).links.get(event.candidateId), link);
  return event;
}

function linkDocument(db: Database.Database, link: OwnerLink) {
  const operation = link.commit.operation;
  if (operation.kind !== 'COMMIT') unavailable();
  const text =
    db
      .prepare<[string], { document_text: string }>(
        'SELECT document_text FROM gm_import_candidate WHERE candidate_id=?',
      )
      .get(link.receipt.candidateId)?.document_text ?? unavailable();
  if (s.sha(text) !== operation.fileSha256) unavailable();
  return text;
}

function hostingLinks(db: Database.Database, campaignId: string, active = true) {
  // Proof and owner decisions can enter directly, without opening a GM picker.
  if (active && isCampaignFinished(db, campaignId)) unavailable();
  const ownerDeviceId = loadDeviceId(db);
  const gmLocalContextId =
    db
      .prepare<[string], { context_id: string }>(
        'SELECT context_id FROM campaign_private_owner WHERE campaign_id=?',
      )
      .get(s.uuid(campaignId))?.context_id ?? unavailable();
  const owner = readCampaignOwnerBinding(db, gmLocalContextId, campaignId);
  const profile = readLocalGmProfile(db, ownerDeviceId) ?? unavailable();
  if (
    owner.ownerDeviceId !== ownerDeviceId ||
    owner.masterProfileId !== profile.masterProfileId ||
    (active && readActiveLocalGmContext(db, ownerDeviceId)?.gmLocalContextId !== gmLocalContextId)
  )
    unavailable();
  const { links } = readImportJournal(db, { ownerDeviceId, gmLocalContextId, campaignId });
  for (const { commit } of links.values()) {
    const authority = commit.authority;
    if (
      authority.masterProfileId !== profile.masterProfileId ||
      (active && authority.masterAuthorityRevision !== profile.masterAuthorityRevision)
    )
      unavailable();
  }
  return links;
}

export function readImportChallenge(
  db: Database.Database,
  campaignId: string,
  candidateId: string,
) {
  const link = hostingLinks(db, campaignId).get(s.uuid(candidateId)) ?? unavailable();
  const challenge = link.challenge ?? unavailable();
  const proof = link.proof;
  const accepted = proof && (link.entries.find((e) => e.action.kind === 'PROOF') ?? unavailable());
  if (accepted && accepted.requestSha256 !== s.sha(s.canonical({ challenge, proof })))
    unavailable();
  return {
    challenge,
    documentText: linkDocument(db, link),
    accepting: link.status === 'WAITING' && !link.proof,
    acceptedCommandIdOrNull: link.proof?.commandId ?? null,
    acceptedProofOrNull:
      proof && accepted
        ? { proof, receiptId: accepted.receiptId, requestSha256: accepted.requestSha256 }
        : null,
  };
}

export function acceptImportProof(
  db: Database.Database,
  campaignId: string,
  candidateId: string,
  challenge: ImportSourceChallenge,
  proof: ImportSourceProof,
  verifyProof: () => void,
) {
  return db
    .transaction(() => {
      const link = hostingLinks(db, campaignId).get(s.uuid(candidateId)) ?? unavailable();
      equal(challenge, link.challenge);
      linkDocument(db, link);
      const before = s.changes(db);
      const original = s.canonical({ challenge, proof });
      const result: unknown = verifyProof();
      if (
        s.changes(db) !== before ||
        result instanceof Promise ||
        s.canonical({ challenge, proof }) !== original
      )
        unavailable();
      const { commandId } = proof;
      if (link.proof) {
        equal(proof, link.proof);
        const previous = link.entries.find((e) => e.action.kind === 'PROOF') ?? unavailable();
        return { receiptId: previous.receiptId, commandId };
      }
      const saveVersion = prepareCampaignBoundary(db, campaignId);
      const { receiptId } = appendLink(
        db,
        link,
        {
          action: { kind: 'PROOF', proof },
          commandId,
          expectedRevisions: null,
          requestSha256: s.sha(original),
        },
        randomUUID(),
        new Date().toISOString(),
      );
      saveVersion?.();
      return { receiptId, commandId };
    })
    .immediate();
}

export function isImportRecipientRetired(db: Database.Database, address: ImportRecipientAddress) {
  return [...hostingLinks(db, address.campaignId).values()].some(
    (link) =>
      link.decision &&
      link.offer &&
      link.offer.address.claimingPlayerId === address.claimingPlayerId,
  );
}

function addressed(links: Map<string, OwnerLink>, address: ImportRecipientAddress) {
  importRecipientAddressValue(address);
  const own = [...links.values()].filter(
    (l) =>
      (l.status === 'OFFERED' || l.status === 'CLAIM') &&
      l.offer?.returnMode === 'REMOTE_PLAYER' &&
      s.same(l.offer.address, address),
  );
  if (own.length > 1) unavailable();
  return own[0] ?? null;
}

export function readImportRecipient(
  db: Database.Database,
  address: ImportRecipientAddress,
): ImportRecipientCurrent | null {
  const link = addressed(hostingLinks(db, address.campaignId), address);
  if (!link) return null;
  return importRecipientCurrentValue(offerFor(db, link));
}

function offerFor(db: Database.Database, link: OwnerLink) {
  const offer = link.offer ?? unavailable();
  const document = JSON.parse(linkDocument(db, link)) as { metadata: { name: string } };
  return {
    candidateId: link.receipt.candidateId,
    offerId: offer.offerId,
    offerRevision: offer.offerRevision,
    authorityRevision: link.commit.authority.masterAuthorityRevision,
    signature: offer.signature,
    sourceUuid: link.receipt.sourceUuid,
    documentChecksum: link.receipt.documentChecksum,
    name: s.text(document.metadata.name),
    returnMode: offer.returnMode,
    returnFormId: offer.returnFormId,
    handoffIdOrNull: offer.handoffIdOrNull,
    receiptOrNull: link.decision?.receipt ?? null,
  };
}

function localProfiles(db: Database.Database, campaignId: string) {
  const controllingDeviceId = loadDeviceId(db);
  return readHostImportRecipients(db, campaignId).map((profile) =>
    localImportAddressValue({
      returnMode: 'LOCAL_HANDOFF',
      campaignId,
      controllingDeviceId,
      claimingPlayerId: profile.targetLocalOwnerId,
      controllerSeat: profile.localControllerSeatId,
      label: profile.targetProfileLabel,
    }),
  );
}

function availableSeat(db: Database.Database, address: LocalImportAddress) {
  const { controllingDeviceId: device, controllerSeat: seat } = address;
  if (
    readHostLocalProfileScope(db, device, address.claimingPlayerId, address.campaignId) ||
    hostLocalProfileHasPendingImport(db, device, address.claimingPlayerId, address.campaignId) ||
    hostLocalProfileHasPendingBinding(db, device, address.claimingPlayerId, address.campaignId)
  )
    return false;
  return !db
    .prepare(
      `SELECT 1 FROM campaign_admission_controller WHERE owner_device_id=? AND
      (local_controller_seat_id=? OR input_lane_id=?)
    UNION ALL SELECT 1 FROM master_admission_controller WHERE owner_device_id=? AND
      (local_controller_seat_id=? OR input_lane_id=?) LIMIT 1`,
    )
    .get(device, seat, seat, device, seat, seat);
}

/** Unlike a retired remote registration a profile survives DECLINE. A later
 * offer has its own ID and cannot revive an earlier decision or delivery. */
export function readLocalImportAddresses(db: Database.Database, campaignId: string) {
  return s.read(db, loadDeviceId(db), () => {
    const profiles = localProfiles(db, campaignId);
    if (!profiles.length) return [];
    const links = hostingLinks(db, campaignId);
    const unavailableSeats = new Set<string>();
    for (const link of links.values()) {
      if (link.offer?.returnMode !== 'LOCAL_HANDOFF') continue;
      if (
        link.status === 'OFFERED' ||
        (link.status === 'CLAIM' &&
          readLocalImportResult(db, campaignId, link.decision!.receipt.ownerClaimReceiptId)
            ?.formId !== 'NET-007')
      )
        unavailableSeats.add(link.offer.address.controllerSeat);
    }
    return profiles.filter(
      (profile) => !unavailableSeats.has(profile.controllerSeat) && availableSeat(db, profile),
    );
  });
}

function locallyAddressed(db: Database.Database, address: LocalImportAddress, handoffId: string) {
  localImportAddressValue(address);
  const matches = [...hostingLinks(db, address.campaignId).values()].filter(
    (l) =>
      l.offer?.returnMode === 'LOCAL_HANDOFF' &&
      l.offer.handoffIdOrNull === s.uuid(handoffId) &&
      s.same(l.offer.address, address),
  );
  if (matches.length > 1) unavailable();
  return matches[0] ?? null;
}

export function readLocalImportRecipient(
  db: Database.Database,
  address: LocalImportAddress,
  handoffId: string,
): LocalImportCurrent | null {
  const link = locallyAddressed(db, address, handoffId);
  if (link && !localProfiles(db, address.campaignId).some((p) => s.same(p, address))) unavailable();
  return link ? localImportCurrentValue(offerFor(db, link)) : null;
}

export function readLocalImportDecisions(db: Database.Database, campaignId: string) {
  return [...hostingLinks(db, campaignId, false).values()].flatMap((link) => {
    if (!link.decision || link.offer?.returnMode !== 'LOCAL_HANDOFF') return [];
    const offer = localImportCurrentValue(offerFor(db, link));
    return [{ address: link.offer.address, offer, receipt: link.decision.receipt }];
  });
}
export function readLocalImportClaims(db: Database.Database, campaignId: string) {
  return readLocalImportDecisions(db, campaignId).filter((d) => d.receipt.decision === 'CLAIM');
}

/** Recovery for a proven issuer only. An earlier OFFER receipt does not imply
 * the offer is current or give access to its address's private projection. */
export function readLocalImportOfferReceipt(
  db: Database.Database,
  campaignId: string,
  commandId: string,
  requestSha256: string,
) {
  const command = s.uuid(commandId);
  return s.read(db, loadDeviceId(db), () => {
    for (const link of hostingLinks(db, campaignId, false).values()) {
      const event = link.entries.find((entry) => entry.commandId === command);
      if (!event) continue;
      const action = event.action;
      if (
        action.kind !== 'OFFER' ||
        action.returnMode !== 'LOCAL_HANDOFF' ||
        event.requestSha256 !== s.hash(requestSha256) ||
        !event.expectedRevisions
      )
        return s.fail('IDEMPOTENCY_CONFLICT');
      linkDocument(db, link);
      return {
        receiptId: event.receiptId,
        address: action.address,
        offerId: action.offerId,
        handoffId: action.handoffIdOrNull,
        candidateId: event.candidateId,
      };
    }
    return null;
  });
}

export function readLocalImportOwnerReceipt(
  db: Database.Database,
  address: LocalImportAddress,
  handoffId: string,
  commandId: string,
  requestSha256: string,
) {
  const current = readLocalImportRecipient(db, address, handoffId);
  const receipt = current?.receiptOrNull;
  if (!receipt || receipt.commandId !== s.uuid(commandId)) return null;
  if (receipt.requestSha256 !== s.hash(requestSha256)) unavailable();
  return receipt;
}

export function readImportOwnerReceipt(
  db: Database.Database,
  address: ImportRecipientAddress,
  commandId: string,
  requestSha256: string,
  recovery = false,
) {
  importRecipientAddressValue(address);
  // After the previous session is fenced, RECOVER only proves whether this address
  // has a receipt. A different player's command must not keep this intent pending.
  const event = [...hostingLinks(db, address.campaignId).values()].find(
    (l) =>
      l.decision?.decision.commandId === s.uuid(commandId) &&
      (!recovery || (l.offer && s.same(l.offer.address, address))),
  );
  if (!event) return null;
  if (
    event.offer?.returnMode !== 'REMOTE_PLAYER' ||
    !event.decision ||
    !s.same(event.offer.address, address) ||
    event.decision.decision.requestSha256 !== s.hash(requestSha256)
  )
    unavailable();
  linkDocument(db, event);
  return event.decision.receipt;
}

export interface ImportedClaim {
  readonly campaignId: string;
  readonly commandId: string;
  readonly candidateId: string;
  readonly offerId: string;
  readonly offerRevision: number;
  readonly masterAuthorityRevision: number;
  readonly sourceUuid: string;
  readonly documentText: string;
  readonly challenge: ImportSourceChallenge;
  readonly proof: ImportSourceProof;
  readonly address: ImportOfferAddress;
  readonly returnMode: 'REMOTE_PLAYER' | 'LOCAL_HANDOFF';
  readonly handoffIdOrNull: string | null;
  readonly admissionBatchId: string;
  readonly campaignCharacterId: string;
  readonly ownerClaimReceiptId: string;
}
function asClaim(db: Database.Database, link: OwnerLink): ImportedClaim {
  const receipt = link.decision?.receipt ?? unavailable(),
    offer = link.offer ?? unavailable();
  if (
    link.status !== 'CLAIM' ||
    !link.proof ||
    !link.challenge ||
    !receipt.admissionBatchId ||
    !receipt.campaignCharacterId
  )
    unavailable();
  return {
    campaignId: offer.address.campaignId,
    commandId: receipt.commandId,
    candidateId: receipt.candidateId,
    offerId: offer.offerId,
    offerRevision: offer.offerRevision,
    masterAuthorityRevision: link.commit.authority.masterAuthorityRevision,
    sourceUuid: link.receipt.sourceUuid,
    documentText: linkDocument(db, link),
    challenge: link.challenge,
    proof: link.proof,
    address: offer.address,
    returnMode: offer.returnMode,
    handoffIdOrNull: offer.handoffIdOrNull,
    ownerClaimReceiptId: receipt.ownerClaimReceiptId,
    admissionBatchId: receipt.admissionBatchId,
    campaignCharacterId: receipt.campaignCharacterId,
  };
}
/** On a busy GM queue, avoid opening every source document just to check for
 * review work. A mutable status index alone must never hide a signed claim. */
export function hasImportedOwnerClaims(db: Database.Database, campaignId: string): boolean {
  const id = s.uuid(campaignId);
  if (
    !db
      .prepare(
        `SELECT 1 FROM gm_import_event WHERE campaign_id=?
      UNION ALL SELECT 1 FROM gm_import_link WHERE campaign_id=?
      UNION ALL SELECT 1 FROM gm_import_link_event WHERE campaign_id=?
      UNION ALL SELECT 1 FROM master_admission_event WHERE campaign_id=? LIMIT 1`,
      )
      .get(id, id, id, id)
  )
    return false;
  const claimed = [...hostingLinks(db, id, false).values()].some((link) => link.status === 'CLAIM');
  if (!claimed && db.prepare('SELECT 1 FROM master_admission_event WHERE campaign_id=?').get(id))
    unavailable();
  return claimed;
}

export function readImportedClaims(db: Database.Database, campaignId: string): ImportedClaim[] {
  if (!db.prepare('SELECT 1 FROM schema_migration WHERE version=28').get()) return [];
  return [...hostingLinks(db, campaignId, false).values()]
    .filter((link) => link.status === 'CLAIM')
    .map((link) => asClaim(db, link));
}
export function readImportedClaim(
  db: Database.Database,
  campaignId: string,
  ownerClaimReceiptId: string,
): ImportedClaim {
  return (
    readImportedClaims(db, campaignId).find((c) => c.ownerClaimReceiptId === ownerClaimReceiptId) ??
    unavailable()
  );
}
export function assertImportedClaimReservation(db: Database.Database, claim: ImportedClaim) {
  equal(readImportedClaim(db, claim.campaignId, claim.ownerClaimReceiptId), claim);
  if (
    db
      .prepare(
        'SELECT 1 FROM campaign_character_copy WHERE campaign_id=? AND ((source_uuid=? AND campaign_character_id<>?) OR (campaign_character_id=? AND source_uuid<>?))',
      )
      .get(
        claim.campaignId,
        claim.sourceUuid,
        claim.campaignCharacterId,
        claim.campaignCharacterId,
        claim.sourceUuid,
      )
  )
    unavailable();
}

/** The channel layer verifies the live session and input lane before entering
 * this synchronous boundary. Only CLAIM advances the actual campaign checkpoint. */
export function decideImportOwner(
  db: Database.Database,
  address: ImportRecipientAddress,
  decision: ImportOwnerDecision,
  prepareCreateProposed: (receipt: ImportOwnerReceipt) => (claim: ImportedClaim) => void,
): ImportOwnerReceipt {
  importRecipientAddressValue(address);
  return decideOwner(db, address, null, decision, prepareCreateProposed);
}

export function decideLocalImportOwner(
  db: Database.Database,
  address: LocalImportAddress,
  handoffId: string,
  decision: ImportOwnerDecision,
  prepareCreateProposed: (receipt: ImportOwnerReceipt) => (claim: ImportedClaim) => void,
  onLocalCommit: (receipt: ImportOwnerReceipt) => void,
): ImportOwnerReceipt {
  localImportAddressValue(address);
  return decideOwner(
    db,
    address,
    s.uuid(handoffId),
    decision,
    prepareCreateProposed,
    onLocalCommit,
  );
}

function decideOwner(
  db: Database.Database,
  address: ImportOfferAddress,
  handoffId: string | null,
  decision: ImportOwnerDecision,
  prepareCreateProposed: (receipt: ImportOwnerReceipt) => (claim: ImportedClaim) => void,
  onLocalCommit?: (receipt: ImportOwnerReceipt) => void,
): ImportOwnerReceipt {
  const { commandId, requestSha256, candidateId, offerId, offerRevision } = decision;
  const read = () =>
    isLocalImportAddress(address)
      ? readLocalImportOwnerReceipt(
          db,
          address,
          handoffId ?? unavailable(),
          commandId,
          requestSha256,
        )
      : readImportOwnerReceipt(db, address, commandId, requestSha256);
  const old = read();
  if (old) {
    const link = hostingLinks(db, address.campaignId).get(candidateId) ?? unavailable();
    equal(link.decision?.decision ?? null, decision);
    return old;
  }
  const claim = decision.decision === 'CLAIM';
  const write = () => {
    const link =
      (isLocalImportAddress(address)
        ? locallyAddressed(db, address, handoffId ?? unavailable())
        : addressed(hostingLinks(db, address.campaignId), address)) ?? unavailable();
    if (isLocalImportAddress(address)) {
      const state = readHostLocalSeatHandoff(db, address.controllingDeviceId);
      const target = state.active;
      if (
        target?.kind !== 'CANDIDATE' ||
        target.basis !== 'IMPORTED_OWNER_CLAIM' ||
        !state.importDelivered ||
        target.imported?.destinationFormId !== 'NET-028' ||
        target.imported.candidateId !== candidateId ||
        target.imported.offerId !== offerId ||
        target.imported.offerRevision !== offerRevision ||
        target.imported.handoffIdOrNull !== handoffId ||
        !s.same(target.imported.address, address) ||
        !availableSeat(db, address)
      )
        unavailable();
    }
    if (
      link.status !== 'OFFERED' ||
      !link.proof ||
      copyOrCandidateExists(db, address.campaignId, [link.receipt.sourceUuid], new Set())
    )
      unavailable();
    linkDocument(db, link);
    const receipt: ImportOwnerReceipt = {
      commandId,
      requestSha256,
      candidateId,
      offerId,
      offerRevision,
      decision: decision.decision,
      ownerClaimReceiptId: randomUUID(),
      admissionBatchId: claim ? randomUUID() : null,
      campaignCharacterId: claim ? randomUUID() : null,
    };
    const before = s.changes(db);
    const createProposed = claim ? prepareCreateProposed({ ...receipt }) : null;
    if (!db.inTransaction || s.changes(db) !== before) unavailable();
    appendLink(
      db,
      link,
      {
        action: { kind: 'DECIDE', decision, receipt },
        commandId,
        requestSha256,
        expectedRevisions: null,
      },
      receipt.ownerClaimReceiptId,
      new Date().toISOString(),
    );
    if (claim) {
      const original = asClaim(db, link);
      const returned: unknown = (createProposed ?? unavailable())(original);
      if (returned !== undefined || !db.inTransaction) unavailable();
      assertImportedClaimReservation(db, original);
      // A callback that returned without creating the copy must roll back CLAIM too.
      if (
        !db
          .prepare(
            `SELECT 1 FROM campaign_character_copy c
        JOIN master_admission_event e ON e.campaign_id=c.campaign_id
        WHERE c.campaign_id=? AND c.campaign_character_id=? AND c.source_uuid=?
        AND c.lifecycle_state='PROPOSED' AND e.admission_batch_id=? AND e.candidate_id=?
        AND e.command_id=? AND e.receipt_id=? AND e.checkpoint_revision IS NOT NULL`,
          )
          .get(
            original.campaignId,
            original.campaignCharacterId,
            original.sourceUuid,
            original.admissionBatchId,
            original.candidateId,
            original.commandId,
            original.ownerClaimReceiptId,
          )
      )
        unavailable();
    }
    equal(read(), receipt);
    if (isLocalImportAddress(address)) {
      // The signed GM return must commit with the answer, even on a lost reply.
      const result: unknown = (onLocalCommit ?? unavailable())({ ...receipt });
      if (result !== undefined || !db.inTransaction) unavailable();
      const state = readHostLocalSeatHandoff(db, address.controllingDeviceId);
      if (
        state.pending?.importPhase !== 'GM_RETURN' ||
        state.pending.target.kind !== 'GM' ||
        !s.same(state.pending.importReturn?.receiptOrNull, receipt)
      )
        unavailable();
      equal(read(), receipt);
    }
    return receipt;
  };
  return claim
    ? commitCampaignCheckpoint(db, address.campaignId, write).result
    : commitReceiptBoundary(db, address.campaignId, write);
}

function copyOrCandidateExists(
  db: Database.Database,
  campaignId: string,
  ids: readonly string[],
  reserved: ReadonlySet<string>,
) {
  return ids.some(
    (id) =>
      reserved.has(id) ||
      db
        .prepare('SELECT 1 FROM campaign_character_copy WHERE campaign_id=? AND source_uuid=?')
        .get(campaignId, id) !== undefined,
  );
}

/** The ordinary publication transaction only learns whether any source is occupied. */
export function campaignSourcesInUse(
  db: Database.Database,
  scope: GmRequestReviewScope,
  ids: readonly string[],
) {
  const hasImports =
    db.prepare('SELECT 1 FROM schema_migration WHERE version=27').get() !== undefined;
  if (
    !hasImports &&
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name IN ('gm_import_event','gm_import_head','gm_import_candidate') LIMIT 1",
      )
      .get()
  )
    unavailable();
  const reserved = hasImports ? readImportJournal(db, scope).reserved : new Set<string>();
  return copyOrCandidateExists(db, scope.campaignId, ids, reserved);
}

export class GmImportReplayConflict extends Error {}

function rejectUsedAlias(db: Database.Database, original: string, alias: string) {
  if (original === alias) return;
  try {
    s.assertUnused(db, alias);
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError && error.code === 'IDEMPOTENCY_CONFLICT')
      throw new GmImportReplayConflict();
    throw error;
  }
}

/** readAuthority derives its values from the connected sole GM and the verified parent GM view. */
export function createGmImportStore(
  db: Database.Database,
  readAuthority: () => GmImportAuthority,
  readHostTime: () => string,
) {
  function authority() {
    const current = readAuthority();
    for (const id of [
      current.ownerDeviceId,
      current.gmLocalContextId,
      current.campaignId,
      current.masterProfileId,
    ])
      s.uuid(id);
    s.integer(current.masterAuthorityRevision);
    s.vector(current.revisions);
    if (current.parentEntryIdOrNull !== null) s.text(current.parentEntryIdOrNull);
    const active = readActiveLocalGmContext(db, current.ownerDeviceId);
    if (
      active?.gmLocalContextId !== current.gmLocalContextId ||
      active.masterProfileId !== current.masterProfileId
    )
      unavailable();
    const owner = readCampaignOwnerBinding(db, current.gmLocalContextId, current.campaignId);
    if (isCampaignFinished(db, current.campaignId)) unavailable();
    if (
      owner.ownerDeviceId !== current.ownerDeviceId ||
      owner.masterProfileId !== current.masterProfileId ||
      readLocalGmProfile(db, current.ownerDeviceId)?.masterAuthorityRevision !==
        current.masterAuthorityRevision
    )
      unavailable();
    return current;
  }

  function history(a: GmImportAuthority) {
    const journal = readImportJournal(db, a);
    const last = journal.events.at(-1);
    // Remote activity can advance the parent while the GM remains in this same visit to GM-001.
    const cursor =
      last &&
      a.parentEntryIdOrNull !== null &&
      a.parentEntryIdOrNull === last.authority.parentEntryIdOrNull &&
      s.same(subject(a), subject(last.authority)) &&
      (a.selectedCampaignCharacterIdOrNull ?? null) ===
        (last.authority.selectedCampaignCharacterIdOrNull ?? null)
        ? last.cursor
        : null;
    if (cursor?.receipt) {
      const owner = journal.links.get(cursor.receipt.candidateId) ?? unavailable();
      equal(cursor.receipt, owner.receipt);
      equal(cursor.origin, owner.commit.cursor?.origin);
      documentOf(a, owner.commit);
    }
    return { ...journal, cursor };
  }

  function append(event: Event) {
    const json = s.canonical(event),
      hash = s.sha(json),
      a = event.authority;
    const signature = seal(db, a.ownerDeviceId, EVENT_PURPOSE, event);
    db.prepare(
      'INSERT INTO gm_import_event(campaign_id,gm_context_id,revision,request_id,opened_import_id,record_json,record_sha256,signature) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      a.campaignId,
      a.gmLocalContextId,
      event.revision,
      event.requestId,
      event.operation.kind === 'BEGIN' ? event.cursor?.origin?.importId : null,
      json,
      hash,
      signature,
    );
    db.prepare(
      'INSERT INTO gm_import_head(campaign_id,gm_context_id,revision,record_sha256) VALUES(?,?,?,?) ON CONFLICT(campaign_id,gm_context_id) DO UPDATE SET revision=excluded.revision,record_sha256=excluded.record_sha256',
    ).run(a.campaignId, a.gmLocalContextId, event.revision, hash);
  }

  function freshId(...occupied: string[]) {
    const id = randomUUID();
    if (occupied.includes(id)) unavailable();
    s.assertUnused(db, id);
    return id;
  }

  type State = ReturnType<typeof history>;
  function navigate(
    requestId: string,
    expectedRevision: number | null,
    operation: Exclude<ImportOperation, { kind: 'COMMIT' }>,
    change: (
      a: GmImportAuthority,
      cursor: GmImportCursor | null,
      revision: number,
    ) => GmImportCursor | null,
  ) {
    return db
      .transaction(() => {
        const a = authority(),
          state = history(a);
        const old = state.events.find((e) => e.requestId === requestId);
        if (old) {
          equal(subject(a), subject(old.authority));
          equal(old.expectedRevision, expectedRevision);
          equal(old.operation, operation);
          return state.cursor;
        }
        assertReplicaWritable(db, a.campaignId);
        s.uuid(requestId);
        s.assertUnused(db, requestId);
        if (a.parentEntryIdOrNull === null || (state.cursor?.revision ?? null) !== expectedRevision)
          unavailable();
        if ((state.cursor?.dialog === 'CMP-013') !== (operation.kind === 'CANCEL_FINISH'))
          unavailable();
        const revision = s.increment(state.events.length);
        const cursor = change(a, state.cursor, revision);
        const before = s.changes(db);
        append({
          authority: a,
          requestId,
          revision,
          expectedRevision,
          operation,
          previousSha256: state.digest,
          cursor,
        });
        equal(authority(), a);
        equal(history(a).cursor, cursor);
        if (s.changes(db) !== before + 2) unavailable();
        assertNoReplicaFailure(db, a.campaignId);
        return cursor;
      })
      .immediate();
  }

  function documentOf(a: GmImportAuthority, event: Event) {
    const receipt = event.cursor?.receipt ?? unavailable();
    if (event.operation.kind !== 'COMMIT') unavailable();
    equal(subject(event.authority), subject(a));
    const row =
      db
        .prepare<
          [string],
          {
            candidate_id: string;
            receipt_id: string;
            command_id: string;
            source_uuid: string;
            campaign_id: string;
            document_text: string;
          }
        >(
          'SELECT candidate_id,receipt_id,command_id,source_uuid,campaign_id,document_text FROM gm_import_candidate WHERE import_id=?',
        )
        .get(receipt.importId) ?? unavailable();
    if (
      row.candidate_id !== receipt.candidateId ||
      row.receipt_id !== receipt.receiptId ||
      row.command_id !== event.requestId ||
      row.campaign_id !== a.campaignId ||
      row.source_uuid !== receipt.sourceUuid ||
      s.sha(row.document_text) !== event.operation.fileSha256
    )
      unavailable();
    return row.document_text;
  }
  function commits(state: State, a: GmImportAuthority) {
    return state.events.filter(
      (e) => e.operation.kind === 'COMMIT' && s.same(subject(e.authority), subject(a)),
    );
  }
  function committedRecord(commandId: string, importId?: string) {
    return db
      .transaction(() => {
        const a = authority(),
          state = history(a),
          id = s.uuid(commandId);
        const imported = importId === undefined ? undefined : s.uuid(importId);
        const event = commits(state, a).find((e) =>
          imported === undefined ? e.requestId === id : e.cursor?.receipt?.importId === imported,
        );
        if (!event || event.operation.kind !== 'COMMIT') return null;
        rejectUsedAlias(db, event.requestId, id);
        documentOf(a, event);
        return {
          receipt: event.cursor!.receipt!,
          expectedRevisions: event.operation.expectedRevisions,
          parentRevisions: event.authority.revisions,
          commitRevision: event.revision,
          origin: event.operation.origin,
        };
      })
      .deferred();
  }
  const panel = (selected: string | null, revision: number): GmImportCursor => ({
    formId: 'GM-002',
    selectedCampaignCharacterIdOrNull: selected,
    revision,
    origin: null,
    receipt: null,
  });

  return {
    readPanel: () => db.transaction(() => history(authority()).cursor).deferred(),
    restoreCandidate: (requestId: string, candidateId: string, expectedRevision: number) =>
      navigate(
        requestId,
        expectedRevision,
        { kind: 'RESTORE', candidateId },
        (a, cursor, revision) => {
          if (cursor?.formId !== 'GM-002') unavailable();
          const link = history(a).links.get(s.uuid(candidateId)) ?? unavailable();
          if (!pending(link)) unavailable();
          documentOf(a, link.commit);
          return {
            ...cursor,
            revision,
            formId: 'CHR-045',
            origin: link.commit.cursor!.origin,
            receipt: link.receipt,
          };
        },
      ),
    linkHistory: () => {
      const a = authority(),
        state = history(a);
      return [...state.links.values()]
        .filter((link) => s.same(subject(link.commit.authority), subject(a)))
        .map((link) => ({
          receipt: link.receipt,
          status: link.status,
          revision: link.entries.length,
          source: link.challenge?.source ?? null,
          challengeId: link.challenge?.challengeId ?? null,
          verified: link.proof !== null,
          offer: link.offer
            ? {
                offerId: link.offer.offerId,
                offerRevision: link.offer.offerRevision,
                address: link.offer.address,
              }
            : null,
        }));
    },
    managementReceipt: (commandId: string) => {
      const a = authority(),
        state = history(a);
      for (const link of state.links.values()) {
        if (!s.same(subject(link.commit.authority), subject(a))) continue;
        const old = link.entries.find(
          (e) => e.commandId === s.uuid(commandId) && e.expectedRevisions !== null,
        );
        if (old) {
          documentOf(a, link.commit);
          return old;
        }
      }
      return null;
    },
    manage: (
      request: {
        commandId: string;
        candidateId: string;
        revision: number;
        requestSha256: string;
        expectedRevisions: RevisionVector;
      },
      authorize: (
        documentText: string,
      ) =>
        | { kind: 'CHALLENGE'; challenge: ImportSourceChallenge }
        | { kind: 'OFFER'; address: ImportRecipientAddress }
        | { kind: 'OFFER'; address: LocalImportAddress; handoffId: string }
        | { kind: 'REVOKE'; offerId: string }
        | { kind: 'CLOSE' },
      verifyHistory: (
        documentText: string,
        challenge: ImportSourceChallenge,
        proof: ImportSourceProof,
      ) => void,
    ) => {
      const nested = db.inTransaction;
      return db
        .transaction(() => {
          const a = authority(),
            state = history(a),
            link = state.links.get(request.candidateId) ?? unavailable();
          if (
            !state.enabled ||
            state.cursor?.formId !== 'CHR-045' ||
            state.cursor.receipt?.candidateId !== link.receipt.candidateId ||
            request.revision !== link.entries.length ||
            !pending(link)
          )
            unavailable();
          assertReplicaWritable(db, a.campaignId);
          const text = documentOf(a, link.commit),
            before = s.changes(db);
          const option = authorize(text);
          if (option.kind === 'OFFER') {
            if (
              !link.proof ||
              !link.challenge ||
              copyOrCandidateExists(db, a.campaignId, [link.receipt.sourceUuid], new Set())
            )
              unavailable();
            if ('handoffId' in option) {
              const handoffId = s.uuid(option.handoffId);
              if (
                !readLocalImportAddresses(db, a.campaignId).some((v) =>
                  s.same(v, option.address),
                ) ||
                [...state.links.values()].some((l) =>
                  l.entries.some(
                    (e) => e.action.kind === 'OFFER' && e.action.handoffIdOrNull === handoffId,
                  ),
                )
              )
                unavailable();
            } else if (
              addressed(state.links, option.address) ||
              isImportRecipientRetired(db, option.address)
            )
              unavailable();
            const result: unknown = verifyHistory(text, link.challenge, link.proof);
            if (result instanceof Promise) unavailable();
          }
          equal(authority(), a);
          if (s.changes(db) !== before) unavailable();
          const action: LinkOperation =
            option.kind === 'OFFER'
              ? 'handoffId' in option
                ? {
                    kind: 'OFFER',
                    address: option.address,
                    offerId: freshId(request.commandId, option.handoffId),
                    returnMode: 'LOCAL_HANDOFF',
                    returnFormId: 'PLY-030',
                    handoffIdOrNull: option.handoffId,
                  }
                : {
                    ...option,
                    offerId: freshId(request.commandId),
                    returnMode: 'REMOTE_PLAYER',
                    returnFormId: 'APP-002',
                    handoffIdOrNull: null,
                  }
              : option;
          // A local handoff owns the combined checkpoint, but even a nested
          // OFFER must enforce the campaign's write fence before appending.
          const saveVersion =
            nested && option.kind === 'OFFER' && 'handoffId' in option
              ? undefined
              : prepareCampaignBoundary(db, a.campaignId);
          if (!saveVersion) assertReplicaWritable(db, a.campaignId);
          const receipt = appendLink(
            db,
            link,
            {
              commandId: request.commandId,
              expectedRevisions: s.vector(request.expectedRevisions),
              requestSha256: request.requestSha256,
              action,
            },
            freshId(request.commandId),
            readHostTime(),
          );
          if (saveVersion) saveVersion();
          else assertNoReplicaFailure(db, a.campaignId);
          return receipt;
        })
        .immediate();
    },
    openPanel: (requestId: string) =>
      navigate(requestId, null, { kind: 'OPEN' }, (a, _c, revision) => {
        const selected = a.selectedCampaignCharacterIdOrNull ?? null;
        if (
          selected !== null &&
          !db
            .prepare(
              'SELECT 1 FROM campaign_character_copy WHERE campaign_id=? AND campaign_character_id=?',
            )
            .get(a.campaignId, s.uuid(selected))
        )
          unavailable();
        return panel(selected, revision);
      }),
    openFinish: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'OPEN_FINISH' }, (_a, cursor, revision) => {
        if (cursor?.formId !== 'GM-002') unavailable();
        return { ...cursor, revision, dialog: 'CMP-013' };
      }),
    cancelFinish: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'CANCEL_FINISH' }, (_a, cursor) => {
        if (cursor?.formId !== 'GM-002' || cursor.dialog !== 'CMP-013') unavailable();
        return null;
      }),
    closePanel: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'CLOSE' }, (_a, cursor) => {
        if (cursor?.formId !== 'GM-002') unavailable();
        return null;
      }),
    beginImport: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'BEGIN' }, (a, cursor, revision) => {
        if (cursor?.formId !== 'GM-002') unavailable();
        const unsigned = {
          ...a,
          importId: freshId(requestId),
          ownerContext: 'GM_IMPORT_CANDIDATE',
          originFormId: 'GM-002',
          returnFormId: 'GM-002',
        } as const;
        const origin = {
          ...unsigned,
          signature: seal(db, a.ownerDeviceId, ORIGIN_PURPOSE, unsigned),
        };
        return { ...cursor, revision, formId: 'CHR-043', origin, receipt: null };
      }),
    returnToPanel: (requestId: string, importId: string, expectedRevision: number) =>
      navigate(
        requestId,
        expectedRevision,
        { kind: 'RETURN', importId },
        (_a, cursor, revision) => {
          if (!cursor?.origin || cursor.origin.importId !== importId) unavailable();
          return panel(cursor.selectedCampaignCharacterIdOrNull, revision);
        },
      ),
    hasSourceCollision: (id: string) =>
      db
        .transaction(() => {
          const a = authority();
          const state = history(a);
          return copyOrCandidateExists(db, a.campaignId, [s.text(id)], state.reserved);
        })
        .deferred(),
    listCandidates: (readName: (documentText: string) => string) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a);
          const before = s.changes(db);
          const result = commits(state, a)
            .filter((e) =>
              pending(state.links.get(e.cursor!.receipt!.candidateId) ?? unavailable()),
            )
            .map((event) => ({
              ...event.cursor!.receipt!,
              name: readName(documentOf(a, event)),
            }));
          if (s.changes(db) !== before) unavailable();
          return result;
        })
        .deferred(),
    committed: (commandId: string) => committedRecord(commandId),
    committedByImport: (importId: string, commandId: string) =>
      committedRecord(commandId, importId),
    readCommittedDocument: (importId: string) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a);
          if (state.cursor?.formId !== 'CHR-045' || state.cursor.receipt?.importId !== importId)
            unavailable();
          const event =
            commits(state, a).find((e) => e.cursor?.receipt?.importId === importId) ??
            unavailable();
          return documentOf(a, event);
        })
        .deferred(),
    commit: (
      request: GmImportCommit,
      validate: (text: string) => { sourceUuid: string; documentChecksum: string },
      expectedRevision: number,
      confirmedParentRevisions: RevisionVector = request.origin.revisions,
    ) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a),
            id = s.uuid(request.commandId);
          const operation: Extract<ImportOperation, { kind: 'COMMIT' }> = {
            kind: 'COMMIT',
            origin: request.origin,
            expectedRevisions: request.expectedRevisions,
            sourceUuid: s.text(request.sourceUuid),
            documentChecksum: s.hash(request.documentChecksum),
            fileSha256: s.sha(request.documentText),
          };
          const old = state.events.find(
            (e) =>
              e.requestId === id ||
              (e.operation.kind === 'COMMIT' &&
                e.operation.origin.importId === request.origin.importId),
          );
          if (old) {
            equal(subject(a), subject(old.authority));
            if (!s.same(old.operation, operation) || old.expectedRevision !== expectedRevision)
              throw new GmImportReplayConflict();
            rejectUsedAlias(db, old.requestId, id);
            if (documentOf(a, old) !== request.documentText) throw new GmImportReplayConflict();
            return old.cursor!.receipt!;
          }
          const c = state.cursor;
          if (c?.formId !== 'CHR-043' || c.revision !== expectedRevision || !c.origin)
            unavailable();
          equal(c.origin, request.origin);
          equal(a.revisions, confirmedParentRevisions);
          const expected = s.vector(request.expectedRevisions);
          if (
            expected.stateRevision !== a.revisions.stateRevision ||
            expected.actorVisibilityRevision !== a.revisions.actorVisibilityRevision ||
            expected.projectionRevision < a.revisions.projectionRevision
          )
            unavailable();
          s.assertUnused(db, id);
          const saveVersion = prepareCampaignBoundary(db, a.campaignId);
          const before = s.changes(db);
          const checked = validate(request.documentText);
          if (s.changes(db) !== before) unavailable();
          equal(checked.sourceUuid, operation.sourceUuid);
          equal(checked.documentChecksum, operation.documentChecksum);
          if (copyOrCandidateExists(db, a.campaignId, [request.sourceUuid], state.reserved))
            unavailable();
          const candidateId = freshId(id, request.sourceUuid);
          const receipt: GmImportReceipt = {
            candidateId,
            receiptId: freshId(id, candidateId, request.sourceUuid),
            commandId: id,
            importId: c.origin.importId,
            sourceUuid: request.sourceUuid,
            documentChecksum: request.documentChecksum,
            status: 'PENDING_OWNER_LINK',
          };
          const revision = s.increment(state.events.length);
          const cursor: GmImportCursor = { ...c, revision, formId: 'CHR-045', receipt };
          const event: Event = {
            committedAt: auditTime(readHostTime()),
            authority: a,
            requestId: id,
            revision,
            expectedRevision,
            operation,
            previousSha256: state.digest,
            cursor,
          };
          equal(authority(), a);
          append(event);
          db.prepare(
            'INSERT INTO gm_import_candidate(candidate_id,import_id,command_id,receipt_id,campaign_id,source_uuid,document_text) VALUES(?,?,?,?,?,?,?)',
          ).run(
            candidateId,
            receipt.importId,
            id,
            receipt.receiptId,
            a.campaignId,
            receipt.sourceUuid,
            request.documentText,
          );
          if (state.enabled)
            db.prepare(
              'INSERT INTO gm_import_link(candidate_id,campaign_id,reserved_source_uuid) VALUES(?,?,?)',
            ).run(candidateId, a.campaignId, receipt.sourceUuid);
          equal(authority(), a);
          equal(history(a).cursor, cursor);
          if (s.changes(db) !== before + (state.enabled ? 4 : 3)) unavailable();
          if (documentOf(a, event) !== request.documentText) unavailable();
          saveVersion?.();
          return receipt;
        })
        .immediate(),
  };
}
