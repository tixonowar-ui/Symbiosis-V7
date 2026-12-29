import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, type mkdtempDisposableSync } from 'node:fs';
import { join } from 'node:path';
import {
  assignReplica,
  answerReplicaReport,
  readReplicaChallenge,
} from '../../src/persistence/campaign-replica-sender.js';
import {
  createReplicaReport,
  recordReplicaDecision,
  receiveReplicaDelivery,
  type ReplicaDelivery,
} from '../../src/persistence/campaign-replica-receiver.js';
import { proofHash } from '../../src/persistence/campaign-replica-claims.js';
import { readVerifiedReplicaSource } from '../../src/persistence/campaign-replica-history.js';
import {
  readCampaignLobby,
  commitCampaignLobbyCommand,
} from '../../src/persistence/campaign-lobby.js';
import { afterEach, expect } from 'vitest';
import { campaignPeerPublicIdentity } from '../../src/host/campaign-peer-identity.js';
import { initializeNetworkInstallation } from '../../src/host/network-installation.js';
import { openPersistenceDatabase } from '../../src/persistence/database.js';
import { bootstrapDeviceIdentity } from '../../src/persistence/device-identity.js';
import {
  commitCampaignCreation,
  commitCampaignDraftUpdate,
  createCampaignDraft,
  createLocalGmContext,
  ensureLocalGmProfile,
  navigateCampaignDraft,
  readCampaignDraft,
  readCampaignCreationCursor,
  type RedactedCampaignDraftRequest,
} from '../../src/persistence/campaign-creation.js';
import { readHostedCurrentPausedCampaign } from '../../src/persistence/current-paused-campaign.js';
import {
  commitHostedNetworkCommand,
  commitGmRequestReviewNavigation,
} from '../../src/persistence/network-device-request.js';
import { commitLocalNetworkTabEntry } from '../../src/persistence/network-local-tab.js';
import {
  commitLocalNetworkHostPin,
  commitLocalNetworkMutation,
  networkApplicationStorage as s,
  readLocalNetworkApplication,
  type LocalNetworkMutation,
} from '../../src/persistence/network-local-application.js';
import {
  readHostedReplicaPeer,
  readLocalReplicaPeer,
} from '../../src/persistence/campaign-replica-peer.js';
import {
  initializeReplicaStorage,
  readReplicaStorageWitness,
} from '../../src/persistence/replica-storage-witness.js';
import { sealImport } from '../../src/persistence/gm-character-import.js';
import type { ReplicaVersion } from '../../src/persistence/campaign-replica-version.js';

const databases: Database.Database[] = [];
export const directories: ReturnType<typeof mkdtempDisposableSync>[] = [];
export const allow = () => undefined;
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const folder of directories.splice(0)) folder.remove();
});

export function installation(root?: string) {
  const db = openPersistenceDatabase(root ? join(root, randomUUID() + '.sqlite') : ':memory:');
  databases.push(db);
  const ownerDeviceId = bootstrapDeviceIdentity(db);
  const identity = campaignPeerPublicIdentity(initializeNetworkInstallation(db));
  expect(
    initializeReplicaStorage(
      db,
      root ? { kind: 'FILE', path: db.name + '.witness', fresh: true } : { kind: 'MEMORY' },
    ),
  ).not.toBeNull();
  return { db, ownerDeviceId, identity };
}

// Use a real CREATE without a browser, a listener or a player request.
export function sites(root?: string, gamePort = 30111) {
  const host = installation(root);
  const local = installation(root);
  const { db, ownerDeviceId } = host;
  const masterProfileId = randomUUID();
  const gmLocalContextId = randomUUID();
  const campaignDraftId = randomUUID();
  const campaignId = randomUUID();
  const scope = { gmLocalContextId, campaignDraftId };
  ensureLocalGmProfile(db, { ownerDeviceId, masterProfileId }, allow);
  createLocalGmContext(db, { ownerDeviceId, masterProfileId, gmLocalContextId }, allow);
  createCampaignDraft(db, { ...scope, expectedRevisions: s.zero() }, allow);
  const draft = () => readCampaignDraft(db, gmLocalContextId, campaignDraftId);
  function open(targetFormId: ReturnType<typeof draft>['formId']) {
    const current = draft();
    if (targetFormId !== current.formId)
      navigateCampaignDraft(
        db,
        {
          ...scope,
          sourceFormId: current.formId,
          expectedDraftRevision: current.draftRevision,
          expectedRevisions: s.vectorOf(current),
          targetFormId,
        },
        allow,
      );
    return draft();
  }
  for (const stage of [
    {
      form: 'CMP-001',
      variant: 'METADATA',
      values: { title: 'Replica', description: null, art: null },
    },
    {
      form: 'CMP-002',
      variant: 'HOST',
      values: {
        activePlayerCapacity: 5,
        hostAddress: '127.0.0.1',
        hostPort: gamePort,
        networkInterface: 'loopback',
      },
    },
    { form: 'CMP-003', variant: 'SECRET', values: { secretProvided: true } },
    { form: 'CMP-004', variant: 'MODE', values: { defaultFutureRollMode: 'AUTO' } },
  ] as const) {
    const current = open(stage.form);
    commitCampaignDraftUpdate(
      db,
      {
        request: {
          messageType: 'campaign.draft.replace',
          protocolVersion: 3,
          draftUpdateId: randomUUID(),
          scope: { ...scope, sourceFormId: stage.form },
          expectedDraftRevision: current.draftRevision,
          expectedRevisions: s.vectorOf(current),
          variant: stage.variant,
          values: stage.values,
        } as RedactedCampaignDraftRequest,
        ...(stage.variant === 'SECRET'
          ? {
              secretUpdate: {
                kind: 'REPLACE' as const,
                preparedVerifier: { privateVerifier: 'campaign-only' },
              },
            }
          : {}),
      },
      allow,
    );
  }
  const current = open('CMP-005');
  commitCampaignCreation(
    db,
    {
      campaignId,
      receiptId: randomUUID(),
      baselineVersion: 'baseline',
      qrPayload: `http://127.0.0.1:${String(gamePort)}/?campaignId=${campaignId}`,
      createdAt: '2026-12-26T00:00:00.000Z',
      request: {
        messageType: 'command.request',
        protocolVersion: 1,
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CAMPAIGN-CREATE',
        role: 'gm',
        commandId: randomUUID(),
        expectedRevisions: s.vectorOf(current),
        payload: {
          ...scope,
          stage: 'CAMPAIGN_CREATE',
          sourceFormId: 'CMP-005',
          draftRevision: current.draftRevision,
          preflightLeaseId: randomUUID(),
        },
      },
    },
    allow,
  );
  const principal = { hostOwnerDeviceId: ownerDeviceId, campaignId, peerIdentity: local.identity };
  return { host, local, principal, gmLocalContextId, masterProfileId, gamePort };
}

export function connected(
  source = sites(),
  mode:
    | 'COMMITTED'
    | 'REPLAY'
    | 'RECOVERED'
    | 'WRONG_ACK'
    | 'WRONG_BODY'
    | 'WRONG_SCOPE'
    | 'PENDING' = 'COMMITTED',
  address: {
    readonly draft?: string;
    readonly payload?: string;
    readonly origin?: string;
    readonly afterOpen?: string;
    readonly selectedCampaignIdOrNull?: string | null;
  } = {},
) {
  const { host, local, principal } = source;
  const { db, ownerDeviceId } = local;
  const { campaignId } = principal;
  const networkScopeId = randomUUID();
  const scope = { ownerDeviceId, networkScopeId };
  const entryCommandId = randomUUID();
  commitLocalNetworkTabEntry(
    db,
    {
      ...scope,
      entryCommandId,
      tabId: randomUUID(),
      entryReceiptId: randomUUID(),
      sourceContextId: randomUUID(),
      sourceRevisions: s.zero(),
    },
    allow,
  );
  const attemptId = randomUUID();
  const commandId = randomUUID();
  const technicalSessionId = randomUUID();
  const canonicalOrigin = 'http://127.0.0.1:' + String(source.gamePort);
  const { draft = canonicalOrigin, payload = draft } = address;
  const { selectedCampaignIdOrNull = campaignId } = address;
  let current = readLocalNetworkApplication(db, scope);
  function mutate(mutation: LocalNetworkMutation) {
    current = commitLocalNetworkMutation(
      db,
      {
        ...scope,
        expectedRevisions: s.vectorOf(current),
        expectedDraftRevision: current.draftRevision,
        eventId: mutation.kind === 'INTENT' ? commandId : randomUUID(),
        receiptId: randomUUID(),
        mutation,
        clientRequestJsonOrNull:
          mutation.kind === 'INTENT'
            ? mutation.intent.clientRequestJson
            : mutation.kind === 'ACKNOWLEDGE'
              ? null
              : s.canonical({ mutation }),
      },
      allow,
    ).current;
  }
  mutate({
    kind: 'NAVIGATE',
    targetFormId: 'NET-002',
    plannedAttemptIdOrNull: attemptId,
    singleCandidateOrNull: null,
  });
  mutate({ kind: 'ADDRESS', addressOrQrPayload: draft });
  commitLocalNetworkHostPin(
    db,
    scope,
    {
      ownerDeviceId,
      campaignId,
      identity: host.identity,
      initialCanonicalOrigin: canonicalOrigin,
      entryCommandId,
    },
    allow,
  );
  const header = readHostedCurrentPausedCampaign(host.db, campaignId, allow);
  const campaignProof = {
    campaignId,
    revisions: { ...s.vectorOf(header) },
    checkpointSha256: header.checkpointSha256,
  };
  const semanticBodyJson = s.canonical({
    schemaVersion: 1,
    operation: 'CONNECTION_OPEN',
    commandId,
    attemptId: mode === 'WRONG_BODY' ? randomUUID() : attemptId,
    campaignCheckpointSha256: header.checkpointSha256,
  });
  const clientRequestJson = s.canonical({
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    workflowCommandId: 'UI-CMD-CONNECTION-OPEN',
    commandId,
    role: 'player',
    expectedRevisions: s.vectorOf(current),
    payload: {
      networkScopeId: mode === 'WRONG_SCOPE' ? randomUUID() : networkScopeId,
      contextId: randomUUID(),
      expectedDraftRevision: current.draftRevision,
      attemptId,
      addressOrQrPayload: payload,
      selectedCampaignIdOrNull,
    },
  });
  mutate({
    kind: 'INTENT',
    intent: {
      operation: 'OPEN',
      commandId,
      clientRequestJson,
      attemptId,
      canonicalOrigin: address.origin ?? canonicalOrigin,
      campaignId,
      semanticBodyJson,
    },
  });
  const { receipt } = commitHostedNetworkCommand(
    host.db,
    principal,
    {
      operation: 'OPEN',
      commandId,
      receiptId: randomUUID(),
      attemptId,
      technicalSessionId,
      campaignProof,
      semanticBodyJson,
    },
    allow,
    allow,
  );
  if (receipt.operation !== 'OPEN') throw new Error('Expected OPEN');
  const { receiptId, semanticBodySha256 } = receipt;
  const session = {
    technicalSessionId,
    attemptId,
    campaignProof,
    connectionRevision: receipt.session.connectionRevision,
    receiptId,
  };
  if (mode !== 'PENDING')
    mutate({
      kind: 'ACKNOWLEDGE',
      acknowledgement: {
        operation: 'OPEN',
        commandId,
        semanticBodySha256,
        session,
        verifiedReceipt: {
          schemaVersion: 1,
          operation: mode === 'RECOVERED' ? 'CONNECTION_RECOVER' : 'CONNECTION_OPEN',
          outcome: 'ACK',
          delivery: mode === 'RECOVERED' || mode === 'REPLAY' ? mode : 'COMMITTED',
          receipt: {
            operation: 'OPEN',
            commandId,
            receiptId: mode === 'WRONG_ACK' ? randomUUID() : receiptId,
            semanticBodySha256,
            session,
          },
          current: { kind: 'SESSION', session },
        },
      },
    });
  if (address.afterOpen !== undefined) {
    mutate({
      kind: 'NAVIGATE',
      targetFormId: 'NET-002',
      plannedAttemptIdOrNull: null,
      singleCandidateOrNull: null,
    });
    mutate({ kind: 'ADDRESS', addressOrQrPayload: address.afterOpen });
  }
  const readLocal = () => readLocalReplicaPeer(local.db, scope, host.identity, campaignId);
  const readHosted = () => readHostedReplicaPeer(host.db, principal, technicalSessionId, allow);
  return { ...source, scope, technicalSessionId, readLocal, readHosted, receipt };
}

// Each backup includes the independent witness of this installation.
export function snapshot(node: ReturnType<typeof installation>) {
  const path = node.db.name;
  const database = node.db.serialize();
  const witness = readFileSync(path + '.witness');
  return () => {
    node.db.close();
    writeFileSync(path, database);
    writeFileSync(path + '.witness', witness);
  };
}

export function paired(root?: string, openSettings = true, gamePort = 30111) {
  const sitesAndSession = connected(sites(root, gamePort));
  const {
    host,
    local,
    principal,
    gmLocalContextId,
    scope: localScope,
    technicalSessionId,
  } = sitesAndSession;
  const { campaignId } = principal;
  const { ownerDeviceId } = host;
  const scope = { ownerDeviceId, campaignId, gmLocalContextId };
  const unexpected = (): never => {
    throw new Error('Empty campaign has no proposals');
  };
  const rules = {
    verifyInitial: unexpected,
    reduce: unexpected,
    buildProposal: unexpected,
    lifecycle: { validateSettings: allow, validateVerifier: allow },
  };
  function enterSettings() {
    for (const actionKey of ['CMP-006::CTA::001', 'CMP-007::CTA::001'] as const) {
      const cursor = readCampaignCreationCursor(host.db, gmLocalContextId);
      commitGmRequestReviewNavigation(
        host.db,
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
  }
  if (openSettings) enterSettings();
  const time = (commandId: string = randomUUID()) => {
    const expectedLobbySnapshotRevision = readCampaignLobby(
      host.db,
      scope,
      allow,
      rules,
    ).lobbySnapshotRevision;
    return commitCampaignLobbyCommand(
      host.db,
      scope,
      { kind: 'GM', ownerDeviceId, gmLocalContextId },
      {
        workflowCommandId: 'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
        commandId,
        campaignId,
        dayNumber: 2,
        hour: 11,
        minute: 12,
        expectedLobbySnapshotRevision,
      },
      {
        receiptId: randomUUID(),
        committedAt: '2026-12-27T02:00:00.000Z',
        sceneIdOrNull: null,
        checkpointIdOrNull: null,
      },
      allow,
      rules,
      allow,
    ).receipt;
  };
  let safe = true;
  const acceptBaseline = (value: string) => value === 'baseline';
  const client = {
    scope: localScope,
    campaignId,
    host: host.identity,
    current: allow,
    acceptBaseline,
  };
  const server = {
    scope,
    rules,
    principal,
    technicalSessionId,
    current: allow,
    acceptBaseline,
    validate: allow,
    safeForAssignment: () => safe,
  };
  const source = () => readVerifiedReplicaSource(host.db, server);
  const poll = () => {
    const { challengeId, offerHash, binding, comparisonIndex } = readReplicaChallenge(
      host.db,
      server,
      randomUUID(),
    );
    const report = createReplicaReport(local.db, client, challengeId, offerHash, comparisonIndex);
    expect(report.body.binding).toEqual(binding);
    return { challengeId, binding, report };
  };
  const propose = (archiveOrigin?: string) => {
    const { challengeId, binding, report } = poll();
    const cmd = {
      ...(archiveOrigin === undefined ? {} : { archiveOrigin }),
      assignmentId: randomUUID(),
      commandId: randomUUID(),
      target: source().target,
      binding,
    };
    const run = () => assignReplica(host.db, server, cmd, challengeId, report, allow);
    const offer = run();
    const hash = proofHash(offer);
    const decide = (choice: 'ACCEPT' | 'DECLINE', commandId: string = randomUUID()) =>
      recordReplicaDecision(local.db, client, hash, commandId, choice, allow);
    return { cmd, run, offer, decide };
  };
  const answer = () => {
    const { challengeId, report } = poll();
    return answerReplicaReport(host.db, server, challengeId, report);
  };
  const receive = (delivery: ReplicaDelivery) => receiveReplicaDelivery(local.db, client, delivery);
  const exchange = (kind: ReplicaDelivery['kind']) => {
    const reply = answer();
    expect(reply.kind).toBe(kind);
    receive(reply);
    return reply;
  };
  function reopen() {
    for (const node of [host, local]) {
      const name = node.db.name;
      if (node.db.open) node.db.close();
      node.db = openPersistenceDatabase(name);
      databases.push(node.db);
      expect(
        initializeReplicaStorage(node.db, { kind: 'FILE', path: name + '.witness', fresh: false }),
      ).not.toBeNull();
    }
  }
  const prior = () =>
    local.db
      .prepare<[], { assignment_id: string; version_index: number }>(
        'SELECT * FROM replica_retained_version ORDER BY version_index',
      )
      .all()
      .map((row) => ({
        ...row,
        parts: local.db
          .prepare(
            "SELECT * FROM replica_content_part WHERE side='peer' AND owner_id=? AND first_version=? ORDER BY part_hash",
          )
          .all(row.assignment_id, row.version_index),
      }));
  return {
    sitesAndSession,
    host,
    local,
    campaignId,
    client,
    server,
    source,
    enterSettings,
    time,
    propose,
    poll,
    answer,
    receive,
    exchange,
    prior,
    reopen,
    blockAssignment: () => {
      safe = false;
    },
  };
}

// Preserve a whole alternate branch when testing a mixed backup. The
// runtime must validate the local seal as well as the original manifest.
export function insertBackupParts(
  db: Database.Database,
  side: 'host' | 'peer',
  id: string,
  versions: readonly ReplicaVersion[],
  parts: readonly string[],
) {
  const { registrationId, ownerDeviceId } = readReplicaStorageWitness(db)!.registration;
  const links = versions.map((v) => [s.sha(v.recordJson), v.sourceHash]);
  const lineageHash = s.sha(s.canonical(links));
  const firstVersion = links.length;
  for (const json of parts) {
    const partHash = s.sha(json);
    const signature = sealImport(db, ownerDeviceId, 'CAMPAIGN-REPLICA-PART/v1', {
      side,
      id,
      registrationId,
      firstVersion,
      partHash,
      lineageHash,
    });
    db.prepare('INSERT INTO replica_content_part VALUES (?,?,?,?,?,?)').run(
      side,
      id,
      partHash,
      firstVersion,
      json,
      s.canonical({ links, signature }),
    );
  }
}
