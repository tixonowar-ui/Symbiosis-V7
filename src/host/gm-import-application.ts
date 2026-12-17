import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import {
  createGmImportStore,
  GmImportReplayConflict,
  type GmImportAuthority,
  type GmImportCursor,
  type GmImportReceipt,
} from '../persistence/gm-character-import.js';
import type { StoredGmRequestQueueEvent } from '../persistence/campaign-creation.js';
import type { GmRequestReviewSource } from '../persistence/network-device-request.js';
import {
  GM_IMPORT_NAV_TARGETS,
  gmImportReturnPrefix,
  gmImportActions,
  gmImportProjectionValue,
} from '../shared/gm-import.js';
import type { GmImportFileRequest } from '../shared/gm-import.js';
import type { FormActionIntentV2Message, PresentedBaseForm } from '../shared/wire-v2-protocol.js';
import type {
  CommandReceipt,
  JsonObject,
  RevisionVector,
  WorkflowCommandRequestMessage,
} from '../shared/wire-protocol.js';
import { validateGmImportBytes } from './gm-import-document.js';
import type { LocalCharacterExportBaseline } from './local-character-export.js';

type Report = ReturnType<typeof validateGmImportBytes>['report'];
interface Review {
  readonly importId: string;
  readonly sequence: number;
  readonly formId: 'CHR-043' | 'CHR-044' | 'CHR-045';
  readonly file: { name: string; bytes: Buffer; report: Report } | null;
}

export const GM_IMPORT_COMMAND = 'UI-CMD-CHAR-IMPORT-COMMIT' as const;
export interface GmImportPreview {
  current?: Review;
}

function unavailable(): never {
  throw new Error('Current GM import source unavailable');
}
function same(actual: unknown, expected: unknown) {
  if (!isDeepStrictEqual(actual, expected)) unavailable();
}

/** Queue refreshes stay on GM-001. Leaving it and coming back creates a distinct parent entry. */
export function gmImportParentEntry(
  source: GmRequestReviewSource,
  events: readonly StoredGmRequestQueueEvent[],
): string | null {
  if (
    source.cursor.kind !== 'QUEUE' ||
    source.cursor.formId !== 'GM-001' ||
    source.viewOrNull?.formId !== 'GM-001'
  )
    return null;
  if (events.at(-1)?.view.snapshotSha256 !== source.viewOrNull.snapshotSha256) unavailable();
  const entry = events[events.findLastIndex((event) => event.view.formId !== 'GM-001') + 1];
  return entry?.eventId ?? unavailable();
}

const routes = {
  'GM-002': '/master/campaigns/:campaignId/gm-operations/gm-002',
  'CHR-043': '/characters/import',
  'CHR-044': '/characters/import/verify/:importId',
  'CHR-045': '/characters/import/result/:importId',
} as const;

function gmImportWireReceipt(receipt: GmImportReceipt, expected: RevisionVector): CommandReceipt {
  return {
    commandId: receipt.commandId,
    receiptId: receipt.receiptId,
    revisions: {
      ...expected,
      stateRevision: expected.stateRevision + 1,
      projectionRevision: expected.projectionRevision + 1,
    },
    result: { ...receipt },
  };
}

export function createGmImportApplication(d: {
  db: Database.Database;
  authority: () => GmImportAuthority;
  baseline: LocalCharacterExportBaseline;
  preview: GmImportPreview;
  available: () => boolean;
  panel: (selected: string | null) => JsonObject;
}) {
  const store = createGmImportStore(d.db, d.authority, () => new Date().toISOString());
  const currentReview = (cursor: GmImportCursor) =>
    cursor.formId === 'CHR-043' &&
    cursor.origin &&
    d.preview.current?.importId === cursor.origin.importId
      ? d.preview.current
      : null;
  const validate = (bytes: Buffer, collision: (uuid: string) => boolean) =>
    validateGmImportBytes(bytes, d.baseline, collision);

  function position(cursor: GmImportCursor, authority: GmImportAuthority) {
    const review = currentReview(cursor);
    const formId = review?.formId ?? cursor.formId;
    const committed = cursor.receipt
      ? (store.committed(cursor.receipt.commandId) ?? unavailable())
      : null;
    const parent = authority.revisions;
    if (
      committed &&
      (parent.stateRevision < committed.parentRevisions.stateRevision ||
        parent.projectionRevision < committed.parentRevisions.projectionRevision ||
        parent.actorVisibilityRevision < committed.parentRevisions.actorVisibilityRevision)
    )
      unavailable();
    // The receipt keeps its original vector. A live result advances with its verified parent.
    const offset = committed
      ? committed.expectedRevisions.projectionRevision -
        committed.parentRevisions.projectionRevision +
        1
      : cursor.revision + (review?.sequence ?? 0);
    const revisions: RevisionVector = {
      stateRevision: parent.stateRevision + (committed ? 1 : 0),
      projectionRevision: parent.projectionRevision + offset,
      actorVisibilityRevision: parent.actorVisibilityRevision,
    };
    return { review, formId, committed, revisions };
  }
  function project(cursor: GmImportCursor) {
    const authority = d.authority();
    const { review, formId, committed, revisions } = position(cursor, authority);
    const common = {
      formId,
      contextId: authority.gmLocalContextId,
      campaignId: authority.campaignId,
      masterAuthorityRevision: authority.masterAuthorityRevision,
      importJournalRevision: cursor.revision,
      safeBoundary: d.available(),
      ...revisions,
    };
    let fields;
    let binding: string | null = null;
    if (formId === 'GM-002') {
      binding = authority.campaignId;
      fields = {
        ...d.panel(cursor.selectedCampaignCharacterIdOrNull),
        pendingCandidates: store.listCandidates((text) => {
          const saved = validate(Buffer.from(text, 'utf8'), () => false);
          if (saved.validationStatus !== 'COMPATIBLE') return unavailable();
          return saved.name;
        }),
      };
    } else {
      const origin = cursor.origin ?? unavailable();
      const file = review?.file;
      let report = file?.report ?? null;
      if (committed) {
        const saved = store.readCommittedDocument(origin.importId);
        // This document already owns the candidate row. Other sources still undergo the collision check.
        const checked = validate(
          Buffer.from(saved, 'utf8'),
          (id) => id !== committed.receipt.sourceUuid && store.hasSourceCollision(id),
        );
        if (
          checked.validationStatus !== 'COMPATIBLE' ||
          checked.sourceUuid !== committed.receipt.sourceUuid ||
          checked.checksum !== committed.receipt.documentChecksum
        )
          unavailable();
        report = checked.report;
      }
      if (formId !== 'CHR-043') binding = origin.importId;
      fields = {
        importId: origin.importId,
        ownerContext: origin.ownerContext,
        originFormId: origin.originFormId,
        returnFormId: origin.returnFormId,
        selectedCampaignCharacterIdOrNull: cursor.selectedCampaignCharacterIdOrNull,
        pickerProjectionRevision:
          authority.revisions.projectionRevision + cursor.revision - (committed ? 1 : 0),
        activeLocalOwnerIdOrNull: null,
        selectedFileOrNull: file ? { name: file.name, sizeBytes: file.bytes.length } : null,
        reportOrNull: report,
        committedReceiptOrNull: cursor.receipt,
      };
    }
    const payload = gmImportProjectionValue({ ...common, ...fields });
    const base: PresentedBaseForm = {
      formId,
      formType: 'screen',
      routeTemplate: routes[formId],
      routeBindings: binding ? [{ parameterIndex: 0, source: 'inherited', value: binding }] : [],
      availableActionKeys: gmImportActions(payload),
      roleFilteredPayload: payload as unknown as JsonObject,
    };
    return { base, revisions };
  }
  function checked(cursor: GmImportCursor | null, form?: string) {
    if (!cursor || !d.available()) return unavailable();
    const view = project(cursor);
    if (form && view.base.formId !== form) return unavailable();
    return { cursor, view };
  }
  function stage(cursor: GmImportCursor, formId: Review['formId'], file: Review['file']) {
    const { importId } = cursor.origin ?? unavailable();
    d.preview.current = {
      importId,
      sequence: (currentReview(cursor)?.sequence ?? 0) + 1,
      formId,
      file,
    };
  }
  function requestScope(message: GmImportFileRequest) {
    const a = d.authority();
    same(
      [message.contextId, message.campaignId, message.masterAuthorityRevision],
      [a.gmLocalContextId, a.campaignId, a.masterAuthorityRevision],
    );
    const result = checked(store.readPanel());
    same(message.expectedRevisions, result.view.revisions);
    return result;
  }
  function technical(message: GmImportFileRequest) {
    const { cursor, view } = requestScope(message);
    if (view.base.formId !== 'CHR-043' || cursor.origin?.importId !== message.importId)
      unavailable();
    const bytes = Buffer.from(message.fileBytesBase64, 'base64');
    same(bytes.toString('base64'), message.fileBytesBase64);
    const { report } = validate(bytes, store.hasSourceCollision);
    stage(cursor, 'CHR-044', { name: message.fileName, bytes, report });
  }
  function navigation(m: FormActionIntentV2Message) {
    const cursor = store.readPanel();
    if (m.actionKey === 'GM-001::CTA::001') {
      if (
        cursor ||
        !d.available() ||
        m.sourceFormId !== 'GM-001' ||
        m.expectedProjectionRevision !== d.authority().revisions.projectionRevision
      )
        unavailable();
      store.openPanel(m.navigationRequestId);
      return;
    }
    const { cursor: current, view } = checked(cursor, m.sourceFormId);
    if (
      m.expectedProjectionRevision !== view.revisions.projectionRevision ||
      !view.base.availableActionKeys.includes(m.actionKey) ||
      !Object.hasOwn(GM_IMPORT_NAV_TARGETS, m.actionKey)
    )
      unavailable();
    const id = m.navigationRequestId;
    switch (m.actionKey) {
      case 'GM-002::CTA::005':
        store.closePanel(id, current.revision);
        break;
      case 'GM-002::CTA::006':
        store.beginImport(id, current.revision);
        break;
      case 'CHR-043::CTA::004':
      case 'CHR-045::CTA::003': {
        const { importId } = current.origin ?? unavailable();
        const prefix = gmImportReturnPrefix(importId);
        if (!id.startsWith(prefix)) unavailable();
        store.returnToPanel(id.slice(prefix.length), importId, current.revision);
        break;
      }
      case 'CHR-044::CTA::001': {
        const file = currentReview(current)?.file;
        if (file?.report.validationStatus !== 'COMPATIBLE') unavailable();
        stage(current, 'CHR-045', file);
        return;
      }
      case 'CHR-044::CTA::002':
        stage(current, 'CHR-043', null);
        return;
      default:
        unavailable();
    }
    delete d.preview.current;
  }
  function command(m: WorkflowCommandRequestMessage) {
    if (m.role !== 'gm' || m.workflowCommandId !== GM_IMPORT_COMMAND) unavailable();
    const a = d.authority();
    const importId = m.payload['importId'];
    const previous =
      store.committed(m.commandId) ??
      (typeof importId === 'string' ? store.committedByImport(importId, m.commandId) : null);
    const payloadScopeMatches =
      Object.keys(m.payload).length === 5 &&
      a.gmLocalContextId === m.payload['contextId'] &&
      a.campaignId === m.payload['campaignId'] &&
      a.masterAuthorityRevision === m.payload['masterAuthorityRevision'];
    if (previous) {
      if (
        !payloadScopeMatches ||
        importId !== previous.receipt.importId ||
        m.payload['fileChecksum'] !== previous.receipt.documentChecksum ||
        !isDeepStrictEqual(m.expectedRevisions, previous.expectedRevisions)
      )
        throw new GmImportReplayConflict();
      return {
        replayed: true,
        receipt: gmImportWireReceipt(previous.receipt, previous.expectedRevisions),
      };
    }
    if (!payloadScopeMatches) unavailable();
    const { cursor, view } = checked(store.readPanel(), 'CHR-045');
    same(view.revisions, m.expectedRevisions);
    if (!view.base.availableActionKeys.includes('CHR-045::CTA::004')) unavailable();
    const file = currentReview(cursor)?.file;
    const origin = cursor.origin ?? unavailable();
    if (
      origin.importId !== m.payload['importId'] ||
      file?.report.validationStatus !== 'COMPATIBLE' ||
      !file.report.sourceUuid ||
      !file.report.checksum ||
      file.report.checksum !== m.payload['fileChecksum']
    )
      return unavailable();
    const receipt = store.commit(
      {
        origin,
        commandId: m.commandId,
        expectedRevisions: m.expectedRevisions,
        documentChecksum: file.report.checksum,
        sourceUuid: file.report.sourceUuid,
        documentText: file.bytes.toString('utf8'),
      },
      (text) => {
        const checked = validate(Buffer.from(text, 'utf8'), store.hasSourceCollision);
        if (!d.available() || checked.validationStatus !== 'COMPATIBLE') return unavailable();
        return { sourceUuid: checked.sourceUuid, documentChecksum: checked.checksum };
      },
      cursor.revision,
      a.revisions,
    );
    delete d.preview.current;
    return { replayed: false, receipt: gmImportWireReceipt(receipt, m.expectedRevisions) };
  }
  return {
    navigation,
    technical,
    command,
    open: () => store.readPanel() !== null,
    currentRevisions(childVisible: boolean) {
      const cursor = store.readPanel();
      const authority = d.authority();
      return childVisible && cursor ? position(cursor, authority).revisions : authority.revisions;
    },
    confirm(form: string, revisions: RevisionVector) {
      const current = position(store.readPanel() ?? unavailable(), d.authority());
      same(current.formId, form);
      same(current.revisions, revisions);
    },
    project() {
      const cursor = store.readPanel();
      return cursor ? project(cursor) : null;
    },
    receipt(id: string) {
      const prior = store.committed(id);
      return prior ? gmImportWireReceipt(prior.receipt, prior.expectedRevisions) : null;
    },
  };
}
