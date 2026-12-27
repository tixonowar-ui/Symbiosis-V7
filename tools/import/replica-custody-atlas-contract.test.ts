import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedAtlasContractSnapshot } from '../validate/atlas-contract-snapshot.js';
import { asObject, type JsonObject, type JsonValue } from './lib/json.js';
import { ARTIFACT, SPEC_DIR } from './lib/paths.js';
import {
  assertGeneratedReplicaCustody,
  assertReplicaCustodyAtlasContract,
  assertReplicaCustodyDeclaration,
  assertReplicaCustodyMarkdown,
} from './replica-custody-atlas-contract.js';

const source = JSON.parse(readFileSync(ARTIFACT.atlasJson, 'utf8')) as JsonObject;
const markdown = readFileSync(ARTIFACT.atlasMd, 'utf8');
const object = (value: JsonValue | undefined) => asObject(value, 'ADR 0107 test', 'object');
const declaration = object(object(source['globalContracts'])['replicaCustody']);
const registry = object(source['registryCoverage']);
const assign = 'UI-CMD-REPLICA-ASSIGN';
const ack = 'UI-CMD-REPLICA-CONTEXT-ACK';
const decide = 'UI-CMD-REPLICA-DECIDE';
const localAck = 'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK';

// Clone only the edited row; the full Atlas and all other fixtures stay shared.
function change(
  value: JsonValue | undefined,
  field: string,
  id: string,
  edit: (copy: JsonObject) => void,
): JsonObject[] {
  let matches = 0;
  const result = (value as JsonObject[]).map((row) => {
    if (row[field] !== id) return row;
    matches++;
    const copy = structuredClone(row);
    edit(copy);
    return copy;
  });
  expect(matches).toBe(1);
  return result;
}

function control(form: JsonObject, key: string): JsonObject {
  const values = object(form['actions'])['ctaAvailabilityByAction'] as JsonObject[];
  return object(values.find((row) => row['actionKey'] === key));
}

describe('ADR 0107 replica custody source', () => {
  it('checks both deliveries and the emitted data with sorted form keys', () => {
    assertReplicaCustodyAtlasContract(source);
    assertReplicaCustodyMarkdown(markdown);
    const read = (name: string) =>
      JSON.parse(readFileSync(join(SPEC_DIR, 'atlas', name + '.json'), 'utf8')) as JsonValue;
    const meta = object(read('meta'));
    const output = {
      atlasVersion: meta['atlasVersion'],
      counts: meta['counts'],
      roles: meta['roles'],
      forms: Object.values(object(read('forms-by-id'))).map(object),
      transitions: read('transitions'),
      journeys: read('journeys'),
      coverageRequirements: read('requirements'),
      workflowCommands: read('workflow-commands'),
      qaScenarios: read('qa-scenarios'),
      globalContracts: read('global-contracts'),
    };
    const generated = generatedAtlasContractSnapshot(source, output);
    const catalogue = object(read('renderer/forms-by-id'));
    const primary = object(read('renderer/primary-actions-by-form-id'));
    const routes = object(read('renderer/transitions-by-form-and-trigger'));
    assertGeneratedReplicaCustody(generated, catalogue, primary, routes);

    const globals = change(output.globalContracts, 'contractId', 'replicaCustody', (row) => {
      object(row['value'])['absence'] = 'Empty storage permits first delivery';
    });
    const stale = generatedAtlasContractSnapshot(source, { ...output, globalContracts: globals });
    expect(() => assertGeneratedReplicaCustody(stale, catalogue, primary, routes)).toThrow(
      /replicaCustody\.absence/u,
    );
    const roles = change(output.roles, 'id', 'system', (role) => {
      role['authority'] = 'interactive receiver';
    });
    const interactive = generatedAtlasContractSnapshot(source, { ...output, roles });
    expect(() => assertGeneratedReplicaCustody(interactive, catalogue, primary, routes)).toThrow(
      /roles/u,
    );
    const renderer = {
      ...catalogue,
      'NET-029': { ...object(catalogue['NET-029']), requiredFields: ['campaignId'] },
    };
    expect(() => assertGeneratedReplicaCustody(generated, renderer, primary, routes)).toThrow(
      /NET-029\.renderer/u,
    );
    const shortened = { ...primary, 'NET-029': ['Согласиться на хранение'] };
    expect(() => assertGeneratedReplicaCustody(generated, catalogue, shortened, routes)).toThrow(
      /NET-029\.primary/u,
    );
    const promoted = {
      ...routes,
      'PLY-030': {
        ...object(routes['PLY-030']),
        'Адресный возврат к мирной сцене': { to: 'PLY-001' },
      },
    };
    expect(() => assertGeneratedReplicaCustody(generated, catalogue, primary, promoted)).toThrow(
      /PLY-030\.routes/u,
    );
  });

  it.each([
    'scope',
    'pair',
    'absence',
    'assign',
    'curtain',
    'returnPath',
    'reconnect',
    'isolation',
    'delivery',
    'retry',
    'sync',
    'interrupt',
    'conflict',
  ])('pins the full %s rule even when the approved terms remain present', (field) => {
    const changed = {
      ...declaration,
      [field]: (declaration[field] as string) + ' or skip this check',
    };
    expect(() => assertReplicaCustodyDeclaration(changed)).toThrow(/replicaCustody/u);
  });

  it('rejects a fourth role, a missing declaration and an extra delivery exception', () => {
    const roles = [...(source['roles'] as JsonObject[]), { id: 'replica' }];
    expect(() => assertReplicaCustodyAtlasContract({ ...source, roles })).toThrow(/roles/u);
    expect(() => assertReplicaCustodyDeclaration(undefined)).toThrow(/replicaCustody/u);
    expect(() => assertReplicaCustodyDeclaration({ ...declaration, allowNewPair: true })).toThrow(
      /replicaCustody/u,
    );
  });

  it.each([
    ['CMP-008', 'player'],
    ['PLY-030', 'system'],
    ['NET-029', 'gm'],
  ])('keeps %s closed to an alternate %s role', (formId, role) => {
    const forms = change(source['forms'], 'id', formId, (form) => {
      form['roles'] = [role];
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms })).toThrow(
      formId + '.roles',
    );
  });

  it.each([
    [assign, 'CMP-010'],
    [ack, 'PLY-029'],
    [decide, 'NET-006'],
    [localAck, 'NET-029'],
  ])('rejects a second owner of %s at %s', (command, owner) => {
    const workflowCommands = change(registry['workflowCommands'], 'commandId', command, (row) => {
      row['formIds'] = [...(row['formIds'] as string[]), owner];
    });
    const registryCoverage = { ...registry, workflowCommands };
    expect(() => assertReplicaCustodyAtlasContract({ ...source, registryCoverage })).toThrow(
      command + '.formIds',
    );
  });

  it.each([
    ['PLY-030', 'PLY-030::CTA::001', ack],
    ['PLY-030', 'PLY-030::CTA::009', localAck],
    ['PLY-030', 'PLY-030::CTA::010', ack],
    ['NET-029', 'NET-029::CTA::001', ack],
    ['NET-029', 'NET-029::CTA::002', assign],
  ])('rejects substituting %s control %s with %s', (id, key, command) => {
    const forms = change(source['forms'], 'id', id, (form) => {
      object(control(form, key)['authoritativeSource'])['workflowCommandIds'] = [command];
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms })).toThrow(
      /forms|commands/u,
    );
  });

  it('does not turn a version read into an assignment or introduce a second entry point', () => {
    const forms = change(source['forms'], 'id', 'CMP-010', (form) => {
      const actions = object(form['actions']);
      const extra = structuredClone(control(form, 'CMP-010::CTA::005'));
      extra['actionKey'] = 'CMP-010::CTA::006';
      extra['label'] = 'Подтвердить назначение установки';
      object(extra['authoritativeSource'])['workflowCommandIds'] = [assign];
      (actions['visible'] as string[]).push('Подтвердить назначение установки');
      (actions['ctaAvailabilityByAction'] as JsonObject[]).push(extra);
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms })).toThrow(
      /CMP-010\.readOnly/u,
    );
    const shortcuts = change(source['forms'], 'id', 'APP-001', (form) => {
      object(form['references'])['workflowCommandIds'] = [decide];
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms: shortcuts })).toThrow(
      /APP-001 cannot authorize/u,
    );
  });

  it('distinguishes the graph, each local mirror and a coordinated change of all guards', () => {
    const trigger = 'Подтвердить получение установки';
    const weaken = (row: JsonObject) => {
      row['guard'] = 'Any player on the same device';
    };
    const transitions = change(source['transitions'], 'trigger', trigger, weaken);
    const outgoing = change(source['forms'], 'id', 'PLY-030', (origin) => {
      origin['transitionsOut'] = change(origin['transitionsOut'], 'trigger', trigger, weaken);
    });
    const incoming = change(source['forms'], 'id', 'NET-029', (target) => {
      target['transitionsIn'] = change(target['transitionsIn'], 'trigger', trigger, weaken);
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, transitions })).toThrow(/\.out/u);
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms: outgoing })).toThrow(
      /\.out/u,
    );
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms: incoming })).toThrow(
      /\.in/u,
    );
    const forms = change(incoming, 'id', 'PLY-030', (origin) => {
      weaken(control(origin, 'PLY-030::CTA::009'));
      origin['transitionsOut'] = change(origin['transitionsOut'], 'trigger', trigger, weaken);
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, transitions, forms })).toThrow(
      /forms/u,
    );
  });

  it.each([
    'Адресный возврат к подключению',
    'Адресный возврат в лобби',
    'Адресный возврат к мирной сцене',
    'REPLICA_CONTEXT_LOST',
  ])('keeps %s out of interactive routes', (trigger) => {
    const transitions = change(source['transitions'], 'trigger', trigger, (edge) => {
      edge['kind'] = 'normative';
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, transitions })).toThrow(
      /\.transition/u,
    );
  });

  it.each([
    ['REQ-008', 'CMP-008', assign],
    ['REQ-009', 'PLY-030', ack],
    ['REQ-092', 'CMP-010', assign],
    ['REQ-092', 'NET-029', localAck],
  ])('does not infer execution from %s labels on %s for %s', (requirement, formId, command) => {
    const coverageRequirements = change(
      source['coverageRequirements'],
      'requirementId',
      requirement,
      (row) => {
        row['actionSteps'] = change(row['actionSteps'], 'formId', formId, (step) => {
          step['workflowCommandIds'] = [command];
        });
      },
    );
    expect(() => assertReplicaCustodyAtlasContract({ ...source, coverageRequirements })).toThrow(
      requirement + '.' + formId,
    );
  });

  it('rejects weaker assignment, consent, privacy and interruption evidence', () => {
    const journeys = change(source['journeys'], 'id', 'J-REPLICA-CUSTODY', (row) => {
      row['safeBoundaries'] = 'Allow delivery after the curtain ACK';
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, journeys })).toThrow(
      /J-REPLICA-CUSTODY/u,
    );
    const workflowCommands = change(registry['workflowCommands'], 'commandId', decide, (row) => {
      row['atomicity'] = 'ACCEPT also confirms storage';
    });
    const registryCoverage = { ...registry, workflowCommands };
    expect(() => assertReplicaCustodyAtlasContract({ ...source, registryCoverage })).toThrow(
      /workflowCommands/u,
    );
    const forms = change(source['forms'], 'id', 'NET-029', (row) => {
      object(row['projection'])['observer'] = 'Show the pending offer';
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, forms })).toThrow(/forms/u);
    const qaScenarios = change(source['qaScenarios'], 'qaId', 'QA-REPLICA-BARRIER', (row) => {
      row['expected'] = 'Allow a queued command after restart';
    });
    expect(() => assertReplicaCustodyAtlasContract({ ...source, qaScenarios })).toThrow(
      /qaScenarios/u,
    );
  });

  it.each([
    '### replicaCustody',
    '### J-REPLICA-CUSTODY',
    '| PLY-030::CTA::009 |',
    '| NET-029 | Подтвердить получение установки |',
    '| PLY-030 | Подтвердить получение установки |',
    '| UI-CMD-REPLICA-ASSIGN |',
    '| REQ-092 |',
    '| QA-REPLICA-GENESIS |',
  ])('rejects a stale Markdown mirror at %s', (fragment) => {
    expect(markdown).toContain(fragment);
    expect(() => assertReplicaCustodyMarkdown(markdown.replace(fragment, ''))).toThrow(/Markdown/u);
  });
});
