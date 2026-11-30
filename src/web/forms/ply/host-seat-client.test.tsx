import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_SEAT_ACK,
  HOST_OWNER_PROFILE_CREATE,
  HOST_OWNER_BIND_FINALS,
} from '@shared/host-seat.js';
import type { HostSeatView } from '@shared/host-seat.js';
import { CampaignLobbyFields } from '../net/admission-fields.js';
import lobby from '../../../../tests/fixtures/campaign-lobby-owner.json';
import {
  checkedHostView,
  HOST_DELIVERY_STORAGE,
  hostAckDelivery,
  hostAckReceipt,
  hostBindingPayload,
  hostBindingWitness,
  matchesBindingReceipt,
  matchesBindingSelector,
  matchesHostRecipient,
  readHostDelivery,
  writeHostDelivery,
} from './host-seat-client.js';
import { HostSeatPanel } from './host-seat-panel.js';

const id = (n: number) => '00000000-0000-4000-8000-' + n.toString().padStart(12, '0');
const vector = (n: number) => ({
  projectionRevision: n,
  actorVisibilityRevision: n,
  stateRevision: n,
});
const profile = { targetLocalOwnerId: id(1), targetProfileLabel: 'Получатель' };
const curtain = {
  hostSeatView: 'CURTAIN',
  handoffId: id(2),
  signedReturnContext: 'signed-binding',
  target: { kind: 'CANDIDATE', ...profile },
  decision: 'ACTIVATE_TARGET',
  revision: 3,
} as const satisfies HostSeatView;
const active = {
  hostSeatView: 'ACTIVE',
  revision: 4,
  target: curtain.target,
  receiptId: id(4),
  contextId: id(5),
  networkScopeIdOrNull: null,
} as const satisfies HostSeatView;
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('single-computer GM handoffs', () => {
  const descriptor = {
    sourceUuid: id(21),
    finalSnapshotVersion: 1,
    metadataRevision: 3,
    candidateSnapshotChecksum: 'a'.repeat(64),
  };
  const selectorCurtain = {
    ...curtain,
    target: { kind: 'SELECTOR', ...profile },
    bindingPhase: 'SELECTOR',
  } as const;
  const confirmation = {
    hostSeatView: 'BIND_CONFIRM',
    revision: 5,
    profile,
    rows: [{ ...descriptor, name: 'Исходный лист' }],
    installationId: 'b'.repeat(64),
    deviceId: id(19),
    selectorHandoffReceiptId: id(4),
    signedReturnContext: 'signed-selector-context',
    selectionRevision: 5,
  } as const;

  it('renders existing owner library reentry only from the selected profile offer', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const setup = {
      hostSeatView: 'SETUP',
      revision: 9,
      bindingExisting: true,
      profiles: [profile, { ...profile, targetLocalOwnerId: id(9) }],
      selectedProfileOrNull: profile,
    } as const;
    const action = 'APP-003::CTA::015';
    for (const invalid of [
      { ...setup, selectedProfileOrNull: null },
      {
        hostSeatView: 'SETUP',
        revision: setup.revision,
        profiles: setup.profiles,
        selectedProfileOrNull: profile,
      },
      { ...setup, ownedFinalCount: 2 },
      { ...setup, selectedSourceUuids: [id(21)] },
    ])
      expect(() => checkedHostView(invalid, 'APP-003', [action], [HOST_SEAT_ACK])).toThrow();
    expect(() =>
      checkedHostView(setup, 'APP-003', ['APP-003::CTA::013', action], [HOST_SEAT_ACK]),
    ).toThrow();
    const view = checkedHostView(setup, 'APP-003', [action], [HOST_SEAT_ACK]);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      const render = (offered: boolean) =>
        act(() =>
          root.render(
            <HostSeatPanel
              formId="APP-003"
              view={view}
              actions={offered ? [action] : []}
              enabled={true}
              getConnection={() => null}
            />,
          ),
        );
      render(true);
      expect(
        container.querySelector('[data-atlas-action-key="APP-003::CTA::015"]')?.textContent,
      ).toContain('Передать устройство владельцу сохранённой библиотеки');
      expect(container.textContent).toContain(profile.targetLocalOwnerId);
      expect(container.textContent).not.toContain(id(21));
      render(false);
      expect(container.querySelector('[data-atlas-action-key="APP-003::CTA::015"]')).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it('binds only the displayed versions under this selector receipt, even for identical profile labels', () => {
    const ack = hostAckDelivery(selectorCurtain, vector(3), id(3));
    const receipt = {
      commandId: id(3),
      receiptId: id(4),
      revisions: vector(4),
      result: { receiptId: id(4), handoffId: id(2), decision: 'ACTIVATE_TARGET' },
    };
    const selector = hostAckReceipt(ack, receipt);
    expect(matchesBindingSelector(selector, confirmation)).toBe(true);
    expect(
      matchesBindingSelector(selector, { ...confirmation, selectorHandoffReceiptId: id(10) }),
    ).toBe(false);
    expect(
      matchesBindingSelector(selector, {
        ...confirmation,
        profile: { ...profile, targetLocalOwnerId: id(20) },
      }),
    ).toBe(false);
    expect(
      matchesBindingSelector(
        hostAckReceipt(hostAckDelivery(curtain, vector(3), id(3)), receipt),
        confirmation,
      ),
    ).toBe(false);
    const payload = hostBindingPayload(confirmation, id(5), vector(5));
    expect(payload).toEqual({
      ...profile,
      commandId: id(5),
      installationId: 'b'.repeat(64),
      deviceId: id(19),
      selectorHandoffReceiptId: id(4),
      signedReturnContext: 'signed-selector-context',
      selectionRevision: 5,
      stateRevision: 5,
      projectionRevision: 5,
      selectedFinals: [descriptor],
    });
    const witness = hostBindingWitness(payload);
    const result = {
      ...profile,
      bindingReceiptId: id(6),
      grantId: id(7),
      pendingContinuationId: id(8),
      selectedFinals: [descriptor],
    };
    const binding = { commandId: id(5), receiptId: id(6), revisions: vector(6), result };
    expect(matchesBindingReceipt(witness, binding)).toBe(true);
    for (const changed of [
      { ...binding, receiptId: id(9) },
      { ...binding, revisions: vector(7) },
      { ...binding, result: { ...result, targetLocalOwnerId: id(9) } },
      {
        ...binding,
        result: { ...result, selectedFinals: [{ ...descriptor, metadataRevision: 2 }] },
      },
    ])
      expect(matchesBindingReceipt(witness, changed)).toBe(false);
    expect(JSON.stringify(witness)).not.toContain(descriptor.sourceUuid);
    expect(() =>
      checkedHostView(confirmation, 'APP-003', ['APP-003::CTA::008'], [HOST_SEAT_ACK]),
    ).toThrow();
    expect(
      checkedHostView(
        confirmation,
        'APP-003',
        ['APP-003::CTA::008'],
        [HOST_SEAT_ACK, HOST_OWNER_BIND_FINALS],
      ),
    ).toEqual(confirmation);
    expect(() =>
      checkedHostView(selectorCurtain, 'PLY-030', ['PLY-030::CTA::004'], [HOST_SEAT_ACK]),
    ).toThrow();
  });

  it('shows the exact binding and its consequences, then removes all selected originals at the target curtain', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div'),
      root = createRoot(container);
    const render = (formId: string, view: HostSeatView) =>
      act(() =>
        root.render(
          <HostSeatPanel
            key={view.hostSeatView}
            formId={formId}
            view={view}
            actions={[]}
            enabled={true}
            getConnection={() => null}
          />,
        ),
      );
    try {
      render('APP-003', confirmation);
      expect(container.textContent).toContain(confirmation.rows[0].name);
      expect(container.textContent).toContain(descriptor.sourceUuid);
      expect(container.textContent).toContain(profile.targetLocalOwnerId);
      expect(container.textContent).toContain('исчезнут из общей библиотеки');
      expect(container.textContent).toContain('отдельная заявка');
      render('PLY-030', { ...curtain, bindingPhase: 'TARGET' });
      expect(container.innerHTML).not.toContain(descriptor.sourceUuid);
      expect(container.innerHTML).not.toContain(confirmation.rows[0].name);
      expect(container.textContent).toContain(profile.targetLocalOwnerId);
    } finally {
      act(() => root.unmount());
    }
  });

  it.each(['acknowledged', 'native'] as const)(
    'fetches protected GM art only with the current grant and revokes its blob on handoff (%s)',
    async (grant) => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      const projection = { ...lobby.gmBeforeStart, campaignArtChecksumOrNull: '0'.repeat(64) };
      const key = 'a'.repeat(64),
        receiptId = id(10),
        revoke = vi.fn();
      if (grant === 'acknowledged')
        writeHostDelivery({
          kind: 'ACTIVE',
          key,
          receiptId,
          targetFingerprint: 'e'.repeat(64),
          revision: 4,
        });
      const fetch = vi.fn(() =>
        Promise.resolve(
          new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
        ),
      );
      vi.stubGlobal('fetch', fetch);
      const nativeFetch = vi.fn((_url: URL, _signal: AbortSignal) =>
        Promise.resolve(new Response(new Uint8Array([1, 2, 3]))),
      );
      class ObjectUrls extends URL {
        static override createObjectURL() {
          return 'blob:private-campaign-art';
        }
        static override revokeObjectURL(value: string) {
          revoke(value);
        }
      }
      vi.stubGlobal('URL', ObjectUrls);
      const container = document.createElement('div'),
        root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <CampaignLobbyFields
              formId="NET-016"
              projection={projection}
              managedReceiptId={grant === 'acknowledged' ? receiptId : null}
              fetchNativeArtwork={grant === 'native' ? nativeFetch : null}
              onTimeChange={() => undefined}
            />,
          );
          await Promise.resolve();
        });
        const url = new URL(
          '/campaign-art/' + projection.contextId + '/' + projection.campaignArtChecksumOrNull,
          window.location.href,
        );
        if (grant === 'native') {
          const ordinary = container.querySelector('img[alt="Арт кампании"]');
          expect(ordinary?.getAttribute('src')).toBe(url.pathname);
          expect(nativeFetch).not.toHaveBeenCalled();
          await act(async () => {
            ordinary!.dispatchEvent(new Event('error'));
            await Promise.resolve();
          });
          expect(nativeFetch).toHaveBeenCalledWith(url, expect.any(AbortSignal));
          expect(fetch).not.toHaveBeenCalled();
        } else
          expect(fetch).toHaveBeenCalledWith(
            url,
            expect.objectContaining({
              cache: 'no-store',
              redirect: 'error',
              headers: { Authorization: 'Bearer ' + key },
            }),
          );
        expect(container.querySelector('img[alt="Арт кампании"]')?.getAttribute('src')).toBe(
          'blob:private-campaign-art',
        );
        expect(container.innerHTML).not.toContain(key);
        act(() =>
          root.render(
            <HostSeatPanel
              formId="PLY-030"
              actions={[]}
              enabled={true}
              view={curtain}
              getConnection={() => null}
            />,
          ),
        );
        expect(revoke).toHaveBeenCalledWith('blob:private-campaign-art');
        if (grant === 'native') expect(nativeFetch.mock.calls[0]![1].aborted).toBe(true);
        expect(container.querySelector('img')).toBeNull();
      } finally {
        act(() => root.unmount());
      }
    },
  );
  it('keeps only a browser-bound exact ACK until its matching terminal, including response loss', () => {
    const pending = hostAckDelivery(curtain, vector(3), id(3));
    const other = hostAckDelivery(curtain, vector(3), id(3));
    expect(other.key).not.toBe(pending.key);
    expect(pending.request.role).toBe('player');
    expect(
      hostAckDelivery({ ...curtain, target: { kind: 'GM' } }, vector(3), id(3)).request.role,
    ).toBe('gm');
    writeHostDelivery(pending);
    const raw = sessionStorage.getItem(HOST_DELIVERY_STORAGE);
    expect(raw).not.toContain(profile.targetProfileLabel);
    expect(raw).not.toContain(profile.targetLocalOwnerId);
    expect(readHostDelivery()).toEqual(pending);
    expect(matchesHostRecipient(readHostDelivery(), active)).toBe(true);
    expect(matchesHostRecipient(pending, { ...active, revision: 3 })).toBe(false);
    expect(
      matchesHostRecipient(pending, {
        ...active,
        target: { ...curtain.target, targetLocalOwnerId: id(12) },
      }),
    ).toBe(false);
    const receipt = {
      commandId: id(3),
      receiptId: id(4),
      result: { receiptId: id(4), handoffId: id(2), decision: 'ACTIVATE_TARGET' },
      revisions: vector(4),
    };
    for (const changed of [
      { ...receipt, commandId: id(12) },
      { ...receipt, receiptId: id(12) },
      { ...receipt, revisions: vector(5) },
      { ...receipt, result: { ...receipt.result, decision: 'RETURN_INITIATOR' } },
      { ...receipt, result: { ...receipt.result, unexpected: true } },
    ])
      expect(() => hostAckReceipt(pending, changed)).toThrow();
    const committed = hostAckReceipt(pending, receipt);
    writeHostDelivery(committed);
    expect(readHostDelivery()).toEqual(committed);
    expect(matchesHostRecipient(committed, active)).toBe(true);
    expect(matchesHostRecipient(committed, { ...active, receiptId: id(12) })).toBe(false);
    expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain(
      curtain.signedReturnContext,
    );
    writeHostDelivery({ kind: 'NEUTRAL' });
    expect(matchesHostRecipient(readHostDelivery(), active)).toBe(false);
  });
  it('requires source-owned actions, confirmed selected profiles and admitted seats', () => {
    const manage = {
      hostSeatView: 'MANAGE',
      revision: 2,
      seats: [],
      campaignId: id(11),
      gmContextId: id(12),
    };
    const returned = { ...manage, returnedProfiles: [profile] };
    expect(checkedHostView(returned, 'CMP-009', ['CMP-009::CTA::004'], [HOST_SEAT_ACK])).toEqual(
      returned,
    );
    expect(() =>
      checkedHostView(manage, 'CMP-009', ['CMP-009::CTA::004'], [HOST_SEAT_ACK]),
    ).toThrow();
    expect(() => checkedHostView(returned, 'CMP-009', [], [HOST_SEAT_ACK])).toThrow();
    const fullAdmission = {
      hostSeatView: 'ADMISSION',
      revision: 2,
      profile,
      selectedSourceUuids: [id(31), id(32), id(33)],
    };
    expect(() =>
      checkedHostView(fullAdmission, 'APP-003', ['APP-003::CTA::001'], [HOST_SEAT_ACK]),
    ).toThrow();
    const switcher = { hostSeatView: 'SWITCH', revision: 7 };
    expect(checkedHostView(switcher, 'PLY-027', ['PLY-027::CTA::004'], [HOST_SEAT_ACK])).toEqual(
      switcher,
    );
    expect(() =>
      checkedHostView(switcher, 'PLY-027', ['PLY-027::CTA::003'], [HOST_SEAT_ACK]),
    ).toThrow();
    const setup = {
      hostSeatView: 'SETUP',
      revision: 1,
      profiles: [profile],
      selectedProfileOrNull: null,
    };
    expect(() =>
      checkedHostView(setup, 'APP-003', ['APP-003::CTA::013'], [HOST_SEAT_ACK]),
    ).toThrow();
    expect(() =>
      checkedHostView(setup, 'APP-003', ['APP-003::CTA::011'], [HOST_SEAT_ACK]),
    ).toThrow();
    expect(
      checkedHostView(
        setup,
        'APP-003',
        ['APP-003::CTA::011', 'APP-003::CTA::012'],
        [HOST_SEAT_ACK, HOST_OWNER_PROFILE_CREATE],
      ),
    ).toEqual(setup);
    expect(() =>
      checkedHostView(
        { ...setup, selectedProfileOrNull: { ...profile, targetLocalOwnerId: id(20) } },
        'APP-003',
        [],
        [HOST_SEAT_ACK],
      ),
    ).toThrow();
    expect(() =>
      checkedHostView(
        { hostSeatView: 'ROSTER', revision: 2, seats: [], activeSeatIdOrNull: null },
        'PLY-028',
        ['PLY-028::CTA::003'],
        [HOST_SEAT_ACK],
      ),
    ).toThrow();
    expect(() =>
      checkedHostView(
        { ...curtain, privateSheet: 'other sheet' },
        'PLY-030',
        ['PLY-030::CTA::001'],
        [HOST_SEAT_ACK],
      ),
    ).toThrow();
    const admission = { hostSeatView: 'ADMISSION', revision: 2, profile, selectedSourceUuids: [] };
    expect(() =>
      checkedHostView(admission, 'APP-003', ['APP-003::CTA::009'], [HOST_SEAT_ACK]),
    ).toThrow();
    expect(checkedHostView(admission, 'APP-003', ['APP-003::CTA::014'], [HOST_SEAT_ACK])).toEqual(
      admission,
    );
  });
  it('unmounts both private player names when displaying the neutral GM curtain', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div'),
      root = createRoot(container);
    try {
      const render = (formId: string, v: HostSeatView) =>
        act(() => {
          root.render(
            <HostSeatPanel
              formId={formId}
              actions={[]}
              view={v}
              enabled={true}
              getConnection={() => null}
            />,
          );
        });
      render('PLY-028', {
        hostSeatView: 'ROSTER',
        revision: 1,
        activeSeatIdOrNull: null,
        seats: [
          { ...profile, localControllerSeatId: id(7), ordinal: 1 },
          {
            targetLocalOwnerId: id(8),
            targetProfileLabel: 'Прежний профиль',
            localControllerSeatId: id(9),
            ordinal: 2,
          },
        ],
      });
      expect(container.textContent).toContain('Прежний профиль');
      render('PLY-030', { ...curtain, target: { kind: 'GM' } });
      expect(container.textContent).toContain('Получатель устройства: Мастер');
      expect(container.innerHTML).not.toMatch(/Прежний профиль|Получатель \(|00000000-/u);
      expect(container.querySelectorAll('input,select,button')).toHaveLength(0);
      render('PLY-030', curtain);
      expect(container.textContent).toContain(
        profile.targetProfileLabel + ' (' + profile.targetLocalOwnerId + ')',
      );
    } finally {
      act(() => root.unmount());
    }
  });
});
