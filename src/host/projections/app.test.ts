import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  APP_002_VERTICAL_ACTION_KEYS,
  APP_004_VERTICAL_ACTION_KEYS,
  APP_001_BOOT_STATES,
  APP_FORM_IDS,
  assertScreenContract,
  loadAppProjectionCatalog,
  projectApp001Bootstrap,
  projectApp004,
  projectAppForm,
} from './app.js';
import type { AppProjectionCatalog } from './app.js';
import {
  CHR_002_FORM_ID,
  CHR_002_REQUIRED_FIELDS,
  CHR_002_ROUTE,
  CHR_003_FORM_ID,
  CHR_003_REQUIRED_FIELDS,
  CHR_003_ROUTE,
  CHR_004_FORM_ID,
  CHR_004_REQUIRED_FIELDS,
  CHR_004_ROUTE,
  CHR_005_FORM_ID,
  CHR_005_REQUIRED_FIELDS,
  CHR_005_ROUTE,
  CHR_006_FORM_ID,
  CHR_006_REQUIRED_FIELDS,
  CHR_006_ROUTE,
  CHR_007_FORM_ID,
  CHR_007_REQUIRED_FIELDS,
  CHR_007_ROUTE,
  CHR_008_FORM_ID,
  CHR_008_REQUIRED_FIELDS,
  CHR_008_ROUTE,
  CHR_009_FORM_ID,
  CHR_009_REQUIRED_FIELDS,
  CHR_009_ROUTE,
  CHR_010_FORM_ID,
  CHR_010_REQUIRED_FIELDS,
  CHR_010_ROUTE,
  CHR_011_FORM_ID,
  CHR_011_REQUIRED_FIELDS,
  CHR_011_ROUTE,
  CHR_012_FORM_ID,
  CHR_012_REQUIRED_FIELDS,
  CHR_012_ROUTE,
  CHR_013_FORM_ID,
  CHR_013_REQUIRED_FIELDS,
  CHR_013_ROUTE,
  CHR_014_FORM_ID,
  CHR_014_REQUIRED_FIELDS,
  CHR_014_ROUTE,
  CHR_015_FORM_ID,
  CHR_015_REQUIRED_FIELDS,
  CHR_015_ROUTE,
  CHR_016_FORM_ID,
  CHR_016_REQUIRED_FIELDS,
  CHR_016_ROUTE,
  CHR_028_FORM_ID,
  CHR_028_REQUIRED_FIELDS,
  CHR_028_ROUTE,
  CHR_036_FORM_ID,
  CHR_036_REQUIRED_FIELDS,
  CHR_036_ROUTE,
} from './chr.js';
import {
  CHR_017_FORM_ID,
  CHR_017_REQUIRED_FIELDS,
  CHR_017_ROUTE,
  CHR_019_FORM_ID,
  CHR_019_REQUIRED_FIELDS,
  CHR_019_ROUTE,
  CHR_020_FORM_ID,
  CHR_020_REQUIRED_FIELDS,
  CHR_020_ROUTE,
  CHR_041_FORM_ID,
  CHR_041_REQUIRED_FIELDS,
  CHR_041_ROUTE,
} from './chr-symbionts.js';

const PROJECT_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

type SourceForm = { readonly requiredFields: readonly string[]; readonly roles: readonly string[] };

function sourceForms(value: unknown): Readonly<Record<string, SourceForm>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('forms-by-id test source is not an object');
  }
  return value as Readonly<Record<string, SourceForm>>;
}

describe('APP host projection', () => {
  let catalog: AppProjectionCatalog;
  let forms: Readonly<Record<string, SourceForm>>;

  beforeAll(async () => {
    catalog = await loadAppProjectionCatalog(PROJECT_ROOT);
    forms = sourceForms(
      JSON.parse(
        await readFile(
          join(PROJECT_ROOT, 'generated', 'spec', 'atlas', 'forms-by-id.json'),
          'utf8',
        ),
      ) as unknown,
    );
  });

  it('derives every APP-001 value from its checked repository source', () => {
    expect(APP_001_BOOT_STATES).toEqual(['BOOTING', 'READY', 'ERROR']);
    expect(catalog.app001).toEqual({
      baselineCompatibility: {
        builtAgainstTuple: {
          status: 'PASS',
          value:
            'Rules v1.6 | Character-Skills-Symbionts v1.1 | Items v1.5_with_icons | Bestiary v1.3 | Sentient v1.2',
        },
        catalogVersion: {
          status: 'PASS',
          value: 'SYMBIOSIS_CHARACTER_SKILLS_SYMBIONTS_V1.2',
        },
        registryVersion: { status: 'PASS', value: '1.2' },
      },
      bootState: 'READY',
      buildVersion: '0.0.0',
      formId: 'APP-001',
      integrityStatus: {
        changed: [],
        missing: [],
        ok: true,
        tracked: 25,
        untracked: [],
      },
    });
  });

  it('loads the sixty-eight slice actions with their exact source-owned guards', () => {
    expect(APP_002_VERTICAL_ACTION_KEYS).toEqual([
      'APP-002::CTA::002',
      'APP-002::CTA::003',
      'APP-002::CTA::007',
    ]);
    expect(APP_004_VERTICAL_ACTION_KEYS).toEqual(['APP-004::CTA::001', 'APP-004::CTA::007']);
    expect(catalog.actions.size).toBe(68);
    // The source declaration alone must not grant an executable proof action.
    expect(catalog.actions.has('APP-010::CTA::006')).toBe(false);
    expect(catalog.actions.get('CHR-017::CTA::004')).toMatchObject({
      from: 'CHR-017',
      to: 'CHR-021',
      guard: 'raceChoice=PURE; composition intentionally empty and checkpointed',
    });
    expect(catalog.actions.get('CHR-023::CTA::002')).toMatchObject({
      from: 'CHR-023',
      to: 'CHR-022',
      guard: 'requestStatus!=SUBMITTED; no partial validated profile committed',
    });
    expect(catalog.actions.get('CHR-031::CTA::001')).toMatchObject({
      from: 'CHR-031',
      to: 'CHR-023',
      guard: 'returnFormId(server-signed)=CHR-023; no partial profile exists',
    });
    expect(catalog.actions.get('CHR-021::CTA::001')).toMatchObject({
      from: 'CHR-021',
      to: 'CHR-022',
      kind: 'workflow-command',
      guard: 'UI-CMD-CHAR-WIZARD-CHECKPOINT bundle receipt committed; owned not equipped',
    });
    expect(catalog.actions.get('CHR-022::CTA::003')).toMatchObject({
      from: 'CHR-022',
      to: 'CHR-021',
      kind: 'safe-return',
      guard: 'armor and weapon receipts preserved; no request recreated',
    });
    expect(catalog.actions.get('APP-001::CTA::001')).toEqual({
      from: 'APP-001',
      guard:
        'otherwise CTA and target-only data are absent from payload, DOM, accessibility tree, hotkeys and client cache; projectionRole=PLAYER; bootState=READY',
      kind: 'role-branch',
      to: 'APP-002',
      trigger: 'Игрок',
    });
    expect(catalog.actions.get('APP-002::CTA::002')).toEqual({
      from: 'APP-002',
      guard: 'player launch-mode',
      kind: 'normative',
      to: 'APP-004',
      trigger: 'Локальные персонажи',
    });
    expect(catalog.actions.get('APP-002::CTA::007')).toEqual({
      from: 'APP-002',
      guard: 'player launch-mode; new immutable draft UUID',
      kind: 'normative',
      to: 'CHR-001',
      trigger: 'Создать персонажа',
    });
    expect(catalog.actions.get('CHR-001::CTA::002')).toEqual({
      from: 'CHR-001',
      guard:
        'draft has no irreversible displayed result; deleting this draft requires explicit confirmation elsewhere and any later draft receives a new UUID',
      kind: 'safe-return',
      to: 'APP-004',
      trigger: 'Отменить новый черновик',
    });
    expect(catalog.actions.get('CHR-013::CTA::002')).toEqual({
      from: 'CHR-013',
      guard: 'skill-stage revision current',
      kind: 'normative',
      to: 'CHR-015',
      trigger: 'Перейти к выбору навыков',
    });
    expect(catalog.actions.get('CHR-015::CTA::002')).toEqual({
      from: 'CHR-015',
      guard: 'selection draft checkpointed',
      kind: 'safe-return',
      to: 'CHR-013',
      trigger: 'Вернуться в каталог навыков',
    });
    expect(catalog.actions.get('CHR-014::CTA::002')).toEqual({
      from: 'CHR-014',
      guard: 'no selection mutation',
      kind: 'safe-return',
      to: 'CHR-013',
      trigger: 'Вернуться в каталог навыков',
    });
    expect(catalog.actions.get('CHR-017::CTA::003')).toEqual({
      from: 'CHR-017',
      guard:
        'symbiontAcquisitionMode=RANDOM; randomStatus=NOT_STARTED|PENDING; replay restores same sequence',
      kind: 'normative',
      to: 'CHR-020',
      trigger: 'Начать сохранённую случайную ветвь',
    });
    expect(catalog.actions.get('CHR-017::CTA::002')).toEqual({
      from: 'CHR-017',
      guard: 'symbiontAcquisitionMode=MANUAL; composition draft exists',
      kind: 'normative',
      to: 'CHR-019',
      trigger: 'Открыть ручной состав',
    });
    expect(catalog.actions.get('CHR-018::CTA::002')).toEqual({
      from: 'CHR-018',
      guard: 'no composition commit',
      kind: 'safe-return',
      to: 'CHR-017',
      trigger: 'Вернуться в каталог симбионтов',
    });
    expect(catalog.actions.get('CHR-019::CTA::002')).toEqual({
      from: 'CHR-019',
      guard:
        'symbiontAcquisitionMode=MANUAL; interactionGraph has suppression/destruction/absorption or other confirmation-required consequence; AQA-005 excludes RANDOM composition',
      kind: 'normative',
      to: 'CHR-042',
      trigger: 'Открыть предпросмотр взаимодействий',
    });
    expect(catalog.actions.get('CHR-019::CTA::004')).toEqual({
      from: 'CHR-019',
      guard: 'irreversibleBoundaryStatus=NOT_CROSSED',
      kind: 'safe-return',
      to: 'CHR-017',
      trigger: 'Вернуться к выбору симбионтов до необратимой границы',
    });
    expect(catalog.actions.get('CHR-042::CTA::002')).toEqual({
      from: 'CHR-042',
      guard: 'irreversibleOperationIds have no shown/committed result',
      kind: 'safe-return',
      to: 'CHR-019',
      trigger: 'Вернуться к составу до необратимого результата',
    });
    expect(catalog.actions.get('CHR-021::CTA::002')).toEqual({
      from: 'CHR-021',
      guard: 'composition checkpoint and any bundle receipt preserved; no request recreated',
      kind: 'safe-return',
      to: 'CHR-019',
      trigger: 'Вернуться к симбионтам без переброса',
    });
    const createCharacterTrigger = 'Открыть «Создание персонажа: идентичность»';
    expect(catalog.actions.get('APP-004::CTA::001')).toEqual({
      from: 'APP-004',
      guard:
        'Новый immutable UUID; обязательны имя, возраст, пол и положительная massKg 0,1; описание/арт необязательны.',
      kind: 'subflow',
      to: 'CHR-001',
      trigger: createCharacterTrigger,
    });
    expect(catalog.actions.get('APP-004::CTA::007')).toEqual({
      from: 'APP-004',
      guard:
        'activeRole=PLAYER; launchContext=PLAYER_MENU; handoffType!=HOST_LOCAL_CANDIDATE; no uncommitted irreversible wizard or import commit; draft checkpoints preserved',
      kind: 'safe-return',
      to: 'APP-002',
      trigger: 'Вернуться в главное меню игрока',
    });
    expect(catalog.actions.get('CHR-005::CTA::002')).toEqual({
      from: 'CHR-005',
      guard: 'decision pending; transitionKind=CLASSIC_TO_90; no abandonment yet',
      kind: 'normative',
      to: 'CHR-028',
      trigger: 'Рассмотреть отказ и распределение 90',
    });
    expect(catalog.actions.get('CHR-006::CTA::002')).toEqual({
      from: 'CHR-006',
      guard: 'transitionKind=ADVENTUROUS_TO_SECOND; first set not yet abandoned',
      kind: 'normative',
      to: 'CHR-028',
      trigger: 'Рассмотреть необратимый переход ко второй попытке',
    });
    expect(catalog.actions.get('CHR-007::CTA::002')).toEqual({
      from: 'CHR-007',
      guard: 'transitionKind=ADVENTUROUS_TO_85; second set not yet abandoned',
      kind: 'normative',
      to: 'CHR-028',
      trigger: 'Рассмотреть отказ и распределение 85',
    });
    expect(catalog.actions.get('CHR-008::CTA::002')).toEqual({
      from: 'CHR-008',
      guard: 'attemptIndex<5; transitionKind=ALL_OR_NOTHING_NEXT; current set not yet abandoned',
      kind: 'normative',
      to: 'CHR-028',
      trigger: 'Рассмотреть необратимый переход к следующей попытке',
    });
  });

  it.each([
    [CHR_002_FORM_ID, CHR_002_ROUTE, CHR_002_REQUIRED_FIELDS, 'screen'],
    [CHR_003_FORM_ID, CHR_003_ROUTE, CHR_003_REQUIRED_FIELDS, 'screen'],
    [CHR_004_FORM_ID, CHR_004_ROUTE, CHR_004_REQUIRED_FIELDS, 'screen'],
    [CHR_005_FORM_ID, CHR_005_ROUTE, CHR_005_REQUIRED_FIELDS, 'screen'],
    [CHR_006_FORM_ID, CHR_006_ROUTE, CHR_006_REQUIRED_FIELDS, 'screen'],
    [CHR_007_FORM_ID, CHR_007_ROUTE, CHR_007_REQUIRED_FIELDS, 'screen'],
    [CHR_008_FORM_ID, CHR_008_ROUTE, CHR_008_REQUIRED_FIELDS, 'screen'],
    [CHR_009_FORM_ID, CHR_009_ROUTE, CHR_009_REQUIRED_FIELDS, 'screen'],
    [CHR_010_FORM_ID, CHR_010_ROUTE, CHR_010_REQUIRED_FIELDS, 'screen'],
    [CHR_011_FORM_ID, CHR_011_ROUTE, CHR_011_REQUIRED_FIELDS, 'screen'],
    [CHR_012_FORM_ID, CHR_012_ROUTE, CHR_012_REQUIRED_FIELDS, 'screen'],
    [CHR_013_FORM_ID, CHR_013_ROUTE, CHR_013_REQUIRED_FIELDS, 'screen'],
    [CHR_014_FORM_ID, CHR_014_ROUTE, CHR_014_REQUIRED_FIELDS, 'screen'],
    [CHR_015_FORM_ID, CHR_015_ROUTE, CHR_015_REQUIRED_FIELDS, 'screen'],
    [CHR_016_FORM_ID, CHR_016_ROUTE, CHR_016_REQUIRED_FIELDS, 'screen'],
    [CHR_017_FORM_ID, CHR_017_ROUTE, CHR_017_REQUIRED_FIELDS, 'screen'],
    [CHR_019_FORM_ID, CHR_019_ROUTE, CHR_019_REQUIRED_FIELDS, 'screen'],
    [CHR_020_FORM_ID, CHR_020_ROUTE, CHR_020_REQUIRED_FIELDS, 'screen'],
    [CHR_028_FORM_ID, CHR_028_ROUTE, CHR_028_REQUIRED_FIELDS, 'dialog'],
    [CHR_036_FORM_ID, CHR_036_ROUTE, CHR_036_REQUIRED_FIELDS, 'screen'],
    [CHR_041_FORM_ID, CHR_041_ROUTE, CHR_041_REQUIRED_FIELDS, 'screen'],
  ] as const)(
    'rejects a one-literal requiredFields drift for %s',
    (formId, route, requiredFields, formType) => {
      expect(() =>
        assertScreenContract(forms, formId, requiredFields, route, formType),
      ).not.toThrow();

      const driftedFields: string[] = [...requiredFields];
      driftedFields[0] = `${requiredFields[0]}-drift`;
      expect(() => assertScreenContract(forms, formId, driftedFields, route, formType)).toThrow(
        `${formId} does not match its source-owned player ${formType} contract`,
      );
    },
  );

  it('projects the canonical device-owned APP-004 library by lifecycle', () => {
    const result = projectApp004(catalog, 'player', {
      libraryEntries: [
        { lifecycleState: 'EXPORTED', localCharacterId: 'final-b' },
        { lifecycleState: 'DRAFT', localCharacterId: 'draft-c' },
        { lifecycleState: 'DELETED', localCharacterId: 'deleted' },
        { lifecycleState: 'VALID', localCharacterId: 'draft-a' },
        { lifecycleState: 'FINAL', localCharacterId: 'final-a' },
        { lifecycleState: 'VARIANT', localCharacterId: 'draft-b' },
      ],
      localCharacterLibraryRevision: 4,
      projectionRevision: 9,
      stateRevision: 7,
    });
    expect(result).toEqual({
      ok: true,
      projection: {
        campaignAuthority: false,
        draftCharacterIds: ['draft-a', 'draft-b', 'draft-c'],
        finalCharacterIds: ['final-a', 'final-b'],
        handoffIdOrNull: null,
        handoffReceiptIdOrNull: null,
        launchContext: 'PLAYER_MENU',
        localCharacterLibraryRevision: 4,
        localOwnerIdOrNull: null,
        projectionRevision: 9,
        returnContext: 'PLAYER_MENU',
        stateRevision: 7,
      },
    });
  });

  it('refuses role disclosure and malformed APP-004 library membership', () => {
    const denied = projectApp004(catalog, 'gm', {
      libraryEntries: [],
      localCharacterLibraryRevision: 0,
      projectionRevision: 1,
      stateRevision: 0,
    });
    expect(denied).toEqual({
      ok: false,
      refusal: {
        allowedRoles: ['player'],
        formId: 'APP-004',
        kind: 'ROLE_NOT_ALLOWED',
        requestedRole: 'gm',
      },
    });
    expect(JSON.stringify(denied)).not.toContain('draftCharacterIds');

    const values = {
      localCharacterLibraryRevision: 0,
      projectionRevision: 1,
      stateRevision: 0,
    } as const;
    expect(() =>
      projectApp004(catalog, 'player', {
        ...values,
        libraryEntries: [
          { lifecycleState: 'DRAFT', localCharacterId: 'duplicate' },
          { lifecycleState: 'FINAL', localCharacterId: 'duplicate' },
        ],
      }),
    ).toThrow('duplicate localCharacterId "duplicate"');
    expect(() =>
      projectApp004(catalog, 'player', {
        ...values,
        libraryEntries: [{ lifecycleState: 'UNKNOWN', localCharacterId: 'character' }],
      }),
    ).toThrow('unrecognized lifecycle state "UNKNOWN"');
    expect(() =>
      projectApp004(catalog, 'player', {
        ...values,
        libraryEntries: [],
        localCharacterLibraryRevision: -1,
      }),
    ).toThrow('non-negative safe integer');
  });

  it('fully projects APP-001 for player without placeholder fields', () => {
    const result = projectAppForm(catalog, 'player', 'APP-001');
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.refusal));
    expect(Object.keys(result.projection).sort()).toEqual([
      'baselineCompatibility',
      'bootState',
      'buildVersion',
      'formId',
      'integrityStatus',
    ]);
  });

  it('builds the role-neutral APP-001 bootstrap through an explicit field filter', () => {
    const sourceWithFutureRoleData = {
      ...catalog,
      app001: { ...catalog.app001, gmOnlyFutureField: 'must not cross bootstrap boundary' },
    } satisfies AppProjectionCatalog;

    expect(projectApp001Bootstrap(sourceWithFutureRoleData)).toEqual(catalog.app001);
    expect(projectApp001Bootstrap(sourceWithFutureRoleData)).not.toHaveProperty(
      'gmOnlyFutureField',
    );
  });

  it('refuses APP-002 through APP-011 with their exact artifact fields', () => {
    for (const formId of APP_FORM_IDS.slice(1)) {
      const source = forms[formId];
      if (source === undefined) throw new Error(`missing source form ${formId}`);
      const role = source.roles[0];
      if (role !== 'player' && role !== 'gm') throw new Error(`invalid source role for ${formId}`);
      const result = projectAppForm(catalog, role, formId);
      expect(result, formId).toEqual({
        ok: false,
        refusal: {
          formId,
          kind: 'MISSING_REQUIRED_FIELDS',
          missingRequiredFields: source.requiredFields,
        },
      });
    }
  });

  it('does not disclose fields from forms unavailable to the requested role', () => {
    const denied = [
      { allowedRoles: ['gm'], formId: 'APP-005', requestedRole: 'player' },
      { allowedRoles: ['gm'], formId: 'APP-011', requestedRole: 'player' },
      { allowedRoles: ['player'], formId: 'APP-002', requestedRole: 'gm' },
      { allowedRoles: ['player'], formId: 'APP-004', requestedRole: 'gm' },
    ] as const;
    for (const { allowedRoles, formId, requestedRole } of denied) {
      const result = projectAppForm(catalog, requestedRole, formId);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`${formId} unexpectedly projected`);
      expect(result.refusal).toEqual({
        allowedRoles,
        formId,
        kind: 'ROLE_NOT_ALLOWED',
        requestedRole,
      });
      const serialized = JSON.stringify(result.refusal);
      const source = forms[formId];
      if (source === undefined) throw new Error(`missing source form ${formId}`);
      for (const field of source.requiredFields) {
        expect(serialized).not.toContain(field);
      }
    }
  });

  it('rejects an unknown form instead of treating it as an empty APP form', () => {
    const unknownFormId = `${'APP-'}999`;
    expect(projectAppForm(catalog, 'player', unknownFormId)).toEqual({
      ok: false,
      refusal: { kind: 'UNKNOWN_FORM', requestedFormId: unknownFormId },
    });
  });
});
