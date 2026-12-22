import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { encodeHostMessageV2 } from '@shared/wire-v2-codec.js';
import { loadProtocolVocabulary } from './protocol-vocabulary.js';
import {
  CHR_002_SET_DECIDE_ACTION_KEYS,
  CHR_009_CHECKPOINT_ACTION_KEYS,
  CHR_011_SET_DECIDE_ACTION_KEYS,
} from './projections/chr.js';
import type { ProtocolVocabulary } from '@shared/wire-protocol.js';
import type {
  AddressableRouteTemplate,
  ProjectionSnapshotV2Message,
  WireV2Vocabulary,
} from '@shared/wire-v2-protocol.js';

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('host protocol vocabulary implemented presentation support', () => {
  let vocabulary: ProtocolVocabulary & WireV2Vocabulary;

  beforeAll(async () => {
    vocabulary = await loadProtocolVocabulary(PROJECT_ROOT);
  });

  it('publishes local seat management on its inherited campaign and the seat chooser as a component', () => {
    const route = '/master/campaigns/:campaignId/campaign/cmp-009';
    const binding = {
      parameterIndex: 0,
      source: 'inherited' as const,
      value: '00000000-0000-4000-8000-000000000001',
    };
    expect(vocabulary.isPresentedForm('CMP-009', 'screen', route, [binding])).toBe(true);
    expect(vocabulary.isPresentedForm('CMP-009', 'screen', route, [])).toBe(false);
    expect(
      vocabulary.isPresentedForm('CMP-009', 'screen', route, [
        { ...binding, source: 'client-selected' },
      ]),
    ).toBe(false);
    expect(vocabulary.isPresentedForm('PLY-028', 'component', '@component/ply-028', [])).toBe(true);
    expect(
      vocabulary.isPresentedForm('PLY-028', 'component', '@component/ply-028', [binding]),
    ).toBe(false);
  });

  it('publishes exact ENM017 and monster child campaign routes with inherited bindings and source actions', () => {
    const campaignId = '00000000-0000-4000-8000-000000000001';
    const route = '/master/campaigns/:campaignId/enemy-catalog/enm-017';
    const inherited = [{ parameterIndex: 0, source: 'inherited' as const, value: campaignId }];
    const frame: ProjectionSnapshotV2Message = {
      messageType: 'projection.snapshot',
      protocolVersion: 2,
      projectionRole: 'gm',
      revisions: { stateRevision: 1, projectionRevision: 1, actorVisibilityRevision: 0 },
      presentation: {
        assignment: { reason: 'FORM_ACTION', correlationId: campaignId },
        base: {
          formId: 'ENM-017',
          formType: 'screen',
          routeTemplate: route,
          routeBindings: inherited,
          availableActionKeys: ['ENM-017::CTA::004'],
          roleFilteredPayload: {},
        },
        layers: [],
      },
    };
    // This generic encoder proves route publication only; actual enemy DTO/source checks are separate.
    expect(vocabulary.isPresentedForm('ENM-017', 'screen', route, inherited)).toBe(true);
    expect(encodeHostMessageV2(frame, vocabulary).ok).toBe(true);
    for (const binding of [
      [],
      [{ parameterIndex: 1, source: 'inherited' as const, value: campaignId }],
      [{ parameterIndex: 0, source: 'client-selected' as const, value: campaignId }],
      [{ parameterIndex: 0, source: 'inherited' as const, value: 'navigation-unbound' }],
    ]) {
      expect(vocabulary.isPresentedForm('ENM-017', 'screen', route, binding)).toBe(false);
      expect(
        encodeHostMessageV2(
          {
            ...frame,
            presentation: {
              ...frame.presentation,
              base: { ...frame.presentation.base, routeBindings: binding },
            },
          },
          vocabulary,
        ).ok,
      ).toBe(false);
    }
    expect(vocabulary.isPresentedForm('ENM-017', 'dialog', route, inherited)).toBe(false);
    expect(
      vocabulary.isPresentedForm('ENM-017', 'screen', route.replace('017', '016'), inherited),
    ).toBe(false);
    for (const [id, actions] of [
      ['ENM-018', ['001', '002', '003', '004', '005', '006']],
      ['ENM-019', ['001', '002']],
    ] as const) {
      const childRoute = route.replace('017', id.slice(-3));
      const childFrame: ProjectionSnapshotV2Message = {
        ...frame,
        presentation: {
          ...frame.presentation,
          base: {
            ...frame.presentation.base,
            formId: id,
            routeTemplate: childRoute,
            availableActionKeys: [`${id}::CTA::${actions[0]}`],
          },
        },
      };
      expect(vocabulary.isPresentedForm(id, 'screen', childRoute, inherited)).toBe(true);
      expect(encodeHostMessageV2(childFrame, vocabulary).ok).toBe(true);
      expect(vocabulary.isPresentedForm(id, 'dialog', childRoute, inherited)).toBe(false);
      expect(vocabulary.isPresentedForm(id, 'screen', route, inherited)).toBe(false);
      for (const binding of [
        [],
        [{ parameterIndex: 1, source: 'inherited' as const, value: campaignId }],
        [{ parameterIndex: 0, source: 'client-selected' as const, value: campaignId }],
        [{ parameterIndex: 0, source: 'inherited' as const, value: 'navigation-unbound' }],
      ]) {
        expect(vocabulary.isPresentedForm(id, 'screen', childRoute, binding)).toBe(false);
        expect(
          encodeHostMessageV2(
            {
              ...childFrame,
              presentation: {
                ...childFrame.presentation,
                base: { ...childFrame.presentation.base, routeBindings: binding },
              },
            },
            vocabulary,
          ).ok,
        ).toBe(false);
      }
      for (const suffix of actions)
        expect(vocabulary.isFormActionKey(id, id + '::CTA::' + suffix)).toBe(true);
      expect(vocabulary.isFormActionKey(id, id + '::CTA::999')).toBe(false);
    }
    expect(vocabulary.isFormActionKey('ENM-017', 'ENM-017::CTA::004')).toBe(true);
    expect(vocabulary.isFormActionKey('ENM-017', 'ENM-017::CTA::999')).toBe(false);
  });

  it('accepts the exact APP-004 presentation and all source-declared action keys', () => {
    expect(vocabulary.isPresentedForm('APP-004', 'screen', '/player/characters', [])).toBe(true);
    for (let index = 1; index <= 10; index += 1) {
      const actionKey = `APP-004::CTA::${String(index).padStart(3, '0')}`;
      expect(vocabulary.isFormActionKey('APP-004', actionKey), actionKey).toBe(true);
    }
  });

  it.each(['NET-008', 'NET-009', 'NET-010'] as const)(
    'keeps published V3 peer form %s outside the generic V2 boundary',
    (formId) => {
      const routeTemplate = '/player/campaigns/:campaignId/network/' + formId.toLowerCase();
      expect(vocabulary.isPresentedForm(formId, 'screen', routeTemplate, [])).toBe(false);
      expect(
        vocabulary.isPresentedForm(formId, 'screen', routeTemplate, [
          { parameterIndex: 0, source: 'inherited', value: '00000000-0000-4000-8000-000000000001' },
        ]),
      ).toBe(false);
      expect(
        encodeHostMessageV2(
          {
            messageType: 'projection.snapshot',
            protocolVersion: 2,
            projectionRole: 'player',
            revisions: { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 },
            presentation: {
              assignment: {
                reason: 'RECONNECT',
                correlationId: '00000000-0000-4000-8000-000000000001',
              },
              base: {
                formId,
                formType: 'screen',
                routeTemplate,
                routeBindings: [],
                availableActionKeys: [],
                roleFilteredPayload: {},
              },
              layers: [],
            },
          },
          vocabulary,
        ).ok,
      ).toBe(false);
    },
  );
  it('keeps unsupported presentation variants fail-closed', () => {
    expect(vocabulary.isPresentedForm('APP-004', 'screen', '/player', [])).toBe(false);
    expect(
      vocabulary.isPresentedForm('APP-004', 'screen', '/player/characters', [
        { parameterIndex: 0, source: 'executor-allocated', value: 'character' },
      ]),
    ).toBe(false);
    expect(vocabulary.isPresentedForm('APP-003', 'screen', '/player/characters', [])).toBe(false);
    expect(vocabulary.isFormActionKey('APP-004', 'APP-004::CTA::011')).toBe(false);
  });

  it('accepts the fifteen exact inherited character routes and source action vocabularies', () => {
    const forms = [
      { actionCount: 5, formId: 'CHR-002', routeSuffix: 'chr-002' },
      { actionCount: 2, formId: 'CHR-003', routeSuffix: 'chr-003' },
      { actionCount: 1, formId: 'CHR-004', routeSuffix: 'chr-004' },
      { actionCount: 2, formId: 'CHR-005', routeSuffix: 'chr-005' },
      { actionCount: 2, formId: 'CHR-006', routeSuffix: 'chr-006' },
      { actionCount: 2, formId: 'CHR-007', routeSuffix: 'chr-007' },
      { actionCount: 2, formId: 'CHR-008', routeSuffix: 'chr-008' },
      { actionCount: 3, formId: 'CHR-009', routeSuffix: 'chr-009' },
      { actionCount: 6, formId: 'CHR-010', routeSuffix: 'chr-010' },
      { actionCount: 5, formId: 'CHR-011', routeSuffix: 'chr-011' },
      { actionCount: 3, formId: 'CHR-012', routeSuffix: 'chr-012' },
      { actionCount: 3, formId: 'CHR-013', routeSuffix: 'chr-013' },
      { actionCount: 3, formId: 'CHR-015', routeSuffix: 'chr-015' },
      { actionCount: 4, formId: 'CHR-016', routeSuffix: 'chr-016' },
      { actionCount: 5, formId: 'CHR-036', routeSuffix: 'chr-036' },
    ] as const;
    for (const { actionCount, formId, routeSuffix } of forms) {
      const route = `/player/characters/:localCharacterId/create/${routeSuffix}`;
      expect(
        vocabulary.isPresentedForm(formId, 'screen', route, [
          { parameterIndex: 0, source: 'inherited', value: 'character-draft-id' },
        ]),
        formId,
      ).toBe(true);
      for (let index = 1; index <= actionCount; index += 1) {
        const actionKey = `${formId}::CTA::${String(index).padStart(3, '0')}`;
        expect(vocabulary.isFormActionKey(formId, actionKey), actionKey).toBe(true);
      }
      expect(vocabulary.isFormActionKey(formId, `${formId}::CTA::999`), formId).toBe(false);
    }
  });

  it('accepts CHR-028 only as the zero-binding dialog layer', () => {
    expect(vocabulary.isPresentedForm('CHR-028', 'dialog', '@dialog/chr-028', [])).toBe(true);
    expect(vocabulary.isPresentedForm('CHR-028', 'screen', '@dialog/chr-028', [])).toBe(false);
    expect(
      vocabulary.isPresentedForm('CHR-028', 'dialog', '@dialog/chr-028', [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft-id' },
      ]),
    ).toBe(false);
    expect(vocabulary.isPresentedForm('CHR-028', 'dialog', '/chr-028', [])).toBe(false);
    expect(vocabulary.isFormActionKey('CHR-028', 'CHR-028::CTA::001')).toBe(true);
    expect(vocabulary.isFormActionKey('CHR-028', 'CHR-028::CTA::002')).toBe(true);
  });

  it('keeps malformed character-decision presentation variants fail-closed', () => {
    const route = '/player/characters/:localCharacterId/create/chr-016';
    expect(
      vocabulary.isPresentedForm('CHR-016', 'screen', route, [
        { parameterIndex: 0, source: 'executor-allocated', value: 'character-draft-id' },
      ]),
    ).toBe(false);
    expect(vocabulary.isPresentedForm('CHR-016', 'screen', route, [])).toBe(false);
    expect(
      vocabulary.isPresentedForm('CHR-016', 'screen', route, [
        { parameterIndex: 1, source: 'inherited', value: 'character-draft-id' },
      ]),
    ).toBe(false);
    expect(
      vocabulary.isPresentedForm('CHR-016', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value: '' },
      ]),
    ).toBe(false);
    expect(
      vocabulary.isPresentedForm('CHR-016', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft-id' },
        { parameterIndex: 1, source: 'inherited', value: 'extra' },
      ]),
    ).toBe(false);
  });

  it('accepts both exact addressable routes and validates assigned bindings', () => {
    const route =
      '/player/characters/:localCharacterId/create/chr-014/:skillId' as AddressableRouteTemplate;
    const symbiontRoute =
      '/player/characters/:localCharacterId/create/chr-018/:speciesKey' as AddressableRouteTemplate;
    const clientBinding = {
      parameterIndex: 1,
      source: 'client-selected',
      value: 'ACROBATICS',
    } as const;
    const speciesBinding = { ...clientBinding, value: 'EEL' } as const;
    expect(vocabulary.isAddressableRouteTemplate(route)).toBe(true);
    expect(vocabulary.isAddressableRouteTemplate(symbiontRoute)).toBe(true);
    expect(vocabulary.isClientRouteBindings(symbiontRoute, [speciesBinding])).toBe(true);
    expect(vocabulary.isClientRouteBindings(symbiontRoute, [clientBinding])).toBe(false);
    expect(
      vocabulary.isClientRouteBindings(symbiontRoute, [{ ...speciesBinding, value: 'UNKNOWN' }]),
    ).toBe(false);
    expect(
      vocabulary.isAddressableRouteTemplate('/player/characters/:localCharacterId/create/chr-019'),
    ).toBe(false);
    expect(vocabulary.isClientRouteBindings(route, [clientBinding])).toBe(true);
    expect(vocabulary.isClientRouteBindings(route, [])).toBe(false);
    expect(vocabulary.isClientRouteBindings(route, [clientBinding, clientBinding])).toBe(false);
    expect(vocabulary.isClientRouteBindings(route, [{ ...clientBinding, parameterIndex: 0 }])).toBe(
      false,
    );
    expect(
      vocabulary.isClientRouteBindings(route, [{ ...clientBinding, source: 'inherited' as never }]),
    ).toBe(false);
    expect(vocabulary.isClientRouteBindings(route, [{ ...clientBinding, value: 'SKL-016' }])).toBe(
      false,
    );
    expect(
      vocabulary.isPresentedForm('CHR-014', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft' },
        clientBinding,
      ]),
    ).toBe(true);
    expect(
      vocabulary.isPresentedForm('CHR-014', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft' },
        { ...clientBinding, source: 'inherited' },
      ]),
    ).toBe(false);
    expect(
      vocabulary.isPresentedForm('CHR-018', 'screen', symbiontRoute, [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft' },
        speciesBinding,
      ]),
    ).toBe(true);
    expect(
      vocabulary.isPresentedForm('CHR-018', 'screen', symbiontRoute, [
        { parameterIndex: 0, source: 'inherited', value: 'character-draft' },
        { ...speciesBinding, value: 'UNKNOWN' },
      ]),
    ).toBe(false);
    expect(vocabulary.isPresentedForm('CHR-018', 'screen', symbiontRoute, [speciesBinding])).toBe(
      false,
    );
  });

  it('recognizes both creation workflow commands and exposes implemented confirmations', () => {
    expect(vocabulary.isWorkflowCommandId('UI-CMD-CHAR-CREATION-SET-DECIDE')).toBe(true);
    expect(vocabulary.isWorkflowCommandId('UI-CMD-CHAR-CREATION-ROLL-COMMIT')).toBe(true);
    expect(vocabulary.isFormActionKey('CHR-002', 'CHR-002::CTA::001')).toBe(true);
    expect(CHR_002_SET_DECIDE_ACTION_KEYS).toEqual(['CHR-002::CTA::001']);
    expect(CHR_009_CHECKPOINT_ACTION_KEYS).toEqual(['CHR-009::CTA::001', 'CHR-009::CTA::002']);
    expect(CHR_011_SET_DECIDE_ACTION_KEYS).toEqual(['CHR-011::CTA::001']);
  });
});

describe('GM request queue route boundary', () => {
  it('admits queue and final review only at inherited campaign addresses', async () => {
    const vocabulary = await loadProtocolVocabulary(PROJECT_ROOT);
    const route = '/master/campaigns/:campaignId/network/net-017';
    const value = '00000000-0000-4000-8000-000000000001';
    expect(
      vocabulary.isPresentedForm('NET-017', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value },
      ]),
    ).toBe(true);
    expect(vocabulary.isPresentedForm('NET-017', 'screen', route, [])).toBe(false);
    expect(
      vocabulary.isPresentedForm('NET-017', 'screen', route, [
        { parameterIndex: 0, source: 'client-selected', value },
      ]),
    ).toBe(false);
    expect(
      vocabulary.isPresentedForm('NET-017', 'screen', route, [
        { parameterIndex: 0, source: 'inherited', value: 'unbound:' + value },
      ]),
    ).toBe(false);
    expect(
      vocabulary.isPresentedForm(
        'NET-018',
        'screen',
        '/master/campaigns/:campaignId/network/net-018',
        [{ parameterIndex: 0, source: 'inherited', value }],
      ),
    ).toBe(true);
    for (const bindings of [
      [],
      [{ parameterIndex: 0, source: 'client-selected' as const, value }],
      [{ parameterIndex: 0, source: 'inherited' as const, value: 'unbound:' + value }],
    ])
      expect(
        vocabulary.isPresentedForm(
          'NET-018',
          'screen',
          '/master/campaigns/:campaignId/network/net-018',
          bindings,
        ),
      ).toBe(false);
  });

  it('requires both inherited campaign and candidate bindings for NET-028', async () => {
    const vocabulary = await loadProtocolVocabulary(PROJECT_ROOT);
    const route = '/campaigns/:campaignId/imported-candidate/:candidateId/owner-link';
    const campaign = {
      parameterIndex: 0,
      source: 'inherited',
      value: '00000000-0000-4000-8000-000000000001',
    } as const;
    const candidate = {
      parameterIndex: 1,
      source: 'inherited',
      value: '00000000-0000-4000-8000-000000000002',
    } as const;
    expect(vocabulary.isPresentedForm('NET-028', 'screen', route, [campaign, candidate])).toBe(
      true,
    );
    for (const bindings of [
      [],
      [campaign],
      [candidate],
      [candidate, campaign],
      [campaign, candidate, candidate],
      [{ ...campaign, source: 'client-selected' as const }, candidate],
      [campaign, { ...candidate, source: 'client-selected' as const }],
      [{ ...campaign, value: 'unbound:' + campaign.value }, candidate],
      [campaign, { ...candidate, value: 'unbound:' + candidate.value }],
    ])
      expect(vocabulary.isPresentedForm('NET-028', 'screen', route, bindings)).toBe(false);
    expect(
      vocabulary.isPresentedForm(
        'NET-028',
        'screen',
        '/master/campaigns/:campaignId/network/net-017',
        [campaign, candidate],
      ),
    ).toBe(false);
  });
});
