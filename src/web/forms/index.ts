import { ENEMY_AUTHORING_FORMS } from '@shared/enemy-authoring.js';
import { ENEMY_LIBRARY_FORMS } from '@shared/enemy-library.js';
import { GM_IMPORT_FORMS } from '@shared/gm-import.js';
import { NPC_CONTROL_FORM_IDS } from '@shared/npc-presentation.js';
import { CAMPAIGN_PEER_FORMS } from '@shared/campaign-lifecycle.js';
import { CAMPAIGN_LIFECYCLE_FORMS } from '@shared/campaign-lifecycle.js';
import { CAMPAIGN_LOBBY_GM_FORMS } from '@shared/campaign-lobby.js';
import rendererFormsByIdSource from '@generated/spec/atlas/renderer/forms-by-id.json?raw';
import type { ActionKey, FormId } from '@generated/types/atlas.js';
import { ADMISSION_GM_VIEW_FORM_IDS } from '@shared/campaign-admission-review.js';
import { ADMISSION_OWNER_FORM_IDS } from '@shared/campaign-admission-presentation.js';

import { APP_FORM_IDS } from './app/index.js';
import type { AppFormId } from './app/index.js';
import { CHR_FORM_IDS } from './chr/index.js';
import type { ChrFormId } from './chr/index.js';
import { CMP_CREATE_FORM_IDS } from './cmp/campaign-create.js';
import {
  NETWORK_APPLICATION_FORM_IDS,
  type NetworkApplicationFormId,
} from '@shared/network-application.js';

export const LOCAL_SEAT_COMPONENTS = [
  'PLY-027',
  'PLY-028',
  'PLY-029',
  'PLY-030',
] as const satisfies readonly FormId[];

export const IMPLEMENTED_FORM_IDS = [
  'CMP-010',
  'CMP-012',
  'CMP-013',
  'NET-028',
  ...GM_IMPORT_FORMS,
  ...ENEMY_LIBRARY_FORMS,
  ...ENEMY_AUTHORING_FORMS,
  ...NPC_CONTROL_FORM_IDS,
  ...CAMPAIGN_PEER_FORMS,
  ...CAMPAIGN_LOBBY_GM_FORMS,
  ...CAMPAIGN_LIFECYCLE_FORMS,
  'PLY-001',
  ...LOCAL_SEAT_COMPONENTS,
  ...ADMISSION_OWNER_FORM_IDS,
  ...ADMISSION_GM_VIEW_FORM_IDS,
  ...APP_FORM_IDS,
  ...CHR_FORM_IDS,
  ...CMP_CREATE_FORM_IDS,
  'CMP-009',
  ...NETWORK_APPLICATION_FORM_IDS,
  'NET-017',
] as const;
export type ImplementedFormId =
  | 'CMP-010'
  | 'CMP-012'
  | 'CMP-013'
  | 'NET-028'
  | (typeof GM_IMPORT_FORMS)[number]
  | (typeof ENEMY_AUTHORING_FORMS)[number]
  | (typeof ENEMY_LIBRARY_FORMS)[number]
  | (typeof NPC_CONTROL_FORM_IDS)[number]
  | (typeof CAMPAIGN_PEER_FORMS)[number]
  | (typeof CAMPAIGN_LOBBY_GM_FORMS)[number]
  | (typeof CAMPAIGN_LIFECYCLE_FORMS)[number]
  | 'PLY-001'
  | (typeof LOCAL_SEAT_COMPONENTS)[number]
  | (typeof ADMISSION_OWNER_FORM_IDS)[number]
  | (typeof ADMISSION_GM_VIEW_FORM_IDS)[number]
  | AppFormId
  | ChrFormId
  | (typeof CMP_CREATE_FORM_IDS)[number]
  | 'CMP-009'
  | NetworkApplicationFormId
  | 'NET-017';
export type SupportedPresentationFormId =
  | 'CMP-010'
  | 'CMP-012'
  | 'CMP-013'
  | 'NET-028'
  | (typeof GM_IMPORT_FORMS)[number]
  | (typeof ENEMY_AUTHORING_FORMS)[number]
  | (typeof ENEMY_LIBRARY_FORMS)[number]
  | (typeof NPC_CONTROL_FORM_IDS)[number]
  | (typeof CAMPAIGN_PEER_FORMS)[number]
  | (typeof CAMPAIGN_LOBBY_GM_FORMS)[number]
  | (typeof CAMPAIGN_LIFECYCLE_FORMS)[number]
  | 'PLY-001'
  | (typeof LOCAL_SEAT_COMPONENTS)[number]
  | (typeof ADMISSION_OWNER_FORM_IDS)[number]
  | (typeof ADMISSION_GM_VIEW_FORM_IDS)[number]
  | NetworkApplicationFormId
  | 'NET-017'
  | 'APP-001'
  | 'APP-002'
  | 'APP-003'
  | 'APP-004'
  | 'APP-009'
  | 'APP-010'
  | 'APP-011'
  | 'CMP-001'
  | 'CMP-002'
  | 'CMP-003'
  | 'CMP-004'
  | 'CMP-005'
  | 'CMP-006'
  | 'CMP-009'
  | 'CHR-001'
  | 'CHR-002'
  | 'CHR-003'
  | 'CHR-004'
  | 'CHR-005'
  | 'CHR-006'
  | 'CHR-007'
  | 'CHR-008'
  | 'CHR-028'
  | 'CHR-009'
  | 'CHR-011'
  | 'CHR-012'
  | 'CHR-013'
  | 'CHR-014'
  | 'CHR-015'
  | 'CHR-017'
  | 'CHR-018'
  | 'CHR-019'
  | 'CHR-042'
  | 'CHR-020'
  | 'CHR-041'
  | 'CHR-021'
  | 'CHR-022'
  | 'CHR-023'
  | 'CHR-024'
  | 'CHR-031'
  | 'CHR-038'
  | 'CHR-037'
  | 'CHR-032'
  | 'CHR-025'
  | 'CHR-026'
  | 'CHR-039'
  | 'CHR-040'
  | 'CHR-010'
  | 'CHR-016'
  | 'CHR-036';

const IMPLEMENTED = new Set<string>(IMPLEMENTED_FORM_IDS);
const SUPPORTED = new Set<FormId>([
  'CMP-010',
  'CMP-012',
  'CMP-013',
  'NET-028',
  ...GM_IMPORT_FORMS,
  ...ENEMY_LIBRARY_FORMS,
  ...ENEMY_AUTHORING_FORMS,
  ...NPC_CONTROL_FORM_IDS,
  ...CAMPAIGN_LOBBY_GM_FORMS,
  ...CAMPAIGN_LIFECYCLE_FORMS,
  'PLY-001',
  ...LOCAL_SEAT_COMPONENTS,
  ...ADMISSION_OWNER_FORM_IDS,
  ...ADMISSION_GM_VIEW_FORM_IDS,
  ...NETWORK_APPLICATION_FORM_IDS,
  'NET-017',
  'APP-001',
  'APP-002',
  'APP-003',
  'APP-004',
  'APP-009',
  'APP-010',
  'APP-011',
  'CMP-001',
  'CMP-002',
  'CMP-003',
  'CMP-004',
  'CMP-005',
  'CMP-006',
  'CMP-009',
  'CHR-001',
  'CHR-002',
  'CHR-003',
  'CHR-004',
  'CHR-005',
  'CHR-006',
  'CHR-007',
  'CHR-008',
  'CHR-028',
  'CHR-009',
  'CHR-011',
  'CHR-012',
  'CHR-013',
  'CHR-014',
  'CHR-015',
  'CHR-017',
  'CHR-018',
  'CHR-019',
  'CHR-042',
  'CHR-020',
  'CHR-041',
  'CHR-021',
  'CHR-022',
  'CHR-023',
  'CHR-024',
  'CHR-031',
  'CHR-038',
  'CHR-037',
  'CHR-032',
  'CHR-025',
  'CHR-026',
  'CHR-039',
  'CHR-040',
  'CHR-010',
  'CHR-016',
  'CHR-036',
]);

export function isImplementedFormId(value: string): value is ImplementedFormId {
  return IMPLEMENTED.has(value);
}

export interface ImplementedFormAction {
  readonly actionKey: ActionKey;
  readonly label: string;
}

interface PresentedFormDefinition {
  readonly actions: readonly ImplementedFormAction[];
  readonly route: string;
  readonly type: 'dialog' | 'screen' | 'component';
}

type JsonRecord = Record<string, unknown>;

function fail(path: string, expected: string): never {
  throw new Error(`web form registry: ${path}: ${expected}`);
}

function record(value: unknown, path: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(path, 'expected object');
  return value as JsonRecord;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(path, 'expected string');
  return value;
}

let parsed: unknown;
try {
  parsed = JSON.parse(rendererFormsByIdSource) as unknown;
} catch (error: unknown) {
  fail(
    'renderer/forms-by-id.json',
    `malformed JSON: ${error instanceof Error ? error.message : String(error)}`,
  );
}
const forms = record(parsed, 'renderer/forms-by-id.json');
const definitions = new Map<ImplementedFormId, PresentedFormDefinition>();

for (const formId of IMPLEMENTED_FORM_IDS) {
  const path = `renderer/forms-by-id.json[${JSON.stringify(formId)}]`;
  const form = record(forms[formId], path);
  if (text(form['id'], `${path}.id`) !== formId) fail(`${path}.id`, `expected ${formId}`);
  const rows = record(form['actions'], `${path}.actions`)['ctaAvailabilityByAction'];
  if (!Array.isArray(rows)) fail(`${path}.actions.ctaAvailabilityByAction`, 'expected array');
  const seen = new Set<string>();
  const actions = rows.map((value, index): ImplementedFormAction => {
    const rowPath = `${path}.actions.ctaAvailabilityByAction[${String(index)}]`;
    const row = record(value, rowPath);
    const actionKey = text(row['actionKey'], `${rowPath}.actionKey`);
    if (!actionKey.startsWith(`${formId}::CTA::`))
      fail(`${rowPath}.actionKey`, `expected source ${formId}`);
    if (seen.has(actionKey)) fail(`${rowPath}.actionKey`, `duplicate ${JSON.stringify(actionKey)}`);
    seen.add(actionKey);
    return { actionKey: actionKey as ActionKey, label: text(row['label'], `${rowPath}.label`) };
  });
  const type = text(form['type'], `${path}.type`);
  if (
    type !== 'screen' &&
    type !== 'dialog' &&
    !(type === 'component' && LOCAL_SEAT_COMPONENTS.some((id) => id === formId))
  ) {
    fail(`${path}.type`, `expected screen, dialog or component, received ${JSON.stringify(type)}`);
  }
  definitions.set(formId, { actions, route: text(form['route'], `${path}.route`), type });
}

export function presentedFormDefinition(formId: FormId): PresentedFormDefinition | null {
  return SUPPORTED.has(formId) ? (definitions.get(formId as ImplementedFormId) ?? null) : null;
}

export function implementedFormActions(
  formId: ImplementedFormId,
): readonly ImplementedFormAction[] {
  return definitions.get(formId)?.actions ?? [];
}

export function availableFormActions(
  formId: string,
  availableActionKeys: readonly ActionKey[],
): readonly ImplementedFormAction[] {
  if (!isImplementedFormId(formId)) {
    fail(
      'formId',
      `${JSON.stringify(formId)} is not implemented; implemented forms: ${IMPLEMENTED_FORM_IDS.join(', ')}`,
    );
  }
  const declared = implementedFormActions(formId);
  const byKey = new Map(declared.map((action) => [action.actionKey, action]));
  const seen = new Set<ActionKey>();
  return availableActionKeys.map((actionKey) => {
    if (seen.has(actionKey)) fail('availableActionKeys', `duplicate ${JSON.stringify(actionKey)}`);
    seen.add(actionKey);
    const action = byKey.get(actionKey);
    if (action === undefined)
      fail('availableActionKeys', `${JSON.stringify(actionKey)} is not declared for ${formId}`);
    return action;
  });
}

export function isImplementedFormActionKey(formId: FormId, value: string): value is ActionKey {
  return (
    presentedFormDefinition(formId)?.actions.some((action) => action.actionKey === value) ?? false
  );
}
