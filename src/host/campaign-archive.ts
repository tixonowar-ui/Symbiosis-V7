import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import {
  archiveSelection,
  campaignArchiveRow,
  campaignArchiveRowsValue,
  campaignArchiveViewValue,
  requestedArchive,
  type CampaignArchiveView,
  type CampaignArchiveSummary,
} from '@shared/campaign-archive.js';
import type { App011CampaignProjection } from '@shared/campaign-creation.js';
import type {
  FormActionIntentV2Message,
  PresentedBaseForm,
  RevisionVector,
} from '@shared/index.js';
import type { ReadRequestMessage } from '@shared/wire-protocol.js';
import {
  readCampaignArchiveLibrary,
  CampaignArchiveIntegrityError,
} from '../persistence/campaign-archive.js';
import {
  readCampaignCreationCursor,
  readCampaignCreationLibraryState,
  type LocalGmContext,
} from '../persistence/campaign-creation.js';
import type { CampaignConnection } from './campaign-creation.js';
import { validateMasterSecretVerifier } from './campaign-secret.js';

function denied(): never {
  throw new Error('Campaign archive unavailable');
}

interface Offer {
  readonly context: LocalGmContext;
  readonly masterAuthorityRevision: number;
  readonly archives: readonly CampaignArchiveSummary[];
}

export function createCampaignArchiveReader(
  db: Database.Database,
  context: (c: CampaignConnection) => LocalGmContext,
  assertStoredBaseline: (version: string) => void,
  conflictingOperationPending: (id: string) => boolean,
) {
  // A visit belongs to one connection. It never replaces the durable MENU cursor.
  const offered = new WeakMap<CampaignConnection, Offer>();
  const opened = new WeakMap<CampaignConnection, CampaignArchiveView>();
  function reset(c: CampaignConnection) {
    opened.delete(c);
    offered.delete(c);
  }

  function library(c: CampaignConnection, ctx: LocalGmContext): Offer {
    const current = readCampaignArchiveLibrary(
      db,
      ctx.ownerDeviceId,
      ctx.gmLocalContextId,
      (owner) => {
        validateMasterSecretVerifier(owner.verifier);
      },
      assertStoredBaseline,
    );
    if (!isDeepStrictEqual(ctx, context(c))) return denied();
    return { context: ctx, ...current };
  }
  function canPresent(c: CampaignConnection, offer: Offer) {
    return (
      !!c.archiveAllowed?.() &&
      !offer.archives.some(({ campaignId }) => conflictingOperationPending(campaignId))
    );
  }

  function menu(c: CampaignConnection, ctx: LocalGmContext) {
    reset(c);
    let revision = 0;
    function checkedState(): App011CampaignProjection['campaignLibraryState'] {
      let offer: Offer | null = null;
      if (readCampaignCreationCursor(db, ctx.gmLocalContextId).kind === 'MENU') {
        offer = library(c, ctx);
        revision = offer.masterAuthorityRevision;
        if (offer.archives.length && !canPresent(c, offer))
          return { status: 'ARCHIVE_UNAVAILABLE' };
      }
      const counts = readCampaignCreationLibraryState(db, ctx.gmLocalContextId);
      if (counts.draftCount > 0) return { status: 'DRAFT_AVAILABLE', ...counts };
      if (counts.pausedCampaignCount > 0) return { status: 'HOST_RECOVERABLE', ...counts };
      if (!offer?.archives.length) return { status: 'NO_CAMPAIGNS', ...counts };
      const archives = campaignArchiveRowsValue(offer.archives.map(campaignArchiveRow));
      offered.set(c, offer);
      return { status: 'ARCHIVE_ONLY', draftCount: 0, pausedCampaignCount: 0, archives };
    }
    let campaignLibraryState: App011CampaignProjection['campaignLibraryState'];
    try {
      campaignLibraryState = checkedState();
    } catch (error) {
      // The launch envelope can precede a different durable draft. Its resume
      // still needs to run when a previous archive fails authentication.
      if (!(error instanceof CampaignArchiveIntegrityError)) throw error;
      campaignLibraryState = { status: 'ARCHIVE_UNAVAILABLE' };
    }
    const payload: App011CampaignProjection = {
      gmLocalContextId: ctx.gmLocalContextId,
      hostDeviceId: ctx.ownerDeviceId,
      masterAuthorityRevision: revision,
      campaignLibraryState,
      masterAuthorityState: {
        status: 'CONFIRMED_LOCAL',
        masterProfileId: ctx.masterProfileId,
        revision,
      },
    };
    const available: PresentedBaseForm['availableActionKeys'] =
      campaignLibraryState.status === 'ARCHIVE_ONLY'
        ? ['APP-011::CTA::001', 'APP-011::CTA::003', 'APP-011::CTA::006', 'APP-011::CTA::008']
        : campaignLibraryState.status === 'ARCHIVE_UNAVAILABLE'
          ? ['APP-011::CTA::001']
          : ['APP-011::CTA::001', 'APP-011::CTA::006'];
    return { payload, available };
  }

  function verify(c: CampaignConnection, id: string, revisions: RevisionVector) {
    const ctx = context(c);
    const offer = offered.get(c) ?? denied();
    const current = library(c, ctx);
    if (!canPresent(c, current)) return denied();
    if (
      !isDeepStrictEqual(offer, current) ||
      !isDeepStrictEqual(readCampaignCreationCursor(db, ctx.gmLocalContextId).revisions, revisions)
    )
      return denied();
    const selected = current.archives.find((row) => row.archiveId === id) ?? denied();
    return campaignArchiveViewValue({
      ...selected,
      ...revisions,
      formId: 'CMP-012',
      mode: 'BROWSE',
      readOnly: true,
      contextId: ctx.gmLocalContextId,
      hostDeviceId: ctx.ownerDeviceId,
      masterAuthorityRevision: current.masterAuthorityRevision,
      archives: current.archives.map(campaignArchiveRow),
    });
  }
  function enter(
    c: CampaignConnection,
    m: FormActionIntentV2Message,
    revisions: RevisionVector,
    replay: boolean,
  ): PresentedBaseForm {
    if (
      (opened.has(c) && !replay) ||
      m.sourceFormId !== 'APP-011' ||
      (m.actionKey !== 'APP-011::CTA::003' && m.actionKey !== 'APP-011::CTA::008') ||
      m.expectedProjectionRevision !== revisions.projectionRevision
    )
      return denied();
    const row = archiveSelection(m.navigationRequestId, 'browse', offered.get(c)?.archives ?? []);
    const view = verify(c, row.archiveId, revisions);
    opened.set(c, view);
    return {
      formId: 'CMP-012',
      formType: 'screen',
      routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-012',
      routeBindings: [{ parameterIndex: 0, source: 'inherited', value: view.campaignId }],
      availableActionKeys: ['CMP-012::CTA::002', 'CMP-012::CTA::003'],
      roleFilteredPayload: view,
    };
  }
  function read(c: CampaignConnection, m: ReadRequestMessage) {
    const source = opened.get(c) ?? denied();
    const view = verify(c, requestedArchive(source, m), m.knownRevisions);
    opened.set(c, view);
    return view;
  }
  function leave(
    c: CampaignConnection,
    m: FormActionIntentV2Message,
    revisions: RevisionVector,
    replay: boolean,
  ) {
    let view = opened.get(c);
    if (!view && replay) {
      const row = archiveSelection(
        m.navigationRequestId,
        'browse-menu',
        offered.get(c)?.archives ?? [],
      );
      view = verify(c, row.archiveId, revisions);
    }
    if (
      !view ||
      !c.archiveAllowed?.() ||
      m.sourceFormId !== 'CMP-012' ||
      m.actionKey !== 'CMP-012::CTA::002' ||
      m.expectedProjectionRevision !== revisions.projectionRevision ||
      view.projectionRevision !== revisions.projectionRevision ||
      view.contextId !== context(c).gmLocalContextId
    )
      return denied();
    archiveSelection(m.navigationRequestId, 'browse-menu', [view]);
    reset(c);
  }
  return { reset, menu, enter, read, leave, isBrowsing: (c: CampaignConnection) => opened.has(c) };
}
