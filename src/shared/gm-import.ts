import type { ActionKey } from '@generated/types/atlas.js';
import {
  importOfferAddressValue,
  recipientHash,
  type ImportOfferAddress,
} from './import-recipient.js';
import { admissionCodecReaders as r } from './campaign-admission-codec.js';
import type { PeaceCondition } from './campaign-lobby-presentation.js';
import { gmImportReportValue, type GmImportReport } from './gm-import-report.js';
import { wireCodecPrimitives as w } from './wire-codec.js';
import type { RevisionVector } from './wire-protocol.js';

export const GM_IMPORT_FORMS = ['GM-002', 'CHR-043', 'CHR-044', 'CHR-045'] as const;
export type GmImportFormId = (typeof GM_IMPORT_FORMS)[number];
export const isGmImportForm = (form: string): form is GmImportFormId =>
  (GM_IMPORT_FORMS as readonly string[]).includes(form);

export const GM_IMPORT_NAV_TARGETS = {
  'GM-001::CTA::001': 'GM-002',
  'GM-002::CTA::004': 'CMP-013',
  'CMP-013::CTA::003': 'GM-001',
  'GM-002::CTA::005': 'GM-001',
  'GM-002::CTA::006': 'CHR-043',
  'GM-002::CTA::007': 'CHR-045',
  'CHR-043::CTA::004': 'GM-002',
  'CHR-044::CTA::001': 'CHR-045',
  'CHR-044::CTA::002': 'CHR-043',
  'CHR-045::CTA::003': 'GM-002',
} as const;

/** A RETURN can arrive after another tab has cancelled and begun a different import
 * at exactly the old socket's projection revision. Carry the signed origin's ID. */
export function gmImportReturnPrefix(importId: unknown) {
  return 'gm-import-return/' + r.uuid(importId, '$.importId') + '/';
}

export const GM_LINK_COMMANDS = {
  'CHR-045::CTA::005': 'UI-CMD-IMPORT-OWNER-OFFER',
  'CHR-045::CTA::006': 'UI-CMD-IMPORT-OWNER-REVOKE',
  'CHR-045::CTA::007': 'UI-CMD-IMPORT-CLOSE-WAITING',
  'CHR-045::CTA::008': 'UI-CMD-IMPORT-SOURCE-REQUEST',
} as const;
export type LinkAction = keyof typeof GM_LINK_COMMANDS;
export type LinkWorkflow = (typeof GM_LINK_COMMANDS)[LinkAction];
export const isLinkWorkflow = (value: unknown): value is LinkWorkflow =>
  Object.values(GM_LINK_COMMANDS).some((v) => v === value);
export interface LinkSource {
  readonly ownerDeviceId: string;
  readonly keyFingerprintSha256: string;
}
export interface GmCandidateLink {
  readonly revision: number;
  readonly status: 'WAITING' | 'OFFERED' | 'CLAIM' | 'DECLINE' | 'CLOSED';
  readonly sourceKind: 'LOCAL_FINAL' | 'COMPLETED_CAMPAIGN_COPY';
  readonly host: LinkSource;
  readonly source: LinkSource | null;
  readonly challengeId: string | null;
  readonly verified: boolean;
  readonly offer: {
    readonly offerId: string;
    readonly offerRevision: number;
    readonly address: ImportOfferAddress;
  } | null;
  readonly recipients: readonly ImportOfferAddress[];
}

export function linkSourceValue(value: unknown): LinkSource {
  const source = r.exact(value, 'ownerDeviceId keyFingerprintSha256', '$.source');
  r.uuid(source['ownerDeviceId'], '$.source.ownerDeviceId');
  recipientHash(source['keyFingerprintSha256']);
  return w.validated(source);
}

export function linkInput(workflow: LinkWorkflow, value: unknown, campaignId: string) {
  switch (workflow) {
    case 'UI-CMD-IMPORT-SOURCE-REQUEST':
      return { kind: 'CHALLENGE' as const, source: linkSourceValue(value) };
    case 'UI-CMD-IMPORT-OWNER-OFFER': {
      const address = importOfferAddressValue(value);
      if (address.campaignId !== campaignId) r.invalid('$.recipient', 'same campaign', null);
      return { kind: 'OFFER' as const, address };
    }
    case 'UI-CMD-IMPORT-OWNER-REVOKE':
      return { kind: 'REVOKE' as const, offerId: r.uuid(value, '$.offerId') };
    case 'UI-CMD-IMPORT-CLOSE-WAITING':
      w.literal(value, true, '$.confirm');
      return { kind: 'CLOSE' as const };
  }
}

function requireLink(value: unknown, campaignId: string) {
  const row = r.exact(
    value,
    'revision status sourceKind host source challengeId verified offer recipients',
    '$.ownerLink',
  );
  const revision = r.integer(row['revision'], 'revision', 0);
  const status = r.oneOf(
    row['status'],
    ['WAITING', 'OFFERED', 'DECLINE', 'CLAIM', 'CLOSED'],
    '$.ownerLink.status',
  );
  const sourceKind = r.oneOf(
    row['sourceKind'],
    ['LOCAL_FINAL', 'COMPLETED_CAMPAIGN_COPY'],
    '$.ownerLink.sourceKind',
  );
  linkSourceValue(row['host']);
  if (row['source'] !== null) linkSourceValue(row['source']);
  if (row['challengeId'] !== null) r.uuid(row['challengeId'], 'challengeId');
  const verified = row['verified'],
    offer = row['offer'];
  const recipients = r.list(row['recipients'], 'recipients').map(importOfferAddressValue);
  if (offer !== null) {
    const active = r.exact(offer, 'offerId offerRevision address', 'offer');
    r.uuid(active['offerId'], 'offerId');
    if (
      importOfferAddressValue(active['address']).campaignId !== campaignId ||
      r.integer(active['offerRevision'], 'offerRevision', 1) !==
        revision - Number(status !== 'OFFERED')
    )
      r.invalid('$.offer', 'bound offer', null);
  }
  if (
    typeof verified !== 'boolean' ||
    (row['source'] === null) !== (row['challengeId'] === null) ||
    (row['source'] !== null && (revision === 0 || sourceKind !== 'LOCAL_FINAL')) ||
    (verified && (row['source'] === null || revision < 2 || status === 'CLOSED')) ||
    (offer !== null) !== (status === 'OFFERED' || status === 'DECLINE' || status === 'CLAIM') ||
    (offer !== null && !verified) ||
    recipients.some((a) => a.campaignId !== campaignId || !verified || status !== 'WAITING')
  )
    r.invalid('$.ownerLink', 'current candidate and its confirmed address', null);
  r.unique(
    recipients.map((a) => a.claimingPlayerId),
    '$.recipients',
  );
}

export function reopenPrefix(candidateId: unknown) {
  return 'gm-import-open/' + r.uuid(candidateId, 'candidateId') + '/';
}

export interface GmImportFileRequest {
  readonly messageType: 'network.gm-import.file';
  readonly protocolVersion: 3;
  readonly operationId: string;
  readonly contextId: string;
  readonly campaignId: string;
  readonly masterAuthorityRevision: number;
  readonly expectedRevisions: RevisionVector;
  readonly importId: string;
  readonly fileName: string;
  readonly fileBytesBase64: string;
}

export interface GmImportRefusal {
  readonly messageType: 'network.gm-import.refusal';
  readonly protocolVersion: 3;
  readonly operationId: string;
}

const requestKeys =
  'messageType protocolVersion operationId contextId campaignId masterAuthorityRevision expectedRevisions';

export function gmImportFileRequestValue(value: unknown): GmImportFileRequest {
  const row = r.exact(value, requestKeys + ' importId fileName fileBytesBase64', '$');
  w.literal(row['messageType'], 'network.gm-import.file', '$.messageType');
  w.literal(row['protocolVersion'], 3, '$.protocolVersion');
  for (const key of ['operationId', 'contextId', 'campaignId']) r.uuid(row[key], '$.' + key);
  r.integer(row['masterAuthorityRevision'], '$.masterAuthorityRevision', 0);
  w.revisions(row['expectedRevisions'], '$.expectedRevisions');
  r.uuid(row['importId'], '$.importId');
  r.text(row['fileName'], '$.fileName');
  const bytes = row['fileBytesBase64'];
  // An empty file is a valid selection. The compatibility report describes its invalid contents.
  if (
    typeof bytes !== 'string' ||
    bytes.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/u.test(bytes) ||
    (bytes.endsWith('==') && !/[AQgw]==$/u.test(bytes)) ||
    (!bytes.endsWith('==') && bytes.endsWith('=') && !/[AEIMQUYcgkosw048]=$/u.test(bytes))
  )
    r.invalid('$.fileBytesBase64', 'canonical base64', null);
  return w.validated(row);
}

export function gmImportRefusalValue(value: unknown): GmImportRefusal {
  const row = r.exact(value, 'messageType protocolVersion operationId', '$');
  w.literal(row['messageType'], 'network.gm-import.refusal', '$.messageType');
  w.literal(row['protocolVersion'], 3, '$.protocolVersion');
  r.uuid(row['operationId'], '$.operationId');
  return w.validated(row);
}

export interface GmImportReceipt {
  readonly importId: string;
  readonly candidateId: string;
  readonly commandId: string;
  readonly receiptId: string;
  readonly sourceUuid: string;
  readonly documentChecksum: string;
  readonly status: 'PENDING_OWNER_LINK';
}

interface GmImportContext extends RevisionVector {
  /** Position in the GM import journal, independent of parent updates and local reads. */
  readonly importJournalRevision: number;
  readonly contextId: string;
  readonly campaignId: string;
  readonly masterAuthorityRevision: number;
  readonly safeBoundary: boolean;
}

/** The selected variant is only meaningful with the complete character-bound source in GM-002. */
export interface GmSelectedCharacter {
  readonly currentHP: number;
  readonly maxHP: number;
  readonly derivedCondition: {
    readonly [K in keyof PeaceCondition]: PeaceCondition[K] extends boolean
      ? boolean
      : PeaceCondition[K];
  };
  readonly symbiontInstanceId: string;
  readonly currentOE: number;
  readonly maxOE: number;
  readonly groupId: string;
  readonly location: string;
  readonly subLocationOrNull: string | null;
  readonly markerRevision: number;
  readonly deviceId: string;
  readonly controllerSeat: string;
  readonly connectionState: 'CONNECTED' | 'LOST' | 'DISCONNECTED' | 'RECONNECTING';
}

type GmCharacterSelection =
  | {
      readonly characterPanelVariant: 'EMPTY_NO_CHARACTER';
      readonly selectedCampaignCharacterIdOrNull: null;
      readonly selectedCharacterOrNull: null;
    }
  | {
      readonly characterPanelVariant: 'SELECTED_CHARACTER';
      readonly selectedCampaignCharacterIdOrNull: string;
      readonly selectedCharacterOrNull: GmSelectedCharacter;
    };

export type GmImportCharacterPanel = GmImportContext &
  GmCharacterSelection & {
    readonly formId: 'GM-002';
    readonly finishAvailable?: boolean;
    readonly campaignStatus: 'PAUSED' | 'HOSTING';
    readonly characters: readonly { readonly campaignCharacterId: string; readonly name: string }[];
    readonly pendingCandidates: readonly (GmImportReceipt & { readonly name: string })[];
    readonly completedCandidates?: readonly GmImportReceipt[];
    readonly candidateRevision?: number;
  };

export interface GmImportFileProjection extends GmImportContext {
  readonly formId: 'CHR-043' | 'CHR-044' | 'CHR-045';
  readonly importId: string;
  readonly ownerContext: 'GM_IMPORT_CANDIDATE';
  readonly originFormId: 'GM-002';
  readonly returnFormId: 'GM-002';
  readonly selectedCampaignCharacterIdOrNull: string | null;
  /** Current parent projection plus the durable BEGIN revision, without this socket's reads. */
  readonly pickerProjectionRevision: number;
  readonly activeLocalOwnerIdOrNull: null;
  readonly selectedFileOrNull: { readonly name: string; readonly sizeBytes: number } | null;
  readonly reportOrNull: GmImportReport | null;
  readonly committedReceiptOrNull: GmImportReceipt | null;
  readonly ownerLink?: GmCandidateLink;
}

export type GmImportProjection = GmImportCharacterPanel | GmImportFileProjection;
const contextKeys =
  'formId contextId campaignId masterAuthorityRevision importJournalRevision safeBoundary stateRevision projectionRevision actorVisibilityRevision';
const receiptKeys = 'importId candidateId commandId receiptId sourceUuid documentChecksum status';

function requireReceipt(row: Record<string, unknown>, path: string) {
  for (const key of ['importId', 'candidateId', 'commandId', 'receiptId'])
    r.uuid(row[key], path + '.' + key);
  r.text(row['sourceUuid'], path + '.sourceUuid');
  if (!/^[a-f0-9]{64}$/u.test(r.text(row['documentChecksum'], path + '.documentChecksum')))
    r.invalid(path + '.documentChecksum', 'SHA-256', null);
  w.literal(row['status'], 'PENDING_OWNER_LINK', path + '.status');
}

function requireCharacter(row: Record<string, unknown>, ids: readonly string[]) {
  if (row['characterPanelVariant'] === 'EMPTY_NO_CHARACTER') {
    w.literal(
      row['selectedCampaignCharacterIdOrNull'],
      null,
      '$.selectedCampaignCharacterIdOrNull',
    );
    w.literal(row['selectedCharacterOrNull'], null, '$.selectedCharacterOrNull');
    return;
  }
  w.literal(row['characterPanelVariant'], 'SELECTED_CHARACTER', '$.characterPanelVariant');
  const selected = r.uuid(
    row['selectedCampaignCharacterIdOrNull'],
    '$.selectedCampaignCharacterIdOrNull',
  );
  if (!ids.includes(selected))
    r.invalid('$.selectedCampaignCharacterIdOrNull', 'confirmed campaign character', null);
  const v = r.exact(
    row['selectedCharacterOrNull'],
    'currentHP maxHP derivedCondition symbiontInstanceId currentOE maxOE groupId location subLocationOrNull markerRevision deviceId controllerSeat connectionState',
    '$.selectedCharacterOrNull',
  );
  for (const key of ['symbiontInstanceId', 'groupId', 'deviceId', 'controllerSeat'])
    r.uuid(v[key], '$.selectedCharacterOrNull.' + key);
  for (const key of ['currentHP', 'maxHP', 'currentOE', 'maxOE'])
    r.finite(v[key], '$.selectedCharacterOrNull.' + key, -Infinity);
  r.integer(v['markerRevision'], '$.selectedCharacterOrNull.markerRevision', 0);
  r.text(v['location'], '$.selectedCharacterOrNull.location');
  if (v['subLocationOrNull'] !== null)
    r.text(v['subLocationOrNull'], '$.selectedCharacterOrNull.subLocationOrNull');
  r.oneOf(
    v['connectionState'],
    ['CONNECTED', 'LOST', 'DISCONNECTED', 'RECONNECTING'],
    '$.selectedCharacterOrNull.connectionState',
  );
  const condition = r.exact(
    v['derivedCondition'],
    'alive conscious stunned bound burning poisoned diseased wounds injuries bleeding',
    '$.selectedCharacterOrNull.derivedCondition',
  );
  for (const key of ['alive', 'conscious', 'stunned', 'bound', 'burning', 'poisoned', 'diseased']) {
    if (typeof condition[key] !== 'boolean')
      r.invalid('$.derivedCondition.' + key, 'boolean', null);
  }
  for (const key of ['wounds', 'injuries', 'bleeding']) {
    if (r.list(condition[key], '$.derivedCondition.' + key).length)
      r.invalid('$.derivedCondition.' + key, 'supported admission condition', null);
  }
}

export function gmImportProjectionValue(value: unknown): GmImportProjection {
  const raw = w.record(value, '$');
  const formId = r.oneOf(raw['formId'], GM_IMPORT_FORMS, '$.formId');
  const row = r.exact(
    value,
    contextKeys +
      (formId === 'GM-002'
        ? ' campaignStatus characterPanelVariant selectedCampaignCharacterIdOrNull selectedCharacterOrNull characters pendingCandidates' +
          (Object.hasOwn(raw, 'finishAvailable') ? ' finishAvailable' : '') +
          (Object.hasOwn(raw, 'candidateRevision') ? ' candidateRevision completedCandidates' : '')
        : ' importId ownerContext originFormId returnFormId selectedCampaignCharacterIdOrNull pickerProjectionRevision activeLocalOwnerIdOrNull selectedFileOrNull reportOrNull committedReceiptOrNull' +
          (Object.hasOwn(raw, 'ownerLink') ? ' ownerLink' : '')),
    '$',
  );
  for (const key of ['campaignId', 'contextId']) r.uuid(row[key], '$.' + key);
  for (const key of [
    'masterAuthorityRevision',
    'projectionRevision',
    'stateRevision',
    'actorVisibilityRevision',
  ])
    r.integer(row[key], '$.' + key, 0);
  if (typeof row['safeBoundary'] !== 'boolean') r.invalid('$.safeBoundary', 'boolean', null);
  const journal = r.integer(row['importJournalRevision'], '$.importJournalRevision', 1);
  if (journal > (row['projectionRevision'] as number))
    r.invalid('$.importJournalRevision', 'position within the current projection', null);
  if (formId === 'GM-002') {
    if (Object.hasOwn(row, 'finishAvailable') && typeof row['finishAvailable'] !== 'boolean')
      r.invalid('$.finishAvailable', 'boolean', null);
    r.oneOf(row['campaignStatus'], ['PAUSED', 'HOSTING'], '$.campaignStatus');
    const characters = r.list(row['characters'], '$.characters').map((entry) => {
      const character = r.exact(entry, 'campaignCharacterId name', '$.characters[]');
      r.text(character['name'], '$.characters[].name');
      return r.uuid(character['campaignCharacterId'], '$.characters[].campaignCharacterId');
    });
    r.unique(characters, '$.characters');
    requireCharacter(row, characters);
    const candidates = r.list(row['pendingCandidates'], '$.pendingCandidates').map((entry) => {
      const candidate = r.exact(entry, receiptKeys + ' name', '$.pendingCandidates[]');
      r.text(candidate['name'], '$.pendingCandidates[].name');
      requireReceipt(candidate, '$.pendingCandidates[]');
      return candidate;
    });
    for (const key of ['candidateId', 'importId', 'commandId', 'receiptId', 'sourceUuid'])
      r.unique(
        candidates.map((candidate) => candidate[key] as string),
        '$.pendingCandidates[].' + key,
      );
    if (Object.hasOwn(row, 'candidateRevision')) {
      const completed = r.list(row['completedCandidates'], 'completedCandidates').map((value) => {
        const receipt = r.exact(value, receiptKeys, 'completedCandidates[]');
        requireReceipt(receipt, 'completedCandidates[]');
        return receipt;
      });
      r.integer(row['candidateRevision'], 'candidateRevision', completed.length);
      for (const key of ['candidateId', 'importId', 'commandId', 'receiptId'])
        r.unique(
          [...candidates, ...completed].map((c) => c[key] as string),
          'candidates.' + key,
        );
    }
  } else {
    r.uuid(row['importId'], '$.importId');
    w.literal(row['ownerContext'], 'GM_IMPORT_CANDIDATE', '$.ownerContext');
    w.literal(row['originFormId'], 'GM-002', '$.originFormId');
    w.literal(row['returnFormId'], 'GM-002', '$.returnFormId');
    if (row['selectedCampaignCharacterIdOrNull'] !== null)
      r.uuid(row['selectedCampaignCharacterIdOrNull'], '$.selectedCampaignCharacterIdOrNull');
    const picker = r.integer(row['pickerProjectionRevision'], '$.pickerProjectionRevision', 0);
    // Each reselection adds FILE and Back. COMMIT advances the reviewed projection once.
    const committed = row['committedReceiptOrNull'] !== null;
    if (Object.hasOwn(row, 'ownerLink')) {
      if (!committed) r.invalid('$.ownerLink', 'committed candidate', null);
      requireLink(row['ownerLink'], row['campaignId'] as string);
    }
    const steps =
      (row['projectionRevision'] as number) -
      picker -
      ((row['ownerLink'] as GmCandidateLink | undefined)?.revision ?? 0);
    const begin = journal - (committed ? 1 : 0);
    if (begin < 2 || begin > picker || (committed && row['stateRevision'] === 0))
      r.invalid('$.importJournalRevision', 'panel and BEGIN within the picker vector', null);
    const minimum =
      formId === 'CHR-043'
        ? 0
        : formId === 'CHR-044'
          ? 1
          : row['committedReceiptOrNull'] === null
            ? 2
            : 3;
    if (steps < minimum || (steps - minimum) % 2 !== 0)
      r.invalid(
        '$.pickerProjectionRevision',
        'durable picker followed by valid file review steps',
        null,
      );
    w.literal(row['activeLocalOwnerIdOrNull'], null, '$.activeLocalOwnerIdOrNull');
    const file = row['selectedFileOrNull'];
    if (file !== null) {
      const selected = r.exact(file, 'name sizeBytes', '$.selectedFileOrNull');
      r.text(selected['name'], '$.selectedFileOrNull.name');
      r.integer(selected['sizeBytes'], '$.selectedFileOrNull.sizeBytes', 0);
    }
    const report = row['reportOrNull'] === null ? null : gmImportReportValue(row['reportOrNull']);
    const receipt =
      row['committedReceiptOrNull'] === null
        ? null
        : r.exact(row['committedReceiptOrNull'], receiptKeys, '$.committedReceiptOrNull');
    if (receipt) {
      requireReceipt(receipt, '$.committedReceiptOrNull');
      if (
        file !== null ||
        receipt['importId'] !== row['importId'] ||
        report?.validationStatus !== 'COMPATIBLE' ||
        receipt['documentChecksum'] !== report.checksum ||
        receipt['sourceUuid'] !== report.sourceUuid
      )
        r.invalid(
          '$.committedReceiptOrNull',
          'receipt for the validated document and import',
          null,
        );
    }
    if (
      (formId === 'CHR-043' && (file !== null || report || receipt)) ||
      (formId !== 'CHR-043' && !report) ||
      (formId === 'CHR-044' && (receipt || file === null)) ||
      (formId === 'CHR-045' && !receipt && file === null)
    )
      r.invalid('$.formId', 'file, report and receipt of the assigned import stage', null);
  }
  return w.validated(row);
}

export function gmImportActions(p: GmImportProjection): readonly ActionKey[] {
  if (!p.safeBoundary) return [];
  switch (p.formId) {
    case 'GM-002':
      return [
        ...(p.finishAvailable ? ['GM-002::CTA::004' as const] : []),
        'GM-002::CTA::005',
        'GM-002::CTA::006',
        ...(p.candidateRevision !== undefined && p.pendingCandidates.length
          ? ['GM-002::CTA::007' as const]
          : []),
      ];
    case 'CHR-043':
      return ['CHR-043::CTA::001', 'CHR-043::CTA::004'];
    case 'CHR-044':
      return p.reportOrNull?.validationStatus === 'COMPATIBLE'
        ? ['CHR-044::CTA::001', 'CHR-044::CTA::002']
        : ['CHR-044::CTA::002'];
    case 'CHR-045':
      if (p.ownerLink) {
        const link = p.ownerLink;
        const actions: ActionKey[] = ['CHR-045::CTA::003'];
        if (link.status === 'WAITING') {
          if (!link.verified) {
            if (link.sourceKind === 'LOCAL_FINAL') actions.push('CHR-045::CTA::008');
            actions.push('CHR-045::CTA::007');
          } else if (link.recipients.length) actions.push('CHR-045::CTA::005');
        } else if (link.status === 'OFFERED') actions.push('CHR-045::CTA::006');
        return actions;
      }
      return p.committedReceiptOrNull || p.reportOrNull?.validationStatus === 'INCOMPATIBLE'
        ? ['CHR-045::CTA::003']
        : ['CHR-045::CTA::004'];
  }
}
