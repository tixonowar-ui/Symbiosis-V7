import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import type { ActionKey } from '@generated/types/atlas.js';
import {
  REGISTER_IMPORT,
  CLAIM_IMPORT,
  DECIDE_IMPORT,
  READY_IMPORT,
  invalidRecipient as fail,
  importBrowserCommand,
  importIntentValue,
  importActions,
  recipientForm,
  type ImportBrowserCommand,
  type ImportPeerCurrent,
} from '../shared/import-recipient.js';
import { NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS } from '../shared/device-admission.js';
import type { ProjectionSnapshotV2Message } from '../shared/wire-v2-protocol.js';
import type {
  CommandReceipt,
  JsonObject,
  JsonValue,
  RevisionVector,
} from '../shared/wire-protocol.js';
import {
  type LocalNetworkScope,
  type LocalNetworkApplication,
  readLocalNetworkApplication,
  readLocalNetworkHostPin,
  networkApplicationStorage as storage,
} from '../persistence/network-local-application.js';
import {
  readOwnedLocalNetworkTab,
  readLocalNetworkTabClosure,
  commitLocalNetworkTabClose,
} from '../persistence/network-local-tab.js';
import {
  commitLocalRecipient,
  readLocalRecipient,
  localRecipientExists,
  recipientVector,
  type LocalRecipient,
  type RecipientEvent,
} from '../persistence/import-recipient.js';
import type {
  LocalNetworkRuntimeDependencies,
  LocalNetworkConnection as Connection,
  LocalNetworkClientMessage,
  LocalNetworkHostMessage,
  LocalNetworkShell,
} from './network-application.js';
import { canonicalPostSaveJson as json, postSaveSha256 as sha } from './local-character-export.js';
import { assertImportIntentFits, exchangeImport } from './import-peer.js';

type Send = (message: LocalNetworkHostMessage) => void;
type Snapshot = ProjectionSnapshotV2Message;
type Resume = Extract<
  LocalNetworkClientMessage,
  { messageType: 'network.local-context.resume' | 'session.reconnect' }
>;
type Dependencies = LocalNetworkRuntimeDependencies & {
  owner: (c: Connection) => string;
  inSeatView: (c: Connection) => boolean;
  unwatch: (c: Connection) => void;
  reconnect: (c: Connection, force: boolean) => Promise<void>;
  reconnectImport: (c: Connection, verified: LocalNetworkApplication) => Promise<void>;
  refreshCapacity: (c: Connection) => Promise<void>;
  eligible: (c: Connection, app: LocalNetworkApplication) => boolean;
  guard: (c: Connection, expected?: LocalNetworkApplication) => () => void;
  snapshot: (c: Connection, id: string, reason: 'RECONNECT') => Snapshot;
};
interface Delivery {
  scope: LocalNetworkScope;
  contextId: string;
  send: Send;
  current: ImportPeerCurrent | null;
  delivered: string | null;
}
// Remote identities (including nested group, inventory and decision references) are
// absent from the local SQL namespace. Check the authenticated delivery before INTENT,
// without reserving UUID-shaped free text such as a character name or seat label.
function usesIdentity(value: JsonValue, id: string, field = ''): boolean {
  if (value === id)
    return field === 'controllerSeat' || field === 'sourceUuid' || /Ids?(?:OrNull)?$/u.test(field);
  if (value === null || typeof value !== 'object') return false;
  const list = Array.isArray(value);
  return Object.entries<JsonValue>(value).some(([key, item]) =>
    usesIdentity(item, id, list ? field : key),
  );
}
function asIntent(request: ImportBrowserCommand, current: ImportPeerCurrent | null) {
  const requestSha256 = sha(json(request)),
    commandId = request.commandId;
  if (request.workflowCommandId === READY_IMPORT) {
    const lobby = current?.admissionOrNull?.lobbyOrNull ?? fail();
    return importIntentValue({
      kind: 'READY',
      requestSha256,
      decision: { commandId, workflowCommandId: READY_IMPORT, ...request.payload },
      includedCampaignCharacterIds: lobby.includedCampaignCharacterIds,
      readinessRevision: lobby.readinessRevision,
    });
  }
  const { contextId, networkScopeId, campaignId, ...payload } = request.payload;
  if (!contextId || !networkScopeId || !campaignId) fail();
  switch (request.workflowCommandId) {
    case REGISTER_IMPORT:
      return importIntentValue({ kind: 'REGISTER', commandId, requestSha256, ...payload });
    case CLAIM_IMPORT:
      return importIntentValue({
        kind: 'CLAIM',
        decision: { commandId, requestSha256, ...payload },
      });
    case DECIDE_IMPORT:
      return importIntentValue({
        kind: 'DECIDE',
        requestSha256,
        decision: { commandId, campaignId, ...payload },
      });
  }
}
function actionOf(request: ImportBrowserCommand): ActionKey {
  switch (request.workflowCommandId) {
    case REGISTER_IMPORT:
      return 'NET-003::CTA::006';
    case CLAIM_IMPORT:
      return request.payload['decision'] === 'CLAIM' ? 'NET-028::CTA::001' : 'NET-028::CTA::002';
    case DECIDE_IMPORT:
      return request.payload['decision'] === 'ACCEPT' ? 'NET-027::CTA::003' : 'NET-027::CTA::004';
    case READY_IMPORT:
      return request.payload['ready'] === true ? 'NET-006::CTA::003' : 'NET-006::CTA::004';
  }
}
function receipt(send: Send, value: CommandReceipt, replay: boolean) {
  if (replay)
    send({
      messageType: 'command.replay',
      protocolVersion: 1,
      lifecycleState: 'IDEMPOTENT_REPLAY',
      receipt: value,
    });
  else
    send({
      messageType: 'command.result',
      protocolVersion: 1,
      lifecycleState: 'COMMITTED',
      receipt: value,
    });
}
function refuse(send: Send, commandId: string, revisions: RevisionVector) {
  send({
    messageType: 'command.refusal',
    protocolVersion: 1,
    commandId,
    lastLifecycleState: null,
    revisions,
    refusal: { code: 'GUARD_REJECTED' },
  });
}
function capabilities(
  c: Connection,
  send: Send,
  reconnectRequestId: string,
  revisions: RevisionVector,
) {
  send({
    messageType: 'session.reconnect.capabilities',
    protocolVersion: 2,
    reconnectRequestId,
    revisions,
    executableWorkflowCommandIds: NETWORK_LOCAL_SUPPORTED_WORKFLOW_IDS.filter((id) =>
      c.executableWorkflowCommandIds.includes(id),
    ),
  });
}

export function createImportRecipientRuntime(d: Dependencies) {
  const { database: db, peer } = d;
  const deliveries = new Map<Connection, Delivery>();
  const exclusive = (c: Connection, networkScopeId: string) => {
    for (const [other, delivery] of deliveries) {
      if (other === c || delivery.scope.networkScopeId !== networkScopeId) continue;
      if (!other.transportClosed?.()) fail();
      // The old socket's disconnect callback may arrive after the new pin is
      // already in use. It must not be able to destroy the replacement channel.
      deliveries.delete(other);
    }
  };
  function bind(c: Connection, send: Send) {
    const networkScopeId = c.networkScopeId ?? fail();
    const contextId = c.contextId ?? fail();
    const scope = { ownerDeviceId: d.owner(c), networkScopeId };
    exclusive(c, networkScopeId);
    const previous = deliveries.get(c);
    if (previous && previous.contextId === contextId && same(previous.scope, scope))
      return previous;
    const delivery: Delivery = { scope, contextId, send, current: null, delivered: null };
    deliveries.set(c, delivery);
    return delivery;
  }
  function forget(c: Connection) {
    const previous = deliveries.get(c);
    if (previous) {
      deliveries.delete(c);
      peer.closeScope(previous.scope.networkScopeId);
    }
  }
  function verify(c: Connection, b: Delivery) {
    if (
      deliveries.get(c) !== b ||
      c.contextId !== b.contextId ||
      c.networkScopeId !== b.scope.networkScopeId ||
      d.owner(c) !== b.scope.ownerDeviceId
    )
      fail();
  }
  function supported(c: Connection) {
    return [REGISTER_IMPORT, CLAIM_IMPORT, DECIDE_IMPORT].every((id) =>
      c.executableWorkflowCommandIds.some((workflow) => workflow === id),
    );
  }
  function verifiedApp(c: Connection, b: Delivery) {
    verify(c, b);
    const a = readLocalNetworkApplication(db, b.scope);
    const tab = readOwnedLocalNetworkTab(db, b.scope.ownerDeviceId, b.scope.networkScopeId);
    if (
      !supported(c) ||
      d.inSeatView(c) ||
      tab?.lifecycleState !== 'UNBOUND' ||
      tab.tabId !== a.tabId ||
      a.formId !== 'NET-003' ||
      !a.sessionOrNull ||
      a.requestOrNull !== null ||
      a.pendingCommandIdOrNull !== null ||
      a.shellExitOrNull !== null ||
      !d.eligible(c, a)
    )
      fail();
    return a;
  }
  function canRegister(c: Connection, a: LocalNetworkApplication) {
    return (
      a.formId === 'NET-003' &&
      a.requestOrNull === null &&
      a.pendingCommandIdOrNull === null &&
      a.sessionOrNull !== null &&
      supported(c) &&
      d.eligible(c, a) &&
      peer.current(a.networkScopeId)?.campaign.status === 'PAUSED' &&
      (peer.admissionCapacity(a.networkScopeId)?.campaign.status ?? 'PAUSED') === 'PAUSED'
    );
  }
  function decorate(c: Connection, a: LocalNetworkApplication, message: Snapshot): Snapshot {
    const { base } = message.presentation;
    if (base.formId !== 'NET-003' || !canRegister(c, a)) return message;
    return {
      ...message,
      presentation: {
        ...message.presentation,
        base: {
          ...base,
          availableActionKeys: [...base.availableActionKeys, 'NET-003::CTA::006'],
        },
      },
    };
  }
  function presentation(
    c: Connection,
    b: Delivery,
    state: LocalRecipient,
    id: string,
    reason: 'HOST_SYSTEM_EVENT' | 'COMMAND_DESTINATION' | 'RECONNECT' | 'FORM_ACTION',
  ): Snapshot {
    const a = verifiedApp(c, b);
    const current = b.current ?? fail();
    if (
      state.pending ||
      !same(current.registration, state.registration) ||
      sha(json(current)) !== state.digest ||
      !peer.current(a.networkScopeId)
    )
      fail();
    const formId = recipientForm(current, state.diff);
    const revisions = recipientVector(a, state);
    const campaignId = current.registration.address.campaignId;
    const payload = {
      contextId: b.contextId,
      networkScopeId: a.networkScopeId,
      campaignId,
      deviceId: a.ownerDeviceId,
      controllerSeat: a.tabId,
      importedRecipient: current,
      ...revisions,
    };
    const values = [campaignId];
    if (formId === 'NET-028') values.push(current.offerOrNull?.candidateId ?? fail());
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'player',
      revisions,
      presentation: {
        layers: [],
        assignment: { correlationId: id, reason },
        base: {
          formId,
          formType: 'screen',
          availableActionKeys: importActions(formId, current, c.executableWorkflowCommandIds),
          routeTemplate:
            formId === 'NET-028'
              ? '/campaigns/:campaignId/imported-candidate/:candidateId/owner-link'
              : '/player/campaigns/:campaignId/network/' + formId.toLowerCase(),
          routeBindings: values.map((value, parameterIndex) => ({
            value,
            parameterIndex,
            source: 'inherited',
          })),
          roleFilteredPayload: payload as unknown as JsonObject,
        },
      },
    };
  }
  function store(c: Connection, b: Delivery, state: LocalRecipient, event: RecipientEvent) {
    const a = verifiedApp(c, b);
    const guard = d.guard(c, a);
    return commitLocalRecipient(db, b.scope, state, event, () => {
      verify(c, b);
      guard();
    });
  }
  function publish(
    c: Connection,
    b: Delivery,
    state: LocalRecipient,
    id: string,
    reason: 'HOST_SYSTEM_EVENT' | 'COMMAND_DESTINATION' | 'RECONNECT' | 'FORM_ACTION',
  ) {
    const snapshot = presentation(c, b, state, id, reason);
    d.unwatch(c);
    if (reason === 'RECONNECT') capabilities(c, b.send, id, snapshot.revisions);
    b.send(snapshot);
    b.delivered = state.digest;
  }
  async function reconnectRecipient(c: Connection, b: Delivery, state: LocalRecipient) {
    const app = verifiedApp(c, b);
    const confirm = () => {
      const saved = readLocalRecipient(db, b.scope);
      if (
        !saved.signature ||
        saved.signature !== state.signature ||
        (!saved.registration && saved.pending?.intent.kind !== 'REGISTER')
      )
        fail();
    };
    confirm();
    await d.reconnectImport(c, app);
    if (!same(verifiedApp(c, b), app)) fail();
    confirm();
  }
  async function synchronize(
    c: Connection,
    b: Delivery,
    state: LocalRecipient,
    mode: 'READ' | 'APPLY' | 'RECOVER',
  ) {
    const a = verifiedApp(c, b);
    const { networkScopeId, ownerDeviceId } = a;
    const session = a.sessionOrNull ?? fail();
    const currentGuard = d.guard(c, a);
    if (!peer.current(networkScopeId)) await reconnectRecipient(c, b, state);
    let channel = peer.current(networkScopeId) ?? fail();
    const check = () => {
      verify(c, b);
      currentGuard();
      const pin = readLocalNetworkHostPin(db, ownerDeviceId, session.campaignProof.campaignId);
      if (
        !pin ||
        channel.closed ||
        channel.needsHostPin ||
        peer.current(networkScopeId) !== channel ||
        channel.deviceIdentity.ownerDeviceId !== ownerDeviceId ||
        channel.hostIdentity.ownerDeviceId === ownerDeviceId ||
        !same(pin.identity, channel.hostIdentity) ||
        channel.campaign.campaignId !== session.campaignProof.campaignId
      )
        fail();
    };
    const knownDigest =
      mode === 'READ' && b.current && sha(json(b.current)) === state.digest ? state.digest : null;
    const fetchCurrent = () =>
      exchangeImport(
        db,
        channel,
        {
          binding: {
            technicalSessionId: session.technicalSessionId,
            receiptId: session.receiptId,
            controllerSeat: a.tabId,
          },
          mode,
          registrationId: state.registration?.receiptId ?? null,
          intent: state.pending?.intent ?? null,
          knownDigest,
        },
        d.config.transfer,
        check,
      );
    const reply = await fetchCurrent().catch(async (error: unknown) => {
      // An idle timeout may race the first packet of a poll. Reconcile this
      // exact OPEN and SESSION on a newly pinned channel before one fresh read.
      // A mutation with an unknown outcome always goes through durable recovery.
      if (mode !== 'READ' || state.pending || !peer.lostReadChannel(networkScopeId, channel, error))
        throw error;
      verify(c, b);
      currentGuard();
      await reconnectRecipient(c, b, state);
      channel = peer.current(networkScopeId) ?? fail();
      return fetchCurrent();
    });
    check();
    if (reply === 'UNCHANGED') return state;
    const ready =
      reply.acknowledgement?.kind === 'READY' ? reply.acknowledgement.receipt : state.lastReady;
    if (ready) {
      // The command and the current lobby are separate facts. New admissions can
      // invalidate a Ready proof even without an intervening readiness event.
      const lobby = reply.current?.admissionOrNull?.lobbyOrNull ?? fail();
      if (
        lobby.readinessRevision < ready.readinessRevision ||
        (lobby.lobbySnapshotRevision === ready.lobbySnapshotRevision &&
          (!same(lobby.includedCampaignCharacterIds, ready.includedCampaignCharacterIds) ||
            (lobby.readinessRevision === ready.readinessRevision && lobby.ready !== ready.ready)))
      )
        fail();
    }
    if (state.pending) {
      state = store(
        c,
        b,
        state,
        reply.acknowledgement
          ? { kind: 'ACK', acknowledgement: reply.acknowledgement }
          : { kind: 'FENCED_ABSENT', commandId: state.pending.request.commandId },
      );
    }
    if (!same(reply.current?.registration ?? null, state.registration)) fail();
    if (reply.current) {
      const digest = sha(json(reply.current));
      if (state.digest !== digest) state = store(c, b, state, { kind: 'OBSERVE', digest });
    }
    b.current = reply.current;
    return state;
  }
  function terminal(state: LocalRecipient) {
    for (const ack of state.receipts.values()) {
      const result = ack.result['acknowledgement'] as JsonObject;
      if (result['kind'] === 'CLAIM' && (result['receipt'] as JsonObject)['decision'] === 'DECLINE')
        return {
          id: ack.commandId,
          requestJson: json(state.commands.get(ack.commandId)?.request ?? fail()),
        };
    }
    return state.menu ? { id: state.menu.navigationId, requestJson: state.menu.requestJson } : null;
  }
  async function exit(
    c: Connection,
    b: Delivery,
    state: LocalRecipient,
    shell: LocalNetworkShell,
    id: string,
    reason: 'COMMAND_DESTINATION' | 'RECONNECT' | 'FORM_ACTION',
  ) {
    verify(c, b);
    const original = terminal(state) ?? fail();
    const closeId = 'import-exit:' + original.id;
    const { ownerDeviceId, networkScopeId } = b.scope;
    const closed = readLocalNetworkTabClosure(db, ownerDeviceId, networkScopeId);
    if (!closed) {
      const app = verifiedApp(c, b);
      commitLocalNetworkTabClose(
        db,
        {
          ...b.scope,
          closeCommandId: closeId,
          closeReceiptId: randomUUID(),
          expectedRevisions: storage.vectorOf(app),
          applicationExit: {
            schemaVersion: 1,
            clientRequestJson: original.requestJson,
            target: { kind: 'PLAYER_MENU' },
          },
        },
        () => verify(c, b),
      );
    } else if (
      closed.request.closeCommandId !== closeId ||
      closed.request.applicationExit?.clientRequestJson !== original.requestJson ||
      closed.request.applicationExit.target.kind !== 'PLAYER_MENU'
    )
      fail();
    forget(c);
    c.networkScopeId = null;
    c.contextId = null;
    const target = await shell.exitToPlayer(original.id);
    if (d.owner(c) !== ownerDeviceId) fail();
    if (reason === 'RECONNECT') capabilities(c, b.send, id, target.revisions);
    b.send({
      ...target,
      presentation: { ...target.presentation, assignment: { correlationId: id, reason } },
    });
  }
  async function resume(
    m: Resume,
    c: Connection,
    shell: LocalNetworkShell,
    send: Send,
    scope: LocalNetworkScope,
  ) {
    if (
      (c.networkScopeId === null && shell.formId !== null) ||
      (c.networkScopeId !== null && c.networkScopeId !== scope.networkScopeId) ||
      (m.messageType === 'session.reconnect' && m.deviceId !== scope.ownerDeviceId)
    )
      fail();
    exclusive(c, scope.networkScopeId);
    c.executableWorkflowCommandIds = m.supportedWorkflowCommandIds;
    if (!supported(c)) fail();
    let state = readLocalRecipient(db, scope);
    c.networkScopeId = scope.networkScopeId;
    c.contextId = randomUUID();
    shell.enterNetwork();
    const b = bind(c, send);
    if (!terminal(state) && (state.pending || state.registration)) {
      await reconnectRecipient(c, b, state);
      state = await synchronize(c, b, state, state.pending ? 'RECOVER' : 'READ');
    }
    // Fencing can prove that REGISTER never arrived. Only this return to the
    // ordinary picker needs the capacity of the newly authenticated channel.
    // Build the projection before publishing any part of the reconnect reply.
    let ordinary: Snapshot | null = null;
    if (!state.registration) {
      if (state.pending || terminal(state)) fail();
      const app = verifiedApp(c, b);
      await d.refreshCapacity(c);
      if (
        !same(verifiedApp(c, b), app) ||
        readLocalRecipient(db, scope).signature !== state.signature
      )
        fail();
      ordinary = d.snapshot(c, m.reconnectRequestId, 'RECONNECT');
    }
    for (const commandId of m.unacknowledgedCommandIds) {
      const ack = state.receipts.get(commandId);
      if (ack) receipt(send, ack, true);
      else refuse(send, commandId, m.knownRevisions);
    }
    if (terminal(state)) return exit(c, b, state, shell, m.reconnectRequestId, 'RECONNECT');
    if (state.registration) publish(c, b, state, m.reconnectRequestId, 'RECONNECT');
    else {
      deliveries.delete(c);
      const message = ordinary ?? fail();
      capabilities(c, send, m.reconnectRequestId, message.revisions);
      send(message);
    }
  }
  async function command(
    c: Connection,
    b: Delivery,
    state: LocalRecipient,
    request: ImportBrowserCommand,
    shell: LocalNetworkShell,
  ) {
    const app = verifiedApp(c, b);
    const known = state.commands.get(request.commandId);
    if (known) {
      if (!state.pending && !state.receipts.has(request.commandId)) {
        refuse(b.send, request.commandId, recipientVector(app, state));
        if (!state.registration) deliveries.delete(c);
        return;
      }
      if (!same(known.request, request) || !state.registration) fail();
      state = await synchronize(c, b, state, 'READ');
    } else {
      if (state.pending || !c.executableWorkflowCommandIds.includes(request.workflowCommandId))
        fail();
      const action = actionOf(request);
      let projection: JsonObject, revisions: RevisionVector;
      if (action === 'NET-003::CTA::006') {
        // The channel may have idled out while the user was comparing labels.
        // Reconcile the original OPEN receipt and SESSION before journaling.
        if (!state.registration && !peer.current(app.networkScopeId)) {
          await d.reconnect(c, true);
          if (!same(verifiedApp(c, b), app)) fail();
        }
        if (state.registration || !canRegister(c, app)) fail();
        projection = {
          contextId: b.contextId,
          networkScopeId: app.networkScopeId,
          campaignId: app.sessionOrNull?.campaignProof.campaignId ?? fail(),
        };
        revisions = storage.vectorOf(app);
      } else {
        const previous = presentation(c, b, state, request.commandId, 'COMMAND_DESTINATION');
        if (
          !previous.presentation.base.availableActionKeys.includes(action) ||
          state.digest !== b.delivered
        )
          fail();
        projection = previous.presentation.base.roleFilteredPayload;
        revisions = previous.revisions;
      }
      const expected = importBrowserCommand(
        action,
        request.commandId,
        revisions,
        projection,
        request.payload['label'],
      );
      const session = app.sessionOrNull ?? fail();
      if (
        !same(request, expected) ||
        usesIdentity(projection, request.commandId) ||
        [
          session.technicalSessionId,
          session.attemptId,
          session.receiptId,
          app.tabId,
          peer.current(app.networkScopeId)?.hostIdentity.ownerDeviceId,
        ].includes(request.commandId)
      )
        fail();
      const intent = asIntent(request, b.current);
      assertImportIntentFits(intent);
      state = store(c, b, state, { kind: 'INTENT', request, intent });
      state = await synchronize(c, b, state, 'APPLY');
    }
    const ack = state.receipts.get(request.commandId) ?? fail();
    receipt(b.send, ack, !!known);
    if (terminal(state)) return exit(c, b, state, shell, request.commandId, 'COMMAND_DESTINATION');
    publish(c, b, state, request.commandId, 'COMMAND_DESTINATION');
  }
  async function handle(
    m: LocalNetworkClientMessage,
    c: Connection,
    shell: LocalNetworkShell,
    send: Send,
  ): Promise<boolean> {
    const networkScopeId =
      m.messageType === 'network.local-context.resume' ? m.networkScopeId : c.networkScopeId;
    if (!networkScopeId) return false;
    const applies = localRecipientExists(db, { networkScopeId });
    const workflow =
      m.messageType === 'command.request' &&
      m.commandKind === 'workflow-command' &&
      (m.workflowCommandId === REGISTER_IMPORT ||
        m.workflowCommandId === CLAIM_IMPORT ||
        ((m.workflowCommandId === DECIDE_IMPORT || m.workflowCommandId === READY_IMPORT) &&
          applies));
    if (!workflow && !applies) return false;
    const scope = { ownerDeviceId: d.owner(c), networkScopeId };
    if (m.messageType === 'network.local-context.resume' || m.messageType === 'session.reconnect') {
      const state = readLocalRecipient(db, scope);
      if (!state.registration && !state.pending) return false;
      await resume(m, c, shell, send, scope);
      return true;
    }
    let state = readLocalRecipient(db, scope);
    if (
      (!workflow ||
        m.workflowCommandId === DECIDE_IMPORT ||
        m.workflowCommandId === READY_IMPORT) &&
      !state.registration &&
      !state.pending
    )
      return false;
    const b = bind(c, send);
    try {
      if (workflow) await command(c, b, state, m as ImportBrowserCommand, shell);
      else if (m.messageType === 'navigation.form-action') {
        const latest = await synchronize(c, b, state, 'READ');
        if (state.digest !== latest.digest) fail();
        const existing = state.navigations.get(m.navigationRequestId);
        if (existing === undefined) {
          const view = presentation(c, b, state, m.navigationRequestId, 'FORM_ACTION');
          if (
            view.presentation.base.formId !== m.sourceFormId ||
            !view.presentation.base.availableActionKeys.includes(m.actionKey) ||
            view.revisions.projectionRevision !== m.expectedProjectionRevision
          )
            fail();
          const fields = { navigationId: m.navigationRequestId, requestJson: json(m) };
          if (m.actionKey === 'NET-007::CTA::003')
            state = store(c, b, state, { ...fields, kind: 'MENU' });
          else if (
            [
              'NET-006::CTA::001',
              'NET-007::CTA::001',
              'NET-027::CTA::001',
              'NET-027::CTA::002',
            ].includes(m.actionKey)
          )
            state = store(c, b, state, {
              ...fields,
              kind: 'VIEW',
              diff: m.sourceFormId !== 'NET-027',
            });
          else fail();
        } else if (existing !== json(m)) fail();
        if (state.menu) await exit(c, b, state, shell, m.navigationRequestId, 'FORM_ACTION');
        else publish(c, b, state, m.navigationRequestId, 'FORM_ACTION');
      } else fail();
    } catch (error) {
      const latest = readLocalRecipient(db, scope);
      if (
        latest.pending ||
        terminal(latest) ||
        latest.signature !== state.signature ||
        (m.messageType === 'command.request' &&
          same(latest.commands.get(m.commandId)?.request ?? null, m))
      ) {
        // A send failure cannot turn a durable outcome into a refusal. Recovery
        // fences the previous SESSION lease before testing for an absent result.
        forget(c);
        throw error;
      }
      if (!latest.registration) deliveries.delete(c);
      const revisions = recipientVector(readLocalNetworkApplication(db, scope), latest);
      if (m.messageType === 'command.request') refuse(send, m.commandId, revisions);
      else if (m.messageType === 'navigation.form-action')
        send({
          messageType: 'navigation.form-action.refusal',
          protocolVersion: 2,
          navigationRequestId: m.navigationRequestId,
          presentationUnchanged: true,
          revisions,
          refusal: { code: 'NAVIGATION_UNAVAILABLE' },
        });
      else throw error;
    }
    return true;
  }
  return {
    handle,
    decorate,
    forget,
    get watching() {
      return deliveries.size > 0;
    },
    async poll() {
      for (const [c, b] of deliveries) {
        try {
          verify(c, b);
          const current = readLocalRecipient(db, b.scope);
          if (!current.registration || current.pending || terminal(current)) fail();
          const state = await synchronize(c, b, current, 'READ');
          if (state.digest !== b.delivered)
            publish(c, b, state, 'import-view:' + state.digest, 'HOST_SYSTEM_EVENT');
        } catch {
          forget(c);
          c.retireImport?.();
        }
      }
    },
    close() {
      for (const c of deliveries.keys()) forget(c);
    },
  };
}
