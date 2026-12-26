import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionKey } from '@generated/types/atlas.js';

import {
  IMPLEMENTED_FORM_IDS,
  implementedFormActions,
  isImplementedFormId,
} from '../forms/index.js';
import type { ImplementedFormId } from '../forms/index.js';
import { createAtlasFormModel, getAtlasFormModel } from './atlas-data.js';
import type { AtlasSources } from './atlas-data.js';
import { AtlasForm } from './atlas-form.js';
import type { AtlasFormProps } from './atlas-form.js';

const reactTestGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true;

/** Exact literals are intentional: applied traceability requires every implemented form in a test. */
const TEST_IMPLEMENTED_FORM_IDS = [
  'CMP-010',
  'CMP-012',
  'CMP-013',
  'NET-028',
  'GM-002',
  'CHR-043',
  'CHR-044',
  'CHR-045',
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
  'NET-008',
  'NET-009',
  'NET-010',
  'CMP-007',
  'NET-016',
  'GM-001',
  'GRP-001',
  'CMP-008',
  'CMP-014',
  'CMP-015',
  'CMP-016',
  'NET-023',
  'PLY-001',
  'PLY-027',
  'PLY-028',
  'PLY-029',
  'PLY-030',
  'NET-027',
  'NET-006',
  'NET-007',
  'NET-018',
  'NET-019',
  'NET-020',
  'NET-021',
  'NET-022',
  'GM-019',
  'GM-020',
  'APP-001',
  'APP-002',
  'APP-003',
  'APP-004',
  'APP-005',
  'APP-006',
  'APP-007',
  'APP-008',
  'APP-009',
  'APP-010',
  'APP-011',
  'CHR-001',
  'CHR-010',
  'CHR-016',
  'CHR-036',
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
  'CMP-001',
  'CMP-002',
  'CMP-003',
  'CMP-004',
  'CMP-005',
  'CMP-006',
  'CMP-009',
  'NET-001',
  'NET-002',
  'NET-003',
  'NET-004',
  'NET-005',
  'NET-011',
  'CHR-027',
  'NET-017',
] as const satisfies readonly ImplementedFormId[];

interface MountedRoot {
  readonly container: HTMLDivElement;
  readonly root: Root;
}

const mountedRoots: MountedRoot[] = [];

afterEach(() => {
  for (const mounted of mountedRoots.splice(0)) {
    act(() => {
      mounted.root.unmount();
    });
    mounted.container.remove();
  }
});

function renderAtlas(
  formId: string,
  availableActionKeys?: readonly ActionKey[],
  playerContentOnly = false,
) {
  const onAction = vi.fn<AtlasFormProps['onAction']>();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mounted = { container, root };
  mountedRoots.push(mounted);

  act(() => {
    root.render(
      <AtlasForm
        availableActionKeys={
          availableActionKeys ??
          (isImplementedFormId(formId)
            ? implementedFormActions(formId).map((action) => action.actionKey)
            : [])
        }
        formId={formId}
        playerContentOnly={playerContentOnly}
        onAction={onAction}
      />,
    );
  });

  return { ...mounted, onAction };
}

function buttons(container: ParentNode): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('button[data-atlas-action]')];
}

function values(container: ParentNode, attribute: string): string[] {
  return [
    ...container.querySelectorAll<HTMLElement>(`[data-atlas-value=${JSON.stringify(attribute)}]`),
  ].map((element) => {
    if (element.textContent === null) {
      throw new Error(`test setup: ${attribute} value has no text`);
    }
    return element.textContent;
  });
}

function requiredElement<T extends Element>(value: T | null, label: string): T {
  if (value === null) throw new Error(`test setup: ${label} not found`);
  return value;
}

const FIXTURE_FORM_ID = 'APP-001';
const FIXTURE_ACTION = 'Synthetic action';
const FIXTURE_KIND = 'normative';

function fixtureTransition(to: 'APP-002' | 'APP-011', guard: string) {
  return {
    from: FIXTURE_FORM_ID,
    to,
    kind: FIXTURE_KIND,
    guard,
    trigger: FIXTURE_ACTION,
  };
}

function fixtureSources({
  id = FIXTURE_FORM_ID,
  type = 'screen',
  actionDefinitions = [[FIXTURE_ACTION]],
  transitions = [],
}: {
  readonly id?: string;
  readonly type?: string;
  readonly actionDefinitions?: readonly (readonly string[])[];
  readonly transitions?: readonly unknown[];
} = {}): AtlasSources {
  return {
    formsById: {
      [id]: {
        id,
        type,
        title: 'Synthetic form',
        route: '/synthetic',
        roles: ['player'],
        domain: 'Synthetic domain',
        contexts: ['synthetic'],
        states: { ready: 'Synthetic ready state' },
        requiredFields: ['syntheticField'],
        qaScenarioIds: ['synthetic-qa'],
        components: ['Synthetic slot'],
      },
    },
    requirements: actionDefinitions.map((primaryActions) => ({
      actionSteps: [{ formId: id, primaryActions: [...primaryActions] }],
    })),
    transitions: [...transitions],
  };
}

describe('atlas implemented-form renderer', () => {
  it.each(['CHR-001', 'CHR-011', 'CHR-025', 'CHR-032'])(
    'shows only the source title and signed actions for player-only %s',
    (formId) => {
      const { container } = renderAtlas(formId, [], true);
      expect(container.querySelector('h1')?.textContent).toBe(getAtlasFormModel(formId).title);
      expect(container.querySelector('[data-atlas-metadata]')).toBeNull();
      expect(container.querySelector('[data-atlas-state]')).toBeNull();
      expect(container.querySelector('[data-atlas-value]')).toBeNull();
      expect(buttons(container)).toHaveLength(0);
      expect(container.textContent).not.toMatch(/QA-FORM|Required fields|CORE-|SYM-\d/);
    },
  );
  it('registers and renders APP, CHR and both NET application families with atlas types', () => {
    expect(IMPLEMENTED_FORM_IDS).toEqual(TEST_IMPLEMENTED_FORM_IDS);

    let screens = 0;
    let dialogs = 0;
    let components = 0;
    for (const id of TEST_IMPLEMENTED_FORM_IDS) {
      const { container } = renderAtlas(id);
      const form = requiredElement(
        container.querySelector<HTMLElement>(`[data-atlas-form-id=${JSON.stringify(id)}]`),
        id,
      );

      if (form.tagName === 'MAIN') screens += 1;
      if (form.tagName === 'DIALOG') dialogs += 1;
      if (form.tagName === 'SECTION') components += 1;
    }

    // #174 adds CMP-008/016 and NET-008/009/010 screens, plus CMP-014/015/NET-023 dialogs.
    // #187 adds the eleven source-defined NPC screens; no dialog is added.
    // #255 adds the two read-only ENM catalog/card screens; no dialog is added.
    // #256 adds seven source-defined sentient V1 screens; no dialog is added.
    // #258 adds ENM-011..016; ENM-020 was already counted by #256.
    // #259 adds the delivered ENM-017 version editor screen; no dialog is added.
    // #260 adds the delivered ENM-018/019 screens; no dialog is added.
    // #266 adds the GM character panel and three character-import screens.
    // #267 adds the addressed imported-owner decision screen.
    // #269 adds the CMP-013 confirmation dialog and the CMP-012 archive screen.
    // #273 adds the read-only CMP-010 checkpoint history screen.
    expect(screens).toBe(111);
    expect(dialogs).toBe(11);
    expect(components).toBe(4);
  });

  it('renders APP-001 actions once and emits only its exact atlas transition', () => {
    const { container, onAction } = renderAtlas('APP-001');
    const actionButtons = buttons(container);

    expect(actionButtons.map((button) => button.textContent)).toEqual([
      'Игрок',
      'Мастер',
      'Повторить проверку сборки',
      'Открыть диагностику запуска',
    ]);
    const stateNames = [...container.querySelectorAll<HTMLElement>('[data-atlas-state]')].map(
      (element) => element.dataset.atlasState,
    );
    expect(stateNames).toContain('READY');
    expect(stateNames).toContain('ready');
    expect(values(container, 'declared-slot')).toContain('CTA «Игрок»');
    expect(actionButtons.filter((button) => button.textContent === 'Игрок')).toHaveLength(1);

    const player = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action="Игрок"]'),
      'APP-001 player action',
    );
    act(() => {
      player.click();
    });

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0]?.[0]).toEqual({
      actionKey: 'APP-001::CTA::001',
      formId: 'APP-001',
      label: 'Игрок',
    });
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).not.toBeNull();

    const retry = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action="Повторить проверку сборки"]'),
      'APP-001 retry action',
    );
    act(() => {
      retry.click();
    });
    expect(onAction).toHaveBeenLastCalledWith({
      actionKey: 'APP-001::CTA::003',
      formId: 'APP-001',
      label: 'Повторить проверку сборки',
    });
  });

  it('requires repeated APP-004 actionSteps to agree instead of duplicating CTA', () => {
    const { container } = renderAtlas('APP-004');

    expect(buttons(container).map((button) => button.textContent)).toEqual([
      'Открыть «Создание персонажа: идентичность»',
      'Открыть «Выбор локального профиля и места»',
      'Открыть «Проверка совместимости сохранения»',
      'Открыть «Подтверждение выхода»',
      'Открыть «Создание персонажа: идентичность»',
      'Открыть «Создание персонажа: идентичность»',
      'Вернуться в главное меню игрока',
      'Импортировать персонажа',
      'Проверить выбранные неназначенные листы',
      'Отменить выбор неназначенных листов',
    ]);
  });

  it('renders no action when the host supplies an empty availableActionKeys list', () => {
    const { container } = renderAtlas('APP-005', []);

    expect(buttons(container)).toHaveLength(0);
    expect(container.querySelector('[data-atlas-actions="available-empty"]')).not.toBeNull();
    expect(values(container, 'declared-slot')).toEqual([
      'Создать кампанию',
      'Открыть draft',
      'Продолжить/recover host',
      'Immutable archives',
      'Возврат в APP-011',
    ]);
  });

  it('renders CHR-001 as incomplete when the host supplies no executable action', () => {
    const { container, onAction } = renderAtlas('CHR-001', []);

    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).not.toBeNull();
    expect(values(container, 'required-field')).toHaveLength(12);
    expect(container.querySelector('[data-atlas-state="IDENTITY_INCOMPLETE"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-001::CTA::001"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-001::CTA::002"]')).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });

  it('renders only the three source-ordered CHR-010 selectors supplied by the host', () => {
    const { container } = renderAtlas('CHR-010', [
      'CHR-010::CTA::004',
      'CHR-010::CTA::005',
      'CHR-010::CTA::006',
    ]);

    expect(values(container, 'required-field')).toHaveLength(8);
    expect(buttons(container).map((button) => button.textContent)).toEqual([
      'Выбрать Единого',
      'Выбрать Вольного',
      'Выбрать Чистого',
    ]);
  });

  it.each([
    ['CHR-016', ['CHR-016::CTA::003', 'CHR-016::CTA::004']],
    ['CHR-036', ['CHR-036::CTA::004', 'CHR-036::CTA::005']],
    ['CHR-002', ['CHR-002::CTA::003', 'CHR-002::CTA::004', 'CHR-002::CTA::005']],
  ] as const)('renders the source-ordered initial %s selectors', (formId, actionKeys) => {
    const { container } = renderAtlas(formId, actionKeys);

    expect(buttons(container).map((button) => button.dataset.atlasActionKey)).toEqual(actionKeys);
  });

  it('keeps dialog routes and required-field notation as inert atlas text', () => {
    for (const id of ['APP-007', 'APP-008'] as const) {
      const { container } = renderAtlas(id);
      expect(container.querySelector('dialog[open]')).not.toBeNull();
      expect(container.querySelector('a')).toBeNull();
    }

    const dialog = mountedRoots.at(-2);
    if (dialog === undefined) throw new Error('test setup: APP-007 root not found');
    expect(dialog.container.textContent).toContain('@dialog/app-007');
    expect(values(dialog.container, 'required-field')).toContain('originatingCommandId/requestId');

    const { container } = renderAtlas('APP-003');
    expect(values(container, 'required-field')).toContain('selectedCandidateIds[0..3]');
    expect(container.querySelector('input')).toBeNull();
  });

  it('matches the artifact-derived APP action and transition totals', () => {
    const appIds = TEST_IMPLEMENTED_FORM_IDS.filter((id) => id.startsWith('APP-'));
    expect(appIds).toEqual([
      'APP-001',
      'APP-002',
      'APP-003',
      'APP-004',
      'APP-005',
      'APP-006',
      'APP-007',
      'APP-008',
      'APP-009',
      'APP-010',
      'APP-011',
    ]);
    const models = appIds.map((id) => getAtlasFormModel(id));
    const actions = models.flatMap((model) => model.actions.items);

    // Atlas primary actions from requirements.json join transitions on (from, trigger).
    expect(actions).toHaveLength(54);
    expect(actions.filter((action) => action.transition !== null)).toHaveLength(44);
    expect(actions.filter((action) => action.transition === null)).toHaveLength(10);
    const proof = getAtlasFormModel('APP-010').actions.items.filter(
      (action) => action.label === 'Подтвердить историю экспорта',
    );
    expect(proof).toHaveLength(1);
    expect(proof[0]?.transition).toMatchObject({
      from: 'APP-010',
      to: 'APP-010',
      kind: 'workflow-command',
    });
    expect(
      renderAtlas('APP-010', []).container.querySelector(
        '[data-atlas-action-key="APP-010::CTA::006"]',
      ),
    ).toBeNull();
    const reentry = getAtlasFormModel('APP-003').actions.items.filter(
      (action) => action.label === 'Передать устройство владельцу сохранённой библиотеки',
    );
    expect(reentry).toHaveLength(1);
    expect(reentry[0]?.transition).toMatchObject({ from: 'APP-003', to: 'PLY-030' });
    const { container } = renderAtlas('APP-003', []);
    expect(container.querySelector('[data-atlas-action-key="APP-003::CTA::015"]')).toBeNull();
  });

  it('fails closed for a form absent from the atlas', () => {
    expect(() => getAtlasFormModel('unknown-form')).toThrow(
      'form "unknown-form" is absent from forms-by-id.json',
    );
  });

  it.each(['overlay', 'banner', 'component', 'specification'])(
    'rejects the unimplemented %s form type explicitly',
    (type) => {
      expect(() => createAtlasFormModel(FIXTURE_FORM_ID, fixtureSources({ type }))).toThrow(
        `unsupported type "${type}"`,
      );
    },
  );

  it('rejects a known source record outside the implemented APP allowlist', () => {
    const otherForm = 'other-form';
    expect(() => createAtlasFormModel(otherForm, fixtureSources({ id: otherForm }))).toThrow(
      'form "other-form" is not implemented',
    );
  });

  it('rejects an atlas form outside the implemented allowlist and lists the boundary', () => {
    expect(() => getAtlasFormModel('NET-024')).toThrow(
      `form "NET-024" is not implemented; implemented forms: ${TEST_IMPLEMENTED_FORM_IDS.join(', ')}`,
    );
  });

  it('rejects conflicting repeated actionSteps instead of merging them', () => {
    expect(() =>
      createAtlasFormModel(
        FIXTURE_FORM_ID,
        fixtureSources({ actionDefinitions: [[FIXTURE_ACTION], ['Different action']] }),
      ),
    ).toThrow('declares conflicting primaryActions for APP-001');
  });

  it('rejects two exact destinations for one CTA as ambiguous', () => {
    expect(() =>
      createAtlasFormModel(
        FIXTURE_FORM_ID,
        fixtureSources({
          transitions: [
            fixtureTransition('APP-002', 'first synthetic guard'),
            fixtureTransition('APP-011', 'second synthetic guard'),
          ],
        }),
      ),
    ).toThrow('ambiguous transition for form APP-001');
  });
});
