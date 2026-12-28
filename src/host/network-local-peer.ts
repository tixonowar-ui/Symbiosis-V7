import {
  encodeCampaignLobbyCheckCommand,
  decodeCampaignLobbyCheckResponse,
} from './campaign-connection-peer.js';
import { assertReplicaParticipation } from '../persistence/campaign-replica-journal.js';
import { localLobbyState } from '../persistence/local-campaign-admission.js';
import type { CampaignLobbyOwnerObservation } from '@shared/campaign-lobby-presentation.js';
import { randomUUID } from 'node:crypto';
import { campaignConnectionGate } from '@shared/campaign-lifecycle.js';
import {
  readLocalCampaignConnection,
  observeLocalCampaignConnection,
  settleLocalCampaignReconnect,
  type LocalCampaignConnection,
  type LocalCampaignReconnectIntent,
} from '../persistence/local-campaign-connection.js';
import {
  encodeCampaignConnectionPeerCommand,
  decodeCampaignConnectionPeerResponse,
  type CampaignConnectionPeerCommand,
} from './campaign-connection-peer.js';
import { campaignLobbyOwnerObservationValue } from '@shared/campaign-lobby-presentation.js';
import type { CampaignReadyCommand } from '@shared/campaign-lobby.js';
import type Database from 'better-sqlite3';
import type {
  LocalNetworkScope,
  LocalNetworkOutbox,
  LocalNetworkApplication,
  NetworkStoreGuard,
  LocalRequestLaneBindingOutbox,
} from '../persistence/network-local-application.js';
import {
  readLocalNetworkApplication,
  readLocalNetworkHostPin,
  commitLocalNetworkHostPin,
  readLocalRequestLaneBinding,
} from '../persistence/network-local-application.js';
import { readOwnedLocalNetworkTab } from '../persistence/network-local-tab.js';
import { loadNetworkInstallation } from './network-installation.js';
import { parseCampaignLanAddress, type CampaignLanAddress } from './campaign-lan-address.js';
import {
  connectCampaignPeerChannel,
  CampaignPeerChannelError,
  CAMPAIGN_PEER_CHANNEL_MAX_BYTES,
  type CampaignPeerClientChannel,
} from './campaign-peer-channel.js';
import { validatePeerCampaignHeader } from './campaign-peer-handshake.js';
import {
  canonicalPostSaveJson,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  isStoredLocalCharacterExportBaselineCompatible,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import {
  encodeDeviceAdmissionPeerCommand,
  decodeDeviceAdmissionPeerCommand,
  type DeviceAdmissionPeerCommand,
} from './device-admission-peer-commands.js';
import {
  decodeDeviceAdmissionPeerResponse,
  type DeviceAdmissionPeerResponse,
} from './device-admission-peer-response.js';
import type { NetworkApplicationConfig } from './network-application-config.js';
import type { NetworkPublicErrorCode } from '../shared/network-application.js';
import {
  readLocalAdmission,
  readLocalAdmissionPresentation,
  validateAdmissionOwnerPublication,
} from '../persistence/local-campaign-admission.js';
import {
  decodeAdmissionPeerResponse,
  decodeAdmissionCapacityResponse,
  encodeAdmissionCapacityCommand,
  type AdmissionCapacityResponse,
  encodeAdmissionPeerCommand,
  type AdmissionPeerCommand,
  type AdmissionPeerResponse,
} from './campaign-admission-peer-codec.js';

export class LocalNetworkPeerError extends Error {
  constructor(readonly code: NetworkPublicErrorCode) {
    super(`local network peer: ${code}`);
  }
}
const fail = (code: NetworkPublicErrorCode): never => {
  throw new LocalNetworkPeerError(code);
};
function transportFailure(error: unknown): boolean {
  return (
    error instanceof CampaignPeerChannelError &&
    (error.code === 'CLOSED' || error.code === 'TIMEOUT' || error.code === 'TRANSPORT_ERROR')
  );
}

/** Public locator reads do not create a session and are never a substitute for the signed challenge. */
export async function readManualCampaignLocator(
  target: CampaignLanAddress,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  const checked = parseCampaignLanAddress(target.canonicalOrigin);
  if (
    checked.canonicalOrigin !== target.canonicalOrigin ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0
  )
    return fail('INVALID_ADDRESS');
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(new URL('/campaign-locator', checked.canonicalOrigin), {
      redirect: 'error',
      signal:
        signal === undefined
          ? AbortSignal.timeout(timeoutMs)
          : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (response.status !== 200 || response.body === null) return fail('CAMPAIGN_UNAVAILABLE');
    reader = response.body.getReader();
    const parts: Buffer[] = [];
    let bytes = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > CAMPAIGN_PEER_CHANNEL_MAX_BYTES) return fail('CAMPAIGN_UNAVAILABLE');
      parts.push(Buffer.from(chunk.value));
    }
    const buffer = Buffer.concat(parts),
      text = buffer.toString('utf8');
    if (!Buffer.from(text).equals(buffer)) return fail('CAMPAIGN_UNAVAILABLE');
    const raw: unknown = JSON.parse(text);
    if (
      raw === null ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      canonicalPostSaveJson(raw) !== text
    )
      return fail('CAMPAIGN_UNAVAILABLE');
    const r = raw as Record<string, unknown>;
    if (
      Object.keys(r).sort().join(' ') !== 'campaigns protocolVersion' ||
      r['protocolVersion'] !== 3 ||
      !Array.isArray(r['campaigns'])
    )
      return fail('CAMPAIGN_UNAVAILABLE');
    const headers = r['campaigns'].map(validatePeerCampaignHeader);
    if (new Set(headers.map((h) => h.campaignId)).size !== headers.length)
      return fail('AMBIGUOUS_CAMPAIGN');
    if (headers.length === 0) return fail('CAMPAIGN_UNAVAILABLE');
    if (headers.length !== 1) return fail('AMBIGUOUS_CAMPAIGN');
    return headers[0]!.campaignId;
  } catch (error: unknown) {
    if (error instanceof LocalNetworkPeerError) throw new LocalNetworkPeerError(error.code);
    return fail('PEER_UNAVAILABLE');
  } finally {
    try {
      await reader?.cancel();
    } catch {
      /* The bounded read already has a safe result. */
    }
  }
}

/** Own Node client only. The browser receives neither peer keys nor original FINAL witnesses. */
export function createLocalNetworkPeer(d: {
  readonly database: Database.Database;
  readonly baseline: LocalCharacterExportBaseline;
  readonly config: NetworkApplicationConfig;
}) {
  const channels = new Map<
    string,
    { target: CampaignLanAddress; channel: CampaignPeerClientChannel }
  >();
  const connecting = new Map<string, AbortController>();
  const capacities = new Map<
    string,
    {
      channel: CampaignPeerClientChannel;
      value: Extract<AdmissionCapacityResponse, { outcome: 'CAPACITY' }>;
    }
  >();
  const limits = {
    maxSubmitBodyBytes: d.config.transfer.maxSubmitBodyBytes,
    maxWitnessBytes: d.config.transfer.maxWitnessBytes,
    maxChunkBytes: d.config.transfer.maxChunkBytes,
  };
  const admissionLimits = {
    maxPublicationBytes: limits.maxSubmitBodyBytes,
    maxChunkBytes: limits.maxChunkBytes,
  };
  const downloading = new Set<string>();
  let receivingBytes = 0;
  let closed = false;
  const owned = (scope: LocalNetworkScope) => {
    if (closed) return fail('PEER_UNAVAILABLE');
    const material = loadNetworkInstallation(d.database);
    if (material.ownerDeviceId !== scope.ownerDeviceId) return fail('PEER_UNAVAILABLE');
    return material;
  };
  function closeScope(networkScopeId: string) {
    capacities.delete(networkScopeId);
    connecting.get(networkScopeId)?.abort();
    connecting.delete(networkScopeId);
    channels.get(networkScopeId)?.channel.close();
    channels.delete(networkScopeId);
  }
  async function connect(
    scope: LocalNetworkScope,
    target: CampaignLanAddress,
    campaignId: string,
    pinGuard: NetworkStoreGuard<LocalNetworkApplication> | null,
    signal: AbortSignal,
  ) {
    const material = owned(scope);
    readLocalNetworkApplication(d.database, scope);
    const pin = readLocalNetworkHostPin(d.database, scope.ownerDeviceId, campaignId);
    if (pin === null && pinGuard === null) return fail('HOST_IDENTITY_CHANGED');
    let channel: CampaignPeerClientChannel | null = null;
    try {
      channel = await connectCampaignPeerChannel({
        target,
        campaignId,
        deviceMaterial: material,
        hostTrust:
          pin === null
            ? { kind: 'FIRST_EXPLICIT_CONNECT' }
            : { kind: 'PINNED', identity: pin.identity },
        limits: d.config.channel,
        signal,
      });
      owned(scope);
      if (signal.aborted) return fail('PEER_UNAVAILABLE');
      if (
        !isStoredLocalCharacterExportBaselineCompatible(
          d.baseline,
          channel.campaign.baselineVersion,
        )
      )
        return fail('INCOMPATIBLE_BASELINE');
      resolveStoredLocalCharacterExportBaseline(d.baseline, channel.campaign.baselineVersion);
      if (channel.needsHostPin) {
        if (pinGuard === null) return fail('HOST_IDENTITY_CHANGED');
        const tab = readOwnedLocalNetworkTab(d.database, scope.ownerDeviceId, scope.networkScopeId);
        if (tab === null) return fail('PEER_UNAVAILABLE');
        const saved = commitLocalNetworkHostPin(
          d.database,
          scope,
          {
            ownerDeviceId: scope.ownerDeviceId,
            campaignId,
            identity: channel.hostIdentity,
            initialCanonicalOrigin: target.canonicalOrigin,
            entryCommandId: tab.entryCommandId,
          },
          pinGuard,
        );
        channel.confirmHostPin(saved.identity);
      }
      channels.set(scope.networkScopeId, { target, channel });
      return channel;
    } catch (error: unknown) {
      channel?.close();
      if (error instanceof LocalNetworkPeerError) throw new LocalNetworkPeerError(error.code);
      return fail('PEER_UNAVAILABLE');
    }
  }
  function live(scope: LocalNetworkScope): CampaignPeerClientChannel {
    owned(scope);
    const c = channels.get(scope.networkScopeId)?.channel;
    return c !== undefined && !c.closed ? c : fail('PEER_UNAVAILABLE');
  }
  function stillCurrentAfterReply(
    scope: LocalNetworkScope,
    channel: CampaignPeerClientChannel,
    handoffRead?: 'HANDOFF_READ',
  ) {
    // Once bytes arrived, a later close cannot prove their correlation, validity or checksum.
    return !(handoffRead === 'HANDOFF_READ' && channel.closed) && live(scope) === channel;
  }
  function receiptOnly(channel: CampaignPeerClientChannel): boolean {
    try {
      assertReplicaParticipation(d.database, channel.campaign.campaignId);
      return false;
    } catch {
      return true;
    }
  }
  function send(
    channel: CampaignPeerClientChannel,
    operation:
      | DeviceAdmissionPeerCommand['operation']
      | AdmissionPeerCommand['operation']
      | CampaignConnectionPeerCommand['operation'],
    request: string,
  ): Promise<string> {
    // A prepared intent or an earlier transfer chunk can predate the local veto.
    // Keep reconciliation available without resending the original mutation.
    if (
      operation === 'CONNECTION_RECOVER' ||
      operation === 'DEVICE_REQUEST_RECOVER' ||
      operation === 'ADMISSION_PLAYER_RECOVER' ||
      operation === 'ADMISSION_PUBLICATION_BEGIN' ||
      operation === 'ADMISSION_LOBBY_BEGIN' ||
      operation === 'ADMISSION_PUBLICATION_CHUNK' ||
      operation === 'ADMISSION_LOBBY_READY_RECOVER' ||
      operation === 'CAMPAIGN_CONNECTION_RECOVER' ||
      operation === 'CAMPAIGN_CONNECTION_READ'
    )
      return channel.call(request);
    const check = () => assertReplicaParticipation(d.database, channel.campaign.campaignId);
    try {
      check();
    } catch {
      return fail('UNCONFIRMED_OUTCOME');
    }
    return channel.call(request, check);
  }
  async function call(
    scope: LocalNetworkScope,
    command: DeviceAdmissionPeerCommand,
    readChannel?: CampaignPeerClientChannel,
  ): Promise<DeviceAdmissionPeerResponse> {
    const channel = live(scope);
    if (
      readChannel !== undefined &&
      (readChannel !== channel || command.operation !== 'DEVICE_REQUEST_RECOVER')
    )
      return fail('UNCONFIRMED_OUTCOME');
    let awaitingReply = false;
    try {
      const request = encodeDeviceAdmissionPeerCommand(command, limits);
      awaitingReply = true;
      const wire = await send(channel, command.operation, request);
      awaitingReply = false;
      const response = decodeDeviceAdmissionPeerResponse(wire);
      owned(scope);
      if (readChannel !== undefined && !stillCurrentAfterReply(scope, channel, 'HANDOFF_READ'))
        return fail('UNCONFIRMED_OUTCOME');
      if (response.operation !== command.operation) return fail('UNCONFIRMED_OUTCOME');
      return response;
    } catch (error) {
      if (awaitingReply && readChannel === channel && transportFailure(error)) throw error;
      return fail('UNCONFIRMED_OUTCOME');
    }
  }
  async function admissionCall(
    scope: LocalNetworkScope,
    command: AdmissionPeerCommand,
    handoffChannel?: CampaignPeerClientChannel,
  ): Promise<AdmissionPeerResponse> {
    const channel = live(scope);
    if (handoffChannel !== undefined && handoffChannel !== channel)
      return fail('UNCONFIRMED_OUTCOME');
    let awaitingPeer = false;
    try {
      const request = encodeAdmissionPeerCommand(command);
      awaitingPeer = true;
      const wire = await send(channel, command.operation, request);
      awaitingPeer = false;
      const response = decodeAdmissionPeerResponse(wire, admissionLimits);
      owned(scope);
      if (
        live(scope) !== channel ||
        response.operation !== command.operation ||
        response.requestId !== command.requestId ||
        response.technicalSessionId !== command.technicalSessionId ||
        response.submitCommandId !== command.submitCommandId
      )
        return fail('UNCONFIRMED_OUTCOME');
      return response;
    } catch (error) {
      // Only a handoff read may expose its own RPC transport failure to the bounded recovery.
      if (awaitingPeer && handoffChannel === channel && transportFailure(error)) throw error;
      return fail('UNCONFIRMED_OUTCOME');
    }
  }
  async function connectionCall(
    scope: LocalNetworkScope,
    command: CampaignConnectionPeerCommand,
    guard: NetworkStoreGuard<LocalCampaignConnection>,
  ) {
    const channel = live(scope),
      target = channels.get(scope.networkScopeId)!.target,
      before = readLocalCampaignConnection(d.database, scope);
    const response = decodeCampaignConnectionPeerResponse(
      await send(channel, command.operation, encodeCampaignConnectionPeerCommand(command)),
    );
    owned(scope);
    if (live(scope) !== channel || response.operation !== command.operation)
      return fail('UNCONFIRMED_OUTCOME');
    const pendingUnchanged = (after: LocalCampaignConnection): void => {
      if (
        canonicalPostSaveJson(before.pendingOrNull) !==
          canonicalPostSaveJson(after.pendingOrNull) ||
        before.pendingObservationAfterRevisionOrNull !== after.pendingObservationAfterRevisionOrNull
      )
        return fail('UNCONFIRMED_OUTCOME');
    };
    if (response.outcome === 'REFUSED') {
      pendingUnchanged(readLocalCampaignConnection(d.database, scope));
      return response;
    }
    if (
      response.outcome === 'RETRIED' &&
      (command.operation === 'CAMPAIGN_CONNECTION_READ' ||
        response.receipt.commandId !== command.commandId ||
        response.receipt.disconnectCommandId !== command.disconnectCommandId)
    )
      return fail('UNCONFIRMED_OUTCOME');
    if (
      response.status.campaignId !== channel.campaign.campaignId ||
      response.status.deviceId !== scope.ownerDeviceId
    )
      return fail('UNCONFIRMED_OUTCOME');
    observeLocalCampaignConnection(
      d.database,
      scope,
      randomUUID(),
      {
        identity: channel.hostIdentity,
        canonicalOrigin: target.canonicalOrigin,
        status: response.status,
      },
      (state, phase) => {
        // The writer checks a fresh full history before and after the observation.
        // Observations preserve pending facts, so the late-reply fence fits both guards.
        pendingUnchanged(state);
        // Keep the storage guard's rejection before an async callback can start.
        if (
          typeof guard !== 'function' ||
          Object.prototype.toString.call(guard) === '[object AsyncFunction]'
        )
          return fail('UNCONFIRMED_OUTCOME');
        return guard(state, phase);
      },
    );
    return response;
  }
  async function withDownload<T>(scope: LocalNetworkScope, read: () => Promise<T>): Promise<T> {
    if (
      downloading.has(scope.networkScopeId) ||
      downloading.size >= d.config.transfer.maxActiveTransfers
    )
      return fail('UNCONFIRMED_OUTCOME');
    downloading.add(scope.networkScopeId);
    try {
      return await read();
    } finally {
      downloading.delete(scope.networkScopeId);
    }
  }
  async function downloadAdmission(
    scope: LocalNetworkScope,
    admittedTabIdOrNull: string | null,
    channel: ReturnType<typeof live>,
    suppliedManifest?: Extract<AdmissionPeerResponse, { outcome: 'MANIFEST' }>,
    verifiedApplication?: LocalNetworkApplication,
    handoffRead?: 'HANDOFF_READ',
  ) {
    if (handoffRead !== undefined && admittedTabIdOrNull === null)
      return fail('UNCONFIRMED_OUTCOME');
    const handoffChannel = handoffRead === 'HANDOFF_READ' ? channel : undefined;
    // Only CHECK supplies this immediately after its complete post-RPC read, before any await/write.
    const current = verifiedApplication ?? readLocalNetworkApplication(d.database, scope),
      request = current.requestOrNull;
    if (
      suppliedManifest === undefined
        ? live(scope) !== channel
        : !stillCurrentAfterReply(scope, channel, handoffRead)
    )
      return fail('UNCONFIRMED_OUTCOME');
    if (
      request === null ||
      current.requestReviewOrNull?.requestStatus !== 'IN_REVIEW' ||
      current.sessionOrNull?.technicalSessionId !== request.technicalSessionId ||
      current.sessionOrNull.campaignProof.campaignId !== channel.campaign.campaignId
    )
      return fail('UNCONFIRMED_OUTCOME');
    const binding = {
      requestId: request.requestId,
      technicalSessionId: request.technicalSessionId,
      submitCommandId: request.submitCommandId,
    };
    const manifest =
      suppliedManifest ??
      (await admissionCall(
        scope,
        {
          schemaVersion: 1,
          ...(admittedTabIdOrNull === null
            ? { operation: 'ADMISSION_PUBLICATION_BEGIN' as const }
            : { operation: 'ADMISSION_LOBBY_BEGIN' as const, admittedTabId: admittedTabIdOrNull }),
          ...binding,
        },
        handoffChannel,
      ));
    if (manifest.outcome === 'REFUSED' || manifest.outcome === 'NOT_READY') return manifest;
    if (manifest.outcome !== 'MANIFEST') return fail('UNCONFIRMED_OUTCOME');
    if (
      manifest.requestId !== binding.requestId ||
      manifest.technicalSessionId !== binding.technicalSessionId ||
      manifest.submitCommandId !== binding.submitCommandId ||
      (admittedTabIdOrNull !== null && manifest.publicationChecksum !== manifest.bodySha256) ||
      manifest.operation !==
        (admittedTabIdOrNull === null ? 'ADMISSION_PUBLICATION_BEGIN' : 'ADMISSION_LOBBY_BEGIN')
    )
      return fail('UNCONFIRMED_OUTCOME');
    const reservation = manifest.byteLength * 2;
    if (reservation > d.config.transfer.maxStagedBytes - receivingBytes)
      return fail('UNCONFIRMED_OUTCOME');
    const bytes = Buffer.alloc(manifest.byteLength);
    receivingBytes += reservation;
    try {
      for (let index = 0; index < manifest.chunkCount; index++) {
        const response = await admissionCall(
          scope,
          {
            schemaVersion: 1,
            operation: 'ADMISSION_PUBLICATION_CHUNK',
            ...binding,
            transferId: manifest.transferId,
            publicationChecksum: manifest.publicationChecksum,
            chunkIndex: index,
          },
          handoffChannel,
        );
        if (response.outcome === 'REFUSED') return response;
        if (
          response.outcome !== 'CHUNK' ||
          response.transferId !== manifest.transferId ||
          response.publicationChecksum !== manifest.publicationChecksum ||
          response.chunkIndex !== index ||
          !stillCurrentAfterReply(scope, channel, handoffRead)
        )
          return fail('UNCONFIRMED_OUTCOME');
        const part = Buffer.from(response.bytesBase64, 'base64'),
          offset = index * manifest.chunkBytes;
        if (part.length !== Math.min(manifest.chunkBytes, bytes.length - offset))
          return fail('UNCONFIRMED_OUTCOME');
        part.copy(bytes, offset);
        part.fill(0);
      }
      if (postSaveSha256(bytes) !== manifest.bodySha256) return fail('UNCONFIRMED_OUTCOME');
      const text = bytes.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(bytes)) return fail('UNCONFIRMED_OUTCOME');
      if (admittedTabIdOrNull !== null) {
        const observation = campaignLobbyOwnerObservationValue(JSON.parse(text));
        if (
          canonicalPostSaveJson(observation) !== text ||
          observation.campaignId !== channel.campaign.campaignId ||
          observation.ownerDeviceId !== scope.ownerDeviceId ||
          observation.selectedCopy.controller.localControllerSeatId !== admittedTabIdOrNull ||
          !stillCurrentAfterReply(scope, channel, handoffRead)
        )
          return fail('UNCONFIRMED_OUTCOME');
        return { outcome: 'LOBBY' as const, observation, hostIdentity: channel.hostIdentity };
      }
      const publication = validateAdmissionOwnerPublication(JSON.parse(text) as unknown);
      if (
        canonicalPostSaveJson(publication) !== text ||
        publication.publicationChecksum !== manifest.publicationChecksum ||
        publication.gmDecision.campaignId !== channel.campaign.campaignId ||
        publication.gmDecision.requestId !== request.requestId ||
        publication.gmDecision.requestOwnerDeviceId !== scope.ownerDeviceId ||
        live(scope) !== channel
      )
        return fail('UNCONFIRMED_OUTCOME');
      return {
        outcome: 'PUBLICATION' as const,
        publication,
        campaignRevision: manifest.campaignRevision,
        hostIdentity: channel.hostIdentity,
      };
    } catch (error: unknown) {
      if (error instanceof LocalNetworkPeerError || (handoffChannel && transportFailure(error)))
        throw error;
      return fail('UNCONFIRMED_OUTCOME');
    } finally {
      bytes.fill(0);
      receivingBytes -= reservation;
    }
  }
  async function readConnection(
    scope: LocalNetworkScope,
    guard: NetworkStoreGuard<LocalCampaignConnection>,
  ) {
    const response = await connectionCall(
      scope,
      { schemaVersion: 1, operation: 'CAMPAIGN_CONNECTION_READ' },
      guard,
    );
    if (response.outcome !== 'STATUS') return fail('UNCONFIRMED_OUTCOME');
    return response.status;
  }
  return {
    readConnection,
    async retryConnection(
      scope: LocalNetworkScope,
      intent: LocalCampaignReconnectIntent,
      guard: NetworkStoreGuard<LocalCampaignConnection>,
    ) {
      const saved = readLocalCampaignConnection(d.database, scope);
      if (
        canonicalPostSaveJson(saved.pendingOrNull) !== canonicalPostSaveJson(intent) ||
        channels.get(scope.networkScopeId)?.target.canonicalOrigin !== intent.canonicalOrigin
      )
        return fail('UNCONFIRMED_OUTCOME');
      let outcome: 'CONFIRMED' | 'REFUSED',
        receiptOrNull = null;
      if (intent.disconnectCommandIdOrNull === null) {
        const status = await readConnection(scope, guard);
        outcome = campaignConnectionGate(status) === null ? 'REFUSED' : 'CONFIRMED';
      } else {
        const recover = receiptOnly(live(scope));
        const response = await connectionCall(
          scope,
          {
            schemaVersion: 1,
            operation: recover ? 'CAMPAIGN_CONNECTION_RECOVER' : 'CAMPAIGN_CONNECTION_RETRY',
            commandId: intent.commandId,
            disconnectCommandId: intent.disconnectCommandIdOrNull,
          },
          guard,
        );
        if (response.outcome === 'REFUSED') {
          if (recover || response.code === 'UNAVAILABLE') return fail('UNCONFIRMED_OUTCOME');
          await readConnection(scope, guard);
          outcome = 'REFUSED';
        } else {
          if (
            response.outcome !== 'RETRIED' ||
            response.receipt.commandId !== intent.commandId ||
            response.receipt.disconnectCommandId !== intent.disconnectCommandIdOrNull
          )
            return fail('UNCONFIRMED_OUTCOME');
          receiptOrNull = response.receipt;
          outcome = 'CONFIRMED';
        }
      }
      return settleLocalCampaignReconnect(
        d.database,
        scope,
        randomUUID(),
        { commandId: intent.commandId, outcome, receiptOrNull },
        guard,
      );
    },
    async refreshAdmissionCapacity(scope: LocalNetworkScope) {
      const current = readLocalNetworkApplication(d.database, scope),
        session = current.sessionOrNull,
        channel = live(scope);
      if (session === null || session.campaignProof.campaignId !== channel.campaign.campaignId)
        return fail('UNCONFIRMED_OUTCOME');
      capacities.delete(scope.networkScopeId);
      try {
        const response = decodeAdmissionCapacityResponse(
          await channel.call(
            encodeAdmissionCapacityCommand({
              schemaVersion: 1,
              operation: 'ADMISSION_CAPACITY_READ',
              technicalSessionId: session.technicalSessionId,
            }),
          ),
        );
        owned(scope);
        if (live(scope) !== channel || response.technicalSessionId !== session.technicalSessionId)
          return fail('UNCONFIRMED_OUTCOME');
        if (response.outcome === 'REFUSED') return response;
        if (
          response.campaign.campaignId !== session.campaignProof.campaignId ||
          !isStoredLocalCharacterExportBaselineCompatible(
            d.baseline,
            response.campaign.baselineVersion,
          )
        )
          return fail('UNCONFIRMED_OUTCOME');
        resolveStoredLocalCharacterExportBaseline(d.baseline, response.campaign.baselineVersion);
        capacities.set(scope.networkScopeId, { channel, value: response });
        return response;
      } catch {
        return fail('UNCONFIRMED_OUTCOME');
      }
    },
    admissionCapacity(networkScopeId: string) {
      const saved = capacities.get(networkScopeId);
      return saved !== undefined &&
        channels.get(networkScopeId)?.channel === saved.channel &&
        !saved.channel.closed
        ? saved.value
        : null;
    },
    async checkLobbyObservation(
      scope: LocalNetworkScope,
      admittedTabId: string,
      observation: CampaignLobbyOwnerObservation,
      handoffRead?: 'HANDOFF_READ',
    ) {
      // CHECK may allocate a PUBLICATION, so the same scope lock covers it and all chunks.
      return withDownload(scope, async () => {
        const channel = live(scope);
        const observedText = canonicalPostSaveJson(campaignLobbyOwnerObservationValue(observation));
        const read = () => {
          owned(scope);
          const presentation = readLocalAdmissionPresentation(d.database, scope);
          if (
            presentation === null ||
            presentation.admission.record.scope.ownerDeviceId !== scope.ownerDeviceId ||
            presentation.admission.record.scope.networkScopeId !== scope.networkScopeId
          )
            return fail('UNCONFIRMED_OUTCOME');
          const app = presentation.application,
            request = app.requestOrNull;
          if (
            request === null ||
            app.ownerDeviceId !== scope.ownerDeviceId ||
            app.networkScopeId !== scope.networkScopeId ||
            app.sessionOrNull?.technicalSessionId !== request.technicalSessionId ||
            app.sessionOrNull.campaignProof.campaignId !== channel.campaign.campaignId
          )
            return fail('UNCONFIRMED_OUTCOME');
          const state = presentation.admission;
          if (state.record.publication.gmDecision.requestId !== request.requestId)
            return fail('UNCONFIRMED_OUTCOME');
          if (
            state?.receiptOrNull?.decision !== 'ACCEPT' ||
            !localLobbyState(state).observations.some(
              (v) =>
                v.selectedCopy.controller.localControllerSeatId === admittedTabId &&
                canonicalPostSaveJson(v) === observedText,
            )
          )
            return fail('UNCONFIRMED_OUTCOME');
          return {
            app,
            request: {
              schemaVersion: 1 as const,
              operation: 'CAMPAIGN_LOBBY_CHECK' as const,
              requestId: request.requestId,
              technicalSessionId: request.technicalSessionId,
              submitCommandId: request.submitCommandId,
              admittedTabId,
              knownObservationSha256: postSaveSha256(observedText),
            },
          };
        };
        const { request } = read();
        const response = decodeCampaignLobbyCheckResponse(
          await channel.call(encodeCampaignLobbyCheckCommand(request)),
          admissionLimits,
        );
        const fresh = read();
        if (
          !stillCurrentAfterReply(scope, channel, handoffRead) ||
          canonicalPostSaveJson(fresh.request) !== canonicalPostSaveJson(request)
        )
          return fail('UNCONFIRMED_OUTCOME');
        if (response.outcome === 'REFUSED') return fail('UNCONFIRMED_OUTCOME');
        for (const key of Object.keys(request) as (keyof typeof request)[])
          if (response[key] !== request[key]) return fail('UNCONFIRMED_OUTCOME');
        if (response.outcome === 'UNCHANGED') return { outcome: 'UNCHANGED' as const };
        const delivered = await downloadAdmission(
          scope,
          admittedTabId,
          channel,
          response.manifest,
          fresh.app,
          handoffRead,
        );
        if (delivered.outcome !== 'LOBBY') return fail('UNCONFIRMED_OUTCOME');
        return {
          outcome: 'CHANGED' as const,
          observation: delivered.observation,
          hostIdentity: delivered.hostIdentity,
        };
      });
    },
    async fetchAdmission(
      scope: LocalNetworkScope,
      admittedTabIdOrNull: string | null = null,
      handoffRead?: 'HANDOFF_READ',
    ) {
      return withDownload(scope, () =>
        downloadAdmission(
          scope,
          admittedTabIdOrNull,
          live(scope),
          undefined,
          undefined,
          handoffRead,
        ),
      );
    },
    async deliverLobbyReady(
      scope: LocalNetworkScope,
      requestId: string,
      admittedTabId: string,
      command: CampaignReadyCommand,
    ) {
      const saved = readLocalAdmission(d.database, scope, requestId),
        channel = live(scope);
      if (
        saved?.receiptOrNull?.decision !== 'ACCEPT' ||
        canonicalPostSaveJson(saved.record.hostIdentity) !==
          canonicalPostSaveJson(channel.hostIdentity) ||
        command.campaignId !== channel.campaign.campaignId ||
        !saved.receiptOrNull.controllerProofOrNull?.controllerBindings.some(
          (binding) =>
            binding.localControllerSeatId === admittedTabId &&
            binding.deviceId === scope.ownerDeviceId,
        )
      )
        return fail('UNCONFIRMED_OUTCOME');
      const binding = {
        schemaVersion: 1 as const,
        requestId,
        technicalSessionId: saved.record.technicalSessionId,
        submitCommandId: saved.record.submitCommandId,
        admittedTabId,
      };
      const response = await admissionCall(
        scope,
        receiptOnly(channel)
          ? {
              ...binding,
              operation: 'ADMISSION_LOBBY_READY_RECOVER',
              commandId: command.commandId,
              semanticBodySha256: postSaveSha256(canonicalPostSaveJson(command)),
            }
          : { ...binding, operation: 'ADMISSION_LOBBY_READY', command },
      );
      if (live(scope) !== channel) return fail('UNCONFIRMED_OUTCOME');
      return { response, hostIdentity: channel.hostIdentity };
    },
    async deliverAdmissionDecision(scope: LocalNetworkScope, requestId: string, recovery: boolean) {
      const saved = readLocalAdmission(d.database, scope, requestId),
        request = saved?.pendingDecisionOrNull,
        channel = live(scope);
      if (
        saved === null ||
        request === null ||
        request === undefined ||
        canonicalPostSaveJson(saved.record.hostIdentity) !==
          canonicalPostSaveJson(channel.hostIdentity) ||
        request.campaignId !== channel.campaign.campaignId
      )
        return fail('UNCONFIRMED_OUTCOME');
      const binding = {
        requestId,
        technicalSessionId: saved.record.technicalSessionId,
        submitCommandId: saved.record.submitCommandId,
      };
      const command: AdmissionPeerCommand = recovery
        ? {
            schemaVersion: 1,
            operation: 'ADMISSION_PLAYER_RECOVER',
            ...binding,
            commandId: request.commandId,
            admissionBatchId: request.admissionBatchId,
            semanticBodySha256: postSaveSha256(canonicalPostSaveJson(request)),
          }
        : { schemaVersion: 1, operation: 'ADMISSION_PLAYER_DECIDE', ...binding, decision: request };
      const response = await admissionCall(scope, command);
      if (live(scope) !== channel) return fail('UNCONFIRMED_OUTCOME');
      return { response, hostIdentity: channel.hostIdentity };
    },
    async open(
      scope: LocalNetworkScope,
      address: string,
      selectedCampaignIdOrNull: string | null,
      guard: NetworkStoreGuard<LocalNetworkApplication>,
    ) {
      owned(scope);
      let target: CampaignLanAddress;
      try {
        target = parseCampaignLanAddress(address);
      } catch {
        return fail('INVALID_ADDRESS');
      }
      if (
        target.campaignId !== null &&
        selectedCampaignIdOrNull !== null &&
        target.campaignId !== selectedCampaignIdOrNull
      )
        return fail('INVALID_ADDRESS');
      closeScope(scope.networkScopeId);
      const controller = new AbortController();
      connecting.set(scope.networkScopeId, controller);
      try {
        const campaignId =
          selectedCampaignIdOrNull ??
          target.campaignId ??
          (await readManualCampaignLocator(
            target,
            d.config.channel.handshakeTimeoutMs,
            controller.signal,
          ));
        if (controller.signal.aborted) return fail('PEER_UNAVAILABLE');
        return await connect(scope, target, campaignId, guard, controller.signal);
      } finally {
        if (connecting.get(scope.networkScopeId) === controller)
          connecting.delete(scope.networkScopeId);
      }
    },
    async reconnect(scope: LocalNetworkScope, address: string, campaignId: string) {
      owned(scope);
      let target: CampaignLanAddress;
      try {
        target = parseCampaignLanAddress(address);
      } catch {
        return fail('INVALID_ADDRESS');
      }
      closeScope(scope.networkScopeId);
      const controller = new AbortController();
      connecting.set(scope.networkScopeId, controller);
      try {
        return await connect(scope, target, campaignId, null, controller.signal);
      } finally {
        if (connecting.get(scope.networkScopeId) === controller)
          connecting.delete(scope.networkScopeId);
      }
    },
    current(networkScopeId: string) {
      const c = channels.get(networkScopeId)?.channel;
      return c !== undefined && !c.closed ? c : null;
    },
    lostReadChannel(networkScopeId: string, channel: CampaignPeerClientChannel, error: unknown) {
      return (
        channel.closed &&
        channels.get(networkScopeId)?.channel === channel &&
        (transportFailure(error) ||
          (error instanceof LocalNetworkPeerError && error.code === 'PEER_UNAVAILABLE'))
      );
    },
    call,
    async deliverLaneBinding(
      scope: LocalNetworkScope,
      outbox: LocalRequestLaneBindingOutbox,
    ): Promise<DeviceAdmissionPeerResponse> {
      owned(scope);
      const saved = readLocalRequestLaneBinding(d.database, scope, outbox.requestId);
      if (saved === null || canonicalPostSaveJson(saved) !== canonicalPostSaveJson(outbox))
        return fail('UNCONFIRMED_OUTCOME');
      // The writer already replays the original own entry/SUBMIT prefix; a new browser lane is not evidence.
      return call(scope, saved.request);
    },
    async recoverLaneBinding(
      scope: LocalNetworkScope,
      outbox: LocalRequestLaneBindingOutbox,
    ): Promise<DeviceAdmissionPeerResponse> {
      owned(scope);
      const saved = readLocalRequestLaneBinding(d.database, scope, outbox.requestId);
      if (saved === null || canonicalPostSaveJson(saved) !== canonicalPostSaveJson(outbox))
        return fail('UNCONFIRMED_OUTCOME');
      return call(scope, {
        schemaVersion: 1,
        operation: 'DEVICE_REQUEST_RECOVER',
        requestId: saved.requestId,
        technicalSessionId: saved.request.technicalSessionId,
        submitCommandId: saved.request.submitCommandId,
      });
    },
    async deliver(
      scope: LocalNetworkScope,
      outbox: LocalNetworkOutbox,
    ): Promise<DeviceAdmissionPeerResponse> {
      if (
        outbox.ownerDeviceId !== scope.ownerDeviceId ||
        outbox.networkScopeId !== scope.networkScopeId
      )
        return fail('PEER_UNAVAILABLE');
      const intent = outbox.intent;
      if (intent.operation !== 'SUBMIT') {
        const command = decodeDeviceAdmissionPeerCommand(intent.semanticBodyJson, limits);
        if (
          command.operation !==
            (intent.operation === 'OPEN' ? 'CONNECTION_OPEN' : 'DEVICE_REQUEST_CANCEL') ||
          command.commandId !== intent.commandId
        )
          return fail('UNCONFIRMED_OUTCOME');
        return call(scope, command);
      }
      const body = Buffer.from(canonicalPostSaveJson(intent.batch), 'utf8');
      if (body.length > limits.maxSubmitBodyBytes) return fail('UNCONFIRMED_OUTCOME');
      const batch = intent.batch;
      const begin = await call(scope, {
        schemaVersion: 1,
        operation: 'DEVICE_REQUEST_BEGIN',
        commandId: intent.commandId,
        requestId: intent.requestId,
        technicalSessionId: batch.technicalSessionId,
        connectionRevision: batch.connectionRevision,
        campaignCheckpointSha256: batch.campaignProof.checkpointSha256,
        candidates: batch.candidates.map((c) => ({
          descriptor: c.descriptor,
          witnessSha256: c.witnessSha256,
          witnessByteLength: c.byteLength,
        })),
        submitBodySha256: postSaveSha256(body),
        submitBodyByteLength: body.length,
      });
      if (begin.outcome !== 'TRANSFER_READY') return begin;
      if (begin.nextChunkIndex !== 0 || begin.receivedBytes !== 0)
        return fail('UNCONFIRMED_OUTCOME');
      let index = 0,
        offset = 0;
      while (offset < body.length) {
        const chunk = body.subarray(offset, offset + limits.maxChunkBytes);
        const response = await call(scope, {
          schemaVersion: 1,
          operation: 'DEVICE_REQUEST_CHUNK',
          transferId: begin.transferId,
          chunkIndex: index,
          bytesBase64: chunk.toString('base64'),
        });
        if (response.outcome !== 'CHUNK_ACCEPTED') return response;
        offset += chunk.length;
        if (
          response.transferId !== begin.transferId ||
          response.chunkIndex !== index ||
          response.nextChunkIndex !== index + 1 ||
          response.receivedBytes !== offset
        )
          return fail('UNCONFIRMED_OUTCOME');
        index++;
      }
      return call(scope, {
        schemaVersion: 1,
        operation: 'DEVICE_REQUEST_COMMIT',
        transferId: begin.transferId,
      });
    },
    async recover(
      scope: LocalNetworkScope,
      outbox: LocalNetworkOutbox,
      readChannel?: CampaignPeerClientChannel,
    ): Promise<DeviceAdmissionPeerResponse> {
      const intent = outbox.intent;
      if (
        readChannel !== undefined &&
        (intent.operation !== 'SUBMIT' ||
          intent.batch.schemaVersion !== 2 ||
          outbox.acknowledgementOrNull?.operation !== 'SUBMIT')
      )
        return fail('UNCONFIRMED_OUTCOME');
      if (
        outbox.ownerDeviceId !== scope.ownerDeviceId ||
        outbox.networkScopeId !== scope.networkScopeId
      )
        return fail('PEER_UNAVAILABLE');
      if (intent.operation === 'OPEN')
        return call(scope, {
          schemaVersion: 1,
          operation: 'CONNECTION_RECOVER',
          commandId: intent.commandId,
          attemptId: intent.attemptId,
          semanticBodySha256: outbox.semanticBodySha256,
        });
      const current = readLocalNetworkApplication(d.database, scope);
      const submitCommandId =
        intent.operation === 'SUBMIT' ? intent.commandId : current.requestOrNull?.submitCommandId;
      if (submitCommandId === undefined) return fail('UNCONFIRMED_OUTCOME');
      return call(
        scope,
        {
          schemaVersion: 1,
          operation: 'DEVICE_REQUEST_RECOVER',
          requestId: intent.requestId,
          technicalSessionId:
            intent.operation === 'SUBMIT'
              ? intent.batch.technicalSessionId
              : intent.technicalSessionId,
          submitCommandId,
        },
        readChannel,
      );
    },
    closeScope,
    close() {
      if (closed) return;
      closed = true;
      for (const id of new Set([...channels.keys(), ...connecting.keys()])) closeScope(id);
    },
  };
}
