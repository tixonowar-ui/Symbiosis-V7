import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { admissionCodecReaders as r } from '../shared/campaign-admission-codec.js';
import { campaignReadyReceiptValue } from '../shared/campaign-lobby.js';
import { assertReplicaParticipation } from '../persistence/campaign-replica-journal.js';
import {
  commitCampaignLobbyCommand,
  readCampaignLobbyCommand,
} from '../persistence/campaign-lobby.js';
import {
  type ImportRecipientAddress,
  type ImportIntent,
  type ImportPeerCurrent,
  type ImportAcknowledgement,
  type ImportRegistration,
  importRecipientAddressValue,
  importIntentValue,
  importPeerCurrentValue,
  importAcknowledgementValue,
  recipientHash,
  verifyImportedProposalDigest,
  invalidRecipient as fail,
} from '../shared/import-recipient.js';
import {
  readHostedCampaignCreationOrigin,
  type CampaignPrivateOwnerValidator,
} from '../persistence/campaign-creation.js';
import {
  readGmDeviceRequestQueue,
  type HostedNetworkPrincipal,
} from '../persistence/network-device-request.js';
import {
  readRegisteredRecipient,
  registerImportRecipient,
} from '../persistence/import-recipient.js';
import {
  decideImportOwner,
  readImportRecipient,
  readImportOwnerReceipt,
  isImportRecipientRetired,
} from '../persistence/gm-character-import.js';
import {
  admissionDecisionStorage,
  readCampaignAdmissionAvailability,
} from '../persistence/campaign-admission-decision.js';
import {
  prepareImportedAdmission,
  processImportedAdmission,
} from '../persistence/campaign-admission-import.js';
import type { DeviceAdmissionPeerRuntimeOptions } from './device-admission-peer-runtime.js';
import { createCampaignAdmissionRules } from './campaign-admission-service.js';
import type {
  CampaignNetworkExecutionChannel,
  CampaignNetworkExecutionLease,
} from './campaign-network-executor.js';
import {
  type CampaignPeerClientChannel,
  type CampaignPeerServerChannel,
  assertCampaignPeerRpcBodyFits,
} from './campaign-peer-channel.js';
import {
  createImportSealKey,
  createImportSeal,
  openImportSeal,
  IMPORT_SEAL_OVERHEAD,
} from './import-source-peer.js';
import { canonicalPostSaveJson as json, postSaveSha256 as sha } from './local-character-export.js';

type Db = Database.Database;
type ActiveRecipient = { registration: ImportRegistration; valid: () => void };
// Each hosted DB has its own live sockets. SQL proves the registration, the
// current SESSION lease proves liveness. Neither is sufficient on its own.
const live = new WeakMap<Db, Map<CampaignPeerServerChannel, ActiveRecipient>>();
export function listImportRecipients(db: Db, campaignId: string): ImportRecipientAddress[] {
  const available: ImportRecipientAddress[] = [];
  for (const entry of live.get(db)?.values() ?? []) {
    if (entry.registration.address.campaignId !== campaignId) continue;
    try {
      const { address } = entry.registration;
      entry.valid();
      if (!isImportRecipientRetired(db, address)) available.push({ ...address });
    } catch {
      /* A retired or unverifiable session is not an eligible destination. */
    }
  }
  return available;
}
export function assertImportRecipient(db: Db, address: ImportRecipientAddress): void {
  importRecipientAddressValue(address);
  if (listImportRecipients(db, address.campaignId).filter((a) => same(a, address)).length !== 1)
    fail();
}
interface Connection {
  channel: CampaignPeerServerChannel;
  handle: CampaignNetworkExecutionChannel;
}
interface Options<C extends Connection> extends DeviceAdmissionPeerRuntimeOptions {
  reserve: (bytes: number) => boolean;
  release: (bytes: number) => void;
  validateOwner: CampaignPrivateOwnerValidator;
  principal: (connection: C) => HostedNetworkPrincipal;
  source: (connection: C) => {
    principal: HostedNetworkPrincipal;
    campaign: { status: 'PAUSED' | 'HOSTING' };
  };
}
interface ImportLookup {
  binding: { technicalSessionId: string; receiptId: string; controllerSeat: string };
  registrationId: string | null;
  mode: 'READ' | 'APPLY' | 'RECOVER';
  intent: ImportIntent | null;
  knownDigest: string | null;
}
interface Begin extends ImportLookup {
  operation: 'IMPORT_PLAYER_BEGIN';
  nonce: string;
  publicKey: string;
}
interface ImportReply {
  current: ImportPeerCurrent | null;
  acknowledgement: ImportAcknowledgement | null;
}
interface Transfer {
  id: string;
  lease: CampaignNetworkExecutionLease;
  bytes: Buffer;
  next: number;
  drop: () => void;
  check: () => void;
}
function body(text: string) {
  const parsed: unknown = JSON.parse(text);
  if (
    json(parsed) !== text ||
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed)
  )
    fail();
  return parsed as Record<string, unknown>;
}
export function isImportRecipientRequest(text: string) {
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== 'object') return false;
  const op = (raw as Record<string, unknown>)['operation'];
  return op === 'IMPORT_PLAYER_KEY' || op === 'IMPORT_PLAYER_BEGIN' || op === 'IMPORT_PLAYER_CHUNK';
}
function beginValue(value: unknown): Begin {
  const o = r.exact(
    value,
    'operation nonce publicKey binding registrationId mode intent knownDigest',
    'begin',
  );
  if (o['operation'] !== 'IMPORT_PLAYER_BEGIN') fail();
  r.uuid(o['nonce'], 'nonce');
  r.text(o['publicKey'], 'publicKey');
  const binding = r.exact(o['binding'], 'technicalSessionId receiptId controllerSeat', 'session');
  for (const key of Object.keys(binding)) r.uuid(binding[key], key);
  const mode = r.oneOf(o['mode'], ['READ', 'APPLY', 'RECOVER'], 'mode');
  const intent = o['intent'] === null ? null : importIntentValue(o['intent']);
  if ((mode === 'READ') !== (intent === null)) fail();
  if (intent?.kind === 'REGISTER') {
    if (o['registrationId'] !== null) fail();
  } else r.uuid(o['registrationId'], 'registrationId');
  if (o['knownDigest'] !== null) {
    if (mode !== 'READ') fail();
    recipientHash(o['knownDigest']);
  }
  return r.validated(o);
}
function associated(channel: CampaignPeerClientChannel | CampaignPeerServerChannel, begin: Begin) {
  return json({
    domain: 'IMPORT_PLAYER_REPLY_V1',
    campaignId: channel.campaign.campaignId,
    host: channel.hostIdentity,
    device: channel.deviceIdentity,
    begin,
  });
}
function requestContext(
  channel: CampaignPeerClientChannel | CampaignPeerServerChannel,
  nonce: string,
  publicKey: string,
) {
  return json({
    domain: 'IMPORT_PLAYER_REQUEST_V1',
    campaignId: channel.campaign.campaignId,
    host: channel.hostIdentity,
    device: channel.deviceIdentity,
    nonce,
    publicKey,
  });
}
function requestFrame(nonce: string, bytes: Buffer) {
  return encoded({ operation: 'IMPORT_PLAYER_BEGIN', nonce, bytes: bytes.toString('base64') });
}
// The label and the Ready roster vary in length. Their exact recovery frame must fit
// the carrier before the local outbox becomes durable, including UTF-8 and AEAD.
export function assertImportIntentFits(intent: ImportIntent) {
  if (intent.kind !== 'REGISTER' && intent.kind !== 'READY') return;
  const nonce = randomUUID();
  const content = encoded({
    operation: 'IMPORT_PLAYER_BEGIN',
    nonce,
    publicKey: createImportSealKey().publicKey,
    binding: { technicalSessionId: nonce, receiptId: nonce, controllerSeat: nonce },
    mode: 'RECOVER',
    registrationId: intent.kind === 'REGISTER' ? null : nonce,
    knownDigest: null,
    intent,
  });
  requestFrame(nonce, Buffer.alloc(Buffer.byteLength(content) + IMPORT_SEAL_OVERHEAD));
}
function replyValue(value: unknown): ImportReply {
  const o = r.exact(value, 'current acknowledgement', 'reply');
  if (o['current'] !== null) importPeerCurrentValue(o['current']);
  if (o['acknowledgement'] !== null) importAcknowledgementValue(o['acknowledgement']);
  return r.validated(o);
}
function encoded(value: unknown) {
  const text = json(value);
  assertCampaignPeerRpcBodyFits(text);
  return text;
}

export function createImportRecipientPeer<C extends Connection>(d: Options<C>) {
  const { database: db, validateOwner: validate, executor, limits } = d;
  const active = live.get(db) ?? new Map<CampaignPeerServerChannel, ActiveRecipient>();
  live.set(db, active);
  const transfers = new Map<C, Transfer>();
  const keys = new WeakMap<C, { nonce: string; key: ReturnType<typeof createImportSealKey> }>();
  function close(c: C) {
    keys.delete(c);
    transfers.get(c)?.drop();
    active.delete(c.channel);
  }
  function execute(c: C, b: Begin, lease: CampaignNetworkExecutionLease): ImportReply {
    const { principal } = d.source(c);
    const { intent, binding } = b;
    const origin = readHostedCampaignCreationOrigin(db, principal.campaignId, validate);
    const scope = {
      campaignId: principal.campaignId,
      ownerDeviceId: principal.hostOwnerDeviceId,
      gmLocalContextId: origin.command.request.payload.gmLocalContextId,
    };
    const rules = createCampaignAdmissionRules(d.baseline, limits.maxWitnessBytes, d.npc).rules;
    const check = () => {
      executor.assertCurrent(lease);
      if (!same(d.source(c).principal, principal)) fail();
    };
    const requireFreeController = () => {
      check();
      if (d.source(c).campaign.status !== 'PAUSED') fail();
      const { controllers } = admissionDecisionStorage.readHistory(db, scope, validate, rules);
      let released: ReadonlySet<string> | undefined;
      for (const row of readGmDeviceRequestQueue(db, scope, validate).requests) {
        const request = row.submittedRequest;
        const lane = row.proof.laneProvenance;
        const seat =
          lane?.kind === 'SUBMITTED_BATCH'
            ? lane.localControllerSeatId
            : lane?.receipt.binding.localControllerSeatId;
        if (
          request.principal.peerIdentity.ownerDeviceId !== principal.peerIdentity.ownerDeviceId ||
          (request.technicalSessionId !== binding.technicalSessionId &&
            seat !== binding.controllerSeat)
        )
          continue;
        if (row.requestStatus !== 'PENDING' && row.requestStatus !== 'IN_REVIEW') continue;
        // A final GM rejection has no campaign checkpoint. Use the same verified
        // release evidence as a fresh device submission on this session.
        released ??= new Set(
          readCampaignAdmissionAvailability(db, scope, validate, rules).releasedRequestIds,
        );
        if (!released.has(request.requestId)) fail();
      }
      for (const controller of controllers.values()) {
        if (
          controller.deviceId === principal.peerIdentity.ownerDeviceId &&
          (controller.localControllerSeatId === binding.controllerSeat ||
            controller.inputLaneId === binding.controllerSeat)
        )
          fail();
      }
    };
    const available = () =>
      db.inTransaction ? requireFreeController() : db.transaction(requireFreeController).deferred();
    const registration =
      intent?.kind === 'REGISTER' && b.mode === 'APPLY'
        ? registerImportRecipient(db, principal, binding, validate, intent, available)
        : readRegisteredRecipient(db, principal, binding, validate);
    if (!registration) {
      if (intent?.kind === 'REGISTER' && b.mode === 'RECOVER')
        return { current: null, acknowledgement: null };
      return fail();
    }
    const { address } = registration;
    let acknowledgement: ImportAcknowledgement | null = null;
    if (intent?.kind === 'REGISTER') {
      if (
        registration.commandId !== intent.commandId ||
        registration.requestSha256 !== intent.requestSha256 ||
        address.label !== intent.label
      )
        fail();
      acknowledgement = { kind: 'REGISTER', registration };
    } else if (b.registrationId !== registration.receiptId) fail();
    active.set(c.channel, {
      registration,
      valid: () => {
        available();
        if (!same(readRegisteredRecipient(db, principal, binding, validate), registration)) fail();
      },
    });
    check();
    if (intent?.kind === 'CLAIM') {
      const decision = intent.decision;
      let receipt = readImportOwnerReceipt(
        db,
        address,
        decision.commandId,
        decision.requestSha256,
        b.mode === 'RECOVER',
      );
      // Re-read the complete signed decision even on replay. A caller-supplied digest
      // alone does not authenticate the authority revision or the original signature.
      if (receipt || b.mode === 'APPLY') {
        if (!receipt) available();
        receipt = decideImportOwner(db, address, decision, (preparedReceipt) =>
          prepareImportedAdmission(db, scope, preparedReceipt, validate, rules, randomUUID),
        );
      }
      if (receipt) {
        if (
          receipt.candidateId !== decision.candidateId ||
          receipt.offerId !== decision.offerId ||
          receipt.offerRevision !== decision.offerRevision ||
          receipt.decision !== decision.decision
        )
          fail();
        acknowledgement = { kind: 'CLAIM', receipt };
      }
    }
    const offerOrNull = readImportRecipient(db, address);
    const claim = offerOrNull?.receiptOrNull;
    if (offerOrNull && !claim) available();
    let admissionOrNull: ImportPeerCurrent['admissionOrNull'] = null;
    if (claim?.decision === 'CLAIM') {
      const result = processImportedAdmission(
        db,
        scope,
        validate,
        rules,
        address,
        claim,
        intent?.kind === 'DECIDE'
          ? {
              decision: intent.decision,
              requestSha256: intent.requestSha256,
              recovery: b.mode === 'RECOVER',
            }
          : null,
        available,
      );
      admissionOrNull = result.current;
      if (intent?.kind === 'DECIDE' && result.receiptOrNull)
        acknowledgement = { kind: 'DECIDE', receipt: result.receiptOrNull };
      if (intent?.kind === 'READY') {
        const lobby = admissionOrNull?.lobbyOrNull ?? fail();
        const { controller, admissionBatchId, campaignCharacterId } = lobby.selectedCopy;
        const authority = { kind: 'PLAYER', binding: controller } as const;
        const command = intent.decision;
        if (
          lobby.campaignId !== command.campaignId ||
          lobby.ownerDeviceId !== principal.peerIdentity.ownerDeviceId ||
          controller.deviceId !== address.controllingDeviceId ||
          controller.localControllerSeatId !== binding.controllerSeat ||
          controller.inputLaneId !== binding.controllerSeat ||
          campaignCharacterId !== claim.campaignCharacterId ||
          admissionBatchId !== claim.admissionBatchId
        )
          fail();
        const old = readCampaignLobbyCommand(db, scope, command.commandId, validate, rules);
        // A recovery probe may acknowledge this binding's exact historical event or
        // prove absence after session fencing. It must never apply a new Ready.
        if (old && same(old.event.authority, authority)) {
          if (!same(old.event.request, command)) fail();
          acknowledgement = {
            kind: 'READY',
            receipt: campaignReadyReceiptValue(old.event.receipt),
          };
        } else if (b.mode === 'APPLY') {
          if (
            old ||
            d.source(c).campaign.status !== 'PAUSED' ||
            lobby.campaignStarted ||
            intent.readinessRevision > lobby.readinessRevision ||
            !same(intent.includedCampaignCharacterIds, lobby.includedCampaignCharacterIds)
          )
            fail();
          const saved = commitCampaignLobbyCommand(
            db,
            scope,
            authority,
            command,
            {
              receiptId: randomUUID(),
              committedAt: new Date().toISOString(),
              sceneIdOrNull: null,
              checkpointIdOrNull: null,
            },
            validate,
            rules,
            () => {
              executor.assertCurrent(lease);
              if (!same(d.principal(c), principal)) fail();
            },
          );
          acknowledgement = { kind: 'READY', receipt: campaignReadyReceiptValue(saved.receipt) };
          admissionOrNull = processImportedAdmission(
            db,
            scope,
            validate,
            rules,
            address,
            claim,
            null,
            available,
          ).current;
        }
        if (
          acknowledgement?.kind === 'READY' &&
          (!same(
            acknowledgement.receipt.includedCampaignCharacterIds,
            intent.includedCampaignCharacterIds,
          ) ||
            acknowledgement.receipt.readinessRevision <= intent.readinessRevision)
        )
          fail();
      }
    } else if (intent?.kind === 'DECIDE' || intent?.kind === 'READY') fail();
    if (claim || (intent?.kind === 'CLAIM' && acknowledgement)) active.delete(c.channel);
    check();
    return replyValue({ current: { registration, offerOrNull, admissionOrNull }, acknowledgement });
  }
  function begin(c: C, b: Begin) {
    if (transfers.has(c)) fail();
    const lease = executor.bindScope(c.handle, {
      kind: 'SESSION',
      id: b.binding.technicalSessionId,
    });
    executor.assertCurrent(lease);
    // Reject malformed ephemeral public keys before accepting any mutation.
    const aad = associated(c.channel, b);
    createImportSeal(b.publicKey, aad, Buffer.alloc(0)).fill(0);
    const reply = execute(c, b, lease);
    if (b.knownDigest !== null && sha(json(reply.current)) === b.knownDigest)
      return encoded({
        operation: b.operation,
        nonce: b.nonce,
        outcome: 'UNCHANGED',
        digest: b.knownDigest,
      });
    const plaintext = Buffer.from(json(reply));
    let bytes: Buffer;
    try {
      if (plaintext.length > limits.maxSubmitBodyBytes) fail();
      bytes = createImportSeal(b.publicKey, aad, plaintext);
    } finally {
      plaintext.fill(0);
    }
    if (!d.reserve(bytes.length)) {
      bytes.fill(0);
      return fail();
    }
    const id = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release: (() => void) | undefined;
    const drop = () => {
      if (transfers.get(c)?.id !== id) return;
      transfers.delete(c);
      if (timer) clearTimeout(timer);
      release?.();
      bytes.fill(0);
      d.release(bytes.length);
    };
    const check = () => {
      executor.assertCurrent(lease);
      const { principal } = d.source(c);
      if (
        reply.current &&
        !same(
          readRegisteredRecipient(db, principal, b.binding, d.validateOwner),
          reply.current.registration,
        )
      )
        fail();
      // Re-read the signed target and GM authority until the last byte. An
      // intervening revocation may invalidate a pending offer or a private diff.
      if (
        reply.current?.offerOrNull &&
        !same(
          readImportRecipient(db, reply.current.registration.address),
          reply.current.offerOrNull,
        )
      )
        fail();
    };
    transfers.set(c, { id, bytes, lease, next: 0, check, drop });
    try {
      release = executor.trackTransfer(lease, id, drop, 'PUBLICATION');
      timer = setTimeout(drop, limits.timeoutMs);
      timer.unref();
      return encoded({
        operation: b.operation,
        nonce: b.nonce,
        outcome: 'MANIFEST',
        transferId: id,
        byteLength: bytes.length,
        bodySha256: sha(bytes),
        chunkBytes: limits.maxChunkBytes,
      });
    } catch {
      drop();
      return fail();
    }
  }
  async function respond(c: C, text: string) {
    const raw = body(text);
    if (raw['operation'] === 'IMPORT_PLAYER_KEY') {
      r.exact(raw, 'operation nonce', 'key');
      if (transfers.has(c) || keys.has(c)) fail();
      const nonce = r.uuid(raw['nonce'], 'nonce'),
        key = createImportSealKey();
      keys.set(c, { nonce, key });
      return encoded({ ...raw, publicKey: key.publicKey });
    }
    if (raw['operation'] === 'IMPORT_PLAYER_BEGIN') {
      const { nonce, key } = keys.get(c) ?? fail();
      keys.delete(c);
      r.exact(raw, 'operation nonce bytes', 'begin');
      const bytes = Buffer.from(r.text(raw['bytes'], 'bytes'), 'base64');
      if (raw['nonce'] !== nonce || bytes.toString('base64') !== raw['bytes']) fail();
      const plain = openImportSeal(
        key.privateKey,
        requestContext(c.channel, nonce, key.publicKey),
        bytes,
      );
      let b: Begin;
      try {
        const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
        b = beginValue(body(content));
        if (b.nonce !== nonce) fail();
        if (b.intent) assertImportIntentFits(b.intent);
      } finally {
        plain.fill(0);
      }
      return b.mode === 'READ' ? begin(c, b) : executor.run(c.handle, () => begin(c, b));
    }
    const o = r.exact(raw, 'operation transferId index', 'chunk');
    const t = transfers.get(c) ?? fail();
    if (
      o['operation'] !== 'IMPORT_PLAYER_CHUNK' ||
      o['transferId'] !== t.id ||
      o['index'] !== t.next
    )
      fail();
    t.check();
    const start = t.next * limits.maxChunkBytes;
    const chunk = t.bytes.subarray(start, start + limits.maxChunkBytes);
    const result = encoded({ ...o, bytes: chunk.toString('base64') });
    t.next++;
    if (start + chunk.length === t.bytes.length) t.drop();
    return result;
  }
  return { respond, close };
}

/** This runs only on the recipient installation, never in the browser or on the file supplier. */
export async function exchangeImport(
  db: Db,
  channel: CampaignPeerClientChannel,
  lookup: ImportLookup,
  limits: Pick<
    DeviceAdmissionPeerRuntimeOptions['limits'],
    'maxSubmitBodyBytes' | 'maxChunkBytes' | 'maxStagedBytes'
  >,
  check: () => void,
): Promise<ImportReply | 'UNCHANGED'> {
  const key = createImportSealKey();
  const begin = beginValue({
    ...lookup,
    operation: 'IMPORT_PLAYER_BEGIN',
    nonce: randomUUID(),
    publicKey: key.publicKey,
  });
  // Both requests can wait behind another RPC. Once BEGIN has been sent,
  // fetching the reply chunks only reconciles the outcome of that command.
  const send = (request: string) => {
    if (begin.mode !== 'APPLY') return channel.call(request);
    const beforeSend = () => assertReplicaParticipation(db, channel.campaign.campaignId);
    beforeSend();
    return channel.call(request, beforeSend);
  };
  check();
  const greeting = body(
    await send(encoded({ operation: 'IMPORT_PLAYER_KEY', nonce: begin.nonce })),
  );
  check();
  r.exact(greeting, 'operation nonce publicKey', 'key');
  if (greeting['operation'] !== 'IMPORT_PLAYER_KEY' || greeting['nonce'] !== begin.nonce) fail();
  const publicKey = r.text(greeting['publicKey'], 'publicKey');
  const payload = Buffer.from(json(begin));
  let sealed: Buffer;
  try {
    sealed = createImportSeal(publicKey, requestContext(channel, begin.nonce, publicKey), payload);
  } finally {
    payload.fill(0);
  }
  const manifest = body(await send(requestFrame(begin.nonce, sealed)));
  check();
  if (manifest['operation'] !== begin.operation || manifest['nonce'] !== begin.nonce) fail();
  if (manifest['outcome'] === 'UNCHANGED') {
    r.exact(manifest, 'operation nonce outcome digest', 'unchanged');
    if (lookup.mode !== 'READ' || !lookup.knownDigest || manifest['digest'] !== lookup.knownDigest)
      fail();
    return 'UNCHANGED';
  }
  r.exact(
    manifest,
    'operation nonce outcome transferId byteLength bodySha256 chunkBytes',
    'manifest',
  );
  const transferId = r.uuid(manifest['transferId'], 'transferId');
  const length = r.integer(manifest['byteLength'], 'byteLength', IMPORT_SEAL_OVERHEAD + 1);
  const chunkSize = r.integer(manifest['chunkBytes'], 'chunkBytes', 1);
  const digest = recipientHash(manifest['bodySha256']);
  if (
    manifest['outcome'] !== 'MANIFEST' ||
    length > limits.maxSubmitBodyBytes + IMPORT_SEAL_OVERHEAD ||
    length > limits.maxStagedBytes ||
    chunkSize !== limits.maxChunkBytes
  )
    fail();
  const envelope = Buffer.alloc(length);
  try {
    for (let offset = 0, index = 0; offset < length; offset += chunkSize, index++) {
      const chunk = body(
        await channel.call(encoded({ operation: 'IMPORT_PLAYER_CHUNK', transferId, index })),
      );
      check();
      r.exact(chunk, 'operation transferId index bytes', 'chunk');
      if (
        chunk['operation'] !== 'IMPORT_PLAYER_CHUNK' ||
        chunk['transferId'] !== transferId ||
        chunk['index'] !== index
      )
        fail();
      const part = Buffer.from(r.text(chunk['bytes'], 'bytes'), 'base64');
      if (
        part.length !== Math.min(chunkSize, length - offset) ||
        part.toString('base64') !== chunk['bytes']
      )
        fail();
      part.copy(envelope, offset);
      part.fill(0);
    }
    if (sha(envelope) !== digest) fail();
    const plain = openImportSeal(key.privateKey, associated(channel, begin), envelope);
    try {
      const text = plain.toString('utf8');
      if (!Buffer.from(text).equals(plain)) fail();
      const reply = replyValue(body(text));
      if (reply.current !== null) {
        verifyImportedProposalDigest(reply.current, (value) => sha(json(value)));
        const { registration } = reply.current;
        const { address } = registration;
        if (
          address.controllingDeviceId !== channel.deviceIdentity.ownerDeviceId ||
          address.campaignId !== channel.campaign.campaignId ||
          address.controllerSeat !== lookup.binding.controllerSeat ||
          address.technicalSessionId !== lookup.binding.technicalSessionId ||
          (lookup.registrationId !== null && lookup.registrationId !== registration.receiptId)
        )
          fail();
      } else if (
        lookup.mode !== 'RECOVER' ||
        lookup.intent?.kind !== 'REGISTER' ||
        reply.acknowledgement
      )
        fail();
      if (
        (lookup.mode === 'APPLY' && !reply.acknowledgement) ||
        (lookup.mode === 'READ' && reply.acknowledgement)
      )
        fail();
      return reply;
    } finally {
      plain.fill(0);
    }
  } finally {
    envelope.fill(0);
  }
}
