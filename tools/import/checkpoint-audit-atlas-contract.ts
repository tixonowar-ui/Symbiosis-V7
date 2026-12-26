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

const WHERE = 'atlas ADR 0105';
const GLOBAL = 'checkpointAudit';
const FORMS = ['CMP-008', 'CMP-010', 'CMP-011', 'CMP-012', 'GM-026', 'NET-010'];
const JOURNEYS = ['J-CHECKPOINT-CONFLICT-AUDIT', 'J-RECONNECT'];
const REQUIREMENTS = ['REQ-008', 'REQ-031', 'REQ-056'];
const QA = [
  'QA-CHECKPOINT-TIME',
  'QA-CHECKPOINT-PREFIX',
  'QA-CHECKPOINT-REPLICA',
  'QA-CHECKPOINT-FREEZE',
  'QA-AUDIT-EMPTY',
  'QA-AUDIT-DETAIL',
  'QA-AUDIT-LIVE',
  'QA-AUDIT-ARCHIVE',
];

// Journey and subflow edges use a symbolic trigger. A renderer lookup by their
// label must not promote them to additional normative routes.
const ROUTES: readonly (readonly [string, string, string, string?])[] = [
  ['CMP-008::CTA::003', 'CMP-011', 'subflow', 'J-CAMPAIGN-LIFECYCLE::OPERATE::open'],
  ['CMP-011::CTA::001', 'CMP-008', 'subflow-return', 'J-CAMPAIGN-LIFECYCLE::OPERATE::return'],
  ['CMP-010::CTA::003', 'CMP-011', 'journey', 'J-CHECKPOINT-CONFLICT-AUDIT::AUDIT'],
  ['CMP-011::CTA::002', 'GM-026', 'subflow', 'J-CHECKPOINT-CONFLICT-AUDIT::AUDIT::open'],
  ['GM-026::CTA::005', 'CMP-011', 'normative'],
  ['NET-010::CTA::001', 'CMP-010', 'normative'],
  ['CMP-010::CTA::005', 'CMP-010', 'read-only-command'],
  ['CMP-011::CTA::004', 'CMP-010', 'normative'],
  ['CMP-011::CTA::005', 'CMP-012', 'normative'],
  ['CMP-012::CTA::004', 'CMP-011', 'normative'],
];

function rows(value: JsonValue | undefined, field: string): JsonObject[] {
  return asArray(value, WHERE, field).map((v) => asObject(v, WHERE, field + '[]'));
}

function single(values: JsonObject[], field: string, id: string): JsonObject {
  const found = values.filter((row) => row[field] === id);
  if (found.length !== 1) fail(WHERE, 'expected exactly one ' + field + '=' + id);
  return found[0]!;
}

function equal(actual: unknown, approved: unknown, path: string): void {
  if (!isDeepStrictEqual(actual, approved))
    fail(WHERE, path + ' differs from the approved checkpoint and audit contract');
}

function seal(value: JsonValue, digest: string, path: string): void {
  equal(jsonSha256(value), digest, path);
}

export function assertCheckpointAuditDeclaration(value: JsonValue | undefined): JsonObject {
  const contract = asObject(value, WHERE, GLOBAL);
  // Pin the closed vocabularies before sealing the prose. Missing evidence is
  // distinct from a field outside the family, and neither can authorize resume.
  for (const [field, terms] of Object.entries({
    time: ['UNSET', 'INITIAL_TIME', 'STARTED'],
    replica: ['CONFIRMED', 'STALE_PREFIX', 'UNVERIFIED', 'DIVERGENT'],
    wait: ['REPLICA_WAIT'],
    access: ['CMP-008', 'GM_AUTHORIZED', 'FROZEN_RECOVERY_READ_ONLY'],
    history: ['VERIFIED_HISTORY', 'acceptedReceiptFrontier'],
    fields: ['RECORDED', 'ABSENT', 'NOT_APPLICABLE'],
    detail: ['pending request/command context', 'GM_DIRECT'],
    return: ['GM-026::CTA::005', 'CMP-011::CTA::001'],
  })) {
    const path = GLOBAL + '.' + field;
    const rule = asString(contract[field], WHERE, path);
    for (const term of terms) if (!rule.includes(term)) fail(WHERE, path + ' requires ' + term);
  }
  equal(contract['qa'], QA.join(', '), GLOBAL + '.qa');
  seal(contract, '5029a8a8dee16258d3591928d49694ebe1a61d47390b35861bcfb6aad34d7deb', GLOBAL);
  return contract;
}

function controls(form: JsonObject): JsonObject[] {
  return rows(
    asObject(form['actions'], WHERE, 'actions')['ctaAvailabilityByAction'],
    'ctaAvailabilityByAction',
  );
}

function auditGraph(root: JsonObject) {
  const source = rows(root['forms'], 'forms');
  const forms = FORMS.map((id) => single(source, 'id', id));
  const history = single(forms, 'id', 'CMP-011');
  const fields = asStringArray(history['requiredFields'], WHERE, 'forms.CMP-011.requiredFields');
  equal(
    fields.filter((field) => field.includes('originFormId')).map((field) => field.split(',')[0]),
    ['VERIFIED_HISTORY only: signed originFormId=CMP-008|CMP-010|CMP-012'],
    'forms.CMP-011.originFormId',
  );
  const edges = rows(root['transitions'], 'transitions').filter(
    (row) =>
      FORMS.includes(asString(row['from'], WHERE, 'from')) ||
      FORMS.includes(asString(row['to'], WHERE, 'to')),
  );
  for (const [actionKey, to, kind, symbolic] of ROUTES) {
    const from = actionKey.split('::')[0]!;
    const origin = single(forms, 'id', from);
    const target = single(forms, 'id', to);
    const action = single(controls(origin), 'actionKey', actionKey);
    const trigger = symbolic ?? asString(action['label'], WHERE, actionKey);
    const guard = asString(action['guard'], WHERE, actionKey);
    equal(action['targetFormId'], to, actionKey + '.target');
    equal(action['kind'], kind, actionKey + '.kind');
    const authority = asObject(action['authoritativeSource'], WHERE, actionKey);
    equal(authority['workflowCommandIds'], [], actionKey + '.workflowCommandIds');
    const fromSettings = actionKey === 'CMP-008::CTA::003';
    if (fromSettings || actionKey === 'CMP-011::CTA::001') {
      const scope = fromSettings
        ? ['signed origin CMP-008', 'verified current prefix', 'outside REPLICA_WAIT and NET-024']
        : [
            '(safe boundary or completed child context)',
            'current signed CMP-008 parent',
            'same settings context',
          ];
      for (const term of ['VERIFIED_HISTORY', 'current confirmed sole GM', 'Read only', ...scope])
        if (!guard.includes(term)) fail(WHERE, actionKey + '.guard requires ' + term);
    }
    if (fromSettings || (!symbolic && from.startsWith('CMP-')))
      equal(authority['operationIds'], [], actionKey + '.operationIds');
    // OPERATE::open is shared by the seats, checkpoint and audit subflows.
    // Other routes still require a unique trigger at the origin.
    const outgoing = (candidates: JsonObject[]) =>
      single(
        fromSettings ? candidates.filter((e) => e['to'] === to) : candidates,
        'trigger',
        trigger,
      );
    const edge = outgoing(edges.filter((e) => e['from'] === from));
    equal(edge, { from, to, trigger, kind, guard }, actionKey + '.transition');
    equal(
      outgoing(rows(origin['transitionsOut'], from)),
      { to, trigger, kind, guard },
      actionKey + '.out',
    );
    equal(
      single(
        rows(target['transitionsIn'], to).filter((e) => e['from'] === from),
        'trigger',
        trigger,
      ),
      { from, trigger, kind, guard },
      actionKey + '.in',
    );
  }
  // The generated forms-by-id object is key sorted. Preserve the order of every
  // nested array, including per-action guards and the two local route mirrors.
  seal(forms, '558d09566efa05b426812ee22b9bd88c97e4571ea636eaa0dcff0323c2196e49', 'forms');
  seal(edges, '05205421f62a0db4c6e5702c3d068e1617e3298831c0a47fe33d90ea28e0f4fe', 'transitions');
  return { forms, edges };
}

export function assertCheckpointAuditAtlasContract(root: JsonObject): void {
  equal(root['atlasVersion'], '1.27', 'atlasVersion');
  assertCheckpointAuditDeclaration(
    asObject(root['globalContracts'], WHERE, 'globalContracts')[GLOBAL],
  );
  const { forms } = auditGraph(root);
  const journeys = rows(root['journeys'], 'journeys').filter((row) =>
    JOURNEYS.includes(asString(row['id'], WHERE, 'id')),
  );
  const allRequirements = rows(root['coverageRequirements'], 'coverageRequirements');
  const requirements = allRequirements.filter((row) =>
    REQUIREMENTS.includes(asString(row['requirementId'], WHERE, 'requirementId')),
  );
  // REQ-069 and REQ-070 also reference the history screen. A second occurrence
  // must not give an otherwise read-only action a command or operation.
  const steps = allRequirements.flatMap((row) => rows(row['actionSteps'], 'actionSteps'));
  for (const form of forms) {
    const id = asString(form['id'], WHERE, 'form.id');
    const actions = asObject(form['actions'], WHERE, id);
    const matches = steps.filter((step) => step['formId'] === id);
    if (!matches.length) fail(WHERE, 'missing primary actions for ' + id);
    for (const step of matches) {
      equal(step['primaryActions'], actions['visible'], id + '.primaryActions');
      // The return to settings references SET_GM_FORMAL_STATE in the catalogue.
      // This metadata grants no execution rights to the history step.
      if (id === 'CMP-011') {
        equal(step['executableOperationIds'], [], id + '.executableOperationIds');
        equal(step['workflowCommandIds'], [], id + '.workflowCommandIds');
      }
    }
  }
  const qaIds = new Set([
    ...QA,
    ...REQUIREMENTS.map((id) => 'QA-' + id),
    ...forms.flatMap((form) => asStringArray(form['qaScenarioIds'], WHERE, 'qaScenarioIds')),
  ]);
  const scenarios = rows(root['qaScenarios'], 'qaScenarios').filter((row) =>
    qaIds.has(asString(row['qaId'], WHERE, 'qaId')),
  );
  for (const id of qaIds) single(scenarios, 'qaId', id);
  seal(journeys, '71b600dbc3e842c8606cd014a890abff9d6d742480df273ed949d60644066073', 'journeys');
  seal(
    requirements,
    '42837aa972903cba25895deea1a5bd28ea9eeb9307b9a05c8e36dc34d68cee3d',
    'coverageRequirements',
  );
  seal(
    scenarios,
    '36a67ad742a46b103dc2419671943e21728cb93fa3d03b1fd3fd9cc910c99edc',
    'qaScenarios',
  );
}

export function assertCheckpointAuditMarkdown(md: string): void {
  // The human-readable contract extends into both transition tables, the forms,
  // requirements and QA. A declaration-only check would miss stale examples.
  equal(
    createHash('sha256').update(md).digest('hex'),
    '6c936b85667265c1a403b7577da4b63cf51551c731c969adc42fab87093a0df1',
    'Atlas 1.27 Markdown',
  );
}

export function assertCheckpointAuditRenderer(
  root: JsonObject,
  catalogue: JsonObject,
  primary: JsonObject,
  indexed: JsonObject,
): void {
  const { forms, edges } = auditGraph(root);
  for (const form of forms) {
    const id = asString(form['id'], WHERE, 'form.id');
    const actions = asObject(form['actions'], WHERE, id);
    const labels = asStringArray(actions['visible'], WHERE, id + '.visible');
    const projection: JsonObject = {};
    for (const field of [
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
    ])
      projection[field] = form[field];
    equal(
      catalogue[id],
      {
        ...projection,
        actions: {
          ctaAvailabilityByAction: controls(form).map((row) => ({
            actionKey: row['actionKey'],
            label: row['label'],
          })),
        },
      },
      id + '.renderer',
    );
    equal(primary[id], labels, id + '.primary');
    const byTrigger: JsonObject = {};
    for (const edge of edges) {
      if (edge['from'] !== id) continue;
      const trigger = asString(edge['trigger'], WHERE, id + '.trigger');
      if (!labels.includes(trigger)) continue;
      if (Object.hasOwn(byTrigger, trigger)) fail(WHERE, id + ' ambiguous trigger ' + trigger);
      byTrigger[trigger] = edge;
    }
    equal(indexed[id], byTrigger, id + '.routes');
  }
}
