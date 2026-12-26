import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readActiveLocalGmContext, readLocalGmProfile } from '../persistence/campaign-creation.js';
import { readCampaignCheckpointHistory } from '../persistence/campaign-checkpoint-history.js';
import { hostLocalCampaignOperationsSettled } from '../persistence/host-local-campaign-operations.js';
import { readAppliedMigrationVersion } from '../persistence/migrations/index.js';
import type { GmRequestReviewSource } from '../persistence/network-device-request.js';
import {
  campaignCheckpointActions,
  campaignCheckpointHistoryValue,
  checkpointNavigationValue,
  type CampaignCheckpointState,
} from '../shared/campaign-checkpoint-history.js';
import {
  campaignLifecycleGmActions,
  campaignLifecycleGmProjectionValue,
} from '../shared/campaign-lifecycle.js';
import type { JsonObject } from '../shared/wire-protocol.js';
import type { FormActionIntentV2Message, PresentedBaseForm } from '../shared/wire-v2-protocol.js';
import type { CampaignConnection } from './campaign-creation.js';
import { canonicalPostSaveJson, postSaveSha256 } from './local-character-export.js';

type ReadArgs = Parameters<typeof readCampaignCheckpointHistory>;
type Visit = {
  readonly checkpointInspection: string;
  readonly visitRequestId: string;
  readonly versionHashOrNull: string | null;
  readonly historyDigest: string;
};
type Session = {
  readonly key: Buffer;
  readonly used: Set<string>;
  last?: FormActionIntentV2Message;
  visit: Visit | null;
};

function unavailable(): never {
  throw new Error('Checkpoint inspection unavailable');
}

function stateFields(state: CampaignCheckpointState): CampaignCheckpointState {
  const { campaignStatus } = state;
  if (state.timeState === 'UNSET') return { campaignStatus, timeState: state.timeState };
  const time = { campaignTimestamp: state.campaignTimestamp, dayPhase: state.dayPhase };
  return state.timeState === 'INITIAL_TIME'
    ? { campaignStatus, timeState: state.timeState, ...time }
    : { campaignStatus, timeState: state.timeState, ...time, clockMode: state.clockMode };
}

export function createCheckpointInspection(d: {
  db: ReadArgs[0];
  validate: ReadArgs[2];
  rules(): ReadArgs[3];
  pending(id: string): number;
}) {
  const enabled = readAppliedMigrationVersion(d.db) >= 32;
  const sessions = new WeakMap<CampaignConnection, Session>();

  function subject(c: CampaignConnection, source: GmRequestReviewSource) {
    const { ownerDeviceId, gmLocalContextId, campaignId } = source.scope;
    if (
      !enabled ||
      !c.trusted() ||
      c.gmLocalContextId !== gmLocalContextId ||
      !c.executableReview?.includes('UI-CMD-CAMPAIGN-SETTINGS-SET') ||
      source.cursor.kind !== 'QUEUE' ||
      source.cursor.formId !== 'CMP-008' ||
      source.cursor.targetId !== campaignId ||
      source.viewOrNull?.formId !== 'CMP-008' ||
      d.pending(campaignId) !== 0
    )
      return null;
    const context = readActiveLocalGmContext(d.db, ownerDeviceId);
    const profile = readLocalGmProfile(d.db, ownerDeviceId);
    if (
      !profile ||
      context?.gmLocalContextId !== gmLocalContextId ||
      profile.masterProfileId !== context.masterProfileId ||
      profile.masterProfileId !== source.context.masterProfileId ||
      profile.masterProfileId !== source.privateOwner.masterProfileId ||
      !hostLocalCampaignOperationsSettled(d.db, ownerDeviceId, campaignId)
    )
      return null;
    return {
      masterProfileId: profile.masterProfileId,
      masterAuthorityRevision: profile.masterAuthorityRevision,
    };
  }

  /** Sign only a verified native settings presentation. The key stays on this
   * connection and expires with its GM grant, including a host-seat handoff. */
  function offer(c: CampaignConnection, source: GmRequestReviewSource, base: PresentedBaseForm) {
    const authority = subject(c, source);
    if (!authority || base.formId !== 'CMP-008') return base;
    let session = sessions.get(c);
    if (!session) {
      session = { key: randomBytes(32), used: new Set(), visit: null };
      sessions.set(c, session);
    }
    const checkpointInspection = createHmac('sha256', session.key)
      .update(canonicalPostSaveJson({ scope: source.scope, authority, base }))
      .digest('hex');
    const payload = { ...base.roleFilteredPayload, checkpointInspection };
    const settings = campaignLifecycleGmProjectionValue(payload);
    return {
      ...base,
      roleFilteredPayload: payload,
      availableActionKeys: campaignLifecycleGmActions(
        'CMP-008',
        settings,
        c.executableReview ?? [],
      ),
    };
  }

  /** The caller rebuilt the signed parent and its authority in this same
   * synchronous read. No navigation or selection enters the durable GM queue. */
  function inspect(
    c: CampaignConnection,
    source: GmRequestReviewSource,
    parent: PresentedBaseForm,
    request?: FormActionIntentV2Message,
    confirmScope?: () => void,
  ) {
    const session = sessions.get(c) ?? unavailable();
    const previous = session.visit;
    const settings = campaignLifecycleGmProjectionValue(parent.roleFilteredPayload);
    const proof = settings.checkpointInspection ?? unavailable();
    const authority = subject(c, source) ?? unavailable();
    const { campaignId, gmLocalContextId, ownerDeviceId } = source.scope;
    if (
      parent.formId !== 'CMP-008' ||
      !parent.availableActionKeys.includes('CMP-008::CTA::002') ||
      settings.campaignId !== campaignId ||
      settings.contextId !== gmLocalContextId ||
      (previous && previous.checkpointInspection !== proof)
    )
      unavailable();
    const replay = request !== undefined && isDeepStrictEqual(request, session.last);
    const nav = request ? checkpointNavigationValue(request.navigationRequestId) : null;
    if (request && nav) {
      if (
        nav.campaignId !== campaignId ||
        nav.contextId !== gmLocalContextId ||
        !timingSafeEqual(Buffer.from(nav.checkpointInspection, 'hex'), Buffer.from(proof, 'hex')) ||
        request.expectedProjectionRevision !== settings.projectionRevision
      )
        unavailable();
      // Only a verified author may receive even their own correlation token.
      confirmScope?.();
      if (!replay) {
        const action = previous
          ? nav.versionHashOrNull
            ? 'CMP-010::CTA::005'
            : 'CMP-010::CTA::001'
          : 'CMP-008::CTA::002';
        if (
          request.sourceFormId !== (previous ? 'CMP-010' : 'CMP-008') ||
          request.actionKey !== action ||
          nav.visitRequestIdOrNull !== (previous?.visitRequestId ?? null) ||
          session.used.has(nav.requestId)
        )
          unavailable();
      }
    } else if (!previous) unavailable();

    const history = readCampaignCheckpointHistory(d.db, source.scope, d.validate, d.rules());
    const { current, versions } = history;
    const latest = versions.at(-1);
    const historyDigest = postSaveSha256(canonicalPostSaveJson(history));
    if (
      history.campaignId !== campaignId ||
      current.campaignStatus !== settings.campaignStatus ||
      (current.timeState === 'STARTED') !== settings.firstStartCompleted ||
      (latest &&
        (latest.stateRevision !== settings.campaignRevision ||
          latest.checkpointHash !== settings.checkpointPreview.checkpointSha256 ||
          !isDeepStrictEqual(stateFields(latest), current))) ||
      (previous && previous.historyDigest !== historyDigest) ||
      !isDeepStrictEqual(subject(c, source), authority)
    )
      unavailable();

    const accept = (visit: Visit | null) => {
      if (!request || !nav || replay) return;
      session.last = { ...request };
      session.used.add(nav.requestId);
      session.visit = visit;
    };
    if (request?.actionKey === 'CMP-010::CTA::001')
      return { base: parent, accept: () => accept(null) };

    const versionHash = nav?.versionHashOrNull ?? previous?.versionHashOrNull;
    const selected = versionHash
      ? (versions.find((version) => version.versionHash === versionHash) ?? unavailable())
      : (latest ?? null);
    const visitRequestId = nav?.requestId ?? previous?.visitRequestId ?? unavailable();
    const view = campaignCheckpointHistoryValue({
      ...source.cursor.revisions,
      ...stateFields(selected ?? current),
      formId: 'CMP-010',
      contextId: gmLocalContextId,
      campaignId,
      hostDeviceId: ownerDeviceId,
      masterAuthorityRevision: authority.masterAuthorityRevision,
      checkpointViewContext: 'GM_AUTHORIZED',
      checkpointInspection: proof,
      visitRequestId,
      readOnly: true,
      versions,
      selectedVersionOrNull: selected,
      replicas: [],
    });
    const base: PresentedBaseForm = {
      formType: 'screen',
      formId: 'CMP-010',
      routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-010',
      routeBindings: [{ parameterIndex: 0, source: 'inherited', value: campaignId }],
      availableActionKeys: campaignCheckpointActions(view),
      roleFilteredPayload: view as unknown as JsonObject,
    };
    return {
      base,
      accept: () =>
        accept({
          checkpointInspection: proof,
          visitRequestId,
          versionHashOrNull: selected?.versionHash ?? null,
          historyDigest,
        }),
    };
  }

  return {
    offer,
    inspect,
    active: (c: CampaignConnection) => sessions.get(c)?.visit != null,
    forget: (c: CampaignConnection) => sessions.delete(c),
  };
}
