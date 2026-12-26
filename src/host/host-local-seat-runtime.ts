import { campaignArchiveViewValue, archiveViewActions } from '@shared/campaign-archive.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  createLocalImportHandoff,
  importCapabilities,
  importedSeat,
  type HostImportDependencies,
} from './local-import-handoff.js';
import { reconnectFingerprint } from '../shared/reconnect-fingerprint.js';
import type Database from 'better-sqlite3';
import type { ActionKey } from '@generated/types/atlas.js';
import {
  HOST_OWNER_BIND_FINALS,
  HOST_OWNER_PROFILE_CREATE,
  HOST_SEAT_ACK,
  nativeGmArtRequestId,
  hostSeatAckPayloadValue,
  hostSeatViewValue,
  hostOwnerBindPayloadValue,
  type HostBindingFinal,
  type HostBindingRow,
  type HostSeatEntry,
  type HostSeatApplicant,
  type HostSeatControlV3Message,
} from '../shared/host-seat.js';
import type {
  JsonObject,
  WorkflowCommandId,
  WorkflowCommandCapabilityId,
  CommandReceipt,
} from '../shared/wire-protocol.js';
import type { NetworkWorkflowRequest } from '../shared/network-application.js';
import { isCampaignLobbyGmForm } from '../shared/campaign-lobby.js';
import type {
  FormActionIntentV2Message,
  PresentationAssignmentReason,
  ProjectionSnapshotV2Message,
} from '../shared/wire-v2-protocol.js';
import { loadDeviceId } from '../persistence/index.js';
import { readDeviceInstallationIdentity } from '../persistence/network-installation-identity.js';
import {
  readCampaignCreationCursor,
  readCampaignCreationCommand,
  readCampaignCreationOrigin,
  readActiveLocalGmContext,
  type GmRequestReviewScope,
} from '../persistence/campaign-creation.js';
import { readHostLocalRoster } from '../persistence/local-seat-roster.js';
import {
  readCampaignFinish,
  readLaterFinishedVisit,
  verifiedCampaignFinish,
} from '../persistence/campaign-finish.js';
import { NetworkApplicationStoreError } from '../persistence/network-local-application.js';
import {
  readHostLocalSeatHandoff,
  restoreHostImportCurtain,
  markHostImportDelivered,
  readHostImportAck,
  hostLocalSeatPresentAtStartup,
  openHostLocalSeatSetup,
  createHostSeatProfile,
  selectHostSeatProfile,
  selectHostLocalFinals,
  beginHostLocalSeatHandoff,
  ackHostLocalSeatHandoff,
  selectHostBindingFinals,
  bindHostLocalFinals,
  deferHostLocalBinding,
  resumeHostLocalBinding,
  readHostBindingContinuations,
  readHostBindingReceiptForSelector,
  hostLocalCampaignBoundarySafe,
  hostLocalProfileCanReenter,
  hostLocalProfileHasPendingImport,
  readHostLocalCampaignRelease,
  readHostLocalProfileScope,
  readHostLocalTerminalApplicant,
  readHostLocalTerminalApplicants,
  readHostLocalTerminalTarget,
  hostLocalProfileReturnedBeforeSubmit,
  readHostLocalOwnedCharacters,
  readHostLocalSelectedFinals,
  promoteHostLocalSeat,
  returnHostSeatSetup,
  cancelHostLocalCandidateCurtain,
  markHostLocalGmDestination,
  type HostLocalSeatHandoff,
  type HostLocalSeatTarget,
  type HostSeatOrigin,
  type HostSeatRequest,
} from '../persistence/host-local-seat.js';
import type { CampaignConnection } from './campaign-creation.js';
import { validateMasterSecretVerifier } from './campaign-secret.js';
import {
  checkpointRefusal,
  checkpointRelevant,
  type LocalNetworkClientMessage,
  type LocalNetworkHostMessage,
  type LocalNetworkConnection,
  type createLocalNetworkRuntime,
} from './network-application.js';
import {
  hostPlayerPayload,
  hostSeatLayer,
  hostSeatRecipient,
  hostSeatSnapshot,
  hostSeatVector,
} from './host-local-seat-presentation.js';

type Snapshot = ProjectionSnapshotV2Message;
type Reason = PresentationAssignmentReason;
type RestoreReason = Exclude<Reason, 'ADDRESSABLE_ROUTE'>;
type Grant =
  | { role: 'LEGACY' }
  | { role: 'WAITING' }
  | { role: 'SELECTOR' }
  | {
      role: 'GM';
      gmContextId: string;
      campaignId: string;
      released?: {
        cursor: ReturnType<typeof readCampaignCreationCursor>;
        masterAuthorityRevision: number;
      };
    }
  | {
      role: 'CANDIDATE';
      targetLocalOwnerId: string;
      candidateAckReceiptId: string;
      handoffId: string;
      networkScopeIdOrNull: string | null;
    }
  | { role: 'PLAYER'; targetLocalOwnerId: string; networkScopeId: string; seatId: string };
export interface HostSeatClient {
  readonly network: LocalNetworkConnection;
  readonly campaign: CampaignConnection;
  readonly trusted: () => boolean;
  readonly supports?: (id: WorkflowCommandCapabilityId) => boolean;
  readonly retryHandoff?: () => void;
  readonly send: (message: LocalNetworkHostMessage) => void;
  readonly revoke: (scope: 'CONNECTION' | 'HANDOFF') => void;
  readonly characterContextId: () => string | null;
  readonly recoverArchive?: (
    ids: readonly string[],
    requestId: string,
  ) => Promise<{ target: Snapshot; receipt: CommandReceipt } | null>;
  readonly replayReceipts: (
    role: 'GM' | 'CANDIDATE',
    ids: readonly string[],
  ) => readonly CommandReceipt[];
  readonly capabilities: (
    role: 'GM' | 'SELECTOR' | 'CANDIDATE' | 'PLAYER' | null,
  ) => readonly WorkflowCommandId[];
  readonly restoreGm: (
    origin: HostSeatOrigin,
    formId: string,
    correlationId: string,
    reason: RestoreReason,
  ) => Promise<Snapshot>;
  readonly watchGm?: () => void;
  readonly openOwnedLibrary: (
    ownerId: string,
    correlationId: string,
    reason: RestoreReason,
  ) => Promise<Snapshot>;
}
function deliverySource(view: Snapshot) {
  const base = view.presentation.base,
    p = base.roleFilteredPayload;
  const badge = view.presentation.layers.find((l) => l.formId === 'PLY-029')?.roleFilteredPayload;
  const hostView = badge?.['hostSeatView'] === 'ACTIVE' ? hostSeatViewValue(badge) : null;
  return {
    formId: base.formId,
    revision: view.revisions.projectionRevision,
    importIds:
      hostView?.hostSeatView === 'ACTIVE'
        ? (hostView.imports ?? []).map((row) => row.ownerClaimReceiptId)
        : [],
    virtual: typeof p['hostSeatView'] === 'string',
    selectorRows: p['hostSeatView'] === 'BIND_SELECTOR' ? selectorRowsFromPayload(p) : null,
    terminalResultReadOnly:
      hostView?.hostSeatView === 'ACTIVE' && hostView.terminalResultReadOnly === true,
    campaignId: typeof p['campaignId'] === 'string' ? p['campaignId'] : null,
    campaignArt:
      typeof p['campaignArtChecksumOrNull'] === 'string' ? p['campaignArtChecksumOrNull'] : null,
    applicantIds:
      hostView?.hostSeatView === 'ACTIVE'
        ? (hostView.applicants ?? []).map((x) => x.requestId)
        : [],
    forms: [base, ...view.presentation.layers].map((f) => ({
      id: f.formId,
      actions: f.availableActionKeys,
    })),
  };
}
function selectorRowsFromPayload(payload: JsonObject): readonly HostBindingRow[] {
  const view = hostSeatViewValue(payload);
  return view.hostSeatView === 'BIND_SELECTOR' ? view.rows : denied();
}
function descriptor(row: HostBindingRow): HostBindingFinal {
  const { sourceUuid, finalSnapshotVersion, metadataRevision, candidateSnapshotChecksum } = row;
  return { sourceUuid, finalSnapshotVersion, metadataRevision, candidateSnapshotChecksum };
}
type NativeOrigin = { formId: string; revision: number };
type ConnectionState = {
  delivered: boolean;
  hostWorkflows: readonly WorkflowCommandId[];
  proof: string | null;
  bindReplayProof: string | null;
  acknowledgedProof: string | null;
  last: ReturnType<typeof deliverySource> | null;
  addressed: string | null;
  manageOrigin: HostSeatOrigin | null;
  nativeGm: {
    previous: NonNullable<ReturnType<typeof readHostLocalCampaignRelease>>;
    requestId: string;
  } | null;
  nativeOrigin: NativeOrigin | null;
};
class HostSeatPublicationError extends Error {}
const denied = (): never => {
  throw new NetworkApplicationStoreError('UNAVAILABLE');
};
const digest = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
function profileId(commandId: string): string {
  const b = Buffer.from(digest('host-local-profile\0' + commandId), 'hex');
  b[6] = (b[6]! & 15) | 64;
  b[8] = (b[8]! & 63) | 128;
  const id = b.subarray(0, 16).toString('hex');
  return (
    id.slice(0, 8) +
    '-' +
    id.slice(8, 12) +
    '-' +
    id.slice(12, 16) +
    '-' +
    id.slice(16, 20) +
    '-' +
    id.slice(20)
  );
}
type Dependencies = {
  db: Database.Database;
  imports?: HostImportDependencies;
  network: ReturnType<typeof createLocalNetworkRuntime>;
  heldNetworkConfiguration: (id: string) => { hostAddress: string; hostPort: number } | null;
  conflictingOperationPending: (id: string) => boolean;
  projectedOperationPending?: (id: string) => boolean;
  confirmsNativeGm?: (client: HostSeatClient, contextId: string) => boolean;
  readApplicant: (origin: HostSeatOrigin, requestId: string) => HostSeatRequest | null;
  readScene: (origin: HostSeatOrigin) => { sceneId: string; included: readonly string[] } | null;
  listUnassignedBindingFinals?: () => readonly HostBindingRow[];
  readUnassignedBindingFinal?: (sourceUuid: string) => HostBindingRow;
};

export function createHostLocalSeatRuntime(d: Dependencies) {
  const db = d.db,
    owner = () => loadDeviceId(db);
  // Match the native projection when showing actions. Handoff and every
  // actual operation still check the full queue via conflictingOperationPending.
  const projectedOperationPending = d.projectedOperationPending ?? d.conflictingOperationPending;
  let enabled = hostLocalSeatPresentAtStartup(db),
    epoch = 0;
  let state: HostLocalSeatHandoff | null = enabled ? readHostLocalSeatHandoff(db, owner()) : null;
  const sockets = new Map<HostSeatClient, ConnectionState>();
  const imports = d.imports ? createLocalImportHandoff(db, d.imports) : null;
  const fresh = () => (state = readHostLocalSeatHandoff(db, owner()));
  function entry(c: HostSeatClient) {
    let item = sockets.get(c);
    if (!item) {
      item = {
        delivered: false,
        proof: null,
        bindReplayProof: null,
        acknowledgedProof: null,
        last: null,
        addressed: null,
        manageOrigin: null,
        nativeGm: null,
        nativeOrigin: null,
        hostWorkflows: [],
      };
      sockets.set(c, item);
    }
    return item;
  }
  function authority(c: HostSeatClient): Grant {
    if (!enabled) return { role: 'LEGACY' };
    const binding = sockets.get(c);
    const native = binding?.manageOrigin;
    if (
      c.trusted() &&
      binding?.nativeGm &&
      native &&
      state?.active?.kind === 'GM' &&
      isDeepStrictEqual(binding.nativeGm.previous.origin, state.active.origin) &&
      (c.campaign.gmLocalContextId === native.gmContextId || c.campaign.gmLocalContextId === null)
    ) {
      const { gmContextId, campaignId } = native;
      if (c.campaign.gmLocalContextId === gmContextId && currentOrigin(native))
        return { role: 'GM', gmContextId, campaignId };
      // The earlier seat release and the native GM's later visit are separate
      // proofs. Losing either must fence this socket before message dispatch.
      try {
        const released = releasedGm(state);
        if (released && nativeMenuCampaign(c, state, gmContextId) === campaignId)
          return { role: 'GM', gmContextId, campaignId, released };
      } catch {
        return { role: 'WAITING' };
      }
    }
    const k = binding?.proof;
    if (!c.trusted() || !state || !k || k !== state.activeProof || !state.active)
      return { role: 'WAITING' };
    const t = state.active;
    if (!currentOrigin(t.origin)) {
      const released = verifiedReleaseGrant(state);
      if (!released) return { role: 'WAITING' };
      return {
        role: 'GM',
        gmContextId: t.origin.gmContextId,
        campaignId: t.origin.campaignId,
        released,
      };
    }
    if (t.kind === 'SELECTOR') return { role: 'SELECTOR' };
    if (t.kind === 'GM')
      return { role: 'GM', gmContextId: t.origin.gmContextId, campaignId: t.origin.campaignId };
    if (t.kind === 'CANDIDATE')
      return {
        role: 'CANDIDATE',
        targetLocalOwnerId: t.profile.targetLocalOwnerId,
        handoffId: state.activeHandoffIdOrNull ?? denied(),
        candidateAckReceiptId: state.candidateAckReceiptIdOrNull ?? denied(),
        networkScopeIdOrNull:
          t.imported || state.candidateSelectionOrNull?.formId === 'NET-003'
            ? t.networkScopeIdOrNull
            : null,
      };
    return {
      role: 'PLAYER',
      targetLocalOwnerId: t.profile.targetLocalOwnerId,
      networkScopeId: t.networkScopeId,
      seatId: t.localControllerSeatId,
    };
  }
  function currentOrigin(origin: HostSeatOrigin) {
    const device = owner();
    if (readActiveLocalGmContext(db, device)?.gmLocalContextId !== origin.gmContextId) return false;
    const cursor = readCampaignCreationCursor(db, origin.gmContextId);
    return (
      cursor.ownerDeviceId === device &&
      ['QUEUE', 'ADMISSION', 'CAMPAIGN'].includes(cursor.kind) &&
      cursor.targetId === origin.campaignId
    );
  }
  function checkOrigin(origin: HostSeatOrigin) {
    if (!currentOrigin(origin)) denied();
  }
  // The menu and its drafts belong to the GM installation, not to the archived
  // campaign. Never treat this exception as authority to switch seats or read art.
  function verifiedReleaseGrant(s: HostLocalSeatHandoff) {
    // Transport routing asks for a grant before the guarded message handler.
    // A damaged release must fence the socket here. Explicit recovery still
    // checks the original evidence with releasedGm and reports its refusal.
    try {
      return releasedGm(s);
    } catch {
      return null;
    }
  }
  function releasedGm(s: HostLocalSeatHandoff) {
    if (s.active?.kind !== 'GM' || !s.activeProof || s.pending || s.setupOrNull) return null;
    const device = owner();
    const { origin } = s.active;
    const context = readActiveLocalGmContext(db, device);
    if (context?.gmLocalContextId !== origin.gmContextId) return null;
    const cursor = readCampaignCreationCursor(db, origin.gmContextId);
    if (
      cursor.ownerDeviceId !== device ||
      (cursor.kind !== 'MENU' && cursor.kind !== 'DRAFT') ||
      readHostLocalSeatHandoff(db, device).activeProof !== s.activeProof
    )
      return null;
    const release = confirmedRelease(origin);
    if (!release || release.masterProfileId !== context.masterProfileId) return null;
    return { cursor, masterAuthorityRevision: release.masterAuthorityRevision };
  }
  function confirmedRelease(origin: HostSeatOrigin) {
    const ownerDeviceId = owner();
    const previous = readHostLocalCampaignRelease(db, ownerDeviceId, origin);
    if (!previous) return null;
    const saved = verifiedCampaignFinish(db, {
      ownerDeviceId,
      gmLocalContextId: origin.gmContextId,
      campaignId: origin.campaignId,
    });
    if (!saved) return null;
    return {
      previous,
      masterProfileId: saved.masterProfileId,
      masterAuthorityRevision: saved.masterAuthorityRevision,
    };
  }
  function nativeMenuCampaign(c: HostSeatClient, s: HostLocalSeatHandoff, contextId: string) {
    if (
      !c.trusted() ||
      c.network.networkScopeId !== null ||
      d.network.ordinaryParticipant(c.network) ||
      s.active?.kind !== 'GM' ||
      s.active.origin.gmContextId !== contextId ||
      s.pending ||
      s.setupOrNull
    )
      return null;
    return readLaterFinishedVisit(db, {
      ownerDeviceId: owner(),
      gmLocalContextId: contextId,
      campaignId: s.active.origin.campaignId,
    });
  }
  function safe(origin: HostSeatOrigin) {
    checkOrigin(origin);
    if (
      !d.heldNetworkConfiguration(origin.campaignId) ||
      d.conflictingOperationPending(origin.campaignId)
    )
      denied();
  }
  function roster(s: HostLocalSeatHandoff, origin: HostSeatOrigin): HostSeatEntry[] {
    return readHostLocalRoster(db, owner(), origin.campaignId).map(
      ({ binding, profileOwnerId }, i) => {
        const profile = s.profiles.find((p) => p.targetLocalOwnerId === profileOwnerId) ?? denied();
        return { ...profile, localControllerSeatId: binding.localControllerSeatId, ordinal: i + 1 };
      },
    );
  }
  function player(s: HostLocalSeatHandoff, origin: HostSeatOrigin, seatId: string) {
    const row =
      readHostLocalRoster(db, owner(), origin.campaignId).find(
        (r) => r.binding.localControllerSeatId === seatId,
      ) ?? denied();
    return playerFromRosterRow(s, origin, row);
  }
  function playerFromRosterRow(
    s: HostLocalSeatHandoff,
    origin: HostSeatOrigin,
    row: ReturnType<typeof readHostLocalRoster>[number],
  ): Extract<HostLocalSeatTarget, { kind: 'PLAYER' }> {
    const profile = s.profiles.find((p) => p.targetLocalOwnerId === row.profileOwnerId) ?? denied();
    const scope = { ownerDeviceId: owner(), networkScopeId: row.binding.networkScopeId };
    if (!row.imported) d.network.hostScopeIdle(scope);
    const currentScene = d.readScene(origin);
    const scene = currentScene?.included.includes(row.binding.campaignCharacterId)
      ? currentScene.sceneId
      : null;
    return {
      kind: 'PLAYER',
      origin,
      profile,
      networkScopeId: scope.networkScopeId,
      localControllerSeatId: row.binding.localControllerSeatId,
      ...(row.imported ? { imported: row.imported } : {}),
      admissionReceiptId: row.binding.admissionReceiptId,
      destinationFormId: scene === null ? 'NET-006' : 'PLY-001',
      sceneIdOrNull: scene,
    };
  }
  function applicant(
    s: HostLocalSeatHandoff,
    origin: HostSeatOrigin,
    id: string,
    verifyTerminalDecision = false,
  ): Extract<HostLocalSeatTarget, { kind: 'CANDIDATE' }> | null {
    const retired = readHostLocalTerminalApplicants(db, owner(), origin.campaignId).find(
      (row) => row.requestId === id,
    );
    if (retired) {
      const target =
        (verifyTerminalDecision
          ? readHostLocalTerminalApplicant(db, owner(), retired.ownerId, origin.campaignId, id)
              ?.target
          : readHostLocalTerminalTarget(db, owner(), retired.ownerId, origin.campaignId, id)) ??
        denied();
      if (
        !isDeepStrictEqual(target.origin, origin) ||
        !s.profiles.some((profile) => isDeepStrictEqual(profile, target.profile))
      )
        return denied();
      return target;
    }
    const request = d.readApplicant(origin, id);
    if (!request) return null;
    for (const profile of s.profiles) {
      const link = readHostLocalProfileScope(
        db,
        owner(),
        profile.targetLocalOwnerId,
        origin.campaignId,
      );
      if (!link) continue;
      const app = d.network.hostScopeIdle({
        ownerDeviceId: owner(),
        networkScopeId: link.networkScopeId,
      });
      if (
        app.requestOrNull?.requestId === id &&
        app.requestOrNull.submitReceiptId === request.submitReceiptId &&
        app.sessionOrNull?.technicalSessionId === request.technicalSessionId
      ) {
        return {
          kind: 'CANDIDATE',
          origin,
          profile,
          networkScopeIdOrNull: link.networkScopeId,
          requestOrNull: request,
        };
      }
    }
    return null;
  }
  function verifyTarget(s: HostLocalSeatHandoff, t: HostLocalSeatTarget) {
    safe(t.origin);
    if (t.kind === 'CANDIDATE' && t.basis === 'EXISTING_OWNER_LIBRARY') {
      readCampaignCreationOrigin(db, t.origin.gmContextId, t.origin.campaignId, (binding) => {
        validateMasterSecretVerifier(binding.verifier);
      });
      if (
        !hostLocalProfileCanReenter(db, owner(), t.profile.targetLocalOwnerId, t.origin.campaignId)
      )
        denied();
    }
    if (
      t.kind === 'GM' &&
      ['GM-001', 'NET-016'].includes(t.destinationFormId) &&
      (d.readScene(t.origin) === null) !== (t.destinationFormId === 'NET-016')
    )
      return denied();
    if (t.kind === 'PLAYER' && !isDeepStrictEqual(player(s, t.origin, t.localControllerSeatId), t))
      denied();
    if (
      t.kind === 'CANDIDATE' &&
      t.requestOrNull &&
      !isDeepStrictEqual(applicant(s, t.origin, t.requestOrNull.requestId, true), t)
    )
      denied();
  }
  function terminalResult(t: HostLocalSeatTarget | null) {
    if (t?.kind !== 'CANDIDATE' || !t.requestOrNull) return null;
    const record = readHostLocalTerminalApplicant(
      db,
      owner(),
      t.profile.targetLocalOwnerId,
      t.origin.campaignId,
      t.requestOrNull.requestId,
    );
    if (record && !isDeepStrictEqual(record.target, t)) return denied();
    return record;
  }
  function isTerminalSource(t: HostLocalSeatTarget | null) {
    if (t?.kind !== 'CANDIDATE' || !t.requestOrNull) return false;
    const target = readHostLocalTerminalTarget(
      db,
      owner(),
      t.profile.targetLocalOwnerId,
      t.origin.campaignId,
      t.requestOrNull.requestId,
    );
    if (target && !isDeepStrictEqual(target, t)) return denied();
    return target !== null;
  }
  function assign(c: HostSeatClient, view: Snapshot) {
    const binding = entry(c);
    binding.delivered = true;
    const { base, layers, assignment } = view.presentation;
    if (layers[0]?.formId === 'PLY-030' && !binding.hostWorkflows.includes(HOST_SEAT_ACK)) {
      binding.addressed = null;
      view = hostSeatSnapshot(
        { hostSeatView: 'WAITING', revision: view.revisions.projectionRevision },
        assignment.correlationId,
        assignment.reason,
      );
    } else if (
      (base.roleFilteredPayload['hostSeatView'] === 'SETUP' &&
        !binding.hostWorkflows.includes(HOST_OWNER_PROFILE_CREATE)) ||
      (base.roleFilteredPayload['hostSeatView'] === 'BIND_CONFIRM' &&
        !binding.hostWorkflows.includes(HOST_OWNER_BIND_FINALS))
    ) {
      view = {
        ...view,
        presentation: {
          ...view.presentation,
          base: {
            ...base,
            availableActionKeys: base.availableActionKeys.filter(
              (key) => key !== 'APP-003::CTA::011' && key !== 'APP-003::CTA::008',
            ),
          },
        },
      };
    }
    const delivered = deliverySource(view);
    binding.last = delivered;
    try {
      c.send(view);
    } catch (cause) {
      throw new HostSeatPublicationError('Host-local projection publication failed', { cause });
    }
    if (
      delivered.formId !== 'NET-007' ||
      !delivered.terminalResultReadOnly ||
      view.presentation.base.availableActionKeys.includes('NET-007::CTA::005')
    )
      return;
    const issuedEpoch = epoch,
      proof = binding.proof,
      receipt = state?.activeReceiptIdOrNull;
    const campaignId = state?.active?.origin.campaignId;
    if (!proof || !receipt || !campaignId) return;
    d.network.awaitHostReturnBoundary(c.network, () => {
      if (
        epoch !== issuedEpoch ||
        !c.trusted() ||
        sockets.get(c) !== binding ||
        binding.proof !== proof ||
        binding.last !== delivered
      )
        return true;
      if (d.conflictingOperationPending(campaignId)) return false;
      const current = fresh();
      if (
        current.activeProof !== proof ||
        current.activeReceiptIdOrNull !== receipt ||
        current.active?.origin.campaignId !== campaignId
      )
        return true;
      const archived = terminalResult(current.active);
      if (
        !archived ||
        c.network.networkScopeId !== archived.target.networkScopeIdOrNull ||
        c.network.contextId !== archived.target.profile.targetLocalOwnerId
      )
        return true;
      const id =
        'network-owner-view:' +
        digest(JSON.stringify([receipt, delivered.revision, 'NET-007::CTA::005']));
      const native = d.network.hostTerminalSnapshot(
        c.network,
        archived,
        'NET-007',
        id,
        'HOST_SYSTEM_EVENT',
      );
      const next = decorate(c, native, true) ?? denied();
      assign(c, next);
      return true;
    });
  }
  function neutral(c: HostSeatClient, s: HostLocalSeatHandoff, id: string, reason: RestoreReason) {
    const pending = s.pending;
    entry(c).addressed = pending?.handoffId ?? null;
    if (!pending) {
      const continuations = neutralContinuations(c, s);
      if (continuations.length)
        return hostSeatSnapshot(
          { hostSeatView: 'DEFERRED', revision: s.revision, continuations },
          id,
          reason,
          ['PLY-030::CTA::007'],
        );
      return hostSeatSnapshot({ hostSeatView: 'WAITING', revision: s.revision }, id, reason);
    }
    const target = hostSeatRecipient(pending.target);
    const returning =
      pending.importPhase === 'GM_RETURN' ||
      (pending.target.kind === 'GM' && pending.target.destinationFormId === 'CMP-009');
    const phase =
      pending.target.kind === 'SELECTOR'
        ? 'SELECTOR'
        : pending.pendingContinuationId
          ? 'TARGET'
          : pending.bindingPhase;
    return hostSeatSnapshot(
      {
        hostSeatView: 'CURTAIN',
        revision: s.revision,
        handoffId: pending.handoffId,
        signedReturnContext: pending.signedReturnContext,
        target,
        ...(phase ? { bindingPhase: phase } : {}),
        ...(pending.importPhase ? { importPhase: pending.importPhase } : {}),
        decision: returning ? 'RETURN_INITIATOR' : 'ACTIVATE_TARGET',
      },
      id,
      reason,
      pending.importPhase === 'GM_RETURN'
        ? ['PLY-030::CTA::002']
        : pending.importPhase === 'CLAIM'
          ? ['PLY-030::CTA::001', 'PLY-030::CTA::008']
          : pending.importPhase === 'ADMISSION'
            ? ['PLY-030::CTA::001']
            : returning
              ? ['PLY-030::CTA::006']
              : phase === 'SELECTOR'
                ? ['PLY-030::CTA::003', 'PLY-030::CTA::008']
                : phase === 'TARGET'
                  ? ['PLY-030::CTA::004', 'PLY-030::CTA::005']
                  : pending.target.kind === 'CANDIDATE' && !pending.target.requestOrNull
                    ? ['PLY-030::CTA::004', 'PLY-030::CTA::008']
                    : ['PLY-030::CTA::001'],
    );
  }
  function neutralContinuations(c: HostSeatClient, s: HostLocalSeatHandoff) {
    if (
      s.pending ||
      s.setupOrNull ||
      s.active?.kind !== 'GM' ||
      s.active.destinationFormId !== 'CMP-009' ||
      !s.activeProof ||
      !s.bindingContinuations.length ||
      !c.trusted()
    )
      return [];
    for (const [other, binding] of sockets)
      if (
        other.trusted() &&
        (binding.proof === s.activeProof || binding.acknowledgedProof === s.activeProof)
      )
        return [];
    try {
      safe(s.active.origin);
      return readHostBindingContinuations(db, owner(), s.active.origin);
    } catch (error) {
      if (error instanceof NetworkApplicationStoreError) return [];
      throw error;
    }
  }
  function revokeClient(
    socket: HostSeatClient,
    b: ConnectionState,
    scope: 'CONNECTION' | 'HANDOFF',
  ) {
    b.last = null;
    b.proof = null;
    b.bindReplayProof = null;
    b.acknowledgedProof = null;
    b.addressed = null;
    b.manageOrigin = null;
    b.nativeGm = null;
    b.nativeOrigin = null;
    const negotiatedAck = b.hostWorkflows.includes(HOST_SEAT_ACK);
    socket.revoke(scope);
    b.hostWorkflows =
      negotiatedAck && socket.capabilities(null).includes(HOST_SEAT_ACK) ? [HOST_SEAT_ACK] : [];
  }
  function revoke(except?: HostSeatClient) {
    ++epoch;
    for (const [socket, b] of sockets) if (socket !== except) revokeClient(socket, b, 'HANDOFF');
  }
  function broadcast(s: HostLocalSeatHandoff, except: HostSeatClient, id: string) {
    for (const socket of sockets.keys())
      if (socket !== except && socket.trusted())
        assign(socket, neutral(socket, s, id, 'HOST_SYSTEM_EVENT'));
  }
  function setup(s: HostLocalSeatHandoff, id: string, reason: RestoreReason) {
    const prep = s.setupOrNull ?? denied();
    const bindingExisting = prep.mode === 'BIND_EXISTING';
    const profiles = s.profiles.filter(
      (p) =>
        !hostLocalProfileHasPendingImport(
          db,
          owner(),
          p.targetLocalOwnerId,
          prep.origin.campaignId,
        ),
    );
    const keys: ActionKey[] = ['APP-003::CTA::010', 'APP-003::CTA::011'];
    if (bindingExisting) {
      if (prep.selectedProfileOrNull) {
        keys.unshift('APP-003::CTA::007');
        if (
          hostLocalProfileCanReenter(
            db,
            owner(),
            prep.selectedProfileOrNull.targetLocalOwnerId,
            prep.origin.campaignId,
          )
        )
          keys.push('APP-003::CTA::015');
      }
    } else {
      keys.unshift('APP-003::CTA::005');
      if (roster(s, prep.origin).length === 0) keys.push('APP-003::CTA::004');
    }
    if (profiles.length) keys.push('APP-003::CTA::012');
    if (
      prep.selectedProfileOrNull &&
      !readHostLocalOwnedCharacters(db, owner(), prep.selectedProfileOrNull.targetLocalOwnerId)
        .length &&
      !readHostLocalProfileScope(
        db,
        owner(),
        prep.selectedProfileOrNull.targetLocalOwnerId,
        prep.origin.campaignId,
      )
    )
      keys.push('APP-003::CTA::013');
    return hostSeatSnapshot(
      {
        hostSeatView: 'SETUP',
        ...(bindingExisting ? { bindingExisting: true as const } : {}),
        revision: s.revision,
        profiles: profiles.map((p) => ({ ...p })),
        selectedProfileOrNull: prep.selectedProfileOrNull && { ...prep.selectedProfileOrNull },
      },
      id,
      reason,
      keys,
    );
  }
  function bindingSelector(s: HostLocalSeatHandoff, id: string, reason: RestoreReason) {
    const t = s.active,
      selector = s.selectorOrNull;
    if (t?.kind !== 'SELECTOR' || !selector) return denied();
    const profile = { ...t.profile };
    const rows = d.listUnassignedBindingFinals?.() ?? denied();
    if (selector.formId === 'APP-003') {
      const selected = selector.selectedFinals.map((expected) =>
        rows.find((row) => isDeepStrictEqual(descriptor(row), expected)),
      );
      // Another operation can retire a row before reconnect. Keep an exit without
      // disclosing its historic identity or silently substituting a new selection.
      if (selected.every((row) => row !== undefined)) {
        const deviceId = owner();
        return hostSeatSnapshot(
          {
            hostSeatView: 'BIND_CONFIRM',
            revision: s.revision,
            profile,
            rows: selected,
            installationId:
              readDeviceInstallationIdentity(db, deviceId)?.keyFingerprintSha256 ?? denied(),
            deviceId,
            selectorHandoffReceiptId: selector.selectorHandoffReceiptId,
            signedReturnContext: selector.signedReturnContext,
            selectionRevision: selector.selectionRevision,
          },
          id,
          reason,
          ['APP-003::CTA::008', 'APP-003::CTA::010'],
        );
      }
    }
    return hostSeatSnapshot(
      {
        hostSeatView: 'BIND_SELECTOR',
        revision: s.revision,
        profile,
        rows: rows.map((row) => ({ ...row })),
        selectedSourceUuids: [],
        selectorHandoffReceiptId: selector.selectorHandoffReceiptId,
      },
      id,
      reason,
      selector.formId === 'APP-004' && rows.length
        ? ['APP-004::CTA::009', 'APP-004::CTA::010']
        : ['APP-004::CTA::010'],
    );
  }
  function manage(
    c: HostSeatClient,
    s: HostLocalSeatHandoff,
    origin: HostSeatOrigin,
    id: string,
    reason: RestoreReason,
  ) {
    checkOrigin(origin);
    const binding = entry(c),
      cursor = readCampaignCreationCursor(db, origin.gmContextId);
    binding.manageOrigin = origin;
    binding.nativeOrigin = { formId: cursor.formId, revision: cursor.revisions.projectionRevision };
    binding.delivered = true;
    const seats = roster(s, origin);
    const safeBindingBoundary =
      d.heldNetworkConfiguration(origin.campaignId) !== null &&
      !d.conflictingOperationPending(origin.campaignId);
    const bindingCanStart =
      safeBindingBoundary &&
      d.listUnassignedBindingFinals &&
      d.readUnassignedBindingFinal &&
      c.supports?.(HOST_OWNER_BIND_FINALS) === true;
    const continuations =
      !binding.nativeGm &&
      safeBindingBoundary &&
      s.active?.kind === 'GM' &&
      s.bindingContinuations.length
        ? readHostBindingContinuations(db, owner(), origin)
        : [];
    const returnedProfiles =
      !binding.nativeGm && s.active?.kind === 'GM' && seats.length < 3
        ? s.profiles
            .filter((profile) =>
              hostLocalProfileReturnedBeforeSubmit(
                db,
                owner(),
                profile.targetLocalOwnerId,
                origin.campaignId,
              ),
            )
            .map((profile) => ({ ...profile }))
        : [];
    return hostSeatSnapshot(
      {
        hostSeatView: 'MANAGE',
        revision: s.revision,
        campaignId: origin.campaignId,
        gmContextId: origin.gmContextId,
        seats,
        ...(continuations.length ? { continuations } : {}),
        ...(returnedProfiles.length ? { returnedProfiles } : {}),
      },
      id,
      reason,
      [
        'CMP-009::CTA::001',
        ...(!binding.nativeGm && seats.length < 3 ? ['CMP-009::CTA::002' as const] : []),
        ...(bindingCanStart ? ['CMP-009::CTA::005' as const] : []),
        ...(continuations.length ? ['CMP-009::CTA::006' as const] : []),
        ...(returnedProfiles.length ? ['CMP-009::CTA::004' as const] : []),
      ],
    );
  }
  function currentSelection(s: HostLocalSeatHandoff) {
    const target = s.active;
    if (target?.kind !== 'CANDIDATE') return denied();
    return readHostLocalSelectedFinals(
      db,
      owner(),
      target.profile.targetLocalOwnerId,
      s.candidateSelectionOrNull?.selectedSourceUuids ?? [],
    );
  }
  function admission(s: HostLocalSeatHandoff, id: string, reason: RestoreReason) {
    const t = s.active;
    if (t?.kind !== 'CANDIDATE') return denied();
    const saved = s.candidateSelectionOrNull?.selectedSourceUuids ?? [];
    const selectedSourceUuids = currentSelection(s);
    // A partially restored library needs a new explicit selection before handoff or submission.
    const complete = saved.length === selectedSourceUuids.length;
    const canReturn =
      !s.candidateFromBinding &&
      complete &&
      (t.basis !== 'EXISTING_OWNER_LIBRARY' ||
        hostLocalCampaignBoundarySafe(db, owner(), t.origin.campaignId));
    const keys: ActionKey[] = canReturn ? ['APP-003::CTA::014'] : [];
    if (selectedSourceUuids.length < 3) keys.unshift('APP-003::CTA::001');
    if (complete && selectedSourceUuids.length) keys.push('APP-003::CTA::009');
    return hostSeatSnapshot(
      {
        hostSeatView: 'ADMISSION',
        revision: s.revision,
        profile: { ...t.profile },
        selectedSourceUuids,
      },
      id,
      reason,
      keys,
    );
  }
  function begin(
    c: HostSeatClient,
    s: HostLocalSeatHandoff,
    t: HostLocalSeatTarget,
    id: string,
    reason: RestoreReason = 'FORM_ACTION',
    resumeId?: string,
    retire?: FormActionIntentV2Message,
  ) {
    const held = entry(c).proof;
    if (!held || held !== s.activeProof || !c.trusted()) return denied();
    const source = s.active;
    const sourceScope =
      source?.kind === 'CANDIDATE'
        ? source.networkScopeIdOrNull
        : source?.kind === 'PLAYER'
          ? source.networkScopeId
          : null;
    const check = () => {
      if (!c.trusted() || entry(c).proof !== held) denied();
      verifyTarget(s, t);
      if (sourceScope !== null && !importedSeat(source) && !isTerminalSource(source))
        d.network.hostScopeIdle({ ownerDeviceId: owner(), networkScopeId: sourceScope });
    };
    beginHostLocalSeatHandoff(
      db,
      owner(),
      {
        commandId: 'host-seat-begin:' + id,
        expectedRevision: s.revision,
        activeProof: held,
        target: t,
        ...(retire && (retire.sourceFormId === 'NET-003' || retire.sourceFormId === 'NET-007')
          ? {
              retireReturnFrom: retire.sourceFormId,
              retireNavigation: {
                navigationRequestId: retire.navigationRequestId,
                expectedProjectionRevision: retire.expectedProjectionRevision,
              },
            }
          : {}),
      },
      check,
    );
    const now = fresh();
    revoke();
    broadcast(now, c, id);
    const view = neutral(c, now, resumeId ?? id, resumeId ? 'RECONNECT' : reason);
    if (!resumeId) assign(c, view);
    return view;
  }
  function promote(
    c: HostSeatClient,
    s: HostLocalSeatHandoff,
    view: Snapshot,
  ): HostLocalSeatHandoff {
    const t = s.active;
    if (
      t?.kind !== 'CANDIDATE' ||
      !t.networkScopeIdOrNull ||
      (!['NET-006', 'PLY-001'].includes(view.presentation.base.formId) &&
        !(
          view.presentation.base.formId === 'NET-027' &&
          view.presentation.base.roleFilteredPayload['decision'] === 'ACCEPT'
        ))
    )
      return s;
    const row = readHostLocalRoster(db, owner(), t.origin.campaignId).find(
      (r) =>
        r.binding.networkScopeId === t.networkScopeIdOrNull &&
        r.profileOwnerId === t.profile.targetLocalOwnerId,
    );
    if (!row) return denied();
    const target = playerFromRosterRow(s, t.origin, row);
    promoteHostLocalSeat(
      db,
      owner(),
      {
        commandId: 'host-seat-promote:' + row.binding.admissionReceiptId,
        expectedRevision: s.revision,
        activeProof: s.activeProof,
        target,
      },
      () => {
        if (!c.trusted() || !s.activeProof || entry(c).proof !== s.activeProof) denied();
      },
    );
    return fresh();
  }
  function decorate(
    c: HostSeatClient,
    view: Snapshot,
    terminalResultReadOnly = false,
  ): Snapshot | null {
    const b = entry(c);
    if (!c.trusted()) return null;
    if (b.last?.terminalResultReadOnly && !terminalResultReadOnly) return null;
    if (
      (view.presentation.assignment.reason === 'HOST_SYSTEM_EVENT' ||
        view.presentation.base.formId === 'CMP-010') &&
      b.last?.forms.some(
        (form) => form.id === 'CMP-009' || form.id === 'PLY-027' || form.id === 'PLY-028',
      )
    )
      return null;
    let s = enabled ? fresh() : null;
    // Imported seats never inherit a native candidate, GM or network watcher.
    if (importedSeat(s?.active ?? null)) return null;
    const grant = authority(c),
      base = view.presentation.base,
      p = base.roleFilteredPayload;
    if (grant.role === 'WAITING' || grant.role === 'SELECTOR') return null;
    if (grant.role === 'GM' && grant.released) {
      const current = grant.released;
      // Leaving the menu never delegates local-player privileges to this socket.
      if (
        base.formId === 'APP-001' &&
        current.cursor.kind === 'MENU' &&
        c.campaign.gmLocalContextId === null &&
        view.projectionRole === null &&
        view.presentation.layers.length === 0 &&
        view.presentation.assignment.reason === 'FORM_ACTION' &&
        isDeepStrictEqual(base.availableActionKeys, ['APP-001::CTA::002'])
      ) {
        b.last = deliverySource(view);
        return view;
      }
      const archive =
        base.formId === 'CMP-012' && p['mode'] === 'BROWSE' ? campaignArchiveViewValue(p) : null;
      const exporting =
        base.formId === 'APP-010' &&
        p['ownerContext'] === 'GM_ARCHIVE_EXPORT' &&
        typeof p['archiveId'] === 'string';
      if (
        view.projectionRole !== 'gm' ||
        view.presentation.layers.length !== 0 ||
        (archive
          ? current.cursor.kind !== 'MENU' ||
            !c.campaign.archiveAllowed?.() ||
            view.presentation.assignment.reason !== 'FORM_ACTION' ||
            !isDeepStrictEqual(base.availableActionKeys, archiveViewActions(archive))
          : exporting
            ? current.cursor.kind !== 'MENU' ||
              !c.campaign.archiveAllowed?.() ||
              !c.campaign.executableReview?.includes('UI-CMD-CHAR-EXPORT') ||
              !isDeepStrictEqual(base.availableActionKeys, [
                'APP-010::CTA::003',
                'APP-010::CTA::005',
                ...(c.campaign.executableReview.includes('UI-CMD-IMPORT-SOURCE-PROVE')
                  ? ['APP-010::CTA::006']
                  : []),
              ])
            : base.formId !== current.cursor.formId) ||
        !isDeepStrictEqual(
          exporting ? p['menuRevisions'] : view.revisions,
          current.cursor.revisions,
        ) ||
        (archive ? archive.contextId : p['gmLocalContextId']) !== grant.gmContextId ||
        p['hostDeviceId'] !== current.cursor.ownerDeviceId ||
        (exporting ? p['masterAuthorityRevisionOrNull'] : p['masterAuthorityRevision']) !==
          current.masterAuthorityRevision ||
        (current.cursor.kind === 'DRAFT' && p['campaignDraftId'] !== current.cursor.targetId)
      )
        return null;
    }
    const keys = new Set(base.availableActionKeys);
    const gm = grant.role === 'GM' || (grant.role === 'LEGACY' && view.projectionRole === 'gm');
    if (
      gm &&
      base.formId === 'CMP-008' &&
      view.presentation.layers.length === 0 &&
      p['safeBoundary'] === true &&
      c.campaign.gmLocalContextId !== null &&
      c.campaign.executableReview?.includes(HOST_SEAT_ACK) &&
      c.campaign.executableReview.includes(HOST_OWNER_PROFILE_CREATE)
    )
      keys.add('CMP-008::CTA::001');
    if (
      b.nativeGm &&
      (grant.role !== 'GM' ||
        view.projectionRole !== 'gm' ||
        (!grant.released && p['campaignId'] !== grant.campaignId))
    )
      return null;
    if (
      b.nativeGm &&
      grant.role === 'GM' &&
      base.formId === 'NET-017' &&
      view.presentation.layers.length === 0 &&
      d.heldNetworkConfiguration(grant.campaignId) &&
      !projectedOperationPending(grant.campaignId)
    )
      keys.add('NET-017::CTA::006');
    if (grant.role === 'LEGACY' || b.nativeGm) {
      const result = {
        ...view,
        presentation: { ...view.presentation, base: { ...base, availableActionKeys: [...keys] } },
      };
      b.last =
        gm &&
        (b.nativeGm ||
          base.formId === 'CMP-008' ||
          base.formId === 'CMP-010' ||
          base.formId === 'NET-017')
          ? deliverySource(result)
          : null;
      return result;
    }
    if (!s || !s.active) return null;
    if (gm !== (view.projectionRole === 'gm')) return null;
    if (
      grant.role === 'CANDIDATE' &&
      view.projectionRole === 'player' &&
      grant.networkScopeIdOrNull !== null &&
      (p['networkScopeId'] !== grant.networkScopeIdOrNull ||
        c.network.networkScopeId !== grant.networkScopeIdOrNull)
    )
      return null;
    if (
      grant.role === 'PLAYER' &&
      (p['networkScopeId'] !== grant.networkScopeId ||
        c.network.networkScopeId !== grant.networkScopeId)
    )
      return null;
    if (grant.role === 'CANDIDATE') s = promote(c, s, view);
    const active = s.active ?? denied(),
      origin = active.origin;
    if (
      active.kind === 'PLAYER' &&
      (p['campaignId'] !== origin.campaignId ||
        p['contextId'] !== active.profile.targetLocalOwnerId ||
        p['networkScopeId'] !== active.networkScopeId ||
        p['controllerSeat'] !== active.localControllerSeatId)
    )
      return null;
    if (active.kind === 'CANDIDATE') {
      if (base.formId === 'CHR-040') keys.delete('CHR-040::CTA::002');
      if (base.formId === 'NET-007') keys.delete('NET-007::CTA::003');
      if (base.formId === 'NET-011') keys.delete('NET-011::CTA::005');
    }
    if (gm && c.campaign.gmLocalContextId !== origin.gmContextId) return null;
    const boundary =
      view.presentation.layers.length === 0 && !projectedOperationPending(origin.campaignId);
    let applicants: HostSeatApplicant[] | undefined;
    let deliveries: ReturnType<NonNullable<typeof imports>['applicants']> = [];
    if (boundary) {
      if (gm && base.formId === 'NET-017') {
        keys.add('NET-017::CTA::006');
        applicants = [];
        for (const profile of s.profiles) {
          const link = readHostLocalProfileScope(
            db,
            owner(),
            profile.targetLocalOwnerId,
            origin.campaignId,
          );
          if (!link) continue;
          const app = d.network.hostScopeIdle({
            ownerDeviceId: owner(),
            networkScopeId: link.networkScopeId,
          });
          const id = app.requestOrNull?.requestId;
          if (
            id &&
            d.readApplicant(origin, id)?.submitReceiptId === app.requestOrNull?.submitReceiptId
          )
            applicants.push({ ...profile, requestId: id });
        }
        for (const { requestId, ownerId } of readHostLocalTerminalApplicants(
          db,
          owner(),
          origin.campaignId,
        )) {
          const profile = s.profiles.find((p) => p.targetLocalOwnerId === ownerId) ?? denied();
          if (applicants.some((row) => row.requestId === requestId)) return denied();
          applicants.push({ ...profile, requestId });
        }
        if (applicants.length) keys.add('NET-017::CTA::011');
        if (imports && s.activeReceiptIdOrNull) {
          deliveries = imports.applicants(origin);
          if (deliveries.length) keys.add('NET-017::CTA::012');
        }
      }
      if (
        gm &&
        base.formId === 'NET-016' &&
        p['panelVariant'] === 'PRE_START' &&
        roster(s, origin).length
      )
        keys.add('NET-016::CTA::006');
      if (gm && base.formId === 'GM-001' && roster(s, origin).length) keys.add('GM-001::CTA::012');
      if (
        active.kind === 'PLAYER' &&
        base.formId === 'NET-006' &&
        p['pendingCommandIdOrNull'] == null
      )
        keys.add('NET-006::CTA::005');
      if (
        active.kind === 'PLAYER' &&
        base.formId === 'PLY-001' &&
        p['technicalSessionAvailable'] === true &&
        p['pendingCommandIdOrNull'] === null
      )
        keys.add('PLY-001::CTA::015');
      if (
        active.kind === 'CANDIDATE' &&
        base.formId === 'NET-005' &&
        p['pendingCommandIdOrNull'] == null
      )
        keys.add('NET-005::CTA::004');
      if (
        active.kind === 'CANDIDATE' &&
        base.formId === 'NET-007' &&
        p['pendingCommandIdOrNull'] == null
      )
        keys.add('NET-007::CTA::005');
      if (active.kind === 'CANDIDATE' && base.formId === 'NET-003' && active.networkScopeIdOrNull) {
        const app = d.network.hostScopeIdle({
          ownerDeviceId: owner(),
          networkScopeId: active.networkScopeIdOrNull,
        });
        if (
          app.requestOrNull?.closureOrNull ||
          app.requestReviewOrNull?.requestStatus === 'CANCELLED'
        )
          keys.add('NET-003::CTA::005');
        else if (app.requestOrNull === null) keys.add('NET-003::CTA::004');
      }
    }
    const context = gm
      ? origin.gmContextId
      : (p['contextId'] ?? c.characterContextId() ?? c.network.contextId);
    if (typeof context !== 'string') return null;
    const scope =
      active.kind === 'PLAYER'
        ? active.networkScopeId
        : grant.role === 'CANDIDATE'
          ? grant.networkScopeIdOrNull
          : null;
    const badges =
      s.activeReceiptIdOrNull === null && gm
        ? []
        : [
            hostSeatLayer(
              'PLY-029',
              {
                hostSeatView: 'ACTIVE',
                revision: s.revision,
                target: hostSeatRecipient(active),
                receiptId: s.activeReceiptIdOrNull ?? denied(),
                contextId: context,
                networkScopeIdOrNull: scope,
                ...(terminalResultReadOnly ? { terminalResultReadOnly: true as const } : {}),
                ...(keys.has('NET-016::CTA::006') ? { seats: roster(s, origin) } : {}),
                ...(applicants?.length ? { applicants } : {}),
                ...(deliveries.length ? { imports: deliveries } : {}),
                ...(active.kind === 'CANDIDATE' && base.formId === 'APP-004'
                  ? { selectedSourceUuids: currentSelection(s) }
                  : {}),
              },
              [],
            ),
          ];
    const result = {
      ...view,
      presentation: {
        ...view.presentation,
        base: {
          ...base,
          roleFilteredPayload: active.kind === 'PLAYER' ? hostPlayerPayload(base, active) : p,
          availableActionKeys: [...keys],
        },
        layers: [...view.presentation.layers, ...badges],
      },
    };
    b.last = deliverySource(result);
    return result;
  }
  function licensed(c: HostSeatClient, s: HostLocalSeatHandoff) {
    if (!c.trusted() || !s.activeProof || entry(c).proof !== s.activeProof) return denied();
    checkOrigin((s.setupOrNull ?? s.active ?? denied()).origin);
  }
  function currentNav(c: HostSeatClient, revision: number, key: ActionKey, form?: string) {
    const b = entry(c),
      dest = b.last ?? denied();
    if (
      dest.revision !== revision ||
      !dest.forms.some((x) => (form === undefined || form === x.id) && x.actions.includes(key))
    )
      denied();
    if (dest.virtual && fresh().revision !== dest.revision) return denied();
    if (dest.terminalResultReadOnly) {
      const record = terminalResult(fresh().active) ?? denied();
      if (
        c.network.networkScopeId !== record.target.networkScopeIdOrNull ||
        c.network.contextId !== record.target.profile.targetLocalOwnerId ||
        record.application.projectionRevision !== revision
      )
        return denied();
      return record;
    }
    const source = dest.virtual ? b.nativeOrigin : dest;
    if (!source) return null;
    if (importedSeat(state?.active ?? null)) {
      const last = state ?? denied();
      const preview = (imports ?? denied()).projection(
        last,
        'verify-import-navigation',
        'FORM_ACTION',
        source.formId === 'NET-027' && !dest.forms[0]?.actions.includes('NET-027::CTA::004'),
      );
      if (
        preview.revisions.projectionRevision !== source.revision ||
        preview.presentation.base.formId !== source.formId ||
        !preview.presentation.base.availableActionKeys.includes(
          dest.virtual ? 'PLY-001::CTA::015' : key,
        )
      )
        denied();
      return null;
    }
    if (['CMP-008', 'NET-016', 'NET-017', 'GM-001'].includes(source.formId)) {
      const gmId = c.campaign.gmLocalContextId ?? denied(),
        cursor = readCampaignCreationCursor(db, gmId);
      if (
        cursor.ownerDeviceId !== owner() ||
        cursor.formId !== source.formId ||
        cursor.revisions.projectionRevision !== source.revision
      )
        return denied();
    } else if (['NET-003', 'NET-005', 'NET-006', 'NET-007', 'PLY-001'].includes(source.formId)) {
      if (d.network.currentVector(c.network).projectionRevision !== source.revision)
        return denied();
    }
    return null;
  }
  function gmManage(c: HostSeatClient, id: string, reason: RestoreReason) {
    const s = fresh(),
      b = entry(c),
      base = b.last ?? denied();
    const cid = base.campaignId,
      gmId = c.campaign.gmLocalContextId;
    if (
      !c.trusted() ||
      !gmId ||
      typeof cid !== 'string' ||
      !['LEGACY', 'GM'].includes(authority(c).role)
    )
      return denied();
    const origin = (b.nativeGm ? b.manageOrigin : s.active?.origin) ?? {
      gmContextId: gmId,
      campaignId: cid,
      returnFormId: 'CMP-009',
      gmDeliveryProof: digest(randomUUID()),
    };
    if (gmId !== origin.gmContextId || cid !== origin.campaignId) return denied();
    safe(origin);
    assign(c, manage(c, s, origin, id, reason));
  }
  function activeManage(
    c: HostSeatClient,
    s: HostLocalSeatHandoff,
    id: string,
    reason: RestoreReason,
  ) {
    const gm = s.active;
    if (gm?.kind !== 'GM') return denied();
    const result = manage(c, s, gm.origin, id, reason);
    if (!s.activeReceiptIdOrNull) return result;
    const badge = hostSeatLayer(
      'PLY-029',
      {
        hostSeatView: 'ACTIVE',
        revision: s.revision,
        target: { kind: 'GM' },
        receiptId: s.activeReceiptIdOrNull,
        contextId: gm.origin.gmContextId,
        networkScopeIdOrNull: null,
      },
      [],
    );
    return { ...result, presentation: { ...result.presentation, layers: [badge] } };
  }
  // A delivery key alone cannot follow the cursor into a different campaign.
  // The committed CREATE and its exact first destination must agree as well.
  function createdCampaign(s: HostLocalSeatHandoff, commandId: string) {
    if (s.active?.kind !== 'GM' || s.pending || s.setupOrNull || !s.activeProof) return null;
    const { origin } = s.active;
    const context = readActiveLocalGmContext(db, owner());
    if (context?.gmLocalContextId !== origin.gmContextId) return null;
    const cursor = readCampaignCreationCursor(db, origin.gmContextId);
    if (
      cursor.kind !== 'CAMPAIGN' ||
      cursor.formId !== 'CMP-006' ||
      cursor.targetId === origin.campaignId
    )
      return null;
    const saved = readCampaignCreationCommand(db, origin.gmContextId, commandId);
    if (
      !saved ||
      saved.receipt.result.campaignId !== cursor.targetId ||
      !isDeepStrictEqual(saved.receipt.revisions, cursor.revisions)
    )
      return null;
    const release = confirmedRelease(origin);
    if (!release || context.masterProfileId !== release.masterProfileId) return null;
    return { previous: release.previous, gmContextId: origin.gmContextId, receipt: saved.receipt };
  }
  function acceptCreatedCampaign(c: HostSeatClient, receipt: CommandReceipt) {
    const s = fresh(),
      b = entry(c);
    const created = createdCampaign(s, receipt.commandId);
    if (
      !created ||
      !c.trusted() ||
      !(
        (b.proof && b.proof === s.activeProof) ||
        (b.nativeGm &&
          b.last?.formId === 'CMP-005' &&
          isDeepStrictEqual(b.nativeGm.previous, created.previous) &&
          b.manageOrigin?.gmContextId === created.gmContextId)
      ) ||
      c.campaign.gmLocalContextId !== created.gmContextId ||
      !isDeepStrictEqual(receipt, created.receipt) ||
      !d.confirmsNativeGm?.(c, created.gmContextId)
    )
      return denied();
    const campaignId = created.receipt.result.campaignId;
    if (!d.heldNetworkConfiguration(campaignId)) return denied();
    b.proof = null;
    b.acknowledgedProof = null;
    b.bindReplayProof = null;
    b.last = null;
    b.nativeGm = { previous: created.previous, requestId: receipt.commandId };
    b.manageOrigin = {
      gmContextId: created.gmContextId,
      campaignId,
      returnFormId: 'CMP-009',
      gmDeliveryProof: digest(randomUUID()),
    };
    revoke(c);
    broadcast(s, c, receipt.commandId);
    return epoch;
  }
  async function resumeReleasedCampaign(
    c: HostSeatClient,
    m: Pick<
      Extract<LocalNetworkClientMessage, { messageType: 'campaign.local-context.resume' }>,
      | 'gmLocalContextId'
      | 'reconnectRequestId'
      | 'unacknowledgedCommandIds'
      | 'supportedWorkflowCommandIds'
    >,
  ) {
    const s = fresh();
    const prior = s.active;
    if (
      prior?.kind !== 'GM' ||
      s.pending ||
      s.setupOrNull ||
      !s.activeProof ||
      !m.supportedWorkflowCommandIds.includes(HOST_SEAT_ACK) ||
      !m.supportedWorkflowCommandIds.includes(HOST_OWNER_BIND_FINALS) ||
      !m.supportedWorkflowCommandIds.includes(HOST_OWNER_PROFILE_CREATE)
    )
      return false;
    if (
      !c.trusted() ||
      readActiveLocalGmContext(db, owner())?.gmLocalContextId !== m.gmLocalContextId
    )
      return false;
    const cursor = readCampaignCreationCursor(db, m.gmLocalContextId);
    const menu = cursor.kind === 'MENU' || cursor.kind === 'DRAFT';
    const target = menu ? nativeMenuCampaign(c, s, m.gmLocalContextId) : cursor.targetId;
    if (
      !target ||
      target === prior.origin.campaignId ||
      (menu ? !releasedGm(s) : !d.confirmsNativeGm?.(c, m.gmLocalContextId))
    )
      return false;
    const release = readHostLocalCampaignRelease(db, owner(), prior.origin);
    if (!release) return false;
    const terminal = () =>
      cursor.kind === 'QUEUE' && cursor.formId === 'GM-001'
        ? readCampaignFinish(db, {
            ownerDeviceId: owner(),
            gmLocalContextId: m.gmLocalContextId,
            campaignId: target,
          })
        : null;
    const saved = terminal();
    if (
      (!menu && !saved && !d.heldNetworkConfiguration(target)) ||
      d.conflictingOperationPending(target) ||
      d.conflictingOperationPending(prior.origin.campaignId)
    ) {
      c.send({
        messageType: 'navigation.form-action.refusal',
        protocolVersion: 2,
        navigationRequestId: m.reconnectRequestId,
        revisions: hostSeatVector(s.revision),
        presentationUnchanged: true,
        refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      });
      return true;
    }
    const origin: HostSeatOrigin = {
      campaignId: target,
      gmContextId: m.gmLocalContextId,
      returnFormId: 'CMP-009',
      gmDeliveryProof: digest(randomUUID()),
    };
    // The native ticket belongs to the new GM. No delivery proof from the previous
    // campaign is granted to this socket or included in the new GM projection.
    const b = entry(c);
    revokeClient(c, b, 'CONNECTION');
    b.nativeGm = { previous: release, requestId: m.reconnectRequestId };
    b.manageOrigin = origin;
    c.campaign.gmLocalContextId = m.gmLocalContextId;
    try {
      const capabilities = c
        .capabilities('GM')
        .filter((id) => m.supportedWorkflowCommandIds.includes(id));
      b.hostWorkflows = capabilities.filter(
        (id) => id === HOST_SEAT_ACK || id === HOST_OWNER_PROFILE_CREATE,
      );
      const native = await c.restoreGm(origin, 'CURRENT', m.reconnectRequestId, 'RECONNECT');
      if (menu) {
        if (
          nativeMenuCampaign(c, s, m.gmLocalContextId) !== target ||
          !isDeepStrictEqual(cursor, readCampaignCreationCursor(db, m.gmLocalContextId))
        )
          denied();
      } else if (saved) {
        if (native.presentation.base.formId !== 'CMP-012' || !isDeepStrictEqual(terminal(), saved))
          denied();
      } else safe(origin);
      if (
        d.conflictingOperationPending(target) ||
        d.conflictingOperationPending(prior.origin.campaignId) ||
        !isDeepStrictEqual(readHostLocalCampaignRelease(db, owner(), prior.origin), release) ||
        (!menu && !d.confirmsNativeGm?.(c, origin.gmContextId))
      )
        denied();
      const exported =
        cursor.kind === 'MENU' &&
        m.unacknowledgedCommandIds.length === 1 &&
        capabilities.includes('UI-CMD-CHAR-EXPORT')
          ? await c.recoverArchive?.(m.unacknowledgedCommandIds, m.reconnectRequestId)
          : null;
      if (
        menu &&
        (nativeMenuCampaign(c, s, m.gmLocalContextId) !== target ||
          !isDeepStrictEqual(cursor, readCampaignCreationCursor(db, m.gmLocalContextId)))
      )
        denied();
      const checked = decorate(c, exported?.target ?? native) ?? denied();
      const base = checked.presentation.base;
      const atManagementEntry =
        checked.presentation.layers.length === 0 &&
        (base.availableActionKeys.includes('CMP-008::CTA::001') ||
          base.availableActionKeys.includes('NET-017::CTA::006'));
      const view = atManagementEntry
        ? manage(c, s, origin, m.reconnectRequestId, 'RECONNECT')
        : checked;
      const receipts = exported
        ? [exported.receipt]
        : c.replayReceipts('GM', m.unacknowledgedCommandIds);
      // Preparing B can await native projection work. Other sockets retain their
      // current delivery until the release and both campaign identities still match.
      revoke(c);
      if (!menu) c.watchGm?.();
      broadcast(s, c, m.reconnectRequestId);
      for (const commandId of m.unacknowledgedCommandIds) {
        const receipt = receipts.find((item) => item.commandId === commandId);
        c.send(
          receipt
            ? {
                messageType: 'command.replay',
                protocolVersion: 1,
                lifecycleState: 'IDEMPOTENT_REPLAY',
                receipt,
              }
            : {
                messageType: 'command.refusal',
                protocolVersion: 1,
                commandId,
                lastLifecycleState: null,
                revisions: native.revisions,
                refusal: { code: 'GUARD_REJECTED' },
              },
        );
      }
      c.send({
        messageType: 'session.reconnect.capabilities',
        protocolVersion: 2,
        reconnectRequestId: m.reconnectRequestId,
        revisions: view.revisions,
        executableWorkflowCommandIds: capabilities,
      });
      assign(c, view);
    } catch (error) {
      b.nativeGm = null;
      b.manageOrigin = null;
      b.last = null;
      c.revoke('CONNECTION');
      throw error;
    }
    return true;
  }
  function confirmNativeGm(s: HostLocalSeatHandoff, verify: () => void) {
    const ack = s.activeReceiptIdOrNull;
    const setupReturn = s.setupReturnReceiptIdOrNull;
    // A new setup return can retain the same GM ACK while issuing a new proof.
    const anchor = setupReturn
      ? { commandId: 'host-local-setup-shown:' + setupReturn, setupReturnReceiptId: setupReturn }
      : ack
        ? { commandId: 'host-local-shown:' + ack, ackReceiptId: ack }
        : denied();
    markHostLocalGmDestination(
      db,
      owner(),
      { ...anchor, expectedRevision: s.revision, activeProof: s.activeProof },
      verify,
    );
    fresh();
  }
  async function destination(
    c: HostSeatClient,
    s: HostLocalSeatHandoff,
    id: string,
    reason: RestoreReason,
    unacknowledged: readonly string[] = [],
  ) {
    const b = entry(c);
    if (!b.proof || s.activeProof !== b.proof) return neutral(c, s, id, reason);
    const origin = (s.setupOrNull ?? s.active ?? denied()).origin;
    const released = !currentOrigin(origin);
    if (released && !releasedGm(s)) return denied();
    if (s.setupOrNull) return setup(s, id, reason);
    const t = s.active ?? denied(),
      verify = () => {
        if (released) {
          const grant = authority(c);
          if (grant.role !== 'GM' || !grant.released) return denied();
        } else licensed(c, s);
        if (state?.activeProof !== s.activeProof) denied();
      };
    let native: Snapshot;
    if (t.kind === 'SELECTOR') return bindingSelector(s, id, reason);
    if (t.kind === 'GM') {
      const virtual =
        !s.gmDestinationConfirmed && ['CMP-009', 'PLY-027'].includes(t.destinationFormId);
      const desired = s.gmDestinationConfirmed
        ? 'CURRENT'
        : virtual
          ? 'CMP-008'
          : t.destinationFormId;
      native = await c.restoreGm(t.origin, desired, id, reason);
      verify();
      if (!released) c.watchGm?.();
      if (virtual)
        return t.destinationFormId === 'CMP-009'
          ? activeManage(c, s, id, reason)
          : hostSeatSnapshot({ hostSeatView: 'GM_ONLY', revision: s.revision }, id, reason, [
              'PLY-027::CTA::001',
            ]);
      if (!s.gmDestinationConfirmed) {
        if (native.presentation.base.formId !== desired) return denied();
        confirmNativeGm(s, verify);
      }
    } else if (
      t.kind === 'CANDIDATE' &&
      (t.networkScopeIdOrNull === null || s.candidateSelectionOrNull?.formId !== 'NET-003')
    ) {
      if (s.candidateSelectionOrNull?.formId === 'APP-003') return admission(s, id, reason);
      native = await c.openOwnedLibrary(t.profile.targetLocalOwnerId, id, reason);
      verify();
    } else {
      const scopeId = (t.kind === 'PLAYER' ? t.networkScopeId : t.networkScopeIdOrNull) ?? denied();
      const archived = terminalResult(t);
      if (archived) {
        verify();
        return (
          decorate(
            c,
            d.network.hostTerminalSnapshot(c.network, archived, 'NET-007', id, reason),
            true,
          ) ?? denied()
        );
      }
      const selection = s.candidateSelectionOrNull;
      if (t.kind === 'CANDIDATE' && selection?.networkEntry) {
        const nav: FormActionIntentV2Message = {
          protocolVersion: 2,
          messageType: 'navigation.form-action',
          sourceFormId: 'APP-003',
          actionKey: 'APP-003::CTA::009',
          ...selection.networkEntry,
        };
        if (
          !d.network.hostCandidateEntryComplete(
            { ownerDeviceId: owner(), networkScopeId: scopeId },
            nav,
            selection.selectedSourceUuids,
          )
        ) {
          await d.network.enterHostCandidate(
            c.network,
            t.origin,
            b.proof,
            selection.selectedSourceUuids,
            nav,
            d.heldNetworkConfiguration(t.origin.campaignId) ?? denied(),
            verify,
          );
          verify();
        }
      }
      native = await d.network.hostSnapshot(
        c.network,
        scopeId,
        t.profile.targetLocalOwnerId,
        id,
        reason,
        verify,
      );
      verify();
      if (t.kind === 'CANDIDATE' && !t.requestOrNull) {
        const app = d.network.hostScopeIdle({ ownerDeviceId: owner(), networkScopeId: scopeId });
        if (
          app.requestOrNull &&
          !app.requestOrNull.closureOrNull &&
          app.requestOrNull.submitReceiptId
        ) {
          if (unacknowledged.includes(app.requestOrNull.submitCommandId)) {
            const [receipt] = d.network.hostSeatReceipts(c.network, [
              app.requestOrNull.submitCommandId,
            ]);
            if (!receipt) return denied();
            c.send({
              messageType: 'command.replay',
              protocolVersion: 1,
              lifecycleState: 'IDEMPOTENT_REPLAY',
              receipt,
            });
          }
          return begin(
            c,
            s,
            { kind: 'GM', origin: t.origin, destinationFormId: 'NET-017' },
            app.requestOrNull.submitCommandId,
            'COMMAND_DESTINATION',
            id,
          );
        }
      }
      if (
        t.kind === 'PLAYER' &&
        (!['PLY-001', 'NET-006', 'NET-027'].includes(native.presentation.base.formId) ||
          native.presentation.base.roleFilteredPayload['networkScopeId'] !== scopeId)
      )
        return denied();
    }
    const shown = decorate(c, native) ?? denied();
    if (t.kind !== 'GM' && c.network.networkScopeId !== null) {
      const issuedEpoch = epoch;
      const ownsDelivery = () =>
        epoch === issuedEpoch &&
        state?.activeProof === s.activeProof &&
        state?.activeReceiptIdOrNull === s.activeReceiptIdOrNull &&
        c.trusted() &&
        sockets.get(c)?.proof === s.activeProof;
      // The network poll compares native projections. The host-only return action also
      // depends on external work which can start and finish without a lobby revision.
      d.network.watchHostSeat(
        c.network,
        native,
        (message) => {
          if (ownsDelivery()) {
            if (message.messageType === 'projection.snapshot' && message.protocolVersion === 2) {
              const next = decorate(c, message);
              if (next) c.send(next);
            } else c.send(message);
          }
        },
        (view) => {
          const last = b.last;
          if (
            !ownsDelivery() ||
            state?.active?.kind !== 'PLAYER' ||
            c.network.networkScopeId !== state.active.networkScopeId ||
            view.presentation.base.formId !== 'NET-006' ||
            view.presentation.base.roleFilteredPayload['pendingCommandIdOrNull'] != null ||
            last?.formId !== 'NET-006' ||
            last.virtual
          )
            return false;
          const available =
            view.presentation.layers.length === 0 &&
            !projectedOperationPending(t.origin.campaignId);
          return last.forms[0]?.actions.includes('NET-006::CTA::005') !== available;
        },
      );
    }
    return shown;
  }
  function liveImportHolder(s: HostLocalSeatHandoff, except: HostSeatClient) {
    return [...sockets].some(
      ([client, binding]) =>
        client !== except &&
        binding.proof === s.activeProof &&
        client.trusted() &&
        !client.network.transportClosed?.(),
    );
  }
  function restoreUnanswered(s: HostLocalSeatHandoff, except: HostSeatClient, id: string) {
    const t = s.active;
    if (t?.kind !== 'CANDIDATE' || t.imported?.destinationFormId !== 'NET-028') return denied();
    restoreHostImportCurtain(
      db,
      owner(),
      {
        commandId: 'host-import-restore:' + (s.activeReceiptIdOrNull ?? denied()),
        expectedRevision: s.revision,
        activeProof: s.activeProof,
      },
      () => {
        safe(t.origin);
        if (liveImportHolder(s, except)) denied();
      },
    );
    const now = fresh();
    revoke();
    broadcast(now, except, id);
    return now;
  }
  async function resume(
    c: HostSeatClient,
    m: Extract<HostSeatControlV3Message, { operation: 'RESUME' }>,
    freshBrowser = false,
  ) {
    if (!enabled || !c.trusted()) return denied();
    const s = fresh(),
      b = entry(c),
      key = m.deliveryKeyOrNull ? digest(m.deliveryKeyOrNull) : null;
    const canRecoverBinding = !b.delivered || (key !== null && b.bindReplayProof === key);
    b.last = null;
    b.addressed = null;
    b.manageOrigin = null;
    b.nativeGm = null;
    b.nativeOrigin = null;
    const supportsHandoff = m.supportedWorkflowCommandIds.includes(HOST_SEAT_ACK);
    b.acknowledgedProof = null;
    if (
      supportsHandoff &&
      key &&
      key === s.activeProof &&
      !m.pendingImport &&
      m.unacknowledgedCommandIds.length === 1 &&
      m.supportedWorkflowCommandIds.includes('UI-CMD-CAMPAIGN-CREATE')
    ) {
      const created = createdCampaign(s, m.unacknowledgedCommandIds[0]!);
      if (
        created &&
        (await resumeReleasedCampaign(c, {
          reconnectRequestId: m.requestId,
          gmLocalContextId: created.gmContextId,
          unacknowledgedCommandIds: m.unacknowledgedCommandIds,
          supportedWorkflowCommandIds: m.supportedWorkflowCommandIds,
        }))
      )
        return;
    }
    const origin = (s.setupOrNull ?? s.active)?.origin;
    b.proof =
      supportsHandoff &&
      key &&
      key === s.activeProof &&
      origin &&
      (currentOrigin(origin) || releasedGm(s))
        ? key
        : null;
    b.bindReplayProof = supportsHandoff && (canRecoverBinding || b.proof !== null) ? key : null;
    b.hostWorkflows = [];
    function publish(view: Snapshot, executable: readonly WorkflowCommandId[]) {
      c.send({
        protocolVersion: 2,
        messageType: 'session.reconnect.capabilities',
        reconnectRequestId: m.requestId,
        executableWorkflowCommandIds: executable,
        revisions: view.revisions,
      });
      b.hostWorkflows = executable.filter(
        (id) =>
          id === HOST_SEAT_ACK || id === HOST_OWNER_PROFILE_CREATE || id === HOST_OWNER_BIND_FINALS,
      );
      assign(c, view);
    }
    function waitWithoutGrant(keepCurtain = false) {
      b.proof = null;
      b.bindReplayProof = null;
      b.addressed = null;
      b.manageOrigin = null;
      b.nativeOrigin = null;
      c.revoke('CONNECTION');
      publish(
        hostSeatSnapshot(
          { hostSeatView: 'WAITING', revision: state?.revision ?? s.revision },
          m.requestId,
          'RECONNECT',
        ),
        keepCurtain ? [HOST_SEAT_ACK] : [],
      );
    }
    const grant = authority(c);
    const role =
      b.proof && s.setupOrNull
        ? 'GM'
        : grant.role === 'GM' ||
            grant.role === 'PLAYER' ||
            grant.role === 'CANDIDATE' ||
            grant.role === 'SELECTOR'
          ? grant.role
          : null;
    if (!supportsHandoff || !c.capabilities(role).includes(HOST_SEAT_ACK))
      return waitWithoutGrant();
    if (imports && key && m.pendingImport) {
      const previous = imports.recovered(s, key, m.pendingImport);
      if (previous) {
        c.send({
          protocolVersion: 1,
          messageType: 'command.replay',
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: previous,
        });
      } else {
        c.send({
          protocolVersion: 1,
          messageType: 'command.refusal',
          commandId: m.pendingImport.commandId,
          lastLifecycleState: null,
          revisions: hostSeatVector(s.revision),
          refusal: { code: 'GUARD_REJECTED' },
        });
      }
    }
    const id = m.unacknowledgedCommandIds[0];
    if (
      b.proof &&
      key &&
      id &&
      !m.pendingImport &&
      (s.active?.kind === 'PLAYER' || (s.active?.kind === 'CANDIDATE' && s.active.imported))
    ) {
      const ack = readHostImportAck(db, owner(), key, id);
      if (ack && m.unacknowledgedCommandIds.length === 1) {
        // ACK recovery only answers this lookup. The next socket requests the projection.
        b.proof = null;
        b.bindReplayProof = null;
        c.send({
          protocolVersion: 1,
          messageType: 'command.replay',
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: {
            commandId: id,
            receiptId: ack.receiptId,
            revisions: hostSeatVector(ack.revision),
            result: {
              receiptId: ack.receiptId,
              handoffId: ack.handoffId,
              decision: 'ACTIVATE_TARGET',
            },
          },
        });
        return;
      }
      if (importedSeat(s.active)) return waitWithoutGrant(true);
    }
    if (imports && s.active && importedSeat(s.active)) {
      const t = s.active;
      const claim = t.kind === 'CANDIDATE' && t.imported?.destinationFormId === 'NET-028';
      // Another tab cannot replace the acknowledged recipient of a live delivery.
      if (liveImportHolder(s, c)) {
        if (!b.proof) return waitWithoutGrant(true);
        // A reconnect can overtake close on the previous transport. WAITING
        // would permanently discard this still valid delivery key.
        revokeClient(c, b, 'CONNECTION');
        (c.retryHandoff ?? denied())();
        return;
      }
      // A new browser may arrive after an ACK was committed but its tab
      // disappeared before the very first private snapshot. A neutral seat
      // reconnecting during ACK must not preempt the new holder.
      if (
        claim &&
        (s.importDelivered ||
          (freshBrowser &&
            !key &&
            ![...sockets.values()].some((entry) => entry.acknowledgedProof === s.activeProof)))
      ) {
        const now = restoreUnanswered(s, c, m.requestId);
        publish(neutral(c, now, m.requestId, 'RECONNECT'), [HOST_SEAT_ACK]);
        return;
      }
      if (!b.proof || b.proof !== s.activeProof) return waitWithoutGrant(true);
      const check = () => {
        licensed(c, s);
        safe(t.origin);
      };
      check();
      let actual = s;
      if (claim) {
        markHostImportDelivered(
          db,
          owner(),
          {
            commandId: 'host-import-shown:' + (s.activeReceiptIdOrNull ?? denied()),
            expectedRevision: s.revision,
            activeProof: s.activeProof,
          },
          check,
        );
        actual = fresh();
      }
      const local = imports.projection(actual, m.requestId, 'RECONNECT');
      const ids = importCapabilities(local);
      if (!ids.every((command) => m.supportedWorkflowCommandIds.includes(command)))
        return waitWithoutGrant();
      publish(local, ids);
      return;
    }
    if (
      canRecoverBinding &&
      key &&
      b.proof === null &&
      m.unacknowledgedCommandIds.length === 1 &&
      m.supportedWorkflowCommandIds.includes(HOST_OWNER_BIND_FINALS)
    ) {
      const saved = readHostBindingReceiptForSelector(
        db,
        owner(),
        m.unacknowledgedCommandIds[0]!,
        key,
      );
      if (saved?.binding) {
        // Only the issuer's receipt crosses this recovery channel. Later roles receive their own delivery.
        c.send({
          protocolVersion: 1,
          messageType: 'command.replay',
          lifecycleState: 'IDEMPOTENT_REPLAY',
          receipt: {
            commandId: saved.commandId,
            receiptId: saved.receiptId,
            revisions: hostSeatVector(saved.revision),
            result: saved.binding,
          },
        });
        b.bindReplayProof = null;
        publish(neutral(c, s, m.requestId, 'RECONNECT'), [HOST_SEAT_ACK]);
        return;
      }
    }
    let view = await destination(c, s, m.requestId, 'RECONNECT', m.unacknowledgedCommandIds);
    const historical = deliverySource(view).terminalResultReadOnly;
    const executable = c
      .capabilities(state?.pending ? null : role)
      .filter(
        (id) =>
          m.supportedWorkflowCommandIds.includes(id) &&
          (!historical || id === HOST_SEAT_ACK) &&
          (!s.setupOrNull || id === HOST_SEAT_ACK || id === HOST_OWNER_PROFILE_CREATE) &&
          (role !== 'SELECTOR' || id === HOST_SEAT_ACK || id === HOST_OWNER_BIND_FINALS),
      );
    if (!executable.includes(HOST_SEAT_ACK)) return waitWithoutGrant();
    if (b.proof && state?.activeProof === b.proof && state.active) {
      const now = authority(c);
      const ids = m.pendingImport ? [] : m.unacknowledgedCommandIds;
      // The first campaign can release the shared GM directly to the menu.
      // This holder still needs the original seat proof on the export replay.
      if (
        !historical &&
        now.role === 'GM' &&
        now.released?.cursor.kind === 'MENU' &&
        view.presentation.base.formId === 'APP-011' &&
        ids.length === 1 &&
        executable.includes('UI-CMD-CHAR-EXPORT')
      ) {
        const exported = await c.recoverArchive?.(ids, m.requestId);
        if (!b.proof || b.proof !== state?.activeProof || !isDeepStrictEqual(now, authority(c)))
          return denied();
        if (exported) {
          view = decorate(c, exported.target) ?? denied();
          c.send({
            protocolVersion: 1,
            messageType: 'command.replay',
            lifecycleState: 'IDEMPOTENT_REPLAY',
            receipt: exported.receipt,
          });
          publish(view, executable);
          return;
        }
      }
      if (
        ids.length &&
        !(
          now.role === 'SELECTOR' &&
          ids.length === 1 &&
          view.presentation.base.roleFilteredPayload['hostSeatView'] === 'BIND_CONFIRM'
        )
      ) {
        const receipts = historical
          ? []
          : now.role === 'PLAYER' || (now.role === 'CANDIDATE' && now.networkScopeIdOrNull !== null)
            ? d.network.hostSeatReceipts(c.network, ids)
            : now.role === 'GM' || now.role === 'CANDIDATE'
              ? c.replayReceipts(now.role, ids)
              : [];
        for (const id of ids) {
          const found = receipts.find((r) => r.commandId === id);
          if (found)
            c.send({
              protocolVersion: 1,
              messageType: 'command.replay',
              lifecycleState: 'IDEMPOTENT_REPLAY',
              receipt: found,
            });
          else
            c.send({
              protocolVersion: 1,
              messageType: 'command.refusal',
              commandId: id,
              lastLifecycleState: null,
              revisions: view.revisions,
              refusal: { code: 'GUARD_REJECTED' },
            });
        }
      }
    }
    publish(view, executable);
  }
  const idVector = (value: {
    projectionRevision: number;
    actorVisibilityRevision: number;
    stateRevision: number;
  }) => {
    if (
      value.projectionRevision !== value.stateRevision ||
      value.stateRevision !== value.actorVisibilityRevision
    )
      return denied();
    return value.stateRevision;
  };
  function result(
    c: HostSeatClient,
    out: ReturnType<typeof createHostSeatProfile>,
    data: JsonObject,
  ) {
    const r = out.receipt,
      receipt = {
        commandId: r.commandId,
        receiptId: r.receiptId,
        revisions: hostSeatVector(r.revision),
        result: { receiptId: r.receiptId, ...data },
      };
    c.send(
      out.replayed
        ? {
            messageType: 'command.replay',
            protocolVersion: 1,
            lifecycleState: 'IDEMPOTENT_REPLAY',
            receipt,
          }
        : {
            messageType: 'command.result',
            protocolVersion: 1,
            lifecycleState: 'COMMITTED',
            receipt,
          },
    );
  }
  async function process(c: HostSeatClient, m: LocalNetworkClientMessage) {
    const b = entry(c),
      control = m.messageType === 'host.seat.control' ? m : null,
      nav = m.messageType === 'navigation.form-action' ? m : null;
    const command =
      m.messageType === 'command.request' && m.commandKind === 'workflow-command' ? m : null;
    const ack = command?.workflowCommandId === HOST_SEAT_ACK ? command : null,
      create = command?.workflowCommandId === HOST_OWNER_PROFILE_CREATE ? command : null,
      bind = command?.workflowCommandId === HOST_OWNER_BIND_FINALS ? command : null;
    if (!enabled && !control && !create && !bind && !nav) return false;
    const key = nav?.actionKey,
      checkpoint = checkpointRelevant(m);
    if (
      !enabled &&
      !checkpoint &&
      !control &&
      !create &&
      !bind &&
      key !== 'CMP-008::CTA::001' &&
      key !== 'CMP-009::CTA::001' &&
      key !== 'NET-017::CTA::006'
    )
      return false;
    let completed = false;
    try {
      if (!c.trusted()) return denied();
      if (checkpoint) {
        // A virtual seat screen leaves the durable GM cursor at settings.
        // Accept only a live settings/history delivery on this socket. The
        // inspection owns exact replay, including across entry and return.
        if (enabled) fresh();
        const grant = authority(c);
        if (
          (grant.role !== 'LEGACY' && (grant.role !== 'GM' || grant.released)) ||
          (b.last?.formId !== 'CMP-010' &&
            !(
              b.last?.formId === 'CMP-008' && b.last.forms[0]?.actions.includes('CMP-008::CTA::002')
            ))
        )
          return denied();
        return false;
      }
      if (
        enabled &&
        m.messageType === 'campaign.local-context.resume' &&
        (await resumeReleasedCampaign(c, m))
      )
        return true;
      if (
        enabled &&
        (m.messageType === 'session.reconnect' ||
          m.messageType === 'campaign.local-context.resume' ||
          m.messageType === 'network.local-context.resume')
      ) {
        await resume(
          c,
          {
            messageType: 'host.seat.control',
            protocolVersion: 3,
            operation: 'RESUME',
            deliveryKeyOrNull: null,
            requestId: m.reconnectRequestId,
            supportedWorkflowCommandIds: m.supportedWorkflowCommandIds,
            unacknowledgedCommandIds: [],
          },
          m.messageType === 'session.reconnect',
        );
        return true;
      }
      if (control?.operation === 'RESUME') {
        await resume(c, control);
        return true;
      }
      if (nav && (key === 'CMP-008::CTA::001' || key === 'NET-017::CTA::006')) {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        gmManage(c, nav.navigationRequestId, 'FORM_ACTION');
        return true;
      }
      const s = fresh();
      if (nav && key === 'CMP-009::CTA::001') {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        const origin = b.manageOrigin ?? denied();
        safe(origin);
        const snap = await c.restoreGm(origin, 'CMP-008', nav.navigationRequestId, 'FORM_ACTION');
        if (!b.nativeGm && s.active?.kind === 'GM' && !s.gmDestinationConfirmed) {
          if (snap.projectionRole !== 'gm' || snap.presentation.base.formId !== 'CMP-008')
            return denied();
          confirmNativeGm(s, () => licensed(c, s));
        }
        const checked = decorate(c, snap) ?? denied();
        c.watchGm?.();
        assign(c, checked);
        return true;
      }
      if (control?.operation === 'ENTER_SETUP' || control?.operation === 'ENTER_BIND_SETUP') {
        const bindingExisting = control.operation === 'ENTER_BIND_SETUP';
        currentNav(
          c,
          control.expectedProjectionRevision,
          bindingExisting ? 'CMP-009::CTA::005' : 'CMP-009::CTA::002',
          'CMP-009',
        );
        const grant = authority(c),
          origin = b.manageOrigin ?? denied();
        if (
          (grant.role !== 'GM' && grant.role !== 'LEGACY') ||
          c.campaign.gmLocalContextId !== origin.gmContextId
        )
          return denied();
        const key = digest(control.deliveryKey);
        const sourceWorkflows =
          grant.role === 'LEGACY' ? (c.campaign.executableReview ?? []) : b.hostWorkflows;
        const release = b.nativeGm?.previous;
        if (release && !bindingExisting) return denied();
        const scoped = release
          ? origin
          : { ...origin, gmDeliveryProof: s.active?.origin.gmDeliveryProof ?? key };
        openHostLocalSeatSetup(
          db,
          owner(),
          {
            commandId: control.requestId,
            expectedRevision: s.revision,
            activeProof: release ? s.activeProof : b.proof,
            origin: scoped,
            setupProof: key,
            ...(release ? { releaseFrom: release } : {}),
            ...(bindingExisting ? { mode: 'BIND_EXISTING' as const } : {}),
          },
          () => {
            if (!c.trusted() || c.campaign.gmLocalContextId !== origin.gmContextId) denied();
            if (
              release &&
              (!d.confirmsNativeGm?.(c, origin.gmContextId) ||
                d.conflictingOperationPending(release.origin.campaignId))
            )
              denied();
            safe(origin);
          },
        );
        completed = true;
        enabled = true;
        d.network.hostLocalSetupCommitted();
        const next = fresh();
        revoke();
        b.proof = key;
        b.hostWorkflows = c
          .capabilities('GM')
          .filter(
            (id) =>
              (id === HOST_SEAT_ACK || id === HOST_OWNER_PROFILE_CREATE) &&
              sourceWorkflows.includes(id),
          );
        broadcast(next, c, control.requestId);
        assign(c, setup(next, control.requestId, 'FORM_ACTION'));
        return true;
      }
      if (!enabled) return bind ? denied() : false;
      if (b.nativeGm) {
        if (
          authority(c).role !== 'GM' ||
          control ||
          ack ||
          create ||
          bind ||
          b.last?.formId === 'CMP-009'
        )
          return denied();
        return false;
      }
      if (ack) {
        const payload = hostSeatAckPayloadValue(ack.payload),
          revision = idVector(ack.expectedRevisions),
          freshAck = s.revision === revision;
        const guard = (actual: HostLocalSeatHandoff, phase: 'APPLY' | 'REPLAY') => {
          if (!c.trusted()) denied();
          if (phase === 'REPLAY') return;
          const p = actual.pending ?? denied();
          const returning =
            p.importPhase === 'GM_RETURN' ||
            (p.target.kind === 'GM' && p.target.destinationFormId === 'CMP-009');
          if (
            !b.hostWorkflows.includes(HOST_SEAT_ACK) ||
            !freshAck ||
            b.addressed !== p.handoffId ||
            p.handoffId !== payload.handoffId ||
            p.signedReturnContext !== payload.signedReturnContext ||
            payload.decision !== (returning ? 'RETURN_INITIATOR' : 'ACTIVATE_TARGET') ||
            ack.role !== (p.target.kind === 'GM' ? 'gm' : 'player')
          )
            denied();
          verifyTarget(actual, p.target);
          if ((p.target.kind === 'CANDIDATE' || p.target.kind === 'PLAYER') && p.target.imported)
            (imports ?? denied()).checkTarget(p.target, p.handoffId);
        };
        const out = ackHostLocalSeatHandoff(
          db,
          owner(),
          {
            commandId: ack.commandId,
            expectedRevision: revision,
            handoffId: payload.handoffId,
            signedReturnContext: payload.signedReturnContext,
            decision: payload.decision,
            role: ack.role,
            recipientProof: digest(payload.deliveryKey),
          },
          guard,
        );
        completed = true;
        if (!out.replayed) {
          const next = fresh();
          revoke();
          // The addressed GM has acknowledged and is about to resume with its new key.
          // A second neutral socket must not start another transfer during that gap.
          b.acknowledgedProof = next.activeProof;
          broadcast(next, c, ack.commandId);
        }
        result(c, out, { handoffId: payload.handoffId, decision: payload.decision });
        return true;
      }
      const guard = () => licensed(c, s);
      if (bind) {
        const payload = hostOwnerBindPayloadValue(bind.payload);
        const expectedRevision = idVector(bind.expectedRevisions);
        if (
          bind.role !== 'player' ||
          bind.commandId !== payload.commandId ||
          expectedRevision !== payload.stateRevision ||
          expectedRevision !== payload.projectionRevision
        )
          return denied();
        const proof = b.bindReplayProof ?? b.proof ?? denied();
        const out = bindHostLocalFinals(
          db,
          owner(),
          {
            commandId: bind.commandId,
            expectedRevision,
            activeProof: proof,
            payload,
          },
          (actual, phase) => {
            if (
              !c.trusted() ||
              readDeviceInstallationIdentity(db, owner())?.keyFingerprintSha256 !==
                payload.installationId
            )
              denied();
            if (phase === 'REPLAY') return;
            guard();
            currentNav(c, expectedRevision, 'APP-003::CTA::008', 'APP-003');
            const t = actual.active;
            if (t?.kind !== 'SELECTOR' || !b.hostWorkflows.includes(HOST_OWNER_BIND_FINALS))
              return denied();
            safe(t.origin);
            for (const expected of payload.selectedFinals) {
              const current = d.readUnassignedBindingFinal?.(expected.sourceUuid) ?? denied();
              if (!isDeepStrictEqual(descriptor(current), expected)) denied();
            }
          },
        );
        completed = true;
        const receipt = {
          commandId: out.receipt.commandId,
          receiptId: out.receipt.receiptId,
          revisions: hostSeatVector(out.receipt.revision),
          result: out.receipt.binding ?? denied(),
        };
        if (out.replayed) {
          c.send({
            protocolVersion: 1,
            messageType: 'command.replay',
            lifecycleState: 'IDEMPOTENT_REPLAY',
            receipt,
          });
          return true;
        }
        const next = fresh();
        revoke();
        b.bindReplayProof = proof;
        broadcast(next, c, bind.commandId);
        c.send({
          protocolVersion: 1,
          messageType: 'command.result',
          lifecycleState: 'COMMITTED',
          receipt,
        });
        assign(c, neutral(c, next, bind.commandId, 'COMMAND_DESTINATION'));
        return true;
      }
      if (control?.operation === 'RESUME_BINDING') {
        const fromGm = b.last?.formId === 'CMP-009';
        currentNav(
          c,
          control.expectedProjectionRevision,
          fromGm ? 'CMP-009::CTA::006' : 'PLY-030::CTA::007',
          fromGm ? 'CMP-009' : 'PLY-030',
        );
        const t = s.active;
        if (t?.kind !== 'GM') return denied();
        const continuation =
          readHostBindingContinuations(db, owner(), t.origin).find(
            (x) => x.pendingContinuationId === control.pendingContinuationId,
          ) ?? denied();
        resumeHostLocalBinding(
          db,
          owner(),
          {
            commandId: control.requestId,
            expectedRevision: s.revision,
            activeProof: s.activeProof,
            origin: t.origin,
            continuation,
          },
          (actual) => {
            if (fromGm) licensed(c, actual);
            else if (
              !neutralContinuations(c, actual).some(
                (row) => row.pendingContinuationId === control.pendingContinuationId,
              )
            )
              denied();
            safe(t.origin);
          },
        );
        completed = true;
        const next = fresh();
        revoke();
        broadcast(next, c, control.requestId);
        assign(c, neutral(c, next, control.requestId, 'FORM_ACTION'));
        return true;
      }
      if (create) {
        const prep = s.setupOrNull ?? denied(),
          label = create.payload['targetProfileLabel'];
        if (
          create.role !== 'gm' ||
          Object.keys(create.payload).length !== 1 ||
          typeof label !== 'string' ||
          !label.trim()
        )
          return denied();
        guard();
        const profile = {
          targetLocalOwnerId: profileId(create.commandId),
          targetProfileLabel: label,
        };
        const out = createHostSeatProfile(
          db,
          owner(),
          {
            commandId: create.commandId,
            expectedRevision: idVector(create.expectedRevisions),
            origin: prep.origin,
            activeProof: b.proof,
            profile,
          },
          (_actual, phase) => {
            guard();
            if (phase === 'APPLY' && !b.hostWorkflows.includes(HOST_OWNER_PROFILE_CREATE)) denied();
          },
        );
        completed = true;
        result(c, out, profile);
        assign(c, setup(fresh(), create.commandId, 'COMMAND_DESTINATION'));
        return true;
      }
      if (control?.operation === 'RESUME_PROFILE') {
        currentNav(c, control.expectedProjectionRevision, 'CMP-009::CTA::004', 'CMP-009');
        const origin = b.manageOrigin ?? denied(),
          profile =
            s.profiles.find((p) => p.targetLocalOwnerId === control.targetLocalOwnerId) ?? denied();
        if (
          s.active?.kind !== 'GM' ||
          !hostLocalProfileReturnedBeforeSubmit(
            db,
            owner(),
            profile.targetLocalOwnerId,
            origin.campaignId,
          )
        )
          return denied();
        begin(
          c,
          s,
          { kind: 'CANDIDATE', profile, origin, networkScopeIdOrNull: null, requestOrNull: null },
          control.requestId,
        );
        return true;
      }
      if (control?.operation === 'SELECT_PROFILE') {
        currentNav(c, control.expectedProjectionRevision, 'APP-003::CTA::012');
        selectHostSeatProfile(
          db,
          owner(),
          {
            commandId: control.requestId,
            expectedRevision: s.revision,
            activeProof: b.proof,
            targetLocalOwnerId: control.targetLocalOwnerId,
          },
          guard,
        );
        completed = true;
        assign(c, setup(fresh(), control.requestId, 'FORM_ACTION'));
        return true;
      }
      if (
        nav &&
        (key === 'APP-003::CTA::004' ||
          key === 'APP-003::CTA::005' ||
          key === 'APP-003::CTA::007' ||
          (key === 'APP-003::CTA::010' && s.setupOrNull !== null) ||
          key === 'APP-003::CTA::013' ||
          key === 'APP-003::CTA::015')
      ) {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        guard();
        const prep = s.setupOrNull ?? denied();
        if (key === 'APP-003::CTA::004' || key === 'APP-003::CTA::005') {
          const formId = key === 'APP-003::CTA::004' ? 'PLY-027' : 'CMP-009';
          returnHostSeatSetup(
            db,
            owner(),
            {
              commandId: nav.navigationRequestId,
              expectedRevision: s.revision,
              activeProof: b.proof,
              formId,
            },
            guard,
          );
          completed = true;
          const next = fresh();
          const view = await destination(c, next, nav.navigationRequestId, 'FORM_ACTION');
          if (view) assign(c, view);
          return true;
        }
        const target: HostLocalSeatTarget =
          key === 'APP-003::CTA::007'
            ? {
                kind: 'SELECTOR',
                origin: prep.origin,
                profile: prep.selectedProfileOrNull ?? denied(),
              }
            : key === 'APP-003::CTA::013' || key === 'APP-003::CTA::015'
              ? {
                  kind: 'CANDIDATE',
                  ...(key === 'APP-003::CTA::015'
                    ? { basis: 'EXISTING_OWNER_LIBRARY' as const }
                    : {}),
                  origin: prep.origin,
                  profile: prep.selectedProfileOrNull ?? denied(),
                  networkScopeIdOrNull: null,
                  requestOrNull: null,
                }
              : { kind: 'GM', origin: prep.origin, destinationFormId: 'CMP-009' };
        if (
          target.kind === 'CANDIDATE' &&
          target.basis === undefined &&
          readHostLocalProfileScope(
            db,
            owner(),
            target.profile.targetLocalOwnerId,
            target.origin.campaignId,
          ) !== null
        )
          return denied();
        begin(c, s, target, nav.navigationRequestId);
        return true;
      }
      if (nav && (key === 'PLY-030::CTA::008' || key === 'PLY-030::CTA::005')) {
        const p = s.pending ?? denied();
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        if (
          b.addressed !== p.handoffId ||
          (key === 'PLY-030::CTA::005') !== Boolean(p.pendingContinuationId)
        )
          return denied();
        const change = {
          commandId: nav.navigationRequestId,
          expectedRevision: s.revision,
          handoffId: p.handoffId,
          signedReturnContext: p.signedReturnContext,
        };
        const checkCurtain = () => {
          if (!c.trusted() || b.addressed !== p.handoffId) denied();
          safe(p.target.origin);
        };
        if (p.pendingContinuationId)
          deferHostLocalBinding(
            db,
            owner(),
            { ...change, pendingContinuationId: p.pendingContinuationId },
            checkCurtain,
          );
        else cancelHostLocalCandidateCurtain(db, owner(), change, checkCurtain);
        completed = true;
        const next = fresh();
        revoke();
        broadcast(next, c, nav.navigationRequestId);
        assign(c, neutral(c, next, nav.navigationRequestId, 'FORM_ACTION'));
        return true;
      }
      if (!b.proof || !s.active || b.proof !== s.activeProof) return denied();
      const active = s.active;
      const publishImportCurtain = (id: string) => {
        completed = true;
        const current = fresh();
        revoke();
        broadcast(current, c, id);
        assign(c, neutral(c, current, id, 'FORM_ACTION'));
      };
      const importGuard = () => {
        guard();
        safe(active.origin);
      };
      if (control?.operation === 'SELECT_IMPORT') {
        currentNav(c, control.expectedProjectionRevision, 'NET-017::CTA::012', 'NET-017');
        if (active.kind !== 'GM' || !b.last?.importIds.includes(control.ownerClaimReceiptId))
          return denied();
        importGuard();
        (imports ?? denied()).deliver(
          s,
          control.requestId,
          control.ownerClaimReceiptId,
          importGuard,
        );
        publishImportCurtain(control.requestId);
        return true;
      }
      const selection =
        command && 'selection' in command.payload ? command.payload.selection : null;
      const localOffer =
        command?.workflowCommandId === 'UI-CMD-IMPORT-OWNER-OFFER' &&
        typeof selection === 'object' &&
        selection !== null &&
        'returnMode' in selection &&
        selection.returnMode === 'LOCAL_HANDOFF';
      if (command && (localOffer || importedSeat(active))) {
        const service = imports ?? denied();
        if (!c.supports?.(command.workflowCommandId)) return denied();
        importGuard();
        const previous = service.recovered(s, b.proof, {
          commandId: command.commandId,
          requestSha256: reconnectFingerprint(command),
        });
        if (previous) {
          c.send({
            messageType: 'command.replay',
            protocolVersion: 1,
            lifecycleState: 'IDEMPOTENT_REPLAY',
            receipt: previous,
          });
          return true;
        }
        if (localOffer)
          currentNav(
            c,
            command.expectedRevisions.projectionRevision,
            'CHR-045::CTA::005',
            'CHR-045',
          );
        const saved = localOffer
          ? service.offer(c.campaign, s, command, importGuard)
          : service.apply(s, command, importGuard, (action, revision) =>
              currentNav(c, revision, action),
            );
        completed = true;
        const now = fresh();
        // The reply carries only the request digest. A new keyed resume must
        // confirm the recipient before any assignment, even after promotion.
        revoke();
        broadcast(now, c, command.commandId);
        c.send({
          messageType: 'command.result',
          protocolVersion: 1,
          lifecycleState: 'COMMITTED',
          receipt: saved,
        });
        return true;
      }
      const switchingSeat =
        active.kind === 'PLAYER' &&
        active.destinationFormId === 'PLY-001' &&
        (control?.operation === 'SELECT_SEAT' ||
          key === 'PLY-001::CTA::015' ||
          key === 'PLY-027::CTA::004' ||
          key === 'PLY-028::CTA::001' ||
          key === 'PLY-028::CTA::002');
      if (importedSeat(active) && key !== 'NET-006::CTA::005' && !switchingSeat) {
        if (!nav) return denied();
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        importGuard();
        const service = imports ?? denied();
        if (key === 'NET-007::CTA::004') {
          service.finishRefusal(s, nav.navigationRequestId, importGuard);
          publishImportCurtain(nav.navigationRequestId);
          return true;
        }
        const open = key === 'NET-006::CTA::001' || key === 'NET-007::CTA::001';
        if (!open && key !== 'NET-027::CTA::001' && key !== 'NET-027::CTA::002') return denied();
        assign(c, service.projection(s, nav.navigationRequestId, 'FORM_ACTION', open));
        return true;
      }
      if (active.kind === 'SELECTOR') {
        if (control?.operation === 'SELECT_BIND_FINALS') {
          currentNav(c, control.expectedProjectionRevision, 'APP-004::CTA::009', 'APP-004');
          const offered = b.last?.selectorRows ?? denied();
          const selected = control.selectedSourceUuids.map((id) =>
            descriptor(offered.find((row) => row.sourceUuid === id) ?? denied()),
          );
          if (
            selected.length < 1 ||
            selected.length > 3 ||
            new Set(control.selectedSourceUuids).size !== selected.length
          )
            return denied();
          selectHostBindingFinals(
            db,
            owner(),
            {
              commandId: control.requestId,
              expectedRevision: s.revision,
              activeProof: b.proof,
              selectedFinals: selected,
            },
            () => {
              guard();
              safe(active.origin);
              for (const expected of selected) {
                const row = d.readUnassignedBindingFinal?.(expected.sourceUuid) ?? denied();
                if (!isDeepStrictEqual(descriptor(row), expected)) denied();
              }
            },
          );
          completed = true;
          assign(c, bindingSelector(fresh(), control.requestId, 'FORM_ACTION'));
          return true;
        }
        if (nav && (key === 'APP-004::CTA::010' || key === 'APP-003::CTA::010')) {
          currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
          begin(
            c,
            s,
            { kind: 'GM', origin: active.origin, destinationFormId: 'CMP-009' },
            nav.navigationRequestId,
          );
          return true;
        }
        // Native player routes include library, sheet, network and campaign operations.
        // A selector is entitled only to the two host presentations above.
        return denied();
      }
      if (!b.last && isTerminalSource(active)) return denied();
      if (b.last?.terminalResultReadOnly && key !== 'NET-007::CTA::005') {
        if (!nav || (key !== 'NET-007::CTA::001' && key !== 'NET-027::CTA::002')) return denied();
        const archived =
          currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId) ??
          denied();
        const view = d.network.hostTerminalSnapshot(
          c.network,
          archived,
          key === 'NET-007::CTA::001' ? 'NET-027' : 'NET-007',
          nav.navigationRequestId,
          'FORM_ACTION',
        );
        assign(c, decorate(c, view, true) ?? denied());
        return true;
      }
      if (
        active.kind === 'CANDIDATE' &&
        (key === 'CHR-040::CTA::002' || key === 'NET-007::CTA::003' || key === 'NET-011::CTA::005')
      )
        return denied();
      if (nav && key === 'PLY-027::CTA::001' && active.kind === 'GM') {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        assign(c, activeManage(c, s, nav.navigationRequestId, 'FORM_ACTION'));
        return true;
      }
      if (active.kind === 'CANDIDATE') {
        if (control?.operation === 'SELECT_FINALS' || nav?.actionKey === 'APP-003::CTA::001') {
          const to = control?.operation === 'SELECT_FINALS' ? 'APP-003' : 'APP-004';
          const id = control?.requestId ?? nav!.navigationRequestId;
          const selected =
            control?.operation === 'SELECT_FINALS'
              ? control.selectedSourceUuids
              : currentSelection(s);
          if (control)
            currentNav(c, control.expectedProjectionRevision, 'APP-004::CTA::002', 'APP-004');
          else currentNav(c, nav!.expectedProjectionRevision, nav!.actionKey, nav!.sourceFormId);
          selectHostLocalFinals(
            db,
            owner(),
            {
              commandId: id,
              expectedRevision: s.revision,
              activeProof: b.proof,
              selectedSourceUuids: selected,
              formId: to,
            },
            guard,
          );
          completed = true;
          const next = fresh();
          if (to === 'APP-003') assign(c, admission(next, id, 'FORM_ACTION'));
          else
            assign(
              c,
              decorate(
                c,
                await c.openOwnedLibrary(active.profile.targetLocalOwnerId, id, 'FORM_ACTION'),
              ) ?? denied(),
            );
          return true;
        }
        if (nav && key === 'APP-003::CTA::009') {
          currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
          const selected = s.candidateSelectionOrNull?.selectedSourceUuids ?? [];
          if (currentSelection(s).length !== selected.length) return denied();
          if (active.networkScopeIdOrNull !== null) {
            selectHostLocalFinals(
              db,
              owner(),
              {
                commandId: 'host-local-network:' + nav.navigationRequestId,
                expectedRevision: s.revision,
                activeProof: b.proof,
                selectedSourceUuids: selected,
                formId: 'NET-003',
              },
              guard,
            );
            fresh();
          }
          const snap = await d.network.enterHostCandidate(
            c.network,
            active.origin,
            b.proof,
            selected,
            nav,
            d.heldNetworkConfiguration(active.origin.campaignId) ?? denied(),
            guard,
          );
          fresh();
          assign(c, decorate(c, snap) ?? denied());
          return true;
        }
        if (nav && key === 'NET-003::CTA::004') {
          currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
          const app = d.network.hostScopeIdle({
            ownerDeviceId: owner(),
            networkScopeId: active.networkScopeIdOrNull ?? denied(),
          });
          if (app.requestOrNull && !app.requestOrNull.closureOrNull) return denied();
          selectHostLocalFinals(
            db,
            owner(),
            {
              commandId: nav.navigationRequestId,
              expectedRevision: s.revision,
              activeProof: b.proof,
              selectedSourceUuids: app.selectedCandidates.map((r) => r.sourceUuid),
              formId: 'APP-003',
            },
            guard,
          );
          completed = true;
          d.network.disconnect(c.network);
          c.network.networkScopeId = null;
          c.network.contextId = null;
          assign(c, admission(fresh(), nav.navigationRequestId, 'FORM_ACTION'));
          return true;
        }
        if (
          nav &&
          (key === 'APP-003::CTA::014' ||
            key === 'NET-005::CTA::004' ||
            key === 'NET-003::CTA::005' ||
            key === 'NET-007::CTA::005')
        ) {
          if (key === 'APP-003::CTA::014' && s.candidateFromBinding) return denied();
          currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
          begin(
            c,
            s,
            {
              kind: 'GM',
              origin: active.origin,
              destinationFormId: key === 'APP-003::CTA::014' ? 'CMP-009' : 'NET-017',
            },
            nav.navigationRequestId,
            'FORM_ACTION',
            undefined,
            key === 'NET-003::CTA::005' || key === 'NET-007::CTA::005' ? nav : undefined,
          );
          return true;
        }
        if (
          command?.workflowCommandId === 'UI-CMD-DEVICE-REQUEST-SUBMIT' &&
          active.networkScopeIdOrNull
        ) {
          const responses: LocalNetworkHostMessage[] = [];
          await d.network.submitHostCandidate(
            c.network,
            command as Extract<
              NetworkWorkflowRequest,
              { workflowCommandId: 'UI-CMD-DEVICE-REQUEST-SUBMIT' }
            >,
            (m) => responses.push(m),
          );
          guard();
          const positive = responses.find(
            (x) => x.messageType === 'command.result' || x.messageType === 'command.replay',
          );
          if (positive) {
            completed = true;
            c.send(positive);
            begin(
              c,
              s,
              { kind: 'GM', origin: active.origin, destinationFormId: 'NET-017' },
              command.commandId,
              'COMMAND_DESTINATION',
            );
          } else
            for (const frame of responses) {
              if (frame.messageType === 'projection.snapshot' && frame.protocolVersion === 2) {
                const decorated = decorate(c, frame);
                if (decorated) assign(c, decorated);
              } else c.send(frame);
            }
          return true;
        }
      }
      if (control?.operation === 'SELECT_APPLICANT') {
        currentNav(c, control.expectedProjectionRevision, 'NET-017::CTA::011', 'NET-017');
        if (active.kind !== 'GM' || !b.last?.applicantIds.includes(control.selectedRequestId))
          return denied();
        begin(
          c,
          s,
          applicant(s, active.origin, control.selectedRequestId) ?? denied(),
          control.requestId,
        );
        return true;
      }
      if (
        nav &&
        (key === 'GM-001::CTA::012' || key === 'PLY-001::CTA::015' || key === 'PLY-028::CTA::001')
      ) {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        safe(active.origin);
        if (key !== 'PLY-028::CTA::001')
          b.nativeOrigin = { formId: nav.sourceFormId, revision: nav.expectedProjectionRevision };
        assign(
          c,
          hostSeatSnapshot(
            { hostSeatView: 'SWITCH', revision: s.revision },
            nav.navigationRequestId,
            'FORM_ACTION',
            ['PLY-027::CTA::004'],
          ),
        );
        return true;
      }
      if (nav && key === 'PLY-027::CTA::004') {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        safe(active.origin);
        const seats = roster(s, active.origin),
          current = active.kind === 'PLAYER' ? active.localControllerSeatId : null;
        const keys: ActionKey[] = ['PLY-028::CTA::001'];
        if (current) keys.push('PLY-028::CTA::002');
        if (seats.some((x) => x.localControllerSeatId !== current)) keys.push('PLY-028::CTA::003');
        assign(
          c,
          hostSeatSnapshot(
            { hostSeatView: 'ROSTER', revision: s.revision, seats, activeSeatIdOrNull: current },
            nav.navigationRequestId,
            'FORM_ACTION',
            keys,
          ),
        );
        return true;
      }
      if (nav && (key === 'NET-006::CTA::005' || key === 'PLY-028::CTA::002')) {
        currentNav(c, nav.expectedProjectionRevision, nav.actionKey, nav.sourceFormId);
        if (active.kind !== 'PLAYER') return denied();
        begin(
          c,
          s,
          {
            kind: 'GM',
            origin: active.origin,
            destinationFormId: d.readScene(active.origin) ? 'GM-001' : 'NET-016',
          },
          nav.navigationRequestId,
        );
        return true;
      }
      if (control?.operation === 'SELECT_SEAT') {
        const pre = b.last?.formId === 'NET-016';
        currentNav(
          c,
          control.expectedProjectionRevision,
          pre ? 'NET-016::CTA::006' : 'PLY-028::CTA::003',
        );
        if (
          active.kind === 'CANDIDATE' ||
          (active.kind === 'PLAYER' && active.localControllerSeatId === control.targetSeatId)
        )
          return denied();
        const t = player(s, active.origin, control.targetSeatId);
        if (pre && d.readScene(active.origin) !== null) return denied();
        begin(c, s, t, control.requestId);
        return true;
      }
      if (
        control ||
        m.messageType === 'ordinary.seat.control' ||
        m.messageType === 'projection.reconnect'
      )
        return denied();
      if (b.last?.forms.some((f) => f.id === 'PLY-028' || f.id === 'PLY-027')) return denied();
      return false;
    } catch (error) {
      if (completed || error instanceof HostSeatPublicationError) throw error;
      if (checkpoint) {
        // The correlation includes the GM's signed parent and selected hash.
        c.send(checkpointRefusal());
        return true;
      }
      const revisions = hostSeatVector(state?.revision ?? 0);
      if (command)
        c.send({
          messageType: 'command.refusal',
          protocolVersion: 1,
          commandId: command.commandId,
          lastLifecycleState: null,
          revisions,
          refusal: { code: 'GUARD_REJECTED' },
        });
      else if (nav || control)
        c.send({
          messageType: 'navigation.form-action.refusal',
          protocolVersion: 2,
          navigationRequestId: nav?.navigationRequestId ?? control!.requestId,
          revisions,
          presentationUnchanged: true,
          refusal: { code: 'NAVIGATION_UNAVAILABLE' },
        });
      else
        c.send({
          messageType: 'protocol.refusal',
          protocolVersion: 1,
          relatedCommandId: null,
          refusal: { code: 'UNRECOGNIZED', path: '$.hostSeatContext', value: null },
        });
      return true;
    }
  }
  let frames = Promise.resolve();
  return {
    enabled: () => enabled,
    canOfferLocalImport: (campaign: CampaignConnection): boolean => {
      if (!imports || state?.active?.kind !== 'GM' || !state.activeProof || !state.profiles.length)
        return false;
      // The former seat can still point at an archive after the native GM
      // creates a new campaign. Never open its live lobby for this new panel.
      if (!currentOrigin(state.active.origin)) return false;
      for (const [client, b] of sockets)
        if (
          client.campaign === campaign &&
          !b.nativeGm &&
          b.proof === state.activeProof &&
          authority(client).role === 'GM' &&
          client.supports?.(HOST_SEAT_ACK)
        )
          return d.readScene(state.active.origin) === null;
      return false;
    },
    managesGmOrigin: (scope: GmRequestReviewScope) => {
      if (state?.active?.kind !== 'GM' || owner() !== scope.ownerDeviceId) return false;
      const matches = (origin: HostSeatOrigin) =>
        origin.campaignId === scope.campaignId &&
        origin.gmContextId === scope.gmLocalContextId &&
        currentOrigin(origin);
      if (matches(state.active.origin)) return true;
      for (const [client, b] of sockets)
        if (
          b.nativeGm &&
          b.manageOrigin &&
          matches(b.manageOrigin) &&
          authority(client).role === 'GM'
        )
          return true;
      return false;
    },
    authority,
    acceptCreatedCampaign,
    deliveryEpoch: () => epoch,
    decorate,
    forget: (c: HostSeatClient) => {
      const binding = sockets.get(c);
      sockets.delete(c);
      const proof = binding?.proof;
      if (
        !proof ||
        !state?.importDelivered ||
        state.active?.kind !== 'CANDIDATE' ||
        state.active.imported?.destinationFormId !== 'NET-028'
      )
        return;
      // Serialize with the answer. Only the exact delivery which disappeared
      // may be rearmed, never the GM return already committed in its place.
      const receipt = state.activeReceiptIdOrNull;
      frames = frames
        .then(() => {
          const current = fresh();
          if (
            current.activeProof !== proof ||
            current.activeReceiptIdOrNull !== receipt ||
            !current.importDelivered ||
            liveImportHolder(current, c)
          )
            return;
          restoreUnanswered(current, c, randomUUID());
        })
        .catch(() => {
          // Recovery can lose its safe boundary while the connection closes.
          // Force a new verified RESUME, without sending any cached projection.
          for (const client of sockets.keys()) if (client.trusted()) client.retryHandoff?.();
        });
    },
    mayReadGmArt(gmContextId: string, key: string, checksum?: string) {
      if (state?.active?.kind !== 'GM' || !state.activeProof) return false;
      if (digest(key) === state.activeProof && state.active.origin.gmContextId === gmContextId)
        return currentOrigin(state.active.origin);
      if (!checksum || !/^[0-9a-f]{64}$/u.test(key)) return false;
      const commitment = nativeGmArtRequestId(key);
      for (const [client, b] of sockets) {
        if (
          b.nativeGm?.requestId !== commitment ||
          !b.last ||
          !isCampaignLobbyGmForm(b.last.formId) ||
          b.last.campaignArt !== checksum ||
          client.campaign.gmLocalContextId !== gmContextId
        )
          continue;
        const grant = authority(client);
        if (
          grant.role === 'GM' &&
          grant.gmContextId === gmContextId &&
          grant.campaignId === b.last.campaignId
        )
          return true;
      }
      return false;
    },
    handle(c: HostSeatClient, m: LocalNetworkClientMessage) {
      const result = frames.then(() => process(c, m));
      frames = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}
