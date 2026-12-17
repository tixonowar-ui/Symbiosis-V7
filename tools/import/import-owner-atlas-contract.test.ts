import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedAtlasContractSnapshot } from '../validate/atlas-contract-snapshot.js';
import { asObject, type JsonObject, type JsonValue } from './lib/json.js';
import { ARTIFACT, SPEC_DIR } from './lib/paths.js';
import {
  assertAdr0099ImportOwner,
  assertAdr0099ImportOwnerMarkdown,
  assertImportOwnerRenderer,
} from './import-owner-atlas-contract.js';

const source = JSON.parse(readFileSync(ARTIFACT.atlasJson, 'utf8')) as JsonObject;
const markdown = readFileSync(ARTIFACT.atlasMd, 'utf8');
const read = (name: string) =>
  JSON.parse(readFileSync(join(SPEC_DIR, 'atlas', name + '.json'), 'utf8')) as JsonValue;
const object = (value: JsonValue | undefined) => asObject(value, 'ADR 0099 test', 'object');
const catalogue = object(read('renderer/forms-by-id'));
const primary = object(read('renderer/primary-actions-by-form-id'));
const routes = object(read('renderer/transitions-by-form-and-trigger'));

function changeRow(
  value: JsonValue | undefined,
  key: string,
  id: string,
  change: (row: JsonObject) => void,
): JsonObject[] {
  let changes = 0;
  const result = (value as JsonObject[]).map((row) => {
    if (row[key] !== id) return row;
    changes++;
    const copy = structuredClone(row);
    change(copy);
    return copy;
  });
  expect(changes).toBe(1);
  return result;
}

describe('ADR 0099 addressed import, proof and admission', () => {
  it('requires both the delivered contract and the independently generated mirrors', () => {
    assertAdr0099ImportOwner(source);
    assertAdr0099ImportOwnerMarkdown(markdown);
    assertImportOwnerRenderer(source, catalogue, primary, routes);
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
    assertAdr0099ImportOwner(generatedAtlasContractSnapshot(source, output));
    const globals = changeRow(output.globalContracts, 'contractId', 'importedOwnerClaim', (row) => {
      object(row['value'])['address'] = 'first connected player';
    });
    const forged = generatedAtlasContractSnapshot(source, { ...output, globalContracts: globals });
    expect(() => assertAdr0099ImportOwner(forged)).toThrow(/importedOwnerClaim/u);
  });
  it.each([
    'address',
    'history',
    'archive',
    'reservation',
    'claim',
    'queue',
    'admission',
    'privacy',
    'remote',
    'local',
    'replay',
  ])('rejects a changed %s rule even with the same version', (field) => {
    const contracts = object(source['globalContracts']);
    const globalContracts = {
      ...contracts,
      importedOwnerClaim: { ...object(contracts['importedOwnerClaim']), [field]: 'implicit' },
    };
    expect(() => assertAdr0099ImportOwner({ ...source, globalContracts })).toThrow(
      /importedOwnerClaim/u,
    );
  });
  it('rejects a broad offer guard, a reassigned proof command and a bypass of the curtain', () => {
    const forms = changeRow(source['forms'], 'id', 'CHR-045', (row) => {
      const actions = object(row['actions']);
      actions['ctaAvailabilityByAction'] = changeRow(
        actions['ctaAvailabilityByAction'],
        'actionKey',
        'CHR-045::CTA::005',
        (item) => {
          item['guard'] = 'any connection';
        },
      );
    });
    expect(() => assertAdr0099ImportOwner({ ...source, forms })).toThrow(
      /CHR-045::CTA::005.guard/u,
    );
    const registry = object(source['registryCoverage']);
    const workflowCommands = changeRow(
      registry['workflowCommands'],
      'commandId',
      'UI-CMD-IMPORT-SOURCE-PROVE',
      (row) => {
        row['formIds'] = ['GM-002'];
      },
    );
    expect(() =>
      assertAdr0099ImportOwner({ ...source, registryCoverage: { ...registry, workflowCommands } }),
    ).toThrow(/origin/u);
    const transitions = changeRow(
      source['transitions'],
      'trigger',
      'Return local claimant after committed CLAIM',
      (row) => {
        row['to'] = 'NET-017';
      },
    );
    expect(() => assertAdr0099ImportOwner({ ...source, transitions })).toThrow(/transitions/u);
  });
  it('keeps post-claim delivery distinct from the original owner decision and the admitted lobby', () => {
    const registry = object(source['registryCoverage']);
    const workflowCommands = changeRow(
      registry['workflowCommands'],
      'commandId',
      'UI-CMD-LOCAL-CONTEXT-HANDOFF-ACK',
      (row) => {
        row['atomicity'] = 'IMPORTED_OWNER_CLAIM opens only the addressed NET-028 claim context';
      },
    );
    expect(() =>
      assertAdr0099ImportOwner({ ...source, registryCoverage: { ...registry, workflowCommands } }),
    ).toThrow(/workflowCommands/u);
    const edges = source['transitions'] as JsonObject[];
    expect(edges.some((edge) => edge['from'] === 'NET-027' && edge['to'] === 'PLY-030')).toBe(
      false,
    );
    const transitions = [
      ...edges,
      {
        from: 'NET-027',
        to: 'PLY-030',
        trigger: 'receipt',
        kind: 'system-event',
        guard: 'any decision',
      },
    ];
    expect(() => assertAdr0099ImportOwner({ ...source, transitions })).toThrow(/transitions/u);
    const interrupted = changeRow(
      edges,
      'trigger',
      'Restore the neutral curtain on local claimant disconnect before decision',
      (edge) => {
        edge['to'] = 'GM-002';
      },
    );
    expect(() => assertAdr0099ImportOwner({ ...source, transitions: interrupted })).toThrow(
      /transitions/u,
    );
  });
  it('rejects admission without a decision and stale coverage, including QA and the separate text delivery', () => {
    const journeys = changeRow(source['journeys'], 'id', 'J-GM-IMPORT-ADMISSION', (row) => {
      row['steps'] = (row['steps'] as JsonObject[]).filter(
        (step) => step['state'] !== 'OWNER_CLAIM',
      );
    });
    expect(() => assertAdr0099ImportOwner({ ...source, journeys })).toThrow(
      /J-GM-IMPORT-ADMISSION/u,
    );
    const coverageRequirements = changeRow(
      source['coverageRequirements'],
      'requirementId',
      'REQ-006',
      (row) => {
        row['actionSteps'] = [];
      },
    );
    expect(() => assertAdr0099ImportOwner({ ...source, coverageRequirements })).toThrow(
      /coverageRequirements/u,
    );
    const qaScenarios = changeRow(source['qaScenarios'], 'qaId', 'QA-IMPORT-ARCHIVE', (row) => {
      row['expected'] = 'fixture is sufficient';
    });
    expect(() => assertAdr0099ImportOwner({ ...source, qaScenarios })).toThrow(/qaScenarios/u);
    expect(() =>
      assertAdr0099ImportOwnerMarkdown(markdown.replace('### importedOwnerClaim', '### other')),
    ).toThrow(/Markdown/u);
  });
  it('rejects a stale renderer, a missing primary action and a route to the wrong context', () => {
    const id = 'NET-017';
    const form = structuredClone(object(catalogue[id]));
    const actions = object(form['actions']);
    const key = 'NET-017::CTA::012';
    const label = 'Передать устройство получателю импорта';
    actions['ctaAvailabilityByAction'] = changeRow(
      actions['ctaAvailabilityByAction'],
      'actionKey',
      key,
      (row) => {
        row['label'] = 'another recipient';
      },
    );
    expect(() =>
      assertImportOwnerRenderer(source, { ...catalogue, [id]: form }, primary, routes),
    ).toThrow(/renderer/u);
    const removed = (primary[id] as string[]).filter((item) => item !== label);
    expect(() =>
      assertImportOwnerRenderer(source, catalogue, { ...primary, [id]: removed }, routes),
    ).toThrow(/primary/u);
    const rerouted = { ...object(routes[id]), [label]: { to: 'NET-027' } };
    expect(() =>
      assertImportOwnerRenderer(source, catalogue, primary, { ...routes, [id]: rerouted }),
    ).toThrow(/route/u);
  });
});
