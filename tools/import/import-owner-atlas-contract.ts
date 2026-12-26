import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fail } from './lib/fail.js';
import {
  asArray,
  asObject,
  asString,
  asStringArray,
  jsonSha256,
  type JsonObject,
  type JsonValue,
} from './lib/json.js';

const WHERE = 'atlas ADR 0099';
const GLOBAL = 'importedOwnerClaim';
const JOURNEY = 'J-GM-IMPORT-ADMISSION';
const CLAIM = 'UI-CMD-IMPORTED-OWNER-CLAIM';
const ACK = 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK';
// B22 kept the B21 import graph. B23 shares several of its forms with replica custody.
const B21_IMPORT_SEALS = {
  forms: 'f2760749132bbd775788fcbb4f71faeab4e4edf74c14952358c1df9475a8059a',
  transitions: '48f8c743afcc589dbdfa00e2f255cb415015bb51bc4f35014d67bf868ac78fe2',
  coverage: 'c6af531758196a273f0c824e132891d225b358d1fc8acee6bec037b3aceccd55',
  qa: '4f8942faa886194daf1da9fc276fb701c83e1453e02585313499af9a08d4857f',
} as const;
const IMPORT_OWNER_SEALS = {
  '1.26': {
    ...B21_IMPORT_SEALS,
    markdown: '99febc08a30f9ff55c3c9cfffa9937a51a640b554edebfa59fadb84e4372d44b',
  },
  '1.27': {
    ...B21_IMPORT_SEALS,
    markdown: '6c936b85667265c1a403b7577da4b63cf51551c731c969adc42fab87093a0df1',
  },
  '1.28': {
    forms: '60e7de2faf7ec945c9bdc84d1b8645dd889a24653432ef51cd9a4b9432d40a8b',
    transitions: '8b8ad2d47f475dc74f100815aa7fbe1ddc4dd41ba3e295da76bc32241a3361ca',
    coverage: '54c4125e2ffa096b35f27d26231c826678cb2970dce7dcc47d1ed02c042f0136',
    qa: '0bd11c353448789514374c54089963ce12c9e9794f030e88fd4b68136ebb2ffc',
    markdown: '69c639ec8c4929d5167eca23dad9ed0cb3e965b7afedf59aae9bc8b5f35b8c94',
  },
} as const;
type ImportOwnerVersion = keyof typeof IMPORT_OWNER_SEALS;
const FORMS = new Set([
  'APP-010',
  'GM-002',
  'CHR-045',
  'NET-003',
  'NET-017',
  'NET-028',
  'PLY-029',
  'PLY-030',
  'NET-027',
  'NET-007',
  'NET-018',
  'NET-019',
  'NET-020',
  'NET-021',
  'NET-022',
  'NET-006',
]);
const REQUIREMENTS = new Set(['REQ-003', 'REQ-004', 'REQ-005', 'REQ-006', 'REQ-010', 'REQ-052']);
const CONTROLS = [
  ['GM-002::CTA::007', 'CHR-045', null],
  ['CHR-045::CTA::005', 'CHR-045', 'UI-CMD-IMPORT-OWNER-OFFER'],
  ['CHR-045::CTA::006', 'CHR-045', 'UI-CMD-IMPORT-OWNER-REVOKE'],
  ['CHR-045::CTA::007', 'CHR-045', 'UI-CMD-IMPORT-CLOSE-WAITING'],
  ['CHR-045::CTA::008', 'CHR-045', 'UI-CMD-IMPORT-SOURCE-REQUEST'],
  ['APP-010::CTA::006', 'APP-010', 'UI-CMD-IMPORT-SOURCE-PROVE'],
  ['NET-003::CTA::006', 'NET-003', 'UI-CMD-IMPORT-RECIPIENT-REGISTER'],
  ['NET-017::CTA::012', 'PLY-030', null],
  ['NET-028::CTA::001', 'NET-028', CLAIM],
  ['NET-028::CTA::002', 'NET-028', CLAIM],
] as const;

function rows(value: JsonValue | undefined, field: string): JsonObject[] {
  return asArray(value, WHERE, field).map((v) => asObject(v, WHERE, field + '[]'));
}

function single(values: readonly JsonObject[], field: string, id: string): JsonObject {
  const found = values.filter((item) => item[field] === id);
  if (found.length !== 1) fail(WHERE, 'expected exactly one ' + field + '=' + id);
  return found[0]!;
}

function equal(actual: unknown, approved: unknown, path: string): void {
  if (!isDeepStrictEqual(actual, approved))
    fail(WHERE, path + ' differs from the approved imported-owner contract');
}

function seal(value: JsonValue, digest: string, path: string): void {
  equal(jsonSha256(value), digest, path);
}

export function assertImportOwnerDeclaration(value: JsonValue | undefined): JsonObject {
  const result = asObject(value, WHERE, GLOBAL);
  seal(result, '11c34e893affa7e26a47dee38f739786160f82a0e0c27a11bb99be6f1b367805', GLOBAL);
  return result;
}

/** B21 fixes both sides of the address, the private replay evidence and the decision boundary.
 * Equality of two mirrors alone would permit the same incorrect grant in both. */
export function assertAdr0099ImportOwner(
  root: JsonObject,
  expectedVersion: ImportOwnerVersion = '1.28',
): void {
  equal(root['atlasVersion'], expectedVersion, 'atlasVersion');
  const approved = IMPORT_OWNER_SEALS[expectedVersion];
  const contract = assertImportOwnerDeclaration(
    asObject(root['globalContracts'], WHERE, 'globalContracts')[GLOBAL],
  );
  const guards = asObject(contract['actionGuards'], WHERE, 'actionGuards');
  const forms = rows(root['forms'], 'forms').filter((item) =>
    FORMS.has(asString(item['id'], WHERE, 'form.id')),
  );
  const transitions = rows(root['transitions'], 'transitions').filter(
    (item) =>
      FORMS.has(asString(item['from'], WHERE, 'from')) ||
      FORMS.has(asString(item['to'], WHERE, 'to')),
  );
  const commands = rows(
    asObject(root['registryCoverage'], WHERE, 'registryCoverage')['workflowCommands'],
    'workflowCommands',
  ).filter((item) => {
    const id = asString(item['commandId'], WHERE, 'commandId');
    return (
      id.startsWith('UI-CMD-IMPORT') ||
      [
        'UI-CMD-CHAR-IMPORT-COMMIT',
        ACK,
        'UI-CMD-ADMISSION-GM-ACCEPT',
        'UI-CMD-ADMISSION-GM-REJECT',
        'UI-CMD-ADMISSION-PLAYER-DECIDE',
      ].includes(id)
    );
  });
  const journey = single(rows(root['journeys'], 'journeys'), 'id', JOURNEY);
  const requirements = rows(root['coverageRequirements'], 'coverageRequirements').filter((item) =>
    REQUIREMENTS.has(asString(item['requirementId'], WHERE, 'requirementId')),
  );
  const qaIds = new Set([
    'QA-REQ-006',
    ...Array.from(FORMS, (id) => 'QA-FORM-' + id),
    ...asStringArray(contract['qa'], WHERE, 'qa'),
    ...commands.map((command) => asString(command['qa'], WHERE, 'workflow.qa')),
  ]);
  const scenarios = rows(root['qaScenarios'], 'qaScenarios').filter((item) =>
    qaIds.has(asString(item['qaId'], WHERE, 'qaId')),
  );
  for (const [key, to, command] of CONTROLS) {
    const from = key.split('::')[0]!;
    const actions = asObject(single(forms, 'id', from)['actions'], WHERE, from);
    const action = single(rows(actions['ctaAvailabilityByAction'], from), 'actionKey', key);
    const label = asString(action['label'], WHERE, key);
    const authority = asObject(action['authoritativeSource'], WHERE, key);
    equal(authority['workflowCommandIds'], command === null ? [] : [command], key + '.authority');
    equal(action['targetFormId'], to, key + '.target');
    if (command !== CLAIM) equal(action['guard'], guards[key], key + '.guard');
    if (command !== null) {
      const available = single(
        rows(actions['workflowCommandAvailability'], from),
        'commandId',
        command,
      );
      const record = single(commands, 'commandId', command);
      equal(available['guard'], record['guards'], key + '.availability');
      equal(record['formIds'], [from], key + '.origin');
    }
    const edge = single(
      transitions.filter((t) => t['from'] === from),
      'trigger',
      label,
    );
    equal(
      edge,
      { from, to, trigger: label, kind: action['kind'], guard: action['guard'] },
      key + '.transition',
    );
  }
  // The emitted forms-by-id object is key-sorted. Normalize only this outer
  // index, keeping the order of every nested action, guard and transition.
  seal(
    [...FORMS].sort().map((id) => single(forms, 'id', id)),
    approved.forms,
    'forms',
  );
  seal(transitions, approved.transitions, 'transitions');
  seal(
    commands,
    '8ef985deb96837d64e5e57392a07e88a5b10ae25a4b579bbc86a9988e85e6005',
    'workflowCommands',
  );
  seal(journey, '2f502e05a36cd07efd6f2ed61e646450ca317c7b952a230e4d5c31801447ae4b', JOURNEY);
  seal(requirements, approved.coverage, 'coverageRequirements');
  seal(scenarios, approved.qa, 'qaScenarios');
}

/** The approved text also contains auxiliary rows outside the global contract, including
 * both transition tables and the recovery scenarios. Preserve their exact delivered bytes. */
export function assertAdr0099ImportOwnerMarkdown(
  md: string,
  expectedVersion: ImportOwnerVersion = '1.28',
): void {
  equal(
    createHash('sha256').update(md).digest('hex'),
    IMPORT_OWNER_SEALS[expectedVersion].markdown,
    'Atlas ' + expectedVersion + ' Markdown',
  );
}

export function assertImportOwnerRenderer(
  root: JsonObject,
  catalogue: JsonObject,
  primary: JsonObject,
  indexed: JsonObject,
): void {
  const forms = rows(root['forms'], 'forms');
  const transitions = rows(root['transitions'], 'transitions');
  for (const [actionKey, to] of CONTROLS) {
    const from = actionKey.split('::')[0]!;
    const actions = asObject(single(forms, 'id', from)['actions'], WHERE, from);
    const expected = single(rows(actions['ctaAvailabilityByAction'], from), 'actionKey', actionKey);
    const label = asString(expected['label'], WHERE, actionKey);
    const rendered = asObject(asObject(catalogue[from], WHERE, from)['actions'], WHERE, from);
    equal(
      single(rows(rendered['ctaAvailabilityByAction'], from), 'actionKey', actionKey),
      { actionKey, label },
      actionKey + '.renderer',
    );
    equal(
      asStringArray(primary[from], WHERE, from).filter((entry) => entry === label),
      [label],
      actionKey + '.primary',
    );
    const transition = single(
      transitions.filter((item) => item['from'] === from && item['to'] === to),
      'trigger',
      label,
    );
    equal(asObject(indexed[from], WHERE, from)[label], transition, actionKey + '.route');
  }
}
