import {
  archiveCopyNavigationId,
  archiveNavigationId,
  archiveReadRequest,
  campaignArchiveViewValue,
} from '@shared/campaign-archive.js';
import { admissionMechanicalSheetValue } from '@shared/campaign-admission-sheet.js';
import { validateGmImportBytes } from '../../src/host/gm-import-document.js';
import { createFixtureHostedCampaign } from './hosted-campaign-birth.js';
import { confirmedHostedContext, finishedGmRoute } from '../../src/host/server.js';
import { GM_IMPORT_COMMAND } from '../../src/host/gm-import-application.js';
import {
  CAMPAIGN_FINISH,
  archiveMenuPrefix,
  campaignFinishProjectionValue,
  campaignFinishRequest,
  campaignArchiveConfirmationValue,
} from '../../src/shared/campaign-finish.js';
import { GM_LINK_COMMANDS, gmImportProjectionValue } from '@shared/gm-import.js';
import { importedBinding, type ImportedEdit } from '../../src/shared/campaign-admission-review.js';
import { importedOwnerAdmissionValue } from '../../src/shared/campaign-admission-import.js';
import { processImportedAdmission } from '../../src/persistence/campaign-admission-import.js';
import {
  fenceReplicaFailure,
  hasReplicaStorageHistory,
  initializeReplicaStorage,
  readReplicaStorageWitness,
} from '../../src/persistence/replica-storage-witness.js';
import { assertReplicaContent } from '../../src/persistence/campaign-replica-content.js';
import type { CampaignEvidence } from '../../src/persistence/campaign-checkpoint-evidence.js';
import { planPlacement } from '../../src/persistence/campaign-admission-player.js';
import { admissionDecisionStorage } from '../../src/persistence/campaign-admission-decision.js';
import { readLocalGmProfile } from '../../src/persistence/campaign-creation.js';
import {
  createGmImportStore,
  acceptImportProof,
  decideImportOwner,
  readImportChallenge,
  readImportRecipient,
} from '../../src/persistence/gm-character-import.js';
import {
  pendingImportSourceRequest,
  readImportSource,
  sendImportSource,
} from '../../src/host/import-source-peer.js';
import {
  prepareImportProof,
  createImportSourceChallenge,
  verifyImportProof,
  importHostPeer,
  selectedSourceExport,
} from '../../src/host/import-source-proof.js';
import {
  commitLocalPostSave,
  openPlayerPostSave,
  navigateLocalPostSave,
  postSaveRevisions,
  postSaveCommon,
  type LocalPostSaveDependencies,
} from '../../src/host/local-character-post-save.js';
import {
  importPeerCurrentValue,
  importRecipientCurrentValue,
  verifyImportedProposalDigest,
  type ImportRecipientAddress,
} from '@shared/import-recipient.js';
import {
  assertImportRecipient,
  exchangeImport,
  listImportRecipients,
} from '../../src/host/import-peer.js';
import * as importTransport from '../../src/host/import-peer.js';
import { readLocalRecipient } from '../../src/persistence/import-recipient.js';
import { importBrowserCommand, recipientPresentationValue } from '@shared/import-recipient.js';
import { createTestPhaseDiagnostics } from './test-phase-diagnostics.js';
import { encodeDeviceAdmissionPeerCommand } from '../../src/host/device-admission-peer-commands.js';
import { decodeDeviceAdmissionPeerResponse } from '../../src/host/device-admission-peer-response.js';
import {
  encodeCampaignLobbyCheckCommand,
  decodeCampaignLobbyCheckResponse,
} from '../../src/host/campaign-connection-peer.js';
import * as peerChannelModule from '../../src/host/campaign-peer-channel.js';
import {
  campaignPeerStateValue,
  type CampaignPeerControlV3Message,
} from '@shared/campaign-lifecycle.js';
import * as localConnectionStore from '../../src/persistence/local-campaign-connection.js';
import { hostLocalCampaignOperationsSettled } from '../../src/persistence/host-local-campaign-operations.js';
import {
  readLocalCampaignConnection,
  observeLocalCampaignConnection,
  prepareLocalCampaignReconnect,
  settleLocalCampaignReconnect,
  replaceLocalCampaignReconnectLocator,
} from '../../src/persistence/local-campaign-connection.js';
import {
  encodeCampaignConnectionPeerCommand,
  decodeCampaignConnectionPeerResponse,
} from '../../src/host/campaign-connection-peer.js';
import {
  encodeAdmissionCapacityCommand,
  encodeAdmissionPeerCommand,
  decodeAdmissionPeerResponse,
  type AdmissionPeerResponse,
} from '../../src/host/campaign-admission-peer-codec.js';
import { campaignLifecycleGmAnchorValue } from '@shared/campaign-lifecycle.js';
import {
  campaignCheckpointHistoryValue,
  checkpointNavigationId,
  type CampaignCheckpointHistoryView,
} from '@shared/campaign-checkpoint-history.js';
import * as admissionPeerCodec from '../../src/host/campaign-admission-peer-codec.js';
import * as campaignSecretModule from '../../src/host/campaign-secret.js';
import {
  CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
  campaignLifecycleGmProjectionValue,
  campaignLifecycleGmRequest,
} from '@shared/campaign-lifecycle.js';
import { createCampaignGmScheduler } from '../../src/host/campaign-network-executor.js';
import { readCampaignCreationCursor } from '../../src/persistence/campaign-creation.js';
import type { NetworkWorkflowRequest } from '../../src/shared/network-application.js';
import * as localAdmissionStore from '../../src/persistence/local-campaign-admission.js';
import {
  campaignLobbyPlayerProjectionValue,
  campaignPeaceProjectionValue,
} from '@shared/campaign-lobby-presentation.js';
import Database from 'better-sqlite3';
import { encodeHostMessageV3 } from '../../src/shared/wire-v3-codec.js';
import { configurePersistenceDatabase } from '../../src/persistence/database.js';
import { applyMigrationSequence, applyMigrations } from '../../src/persistence/migrations/index.js';
import { openSchema31 } from './empty-import-schema.js';
import { migration0001 } from '../../src/persistence/migrations/0001-initial.js';
import { migration0002 } from '../../src/persistence/migrations/0002-local-character-checkpoint.js';
import { migration0003 } from '../../src/persistence/migrations/0003-device-identity.js';
import { migration0004 } from '../../src/persistence/migrations/0004-skill-presentation.js';
import { migration0005 } from '../../src/persistence/migrations/0005-symbiont-presentation.js';
import { migration0006 } from '../../src/persistence/migrations/0006-local-character-post-save.js';
import { migration0007 } from '../../src/persistence/migrations/0007-campaign-creation.js';
import { migration0008 } from '../../src/persistence/migrations/0008-network-installation-identity.js';
import { migration0009 } from '../../src/persistence/migrations/0009-device-admission.js';
import { migration0010 } from '../../src/persistence/migrations/0010-network-application.js';
import { migration0011 } from '../../src/persistence/migrations/0011-device-request-review.js';
import { readCampaignAdmissionAvailability } from '../../src/persistence/campaign-admission-decision.js';
import { verifiedCampaignFinish } from '../../src/persistence/campaign-finish.js';
import {
  advanceRevisions,
  commitCampaignCheckpoint,
  type CampaignCheckpoint,
} from '../../src/persistence/store.js';
import { createCampaignAdmissionRules } from '../../src/host/campaign-admission-service.js';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createServer } from 'node:http';
import { constants, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADMISSION_GM_WORKFLOW_IDS,
  admissionOwnerProjectionValue,
  admissionGmProjectionValue,
} from '../../src/shared/campaign-admission-presentation.js';
import { admissionReviewInputsValue } from '../../src/shared/campaign-admission-codec.js';
import { readLocalAdmission } from '../../src/persistence/local-campaign-admission.js';
import type { JsonObject } from '../../src/shared/wire-protocol.js';
import type { ProjectionSnapshotV2Message } from '../../src/shared/wire-v2-protocol.js';
import { NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS } from '../../src/shared/device-admission.js';
import { campaignQrPayload } from '../../src/shared/campaign-creation.js';
import {
  openPersistenceDatabase,
  bootstrapDeviceIdentity,
  loadDeviceId,
} from '../../src/persistence/index.js';
import { readHostedCampaignCreationOrigin } from '../../src/persistence/campaign-creation.js';
import { readHostedCurrentPausedCampaign } from '../../src/persistence/current-paused-campaign.js';
import {
  readHostedPausedCampaignIds,
  commitHostedNetworkCommand,
  type HostedNetworkPrincipal,
  readGmRequestReviewView,
  readHostedDeviceRequestCurrent,
  commitGmRequestReviewNavigation,
  commitGmRequestReviewDraft,
  commitGmDeviceRequestDecision,
  type NetworkGmDecisionRequest,
} from '../../src/persistence/network-device-request.js';
import {
  networkApplicationStorage as replicaFields,
  readLocalNetworkApplication,
  readLocalNetworkApplicationEvent,
  readLocalNetworkZeroSeatReturn,
  readLocalNetworkOutbox,
  readLocalNetworkDeliverySnapshot,
  readLocalNetworkRequestDeliverySnapshot,
  readLocalRequestLaneBinding,
  readLocalNetworkCancelSettlementEvent,
  commitLocalNetworkMutation,
} from '../../src/persistence/network-local-application.js';
import {
  createCreationFinalizationSetup,
  creationPropertySummaryRequest,
  creationFinalSaveRequest,
} from './creation-finalization-stage.js';
import { commitCreationFinalization } from '../../src/host/creation-finalization.js';
import { loadCreationWizardCheckpoint } from '../../src/host/creation-set-decide.js';
import {
  loadLocalCharacterExportBaseline,
  canonicalPostSaveJson,
  postSaveSha256,
  type LocalCharacterExportBaseline,
} from '../../src/host/local-character-export.js';
import { createCampaignBindManager } from '../../src/host/campaign-bind.js';
import { createCampaignNetworkEndpoint } from '../../src/host/campaign-network-endpoint.js';
import { createCampaignNetworkExecutor } from '../../src/host/campaign-network-executor.js';
import {
  initializeNetworkInstallation,
  loadNetworkInstallation,
} from '../../src/host/network-installation.js';
import { campaignPeerPublicIdentity } from '../../src/host/campaign-peer-identity.js';
import {
  acceptCampaignPeerChannel,
  connectCampaignPeerChannel,
} from '../../src/host/campaign-peer-channel.js';
import { parseCampaignLanAddress } from '../../src/host/campaign-lan-address.js';
import { validatePeerCampaignHeader } from '../../src/host/campaign-peer-handshake.js';
import {
  prepareMasterSecret,
  validateMasterSecretVerifier,
} from '../../src/host/campaign-secret.js';
import {
  createDeviceAdmissionPeerRuntime,
  type DeviceAdmissionPeerRuntimeLimits,
} from '../../src/host/device-admission-peer-runtime.js';
import { ordinarySeatViewValue } from '../../src/shared/ordinary-seat.js';
import { createLocalNetworkPeer } from '../../src/host/network-local-peer.js';
import type { DeviceAdmissionPeerResponse } from '../../src/host/device-admission-peer-response.js';
import {
  loadNetworkApplicationConfig,
  type NetworkApplicationConfig,
} from '../../src/host/network-application-config.js';
import {
  createLocalNetworkRuntime,
  type LocalNetworkConnection,
  type LocalNetworkShell,
  type LocalNetworkClientMessage,
  type LocalNetworkHostMessage,
} from '../../src/host/network-application.js';
import { isNetworkApplicationProjection } from '../../src/shared/network-application-codec.js';
import { validateFinalAdmissionCandidate } from '../../src/host/device-admission-candidate.js';

let phaseDiagnostics: ReturnType<typeof createTestPhaseDiagnostics>;
let networkProjectRoot = process.cwd();

let baseline: LocalCharacterExportBaseline,
  config: NetworkApplicationConfig,
  secret: Awaited<ReturnType<typeof prepareMasterSecret>>;
let player: Awaited<ReturnType<typeof createCreationFinalizationSetup>>,
  playerMaterial: ReturnType<typeof initializeNetworkInstallation>;
const zero = { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 };
const vector = (s: typeof zero) => ({
  stateRevision: s.stateRevision,
  projectionRevision: s.projectionRevision,
  actorVisibilityRevision: s.actorVisibilityRevision,
});
const cleaners: (() => Promise<void>)[] = [],
  dirs: string[] = [];
let limits: DeviceAdmissionPeerRuntimeLimits, channelLimits: NetworkApplicationConfig['channel'];
let vocabulary: Awaited<ReturnType<typeof loadProtocolVocabulary>>;
type NetworkFixtureOwner =
  | 'network-application-transport'
  | 'network-application-lifecycle'
  | 'network-application-admission-accepted'
  | 'network-application-admission-other'
  | 'network-application-peace'
  | 'host-local-application-returns';
export function setupNetworkFixture(owner: NetworkFixtureOwner) {
  phaseDiagnostics = createTestPhaseDiagnostics(owner);
  const modulePhase = phaseDiagnostics.begin('module.registered-to-cleanup');
  const startupPhase = phaseDiagnostics.begin('module.registered-to-beforeAll');
  beforeAll(async () => {
    const measuredPhase = phaseDiagnostics.begin('root.prepare');
    try {
      phaseDiagnostics.end(startupPhase);
      const inputsPhase = phaseDiagnostics.begin('root.source-inputs');
      vocabulary = await loadProtocolVocabulary(process.cwd());
      baseline = await loadLocalCharacterExportBaseline(process.cwd());
      config = await loadNetworkApplicationConfig(process.cwd());
      limits = config.transfer;
      channelLimits = config.channel;
      phaseDiagnostics.end(inputsPhase);
      secret = await prepareMasterSecret('Valid fixture secret', 'Valid fixture secret');
      const finalPhase = phaseDiagnostics.begin('root.real-final-prepare');
      player = await createCreationFinalizationSetup({
        prefix: 'local-application-source',
        raceChoice: 'FREE',
        diceInputMode: 'AUTO',
      });
      const current = commitCreationFinalization(
        player.setup.database,
        creationPropertySummaryRequest(player.current, 'local-source-summary'),
        'local-source-summary-receipt',
        player.dependencies,
      );
      commitCreationFinalization(
        player.setup.database,
        creationFinalSaveRequest(current, 'local-source-final'),
        'local-source-final-receipt',
        player.dependencies,
      );
      playerMaterial = initializeNetworkInstallation(player.setup.database);
      phaseDiagnostics.end(finalPhase);
    } finally {
      phaseDiagnostics.end(measuredPhase);
    }
  });
  afterEach(async () => {
    const measuredPhase = phaseDiagnostics.begin('case.cleanup');
    try {
      for (const close of cleaners.splice(0).reverse()) await close();
    } finally {
      phaseDiagnostics.end(measuredPhase);
    }
  });
  afterAll(() => {
    const measuredPhase = phaseDiagnostics.begin('module.cleanup');
    try {
      if (player.setup.database.open) player.setup.database.close();
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    } finally {
      phaseDiagnostics.end(measuredPhase);
      phaseDiagnostics.end(modulePhase);
      phaseDiagnostics.finish();
    }
  });
}

function client(twoSources = false, transportClosed?: () => boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'network-app-'));
  dirs.push(dir);
  const path = join(dir, 'player.sqlite');
  return player.setup.database.backup(path).then(async () => {
    if (twoSources) {
      const second = await createCreationFinalizationSetup({
        prefix: 'prepared-lobby-second',
        characterDraftId: randomUUID(),
        databasePath: path,
        raceChoice: 'PURE',
        diceInputMode: 'AUTO',
      });
      try {
        const summary = commitCreationFinalization(
          second.setup.database,
          creationPropertySummaryRequest(second.current, randomUUID()),
          randomUUID(),
          second.dependencies,
        );
        commitCreationFinalization(
          second.setup.database,
          creationFinalSaveRequest(summary, randomUUID()),
          randomUUID(),
          second.dependencies,
        );
      } finally {
        second.setup.database.close();
      }
    }
    const openPhase = phaseDiagnostics.begin('client.open-migrate');
    let db: ReturnType<typeof openPersistenceDatabase>;
    try {
      db = openPersistenceDatabase(path);
    } finally {
      phaseDiagnostics.end(openPhase);
    }
    let runtime: ReturnType<typeof createLocalNetworkRuntime>;
    let live = true,
      loseExit = false,
      loseDestination = false,
      loseOwnerProjection = false,
      loseReadyResponse = false,
      holdReadyRecoveryAfterLoss = false,
      holdReadyRecovery = false,
      blockReconnect = false,
      holdDecisionRecovery = false,
      loseLobbyObservation = false,
      loseAdmissionDelivery = false,
      loseAdmissionResponse = false,
      hideCapacity = false,
      loseCapacityResponse = false,
      lastExit: string | null = null,
      shellFinalId = player.setup.characterDraftId,
      shellForm: string | null = 'APP-002',
      shellContext: string | null = randomUUID();
    const sent: LocalNetworkHostMessage[] = [];
    const responses: DeviceAdmissionPeerResponse[] = [];
    let reconnectCount = 0;
    let dropPeer = () => {};
    let inspectionPeer!: ReturnType<typeof createLocalNetworkPeer>;
    const peerErrors: string[] = [];
    let beforeDeliver: (() => void | Promise<void>) | null = null;
    let afterReadyResponse: (() => void) | null = null;
    const c: LocalNetworkConnection = {
      networkScopeId: null,
      contextId: null,
      executableWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
      ...(transportClosed === undefined ? {} : { transportClosed }),
      trusted: () => live && db.open && loadDeviceId(db) === playerMaterial.ownerDeviceId,
    };
    const own = (id: string, formId: 'APP-002' | 'CHR-040'): ProjectionSnapshotV2Message => ({
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'player',
      revisions: zero,
      presentation: {
        assignment: { correlationId: id, reason: 'FORM_ACTION' },
        base: {
          formId,
          formType: 'screen',
          routeTemplate:
            formId === 'APP-002'
              ? '/player'
              : '/player/characters/:localCharacterId/create/chr-040',
          routeBindings:
            formId === 'APP-002'
              ? []
              : [{ parameterIndex: 0, source: 'inherited', value: player.setup.characterDraftId }],
          availableActionKeys: [],
          roleFilteredPayload: {},
        },
        layers: [],
      },
    });
    const shell: LocalNetworkShell = {
      get formId() {
        return shellForm;
      },
      get contextId() {
        return shellContext;
      },
      deviceId: playerMaterial.ownerDeviceId,
      revisions: zero,
      get sourceFinalIdOrNull() {
        return shellForm === 'CHR-040' ? shellFinalId : null;
      },
      get lastNetworkExitNavigationIdOrNull() {
        return lastExit;
      },
      enterNetwork() {
        lastExit = null;
        shellForm = null;
      },
      exitToPlayer(id) {
        if (loseExit) {
          loseExit = false;
          throw new Error('Simulated loss after durable close');
        }
        shellForm = 'APP-002';
        shellContext = randomUUID();
        lastExit = id;
        return own(id, 'APP-002');
      },
      returnToFinal(_source, id) {
        if (loseExit) {
          loseExit = false;
          throw new Error('Simulated loss after durable retained exit');
        }
        shellForm = 'CHR-040';
        shellContext = randomUUID();
        lastExit = id;
        return own(id, 'CHR-040');
      },
    };
    function start() {
      const catalog = player.setup.catalog;
      const peer = createLocalNetworkPeer({ database: db, baseline, config });
      inspectionPeer = peer;
      dropPeer = () => peer.current(c.networkScopeId!)?.close();
      runtime = createLocalNetworkRuntime({
        database: db,
        projectRoot: networkProjectRoot,
        baseline,
        config,
        postSave: {
          database: db,
          baseline,
          symbiontCatalog: catalog,
          loadCheckpoint: (id) => loadCreationWizardCheckpoint(db, id, catalog.skillStage, catalog),
          resumeForm: (checkpoint) => checkpoint.nextStageEnvelope.formId,
        },
        peer: {
          ...peer,
          async deliverLobbyReady(...args) {
            if (holdReadyRecovery) throw Error('Simulated unavailable Ready recovery');
            const result = await peer.deliverLobbyReady(...args);
            const after = afterReadyResponse;
            afterReadyResponse = null;
            after?.();
            if (loseReadyResponse) {
              loseReadyResponse = false;
              holdReadyRecovery = holdReadyRecoveryAfterLoss;
              throw Error('Simulated lost committed Ready reply');
            }
            return result;
          },
          async fetchAdmission(...args) {
            if (args[1] !== undefined && loseLobbyObservation) {
              loseLobbyObservation = false;
              throw Error('Simulated lost lobby observation after Ready ACK');
            }
            try {
              const result = await peer.fetchAdmission(...args);
              if (result.outcome === 'REFUSED') peerErrors.push(JSON.stringify(result));
              return result;
            } catch (error) {
              peerErrors.push(
                error instanceof Error ? (error.stack ?? error.message) : JSON.stringify(error),
              );
              throw error;
            }
          },
          async deliverAdmissionDecision(...args) {
            if (holdDecisionRecovery && args[2])
              throw Error('Simulated unavailable decision recovery');
            if (loseAdmissionDelivery) {
              loseAdmissionDelivery = false;
              throw new Error('Simulated lost channel before decision execution');
            }
            const result = await peer.deliverAdmissionDecision(...args);
            if (loseAdmissionResponse) {
              loseAdmissionResponse = false;
              loseCapacityResponse = true;
              hideCapacity = true;
              throw new Error('Simulated lost committed decision reply');
            }
            return result;
          },
          admissionCapacity(id) {
            if (hideCapacity) return null;
            if (
              loseOwnerProjection &&
              db
                .prepare(
                  "SELECT 1 FROM local_admission_event WHERE json_extract(record_json, '$.payload.kind')='ACK'",
                )
                .get() !== undefined
            ) {
              loseOwnerProjection = false;
              throw new Error('Simulated projection construction failure after durable owner ACK');
            }
            return peer.admissionCapacity(id);
          },
          async refreshAdmissionCapacity(...args) {
            const response = await peer.refreshAdmissionCapacity(...args);
            if (loseCapacityResponse) {
              loseCapacityResponse = false;
              hideCapacity = true;
              throw new Error('Simulated lost authenticated capacity response');
            }
            hideCapacity = false;
            return response;
          },
          async checkLobbyObservation(...args) {
            return peer.checkLobbyObservation(...args);
          },
          async retryConnection(...args) {
            return peer.retryConnection(...args);
          },
          async readConnection(...args) {
            try {
              return await peer.readConnection(...args);
            } catch (error) {
              peerErrors.push(
                error instanceof Error
                  ? (error.stack ?? error.message)
                  : 'unknown connection error',
              );
              throw error;
            }
          },
          async reconnect(...args) {
            reconnectCount++;
            if (blockReconnect) throw Error('Simulated offline peer');
            try {
              return await peer.reconnect(...args);
            } catch (error) {
              peerErrors.push(
                error instanceof Error ? (error.stack ?? error.message) : 'unknown reconnect error',
              );
              throw error;
            }
          },
          async deliver(scope, out) {
            const before = beforeDeliver;
            beforeDeliver = null;
            await before?.();
            try {
              const value = await peer.deliver(scope, out);
              responses.push(value);
              return value;
            } catch (error) {
              peerErrors.push(error instanceof Error ? (error.stack ?? error.message) : 'unknown');
              throw error;
            }
          },
          async recover(...args) {
            const value = await peer.recover(...args);
            responses.push(value);
            return value;
          },
        },
        discover: () => Promise.resolve({ offers: [], diagnostics: [], truncated: false }),
      });
    }
    start();
    cleaners.push(() => {
      runtime.close();
      if (db.open) db.close();
      return Promise.resolve();
    });
    const scope = () => ({
      ownerDeviceId: playerMaterial.ownerDeviceId,
      networkScopeId: c.networkScopeId!,
    });
    const state = () => readLocalNetworkApplication(db, scope());
    const send = async (m: LocalNetworkClientMessage) => {
      const measuredPhase = phaseDiagnostics.begin('player.send-handler');
      try {
        sent.length = 0;
        expect(
          await runtime.handle(m, c, shell, (value) => {
            if (
              loseDestination &&
              value.messageType === 'projection.snapshot' &&
              value.protocolVersion === 2 &&
              value.presentation.assignment.reason === 'COMMAND_DESTINATION'
            ) {
              loseDestination = false;
              throw new Error('Simulated encoder failure after terminal delivery');
            }
            sent.push(value);
          }),
        ).toBe(true);
        return sent;
      } finally {
        phaseDiagnostics.end(measuredPhase);
      }
    };
    const nav = async (action: string, from?: string) => {
      const s = c.networkScopeId === null ? null : state();
      const m = {
        messageType: 'navigation.form-action' as const,
        protocolVersion: 2 as const,
        navigationRequestId: randomUUID(),
        sourceFormId: (from ?? s?.formId ?? shellForm) as 'NET-001',
        actionKey: action as 'NET-001::CTA::001',
        expectedProjectionRevision: s?.projectionRevision ?? 0,
      };
      await send(m);
      return m;
    };
    const payload = () => {
      const last = sent.findLast(
        (m) => m.messageType === 'projection.snapshot' || m.messageType === 'network.draft.result',
      );
      if (last === undefined || !('presentation' in last))
        throw new Error('Missing destination ' + JSON.stringify(sent));
      return last.presentation.base.roleFilteredPayload;
    };
    const replace = async (
      variant: 'ADDRESS' | 'SELECTION' | 'CANCEL_REASON',
      values: JsonObject,
    ) => {
      const s = state();
      const m = {
        messageType: 'network.draft.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        scope: {
          networkScopeId: s.networkScopeId,
          contextId: c.contextId!,
          sourceFormId: s.formId,
        },
        expectedDraftRevision: s.draftRevision,
        expectedRevisions: vector(s),
        variant,
        values,
      } as LocalNetworkClientMessage;
      await send(m);
      return m;
    };
    const command = async (
      id:
        'UI-CMD-CONNECTION-OPEN' | 'UI-CMD-DEVICE-REQUEST-SUBMIT' | 'UI-CMD-DEVICE-REQUEST-CANCEL',
      extras: JsonObject,
    ) => {
      const s = state();
      const m = {
        messageType: 'command.request' as const,
        protocolVersion: 1 as const,
        commandKind: 'workflow-command' as const,
        workflowCommandId: id,
        commandId: randomUUID(),
        role: 'player' as const,
        expectedRevisions: vector(s),
        payload: {
          networkScopeId: s.networkScopeId,
          contextId: c.contextId!,
          expectedDraftRevision: s.draftRevision,
          ...extras,
        },
      };
      await send(m);
      return m;
    };
    return {
      get db() {
        return db;
      },
      path,
      c,
      shell,
      sent,
      responses,
      peerErrors,
      get peerForTest() {
        return inspectionPeer;
      },
      get runtimeForTest() {
        return runtime;
      },
      reconnectCount: () => reconnectCount,
      dropPeer: () => dropPeer(),
      goOffline() {
        blockReconnect = true;
        dropPeer();
      },
      beforeNextDeliver(value: () => void | Promise<void>) {
        beforeDeliver = value;
      },
      send,
      nav,
      payload,
      replace,
      command,
      state,
      scope,
      disconnect() {
        runtime.close();
      },
      revoke() {
        live = false;
      },
      final(sourceId = player.setup.characterDraftId) {
        shellFinalId = sourceId;
        shellForm = 'CHR-040';
        shellContext = randomUUID();
        lastExit = null;
      },
      newPlayerTab() {
        lastExit = null;
        c.networkScopeId = null;
        c.contextId = null;
        shellForm = 'APP-002';
        shellContext = randomUUID();
      },
      laterLocalNavigation() {
        shellForm = 'APP-004';
        shellContext = randomUUID();
        lastExit = null;
      },
      loseNextDestination() {
        loseDestination = true;
      },
      loseNextOwnerProjection() {
        loseOwnerProjection = true;
      },
      afterNextReadyResponse(value: () => void) {
        afterReadyResponse = value;
      },
      loseNextReadyResponse(holdRecovery = false) {
        loseReadyResponse = true;
        holdReadyRecoveryAfterLoss = holdRecovery;
      },
      holdReadyDelivery() {
        holdReadyRecovery = true;
      },
      holdDecisionRecovery() {
        holdDecisionRecovery = true;
      },
      releaseOwnerRecovery() {
        holdDecisionRecovery = false;
        holdReadyRecovery = false;
      },
      loseNextLobbyObservation() {
        loseLobbyObservation = true;
      },
      loseNextAdmissionDelivery() {
        loseAdmissionDelivery = true;
      },
      loseNextAdmissionResponseThenCapacity() {
        loseAdmissionResponse = true;
      },
      loseNextCapacityResponse() {
        loseCapacityResponse = true;
      },
      loseNextExit() {
        loseExit = true;
      },
      reopenShell(formId: 'APP-002' | 'CHR-040' | null, sourceId = player.setup.characterDraftId) {
        const measuredPhase = phaseDiagnostics.begin('client.reopen-shell');
        try {
          runtime.close();
          db.close();
          db = openPersistenceDatabase(path);
          c.networkScopeId = null;
          c.contextId = null;
          shellForm = formId;
          shellContext = randomUUID();
          shellFinalId = sourceId;
          lastExit = null;
          start();
        } finally {
          phaseDiagnostics.end(measuredPhase);
        }
      },
      async additionalOwnerView(
        networkScopeId = scope().networkScopeId,
        onPublished?: (message: LocalNetworkHostMessage) => void,
      ) {
        const connection: LocalNetworkConnection = { ...c, contextId: null, networkScopeId: null };
        const messages: LocalNetworkHostMessage[] = [];
        let failNextPush = false,
          failedPushes = 0;
        await runtime.handle(
          {
            messageType: 'network.local-context.resume',
            protocolVersion: 3,
            networkScopeId,
            reconnectRequestId: randomUUID(),
            knownRevisions: vector(readLocalNetworkApplication(db, { ...scope(), networkScopeId })),
            supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
            unacknowledgedCommandIds: [],
          },
          connection,
          shell,
          (message) => {
            if (
              failNextPush &&
              message.messageType === 'projection.snapshot' &&
              message.protocolVersion === 2 &&
              message.presentation.assignment.reason === 'HOST_SYSTEM_EVENT'
            ) {
              failNextPush = false;
              failedPushes++;
              throw new Error('Simulated transient owner publication failure');
            }
            messages.push(message);
            onPublished?.(message);
          },
        );
        return {
          connection,
          messages,
          async send(message: LocalNetworkClientMessage) {
            messages.length = 0;
            expect(
              await runtime.handle(message, connection, shell, (reply) => messages.push(reply)),
            ).toBe(true);
          },
          failNextPush() {
            failNextPush = true;
          },
          failedPushes: () => failedPushes,
        };
      },
      async restart(pending: readonly string[] = [], retiredScope?: string) {
        const measuredPhase = phaseDiagnostics.begin('client.restart-with-resume');
        try {
          const id = retiredScope ?? c.networkScopeId!,
            v = retiredScope === undefined ? vector(state()) : zero;
          runtime.close();
          db.close();
          db = openPersistenceDatabase(path);
          c.networkScopeId = null;
          c.contextId = null;
          shellForm = null;
          lastExit = null;
          start();
          await send({
            messageType: 'network.local-context.resume',
            protocolVersion: 3,
            networkScopeId: id,
            reconnectRequestId: randomUUID(),
            knownRevisions: v,
            supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
            unacknowledgedCommandIds: pending,
          });
        } finally {
          phaseDiagnostics.end(measuredPhase);
        }
      },
    };
  });
}

async function submittedPlayer(
  h: Awaited<ReturnType<typeof host>>,
  legacy = false,
  loseFirstBindingAck = false,
  beforeSubmit?: (p: Awaited<ReturnType<typeof client>>) => void,
) {
  return submitConnectedPlayer(
    await connectedPlayer(h),
    h,
    legacy,
    loseFirstBindingAck,
    beforeSubmit,
  );
}

async function connectedPlayer(
  h: Awaited<ReturnType<typeof host>>,
  twoSources = false,
  transportClosed?: () => boolean,
) {
  const p = await client(twoSources, transportClosed);
  await p.nav('APP-002::CTA::003', 'APP-002');
  await p.nav('NET-001::CTA::001');
  await p.replace('ADDRESS', {
    addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
  });
  await p.command('UI-CMD-CONNECTION-OPEN', {
    attemptId: p.state().plannedAttemptIdOrNull,
    addressOrQrPayload: p.state().addressOrQrPayload,
    selectedCampaignIdOrNull: null,
  });
  return p;
}

async function submitConnectedPlayer(
  p: Awaited<ReturnType<typeof client>>,
  h: Awaited<ReturnType<typeof host>>,
  legacy = false,
  loseFirstBindingAck = false,
  beforeSubmit?: (p: Awaited<ReturnType<typeof client>>) => void,
  candidateCount = 1,
) {
  const refs = (p.payload()['eligibleFinalCandidates'] as readonly JsonObject[])
    .slice(0, candidateCount)
    .map(({ name: _name, sourceSnapshotId: _snapshot, ...ref }) => ref);
  await p.replace('SELECTION', { selectedCandidates: refs });
  await p.nav('NET-003::CTA::001');
  expect(p.state().preparedBatchOrNull).toMatchObject({
    schemaVersion: 2,
    localControllerSeatId: p.state().tabId,
  });
  if (legacy) {
    const batch = p.state().preparedBatchOrNull!;
    await p.nav('NET-004::CTA::001');
    const {
      schemaVersion: _version,
      localControllerSeatId: _lane,
      batchSha256: _sha,
      ...body
    } = batch;
    const before = p.state();
    // A valid old batch is produced through the same store writer, never by editing old journal bytes.
    commitLocalNetworkMutation(
      p.db,
      {
        ...p.scope(),
        eventId: randomUUID(),
        receiptId: randomUUID(),
        expectedRevisions: vector(before),
        expectedDraftRevision: before.draftRevision,
        clientRequestJsonOrNull: null,
        mutation: {
          kind: 'PREPARE_BATCH',
          batch: {
            ...body,
            batchSha256: postSaveSha256(canonicalPostSaveJson(body)),
          },
        },
      },
      () => {
        if (!p.c.trusted() || loadDeviceId(p.db) !== p.scope().ownerDeviceId)
          throw new Error('Lost own source');
      },
    );
  }
  const batch = p.state().preparedBatchOrNull!;
  let originalHostedSubmit: unknown = null;
  if (legacy)
    p.beforeNextDeliver(() => {
      // Seed through the real schema10 writer, then forward-migrate before the upgraded peer replays it.
      expect(h.db.prepare('SELECT MAX(version) AS version FROM schema_migration').get()).toEqual({
        version: 10,
      });
      const commandId = p.state().pendingCommandIdOrNull!;
      const out = readLocalNetworkOutbox(p.db, p.scope(), commandId)!;
      if (out.intent.operation !== 'SUBMIT') throw new Error('Expected original legacy submit');
      commitHostedNetworkCommand(
        h.db,
        h.principal,
        {
          operation: 'SUBMIT',
          commandId,
          receiptId: randomUUID(),
          requestId: batch.requestId,
          technicalSessionId: batch.technicalSessionId,
          expectedConnectionRevision: batch.connectionRevision,
          batch,
          semanticBodyJson: out.intent.semanticBodyJson,
        },
        h.validate,
        () => {
          for (const candidate of batch.candidates)
            validateFinalAdmissionCandidate(
              candidate.canonicalWitnessText,
              p.scope().ownerDeviceId,
              candidate.descriptor,
              candidate.exportDocument,
              baseline,
              { maxWitnessBytes: config.transfer.maxWitnessBytes },
            );
        },
      );
      originalHostedSubmit = h.db
        .prepare('SELECT * FROM hosted_network_command WHERE command_id=?')
        .get(commandId);
      applyMigrations(h.db);
      expect(
        h.db.prepare('SELECT * FROM hosted_network_command WHERE command_id=?').get(commandId),
      ).toEqual(originalHostedSubmit);
      expect(h.db.prepare('SELECT MAX(version) AS version FROM schema_migration').get()).toEqual({
        version: 33,
      });
    });
  if (loseFirstBindingAck)
    p.db.exec(
      "CREATE TRIGGER fail_binding_ack BEFORE INSERT ON local_network_application_event WHEN json_extract(NEW.record_json,'$.input.mutation.kind')='LANE_BIND_ACK' BEGIN SELECT RAISE(ABORT,'binding ACK interrupted'); END",
    );
  beforeSubmit?.(p);
  const submit = await p.command('UI-CMD-DEVICE-REQUEST-SUBMIT', {
    requestId: batch.requestId,
    technicalSessionId: batch.technicalSessionId,
    connectionRevision: batch.connectionRevision,
    selectedCandidates: p.state().selectedCandidates,
  });
  expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-005');
  return { p, submit, batch, originalHostedSubmit };
}
function gmDecision(h: Awaited<ReturnType<typeof host>>, requestId: string, reject = false) {
  const scope = {
    ownerDeviceId: h.principal.hostOwnerDeviceId,
    gmLocalContextId: h.gmLocalContextId,
    campaignId: h.campaignId,
  };
  const guard = () => {
    if (loadDeviceId(h.db) !== scope.ownerDeviceId) throw new Error('Lost real GM owner');
    h.header();
  };
  let view = readGmRequestReviewView(h.db, scope, h.validate);
  if (view?.formId !== 'NET-017')
    view = commitGmRequestReviewNavigation(
      h.db,
      scope,
      {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: 'CMP-006',
        actionKey: 'CMP-006::CTA::002',
        expectedProjectionRevision: view?.projectionRevision ?? 0,
      },
      h.validate,
      guard,
    ).current;
  for (let n = 0; n < (reject ? 2 : 1); n++)
    view = commitGmRequestReviewDraft(
      h.db,
      scope,
      {
        messageType: 'network.gm-request-draft.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        scope: {
          gmLocalContextId: scope.gmLocalContextId,
          campaignId: scope.campaignId,
          sourceFormId: 'NET-017',
        },
        expectedRevisions: vector(view),
        expectedRequestQueueRevision: view.requestQueueRevision,
        values: {
          selectedRequestIdOrNull: requestId,
          decisionReason: reject ? 'Different candidates required' : '',
        },
      },
      h.validate,
      guard,
    ).current;
  const current = readHostedDeviceRequestCurrent(h.db, h.principal, requestId, h.validate);
  const common = {
    messageType: 'command.request' as const,
    protocolVersion: 1 as const,
    commandKind: 'workflow-command' as const,
    role: 'gm' as const,
    commandId: randomUUID(),
    expectedRevisions: vector(view),
  };
  const payload = { campaignId: h.campaignId, requestId, requestRevision: current.requestRevision };
  const request: NetworkGmDecisionRequest = reject
    ? {
        ...common,
        workflowCommandId: 'UI-CMD-DEVICE-REQUEST-REJECT',
        payload: { ...payload, reason: view.values.decisionReason },
      }
    : { ...common, workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW', payload };
  return commitGmDeviceRequestDecision(
    h.db,
    scope,
    { request, receiptId: randomUUID(), timestamp: '2026-10-30T12:00:00.000Z' },
    h.validate,
    guard,
  );
}

function holdNextPeerReconnect(peer: ReturnType<typeof createLocalNetworkPeer>) {
  let entered!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reconnect = peer.reconnect.bind(peer);
  const spy = vi.spyOn(peer, 'reconnect').mockImplementationOnce(async (...args) => {
    const connected = await reconnect(...args);
    entered();
    await held;
    return connected;
  });
  return {
    reached,
    release,
    restore() {
      release();
      spy.mockRestore();
    },
  };
}

async function leaveEmptySeatSelection(p: Awaited<ReturnType<typeof client>>) {
  const scope = p.scope();
  const session = p.state().sessionOrNull!;
  const navigate = async (actionKey: FormActionIntentV2Message['actionKey']) => {
    const last = p.sent.findLast(
      (message) => message.messageType === 'projection.snapshot' && message.protocolVersion === 2,
    );
    if (last?.messageType !== 'projection.snapshot' || last.protocolVersion !== 2)
      throw Error('Missing confirmed ordinary-seat view');
    const source = last.presentation.layers.at(-1) ?? last.presentation.base;
    expect(source.availableActionKeys).toContain(actionKey);
    const navigationRequestId = randomUUID();
    await p.send({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId,
      sourceFormId: source.formId,
      actionKey,
      expectedProjectionRevision: last.revisions.projectionRevision,
    });
    return navigationRequestId;
  };
  await navigate('NET-003::CTA::004');
  await navigate('APP-003::CTA::004');
  const exitNavigationId = await navigate('PLY-027::CTA::006');
  const proof = {
    networkScopeId: scope.networkScopeId,
    exitNavigationId,
    technicalSessionId: session.technicalSessionId,
  };
  expect(readLocalNetworkZeroSeatReturn(p.db, scope)).toEqual(proof);
  return { scope, session, proof };
}

function emptySeatReturnRequest(p: Awaited<ReturnType<typeof client>>, exitNavigationId: string) {
  return {
    messageType: 'ordinary.seat.control',
    protocolVersion: 3,
    operation: 'RESUME_EMPTY',
    requestId: randomUUID(),
    exitNavigationId,
    expectedProjectionRevision: p.shell.revisions.projectionRevision,
  } as const;
}

function emptySeatRecords(p: Awaited<ReturnType<typeof client>>) {
  return {
    events: p.db.prepare('SELECT * FROM local_network_application_event ORDER BY event_id').all(),
    tabs: p.db.prepare('SELECT * FROM local_network_tab').all(),
    outbox: p.db.prepare('SELECT * FROM local_network_outbox').all(),
  };
}

async function separateImportAuthor() {
  const author = await createCreationFinalizationSetup({
    prefix: 'independent-import-author',
    characterDraftId: randomUUID(),
    raceChoice: 'FREE',
    diceInputMode: 'AUTO',
  });
  const { database: db, catalog, characterDraftId: sourceUuid } = author.setup;
  cleaners.push(() => {
    if (db.open) db.close();
    return Promise.resolve();
  });
  const summary = commitCreationFinalization(
    db,
    creationPropertySummaryRequest(author.current, randomUUID()),
    randomUUID(),
    author.dependencies,
  );
  commitCreationFinalization(
    db,
    creationFinalSaveRequest(summary, randomUUID()),
    randomUUID(),
    author.dependencies,
  );
  initializeNetworkInstallation(db);
  return { db, catalog, sourceUuid };
}
async function prepareFinalForImport(
  h: Awaited<ReturnType<typeof host>>,
  parentEntryIdOrNull: string,
  independent = false,
) {
  const author = independent
    ? await separateImportAuthor()
    : {
        db: (await client()).db,
        catalog: player.setup.catalog,
        sourceUuid: player.setup.characterDraftId,
      };
  const { catalog, sourceUuid } = author;
  const d: LocalPostSaveDependencies = {
    database: author.db,
    baseline,
    symbiontCatalog: catalog,
    loadCheckpoint: (id) =>
      loadCreationWizardCheckpoint(author.db, id, catalog.skillStage, catalog),
    resumeForm: (c) => c.nextStageEnvelope.formId,
  };
  let editor = openPlayerPostSave(d, sourceUuid);
  if (independent) {
    editor = commitLocalPostSave(
      d,
      {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'player',
        expectedRevisions: postSaveRevisions(editor),
        workflowCommandId: 'UI-CMD-CHAR-LOCAL-METADATA-PATCH',
        commandId: randomUUID(),
        payload: {
          ...postSaveCommon(editor),
          variant: 'METADATA_PATCH',
          sourceFormId: 'CHR-040',
          stage: 'LOCAL_CHARACTER_POST_SAVE',
          expectedMetadataRevisionOrNull: editor.metadataRevision,
          values: { name: 'Персонаж автора', description: null, artAssetKeyOrLocalFile: null },
        },
      },
      randomUUID(),
      randomUUID,
    ).head;
  }
  const head = navigateLocalPostSave(d, editor, 'APP-010');
  const exportCommandId = randomUUID(),
    exportReceiptId = randomUUID();
  commitLocalPostSave(
    d,
    {
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'player',
      expectedRevisions: postSaveRevisions(head),
      workflowCommandId: 'UI-CMD-CHAR-EXPORT',
      commandId: exportCommandId,
      payload: {
        ...postSaveCommon(head),
        variant: 'EXPORT',
        sourceFormId: 'APP-010',
        stage: 'LOCAL_CHARACTER_POST_SAVE',
        expectedMetadataRevisionOrNull: head.metadataRevision,
      },
    },
    exportReceiptId,
    randomUUID,
  );
  const { documentText, descriptor } = selectedSourceExport(d, head, exportCommandId);
  const { db, campaignId } = h;
  const { candidateId, challenge, store, manage } = challengeExport(
    h,
    parentEntryIdOrNull,
    author.db,
    sourceUuid,
    documentText,
    descriptor.exportChecksum,
  );
  const proof = prepareImportProof(
    d,
    head,
    null,
    exportCommandId,
    exportReceiptId,
    campaignPeerPublicIdentity(loadNetworkInstallation(db)),
    challenge,
    randomUUID(),
    limits,
  );
  const verify = () => {
    verifyImportProof(db, baseline, documentText, challenge, proof, limits);
  };
  acceptImportProof(db, campaignId, candidateId, challenge, proof, verify);
  return {
    candidateId,
    sourceUuid,
    documentText,
    authorDatabase: author.db,
    authorDeviceId: loadDeviceId(author.db),
    revoke: (offerId: string) =>
      store.manage(manage(3, offerId), () => ({ kind: 'REVOKE', offerId }), verify),
    offer: (address: ImportRecipientAddress, revision: 2 | 4) =>
      store.manage(manage(revision, address), () => ({ kind: 'OFFER', address }), verify),
  };
}
function challengeExport(
  h: Awaited<ReturnType<typeof host>>,
  parentEntryIdOrNull: string,
  source: Database.Database,
  sourceUuid: string,
  documentText: string,
  documentChecksum: string,
) {
  const { db, campaignId, gmLocalContextId } = h,
    ownerDeviceId = loadDeviceId(db);
  const { masterProfileId, masterAuthorityRevision } = readLocalGmProfile(db, ownerDeviceId)!;
  const { revisions } = readCampaignCreationCursor(db, gmLocalContextId);
  const store = createGmImportStore(
    db,
    () => ({
      ownerDeviceId,
      campaignId,
      gmLocalContextId,
      masterProfileId,
      masterAuthorityRevision,
      revisions,
      parentEntryIdOrNull,
    }),
    () => new Date().toISOString(),
  );
  const panel = store.openPanel(randomUUID())!,
    picker = store.beginImport(randomUUID(), panel.revision)!;
  const { candidateId } = store.commit(
    {
      origin: picker.origin!,
      commandId: randomUUID(),
      // The confirmed picker is followed by FILE and the CHR-044 review.
      expectedRevisions: {
        ...revisions,
        projectionRevision: revisions.projectionRevision + picker.revision + 2,
      },
      sourceUuid,
      documentChecksum,
      documentText,
    },
    () => ({ sourceUuid, documentChecksum }),
    picker.revision,
  );
  const challenge = createImportSourceChallenge(
    db,
    campaignId,
    candidateId,
    documentText,
    importHostPeer(source),
  );
  const manage = (revision: number, body: unknown) => ({
    commandId: randomUUID(),
    candidateId,
    revision,
    expectedRevisions: revisions,
    requestSha256: postSaveSha256(canonicalPostSaveJson(body)),
  });
  store.manage(
    manage(0, challenge),
    () => ({ kind: 'CHALLENGE', challenge }),
    () => {
      throw new Error('proof missing');
    },
  );
  return { candidateId, challenge, store, manage };
}
async function offerFinalToRegisteredPlayer(
  h: Awaited<ReturnType<typeof host>>,
  address: ImportRecipientAddress,
  independent = false,
) {
  const prepared = await prepareFinalForImport(h, randomUUID(), independent);
  if (independent)
    expect(
      new Set([prepared.authorDeviceId, address.controllingDeviceId, loadDeviceId(h.db)]).size,
    ).toBe(3);
  prepared.offer(address, 2);
  return { ...prepared, offerAgain: () => prepared.offer(address, 4) };
}
async function visitGmPanel(
  gm: ReturnType<typeof gmClient>,
  sourceFormId: FormActionIntentV2Message['sourceFormId'],
  actionKey: FormActionIntentV2Message['actionKey'],
) {
  const { revisions } = await gm.campaign.project(gm.c);
  const navigationRequestId = randomUUID();
  await gm.send({
    messageType: 'navigation.form-action',
    protocolVersion: 2,
    navigationRequestId,
    sourceFormId,
    actionKey,
    expectedProjectionRevision: revisions.projectionRevision,
  });
  expect(gm.sent[0]?.messageType).toBe('projection.snapshot');
  return navigationRequestId;
}
const transportCases = () => {
  it('refreshes CHR-045 for late import registrations and refuses a departed seat with the same label', async () => {
    const h = await host();
    const gm = gmClient(h);
    gm.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      GM_IMPORT_COMMAND,
      ...Object.values(GM_LINK_COMMANDS),
    ];
    await visitGmPanel(gm, 'CMP-006', 'CMP-006::CTA::001');
    const entry = await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::004');
    const { candidateId, authorDeviceId } = await prepareFinalForImport(h, entry, true);
    const action = 'CHR-045::CTA::005';
    const timeout = { timeout: 15000 };
    // Observe the actual GM subscription. A fresh call to project() here would
    // miss a stale roster left on screen after a peer joins or drops.
    const roster = (...expected: ImportRecipientAddress[]) =>
      vi.waitFor(() => {
        const frame = gm.sent.at(-1);
        if (
          frame?.messageType !== 'projection.snapshot' ||
          frame.protocolVersion !== 2 ||
          frame.presentation.assignment.reason !== 'HOST_SYSTEM_EVENT' ||
          frame.presentation.base.formId !== 'CHR-045'
        )
          throw new Error('Waiting for live CHR-045');
        const view = gmImportProjectionValue(frame.presentation.base.roleFilteredPayload);
        if (view.formId !== 'CHR-045' || !view.ownerLink) throw new Error('Missing recipient list');
        const link = view.ownerLink;
        expect(view.committedReceiptOrNull?.candidateId).toBe(candidateId);
        expect(link).toMatchObject({ verified: true, status: 'WAITING', revision: 2, offer: null });
        expect(link.recipients).toHaveLength(expected.length);
        for (const address of expected) expect(link.recipients).toContainEqual(address);
        expect(view.safeBoundary).toBe(true);
        expect(frame.presentation.base.availableActionKeys.includes(action)).toBe(
          expected.length > 0,
        );
        return (address: ImportRecipientAddress) =>
          ({
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'gm',
            commandId: randomUUID(),
            workflowCommandId: GM_LINK_COMMANDS[action],
            expectedRevisions: frame.revisions,
            payload: {
              contextId: view.contextId,
              campaignId: view.campaignId,
              masterAuthorityRevision: view.masterAuthorityRevision,
              candidateId,
              importId: view.importId,
              linkRevision: link.revision,
              importJournalRevision: view.importJournalRevision,
              selection: { ...address },
            },
          }) as const;
      }, timeout);
    const register = async () => {
      const tab = await connectedPlayer(h);
      await tab.send(
        importBrowserCommand(
          'NET-003::CTA::006',
          randomUUID(),
          vector(tab.state()),
          tab.payload(),
          'У окна',
        ),
      );
      const { address } = recipientPresentationValue('NET-003', tab.payload()).importedRecipient
        .registration;
      expect(address.controllingDeviceId).not.toBe(authorDeviceId);
      return { tab, address };
    };
    await roster();
    const first = await register();
    await roster(first.address);
    const second = await register();
    expect(second.address.controllingDeviceId).toBe(first.address.controllingDeviceId);
    expect(second.address.controllerSeat).not.toBe(first.address.controllerSeat);
    const stale = (await roster(first.address, second.address))(first.address);
    first.tab.disconnect();
    const fresh = (await roster(second.address))(second.address);
    expect(fresh.expectedRevisions.projectionRevision).toBeGreaterThan(
      stale.expectedRevisions.projectionRevision,
    );
    await gm.send(stale);
    expect(gm.sent[0]?.messageType).toBe('command.refusal');
    expect(readImportRecipient(h.db, first.address)).toBeNull();
    expect(readImportRecipient(h.db, second.address)).toBeNull();
    await gm.send(fresh);
    expect(gm.sent[0]?.messageType).toBe('command.result');
    await vi.waitFor(
      () =>
        expect(second.tab.sent.at(-1)).toMatchObject({
          messageType: 'projection.snapshot',
          presentation: { base: { formId: 'NET-028' } },
        }),
      timeout,
    );
    const owner = recipientPresentationValue('NET-028', second.tab.payload()).importedRecipient;
    expect(owner.registration.address).toEqual(second.address);
    expect(owner.offerOrNull).toMatchObject({ candidateId, offerRevision: 3, receiptOrNull: null });
    expect(readImportRecipient(h.db, first.address)).toBeNull();
    expect(h.db.prepare('SELECT * FROM hosted_device_request').all()).toEqual([]);
    expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual([]);
  }, 60000);

  it('refuses an altered offer and restores the exact NET-028 DECLINE before replaying its lost APP-002 exit', async () => {
    const h = await host(),
      p = await connectedPlayer(h);
    await gmClient(h).nav();
    const scope = p.scope();
    await p.send(
      importBrowserCommand(
        'NET-003::CTA::006',
        randomUUID(),
        vector(p.state()),
        p.payload(),
        'Отказ',
      ),
    );
    const { address } = recipientPresentationValue('NET-003', p.payload()).importedRecipient
      .registration;
    const { candidateId } = await offerFinalToRegisteredPlayer(h, address);
    await vi.waitFor(
      () =>
        expect(p.sent.at(-1)).toMatchObject({
          messageType: 'projection.snapshot',
          presentation: { base: { formId: 'NET-028' } },
        }),
      { timeout: 15000 },
    );
    const offered = recipientPresentationValue('NET-028', p.payload());
    const intent = importBrowserCommand(
      'NET-028::CTA::002',
      randomUUID(),
      vector(offered),
      p.payload(),
    );
    const links = () =>
      h.db
        .prepare('SELECT * FROM gm_import_link_event WHERE candidate_id=? ORDER BY revision')
        .all(candidateId);
    const local = () => readLocalRecipient(p.db, scope);
    const before = links(),
      revision = local().revision;
    for (const fields of [
      { offerId: randomUUID() },
      { candidateId: randomUUID() },
      { authorityRevision: 999 },
      { claimingPlayerId: randomUUID() },
      { signature: 'A'.repeat(86) + '==' },
    ]) {
      await p.send({ ...intent, payload: { ...intent.payload, ...fields } });
      expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
      expect(links()).toEqual(before);
      expect(local().revision).toBe(revision);
    }
    p.loseNextExit();
    await expect(p.send(intent)).rejects.toThrow();
    const receipt = local().receipts.get(intent.commandId)!;
    expect(receipt.result).toMatchObject({
      acknowledgement: {
        kind: 'CLAIM',
        receipt: {
          candidateId,
          decision: 'DECLINE',
          campaignCharacterId: null,
          admissionBatchId: null,
        },
      },
    });
    expect(p.sent).toMatchObject([{ messageType: 'command.result', receipt }]);
    const committed = links();
    expect(committed).toHaveLength(before.length + 1);
    expect(
      h.db
        .prepare('SELECT status,reserved_source_uuid FROM gm_import_link WHERE candidate_id=?')
        .get(candidateId),
    ).toEqual({ status: 'DECLINE', reserved_source_uuid: null });
    expect(
      h.db.prepare('SELECT * FROM campaign_character_copy WHERE campaign_id=?').all(h.campaignId),
    ).toEqual([]);
    await p.restart([intent.commandId], scope.networkScopeId);
    expect(p.sent).toMatchObject([
      { messageType: 'command.replay', receipt },
      { messageType: 'session.reconnect.capabilities' },
      { messageType: 'projection.snapshot', presentation: { base: { formId: 'APP-002' } } },
    ]);
    expect(p.payload()).not.toHaveProperty('importedRecipient');
    expect(links()).toEqual(committed);
    expect(listImportRecipients(h.db, h.campaignId)).toEqual([]);
  });

  it('fences a colliding CLAIM after another address used its command ID to DECLINE', async () => {
    const h = await host();
    await gmClient(h).nav();
    const offer = async (label: string, independent: boolean) => {
      const prepared = await prepareFinalForImport(h, randomUUID(), independent);
      const p = await connectedPlayer(h);
      await p.send(
        importBrowserCommand(
          'NET-003::CTA::006',
          randomUUID(),
          vector(p.state()),
          p.payload(),
          label,
        ),
      );
      const { address } = recipientPresentationValue('NET-003', p.payload()).importedRecipient
        .registration;
      prepared.offer(address, 2);
      await vi.waitFor(
        () =>
          expect(p.sent.at(-1)).toMatchObject({
            messageType: 'projection.snapshot',
            presentation: { base: { formId: 'NET-028' } },
          }),
        { timeout: 15000 },
      );
      const view = recipientPresentationValue('NET-028', p.payload());
      expect(view.importedRecipient.offerOrNull?.candidateId).toBe(prepared.candidateId);
      return { p, address, view, scope: p.scope() };
    };
    const first = await offer('Первый', false);
    const id = randomUUID();
    await first.p.send(
      importBrowserCommand('NET-028::CTA::002', id, vector(first.view), first.p.payload()),
    );
    const declined = readLocalRecipient(first.p.db, first.scope).receipts.get(id)!;
    expect(declined.result).toMatchObject({
      acknowledgement: { kind: 'CLAIM', receipt: { decision: 'DECLINE' } },
    });
    const { p, address, view, scope } = await offer('Второй', true);
    expect(address.claimingPlayerId).not.toBe(first.address.claimingPlayerId);
    const claim = importBrowserCommand('NET-028::CTA::001', id, vector(view), p.payload());
    const local = () => readLocalRecipient(p.db, scope);
    const decisions = () =>
      h.db.prepare('SELECT * FROM gm_import_link_event WHERE command_id=?').all(id);
    const original = decisions();
    expect(original).toHaveLength(1);
    await expect(p.send(claim)).rejects.toThrow();
    expect(local().pending?.request).toEqual(claim);
    expect(decisions()).toEqual(original);
    await p.restart([id]);
    expect(p.sent).toMatchObject([
      { messageType: 'command.refusal', commandId: id, refusal: { code: 'GUARD_REJECTED' } },
      { messageType: 'session.reconnect.capabilities' },
      { messageType: 'projection.snapshot', presentation: { base: { formId: 'NET-028' } } },
    ]);
    expect(JSON.stringify(p.sent)).not.toContain(declined.receiptId);
    expect(local().pending).toBeNull();
    expect(local().receipts.has(id)).toBe(false);
    const restored = recipientPresentationValue('NET-028', p.payload());
    expect(restored.importedRecipient).toEqual(view.importedRecipient);
    expect(readImportRecipient(h.db, address)?.receiptOrNull).toBeNull();
    const fresh = importBrowserCommand(
      'NET-028::CTA::001',
      randomUUID(),
      vector(restored),
      p.payload(),
    );
    await p.send(fresh);
    expect(readImportRecipient(h.db, address)?.receiptOrNull).toMatchObject({
      commandId: fresh.commandId,
      decision: 'CLAIM',
    });
    expect(decisions()).toEqual(original);
    expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toHaveLength(1);
  }, 60000);

  it('encrypts the recipient request and reply and checks the tab again for every read', async () => {
    const h = await host();
    const p = await connectedPlayer(h);
    const current = p.peerForTest.current(p.scope().networkScopeId)!;
    const session = p.state().sessionOrNull!;
    const binding = {
      technicalSessionId: session.technicalSessionId,
      receiptId: session.receiptId,
      controllerSeat: p.state().tabId,
    };
    const transcript: string[] = [];
    let fenced = false;
    const channel: peerChannelModule.CampaignPeerClientChannel = {
      deviceIdentity: current.deviceIdentity,
      hostIdentity: current.hostIdentity,
      campaign: current.campaign,
      get closed() {
        return current.closed;
      },
      get needsHostPin() {
        return current.needsHostPin;
      },
      close: () => current.close(),
      confirmHostPin: (identity) => current.confirmHostPin(identity),
      async call(request, beforeSend) {
        // The host committed at BEGIN. A later veto must not discard the reply.
        if (!fenced && request.includes('IMPORT_PLAYER_CHUNK'))
          fenced = fenceReplicaFailure(p.db, h.campaignId);
        transcript.push(request);
        const reply = await current.call(request, beforeSend);
        transcript.push(reply);
        return reply;
      },
    };
    const intent = {
      kind: 'REGISTER',
      label: 'Private recipient label',
      commandId: randomUUID(),
      requestSha256: postSaveSha256(randomUUID()),
    } as const;
    const check = () => expect(channel.closed).toBe(false);
    const apply = {
      binding,
      registrationId: null,
      mode: 'APPLY',
      intent,
      knownDigest: null,
    } as const;
    const first = await exchangeImport(p.db, channel, apply, config.transfer, check);
    if (first === 'UNCHANGED' || !first.current) throw new Error('Missing registration');
    const registration = first.current.registration;
    expect(registration.address.label).toBe(intent.label);
    expect(fenced).toBe(true);
    const frames = transcript.length;
    await expect(exchangeImport(p.db, channel, apply, config.transfer, check)).rejects.toThrow();
    expect(transcript).toHaveLength(frames);
    const read = {
      binding,
      registrationId: registration.receiptId,
      mode: 'READ',
      intent: null,
      knownDigest: postSaveSha256(canonicalPostSaveJson(first.current)),
    } as const;
    expect(await exchangeImport(p.db, channel, read, config.transfer, check)).toBe('UNCHANGED');
    const wire = transcript.join('\n');
    expect(wire).toContain('IMPORT_PLAYER_CHUNK');
    for (const value of [
      intent.label,
      registration.address.claimingPlayerId,
      registration.receiptId,
      intent.commandId,
      binding.controllerSeat,
      binding.technicalSessionId,
    ])
      expect(wire).not.toContain(value);
    await expect(
      exchangeImport(
        p.db,
        channel,
        { ...read, binding: { ...binding, controllerSeat: randomUUID() } },
        config.transfer,
        check,
      ),
    ).rejects.toThrow();
    expect(h.db.prepare('SELECT count(*) AS n FROM hosted_import_recipient').get()).toEqual({
      n: 1,
    });
  });

  it('registers only the authenticated remote tab, without a SUBMIT, and fences forged identities', async () => {
    const h = await host();
    const p = await connectedPlayer(h);
    const open = p.state();
    const cmd = importBrowserCommand(
      'NET-003::CTA::006',
      randomUUID(),
      vector(open),
      p.payload(),
      'Первое место',
    );
    const requestCount = () =>
      h.db.prepare('SELECT count(*) AS n FROM hosted_device_request').get();
    const registered = () => listImportRecipients(h.db, h.campaignId);
    expect(registered()).toEqual([]);
    await p.send({ ...cmd, payload: { ...cmd.payload, claimingPlayerId: randomUUID() } });
    expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
    await p.send({
      ...cmd,
      payload: {
        ...cmd.payload,
        label: 'Я'.repeat(peerChannelModule.CAMPAIGN_PEER_CHANNEL_MAX_BYTES),
      },
    });
    expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
    expect(readLocalRecipient(p.db, p.scope()).revision).toBe(0);
    p.dropPeer();
    await p.send(cmd);
    expect(p.sent).toMatchObject([
      { messageType: 'command.result' },
      {
        messageType: 'projection.snapshot',
        presentation: { base: { formId: 'NET-003', availableActionKeys: [] } },
      },
    ]);
    const { registration } = recipientPresentationValue('NET-003', p.payload()).importedRecipient;
    expect(registration.address).toMatchObject({
      campaignId: h.campaignId,
      technicalSessionId: open.sessionOrNull!.technicalSessionId,
      controllingDeviceId: p.scope().ownerDeviceId,
      controllerSeat: open.tabId,
      label: 'Первое место',
    });
    expect(registered()).toEqual([registration.address]);
    expect(requestCount()).toEqual({ n: 0 });
    const first = p.sent[0];
    if (first?.messageType !== 'command.result') throw new Error('Expected own receipt');
    const receipt = first.receipt;
    await p.send({ ...cmd, payload: { ...cmd.payload, label: 'Подмена' } });
    expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
    await p.send(cmd);
    expect(p.sent[0]).toMatchObject({ messageType: 'command.replay', receipt });
    expect(p.state()).toEqual(open);
    await expect(p.additionalOwnerView()).rejects.toThrow();
    const sibling = await connectedPlayer(h);
    expect(sibling.payload()).not.toHaveProperty('importedRecipient');
    expect(sibling.scope().ownerDeviceId).toBe(p.scope().ownerDeviceId);
    const next = importBrowserCommand(
      'NET-003::CTA::006',
      randomUUID(),
      vector(sibling.state()),
      sibling.payload(),
      'Второе место',
    );
    await sibling.send(next);
    const other = recipientPresentationValue('NET-003', sibling.payload()).importedRecipient
      .registration.address;
    expect(other.claimingPlayerId).not.toBe(registration.address.claimingPlayerId);
    expect(other.controllerSeat).not.toBe(registration.address.controllerSeat);
    expect(other.technicalSessionId).not.toBe(registration.address.technicalSessionId);
    expect(registered()).toHaveLength(2);
    expect(() =>
      assertImportRecipient(h.db, {
        ...other,
        claimingPlayerId: registration.address.claimingPlayerId,
      }),
    ).toThrow();
    p.disconnect();
    await vi.waitFor(() => expect(registered()).toEqual([other]));
    expect(() => assertImportRecipient(h.db, registration.address)).toThrow();
    h.db
      .prepare('UPDATE hosted_import_recipient SET player_id=? WHERE player_id=?')
      .run(randomUUID(), other.claimingPlayerId);
    expect(registered()).toEqual([]);
    expect(requestCount()).toEqual({ n: 0 });
  });

  it('checks a legacy REGISTER against OPEN before saving the first unrelated checkpoint', async () => {
    const h = await host({ legacySchema: 31 });
    const p = await connectedPlayer(h);
    await p.send(
      importBrowserCommand(
        'NET-003::CTA::006',
        randomUUID(),
        vector(p.state()),
        p.payload(),
        'У окна',
      ),
    );
    const address = recipientPresentationValue('NET-003', p.payload()).importedRecipient
      .registration.address;
    expect(address.campaignId).toBe(h.campaignId);
    expect(h.db.prepare('SELECT * FROM hosted_device_request').all()).toEqual([]);
    const bytes = h.db.serialize();
    for (const variant of ['intact', 'receipt', 'signature'] as const) {
      const db = new Database(Buffer.from(bytes));
      try {
        configurePersistenceDatabase(db);
        if (variant === 'receipt')
          expect(
            db.prepare('UPDATE hosted_import_recipient SET receipt_id=?').run(randomUUID()).changes,
          ).toBe(1);
        if (variant === 'signature')
          expect(
            db.prepare("UPDATE hosted_import_recipient SET signature=printf('%088d',0)").run()
              .changes,
          ).toBe(1);
        expect(applyMigrations(db)).toBe(33);
        const before = db.serialize();
        const advance = () =>
          commitCampaignCheckpoint(db, h.campaignId, () =>
            advanceRevisions(
              db,
              { entity: 'campaign', entityId: h.campaignId },
              { stateChanged: false, projectionChanged: true, actorVisibilityChanged: false },
            ),
          );
        if (variant === 'intact') {
          advance();
          expect(db.prepare('SELECT version_index FROM campaign_checkpoint_version').all()).toEqual(
            [{ version_index: 1 }],
          );
        } else {
          expect(advance).toThrow();
          expect(db.serialize().equals(before)).toBe(true);
        }
      } finally {
        db.close();
      }
    }
  });

  it('recovers the exact OPEN and SESSION once if an idle channel closes during an import read', async () => {
    const h = await host(),
      p = await connectedPlayer(h);
    await p.send(
      importBrowserCommand(
        'NET-003::CTA::006',
        randomUUID(),
        vector(p.state()),
        p.payload(),
        'У окна',
      ),
    );
    const scope = p.scope();
    const first = p.peerForTest.current(scope.networkScopeId)!;
    const before = readLocalRecipient(p.db, scope);
    const attempts = p.reconnectCount(),
      responses = p.responses.length;
    const exchange = importTransport.exchangeImport;
    let restored = false;
    const lookup = vi
      .spyOn(importTransport, 'exchangeImport')
      .mockImplementationOnce((...args) => {
        const request = exchange(...args);
        first.close();
        return request;
      })
      .mockImplementationOnce(async (...args) => {
        const reply = await exchange(...args);
        restored = reply === 'UNCHANGED';
        return reply;
      });
    try {
      await vi.waitFor(() => expect(restored).toBe(true), { timeout: 15000 });
      expect(listImportRecipients(h.db, h.campaignId)).toEqual([before.registration?.address]);
      expect(lookup.mock.calls.slice(0, 2).map(([, , request]) => request.mode)).toEqual([
        'READ',
        'READ',
      ]);
      expect(p.reconnectCount()).toBe(attempts + 1);
      expect(p.responses.slice(responses)).toMatchObject([
        {
          outcome: 'ACK',
          operation: 'CONNECTION_RECOVER',
          current: { kind: 'SESSION', session: p.state().sessionOrNull },
        },
      ]);
      const second = p.peerForTest.current(scope.networkScopeId);
      expect(second).not.toBe(first);
      expect(second?.hostIdentity).toEqual(first.hostIdentity);
      expect(readLocalRecipient(p.db, scope)).toEqual(before);
    } finally {
      lookup.mockRestore();
    }
  });

  it.each(['IMPORT_PLAYER_KEY', 'IMPORT_PLAYER_BEGIN'])(
    'blocks queued %s on a recipient conflict and recovers the absent registration',
    async (operation) => {
      const h = await host();
      const p = await connectedPlayer(h);
      const open = p.state();
      const cmd = importBrowserCommand(
        'NET-003::CTA::006',
        randomUUID(),
        vector(open),
        p.payload(),
        'Получатель',
      );
      const channel = p.peerForTest.current(open.networkScopeId)!;
      const call = channel.call.bind(channel);
      const capacity = encodeAdmissionCapacityCommand({
        schemaVersion: 1,
        operation: 'ADMISSION_CAPACITY_READ',
        technicalSessionId: open.sessionOrNull!.technicalSessionId,
      });
      let confirmed = false;
      const writes = vi.spyOn(WebSocket.prototype, 'send');
      const exchange = importTransport.exchangeImport;
      const dispatch = vi
        .spyOn(importTransport, 'exchangeImport')
        .mockImplementationOnce((db, peer, lookup, limits, check) => {
          expect(peer).toBe(channel);
          expect(lookup.mode).toBe('APPLY');
          // The live channel is frozen. Keep the actual channel and its queue for both calls.
          return exchange(
            db,
            {
              ...peer,
              get closed() {
                return peer.closed;
              },
              get needsHostPin() {
                return peer.needsHostPin;
              },
              confirmHostPin: peer.confirmHostPin.bind(peer),
              close: peer.close.bind(peer),
              call(request, beforeSend) {
                if (!request.includes(operation)) return call(request, beforeSend);
                const read = call(capacity).then((response) => {
                  const result = admissionPeerCodec.decodeAdmissionCapacityResponse(response);
                  confirmed = result.outcome === 'CAPACITY';
                });
                const queued = call(request, beforeSend);
                fenceReplicaFailure(p.db, h.campaignId);
                return Promise.all([read, queued]).then(([, reply]) => reply);
              },
            },
            lookup,
            limits,
            check,
          );
        });
      try {
        await expect(p.send(cmd)).rejects.toThrow();
        expect(confirmed).toBe(true);
        const frames = writes.mock.calls.map(([frame]) => frame);
        expect(frames).toContainEqual(expect.stringContaining('ADMISSION_CAPACITY_READ'));
        expect(frames).not.toContainEqual(expect.stringContaining(operation));
      } finally {
        dispatch.mockRestore();
        writes.mockRestore();
      }
      const local = () => readLocalRecipient(p.db, p.scope());
      expect(local().pending?.request).toEqual(cmd);
      await p.restart([cmd.commandId]);
      expect(p.sent[0]).toMatchObject({ messageType: 'command.refusal', commandId: cmd.commandId });
      expect(local()).toMatchObject({ pending: null, registration: null });
      expect(local().receipts.has(cmd.commandId)).toBe(false);
      expect(h.db.prepare('SELECT * FROM hosted_import_recipient').all()).toEqual([]);
    },
  );

  it('restores ordinary NET-003 on the first reconnect when REGISTER never reached the host', async () => {
    const h = await host();
    const p = await connectedPlayer(h);
    const available = p.payload()['capacityForecast'];
    const session = p.state().sessionOrNull;
    const register = (label: string) =>
      importBrowserCommand(
        'NET-003::CTA::006',
        randomUUID(),
        vector(p.state()),
        p.payload(),
        label,
      );
    const lost = register('У окна');
    const transport = vi
      .spyOn(importTransport, 'exchangeImport')
      .mockRejectedValueOnce(Error('Disconnected before REGISTER dispatch'));
    try {
      await expect(p.send(lost)).rejects.toThrow('Disconnected before REGISTER dispatch');
    } finally {
      transport.mockRestore();
    }
    expect(readLocalRecipient(p.db, p.scope()).pending?.request).toEqual(lost);
    expect(listImportRecipients(h.db, h.campaignId)).toEqual([]);
    await p.restart([lost.commandId]);
    expect(p.sent).toMatchObject([
      { messageType: 'command.refusal', commandId: lost.commandId },
      { messageType: 'session.reconnect.capabilities' },
      { messageType: 'projection.snapshot', presentation: { base: { formId: 'NET-003' } } },
    ]);
    expect(p.payload()).not.toHaveProperty('importedRecipient');
    expect(p.payload()['capacityForecast']).toEqual(available);
    expect(p.state().sessionOrNull).toEqual(session);
    expect(readLocalRecipient(p.db, p.scope())).toMatchObject({
      pending: null,
      registration: null,
    });
    expect(listImportRecipients(h.db, h.campaignId)).toEqual([]);
    const next = register('У двери');
    await p.send(next);
    expect(readLocalRecipient(p.db, p.scope()).registration?.commandId).toBe(next.commandId);
    expect(listImportRecipients(h.db, h.campaignId)).toMatchObject([{ label: 'У двери' }]);
  });

  it('recovers the committed registration after losing the local ACK and rejects a rewritten journal', async () => {
    const h = await host();
    const p = await connectedPlayer(h);
    const cmd = importBrowserCommand(
      'NET-003::CTA::006',
      randomUUID(),
      vector(p.state()),
      p.payload(),
      'Получатель',
    );
    p.db
      .exec(`CREATE TEMP TRIGGER lose_registration_ack BEFORE INSERT ON local_import_recipient_event
      WHEN json_extract(NEW.record_json,'$.event.kind')='ACK'
      BEGIN SELECT RAISE(ABORT,'lost registration ACK'); END;`);
    await expect(p.send(cmd)).rejects.toThrow();
    expect(readLocalRecipient(p.db, p.scope()).pending?.request).toEqual(cmd);
    const row = () => h.db.prepare('SELECT * FROM hosted_import_recipient').all();
    const before = row();
    expect(before).toHaveLength(1);
    expect(fenceReplicaFailure(p.db, h.campaignId)).toBe(true);
    await p.restart([cmd.commandId]);
    expect(p.sent).toMatchObject([
      { messageType: 'command.replay', receipt: { commandId: cmd.commandId } },
      { messageType: 'session.reconnect.capabilities' },
      { messageType: 'projection.snapshot', presentation: { base: { formId: 'NET-003' } } },
    ]);
    const local = readLocalRecipient(p.db, p.scope());
    expect(local.pending).toBeNull();
    expect(listImportRecipients(h.db, h.campaignId)).toEqual([local.registration?.address]);
    expect(row()).toEqual(before);
    p.db
      .prepare(
        `UPDATE local_import_recipient_event SET record_json=json_set(record_json,'$.origin.tabId',?)
      WHERE revision=1`,
      )
      .run(randomUUID());
    expect(() => readLocalRecipient(p.db, p.scope())).toThrow();
  });

  const importOutcomes = [
    'ACTIVE',
    'PROPOSED',
    'GM_REJECTED',
    'PLAYER_DECLINED',
    'PLAYER_DECLINED_AFTER_CAPACITY_CHANGE',
  ] as const;
  const importFlow = {
    async run(
      outcome: (typeof importOutcomes)[number] | 'OVER_LIMIT' | 'BLOCKED_SIBLING',
      ordinary?: Awaited<ReturnType<ReturnType<typeof createAdmissionScenario>['importSite']>>,
      upgradeAfterExport?: () => void,
    ) {
      const resize = outcome === 'PLAYER_DECLINED_AFTER_CAPACITY_CHANGE';
      const blocked = outcome === 'PROPOSED' || outcome === 'BLOCKED_SIBLING';
      const replica = upgradeAfterExport === undefined;
      const directory =
        resize || outcome === 'PROPOSED' || (replica && outcome === 'ACTIVE')
          ? mkdtempSync(join(tmpdir(), 'master-import-'))
          : null;
      if (directory) dirs.push(directory);
      const path = directory ? join(directory, 'host.sqlite') : ':memory:';
      let h = ordinary?.h ?? (await host({ capacity: 1, path, replica }));
      const p = await connectedPlayer(h);
      let gm = ordinary?.gm ?? gmClient(h);
      const workflows = [
        ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
        ...ADMISSION_GM_WORKFLOW_IDS,
        ...(resize || ordinary ? CAMPAIGN_LIFECYCLE_WORKFLOW_IDS : []),
      ];
      gm.c.executableReview = workflows;
      const separate = outcome === 'ACTIVE';
      if (!separate && !ordinary) await gm.nav();
      await p.send(
        importBrowserCommand(
          'NET-003::CTA::006',
          randomUUID(),
          vector(p.state()),
          p.payload(),
          'Владелец',
        ),
      );
      const { address } = recipientPresentationValue('NET-003', p.payload()).importedRecipient
        .registration;
      if (separate) {
        await visitGmPanel(gm, 'CMP-006', 'CMP-006::CTA::001');
        await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::004');
      }
      const { candidateId, sourceUuid, revoke, offerAgain, authorDatabase, documentText } =
        await offerFinalToRegisteredPlayer(h, address, separate || !!ordinary);
      expect(importRecipientCurrentValue(readImportRecipient(h.db, address))).toMatchObject({
        candidateId,
        sourceUuid,
        returnMode: 'REMOTE_PLAYER',
        returnFormId: 'APP-002',
        handoffIdOrNull: null,
        receiptOrNull: null,
      });
      const waitFor = async (form: 'NET-003' | 'NET-028' | 'NET-027' | 'NET-006' | 'NET-007') => {
        await vi.waitFor(
          () =>
            expect(p.sent.at(-1)).toMatchObject({
              messageType: 'projection.snapshot',
              presentation: { base: { formId: form } },
            }),
          { timeout: 15000 },
        );
        return recipientPresentationValue(form, p.payload());
      };
      let owner = await waitFor('NET-028');
      let stale: ReturnType<typeof importBrowserCommand> | null = null;
      if (separate) {
        const first = owner.importedRecipient.offerOrNull!;
        expect(first.name).toBe('Персонаж автора');
        stale = importBrowserCommand('NET-028::CTA::001', randomUUID(), vector(owner), p.payload());
        revoke(first.offerId);
        expect((await waitFor('NET-003')).importedRecipient.offerOrNull).toBeNull();
        offerAgain();
        owner = await waitFor('NET-028');
        expect(owner.importedRecipient.offerOrNull?.offerId).not.toBe(first.offerId);
      }
      const claim = importBrowserCommand(
        'NET-028::CTA::001',
        randomUUID(),
        vector(owner),
        p.payload(),
      );
      if (stale) {
        await p.send(stale);
        expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
        expect(readImportRecipient(h.db, address)?.receiptOrNull).toBeNull();
      }
      const copies = () =>
        ordinary
          ? h.db
              .prepare(
                'SELECT * FROM campaign_character_copy WHERE campaign_id=? AND source_uuid=?',
              )
              .all(h.campaignId, sourceUuid)
          : h.db
              .prepare('SELECT * FROM campaign_character_copy WHERE campaign_id=?')
              .all(h.campaignId);
      // Only the recipient sees the conflict. Recovery must leave
      // the original host rows intact and settle precisely the pending intent.
      async function recoverImportAfterFence(command: ReturnType<typeof importBrowserCommand>) {
        const recipient = () => readLocalRecipient(p.db, p.scope());
        const snapshot = () => ({
          copies: copies(),
          claim: readImportRecipient(h.db, address)?.receiptOrNull,
          review: h.db
            .prepare('SELECT * FROM master_admission_event WHERE campaign_id=? ORDER BY command_id')
            .all(h.campaignId),
          ready: h.db
            .prepare("SELECT * FROM campaign_lobby_event WHERE kind='READY' ORDER BY command_id")
            .all(),
        });
        p.db
          .exec(`CREATE TEMP TRIGGER lose_recipient_ack BEFORE INSERT ON local_import_recipient_event
          WHEN json_extract(NEW.record_json,'$.event.kind')='ACK'
          BEGIN SELECT RAISE(ABORT,'lost recipient ACK'); END;`);
        await expect(p.send(command)).rejects.toThrow();
        expect(recipient().pending?.request).toEqual(command);
        const accepted = snapshot();
        expect(fenceReplicaFailure(p.db, h.campaignId)).toBe(true);
        await p.restart([command.commandId]);
        const saved = recipient();
        expect(saved.pending).toBeNull();
        const receipt = saved.receipts.get(command.commandId);
        expect(receipt?.commandId).toBe(command.commandId);
        expect(p.sent[0]).toMatchObject({ messageType: 'command.replay', receipt });
        expect(snapshot()).toEqual(accepted);
      }
      expect(copies()).toHaveLength(0);
      if (outcome === 'ACTIVE') {
        const { offerId, offerRevision, authorityRevision, signature } =
          owner.importedRecipient.offerOrNull!;
        const noop = vi.fn(() => undefined);
        const snapshot = h.db.serialize();
        expect(() =>
          decideImportOwner(
            h.db,
            address,
            {
              candidateId,
              offerId,
              offerRevision,
              authorityRevision,
              signature,
              commandId: claim.commandId,
              decision: 'CLAIM',
              requestSha256: postSaveSha256(canonicalPostSaveJson(claim)),
            },
            () => noop,
          ),
        ).toThrow();
        expect(noop).toHaveBeenCalledTimes(1);
        expect(h.db.serialize().equals(snapshot)).toBe(true);
        expect(readImportRecipient(h.db, address)?.receiptOrNull).toBeNull();
      }
      if (outcome === 'PROPOSED') {
        p.db.exec(`CREATE TEMP TRIGGER lose_claim_ack BEFORE INSERT ON local_import_recipient_event
          WHEN json_extract(NEW.record_json,'$.event.kind')='ACK'
          BEGIN SELECT RAISE(ABORT,'lost claim ACK'); END;`);
        await expect(p.send(claim)).rejects.toThrow();
        expect(readLocalRecipient(p.db, p.scope()).pending?.request).toEqual(claim);
        const committed = readImportRecipient(h.db, address)?.receiptOrNull;
        expect(committed).toMatchObject({
          candidateId,
          decision: 'CLAIM',
          commandId: claim.commandId,
        });
        const snapshot = () => ({
          copies: copies(),
          links: h.db
            .prepare('SELECT * FROM gm_import_link_event WHERE command_id=?')
            .all(claim.commandId),
          admissions: h.db
            .prepare('SELECT * FROM master_admission_event WHERE campaign_id=?')
            .all(h.campaignId),
        });
        const before = snapshot();
        expect(before.copies).toHaveLength(1);
        expect(before.links).toHaveLength(1);
        expect(before.admissions).toHaveLength(1);
        const { campaignId, port } = h;
        gm.runtime.close();
        gm.gmScheduler.close();
        await h.close();
        h = await host({ path, port, campaignId, replica });
        gm = gmClient(h);
        gm.c.executableReview = workflows;
        expect(readImportRecipient(h.db, address)?.receiptOrNull).toEqual(committed);
        expect(snapshot()).toEqual(before);
        expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toEqual([]);
        await p.restart([claim.commandId]);
        expect(p.sent[0]).toMatchObject({
          messageType: 'command.replay',
          receipt: { commandId: claim.commandId },
        });
        expect(readLocalRecipient(p.db, p.scope()).pending).toBeNull();
        expect((await waitFor('NET-028')).importedRecipient.offerOrNull?.receiptOrNull).toEqual(
          committed,
        );
        expect(snapshot()).toEqual(before);
      } else if (outcome === 'GM_REJECTED') {
        await recoverImportAfterFence(claim);
      } else {
        await p.send(claim);
      }
      expect(readImportRecipient(h.db, address)?.receiptOrNull).toMatchObject({
        candidateId,
        commandId: claim.commandId,
        decision: 'CLAIM',
      });
      const claimed = await waitFor('NET-028');
      const receipt = claimed.importedRecipient.offerOrNull!.receiptOrNull!;
      expect(receipt).toMatchObject({ candidateId, decision: 'CLAIM' });
      expect(claimed.importedRecipient.admissionOrNull).toBeNull();
      if (replica) expectReplicaClaim(h.db, h.campaignId, claim.commandId);
      const { campaignCharacterId, admissionBatchId, ownerClaimReceiptId } = receipt;
      expect(copies()).toMatchObject([
        {
          campaign_character_id: campaignCharacterId,
          source_uuid: sourceUuid,
          lifecycle_state: 'PROPOSED',
        },
      ]);
      expect(h.db.prepare('SELECT * FROM hosted_device_request').all()).toHaveLength(
        ordinary ? 1 : 0,
      );
      expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toEqual([]);
      const claimedCopy = copies();
      await p.restart([claim.commandId]);
      expect((await waitFor('NET-028')).importedRecipient.offerOrNull?.receiptOrNull).toEqual(
        receipt,
      );
      expect(copies()).toEqual(claimedCopy);
      if (separate) {
        await visitGmPanel(gm, 'GM-001', 'GM-001::CTA::013');
        await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::006');
        await gm.nav();
      }
      const reviewView = (current: Awaited<ReturnType<typeof gm.runtime.project>>) => {
        const active = current.layers?.at(-1) ?? current.base;
        return {
          id: active.formId,
          p: active.roleFilteredPayload,
          revisions: current.revisions,
          actions: active.availableActionKeys,
        };
      };
      const view = async () => reviewView(await gm.runtime.project(gm.c));
      const queue = await view();
      expect(queue.id).toBe('NET-017');
      expect(queue.p['importedReviews']).toMatchObject([
        {
          kind: 'IMPORTED_REVIEW',
          admissionBatchId,
          ownerClaimReceiptId,
          candidateId,
          campaignCharacterId,
          requestIdOrNull: null,
        },
      ]);
      // Drive the next action from the addressed response, just as a GM client does.
      // Keep the original request for retries after a mismatched binding or checksum.
      // Re-read after independent commands, explicit rollback checks and restarts.
      type ReviewView = Awaited<ReturnType<typeof view>>;
      const edit = async (
        sourceFormId: 'NET-017' | 'NET-019' | 'NET-020' | 'NET-022' | 'GM-019',
        values: ImportedEdit,
        checked: ReviewView,
      ) => {
        const { id, p: payload, revisions } = checked;
        expect(id).toBe(sourceFormId);
        const binding = importedBinding(
          sourceFormId === 'NET-017' ? (payload['importedReviews'] as JsonObject[])[0] : payload,
        );
        const update = {
          messageType: 'network.admission-view.replace',
          protocolVersion: 3,
          admissionOrigin: 'MASTER_IMPORT',
          draftUpdateId: randomUUID(),
          contextId: h.gmLocalContextId,
          campaignId: h.campaignId,
          sourceFormId,
          ...binding,
          expectedRevisions: revisions,
          values,
        } as const;
        await gm.send({ ...update, ownerClaimReceiptId: randomUUID() });
        expect(gm.sent[0]).toMatchObject({
          messageType: 'network.admission-draft.refusal',
          draftUpdateId: update.draftUpdateId,
          contextId: update.contextId,
          campaignId: update.campaignId,
          admissionBatchId,
          presentationUnchanged: true,
        });
        if (resize && checked === queue) {
          // Schedule a fault from the actual INSERT, before the first post-commit
          // continuation. Neither the cursor nor the campaign checkpoint moves.
          const db = h.db;
          const head = db.prepare<[string], { record_sha256: string }>(
            'SELECT record_sha256 FROM master_admission_head WHERE campaign_id=?',
          );
          const change = db.prepare(
            'UPDATE master_admission_head SET record_sha256=? WHERE campaign_id=?',
          );
          const fault: { saved?: string; changed?: number; outside?: boolean } = {};
          db.function('interrupt_import_publication', () => {
            queueMicrotask(() => {
              fault.outside = !db.inTransaction;
              const saved = head.get(h.campaignId);
              if (!saved) return;
              fault.saved = saved.record_sha256;
              fault.changed = change.run('0'.repeat(64), h.campaignId).changes;
            });
            return 1;
          });
          db.exec(`CREATE TEMP TRIGGER hold_import_response AFTER INSERT ON master_admission_event
            BEGIN SELECT interrupt_import_publication(); END`);
          try {
            await expect(gm.send(update)).rejects.toThrow(
              'Network publication failed after durable acknowledgement',
            );
            expect(fault).toMatchObject({ outside: true, changed: 1 });
            expect(gm.sent).toEqual([]);
            expect(
              db
                .prepare('SELECT COUNT(*) AS n FROM master_admission_event WHERE command_id=?')
                .get(update.draftUpdateId),
            ).toEqual({ n: 1 });
          } finally {
            db.exec('DROP TRIGGER hold_import_response');
            if (fault.saved !== undefined) change.run(fault.saved, h.campaignId);
          }
        }
        await gm.send(update);
        const result = gm.sent[0];
        expect(result).toMatchObject({
          messageType: 'network.admission-draft.result',
          protocolVersion: 3,
          projectionRole: 'gm',
          draftUpdateId: update.draftUpdateId,
          contextId: update.contextId,
          campaignId: update.campaignId,
          admissionBatchId,
        });
        if (result?.messageType !== 'network.admission-draft.result')
          throw new Error('Missing addressed draft result');
        return reviewView({ ...result.presentation, revisions: result.revisions });
      };
      const nav = async (
        sourceFormId: FormActionIntentV2Message['sourceFormId'],
        actionKey: FormActionIntentV2Message['actionKey'],
        checked?: ReviewView,
      ) => {
        const { id, revisions, actions } = checked ?? (await view());
        expect(id).toBe(sourceFormId);
        expect(actions).toContain(actionKey);
        const navigationRequestId = randomUUID();
        await gm.send({
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId,
          sourceFormId,
          actionKey,
          expectedProjectionRevision: revisions.projectionRevision,
        });
        const result = gm.sent[0];
        expect(result).toMatchObject({
          messageType: 'projection.snapshot',
          protocolVersion: 2,
          projectionRole: 'gm',
          presentation: {
            assignment: { correlationId: navigationRequestId, reason: 'FORM_ACTION' },
          },
        });
        if (result?.messageType !== 'projection.snapshot' || result.protocolVersion !== 2)
          throw new Error('Missing addressed navigation response');
        return reviewView({ ...result.presentation, revisions: result.revisions });
      };
      const opened = await edit('NET-017', { kind: 'OPEN', actionKey: 'NET-017::CTA::001' }, queue);
      const reviewPreview = await nav('NET-018', 'NET-018::CTA::004', opened);
      expect(reviewPreview.actions).not.toContain('NET-021::CTA::005');
      if (outcome === 'GM_REJECTED') {
        const rejection = await nav('NET-021', 'NET-021::CTA::002', reviewPreview);
        expect(rejection.actions).not.toContain('NET-022::CTA::003');
        const reason = 'Персонаж не подходит для этой кампании.';
        const current = await edit('NET-022', { kind: 'REASON', reason }, rejection);
        expect(current.actions).toContain('NET-022::CTA::003');
        const reject = {
          messageType: 'command.request',
          protocolVersion: 1,
          commandKind: 'workflow-command',
          role: 'gm',
          commandId: randomUUID(),
          workflowCommandId: 'UI-CMD-ADMISSION-GM-REJECT',
          expectedRevisions: current.revisions,
          payload: {
            ...importedBinding(current.p),
            contextId: h.gmLocalContextId,
            campaignId: h.campaignId,
            admissionOrigin: 'MASTER_IMPORT',
            expectedCampaignRevision: (current.p['capacityPreview'] as JsonObject)[
              'evaluatedCampaignRevision'
            ]!,
            previewChecksumOrNull: null,
            reasonOrNull: reason,
          },
        } as const;
        await gm.send(reject);
        expect(gm.sent[0]?.messageType).toBe('command.result');
        const rejected = await waitFor('NET-007');
        expect(rejected.importedRecipient.admissionOrNull).toMatchObject({
          result: outcome,
          gmReasonOrNull: reason,
          proposalOrNull: null,
          playerDecisionOrNull: null,
        });
        await gm.send(reject);
        expect(gm.sent[0]?.messageType).toBe('command.replay');
        expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toEqual([]);
        expect(copies()).toMatchObject([
          {
            campaign_character_id: campaignCharacterId,
            source_uuid: sourceUuid,
            lifecycle_state: 'DECLINED',
          },
        ]);
        return;
      }
      const returned = await nav('NET-021', 'NET-021::CTA::001', reviewPreview);
      const reopened = await edit(
        'NET-017',
        { kind: 'OPEN', actionKey: 'NET-017::CTA::001' },
        returned,
      );
      let groupView = await nav('NET-018', 'NET-018::CTA::003', reopened);
      const draft = admissionReviewInputsValue(groupView.p['reviewDraft']);
      if (outcome === 'ACTIVE') {
        const before = groupView;
        const changes = () => h.db.prepare('SELECT total_changes() AS n').get();
        const count = changes();
        await gm.send({
          messageType: 'network.admission-view.replace',
          protocolVersion: 3,
          admissionOrigin: 'MASTER_IMPORT',
          draftUpdateId: randomUUID(),
          contextId: h.gmLocalContextId,
          campaignId: h.campaignId,
          sourceFormId: 'NET-020',
          ...importedBinding(before.p),
          expectedRevisions: before.revisions,
          values: {
            kind: 'EDIT',
            inputs: {
              ...draft,
              groupAssignmentOrNull: { kind: 'EXISTING', groupId: randomUUID() },
              locationAssignmentOrNull: { location: 'Лагерь', subLocationOrNull: null },
            },
          },
        });
        expect(gm.sent[0]?.messageType).toBe('network.admission-draft.refusal');
        expect(changes()).toEqual(count);
        groupView = await view();
        expect(groupView).toEqual(before);
      }
      const assigned = await edit(
        'NET-020',
        {
          kind: 'EDIT',
          inputs: {
            ...draft,
            groupAssignmentOrNull: { kind: 'START' },
            locationAssignmentOrNull: { location: 'Лагерь', subLocationOrNull: null },
          },
        },
        groupView,
      );
      const afterGroup = await nav('NET-020', 'NET-020::CTA::002', assigned);
      const inventoryView = await nav('NET-018', 'NET-018::CTA::002', afterGroup);
      const inputs = admissionReviewInputsValue(inventoryView.p['reviewDraft']);
      let weaponView = await edit(
        'NET-019',
        {
          kind: 'EDIT',
          inputs: {
            ...inputs,
            massReview: {
              ...inputs.massReview,
              decision: blocked ? 'PENDING_MASTER_APPROVAL' : 'APPROVED',
            },
            inventoryReview: {
              ...inputs.inventoryReview,
              status: 'FINAL',
              unresolvedSourceEntryIds: [],
            },
            moneyReview: { status: 'FINAL', amountOrNull: 42 },
          },
        },
        inventoryView,
      );
      const weaponRequests = weaponView.p['validatedWeaponRequests'] as readonly {
        requestId: string;
        validationReceiptId: string;
      }[];
      for (const { requestId, validationReceiptId } of weaponRequests) {
        const weapon = await nav('NET-019', 'NET-019::CTA::004', weaponView);
        const input = {
          weaponReviewInput: { kind: 'VALIDATED_REQUEST', requestId, validationReceiptId },
          decision: 'APPROVE',
          overrideProfileOrNull: null,
          reasonOrNull: null,
        } as const;
        const preview = await edit('GM-019', { kind: 'WEAPON_DRAFT', input }, weapon);
        expect(preview.p['requestIdOrNull']).toBeNull();
        expect(preview.p['weaponRequestIdOrNull']).toBe(requestId);
        expect(preview.actions).toContain('GM-019::CTA::005');
        await gm.send({
          messageType: 'command.request',
          protocolVersion: 1,
          commandKind: 'workflow-command',
          role: 'gm',
          commandId: randomUUID(),
          workflowCommandId: 'UI-CMD-GM-WEAPON-REQUEST-RESOLVE',
          expectedRevisions: preview.revisions,
          payload: {
            ...importedBinding(preview.p),
            contextId: h.gmLocalContextId,
            campaignId: h.campaignId,
            admissionOrigin: 'MASTER_IMPORT',
            input,
          },
        });
        expect(gm.sent[0]?.messageType).toBe('command.result');
        weaponView = await view();
      }
      const afterInventory = await nav('NET-019', 'NET-019::CTA::002', weaponView);
      const ready = await nav('NET-018', 'NET-018::CTA::004', afterInventory);
      expect(ready.p['missingRequiredFields']).toEqual([]);
      expect(ready.p['fullCampaignCopyDiffs']).toMatchObject([
        {
          reviewCopyIdOrNull: null,
          campaignCharacterIdOrNull: campaignCharacterId,
          sourceUuid,
          blockers: blocked
            ? [
                {
                  kind: 'MASS_PENDING',
                  campaignCharacterIdOrNull: campaignCharacterId,
                  reviewCopyIdOrNull: null,
                },
              ]
            : [],
        },
      ]);
      expect(ready.actions).toContain('NET-021::CTA::005');
      // CMP-014 may shrink to one ACTIVE while an accepted PROPOSED still holds a second place.
      const resized = {
        activePlayerCapacity: 1,
        activePcCount: 1,
        occupiedCampaignPlaceCount: 2,
        fitsCurrentCapacity: false,
      };
      if (outcome === 'ACTIVE') {
        const preview = (overrides: JsonObject) =>
          admissionGmProjectionValue('NET-021', {
            ...ready.p,
            capacityPreview: {
              ...(ready.p['capacityPreview'] as JsonObject),
              ...resized,
              ...overrides,
            },
          });
        expect(preview({})).toMatchObject({ capacityPreview: resized });
        expect(() => preview({ activePcCount: 2 })).toThrow();
        expect(() => preview({ occupiedCampaignPlaceCount: 6 })).toThrow();
        expect(() => preview({ fitsCurrentCapacity: true })).toThrow();
      }
      const publish = {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-ADMISSION-GM-ACCEPT',
        expectedRevisions: ready.revisions,
        payload: {
          ...importedBinding(ready.p),
          contextId: h.gmLocalContextId,
          campaignId: h.campaignId,
          admissionOrigin: 'MASTER_IMPORT',
          expectedCampaignRevision: (ready.p['capacityPreview'] as JsonObject)[
            'evaluatedCampaignRevision'
          ]!,
          previewChecksumOrNull: ready.p['proposalChecksum']!,
          reasonOrNull: null,
        },
      } as const;
      await gm.send({
        ...publish,
        payload: { ...publish.payload, previewChecksumOrNull: '0'.repeat(64) },
      });
      expect(gm.sent[0]).toMatchObject({
        messageType: 'command.refusal',
        commandId: publish.commandId,
      });
      await gm.send(publish);
      expect(gm.sent[0]?.messageType).toBe('command.result');
      expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toEqual([]);
      const rules = createCampaignAdmissionRules(baseline, config.transfer.maxWitnessBytes).rules;
      const publication = processImportedAdmission(
        h.db,
        gm.scope,
        h.validate,
        rules,
        address,
        receipt,
        null,
        () => assertImportRecipient(h.db, address),
      );
      const remote = importPeerCurrentValue({
        registration: claimed.importedRecipient.registration,
        offerOrNull: readImportRecipient(h.db, address),
        admissionOrNull: publication.current,
      });
      expect(remote.admissionOrNull?.formId).toBe('NET-027');
      verifyImportedProposalDigest(remote, (value) => postSaveSha256(canonicalPostSaveJson(value)));
      const review = await waitFor('NET-027');
      const packet = review.importedRecipient.admissionOrNull!;
      expect(packet).toEqual(remote.admissionOrNull);
      expect(packet.proposalOrNull?.fullCampaignCopyDiffs).toEqual(
        ready.p['fullCampaignCopyDiffs'],
      );
      if (outcome === 'OVER_LIMIT') {
        expect(packet).toMatchObject({
          canAccept: false,
          capacityRecheck: { ...resized, activePlayerCapacity: 2 },
        });
        const pending = await connectedPlayer(h);
        const registration = importBrowserCommand(
          'NET-003::CTA::006',
          randomUUID(),
          vector(pending.state()),
          pending.payload(),
          'У двери',
        );
        pending.db
          .exec(`CREATE TEMP TRIGGER lose_registration_ack BEFORE INSERT ON local_import_recipient_event
          WHEN json_extract(NEW.record_json,'$.event.kind')='ACK'
          BEGIN SELECT RAISE(ABORT,'lost registration ACK'); END;`);
        await expect(pending.send(registration)).rejects.toThrow();
        expect(readLocalRecipient(pending.db, pending.scope()).pending?.request).toEqual(
          registration,
        );
        const registrations = () =>
          h.db.prepare('SELECT * FROM hosted_import_recipient ORDER BY player_id').all();
        const saved = registrations();
        expect(saved).toHaveLength(2);
        await nav('NET-021', 'NET-021::CTA::001');
        await gm.nav(false);
        await visitGmPanel(gm, 'CMP-006', 'CMP-006::CTA::001');
        await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::003');
        await visitGmPanel(gm, 'CMP-008', 'CMP-008::CTA::005');
        const settings = lifecycleProjection(await gm.runtime.project(gm.c));
        expect(settings.currentCapacity).toBe(2);
        await gm.send(
          campaignLifecycleGmRequest(settings, 'CMP-014::CTA::002', randomUUID(), {
            newCapacity: 1,
          }),
        );
        expect(gm.sent[0]?.messageType).toBe('command.result');
        await pending.restart([registration.commandId]);
        expect(pending.sent[0]).toMatchObject({
          messageType: 'command.replay',
          receipt: { commandId: registration.commandId },
        });
        expect(readLocalRecipient(pending.db, pending.scope()).pending).toBeNull();
        expect(
          recipientPresentationValue('NET-003', pending.payload()).importedRecipient.registration
            .commandId,
        ).toBe(registration.commandId);
        expect(registrations()).toEqual(saved);
        await p.restart();
        const refreshed = await waitFor('NET-027');
        const updated = refreshed.importedRecipient.admissionOrNull!;
        expect(updated.proposalOrNull).toEqual(packet.proposalOrNull);
        expect(updated).toMatchObject({
          canAccept: false,
          campaignRevision: packet.campaignRevision + 1,
          capacityRecheck: { ...resized, evaluatedCampaignRevision: packet.campaignRevision + 1 },
        });
        await p.send(
          importBrowserCommand('NET-027::CTA::004', randomUUID(), vector(refreshed), p.payload()),
        );
        expect((await waitFor('NET-007')).importedRecipient.admissionOrNull?.result).toBe(
          'PLAYER_DECLINED',
        );
        expect(readCampaignAdmissionAvailability(h.db, gm.scope, h.validate, rules)).toMatchObject({
          occupiedCampaignPlaceCount: 2,
          activePcCount: 1,
        });
        return;
      }
      if (outcome === 'BLOCKED_SIBLING') {
        const activeIds = ordinary!.copies.map((copy) => copy.campaignCharacterId).sort();
        expect(activeIds).toHaveLength(2);
        expect(packet.canAccept).toBe(true);
        await p.send(
          importBrowserCommand('NET-027::CTA::003', randomUUID(), vector(review), p.payload()),
        );
        const checkLobby = async () => {
          const current = (await waitFor('NET-006')).importedRecipient.admissionOrNull!;
          const lobby = current.lobbyOrNull!;
          expect(lobby.selectedCopy).toMatchObject({
            campaignCharacterId,
            lifecycleState: 'PROPOSED',
            controller: {
              deviceId: address.controllingDeviceId,
              localControllerSeatId: address.controllerSeat,
            },
          });
          expect(lobby.ready).toBe(true);
          expect(lobby.includedCampaignCharacterIds).toEqual(activeIds);
          expect(lobby.ownCopies.map((copy) => copy.campaignCharacterId)).toEqual(
            [...activeIds, campaignCharacterId].sort(),
          );
          for (const copy of lobby.ownCopies) {
            expect(Object.keys(copy).sort()).toEqual([
              'blockers',
              'campaignCharacterId',
              'lifecycleState',
              'name',
            ]);
            expect(copy.lifecycleState).toBe(
              copy.campaignCharacterId === campaignCharacterId ? 'PROPOSED' : 'ACTIVE',
            );
          }
          expect(lobby.peaceOrNull).toBeNull();
          return current;
        };
        const admitted = await checkLobby();
        await p.restart();
        expect(await checkLobby()).toEqual(admitted);
        return;
      }
      expect(packet.canAccept).toBe(true);
      if (outcome === 'ACTIVE') {
        const full = {
          ...packet,
          canAccept: false,
          capacityRecheck: { ...packet.capacityRecheck, ...resized },
        };
        expect(importedOwnerAdmissionValue(full)).toMatchObject({
          canAccept: false,
          capacityRecheck: resized,
        });
        expect(() => importedOwnerAdmissionValue({ ...full, canAccept: true })).toThrow();
        expect(() =>
          importedOwnerAdmissionValue({
            ...full,
            capacityRecheck: { ...full.capacityRecheck, activePcCount: 2 },
          }),
        ).toThrow();
        expect(() =>
          importedOwnerAdmissionValue({
            ...full,
            capacityRecheck: { ...full.capacityRecheck, occupiedCampaignPlaceCount: 6 },
          }),
        ).toThrow();
      }
      expect(() =>
        importedOwnerAdmissionValue({ ...packet, requestIdOrNull: randomUUID() }),
      ).toThrow();
      expect(() =>
        importedOwnerAdmissionValue({
          ...packet,
          controllerDeviceRecheck: { ...packet.controllerDeviceRecheck, valid: false },
        }),
      ).toThrow();
      expect(() =>
        importedOwnerAdmissionValue({
          ...packet,
          capacityRecheck: { ...packet.capacityRecheck, occupiedCampaignPlaceCount: 1 },
        }),
      ).toThrow();
      expect(() =>
        importedOwnerAdmissionValue({
          ...packet,
          ownerProvenance: { ...packet.ownerProvenance, documentText: 'private' },
        }),
      ).toThrow();
      const proposal = packet.proposalOrNull!;
      if (outcome === 'ACTIVE') {
        const decision = {
          decision: 'ACCEPT',
          commandId: randomUUID(),
          campaignId: h.campaignId,
          admissionBatchId: packet.admissionBatchId,
          ownerClaimReceiptId: packet.ownerProvenance.ownerClaimReceiptId,
          proposalChecksum: proposal.proposalChecksum,
          proposalRevision: proposal.proposalRevision,
          expectedCampaignRevision: packet.campaignRevision,
        } as const;
        const attempt = {
          decision,
          requestSha256: postSaveSha256(canonicalPostSaveJson(decision)),
          recovery: false,
        };
        const before = copies();
        const changes = () => h.db.prepare('SELECT total_changes() AS n').get();
        const n = changes();
        const retired = vi.fn(() => {
          throw new Error('retired controller');
        });
        for (const commandId of [publish.commandId, h.gmLocalContextId]) {
          const collision = { ...decision, commandId };
          const lookup = (recovery: boolean) =>
            processImportedAdmission(
              h.db,
              gm.scope,
              h.validate,
              rules,
              address,
              receipt,
              {
                decision: collision,
                requestSha256: postSaveSha256(canonicalPostSaveJson(collision)),
                recovery,
              },
              retired,
            );
          expect(() => lookup(false)).toThrow('IDEMPOTENCY_CONFLICT');
          expect(lookup(true)).toEqual({ current: packet, receiptOrNull: null });
        }
        expect(() =>
          processImportedAdmission(
            h.db,
            gm.scope,
            h.validate,
            rules,
            address,
            receipt,
            {
              ...attempt,
              decision: { ...decision, expectedCampaignRevision: packet.campaignRevision - 1 },
            },
            () => undefined,
          ),
        ).toThrow('STALE_REVISION');
        expect(() =>
          processImportedAdmission(
            h.db,
            gm.scope,
            h.validate,
            rules,
            { ...address, controllerSeat: randomUUID() },
            receipt,
            attempt,
            retired,
          ),
        ).toThrow();
        expect(retired).not.toHaveBeenCalled();
        expect(() =>
          processImportedAdmission(
            h.db,
            gm.scope,
            h.validate,
            rules,
            address,
            receipt,
            attempt,
            retired,
          ),
        ).toThrow('retired controller');
        expect(retired).toHaveBeenCalledTimes(1);
        expect(changes()).toEqual(n);
        expect(copies()).toEqual(before);
      }
      expect(JSON.stringify(p.payload())).not.toMatch(
        /canonicalWitnessText|gmLocalContextId|sourceProvenanceAndNaturalRolls|importedReviews|privateOwner|documentText/u,
      );
      if (outcome === 'PLAYER_DECLINED' || resize) {
        let current = review;
        if (resize) {
          await nav('NET-021', 'NET-021::CTA::001');
          await gm.nav(false);
          await visitGmPanel(gm, 'CMP-006', 'CMP-006::CTA::001');
          await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::003');
          await visitGmPanel(gm, 'CMP-008', 'CMP-008::CTA::005');
          const settings = lifecycleProjection(await gm.runtime.project(gm.c));
          expect(settings.currentCapacity).toBe(1);
          await gm.send(
            campaignLifecycleGmRequest(settings, 'CMP-014::CTA::002', randomUUID(), {
              newCapacity: 2,
            }),
          );
          expect(gm.sent[0]?.messageType).toBe('command.result');
          const reopened = openPersistenceDatabase(h.db.name);
          try {
            const history = admissionDecisionStorage.readHistory(
              reopened,
              gm.scope,
              h.validate,
              rules,
            );
            expect(history.checkpoint.stateRevision).toBe(packet.campaignRevision + 1);
            expect(history.imported?.active).toBeNull();
            expect(history.imported?.batches.get(packet.admissionBatchId)?.proposalOrNull).toEqual(
              proposal,
            );
          } finally {
            reopened.close();
          }
          await p.restart();
          current = await waitFor('NET-027');
          const refreshed = current.importedRecipient.admissionOrNull!;
          expect(refreshed.proposalOrNull).toEqual(proposal);
          expect(refreshed).toMatchObject({
            campaignRevision: packet.campaignRevision + 1,
            capacityRecheck: {
              activePlayerCapacity: 2,
              evaluatedCampaignRevision: packet.campaignRevision + 1,
            },
          });
        }
        const decline = importBrowserCommand(
          'NET-027::CTA::004',
          randomUUID(),
          vector(current),
          p.payload(),
        );
        await p.send(decline);
        const declined = (await waitFor('NET-007')).importedRecipient.admissionOrNull!;
        expect(declined).toMatchObject({
          result: 'PLAYER_DECLINED',
          gmReasonOrNull: null,
          playerDecisionOrNull: {
            decision: 'DECLINE',
            capacityProofOrNull: null,
            controllerProofOrNull: null,
          },
        });
        expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toEqual([]);
        expect(copies()).toMatchObject([
          {
            campaign_character_id: campaignCharacterId,
            source_uuid: sourceUuid,
            lifecycle_state: 'DECLINED',
          },
        ]);
        await p.restart([decline.commandId]);
        expect((await waitFor('NET-007')).importedRecipient.admissionOrNull).toEqual(declined);
        return;
      }
      const presented = p.payload();
      if (outcome === 'ACTIVE') {
        const collision = importBrowserCommand(
          'NET-027::CTA::003',
          packet.admissionBatchId,
          vector(review),
          presented,
        );
        const changes = () =>
          [p.db, h.db].map((db) => db.prepare('SELECT total_changes() AS n').get());
        const before = changes();
        await p.send(collision);
        expect(p.sent[0]).toMatchObject({
          messageType: 'command.refusal',
          commandId: packet.admissionBatchId,
        });
        expect(readLocalRecipient(p.db, p.scope()).pending).toBeNull();
        expect(changes()).toEqual(before);
      }
      const accept = importBrowserCommand(
        'NET-027::CTA::003',
        randomUUID(),
        vector(review),
        presented,
      );
      if (outcome === 'PROPOSED') await recoverImportAfterFence(accept);
      else await p.send(accept);
      const admitted = (await waitFor('NET-006')).importedRecipient.admissionOrNull!;
      expect(admitted.lobbyOrNull?.selectedCopy).toMatchObject({
        campaignCharacterId,
        admissionBatchId,
        lifecycleState: outcome,
        controller: {
          deviceId: address.controllingDeviceId,
          inputLaneId: address.controllerSeat,
          localControllerSeatId: address.controllerSeat,
        },
      });
      const terminal = copies();
      expect(terminal).toMatchObject([
        { campaign_character_id: campaignCharacterId, lifecycle_state: outcome },
      ]);
      expect(admitted.lobbyOrNull?.includedCampaignCharacterIds).toEqual(
        outcome === 'ACTIVE' ? [campaignCharacterId] : [],
      );
      expect(readCampaignAdmissionAvailability(h.db, gm.scope, h.validate, rules)).toMatchObject({
        occupiedCampaignPlaceCount: 1,
        activePcCount: outcome === 'ACTIVE' ? 1 : 0,
        importedSources: [{ sourceUuid, ownerDeviceId: address.controllingDeviceId }],
      });
      const history = admissionDecisionStorage.readHistory(h.db, gm.scope, h.validate, rules);
      const controller = {
        ...admitted.lobbyOrNull!.selectedCopy.controller,
        campaignCharacterId: randomUUID(),
      };
      const proposed = [{ sheet: proposal.fullCampaignCopyDiffs[0].afterSheet }];
      expect(() => planPlacement(history, proposal, proposed, [controller], randomUUID)).toThrow(
        'IDEMPOTENCY_CONFLICT',
      );
      expect(() =>
        planPlacement(
          history,
          proposal,
          proposed,
          [{ ...controller, deviceId: randomUUID() }],
          randomUUID,
        ),
      ).toThrow('CAPACITY_EXCEEDED');
      await p.restart([accept.commandId]);
      expect(
        (await waitFor('NET-006')).importedRecipient.admissionOrNull?.playerDecisionOrNull,
      ).toEqual(admitted.playerDecisionOrNull);
      expect(p.sent.at(-1)).toMatchObject({
        presentation: {
          base: {
            availableActionKeys:
              outcome === 'ACTIVE'
                ? ['NET-006::CTA::001', 'NET-006::CTA::003']
                : ['NET-006::CTA::001'],
          },
        },
      });
      if (outcome === 'ACTIVE') {
        const lobby = admitted.lobbyOrNull!;
        const ledger = () =>
          h.db
            .prepare("SELECT * FROM campaign_lobby_event WHERE kind='READY' ORDER BY command_id")
            .all();
        const local = () => readLocalRecipient(p.db, p.scope());
        const ready = importBrowserCommand(
          'NET-006::CTA::003',
          randomUUID(),
          vector(recipientPresentationValue('NET-006', p.payload())),
          p.payload(),
        );
        expect(ready.payload).toEqual({
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: lobby.lobbySnapshotRevision,
          ready: true,
        });
        for (const fields of [
          { controllerSeat: address.controllerSeat },
          { expectedLobbySnapshotRevision: '0'.repeat(64) },
          { ready: false },
        ]) {
          await p.send({ ...ready, payload: { ...ready.payload, ...fields } });
          expect(p.sent).toMatchObject([{ messageType: 'command.refusal' }]);
          expect(local().commands.has(ready.commandId)).toBe(false);
          expect(ledger()).toHaveLength(0);
        }
        p.db.exec(`CREATE TEMP TRIGGER lose_ready_ack BEFORE INSERT ON local_import_recipient_event
          WHEN json_extract(NEW.record_json,'$.event.kind')='ACK'
          BEGIN SELECT RAISE(ABORT,'lost Ready ACK'); END;`);
        await expect(p.send(ready)).rejects.toThrow();
        expect(local().pending?.request).toEqual(ready);
        const committed = ledger();
        expect(committed).toHaveLength(1);
        await p.restart([ready.commandId]);
        const afterReady = await waitFor('NET-006');
        const receipt = local().receipts.get(ready.commandId)!;
        expect(receipt.result).toMatchObject({
          acknowledgement: {
            kind: 'READY',
            receipt: {
              workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
              commandId: ready.commandId,
              ownerDeviceId: address.controllingDeviceId,
              includedCampaignCharacterIds: [campaignCharacterId],
              lobbySnapshotRevision: lobby.lobbySnapshotRevision,
              readinessRevision: lobby.readinessRevision + 1,
              ready: true,
            },
          },
        });
        expect(afterReady.importedRecipient.admissionOrNull?.lobbyOrNull).toMatchObject({
          ready: true,
          readinessRevision: lobby.readinessRevision + 1,
        });
        expect(p.sent).toMatchObject([
          { messageType: 'command.replay', receipt },
          { messageType: 'session.reconnect.capabilities' },
          {
            presentation: {
              base: { availableActionKeys: ['NET-006::CTA::001', 'NET-006::CTA::004'] },
            },
          },
        ]);
        expect(local().pending).toBeNull();
        expect(ledger()).toEqual(committed);
        const cancel = importBrowserCommand(
          'NET-006::CTA::004',
          randomUUID(),
          vector(afterReady),
          p.payload(),
        );
        if (replica) await recoverImportAfterFence(cancel);
        else {
          await p.send(cancel);
          expect(p.sent[0]).toMatchObject({
            messageType: 'command.result',
            receipt: { commandId: cancel.commandId },
          });
        }
        const afterCancel = (await waitFor('NET-006')).importedRecipient;
        expect(afterCancel.admissionOrNull?.lobbyOrNull).toMatchObject({
          ready: false,
          readinessRevision: lobby.readinessRevision + 2,
          lobbySnapshotRevision: lobby.lobbySnapshotRevision,
        });
        const cancelled = ledger();
        expect(cancelled).toHaveLength(2);
        await p.restart([ready.commandId]);
        expect(p.sent[0]).toMatchObject({ messageType: 'command.replay', receipt });
        expect((await waitFor('NET-006')).importedRecipient).toEqual(afterCancel);
        expect(ledger()).toEqual(cancelled);
        if (replica) {
          // The host still accepts changes. Only the recipient has learned of the conflict.
          const next = importBrowserCommand(
            'NET-006::CTA::003',
            randomUUID(),
            vector(recipientPresentationValue('NET-006', p.payload())),
            p.payload(),
          );
          const before = local();
          expect(fenceReplicaFailure(p.db, h.campaignId)).toBe(true);
          await p.send(next);
          expect(p.sent).toMatchObject([
            {
              messageType: 'command.refusal',
              commandId: next.commandId,
              refusal: { code: 'GUARD_REJECTED' },
            },
          ]);
          expect(local()).toEqual(before);
          await p.send(ready);
          expect(p.sent[0]).toMatchObject({ messageType: 'command.replay', receipt });
          expect((await waitFor('NET-006')).importedRecipient).toEqual(afterCancel);
          expect(local()).toEqual(before);
          expect(ledger()).toEqual(cancelled);
        }
      }
      expect(copies()).toEqual(terminal);
      expect(h.db.prepare('SELECT * FROM master_admission_controller').all()).toHaveLength(1);
      expect(h.db.prepare('SELECT * FROM hosted_device_request').all()).toEqual([]);
      const signature = h.db
        .prepare<[string], { signature: string }>(
          'SELECT signature FROM master_admission_event WHERE command_id=?',
        )
        .get(publish.commandId)!.signature;
      h.db
        .prepare('UPDATE master_admission_event SET signature=? WHERE command_id=?')
        .run('0'.repeat(88), publish.commandId);
      await expect(view()).rejects.toThrow();
      if (outcome === 'ACTIVE') {
        h.db
          .prepare('UPDATE master_admission_event SET signature=? WHERE command_id=?')
          .run(signature, publish.commandId);
        await nav('NET-021', 'NET-021::CTA::001');
        await gm.nav(false);
        gm.c.executableReview = [
          ...workflows,
          ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
          GM_IMPORT_COMMAND,
          ...Object.values(GM_LINK_COMMANDS),
          CAMPAIGN_FINISH,
        ];
        await visitGmPanel(gm, 'CMP-006', 'CMP-006::CTA::001');
        await visitGmPanel(gm, 'CMP-007', 'CMP-007::CTA::004');
        await visitGmPanel(gm, 'GM-001', 'GM-001::CTA::001');
        await visitGmPanel(gm, 'GM-002', 'GM-002::CTA::004');
        const dialog = campaignFinishProjectionValue(
          (await gm.runtime.project(gm.c)).layers?.at(-1)?.roleFilteredPayload,
        );
        expect(dialog.finalCheckpointPreview.activeCopyCount).toBe(1);
        expect(h.header().baselineVersion).toBe(baseline.baselineVersion);
        await gm.send(campaignFinishRequest(dialog, randomUUID(), 'Valid fixture secret'));
        const result = gm.sent[0];
        if (result?.messageType !== 'command.result')
          throw new Error('Missing imported Finish receipt');
        const archive = campaignArchiveConfirmationValue(result.receipt.result);
        await checkFinishedExport(
          h,
          gm,
          archive,
          authorDatabase,
          JSON.parse(documentText) as JsonObject,
          upgradeAfterExport,
        );
      }
    },
  };
  it.each(importOutcomes)(
    'preserves a MASTER_IMPORT claim through review, receipt loss and restart: %s',
    (outcome) => importFlow.run(outcome),
    120000,
  );
  // Both peers use this suite's module-scoped installation inputs. Switch only
  // after saving the original export, before constructing the new connections.
  it.sequential.each([
    ['B21', 'B22'],
    ['B21', 'B23'],
    ['B22', 'B23'],
  ] as const)(
    'reopens a nonempty %s Finish under %s with unchanged checkpoints, receipts and export',
    async (source, target) => {
      const { createBaselineLineageFixture, BASELINE_FIXTURE_IDS } =
        await import('./baseline-lineage.js');
      const current = baseline;
      const root = networkProjectRoot;
      const previous = createBaselineLineageFixture(source);
      let next: typeof previous | undefined;
      try {
        if (target === 'B22') next = createBaselineLineageFixture(target);
        const installed = next ? await loadLocalCharacterExportBaseline(next.projectRoot) : current;
        networkProjectRoot = previous.projectRoot;
        baseline = await loadLocalCharacterExportBaseline(networkProjectRoot);
        expect(baseline.baselineVersion).toBe(BASELINE_FIXTURE_IDS[source]);
        expect(installed.baselineVersion).toBe(BASELINE_FIXTURE_IDS[target]);
        const upgrade = vi.fn(() => {
          baseline = installed;
          networkProjectRoot = next?.projectRoot ?? root;
        });
        await importFlow.run('ACTIVE', undefined, upgrade);
        expect(upgrade).toHaveBeenCalledTimes(1);
      } finally {
        baseline = current;
        networkProjectRoot = root;
        next?.close();
        previous.close();
      }
    },
    120000,
  );
  describe.each(['MIXED', 'TWO_ACTIVE'] as const)(
    'MASTER_IMPORT sharing a device with %s',
    (kind) => {
      const mixed = kind === 'MIXED';
      const suite = createAdmissionScenario(kind, undefined, mixed ? 2 : 3, true);
      it(
        mixed
          ? 'recovers the owner and an interrupted registration after CMP-014 lowers the limit below occupied places'
          : 'shows the full Ready set to a blocked third seat without exposing the other sheets',
        async () => {
          await importFlow.run(mixed ? 'OVER_LIMIT' : 'BLOCKED_SIBLING', await suite.importSite());
        },
        180000,
      );
    },
  );

  it('replays the exact empty-seat return on a new socket after the old reconnect closes', async () => {
    const h = await host();
    const p = await connectedPlayer(h);
    const { scope, session, proof } = await leaveEmptySeatSelection(p);
    p.reopenShell('APP-002');
    const resume = emptySeatReturnRequest(p, proof.exitNavigationId);
    const runtime = p.runtimeForTest;
    let closed = false;
    const old: LocalNetworkConnection = { ...p.c, transportClosed: () => closed };
    let oldForm = p.shell.formId;
    const oldShell: LocalNetworkShell = {
      ...p.shell,
      get formId() {
        return oldForm;
      },
      get revisions() {
        return old.networkScopeId === null ? p.shell.revisions : runtime.currentVector(old);
      },
      enterNetwork() {
        oldForm = null;
      },
    };
    const barrier = holdNextPeerReconnect(p.peerForTest);
    const oldFrames: LocalNetworkHostMessage[] = [];
    try {
      const pending = runtime.handle(resume, old, oldShell, (message) => oldFrames.push(message));
      await Promise.race([
        barrier.reached,
        pending.then(() => {
          throw Error('Empty-seat return did not reach the authenticated peer');
        }),
      ]);
      const saved = readLocalNetworkApplicationEvent(p.db, scope, `navigation:${resume.requestId}`);
      expect(saved?.input.clientRequestJsonOrNull).toBe(canonicalPostSaveJson(resume));
      expect(readLocalNetworkZeroSeatReturn(p.db, scope, resume)).toEqual(proof);
      const before = emptySeatRecords(p);
      closed = true;
      runtime.disconnect(old);
      const replacement = p.send(resume);
      barrier.release();
      const [abandoned, resumed] = await Promise.allSettled([pending, replacement]);
      expect(abandoned).toEqual({ status: 'fulfilled', value: true });
      expect(resumed.status).toBe('fulfilled');
      expect(oldFrames).toEqual([]);
      expect(p.sent).toMatchObject([
        {
          messageType: 'projection.snapshot',
          presentation: {
            assignment: { correlationId: resume.requestId },
            base: {
              formId: 'NET-001',
              roleFilteredPayload: { networkScopeId: scope.networkScopeId },
            },
          },
        },
      ]);
      expect(p.state().sessionOrNull).toEqual(session);
      expect(emptySeatRecords(p)).toEqual(before);
    } finally {
      barrier.restore();
    }
  }, 30000);

  it('keeps an open empty-seat holder exclusive and restores the same return as soon as its socket is closing', async () => {
    const h = await host();
    let closing = false;
    const p = await connectedPlayer(h, false, () => closing);
    const { scope, session, proof } = await leaveEmptySeatSelection(p);
    const resume = emptySeatReturnRequest(p, proof.exitNavigationId);
    const replacement: LocalNetworkConnection = {
      contextId: null,
      networkScopeId: null,
      executableWorkflowCommandIds: p.c.executableWorkflowCommandIds,
      trusted: p.c.trusted,
    };
    const runtime = p.runtimeForTest;
    let formId: string | null = 'APP-002';
    const shell: LocalNetworkShell = {
      ...p.shell,
      contextId: randomUUID(),
      lastNetworkExitNavigationIdOrNull: null,
      get formId() {
        return formId;
      },
      get revisions() {
        return replacement.networkScopeId === null ? zero : runtime.currentVector(replacement);
      },
      enterNetwork() {
        formId = null;
      },
    };
    const frames: LocalNetworkHostMessage[] = [];
    const send = () => {
      frames.length = 0;
      return runtime.handle(resume, replacement, shell, (message) => frames.push(message));
    };
    const writes = p.db.prepare('SELECT total_changes() AS count');
    const before = emptySeatRecords(p);
    const beforeWrites = writes.get();
    expect(p.c.trusted()).toBe(true);
    expect(p.c.transportClosed?.()).toBe(false);
    expect(await send()).toBe(true);
    expect(frames).toEqual([
      {
        messageType: 'navigation.form-action.refusal',
        protocolVersion: 2,
        navigationRequestId: resume.requestId,
        presentationUnchanged: true,
        revisions: zero,
        refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      },
    ]);
    expect(writes.get()).toEqual(beforeWrites);
    expect(formId).toBe('APP-002');
    expect(replacement.networkScopeId).toBeNull();
    closing = true;
    expect(p.c.trusted()).toBe(true);
    expect(p.c.transportClosed?.()).toBe(true);
    expect(await send()).toBe(true);
    expect(frames).toMatchObject([
      {
        messageType: 'projection.snapshot',
        presentation: {
          assignment: { correlationId: resume.requestId },
          base: {
            formId: 'NET-001',
            roleFilteredPayload: { networkScopeId: scope.networkScopeId },
          },
        },
      },
    ]);
    const after = emptySeatRecords(p);
    expect(after.events).toHaveLength(before.events.length + 1);
    expect(after.tabs).toEqual(before.tabs);
    expect(after.outbox).toEqual(before.outbox);
    const saved = readLocalNetworkApplicationEvent(p.db, scope, `navigation:${resume.requestId}`);
    expect(saved?.input.clientRequestJsonOrNull).toBe(canonicalPostSaveJson(resume));
    expect(readLocalNetworkZeroSeatReturn(p.db, scope, resume)).toEqual(proof);
    expect(readLocalNetworkApplication(p.db, scope).sessionOrNull).toEqual(session);
    const snapshot = frames[0];
    runtime.disconnect(p.c);
    expect(await send()).toBe(true);
    expect(frames).toEqual([snapshot]);
    expect(emptySeatRecords(p)).toEqual(after);
  }, 30000);

  it.each([10, 11] as const)(
    'proves empty admission history only for an intact schema %s CREATE checkpoint',
    async (legacySchema) => {
      const h = await host({ legacySchema }),
        scope = {
          ownerDeviceId: h.principal.hostOwnerDeviceId,
          campaignId: h.campaignId,
          gmLocalContextId: h.gmLocalContextId,
        },
        rules = createCampaignAdmissionRules(baseline, config.transfer.maxWitnessBytes).rules,
        read = () => readCampaignAdmissionAvailability(h.db, scope, h.validate, rules);
      const before = h.db.serialize();
      expect(read()).toEqual({
        campaignRevision: 0,
        occupiedCampaignPlaceCount: 0,
        activePcCount: 0,
        releasedRequestIds: [],
        importedSources: [],
      });
      expect(h.db.serialize().equals(before)).toBe(true);
      h.db.exec('CREATE TABLE campaign_admission_copy (id TEXT)');
      expect(read).toThrow();
      h.db.exec('DROP TABLE campaign_admission_copy');
      h.db
        .prepare('UPDATE schema_migration SET checksum_sha256=? WHERE version=?')
        .run('0'.repeat(64), legacySchema);
      expect(read).toThrow();
    },
  );
  it('refuses a progressed legacy checkpoint even when its visible active count is still zero', async () => {
    const h = await host({ legacySchema: 10 });
    commitCampaignCheckpoint(h.db, h.campaignId, () =>
      advanceRevisions(
        h.db,
        { entity: 'campaign', entityId: h.campaignId },
        { stateChanged: false, projectionChanged: true, actorVisibilityChanged: false },
      ),
    );
    expect(h.header()).toMatchObject({ activePcCount: 0, projectionRevision: 1 });
    const before = h.db.serialize();
    expect(() =>
      readCampaignAdmissionAvailability(
        h.db,
        {
          ownerDeviceId: h.principal.hostOwnerDeviceId,
          campaignId: h.campaignId,
          gmLocalContextId: h.gmLocalContextId,
        },
        h.validate,
        createCampaignAdmissionRules(baseline, config.transfer.maxWitnessBytes).rules,
      ),
    ).toThrow();
    expect(h.db.serialize().equals(before)).toBe(true);
  });
  it('keeps the committed OPEN when the later capacity response is lost and replays its original receipt', async () => {
    const h = await host(),
      p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    p.loseNextCapacityResponse();
    const command = await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    const terminal = p.sent.find((m) => m.messageType === 'command.result');
    expect(terminal?.messageType).toBe('command.result');
    if (terminal?.messageType !== 'command.result') throw new Error('Missing committed OPEN');
    expect(p.sent.some((m) => m.messageType === 'command.refusal')).toBe(false);
    expect(p.state()).toMatchObject({
      formId: 'NET-011',
      diagnosticCodeOrNull: 'PEER_UNAVAILABLE',
      pendingCommandIdOrNull: null,
    });
    const original = readLocalNetworkOutbox(p.db, p.scope(), command.commandId);
    await p.restart([command.commandId]);
    expect(readLocalNetworkOutbox(p.db, p.scope(), command.commandId)).toEqual(original);
    expect(p.sent.find((m) => m.messageType === 'command.replay')).toMatchObject({
      receipt: terminal.receipt,
    });
    expect(p.sent.some((m) => m.messageType === 'command.refusal')).toBe(false);
  });
  it.each(['construction', 'delivery'] as const)(
    'does not repeat or contradict a committed terminal after destination %s fails, and replays after reopen',
    async (failureStage) => {
      const h = await host();
      const captured: { player?: Awaited<ReturnType<typeof client>> } = {};
      await expect(
        submittedPlayer(h, false, false, (p) => {
          captured.player = p;
          if (failureStage === 'delivery') p.loseNextDestination();
          else {
            let pending = true,
              supported = p.c.executableWorkflowCommandIds;
            Object.defineProperty(p.c, 'executableWorkflowCommandIds', {
              configurable: true,
              get() {
                const state = p.state();
                if (
                  pending &&
                  state.requestOrNull !== null &&
                  state.pendingCommandIdOrNull === null
                ) {
                  pending = false;
                  throw new Error('Simulated projection construction failure after durable ACK');
                }
                return supported;
              },
              set(value: typeof supported) {
                supported = value;
              },
            });
          }
        }),
      ).rejects.toThrow('Network publication failed after durable acknowledgement');
      const p = captured.player;
      if (p === undefined) throw new Error('Missing actual owner fixture');
      const commandId = p.state().requestOrNull?.submitCommandId;
      if (commandId === undefined) throw new Error('Missing durable original SUBMIT');
      const result = p.sent.find((m) => m.messageType === 'command.result');
      expect(p.sent.filter((m) => m.messageType === 'command.result')).toHaveLength(
        failureStage === 'delivery' ? 1 : 0,
      );
      expect(p.sent.filter((m) => m.messageType === 'command.refusal')).toHaveLength(0);
      const original = readLocalNetworkOutbox(p.db, p.scope(), commandId);
      const acknowledgement = readLocalNetworkDeliverySnapshot(
        p.db,
        p.scope(),
        commandId,
      ).acknowledgementEvent;
      expect(original?.acknowledgementOrNull?.operation).toBe('SUBMIT');
      expect(p.state().formId).toBe('NET-005');
      await p.restart([commandId]);
      const replay = p.sent.find((m) => m.messageType === 'command.replay');
      expect(replay).toMatchObject({
        receipt: { commandId, receiptId: acknowledgement!.receipt.receiptId },
      });
      if (result?.messageType === 'command.result')
        expect(replay).toMatchObject({ receipt: result.receipt });
      expect(p.sent.find((m) => m.messageType === 'projection.snapshot')).toMatchObject({
        presentation: { base: { formId: 'NET-005' } },
      });
      expect(readLocalNetworkOutbox(p.db, p.scope(), commandId)).toEqual(original);
    },
    30000,
  );
  it('closes a failed committed replay proof without a false refusal and retains the original receipt', async () => {
    const h = await host(),
      { p } = await submittedPlayer(h);
    const commandId = p.state().requestOrNull!.submitCommandId,
      original = readLocalNetworkOutbox(p.db, p.scope(), commandId)!;
    const command = JSON.parse(original.intent.clientRequestJson) as NetworkWorkflowRequest;
    const acknowledgement = readLocalNetworkDeliverySnapshot(
      p.db,
      p.scope(),
      commandId,
    ).acknowledgementEvent!;
    expect(original.acknowledgementOrNull?.operation).toBe('SUBMIT');
    const read = localAdmissionStore.readLocalAdmissionDelivery;
    const fault = vi
      .spyOn(localAdmissionStore, 'readLocalAdmissionDelivery')
      .mockImplementation((...args) => {
        if (args[2] === commandId)
          throw new Error('Simulated committed replay projection proof failure');
        return read(...args);
      });
    try {
      await expect(p.send(command)).rejects.toThrow(
        'Network publication failed after durable acknowledgement',
      );
      expect(p.sent).toEqual([]);
    } finally {
      fault.mockRestore();
    }
    expect(readLocalNetworkOutbox(p.db, p.scope(), commandId)).toEqual(original);
    await p.send(command);
    expect(p.sent[0]).toMatchObject({
      messageType: 'command.replay',
      receipt: { commandId, receiptId: acknowledgement.receipt.receiptId },
    });
    expect(p.sent[1]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: { base: { formId: 'NET-005' } },
    });
    expect(p.sent.some((message) => message.messageType === 'command.refusal')).toBe(false);
    expect(readLocalNetworkOutbox(p.db, p.scope(), commandId)).toEqual(original);
  }, 30000);
  it('does not transfer a published owner subscription into a failed resume context', async () => {
    const h = await host(),
      { p } = await submittedPlayer(h),
      originalContext = p.c.contextId;
    const enter = vi.spyOn(p.shell, 'enterNetwork').mockImplementation(() => {
      throw new Error('Simulated shell transition failure before resumed projection');
    });
    await p.send({
      messageType: 'network.local-context.resume',
      protocolVersion: 3,
      networkScopeId: p.scope().networkScopeId,
      reconnectRequestId: randomUUID(),
      knownRevisions: vector(p.state()),
      supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
      unacknowledgedCommandIds: [],
    });
    enter.mockRestore();
    expect(p.c.contextId).not.toBe(originalContext);
    expect(p.sent.some((m) => m.messageType === 'protocol.refusal')).toBe(true);
    expect(p.sent.some((m) => m.messageType === 'projection.snapshot')).toBe(false);
    const prepare = vi.spyOn(p.db, 'prepare');
    try {
      // The actual one-second owner timer must not read the failed new binding.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
    }
  }, 30000);
  it('publishes owner review updates over the existing session and keeps the original SUBMIT replay unchanged', async () => {
    const h = await host(),
      { p, submit, batch } = await submittedPlayer(h);
    const original = p.sent.find((m) => m.messageType === 'command.result');
    expect(original?.messageType).toBe('command.result');
    const stored = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId);
    gmDecision(h, batch.requestId);
    await expect
      .poll(
        () => {
          const pushed = p.sent.findLast(
            (m) =>
              m.messageType === 'projection.snapshot' &&
              m.protocolVersion === 2 &&
              m.presentation.assignment.reason === 'HOST_SYSTEM_EVENT',
          );
          return pushed?.messageType === 'projection.snapshot' && pushed.protocolVersion === 2
            ? pushed.presentation.base.roleFilteredPayload['requestStatus']
            : null;
        },
        { timeout: 10000 },
      )
      .toBe('IN_REVIEW');
    const pushed = p.sent.findLast((m) => m.messageType === 'projection.snapshot')!;
    if (pushed.messageType !== 'projection.snapshot' || pushed.protocolVersion !== 2)
      throw new Error('Missing actual owner push');
    expect(pushed.presentation.assignment.correlationId).toMatch(
      /^network-owner-view:[0-9a-f]{64}$/u,
    );
    expect(pushed.presentation.base.availableActionKeys).not.toContain('NET-005::CTA::001');
    expect(readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)).toEqual(stored);
    gmDecision(h, batch.requestId, true);
    await expect
      .poll(() => p.state().requestReviewOrNull?.requestStatus, { timeout: 10000 })
      .toBe('REJECTED');
    await p.restart([submit.commandId]);
    const replay = p.sent.find((m) => m.messageType === 'command.replay');
    if (original?.messageType !== 'command.result' || replay?.messageType !== 'command.replay')
      throw new Error('Missing immutable terminal receipt');
    expect(replay.receipt).toEqual(original.receipt);
    expect(p.state().formId).toBe('NET-005');
    expect(p.state().requestReviewOrNull?.requestStatus).toBe('REJECTED');
    expect(p.payload()['requestStatus']).toBe('REJECTED');
    expect(JSON.stringify(p.sent)).not.toMatch(
      /canonicalWitnessText|privateKeyPkcs8Base64|learnedNodeRefs/u,
    );
    await p.nav('NET-005::CTA::003');
    expect(p.state().formId).toBe('NET-003');
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
      n: 0,
    });
  }, 30000);
  it('publishes one durable review to two valid own contexts and retries a failed send without another mutation', async () => {
    const h = await host(),
      { p, submit, batch } = await submittedPlayer(h);
    const original = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId);
    const other = await p.additionalOwnerView();
    expect(other.connection.networkScopeId).toBe(p.c.networkScopeId);
    expect(other.connection.contextId).not.toBe(p.c.contextId);
    const status = (messages: readonly LocalNetworkHostMessage[]) => {
      const m = messages.findLast(
        (value) => value.messageType === 'projection.snapshot' && value.protocolVersion === 2,
      );
      return m?.messageType === 'projection.snapshot' && m.protocolVersion === 2
        ? m.presentation.base.roleFilteredPayload['requestStatus']
        : null;
    };
    expect(status(other.messages)).toBe('PENDING');
    other.failNextPush();
    gmDecision(h, batch.requestId);
    await expect.poll(() => other.failedPushes(), { timeout: 10000 }).toBe(1);
    expect(status(p.sent)).toBe('IN_REVIEW');
    expect(status(other.messages)).toBe('PENDING');
    const committed = p.db.serialize(),
      hosted = h.db.serialize(),
      reconnects = p.reconnectCount();
    await expect.poll(() => status(other.messages), { timeout: 10000 }).toBe('IN_REVIEW');
    expect(p.db.serialize().equals(committed)).toBe(true);
    expect(other.failedPushes()).toBe(1);
    expect(h.db.serialize().equals(hosted)).toBe(true);
    expect(p.reconnectCount()).toBe(reconnects);
    expect(p.peerErrors).toEqual([]);
    expect(readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)).toEqual(original);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM hosted_device_request_decision').get()).toEqual({
      n: 1,
    });
    const pushes = other.messages.filter(
      (m) =>
        m.messageType === 'projection.snapshot' &&
        m.protocolVersion === 2 &&
        m.presentation.assignment.reason === 'HOST_SYSTEM_EVENT',
    );
    expect(pushes).toHaveLength(1);
    expect(JSON.stringify(other.messages)).not.toMatch(
      /canonicalWitnessText|privateKeyPkcs8Base64|learnedNodeRefs/u,
    );
  }, 30000);
  it.each(['live', 'missing'] as const)(
    'uses the authenticated %s channel correctly before CANCEL',
    async (channel) => {
      const h = await host(),
        { p, batch } = await submittedPlayer(h);
      await p.replace('CANCEL_REASON', { cancelReason: 'Withdraw' });
      if (channel === 'missing') p.dropPeer();
      const reconnects = p.reconnectCount(),
        before = p.responses.length;
      const cancel = await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
        requestId: batch.requestId,
        technicalSessionId: batch.technicalSessionId,
        requestRevision: 0,
        reason: 'Withdraw',
      });
      expect(p.reconnectCount() - reconnects).toBe(channel === 'missing' ? 1 : 0);
      const responses = p.responses.slice(before);
      if (channel === 'missing')
        expect(responses[0]).toMatchObject({ operation: 'DEVICE_REQUEST_RECOVER', outcome: 'ACK' });
      expect(
        readLocalNetworkDeliverySnapshot(p.db, p.scope(), cancel.commandId).outbox
          ?.acknowledgementOrNull?.operation,
      ).toBe('CANCEL');
      expect(p.state().formId).toBe('NET-003');
    },
    30000,
  );
  it('settles CANCEL losing to review and recovers the same refusal after SQLite reopen without a fake ACK', async () => {
    const h = await host(),
      { p, batch } = await submittedPlayer(h);
    await p.replace('CANCEL_REASON', { cancelReason: 'Withdraw original submission' });
    p.beforeNextDeliver(() => {
      gmDecision(h, batch.requestId);
    });
    const cancel = await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
      requestId: batch.requestId,
      technicalSessionId: batch.technicalSessionId,
      requestRevision: 0,
      reason: 'Withdraw original submission',
    });
    expect(
      p.sent.some((m) => m.messageType === 'command.refusal' && m.commandId === cancel.commandId),
    ).toBe(true);
    const delivery = readLocalNetworkDeliverySnapshot(p.db, p.scope(), cancel.commandId);
    expect(delivery.outbox?.acknowledgementOrNull).toBeNull();
    expect(delivery.cancelSettlementOrNull?.proof.decisions).toHaveLength(1);
    expect(delivery.current.pendingCommandIdOrNull).toBeNull();
    expect(delivery.current.requestReviewOrNull?.requestStatus).toBe('IN_REVIEW');
    const event = readLocalNetworkCancelSettlementEvent(p.db, p.scope(), cancel.commandId)!;
    expect(event).not.toBeNull();
    const count = h.db
      .prepare("SELECT COUNT(*) AS n FROM hosted_network_command WHERE operation='CANCEL'")
      .get();
    expect(count).toEqual({ n: 0 });
    await p.restart([cancel.commandId]);
    expect(
      p.sent.some((m) => m.messageType === 'command.refusal' && m.commandId === cancel.commandId),
    ).toBe(true);
    const after = readLocalNetworkCancelSettlementEvent(p.db, p.scope(), cancel.commandId)!;
    expect(after.input).toEqual(event.input);
    expect(after.receipt).toEqual(event.receipt);
    await p.send(cancel);
    expect(p.sent[0]?.messageType).toBe('command.refusal');
    expect(readLocalNetworkOutbox(p.db, p.scope(), cancel.commandId)).toEqual(delivery.outbox);
    expect(
      h.db
        .prepare("SELECT COUNT(*) AS n FROM hosted_network_command WHERE operation='CANCEL'")
        .get(),
    ).toEqual(count);
  }, 30000);
  it('recovers a lost first BIND ACK using the original input and command after restart', async () => {
    const h = await host({ legacySchema: 10 }),
      { p, submit, batch, originalHostedSubmit } = await submittedPlayer(h, true, true);
    expect(batch.schemaVersion).toBeUndefined();
    const bound = readLocalRequestLaneBinding(p.db, p.scope(), batch.requestId)!;
    expect(bound.receiptOrNull).toBeNull();
    expect(bound.request.localControllerSeatId).toBe(p.state().tabId);
    expect(bound.origin.submitCommandId).toBe(submit.commandId);
    expect(bound.request.batchSha256).toBe(batch.batchSha256);
    const original = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId);
    p.db.exec('DROP TRIGGER fail_binding_ack');
    await p.restart([submit.commandId]);
    const recovered = readLocalRequestLaneBinding(p.db, p.scope(), batch.requestId)!;
    expect(recovered.request).toEqual(bound.request);
    expect(recovered.origin).toEqual(bound.origin);
    expect(recovered.receiptOrNull?.binding.localControllerSeatId).toBe(bound.origin.tabId);
    expect(readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)).toEqual(original);
    expect(
      h.db.prepare('SELECT COUNT(*) AS n FROM hosted_device_request_lane_binding').get(),
    ).toEqual({ n: 1 });
    expect(p.state().requestReviewOrNull?.proof.laneProvenance?.kind).toBe('BIND_LANE');
    expect(
      h.db.prepare('SELECT * FROM hosted_network_command WHERE command_id=?').get(submit.commandId),
    ).toEqual(originalHostedSubmit);
  }, 60000);

  it('binds an entry before the first NAV fault and refuses a changed envelope after reopen without binding the connection', async () => {
    const p = await client();
    p.db.exec(
      "CREATE TRIGGER abort_entry_nav BEFORE INSERT ON local_network_application_event WHEN json_extract(NEW.record_json,'$.input.mutation.kind')='NAVIGATE' BEGIN SELECT RAISE(ABORT,'entry fault'); END",
    );
    const original = await p.nav('APP-002::CTA::003', 'APP-002');
    expect(p.sent.some((m) => m.messageType === 'navigation.form-action.refusal')).toBe(true);
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM local_network_tab_entry').get()).toEqual({
      n: 1,
    });
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM local_network_application_event').get()).toEqual(
      { n: 0 },
    );
    const originalScope = p.c.networkScopeId;
    p.db.exec('DROP TRIGGER abort_entry_nav');
    p.reopenShell('CHR-040');
    const before = p.db.serialize();
    await p.send({ ...original, sourceFormId: 'CHR-040', actionKey: 'CHR-040::CTA::002' });
    expect(p.sent.some((m) => m.messageType === 'navigation.form-action.refusal')).toBe(true);
    expect(p.c.networkScopeId).toBeNull();
    expect(p.c.contextId).toBeNull();
    expect(p.db.serialize().equals(before)).toBe(true);
    await p.send(original);
    expect(p.state().formId).toBe('NET-001');
    expect(p.c.networkScopeId).toBe(originalScope);
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM local_network_tab_entry').get()).toEqual({
      n: 1,
    });
  });
  it('restores the original owned FINAL after entry/NAV crash even when a different actual FINAL is now open', async () => {
    const p = await client();
    const second = await createCreationFinalizationSetup({
      prefix: 'second-entry-final',
      characterDraftId: randomUUID(),
      databasePath: p.path,
      raceChoice: 'FREE',
      diceInputMode: 'AUTO',
    });
    try {
      const summary = commitCreationFinalization(
        second.setup.database,
        creationPropertySummaryRequest(second.current, randomUUID()),
        randomUUID(),
        second.dependencies,
      );
      commitCreationFinalization(
        second.setup.database,
        creationFinalSaveRequest(summary, randomUUID()),
        randomUUID(),
        second.dependencies,
      );
    } finally {
      second.setup.database.close();
    }
    p.final();
    p.db.exec(
      "CREATE TRIGGER abort_entry_nav BEFORE INSERT ON local_network_application_event WHEN json_extract(NEW.record_json,'$.input.mutation.kind')='NAVIGATE' BEGIN SELECT RAISE(ABORT,'entry fault'); END",
    );
    const original = await p.nav('CHR-040::CTA::002', 'CHR-040');
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM local_network_application_event').get()).toEqual(
      { n: 0 },
    );
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM local_network_tab_entry').get()).toEqual({
      n: 1,
    });
    const scope = p.c.networkScopeId;
    p.db.exec('DROP TRIGGER abort_entry_nav');
    p.reopenShell('CHR-040', second.setup.characterDraftId);
    await p.send(original);
    expect(p.state().formId).toBe('CHR-027');
    expect(p.state().selectedCandidates.map((r) => r.sourceUuid)).toEqual([
      player.setup.characterDraftId,
    ]);
    expect(p.c.networkScopeId).toBe(scope);
    const saved = p.db.serialize();
    await p.send(original);
    expect(p.db.serialize().equals(saved)).toBe(true);
    expect(p.state().selectedCandidates.map((r) => r.sourceUuid)).toEqual([
      player.setup.characterDraftId,
    ]);
  }, 15000);
  it('rejects forged entry CTAs before allocation when the negotiated source capabilities are absent', async () => {
    const p = await client();
    for (const missing of [
      'UI-CMD-CONNECTION-OPEN',
      'UI-CMD-DEVICE-REQUEST-SUBMIT',
      'UI-CMD-DEVICE-REQUEST-CANCEL',
    ]) {
      p.newPlayerTab();
      p.c.executableWorkflowCommandIds = NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS.filter(
        (id) => id !== missing,
      );
      const before = p.db.serialize();
      await p.nav('APP-002::CTA::003', 'APP-002');
      expect(p.sent[0]?.messageType).toBe('navigation.form-action.refusal');
      expect(p.c.networkScopeId).toBeNull();
      expect(p.db.serialize().equals(before)).toBe(true);
    }
    p.final();
    p.c.executableWorkflowCommandIds = NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS.filter(
      (id) => id !== 'UI-CMD-CONNECTION-OPEN',
    );
    const before = p.db.serialize();
    await p.nav('CHR-040::CTA::002', 'CHR-040');
    expect(p.sent[0]?.messageType).toBe('navigation.form-action.refusal');
    expect(p.c.networkScopeId).toBeNull();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('resumes an exact logical tab and releases it only through an explicit exit', async () => {
    const p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    expect(p.state().formId).toBe('NET-001');
    const first = p.c.networkScopeId;
    await p.restart();
    expect(p.c.networkScopeId).toBe(first);
    // The same physical shell can return only through a published source action.
    await p.nav('NET-001::CTA::003');
    expect(p.c.networkScopeId).toBeNull();
    await p.nav('APP-002::CTA::003', 'APP-002');
    expect(p.c.networkScopeId).not.toBe(first);
  });
  it('creates three distinct counted inputs through actual runtime entry and refuses the fourth', async () => {
    const p = await client();
    const scopes: string[] = [];
    for (let i = 0; i < 3; i++) {
      p.newPlayerTab();
      const entry = await p.nav('APP-002::CTA::003', 'APP-002');
      scopes.push(p.c.networkScopeId!);
      const before = p.db.serialize();
      await p.send(entry);
      expect(p.c.networkScopeId).toBe(scopes[i]);
      expect(p.db.serialize().equals(before)).toBe(true);
    }
    expect(new Set(scopes).size).toBe(3);
    p.newPlayerTab();
    const before = p.db.serialize();
    await p.nav('APP-002::CTA::003', 'APP-002');
    expect(p.sent[0]?.messageType).toBe('navigation.form-action.refusal');
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(p.c.networkScopeId).toBeNull();
  });
  it('recovers a committed exit after lost delivery and SQLite reopen without recreating a tab', async () => {
    const p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    const retiredScope = p.c.networkScopeId!;
    p.loseNextExit();
    const closedNavigation = await p.nav('NET-001::CTA::003');
    const before = p.db.serialize();
    await p.restart([], retiredScope);
    expect(p.sent).toHaveLength(2);
    expect(p.sent[0]).toMatchObject({
      messageType: 'session.reconnect.capabilities',
      executableWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
    });
    expect(p.sent[1]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: { assignment: { reason: 'RECONNECT' }, base: { formId: 'APP-002' } },
    });
    expect(p.c.networkScopeId).toBeNull();
    expect(p.db.serialize().equals(before)).toBe(true);
    await p.send(closedNavigation);
    expect(p.sent[0]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: { assignment: { reason: 'FORM_ACTION' }, base: { formId: 'APP-002' } },
    });
    p.laterLocalNavigation();
    const later = p.db.serialize();
    await p.send(closedNavigation);
    expect(p.sent[0]?.messageType).toBe('navigation.form-action.refusal');
    expect(p.shell.formId).toBe('APP-004');
    expect(p.db.serialize().equals(later)).toBe(true);
  });
  it('records definite pre-OPEN failures and plans distinct retries without reusing an old command identity', async () => {
    const unavailableHost = createServer((_request, response) => {
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => unavailableHost.listen(0, '127.0.0.1', resolve));
    cleaners.push(() => new Promise<void>((resolve) => unavailableHost.close(() => resolve())));
    const bound = unavailableHost.address();
    if (bound === null || typeof bound === 'string') throw new Error('Actual listener required');
    const p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', bound.port, randomUUID()),
    });
    const firstAttempt = p.state().plannedAttemptIdOrNull;
    const first = await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: firstAttempt,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-011');
    expect(p.state().lastAttemptIdOrNull).toBe(firstAttempt);
    const retry = p.state().plannedAttemptIdOrNull;
    expect(retry).not.toBe(firstAttempt);
    const before = p.db.serialize();
    await p.send(first);
    expect(p.db.serialize().equals(before)).toBe(true);
    await p.send({ ...first, payload: { ...first.payload, attemptId: retry } });
    expect(p.sent[0]).toMatchObject({
      messageType: 'command.refusal',
      refusal: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(p.db.serialize().equals(before)).toBe(true);
    await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: retry,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    expect(p.state().lastAttemptIdOrNull).toBe(retry);
    expect(p.state().plannedAttemptIdOrNull).not.toBe(retry);
    expect(p.payload()['retryCount']).toBe(1);
    expect(p.state().pendingCommandIdOrNull).toBeNull();
    await p.restart([first.commandId]);
    expect(p.state().lastAttemptIdOrNull).toBe(retry);
  });
  it('retains a confirmed UNBOUND session across a lost return to FINAL and clears only its exit marker on new entry', async () => {
    const h = await host(),
      p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    const candidate = (p.payload()['eligibleFinalCandidates'] as readonly JsonObject[])[0]!;
    const { name: _name, sourceSnapshotId: _snapshot, ...ref } = candidate;
    await p.replace('SELECTION', { selectedCandidates: [ref] });
    await p.nav('NET-003::CTA::002');
    const before = p.state(),
      scope = p.scope();
    p.loseNextExit();
    const leaving = await p.nav('CHR-027::CTA::002');
    const saved = readLocalNetworkApplication(p.db, scope);
    expect(saved.sessionOrNull).toEqual(before.sessionOrNull);
    expect(saved.stateRevision).toBe(before.stateRevision);
    expect(saved.projectionRevision).toBe(before.projectionRevision + 1);
    expect(saved.shellExitOrNull).toEqual({
      navigationRequestId: leaving.navigationRequestId,
      sourceUuid: player.setup.characterDraftId,
    });
    const bytes = p.db.serialize();
    await p.restart([], scope.networkScopeId);
    expect(p.sent[1]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: { assignment: { reason: 'RECONNECT' }, base: { formId: 'CHR-040' } },
    });
    expect(p.db.serialize().equals(bytes)).toBe(true);
    await p.send(leaving);
    expect(p.sent[0]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: { assignment: { reason: 'FORM_ACTION' }, base: { formId: 'CHR-040' } },
    });
    p.laterLocalNavigation();
    const later = p.db.serialize();
    await p.send(leaving);
    expect(p.sent[0]?.messageType).toBe('navigation.form-action.refusal');
    expect(p.shell.formId).toBe('APP-004');
    expect(p.db.serialize().equals(later)).toBe(true);
    p.final();
    await p.nav('CHR-040::CTA::002', 'CHR-040');
    expect(p.c.networkScopeId).toBe(scope.networkScopeId);
    expect(p.state().shellExitOrNull).toBeNull();
    expect(p.state().sessionOrNull).toEqual(before.sessionOrNull);
    const newEntry = p.db.serialize();
    await p.send(leaving);
    expect(p.db.serialize().equals(newEntry)).toBe(true);
    expect(p.c.networkScopeId).toBe(scope.networkScopeId);
  }, 15000);
  it('opens, pins real FINAL bytes, submits and cancels with exact replay after a complete local restart', async () => {
    const h = await host(),
      p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    const opening = await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    expect(
      p.state().formId,
      JSON.stringify({ sent: p.sent, responses: p.responses, remoteErrors: h.errors }),
    ).toBe('NET-003');
    const candidates = p.payload()['eligibleFinalCandidates'] as readonly JsonObject[];
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0]!;
    const { name: _name, sourceSnapshotId: _snapshot, ...ref } = candidate;
    await p.replace('SELECTION', { selectedCandidates: [ref] });
    await p.nav('NET-003::CTA::001');
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-004');
    const batch = p.state().preparedBatchOrNull!;
    const submit = await p.command('UI-CMD-DEVICE-REQUEST-SUBMIT', {
      requestId: batch.requestId,
      technicalSessionId: batch.technicalSessionId,
      connectionRevision: batch.connectionRevision,
      selectedCandidates: p.state().selectedCandidates,
    });
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-005');
    const original = p.sent.find((m) => m.messageType === 'command.result');
    expect(original).toBeDefined();
    const serialized = JSON.stringify(p.sent);
    for (const value of [
      'canonicalWitnessText',
      'privateKeyPkcs8Base64',
      'learnedNodeRefs',
      'privateVerifier',
    ])
      expect(serialized).not.toContain(value);
    await p.restart([submit.commandId]);
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-005');
    expect(p.sent.find((m) => m.messageType === 'command.replay')).toMatchObject({
      receipt: (original as Extract<LocalNetworkHostMessage, { messageType: 'command.result' }>)
        .receipt,
    });
    expect(isNetworkApplicationProjection('NET-005', p.payload())).toBe(true);
    const before = p.db.serialize();
    await p.send({ ...submit, payload: { ...submit.payload, contextId: randomUUID() } });
    expect(p.sent[0]).toMatchObject({
      messageType: 'command.refusal',
      refusal: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(p.db.serialize().equals(before)).toBe(true);
    const oversizedReason = 'r'.repeat(70 * 1024);
    await p.replace('CANCEL_REASON', { cancelReason: oversizedReason });
    const oversizedBefore = p.db.serialize(),
      pendingRequest = p.state().requestOrNull!;
    const oversizedCancel = await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
      requestId: pendingRequest.requestId,
      technicalSessionId: pendingRequest.technicalSessionId,
      requestRevision: pendingRequest.requestRevision,
      reason: oversizedReason,
    });
    expect(p.sent[0]).toMatchObject({
      messageType: 'command.refusal',
      commandId: oversizedCancel.commandId,
    });
    expect(readLocalNetworkOutbox(p.db, p.scope(), oversizedCancel.commandId)).toBeNull();
    expect(p.state().pendingCommandIdOrNull).toBeNull();
    expect(p.state().cancelReason).toBe(oversizedReason);
    expect(p.db.serialize().equals(oversizedBefore)).toBe(true);
    await p.replace('CANCEL_REASON', { cancelReason: 'Changed selection' });
    const request = p.state().requestOrNull!;
    const cancel = await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
      requestId: request.requestId,
      technicalSessionId: request.technicalSessionId,
      requestRevision: request.requestRevision,
      reason: 'Changed selection',
    });
    expect(
      p.state().formId,
      JSON.stringify({
        sent: p.sent,
        responses: p.responses,
        peerErrors: p.peerErrors,
        remoteErrors: h.errors,
        remoteCommands: h.db.prepare('SELECT operation FROM hosted_network_command').all(),
      }),
    ).toBe('NET-003');
    await p.restart([opening.commandId, submit.commandId, cancel.commandId]);
    expect(p.state().formId).toBe('NET-003');
    expect(p.sent.filter((m) => m.messageType === 'command.replay')).toHaveLength(3);
    expect(
      readLocalNetworkOutbox(p.db, p.scope(), cancel.commandId)?.acknowledgementOrNull?.operation,
    ).toBe('CANCEL');
  }, 30000);
  it.each([false, true])(
    'recovers an offline confirmed OPEN without a new attempt, with prepared batch %s',
    async (prepareBatch) => {
      const dir = mkdtempSync(join(tmpdir(), 'network-confirmed-offline-'));
      dirs.push(dir);
      const path = join(dir, 'host.sqlite');
      let h = await host({ path });
      const p = await client();
      const hostOptions = { path, port: h.port, campaignId: h.campaignId };
      await p.nav('APP-002::CTA::003', 'APP-002');
      await p.nav('NET-001::CTA::001');
      await p.replace('ADDRESS', {
        addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
      });
      const opening = await p.command('UI-CMD-CONNECTION-OPEN', {
        attemptId: p.state().plannedAttemptIdOrNull,
        addressOrQrPayload: p.state().addressOrQrPayload,
        selectedCampaignIdOrNull: null,
      });
      expect(p.state().formId).toBe('NET-003');
      const original = p.sent.find((m) => m.messageType === 'command.result');
      expect(original).toBeDefined();
      if (prepareBatch) {
        const candidate = (p.payload()['eligibleFinalCandidates'] as readonly JsonObject[])[0]!;
        const { name: _name, sourceSnapshotId: _snapshot, ...ref } = candidate;
        await p.replace('SELECTION', { selectedCandidates: [ref] });
        await p.nav('NET-003::CTA::001');
      }
      const confirmed = p.state();
      const actions = () => {
        const view = p.sent.findLast(
          (m) => m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
        );
        if (view?.messageType !== 'projection.snapshot' || view.protocolVersion !== 2)
          throw new Error('Missing network view');
        return view.presentation.base.availableActionKeys;
      };
      await h.close();
      await p.restart([opening.commandId]);
      expect(p.state()).toMatchObject({
        formId: 'NET-011',
        sessionOrNull: confirmed.sessionOrNull,
        plannedAttemptIdOrNull: confirmed.plannedAttemptIdOrNull,
        pendingCommandIdOrNull: null,
      });
      expect(p.payload()['retryAttemptIdOrNull']).toBeNull();
      expect(actions()).toEqual(['NET-011::CTA::004', 'NET-011::CTA::005']);
      expect(p.sent.find((m) => m.messageType === 'command.replay')).toMatchObject({
        receipt: (original as Extract<LocalNetworkHostMessage, { messageType: 'command.result' }>)
          .receipt,
      });
      if (!prepareBatch) {
        await p.nav('NET-011::CTA::004');
        expect(p.state().formId).toBe('NET-002');
        expect(p.state().plannedAttemptIdOrNull).toBe(confirmed.plannedAttemptIdOrNull);
        expect(actions()).toEqual(['NET-002::CTA::001']);
        h = await host(hostOptions);
        await p.restart();
        expect(actions()).toEqual(['NET-002::CTA::001', 'NET-002::CTA::002']);
        await p.nav('NET-002::CTA::002');
        expect(p.state().formId).toBe('NET-003');
        await h.close();
        await p.restart();
      }
      const beforeRecovery = p.state();
      h = await host(hostOptions);
      await p.restart([opening.commandId]);
      expect(p.state()).toMatchObject({
        formId: prepareBatch ? 'NET-004' : 'NET-003',
        stateRevision: beforeRecovery.stateRevision,
        projectionRevision: beforeRecovery.projectionRevision + 1,
        sessionOrNull: confirmed.sessionOrNull,
        preparedBatchOrNull: confirmed.preparedBatchOrNull,
        plannedAttemptIdOrNull: confirmed.plannedAttemptIdOrNull,
      });
      expect(h.db.prepare('SELECT operation FROM hosted_network_command').all()).toEqual([
        { operation: 'OPEN' },
      ]);
      expect(p.db.prepare('SELECT COUNT(*) AS count FROM local_network_outbox').get()).toEqual({
        count: 1,
      });
      const recovered = p.state();
      await p.restart();
      expect(p.state()).toEqual(recovered);
      await h.close();
      await p.restart();
      await p.nav('NET-011::CTA::005');
      expect(p.c.networkScopeId).toBeNull();
      expect(p.sent.findLast((m) => m.messageType === 'projection.snapshot')).toMatchObject({
        presentation: { base: { formId: 'APP-002' } },
      });
    },
    30000,
  );
  it('keeps an unresolved SUBMIT after local ACK failure and recovers the same remote request after reopen', async () => {
    const h = await host(),
      p = await client();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    // A fresh physical connection must restore an acknowledged OPEN before the first SUBMIT.
    await p.restart();
    expect(p.state().formId).toBe('NET-003');
    const candidate = (p.payload()['eligibleFinalCandidates'] as readonly JsonObject[])[0]!;
    const { name: _name, sourceSnapshotId: _snapshot, ...ref } = candidate;
    await p.replace('SELECTION', { selectedCandidates: [ref] });
    await p.nav('NET-003::CTA::001');
    const batch = p.state().preparedBatchOrNull!;
    p.db.exec(
      "CREATE TRIGGER fail_local_ack BEFORE INSERT ON local_network_application_event WHEN json_extract(NEW.record_json,'$.input.mutation.kind')='ACKNOWLEDGE' BEGIN SELECT RAISE(ABORT,'local ACK interrupted'); END",
    );
    const submit = await p.command('UI-CMD-DEVICE-REQUEST-SUBMIT', {
      requestId: batch.requestId,
      technicalSessionId: batch.technicalSessionId,
      connectionRevision: batch.connectionRevision,
      selectedCandidates: p.state().selectedCandidates,
    });
    expect(
      p.sent.some((m) => m.messageType === 'command.result' || m.messageType === 'command.refusal'),
    ).toBe(false);
    const pending = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)!;
    expect(pending.acknowledgementOrNull).toBeNull();
    expect(p.state().pendingCommandIdOrNull).toBe(submit.commandId);
    expect(
      h.db
        .prepare("SELECT COUNT(*) AS count FROM hosted_network_command WHERE operation='SUBMIT'")
        .get(),
    ).toEqual({ count: 1 });
    p.db.exec('DROP TRIGGER fail_local_ack');
    await p.restart([submit.commandId]);
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-005');
    const recovered = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)!;
    expect(recovered.intent).toEqual(pending.intent);
    expect(recovered.acknowledgementOrNull?.operation).toBe('SUBMIT');
    expect(p.sent.some((m) => m.messageType === 'command.replay')).toBe(true);
    expect(
      h.db
        .prepare("SELECT COUNT(*) AS count FROM hosted_network_command WHERE operation='SUBMIT'")
        .get(),
    ).toEqual({ count: 1 });
  }, 30000);
};
function expectReplicaClaim(db: Database.Database, campaignId: string, commandId: string) {
  const saved = db
    .prepare<[string], { content_json: string; record_json: string; version_index: number }>(
      `SELECT s.content_json,v.record_json,v.version_index FROM campaign_replica_source s
      JOIN campaign_checkpoint_version v USING(campaign_id,version_index)
      JOIN campaign_checkpoint_head h USING(campaign_id,version_index)
      WHERE v.campaign_id=?`,
    )
    .get(campaignId);
  if (!saved) throw new Error('Missing portable claim');
  const { acceptedReceiptFrontier: frontier, checkpoint } = JSON.parse(saved.record_json) as {
    acceptedReceiptFrontier: CampaignEvidence;
    checkpoint: CampaignCheckpoint;
  };
  const versionIndex = saved.version_index;
  const manifest = replicaFields.parseCanonicalObject(saved.content_json);
  const parts = db.prepare<[string, string], { body_json: string }>(
    "SELECT body_json FROM replica_content_part WHERE side='host' AND owner_id=? AND part_hash=?",
  );
  const content: unknown = {
    campaignId: manifest['campaignId'],
    versionIndex: manifest['versionIndex'],
    entries: (manifest['entries'] as unknown[]).map((value) => {
      const ref = replicaFields.object(value);
      const hash = replicaFields.hash(ref['partHash']);
      const text = parts.get(campaignId, hash)?.body_json;
      if (!text || replicaFields.sha(text) !== hash) throw new Error('Missing portable row');
      return { ...replicaFields.parseCanonicalObject(text), factHash: ref['factHash'] };
    }),
  };
  assertReplicaContent(content, campaignId, versionIndex, frontier, checkpoint);
  expect(replicaFields.canonical(content)).not.toMatch(
    /Valid fixture secret|verifierSha256|passwordTransitionOrNull|privateKeyPkcs8Base64|canonicalWitnessText|exportDocument|documentText|clientRequestJson|localHandoffId/u,
  );
  const event = content.entries.find(
    (e) => e.family === 'master_admission_event' && e.fields['command_id'] === commandId,
  );
  if (!event) throw new Error('Missing MASTER_IMPORT admission event');
  const mirror = content.entries.find(
    (e) =>
      e.family === 'gm_request_queue_event' &&
      e.fields['kind'] === 'SOURCE_ADVANCE' &&
      replicaFields.object(replicaFields.object(e.fact?.['mutation'])['cause'])['commandId'] ===
        commandId,
  );
  if (!mirror) throw new Error('Missing MASTER_IMPORT source reference');
  const { family, fields, sourceHash, fact } = mirror;
  const mutation = replicaFields.object(fact?.['mutation']);
  const cause = replicaFields.object(mutation['cause']);
  expect(cause['recordSha256']).toBe(event.fields['record_sha256']);
  // The receiving side must check the actual edge even when this entry's
  // own checksum has been updated after substituting its referenced digest.
  const body = {
    family,
    fields,
    sourceHash,
    fact: {
      ...fact,
      mutation: {
        ...mutation,
        cause: { ...cause, recordSha256: replicaFields.sha('unrelated event') },
      },
    },
  };
  const changed = {
    ...body,
    factHash: replicaFields.sha(replicaFields.canonical({ campaignId, versionIndex, ...body })),
  };
  const replaced = {
    ...content,
    entries: content.entries.map((e) => (e === mirror ? changed : e)),
  };
  expect(() =>
    assertReplicaContent(replaced, campaignId, versionIndex, frontier, checkpoint),
  ).toThrow();
}

async function host(
  options: {
    path?: string;
    port?: number;
    campaignId?: string;
    capacity?: number;
    limits?: Partial<DeviceAdmissionPeerRuntimeLimits>;
    legacySchema?: 10 | 11 | 31;
    replica?: boolean;
  } = {},
) {
  const preparePhase = phaseDiagnostics.begin('host.prepare');
  const openPhase = phaseDiagnostics.begin('host.open-migrate');
  const db =
    options.legacySchema === 31
      ? openSchema31(options.path ?? ':memory:')
      : options.legacySchema
        ? new Database(options.path ?? ':memory:')
        : openPersistenceDatabase(options.path ?? ':memory:');
  if (options.legacySchema && options.legacySchema !== 31) {
    configurePersistenceDatabase(db);
    applyMigrationSequence(db, [
      migration0001,
      migration0002,
      migration0003,
      migration0004,
      migration0005,
      migration0006,
      migration0007,
      migration0008,
      migration0009,
      migration0010,
      ...(options.legacySchema === 11 ? [migration0011] : []),
    ]);
  }
  phaseDiagnostics.end(openPhase);
  bootstrapDeviceIdentity(db);
  initializeNetworkInstallation(db);
  if (options.replica && options.legacySchema === undefined) {
    const witness = initializeReplicaStorage(
      db,
      db.memory
        ? { kind: 'MEMORY' }
        : {
            kind: 'FILE',
            path: db.name + '.replica',
            fresh: options.campaignId === undefined,
          },
    );
    if (!witness) {
      db.close();
      throw new Error('Expected registered replica storage');
    }
  }
  const http = createServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => http.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = http.address();
  if (address === null || typeof address === 'string') throw new Error('Actual endpoint required');
  const bind = createCampaignBindManager({
    readShellListener: () => (http.listening ? { address: '127.0.0.1', port: address.port } : null),
  });
  const loopback = bind.interfaces().find((i) => i.hostAddress === '127.0.0.1');
  if (loopback === undefined) throw new Error('Actual loopback missing');
  const owner = loadDeviceId(db),
    validate = (
      p: Parameters<typeof readHostedCurrentPausedCampaign>[2] extends (p: infer P) => void
        ? P
        : never,
    ) => {
      validateMasterSecretVerifier(p.verifier);
    };
  const ids = readHostedPausedCampaignIds(db, validate);
  let campaignId: string;
  if (options.campaignId !== undefined) {
    if (!ids.includes(options.campaignId)) throw new Error('Expected persisted campaign');
    campaignId = options.campaignId;
  } else {
    const created = await createFixtureHostedCampaign(db, bind, {
      owner,
      port: address.port,
      capacity: options.capacity ?? 3,
      title: 'Actual peer campaign',
      createdAt: '2026-10-30T10:00:00.000Z',
      baselineVersion: baseline.baselineVersion,
      secret,
      owned: () => {
        if (loadDeviceId(db) !== owner || !http.listening)
          throw new Error('Real source ownership unavailable');
      },
    });
    campaignId = created.campaignId;
  }
  const header = () => readHostedCurrentPausedCampaign(db, campaignId, validate);
  if (options.campaignId !== undefined) {
    const h = header();
    if (
      (
        await bind.recover(campaignId, {
          ...h.bindConfiguration,
          activePlayerCapacity: h.activePlayerCapacity,
        })
      ).status !== 'RESERVED'
    )
      throw new Error('Real recovery bind failed');
  }
  const publicHeader = () => {
    const h = header();
    return validatePeerCampaignHeader({
      campaignId: h.campaignId,
      title: h.title,
      status: h.status,
      activePlayerCapacity: h.activePlayerCapacity,
      activePcCount: h.activePcCount,
      checkpointSha256: h.checkpointSha256,
      baselineVersion: h.baselineVersion,
      revisions: vector(h),
    });
  };
  const ex = createCampaignNetworkExecutor(config.executor),
    runtime = createDeviceAdmissionPeerRuntime({
      database: db,
      baseline,
      executor: ex,
      limits: { ...limits, ...options.limits },
    });
  const errors: string[] = [];
  const endpoint = createCampaignNetworkEndpoint({
    maxConnections: config.transfer.maxChannels,
    shellServer: http,
    bind,
    readPublicCampaignHeaders: (published) =>
      published.map((id) => {
        if (id !== campaignId) throw new Error('Unpublished');
        return publicHeader();
      }),
    onError: (e) => {
      errors.push(e.code);
    },
    accept: async (socket, request, published) => {
      const channel = await acceptCampaignPeerChannel(socket, request, {
        limits: channelLimits,
        resolveCampaign: (id) =>
          id === campaignId && published.includes(id)
            ? { hostMaterial: loadNetworkInstallation(db), campaign: publicHeader() }
            : null,
      });
      await runtime.run(channel);
    },
  });
  endpoint.publishCampaign(campaignId);
  let closed = false;
  const clients: Awaited<ReturnType<typeof connectCampaignPeerChannel>>[] = [];
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const client of clients) client.close();
    await runtime.close();
    await endpoint.close();
    ex.close();
    await bind.close();
    http.closeAllConnections();
    if (http.listening) await new Promise<void>((resolve) => http.close(() => resolve()));
    if (db.open) db.close();
  };
  cleaners.push(close);
  const connect = async (material = playerMaterial) => {
    const client = await connectCampaignPeerChannel({
      target: parseCampaignLanAddress(`http://127.0.0.1:${String(address.port)}`),
      campaignId,
      deviceMaterial: material,
      hostTrust: {
        kind: 'PINNED',
        identity: campaignPeerPublicIdentity(loadNetworkInstallation(db)),
      },
      limits: channelLimits,
    });
    clients.push(client);
    return client;
  };
  const principal: HostedNetworkPrincipal = {
    hostOwnerDeviceId: owner,
    campaignId,
    peerIdentity: campaignPeerPublicIdentity(playerMaterial),
  };
  phaseDiagnostics.end(preparePhase);
  return {
    db,
    campaignId,
    gmLocalContextId: readHostedCampaignCreationOrigin(db, campaignId, validate).command.request
      .payload.gmLocalContextId,
    bind,
    port: address.port,
    header,
    principal,
    validate,
    runtime: {
      ...runtime,
      async finishCampaign(id: string) {
        runtime.retireCampaign(id);
        endpoint.unpublishCampaign(id);
        await bind.releaseCampaign(id);
      },
      trackedTransferCount: ex.trackedTransferCount,
      availableNetworkInterfaces: () => bind.interfaces(),
      heldNetworkConfiguration: (id: string) => {
        const live = bind.configurationForCampaign(id);
        return live === null
          ? null
          : {
              hostAddress: live.hostAddress,
              hostPort: live.hostPort,
              networkInterface: live.networkInterface,
            };
      },
      operationCounts: (id: string, device: string | null = null) => {
        const commands = ex.pendingCounts(id, device),
          stagedTransferCount = runtime.pendingTransferCount(id, device);
        return {
          ...commands,
          stagedTransferCount,
          pendingOperationCount:
            commands.queuedCommandCount + commands.executingCommandCount + stagedTransferCount,
        };
      },
    },
    connect,
    close,
    errors,
  };
}
import { createGmNetworkRuntime } from '../../src/host/network-application.js';
import type { FormActionIntentV2Message } from '../../src/shared/wire-v2-protocol.js';
import {
  createCampaignCreationRuntime,
  type CampaignConnection,
} from '../../src/host/campaign-creation.js';
import { loadProtocolVocabulary } from '../../src/host/protocol-vocabulary.js';
import { NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS } from '../../src/shared/device-admission.js';
import { readGmDeviceRequestQueue } from '../../src/persistence/network-device-request.js';

function lifecycleProjection(view: {
  base: { roleFilteredPayload: JsonObject };
  layers?: readonly { roleFilteredPayload: JsonObject }[];
}) {
  const { currentCampaignLifecycle, ...base } = view.base.roleFilteredPayload;
  const marker = campaignLifecycleGmAnchorValue(currentCampaignLifecycle);
  const p = campaignLifecycleGmProjectionValue(view.layers?.at(-1)?.roleFilteredPayload ?? base);
  expect(marker).toMatchObject({
    contextId: p.contextId,
    campaignId: p.campaignId,
    campaignRevision: p.campaignRevision,
    settingsRevision: p.settingsRevision,
    stateRevision: p.stateRevision,
    projectionRevision: p.projectionRevision,
    actorVisibilityRevision: p.actorVisibilityRevision,
    campaignStatus: p.campaignStatus,
    pauseReasonOrNull: p.pauseReasonOrNull,
    firstStartCompleted: p.firstStartCompleted,
  });
  return p;
}
function gmClient(h: Awaited<ReturnType<typeof host>>) {
  type ManagedGm = NonNullable<Parameters<typeof createGmNetworkRuntime>[0]['managesHostLocalGm']>;
  let managesHostLocalGm: ManagedGm | undefined;
  const archiveAllowed = vi.fn(() => false);
  const retireCheckpoint = vi.fn<(c: CampaignConnection) => void>();
  const conflictingOperationPending = vi.fn(() => false);
  const c: CampaignConnection = {
    archiveAllowed,
    gmLocalContextId: h.gmLocalContextId,
    executableCreate: true,
    executableReview: NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
    trusted: () => h.db.open,
  };
  const gmScheduler = createCampaignGmScheduler((connection) => {
    if (!connection.trusted() || connection.gmLocalContextId === null) return null;
    try {
      const cursor = readCampaignCreationCursor(h.db, connection.gmLocalContextId);
      return cursor.kind === 'CAMPAIGN' || cursor.kind === 'QUEUE' || cursor.kind === 'ADMISSION'
        ? { gmLocalContextId: cursor.gmLocalContextId, campaignId: cursor.targetId }
        : null;
    } catch {
      // Match production: the normal handler owns the closed authority refusal.
      return null;
    }
  });
  const campaign = createCampaignCreationRuntime({
    conflictingOperationPending,
    gmScheduler,
    database: h.db,
    maxWitnessBytes: config.transfer.maxWitnessBytes,
    projectRoot: networkProjectRoot,
    baseline,
    bind: h.bind,
    requestReview: {
      withLifecycle: (connection, view) => runtime.withLifecycle(connection, view),
      project: (connection) => runtime.project(connection),
      refreshConnectionPresentation: (connection) =>
        runtime.refreshConnectionPresentation(connection),
      receipt: (connection, id) => runtime.receipt(connection, id),
    },
  });
  const runtime = createGmNetworkRuntime({
    gmScheduler,
    retireCheckpoint,
    managesHostLocalGm: (scope) => managesHostLocalGm?.(scope) ?? false,
    config,
    database: h.db,
    baseline,
    vocabulary,
    campaignNetwork: h.runtime,
    campaignPresentation: campaign.project,
  });
  cleaners.push(() => {
    runtime.close();
    gmScheduler.close();
    return Promise.resolve();
  });
  const sent: LocalNetworkHostMessage[] = [];
  const scope = {
    ownerDeviceId: loadDeviceId(h.db),
    gmLocalContextId: h.gmLocalContextId,
    campaignId: h.campaignId,
  };
  const view = () => readGmRequestReviewView(h.db, scope, h.validate)!;
  const send = async (m: LocalNetworkClientMessage) => {
    const measuredPhase = phaseDiagnostics.begin('gm.send-handler');
    try {
      sent.length = 0;
      expect(await runtime.handle(m, c, (v) => sent.push(v))).toBe(true);
      return sent;
    } finally {
      phaseDiagnostics.end(measuredPhase);
    }
  };
  const nav = async (enter = true) => {
    const request = {
      messageType: 'navigation.form-action' as const,
      protocolVersion: 2 as const,
      navigationRequestId: randomUUID(),
      sourceFormId: enter ? ('CMP-006' as const) : ('NET-017' as const),
      actionKey: enter ? ('CMP-006::CTA::002' as const) : ('NET-017::CTA::009' as const),
      expectedProjectionRevision: view()?.projectionRevision ?? 0,
    };
    await send(request);
    return request;
  };
  const select = async (requestId: string, reason = '') => {
    const update = () =>
      send({
        messageType: 'network.gm-request-draft.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        scope: {
          gmLocalContextId: h.gmLocalContextId,
          campaignId: h.campaignId,
          sourceFormId: 'NET-017',
        },
        expectedRevisions: vector(view()),
        expectedRequestQueueRevision: view().requestQueueRevision,
        values: { selectedRequestIdOrNull: requestId, decisionReason: reason },
      });
    await update();
    if (reason !== '' && view().values.decisionReason === '') await update();
  };
  const campaignFrame = async (message: LocalNetworkClientMessage, connection = c) => {
    sent.length = 0;
    const shell = {
      formId: null,
      revisions: zero,
      ready: true,
      enter() {},
      exit() {},
      advance: () => zero,
      base: (): never => {
        throw new Error('No unrelated GM shell projection');
      },
    };
    expect(await campaign.handle(message, connection, shell, (value) => sent.push(value))).toBe(
      true,
    );
  };
  const resume = () =>
    campaignFrame({
      messageType: 'campaign.local-context.resume',
      protocolVersion: 3,
      gmLocalContextId: h.gmLocalContextId,
      reconnectRequestId: randomUUID(),
      knownRevisions: vector(view()),
      supportedWorkflowCommandIds: NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      unacknowledgedCommandIds: [],
    });
  return {
    c,
    archiveAllowed,
    retireCheckpoint,
    conflictingOperationPending,
    runtime,
    campaign,
    campaignFrame,
    sent,
    scope,
    view,
    send,
    nav,
    select,
    resume,
    gmScheduler,
    observeHostLocalGm: (read: ManagedGm) => {
      managesHostLocalGm = read;
    },
  };
}

// Keep WAL snapshots file-backed. Each simulated restart needs its own independent
// marker and failure paths so damage in one branch cannot freeze its siblings.
function reopenArchiveSnapshot(source: Database.Database, bytes: Buffer, omitWitness = false) {
  const registered = hasReplicaStorageHistory(source);
  let input: string | Buffer = bytes;
  if (!source.memory) {
    const directory = mkdtempSync(join(tmpdir(), 'archive-restart-'));
    dirs.push(directory);
    input = join(directory, 'archive.sqlite');
    writeFileSync(input, bytes, { flag: 'wx' });
    if (registered && !omitWitness)
      copyFileSync(source.name + '.replica', input + '.replica', constants.COPYFILE_EXCL);
  }
  const database = new Database(input);
  cleaners.push(() => {
    if (database.open) database.close();
    return Promise.resolve();
  });
  configurePersistenceDatabase(database);
  if (registered) {
    const original = readReplicaStorageWitness(source);
    expect(original).not.toBeNull();
    expect(database.memory).toBe(false);
    const witness = initializeReplicaStorage(database, {
      kind: 'FILE',
      path: database.name + '.replica',
      fresh: false,
    });
    expect(witness).toEqual(omitWitness ? null : original);
  }
  return database;
}

/** The receiving campaign and the custodian have independent installations and journals.
 * Reopen a copy of the signed archive so fault injections leave the original intact. */
async function checkArchiveConsent(
  h: Awaited<ReturnType<typeof host>>,
  snapshot: Buffer,
  exportCommandId: string,
  exportReceiptId: string,
  copyId: string,
  documentText: string,
  checksum: string,
) {
  const open = (bytes: Buffer, source = h.db, omitWitness = false) => {
    const database = reopenArchiveSnapshot(source, bytes, omitWitness);
    const gm = gmClient({ ...h, db: database });
    gm.archiveAllowed.mockReturnValue(true);
    gm.c.executableReview = [
      ...(gm.c.executableReview ?? []),
      'UI-CMD-CHAR-EXPORT',
      'UI-CMD-IMPORT-SOURCE-PROVE',
    ];
    expect(gm.campaign.recoverArchive(gm.c, [exportCommandId], randomUUID())).not.toBeNull();
    const current = () => gm.campaign.activeArchiveSource(gm.c);
    const local: LocalPostSaveDependencies = {
      database,
      baseline,
      symbiontCatalog: player.setup.catalog,
      loadCheckpoint: () => {
        throw new Error('Custodian has no local FINAL');
      },
      resumeForm: () => {
        throw new Error('Custodian has no wizard');
      },
    };
    const peer = {
      local,
      config,
      archive: current().dependencies,
      active: () => current().head,
      targetLocalOwnerId: null,
      signal: new AbortController().signal,
    };
    return { database, gm, peer };
  };
  const receiver = await host();
  expect(receiver.header().baselineVersion).toBe(baseline.baselineVersion);
  const { database, peer } = open(snapshot);
  const { campaignId, port } = receiver;
  const { candidateId, challenge } = challengeExport(
    receiver,
    randomUUID(),
    database,
    copyId,
    documentText,
    checksum,
  );
  const link = () => readImportChallenge(receiver.db, campaignId, candidateId);
  const postSaveScopeId = peer.active().scope.scopeId;
  const expectedRevisions = postSaveRevisions(peer.active());
  const selection = {
    address: campaignQrPayload('127.0.0.1', port, campaignId),
    hostFingerprint: importHostPeer(receiver.db).keyFingerprintSha256,
    candidateId,
    exportCommandId,
    exportReceiptId,
  };
  const { preview } = await readImportSource(peer, postSaveScopeId, expectedRevisions, selection);
  expect(preview?.challengeId).toBe(challenge.challengeId);
  const commandId = randomUUID();
  const request = {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    workflowCommandId: 'UI-CMD-IMPORT-SOURCE-PROVE',
    role: 'gm',
    commandId,
    expectedRevisions,
    payload: { confirmed: true, postSaveScopeId, preview: { ...preview! } },
  } as const;
  const pristine = database.serialize();
  await expect(sendImportSource(peer, { ...request, role: 'player' })).rejects.toThrow();
  await expect(
    sendImportSource({ ...peer, targetLocalOwnerId: randomUUID() }, request),
  ).rejects.toThrow();
  await expect(
    sendImportSource(peer, {
      ...request,
      payload: { ...request.payload, confirmed: false },
    }),
  ).rejects.toThrow();
  expect(database.serialize().equals(pristine)).toBe(true);
  expect(link().accepting).toBe(true);
  // The keeper's completed campaign and the receiving campaign have different IDs.
  if (hasReplicaStorageHistory(database)) {
    const isolated = open(pristine, database, true);
    const before = isolated.database.serialize();
    const beforeReceiver = receiver.db.serialize();
    await expect(sendImportSource(isolated.peer, request)).rejects.toThrow('UNAVAILABLE');
    expect(isolated.database.serialize().equals(before)).toBe(true);
    expect(receiver.db.serialize().equals(beforeReceiver)).toBe(true);
  }
  const blocked = open(pristine, database);
  expect(campaignId).not.toBe(h.campaignId);
  fenceReplicaFailure(blocked.database, campaignId);
  const beforeConsent = blocked.database.serialize();
  const receiverBefore = receiver.db.serialize();
  await expect(sendImportSource(blocked.peer, request)).rejects.toThrow('UNAVAILABLE');
  expect(blocked.database.serialize().equals(beforeConsent)).toBe(true);
  expect(receiver.db.serialize().equals(receiverBefore)).toBe(true);
  // Damage before the first transfer must not create even a pending consent.
  const damagedSource = open(pristine, database);
  const changed = canonicalPostSaveJson({ commandId: exportCommandId, receiptId: randomUUID() });
  expect(
    damagedSource.database
      .prepare(
        'UPDATE local_character_post_save_command SET receipt_json=?, receipt_sha256=? WHERE command_id=?',
      )
      .run(changed, postSaveSha256(changed), exportCommandId).changes,
  ).toBe(1);
  const beforeRefusal = damagedSource.database.serialize();
  const waiting = link();
  await expect(sendImportSource(damagedSource.peer, request)).rejects.toThrow();
  expect(damagedSource.database.serialize().equals(beforeRefusal)).toBe(true);
  expect(link()).toEqual(waiting);
  database.exec(`CREATE TRIGGER lose_archive_ack BEFORE INSERT ON local_character_post_save_command
    WHEN NEW.command_kind='ARCHIVE_IMPORT_SOURCE_ACK'
    BEGIN SELECT RAISE(ABORT,'lost archive ack'); END`);
  await expect(sendImportSource(peer, request)).rejects.toThrow('lost archive ack');
  database.exec('DROP TRIGGER lose_archive_ack');
  const accepted = link();
  expect(accepted.accepting).toBe(false);
  expect(accepted.acceptedCommandIdOrNull).not.toBe(commandId);
  const restored = open(database.serialize(), database);
  const db = restored.database;
  fenceReplicaFailure(db, campaignId);
  const receiverAfter = receiver.db.serialize();
  expect(pendingImportSourceRequest(restored.peer, request)).toBe(true);
  const retry = () => sendImportSource(restored.peer, request);
  const receipt = await retry();
  expect(receipt.replayed).toBe(true);
  expect(receiver.db.serialize().equals(receiverAfter)).toBe(true);
  expect(pendingImportSourceRequest(restored.peer, request)).toBe(false);
  const keys = db
    .prepare('SELECT command_id, receipt_id FROM local_character_post_save_command')
    .all();
  expect(keys).toHaveLength(3);
  expect(JSON.stringify(keys)).not.toContain(receipt.receipt.receiptId);
  expect(db.prepare('SELECT 1 FROM import_source_consent').get()).toBeUndefined();
  const completed = db.serialize();
  expect(await retry()).toEqual(receipt);
  expect(link()).toEqual(accepted);
  restored.gm.archiveAllowed.mockReturnValueOnce(false);
  await expect(retry()).rejects.toThrow();
  await expect(
    sendImportSource(restored.peer, {
      ...request,
      payload: { ...request.payload, preview: { ...preview!, exportReceiptId: randomUUID() } },
    }),
  ).rejects.toThrow();
  expect(db.serialize().equals(completed)).toBe(true);
  const rejectDamaged = async () => {
    const damaged = db.serialize();
    await expect(retry()).rejects.toThrow();
    expect(db.serialize().equals(damaged)).toBe(true);
    expect(link()).toEqual(accepted);
  };
  db.exec('SAVEPOINT missing_edit');
  expect(
    db
      .prepare(
        `DELETE FROM master_admission_event WHERE sequence=(
       SELECT sequence FROM master_admission_event WHERE campaign_id=?
       AND json_extract(record_json,'$.operation.operation.kind')='EDIT' LIMIT 1
     ) AND campaign_id=?`,
      )
      .run(h.campaignId, h.campaignId).changes,
  ).toBe(1);
  await rejectDamaged();
  db.exec('ROLLBACK TO missing_edit; RELEASE missing_edit');
  for (const id of [commandId, exportCommandId]) {
    db.exec('SAVEPOINT corrupt_receipt');
    const receiptJson = canonicalPostSaveJson({ commandId: id, receiptId: randomUUID() });
    expect(
      db
        .prepare(
          'UPDATE local_character_post_save_command SET receipt_json=?, receipt_sha256=? WHERE command_id=?',
        )
        .run(receiptJson, postSaveSha256(receiptJson), id).changes,
    ).toBe(1);
    await rejectDamaged();
    db.exec('ROLLBACK TO corrupt_receipt; RELEASE corrupt_receipt');
  }
}

/** Both admission paths must export through the same offline MENU and GM command handler. */
async function checkFinishedExport(
  h: Awaited<ReturnType<typeof host>>,
  gm: ReturnType<typeof gmClient>,
  archive: ReturnType<typeof campaignArchiveConfirmationValue>,
  author: Database.Database,
  original: JsonObject,
  upgradeAfterExport?: () => void,
) {
  const { db, campaignId } = h;
  const { archiveId, finalCheckpointHash } = archive;
  const sourceSnapshotId = 'sha256:' + finalCheckpointHash;
  const copy = db
    .prepare<
      [string],
      { campaign_character_id: string; source_uuid: string; payload_json: string }
    >("SELECT * FROM campaign_character_copy WHERE campaign_id=? AND lifecycle_state='ARCHIVED'")
    .get(campaignId)!;
  const copyId = copy.campaign_character_id;
  expect(copy.source_uuid).toBe(original['sourceUuid']);
  expect(copyId).not.toBe(copy.source_uuid);
  const sheet = admissionMechanicalSheetValue(
    (JSON.parse(copy.payload_json) as JsonObject)['sheet'],
  );
  expect(sheet.moneyReview).toEqual({ status: 'FINAL', amountOrNull: 42 });
  expect(sheet.massReview).toEqual({ decision: 'APPROVED', massKg: sheet.identity.massKg });
  expect(sheet.inventoryReview.status).toBe('FINAL');
  expect(sheet.inventoryReview.entries.some((e) => e.weaponProfileOrNull !== null)).toBe(true);
  expect(h.runtime.heldNetworkConfiguration(campaignId)).toBeNull();
  const unchanged = () => ({
    characters: author.prepare('SELECT * FROM local_character').all(),
    originals: author.prepare('SELECT * FROM local_character_checkpoint').all(),
    metadata: author.prepare('SELECT * FROM local_character_metadata_revision').all(),
    library: db.prepare('SELECT * FROM local_character').all(),
    cursor: db.prepare('SELECT * FROM local_character_post_save_cursor').all(),
    campaigns: db.prepare('SELECT * FROM campaign').all(),
    copies: db.prepare('SELECT * FROM campaign_character_copy').all(),
    checkpoints: db.prepare('SELECT * FROM campaign_checkpoint').all(),
    finish: db.prepare('SELECT * FROM campaign_finish').all(),
  });
  const saved = unchanged();
  expect(saved.originals.length).toBeGreaterThan(0);
  const projection = (session = gm) => {
    const message = session.sent.at(-1);
    if (message?.messageType !== 'projection.snapshot' || message.protocolVersion !== 2)
      throw new Error('Missing GM archive destination');
    return message;
  };
  gm.archiveAllowed.mockReturnValue(true);
  gm.c.executableReview = [...(gm.c.executableReview ?? []), 'UI-CMD-CHAR-EXPORT'];
  await gm.send({
    messageType: 'navigation.form-action',
    protocolVersion: 2,
    navigationRequestId: archiveMenuPrefix(archiveId) + randomUUID(),
    sourceFormId: 'CMP-012',
    actionKey: 'CMP-012::CTA::002',
    expectedProjectionRevision: archive.projectionRevision,
  });
  expect(projection().presentation.base.formId).toBe('APP-011');
  const menu = await gm.campaign.project(gm.c);
  await gm.campaignFrame({
    messageType: 'navigation.form-action',
    protocolVersion: 2,
    sourceFormId: 'APP-011',
    actionKey: 'APP-011::CTA::008',
    expectedProjectionRevision: menu.revisions.projectionRevision,
    navigationRequestId: archiveNavigationId('browse', archiveId, randomUUID()),
  });
  const view = campaignArchiveViewValue(projection().presentation.base.roleFilteredPayload);
  expect(view.characters).toEqual([{ campaignCharacterId: copyId, name: sheet.identity.name }]);
  const select = (archive: string, id: string) =>
    ({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      sourceFormId: 'CMP-012',
      actionKey: 'CMP-012::CTA::001',
      expectedProjectionRevision: view.projectionRevision,
      navigationRequestId: archiveCopyNavigationId('export-copy', archive, id, randomUUID()),
    }) as const;
  const noWrite = async (request: LocalNetworkClientMessage, messageType: string) => {
    const bytes = db.serialize();
    const changes = () => db.prepare('SELECT total_changes() AS n').get();
    const prior = changes();
    await gm.campaignFrame(request);
    expect(gm.sent).toMatchObject([{ messageType }]);
    expect(JSON.stringify(gm.sent)).not.toMatch(/contentText|downloadOrNull|canonicalWitnessText/);
    expect(changes()).toEqual(prior);
    expect(db.serialize().equals(bytes)).toBe(true);
  };
  await noWrite(select(archiveId, randomUUID()), 'navigation.form-action.refusal');
  await noWrite(select(randomUUID(), copyId), 'navigation.form-action.refusal');
  await gm.campaignFrame(select(archiveId, copyId));
  const target = projection();
  const preview = target.presentation.base.roleFilteredPayload;
  expect(target.presentation.base.formId).toBe('APP-010');
  expect(preview).toMatchObject({
    sourceKind: 'COMPLETED_CAMPAIGN_COPY',
    ownerContext: 'GM_ARCHIVE_EXPORT',
    sourceUuid: copyId,
    sourceSnapshotId,
    masterAuthorityRevisionOrNull: view.masterAuthorityRevision,
    localMetadataRevision: original['metadataRevision'],
    metadata: original['metadata'],
    originFormId: 'CMP-012',
    returnFormId: 'CMP-012',
  });
  const request = {
    messageType: 'command.request',
    protocolVersion: 1,
    role: 'gm',
    commandKind: 'workflow-command',
    workflowCommandId: 'UI-CMD-CHAR-EXPORT',
    commandId: randomUUID(),
    expectedRevisions: target.revisions,
    payload: {
      stage: 'LOCAL_CHARACTER_POST_SAVE',
      variant: 'EXPORT',
      sourceFormId: 'APP-010',
      postSaveScopeId: preview['postSaveScopeId'] as string,
      sourceEntityId: copyId,
      sourceBindingHash: preview['sourceBindingHash'] as string,
      expectedMetadataRevisionOrNull: preview['localMetadataRevision'] as number,
    },
  } as const;
  await noWrite({ ...request, role: 'player' }, 'command.refusal');
  await noWrite(
    { ...request, payload: { ...request.payload, sourceEntityId: randomUUID() } },
    'command.refusal',
  );
  await noWrite({ ...request, commandId: archive.commandId }, 'command.refusal');
  await noWrite(
    {
      ...request,
      expectedRevisions: {
        ...target.revisions,
        projectionRevision: target.revisions.projectionRevision + 1,
      },
    },
    'command.refusal',
  );
  gm.archiveAllowed.mockReturnValueOnce(false);
  await noWrite(request, 'command.refusal');
  gm.conflictingOperationPending.mockReturnValueOnce(true);
  await noWrite(request, 'command.refusal');
  const profile = db
    .prepare<[], { record_json: string; record_sha256: string }>('SELECT * FROM local_gm_profile')
    .get()!;
  const revise = db.prepare('UPDATE local_gm_profile SET record_json=?,record_sha256=?');
  const stale = canonicalPostSaveJson({
    ...(JSON.parse(profile.record_json) as JsonObject),
    masterAuthorityRevision: view.masterAuthorityRevision + 1,
  });
  expect(revise.run(stale, postSaveSha256(stale)).changes).toBe(1);
  await noWrite(request, 'command.refusal');
  revise.run(profile.record_json, profile.record_sha256);
  const checkpoint = db.prepare(
    'UPDATE campaign_finish SET final_checkpoint_hash=? WHERE archive_id=?',
  );
  expect(checkpoint.run('0'.repeat(64), archiveId).changes).toBe(1);
  await noWrite(request, 'command.refusal');
  checkpoint.run(finalCheckpointHash, archiveId);

  await gm.campaignFrame(request);
  const result = gm.sent[0];
  if (result?.messageType !== 'command.result') throw new Error('Missing archived export receipt');
  const download = result.receipt.result['downloadOrNull'] as JsonObject;
  const text = download['contentText'] as string;
  const file = validateGmImportBytes(Buffer.from(text), baseline, (id) => id === copy.source_uuid);
  if (file.validationStatus !== 'COMPATIBLE') throw new Error('Incompatible archived file');
  expect(text).toBe(canonicalPostSaveJson(file.document) + '\n');
  expect(download['bytesSha256']).toBe(postSaveSha256(text));
  expect(file.checksum).toBe(preview['checksum']);
  expect(file.baselineVersion).toBe(baseline.baselineVersion);
  expect(original['baselineVersion']).toBe(file.baselineVersion);
  expect(preview['baselineVersion']).toBe(file.baselineVersion);
  const {
    groupAssignmentOrNull,
    locationAssignmentOrNull,
    massReview,
    moneyReview,
    inventoryReview,
    ...core
  } = sheet;
  expect(groupAssignmentOrNull).not.toBeNull();
  expect(locationAssignmentOrNull?.location).toBe('Лагерь');
  expect(file.document).toEqual({
    ...original,
    sourceKind: 'COMPLETED_CAMPAIGN_COPY',
    ownerContext: 'GM_ARCHIVE_EXPORT',
    sourceUuid: copyId,
    sourceSnapshotId,
    checksum: file.checksum,
    provenance: {
      ...(original['provenance'] as JsonObject),
      sourceUuid: copyId,
      sourceSnapshotId,
      sourceChecksum: finalCheckpointHash,
    },
    mechanicsSnapshot: {
      kind: 'COMPLETED_CAMPAIGN_COPY',
      creation: original['mechanicsSnapshot'],
      final: {
        core,
        massReview,
        moneyReview,
        inventoryReview: {
          status: 'FINAL',
          entries: inventoryReview.entries.map(
            ({ item, quantity, qualityLabel, weaponProfileOrNull, equipmentState }) => ({
              item,
              quantity,
              qualityLabel,
              weaponProfileOrNull,
              equipmentState,
            }),
          ),
        },
      },
    },
  });
  expect(text).not.toMatch(
    /canonicalWitnessText|controllerBindingOrNull|ownerProvenance|reviewItemId|profileId|instanceId|Лагерь/,
  );
  expect(projection().presentation.base).toEqual(target.presentation.base);
  const committed = db.serialize();
  await gm.campaignFrame(request);
  const replay = { ...result, messageType: 'command.replay', lifecycleState: 'IDEMPOTENT_REPLAY' };
  expect(gm.sent[0]).toEqual(replay);
  expect(db.serialize().equals(committed)).toBe(true);

  const checkpointHistory = (database: Database.Database) => {
    const finished = verifiedCampaignFinish(database, gm.scope);
    expect(finished).toMatchObject({
      baselineVersion: file.baselineVersion,
      receipt: { archiveId, checkpointId: archive.checkpointId, finalCheckpointHash },
      archive: { archivedCopyCount: 1 },
    });
    const versions = database
      .prepare<[string], { record_json: string }>(
        'SELECT * FROM campaign_checkpoint_version WHERE campaign_id=? ORDER BY version_index',
      )
      .all(campaignId);
    const records = versions.map((row) => JSON.parse(row.record_json) as JsonObject);
    for (const record of records)
      expect(record).toMatchObject({
        campaignId,
        origin: 'CREATED',
        baselineVersion: file.baselineVersion,
      });
    // Ready and its cancellation advance the receipt frontier without changing the root.
    const ready = records.find((row) => row['lobbyLength'] === 1);
    const cancelled = records.find((row) => row['lobbyLength'] === 2);
    if (!ready || !cancelled) throw new Error('Missing Ready or cancellation checkpoint');
    expect(cancelled['checkpoint']).toEqual(ready['checkpoint']);
    expect(cancelled['acceptedReceiptFrontierHash']).not.toBe(ready['acceptedReceiptFrontierHash']);
    expect(records.at(-1)).toMatchObject({
      checkpointIdOrNull: archive.checkpointId,
      checkpointHash: finalCheckpointHash,
    });
    return {
      versions,
      head: database.prepare('SELECT * FROM campaign_checkpoint_head').all(),
      root: database.prepare('SELECT * FROM campaign_checkpoint').all(),
      lobby: database.prepare('SELECT * FROM campaign_lobby_event ORDER BY command_id').all(),
      admission: database.prepare('SELECT * FROM master_admission_event ORDER BY sequence').all(),
      finish: database.prepare('SELECT * FROM campaign_finish').all(),
      exports: database.prepare('SELECT * FROM local_character_post_save_command').all(),
    };
  };
  const originalHistory = upgradeAfterExport ? checkpointHistory(db) : undefined;
  // Rebuild the GM connection and its in-memory visits from a separate SQLite handle.
  if (upgradeAfterExport) {
    upgradeAfterExport();
    expect(baseline.baselineVersion).not.toBe(file.baselineVersion);
    expect(
      validateGmImportBytes(Buffer.from(text), baseline, (id) => id === copy.source_uuid),
    ).toEqual(file);
  }
  const reopened = reopenArchiveSnapshot(db, committed);
  const restored = gmClient({ ...h, db: reopened });
  restored.archiveAllowed.mockReturnValue(true);
  restored.c.gmLocalContextId = null;
  const beforeRecovery = reopened.serialize();
  await restored.campaignFrame({
    messageType: 'campaign.local-context.resume',
    protocolVersion: 3,
    gmLocalContextId: h.gmLocalContextId,
    reconnectRequestId: randomUUID(),
    knownRevisions: target.revisions,
    supportedWorkflowCommandIds: ['UI-CMD-CAMPAIGN-CREATE', 'UI-CMD-CHAR-EXPORT'],
    unacknowledgedCommandIds: [request.commandId],
  });
  expect(restored.sent[0]).toEqual(replay);
  expect(projection(restored).presentation.base).toEqual(target.presentation.base);
  await restored.campaignFrame({
    messageType: 'navigation.form-action',
    protocolVersion: 2,
    sourceFormId: 'APP-010',
    actionKey: 'APP-010::CTA::003',
    expectedProjectionRevision: target.revisions.projectionRevision,
    navigationRequestId: archiveCopyNavigationId('return-copy', archiveId, copyId, randomUUID()),
  });
  expect(projection(restored).presentation.base.roleFilteredPayload).toEqual(view);
  if (originalHistory) expect(checkpointHistory(reopened)).toEqual(originalHistory);
  expect(reopened.serialize().equals(beforeRecovery)).toBe(true);
  expect(
    db.prepare('SELECT command_id, receipt_id FROM local_character_post_save_command').all(),
  ).toEqual([{ command_id: request.commandId, receipt_id: result.receipt.receiptId }]);
  expect(unchanged()).toEqual(saved);
  const canProveOrigin = Object.hasOwn(
    JSON.parse(copy.payload_json) as JsonObject,
    'ownerProvenance',
  );
  if (upgradeAfterExport) expect(canProveOrigin).toBe(true);
  if (canProveOrigin) {
    await checkArchiveConsent(
      h,
      committed,
      request.commandId,
      result.receipt.receiptId,
      copyId,
      text,
      file.checksum,
    );
    expect(db.serialize().equals(committed)).toBe(true);
  }
  gm.archiveAllowed.mockReturnValueOnce(false);
  await noWrite(request, 'command.refusal');
  // A recomputed storage digest cannot authorize a different download on replay.
  const changed = JSON.stringify({
    ...result.receipt,
    result: { ...result.receipt.result, downloadOrNull: { ...download, fileName: 'other.json' } },
  });
  expect(
    db
      .prepare(
        'UPDATE local_character_post_save_command SET receipt_json=?, receipt_sha256=? WHERE command_id=?',
      )
      .run(changed, postSaveSha256(changed), request.commandId).changes,
  ).toBe(1);
  await noWrite(request, 'command.refusal');
}

type AdmissionScenario =
  'ACCEPT' | 'ACCEPT_WITH_BLOCKERS' | 'DECLINE' | 'REJECT' | 'MIXED' | 'TWO_ACTIVE';
type SubmittedSite = {
  h: Awaited<ReturnType<typeof host>>;
  p: Awaited<ReturnType<typeof client>>;
  requestId: string;
  resumeGmQueue?: () => Promise<ReturnType<typeof gmClient>>;
};
function createAdmissionScenario(
  scenario: AdmissionScenario,
  existing?: () => SubmittedSite,
  capacity?: number,
  replica = false,
) {
  let h: Awaited<ReturnType<typeof host>>,
    p: Awaited<ReturnType<typeof client>>,
    gm: Awaited<ReturnType<typeof gmClient>>,
    requestId: string;
  const twoSources = scenario === 'MIXED' || scenario === 'TWO_ACTIVE';
  let sourceRows: unknown;
  let submittedFinal: JsonObject | undefined;
  function approvedInputs(inputs: ReturnType<typeof admissionReviewInputsValue>) {
    return {
      ...inputs,
      massReview: {
        ...inputs.massReview,
        decision:
          scenario === 'ACCEPT_WITH_BLOCKERS'
            ? ('PENDING_MASTER_APPROVAL' as const)
            : ('APPROVED' as const),
      },
      inventoryReview: {
        ...inputs.inventoryReview,
        status: 'FINAL' as const,
        unresolvedSourceEntryIds: [],
      },
      moneyReview: { status: 'FINAL' as const, amountOrNull: 42 },
      groupAssignmentOrNull: { kind: 'START' as const },
      locationAssignmentOrNull: { location: 'Лагерь', subLocationOrNull: null },
    };
  }
  const gmNav = async (
    sourceFormId: FormActionIntentV2Message['sourceFormId'],
    actionKey: FormActionIntentV2Message['actionKey'],
  ) => {
    const view = await gm.runtime.project(gm.c);
    const navigationRequestId = randomUUID();
    await gm.send({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId,
      sourceFormId,
      actionKey,
      expectedProjectionRevision: view.revisions.projectionRevision,
    });
    expect(
      gm.sent[0],
      JSON.stringify({
        sourceFormId,
        actionKey,
        actual: view.base.formId,
        layer: view.layers?.at(-1)?.formId,
        revisions: view.revisions,
        messages: gm.sent,
      }),
    ).toMatchObject({ messageType: 'projection.snapshot' });
    expect(
      gm.sent.find(
        (message) =>
          message.messageType === 'projection.snapshot' &&
          message.protocolVersion === 2 &&
          message.presentation.assignment.correlationId === navigationRequestId,
      ),
    ).toMatchObject({
      presentation: {
        assignment: { correlationId: navigationRequestId, reason: 'FORM_ACTION' },
      },
    });
  };
  beforeEach(async () => {
    h = existing
      ? existing().h
      : await host(capacity === undefined ? { replica } : { capacity, replica });
  });
  beforeEach(async () => {
    p = existing ? existing().p : await connectedPlayer(h, twoSources);
  });
  beforeEach(async () => {
    if (existing) {
      requestId = existing().requestId;
      sourceRows = p.db.prepare('SELECT * FROM local_character').all();
      return;
    }
    const submitted = await submitConnectedPlayer(
      p,
      h,
      false,
      false,
      undefined,
      twoSources ? 2 : 1,
    );
    requestId = submitted.batch.requestId;
    submittedFinal = submitted.batch.candidates[0]?.exportDocument;
    sourceRows = p.db.prepare('SELECT * FROM local_character').all();
  });
  beforeEach(async () => {
    const resumeGmQueue = existing?.().resumeGmQueue;
    if (resumeGmQueue) {
      gm = await resumeGmQueue();
      return;
    }
    gm = gmClient(h);
    gm.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      ...ADMISSION_GM_WORKFLOW_IDS,
    ];
    await gm.nav();
  });
  beforeEach(async () => {
    await gm.select(requestId);
  });
  beforeEach(async () => {
    await gm.send({
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'gm',
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW',
      expectedRevisions: vector(gm.view()),
      payload: { campaignId: h.campaignId, requestId, requestRevision: 0 },
    });
    expect(gm.sent[0]?.messageType).toBe('command.result');
  });
  beforeEach(async () => {
    await gm.send({
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'gm',
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-ADMISSION-REVIEW-OPEN',
      expectedRevisions: vector(gm.view()),
      payload: { campaignId: h.campaignId, requestId, requestRevision: 1 },
    });
    expect(gm.sent[0]?.messageType).toBe('command.result');
    await gmNav('NET-018', 'NET-018::CTA::002');
  });
  beforeEach(async () => {
    if (scenario === 'REJECT') return;
    const view = await gm.runtime.project(gm.c),
      q = view.base.roleFilteredPayload;
    const inputs = structuredClone(admissionReviewInputsValue(q['reviewDraft']));
    await gm.send({
      messageType: 'network.admission-review.edit',
      protocolVersion: 3,
      draftUpdateId: randomUUID(),
      contextId: h.gmLocalContextId,
      campaignId: h.campaignId,
      admissionBatchId: q['admissionBatchId'] as string,
      sourceFormId: 'NET-019',
      expectedRevisions: view.revisions,
      expectedReviewRevision: Number(q['reviewRevisionOrNull']!),
      intent: {
        kind: 'EDIT',
        reviewCopyId: q['selectedReviewCopyId'] as string,
        inputs: approvedInputs(inputs),
      },
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'network.admission-draft.result' });
  });
  beforeEach(async () => {
    if (!twoSources) return;
    const current = await gm.runtime.project(gm.c),
      first = current.base.roleFilteredPayload['selectedReviewCopyId'];
    const second = (current.base.roleFilteredPayload['batchReviewCopies'] as JsonObject[])[1]![
      'reviewCopyId'
    ];
    const select = async (id: JsonObject[string]) => {
      const view = await gm.runtime.project(gm.c),
        q = view.base.roleFilteredPayload;
      await gm.send({
        messageType: 'network.admission-view.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        contextId: h.gmLocalContextId,
        campaignId: h.campaignId,
        admissionBatchId: q['admissionBatchId'] as string,
        sourceFormId: 'NET-019',
        expectedRevisions: view.revisions,
        values: {
          selectedReviewCopyId: id as string,
          rejectionReason: '',
          weaponDraftOrNull: null,
        },
      });
      expect(gm.sent[0]?.messageType).toBe('network.admission-draft.result');
    };
    await select(second!);
    const view = await gm.runtime.project(gm.c),
      q = view.base.roleFilteredPayload;
    const inputs = admissionReviewInputsValue(q['reviewDraft']);
    await gm.send({
      messageType: 'network.admission-review.edit',
      protocolVersion: 3,
      draftUpdateId: randomUUID(),
      contextId: h.gmLocalContextId,
      campaignId: h.campaignId,
      admissionBatchId: q['admissionBatchId'] as string,
      sourceFormId: 'NET-019',
      expectedRevisions: view.revisions,
      expectedReviewRevision: Number(q['reviewRevisionOrNull']),
      intent: {
        kind: 'EDIT',
        reviewCopyId: second as string,
        inputs:
          scenario === 'TWO_ACTIVE'
            ? approvedInputs(inputs)
            : {
                ...inputs,
                groupAssignmentOrNull: { kind: 'START' },
                locationAssignmentOrNull: { location: 'Лагерь', subLocationOrNull: null },
              },
      },
    });
    expect(gm.sent[0]?.messageType).toBe('network.admission-draft.result');
    await select(first!);
  });
  beforeEach(
    async () => {
      if (scenario !== 'REJECT') {
        const initial = await gm.runtime.project(gm.c),
          first = initial.base.roleFilteredPayload['selectedReviewCopyId'];
        const select = async (id: string) => {
          const view = await gm.runtime.project(gm.c),
            q = view.base.roleFilteredPayload;
          if (q['selectedReviewCopyId'] === id) return;
          await gm.send({
            messageType: 'network.admission-view.replace',
            protocolVersion: 3,
            draftUpdateId: randomUUID(),
            contextId: h.gmLocalContextId,
            campaignId: h.campaignId,
            admissionBatchId: q['admissionBatchId'] as string,
            sourceFormId: 'NET-019',
            expectedRevisions: view.revisions,
            values: { selectedReviewCopyId: id, rejectionReason: '', weaponDraftOrNull: null },
          });
          expect(gm.sent[0]?.messageType).toBe('network.admission-draft.result');
        };
        const copyIds = twoSources
          ? (initial.base.roleFilteredPayload['batchReviewCopies'] as JsonObject[]).map(
              (c) => c['reviewCopyId'] as string,
            )
          : [first as string];
        for (const copyId of copyIds) {
          await select(copyId);
          const view = await gm.runtime.project(gm.c),
            q = view.base.roleFilteredPayload;
          const requests = q['validatedWeaponRequests'] as readonly {
            requestId: string;
            validationReceiptId: string;
          }[];
          for (const request of requests) {
            await gmNav('NET-019', 'NET-019::CTA::004');
            let current = await gm.runtime.project(gm.c),
              payload = current.base.roleFilteredPayload;
            const values = {
              ...(payload['viewValues'] as unknown as {
                selectedReviewCopyId: string;
                rejectionReason: string;
              }),
              weaponDraftOrNull: {
                weaponReviewInput: { kind: 'VALIDATED_REQUEST' as const, ...request },
                decision: 'APPROVE' as const,
                overrideProfileOrNull: null,
                reasonOrNull: null,
              },
            };
            // The public request summary contains only the two typed input identities here.
            values.weaponDraftOrNull.weaponReviewInput = {
              kind: 'VALIDATED_REQUEST',
              requestId: request.requestId,
              validationReceiptId: request.validationReceiptId,
            };
            await gm.send({
              messageType: 'network.admission-view.replace',
              protocolVersion: 3,
              draftUpdateId: randomUUID(),
              contextId: h.gmLocalContextId,
              campaignId: h.campaignId,
              admissionBatchId: payload['admissionBatchId'] as string,
              sourceFormId: 'GM-019',
              expectedRevisions: current.revisions,
              values,
            });
            expect(gm.sent[0]?.messageType).toBe('network.admission-draft.result');
            current = await gm.runtime.project(gm.c);
            payload = current.base.roleFilteredPayload;
            await gm.send({
              messageType: 'command.request',
              protocolVersion: 1,
              commandKind: 'workflow-command',
              role: 'gm',
              commandId: randomUUID(),
              workflowCommandId: 'UI-CMD-GM-WEAPON-REQUEST-RESOLVE',
              expectedRevisions: current.revisions,
              payload: {
                contextId: h.gmLocalContextId,
                campaignId: h.campaignId,
                admissionBatchId: payload['admissionBatchId']!,
                reviewCopyId: payload['selectedReviewCopyId']!,
                reviewRevision: payload['reviewRevisionOrNull']!,
                input: values.weaponDraftOrNull,
              },
            });
            expect(gm.sent[0]?.messageType).toBe('command.result');
          }
        }
        await select(first as string);
      }
    },
    twoSources ? 60000 : 30000,
  );
  beforeEach(async () => {
    await gmNav('NET-019', 'NET-019::CTA::002');
    await gmNav('NET-018', 'NET-018::CTA::004');
    if (scenario === 'REJECT') {
      await gmNav('NET-021', 'NET-021::CTA::002');
      const view = await gm.runtime.project(gm.c),
        q = view.layers!.at(-1)!.roleFilteredPayload;
      await gm.send({
        messageType: 'network.admission-view.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        contextId: h.gmLocalContextId,
        campaignId: h.campaignId,
        admissionBatchId: q['admissionBatchId'] as string,
        sourceFormId: 'NET-022',
        expectedRevisions: view.revisions,
        values: {
          selectedReviewCopyId: q['selectedReviewCopyId'] as string,
          rejectionReason: 'Нужно другое снаряжение',
          weaponDraftOrNull: null,
        },
      });
      expect(gm.sent[0]?.messageType).toBe('network.admission-draft.result');
    }
  });
  beforeEach(async () => {
    const view = await gm.runtime.project(gm.c),
      q = view.layers!.at(-1)!.roleFilteredPayload;
    if (scenario !== 'REJECT') expect(q['missingRequiredFields']).toEqual([]);
    await gm.send({
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'gm',
      commandId: randomUUID(),
      workflowCommandId:
        scenario === 'REJECT' ? 'UI-CMD-ADMISSION-GM-REJECT' : 'UI-CMD-ADMISSION-GM-ACCEPT',
      expectedRevisions: view.revisions,
      payload: {
        contextId: h.gmLocalContextId,
        campaignId: h.campaignId,
        admissionBatchId: q['admissionBatchId']!,
        reviewRevision: q['reviewRevisionOrNull']!,
        expectedCampaignRevision: (q['capacityPreview'] as JsonObject)[
          'evaluatedCampaignRevision'
        ]!,
        previewChecksumOrNull: scenario === 'REJECT' ? null : q['proposalChecksum']!,
        reasonOrNull: scenario === 'REJECT' ? 'Нужно другое снаряжение' : null,
      },
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
  });
  beforeEach(async () => {
    // This composite SQLite/peer restoration previously ran inside a 30s scenario.
    // Moving initial setup to a hook must not impose the implicit 10s hook deadline.
    // Later recovery/fault assertions retain their separate 30s scenario budget.
    if (!existing) await p.restart();
  }, 30000);
  const acceptPreparedSeats = async () => {
    const owner = p.payload();
    await p.send({
      messageType: 'command.request',
      protocolVersion: 1,
      commandKind: 'workflow-command',
      role: 'player',
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
      expectedRevisions: vector(p.state()),
      payload: {
        contextId: p.c.contextId!,
        networkScopeId: p.scope().networkScopeId,
        campaignId: h.campaignId,
        requestId,
        admissionBatchId: owner['admissionBatchId']!,
        proposalRevision: owner['proposalRevision']!,
        proposalChecksum: owner['proposalChecksum']!,
        expectedCampaignRevision: owner['campaignRevisionOrNull']!,
        decision: 'ACCEPT',
      },
    });
    expect(p.sent[0]?.messageType).toBe('command.result');
    const admission = readLocalAdmission(p.db, p.scope(), requestId)!;
    expect(admission.receiptOrNull!.copies.map((c) => c.lifecycleState)).toEqual([
      'ACTIVE',
      scenario === 'TWO_ACTIVE' ? 'ACTIVE' : 'PROPOSED',
    ]);
    return admission;
  };
  const preparedTabs = (firstTargetViewAtAck = false) => {
    const suiteName = firstTargetViewAtAck
      ? 'first target view at ACK'
      : '#173 prepared-tab authenticated transport';
    if (twoSources)
      describe(suiteName, () => {
        let tabScope: string,
          child: Awaited<ReturnType<typeof p.additionalOwnerView>>,
          replayReady: () => Promise<void>;
        const payload = () => {
          const m = child.messages.findLast(
            (m) => m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
          );
          if (m?.messageType !== 'projection.snapshot' || m.protocolVersion !== 2)
            throw Error('Missing prepared-tab projection');
          return m.presentation.base.roleFilteredPayload;
        };
        beforeEach(async () => {
          const admission = await acceptPreparedSeats();
          tabScope = admission.additionalTabs[0]!.networkScopeId;
        }, 30000);
        beforeEach(async () => {
          // In the fresh-recipient case Ready/Start is observed only on the original seat.
          child = await p.additionalOwnerView(
            firstTargetViewAtAck ? p.scope().networkScopeId : tabScope,
          );
          expect(
            campaignLobbyPlayerProjectionValue(payload()).lobby.selectedCopy.lifecycleState,
          ).toBe(scenario === 'TWO_ACTIVE' ? 'ACTIVE' : 'PROPOSED');
        }, 30000);
        beforeEach(() => {
          gm.c.executableReview = [
            ...(gm.c.executableReview ?? []),
            'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
            'UI-CMD-CAMPAIGN-START',
          ];
        }, 30000);
        for (const [form, action] of [
          ['NET-021', 'NET-021::CTA::001'],
          ['NET-017', 'NET-017::CTA::009'],
          ['CMP-006', 'CMP-006::CTA::001'],
          ['CMP-007', 'CMP-007::CTA::001'],
        ] as const)
          beforeEach(async () => {
            await gmNav(form, action);
            // Direct runtime calls otherwise chain CPU-heavy folds through microtasks and
            // starve the real peer socket. A browser sends each action in a separate I/O turn.
            await new Promise<void>((resolve) => setImmediate(resolve));
          }, 30000);
        beforeEach(async () => {
          const view = await gm.runtime.project(gm.c);
          await gm.send({
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'gm',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
            expectedRevisions: view.revisions,
            payload: {
              campaignId: h.campaignId,
              expectedLobbySnapshotRevision:
                view.base.roleFilteredPayload['lobbySnapshotRevision']!,
              dayNumber: 2,
              hour: 21,
              minute: 7,
            },
          });
          expect(gm.sent[0]?.messageType).toBe('command.result');
          await expect
            .poll(
              () =>
                campaignLobbyPlayerProjectionValue(payload()).lobby.initialCampaignTimeOrNull
                  ?.campaignTimestamp,
              { timeout: 10000 },
            )
            .toBe(2707);
        }, 30000);
        beforeEach(async () => {
          const owner = campaignLobbyPlayerProjectionValue(payload());
          const command = {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
            expectedRevisions: vector(owner),
            payload: {
              campaignId: h.campaignId,
              expectedLobbySnapshotRevision: owner.lobby.lobbySnapshotRevision,
              ready: true,
            },
          } as const;
          p.loseNextReadyResponse();
          await child.send(command);
          expect(
            child.messages.some(
              (m) => m.messageType === 'command.result' || m.messageType === 'command.refusal',
            ),
          ).toBe(false);
          await expect
            .poll(
              () =>
                child.messages.some(
                  (m) =>
                    m.messageType === 'command.replay' && m.receipt.commandId === command.commandId,
                ),
              { timeout: 10000 },
            )
            .toBe(true);
          expect(campaignLobbyPlayerProjectionValue(payload()).lobby.ready).toBe(true);
          const receipt = child.messages.find((m) => m.messageType === 'command.replay');
          replayReady = async () => {
            await child.send(command);
            expect(child.messages[0]).toEqual(receipt);
          };
        }, 30000);
        beforeEach(async () => {
          await replayReady();
        }, 30000);
        beforeEach(async () => {
          const view = await gm.runtime.project(gm.c);
          await gm.send({
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'gm',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-CAMPAIGN-START',
            expectedRevisions: view.revisions,
            payload: {
              campaignId: h.campaignId,
              expectedLobbySnapshotRevision:
                view.base.roleFilteredPayload['lobbySnapshotRevision']!,
              expectedReadinessRevision: view.base.roleFilteredPayload['readinessRevision']!,
            },
          });
          expect(gm.sent[0]?.messageType).toBe('command.result');
          await expect
            .poll(() => p.payload()['projectionVariant'], { timeout: 10000 })
            .toBe('PEACE_SNAPSHOT');
          if (scenario === 'TWO_ACTIVE') {
            await expect
              .poll(() => payload()['projectionVariant'], { timeout: 10000 })
              .toBe('PEACE_SNAPSHOT');
          } else {
            await expect
              .poll(() => campaignLobbyPlayerProjectionValue(payload()).lobby.campaignStarted, {
                timeout: 10000,
              })
              .toBe(true);
          }
        }, 30000);
        if (scenario === 'TWO_ACTIVE') {
          const events = () =>
            p.db
              .prepare(
                'SELECT owner_device_id, command_id, kind FROM local_seat_handoff_event ORDER BY revision',
              )
              .all();
          const openChooser = async (
            target: Pick<
              ReturnType<typeof campaignPeaceProjectionValue>,
              'controllerSeat' | 'campaignCharacterId' | 'networkScopeId' | 'sceneId'
            > = campaignPeaceProjectionValue(payload()),
          ) => {
            const scope = p.scope();
            // Observing the second PC advances the shared admission journal. Request the source
            // snapshot again on its own socket after both PEACE destinations have arrived.
            const reconnectRequestId = randomUUID();
            await p.send({
              messageType: 'network.local-context.resume',
              protocolVersion: 3,
              networkScopeId: scope.networkScopeId,
              reconnectRequestId,
              knownRevisions: vector(p.state()),
              supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
              unacknowledgedCommandIds: [],
            });
            const snapshot = (id: string, frames = p.sent) => {
              const frame = frames.find(
                (m) =>
                  m.messageType === 'projection.snapshot' &&
                  m.protocolVersion === 2 &&
                  m.presentation.assignment.correlationId === id,
              );
              if (frame?.messageType !== 'projection.snapshot' || frame.protocolVersion !== 2)
                throw Error(
                  'No correlated projection: ' +
                    JSON.stringify(
                      frames.map((m) =>
                        m.messageType === 'navigation.form-action.refusal'
                          ? { type: m.messageType, code: m.refusal.code, revisions: m.revisions }
                          : { type: m.messageType },
                      ),
                    ),
                );
              return frame;
            };
            const restored = snapshot(reconnectRequestId);
            expect(restored.presentation.base.formId).toBe('PLY-001');
            expect(restored.presentation.base.availableActionKeys).toContain('PLY-001::CTA::015');
            const source = campaignPeaceProjectionValue(
              restored.presentation.base.roleFilteredPayload,
            );
            expect(source).toMatchObject({
              sceneId: target.sceneId,
              contextId: p.c.contextId,
              networkScopeId: scope.networkScopeId,
              technicalSessionAvailable: true,
              pendingCommandIdOrNull: null,
            });
            expect(target.controllerSeat).not.toBe(source.controllerSeat);
            const openRoster = randomUUID();
            await p.send({
              messageType: 'navigation.form-action',
              protocolVersion: 2,
              navigationRequestId: openRoster,
              sourceFormId: 'PLY-001',
              actionKey: 'PLY-001::CTA::015',
              expectedProjectionRevision: restored.revisions.projectionRevision,
            });
            const roster = snapshot(openRoster);
            expect(roster.presentation.layers).toMatchObject([
              {
                formId: 'PLY-027',
                roleFilteredPayload: {
                  activeSeatIdOrNull: source.controllerSeat,
                  eligibleTargetSeatIds: [target.controllerSeat],
                },
              },
            ]);
            const previous = events();
            expect(previous).toEqual([
              { owner_device_id: scope.ownerDeviceId, command_id: openRoster, kind: 'ROSTER' },
            ]);
            child.messages.length = 0;
            const select = {
              messageType: 'ordinary.seat.control',
              protocolVersion: 3,
              operation: 'SELECT',
              requestId: randomUUID(),
              expectedProjectionRevision: roster.revisions.projectionRevision,
              targetSeatId: target.controllerSeat,
            } as const;
            return { source, target, scope, previous, select, snapshot };
          };
          const curtainAck = (curtain: ProjectionSnapshotV2Message) => {
            const proof = ordinarySeatViewValue(
              curtain.presentation.layers[0]!.roleFilteredPayload,
            );
            if (proof.ordinarySeatView !== 'CURTAIN')
              throw Error('Missing confirmed handoff curtain');
            return {
              messageType: 'command.request',
              protocolVersion: 1,
              commandKind: 'workflow-command',
              role: 'player',
              workflowCommandId: 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK',
              commandId: randomUUID(),
              expectedRevisions: curtain.revisions,
              payload: {
                handoffId: proof.handoffId,
                signedReturnContext: proof.signedReturnContext,
                targetSeatId: proof.targetSeatId,
                decision: 'ACTIVATE_TARGET',
                deliveryKey: 'a'.repeat(64),
              },
            } as const;
          };
          if (firstTargetViewAtAck) {
            it('confirms a fresh receiver and delivers the first target PEACE only after its addressed ACK', async () => {
              const scope = p.scope();
              const targetScope = { ...scope, networkScopeId: tabScope };
              const readTarget = () =>
                localAdmissionStore.readLocalAdmissionPresentation(p.db, targetScope)!;
              const owned = readTarget();
              const seatId = owned.tab.tabId;
              const copy = owned.admission.receiptOrNull?.copies.find(
                (entry) => entry.controllerBindingOrNull?.localControllerSeatId === seatId,
              );
              if (copy?.lifecycleState !== 'ACTIVE') throw Error('Missing admitted ACTIVE target');
              const targetObservation = () => {
                return localAdmissionStore
                  .localLobbyState(readTarget().admission)
                  .observations.find(
                    (observation) =>
                      observation.selectedCopy.controller.localControllerSeatId === seatId,
                  );
              };
              const sceneId = campaignPeaceProjectionValue(p.payload()).sceneId;
              expect(targetObservation()).toBeUndefined();
              const { source, previous, select, snapshot } = await openChooser({
                controllerSeat: seatId,
                campaignCharacterId: copy.campaignCharacterId,
                networkScopeId: tabScope,
                sceneId,
              });
              await p.send(select);
              const senderCurtain = snapshot(select.requestId);
              expect(events()).toEqual([
                ...previous,
                {
                  owner_device_id: scope.ownerDeviceId,
                  command_id: select.requestId,
                  kind: 'BEGIN',
                },
              ]);

              const receiver = await p.additionalOwnerView();
              expect(receiver.connection).toMatchObject({ networkScopeId: null, contextId: null });
              const curtain = receiver.messages.find(
                (m): m is ProjectionSnapshotV2Message =>
                  m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
              );
              if (!curtain) throw Error('The fresh receiver did not get a curtain');
              expect(curtain.presentation.layers).toEqual(senderCurtain.presentation.layers);
              expect(curtain.presentation.base.formId).toBe('APP-003');
              expect(JSON.stringify(receiver.messages)).not.toContain(copy.campaignCharacterId);
              expect(targetObservation()).toBeUndefined();
              expect(readLocalCampaignConnection(p.db, scope).pendingOrNull).toBeNull();
              expect(
                localAdmissionStore.localLobbyState(readTarget().admission).pendingOrNull,
              ).toBeNull();

              const ack = curtainAck(curtain);
              const peer = p.peerForTest;
              const submit = readLocalNetworkRequestDeliverySnapshot(p.db, scope).outbox;
              if (submit?.intent.operation !== 'SUBMIT') throw Error('Missing original SUBMIT');
              const pinTarget = async () => {
                const channel = await peer.reconnect(
                  scope,
                  readLocalCampaignConnection(p.db, scope).lastAuthenticatedEndpoint,
                  h.campaignId,
                );
                expect(await peer.recover(scope, submit)).toMatchObject({
                  outcome: 'ACK',
                  operation: 'DEVICE_REQUEST_RECOVER',
                  receipt: { commandId: submit.intent.commandId },
                });
                return channel;
              };
              const fetch = peer.fetchAdmission.bind(peer);
              const refusedChannel = await pinTarget();
              const beforeRefusal = events();
              const connectsBeforeRefusal = p.reconnectCount();
              const refusedAck = curtainAck(curtain);
              const foreignSeat = randomUUID();
              const readRefusal = vi
                .spyOn(peer, 'fetchAdmission')
                .mockImplementationOnce((root, _seat, mode) => fetch(root, foreignSeat, mode));
              const decode = admissionPeerCodec.decodeAdmissionPeerResponse;
              const signedRefusals: AdmissionPeerResponse[] = [];
              const replies = vi
                .spyOn(admissionPeerCodec, 'decodeAdmissionPeerResponse')
                .mockImplementation((...args) => {
                  const reply = decode(...args);
                  if (reply.operation === 'ADMISSION_LOBBY_BEGIN' && reply.outcome === 'REFUSED') {
                    // Lose the transport only after the real GM reply has been authenticated and decoded.
                    signedRefusals.push(reply);
                    refusedChannel.close();
                  }
                  return reply;
                });
              try {
                await receiver.send(refusedAck);
                const request = owned.application.requestOrNull!;
                expect(signedRefusals).toMatchObject([
                  {
                    operation: 'ADMISSION_LOBBY_BEGIN',
                    outcome: 'REFUSED',
                    code: 'FOREIGN_OWNER',
                    requestId: request.requestId,
                    technicalSessionId: request.technicalSessionId,
                    submitCommandId: request.submitCommandId,
                  },
                ]);
                expect(refusedChannel.closed).toBe(true);
                expect(peer.current(scope.networkScopeId)).toBeNull();
                expect(readRefusal.mock.calls).toEqual([[scope, seatId, 'HANDOFF_READ']]);
                expect(p.reconnectCount()).toBe(connectsBeforeRefusal);
                expect(receiver.messages).toMatchObject([
                  {
                    messageType: 'command.refusal',
                    commandId: refusedAck.commandId,
                    refusal: { code: 'GUARD_REJECTED' },
                  },
                ]);
                const visible = JSON.stringify(receiver.messages);
                expect(visible).not.toContain(copy.campaignCharacterId);
                expect(visible).not.toContain(source.campaignCharacterId);
                expect(receiver.connection).toMatchObject({
                  networkScopeId: null,
                  contextId: null,
                });
                expect(targetObservation()).toBeUndefined();
                expect(events()).toEqual(beforeRefusal);
              } finally {
                replies.mockRestore();
                readRefusal.mockRestore();
              }

              const pinned = await pinTarget();
              const connects = p.reconnectCount();
              let targetReads = 0;
              let cut = false;
              const reads = vi.spyOn(peer, 'fetchAdmission').mockImplementation((...args) => {
                const [root, seat] = args;
                if (seat !== seatId) return fetch(...args);
                targetReads++;
                if (cut) return fetch(...args);
                expect(root).toEqual(scope);
                expect(peer.current(root.networkScopeId)).toBe(pinned);
                // The real admission RPC starts before the channel loses its reply.
                const pending = fetch(...args);
                pinned.close();
                cut = true;
                return pending;
              });
              try {
                await receiver.send(ack);
                expect(cut).toBe(true);
                expect(pinned.closed).toBe(true);
              } finally {
                reads.mockRestore();
              }
              expect(receiver.messages).toMatchObject([
                { messageType: 'command.result', receipt: { commandId: ack.commandId } },
                {
                  messageType: 'projection.snapshot',
                  presentation: {
                    assignment: { correlationId: ack.commandId, reason: 'COMMAND_DESTINATION' },
                    base: { formId: 'PLY-001' },
                    layers: [{ formId: 'PLY-029', roleFilteredPayload: { seatId } }],
                  },
                },
              ]);
              const sheet = campaignPeaceProjectionValue(
                snapshot(ack.commandId, receiver.messages).presentation.base.roleFilteredPayload,
              );
              expect(targetReads).toBe(2);
              expect(p.reconnectCount()).toBe(connects + 1);
              expect(sheet).toMatchObject({
                campaignCharacterId: copy.campaignCharacterId,
                controllerSeat: seatId,
                networkScopeId: tabScope,
                sceneId,
              });
              expect(targetObservation()?.peaceOrNull?.sceneId).toBe(sceneId);
              expect(JSON.stringify(receiver.messages)).not.toContain(source.campaignCharacterId);
              for (const frames of [p.sent, child.messages]) {
                expect(frames.at(-1)).toMatchObject({
                  messageType: 'projection.snapshot',
                  presentation: { base: { formId: 'APP-003' }, layers: [] },
                });
                expect(JSON.stringify(frames)).not.toContain(copy.campaignCharacterId);
              }
              expect(events()).toEqual([
                ...previous,
                {
                  owner_device_id: scope.ownerDeviceId,
                  command_id: select.requestId,
                  kind: 'BEGIN',
                },
                { owner_device_id: scope.ownerDeviceId, command_id: ack.commandId, kind: 'ACK' },
              ]);
            }, 60000);
            return;
          }
          it('recovers the source peer during SELECT and reads the same-batch target only for ACK', async () => {
            const { source, target, scope, previous, select, snapshot } = await openChooser();
            const session = p.state().sessionOrNull;
            const scene = h.db.prepare('SELECT * FROM campaign_peace_scene').all();
            const peer = p.peerForTest;
            const check = peer.checkLobbyObservation.bind(peer);
            const attempts: string[] = [];
            const downloads = vi.spyOn(peer, 'fetchAdmission');
            const reads = vi
              .spyOn(peer, 'checkLobbyObservation')
              .mockImplementation(async (...args) => {
                const [root, seat, observation] = args;
                expect(root).toEqual(scope);
                expect(p.c.trusted()).toBe(true);
                if (attempts.length === 0) {
                  expect([source.controllerSeat, target.controllerSeat]).toContain(seat);
                  expect(events()).toEqual(previous);
                  const channel = peer.current(root.networkScopeId);
                  if (!channel) throw Error('Expected the pinned channel before the first read');
                  attempts.push(seat === source.controllerSeat ? 'closed source' : 'closed target');
                  channel.close();
                  return check(...args);
                }
                if (seat === target.controllerSeat) {
                  attempts.push('target');
                  // A receiver cannot acknowledge another seat's observation.
                  return check(root, source.controllerSeat, observation);
                }
                expect(seat).toBe(source.controllerSeat);
                expect(events()).toEqual(previous);
                const result = await check(...args);
                expect(result.outcome).toBe('UNCHANGED');
                expect(events()).toEqual(previous);
                attempts.push('confirmed');
                return result;
              });
            try {
              // Start the fault at the first read of a freshly pinned peer, after the setup folds.
              await peer.reconnect(
                scope,
                readLocalCampaignConnection(p.db, scope).lastAuthenticatedEndpoint,
                h.campaignId,
              );
              const connects = p.reconnectCount();
              await p.send(select);
              expect(p.sent, attempts.join(', ')).toMatchObject([
                { messageType: 'projection.snapshot' },
              ]);
              expect(attempts).toEqual(['closed source', 'confirmed']);
              expect(downloads.mock.calls.some(([, seat]) => seat === target.controllerSeat)).toBe(
                false,
              );
              expect(p.reconnectCount()).toBe(connects + 1);
              const curtain = snapshot(select.requestId);
              expect(p.sent).toEqual([curtain]);
              expect(curtain.presentation).toMatchObject({
                assignment: { correlationId: select.requestId, reason: 'FORM_ACTION' },
                base: { formId: 'APP-003', roleFilteredPayload: { ordinarySeatView: 'WAITING' } },
                layers: [
                  {
                    formId: 'PLY-030',
                    availableActionKeys: ['PLY-030::CTA::001'],
                    roleFilteredPayload: {
                      ordinarySeatView: 'CURTAIN',
                      sourceSeatIdOrNull: source.controllerSeat,
                      targetSeatId: target.controllerSeat,
                      pendingCommandOwner: null,
                    },
                  },
                ],
              });
              expect(child.messages).toMatchObject([
                {
                  messageType: 'projection.snapshot',
                  presentation: { base: { formId: 'APP-003' }, layers: [] },
                },
              ]);
              const assertPrivate = () => {
                const wire = JSON.stringify([...p.sent, ...child.messages]);
                for (const marker of [
                  source.campaignCharacterId,
                  target.campaignCharacterId,
                  'mechanicalSheet',
                  'PEACE_SNAPSHOT',
                ])
                  expect(wire).not.toContain(marker);
              };
              assertPrivate();
              const pending = events();
              expect(pending).toEqual([
                ...previous,
                {
                  owner_device_id: scope.ownerDeviceId,
                  command_id: select.requestId,
                  kind: 'BEGIN',
                },
              ]);
              const ack = curtainAck(curtain);
              await p.send(ack);
              expect(attempts).toEqual(['closed source', 'confirmed', 'target']);
              expect(p.sent).toMatchObject([
                {
                  messageType: 'command.refusal',
                  commandId: ack.commandId,
                  refusal: { code: 'GUARD_REJECTED' },
                },
              ]);
              expect(events()).toEqual(pending);
              assertPrivate();
              expect(p.scope()).toEqual(scope);
              expect(p.c.contextId).toBe(source.contextId);
              expect(p.state().sessionOrNull).toEqual(session);
              expect(h.db.prepare('SELECT * FROM campaign_peace_scene').all()).toEqual(scene);
            } finally {
              reads.mockRestore();
              downloads.mockRestore();
            }
          }, 60000);
          it('refuses an addressed ACK while the target root has a pending reconnect', async () => {
            const { source, target, scope, previous, select, snapshot } = await openChooser();
            await p.send(select);
            const peer = p.peerForTest;
            const channel =
              peer.current(scope.networkScopeId) ??
              (await peer.reconnect(
                scope,
                readLocalCampaignConnection(p.db, scope).lastAuthenticatedEndpoint,
                h.campaignId,
              ));
            channel.close();
            expect(peer.current(scope.networkScopeId)).toBeNull();
            const curtain = snapshot(select.requestId);
            expect(curtain.presentation.layers).toMatchObject([
              {
                formId: 'PLY-030',
                roleFilteredPayload: { targetSeatId: target.controllerSeat },
              },
            ]);
            const before = events();
            expect(before).toEqual([
              ...previous,
              { owner_device_id: scope.ownerDeviceId, command_id: select.requestId, kind: 'BEGIN' },
            ]);
            const addressed = localAdmissionStore.readLocalAdmissionPresentation(p.db, {
              ownerDeviceId: scope.ownerDeviceId,
              networkScopeId: target.networkScopeId,
            });
            expect(addressed?.admission.record.scope).toEqual(scope);
            expect(addressed?.admission.receiptOrNull?.decision).toBe('ACCEPT');
            const original = readLocalCampaignConnection(p.db, scope);
            const intent = {
              commandId: randomUUID(),
              canonicalOrigin: original.lastAuthenticatedEndpoint,
              expectedConnectionRevision: original.revision,
              disconnectCommandIdOrNull: null,
            };
            // Persist exactly the interrupted reconnect that normal connection recovery would deliver.
            prepareLocalCampaignReconnect(p.db, scope, intent, () => {
              expect(p.c.trusted()).toBe(true);
              expect(p.scope()).toEqual(scope);
            });
            const continuation = readLocalCampaignConnection(p.db, scope);
            expect(continuation.pendingOrNull).toEqual(intent);
            gm.runtime.close();
            const retry = vi.spyOn(peer, 'retryConnection');
            const playerBytes = p.db.serialize();
            const hostBytes = h.db.serialize();
            try {
              const ack = curtainAck(curtain);
              await p.send(ack);
              expect(retry).not.toHaveBeenCalled();
              expect(p.sent).toMatchObject([
                {
                  messageType: 'command.refusal',
                  commandId: ack.commandId,
                  refusal: { code: 'GUARD_REJECTED' },
                },
              ]);
              expect(p.c.contextId).toBe(source.contextId);
              expect(p.scope()).toEqual(scope);
              expect(events()).toEqual(before);
              expect(readLocalCampaignConnection(p.db, scope)).toEqual(continuation);
              expect(p.db.serialize().equals(playerBytes)).toBe(true);
              expect(h.db.serialize().equals(hostBytes)).toBe(true);
            } finally {
              retry.mockRestore();
            }
          }, 60000);
          it('refuses SELECT from the open roster after the GM revokes its technical session', async () => {
            const { scope, previous, select, source } = await openChooser();
            gm.c.executableReview = [
              ...(gm.c.executableReview ?? []),
              ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
            ];
            await gmNav('GM-001', 'GM-001::CTA::013');
            await gmNav('CMP-007', 'CMP-007::CTA::003');
            await gmNav('CMP-008', 'CMP-008::CTA::007');
            const command = campaignLifecycleGmRequest(
              lifecycleProjection(await gm.runtime.project(gm.c)),
              'NET-023::CTA::002',
              randomUUID(),
              {
                deviceId: scope.ownerDeviceId,
                selectedControllerSeatOrNull: null,
                reason: 'Session closed by the GM during seat selection',
              },
            );
            await gm.send(command);
            expect(gm.sent[0]).toMatchObject({
              messageType: 'command.result',
              receipt: { commandId: command.commandId },
            });
            expect(p.c.trusted()).toBe(true);
            await p.send(select);
            expect(p.sent).toMatchObject([
              {
                messageType: 'navigation.form-action.refusal',
                navigationRequestId: select.requestId,
                presentationUnchanged: true,
                refusal: { code: 'NAVIGATION_UNAVAILABLE' },
              },
            ]);
            expect(p.c.contextId).toBe(source.contextId);
            expect(events()).toEqual(previous);
            expect(child.messages).toEqual([]);
          }, 60000);
          return;
        }
        beforeEach(async () => {
          const blocked = campaignLobbyPlayerProjectionValue(payload());
          expect(blocked.lobby.selectedCopy.lifecycleState).toBe('PROPOSED');
          await child.send({
            messageType: 'navigation.form-action',
            protocolVersion: 2,
            navigationRequestId: randomUUID(),
            sourceFormId: 'NET-006',
            actionKey: 'NET-006::CTA::001',
            expectedProjectionRevision: blocked.projectionRevision,
          });
          expect(payload()['campaignStatus']).toBe('HOSTING');
          expect(payload()['startStatus']).toBe('STARTED');
          await child.send({
            messageType: 'navigation.form-action',
            protocolVersion: 2,
            navigationRequestId: randomUUID(),
            sourceFormId: 'NET-027',
            actionKey: 'NET-027::CTA::001',
            expectedProjectionRevision: Number(payload()['projectionRevision']),
          });
          expect(campaignLobbyPlayerProjectionValue(payload()).lobby.campaignStarted).toBe(true);
        }, 30000);
        beforeEach(async () => {
          const scene = campaignPeaceProjectionValue(p.payload()).sceneId;
          await p.restart();
          expect(campaignPeaceProjectionValue(p.payload()).sceneId).toBe(scene);
        }, 60000);
        it('keeps the blocked prepared tab in NET-006 while the original ACTIVE tab enters PEACE and both restore', async () => {
          child = await p.additionalOwnerView(tabScope);
          expect(campaignLobbyPlayerProjectionValue(payload()).lobby.campaignStarted).toBe(true);
          expect(
            campaignLobbyPlayerProjectionValue(payload()).lobby.selectedCopy.lifecycleState,
          ).toBe('PROPOSED');
          expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
        }, 30000);
      });
  };
  const registerReadyAndPeace = (
    register: (groups: { ready: () => void; peace: () => void }) => void,
  ) => {
    if (scenario === 'ACCEPT' || scenario === 'ACCEPT_WITH_BLOCKERS')
      describe('#173 authenticated Ready and first PEACE destination', () => {
        beforeEach(async () => {
          const owner = p.payload();
          await p.send({
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
            expectedRevisions: vector(p.state()),
            payload: {
              contextId: p.c.contextId!,
              networkScopeId: p.scope().networkScopeId,
              campaignId: h.campaignId,
              requestId,
              admissionBatchId: owner['admissionBatchId']!,
              proposalRevision: owner['proposalRevision']!,
              proposalChecksum: owner['proposalChecksum']!,
              expectedCampaignRevision: owner['campaignRevisionOrNull']!,
              decision: 'ACCEPT',
            },
          });
          expect(p.sent[0]?.messageType).toBe('command.result');
          campaignLobbyPlayerProjectionValue(p.payload());
        }, 30000);
        const ready = async (value: boolean) => {
          const owner = campaignLobbyPlayerProjectionValue(p.payload());
          const request = {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
            expectedRevisions: vector(p.state()),
            payload: {
              campaignId: h.campaignId,
              expectedLobbySnapshotRevision: owner.lobby.lobbySnapshotRevision,
              ready: value,
            },
          } as const;
          await p.send(request);
          return request;
        };
        if (scenario === 'ACCEPT_WITH_BLOCKERS') {
          it('resumes the admitted lobby after the old socket closes during peer reconnect', async () => {
            const scope = p.scope();
            const receipt = readLocalAdmission(p.db, scope, requestId)!.receiptOrNull!;
            expect(receipt.decision).toBe('ACCEPT');
            const copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
            const previous = campaignLobbyPlayerProjectionValue(p.payload());
            expect(previous.lobby.selectedCopy.lifecycleState).toBe('PROPOSED');
            const resume = {
              messageType: 'network.local-context.resume',
              protocolVersion: 3,
              networkScopeId: scope.networkScopeId,
              reconnectRequestId: randomUUID(),
              knownRevisions: vector(p.state()),
              supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
              unacknowledgedCommandIds: [],
            } as const;
            p.reopenShell(null);
            const runtime = p.runtimeForTest;
            function openSocket() {
              let closed = false;
              const c: LocalNetworkConnection = {
                ...p.c,
                trusted: () => !closed && p.c.trusted(),
                transportClosed: () => closed,
              };
              const shell = {
                ...p.shell,
                // The production /state shell reads revisions through the bound network connection.
                get revisions() {
                  return c.networkScopeId === null ? zero : runtime.currentVector(c);
                },
              };
              const sent: LocalNetworkHostMessage[] = [];
              return {
                c,
                sent,
                send: (message: LocalNetworkClientMessage) =>
                  runtime.handle(message, c, shell, (value) => sent.push(value)),
                close() {
                  closed = true;
                  runtime.disconnect(c);
                },
              };
            }
            const old = openSocket();
            const barrier = holdNextPeerReconnect(p.peerForTest);
            try {
              const pending = old.send(resume);
              await Promise.race([
                barrier.reached,
                pending.then(() => {
                  throw Error('Old resume completed before reconnect');
                }),
              ]);
              expect(old.c.networkScopeId).toBe(scope.networkScopeId);
              old.close();
              const current = openSocket();
              const nextId = randomUUID();
              const next = current.send({ ...resume, reconnectRequestId: nextId });
              barrier.release();
              const settled = await Promise.allSettled([pending, next]);
              // A rejected handler goes to the host's onFrameError. A closed transport has no recipient.
              expect(settled).toEqual([
                { status: 'fulfilled', value: true },
                { status: 'fulfilled', value: true },
              ]);
              expect(old.sent).toEqual([]);
              expect(current.sent.map((message) => message.messageType)).toEqual([
                'session.reconnect.capabilities',
                'projection.snapshot',
              ]);
              expect(current.sent[1]).toMatchObject({
                projectionRole: 'player',
                presentation: {
                  assignment: { reason: 'RECONNECT', correlationId: nextId },
                  base: {
                    formId: 'NET-006',
                    roleFilteredPayload: { projectionVariant: 'LOBBY_SNAPSHOT' },
                  },
                },
              });
              const snapshot = current.sent[1];
              if (snapshot?.messageType !== 'projection.snapshot' || snapshot.protocolVersion !== 2)
                throw Error('Missing resumed owner projection');
              const restored = campaignLobbyPlayerProjectionValue(
                snapshot.presentation.base.roleFilteredPayload,
              );
              expect(restored.lobby.ownCopies).toEqual(previous.lobby.ownCopies);
              expect(readLocalAdmission(p.db, scope, requestId)!.receiptOrNull).toEqual(receipt);
              expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(copies);
              expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
              await current.send({
                ...resume,
                reconnectRequestId: randomUUID(),
                networkScopeId: randomUUID(),
              });
              expect(current.sent.at(-1)).toMatchObject({
                messageType: 'protocol.refusal',
                refusal: { code: 'UNRECOGNIZED', path: '$.networkContext' },
              });
            } finally {
              barrier.restore();
            }
          }, 30000);
          it('keeps blocked PROPOSED copies visible and refuses Ready without host writes', async () => {
            const owner = campaignLobbyPlayerProjectionValue(p.payload());
            expect(owner.lobby.includedCampaignCharacterIds).toEqual([]);
            expect(owner.lobby.ownCopies[0]?.blockers.length).toBeGreaterThan(0);
            const before = h.db.serialize();
            await ready(true);
            expect(p.sent[0]?.messageType).toBe('command.refusal');
            expect(h.db.serialize().equals(before)).toBe(true);
          });
        }
        if (scenario === 'ACCEPT') {
          async function isolatedLobbyPeer() {
            // Direct protocol assertions must not race the runtime's serialized owner poll.
            // Recovery still uses the real authenticated channel and existing request binding.
            p.disconnect();
            const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
            cleaners.push(() => {
              peer.close();
              return Promise.resolve();
            });
            const root = p.scope(),
              request = p.state().requestOrNull!;
            await peer.reconnect(root, p.state().addressOrQrPayload, h.campaignId);
            const recovered = await peer.call(root, {
              schemaVersion: 1,
              operation: 'DEVICE_REQUEST_RECOVER',
              requestId: request.requestId,
              technicalSessionId: request.technicalSessionId,
              submitCommandId: request.submitCommandId,
            });
            expect(recovered.outcome).toBe('ACK');
            return peer;
          }
          const readyCases = () => {
            it('checks an unchanged complete lobby digest without SQL writes or a staged transfer', async () => {
              const observation = campaignLobbyPlayerProjectionValue(p.payload()).lobby;
              const peer = await isolatedLobbyPeer();
              const localBefore = p.db.serialize(),
                hostBefore = h.db.serialize();
              expect(
                await peer.checkLobbyObservation(p.scope(), p.state().tabId, observation),
              ).toEqual({ outcome: 'UNCHANGED' });
              expect(p.db.serialize().equals(localBefore)).toBe(true);
              expect(h.db.serialize().equals(hostBefore)).toBe(true);
              expect(h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
              expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(0);
            });
            describe('freshness after Ready changes only the lobby journal', () => {
              let observation: ReturnType<typeof campaignLobbyPlayerProjectionValue>['lobby'];
              beforeEach(async () => {
                observation = campaignLobbyPlayerProjectionValue(p.payload()).lobby;
                await ready(true);
                expect(p.sent[0]?.messageType).toBe('command.result');
              }, 30000);
              it('revokes a changed CHECK publication before any chunk when its channel closes', async () => {
                const peer = await isolatedLobbyPeer();
                const root = p.scope(),
                  request = p.state().requestOrNull!;
                const channel = peer.current(root.networkScopeId)!;
                const limits = {
                  maxPublicationBytes: config.transfer.maxSubmitBodyBytes,
                  maxChunkBytes: config.transfer.maxChunkBytes,
                };
                const query = {
                  schemaVersion: 1 as const,
                  operation: 'CAMPAIGN_LOBBY_CHECK' as const,
                  requestId: request.requestId,
                  technicalSessionId: request.technicalSessionId,
                  submitCommandId: request.submitCommandId,
                  admittedTabId: p.state().tabId,
                  knownObservationSha256: postSaveSha256(canonicalPostSaveJson(observation)),
                };
                const changed = decodeCampaignLobbyCheckResponse(
                  await channel.call(encodeCampaignLobbyCheckCommand(query)),
                  limits,
                );
                expect(changed.outcome).toBe('CHANGED');
                if (changed.outcome !== 'CHANGED')
                  throw Error('Expected changed CHECK publication');
                expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(1);
                expect(h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
                const copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
                channel.close();
                await peer.reconnect(
                  root,
                  parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin,
                  h.campaignId,
                );
                const replacement = peer.current(root.networkScopeId)!;
                expect(replacement).not.toBe(channel);
                const reply = decodeAdmissionPeerResponse(
                  await replacement.call(
                    encodeAdmissionPeerCommand({
                      schemaVersion: 1,
                      operation: 'ADMISSION_PUBLICATION_CHUNK',
                      requestId: query.requestId,
                      technicalSessionId: query.technicalSessionId,
                      submitCommandId: query.submitCommandId,
                      transferId: changed.manifest.transferId,
                      publicationChecksum: changed.manifest.publicationChecksum,
                      chunkIndex: 0,
                    }),
                  ),
                  limits,
                );
                expect(reply).toMatchObject({ outcome: 'REFUSED', code: 'TRANSFER_UNAVAILABLE' });
                expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(0);
                expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(copies);
                expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
              });
              it('detects the complete changed observation and rejects a foreign admitted tab', async () => {
                const updated = campaignLobbyPlayerProjectionValue(p.payload()).lobby;
                expect(updated.campaignRevision).toBe(observation.campaignRevision);
                expect(updated.lobbySnapshotRevision).toBe(observation.lobbySnapshotRevision);
                const peer = await isolatedLobbyPeer();
                const request = p.state().requestOrNull!,
                  root = p.scope();
                const query = {
                  schemaVersion: 1 as const,
                  operation: 'CAMPAIGN_LOBBY_CHECK' as const,
                  requestId: request.requestId,
                  technicalSessionId: request.technicalSessionId,
                  submitCommandId: request.submitCommandId,
                  admittedTabId: p.state().tabId,
                  knownObservationSha256: postSaveSha256(canonicalPostSaveJson(observation)),
                };
                const channel = peer.current(root.networkScopeId)!;
                const limits = {
                  maxPublicationBytes: config.transfer.maxSubmitBodyBytes,
                  maxChunkBytes: config.transfer.maxChunkBytes,
                };
                const changed = decodeCampaignLobbyCheckResponse(
                  await channel.call(encodeCampaignLobbyCheckCommand(query)),
                  limits,
                );
                expect(changed).toMatchObject({
                  outcome: 'CHANGED',
                  observationSha256: postSaveSha256(canonicalPostSaveJson(updated)),
                });
                const refused = decodeCampaignLobbyCheckResponse(
                  await channel.call(
                    encodeCampaignLobbyCheckCommand({ ...query, admittedTabId: randomUUID() }),
                  ),
                  limits,
                );
                expect(refused).toMatchObject({ outcome: 'REFUSED' });
                if (changed.outcome !== 'CHANGED') throw Error('Expected changed lobby manifest');
                expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(1);
                expect(h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
                const parts: Buffer[] = [];
                for (let index = 0; index < changed.manifest.chunkCount; index++) {
                  const chunk = decodeAdmissionPeerResponse(
                    await channel.call(
                      encodeAdmissionPeerCommand({
                        schemaVersion: 1,
                        operation: 'ADMISSION_PUBLICATION_CHUNK',
                        requestId: query.requestId,
                        technicalSessionId: query.technicalSessionId,
                        submitCommandId: query.submitCommandId,
                        transferId: changed.manifest.transferId,
                        publicationChecksum: changed.manifest.publicationChecksum,
                        chunkIndex: index,
                      }),
                    ),
                    limits,
                  );
                  expect(chunk.outcome).toBe('CHUNK');
                  if (chunk.outcome !== 'CHUNK') throw Error('Expected immutable lobby chunk');
                  parts.push(Buffer.from(chunk.bytesBase64, 'base64'));
                }
                const bytes = Buffer.concat(parts);
                expect(postSaveSha256(bytes)).toBe(changed.observationSha256);
                expect(JSON.parse(bytes.toString('utf8'))).toEqual(updated);
                expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(0);
                await expect(
                  peer.checkLobbyObservation(root, p.state().tabId, observation),
                ).rejects.toThrow();
              });
            });
            it('keeps unsent Ready pending after veto, reopen and an absent host receipt', async () => {
              const root = p.scope();
              p.holdReadyDelivery();
              const command = await ready(true);
              const pending = () =>
                localAdmissionStore.localLobbyState(readLocalAdmission(p.db, root, requestId)!)
                  .pendingOrNull;
              const retained = pending();
              expect(retained?.request.commandId).toBe(command.commandId);
              expect(fenceReplicaFailure(p.db, h.campaignId)).toBe(true);
              const before = h.db.prepare('SELECT * FROM campaign_lobby_event').all();
              const responses = vi.spyOn(admissionPeerCodec, 'decodeAdmissionPeerResponse');
              try {
                p.releaseOwnerRecovery();
                await p.restart([command.commandId]);
                await expect
                  .poll(
                    () =>
                      responses.mock.results.some(
                        (result) =>
                          result.type === 'return' &&
                          result.value.operation === 'ADMISSION_LOBBY_READY_RECOVER' &&
                          result.value.outcome === 'REFUSED',
                      ),
                    { timeout: 10000 },
                  )
                  .toBe(true);
                expect(pending()).toEqual(retained);
                expect(h.db.prepare('SELECT * FROM campaign_lobby_event').all()).toEqual(before);
                expect(
                  p.sent.some(
                    (m) =>
                      m.messageType === 'command.replay' &&
                      m.receipt.commandId === command.commandId,
                  ),
                ).toBe(false);
              } finally {
                responses.mockRestore();
              }
            }, 30000);
            it('checks only the exact committed Ready receipt after a local veto', async () => {
              p.loseNextReadyResponse(true);
              const command = await ready(true);
              expect(p.payload()['pendingCommandIdOrNull']).toBe(command.commandId);
              const peer = await isolatedLobbyPeer();
              const root = p.scope(),
                admittedTabId = p.state().tabId;
              const admission = readLocalAdmission(p.db, root, requestId)!;
              const pending = localAdmissionStore.localLobbyState(admission).pendingOrNull;
              if (!pending) throw Error('Missing Ready intent');
              const channel = peer.current(root.networkScopeId)!;
              const recorded = h.db.serialize();
              fenceReplicaFailure(p.db, h.campaignId);
              const send = vi.spyOn(WebSocket.prototype, 'send');
              try {
                for (const changed of [
                  { ...pending.request, ready: !pending.request.ready },
                  { ...pending.request, commandId: randomUUID() },
                ]) {
                  const { response } = await peer.deliverLobbyReady(
                    root,
                    requestId,
                    admittedTabId,
                    changed,
                  );
                  expect(response).toMatchObject({
                    operation: 'ADMISSION_LOBBY_READY_RECOVER',
                    outcome: 'REFUSED',
                  });
                }
                const { response } = await peer.deliverLobbyReady(
                  root,
                  requestId,
                  admittedTabId,
                  pending.request,
                );
                expect(response).toMatchObject({
                  operation: 'ADMISSION_LOBBY_READY_RECOVER',
                  outcome: 'DECIDED',
                });
                if (response.outcome !== 'DECIDED') throw Error('Missing Ready receipt');
                expect(JSON.parse(response.receiptCanonicalJson)).toMatchObject({
                  commandId: command.commandId,
                  ready: true,
                });
                expect(
                  send.mock.calls.filter(
                    ([body]) =>
                      replicaFields.text(body).includes('ADMISSION_LOBBY_READY_RECOVER') &&
                      replicaFields.text(body).includes('network.peer.rpc.request'),
                  ),
                ).toHaveLength(3);
                expect(
                  send.mock.calls.some(
                    ([body]) =>
                      replicaFields.text(body).includes('UI-CMD-CAMPAIGN-READY-SET') &&
                      replicaFields.text(body).includes('network.peer.rpc.request'),
                  ),
                ).toBe(false);
                expect(channel.closed).toBe(false);
                expect(h.db.serialize().equals(recorded)).toBe(true);
              } finally {
                send.mockRestore();
              }
            });
            it.each(['lost ACK', 'lost observation', 'lost ACK before local veto'] as const)(
              'recovers %s through the background channel without manual reconnect',
              async (fault) => {
                if (fault !== 'lost observation') p.loseNextReadyResponse(true);
                else p.loseNextLobbyObservation();
                const command = await ready(true);
                expect(
                  p.sent.some(
                    (m) =>
                      m.messageType === 'command.result' || m.messageType === 'command.refusal',
                  ),
                ).toBe(false);
                expect(p.payload()['pendingCommandIdOrNull']).toBe(command.commandId);
                expect(campaignLobbyPlayerProjectionValue(p.payload()).lobby.ready).toBe(false);
                const passive = fault === 'lost ACK' ? await p.additionalOwnerView() : null;
                if (passive !== null)
                  expect(passive.messages.at(-1)).toMatchObject({
                    presentation: {
                      base: { roleFilteredPayload: { pendingCommandIdOrNull: command.commandId } },
                    },
                  });
                const reopened = openPersistenceDatabase(p.path);
                try {
                  const application = readLocalNetworkApplication(reopened, p.scope());
                  expect(application.pendingCommandIdOrNull).toBeNull();
                  const admission = readLocalAdmission(reopened, p.scope(), requestId)!;
                  expect(
                    localAdmissionStore.localLobbyPendingCommandId(admission, application.tabId),
                  ).toBe(command.commandId);
                  expect(
                    hostLocalCampaignOperationsSettled(
                      reopened,
                      p.scope().ownerDeviceId,
                      h.campaignId,
                    ),
                  ).toBe(false);
                } finally {
                  reopened.close();
                }
                if (fault === 'lost ACK before local veto') fenceReplicaFailure(p.db, h.campaignId);
                p.releaseOwnerRecovery();
                await expect
                  .poll(
                    () =>
                      p.sent.some(
                        (m) =>
                          m.messageType === 'command.replay' &&
                          m.receipt.commandId === command.commandId,
                      ),
                    { timeout: 10000 },
                  )
                  .toBe(true);
                const receipt = p.sent.find((m) => m.messageType === 'command.replay');
                if (passive !== null)
                  await expect
                    .poll(
                      () => {
                        const latest = passive.messages.findLast(
                          (m) => m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
                        );
                        return latest?.messageType === 'projection.snapshot' &&
                          latest.protocolVersion === 2
                          ? latest.presentation.base.roleFilteredPayload['pendingCommandIdOrNull']
                          : undefined;
                      },
                      { timeout: 10000 },
                    )
                    .toBeNull();
                expect(
                  passive?.messages.some((m) =>
                    ['command.result', 'command.replay', 'command.refusal'].includes(m.messageType),
                  ) ?? false,
                ).toBe(false);
                expect(campaignLobbyPlayerProjectionValue(p.payload()).lobby.ready).toBe(true);
                expect(p.payload()['pendingCommandIdOrNull']).toBeNull();
                expect(
                  hostLocalCampaignOperationsSettled(p.db, p.scope().ownerDeviceId, h.campaignId),
                ).toBe(true);
                await p.send(command);
                expect(p.sent[0]).toEqual(receipt);
                expect(
                  h.db
                    .prepare("SELECT count(*) AS n FROM campaign_lobby_event WHERE kind='READY'")
                    .get(),
                ).toEqual({ n: 1 });
              },
              30000,
            );
            it('fences the Ready destination when browser trust is revoked during delivery', async () => {
              p.afterNextReadyResponse(() => p.revoke());
              await ready(true);
              expect(
                p.sent.some(
                  (m) =>
                    m.messageType === 'projection.snapshot' ||
                    m.messageType === 'command.result' ||
                    m.messageType === 'command.replay',
                ),
              ).toBe(false);
              expect(
                h.db
                  .prepare("SELECT count(*) AS n FROM campaign_lobby_event WHERE kind='READY'")
                  .get(),
              ).toEqual({ n: 1 });
              expect(
                readLocalAdmission(p.db, p.scope(), requestId)!.events.some(
                  (e) => e.payload.kind === 'READY_INTENT',
                ),
              ).toBe(true);
              expect(
                readLocalAdmission(p.db, p.scope(), requestId)!.events.some(
                  (e) => e.payload.kind === 'READY_ACK',
                ),
              ).toBe(false);
            }, 30000);
            it('cancels a confirmed Ready through the authenticated channel', async () => {
              await ready(true);
              expect(p.sent[0]?.messageType).toBe('command.result');
              expect(campaignLobbyPlayerProjectionValue(p.payload()).lobby.ready).toBe(true);
              const unready = await ready(false),
                original = p.sent[0];
              expect(original?.messageType).toBe('command.result');
              expect(campaignLobbyPlayerProjectionValue(p.payload()).lobby.ready).toBe(false);
              p.goOffline();
              await p.send(unready);
              expect(p.sent[0]).toEqual({
                ...original,
                messageType: 'command.replay',
                lifecycleState: 'IDEMPOTENT_REPLAY',
              });
              expect(campaignLobbyPlayerProjectionValue(p.payload()).lobby.ready).toBe(false);
              expect(p.payload()['pendingCommandIdOrNull']).toBeNull();
              expect(p.payload()['technicalSessionAvailable']).toBe(false);
            }, 30000);
          };
          const confirmedTimeCases = () => {
            describe('confirmed initial time', () => {
              let source: ReturnType<
                typeof campaignLobbyPlayerProjectionValue
              >['lobby']['selectedCopy'];
              beforeEach(async () => {
                gm.c.executableReview = [
                  ...(gm.c.executableReview ?? []),
                  'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
                  'UI-CMD-CAMPAIGN-START',
                ];
                // These are separate UI actions. Direct handler awaits can otherwise
                // starve the real peer's polling timers across the whole setup sequence.
                await gmNav('NET-021', 'NET-021::CTA::001');
                await nextEventLoopTurn();
                await gmNav('NET-017', 'NET-017::CTA::009');
                await nextEventLoopTurn();
                await gmNav('CMP-006', 'CMP-006::CTA::001');
                await nextEventLoopTurn();
                await gmNav('CMP-007', 'CMP-007::CTA::001');
                await nextEventLoopTurn();
                const view = await gm.runtime.project(gm.c);
                await gm.send({
                  messageType: 'command.request',
                  protocolVersion: 1,
                  commandKind: 'workflow-command',
                  role: 'gm',
                  commandId: randomUUID(),
                  workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
                  expectedRevisions: view.revisions,
                  payload: {
                    campaignId: h.campaignId,
                    expectedLobbySnapshotRevision:
                      view.base.roleFilteredPayload['lobbySnapshotRevision']!,
                    dayNumber: 2,
                    hour: 21,
                    minute: 7,
                  },
                });
                expect(gm.sent[0]?.messageType).toBe('command.result');
                await expect
                  .poll(
                    () =>
                      campaignLobbyPlayerProjectionValue(p.payload()).lobby
                        .initialCampaignTimeOrNull?.campaignTimestamp,
                    { timeout: 30000 },
                  )
                  .toBe(2707);

                source = campaignLobbyPlayerProjectionValue(p.payload()).lobby.selectedCopy;
              }, 60000);
              beforeEach(async () => {
                await ready(true);
                expect(p.sent[0]?.messageType).toBe('command.result');
              }, 30000);
              describe('immutable outgoing downloads across lifecycle mutations', () => {
                let channel: Awaited<ReturnType<typeof h.connect>>;
                let manifest: Extract<AdmissionPeerResponse, { outcome: 'MANIFEST' }>;
                let observation: ReturnType<typeof campaignLobbyPlayerProjectionValue>['lobby'];
                let binding: {
                  requestId: string;
                  technicalSessionId: string;
                  submitCommandId: string;
                };
                const rpc = async (command: Parameters<typeof encodeAdmissionPeerCommand>[0]) =>
                  decodeAdmissionPeerResponse(
                    await channel.call(encodeAdmissionPeerCommand(command)),
                    {
                      maxPublicationBytes: config.transfer.maxSubmitBodyBytes,
                      maxChunkBytes: config.transfer.maxChunkBytes,
                    },
                  );
                // The real browser polls while GM works; keep this raw test client alive too.
                const observeStatus = async () => {
                  const response = decodeCampaignConnectionPeerResponse(
                    await channel.call(
                      encodeCampaignConnectionPeerCommand({
                        schemaVersion: 1,
                        operation: 'CAMPAIGN_CONNECTION_READ',
                      }),
                    ),
                  );
                  expect(response.outcome).toBe('STATUS');
                };
                const beginDownload = async () => {
                  const response = await rpc({
                    schemaVersion: 1,
                    operation: 'ADMISSION_LOBBY_BEGIN',
                    ...binding,
                    admittedTabId: p.state().tabId,
                  });
                  expect(response.outcome, JSON.stringify(response)).toBe('MANIFEST');
                  if (response.outcome !== 'MANIFEST') throw Error('Expected own snapshot');
                  return response;
                };
                const download = async (saved: typeof manifest) => {
                  const chunks: Buffer[] = [];
                  for (let chunkIndex = 0; chunkIndex < saved.chunkCount; chunkIndex++) {
                    const response = await rpc({
                      schemaVersion: 1,
                      operation: 'ADMISSION_PUBLICATION_CHUNK',
                      ...binding,
                      transferId: saved.transferId,
                      publicationChecksum: saved.publicationChecksum,
                      chunkIndex,
                    });
                    if (response.outcome !== 'CHUNK') throw Error(JSON.stringify(response));
                    chunks.push(Buffer.from(response.bytesBase64, 'base64'));
                  }
                  const bytes = Buffer.concat(chunks);
                  expect(bytes.length).toBe(saved.byteLength);
                  expect(postSaveSha256(bytes)).toBe(saved.bodySha256);
                  return bytes.toString('utf8');
                };
                beforeEach(async () => {
                  observation = campaignLobbyPlayerProjectionValue(p.payload()).lobby;
                  const request = p.state().requestOrNull!;
                  binding = {
                    requestId: request.requestId,
                    technicalSessionId: request.technicalSessionId,
                    submitCommandId: request.submitCommandId,
                  };
                  p.disconnect();
                  channel = await h.connect(loadNetworkInstallation(p.db));
                  const recovered = decodeDeviceAdmissionPeerResponse(
                    await channel.call(
                      encodeDeviceAdmissionPeerCommand(
                        {
                          schemaVersion: 1,
                          operation: 'DEVICE_REQUEST_RECOVER',
                          ...binding,
                        },
                        {
                          maxSubmitBodyBytes: config.transfer.maxSubmitBodyBytes,
                          maxWitnessBytes: config.transfer.maxWitnessBytes,
                          maxChunkBytes: config.transfer.maxChunkBytes,
                        },
                      ),
                    ),
                  );
                  expect(recovered.outcome).toBe('ACK');
                  manifest = await beginDownload();
                  expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(1);
                  expect(h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
                }, 30000);
                beforeEach(async () => {
                  const view = await gm.runtime.project(gm.c);
                  await gm.send({
                    messageType: 'command.request',
                    protocolVersion: 1,
                    commandKind: 'workflow-command',
                    role: 'gm',
                    commandId: randomUUID(),
                    workflowCommandId: 'UI-CMD-CAMPAIGN-START',
                    expectedRevisions: view.revisions,
                    payload: {
                      campaignId: h.campaignId,
                      expectedLobbySnapshotRevision:
                        view.base.roleFilteredPayload['lobbySnapshotRevision']!,
                      expectedReadinessRevision:
                        view.base.roleFilteredPayload['readinessRevision']!,
                    },
                  });
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  await observeStatus();
                  gm.c.executableReview = [
                    ...(gm.c.executableReview ?? []),
                    ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
                  ];
                  await gmNav('GM-001', 'GM-001::CTA::013');
                  await observeStatus();
                  await gmNav('CMP-007', 'CMP-007::CTA::003');
                  await observeStatus();
                  expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(1);
                }, 30000);
                it('starts and pauses while retaining old snapshot bytes and publishes a newer current snapshot', async () => {
                  await gmNav('CMP-008', 'CMP-008::CTA::004');
                  await observeStatus();
                  const current = lifecycleProjection(await gm.runtime.project(gm.c));
                  expect(current.safeBoundary).toBe(true);
                  await gm.send(
                    campaignLifecycleGmRequest(current, 'CMP-016::CTA::002', randomUUID(), {
                      reason: 'Пауза во время скачивания',
                    }),
                  );
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  await observeStatus();
                  expect(await download(manifest)).toBe(canonicalPostSaveJson(observation));
                  expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(0);
                  const fresh = await beginDownload();
                  expect(fresh.campaignRevision).toBeGreaterThan(manifest.campaignRevision);
                  expect(fresh.bodySha256).not.toBe(manifest.bodySha256);
                  expect(JSON.parse(await download(fresh))).toMatchObject({
                    campaignStarted: true,
                    campaignRevision: fresh.campaignRevision,
                  });
                });
                it('disconnects an unfinished outgoing download, retains copies and bindings, and fences the old channel', async () => {
                  await gmNav('CMP-008', 'CMP-008::CTA::007');
                  const copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
                  const accepted = h.db
                    .prepare('SELECT * FROM campaign_admission_player_decision')
                    .all();
                  const current = lifecycleProjection(await gm.runtime.project(gm.c));
                  await gm.send(
                    campaignLifecycleGmRequest(current, 'NET-023::CTA::002', randomUUID(), {
                      deviceId: loadNetworkInstallation(p.db).ownerDeviceId,
                      selectedControllerSeatOrNull: null,
                      reason: 'Отключение во время скачивания',
                    }),
                  );
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  await expect.poll(() => channel.closed).toBe(true);
                  expect(h.runtime.trackedTransferCount(h.campaignId)).toBe(0);
                  expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
                    copies,
                  );
                  expect(
                    h.db.prepare('SELECT * FROM campaign_admission_player_decision').all(),
                  ).toEqual(accepted);
                  await expect(download(manifest)).rejects.toThrow();
                  channel = await h.connect(loadNetworkInstallation(p.db));
                  await expect(beginDownload()).rejects.toThrow();
                });
              });
              describe('late pending request after Start', () => {
                let waiting: Awaited<ReturnType<typeof client>>;
                beforeEach(async () => {
                  waiting = await client(true);
                }, 30000);
                beforeEach(async () => {
                  await waiting.nav('APP-002::CTA::003', 'APP-002');
                  await waiting.nav('NET-001::CTA::001');
                  await waiting.replace('ADDRESS', {
                    addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
                  });
                }, 30000);
                beforeEach(async () => {
                  await waiting.command('UI-CMD-CONNECTION-OPEN', {
                    attemptId: waiting.state().plannedAttemptIdOrNull,
                    addressOrQrPayload: waiting.state().addressOrQrPayload,
                    selectedCampaignIdOrNull: null,
                  });
                }, 30000);
                beforeEach(async () => {
                  await submitConnectedPlayer(waiting, h);
                  expect(waiting.payload()['requestStatus']).toBe('PENDING');
                }, 30000);
                it('cancels over the existing session and publishes current HOSTING without fresh admission controls', async () => {
                  const view = await gm.runtime.project(gm.c);
                  await gm.send({
                    messageType: 'command.request',
                    protocolVersion: 1,
                    commandKind: 'workflow-command',
                    role: 'gm',
                    commandId: randomUUID(),
                    workflowCommandId: 'UI-CMD-CAMPAIGN-START',
                    expectedRevisions: view.revisions,
                    payload: {
                      campaignId: h.campaignId,
                      expectedLobbySnapshotRevision:
                        view.base.roleFilteredPayload['lobbySnapshotRevision']!,
                      expectedReadinessRevision:
                        view.base.roleFilteredPayload['readinessRevision']!,
                    },
                  });
                  expect(gm.sent[0]?.messageType).toBe('command.result');
                  await waiting.replace('CANCEL_REASON', { cancelReason: 'Withdraw after Start' });
                  const request = waiting.state().requestOrNull!;
                  const command = await waiting.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
                    requestId: request.requestId,
                    technicalSessionId: request.technicalSessionId,
                    requestRevision: request.requestRevision,
                    reason: 'Withdraw after Start',
                  });
                  expect(waiting.sent[0]?.messageType).toBe('command.result');
                  const receipt = waiting.sent[0];
                  expect(waiting.payload()['campaignStatus']).toBe('HOSTING');
                  const destination = waiting.sent.findLast(
                    (m) => m.messageType === 'projection.snapshot',
                  );
                  const closedSelection = {
                    presentation: { base: { formId: 'NET-003', availableActionKeys: [] } },
                  };
                  expect(destination).toMatchObject(closedSelection);
                  await waiting.restart([command.commandId]);
                  expect(waiting.sent[0]).toEqual({
                    ...receipt,
                    messageType: 'command.replay',
                    lifecycleState: 'IDEMPOTENT_REPLAY',
                  });
                  expect(waiting.payload()['campaignStatus']).toBe('HOSTING');
                  expect(
                    waiting.sent.findLast((m) => m.messageType === 'projection.snapshot'),
                  ).toMatchObject(closedSelection);
                  expect(
                    h.db.prepare('SELECT count(*) AS n FROM campaign_peace_scene').get(),
                  ).toEqual({ n: 1 });
                }, 30000);
              });
              describe('#174 real started campaign', () => {
                beforeEach(async () => {
                  const view = await gm.runtime.project(gm.c);
                  await gm.send({
                    messageType: 'command.request',
                    protocolVersion: 1,
                    commandKind: 'workflow-command',
                    role: 'gm',
                    commandId: randomUUID(),
                    workflowCommandId: 'UI-CMD-CAMPAIGN-START',
                    expectedRevisions: view.revisions,
                    payload: {
                      campaignId: h.campaignId,
                      expectedLobbySnapshotRevision:
                        view.base.roleFilteredPayload['lobbySnapshotRevision']!,
                      expectedReadinessRevision:
                        view.base.roleFilteredPayload['readinessRevision']!,
                    },
                  });
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  gm.c.executableReview = [
                    ...(gm.c.executableReview ?? []),
                    ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
                  ];
                  await gmNav('GM-001', 'GM-001::CTA::013');
                  await gmNav('CMP-007', 'CMP-007::CTA::003');
                  await gmNav('CMP-008', 'CMP-008::CTA::004');
                });
                describe('confirmed disconnect in PEACE', () => {
                  const watch = (): CampaignPeerControlV3Message => ({
                    messageType: 'network.peer-control',
                    protocolVersion: 3,
                    requestId: randomUUID(),
                    contextId: p.c.contextId!,
                    networkScopeId: p.scope().networkScopeId,
                    expectedRevisions: vector(p.state()),
                    operation: 'WATCH',
                    expectedConnectionRevision: null,
                    commandIdOrNull: null,
                    endpointOrNull: null,
                  });
                  beforeEach(async () => {
                    let peaceArrived!: () => void, disconnected!: () => void;
                    const peace = new Promise<void>((resolve) => {
                      peaceArrived = resolve;
                    });
                    const closed = new Promise<void>((resolve) => {
                      disconnected = resolve;
                    });
                    const push = p.sent.push.bind(p.sent);
                    const publication = vi
                      .spyOn(p.sent, 'push')
                      .mockImplementation((...messages) => {
                        const size = push(...messages);
                        if (
                          messages.some(
                            (message) =>
                              message.messageType === 'projection.snapshot' &&
                              message.protocolVersion === 2 &&
                              message.presentation.base.roleFilteredPayload['projectionVariant'] ===
                                'PEACE_SNAPSHOT',
                          )
                        )
                          peaceArrived();
                        if (
                          messages.some(
                            (message) =>
                              message.messageType === 'network.peer-state' &&
                              message.connectionState === 'DISCONNECTED' &&
                              message.statusOrNull?.disconnectOrNull?.retryReceiptOrNull === null,
                          )
                        )
                          disconnected();
                        return size;
                      });
                    try {
                      // Observe the real publication under the existing hook deadline.
                      if (p.payload()['projectionVariant'] !== 'PEACE_SNAPSHOT') await peace;

                      await p.send(watch());

                      await gmNav('CMP-016', 'CMP-016::CTA::004');
                      await gmNav('CMP-008', 'CMP-008::CTA::007');
                      await gm.send(
                        campaignLifecycleGmRequest(
                          lifecycleProjection(await gm.runtime.project(gm.c)),
                          'NET-023::CTA::002',
                          randomUUID(),
                          {
                            deviceId: p.scope().ownerDeviceId,
                            selectedControllerSeatOrNull: null,
                            reason: 'Только подтверждённый лист до повтора',
                          },
                        ),
                      );
                      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });

                      await closed;
                    } finally {
                      publication.mockRestore();
                    }
                  }, 60000);
                  it('keeps PEACE content unchanged and polls status without gated lobby downloads', async () => {
                    const peer = p.peerForTest,
                      read = peer.readConnection.bind(peer);
                    const admission = readLocalAdmission(p.db, p.scope(), requestId),
                      copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
                    let observed!: () => void;
                    const nextStatus = new Promise<void>((resolve) => {
                      observed = resolve;
                    });
                    const reads = vi
                      .spyOn(peer, 'readConnection')
                      .mockImplementation(async (...args) => {
                        const status = await read(...args);
                        if (status.disconnectOrNull?.retryReceiptOrNull === null) observed();
                        return status;
                      });
                    const checks = vi.spyOn(peer, 'checkLobbyObservation'),
                      downloads = vi.spyOn(peer, 'fetchAdmission'),
                      recovery = vi.spyOn(peer, 'recover');
                    try {
                      await nextStatus;
                      await p.send(watch());
                      expect(checks).not.toHaveBeenCalled();
                      expect(downloads).not.toHaveBeenCalled();
                      expect(recovery).not.toHaveBeenCalled();
                      expect(readLocalAdmission(p.db, p.scope(), requestId)).toEqual(admission);
                      expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
                        copies,
                      );
                      expect(
                        h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get(),
                      ).toEqual({ n: 0 });
                    } finally {
                      reads.mockRestore();
                      checks.mockRestore();
                      downloads.mockRestore();
                      recovery.mockRestore();
                    }
                  });
                });
                it('rolls back a failed ACTIVE transition and fences the old GM after finishing the real PEACE campaign', async () => {
                  gm.c.executableReview = [
                    ...(gm.c.executableReview ?? []),
                    GM_IMPORT_COMMAND,
                    ...Object.values(GM_LINK_COMMANDS),
                    CAMPAIGN_FINISH,
                  ];
                  await gmNav('CMP-016', 'CMP-016::CTA::004');
                  await gmNav('CMP-008', 'CMP-008::CTA::009');
                  await gmNav('CMP-007', 'CMP-007::CTA::004');
                  await gmNav('GM-001', 'GM-001::CTA::001');
                  await gmNav('GM-002', 'GM-002::CTA::004');
                  const dialog = await gm.runtime.project(gm.c);
                  const preview = campaignFinishProjectionValue(
                    dialog.layers?.at(-1)?.roleFilteredPayload,
                  );
                  expect(preview.finalCheckpointPreview.activeCopyCount).toBe(1);
                  const request = campaignFinishRequest(
                    preview,
                    randomUUID(),
                    'Valid fixture secret',
                  );
                  const originalCopies = () =>
                    h.db
                      .prepare(
                        'SELECT * FROM campaign_character_copy ORDER BY campaign_character_id',
                      )
                      .all();
                  const before = originalCopies() as Record<string, unknown>[];
                  const users = h.db.prepare('SELECT * FROM campaign_peace_scene').all();
                  const versionHashes = () =>
                    h.db
                      .prepare<[string], { version_hash: string }>(
                        'SELECT version_hash FROM campaign_checkpoint_version WHERE campaign_id=? ORDER BY version_index',
                      )
                      .all(h.campaignId)
                      .map((row) => row.version_hash);
                  const preFinish = versionHashes();
                  h.db.exec(
                    "CREATE TEMP TRIGGER no_archive BEFORE UPDATE OF lifecycle_state ON campaign_character_copy WHEN NEW.lifecycle_state='ARCHIVED' BEGIN SELECT RAISE(ABORT,'archive fault'); END",
                  );
                  await gm.send(request);
                  expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
                  expect(originalCopies()).toEqual(before);
                  expect(h.db.prepare('SELECT * FROM campaign_finish').all()).toEqual([]);
                  expect(versionHashes()).toEqual(preFinish);
                  expect(h.header().status).toBe('HOSTING');
                  h.db.exec('DROP TRIGGER no_archive');
                  await gm.send(request);
                  const out = gm.sent[0];
                  expect(out, JSON.stringify(out)).toMatchObject({ messageType: 'command.result' });
                  if (out?.messageType !== 'command.result')
                    throw new Error('Missing Finish receipt');
                  const archive = campaignArchiveConfirmationValue(out.receipt.result);
                  expect(archive.finalCheckpointHash).toBe(
                    preview.finalCheckpointPreview.finalCheckpointHash,
                  );
                  const final = h.db
                    .prepare<[string], { record_json: string; snapshot_json: string }>(
                      'SELECT v.record_json, c.snapshot_json FROM campaign_checkpoint_head h ' +
                        'JOIN campaign_checkpoint_version v USING(campaign_id, version_index, version_hash) ' +
                        'JOIN campaign_checkpoint c USING(campaign_id) WHERE h.campaign_id=?',
                    )
                    .get(h.campaignId)!;
                  const sealed = [...preFinish, postSaveSha256(final.record_json)];
                  expect(versionHashes()).toEqual(sealed);
                  expect(postSaveSha256(final.snapshot_json)).toBe(archive.finalCheckpointHash);
                  expect(JSON.parse(final.record_json) as unknown).toMatchObject({
                    versionIndex: sealed.length,
                    previousVersionHashOrNull: preFinish.at(-1),
                    checkpointIdOrNull: archive.checkpointId,
                    checkpointHash: archive.finalCheckpointHash,
                    checkpoint: {
                      snapshotJson: final.snapshot_json,
                      stateRevision: archive.campaignRevision,
                    },
                    state: {
                      campaignStatus: 'IMMUTABLE_ARCHIVE',
                      timeState: 'STARTED',
                      campaignTimestamp: 2707,
                      dayPhase: 'NIGHT',
                      clockMode: 'STOPPED',
                    },
                  });
                  expect(originalCopies()).toEqual(
                    before.map((x) =>
                      x['lifecycle_state'] === 'ACTIVE' ? { ...x, lifecycle_state: 'ARCHIVED' } : x,
                    ),
                  );
                  expect(h.db.prepare('SELECT * FROM campaign_peace_scene').all()).toEqual(users);
                  expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
                  expect(readHostedPausedCampaignIds(h.db, h.validate)).not.toContain(h.campaignId);
                  const stored = h.db.serialize();
                  await gm.send({ ...request, commandId: randomUUID() });
                  expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
                  await gm.send(request);
                  expect(gm.sent[0]).toEqual({
                    ...out,
                    messageType: 'command.replay',
                    lifecycleState: 'IDEMPOTENT_REPLAY',
                  });
                  expect(h.db.serialize().equals(stored)).toBe(true);
                  expect(versionHashes()).toEqual(sealed);
                  if (!submittedFinal) throw new Error('Missing submitted local FINAL');
                  await checkFinishedExport(h, gm, archive, p.db, submittedFinal);
                }, 60000);
                it('pauses and resumes the same PEACE scene through CMP-016 and replays Pause after Resume', async () => {
                  const view = await gm.runtime.project(gm.c),
                    p = lifecycleProjection(view),
                    scene = h.db.prepare('SELECT * FROM campaign_peace_scene').all(),
                    copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
                  const pause = campaignLifecycleGmRequest(p, 'CMP-016::CTA::002', randomUUID(), {
                    reason: 'Перерыв за столом',
                  });
                  await gm.send(pause);
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  const original = structuredClone(gm.sent[0]);
                  expect(h.header().status).toBe('PAUSED');
                  expect((await gm.runtime.project(gm.c)).base).toMatchObject({
                    formId: 'CMP-007',
                    roleFilteredPayload: {
                      campaignStatus: 'PAUSED',
                      panelVariant: 'STARTED_PEACE',
                    },
                  });
                  await gmNav('CMP-007', 'CMP-007::CTA::003');
                  expect((await gm.runtime.project(gm.c)).base.availableActionKeys).not.toContain(
                    'CMP-008::CTA::005',
                  );
                  await gmNav('CMP-008', 'CMP-008::CTA::004');
                  const paused = lifecycleProjection(await gm.runtime.project(gm.c));
                  expect(paused).toMatchObject({
                    campaignStatus: 'PAUSED',
                    pauseReasonOrNull: 'Перерыв за столом',
                    clockMode: 'STOPPED',
                  });
                  await gm.send(
                    campaignLifecycleGmRequest(paused, 'CMP-016::CTA::003', randomUUID(), {
                      reason: 'Продолжаем сессию',
                    }),
                  );
                  expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({
                    messageType: 'command.result',
                  });
                  expect(h.header().status).toBe('HOSTING');
                  const after = h.db.serialize();
                  await gm.send(pause);
                  expect(gm.sent[0]).toEqual({
                    ...original,
                    messageType: 'command.replay',
                    lifecycleState: 'IDEMPOTENT_REPLAY',
                  });
                  expect(h.db.serialize().equals(after)).toBe(true);
                  expect(h.db.prepare('SELECT * FROM campaign_peace_scene').all()).toEqual(scene);
                  expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
                    copies,
                  );
                });
              });
              it('enters one stopped PEACE scene and resumes the same owner sheet', async () => {
                const view = await gm.runtime.project(gm.c);
                const start = {
                  messageType: 'command.request',
                  protocolVersion: 1,
                  commandKind: 'workflow-command',
                  role: 'gm',
                  commandId: randomUUID(),
                  workflowCommandId: 'UI-CMD-CAMPAIGN-START',
                  expectedRevisions: view.revisions,
                  payload: {
                    campaignId: h.campaignId,
                    expectedLobbySnapshotRevision:
                      view.base.roleFilteredPayload['lobbySnapshotRevision']!,
                    expectedReadinessRevision: view.base.roleFilteredPayload['readinessRevision']!,
                  },
                } as const;
                await gm.send(start);
                expect(gm.sent[0]?.messageType).toBe('command.result');
                const original = gm.sent[0];
                await expect
                  .poll(() => p.payload()['projectionVariant'], { timeout: 10000 })
                  .toBe('PEACE_SNAPSHOT');
                const peace = campaignPeaceProjectionValue(p.payload());
                expect(peace).toMatchObject({
                  campaignCharacterId: source.campaignCharacterId,
                  mechanicalSheet: source.sheet,
                  groupId: source.groupId,
                  location: source.location,
                  effectiveController: source.controller,
                  campaignTimestamp: 2707,
                  clockMode: 'STOPPED',
                  dayPhase: 'NIGHT',
                  ownMarkerVisibility: 'UNKNOWN',
                  markerReason: 'NOT_SET',
                });
                for (const key of [
                  'combatId',
                  'combatActor',
                  'turn',
                  'reactionWindow',
                  'markerRevision',
                  'coordinates',
                ])
                  expect(Object.hasOwn(peace, key)).toBe(false);
                await p.restart();
                expect(campaignPeaceProjectionValue(p.payload())).toMatchObject({
                  sceneId: peace.sceneId,
                  campaignTimestamp: 2707,
                  mechanicalSheet: source.sheet,
                });
                await gm.send(start);
                expect(gm.sent[0]).toEqual({
                  ...original,
                  messageType: 'command.replay',
                  lifecycleState: 'IDEMPOTENT_REPLAY',
                });
                expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
              }, 30000);
            });
          };
          register({ ready: readyCases, peace: confirmedTimeCases });
        }
      });
  };
  const results = () => {
    if (scenario === 'REJECT' && !existing) {
      it('registers the same session for an import after the GM rejects the ordinary batch and the player reselects', async () => {
        const technicalSessionId = p.state().sessionOrNull!.technicalSessionId;
        const requests = () => readGmDeviceRequestQueue(h.db, gm.scope, h.validate).requests;
        expect(requests()).toMatchObject([
          { requestStatus: 'IN_REVIEW', submittedRequest: { requestId, technicalSessionId } },
        ]);
        expect(p.payload()['gmReasonOrNull']).toBe('Нужно другое снаряжение');
        await p.nav('NET-007::CTA::002', 'NET-007');
        expect(p.sent.at(-1)).toMatchObject({
          messageType: 'projection.snapshot',
          presentation: {
            base: {
              formId: 'NET-003',
              availableActionKeys: expect.arrayContaining(['NET-003::CTA::006']) as unknown,
            },
          },
        });
        expect(p.state().sessionOrNull?.technicalSessionId).toBe(technicalSessionId);
        const register = importBrowserCommand(
          'NET-003::CTA::006',
          randomUUID(),
          vector(p.state()),
          p.payload(),
          'Возвращённое место',
        );
        await p.send(register);
        expect(p.sent[0]).toMatchObject({
          messageType: 'command.result',
          receipt: { commandId: register.commandId },
        });
        const { address } = recipientPresentationValue('NET-003', p.payload()).importedRecipient
          .registration;
        expect(address.technicalSessionId).toBe(technicalSessionId);
        expect(listImportRecipients(h.db, h.campaignId)).toEqual([address]);
        expect(requests()).toHaveLength(1);
        expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual([]);
      }, 30000);
    }
    if (scenario !== 'MIXED') {
      it('delivers the complete owner result, preserves source and recovers original decisions after SQLite reopen', async () => {
        expect(p.sent.at(-1), JSON.stringify({ sent: p.sent, errors: p.peerErrors })).toMatchObject(
          {
            presentation: { base: { formId: scenario === 'REJECT' ? 'NET-007' : 'NET-027' } },
          },
        );
        let owner = p.payload();
        admissionOwnerProjectionValue(scenario === 'REJECT' ? 'NET-007' : 'NET-027', owner);
        expect(JSON.stringify(owner)).not.toMatch(
          /privateReplayWitness|availabilityTrace|authoritativeGmActorId/,
        );
        expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
        if (scenario === 'REJECT') {
          expect(owner['gmReasonOrNull']).toBe('Нужно другое снаряжение');
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
            n: 0,
          });
          const menu = {
            messageType: 'navigation.form-action',
            protocolVersion: 2,
            navigationRequestId: randomUUID(),
            sourceFormId: 'NET-007',
            actionKey: 'NET-007::CTA::003',
            expectedProjectionRevision: p.state().projectionRevision,
          } as const;
          p.loseNextExit();
          await expect(p.send(menu)).rejects.toThrow();
          expect(
            p.sent.some((message) => message.messageType === 'navigation.form-action.refusal'),
          ).toBe(false);
          await p.send(menu);
          expect(p.sent.at(-1)).toMatchObject({ presentation: { base: { formId: 'APP-002' } } });
          const returned = p.db.serialize();
          await p.send(menu);
          expect(p.sent.at(-1)).toMatchObject({ presentation: { base: { formId: 'APP-002' } } });
          expect(p.db.serialize().equals(returned)).toBe(true);
          await p.send({
            ...menu,
            expectedProjectionRevision: menu.expectedProjectionRevision + 1,
          });
          expect(p.sent.at(-1)?.messageType).toBe('navigation.form-action.refusal');
          expect(p.db.serialize().equals(returned)).toBe(true);
          return;
        }
        const command = {
          messageType: 'command.request',
          protocolVersion: 1,
          commandKind: 'workflow-command',
          role: 'player',
          commandId: randomUUID(),
          workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
          expectedRevisions: vector(p.state()),
          payload: {
            contextId: p.c.contextId!,
            networkScopeId: p.scope().networkScopeId,
            campaignId: h.campaignId,
            requestId,
            admissionBatchId: owner['admissionBatchId']!,
            proposalRevision: owner['proposalRevision']!,
            proposalChecksum: owner['proposalChecksum']!,
            expectedCampaignRevision: owner['campaignRevisionOrNull']!,
            decision: scenario === 'DECLINE' ? 'DECLINE' : 'ACCEPT',
          },
        } as const;
        await p.send(command);
        expect(p.sent[0]).toMatchObject({ messageType: 'command.result' });
        const original = structuredClone(p.sent[0]);
        owner = p.payload();
        if (scenario === 'DECLINE') admissionOwnerProjectionValue('NET-007', owner);
        else campaignLobbyPlayerProjectionValue(owner);
        expect(owner['ownCampaignCopies']).toMatchObject([
          {
            lifecycleState:
              scenario === 'DECLINE'
                ? 'DECLINED'
                : scenario === 'ACCEPT_WITH_BLOCKERS'
                  ? 'PROPOSED'
                  : 'ACTIVE',
            occupiesCampaignPlace: scenario !== 'DECLINE',
          },
        ]);
        const saved = readLocalAdmission(p.db, p.scope(), requestId)!;
        expect(saved.pendingDecisionOrNull).toBeNull();
        await p.restart([command.commandId]);
        expect(p.sent[0]).toEqual({
          ...original,
          messageType: 'command.replay',
          lifecycleState: 'IDEMPOTENT_REPLAY',
        });
        expect(readLocalAdmission(p.db, p.scope(), requestId)).toEqual(saved);
        expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
        await p.send(command);
        expect(p.sent[0]).toEqual({
          ...original,
          messageType: 'command.replay',
          lifecycleState: 'IDEMPOTENT_REPLAY',
        });
        expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
          n: 1,
        });
      }, 30000);
      if (scenario === 'ACCEPT')
        it('recovers a committed ACK after projection construction fails without publishing a false refusal', async () => {
          const owner = p.payload();
          const command = {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
            expectedRevisions: vector(p.state()),
            payload: {
              contextId: p.c.contextId!,
              networkScopeId: p.scope().networkScopeId,
              campaignId: h.campaignId,
              requestId,
              admissionBatchId: owner['admissionBatchId']!,
              proposalRevision: owner['proposalRevision']!,
              proposalChecksum: owner['proposalChecksum']!,
              expectedCampaignRevision: owner['campaignRevisionOrNull']!,
              decision: 'ACCEPT',
            },
          } as const;
          p.loseNextOwnerProjection();
          await expect(p.send(command)).rejects.toThrow(
            'Network publication failed after durable acknowledgement',
          );
          expect(p.sent).toEqual([]);
          const saved = readLocalAdmission(p.db, p.scope(), requestId)!;
          expect(saved.receiptOrNull?.commandId).toBe(command.commandId);
          expect(saved.pendingDecisionOrNull).toBeNull();
          await p.restart([command.commandId]);
          expect(p.sent[0]).toMatchObject({
            messageType: 'command.replay',
            receipt: {
              commandId: command.commandId,
              result: { remoteReceipt: saved.receiptOrNull },
            },
          });
          expect(p.sent.at(-1)).toMatchObject({ presentation: { base: { formId: 'NET-006' } } });
          expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
            n: 1,
          });
        }, 30000);
      if (scenario === 'DECLINE')
        describe('lost decision delivery after a restored proposal', () => {
          it('replays a lost DECLINE receipt before the menu reached by another own context', async () => {
            const source = p.payload(),
              originalScope = p.scope().networkScopeId;
            const command = {
              messageType: 'command.request',
              protocolVersion: 1,
              commandKind: 'workflow-command',
              role: 'player',
              commandId: randomUUID(),
              workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
              expectedRevisions: vector(p.state()),
              payload: {
                contextId: p.c.contextId!,
                networkScopeId: originalScope,
                campaignId: h.campaignId,
                requestId,
                admissionBatchId: source['admissionBatchId']!,
                proposalRevision: source['proposalRevision']!,
                proposalChecksum: source['proposalChecksum']!,
                expectedCampaignRevision: source['campaignRevisionOrNull']!,
                decision: 'DECLINE',
              },
            } as const;
            p.loseNextOwnerProjection();
            await expect(p.send(command)).rejects.toThrow(
              'Network publication failed after durable acknowledgement',
            );
            expect(p.sent).toEqual([]);
            const saved = readLocalAdmission(p.db, p.scope(), requestId)!;
            expect(saved.receiptOrNull?.decision).toBe('DECLINE');
            const other = await p.additionalOwnerView();
            await other.send({
              messageType: 'navigation.form-action',
              protocolVersion: 2,
              navigationRequestId: randomUUID(),
              sourceFormId: 'NET-007',
              actionKey: 'NET-007::CTA::003',
              expectedProjectionRevision: p.state().projectionRevision,
            });
            expect(other.messages.at(-1)).toMatchObject({
              presentation: { base: { formId: 'APP-002' } },
            });
            await p.restart([command.commandId], originalScope);
            expect(p.sent[0]).toMatchObject({
              messageType: 'command.replay',
              receipt: {
                commandId: command.commandId,
                result: { remoteReceipt: saved.receiptOrNull },
              },
            });
            expect(p.sent.at(-1)).toMatchObject({ presentation: { base: { formId: 'APP-002' } } });
            expect(p.sent.some((message) => message.messageType === 'command.refusal')).toBe(false);
            expect(p.db.prepare('SELECT * FROM local_character').all()).toEqual(sourceRows);
            expect(
              h.db.prepare('SELECT lifecycle_state FROM campaign_character_copy').all(),
            ).toEqual([{ lifecycle_state: 'DECLINED' }]);
          }, 30000);
        });
      if (scenario === 'ACCEPT')
        it('publishes a fenced absence only to a connection that observed the pending decision', async () => {
          const other = await p.additionalOwnerView();
          const source = p.payload();
          const command = {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
            expectedRevisions: vector(p.state()),
            payload: {
              contextId: p.c.contextId!,
              networkScopeId: p.scope().networkScopeId,
              campaignId: h.campaignId,
              requestId,
              admissionBatchId: source['admissionBatchId']!,
              proposalRevision: source['proposalRevision']!,
              proposalChecksum: source['proposalChecksum']!,
              expectedCampaignRevision: source['campaignRevisionOrNull']!,
              decision: 'ACCEPT',
            },
          } as const;
          p.loseNextAdmissionDelivery();
          await p.send(command);
          expect(p.payload()['pendingCommandIdOrNull']).toBe(command.commandId);
          expect(p.sent.some((message) => message.messageType === 'command.refusal')).toBe(false);
          await expect
            .poll(
              () =>
                p.sent.some(
                  (message) =>
                    message.messageType === 'command.refusal' &&
                    message.commandId === command.commandId,
                ),
              { timeout: 10000 },
            )
            .toBe(true);
          const absence = readLocalAdmission(p.db, p.scope(), requestId)!;
          expect(absence.pendingDecisionOrNull).toBeNull();
          expect(absence.lastAbsenceOrNull?.commandId).toBe(command.commandId);
          expect(absence.receiptOrNull).toBeNull();
          expect(p.payload()['pendingCommandIdOrNull']).toBeNull();
          expect(other.messages.some((message) => message.messageType === 'command.refusal')).toBe(
            false,
          );
          expect(h.db.prepare('SELECT lifecycle_state FROM campaign_character_copy').all()).toEqual(
            [{ lifecycle_state: 'PROPOSED' }],
          );
        }, 30000);
      if (scenario === 'ACCEPT')
        it('publishes a recovered ACK when the subsequent capacity read is unavailable', async () => {
          const source = p.payload();
          const command = {
            messageType: 'command.request',
            protocolVersion: 1,
            commandKind: 'workflow-command',
            role: 'player',
            commandId: randomUUID(),
            workflowCommandId: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
            expectedRevisions: vector(p.state()),
            payload: {
              contextId: p.c.contextId!,
              networkScopeId: p.scope().networkScopeId,
              campaignId: h.campaignId,
              requestId,
              admissionBatchId: source['admissionBatchId']!,
              proposalRevision: source['proposalRevision']!,
              proposalChecksum: source['proposalChecksum']!,
              expectedCampaignRevision: source['campaignRevisionOrNull']!,
              decision: 'ACCEPT',
            },
          } as const;
          p.loseNextAdmissionResponseThenCapacity();
          p.holdDecisionRecovery();
          await p.send(command);
          expect(p.payload()['pendingCommandIdOrNull']).toBe(command.commandId);
          const reopened = openPersistenceDatabase(p.path);
          try {
            expect(
              readLocalNetworkApplication(reopened, p.scope()).pendingCommandIdOrNull,
            ).toBeNull();
            expect(
              readLocalAdmission(reopened, p.scope(), requestId)?.pendingDecisionOrNull?.commandId,
            ).toBe(command.commandId);
            expect(
              hostLocalCampaignOperationsSettled(reopened, p.scope().ownerDeviceId, h.campaignId),
            ).toBe(false);
          } finally {
            reopened.close();
          }
          const passive = await p.additionalOwnerView();
          expect(passive.messages.at(-1)).toMatchObject({
            presentation: {
              base: { roleFilteredPayload: { pendingCommandIdOrNull: command.commandId } },
            },
          });
          p.releaseOwnerRecovery();
          const recovered = () =>
            p.sent.find(
              (message) =>
                message.messageType === 'projection.snapshot' &&
                message.protocolVersion === 2 &&
                message.presentation.base.formId === 'NET-006',
            );
          await expect.poll(() => recovered() !== undefined, { timeout: 10000 }).toBe(true);
          expect(recovered()).toMatchObject({
            presentation: {
              base: {
                availableActionKeys: ['NET-006::CTA::001', 'NET-006::CTA::003'],
                roleFilteredPayload: {
                  projectionVariant: 'LOBBY_SNAPSHOT',
                  pendingCommandIdOrNull: null,
                },
              },
            },
          });
          const receipt = readLocalAdmission(p.db, p.scope(), requestId)!.receiptOrNull!;
          expect(receipt).toMatchObject({ commandId: command.commandId, decision: 'ACCEPT' });
          expect(
            hostLocalCampaignOperationsSettled(p.db, p.scope().ownerDeviceId, h.campaignId),
          ).toBe(true);
          const replayIndex = p.sent.findIndex(
            (m) => m.messageType === 'command.replay' && m.receipt.commandId === command.commandId,
          );
          expect(replayIndex).toBeGreaterThanOrEqual(0);
          expect(replayIndex).toBeLessThan(p.sent.indexOf(recovered()!));
          await expect
            .poll(
              () => {
                const latest = passive.messages.findLast(
                  (m) => m.messageType === 'projection.snapshot' && m.protocolVersion === 2,
                );
                return latest?.messageType === 'projection.snapshot' && latest.protocolVersion === 2
                  ? latest.presentation.base.roleFilteredPayload['pendingCommandIdOrNull']
                  : undefined;
              },
              { timeout: 10000 },
            )
            .toBeNull();
          expect(
            passive.messages.some((m) =>
              ['command.result', 'command.replay', 'command.refusal'].includes(m.messageType),
            ),
          ).toBe(false);
          expect(p.sent[replayIndex]).toMatchObject({
            receipt: { result: { remoteReceipt: receipt } },
          });
          const destination = recovered();
          if (
            destination?.messageType !== 'projection.snapshot' ||
            destination.protocolVersion !== 2
          )
            throw Error('Missing recovered lobby');
          const payload = destination.presentation.base.roleFilteredPayload;
          expect(
            campaignLobbyPlayerProjectionValue(payload).lobby.selectedCopy.lifecycleState,
          ).toBe('ACTIVE');
          expect(payload).not.toHaveProperty('receiptOrNull');
          expect(payload).not.toHaveProperty('capacityRecheck');
          expect(p.sent.some((message) => message.messageType === 'command.refusal')).toBe(false);
          expect(h.db.prepare('SELECT lifecycle_state FROM campaign_character_copy').all()).toEqual(
            [{ lifecycle_state: 'ACTIVE' }],
          );
        }, 30000);
    }
  };
  return {
    preparedTabs,
    async importSite() {
      const admission = await acceptPreparedSeats();
      if (scenario === 'TWO_ACTIVE') {
        const owner = campaignLobbyPlayerProjectionValue(p.payload());
        await p.send({
          messageType: 'command.request',
          protocolVersion: 1,
          commandKind: 'workflow-command',
          role: 'player',
          commandId: randomUUID(),
          workflowCommandId: 'UI-CMD-CAMPAIGN-READY-SET',
          expectedRevisions: vector(owner),
          payload: {
            campaignId: h.campaignId,
            expectedLobbySnapshotRevision: owner.lobby.lobbySnapshotRevision,
            ready: true,
          },
        });
        expect(p.sent[0]?.messageType).toBe('command.result');
      }
      p.disconnect();
      await gmNav('NET-021', 'NET-021::CTA::001');
      return { h, gm, copies: admission.receiptOrNull!.copies };
    },
    ready: () => registerReadyAndPeace(({ ready }) => ready()),
    peace: () => registerReadyAndPeace(({ peace }) => peace()),
    results,
  };
}
function registerAdmissionScenarios(
  scenarios: readonly AdmissionScenario[],
  registerCases: (suite: ReturnType<typeof createAdmissionScenario>) => void,
) {
  describe.each(scenarios)('actual final admission owner runtime %s', (scenario) => {
    registerCases(createAdmissionScenario(scenario));
  });
}
export function registerAcceptedReadyAndResults() {
  registerAdmissionScenarios(['ACCEPT'], (suite) => {
    suite.ready();
    suite.results();
  });
}
export function registerOtherAdmissionResults() {
  registerAdmissionScenarios(['TWO_ACTIVE'], (suite) => {
    suite.preparedTabs();
    suite.preparedTabs(true);
  });
  registerAdmissionScenarios(['ACCEPT_WITH_BLOCKERS', 'DECLINE', 'REJECT', 'MIXED'], (suite) => {
    suite.preparedTabs();
    suite.ready();
    suite.results();
  });
}
async function stageDeviceRequest(h: Awaited<ReturnType<typeof host>>) {
  const { p, batch, submit } = await submittedPlayer(h);
  p.disconnect();
  const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
  try {
    await peer.reconnect(p.scope(), p.state().addressOrQrPayload, h.campaignId);
    expect(
      await peer.call(p.scope(), {
        schemaVersion: 1,
        operation: 'DEVICE_REQUEST_RECOVER',
        requestId: batch.requestId,
        technicalSessionId: batch.technicalSessionId,
        submitCommandId: submit.commandId,
      }),
    ).toMatchObject({ outcome: 'ACK' });
    const body = canonicalPostSaveJson(batch);
    expect(
      await peer.call(p.scope(), {
        schemaVersion: 1,
        operation: 'DEVICE_REQUEST_BEGIN',
        commandId: randomUUID(),
        requestId: batch.requestId,
        technicalSessionId: batch.technicalSessionId,
        connectionRevision: batch.connectionRevision,
        campaignCheckpointSha256: batch.campaignProof.checkpointSha256,
        candidates: batch.candidates.map((candidate) => ({
          descriptor: candidate.descriptor,
          witnessSha256: candidate.witnessSha256,
          witnessByteLength: candidate.byteLength,
        })),
        submitBodySha256: postSaveSha256(body),
        submitBodyByteLength: Buffer.byteLength(body),
      }),
    ).toMatchObject({ outcome: 'TRANSFER_READY' });
    expect(h.runtime.operationCounts(h.campaignId).stagedTransferCount).toBe(1);
    return { p, peer };
  } catch (error) {
    peer.close();
    throw error;
  }
}
export const hostLocalNetworkFixture = {
  stageDeviceRequest,
  async measure<T>(phase: string, run: () => T | Promise<T>): Promise<T> {
    const span = phaseDiagnostics.begin(phase);
    try {
      return await run();
    } finally {
      phaseDiagnostics.end(span);
    }
  },
  client,
  host,
  gmClient,
  gmDecision,
  reviewSubmitted: (mode: 'MIXED' | 'REJECT' | 'ACCEPT', get: () => SubmittedSite) => {
    createAdmissionScenario(mode, get);
  },
};
export function registerStartedPeace() {
  registerAdmissionScenarios(['ACCEPT'], (suite) => suite.peace());
}

const gmReviewCases = () => {
  describe('final admission of an incomplete submitted batch', () => {
    let h: Awaited<ReturnType<typeof host>>,
      batch: Awaited<ReturnType<typeof submittedPlayer>>['batch'],
      gm: ReturnType<typeof gmClient>;
    beforeEach(async () => {
      h = await host();
    });
    beforeEach(async () => {
      ({ batch } = await submittedPlayer(h));
    });
    it('opens a real admission review and rejects the incomplete batch with stable receipts', async () => {
      gm = gmClient(h);
      gm.c.executableReview = [
        ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
        ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
        'UI-CMD-ADMISSION-REVIEW-OPEN',
        'UI-CMD-ADMISSION-GM-ACCEPT',
        'UI-CMD-ADMISSION-GM-REJECT',
        'UI-CMD-GM-WEAPON-REQUEST-RESOLVE',
      ];
      await gm.nav();
      const selection = {
        messageType: 'network.gm-request-draft.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        scope: {
          gmLocalContextId: h.gmLocalContextId,
          campaignId: h.campaignId,
          sourceFormId: 'NET-017',
        },
        expectedRevisions: vector(gm.view()),
        expectedRequestQueueRevision: gm.view().requestQueueRevision,
        values: { selectedRequestIdOrNull: batch.requestId, decisionReason: '' },
      } as const;
      const revokeAfterCommit = async (
        message: LocalNetworkClientMessage,
        table: 'gm_request_queue_event' | 'gm_admission_view_event',
        id: string,
      ) => {
        let revoked = false;
        const trust = vi.spyOn(gm.c, 'trusted').mockImplementation(() => {
          if (h.db.prepare('SELECT 1 FROM ' + table + ' WHERE event_id=?').get(id) !== undefined)
            queueMicrotask(() => {
              revoked = true;
            });
          return !revoked;
        });
        try {
          await expect(gm.send(message)).rejects.toThrow();
          expect(revoked).toBe(true);
          expect(gm.sent).toEqual([]);
          expect(
            h.db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE event_id=?').get(id),
          ).toEqual({ n: 1 });
        } finally {
          trust.mockRestore();
        }
      };
      await revokeAfterCommit(selection, 'gm_request_queue_event', selection.draftUpdateId);
      await gm.send(selection);
      const selectedResult = structuredClone(gm.sent[0]!);
      expect(selectedResult.messageType).toBe('network.gm-request-draft.result');
      if (selectedResult.protocolVersion !== 3) throw Error('Missing GM draft result');
      expect(encodeHostMessageV3(selectedResult, vocabulary).ok).toBe(true);
      expect(selectedResult).toMatchObject({
        presentation: {
          base: {
            roleFilteredPayload: {
              currentCampaignLifecycle: { campaignId: h.campaignId, contextId: h.gmLocalContextId },
            },
          },
        },
      });
      await gm.send({
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW',
        expectedRevisions: vector(gm.view()),
        payload: { campaignId: h.campaignId, requestId: batch.requestId, requestRevision: 0 },
      });
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
      const opening = {
        messageType: 'command.request' as const,
        protocolVersion: 1 as const,
        commandKind: 'workflow-command' as const,
        role: 'gm' as const,
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-ADMISSION-REVIEW-OPEN' as const,
        expectedRevisions: vector(gm.view()),
        payload: { campaignId: h.campaignId, requestId: batch.requestId, requestRevision: 1 },
      };
      await gm.send(opening);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
      expect(gm.sent[1]).toMatchObject({ presentation: { base: { formId: 'NET-018' } } });
      const originalReceipt = structuredClone(gm.sent[0]!);
      expect(gm.runtime.receipt(gm.c, opening.commandId)).toEqual(
        'receipt' in originalReceipt ? originalReceipt.receipt : null,
      );
      const navigate = async (
        sourceFormId: FormActionIntentV2Message['sourceFormId'],
        actionKey: FormActionIntentV2Message['actionKey'],
      ) => {
        const p = await gm.runtime.project(gm.c);
        await gm.send({
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId: randomUUID(),
          sourceFormId,
          actionKey,
          expectedProjectionRevision: p.revisions.projectionRevision,
        });
        expect(gm.sent[0]).toMatchObject({ messageType: 'projection.snapshot' });
      };
      await navigate('NET-018', 'NET-018::CTA::004');
      const incomplete = await gm.runtime.project(gm.c);
      expect(incomplete.layers?.at(-1)).toMatchObject({
        formId: 'NET-021',
        roleFilteredPayload: { allRequiredFieldsValid: false },
      });
      const beforeQueueReplay = h.db.serialize();
      await gm.send(selection);
      expect(gm.sent[0]).toMatchObject({
        messageType: 'network.gm-request-draft.result',
        appliedRevisions:
          'appliedRevisions' in selectedResult ? selectedResult.appliedRevisions : null,
        presentation: { base: { formId: 'NET-018' }, layers: [{ formId: 'NET-021' }] },
      });
      expect(h.db.serialize().equals(beforeQueueReplay)).toBe(true);
      expect(gm.sent[0]?.protocolVersion).toBe(3);
      if (gm.sent[0]?.protocolVersion !== 3) throw new Error('Missing draft replay');
      expect(encodeHostMessageV3(gm.sent[0], await loadProtocolVocabulary(process.cwd())).ok).toBe(
        true,
      );
      await navigate('NET-021', 'NET-021::CTA::002');
      const p = await gm.runtime.project(gm.c),
        payload = p.layers!.at(-1)!.roleFilteredPayload;
      const update = {
        messageType: 'network.admission-view.replace' as const,
        protocolVersion: 3 as const,
        draftUpdateId: randomUUID(),
        contextId: h.gmLocalContextId,
        campaignId: h.campaignId,
        admissionBatchId: payload['admissionBatchId'] as string,
        sourceFormId: 'NET-022' as const,
        expectedRevisions: p.revisions,
        values: {
          selectedReviewCopyId: payload['selectedReviewCopyId'] as string,
          rejectionReason: 'Проверка состава группы',
          weaponDraftOrNull: null,
        },
      };
      await revokeAfterCommit(update, 'gm_admission_view_event', update.draftUpdateId);
      await gm.send(update);
      expect(gm.sent[0]).toMatchObject({ messageType: 'network.admission-draft.result' });
      const after = await gm.runtime.project(gm.c),
        rejecting = {
          messageType: 'command.request' as const,
          protocolVersion: 1 as const,
          commandKind: 'workflow-command' as const,
          role: 'gm' as const,
          commandId: randomUUID(),
          workflowCommandId: 'UI-CMD-ADMISSION-GM-REJECT' as const,
          expectedRevisions: after.revisions,
          payload: {
            contextId: h.gmLocalContextId,
            campaignId: h.campaignId,
            admissionBatchId: update.admissionBatchId,
            reviewRevision: payload['reviewRevisionOrNull'] as number,
            expectedCampaignRevision: 0,
            previewChecksumOrNull: null,
            reasonOrNull: update.values.rejectionReason,
          },
        };
      await gm.send(rejecting);
      expect(gm.sent[0]).toMatchObject({
        messageType: 'command.result',
        receipt: { result: { decision: 'REJECT' } },
      });
      const rejected = structuredClone(gm.sent[0]);
      await navigate('NET-022', 'NET-022::CTA::001');
      await navigate('NET-021', 'NET-021::CTA::001');
      const beforeRecovery = h.db.serialize();
      expect(gm.runtime.receipt(gm.c, rejecting.commandId)).toEqual(
        'receipt' in rejected ? rejected.receipt : null,
      );
      expect(gm.runtime.receipt(gm.c, opening.commandId)).toEqual(
        'receipt' in originalReceipt ? originalReceipt.receipt : null,
      );
      expect(gm.runtime.receipt(gm.c, randomUUID())).toBeNull();
      expect(h.db.serialize().equals(beforeRecovery)).toBe(true);
      const delivered: LocalNetworkHostMessage[] = [];
      await expect(
        gm.runtime.handle(rejecting, gm.c, (message) => {
          delivered.push(message);
          throw new Error('Lost browser acknowledgement');
        }),
      ).rejects.toThrow('Network publication failed after durable acknowledgement');
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.messageType).toBe('command.replay');
      expect(h.db.serialize().equals(beforeRecovery)).toBe(true);
      await gm.send({
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-DEVICE-REQUEST-REJECT',
        expectedRevisions: vector(gm.view()),
        payload: {
          campaignId: h.campaignId,
          requestId: batch.requestId,
          requestRevision: 1,
          reason: 'Forged preliminary rejection after final decision',
        },
      });
      expect(gm.sent[0]?.messageType).toBe('command.refusal');
      expect(h.db.serialize().equals(beforeRecovery)).toBe(true);
      await gm.send(rejecting);
      expect(gm.sent[0]).toMatchObject({
        messageType: 'command.replay',
        receipt: 'receipt' in rejected ? rejected.receipt : null,
      });
      await gm.send(opening);
      expect(gm.sent[0]).toMatchObject({
        messageType: 'command.replay',
        receipt: 'receipt' in originalReceipt ? originalReceipt.receipt : null,
      });
      expect(gm.sent[1]).toMatchObject({ presentation: { base: { formId: 'NET-017' } } });
      expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
        n: 0,
      });
    }, 30000);
  });
  it('keeps the campaign birth immutable through queue ingress, safe return, replay and unauthorized requests', async () => {
    const h = await host(),
      gm = gmClient(h);
    const checkpoint = h.db.prepare('SELECT * FROM campaign_checkpoint').all();
    const entering = await gm.nav();
    expect(gm.sent[0]).toMatchObject({
      messageType: 'projection.snapshot',
      projectionRole: 'gm',
      presentation: {
        base: {
          formId: 'NET-017',
          roleFilteredPayload: {
            contextId: h.gmLocalContextId,
            campaignId: h.campaignId,
            requests: [],
          },
        },
      },
    });
    expect(Object.keys((await gm.runtime.project(gm.c)).base.roleFilteredPayload)).toHaveLength(13);
    const leaving = await gm.nav(false);
    expect((await gm.campaign.project(gm.c)).base.formId).toBe('CMP-006');
    const before = h.db.serialize();
    await gm.send(entering);
    expect(gm.sent[0]).toMatchObject({ presentation: { base: { formId: 'CMP-006' } } });
    expect(h.db.serialize().equals(before)).toBe(true);
    await gm.send({ ...leaving, navigationRequestId: entering.navigationRequestId });
    expect(gm.sent[0]).toMatchObject({ messageType: 'navigation.form-action.refusal' });
    expect(h.db.serialize().equals(before)).toBe(true);
    gm.c.gmLocalContextId = randomUUID();
    await gm.send({ ...entering, navigationRequestId: randomUUID() });
    expect(gm.sent[0]).toMatchObject({ messageType: 'navigation.form-action.refusal' });
    expect(h.db.serialize().equals(before)).toBe(true);
    expect(h.db.prepare('SELECT * FROM campaign_checkpoint').all()).toEqual(checkpoint);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
      n: 0,
    });
  });
  it('replays NET-017 with a fresh lifecycle pair after a connection-only revision', async () => {
    const h = await host(),
      { p, batch } = await submittedPlayer(h),
      gm = gmClient(h);
    gm.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
    ];
    const entering = await gm.nav();
    const before = gm.view();
    gm.runtime.unwatch(gm.c);
    p.disconnect();
    await expect
      .poll(() => h.runtime.requestConnectionFacts(h.campaignId, [batch.requestId])[0]!.connected)
      .toBe(false);

    // Observe real pairs. An unchanged campaign checkpoint alone cannot distinguish
    // history from before and after the connection event.
    const used: number[] = [];
    const read = admissionDecisionStorage.readSourceAndHistory.bind(admissionDecisionStorage);
    const spy = vi
      .spyOn(admissionDecisionStorage, 'readSourceAndHistory')
      .mockImplementation((...args) => {
        const pair = read(...args);
        const history = pair.historyOrNull;
        if (history === null || pair.source.viewOrNull?.formId !== 'NET-017') return pair;
        const lifecycle = history.lifecycleOrNull;
        if (lifecycle === undefined) return pair;
        const revision = pair.source.viewOrNull.projectionRevision;
        return {
          source: pair.source,
          historyOrNull: {
            ...history,
            get lifecycleOrNull() {
              used.push(revision);
              return lifecycle;
            },
          },
        };
      });
    try {
      await gm.send(entering);
    } finally {
      spy.mockRestore();
    }
    const revisions = {
      ...vector(before),
      projectionRevision: before.projectionRevision + 1,
    };
    expect(used).toContain(revisions.projectionRevision);
    expect(used).not.toContain(before.projectionRevision);
    expect(gm.sent[0]).toMatchObject({
      messageType: 'projection.snapshot',
      projectionRole: 'gm',
      revisions,
      presentation: {
        assignment: { correlationId: entering.navigationRequestId, reason: 'FORM_ACTION' },
        base: {
          formId: 'NET-017',
          roleFilteredPayload: {
            requests: [{ connectionState: 'LOST' }],
            currentCampaignLifecycle: revisions,
          },
        },
      },
    });
    expect(gm.view().requestQueueRevision).toBe(before.requestQueueRevision);
    const settled = h.db.serialize();
    await gm.send(entering);
    expect(h.db.serialize().equals(settled)).toBe(true);
  });
  it('seals a disconnected owner as a technical view revision on explicit GM reconnect without rewriting campaign or SUBMIT', async () => {
    const h = await host(),
      { p, submit, batch } = await submittedPlayer(h),
      gm = gmClient(h);
    await gm.nav();
    const before = gm.view(),
      original = h.db
        .prepare('SELECT * FROM hosted_network_command WHERE command_id=?')
        .get(submit.commandId),
      campaign = h.db.prepare('SELECT * FROM campaign_checkpoint').all();
    gm.runtime.close();
    p.disconnect();
    await expect
      .poll(() => h.runtime.requestConnectionFacts(h.campaignId, [batch.requestId])[0]!.connected)
      .toBe(false);
    const fresh = gmClient(h),
      bytes = h.db.serialize();
    expect(
      (await fresh.runtime.project(fresh.c)).base.roleFilteredPayload['requests'],
    ).toMatchObject([{ connectionState: 'LOST' }]);
    expect(h.db.serialize().equals(bytes)).toBe(true);
    await fresh.resume();
    expect(fresh.sent.find((m) => m.messageType === 'projection.snapshot')).toMatchObject({
      revisions: {
        stateRevision: before.stateRevision,
        projectionRevision: before.projectionRevision + 1,
        actorVisibilityRevision: before.actorVisibilityRevision,
      },
      presentation: {
        assignment: { reason: 'RECONNECT' },
        base: {
          formId: 'NET-017',
          roleFilteredPayload: { requests: [{ connectionState: 'LOST' }] },
        },
      },
    });
    expect(fresh.view().requestQueueRevision).toBe(before.requestQueueRevision);
    const settled = h.db.serialize();
    await fresh.resume();
    expect(h.db.serialize().equals(settled)).toBe(true);
    expect(
      h.db.prepare('SELECT * FROM hosted_network_command WHERE command_id=?').get(submit.commandId),
    ).toEqual(original);
    expect(h.db.prepare('SELECT * FROM campaign_checkpoint').all()).toEqual(campaign);
  }, 30000);
  it('accepts and rejects the actual submitted FINAL with separate immutable receipt/current and exact owner lane', async () => {
    const h = await host(),
      p = await client(),
      gm = gmClient(h);
    await gm.nav();
    await p.nav('APP-002::CTA::003', 'APP-002');
    await p.nav('NET-001::CTA::001');
    await p.replace('ADDRESS', {
      addressOrQrPayload: campaignQrPayload('127.0.0.1', h.port, h.campaignId),
    });
    await p.command('UI-CMD-CONNECTION-OPEN', {
      attemptId: p.state().plannedAttemptIdOrNull,
      addressOrQrPayload: p.state().addressOrQrPayload,
      selectedCampaignIdOrNull: null,
    });
    const candidate = (p.payload()['eligibleFinalCandidates'] as readonly JsonObject[])[0]!;
    const { name: _name, sourceSnapshotId: _snapshot, ...ref } = candidate;
    await p.replace('SELECTION', { selectedCandidates: [ref] });
    await p.nav('NET-003::CTA::001');
    const batch = p.state().preparedBatchOrNull!;
    const submit = await p.command('UI-CMD-DEVICE-REQUEST-SUBMIT', {
      requestId: batch.requestId,
      technicalSessionId: batch.technicalSessionId,
      connectionRevision: batch.connectionRevision,
      selectedCandidates: p.state().selectedCandidates,
    });
    expect(p.state().formId, JSON.stringify(p.sent)).toBe('NET-005');
    const submitted = p.sent.find((m) => m.messageType === 'command.result');
    expect(
      p.sent.filter(
        (m) => m.messageType === 'command.result' && m.receipt.commandId === submit.commandId,
      ),
    ).toHaveLength(1);
    expect(
      p.sent.filter(
        (m) =>
          m.messageType === 'projection.snapshot' &&
          m.protocolVersion === 2 &&
          m.presentation.assignment.correlationId === submit.commandId,
      ),
    ).toHaveLength(1);
    expect(
      readLocalNetworkRequestDeliverySnapshot(p.db, p.scope()).requestCurrentOrNull?.proof
        .laneProvenance?.kind,
    ).toBe('SUBMITTED_BATCH');
    const projected = (await gm.runtime.project(gm.c)).base.roleFilteredPayload;
    expect(projected['requests']).toMatchObject([
      {
        requestId: batch.requestId,
        requestStatus: 'PENDING',
        batchCharacterSummaries: [
          {
            snapshotChecksum: batch.candidates[0]!.descriptor.exportBytesSha256,
            localControllerSeatId: p.state().tabId,
          },
        ],
      },
    ]);
    await gm.select(batch.requestId);
    const accept = {
      messageType: 'command.request' as const,
      protocolVersion: 1 as const,
      commandKind: 'workflow-command' as const,
      role: 'gm' as const,
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW' as const,
      expectedRevisions: vector(gm.view()),
      payload: { campaignId: h.campaignId, requestId: batch.requestId, requestRevision: 0 },
    };
    await gm.send(accept);
    const accepted = gm.sent[0];
    expect(accepted).toMatchObject({
      messageType: 'command.result',
      receipt: {
        result: {
          beforeRequestStatus: 'PENDING',
          afterRequestStatus: 'IN_REVIEW',
          requestRevision: 1,
        },
      },
    });
    await gm.select(batch.requestId, 'x'.repeat(128 * 1024));
    const beforeOversized = h.db.serialize();
    await gm.send({
      ...accept,
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-DEVICE-REQUEST-REJECT',
      expectedRevisions: vector(gm.view()),
      payload: { ...accept.payload, requestRevision: 1, reason: 'x'.repeat(128 * 1024) },
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
    expect(h.db.serialize().equals(beforeOversized)).toBe(true);
    await gm.select(batch.requestId, 'Причина решения');
    await gm.send({
      ...accept,
      commandId: randomUUID(),
      workflowCommandId: 'UI-CMD-DEVICE-REQUEST-REJECT',
      expectedRevisions: vector(gm.view()),
      payload: { ...accept.payload, requestRevision: 1, reason: 'Причина решения' },
    });
    expect(gm.sent[0]).toMatchObject({
      messageType: 'command.result',
      receipt: {
        result: {
          beforeRequestStatus: 'IN_REVIEW',
          afterRequestStatus: 'REJECTED',
          requestRevision: 2,
          decisionReasonOrNull: 'Причина решения',
        },
      },
    });
    const durable = h.db.serialize();
    await gm.send(accept);
    expect(gm.sent[0]).toMatchObject({
      messageType: 'command.replay',
      receipt: (accepted as Extract<LocalNetworkHostMessage, { messageType: 'command.result' }>)
        .receipt,
    });
    expect(gm.sent[1]).toMatchObject({
      presentation: {
        base: {
          roleFilteredPayload: { requests: [{ requestStatus: 'REJECTED', requestRevision: 2 }] },
        },
      },
    });
    expect(h.db.serialize().equals(durable)).toBe(true);
    await p.restart([submit.commandId]);
    expect(p.sent.find((m) => m.messageType === 'command.replay')).toMatchObject({
      receipt: (submitted as Extract<LocalNetworkHostMessage, { messageType: 'command.result' }>)
        .receipt,
    });
    expect(p.payload()).toMatchObject({
      requestStatus: 'REJECTED',
      requestRevision: 2,
      gmMessage: 'Причина решения',
    });
    expect(readGmDeviceRequestQueue(h.db, gm.scope, h.validate).requests[0]!.requestStatus).toBe(
      'REJECTED',
    );
    const rejectedState = p.state(),
      retained = readLocalNetworkOutbox(p.db, p.scope(), submit.commandId),
      requests = h.db.prepare('SELECT * FROM hosted_device_request').all(),
      receipts = h.db.prepare('SELECT * FROM hosted_network_command').all();
    await p.nav('NET-005::CTA::003');
    expect(p.state().formId).toBe('NET-003');
    expect(vector(p.state())).toEqual({
      ...vector(rejectedState),
      projectionRevision: rejectedState.projectionRevision + 1,
    });
    expect(readLocalNetworkOutbox(p.db, p.scope(), submit.commandId)).toEqual(retained);
    expect(h.db.prepare('SELECT * FROM hosted_device_request').all()).toEqual(requests);
    expect(h.db.prepare('SELECT * FROM hosted_network_command').all()).toEqual(receipts);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
      n: 0,
    });
  }, 30000);
};

const preStartPanelCases = () => {
  let h: Awaited<ReturnType<typeof host>>, gm: ReturnType<typeof gmClient>;
  beforeEach(async () => {
    h = await host();
    gm = gmClient(h);
    gm.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
      'UI-CMD-CAMPAIGN-START',
    ];
  });
  const nav = async (
    sourceFormId: FormActionIntentV2Message['sourceFormId'],
    actionKey: FormActionIntentV2Message['actionKey'],
  ) => {
    const view = await gm.campaign.project(gm.c);
    await gm.send({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId,
      actionKey,
      expectedProjectionRevision: view.revisions.projectionRevision,
    });
    expect(gm.sent[0]?.messageType).toBe('projection.snapshot');
    return gm.runtime.project(gm.c);
  };
  beforeEach(async () => {
    await nav('CMP-006', 'CMP-006::CTA::001');
  });
  it('keeps NET-016 navigation current after peer loss and invalidates it for pending work', async () => {
    const { p, batch } = await submittedPlayer(h);
    await nav('CMP-007', 'CMP-007::CTA::001');
    gm.runtime.unwatch(gm.c);
    const connected = () =>
      h.runtime.requestConnectionFacts(h.campaignId, [batch.requestId])[0]!.connected;
    const endpoint = h.runtime.heldNetworkConfiguration(h.campaignId);
    expect(endpoint).not.toBeNull();
    expect(connected()).toBe(true);
    gm.runtime.refreshConnectionPresentation(gm.c);
    const original = await gm.runtime.project(gm.c);
    expect(original.base.availableActionKeys).toContain('NET-016::CTA::001');
    const back = (revision: number) =>
      ({
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: 'NET-016',
        actionKey: 'NET-016::CTA::001',
        expectedProjectionRevision: revision,
      }) as const;

    p.disconnect();
    await expect.poll(connected).toBe(false);
    expect(h.runtime.heldNetworkConfiguration(h.campaignId)).toEqual(endpoint);
    expect(h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
    gm.runtime.refreshConnectionPresentation(gm.c);
    const lost = await gm.runtime.project(gm.c);
    expect(lost.revisions).toEqual(original.revisions);
    expect(lost.base).toEqual(original.base);
    const currentNavigation = back(original.revisions.projectionRevision);
    await gm.send(currentNavigation);
    expect(gm.sent[0]).toMatchObject({
      messageType: 'projection.snapshot',
      presentation: {
        assignment: { correlationId: currentNavigation.navigationRequestId, reason: 'FORM_ACTION' },
        base: { formId: 'CMP-007' },
      },
    });

    const idle = await nav('CMP-007', 'CMP-007::CTA::001');
    gm.runtime.unwatch(gm.c);
    const stale = back(idle.revisions.projectionRevision);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = gm.gmScheduler.wire(gm.c, () => gate);
    try {
      gm.runtime.refreshConnectionPresentation(gm.c);
      const blocked = await gm.runtime.project(gm.c);
      expect(blocked.revisions).toEqual({
        ...idle.revisions,
        projectionRevision: idle.revisions.projectionRevision + 1,
      });
      expect(blocked.base.roleFilteredPayload['conflictingOperationPending']).toBe(true);
      expect(blocked.base.availableActionKeys).toEqual([]);
    } finally {
      release();
      await pending;
    }
    gm.runtime.refreshConnectionPresentation(gm.c);
    await gm.send(stale);
    expect(gm.sent[0]).toMatchObject({
      messageType: 'navigation.form-action.refusal',
      navigationRequestId: stale.navigationRequestId,
      refusal: { code: 'NAVIGATION_UNAVAILABLE' },
    });
    expect((await gm.runtime.project(gm.c)).base.formId).toBe('NET-016');
  }, 30000);
  it('opens the same GM context before admission and returns to QR/queue without inventing groups or a scene', async () => {
    const initial = await gm.runtime.project(gm.c);
    expect(initial.base).toMatchObject({
      formId: 'CMP-007',
      roleFilteredPayload: {
        contextId: h.gmLocalContextId,
        campaignId: h.campaignId,
        panelVariant: 'PRE_START',
        groups: [],
        activePeaceSceneOrNull: null,
        initialCampaignTimeOrNull: null,
        startPreflightStatus: 'ZERO_ACTIVE_PLAYERS',
      },
    });
    expect((await nav('CMP-007', 'CMP-007::CTA::004')).base.formId).toBe('GM-001');
    expect((await nav('GM-001', 'GM-001::CTA::006')).base.formId).toBe('GRP-001');
    await nav('GRP-001', 'GRP-001::CTA::009');
    await nav('GM-001', 'GM-001::CTA::013');
    expect((await nav('CMP-007', 'CMP-007::CTA::006')).base.formId).toBe('CMP-006');
    await nav('CMP-006', 'CMP-006::CTA::002');
    await nav('NET-017', 'NET-017::CTA::009');
    expect((await nav('CMP-006', 'CMP-006::CTA::001')).base.roleFilteredPayload).toMatchObject({
      groups: [],
      activePeaceSceneOrNull: null,
      initialCampaignTimeOrNull: null,
    });
  });
  describe('explicit initial time', () => {
    beforeEach(async () => {
      await nav('CMP-007', 'CMP-007::CTA::001');
    });
    it('saves the three explicit values, retains them through navigation, and replays the original receipt', async () => {
      const first = await gm.runtime.project(gm.c);
      expect(first.base.availableActionKeys).toEqual(['NET-016::CTA::001', 'NET-016::CTA::004']);
      const request = {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
        expectedRevisions: first.revisions,
        payload: {
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: first.base.roleFilteredPayload[
            'lobbySnapshotRevision'
          ] as string,
          dayNumber: 7,
          hour: 6,
          minute: 1,
        },
      } as const;
      await gm.send(request);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
      const receipt = structuredClone(gm.sent[0]);
      expect((await gm.runtime.project(gm.c)).base.roleFilteredPayload).toMatchObject({
        initialTimeInput: { dayNumber: null, hour: null, minute: null },
        initialCampaignTimeOrNull: { dayNumber: 7, hour: 6, minute: 1, campaignTimestamp: 9001 },
        startPreflightStatus: 'ZERO_ACTIVE_PLAYERS',
      });
      await nav('NET-016', 'NET-016::CTA::001');
      await nav('CMP-007', 'CMP-007::CTA::006');
      await nav('CMP-006', 'CMP-006::CTA::001');
      await nav('CMP-007', 'CMP-007::CTA::001');
      const before = h.db.serialize();
      await gm.send(request);
      expect(gm.sent[0]).toMatchObject({
        ...receipt,
        messageType: 'command.replay',
        lifecycleState: 'IDEMPOTENT_REPLAY',
      });
      expect(h.db.serialize().equals(before)).toBe(true);
    });
    it('refuses absent time fields and zero-PC Start without writing rows', async () => {
      const first = await gm.runtime.project(gm.c),
        before = h.db.serialize();
      const request = {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        role: 'gm',
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
        expectedRevisions: first.revisions,
        payload: {
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: first.base.roleFilteredPayload[
            'lobbySnapshotRevision'
          ] as string,
          dayNumber: 1,
          hour: 6,
        },
      } as const;
      await gm.send(request);
      expect(gm.sent[0]?.messageType).toBe('command.refusal');
      expect(h.db.serialize().equals(before)).toBe(true);
      await gm.send({
        ...request,
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-CAMPAIGN-START',
        payload: {
          campaignId: h.campaignId,
          expectedLobbySnapshotRevision: first.base.roleFilteredPayload[
            'lobbySnapshotRevision'
          ] as string,
          expectedReadinessRevision: 0,
        },
      });
      expect(gm.sent[0]?.messageType).toBe('command.refusal');
      expect(h.db.serialize().equals(before)).toBe(true);
    });
  });
};

const gmLifecycleCases = () => {
  let h: Awaited<ReturnType<typeof host>>, gm: ReturnType<typeof gmClient>;
  const current = async () => {
    const view = await gm.runtime.project(gm.c);
    return lifecycleProjection(view);
  };
  const nav = async (
    sourceFormId: FormActionIntentV2Message['sourceFormId'],
    actionKey: FormActionIntentV2Message['actionKey'],
  ) => {
    const view = await gm.campaign.project(gm.c);
    await gm.send({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId,
      actionKey,
      expectedProjectionRevision: view.revisions.projectionRevision,
    });
    expect(gm.sent[0]?.messageType, JSON.stringify(gm.sent)).toBe('projection.snapshot');
  };
  beforeEach(async () => {
    h = await host();
    gm = gmClient(h);
    gm.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
    ];
    await nav('CMP-006', 'CMP-006::CTA::001');
    await nav('CMP-007', 'CMP-007::CTA::003');
  });
  const checkpointRequest = (
    p: Awaited<ReturnType<typeof current>> | CampaignCheckpointHistoryView,
    hash?: string,
  ): FormActionIntentV2Message => ({
    messageType: 'navigation.form-action',
    protocolVersion: 2,
    sourceFormId: 'versions' in p ? 'CMP-010' : 'CMP-008',
    actionKey:
      'versions' in p ? (hash ? 'CMP-010::CTA::005' : 'CMP-010::CTA::001') : 'CMP-008::CTA::002',
    navigationRequestId: checkpointNavigationId(p, randomUUID(), hash),
    expectedProjectionRevision: p.projectionRevision,
  });
  const checkpointView = async (request: FormActionIntentV2Message) => {
    const [frame] = await gm.send(request);
    if (frame?.messageType !== 'projection.snapshot' || frame.protocolVersion !== 2)
      throw new Error('Expected authorized CMP-010 snapshot');
    expect(frame).toMatchObject({
      projectionRole: 'gm',
      presentation: {
        assignment: { reason: 'FORM_ACTION', correlationId: request.navigationRequestId },
        base: {
          formId: 'CMP-010',
          availableActionKeys: ['CMP-010::CTA::001', 'CMP-010::CTA::005'],
          routeBindings: [{ parameterIndex: 0, source: 'inherited', value: h.campaignId }],
        },
        layers: [],
      },
    });
    const { currentCampaignLifecycle, ...payload } = frame.presentation.base.roleFilteredPayload;
    expect(campaignLifecycleGmAnchorValue(currentCampaignLifecycle)).toMatchObject(frame.revisions);
    const p = campaignCheckpointHistoryValue(payload);
    expect(p).toMatchObject({
      ...frame.revisions,
      campaignId: h.campaignId,
      contextId: h.gmLocalContextId,
      projectionRevision: request.expectedProjectionRevision,
      replicas: [],
    });
    return p;
  };
  const expectCheckpointRefusal = (messages: readonly LocalNetworkHostMessage[]) => {
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      messageType: 'navigation.form-action.refusal',
      presentationUnchanged: true,
      refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      revisions: zero,
    });
    expect(JSON.stringify(messages)).not.toMatch(
      /roleFilteredPayload|versionHash|checkpointHash|receiptFrontier|privateOwner|masterProfileId|diagnostics/iu,
    );
  };
  const expectPrivateCheckpointRefusal = (messages: readonly LocalNetworkHostMessage[]) => {
    expect(messages).toEqual([
      {
        messageType: 'protocol.refusal',
        protocolVersion: 1,
        relatedCommandId: null,
        refusal: { code: 'UNRECOGNIZED', path: '$.checkpointContext', value: null },
      },
    ]);
  };
  it('reads and replays current and historical CMP-010 versions without a single SQLite change', async () => {
    const first = await current();
    const change = campaignLifecycleGmRequest(first, 'CMP-008::CTA::008', randomUUID(), {
      title: 'Вторая версия',
      descriptionOrNull: null,
      defaultFutureRollMode: 'MANUAL',
      network: first.networkForNextLaunch,
    });
    expect((await gm.send(change))[0]?.messageType).toBe('command.result');
    const parent = await gm.runtime.project(gm.c);
    const p = lifecycleProjection(parent);
    const bytes = h.db.serialize();
    const entry = checkpointRequest(p);
    const latest = await checkpointView(entry);
    expect(await checkpointView(entry)).toEqual(latest);
    expect(latest.selectedVersionOrNull).toEqual(latest.versions.at(-1));
    expect(latest.selectedVersionOrNull).toMatchObject({
      campaignStatus: 'PAUSED',
      checkpointHash: p.checkpointPreview.checkpointSha256,
      stateRevision: p.campaignRevision,
      timeState: 'UNSET',
      completeness: 'COMPLETE',
    });
    expect(latest.versions.length).toBeGreaterThan(1);
    const oldest = latest.versions[0]!;
    expect(oldest.checkpointHash).toBe(first.checkpointPreview.checkpointSha256);
    const select = checkpointRequest(latest, oldest.versionHash);
    const historical = await checkpointView(select);
    expect(historical.versions).toEqual(latest.versions);
    expect(historical.selectedVersionOrNull).toEqual(oldest);
    expect(await checkpointView(select)).toEqual(historical);
    expect((await gm.runtime.project(gm.c)).base.formId).toBe('CMP-010');
    expect((await gm.send(change))[0]?.messageType).toBe('command.refusal');
    expectCheckpointRefusal(await gm.send(entry));
    expectCheckpointRefusal(await gm.send(checkpointRequest(latest)));
    expectCheckpointRefusal(await gm.send(checkpointRequest(historical, '0'.repeat(64))));
    const back = checkpointRequest(historical);
    for (const request of [back, back]) {
      const [message] = await gm.send(request);
      expect(message).toMatchObject({
        messageType: 'projection.snapshot',
        revisions: parent.revisions,
        presentation: { base: parent.base, layers: [] },
      });
    }
    expectCheckpointRefusal(await gm.send(select));
    expect(h.db.serialize().equals(bytes)).toBe(true);
  });
  it('binds CMP-010 to one live GM connection and refuses changed scope, source, proof and revisions', async () => {
    const p = await current();
    const entry = checkpointRequest(p);
    const bytes = h.db.serialize();
    const sibling = gmClient(h);
    sibling.c.executableReview = [...gm.c.executableReview!];
    const siblingParent = lifecycleProjection(await sibling.runtime.project(sibling.c));
    expect(siblingParent.checkpointInspection).not.toBe(p.checkpointInspection);
    expectPrivateCheckpointRefusal(await sibling.send(entry));
    expectPrivateCheckpointRefusal(
      await gm.send(checkpointRequest({ ...p, campaignId: randomUUID() })),
    );
    expectPrivateCheckpointRefusal(
      await gm.send(checkpointRequest({ ...p, contextId: randomUUID() })),
    );
    expectPrivateCheckpointRefusal(
      await gm.send(checkpointRequest({ ...p, checkpointInspection: '0'.repeat(64) })),
    );
    expectPrivateCheckpointRefusal(
      await gm.send({ ...entry, expectedProjectionRevision: p.projectionRevision - 1 }),
    );
    expectPrivateCheckpointRefusal(await gm.send({ ...entry, sourceFormId: 'NET-024' }));
    const view = await checkpointView(entry);
    gm.runtime.unwatch(gm.c);
    const after = await current();
    expect(after.checkpointInspection).not.toBe(p.checkpointInspection);
    expectPrivateCheckpointRefusal(await gm.send(checkpointRequest(view)));
    expectPrivateCheckpointRefusal(await gm.send(entry));
    const fresh = await checkpointView(checkpointRequest(after));
    expect(fresh.versions).toEqual(view.versions);
    expect(h.db.serialize().equals(bytes)).toBe(true);
  });
  it('keeps a passive poll immediately ahead of a queued checkpoint read from writing a GM event', async () => {
    gm.runtime.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      gm = gmClient(h);
      gm.c.executableReview = [
        ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
        ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
      ];
      const request = checkpointRequest(await current());
      const notices: LocalNetworkHostMessage[] = [];
      gm.runtime.watch(gm.c, (notice) => notices.push(notice));
      const bytes = h.db.serialize();
      const count = () => h.db.prepare('SELECT COUNT(*) AS n FROM gm_request_queue_event').get();
      const before = count();
      // The tick schedules the real poll. Enqueue the wire frame before its
      // microtask runs so both are visible in the scheduler at the same time.
      vi.advanceTimersByTime(1000);
      const pending = gm.send(request);
      expect(gm.gmScheduler.pendingCounts(h.campaignId)).toEqual({
        queuedCommandCount: 1,
        executingCommandCount: 0,
      });
      const [reply] = await pending;
      expect(count()).toEqual(before);
      expect(h.db.serialize().equals(bytes)).toBe(true);
      expect(notices).toEqual([]);
      expect(reply).toMatchObject({
        messageType: 'projection.snapshot',
        presentation: { base: { formId: 'CMP-010' } },
      });
    } finally {
      gm.runtime.close();
      vi.useRealTimers();
    }
  });
  it.each([
    { cursor: 'CMP-008', withWork: false },
    { cursor: 'CMP-008', withWork: true },
    { cursor: 'CMP-007', withWork: false },
    { cursor: 'NET-017', withWork: false },
  ] as const)(
    'keeps a sibling resume ahead of a checkpoint read consistent on $cursor with other queued GM work = $withWork',
    async ({ cursor, withWork }) => {
      gm.runtime.close();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        gm = gmClient(h);
        gm.c.executableReview = [
          ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
          ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
        ];
        const parent = await current();
        const request = checkpointRequest(parent);
        // A delayed request can still be queued after the shared GM cursor
        // has left the signed settings. It must not change the new panel.
        if (cursor !== 'CMP-008') await nav('CMP-008', 'CMP-008::CTA::009');
        if (cursor === 'NET-017') {
          gm.observeHostLocalGm(() => true);
          await nav('CMP-007', 'CMP-007::CTA::006');
          await nav('CMP-006', 'CMP-006::CTA::002');
        }
        const previous = cursor === 'CMP-008' ? null : await gm.runtime.project(gm.c);
        const sibling = { ...gm.c };
        const inspection: LocalNetworkHostMessage[] = [];
        const bytes = h.db.serialize();
        const count = () => h.db.prepare('SELECT COUNT(*) AS n FROM gm_request_queue_event').get();
        const before = count();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const held = gm.gmScheduler.wire(gm.c, () => gate);
        const reconnectRequestId = randomUUID();
        const resume = gm.campaignFrame(
          {
            messageType: 'campaign.local-context.resume',
            protocolVersion: 3,
            gmLocalContextId: h.gmLocalContextId,
            reconnectRequestId,
            knownRevisions: vector(gm.view()),
            supportedWorkflowCommandIds: gm.c.executableReview,
            unacknowledgedCommandIds: [],
          },
          sibling,
        );
        const read = gm.runtime.handle(request, gm.c, (message) => inspection.push(message));
        const work = withWork
          ? gm.gmScheduler.wire(sibling, () => gm.runtime.project(sibling))
          : null;
        const pending = gm.gmScheduler.pendingCounts(h.campaignId);
        release();
        expect(pending).toEqual({ queuedCommandCount: withWork ? 4 : 3, executingCommandCount: 0 });
        await Promise.all([held, resume, read, work]);
        const resumed = gm.sent.at(-1);
        expect(resumed).toMatchObject({
          messageType: 'projection.snapshot',
          projectionRole: 'gm',
          presentation: {
            assignment: { reason: 'RECONNECT', correlationId: reconnectRequestId },
            base: { formId: cursor },
          },
        });
        if (resumed?.messageType !== 'projection.snapshot' || resumed.protocolVersion !== 2)
          throw new Error('Missing resumed GM panel');
        const payload = resumed.presentation.base.roleFilteredPayload;
        if (!previous) expect(payload['pendingOperationCount']).toBe(withWork ? 1 : 0);
        if (withWork) {
          expect(payload['safeBoundary']).toBe(false);
          expect(payload['checkpointInspection']).toBeUndefined();
          expect(count()).not.toEqual(before);
          expectPrivateCheckpointRefusal(inspection);
          return;
        }
        if (previous) {
          expectPrivateCheckpointRefusal(inspection);
          expect(resumed.revisions).toEqual(previous.revisions);
          expect(resumed.presentation.base).toEqual(previous.base);
        } else {
          expect(resumed.revisions.projectionRevision).toBe(parent.projectionRevision);
          expect(payload['checkpointInspection']).toMatch(/^[a-f0-9]{64}$/u);
          expect(payload['checkpointInspection']).not.toBe(parent.checkpointInspection);
          expect(inspection).toHaveLength(1);
          expect(inspection[0]).toMatchObject({
            messageType: 'projection.snapshot',
            revisions: resumed.revisions,
            presentation: {
              assignment: { correlationId: request.navigationRequestId },
              base: { formId: 'CMP-010' },
            },
          });
        }
        expect(count()).toEqual(before);
        const notices: LocalNetworkHostMessage[] = [];
        gm.runtime.watch(sibling, (message) => notices.push(message));
        await vi.advanceTimersByTimeAsync(1000);
        expect(notices[0]).toMatchObject({
          revisions: resumed.revisions,
          presentation: { base: resumed.presentation.base },
        });
        expect(count()).toEqual(before);
        expect(h.db.serialize().equals(bytes)).toBe(true);
      } finally {
        gm.runtime.close();
        vi.useRealTimers();
      }
    },
  );
  it.each([
    { source: 'CMP-008', action: 'CMP-008::CTA::009', cancel: null },
    { source: 'CMP-014', action: 'CMP-014::CTA::001', cancel: 'CMP-014::CTA::003' },
    { source: 'CMP-015', action: 'CMP-015::CTA::001', cancel: 'CMP-015::CTA::004' },
  ] as const)(
    'counts a queued checkpoint read for a fresh $action without blocking Cancel or replay',
    async ({ source, action, cancel }) => {
      const sibling = { ...gm.c };
      const parent = lifecycleProjection(await gm.runtime.project(sibling));
      const inspection = checkpointRequest(parent);
      if (source !== 'CMP-008')
        await nav('CMP-008', source === 'CMP-014' ? 'CMP-008::CTA::005' : 'CMP-008::CTA::006');
      const view = await gm.runtime.project(gm.c);
      const active = view.layers?.at(-1) ?? view.base;
      expect(active.formId).toBe(source);
      expect(active.availableActionKeys).toContain(action);
      const request: FormActionIntentV2Message = {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: source,
        actionKey: action,
        expectedProjectionRevision: view.revisions.projectionRevision,
      };
      const followedByInspection = async (intent: FormActionIntentV2Message) => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const navigation: LocalNetworkHostMessage[] = [];
        const reads: LocalNetworkHostMessage[] = [];
        const held = gm.gmScheduler.wire(gm.c, () => gate);
        const move = gm.runtime.handle(intent, gm.c, (message) => navigation.push(message));
        const read = gm.runtime.handle(inspection, sibling, (message) => reads.push(message));
        const pending = gm.gmScheduler.pendingCounts(h.campaignId);
        release();
        expect(pending).toEqual({ queuedCommandCount: 3, executingCommandCount: 0 });
        await Promise.all([held, move, read]);
        return { navigation, reads };
      };
      const bytes = h.db.serialize();
      const refused = await followedByInspection(request);
      expect(refused.navigation).toHaveLength(1);
      expect(refused.navigation[0]).toMatchObject({
        messageType: 'navigation.form-action.refusal',
        navigationRequestId: request.navigationRequestId,
        presentationUnchanged: true,
        refusal: { code: 'NAVIGATION_UNAVAILABLE' },
      });
      expect(h.db.serialize().equals(bytes)).toBe(true);
      if (cancel !== null) {
        // The signed inspection predates the dialog. Even a stale read is
        // pending until dequeued, but the explicit Cancel remains available.
        expectPrivateCheckpointRefusal(refused.reads);
        const cancelled = await followedByInspection({
          ...request,
          navigationRequestId: randomUUID(),
          actionKey: cancel,
        });
        expect(cancelled.navigation[0]).toMatchObject({
          messageType: 'projection.snapshot',
          presentation: { base: { formId: 'CMP-008' }, layers: [] },
        });
        expectPrivateCheckpointRefusal(cancelled.reads);
        return;
      }
      expect(refused.reads[0]).toMatchObject({
        messageType: 'projection.snapshot',
        presentation: { base: { formId: 'CMP-010' } },
      });
      gm.runtime.unwatch(sibling);
      const [committed] = await gm.send(request);
      expect(committed).toMatchObject({
        messageType: 'projection.snapshot',
        presentation: { base: { formId: 'CMP-007' } },
      });
      const after = h.db.serialize();
      const replay = await followedByInspection(request);
      expect(replay.navigation).toEqual([committed]);
      expectPrivateCheckpointRefusal(replay.reads);
      expect(h.db.serialize().equals(after)).toBe(true);
    },
  );
  it('resumes the authorized sibling poll after every refused checkpoint read', async () => {
    gm.runtime.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      gm = gmClient(h);
      gm.c.executableReview = [
        ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
        ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
      ];
      const request = checkpointRequest(await current());
      const stale = {
        ...request,
        expectedProjectionRevision: request.expectedProjectionRevision - 1,
      };
      const sibling = { ...gm.c };
      const bytes = h.db.serialize();
      for (let attempt = 0; attempt < 2; attempt++) {
        const notices: LocalNetworkHostMessage[] = [];
        gm.runtime.watch(sibling, (notice) => notices.push(notice));
        vi.advanceTimersByTime(1000);
        expectPrivateCheckpointRefusal(await gm.send(stale));
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({
          messageType: 'projection.snapshot',
          projectionRole: 'gm',
          presentation: {
            assignment: { reason: 'HOST_SYSTEM_EVENT' },
            base: { formId: 'CMP-008', roleFilteredPayload: { pendingOperationCount: 0 } },
          },
        });
        expect(h.db.serialize().equals(bytes)).toBe(true);
      }
    } finally {
      gm.runtime.close();
      vi.useRealTimers();
    }
  });
  it.each(['WAITING', 'TRUST_ERROR', 'NESTED_TRUST_ERROR'] as const)(
    'withdraws only the open checkpoint transport on a passive poll with %s',
    async (fault) => {
      gm.runtime.close();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        gm = gmClient(h);
        gm.c.executableReview = [
          ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
          ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
        ];
        const view = await checkpointView(checkpointRequest(await current()));
        const bytes = h.db.serialize();
        const sibling = { ...gm.c };
        const notices: LocalNetworkHostMessage[] = [];
        gm.runtime.watch(sibling, (message) => notices.push(message));
        const send = vi.fn<(message: LocalNetworkHostMessage) => void>();
        gm.runtime.watch(gm.c, send);
        let checks = 0;
        const trust = vi.spyOn(gm.c, 'trusted').mockImplementation(() => {
          if (fault === 'WAITING') return false;
          if (fault === 'NESTED_TRUST_ERROR' && ++checks === 1) return true;
          throw new Error('GM origin unavailable');
        });
        try {
          await vi.advanceTimersByTimeAsync(1000);
          expect(gm.retireCheckpoint).toHaveBeenCalledTimes(1);
          expect(gm.retireCheckpoint.mock.calls[0]?.[0]).toBe(gm.c);
          expect(send).not.toHaveBeenCalled();
          expect(notices[0]).toMatchObject({
            messageType: 'projection.snapshot',
            presentation: { base: { formId: 'CMP-008' } },
          });
          expect(JSON.stringify(notices)).not.toContain(view.versions[0]!.versionHash);
          await vi.advanceTimersByTimeAsync(1000);
          expect(gm.retireCheckpoint).toHaveBeenCalledTimes(1);
        } finally {
          trust.mockRestore();
        }
        expectPrivateCheckpointRefusal(await gm.send(checkpointRequest(view)));
        expect((await current()).checkpointInspection).not.toBe(view.checkpointInspection);
        expect(h.db.serialize().equals(bytes)).toBe(true);
      } finally {
        gm.runtime.close();
        vi.useRealTimers();
      }
    },
  );
  it('rechecks GM authority after waiting for the real scheduler before issuing a checkpoint', async () => {
    const p = await current();
    const entry = checkpointRequest(p);
    const bytes = h.db.serialize();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = gm.gmScheduler.wire(gm.c, () => wait);
    const pending = gm.send(entry);
    const trust = vi.spyOn(gm.c, 'trusted').mockReturnValue(false);
    try {
      release();
      await held;
      expectPrivateCheckpointRefusal(await pending);
    } finally {
      trust.mockRestore();
    }
    expect(h.db.serialize().equals(bytes)).toBe(true);
  });
  it('refuses a corrupted saved checkpoint on selection, replay and fresh entry without repair', async () => {
    const p = await current();
    const entry = checkpointRequest(p);
    const view = await checkpointView(entry);
    const version = view.versions[0]!;
    expect(
      h.db
        .prepare(
          "UPDATE campaign_checkpoint_version SET record_json=record_json || ' ' WHERE campaign_id=? AND version_index=?",
        )
        .run(h.campaignId, version.versionIndex).changes,
    ).toBe(1);
    const damaged = h.db.serialize();
    expectCheckpointRefusal(await gm.send(checkpointRequest(view, version.versionHash)));
    expectCheckpointRefusal(await gm.send(entry));
    gm.runtime.unwatch(gm.c);
    expectCheckpointRefusal(await gm.send(checkpointRequest(await current())));
    expect(h.db.serialize().equals(damaged)).toBe(true);
  });
  it.each(['RESOLVED', 'REJECTED'] as const)(
    'leaves a full GM polling interval after slow %s work and stops scheduling after close',
    async (outcome) => {
      gm.runtime.close();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let began!: () => void;
      const firstPoll = new Promise<void>((resolve) => {
        began = resolve;
      });
      let releaseClosed!: () => void;
      const heldAcrossClose = new Promise<void>((resolve) => {
        releaseClosed = resolve;
      });
      let secondRefreshCompleted = false;
      const active: { poll: Promise<unknown> | null } = { poll: null };
      let pollSpy: { mockRestore(): void; mock: { calls: unknown[][] } } | undefined;
      try {
        gm = gmClient(h);
        const poll = gm.gmScheduler.poll.bind(gm.gmScheduler);
        let first = true;
        pollSpy = vi.spyOn(gm.gmScheduler, 'poll').mockImplementation(function <T>(
          run: () => Promise<T>,
        ): Promise<T> {
          const hold = first;
          first = false;
          const result = poll(async () => {
            // Keep the real GM projection, SQLite reads and serialized scheduler.
            const value = await run();
            if (hold) {
              began();
              await held;
            } else {
              secondRefreshCompleted = true;
              await heldAcrossClose;
            }
            if (outcome === 'REJECTED') throw Error('Simulated failed GM poll settlement');
            return value;
          });
          active.poll = result;
          return result;
        });
        await vi.advanceTimersByTimeAsync(1000);
        expect(pollSpy.mock.calls).toHaveLength(0);
        gm.runtime.watch(gm.c, (message) => gm.sent.push(message));
        await vi.advanceTimersByTimeAsync(1000);
        await firstPoll;
        expect(gm.sent).toContainEqual(
          expect.objectContaining({ messageType: 'projection.snapshot', projectionRole: 'gm' }),
        );
        await vi.advanceTimersByTimeAsync(3500);
        expect(pollSpy.mock.calls).toHaveLength(1);
        release();
        await active.poll?.catch(() => {});
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(999);
        expect(pollSpy.mock.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(pollSpy.mock.calls).toHaveLength(2);
        expect(secondRefreshCompleted).toBe(true);
        // Settle the real second refresh only after close, covering its late rearm branch.
        gm.runtime.close();
        releaseClosed();
        if (outcome === 'REJECTED')
          await expect(active.poll).rejects.toThrow('Simulated failed GM poll settlement');
        else await active.poll;
        await vi.advanceTimersByTimeAsync(5000);
        expect(pollSpy.mock.calls).toHaveLength(2);
        // Runtime close does not own the supplied command scheduler.
        await expect(gm.gmScheduler.wire(gm.c, () => Promise.resolve('available'))).resolves.toBe(
          'available',
        );
      } finally {
        release();
        releaseClosed();
        await active.poll?.catch(() => {});
        gm.runtime.close();
        pollSpy?.mockRestore();
        vi.useRealTimers();
      }
    },
  );
  it.each(['REVOKED', 'CORRUPT_EVENT'] as const)(
    'fences lifecycle navigation publication after commit when %s',
    async (fault) => {
      const view = await gm.runtime.project(gm.c);
      const request: FormActionIntentV2Message = {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: 'CMP-008',
        actionKey: 'CMP-008::CTA::007',
        expectedProjectionRevision: view.revisions.projectionRevision,
      };
      let queued = false,
        injected = false,
        revoked = false,
        insideTransaction = true;
      let changedRows = 0,
        faultBytes: Buffer | null = null;
      const originalTrust = gm.c.trusted;
      const trust = vi.spyOn(gm.c, 'trusted').mockImplementation(() => {
        if (
          !queued &&
          h.db
            .prepare('SELECT 1 FROM gm_request_queue_event WHERE event_id=?')
            .get(request.navigationRequestId) !== undefined
        ) {
          queued = true;
          queueMicrotask(() => {
            insideTransaction = h.db.inTransaction;
            if (fault === 'REVOKED') revoked = true;
            else
              changedRows = h.db
                .prepare('UPDATE gm_request_queue_event SET record_sha256=? WHERE event_id=?')
                .run('0'.repeat(64), request.navigationRequestId).changes;
            injected = true;
            faultBytes = h.db.serialize();
          });
        }
        return originalTrust() && !revoked;
      });
      try {
        await expect(gm.send(request)).rejects.toThrow(
          'Network publication failed after durable acknowledgement',
        );
        expect(injected).toBe(true);
        expect(insideTransaction).toBe(false);
        expect(changedRows).toBe(fault === 'CORRUPT_EVENT' ? 1 : 0);
        expect(gm.sent).toEqual([]);
        expect(
          h.db
            .prepare('SELECT COUNT(*) AS n FROM gm_request_queue_event WHERE event_id=?')
            .get(request.navigationRequestId),
        ).toEqual({ n: 1 });
        expect(faultBytes).not.toBeNull();
        expect(h.db.serialize().equals(faultBytes!)).toBe(true);
      } finally {
        trust.mockRestore();
      }
    },
  );
  it('binds a committed navigation to its original scope when another valid GM context becomes current', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'network-nav-scope-'));
    dirs.push(dir);
    const path = join(dir, 'host.sqlite');
    const first = await host({ path }),
      second = await host({ path });
    const client = gmClient(first);
    client.c.executableReview = [
      ...NETWORK_GM_REQUEST_REVIEW_WORKFLOW_IDS,
      ...CAMPAIGN_LIFECYCLE_WORKFLOW_IDS,
    ];
    for (const [sourceFormId, actionKey] of [
      ['CMP-006', 'CMP-006::CTA::001'],
      ['CMP-007', 'CMP-007::CTA::003'],
    ] as const) {
      const p = await client.campaign.project(client.c);
      await client.send({
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId,
        actionKey,
        expectedProjectionRevision: p.revisions.projectionRevision,
      });
      expect(client.sent[0]?.messageType).toBe('projection.snapshot');
    }
    client.c.gmLocalContextId = second.gmLocalContextId;
    const foreign = await client.runtime.project(client.c);
    expect(foreign.base.formId).toBe('CMP-006');
    expect(foreign.base.roleFilteredPayload).toMatchObject({
      gmLocalContextId: second.gmLocalContextId,
      campaignId: second.campaignId,
    });
    client.c.gmLocalContextId = first.gmLocalContextId;
    const view = await client.runtime.project(client.c);
    const request: FormActionIntentV2Message = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId: 'CMP-008',
      actionKey: 'CMP-008::CTA::007',
      expectedProjectionRevision: view.revisions.projectionRevision,
    };
    let queued = false,
      switched = false,
      committedBytes: Buffer | null = null;
    const originalTrust = client.c.trusted;
    const trust = vi.spyOn(client.c, 'trusted').mockImplementation(() => {
      if (
        !queued &&
        first.db
          .prepare('SELECT 1 FROM gm_request_queue_event WHERE event_id=?')
          .get(request.navigationRequestId) !== undefined
      ) {
        queued = true;
        queueMicrotask(() => {
          client.c.gmLocalContextId = second.gmLocalContextId;
          switched = true;
          committedBytes = first.db.serialize();
        });
      }
      return originalTrust();
    });
    try {
      await expect(client.send(request)).rejects.toThrow(
        'Network publication failed after durable acknowledgement',
      );
      expect(switched).toBe(true);
      expect(client.sent).toEqual([]);
      expect(
        first.db
          .prepare('SELECT COUNT(*) AS n FROM gm_request_queue_event WHERE event_id=?')
          .get(request.navigationRequestId),
      ).toEqual({ n: 1 });
      expect(committedBytes).not.toBeNull();
      expect(first.db.serialize().equals(committedBytes!)).toBe(true);
    } finally {
      trust.mockRestore();
      client.c.gmLocalContextId = first.gmLocalContextId;
    }
  });
  it('keeps read-only navigation usable while a real staged transfer blocks lifecycle writes', async () => {
    const inspection = checkpointRequest(await current());
    const { p, peer } = await stageDeviceRequest(h);
    try {
      expect((await current()).checkpointInspection).toBeUndefined();
      expectPrivateCheckpointRefusal(await gm.send(inspection));
      await nav('CMP-008', 'CMP-008::CTA::005');
      const busy = await current();
      expect(busy).toMatchObject({ safeBoundary: false, pendingOperationCount: 1 });
      const refused = campaignLifecycleGmRequest(busy, 'CMP-014::CTA::002', randomUUID(), {
        newCapacity: 2,
      });
      const bytes = h.db.serialize();
      await gm.send(refused);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
      expect(h.db.serialize().equals(bytes)).toBe(true);
      await nav('CMP-014', 'CMP-014::CTA::003');
      await nav('CMP-008', 'CMP-008::CTA::007');
      const devices = await current();
      expect(devices.devices).toContainEqual(
        expect.objectContaining({ deviceId: p.scope().ownerDeviceId, pendingOwnedCommandCount: 1 }),
      );
      const disconnect = campaignLifecycleGmRequest(devices, 'NET-023::CTA::002', randomUUID(), {
        deviceId: p.scope().ownerDeviceId,
        selectedControllerSeatOrNull: null,
        reason: 'Still uploading',
      });
      const beforeDisconnect = h.db.serialize();
      await gm.send(disconnect);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
      expect(h.db.serialize().equals(beforeDisconnect)).toBe(true);
      peer.close();
      await expect
        .poll(() => h.runtime.operationCounts(h.campaignId).pendingOperationCount)
        .toBe(0);
    } finally {
      peer.close();
    }
  });
  it('ignores a delayed authenticated reply from the previous reconnect locator without a write', async () => {
    const { p } = await submittedPlayer(h);
    p.disconnect();
    const scope = p.scope(),
      address = parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin;
    let received!: () => void,
      release!: () => void,
      delayNext = false;
    const arrived = new Promise<void>((resolve) => {
      received = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const connect = peerChannelModule.connectCampaignPeerChannel;
    const spy = vi
      .spyOn(peerChannelModule, 'connectCampaignPeerChannel')
      .mockImplementationOnce(async (...args) => {
        const channel = await connect(...args);
        return {
          ...channel,
          get closed() {
            return channel.closed;
          },
          get needsHostPin() {
            return channel.needsHostPin;
          },
          confirmHostPin: channel.confirmHostPin.bind(channel),
          close: channel.close.bind(channel),
          async call(...input) {
            const response = await channel.call(...input);
            if (delayNext) {
              delayNext = false;
              received();
              await gate;
            }
            return response;
          },
        };
      });
    const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
    try {
      await peer.reconnect(scope, address, h.campaignId);
      await peer.readConnection(scope, () => {});
      const intent = {
        commandId: randomUUID(),
        expectedConnectionRevision: readLocalCampaignConnection(p.db, scope).revision,
        canonicalOrigin: address,
        disconnectCommandIdOrNull: null,
      };
      prepareLocalCampaignReconnect(p.db, scope, intent, () => {});
      delayNext = true;
      const delayed = peer
        .readConnection(scope, () => {})
        .then(
          () => null,
          (error: unknown) => error,
        );
      await arrived;
      replaceLocalCampaignReconnectLocator(
        p.db,
        scope,
        randomUUID(),
        {
          commandId: intent.commandId,
          expectedConnectionRevision: readLocalCampaignConnection(p.db, scope).revision,
          canonicalOrigin: 'http://127.0.0.1:1',
        },
        () => {},
      );
      const bytes = p.db.serialize();
      release();
      expect(await delayed).toBeInstanceOf(Error);
      expect(p.db.serialize().equals(bytes)).toBe(true);
      expect(readLocalCampaignConnection(p.db, scope).pendingOrNull?.commandId).toBe(
        intent.commandId,
      );
    } finally {
      release();
      spy.mockRestore();
      peer.close();
    }
  });
  it('commits settings to the existing campaign, keeps the held endpoint/birth, and replays the same receipt', async () => {
    const p = await current(),
      birth = readHostedCampaignCreationOrigin(h.db, h.campaignId, h.validate);
    const request = campaignLifecycleGmRequest(p, 'CMP-008::CTA::008', randomUUID(), {
      title: 'Изменённое название',
      descriptionOrNull: 'Настройки будущих бросков',
      defaultFutureRollMode: 'MANUAL',
      network: p.networkForNextLaunch,
    });
    await gm.send(request);
    expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    const receipt = structuredClone(gm.sent[0]);
    expect(await current()).toMatchObject({
      title: 'Изменённое название',
      settingsRevision: 1,
      campaignStatus: 'PAUSED',
      firstStartCompleted: false,
      defaultFutureRollMode: 'MANUAL',
      activeListenerEndpointOrNull: p.activeListenerEndpointOrNull,
      clockMode: null,
    });
    expect(readHostedCampaignCreationOrigin(h.db, h.campaignId, h.validate)).toEqual(birth);
    const bytes = h.db.serialize();
    await gm.send(request);
    expect(gm.sent[0]).toEqual({
      ...receipt,
      messageType: 'command.replay',
      lifecycleState: 'IDEMPOTENT_REPLAY',
    });
    expect(h.db.serialize().equals(bytes)).toBe(true);
    await nav('CMP-008', 'CMP-008::CTA::009');
    expect((await gm.runtime.project(gm.c)).base.roleFilteredPayload).toMatchObject({
      title: 'Изменённое название',
      descriptionOrNull: 'Настройки будущих бросков',
      groups: [],
      activePeaceSceneOrNull: null,
    });
  });
  it.each(['REVOKED', 'CORRUPT_HEAD', 'CORRUPT_APPLICATION'] as const)(
    'fences WATCH publication after a real status response when %s',
    async (fault) => {
      const { p } = await submittedPlayer(h);
      expect(p.sent.some((m) => m.messageType === 'network.peer-state')).toBe(false);
      const message: CampaignPeerControlV3Message = {
        messageType: 'network.peer-control',
        protocolVersion: 3,
        requestId: randomUUID(),
        contextId: p.c.contextId!,
        networkScopeId: p.scope().networkScopeId,
        expectedRevisions: vector(p.state()),
        operation: 'WATCH',
        expectedConnectionRevision: null,
        commandIdOrNull: null,
        endpointOrNull: null,
      };
      const peer = p.peerForTest,
        read = peer.readConnection.bind(peer);
      let injected = false,
        faultBytes: Buffer | null = null;
      const spy = vi.spyOn(peer, 'readConnection').mockImplementationOnce(async (...args) => {
        const result = await read(...args);
        expect(result).toBeDefined();
        if (fault === 'REVOKED') p.revoke();
        else {
          const sql =
            fault === 'CORRUPT_HEAD'
              ? 'UPDATE local_campaign_connection_head SET record_sha256=? WHERE network_scope_id=?'
              : 'UPDATE local_network_application SET record_sha256=? WHERE network_scope_id=?';
          expect(p.db.prepare(sql).run('0'.repeat(64), p.scope().networkScopeId).changes).toBe(1);
        }
        faultBytes = p.db.serialize();
        injected = true;
        return result;
      });
      try {
        if (fault === 'REVOKED') {
          await p.send(message);
          expect(p.sent).toEqual([expect.objectContaining({ messageType: 'protocol.refusal' })]);
        } else {
          await expect(p.send(message)).rejects.toThrow();
          expect(p.sent).toEqual([]);
        }
        expect(injected).toBe(true);
        expect(faultBytes).not.toBeNull();
        expect(p.db.serialize().equals(faultBytes!)).toBe(true);
      } finally {
        spy.mockRestore();
      }
    },
  );
  it('preserves guard rejection before async entry and rolls back hostile observation callbacks', async () => {
    const { p } = await submittedPlayer(h);
    p.disconnect();
    const scope = p.scope(),
      address = parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin;
    const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
    try {
      await peer.reconnect(scope, address, h.campaignId);
      await peer.readConnection(scope, () => {});
      let entered = false;
      const guards: ((state: localConnectionStore.LocalCampaignConnection) => void)[] = [
        async () => {
          entered = true;
          await Promise.resolve();
        },
        () => Promise.resolve(),
        (state) => {
          Object.assign(state, { revision: state.revision + 1 });
        },
        () => {
          p.db.exec('CREATE TABLE forbidden_peer_guard (x INTEGER)');
        },
      ];
      const bytes = p.db.serialize();
      for (const guard of guards) {
        await expect(peer.readConnection(scope, guard)).rejects.toThrow();
        expect(p.db.serialize().equals(bytes)).toBe(true);
      }
      expect(entered).toBe(false);
    } finally {
      peer.close();
    }
  });
  describe('explicit browser peer continuation', () => {
    let p: Awaited<ReturnType<typeof client>>;
    const state = () => {
      const message = p.sent.findLast((m) => m.messageType === 'network.peer-state');
      if (message === undefined) throw Error('Missing peer state: ' + JSON.stringify(p.sent));
      expect(encodeHostMessageV3(message, vocabulary).ok).toBe(true);
      return campaignPeerStateValue(message);
    };
    const watch = (): CampaignPeerControlV3Message => ({
      messageType: 'network.peer-control',
      protocolVersion: 3,
      requestId: randomUUID(),
      contextId: p.c.contextId!,
      networkScopeId: p.scope().networkScopeId,
      expectedRevisions: vector(p.state()),
      operation: 'WATCH',
      expectedConnectionRevision: null,
      commandIdOrNull: null,
      endpointOrNull: null,
    });
    beforeEach(async () => {
      ({ p } = await submittedPlayer(h));
      expect(p.sent.some((m) => m.messageType === 'network.peer-state')).toBe(false);
      await p.send(watch());
      expect(state()).toMatchObject({
        connectionState: 'CONNECTED',
        formOrNull: null,
        statusOrNull: {
          campaignStatus: 'PAUSED',
          firstStartCompleted: false,
          disconnectOrNull: null,
        },
      });
    });
    it('rejects a foreign context without a write or own continuation disclosure', async () => {
      const bytes = p.db.serialize();
      await p.send({ ...watch(), contextId: randomUUID() });
      expect(p.sent).toEqual([expect.objectContaining({ messageType: 'protocol.refusal' })]);
      expect(p.db.serialize().equals(bytes)).toBe(true);
    });
    it('retires the peer watch when real CANCEL returns to NET003', async () => {
      await p.replace('CANCEL_REASON', { cancelReason: 'Отменить ожидание' });
      const request = p.state().requestOrNull!;
      await p.command('UI-CMD-DEVICE-REQUEST-CANCEL', {
        requestId: request.requestId,
        technicalSessionId: request.technicalSessionId,
        requestRevision: request.requestRevision,
        reason: 'Отменить ожидание',
      });
      expect(p.state().formId).toBe('NET-003');
      p.sent.length = 0;
      // A full real poll interval must not republish the retired subscription.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(p.sent.some((m) => m.messageType === 'network.peer-state')).toBe(false);
    });
    describe('after the actual GM disconnect', () => {
      let original: ReturnType<typeof p.state>;
      let request: NonNullable<ReturnType<typeof p.state>['requestOrNull']>;
      let initialCopies: unknown[];
      let attempt: string;
      let retry: CampaignPeerControlV3Message;
      beforeEach(async () => {
        original = p.state();
        request = original.requestOrNull!;
        initialCopies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
        await nav('CMP-008', 'CMP-008::CTA::007');
        const disconnect = campaignLifecycleGmRequest(
          await current(),
          'NET-023::CTA::002',
          randomUUID(),
          {
            deviceId: p.scope().ownerDeviceId,
            selectedControllerSeatOrNull: null,
            reason: 'Повторите подключение вручную',
          },
        );
        let acknowledge!: () => void;
        const disconnected = new Promise<void>((resolve) => {
          acknowledge = resolve;
        });
        const push = p.sent.push.bind(p.sent);
        const publication = vi.spyOn(p.sent, 'push').mockImplementation((...messages) => {
          const size = push(...messages);
          if (
            messages.some(
              (message) =>
                message.messageType === 'network.peer-state' &&
                message.connectionState === 'DISCONNECTED',
            )
          )
            acknowledge();
          return size;
        });
        try {
          await gm.send(disconnect);
          expect(gm.sent[0]?.messageType).toBe('command.result');
          // Await the actual authenticated publication under the unchanged test deadline.
          await disconnected;
        } finally {
          publication.mockRestore();
        }
        const blocked = state();
        expect(blocked.formOrNull).toMatchObject({
          formId: 'NET-009',
          availableActionKeys: ['NET-009::CTA::001'],
          fields: { resumeContextHint: 'NET-005' },
        });
        expect(blocked.statusOrNull?.disconnectOrNull?.reason).toBe(
          'Повторите подключение вручную',
        );
        attempt = blocked.formOrNull!.fields['commandId'] as string;
        retry = {
          ...watch(),
          operation: 'RETRY',
          expectedConnectionRevision: blocked.connectionRevision,
          commandIdOrNull: attempt,
          endpointOrNull: { hostAddress: '127.0.0.1', hostPort: h.port },
        };
      });
      it('polls authenticated status without admission recovery while the disconnect gate stays closed', async () => {
        const peer = p.peerForTest,
          read = peer.readConnection.bind(peer);
        let observed!: () => void;
        const nextStatus = new Promise<void>((resolve) => {
          observed = resolve;
        });
        const reads = vi.spyOn(peer, 'readConnection').mockImplementation(async (...args) => {
          const status = await read(...args);
          if (status.disconnectOrNull?.retryReceiptOrNull === null) observed();
          return status;
        });
        const recovery = vi.spyOn(peer, 'recover');
        try {
          await nextStatus;
          // The control queues behind the whole actual polling tick, including owner refresh.
          await p.send(watch());
          expect(recovery).not.toHaveBeenCalled();
          expect(state().statusOrNull?.disconnectOrNull?.retryReceiptOrNull).toBeNull();
          expect(p.state().requestOrNull).toEqual(request);
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual(
            { n: 0 },
          );
          expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
            initialCopies,
          );
        } finally {
          reads.mockRestore();
          recovery.mockRestore();
        }
      });
      it('never restores ordinary access through NET009 after a replica conflict', async () => {
        const id = state().campaignId;
        fenceReplicaFailure(h.db, id);
        const before = h.db.serialize();
        await p.send(retry);
        expect(state().retryOutcome).not.toBe('CONFIRMED');
        expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual({
          n: 0,
        });
        expect(h.db.serialize().equals(before)).toBe(true);
        expect(p.state().requestOrNull).toEqual(request);
      });
      it.each(['before', 'last guard'] as const)(
        'rejects new NET009 intents when the holder detects divergence %s',
        (when) => {
          p.disconnect();
          gm.runtime.close();
          const scope = p.scope();
          const saved = readLocalCampaignConnection(p.db, scope);
          const disconnect = saved.statusOrNull?.disconnectOrNull;
          if (!disconnect) throw Error('Missing authenticated GM disconnect');
          const intent = {
            commandId: attempt,
            expectedConnectionRevision: saved.revision,
            canonicalOrigin: saved.lastAuthenticatedEndpoint,
            disconnectCommandIdOrNull: disconnect.disconnectCommandId,
          };
          if (when === 'before') fenceReplicaFailure(p.db, h.campaignId);
          const bytes = p.db.serialize();
          let calls = 0;
          expect(() =>
            prepareLocalCampaignReconnect(p.db, scope, intent, () => {
              if (++calls === 2) fenceReplicaFailure(p.db, h.campaignId);
            }),
          ).toThrow();
          expect(calls).toBe(when === 'before' ? 1 : 2);
          expect(readLocalCampaignConnection(p.db, scope)).toEqual(saved);
          expect(p.db.serialize().equals(bytes)).toBe(true);
        },
      );
      it('blocks a prepared NET009 retry at the holder while keeping status reads available', async () => {
        const scope = p.scope();
        // Stop the browser polls so every frame belongs to the resumed peer.
        p.disconnect();
        gm.runtime.close();
        const saved = readLocalCampaignConnection(p.db, scope);
        const disconnect = saved.statusOrNull?.disconnectOrNull;
        if (!disconnect) throw Error('Missing authenticated GM disconnect');
        const intent = {
          commandId: attempt,
          expectedConnectionRevision: saved.revision,
          canonicalOrigin: saved.lastAuthenticatedEndpoint,
          disconnectCommandIdOrNull: disconnect.disconnectCommandId,
        };
        prepareLocalCampaignReconnect(p.db, scope, intent, () => {});
        fenceReplicaFailure(p.db, h.campaignId);
        const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
        const writes = vi.spyOn(WebSocket.prototype, 'send');
        try {
          await peer.reconnect(scope, intent.canonicalOrigin, h.campaignId);
          const before = h.db.serialize();
          writes.mockClear();
          await expect(peer.retryConnection(scope, intent, () => {})).rejects.toMatchObject({
            code: 'UNCONFIRMED_OUTCOME',
          });
          expect(writes.mock.calls[0]?.[0]).toContain('CAMPAIGN_CONNECTION_RECOVER');
          expect(
            writes.mock.calls.some(([body]) =>
              replicaFields.text(body).includes('CAMPAIGN_CONNECTION_RETRY'),
            ),
          ).toBe(false);
          expect(await peer.readConnection(scope, () => {})).toEqual(saved.statusOrNull);
          expect(writes).toHaveBeenCalled();
          expect(readLocalCampaignConnection(p.db, scope).pendingOrNull).toEqual(intent);
          expect(h.db.serialize().equals(before)).toBe(true);
        } finally {
          writes.mockRestore();
          peer.close();
        }
      });
      it('uses real NET009 controls for a pinned pre-Start retry', async () => {
        await p.send(retry);
        expect(state()).toMatchObject({
          retryOutcome: 'CONFIRMED',
          connectionState: 'RECONNECTING',
          statusOrNull: { disconnectOrNull: { retryReceiptOrNull: { commandId: attempt } } },
        });
        expect(p.state().requestOrNull).toEqual(request);
        expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(initialCopies);
      });
      it('keeps a durable retry confirmed after the post-settlement recovery proof read fails', async () => {
        // Stop the unrelated GM display observer: its connection refresh is a legitimate write.
        // The real peer server, player runtime, storage guards and byte-exact replay checks stay live.
        gm.runtime.close();
        const peer = p.peerForTest,
          execute = peer.retryConnection.bind(peer);
        const read = localConnectionStore.readLocalCampaignReconnectSettlement;
        let committed = false,
          proofFailed = false;
        const dispatch = vi
          .spyOn(peer, 'retryConnection')
          .mockImplementationOnce(async (...args) => {
            await execute(...args);
            committed = true;
            throw Error('Lost completion after durable settlement');
          });
        const proof = vi
          .spyOn(localConnectionStore, 'readLocalCampaignReconnectSettlement')
          .mockImplementation((...args) => {
            if (committed && !proofFailed) {
              proofFailed = true;
              throw Error('One failed recovery proof read');
            }
            return read(...args);
          });
        try {
          await expect(p.send(retry)).rejects.toThrow(
            'Network publication failed after durable acknowledgement',
          );
        } finally {
          dispatch.mockRestore();
          proof.mockRestore();
        }
        expect(committed).toBe(true);
        expect(proofFailed).toBe(true);
        expect(
          p.sent.some(
            (m) => m.messageType === 'network.peer-state' && m.retryOutcome === 'REFUSED',
          ),
        ).toBe(false);
        const hostBytes = h.db.serialize(),
          localBytes = p.db.serialize();
        const tableDigests = () =>
          Object.fromEntries(
            (
              h.db
                .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
                .all() as { name: string }[]
            ).map(({ name }) => [
              name,
              postSaveSha256(
                canonicalPostSaveJson(
                  h.db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all(),
                ),
              ),
            ]),
          );
        const beforeTables = tableDigests();
        const receipt = read(p.db, p.scope(), attempt);
        expect(receipt?.outcome).toBe('CONFIRMED');
        await p.send(retry);
        expect(state().retryOutcome).toBe('CONFIRMED');
        const afterTables = tableDigests();
        expect(
          h.db.serialize().equals(hostBytes),
          'Changed host tables: ' +
            Object.keys(beforeTables)
              .filter((key) => beforeTables[key] !== afterTables[key])
              .join(', '),
        ).toBe(true);
        expect(p.db.serialize().equals(localBytes)).toBe(true);
        expect(read(p.db, p.scope(), attempt)).toEqual(receipt);
        expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual({
          n: 1,
        });
      });
      it('keeps NONE nonterminal: exact proof replay writes nothing and a new CAS request corrects the locator', async () => {
        const unavailable = {
          ...retry,
          endpointOrNull: {
            hostAddress: '127.0.0.1',
            hostPort: h.port === 65535 ? 65534 : h.port + 1,
          },
        };
        const connect = vi
          .spyOn(p.peerForTest, 'reconnect')
          .mockRejectedValueOnce(Error('Offline before remote dispatch'));
        try {
          await p.send(unavailable);
        } finally {
          connect.mockRestore();
        }
        expect(state().retryOutcome).toBe('NONE');
        const hostBytes = h.db.serialize(),
          localBytes = p.db.serialize();
        const proof = vi
          .spyOn(localConnectionStore, 'readLocalCampaignReconnectSettlement')
          .mockImplementationOnce(() => {
            throw Error('Unresolved replay proof unavailable');
          });
        try {
          await expect(p.send(unavailable)).rejects.toThrow(
            'Network publication failed after durable acknowledgement',
          );
        } finally {
          proof.mockRestore();
        }
        expect(
          p.sent.some(
            (m) => m.messageType === 'network.peer-state' && m.retryOutcome === 'REFUSED',
          ),
        ).toBe(false);
        await p.send(unavailable);
        expect(state().retryOutcome).toBe('NONE');
        expect(h.db.serialize().equals(hostBytes)).toBe(true);
        expect(p.db.serialize().equals(localBytes)).toBe(true);
        const corrected = {
          ...retry,
          requestId: randomUUID(),
          expectedConnectionRevision: state().connectionRevision,
          expectedRevisions: vector(p.state()),
        };
        await p.send(corrected);
        expect(state().retryOutcome).toBe('CONFIRMED');
        expect(
          localConnectionStore.readLocalCampaignReconnectSettlement(p.db, p.scope(), attempt)
            ?.outcome,
        ).toBe('CONFIRMED');
        expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual({
          n: 1,
        });
      });
      it('preserves committed retry across a publication failure and exact replay', async () => {
        const fail = vi.spyOn(p.sent, 'push').mockImplementationOnce(() => {
          throw Error('Lost confirmed retry publication');
        });
        await expect(p.send(retry)).rejects.toThrow();
        fail.mockRestore();
        expect(
          p.sent.some(
            (m) => m.messageType === 'network.peer-state' && m.retryOutcome === 'REFUSED',
          ),
        ).toBe(false);
        const before = h.db.serialize();
        await p.send(retry);
        expect(state().retryOutcome).toBe('CONFIRMED');
        expect(h.db.serialize().equals(before)).toBe(true);
        expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual({
          n: 1,
        });
      });
      describe('after a lost committed retry publication', () => {
        beforeEach(async () => {
          const failure = vi.spyOn(p.sent, 'push').mockImplementationOnce(() => {
            throw Error('Lost R1 publication');
          });
          try {
            await expect(p.send(retry)).rejects.toThrow();
          } finally {
            failure.mockRestore();
          }
        });
        it('replays the old confirmed settlement while a later real disconnect remains blocked', async () => {
          const again = campaignLifecycleGmRequest(
            await current(),
            'NET-023::CTA::002',
            randomUUID(),
            {
              deviceId: p.scope().ownerDeviceId,
              selectedControllerSeatOrNull: null,
              reason: 'Новое отключение после R1',
            },
          );
          await gm.send(again);
          expect(gm.sent[0]?.messageType).toBe('command.result');
          const sibling = createLocalNetworkPeer({ database: p.db, baseline, config });
          cleaners.push(() => {
            sibling.close();
            return Promise.resolve();
          });
          await sibling.reconnect(
            p.scope(),
            parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin,
            h.campaignId,
          );
          await sibling.readConnection(p.scope(), () => {});
          const hostBefore = h.db.serialize(),
            ownBefore = p.db.serialize();
          await p.send(retry);
          expect(state()).toMatchObject({
            retryOutcome: 'CONFIRMED',
            connectionState: 'RECONNECTING',
            statusOrNull: {
              disconnectOrNull: { disconnectCommandId: again.commandId, retryReceiptOrNull: null },
            },
            formOrNull: { formId: 'NET-009' },
          });
          expect(h.db.serialize().equals(hostBefore)).toBe(true);
          expect(p.db.serialize().equals(ownBefore)).toBe(true);
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual(
            { n: 1 },
          );
        });
      });
      describe('after the confirmed explicit retry', () => {
        beforeEach(async () => {
          await p.send(retry);
          expect(state().retryOutcome).toBe('CONFIRMED');
        });
        it('leaves a full polling interval after a slow refresh and stops refreshing after close', async () => {
          // Only timer delivery is virtual: reconnect, WATCH, peer RPC and SQLite remain real.
          p.disconnect();
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
          });
          let release!: () => void;
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          let began!: () => void;
          const firstPoll = new Promise<void>((resolve) => {
            began = resolve;
          });
          let nextBegan!: () => void;
          const nextPoll = new Promise<void>((resolve) => {
            nextBegan = resolve;
          });
          let observeNext = false;
          let readSpy: { mockRestore(): void; mock: { calls: unknown[][] } } | undefined;
          try {
            await p.restart();
            await p.send(watch());
            const peer = p.peerForTest,
              read = peer.readConnection.bind(peer);
            let first = true;
            readSpy = vi.spyOn(peer, 'readConnection').mockImplementation(async (...args) => {
              const hold = first;
              first = false;
              if (hold) began();
              else if (observeNext) nextBegan();
              const result = await read(...args);
              if (hold) await held;
              return result;
            });
            await vi.advanceTimersByTimeAsync(1000);
            await firstPoll;
            // Cross several nominal ticks while the first refresh is still in flight.
            await vi.advanceTimersByTimeAsync(3500);
            release();
            // A real WATCH queued after the refresh is a barrier for its completion.
            await p.send(watch());
            const completedReads = readSpy.mock.calls.length;
            observeNext = true;
            await vi.advanceTimersByTimeAsync(999);
            expect(readSpy.mock.calls.length).toBe(completedReads);
            await vi.advanceTimersByTimeAsync(1);
            await nextPoll;
            expect(readSpy.mock.calls.length).toBe(completedReads + 1);
            // Closing with this final refresh in flight must prevent further refresh calls.
            p.disconnect();
            const closedReads = readSpy.mock.calls.length;
            await vi.advanceTimersByTimeAsync(5000);
            expect(readSpy.mock.calls.length).toBe(closedReads);
            expect(
              h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get(),
            ).toEqual({ n: 1 });
          } finally {
            release();
            p.disconnect();
            readSpy?.mockRestore();
            vi.useRealTimers();
          }
        });
        it('coalesces an older passive poll after a new connection publishes its paired reconnect', async () => {
          const peer = p.peerForTest,
            reconnect = peer.reconnect.bind(peer);
          let arrived!: () => void, release!: () => void;
          const connected = new Promise<void>((resolve) => {
            arrived = resolve;
          });
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let nextRecovery!: () => void;
          const recoveredAgain = new Promise<void>((resolve) => {
            nextRecovery = resolve;
          });
          let observeRecovery = false;
          const recover = peer.recover.bind(peer);
          const recovery = vi.spyOn(peer, 'recover').mockImplementation((...args) => {
            if (observeRecovery) nextRecovery();
            return recover(...args);
          });
          const delay = vi.spyOn(peer, 'reconnect').mockImplementationOnce(async (...args) => {
            const result = await reconnect(...args);
            arrived();
            await gate;
            return result;
          });
          let publishedRecoveryCount: number | null = null;
          const resumed = p.additionalOwnerView(undefined, (message) => {
            if (
              message.messageType === 'projection.snapshot' &&
              message.protocolVersion === 2 &&
              message.presentation.assignment.reason === 'RECONNECT'
            )
              publishedRecoveryCount = recovery.mock.calls.length;
          });
          let oldTrust: { mockRestore(): void } | undefined;
          try {
            await connected;
            // The production browser opens a new /state connection and retires its previous socket.
            oldTrust = vi.spyOn(p.c, 'trusted').mockReturnValue(false);
            // Queue a real poll behind the held resume; no source, transport or timer is mocked.
            await new Promise((resolve) => setTimeout(resolve, 1100));
            release();
            const fresh = await resumed;
            expect(fresh.connection).not.toBe(p.c);
            expect(fresh.connection.contextId).not.toBe(p.c.contextId);
            expect(publishedRecoveryCount).not.toBeNull();
            await fresh.send({
              ...watch(),
              contextId: fresh.connection.contextId!,
              networkScopeId: fresh.connection.networkScopeId!,
              commandIdOrNull: attempt,
            });
            expect(
              fresh.messages.findLast((message) => message.messageType === 'network.peer-state'),
            ).toMatchObject({ connectionState: 'CONNECTED', formOrNull: null });
            expect(recovery.mock.calls.length).toBe(publishedRecoveryCount);
            // Coalescing one superseded poll must not starve the unchanged binding's next refresh.
            observeRecovery = true;
            await recoveredAgain;
            expect(recovery.mock.calls.length).toBeGreaterThan(publishedRecoveryCount!);
            expect(p.state().requestOrNull).toEqual(request);
            expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
              initialCopies,
            );
            expect(
              h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get(),
            ).toEqual({ n: 1 });
          } finally {
            release();
            await resumed.catch(() => {});
            oldTrust?.mockRestore();
            delay.mockRestore();
            recovery.mockRestore();
          }
        });
        it('does not turn a failed pre-cache source read on exact confirmed replay into refusal', async () => {
          const hostBytes = h.db.serialize(),
            localBytes = p.db.serialize();
          const source = vi
            .spyOn(localAdmissionStore, 'readLocalAdmissionPresentation')
            .mockImplementationOnce(() => {
              throw Error('Owner proof temporarily unavailable');
            });
          try {
            await expect(p.send(retry)).rejects.toThrow(
              'Network publication failed after durable acknowledgement',
            );
          } finally {
            source.mockRestore();
          }
          expect(
            p.sent.some(
              (m) => m.messageType === 'network.peer-state' && m.retryOutcome === 'REFUSED',
            ),
          ).toBe(false);
          await p.send(retry);
          expect(state().retryOutcome).toBe('CONFIRMED');
          expect(h.db.serialize().equals(hostBytes)).toBe(true);
          expect(p.db.serialize().equals(localBytes)).toBe(true);
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual(
            { n: 1 },
          );
        });
        it('refuses a settlement WATCH until a new paired reconnect covers that settlement', async () => {
          const before = p.db.serialize();
          await p.send({ ...watch(), commandIdOrNull: attempt });
          expect(state()).toMatchObject({
            retryOutcome: 'REFUSED',
            diagnosticOrNull: 'REQUEST_REFUSED',
            formOrNull: { formId: 'NET-009' },
          });
          expect(p.db.serialize().equals(before)).toBe(true);
        });
        it('performs paired reconnect without inventing pre-Start NET010 PEACE', async () => {
          const reconnectId = randomUUID();
          await p.send({
            messageType: 'network.local-context.resume',
            protocolVersion: 3,
            networkScopeId: p.scope().networkScopeId,
            reconnectRequestId: reconnectId,
            knownRevisions: vector(p.state()),
            supportedWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
            unacknowledgedCommandIds: [],
          });
          expect(
            p.sent.find((m) => m.messageType === 'session.reconnect.capabilities'),
          ).toMatchObject({
            reconnectRequestId: reconnectId,
          });
          expect(p.sent.find((m) => m.messageType === 'projection.snapshot')).toMatchObject({
            presentation: {
              assignment: { reason: 'RECONNECT', correlationId: reconnectId },
              base: { formId: 'NET-005' },
            },
          });
          await p.send({ ...watch(), commandIdOrNull: attempt });
          expect(state()).toMatchObject({ connectionState: 'CONNECTED', formOrNull: null });
          expect(p.state().requestOrNull).toEqual(request);
          expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(
            initialCopies,
          );
          expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual(
            {
              n: 1,
            },
          );
        });
      });
    });
  });
  it.each(['ordinary', 'fenced', 'fenced after another disconnect'] as const)(
    'retains pinned endpoint and explicit reconnect intent across lost acknowledgement and local reopen (%s)',
    async (mode) => {
      const { p } = await submittedPlayer(h);
      p.disconnect();
      const scope = p.scope(),
        address = parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin;
      let peer = createLocalNetworkPeer({ database: p.db, baseline, config });
      cleaners.push(() => {
        peer.close();
        return Promise.resolve();
      });
      await peer.reconnect(scope, address, h.campaignId);
      const first = await peer.readConnection(scope, () => {});
      const stable = p.db.serialize();
      await peer.readConnection(scope, () => {});
      expect(p.db.serialize().equals(stable)).toBe(true);
      await nav('CMP-008', 'CMP-008::CTA::007');
      const disconnect = campaignLifecycleGmRequest(
        await current(),
        'NET-023::CTA::002',
        randomUUID(),
        {
          deviceId: scope.ownerDeviceId,
          selectedControllerSeatOrNull: null,
          reason: 'Ручной повтор после отключения',
        },
      );
      await gm.send(disconnect);
      expect(gm.sent[0]?.messageType).toBe('command.result');
      await peer.reconnect(scope, address, h.campaignId);
      const blocked = await peer.readConnection(scope, () => {});
      expect(blocked.campaignRevision).toBeGreaterThan(first.campaignRevision);
      const state = readLocalCampaignConnection(p.db, scope);
      const intent = {
        commandId: randomUUID(),
        expectedConnectionRevision: state.revision,
        canonicalOrigin: address,
        disconnectCommandIdOrNull: disconnect.commandId,
      };
      prepareLocalCampaignReconnect(p.db, scope, intent, () => {});
      const pendingBytes = p.db.serialize();
      prepareLocalCampaignReconnect(p.db, scope, intent, () => {});
      expect(p.db.serialize().equals(pendingBytes)).toBe(true);
      expect(() =>
        prepareLocalCampaignReconnect(
          p.db,
          scope,
          { ...intent, canonicalOrigin: 'http://127.0.0.1:1' },
          () => {},
        ),
      ).toThrow();
      expect(p.db.serialize().equals(pendingBytes)).toBe(true);
      const lostAcknowledgement = vi
        .spyOn(localConnectionStore, 'observeLocalCampaignConnection')
        .mockImplementationOnce(() => {
          throw Error('Lost committed reconnect ACK before local persistence');
        });
      await expect(peer.retryConnection(scope, intent, () => {})).rejects.toThrow();
      lostAcknowledgement.mockRestore();
      expect(readLocalCampaignConnection(p.db, scope).pendingOrNull).toEqual(intent);
      let laterId: string | null = null;
      if (mode === 'fenced after another disconnect') {
        laterId = randomUUID();
        await gm.send(
          campaignLifecycleGmRequest(await current(), 'NET-023::CTA::002', laterId, {
            deviceId: scope.ownerDeviceId,
            selectedControllerSeatOrNull: null,
            reason: 'Второе отключение до сверки',
          }),
        );
        expect(gm.sent[0]?.messageType).toBe('command.result');
      }
      // Channel observation writes its own GM projection events; isolate peer replay's no-write proof.
      gm.runtime.close();
      const hostBytes = h.db.serialize();
      peer.close();
      const reopened = openPersistenceDatabase(p.path);
      peer = createLocalNetworkPeer({ database: reopened, baseline, config });
      try {
        expect(readLocalCampaignConnection(reopened, scope).pendingOrNull).toEqual(intent);
        await peer.reconnect(scope, address, h.campaignId);
        if (mode !== 'ordinary') fenceReplicaFailure(reopened, h.campaignId);
        const send = vi.spyOn(WebSocket.prototype, 'send');
        const result = await peer
          .retryConnection(scope, intent, () => {})
          .then((value) => {
            expect(send.mock.calls[0]?.[0]).toContain(
              mode === 'ordinary' ? 'CAMPAIGN_CONNECTION_RETRY' : 'CAMPAIGN_CONNECTION_RECOVER',
            );
            return value;
          })
          .finally(() => {
            send.mockRestore();
          });
        expect(result).toMatchObject({
          lastAuthenticatedEndpoint: address,
          pendingOrNull: null,
          statusOrNull: {
            disconnectOrNull:
              laterId === null
                ? { retryReceiptOrNull: { commandId: intent.commandId } }
                : { disconnectCommandId: laterId, retryReceiptOrNull: null },
          },
        });
        expect(
          localConnectionStore.readLocalCampaignReconnectSettlement(
            reopened,
            scope,
            intent.commandId,
          ),
        ).toMatchObject({
          outcome: 'CONFIRMED',
          receiptOrNull: { commandId: intent.commandId, disconnectCommandId: disconnect.commandId },
        });
        expect(h.db.serialize().equals(hostBytes)).toBe(true);
        const bytes = reopened.serialize();
        expect(prepareLocalCampaignReconnect(reopened, scope, intent, () => {})).toEqual(result);
        expect(reopened.serialize().equals(bytes)).toBe(true);
        if (laterId !== null) {
          const channel = peer.current(scope.networkScopeId);
          if (!channel) throw Error('Missing channel after RECOVER');
          const session = readLocalNetworkApplication(reopened, scope).sessionOrNull!;
          await expect(
            channel.call(
              encodeAdmissionCapacityCommand({
                schemaVersion: 1,
                operation: 'ADMISSION_CAPACITY_READ',
                technicalSessionId: session.technicalSessionId,
              }),
            ),
          ).rejects.toThrow();
          expect(h.db.serialize().equals(hostBytes)).toBe(true);
        }
      } finally {
        peer.close();
        reopened.close();
      }
    },
  );
  it('rejects local reconnect settlement without a fresh authenticated endpoint and rolls back hostile guards', async () => {
    const { p } = await submittedPlayer(h);
    p.disconnect();
    const scope = p.scope(),
      address = parseCampaignLanAddress(p.state().addressOrQrPayload).canonicalOrigin;
    const peer = createLocalNetworkPeer({ database: p.db, baseline, config });
    try {
      const channel = await peer.reconnect(scope, address, h.campaignId);
      await peer.readConnection(scope, () => {});
      const state = readLocalCampaignConnection(p.db, scope);
      const intent = {
        commandId: randomUUID(),
        expectedConnectionRevision: state.revision,
        canonicalOrigin: 'http://127.0.0.1:1',
        disconnectCommandIdOrNull: null,
      };
      prepareLocalCampaignReconnect(p.db, scope, intent, () => {});
      const settle = () =>
        settleLocalCampaignReconnect(
          p.db,
          scope,
          randomUUID(),
          { commandId: intent.commandId, outcome: 'CONFIRMED', receiptOrNull: null },
          () => {},
        );
      let bytes = p.db.serialize();
      expect(settle).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      // A new observation of A still cannot acknowledge the explicitly requested endpoint B.
      await peer.readConnection(scope, () => {});
      bytes = p.db.serialize();
      expect(settle).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      const locatorEventId = randomUUID(),
        locatorSource = readLocalCampaignConnection(p.db, scope);
      const locator = {
        commandId: intent.commandId,
        expectedConnectionRevision: locatorSource.revision,
        canonicalOrigin: address,
      };
      const corrected = replaceLocalCampaignReconnectLocator(
        p.db,
        scope,
        locatorEventId,
        locator,
        () => {},
      );
      expect(corrected.pendingOrNull).toEqual({ ...intent, canonicalOrigin: address });
      bytes = p.db.serialize();
      expect(settle).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      await peer.readConnection(scope, () => {});
      const newerLocator = {
        ...locator,
        expectedConnectionRevision: readLocalCampaignConnection(p.db, scope).revision,
        canonicalOrigin: intent.canonicalOrigin,
      };
      replaceLocalCampaignReconnectLocator(p.db, scope, randomUUID(), newerLocator, () => {});
      bytes = p.db.serialize();
      expect(
        replaceLocalCampaignReconnectLocator(p.db, scope, locatorEventId, locator, () => {})
          .pendingOrNull?.canonicalOrigin,
      ).toBe(intent.canonicalOrigin);
      expect(p.db.serialize().equals(bytes)).toBe(true);
      expect(settle).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      const observation = {
        identity: channel.hostIdentity,
        canonicalOrigin: intent.canonicalOrigin,
        status: state.statusOrNull!,
      };
      expect(() =>
        observeLocalCampaignConnection(p.db, scope, randomUUID(), observation, () => {
          p.db.exec('CREATE TABLE forbidden_connection_guard (x INTEGER)');
        }),
      ).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      expect(() =>
        observeLocalCampaignConnection(
          p.db,
          scope,
          randomUUID(),
          { ...observation, identity: { ...observation.identity, ownerDeviceId: randomUUID() } },
          () => {},
        ),
      ).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      // Storage accepts only the host-supplied authenticated observation; this fixture tests its fold.
      observeLocalCampaignConnection(p.db, scope, randomUUID(), observation, () => {});
      expect(settle()).toMatchObject({
        pendingOrNull: null,
        lastAuthenticatedEndpoint: intent.canonicalOrigin,
      });
      const status = state.statusOrNull!;
      observeLocalCampaignConnection(
        p.db,
        scope,
        randomUUID(),
        { ...observation, status: { ...status, campaignRevision: 10 } },
        () => {},
      );
      bytes = p.db.serialize();
      expect(() =>
        observeLocalCampaignConnection(
          p.db,
          scope,
          randomUUID(),
          {
            ...observation,
            status: {
              ...status,
              campaignRevision: 11,
              disconnectOrNull: {
                disconnectCommandId: randomUUID(),
                campaignRevision: 9,
                reason: 'Impossible historical disconnect',
                retryReceiptOrNull: null,
              },
            },
          },
          () => {},
        ),
      ).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
      const d1 = {
        disconnectCommandId: randomUUID(),
        campaignRevision: 11,
        reason: 'First',
        retryReceiptOrNull: null,
      };
      observeLocalCampaignConnection(
        p.db,
        scope,
        randomUUID(),
        { ...observation, status: { ...status, campaignRevision: 11, disconnectOrNull: d1 } },
        () => {},
      );
      const d2 = {
        ...d1,
        disconnectCommandId: randomUUID(),
        campaignRevision: 12,
        reason: 'Second',
      };
      observeLocalCampaignConnection(
        p.db,
        scope,
        randomUUID(),
        { ...observation, status: { ...status, campaignRevision: 12, disconnectOrNull: d2 } },
        () => {},
      );
      bytes = p.db.serialize();
      expect(() =>
        observeLocalCampaignConnection(
          p.db,
          scope,
          randomUUID(),
          {
            ...observation,
            status: {
              ...status,
              campaignRevision: 13,
              disconnectOrNull: { ...d1, campaignRevision: 13 },
            },
          },
          () => {},
        ),
      ).toThrow();
      expect(p.db.serialize().equals(bytes)).toBe(true);
    } finally {
      peer.close();
    }
  });
  it('disconnects only captured channels, requires an explicit own retry, and never re-disconnects on replay', async () => {
    const { p } = await submittedPlayer(h);
    const material = loadNetworkInstallation(p.db),
      session = p.state().sessionOrNull!;
    p.disconnect();
    const old = await h.connect(material);
    expect(
      decodeCampaignConnectionPeerResponse(
        await old.call(
          encodeCampaignConnectionPeerCommand({
            schemaVersion: 1,
            operation: 'CAMPAIGN_CONNECTION_READ',
          }),
        ),
      ),
    ).toMatchObject({ outcome: 'STATUS' });
    await nav('CMP-008', 'CMP-008::CTA::007');
    const before = await current();
    expect(before.devices).toContainEqual(
      expect.objectContaining({ deviceId: material.ownerDeviceId, connected: true }),
    );
    const request = campaignLifecycleGmRequest(before, 'NET-023::CTA::002', randomUUID(), {
      deviceId: material.ownerDeviceId,
      selectedControllerSeatOrNull: null,
      reason: 'Перерыв для устройства',
    });
    const origin = readHostedCampaignCreationOrigin(h.db, h.campaignId, h.validate);
    const copies = h.db.prepare('SELECT * FROM campaign_character_copy').all();
    await gm.send(request);
    expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    const committed = structuredClone(gm.sent[0]);
    await expect.poll(() => old.closed).toBe(true);
    expect(readHostedCampaignCreationOrigin(h.db, h.campaignId, h.validate)).toEqual(origin);
    expect(h.db.prepare('SELECT * FROM campaign_character_copy').all()).toEqual(copies);
    const blocked = await h.connect(material);
    const status = decodeCampaignConnectionPeerResponse(
      await blocked.call(
        encodeCampaignConnectionPeerCommand({
          schemaVersion: 1,
          operation: 'CAMPAIGN_CONNECTION_READ',
        }),
      ),
    );
    expect(status).toMatchObject({
      outcome: 'STATUS',
      status: {
        deviceId: material.ownerDeviceId,
        disconnectOrNull: {
          disconnectCommandId: request.commandId,
          reason: 'Перерыв для устройства',
          retryReceiptOrNull: null,
        },
      },
    });
    await expect(
      blocked.call(
        encodeAdmissionCapacityCommand({
          schemaVersion: 1,
          operation: 'ADMISSION_CAPACITY_READ',
          technicalSessionId: session.technicalSessionId,
        }),
      ),
    ).rejects.toThrow();
    const quarantined = await h.connect(material);
    expect(
      decodeCampaignConnectionPeerResponse(
        await quarantined.call(
          encodeCampaignConnectionPeerCommand({
            schemaVersion: 1,
            operation: 'CAMPAIGN_CONNECTION_READ',
          }),
        ),
      ),
    ).toMatchObject({
      outcome: 'STATUS',
      status: { disconnectOrNull: { retryReceiptOrNull: null } },
    });
    const fresh = await h.connect(material),
      retry = {
        schemaVersion: 1 as const,
        operation: 'CAMPAIGN_CONNECTION_RETRY' as const,
        commandId: randomUUID(),
        disconnectCommandId: request.commandId,
      };
    const checkpointCount = () =>
      h.db.prepare('SELECT COUNT(*) AS n FROM campaign_checkpoint').get();
    const checkpoints = checkpointCount();
    const retried = decodeCampaignConnectionPeerResponse(
      await fresh.call(encodeCampaignConnectionPeerCommand(retry)),
    );
    expect(retried).toMatchObject({
      outcome: 'RETRIED',
      receipt: { commandId: retry.commandId },
      status: { disconnectOrNull: { retryReceiptOrNull: { commandId: retry.commandId } } },
    });
    const retryBytes = h.db.serialize();
    expect(
      decodeCampaignConnectionPeerResponse(
        await fresh.call(encodeCampaignConnectionPeerCommand(retry)),
      ),
    ).toEqual(retried);
    expect(h.db.serialize().equals(retryBytes)).toBe(true);
    expect(checkpointCount()).toEqual(checkpoints);
    await gm.send(request);
    expect(gm.sent[0]).toEqual({
      ...committed,
      messageType: 'command.replay',
      lifecycleState: 'IDEMPOTENT_REPLAY',
    });
    expect(fresh.closed).toBe(false);
    expect(
      decodeCampaignConnectionPeerResponse(
        await fresh.call(
          encodeCampaignConnectionPeerCommand({
            schemaVersion: 1,
            operation: 'CAMPAIGN_CONNECTION_READ',
          }),
        ),
      ),
    ).toMatchObject({ outcome: 'STATUS' });
    expect(checkpointCount()).toEqual(checkpoints);
    const again = campaignLifecycleGmRequest(await current(), 'NET-023::CTA::002', randomUUID(), {
      deviceId: material.ownerDeviceId,
      selectedControllerSeatOrNull: null,
      reason: 'Второе отключение',
    });
    await gm.send(again);
    expect(gm.sent[0]?.messageType).toBe('command.result');
    await expect.poll(() => quarantined.closed).toBe(true);
    const last = await h.connect(material);
    const oldRetry = decodeCampaignConnectionPeerResponse(
      await last.call(encodeCampaignConnectionPeerCommand(retry)),
    );
    expect(oldRetry).toMatchObject({
      outcome: 'RETRIED',
      receipt: { commandId: retry.commandId },
      status: {
        disconnectOrNull: { disconnectCommandId: again.commandId, retryReceiptOrNull: null },
      },
    });
    await expect(
      last.call(
        encodeAdmissionCapacityCommand({
          schemaVersion: 1,
          operation: 'ADMISSION_CAPACITY_READ',
          technicalSessionId: session.technicalSessionId,
        }),
      ),
    ).rejects.toThrow();
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_disconnect_retry').get()).toEqual({
      n: 1,
    });
  });
  it('changes pre-Start capacity through CMP-014 without creating or evicting characters', async () => {
    await nav('CMP-008', 'CMP-008::CTA::005');
    const p = await current(),
      request = campaignLifecycleGmRequest(p, 'CMP-014::CTA::002', randomUUID(), {
        newCapacity: 1,
      });
    expect((await gm.runtime.project(gm.c)).layers?.[0]?.formId).toBe('CMP-014');
    await gm.send(request);
    expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    expect(await current()).toMatchObject({
      currentCapacity: 1,
      activePlayerCount: 0,
      settingsRevision: 1,
    });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
      n: 0,
    });
    expect((await gm.runtime.project(gm.c)).layers).toEqual([]);
  });
  it('rejects stale, foreign, invalid fields and forged raw secret fields with byte-identical storage', async () => {
    const p = await current(),
      request = campaignLifecycleGmRequest(p, 'CMP-008::CTA::008', randomUUID(), {
        title: 'Не должно записаться',
        descriptionOrNull: null,
        defaultFutureRollMode: 'MANUAL',
        network: p.networkForNextLaunch,
      });
    for (const bad of [
      {
        ...request,
        expectedRevisions: {
          ...request.expectedRevisions,
          stateRevision: request.expectedRevisions.stateRevision + 1,
        },
      },
      { ...request, payload: { ...request.payload, campaignId: randomUUID() } },
      {
        ...request,
        payload: {
          ...request.payload,
          network: { ...p.networkForNextLaunch, networkInterface: 'absent-interface' },
        },
      },
      { ...request, payload: { ...request.payload, currentMasterPassword: 'must never persist' } },
      { ...request, payload: { ...request.payload, title: '' } },
    ]) {
      const before = h.db.serialize();
      await gm.send(bad);
      expect(gm.sent).toHaveLength(1);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
      expect(h.db.serialize().equals(before)).toBe(true);
    }
  });
  it.each(['queued GM tab', 'lost trust'] as const)(
    'rechecks %s after real password verification yields',
    async (change) => {
      await nav('CMP-008', 'CMP-008::CTA::006');
      let started!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
          started = resolve;
        }),
        gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        realVerify = campaignSecretModule.verifyMasterSecret;
      const spy = vi
        .spyOn(campaignSecretModule, 'verifyMasterSecret')
        .mockImplementationOnce(async (...args) => {
          // Signal before yielding so the competing tab precedes unrelated timer polling.
          // The real password verification and gate still finish before the handler resumes.
          started();
          const result = await realVerify(...args);
          await gate;
          return result;
        });
      const request = campaignLifecycleGmRequest(
          await current(),
          'CMP-015::CTA::003',
          randomUUID(),
          {
            currentMasterPassword: 'Valid fixture secret',
            newMasterPassword: 'New valid fixture secret',
            newMasterPasswordConfirmation: 'New valid fixture secret',
          },
        ),
        before = h.db.serialize();
      const command = gm.send(request);
      await entered;
      const queued =
        change === 'queued GM tab'
          ? gm.gmScheduler.wire({ ...gm.c }, () => Promise.resolve())
          : Promise.resolve();
      const trustSpy =
        change === 'lost trust' ? vi.spyOn(gm.c, 'trusted').mockReturnValue(false) : null;
      try {
        release();
        await command;
        await queued;
        expect(gm.sent).toHaveLength(1);
        expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
        expect(h.db.serialize().equals(before)).toBe(true);
      } finally {
        release();
        spy.mockRestore();
        trustSpy?.mockRestore();
      }
    },
  );
  it('guards CMP-013 with the latest GM password, exact signed dialog and zero pending operations', async () => {
    const changed = 'Updated fixture secret';
    await nav('CMP-008', 'CMP-008::CTA::006');
    await gm.send(
      campaignLifecycleGmRequest(await current(), 'CMP-015::CTA::003', randomUUID(), {
        currentMasterPassword: 'Valid fixture secret',
        newMasterPassword: changed,
        newMasterPasswordConfirmation: changed,
      }),
    );
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.result' });
    gm.c.executableReview = [
      ...(gm.c.executableReview ?? []),
      GM_IMPORT_COMMAND,
      ...Object.values(GM_LINK_COMMANDS),
      CAMPAIGN_FINISH,
    ];
    await nav('CMP-008', 'CMP-008::CTA::009');
    await nav('CMP-007', 'CMP-007::CTA::004');
    await nav('GM-001', 'GM-001::CTA::001');
    await nav('GM-002', 'GM-002::CTA::004');
    const dialog = async () =>
      campaignFinishProjectionValue(
        (await gm.runtime.project(gm.c)).layers?.at(-1)?.roleFilteredPayload,
      );
    const previous = await dialog();
    const stale = campaignFinishRequest(previous, randomUUID(), changed);
    await nav('CMP-013', 'CMP-013::CTA::003');
    await nav('GM-001', 'GM-001::CTA::001');
    await nav('GM-002', 'GM-002::CTA::004');
    const preview = await dialog();
    const request = campaignFinishRequest(preview, randomUUID(), changed);
    const witness = () => h.db.prepare('SELECT * FROM campaign_checkpoint').all();
    const baselineRows = witness();
    const stop = vi.spyOn(h.runtime, 'finishCampaign');
    for (const bad of [
      stale,
      { ...request, payload: { ...request.payload, contextId: randomUUID() } },
      { ...request, payload: { ...request.payload, gmTransferPassword: 'Valid fixture secret' } },
    ]) {
      await gm.send(bad);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
      expect(witness()).toEqual(baselineRows);
      expect(stop).not.toHaveBeenCalled();
    }
    const { peer } = await stageDeviceRequest(h);
    try {
      expect((await dialog()).pendingOperationCount).toBeGreaterThan(0);
      await gm.send(request);
      expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
      expect(witness()).toEqual(baselineRows);
      expect(stop).not.toHaveBeenCalled();
    } finally {
      peer.close();
    }
    await expect.poll(() => h.runtime.operationCounts(h.campaignId).pendingOperationCount).toBe(0);
    const fresh = campaignFinishRequest(await dialog(), randomUUID(), changed);
    await gm.send(fresh);
    const reply = gm.sent[0];
    expect(reply, JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    expect(stop).toHaveBeenCalledExactlyOnceWith(h.campaignId);
    expect(gm.sent[1]).toMatchObject({
      presentation: { base: { formId: 'CMP-012', availableActionKeys: ['CMP-012::CTA::002'] } },
    });
    expect(h.db.serialize().includes(Buffer.from(changed))).toBe(false);
    expect(JSON.stringify(gm.sent)).not.toContain(changed);
    const saved = h.db.serialize();
    await gm.send({
      ...fresh,
      payload: { ...fresh.payload, gmTransferPassword: 'Valid fixture secret' },
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
    await gm.send(fresh);
    expect(gm.sent[0]).toEqual({
      ...reply,
      messageType: 'command.replay',
      lifecycleState: 'IDEMPOTENT_REPLAY',
    });
    expect(h.db.serialize().equals(saved)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);

    // A separate ordinary handoff may still own this installation's player views.
    // The local GM can recover the menu without inheriting those views or GM network rights.
    if (reply?.messageType !== 'command.result') throw new Error('Missing Finish receipt');
    const archive = campaignArchiveConfirmationValue(reply.receipt.result);
    const finishedRows = witness();
    // Keep the original Finish and the other archive corruption cases independent.
    // Only the bytes of a non-head checkpoint change in this reopened copy.
    const isolated = new Database(Buffer.from(saved));
    try {
      configurePersistenceDatabase(isolated);
      expect(verifiedCampaignFinish(isolated, gm.scope)?.receipt.checkpointId).toBe(
        archive.checkpointId,
      );
      const archiveRows = () => ({
        finish: isolated.prepare('SELECT * FROM campaign_finish').all(),
        head: isolated.prepare('SELECT * FROM campaign_checkpoint_head').all(),
        root: isolated.prepare('SELECT * FROM campaign_checkpoint').all(),
      });
      const intact = archiveRows();
      expect(
        isolated
          .prepare(
            "UPDATE campaign_checkpoint_version SET record_json=record_json || ' ' " +
              'WHERE campaign_id=? AND version_index=1 AND version_index < ' +
              '(SELECT version_index FROM campaign_checkpoint_head WHERE campaign_id=?)',
          )
          .run(h.campaignId, h.campaignId).changes,
      ).toBe(1);
      const corrupted = isolated.serialize();
      expect(() => verifiedCampaignFinish(isolated, gm.scope)).toThrow();
      expect(archiveRows()).toEqual(intact);
      expect(isolated.serialize().equals(corrupted)).toBe(true);
    } finally {
      isolated.close();
    }
    expect(h.db.serialize().equals(saved)).toBe(true);
    await gm.send({
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: archiveMenuPrefix(archive.archiveId) + randomUUID(),
      sourceFormId: 'CMP-012',
      actionKey: 'CMP-012::CTA::002',
      expectedProjectionRevision: archive.projectionRevision,
    });
    expect(gm.sent[0]).toMatchObject({
      presentation: {
        base: { formId: 'APP-011', roleFilteredPayload: { gmLocalContextId: h.gmLocalContextId } },
      },
    });
    expect(JSON.stringify(gm.sent)).not.toContain(archive.finalCheckpointHash);
    // The assignment echoes the issuer's archive-menu/<id>/<nonce>. Only the
    // addressed projection can disclose a new entry or grant access to browsing.
    const restricted = gm.sent[0];
    if (restricted?.messageType !== 'projection.snapshot' || restricted.protocolVersion !== 2)
      throw new Error('Missing restricted menu');
    expect(restricted.presentation.base.roleFilteredPayload['campaignLibraryState']).toEqual({
      status: 'ARCHIVE_UNAVAILABLE',
    });
    expect(JSON.stringify(restricted.presentation.base)).not.toContain(archive.archiveId);
    gm.archiveAllowed.mockReturnValue(true);
    const menu = await gm.campaign.project(gm.c);
    expect(menu.base.roleFilteredPayload).toMatchObject({
      campaignLibraryState: {
        status: 'ARCHIVE_ONLY',
        archives: [
          {
            archiveId: archive.archiveId,
            campaignId: h.campaignId,
            finalCheckpointHash: archive.finalCheckpointHash,
          },
        ],
      },
    });
    const browse = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      sourceFormId: 'APP-011',
      actionKey: 'APP-011::CTA::008',
      expectedProjectionRevision: menu.revisions.projectionRevision,
      navigationRequestId: archiveNavigationId('browse', archive.archiveId, randomUUID()),
    } as const;
    const atMenu = h.db.serialize();
    for (const bad of [
      { ...browse, navigationRequestId: archiveNavigationId('browse', randomUUID(), randomUUID()) },
      {
        ...browse,
        expectedProjectionRevision:
          archive.projectionRevision + menu.revisions.projectionRevision + 1,
      },
      { ...browse, sourceFormId: 'CMP-012' as const },
    ]) {
      await gm.campaignFrame(bad);
      expect(gm.sent[0]).toMatchObject({ messageType: 'navigation.form-action.refusal' });
      expect(JSON.stringify(gm.sent)).not.toContain(archive.finalCheckpointHash);
    }
    await gm.campaignFrame(browse);
    const screen = gm.sent[0];
    if (screen?.messageType !== 'projection.snapshot' || screen.protocolVersion !== 2)
      throw new Error('Missing archive screen');
    const view = campaignArchiveViewValue(screen.presentation.base.roleFilteredPayload);
    await gm.campaignFrame(browse);
    expect(gm.sent).toEqual([screen]);
    await gm.campaignFrame({ ...browse, actionKey: 'APP-011::CTA::003' });
    expect(gm.sent[0]).toMatchObject({
      messageType: 'navigation.form-action.refusal',
      refusal: { code: 'IDEMPOTENCY_CONFLICT', detail: 'PAYLOAD_MISMATCH' },
    });
    const read = archiveReadRequest(view, view.archiveId, randomUUID());
    for (const bad of [
      { ...read, role: 'player' as const },
      { ...read, parameters: { ...read.parameters, contextId: randomUUID() } },
      { ...read, parameters: { ...read.parameters, sourceArchiveId: randomUUID() } },
      { ...read, parameters: { ...read.parameters, masterAuthorityRevision: 1 } },
    ]) {
      await gm.campaignFrame(bad);
      expect(gm.sent).toEqual([
        {
          messageType: 'read.refusal',
          protocolVersion: 1,
          requestId: read.requestId,
          revisions: menu.revisions,
          refusal: { code: 'UNRECOGNIZED', path: '$.transition', value: null },
        },
      ]);
    }
    gm.archiveAllowed.mockReturnValueOnce(false);
    await gm.campaignFrame(read);
    expect(gm.sent[0]).toMatchObject({ messageType: 'read.refusal' });
    gm.conflictingOperationPending.mockReturnValueOnce(true);
    await gm.campaignFrame(read);
    expect(gm.sent[0]).toMatchObject({ messageType: 'read.refusal' });
    await gm.campaignFrame(read);
    expect(gm.sent).toEqual([
      {
        messageType: 'read.result',
        protocolVersion: 1,
        requestId: read.requestId,
        revisions: menu.revisions,
        result: view,
      },
    ]);
    await gm.campaignFrame({
      ...browse,
      actionKey: 'APP-011::CTA::006',
      navigationRequestId: randomUUID(),
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'navigation.form-action.refusal' });
    const back = {
      ...browse,
      sourceFormId: 'CMP-012',
      actionKey: 'CMP-012::CTA::002',
      navigationRequestId: archiveNavigationId('browse-menu', archive.archiveId, randomUUID()),
    } as const;
    await gm.campaignFrame(back);
    expect(gm.sent[0]).toMatchObject({ presentation: { base: menu.base } });
    const returned = gm.sent[0];
    await gm.campaignFrame(back);
    expect(gm.sent).toEqual([returned]);
    await gm.campaignFrame({ ...browse, actionKey: 'APP-011::CTA::003' });
    expect(gm.sent[0]).toMatchObject({
      messageType: 'navigation.form-action.refusal',
      refusal: { code: 'IDEMPOTENCY_CONFLICT', detail: 'PAYLOAD_MISMATCH' },
    });
    await gm.campaignFrame(read);
    expect(gm.sent[0]).toMatchObject({ messageType: 'read.refusal' });
    expect(h.db.serialize().equals(atMenu)).toBe(true);
    const action = {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId: 'APP-011',
      actionKey: 'APP-011::CTA::006',
      expectedProjectionRevision: menu.revisions.projectionRevision,
    } as const;
    const owner = {
      trusted: gm.c.trusted(),
      gmLocalContextId: h.gmLocalContextId,
      networkScopeId: null,
      networkContextId: null,
      ordinaryParticipant: false,
      current: null,
    };
    expect(confirmedHostedContext(h.db, owner)).toBe(false);
    expect(finishedGmRoute(h.db, action, owner)).toBe(h.gmLocalContextId);
    for (const other of [
      { trusted: false },
      { ordinaryParticipant: true },
      { networkScopeId: randomUUID() },
      { networkContextId: randomUUID() },
      { gmLocalContextId: randomUUID() },
      { gmLocalContextId: null },
    ])
      expect(finishedGmRoute(h.db, action, { ...owner, ...other })).toBeNull();
    const freshSocket = { ...owner, gmLocalContextId: null };
    const resume = {
      messageType: 'campaign.local-context.resume',
      protocolVersion: 3,
      gmLocalContextId: h.gmLocalContextId,
      reconnectRequestId: randomUUID(),
      knownRevisions: menu.revisions,
      supportedWorkflowCommandIds: [
        'UI-CMD-CAMPAIGN-CREATE',
        CAMPAIGN_FINISH,
        GM_IMPORT_COMMAND,
        ...Object.values(GM_LINK_COMMANDS),
      ],
      unacknowledgedCommandIds: [fresh.commandId],
    } as const;
    expect(finishedGmRoute(h.db, resume, freshSocket)).toBe(h.gmLocalContextId);
    const home = {
      ...freshSocket,
      current: { formId: 'APP-001', contextId: null, finishedGmLocalContextId: h.gmLocalContextId },
    } as const;
    const launch = { ...action, sourceFormId: 'APP-001', actionKey: 'APP-001::CTA::002' } as const;
    expect(finishedGmRoute(h.db, launch, home)).toBe(h.gmLocalContextId);
    expect(finishedGmRoute(h.db, launch, freshSocket)).toBeNull();
    expect(finishedGmRoute(h.db, action, home)).toBeNull();
    gm.c.gmLocalContextId = null;
    await gm.campaignFrame(resume);
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.replay', receipt: reply.receipt });
    expect(gm.sent.at(-1)).toMatchObject({ presentation: { base: { formId: 'APP-011' } } });
    await gm.campaignFrame(action);
    expect(gm.sent[0]).toMatchObject({ presentation: { base: { formId: 'CMP-001' } } });
    expect(finishedGmRoute(h.db, resume, freshSocket)).toBe(h.gmLocalContextId);
    expect(confirmedHostedContext(h.db, owner)).toBe(false);
    expect(witness()).toEqual(finishedRows);
    // A damaged earlier archive must not strand a healthy later draft when
    // the GM enters from another tab without the context ticket (ADR 0064).
    const draft = (await gm.campaign.project(gm.c)).base;
    for (const [select, update] of [
      [
        'SELECT record_sha256 AS original FROM campaign_draft WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
        'UPDATE campaign_draft SET record_sha256=? WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
      ],
      [
        'SELECT final_checkpoint_hash AS original FROM campaign_finish WHERE campaign_id=?',
        'UPDATE campaign_finish SET final_checkpoint_hash=? WHERE campaign_id=?',
      ],
    ] as const) {
      const { original } = h.db.prepare<[string], { original: string }>(select).get(h.campaignId)!;
      expect(h.db.prepare(update).run('0'.repeat(64), h.campaignId).changes).toBe(1);
      const damaged = h.db.serialize();
      gm.c.gmLocalContextId = null;
      gm.sent.length = 0;
      await gm.campaign.handle(
        {
          ...launch,
          navigationRequestId: randomUUID(),
          expectedProjectionRevision: zero.projectionRevision,
        },
        gm.c,
        {
          formId: 'APP-001',
          ready: true,
          revisions: zero,
          advance: () => zero,
          enter() {},
          exit() {},
          base: (): never => {
            throw new Error('No shell exit during GM launch');
          },
        },
        (message) => gm.sent.push(message),
      );
      expect(gm.sent[0]).toMatchObject({
        presentation: {
          base: {
            formId: 'APP-011',
            roleFilteredPayload: { campaignLibraryState: { status: 'ARCHIVE_UNAVAILABLE' } },
          },
        },
      });
      expect(JSON.stringify(gm.sent)).not.toContain(archive.archiveId);
      await gm.campaignFrame({
        ...resume,
        reconnectRequestId: randomUUID(),
        unacknowledgedCommandIds: [],
      });
      expect(gm.sent.at(-1)).toMatchObject({ presentation: { base: draft } });
      expect(h.db.serialize().equals(damaged)).toBe(true);
      expect(h.db.prepare(update).run(original, h.campaignId).changes).toBe(1);
    }
  }, 60000);
  it('checks private password proofs, persists no raw secret, and replays A-to-B after B-to-C', async () => {
    await nav('CMP-008', 'CMP-008::CTA::006');
    const a = 'Valid fixture secret',
      b = 'Changed fixture secret B',
      c = 'Changed fixture secret C';
    const first = campaignLifecycleGmRequest(await current(), 'CMP-015::CTA::003', randomUUID(), {
      currentMasterPassword: a,
      newMasterPassword: b,
      newMasterPasswordConfirmation: b,
    });
    const before = h.db.serialize();
    await gm.send({
      ...first,
      payload: { ...first.payload, currentMasterPassword: 'Incorrect existing secret' },
    });
    expect(gm.sent[0]).toMatchObject({ messageType: 'command.refusal' });
    expect(h.db.serialize().equals(before)).toBe(true);
    await gm.send(first);
    expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    const original = structuredClone(gm.sent[0]);
    await nav('CMP-008', 'CMP-008::CTA::006');
    const second = campaignLifecycleGmRequest(await current(), 'CMP-015::CTA::003', randomUUID(), {
      currentMasterPassword: b,
      newMasterPassword: c,
      newMasterPasswordConfirmation: c,
    });
    await gm.send(second);
    expect(gm.sent[0], JSON.stringify(gm.sent)).toMatchObject({ messageType: 'command.result' });
    const after = h.db.serialize();
    await gm.send(first);
    expect(gm.sent[0]).toEqual({
      ...original,
      messageType: 'command.replay',
      lifecycleState: 'IDEMPOTENT_REPLAY',
    });
    expect(h.db.serialize().equals(after)).toBe(true);
    for (const secret of [a, b, c]) {
      expect(h.db.serialize().includes(Buffer.from(secret))).toBe(false);
      expect(JSON.stringify(gm.sent)).not.toContain(secret);
    }
    expect(JSON.stringify(gm.sent)).not.toMatch(
      /saltBase64|verifierBase64|beforeVerifier|afterVerifier/,
    );
  });
};

export function registerTransportAndReview() {
  describe('local network application with durable SQLite and real Node peers', transportCases);
  describe('actual GM request review orchestration', gmReviewCases);
  describe('NET-016 and shared CMP-007/GM-001/GRP-001 campaign lobby', preStartPanelCases);
}
export function registerGmLifecycle() {
  describe('#174 actual GM lifecycle handlers', gmLifecycleCases);
}
