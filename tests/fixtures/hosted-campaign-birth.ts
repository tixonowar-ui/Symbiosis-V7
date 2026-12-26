import { initializeNetworkInstallation } from '../../src/host/network-installation.js';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { campaignQrPayload } from '../../src/shared/campaign-creation.js';
import {
  commitCampaignCreation,
  commitCampaignDraftUpdate,
  createCampaignDraft,
  createLocalGmContext,
  ensureLocalGmProfile,
  navigateCampaignDraft,
  readCampaignDraft,
  readLocalGmProfile,
  type RedactedCampaignDraftRequest,
} from '../../src/persistence/campaign-creation.js';
import {
  validateMasterSecretVerifier,
  type MasterSecretVerifier,
} from '../../src/host/campaign-secret.js';
import type { createCampaignBindManager } from '../../src/host/campaign-bind.js';

const zero = { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 };
const vector = (s: typeof zero) => ({
  stateRevision: s.stateRevision,
  projectionRevision: s.projectionRevision,
  actorVisibilityRevision: s.actorVisibilityRevision,
});

export async function createFixtureHostedCampaign(
  db: Database.Database,
  bind: ReturnType<typeof createCampaignBindManager>,
  {
    owner,
    port,
    capacity,
    title,
    baselineVersion,
    secret,
    createdAt,
    owned,
  }: {
    owner: string;
    port: number;
    capacity: number;
    title: string;
    baselineVersion: string;
    secret: MasterSecretVerifier;
    createdAt: string;
    owned: () => void;
  },
) {
  const loopback = bind.interfaces().find((item) => item.hostAddress === '127.0.0.1');
  if (!loopback) throw new Error('Actual loopback missing');
  const campaignId = randomUUID();
  const context = randomUUID(),
    draftId = randomUUID();
  initializeNetworkInstallation(db);
  ensureLocalGmProfile(db, { ownerDeviceId: owner, masterProfileId: randomUUID() }, owned);
  createLocalGmContext(
    db,
    {
      ownerDeviceId: owner,
      masterProfileId: readLocalGmProfile(db, owner)!.masterProfileId,
      gmLocalContextId: context,
    },
    owned,
  );
  createCampaignDraft(
    db,
    { gmLocalContextId: context, campaignDraftId: draftId, expectedRevisions: zero },
    owned,
  );
  for (const stage of [
    {
      form: 'CMP-001',
      variant: 'METADATA',
      values: { title, description: null, art: null },
    },
    {
      form: 'CMP-002',
      variant: 'HOST',
      values: {
        hostAddress: '127.0.0.1',
        hostPort: port,
        networkInterface: loopback.networkInterface,
        activePlayerCapacity: capacity,
      },
    },
    { form: 'CMP-003', variant: 'SECRET', values: { secretProvided: true } },
    { form: 'CMP-004', variant: 'MODE', values: { defaultFutureRollMode: 'AUTO' } },
  ] as const) {
    let draft = readCampaignDraft(db, context, draftId);
    if (draft.formId !== stage.form) {
      navigateCampaignDraft(
        db,
        {
          gmLocalContextId: context,
          campaignDraftId: draftId,
          expectedDraftRevision: draft.draftRevision,
          expectedRevisions: vector(draft),
          sourceFormId: draft.formId,
          targetFormId: stage.form,
        },
        owned,
      );
      draft = readCampaignDraft(db, context, draftId);
    }
    commitCampaignDraftUpdate(
      db,
      {
        request: {
          messageType: 'campaign.draft.replace',
          protocolVersion: 3,
          draftUpdateId: randomUUID(),
          scope: {
            gmLocalContextId: context,
            campaignDraftId: draftId,
            sourceFormId: stage.form,
          },
          expectedDraftRevision: draft.draftRevision,
          expectedRevisions: vector(draft),
          variant: stage.variant,
          values: stage.values,
        } as RedactedCampaignDraftRequest,
        ...(stage.variant === 'SECRET'
          ? { secretUpdate: { kind: 'REPLACE' as const, preparedVerifier: { ...secret } } }
          : {}),
      },
      owned,
    );
  }
  let draft = readCampaignDraft(db, context, draftId);
  navigateCampaignDraft(
    db,
    {
      gmLocalContextId: context,
      campaignDraftId: draftId,
      expectedDraftRevision: draft.draftRevision,
      expectedRevisions: vector(draft),
      sourceFormId: draft.formId,
      targetFormId: 'CMP-005',
    },
    owned,
  );
  draft = readCampaignDraft(db, context, draftId);
  const preflight = await bind.prepare(draftId, draft.values.host);
  if (preflight.status !== 'PASS') throw new Error('Actual bind failed');
  commitCampaignCreation(
    db,
    {
      campaignId,
      receiptId: randomUUID(),
      createdAt,
      qrPayload: campaignQrPayload('127.0.0.1', port, campaignId),
      baselineVersion,
      request: {
        protocolVersion: 1,
        messageType: 'command.request',
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CAMPAIGN-CREATE',
        role: 'gm',
        commandId: randomUUID(),
        expectedRevisions: vector(draft),
        payload: {
          stage: 'CAMPAIGN_CREATE',
          sourceFormId: 'CMP-005',
          gmLocalContextId: context,
          campaignDraftId: draftId,
          draftRevision: draft.draftRevision,
          preflightLeaseId: preflight.leaseIdOrNull!,
        },
      },
    },
    (fresh, ctx) => {
      owned();
      if (
        ctx.ownerDeviceId !== owner ||
        fresh.currentVerifier === null ||
        !bind.validate(preflight.leaseIdOrNull!, draftId, fresh.values.host)
      )
        throw new Error('Real CREATE source changed');
      validateMasterSecretVerifier(fresh.currentVerifier);
    },
  );
  bind.retainForCampaign(draftId, campaignId);
  return { campaignId, gmLocalContextId: context };
}
