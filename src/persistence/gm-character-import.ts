import type Database from 'better-sqlite3';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { RevisionVector } from '../shared/wire-protocol.js';
import {
  readActiveLocalGmContext,
  readCampaignOwnerBinding,
  readLocalGmProfile,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import { readDeviceInstallationIdentity } from './network-installation-identity.js';
import {
  NetworkApplicationStoreError,
  networkApplicationStorage as s,
} from './network-local-application.js';

export interface GmImportAuthority extends GmRequestReviewScope {
  readonly masterProfileId: string;
  readonly masterAuthorityRevision: number;
  readonly revisions: RevisionVector;
  readonly parentEntryIdOrNull: string | null;
  readonly selectedCampaignCharacterIdOrNull?: string | null;
}

export interface GmImportOrigin extends GmImportAuthority {
  readonly importId: string;
  readonly ownerContext: 'GM_IMPORT_CANDIDATE';
  readonly originFormId: 'GM-002';
  readonly returnFormId: 'GM-002';
  readonly signature: string;
}

export interface GmImportReceipt {
  readonly candidateId: string;
  readonly receiptId: string;
  readonly importId: string;
  readonly commandId: string;
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly status: 'PENDING_OWNER_LINK';
}

export interface GmImportCommit {
  readonly origin: GmImportOrigin;
  readonly commandId: string;
  readonly expectedRevisions: RevisionVector;
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly documentText: string;
}

export interface GmImportCursor {
  readonly formId: 'GM-002' | 'CHR-043' | 'CHR-045';
  readonly selectedCampaignCharacterIdOrNull: string | null;
  readonly origin: GmImportOrigin | null;
  readonly receipt: GmImportReceipt | null;
  readonly revision: number;
}

type ImportOperation =
  | { kind: 'OPEN' | 'CLOSE' | 'BEGIN' }
  | { kind: 'RETURN'; importId: string }
  | {
      kind: 'COMMIT';
      origin: GmImportOrigin;
      expectedRevisions: RevisionVector;
      sourceUuid: string;
      documentChecksum: string;
      fileSha256: string;
    };
interface Event {
  readonly requestId: string;
  readonly authority: GmImportAuthority;
  readonly expectedRevision: number | null;
  readonly operation: ImportOperation;
  // Earlier signed imports have no wall time. It is never part of replay identity or the receipt.
  readonly committedAt?: string;
  readonly revision: number;
  readonly previousSha256: string | null;
  readonly cursor: GmImportCursor | null;
}

type EventRow = {
  gm_context_id: string;
  request_id: string;
  opened_import_id: string | null;
  revision: number;
  record_json: string;
  record_sha256: string;
  signature: string;
};
type CandidateIndex = {
  candidate_id: string;
  import_id: string;
  receipt_id: string;
  command_id: string;
  source_uuid: string;
};

function unavailable(): never {
  throw new Error('GM character import is unavailable for this context or revision');
}

const equal = (actual: unknown, expected: unknown) => {
  if (!s.same(actual, expected)) unavailable();
};

function auditTime(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    unavailable();
  return value;
}

function subject(authority: GmImportAuthority) {
  return [
    authority.ownerDeviceId,
    authority.gmLocalContextId,
    authority.campaignId,
    authority.masterProfileId,
    authority.masterAuthorityRevision,
  ];
}

function identity(db: Database.Database, owner: string) {
  return readDeviceInstallationIdentity(db, owner) ?? unavailable();
}

function seal(db: Database.Database, owner: string, purpose: string, body: unknown) {
  const keys = identity(db, owner);
  const key = createPrivateKey({
    key: Buffer.from(keys.privateKeyPkcs8Base64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  if (key.asymmetricKeyType !== 'ed25519') unavailable();
  return sign(null, Buffer.from(s.canonical({ purpose, body })), key).toString('base64');
}

function checkSeal(
  publicKey: ReturnType<typeof createPublicKey>,
  purpose: string,
  body: unknown,
  signature: string,
) {
  const bytes = Buffer.from(signature, 'base64');
  if (
    publicKey.asymmetricKeyType !== 'ed25519' ||
    bytes.length !== 64 ||
    bytes.toString('base64') !== signature ||
    !verify(null, Buffer.from(s.canonical({ purpose, body })), publicKey, bytes)
  )
    unavailable();
}

const EVENT_PURPOSE = 'SYMBIOSIS_GM_IMPORT_EVENT_V1';
const ORIGIN_PURPOSE = 'SYMBIOSIS_GM_IMPORT_ORIGIN_V1';

function readImportJournal(db: Database.Database, a: GmRequestReviewScope) {
  const rows = db
    .prepare<[string], EventRow>(
      'SELECT * FROM gm_import_event WHERE campaign_id=? ORDER BY revision',
    )
    .all(a.campaignId);
  let digest: string | null = null;
  const events: Event[] = [];
  if (rows.length) {
    const pub = createPublicKey({
      key: Buffer.from(identity(db, a.ownerDeviceId).publicKeySpkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    for (const row of rows) {
      const event = JSON.parse(row.record_json) as Event;
      if (
        row.record_json !== s.canonical(event) ||
        s.sha(row.record_json) !== row.record_sha256 ||
        row.revision !== events.length + 1 ||
        event.revision !== row.revision ||
        event.requestId !== row.request_id ||
        event.previousSha256 !== digest ||
        event.authority.ownerDeviceId !== a.ownerDeviceId ||
        row.gm_context_id !== a.gmLocalContextId ||
        event.authority.gmLocalContextId !== a.gmLocalContextId ||
        event.authority.campaignId !== a.campaignId ||
        (event.cursor !== null && event.cursor.revision !== event.revision) ||
        row.opened_import_id !==
          (event.operation.kind === 'BEGIN' ? event.cursor?.origin?.importId : null)
      )
        unavailable();
      checkSeal(pub, EVENT_PURPOSE, event, row.signature);
      if (Object.hasOwn(event, 'committedAt')) {
        if (event.operation.kind !== 'COMMIT') unavailable();
        auditTime(event.committedAt);
      }
      if (event.operation.kind === 'BEGIN') {
        const { signature, ...origin } = event.cursor?.origin ?? unavailable();
        checkSeal(pub, ORIGIN_PURPOSE, origin, signature);
      }
      events.push(event);
      digest = row.record_sha256;
    }
  }
  const last = events.at(-1);
  const heads = db
    .prepare<[string], { gm_context_id: string; revision: number; record_sha256: string }>(
      'SELECT gm_context_id,revision,record_sha256 FROM gm_import_head WHERE campaign_id=?',
    )
    .all(a.campaignId);
  const head = heads[0];
  if (
    heads.length !== (last ? 1 : 0) ||
    (last &&
      (head?.gm_context_id !== a.gmLocalContextId ||
        head.revision !== last.revision ||
        head.record_sha256 !== digest))
  )
    unavailable();
  // The relational queue and signed journal are co-owned. A missing candidate must never free its source UUID.
  const saved = db
    .prepare<[string], CandidateIndex>(
      'SELECT candidate_id,import_id,receipt_id,command_id,source_uuid FROM gm_import_candidate WHERE campaign_id=?',
    )
    .all(a.campaignId);
  const byCommand = new Map(saved.map((row) => [row.command_id, row]));
  const reserved = new Set<string>();
  for (const event of events) {
    if (event.operation.kind !== 'COMMIT') continue;
    const receipt = event.cursor?.receipt ?? unavailable();
    const row = byCommand.get(event.requestId) ?? unavailable();
    if (
      row.candidate_id !== receipt.candidateId ||
      row.import_id !== receipt.importId ||
      row.receipt_id !== receipt.receiptId ||
      row.source_uuid !== receipt.sourceUuid
    )
      unavailable();
    reserved.add(receipt.sourceUuid);
    byCommand.delete(event.requestId);
  }
  if (byCommand.size !== 0) unavailable();
  return { events, digest, reserved };
}

function copyOrCandidateExists(
  db: Database.Database,
  campaignId: string,
  ids: readonly string[],
  reserved: ReadonlySet<string>,
) {
  return ids.some(
    (id) =>
      reserved.has(id) ||
      db
        .prepare('SELECT 1 FROM campaign_character_copy WHERE campaign_id=? AND source_uuid=?')
        .get(campaignId, id) !== undefined,
  );
}

/** The ordinary publication transaction only learns whether any source is occupied. */
export function campaignSourcesInUse(
  db: Database.Database,
  scope: GmRequestReviewScope,
  ids: readonly string[],
) {
  const hasImports =
    db.prepare('SELECT 1 FROM schema_migration WHERE version=27').get() !== undefined;
  if (
    !hasImports &&
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name IN ('gm_import_event','gm_import_head','gm_import_candidate') LIMIT 1",
      )
      .get()
  )
    unavailable();
  const reserved = hasImports ? readImportJournal(db, scope).reserved : new Set<string>();
  return copyOrCandidateExists(db, scope.campaignId, ids, reserved);
}

export class GmImportReplayConflict extends Error {}

function rejectUsedAlias(db: Database.Database, original: string, alias: string) {
  if (original === alias) return;
  try {
    s.assertUnused(db, alias);
  } catch (error) {
    if (error instanceof NetworkApplicationStoreError && error.code === 'IDEMPOTENCY_CONFLICT')
      throw new GmImportReplayConflict();
    throw error;
  }
}

/** readAuthority derives its values from the connected sole GM and the verified parent GM view. */
export function createGmImportStore(
  db: Database.Database,
  readAuthority: () => GmImportAuthority,
  readHostTime: () => string,
) {
  function authority() {
    const current = readAuthority();
    for (const id of [
      current.ownerDeviceId,
      current.gmLocalContextId,
      current.campaignId,
      current.masterProfileId,
    ])
      s.uuid(id);
    s.integer(current.masterAuthorityRevision);
    s.vector(current.revisions);
    if (current.parentEntryIdOrNull !== null) s.text(current.parentEntryIdOrNull);
    const active = readActiveLocalGmContext(db, current.ownerDeviceId);
    if (
      active?.gmLocalContextId !== current.gmLocalContextId ||
      active.masterProfileId !== current.masterProfileId
    )
      unavailable();
    const owner = readCampaignOwnerBinding(db, current.gmLocalContextId, current.campaignId);
    if (
      owner.ownerDeviceId !== current.ownerDeviceId ||
      owner.masterProfileId !== current.masterProfileId ||
      readLocalGmProfile(db, current.ownerDeviceId)?.masterAuthorityRevision !==
        current.masterAuthorityRevision
    )
      unavailable();
    return current;
  }

  function history(a: GmImportAuthority) {
    const journal = readImportJournal(db, a);
    const last = journal.events.at(-1);
    // Remote activity can advance the parent while the GM remains in this same visit to GM-001.
    const cursor =
      last &&
      a.parentEntryIdOrNull !== null &&
      a.parentEntryIdOrNull === last.authority.parentEntryIdOrNull &&
      s.same(subject(a), subject(last.authority)) &&
      (a.selectedCampaignCharacterIdOrNull ?? null) ===
        (last.authority.selectedCampaignCharacterIdOrNull ?? null)
        ? last.cursor
        : null;
    if (cursor?.receipt && last) documentOf(a, last);
    return { ...journal, cursor };
  }

  function append(event: Event) {
    const json = s.canonical(event),
      hash = s.sha(json),
      a = event.authority;
    const signature = seal(db, a.ownerDeviceId, EVENT_PURPOSE, event);
    db.prepare(
      'INSERT INTO gm_import_event(campaign_id,gm_context_id,revision,request_id,opened_import_id,record_json,record_sha256,signature) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      a.campaignId,
      a.gmLocalContextId,
      event.revision,
      event.requestId,
      event.operation.kind === 'BEGIN' ? event.cursor?.origin?.importId : null,
      json,
      hash,
      signature,
    );
    db.prepare(
      'INSERT INTO gm_import_head(campaign_id,gm_context_id,revision,record_sha256) VALUES(?,?,?,?) ON CONFLICT(campaign_id,gm_context_id) DO UPDATE SET revision=excluded.revision,record_sha256=excluded.record_sha256',
    ).run(a.campaignId, a.gmLocalContextId, event.revision, hash);
  }

  function freshId(...occupied: string[]) {
    const id = randomUUID();
    if (occupied.includes(id)) unavailable();
    s.assertUnused(db, id);
    return id;
  }

  type State = ReturnType<typeof history>;
  function navigate(
    requestId: string,
    expectedRevision: number | null,
    operation: Exclude<ImportOperation, { kind: 'COMMIT' }>,
    change: (
      a: GmImportAuthority,
      cursor: GmImportCursor | null,
      revision: number,
    ) => GmImportCursor | null,
  ) {
    return db
      .transaction(() => {
        const a = authority(),
          state = history(a);
        const old = state.events.find((e) => e.requestId === requestId);
        if (old) {
          equal(subject(a), subject(old.authority));
          equal(old.expectedRevision, expectedRevision);
          equal(old.operation, operation);
          return state.cursor;
        }
        s.uuid(requestId);
        s.assertUnused(db, requestId);
        if (a.parentEntryIdOrNull === null || (state.cursor?.revision ?? null) !== expectedRevision)
          unavailable();
        const revision = s.increment(state.events.length);
        const cursor = change(a, state.cursor, revision);
        const before = s.changes(db);
        append({
          authority: a,
          requestId,
          revision,
          expectedRevision,
          operation,
          previousSha256: state.digest,
          cursor,
        });
        equal(authority(), a);
        equal(history(a).cursor, cursor);
        if (s.changes(db) !== before + 2) unavailable();
        return cursor;
      })
      .immediate();
  }

  function documentOf(a: GmImportAuthority, event: Event) {
    const receipt = event.cursor?.receipt ?? unavailable();
    if (event.operation.kind !== 'COMMIT') unavailable();
    equal(subject(event.authority), subject(a));
    const row =
      db
        .prepare<
          [string],
          {
            candidate_id: string;
            receipt_id: string;
            command_id: string;
            source_uuid: string;
            campaign_id: string;
            document_text: string;
          }
        >(
          'SELECT candidate_id,receipt_id,command_id,source_uuid,campaign_id,document_text FROM gm_import_candidate WHERE import_id=?',
        )
        .get(receipt.importId) ?? unavailable();
    if (
      row.candidate_id !== receipt.candidateId ||
      row.receipt_id !== receipt.receiptId ||
      row.command_id !== event.requestId ||
      row.campaign_id !== a.campaignId ||
      row.source_uuid !== receipt.sourceUuid ||
      s.sha(row.document_text) !== event.operation.fileSha256
    )
      unavailable();
    return row.document_text;
  }
  function commits(state: State, a: GmImportAuthority) {
    return state.events.filter(
      (e) => e.operation.kind === 'COMMIT' && s.same(subject(e.authority), subject(a)),
    );
  }
  function committedRecord(commandId: string, importId?: string) {
    return db
      .transaction(() => {
        const a = authority(),
          state = history(a),
          id = s.uuid(commandId);
        const imported = importId === undefined ? undefined : s.uuid(importId);
        const event = commits(state, a).find((e) =>
          imported === undefined ? e.requestId === id : e.cursor?.receipt?.importId === imported,
        );
        if (!event || event.operation.kind !== 'COMMIT') return null;
        rejectUsedAlias(db, event.requestId, id);
        documentOf(a, event);
        return {
          receipt: event.cursor!.receipt!,
          expectedRevisions: event.operation.expectedRevisions,
          parentRevisions: event.authority.revisions,
          commitRevision: event.revision,
          origin: event.operation.origin,
        };
      })
      .deferred();
  }
  const panel = (selected: string | null, revision: number): GmImportCursor => ({
    formId: 'GM-002',
    selectedCampaignCharacterIdOrNull: selected,
    revision,
    origin: null,
    receipt: null,
  });

  return {
    readPanel: () => db.transaction(() => history(authority()).cursor).deferred(),
    openPanel: (requestId: string) =>
      navigate(requestId, null, { kind: 'OPEN' }, (a, _c, revision) => {
        const selected = a.selectedCampaignCharacterIdOrNull ?? null;
        if (
          selected !== null &&
          !db
            .prepare(
              'SELECT 1 FROM campaign_character_copy WHERE campaign_id=? AND campaign_character_id=?',
            )
            .get(a.campaignId, s.uuid(selected))
        )
          unavailable();
        return panel(selected, revision);
      }),
    closePanel: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'CLOSE' }, (_a, cursor) => {
        if (cursor?.formId !== 'GM-002') unavailable();
        return null;
      }),
    beginImport: (requestId: string, expectedRevision: number) =>
      navigate(requestId, expectedRevision, { kind: 'BEGIN' }, (a, cursor, revision) => {
        if (cursor?.formId !== 'GM-002') unavailable();
        const unsigned = {
          ...a,
          importId: freshId(requestId),
          ownerContext: 'GM_IMPORT_CANDIDATE',
          originFormId: 'GM-002',
          returnFormId: 'GM-002',
        } as const;
        const origin = {
          ...unsigned,
          signature: seal(db, a.ownerDeviceId, ORIGIN_PURPOSE, unsigned),
        };
        return { ...cursor, revision, formId: 'CHR-043', origin, receipt: null };
      }),
    returnToPanel: (requestId: string, importId: string, expectedRevision: number) =>
      navigate(
        requestId,
        expectedRevision,
        { kind: 'RETURN', importId },
        (_a, cursor, revision) => {
          if (!cursor?.origin || cursor.origin.importId !== importId) unavailable();
          return panel(cursor.selectedCampaignCharacterIdOrNull, revision);
        },
      ),
    hasSourceCollision: (id: string) =>
      db
        .transaction(() => {
          const a = authority();
          const state = history(a);
          return copyOrCandidateExists(db, a.campaignId, [s.text(id)], state.reserved);
        })
        .deferred(),
    listCandidates: (readName: (documentText: string) => string) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a);
          const before = s.changes(db);
          const result = commits(state, a).map((event) => ({
            ...event.cursor!.receipt!,
            name: readName(documentOf(a, event)),
          }));
          if (s.changes(db) !== before) unavailable();
          return result;
        })
        .deferred(),
    committed: (commandId: string) => committedRecord(commandId),
    committedByImport: (importId: string, commandId: string) =>
      committedRecord(commandId, importId),
    readCommittedDocument: (importId: string) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a);
          if (state.cursor?.formId !== 'CHR-045' || state.cursor.receipt?.importId !== importId)
            unavailable();
          const event =
            commits(state, a).find((e) => e.cursor?.receipt?.importId === importId) ??
            unavailable();
          return documentOf(a, event);
        })
        .deferred(),
    commit: (
      request: GmImportCommit,
      validate: (text: string) => { sourceUuid: string; documentChecksum: string },
      expectedRevision: number,
      confirmedParentRevisions: RevisionVector = request.origin.revisions,
    ) =>
      db
        .transaction(() => {
          const a = authority(),
            state = history(a),
            id = s.uuid(request.commandId);
          const operation: Extract<ImportOperation, { kind: 'COMMIT' }> = {
            kind: 'COMMIT',
            origin: request.origin,
            expectedRevisions: request.expectedRevisions,
            sourceUuid: s.text(request.sourceUuid),
            documentChecksum: s.hash(request.documentChecksum),
            fileSha256: s.sha(request.documentText),
          };
          const old = state.events.find(
            (e) =>
              e.requestId === id ||
              (e.operation.kind === 'COMMIT' &&
                e.operation.origin.importId === request.origin.importId),
          );
          if (old) {
            equal(subject(a), subject(old.authority));
            if (!s.same(old.operation, operation) || old.expectedRevision !== expectedRevision)
              throw new GmImportReplayConflict();
            rejectUsedAlias(db, old.requestId, id);
            if (documentOf(a, old) !== request.documentText) throw new GmImportReplayConflict();
            return old.cursor!.receipt!;
          }
          const c = state.cursor;
          if (c?.formId !== 'CHR-043' || c.revision !== expectedRevision || !c.origin)
            unavailable();
          equal(c.origin, request.origin);
          equal(a.revisions, confirmedParentRevisions);
          const expected = s.vector(request.expectedRevisions);
          if (
            expected.stateRevision !== a.revisions.stateRevision ||
            expected.actorVisibilityRevision !== a.revisions.actorVisibilityRevision ||
            expected.projectionRevision < a.revisions.projectionRevision
          )
            unavailable();
          s.assertUnused(db, id);
          const before = s.changes(db);
          const checked = validate(request.documentText);
          if (s.changes(db) !== before) unavailable();
          equal(checked.sourceUuid, operation.sourceUuid);
          equal(checked.documentChecksum, operation.documentChecksum);
          if (copyOrCandidateExists(db, a.campaignId, [request.sourceUuid], state.reserved))
            unavailable();
          const candidateId = freshId(id, request.sourceUuid);
          const receipt: GmImportReceipt = {
            candidateId,
            receiptId: freshId(id, candidateId, request.sourceUuid),
            commandId: id,
            importId: c.origin.importId,
            sourceUuid: request.sourceUuid,
            documentChecksum: request.documentChecksum,
            status: 'PENDING_OWNER_LINK',
          };
          const revision = s.increment(state.events.length);
          const cursor: GmImportCursor = { ...c, revision, formId: 'CHR-045', receipt };
          const event: Event = {
            committedAt: auditTime(readHostTime()),
            authority: a,
            requestId: id,
            revision,
            expectedRevision,
            operation,
            previousSha256: state.digest,
            cursor,
          };
          equal(authority(), a);
          append(event);
          db.prepare(
            'INSERT INTO gm_import_candidate(candidate_id,import_id,command_id,receipt_id,campaign_id,source_uuid,document_text) VALUES(?,?,?,?,?,?,?)',
          ).run(
            candidateId,
            receipt.importId,
            id,
            receipt.receiptId,
            a.campaignId,
            receipt.sourceUuid,
            request.documentText,
          );
          equal(authority(), a);
          equal(history(a).cursor, cursor);
          if (s.changes(db) !== before + 3) unavailable();
          if (documentOf(a, event) !== request.documentText) unavailable();
          return receipt;
        })
        .immediate(),
  };
}
