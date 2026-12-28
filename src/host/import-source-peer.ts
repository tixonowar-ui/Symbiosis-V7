import type Database from 'better-sqlite3';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import type {
  ImportSourcePreview,
  ImportSourceSelection,
  ImportSourceView,
} from '@shared/wire-v3-protocol.js';
import { importSourcePreviewValue } from '@shared/wire-v3-codec.js';
import type {
  CommandReceipt,
  RevisionVector,
  WorkflowCommandRequestMessage,
} from '@shared/wire-protocol.js';
import { readImportChallenge, acceptImportProof } from '../persistence/gm-character-import.js';
import { assertReplicaParticipation } from '../persistence/campaign-replica-journal.js';
import {
  appendArchiveSourceConsent,
  archiveSourceConsents,
} from '../persistence/archive-source-consent.js';
import { readHostLocalCharacterOwner } from '../persistence/host-local-seat.js';
import {
  confirmSourceConsent,
  insertSourceConsent,
  listSourceConsents,
  sourceConsent,
  sourcePin,
  type ImportSourceChallenge,
  type ImportSourceIdentity,
  type ImportSourceProof,
  type SourceConsentRow,
} from '../persistence/import-source.js';
import {
  readPostSaveCommandById,
  type PostSaveHead,
} from '../persistence/local-character-post-save.js';
import {
  assertCompatibleHostPins,
  readLocalNetworkHostPin,
  networkApplicationStorage,
} from '../persistence/network-local-application.js';
import type { HostedNetworkPrincipal } from '../persistence/network-device-request.js';
import {
  campaignPeerPublicIdentity,
  validateCampaignPeerPublicIdentity,
} from './campaign-peer-identity.js';
import {
  connectCampaignPeerChannel,
  type CampaignPeerServerChannel,
  type CampaignPeerClientChannel,
} from './campaign-peer-channel.js';
import { parseCampaignLanAddress } from './campaign-lan-address.js';
import { readManualCampaignLocator } from './network-local-peer.js';
import type { NetworkApplicationConfig } from './network-application-config.js';
import { loadNetworkInstallation } from './network-installation.js';
import {
  canonicalPostSaveJson as canonical,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { postSaveRevisions, type LocalPostSaveDependencies } from './local-character-post-save.js';
import type { ArchivedCharacterExportDependencies } from './local-character-archive-export.js';
import {
  importHostPeer,
  importPeer,
  prepareImportProof,
  requireSource,
  sameSourceValue,
  selectedSourceExport,
  signSource,
  sourceExportChoices,
  verifyImportProof,
  verifySource,
  verifySourceChallenge,
} from './import-source-proof.js';

// RFC 8410 X25519 SPKI, 96-bit GCM nonce and 128-bit tag (NIST SP 800-38D).
const SPKI_BYTES = 44,
  NONCE_BYTES = 12,
  TAG_BYTES = 16;
export const IMPORT_SEAL_OVERHEAD = SPKI_BYTES + NONCE_BYTES + TAG_BYTES;
export function createImportSealKey() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKey,
  };
}
function decoded(value: unknown, maximum: number) {
  requireSource(
    typeof value === 'string' && value.length > 0 && value.length <= Math.ceil(maximum / 3) * 4,
  );
  const bytes = Buffer.from(value, 'base64');
  requireSource(bytes.length <= maximum && bytes.toString('base64') === value);
  return bytes;
}
function aesKey(privateKey: KeyObject, der: Buffer, nonce: Buffer, context: string) {
  requireSource(der.length === SPKI_BYTES && privateKey.asymmetricKeyType === 'x25519');
  const publicKey = createPublicKey({ key: der, format: 'der', type: 'spki' });
  requireSource(
    publicKey.asymmetricKeyType === 'x25519' &&
      publicKey.export({ format: 'der', type: 'spki' }).equals(der),
  );
  const secret = diffieHellman({ publicKey, privateKey });
  try {
    requireSource(!secret.equals(Buffer.alloc(secret.length)));
    // Both applications authenticate the entire associated data. A digest keeps HKDF info
    // bounded even for a large admission decision with the full peer identities.
    const info = createHash('sha256').update('SYMBIOSIS_IMPORT_SEAL_V1\n').update(context).digest();
    return Buffer.from(hkdfSync('sha256', secret, nonce, info, 32));
  } finally {
    secret.fill(0);
  }
}

/** Peer RPC authenticates the exchange keys. Use fresh single-message keys independently of
 * the persistent Ed25519 signatures so proof verification also works after a restart. */
export function createImportSeal(publicKey: string, context: string, plaintext: Buffer): Buffer {
  const sender = createImportSealKey();
  const nonce = randomBytes(NONCE_BYTES);
  const key = aesKey(sender.privateKey, decoded(publicKey, SPKI_BYTES), nonce, context);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(context));
    return Buffer.concat([
      Buffer.from(sender.publicKey, 'base64'),
      nonce,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  } finally {
    key.fill(0);
  }
}
export function openImportSeal(privateKey: KeyObject, context: string, envelope: Buffer): Buffer {
  requireSource(envelope.length >= IMPORT_SEAL_OVERHEAD);
  const nonce = envelope.subarray(SPKI_BYTES, SPKI_BYTES + NONCE_BYTES);
  const key = aesKey(privateKey, envelope.subarray(0, SPKI_BYTES), nonce, context);
  let plain: Buffer | undefined;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(envelope.subarray(-TAG_BYTES));
    plain = cipher.update(envelope.subarray(SPKI_BYTES + NONCE_BYTES, -TAG_BYTES));
    return Buffer.concat([plain, cipher.final()]);
  } finally {
    key.fill(0);
    plain?.fill(0);
  }
}

type Rpc = { schemaVersion: 1; operation: 'IMPORT_SOURCE' } & (
  | { kind: 'READ'; candidateId: string; publicKey: string }
  | {
      kind: 'RECOVER';
      candidateId: string;
      challengeId: string;
      commandId: string;
      requestSha256: string;
    }
  | { kind: 'BEGIN'; candidateId: string; challengeId: string; commandId: string; bytes: number }
  | { kind: 'CHUNK'; transferId: string; index: number; chunk: string }
  | { kind: 'COMMIT'; transferId: string }
);
type Receipt = { commandId: string; receiptId: string };
type Transfer = {
  readonly id: string;
  readonly begin: Extract<Rpc, { kind: 'BEGIN' }>;
  readonly privateKey: KeyObject;
  readonly bytes: Buffer;
  readonly reserved: number;
  readonly timer: ReturnType<typeof setTimeout>;
  received: number;
  next: number;
};
const base = { schemaVersion: 1, operation: 'IMPORT_SOURCE' } as const;
function identifier(id: unknown): asserts id is string {
  requireSource(typeof id === 'string' && id.length > 0 && !id.includes('\0'));
}
function parse<T>(text: string): T {
  const value: unknown = JSON.parse(text);
  requireSource(canonical(value) === text);
  return value as T;
}
function unseal<T>(privateKey: KeyObject, context: string, envelope: Buffer) {
  const bytes = openImportSeal(privateKey, context, envelope);
  try {
    return parse<T>(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } finally {
    bytes.fill(0);
  }
}
function context(
  channel: CampaignPeerClientChannel | CampaignPeerServerChannel,
  request: Rpc,
  transferId: string | null,
) {
  return canonical({
    host: importPeer(channel.hostIdentity),
    source: importPeer(channel.deviceIdentity),
    campaignId: channel.campaign.campaignId,
    request,
    transferId,
  });
}
export function isImportSourcePeerRequest(body: string): boolean {
  return (JSON.parse(body) as { operation?: unknown } | null)?.operation === base.operation;
}
type Budgets = NetworkApplicationConfig['transfer'];
export function createImportSourcePeer(d: {
  readonly database: Database.Database;
  readonly baseline: LocalCharacterExportBaseline;
  readonly limits: Budgets;
  readonly reserve: (bytes: number) => boolean;
  readonly release: (bytes: number) => void;
}) {
  const stages = new Map<CampaignPeerServerChannel, Transfer>();
  function close(channel: CampaignPeerServerChannel) {
    const stage = stages.get(channel);
    if (!stage) return;
    stages.delete(channel);
    clearTimeout(stage.timer);
    stage.bytes.fill(0);
    d.release(stage.reserved);
  }
  function respond(
    channel: CampaignPeerServerChannel,
    principal: HostedNetworkPrincipal,
    body: string,
  ): string {
    try {
      const request = parse<Rpc>(body);
      const campaignId = principal.campaignId;
      requireSource(
        !channel.closed &&
          channel.campaign.campaignId === campaignId &&
          principal.hostOwnerDeviceId === channel.hostIdentity.ownerDeviceId,
      );
      sameSourceValue(channel.deviceIdentity, principal.peerIdentity);
      sameSourceValue(
        channel.hostIdentity,
        campaignPeerPublicIdentity(loadNetworkInstallation(d.database)),
      );
      const stage = stages.get(channel);
      if (request.kind === 'CHUNK' || request.kind === 'COMMIT') {
        requireSource(stage && stage.id === request.transferId);
        if (request.kind === 'CHUNK') {
          const { index, chunk } = request;
          sameSourceValue(request, {
            ...base,
            kind: request.kind,
            transferId: stage.id,
            index,
            chunk,
          });
          const bytes = decoded(chunk, d.limits.maxChunkBytes);
          requireSource(
            index === stage.next && bytes.length <= stage.bytes.length - stage.received,
          );
          bytes.copy(stage.bytes, stage.received);
          stage.next++;
          stage.received += bytes.length;
          return canonical({ next: stage.next, received: stage.received });
        }
        try {
          sameSourceValue(request, { ...base, kind: request.kind, transferId: stage.id });
          requireSource(stage.received === stage.bytes.length);
          const { candidateId, challengeId, commandId } = stage.begin;
          const proof = unseal<ImportSourceProof>(
            stage.privateKey,
            context(channel, stage.begin, stage.id),
            stage.bytes,
          );
          requireSource(proof.commandId === commandId && proof.challengeId === challengeId);
          sameSourceValue(proof.sourceIdentity, principal.peerIdentity);
          const { challenge, documentText } = readImportChallenge(
            d.database,
            campaignId,
            candidateId,
          );
          requireSource(
            challenge.challengeId === challengeId &&
              challenge.candidateId === candidateId &&
              challenge.campaignId === campaignId,
          );
          sameSourceValue(challenge.source, importPeer(principal.peerIdentity));
          const verify = () => {
            verifyImportProof(d.database, d.baseline, documentText, challenge, proof, d.limits);
          };
          const receipt = acceptImportProof(
            d.database,
            campaignId,
            candidateId,
            challenge,
            proof,
            verify,
          );
          requireSource(receipt.commandId === commandId);
          return canonical({ commandId, receiptId: receipt.receiptId });
        } finally {
          close(channel);
        }
      }
      requireSource(
        !stage &&
          (request.kind === 'BEGIN' || request.kind === 'READ' || request.kind === 'RECOVER'),
      );
      const { candidateId, kind } = request;
      identifier(candidateId);
      const state = readImportChallenge(d.database, campaignId, candidateId);
      const { challenge, accepting, acceptedCommandIdOrNull } = state;
      requireSource(challenge.candidateId === candidateId && challenge.campaignId === campaignId);
      sameSourceValue(challenge.host, importPeer(channel.hostIdentity));
      sameSourceValue(challenge.source, importPeer(channel.deviceIdentity));
      if (request.kind === 'READ') {
        const { publicKey } = request;
        requireSource(accepting);
        sameSourceValue(request, { ...base, candidateId, kind, publicKey });
        const data = createImportSeal(
          publicKey,
          context(channel, request, null),
          Buffer.from(canonical(challenge)),
        );
        return canonical({ sealed: data.toString('base64') });
      }
      const { commandId, challengeId } = request;
      identifier(commandId);
      requireSource(accepting || acceptedCommandIdOrNull === commandId);
      if (request.kind === 'RECOVER') {
        const requestSha256 = networkApplicationStorage.hash(request.requestSha256);
        sameSourceValue(request, {
          ...base,
          kind,
          candidateId,
          commandId,
          challengeId,
          requestSha256,
        });
        requireSource(challenge.challengeId === challengeId);
        const accepted = state.acceptedProofOrNull;
        if (!accepted) return canonical({ commandId, receiptId: null });
        requireSource(accepted.requestSha256 === requestSha256);
        sameSourceValue(accepted.proof.sourceIdentity, principal.peerIdentity);
        verifyImportProof(
          d.database,
          d.baseline,
          state.documentText,
          challenge,
          accepted.proof,
          d.limits,
        );
        return canonical({ commandId, receiptId: accepted.receiptId });
      }
      const { bytes } = request;
      sameSourceValue(request, { ...base, kind, candidateId, commandId, challengeId, bytes });
      requireSource(
        challenge.challengeId === challengeId &&
          Number.isSafeInteger(bytes) &&
          bytes > IMPORT_SEAL_OVERHEAD &&
          bytes <= d.limits.maxSubmitBodyBytes,
      );
      const id = randomUUID();
      const pair = createImportSealKey();
      // Budget the ciphertext, temporary plaintext and decoded JSON together.
      const reserved = bytes * 3;
      requireSource(d.reserve(reserved));
      try {
        stages.set(channel, {
          id,
          begin: request,
          bytes: Buffer.alloc(bytes),
          privateKey: pair.privateKey,
          reserved,
          next: 0,
          received: 0,
          timer: setTimeout(() => close(channel), d.limits.timeoutMs),
        });
      } catch {
        d.release(reserved);
        throw new Error('Transfer unavailable');
      }
      return canonical({ transferId: id, publicKey: pair.publicKey });
    } catch {
      close(channel);
      return canonical({ refused: true });
    }
  }
  return {
    respond,
    close,
    active: (channel: CampaignPeerServerChannel) => stages.has(channel),
    has: (campaignId: string) =>
      [...stages.keys()].some((c) => c.campaign.campaignId === campaignId),
  };
}

type PeerOptions = {
  readonly local: LocalPostSaveDependencies;
  readonly archive?: ArchivedCharacterExportDependencies;
  readonly consentPersisted?: () => void;
  readonly config: NetworkApplicationConfig;
  readonly active: () => PostSaveHead;
  readonly targetLocalOwnerId: string | null;
  readonly signal: AbortSignal;
};

function checkedPin(db: Database.Database, campaignId: string, identity?: ImportSourceIdentity) {
  const author = campaignPeerPublicIdentity(loadNetworkInstallation(db));
  const device = author.ownerDeviceId;
  const prior = readLocalNetworkHostPin(db, device, campaignId);
  let saved = sourcePin(db, device, campaignId);
  if (identity) {
    assertCompatibleHostPins(db, device, campaignId, identity);
    if (prior) sameSourceValue(prior.identity, identity);
    if (!saved) {
      const record = { device, campaignId, host: identity };
      saved = sourcePin(
        db,
        device,
        campaignId,
        canonical({ ...record, signature: signSource(db, 'PIN', record) }),
      );
    }
  }
  if (!saved) return prior?.identity;
  const { signature, ...record } = parse<{
    device: string;
    campaignId: string;
    host: ImportSourceIdentity;
    signature: string;
  }>(saved);
  const host = validateCampaignPeerPublicIdentity(record.host);
  sameSourceValue(record, { device, campaignId, host });
  verifySource(author, 'PIN', record, signature);
  if (prior) sameSourceValue(host, prior.identity);
  if (identity) sameSourceValue(host, identity);
  return host;
}

async function withSourceHost<T>(
  d: PeerOptions,
  selection: ImportSourceSelection,
  operation: (channel: CampaignPeerClientChannel) => Promise<T>,
): Promise<T> {
  const { database: db, baseline } = d.local;
  const target = parseCampaignLanAddress(selection.address);
  const campaignId =
    target.campaignId ??
    (await readManualCampaignLocator(target, d.config.channel.handshakeTimeoutMs, d.signal));
  activeSource(d);
  const pin = checkedPin(db, campaignId);
  const channel = await connectCampaignPeerChannel({
    campaignId,
    target,
    deviceMaterial: loadNetworkInstallation(db),
    hostTrust: pin ? { kind: 'PINNED', identity: pin } : { kind: 'FIRST_EXPLICIT_CONNECT' },
    limits: d.config.channel,
    signal: d.signal,
  });
  const abort = () => channel.close();
  d.signal.addEventListener('abort', abort, { once: true });
  try {
    activeSource(d);
    requireSource(
      !d.signal.aborted &&
        channel.campaign.campaignId === campaignId &&
        channel.hostIdentity.keyFingerprintSha256 === selection.hostFingerprint,
    );
    sameSourceValue(
      channel.deviceIdentity,
      campaignPeerPublicIdentity(loadNetworkInstallation(db)),
    );
    if (channel.deviceIdentity.ownerDeviceId === channel.hostIdentity.ownerDeviceId)
      sameSourceValue(channel.deviceIdentity, channel.hostIdentity);
    resolveStoredLocalCharacterExportBaseline(baseline, channel.campaign.baselineVersion);
    // APP-010 cannot fabricate a NET tab or OPEN. A first pin follows explicit fingerprint
    // entry and must be durable before the channel can carry even a challenge lookup.
    const host = db.transaction(() => checkedPin(db, campaignId, channel.hostIdentity)).immediate();
    requireSource(host);
    if (channel.needsHostPin) channel.confirmHostPin(host);
    return await operation(channel);
  } finally {
    d.signal.removeEventListener('abort', abort);
    channel.close();
  }
}
async function requestChallenge(
  d: PeerOptions,
  channel: CampaignPeerClientChannel,
  selection: ImportSourceSelection,
) {
  const pair = createImportSealKey();
  const request: Rpc = {
    ...base,
    kind: 'READ',
    candidateId: selection.candidateId,
    publicKey: pair.publicKey,
  };
  const reply = parse<{ sealed: string } | { refused: true }>(
    await channel.call(canonical(request)),
  );
  if ('refused' in reply) {
    sameSourceValue(reply, { refused: true });
    return null;
  }
  sameSourceValue(reply, { sealed: reply.sealed });
  const challenge = unseal<ImportSourceChallenge>(
    pair.privateKey,
    context(channel, request, null),
    decoded(reply.sealed, d.config.transfer.maxSubmitBodyBytes),
  );
  const selected = selectedSourceExport(
    d.local,
    activeSource(d),
    selection.exportCommandId,
    d.archive,
  );
  requireSource(
    selected.exportReceiptId === selection.exportReceiptId &&
      challenge.campaignId === channel.campaign.campaignId &&
      challenge.candidateId === selection.candidateId,
  );
  verifySourceChallenge(
    channel.hostIdentity,
    channel.deviceIdentity,
    selected.documentText,
    challenge,
  );
  return challenge;
}

function sourcePreview(
  s: ImportSourceSelection,
  challenge: ImportSourceChallenge,
): ImportSourcePreview {
  return {
    address: s.address,
    hostFingerprint: challenge.host.keyFingerprintSha256,
    candidateId: challenge.candidateId,
    exportCommandId: s.exportCommandId,
    exportReceiptId: s.exportReceiptId,
    campaignId: challenge.campaignId,
    hostDeviceId: challenge.host.ownerDeviceId,
    challengeId: challenge.challengeId,
    challengeSignature: challenge.signatureBase64,
  };
}

type Consent = {
  readonly request: WorkflowCommandRequestMessage;
  readonly challenge: ImportSourceChallenge;
  readonly proof: ImportSourceProof;
  readonly localOwner: string | null;
};
function sourceRequest(d: PeerOptions, request: WorkflowCommandRequestMessage) {
  requireSource(
    request.role === (d.archive ? 'gm' : 'player') &&
      request.workflowCommandId === 'UI-CMD-IMPORT-SOURCE-PROVE',
  );
  const preview = importSourcePreviewValue(request.payload['preview']);
  const postSaveScopeId = request.payload['postSaveScopeId'];
  identifier(postSaveScopeId);
  sameSourceValue(request.payload, { postSaveScopeId, preview, confirmed: true });
  return {
    preview,
    postSaveScopeId,
    commandId: request.commandId,
    expectedRevisions: request.expectedRevisions,
  };
}
function receiptFor(
  d: PeerOptions,
  request: WorkflowCommandRequestMessage,
  receiptId: string,
): CommandReceipt {
  const { preview, commandId, expectedRevisions, postSaveScopeId } = sourceRequest(d, request);
  return {
    receiptId,
    commandId,
    revisions: expectedRevisions,
    result: {
      stage: 'IMPORT_SOURCE_CONFIRMED',
      postSaveScopeId,
      challengeId: preview.challengeId,
      exportReceiptId: preview.exportReceiptId,
    },
  };
}

function activeSource(d: PeerOptions) {
  const head = d.active();
  const { ownerDeviceId, entityId, entityKind, ownerContext, sourceBinding } = head.scope;
  if (d.archive) {
    const authority = d.archive.readAuthority();
    requireSource(
      d.archive.database === d.local.database &&
        d.archive.finished &&
        d.targetLocalOwnerId === null &&
        entityKind === 'COMPLETED_CAMPAIGN_COPY' &&
        ownerContext === 'GM_ARCHIVE_EXPORT' &&
        head.presentation['formId'] === 'APP-010' &&
        d.archive.finished.archiveId === sourceBinding['archiveId'] &&
        authority?.campaignCharacterId === entityId &&
        authority.campaignId === sourceBinding['campaignId'] &&
        authority.masterAuthorityRevision === sourceBinding['masterAuthorityRevision'],
    );
    return head;
  }
  requireSource(
    entityKind === 'LOCAL_FINAL' &&
      ownerContext === 'PLAYER_LOCAL' &&
      readHostLocalCharacterOwner(d.local.database, ownerDeviceId, entityId) ===
        d.targetLocalOwnerId,
  );
  return head;
}

function storedConsent(d: PeerOptions, head: PostSaveHead, commandId: string) {
  const db = d.local.database;
  return d.archive
    ? archiveSourceConsents(db, head).find((row) => row.command_id === commandId)
    : sourceConsent(db, commandId);
}

/** Binding a previously unassigned FINAL changes who may approve a new transfer.
 * The existing consent and its receipt retain the owner who signed them. */
function verifyStoredConsent(d: PeerOptions, head: PostSaveHead, row: SourceConsentRow) {
  const db = d.local.database;
  const identity = campaignPeerPublicIdentity(loadNetworkInstallation(db));
  const { signature, ...record } = parse<Consent & { signature: string }>(row.consent_json);
  verifySource(identity, 'CONSENT', record, signature);
  const { request, challenge, proof, localOwner } = record;
  const info = sourceRequest(d, request);
  if (localOwner !== null) networkApplicationStorage.uuid(localOwner);
  requireSource(
    challenge.sourceKind === head.scope.entityKind &&
      row.source_uuid === head.scope.entityId &&
      row.device_id === identity.ownerDeviceId &&
      row.campaign_id === challenge.campaignId &&
      row.challenge_id === challenge.challengeId &&
      row.command_id === info.commandId &&
      proof.commandId !== info.commandId &&
      row.export_command_id === proof.exportCommandId &&
      proof.exportCommandId === info.preview.exportCommandId &&
      proof.exportReceiptId === info.preview.exportReceiptId,
  );
  sameSourceValue(info.preview, sourcePreview(info.preview, challenge));
  sameSourceValue(proof.sourceIdentity, identity);
  const host = checkedPin(db, challenge.campaignId);
  requireSource(host);
  sameSourceValue(importPeer(host), challenge.host);
  if (d.archive) {
    // A previous receipt proves delivery, not continued authority over the archive.
    requireSource(localOwner === null && info.postSaveScopeId === head.scope.scopeId);
    sameSourceValue(info.expectedRevisions, postSaveRevisions(head));
    sameSourceValue(
      proof,
      prepareImportProof(
        d.local,
        head,
        null,
        proof.exportCommandId,
        proof.exportReceiptId,
        host,
        challenge,
        proof.commandId,
        d.config.transfer,
        d.archive,
      ),
    );
  }
  if (row.result_json === null) return { record, info, receipt: null };
  const result = parse<{ receipt: CommandReceipt; signature: string }>(row.result_json);
  const receipt = receiptFor(d, request, result.receipt.receiptId);
  identifier(receipt.receiptId);
  sameSourceValue(receipt, result.receipt);
  verifySource(
    identity,
    'RECEIPT',
    { receipt, challenge, proofCommandId: proof.commandId },
    result.signature,
  );
  return { record, info, receipt };
}

function readConsent(d: PeerOptions, head: PostSaveHead, row: SourceConsentRow) {
  const saved = verifyStoredConsent(d, head, row);
  requireSource(saved.record.localOwner === d.targetLocalOwnerId);
  return saved;
}

/** A duplicate command ID alone must not disclose whether an outbox entry exists. */
export function pendingImportSourceRequest(
  d: PeerOptions,
  request: WorkflowCommandRequestMessage,
): boolean {
  try {
    const active = activeSource(d);
    const pending = storedConsent(d, active, request.commandId);
    if (!pending || pending.result_json !== null) return false;
    const saved = readConsent(d, active, pending);
    sameSourceValue(request, saved.record.request);
    return true;
  } catch {
    return false;
  }
}

export async function readImportSource(
  d: PeerOptions,
  scopeId: string,
  revisions: RevisionVector,
  selection: ImportSourceSelection | null,
): Promise<ImportSourceView> {
  const check = () => {
    const head = activeSource(d);
    requireSource(scopeId === head.scope.scopeId);
    sameSourceValue(revisions, postSaveRevisions(head));
    return head;
  };
  if (selection) {
    const selected = selectedSourceExport(d.local, check(), selection.exportCommandId, d.archive);
    requireSource(selected.exportReceiptId === selection.exportReceiptId);
  }
  const preview = selection
    ? await withSourceHost(d, selection, async (channel) => {
        const challenge = await requestChallenge(d, channel, selection);
        requireSource(challenge);
        return sourcePreview(selection, challenge);
      })
    : null;
  const db = d.local.database;
  return db
    .transaction(() => {
      const active = check();
      const source = importHostPeer(db);
      const exports = sourceExportChoices(d.local, active, d.archive);
      const rows = d.archive
        ? archiveSourceConsents(db, active)
        : listSourceConsents(db, source.ownerDeviceId, active.scope.entityId);
      const confirmations = rows.flatMap((row) => {
        const { record, info, receipt } = verifyStoredConsent(d, active, row);
        if (record.localOwner !== d.targetLocalOwnerId) return [];
        return [{ ...info, receiptId: receipt?.receiptId ?? null }];
      });
      return {
        sourceDeviceId: source.ownerDeviceId,
        sourceFingerprint: source.keyFingerprintSha256,
        exports,
        confirmations,
        preview,
      };
    })
    .deferred();
}

// A lost reply must be recoverable even when this sender can no longer submit a proof.
// Only an explicit absence permits the caller to consider resuming the transfer.
async function recover(d: PeerOptions, channel: CampaignPeerClientChannel, consent: Consent) {
  const { challenge, proof } = consent;
  const request: Rpc = {
    ...base,
    kind: 'RECOVER',
    candidateId: challenge.candidateId,
    challengeId: challenge.challengeId,
    commandId: proof.commandId,
    requestSha256: networkApplicationStorage.sha(canonical({ challenge, proof })),
  };
  const result = parse<{ commandId: string; receiptId: string | null }>(
    await channel.call(canonical(request)),
  );
  sameSourceValue(result, { commandId: proof.commandId, receiptId: result.receiptId });
  if (result.receiptId === null) return null;
  identifier(result.receiptId);
  return receiptFor(d, consent.request, result.receiptId);
}

async function transfer(d: PeerOptions, channel: CampaignPeerClientChannel, consent: Consent) {
  const { proof, challenge } = consent;
  const { candidateId, challengeId } = challenge;
  const check = () => assertReplicaParticipation(d.local.database, challenge.campaignId);
  check();
  const bytes = Buffer.from(canonical(proof));
  let sealed: Buffer | undefined;
  try {
    const begin: Rpc = {
      ...base,
      kind: 'BEGIN',
      candidateId,
      challengeId,
      commandId: proof.commandId,
      bytes: bytes.length + IMPORT_SEAL_OVERHEAD,
    };
    requireSource(begin.bytes <= d.config.transfer.maxSubmitBodyBytes);
    const start = parse<{ transferId: string; publicKey: string }>(
      await channel.call(canonical(begin), check),
    );
    const { transferId, publicKey } = start;
    identifier(transferId);
    sameSourceValue(start, { transferId, publicKey });
    const validate = () => {
      const active = activeSource(d);
      requireSource(
        active.scope.entityId === challenge.descriptor.sourceUuid &&
          !d.signal.aborted &&
          !channel.closed,
      );
      sameSourceValue(
        channel.deviceIdentity,
        campaignPeerPublicIdentity(loadNetworkInstallation(d.local.database)),
      );
      sameSourceValue(channel.hostIdentity, checkedPin(d.local.database, challenge.campaignId));
      if (d.archive) {
        const saved = storedConsent(d, active, consent.request.commandId);
        requireSource(saved);
        sameSourceValue(readConsent(d, active, saved).record, consent);
      }
    };
    validate();
    sealed = createImportSeal(publicKey, context(channel, begin, transferId), bytes);
    let next = 0;
    for (let offset = 0; offset < sealed.length;) {
      const chunk = sealed.subarray(offset, offset + d.config.transfer.maxChunkBytes);
      const ack = parse<unknown>(
        await channel.call(
          canonical({
            ...base,
            kind: 'CHUNK',
            transferId,
            index: next,
            chunk: chunk.toString('base64'),
          }),
          check,
        ),
      );
      offset += chunk.length;
      next++;
      sameSourceValue(ack, { received: offset, next });
    }
    validate();
    const result = parse<Receipt>(
      await channel.call(canonical({ ...base, kind: 'COMMIT', transferId }), check),
    );
    identifier(result.receiptId);
    sameSourceValue(result, { commandId: proof.commandId, receiptId: result.receiptId });
    return receiptFor(d, consent.request, result.receiptId);
  } finally {
    bytes.fill(0);
    sealed?.fill(0);
  }
}

/** The durable outbox contains only an already authorised proof. A failed transfer never
 * creates new authority and a retry cannot switch to another host, file or command body. */
export async function sendImportSource(d: PeerOptions, request: WorkflowCommandRequestMessage) {
  const { preview, commandId, postSaveScopeId, expectedRevisions } = sourceRequest(d, request);
  const db = d.local.database;
  const read = (checkNew = true) => {
    const active = activeSource(d);
    const previous = storedConsent(d, active, commandId);
    if (previous) {
      const saved = readConsent(d, active, previous);
      sameSourceValue(request, saved.record.request);
      return saved;
    }
    if (!checkNew) return null;
    requireSource(
      active.scope.scopeId === postSaveScopeId &&
        readPostSaveCommandById(db, commandId, active.scope.ownerDeviceId) === null,
    );
    sameSourceValue(postSaveRevisions(active), expectedRevisions);
    networkApplicationStorage.assertUnused(db, networkApplicationStorage.uuid(commandId));
    const source = selectedSourceExport(d.local, active, preview.exportCommandId, d.archive);
    requireSource(source.exportReceiptId === preview.exportReceiptId);
    return null;
  };
  const existing = read();
  if (existing) d.consentPersisted?.();
  if (existing?.receipt) return { replayed: true, receipt: existing.receipt };
  requireSource(
    checkedPin(db, preview.campaignId)?.keyFingerprintSha256 === preview.hostFingerprint,
  );
  let awaitingHost = true;
  return withSourceHost(d, preview, async (channel) => {
    awaitingHost = false;
    requireSource(
      channel.campaign.campaignId === preview.campaignId &&
        channel.hostIdentity.ownerDeviceId === preview.hostDeviceId,
    );
    // Another tab may have committed the exact command while this channel
    // was connecting. The host then stops issuing READ challenges.
    const connected = read(false);
    if (existing) requireSource(connected);
    if (connected?.receipt) {
      if (!existing) d.consentPersisted?.();
      return { replayed: true, receipt: connected.receipt };
    }
    awaitingHost = !connected;
    const advertised = connected?.record.challenge ?? (await requestChallenge(d, channel, preview));
    awaitingHost = false;
    const recoveryOnly = advertised === null;
    // A refused READ establishes nothing. Only a verified, independently
    // saved consent can still authorize a lookup, never a new proof here.
    const challenge = advertised ?? read(false)?.record.challenge;
    requireSource(challenge);
    sameSourceValue(preview, sourcePreview(preview, challenge));
    const { consent, replayed } = db
      .transaction(() => {
        const previous = read();
        if (connected || recoveryOnly) requireSource(previous);
        if (!previous) assertReplicaParticipation(db, challenge.campaignId);
        // Sharing a database with the receiving host must not alias an author consent
        // and the host's acceptance. Pin both command IDs in the signed outbox before BEGIN.
        const proofCommandId = previous?.record.proof.commandId ?? randomUUID();
        requireSource(proofCommandId !== commandId);
        const head = activeSource(d);
        const proof = prepareImportProof(
          d.local,
          head,
          d.targetLocalOwnerId,
          preview.exportCommandId,
          preview.exportReceiptId,
          channel.hostIdentity,
          challenge,
          proofCommandId,
          d.config.transfer,
          d.archive,
        );
        const record = { request, challenge, proof, localOwner: d.targetLocalOwnerId };
        if (previous) sameSourceValue(record, previous.record);
        else {
          requireSource(
            Buffer.byteLength(canonical(proof)) + IMPORT_SEAL_OVERHEAD <=
              d.config.transfer.maxSubmitBodyBytes,
          );
          const row = {
            command_id: commandId,
            device_id: proof.sourceIdentity.ownerDeviceId,
            campaign_id: challenge.campaignId,
            source_uuid: challenge.descriptor.sourceUuid,
            challenge_id: challenge.challengeId,
            export_command_id: preview.exportCommandId,
            consent_json: canonical({ ...record, signature: signSource(db, 'CONSENT', record) }),
          };
          if (d.archive) appendArchiveSourceConsent(db, head, { ...row, result_json: null });
          else insertSourceConsent(db, row);
        }
        const saved = read();
        requireSource(saved);
        sameSourceValue(record, saved.record);
        // Reading the source or checking its archive authority can independently
        // invalidate this new consent even when SQLite reports no other changes.
        if (!previous) assertReplicaParticipation(db, challenge.campaignId);
        // Another tab can commit this consent while the challenge is in flight.
        // Recover its reply before attempting a new transfer, even under a local veto.
        return { consent: saved, replayed: previous !== null };
      })
      .immediate();
    d.consentPersisted?.();
    if (consent.receipt) return { replayed: true, receipt: consent.receipt };
    const recovered = replayed ? await recover(d, channel, consent.record) : null;
    if (recoveryOnly) requireSource(recovered);
    const receipt = recovered ?? (await transfer(d, channel, consent.record));
    return db
      .transaction(() => {
        const head = activeSource(d);
        const previous = storedConsent(d, head, commandId);
        requireSource(previous);
        const current = readConsent(d, head, previous);
        sameSourceValue(consent.record, current.record);
        if (!current.receipt) {
          const signature = signSource(db, 'RECEIPT', {
            receipt,
            challenge,
            proofCommandId: consent.record.proof.commandId,
          });
          const result = canonical({ receipt, signature });
          if (d.archive) appendArchiveSourceConsent(db, head, { ...previous, result_json: result });
          else confirmSourceConsent(db, commandId, previous.consent_json, result);
        }
        sameSourceValue(read()?.receipt, receipt);
        return { replayed, receipt };
      })
      .immediate();
  }).catch((error: unknown) => {
    // If connecting or receiving READ failed, a concurrent completion is still
    // replayable by the same checks as at entry. Never infer success from
    // the command ID or a pending outbox entry.
    if (awaitingHost && !d.signal.aborted) {
      const completed = read(false);
      if (completed?.receipt) {
        if (!existing) d.consentPersisted?.();
        return { replayed: true, receipt: completed.receipt };
      }
    }
    throw error;
  });
}
