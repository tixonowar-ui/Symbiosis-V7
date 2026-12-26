import { isEnemyAuthoringForm } from '../shared/enemy-authoring.js';
import { isEnemyLibraryForm } from '../shared/enemy-library.js';
import { CAMPAIGN_PEER_FORMS, isCampaignLifecycleForm } from '../shared/campaign-lifecycle.js';
import { NPC_CONTROL_FORM_IDS } from '../shared/npc-presentation.js';
import { isCampaignLobbyGmForm } from '../shared/campaign-lobby.js';
import { join } from 'node:path';

import { FORM_IDS, type ActionKey, type FormId } from '@generated/types/atlas.js';
import type {
  AtlasTransitionReference,
  HostReadCommandKind,
  ProtocolVocabulary,
  WorkflowCommandId,
} from '@shared/wire-protocol.js';
import type { AddressableRouteTemplate, WireV2Vocabulary } from '@shared/wire-v2-protocol.js';

import { array, readJsonFile, record, string } from './json-source.js';
import { CORE_169_SPECIES_BY_FACE, SYMBIOTIC_MONSTER_SPECIES_KEYS } from '../domain/index.js';
import { NETWORK_APPLICATION_FORM_IDS } from '../shared/network-application.js';
import { CAMPAIGN_ADMISSION_FORM_IDS } from '../shared/campaign-admission-review.js';

const WORKFLOW_QA_PREFIX = 'QA-WORKFLOW-';
const WORKFLOW_COMMAND = /^UI-CMD-[A-Z0-9-]+$/u;
const isPublicSkillId = (value: string): boolean =>
  value.length > 0 && !/^(?:CORE|Q|REQ|SKL)-/u.test(value);
const HOST_TRANSITION_KINDS = new Set([
  'local-or-read-command',
  'operation-command',
  'read-only-command',
]);
const PRESENTED_FORM_IDS: ReadonlySet<string> = new Set([
  'APP-003',
  'PLY-027',
  'PLY-028',
  'PLY-029',
  'PLY-030',
  'ENM-001',
  'ENM-003',
  'ENM-005',
  'ENM-006',
  'ENM-007',
  'ENM-008',
  'ENM-009',
  'ENM-010',
  'ENM-011',
  'ENM-012',
  'ENM-013',
  'ENM-014',
  'ENM-015',
  'ENM-016',
  'ENM-017',
  'ENM-018',
  'ENM-019',
  'ENM-020',
  'NPC-001',
  'NPC-002',
  'NPC-003',
  'NPC-007',
  'NPC-011',
  'NPC-012',
  'NPC-013',
  'NPC-014',
  'NPC-015',
  'NPC-016',
  'NPC-017',
  'CMP-008',
  'CMP-009',
  'CMP-010',
  'CMP-012',
  'CMP-013',
  'CMP-014',
  'CMP-015',
  'CMP-016',
  'NET-023',
  // Published through the closed own network.peer-state V3 contract, never generic V2.
  'NET-008',
  'NET-009',
  'NET-010',
  'CMP-007',
  'NET-016',
  'GM-001',
  'GM-002',
  'CHR-043',
  'CHR-044',
  'CHR-045',
  'GRP-001',
  'PLY-001',
  'NET-018',
  'NET-019',
  'NET-020',
  'NET-021',
  'NET-022',
  'GM-019',
  'GM-020',
  'NET-006',
  'NET-007',
  'NET-027',
  'NET-028',
  'NET-001',
  'NET-002',
  'NET-003',
  'NET-004',
  'NET-005',
  'NET-011',
  'NET-017',
  'CHR-027',
  'APP-011',
  'CMP-001',
  'CMP-002',
  'CMP-003',
  'CMP-004',
  'CMP-005',
  'CMP-006',
  'APP-001',
  'APP-002',
  'APP-004',
  'APP-009',
  'APP-010',
  'CHR-026',
  'CHR-039',
  'CHR-040',
  'CHR-001',
  'CHR-002',
  'CHR-003',
  'CHR-004',
  'CHR-005',
  'CHR-006',
  'CHR-007',
  'CHR-008',
  'CHR-009',
  'CHR-010',
  'CHR-011',
  'CHR-012',
  'CHR-013',
  'CHR-014',
  'CHR-015',
  'CHR-016',
  'CHR-028',
  'CHR-031',
  'CHR-017',
  'CHR-018',
  'CHR-019',
  'CHR-020',
  'CHR-021',
  'CHR-022',
  'CHR-023',
  'CHR-024',
  'CHR-025',
  'CHR-032',
  'CHR-037',
  'CHR-038',
  'CHR-036',
  'CHR-041',
  'CHR-042',
]);
const INHERITED_CHARACTER_CREATION_FORM_IDS: ReadonlySet<string> = new Set([
  'CHR-026',
  'CHR-039',
  'CHR-040',
  'CHR-002',
  'CHR-003',
  'CHR-004',
  'CHR-005',
  'CHR-006',
  'CHR-007',
  'CHR-008',
  'CHR-009',
  'CHR-010',
  'CHR-011',
  'CHR-012',
  'CHR-013',
  'CHR-015',
  'CHR-016',
  'CHR-017',
  'CHR-019',
  'CHR-020',
  'CHR-021',
  'CHR-022',
  'CHR-023',
  'CHR-024',
  'CHR-025',
  'CHR-032',
  'CHR-037',
  'CHR-038',
  'CHR-036',
  'CHR-041',
  'CHR-042',
]);
const PUBLIC_SYMBIONT_SPECIES: ReadonlySet<string> = new Set([
  ...CORE_169_SPECIES_BY_FACE,
  ...SYMBIOTIC_MONSTER_SPECIES_KEYS,
]);

const jsonFile = (path: string): Promise<unknown> =>
  readJsonFile(path, 'protocol vocabulary source');

function transitionKey(value: {
  readonly from: string;
  readonly kind: string;
  readonly to: string;
  readonly trigger: string;
}): string {
  return JSON.stringify([value.from, value.to, value.kind, value.trigger]);
}

export async function loadProtocolVocabulary(
  projectRoot: string,
): Promise<ProtocolVocabulary & WireV2Vocabulary> {
  const atlasDirectory = join(projectRoot, 'generated', 'spec', 'atlas');
  const [formSource, qaSource, transitionSource] = await Promise.all([
    jsonFile(join(atlasDirectory, 'forms-by-id.json')),
    jsonFile(join(atlasDirectory, 'qa-scenarios.json')),
    jsonFile(join(atlasDirectory, 'transitions.json')),
  ]);

  const formIds = new Set<string>(FORM_IDS);
  const forms = record(formSource, 'forms-by-id.json');
  const actionKeys = new Map<string, ReadonlySet<string>>();
  const presentedForms = new Map<string, { readonly route: string; readonly type: string }>();
  for (const formId of FORM_IDS) {
    const label = `forms-by-id.json[${JSON.stringify(formId)}]`;
    const form = record(forms[formId], label);
    if (string(form['id'], `${label}.id`) !== formId) {
      throw new Error(`${label}.id does not match its key`);
    }
    const keys = array(
      record(form['actions'], `${label}.actions`)['ctaAvailabilityByAction'],
      `${label}.actions.ctaAvailabilityByAction`,
    ).map((action, index) =>
      string(
        record(action, `${label}.actions.ctaAvailabilityByAction[${String(index)}]`)['actionKey'],
        `${label}.actions.ctaAvailabilityByAction[${String(index)}].actionKey`,
      ),
    );
    if (new Set(keys).size !== keys.length) throw new Error(`${label}: duplicate actionKey`);
    actionKeys.set(formId, new Set(keys));
    if (
      PRESENTED_FORM_IDS.has(formId) &&
      !(CAMPAIGN_PEER_FORMS as readonly string[]).includes(formId)
    ) {
      presentedForms.set(formId, {
        route: string(form['route'], `${label}.route`),
        type: string(form['type'], `${label}.type`),
      });
    }
  }
  const workflowCommandIds = new Set<string>();
  for (const [index, value] of array(qaSource, 'qa-scenarios.json').entries()) {
    const qaId = string(record(value, `qa-scenarios.json[${String(index)}]`)['qaId'], 'qaId');
    if (!qaId.startsWith(WORKFLOW_QA_PREFIX)) continue;
    const commandId = qaId.slice(WORKFLOW_QA_PREFIX.length);
    if (!WORKFLOW_COMMAND.test(commandId)) {
      throw new Error(
        `qa-scenarios.json: invalid workflow command ID ${JSON.stringify(commandId)}`,
      );
    }
    if (workflowCommandIds.has(commandId)) {
      throw new Error(
        `qa-scenarios.json: duplicate workflow command ID ${JSON.stringify(commandId)}`,
      );
    }
    workflowCommandIds.add(commandId);
  }
  if (workflowCommandIds.size === 0) {
    throw new Error('qa-scenarios.json: no QA-WORKFLOW command IDs found');
  }

  const hostTransitions = new Set<string>();
  for (const [index, value] of array(transitionSource, 'transitions.json').entries()) {
    const label = `transitions.json[${String(index)}]`;
    const entry = record(value, label);
    const kind = string(entry['kind'], `${label}.kind`);
    if (!HOST_TRANSITION_KINDS.has(kind)) continue;
    const transition = {
      from: string(entry['from'], `${label}.from`),
      kind,
      to: string(entry['to'], `${label}.to`),
      trigger: string(entry['trigger'], `${label}.trigger`),
    };
    if (!formIds.has(transition.from)) {
      throw new Error(`${label}.from: unknown form ID ${JSON.stringify(transition.from)}`);
    }
    if (!formIds.has(transition.to)) {
      throw new Error(`${label}.to: unknown form ID ${JSON.stringify(transition.to)}`);
    }
    const key = transitionKey(transition);
    if (hostTransitions.has(key)) {
      throw new Error(`${label}: duplicate host transition ${key}`);
    }
    hostTransitions.add(key);
  }
  if (hostTransitions.size === 0) {
    throw new Error('transitions.json: no host transitions found');
  }

  const skillCardRoute = presentedForms.get('CHR-014')?.route;
  if (skillCardRoute !== '/player/characters/:localCharacterId/create/chr-014/:skillId') {
    throw new Error('CHR-014 route is missing or drifted from its exact addressable template');
  }
  const symbiontCardRoute = presentedForms.get('CHR-018')?.route;
  if (symbiontCardRoute !== '/player/characters/:localCharacterId/create/chr-018/:speciesKey') {
    throw new Error('CHR-018 route is missing or drifted from its exact addressable template');
  }
  const libraryRoutes = new Set(
    ['CHR-001', 'CHR-026', 'CHR-040'].map((id) => presentedForms.get(id)?.route),
  );

  return {
    isAddressableRouteTemplate: (value): value is AddressableRouteTemplate =>
      value === skillCardRoute || value === symbiontCardRoute || libraryRoutes.has(value),
    isClientRouteBindings: (routeTemplate, bindings) =>
      bindings.length === 1 &&
      bindings[0]?.parameterIndex === (libraryRoutes.has(routeTemplate) ? 0 : 1) &&
      bindings[0].source === 'client-selected' &&
      ((libraryRoutes.has(routeTemplate) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
          bindings[0].value,
        )) ||
        (routeTemplate === skillCardRoute && isPublicSkillId(bindings[0].value)) ||
        (routeTemplate === symbiontCardRoute && PUBLIC_SYMBIONT_SPECIES.has(bindings[0].value))),
    isFormActionKey: (sourceFormId, value): value is ActionKey =>
      actionKeys.get(sourceFormId)?.has(value) === true,
    isFormId: (value): value is FormId => formIds.has(value),
    isHostTransition: (
      value: AtlasTransitionReference<HostReadCommandKind | 'operation-command'>,
    ): boolean => hostTransitions.has(transitionKey(value)),
    isPresentedForm: (formId, formType, routeTemplate, bindings) => {
      const form = presentedForms.get(formId);
      if (form === undefined || form.type !== formType || form.route !== routeTemplate)
        return false;
      if (formId === 'CHR-043') return bindings.length === 0;
      if (formId === 'NET-028')
        return (
          bindings.length === 2 &&
          bindings.every(
            (binding, i) =>
              binding.parameterIndex === i &&
              binding.source === 'inherited' &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
                binding.value,
              ),
          )
        );
      if (
        formId === 'GM-002' ||
        formId === 'CHR-044' ||
        formId === 'CHR-045' ||
        isEnemyLibraryForm(formId) ||
        isEnemyAuthoringForm(formId) ||
        isCampaignLifecycleForm(formId) ||
        formId === 'CMP-010' ||
        formId === 'CMP-012' ||
        formId === 'CMP-013' ||
        formId === 'CMP-009' ||
        (NPC_CONTROL_FORM_IDS as readonly string[]).includes(formId) ||
        (CAMPAIGN_ADMISSION_FORM_IDS as readonly string[]).includes(formId)
      ) {
        if (formType === 'dialog') return bindings.length === 0;
        const binding = bindings[0];
        return (
          bindings.length === 1 &&
          binding?.parameterIndex === 0 &&
          binding.source === 'inherited' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
            binding.value,
          )
        );
      }
      if ((NETWORK_APPLICATION_FORM_IDS as readonly string[]).includes(formId)) {
        const binding = bindings[0];
        if (
          bindings.length !== 1 ||
          binding?.parameterIndex !== 0 ||
          binding.source !== 'inherited'
        )
          return false;
        if (formId === 'CHR-027') return binding.value.length > 0;
        return (
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
            binding.value,
          ) ||
          (['NET-001', 'NET-002', 'NET-011'].includes(formId) &&
            /^unbound:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
              binding.value,
            ))
        );
      }
      if (formId === 'CHR-014' || formId === 'CHR-018') {
        return (
          bindings.length === 2 &&
          bindings[0]?.parameterIndex === 0 &&
          bindings[0].source === 'inherited' &&
          bindings[0].value.length > 0 &&
          bindings[1]?.parameterIndex === 1 &&
          bindings[1].source === 'client-selected' &&
          (formId === 'CHR-014'
            ? isPublicSkillId(bindings[1].value)
            : PUBLIC_SYMBIONT_SPECIES.has(bindings[1].value))
        );
      }
      if (formId === 'CHR-001') {
        return (
          bindings.length === 1 &&
          bindings[0]?.parameterIndex === 0 &&
          bindings[0].source === 'executor-allocated' &&
          bindings[0].value.length > 0
        );
      }
      if (INHERITED_CHARACTER_CREATION_FORM_IDS.has(formId)) {
        return (
          bindings.length === 1 &&
          bindings[0]?.parameterIndex === 0 &&
          bindings[0].source === 'inherited' &&
          bindings[0].value.length > 0
        );
      }
      if (isCampaignLobbyGmForm(formId) || formId === 'PLY-001')
        return (
          bindings.length === (formId === 'PLY-001' ? 2 : 1) &&
          bindings.every(
            (b, i) =>
              b.parameterIndex === i &&
              b.source === 'inherited' &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(b.value),
          )
        );
      if (/^CMP-00[1-6]$/u.test(formId) || formId === 'NET-017') {
        const binding = bindings[0];
        return (
          bindings.length === 1 &&
          binding?.parameterIndex === 0 &&
          binding.source === 'inherited' &&
          (formId === 'CMP-006' || formId === 'NET-017'
            ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(binding.value)
            : /^draft:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
                binding.value,
              ))
        );
      }
      return bindings.length === 0;
    },
    isWorkflowCommandId: (value): value is WorkflowCommandId => workflowCommandIds.has(value),
  };
}
