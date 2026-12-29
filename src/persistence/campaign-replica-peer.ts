import { createPrivateKey, createPublicKey } from 'node:crypto';
import { campaignLanRange } from '@shared/campaign-lan-range.js';
import { networkWorkflowPayloadValue } from '../shared/network-application-codec.js';
import type Database from 'better-sqlite3';
import {
  readHostedCampaignCreationOrigin,
  type CampaignPrivateOwnerValidator,
} from './campaign-creation.js';
import { verifiedCampaignFinish } from './campaign-finish.js';
import { proofHash } from './campaign-replica-claims.js';
import { readReplicaJournal, replicaActive } from './campaign-replica-journal.js';
import { readRecordedCampaignConnection } from './local-campaign-connection.js';
import { readLocalNetworkTabClosure } from './network-local-tab.js';
import {
  readHostedTechnicalSession,
  verifyCheckpointSessions,
  type HostedNetworkPrincipal,
} from './network-device-request.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  assertCompatibleHostPins,
  networkApplicationStorage as s,
  readLocalNetworkHostPin,
  type LocalNetworkMutationInput,
  type LocalNetworkScope,
  type NetworkPublicIdentity,
  type NetworkSessionConfirmation,
} from './network-local-application.js';

type Db = Database.Database;

export interface ReplicaPair {
  readonly campaignId: string;
  readonly hostDeviceId: string;
  readonly hostFingerprint: string;
  readonly peerDeviceId: string;
  readonly peerFingerprint: string;
}

export interface ReplicaPeerBinding {
  readonly pair: ReplicaPair;
  readonly technicalSessionId: string;
  readonly attemptId: string;
  readonly commandId: string;
  readonly receiptId: string;
  readonly semanticBodySha256: string;
  readonly campaignProofSha256: string;
}

function identity(value: NetworkPublicIdentity) {
  const validated = s.identity(value);
  const bytes = Buffer.from(validated.publicKeySpkiBase64, 'base64');
  const publicKey = createPublicKey({ format: 'der', type: 'spki', key: bytes });
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    !publicKey.export({ format: 'der', type: 'spki' }).equals(bytes)
  )
    return s.fail('KEY_CONFLICT');
  return validated;
}

/** Re-read the installed key pair inside the caller's snapshot. A handshake
 * predating installation reset is not proof of the current writer. */
function installation(db: Db, deviceId: string): NetworkPublicIdentity {
  const keys = readDeviceInstallationIdentity(db, deviceId) ?? s.fail('UNAVAILABLE');
  const { privateKeyPkcs8Base64, ...publicPart } = keys;
  const bytes = Buffer.from(privateKeyPkcs8Base64, 'base64');
  let normalized: Buffer | undefined;
  try {
    const key = createPrivateKey({ format: 'der', type: 'pkcs8', key: bytes });
    normalized = key.export({ format: 'der', type: 'pkcs8' });
    if (
      !normalized.equals(bytes) ||
      key.asymmetricKeyType !== 'ed25519' ||
      createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64') !==
        keys.publicKeySpkiBase64
    )
      return s.fail('KEY_CONFLICT');
    return identity(publicPart);
  } finally {
    normalized?.fill(0);
    bytes.fill(0);
  }
}

function pair(
  campaignId: string,
  host: NetworkPublicIdentity,
  peer: NetworkPublicIdentity,
): ReplicaPair {
  if (
    host.ownerDeviceId === peer.ownerDeviceId ||
    host.keyFingerprintSha256 === peer.keyFingerprintSha256
  )
    return s.fail('KEY_CONFLICT');
  return {
    campaignId: s.uuid(campaignId),
    hostDeviceId: host.ownerDeviceId,
    hostFingerprint: host.keyFingerprintSha256,
    peerDeviceId: peer.ownerDeviceId,
    peerFingerprint: peer.keyFingerprintSha256,
  };
}

function binding(
  parties: ReplicaPair,
  session: NetworkSessionConfirmation,
  commandId: string,
  body: string,
): ReplicaPeerBinding {
  const { campaignProof, attemptId, receiptId, technicalSessionId } = session;
  if (
    session.connectionRevision !== 0 ||
    campaignProof.campaignId !== parties.campaignId ||
    commandId === receiptId ||
    body !==
      s.canonical({
        schemaVersion: 1,
        operation: 'CONNECTION_OPEN',
        commandId,
        attemptId,
        campaignCheckpointSha256: campaignProof.checkpointSha256,
      })
  )
    return s.fail();
  return {
    pair: parties,
    technicalSessionId: s.uuid(technicalSessionId),
    attemptId: s.text(attemptId),
    commandId: s.text(commandId),
    receiptId: s.text(receiptId),
    semanticBodySha256: s.sha(body),
    campaignProofSha256: s.sha(s.canonical(s.campaignProof(campaignProof))),
  };
}

/** ADR 0067 permits different spellings of the same endpoint. Compare the
 * recorded origin, preserving an exact QR hint and the original manual input. */
function verifyOpenAddress(value: string, origin: string, campaignId: string): void {
  const raw = value.trim();
  const parts =
    /^(http:\/\/)?(\[[\da-fA-F:.]+\]|[\d.]+)(?::([1-9]\d{0,4}))?(\/.*)?$/u.exec(raw) ?? s.fail();
  const [, http, host, port, path] = parts;
  if (
    /\p{Cc}/u.test(value) ||
    (!http && (!port || path)) ||
    (path !== undefined && path !== '/' && (raw !== value || path !== `/?campaignId=${campaignId}`))
  )
    return s.fail();
  const url = URL.parse(http ? raw : `http://${raw}`) ?? s.fail();
  // URL normalizes shorthand and octal IPv4, which are not valid manual forms.
  if (!host!.startsWith('[') && host !== url.hostname) return s.fail();
  const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/u.exec(url.hostname);
  if (mapped !== null) {
    const words = mapped.slice(1).map((hex) => Number.parseInt(hex, 16));
    url.hostname = words.flatMap((word) => [word >> 8, word & 255]).join('.');
  }
  const literal = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (url.origin !== origin || !campaignLanRange(literal)) return s.fail();
}

/** The transport supplies the live remote identity. Do not select a device's
 * last tab: distinct owners can have several concurrently valid OPENs. */
export function readLocalReplicaPeer(
  db: Db,
  scope: LocalNetworkScope,
  host: NetworkPublicIdentity,
  campaignId: string,
): ReplicaPeerBinding {
  return s.readDeliveryWith(db, scope, { kind: 'CURRENT_REQUEST' }, (history) =>
    localOpen(db, scope, host, campaignId, history),
  ).observed;
}

type OpenHistory = ReturnType<typeof s.admissionHistory>;

export interface ReplicaArchiveSelection {
  readonly assignmentId: string;
  readonly offerHash: string;
}

/** Only the private archive transport can use a retired OPEN. A signed
 * assignment identifies the exact outbox. The closing receipt fixes
 * its historical revision vector without making the tab current again. */
export function readArchiveReplicaPeer(
  db: Db,
  scope: LocalNetworkScope,
  host: NetworkPublicIdentity,
  campaignId: string,
  archive: ReplicaArchiveSelection,
): { binding: ReplicaPeerBinding; origin: string; retired: boolean } {
  const { ownerDeviceId } = scope;
  return s.read(db, ownerDeviceId, () => {
    const journal = readReplicaJournal(db);
    const assigned = journal.assignments.get(s.uuid(archive.assignmentId));
    if (
      !assigned ||
      assigned.side !== 'peer' ||
      !replicaActive(assigned) ||
      proofHash(assigned.offer) !== s.hash(archive.offerHash) ||
      !s.same(assigned.parties.host, host) ||
      assigned.offer.body.binding.pair.campaignId !== campaignId ||
      s.at(db, 'campaign', 'campaign_id', campaignId)
    )
      return s.fail('FOREIGN_OWNER');
    const closed = readLocalNetworkTabClosure(db, ownerDeviceId, scope.networkScopeId);
    const recorded = assigned.offer.body.binding;
    const inspect = (history: OpenHistory) => {
      const { current } = history;
      if (
        closed &&
        (current.pendingCommandIdOrNull !== null ||
          closed.receipt.tabId !== current.tabId ||
          !s.same(closed.receipt.sourceRevisions, s.vectorOf(current)) ||
          ((assigned.confirmed || assigned.pending) && assigned.decision?.body.kind !== 'ACCEPT'))
      )
        return s.fail('UNAVAILABLE');
      const verified = localOpen(db, scope, host, campaignId, history, assigned.parties.peer);
      assertReplicaPeerBinding(verified, recorded);
      const proof = s.deliverySnapshot(history, recorded.commandId);
      const intent = proof.outbox?.intent;
      if (intent?.operation !== 'OPEN' || !proof.acknowledgementEvent) return s.fail();
      const observed = readRecordedCampaignConnection(db, history);
      if (observed && observed.campaignId !== campaignId) return s.fail('FOREIGN_OWNER');
      const origin = observed?.statusOrNull
        ? observed.lastAuthenticatedEndpoint
        : intent.canonicalOrigin;
      return { binding: verified, origin, retired: closed !== null };
    };
    if (closed) return inspect(s.admissionHistory(db, scope));
    return s.readDeliveryWith(db, scope, { kind: 'CURRENT_REQUEST' }, inspect).observed;
  });
}

function localOpen(
  db: Db,
  scope: LocalNetworkScope,
  host: NetworkPublicIdentity,
  campaignId: string,
  { current, outboxes, events }: OpenHistory,
  expectedPeer?: NetworkPublicIdentity,
): ReplicaPeerBinding {
  const { ownerDeviceId } = scope;
  const remote = identity(host);
  const peer = installation(db, ownerDeviceId);
  if (expectedPeer && !s.same(peer, expectedPeer)) return s.fail('FOREIGN_OWNER');
  const parties = pair(campaignId, remote, peer);
  const pin = readLocalNetworkHostPin(db, ownerDeviceId, campaignId);
  if (!pin || !s.same(pin.identity, remote)) return s.fail('KEY_CONFLICT');
  assertCompatibleHostPins(db, ownerDeviceId, campaignId, remote);
  const session = current.sessionOrNull ?? s.fail('UNAVAILABLE');
  const opened =
    [...outboxes.values()].find(
      ({ intent }) => intent.operation === 'OPEN' && intent.attemptId === session.attemptId,
    ) ?? s.fail('NOT_FOUND');
  const { intent, acknowledgementOrNull: ack } = opened;
  if (
    intent.operation !== 'OPEN' ||
    ack?.operation !== 'OPEN' ||
    intent.campaignId !== campaignId ||
    current.lastAttemptIdOrNull !== session.attemptId ||
    opened.ownerDeviceId !== ownerDeviceId ||
    opened.networkScopeId !== scope.networkScopeId ||
    ack.commandId !== intent.commandId ||
    !s.same(ack.session, session)
  )
    return s.fail();
  const request = s.parseCanonicalObject(intent.clientRequestJson);
  const payload = networkWorkflowPayloadValue('UI-CMD-CONNECTION-OPEN', request['payload']);
  // A retry can reuse a previous ADDRESS. Later edits cannot amend a committed OPEN.
  let address: string | undefined;
  let original: LocalNetworkMutationInput | undefined;
  for (const { input } of events) {
    const { mutation } = input;
    if (mutation.kind === 'ADDRESS') address = mutation.addressOrQrPayload;
    if (mutation.kind === 'INTENT' && mutation.intent.commandId === intent.commandId) {
      original = input;
      break;
    }
  }
  if (
    original === undefined ||
    address === undefined ||
    payload['addressOrQrPayload'] !== address ||
    request['messageType'] !== 'command.request' ||
    request['protocolVersion'] !== 1 ||
    request['commandKind'] !== 'workflow-command' ||
    request['role'] !== 'player' ||
    request['workflowCommandId'] !== 'UI-CMD-CONNECTION-OPEN' ||
    request['commandId'] !== intent.commandId ||
    !s.same(request['expectedRevisions'], opened.sourceRevisions) ||
    original.clientRequestJsonOrNull !== intent.clientRequestJson ||
    payload['attemptId'] !== session.attemptId ||
    payload.networkScopeId !== scope.networkScopeId ||
    payload.expectedDraftRevision !== original.expectedDraftRevision ||
    (payload['selectedCampaignIdOrNull'] !== null &&
      payload['selectedCampaignIdOrNull'] !== campaignId)
  )
    return s.fail();
  verifyOpenAddress(address, intent.canonicalOrigin, campaignId);
  const result = binding(parties, session, intent.commandId, intent.semanticBodyJson);
  const { commandId, receiptId, semanticBodySha256 } = result;
  const verified = ack.verifiedReceipt;
  const delivery = verified['delivery'];
  const operation = delivery === 'RECOVERED' ? 'CONNECTION_RECOVER' : 'CONNECTION_OPEN';
  if (
    opened.semanticBodySha256 !== semanticBodySha256 ||
    ack.semanticBodySha256 !== semanticBodySha256 ||
    (delivery !== 'COMMITTED' && delivery !== 'REPLAY' && delivery !== 'RECOVERED') ||
    !s.same(verified, {
      schemaVersion: 1,
      operation,
      outcome: 'ACK',
      delivery,
      receipt: { operation: 'OPEN', commandId, receiptId, semanticBodySha256, session },
      current: { kind: 'SESSION', session },
    })
  )
    return s.fail();
  return result;
}

/** A live channel must supply this principal and currently bound session.
 * An archive requires the pair from an earlier journal entry or a diagnostic
 * challenge constrained to the exact archived OPEN. New assignments cannot
 * opt into that challenge. */
export function readHostedReplicaPeer(
  db: Db,
  principal: HostedNetworkPrincipal,
  technicalSessionId: string,
  validate: CampaignPrivateOwnerValidator,
  retainedPair?: ReplicaPair,
): ReplicaPeerBinding {
  const { hostOwnerDeviceId, campaignId } = principal;
  return s.read(db, hostOwnerDeviceId, () => {
    const parties = pair(
      campaignId,
      installation(db, hostOwnerDeviceId),
      identity(principal.peerIdentity),
    );
    if (retainedPair !== undefined && !s.same(parties, retainedPair))
      return s.fail('FOREIGN_OWNER');
    const id = s.uuid(technicalSessionId);
    const readSession = () => {
      if (!s.at(db, 'campaign_finish', 'campaign_id', campaignId))
        return readHostedTechnicalSession(db, principal, id, validate);
      if (retainedPair === undefined) return s.fail('UNAVAILABLE');
      const origin = readHostedCampaignCreationOrigin(db, campaignId, validate);
      const scope = {
        ownerDeviceId: hostOwnerDeviceId,
        campaignId,
        gmLocalContextId: origin.command.request.payload.gmLocalContextId,
      };
      if (!verifiedCampaignFinish(db, scope)) return s.fail();
      return verifyCheckpointSessions(db, scope).get(id) ?? s.fail('NOT_FOUND');
    };
    const session = readSession();
    if (!s.same(session.principal, principal) || session.technicalSessionId !== id)
      return s.fail('FOREIGN_OWNER');
    // Both session readers validate the command, peer row and exact original
    // receipt. Also verify the wire body itself against its reconstructed fields.
    const row = s.at(db, 'hosted_network_command', 'command_id', session.commandId) ?? s.fail();
    const input = s.object(s.object(s.checked(row))['input']);
    return binding(parties, session, session.commandId, s.text(input['semanticBodyJson']));
  });
}

/** Compare freshly verified records, not the latest session by time or rowid.
 * A later connection may replace the OPEN only on both ends of the same pair. */
export function assertReplicaPeerBinding(
  local: ReplicaPeerBinding,
  hosted: ReplicaPeerBinding,
  assignedPair?: ReplicaPair,
): void {
  const value = s.object(local, [
    'pair',
    'technicalSessionId',
    'attemptId',
    'commandId',
    'receiptId',
    'semanticBodySha256',
    'campaignProofSha256',
  ]);
  const parties = s.object(value['pair'], [
    'campaignId',
    'hostDeviceId',
    'peerDeviceId',
    'hostFingerprint',
    'peerFingerprint',
  ]);
  s.uuid(parties['campaignId']);
  s.uuid(value['technicalSessionId']);
  s.text(value['attemptId']);
  s.hash(value['semanticBodySha256']);
  s.hash(value['campaignProofSha256']);
  if (
    s.uuid(parties['hostDeviceId']) === s.uuid(parties['peerDeviceId']) ||
    s.hash(parties['hostFingerprint']) === s.hash(parties['peerFingerprint']) ||
    s.text(value['commandId']) === s.text(value['receiptId']) ||
    !s.same(local, hosted) ||
    (assignedPair !== undefined && !s.same(local.pair, assignedPair))
  )
    s.fail('FOREIGN_OWNER');
}
