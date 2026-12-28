import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { admissionCodecReaders as r } from '../shared/campaign-admission-codec.js';
import {
  assertCampaignPeerRpcBodyFits,
  CAMPAIGN_PEER_CHANNEL_MAX_BYTES,
  type CampaignPeerClientChannel,
  type CampaignPeerServerChannel,
} from './campaign-peer-channel.js';
import {
  createImportSeal,
  createImportSealKey,
  IMPORT_SEAL_OVERHEAD,
  openImportSeal,
} from './import-source-peer.js';
import { canonicalPostSaveJson as json, postSaveSha256 as sha } from './local-character-export.js';
import type { NetworkApplicationConfig } from './network-application-config.js';

type Limits = Pick<
  NetworkApplicationConfig['transfer'],
  'maxChunkBytes' | 'maxStagedBytes' | 'timeoutMs'
>;
type Check = () => void;
type Channel = CampaignPeerClientChannel | CampaignPeerServerChannel;
type Connection = { readonly channel: CampaignPeerServerChannel };
type Keys = ReturnType<typeof createImportSealKey>;
type Result = { readonly reply: string; readonly stillCurrent: Check };

const OPERATION = 'REPLICA_TRANSFER';
const DOMAIN = 'REPLICA-TRANSFER/v1';

function unavailable(): never {
  // Callers can log a transport failure. They must never get the offending input or callback cause.
  throw new Error('Replica transfer unavailable');
}

function requireCurrent(check: Check) {
  const result: unknown = check();
  if (types.isPromise(result)) void result.catch(() => undefined);
  if (result !== undefined) unavailable();
}

// A timer cannot interrupt synchronous validation or a handler running in the same turn.
function remaining(deadline: number) {
  const ms = Math.ceil(deadline - performance.now());
  if (!(ms > 0)) unavailable();
  return ms;
}

function chunkLimit(limits: Limits) {
  for (const n of [limits.maxChunkBytes, limits.maxStagedBytes, limits.timeoutMs])
    if (!Number.isSafeInteger(n) || n <= 0) unavailable();
  // Node's maximum timer delay. Reserve half the outer frame for Base64, seal,
  // escaped JSON and transcript. Preflight every actual encoded RPC as well.
  if (limits.timeoutMs > 2_147_483_647) unavailable();
  return Math.min(limits.maxChunkBytes, Math.floor(CAMPAIGN_PEER_CHANNEL_MAX_BYTES / 2));
}

function parse(text: string): unknown {
  const value: unknown = JSON.parse(text);
  if (json(value) !== text) unavailable();
  return value;
}

function verifySize(value: unknown, limits: Limits) {
  const size = r.integer(value, 'byteLength', 1);
  if (size > limits.maxStagedBytes) unavailable();
  return size;
}

function packet(text: string, limits: Limits) {
  const length = verifySize(Buffer.byteLength(text, 'utf8'), limits);
  parse(text);
  return { length, digest: sha(text) };
}

function recoverPacket(bytes: Buffer, digest: string) {
  if (sha(bytes) !== digest) unavailable();
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  parse(text);
  return text;
}

function frame(id: string, step: string, fields: Record<string, unknown> = {}) {
  const text = json({ operation: OPERATION, id, step, ...fields });
  assertCampaignPeerRpcBodyFits(text);
  return text;
}

function decode(text: string, id: string, step: string, fields = '') {
  const value = r.exact(parse(text), ('operation id step ' + fields).trim(), 'transfer');
  if (value['operation'] !== OPERATION || value['id'] !== id || value['step'] !== step)
    unavailable();
  return value;
}

export function isReplicaPeerTransferRequest(text: string): boolean {
  const value: unknown = JSON.parse(text);
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as Record<string, unknown>)['operation'] === OPERATION
  );
}

// The existing signed v3 channel authenticates both ephemeral keys. Bind each
// seal to the full exchange too, including direction and exact fragment index.
function session(channel: Channel, id: string, clientKey: string, serverKey: string) {
  if (
    channel.closed ||
    channel.deviceIdentity.ownerDeviceId === channel.hostIdentity.ownerDeviceId ||
    channel.deviceIdentity.keyFingerprintSha256 === channel.hostIdentity.keyFingerprintSha256 ||
    clientKey === serverKey
  )
    unavailable();
  return sha(
    json({
      domain: DOMAIN,
      id,
      campaignId: channel.campaign.campaignId,
      host: channel.hostIdentity,
      device: channel.deviceIdentity,
      clientKey,
      serverKey,
    }),
  );
}

function context(sessionHash: string, purpose: string, index: number | null = null) {
  return json({ domain: DOMAIN, sessionHash, purpose, index });
}

function sealMeta(key: string, aad: string, data: unknown) {
  const bytes = Buffer.from(json(data));
  try {
    return createImportSeal(key, aad, bytes).toString('base64');
  } finally {
    bytes.fill(0);
  }
}

function openBytes(key: Keys, aad: string, raw: unknown, expected?: number) {
  const text = r.text(raw, 'seal');
  const bytes = Buffer.from(text, 'base64');
  if (
    bytes.toString('base64') !== text ||
    (expected !== undefined && bytes.length !== expected + IMPORT_SEAL_OVERHEAD)
  )
    unavailable();
  return openImportSeal(key.privateKey, aad, bytes);
}

function openMeta(keys: Keys, aad: string, raw: unknown, fields: string) {
  const plain = openBytes(keys, aad, raw);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
    return r.exact(parse(text), fields, 'metadata');
  } finally {
    plain.fill(0);
  }
}

function receive(
  target: Buffer,
  offset: number,
  size: number,
  key: Keys,
  aad: string,
  raw: unknown,
) {
  const length = Math.min(size, target.length - offset);
  if (length <= 0) unavailable();
  const bytes = openBytes(key, aad, raw, length);
  try {
    if (bytes.length !== length || bytes.copy(target, offset) !== length) unavailable();
  } finally {
    bytes.fill(0);
  }
}

interface Stage {
  readonly channel: CampaignPeerServerChannel;
  readonly id: string;
  readonly clientKey: string;
  readonly keys: Keys;
  readonly sessionHash: string;
  readonly challenge: string;
  readonly valid: Check;
  readonly deadline: number;
  readonly timer: ReturnType<typeof setTimeout>;
  state: 'KEY' | 'PUT' | 'BUSY' | 'GET';
  next: number;
  digest: string;
  size: number;
  bytes: Buffer | null;
  replyCurrent: Check | null;
}

export function createReplicaPeerTransfer<C extends Connection>(d: {
  readonly limits: Limits;
  readonly reserve: (bytes: number) => boolean;
  readonly release: (bytes: number) => void;
  readonly authorize: (c: C) => Check;
  readonly exchange: (c: C, request: string, stillCurrent: Check) => Result | Promise<Result>;
}) {
  const maximum = chunkLimit(d.limits);
  const { timeoutMs } = d.limits;
  const stages = new Map<C, Stage>();

  function release(stage: Stage) {
    const bytes = stage.bytes;
    if (!bytes) return;
    stage.bytes = null;
    bytes.fill(0);
    d.release(bytes.length);
  }

  function retire(c: C, stage: Stage) {
    // A previous PUT can settle after a new KEY on the same connection.
    if (stages.get(c) === stage) stages.delete(c);
    clearTimeout(stage.timer);
    release(stage);
  }

  function close(c: C) {
    const stage = stages.get(c);
    if (stage) retire(c, stage);
  }

  function allocate(stage: Stage, length: number, text?: string) {
    remaining(stage.deadline);
    if (stage.bytes || !d.reserve(length)) unavailable();
    try {
      remaining(stage.deadline);
      stage.bytes = text === undefined ? Buffer.alloc(length) : Buffer.from(text);
    } catch {
      d.release(length);
      unavailable();
    }
  }

  function checkStage(c: C, stage: Stage) {
    remaining(stage.deadline);
    if (c.channel !== stage.channel || stage.channel.closed || stages.get(c) !== stage)
      unavailable();
  }

  // The handler may return this check as its reply guard or call it from a wrapper.
  function checkRequest(c: C, stage: Stage) {
    checkStage(c, stage);
    requireCurrent(stage.valid);
    checkStage(c, stage);
  }

  function check(c: C, stage: Stage) {
    checkRequest(c, stage);
    if (stage.replyCurrent) {
      requireCurrent(stage.replyCurrent);
      checkStage(c, stage);
    }
  }

  function begin(c: C, text: string, id: string, deadline: number) {
    if (stages.has(c) || c.channel.closed) unavailable();
    const hello = decode(text, id, 'KEY', 'publicKey');
    remaining(deadline);
    const valid = d.authorize(c);
    requireCurrent(valid);
    remaining(deadline);
    const clientKey = r.text(hello['publicKey'], 'publicKey');
    const keys = createImportSealKey();
    const sessionHash = session(c.channel, id, clientKey, keys.publicKey);
    const challenge = randomUUID();
    const challengeSeal = sealMeta(clientKey, context(sessionHash, 'KEY'), { challenge });
    const response = frame(id, 'KEY', { publicKey: keys.publicKey, bytes: challengeSeal });
    if (stages.has(c)) unavailable();
    const timer = setTimeout(() => retire(c, stage), remaining(deadline));
    timer.unref();
    const stage: Stage = {
      channel: c.channel,
      id,
      clientKey,
      keys,
      sessionHash,
      challenge,
      valid,
      deadline,
      timer,
      state: 'KEY',
      next: 0,
      bytes: null,
      size: maximum,
      digest: '',
      replyCurrent: null,
    };
    return { stage, response };
  }

  function prove(c: C, stage: Stage, text: string) {
    const { id, sessionHash, keys, challenge, clientKey } = stage;
    const input = decode(text, id, 'PROVE', 'bytes');
    const proof = openMeta(
      keys,
      context(sessionHash, 'PROVE'),
      input['bytes'],
      'challenge nonce length digest chunkBytes',
    );
    if (proof['challenge'] !== challenge) unavailable();
    const nonce = r.uuid(proof['nonce'], 'nonce');
    const length = verifySize(proof['length'], d.limits);
    const digest = r.text(proof['digest'], 'digest');
    if (!/^[a-f0-9]{64}$/u.test(digest)) unavailable();
    stage.digest = digest;
    stage.size = Math.min(maximum, r.integer(proof['chunkBytes'], 'chunkBytes', 1));
    allocate(stage, length);
    stage.state = 'PUT';
    const output = frame(id, 'READY', {
      bytes: sealMeta(clientKey, context(sessionHash, 'READY'), { nonce, chunkBytes: stage.size }),
    });
    check(c, stage);
    return output;
  }

  async function put(c: C, stage: Stage, text: string) {
    const { id, size, sessionHash, keys, clientKey, next: index } = stage;
    const input = decode(text, id, 'PUT', 'index bytes');
    if (input['index'] !== index) unavailable();
    const target = stage.bytes ?? unavailable();
    receive(target, index * size, size, keys, context(sessionHash, 'PUT', index), input['bytes']);
    check(c, stage);
    if (++stage.next * size < target.length) return frame(id, 'PUT', { index });
    const request = recoverPacket(target, stage.digest);
    // The handler owns the reservation while its decoded request is live.
    // Timeout and cancellation revoke delivery but cannot release it early.
    const reserved = target.length;
    target.fill(0);
    stage.bytes = null;
    stage.state = 'BUSY';
    const requestCurrent = () => checkRequest(c, stage);
    let answer: Result;
    try {
      requestCurrent();
      answer = await d.exchange(c, request, requestCurrent);
    } finally {
      d.release(reserved);
    }
    remaining(stage.deadline);
    stage.replyCurrent = answer.stillCurrent;
    if (typeof stage.replyCurrent !== 'function') unavailable();
    check(c, stage);
    const { reply } = answer;
    const meta = packet(reply, d.limits);
    allocate(stage, meta.length, reply);
    stage.state = 'GET';
    stage.next = 0;
    return frame(id, 'REPLY', { bytes: sealMeta(clientKey, context(sessionHash, 'REPLY'), meta) });
  }

  function get(c: C, stage: Stage, text: string) {
    const { id, sessionHash, clientKey, size, next: index } = stage;
    const input = decode(text, id, 'GET', 'index');
    if (input['index'] !== index) unavailable();
    const source = stage.bytes ?? unavailable();
    const chunk = source.subarray(index * size, (index + 1) * size);
    if (chunk.length === 0) unavailable();
    const bytes = createImportSeal(clientKey, context(sessionHash, 'GET', index), chunk);
    const output = frame(id, 'GET', { index, bytes: bytes.toString('base64') });
    check(c, stage);
    if (++stage.next * size >= source.length) close(c);
    remaining(stage.deadline);
    return output;
  }

  async function respond(c: C, text: string) {
    const startedAt = performance.now();
    let stage = stages.get(c);
    try {
      assertCampaignPeerRpcBodyFits(text);
      const message = parse(text) as Record<string, unknown>;
      const id = r.uuid(message['id'], 'id');
      if (message['step'] === 'KEY') {
        const started = begin(c, text, id, startedAt + timeoutMs);
        stage = started.stage;
        stages.set(c, stage);
        check(c, stage);
        return started.response;
      }
      if (message['step'] === 'CANCEL') {
        decode(text, id, 'CANCEL');
        if (stage && stage.id !== id) {
          // A delayed cancellation cannot revoke a different transfer.
          stage = undefined;
          unavailable();
        }
        close(c);
        return frame(id, 'CANCEL');
      }
      if (!stage || stage.id !== id) unavailable();
      check(c, stage);
      switch (stage.state) {
        case 'KEY':
          return prove(c, stage, text);
        case 'PUT': {
          const output = await put(c, stage, text);
          check(c, stage);
          return output;
        }
        case 'GET':
          return get(c, stage, text);
        case 'BUSY':
          return unavailable();
      }
    } catch {
      if (stage) retire(c, stage);
      return unavailable();
    }
  }

  return { respond, close, active: (c: C) => stages.has(c) };
}

const busy = new WeakSet<CampaignPeerClientChannel>();

function clientDeadline(deadline: number) {
  let expired = false;
  let interrupt: ((error: Error) => void) | undefined;
  const timer = setTimeout(() => {
    expired = true;
    interrupt?.(new Error('Replica transfer unavailable'));
  }, remaining(deadline));

  function check() {
    if (expired) unavailable();
    remaining(deadline);
  }

  // Only one RPC is outstanding. Racing every fragment against the same
  // promise would retain a handler for every fragment until the very end.
  async function wait(pending: Promise<string>) {
    const timeout = new Promise<never>((_, reject) => {
      interrupt = reject;
      check();
    });
    try {
      return await Promise.race([timeout, pending]);
    } finally {
      interrupt = undefined;
    }
  }

  return { check, wait, stop: () => clearTimeout(timer) };
}

export async function exchangeReplicaPeerTransfer(
  channel: CampaignPeerClientChannel,
  request: string,
  limits: Limits,
  stillCurrent: Check,
): Promise<string> {
  if (busy.has(channel)) return unavailable();
  const startedAt = performance.now();
  const maximum = chunkLimit(limits);
  const id = randomUUID();
  const budget = clientDeadline(startedAt + limits.timeoutMs);
  busy.add(channel);
  let started = false;
  const current = () => {
    budget.check();
    if (channel.closed || channel.needsHostPin) unavailable();
    requireCurrent(stillCurrent);
    if (channel.closed || channel.needsHostPin) unavailable();
    budget.check();
  };
  async function call(step: string, fields: Record<string, unknown>) {
    current();
    const data = frame(id, step, fields);
    budget.check();
    started = true;
    const wire = await budget.wait(channel.call(data, current));
    current();
    return wire;
  }
  try {
    current();
    const meta = packet(request, limits);
    budget.check();
    const keys = createImportSealKey();
    const hello = decode(
      await call('KEY', { publicKey: keys.publicKey }),
      id,
      'KEY',
      'publicKey bytes',
    );
    const serverKey = r.text(hello['publicKey'], 'publicKey');
    const sessionHash = session(channel, id, keys.publicKey, serverKey);
    const opened = openMeta(keys, context(sessionHash, 'KEY'), hello['bytes'], 'challenge');
    const challenge = r.uuid(opened['challenge'], 'challenge');
    // Prove possession in both directions before transmitting the first private byte.
    const nonce = randomUUID();
    const proof = sealMeta(serverKey, context(sessionHash, 'PROVE'), {
      challenge,
      nonce,
      ...meta,
      chunkBytes: maximum,
    });
    const ready = decode(await call('PROVE', { bytes: proof }), id, 'READY', 'bytes');
    const confirmed = openMeta(
      keys,
      context(sessionHash, 'READY'),
      ready['bytes'],
      'nonce chunkBytes',
    );
    const size = r.integer(confirmed['chunkBytes'], 'chunkBytes', 1);
    if (confirmed['nonce'] !== nonce || size > maximum) unavailable();
    budget.check();
    const source = Buffer.from(request);
    let response: string;
    try {
      for (let index = 0; ; index++) {
        current();
        const part = source.subarray(index * size, (index + 1) * size);
        const bytes = createImportSeal(serverKey, context(sessionHash, 'PUT', index), part);
        response = await call('PUT', { index, bytes: bytes.toString('base64') });
        if ((index + 1) * size >= source.length) break;
        if (decode(response, id, 'PUT', 'index')['index'] !== index) unavailable();
      }
    } finally {
      source.fill(0);
    }
    const manifest = decode(response, id, 'REPLY', 'bytes');
    const reply = openMeta(keys, context(sessionHash, 'REPLY'), manifest['bytes'], 'length digest');
    const digest = r.text(reply['digest'], 'digest');
    if (!/^[a-f0-9]{64}$/u.test(digest)) unavailable();
    budget.check();
    const target = Buffer.alloc(verifySize(reply['length'], limits));
    let result: string;
    try {
      for (let index = 0; index * size < target.length; index++) {
        const part = decode(await call('GET', { index }), id, 'GET', 'index bytes');
        if (part['index'] !== index) unavailable();
        receive(
          target,
          index * size,
          size,
          keys,
          context(sessionHash, 'GET', index),
          part['bytes'],
        );
      }
      budget.check();
      result = recoverPacket(target, digest);
    } finally {
      target.fill(0);
    }
    current();
    return result;
  } catch {
    // Queue only this exchange's CANCEL. Its acknowledgement gets no extra
    // time and a late failure must not close a channel now used by a successor.
    if (started && !channel.closed)
      try {
        await budget.wait(channel.call(frame(id, 'CANCEL')));
      } catch {
        // The receiver also retires its own stage on disconnect or expiry.
      }
    return unavailable();
  } finally {
    budget.stop();
    busy.delete(channel);
  }
}
