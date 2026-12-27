import { prepareCampaignBoundary } from './campaign-checkpoint-ledger.js';
import { assertReplicaParticipation } from './campaign-replica-journal.js';
import type Database from 'better-sqlite3';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { CampaignPrivateOwnerValidator } from './campaign-creation.js';
import {
  type HostedNetworkPrincipal,
  type HostedTechnicalSession,
  readHostedTechnicalSession,
} from './network-device-request.js';
import {
  networkApplicationStorage as s,
  type LocalNetworkScope,
  type LocalNetworkApplication,
  readLocalNetworkHostPinAnchor,
} from './network-local-application.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import { readAppliedMigrationVersion } from './migrations/index.js';
import type { CampaignReadyReceipt } from '../shared/campaign-lobby.js';
import { campaignReadyBrowserRequestValue } from '../shared/campaign-lobby-presentation.js';
import {
  type ImportBrowserCommand,
  type ImportIntent,
  type ImportAcknowledgement,
  type ImportRegistration,
  importAcknowledgementValue,
  importRegistrationValue,
  importIntentValue,
  recipientHash,
  invalidRecipient,
} from '../shared/import-recipient.js';
import type { CommandReceipt, RevisionVector, JsonObject } from '../shared/wire-protocol.js';

type Db = Database.Database;
type Session = { technicalSessionId: string; receiptId: string; controllerSeat: string };
type Row = Record<string, unknown>;

/** Once a tab opts into receipt-based import it can no longer submit an
 * ordinary batch on this session, including via a second authenticated socket. */
export function hasImportRegistration(
  db: Db,
  principal: HostedNetworkPrincipal,
  technicalSessionId: string,
  controllerSeat: string | null,
): boolean {
  if (readAppliedMigrationVersion(db) < 30) return false;
  return (
    db
      .prepare(
        `SELECT 1 FROM hosted_import_recipient
    WHERE technical_session_id=? OR json_extract(record_json,'$.registration.address.technicalSessionId')=?
    OR (campaign_id=? AND device_id=? AND tab_id=?) LIMIT 1`,
      )
      .get(
        technicalSessionId,
        technicalSessionId,
        principal.campaignId,
        principal.peerIdentity.ownerDeviceId,
        controllerSeat,
      ) !== undefined
  );
}

/** Separate domains ensure a signed installation record cannot serve as a peer command. */
function journalKey(db: Db, deviceId: string) {
  s.owner(db, deviceId);
  const identity = readDeviceInstallationIdentity(db, deviceId) ?? invalidRecipient();
  const pub = createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.from(identity.publicKeySpkiBase64, 'base64'),
  });
  if (pub.asymmetricKeyType !== 'ed25519') invalidRecipient();
  return {
    seal(body: string) {
      const secret = Buffer.from(identity.privateKeyPkcs8Base64, 'base64');
      try {
        return sign(
          null,
          Buffer.from(body),
          createPrivateKey({
            format: 'der',
            type: 'pkcs8',
            key: secret,
          }),
        ).toString('base64');
      } finally {
        secret.fill(0);
      }
    },
    check(body: string, signature: string) {
      const bytes = Buffer.from(signature, 'base64');
      if (
        bytes.length !== 64 ||
        bytes.toString('base64') !== signature ||
        !verify(null, Buffer.from(body), pub, bytes)
      )
        invalidRecipient();
    },
  };
}

/** Validate registrations against the verified OPEN receipts without requiring
 * a live session. A pending player registration need not have an import yet. */
export function verifyCheckpointRegistrations(
  db: Db,
  campaignId: string,
  sessions: ReadonlyMap<string, HostedTechnicalSession>,
) {
  if (!db.inTransaction) invalidRecipient();
  for (const row of db
    .prepare<[string, string], Row>(
      `SELECT r.technical_session_id, r.tab_id FROM hosted_import_recipient r
      LEFT JOIN hosted_technical_session t USING(technical_session_id)
      WHERE r.campaign_id=? OR t.campaign_id=?`,
    )
    .iterate(campaignId, campaignId)) {
    const technicalSessionId = s.uuid(row['technical_session_id']);
    const session = sessions.get(technicalSessionId) ?? invalidRecipient();
    const binding = {
      technicalSessionId,
      receiptId: session.receiptId,
      controllerSeat: s.uuid(row['tab_id']),
    };
    if (!checkedRegistration(db, session.principal, binding, session)) invalidRecipient();
  }
}

export function readRegisteredRecipient(
  db: Db,
  principal: HostedNetworkPrincipal,
  binding: Session,
  validate: CampaignPrivateOwnerValidator,
): ImportRegistration | null {
  const session = readHostedTechnicalSession(db, principal, binding.technicalSessionId, validate);
  return checkedRegistration(db, principal, binding, session);
}

function checkedRegistration(
  db: Db,
  principal: HostedNetworkPrincipal,
  binding: Session,
  session: HostedTechnicalSession,
): ImportRegistration | null {
  const { technicalSessionId, controllerSeat } = binding;
  const deviceId = principal.peerIdentity.ownerDeviceId;
  if (
    principal.hostOwnerDeviceId === deviceId ||
    session.receiptId !== binding.receiptId ||
    !s.same(session.principal, principal)
  )
    invalidRecipient();
  const rows = db
    .prepare(
      `SELECT * FROM hosted_import_recipient
    WHERE technical_session_id=? OR json_extract(record_json,'$.registration.address.technicalSessionId')=?
    OR (campaign_id=? AND device_id=? AND tab_id=?)`,
    )
    .all(
      technicalSessionId,
      technicalSessionId,
      principal.campaignId,
      deviceId,
      controllerSeat,
    ) as Row[];
  if (rows.length === 0) return null;
  const row = rows[0]!;
  if (rows.length !== 1) invalidRecipient();
  const json = s.text(row['record_json']);
  journalKey(db, principal.hostOwnerDeviceId).check(json, s.text(row['signature']));
  const stored = s.parseCanonicalObject(json);
  const reg = importRegistrationValue(stored['registration']);
  const expected = { purpose: 'HOSTED_IMPORT_RECIPIENT', principal, binding, registration: reg };
  if (
    json !== s.canonical(expected) ||
    row['technical_session_id'] !== technicalSessionId ||
    row['campaign_id'] !== principal.campaignId ||
    row['device_id'] !== deviceId ||
    row['tab_id'] !== controllerSeat ||
    row['player_id'] !== reg.address.claimingPlayerId ||
    row['command_id'] !== reg.commandId ||
    row['receipt_id'] !== reg.receiptId ||
    reg.address.campaignId !== principal.campaignId ||
    reg.address.technicalSessionId !== technicalSessionId ||
    reg.address.controllerSeat !== controllerSeat ||
    reg.address.controllingDeviceId !== deviceId
  )
    invalidRecipient();
  return reg;
}

export function registerImportRecipient(
  db: Db,
  principal: HostedNetworkPrincipal,
  binding: Session,
  validate: CampaignPrivateOwnerValidator,
  intent: Extract<ImportIntent, { kind: 'REGISTER' }>,
  guard: () => void,
): ImportRegistration {
  if (db.inTransaction) invalidRecipient();
  return db
    .transaction(() => {
      importIntentValue(intent);
      const previous = readRegisteredRecipient(db, principal, binding, validate);
      if (previous !== null) {
        if (
          previous.commandId !== intent.commandId ||
          previous.requestSha256 !== intent.requestSha256 ||
          previous.address.label !== intent.label
        )
          invalidRecipient();
        guard();
        return previous;
      }
      const saveVersion = prepareCampaignBoundary(db, principal.campaignId);
      guard();
      const device = principal.peerIdentity.ownerDeviceId;
      const reg = importRegistrationValue({
        commandId: intent.commandId,
        requestSha256: intent.requestSha256,
        receiptId: randomUUID(),
        address: {
          campaignId: principal.campaignId,
          technicalSessionId: binding.technicalSessionId,
          claimingPlayerId: randomUUID(),
          controllingDeviceId: device,
          controllerSeat: binding.controllerSeat,
          registrationRevision: 1,
          label: intent.label,
        },
      });
      for (const id of [reg.address.claimingPlayerId, reg.commandId, reg.receiptId])
        s.assertUnused(db, id);
      const json = s.canonical({
        purpose: 'HOSTED_IMPORT_RECIPIENT',
        principal,
        binding,
        registration: reg,
      });
      const signature = journalKey(db, principal.hostOwnerDeviceId).seal(json);
      const before = s.changes(db);
      db.prepare('INSERT INTO hosted_import_recipient VALUES(?,?,?,?,?,?,?,?,?)').run(
        binding.technicalSessionId,
        principal.campaignId,
        device,
        binding.controllerSeat,
        reg.address.claimingPlayerId,
        reg.commandId,
        reg.receiptId,
        json,
        signature,
      );
      guard();
      if (
        s.changes(db) !== before + 1 ||
        !s.same(readRegisteredRecipient(db, principal, binding, validate), reg)
      )
        invalidRecipient();
      saveVersion?.();
      return reg;
    })
    .immediate();
}

export type RecipientEvent =
  | { kind: 'INTENT'; request: ImportBrowserCommand; intent: ImportIntent }
  | { kind: 'ACK'; acknowledgement: ImportAcknowledgement }
  | { kind: 'FENCED_ABSENT'; commandId: string }
  | { kind: 'OBSERVE'; digest: string }
  | { kind: 'VIEW'; navigationId: string; requestJson: string; diff: boolean }
  | { kind: 'MENU'; navigationId: string; requestJson: string };
type Pending = Extract<RecipientEvent, { kind: 'INTENT' }>;
export interface LocalRecipient {
  revision: number;
  signature: string | null;
  digest: string | null;
  registration: ImportRegistration | null;
  lastReady: CampaignReadyReceipt | null;
  pending: Pending | null;
  diff: boolean;
  menu: Extract<RecipientEvent, { kind: 'MENU' }> | null;
  commands: Map<string, Pending>;
  receipts: Map<string, CommandReceipt>;
  navigations: Map<string, string>;
}

export function recipientVector(app: RevisionVector, state: LocalRecipient): RevisionVector {
  return s.vector({
    stateRevision: app.stateRevision + state.revision,
    projectionRevision: app.projectionRevision + state.revision,
    actorVisibilityRevision: app.actorVisibilityRevision,
  });
}
function eventId(event: RecipientEvent) {
  if (event.kind === 'INTENT') return event.request.commandId;
  if (event.kind === 'VIEW' || event.kind === 'MENU') return event.navigationId;
  return null;
}
function advance(state: LocalRecipient, app: LocalNetworkApplication, event: RecipientEvent) {
  if (
    state.menu !== null ||
    (state.pending !== null && event.kind !== 'ACK' && event.kind !== 'FENCED_ABSENT')
  )
    invalidRecipient();
  state.revision++;
  switch (event.kind) {
    case 'INTENT': {
      const { intent, request } = event;
      importIntentValue(intent);
      const digest = intent.kind === 'CLAIM' ? intent.decision.requestSha256 : intent.requestSha256;
      if (intent.kind === 'READY') {
        const command = campaignReadyBrowserRequestValue(request);
        if (
          command.payload['campaignId'] !== state.registration?.address.campaignId ||
          !s.same(intent.decision, {
            ...command.payload,
            commandId: command.commandId,
            workflowCommandId: command.workflowCommandId,
          }) ||
          (state.lastReady && intent.readinessRevision < state.lastReady.readinessRevision)
        )
          invalidRecipient();
      }
      if (
        (intent.kind !== 'READY' && request.payload['networkScopeId'] !== app.networkScopeId) ||
        request.commandId !==
          (intent.kind === 'REGISTER' ? intent.commandId : intent.decision.commandId) ||
        state.commands.has(request.commandId) ||
        digest !== s.sha(s.canonical(request)) ||
        (intent.kind === 'REGISTER') !== (state.registration === null)
      )
        invalidRecipient();
      state.commands.set(request.commandId, event);
      state.pending = event;
      break;
    }
    case 'ACK': {
      const { request, intent } = state.pending ?? invalidRecipient();
      const ack = importAcknowledgementValue(event.acknowledgement);
      const result = ack.kind === 'REGISTER' ? ack.registration : ack.receipt;
      if (ack.kind !== intent.kind || result.commandId !== request.commandId) invalidRecipient();
      if (ack.kind === 'REGISTER' && intent.kind === 'REGISTER') {
        const { address } = ack.registration;
        if (
          address.controllingDeviceId !== app.ownerDeviceId ||
          address.controllerSeat !== app.tabId ||
          address.campaignId !== app.sessionOrNull?.campaignProof.campaignId ||
          address.technicalSessionId !== app.sessionOrNull.technicalSessionId ||
          address.label !== intent.label ||
          ack.registration.requestSha256 !== intent.requestSha256
        )
          invalidRecipient();
        state.registration = ack.registration;
      } else if (ack.kind === 'CLAIM' && intent.kind === 'CLAIM') {
        const { receipt } = ack;
        if (
          receipt.offerId !== intent.decision.offerId ||
          receipt.candidateId !== intent.decision.candidateId ||
          receipt.offerRevision !== intent.decision.offerRevision ||
          receipt.requestSha256 !== intent.decision.requestSha256 ||
          receipt.decision !== intent.decision.decision
        )
          invalidRecipient();
      } else if (ack.kind === 'DECIDE' && intent.kind === 'DECIDE') {
        const receipt = ack.receipt,
          decision = intent.decision;
        if (
          receipt.requestSha256 !== intent.requestSha256 ||
          receipt.decision !== decision.decision ||
          receipt.campaignId !== decision.campaignId ||
          receipt.admissionBatchId !== decision.admissionBatchId ||
          receipt.ownerClaimReceiptId !== decision.ownerClaimReceiptId ||
          receipt.proposalRevision !== decision.proposalRevision ||
          receipt.proposalChecksum !== decision.proposalChecksum ||
          receipt.expectedCampaignRevision !== decision.expectedCampaignRevision
        )
          invalidRecipient();
      } else if (ack.kind === 'READY' && intent.kind === 'READY') {
        const { receipt } = ack;
        if (
          receipt.ownerDeviceId !== app.ownerDeviceId ||
          receipt.campaignId !== intent.decision.campaignId ||
          receipt.ready !== intent.decision.ready ||
          receipt.lobbySnapshotRevision !== intent.decision.expectedLobbySnapshotRevision ||
          receipt.readinessRevision <= intent.readinessRevision ||
          !s.same(receipt.includedCampaignCharacterIds, intent.includedCampaignCharacterIds)
        )
          invalidRecipient();
        state.lastReady = receipt;
      } else invalidRecipient();
      state.receipts.set(request.commandId, {
        commandId: request.commandId,
        receiptId:
          ack.kind === 'CLAIM'
            ? ack.receipt.ownerClaimReceiptId
            : ack.kind === 'REGISTER'
              ? ack.registration.receiptId
              : ack.receipt.receiptId,
        revisions: recipientVector(app, state),
        result: {
          networkScopeId: app.networkScopeId,
          acknowledgement: ack as unknown as JsonObject,
        },
      });
      state.pending = null;
      break;
    }
    case 'FENCED_ABSENT':
      if (state.pending?.request.commandId !== event.commandId) invalidRecipient();
      state.pending = null;
      break;
    case 'OBSERVE':
      if (state.registration === null || state.digest === event.digest) invalidRecipient();
      state.digest = recipientHash(event.digest);
      break;
    case 'VIEW':
    case 'MENU':
      if (state.registration === null || state.navigations.has(event.navigationId))
        invalidRecipient();
      state.navigations.set(event.navigationId, event.requestJson);
      if (event.kind === 'MENU') state.menu = event;
      else state.diff = event.diff;
      break;
    default:
      invalidRecipient();
  }
}

function anchor(db: Db, scope: LocalNetworkScope) {
  const app = s.admissionHistory(db, scope).current;
  const session = app.sessionOrNull ?? invalidRecipient();
  const campaignId = session.campaignProof.campaignId;
  const pin =
    readLocalNetworkHostPinAnchor(db, scope.ownerDeviceId, campaignId) ?? invalidRecipient();
  return { app, origin: { ...scope, tabId: app.tabId, session, pin } };
}
export function localRecipientExists(
  db: Db,
  scope: Pick<LocalNetworkScope, 'networkScopeId'>,
): boolean {
  return !!db
    .prepare(
      'SELECT 1 FROM local_import_recipient_head WHERE network_scope_id=? UNION ALL SELECT 1 FROM local_import_recipient_event WHERE network_scope_id=? LIMIT 1',
    )
    .get(scope.networkScopeId, scope.networkScopeId);
}
export function readLocalRecipient(db: Db, scope: LocalNetworkScope): LocalRecipient {
  const { app, origin } = anchor(db, scope);
  const key = journalKey(db, scope.ownerDeviceId);
  const state: LocalRecipient = {
    registration: null,
    lastReady: null,
    revision: 0,
    signature: null,
    pending: null,
    digest: null,
    diff: false,
    menu: null,
    commands: new Map(),
    receipts: new Map(),
    navigations: new Map(),
  };
  const rows = db
    .prepare(
      'SELECT * FROM local_import_recipient_event WHERE network_scope_id=? ORDER BY revision',
    )
    .all(scope.networkScopeId) as Row[];
  for (const row of rows) {
    const json = s.text(row['record_json']);
    const signature = s.text(row['signature']);
    key.check(json, signature);
    const event = s.parseCanonicalObject(json)['event'] as RecipientEvent;
    if (
      row['revision'] !== state.revision + 1 ||
      row['operation_id'] !== eventId(event) ||
      json !==
        s.canonical({
          purpose: 'LOCAL_IMPORT_RECIPIENT',
          origin,
          previous: state.signature,
          revision: state.revision + 1,
          event,
        })
    )
      invalidRecipient();
    advance(state, app, event);
    state.signature = signature;
  }
  const head = db
    .prepare('SELECT * FROM local_import_recipient_head WHERE network_scope_id=?')
    .get(scope.networkScopeId) as Row | undefined;
  if (
    head
      ? head['revision'] !== state.revision || head['signature'] !== state.signature
      : state.revision !== 0
  )
    invalidRecipient();
  return state;
}
export function commitLocalRecipient(
  db: Db,
  scope: LocalNetworkScope,
  expected: LocalRecipient,
  event: RecipientEvent,
  guard: () => void,
): LocalRecipient {
  if (db.inTransaction) invalidRecipient();
  return db
    .transaction(() => {
      const state = readLocalRecipient(db, scope);
      if (state.revision !== expected.revision || state.signature !== expected.signature)
        invalidRecipient();
      const { app, origin } = anchor(db, scope);
      const id = eventId(event);
      if (id !== null) s.assertUnused(db, id);
      const guardApply = () => {
        guard();
        // A local veto can appear in either callback without changing the SQL journal.
        // Keep ACK and proof of absence available to settle an earlier intent.
        if (event.kind === 'INTENT')
          assertReplicaParticipation(db, origin.session.campaignProof.campaignId);
      };
      guardApply();
      const json = s.canonical({
        purpose: 'LOCAL_IMPORT_RECIPIENT',
        origin,
        previous: state.signature,
        revision: state.revision + 1,
        event,
      });
      const signature = journalKey(db, scope.ownerDeviceId).seal(json);
      advance(state, app, event);
      const before = s.changes(db);
      db.prepare('INSERT INTO local_import_recipient_event VALUES(?,?,?,?,?)').run(
        scope.networkScopeId,
        state.revision,
        id,
        json,
        signature,
      );
      db.prepare(
        `INSERT INTO local_import_recipient_head VALUES(?,?,?)
      ON CONFLICT(network_scope_id) DO UPDATE SET revision=excluded.revision,signature=excluded.signature`,
      ).run(scope.networkScopeId, state.revision, signature);
      const verified = readLocalRecipient(db, scope);
      guardApply();
      if (s.changes(db) !== before + 2 || verified.signature !== signature) invalidRecipient();
      return verified;
    })
    .immediate();
}
