import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { campaignFinishActions, type CampaignFinishProjection } from '../shared/campaign-finish.js';
import { assertImportRecipient, listImportRecipients } from './import-peer.js';
import { isLocalImportAddress } from '../shared/import-recipient.js';
import {
  createImportSourceChallenge,
  verifyImportProof,
  importHostPeer,
} from './import-source-proof.js';
import { canonicalPostSaveJson, postSaveSha256 } from './local-character-export.js';
import type Database from 'better-sqlite3';
import { networkApplicationStorage } from '../persistence/network-local-application.js';
import {
  createGmImportStore,
  readLocalImportAddresses,
  GmImportReplayConflict,
  type GmImportAuthority,
  type GmImportCursor,
  type GmImportReceipt,
} from '../persistence/gm-character-import.js';
import type { StoredGmRequestQueueEvent } from '../persistence/campaign-creation.js';
import type { GmRequestReviewSource } from '../persistence/network-device-request.js';
import {
  GM_IMPORT_NAV_TARGETS,
  GM_LINK_COMMANDS,
  isLinkWorkflow,
  linkInput,
  reopenPrefix,
  type LinkAction,
  gmImportReturnPrefix,
  gmImportActions,
  gmImportProjectionValue,
} from '../shared/gm-import.js';
import type { GmImportFileRequest } from '../shared/gm-import.js';
import type {
  FormActionIntentV2Message,
  PresentedBaseForm,
  PresentedLayerForm,
} from '../shared/wire-v2-protocol.js';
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
  management?: boolean;
  localOffers?: boolean;
  maxWitnessBytes?: number;
  available: () => boolean;
  finish?: {
    available(): boolean;
    preview(revisions: RevisionVector): CampaignFinishProjection;
  };
  panel: (selected: string | null) => JsonObject;
}) {
  const storeFor = (authority: () => GmImportAuthority) =>
    createGmImportStore(d.db, authority, () => new Date().toISOString());
  const store = storeFor(d.authority);
  // One synchronous read transaction sees one validated parent. A second tab,
  // even in the same process, must resolve its own authority again.
  function readSnapshot<T>(read: (authority: GmImportAuthority, reader: typeof store) => T) {
    return d.db
      .transaction(() => {
        const before = networkApplicationStorage.changes(d.db);
        const authority = d.authority();
        const result = read(
          authority,
          storeFor(() => authority),
        );
        if (!d.db.inTransaction || networkApplicationStorage.changes(d.db) !== before)
          unavailable();
        return result;
      })
      .deferred();
  }
  const currentReview = (cursor: GmImportCursor) =>
    cursor.formId === 'CHR-043' &&
    cursor.origin &&
    d.preview.current?.importId === cursor.origin.importId
      ? d.preview.current
      : null;
  const validate = (bytes: Buffer, collision: (uuid: string) => boolean) =>
    validateGmImportBytes(bytes, d.baseline, collision);

  function position(cursor: GmImportCursor, authority: GmImportAuthority, reader = store) {
    const review = currentReview(cursor);
    const formId = review?.formId ?? cursor.formId;
    const committed = cursor.receipt
      ? (reader.committed(cursor.receipt.commandId) ?? unavailable())
      : null;
    const parent = authority.revisions;
    const links = d.management && (formId === 'GM-002' || committed) ? reader.linkHistory() : [];
    const link =
      committed && d.management
        ? (links.find((item) => item.receipt.candidateId === committed.receipt.candidateId) ??
          unavailable())
        : null;
    const changes =
      formId === 'GM-002' ? links.reduce((n, item) => n + item.revision, 0) : (link?.revision ?? 0);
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
        1 +
        cursor.revision -
        committed.commitRevision
      : cursor.revision + (review?.sequence ?? 0);
    const revisions: RevisionVector = {
      stateRevision: parent.stateRevision + (committed ? 1 : 0) + changes,
      projectionRevision: parent.projectionRevision + offset + changes,
      actorVisibilityRevision: parent.actorVisibilityRevision,
    };
    return { review, formId, committed, revisions, link, links, changes };
  }
  function project(cursor: GmImportCursor, authority = d.authority(), reader = store) {
    const { review, formId, committed, revisions, link, links, changes } = position(
      cursor,
      authority,
      reader,
    );
    const common = {
      formId,
      contextId: authority.gmLocalContextId,
      campaignId: authority.campaignId,
      masterAuthorityRevision: authority.masterAuthorityRevision,
      importJournalRevision: cursor.revision,
      safeBoundary: !cursor.dialog && d.available(),
      ...revisions,
    };
    let fields;
    let binding: string | null = null;
    if (formId === 'GM-002') {
      binding = authority.campaignId;
      fields = {
        ...d.panel(cursor.selectedCampaignCharacterIdOrNull),
        ...(d.finish ? { finishAvailable: !cursor.dialog && d.finish.available() } : {}),
        ...(d.management
          ? {
              candidateRevision: changes,
              completedCandidates: links
                .filter((l) => l.status !== 'WAITING' && l.status !== 'OFFERED')
                .map((l) => l.receipt),
            }
          : {}),
        pendingCandidates: reader.listCandidates((text) => {
          const saved = validate(Buffer.from(text, 'utf8'), () => false);
          if (saved.validationStatus !== 'COMPATIBLE') return unavailable();
          return saved.name;
        }),
      };
    } else {
      const origin = cursor.origin ?? unavailable();
      const file = review?.file;
      let report = file?.report ?? null;
      let ownerLink;
      if (committed) {
        const saved = reader.readCommittedDocument(origin.importId);
        // This document already owns the candidate row. Other sources still undergo the collision check.
        const checked = validate(
          Buffer.from(saved, 'utf8'),
          (id) => id !== committed.receipt.sourceUuid && reader.hasSourceCollision(id),
        );
        if (
          checked.validationStatus !== 'COMPATIBLE' ||
          checked.sourceUuid !== committed.receipt.sourceUuid ||
          checked.checksum !== committed.receipt.documentChecksum
        )
          unavailable();
        report = checked.report;
        if (link) {
          const { receipt: _receipt, ...current } = link;
          const recipients =
            link.verified && link.status === 'WAITING'
              ? [
                  ...listImportRecipients(d.db, authority.campaignId).filter(
                    (address) =>
                      !links.some(
                        (l) =>
                          l.offer &&
                          l.status !== 'DECLINE' &&
                          isDeepStrictEqual(l.offer.address, address),
                      ),
                  ),
                  // A rejected admission releases its local profile, while the claim stays in history.
                  ...(d.localOffers ? readLocalImportAddresses(d.db, authority.campaignId) : []),
                ]
              : [];
          ownerLink = {
            ...current,
            host: importHostPeer(d.db),
            sourceKind: checked.document['sourceKind'],
            recipients,
          };
        }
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
        ...(ownerLink ? { ownerLink } : {}),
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
    if (cursor.dialog) {
      if (formId !== 'GM-002' || !d.finish) unavailable();
      const dialog = d.finish.preview(revisions);
      const layer: PresentedLayerForm = {
        formId: 'CMP-013',
        formType: 'dialog',
        routeTemplate: '@dialog/cmp-013',
        routeBindings: [],
        availableActionKeys: campaignFinishActions(dialog),
        roleFilteredPayload: dialog as unknown as JsonObject,
      };
      return { base, revisions, layers: [layer] };
    }
    return { base, revisions };
  }
  function checked(cursor: GmImportCursor | null, form?: string) {
    if (!cursor || cursor.dialog || !d.available()) return unavailable();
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
    if (m.actionKey === 'CMP-013::CTA::003') {
      if (
        !d.finish ||
        cursor?.dialog !== 'CMP-013' ||
        m.sourceFormId !== 'CMP-013' ||
        m.expectedProjectionRevision !==
          position(cursor, d.authority()).revisions.projectionRevision
      )
        unavailable();
      store.cancelFinish(m.navigationRequestId, cursor.revision);
      return;
    }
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
      case 'GM-002::CTA::004':
        if (!d.finish?.available()) unavailable();
        store.openFinish(id, current.revision);
        break;
      case 'GM-002::CTA::007': {
        const candidateId = id.split('/')[1] ?? unavailable();
        const prefix = reopenPrefix(candidateId);
        if (!d.management || !id.startsWith(prefix)) unavailable();
        store.restoreCandidate(id.slice(prefix.length), candidateId, current.revision);
        break;
      }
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
  type LinkRecord = NonNullable<ReturnType<typeof store.managementReceipt>>;
  function linkReceipt(event: LinkRecord): CommandReceipt {
    const expected = event.expectedRevisions ?? unavailable();
    const flow = {
      CHALLENGE: 'UI-CMD-IMPORT-SOURCE-REQUEST',
      CLOSE: 'UI-CMD-IMPORT-CLOSE-WAITING',
      REVOKE: 'UI-CMD-IMPORT-OWNER-REVOKE',
      OFFER: 'UI-CMD-IMPORT-OWNER-OFFER',
    } as const;
    if (event.action.kind === 'DECIDE' || event.action.kind === 'PROOF') unavailable();
    return {
      commandId: event.commandId,
      receiptId: event.receiptId,
      revisions: {
        ...expected,
        projectionRevision: expected.projectionRevision + 1,
        stateRevision: expected.stateRevision + 1,
      },
      result: {
        workflowCommandId: flow[event.action.kind],
        candidateId: event.candidateId,
        linkRevision: event.revision,
        campaignId: event.campaignId,
        masterAuthorityRevision: event.masterAuthorityRevision,
        requestSha256: event.requestSha256,
      },
    };
  }
  function management(m: WorkflowCommandRequestMessage, localHandoffId?: string) {
    if (!d.management || !isLinkWorkflow(m.workflowCommandId) || m.role !== 'gm') unavailable();
    const a = d.authority();
    const digest = postSaveSha256(canonicalPostSaveJson(m));
    const old = store.managementReceipt(m.commandId);
    if (old) {
      if (old.requestSha256 !== digest) throw new GmImportReplayConflict();
      return { replayed: true, receipt: linkReceipt(old) };
    }
    const { cursor, view } = checked(store.readPanel(), 'CHR-045');
    same(view.revisions, m.expectedRevisions);
    const p = gmImportProjectionValue(view.base.roleFilteredPayload);
    if (
      p.formId !== 'CHR-045' ||
      !p.ownerLink ||
      !cursor.receipt ||
      !view.base.availableActionKeys.some(
        (key) =>
          Object.hasOwn(GM_LINK_COMMANDS, key) &&
          GM_LINK_COMMANDS[key as LinkAction] === m.workflowCommandId,
      )
    )
      unavailable();
    const candidateId = cursor.receipt.candidateId,
      link = p.ownerLink;
    const value = m.payload['selection'];
    same(m.payload, {
      contextId: a.gmLocalContextId,
      campaignId: a.campaignId,
      masterAuthorityRevision: a.masterAuthorityRevision,
      candidateId,
      importId: cursor.receipt.importId,
      linkRevision: link.revision,
      importJournalRevision: cursor.revision,
      selection: value,
    });
    const input = linkInput(m.workflowCommandId, value, a.campaignId);
    const saved = store.manage(
      {
        candidateId,
        commandId: m.commandId,
        requestSha256: digest,
        revision: link.revision,
        expectedRevisions: m.expectedRevisions,
      },
      (text) => {
        if (!d.available()) unavailable();
        same(d.authority(), a);
        if (input.kind === 'CHALLENGE')
          return {
            kind: 'CHALLENGE',
            challenge: createImportSourceChallenge(
              d.db,
              a.campaignId,
              candidateId,
              text,
              input.source,
            ),
          };
        if (input.kind === 'OFFER') {
          if (!link.recipients.some((recipient) => isDeepStrictEqual(recipient, input.address)))
            unavailable();
          if (isLocalImportAddress(input.address)) {
            if (!d.localOffers || !localHandoffId || !d.db.inTransaction) unavailable();
            return { kind: 'OFFER', address: input.address, handoffId: localHandoffId };
          }
          assertImportRecipient(d.db, input.address);
          return { kind: 'OFFER', address: input.address };
        }
        return input;
      },
      (text, challenge, proof) => {
        verifyImportProof(d.db, d.baseline, text, challenge, proof, {
          maxWitnessBytes: d.maxWitnessBytes ?? unavailable(),
        });
      },
    );
    return { replayed: false, receipt: linkReceipt(saved) };
  }
  function command(m: WorkflowCommandRequestMessage) {
    if (isLinkWorkflow(m.workflowCommandId)) return management(m);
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
    localOffer(m: WorkflowCommandRequestMessage, handoffId: string) {
      if (!d.db.inTransaction || m.workflowCommandId !== 'UI-CMD-IMPORT-OWNER-OFFER') unavailable();
      const { receipt, replayed } = management(m, handoffId);
      if (replayed) unavailable();
      const event = store.managementReceipt(m.commandId) ?? unavailable();
      const offer = event.action;
      if (
        offer.kind !== 'OFFER' ||
        offer.returnMode !== 'LOCAL_HANDOFF' ||
        offer.handoffIdOrNull !== handoffId
      )
        unavailable();
      // Park the GM cursor on its own panel before the handoff revokes access.
      // Return to the review queue, when required, uses ordinary GM navigation.
      const cursor = store.readPanel() ?? unavailable();
      store.returnToPanel(randomUUID(), cursor.origin?.importId ?? unavailable(), cursor.revision);
      return {
        receiptId: receipt.receiptId,
        candidateId: event.candidateId,
        offerId: offer.offerId,
        offerRevision: event.revision,
        address: offer.address,
        handoffIdOrNull: handoffId,
      };
    },
    open: () => store.readPanel() !== null,
    confirmFinish(revisions: RevisionVector) {
      readSnapshot((authority, reader) => {
        const cursor = reader.readPanel() ?? unavailable();
        if (!d.finish || cursor.formId !== 'GM-002' || cursor.dialog !== 'CMP-013') unavailable();
        same(position(cursor, authority, reader).revisions, revisions);
      });
    },
    currentRevisions(childVisible: boolean) {
      const cursor = store.readPanel();
      const authority = d.authority();
      return childVisible && cursor ? position(cursor, authority).revisions : authority.revisions;
    },
    confirm(form: string, revisions: RevisionVector) {
      readSnapshot((authority, reader) => {
        const current = position(reader.readPanel() ?? unavailable(), authority, reader);
        same(current.formId, form);
        same(current.revisions, revisions);
      });
    },
    project() {
      return readSnapshot((authority, reader) => {
        const cursor = reader.readPanel();
        return cursor ? project(cursor, authority, reader) : null;
      });
    },
    receipt(id: string) {
      const managed = d.management ? store.managementReceipt(id) : null;
      if (managed) return linkReceipt(managed);
      const prior = store.committed(id);
      return prior ? gmImportWireReceipt(prior.receipt, prior.expectedRevisions) : null;
    },
  };
}
