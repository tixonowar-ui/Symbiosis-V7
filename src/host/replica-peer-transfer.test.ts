import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCampaignLanAddress } from './campaign-lan-address.js';
import {
  acceptCampaignPeerChannel,
  CAMPAIGN_PEER_CHANNEL_MAX_BYTES,
  connectCampaignPeerChannel,
  type CampaignPeerServerChannel,
} from './campaign-peer-channel.js';
import {
  campaignPeerPublicIdentity,
  generateDeviceInstallationIdentityMaterial,
} from './campaign-peer-identity.js';
import { createImportSealKey } from './import-source-peer.js';
import { canonicalPostSaveJson as json, postSaveSha256 as sha } from './local-character-export.js';
import {
  createReplicaPeerTransfer,
  exchangeReplicaPeerTransfer,
  isReplicaPeerTransferRequest,
} from './replica-peer-transfer.js';

const host = generateDeviceInstallationIdentityMaterial(randomUUID());
const device = generateDeviceInstallationIdentityMaterial(randomUUID());
const campaignId = randomUUID();
const max = CAMPAIGN_PEER_CHANNEL_MAX_BYTES;
const channelLimits = {
  handshakeTimeoutMs: 5000,
  rpcTimeoutMs: 5000,
  maxQueuedFrames: 8,
  maxQueuedBytes: max * 4,
  maxPendingCalls: 4,
};
const limits = { maxChunkBytes: max / 2, maxStagedBytes: max * 2, timeoutMs: 10_000 };
const request = json({ decision: 'private-recipient-decision', text: 'Т🔑'.repeat(30_001) });
const reply = json({ name: 'private-campaign-data', text: 'Д🚀'.repeat(30_003) });
const failed = 'Replica transfer unavailable';

const cleaners: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleaners.splice(0).reverse()) await close();
});

async function pair() {
  const listener = createServer();
  const sockets = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: max,
  });
  const accepted = new Promise<CampaignPeerServerChannel>((resolve, reject) => {
    listener.on('upgrade', (incoming, socket, head) => {
      sockets.handleUpgrade(incoming, socket, head, (peer) => {
        peer.on('error', () => undefined);
        void acceptCampaignPeerChannel(peer, incoming, {
          limits: channelLimits,
          resolveCampaign: (id) =>
            id !== campaignId
              ? null
              : {
                  hostMaterial: host,
                  campaign: {
                    campaignId,
                    title: 'Встреча',
                    status: 'PAUSED',
                    activePlayerCapacity: 3,
                    activePcCount: 0,
                    checkpointSha256: 'a'.repeat(64),
                    baselineVersion: `sha256:${'b'.repeat(64)}`,
                    revisions: {
                      stateRevision: 0,
                      projectionRevision: 0,
                      actorVisibilityRevision: 0,
                    },
                  },
                },
        }).then(resolve, reject);
      });
    });
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  cleaners.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>((done) => sockets.close(() => done()));
    await new Promise<void>((done) => listener.close(() => done()));
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Missing test TCP endpoint');
  const [channel, client] = await Promise.all([
    accepted,
    connectCampaignPeerChannel({
      target: parseCampaignLanAddress(`http://127.0.0.1:${String(address.port)}`),
      campaignId,
      deviceMaterial: device,
      hostTrust: { kind: 'PINNED', identity: campaignPeerPublicIdentity(host) },
      limits: channelLimits,
    }),
  ]);
  return { channel, client };
}

type Frame = Record<string, unknown> & { step: string; index?: number };
interface Options {
  request?: (frame: Frame) => void;
  response?: (frame: Frame) => void;
  authorize?: () => void;
  exchange?: (check: () => void) => () => void;
  grant?: () => void;
  responseBody?: string;
  capacity?: number;
  interruptUpload?: boolean;
  timeoutMs?: number;
}

async function serve(options: Options = {}) {
  const { channel, client } = await pair();
  const connection = { channel };
  const sent: Frame[] = [];
  const received: Frame[] = [];
  const accepted: string[] = [];
  const stats = { reserved: 0, peak: 0, released: 0 };
  const transfer = createReplicaPeerTransfer<typeof connection>({
    limits: { ...limits, timeoutMs: options.timeoutMs ?? limits.timeoutMs },
    reserve(length) {
      if (stats.reserved + length > (options.capacity ?? limits.maxStagedBytes)) return false;
      stats.reserved += length;
      stats.peak = Math.max(stats.peak, stats.reserved);
      return true;
    },
    release(length) {
      stats.released++;
      stats.reserved -= length;
    },
    authorize: () => () => {
      options.authorize?.();
    },
    async exchange(_connection, payload, check) {
      await Promise.resolve();
      check();
      accepted.push(payload);
      return {
        reply: options.responseBody ?? reply,
        stillCurrent: options.exchange?.(check) ?? options.grant ?? (() => undefined),
      };
    },
  });
  const active = () => transfer.active(connection);
  const task = (async () => {
    try {
      while (!channel.closed) {
        const rpc = await channel.receiveRequest();
        if (!isReplicaPeerTransferRequest(rpc.bodyJson)) throw new Error('Unexpected request');
        const input = JSON.parse(rpc.bodyJson) as Frame;
        sent.push(input);
        options.request?.(input);
        const output = JSON.parse(await transfer.respond(connection, json(input))) as Frame;
        if (input.step === 'PUT' && options.interruptUpload) {
          channel.close();
          return;
        }
        options.response?.(output);
        received.push(output);
        await channel.respond(rpc.sequenceNumber, json(output));
      }
    } catch (error) {
      if (!channel.closed && error instanceof Error) return error.message;
    } finally {
      transfer.close(connection);
      channel.close();
    }
    return undefined;
  })();
  cleaners.push(async () => {
    client.close();
    channel.close();
    await task;
    expect(active()).toBe(false);
    expect(stats.reserved).toBe(0);
  });
  const run = (check: () => void = () => undefined, body = request) =>
    exchangeReplicaPeerTransfer(client, body, limits, check);
  return { accepted, sent, received, client, stats, active, task, run };
}

describe('private replica packet exchange over authenticated campaign TCP', () => {
  it('carries exact multi-frame UTF-8 both ways, including the staging boundary', async () => {
    const p = await serve();
    expect(Buffer.byteLength(request)).toBeGreaterThan(max);
    expect(Buffer.byteLength(reply)).toBeGreaterThan(max);
    expect(await p.run()).toBe(reply);
    expect(p.accepted).toEqual([request]);
    expect(p.sent.filter((v) => v.step === 'PUT').length).toBeGreaterThan(1);
    expect(p.received.filter((v) => v.step === 'GET').length).toBeGreaterThan(1);
    const wire = json([p.sent, p.received]);
    for (const marker of [
      'private-recipient-decision',
      'private-campaign-data',
      sha(request),
      sha(reply),
    ])
      expect(wire.includes(marker)).toBe(false);
    expect(p.stats).toEqual({ reserved: 0, peak: Buffer.byteLength(reply), released: 2 });
    expect(p.active()).toBe(false);
    const exact = json('a'.repeat(limits.maxStagedBytes - 2));
    expect(await p.run(undefined, exact)).toBe(reply);
    expect(p.accepted[1]).toBe(exact);
    expect(p.stats.peak).toBe(limits.maxStagedBytes);
  });

  it.each(['direct', 'wrapped'])(
    'delivers every fragment with a %s request check and retires it after the last GET',
    async (mode) => {
      let current!: () => void;
      const p = await serve({
        exchange(check) {
          current = check;
          return mode === 'direct' ? check : () => check();
        },
      });
      expect(await p.run()).toBe(reply);
      expect(p.accepted).toEqual([request]);
      expect(p.received.filter((frame) => frame.step === 'GET').length).toBeGreaterThan(1);
      expect(current).toThrow(failed);
      expect(p.stats.reserved).toBe(0);
    },
  );

  it('stops a wrapped reply check from delivering the next fragment after revocation', async () => {
    let revoked = false;
    const p = await serve({
      request(frame) {
        if (frame.step === 'GET' && frame.index === 1) revoked = true;
      },
      exchange: (check) => () => {
        check();
        if (revoked) throw new Error('private delivery revoked');
      },
    });
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.received.filter((frame) => frame.step === 'GET')).toHaveLength(1);
    expect(p.stats.reserved).toBe(0);
    expect(p.stats.released).toBe(2);
  });

  it.each(['request', 'response'] as const)(
    'rejects a replaced %s key before any private fragment',
    async (direction) => {
      const replaceKey = (packet: Frame) => {
        if (packet.step === 'KEY') packet['publicKey'] = createImportSealKey().publicKey;
      };
      const p = await serve({ [direction]: replaceKey });
      await expect(p.run()).rejects.toThrow(failed);
      expect(p.sent.some((v) => v.step === 'PUT')).toBe(false);
      expect(p.accepted).toEqual([]);
      expect(p.stats.peak).toBe(0);
      expect(p.active()).toBe(false);
    },
  );

  it('rejects non-canonical or oversized input locally and applies the shared budget before upload', async () => {
    const p = await serve({ capacity: Buffer.byteLength(request) - 1 });
    for (const text of ['{"a":1,"a":2}', '{ "a":1}', json('a'.repeat(limits.maxStagedBytes - 1))])
      await expect(p.run(undefined, text)).rejects.toThrow(failed);
    expect(p.sent).toEqual([]);
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.accepted).toEqual([]);
    expect(p.stats.peak).toBe(0);
  });

  it.each(['REPLY', 'GET'])(
    'drops a late %s at the shorter client deadline without waiting for a timer turn',
    async (step) => {
      const body = json('Запрос');
      const answer = json('Ответ');
      const timeoutMs = limits.timeoutMs / 2;
      let elapsed = 0;
      const p = await serve({
        responseBody: answer,
        response(frame) {
          if (frame.step === 'READY' && elapsed === 0) elapsed = timeoutMs / 2;
          if (frame.step === step) elapsed = timeoutMs;
        },
      });
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
      try {
        await expect(
          exchangeReplicaPeerTransfer(p.client, body, { ...limits, timeoutMs }, () => undefined),
        ).rejects.toThrow(failed);
        const id = p.sent[0]?.['id'];
        expect(p.accepted).toEqual([body]);
        // The channel serializes the expired exchange's CANCEL before the next KEY.
        expect(await p.run(undefined, body)).toBe(answer);
        const frames = p.sent.filter((frame) => frame['id'] === id);
        expect(frames.map((frame) => frame.step)).toEqual([
          'KEY',
          'PROVE',
          'PUT',
          ...(step === 'GET' ? ['GET'] : []),
          'CANCEL',
        ]);
        expect(p.stats.reserved).toBe(0);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each(['KEY', 'CANCEL'])(
    'bounds a stalled %s on the same client budget and scopes cancellation to its request',
    async (stalled) => {
      const { client, channel } = await pair();
      const timeoutMs = channelLimits.rpcTimeoutMs / 2;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      let failure: unknown;
      const result = exchangeReplicaPeerTransfer(
        client,
        request,
        { ...limits, timeoutMs },
        () => undefined,
      ).catch((error: unknown) => {
        failure = error;
      });
      try {
        const key = await channel.receiveRequest();
        const { id, step, operation } = JSON.parse(key.bodyJson) as Frame;
        expect(step).toBe('KEY');
        vi.advanceTimersByTime(timeoutMs / 2);
        if (stalled === 'CANCEL') {
          // A malformed KEY response triggers ordinary cleanup before expiry.
          await channel.respond(key.sequenceNumber, key.bodyJson);
        }
        const pending = stalled === 'CANCEL' ? await channel.receiveRequest() : null;
        expect(failure).toBeUndefined();
        await vi.advanceTimersByTimeAsync(timeoutMs / 2);
        expect(failure).toEqual(new Error(failed));
        expect(client.closed).toBe(false);
        if (!pending) await channel.respond(key.sequenceNumber, key.bodyJson);
        const cancel = pending ?? (await channel.receiveRequest());
        expect(cancel.bodyJson).toBe(json({ operation, id, step: 'CANCEL' }));
        await channel.respond(cancel.sequenceNumber, cancel.bodyJson);
        expect(client.closed).toBe(false);
      } finally {
        client.close();
        channel.close();
        vi.useRealTimers();
        await result;
      }
    },
  );

  it('revokes a synchronous handler before the server timer runs', async () => {
    const timeoutMs = limits.timeoutMs / 2;
    let elapsed = 0;
    let observed: unknown;
    const p = await serve({
      timeoutMs,
      exchange(check) {
        elapsed = timeoutMs;
        try {
          check();
        } catch (error) {
          observed = error;
        }
        // Even a handler ignoring revocation must not publish the result.
        return () => undefined;
      },
    });
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    try {
      await expect(p.run()).rejects.toThrow(failed);
      expect(observed).toEqual(new Error(failed));
      expect(await p.task).toBe(failed);
      expect(p.received.some((frame) => frame.step === 'REPLY')).toBe(false);
      expect(p.stats).toEqual({ reserved: 0, peak: Buffer.byteLength(request), released: 1 });
    } finally {
      clock.mockRestore();
    }
  });

  it('withholds a fragment when authorization exceeds the server deadline', async () => {
    const timeoutMs = limits.timeoutMs / 2;
    let elapsed = 0;
    let delivering = false;
    const p = await serve({
      timeoutMs,
      request(frame) {
        if (frame.step === 'GET' && frame.index === 1) delivering = true;
      },
      grant() {
        if (delivering) elapsed = timeoutMs;
      },
    });
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    try {
      await expect(p.run()).rejects.toThrow(failed);
      expect(await p.task).toBe(failed);
      expect(p.received.filter((frame) => frame.step === 'GET')).toHaveLength(1);
      expect(p.stats.reserved).toBe(0);
      expect(p.stats.released).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['timeout', 'cancel'] as const)(
    'retains a queued request across %s until the handler settles, without retiring its successor',
    async (reason) => {
      const [first, second] = await Promise.all([pair(), pair()]);
      const body = json('Запрос');
      const capacity = Buffer.byteLength(body);
      const timeoutMs = channelLimits.rpcTimeoutMs / 2;
      let reserved = 0;
      const released: number[] = [];
      let finish!: () => void;
      const queue = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let current!: () => void;
      const transfer = createReplicaPeerTransfer<typeof first>({
        limits: { ...limits, timeoutMs },
        reserve(length) {
          if (reserved + length > capacity) return false;
          reserved += length;
          return true;
        },
        release(length) {
          released.push(length);
          reserved -= length;
        },
        authorize: () => () => undefined,
        async exchange(_connection, payload, check) {
          current = check;
          await queue;
          if (reason === 'cancel') throw new Error('queued operation failed');
          return { reply: payload, stillCurrent: () => undefined };
        },
      });
      const forward = async (c: typeof first) => {
        const rpc = await c.channel.receiveRequest();
        await c.channel.respond(rpc.sequenceNumber, await transfer.respond(c, rpc.bodyJson));
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const clients = Promise.allSettled(
        [first, second].map(({ client }) =>
          exchangeReplicaPeerTransfer(client, body, limits, () => undefined),
        ),
      );
      try {
        await forward(first);
        await forward(first);
        const put = await first.channel.receiveRequest();
        const input = JSON.parse(put.bodyJson) as Frame;
        expect(input.step).toBe('PUT');
        const pending = expect(transfer.respond(first, put.bodyJson)).rejects.toThrow(failed);
        expect(current).not.toThrow();
        const operation = 'REPLICA_TRANSFER';
        const cancel = json({ operation, id: input['id'], step: 'CANCEL' });
        if (reason === 'timeout') vi.advanceTimersByTime(timeoutMs);
        else expect(await transfer.respond(first, cancel)).toBe(cancel);
        expect(transfer.active(first)).toBe(false);
        expect(current).toThrow(failed);
        transfer.close(first);
        expect(reserved).toBe(capacity);
        expect(released).toEqual([]);

        await forward(second);
        const proof = await second.channel.receiveRequest();
        expect((JSON.parse(proof.bodyJson) as Frame).step).toBe('PROVE');
        await expect(transfer.respond(second, proof.bodyJson)).rejects.toThrow(failed);
        expect(transfer.active(second)).toBe(false);
        expect(reserved).toBe(capacity);

        const publicKey = createImportSealKey().publicKey;
        const nextKey = json({ operation, id: randomUUID(), step: 'KEY', publicKey });
        await transfer.respond(first, nextKey);
        finish();
        await pending;
        expect(transfer.active(first)).toBe(true);
        await expect(transfer.respond(first, cancel)).rejects.toThrow(failed);
        expect(transfer.active(first)).toBe(true);
        transfer.close(first);
        expect(reserved).toBe(0);
        expect(released).toEqual([capacity]);
      } finally {
        finish();
        for (const c of [first, second]) {
          transfer.close(c);
          c.client.close();
          c.channel.close();
        }
        vi.useRealTimers();
        await clients;
      }
    },
  );

  it('rejects the wrong fragment even at the expected index and releases the upload', async () => {
    let first: unknown;
    const p = await serve({
      request(frame) {
        if (frame.step === 'PUT' && frame.index === 0) first = frame['bytes'];
        if (frame.step === 'PUT' && frame.index === 1) frame['bytes'] = first;
      },
    });
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.accepted).toEqual([]);
    expect(p.stats.released).toBe(1);
  });

  it('checks the live session on every input frame without disclosing a rejection cause', async () => {
    let allowed = true;
    const p = await serve({
      request(frame) {
        if (frame.step === 'PUT' && frame.index === 1) allowed = false;
      },
      authorize() {
        if (!allowed) throw new Error('private rejection');
      },
    });
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.accepted).toEqual([]);
    expect(p.stats.reserved).toBe(0);
  });

  it('checks authorization for this reply again before sending its next chunk', async () => {
    let valid = true;
    const p = await serve({
      request(frame) {
        if (frame.step === 'GET' && frame.index === 1) valid = false;
      },
      grant() {
        if (!valid) throw new Error('private delivery revoked');
      },
    });
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.accepted).toEqual([request]);
    expect(p.received.filter((v) => v.step === 'GET')).toHaveLength(1);
    expect(p.stats.released).toBe(2);
  });

  it('cancels the staged response when the local binding changes and keeps the channel usable', async () => {
    let valid = true;
    const p = await serve({
      response(frame) {
        if (frame.step === 'GET') valid = false;
      },
    });
    await expect(
      p.run(() => {
        if (!valid) throw new Error('new tab');
      }),
    ).rejects.toThrow(failed);
    expect(p.sent.at(-1)?.step).toBe('CANCEL');
    expect(p.active()).toBe(false);
    expect(p.stats.reserved).toBe(0);
    expect(await p.run()).toBe(reply);
  });

  it('releases the partial body on an actual channel disconnect', async () => {
    const p = await serve({ interruptUpload: true });
    await expect(p.run()).rejects.toThrow(failed);
    await p.task;
    expect(p.accepted).toEqual([]);
    expect(p.stats.released).toBe(1);
    expect(p.active()).toBe(false);
  });

  it('puts no unapproved response on the wire and drops the incoming reservation', async () => {
    const p = await serve({
      grant() {
        throw new Error('unauthorized');
      },
    });
    await expect(p.run()).rejects.toThrow(failed);
    expect(await p.task).toBe(failed);
    expect(p.received.some((v) => v.step === 'REPLY' || v.step === 'GET')).toBe(false);
    expect(p.stats.reserved).toBe(0);
  });
});
