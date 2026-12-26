import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  archiveSelection,
  archiveViewActions,
  selectedArchiveCopy,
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
  ProjectionSnapshotV2Message,
  RevisionVector,
} from '@shared/index.js';
import type { ReadRequestMessage, CommandReceipt } from '@shared/wire-protocol.js';
import type { PostSaveRequest } from '@shared/local-character-post-save.js';
import {
  readFinishedCampaignCharacters,
  readFinishedCampaignCharacterSource,
} from '../persistence/campaign-archive-character.js';
import {
  readPostSaveCommandById,
  type PostSaveHead,
} from '../persistence/local-character-post-save.js';
import {
  commitArchivedCharacterExport,
  createArchivedCharacterExportContext,
  projectArchivedCharacterExport,
  type ArchivedCharacterExportDependencies,
} from './local-character-archive-export.js';
import { validateFinalAdmissionReviewSource } from './device-admission-candidate.js';
import { verifyImportProof } from './import-source-proof.js';
import { validateGmImportDocument } from './gm-import-document.js';
import type { LocalCharacterExportBaseline } from './local-character-export.js';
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
interface ExportVisit {
  readonly head: PostSaveHead;
  readonly dependencies: ArchivedCharacterExportDependencies;
}

function scope(view: CampaignArchiveView) {
  return {
    ownerDeviceId: view.hostDeviceId,
    gmLocalContextId: view.contextId,
    campaignId: view.campaignId,
    archiveId: view.archiveId,
    masterAuthorityRevision: view.masterAuthorityRevision,
  };
}
function vector({ stateRevision, projectionRevision, actorVisibilityRevision }: RevisionVector) {
  return { stateRevision, projectionRevision, actorVisibilityRevision };
}

export function createCampaignArchiveReader(
  db: Database.Database,
  context: (c: CampaignConnection) => LocalGmContext,
  assertStoredBaseline: (version: string) => void,
  conflictingOperationPending: (id: string) => boolean,
  baseline: LocalCharacterExportBaseline,
  maxWitnessBytes: number | undefined,
  allocateReceiptId: () => string = randomUUID,
) {
  // A visit belongs to one connection. It never replaces the durable MENU cursor.
  const offered = new WeakMap<CampaignConnection, Offer>();
  const opened = new WeakMap<CampaignConnection, CampaignArchiveView>();
  const exports = new WeakMap<CampaignConnection, ExportVisit>();
  function reset(c: CampaignConnection) {
    exports.delete(c);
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
    const view = campaignArchiveViewValue({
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
    if (
      !view.archivedCopyCount ||
      !c.executableReview?.includes('UI-CMD-CHAR-EXPORT') ||
      maxWitnessBytes === undefined
    )
      return view;
    return campaignArchiveViewValue({
      ...view,
      characters: readFinishedCampaignCharacters(db, scope(view)),
    });
  }
  function enter(
    c: CampaignConnection,
    m: FormActionIntentV2Message,
    revisions: RevisionVector,
    replay: boolean,
  ): PresentedBaseForm {
    if (
      exports.has(c) ||
      (opened.has(c) && !replay) ||
      m.sourceFormId !== 'APP-011' ||
      (m.actionKey !== 'APP-011::CTA::003' && m.actionKey !== 'APP-011::CTA::008') ||
      m.expectedProjectionRevision !== revisions.projectionRevision
    )
      return denied();
    const row = archiveSelection(m.navigationRequestId, 'browse', offered.get(c)?.archives ?? []);
    const view = verify(c, row.archiveId, revisions);
    opened.set(c, view);
    return browse(view);
  }
  function browse(view: CampaignArchiveView): PresentedBaseForm {
    return {
      formId: 'CMP-012',
      formType: 'screen',
      routeTemplate: '/master/campaigns/:campaignId/campaign/cmp-012',
      routeBindings: [{ parameterIndex: 0, source: 'inherited', value: view.campaignId }],
      availableActionKeys: archiveViewActions(view),
      roleFilteredPayload: view,
    };
  }
  function read(c: CampaignConnection, m: ReadRequestMessage) {
    if (exports.has(c)) return denied();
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
    if (exports.has(c)) return denied();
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
  function current(c: CampaignConnection) {
    const visit = opened.get(c) ?? denied();
    const checked = verify(c, visit.archiveId, vector(visit));
    if (!isDeepStrictEqual(visit, checked)) return denied();
    return visit;
  }
  function dependencies(
    c: CampaignConnection,
    visit: CampaignArchiveView,
    copyId: string,
  ): ArchivedCharacterExportDependencies {
    if (
      maxWitnessBytes === undefined ||
      !visit.characters?.some((row) => row.campaignCharacterId === copyId)
    )
      return denied();
    const limits = { maxWitnessBytes };
    return {
      database: db,
      baseline,
      readAuthority() {
        if (current(c) !== visit) return denied();
        return {
          campaignId: visit.campaignId,
          campaignCharacterId: copyId,
          masterAuthorityRevision: visit.masterAuthorityRevision,
        };
      },
      finished: {
        archiveId: visit.archiveId,
        read: () =>
          readFinishedCampaignCharacterSource(db, scope(visit), copyId, (proof) => {
            const checked =
              proof.kind === 'DEVICE_REQUEST'
                ? validateFinalAdmissionReviewSource(
                    proof.candidate.canonicalWitnessText,
                    proof.ownerDeviceId,
                    proof.candidate.descriptor,
                    proof.candidate.exportDocument,
                    baseline,
                    limits,
                  )
                : verifyImportProof(
                    db,
                    baseline,
                    proof.claim.documentText,
                    proof.claim.challenge,
                    proof.claim.proof,
                    limits,
                  );
            return checked.candidate.exportDocument;
          }),
        validateFile(content) {
          // There is no destination campaign during download. Import still checks collisions.
          const result = validateGmImportDocument(content, baseline, () => false);
          if (
            result.validationStatus !== 'COMPATIBLE' ||
            result.sourceUuid !== copyId ||
            result.sourceSnapshotId !== 'sha256:' + visit.finalCheckpointHash
          )
            denied();
        },
      },
    };
  }
  function presentation(
    c: CampaignConnection,
    selected: ExportVisit,
    id: string,
    reason: ProjectionSnapshotV2Message['presentation']['assignment']['reason'],
  ): ProjectionSnapshotV2Message {
    const view = opened.get(c) ?? denied();
    const base = projectArchivedCharacterExport(selected.dependencies, selected.head);
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: vector(selected.head),
      presentation: {
        assignment: { reason, correlationId: id },
        layers: [],
        base: {
          ...base,
          availableActionKeys:
            selected.dependencies.finished &&
            c.executableReview?.includes('UI-CMD-IMPORT-SOURCE-PROVE')
              ? [...base.availableActionKeys, 'APP-010::CTA::006']
              : base.availableActionKeys,
          roleFilteredPayload: {
            ...base.roleFilteredPayload,
            gmLocalContextId: view.contextId,
            hostDeviceId: view.hostDeviceId,
            menuRevisions: vector(view),
          },
        },
      },
    };
  }
  function navigateCopy(
    c: CampaignConnection,
    m: FormActionIntentV2Message,
    replay: boolean,
  ): ProjectionSnapshotV2Message {
    const visit = current(c);
    const selected = exports.get(c);
    if (m.actionKey === 'CMP-012::CTA::001' && m.sourceFormId === 'CMP-012') {
      const { campaignCharacterId } = selectedArchiveCopy(
        visit,
        'export-copy',
        m.navigationRequestId,
      );
      if (
        (selected && (!replay || selected.head.scope.entityId !== campaignCharacterId)) ||
        m.expectedProjectionRevision !== visit.projectionRevision
      )
        return denied();
      const d = dependencies(c, visit, campaignCharacterId);
      const target = selected ?? { head: createArchivedCharacterExportContext(d), dependencies: d };
      const snapshot = presentation(c, target, m.navigationRequestId, 'FORM_ACTION');
      exports.set(c, target);
      return snapshot;
    }
    if (m.actionKey !== 'APP-010::CTA::003' || m.sourceFormId !== 'APP-010') return denied();
    const row = selectedArchiveCopy(visit, 'return-copy', m.navigationRequestId);
    if (!selected) {
      if (!replay) return denied();
    } else {
      if (
        selected.head.scope.entityId !== row.campaignCharacterId ||
        selected.head.projectionRevision !== m.expectedProjectionRevision
      )
        return denied();
      projectArchivedCharacterExport(selected.dependencies, selected.head);
    }
    exports.delete(c);
    return {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: vector(visit),
      presentation: {
        assignment: { reason: 'FORM_ACTION', correlationId: m.navigationRequestId },
        base: browse(visit),
        layers: [],
      },
    };
  }
  function submit(c: CampaignConnection, request: PostSaveRequest) {
    const selected = exports.get(c) ?? denied();
    if (request.payload.postSaveScopeId !== selected.head.scope.scopeId) return denied();
    const known = readPostSaveCommandById(db, request.commandId, context(c).ownerDeviceId);
    return commitArchivedCharacterExport(
      selected.dependencies,
      request,
      known?.command.receiptId ?? allocateReceiptId(),
    );
  }
  function activeSource(c: CampaignConnection) {
    const selected = exports.get(c) ?? denied();
    if (
      !c.archiveAllowed?.() ||
      !c.executableReview?.includes('UI-CMD-IMPORT-SOURCE-PROVE') ||
      !c.executableReview.includes('UI-CMD-CHAR-EXPORT') ||
      !selected.dependencies.finished ||
      selected.dependencies.finished.archiveId !== current(c).archiveId
    )
      return denied();
    return selected;
  }
  function destination(c: CampaignConnection, id: string) {
    return presentation(c, exports.get(c) ?? denied(), id, 'COMMAND_DESTINATION');
  }
  // Recovery is a lookup only. Without a persisted command there is no permission
  // to create an export or a replacement head on behalf of the reconnecting GM.
  function recover(c: CampaignConnection, ids: readonly string[], requestId: string) {
    if (
      ids.length !== 1 ||
      !c.executableReview?.includes('UI-CMD-CHAR-EXPORT') ||
      !c.archiveAllowed?.()
    )
      return null;
    const ctx = context(c),
      cursor = readCampaignCreationCursor(db, ctx.gmLocalContextId);
    if (cursor.kind !== 'MENU') return null;
    const known = readPostSaveCommandById(db, ids[0]!, ctx.ownerDeviceId);
    if (known?.head.scope.ownerContext !== 'GM_ARCHIVE_EXPORT') return null;
    const archiveId = known.head.scope.sourceBinding['archiveId'];
    if (typeof archiveId !== 'string') return denied();
    menu(c, ctx);
    const view = verify(c, archiveId, cursor.revisions);
    opened.set(c, view);
    try {
      const d = dependencies(c, view, known.head.scope.entityId);
      const committed = commitArchivedCharacterExport(
        d,
        known.command.request as unknown as PostSaveRequest,
        known.command.receiptId,
      );
      if (!committed.replayed) return denied();
      const selected = { head: committed.head, dependencies: d };
      const target = presentation(c, selected, requestId, 'RECONNECT');
      exports.set(c, selected);
      return { target, receipt: committed.command.receipt as unknown as CommandReceipt };
    } catch (error) {
      reset(c);
      throw error;
    }
  }
  return {
    reset,
    menu,
    enter,
    read,
    leave,
    navigateCopy,
    activeSource,
    submit,
    destination,
    recover,
    isBrowsing: (c: CampaignConnection) => opened.has(c),
  };
}
