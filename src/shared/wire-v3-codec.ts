import {
  enemyLibrarySelectionRequestValue,
  enemyLibrarySelectionResponseValue,
} from './enemy-library.js';
import { gmImportFileRequestValue, gmImportRefusalValue } from './gm-import.js';
import { npcTechnicalRequestValue, npcTechnicalResponseValue } from './npc-command.js';
import { npcArtReadMessageValue, NpcProjectionDecodeError } from './npc-presentation-codec.js';
import type { NpcArtReadRequest, NpcArtReadResult, NpcArtReadRefusal } from './npc-presentation.js';
import { campaignPeerControlValue, campaignPeerStateValue } from './campaign-lifecycle.js';
import { ordinarySeatControlValue } from './ordinary-seat.js';
import { hostSeatControlValue } from './host-seat.js';
import { wireCodecPrimitives } from './wire-codec.js';
import { admissionGmClientValue, admissionGmHostValue } from './campaign-admission-review.js';
import { redactProtocolInputRefusal } from './wire-codec.js';
import { campaignClientValue, campaignHostValue } from './campaign-creation-codec.js';
import { networkClientValue } from './device-admission.js';
import {
  networkHostValue,
  networkGmRequestClientValue,
  networkGmRequestHostValue,
} from './network-application-codec.js';
import type { DecodeResult, EncodeResult, RevisionVector } from './wire-protocol.js';
import type {
  AssignedRouteBinding,
  PresentedBaseForm,
  PresentedLayerForm,
} from './wire-v2-protocol.js';
import { WIRE_PROTOCOL_V3_VERSION } from './wire-v3-protocol.js';
import type {
  ClientToHostV3Message,
  HostToClientV3Message,
  IdentityDraftArtValue,
  IdentityDraftFieldError,
  IdentityDraftPresentation,
  IdentityDraftRefusal,
  IdentityDraftRefusalV3Message,
  IdentityDraftReplaceV3Message,
  IdentityDraftResultV3Message,
  IdentityDraftScope,
  IdentityDraftSex,
  IdentityDraftValues,
  ImportSourcePreview,
  ImportSourceSelection,
  ImportSourceView,
  WireV3Vocabulary,
} from './wire-v3-protocol.js';

const LAYER_TYPES = new Set(['banner', 'component', 'dialog', 'overlay', 'specification']);
const BINDING_SOURCES = new Set(['client-selected', 'executor-allocated', 'inherited']);
const IDENTITY_DRAFT_MEDIA_TYPES = new Set(['image/jpeg', 'image/png']);
const IDENTITY_DRAFT_SEXES = new Set<IdentityDraftSex>(['FEMALE', 'MALE']);
const FIELD_REASONS: Readonly<Partial<Record<string, ReadonlySet<string>>>> = {
  artAssetKeyOrLocalFile: new Set([
    'ASSET_NOT_FOUND',
    'EMPTY_ASSET_KEY',
    'FILE_TOO_LARGE',
    'MEDIA_SIGNATURE_MISMATCH',
    'NON_CANONICAL_BASE64',
  ]),
  description: new Set(['EMPTY_NOT_NULL', 'TOO_LONG']),
  massKg: new Set(['NOT_POSITIVE', 'STEP_MISMATCH']),
  name: new Set([
    'BLANK_AFTER_TRIM',
    'CONTROL_CHARACTER',
    'NO_VISIBLE_GRAPHEME',
    'TOO_LONG',
    'UNPAIRED_SURROGATE',
  ]),
};
const IDENTITY_DRAFT_OVERFLOW_AXES = new Set(['draftRevision', 'projectionRevision']);
const REVISION_AXES = ['actorVisibilityRevision', 'projectionRevision', 'stateRevision'] as const;
const IDENTITY_DRAFT_VALUE_KEYS = [
  'age',
  'artAssetKeyOrLocalFile',
  'description',
  'massKg',
  'name',
  'sex',
] as const satisfies readonly (keyof IdentityDraftValues)[];

const {
  abortInvalid: invalid,
  abortUnrecognized: unrecognized,
  encode,
  exact,
  json: jsonValue,
  jsonObject,
  literal,
  oneOf,
  parse,
  record,
  revision: integer,
  revisions,
  string: text,
  validated,
} = wireCodecPrimitives;

const array = (value: unknown, path: string): readonly unknown[] => {
  if (!Array.isArray(value)) return invalid(path, 'array', value);
  return value;
};

const stringValue = (value: unknown, path: string): string => {
  if (typeof value !== 'string') return invalid(path, 'string', value);
  return value;
};

const finiteNumber = (value: unknown, path: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return invalid(path, 'finite number', value);
  return Object.is(value, -0) ? 0 : value;
};

const normalizedRevision = (value: unknown, path: string): number => {
  const valueAsInteger = integer(value, path);
  return Object.is(valueAsInteger, -0) ? 0 : valueAsInteger;
};

const normalizedRevisions = (value: unknown, path: string): RevisionVector => {
  const object = exact(value, 'actorVisibilityRevision projectionRevision stateRevision', path);
  const read = (axis: keyof RevisionVector) => normalizedRevision(object[axis], `${path}.${axis}`);
  return {
    actorVisibilityRevision: read('actorVisibilityRevision'),
    projectionRevision: read('projectionRevision'),
    stateRevision: read('stateRevision'),
  };
};

const bindingList = <T extends { readonly parameterIndex: number }>(
  value: unknown,
  path: string,
  read: (item: unknown, itemPath: string) => T,
): readonly T[] => {
  const result = array(value, path).map((item, index) => read(item, `${path}[${String(index)}]`));
  const seen = new Set<number>();
  result.forEach((binding, index) => {
    if (seen.has(binding.parameterIndex)) {
      unrecognized(`${path}[${String(index)}].parameterIndex`, binding.parameterIndex);
    }
    seen.add(binding.parameterIndex);
  });
  return result;
};

const assignedBinding = (value: unknown, path: string): AssignedRouteBinding => {
  const object = exact(value, 'parameterIndex source value', path);
  integer(object['parameterIndex'], `${path}.parameterIndex`);
  oneOf(object['source'], BINDING_SOURCES, `${path}.source`);
  text(object['value'], `${path}.value`);
  return validated(value);
};

const formId = (value: unknown, path: string, vocabulary: WireV3Vocabulary) => {
  const candidate = text(value, path);
  if (vocabulary.isFormId(candidate)) return candidate;
  return unrecognized(path, candidate);
};

const presentedForm = (
  value: unknown,
  path: string,
  layer: boolean,
  vocabulary: WireV3Vocabulary,
): PresentedBaseForm | PresentedLayerForm => {
  const object = exact(
    value,
    'availableActionKeys formId formType roleFilteredPayload routeBindings routeTemplate',
    path,
  );
  const id = formId(object['formId'], `${path}.formId`, vocabulary);
  const formType = layer
    ? oneOf<PresentedLayerForm['formType']>(object['formType'], LAYER_TYPES, `${path}.formType`)
    : literal(object['formType'], 'screen', `${path}.formType`);
  const keys = array(object['availableActionKeys'], `${path}.availableActionKeys`);
  const seenKeys = new Set<string>();
  keys.forEach((item, index) => {
    const keyPath = `${path}.availableActionKeys[${String(index)}]`;
    const key = text(item, keyPath);
    if (!vocabulary.isFormActionKey(id, key)) unrecognized(keyPath, key);
    if (seenKeys.has(key)) unrecognized(keyPath, key);
    seenKeys.add(key);
  });
  jsonObject(object['roleFilteredPayload'], `${path}.roleFilteredPayload`);
  const bindings = bindingList(object['routeBindings'], `${path}.routeBindings`, assignedBinding);
  const routeTemplate = text(object['routeTemplate'], `${path}.routeTemplate`);
  if (!vocabulary.isPresentedForm(id, formType, routeTemplate, bindings)) {
    unrecognized(path, jsonValue(value, path));
  }
  return validated(value);
};

const base = (value: unknown): Record<string, unknown> => {
  const object = record(value, '$');
  if (!Object.hasOwn(object, 'protocolVersion')) {
    invalid('$.protocolVersion', 'required field', undefined);
  }
  if (object['protocolVersion'] !== WIRE_PROTOCOL_V3_VERSION) {
    unrecognized('$.protocolVersion', jsonValue(object['protocolVersion'], '$.protocolVersion'));
  }
  if (!Object.hasOwn(object, 'messageType')) invalid('$.messageType', 'required field', undefined);
  text(object['messageType'], '$.messageType');
  return object;
};

const identityDraftScope = (value: unknown, path: string): IdentityDraftScope => {
  const object = exact(value, 'characterDraftId contextId sourceFormId wizardCheckpointId', path);
  literal(object['sourceFormId'], 'CHR-001', `${path}.sourceFormId`);
  text(object['contextId'], `${path}.contextId`);
  text(object['characterDraftId'], `${path}.characterDraftId`);
  text(object['wizardCheckpointId'], `${path}.wizardCheckpointId`);
  return validated(value);
};

const identityDraftArtValue = (value: unknown, path: string): IdentityDraftArtValue => {
  if (value === null) return null;
  const shape = record(value, path);
  const kind = text(shape['kind'], `${path}.kind`);
  if (kind === 'asset-key') {
    const object = exact(value, 'assetKey kind', path);
    return {
      kind: literal(object['kind'], 'asset-key', `${path}.kind`),
      assetKey: stringValue(object['assetKey'], `${path}.assetKey`),
    };
  }
  if (kind === 'local-file') {
    const object = exact(value, 'bytesBase64 kind mediaType', path);
    literal(object['kind'], 'local-file', `${path}.kind`);
    oneOf(object['mediaType'], IDENTITY_DRAFT_MEDIA_TYPES, `${path}.mediaType`);
    stringValue(object['bytesBase64'], `${path}.bytesBase64`);
    return validated(value);
  }
  return unrecognized(`${path}.kind`, kind);
};

const identityDraftSex = (value: unknown, path: string): IdentityDraftSex => {
  if (typeof value !== 'string') return invalid(path, 'string', value);
  if (IDENTITY_DRAFT_SEXES.has(value as IdentityDraftSex)) return value as IdentityDraftSex;
  return unrecognized(path, value);
};

const nullableStringValue = (value: unknown, path: string): string | null =>
  value === null ? null : stringValue(value, path);

const nullableFiniteNumber = (value: unknown, path: string): number | null =>
  value === null ? null : finiteNumber(value, path);

const nullableIdentityDraftSex = (value: unknown, path: string): IdentityDraftSex | null =>
  value === null ? null : identityDraftSex(value, path);

const readIdentityDraftValues = (
  object: Record<string, unknown>,
  path: string,
): IdentityDraftValues => ({
  name: nullableStringValue(object['name'], `${path}.name`),
  description: nullableStringValue(object['description'], `${path}.description`),
  artAssetKeyOrLocalFile: identityDraftArtValue(
    object['artAssetKeyOrLocalFile'],
    `${path}.artAssetKeyOrLocalFile`,
  ),
  age: nullableFiniteNumber(object['age'], `${path}.age`),
  sex: nullableIdentityDraftSex(object['sex'], `${path}.sex`),
  massKg: nullableFiniteNumber(object['massKg'], `${path}.massKg`),
});

const identityDraftValues = (value: unknown, path: string): IdentityDraftValues =>
  readIdentityDraftValues(
    exact(value, 'age artAssetKeyOrLocalFile description massKg name sex', path),
    path,
  );

const identityDraftPayloadValues = (value: unknown, path: string): void => {
  const object = record(value, path);
  for (const key of IDENTITY_DRAFT_VALUE_KEYS) {
    if (!Object.prototype.propertyIsEnumerable.call(object, key)) {
      invalid(`${path}.${key}`, 'required enumerable field', undefined);
    }
  }
  readIdentityDraftValues(object, path);
};

const identityDraftReplace = (value: unknown): IdentityDraftReplaceV3Message => {
  const object = exact(
    value,
    'draftUpdateId expectedDraftRevision expectedRevisions messageType protocolVersion scope values',
  );
  literal(object['messageType'], 'character.identity-draft.replace', '$.messageType');
  return {
    protocolVersion: WIRE_PROTOCOL_V3_VERSION,
    messageType: 'character.identity-draft.replace',
    draftUpdateId: text(object['draftUpdateId'], '$.draftUpdateId'),
    scope: identityDraftScope(object['scope'], '$.scope'),
    expectedDraftRevision: normalizedRevision(
      object['expectedDraftRevision'],
      '$.expectedDraftRevision',
    ),
    expectedRevisions: normalizedRevisions(object['expectedRevisions'], '$.expectedRevisions'),
    values: identityDraftValues(object['values'], '$.values'),
  };
};

const identityDraftFieldError = (value: unknown, path: string): IdentityDraftFieldError => {
  const object = exact(value, 'field reason', path);
  const field = text(object['field'], `${path}.field`);
  const reasons = Object.hasOwn(FIELD_REASONS, field) ? FIELD_REASONS[field] : undefined;
  if (reasons === undefined) return unrecognized(`${path}.field`, field);
  oneOf(object['reason'], reasons, `${path}.reason`);
  return validated(value);
};

const identityDraftRefusal = (value: unknown, path: string): IdentityDraftRefusal => {
  const shape = record(value, path);
  const code = text(shape['code'], `${path}.code`);
  if (code === 'INVALID_FIELD') {
    const object = exact(value, 'code error', path);
    return {
      code,
      error: identityDraftFieldError(object['error'], `${path}.error`),
    };
  }
  if (code === 'STALE_DRAFT') {
    const object = exact(value, 'actual code expected', path);
    integer(object['expected'], `${path}.expected`);
    integer(object['actual'], `${path}.actual`);
    return validated(value);
  }
  if (code === 'STALE_REVISION') {
    const object = exact(value, 'actual code expected', path);
    revisions(object['expected'], `${path}.expected`);
    revisions(object['actual'], `${path}.actual`);
    return validated(value);
  }
  if (code === 'IDEMPOTENCY_CONFLICT') {
    const object = exact(value, 'code detail', path);
    literal(object['detail'], 'PAYLOAD_MISMATCH', `${path}.detail`);
    return validated(value);
  }
  if (code === 'DRAFT_UNAVAILABLE') {
    exact(value, 'code', path);
    return validated(value);
  }
  if (code === 'REVISION_OVERFLOW') {
    const object = exact(value, 'axis code', path);
    oneOf(object['axis'], IDENTITY_DRAFT_OVERFLOW_AXES, `${path}.axis`);
    return validated(value);
  }
  return unrecognized(`${path}.code`, code);
};

const identityDraftPresentation = (
  value: unknown,
  path: string,
  vocabulary: WireV3Vocabulary,
  scope: IdentityDraftScope,
  draftRevision: number,
): IdentityDraftPresentation => {
  const object = exact(value, 'base layers', path);
  const identityBase = presentedForm(object['base'], `${path}.base`, false, vocabulary);
  const identityLayers = array(object['layers'], `${path}.layers`).map((item, index) =>
    presentedForm(item, `${path}.layers[${String(index)}]`, true, vocabulary),
  );
  literal(identityBase.formId, 'CHR-001', `${path}.base.formId`);
  const bindingIndex = identityBase.routeBindings.findIndex(
    (binding) => binding.parameterIndex === 0,
  );
  if (bindingIndex === -1) {
    return invalid(
      `${path}.base.routeBindings`,
      'characterDraftId binding at parameterIndex 0',
      identityBase.routeBindings,
    );
  }
  const binding = identityBase.routeBindings[bindingIndex];
  if (binding === undefined) return invalid(`${path}.base.routeBindings`, 'binding', undefined);
  const bindingPath = `${path}.base.routeBindings[${String(bindingIndex)}]`;
  literal(binding.source, 'executor-allocated', `${bindingPath}.source`);
  literal(binding.value, scope.characterDraftId, `${bindingPath}.value`);
  const payload = identityBase.roleFilteredPayload;
  const payloadPath = `${path}.base.roleFilteredPayload`;
  literal(payload['characterDraftId'], scope.characterDraftId, `${payloadPath}.characterDraftId`);
  literal(
    payload['wizardCheckpointId'],
    scope.wizardCheckpointId,
    `${payloadPath}.wizardCheckpointId`,
  );
  const draftPath = `${payloadPath}.draftRevision`;
  const payloadDraftRevision = integer(payload['draftRevision'], draftPath);
  if (payloadDraftRevision !== draftRevision) unrecognized(draftPath, payloadDraftRevision);
  identityDraftPayloadValues(payload, payloadPath);
  return {
    base: identityBase as PresentedBaseForm,
    layers: identityLayers as readonly PresentedLayerForm[],
  };
};

const identityDraftResult = (
  value: unknown,
  vocabulary: WireV3Vocabulary,
): IdentityDraftResultV3Message => {
  const object = exact(
    value,
    'draftRevision draftUpdateId messageType presentation projectionRole protocolVersion revisions scope',
  );
  literal(object['messageType'], 'character.identity-draft.result', '$.messageType');
  text(object['draftUpdateId'], '$.draftUpdateId');
  const scope = identityDraftScope(object['scope'], '$.scope');
  const draftRevision = integer(object['draftRevision'], '$.draftRevision');
  revisions(object['revisions'], '$.revisions');
  literal(object['projectionRole'], 'player', '$.projectionRole');
  identityDraftPresentation(
    object['presentation'],
    '$.presentation',
    vocabulary,
    scope,
    draftRevision,
  );
  return validated(value);
};

const identityDraftRefusalMessage = (value: unknown): IdentityDraftRefusalV3Message => {
  const object = exact(
    value,
    'draftUpdateId messageType presentationUnchanged protocolVersion refusal revisions scope',
  );
  literal(object['messageType'], 'character.identity-draft.refusal', '$.messageType');
  text(object['draftUpdateId'], '$.draftUpdateId');
  identityDraftScope(object['scope'], '$.scope');
  const currentRevisions = revisions(object['revisions'], '$.revisions');
  literal(object['presentationUnchanged'], true, '$.presentationUnchanged');
  const refusal = identityDraftRefusal(object['refusal'], '$.refusal');
  if (refusal.code === 'STALE_REVISION') {
    for (const axis of REVISION_AXES) {
      if (refusal.actual[axis] !== currentRevisions[axis]) {
        unrecognized(`$.refusal.actual.${axis}`, refusal.actual[axis]);
      }
    }
  }
  return validated(value);
};

function isNpcArt(value: unknown, host: boolean): boolean {
  if (value === null || typeof value !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'messageType');
  if (descriptor !== undefined && !Object.hasOwn(descriptor, 'value'))
    return invalid('$.messageType', 'own data discriminator', null);
  const kind: unknown = descriptor?.value;
  return host
    ? kind === 'network.npc-art.result' || kind === 'network.npc-art.refusal'
    : kind === 'network.npc-art.read';
}
function npcArtWireValue(value: unknown, host: false): NpcArtReadRequest;
function npcArtWireValue(value: unknown, host: true): NpcArtReadResult | NpcArtReadRefusal;
function npcArtWireValue(value: unknown, host: boolean) {
  try {
    const result = npcArtReadMessageValue(value);
    if ((result.messageType !== 'network.npc-art.read') !== host)
      return invalid('$.messageType', 'NPC art direction', null);
    return result;
  } catch (error) {
    if (error instanceof NpcProjectionDecodeError)
      return invalid('$.npcArt', 'closed NPC art message', null);
    throw error;
  }
}
function isNpcTechnicalInput(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'messageType');
  if (descriptor !== undefined && !Object.hasOwn(descriptor, 'value'))
    return invalid('$.messageType', 'own data discriminator', null);
  const messageType: unknown = descriptor?.value;
  return (
    messageType === 'network.npc-selection.replace' ||
    messageType === 'network.npc-editor.replace' ||
    messageType === 'network.npc-preparation.request'
  );
}

function sourceText(value: unknown, pattern: RegExp, path: string) {
  const v = text(value, path);
  return pattern.test(v) ? v : invalid(path, 'import confirmation field', null);
}
const sourceDigest = (v: unknown) => sourceText(v, /^[0-9a-f]{64}$/u, '$.sha256');
const sourceId = (v: unknown) =>
  sourceText(
    v,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    '$.installationOrCampaign',
  );
function sourceSelection(value: unknown): ImportSourceSelection {
  const s = exact(
    value,
    'address hostFingerprint candidateId exportCommandId exportReceiptId',
    '$.selection',
  );
  return {
    address: text(s['address'], '$.address'),
    hostFingerprint: sourceDigest(s['hostFingerprint']),
    candidateId: sourceId(s['candidateId']),
    exportCommandId: text(s['exportCommandId'], '$.exportCommandId'),
    exportReceiptId: text(s['exportReceiptId'], '$.exportReceiptId'),
  };
}
export function importSourcePreviewValue(value: unknown): ImportSourcePreview {
  const { campaignId, hostDeviceId, challengeId, challengeSignature, ...selection } = record(
    value,
    '$.preview',
  );
  return {
    ...sourceSelection(selection),
    campaignId: sourceId(campaignId),
    hostDeviceId: sourceId(hostDeviceId),
    challengeId: sourceId(challengeId),
    challengeSignature: sourceText(
      challengeSignature,
      /^[a-zA-Z0-9+/]{86}==$/u,
      '$.challengeSignature',
    ),
  };
}
function sourceView(value: unknown): ImportSourceView {
  const row = exact(
    value,
    'sourceDeviceId sourceFingerprint exports confirmations preview',
    '$.view',
  );
  const exports = array(row['exports'], '$.exports').map((item) => {
    const r = exact(
      item,
      'exportCommandId exportReceiptId metadataRevision baselineVersion exportBytesSha256',
      '$.exports[]',
    );
    return {
      exportCommandId: text(r['exportCommandId'], '$.exportCommandId'),
      exportReceiptId: text(r['exportReceiptId'], '$.exportReceiptId'),
      metadataRevision: integer(r['metadataRevision'], '$.metadataRevision'),
      baselineVersion: sourceText(
        r['baselineVersion'],
        /^sha256:[a-f0-9]{64}$/u,
        '$.baselineVersion',
      ),
      exportBytesSha256: sourceDigest(r['exportBytesSha256']),
    };
  });
  const confirmations = array(row['confirmations'], '$.confirmations').map((item) => {
    const r = exact(
      item,
      'commandId receiptId postSaveScopeId expectedRevisions preview',
      '$.confirmations[]',
    );
    return {
      commandId: text(r['commandId'], '$.commandId'),
      receiptId: r['receiptId'] === null ? null : text(r['receiptId'], '$.receiptId'),
      postSaveScopeId: text(r['postSaveScopeId'], '$.postSaveScopeId'),
      expectedRevisions: revisions(r['expectedRevisions'], '$.expectedRevisions'),
      preview: importSourcePreviewValue(r['preview']),
    };
  });
  const preview = row['preview'] === null ? null : importSourcePreviewValue(row['preview']);
  if (
    new Set(exports.map((e) => e.exportCommandId)).size !== exports.length ||
    new Set(exports.map((e) => e.exportReceiptId)).size !== exports.length ||
    new Set(confirmations.map((c) => c.commandId)).size !== confirmations.length ||
    [...confirmations.map((c) => c.preview), ...(preview ? [preview] : [])].some(
      (p) =>
        !exports.some(
          (e) => e.exportCommandId === p.exportCommandId && e.exportReceiptId === p.exportReceiptId,
        ),
    )
  )
    return invalid('$.view', 'unique owned export references', null);
  return {
    sourceDeviceId: sourceId(row['sourceDeviceId']),
    sourceFingerprint: sourceDigest(row['sourceFingerprint']),
    exports,
    confirmations,
    preview,
  };
}

const clientValue = (value: unknown): ClientToHostV3Message => {
  if (isNpcArt(value, false)) return npcArtWireValue(value, false);
  // A malformed NPC header must reach the closed reader before generic JSON diagnostics.
  if (isNpcTechnicalInput(value)) return npcTechnicalRequestValue(value);
  const object = base(value);
  if (object['messageType'] === 'network.enemy-selection.replace')
    return enemyLibrarySelectionRequestValue(value);
  if (object['messageType'] === 'network.gm-import.file') return gmImportFileRequestValue(value);
  if (object['messageType'] === 'network.import-source.read') {
    const r = exact(
      value,
      'messageType protocolVersion requestId postSaveScopeId expectedRevisions selection',
      '$',
    );
    return {
      messageType: 'network.import-source.read',
      protocolVersion: 3,
      requestId: text(r['requestId'], '$.requestId'),
      postSaveScopeId: text(r['postSaveScopeId'], '$.postSaveScopeId'),
      expectedRevisions: revisions(r['expectedRevisions'], '$.expectedRevisions'),
      selection: r['selection'] === null ? null : sourceSelection(r['selection']),
    };
  }
  if (object['messageType'] === 'ordinary.seat.control') return ordinarySeatControlValue(value);
  if (object['messageType'] === 'host.seat.control') return hostSeatControlValue(value);
  if (object['messageType'] === 'network.peer-control') return campaignPeerControlValue(value);
  if (
    object['messageType'] === 'network.admission-review.edit' ||
    object['messageType'] === 'network.admission-view.replace'
  )
    return admissionGmClientValue(value);
  if (typeof object['messageType'] === 'string' && object['messageType'].startsWith('campaign.'))
    return campaignClientValue(value);
  if (object['messageType'] === 'network.gm-request-draft.replace')
    return networkGmRequestClientValue(value);
  if (typeof object['messageType'] === 'string' && object['messageType'].startsWith('network.'))
    return networkClientValue(value);
  if (object['messageType'] === 'character.identity-draft.replace') {
    return identityDraftReplace(value);
  }
  return unrecognized('$.messageType', text(object['messageType'], '$.messageType'));
};

function isNpcTechnicalResponseInput(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'messageType');
  if (descriptor !== undefined && !Object.hasOwn(descriptor, 'value'))
    return invalid('$.messageType', 'own data discriminator', null);
  const messageType: unknown = descriptor?.value;
  return (
    messageType === 'network.npc-editor.result' ||
    messageType === 'network.npc-selection.result' ||
    messageType === 'network.npc-editor.refusal' ||
    messageType === 'network.npc-selection.refusal'
  );
}

const hostValue = (value: unknown, vocabulary: WireV3Vocabulary): HostToClientV3Message => {
  if (isNpcArt(value, true)) return npcArtWireValue(value, true);
  if (isNpcTechnicalResponseInput(value)) return npcTechnicalResponseValue(value);
  const object = base(value);
  if (object['messageType'] === 'network.gm-import.refusal') return gmImportRefusalValue(value);
  if (object['messageType'] === 'network.import-source.result') {
    const r = exact(value, 'messageType protocolVersion requestId postSaveScopeId view', '$');
    return {
      messageType: 'network.import-source.result',
      protocolVersion: 3,
      requestId: text(r['requestId'], '$.requestId'),
      postSaveScopeId: text(r['postSaveScopeId'], '$.postSaveScopeId'),
      view: r['view'] === null ? null : sourceView(r['view']),
    };
  }
  if (
    object['messageType'] === 'network.enemy-selection.result' ||
    object['messageType'] === 'network.enemy-selection.refusal'
  )
    return enemyLibrarySelectionResponseValue(value);
  if (object['messageType'] === 'network.peer-state') return campaignPeerStateValue(value);
  if (
    object['messageType'] === 'network.admission-draft.result' ||
    object['messageType'] === 'network.admission-draft.refusal'
  )
    return admissionGmHostValue(value, vocabulary);
  if (typeof object['messageType'] === 'string' && object['messageType'].startsWith('campaign.'))
    return campaignHostValue(value, vocabulary);
  if (
    object['messageType'] === 'network.gm-request-draft.result' ||
    object['messageType'] === 'network.gm-request-draft.refusal'
  )
    return networkGmRequestHostValue(value, vocabulary);
  if (typeof object['messageType'] === 'string' && object['messageType'].startsWith('network.'))
    return networkHostValue(value, vocabulary);
  if (object['messageType'] === 'character.identity-draft.result') {
    return identityDraftResult(value, vocabulary);
  }
  if (object['messageType'] === 'character.identity-draft.refusal') {
    return identityDraftRefusalMessage(value);
  }
  return unrecognized('$.messageType', text(object['messageType'], '$.messageType'));
};

export const decodeClientMessageV3 = (
  source: string,
  _vocabulary: WireV3Vocabulary,
): DecodeResult<ClientToHostV3Message> => {
  const result = parse(source, clientValue);
  return result.ok ? result : { ok: false, refusal: redactProtocolInputRefusal(result.refusal) };
};

export const decodeHostMessageV3 = (
  source: string,
  vocabulary: WireV3Vocabulary,
): DecodeResult<HostToClientV3Message> => parse(source, (value) => hostValue(value, vocabulary));

export const encodeClientMessageV3 = (
  value: ClientToHostV3Message,
  _vocabulary: WireV3Vocabulary,
): EncodeResult => {
  // NPC input is closed own data. The generic JSON normalizer must not read its getters first.
  const checked = wireCodecPrimitives.decodeValue(() =>
    isNpcArt(value, false)
      ? npcArtWireValue(value, false)
      : isNpcTechnicalInput(value)
        ? npcTechnicalRequestValue(value)
        : value,
  );
  // The art reader already returned detached closed JSON. Generic encode creates null-prototype
  // objects, which this strict reader intentionally does not accept as external values.
  const result = checked.ok
    ? isNpcArt(checked.value, false)
      ? { ok: true as const, text: JSON.stringify(checked.value) }
      : encode(checked.value, clientValue)
    : checked;
  return result.ok ? result : { ok: false, refusal: redactProtocolInputRefusal(result.refusal) };
};

export const encodeHostMessageV3 = (
  value: HostToClientV3Message,
  vocabulary: WireV3Vocabulary,
): EncodeResult => {
  const checked = wireCodecPrimitives.decodeValue(() =>
    isNpcArt(value, true)
      ? npcArtWireValue(value, true)
      : isNpcTechnicalResponseInput(value)
        ? npcTechnicalResponseValue(value)
        : value,
  );
  return checked.ok
    ? isNpcArt(checked.value, true)
      ? { ok: true, text: JSON.stringify(checked.value) }
      : encode(checked.value, (candidate) => hostValue(candidate, vocabulary))
    : checked;
};
