import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedAtlasContractSnapshot } from '../validate/atlas-contract-snapshot.js';
import { asObject, type JsonObject, type JsonValue } from './lib/json.js';
import { ARTIFACT, SPEC_DIR } from './lib/paths.js';
import {
  assertCheckpointAuditAtlasContract,
  assertCheckpointAuditDeclaration,
  assertCheckpointAuditMarkdown,
  assertCheckpointAuditRenderer,
} from './checkpoint-audit-atlas-contract.js';

const source = JSON.parse(readFileSync(ARTIFACT.atlasJson, 'utf8')) as JsonObject;
const markdown = readFileSync(ARTIFACT.atlasMd, 'utf8');
const read = (name: string) =>
  JSON.parse(readFileSync(join(SPEC_DIR, 'atlas', name + '.json'), 'utf8')) as JsonValue;
const object = (value: JsonValue | undefined) => asObject(value, 'ADR 0105 test', 'object');
const catalogue = object(read('renderer/forms-by-id'));
const primary = object(read('renderer/primary-actions-by-form-id'));
const routes = object(read('renderer/transitions-by-form-and-trigger'));

function change(
  value: JsonValue | undefined,
  field: string,
  id: string,
  mutate: (row: JsonObject) => void,
): JsonObject[] {
  let matches = 0;
  const result = (value as JsonObject[]).map((row) => {
    if (row[field] !== id) return row;
    matches++;
    const copy = structuredClone(row);
    mutate(copy);
    return copy;
  });
  expect(matches).toBe(1);
  return result;
}

describe('ADR 0105 checkpoint, replica and historical audit contract', () => {
  it('checks both deliveries and the independently emitted views without borrowing missing evidence from source', () => {
    assertCheckpointAuditAtlasContract(source);
    assertCheckpointAuditMarkdown(markdown);
    const meta = object(read('meta'));
    const output = {
      atlasVersion: meta['atlasVersion'],
      counts: meta['counts'],
      forms: Object.values(read('forms-by-id') as Record<string, JsonObject>),
      transitions: read('transitions'),
      journeys: read('journeys'),
      coverageRequirements: read('requirements'),
      workflowCommands: read('workflow-commands'),
      qaScenarios: read('qa-scenarios'),
      globalContracts: read('global-contracts'),
    };
    const generated = generatedAtlasContractSnapshot(source, output);
    assertCheckpointAuditAtlasContract(generated);
    assertCheckpointAuditRenderer(generated, catalogue, primary, routes);
    const globals = change(output.globalContracts, 'contractId', 'checkpointAudit', (row) => {
      object(row['value'])['acceptedReceiptFrontier'] = 'latest receipt for this campaign';
    });
    const forged = generatedAtlasContractSnapshot(source, { ...output, globalContracts: globals });
    expect(() => assertCheckpointAuditAtlasContract(forged)).toThrow(/checkpointAudit/u);
  });

  it.each([
    'scope',
    'creation',
    'identity',
    'acceptedReceiptFrontier',
    'completeness',
    'time',
    'replica',
    'wait',
    'access',
    'history',
    'fields',
    'detail',
    'return',
    'privacy',
    'compatibility',
    'qa',
  ])('requires the approved %s rule', (field) => {
    const declaration = object(object(source['globalContracts'])['checkpointAudit']);
    expect(() =>
      assertCheckpointAuditDeclaration({ ...declaration, [field]: 'unrestricted' }),
    ).toThrow(/checkpointAudit/u);
  });

  it.each([
    ['CMP-008', 'guardStates'],
    ['CMP-010', 'requiredFields'],
    ['NET-010', 'guardStates'],
    ['CMP-011', 'requiredFields'],
    ['GM-026', 'guardStates'],
    ['GM-026', 'states'],
    ['CMP-012', 'entryConditions'],
  ])('rejects stale %s.%s even if the primary dictionary is unchanged', (id, field) => {
    const forms = change(source['forms'], 'id', id, (form) => {
      form[field] = [];
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(/forms/u);
  });

  it.each([
    'completeness, verified version and checkpoint hashes where proven',
    'verified replica hashes and freshness only where proven',
  ])('refuses to infer %s from a connected device', (requirement) => {
    const forms = change(source['forms'], 'id', 'CMP-010', (form) => {
      form['requiredFields'] = (form['requiredFields'] as string[]).map((field) =>
        field.replace(requirement, 'device connected'),
      );
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(/forms/u);
  });

  it.each(['CMP-010|CMP-012', 'CMP-008|CMP-010|CMP-012|NET-024'])(
    'rejects a historical origin list of %s even with the original navigation controls',
    (origins) => {
      const forms = change(source['forms'], 'id', 'CMP-011', (form) => {
        form['requiredFields'] = (form['requiredFields'] as string[]).map((field) =>
          field.replace('originFormId=CMP-008|CMP-010|CMP-012', 'originFormId=' + origins),
        );
      });
      expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(
        /CMP-011\.originFormId/u,
      );
    },
  );

  it.each([
    ['CMP-008', 'CMP-008::CTA::003', 'verified current prefix'],
    ['CMP-008', 'CMP-008::CTA::003', 'outside REPLICA_WAIT and NET-024'],
    ['CMP-011', 'CMP-011::CTA::001', 'current signed CMP-008 parent'],
  ])('requires %s control %s to retain %s', (id, key, condition) => {
    const forms = change(source['forms'], 'id', id, (form) => {
      const actions = object(form['actions']);
      actions['ctaAvailabilityByAction'] = change(
        actions['ctaAvailabilityByAction'],
        'actionKey',
        key,
        (action) => {
          action['guard'] = (action['guard'] as string).replace(condition, 'any context');
        },
      );
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(
      key + '.guard requires ' + condition,
    );
  });

  it('distinguishes the settings audit from the other OPERATE subflows', () => {
    const forms = change(source['forms'], 'id', 'CMP-008', (form) => {
      form['transitionsOut'] = change(form['transitionsOut'], 'to', 'CMP-011', (edge) => {
        edge['guard'] = 'allow any campaign version';
      });
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(
      /CMP-008::CTA::003\.out/u,
    );
    const original = object(routes['CMP-008']);
    const promoted = { ...original, 'Открыть «Журнал мастерских операций»': { to: 'CMP-011' } };
    expect(() =>
      assertCheckpointAuditRenderer(source, catalogue, primary, { ...routes, 'CMP-008': promoted }),
    ).toThrow(/CMP-008\.routes/u);
  });

  it.each(['REQ-008', 'REQ-056', 'REQ-069', 'REQ-070'])(
    'does not execute the static operation reference on return to settings in %s',
    (requirementId) => {
      const coverageRequirements = change(
        source['coverageRequirements'],
        'requirementId',
        requirementId,
        (row) => {
          row['actionSteps'] = change(row['actionSteps'], 'formId', 'CMP-011', (step) => {
            step['executableOperationIds'] = ['SET_GM_FORMAL_STATE'];
          });
        },
      );
      expect(() => assertCheckpointAuditAtlasContract({ ...source, coverageRequirements })).toThrow(
        /CMP-011\.executableOperationIds/u,
      );
    },
  );

  it('distinguishes evidence from live fields and keeps completion separate from the decision', () => {
    const form = object(catalogue['GM-026']);
    const fields = form['requiredFields'] as string[];
    expect(
      fields.some(
        (field) => field.includes('VERIFIED_HISTORY') && field.includes('status=COMMITTED'),
      ),
    ).toBe(true);
    expect(fields.some((field) => field.includes('RECORDED|ABSENT|NOT_APPLICABLE'))).toBe(true);
    const contract = object(object(source['globalContracts'])['checkpointAudit']);
    expect(() => assertCheckpointAuditDeclaration({ ...contract, allowRollback: true })).toThrow(
      /checkpointAudit/u,
    );
  });

  it('refuses a history shortcut even if both local copies and the graph were edited together', () => {
    const key = 'CMP-012::CTA::004';
    const weaken = (row: JsonObject) => {
      row['guard'] = 'archive ID supplied by caller';
    };
    const label = 'Открыть журнал выбранного архива';
    const origin = change(source['forms'], 'id', 'CMP-012', (form) => {
      const actions = object(form['actions']);
      actions['ctaAvailabilityByAction'] = change(
        actions['ctaAvailabilityByAction'],
        'actionKey',
        key,
        weaken,
      );
      form['transitionsOut'] = change(form['transitionsOut'], 'trigger', label, weaken);
    });
    const forms = change(origin, 'id', 'CMP-011', (form) => {
      form['transitionsIn'] = change(form['transitionsIn'], 'trigger', label, weaken);
    });
    const transitions = change(source['transitions'], 'trigger', label, weaken);
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms, transitions })).toThrow(
      /forms/u,
    );
  });

  it('rejects command authority on a version read and a new path from wait into play', () => {
    const key = 'CMP-010::CTA::005';
    const forms = change(source['forms'], 'id', 'CMP-010', (form) => {
      const actions = object(form['actions']);
      actions['ctaAvailabilityByAction'] = change(
        actions['ctaAvailabilityByAction'],
        'actionKey',
        key,
        (row) => {
          object(row['authoritativeSource'])['workflowCommandIds'] = ['UI-CMD-CAMPAIGN-FINISH'];
        },
      );
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, forms })).toThrow(
      /CMP-010::CTA::005.workflowCommandIds/u,
    );
    const transitions = [
      ...(source['transitions'] as JsonObject[]),
      {
        from: 'NET-010',
        to: 'NET-013',
        kind: 'system-event',
        trigger: 'Resume on conflict',
        guard: 'REPLICA_WAIT',
      },
    ];
    expect(() => assertCheckpointAuditAtlasContract({ ...source, transitions })).toThrow(
      /transitions/u,
    );
  });

  it('rejects stale journeys, audit requirements, QA outcomes and the text delivery', () => {
    const journeys = change(source['journeys'], 'id', 'J-RECONNECT', (row) => {
      row['alternatives'] = ['resume from any replica'];
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, journeys })).toThrow(/journeys/u);
    const coverageRequirements = change(
      source['coverageRequirements'],
      'requirementId',
      'REQ-056',
      (row) => {
        object(row['expectedStateDeltas'])['audit'] = 'record only if available';
      },
    );
    expect(() => assertCheckpointAuditAtlasContract({ ...source, coverageRequirements })).toThrow(
      /coverageRequirements/u,
    );
    const qaScenarios = change(source['qaScenarios'], 'qaId', 'QA-AUDIT-LIVE', (row) => {
      row['expected'] = 'allow unbound live receipts';
    });
    expect(() => assertCheckpointAuditAtlasContract({ ...source, qaScenarios })).toThrow(
      /qaScenarios/u,
    );
    expect(() =>
      assertCheckpointAuditMarkdown(markdown.replace('### checkpointAudit', '### other')),
    ).toThrow(/Markdown/u);
  });

  it('rejects a stale projection, an omitted control, a forged normative route and a promoted return', () => {
    const id = 'GM-026';
    const renderer = { ...catalogue, [id]: { ...object(catalogue[id]), requiredFields: [] } };
    expect(() => assertCheckpointAuditRenderer(source, renderer, primary, routes)).toThrow(
      /renderer/u,
    );
    expect(() =>
      assertCheckpointAuditRenderer(source, catalogue, { ...primary, 'CMP-011': [] }, routes),
    ).toThrow(/primary/u);
    const original = object(routes[id]);
    const rerouted = { ...original, 'Открыть append-only аудит': { to: 'GM-003' } };
    const promoted = { ...original, 'Вернуться к «Журнал мастерских операций»': { to: 'CMP-011' } };
    for (const replacement of [rerouted, promoted])
      expect(() =>
        assertCheckpointAuditRenderer(source, catalogue, primary, { ...routes, [id]: replacement }),
      ).toThrow(/routes/u);
  });
});
