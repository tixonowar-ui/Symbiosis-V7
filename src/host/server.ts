import { loadEnemySourceCatalog } from './enemy-catalog.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  readHostLocalCharacterOwner,
  readHostLocalCharacterCursor,
  readHostLocalOwnedCharacters,
  readHostLocalSeatHandoff,
  recordHostLocalCharacterBirth,
  saveHostLocalCharacterCursor,
} from '../persistence/host-local-seat.js';
import { createHostLocalSeatRuntime, type HostSeatClient } from './host-local-seat-runtime.js';
import { readHostSeatGmReceipt, restoreHostSeatGmForm } from './host-seat-gm-return.js';
import type { WorkflowCommandCapabilityId } from '../shared/wire-protocol.js';
import {
  HOST_OWNER_BIND_FINALS,
  HOST_OWNER_PROFILE_CREATE,
  HOST_SEAT_ACK,
} from '../shared/host-seat.js';
import { loadEnemyAuthoringSourceCatalog } from './enemy-authoring-catalog.js';
import { loadNpcAuthoringSourceCatalog } from './npc-catalog.js';
import { loadNpcArtCatalog } from './npc-art.js';
import { createNpcHostSupport } from './npc-application.js';
import { createCampaignGmScheduler } from './campaign-network-executor.js';
import {
  readActiveLocalGmContext,
  readCampaignCreationCursor,
  readCampaignCreationOrigin,
  readHostedCampaignCreationOrigin,
  readCampaignOwnerBinding,
} from '../persistence/campaign-creation.js';
import { hasFinishedGmVisit } from '../persistence/campaign-finish.js';
import { readNpcCalendarContextInTransaction } from '../persistence/campaign-admission-decision.js';
import { createCampaignAdmissionRules } from './campaign-admission-service.js';
import { validateMasterSecretVerifier } from './campaign-secret.js';
import {
  commitCreationFinalization,
  preflightCreationFinalization,
  creationFinalizationStageForCheckpoint,
  creationFinalizationPresentationForm,
  deriveCreationFinalizationView,
  advanceCreationFinalizationPresentation,
} from './creation-finalization.js';
import {
  normalizeCreationFinalizationRequest,
  type CreationFinalizationRequest,
  type CreationFinalizationFormId,
} from './creation-finalization-contract.js';
import { projectChr032, projectChr025 } from './projections/chr-creation-validation.js';
import { projectCreationCorrection } from './projections/chr-creation-correction.js';
import {
  commitFiveStartingPositions,
  preflightFiveStartingPositions,
  advanceFiveStartingPositionsPresentation,
} from './creation-five-starting-positions.js';
import {
  fiveStartingPositionsStageForCheckpoint,
  fiveStartingPositionsPresentationForm,
  normalizeFiveStartingPositionsRequest,
  type FiveStartingPositionsRequest,
} from './creation-five-starting-positions-contract.js';
import { canonicalFiveStartingPositionsCatalog } from './five-starting-positions-catalog.js';
import { projectChr037 } from './projections/chr-five-starting-positions.js';
import {
  commitStartingMoney,
  preflightStartingMoney,
  advanceStartingMoneyPresentation,
} from './creation-starting-money.js';
import {
  startingMoneyStageForCheckpoint,
  startingMoneyPresentationForm,
  normalizeStartingMoneyRequest,
  type StartingMoneyRequest,
} from './creation-starting-money-contract.js';
import { canonicalStartingMoneyCatalog } from './starting-money-catalog.js';
import { projectChr038 } from './projections/chr-starting-money.js';
import { canonicalWeaponProfileCatalog } from './weapon-profile-catalog.js';
import {
  commitWeaponProfile,
  preflightWeaponProfile,
  advanceWeaponProfilePresentation,
  weaponProfileForm,
} from './creation-weapon-profile.js';
import {
  normalizeWeaponProfileRequest,
  type WeaponProfileRequest,
} from './creation-weapon-profile-contract.js';
import { projectChr023, projectChr024, projectChr031 } from './projections/chr-weapon-profile.js';
import {
  advancePureCompositionPresentation,
  isHistoricPureSkillCheckpoint,
} from './creation-pure-composition.js';
import { projectPureChr019 } from './projections/chr-symbionts.js';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  createCampaignCreationRuntime,
  type CampaignConnection,
  type CampaignHostMessage,
} from './campaign-creation.js';
import { createCampaignBindManager } from './campaign-bind.js';
import { isTrustedLocalMasterConnection } from './local-master-trust.js';
import { isTrustedLocalHttpAppConnection } from './local-app-boundary.js';
import {
  postSaveRevisions,
  postSaveReceiptView,
  openPlayerPostSave,
  projectLocalPostSave,
  loadPlayerPostSave,
  navigateLocalPostSave,
  validatePostSaveSource,
  normalizePostSaveRequest,
  commitLocalPostSave,
  metadataForFinal,
  readProvisionalVariant,
  type LocalPostSaveDependencies,
} from './local-character-post-save.js';
import {
  loadLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import { commitIdentityCheckpoint } from './identity-checkpoint.js';
import {
  readLocalCharacterOwner,
  readPostSaveCommandById,
  readPostSaveCursor,
  writePostSaveCursor,
  readPostSaveRestoreCommand,
  type PostSaveHead,
  type VariantInitializationProof,
} from '../persistence/index.js';
import type { PostSaveCommandResult, PostSaveRequest } from '@shared/local-character-post-save.js';
import {
  createArchivedCharacterExportContext,
  projectArchivedCharacterExport,
  commitArchivedCharacterExport,
  type ArchivedCharacterExportAuthority,
  type ArchivedCharacterExportDependencies,
} from './local-character-archive-export.js';

import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { RawData, WebSocket } from 'ws';

import { LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS } from '@generated/types/local-character-portraits.js';
import {
  decodeClientMessage,
  decodeClientMessageV2,
  decodeClientMessageV3,
  encodeHostMessage,
  encodeHostMessageV2,
  encodeHostMessageV3,
  redactProtocolInputRefusal,
  WIRE_PROTOCOL_VERSION,
  WIRE_PROTOCOL_V2_VERSION,
  WIRE_PROTOCOL_V3_VERSION,
} from '@shared/index.js';
import type {
  AddressableRouteIntentV2Message,
  AddressableRouteRefusalV2Message,
  ClientToHostMessage,
  ClientToHostV2Message,
  ClientToHostV3Message,
  CommandRefusalMessage,
  CommandReceipt,
  CommandReplayMessage,
  CommandResultMessage,
  FormActionIntentV2Message,
  FormActionRefusalV2Message,
  HostToClientMessage,
  HostToClientV2Message,
  HostToClientV3Message,
  IdentityDraftRefusalV3Message,
  IdentityDraftReplaceV3Message,
  IdentityDraftResultV3Message,
  IdentityDraftScope,
  JsonObject,
  ProjectionSnapshotV2Message,
  ProtocolVocabulary,
  PresentedBaseForm,
  PresentedLayerForm,
  RevisionVector,
  WireV2Vocabulary,
  WireV3Vocabulary,
  WorkflowCommandId,
} from '@shared/index.js';

import { listLocalCharacters, loadDeviceId, readLocalCharacter } from '../persistence/index.js';
import type { RevisionImpact } from '../persistence/index.js';
import { createIdentityDraftRuntime } from './identity-draft.js';
import type { IdentityDraftRuntime } from './identity-draft.js';
import { loadCreationDecisionConsequenceCatalog } from './creation-decision-consequence-catalog.js';
import { loadCreationSkillCatalog } from './creation-skill-catalog.js';
import { deriveChr014SkillCardView } from './creation-skill-card.js';
import {
  deriveChr013SkillCatalogView,
  deriveChr015SkillSelectionView,
  hasSkillCardNavigationState,
} from './creation-skill-selection.js';
import {
  deriveChr009AssignmentView,
  deriveChr011ClassView,
  deriveChr012StatsView,
} from './creation-stat-assignment.js';
import {
  commitCreationRoll,
  CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID,
  CreationRollCommitApplicationError,
  normalizeCreationRollCommitRequest,
  preflightCreationRoll,
} from './creation-roll-commit.js';
import {
  advanceCreationSymbiontRollProjection,
  commitCreationSymbiontRoll,
  preflightCreationSymbiontRoll,
} from './creation-symbiont-commands.js';
import {
  CreationSymbiontApplicationError,
  normalizeSymbiontRollCommitRequest,
  type SymbiontRollCommitCommandRequest,
} from './creation-symbiont-contract.js';
import {
  commitAdvisorIntelligenceFloorRoll,
  preflightAdvisorIntelligenceFloorRoll,
} from './creation-advisor-intelligence-floor.js';
import {
  normalizeAdvisorIntelligenceFloorRollRequest,
  type AdvisorIntelligenceFloorRollCommandRequest,
} from './creation-advisor-intelligence-floor-contract.js';
import { commitManualAdvisorIw, preflightManualAdvisorIw } from './creation-manual-advisor.js';
import {
  normalizeManualAdvisorIwRollRequest,
  type ManualAdvisorIwRollCommandRequest,
} from './creation-manual-advisor-contract.js';
import {
  commitManualInteractionConfirmation,
  preflightManualInteractionConfirmation,
} from './creation-manual-interaction.js';
import {
  MANUAL_INTERACTION_CONFIRMATION_VARIANT,
  normalizeManualInteractionConfirmationRequest,
  type ManualInteractionConfirmationRequest,
} from './creation-manual-interaction.js';
import type { CreationRollCommitCommandRequest } from './creation-set-decide.js';
import {
  advanceCreationSkillCardPresentation,
  advanceCreationSkillCatalogPresentation,
  advanceCreationSkillSelectionProjection,
  advanceCreationWizardProjection,
  commitCreationSetDecide,
  CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID,
  currentCreationWizardRevisions,
  currentStatRollAttempt,
  deriveCreationSetAbandonmentDialogContext,
  CreationSetDecideApplicationError,
  loadCreationWizardCheckpoint,
  loadCreationWizardCommandByCommandId,
  normalizeCreationSetDecideRequest,
  preflightCreationSetDecide,
} from './creation-set-decide.js';
import type {
  CreationSetAbandonmentDialogContext,
  CreationSetDecideCommandRequest,
  DurableCreationWizardCheckpoint,
} from './creation-set-decide.js';
import { IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID } from './identity-checkpoint.js';
import type { IdentityCheckpointCommandRequest } from './identity-checkpoint.js';
import {
  commitCreationWizardCheckpoint,
  CreationWizardCheckpointApplicationError,
  normalizeCreationWizardCheckpointRequest,
  preflightCreationWizardCheckpoint,
} from './creation-wizard-checkpoint.js';
import type { CreationWizardCheckpointCommandRequest } from './creation-wizard-checkpoint.js';
import {
  commitArmorBundleQualityRoll,
  preflightArmorBundleQualityRoll,
} from './creation-armor-bundle.js';
import {
  normalizeArmorBundleQualityRollRequest,
  type ArmorBundleQualityRollRequest,
} from './creation-armor-bundle-contract.js';
import { loadArmorBundleCatalog } from './armor-bundle-catalog.js';
import { loadStartingWeaponCatalog } from './starting-weapon-catalog.js';
import {
  commitStartingWeaponQualityRoll,
  preflightStartingWeaponQualityRoll,
} from './creation-starting-weapon.js';
import {
  normalizeStartingWeaponQualityRollRequest,
  type StartingWeaponQualityRollRequest,
} from './creation-starting-weapon-contract.js';
import {
  CHR_022_FORM_ID,
  CHR_022_RETURN_ACTION_KEY,
  projectChr022,
} from './projections/chr-starting-weapon.js';
import {
  CHR_019_ARMOR_ENTRY_ACTION_KEY,
  CHR_021_FORM_ID,
  CHR_021_CONFIRM_ACTION_KEY,
  CHR_021_RETURN_ACTION_KEY,
  projectChr021,
} from './projections/chr-armor-bundle.js';
import { loadProtocolVocabulary } from './protocol-vocabulary.js';
import type { loadSkillStageCatalog } from './skill-stage-catalog.js';
import { loadSymbiontCatalog } from './symbiont-stage-catalog.js';
import type { SymbiontSpeciesKey } from '../domain/index.js';
import {
  APP_001_ACTION_KEYS,
  APP_001_PLAYER_ACTION_KEY,
  APP_002_CREATE_CHARACTER_ACTION_KEY,
  APP_002_LOCAL_CHARACTERS_ACTION_KEY,
  APP_002_VERTICAL_ACTION_KEYS,
  APP_002_ROUTE,
  APP_004_CREATE_CHARACTER_ACTION_KEY,
  APP_004_RETURN_TO_PLAYER_MENU_ACTION_KEY,
  APP_004_ROUTE,
  APP_004_VERTICAL_ACTION_KEYS,
  loadAppProjectionCatalog,
  projectApp001Bootstrap,
  projectApp002,
  projectApp004,
  projectAppForm,
} from './projections/app.js';
import type { AppProjectionCatalog } from './projections/app.js';
import {
  CHR_001_CANCEL_ACTION_KEY,
  CHR_001_CHECKPOINT_ACTION_KEYS,
  CHR_001_FORM_ID,
  CHR_001_INITIAL_ACTION_KEYS,
  CHR_001_ROUTE,
  CHR_002_FORM_ID,
  CHR_002_INITIAL_ACTION_KEYS,
  CHR_002_ROUTE,
  CHR_003_FORM_ID,
  CHR_003_COMMITTED_ACTION_KEYS,
  CHR_003_REQUEST_ACTION_KEYS,
  CHR_003_ROUTE,
  CHR_004_FORM_ID,
  CHR_004_COMPLETE_ACTION_KEYS,
  CHR_004_PENDING_ACTION_KEYS,
  CHR_004_ROUTE,
  CHR_005_FORM_ID,
  CHR_006_FORM_ID,
  CHR_007_FORM_ID,
  CHR_008_FORM_ID,
  CHR_009_FORM_ID,
  CHR_009_ROUTE,
  CHR_010_FORM_ID,
  CHR_010_INITIAL_ACTION_KEYS,
  CHR_010_ROUTE,
  CHR_016_FORM_ID,
  CHR_016_INITIAL_ACTION_KEYS,
  CHR_016_ROUTE,
  CHR_011_FORM_ID,
  CHR_011_INITIAL_ACTION_KEYS,
  CHR_011_ROUTE,
  CHR_012_CHECKPOINT_ACTION_KEYS,
  CHR_012_FORM_ID,
  CHR_012_ROUTE,
  CHR_013_ACTION_KEYS,
  CHR_013_CONTINUE_ACTION_KEY,
  CHR_013_FORM_ID,
  CHR_013_ROUTE,
  CHR_014_ACTION_KEYS,
  CHR_014_FORM_ID,
  CHR_014_READ_ONLY_ACTION_KEYS,
  CHR_014_RETURN_ACTION_KEY,
  CHR_014_ROUTE,
  CHR_015_CHECKPOINTED_ACTION_KEYS,
  CHR_015_FORM_ID,
  CHR_015_INITIAL_ACTION_KEYS,
  CHR_015_PARTIAL_ACTION_KEYS,
  CHR_015_RETURN_ACTION_KEY,
  CHR_015_ROUTE,
  CHR_028_FORM_ID,
  CHR_036_FORM_ID,
  CHR_036_INITIAL_ACTION_KEYS,
  CHR_036_ROUTE,
  projectChr001,
  projectChr003,
  projectChr004,
  projectChr028,
  projectCreationSetDecision,
  CREATION_SET_DECISION_FORMS,
  CHR_028_ROUTE,
  CHR_028_WARNING_ACTION_KEYS,
  creationSetDecisionFormContract,
  creationSetDecisionPendingActionKeys,
  chr009CheckpointActionKeys,
  projectInitialChr001,
  projectInitialChr002,
  projectInitialChr009,
  projectInitialChr010,
  projectInitialChr011,
  projectInitialChr016,
  projectInitialChr036,
  projectChr012,
  projectChr013,
  projectChr014,
  projectChr015,
} from './projections/chr.js';
import {
  CHR_017_FORM_ID,
  CHR_017_RANDOM_START_ACTION_KEY,
  CHR_019_FORM_ID,
  CHR_020_FORM_ID,
  CHR_041_FORM_ID,
  projectChr017,
  projectChr019,
  projectChr020,
  projectChr041,
} from './projections/chr-symbionts.js';
import {
  CHR_017_MANUAL_COMPOSITION_ACTION_KEY,
  CHR_018_FORM_ID,
  CHR_018_RETURN_ACTION_KEY,
  CHR_018_ROUTE,
  CHR_019_PREVIEW_ACTION_KEY,
  CHR_019_RETURN_ACTION_KEY,
  CHR_042_FORM_ID,
  CHR_042_RETURN_ACTION_KEY,
  projectManualChr017,
  projectManualChr018,
  projectManualChr019,
  projectManualChr041,
  projectManualChr042,
} from './projections/chr-manual-symbionts.js';
import {
  advanceArmorBundlePresentation,
  advanceStartingWeaponPresentation,
  advanceManualSymbiontPresentation,
  handleSymbiontAddressableRoute,
} from './creation-manual-composition-navigation.js';
import { loadSymbiontMediaCatalog } from './symbiont-media.js';
import { createCampaignNetworkRuntime } from './campaign-network-runtime.js';
import { loadNetworkApplicationConfig } from './network-application-config.js';
import {
  pendingImportSourceRequest,
  readImportSource,
  sendImportSource,
} from './import-source-peer.js';
import { requireSource } from './import-source-proof.js';
import { createLocalNetworkPeer } from './network-local-peer.js';
import {
  createLocalNetworkRuntime,
  createGmNetworkRuntime,
  type LocalNetworkConnection,
  type LocalNetworkHostMessage,
  type LocalNetworkClientMessage,
} from './network-application.js';
import {
  NETWORK_WORKFLOW_COMMAND_IDS,
  NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS,
} from '../shared/device-admission.js';

export interface HostServerConfig {
  /** Explicit export-fixture adapter; normal startup supplies no campaign authority. */
  readonly readArchivedCharacterExportAuthority?: () => ArchivedCharacterExportAuthority | null;
  readonly advanceRevisions: (impact: RevisionImpact) => RevisionVector;
  readonly allocateCreationBranchUuid: () => string;
  readonly allocateCreationRollRequestId: () => string;
  readonly allocateContextId: () => string;
  readonly allocateLocalCharacterId: () => string;
  readonly allocateReceiptId: () => string;
  readonly allocateWizardCheckpointId: () => string;
  readonly database: Parameters<typeof loadDeviceId>[0];
  readonly onFrameError: (error: unknown) => void;
  readonly projectRoot: string;
  readonly readRevisions: () => RevisionVector;
  readonly sampleCreationD20: () => number;
  readonly staticRoot: string;
}

export interface HostNetworkConfig {
  readonly interface: string;
  readonly port: number;
}

type CommandRequest = Extract<ClientToHostMessage, { readonly messageType: 'command.request' }>;
type HostVocabulary = ProtocolVocabulary & WireV3Vocabulary;
type FormActionTerminal = FormActionRefusalV2Message | ProjectionSnapshotV2Message;
type CommandTerminal = CommandRefusalMessage | CommandResultMessage;
interface CommandJournalEntry {
  readonly durableCharacterId?: string;
  readonly request: CommandRequest;
  readonly terminal: CommandTerminal;
}
type CommandJournal = Map<string, CommandJournalEntry>;
interface ActiveCreationLayer {
  /** Non-null only while CHR-028 is the reversible, command-capable warning. */
  readonly dialogContext: CreationSetAbandonmentDialogContext | null;
  readonly presented: PresentedLayerForm;
}
interface CreationWizardCapabilities {
  readonly checkpoint: boolean;
  readonly rollCommit: boolean;
  readonly setDecide: boolean;
  readonly weaponProfileSubmit: boolean;
}
interface ConfirmedNavigationContext {
  readonly finishedGmLocalContextId?: string;
  readonly postSaveScopeId?: string | undefined;
  readonly postSaveReplayCommandId?: string | undefined;
  readonly variantInitializationProof?: VariantInitializationProof | undefined;
  readonly restoredPostSaveCursor?: {
    readonly scopeId: string;
    readonly commandId: string;
    readonly formId: string;
  };
  readonly contextId: string | null;
  readonly deviceId: string;
  readonly entityLocalCharacterId: string | null;
  readonly entityRevisions: RevisionVector | null;
  readonly formId:
    | 'APP-001'
    | 'APP-002'
    | 'APP-004'
    | 'APP-009'
    | 'APP-010'
    | 'CHR-026'
    | 'CHR-039'
    | 'CHR-040'
    | typeof CHR_002_FORM_ID
    | typeof CHR_003_FORM_ID
    | typeof CHR_004_FORM_ID
    | typeof CHR_005_FORM_ID
    | typeof CHR_006_FORM_ID
    | typeof CHR_007_FORM_ID
    | typeof CHR_008_FORM_ID
    | typeof CHR_009_FORM_ID
    | typeof CHR_011_FORM_ID
    | typeof CHR_012_FORM_ID
    | typeof CHR_013_FORM_ID
    | typeof CHR_014_FORM_ID
    | typeof CHR_015_FORM_ID
    | typeof CHR_001_FORM_ID
    | typeof CHR_010_FORM_ID
    | typeof CHR_016_FORM_ID
    | typeof CHR_036_FORM_ID
    | 'CHR-017'
    | 'CHR-018'
    | 'CHR-019'
    | 'CHR-020'
    | 'CHR-021'
    | 'CHR-022'
    | 'CHR-023'
    | 'CHR-024'
    | 'CHR-025'
    | 'CHR-032'
    | 'CHR-037'
    | 'CHR-038'
    | 'CHR-041'
    | 'CHR-042';
  readonly identityDraftScope: IdentityDraftScope | null;
}
type ConfirmedPlayerContext = ConfirmedNavigationContext & { readonly contextId: string };
type NavigationJournal = Map<
  string,
  {
    readonly nextContext: ConfirmedNavigationContext | undefined;
    readonly nextLayer: ActiveCreationLayer | undefined;
    readonly request: FormActionIntentV2Message;
    readonly terminal: FormActionTerminal;
  }
>;
type AddressableRouteTerminal = AddressableRouteRefusalV2Message | ProjectionSnapshotV2Message;
type AddressableNavigationJournal = Map<
  string,
  {
    readonly nextContext: ConfirmedNavigationContext | undefined;
    readonly request: AddressableRouteIntentV2Message;
    readonly terminal: AddressableRouteTerminal;
  }
>;
interface ConnectionNavigation {
  readonly campaign: CampaignConnection;
  readonly network: LocalNetworkConnection;
  activeLayer: ActiveCreationLayer | null;
  current: ConfirmedNavigationContext | null;
  networkExitAssignment: {
    readonly navigationRequestId: string;
    readonly context: ConfirmedNavigationContext;
    readonly revisions: RevisionVector;
  } | null;
  executableWorkflowCommandIds: ReadonlySet<WorkflowCommandId>;
  sessionEstablished: boolean;
}
interface LibraryRevisionRuntime {
  readonly commitIncrement: () => number;
  readonly preflightIncrement: () => void;
  readonly read: () => number;
}
interface NavigationDependencies {
  readonly networkConfig: Awaited<ReturnType<typeof loadNetworkApplicationConfig>>;
  readonly candidate?: {
    readonly targetLocalOwnerId: string;
    readonly handoffId: string;
    readonly candidateAckReceiptId: string;
    readonly stillActive: () => boolean;
  };
  readonly campaignCreation: ReturnType<typeof createCampaignCreationRuntime>;
  readonly gmScheduler: ReturnType<typeof createCampaignGmScheduler>;
  readonly network: ReturnType<typeof createLocalNetworkRuntime>;
  readonly gmNetwork: ReturnType<typeof createGmNetworkRuntime>;
  readonly archivedCharacterExport?: ArchivedCharacterExportDependencies;
  readonly localCharacterExportBaseline: LocalCharacterExportBaseline;
  readonly advanceRevisions: HostServerConfig['advanceRevisions'];
  readonly allocateCreationBranchUuid: HostServerConfig['allocateCreationBranchUuid'];
  readonly allocateCreationRollRequestId: HostServerConfig['allocateCreationRollRequestId'];
  readonly allocateContextId: HostServerConfig['allocateContextId'];
  readonly allocateLocalCharacterId: HostServerConfig['allocateLocalCharacterId'];
  readonly allocateReceiptId: HostServerConfig['allocateReceiptId'];
  readonly allocateWizardCheckpointId: HostServerConfig['allocateWizardCheckpointId'];
  readonly armorBundleCatalog: Awaited<ReturnType<typeof loadArmorBundleCatalog>>;
  readonly startingWeaponCatalog: Awaited<ReturnType<typeof loadStartingWeaponCatalog>>;
  readonly catalog: AppProjectionCatalog;
  readonly creationDecisionConsequenceCatalog: Awaited<
    ReturnType<typeof loadCreationDecisionConsequenceCatalog>
  >;
  readonly creationSkillCatalog: Awaited<ReturnType<typeof loadCreationSkillCatalog>>;
  readonly database: HostServerConfig['database'];
  readonly addressableJournal: AddressableNavigationJournal;
  readonly journal: NavigationJournal;
  readonly identityDraft: IdentityDraftRuntime;
  readonly identitySessions: Map<string, ConfirmedNavigationContext>;
  readonly libraryRevision: LibraryRevisionRuntime;
  readonly onFrameError: HostServerConfig['onFrameError'];
  readonly readRevisions: HostServerConfig['readRevisions'];
  readonly sampleCreationD20: HostServerConfig['sampleCreationD20'];
  readonly skillStageCatalog: Awaited<ReturnType<typeof loadSkillStageCatalog>>;
  readonly symbiontCatalog: Awaited<ReturnType<typeof loadSymbiontCatalog>>;
  readonly symbiontMediaCatalog: Awaited<ReturnType<typeof loadSymbiontMediaCatalog>>;
  readonly vocabulary: HostVocabulary;
}
interface NavigationSuccess {
  readonly nextLayer?: ActiveCreationLayer;
  readonly nextContext: ConfirmedNavigationContext;
  readonly snapshot: ProjectionSnapshotV2Message;
}

const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

function creationWizardCapabilities(
  workflowCommandIds: ReadonlySet<WorkflowCommandId>,
): CreationWizardCapabilities {
  return {
    weaponProfileSubmit: workflowCommandIds.has('UI-CMD-PLAYER-WEAPON-REQUEST-SUBMIT'),
    checkpoint: workflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID),
    rollCommit: workflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID),
    setDecide: workflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID),
  };
}

function checkedRevisions(value: RevisionVector): RevisionVector {
  const keys = Object.keys(value);
  const expected = ['actorVisibilityRevision', 'projectionRevision', 'stateRevision'];
  if (keys.length !== expected.length || expected.some((key) => !Object.hasOwn(value, key))) {
    throw new Error(`revision source must contain exactly: ${expected.join(', ')}`);
  }
  for (const key of expected) {
    const revision = value[key as keyof RevisionVector];
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new Error(
        `${key} is ${JSON.stringify(revision)}, expected a non-negative safe integer`,
      );
    }
  }
  if (value.actorVisibilityRevision > value.projectionRevision) {
    throw new Error('actorVisibilityRevision cannot exceed projectionRevision');
  }
  return { ...value };
}

function allocatedId(allocator: () => string, label: string, pattern = UUID_PATTERN): string {
  const value: unknown = allocator();
  if (typeof value !== 'string' || !pattern.test(value) || value === ZERO_UUID) {
    throw new Error(`${label} allocator returned ${JSON.stringify(value)}, expected a UUID`);
  }
  return value;
}

function allocatedWizardCheckpointId(allocator: () => string, characterDraftId: string): string {
  const value: unknown = allocator();
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value === 'NONE' ||
    value === ZERO_UUID
  ) {
    throw new Error(
      `wizard checkpoint allocator returned ${JSON.stringify(value)}, expected a real opaque ID`,
    );
  }
  if (value === characterDraftId) {
    throw new Error('wizard checkpoint allocator reused the character draft ID');
  }
  return value;
}

function allocatedReceiptId(
  allocator: () => string,
  request:
    | ArmorBundleQualityRollRequest
    | StartingWeaponQualityRollRequest
    | WeaponProfileRequest
    | CreationFinalizationRequest
    | FiveStartingPositionsRequest
    | StartingMoneyRequest
    | CreationRollCommitCommandRequest
    | CreationSetDecideCommandRequest
    | CreationWizardCheckpointCommandRequest
    | SymbiontRollCommitCommandRequest
    | AdvisorIntelligenceFloorRollCommandRequest
    | ManualAdvisorIwRollCommandRequest
    | ManualInteractionConfirmationRequest,
): string {
  const value: unknown = allocator();
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value === 'NONE' ||
    value === ZERO_UUID
  ) {
    throw new Error(
      `command receipt allocator returned ${JSON.stringify(value)}, expected a real opaque ID`,
    );
  }
  if (
    value === request.commandId ||
    value === request.payload.characterDraftId ||
    value === request.payload.wizardCheckpointId
  ) {
    throw new Error('command receipt allocator reused a command, character, or checkpoint ID');
  }
  return value;
}

function assertProcessLocalIdUnused(
  value: string,
  allocatorLabel: string,
  commandJournal: CommandJournal,
): string {
  for (const [commandId, { terminal }] of commandJournal) {
    if (
      commandId === value ||
      (terminal.messageType === 'command.result' && terminal.receipt.receiptId === value)
    ) {
      throw new Error(
        `${allocatorLabel} reused process-local command/receipt ID ${JSON.stringify(value)}`,
      );
    }
  }
  return value;
}

function createLibraryRevisionRuntime(): LibraryRevisionRuntime {
  let revision = 0;
  const preflightIncrement = (): void => {
    if (revision === Number.MAX_SAFE_INTEGER) {
      throw new RangeError('localCharacterLibraryRevision cannot advance past MAX_SAFE_INTEGER');
    }
  };
  return {
    commitIncrement: () => {
      preflightIncrement();
      revision += 1;
      return revision;
    },
    preflightIncrement,
    read: () => revision,
  };
}

function preflightProjectionAdvance(revisions: RevisionVector): void {
  if (revisions.projectionRevision === Number.MAX_SAFE_INTEGER) {
    throw new RangeError('shell projectionRevision cannot advance past MAX_SAFE_INTEGER');
  }
}

function advanceProjection(
  before: RevisionVector,
  writer: HostServerConfig['advanceRevisions'],
): RevisionVector {
  preflightProjectionAdvance(before);
  const after = checkedRevisions(
    writer({ actorVisibilityChanged: false, projectionChanged: true, stateChanged: false }),
  );
  if (
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    after.actorVisibilityRevision !== before.actorVisibilityRevision
  ) {
    throw new Error(
      `projection-only revision writer returned ${JSON.stringify(after)} after ${JSON.stringify(before)}`,
    );
  }
  return after;
}

function projectionSnapshot(
  correlationId: string,
  base: PresentedBaseForm,
  projectionRole: 'player' | 'gm' | null,
  revisions: RevisionVector,
  reason: ProjectionSnapshotV2Message['presentation']['assignment']['reason'] = 'FORM_ACTION',
  layers: readonly PresentedLayerForm[] = [],
): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId, reason },
      base,
      layers,
    },
    projectionRole,
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions,
  };
}

function confirmedPlayerContext(
  current: ConfirmedNavigationContext,
  dependencies: NavigationDependencies,
): current is ConfirmedPlayerContext {
  const active = dependencies.identitySessions.get(current.deviceId)?.identityDraftScope;
  return (
    current.contextId !== null &&
    deviceIdentityMatches(dependencies, current.deviceId) &&
    navigationContextProfileMatches(dependencies, current) &&
    (current.identityDraftScope === null || isDeepStrictEqual(active, current.identityDraftScope))
  );
}

function app002Navigation(
  message: Pick<FormActionIntentV2Message, 'navigationRequestId'>,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  dependencies: NavigationDependencies,
  capabilities: ReadonlySet<WorkflowCommandId>,
): NavigationSuccess {
  const after = advanceProjection(before, dependencies.advanceRevisions);
  const projected = projectApp002(dependencies.catalog, 'player', {
    contextId: current.contextId,
    deviceId: current.deviceId,
    projectionRevision: after.projectionRevision,
    stateRevision: after.stateRevision,
  });
  if (!projected.ok) throw new Error(`APP-002 refused: ${JSON.stringify(projected.refusal)}`);
  return {
    nextContext: {
      ...current,
      entityLocalCharacterId: null,
      entityRevisions: null,
      formId: 'APP-002',
      identityDraftScope: null,
    },
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      {
        availableActionKeys: APP_002_VERTICAL_ACTION_KEYS.filter(
          (key) =>
            key !== 'APP-002::CTA::003' ||
            NETWORK_WORKFLOW_COMMAND_IDS.every((id) => capabilities.has(id)),
        ),
        formId: 'APP-002',
        formType: 'screen',
        roleFilteredPayload: projected.projection,
        routeBindings: [],
        routeTemplate: APP_002_ROUTE,
      },
      'player',
      after,
    ),
  };
}

function app004Navigation(
  message: Pick<FormActionIntentV2Message, 'navigationRequestId'>,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  dependencies: NavigationDependencies,
  reason: ProjectionSnapshotV2Message['presentation']['assignment']['reason'] = 'FORM_ACTION',
): NavigationSuccess {
  const after =
    reason === 'RECONNECT' ? before : advanceProjection(before, dependencies.advanceRevisions);
  const candidate = dependencies.candidate;
  const entries =
    candidate === undefined
      ? listLocalCharacters(dependencies.database).filter((entry) =>
          characterVisibleToOwner(dependencies, current.deviceId, entry.localCharacterId),
        )
      : readHostLocalOwnedCharacters(
          dependencies.database,
          current.deviceId,
          candidate.targetLocalOwnerId,
        )
          .filter((id) => characterVisibleToOwner(dependencies, current.deviceId, id))
          .map((id) => readLocalCharacter(dependencies.database, id));
  const projected = projectApp004(dependencies.catalog, 'player', {
    ...(candidate === undefined
      ? {}
      : {
          hostLocalOwner: {
            targetLocalOwnerId: candidate.targetLocalOwnerId,
            handoffId: candidate.handoffId,
            candidateAckReceiptId: candidate.candidateAckReceiptId,
          },
        }),
    libraryEntries: entries,
    localCharacterLibraryRevision: dependencies.libraryRevision.read(),
    projectionRevision: after.projectionRevision,
    stateRevision: after.stateRevision,
  });
  if (!projected.ok) throw new Error(`APP-004 refused: ${JSON.stringify(projected.refusal)}`);
  return {
    nextContext: {
      ...current,
      postSaveScopeId: undefined,
      postSaveReplayCommandId: undefined,
      variantInitializationProof: undefined,
      entityLocalCharacterId: null,
      entityRevisions: null,
      formId: 'APP-004',
      identityDraftScope: null,
    },
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      {
        availableActionKeys:
          candidate === undefined
            ? APP_004_VERTICAL_ACTION_KEYS
            : [APP_004_CREATE_CHARACTER_ACTION_KEY, 'APP-004::CTA::002'],
        formId: 'APP-004',
        formType: 'screen',
        roleFilteredPayload: {
          ...projected.projection,
          libraryEntries: entries
            .filter((e) => ['DRAFT', 'FINAL', 'VARIANT'].includes(e.lifecycleState))
            .map((e) => {
              let name: string | null = null;
              try {
                const d = postSaveDependencies(dependencies);
                if (e.lifecycleState === 'VARIANT') {
                  name = readProvisionalVariant(d, e.localCharacterId, 'library-inspection')
                    .metadata.name;
                } else {
                  const checkpoint = d.loadCheckpoint(e.localCharacterId);
                  name =
                    e.lifecycleState === 'FINAL'
                      ? metadataForFinal(d, checkpoint).values.name
                      : (checkpoint.finalizationStage?.state.identity.name ??
                        checkpoint.identityStage.request.payload.name);
                }
              } catch {
                /* An owned corrupt draft remains addressable only through the recovery diagnostic. */
              }
              return {
                localCharacterId: e.localCharacterId,
                lifecycleState: e.lifecycleState,
                name,
                selectionFormId:
                  e.lifecycleState === 'VARIANT'
                    ? 'CHR-001'
                    : e.lifecycleState === 'FINAL'
                      ? 'CHR-040'
                      : 'CHR-026',
              };
            }),
        },
        routeBindings: [],
        routeTemplate: APP_004_ROUTE,
      },
      'player',
      after,
      reason,
    ),
  };
}

function characterVisibleToOwner(
  dependencies: NavigationDependencies,
  deviceId: string,
  characterId: string,
): boolean {
  return (
    readLocalCharacterOwner(dependencies.database, characterId)?.ownerDeviceId === deviceId &&
    readHostLocalCharacterOwner(dependencies.database, deviceId, characterId) ===
      (dependencies.candidate?.targetLocalOwnerId ?? null)
  );
}

function characterProfileMatches(
  dependencies: NavigationDependencies,
  deviceId: string,
  characterId: string,
  allowUnsavedDraft = false,
): boolean {
  const db = dependencies.database;
  const profile = dependencies.candidate?.targetLocalOwnerId ?? null;
  const membership = readHostLocalCharacterOwner(db, deviceId, characterId);
  const originalDevice = readLocalCharacterOwner(db, characterId)?.ownerDeviceId;
  if (originalDevice != null) return originalDevice === deviceId && membership === profile;
  if (membership !== null) return false;

  // Ordinary wizard drafts can predate device ownership. Saved FINALs and variants require it.
  const saved = db
    .prepare<[string], { lifecycle_state: string }>(
      'SELECT lifecycle_state FROM local_character WHERE local_character_id = ?',
    )
    .get(characterId);
  if (saved !== undefined) return profile === null && saved.lifecycle_state === 'DRAFT';
  return allowUnsavedDraft;
}

function navigationContextProfileMatches(
  dependencies: NavigationDependencies,
  context: ConfirmedNavigationContext,
): boolean {
  const { deviceId, entityLocalCharacterId, identityDraftScope } = context;
  if (
    entityLocalCharacterId !== null &&
    !characterProfileMatches(dependencies, deviceId, entityLocalCharacterId)
  )
    return false;
  return (
    identityDraftScope === null ||
    characterProfileMatches(
      dependencies,
      deviceId,
      identityDraftScope.characterDraftId,
      dependencies.identityDraft.readScope(identityDraftScope) !== null,
    )
  );
}

function chr001Navigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  dependencies: NavigationDependencies,
): NavigationSuccess {
  const characterDraftId = allocatedId(dependencies.allocateLocalCharacterId, 'local character');
  const wizardCheckpointId = allocatedWizardCheckpointId(
    dependencies.allocateWizardCheckpointId,
    characterDraftId,
  );
  const after = advanceProjection(before, dependencies.advanceRevisions);
  const identityDraftScope = {
    characterDraftId,
    contextId: current.contextId,
    sourceFormId: CHR_001_FORM_ID,
    wizardCheckpointId,
  } as const satisfies IdentityDraftScope;
  dependencies.identityDraft.registerScope(identityDraftScope);
  return {
    nextContext: {
      ...current,
      entityLocalCharacterId: null,
      entityRevisions: null,
      formId: CHR_001_FORM_ID,
      identityDraftScope,
    },
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      {
        availableActionKeys: CHR_001_INITIAL_ACTION_KEYS,
        formId: CHR_001_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr001(characterDraftId, wizardCheckpointId),
        routeBindings: [
          { parameterIndex: 0, source: 'executor-allocated', value: characterDraftId },
        ],
        routeTemplate: CHR_001_ROUTE,
      },
      'player',
      after,
    ),
  };
}

function formActionRefusal(
  message: FormActionIntentV2Message,
  refusal: FormActionRefusalV2Message['refusal'],
  revisions: RevisionVector,
): FormActionRefusalV2Message {
  return {
    messageType: 'navigation.form-action.refusal',
    navigationRequestId: message.navigationRequestId,
    presentationUnchanged: true,
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    refusal,
    revisions,
  };
}

function currentNavigationRevisions(
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): RevisionVector {
  if (connection.network.networkScopeId !== null)
    return dependencies.network.currentVector(connection.network);
  if (connection.campaign.gmLocalContextId !== null)
    return dependencies.campaignCreation.currentVector(connection.campaign);
  const current = connection.current;
  if (current !== null && !navigationContextProfileMatches(dependencies, current))
    return checkedRevisions(dependencies.readRevisions());
  if (current?.postSaveScopeId !== undefined)
    return postSaveRevisions(postSavePresentationHead(current, dependencies));
  if (current === null || current.entityLocalCharacterId === null) {
    return checkedRevisions(dependencies.readRevisions());
  }
  const localCharacter = readLocalCharacter(dependencies.database, current.entityLocalCharacterId);
  return checkedRevisions({
    actorVisibilityRevision: localCharacter.actorVisibilityRevision,
    projectionRevision: localCharacter.projectionRevision,
    stateRevision: localCharacter.stateRevision,
  });
}

function postSaveDependencies(dependencies: NavigationDependencies): LocalPostSaveDependencies {
  return {
    ...(dependencies.candidate === undefined
      ? {}
      : {
          recordScopedRestore(head, formId) {
            rememberCandidateCharacter(
              dependencies,
              head.scope.ownerDeviceId,
              head.scope.entityId,
              formId,
            );
          },
        }),
    database: dependencies.database,
    symbiontCatalog: dependencies.symbiontCatalog,
    baseline: dependencies.localCharacterExportBaseline,
    loadCheckpoint: (id) =>
      loadCreationWizardCheckpoint(
        dependencies.database,
        id,
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
      ),
    resumeForm: (checkpoint) => creationPresentationFormId(checkpoint),
  };
}
function postSavePresentationHead(
  current: ConfirmedNavigationContext,
  dependencies: NavigationDependencies,
): PostSaveHead {
  if (current.postSaveScopeId === undefined) throw new Error('post-save presentation has no scope');
  const head = loadPlayerPostSave(postSaveDependencies(dependencies), current.postSaveScopeId);
  if (current.postSaveReplayCommandId === undefined) return head;
  const known = readPostSaveCommandById(
    dependencies.database,
    current.postSaveReplayCommandId,
    current.deviceId,
  );
  if (known === null || known.head.scope.scopeId !== head.scope.scopeId)
    throw new Error('replay presentation has no bound receipt');
  validatePostSaveSource(postSaveDependencies(dependencies), head);
  return postSaveReceiptView(
    head,
    known.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>,
  );
}
function postSaveNavigation(
  head: PostSaveHead,
  current: ConfirmedPlayerContext,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  correlationId: string,
  reason: ProjectionSnapshotV2Message['presentation']['assignment']['reason'],
  replayCommandId?: string,
): NavigationSuccess {
  const base = projectLocalPostSave(
    postSaveDependencies(dependencies),
    head,
    connection.executableWorkflowCommandIds,
    replayCommandId !== undefined,
  );
  return {
    nextContext: {
      ...current,
      formId: base.formId as ConfirmedNavigationContext['formId'],
      identityDraftScope: null,
      variantInitializationProof: undefined,
      entityLocalCharacterId: head.scope.entityId,
      entityRevisions: postSaveRevisions(head),
      postSaveScopeId: head.scope.scopeId,
      postSaveReplayCommandId: replayCommandId,
    },
    snapshot: projectionSnapshot(correlationId, base, 'player', postSaveRevisions(head), reason),
  };
}

// A delayed legacy reply must not put a replaced local projection back on the wire.
const ordinaryOnlySockets = new WeakSet<WebSocket>();
type SeatRuntime = ReturnType<typeof createHostLocalSeatRuntime>;
type SeatSocket = {
  readonly runtime: SeatRuntime;
  readonly client: HostSeatClient;
  readonly rememberSupported: (ids: readonly WorkflowCommandCapabilityId[]) => void;
};
const seatSockets = new WeakMap<WebSocket, SeatSocket>();
// Notifications may outlive the form and socket grant that subscribed to them.
const deliveryEpoch = new AsyncLocalStorage<number>();

function bindDelivery<T>(send: (value: T) => void): (value: T) => void {
  const epoch = deliveryEpoch.getStore();
  if (epoch === undefined) throw new Error('Cannot bind a delivery outside its socket epoch');
  // The GM scheduler installs its own work token after this callback is registered.
  // Retaining only the delivery epoch lets it distinguish its current work from other pending calls.
  return (value) => deliveryEpoch.run(epoch, send, value);
}

function currentDelivery(socket: WebSocket): boolean {
  const binding = seatSockets.get(socket);
  return (
    !binding ||
    (socket.readyState === socket.OPEN &&
      deliveryEpoch.getStore() === binding.runtime.deliveryEpoch())
  );
}

function sendChecked(
  socket: WebSocket,
  message: HostToClientMessage,
  vocabulary: ProtocolVocabulary,
  allowAfterOrdinaryPurge = false,
): void {
  if (!currentDelivery(socket) || (!allowAfterOrdinaryPurge && ordinaryOnlySockets.has(socket)))
    return;
  const encoded = encodeHostMessage(message, vocabulary);
  if (!encoded.ok) {
    throw new Error(`host produced an invalid wire v1 message: ${JSON.stringify(encoded.refusal)}`);
  }
  socket.send(encoded.text);
}

function sendCheckedV2(
  socket: WebSocket,
  message: HostToClientV2Message,
  vocabulary: WireV2Vocabulary,
  fromOrdinaryRuntime = false,
  fromHostSeat = false,
): void {
  if (!currentDelivery(socket) || (!fromOrdinaryRuntime && ordinaryOnlySockets.has(socket))) return;
  const binding = seatSockets.get(socket);
  const outbound =
    !fromHostSeat && binding && message.messageType === 'projection.snapshot'
      ? binding.runtime.decorate(binding.client, message)
      : message;
  if (outbound === null) return;
  const encoded = encodeHostMessageV2(outbound, vocabulary);
  if (!encoded.ok) {
    throw new Error(`host produced an invalid wire v2 message: ${JSON.stringify(encoded.refusal)}`);
  }
  socket.send(encoded.text);
}

function sendCheckedV3(
  socket: WebSocket,
  message: HostToClientV3Message,
  vocabulary: WireV3Vocabulary,
  fromOrdinaryRuntime = false,
): void {
  if (!currentDelivery(socket) || (!fromOrdinaryRuntime && ordinaryOnlySockets.has(socket))) return;
  let followup: ProjectionSnapshotV2Message | undefined;
  const binding = seatSockets.get(socket);
  if (
    binding?.runtime.enabled() &&
    (message.messageType === 'character.identity-draft.result' ||
      message.messageType === 'network.gm-request-draft.result' ||
      message.messageType === 'network.draft.result' ||
      message.messageType === 'campaign.draft.result')
  ) {
    const native = projectionSnapshot(
      message.draftUpdateId,
      message.presentation.base,
      message.projectionRole,
      message.revisions,
      'FORM_ACTION',
      message.presentation.layers,
    );
    const decorated = binding.runtime.decorate(binding.client, native);
    if (!decorated) return;
    // Draft receipts have a closed native layer vocabulary. Publish the separately
    // negotiated assignment immediately after settling the exact receipt.
    followup = decorated;
  }
  const encoded = encodeHostMessageV3(message, vocabulary);
  if (!encoded.ok) {
    throw new Error(`host produced an invalid wire v3 message: ${JSON.stringify(encoded.refusal)}`);
  }
  socket.send(encoded.text);
  if (followup) sendCheckedV2(socket, followup, vocabulary, fromOrdinaryRuntime, true);
}

function rememberCandidateCharacter(
  dependencies: NavigationDependencies,
  deviceId: string,
  character: string | null,
  formId: PresentedBaseForm['formId'],
  postSaveScopeId?: string,
) {
  const candidate = dependencies.candidate;
  if (!candidate) throw new Error('candidate cursor has no grant');
  if (character === null && formId !== 'APP-004') return;
  const stored = readHostLocalCharacterCursor(
    dependencies.database,
    deviceId,
    candidate.targetLocalOwnerId,
  );
  if (
    stored === null
      ? character === null
      : stored.localCharacterId === character &&
        stored.formId === formId &&
        stored.postSaveScopeId === postSaveScopeId
  )
    return;
  const state = readHostLocalSeatHandoff(dependencies.database, deviceId);
  saveHostLocalCharacterCursor(
    dependencies.database,
    deviceId,
    {
      commandId: 'host-seat-cursor/' + candidate.handoffId + '/' + String(state.revision),
      expectedRevision: state.revision,
      activeProof: state.activeProof,
      localCharacterId: character,
      formId,
      ...(postSaveScopeId === undefined ? {} : { postSaveScopeId }),
    },
    () => {
      if (!candidate.stillActive()) throw new Error('host-local cursor grant changed');
    },
  );
}

function adoptNavigationContext(
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  next: ConfirmedNavigationContext,
): void {
  if (
    next.identityDraftScope !== null &&
    dependencies.identityDraft.readScope(next.identityDraftScope) === null
  )
    return;
  const previous = connection.current?.identityDraftScope ?? null;
  const saved = dependencies.identitySessions.get(next.deviceId)?.identityDraftScope ?? null;
  if (next.identityDraftScope !== null) {
    if (saved !== null && !isDeepStrictEqual(saved, next.identityDraftScope))
      dependencies.identityDraft.unregisterScope(saved);
  } else if (previous !== null && isDeepStrictEqual(saved, previous)) {
    dependencies.identityDraft.unregisterScope(previous);
    dependencies.identitySessions.delete(next.deviceId);
  }
  connection.current = next;
  connection.networkExitAssignment = null;
  connection.activeLayer = null;
  const restoredCursor = next.restoredPostSaveCursor;
  const candidate = dependencies.candidate;
  if (candidate !== undefined && next.postSaveReplayCommandId === undefined) {
    rememberCandidateCharacter(
      dependencies,
      next.deviceId,
      next.entityLocalCharacterId,
      next.formId,
      next.postSaveScopeId,
    );
  } else if (next.postSaveReplayCommandId !== undefined) {
    // Delivering an older receipt must not replace the newer durable navigation cursor.
  } else if (
    restoredCursor !== undefined &&
    restoredCursor.formId === next.formId &&
    next.entityLocalCharacterId !== null
  ) {
    writePostSaveCursor(
      dependencies.database,
      loadPlayerPostSave(postSaveDependencies(dependencies), restoredCursor.scopeId).scope,
      restoredCursor.commandId,
    );
  } else
    writePostSaveCursor(
      dependencies.database,
      next.postSaveScopeId === undefined
        ? null
        : loadPlayerPostSave(postSaveDependencies(dependencies), next.postSaveScopeId).scope,
    );
  if (next.formId === 'APP-004' || next.formId === 'APP-002')
    dependencies.identitySessions.delete(next.deviceId);
  if (
    next.postSaveScopeId !== undefined ||
    next.identityDraftScope !== null ||
    next.formId === CHR_010_FORM_ID ||
    next.formId === CHR_016_FORM_ID ||
    next.formId === CHR_036_FORM_ID ||
    next.formId === CHR_002_FORM_ID ||
    next.formId === CHR_003_FORM_ID ||
    next.formId === CHR_004_FORM_ID ||
    next.formId === CHR_005_FORM_ID ||
    next.formId === CHR_006_FORM_ID ||
    next.formId === CHR_007_FORM_ID ||
    next.formId === CHR_008_FORM_ID ||
    next.formId === CHR_009_FORM_ID ||
    next.formId === CHR_011_FORM_ID ||
    next.formId === CHR_012_FORM_ID ||
    next.formId === CHR_013_FORM_ID ||
    next.formId === CHR_015_FORM_ID ||
    next.formId === 'CHR-021' ||
    next.formId === 'CHR-022' ||
    next.formId === 'CHR-025' ||
    next.formId === 'CHR-032' ||
    next.formId === 'CHR-037' ||
    next.formId === 'CHR-038' ||
    next.formId === 'CHR-023' ||
    next.formId === 'CHR-024' ||
    next.formId === CHR_017_FORM_ID ||
    next.formId === CHR_018_FORM_ID ||
    next.formId === CHR_019_FORM_ID ||
    next.formId === CHR_042_FORM_ID ||
    next.formId === CHR_020_FORM_ID ||
    next.formId === CHR_041_FORM_ID
  ) {
    dependencies.identitySessions.set(next.deviceId, next);
  }
}

function identityDraftBase(
  scope: IdentityDraftScope,
  draftRevision: number,
  values: Parameters<typeof projectChr001>[3],
  checkpointCapabilityAvailable: boolean,
): PresentedBaseForm {
  const checkpointEligible =
    checkpointCapabilityAvailable &&
    values.name !== null &&
    values.age !== null &&
    values.sex !== null &&
    values.massKg !== null;
  return {
    availableActionKeys: checkpointEligible
      ? CHR_001_CHECKPOINT_ACTION_KEYS
      : CHR_001_INITIAL_ACTION_KEYS,
    formId: CHR_001_FORM_ID,
    formType: 'screen',
    roleFilteredPayload: {
      ...projectChr001(scope.characterDraftId, scope.wizardCheckpointId, draftRevision, values),
      identityDraftScope: { ...scope },
    },
    routeBindings: [
      { parameterIndex: 0, source: 'executor-allocated', value: scope.characterDraftId },
    ],
    routeTemplate: CHR_001_ROUTE,
  };
}

function creationStatRollStage(checkpoint: DurableCreationWizardCheckpoint) {
  const stage = checkpoint.statRollStage;
  if (stage === null) {
    throw new Error(
      `durable ${checkpoint.nextStageEnvelope.formId} destination has no statRollStage`,
    );
  }
  return stage;
}

function creationCurrentStatRollAttempt(checkpoint: DurableCreationWizardCheckpoint) {
  const stage = creationStatRollStage(checkpoint);
  const attempt = currentStatRollAttempt(stage);
  if (attempt === null) {
    throw new Error(
      `durable ${checkpoint.nextStageEnvelope.formId} destination has no current stat-roll attempt`,
    );
  }
  return { attempt, stage };
}

function creationChr003Base(
  checkpoint: DurableCreationWizardCheckpoint,
  characterDraftId: string,
  wizardCheckpointId: string,
  draftRevision: number,
  routeBindings: DurableCreationWizardCheckpoint['nextStageEnvelope']['routeBindings'],
  capabilityAvailable: boolean,
): PresentedBaseForm {
  const { attempt, stage } = creationCurrentStatRollAttempt(checkpoint);
  if (attempt.state !== 'REQUEST_READY' && attempt.state !== 'DECISION_READY') {
    throw new Error(`durable CHR-003 destination has stat roll state ${attempt.state}`);
  }
  const setResult = attempt.setRecord?.receipt.result ?? null;
  return {
    availableActionKeys:
      attempt.state === 'REQUEST_READY' && capabilityAvailable
        ? CHR_003_REQUEST_ACTION_KEYS
        : CHR_003_COMMITTED_ACTION_KEYS,
    formId: CHR_003_FORM_ID,
    formType: 'screen',
    roleFilteredPayload: projectChr003({
      attemptIndex: attempt.attemptIndex,
      branchUuid: stage.branchUuid,
      characterDraftId,
      diceInputModeSnapshot: stage.diceInputModeSnapshot,
      draftRevision,
      facesOrManualInputs: setResult?.faces ?? [null, null, null, null, null, null, null],
      naturalCriticalQueue: attempt.naturalCriticalQueue.map(({ originFace, setEntryIndex }) => ({
        originFace,
        setEntryIndex,
      })),
      setRollReceiptId: setResult?.setRollReceiptId ?? null,
      setRollRequestId: attempt.setRollRequestId,
      shownResultLocked: setResult?.shownResultLocked ?? false,
      statMethod: stage.statMethod,
      wizardCheckpointId,
    }),
    routeBindings,
    routeTemplate: CHR_003_ROUTE,
  };
}

function creationChr004Base(
  checkpoint: DurableCreationWizardCheckpoint,
  characterDraftId: string,
  wizardCheckpointId: string,
  draftRevision: number,
  routeBindings: DurableCreationWizardCheckpoint['nextStageEnvelope']['routeBindings'],
  capabilityAvailable: boolean,
): PresentedBaseForm {
  const { attempt, stage } = creationCurrentStatRollAttempt(checkpoint);
  const setRollReceiptId = attempt.setRecord?.receipt.result.setRollReceiptId;
  if (setRollReceiptId === undefined) {
    throw new Error('durable CHR-004 destination has no committed set receipt');
  }
  let criticalQueueIndex: number;
  let originFace: 1 | 20;
  let confirmationRollRequestId: string;
  let confirmationFace: number | null;
  let confirmationReceiptId: string | null;
  if (attempt.state === 'CRITICALS_PENDING') {
    const index = attempt.criticalQueueIndexOrNull;
    const requestId = attempt.confirmationRollRequestIdOrNull;
    const queueItem = index === null ? undefined : attempt.naturalCriticalQueue[index];
    if (index === null || requestId === null || queueItem === undefined) {
      throw new Error('durable CHR-004 pending state has no current critical request');
    }
    criticalQueueIndex = index;
    originFace = queueItem.originFace;
    confirmationRollRequestId = requestId;
    confirmationFace = null;
    confirmationReceiptId = null;
  } else if (attempt.state === 'CHAIN_COMPLETE') {
    const last = attempt.confirmationRecords.at(-1)?.receipt.result;
    if (last === undefined) {
      throw new Error('durable CHR-004 complete state has no confirmation receipt');
    }
    criticalQueueIndex = last.criticalQueueIndex;
    originFace = last.originFace;
    confirmationRollRequestId = last.confirmationRollRequestId;
    confirmationFace = last.confirmationFace;
    confirmationReceiptId = last.confirmationReceiptId;
  } else {
    throw new Error(`durable CHR-004 destination has stat roll state ${attempt.state}`);
  }
  return {
    availableActionKeys:
      attempt.state === 'CRITICALS_PENDING' && capabilityAvailable
        ? CHR_004_PENDING_ACTION_KEYS
        : CHR_004_COMPLETE_ACTION_KEYS,
    formId: CHR_004_FORM_ID,
    formType: 'screen',
    roleFilteredPayload: projectChr004({
      branchUuid: stage.branchUuid,
      characterDraftId,
      confirmationFace,
      confirmationReceiptId,
      confirmationRollRequestId,
      criticalQueueIndex,
      diceInputModeSnapshot: stage.diceInputModeSnapshot,
      draftRevision,
      originFace,
      returnDecisionFormId: attempt.returnDecisionFormId,
      setRollReceiptId,
      wizardCheckpointId,
    }),
    routeBindings,
    routeTemplate: CHR_004_ROUTE,
  };
}

function creationDecisionAttempt(checkpoint: DurableCreationWizardCheckpoint) {
  const stage = creationStatRollStage(checkpoint);
  const attempt = currentStatRollAttempt(stage);
  if (attempt === null || attempt.setRecord === null) {
    throw new Error('durable set-decision presentation has no committed set attempt');
  }
  if (checkpoint.nextStageEnvelope.formId !== attempt.returnDecisionFormId) {
    throw new Error(
      `durable ${checkpoint.nextStageEnvelope.formId} destination cannot present ${attempt.returnDecisionFormId}`,
    );
  }
  return { attempt, stage };
}

function creationSetDecisionBase(
  checkpoint: DurableCreationWizardCheckpoint,
  characterDraftId: string,
  wizardCheckpointId: string,
  draftRevision: number,
  setDecideCapabilityAvailable: boolean,
): PresentedBaseForm {
  const { attempt } = creationDecisionAttempt(checkpoint);
  const setRecord = attempt.setRecord;
  if (setRecord === null) throw new Error('set-decision presentation lost its set record');
  const record = attempt.decisionRecordOrNull;
  const contract = creationSetDecisionFormContract(attempt.returnDecisionFormId);
  return {
    availableActionKeys:
      record === null && setDecideCapabilityAvailable
        ? creationSetDecisionPendingActionKeys(attempt.returnDecisionFormId, attempt.attemptIndex)
        : [],
    formId: attempt.returnDecisionFormId,
    formType: 'screen',
    roleFilteredPayload: projectCreationSetDecision({
      attemptIndex: attempt.attemptIndex,
      characterDraftId,
      commandId: record?.request.commandId ?? null,
      decision: record?.derived.decision ?? 'PENDING',
      decisionReceiptIdOrNull: record?.receipt.receiptId ?? null,
      draftRevision,
      formId: attempt.returnDecisionFormId,
      setReceiptId: setRecord.receipt.receiptId,
      wizardCheckpointId,
    }),
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: characterDraftId }],
    routeTemplate: contract.route,
  };
}

function creationWarningLayer(
  context: CreationSetAbandonmentDialogContext,
  attemptIndex: number,
): ActiveCreationLayer {
  return {
    dialogContext: context,
    presented: {
      availableActionKeys: CHR_028_WARNING_ACTION_KEYS,
      formId: CHR_028_FORM_ID,
      formType: 'dialog',
      roleFilteredPayload: projectChr028({
        ...context,
        attemptIndex,
        commandId: null,
        decision: null,
        decisionReceiptIdOrNull: null,
      }),
      routeBindings: [],
      routeTemplate: CHR_028_ROUTE,
    },
  };
}

function creationWarningNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const contract = CREATION_SET_DECISION_FORMS.find(
    ({ warningActionKey }) => warningActionKey === message.actionKey,
  );
  if (
    contract === undefined ||
    current.formId !== contract.formId ||
    current.entityLocalCharacterId === null ||
    connection.activeLayer !== null ||
    !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
  ) {
    return undefined;
  }
  let checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (!isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before)) return undefined;
  let dialogContext: CreationSetAbandonmentDialogContext;
  try {
    dialogContext = deriveCreationSetAbandonmentDialogContext(checkpoint);
  } catch (error: unknown) {
    if (error instanceof CreationSetDecideApplicationError) return undefined;
    throw error;
  }
  if (
    dialogContext.originDecisionFormId !== contract.formId ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies) ||
    !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
  ) {
    return undefined;
  }
  checkpoint = advanceCreationWizardProjection(
    dependencies.database,
    dialogContext.characterDraftId,
    dialogContext.wizardCheckpointId,
    dependencies.skillStageCatalog,
  );
  const after = currentCreationWizardRevisions(checkpoint);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1
  ) {
    throw new Error('CHR-028 warning open did not produce an exact projection-only revision');
  }
  const currentAttempt = currentStatRollAttempt(creationStatRollStage(checkpoint));
  const advancedContext = deriveCreationSetAbandonmentDialogContext(checkpoint);
  if (currentAttempt === null || !isDeepStrictEqual(advancedContext, dialogContext)) {
    throw new Error('CHR-028 warning context changed during its projection-only open');
  }
  const nextLayer = creationWarningLayer(dialogContext, currentAttempt.attemptIndex);
  const base = creationWizardBase(
    checkpoint,
    creationWizardCapabilities(connection.executableWorkflowCommandIds),
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
    dependencies.symbiontMediaCatalog,
    dependencies.creationDecisionConsequenceCatalog,
    dependencies.creationSkillCatalog,
    dependencies.armorBundleCatalog,
    dependencies.startingWeaponCatalog,
  );
  const nextContext = creationWizardContext(connection, dependencies, checkpoint);
  return {
    nextContext,
    nextLayer,
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      base,
      'player',
      after,
      'FORM_ACTION',
      [nextLayer.presented],
    ),
  };
}

function creationSkillSelectionNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  if (
    message.actionKey !== CHR_013_CONTINUE_ACTION_KEY ||
    current.formId !== CHR_013_FORM_ID ||
    current.entityLocalCharacterId === null ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  let checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  const selectionAuthority = checkpoint.skillSelectionStage ?? checkpoint.skillEligibilityStage;
  if (
    checkpoint.skillEligibilityStage === null ||
    selectionAuthority === null ||
    !hasSkillCardNavigationState(checkpoint) ||
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    selectionAuthority.receipt.revisions.actorVisibilityRevision !==
      before.actorVisibilityRevision ||
    selectionAuthority.receipt.revisions.stateRevision !== before.stateRevision ||
    before.projectionRevision < selectionAuthority.receipt.revisions.projectionRevision ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies)
  ) {
    return undefined;
  }
  checkpoint = advanceCreationSkillSelectionProjection(
    dependencies.database,
    current.entityLocalCharacterId,
    checkpoint.checkpoint.checkpointId,
    dependencies.skillStageCatalog,
  );
  const after = currentCreationWizardRevisions(checkpoint);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1
  ) {
    throw new Error('CHR-013 to CHR-015 navigation advanced a non-projection revision');
  }
  const nextContext = creationWizardContext(connection, dependencies, checkpoint, CHR_015_FORM_ID);
  return {
    nextContext,
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        checkpoint,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
        CHR_015_FORM_ID,
      ),
      'player',
      after,
    ),
  };
}

function creationSkillCatalogNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const sourceMatches =
    (message.actionKey === CHR_014_RETURN_ACTION_KEY && current.formId === CHR_014_FORM_ID) ||
    (message.actionKey === CHR_015_RETURN_ACTION_KEY && current.formId === CHR_015_FORM_ID);
  if (
    !sourceMatches ||
    current.entityLocalCharacterId === null ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  let checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (
    !hasSkillCardNavigationState(checkpoint) ||
    checkpoint.skillEligibilityStage === null ||
    checkpoint.skillPresentationStage?.formId !== message.sourceFormId ||
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies)
  ) {
    return undefined;
  }
  const draftRevision = checkpoint.receipt.result.draftRevision;
  checkpoint = advanceCreationSkillCatalogPresentation(
    dependencies.database,
    current.entityLocalCharacterId,
    checkpoint.checkpoint.checkpointId,
    dependencies.skillStageCatalog,
  );
  const after = currentCreationWizardRevisions(checkpoint);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    checkpoint.receipt.result.draftRevision !== draftRevision
  ) {
    throw new Error('CHR-014 safe return changed selection or non-projection revisions');
  }
  return {
    nextContext: creationWizardContext(connection, dependencies, checkpoint),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        checkpoint,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function creationSymbiontRollNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  if (
    message.actionKey !== CHR_017_RANDOM_START_ACTION_KEY ||
    current.formId !== CHR_017_FORM_ID ||
    current.entityLocalCharacterId === null ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  let checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  const initialStage = checkpoint.randomSymbiontStage;
  const checkpointRevision = checkpoint.checkpoint.checkpointRevision;
  const draftRevision = checkpoint.receipt.result.draftRevision;
  if (
    checkpoint.nextStageEnvelope.formId !== CHR_017_FORM_ID ||
    initialStage === null ||
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    !isDeepStrictEqual(checkpoint.receipt.revisions, before) ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies)
  ) {
    return undefined;
  }
  try {
    checkpoint = advanceCreationSymbiontRollProjection(
      dependencies.database,
      current.entityLocalCharacterId,
      checkpoint.checkpoint.checkpointId,
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (error instanceof CreationSymbiontApplicationError) return undefined;
    throw error;
  }
  const after = currentCreationWizardRevisions(checkpoint);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    checkpoint.checkpoint.checkpointRevision !== checkpointRevision ||
    checkpoint.receipt.result.draftRevision !== draftRevision ||
    !isDeepStrictEqual(checkpoint.randomSymbiontStage, initialStage)
  ) {
    throw new Error('CHR-017 to CHR-020 navigation changed durable random state');
  }
  return {
    nextContext: creationWizardContext(connection, dependencies, checkpoint),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        checkpoint,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function inferredCreationSkillPresentationFormId(
  checkpoint: DurableCreationWizardCheckpoint,
):
  | typeof CHR_013_FORM_ID
  | typeof CHR_014_FORM_ID
  | typeof CHR_015_FORM_ID
  | typeof CHR_020_FORM_ID
  | undefined {
  const signedPresentation = checkpoint.skillPresentationStage;
  if (signedPresentation !== undefined && signedPresentation !== null) {
    return signedPresentation.formId;
  }
  if (checkpoint.nextStageEnvelope.formId === CHR_017_FORM_ID) {
    const stage = checkpoint.randomSymbiontStage;
    if (stage === null) return CHR_015_FORM_ID;
    const current = currentCreationWizardRevisions(checkpoint);
    const committed = checkpoint.receipt.revisions;
    if (isDeepStrictEqual(current, committed)) return undefined;
    const initialRandomStart =
      stage.pendingRollRequestOrNull === null &&
      stage.rollRecords.length === 0 &&
      stage.bindingRecordOrNull === null &&
      stage.advisorInstanceDraftIdOrNull === null &&
      stage.advisorSkillRecordOrNull === null;
    if (
      initialRandomStart &&
      committed.projectionRevision < Number.MAX_SAFE_INTEGER &&
      current.actorVisibilityRevision === committed.actorVisibilityRevision &&
      current.stateRevision === committed.stateRevision &&
      current.projectionRevision === committed.projectionRevision + 1
    ) {
      return CHR_020_FORM_ID;
    }
    throw new Error('durable CHR-017 has an unrecognized random presentation revision gap');
  }
  if (checkpoint.nextStageEnvelope.formId !== CHR_013_FORM_ID) return undefined;
  const eligibility = checkpoint.skillEligibilityStage;
  if (eligibility === null || checkpoint.skillSelectionStage !== null) {
    throw new Error('durable CHR-013 lacks its exclusive skill eligibility stage');
  }
  const current = currentCreationWizardRevisions(checkpoint);
  const committed = eligibility.receipt.revisions;
  if (isDeepStrictEqual(current, committed)) return CHR_013_FORM_ID;
  if (
    committed.projectionRevision < Number.MAX_SAFE_INTEGER &&
    current.actorVisibilityRevision === committed.actorVisibilityRevision &&
    current.stateRevision === committed.stateRevision &&
    current.projectionRevision === committed.projectionRevision + 1
  ) {
    return CHR_015_FORM_ID;
  }
  throw new Error('durable CHR-013 has an unrecognized skill presentation revision gap');
}

function creationPresentationFormId(
  checkpoint: DurableCreationWizardCheckpoint,
): ConfirmedNavigationContext['formId'] {
  const finalizationForm = creationFinalizationPresentationForm(checkpoint);
  if (finalizationForm !== null) return finalizationForm;
  const positionsForm = fiveStartingPositionsPresentationForm(checkpoint);
  if (positionsForm !== null) return positionsForm;
  const moneyForm = startingMoneyPresentationForm(checkpoint);
  if (moneyForm !== null) return moneyForm;
  const nextFormId = checkpoint.nextStageEnvelope.formId;
  if (nextFormId === 'CHR-037' || nextFormId === 'CHR-032' || nextFormId === 'CHR-040')
    throw new Error('item destination lacks money checkpoint');
  const signed = checkpoint.symbiontPresentationStage;
  if (checkpoint.weaponProfileStage != null) {
    if (signed?.formId === 'CHR-031') return 'CHR-023';
    if (
      signed?.formId === 'CHR-022' ||
      signed?.formId === 'CHR-023' ||
      signed?.formId === 'CHR-024'
    )
      return signed.formId;
    return weaponProfileForm(checkpoint.weaponProfileStage);
  }
  if (nextFormId === 'CHR-038')
    throw new Error('money destination lacks a weapon profile checkpoint');
  if (checkpoint.startingWeaponStage !== null && checkpoint.startingWeaponStage !== undefined) {
    if (nextFormId === 'CHR-023' || nextFormId === 'CHR-024') return CHR_022_FORM_ID;
    if (signed?.formId === 'CHR-031') throw new Error('profile dialog lacks profile stage');
    return signed?.formId ?? CHR_022_FORM_ID;
  }
  if (nextFormId === 'CHR-023' || nextFormId === 'CHR-024') {
    throw new Error('weapon profile destination lacks a validated starting weapon stage');
  }
  // Historic armor checkpoints need an explicit entry command, never a
  // replacement request allocated during restore.
  if (
    checkpoint.armorBundleStage !== null &&
    checkpoint.armorBundleStage !== undefined &&
    nextFormId === 'CHR-022'
  ) {
    return CHR_021_FORM_ID;
  }
  if (signed !== null && signed !== undefined) {
    if (signed.formId === 'CHR-031') throw new Error('profile dialog lacks profile stage');
    return signed.formId;
  }
  if (isHistoricPureSkillCheckpoint(checkpoint)) return CHR_017_FORM_ID;
  if (
    checkpoint.armorBundleStage !== null &&
    checkpoint.armorBundleStage !== undefined &&
    nextFormId === CHR_021_FORM_ID
  ) {
    return CHR_021_FORM_ID;
  }
  const skillPresentation = checkpoint.skillPresentationStage;
  if (
    (checkpoint.manualCompositionStage !== null &&
      checkpoint.manualCompositionStage !== undefined) ||
    (checkpoint.advisorIntelligenceFloorStage !== null &&
      checkpoint.advisorIntelligenceFloorStage !== undefined) ||
    ((skillPresentation === undefined || skillPresentation === null) &&
      checkpoint.raceAndMethodStage?.symbiontAcquisition.value === 'MANUAL' &&
      (nextFormId === CHR_017_FORM_ID ||
        nextFormId === CHR_019_FORM_ID ||
        nextFormId === CHR_041_FORM_ID))
  ) {
    return nextFormId;
  }
  return inferredCreationSkillPresentationFormId(checkpoint) ?? nextFormId;
}

function creationWizardBase(
  checkpoint: DurableCreationWizardCheckpoint,
  capabilities: CreationWizardCapabilities,
  skillStageCatalog: NavigationDependencies['skillStageCatalog'],
  symbiontCatalog: NavigationDependencies['symbiontCatalog'],
  symbiontMediaCatalog: NavigationDependencies['symbiontMediaCatalog'],
  consequenceCatalog: NavigationDependencies['creationDecisionConsequenceCatalog'],
  creationSkillCatalog: NavigationDependencies['creationSkillCatalog'],
  armorBundleCatalog: NavigationDependencies['armorBundleCatalog'],
  startingWeaponCatalog: NavigationDependencies['startingWeaponCatalog'],
  requestedPresentationFormId?:
    typeof CHR_013_FORM_ID | typeof CHR_015_FORM_ID | 'CHR-017' | 'CHR-019' | 'CHR-041' | 'CHR-042',
): PresentedBaseForm {
  const { characterDraftId, wizardCheckpointId } = checkpoint.identityStage.request.payload;
  const draftRevision = checkpoint.receipt.result.draftRevision;
  const signedPresentation = checkpoint.skillPresentationStage;
  const routeBindings = checkpoint.nextStageEnvelope.routeBindings;
  const durableFormId = checkpoint.nextStageEnvelope.formId;
  const presentationFormId = requestedPresentationFormId ?? creationPresentationFormId(checkpoint);
  if (creationFinalizationStageForCheckpoint(checkpoint) !== null) {
    const view = deriveCreationFinalizationView(checkpoint, { catalog: symbiontCatalog });
    if (presentationFormId === 'CHR-032')
      return projectChr032(checkpoint, view, capabilities.checkpoint);
    if (presentationFormId === 'CHR-025') return projectChr025(checkpoint, view, true);
    if (view.correctionContextOrNull !== null)
      return projectCreationCorrection(
        checkpoint,
        view,
        {
          symbionts: symbiontCatalog,
          skills: creationSkillCatalog,
          decisions: consequenceCatalog,
        },
        capabilities,
      );
  }
  if (
    ((presentationFormId === CHR_013_FORM_ID || presentationFormId === CHR_014_FORM_ID) &&
      !hasSkillCardNavigationState(checkpoint)) ||
    (presentationFormId === CHR_015_FORM_ID &&
      durableFormId !== CHR_013_FORM_ID &&
      durableFormId !== 'CHR-015' &&
      durableFormId !== 'CHR-017')
  ) {
    throw new Error(`durable ${durableFormId} cannot present requested ${presentationFormId}`);
  }
  switch (presentationFormId) {
    case CHR_010_FORM_ID:
      return {
        availableActionKeys: CHR_010_INITIAL_ACTION_KEYS,
        formId: CHR_010_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr010(
          characterDraftId,
          wizardCheckpointId,
          draftRevision,
          consequenceCatalog,
        ),
        routeBindings,
        routeTemplate: CHR_010_ROUTE,
      };
    case CHR_016_FORM_ID: {
      const raceChoice = checkpoint.raceAndMethodStage?.race?.value;
      if (raceChoice !== 'UNITED' && raceChoice !== 'FREE') {
        throw new Error(`durable CHR-016 destination has raceChoice ${JSON.stringify(raceChoice)}`);
      }
      return {
        availableActionKeys: CHR_016_INITIAL_ACTION_KEYS,
        formId: CHR_016_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr016(
          characterDraftId,
          wizardCheckpointId,
          draftRevision,
          raceChoice,
          consequenceCatalog,
        ),
        routeBindings,
        routeTemplate: CHR_016_ROUTE,
      };
    }
    case CHR_036_FORM_ID:
      return {
        availableActionKeys: CHR_036_INITIAL_ACTION_KEYS,
        formId: CHR_036_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr036(
          characterDraftId,
          wizardCheckpointId,
          draftRevision,
        ),
        routeBindings,
        routeTemplate: CHR_036_ROUTE,
      };
    case CHR_002_FORM_ID:
      return {
        availableActionKeys: CHR_002_INITIAL_ACTION_KEYS,
        formId: CHR_002_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr002(
          characterDraftId,
          wizardCheckpointId,
          draftRevision,
          consequenceCatalog,
        ),
        routeBindings,
        routeTemplate: CHR_002_ROUTE,
      };
    case CHR_003_FORM_ID:
      return creationChr003Base(
        checkpoint,
        characterDraftId,
        wizardCheckpointId,
        draftRevision,
        routeBindings,
        capabilities.rollCommit,
      );
    case CHR_004_FORM_ID:
      return creationChr004Base(
        checkpoint,
        characterDraftId,
        wizardCheckpointId,
        draftRevision,
        routeBindings,
        capabilities.rollCommit,
      );
    case CHR_005_FORM_ID:
    case CHR_006_FORM_ID:
    case CHR_007_FORM_ID:
    case CHR_008_FORM_ID:
      return creationSetDecisionBase(
        checkpoint,
        characterDraftId,
        wizardCheckpointId,
        draftRevision,
        capabilities.setDecide,
      );
    case CHR_009_FORM_ID: {
      const view = deriveChr009AssignmentView(checkpoint, skillStageCatalog);
      let roleFilteredPayload: JsonObject;
      if (view.assignmentMode === 'ROLLED_BIJECTION') {
        if (view.sourceEntries === undefined || view.sourceSetReceiptIdOrNull === null) {
          throw new Error('durable rolled CHR-009 view lacks its source entries or receipt');
        }
        roleFilteredPayload = projectInitialChr009({
          ...view,
          assignmentMode: view.assignmentMode,
          sourceEntries: view.sourceEntries,
          sourceSetReceiptIdOrNull: view.sourceSetReceiptIdOrNull,
        });
      } else {
        if (view.sourceEntries !== undefined || view.sourceSetReceiptIdOrNull !== null) {
          throw new Error('durable point-buy CHR-009 view contains rolled source provenance');
        }
        roleFilteredPayload = projectInitialChr009({
          ...view,
          assignmentMode: view.assignmentMode,
          sourceSetReceiptIdOrNull: null,
        });
      }
      return {
        availableActionKeys: chr009CheckpointActionKeys(view.raceChoice, capabilities.checkpoint),
        formId: CHR_009_FORM_ID,
        formType: 'screen',
        roleFilteredPayload,
        routeBindings,
        routeTemplate: CHR_009_ROUTE,
      };
    }
    case CHR_011_FORM_ID:
      return {
        availableActionKeys: CHR_011_INITIAL_ACTION_KEYS,
        formId: CHR_011_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectInitialChr011(
          deriveChr011ClassView(checkpoint, skillStageCatalog),
        ),
        routeBindings,
        routeTemplate: CHR_011_ROUTE,
      };
    case CHR_012_FORM_ID:
      return {
        availableActionKeys: capabilities.checkpoint ? CHR_012_CHECKPOINT_ACTION_KEYS : [],
        formId: CHR_012_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectChr012(deriveChr012StatsView(checkpoint, skillStageCatalog)),
        routeBindings,
        routeTemplate: CHR_012_ROUTE,
      };
    case CHR_013_FORM_ID:
      return {
        availableActionKeys: CHR_013_ACTION_KEYS,
        formId: CHR_013_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectChr013(
          deriveChr013SkillCatalogView(checkpoint, creationSkillCatalog),
        ),
        routeBindings,
        routeTemplate: CHR_013_ROUTE,
      };
    case CHR_014_FORM_ID: {
      if (signedPresentation === undefined || signedPresentation === null) {
        throw new Error('durable CHR-014 lacks its host-signed presentation');
      }
      const skillId = signedPresentation.routeBindings[1]?.value;
      if (typeof skillId !== 'string') throw new Error('durable CHR-014 lacks its skillId binding');
      const card = deriveChr014SkillCardView(
        deriveChr013SkillCatalogView(checkpoint, creationSkillCatalog),
        (checkpoint.skillSelectionStage?.derived.selectedSkills ?? []).map(
          ({ skillKey, targetBonus }) => ({ skillId: skillKey, targetBonus }),
        ),
        skillId,
      );
      return {
        availableActionKeys:
          card.eligibility === 'ELIGIBLE' &&
          card.levelsAndBonuses.length > 0 &&
          capabilities.checkpoint
            ? CHR_014_ACTION_KEYS
            : CHR_014_READ_ONLY_ACTION_KEYS,
        formId: CHR_014_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: projectChr014(card),
        routeBindings: signedPresentation.routeBindings,
        routeTemplate: signedPresentation.routeTemplate,
      };
    }
    case CHR_015_FORM_ID:
      return {
        availableActionKeys: isHistoricPureSkillCheckpoint(checkpoint)
          ? ['CHR-015::CTA::001']
          : checkpoint.skillSelectionStage?.request.payload.sourceFormId === 'CHR-014'
            ? CHR_015_PARTIAL_ACTION_KEYS
            : checkpoint.skillSelectionStage?.request.payload.sourceFormId === 'CHR-015'
              ? CHR_015_CHECKPOINTED_ACTION_KEYS
              : CHR_015_INITIAL_ACTION_KEYS,
        formId: CHR_015_FORM_ID,
        formType: 'screen',
        roleFilteredPayload: {
          ...projectChr015(deriveChr015SkillSelectionView(checkpoint, creationSkillCatalog)),
          ...(isHistoricPureSkillCheckpoint(checkpoint)
            ? { pureEquipmentInitializationRequired: true }
            : {}),
        },
        routeBindings,
        routeTemplate: CHR_015_ROUTE,
      };
    case CHR_017_FORM_ID:
      return checkpoint.raceAndMethodStage?.symbiontAcquisition.value === 'MANUAL'
        ? projectManualChr017(checkpoint, symbiontCatalog)
        : projectChr017(checkpoint, symbiontCatalog);
    case CHR_018_FORM_ID: {
      const signed = checkpoint.symbiontPresentationStage;
      if (signed?.formId !== CHR_018_FORM_ID) throw new Error('CHR-018 lacks signed presentation');
      return projectManualChr018(
        checkpoint,
        symbiontCatalog,
        symbiontMediaCatalog,
        capabilities.checkpoint,
      );
    }
    case CHR_020_FORM_ID:
      return projectChr020(checkpoint, symbiontCatalog, capabilities.rollCommit);
    case CHR_041_FORM_ID:
      return checkpoint.manualCompositionStage !== null &&
        checkpoint.manualCompositionStage !== undefined
        ? projectManualChr041(
            checkpoint,
            symbiontCatalog,
            creationSkillCatalog,
            capabilities.checkpoint,
            capabilities.rollCommit,
          )
        : projectChr041(
            checkpoint,
            symbiontCatalog,
            creationSkillCatalog,
            capabilities.checkpoint,
            capabilities.rollCommit,
          );
    case CHR_019_FORM_ID:
      if (checkpoint.pureCompositionStage != null)
        return projectPureChr019(checkpoint, symbiontCatalog);
      return checkpoint.manualCompositionStage !== null &&
        checkpoint.manualCompositionStage !== undefined
        ? projectManualChr019(checkpoint, symbiontCatalog)
        : projectChr019(checkpoint, symbiontCatalog);
    case CHR_021_FORM_ID:
      return projectChr021(
        checkpoint,
        armorBundleCatalog,
        capabilities.rollCommit,
        capabilities.checkpoint,
      );
    case CHR_022_FORM_ID:
      return projectChr022(
        checkpoint,
        startingWeaponCatalog,
        capabilities.rollCommit,
        capabilities.checkpoint,
      );
    case 'CHR-037':
      return projectChr037(
        checkpoint,
        canonicalFiveStartingPositionsCatalog(),
        capabilities.rollCommit,
        capabilities.checkpoint,
      );
    case 'CHR-038':
      return projectChr038(checkpoint, capabilities.rollCommit, capabilities.checkpoint);
    case 'CHR-023':
      return projectChr023(
        checkpoint,
        canonicalWeaponProfileCatalog(),
        capabilities.weaponProfileSubmit,
      );
    case 'CHR-024':
      return projectChr024(checkpoint, canonicalWeaponProfileCatalog(), capabilities.checkpoint);
    case CHR_042_FORM_ID:
      return projectManualChr042(checkpoint, symbiontCatalog, capabilities.setDecide);
    default:
      throw new Error(
        `durable creation wizard destination ${JSON.stringify(durableFormId)} is not publishable`,
      );
  }
}

function handleIdentityDraftReplace(
  socket: WebSocket,
  message: IdentityDraftReplaceV3Message,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): void {
  let revisions: RevisionVector | null = null;
  const currentRevisions = () => (revisions ??= checkedRevisions(dependencies.readRevisions()));
  const outcome = dependencies.identityDraft.apply(message, {
    advanceProjectionRevision: () =>
      advanceProjection(currentRevisions(), dependencies.advanceRevisions),
    capabilityAvailable: connection.executableWorkflowCommandIds.has(
      IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
    ),
    currentRevisions,
    currentScope: () => {
      const current = connection.sessionEstablished ? connection.current : null;
      if (current === null || current.identityDraftScope === null) return null;
      const saved = dependencies.identitySessions.get(current.deviceId)?.identityDraftScope;
      return isDeepStrictEqual(saved, current.identityDraftScope) &&
        deviceIdentityMatches(dependencies, current.deviceId)
        ? current.identityDraftScope
        : null;
    },
  });
  let terminal: IdentityDraftRefusalV3Message | IdentityDraftResultV3Message;
  if (outcome.kind === 'refused') {
    terminal = {
      draftUpdateId: outcome.draftUpdateId,
      messageType: 'character.identity-draft.refusal',
      presentationUnchanged: true,
      protocolVersion: WIRE_PROTOCOL_V3_VERSION,
      refusal: outcome.refusal,
      revisions: outcome.revisions,
      scope: outcome.scope,
    };
  } else {
    terminal = {
      draftRevision: outcome.draftRevision,
      draftUpdateId: outcome.draftUpdateId,
      messageType: 'character.identity-draft.result',
      presentation: {
        base: identityDraftBase(
          outcome.scope,
          outcome.draftRevision,
          outcome.values,
          outcome.checkpointEligible,
        ),
        layers: [],
      },
      projectionRole: 'player',
      protocolVersion: WIRE_PROTOCOL_V3_VERSION,
      revisions: outcome.revisions,
      scope: outcome.scope,
    };
  }
  sendCheckedV3(socket, terminal, dependencies.vocabulary);
}

function addressableRouteRefusal(
  message: AddressableRouteIntentV2Message,
  refusal: AddressableRouteRefusalV2Message['refusal'],
  revisions: RevisionVector,
): AddressableRouteRefusalV2Message {
  return {
    messageType: 'navigation.addressable-route.refusal',
    navigationRequestId: message.navigationRequestId,
    presentationUnchanged: true,
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    refusal,
    revisions,
  };
}

function navigationReplayVisible(
  dependencies: NavigationDependencies,
  context: ConfirmedNavigationContext,
  terminal: AddressableRouteTerminal | FormActionTerminal,
): boolean {
  if (!deviceIdentityMatches(dependencies, context.deviceId)) return false;
  const draft = context.identityDraftScope;
  // Cancelling a new ordinary draft retires its editable scope. Its exact initial receipt survives.
  if (
    dependencies.candidate === undefined &&
    draft !== null &&
    context.entityLocalCharacterId === null &&
    terminal.messageType === 'projection.snapshot' &&
    terminal.presentation.assignment.reason === 'FORM_ACTION' &&
    terminal.presentation.base.formId === CHR_001_FORM_ID &&
    isDeepStrictEqual(
      terminal.presentation.base.roleFilteredPayload,
      projectInitialChr001(draft.characterDraftId, draft.wizardCheckpointId),
    )
  )
    return characterProfileMatches(dependencies, context.deviceId, draft.characterDraftId, true);
  if (!navigationContextProfileMatches(dependencies, context)) return false;
  if (
    terminal.messageType !== 'projection.snapshot' ||
    terminal.presentation.base.formId !== 'APP-004'
  )
    return true;
  const rows = terminal.presentation.base.roleFilteredPayload['libraryEntries'];
  return (
    Array.isArray(rows) &&
    rows.every(
      (row: unknown) =>
        typeof row === 'object' &&
        row !== null &&
        'localCharacterId' in row &&
        typeof row.localCharacterId === 'string' &&
        characterVisibleToOwner(dependencies, context.deviceId, row.localCharacterId),
    )
  );
}

function handleAddressableRoute(
  socket: WebSocket,
  message: AddressableRouteIntentV2Message,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): void {
  const known = dependencies.addressableJournal.get(message.navigationRequestId);
  if (known !== undefined) {
    if (isDeepStrictEqual(known.request, message)) {
      if (!connection.sessionEstablished) {
        sendCheckedV2(
          socket,
          addressableRouteRefusal(
            message,
            { code: 'NAVIGATION_UNAVAILABLE' },
            checkedRevisions(dependencies.readRevisions()),
          ),
          dependencies.vocabulary,
        );
        return;
      }
      if (
        known.nextContext !== undefined &&
        !navigationReplayVisible(dependencies, known.nextContext, known.terminal)
      ) {
        sendCheckedV2(
          socket,
          addressableRouteRefusal(
            message,
            { code: 'NAVIGATION_UNAVAILABLE' },
            checkedRevisions(dependencies.readRevisions()),
          ),
          dependencies.vocabulary,
        );
        return;
      }
      const actual = currentNavigationRevisions(connection, dependencies);
      if (known.nextContext !== undefined && isDeepStrictEqual(known.terminal.revisions, actual)) {
        adoptNavigationContext(connection, dependencies, known.nextContext);
      }
      sendCheckedV2(socket, known.terminal, dependencies.vocabulary);
    } else {
      sendCheckedV2(
        socket,
        addressableRouteRefusal(
          message,
          { code: 'IDEMPOTENCY_CONFLICT', detail: 'PAYLOAD_MISMATCH' },
          currentNavigationRevisions(connection, dependencies),
        ),
        dependencies.vocabulary,
      );
    }
    return;
  }

  const finish = (
    terminal: AddressableRouteTerminal,
    nextContext?: ConfirmedNavigationContext,
  ): void => {
    dependencies.addressableJournal.set(message.navigationRequestId, {
      nextContext,
      request: message,
      terminal,
    });
    if (nextContext !== undefined) adoptNavigationContext(connection, dependencies, nextContext);
    sendCheckedV2(socket, terminal, dependencies.vocabulary);
  };
  const revisions = currentNavigationRevisions(connection, dependencies);
  if (message.expectedProjectionRevision !== revisions.projectionRevision) {
    finish(
      addressableRouteRefusal(
        message,
        {
          actualProjectionRevision: revisions.projectionRevision,
          code: 'STALE_PROJECTION',
          expectedProjectionRevision: message.expectedProjectionRevision,
        },
        revisions,
      ),
    );
    return;
  }
  const libraryCurrent = connection.current;
  if (
    libraryCurrent?.formId === 'APP-004' &&
    connection.sessionEstablished &&
    confirmedPlayerContext(libraryCurrent, dependencies)
  ) {
    const binding = message.bindings[0];
    const id = binding?.value;
    if (
      binding?.parameterIndex !== 0 ||
      typeof id !== 'string' ||
      message.bindings.length !== 1 ||
      !characterVisibleToOwner(dependencies, libraryCurrent.deviceId, id)
    ) {
      finish(addressableRouteRefusal(message, { code: 'INVALID_BINDINGS' }, revisions));
      return;
    }
    try {
      const row = readLocalCharacter(dependencies.database, id);
      const expected =
        row.lifecycleState === 'VARIANT'
          ? CHR_001_ROUTE
          : row.lifecycleState === 'FINAL'
            ? '/player/characters/:localCharacterId/create/chr-040'
            : row.lifecycleState === 'DRAFT'
              ? '/player/characters/:localCharacterId/create/chr-026'
              : null;
      if (message.routeTemplate !== expected) throw new Error('library selection target differs');
      if (row.lifecycleState === 'VARIANT') {
        const checkpointId = allocatedWizardCheckpointId(
          dependencies.allocateWizardCheckpointId,
          id,
        );
        const variant = readProvisionalVariant(
          postSaveDependencies(dependencies),
          id,
          checkpointId,
        );
        const scope = {
          characterDraftId: id,
          wizardCheckpointId: checkpointId,
          contextId: libraryCurrent.contextId,
          sourceFormId: 'CHR-001' as const,
        };
        dependencies.identityDraft.registerScope(scope, {
          ...variant.metadata,
          age: null,
          sex: null,
          massKg: null,
        });
        const after = advanceProjection(revisions, dependencies.advanceRevisions);
        const next = {
          ...libraryCurrent,
          postSaveScopeId: undefined,
          identityDraftScope: scope,
          entityLocalCharacterId: null,
          entityRevisions: null,
          variantInitializationProof: variant.proof,
          formId: 'CHR-001' as const,
        };
        finish(
          projectionSnapshot(
            message.navigationRequestId,
            identityDraftBase(
              scope,
              0,
              { ...variant.metadata, age: null, sex: null, massKg: null },
              connection.executableWorkflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID),
            ),
            'player',
            after,
            'ADDRESSABLE_ROUTE',
          ),
          next,
        );
      } else {
        const d = postSaveDependencies(dependencies);
        let head = openPlayerPostSave(d, id, 'APP-004', 'APP-004', message.navigationRequestId);
        const target = row.lifecycleState === 'FINAL' ? 'CHR-040' : 'CHR-026';
        if (head.presentation['formId'] !== target) head = navigateLocalPostSave(d, head, target);
        const success = postSaveNavigation(
          head,
          libraryCurrent,
          connection,
          dependencies,
          message.navigationRequestId,
          'ADDRESSABLE_ROUTE',
        );
        finish(success.snapshot, success.nextContext);
      }
    } catch {
      finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    }
    return;
  }
  if (message.routeTemplate === CHR_018_ROUTE) {
    const current = connection.current;
    const binding = message.bindings[0];
    if (
      current === null ||
      !connection.sessionEstablished ||
      (current.formId !== CHR_017_FORM_ID && current.formId !== CHR_018_FORM_ID) ||
      current.entityLocalCharacterId === null ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies)
    ) {
      finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
      return;
    }
    if (
      message.bindings.length !== 1 ||
      binding?.parameterIndex !== 1 ||
      binding.source !== 'client-selected' ||
      binding.value.length === 0
    ) {
      finish(addressableRouteRefusal(message, { code: 'INVALID_BINDINGS' }, revisions));
      return;
    }
    const characterDraftId = current.entityLocalCharacterId;
    const before = loadCreationWizardCheckpoint(
      dependencies.database,
      characterDraftId,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
    );
    if (!isDeepStrictEqual(currentCreationWizardRevisions(before), revisions)) {
      finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
      return;
    }
    let committed: DurableCreationWizardCheckpoint;
    try {
      if (creationFinalizationStageForCheckpoint(before) !== null) {
        if (
          !dependencies.symbiontCatalog.species.some(
            (species) => species.speciesKey === binding.value && species.kind === 'ORDINARY',
          )
        )
          throw new CreationSymbiontApplicationError({ code: 'GUARD_REJECTED' });
        committed = advanceCreationFinalizationPresentation(
          dependencies.database,
          {
            characterDraftId,
            wizardCheckpointId: before.checkpoint.checkpointId,
            formId: 'CHR-018',
            speciesKeyOrNull: binding.value,
          },
          dependencies.symbiontCatalog,
        );
      } else
        committed = handleSymbiontAddressableRoute(
          dependencies.database,
          {
            characterDraftId,
            wizardCheckpointId: before.checkpoint.checkpointId,
            speciesKey: binding.value as SymbiontSpeciesKey,
          },
          dependencies.symbiontCatalog,
          dependencies.symbiontMediaCatalog,
        );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finish(addressableRouteRefusal(message, { code: 'INVALID_BINDINGS' }, revisions));
      return;
    }
    const after = currentCreationWizardRevisions(committed);
    if (
      after.actorVisibilityRevision !== revisions.actorVisibilityRevision ||
      after.stateRevision !== revisions.stateRevision ||
      after.projectionRevision !== revisions.projectionRevision + 1 ||
      committed.checkpoint.checkpointRevision !== before.checkpoint.checkpointRevision ||
      committed.receipt.result.draftRevision !== before.receipt.result.draftRevision ||
      committed.localCharacter.payloadJson !== before.localCharacter.payloadJson
    ) {
      throw new Error('CHR-018 route-open changed more than the projection revision');
    }
    finish(
      projectionSnapshot(
        message.navigationRequestId,
        creationWizardBase(
          committed,
          creationWizardCapabilities(connection.executableWorkflowCommandIds),
          dependencies.skillStageCatalog,
          dependencies.symbiontCatalog,
          dependencies.symbiontMediaCatalog,
          dependencies.creationDecisionConsequenceCatalog,
          dependencies.creationSkillCatalog,
          dependencies.armorBundleCatalog,
          dependencies.startingWeaponCatalog,
        ),
        'player',
        after,
        'ADDRESSABLE_ROUTE',
      ),
      creationWizardContext(connection, dependencies, committed),
    );
    return;
  }
  const current = connection.current;
  const binding = message.bindings[0];
  if (
    current === null ||
    !connection.sessionEstablished ||
    (current.formId !== CHR_013_FORM_ID && current.formId !== CHR_015_FORM_ID) ||
    current.entityLocalCharacterId === null ||
    connection.activeLayer !== null ||
    !confirmedPlayerContext(current, dependencies)
  ) {
    finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    return;
  }
  if (
    message.routeTemplate !== CHR_014_ROUTE ||
    message.bindings.length !== 1 ||
    binding?.parameterIndex !== 1 ||
    binding.source !== 'client-selected' ||
    binding.value.length === 0
  ) {
    finish(addressableRouteRefusal(message, { code: 'INVALID_BINDINGS' }, revisions));
    return;
  }
  const skillId = binding.value;
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), revisions) ||
    checkpoint.skillEligibilityStage === null ||
    !hasSkillCardNavigationState(checkpoint) ||
    (current.formId === CHR_015_FORM_ID && checkpoint.skillSelectionStage === null)
  ) {
    finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    return;
  }
  if (
    !dependencies.creationSkillCatalog.selectableSkills.some((skill) => skill.skillId === skillId)
  ) {
    finish(addressableRouteRefusal(message, { code: 'INVALID_BINDINGS' }, revisions));
    return;
  }
  let committed: DurableCreationWizardCheckpoint;
  try {
    committed = advanceCreationSkillCardPresentation(
      dependencies.database,
      current.entityLocalCharacterId,
      checkpoint.checkpoint.checkpointId,
      skillId,
      dependencies.skillStageCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationSetDecideApplicationError)) throw error;
    finish(addressableRouteRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    return;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.actorVisibilityRevision !== revisions.actorVisibilityRevision ||
    after.stateRevision !== revisions.stateRevision ||
    after.projectionRevision !== revisions.projectionRevision + 1 ||
    committed.receipt.result.draftRevision !== checkpoint.receipt.result.draftRevision
  ) {
    throw new Error('CHR-014 route-open changed more than the projection revision');
  }
  const nextContext = creationWizardContext(connection, dependencies, committed);
  finish(
    projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
      'ADDRESSABLE_ROUTE',
    ),
    nextContext,
  );
}

function manualSymbiontNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const targetFormId =
    message.actionKey === CHR_017_MANUAL_COMPOSITION_ACTION_KEY
      ? 'CHR-019'
      : message.actionKey === CHR_018_RETURN_ACTION_KEY
        ? 'CHR-017'
        : message.actionKey === CHR_019_PREVIEW_ACTION_KEY
          ? 'CHR-042'
          : message.actionKey === CHR_019_RETURN_ACTION_KEY
            ? 'CHR-017'
            : message.actionKey === CHR_042_RETURN_ACTION_KEY
              ? 'CHR-019'
              : null;
  if (
    targetFormId === null ||
    current.entityLocalCharacterId === null ||
    current.formId !== message.sourceFormId ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  const characterDraftId = current.entityLocalCharacterId;
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    characterDraftId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies) ||
    (message.sourceFormId !== CHR_017_FORM_ID &&
      checkpoint.symbiontPresentationStage?.formId !== message.sourceFormId)
  ) {
    return undefined;
  }
  let committed: DurableCreationWizardCheckpoint;
  try {
    committed = advanceManualSymbiontPresentation(
      dependencies.database,
      {
        characterDraftId,
        wizardCheckpointId: checkpoint.checkpoint.checkpointId,
        formId: targetFormId,
      },
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationSymbiontApplicationError)) throw error;
    return undefined;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    committed.checkpoint.checkpointRevision !== checkpoint.checkpoint.checkpointRevision ||
    committed.receipt.result.draftRevision !== checkpoint.receipt.result.draftRevision ||
    committed.localCharacter.payloadJson !== checkpoint.localCharacter.payloadJson
  ) {
    throw new Error('manual symbiont navigation changed more than the projection revision');
  }
  return {
    nextContext: creationWizardContext(connection, dependencies, committed),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
        targetFormId,
      ),
      'player',
      after,
    ),
  };
}

function armorBundleNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const targetFormId =
    message.actionKey === CHR_021_RETURN_ACTION_KEY
      ? 'CHR-019'
      : message.actionKey === CHR_019_ARMOR_ENTRY_ACTION_KEY
        ? 'CHR-021'
        : null;
  if (
    targetFormId === null ||
    current.entityLocalCharacterId === null ||
    current.formId !== message.sourceFormId ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  const characterDraftId = current.entityLocalCharacterId;
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    characterDraftId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  const armor = checkpoint.armorBundleStage;
  if (
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies) ||
    armor === null ||
    armor === undefined ||
    armor.qualityRollRecordOrNull === null ||
    armor.checkpointRecordOrNull !== null ||
    checkpoint.nextStageEnvelope.formId !== CHR_021_FORM_ID ||
    (checkpoint.symbiontPresentationStage !== null &&
      checkpoint.symbiontPresentationStage !== undefined &&
      checkpoint.symbiontPresentationStage.formId !== message.sourceFormId)
  ) {
    return undefined;
  }
  let committed: DurableCreationWizardCheckpoint;
  try {
    committed = advanceArmorBundlePresentation(
      dependencies.database,
      {
        characterDraftId,
        wizardCheckpointId: checkpoint.checkpoint.checkpointId,
        formId: targetFormId,
      },
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationSymbiontApplicationError)) throw error;
    return undefined;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    committed.checkpoint.checkpointRevision !== checkpoint.checkpoint.checkpointRevision ||
    committed.receipt.result.draftRevision !== checkpoint.receipt.result.draftRevision ||
    committed.localCharacter.payloadJson !== checkpoint.localCharacter.payloadJson
  ) {
    throw new Error('armor navigation changed more than the projection revision');
  }
  return {
    nextContext: creationWizardContext(connection, dependencies, committed),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function startingWeaponNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const targetFormId =
    message.actionKey === CHR_022_RETURN_ACTION_KEY
      ? 'CHR-021'
      : message.actionKey === CHR_021_CONFIRM_ACTION_KEY
        ? 'CHR-022'
        : null;
  if (
    targetFormId === null ||
    current.entityLocalCharacterId === null ||
    current.formId !== message.sourceFormId ||
    connection.activeLayer !== null
  ) {
    return undefined;
  }
  const characterDraftId = current.entityLocalCharacterId;
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    characterDraftId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  const weapon = checkpoint.startingWeaponStage;
  if (
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current ||
    !confirmedPlayerContext(current, dependencies) ||
    weapon === null ||
    weapon === undefined ||
    weapon.checkpointRecordOrNull !== null ||
    checkpoint.nextStageEnvelope.formId !== CHR_022_FORM_ID ||
    (checkpoint.symbiontPresentationStage !== null &&
      checkpoint.symbiontPresentationStage !== undefined &&
      checkpoint.symbiontPresentationStage.formId !== message.sourceFormId)
  ) {
    return undefined;
  }
  let committed: DurableCreationWizardCheckpoint;
  try {
    committed = advanceStartingWeaponPresentation(
      dependencies.database,
      {
        characterDraftId,
        wizardCheckpointId: checkpoint.checkpoint.checkpointId,
        formId: targetFormId,
      },
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationSymbiontApplicationError)) throw error;
    return undefined;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    after.stateRevision !== before.stateRevision ||
    after.projectionRevision !== before.projectionRevision + 1 ||
    committed.checkpoint.checkpointRevision !== checkpoint.checkpoint.checkpointRevision ||
    committed.receipt.result.draftRevision !== checkpoint.receipt.result.draftRevision ||
    committed.localCharacter.payloadJson !== checkpoint.localCharacter.payloadJson
  ) {
    throw new Error('weapon navigation changed more than the projection revision');
  }
  return {
    nextContext: creationWizardContext(connection, dependencies, committed),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function creationFinalizationNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  if (current.entityLocalCharacterId === null) return undefined;
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (
    creationFinalizationStageForCheckpoint(checkpoint) === null ||
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current
  )
    return undefined;
  const source = creationWizardBase(
    checkpoint,
    creationWizardCapabilities(connection.executableWorkflowCommandIds),
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
    dependencies.symbiontMediaCatalog,
    dependencies.creationDecisionConsequenceCatalog,
    dependencies.creationSkillCatalog,
    dependencies.armorBundleCatalog,
    dependencies.startingWeaponCatalog,
  );
  const action = dependencies.catalog.actions.get(message.actionKey);
  if (
    action === undefined ||
    source.formId !== message.sourceFormId ||
    !source.availableActionKeys.includes(message.actionKey)
  )
    return undefined;
  let committed: DurableCreationWizardCheckpoint;
  try {
    committed = advanceCreationFinalizationPresentation(
      dependencies.database,
      {
        characterDraftId: current.entityLocalCharacterId,
        wizardCheckpointId: checkpoint.checkpoint.checkpointId,
        formId: action.to as CreationFinalizationFormId,
      },
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationSymbiontApplicationError)) throw error;
    return undefined;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.projectionRevision !== before.projectionRevision + 1 ||
    after.stateRevision !== before.stateRevision ||
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    committed.localCharacter.payloadJson !== checkpoint.localCharacter.payloadJson ||
    committed.checkpoint.checkpointRevision !== checkpoint.checkpoint.checkpointRevision
  )
    throw new Error('finalization navigation changed durable game state');
  return {
    nextContext: creationWizardContext(connection, dependencies, committed),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function equipmentProfileNavigation(
  message: FormActionIntentV2Message,
  current: ConfirmedPlayerContext,
  before: RevisionVector,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): NavigationSuccess | undefined {
  const targets = {
    'CHR-025::CTA::001': 'CHR-001',
    'CHR-025::CTA::002': 'CHR-010',
    'CHR-025::CTA::003': 'CHR-009',
    'CHR-025::CTA::004': 'CHR-015',
    'CHR-025::CTA::005': 'CHR-019',
    'CHR-025::CTA::006': 'CHR-032',
    'CHR-032::CTA::001': 'CHR-025',
    'CHR-032::CTA::002': 'CHR-021',
    'CHR-032::CTA::003': 'CHR-022',
    'CHR-032::CTA::004': 'CHR-038',
    'CHR-032::CTA::005': 'CHR-037',
    'CHR-037::CTA::001': 'CHR-032',
    'CHR-021::CTA::001': 'CHR-022',
    'CHR-037::CTA::002': 'CHR-038',
    'CHR-038::CTA::001': 'CHR-037',
    'CHR-038::CTA::002': 'CHR-022',
    'CHR-023::CTA::001': 'CHR-038',
    'CHR-024::CTA::001': 'CHR-038',
    'CHR-017::CTA::004': 'CHR-021',
    'CHR-017::CTA::006': 'CHR-015',
    'CHR-019::CTA::004': 'CHR-017',
    'CHR-021::CTA::002': 'CHR-019',
    'CHR-022::CTA::001': 'CHR-023',
    'CHR-022::CTA::002': 'CHR-024',
    'CHR-023::CTA::002': 'CHR-022',
    'CHR-024::CTA::002': 'CHR-022',
    'CHR-031::CTA::001': 'CHR-023',
  } as const;
  if (!Object.hasOwn(targets, message.actionKey) || current.entityLocalCharacterId === null)
    return undefined;
  const target = targets[message.actionKey as keyof typeof targets];
  const checkpoint = loadCreationWizardCheckpoint(
    dependencies.database,
    current.entityLocalCharacterId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (
    !isDeepStrictEqual(currentCreationWizardRevisions(checkpoint), before) ||
    connection.current !== current
  )
    return undefined;
  const pure =
    message.sourceFormId === 'CHR-017' ||
    message.sourceFormId === 'CHR-019' ||
    message.sourceFormId === 'CHR-021';
  const finalizationNavigation = creationFinalizationStageForCheckpoint(checkpoint) !== null;
  if (!finalizationNavigation && pure && checkpoint.raceAndMethodStage?.race?.value !== 'PURE')
    return undefined;
  if (!finalizationNavigation && !pure && checkpoint.weaponProfileStage == null) return undefined;
  const source =
    connection.activeLayer?.presented ??
    creationWizardBase(
      checkpoint,
      creationWizardCapabilities(connection.executableWorkflowCommandIds),
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
    );
  if (
    source.formId !== message.sourceFormId ||
    !source.availableActionKeys.includes(message.actionKey)
  )
    return undefined;
  const moneyNavigation =
    startingMoneyStageForCheckpoint(checkpoint) !== null &&
    [
      'CHR-038::CTA::002',
      'CHR-022::CTA::001',
      'CHR-022::CTA::002',
      'CHR-023::CTA::001',
      'CHR-024::CTA::001',
    ].includes(message.actionKey);
  let committed: DurableCreationWizardCheckpoint;
  try {
    if (finalizationNavigation) {
      committed = advanceCreationFinalizationPresentation(
        dependencies.database,
        {
          characterDraftId: current.entityLocalCharacterId,
          wizardCheckpointId: checkpoint.checkpoint.checkpointId,
          formId: target,
        },
        dependencies.symbiontCatalog,
      );
    } else if (
      fiveStartingPositionsStageForCheckpoint(checkpoint) !== null &&
      ['CHR-037::CTA::002', 'CHR-038::CTA::001'].includes(message.actionKey)
    ) {
      if (target !== 'CHR-037' && target !== 'CHR-038') return undefined;
      committed = advanceFiveStartingPositionsPresentation(
        dependencies.database,
        {
          characterDraftId: current.entityLocalCharacterId,
          wizardCheckpointId: checkpoint.checkpoint.checkpointId,
          formId: target,
        },
        dependencies.symbiontCatalog,
      );
    } else if (moneyNavigation) {
      if (
        target !== 'CHR-022' &&
        target !== 'CHR-023' &&
        target !== 'CHR-024' &&
        target !== 'CHR-038'
      )
        return undefined;
      committed = advanceStartingMoneyPresentation(
        dependencies.database,
        {
          characterDraftId: current.entityLocalCharacterId,
          wizardCheckpointId: checkpoint.checkpoint.checkpointId,
          formId: target,
        },
        dependencies.symbiontCatalog,
      );
    } else if (pure) {
      if (
        target !== 'CHR-015' &&
        target !== 'CHR-017' &&
        target !== 'CHR-019' &&
        target !== 'CHR-021'
      )
        return undefined;
      committed = advancePureCompositionPresentation(
        dependencies.database,
        {
          characterDraftId: current.entityLocalCharacterId,
          wizardCheckpointId: checkpoint.checkpoint.checkpointId,
          formId: target,
        },
        dependencies.symbiontCatalog,
      );
    } else {
      if (target !== 'CHR-022' && target !== 'CHR-023' && target !== 'CHR-024') return undefined;
      committed = advanceWeaponProfilePresentation(
        dependencies.database,
        {
          characterDraftId: current.entityLocalCharacterId,
          wizardCheckpointId: checkpoint.checkpoint.checkpointId,
          formId: target,
        },
        dependencies.symbiontCatalog,
      );
    }
  } catch (error: unknown) {
    if (!(error instanceof CreationSymbiontApplicationError)) throw error;
    return undefined;
  }
  const after = currentCreationWizardRevisions(committed);
  if (
    after.projectionRevision !== before.projectionRevision + 1 ||
    after.stateRevision !== before.stateRevision ||
    after.actorVisibilityRevision !== before.actorVisibilityRevision ||
    committed.localCharacter.payloadJson !== checkpoint.localCharacter.payloadJson ||
    committed.checkpoint.checkpointRevision !== checkpoint.checkpoint.checkpointRevision
  )
    throw new Error('equipment navigation changed durable game state');
  return {
    nextContext: creationWizardContext(connection, dependencies, committed),
    snapshot: projectionSnapshot(
      message.navigationRequestId,
      creationWizardBase(
        committed,
        creationWizardCapabilities(connection.executableWorkflowCommandIds),
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
        dependencies.symbiontMediaCatalog,
        dependencies.creationDecisionConsequenceCatalog,
        dependencies.creationSkillCatalog,
        dependencies.armorBundleCatalog,
        dependencies.startingWeaponCatalog,
      ),
      'player',
      after,
    ),
  };
}

function handleFormAction(
  socket: WebSocket,
  message: FormActionIntentV2Message,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): void {
  const known = dependencies.journal.get(message.navigationRequestId);
  if (known !== undefined) {
    if (isDeepStrictEqual(known.request, message)) {
      if (!connection.sessionEstablished) {
        sendCheckedV2(
          socket,
          formActionRefusal(
            message,
            { code: 'NAVIGATION_UNAVAILABLE' },
            checkedRevisions(dependencies.readRevisions()),
          ),
          dependencies.vocabulary,
        );
        return;
      }
      if (
        known.nextContext !== undefined &&
        !navigationReplayVisible(dependencies, known.nextContext, known.terminal)
      ) {
        sendCheckedV2(
          socket,
          formActionRefusal(
            message,
            { code: 'NAVIGATION_UNAVAILABLE' },
            checkedRevisions(dependencies.readRevisions()),
          ),
          dependencies.vocabulary,
        );
        return;
      }
      const actual = currentNavigationRevisions(connection, dependencies);
      if (known.nextLayer !== undefined && !isDeepStrictEqual(known.terminal.revisions, actual)) {
        sendCheckedV2(
          socket,
          formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, actual),
          dependencies.vocabulary,
        );
        return;
      }
      if (known.nextContext !== undefined && isDeepStrictEqual(known.terminal.revisions, actual)) {
        adoptNavigationContext(connection, dependencies, known.nextContext);
        if (known.nextLayer !== undefined) connection.activeLayer = known.nextLayer;
      }
      sendCheckedV2(socket, known.terminal, dependencies.vocabulary);
    } else {
      const revisions = currentNavigationRevisions(connection, dependencies);
      sendCheckedV2(
        socket,
        formActionRefusal(
          message,
          { code: 'IDEMPOTENCY_CONFLICT', detail: 'PAYLOAD_MISMATCH' },
          revisions,
        ),
        dependencies.vocabulary,
      );
    }
    return;
  }

  const finish = (
    terminal: FormActionTerminal,
    nextContext?: ConfirmedNavigationContext,
    nextLayer?: ActiveCreationLayer,
  ): void => {
    dependencies.journal.set(message.navigationRequestId, {
      nextContext,
      nextLayer,
      request: message,
      terminal,
    });
    if (nextContext !== undefined) {
      adoptNavigationContext(connection, dependencies, nextContext);
      if (nextLayer !== undefined) connection.activeLayer = nextLayer;
    }
    sendCheckedV2(socket, terminal, dependencies.vocabulary);
  };
  const revisions = currentNavigationRevisions(connection, dependencies);
  if (message.expectedProjectionRevision !== revisions.projectionRevision) {
    finish(
      formActionRefusal(
        message,
        {
          actualProjectionRevision: revisions.projectionRevision,
          code: 'STALE_PROJECTION',
          expectedProjectionRevision: message.expectedProjectionRevision,
        },
        revisions,
      ),
    );
    return;
  }

  const current = connection.current;
  const interactiveFormId = connection.activeLayer?.presented.formId ?? current?.formId;
  const action = dependencies.catalog.actions.get(message.actionKey);
  if (
    current === null ||
    interactiveFormId !== message.sourceFormId ||
    action?.from !== message.sourceFormId
  ) {
    finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    return;
  }
  let success: NavigationSuccess | undefined;
  if (confirmedPlayerContext(current, dependencies) && current.postSaveScopeId !== undefined) {
    try {
      const d = postSaveDependencies(dependencies);
      const head = postSavePresentationHead(current, dependencies);
      const base = projectLocalPostSave(
        d,
        head,
        connection.executableWorkflowCommandIds,
        current.postSaveReplayCommandId !== undefined,
      );
      if (!base.availableActionKeys.includes(message.actionKey))
        throw new Error('post-save action is unavailable');
      if (action.to === 'APP-004') {
        success = app004Navigation(
          message,
          current,
          checkedRevisions(dependencies.readRevisions()),
          dependencies,
        );
      } else if (current.formId === 'CHR-026' && action.to === 'APP-009') {
        success = postSaveNavigation(
          navigateLocalPostSave(d, head, 'APP-009'),
          current,
          connection,
          dependencies,
          message.navigationRequestId,
          'FORM_ACTION',
        );
      } else if (current.formId === 'CHR-040' && action.to === 'APP-010') {
        let target = openPlayerPostSave(
          d,
          head.scope.entityId,
          'CHR-040',
          'CHR-040',
          message.navigationRequestId,
        );
        target = navigateLocalPostSave(d, target, 'APP-010');
        success = postSaveNavigation(
          target,
          current,
          connection,
          dependencies,
          message.navigationRequestId,
          'FORM_ACTION',
        );
      } else if (
        current.formId === 'APP-010' &&
        action.to === 'CHR-040' &&
        head.scope.sourceBinding['returnFormId'] === 'CHR-040'
      ) {
        const target =
          current.postSaveReplayCommandId === undefined
            ? navigateLocalPostSave(d, head, 'CHR-040')
            : openPlayerPostSave(
                d,
                head.scope.entityId,
                'CHR-040',
                'CHR-040',
                message.navigationRequestId,
              );
        success = postSaveNavigation(
          target,
          current,
          connection,
          dependencies,
          message.navigationRequestId,
          'FORM_ACTION',
        );
      } else if (
        current.formId === 'CHR-039' &&
        action.to === head.scope.sourceBinding['returnFormId']
      ) {
        const checkpoint = validatePostSaveSource(d, head);
        if (checkpoint === null || creationPresentationFormId(checkpoint) !== action.to)
          throw new Error('cache return differs from signed wizard destination');
        success = {
          nextContext: creationWizardContext(connection, dependencies, checkpoint),
          snapshot: projectionSnapshot(
            message.navigationRequestId,
            creationWizardBase(
              checkpoint,
              creationWizardCapabilities(connection.executableWorkflowCommandIds),
              dependencies.skillStageCatalog,
              dependencies.symbiontCatalog,
              dependencies.symbiontMediaCatalog,
              dependencies.creationDecisionConsequenceCatalog,
              dependencies.creationSkillCatalog,
              dependencies.armorBundleCatalog,
              dependencies.startingWeaponCatalog,
            ),
            'player',
            currentCreationWizardRevisions(checkpoint),
          ),
        };
      }
    } catch {
      success = undefined;
    }
    if (success === undefined)
      finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    else finish(success.snapshot, success.nextContext);
    return;
  }
  if (
    confirmedPlayerContext(current, dependencies) &&
    message.actionKey === 'CHR-025::CTA::009' &&
    current.entityLocalCharacterId !== null
  ) {
    try {
      const d = postSaveDependencies(dependencies);
      const checkpoint = d.loadCheckpoint(current.entityLocalCharacterId);
      if (
        checkpoint.localCharacter.lifecycleState !== 'DRAFT' ||
        creationPresentationFormId(checkpoint) !== 'CHR-025'
      )
        throw new Error('cache source is not current');
      const head = navigateLocalPostSave(
        d,
        openPlayerPostSave(
          d,
          current.entityLocalCharacterId,
          'CHR-025',
          'CHR-025',
          message.navigationRequestId,
        ),
        'CHR-039',
      );
      success = postSaveNavigation(
        head,
        current,
        connection,
        dependencies,
        message.navigationRequestId,
        'FORM_ACTION',
      );
      finish(success.snapshot, success.nextContext);
    } catch {
      finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    }
    return;
  }
  if (confirmedPlayerContext(current, dependencies) && current.entityLocalCharacterId !== null) {
    const checkpoint = loadCreationWizardCheckpoint(
      dependencies.database,
      current.entityLocalCharacterId,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
    );
    if (creationFinalizationStageForCheckpoint(checkpoint) !== null) {
      success = creationFinalizationNavigation(
        message,
        current,
        revisions,
        connection,
        dependencies,
      );
      if (success !== undefined) finish(success.snapshot, success.nextContext, success.nextLayer);
      else finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
      return;
    }
  }
  if (confirmedPlayerContext(current, dependencies)) {
    success = equipmentProfileNavigation(message, current, revisions, connection, dependencies);
    if (success !== undefined) {
      finish(success.snapshot, success.nextContext, success.nextLayer);
      return;
    }
  }
  if (
    CREATION_SET_DECISION_FORMS.some(
      ({ warningActionKey }) => warningActionKey === message.actionKey,
    )
  ) {
    if (action.to === CHR_028_FORM_ID && confirmedPlayerContext(current, dependencies)) {
      success = creationWarningNavigation(message, current, revisions, connection, dependencies);
    }
    if (success !== undefined) {
      finish(success.snapshot, success.nextContext, success.nextLayer);
    } else {
      finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
    }
    return;
  }
  switch (message.actionKey) {
    case APP_001_PLAYER_ACTION_KEY: {
      if (
        action.to !== 'APP-002' ||
        current.formId !== 'APP-001' ||
        dependencies.catalog.app001.bootState !== 'READY' ||
        !deviceIdentityMatches(dependencies, current.deviceId)
      ) {
        break;
      }
      const contextId = allocatedId(
        dependencies.allocateContextId,
        'player-local context',
        UUID_V4_PATTERN,
      );
      if (contextId === current.deviceId) {
        throw new Error('player-local context allocator reused the durable device ID');
      }
      success = app002Navigation(
        message,
        {
          contextId,
          deviceId: current.deviceId,
          entityLocalCharacterId: null,
          entityRevisions: null,
          formId: 'APP-001',
          identityDraftScope: null,
        },
        revisions,
        dependencies,
        connection.executableWorkflowCommandIds,
      );
      break;
    }
    case APP_002_LOCAL_CHARACTERS_ACTION_KEY:
      if (
        action.to === 'APP-004' &&
        current.formId === 'APP-002' &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = app004Navigation(message, current, revisions, dependencies);
      }
      break;
    case APP_002_CREATE_CHARACTER_ACTION_KEY:
      if (
        action.to === CHR_001_FORM_ID &&
        current.formId === 'APP-002' &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = chr001Navigation(message, current, revisions, dependencies);
      }
      break;
    case CHR_001_CANCEL_ACTION_KEY:
      if (
        action.to === 'APP-004' &&
        current.formId === CHR_001_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = app004Navigation(message, current, revisions, dependencies);
      }
      break;
    case APP_004_CREATE_CHARACTER_ACTION_KEY:
      if (
        action.to === CHR_001_FORM_ID &&
        current.formId === 'APP-004' &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = chr001Navigation(message, current, revisions, dependencies);
      }
      break;
    case APP_004_RETURN_TO_PLAYER_MENU_ACTION_KEY:
      if (
        action.to === 'APP-002' &&
        current.formId === 'APP-004' &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = app002Navigation(
          message,
          current,
          revisions,
          dependencies,
          connection.executableWorkflowCommandIds,
        );
      }
      break;
    case CHR_014_RETURN_ACTION_KEY:
      if (
        action.to === CHR_013_FORM_ID &&
        current.formId === CHR_014_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = creationSkillCatalogNavigation(
          message,
          current,
          revisions,
          connection,
          dependencies,
        );
      }
      break;
    case CHR_015_RETURN_ACTION_KEY:
      if (
        action.to === CHR_013_FORM_ID &&
        current.formId === CHR_015_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = creationSkillCatalogNavigation(
          message,
          current,
          revisions,
          connection,
          dependencies,
        );
      }
      break;
    case CHR_013_CONTINUE_ACTION_KEY:
      if (
        action.to === CHR_015_FORM_ID &&
        current.formId === CHR_013_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = creationSkillSelectionNavigation(
          message,
          current,
          revisions,
          connection,
          dependencies,
        );
      }
      break;
    case CHR_017_MANUAL_COMPOSITION_ACTION_KEY:
      if (
        action.to === CHR_019_FORM_ID &&
        current.formId === CHR_017_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = manualSymbiontNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_018_RETURN_ACTION_KEY:
      if (
        action.to === CHR_017_FORM_ID &&
        current.formId === CHR_018_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = manualSymbiontNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_019_PREVIEW_ACTION_KEY:
      if (
        action.to === CHR_042_FORM_ID &&
        current.formId === CHR_019_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = manualSymbiontNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_019_RETURN_ACTION_KEY:
      if (
        action.to === CHR_017_FORM_ID &&
        current.formId === CHR_019_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = manualSymbiontNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_042_RETURN_ACTION_KEY:
      if (
        action.to === CHR_019_FORM_ID &&
        current.formId === CHR_042_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = manualSymbiontNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_019_ARMOR_ENTRY_ACTION_KEY:
      if (
        action.to === CHR_021_FORM_ID &&
        current.formId === CHR_019_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = armorBundleNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_022_RETURN_ACTION_KEY:
    case CHR_021_CONFIRM_ACTION_KEY:
      if (
        ((current.formId === CHR_022_FORM_ID && action.to === CHR_021_FORM_ID) ||
          (current.formId === CHR_021_FORM_ID && action.to === CHR_022_FORM_ID)) &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = startingWeaponNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_021_RETURN_ACTION_KEY:
      if (
        action.to === CHR_019_FORM_ID &&
        current.formId === CHR_021_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = armorBundleNavigation(message, current, revisions, connection, dependencies);
      }
      break;
    case CHR_017_RANDOM_START_ACTION_KEY:
      if (
        action.to === CHR_020_FORM_ID &&
        current.formId === CHR_017_FORM_ID &&
        confirmedPlayerContext(current, dependencies)
      ) {
        success = creationSymbiontRollNavigation(
          message,
          current,
          revisions,
          connection,
          dependencies,
        );
      }
      break;
    default:
      break;
  }
  if (success !== undefined) {
    finish(success.snapshot, success.nextContext, success.nextLayer);
    return;
  }
  finish(formActionRefusal(message, { code: 'NAVIGATION_UNAVAILABLE' }, revisions));
}

function deviceIdentityMatches(
  dependencies: NavigationDependencies,
  expectedDeviceId: string,
): boolean {
  try {
    const actualDeviceId = loadDeviceId(dependencies.database);
    if (actualDeviceId === expectedDeviceId) return true;
    dependencies.onFrameError(
      new Error('durable device identity no longer matches the confirmed navigation context'),
    );
    return false;
  } catch (error: unknown) {
    dependencies.onFrameError(error);
    return false;
  }
}

function sendProtocolRefusal(
  socket: WebSocket,
  vocabulary: ProtocolVocabulary,
  refusal: Extract<HostToClientMessage, { readonly messageType: 'protocol.refusal' }>['refusal'],
): void {
  const redacted = redactProtocolInputRefusal(refusal);
  sendChecked(
    socket,
    {
      messageType: 'protocol.refusal',
      protocolVersion: WIRE_PROTOCOL_VERSION,
      // Older codecs can include a client-supplied field name in the path.
      refusal: ordinaryOnlySockets.has(socket) ? { ...redacted, path: '$' } : redacted,
      relatedCommandId: null,
    },
    vocabulary,
    true,
  );
}

function commandRefusal(
  commandId: string,
  refusal: CommandRefusalMessage['refusal'],
  revisions: RevisionVector,
): CommandRefusalMessage {
  return {
    commandId,
    lastLifecycleState: null,
    messageType: 'command.refusal',
    protocolVersion: WIRE_PROTOCOL_VERSION,
    refusal,
    revisions,
  };
}

function commandResult(receipt: CommandReceipt): CommandResultMessage {
  return {
    lifecycleState: 'COMMITTED',
    messageType: 'command.result',
    protocolVersion: WIRE_PROTOCOL_VERSION,
    receipt,
  };
}

function commandReplay(receipt: CommandResultMessage['receipt']): CommandReplayMessage {
  return {
    lifecycleState: 'IDEMPOTENT_REPLAY',
    messageType: 'command.replay',
    protocolVersion: WIRE_PROTOCOL_VERSION,
    receipt,
  };
}

function normalizeJsonNegativeZero(value: unknown): unknown {
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map((item) => normalizeJsonNegativeZero(item));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeJsonNegativeZero(item)]),
    );
  }
  return value;
}

function commandRequestsMatch(saved: CommandRequest, incoming: CommandRequest): boolean {
  if (
    saved.commandKind === 'workflow-command' &&
    saved.workflowCommandId === IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID
  ) {
    try {
      return isDeepStrictEqual(
        normalizeCreationWizardCheckpointRequest(saved),
        normalizeCreationWizardCheckpointRequest(incoming),
      );
    } catch (error: unknown) {
      if (error instanceof CreationWizardCheckpointApplicationError) {
        return isDeepStrictEqual(
          normalizeJsonNegativeZero(saved),
          normalizeJsonNegativeZero(incoming),
        );
      }
      throw error;
    }
  }
  if (
    saved.commandKind === 'workflow-command' &&
    saved.workflowCommandId === CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID
  ) {
    const interactionRequest =
      saved.payload !== null &&
      typeof saved.payload === 'object' &&
      !Array.isArray(saved.payload) &&
      (saved.payload as Record<string, unknown>)['variant'] ===
        MANUAL_INTERACTION_CONFIRMATION_VARIANT;
    try {
      return isDeepStrictEqual(
        interactionRequest
          ? normalizeManualInteractionConfirmationRequest(saved)
          : normalizeCreationSetDecideRequest(saved),
        interactionRequest
          ? normalizeManualInteractionConfirmationRequest(incoming)
          : normalizeCreationSetDecideRequest(incoming),
      );
    } catch (error: unknown) {
      if (
        error instanceof CreationSetDecideApplicationError ||
        error instanceof CreationSymbiontApplicationError
      ) {
        return isDeepStrictEqual(
          normalizeJsonNegativeZero(saved),
          normalizeJsonNegativeZero(incoming),
        );
      }
      throw error;
    }
  }
  if (
    saved.commandKind === 'workflow-command' &&
    saved.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID
  ) {
    const symbiontRequest =
      saved.payload !== null &&
      typeof saved.payload === 'object' &&
      !Array.isArray(saved.payload) &&
      (saved.payload as Record<string, unknown>)['stage'] === 'SYMBIONTS';
    const advisorIwRequest =
      symbiontRequest && (saved.payload as Record<string, unknown>)['variant'] === 'ADVISOR_IW';
    const armorQualityRequest =
      symbiontRequest &&
      (saved.payload as Record<string, unknown>)['variant'] === 'ARMOR_BUNDLE_QUALITY';
    const weaponQualityRequest =
      symbiontRequest &&
      (saved.payload as Record<string, unknown>)['variant'] === 'STARTING_WEAPON_QUALITY';
    try {
      return isDeepStrictEqual(
        advisorIwRequest
          ? normalizeManualAdvisorIwRollRequest(saved)
          : armorQualityRequest
            ? normalizeArmorBundleQualityRollRequest(saved)
            : weaponQualityRequest
              ? normalizeStartingWeaponQualityRollRequest(saved)
              : symbiontRequest
                ? normalizeSymbiontRollCommitRequest(saved)
                : normalizeCreationRollCommitRequest(saved),
        advisorIwRequest
          ? normalizeManualAdvisorIwRollRequest(incoming)
          : armorQualityRequest
            ? normalizeArmorBundleQualityRollRequest(incoming)
            : weaponQualityRequest
              ? normalizeStartingWeaponQualityRollRequest(incoming)
              : symbiontRequest
                ? normalizeSymbiontRollCommitRequest(incoming)
                : normalizeCreationRollCommitRequest(incoming),
      );
    } catch (error: unknown) {
      if (
        error instanceof CreationRollCommitApplicationError ||
        error instanceof CreationSymbiontApplicationError
      ) {
        return isDeepStrictEqual(
          normalizeJsonNegativeZero(saved),
          normalizeJsonNegativeZero(incoming),
        );
      }
      throw error;
    }
  }
  return isDeepStrictEqual(saved, incoming);
}

function knownCommandById(
  commandId: string,
  commandJournal: CommandJournal,
  dependencies: NavigationDependencies,
): CommandJournalEntry | undefined {
  const inMemory = commandJournal.get(commandId);
  if (inMemory !== undefined) {
    return inMemory.durableCharacterId === undefined ||
      characterProfileMatches(
        dependencies,
        loadDeviceId(dependencies.database),
        inMemory.durableCharacterId,
      )
      ? inMemory
      : undefined;
  }
  const durableCommand = loadCreationWizardCommandByCommandId(
    dependencies.database,
    commandId,
    dependencies.skillStageCatalog,
    dependencies.symbiontCatalog,
  );
  if (durableCommand === null) return undefined;
  if (
    !characterProfileMatches(
      dependencies,
      loadDeviceId(dependencies.database),
      durableCommand.durableCheckpoint.localCharacter.localCharacterId,
    )
  )
    return undefined;
  const entry = {
    durableCharacterId: durableCommand.durableCheckpoint.localCharacter.localCharacterId,
    request: durableCommand.request,
    terminal: commandResult(durableCommand.receipt),
  };
  commandJournal.set(commandId, entry);
  return entry;
}

function checkpointRequestMatchesDraft(
  request: IdentityCheckpointCommandRequest,
  scope: IdentityDraftScope,
  draft: NonNullable<ReturnType<IdentityDraftRuntime['readScope']>>,
): boolean {
  return isDeepStrictEqual(request.payload, {
    age: draft.values.age,
    artAssetKeyOrLocalFile: draft.values.artAssetKeyOrLocalFile,
    characterDraftId: scope.characterDraftId,
    description: draft.values.description,
    draftRevision: draft.draftRevision,
    massKg: draft.values.massKg,
    name: draft.values.name,
    sex: draft.values.sex,
    stage: 'IDENTITY',
    wizardCheckpointId: scope.wizardCheckpointId,
  });
}

function creationWizardContext(
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  checkpoint: DurableCreationWizardCheckpoint,
  requestedPresentationFormId?: typeof CHR_013_FORM_ID | typeof CHR_015_FORM_ID,
): ConfirmedNavigationContext {
  const deviceId = loadDeviceId(dependencies.database);
  const contextId =
    connection.current?.contextId ??
    dependencies.identitySessions.get(deviceId)?.contextId ??
    allocatedId(dependencies.allocateContextId, 'player context', UUID_V4_PATTERN);
  return {
    contextId,
    deviceId,
    entityLocalCharacterId: checkpoint.localCharacter.localCharacterId,
    entityRevisions: currentCreationWizardRevisions(checkpoint),
    formId: requestedPresentationFormId ?? creationPresentationFormId(checkpoint),
    identityDraftScope: null,
  };
}

function sendCreationWizardDestination(
  socket: WebSocket,
  checkpoint: DurableCreationWizardCheckpoint,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
  correlationId: string,
  reason: 'COMMAND_DESTINATION' | 'RECONNECT',
): void {
  sendCheckedV2(
    socket,
    creationWizardDestination(checkpoint, dependencies, connection, correlationId, reason),
    dependencies.vocabulary,
  );
}

function creationWizardDestination(
  checkpoint: DurableCreationWizardCheckpoint,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
  correlationId: string,
  reason: ProjectionSnapshotV2Message['presentation']['assignment']['reason'],
  skillPresentation?: typeof CHR_015_FORM_ID,
): ProjectionSnapshotV2Message {
  if (checkpoint.localCharacter.lifecycleState === 'FINAL') {
    const current = creationWizardContext(connection, dependencies, checkpoint);
    if (!confirmedPlayerContext(current, dependencies))
      throw new Error('final sheet has no confirmed player owner');
    const d = postSaveDependencies(dependencies);
    let head = openPlayerPostSave(
      d,
      checkpoint.localCharacter.localCharacterId,
      'CHR-040',
      'CHR-040',
      checkpoint.receipt.commandId,
    );
    if (head.presentation['formId'] !== 'CHR-040') head = navigateLocalPostSave(d, head, 'CHR-040');
    const success = postSaveNavigation(
      head,
      current,
      connection,
      dependencies,
      correlationId,
      reason,
    );
    adoptNavigationContext(connection, dependencies, success.nextContext);
    return success.snapshot;
  }
  const profileLayer =
    checkpoint.symbiontPresentationStage?.formId === 'CHR-031'
      ? projectChr031(checkpoint)
      : undefined;
  const snapshot = projectionSnapshot(
    correlationId,
    creationWizardBase(
      checkpoint,
      creationWizardCapabilities(connection.executableWorkflowCommandIds),
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
      skillPresentation,
    ),
    'player',
    currentCreationWizardRevisions(checkpoint),
    reason,
    profileLayer === undefined ? [] : [profileLayer],
  );
  connection.activeLayer =
    profileLayer === undefined ? null : { dialogContext: null, presented: profileLayer };
  return snapshot;
}

function handleArchivedExportCommand(
  socket: WebSocket,
  message: CommandRequest,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  head: PostSaveHead,
): void {
  const revisions = postSaveRevisions(head);
  let durable = false;
  try {
    const d = dependencies.archivedCharacterExport;
    if (
      d === undefined ||
      !connection.sessionEstablished ||
      !connection.executableWorkflowCommandIds.has('UI-CMD-CHAR-EXPORT') ||
      connection.current?.formId !== 'APP-010'
    )
      throw new Error('archive export authority is unavailable');
    const known = readPostSaveCommandById(
      dependencies.database,
      message.commandId,
      loadDeviceId(dependencies.database),
    );
    const committed = commitArchivedCharacterExport(
      d,
      message as unknown as PostSaveRequest,
      known?.command.receiptId ?? dependencies.allocateReceiptId(),
    );
    durable = true;
    const receipt = committed.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
    const base = projectArchivedCharacterExport(d, committed.head);
    sendChecked(
      socket,
      committed.replayed ? commandReplay(receipt) : commandResult(receipt),
      dependencies.vocabulary,
    );
    sendCheckedV2(
      socket,
      projectionSnapshot(
        message.commandId,
        base,
        'gm',
        postSaveRevisions(committed.head),
        'COMMAND_DESTINATION',
      ),
      dependencies.vocabulary,
    );
  } catch (error: unknown) {
    if (durable) throw error;
    sendChecked(
      socket,
      commandRefusal(message.commandId, { code: 'GUARD_REJECTED' }, revisions),
      dependencies.vocabulary,
    );
  }
}

function handleLocalPostSaveCommand(
  socket: WebSocket,
  message: CommandRequest,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  prior: ReturnType<typeof readPostSaveCommandById>,
): void {
  const before = currentNavigationRevisions(connection, dependencies);
  let durable = false;
  try {
    const request = normalizePostSaveRequest(message);
    const current = connection.current;
    if (
      current === null ||
      !connection.sessionEstablished ||
      !confirmedPlayerContext(current, dependencies)
    )
      throw new Error('post-save has no active player context');
    const d = postSaveDependencies(dependencies);
    let head: PostSaveHead;
    let receipt: CommandReceipt<PostSaveCommandResult>;
    let replayed: boolean;
    if (prior !== null) {
      if (!isDeepStrictEqual(prior.command.request, request)) {
        sendChecked(
          socket,
          commandRefusal(
            message.commandId,
            {
              code: 'IDEMPOTENCY_CONFLICT',
              commandId: message.commandId,
              detail: 'PAYLOAD_MISMATCH',
            },
            before,
          ),
          dependencies.vocabulary,
        );
        return;
      }
      head = prior.head;
      receipt = prior.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
      replayed = true;
      if (
        receipt.result.stage !== 'LOCAL_CHARACTER_POST_SAVE' ||
        receipt.result.sourceEntityId !== head.scope.entityId ||
        receipt.result.postSaveScopeId !== head.scope.scopeId
      )
        throw new Error('post-save receipt binding differs');
      if (receipt.result.variant !== 'RESTORE') validatePostSaveSource(d, head);
      if (head.scope.entityKind === 'LOCAL_FINAL') head = postSaveReceiptView(head, receipt);
    } else {
      const p = request.payload;
      if (
        current.formId !== p.sourceFormId ||
        !connection.executableWorkflowCommandIds.has(request.workflowCommandId) ||
        !isDeepStrictEqual(before, request.expectedRevisions) ||
        (p.variant === 'SAVE_VALID_DRAFT'
          ? current.entityLocalCharacterId !== p.characterDraftId ||
            current.postSaveScopeId !== undefined
          : current.postSaveScopeId !== p.postSaveScopeId ||
            current.entityLocalCharacterId !== p.sourceEntityId)
      )
        throw new Error('post-save command is not current');
      const receiptId = dependencies.allocateReceiptId();
      if (
        typeof receiptId !== 'string' ||
        receiptId.trim().length === 0 ||
        receiptId === message.commandId
      )
        throw new Error('invalid post-save receipt ID');
      if (p.variant === 'VARIANT_CREATE' || p.variant === 'METADATA_PATCH')
        dependencies.libraryRevision.preflightIncrement();
      const committed = commitLocalPostSave(d, request, receiptId, () =>
        allocatedId(dependencies.allocateLocalCharacterId, 'variant character'),
      );
      durable = true;
      head = committed.head;
      receipt = committed.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
      replayed = committed.replayed;
      if (!replayed && (p.variant === 'VARIANT_CREATE' || p.variant === 'METADATA_PATCH'))
        dependencies.libraryRevision.commitIncrement();
    }
    const result = receipt.result;
    if (result.variant === 'RESTORE') {
      const checkpoint = d.loadCheckpoint(result.targetEntityId);
      const proof = result.restoredCheckpointOrNull;
      if (
        proof === null ||
        proof.ownerId !== checkpoint.localCharacter.localCharacterId ||
        proof.ownerDeviceId !== current.deviceId ||
        checkpoint.localCharacter.lifecycleState !== 'DRAFT' ||
        proof.checkpointId !== checkpoint.checkpoint.checkpointId ||
        proof.checkpointRevision !== checkpoint.checkpoint.checkpointRevision ||
        proof.checkpointSha256 !== checkpoint.checkpoint.snapshotSha256 ||
        proof.resumeFormId !== creationPresentationFormId(checkpoint) ||
        proof.resumeFormId !== result.nextFormId ||
        !isDeepStrictEqual(
          proof.layerFormIds,
          checkpoint.symbiontPresentationStage?.formId === 'CHR-031' ? ['CHR-031'] : [],
        ) ||
        !isDeepStrictEqual(result.targetRevisions, currentCreationWizardRevisions(checkpoint))
      )
        throw new Error('restored checkpoint proof differs');
      adoptNavigationContext(connection, dependencies, {
        ...creationWizardContext(connection, dependencies, checkpoint),
        restoredPostSaveCursor: {
          scopeId: head.scope.scopeId,
          commandId: request.commandId,
          formId: result.nextFormId,
        },
      });
      durable = true;
      sendChecked(
        socket,
        replayed ? commandReplay(receipt) : commandResult(receipt),
        dependencies.vocabulary,
      );
      sendCreationWizardDestination(
        socket,
        checkpoint,
        dependencies,
        connection,
        request.commandId,
        'COMMAND_DESTINATION',
      );
      return;
    }
    const success = postSaveNavigation(
      head,
      current,
      connection,
      dependencies,
      request.commandId,
      'COMMAND_DESTINATION',
      replayed && head.scope.entityKind === 'LOCAL_FINAL' ? request.commandId : undefined,
    );
    adoptNavigationContext(connection, dependencies, success.nextContext);
    durable = true;
    sendChecked(
      socket,
      replayed ? commandReplay(receipt) : commandResult(receipt),
      dependencies.vocabulary,
    );
    sendCheckedV2(socket, success.snapshot, dependencies.vocabulary);
  } catch (error: unknown) {
    if (durable) throw error;
    sendChecked(
      socket,
      commandRefusal(message.commandId, { code: 'GUARD_REJECTED' }, before),
      dependencies.vocabulary,
    );
  }
}

function postSaveReceiptProfileMatches(
  dependencies: NavigationDependencies,
  device: string,
  entry: NonNullable<ReturnType<typeof readPostSaveCommandById>>,
): boolean {
  const receipt = entry.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
  return (
    characterProfileMatches(dependencies, device, entry.head.scope.entityId) &&
    characterProfileMatches(dependencies, device, receipt.result.targetEntityId)
  );
}

function handleCommandRequest(
  socket: WebSocket,
  message: CommandRequest,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
): void {
  if (connection.current?.postSaveScopeId !== undefined) {
    const head = loadPlayerPostSave(
      postSaveDependencies(dependencies),
      connection.current.postSaveScopeId,
    );
    if (head.scope.ownerContext === 'GM_ARCHIVE_EXPORT') {
      handleArchivedExportCommand(socket, message, connection, dependencies, head);
      return;
    }
  }
  const device = loadDeviceId(dependencies.database);
  const priorPostSave = readPostSaveCommandById(dependencies.database, message.commandId, device);
  if (
    priorPostSave !== null &&
    (!characterVisibleToOwner(dependencies, device, priorPostSave.head.scope.entityId) ||
      !postSaveReceiptProfileMatches(dependencies, device, priorPostSave))
  ) {
    sendChecked(
      socket,
      commandRefusal(
        message.commandId,
        { code: 'GUARD_REJECTED' },
        currentNavigationRevisions(connection, dependencies),
      ),
      dependencies.vocabulary,
    );
    return;
  }
  if (
    priorPostSave !== null ||
    (message.payload as JsonObject)['stage'] === 'LOCAL_CHARACTER_POST_SAVE'
  ) {
    handleLocalPostSaveCommand(socket, message, connection, dependencies, priorPostSave);
    return;
  }
  const known = knownCommandById(message.commandId, commandJournal, dependencies);
  if (known !== undefined) {
    if (!commandRequestsMatch(known.request, message)) {
      sendChecked(
        socket,
        commandRefusal(
          message.commandId,
          {
            code: 'IDEMPOTENCY_CONFLICT',
            commandId: message.commandId,
            detail: 'PAYLOAD_MISMATCH',
          },
          currentNavigationRevisions(connection, dependencies),
        ),
        dependencies.vocabulary,
      );
      return;
    }
    if (known.terminal.messageType === 'command.refusal') {
      sendChecked(socket, known.terminal, dependencies.vocabulary);
      return;
    }
    if (known.durableCharacterId === undefined) {
      throw new Error('committed character command journal entry has no durable character');
    }
    const latestCheckpoint = loadCreationWizardCheckpoint(
      dependencies.database,
      known.durableCharacterId,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
    );
    // The durable boundary destroys the CHR-001 authority before any transport
    // delivery. A failed terminal send must not leave a parallel old scope mutable.
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, latestCheckpoint),
    );
    sendChecked(socket, commandReplay(known.terminal.receipt), dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      latestCheckpoint,
      dependencies,
      connection,
      message.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }

  const revisions = currentNavigationRevisions(connection, dependencies);
  if (
    [...commandJournal.values()].some(
      ({ terminal }) =>
        terminal.messageType === 'command.result' &&
        terminal.receipt.receiptId === message.commandId,
    )
  ) {
    sendChecked(
      socket,
      commandRefusal(message.commandId, { code: 'GUARD_REJECTED' }, revisions),
      dependencies.vocabulary,
    );
    return;
  }
  const finishRefusal = (
    request: CommandRequest,
    refusal: CommandRefusalMessage['refusal'],
  ): void => {
    const terminal = commandRefusal(request.commandId, refusal, revisions);
    commandJournal.set(request.commandId, { request, terminal });
    sendChecked(socket, terminal, dependencies.vocabulary);
  };

  if (
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as JsonObject)['stage'] === 'FINALIZATION'
  ) {
    let request: CreationFinalizationRequest;
    try {
      request = normalizeCreationFinalizationRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== request.payload.sourceFormId ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      (request.commandKind === 'workflow-command' &&
        !connection.executableWorkflowCommandIds.has(request.workflowCommandId))
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    const finalizationDependencies = {
      catalog: dependencies.symbiontCatalog,
      sampleD20: dependencies.sampleCreationD20,
    };
    try {
      preflightCreationFinalization(dependencies.database, request, finalizationDependencies);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(
      receiptId,
      'creation finalization receipt allocator',
      commandJournal,
    );
    if (
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !isDeepStrictEqual(currentNavigationRevisions(connection, dependencies), revisions)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    let durable: DurableCreationWizardCheckpoint;
    try {
      durable = commitCreationFinalization(
        dependencies.database,
        request,
        receiptId,
        finalizationDependencies,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durable.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durable.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durable),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durable,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (message.commandKind === 'operation-command') {
    finishRefusal(message, {
      code: 'UNRECOGNIZED',
      path: '$.transition',
      value: { ...message.transition },
    });
    return;
  }
  if (
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    ['FIVE_STARTING_POSITIONS_ROLL', 'FIVE_STARTING_POSITIONS_CHECKPOINT'].includes(
      String((message.payload as Record<string, unknown>)['variant']),
    )
  ) {
    let request: FiveStartingPositionsRequest;
    try {
      request = normalizeFiveStartingPositionsRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== request.payload.sourceFormId ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(request.workflowCommandId)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    const positionsDependencies = {
      catalog: dependencies.symbiontCatalog,
      positionsCatalog: canonicalFiveStartingPositionsCatalog(),
      sampleD20: dependencies.sampleCreationD20,
    };
    try {
      preflightFiveStartingPositions(dependencies.database, request, positionsDependencies);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'five positions receipt allocator', commandJournal);
    if (
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !isDeepStrictEqual(currentNavigationRevisions(connection, dependencies), revisions)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    let durable: DurableCreationWizardCheckpoint;
    try {
      durable = commitFiveStartingPositions(
        dependencies.database,
        request,
        receiptId,
        positionsDependencies,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durable.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durable.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durable),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durable,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    ['STARTING_MONEY_ROLL', 'STARTING_MONEY_CHECKPOINT'].includes(
      String((message.payload as Record<string, unknown>)['variant']),
    )
  ) {
    let request: StartingMoneyRequest;
    try {
      request = normalizeStartingMoneyRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== request.payload.sourceFormId ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(request.workflowCommandId)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    const moneyDependencies = {
      catalog: dependencies.symbiontCatalog,
      moneyCatalog: canonicalStartingMoneyCatalog(),
      sampleD20: dependencies.sampleCreationD20,
    };
    try {
      preflightStartingMoney(dependencies.database, request, moneyDependencies);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'weapon profile receipt allocator', commandJournal);
    if (
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !isDeepStrictEqual(currentNavigationRevisions(connection, dependencies), revisions)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    let durable: DurableCreationWizardCheckpoint;
    try {
      durable = commitStartingMoney(dependencies.database, request, receiptId, moneyDependencies);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durable.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durable.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durable),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durable,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === 'UI-CMD-PLAYER-WEAPON-REQUEST-SUBMIT' ||
    (message.payload !== null &&
      typeof message.payload === 'object' &&
      !Array.isArray(message.payload) &&
      ['WEAPON_PROFILE_ENTRY', 'WEAPON_PROFILE_SUBMIT', 'WEAPON_PROFILE_ACKNOWLEDGE'].includes(
        String((message.payload as Record<string, unknown>)['variant']),
      ))
  ) {
    let request: WeaponProfileRequest;
    try {
      request = normalizeWeaponProfileRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== request.payload.sourceFormId ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(request.workflowCommandId)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    const profileDependencies = {
      catalog: dependencies.symbiontCatalog,
      profileCatalog: canonicalWeaponProfileCatalog(),
    };
    try {
      preflightWeaponProfile(dependencies.database, request, profileDependencies);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'weapon profile receipt allocator', commandJournal);
    if (
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !isDeepStrictEqual(currentNavigationRevisions(connection, dependencies), revisions)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    let durable: DurableCreationWizardCheckpoint;
    try {
      durable = commitWeaponProfile(dependencies.database, request, receiptId, {
        ...profileDependencies,
        allocateMoneyRollRequestId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'starting money request allocator',
            commandJournal,
          ),
        allocateRequestId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'weapon profile request allocator',
            commandJournal,
          ),
        allocateWitnessReceiptId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'manufacturing witness receipt allocator',
            commandJournal,
          ),
      });
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durable.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durable.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durable),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durable,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID &&
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as Record<string, unknown>)['stage'] === 'SYMBIONTS' &&
    (message.payload as Record<string, unknown>)['variant'] === 'ADVISOR_IW'
  ) {
    let request: ManualAdvisorIwRollCommandRequest;
    try {
      request = normalizeManualAdvisorIwRollRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== CHR_041_FORM_ID ||
      request.payload.sourceFormId !== CHR_041_FORM_ID ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightManualAdvisorIw(dependencies.database, request, dependencies.symbiontCatalog);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptIds: readonly [string, string] = [
      allocatedReceiptId(dependencies.allocateReceiptId, request),
      allocatedReceiptId(dependencies.allocateReceiptId, request),
    ];
    for (const receiptId of receiptIds) {
      assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    }
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightManualAdvisorIw(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
        receiptIds,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitManualAdvisorIw(dependencies.database, request, receiptIds, {
        catalog: dependencies.symbiontCatalog,
        allocateRollRequestId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'creation roll-request allocator',
            commandJournal,
          ),
        sampleD20: dependencies.sampleCreationD20,
      });
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID &&
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as Record<string, unknown>)['stage'] === 'SYMBIONTS' &&
    (message.payload as Record<string, unknown>)['variant'] === 'TROGR_SUPPRESSION_B'
  ) {
    let request: AdvisorIntelligenceFloorRollCommandRequest;
    try {
      request = normalizeAdvisorIntelligenceFloorRollRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== CHR_041_FORM_ID ||
      request.payload.sourceFormId !== CHR_041_FORM_ID ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightAdvisorIntelligenceFloorRoll(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightAdvisorIntelligenceFloorRoll(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitAdvisorIntelligenceFloorRoll(
        dependencies.database,
        request,
        receiptId,
        {
          catalog: dependencies.symbiontCatalog,
          allocateRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
          sampleD20: dependencies.sampleCreationD20,
        },
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID &&
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as Record<string, unknown>)['stage'] === 'SYMBIONTS' &&
    ((message.payload as Record<string, unknown>)['variant'] === 'ARMOR_BUNDLE_QUALITY' ||
      (message.payload as Record<string, unknown>)['variant'] === 'STARTING_WEAPON_QUALITY')
  ) {
    const weaponRoll =
      (message.payload as Record<string, unknown>)['variant'] === 'STARTING_WEAPON_QUALITY';
    const rollFormId = weaponRoll ? CHR_022_FORM_ID : CHR_021_FORM_ID;
    let request: ArmorBundleQualityRollRequest | StartingWeaponQualityRollRequest;
    try {
      request = weaponRoll
        ? normalizeStartingWeaponQualityRollRequest(message)
        : normalizeArmorBundleQualityRollRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== rollFormId ||
      request.payload.sourceFormId !== rollFormId ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      if (weaponRoll)
        preflightStartingWeaponQualityRoll(dependencies.database, request, {
          catalog: dependencies.symbiontCatalog,
          weaponCatalog: dependencies.startingWeaponCatalog,
          sampleD20: dependencies.sampleCreationD20,
        });
      else
        preflightArmorBundleQualityRoll(dependencies.database, request, {
          catalog: dependencies.symbiontCatalog,
          armorCatalog: dependencies.armorBundleCatalog,
          sampleD20: dependencies.sampleCreationD20,
        });
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = weaponRoll
        ? commitStartingWeaponQualityRoll(dependencies.database, request, receiptId, {
            catalog: dependencies.symbiontCatalog,
            weaponCatalog: dependencies.startingWeaponCatalog,
            sampleD20: dependencies.sampleCreationD20,
          })
        : commitArmorBundleQualityRoll(dependencies.database, request, receiptId, {
            catalog: dependencies.symbiontCatalog,
            armorCatalog: dependencies.armorBundleCatalog,
            sampleD20: dependencies.sampleCreationD20,
          });
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID &&
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as Record<string, unknown>)['stage'] === 'SYMBIONTS'
  ) {
    let request: SymbiontRollCommitCommandRequest;
    try {
      request = normalizeSymbiontRollCommitRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== CHR_020_FORM_ID ||
      request.payload.sourceFormId !== CHR_020_FORM_ID ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightCreationSymbiontRoll(dependencies.database, request, dependencies.symbiontCatalog);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightCreationSymbiontRoll(dependencies.database, request, dependencies.symbiontCatalog);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitCreationSymbiontRoll(dependencies.database, request, receiptId, {
        catalog: dependencies.symbiontCatalog,
        allocateRollRequestId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'creation roll-request allocator',
            commandJournal,
          ),
        sampleD20: dependencies.sampleCreationD20,
      });
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (message.workflowCommandId === CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID) {
    let request: CreationRollCommitCommandRequest;
    try {
      request = normalizeCreationRollCommitRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationRollCommitApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== request.payload.sourceFormId ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightCreationRoll(dependencies.database, request);
    } catch (error: unknown) {
      if (!(error instanceof CreationRollCommitApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_ROLL_COMMIT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightCreationRoll(dependencies.database, request);
    } catch (error: unknown) {
      if (!(error instanceof CreationRollCommitApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitCreationRoll(dependencies.database, request, receiptId, {
        allocateRollRequestId: () =>
          assertProcessLocalIdUnused(
            dependencies.allocateCreationRollRequestId(),
            'creation roll-request allocator',
            commandJournal,
          ),
        sampleD20: dependencies.sampleCreationD20,
      });
    } catch (error: unknown) {
      if (!(error instanceof CreationRollCommitApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (
    message.workflowCommandId === CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID &&
    message.payload !== null &&
    typeof message.payload === 'object' &&
    !Array.isArray(message.payload) &&
    (message.payload as Record<string, unknown>)['variant'] ===
      MANUAL_INTERACTION_CONFIRMATION_VARIANT
  ) {
    let request: ManualInteractionConfirmationRequest;
    try {
      request = normalizeManualInteractionConfirmationRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      current.formId !== CHR_042_FORM_ID ||
      request.payload.sourceFormId !== CHR_042_FORM_ID ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightManualInteractionConfirmation(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);
    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      !connection.sessionEstablished ||
      connection.current !== current ||
      connection.activeLayer !== null ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightManualInteractionConfirmation(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitManualInteractionConfirmation(
        dependencies.database,
        request,
        receiptId,
        {
          catalog: dependencies.symbiontCatalog,
          allocateArmorBundleId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
          allocateQualityRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
        },
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSymbiontApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  if (message.workflowCommandId === CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID) {
    let request: CreationSetDecideCommandRequest;
    try {
      request = normalizeCreationSetDecideRequest(message);
    } catch (error: unknown) {
      if (!(error instanceof CreationSetDecideApplicationError)) throw error;
      finishRefusal(message, error.refusal);
      return;
    }
    const current = connection.sessionEstablished ? connection.current : null;
    const interactiveFormId = connection.activeLayer?.presented.formId ?? current?.formId;
    const dialogContext =
      request.payload.sourceFormId === CHR_028_FORM_ID
        ? (connection.activeLayer?.dialogContext ?? undefined)
        : undefined;
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      interactiveFormId !== request.payload.sourceFormId ||
      (request.payload.sourceFormId === CHR_028_FORM_ID && dialogContext === undefined) ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightCreationSetDecide(
        dependencies.database,
        request,
        dialogContext,
        dependencies.skillStageCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSetDecideApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);

    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      connection.current !== current ||
      (connection.activeLayer?.presented.formId ?? current.formId) !==
        request.payload.sourceFormId ||
      (request.payload.sourceFormId === CHR_028_FORM_ID &&
        !isDeepStrictEqual(connection.activeLayer?.dialogContext, dialogContext)) ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(CREATION_SET_DECIDE_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightCreationSetDecide(
        dependencies.database,
        request,
        dialogContext,
        dependencies.skillStageCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSetDecideApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let execution: ReturnType<typeof commitCreationSetDecide>;
    try {
      execution = commitCreationSetDecide(
        dependencies.database,
        request,
        receiptId,
        {
          allocateBranchUuid: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationBranchUuid(),
              'creation branch allocator',
              commandJournal,
            ),
          allocateRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
        },
        dialogContext,
        dependencies.skillStageCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationSetDecideApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    if (execution.kind === 'TRANSIENT_CANCEL') {
      const closedCheckpoint = advanceCreationWizardProjection(
        dependencies.database,
        request.payload.characterDraftId,
        request.payload.wizardCheckpointId,
        dependencies.skillStageCatalog,
      );
      const terminal = commandResult(execution.receipt);
      commandJournal.set(request.commandId, {
        durableCharacterId: closedCheckpoint.localCharacter.localCharacterId,
        request,
        terminal,
      });
      adoptNavigationContext(
        connection,
        dependencies,
        creationWizardContext(connection, dependencies, closedCheckpoint),
      );
      sendChecked(socket, terminal, dependencies.vocabulary);
      sendCreationWizardDestination(
        socket,
        closedCheckpoint,
        dependencies,
        connection,
        request.commandId,
        'COMMAND_DESTINATION',
      );
      return;
    }
    const durableCheckpoint = execution.durableCheckpoint;
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }
  let checkpointRequest: CreationWizardCheckpointCommandRequest;
  try {
    checkpointRequest = normalizeCreationWizardCheckpointRequest(message);
  } catch (error: unknown) {
    if (!(error instanceof CreationWizardCheckpointApplicationError)) {
      throw error;
    }
    finishRefusal(message, error.refusal);
    return;
  }

  if (
    checkpointRequest.payload.stage === 'STAT_ASSIGNMENT' ||
    checkpointRequest.payload.stage === 'SKILLS' ||
    checkpointRequest.payload.stage === 'SYMBIONTS'
  ) {
    const request = checkpointRequest;
    const current = connection.sessionEstablished ? connection.current : null;
    const expectedFormId =
      request.payload.stage === 'STAT_ASSIGNMENT'
        ? CHR_009_FORM_ID
        : request.payload.stage === 'SYMBIONTS'
          ? request.payload.sourceFormId === 'CHR-018'
            ? 'CHR-018'
            : request.payload.sourceFormId === 'CHR-019'
              ? 'CHR-019'
              : request.payload.sourceFormId === 'CHR-021'
                ? 'CHR-021'
                : request.payload.sourceFormId === 'CHR-022'
                  ? 'CHR-022'
                  : CHR_041_FORM_ID
          : request.payload.sourceFormId === 'CHR-012'
            ? CHR_012_FORM_ID
            : request.payload.sourceFormId === 'CHR-014'
              ? CHR_014_FORM_ID
              : CHR_015_FORM_ID;
    const expectedFormIds: ReadonlySet<string> =
      request.payload.sourceFormId === 'CHR-018'
        ? new Set(['CHR-018', 'CHR-019', 'CHR-041'])
        : request.payload.sourceFormId === 'CHR-019'
          ? new Set(['CHR-019'])
          : request.payload.sourceFormId === 'CHR-021'
            ? new Set(['CHR-021'])
            : new Set([expectedFormId]);
    if (
      current === null ||
      current.identityDraftScope !== null ||
      current.entityLocalCharacterId !== request.payload.characterDraftId ||
      !expectedFormIds.has(current.formId) ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
      finishRefusal(request, {
        actual: revisions,
        code: 'STALE_REVISION',
        expected: request.expectedRevisions,
      });
      return;
    }
    try {
      preflightCreationWizardCheckpoint(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
        dependencies.startingWeaponCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
    assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);

    const finalRevisions = currentNavigationRevisions(connection, dependencies);
    if (
      !isDeepStrictEqual(finalRevisions, revisions) ||
      connection.current !== current ||
      !expectedFormIds.has(connection.current.formId) ||
      !confirmedPlayerContext(current, dependencies) ||
      !connection.executableWorkflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID)
    ) {
      finishRefusal(request, { code: 'GUARD_REJECTED' });
      return;
    }
    try {
      preflightCreationWizardCheckpoint(
        dependencies.database,
        request,
        dependencies.symbiontCatalog,
        dependencies.startingWeaponCatalog,
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    let durableCheckpoint: DurableCreationWizardCheckpoint;
    try {
      durableCheckpoint = commitCreationWizardCheckpoint(
        dependencies.database,
        request,
        receiptId,
        dependencies.symbiontCatalog,
        undefined,
        {
          allocateRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
          sampleD20: dependencies.sampleCreationD20,
        },
        {
          allocateArmorBundleId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
          allocateQualityRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation roll-request allocator',
              commandJournal,
            ),
        },
        {
          weaponCatalog: dependencies.startingWeaponCatalog,
          allocateProfileRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'weapon profile request allocator',
              commandJournal,
            ),
          allocateWeaponQualityRollRequestId: () =>
            assertProcessLocalIdUnused(
              dependencies.allocateCreationRollRequestId(),
              'creation weapon roll-request allocator',
              commandJournal,
            ),
        },
      );
    } catch (error: unknown) {
      if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
      finishRefusal(request, error.refusal);
      return;
    }
    const terminal = commandResult(durableCheckpoint.receipt);
    commandJournal.set(request.commandId, {
      durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
      request,
      terminal,
    });
    adoptNavigationContext(
      connection,
      dependencies,
      creationWizardContext(connection, dependencies, durableCheckpoint),
    );
    sendChecked(socket, terminal, dependencies.vocabulary);
    sendCreationWizardDestination(
      socket,
      durableCheckpoint,
      dependencies,
      connection,
      request.commandId,
      'COMMAND_DESTINATION',
    );
    return;
  }

  const request = checkpointRequest as IdentityCheckpointCommandRequest;
  const current = connection.sessionEstablished ? connection.current : null;
  const scope = current?.identityDraftScope ?? null;
  if (
    current === null ||
    scope === null ||
    current.formId !== CHR_001_FORM_ID ||
    !confirmedPlayerContext(current, dependencies) ||
    !connection.executableWorkflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID)
  ) {
    finishRefusal(request, { code: 'GUARD_REJECTED' });
    return;
  }
  if (!isDeepStrictEqual(request.expectedRevisions, revisions)) {
    finishRefusal(request, {
      actual: revisions,
      code: 'STALE_REVISION',
      expected: request.expectedRevisions,
    });
    return;
  }
  const draft = dependencies.identityDraft.readScope(scope);
  if (draft === null || !checkpointRequestMatchesDraft(request, scope, draft)) {
    finishRefusal(request, { code: 'GUARD_REJECTED' });
    return;
  }
  try {
    preflightCreationWizardCheckpoint(
      dependencies.database,
      request,
      dependencies.skillStageCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
    finishRefusal(request, error.refusal);
    return;
  }
  try {
    dependencies.libraryRevision.preflightIncrement();
    preflightProjectionAdvance(revisions);
  } catch (error: unknown) {
    if (!(error instanceof RangeError)) throw error;
    finishRefusal(request, { code: 'GUARD_REJECTED' });
    return;
  }
  const receiptId = allocatedReceiptId(dependencies.allocateReceiptId, request);
  assertProcessLocalIdUnused(receiptId, 'command receipt allocator', commandJournal);

  const finalRevisions = currentNavigationRevisions(connection, dependencies);
  const finalDraft = dependencies.identityDraft.readScope(scope);
  if (
    !isDeepStrictEqual(finalRevisions, revisions) ||
    finalDraft === null ||
    !confirmedPlayerContext(current, dependencies) ||
    !connection.executableWorkflowCommandIds.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID) ||
    !checkpointRequestMatchesDraft(request, scope, finalDraft)
  ) {
    finishRefusal(request, { code: 'GUARD_REJECTED' });
    return;
  }

  try {
    preflightCreationWizardCheckpoint(
      dependencies.database,
      request,
      dependencies.skillStageCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
    finishRefusal(request, error.refusal);
    return;
  }
  let durableCheckpoint: DurableCreationWizardCheckpoint;
  try {
    const candidate = dependencies.candidate;
    const identity = commitIdentityCheckpoint(dependencies.database, request, receiptId, {
      bindOwnerToDeviceId: current.deviceId,
      ...(current.variantInitializationProof === undefined
        ? {}
        : { variantProof: current.variantInitializationProof }),
      ...(candidate === undefined
        ? {}
        : {
            recordHostLocalBirth: (checkpoint) => {
              const state = readHostLocalSeatHandoff(dependencies.database, current.deviceId);
              recordHostLocalCharacterBirth(
                dependencies.database,
                current.deviceId,
                {
                  commandId: 'host-seat-character-birth/' + request.commandId,
                  expectedRevision: state.revision,
                  activeProof: state.activeProof,
                  candidateAckReceiptId: candidate.candidateAckReceiptId,
                  localCharacterId: request.payload.characterDraftId,
                  checkpointId: checkpoint.checkpointId,
                },
                (source) => {
                  if (
                    !candidate.stillActive() ||
                    source.active?.kind !== 'CANDIDATE' ||
                    source.active.profile.targetLocalOwnerId !== candidate.targetLocalOwnerId
                  )
                    throw new Error('host-local candidate grant changed before character birth');
                },
              );
              return undefined;
            },
          }),
    });
    durableCheckpoint = loadCreationWizardCheckpoint(
      dependencies.database,
      identity.localCharacter.localCharacterId,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
    );
  } catch (error: unknown) {
    if (!(error instanceof CreationWizardCheckpointApplicationError)) throw error;
    finishRefusal(request, error.refusal);
    return;
  }
  const terminal = commandResult(durableCheckpoint.receipt);
  commandJournal.set(request.commandId, {
    durableCharacterId: durableCheckpoint.localCharacter.localCharacterId,
    request,
    terminal,
  });
  // Durability ends the pre-commit scope even if a later runtime-axis update or
  // transport write fails. Recovery is then driven by the stored receipt.
  adoptNavigationContext(
    connection,
    dependencies,
    creationWizardContext(connection, dependencies, durableCheckpoint),
  );
  dependencies.libraryRevision.commitIncrement();
  advanceProjection(revisions, dependencies.advanceRevisions);
  sendChecked(socket, terminal, dependencies.vocabulary);
  sendCreationWizardDestination(
    socket,
    durableCheckpoint,
    dependencies,
    connection,
    request.commandId,
    'COMMAND_DESTINATION',
  );
}

function replayUnacknowledgedCommands(
  socket: WebSocket,
  commandIds: readonly string[],
  revisions: RevisionVector,
  vocabulary: ProtocolVocabulary,
  commandJournal: CommandJournal,
  dependencies: NavigationDependencies,
): readonly DurableCreationWizardCheckpoint[] {
  const destinations: DurableCreationWizardCheckpoint[] = [];
  for (const [index, commandId] of commandIds.entries()) {
    const known = knownCommandById(commandId, commandJournal, dependencies);
    if (known !== undefined) {
      if (known.terminal.messageType === 'command.result') {
        sendChecked(socket, commandReplay(known.terminal.receipt), vocabulary);
        if (known.durableCharacterId !== undefined) {
          destinations.push(
            loadCreationWizardCheckpoint(
              dependencies.database,
              known.durableCharacterId,
              dependencies.skillStageCatalog,
              dependencies.symbiontCatalog,
            ),
          );
        }
      } else {
        sendChecked(socket, known.terminal, vocabulary);
      }
      continue;
    }
    sendChecked(
      socket,
      commandRefusal(
        commandId,
        {
          code: 'UNRECOGNIZED',
          path: `$.unacknowledgedCommandIds[${String(index)}]`,
          value: commandId,
        },
        revisions,
      ),
      vocabulary,
    );
  }
  return destinations;
}

function handleReconnect(
  socket: WebSocket,
  message: Extract<ClientToHostMessage, { readonly messageType: 'projection.reconnect' }>,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
): void {
  if (message.projectionRole !== 'player') {
    sendProtocolRefusal(socket, dependencies.vocabulary, {
      code: 'UNRECOGNIZED',
      path: '$.projectionRole',
      value: message.projectionRole,
    });
    return;
  }

  const revisions = checkedRevisions(dependencies.readRevisions());
  replayUnacknowledgedCommands(
    socket,
    message.unacknowledgedCommandIds,
    revisions,
    dependencies.vocabulary,
    commandJournal,
    dependencies,
  );

  const projected = projectAppForm(dependencies.catalog, 'player', 'APP-001');
  if (!projected.ok) throw new Error(`APP-001 refused: ${JSON.stringify(projected.refusal)}`);
  sendChecked(
    socket,
    {
      executableWorkflowCommandIds: [],
      messageType: 'projection.snapshot',
      projection: projected.projection,
      projectionRole: 'player',
      protocolVersion: WIRE_PROTOCOL_VERSION,
      requestId: message.requestId,
      revisions,
    },
    dependencies.vocabulary,
  );
}

function loadAcknowledgedRandomDestination(
  dependencies: NavigationDependencies,
): DurableCreationWizardCheckpoint | undefined {
  const device = loadDeviceId(dependencies.database);
  const candidates = listLocalCharacters(dependencies.database)
    .filter(
      (entry) =>
        (entry.lifecycleState === 'DRAFT' ||
          (entry.lifecycleState === 'FINAL' &&
            entry.payloadJson.includes('"finalizationStage"'))) &&
        entry.payloadJson.includes('"randomSymbiontStage"') &&
        characterProfileMatches(dependencies, device, entry.localCharacterId),
    )
    .map((entry) =>
      loadCreationWizardCheckpoint(
        dependencies.database,
        entry.localCharacterId,
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
      ),
    )
    .filter((checkpoint) => checkpoint.randomSymbiontStage !== null);
  if (candidates.length > 1) return undefined;
  return candidates[0];
}

function loadAcknowledgedSkillDestination(
  dependencies: NavigationDependencies,
): DurableCreationWizardCheckpoint | undefined {
  const device = loadDeviceId(dependencies.database);
  const candidates = listLocalCharacters(dependencies.database)
    .filter(
      (entry) =>
        (entry.lifecycleState === 'DRAFT' ||
          (entry.lifecycleState === 'FINAL' &&
            entry.payloadJson.includes('"finalizationStage"'))) &&
        entry.payloadJson.includes('"skillEligibilityStage"') &&
        characterProfileMatches(dependencies, device, entry.localCharacterId),
    )
    .map((entry) =>
      loadCreationWizardCheckpoint(
        dependencies.database,
        entry.localCharacterId,
        dependencies.skillStageCatalog,
        dependencies.symbiontCatalog,
      ),
    )
    .filter(
      (checkpoint) =>
        checkpoint.skillEligibilityStage !== null && checkpoint.randomSymbiontStage === null,
    );
  if (candidates.length > 1) return undefined;
  return candidates[0];
}

function handleArchivedExportReconnect(
  socket: WebSocket,
  message: Extract<ClientToHostV2Message, { readonly messageType: 'session.reconnect' }>,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
): boolean {
  const d = dependencies.archivedCharacterExport;
  if (d === undefined || d.readAuthority() === null) return false;
  const deviceId = loadDeviceId(dependencies.database);
  let head = createArchivedCharacterExportContext(d);
  const executable = message.supportedWorkflowCommandIds.includes('UI-CMD-CHAR-EXPORT')
    ? ['UI-CMD-CHAR-EXPORT' as const]
    : [];
  for (const commandId of message.unacknowledgedCommandIds) {
    const known = readPostSaveCommandById(dependencies.database, commandId, deviceId);
    if (
      known === null ||
      known.head.scope.ownerContext !== 'GM_ARCHIVE_EXPORT' ||
      known.head.scope.scopeId !== head.scope.scopeId
    )
      throw new Error('unacknowledged archive command does not belong to the trusted source');
    const replay = commitArchivedCharacterExport(
      d,
      known.command.request as unknown as PostSaveRequest,
      known.command.receiptId,
    );
    head = replay.head;
    sendChecked(
      socket,
      commandReplay(replay.command.receipt as unknown as CommandReceipt),
      dependencies.vocabulary,
    );
  }
  const projected = projectArchivedCharacterExport(d, head);
  const base = {
    ...projected,
    availableActionKeys: executable.length === 0 ? [] : projected.availableActionKeys,
  };
  const revisions = postSaveRevisions(head);
  sendCheckedV2(
    socket,
    {
      messageType: 'session.reconnect.capabilities',
      protocolVersion: WIRE_PROTOCOL_V2_VERSION,
      reconnectRequestId: message.reconnectRequestId,
      executableWorkflowCommandIds: executable,
      revisions,
    },
    dependencies.vocabulary,
  );
  sendCheckedV2(
    socket,
    projectionSnapshot(message.reconnectRequestId, base, 'gm', revisions, 'RECONNECT'),
    dependencies.vocabulary,
  );
  adoptNavigationContext(connection, dependencies, {
    contextId: allocatedId(
      dependencies.allocateContextId,
      'archive export context',
      UUID_V4_PATTERN,
    ),
    deviceId,
    entityLocalCharacterId: head.scope.entityId,
    entityRevisions: revisions,
    formId: 'APP-010',
    identityDraftScope: null,
    postSaveScopeId: head.scope.scopeId,
  });
  connection.executableWorkflowCommandIds = new Set(executable);
  connection.sessionEstablished = true;
  return true;
}

function handleReconnectV2(
  socket: WebSocket,
  message: Extract<ClientToHostV2Message, { readonly messageType: 'session.reconnect' }>,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
  connection: ConnectionNavigation,
): void {
  const deviceId = loadDeviceId(dependencies.database);
  if (message.deviceId !== deviceId) {
    sendProtocolRefusal(socket, dependencies.vocabulary, {
      code: 'UNRECOGNIZED',
      path: '$.deviceId',
      value: message.deviceId,
    });
    return;
  }
  if (handleArchivedExportReconnect(socket, message, dependencies, connection)) return;

  const warningContext = connection.activeLayer?.dialogContext ?? null;
  if (warningContext !== null) {
    if (characterProfileMatches(dependencies, deviceId, warningContext.characterDraftId))
      advanceCreationWizardProjection(
        dependencies.database,
        warningContext.characterDraftId,
        warningContext.wizardCheckpointId,
        dependencies.skillStageCatalog,
      );
    connection.activeLayer = null;
  }

  const shellRevisions = checkedRevisions(dependencies.readRevisions());
  const postSaveReplays = message.unacknowledgedCommandIds
    .map((id) => readPostSaveCommandById(dependencies.database, id, deviceId))
    .filter((entry) => entry !== null)
    .filter((entry) => postSaveReceiptProfileMatches(dependencies, deviceId, entry));
  if (postSaveReplays.length > 1)
    throw new Error('reconnect has multiple pending post-save commands');
  let postSaveHead =
    postSaveReplays[0]?.head ?? readPostSaveCursor(dependencies.database, deviceId);
  if (
    postSaveHead?.scope.ownerContext === 'PLAYER_LOCAL' &&
    !characterProfileMatches(dependencies, deviceId, postSaveHead.scope.entityId)
  )
    postSaveHead = null;
  if (postSaveHead?.scope.ownerContext === 'GM_ARCHIVE_EXPORT') {
    sendProtocolRefusal(socket, dependencies.vocabulary, {
      code: 'UNRECOGNIZED',
      path: '$.ownerContext',
      value: 'archive authority is unavailable',
    });
    return;
  }
  let postRestoreDestination: DurableCreationWizardCheckpoint | undefined;
  let restoreCursor: ConfirmedNavigationContext['restoredPostSaveCursor'];
  let replayViewCommandId: string | undefined;
  const storedRestore = readPostSaveRestoreCommand(dependencies.database, deviceId);
  if (
    storedRestore !== null &&
    postSaveReplays.length === 0 &&
    postSaveReceiptProfileMatches(dependencies, deviceId, storedRestore)
  )
    postSaveReplays.push(storedRestore);
  for (const entry of postSaveReplays) {
    const receipt = entry.command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
    if (
      receipt.result.stage !== 'LOCAL_CHARACTER_POST_SAVE' ||
      receipt.result.postSaveScopeId !== entry.head.scope.scopeId ||
      receipt.result.sourceEntityId !== entry.head.scope.entityId
    )
      throw new Error('reconnect post-save receipt binding differs');
    if (receipt.result.variant === 'RESTORE') {
      const checkpoint = postSaveDependencies(dependencies).loadCheckpoint(
        receipt.result.targetEntityId,
      );
      const proof = receipt.result.restoredCheckpointOrNull;
      if (
        proof === null ||
        proof.ownerDeviceId !== deviceId ||
        proof.ownerId !== checkpoint.localCharacter.localCharacterId ||
        proof.checkpointId !== checkpoint.checkpoint.checkpointId ||
        proof.checkpointRevision !== checkpoint.checkpoint.checkpointRevision ||
        proof.checkpointSha256 !== checkpoint.checkpoint.snapshotSha256 ||
        proof.resumeFormId !== creationPresentationFormId(checkpoint) ||
        !isDeepStrictEqual(
          proof.layerFormIds,
          checkpoint.symbiontPresentationStage?.formId === 'CHR-031' ? ['CHR-031'] : [],
        ) ||
        !isDeepStrictEqual(
          receipt.result.targetRevisions,
          currentCreationWizardRevisions(checkpoint),
        )
      )
        throw new Error('reconnect restore proof differs');
      postRestoreDestination = checkpoint;
      restoreCursor = {
        scopeId: entry.head.scope.scopeId,
        commandId: entry.command.commandId,
        formId: receipt.result.nextFormId,
      };
      postSaveHead = null;
    } else {
      validatePostSaveSource(postSaveDependencies(dependencies), entry.head);
      if (entry.head.scope.entityKind === 'LOCAL_FINAL') {
        postSaveHead = postSaveReceiptView(entry.head, receipt);
        replayViewCommandId = entry.command.commandId;
      }
    }
    if (message.unacknowledgedCommandIds.includes(entry.command.commandId))
      sendChecked(socket, commandReplay(receipt), dependencies.vocabulary);
  }
  const replayDestinations = replayUnacknowledgedCommands(
    socket,
    message.unacknowledgedCommandIds.filter(
      (id) => !postSaveReplays.some((entry) => entry.command.commandId === id),
    ),
    shellRevisions,
    dependencies.vocabulary,
    commandJournal,
    dependencies,
  );
  const executableWorkflowCommandIds = [
    ...new Set(
      message.supportedWorkflowCommandIds.filter(
        (commandId): commandId is WorkflowCommandId =>
          commandId !== 'UI-CMD-CAMPAIGN-CREATE' &&
          (NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS as readonly string[]).includes(commandId) &&
          dependencies.vocabulary.isWorkflowCommandId(commandId),
      ),
    ),
  ];
  const executableSet = new Set(executableWorkflowCommandIds);
  const creationCapabilities = creationWizardCapabilities(executableSet);
  const savedContext = dependencies.identitySessions.get(deviceId);
  const restored =
    savedContext !== undefined && navigationContextProfileMatches(dependencies, savedContext)
      ? savedContext
      : undefined;
  let replayDestination: DurableCreationWizardCheckpoint | undefined = postRestoreDestination;
  for (const destination of replayDestinations) {
    if (
      replayDestination !== undefined &&
      replayDestination.localCharacter.localCharacterId !==
        destination.localCharacter.localCharacterId
    ) {
      throw new Error('reconnect contains multiple durable character wizard destinations');
    }
    if (
      replayDestination === undefined ||
      destination.checkpoint.checkpointRevision > replayDestination.checkpoint.checkpointRevision
    ) {
      replayDestination = destination;
    }
  }
  const acknowledgedRandomDestination =
    replayDestination === undefined && restored === undefined && postSaveHead === null
      ? loadAcknowledgedRandomDestination(dependencies)
      : undefined;
  const acknowledgedSkillDestination =
    replayDestination === undefined &&
    restored === undefined &&
    postSaveHead === null &&
    acknowledgedRandomDestination === undefined
      ? loadAcknowledgedSkillDestination(dependencies)
      : undefined;
  const selectedFinal =
    replayDestination?.localCharacter.lifecycleState === 'FINAL'
      ? replayDestination
      : acknowledgedRandomDestination?.localCharacter.lifecycleState === 'FINAL'
        ? acknowledgedRandomDestination
        : acknowledgedSkillDestination?.localCharacter.lifecycleState === 'FINAL'
          ? acknowledgedSkillDestination
          : restored?.entityLocalCharacterId != null &&
              restored.postSaveScopeId === undefined &&
              readLocalCharacter(dependencies.database, restored.entityLocalCharacterId)
                .lifecycleState === 'FINAL'
            ? postSaveDependencies(dependencies).loadCheckpoint(restored.entityLocalCharacterId)
            : undefined;
  if (postSaveHead === null && selectedFinal !== undefined) {
    const d = postSaveDependencies(dependencies);
    postSaveHead = openPlayerPostSave(
      d,
      selectedFinal.localCharacter.localCharacterId,
      'CHR-040',
      'CHR-040',
      selectedFinal.receipt.commandId,
    );
    if (postSaveHead.presentation['formId'] !== 'CHR-040')
      postSaveHead = navigateLocalPostSave(d, postSaveHead, 'CHR-040');
  }
  let base: PresentedBaseForm;
  let nextContext: ConfirmedNavigationContext;
  let projectionRole: 'player' | null;
  let revisions: RevisionVector;
  if (postSaveHead !== null) {
    base = projectLocalPostSave(
      postSaveDependencies(dependencies),
      postSaveHead,
      executableSet,
      replayViewCommandId !== undefined,
    );
    const current = {
      contextId:
        restored?.contextId ??
        allocatedId(dependencies.allocateContextId, 'post-save player context', UUID_V4_PATTERN),
      deviceId,
      entityLocalCharacterId: postSaveHead.scope.entityId,
      entityRevisions: postSaveRevisions(postSaveHead),
      formId: base.formId as ConfirmedNavigationContext['formId'],
      identityDraftScope: null,
      postSaveScopeId: postSaveHead.scope.scopeId,
      postSaveReplayCommandId: replayViewCommandId,
    };
    nextContext = current;
    projectionRole = 'player';
    revisions = postSaveRevisions(postSaveHead);
  } else if (replayDestination !== undefined) {
    base = creationWizardBase(
      replayDestination,
      creationCapabilities,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
    );
    nextContext = {
      ...creationWizardContext(connection, dependencies, replayDestination),
      ...(restoreCursor === undefined ? {} : { restoredPostSaveCursor: restoreCursor }),
    };
    projectionRole = 'player';
    revisions = currentCreationWizardRevisions(replayDestination);
  } else if (acknowledgedRandomDestination !== undefined) {
    base = creationWizardBase(
      acknowledgedRandomDestination,
      creationCapabilities,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
    );
    nextContext = creationWizardContext(connection, dependencies, acknowledgedRandomDestination);
    projectionRole = 'player';
    revisions = currentCreationWizardRevisions(acknowledgedRandomDestination);
  } else if (acknowledgedSkillDestination !== undefined) {
    base = creationWizardBase(
      acknowledgedSkillDestination,
      creationCapabilities,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
    );
    nextContext = creationWizardContext(connection, dependencies, acknowledgedSkillDestination);
    projectionRole = 'player';
    revisions = currentCreationWizardRevisions(acknowledgedSkillDestination);
  } else if (
    restored?.entityLocalCharacterId !== null &&
    restored?.entityLocalCharacterId !== undefined &&
    (restored.formId === CHR_010_FORM_ID ||
      restored.formId === CHR_016_FORM_ID ||
      restored.formId === CHR_036_FORM_ID ||
      restored.formId === CHR_002_FORM_ID ||
      restored.formId === CHR_003_FORM_ID ||
      restored.formId === CHR_004_FORM_ID ||
      restored.formId === CHR_005_FORM_ID ||
      restored.formId === CHR_006_FORM_ID ||
      restored.formId === CHR_007_FORM_ID ||
      restored.formId === CHR_008_FORM_ID ||
      restored.formId === CHR_009_FORM_ID ||
      restored.formId === CHR_011_FORM_ID ||
      restored.formId === CHR_012_FORM_ID ||
      restored.formId === CHR_013_FORM_ID ||
      restored.formId === CHR_014_FORM_ID ||
      restored.formId === CHR_015_FORM_ID ||
      restored.formId === CHR_017_FORM_ID ||
      restored.formId === CHR_019_FORM_ID ||
      restored.formId === CHR_020_FORM_ID ||
      restored.formId === CHR_021_FORM_ID ||
      restored.formId === 'CHR-022' ||
      restored.formId === 'CHR-025' ||
      restored.formId === 'CHR-032' ||
      restored.formId === 'CHR-037' ||
      restored.formId === 'CHR-038' ||
      restored.formId === 'CHR-023' ||
      restored.formId === 'CHR-024' ||
      restored.formId === CHR_041_FORM_ID ||
      restored.formId === CHR_042_FORM_ID)
  ) {
    const checkpoint = loadCreationWizardCheckpoint(
      dependencies.database,
      restored.entityLocalCharacterId,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
    );
    base = creationWizardBase(
      checkpoint,
      creationCapabilities,
      dependencies.skillStageCatalog,
      dependencies.symbiontCatalog,
      dependencies.symbiontMediaCatalog,
      dependencies.creationDecisionConsequenceCatalog,
      dependencies.creationSkillCatalog,
      dependencies.armorBundleCatalog,
      dependencies.startingWeaponCatalog,
      restored.formId === CHR_015_FORM_ID ? CHR_015_FORM_ID : undefined,
    );
    nextContext = creationWizardContext(
      connection,
      dependencies,
      checkpoint,
      restored.formId === CHR_015_FORM_ID ? CHR_015_FORM_ID : undefined,
    );
    projectionRole = 'player';
    revisions = currentCreationWizardRevisions(checkpoint);
  } else if (restored !== undefined && restored.identityDraftScope !== null) {
    const draft = dependencies.identityDraft.readScope(restored.identityDraftScope);
    if (draft === null) throw new Error('identity session points to an unavailable runtime draft');
    base = identityDraftBase(
      restored.identityDraftScope,
      draft.draftRevision,
      draft.values,
      executableSet.has(IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID),
    );
    nextContext = restored;
    projectionRole = 'player';
    revisions = shellRevisions;
  } else {
    base = {
      availableActionKeys: APP_001_ACTION_KEYS.filter(
        (key) => key !== 'APP-001::CTA::002' || connection.campaign.trusted(),
      ),
      formId: 'APP-001',
      formType: 'screen',
      roleFilteredPayload: projectApp001Bootstrap(dependencies.catalog),
      routeBindings: [],
      routeTemplate: '/',
    };
    nextContext = {
      contextId: null,
      deviceId,
      entityLocalCharacterId: null,
      entityRevisions: null,
      formId: 'APP-001',
      identityDraftScope: null,
    };
    projectionRole = null;
    revisions = shellRevisions;
  }
  const restoredProfileCheckpoint =
    nextContext.entityLocalCharacterId !== null && base.formId === 'CHR-023'
      ? loadCreationWizardCheckpoint(
          dependencies.database,
          nextContext.entityLocalCharacterId,
          dependencies.skillStageCatalog,
          dependencies.symbiontCatalog,
        )
      : undefined;
  const restoredProfileLayer =
    restoredProfileCheckpoint?.symbiontPresentationStage?.formId === 'CHR-031'
      ? projectChr031(restoredProfileCheckpoint)
      : undefined;
  const capabilities = {
    executableWorkflowCommandIds,
    messageType: 'session.reconnect.capabilities',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    reconnectRequestId: message.reconnectRequestId,
    revisions,
  } as const satisfies HostToClientV2Message;
  const snapshot = {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: {
        correlationId: message.reconnectRequestId,
        reason: 'RECONNECT',
      },
      base,
      layers: restoredProfileLayer === undefined ? [] : [restoredProfileLayer],
    },
    projectionRole,
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions,
  } as const satisfies HostToClientV2Message;

  sendCheckedV2(socket, capabilities, dependencies.vocabulary);
  sendCheckedV2(socket, snapshot, dependencies.vocabulary);
  adoptNavigationContext(connection, dependencies, nextContext);
  connection.activeLayer =
    restoredProfileLayer === undefined
      ? null
      : { dialogContext: null, presented: restoredProfileLayer };
  connection.executableWorkflowCommandIds = executableSet;
  connection.sessionEstablished = true;
}

function handleClientMessage(
  socket: WebSocket,
  message: ClientToHostMessage,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
  connection: ConnectionNavigation,
): void {
  switch (message.messageType) {
    case 'projection.reconnect':
      handleReconnect(socket, message, dependencies, commandJournal);
      return;
    case 'command.request':
      handleCommandRequest(socket, message, connection, dependencies, commandJournal);
      return;
    case 'read.request':
      sendChecked(
        socket,
        {
          messageType: 'read.refusal',
          protocolVersion: WIRE_PROTOCOL_VERSION,
          refusal: {
            code: 'UNRECOGNIZED',
            path: '$.transition',
            value: { ...message.transition },
          },
          requestId: message.requestId,
          revisions: currentNavigationRevisions(connection, dependencies),
        },
        dependencies.vocabulary,
      );
      return;
    case 'protocol.refusal':
      socket.close(1002, 'peer refused wire v1 frame');
      return;
  }
}

function handleClientMessageV2(
  socket: WebSocket,
  message: ClientToHostV2Message,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
  connection: ConnectionNavigation,
): void {
  switch (message.messageType) {
    case 'session.reconnect':
      handleReconnectV2(socket, message, dependencies, commandJournal, connection);
      return;
    case 'navigation.form-action':
      handleFormAction(socket, message, connection, dependencies);
      return;
    case 'navigation.addressable-route':
      handleAddressableRoute(socket, message, connection, dependencies);
      return;
  }
}

function handleClientMessageV3(
  socket: WebSocket,
  message: Extract<ClientToHostV3Message, { messageType: 'character.identity-draft.replace' }>,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
): void {
  handleIdentityDraftReplace(socket, message, connection, dependencies);
}

function messageProtocolVersion(source: string): unknown {
  try {
    const parsed: unknown = JSON.parse(source);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return (parsed as Readonly<Record<string, unknown>>)['protocolVersion'];
    }
  } catch {
    // The v1 codec below owns the canonical malformed-JSON diagnostic.
  }
  return undefined;
}

export function confirmedHostedContext(
  database: HostServerConfig['database'],
  connection: {
    readonly gmLocalContextId: string | null;
    readonly networkScopeId: string | null;
    readonly ordinaryParticipant: boolean;
  },
): boolean {
  const { gmLocalContextId, networkScopeId, ordinaryParticipant } = connection;
  if (gmLocalContextId === null || networkScopeId !== null || ordinaryParticipant) return false;
  try {
    const owner = loadDeviceId(database);
    if (readActiveLocalGmContext(database, owner)?.gmLocalContextId !== gmLocalContextId)
      return false;
    const cursor = readCampaignCreationCursor(database, gmLocalContextId);
    if (
      cursor.ownerDeviceId !== owner ||
      (cursor.kind !== 'CAMPAIGN' && cursor.kind !== 'QUEUE' && cursor.kind !== 'ADMISSION')
    )
      return false;
    // A resumed socket must prove that its own GM context created this campaign.
    readCampaignCreationOrigin(database, gmLocalContextId, cursor.targetId, (binding) => {
      validateMasterSecretVerifier(binding.verifier);
    });
    return true;
  } catch {
    return false;
  }
}

function isCampaignLaunch(message: LocalNetworkClientMessage) {
  return (
    message.messageType === 'navigation.form-action' &&
    message.sourceFormId === 'APP-001' &&
    message.actionKey === 'APP-001::CTA::002'
  );
}

/** A completed visit can reopen its menu and draft, never the GM network handlers.
 * The neutral home carries its return address only in this socket's shell context. */
export function finishedGmRoute(
  database: HostServerConfig['database'],
  message: LocalNetworkClientMessage,
  connection: {
    readonly trusted: boolean;
    readonly gmLocalContextId: string | null;
    readonly networkScopeId: string | null;
    readonly networkContextId: string | null;
    readonly ordinaryParticipant: boolean;
    readonly current: Pick<
      ConfirmedNavigationContext,
      'formId' | 'contextId' | 'finishedGmLocalContextId'
    > | null;
  },
): string | null {
  const { current, networkScopeId, networkContextId, ordinaryParticipant } = connection;
  if (
    !connection.trusted ||
    networkScopeId !== null ||
    networkContextId !== null ||
    ordinaryParticipant
  )
    return null;
  let id = connection.gmLocalContextId;
  if (current !== null) {
    if (
      id !== null ||
      current.formId !== 'APP-001' ||
      current.contextId !== null ||
      !isCampaignLaunch(message)
    )
      return null;
    id = current.finishedGmLocalContextId ?? null;
  } else if (message.messageType === 'campaign.local-context.resume') {
    if (id !== null && id !== message.gmLocalContextId) return null;
    id = message.gmLocalContextId;
  }
  if (id === null) return null;
  try {
    return hasFinishedGmVisit(database, loadDeviceId(database), id) ? id : null;
  } catch {
    return null;
  }
}

async function handleImportSource(
  socket: WebSocket,
  message: LocalNetworkClientMessage,
  connection: ConnectionNavigation,
  dependencies: NavigationDependencies,
): Promise<boolean> {
  if (
    message.messageType !== 'network.import-source.read' &&
    !(
      message.messageType === 'command.request' &&
      message.commandKind === 'workflow-command' &&
      message.workflowCommandId === 'UI-CMD-IMPORT-SOURCE-PROVE'
    )
  )
    return false;
  const { vocabulary } = dependencies;
  const local = postSaveDependencies(dependencies);
  const current = connection.current;
  const gm = connection.campaign.gmLocalContextId !== null;
  let visit: ReturnType<typeof dependencies.campaignCreation.activeArchiveSource> | undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  socket.once('close', abort);
  const active = () => {
    requireSource(
      connection.sessionEstablished &&
        currentDelivery(socket) &&
        socket.readyState === socket.OPEN &&
        connection.network.transportClosed?.() === false &&
        connection.network.networkScopeId === null &&
        connection.activeLayer === null &&
        !controller.signal.aborted,
    );
    if (gm) {
      requireSource(
        dependencies.candidate === undefined &&
          connection.current === null &&
          connection.campaign.archiveAllowed?.(),
      );
      const selected = dependencies.campaignCreation.activeArchiveSource(connection.campaign);
      // Reopening the same copy is a different visit even when its durable scope is identical.
      requireSource(!visit || visit === selected);
      if (!visit) projectArchivedCharacterExport(selected.dependencies, selected.head);
      visit = selected;
      return selected.head;
    }
    requireSource(
      current &&
        connection.current === current &&
        connection.network.trusted() &&
        current.formId === 'APP-010' &&
        current.postSaveScopeId !== undefined &&
        current.entityLocalCharacterId !== null &&
        connection.campaign.gmLocalContextId === null &&
        !dependencies.network.ordinaryLocked(connection.network) &&
        connection.executableWorkflowCommandIds.has('UI-CMD-IMPORT-SOURCE-PROVE') &&
        confirmedPlayerContext(current, dependencies) &&
        characterVisibleToOwner(dependencies, current.deviceId, current.entityLocalCharacterId) &&
        (dependencies.candidate === undefined || dependencies.candidate.stillActive()),
    );
    const head = loadPlayerPostSave(local, current.postSaveScopeId);
    requireSource(
      head.scope.entityKind === 'LOCAL_FINAL' &&
        head.scope.entityId === current.entityLocalCharacterId &&
        head.scope.ownerContext === 'PLAYER_LOCAL' &&
        head.presentation['formId'] === 'APP-010',
    );
    return head;
  };
  let consentPersisted = false;
  const peer = () => ({
    local,
    active,
    consentPersisted: () => {
      consentPersisted = true;
    },
    ...(visit ? { archive: visit.dependencies } : {}),
    config: dependencies.networkConfig,
    targetLocalOwnerId: dependencies.candidate?.targetLocalOwnerId ?? null,
    signal: controller.signal,
  });
  try {
    const head = active();
    if (!gm) requireSource(validatePostSaveSource(local, head));
    const options = peer();
    if (message.messageType === 'network.import-source.read') {
      const view = await readImportSource(
        options,
        message.postSaveScopeId,
        message.expectedRevisions,
        message.selection,
      );
      active();
      if (visit) projectArchivedCharacterExport(visit.dependencies, visit.head);
      sendCheckedV3(
        socket,
        {
          messageType: 'network.import-source.result',
          protocolVersion: 3,
          requestId: message.requestId,
          postSaveScopeId: message.postSaveScopeId,
          view,
        },
        vocabulary,
      );
    } else {
      const response = await sendImportSource(options, message);
      active();
      if (visit) projectArchivedCharacterExport(visit.dependencies, visit.head);
      sendChecked(
        socket,
        response.replayed ? commandReplay(response.receipt) : commandResult(response.receipt),
        vocabulary,
      );
    }
  } catch {
    if (!currentDelivery(socket) || socket.readyState !== socket.OPEN || controller.signal.aborted)
      return true;
    if (message.messageType === 'network.import-source.read') {
      sendCheckedV3(
        socket,
        {
          messageType: 'network.import-source.result',
          protocolVersion: 3,
          requestId: message.requestId,
          postSaveScopeId: message.postSaveScopeId,
          view: null,
        },
        vocabulary,
      );
    } else {
      // An interrupted COMMIT may already have reached the other installation. A negative
      // receipt would be false. The author can resume the same proof from the durable outbox.
      if (
        (consentPersisted || pendingImportSourceRequest(peer(), message)) &&
        typeof message.payload['postSaveScopeId'] === 'string'
      )
        sendCheckedV3(
          socket,
          {
            messageType: 'network.import-source.result',
            protocolVersion: 3,
            requestId: message.commandId,
            postSaveScopeId: message.payload['postSaveScopeId'],
            view: null,
          },
          vocabulary,
        );
      else
        sendChecked(
          socket,
          commandRefusal(
            message.commandId,
            { code: 'GUARD_REJECTED' },
            currentNavigationRevisions(connection, dependencies),
          ),
          vocabulary,
        );
    }
  } finally {
    socket.off('close', abort);
  }
  return true;
}

async function handleFrame(
  socket: WebSocket,
  data: RawData,
  isBinary: boolean,
  dependencies: NavigationDependencies,
  commandJournal: CommandJournal,
  connection: ConnectionNavigation,
): Promise<void> {
  if (isBinary) {
    sendProtocolRefusal(socket, dependencies.vocabulary, {
      actualType: 'object',
      code: 'INVALID_SHAPE',
      expected: 'text application frame',
      path: '$',
    });
    return;
  }
  const source = rawDataText(data);
  const routed = async (message: LocalNetworkClientMessage) => {
    const binding = seatSockets.get(socket);
    if (binding) {
      if ('supportedWorkflowCommandIds' in message)
        binding.rememberSupported(message.supportedWorkflowCommandIds);
      if (await binding.runtime.handle(binding.client, message)) return true;
      const authority = binding.runtime.authority(binding.client);
      if (!currentDelivery(socket)) return true;
      if (
        (authority.role === 'GM' || authority.role === 'LEGACY') &&
        connection.campaign.gmLocalContextId !== null &&
        (message.messageType === 'network.import-source.read' ||
          (message.messageType === 'command.request' &&
            message.commandKind === 'workflow-command' &&
            message.workflowCommandId === 'UI-CMD-IMPORT-SOURCE-PROVE'))
      )
        return dependencies.gmScheduler.wire(connection.campaign, () =>
          handleImportSource(socket, message, connection, dependencies),
        );
      if (
        (authority.role === 'LEGACY' ||
          (authority.role === 'CANDIDATE' && authority.networkScopeIdOrNull === null)) &&
        (await handleImportSource(socket, message, connection, dependencies))
      )
        return true;
      if (authority.role === 'CANDIDATE' && authority.networkScopeIdOrNull === null) {
        if (
          (message.messageType === 'navigation.form-action' &&
            (message.sourceFormId.startsWith('CHR-') ||
              ((message.sourceFormId === 'APP-009' || message.sourceFormId === 'APP-010') &&
                connection.current?.formId === message.sourceFormId &&
                connection.current.postSaveScopeId !== undefined) ||
              (message.sourceFormId === 'APP-004' &&
                message.actionKey === APP_004_CREATE_CHARACTER_ACTION_KEY))) ||
          message.messageType === 'navigation.addressable-route' ||
          message.messageType === 'character.identity-draft.replace' ||
          message.messageType === 'command.request'
        )
          return false;
      } else if (authority.role === 'PLAYER' || authority.role === 'CANDIDATE') {
        if (await handleNetworkMessage(socket, message, dependencies, connection)) return true;
      } else if (authority.role === 'GM') {
        if (
          (await handleGmNetworkMessage(socket, message, dependencies, connection)) ||
          (await handleCampaignMessage(socket, message, dependencies, connection))
        )
          return true;
      }
      if (authority.role !== 'LEGACY') {
        sendProtocolRefusal(socket, dependencies.vocabulary, {
          code: 'UNRECOGNIZED',
          path: '$.hostSeatContext',
          value: null,
        });
        return true;
      }
    }
    if (dependencies.network.ordinaryLocked(connection.network)) {
      const gmLocalContextId =
        connection.campaign.gmLocalContextId ??
        (message.messageType === 'campaign.local-context.resume' ? message.gmLocalContextId : null);
      const participation = {
        networkScopeId: connection.network.networkScopeId,
        ordinaryParticipant: dependencies.network.ordinaryParticipant(connection.network),
      };
      if (confirmedHostedContext(dependencies.database, { gmLocalContextId, ...participation })) {
        if (
          (await handleGmNetworkMessage(socket, message, dependencies, connection)) ||
          (await handleCampaignMessage(socket, message, dependencies, connection))
        )
          return true;
      } else {
        const finished = finishedGmRoute(dependencies.database, message, {
          ...participation,
          gmLocalContextId: connection.campaign.gmLocalContextId,
          trusted:
            connection.campaign.trusted() &&
            !ordinaryOnlySockets.has(socket) &&
            connection.network.zeroSeatReturn === undefined,
          networkContextId: connection.network.contextId,
          current: connection.current,
        });
        if (
          finished !== null &&
          (await handleCampaignMessage(socket, message, dependencies, connection, finished))
        )
          return true;
      }
      return handleNetworkMessage(socket, message, dependencies, connection);
    }
    return (
      (await handleGmNetworkMessage(socket, message, dependencies, connection)) ||
      (await handleCampaignMessage(socket, message, dependencies, connection)) ||
      (await handleNetworkMessage(socket, message, dependencies, connection))
    );
  };
  if (messageProtocolVersion(source) === WIRE_PROTOCOL_V3_VERSION) {
    const decoded = decodeClientMessageV3(source, dependencies.vocabulary);
    if (!decoded.ok) {
      sendProtocolRefusal(socket, dependencies.vocabulary, decoded.refusal);
      return;
    }
    if (await routed(decoded.value)) return;
    if (decoded.value.messageType !== 'character.identity-draft.replace')
      throw new Error('Unhandled campaign protocol');
    handleClientMessageV3(socket, decoded.value, dependencies, connection);
    return;
  }
  if (messageProtocolVersion(source) === WIRE_PROTOCOL_V2_VERSION) {
    const decoded = decodeClientMessageV2(source, dependencies.vocabulary);
    if (!decoded.ok) {
      sendProtocolRefusal(socket, dependencies.vocabulary, decoded.refusal);
      return;
    }
    if (await routed(decoded.value)) return;
    handleClientMessageV2(socket, decoded.value, dependencies, commandJournal, connection);
    return;
  }
  const decoded = decodeClientMessage(source, dependencies.vocabulary);
  if (!decoded.ok) {
    sendProtocolRefusal(socket, dependencies.vocabulary, decoded.refusal);
    return;
  }
  if (await routed(decoded.value)) return;
  handleClientMessage(socket, decoded.value, dependencies, commandJournal, connection);
}

async function handleGmNetworkMessage(
  socket: WebSocket,
  message: ClientToHostMessage | ClientToHostV2Message | ClientToHostV3Message,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
): Promise<boolean> {
  if (
    dependencies.campaignCreation.isBrowsing(connection.campaign) ||
    (message.messageType === 'navigation.form-action' &&
      /^(?:browse|browse-menu|export-copy|return-copy)\//u.test(message.navigationRequestId))
  )
    return false;
  return dependencies.gmNetwork.handle(
    message,
    connection.campaign,
    bindDelivery((result: CampaignHostMessage) => {
      if (result.protocolVersion === 3) sendCheckedV3(socket, result, dependencies.vocabulary);
      else if (result.protocolVersion === 2) sendCheckedV2(socket, result, dependencies.vocabulary);
      else sendChecked(socket, result, dependencies.vocabulary);
    }),
  );
}

async function handleNetworkMessage(
  socket: WebSocket,
  message: ClientToHostMessage | ClientToHostV2Message | ClientToHostV3Message,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
): Promise<boolean> {
  if (
    connection.network.networkScopeId === null &&
    !dependencies.network.ordinaryLocked(connection.network)
  )
    connection.network.executableWorkflowCommandIds = [...connection.executableWorkflowCommandIds];
  const player = (): ConfirmedPlayerContext => ({
    contextId: allocatedId(
      dependencies.allocateContextId,
      'network return player context',
      UUID_V4_PATTERN,
    ),
    deviceId: loadDeviceId(dependencies.database),
    entityLocalCharacterId: null,
    entityRevisions: null,
    formId: 'APP-002',
    identityDraftScope: null,
  });
  const handled = await dependencies.network.handle(
    message,
    connection.network,
    {
      get formId() {
        return connection.current?.formId ?? null;
      },
      get contextId() {
        return connection.current?.contextId ?? null;
      },
      get deviceId() {
        const current = connection.current;
        return current !== null && confirmedPlayerContext(current, dependencies)
          ? current.deviceId
          : null;
      },
      get revisions() {
        return currentNavigationRevisions(connection, dependencies);
      },
      get sourceFinalIdOrNull() {
        const current = connection.current;
        if (
          current?.formId !== 'CHR-040' ||
          current.postSaveReplayCommandId !== undefined ||
          !confirmedPlayerContext(current, dependencies)
        )
          return null;
        validatePostSaveSource(
          postSaveDependencies(dependencies),
          postSavePresentationHead(current, dependencies),
        );
        return current.entityLocalCharacterId;
      },
      get lastNetworkExitNavigationIdOrNull() {
        const assignment = connection.networkExitAssignment;
        return assignment !== null &&
          connection.current === assignment.context &&
          isDeepStrictEqual(
            currentNavigationRevisions(connection, dependencies),
            assignment.revisions,
          )
          ? assignment.navigationRequestId
          : null;
      },
      enterNetwork: () => {
        connection.networkExitAssignment = null;
        connection.current = null;
        connection.activeLayer = null;
        connection.campaign.gmLocalContextId = null;
        connection.campaign.executableCreate = false;
        connection.sessionEstablished = true;
      },
      exitToPlayer: (navigationId) => {
        connection.executableWorkflowCommandIds = new Set(
          connection.network.executableWorkflowCommandIds.filter((id): id is WorkflowCommandId =>
            dependencies.vocabulary.isWorkflowCommandId(id),
          ),
        );
        const navigation = app002Navigation(
          { navigationRequestId: navigationId },
          player(),
          checkedRevisions(dependencies.readRevisions()),
          dependencies,
          connection.executableWorkflowCommandIds,
        );
        adoptNavigationContext(connection, dependencies, navigation.nextContext);
        connection.networkExitAssignment = {
          navigationRequestId: navigationId,
          context: navigation.nextContext,
          revisions: navigation.snapshot.revisions,
        };
        return navigation.snapshot;
      },
      returnToFinal: (sourceUuid, navigationId) => {
        connection.executableWorkflowCommandIds = new Set(
          connection.network.executableWorkflowCommandIds.filter((id): id is WorkflowCommandId =>
            dependencies.vocabulary.isWorkflowCommandId(id),
          ),
        );
        const head = openPlayerPostSave(
          postSaveDependencies(dependencies),
          sourceUuid,
          'CHR-040',
          'CHR-040',
          navigationId,
        );
        const navigation = postSaveNavigation(
          head,
          player(),
          connection,
          dependencies,
          navigationId,
          'FORM_ACTION',
        );
        adoptNavigationContext(connection, dependencies, navigation.nextContext);
        connection.networkExitAssignment = {
          navigationRequestId: navigationId,
          context: navigation.nextContext,
          revisions: navigation.snapshot.revisions,
        };
        return navigation.snapshot;
      },
    },
    bindDelivery((result: LocalNetworkHostMessage) => {
      if (!currentDelivery(socket)) return;
      if (dependencies.network.ordinaryLocked(connection.network)) ordinaryOnlySockets.add(socket);
      if (result.protocolVersion === 3)
        sendCheckedV3(socket, result, dependencies.vocabulary, true);
      else if (result.protocolVersion === 2)
        sendCheckedV2(socket, result, dependencies.vocabulary, true);
      else sendChecked(socket, result, dependencies.vocabulary, true);
    }),
  );
  if (handled) {
    connection.executableWorkflowCommandIds = new Set(
      connection.network.executableWorkflowCommandIds.filter((id): id is WorkflowCommandId =>
        dependencies.vocabulary.isWorkflowCommandId(id),
      ),
    );
    connection.sessionEstablished = true;
  }
  return handled;
}

async function handleCampaignMessage(
  socket: WebSocket,
  message: ClientToHostMessage | ClientToHostV2Message | ClientToHostV3Message,
  dependencies: NavigationDependencies,
  connection: ConnectionNavigation,
  finishedGmLocalContextId: string | null = null,
): Promise<boolean> {
  const launch = isCampaignLaunch(message);
  // A native network screen has no connection.current. Reject an attempted
  // role change before shell.enter() clears its network identity (ADR 0064).
  if (
    message.messageType === 'campaign.local-context.resume' &&
    ((connection.sessionEstablished && connection.campaign.gmLocalContextId === null) ||
      connection.network.networkScopeId !== null ||
      connection.network.contextId !== null ||
      connection.network.zeroSeatReturn !== undefined ||
      ordinaryOnlySockets.has(socket) ||
      dependencies.network.ordinaryParticipant(connection.network))
  ) {
    sendProtocolRefusal(socket, dependencies.vocabulary, {
      code: 'UNRECOGNIZED',
      path: '$.campaignContext',
      value: null,
    });
    return true;
  }
  const command =
    message.messageType === 'command.request' &&
    message.commandKind === 'workflow-command' &&
    message.workflowCommandId === 'UI-CMD-CAMPAIGN-CREATE';
  if (
    connection.campaign.gmLocalContextId === null &&
    !message.messageType.startsWith('campaign.') &&
    !launch &&
    !command
  )
    return false;
  const seat = seatSockets.get(socket);
  const grant = seat?.runtime.authority(seat.client);
  const released = grant?.role === 'GM' && grant.released;
  const shellBase = (): PresentedBaseForm => ({
    availableActionKeys: APP_001_ACTION_KEYS.filter((key) =>
      released || finishedGmLocalContextId !== null
        ? key === 'APP-001::CTA::002'
        : key !== 'APP-001::CTA::002' || connection.campaign.trusted(),
    ),
    formId: 'APP-001',
    formType: 'screen',
    routeTemplate: '/',
    routeBindings: [],
    roleFilteredPayload: projectApp001Bootstrap(dependencies.catalog),
  });
  let createdEpoch: number | null = null;
  const handled = await dependencies.campaignCreation.handle(
    message,
    connection.campaign,
    {
      get formId() {
        return connection.current?.formId ?? null;
      },
      get revisions() {
        return checkedRevisions(dependencies.readRevisions());
      },
      get ready() {
        return connection.sessionEstablished && dependencies.catalog.app001.bootState === 'READY';
      },
      advance: () =>
        advanceProjection(
          checkedRevisions(dependencies.readRevisions()),
          dependencies.advanceRevisions,
        ),
      base: shellBase,
      enter: () => {
        connection.networkExitAssignment = null;
        connection.network.networkScopeId = null;
        connection.network.contextId = null;
        connection.current = null;
        connection.activeLayer = null;
        connection.sessionEstablished = true;
        connection.executableWorkflowCommandIds = new Set();
      },
      exit: () => {
        connection.current = {
          ...(finishedGmLocalContextId === null ? {} : { finishedGmLocalContextId }),
          contextId: null,
          deviceId: loadDeviceId(dependencies.database),
          entityLocalCharacterId: null,
          entityRevisions: null,
          formId: 'APP-001',
          identityDraftScope: null,
        };
        connection.activeLayer = null;
        connection.executableWorkflowCommandIds = new Set();
      },
    },
    (result: CampaignHostMessage) => {
      if (
        seat &&
        released &&
        command &&
        result.messageType === 'command.result' &&
        result.receipt.commandId === message.commandId &&
        currentDelivery(socket)
      )
        createdEpoch = seat.runtime.acceptCreatedCampaign(seat.client, result.receipt);
      const publish = () => {
        if (result.protocolVersion === 3) sendCheckedV3(socket, result, dependencies.vocabulary);
        else if (result.protocolVersion === 2)
          sendCheckedV2(socket, result, dependencies.vocabulary);
        else sendChecked(socket, result, dependencies.vocabulary);
      };
      // Only the issuer crosses the revocation of the previous campaign.
      if (createdEpoch !== null) deliveryEpoch.run(createdEpoch, publish);
      else publish();
    },
  );
  if (handled && dependencies.campaignCreation.isBrowsing(connection.campaign)) {
    // A sibling can advance the shared cursor to a different campaign. An offline
    // reader must never subscribe to its live queue or publish a refresh there.
    dependencies.gmNetwork.unwatch(connection.campaign);
    return true;
  }
  if (handled && released && seat) {
    if (createdEpoch === seat.runtime.deliveryEpoch()) seat.client.watchGm?.();
    else dependencies.gmNetwork.unwatch(connection.campaign);
    return true;
  }
  if (handled) {
    const onGmNotice = bindDelivery((result: CampaignHostMessage) => {
      if (result.protocolVersion === 3) sendCheckedV3(socket, result, dependencies.vocabulary);
      else if (result.protocolVersion === 2) sendCheckedV2(socket, result, dependencies.vocabulary);
      else sendChecked(socket, result, dependencies.vocabulary);
    });
    dependencies.gmNetwork.watch(connection.campaign, onGmNotice);
  }
  return handled;
}

function rawDataText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  throw new TypeError('ws text frame has an unsupported RawData representation');
}

function notFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

function errorDiagnostic(error: unknown): string {
  if (error instanceof Error) return error.message;
  const encoded = JSON.stringify(error);
  return encoded === undefined ? String(error) : encoded;
}

async function sendStaticFile(
  staticRoot: string,
  requestedPath: string,
  reply: FastifyReply,
  fallbackToIndex = false,
): Promise<void> {
  if (requestedPath.includes('\\') || requestedPath.includes('\0')) {
    await reply.code(400).send({ error: 'invalid static path' });
    return;
  }
  const path = resolve(staticRoot, requestedPath);
  const fromRoot = relative(staticRoot, path);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    await reply.code(400).send({ error: 'static path escapes configured root' });
    return;
  }

  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch (error: unknown) {
    if (!notFound(error)) throw error;
    if (fallbackToIndex && extname(requestedPath) === '') {
      await sendStaticFile(staticRoot, 'index.html', reply);
      return;
    }
    await reply.code(404).send({ error: `static file ${JSON.stringify(requestedPath)} not found` });
    return;
  }
  const realFromRoot = relative(staticRoot, realPath);
  if (realFromRoot === '..' || realFromRoot.startsWith(`..${sep}`) || isAbsolute(realFromRoot)) {
    await reply.code(400).send({ error: 'static path resolves outside configured root' });
    return;
  }
  const metadata = await stat(realPath);
  if (!metadata.isFile()) {
    await reply
      .code(404)
      .send({ error: `static path ${JSON.stringify(requestedPath)} is not a file` });
    return;
  }
  const extension = extname(realPath).toLowerCase();
  const contentType = STATIC_CONTENT_TYPES[extension];
  if (contentType === undefined) {
    await reply
      .code(415)
      .send({ error: `static extension ${JSON.stringify(extension)} is unsupported` });
    return;
  }
  reply.type(contentType).send(await readFile(realPath));
}

function sendGeneratedMediaFile(
  projectRoot: string,
  filePath: string,
  reply: FastifyReply,
): Promise<void> {
  const mediaRoot = resolve(projectRoot, 'generated', 'media');
  return sendStaticFile(mediaRoot, relative(mediaRoot, filePath).split(sep).join('/'), reply);
}

const NETWORK_HOST_LIFECYCLE = new WeakMap<
  FastifyInstance,
  ReturnType<typeof createCampaignNetworkRuntime>
>();

export async function createHost(config: HostServerConfig): Promise<FastifyInstance> {
  if (
    config.readArchivedCharacterExportAuthority !== undefined &&
    typeof config.readArchivedCharacterExportAuthority !== 'function'
  )
    throw new TypeError('archive export authority reader must be a function');
  for (const [name, value] of Object.entries({
    advanceRevisions: config.advanceRevisions,
    allocateCreationBranchUuid: config.allocateCreationBranchUuid,
    allocateCreationRollRequestId: config.allocateCreationRollRequestId,
    allocateContextId: config.allocateContextId,
    allocateLocalCharacterId: config.allocateLocalCharacterId,
    allocateReceiptId: config.allocateReceiptId,
    allocateWizardCheckpointId: config.allocateWizardCheckpointId,
    readRevisions: config.readRevisions,
    sampleCreationD20: config.sampleCreationD20,
  })) {
    if (typeof value !== 'function')
      throw new TypeError(`host ${name} configuration must be a function`);
  }
  if (typeof config.onFrameError !== 'function')
    throw new TypeError('host onFrameError configuration must be a function');
  const projectRoot = resolve(config.projectRoot);
  const localCharacterExportBaseline = await loadLocalCharacterExportBaseline(projectRoot);
  const networkConfig = await loadNetworkApplicationConfig(projectRoot);
  const staticRoot = await realpath(resolve(config.staticRoot));
  const [
    catalog,
    symbiontCatalog,
    vocabulary,
    symbiontMediaCatalog,
    armorBundleCatalog,
    startingWeaponCatalog,
  ] = await Promise.all([
    loadAppProjectionCatalog(projectRoot),
    loadSymbiontCatalog(projectRoot),
    loadProtocolVocabulary(projectRoot),
    loadSymbiontMediaCatalog(projectRoot),
    loadArmorBundleCatalog(projectRoot),
    loadStartingWeaponCatalog(projectRoot),
  ]);
  const skillStageCatalog = symbiontCatalog.skillStage;
  const creationSkillCatalog = await loadCreationSkillCatalog(projectRoot, skillStageCatalog);
  const creationDecisionConsequenceCatalog = await loadCreationDecisionConsequenceCatalog(
    projectRoot,
    skillStageCatalog,
    creationSkillCatalog,
  );

  const enemyCatalog = loadEnemySourceCatalog(projectRoot, localCharacterExportBaseline);
  const [npcCatalog, npcArt] = await Promise.all([
    loadNpcAuthoringSourceCatalog(projectRoot),
    loadNpcArtCatalog(projectRoot),
  ]);
  const enemyAuthoring = loadEnemyAuthoringSourceCatalog(projectRoot, npcCatalog);
  const npc = createNpcHostSupport(config.database, npcCatalog, npcArt, (campaignId) => {
    // This structural read also serves recovery without an attached browser. It grants no connection authority.
    const validateOwner = (owner: ReturnType<typeof readCampaignOwnerBinding>): void => {
      validateMasterSecretVerifier(owner.verifier);
    };
    const origin = readHostedCampaignCreationOrigin(config.database, campaignId, validateOwner);
    const owner = readCampaignOwnerBinding(
      config.database,
      origin.command.request.payload.gmLocalContextId,
      campaignId,
    );
    if (owner.ownerDeviceId !== loadDeviceId(config.database))
      throw new Error('NPC calendar: foreign persisted owner');
    return readNpcCalendarContextInTransaction(
      config.database,
      {
        campaignId: owner.campaignId,
        gmLocalContextId: owner.gmLocalContextId,
        ownerDeviceId: owner.ownerDeviceId,
      },
      validateOwner,
      createCampaignAdmissionRules(
        localCharacterExportBaseline,
        networkConfig.transfer.maxWitnessBytes,
      ).rules,
    );
  });
  const app = Fastify({ logger: false });
  const readShellListener = (): { address: string; port: number } | null => {
    const listener = app.server.address();
    return app.server.listening && listener !== null && typeof listener !== 'string'
      ? { address: listener.address, port: listener.port }
      : null;
  };
  const campaignBind = createCampaignBindManager({ readShellListener });
  const campaignNetwork = createCampaignNetworkRuntime({
    npc: npc.readers,
    database: config.database,
    baseline: localCharacterExportBaseline,
    bind: campaignBind,
    shellServer: app.server,
    config: networkConfig,
  });
  const localPeer = createLocalNetworkPeer({
    database: config.database,
    baseline: localCharacterExportBaseline,
    config: networkConfig,
  });
  const localNetwork = createLocalNetworkRuntime({
    database: config.database,
    projectRoot,
    baseline: localCharacterExportBaseline,
    config: networkConfig,
    peer: localPeer,
    discover: campaignNetwork.discover,
    postSave: {
      database: config.database,
      symbiontCatalog,
      baseline: localCharacterExportBaseline,
      loadCheckpoint: (id) =>
        loadCreationWizardCheckpoint(config.database, id, skillStageCatalog, symbiontCatalog),
      resumeForm: creationPresentationFormId,
    },
  });
  NETWORK_HOST_LIFECYCLE.set(app, campaignNetwork);
  // Private upgrades must be closed before HTTP close waits for its upgraded sockets.
  app.addHook('preClose', async () => {
    gmNetwork.close();
    gmScheduler.close();
    localNetwork.close();
    localPeer.close();
    await campaignNetwork.close();
    await campaignBind.close();
    NETWORK_HOST_LIFECYCLE.delete(app);
  });
  const gmScheduler = createCampaignGmScheduler((c) => {
    if (!c.trusted() || c.gmLocalContextId === null) return null;
    try {
      const cursor = readCampaignCreationCursor(config.database, c.gmLocalContextId);
      return cursor.kind === 'CAMPAIGN' || cursor.kind === 'QUEUE' || cursor.kind === 'ADMISSION'
        ? { gmLocalContextId: cursor.gmLocalContextId, campaignId: cursor.targetId }
        : null;
    } catch {
      return null;
    } // The normal handler produces the existing closed authority refusal.
  });
  const conflictingOperationPending = (campaignId: string) => {
    const gm = gmScheduler.pendingCounts(campaignId, gmScheduler.currentToken(campaignId));
    return (
      gm.queuedCommandCount +
        gm.executingCommandCount +
        campaignNetwork.operationCounts(campaignId).pendingOperationCount >
      0
    );
  };
  const campaignCreation = createCampaignCreationRuntime({
    maxWitnessBytes: networkConfig.transfer.maxWitnessBytes,
    allocateReceiptId: config.allocateReceiptId,
    conflictingOperationPending,
    defaultSentientCatalogVersion: enemyCatalog.catalogVersion,
    assertEnemyCatalogCurrent: enemyCatalog.assertCurrent,
    gmScheduler,
    database: config.database,
    projectRoot,
    baseline: localCharacterExportBaseline,
    bind: campaignBind,
    publishCampaign: campaignNetwork.publishCampaign,
    requestReview: {
      npcEnabled: true,
      enemyAuthoringEnabled: true,
      withLifecycle: (c, view) => gmNetwork.withLifecycle(c, view),
      project: (c) => gmNetwork.project(c),
      refreshConnectionPresentation: (c) => gmNetwork.refreshConnectionPresentation(c),
      receipt: (c, id) => gmNetwork.receipt(c, id),
    },
  });
  const gmSockets = new WeakMap<CampaignConnection, WebSocket>();
  const gmNetwork: ReturnType<typeof createGmNetworkRuntime> = createGmNetworkRuntime({
    retireCheckpoint(c) {
      const socket = gmSockets.get(c);
      if (socket && socket.readyState === socket.OPEN)
        socket.close(1008, 'Local authority unavailable');
    },
    canOfferLocalImport: (campaign) => hostSeat.canOfferLocalImport(campaign),
    managesHostLocalGm: (scope): boolean => hostSeat.managesGmOrigin(scope),
    enemyCatalog,
    enemyAuthoring,
    npc,
    gmScheduler,
    config: networkConfig,
    database: config.database,
    baseline: localCharacterExportBaseline,
    vocabulary,
    campaignNetwork,
    campaignPresentation: campaignCreation.project,
  });
  const commandJournal: CommandJournal = new Map();
  const hostSeat = createHostLocalSeatRuntime({
    db: config.database,
    network: localNetwork,
    confirmsNativeGm: (client, gmLocalContextId) =>
      confirmedHostedContext(config.database, {
        gmLocalContextId,
        networkScopeId: client.network.networkScopeId,
        ordinaryParticipant: localNetwork.ordinaryParticipant(client.network),
      }),
    listUnassignedBindingFinals: localNetwork.listUnassignedBindingFinals,
    readUnassignedBindingFinal: localNetwork.readUnassignedBindingFinal,
    imports: {
      rules: gmNetwork.hostImportRules,
      offer: gmNetwork.offerToHostSeat,
    },
    readApplicant: (origin, id) => gmNetwork.hostSeatApplicant(origin, id),
    readScene: (origin) => gmNetwork.hostSeatScene(origin),
    heldNetworkConfiguration: (campaignId) => campaignNetwork.heldNetworkConfiguration(campaignId),
    conflictingOperationPending,
    projectedOperationPending: gmNetwork.projectedOperationPending,
  });
  const ownerSessions = new Map<
    string,
    Pick<
      NavigationDependencies,
      'identityDraft' | 'identitySessions' | 'addressableJournal' | 'journal' | 'libraryRevision'
    > & { commandJournal: CommandJournal }
  >();
  const dependencies: NavigationDependencies = {
    networkConfig,
    network: localNetwork,
    campaignCreation,
    gmScheduler,
    gmNetwork,
    localCharacterExportBaseline,
    ...(config.readArchivedCharacterExportAuthority === undefined
      ? {}
      : {
          archivedCharacterExport: {
            database: config.database,
            baseline: localCharacterExportBaseline,
            readAuthority: config.readArchivedCharacterExportAuthority,
          },
        }),
    advanceRevisions: config.advanceRevisions,
    allocateCreationBranchUuid: config.allocateCreationBranchUuid,
    allocateCreationRollRequestId: config.allocateCreationRollRequestId,
    allocateContextId: config.allocateContextId,
    allocateLocalCharacterId: config.allocateLocalCharacterId,
    allocateReceiptId: config.allocateReceiptId,
    allocateWizardCheckpointId: config.allocateWizardCheckpointId,
    armorBundleCatalog,
    startingWeaponCatalog,
    catalog,
    creationDecisionConsequenceCatalog,
    creationSkillCatalog,
    database: config.database,
    addressableJournal: new Map(),
    identityDraft: createIdentityDraftRuntime(new Set(LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS)),
    identitySessions: new Map(),
    journal: new Map(),
    libraryRevision: createLibraryRevisionRuntime(),
    onFrameError: config.onFrameError,
    readRevisions: config.readRevisions,
    sampleCreationD20: config.sampleCreationD20,
    skillStageCatalog,
    symbiontCatalog,
    symbiontMediaCatalog,
    vocabulary,
  };
  await app.register(websocket, { options: { server: campaignNetwork.localUpgradeServer } });

  app.get('/state', { websocket: true }, (socket, request) => {
    const trustedTransport = () =>
      !request.raw.socket.destroyed &&
      isTrustedLocalMasterConnection({
        remoteAddress: request.raw.socket.remoteAddress,
        localAddress: request.raw.socket.localAddress,
        origin: request.headers.origin,
        listener: readShellListener(),
      });
    let supported: readonly WorkflowCommandCapabilityId[] = [];
    function authority() {
      return hostSeat.authority(client);
    }
    function gmTrusted() {
      if (!trustedTransport()) return false;
      const role = authority().role;
      return role === 'LEGACY' || role === 'GM';
    }
    const connection: ConnectionNavigation = {
      network: {
        networkScopeId: null,
        contextId: null,
        executableWorkflowCommandIds: [],
        trusted: () => {
          if (!trustedTransport()) return false;
          const role = authority().role;
          return role === 'LEGACY' || role === 'CANDIDATE' || role === 'PLAYER';
        },
        transportClosed: () => socket.readyState !== socket.OPEN || request.raw.socket.destroyed,
        retireImport: () => socket.close(1011, 'Import authority unavailable'),
      },
      campaign: {
        gmLocalContextId: null,
        executableCreate: false,
        trusted: gmTrusted,
        archiveAllowed: () => {
          if (
            !gmTrusted() ||
            ordinaryOnlySockets.has(socket) ||
            connection.network.networkScopeId !== null ||
            connection.network.contextId !== null ||
            connection.network.zeroSeatReturn !== undefined ||
            localNetwork.ordinaryParticipant(connection.network)
          )
            return false;
          const grant = authority();
          return (
            grant.role === 'LEGACY' ||
            (grant.role === 'GM' &&
              !!grant.released &&
              grant.gmContextId === connection.campaign.gmLocalContextId &&
              grant.released.cursor.kind === 'MENU')
          );
        },
      },
      activeLayer: null,
      current: null,
      networkExitAssignment: null,
      executableWorkflowCommandIds: new Set(),
      sessionEstablished: false,
    };
    gmSockets.set(connection.campaign, socket);
    function scopedNavigation(): { nav: NavigationDependencies; commands: CommandJournal } {
      const grant = authority();
      if (grant.role !== 'CANDIDATE') return { nav: dependencies, commands: commandJournal };
      const owner = grant.targetLocalOwnerId;
      let session = ownerSessions.get(owner);
      if (session === undefined) {
        session = {
          identityDraft: createIdentityDraftRuntime(new Set(LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS)),
          identitySessions: new Map(),
          addressableJournal: new Map(),
          journal: new Map(),
          libraryRevision: createLibraryRevisionRuntime(),
          commandJournal: new Map(),
        };
        ownerSessions.set(owner, session);
      }
      const epoch = hostSeat.deliveryEpoch();
      return {
        nav: {
          ...dependencies,
          ...session,
          candidate: {
            targetLocalOwnerId: owner,
            handoffId: grant.handoffId,
            candidateAckReceiptId: grant.candidateAckReceiptId,
            stillActive: () =>
              trustedTransport() &&
              epoch === hostSeat.deliveryEpoch() &&
              authority().role === 'CANDIDATE',
          },
        },
        commands: session.commandJournal,
      };
    }
    const client: HostSeatClient = {
      campaign: connection.campaign,
      network: connection.network,
      trusted: trustedTransport,
      retryHandoff: () => socket.close(1013, 'Local handoff still in use'),
      supports: (id) => supported.includes(id),
      characterContextId: () => connection.current?.contextId ?? null,
      recoverArchive: (ids, requestId) =>
        gmScheduler.wire(connection.campaign, () =>
          Promise.resolve(campaignCreation.recoverArchive(connection.campaign, ids, requestId)),
        ),
      replayReceipts(role, ids) {
        const grant = authority();
        if (!trustedTransport() || grant.role !== role) return [];
        const receipts: CommandReceipt[] = [];
        for (const id of ids) {
          if (grant.role === 'GM') {
            if (connection.campaign.gmLocalContextId !== grant.gmContextId) continue;
            const receipt = readHostSeatGmReceipt(
              grant.campaignId,
              () => campaignCreation.receipt(connection.campaign, id),
              () => gmNetwork.receipt(connection.campaign, id),
            );
            if (receipt) receipts.push(receipt);
          } else if (grant.role === 'CANDIDATE') {
            const { nav, commands } = scopedNavigation();
            const device = loadDeviceId(config.database);
            const prior = readPostSaveCommandById(config.database, id, device);
            if (
              prior !== null &&
              prior.head.scope.ownerContext === 'PLAYER_LOCAL' &&
              characterVisibleToOwner(nav, device, prior.head.scope.entityId) &&
              postSaveReceiptProfileMatches(nav, device, prior)
            ) {
              receipts.push(prior.command.receipt as unknown as CommandReceipt);
            } else {
              const saved = knownCommandById(id, commands, nav);
              if (
                saved?.terminal.messageType === 'command.result' &&
                saved.durableCharacterId !== undefined &&
                characterVisibleToOwner(nav, device, saved.durableCharacterId)
              )
                receipts.push(saved.terminal.receipt);
            }
          }
        }
        return receipts;
      },
      send: (message) =>
        deliveryEpoch.run(hostSeat.deliveryEpoch(), () => {
          if (socket.readyState !== socket.OPEN) return;
          if (message.protocolVersion === 3) sendCheckedV3(socket, message, vocabulary, true);
          else if (message.protocolVersion === 2)
            sendCheckedV2(socket, message, vocabulary, true, true);
          else sendChecked(socket, message, vocabulary, true);
        }),
      revoke(scope) {
        campaignCreation.resetArchive(connection.campaign);
        ordinaryOnlySockets.delete(socket);
        if (scope === 'HANDOFF') ownerSessions.clear();
        gmNetwork.unwatch(connection.campaign);
        localNetwork.disconnect(connection.network);
        connection.network.contextId = null;
        connection.network.networkScopeId = null;
        connection.network.executableWorkflowCommandIds = [];
        connection.campaign.gmLocalContextId = null;
        connection.campaign.executableCreate = false;
        connection.campaign.executableReview = [];
        connection.activeLayer = null;
        connection.current = null;
        connection.networkExitAssignment = null;
        connection.executableWorkflowCommandIds = new Set();
        connection.sessionEstablished = false;
      },
      capabilities(role) {
        let ids: readonly WorkflowCommandCapabilityId[] = [];
        if (role === 'GM') {
          campaignCreation.negotiate(connection.campaign, supported);
          const grant = authority();
          ids = [
            ...(grant.role === 'GM' && grant.released && connection.campaign.executableCreate
              ? (['UI-CMD-CAMPAIGN-CREATE'] as const)
              : []),
            ...(connection.campaign.executableReview ?? []),
          ];
        } else if (role !== null && role !== 'SELECTOR') {
          ids = supported.filter(
            (id) =>
              (NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS as readonly string[]).includes(id) &&
              (role !== 'CANDIDATE' || id !== 'UI-CMD-CHAR-VARIANT-CREATE'),
          );
        }
        const offered = new Set(ids);
        if (supported.includes(HOST_SEAT_ACK)) offered.add(HOST_SEAT_ACK);
        if (role === 'GM' && supported.includes(HOST_OWNER_PROFILE_CREATE))
          offered.add(HOST_OWNER_PROFILE_CREATE);
        if (role === 'SELECTOR' && supported.includes(HOST_OWNER_BIND_FINALS))
          offered.add(HOST_OWNER_BIND_FINALS);
        const allowed = Array.from(offered).filter((id): id is WorkflowCommandId =>
          vocabulary.isWorkflowCommandId(id),
        );
        connection.executableWorkflowCommandIds = new Set(allowed);
        connection.network.executableWorkflowCommandIds = allowed;
        return allowed;
      },
      async restoreGm(origin, formId, correlationId, reason) {
        const device = loadDeviceId(config.database);
        const cursor = readCampaignCreationCursor(config.database, origin.gmContextId);
        const grant = authority();
        const released =
          grant.role === 'GM' &&
          grant.released &&
          grant.gmContextId === origin.gmContextId &&
          grant.campaignId === origin.campaignId &&
          formId === 'CURRENT' &&
          (cursor.kind === 'MENU' || cursor.kind === 'DRAFT');
        if (
          !gmTrusted() ||
          (!released && cursor.targetId !== origin.campaignId) ||
          readCampaignOwnerBinding(config.database, origin.gmContextId, origin.campaignId)
            .ownerDeviceId !== device
        )
          throw new Error('host-local GM return campaign is unavailable');
        connection.campaign.gmLocalContextId = origin.gmContextId;
        connection.sessionEstablished = true;
        client.capabilities('GM');
        if (released) {
          gmNetwork.unwatch(connection.campaign);
          return campaignCreation.snapshot(connection.campaign, correlationId, reason);
        }
        gmNetwork.refreshConnectionPresentation(connection.campaign);
        const initial = await campaignCreation.snapshot(connection.campaign, correlationId, reason);
        const result = await restoreHostSeatGmForm(
          initial,
          origin,
          formId,
          correlationId,
          reason,
          async (intent) => {
            let target: ProjectionSnapshotV2Message | undefined;
            await gmNetwork.handle(intent, connection.campaign, (message) => {
              if (
                message.protocolVersion === 2 &&
                message.messageType === 'projection.snapshot' &&
                message.presentation.assignment.correlationId === intent.navigationRequestId
              )
                target = message;
            });
            if (target === undefined) throw new Error('GM hand-back navigation was refused');
            return target;
          },
        );
        return result;
      },
      watchGm() {
        const epoch = hostSeat.deliveryEpoch();
        gmNetwork.watch(connection.campaign, (message) => {
          if (epoch === hostSeat.deliveryEpoch() && gmTrusted()) {
            deliveryEpoch.run(epoch, () => {
              if (message.protocolVersion === 2) sendCheckedV2(socket, message, vocabulary);
              else if (message.protocolVersion === 3) sendCheckedV3(socket, message, vocabulary);
              else sendChecked(socket, message, vocabulary);
            });
          }
        });
      },
      openOwnedLibrary(ownerId, correlationId, reason) {
        const { nav } = scopedNavigation();
        if (nav.candidate?.targetLocalOwnerId !== ownerId)
          throw new Error('candidate library grant is unavailable');
        client.capabilities('CANDIDATE');
        const deviceId = loadDeviceId(config.database);
        const cached = nav.identitySessions.get(deviceId);
        const contextId = readHostLocalSeatHandoff(
          config.database,
          deviceId,
        ).candidateContextIdOrNull;
        if (!contextId || (cached?.contextId && cached.contextId !== contextId))
          throw new Error('candidate context does not match the signed grant');
        const player = {
          contextId,
          deviceId,
          entityLocalCharacterId: null,
          entityRevisions: null,
          formId: 'APP-004' as const,
          identityDraftScope: null,
        };
        connection.sessionEstablished = true;
        if (reason === 'RECONNECT') {
          if (cached?.identityDraftScope) {
            const draft = nav.identityDraft.readScope(cached.identityDraftScope);
            if (draft !== null) {
              adoptNavigationContext(connection, nav, cached);
              return Promise.resolve(
                projectionSnapshot(
                  correlationId,
                  identityDraftBase(
                    cached.identityDraftScope,
                    draft.draftRevision,
                    draft.values,
                    connection.executableWorkflowCommandIds.has(
                      IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
                    ),
                  ),
                  'player',
                  checkedRevisions(config.readRevisions()),
                  reason,
                ),
              );
            }
          }
          const saved = readHostLocalCharacterCursor(config.database, deviceId, ownerId);
          if (saved !== null) {
            if (!characterVisibleToOwner(nav, deviceId, saved.localCharacterId))
              throw new Error('candidate checkpoint owner changed');
            const data = postSaveDependencies(nav);
            connection.current = player;
            if (saved.postSaveScopeId !== undefined) {
              const head = loadPlayerPostSave(data, saved.postSaveScopeId);
              if (
                head.scope.entityId !== saved.localCharacterId ||
                head.scope.ownerDeviceId !== deviceId
              )
                throw new Error('candidate post-save binding changed');
              const dest = postSaveNavigation(head, player, connection, nav, correlationId, reason);
              adoptNavigationContext(connection, nav, dest.nextContext);
              return Promise.resolve(dest.snapshot);
            }
            const checkpoint = data.loadCheckpoint(saved.localCharacterId);
            const skillPresentation =
              saved.formId === CHR_015_FORM_ID ? CHR_015_FORM_ID : undefined;
            adoptNavigationContext(
              connection,
              nav,
              creationWizardContext(connection, nav, checkpoint, skillPresentation),
            );
            return Promise.resolve(
              creationWizardDestination(
                checkpoint,
                nav,
                connection,
                correlationId,
                reason,
                skillPresentation,
              ),
            );
          }
        }
        const destination = app004Navigation(
          { navigationRequestId: correlationId },
          player,
          checkedRevisions(config.readRevisions()),
          nav,
          reason,
        );
        adoptNavigationContext(connection, nav, destination.nextContext);
        return Promise.resolve(destination.snapshot);
      },
    };
    seatSockets.set(socket, {
      runtime: hostSeat,
      client,
      rememberSupported: (ids) => {
        supported = ids;
      },
    });
    let frames = Promise.resolve();
    socket.once('close', () => {
      gmSockets.delete(connection.campaign);
      hostSeat.forget(client);
      gmNetwork.unwatch(connection.campaign);
      dependencies.network.disconnect(connection.network);
    });
    socket.on('message', (data: RawData, isBinary: boolean) => {
      const epoch = hostSeat.deliveryEpoch();
      frames = frames
        .then(() =>
          deliveryEpoch.run(epoch, async () => {
            if (!currentDelivery(socket)) return;
            if (!trustedTransport()) {
              sendProtocolRefusal(socket, dependencies.vocabulary, {
                code: 'UNRECOGNIZED',
                path: '$.localAppConnection',
                value: null,
              });
              socket.close(1008, 'local app connection required');
              return;
            }
            const previousContext = connection.current;
            const { nav, commands } = scopedNavigation();
            await handleFrame(socket, data, isBinary, nav, commands, connection);
            if (!currentDelivery(socket) || authority().role !== 'LEGACY') return;
            if (
              // A refusal keeps its existing subscription. Rechecking identity would report the same reset twice.
              connection.current !== previousContext &&
              connection.network.networkScopeId === null &&
              connection.campaign.gmLocalContextId === null &&
              connection.current !== null &&
              confirmedPlayerContext(connection.current, dependencies)
            ) {
              dependencies.network.observeLocalShell(
                connection.network,
                bindDelivery((notice: LocalNetworkHostMessage) => {
                  if (!currentDelivery(socket)) return;
                  if (
                    notice.protocolVersion !== 2 ||
                    notice.messageType !== 'projection.snapshot' ||
                    notice.presentation.base.roleFilteredPayload['ordinarySeatView'] !== 'WAITING'
                  )
                    return;
                  ordinaryOnlySockets.add(socket);
                  connection.current = null;
                  connection.activeLayer = null;
                  connection.networkExitAssignment = null;
                  sendCheckedV2(socket, notice, dependencies.vocabulary, true);
                }),
              );
            } else if (
              connection.campaign.gmLocalContextId !== null &&
              connection.network.networkScopeId === null &&
              !dependencies.network.ordinaryParticipant(connection.network)
            )
              dependencies.network.disconnect(connection.network);
          }),
        )
        .catch((error: unknown) => {
          config.onFrameError(error);
          socket.close(1011, 'host frame processing failed');
        });
    });
  });

  app.get('/health', async (_request, reply) => {
    await reply.code(204).send();
  });
  app.get('/campaign-state', async (_request, reply) => {
    await reply.code(404).send();
  });
  app.get('/campaign-locator', async (request, reply) => {
    if (request.raw.url !== '/campaign-locator') {
      await reply.code(404).send();
      return;
    }
    reply.hijack();
    campaignNetwork.servePublicLocator(request.raw, reply.raw);
  });
  app.get<{ Params: { contextId: string; checksum: string } }>(
    '/campaign-art/:contextId/:checksum',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      reply.header('Cross-Origin-Resource-Policy', 'same-origin');
      reply.header('X-Content-Type-Options', 'nosniff');
      if (
        request.raw.socket.destroyed ||
        !isTrustedLocalHttpAppConnection({
          remoteAddress: request.raw.socket.remoteAddress,
          localAddress: request.raw.socket.localAddress,
          origin: request.headers.origin,
          listener: readShellListener(),
        })
      ) {
        await reply.code(403).send({ error: 'LOCAL_APP_ONLY' });
        return;
      }
      try {
        if (hostSeat.enabled()) {
          const authorization = request.headers.authorization ?? '';
          const bearer = /^Bearer ([0-9a-f]{64})$/u.exec(authorization)?.[1];
          if (
            bearer === undefined ||
            !hostSeat.mayReadGmArt(request.params.contextId, bearer, request.params.checksum)
          ) {
            await reply.code(403).send({ error: 'LOCAL_GM_ONLY' });
            return;
          }
        }
        const art = campaignCreation.readCampaignArt(
          request.params.contextId,
          request.params.checksum,
        );
        await reply.type(art.mediaType).send(art.bytes);
      } catch {
        await reply.code(404).send({ error: 'CAMPAIGN_ART_UNAVAILABLE' });
      }
    },
  );
  app.get('/device-identity', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (
      request.raw.socket === undefined ||
      request.raw.socket.destroyed ||
      !isTrustedLocalHttpAppConnection({
        remoteAddress: request.raw.socket.remoteAddress,
        localAddress: request.raw.socket.localAddress,
        origin: request.headers.origin,
        listener: readShellListener(),
      })
    ) {
      await reply.code(403).send({ error: 'LOCAL_APP_ONLY' });
      return;
    }
    let deviceId: ReturnType<typeof loadDeviceId>;
    try {
      deviceId = loadDeviceId(config.database);
    } catch (error: unknown) {
      await reply.code(503).send({
        error: `device identity unavailable: ${errorDiagnostic(error)}`,
      });
      return;
    }
    await reply.send({ deviceId });
  });
  app.get<{ Params: { speciesKey: string } }>(
    '/generated/media/symbionts/:speciesKey',
    async (request, reply) => {
      const speciesKey = request.params.speciesKey.endsWith('.png')
        ? request.params.speciesKey.slice(0, -4)
        : request.params.speciesKey;
      const media = symbiontMediaCatalog.get(speciesKey as SymbiontSpeciesKey);
      if (media === undefined || request.params.speciesKey !== `${speciesKey}.png`) {
        await reply.code(404).send({ error: 'unknown symbiont art' });
        return;
      }
      await sendGeneratedMediaFile(projectRoot, media.artFile, reply);
    },
  );
  app.get<{ Params: { speciesKey: string } }>(
    '/generated/media/development-trees/:speciesKey',
    async (request, reply) => {
      const speciesKey = request.params.speciesKey.endsWith('.png')
        ? request.params.speciesKey.slice(0, -4)
        : request.params.speciesKey;
      const media = symbiontMediaCatalog.get(speciesKey as SymbiontSpeciesKey);
      if (media === undefined || request.params.speciesKey !== `${speciesKey}.png`) {
        await reply.code(404).send({ error: 'unknown symbiont development tree' });
        return;
      }
      await sendGeneratedMediaFile(projectRoot, media.developmentTreeFile, reply);
    },
  );
  app.get('/', async (_request, reply) => {
    await sendStaticFile(staticRoot, 'index.html', reply);
  });
  app.get<{ Params: { '*': string } }>('/*', async (request, reply) => {
    await sendStaticFile(staticRoot, request.params['*'], reply, true);
  });
  return app;
}

export async function startHost(app: FastifyInstance, network: HostNetworkConfig): Promise<string> {
  if (typeof network.interface !== 'string' || network.interface.trim().length === 0) {
    throw new TypeError('host interface configuration must be a non-empty string');
  }
  if (!Number.isInteger(network.port) || network.port < 0 || network.port > 65_535) {
    throw new TypeError('host port configuration must be an integer from 0 through 65535');
  }
  const address = await app.listen({ host: network.interface, port: network.port });
  try {
    await NETWORK_HOST_LIFECYCLE.get(app)?.start();
  } catch (error: unknown) {
    await app.close();
    throw error;
  }
  return address;
}
