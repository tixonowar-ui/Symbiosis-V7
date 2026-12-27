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

const WHERE = 'atlas ADR 0107';
const GLOBAL = 'replicaCustody';
const JOURNEY = 'J-REPLICA-CUSTODY';
const REQUIREMENT = 'REQ-092';
const ASSIGN = 'UI-CMD-REPLICA-ASSIGN';
const ACK = 'UI-CMD-REPLICA-CONTEXT-ACK';
const DECIDE = 'UI-CMD-REPLICA-DECIDE';
const LOCAL_ACK = 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK';
const COMMANDS = [ASSIGN, ACK, DECIDE];
const ROLES: Record<string, string[]> = {
  'CMP-008': ['gm'],
  'NET-003': ['player'],
  'NET-006': ['player'],
  'PLY-001': ['player'],
  'PLY-030': ['player', 'gm'],
  'NET-029': ['player'],
  'CMP-010': ['gm', 'system'],
  'NET-010': ['player', 'gm'],
};
const FORMS = Object.keys(ROLES);
const ROUTES: readonly (readonly [string, string, string?])[] = [
  ['CMP-008::CTA::010', 'CMP-008', ASSIGN],
  ['NET-003::CTA::007', 'PLY-030'],
  ['NET-006::CTA::006', 'PLY-030'],
  ['PLY-001::CTA::019', 'PLY-030'],
  ['PLY-030::CTA::009', 'NET-029', ACK],
  ['PLY-030::CTA::010', 'PLY-030'],
  ['PLY-030::CTA::011', 'PLY-030', ACK],
  ['NET-029::CTA::001', 'NET-029', DECIDE],
  ['NET-029::CTA::002', 'NET-029', DECIDE],
  ['NET-029::CTA::003', 'PLY-030'],
];
const EVENTS = [
  ['PLY-030', 'NET-003', 'Адресный возврат к подключению'],
  ['PLY-030', 'NET-006', 'Адресный возврат в лобби'],
  ['PLY-030', 'PLY-001', 'Адресный возврат к мирной сцене'],
  ['NET-029', 'PLY-030', 'REPLICA_CONTEXT_LOST'],
] as const;

function rows(row: JsonObject, key: string): JsonObject[] {
  return asArray(row[key], WHERE, key).map((value) => asObject(value, WHERE, key + '[]'));
}

function single(values: JsonObject[], key: string, id: string): JsonObject {
  const found = values.filter((row) => row[key] === id);
  if (found.length !== 1) fail(WHERE, 'expected exactly one ' + key + '=' + id);
  return found[0]!;
}

function equal(actual: unknown, expected: unknown, path: string): void {
  if (!isDeepStrictEqual(actual, expected))
    fail(WHERE, path + ' differs from the approved replica custody contract');
}

// Canonical witnesses from the approved B23 JSON. Keep the full wording even
// when a change leaves all cross-references and vocabulary mutually consistent.
function seal(value: JsonValue, digest: string, path: string): void {
  equal(jsonSha256(value), digest, path);
}

export function assertReplicaCustodyDeclaration(value: JsonValue | undefined): JsonObject {
  const declaration = asObject(value, WHERE, GLOBAL);
  for (const [field, terms] of Object.entries({
    scope: ['ADR 0107', 'Ровно один действующий мастер'],
    pair: ['Две разные установки', 'точные OPEN', 'Допущенный персонаж не обязателен'],
    absence: ['поколение хранилища', 'UNVERIFIED без записи копии'],
    assign: ['CMP-008 на безопасной границе', 'NET-029', 'Отказ не выдаёт копию'],
    curtain: ['REPLICA_CONTEXT', 'ACK завесы не означает решение о хранении'],
    returnPath: ['NET-006::CTA::002', 'ACTIVE', 'В REPLICA_WAIT возврат в игру исключён'],
    reconnect: ['ENTER', 'RETURN', 'Обе требуют собственного свежего ACK'],
    isolation: ['player', 'без игрового controller', 'DOM, a11y, клавиши и кэш'],
    delivery: ['до отправки', 'перечитать фактические данные', 'Без квитанции записи'],
    retry: ['без повторной выдачи', 'Иной адрес или содержимое с прежним ID отклонить'],
    sync: ['Только доказанный STALE_PREFIX', 'CONFIRMED', 'CMP-010 только для чтения'],
    interrupt: ['REPLICA_DIVERGENT', 'NET-010 только в REPLICA_WAIT', 'без CTA'],
    conflict: ['DIVERGENT', 'уже ожидающей команды', 'Не выбирать победителя'],
  })) {
    const path = GLOBAL + '.' + field;
    const rule = asString(declaration[field], WHERE, path);
    for (const term of terms) if (!rule.includes(term)) fail(WHERE, path + ' requires ' + term);
  }
  seal(declaration, '695dfc4d07d307629362be752247e769250c31dcd3b720d032e4e0a89b551bf7', GLOBAL);
  return declaration;
}

function actions(form: JsonObject): JsonObject {
  return asObject(form['actions'], WHERE, 'actions');
}

function authority(row: JsonObject): JsonObject {
  return asObject(row['authoritativeSource'], WHERE, 'authoritativeSource');
}

function isReplica(id: string): boolean {
  return id.startsWith('UI-CMD-REPLICA-');
}

function isCustodyOrLocalAck(id: string): boolean {
  return id === LOCAL_ACK || isReplica(id);
}

function checkCommands(root: JsonObject, forms: JsonObject[]): JsonObject[] {
  const registry = asObject(root['registryCoverage'], WHERE, 'registryCoverage');
  const commands = rows(registry, 'workflowCommands').filter(
    (row) =>
      isCustodyOrLocalAck(asString(row['commandId'], WHERE, 'commandId')) ||
      asStringArray(row['formIds'], WHERE, 'formIds').some((id) => FORMS.includes(id)),
  );
  for (const [command, owner] of [
    [LOCAL_ACK, 'PLY-030'],
    [ASSIGN, 'CMP-008'],
    [ACK, 'PLY-030'],
    [DECIDE, 'NET-029'],
  ] as const) {
    const row = single(commands, 'commandId', command);
    equal(row['formIds'], [owner], command + '.formIds');
    const form = single(forms, 'id', owner);
    const rule = single(rows(actions(form), 'workflowCommandAvailability'), 'commandId', command);
    equal(rule['guard'], row['guards'], command + '.guard');
    equal(authority(rule)['workflowCommandIds'], [command], command + '.authority');
  }
  // An unrelated form cannot acquire even a second reference to these commands.
  for (const form of forms) {
    const id = asString(form['id'], WHERE, 'form.id');
    if (FORMS.includes(id)) continue;
    const refs = asObject(form['references'], WHERE, id + '.references');
    const controls = actions(form);
    const available = rows(controls, 'workflowCommandAvailability');
    const sources = [
      asObject(controls['availabilityContract'], WHERE, id + '.availabilityContract'),
      ...available,
      ...rows(controls, 'ctaAvailabilityByAction'),
    ];
    for (const source of [refs, ...sources.map(authority)])
      if (asStringArray(source['workflowCommandIds'], WHERE, id).some(isCustodyOrLocalAck))
        fail(WHERE, id + ' cannot authorize replica commands');
    for (const rule of available)
      if (isCustodyOrLocalAck(asString(rule['commandId'], WHERE, id)))
        fail(WHERE, id + ' cannot offer replica commands');
  }
  seal(
    commands,
    'ebe13d79546b6e7ac3aec35b17c166c6100c9776aa7b186e968fc7ec17869b18',
    'workflowCommands',
  );
  return commands;
}

function checkGraph(root: JsonObject, forms: JsonObject[]): JsonObject[] {
  const edges = rows(root, 'transitions').filter(
    (edge) =>
      FORMS.includes(asString(edge['from'], WHERE, 'from')) ||
      FORMS.includes(asString(edge['to'], WHERE, 'to')),
  );
  function route(from: string, to: string, trigger: string, kind: string): JsonObject {
    const origin = single(forms, 'id', from);
    const target = single(forms, 'id', to);
    const path = from + ' → ' + to + ' ' + trigger;
    const edge = single(
      edges.filter((e) => e['from'] === from),
      'trigger',
      trigger,
    );
    const guard = asString(edge['guard'], WHERE, path + '.guard');
    equal(edge, { from, to, trigger, guard, kind }, path + '.transition');
    const outgoing = single(rows(origin, 'transitionsOut'), 'trigger', trigger);
    const incoming = rows(target, 'transitionsIn').filter((e) => e['from'] === from);
    equal(outgoing, { to, trigger, guard, kind }, path + '.out');
    equal(single(incoming, 'trigger', trigger), { from, trigger, guard, kind }, path + '.in');
    return edge;
  }
  for (const [key, to, command] of ROUTES) {
    const from = key.split('::')[0]!;
    const controls = actions(single(forms, 'id', from));
    const action = single(rows(controls, 'ctaAvailabilityByAction'), 'actionKey', key);
    const trigger = asString(action['label'], WHERE, key + '.label');
    const kind = command ? 'workflow-command' : 'normative';
    equal(action['kind'], kind, key + '.kind');
    equal(action['targetFormId'], to, key + '.target');
    equal(authority(action)['workflowCommandIds'], command ? [command] : [], key + '.commands');
    equal(authority(action)['operationIds'], [], key + '.operations');
    equal(action['guard'], route(from, to, trigger, kind)['guard'], key + '.guard');
  }
  // None of the three post-ACK returns or the connection loss is a user action.
  for (const [from, to, trigger] of EVENTS) route(from, to, trigger, 'system-event');
  seal(forms, '5dcb914f1f2e407b9d4de44bbceb44432a169a600f6c8dc8e0fdd214834ca026', 'forms');
  seal(edges, 'fe249f26be0c33157d738710068aa2e5e696a307f01abd4a50761fd6f759ead2', 'transitions');
  return edges;
}

function checkCoverage(root: JsonObject, forms: JsonObject[], commands: JsonObject[]): void {
  const journeys = rows(root, 'journeys');
  const journey = single(journeys, 'id', JOURNEY);
  equal(journey['roles'], ['gm', 'player'], JOURNEY + '.roles');
  equal(journey['formIds'], FORMS, JOURNEY + '.formIds');
  equal(journey['workflowCommandIds'], COMMANDS, JOURNEY + '.workflowCommandIds');
  for (const other of journeys) {
    if (other === journey) continue;
    if (asStringArray(other['workflowCommandIds'], WHERE, 'journey').some(isReplica))
      fail(WHERE, 'replica command outside ' + JOURNEY);
  }
  seal(journey, '74f9a979f31dacaf441138d71b022011172dbacb3bc687700a3b6c2d3604d8e9', JOURNEY);

  const requirements = rows(root, 'coverageRequirements');
  const custody = single(requirements, 'requirementId', REQUIREMENT);
  equal(custody['journeyIds'], [JOURNEY], REQUIREMENT + '.journeyIds');
  equal(custody['workflowCommandIds'], COMMANDS, REQUIREMENT + '.workflowCommandIds');
  const related = requirements.filter((row) => {
    const id = asString(row['requirementId'], WHERE, 'requirementId');
    if (row !== custody && asStringArray(row['workflowCommandIds'], WHERE, id).some(isReplica))
      fail(WHERE, 'replica command outside ' + REQUIREMENT);
    let touchesForm = false;
    for (const step of rows(row, 'actionSteps')) {
      const formId = asString(step['formId'], WHERE, id + '.formId');
      const path = id + '.' + formId;
      // The visible dictionary is shared by every requirement for a form.
      // Execution authority belongs only to the owner's step in REQ-092.
      const granted = asStringArray(step['workflowCommandIds'], WHERE, path);
      if (row === custody) {
        const expected = commands
          .filter((command) => asStringArray(command['formIds'], WHERE, path).includes(formId))
          .map((command) => asString(command['commandId'], WHERE, path))
          .filter(isReplica);
        equal(granted, expected, path + '.workflowCommandIds');
        equal(step['executableOperationIds'], [], path + '.executableOperationIds');
      } else if (granted.some(isReplica)) fail(WHERE, path + ' cannot execute replica commands');
      if (!FORMS.includes(formId)) continue;
      touchesForm = true;
      const form = single(forms, 'id', formId);
      equal(step['primaryActions'], actions(form)['visible'], path + '.primaryActions');
    }
    return touchesForm;
  });
  seal(
    related,
    'f76774266304e15de12412dc0bb7c44b8721df4d4fcd293f1ddef19f1b1fd778',
    'coverageRequirements',
  );

  const qa = new Set([
    ...forms.flatMap((form) => asStringArray(form['qaScenarioIds'], WHERE, 'qaScenarioIds')),
    ...related.map((row) => 'QA-' + asString(row['requirementId'], WHERE, 'requirementId')),
    ...commands.map((command) => asString(command['qa'], WHERE, 'qa')),
  ]);
  const scenarios = rows(root, 'qaScenarios').filter((row) => {
    const id = asString(row['qaId'], WHERE, 'qaId');
    return (
      qa.has(id) || id.startsWith('QA-REPLICA-') || id.startsWith('QA-WORKFLOW-UI-CMD-REPLICA-')
    );
  });
  for (const id of qa) single(scenarios, 'qaId', id);
  seal(
    scenarios,
    '3231f3bb4241c54d243576d7cae00d5087fc1f20d0256e8212782e1a09a9ca57',
    'qaScenarios',
  );
}

function checkContract(root: JsonObject) {
  equal(root['atlasVersion'], '1.28', 'atlasVersion');
  seal(
    rows(root, 'roles'),
    '1ccaadbe96dfd4c63a40215b95de41c5b23c142be8da79a122789a6eea28950d',
    'roles',
  );
  const globals = asObject(root['globalContracts'], WHERE, 'globalContracts');
  assertReplicaCustodyDeclaration(globals[GLOBAL]);
  const source = rows(root, 'forms');
  // The generated forms-by-id keys are sorted. Journey order is normative.
  const forms = FORMS.map((id) => single(source, 'id', id));
  for (const form of forms) {
    const id = asString(form['id'], WHERE, 'form.id');
    equal(form['roles'], ROLES[id], id + '.roles');
    const controls = rows(actions(form), 'ctaAvailabilityByAction');
    equal(
      actions(form)['visible'],
      controls.map((row) => row['label']),
      id + '.visible',
    );
    if (id === 'CMP-010') {
      equal(
        controls.map((row) => row['actionKey']),
        [
          'CMP-010::CTA::001',
          'CMP-010::CTA::002',
          'CMP-010::CTA::003',
          'CMP-010::CTA::004',
          'CMP-010::CTA::005',
        ],
        id + '.readOnly',
      );
      for (const action of controls)
        equal(authority(action)['workflowCommandIds'], [], id + '.commands');
    }
  }
  const commands = checkCommands(root, source);
  const edges = checkGraph(root, forms);
  checkCoverage(root, forms, commands);
  return { forms, edges };
}

export function assertReplicaCustodyAtlasContract(root: JsonObject): void {
  checkContract(root);
}

export function assertReplicaCustodyMarkdown(input: string): void {
  // The B23 human-readable delivery includes the local transition tables,
  // command and QA rows as well as the declaration and journey.
  equal(
    createHash('sha256').update(input).digest('hex'),
    '69c639ec8c4929d5167eca23dad9ed0cb3e965b7afedf59aae9bc8b5f35b8c94',
    'Atlas 1.28 Markdown',
  );
}

export function assertGeneratedReplicaCustody(
  root: JsonObject,
  catalogue: JsonObject,
  primary: JsonObject,
  indexed: JsonObject,
): void {
  const { forms, edges } = checkContract(root);
  for (const form of forms) {
    const id = asString(form['id'], WHERE, 'form.id');
    const labels = asStringArray(actions(form)['visible'], WHERE, id + '.visible');
    const visible = rows(actions(form), 'ctaAvailabilityByAction').map((action) => ({
      actionKey: action['actionKey'],
      label: action['label'],
    }));
    const fields = [
      'id',
      'type',
      'title',
      'route',
      'roles',
      'domain',
      'contexts',
      'states',
      'requiredFields',
      'qaScenarioIds',
      'components',
    ];
    equal(
      catalogue[id],
      {
        ...Object.fromEntries(fields.map((field) => [field, form[field]])),
        actions: { ctaAvailabilityByAction: visible },
      },
      id + '.renderer',
    );
    equal(primary[id], labels, id + '.primary');
    const routes: JsonObject = {};
    for (const edge of edges) {
      if (edge['from'] !== id) continue;
      const label = asString(edge['trigger'], WHERE, id + '.trigger');
      if (!labels.includes(label)) continue;
      if (Object.hasOwn(routes, label)) fail(WHERE, id + ' ambiguous trigger ' + label);
      routes[label] = edge;
    }
    equal(indexed[id], routes, id + '.routes');
  }
}
