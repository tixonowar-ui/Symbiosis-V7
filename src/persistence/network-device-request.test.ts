import { initializeNetworkInstallation } from '../host/network-installation.js';
import {
  createGmImportStore,
  readImportRecipient,
  readImportedClaims,
} from './gm-character-import.js';
import { advanceRevisions, commitCampaignCheckpoint, loadCampaignCheckpoint } from './store.js';
import { CampaignArchiveIntegrityError, readCampaignArchiveLibrary } from './campaign-archive.js';
import {
  readFinishedCampaignCharacters,
  readFinishedCampaignCharacterSource,
} from './campaign-archive-character.js';
import { commitCampaignLifecycleCommand, commitCampaignReconnect } from './campaign-lifecycle.js';
import { fenceReplicaFailure } from './replica-storage-witness.js';
import {
  commitCampaignFinish,
  readCampaignFinish,
  readReleasedFinishReceipt,
  hasFinishedGmVisit,
  readCampaignFinishPreview,
  readLaterFinishedVisit,
} from './campaign-finish.js';
import { knownMigration } from './migrations/index.js';
import { migration0026 } from './migrations/0026-local-seat-handoff.js';
import { migration0025 } from './migrations/0025-enemy-art-upload.js';
import { migration0023 } from './migrations/0023-enemy-template-versions.js';
import { migration0024 } from './migrations/0024-monster-stat-roll-once.js';
import { migration0011 } from './migrations/0011-device-request-review.js';
import { migration0012 } from './migrations/0012-campaign-admission.js';
import { migration0013 } from './migrations/0013-campaign-lobby.js';
import { migration0014 } from './migrations/0014-campaign-lifecycle.js';
import { migration0015 } from './migrations/0015-persistent-npc.js';
import { migration0016 } from './migrations/0016-npc-wound-identities.js';
import { migration0017 } from './migrations/0017-npc-linked-sets.js';
import { migration0018 } from './migrations/0018-npc-custom-profile-identities.js';
import { migration0019 } from './migrations/0019-npc-poison-coating-identities.js';
import { migration0020 } from './migrations/0020-enemy-library.js';
import { migration0021 } from './migrations/0021-sentient-enemy-v1.js';
import { migration0022 } from './migrations/0022-custom-monster-v1.js';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPersistenceDatabase, configurePersistenceDatabase } from './database.js';
import { applyMigrationSequence, applyMigrations } from './migrations/index.js';
import { migration0001 } from './migrations/0001-initial.js';
import { migration0002 } from './migrations/0002-local-character-checkpoint.js';
import { migration0003 } from './migrations/0003-device-identity.js';
import { migration0004 } from './migrations/0004-skill-presentation.js';
import { migration0005 } from './migrations/0005-symbiont-presentation.js';
import { migration0006 } from './migrations/0006-local-character-post-save.js';
import { migration0007 } from './migrations/0007-campaign-creation.js';
import { migration0008 } from './migrations/0008-network-installation-identity.js';
import { migration0009 } from './migrations/0009-device-admission.js';
import { migration0010 } from './migrations/0010-network-application.js';
import { bootstrapDeviceIdentity, resetDeviceIdentity } from './device-identity.js';
import {
  ensureLocalGmProfile,
  createLocalGmContext,
  createCampaignDraft,
  readCampaignDraft,
  commitCampaignDraftUpdate,
  navigateCampaignDraft,
  commitCampaignCreation,
  readCampaignCreationCursor,
  readCampaignCreationLibraryState,
  returnFinishedCampaignToMenu,
  appendGmRequestReviewEventInTransaction,
  readLocalGmContext,
  readGmRequestReviewViewStateInTransaction,
  readGmAdmissionViewStateInTransaction,
  readGmRequestReviewStructureInTransaction,
  verifyGmAdmissionSourceMirrorsInTransaction,
  returnGmAdmissionViewInTransaction,
  type RedactedCampaignDraftRequest,
} from './campaign-creation.js';
import { readHostedCurrentPausedCampaign } from './current-paused-campaign.js';
import {
  commitHostedNetworkCommand,
  readHostedNetworkCommand,
  readHostedDeviceRequest,
  readHostedConnectionAttempt,
  readHostedPausedCampaignIds,
  readHostedCampaignStartup,
  readHostedDeviceRequestCurrent,
  readGmDeviceRequestQueue,
  readGmRequestReviewSource,
  readGmRequestReviewSourceWith,
  readGmRequestReviewEventsInTransaction,
  readGmRequestReviewView,
  commitGmRequestReviewNavigation,
  commitGmRequestReviewDraft,
  commitGmRequestReviewConnectionRefresh,
  commitGmDeviceRequestDecision,
  commitHostedRequestLaneBinding,
  type HostedNetworkPrincipal,
  type HostedNetworkInput,
  type HostedNetworkCommand,
  type NetworkGmDecisionRequest,
  type HostedCandidateBaselineGuard,
} from './network-device-request.js';
import type { NetworkPreparedBatch } from './network-local-application.js';
import {
  commitAdmissionReviewOpen,
  commitAdmissionReviewOpenWithView,
  commitAdmissionReviewEdit,
  readAdmissionReview,
  type AdmissionReviewOpenRequest,
  type AdmissionReviewRules,
} from './campaign-admission-review.js';
import {
  admissionReviewStateValue,
  type AdmissionReviewIntent,
  type AdmissionReviewMutation,
  type AdmissionReviewState,
} from '@shared/campaign-admission-review.js';

const databases: Database.Database[] = [],
  directories: string[] = [];
const allow = () => undefined;
const zero = { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 };
const vector = (v: typeof zero) => ({
  stateRevision: v.stateRevision,
  projectionRevision: v.projectionRevision,
  actorVisibilityRevision: v.actorVisibilityRevision,
});
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function withBatchHash(value: Omit<NetworkPreparedBatch, 'batchSha256'>): NetworkPreparedBatch {
  const body = {
    ...(value.schemaVersion === 2
      ? { schemaVersion: 2 as const, localControllerSeatId: value.localControllerSeatId! }
      : {}),
    requestId: value.requestId,
    technicalSessionId: value.technicalSessionId,
    connectionRevision: value.connectionRevision,
    campaignProof: value.campaignProof,
    candidates: value.candidates,
  };
  return { ...body, batchSha256: sha(canonical(body)) };
}
const open = (
  filename = ':memory:',
  legacy: boolean | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 = false,
) => {
  const db = legacy ? new Database(filename) : openPersistenceDatabase(filename);
  if (legacy) {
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
      ...(typeof legacy === 'number'
        ? [
            migration0011,
            migration0012,
            migration0013,
            migration0014,
            migration0015,
            migration0016,
            migration0017,
            migration0018,
            migration0019,
            migration0020,
            migration0021,
            migration0022,
            ...(legacy >= 23 ? [migration0023] : []),
            ...(legacy >= 24 ? [migration0024] : []),
            ...(legacy >= 25 ? [migration0025] : []),
            ...(legacy >= 26 ? [migration0026] : []),
            ...(legacy >= 27
              ? Array.from({ length: legacy - 26 }, (_, i) => knownMigration(i + 27)!)
              : []),
          ]
        : []),
    ]);
  }
  databases.push(db);
  return db;
};
function setup(
  filename = ':memory:',
  legacy: boolean | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 = false,
  existing?: { db: Database.Database; draftId: string },
  { gmLocalContextId, masterProfileId } = {
    gmLocalContextId: 'context',
    masterProfileId: 'profile',
  },
) {
  const db = existing?.db ?? open(filename, legacy),
    owner = bootstrapDeviceIdentity(db),
    campaignId = randomUUID(),
    draftId = existing?.draftId ?? 'draft';
  initializeNetworkInstallation(db);
  ensureLocalGmProfile(db, { ownerDeviceId: owner, masterProfileId }, allow);
  if (existing === undefined)
    createLocalGmContext(db, { ownerDeviceId: owner, masterProfileId, gmLocalContextId }, allow);
  createCampaignDraft(
    db,
    {
      gmLocalContextId,
      campaignDraftId: draftId,
      expectedRevisions: vector(readLocalGmContext(db, gmLocalContextId)),
    },
    allow,
  );
  for (const stage of [
    {
      form: 'CMP-001',
      variant: 'METADATA',
      values: { title: 'Published', description: null, art: null },
    },
    {
      form: 'CMP-002',
      variant: 'HOST',
      values: {
        activePlayerCapacity: 5,
        hostAddress: '127.0.0.1',
        hostPort: 30111,
        networkInterface: 'loopback',
      },
    },
    { form: 'CMP-003', variant: 'SECRET', values: { secretProvided: true } },
    { form: 'CMP-004', variant: 'MODE', values: { defaultFutureRollMode: 'AUTO' } },
  ] as const) {
    let d = readCampaignDraft(db, gmLocalContextId, draftId);
    if (d.formId !== stage.form) {
      navigateCampaignDraft(
        db,
        {
          gmLocalContextId,
          campaignDraftId: draftId,
          expectedDraftRevision: d.draftRevision,
          expectedRevisions: vector(d),
          sourceFormId: d.formId,
          targetFormId: stage.form,
        },
        allow,
      );
      d = readCampaignDraft(db, gmLocalContextId, draftId);
    }
    const request = {
      messageType: 'campaign.draft.replace',
      protocolVersion: 3,
      draftUpdateId:
        existing === undefined ? `update-${stage.variant}` : `${draftId}-update-${stage.variant}`,
      scope: { gmLocalContextId, campaignDraftId: draftId, sourceFormId: d.formId },
      expectedDraftRevision: d.draftRevision,
      expectedRevisions: vector(d),
      variant: stage.variant,
      values: stage.values,
    } as RedactedCampaignDraftRequest;
    commitCampaignDraftUpdate(
      db,
      {
        request,
        ...(stage.variant === 'SECRET'
          ? {
              secretUpdate: {
                kind: 'REPLACE' as const,
                preparedVerifier: { privateVerifier: 'not-network-data' },
              },
            }
          : {}),
      },
      allow,
    );
  }
  let d = readCampaignDraft(db, gmLocalContextId, draftId);
  navigateCampaignDraft(
    db,
    {
      gmLocalContextId,
      campaignDraftId: draftId,
      expectedDraftRevision: d.draftRevision,
      expectedRevisions: vector(d),
      sourceFormId: d.formId,
      targetFormId: 'CMP-005',
    },
    allow,
  );
  d = readCampaignDraft(db, gmLocalContextId, draftId);
  commitCampaignCreation(
    db,
    {
      campaignId,
      receiptId: existing === undefined ? 'creation-receipt' : randomUUID(),
      createdAt: '2026-10-30T10:00:00.000Z',
      qrPayload: `http://127.0.0.1:30111/?campaignId=${campaignId}`,
      baselineVersion: 'baseline',
      request: {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CAMPAIGN-CREATE',
        role: 'gm',
        commandId: existing === undefined ? 'create' : randomUUID(),
        expectedRevisions: vector(d),
        payload: {
          stage: 'CAMPAIGN_CREATE',
          sourceFormId: 'CMP-005',
          gmLocalContextId,
          campaignDraftId: draftId,
          draftRevision: d.draftRevision,
          preflightLeaseId: 'lease',
        },
      },
    },
    allow,
  );
  const key = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
  const principal: HostedNetworkPrincipal = {
    hostOwnerDeviceId: owner,
    campaignId,
    peerIdentity: {
      schemaVersion: 1,
      algorithm: 'ED25519',
      ownerDeviceId: randomUUID(),
      publicKeySpkiBase64: key.toString('base64'),
      keyFingerprintSha256: sha(key),
    },
  };
  return { db, principal };
}
const snapshot = (db: Database.Database) =>
  [
    'campaign',
    'campaign_checkpoint',
    'campaign_character_copy',
    'campaign_private_owner',
    'local_character',
  ].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
function connect(p: ReturnType<typeof setup>): HostedNetworkCommand {
  const c = readHostedCurrentPausedCampaign(p.db, p.principal.campaignId, allow),
    commandId = randomUUID(),
    attemptId = randomUUID();
  return commitHostedNetworkCommand(
    p.db,
    p.principal,
    {
      operation: 'OPEN',
      commandId,
      receiptId: randomUUID(),
      attemptId,
      technicalSessionId: randomUUID(),
      campaignProof: {
        campaignId: c.campaignId,
        revisions: vector(c),
        checkpointSha256: c.checkpointSha256,
      },
      semanticBodyJson: canonical({ operation: 'CONNECTION_OPEN', commandId, attemptId }),
    },
    allow,
    allow,
  );
}
function submission(
  p: ReturnType<typeof setup>,
  opening: HostedNetworkCommand,
  count = 1,
): Extract<HostedNetworkInput, { operation: 'SUBMIT' }> {
  if (opening.receipt.operation !== 'OPEN') throw new Error('fixture opening');
  const session = opening.receipt.session,
    requestId = randomUUID(),
    commandId = randomUUID();
  const candidates = Array.from({ length: count }, () => {
    const witness = canonical({ private: 'verified witness fixture', id: randomUUID() });
    return {
      descriptor: {
        sourceUuid: randomUUID(),
        sourceSnapshotId: randomUUID(),
        finalSnapshotVersion: 1,
        metadataRevision: 0,
        sourceChecksum: 'a'.repeat(64),
        exportChecksum: 'b'.repeat(64),
        exportBytesSha256: 'c'.repeat(64),
        baselineVersion: 'baseline',
      },
      exportDocument: { name: 'Verified fixture' },
      canonicalWitnessText: witness,
      witnessSha256: sha(witness),
      byteLength: Buffer.byteLength(witness),
    };
  });
  const schemaVersion = (
    p.db.prepare('SELECT MAX(version) AS version FROM schema_migration').get() as {
      version: number;
    }
  ).version;
  const batch = withBatchHash({
    ...(schemaVersion === 11 ||
    schemaVersion === 12 ||
    schemaVersion === 13 ||
    schemaVersion === 14 ||
    schemaVersion === 15 ||
    schemaVersion === 16 ||
    schemaVersion === 17 ||
    schemaVersion === 18 ||
    schemaVersion === 19 ||
    schemaVersion === 20 ||
    schemaVersion === 21 ||
    schemaVersion === 22 ||
    schemaVersion === 23 ||
    schemaVersion === 24 ||
    schemaVersion === 25 ||
    schemaVersion === 26 ||
    schemaVersion === 27 ||
    schemaVersion === 28 ||
    schemaVersion === 29 ||
    schemaVersion === 30 ||
    schemaVersion === 31 ||
    schemaVersion === 32 ||
    schemaVersion === 33
      ? { schemaVersion: 2 as const, localControllerSeatId: randomUUID() }
      : {}),
    requestId,
    technicalSessionId: session.technicalSessionId,
    connectionRevision: 0,
    campaignProof: session.campaignProof,
    candidates,
  });
  return {
    operation: 'SUBMIT',
    commandId,
    receiptId: randomUUID(),
    requestId,
    technicalSessionId: session.technicalSessionId,
    expectedConnectionRevision: 0,
    batch,
    semanticBodyJson: canonical({ requestId, commandId, candidates }),
  };
}
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const gmScope = (p: ReturnType<typeof setup>) => ({
  ownerDeviceId: p.principal.hostOwnerDeviceId,
  gmLocalContextId: 'context',
  campaignId: p.principal.campaignId,
});
function enterQueue(p: ReturnType<typeof setup>) {
  const old = readGmRequestReviewView(p.db, gmScope(p), allow);
  return commitGmRequestReviewNavigation(
    p.db,
    gmScope(p),
    {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId: 'CMP-006',
      actionKey: 'CMP-006::CTA::002',
      expectedProjectionRevision: old?.projectionRevision ?? 0,
    },
    allow,
    allow,
  );
}
function selectRequest(p: ReturnType<typeof setup>, requestId: string, reason = '') {
  let view = readGmRequestReviewView(p.db, gmScope(p), allow)!;
  const replace = () =>
    commitGmRequestReviewDraft(
      p.db,
      gmScope(p),
      {
        messageType: 'network.gm-request-draft.replace',
        protocolVersion: 3,
        draftUpdateId: randomUUID(),
        scope: {
          gmLocalContextId: 'context',
          campaignId: p.principal.campaignId,
          sourceFormId: 'NET-017',
        },
        expectedRevisions: vector(view),
        expectedRequestQueueRevision: view.requestQueueRevision,
        values: { selectedRequestIdOrNull: requestId, decisionReason: reason },
      },
      allow,
      allow,
    );
  view = replace().current;
  if (reason !== '' && view.values.decisionReason === '') view = replace().current;
  return view;
}
function decisionInput(p: ReturnType<typeof setup>, requestId: string, reject = false) {
  const view = readGmRequestReviewView(p.db, gmScope(p), allow)!,
    current = readHostedDeviceRequestCurrent(p.db, p.principal, requestId, allow);
  const common = {
    messageType: 'command.request' as const,
    protocolVersion: 1 as const,
    commandKind: 'workflow-command' as const,
    role: 'gm' as const,
    commandId: randomUUID(),
    expectedRevisions: vector(view),
  };
  const payload = {
    campaignId: p.principal.campaignId,
    requestId,
    requestRevision: current.requestRevision,
  };
  const request: NetworkGmDecisionRequest = reject
    ? {
        ...common,
        workflowCommandId: 'UI-CMD-DEVICE-REQUEST-REJECT',
        payload: { ...payload, reason: view.values.decisionReason },
      }
    : { ...common, workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW', payload };
  return { request, receiptId: randomUUID(), timestamp: '2026-10-30T12:00:00.000Z' };
}

/** Storage-only reducer fixture; real FINAL/mechanical replay is covered in host candidate tests. */
const reviewStoreInputs = () => ({
  statAdjustments: { S: 0, D: 0, M: 0, Z: 0, I: 0, W: 0, C: 0 },
  startingSkills: { entries: [] },
  massReview: { massKg: 75, decision: 'PENDING_MASTER_APPROVAL' as const },
  inventoryReview: { status: 'PENDING' as const, entries: [], unresolvedSourceEntryIds: [] },
  moneyReview: { status: 'PENDING' as const, amountOrNull: null },
  weaponDecisionRefs: [],
  groupAssignmentOrNull: null,
  locationAssignmentOrNull: null,
});
const reviewStoreRules: AdmissionReviewRules = {
  verifyInitial: (_request, state) => {
    expect(state.reviewRevision).toBe(0);
    expect(state.groupDraftIds).toEqual([]);
    for (const copy of state.copies) {
      expect(copy.inputs).toEqual(reviewStoreInputs());
      expect(copy.weaponDecisions).toEqual([]);
      expect(copy.reviewItemIdentities).toEqual([]);
    }
  },
  reduce: (_request, before, mutation) => {
    if (mutation.kind === 'WEAPON') throw new Error('weapon rules are outside the storage fixture');
    return admissionReviewStateValue({
      ...before,
      reviewRevision: before.reviewRevision + 1,
      groupDraftIds:
        mutation.kind === 'ALLOCATE_GROUP'
          ? [...before.groupDraftIds, mutation.groupDraftId]
          : before.groupDraftIds,
      copies: before.copies.map((copy) => {
        if (mutation.kind === 'ALLOCATE_GROUP' || mutation.reviewCopyId !== copy.reviewCopyId)
          return copy;
        return mutation.kind === 'EDIT'
          ? { ...copy, inputs: mutation.inputs }
          : {
              ...copy,
              reviewItemIdentities: [
                ...copy.reviewItemIdentities,
                { reviewItemId: mutation.reviewItemId, sourceEntryIdOrNull: null },
              ],
            };
      }),
    });
  },
};
const prepareReviewMutation = (intent: AdmissionReviewIntent): AdmissionReviewMutation =>
  intent.kind === 'ALLOCATE_ITEM'
    ? { ...intent, reviewItemId: randomUUID() }
    : intent.kind === 'ALLOCATE_GROUP'
      ? { ...intent, groupDraftId: randomUUID() }
      : intent;
function reviewStoreSetup(filename = ':memory:') {
  const p = setup(filename),
    submitted = submission(p, connect(p));
  commitHostedNetworkCommand(p.db, p.principal, submitted, allow, allow);
  enterQueue(p);
  selectRequest(p, submitted.requestId);
  commitGmDeviceRequestDecision(
    p.db,
    gmScope(p),
    decisionInput(p, submitted.requestId),
    allow,
    allow,
  );
  const view = readGmRequestReviewView(p.db, gmScope(p), allow)!;
  const request: AdmissionReviewOpenRequest = {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    role: 'gm',
    workflowCommandId: 'UI-CMD-ADMISSION-REVIEW-OPEN',
    commandId: randomUUID(),
    expectedRevisions: vector(view),
    payload: {
      campaignId: p.principal.campaignId,
      requestId: submitted.requestId,
      requestRevision: 1,
    },
  };
  const input = { request, receiptId: randomUUID(), timestamp: '2026-11-01T00:00:00.000Z' };
  const seed = (q: Parameters<AdmissionReviewRules['verifyInitial']>[0]): AdmissionReviewState => ({
    schemaVersion: 1,
    admissionBatchId: randomUUID(),
    requestId: q.submittedRequest.requestId,
    reviewRevision: 0,
    groupDraftIds: [],
    copies: q.submittedRequest.batch.candidates.map((c) => ({
      reviewCopyId: randomUUID(),
      sourceUuid: c.descriptor.sourceUuid,
      sourceSnapshotId: c.descriptor.sourceSnapshotId,
      snapshotChecksum: c.descriptor.sourceChecksum,
      reviewItemIdentities: [],
      inputs: reviewStoreInputs(),
      weaponDecisions: [],
    })),
  });
  return { p, submitted, input, seed };
}

function prepareReconnect() {
  const gmLocalContextId = randomUUID();
  const masterProfileId = randomUUID();
  const p = setup(':memory:', false, undefined, { gmLocalContextId, masterProfileId });
  const { db, principal } = p;
  const scope = { ...gmScope(p), gmLocalContextId };
  const { campaignId } = scope;
  const submitted = submission(p, connect(p));
  commitHostedNetworkCommand(db, principal, submitted, allow, allow);
  const route = ['CMP-006::CTA::001', 'CMP-007::CTA::003', 'CMP-008::CTA::007'] as const;
  for (const actionKey of route) {
    const cursor = readCampaignCreationCursor(db, gmLocalContextId);
    commitGmRequestReviewNavigation(
      db,
      scope,
      {
        messageType: 'navigation.form-action',
        protocolVersion: 2,
        navigationRequestId: randomUUID(),
        sourceFormId: cursor.formId,
        actionKey,
        expectedProjectionRevision: cursor.revisions.projectionRevision,
      },
      allow,
      allow,
    );
  }
  const rules = {
    ...reviewStoreRules,
    buildProposal: (): never => {
      throw new Error('Pending requests have no proposal');
    },
    lifecycle: { validateSettings: allow, validateVerifier: allow },
  };
  const disconnectCommandId = randomUUID();
  const committedAt = '2026-11-02T03:04:05.000Z';
  commitCampaignLifecycleCommand(
    db,
    scope,
    {
      workflowCommandId: 'UI-CMD-CLIENT-DISCONNECT',
      commandId: disconnectCommandId,
      campaignId,
      deviceId: principal.peerIdentity.ownerDeviceId,
      selectedControllerSeatOrNull: null,
      reason: 'Connection test',
      expectedCampaignRevision: loadCampaignCheckpoint(db, campaignId).stateRevision,
    },
    { receiptId: randomUUID(), checkpointId: randomUUID(), committedAt },
    null,
    allow,
    rules,
    allow,
  );
  const request = { commandId: randomUUID(), disconnectCommandId };
  const confirmedAt = '2026-11-02T03:04:06.000Z';
  const retry = (guard: Parameters<typeof commitCampaignReconnect>[7]) =>
    commitCampaignReconnect(db, scope, principal, request, confirmedAt, allow, rules, guard);
  return { db, campaignId, retry };
}

it.each(['before', 'after'] as const)('rolls back a reconnect fenced %s the insert', (when) => {
  const { db, campaignId, retry } = prepareReconnect();
  const before = db.serialize();
  let fenced = false;
  expect(() =>
    retry((status, phase) => {
      if (phase !== 'APPLY' || !status.disconnectOrNull) return;
      const stage = status.disconnectOrNull.retryReceiptOrNull === null ? 'before' : 'after';
      if (stage === when) {
        fenceReplicaFailure(db, campaignId);
        fenced = true;
      }
    }),
  ).toThrow('UNAVAILABLE');
  expect(fenced).toBe(true);
  expect(db.serialize().equals(before)).toBe(true);
  expect(() => retry(allow)).toThrow('UNAVAILABLE');
});

it('replays a committed reconnect receipt after the campaign is fenced', () => {
  const { db, campaignId, retry } = prepareReconnect();
  const accepted = retry(allow);
  expect(accepted.replayed).toBe(false);
  const before = db.serialize();
  fenceReplicaFailure(db, campaignId);
  expect(retry(allow)).toEqual({ ...accepted, replayed: true });
  expect(db.serialize().equals(before)).toBe(true);
});

describe('CMP-013 terminal checkpoint and immutable archive', () => {
  const completedAt = '2026-11-02T03:04:05.000Z';
  const unexpected = (): never => {
    throw new Error('Empty campaign has no proposals');
  };
  const rules = {
    verifyInitial: unexpected,
    reduce: unexpected,
    buildProposal: unexpected,
    lifecycle: { validateSettings: allow, validateVerifier: allow },
  };
  const allocate = () => ({
    completedAt,
    archiveId: randomUUID(),
    checkpointId: randomUUID(),
    receiptId: randomUUID(),
  });
  function prepare(
    file = ':memory:',
    previous?: { db: Database.Database; menu: ReturnType<typeof returnFinishedCampaignToMenu> },
  ) {
    const gmLocalContextId = previous?.menu.gmLocalContextId ?? randomUUID(),
      masterProfileId = previous?.menu.masterProfileId ?? randomUUID();
    const p = setup(file, false, previous && { db: previous.db, draftId: randomUUID() }, {
      gmLocalContextId,
      masterProfileId,
    });
    const { db } = p;
    const scope = { ...gmScope(p), gmLocalContextId };
    initializeNetworkInstallation(db);
    const oldConnection = connect(p);
    const command = randomUUID();
    const navigate = (
      actionKey: Parameters<typeof commitGmRequestReviewNavigation>[2]['actionKey'],
      navigationRequestId = randomUUID(),
    ) => {
      const cursor = readCampaignCreationCursor(db, gmLocalContextId);
      return commitGmRequestReviewNavigation(
        db,
        scope,
        {
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId,
          sourceFormId: cursor.formId,
          actionKey,
          expectedProjectionRevision: cursor.revisions.projectionRevision,
        },
        allow,
        allow,
      );
    };
    navigate('CMP-006::CTA::001');
    if (previous) {
      navigate('CMP-007::CTA::003');
      commitCampaignLifecycleCommand(
        db,
        scope,
        {
          workflowCommandId: 'UI-CMD-CAMPAIGN-SETTINGS-SET',
          commandId: randomUUID(),
          campaignId: scope.campaignId,
          expectedSettingsRevision: 0,
          title: 'Edited before Finish',
          descriptionOrNull: 'Private description',
          defaultFutureRollMode: 'MANUAL',
          network: { hostAddress: '127.0.0.1', hostPort: 30111, networkInterface: 'loopback' },
        },
        { receiptId: randomUUID(), checkpointId: randomUUID(), committedAt: completedAt },
        null,
        allow,
        rules,
        allow,
      );
      navigate('CMP-008::CTA::009');
    }
    const parent = navigate('CMP-007::CTA::004', command);
    const revisions = vector(parent.current);
    const child = createGmImportStore(
      db,
      () => ({
        ...scope,
        revisions,
        masterProfileId,
        masterAuthorityRevision: 0,
        parentEntryIdOrNull: command,
      }),
      () => completedAt,
    );
    const panel = child.openPanel(randomUUID())!;
    const dialog = child.openFinish(randomUUID(), panel.revision)!;
    expect(dialog.dialog).toBe('CMP-013');
    const before = loadCampaignCheckpoint(db, scope.campaignId);
    const preview = readCampaignFinishPreview(db, scope, allow, rules);
    expect(preview).toMatchObject({
      activeCopyCount: 0,
      totalCopyCount: 0,
      campaignRevision: before.stateRevision,
      effectiveVerifier: { privateVerifier: 'not-network-data' },
      masterProfileId,
      masterAuthorityRevision: 0,
    });
    const expectedRevisions = {
      ...revisions,
      projectionRevision: revisions.projectionRevision + dialog.revision,
    };
    const request = {
      campaignId: scope.campaignId,
      commandId: randomUUID(),
      expectedRevisions,
      expectedCampaignRevision: preview.campaignRevision,
      finalCheckpointHash: preview.finalCheckpointHash,
    };
    const ids = allocate();
    const commit = (guard: () => void = allow, afterCheckpoint?: () => void) =>
      commitCampaignFinish(db, scope, request, ids, allow, rules, guard, afterCheckpoint);
    return { p, db, scope, ids, before, request, oldConnection, commit };
  }
  it('reopens after the last write but before shutdown, fences earlier channels and replays one receipt without a new allocation', () => {
    const directory = mkdtempSync(join(tmpdir(), 'symbiosis-finish-'));
    directories.push(directory);
    const file = join(directory, 'campaign.sqlite');
    const { db, scope, ids, request, before, p, oldConnection, commit } = prepare(file);
    const receipt = {
      ...ids,
      commandId: request.commandId,
      campaignId: scope.campaignId,
      campaignRevision: before.stateRevision + 1,
      finalCheckpointHash: request.finalCheckpointHash,
    };
    expect(commit()).toEqual({ receipt, replayed: false });
    expect(() => readGmRequestReviewSource(db, scope, allow)).toThrow();
    expect(() => connect(p)).toThrow();
    expect(() =>
      commitHostedNetworkCommand(db, p.principal, submission(p, oldConnection), allow, allow),
    ).toThrow();
    expect(() => commitCampaignCheckpoint(db, scope.campaignId, allow)).toThrow(/archived/);
    const saved = loadCampaignCheckpoint(db, scope.campaignId);
    expect(saved).toEqual({
      ...before,
      stateRevision: before.stateRevision + 1,
      projectionRevision: before.projectionRevision + 1,
      actorVisibilityRevision: before.actorVisibilityRevision + 1,
      snapshotJson: before.snapshotJson.replace(
        '"lifecycleState":"PAUSED"',
        '"lifecycleState":"IMMUTABLE_ARCHIVE"',
      ),
    });
    expect(sha(saved.snapshotJson)).toBe(receipt.finalCheckpointHash);
    const bytes = db.prepare('SELECT * FROM campaign_finish').all();
    expect(bytes).toHaveLength(1);
    expect(JSON.stringify(bytes)).not.toContain('not-network-data');
    db.close();
    const reopened = open(file);
    const after = reopened.serialize();
    expect(readHostedPausedCampaignIds(reopened, allow)).toEqual([]);
    expect(readCampaignFinish(reopened, scope)).toMatchObject({ receipt, request });
    const guard = vi.fn(allow);
    const release = vi.fn(allow);
    expect(
      commitCampaignFinish(reopened, scope, request, allocate(), allow, rules, guard, release),
    ).toEqual({ receipt, replayed: true });
    expect(guard).toHaveBeenCalledWith(
      expect.objectContaining({ effectiveVerifier: { privateVerifier: 'not-network-data' } }),
      'REPLAY',
    );
    expect(release).not.toHaveBeenCalled();
    for (const changed of [
      { commandId: randomUUID() },
      { expectedCampaignRevision: 1 },
      { expectedRevisions: zero },
      { finalCheckpointHash: sha('unrelated checkpoint') },
    ]) {
      expect(() =>
        commitCampaignFinish(reopened, scope, { ...request, ...changed }, ids, allow, rules, allow),
      ).toThrow();
    }
    expect(() => readCampaignFinish(reopened, { ...scope, ownerDeviceId: randomUUID() })).toThrow();
    expect(loadCampaignCheckpoint(reopened, scope.campaignId)).toEqual(saved);
    expect(reopened.serialize().equals(after)).toBe(true);
    expect(() => returnFinishedCampaignToMenu(reopened, scope, randomUUID(), allow)).toThrow();
    expect(reopened.serialize().equals(after)).toBe(true);
    const lookup = (id: string) =>
      readReleasedFinishReceipt(reopened, scope.ownerDeviceId, scope.gmLocalContextId, id);
    const hasVisit = (contextId: string) =>
      hasFinishedGmVisit(reopened, scope.ownerDeviceId, contextId);
    expect(lookup(request.commandId)).toBeNull();
    expect(hasVisit(scope.gmLocalContextId)).toBe(false);
    const menu = returnFinishedCampaignToMenu(reopened, scope, receipt.archiveId, allow);
    const menuBytes = reopened.serialize();
    const archive = () =>
      readCampaignArchiveLibrary(
        reopened,
        scope.ownerDeviceId,
        scope.gmLocalContextId,
        allow,
        allow,
      );
    const expected = {
      masterAuthorityRevision: 0,
      archives: [
        {
          archiveId: ids.archiveId,
          campaignId: scope.campaignId,
          title: 'Published',
          completedAt,
          campaignRevision: saved.stateRevision,
          finalCheckpointHash: sha(saved.snapshotJson),
          archivedCopyCount: 0,
          totalCopyCount: 0,
          history: [],
        },
      ],
    };
    expect(archive()).toEqual(expected);
    expect(archive()).toEqual(expected);
    expect(reopened.serialize().equals(menuBytes)).toBe(true);
    expect(lookup(request.commandId)).toMatchObject({ scope, receipt, request });
    expect(lookup(randomUUID())).toBeNull();
    expect(hasVisit(scope.gmLocalContextId)).toBe(true);
    expect(hasVisit(randomUUID())).toBe(false);
    expect(readLaterFinishedVisit(reopened, scope)).toBeNull();
    expect(readCampaignCreationCursor(reopened, scope.gmLocalContextId)).toMatchObject({
      kind: 'MENU',
      formId: 'APP-011',
      revisions: vector(menu),
    });
    expect(readCampaignCreationLibraryState(reopened, scope.gmLocalContextId)).toEqual({
      draftCount: 0,
      pausedCampaignCount: 0,
    });
    expect(() => returnFinishedCampaignToMenu(reopened, scope, receipt.archiveId, allow)).toThrow();
    expect(reopened.prepare('SELECT * FROM campaign_finish').all()).toEqual(bytes);
    expect(loadCampaignCheckpoint(reopened, scope.campaignId)).toEqual(saved);
  });
  it('only lists the signed visit after exit and never opens a missing copy or a foreign archive', () => {
    const { db, scope, commit } = prepare();
    const { archiveId } = commit().receipt;
    const chosen = { ...scope, archiveId, masterAuthorityRevision: 0 };
    const list = () => readFinishedCampaignCharacters(db, chosen);
    const verify = vi.fn(unexpected);
    expect(list).toThrow('FOREIGN_OWNER');
    returnFinishedCampaignToMenu(db, scope, archiveId, allow);
    const pristine = db.serialize();
    expect(list()).toEqual([]);
    for (const selector of [
      chosen,
      { ...chosen, campaignId: randomUUID() },
      { ...chosen, archiveId: randomUUID() },
      { ...chosen, masterAuthorityRevision: 1 },
      { ...chosen, gmLocalContextId: randomUUID() },
      { ...chosen, ownerDeviceId: randomUUID() },
    ]) {
      if (selector !== chosen) expect(() => readFinishedCampaignCharacters(db, selector)).toThrow();
      expect(() =>
        readFinishedCampaignCharacterSource(db, selector, randomUUID(), verify),
      ).toThrow();
    }
    expect(verify).not.toHaveBeenCalled();
    expect(db.serialize().equals(pristine)).toBe(true);
    db.exec('DELETE FROM gm_import_head');
    const damaged = db.serialize();
    expect(list).toThrow();
    expect(db.serialize().equals(damaged)).toBe(true);
  });
  it.each([true, 30, 31, false] as const)('checks the active empty MENU on schema %s', (schema) => {
    const db = open(':memory:', schema),
      ownerDeviceId = bootstrapDeviceIdentity(db),
      masterProfileId = randomUUID(),
      gmLocalContextId = randomUUID();
    ensureLocalGmProfile(db, { ownerDeviceId, masterProfileId }, allow);
    createLocalGmContext(db, { ownerDeviceId, masterProfileId, gmLocalContextId }, allow);
    const before = db.serialize();
    expect(
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, unexpected, unexpected),
    ).toEqual({ masterAuthorityRevision: 0, archives: [] });
    expect(() =>
      readCampaignArchiveLibrary(db, randomUUID(), gmLocalContextId, allow, allow),
    ).toThrow('FOREIGN_OWNER');
    expect(db.serialize().equals(before)).toBe(true);
    createLocalGmContext(
      db,
      { ownerDeviceId, masterProfileId, gmLocalContextId: randomUUID() },
      allow,
    );
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, allow),
    ).toThrow('FOREIGN_OWNER');
  });
  it('orders equal timestamps by signed visits, shows final metadata and refuses an older coherent menu', () => {
    const { db, scope, commit } = prepare();
    const { ownerDeviceId, gmLocalContextId } = scope;
    const library = () =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, allow);
    const first = commit().receipt;
    expect(library).toThrow('UNAVAILABLE');
    const menu = returnFinishedCampaignToMenu(db, scope, first.archiveId, allow);
    const cursor = readCampaignCreationCursor(db, gmLocalContextId);
    const second = prepare(':memory:', { db, menu });
    const last = second.commit().receipt;
    expect(last.completedAt).toBe(first.completedAt);
    returnFinishedCampaignToMenu(db, second.scope, last.archiveId, allow);
    const before = db.serialize();
    const otherDevice = bootstrapDeviceIdentity(open());
    expect(otherDevice).not.toBe(ownerDeviceId);
    expect(() =>
      readCampaignArchiveLibrary(db, otherDevice, gmLocalContextId, unexpected, unexpected),
    ).toThrow('FOREIGN_OWNER');
    expect(library().archives).toEqual([
      {
        archiveId: last.archiveId,
        campaignId: second.scope.campaignId,
        title: 'Edited before Finish',
        completedAt,
        campaignRevision: 2,
        finalCheckpointHash: last.finalCheckpointHash,
        archivedCopyCount: 0,
        totalCopyCount: 0,
        history: [{ kind: 'SETTINGS', campaignRevision: 1 }],
      },
      expect.objectContaining({ archiveId: first.archiveId, title: 'Published', history: [] }),
    ]);
    expect(db.serialize().equals(before)).toBe(true);
    expect(() =>
      db.transaction(() => {
        db.exec("UPDATE campaign_lifecycle_event SET kind='PASSWORD'");
        expect(library).toThrow(CampaignArchiveIntegrityError);
        throw new Error('restore both archives');
      })(),
    ).toThrow('restore both archives');
    expect(db.serialize().equals(before)).toBe(true);
    // The signed second visit must not disappear behind the first one even
    // when the committed draft is its last link to this menu.
    expect(() =>
      db.transaction(() => {
        const id = second.scope.campaignId;
        db.prepare('DELETE FROM campaign_finish WHERE campaign_id=?').run(id);
        db.prepare('DELETE FROM campaign_private_owner WHERE campaign_id=?').run(id);
        db.prepare('DELETE FROM campaign_creation_command WHERE campaign_id=?').run(id);
        expect(library).toThrow(CampaignArchiveIntegrityError);
        expect(() => readHostedPausedCampaignIds(db, allow)).toThrow(CampaignArchiveIntegrityError);
        expect(readHostedCampaignStartup(db, allow)).toEqual({
          campaignIds: [],
          archiveUnavailable: true,
        });
        throw new Error('restore archive links');
      })(),
    ).toThrow('restore archive links');
    expect(db.serialize().equals(before)).toBe(true);
    db.prepare('UPDATE local_gm_context SET record_json=?,record_sha256=?').run(
      canonical(menu),
      sha(canonical(menu)),
    );
    db.prepare('UPDATE campaign_creation_cursor SET record_json=?,record_sha256=?').run(
      canonical(cursor),
      sha(canonical(cursor)),
    );
    expect(readCampaignCreationCursor(db, gmLocalContextId)).toEqual(cursor);
    expect(library).toThrow(CampaignArchiveIntegrityError);
  });
  const missingTerminalMarkers = `DELETE FROM campaign_finish;
    UPDATE campaign SET lifecycle_state='PAUSED';
    UPDATE campaign_checkpoint SET snapshot_json=replace(snapshot_json,
      '"lifecycleState":"IMMUTABLE_ARCHIVE"','"lifecycleState":"PAUSED"')`;
  it('does not publish an unexplained final revision even before leaving confirmation', () => {
    const { db, commit } = prepare();
    commit();
    db.exec(missingTerminalMarkers);
    const before = db.serialize();
    expect(readHostedCampaignStartup(db, allow)).toEqual({
      campaignIds: [],
      archiveUnavailable: true,
    });
    expect(db.serialize().equals(before)).toBe(true);
  });
  it('rejects a released campaign even when its checkpoint is rewound to creation', () => {
    const { db, scope, commit } = prepare();
    const { ownerDeviceId, gmLocalContextId } = scope;
    returnFinishedCampaignToMenu(db, scope, commit().receipt.archiveId, allow);
    db.exec(missingTerminalMarkers);
    db.exec(`UPDATE campaign SET stateRevision=0, projectionRevision=0, actorVisibilityRevision=0;
             UPDATE campaign_checkpoint SET stateRevision=0, projectionRevision=0, actorVisibilityRevision=0`);
    const before = db.serialize();
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, allow),
    ).toThrow(CampaignArchiveIntegrityError);
    expect(readHostedCampaignStartup(db, allow)).toEqual({
      campaignIds: [],
      archiveUnavailable: true,
    });
    expect(db.serialize().equals(before)).toBe(true);
  });
  it('never falls back to the first archive after the later visit loses its receipt and context indexes', () => {
    const { db, scope, commit } = prepare();
    const { ownerDeviceId, gmLocalContextId } = scope;
    const menu = returnFinishedCampaignToMenu(db, scope, commit().receipt.archiveId, allow);
    const second = prepare(':memory:', { db, menu });
    returnFinishedCampaignToMenu(db, second.scope, second.commit().receipt.archiveId, allow);
    const other = randomUUID();
    createLocalGmContext(
      db,
      { ownerDeviceId, masterProfileId: menu.masterProfileId, gmLocalContextId: other },
      allow,
    );
    const active = canonical({ ownerDeviceId, gmLocalContextId });
    db.prepare('UPDATE local_gm_active_context SET context_id=?,record_json=?,record_sha256=?').run(
      gmLocalContextId,
      active,
      sha(active),
    );
    const id = second.scope.campaignId;
    db.prepare('DELETE FROM campaign_finish WHERE campaign_id=?').run(id);
    db.prepare('UPDATE campaign_private_owner SET context_id=? WHERE campaign_id=?').run(other, id);
    db.prepare(
      'UPDATE campaign_draft SET context_id=? WHERE draft_id IN (SELECT draft_id FROM campaign_creation_command WHERE campaign_id=?)',
    ).run(other, id);
    const before = db.serialize();
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, allow),
    ).toThrow(CampaignArchiveIntegrityError);
    expect(db.serialize().equals(before)).toBe(true);
  });
  it('denies a damaged archive, changed origin or rejected baseline without disclosing partial data', () => {
    const { db, scope, commit } = prepare();
    const { ownerDeviceId, gmLocalContextId } = scope;
    const menu = returnFinishedCampaignToMenu(db, scope, commit().receipt.archiveId, allow);
    const baseline = vi.fn((version: string) => {
      if (version !== 'baseline') throw new Error('Unsupported baseline');
    });
    const library = () =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, baseline);
    const before = db.serialize();
    expect(library().archives).toHaveLength(1);
    expect(baseline).toHaveBeenCalledOnce();
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, unexpected, allow),
    ).toThrow(CampaignArchiveIntegrityError);
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, unexpected),
    ).toThrow(CampaignArchiveIntegrityError);
    expect(() =>
      readCampaignArchiveLibrary(db, ownerDeviceId, gmLocalContextId, allow, () => {
        db.exec('DELETE FROM local_gm_active_context');
      }),
    ).toThrow(CampaignArchiveIntegrityError);
    expect(db.serialize().equals(before)).toBe(true);
    for (const damage of [
      'DELETE FROM campaign_finish',
      'DELETE FROM campaign_private_owner',
      'DELETE FROM gm_import_head',
      "UPDATE campaign_creation_command SET journal_sha256=printf('%064d',0)",
      "UPDATE campaign_finish SET final_checkpoint_hash=printf('%064d',0)",
      "UPDATE campaign SET lifecycle_state='PAUSED'",
      "DELETE FROM campaign_finish; UPDATE campaign SET lifecycle_state='PAUSED'",
      missingTerminalMarkers,
      'UPDATE campaign_checkpoint SET stateRevision=stateRevision+1',
    ]) {
      expect(() =>
        db.transaction(() => {
          db.exec(damage);
          expect(library).toThrow(CampaignArchiveIntegrityError);
          expect(() => readHostedPausedCampaignIds(db, allow)).toThrow(
            CampaignArchiveIntegrityError,
          );
          expect(readHostedCampaignStartup(db, allow)).toEqual({
            campaignIds: [],
            archiveUnavailable: true,
          });
          throw new Error('restore archive');
        })(),
      ).toThrow('restore archive');
      expect(db.serialize().equals(before)).toBe(true);
    }
    expect(
      readHostedCampaignStartup(db, () => {
        db.exec('DELETE FROM local_gm_active_context');
      }),
    ).toEqual({ campaignIds: [], archiveUnavailable: true });
    expect(db.serialize().equals(before)).toBe(true);
    const other = randomUUID();
    createLocalGmContext(
      db,
      { ownerDeviceId, masterProfileId: menu.masterProfileId, gmLocalContextId: other },
      allow,
    );
    expect(library).toThrow('FOREIGN_OWNER');
    expect(readCampaignArchiveLibrary(db, ownerDeviceId, other, allow, allow).archives).toEqual([]);
    const active = canonical({ ownerDeviceId, gmLocalContextId });
    db.prepare('UPDATE local_gm_active_context SET context_id=?,record_json=?,record_sha256=?').run(
      gmLocalContextId,
      active,
      sha(active),
    );
    db.prepare('UPDATE campaign_private_owner SET context_id=?').run(other);
    db.prepare('UPDATE campaign_draft SET context_id=?').run(other);
    expect(library).toThrow(CampaignArchiveIntegrityError);
  });
  it('rejects stale inputs, duplicate IDs and a changed authority without writing a checkpoint or a release', () => {
    const { db, scope, ids, request, commit, before } = prepare();
    const original = db.serialize(),
      release = vi.fn(allow);
    for (const changed of [
      { expectedCampaignRevision: 1 },
      { finalCheckpointHash: sha('wrong') },
      { campaignId: randomUUID() },
    ]) {
      expect(() =>
        commitCampaignFinish(
          db,
          scope,
          { ...request, ...changed },
          ids,
          allow,
          rules,
          allow,
          release,
        ),
      ).toThrow();
    }
    for (const collision of [scope.campaignId, request.commandId, ids.checkpointId]) {
      expect(() =>
        commitCampaignFinish(
          db,
          scope,
          request,
          { ...ids, receiptId: collision },
          allow,
          rules,
          allow,
          release,
        ),
      ).toThrow();
    }
    expect(() => commit(unexpected, release)).toThrow();
    expect(() =>
      commit(() => {
        db.exec('DELETE FROM local_gm_active_context');
      }, release),
    ).toThrow();
    expect(release).not.toHaveBeenCalled();
    expect(() =>
      commit(allow, () => {
        throw new Error('lost seat release');
      }),
    ).toThrow();
    expect(() =>
      commit(allow, () => {
        db.exec("UPDATE campaign_finish SET completed_at='altered'");
      }),
    ).toThrow();
    expect(() =>
      commit(allow, () => {
        db.exec('DELETE FROM gm_import_head');
      }),
    ).toThrow();
    expect(db.serialize().equals(original)).toBe(true);
    expect(loadCampaignCheckpoint(db, scope.campaignId)).toEqual(before);
    expect(readCampaignFinish(db, scope)).toBeNull();
    expect(readHostedPausedCampaignIds(db, allow)).toEqual([scope.campaignId]);
  });
  it('rolls back a terminal version fenced during the seat release', () => {
    const { db, scope, commit } = prepare();
    const original = db.serialize();
    expect(() =>
      commit(allow, () => {
        fenceReplicaFailure(db, scope.campaignId);
      }),
    ).toThrow('UNAVAILABLE');
    expect(db.serialize().equals(original)).toBe(true);
    expect(readCampaignFinish(db, scope)).toBeNull();
  });
  it('rolls back failures, silent dropped writes and AFTER-trigger damage at each write boundary', () => {
    const { db, scope, commit, before } = prepare();
    for (const edge of [
      'UPDATE OF lifecycle_state ON campaign',
      'UPDATE OF stateRevision ON campaign',
      'INSERT ON campaign_finish',
      'UPDATE ON campaign_checkpoint',
    ]) {
      for (const [timing, effect] of [
        ['BEFORE', "SELECT RAISE(ABORT,'write refused')"],
        ['BEFORE', 'SELECT RAISE(IGNORE)'],
        ['AFTER', 'DELETE FROM gm_import_head'],
      ] as const) {
        db.exec(`CREATE TRIGGER reject_finish ${timing} ${edge} BEGIN ${effect}; END`);
        const original = db.serialize();
        expect(() => commit()).toThrow();
        expect(db.inTransaction).toBe(false);
        expect(db.serialize().equals(original)).toBe(true);
        db.exec('DROP TRIGGER reject_finish');
        expect(loadCampaignCheckpoint(db, scope.campaignId)).toEqual(before);
        expect(readCampaignFinish(db, scope)).toBeNull();
      }
    }
    expect(commit().replayed).toBe(false);
  });
  it('rejects direct revision changes and queue appends before they can alter the archive', () => {
    const { db, scope, commit } = prepare();
    const address = {
      campaignId: scope.campaignId,
      technicalSessionId: randomUUID(),
      controllingDeviceId: randomUUID(),
      claimingPlayerId: randomUUID(),
      controllerSeat: randomUUID(),
      registrationRevision: 1,
      label: 'Ива',
    };
    expect(readImportRecipient(db, address)).toBeNull();
    const { receipt } = commit();
    const revisionScope = { entity: 'campaign', entityId: scope.campaignId } as const;
    const original = db.serialize();
    expect(() => readImportRecipient(db, address)).toThrow(/GM character import is unavailable/);
    expect(readImportedClaims(db, scope.campaignId)).toEqual([]);
    for (const impact of [
      { stateChanged: true, projectionChanged: false, actorVisibilityChanged: false },
      { stateChanged: false, projectionChanged: true, actorVisibilityChanged: true },
      { stateChanged: false, projectionChanged: false, actorVisibilityChanged: false },
    ]) {
      expect(() => advanceRevisions(db, revisionScope, impact)).toThrow(/archived/);
      expect(db.serialize().equals(original)).toBe(true);
    }
    db.transaction(() => {
      expect(() =>
        appendGmRequestReviewEventInTransaction(db, scope, {
          eventId: randomUUID(),
          mutation: { kind: 'CONNECTION_REFRESH', connectionFactsSha256: '0'.repeat(64) },
        }),
      ).toThrow(/DRAFT_UNAVAILABLE/);
    }).immediate();
    expect(db.serialize().equals(original)).toBe(true);
    expect(readCampaignFinish(db, scope)).toMatchObject({ receipt });
    db.prepare('DELETE FROM campaign_finish WHERE campaign_id=?').run(scope.campaignId);
    const damaged = db.serialize();
    expect(() => readImportRecipient(db, address)).toThrow(/GM character import is unavailable/);
    expect(() =>
      advanceRevisions(db, revisionScope, {
        stateChanged: true,
        projectionChanged: true,
        actorVisibilityChanged: true,
      }),
    ).toThrow(/archived/);
    expect(db.serialize().equals(damaged)).toBe(true);
  });
  it('excludes the same peer pinned by a different host from campaign history', () => {
    const { p, db, scope, commit } = prepare();
    const { receipt } = commit();
    const hostOwnerDeviceId = randomUUID();
    const identity = p.principal.peerIdentity;
    const document = canonical({ hostOwnerDeviceId, identity });
    const unrelated = db
      .prepare('INSERT INTO hosted_network_peer VALUES (?,?,?,?,?)')
      .run(
        hostOwnerDeviceId,
        identity.ownerDeviceId,
        identity.keyFingerprintSha256,
        document,
        sha(document),
      );
    expect(unrelated.changes).toBe(1);
    expect(readCampaignFinish(db, scope)).toMatchObject({ receipt });
    expect(readHostedPausedCampaignIds(db, allow)).toEqual([]);
  });
  it('refuses altered archive evidence and an older coherent PAUSED snapshot without regaining authority', () => {
    const { db, scope, commit, before } = prepare();
    commit();
    const original = db.serialize();
    for (const mutate of [
      "UPDATE campaign_finish SET record_json=json_set(record_json,'$.receipt.completedAt','2025-01-01T00:00:00.000Z')",
      "UPDATE campaign_finish SET signature=replace(printf('%088d',0),'0','A')",
      'DELETE FROM campaign_finish',
      'DELETE FROM gm_import_head',
      'DELETE FROM hosted_network_command',
      "UPDATE hosted_network_peer SET key_fingerprint=printf('%064d',0)",
      'DELETE FROM hosted_network_peer',
      'UPDATE campaign_checkpoint SET stateRevision=stateRevision+1',
    ]) {
      expect(() =>
        db.transaction(() => {
          db.exec(mutate);
          expect(() => readCampaignFinish(db, scope)).toThrow();
          expect(() => readHostedPausedCampaignIds(db, allow)).toThrow();
          throw new Error('restore archive');
        })(),
      ).toThrow('restore archive');
      expect(db.serialize().equals(original)).toBe(true);
    }
    db.prepare(
      "UPDATE campaign SET lifecycle_state='PAUSED',stateRevision=0,projectionRevision=0,actorVisibilityRevision=0",
    ).run();
    db.prepare(
      'UPDATE campaign_checkpoint SET snapshot_json=?,stateRevision=0,projectionRevision=0,actorVisibilityRevision=0',
    ).run(before.snapshotJson);
    expect(loadCampaignCheckpoint(db, scope.campaignId)).toEqual(before);
    expect(() => readCampaignFinish(db, scope)).toThrow();
    expect(() => readHostedPausedCampaignIds(db, allow)).toThrow();
    expect(() => readGmRequestReviewSource(db, scope, allow)).toThrow();
    expect(() => commitCampaignCheckpoint(db, scope.campaignId, allow)).toThrow();
  });
});

describe('synchronous GM source composition', () => {
  it('matches fresh structural readers through two RETURN cycles and preserves exact old receipts', () => {
    const f = reviewStoreSetup(),
      { p } = f,
      scope = gmScope(p);
    const check = () => {
      const bytes = p.db.serialize();
      p.db
        .transaction(() => {
          const state = readGmRequestReviewViewStateInTransaction(p.db, scope);
          readGmAdmissionViewStateInTransaction(p.db, scope);
          verifyGmAdmissionSourceMirrorsInTransaction(p.db, scope);
          const cursor = readCampaignCreationCursor(p.db, scope.gmLocalContextId);
          expect(readGmRequestReviewStructureInTransaction(p.db, scope)).toEqual({ state, cursor });
        })
        .deferred();
      expect(p.db.serialize().equals(bytes)).toBe(true);
    };
    check();
    const original = commitAdmissionReviewOpenWithView(
      p.db,
      scope,
      f.input,
      allow,
      reviewStoreRules,
      f.seed,
      allow,
    );
    const firstReceipt = structuredClone(original.review.open.receipt);
    for (let cycle = 0; cycle < 2; cycle++) {
      check();
      const view = p.db
        .transaction(() => readGmAdmissionViewStateInTransaction(p.db, scope))
        .deferred().viewOrNull!;
      p.db
        .transaction(() =>
          returnGmAdmissionViewInTransaction(p.db, scope, {
            messageType: 'navigation.form-action',
            protocolVersion: 2,
            navigationRequestId: randomUUID(),
            sourceFormId: 'NET-018',
            actionKey: 'NET-018::CTA::001',
            expectedProjectionRevision: view.projectionRevision,
          }),
        )
        .immediate();
      check();
      if (cycle === 0) {
        const queue = readGmRequestReviewView(p.db, scope, allow)!;
        const reopened = commitAdmissionReviewOpenWithView(
          p.db,
          scope,
          {
            ...f.input,
            request: {
              ...f.input.request,
              commandId: randomUUID(),
              expectedRevisions: vector(queue),
            },
            receiptId: randomUUID(),
          },
          allow,
          reviewStoreRules,
          f.seed,
          allow,
        );
        expect(reopened.kind).toBe('RECOVERED');
        expect(reopened.review.open.receipt).toEqual(firstReceipt);
      }
    }
    const bytes = p.db.serialize();
    expect(
      commitAdmissionReviewOpenWithView(
        p.db,
        scope,
        f.input,
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      ).review.open.receipt,
    ).toEqual(firstReceipt);
    expect(p.db.serialize().equals(bytes)).toBe(true);
    const state = p.db
      .transaction(() => readGmRequestReviewViewStateInTransaction(p.db, scope))
      .deferred();
    expect(state.events.filter((e) => e.mutation.kind === 'ADMISSION_RETURN')).toHaveLength(2);
    const firstReturn = state.events.find((e) => e.mutation.kind === 'ADMISSION_RETURN')!;
    p.db.prepare('DELETE FROM gm_request_queue_event WHERE event_id=?').run(firstReturn.eventId);
    const damaged = p.db.serialize();
    expect(() =>
      p.db.transaction(() => readGmAdmissionViewStateInTransaction(p.db, scope)).deferred(),
    ).toThrow('CORRUPT_STORAGE');
    expect(() => readGmRequestReviewSource(p.db, scope, allow)).toThrow('CORRUPT_STORAGE');
    expect(p.db.serialize().equals(damaged)).toBe(true);
  });

  it.each(['campaign_lobby_head', 'campaign_lifecycle_head'] as const)(
    'checks an orphan %s even with empty queue and admission histories',
    (table) => {
      const p = setup(),
        scope = gmScope(p);
      p.db
        .transaction(() => {
          expect(readGmRequestReviewViewStateInTransaction(p.db, scope).events).toEqual([]);
          expect(readGmAdmissionViewStateInTransaction(p.db, scope).events).toEqual([]);
          readGmRequestReviewStructureInTransaction(p.db, scope);
        })
        .deferred();
      p.db.pragma('foreign_keys=OFF');
      try {
        p.db
          .prepare('INSERT INTO ' + table + ' VALUES (?,?,?,?)')
          .run(scope.campaignId, 1, randomUUID(), '0'.repeat(64));
      } finally {
        p.db.pragma('foreign_keys=ON');
      }
      const damaged = p.db.serialize();
      expect(() =>
        p.db.transaction(() => readGmRequestReviewStructureInTransaction(p.db, scope)).deferred(),
      ).toThrow('CORRUPT_STORAGE');
      expect(p.db.serialize().equals(damaged)).toBe(true);
    },
  );

  it('does not retain a verified queue across a write in the same transaction', () => {
    const p = setup(),
      scope = gmScope(p);
    enterQueue(p);
    p.db
      .transaction(() => {
        const first = readGmRequestReviewSource(p.db, scope, allow);
        expect(first.cursor.kind).toBe('QUEUE');
        const row = p.db.prepare('SELECT record_json FROM gm_request_queue_view').get() as {
          record_json: string;
        };
        const value = JSON.parse(row.record_json) as Record<string, unknown>;
        value['projectionRevision'] = Number(value['projectionRevision']) + 1;
        const json = canonical(value);
        p.db
          .prepare('UPDATE gm_request_queue_view SET record_json=?,record_sha256=?')
          .run(json, sha(json));
        const damaged = p.db.serialize();
        expect(() => readGmRequestReviewSource(p.db, scope, allow)).toThrow('CORRUPT_STORAGE');
        expect(p.db.serialize().equals(damaged)).toBe(true);
      })
      .immediate();
  });

  it('validates a different campaign cursor independently of the requested queue', () => {
    const p = setup(),
      scope = gmScope(p);
    enterQueue(p);
    const original = readGmRequestReviewSource(p.db, scope, allow);
    // Both campaigns use actual CREATE journals. Select the structurally valid menu cursor
    // to prepare a second campaign for this storage-only cross-campaign read boundary.
    const context = readLocalGmContext(p.db, 'context');
    const menu = {
      gmLocalContextId: context.gmLocalContextId,
      ownerDeviceId: context.ownerDeviceId,
      kind: 'MENU',
      formId: 'APP-011',
      targetId: context.gmLocalContextId,
      revisions: vector(context),
      targetSha256: sha(canonical(context)),
    };
    p.db
      .prepare(
        'UPDATE campaign_creation_cursor SET kind=?,target_id=?,form_id=?,record_json=?,record_sha256=?',
      )
      .run(menu.kind, menu.targetId, menu.formId, canonical(menu), sha(canonical(menu)));
    const second = setup(':memory:', false, { db: p.db, draftId: 'second-draft' });
    enterQueue(second);
    const secondCursor = readCampaignCreationCursor(p.db, 'context');
    const bytes = p.db.serialize();
    const source = readGmRequestReviewSource(p.db, scope, allow);
    expect(source.cursor).toEqual(secondCursor);
    expect(source.cursor.targetId).toBe(second.principal.campaignId);
    expect(source.viewOrNull).toEqual(original.viewOrNull);
    expect(source.queue).toEqual(original.queue);
    expect(p.db.serialize().equals(bytes)).toBe(true);
    p.db
      .prepare('UPDATE gm_request_queue_view SET record_sha256=? WHERE campaign_id=?')
      .run('0'.repeat(64), second.principal.campaignId);
    const damaged = p.db.serialize();
    expect(() => readGmRequestReviewSource(p.db, scope, allow)).toThrow('CORRUPT_STORAGE');
    expect(p.db.serialize().equals(damaged)).toBe(true);
  });

  it.each(['queue', 'admission', 'both'] as const)(
    'retains no-write refusal for %s corruption',
    (fault) => {
      const f = reviewStoreSetup(),
        { p } = f,
        scope = gmScope(p);
      commitAdmissionReviewOpenWithView(
        p.db,
        scope,
        f.input,
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      );
      readGmRequestReviewSource(p.db, scope, allow);
      for (const table of fault === 'both'
        ? ['gm_request_queue_view', 'gm_admission_view']
        : [fault === 'queue' ? 'gm_request_queue_view' : 'gm_admission_view']) {
        const row = p.db.prepare('SELECT record_json FROM ' + table).get() as {
          record_json: string;
        };
        const value = JSON.parse(row.record_json) as Record<string, unknown>;
        value['projectionRevision'] = Number(value['projectionRevision']) + 1;
        const json = canonical(value);
        p.db.prepare('UPDATE ' + table + ' SET record_json=?,record_sha256=?').run(json, sha(json));
      }
      const damaged = p.db.serialize();
      expect(() => readGmRequestReviewSource(p.db, scope, allow)).toThrow('CORRUPT_STORAGE');
      expect(p.db.serialize().equals(damaged)).toBe(true);
    },
  );

  it.each(['admission', 'request', 'both'] as const)(
    'preserves the public no-write refusal for %s malformed-source faults',
    (fault) => {
      const f = reviewStoreSetup(),
        { p } = f,
        scope = gmScope(p);
      commitAdmissionReviewOpenWithView(
        p.db,
        scope,
        f.input,
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      );
      readGmRequestReviewSource(p.db, scope, allow);
      if (fault !== 'request') {
        const row = p.db
          .prepare("SELECT event_id,record_json FROM gm_admission_view_event WHERE kind='ENTER'")
          .get() as { event_id: string; record_json: string };
        const document = JSON.parse(row.record_json) as { mutation: { kind: string } };
        document.mutation.kind = 'UNKNOWN';
        const json = canonical(document);
        p.db
          .prepare(
            'UPDATE gm_admission_view_event SET record_json=?,record_sha256=? WHERE event_id=?',
          )
          .run(json, sha(json), row.event_id);
      }
      if (fault !== 'admission')
        p.db
          .prepare('UPDATE hosted_device_request SET record_sha256=? WHERE request_id=?')
          .run('0'.repeat(64), f.submitted.requestId);
      const damaged = p.db.serialize();
      expect(() => readGmRequestReviewSource(p.db, scope, allow)).toThrow('CORRUPT_STORAGE');
      expect(p.db.serialize().equals(damaged)).toBe(true);
    },
  );

  it('observes the complete verified source in its read transaction without writes', () => {
    const p = setup(),
      scope = gmScope(p),
      expected = readGmRequestReviewSource(p.db, scope, allow);
    const before = p.db.serialize();
    const result = readGmRequestReviewSourceWith(p.db, scope, allow, (source, state) => {
      expect(p.db.inTransaction).toBe(true);
      expect(source).toEqual(expected);
      expect(state.events).toEqual([]);
      expect(Object.isFrozen(state)).toBe(true);
      expect(Object.isFrozen(state.events)).toBe(true);
      return source.queue.requests.length;
    });
    expect(result).toEqual({ source: expected, observed: expected.queue.requests.length });
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('provides detached immutable checked review state and rebuilds it after each write', () => {
    const p = setup(),
      scope = gmScope(p);
    enterQueue(p);
    const before = p.db.serialize();
    const first = readGmRequestReviewSourceWith(p.db, scope, allow, (source, state) => {
      expect(state.events.length).toBeGreaterThan(0);
      expect(state.viewOrNull).toEqual(source.viewOrNull);
      expect(state.viewOrNull).not.toBe(source.viewOrNull);
      expect(readGmRequestReviewEventsInTransaction(p.db, source)).toBe(state.events);
      const independent = readGmRequestReviewEventsInTransaction(p.db, { ...source });
      expect(independent).toEqual(state.events);
      expect(independent).not.toBe(state.events);
      expect(Object.isFrozen(state.events[0]!.view)).toBe(true);
      expect(Reflect.set(state.events[0]!.view, 'projectionRevision', 99)).toBe(false);
      return state;
    });
    const second = readGmRequestReviewSourceWith(p.db, scope, allow, (_source, state) => state);
    expect(second.observed).toEqual(first.observed);
    expect(second.observed).not.toBe(first.observed);
    expect(p.db.serialize().equals(before)).toBe(true);
    p.db.prepare('UPDATE gm_request_queue_view SET record_sha256=?').run('0'.repeat(64));
    expect(() =>
      p.db.transaction(() => readGmRequestReviewEventsInTransaction(p.db, first.source)).deferred(),
    ).toThrow('CORRUPT_STORAGE');
    const corrupt = p.db.serialize(),
      observe = vi.fn(() => null);
    expect(() => readGmRequestReviewSourceWith(p.db, scope, allow, observe)).toThrow(
      'CORRUPT_STORAGE',
    );
    expect(observe).not.toHaveBeenCalled();
    expect(p.db.serialize().equals(corrupt)).toBe(true);
  });
  it('refuses changed scope and invalidates the verified events immediately on a write', () => {
    const p = setup(),
      scope = gmScope(p);
    enterQueue(p);
    const before = p.db.serialize();
    expect(() =>
      readGmRequestReviewSourceWith(p.db, scope, allow, (source) => {
        Reflect.set(source.scope, 'campaignId', randomUUID());
        return readGmRequestReviewEventsInTransaction(p.db, source);
      }),
    ).toThrow('FOREIGN_OWNER');
    expect(() =>
      readGmRequestReviewSourceWith(p.db, scope, allow, (source) => {
        p.db.exec('UPDATE gm_request_queue_view SET record_sha256=record_sha256');
        return readGmRequestReviewEventsInTransaction(p.db, source);
      }),
    ).toThrow('SOURCE_CHANGED');
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it.each(['DML', 'DDL', 'PRAGMA', 'PROMISE'] as const)(
    'refuses and rolls back a %s observer',
    (kind) => {
      const p = setup();
      if (kind === 'DDL') {
        // SQLite does not journal unused freelist leaves (atomiccommit.html §7.3).
        p.db.exec('VACUUM');
        expect(p.db.pragma('freelist_count', { simple: true })).toBe(0);
      }
      const before = p.db.serialize();
      expect(() =>
        readGmRequestReviewSourceWith(p.db, gmScope(p), allow, () => {
          if (kind === 'DML') p.db.exec('UPDATE campaign SET lifecycle_state=lifecycle_state');
          else if (kind === 'DDL') p.db.exec('CREATE TABLE forbidden_observer_write(id INTEGER)');
          else if (kind === 'PRAGMA') p.db.pragma('user_version=73');
          else return Promise.resolve('not synchronous');
          return null;
        }),
      ).toThrow(/SOURCE_CHANGED/);
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('refuses foreign or corrupted source before invoking its observer', () => {
    const p = setup(),
      observe = vi.fn(() => null),
      scope = gmScope(p);
    const before = p.db.serialize();
    expect(() =>
      readGmRequestReviewSourceWith(
        p.db,
        { ...scope, ownerDeviceId: randomUUID() },
        allow,
        observe,
      ),
    ).toThrow();
    expect(observe).not.toHaveBeenCalled();
    expect(p.db.serialize().equals(before)).toBe(true);
    p.db.prepare('UPDATE campaign SET payload_json=?').run('{}');
    const corrupt = p.db.serialize();
    expect(() => readGmRequestReviewSourceWith(p.db, scope, allow, observe)).toThrow();
    expect(observe).not.toHaveBeenCalled();
    expect(p.db.serialize().equals(corrupt)).toBe(true);
  });
});

describe('NET-018 durable admission working copies', () => {
  it('detaches OPEN and EDIT request identities before callbacks while retaining exact-replay metadata semantics', () => {
    const f = reviewStoreSetup(),
      { p } = f,
      original = structuredClone(f.input);
    const opened = commitAdmissionReviewOpen(
      p.db,
      gmScope(p),
      f.input,
      allow,
      reviewStoreRules,
      (q) => {
        Reflect.set(f.input.request, 'commandId', randomUUID());
        f.input.receiptId = randomUUID();
        f.input.timestamp = 'changed';
        return f.seed(q);
      },
      allow,
    );
    expect(opened.review.open.request).toEqual(original.request);
    expect(opened.review.open.receipt.receiptId).toBe(original.receiptId);
    expect(opened.review.open.receipt.timestamp).toBe(original.timestamp);
    expect(
      commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        {
          ...original,
          receiptId: '',
          timestamp: '',
        },
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      ).review.open.receipt,
    ).toEqual(opened.review.open.receipt);
    const change = {
        request: {
          commandId: randomUUID(),
          admissionBatchId: opened.review.current.admissionBatchId,
          expectedReviewRevision: 0,
          intent: { kind: 'ALLOCATE_GROUP' as const },
        },
        receiptId: randomUUID(),
        timestamp: original.timestamp,
      },
      initial = structuredClone(change);
    const edited = commitAdmissionReviewEdit(
      p.db,
      gmScope(p),
      change,
      allow,
      reviewStoreRules,
      prepareReviewMutation,
      () => {
        change.request.commandId = randomUUID();
        change.receiptId = randomUUID();
        change.timestamp = 'changed';
      },
    );
    expect(edited.event.request).toEqual(initial.request);
    expect(edited.event.receiptId).toBe(initial.receiptId);
    expect(edited.event.timestamp).toBe(initial.timestamp);
    expect(
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        {
          ...initial,
          receiptId: '',
          timestamp: '',
        },
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        allow,
      ).event,
    ).toEqual(edited.event);
  });
  it.each(['object', 'array'] as const)(
    'rejects nested EDIT %s accessors without invoking them or changing storage',
    (kind) => {
      const f = reviewStoreSetup(),
        { p } = f,
        getter = vi.fn(() => {
          p.db.pragma('user_version = 19');
          return 'EDIT';
        }),
        opened = commitAdmissionReviewOpen(
          p.db,
          gmScope(p),
          f.input,
          allow,
          reviewStoreRules,
          f.seed,
          allow,
        );
      const intent = {
        kind: 'EDIT' as const,
        reviewCopyId: opened.review.current.copies[0]!.reviewCopyId,
        inputs: reviewStoreInputs(),
      };
      Object.defineProperty(
        kind === 'object' ? intent : intent.inputs.startingSkills.entries,
        kind === 'object' ? 'kind' : '0',
        { enumerable: true, get: getter },
      );
      const before = p.db.serialize();
      expect(() =>
        commitAdmissionReviewEdit(
          p.db,
          gmScope(p),
          {
            request: {
              commandId: randomUUID(),
              admissionBatchId: opened.review.current.admissionBatchId,
              expectedReviewRevision: 0,
              intent,
            },
            receiptId: randomUUID(),
            timestamp: f.input.timestamp,
          },
          allow,
          reviewStoreRules,
          prepareReviewMutation,
          allow,
        ),
      ).toThrow();
      expect(getter).not.toHaveBeenCalled();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it.each(['prepare', 'prepareMutation', 'reduce', 'historicalReduce'] as const)(
    'rejects a self-replacing %s result accessor inside its callback guard',
    (kind) => {
      const f = reviewStoreSetup(),
        { p } = f;
      const getter = vi.fn();
      const poison = <T extends object>(value: T, key: keyof T): T => {
        const old = value[key];
        Object.defineProperty(value, key, {
          enumerable: true,
          configurable: true,
          get: () => {
            getter();
            Object.defineProperty(value, key, { value: old, enumerable: true, configurable: true });
            p.db.pragma('user_version = 19');
            return old;
          },
        });
        return value;
      };
      let run: () => unknown;
      if (kind === 'prepare')
        run = () =>
          commitAdmissionReviewOpen(
            p.db,
            gmScope(p),
            f.input,
            allow,
            reviewStoreRules,
            (q) => poison(f.seed(q), 'requestId'),
            allow,
          );
      else {
        const opened = commitAdmissionReviewOpen(
            p.db,
            gmScope(p),
            f.input,
            allow,
            reviewStoreRules,
            f.seed,
            allow,
          ),
          change = {
            request: {
              commandId: randomUUID(),
              admissionBatchId: opened.review.current.admissionBatchId,
              expectedReviewRevision: 0,
              intent: { kind: 'ALLOCATE_GROUP' as const },
            },
            receiptId: randomUUID(),
            timestamp: f.input.timestamp,
          },
          rules: AdmissionReviewRules = {
            ...reviewStoreRules,
            reduce: (...args) => poison(reviewStoreRules.reduce(...args), 'requestId'),
          };
        if (kind === 'historicalReduce') {
          commitAdmissionReviewEdit(
            p.db,
            gmScope(p),
            change,
            allow,
            reviewStoreRules,
            prepareReviewMutation,
            allow,
          );
          run = () =>
            readAdmissionReview(
              p.db,
              gmScope(p),
              opened.review.current.admissionBatchId,
              allow,
              rules,
            );
        } else
          run = () =>
            commitAdmissionReviewEdit(
              p.db,
              gmScope(p),
              change,
              allow,
              kind === 'reduce' ? rules : reviewStoreRules,
              (intent) =>
                kind === 'prepareMutation'
                  ? poison(prepareReviewMutation(intent), 'kind')
                  : prepareReviewMutation(intent),
              allow,
            );
      }
      const before = p.db.serialize();
      expect(run).toThrow();
      expect(getter).not.toHaveBeenCalled();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('opens once, replays the original receipt with newer review, and restores after SQLite reopen without campaign copies', () => {
    const directory = mkdtempSync(join(tmpdir(), 'admission-review-'));
    directories.push(directory);
    const filename = join(directory, 'db.sqlite'),
      f = reviewStoreSetup(filename),
      { p } = f;
    const campaign = snapshot(p.db),
      beforeSubmit = readHostedNetworkCommand(p.db, p.principal, f.submitted.commandId, allow);
    const prepare = vi.fn(f.seed),
      opened = commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        f.input,
        allow,
        reviewStoreRules,
        prepare,
        allow,
      );
    expect(opened.kind).toBe('CREATED');
    expect(prepare).toHaveBeenCalledTimes(1);
    const change = {
      request: {
        commandId: randomUUID(),
        admissionBatchId: opened.review.current.admissionBatchId,
        expectedReviewRevision: 0,
        intent: {
          kind: 'ALLOCATE_ITEM' as const,
          reviewCopyId: opened.review.current.copies[0]!.reviewCopyId,
        },
      },
      receiptId: randomUUID(),
      timestamp: f.input.timestamp,
    };
    const allocate = vi.fn(prepareReviewMutation),
      edited = commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        change,
        allow,
        reviewStoreRules,
        allocate,
        allow,
      );
    const before = p.db.serialize();
    const replay = commitAdmissionReviewOpen(
      p.db,
      gmScope(p),
      f.input,
      allow,
      reviewStoreRules,
      prepare,
      allow,
    );
    expect(replay.kind).toBe('REPLAYED');
    expect(replay.review.open.receipt).toEqual(opened.review.open.receipt);
    expect(replay.review.current).toEqual(edited.review.current);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(() =>
      commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        { ...f.input, request: { ...f.input.request, commandId: randomUUID() } },
        allow,
        reviewStoreRules,
        prepare,
        allow,
      ),
    ).toThrow('STALE_REVISION');
    const currentView = readGmRequestReviewView(p.db, gmScope(p), allow)!;
    const recovered = commitAdmissionReviewOpen(
      p.db,
      gmScope(p),
      {
        ...f.input,
        request: {
          ...f.input.request,
          commandId: randomUUID(),
          expectedRevisions: {
            stateRevision: currentView.stateRevision,
            projectionRevision: currentView.projectionRevision,
            actorVisibilityRevision: currentView.actorVisibilityRevision,
          },
        },
      },
      allow,
      reviewStoreRules,
      prepare,
      allow,
    );
    expect(recovered.kind).toBe('RECOVERED');
    expect(recovered.review.open.receipt).toEqual(opened.review.open.receipt);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(
      commitAdmissionReviewEdit(p.db, gmScope(p), change, allow, reviewStoreRules, allocate, allow)
        .event,
    ).toEqual(edited.event);
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(() =>
      commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        { ...f.input, request: { ...f.input.request, commandId: change.request.commandId } },
        allow,
        reviewStoreRules,
        prepare,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(snapshot(p.db)).toEqual(campaign);
    expect(readHostedNetworkCommand(p.db, p.principal, f.submitted.commandId, allow)).toEqual(
      beforeSubmit,
    );
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM campaign_character_copy').get()).toEqual({
      n: 0,
    });
    expect(
      readHostedDeviceRequestCurrent(p.db, p.principal, f.submitted.requestId, allow).requestStatus,
    ).toBe('IN_REVIEW');
    p.db.close();
    const reopened = open(filename);
    expect(
      readAdmissionReview(
        reopened,
        gmScope(p),
        opened.review.current.admissionBatchId,
        allow,
        reviewStoreRules,
      ).current,
    ).toEqual(edited.review.current);
    expect(
      commitAdmissionReviewEdit(
        reopened,
        gmScope(p),
        change,
        allow,
        reviewStoreRules,
        allocate,
        allow,
      ).event,
    ).toEqual(edited.event);
    expect(allocate).toHaveBeenCalledTimes(1);
  });
  it.each(['verifyInitial', 'prepare', 'reduce', 'prepareMutation'] as const)(
    'refuses an actual async %s callback before invocation and preserves zero writes after microtasks',
    async (kind) => {
      const f = reviewStoreSetup(),
        { p } = f;
      const opened =
        kind === 'reduce' || kind === 'prepareMutation'
          ? commitAdmissionReviewOpen(
              p.db,
              gmScope(p),
              f.input,
              allow,
              reviewStoreRules,
              f.seed,
              allow,
            )
          : null;
      let called = 0;
      const wrong = async () => {
        called++;
        await setImmediate();
        p.db.pragma('user_version=77');
        throw new Error('async callback must not run');
      };
      const before = p.db.serialize();
      if (opened === null) {
        const rules =
          kind === 'verifyInitial'
            ? { ...reviewStoreRules, verifyInitial: wrong }
            : reviewStoreRules;
        const prepare = kind === 'prepare' ? (wrong as unknown as typeof f.seed) : f.seed;
        expect(() =>
          commitAdmissionReviewOpen(p.db, gmScope(p), f.input, allow, rules, prepare, allow),
        ).toThrow('INVALID_INPUT');
      } else {
        const rules =
          kind === 'reduce'
            ? { ...reviewStoreRules, reduce: wrong as unknown as AdmissionReviewRules['reduce'] }
            : reviewStoreRules;
        const prepare =
          kind === 'prepareMutation'
            ? (wrong as unknown as typeof prepareReviewMutation)
            : prepareReviewMutation;
        expect(() =>
          commitAdmissionReviewEdit(
            p.db,
            gmScope(p),
            {
              request: {
                commandId: randomUUID(),
                admissionBatchId: opened.review.current.admissionBatchId,
                expectedReviewRevision: 0,
                intent: { kind: 'ALLOCATE_GROUP' },
              },
              receiptId: randomUUID(),
              timestamp: f.input.timestamp,
            },
            allow,
            rules,
            prepare,
            allow,
          ),
        ).toThrow('INVALID_INPUT');
      }
      await setImmediate();
      expect(called).toBe(0);
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('refuses and consumes a promise returned by a synchronous callback without committing its synchronous writes', async () => {
    const f = reviewStoreSetup(),
      { p } = f,
      before = p.db.serialize();
    expect(() =>
      commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        f.input,
        allow,
        reviewStoreRules,
        () => {
          p.db.pragma('user_version=77');
          return Promise.reject(
            new Error('invalid asynchronous preparation'),
          ) as unknown as AdmissionReviewState;
        },
        allow,
      ),
    ).toThrow();
    await setImmediate();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('rejects an arbitrary thenable without assimilating it or executing deferred writes', async () => {
    const f = reviewStoreSetup(),
      { p } = f,
      before = p.db.serialize();
    let called = 0;
    const thenable = {
      then: (resolve: () => void) => {
        called++;
        p.db.pragma('user_version=77');
        resolve();
      },
    };
    expect(() =>
      commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        f.input,
        allow,
        reviewStoreRules,
        () => thenable as unknown as AdmissionReviewState,
        allow,
      ),
    ).toThrow('INVALID_INPUT');
    await setImmediate();
    expect(called).toBe(0);
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('rejects stale edits, changed/foreign replay and late encoding failure with zero writes, then revokes edits on preliminary rejection', () => {
    const f = reviewStoreSetup(),
      { p } = f,
      opened = commitAdmissionReviewOpen(
        p.db,
        gmScope(p),
        f.input,
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      );
    const change = {
      request: {
        commandId: randomUUID(),
        admissionBatchId: opened.review.current.admissionBatchId,
        expectedReviewRevision: 0,
        intent: { kind: 'ALLOCATE_GROUP' as const },
      },
      receiptId: randomUUID(),
      timestamp: f.input.timestamp,
    };
    let before = p.db.serialize();
    expect(() =>
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        change,
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        (r) => {
          if (r.current.reviewRevision > 0) throw new Error('encoding rejected');
        },
      ),
    ).toThrow();
    expect(p.db.serialize().equals(before)).toBe(true);
    const edited = commitAdmissionReviewEdit(
      p.db,
      gmScope(p),
      change,
      allow,
      reviewStoreRules,
      prepareReviewMutation,
      allow,
    );
    before = p.db.serialize();
    expect(() =>
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        { ...change, request: { ...change.request, commandId: randomUUID() } },
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        allow,
      ),
    ).toThrow('STALE_REVISION');
    expect(() =>
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        { ...change, request: { ...change.request, expectedReviewRevision: 1 } },
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() =>
      commitAdmissionReviewOpen(
        p.db,
        { ...gmScope(p), ownerDeviceId: randomUUID() },
        f.input,
        allow,
        reviewStoreRules,
        f.seed,
        allow,
      ),
    ).toThrow('FOREIGN_OWNER');
    expect(p.db.serialize().equals(before)).toBe(true);
    selectRequest(p, f.submitted.requestId, 'Требуются исправления');
    commitGmDeviceRequestDecision(
      p.db,
      gmScope(p),
      decisionInput(p, f.submitted.requestId, true),
      allow,
      allow,
    );
    const revoked = readAdmissionReview(
      p.db,
      gmScope(p),
      opened.review.current.admissionBatchId,
      allow,
      reviewStoreRules,
    );
    expect(revoked.editable).toBe(false);
    before = p.db.serialize();
    expect(() =>
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        {
          ...change,
          request: {
            ...change.request,
            commandId: randomUUID(),
            expectedReviewRevision: edited.review.current.reviewRevision,
          },
        },
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        allow,
      ),
    ).toThrow('STALE_REVISION');
    const replay = commitAdmissionReviewEdit(
      p.db,
      gmScope(p),
      change,
      allow,
      reviewStoreRules,
      prepareReviewMutation,
      allow,
    );
    expect(replay.event).toEqual(edited.event);
    expect(replay.review.editable).toBe(false);
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it.each(['head', 'event', 'identity', 'source', 'missing-history'] as const)(
    'fails closed on %s corruption even when outer record hashes are recomputed',
    (target) => {
      const f = reviewStoreSetup(),
        { p } = f,
        opened = commitAdmissionReviewOpen(
          p.db,
          gmScope(p),
          f.input,
          allow,
          reviewStoreRules,
          f.seed,
          allow,
        ),
        batchId = opened.review.current.admissionBatchId;
      commitAdmissionReviewEdit(
        p.db,
        gmScope(p),
        {
          request: {
            commandId: randomUUID(),
            admissionBatchId: batchId,
            expectedReviewRevision: 0,
            intent: { kind: 'ALLOCATE_GROUP' },
          },
          receiptId: randomUUID(),
          timestamp: f.input.timestamp,
        },
        allow,
        reviewStoreRules,
        prepareReviewMutation,
        allow,
      );
      if (target === 'missing-history')
        p.db
          .prepare('DELETE FROM campaign_admission_event WHERE admission_batch_id=?')
          .run(batchId);
      else {
        const table =
          target === 'head'
            ? 'campaign_admission_head'
            : target === 'event'
              ? 'campaign_admission_event'
              : target === 'identity'
                ? 'campaign_admission_identity'
                : 'campaign_admission_batch';
        const value = JSON.parse(
          (
            p.db
              .prepare(`SELECT record_json FROM ${table} WHERE admission_batch_id=? LIMIT 1`)
              .get(batchId) as { record_json: string }
          ).record_json,
        ) as Record<string, unknown>;
        if (target === 'head') value['reviewRevision'] = 50;
        else if (target === 'event') value['afterStateSha256'] = 'f'.repeat(64);
        else if (target === 'identity') value['reviewCopyIdOrNull'] = randomUUID();
        else value['submittedBatchSha256'] = 'f'.repeat(64);
        const text = canonical(value);
        p.db
          .prepare(`UPDATE ${table} SET record_json=?,record_sha256=? WHERE admission_batch_id=?`)
          .run(text, sha(text), batchId);
      }
      const before = p.db.serialize();
      expect(() =>
        readAdmissionReview(p.db, gmScope(p), batchId, allow, reviewStoreRules),
      ).toThrow();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
});
describe('GM request review persistence', () => {
  it('reads the owned current from the fully verified queue and refuses another pinned owner', () => {
    const p = setup(),
      opening = connect(p),
      input = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    enterQueue(p);
    selectRequest(p, input.requestId);
    commitGmDeviceRequestDecision(
      p.db,
      gmScope(p),
      decisionInput(p, input.requestId),
      allow,
      allow,
    );
    const before = p.db.serialize();
    expect(readHostedDeviceRequestCurrent(p.db, p.principal, input.requestId, allow)).toEqual(
      readGmDeviceRequestQueue(p.db, gmScope(p), allow).requests[0],
    );
    const key = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    const foreign = {
      db: p.db,
      principal: {
        ...p.principal,
        peerIdentity: {
          ...p.principal.peerIdentity,
          ownerDeviceId: randomUUID(),
          publicKeySpkiBase64: key.toString('base64'),
          keyFingerprintSha256: sha(key),
        },
      },
    };
    connect(foreign);
    const pinned = p.db.serialize();
    expect(() =>
      readHostedDeviceRequestCurrent(p.db, foreign.principal, input.requestId, allow),
    ).toThrow('FOREIGN_OWNER');
    expect(() => readHostedDeviceRequestCurrent(p.db, p.principal, randomUUID(), allow)).toThrow(
      'NOT_FOUND',
    );
    expect(p.db.serialize().equals(pinned)).toBe(true);
    expect(pinned.equals(before)).toBe(false);
    p.db.prepare('UPDATE gm_request_queue_event SET record_sha256=?').run('0'.repeat(64));
    const corrupt = p.db.serialize();
    expect(() =>
      readHostedDeviceRequestCurrent(p.db, p.principal, input.requestId, allow),
    ).toThrow();
    expect(p.db.serialize().equals(corrupt)).toBe(true);
  });
  it('reports a technical view race as STALE_REVISION before any draft write', () => {
    const p = setup(),
      entry = enterQueue(p);
    commitGmRequestReviewConnectionRefresh(
      p.db,
      gmScope(p),
      { eventId: randomUUID(), connectionFactsSha256: sha('connected') },
      allow,
      allow,
    );
    const before = p.db.serialize();
    expect(() =>
      commitGmRequestReviewDraft(
        p.db,
        gmScope(p),
        {
          protocolVersion: 3,
          messageType: 'network.gm-request-draft.replace',
          draftUpdateId: randomUUID(),
          scope: {
            gmLocalContextId: 'context',
            campaignId: p.principal.campaignId,
            sourceFormId: 'NET-017',
          },
          expectedRevisions: vector(entry.current),
          expectedRequestQueueRevision: entry.current.requestQueueRevision,
          values: { selectedRequestIdOrNull: null, decisionReason: '' },
        },
        allow,
        allow,
      ),
    ).toThrow('STALE_REVISION');
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('persists connection presentation separately and refuses cross-family no-op IDs', () => {
    const p = setup(),
      entry = enterQueue(p),
      input = { eventId: randomUUID(), connectionFactsSha256: sha(canonical({ connected: [] })) };
    const observed: { hash: string | null; projectionRevision: number }[] = [];
    const result = commitGmRequestReviewConnectionRefresh(
      p.db,
      gmScope(p),
      input,
      allow,
      (source) => {
        observed.push({
          hash: source.connectionFactsSha256OrNull,
          projectionRevision: source.viewOrNull!.projectionRevision,
        });
      },
    );
    expect(observed).toEqual([
      { hash: null, projectionRevision: entry.current.projectionRevision },
      {
        hash: input.connectionFactsSha256,
        projectionRevision: entry.current.projectionRevision + 1,
      },
    ]);
    expect(result.current.stateRevision).toBe(entry.current.stateRevision);
    expect(result.current.projectionRevision).toBe(entry.current.projectionRevision + 1);
    expect(result.current.requestQueueRevision).toBe(0);
    const before = p.db.serialize();
    expect(commitGmRequestReviewConnectionRefresh(p.db, gmScope(p), input, allow, allow)).toEqual(
      result,
    );
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(() =>
      commitGmRequestReviewConnectionRefresh(
        p.db,
        gmScope(p),
        { ...input, eventId: 'creation-receipt' },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(before)).toBe(true);
    const deniedHash = sha('new authenticated connection snapshot');
    expect(() =>
      commitGmRequestReviewConnectionRefresh(
        p.db,
        gmScope(p),
        { eventId: randomUUID(), connectionFactsSha256: deniedHash },
        allow,
        (source) => {
          if (source.connectionFactsSha256OrNull === deniedHash)
            throw new Error('postwrite encoding refused');
        },
      ),
    ).toThrow();
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(() =>
      commitGmRequestReviewConnectionRefresh(
        p.db,
        gmScope(p),
        { eventId: randomUUID(), connectionFactsSha256: deniedHash },
        allow,
        (source) => {
          if (source.connectionFactsSha256OrNull === deniedHash)
            fenceReplicaFailure(p.db, p.principal.campaignId);
        },
      ),
    ).toThrow('UNAVAILABLE');
    expect(commitGmRequestReviewConnectionRefresh(p.db, gmScope(p), input, allow, allow)).toEqual(
      result,
    );
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('refuses existing CREATE identities and a corrupt current checkpoint before queue writes', () => {
    const p = setup(),
      opening = connect(p),
      input = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    const before = p.db.serialize();
    expect(() =>
      commitGmRequestReviewNavigation(
        p.db,
        gmScope(p),
        {
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId: 'create',
          sourceFormId: 'CMP-006',
          actionKey: 'CMP-006::CTA::002',
          expectedProjectionRevision: 0,
        },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(before)).toBe(true);
    enterQueue(p);
    selectRequest(p, input.requestId);
    const selected = p.db.serialize();
    expect(() =>
      commitGmDeviceRequestDecision(
        p.db,
        gmScope(p),
        { ...decisionInput(p, input.requestId), receiptId: 'creation-receipt' },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(selected)).toBe(true);
    const decision = decisionInput(p, input.requestId);
    p.db.prepare("UPDATE campaign_checkpoint SET snapshot_json='{}'").run();
    const corrupt = p.db.serialize();
    expect(() => readGmDeviceRequestQueue(p.db, gmScope(p), allow)).toThrow();
    expect(() => readGmRequestReviewView(p.db, gmScope(p), allow)).toThrow();
    expect(() => commitGmDeviceRequestDecision(p.db, gmScope(p), decision, allow, allow)).toThrow();
    expect(p.db.serialize().equals(corrupt)).toBe(true);
  });
  it('persists accept/reject separately, keeps SUBMIT and campaign birth bytes, and replays current after restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-review-'));
    directories.push(dir);
    const file = join(dir, 'db.sqlite'),
      p = setup(file),
      opening = connect(p),
      input = submission(p, opening);
    const original = commitHostedNetworkCommand(p.db, p.principal, input, allow, allow),
      birth = snapshot(p.db);
    const submitRow = p.db
      .prepare('SELECT * FROM hosted_network_command WHERE command_id=?')
      .get(input.commandId);
    const entry = enterQueue(p);
    selectRequest(p, input.requestId);
    const accept = decisionInput(p, input.requestId),
      accepted = commitGmDeviceRequestDecision(p.db, gmScope(p), accept, allow, allow);
    expect(accepted.command.receipt.result).toMatchObject({
      beforeRequestStatus: 'PENDING',
      afterRequestStatus: 'IN_REVIEW',
      requestRevision: 1,
      candidateSnapshotChecksums: input.batch.candidates.map((c) => c.descriptor.exportBytesSha256),
    });
    expect(snapshot(p.db)).toEqual(birth);
    expect(
      p.db.prepare('SELECT * FROM hosted_network_command WHERE command_id=?').get(input.commandId),
    ).toEqual(submitRow);
    selectRequest(p, input.requestId, 'Нужны исправления');
    const reject = decisionInput(p, input.requestId, true);
    const rejected = commitGmDeviceRequestDecision(p.db, gmScope(p), reject, allow, allow);
    expect(rejected.command.receipt.result.afterRequestStatus).toBe('REJECTED');
    const before = p.db.serialize(),
      replay = commitGmDeviceRequestDecision(p.db, gmScope(p), accept, allow, allow);
    expect(replay.command).toEqual(accepted.command);
    expect(replay.current).toEqual(rejected.current);
    expect(p.db.serialize().equals(before)).toBe(true);
    p.db.close();
    const reopened = { ...p, db: open(file) };
    expect(
      readHostedDeviceRequestCurrent(reopened.db, p.principal, input.requestId, allow)
        .requestStatus,
    ).toBe('REJECTED');
    expect(
      readHostedNetworkCommand(reopened.db, p.principal, input.commandId, allow)?.receipt,
    ).toEqual(original.receipt);
    const nav = commitGmRequestReviewNavigation(
      reopened.db,
      gmScope(p),
      entry.event.request as Parameters<typeof commitGmRequestReviewNavigation>[2],
      allow,
      allow,
    );
    expect(nav.event).toEqual(entry.event);
    expect(nav.current).toEqual(rejected.current);
    expect(snapshot(reopened.db)).toEqual(birth);
  });
  it('refuses network command and receipt identities in older GM context and draft writers without any write', () => {
    const p = setup(),
      opening = connect(p),
      input = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    const entry = enterQueue(p);
    selectRequest(p, input.requestId);
    const decision = commitGmDeviceRequestDecision(
      p.db,
      gmScope(p),
      decisionInput(p, input.requestId),
      allow,
      allow,
    );
    createLocalGmContext(
      p.db,
      {
        ownerDeviceId: p.principal.hostOwnerDeviceId,
        masterProfileId: 'profile',
        gmLocalContextId: 'another-context',
      },
      allow,
    );
    createCampaignDraft(
      p.db,
      {
        gmLocalContextId: 'another-context',
        campaignDraftId: 'another-draft',
        expectedRevisions: zero,
      },
      allow,
    );
    const draft = readCampaignDraft(p.db, 'another-context', 'another-draft'),
      before = p.db.serialize();
    if (entry.event.request.messageType !== 'navigation.form-action')
      throw new Error('Expected queue NAV');
    for (const id of [
      input.commandId,
      input.receiptId,
      decision.command.receipt.commandId,
      decision.command.receipt.receiptId,
      entry.event.request.navigationRequestId,
    ]) {
      expect(() =>
        createLocalGmContext(
          p.db,
          {
            ownerDeviceId: p.principal.hostOwnerDeviceId,
            masterProfileId: 'profile',
            gmLocalContextId: id,
          },
          allow,
        ),
      ).toThrow('IDEMPOTENCY_CONFLICT');
      expect(() =>
        commitCampaignDraftUpdate(
          p.db,
          {
            request: {
              messageType: 'campaign.draft.replace',
              protocolVersion: 3,
              draftUpdateId: id,
              scope: {
                gmLocalContextId: 'another-context',
                campaignDraftId: 'another-draft',
                sourceFormId: 'CMP-001',
              },
              expectedDraftRevision: draft.draftRevision,
              expectedRevisions: vector(draft),
              variant: 'METADATA',
              values: { title: 'Changed', description: null, art: null },
            },
          },
          allow,
        ),
      ).toThrow('IDEMPOTENCY_CONFLICT');
      expect(p.db.serialize().equals(before)).toBe(true);
    }
  });
  it.each(['CANCEL', 'DECISION'] as const)(
    'serializes the %s winner and does not write the losing action',
    (winner) => {
      const p = setup(),
        opening = connect(p),
        input = submission(p, opening);
      commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
      enterQueue(p);
      selectRequest(p, input.requestId);
      const decision = decisionInput(p, input.requestId),
        cancel: Extract<HostedNetworkInput, { operation: 'CANCEL' }> = {
          operation: 'CANCEL',
          commandId: randomUUID(),
          receiptId: randomUUID(),
          requestId: input.requestId,
          technicalSessionId: input.technicalSessionId,
          expectedRequestRevision: 0,
          reason: 'Отмена',
          semanticBodyJson: canonical({ reason: 'Отмена' }),
        };
      if (winner === 'CANCEL') commitHostedNetworkCommand(p.db, p.principal, cancel, allow, allow);
      else commitGmDeviceRequestDecision(p.db, gmScope(p), decision, allow, allow);
      const before = p.db.serialize();
      expect(() =>
        winner === 'CANCEL'
          ? commitGmDeviceRequestDecision(p.db, gmScope(p), decision, allow, allow)
          : commitHostedNetworkCommand(p.db, p.principal, cancel, allow, allow),
      ).toThrow('STALE_REVISION');
      expect(p.db.serialize().equals(before)).toBe(true);
      const queue = readGmDeviceRequestQueue(p.db, gmScope(p), allow);
      expect(queue.requestQueueRevision).toBe(2);
      if (winner === 'CANCEL')
        expect(readGmRequestReviewView(p.db, gmScope(p), allow)?.values).toEqual({
          selectedRequestIdOrNull: null,
          decisionReason: '',
        });
    },
  );
  it('enriches an actual schema10 SUBMIT after forward migration and refuses changed binding', () => {
    const p = setup(':memory:', true),
      opening = connect(p),
      input = submission(p, opening),
      saved = commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    const original = p.db
      .prepare('SELECT * FROM hosted_network_command WHERE command_id=?')
      .get(input.commandId);
    applyMigrations(p.db);
    enterQueue(p);
    selectRequest(p, input.requestId);
    const before = p.db.serialize();
    expect(() =>
      commitGmDeviceRequestDecision(
        p.db,
        gmScope(p),
        decisionInput(p, input.requestId),
        allow,
        allow,
      ),
    ).toThrow('STALE_REVISION');
    expect(p.db.serialize().equals(before)).toBe(true);
    const request = {
      schemaVersion: 1 as const,
      operation: 'DEVICE_REQUEST_BIND_LANE' as const,
      commandId: randomUUID(),
      requestId: input.requestId,
      technicalSessionId: input.technicalSessionId,
      submitCommandId: input.commandId,
      batchSha256: input.batch.batchSha256,
      localControllerSeatId: randomUUID(),
    };
    const binding = commitHostedRequestLaneBinding(
      p.db,
      p.principal,
      { request, receiptId: randomUUID() },
      allow,
      allow,
    );
    expect(binding.current.requestRevision).toBe(0);
    expect(readGmDeviceRequestQueue(p.db, gmScope(p), allow).requestQueueRevision).toBe(2);
    expect(
      p.db.prepare('SELECT * FROM hosted_network_command WHERE command_id=?').get(input.commandId),
    ).toEqual(original);
    expect(readHostedNetworkCommand(p.db, p.principal, input.commandId, allow)?.receipt).toEqual(
      saved.receipt,
    );
    const bound = p.db.serialize();
    expect(() =>
      commitHostedRequestLaneBinding(
        p.db,
        p.principal,
        { request: { ...request, localControllerSeatId: randomUUID() }, receiptId: randomUUID() },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(bound)).toBe(true);
    expect(
      commitGmDeviceRequestDecision(
        p.db,
        gmScope(p),
        decisionInput(p, input.requestId),
        allow,
        allow,
      ).command.receipt.result.afterRequestStatus,
    ).toBe('IN_REVIEW');
  });
  it.each(['false', 'promise', 'write'] as const)(
    'rejects %s from the trusted baseline guard without committing',
    (kind) => {
      const p = setup(),
        opening = connect(p),
        original = submission(p, opening),
        input = {
          ...original,
          batch: withBatchHash({
            ...original.batch,
            candidates: original.batch.candidates.map((c) => ({
              ...c,
              descriptor: { ...c.descriptor, baselineVersion: 'historic-approved' },
            })),
          }),
        };
      const before = p.db.serialize();
      const guard: HostedCandidateBaselineGuard =
        kind === 'false'
          ? () => false
          : kind === 'promise'
            ? () => Promise.resolve()
            : () => {
                p.db.prepare("UPDATE campaign SET lifecycle_state='PAUSED'").run();
              };
      expect(() =>
        commitHostedNetworkCommand(p.db, p.principal, input, allow, allow, guard),
      ).toThrow();
      expect(p.db.serialize().equals(before)).toBe(true);
      expect(() => commitHostedNetworkCommand(p.db, p.principal, input, allow, allow)).toThrow(
        'UNAVAILABLE',
      );
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('uses the explicit synchronous baseline resolver on apply and replay', () => {
    const p = setup(),
      opening = connect(p),
      original = submission(p, opening),
      input = {
        ...original,
        batch: withBatchHash({
          ...original.batch,
          candidates: original.batch.candidates.map((c) => ({
            ...c,
            descriptor: { ...c.descriptor, baselineVersion: 'historic-approved' },
          })),
        }),
      };
    const guard = vi.fn<HostedCandidateBaselineGuard>((source) => {
      if (
        source.campaign.baselineVersion !== 'baseline' ||
        source.candidateBaselineVersion !== 'historic-approved'
      )
        throw new Error('unapproved');
    });
    const saved = commitHostedNetworkCommand(p.db, p.principal, input, allow, allow, guard);
    expect(guard).toHaveBeenCalled();
    const before = p.db.serialize();
    expect(commitHostedNetworkCommand(p.db, p.principal, input, allow, allow, guard)).toEqual(
      saved,
    );
    expect(p.db.serialize().equals(before)).toBe(true);
    expect(guard.mock.calls.some(([, phase]) => phase === 'REPLAY')).toBe(true);
  });
  it('rolls back a decision and all queue heads if a trigger mutates campaign state', () => {
    const p = setup(),
      opening = connect(p),
      input = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    enterQueue(p);
    selectRequest(p, input.requestId);
    p.db.exec(
      "CREATE TRIGGER review_sabotage AFTER INSERT ON hosted_device_request_decision BEGIN UPDATE campaign SET payload_json='{}'; END",
    );
    // Compact only this fault fixture before its unchanged byte-exact rollback assertion.
    p.db.exec('VACUUM');
    expect(p.db.pragma('freelist_count', { simple: true })).toBe(0);
    const before = p.db.serialize();
    expect(() =>
      commitGmDeviceRequestDecision(
        p.db,
        gmScope(p),
        decisionInput(p, input.requestId),
        allow,
        allow,
      ),
    ).toThrow();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
});

describe('hosted network session and addressed request journal', () => {
  it('accepts an existing opaque attempt identity and rejects a hidden pending row before a second submit', () => {
    const p = setup(),
      header = readHostedCurrentPausedCampaign(p.db, p.principal.campaignId, allow);
    const opening = commitHostedNetworkCommand(
      p.db,
      p.principal,
      {
        operation: 'OPEN',
        commandId: 'opaque-open',
        receiptId: 'opaque-receipt',
        attemptId: 'legacy:attempt-id',
        technicalSessionId: randomUUID(),
        campaignProof: {
          campaignId: header.campaignId,
          revisions: vector(header),
          checkpointSha256: header.checkpointSha256,
        },
        semanticBodyJson: canonical({ attemptId: 'legacy:attempt-id' }),
      },
      allow,
      allow,
    );
    expect(readHostedConnectionAttempt(p.db, p.principal, 'legacy:attempt-id', allow)).toEqual(
      opening,
    );
    const first = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, first, allow, allow);
    p.db
      .prepare('UPDATE hosted_device_request SET closed=1 WHERE request_id=?')
      .run(first.requestId);
    const before = p.db.serialize(),
      guard = vi.fn(allow);
    expect(() =>
      commitHostedNetworkCommand(p.db, p.principal, submission(p, opening), allow, guard),
    ).toThrow('CORRUPT_STORAGE');
    expect(guard).not.toHaveBeenCalled();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('checks existing peer continuity before returning absent commands or attempts', () => {
    const p = setup(),
      unknownCommandId = randomUUID(),
      unknownAttemptId = randomUUID();
    expect(readHostedNetworkCommand(p.db, p.principal, unknownCommandId, allow)).toBeNull();
    expect(readHostedConnectionAttempt(p.db, p.principal, unknownAttemptId, allow)).toBeNull();
    connect(p);
    const key = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    const changed: HostedNetworkPrincipal = {
      ...p.principal,
      peerIdentity: {
        ...p.principal.peerIdentity,
        publicKeySpkiBase64: key.toString('base64'),
        keyFingerprintSha256: sha(key),
      },
    };
    const before = p.db.serialize();
    expect(() => readHostedNetworkCommand(p.db, changed, unknownCommandId, allow)).toThrow(
      'KEY_CONFLICT',
    );
    expect(() => readHostedConnectionAttempt(p.db, changed, unknownAttemptId, allow)).toThrow(
      'KEY_CONFLICT',
    );
    expect(readHostedNetworkCommand(p.db, p.principal, unknownCommandId, allow)).toBeNull();
    expect(readHostedConnectionAttempt(p.db, p.principal, unknownAttemptId, allow)).toBeNull();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it('opens at most one session, restores the same attempt and never alters the campaign aggregate', () => {
    const p = setup(),
      before = snapshot(p.db),
      opened = connect(p),
      after = p.db.serialize();
    expect(opened.receipt).toMatchObject({
      operation: 'OPEN',
      session: { ...zero, connectionRevision: 0 },
    });
    expect(
      readHostedConnectionAttempt(
        p.db,
        p.principal,
        opened.input.operation === 'OPEN' ? opened.input.attemptId : 'bad',
        allow,
      ),
    ).toEqual(opened);
    expect(commitHostedNetworkCommand(p.db, p.principal, opened.input, allow, allow)).toEqual(
      opened,
    );
    expect(p.db.serialize().equals(after)).toBe(true);
    expect(() =>
      commitHostedNetworkCommand(
        p.db,
        p.principal,
        { ...opened.input, commandId: randomUUID(), receiptId: randomUUID() },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(after)).toBe(true);
    expect(snapshot(p.db)).toEqual(before);
  });
  it('captures immutable PENDING, cancels exactly once, and replays original SUBMIT alongside current closed request after reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'hosted-request-'));
    directories.push(directory);
    const filename = join(directory, 'host.sqlite'),
      p = setup(filename),
      opening = connect(p),
      input = submission(p, opening),
      before = snapshot(p.db);
    const submitted = commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    const cancel: HostedNetworkInput = {
      operation: 'CANCEL',
      commandId: randomUUID(),
      receiptId: randomUUID(),
      requestId: input.requestId,
      technicalSessionId: input.technicalSessionId,
      expectedRequestRevision: 0,
      reason: 'Changed selection',
      semanticBodyJson: canonical({ cancel: input.requestId }),
    };
    const cancelled = commitHostedNetworkCommand(p.db, p.principal, cancel, allow, allow);
    expect(cancelled.current).toMatchObject({
      stateRevision: 1,
      projectionRevision: 1,
      actorVisibilityRevision: 0,
      requestRevision: 1,
      closureOrNull: { reason: 'Changed selection' },
    });
    const bytes = p.db.serialize();
    expect(commitHostedNetworkCommand(p.db, p.principal, cancel, allow, allow)).toEqual(cancelled);
    expect(p.db.serialize().equals(bytes)).toBe(true);
    expect(snapshot(p.db)).toEqual(before);
    p.db.close();
    const db = open(filename);
    const replay = commitHostedNetworkCommand(db, p.principal, input, allow, allow);
    expect(replay.receipt).toEqual(submitted.receipt);
    expect(replay.current).toEqual(cancelled.current);
    expect(readHostedDeviceRequest(db, p.principal, input.requestId, allow)).toEqual(
      cancelled.current,
    );
    expect(() =>
      commitHostedNetworkCommand(
        db,
        p.principal,
        { ...cancel, commandId: randomUUID(), receiptId: randomUUID() },
        allow,
        allow,
      ),
    ).toThrow('STALE_REVISION');
  });
  it.each([22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33] as const)(
    'rejects a v1 batch on schema %s without writes',
    (version) => {
      const p = setup(':memory:', version === 33 ? false : version),
        opening = connect(p),
        request = submission(p, opening);
      expect(p.db.prepare('SELECT MAX(version) AS version FROM schema_migration').get()).toEqual({
        version,
      });
      const { schemaVersion: _version, localControllerSeatId: _seat, ...legacy } = request.batch;
      const before = p.db.serialize();
      expect(() =>
        commitHostedNetworkCommand(
          p.db,
          p.principal,
          { ...request, batch: withBatchHash(legacy) },
          allow,
          allow,
        ),
      ).toThrow('INVALID_INPUT');
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('allows a replacement submission after a reviewed rejection on schema 15', () => {
    const p = setup(),
      opening = connect(p),
      original = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, original, allow, allow);
    enterQueue(p);
    selectRequest(p, original.requestId, 'Исправить заявку');
    commitGmDeviceRequestDecision(
      p.db,
      gmScope(p),
      decisionInput(p, original.requestId, true),
      allow,
      allow,
    );
    const replacement = submission(p, opening);
    expect(
      commitHostedNetworkCommand(p.db, p.principal, replacement, allow, allow).receipt.operation,
    ).toBe('SUBMIT');
    expect(
      readHostedDeviceRequestCurrent(p.db, p.principal, original.requestId, allow).requestStatus,
    ).toBe('REJECTED');
  });
  it('does not reserve capacity for two separate pending batches that each fit the same ACTIVE forecast', () => {
    const p = setup(),
      source = snapshot(p.db),
      a = connect(p),
      b = connect(p);
    commitHostedNetworkCommand(p.db, p.principal, submission(p, a, 3), allow, allow);
    commitHostedNetworkCommand(p.db, p.principal, submission(p, b, 3), allow, allow);
    expect(p.db.prepare('SELECT count(*) AS n FROM hosted_device_request').get()).toEqual({ n: 2 });
    expect(readHostedCurrentPausedCampaign(p.db, p.principal.campaignId, allow).activePcCount).toBe(
      0,
    );
    expect(snapshot(p.db)).toEqual(source);
  });
  it.each(['stale', 'hash', 'baseline', 'four', 'duplicate', 'foreign', 'key'] as const)(
    'rejects %s before mutation or source callback',
    (kind) => {
      const p = setup(),
        opening = connect(p),
        valid = submission(p, opening);
      let request = valid,
        principal = p.principal;
      if (kind === 'stale')
        request = {
          ...valid,
          expectedConnectionRevision: 1,
          batch: { ...valid.batch, connectionRevision: 1 },
        };
      else if (kind === 'hash')
        request = {
          ...valid,
          batch: {
            ...valid.batch,
            campaignProof: { ...valid.batch.campaignProof, checkpointSha256: 'f'.repeat(64) },
          },
        };
      else if (kind === 'baseline') {
        const candidates = valid.batch.candidates.map((c) => ({
          ...c,
          descriptor: { ...c.descriptor, baselineVersion: 'other' },
        }));
        request = {
          ...valid,
          batch: withBatchHash({ ...valid.batch, candidates }),
        };
      } else if (kind === 'four') request = submission(p, opening, 4);
      else if (kind === 'duplicate') {
        const candidates = [valid.batch.candidates[0]!, valid.batch.candidates[0]!];
        request = {
          ...valid,
          batch: withBatchHash({ ...valid.batch, candidates }),
        };
      } else if (kind === 'foreign')
        principal = {
          ...principal,
          peerIdentity: { ...principal.peerIdentity, ownerDeviceId: randomUUID() },
        };
      else {
        const other = generateKeyPairSync('ed25519').publicKey.export({
          format: 'der',
          type: 'spki',
        });
        principal = {
          ...principal,
          peerIdentity: {
            ...principal.peerIdentity,
            publicKeySpkiBase64: other.toString('base64'),
            keyFingerprintSha256: sha(other),
          },
        };
      }
      const before = p.db.serialize(),
        guard = vi.fn(allow);
      expect(() => commitHostedNetworkCommand(p.db, principal, request, allow, guard)).toThrow();
      expect(guard).not.toHaveBeenCalled();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it.each(['trigger', 'revoked-generation', 'promise'] as const)(
    'rolls back all request/journal writes for %s',
    async (fault) => {
      const p = setup(),
        opening = connect(p),
        request = submission(p, opening);
      let calls = 0;
      if (fault === 'trigger')
        p.db.exec(
          "CREATE TRIGGER prevent_network AFTER INSERT ON hosted_device_request BEGIN SELECT RAISE(ABORT,'private'); END",
        );
      // SQLite does not journal freelist leaf bytes (atomiccommit.html §7.3).
      // Compact only the fixture, before the fault and byte-exact rollback snapshot.
      p.db.exec('VACUUM');
      expect(p.db.pragma('freelist_count', { simple: true })).toBe(0);
      const before = p.db.serialize();
      expect(() =>
        // Deliberately violate the trusted synchronous-callback contract at the JS boundary.
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        commitHostedNetworkCommand(p.db, p.principal, request, allow, () => {
          calls++;
          if (fault === 'revoked-generation' && calls === 2)
            throw new Error('retired physical lease');
          if (fault === 'promise') return Promise.reject(new Error('secret internal marker'));
          return undefined;
        }),
      ).toThrow();
      await setImmediate();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it.each(['hosted_technical_session', 'hosted_device_request'] as const)(
    'refuses noncanonical checksum-valid %s bytes without repairing them',
    (table) => {
      const p = setup(),
        opening = connect(p),
        input = submission(p, opening);
      commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
      const column = table === 'hosted_technical_session' ? 'technical_session_id' : 'request_id';
      const id = table === 'hosted_technical_session' ? input.technicalSessionId : input.requestId;
      const row = p.db
        .prepare('SELECT record_json FROM ' + table + ' WHERE ' + column + '=?')
        .get(id) as {
        record_json: string;
      };
      const value = JSON.parse(row.record_json) as Record<string, unknown>;
      for (const json of [
        ' ' + row.record_json,
        JSON.stringify(Object.fromEntries(Object.entries(value).reverse())),
        '{"schemaVersion":1,' + row.record_json.slice(1),
      ]) {
        expect(json).not.toBe(row.record_json);
        p.db
          .prepare('UPDATE ' + table + ' SET record_json=?,record_sha256=? WHERE ' + column + '=?')
          .run(json, sha(json), id);
        const before = p.db.serialize();
        expect(() => readHostedNetworkCommand(p.db, p.principal, input.commandId, allow)).toThrow();
        expect(p.db.serialize().equals(before)).toBe(true);
      }
    },
  );
  it('refuses a checksum-valid closure without its original cancellation command', () => {
    const p = setup(),
      opening = connect(p),
      input = submission(p, opening);
    commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
    const row = p.db
      .prepare('SELECT record_json FROM hosted_device_request WHERE request_id=?')
      .get(input.requestId) as {
      record_json: string;
    };
    const value = JSON.parse(row.record_json) as Record<string, unknown>;
    value['closureOrNull'] = {
      commandId: randomUUID(),
      receiptId: randomUUID(),
      reason: 'Unrecorded',
    };
    const json = canonical(value);
    p.db
      .prepare(
        'UPDATE hosted_device_request SET closed=1,record_json=?,record_sha256=? WHERE request_id=?',
      )
      .run(json, sha(json), input.requestId);
    const before = p.db.serialize();
    expect(() => readHostedNetworkCommand(p.db, p.principal, input.commandId, allow)).toThrow();
    expect(p.db.serialize().equals(before)).toBe(true);
  });
  it.each(['request', 'receipt', 'peer-index'] as const)(
    'refuses checksum-valid %s corruption without repairing it',
    (kind) => {
      const p = setup(),
        opening = connect(p),
        input = submission(p, opening);
      commitHostedNetworkCommand(p.db, p.principal, input, allow, allow);
      if (kind === 'peer-index')
        p.db.prepare('UPDATE hosted_network_peer SET key_fingerprint=?').run('f'.repeat(64));
      else {
        const table = kind === 'request' ? 'hosted_device_request' : 'hosted_network_command',
          column = kind === 'request' ? 'request_id' : 'command_id',
          id = kind === 'request' ? input.requestId : input.commandId;
        const row = p.db.prepare(`SELECT record_json FROM ${table} WHERE ${column}=?`).get(id) as {
          record_json: string;
        };
        const value = JSON.parse(row.record_json) as Record<string, unknown>;
        if (kind === 'request') value['requestRevision'] = 5;
        else (value['receipt'] as Record<string, unknown>)['semanticBodySha256'] = 'f'.repeat(64);
        const json = canonical(value);
        p.db
          .prepare(`UPDATE ${table} SET record_json=?,record_sha256=? WHERE ${column}=?`)
          .run(json, sha(json), id);
      }
      const before = p.db.serialize();
      expect(() => readHostedNetworkCommand(p.db, p.principal, input.commandId, allow)).toThrow();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it.each(['hash', 'missing-owner'] as const)(
    'enumerates owned publications and refuses %s instead of silently omitting a campaign',
    (damage) => {
      const p = setup();
      expect(readHostedPausedCampaignIds(p.db, allow)).toEqual([p.principal.campaignId]);
      if (damage === 'hash')
        p.db.prepare('UPDATE campaign_private_owner SET record_sha256=?').run('f'.repeat(64));
      else p.db.prepare('DELETE FROM campaign_private_owner').run();
      const before = p.db.serialize();
      expect(() => readHostedPausedCampaignIds(p.db, allow)).toThrow();
      expect(p.db.serialize().equals(before)).toBe(true);
    },
  );
  it('does not let a reset device or changed semantic payload claim historical receipts', () => {
    const p = setup(),
      opening = connect(p),
      before = p.db.serialize();
    expect(() =>
      commitHostedNetworkCommand(
        p.db,
        p.principal,
        { ...opening.input, semanticBodyJson: canonical({ different: true }) },
        allow,
        allow,
      ),
    ).toThrow('IDEMPOTENCY_CONFLICT');
    expect(p.db.serialize().equals(before)).toBe(true);
    resetDeviceIdentity(p.db, allow);
    bootstrapDeviceIdentity(p.db);
    expect(() =>
      readHostedNetworkCommand(p.db, p.principal, opening.input.commandId, allow),
    ).toThrow('FOREIGN_OWNER');
  });
});
