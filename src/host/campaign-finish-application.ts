import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import {
  readActiveLocalGmContext,
  readCampaignCreationCursor,
  readLocalGmProfile,
  returnFinishedCampaignToMenu,
  type GmRequestReviewScope,
} from '../persistence/campaign-creation.js';
import {
  commitCampaignFinish,
  readCampaignFinish,
  readCampaignFinishPreview,
  readMenuFinishReceipt,
} from '../persistence/campaign-finish.js';
import { loadDeviceId } from '../persistence/index.js';
import { hostLocalCampaignOperationsSettled } from '../persistence/host-local-campaign-operations.js';
import { readAppliedMigrationVersion } from '../persistence/migrations/index.js';
import { NetworkApplicationStoreError } from '../persistence/network-local-application.js';
import {
  CAMPAIGN_FINISH,
  archiveMenuPrefix,
  campaignArchiveConfirmationValue,
  campaignFinishProjectionValue,
  campaignFinishPendingRequest,
  campaignFinishReceiptValue,
  type CampaignFinishRequest,
} from '../shared/campaign-finish.js';
import type { CommandReceipt, JsonObject, RevisionVector } from '../shared/wire-protocol.js';
import type { PresentedBaseForm, FormActionIntentV2Message } from '../shared/wire-v2-protocol.js';
import type { CampaignConnection } from './campaign-creation.js';
import { verifyMasterSecret } from './campaign-secret.js';
import { GM_LINK_COMMANDS } from '../shared/gm-import.js';

type Scope = GmRequestReviewScope;
type Preview = ReturnType<typeof readCampaignFinishPreview>;
type Archive = NonNullable<ReturnType<typeof readCampaignFinish>>;
type PreviewArgs = Parameters<typeof readCampaignFinishPreview>;
function deny(): never {
  throw new NetworkApplicationStoreError('UNAVAILABLE');
}
function same(actual: unknown, expected: unknown) {
  if (!isDeepStrictEqual(actual, expected))
    throw new NetworkApplicationStoreError('IDEMPOTENCY_CONFLICT');
}

function confirmation(
  scope: Scope,
  archive: Pick<Archive, 'receipt' | 'request' | 'masterAuthorityRevision'>,
) {
  const prior = archive.request.expectedRevisions;
  const revisions = {
    stateRevision: prior.stateRevision + 1,
    projectionRevision: prior.projectionRevision + 1,
    actorVisibilityRevision: prior.actorVisibilityRevision + 1,
  };
  const payload = campaignArchiveConfirmationValue({
    ...archive.receipt,
    ...revisions,
    contextId: scope.gmLocalContextId,
    masterAuthorityRevision: archive.masterAuthorityRevision,
    formId: 'CMP-012',
    readOnly: true,
  });
  const result = { ...payload };
  const receipt: CommandReceipt = {
    receiptId: payload.receiptId,
    commandId: payload.commandId,
    result,
    revisions,
  };
  const base: PresentedBaseForm = {
    formType: 'screen',
    formId: 'CMP-012',
    routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-012',
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: scope.campaignId }],
    availableActionKeys: ['CMP-012::CTA::002'],
    roleFilteredPayload: result,
  };
  return { presentation: { base, revisions }, receipt };
}

/** CMP-013 belongs to the current signed GM panel. CMP-012 must never require
 * reading the completed campaign through a PAUSED/HOSTING authority path. */
export function createCampaignFinishApplication(d: {
  db: Database.Database;
  authority(c: CampaignConnection): Scope;
  validate: PreviewArgs[2];
  rules(): PreviewArgs[3];
  pending(id: string): number;
  confirmDialog(c: CampaignConnection, expected: RevisionVector): void;
  stop(id: string): Promise<void>;
}) {
  const { db } = d;
  const enabled = readAppliedMigrationVersion(db) >= 31;
  function admitted(c: CampaignConnection) {
    return (
      enabled &&
      !!c.executableReview?.includes(CAMPAIGN_FINISH) &&
      Object.values(GM_LINK_COMMANDS).every((id) => c.executableReview?.includes(id)) &&
      !!c.executableReview.includes('UI-CMD-CHAR-IMPORT-COMMIT')
    );
  }
  function subject(c: CampaignConnection, own: Scope) {
    if (!admitted(c)) deny();
    same(d.authority(c), own);
    const cursor = readCampaignCreationCursor(db, own.gmLocalContextId);
    if (cursor.kind !== 'QUEUE' || cursor.formId !== 'GM-001' || cursor.targetId !== own.campaignId)
      deny();
    const context = readActiveLocalGmContext(db, own.ownerDeviceId) ?? deny();
    const profile = readLocalGmProfile(db, own.ownerDeviceId) ?? deny();
    if (
      context.gmLocalContextId !== own.gmLocalContextId ||
      context.masterProfileId !== profile.masterProfileId
    )
      deny();
    return {
      masterProfileId: profile.masterProfileId,
      masterAuthorityRevision: profile.masterAuthorityRevision,
    };
  }
  function read(c: CampaignConnection, own: Scope) {
    const current = readCampaignFinish(db, own);
    if (current) {
      const owner = subject(c, own);
      same(owner.masterProfileId, current.masterProfileId);
      same(owner.masterAuthorityRevision, current.masterAuthorityRevision);
    }
    return current;
  }
  function terminal(c: CampaignConnection) {
    if (!enabled || !c.gmLocalContextId || !c.trusted()) return null;
    // Routing also sees unknown context IDs. Leave those to the normal guarded
    // handler so it can return its typed refusal without trying to open a cursor.
    if (
      !db
        .prepare(
          `SELECT 1 FROM campaign_private_owner o
       JOIN campaign c ON c.campaign_id=o.campaign_id
       LEFT JOIN campaign_finish f ON f.campaign_id=o.campaign_id
       WHERE o.context_id=? AND (f.campaign_id IS NOT NULL OR c.lifecycle_state='IMMUTABLE_ARCHIVE')
       LIMIT 1`,
        )
        .get(c.gmLocalContextId)
    )
      return null;
    const cursor = readCampaignCreationCursor(db, c.gmLocalContextId);
    if (cursor.kind !== 'QUEUE' || cursor.formId !== 'GM-001') return null;
    const own = d.authority(c);
    const saved = read(c, own);
    return saved ? confirmation(own, saved) : null;
  }
  function pending(own: Scope) {
    const other = d.pending(own.campaignId);
    const safeBoundary = hostLocalCampaignOperationsSettled(db, own.ownerDeviceId, own.campaignId);
    return { safeBoundary, pendingOperationCount: other };
  }
  function available(c: CampaignConnection, own: Scope) {
    if (!admitted(c)) return false;
    const active = readActiveLocalGmContext(db, own.ownerDeviceId);
    if (active?.gmLocalContextId !== own.gmLocalContextId) return false;
    subject(c, own);
    const boundary = pending(own);
    return boundary.safeBoundary && boundary.pendingOperationCount === 0;
  }
  function preview(c: CampaignConnection, own: Scope, revisions: RevisionVector) {
    const owner = subject(c, own);
    const { campaignRevision, finalCheckpointHash, activeCopyCount, totalCopyCount } =
      readCampaignFinishPreview(db, own, d.validate, d.rules());
    return campaignFinishProjectionValue({
      ...revisions,
      formId: 'CMP-013',
      contextId: own.gmLocalContextId,
      campaignId: own.campaignId,
      masterAuthorityRevision: owner.masterAuthorityRevision,
      campaignRevision,
      ...pending(own),
      finalCheckpointPreview: { finalCheckpointHash, activeCopyCount, totalCopyCount },
    });
  }
  async function commit(
    c: CampaignConnection,
    m: CampaignFinishRequest,
    onCommitted: (own: Scope) => void,
  ) {
    const own = d.authority(c),
      owner = subject(c, own);
    const { commandId, expectedRevisions, payload } = campaignFinishPendingRequest(m);
    const password = m.payload['gmTransferPassword'];
    if (
      typeof password !== 'string' ||
      payload['contextId'] !== own.gmLocalContextId ||
      payload['campaignId'] !== own.campaignId ||
      payload['masterAuthorityRevision'] !== owner.masterAuthorityRevision
    )
      deny();
    const request = {
      campaignId: own.campaignId,
      commandId,
      expectedRevisions,
      expectedCampaignRevision: payload['expectedCampaignRevision'] as number,
      finalCheckpointHash: payload['finalCheckpointHash'] as string,
    };
    const saved = read(c, own);
    if (saved) same(saved.request, request);
    const rules = d.rules();
    function check(
      before: Pick<Preview, 'campaignRevision' | 'finalCheckpointHash' | 'effectiveVerifier'>,
      verifier: JsonObject,
    ) {
      same(subject(c, own), owner);
      d.confirmDialog(c, expectedRevisions);
      if (
        !available(c, own) ||
        before.campaignRevision !== request.expectedCampaignRevision ||
        before.finalCheckpointHash !== request.finalCheckpointHash
      )
        deny();
      same(before.effectiveVerifier, verifier);
    }
    const source = saved ?? readCampaignFinishPreview(db, own, d.validate, rules);
    const verifier = source.effectiveVerifier;
    if (!saved) check(source as Preview, verifier);
    if (!(await verifyMasterSecret(password, verifier))) deny();
    same(subject(c, own), owner);
    if (saved) {
      const again = read(c, own) ?? deny();
      same(again, saved);
      const result = confirmation(own, again);
      campaignFinishReceiptValue(result.receipt, m);
      return { ...result, own, replayed: true };
    }
    const value = commitCampaignFinish(
      db,
      own,
      request,
      {
        archiveId: randomUUID(),
        checkpointId: randomUUID(),
        receiptId: randomUUID(),
        completedAt: new Date().toISOString(),
      },
      d.validate,
      rules,
      (before, phase) => {
        same(subject(c, own), owner);
        if (phase === 'REPLAY') deny();
        check(before, verifier);
      },
    );
    // The durable state alone fences all writers, even if a transport fails to close.
    // Start revocation synchronously before any response or intervening task.
    onCommitted(own);
    const stopped = d.stop(own.campaignId);
    const result = confirmation(own, {
      masterAuthorityRevision: owner.masterAuthorityRevision,
      request,
      receipt: value.receipt,
    });
    await stopped;
    campaignFinishReceiptValue(result.receipt, m);
    same(terminal(c), result);
    return { ...result, own, replayed: value.replayed };
  }
  function leave(c: CampaignConnection, m: FormActionIntentV2Message) {
    const own = d.authority(c),
      saved = read(c, own) ?? deny();
    const result = confirmation(own, saved);
    const prefix = archiveMenuPrefix(saved.receipt.archiveId);
    if (
      m.actionKey !== 'CMP-012::CTA::002' ||
      m.sourceFormId !== 'CMP-012' ||
      !m.navigationRequestId.startsWith(prefix) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        m.navigationRequestId.slice(prefix.length),
      ) ||
      m.expectedProjectionRevision !== result.presentation.revisions.projectionRevision
    )
      deny();
    returnFinishedCampaignToMenu(db, own, saved.receipt.archiveId, () => {
      subject(c, own);
    });
    return own;
  }
  function menuReceipt(c: CampaignConnection, commandId: string) {
    if (!enabled || !admitted(c) || !c.trusted() || !c.gmLocalContextId) return null;
    const saved = readMenuFinishReceipt(db, loadDeviceId(db), c.gmLocalContextId, commandId);
    return saved ? confirmation(saved.scope, saved).receipt : null;
  }
  return { admitted, available, preview, terminal, commit, leave, menuReceipt };
}
