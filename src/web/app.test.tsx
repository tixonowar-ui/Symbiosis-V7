import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ownerFixture from '../../tests/fixtures/campaign-lobby-owner.json';
import { NETWORK_CONTEXT_STORAGE_KEY } from './forms/net/network-application.js';
import { ORDINARY_SEAT_ACK } from '@shared/ordinary-seat.js';
import { SEAT_DELIVERY_STORAGE } from './forms/ply/ordinary-seat-client.js';
import { LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS } from '@generated/types/local-character-portraits.js';
import {
  decodeClientMessage,
  decodeClientMessageV2,
  decodeClientMessageV3,
  encodeHostMessage,
  encodeHostMessageV2,
  encodeHostMessageV3,
  WIRE_PROTOCOL_VERSION,
  WIRE_PROTOCOL_V2_VERSION,
  WIRE_PROTOCOL_V3_VERSION,
} from '@shared/index.js';
import type {
  HostToClientMessage,
  HostToClientV2Message,
  HostToClientV3Message,
  JsonObject,
  ProjectionSnapshotV2Message,
  SessionReconnectCapabilitiesV2Message,
} from '@shared/index.js';

import { App } from './app.js';
import { getAtlasFormModel } from './renderer/atlas-data.js';
import { OrdinarySeatPanel } from './forms/ply/ordinary-seat-panel.js';
import {
  MetadataFields,
  PostSaveFields,
  downloadPostSaveFile,
} from './forms/chr/post-save-fields.js';
import { WEB_PROTOCOL_VOCABULARY } from './ws-client.js';
import type { App001Projection } from './ws-client.js';

const reactTestGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true;

const DEVICE_ID = '123e4567-e89b-42d3-a456-426614174000';
const REQUEST_ID = 'reconnect-00000001000000020000000300000004';
const PLAYER_NAVIGATION_REQUEST_ID = 'navigation-00000005000000060000000700000008';
const CHARACTER_NAVIGATION_REQUEST_ID = 'navigation-000000090000000a0000000b0000000c';
const LIBRARY_NAVIGATION_REQUEST_ID = 'navigation-00000015000000160000001700000018';
const MENU_NAVIGATION_REQUEST_ID = 'navigation-000000190000001a0000001b0000001c';
const IDENTITY_CHECKPOINT_COMMAND_ID = 'command-0000000d0000000e0000000f00000010';
const IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID = 'UI-CMD-CHAR-WIZARD-CHECKPOINT';
const SET_DECIDE_WORKFLOW_COMMAND_ID = 'UI-CMD-CHAR-CREATION-SET-DECIDE';
const ROLL_COMMIT_WORKFLOW_COMMAND_ID = 'UI-CMD-CHAR-CREATION-ROLL-COMMIT';
const EMPTY_BRANCH_CACHE_HASH = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const APP_001_ACTION_KEYS = [
  'APP-001::CTA::001',
  'APP-001::CTA::002',
  'APP-001::CTA::003',
  'APP-001::CTA::004',
] as const;
const CHARACTER_DRAFT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTEXT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WIZARD_CHECKPOINT_ID = 'opaque-wizard-checkpoint';
const REVISIONS = {
  actorVisibilityRevision: 3,
  projectionRevision: 8,
  stateRevision: 5,
} as const;
const HOST_PROJECTION = {
  baselineCompatibility: {
    builtAgainstTuple: { status: 'PASS', value: 'host-tuple-36' },
    catalogVersion: { status: 'PASS', value: 'host-catalog-36' },
    registryVersion: { status: 'PASS', value: 'host-registry-36' },
  },
  bootState: 'READY',
  buildVersion: 'host-build-36',
  formId: 'APP-001',
  integrityStatus: {
    changed: [],
    missing: [],
    ok: true,
    tracked: 36,
    untracked: [],
  },
} as const satisfies App001Projection;
const APP_002_PROJECTION = {
  contextId: CONTEXT_ID,
  deviceId: DEVICE_ID,
  projectionRevision: 9,
  stateRevision: 5,
} as const;
const CHR_001_PROJECTION = {
  age: null,
  anatomyProfile: 'STANDARD_HUMANOID',
  artAssetKeyOrLocalFile: null,
  characterDraftId: CHARACTER_DRAFT_ID,
  commandId: null,
  description: null,
  draftRevision: 0,
  massApprovalStatus: 'PENDING_GM',
  massKg: null,
  name: null,
  sex: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const VALID_CHR_001_PROJECTION = {
  ...CHR_001_PROJECTION,
  age: 1,
  description: 'Подтверждённая идентичность',
  massKg: 0.1,
  name: 'Алиса',
  sex: 'FEMALE',
} as const;
const STAT_LABELS = {
  C: 'Харизма',
  D: 'Ловкость',
  I: 'Интеллект',
  M: 'Метаболизм',
  S: 'Сила',
  W: 'Мудрость',
  Z: 'Здоровье',
} as const;
const additiveModifiers = (
  entries: readonly { readonly delta: number; readonly statCode: keyof typeof STAT_LABELS }[],
) => ({
  entries: entries.map(({ delta, statCode }) => ({
    delta,
    statCode,
    statLabel: STAT_LABELS[statCode],
  })),
  kind: 'ADDITIVE_STAT_MODIFIERS' as const,
});
const noStatModifiers = { kind: 'NO_STAT_MODIFIERS' } as const;
const noGrantedSkills = { kind: 'NO_GRANTED_SKILLS' } as const;
const unitedGrantedSkills = {
  entries: [{ skillId: 'FOLLOWING_PAIN', skillLabel: 'Идущий вслед за болью' }],
  kind: 'GRANTED_SKILLS',
} as const;
const UNITED_MODE_OPTIONS = [
  {
    modeConsequences: {
      baseSymbiontSlots: 4,
      raceChoice: 'UNITED',
      raceLabel: 'Единый',
      statModifiers: additiveModifiers([
        { delta: -7, statCode: 'S' },
        { delta: -10, statCode: 'M' },
        { delta: -10, statCode: 'Z' },
      ]),
    },
    symbiontAcquisitionMode: 'MANUAL',
  },
  {
    modeConsequences: {
      baseSymbiontSlots: 4,
      raceChoice: 'UNITED',
      raceLabel: 'Единый',
      statModifiers: additiveModifiers([
        { delta: -3, statCode: 'S' },
        { delta: -6, statCode: 'M' },
        { delta: -6, statCode: 'Z' },
      ]),
    },
    symbiontAcquisitionMode: 'RANDOM',
  },
] as const;
const FREE_MODE_OPTIONS = [
  {
    modeConsequences: {
      baseSymbiontSlots: 1,
      raceChoice: 'FREE',
      raceLabel: 'Вольный',
      statModifiers: additiveModifiers([
        { delta: -2, statCode: 'S' },
        { delta: -2, statCode: 'M' },
        { delta: -2, statCode: 'Z' },
      ]),
    },
    symbiontAcquisitionMode: 'MANUAL',
  },
  {
    modeConsequences: {
      baseSymbiontSlots: 1,
      raceChoice: 'FREE',
      raceLabel: 'Вольный',
      statModifiers: noStatModifiers,
    },
    symbiontAcquisitionMode: 'RANDOM',
  },
] as const;
const RACE_CONSEQUENCE_OPTIONS = [
  {
    raceChoice: 'UNITED',
    raceConsequencesPreview: {
      allocationXpMultiplier: 1,
      baseSymbiontSlots: 4,
      classPolicy: 'NO_CLASS',
      directXpMultiplier: 1,
      grantedSkills: unitedGrantedSkills,
      raceLabel: 'Единый',
      raceStatModifiersByAcquisitionMode: {
        alternatives: UNITED_MODE_OPTIONS,
        kind: 'DEPENDS_ON_SYMBIONT_ACQUISITION_MODE',
      },
      symbiontXpPolicy: 'STANDARD_XP_AWARD',
      symbioticMonsterAllowed: true,
    },
  },
  {
    raceChoice: 'FREE',
    raceConsequencesPreview: {
      allocationXpMultiplier: 2,
      baseSymbiontSlots: 1,
      classPolicy: 'NO_CLASS',
      directXpMultiplier: 2,
      grantedSkills: noGrantedSkills,
      raceLabel: 'Вольный',
      raceStatModifiersByAcquisitionMode: {
        alternatives: FREE_MODE_OPTIONS,
        kind: 'DEPENDS_ON_SYMBIONT_ACQUISITION_MODE',
      },
      symbiontXpPolicy: 'XP_AWARD_X2',
      symbioticMonsterAllowed: false,
    },
  },
  {
    raceChoice: 'PURE',
    raceConsequencesPreview: {
      allocationXpMultiplier: 1,
      baseSymbiontSlots: 0,
      classPolicy: 'REQUIRED_PURE_CLASS',
      directXpMultiplier: 1,
      grantedSkills: noGrantedSkills,
      raceLabel: 'Чистый',
      raceStatModifiersByAcquisitionMode: { kind: 'NOT_APPLICABLE' },
      symbiontXpPolicy: 'STANDARD_XP_AWARD',
      symbioticMonsterAllowed: false,
    },
  },
] as const;
const REJECTED_SET_CONSEQUENCES = {
  creationCriticalConsequencesDiscarded: true,
  irreversible: true,
  setValuesDiscarded: true,
} as const;
const METHOD_CONSEQUENCE_OPTIONS = [
  {
    methodConsequences: {
      maximumAttempts: 1,
      rejectedSet: REJECTED_SET_CONSEQUENCES,
      terminalRule: { afterAttempt: 1, exactTotal: 90, kind: 'POINT_BUY_AFTER_REJECTION' },
    },
    statMethod: 'CLASSIC',
  },
  {
    methodConsequences: {
      maximumAttempts: 2,
      rejectedSet: REJECTED_SET_CONSEQUENCES,
      terminalRule: { afterAttempt: 2, exactTotal: 85, kind: 'POINT_BUY_AFTER_REJECTION' },
    },
    statMethod: 'ADVENTUROUS',
  },
  {
    methodConsequences: {
      maximumAttempts: 5,
      rejectedSet: REJECTED_SET_CONSEQUENCES,
      terminalRule: { attemptIndex: 5, kind: 'MANDATORY_ACCEPT' },
    },
    statMethod: 'ALL_OR_NOTHING',
  },
] as const;
const CHR_010_PROJECTION = {
  ancientOptionSerialized: false,
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  draftRevision: 0,
  raceConsequenceOptions: RACE_CONSEQUENCE_OPTIONS,
  raceChoice: null,
  raceConsequencesPreview: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_016_PROJECTION = {
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  draftRevision: 1,
  modeConsequences: null,
  modeConsequenceOptions: UNITED_MODE_OPTIONS,
  raceChoice: 'UNITED',
  symbiontAcquisitionMode: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_036_PROJECTION = {
  appliesToAllCreationRolls: true,
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  diceInputMode: null,
  draftRevision: 2,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_002_PROJECTION = {
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  draftRevision: 3,
  methodConsequences: null,
  methodConsequenceOptions: METHOD_CONSEQUENCE_OPTIONS,
  statMethod: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const BRANCH_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SET_ROLL_REQUEST_ID = 'set-roll-request-1';
const SET_ROLL_RECEIPT_ID = 'set-roll-receipt-1';
const CONFIRMATION_ROLL_REQUEST_ID = 'confirmation-roll-request-1';
const CHR_003_MANUAL_PROJECTION = {
  attemptIndex: 1,
  branchUuid: BRANCH_UUID,
  characterDraftId: CHARACTER_DRAFT_ID,
  commandId: null,
  diceInputModeSnapshot: 'MANUAL',
  draftRevision: 4,
  facesOrManualInputs: [null, null, null, null, null, null, null],
  naturalCriticalQueue: [],
  setRollReceiptId: null,
  setRollRequestId: SET_ROLL_REQUEST_ID,
  shownResultLocked: false,
  statMethod: 'CLASSIC',
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_003_AUTO_PROJECTION = {
  ...CHR_003_MANUAL_PROJECTION,
  diceInputModeSnapshot: 'AUTO',
} as const;
const CLASSIC_AUTO_SET_RESULT = {
  branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
  branchUuid: BRANCH_UUID,
  characterDraftId: CHARACTER_DRAFT_ID,
  checkpointId: WIZARD_CHECKPOINT_ID,
  checkpointOwnerId: CHARACTER_DRAFT_ID,
  checkpointRevision: 5,
  confirmationRollRequestIdOrNull: null,
  diceInputModeSnapshot: 'AUTO',
  draftRevision: 5,
  faces: [2, 3, 4, 5, 6, 7, 8],
  naturalCriticalQueue: [],
  nextFormId: 'CHR-005',
  setRollReceiptId: SET_ROLL_RECEIPT_ID,
  setRollRequestId: SET_ROLL_REQUEST_ID,
  shownResultLocked: true,
  sourceFormId: 'CHR-003',
  stage: 'STAT_ROLLS',
} as const;
const ENTITY_REVISIONS = {
  actorVisibilityRevision: 0,
  projectionRevision: 0,
  stateRevision: 0,
} as const;
const APP_004_PROJECTION = {
  campaignAuthority: false,
  draftCharacterIds: [],
  finalCharacterIds: [],
  libraryEntries: [],
  handoffIdOrNull: null,
  handoffReceiptIdOrNull: null,
  launchContext: 'PLAYER_MENU',
  localCharacterLibraryRevision: 0,
  localOwnerIdOrNull: null,
  projectionRevision: 11,
  returnContext: 'PLAYER_MENU',
  stateRevision: 5,
} as const;

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static readonly instances: FakeWebSocket[] = [];

  readonly closeCalls: {
    readonly code: number | undefined;
    readonly reason: string | undefined;
  }[] = [];
  readonly sent: string[] = [];
  readonly url: string;
  onclose: WebSocket['onclose'] = null;
  onerror: WebSocket['onerror'] = null;
  onmessage: WebSocket['onmessage'] = null;
  onopen: WebSocket['onopen'] = null;
  readyState = FakeWebSocket.CONNECTING;

  constructor(url: string | URL) {
    this.url = String(url);
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('fake socket is not open');
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = FakeWebSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.call(this as unknown as WebSocket, new Event('open'));
  }

  message(data: unknown): void {
    this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data }));
  }

  serverClose(code: number, reason: string): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.call(this as unknown as WebSocket, new CloseEvent('close', { code, reason }));
  }
}

class DeferredFileReader {
  static readonly instances: DeferredFileReader[] = [];

  readonly #listeners = new Map<string, EventListenerOrEventListenerObject>();
  result: ArrayBuffer | null = null;

  constructor() {
    DeferredFileReader.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (listener !== null) this.#listeners.set(type, listener);
  }

  readAsArrayBuffer(): void {}

  complete(bytes: Uint8Array): void {
    this.result = Uint8Array.from(bytes).buffer;
    const listener = this.#listeners.get('load');
    if (typeof listener === 'function') {
      listener.call(this as unknown as FileReader, new ProgressEvent('load'));
    } else {
      listener?.handleEvent(new ProgressEvent('load'));
    }
  }
}

interface MountedClient {
  readonly container: HTMLDivElement;
  readonly root: Root;
}

interface ConnectedClient extends MountedClient {
  readonly socket: FakeWebSocket;
}

const mountedClients: MountedClient[] = [];

describe('post-save controls and exact browser download', () => {
  it('distinguishes same-name variants and final sheets by device, type and a unique actual UUID suffix', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container),
      onSelectLibrary = vi.fn();
    mountedClients.push({ container, root });
    const firstId = '00000000-0000-4000-8000-001100000001';
    const secondId = '00000000-0000-4000-8000-002200000001';
    const finalId = '00000000-0000-4000-8000-003300000001';
    act(() =>
      root.render(
        <PostSaveFields
          formId="APP-004"
          projection={{
            libraryEntries: [firstId, secondId, finalId].map((localCharacterId) => ({
              localCharacterId,
              lifecycleState: localCharacterId === finalId ? 'FINAL' : 'VARIANT',
              name: 'Одинаковое имя',
              selectionFormId: localCharacterId === finalId ? 'CHR-040' : 'CHR-001',
            })),
          }}
          availableActionKeys={[]}
          onMetadata={vi.fn()}
          onVariant={vi.fn()}
          onExport={vi.fn()}
          onSelectLibrary={onSelectLibrary}
        />,
      ),
    );
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Открыть: Одинаковое имя — это устройство, новый вариант, …100000001',
      'Открыть: Одинаковое имя — это устройство, новый вариант, …200000001',
      'Открыть: Одинаковое имя — это устройство, финальный лист, …300000001',
    ]);
    act(() => buttons[0]!.click());
    expect(onSelectLibrary).toHaveBeenNthCalledWith(1, firstId);
    act(() => buttons[1]!.click());
    expect(onSelectLibrary).toHaveBeenNthCalledWith(2, secondId);
    act(() => buttons[2]!.click());
    expect(onSelectLibrary).toHaveBeenNthCalledWith(3, finalId);
  });
  it('edits only local name, description and portrait, and supports clearing the art', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container),
      onMetadata = vi.fn();
    mountedClients.push({ container, root });
    act(() =>
      root.render(
        <MetadataFields
          projection={{
            name: 'Сохранённое имя',
            description: 'Описание',
            artAssetKeyOrLocalFile: {
              kind: 'asset-key',
              assetKey: LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[0],
            },
          }}
          enabled
          onMetadata={onMetadata}
        />,
      ),
    );
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(0);
    const portrait = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Локальный портрет"]',
    )!;
    act(() => {
      portrait.value = LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[1]!;
      portrait.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Сохранить локальные имя, описание или арт',
    )!;
    act(() => button.click());
    expect(onMetadata).toHaveBeenLastCalledWith({
      name: 'Сохранённое имя',
      description: 'Описание',
      artAssetKeyOrLocalFile: {
        kind: 'asset-key',
        assetKey: LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[1],
      },
    });
    act(() =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'Удалить локальный арт')!
        .click(),
    );
    act(() => button.click());
    expect(onMetadata).toHaveBeenLastCalledWith({
      name: 'Сохранённое имя',
      description: 'Описание',
      artAssetKeyOrLocalFile: null,
    });
  });
  it('shows only the GM export control and no player variant control', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container),
      onExport = vi.fn(),
      onVariant = vi.fn();
    mountedClients.push({ container, root });
    act(() =>
      root.render(
        <PostSaveFields
          formId="APP-010"
          projection={{
            ownerContext: 'GM_ARCHIVE_EXPORT',
            provenance: {},
            metadata: { name: 'Архив' },
            schemaVersion: 1,
            baselineVersion: 'baseline',
            checksum: 'a'.repeat(64),
          }}
          availableActionKeys={['APP-010::CTA::005']}
          onMetadata={vi.fn()}
          onVariant={onVariant}
          onExport={onExport}
          onSelectLibrary={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain('Завершённая копия из архива кампании.');
    expect(container.textContent).not.toContain('Создать вариант');
    act(() => container.querySelector('button')!.click());
    expect(onExport).toHaveBeenCalledOnce();
    expect(onVariant).not.toHaveBeenCalled();
  });
  it('scopes the GM confirmation panel to a real archive visit with a negotiated action', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    mountedClients.push({ container, root });
    const present = (real: boolean, enabled: boolean) =>
      act(() =>
        root.render(
          <PostSaveFields
            formId="APP-010"
            projection={{
              ownerContext: 'GM_ARCHIVE_EXPORT',
              sourceKind: 'COMPLETED_CAMPAIGN_COPY',
              postSaveScopeId: 'scope',
              ...(real ? { archiveId: 'archive' } : {}),
              provenance: {},
              metadata: { name: 'Архив' },
            }}
            availableActionKeys={enabled ? ['APP-010::CTA::006'] : []}
            onMetadata={vi.fn()}
            onVariant={vi.fn()}
            onExport={vi.fn()}
            onSelectLibrary={vi.fn()}
            onSourceConfirmation={vi.fn()}
          />,
        ),
      );
    const panel = () => container.querySelector('[aria-label="Подтверждение источника"]');
    present(false, true);
    expect(panel()).toBeNull();
    present(true, true);
    expect(panel()).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="APP-010::CTA::006"]')).toBeNull();
    present(true, false);
    expect(panel()).toBeNull();
  });
  it('downloads the exact UTF-8 bytes without requiring secure-context crypto or reserializing JSON', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:export'),
      revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    vi.stubGlobal('crypto', {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const contentText = '{ "name": "Персонаж", "order": [2,1] }\n';
      await downloadPostSaveFile({
        fileName: 'character.json',
        mediaType: 'application/json',
        contentText,
        bytesSha256: 'a'.repeat(64),
      });
      expect(createObjectURL).toHaveBeenCalledOnce();
      const blob = createObjectURL.mock.calls[0]![0];
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsText(blob);
      });
      expect(content).toBe(contentText);
      expect(blob.type).toBe('application/json');
      expect(click).toHaveBeenCalledOnce();
      expect(document.querySelector('a[download]')).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:export');
    } finally {
      click.mockRestore();
    }
  });
});

afterEach(() => {
  for (const mounted of mountedClients.splice(0)) {
    act(() => {
      mounted.root.unmount();
    });
    mounted.container.remove();
  }
  FakeWebSocket.instances.splice(0);
  DeferredFileReader.instances.splice(0);
  vi.unstubAllGlobals();
});

function identityResponse(value: unknown = { deviceId: DEVICE_ID }, status = 200): Response {
  return new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

function mountClient(
  response: Promise<Response> = Promise.resolve(identityResponse()),
): MountedClient {
  let entropyCall = 0;
  vi.stubGlobal('crypto', {
    getRandomValues: (values: Uint32Array) => {
      const offset = entropyCall++ * 4;
      values.set([offset + 1, offset + 2, offset + 3, offset + 4]);
      return values;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response),
  );
  vi.stubGlobal('WebSocket', FakeWebSocket);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<App />);
  });
  const mounted = { container, root };
  mountedClients.push(mounted);
  return mounted;
}

async function flushAsyncWork(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

async function connectClient(
  response: Promise<Response> = Promise.resolve(identityResponse()),
): Promise<ConnectedClient> {
  const mounted = mountClient(response);
  await flushAsyncWork();
  const socket = FakeWebSocket.instances.at(-1);
  if (socket === undefined) throw new Error('test setup: App did not create a WebSocket');
  return { ...mounted, socket };
}

function checkedHostTextV1(message: HostToClientMessage): string {
  const encoded = encodeHostMessage(message, WEB_PROTOCOL_VOCABULARY);
  if (!encoded.ok) {
    throw new Error(`test setup: invalid host fixture ${JSON.stringify(encoded.refusal)}`);
  }
  return encoded.text;
}

function checkedHostTextV2(message: HostToClientV2Message): string {
  const encoded = encodeHostMessageV2(message, WEB_PROTOCOL_VOCABULARY);
  if (!encoded.ok) {
    throw new Error(`test setup: invalid host fixture ${JSON.stringify(encoded.refusal)}`);
  }
  return encoded.text;
}

function checkedHostTextV3(message: HostToClientV3Message): string {
  const encoded = encodeHostMessageV3(message, WEB_PROTOCOL_VOCABULARY);
  if (!encoded.ok) {
    throw new Error(`test setup: invalid host fixture ${JSON.stringify(encoded.refusal)}`);
  }
  return encoded.text;
}

function capabilities(
  overrides: Partial<SessionReconnectCapabilitiesV2Message> = {},
): SessionReconnectCapabilitiesV2Message {
  return {
    executableWorkflowCommandIds: [
      IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
      SET_DECIDE_WORKFLOW_COMMAND_ID,
      ROLL_COMMIT_WORKFLOW_COMMAND_ID,
    ],
    messageType: 'session.reconnect.capabilities',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    reconnectRequestId: REQUEST_ID,
    revisions: REVISIONS,
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<ProjectionSnapshotV2Message> = {},
): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId: REQUEST_ID, reason: 'RECONNECT' },
      base: {
        availableActionKeys: APP_001_ACTION_KEYS,
        formId: 'APP-001',
        formType: 'screen',
        roleFilteredPayload: HOST_PROJECTION,
        routeBindings: [],
        routeTemplate: '/',
      },
      layers: [],
    },
    projectionRole: null,
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions: REVISIONS,
    ...overrides,
  };
}

function navigationSnapshot(
  base: ProjectionSnapshotV2Message['presentation']['base'],
  projectionRevision: number,
  correlationId: string,
  reason: 'FORM_ACTION' | 'RECONNECT' = 'FORM_ACTION',
): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId, reason },
      base,
      layers: [],
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions: { ...REVISIONS, projectionRevision },
  };
}

const chr001Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_001_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: ['CHR-001::CTA::002'],
  formId: 'CHR-001',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'executor-allocated', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-001',
});

const chr010Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_010_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: ['CHR-010::CTA::004', 'CHR-010::CTA::005', 'CHR-010::CTA::006'],
  formId: 'CHR-010',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-010',
});

const chr016Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_016_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: ['CHR-016::CTA::003', 'CHR-016::CTA::004'],
  formId: 'CHR-016',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-016',
});

const chr036Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_036_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: ['CHR-036::CTA::004', 'CHR-036::CTA::005'],
  formId: 'CHR-036',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-036',
});

const chr002Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_002_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: ['CHR-002::CTA::003', 'CHR-002::CTA::004', 'CHR-002::CTA::005'],
  formId: 'CHR-002',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-002',
});

const chr003Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] = CHR_003_MANUAL_PROJECTION,
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: projection['setRollReceiptId'] === null ? ['CHR-003::CTA::002'] : [],
  formId: 'CHR-003',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-003',
});

const chr004Base = (
  projection: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'],
): ProjectionSnapshotV2Message['presentation']['base'] => ({
  availableActionKeys: projection['confirmationReceiptId'] === null ? ['CHR-004::CTA::001'] : [],
  formId: 'CHR-004',
  formType: 'screen',
  roleFilteredPayload: projection,
  routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
  routeTemplate: '/player/characters/:localCharacterId/create/chr-004',
});

const SOURCE_ENTRIES = Array.from({ length: 7 }, (_, setEntryIndex) => ({
  creationCriticalPenaltyOrNull: setEntryIndex === 0 ? (-1 as const) : null,
  setEntryIndex,
  value: setEntryIndex + 1,
}));
const PURE_CLASS_OPTIONS = [
  {
    classConsequences: {
      statModifiers: [
        { delta: 2, statCode: 'S' },
        { delta: 2, statCode: 'D' },
        { delta: 5, statCode: 'Z' },
        { delta: 7, statCode: 'I' },
      ],
    },
    mandatoryClassSkill: { bonus: 5, skillKey: 'PURE_SEEKER', slotCost: 1 },
    pureClass: 'SEEKER',
  },
  {
    classConsequences: {
      statModifiers: [
        { delta: 2, statCode: 'S' },
        { delta: 5, statCode: 'D' },
        { delta: 5, statCode: 'M' },
        { delta: 5, statCode: 'Z' },
      ],
    },
    mandatoryClassSkill: { bonus: 4, skillKey: 'PURE_STALKER', slotCost: 1 },
    pureClass: 'STALKER',
  },
  {
    classConsequences: {
      statModifiers: [
        { delta: 5, statCode: 'S' },
        { delta: 2, statCode: 'D' },
        { delta: 5, statCode: 'M' },
        { delta: 5, statCode: 'Z' },
      ],
    },
    mandatoryClassSkill: { bonus: 3, skillKey: 'PURE_SOLDIER', slotCost: 1 },
    pureClass: 'SOLDIER',
  },
] as const;

function chr009Projection(
  assignmentMode: 'POINT_BUY_85' | 'POINT_BUY_90' | 'ROLLED_BIJECTION',
  raceChoice: 'FREE' | 'PURE' | 'UNITED',
  draftRevision = 7,
) {
  return {
    C: null,
    D: null,
    I: null,
    M: null,
    S: null,
    W: null,
    Z: null,
    assignmentMode,
    assignmentValidation: null,
    bijectionProofOrExactSum:
      assignmentMode === 'ROLLED_BIJECTION'
        ? {
            assignedSetEntryIndexByStat: null,
            kind: 'ROLLED_BIJECTION',
            sourceEntries: SOURCE_ENTRIES,
          }
        : {
            actualTotal: null,
            kind: 'EXACT_SUM',
            requiredTotal: assignmentMode === 'POINT_BUY_90' ? 90 : 85,
          },
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: null,
    draftRevision,
    eachValueRange: assignmentMode === 'ROLLED_BIJECTION' ? null : { maximum: 20, minimum: 1 },
    raceChoice,
    sourceSetReceiptIdOrNull:
      assignmentMode === 'ROLLED_BIJECTION' ? DECISION_SET_RECEIPT_ID : null,
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  } as const;
}

function chr009Base(
  projection: ReturnType<typeof chr009Projection>,
): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys: [
      projection.raceChoice === 'PURE' ? 'CHR-009::CTA::001' : 'CHR-009::CTA::002',
    ],
    formId: 'CHR-009',
    formType: 'screen',
    roleFilteredPayload: projection,
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-009',
  };
}

function chr011Base(draftRevision = 8): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys: ['CHR-011::CTA::003', 'CHR-011::CTA::004', 'CHR-011::CTA::005'],
    formId: 'CHR-011',
    formType: 'screen',
    roleFilteredPayload: {
      characterDraftId: CHARACTER_DRAFT_ID,
      classConsequences: null,
      classOptions: PURE_CLASS_OPTIONS,
      commandId: null,
      draftRevision,
      mandatoryClassSkill: null,
      pureClass: null,
      raceChoice: 'PURE',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    },
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-011',
  };
}

function chr012Base(
  baseStats: Readonly<Record<'S' | 'D' | 'M' | 'Z' | 'I' | 'W' | 'C', number>>,
  {
    classModifiersOrNull = null,
    draftRevision = 8,
    mandatoryClassSkillOrNull = null,
    raceModifiers = [],
    skillStageStats = baseStats,
  }: {
    readonly classModifiersOrNull?:
      readonly { readonly delta: number; readonly statCode: string }[] | null;
    readonly draftRevision?: number;
    readonly mandatoryClassSkillOrNull?: {
      readonly bonus: number;
      readonly skillKey: string;
      readonly slotCost: number;
    } | null;
    readonly raceModifiers?: readonly { readonly delta: number; readonly statCode: string }[];
    readonly skillStageStats?: Readonly<Record<'S' | 'D' | 'M' | 'Z' | 'I' | 'W' | 'C', number>>;
  } = {},
): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys: ['CHR-012::CTA::001'],
    formId: 'CHR-012',
    formType: 'screen',
    roleFilteredPayload: {
      baseStats,
      characterDraftId: CHARACTER_DRAFT_ID,
      classModifiersOrNull,
      commandId: null,
      draftRevision,
      mandatoryClassSkillOrNull,
      raceModifiers,
      skillStageStats,
      symbiontModifiersExcluded: true,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    },
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-012',
  };
}

// skills.json owns the 41-card cardinality and UNITED's FOLLOWING_PAIN +15 FIXED_0 row.
// Other values are a synthetic signed UI fixture, not assertions about game mechanics.
const SKILL_STAGE_STATS = { C: 8, D: 8, I: 8, M: 8, S: 8, W: 4, Z: 8 } as const;
const RACIAL_FREE_SKILLS = [
  {
    bonus: 15,
    skillId: 'FOLLOWING_PAIN',
    skillLabel: 'Идущий вслед за болью',
    slotCost: 0,
  },
] as const;
const SKILL_CARD_SUMMARIES = Array.from({ length: 41 }, (_, index) => {
  const ordinal = String(index + 1).padStart(2, '0');
  const ineligible = index === 1;
  return {
    bonusDomainScope:
      index === 0
        ? 'Source-owned English scope stays unchanged.'
        : `Область действия бонуса ${ordinal}`,
    eligibility: ineligible ? ('REQUIREMENTS_NOT_MET' as const) : ('ELIGIBLE' as const),
    levelOptions:
      index === 40
        ? []
        : [
            { slotCost: 1, targetBonus: 1 },
            { slotCost: 2, targetBonus: 2 },
          ],
    missingSkillPenalty:
      index < 15
        ? ({ kind: 'MISSING_SKILL_PENALTY', value: -5 } as const)
        : ({ kind: 'NO_MISSING_SKILL_PENALTY' } as const),
    requirements: [
      {
        currentValue: SKILL_STAGE_STATS.W,
        minValue: ineligible ? 20 : 1,
        satisfied: !ineligible,
        statCode: 'W' as const,
        statLabel: 'Мудрость',
      },
    ],
    skillId: `SKILL_${ordinal}`,
    skillLabel: `Навык ${ordinal}`,
  };
});
const ELIGIBLE_SKILL_IDS = SKILL_CARD_SUMMARIES.filter(
  ({ eligibility }) => eligibility === 'ELIGIBLE',
).map(({ skillId }) => skillId);
const SKILL_OPTIONS = SKILL_CARD_SUMMARIES.filter(
  ({ eligibility }) => eligibility === 'ELIGIBLE',
).map(({ bonusDomainScope, levelOptions, missingSkillPenalty, skillId, skillLabel }) => ({
  bonusDomainScope,
  levelOptions,
  missingSkillPenalty,
  skillId,
  skillLabel,
}));

function chr013Base(): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys: ['CHR-013::CTA::001', 'CHR-013::CTA::002'],
    formId: 'CHR-013',
    formType: 'screen',
    roleFilteredPayload: {
      characterDraftId: CHARACTER_DRAFT_ID,
      commandId: null,
      draftRevision: 9,
      eligibleSkillIds: ELIGIBLE_SKILL_IDS,
      selectedSkillIdOrNull: null,
      skillCardSummaries: SKILL_CARD_SUMMARIES,
      skillStageStats: SKILL_STAGE_STATS,
      slotSources: {
        mandatoryClassSkillOrNull: null,
        racialFreeSkills: RACIAL_FREE_SKILLS,
        requiredSlotCount: 2,
      },
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    },
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-013',
  };
}

function chr014Projection(
  skillId = 'SKILL_01',
  selectedSkills: readonly {
    readonly skillId: string;
    readonly slotCost: number;
    readonly targetBonus: number;
  }[] = [],
  requiredSlotCount = 2,
) {
  const card = SKILL_CARD_SUMMARIES.find((candidate) => candidate.skillId === skillId);
  if (card === undefined) throw new Error(`CHR-014 fixture ${skillId} not found`);
  return {
    bonusDomainScope: card.bonusDomainScope,
    characterDraftId: CHARACTER_DRAFT_ID,
    eligibility: card.eligibility === 'ELIGIBLE' ? 'ELIGIBLE' : 'INELIGIBLE_READ_ONLY',
    eligibleSkillIds: ELIGIBLE_SKILL_IDS,
    freeSources: { kind: 'NO_FREE_SOURCE' },
    levelsAndBonuses: card.levelOptions,
    missingSkillPenalty: card.missingSkillPenalty,
    requirements: card.requirements,
    selectedSkills,
    selectionRevision: 9,
    skillId: card.skillId,
    skillLabel: card.skillLabel,
    skillStageValues: SKILL_STAGE_STATS,
    slotCost: null,
    slotSources: {
      mandatoryClassSkillOrNull: null,
      racialFreeSkills: RACIAL_FREE_SKILLS,
      requiredSlotCount,
    },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  } as const;
}

function chr014Base(
  projection: ReturnType<typeof chr014Projection> = chr014Projection(),
): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys:
      projection.eligibility === 'ELIGIBLE' && projection.levelsAndBonuses.length > 0
        ? ['CHR-014::CTA::001', 'CHR-014::CTA::002']
        : ['CHR-014::CTA::002'],
    formId: 'CHR-014',
    formType: 'screen',
    roleFilteredPayload: projection,
    routeBindings: [
      { parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID },
      { parameterIndex: 1, source: 'client-selected', value: projection.skillId },
    ],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-014/:skillId',
  };
}

function fixtureSkillSelectionValidation(requiredSlotCount: number, usedSlotCount: number) {
  if (usedSlotCount < requiredSlotCount) {
    return {
      kind: 'UNDERFILLED' as const,
      missingSlotCount: requiredSlotCount - usedSlotCount,
      requiredSlotCount,
      usedSlotCount,
    };
  }
  if (usedSlotCount > requiredSlotCount) {
    return {
      excessSlotCount: usedSlotCount - requiredSlotCount,
      kind: 'OVERFILLED' as const,
      requiredSlotCount,
      usedSlotCount,
    };
  }
  return { kind: 'EXACT' as const, requiredSlotCount, usedSlotCount };
}

function chr015Projection({
  commandId = null,
  draftRevision = 9,
  mandatoryClassSkillOrNull = null,
  racialFreeSkills = RACIAL_FREE_SKILLS,
  requiredSlotCount = 2,
  selectionCheckpoint = commandId === null ? 'NONE' : 'EXACT',
  selectedSkills = [],
  skillOptions = SKILL_OPTIONS,
}: {
  readonly commandId?: string | null;
  readonly draftRevision?: number;
  readonly mandatoryClassSkillOrNull?: {
    readonly bonus: number;
    readonly skillId: string;
    readonly skillLabel: string;
    readonly slotCost: 1;
  } | null;
  readonly racialFreeSkills?: readonly {
    readonly bonus: number;
    readonly skillId: string;
    readonly skillLabel: string;
    readonly slotCost: 0;
  }[];
  readonly requiredSlotCount?: number;
  readonly selectionCheckpoint?: 'NONE' | 'PARTIAL' | 'EXACT';
  readonly selectedSkills?: readonly {
    readonly skillId: string;
    readonly slotCost: number;
    readonly targetBonus: number;
  }[];
  readonly skillOptions?: readonly {
    readonly levelOptions: readonly { readonly slotCost: number; readonly targetBonus: number }[];
    readonly skillId: string;
    readonly skillLabel: string;
  }[];
} = {}) {
  const optionById = new Map(skillOptions.map((option) => [option.skillId, option]));
  const entries = [
    ...(mandatoryClassSkillOrNull === null
      ? []
      : [{ ...mandatoryClassSkillOrNull, source: 'CLASS_MANDATORY' as const }]),
    ...selectedSkills.map((selected) => ({
      bonus: selected.targetBonus,
      skillId: selected.skillId,
      skillLabel: optionById.get(selected.skillId)!.skillLabel,
      slotCost: selected.slotCost,
      source: 'SELECTED' as const,
    })),
  ];
  const usedSlotCount = entries.reduce((sum, entry) => sum + entry.slotCost, 0);
  return {
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId,
    draftRevision,
    eligibleSkillIds: skillOptions.map(({ skillId }) => skillId),
    mandatoryClassSkillOrNull,
    paidSlotUsage: { entries, usedSlotCount },
    racialFreeSkillIds: racialFreeSkills.map(({ skillId }) => skillId),
    racialFreeSkills,
    requiredSlotCount,
    selectedSkillIds: selectedSkills.map(({ skillId }) => skillId),
    selectedSkills,
    selectionCheckpoint,
    selectionValidation: fixtureSkillSelectionValidation(requiredSlotCount, usedSlotCount),
    skillOptions,
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  } as const;
}

function chr015Base(
  projection: ReturnType<typeof chr015Projection> = chr015Projection(),
): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys:
      projection.selectionCheckpoint === 'EXACT'
        ? []
        : projection.selectionCheckpoint === 'PARTIAL'
          ? ['CHR-015::CTA::003', 'CHR-015::CTA::002']
          : ['CHR-015::CTA::003'],
    formId: 'CHR-015',
    formType: 'screen',
    roleFilteredPayload: projection,
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: '/player/characters/:localCharacterId/create/chr-015',
  };
}

const RANDOM_SEQUENCE_ID = 'free-auto-random-sequence';
const ADVISOR_SEQUENCE_ID = 'free-advisor-random-sequence';
const EEL_SPECIES = {
  bindingPolicy: 'EEL_ARM',
  kind: 'ORDINARY',
  linkedStatCodes: ['D', 'I'],
  slotCost: 1,
  speciesKey: 'EEL',
  speciesLabel: 'Угорь',
  statModifiers: noStatModifiers,
} as const;
const EEL_ORIGIN = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 15 },
  rollReceiptId: 'free-auto-eel-receipt',
  rollRequestId: 'free-auto-eel-request',
} as const;
const EEL_BINDING_RIGHT = {
  acceptedIndex: 0,
  binding: { kind: 'EEL_ARM', side: 'RIGHT' },
  speciesKey: 'EEL',
} as const;
const TAIPAN_FIRST_ROLL = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 2 },
  rollReceiptId: 'united-critical-first-receipt',
  rollRequestId: 'united-critical-first-request',
} as const;
const TAIPAN_DUPLICATE_ROLL = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 2 },
  rollReceiptId: 'united-critical-duplicate-receipt',
  rollRequestId: 'united-critical-duplicate-request',
} as const;
const CRITICAL_ORIGIN_ROLL = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 20 },
  rollReceiptId: 'united-critical-origin-receipt',
  rollRequestId: 'united-critical-origin-request',
} as const;
const CRITICAL_CONFIRM_ROLL = {
  kind: 'CRITICAL_CONFIRMATION',
  mechanical: { dieSides: 20, rawFace: 15 },
  originRollRequestId: CRITICAL_ORIGIN_ROLL.rollRequestId,
  rollReceiptId: 'united-critical-confirm-receipt',
  rollRequestId: 'united-critical-confirm-request',
  selectedMonsterSpeciesKeyOrNull: null,
} as const;
const TAIPAN_BINDING = {
  acceptedIndex: 0,
  binding: { kind: 'NONE' },
  speciesKey: 'TAIPAN',
} as const;
const SKUNK_BINDING = {
  acceptedIndex: 1,
  binding: { kind: 'NONE' },
  speciesKey: 'SKUNK',
} as const;
const CRITICAL_DUPLICATE = {
  duplicateOfAcceptedIndex: 0,
  rollReceiptId: TAIPAN_DUPLICATE_ROLL.rollReceiptId,
  rollRequestId: TAIPAN_DUPLICATE_ROLL.rollRequestId,
  speciesKey: 'TAIPAN',
} as const;
const MONSTER_ORIGIN_ROLL = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 20 },
  rollReceiptId: 'united-monster-origin-receipt',
  rollRequestId: 'united-monster-origin-request',
} as const;

function chr017Projection(pure = false): JsonObject {
  return {
    characterDraftId: CHARACTER_DRAFT_ID,
    draftRevision: 9,
    eligibleSymbiontSpecies: pure ? [] : [EEL_SPECIES],
    manualCompositionDraft: [],
    pureNoSymbiontRoute: pure,
    raceChoice: pure ? 'PURE' : 'FREE',
    selectedSpeciesOrNull: null,
    slotCapacity: pure ? 0 : 1,
    symbiontAcquisitionModeOrNull: pure ? null : 'RANDOM',
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

interface Chr020FixtureOptions {
  readonly commandId?: string | null;
  readonly diceInputModeSnapshot?: 'AUTO' | 'MANUAL';
  readonly draftRevision?: number;
  readonly drawnSpeciesAndBindings?: readonly JsonObject[];
  readonly duplicateRerollReceipts?: readonly JsonObject[];
  readonly pendingRollRequestIdOrNull?: string | null;
  readonly physicalRolls?: readonly JsonObject[];
  readonly raceChoice?: 'FREE' | 'UNITED';
  readonly randomSequenceId?: string;
  readonly randomStatus?: 'NOT_STARTED' | 'PENDING' | 'BINDING' | 'COMMITTED';
}

function chr020Projection(options: Chr020FixtureOptions = {}): JsonObject {
  const randomStatus = options.randomStatus ?? 'NOT_STARTED';
  return {
    advisorBranch: false,
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: options.commandId ?? null,
    diceInputModeSnapshot: options.diceInputModeSnapshot ?? 'AUTO',
    draftRevision: options.draftRevision ?? 9,
    drawnSpeciesAndBindings:
      options.drawnSpeciesAndBindings ?? (randomStatus === 'BINDING' ? [EEL_BINDING_RIGHT] : []),
    duplicateRerollReceipts: options.duplicateRerollReceipts ?? [],
    pendingRollRequestIdOrNull:
      options.pendingRollRequestIdOrNull === undefined
        ? randomStatus === 'PENDING'
          ? 'pending-roll-request'
          : null
        : options.pendingRollRequestIdOrNull,
    raceChoice: options.raceChoice ?? 'FREE',
    randomSequenceId: options.randomSequenceId ?? RANDOM_SEQUENCE_ID,
    randomStatus,
    seedOrManualFaces: {
      entries: options.physicalRolls ?? (randomStatus === 'BINDING' ? [EEL_ORIGIN] : []),
      kind: 'D20_RESULTS',
    },
    symbiontAcquisitionMode: 'RANDOM',
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

function advisorAcrobaticsOption(suppressed: boolean): JsonObject {
  const levels = [
    { slotCost: 1, targetBonus: 1 },
    { slotCost: 2, targetBonus: 2 },
    { slotCost: 3, targetBonus: 3 },
    { slotCost: 4, targetBonus: 4 },
    { slotCost: 5, targetBonus: 5 },
    { slotCost: 7, targetBonus: 6 },
  ];
  return {
    bonusDomainScope: 'Лазание, прыжки, кувырки, сложные маршруты, паркур',
    levelOptions: suppressed ? levels : levels.slice(0, 5),
    missingSkillPenalty: { kind: 'NO_MISSING_SKILL_PENALTY' },
    requirements: [
      {
        currentValue: 14,
        minValue: 14,
        satisfied: true,
        statCode: 'D',
        statLabel: 'Ловкость',
      },
    ],
    skillId: 'ACROBATICS',
    skillLabel: 'Акробатика',
  };
}

function chr041Projection(suppressed = false): JsonObject {
  const requiredSlotCount = suppressed ? 8 : 5;
  const advisorIPlus8 = suppressed ? 16 : 12;
  const advisorWPlus8 = suppressed ? 16 : 10;
  return {
    acknowledged: false,
    advisorCard: {
      advisorIPlus8,
      advisorWPlus8,
      effectsActive: !suppressed,
      speciesKey: 'ADVISER',
    },
    advisorIPlus8OrNull: advisorIPlus8,
    advisorInstanceDraftId: suppressed ? 'united-suppression-instance' : 'free-advisor-instance',
    advisorSlotsAndSkills: {
      requiredSlotCount,
      selectedSkills: [],
      selectionValidation: fixtureSkillSelectionValidation(requiredSlotCount, 0),
      skillOptions: [advisorAcrobaticsOption(suppressed)],
    },
    advisorWPlus8OrNull: advisorWPlus8,
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: null,
    draftRevision: 9,
    iwRollReceiptIds: ['advisor-i-receipt', 'advisor-w-receipt'],
    iwRollRequestIds: ['advisor-i-request', 'advisor-w-request'],
    randomSequenceId: suppressed ? 'united-suppression-sequence' : ADVISOR_SEQUENCE_ID,
    trogrSuppressionState: suppressed
      ? {
          kind: 'SUPPRESSED',
          minimumIOrNull: 2,
          suppressionBOrNull: 1,
          rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
          rollRequestIdOrNull: 'suppression-b-request',
          rollReceiptIdOrNull: 'suppression-b-receipt',
        }
      : { kind: 'NOT_SUPPRESSED' },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

const ADVISOR_THIEVERY_OPTION = {
  bonusDomainScope: 'Кражи, замки, обыск, городская маскировка; разрешение исключено',
  levelOptions: [{ slotCost: 1, targetBonus: 1 }],
  missingSkillPenalty: { kind: 'NO_MISSING_SKILL_PENALTY' },
  requirements: [],
  skillId: 'THIEVERY',
  skillLabel: 'Вор',
} as const;

function manualAdvisorFloorProjection(
  options: {
    readonly acknowledged?: boolean;
    readonly committed?: boolean;
    readonly commandId?: string | null;
    readonly diceInputModeSnapshot?: 'AUTO' | 'MANUAL';
    readonly suppressed?: boolean;
  } = {},
): JsonObject {
  const suppressed = options.suppressed ?? true;
  const committed = options.committed ?? false;
  const acknowledged = options.acknowledged ?? false;
  const selectedSkills = acknowledged
    ? suppressed
      ? [
          { skillId: 'ACROBATICS', slotCost: 7, targetBonus: 6 },
          { skillId: 'THIEVERY', slotCost: 1, targetBonus: 1 },
        ]
      : [{ skillId: 'ACROBATICS', slotCost: 5, targetBonus: 5 }]
    : [];
  const requiredSlotCount = suppressed ? 8 : 5;
  const usedSlotCount = selectedSkills.reduce((sum, selected) => sum + selected.slotCost, 0);
  const base = structuredClone<Record<string, unknown>>(chr041Projection(suppressed));
  delete base['randomSequenceId'];
  const slots = base['advisorSlotsAndSkills'] as JsonObject;
  const skillOptions = slots['skillOptions'] as JsonObject[];
  return {
    ...base,
    acknowledged,
    advisorSlotsAndSkills: {
      ...slots,
      selectedSkills,
      selectionValidation: fixtureSkillSelectionValidation(requiredSlotCount, usedSlotCount),
      skillOptions: [
        ...skillOptions,
        ...(acknowledged && suppressed ? [ADVISOR_THIEVERY_OPTION] : []),
      ],
    },
    commandId:
      options.commandId === undefined
        ? committed
          ? 'manual-floor-b-command'
          : null
        : options.commandId,
    compositionDraftRevision: 1,
    diceInputModeSnapshot: options.diceInputModeSnapshot ?? 'MANUAL',
    draftRevision: committed ? 10 : 9,
    trogrSuppressionState: suppressed
      ? {
          kind: 'SUPPRESSED',
          minimumIOrNull: committed ? 2 : null,
          rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
          rollReceiptIdOrNull: committed ? 'manual-floor-b-receipt' : null,
          rollRequestIdOrNull: 'manual-floor-pending-b-request',
          suppressionBOrNull: committed ? 1 : null,
        }
      : { kind: 'NOT_SUPPRESSED' },
  };
}

function chr019Projection(): JsonObject {
  const modifiers = additiveModifiers([{ delta: -5, statCode: 'Z' }]);
  return {
    bindings: [{ acceptedIndex: 0, binding: { kind: 'NONE' }, speciesKey: 'TAIPAN' }],
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: 'free-taipan-binding-command',
    compositionValidation: 'VALID',
    draftRevision: 10,
    duplicatePolicy: { kind: 'REROLL_WITH_SEPARATE_RECEIPTS', receipts: [] },
    interactionGraph: { kind: 'NO_INTERACTIONS' },
    irreversibleBoundaryStatus: 'CROSSED',
    raceChoice: 'FREE',
    randomReceiptIds: ['free-taipan-origin-receipt'],
    slotUsageAndCapacity: { capacity: 1, used: 1 },
    speciesKeys: ['TAIPAN'],
    suppressionDestructionAbsorptionPreview: { kind: 'NONE' },
    symbiontInstancesDraft: [
      {
        absorbedSpeciesKeys: [],
        acceptedIndex: 0,
        currentOe: 50,
        slotCost: 1,
        speciesKey: 'TAIPAN',
        speciesLabel: 'Тайпан',
        status: 'ACTIVE',
      },
    ],
    symbiontModifierBreakdown: {
      bySpecies: [
        {
          acceptedIndex: 0,
          effect: modifiers,
          speciesKey: 'TAIPAN',
          speciesLabel: 'Тайпан',
          status: 'ACTIVE',
        },
      ],
      total: modifiers,
    },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

type SymbiontUiFormId = 'CHR-017' | 'CHR-018' | 'CHR-019' | 'CHR-020' | 'CHR-041' | 'CHR-042';

function symbiontBase(
  formId: SymbiontUiFormId,
  roleFilteredPayload: JsonObject,
  availableActionKeys: ProjectionSnapshotV2Message['presentation']['base']['availableActionKeys'],
): ProjectionSnapshotV2Message['presentation']['base'] {
  return {
    availableActionKeys,
    formId,
    formType: 'screen',
    roleFilteredPayload,
    routeBindings: [
      { parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID },
      ...(formId === 'CHR-018'
        ? [
            {
              parameterIndex: 1,
              source: 'client-selected' as const,
              value: roleFilteredPayload['speciesKey'] as string,
            },
          ]
        : []),
    ],
    routeTemplate: `/player/characters/:localCharacterId/create/${formId.toLowerCase()}${formId === 'CHR-018' ? '/:speciesKey' : ''}`,
  };
}

type DecisionFormId = 'CHR-005' | 'CHR-006' | 'CHR-007' | 'CHR-008';
const SET_DECISION_RULES = {
  'CHR-005': {
    alternateDecision: 'USE_POINT_BUY_90',
    attemptIndex: 1,
    method: 'CLASSIC',
    receiptField: 'acceptedSetReceiptId',
    transitionKind: 'CLASSIC_TO_90',
  },
  'CHR-006': {
    alternateDecision: 'GO_ATTEMPT_2',
    attemptIndex: 1,
    method: 'ADVENTUROUS',
    receiptField: 'setReceiptId',
    transitionKind: 'ADVENTUROUS_TO_SECOND',
  },
  'CHR-007': {
    alternateDecision: 'USE_POINT_BUY_85',
    attemptIndex: 2,
    method: 'ADVENTUROUS',
    receiptField: 'setReceiptId',
    transitionKind: 'ADVENTUROUS_TO_85',
  },
  'CHR-008': {
    alternateDecision: 'GO_NEXT_ATTEMPT',
    attemptIndex: 1,
    method: 'ALL_OR_NOTHING',
    receiptField: 'setReceiptId',
    transitionKind: 'ALL_OR_NOTHING_NEXT',
  },
} as const;
const DECISION_SET_RECEIPT_ID = 'decision-set-receipt-current';

function setDecisionProjection(
  formId: DecisionFormId,
  {
    attemptIndex = SET_DECISION_RULES[formId].attemptIndex,
    commandId = null,
    decision = 'PENDING',
    decisionReceiptIdOrNull = null,
    draftRevision = 6,
  }: {
    readonly attemptIndex?: number;
    readonly commandId?: string | null;
    readonly decision?: string;
    readonly decisionReceiptIdOrNull?: string | null;
    readonly draftRevision?: number;
  } = {},
): ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'] {
  const rule = SET_DECISION_RULES[formId];
  return {
    ...(formId === 'CHR-005' ? {} : { attemptIndex }),
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId,
    decision,
    decisionReceiptIdOrNull,
    draftRevision,
    ...(formId === 'CHR-008' ? { fifthAttemptMandatoryAccept: attemptIndex === 5 } : {}),
    [rule.receiptField]: DECISION_SET_RECEIPT_ID,
    statMethod: rule.method,
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

function setDecisionBase(
  formId: DecisionFormId,
  projection = setDecisionProjection(formId),
): ProjectionSnapshotV2Message['presentation']['base'] {
  const mandatory = projection['fifthAttemptMandatoryAccept'] === true;
  const pending = projection['decision'] === 'PENDING';
  return {
    availableActionKeys: pending
      ? mandatory
        ? [`${formId}::CTA::001`]
        : [`${formId}::CTA::001`, `${formId}::CTA::002`]
      : [],
    formId,
    formType: 'screen',
    roleFilteredPayload: projection,
    routeBindings: [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
    routeTemplate: `/player/characters/:localCharacterId/create/${formId.toLowerCase()}`,
  };
}

function abandonmentConsequences(formId: DecisionFormId, attemptIndex: number) {
  return {
    creationCriticalConsequencesDiscarded: true,
    exactPointBuyTotalOrNull: formId === 'CHR-005' ? 90 : formId === 'CHR-007' ? 85 : null,
    nextAttemptIndexOrNull:
      formId === 'CHR-006' ? 2 : formId === 'CHR-008' ? attemptIndex + 1 : null,
    setValuesDiscarded: true,
  } as const;
}

function chr028Layer(
  originDecisionFormId: DecisionFormId,
  {
    commandId = null,
    decision = null,
    decisionReceiptIdOrNull = null,
    draftRevision = 6,
    attemptIndex = SET_DECISION_RULES[originDecisionFormId].attemptIndex,
  }: {
    readonly attemptIndex?: number;
    readonly commandId?: string | null;
    readonly decision?: 'CONFIRM' | null;
    readonly decisionReceiptIdOrNull?: string | null;
    readonly draftRevision?: number;
  } = {},
): ProjectionSnapshotV2Message['presentation']['layers'][number] {
  return {
    availableActionKeys: decision === null ? ['CHR-028::CTA::001', 'CHR-028::CTA::002'] : [],
    formId: 'CHR-028',
    formType: 'dialog',
    roleFilteredPayload: {
      abandonedSetReceiptIds: [DECISION_SET_RECEIPT_ID],
      characterDraftId: CHARACTER_DRAFT_ID,
      commandId,
      decision,
      decisionReceiptIdOrNull,
      draftRevision,
      irreversibleConsequences: abandonmentConsequences(originDecisionFormId, attemptIndex),
      originDecisionFormId,
      transitionKind: SET_DECISION_RULES[originDecisionFormId].transitionKind,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    },
    routeBindings: [],
    routeTemplate: '@dialog/chr-028',
  };
}

type SetDecisionFixture =
  | {
      readonly branchUuid: string;
      readonly nextFormId: 'CHR-003';
      readonly setRollRequestId: string;
      readonly sourceFormId: 'CHR-002';
      readonly statMethod: 'ADVENTUROUS' | 'ALL_OR_NOTHING' | 'CLASSIC';
    }
  | {
      readonly diceInputMode: 'AUTO' | 'MANUAL';
      readonly nextFormId: 'CHR-002';
      readonly sourceFormId: 'CHR-036';
    }
  | {
      readonly nextFormId: 'CHR-016' | 'CHR-036';
      readonly raceChoice: 'FREE' | 'PURE' | 'UNITED';
      readonly sourceFormId: 'CHR-010';
    }
  | {
      readonly nextFormId: 'CHR-036';
      readonly sourceFormId: 'CHR-016';
      readonly symbiontAcquisitionMode: 'MANUAL' | 'RANDOM';
    };

function entityRevisions(revision: number) {
  return {
    actorVisibilityRevision: 0,
    projectionRevision: revision,
    stateRevision: revision,
  } as const;
}

function setDecisionTerminal(
  commandId: string,
  decision: SetDecisionFixture,
  checkpointRevision: number,
  draftRevision: number,
  replay = false,
): Extract<HostToClientMessage, { readonly messageType: 'command.replay' | 'command.result' }> {
  const common = {
    branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
    characterDraftId: CHARACTER_DRAFT_ID,
    checkpointId: WIZARD_CHECKPOINT_ID,
    checkpointOwnerId: CHARACTER_DRAFT_ID,
    checkpointRevision,
    draftRevision,
    nextFormId: decision.nextFormId,
    sourceFormId: decision.sourceFormId,
    stage: 'RACE_AND_METHOD',
  } as const;
  const result =
    decision.sourceFormId === 'CHR-002'
      ? {
          ...common,
          branchUuid: decision.branchUuid,
          setRollRequestId: decision.setRollRequestId,
          statMethod: decision.statMethod,
        }
      : decision.sourceFormId === 'CHR-010'
        ? { ...common, raceChoice: decision.raceChoice }
        : decision.sourceFormId === 'CHR-016'
          ? { ...common, symbiontAcquisitionMode: decision.symbiontAcquisitionMode }
          : { ...common, diceInputMode: decision.diceInputMode };
  const receipt = {
    commandId,
    receiptId: `set-decision-receipt-${String(checkpointRevision)}`,
    result,
    revisions: entityRevisions(checkpointRevision),
  };
  return replay
    ? {
        lifecycleState: 'IDEMPOTENT_REPLAY',
        messageType: 'command.replay',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      }
    : {
        lifecycleState: 'COMMITTED',
        messageType: 'command.result',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      };
}

function rollCommitTerminal(
  commandId: string,
  receiptId: string,
  result: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'],
  revision: number,
  replay = false,
): Extract<HostToClientMessage, { readonly messageType: 'command.replay' | 'command.result' }> {
  const receipt = { commandId, receiptId, result, revisions: entityRevisions(revision) };
  return replay
    ? {
        lifecycleState: 'IDEMPOTENT_REPLAY',
        messageType: 'command.replay',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      }
    : {
        lifecycleState: 'COMMITTED',
        messageType: 'command.result',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      };
}

function setDecisionDestinationSnapshot(
  commandId: string,
  base: ProjectionSnapshotV2Message['presentation']['base'],
  revision: number,
): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId: commandId, reason: 'COMMAND_DESTINATION' },
      base,
      layers: [],
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions: entityRevisions(revision),
  };
}

function setDecisionPresentationSnapshot(
  correlationId: string,
  reason: 'ADDRESSABLE_ROUTE' | 'COMMAND_DESTINATION' | 'FORM_ACTION' | 'RECONNECT',
  base: ProjectionSnapshotV2Message['presentation']['base'],
  layers: ProjectionSnapshotV2Message['presentation']['layers'],
  revisions: ProjectionSnapshotV2Message['revisions'],
): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId, reason },
      base,
      layers,
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions,
  };
}

function statSetDecisionTerminal(
  commandId: string,
  receiptId: string,
  result: ProjectionSnapshotV2Message['presentation']['base']['roleFilteredPayload'],
  revisions: ProjectionSnapshotV2Message['revisions'],
  replay = false,
): Extract<HostToClientMessage, { readonly messageType: 'command.replay' | 'command.result' }> {
  const receipt = { commandId, receiptId, result, revisions };
  return replay
    ? {
        lifecycleState: 'IDEMPOTENT_REPLAY',
        messageType: 'command.replay',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      }
    : {
        lifecycleState: 'COMMITTED',
        messageType: 'command.result',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      };
}

function reconnectWizardSnapshot(
  reconnectRequestId: string,
  base: ProjectionSnapshotV2Message['presentation']['base'],
  revision: number,
): ProjectionSnapshotV2Message {
  return {
    ...setDecisionDestinationSnapshot(reconnectRequestId, base, revision),
    presentation: {
      assignment: { correlationId: reconnectRequestId, reason: 'RECONNECT' },
      base,
      layers: [],
    },
  };
}

function checkpointTerminal(
  commandId: string,
  replay = false,
): Extract<HostToClientMessage, { readonly messageType: 'command.replay' | 'command.result' }> {
  const receipt = {
    commandId,
    receiptId: 'identity-checkpoint-receipt',
    result: {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 0,
      draftRevision: 0,
      nextFormId: 'CHR-010',
      stage: 'IDENTITY',
    },
    revisions: ENTITY_REVISIONS,
  } as const;
  return replay
    ? {
        lifecycleState: 'IDEMPOTENT_REPLAY',
        messageType: 'command.replay',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      }
    : {
        lifecycleState: 'COMMITTED',
        messageType: 'command.result',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        receipt,
      };
}

function commandDestinationSnapshot(commandId: string): ProjectionSnapshotV2Message {
  return {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId: commandId, reason: 'COMMAND_DESTINATION' },
      base: chr010Base(),
      layers: [],
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions: ENTITY_REVISIONS,
  };
}

function reconnectChr010Snapshot(reconnectRequestId: string): ProjectionSnapshotV2Message {
  return {
    ...commandDestinationSnapshot(reconnectRequestId),
    presentation: {
      assignment: { correlationId: reconnectRequestId, reason: 'RECONNECT' },
      base: chr010Base(),
      layers: [],
    },
  };
}

function open(socket: FakeWebSocket): void {
  act(() => {
    socket.open();
  });
}

function deliver(socket: FakeWebSocket, data: unknown): void {
  act(() => {
    socket.message(data);
  });
}

function deliverPair(
  socket: FakeWebSocket,
  capabilityMessage: SessionReconnectCapabilitiesV2Message = capabilities(),
  snapshotMessage: ProjectionSnapshotV2Message = snapshot(),
): void {
  deliver(socket, checkedHostTextV2(capabilityMessage));
  deliver(socket, checkedHostTextV2(snapshotMessage));
}

async function connectToWizardBase(
  base: ProjectionSnapshotV2Message['presentation']['base'],
  revision: number,
  checkedFixture = true,
): Promise<ConnectedClient> {
  const connection = await connectClient();
  open(connection.socket);
  deliver(
    connection.socket,
    checkedHostTextV2(capabilities({ revisions: entityRevisions(revision) })),
  );
  const message = reconnectWizardSnapshot(REQUEST_ID, base, revision);
  deliver(connection.socket, checkedFixture ? checkedHostTextV2(message) : JSON.stringify(message));
  return connection;
}

describe('ordinary device handoff at the browser boundary', () => {
  const seatRevisions = { actorVisibilityRevision: 7, stateRevision: 7, projectionRevision: 7 };
  const initialSheetBase = (
    actions: ProjectionSnapshotV2Message['presentation']['base']['availableActionKeys'],
  ): ProjectionSnapshotV2Message['presentation']['base'] => {
    const p = ownerFixture.peace;
    return {
      formId: 'PLY-001',
      formType: 'screen',
      routeTemplate: '/campaigns/:campaignId/player/:campaignCharacterId',
      routeBindings: [
        { parameterIndex: 0, source: 'inherited', value: p.campaignId },
        { parameterIndex: 1, source: 'inherited', value: p.campaignCharacterId },
      ],
      availableActionKeys: actions,
      roleFilteredPayload: p,
    };
  };
  const curtain = (correlationId: string, extra: JsonObject = {}) =>
    snapshot({
      projectionRole: 'player',
      revisions: seatRevisions,
      presentation: {
        assignment: { reason: 'RECONNECT', correlationId },
        base: {
          formId: 'APP-003',
          formType: 'screen',
          routeTemplate: '/local/app-003',
          routeBindings: [],
          availableActionKeys: [],
          roleFilteredPayload: { ordinarySeatView: 'WAITING', revision: 7 },
        },
        layers: [
          {
            formId: 'PLY-030',
            formType: 'component',
            routeTemplate: '@component/ply-030',
            routeBindings: [],
            availableActionKeys: ['PLY-030::CTA::001'],
            roleFilteredPayload: {
              ordinarySeatView: 'CURTAIN',
              revision: 7,
              targetOrdinal: 2,
              handoffId: CONTEXT_ID,
              targetSeatId: CHARACTER_DRAFT_ID,
              sourceSeatIdOrNull: null,
              signedReturnContext: 'signed-return',
              pendingCommandOwner: null,
              ...extra,
            },
          },
        ],
      },
    });

  afterEach(() => {
    sessionStorage.removeItem(SEAT_DELIVERY_STORAGE);
    sessionStorage.removeItem(NETWORK_CONTEXT_STORAGE_KEY);
  });

  it.each(['close', 'error', 'offline', 'pagehide'] as const)(
    'removes a standalone private library on %s and revalidates before showing another view',
    async (loss) => {
      const { container, socket } = await connectClient();
      open(socket);
      const name = 'Имя исходного владельца';
      const library = navigationSnapshot(
        {
          formId: 'APP-004',
          formType: 'screen',
          routeTemplate: '/player/characters',
          routeBindings: [],
          availableActionKeys: ['APP-004::CTA::001', 'APP-004::CTA::007'],
          roleFilteredPayload: {
            ...APP_004_PROJECTION,
            draftCharacterIds: [CHARACTER_DRAFT_ID],
            libraryEntries: [
              {
                localCharacterId: CHARACTER_DRAFT_ID,
                lifecycleState: 'DRAFT',
                name,
                selectionFormId: 'CHR-026',
              },
            ],
          },
        },
        11,
        REQUEST_ID,
        'RECONNECT',
      );
      deliverPair(
        socket,
        capabilities({
          revisions: library.revisions,
          executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
        }),
        library,
      );
      expect(container.textContent).toContain(name);
      vi.useFakeTimers();
      try {
        act(() => {
          if (loss === 'close') socket.serverClose(1006, 'lost');
          else if (loss === 'error')
            socket.onerror?.call(socket as unknown as WebSocket, new Event('error'));
          else window.dispatchEvent(new Event(loss));
        });
        const hidden = () => {
          expect(container.querySelector('[data-atlas-form-id="APP-004"]')).toBeNull();
          expect(container.innerHTML).not.toContain(name);
          expect(container.innerHTML).not.toContain(CHARACTER_DRAFT_ID);
        };
        hidden();
        expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();
        expect(window.location.pathname).toBe('/local/app-003');
        deliver(socket, checkedHostTextV2(library));
        hidden();
        if (loss === 'pagehide') {
          act(() => {
            window.dispatchEvent(new Event('online'));
            vi.advanceTimersByTime(1500);
          });
          expect(FakeWebSocket.instances.at(-1)).toBe(socket);
          act(() => {
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          });
        } else {
          act(() => {
            window.dispatchEvent(new Event('online'));
            vi.advanceTimersByTime(1000);
          });
        }
        const resumed = FakeWebSocket.instances.at(-1)!;
        expect(resumed).not.toBe(socket);
        open(resumed);
        const hello = decodedClientMessageV2(resumed, 0);
        if (hello.messageType !== 'session.reconnect')
          throw new Error('Expected session reconnect');
        expect(hello.knownRevisions).toEqual(library.revisions);
        hidden();
        const neutral = curtain(hello.reconnectRequestId);
        deliverPair(
          resumed,
          capabilities({
            reconnectRequestId: hello.reconnectRequestId,
            revisions: seatRevisions,
            executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
          }),
          { ...neutral, presentation: { ...neutral.presentation, layers: [] } },
        );
        expect(container.querySelector('[data-atlas-form-id="APP-003"]')).not.toBeNull();
        hidden();
        expect(resumed.sent).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['same draft', 'curtain'] as const)(
    'restores the exact pending CHR-001 draft only after the host confirms its scope again (%s)',
    async (destination) => {
      const caps = [...capabilities().executableWorkflowCommandIds, ORDINARY_SEAT_ACK];
      const { container, socket } = await connectToValidChr001(
        capabilities({ executableWorkflowCommandIds: caps }),
      );
      select(
        requiredElement(
          container.querySelector<HTMLSelectElement>('[data-character-art-placeholder]'),
          'portrait',
        ),
        LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[0],
      );
      const original = socket.sent.at(-1)!;
      expect(decodedClientMessageV3(socket, socket.sent.length - 1).messageType).toBe(
        'character.identity-draft.replace',
      );
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      expect(container.innerHTML).not.toContain('Алиса');
      expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).toBeNull();
      act(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      const resumed = FakeWebSocket.instances.at(-1)!;
      open(resumed);
      const hello = decodedClientMessageV2(resumed, 0);
      if (hello.messageType !== 'session.reconnect') throw new Error('Expected session reconnect');
      expect(resumed.sent).toHaveLength(1);
      if (destination === 'curtain') {
        deliverPair(
          resumed,
          capabilities({
            revisions: seatRevisions,
            reconnectRequestId: hello.reconnectRequestId,
            executableWorkflowCommandIds: caps,
          }),
          curtain(hello.reconnectRequestId),
        );
        expect(container.querySelector('[data-atlas-form-id="PLY-030"]')).not.toBeNull();
        expect(container.innerHTML).not.toContain('Алиса');
        expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).toBeNull();
        expect(resumed.sent).toHaveLength(1);
        return;
      }
      const restored = navigationSnapshot(
        {
          ...chr001Base(VALID_CHR_001_PROJECTION),
          availableActionKeys: ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
        },
        10,
        hello.reconnectRequestId,
        'RECONNECT',
      );
      deliverPair(
        resumed,
        capabilities({
          revisions: restored.revisions,
          reconnectRequestId: hello.reconnectRequestId,
          executableWorkflowCommandIds: caps,
        }),
        restored,
      );
      expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).not.toBeNull();
      expect(resumed.sent).toEqual([resumed.sent[0], original]);
    },
  );

  it('uses the Atlas component heading for the acknowledged active seat without controls', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    mountedClients.push({ container, root });
    act(() =>
      root.render(
        <OrdinarySeatPanel
          formId="PLY-029"
          view={{
            ordinarySeatView: 'ACTIVE',
            seatId: CHARACTER_DRAFT_ID,
            ordinal: 2,
            receiptId: CONTEXT_ID,
            revision: 7,
          }}
          actions={[]}
          enabled
          getConnection={() => null}
        />,
      ),
    );
    expect(container.querySelector('#PLY-029-title')?.textContent).toBe(
      getAtlasFormModel('PLY-029').title,
    );
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Активное место: игрок 2.',
    );
    expect(container.querySelector('button')).toBeNull();
  });

  it.each(['NET-006', 'PLY-001'] as const)(
    'removes the confirmed %s owner view when its socket drops',
    async (formId) => {
      const p = formId === 'NET-006' ? ownerFixture.lobbySource : ownerFixture.peace;
      const { socket, container } = await connectClient(
        Promise.resolve(identityResponse({ deviceId: p.deviceId })),
      );
      open(socket);
      const revisions = {
        stateRevision: p.stateRevision,
        projectionRevision: p.projectionRevision,
        actorVisibilityRevision: p.actorVisibilityRevision,
      };
      const base: ProjectionSnapshotV2Message['presentation']['base'] =
        formId === 'PLY-001'
          ? initialSheetBase([])
          : {
              formId,
              formType: 'screen',
              routeTemplate: '/player/campaigns/:campaignId/network/net-006',
              routeBindings: [{ parameterIndex: 0, source: 'inherited', value: p.campaignId }],
              availableActionKeys: ['NET-006::CTA::001'],
              roleFilteredPayload: p,
            };
      deliverPair(
        socket,
        capabilities({ revisions, executableWorkflowCommandIds: [ORDINARY_SEAT_ACK] }),
        snapshot({
          projectionRole: 'player',
          revisions,
          presentation: {
            base,
            layers: [],
            assignment: { reason: 'RECONNECT', correlationId: REQUEST_ID },
          },
        }),
      );
      expect(container.querySelector(`[data-atlas-form-id="${formId}"]`)).not.toBeNull();
      const name = ownerFixture.peace.mechanicalSheet.identity.name;
      if (formId === 'PLY-001') expect(container.textContent).toContain(name);
      act(() => socket.serverClose(1006, 'owner connection interrupted'));
      expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();
      expect(container.querySelector(`[data-atlas-form-id="${formId}"]`)).toBeNull();
      expect(container.innerHTML).not.toContain(name);
      expect(container.innerHTML).not.toContain(p.campaignId);
      expect(window.location.pathname).toBe('/local/app-003');
    },
  );

  it('purges an open local wizard without submitting or cancelling its draft', async () => {
    const { container, socket } = await connectToValidChr001(
      capabilities({
        executableWorkflowCommandIds: [
          ...capabilities().executableWorkflowCommandIds,
          ORDINARY_SEAT_ACK,
        ],
      }),
    );
    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).not.toBeNull();
    expect(container.innerHTML).toContain('Алиса');
    const before = socket.sent.length;
    const waiting = curtain(CONTEXT_ID);
    deliver(
      socket,
      checkedHostTextV2({
        ...waiting,
        presentation: {
          ...waiting.presentation,
          assignment: { reason: 'HOST_SYSTEM_EVENT', correlationId: CONTEXT_ID },
          layers: [],
        },
      }),
    );
    expect(container.querySelector('[data-atlas-form-id="APP-003"]')).not.toBeNull();
    expect(container.innerHTML).not.toContain('Алиса');
    expect(socket.sent).toHaveLength(before);
  });

  it('returns exactly the checked FINALs and the original signed library context', async () => {
    sessionStorage.setItem(NETWORK_CONTEXT_STORAGE_KEY, CONTEXT_ID);
    const { container, socket } = await connectClient();
    open(socket);
    const hello = decodedClientMessageV3(socket, 0);
    if (hello.messageType !== 'network.local-context.resume')
      throw new Error('Expected the existing network session');
    const revision = { actorVisibilityRevision: 9, stateRevision: 9, projectionRevision: 9 };
    const assigned = (
      base: ProjectionSnapshotV2Message['presentation']['base'],
      correlationId: string,
      reason: 'RECONNECT' | 'FORM_ACTION',
    ) =>
      snapshot({
        projectionRole: 'player',
        revisions: revision,
        presentation: { base, layers: [], assignment: { reason, correlationId } },
      });
    const setup = {
      formId: 'APP-003',
      formType: 'screen',
      routeTemplate: '/local/app-003',
      routeBindings: [],
      availableActionKeys: ['APP-003::CTA::001'],
      roleFilteredPayload: { ordinarySeatView: 'SETUP', revision: 9, selectedCount: 0 },
    } as const;
    deliverPair(
      socket,
      capabilities({
        executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
        revisions: revision,
        reconnectRequestId: hello.reconnectRequestId,
      }),
      assigned(setup, hello.reconnectRequestId, 'RECONNECT'),
    );
    act(() =>
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="APP-003::CTA::001"]'),
        'library',
      ).click(),
    );
    const nav = decodedClientMessageV2(socket, 1);
    if (nav.messageType !== 'navigation.form-action')
      throw new Error('Expected library navigation');
    const libraryContext = 'a'.repeat(64);
    deliver(
      socket,
      checkedHostTextV2(
        assigned(
          {
            formId: 'APP-004',
            formType: 'screen',
            routeTemplate: '/player/characters',
            routeBindings: [],
            availableActionKeys: ['APP-004::CTA::002'],
            roleFilteredPayload: {
              ordinarySeatView: 'LIBRARY',
              revision: 9,
              libraryContext,
              candidates: [
                { sourceUuid: CHARACTER_DRAFT_ID, name: 'Маяк' },
                { sourceUuid: CONTEXT_ID, name: 'Проводник' },
              ],
              selectedSourceUuids: [],
            },
          },
          nav.navigationRequestId,
          'FORM_ACTION',
        ),
      ),
    );
    const checkbox = requiredElement(
      container.querySelector<HTMLInputElement>(`input[value="${CHARACTER_DRAFT_ID}"]`),
      'eligible candidate',
    );
    act(() => checkbox.click());
    act(() =>
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="APP-004::CTA::002"]'),
        'return to setup',
      ).click(),
    );
    const submitted = decodedClientMessageV3(socket, 2);
    expect(submitted).toMatchObject({
      messageType: 'ordinary.seat.control',
      operation: 'RETURN_LIBRARY',
      expectedProjectionRevision: 9,
      libraryContext,
      selectedSourceUuids: [CHARACTER_DRAFT_ID],
    });
    if (submitted.messageType !== 'ordinary.seat.control')
      throw new Error('Expected scoped selection');
    deliver(
      socket,
      checkedHostTextV2(
        assigned(
          {
            ...setup,
            availableActionKeys: ['APP-003::CTA::002'],
            roleFilteredPayload: { ordinarySeatView: 'SETUP', revision: 9, selectedCount: 1 },
          },
          submitted.requestId,
          'FORM_ACTION',
        ),
      ),
    );
    expect(container.querySelector('[data-atlas-form-id="APP-003"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Маяк');
  });

  it.each([true, false])(
    'shows the single initial admitted seat only when the indicator belongs to the visible sheet (%s)',
    async (own) => {
      const p = ownerFixture.peace;
      const { socket, container } = await connectClient(
        Promise.resolve(identityResponse({ deviceId: p.deviceId })),
      );
      open(socket);
      const revisions = {
        actorVisibilityRevision: p.actorVisibilityRevision,
        stateRevision: p.stateRevision,
        projectionRevision: p.projectionRevision,
      };
      const indicated = own ? p.controllerSeat : CHARACTER_DRAFT_ID;
      const message = snapshot({
        projectionRole: 'player',
        revisions,
        presentation: {
          assignment: { correlationId: REQUEST_ID, reason: 'RECONNECT' },
          base: initialSheetBase([]),
          layers: [
            {
              formId: 'PLY-027',
              formType: 'component',
              routeTemplate: '@component/ply-027',
              routeBindings: [],
              availableActionKeys: [],
              roleFilteredPayload: {
                ordinarySeatView: 'ROSTER',
                revision: 0,
                roster: [{ seatId: indicated, ordinal: 1 }],
                activeSeatIdOrNull: indicated,
              },
            },
          ],
        },
      });
      deliverPair(
        socket,
        capabilities({ executableWorkflowCommandIds: [ORDINARY_SEAT_ACK], revisions }),
        message,
      );
      if (own) {
        expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).not.toBeNull();
        expect(container.querySelector('#PLY-027-title')?.textContent).toBe(
          getAtlasFormModel('PLY-027').title,
        );
        expect(container.querySelector('[data-atlas-form-id="PLY-027"]')?.textContent).toContain(
          'Ваше место: игрок 1.',
        );
        expect(
          container.querySelector(
            '[data-atlas-action-key="PLY-001::CTA::015"], [data-atlas-action-key="PLY-027::CTA::003"]',
          ),
        ).toBeNull();
      } else {
        expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
        expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).toBeNull();
      }
      sessionStorage.removeItem(NETWORK_CONTEXT_STORAGE_KEY);
    },
  );

  it('shows the neutral curtain until a human ACK and replays that exact command after transport loss', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(
      socket,
      capabilities({ executableWorkflowCommandIds: [ORDINARY_SEAT_ACK], revisions: seatRevisions }),
      curtain(REQUEST_ID),
    );
    expect(container.querySelector('[data-atlas-form-id="PLY-030"]')).not.toBeNull();
    expect(socket.sent).toHaveLength(1);
    expect(sessionStorage.getItem(SEAT_DELIVERY_STORAGE)).toBeNull();
    const ack = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action-key="PLY-030::CTA::001"]'),
      'ack',
    );
    act(() => ack.click());
    const sent = socket.sent.at(-1)!;
    const request = decodedClientMessageV1(socket, 1);
    expect(request).toMatchObject({
      commandKind: 'workflow-command',
      workflowCommandId: ORDINARY_SEAT_ACK,
      role: 'player',
      expectedRevisions: seatRevisions,
      payload: {
        handoffId: CONTEXT_ID,
        targetSeatId: CHARACTER_DRAFT_ID,
        signedReturnContext: 'signed-return',
        decision: 'ACTIVATE_TARGET',
      },
    });
    expect((request as { payload: JsonObject }).payload['deliveryKey']).toMatch(/^[0-9a-f]{64}$/u);
    expect(container.querySelector('[data-atlas-action-key="PLY-030::CTA::001"]')).toBeNull();
    act(() => socket.serverClose(1006, 'response lost'));
    act(() =>
      requiredElement(
        [...container.querySelectorAll('button')].find(
          (b) => b.textContent === 'Переподключиться',
        ) ?? null,
        'reconnect',
      ).click(),
    );
    const resumed = FakeWebSocket.instances.at(-1)!;
    open(resumed);
    const hello = decodedClientMessageV2(resumed, 0);
    if (hello.messageType !== 'session.reconnect') throw new Error('Expected neutral reconnect');
    deliverPair(
      resumed,
      capabilities({
        executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
        revisions: seatRevisions,
        reconnectRequestId: hello.reconnectRequestId,
      }),
      curtain(hello.reconnectRequestId),
    );
    expect(resumed.sent).toEqual([resumed.sent[0], sent]);
    expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).toBeNull();
  });

  it.each(['confirmed', 'no eligible target', 'wrong source', 'wrong revision'] as const)(
    'binds the first chooser to the sheet which opened it (%s)',
    async (change) => {
      const p = ownerFixture.peace;
      const { container, socket } = await connectClient(
        Promise.resolve(identityResponse({ deviceId: p.deviceId })),
      );
      open(socket);
      const revisions = {
        stateRevision: p.stateRevision,
        projectionRevision: p.projectionRevision,
        actorVisibilityRevision: p.actorVisibilityRevision,
      };
      deliverPair(
        socket,
        capabilities({ revisions, executableWorkflowCommandIds: [ORDINARY_SEAT_ACK] }),
        snapshot({
          projectionRole: 'player',
          revisions,
          presentation: {
            assignment: { reason: 'RECONNECT', correlationId: REQUEST_ID },
            base: initialSheetBase(['PLY-001::CTA::015']),
            layers: [],
          },
        }),
      );
      const watch = decodedClientMessageV3(socket, socket.sent.length - 1);
      if (watch.messageType !== 'network.peer-control' || watch.operation !== 'WATCH')
        throw new Error('Expected own PEACE subscription');
      deliver(
        socket,
        checkedHostTextV3({
          messageType: 'network.peer-state',
          protocolVersion: 3,
          subscriptionId: watch.requestId,
          requestId: watch.requestId,
          contextId: p.contextId,
          networkScopeId: p.networkScopeId,
          campaignId: p.campaignId,
          deviceId: p.deviceId,
          controllerSeat: p.controllerSeat,
          sequence: 1,
          revisions,
          connectionRevision: 1,
          connectionState: 'CONNECTED',
          statusOrNull: {
            campaignId: p.campaignId,
            deviceId: p.deviceId,
            campaignRevision: 1,
            campaignStatus: 'HOSTING',
            firstStartCompleted: true,
            pauseReasonOrNull: null,
            disconnectOrNull: null,
          },
          formOrNull: null,
          retryOutcome: 'NONE',
          diagnosticOrNull: null,
        }),
      );
      act(() =>
        requiredElement(
          container.querySelector<HTMLButtonElement>('[data-atlas-action-key="PLY-001::CTA::015"]'),
          'open chooser',
        ).click(),
      );
      const nav = decodedClientMessageV2(socket, socket.sent.length - 1);
      if (nav.messageType !== 'navigation.form-action')
        throw new Error('Expected confirmed sheet action');
      if (change === 'no eligible target') {
        deliver(
          socket,
          checkedHostTextV2({
            messageType: 'navigation.form-action.refusal',
            protocolVersion: 2,
            navigationRequestId: nav.navigationRequestId,
            revisions,
            presentationUnchanged: true,
            refusal: { code: 'NAVIGATION_UNAVAILABLE' },
          }),
        );
        const resumed = FakeWebSocket.instances.at(-1)!;
        expect(resumed).not.toBe(socket);
        open(resumed);
        const hello = decodedClientMessageV3(resumed, 0);
        if (hello.messageType !== 'network.local-context.resume')
          throw new Error('Expected original PEACE scope');
        expect(hello.networkScopeId).toBe(p.networkScopeId);
        expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).toBeNull();
        deliverPair(
          resumed,
          capabilities({
            revisions,
            reconnectRequestId: hello.reconnectRequestId,
            executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
          }),
          snapshot({
            projectionRole: 'player',
            revisions,
            presentation: {
              assignment: { reason: 'RECONNECT', correlationId: hello.reconnectRequestId },
              base: initialSheetBase([]),
              layers: [],
            },
          }),
        );
        expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).not.toBeNull();
        expect(
          container.querySelector(
            '[data-atlas-action-key="PLY-001::CTA::015"],[data-atlas-form-id="PLY-027"]',
          ),
        ).toBeNull();
        return;
      }
      const revision = change === 'wrong revision' ? 2 : 1;
      deliver(
        socket,
        checkedHostTextV2(
          snapshot({
            projectionRole: 'player',
            revisions: {
              stateRevision: revision,
              projectionRevision: revision,
              actorVisibilityRevision: revision,
            },
            presentation: {
              assignment: { reason: 'FORM_ACTION', correlationId: nav.navigationRequestId },
              base: {
                formId: 'APP-003',
                formType: 'screen',
                routeTemplate: '/local/app-003',
                routeBindings: [],
                availableActionKeys: [],
                roleFilteredPayload: { ordinarySeatView: 'WAITING', revision },
              },
              layers: [
                {
                  formId: 'PLY-027',
                  formType: 'component',
                  routeTemplate: '@component/ply-027',
                  routeBindings: [],
                  availableActionKeys: ['PLY-027::CTA::003'],
                  roleFilteredPayload: {
                    ordinarySeatView: 'ROSTER',
                    revision,
                    activeSeatIdOrNull:
                      change === 'wrong source' ? CHARACTER_DRAFT_ID : p.controllerSeat,
                    eligibleTargetSeatIds: [
                      change === 'wrong source' ? p.controllerSeat : CHARACTER_DRAFT_ID,
                    ],
                    roster: [
                      { seatId: p.controllerSeat, ordinal: 1 },
                      { seatId: CHARACTER_DRAFT_ID, ordinal: 2 },
                    ],
                  },
                },
              ],
            },
          }),
        ),
      );
      expect(container.querySelector('[data-atlas-form-id="PLY-001"]')).toBeNull();
      if (change === 'confirmed')
        expect(container.querySelector('[data-atlas-form-id="PLY-027"]')).not.toBeNull();
      else {
        expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
        expect(container.querySelector('[data-atlas-form-id="PLY-027"]')).toBeNull();
      }
    },
  );

  it.each([
    'confirmed',
    'stale selection',
    'wrong source',
    'wrong target',
    'wrong ordinal',
    'wrong revision',
  ] as const)(
    'displays a selected curtain only for the exact roster assignment (%s)',
    async (change) => {
      const { container, socket } = await connectClient();
      open(socket);
      const revisions = { actorVisibilityRevision: 6, stateRevision: 6, projectionRevision: 6 };
      const source = CONTEXT_ID,
        target = CHARACTER_DRAFT_ID;
      const roster = snapshot({
        projectionRole: 'player',
        revisions,
        presentation: {
          assignment: { reason: 'RECONNECT', correlationId: REQUEST_ID },
          base: {
            formId: 'APP-003',
            formType: 'screen',
            routeTemplate: '/local/app-003',
            routeBindings: [],
            availableActionKeys: [],
            roleFilteredPayload: { ordinarySeatView: 'WAITING', revision: 6 },
          },
          layers: [
            {
              formId: 'PLY-027',
              formType: 'component',
              routeTemplate: '@component/ply-027',
              routeBindings: [],
              availableActionKeys: ['PLY-027::CTA::003'],
              roleFilteredPayload: {
                ordinarySeatView: 'ROSTER',
                revision: 6,
                activeSeatIdOrNull: source,
                eligibleTargetSeatIds: [target],
                roster: [
                  { seatId: source, ordinal: 1 },
                  { seatId: target, ordinal: 2 },
                  { seatId: DEVICE_ID, ordinal: 3 },
                ],
              },
            },
          ],
        },
      });
      deliverPair(
        socket,
        capabilities({ revisions, executableWorkflowCommandIds: [ORDINARY_SEAT_ACK] }),
        roster,
      );
      const selector = requiredElement(
        container.querySelector<HTMLSelectElement>('select'),
        'local seats',
      );
      expect(container.querySelector('ul[aria-label="Допущенные места"]')?.textContent).toContain(
        'Игрок 3',
      );
      expect([...selector.options].map((option) => option.value)).toEqual(['', target]);
      const beforeSelection = socket.sent.length;
      act(() => {
        selector.value = DEVICE_ID;
        selector.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(
        container.querySelector('[data-atlas-action-key="PLY-027::CTA::003"]:enabled'),
      ).toBeNull();
      expect(socket.sent).toHaveLength(beforeSelection);
      act(() => {
        selector.value = target;
        selector.dispatchEvent(new Event('change', { bubbles: true }));
      });
      act(() =>
        requiredElement(
          container.querySelector<HTMLButtonElement>('[data-atlas-action-key="PLY-027::CTA::003"]'),
          'choose seat',
        ).click(),
      );
      const command = decodedClientMessageV3(socket, 1);
      if (command.messageType !== 'ordinary.seat.control' || command.operation !== 'SELECT')
        throw new Error('Expected SELECT');
      if (change === 'stale selection') {
        deliver(
          socket,
          checkedHostTextV2({
            messageType: 'navigation.form-action.refusal',
            protocolVersion: 2,
            navigationRequestId: command.requestId,
            revisions,
            presentationUnchanged: true,
            refusal: { code: 'NAVIGATION_UNAVAILABLE' },
          }),
        );
        const resumed = FakeWebSocket.instances.at(-1)!;
        expect(resumed).not.toBe(socket);
        open(resumed);
        const hello = decodedClientMessageV2(resumed, 0);
        if (hello.messageType !== 'session.reconnect')
          throw new Error('Expected neutral reconnect');
        const oldLayer = roster.presentation.layers[0]!;
        deliverPair(
          resumed,
          capabilities({
            revisions,
            reconnectRequestId: hello.reconnectRequestId,
            executableWorkflowCommandIds: [ORDINARY_SEAT_ACK],
          }),
          {
            ...roster,
            presentation: {
              ...roster.presentation,
              assignment: { reason: 'RECONNECT', correlationId: hello.reconnectRequestId },
              layers: [
                {
                  ...oldLayer,
                  availableActionKeys: [],
                  roleFilteredPayload: {
                    ...oldLayer.roleFilteredPayload,
                    eligibleTargetSeatIds: [],
                  },
                },
              ],
            },
          },
        );
        expect(container.querySelector('[data-atlas-form-id="PLY-027"]')).not.toBeNull();
        expect(
          container.querySelector('select, [data-atlas-action-key="PLY-027::CTA::003"]'),
        ).toBeNull();
        expect(
          container.querySelector('[data-atlas-form-id="PLY-001"],[data-atlas-form-id="PLY-030"]'),
        ).toBeNull();
        expect(resumed.sent).toHaveLength(1);
        return;
      }
      const revision = change === 'wrong revision' ? 8 : 7;
      const next = curtain(command.requestId, {
        sourceSeatIdOrNull: change === 'wrong source' ? null : source,
        targetSeatId: change === 'wrong target' ? DEVICE_ID : target,
        targetOrdinal: change === 'wrong ordinal' ? 1 : 2,
        revision,
      });
      deliver(
        socket,
        checkedHostTextV2({
          ...next,
          revisions: {
            stateRevision: revision,
            projectionRevision: revision,
            actorVisibilityRevision: revision,
          },
          presentation: {
            ...next.presentation,
            assignment: { reason: 'FORM_ACTION', correlationId: command.requestId },
            base: {
              ...next.presentation.base,
              roleFilteredPayload: { ordinarySeatView: 'WAITING', revision },
            },
          },
        }),
      );
      if (change === 'confirmed') {
        expect(container.textContent).toContain('Передайте устройство игроку 2');
        expect(
          container.querySelector('[data-atlas-action-key="PLY-030::CTA::001"]'),
        ).not.toBeNull();
      } else {
        expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
        expect(container.textContent).not.toContain('Передайте устройство');
        expect(container.querySelector('[data-atlas-form-id="PLY-030"]')).toBeNull();
        expect(sessionStorage.getItem(SEAT_DELIVERY_STORAGE)).toBeNull();
      }
    },
  );

  it('refuses private data attached to a neutral curtain without rendering its value', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(
      socket,
      capabilities({ executableWorkflowCommandIds: [ORDINARY_SEAT_ACK], revisions: seatRevisions }),
      curtain(REQUEST_ID, { privateSheet: 'foreign-private-sheet' }),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.textContent).not.toContain('foreign-private-sheet');
    expect(container.querySelector('[data-atlas-form-id="PLY-030"]')).toBeNull();
    expect(sessionStorage.getItem(SEAT_DELIVERY_STORAGE)).toBeNull();
  });
});

function reconnectToWizardBase(
  container: HTMLDivElement,
  socket: FakeWebSocket,
  base: ProjectionSnapshotV2Message['presentation']['base'],
  revision: number,
): FakeWebSocket {
  act(() => socket.serverClose(1006, 'UI durable snapshot reconnect'));
  act(() => {
    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === 'Переподключиться',
    );
    requiredElement(button ?? null, 'UI reconnect action').click();
  });
  const resumed = FakeWebSocket.instances.at(-1);
  if (resumed === undefined) throw new Error('test setup: missing UI reconnect socket');
  open(resumed);
  const reconnect = decodedClientMessageV2(resumed, 0);
  if (reconnect.messageType !== 'session.reconnect') {
    throw new Error('test setup: missing UI session reconnect');
  }
  deliverPair(
    resumed,
    capabilities({
      reconnectRequestId: reconnect.reconnectRequestId,
      revisions: entityRevisions(revision),
    }),
    reconnectWizardSnapshot(reconnect.reconnectRequestId, base, revision),
  );
  return resumed;
}

async function connectToValidChr001(
  capabilityMessage: SessionReconnectCapabilitiesV2Message = capabilities(),
): Promise<ConnectedClient> {
  const connection = await connectClient();
  const { container, socket } = connection;
  open(socket);
  deliverPair(socket, capabilityMessage);
  act(() => {
    requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action="Игрок"]'),
      'APP-001 player action',
    ).click();
  });
  deliver(
    socket,
    checkedHostTextV2(
      navigationSnapshot(
        {
          availableActionKeys: ['APP-002::CTA::007'],
          formId: 'APP-002',
          formType: 'screen',
          roleFilteredPayload: APP_002_PROJECTION,
          routeBindings: [],
          routeTemplate: '/player',
        },
        9,
        PLAYER_NAVIGATION_REQUEST_ID,
      ),
    ),
  );
  act(() => {
    requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action="Создать персонажа"]'),
      'APP-002 create-character action',
    ).click();
  });
  deliver(
    socket,
    checkedHostTextV2(
      navigationSnapshot(
        {
          ...chr001Base(VALID_CHR_001_PROJECTION),
          availableActionKeys: ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
        },
        10,
        CHARACTER_NAVIGATION_REQUEST_ID,
      ),
    ),
  );
  return connection;
}

async function connectToChr010(
  capabilityMessage: SessionReconnectCapabilitiesV2Message = capabilities(),
): Promise<ConnectedClient> {
  const connection = await connectToValidChr001(capabilityMessage);
  const { container, socket } = connection;
  act(() => {
    requiredElement(
      container.querySelector<HTMLButtonElement>(
        '[data-atlas-action="Сохранить идентичность и продолжить"]',
      ),
      'CHR-001 Continue action',
    ).click();
  });
  deliver(socket, checkedHostTextV1(checkpointTerminal(IDENTITY_CHECKPOINT_COMMAND_ID)));
  deliver(socket, checkedHostTextV2(commandDestinationSnapshot(IDENTITY_CHECKPOINT_COMMAND_ID)));
  return connection;
}

function requiredElement<T extends Element>(value: T | null, label: string): T {
  if (value === null) throw new Error(`test setup: ${label} not found`);
  return value;
}

function select(selectElement: HTMLSelectElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (descriptor?.set === undefined) throw new Error('test setup: select value setter not found');
  act(() => {
    descriptor.set!.call(selectElement, value);
    selectElement.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function inputNumber(input: HTMLInputElement, value: number): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set === undefined) throw new Error('test setup: input value setter not found');
  act(() => {
    descriptor.set!.call(input, String(value));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function beginPendingPureAssignmentReconnect() {
  const projection = chr009Projection('ROLLED_BIJECTION', 'PURE');
  const { container, socket } = await connectToWizardBase(chr009Base(projection), 7);
  const indices = { C: 0, D: 5, I: 2, M: 4, S: 6, W: 1, Z: 3 } as const;
  for (const [statCode, index] of Object.entries(indices)) {
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>(`[data-stat-assignment="${statCode}"]`),
        `${statCode} rolled assignment`,
      ),
      String(index),
    );
  }
  act(() => {
    requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-009::CTA::001"]'),
      'CHR-009 PURE checkpoint',
    ).click();
  });
  const request = decodedClientMessageV1(socket, socket.sent.length - 1);
  if (request.messageType !== 'command.request') {
    throw new Error('test setup: missing rolled assignment command');
  }
  const baseStats = { C: 1, D: 6, I: 3, M: 5, S: 7, W: 2, Z: 4 } as const;
  const rolledAssignmentsOrNull = (['S', 'D', 'M', 'Z', 'I', 'W', 'C'] as const).map(
    (statCode) => ({ ...SOURCE_ENTRIES[indices[statCode]]!, statCode }),
  );
  const receiptId = 'historic-pure-assignment-receipt';
  const receiptRevisions = entityRevisions(8);
  const result = {
    assignmentMode: 'ROLLED_BIJECTION',
    baseStats,
    branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
    branchUuid: BRANCH_UUID,
    characterDraftId: CHARACTER_DRAFT_ID,
    checkpointId: WIZARD_CHECKPOINT_ID,
    checkpointOwnerId: CHARACTER_DRAFT_ID,
    checkpointRevision: 8,
    draftRevision: 8,
    nextFormId: 'CHR-011',
    raceChoice: 'PURE',
    rolledAssignmentsOrNull,
    sourceFormId: 'CHR-009',
    sourceSetReceiptIdOrNull: DECISION_SET_RECEIPT_ID,
    stage: 'STAT_ASSIGNMENT',
  } as const;
  deliver(
    socket,
    checkedHostTextV1(
      statSetDecisionTerminal(request.commandId, receiptId, result, receiptRevisions),
    ),
  );
  act(() => socket.serverClose(1006, 'assignment destination lost'));
  act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
  const resumedSocket = FakeWebSocket.instances.at(-1)!;
  open(resumedSocket);
  const reconnect = decodedClientMessageV2(resumedSocket, 0);
  if (reconnect.messageType !== 'session.reconnect') {
    throw new Error('test setup: missing reconnect request');
  }
  deliver(
    resumedSocket,
    checkedHostTextV1(
      statSetDecisionTerminal(request.commandId, receiptId, result, receiptRevisions, true),
    ),
  );
  return { baseStats, container, reconnect, resumedSocket };
}

async function chooseFile(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flushAsyncWork();
  await flushAsyncWork();
}

function decodedClientMessageV2(socket: FakeWebSocket, index: number) {
  const text = socket.sent[index];
  if (text === undefined) throw new Error(`test setup: client frame ${String(index)} not sent`);
  const decoded = decodeClientMessageV2(text, WEB_PROTOCOL_VOCABULARY);
  if (!decoded.ok) {
    throw new Error(`test setup: invalid client frame ${JSON.stringify(decoded.refusal)}`);
  }
  return decoded.value;
}

function decodedClientMessageV3(socket: FakeWebSocket, index: number) {
  const text = socket.sent[index];
  if (text === undefined) throw new Error(`test setup: client frame ${String(index)} not sent`);
  const decoded = decodeClientMessageV3(text, WEB_PROTOCOL_VOCABULARY);
  if (!decoded.ok) {
    throw new Error(`test setup: invalid client frame ${JSON.stringify(decoded.refusal)}`);
  }
  return decoded.value;
}

function decodedClientMessageV1(socket: FakeWebSocket, index: number) {
  const text = socket.sent[index];
  if (text === undefined) throw new Error(`test setup: client frame ${String(index)} not sent`);
  const decoded = decodeClientMessage(text, WEB_PROTOCOL_VOCABULARY);
  if (!decoded.ok) {
    throw new Error(`test setup: invalid client frame ${JSON.stringify(decoded.refusal)}`);
  }
  return decoded.value;
}

function openSetAbandonmentDialog(
  container: HTMLDivElement,
  socket: FakeWebSocket,
  formId: DecisionFormId,
  base: ProjectionSnapshotV2Message['presentation']['base'],
  revision: number,
) {
  act(() => {
    requiredElement(
      container.querySelector<HTMLButtonElement>(`[data-atlas-action-key="${formId}::CTA::002"]`),
      `${formId} warning action`,
    ).click();
  });
  const request = decodedClientMessageV2(socket, socket.sent.length - 1);
  if (request.messageType !== 'navigation.form-action') {
    throw new Error('test setup: warning did not send form action');
  }
  expect(request).toMatchObject({
    actionKey: `${formId}::CTA::002`,
    expectedProjectionRevision: revision,
    sourceFormId: formId,
  });
  const openRevisions = {
    actorVisibilityRevision: 0,
    projectionRevision: revision + 1,
    stateRevision: revision,
  } as const;
  deliver(
    socket,
    checkedHostTextV2(
      setDecisionPresentationSnapshot(
        request.navigationRequestId,
        'FORM_ACTION',
        base,
        [chr028Layer(formId)],
        openRevisions,
      ),
    ),
  );
  return { openRevisions, request };
}

describe('APP-001 web entry', () => {
  it('loads the host identity before opening ws and sends only a checked v2 reconnect', async () => {
    let resolveIdentity: ((response: Response) => void) | undefined;
    const pendingIdentity = new Promise<Response>((resolve) => {
      resolveIdentity = resolve;
    });
    const { container } = mountClient(pendingIdentity);

    expect(container.querySelector('[data-client-state="connecting"]')).not.toBeNull();
    expect(container.querySelector('[data-app-001-data="missing"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(0);

    resolveIdentity?.(identityResponse());
    await flushAsyncWork();
    const socket = FakeWebSocket.instances.at(-1);
    if (socket === undefined) throw new Error('test setup: WebSocket was not created');

    open(socket);

    expect(container.querySelector('[data-client-state="awaiting-snapshot"]')).not.toBeNull();
    expect(socket.sent).toHaveLength(1);
    const reconnect = decodedClientMessageV2(socket, 0);
    expect(reconnect).toEqual({
      deviceId: DEVICE_ID,
      knownRevisions: {
        actorVisibilityRevision: 0,
        projectionRevision: 0,
        stateRevision: 0,
      },
      messageType: 'session.reconnect',
      protocolVersion: WIRE_PROTOCOL_V2_VERSION,
      reconnectRequestId: REQUEST_ID,
      supportedWorkflowCommandIds: [
        IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
        ORDINARY_SEAT_ACK,
        SET_DECIDE_WORKFLOW_COMMAND_ID,
        ROLL_COMMIT_WORKFLOW_COMMAND_ID,
        'UI-CMD-PLAYER-WEAPON-REQUEST-SUBMIT',
        'UI-CMD-LOCAL-CHECKPOINT-RESTORE',
        'UI-CMD-CHAR-LOCAL-METADATA-PATCH',
        'UI-CMD-CHAR-VARIANT-CREATE',
        'UI-CMD-CHAR-EXPORT',
        'UI-CMD-IMPORT-SOURCE-PROVE',
        'UI-CMD-CONNECTION-OPEN',
        'UI-CMD-DEVICE-REQUEST-SUBMIT',
        'UI-CMD-DEVICE-REQUEST-CANCEL',
        'UI-CMD-IMPORT-RECIPIENT-REGISTER',
        'UI-CMD-IMPORTED-OWNER-CLAIM',
        'UI-CMD-ADMISSION-PLAYER-DECIDE',
        'UI-CMD-CAMPAIGN-READY-SET',
      ],
      unacknowledgedCommandIds: [],
    });
    expect(decodeClientMessage(socket.sent[0] ?? '', WEB_PROTOCOL_VOCABULARY)).toMatchObject({
      ok: false,
      refusal: { path: '$.protocolVersion', value: WIRE_PROTOCOL_V2_VERSION },
    });
    expect(socket.sent[0]).not.toContain('projection.reconnect');
    expect(fetch).toHaveBeenCalledWith(new URL('/device-identity', window.location.href).href, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    const url = new URL(socket.url);
    expect(url.protocol).toBe(window.location.protocol === 'https:' ? 'wss:' : 'ws:');
    expect(url.host).toBe(window.location.host);
    expect(url.pathname).toBe('/state');
  });

  it('renders the full confirmed APP-001 to APP-002 to CHR-001 to APP-004 to APP-002 path', async () => {
    const connection = await connectClient();
    const { container } = connection;
    let { socket } = connection;
    open(socket);
    deliver(socket, checkedHostTextV2(capabilities()));

    expect(container.querySelector('[data-client-state="awaiting-snapshot"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).toBeNull();

    deliver(socket, checkedHostTextV2(snapshot()));

    expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(4);
    expect(container.querySelector('[data-host-field="buildVersion"]')?.textContent).toBe(
      'host-build-36',
    );
    expect(container.querySelector('[data-host-field="bootState"]')?.textContent).toBe('READY');
    expect(
      container.querySelector('[data-host-field="baselineCompatibility"]')?.textContent,
    ).toContain('host-tuple-36');
    expect(container.querySelector('[data-host-field="integrityStatus"]')?.textContent).toContain(
      '"tracked": 36',
    );

    expect(socket.sent).toHaveLength(1);
    const initialUrl = window.location.href;

    const player = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action="Игрок"]'),
      'APP-001 player action',
    );
    act(() => {
      player.click();
    });

    expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).toBeNull();
    expect(window.location.href).toBe(initialUrl);
    expect(decodedClientMessageV2(socket, 1)).toMatchObject({
      actionKey: 'APP-001::CTA::001',
      expectedProjectionRevision: 8,
      navigationRequestId: PLAYER_NAVIGATION_REQUEST_ID,
      sourceFormId: 'APP-001',
    });

    deliver(
      socket,
      checkedHostTextV2(
        navigationSnapshot(
          {
            availableActionKeys: ['APP-002::CTA::002', 'APP-002::CTA::007'],
            formId: 'APP-002',
            formType: 'screen',
            roleFilteredPayload: APP_002_PROJECTION,
            routeBindings: [],
            routeTemplate: '/player',
          },
          9,
          PLAYER_NAVIGATION_REQUEST_ID,
        ),
      ),
    );

    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-host-field]')).toHaveLength(4);
    expect(window.location.pathname).toBe('/player');

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Создать персонажа"]'),
        'APP-002 create-character action',
      ).click();
    });

    expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).toBeNull();
    expect(window.location.pathname).toBe('/player');
    expect(decodedClientMessageV2(socket, 2)).toMatchObject({
      actionKey: 'APP-002::CTA::007',
      expectedProjectionRevision: 9,
      navigationRequestId: CHARACTER_NAVIGATION_REQUEST_ID,
      sourceFormId: 'APP-002',
    });

    deliver(
      socket,
      checkedHostTextV2(navigationSnapshot(chr001Base(), 10, CHARACTER_NAVIGATION_REQUEST_ID)),
    );

    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-001`,
    );
    expect(container.querySelectorAll('[data-host-field]')).toHaveLength(12);
    expect(container.querySelector('[data-host-field="massKg"]')?.textContent).toContain('null');
    expect(
      container.querySelector('[data-host-field="wizardCheckpointId"]')?.textContent,
    ).toContain(WIZARD_CHECKPOINT_ID);
    expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(1);
    expect(
      container.querySelector('[data-atlas-action="Сохранить идентичность и продолжить"]'),
    ).toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]'),
        'CHR-001 sex selector',
      ),
      'FEMALE',
    );
    const identity = decodedClientMessageV3(socket, 3);
    expect(identity).toMatchObject({
      expectedDraftRevision: 0,
      expectedRevisions: { ...REVISIONS, projectionRevision: 10 },
      messageType: 'character.identity-draft.replace',
      scope: {
        characterDraftId: CHARACTER_DRAFT_ID,
        contextId: CONTEXT_ID,
        sourceFormId: 'CHR-001',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      values: {
        age: null,
        artAssetKeyOrLocalFile: null,
        description: null,
        massKg: null,
        name: null,
        sex: 'FEMALE',
      },
    });
    if (identity.messageType !== 'character.identity-draft.replace') {
      throw new Error('test setup: identity replacement not sent');
    }
    const identityText = socket.sent[3];
    act(() => socket.serverClose(1006, 'identity result lost'));
    act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
    socket = FakeWebSocket.instances.at(-1)!;
    open(socket);
    const resumed = decodedClientMessageV2(socket, 0);
    if (resumed.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    deliverPair(
      socket,
      capabilities({
        reconnectRequestId: resumed.reconnectRequestId,
        revisions: { ...REVISIONS, projectionRevision: 10 },
      }),
      navigationSnapshot(chr001Base(), 10, resumed.reconnectRequestId, 'RECONNECT'),
    );
    expect(socket.sent[1]).toBe(identityText);
    deliver(
      socket,
      checkedHostTextV3({
        draftRevision: 1,
        draftUpdateId: identity.draftUpdateId,
        messageType: 'character.identity-draft.result',
        presentation: {
          base: chr001Base({ ...CHR_001_PROJECTION, draftRevision: 1, sex: 'FEMALE' }),
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V3_VERSION,
        revisions: { ...REVISIONS, projectionRevision: 11 },
        scope: identity.scope,
      }),
    );
    expect(container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]')?.value).toBe(
      'FEMALE',
    );
    expect(container.querySelector('[data-identity-dirty="false"]')).not.toBeNull();

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Отменить новый черновик"]'),
        'CHR-001 cancel action',
      ).click();
    });

    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-004"]')).toBeNull();
    expect(decodedClientMessageV2(socket, 2)).toMatchObject({
      actionKey: 'CHR-001::CTA::002',
      expectedProjectionRevision: 11,
      navigationRequestId: LIBRARY_NAVIGATION_REQUEST_ID,
      sourceFormId: 'CHR-001',
    });

    deliver(
      socket,
      checkedHostTextV2(
        navigationSnapshot(
          {
            availableActionKeys: ['APP-004::CTA::001', 'APP-004::CTA::007'],
            formId: 'APP-004',
            formType: 'screen',
            roleFilteredPayload: { ...APP_004_PROJECTION, projectionRevision: 12 },
            routeBindings: [],
            routeTemplate: '/player/characters',
          },
          12,
          LIBRARY_NAVIGATION_REQUEST_ID,
        ),
      ),
    );

    expect(container.querySelector('[data-atlas-form-id="APP-004"]')).not.toBeNull();
    expect(window.location.pathname).toBe('/player/characters');
    expect(container.querySelectorAll('[data-host-field]')).toHaveLength(0);
    expect(container.textContent).toContain('Библиотека пуста.');
    expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(2);
    for (const actionKey of [
      'APP-004::CTA::002',
      'APP-004::CTA::003',
      'APP-004::CTA::004',
      'APP-004::CTA::005',
      'APP-004::CTA::006',
      'APP-004::CTA::008',
    ]) {
      expect(container.querySelector(`[data-atlas-action-key="${actionKey}"]`)).toBeNull();
    }

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Вернуться в главное меню игрока"]',
        ),
        'APP-004 return action',
      ).click();
    });

    expect(container.querySelector('[data-atlas-form-id="APP-004"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).toBeNull();
    expect(decodedClientMessageV2(socket, 3)).toMatchObject({
      actionKey: 'APP-004::CTA::007',
      expectedProjectionRevision: 12,
      navigationRequestId: MENU_NAVIGATION_REQUEST_ID,
      sourceFormId: 'APP-004',
    });

    deliver(
      socket,
      checkedHostTextV2(
        navigationSnapshot(
          {
            availableActionKeys: ['APP-002::CTA::002', 'APP-002::CTA::007'],
            formId: 'APP-002',
            formType: 'screen',
            roleFilteredPayload: { ...APP_002_PROJECTION, projectionRevision: 13 },
            routeBindings: [],
            routeTemplate: '/player',
          },
          13,
          MENU_NAVIGATION_REQUEST_ID,
        ),
      ),
    );

    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).not.toBeNull();
    expect(window.location.pathname).toBe('/player');
  });

  it('offers the exact six CHR-001 catalog placeholders and sends a selected asset key', async () => {
    const { container, socket } = await connectToValidChr001();
    const placeholder = requiredElement(
      container.querySelector<HTMLSelectElement>('[data-character-art-placeholder]'),
      'CHR-001 portrait placeholder selector',
    );

    expect([...placeholder.options].map((option) => option.value)).toEqual([
      '',
      ...LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS,
    ]);
    expect(container.textContent).not.toContain('Ключ портрета');

    select(placeholder, LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[0]);

    expect(decodedClientMessageV3(socket, 3)).toMatchObject({
      messageType: 'character.identity-draft.replace',
      scope: { sourceFormId: 'CHR-001' },
      values: {
        artAssetKeyOrLocalFile: {
          assetKey: LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[0],
          kind: 'asset-key',
        },
      },
    });
    expect(container.querySelector('[data-character-art-current]')?.textContent).toContain(
      LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS[0],
    );
  });

  it('derives local-file media type from bytes, replaces the file, and clears art to null', async () => {
    const { container, socket } = await connectToValidChr001();
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      'renamed.jpg',
      { type: 'image/jpeg' },
    );
    await chooseFile(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-character-art-file]'),
        'CHR-001 character art file input',
      ),
      png,
    );

    const pngRequest = decodedClientMessageV3(socket, 3);
    expect(pngRequest).toMatchObject({
      messageType: 'character.identity-draft.replace',
      scope: { sourceFormId: 'CHR-001' },
      values: {
        artAssetKeyOrLocalFile: {
          bytesBase64: 'iVBORw0KGgo=',
          kind: 'local-file',
          mediaType: 'image/png',
        },
      },
    });
    expect(container.querySelector('[data-character-art-status]')?.textContent).toContain(
      'отправлен хосту',
    );
    expect(
      container
        .querySelector('[data-character-art-file]')
        ?.closest('fieldset')
        ?.getAttribute('aria-busy'),
    ).toBe('false');
    if (pngRequest.messageType !== 'character.identity-draft.replace') {
      throw new Error('test setup: PNG identity replacement not sent');
    }
    deliver(
      socket,
      checkedHostTextV3({
        draftRevision: 1,
        draftUpdateId: pngRequest.draftUpdateId,
        messageType: 'character.identity-draft.result',
        presentation: {
          base: {
            ...chr001Base({
              ...VALID_CHR_001_PROJECTION,
              artAssetKeyOrLocalFile: pngRequest.values.artAssetKeyOrLocalFile,
              draftRevision: 1,
            }),
            availableActionKeys: ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
          },
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V3_VERSION,
        revisions: { ...REVISIONS, projectionRevision: 11 },
        scope: pngRequest.scope,
      }),
    );
    expect(container.querySelector('[data-character-art-current]')?.textContent).toContain(
      'image/png',
    );
    const confirmedArtText =
      container.querySelector('[data-host-field="artAssetKeyOrLocalFile"]')?.textContent ?? '';
    expect(confirmedArtText).toContain('[omitted from presentation]');
    expect(confirmedArtText).not.toContain('iVBORw0KGgo=');

    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'renamed.png', {
      type: 'image/png',
    });
    await chooseFile(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-character-art-file]'),
        'CHR-001 character art replacement input',
      ),
      jpeg,
    );
    const jpegRequest = decodedClientMessageV3(socket, 4);
    expect(jpegRequest).toMatchObject({
      values: {
        artAssetKeyOrLocalFile: {
          bytesBase64: '/9j/',
          kind: 'local-file',
          mediaType: 'image/jpeg',
        },
      },
    });
    if (jpegRequest.messageType !== 'character.identity-draft.replace') {
      throw new Error('test setup: JPEG identity replacement not sent');
    }
    deliver(
      socket,
      checkedHostTextV3({
        draftRevision: 2,
        draftUpdateId: jpegRequest.draftUpdateId,
        messageType: 'character.identity-draft.result',
        presentation: {
          base: {
            ...chr001Base({
              ...VALID_CHR_001_PROJECTION,
              artAssetKeyOrLocalFile: jpegRequest.values.artAssetKeyOrLocalFile,
              draftRevision: 2,
            }),
            availableActionKeys: ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
          },
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V3_VERSION,
        revisions: { ...REVISIONS, projectionRevision: 12 },
        scope: jpegRequest.scope,
      }),
    );

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-character-art-clear]'),
        'CHR-001 clear character art action',
      ).click();
    });
    expect(decodedClientMessageV3(socket, 5)).toMatchObject({
      values: { artAssetKeyOrLocalFile: null },
    });
  });

  it('preserves a newer identity edit when a pending file read completes', async () => {
    vi.stubGlobal('FileReader', DeferredFileReader);
    const { container, socket } = await connectToValidChr001();
    const fileInput = requiredElement(
      container.querySelector<HTMLInputElement>('[data-character-art-file]'),
      'CHR-001 character art file input',
    );
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File([new Uint8Array([0])], 'deferred.png')],
    });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(DeferredFileReader.instances).toHaveLength(1);

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]'),
        'CHR-001 sex selector',
      ),
      'MALE',
    );
    const sexRequest = decodedClientMessageV3(socket, 3);
    if (sexRequest.messageType !== 'character.identity-draft.replace') {
      throw new Error('test setup: sex identity replacement not sent');
    }
    act(() => {
      DeferredFileReader.instances[0]?.complete(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
    });
    await flushAsyncWork();
    expect(socket.sent).toHaveLength(4);

    deliver(
      socket,
      checkedHostTextV3({
        draftRevision: 1,
        draftUpdateId: sexRequest.draftUpdateId,
        messageType: 'character.identity-draft.result',
        presentation: {
          base: {
            ...chr001Base({ ...VALID_CHR_001_PROJECTION, draftRevision: 1, sex: 'MALE' }),
            availableActionKeys: ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
          },
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V3_VERSION,
        revisions: { ...REVISIONS, projectionRevision: 11 },
        scope: sexRequest.scope,
      }),
    );

    expect(decodedClientMessageV3(socket, 4)).toMatchObject({
      values: {
        artAssetKeyOrLocalFile: {
          bytesBase64: 'iVBORw0KGgo=',
          kind: 'local-file',
          mediaType: 'image/png',
        },
        sex: 'MALE',
      },
    });
  });

  it('keeps the confirmed CHR-001 read-only when a pending file finishes after disconnect', async () => {
    vi.stubGlobal('FileReader', DeferredFileReader);
    const { container, socket } = await connectToValidChr001();
    const fileInput = requiredElement(
      container.querySelector<HTMLInputElement>('[data-character-art-file]'),
      'CHR-001 character art file input',
    );
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File([new Uint8Array([0])], 'deferred.png')],
    });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(DeferredFileReader.instances).toHaveLength(1);

    act(() => socket.serverClose(1006, 'connection lost during file read'));
    expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();

    act(() => {
      DeferredFileReader.instances[0]?.complete(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
    });
    await flushAsyncWork();

    expect(socket.sent).toHaveLength(3);
    expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();
    expect(container.querySelector('[data-client-state="ready"]')).toBeNull();
    expect(container.textContent).toContain('Переподключиться');
    expect(container.querySelector('[data-character-art-local-error]')?.textContent).toContain(
      'черновик недоступен',
    );
  });

  it('does not guess an unsupported file type or leave Continue active while reading', async () => {
    vi.stubGlobal('FileReader', DeferredFileReader);
    const { container, socket } = await connectToValidChr001();
    const continueAction = requiredElement(
      container.querySelector<HTMLButtonElement>(
        '[data-atlas-action="Сохранить идентичность и продолжить"]',
      ),
      'CHR-001 Continue action',
    );
    const fileInput = requiredElement(
      container.querySelector<HTMLInputElement>('[data-character-art-file]'),
      'CHR-001 character art file input',
    );
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File([new Uint8Array([0x47, 0x49, 0x46])], 'not-an-image.png')],
    });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(fileInput.closest('fieldset')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[data-character-art-status]')?.textContent).toContain(
      'Чтение файла',
    );
    expect(
      container.querySelector('[data-atlas-action="Сохранить идентичность и продолжить"]'),
    ).toBeNull();
    const sentWhileReading = socket.sent.length;
    act(() => continueAction.click());
    expect(socket.sent).toHaveLength(sentWhileReading);

    act(() => {
      DeferredFileReader.instances[0]?.complete(new Uint8Array([0x47, 0x49, 0x46]));
    });
    await flushAsyncWork();
    expect(socket.sent).toHaveLength(3);
    expect(container.querySelector('[data-character-art-local-error]')?.textContent).toContain(
      'не является PNG или JPEG',
    );
    expect(fileInput.closest('fieldset')?.getAttribute('aria-busy')).toBe('false');
    expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
  });

  it.each([
    ['FILE_TOO_LARGE', '12 МБ'],
    ['MEDIA_SIGNATURE_MISMATCH', 'Сигнатура файла'],
  ] as const)(
    'shows host art refusal %s as a field error without internal identifiers',
    async (reason, expectedText) => {
      const { container, socket } = await connectToValidChr001();
      await chooseFile(
        requiredElement(
          container.querySelector<HTMLInputElement>('[data-character-art-file]'),
          'CHR-001 character art file input',
        ),
        new File(
          [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
          'portrait.png',
        ),
      );
      const request = decodedClientMessageV3(socket, 3);
      if (request.messageType !== 'character.identity-draft.replace') {
        throw new Error('test setup: art identity replacement not sent');
      }

      deliver(
        socket,
        checkedHostTextV3({
          draftUpdateId: request.draftUpdateId,
          messageType: 'character.identity-draft.refusal',
          presentationUnchanged: true,
          protocolVersion: WIRE_PROTOCOL_V3_VERSION,
          refusal: {
            code: 'INVALID_FIELD',
            error: { field: 'artAssetKeyOrLocalFile', reason },
          },
          revisions: { ...REVISIONS, projectionRevision: 10 },
          scope: request.scope,
        }),
      );

      const alert = requiredElement(
        container.querySelector<HTMLElement>(
          '[data-identity-refusal-field="artAssetKeyOrLocalFile"]',
        ),
        'CHR-001 character art host refusal',
      );
      expect(alert.closest('fieldset')?.querySelector('[data-character-art-file]')).not.toBeNull();
      expect(alert.textContent).toContain('Поле «Арт персонажа»');
      expect(alert.textContent).toContain(expectedText);
      expect(alert.textContent).not.toContain(reason);
      expect(alert.textContent).not.toContain('INVALID_FIELD');
      expect(alert.textContent).not.toMatch(/Rule ID/iu);
      expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
    },
  );

  it('removes Continue from the executable DOM cache while confirmed CHR-001 values are dirty', async () => {
    const { container, socket } = await connectToValidChr001();
    const continueAction = requiredElement(
      container.querySelector<HTMLButtonElement>(
        '[data-atlas-action="Сохранить идентичность и продолжить"]',
      ),
      'CHR-001 Continue action',
    );

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]'),
        'CHR-001 sex selector',
      ),
      '',
    );

    expect(decodedClientMessageV3(socket, 3)).toMatchObject({
      messageType: 'character.identity-draft.replace',
      values: {
        age: 1,
        artAssetKeyOrLocalFile: null,
        description: 'Подтверждённая идентичность',
        massKg: 0.1,
        name: 'Алиса',
        sex: null,
      },
    });
    expect(container.querySelector('[data-identity-dirty="true"]')).not.toBeNull();
    expect(
      container.querySelector('[data-atlas-action="Сохранить идентичность и продолжить"]'),
    ).toBeNull();
    expect(container.querySelector('[data-host-field="sex"]')?.textContent).toContain('FEMALE');
    const sentAfterInvalidReplacement = socket.sent.length;
    act(() => continueAction.click());
    expect(socket.sent).toHaveLength(sentAfterInvalidReplacement);
  });

  it('sends the exact checkpoint, accepts CHR-010, freezes sex, and keeps race selectors local', async () => {
    const { container, socket } = await connectToValidChr001();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Сохранить идентичность и продолжить"]',
        ),
        'CHR-001 Continue action',
      ).click();
    });

    expect(decodedClientMessageV1(socket, 3)).toEqual({
      commandId: IDENTITY_CHECKPOINT_COMMAND_ID,
      commandKind: 'workflow-command',
      expectedRevisions: { ...REVISIONS, projectionRevision: 10 },
      messageType: 'command.request',
      payload: {
        stage: 'IDENTITY',
        characterDraftId: CHARACTER_DRAFT_ID,
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
        draftRevision: 0,
        name: 'Алиса',
        description: 'Подтверждённая идентичность',
        artAssetKeyOrLocalFile: null,
        age: 1,
        sex: 'FEMALE',
        massKg: 0.1,
      },
      protocolVersion: WIRE_PROTOCOL_VERSION,
      role: 'player',
      workflowCommandId: IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
    });
    expect(
      container.querySelector('[data-atlas-action="Сохранить идентичность и продолжить"]'),
    ).toBeNull();

    deliver(socket, checkedHostTextV1(checkpointTerminal(IDENTITY_CHECKPOINT_COMMAND_ID)));
    const sentAfterCheckpoint = socket.sent.length;
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]'),
        'frozen CHR-001 sex selector',
      ),
      'MALE',
    );
    expect(socket.sent).toHaveLength(sentAfterCheckpoint);
    expect(container.querySelector<HTMLSelectElement>('[data-identity-field="sex"]')?.value).toBe(
      'FEMALE',
    );

    deliver(socket, checkedHostTextV2(commandDestinationSnapshot(IDENTITY_CHECKPOINT_COMMAND_ID)));

    expect(container.querySelector('[data-atlas-form-id="CHR-010"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).toBeNull();
    expect(container.querySelector('[data-identity-field="sex"]')).toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-010`,
    );
    expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(3);
    for (const actionKey of ['CHR-010::CTA::001', 'CHR-010::CTA::002', 'CHR-010::CTA::003']) {
      expect(container.querySelector(`[data-atlas-action-key="${actionKey}"]`)).toBeNull();
    }
    expect(
      container.querySelector('[data-host-field="raceConsequencesPreview"]')?.textContent,
    ).toContain('null');
    expect(container.querySelector('[data-host-field="choiceLockStatus"]')?.textContent).toContain(
      'UNLOCKED',
    );

    const sentBeforeRaceChoices = socket.sent.length;
    for (const [label, choice] of [
      ['Выбрать Единого', 'UNITED'],
      ['Выбрать Вольного', 'FREE'],
      ['Выбрать Чистого', 'PURE'],
    ] as const) {
      act(() => {
        requiredElement(
          container.querySelector<HTMLButtonElement>(`[data-atlas-action="${label}"]`),
          `CHR-010 ${choice} selector`,
        ).click();
      });
      expect(container.querySelector('[data-race-choice-draft]')?.textContent).toContain(choice);
      expect(container.querySelector('[data-host-field="raceChoice"]')?.textContent).toContain(
        'null',
      );
      const expectedConfirmation = choice === 'PURE' ? 'CHR-010::CTA::002' : 'CHR-010::CTA::001';
      expect(
        container.querySelector(`[data-atlas-action-key="${expectedConfirmation}"]`),
      ).not.toBeNull();
      expect(
        container.querySelector(
          `[data-atlas-action-key="${
            expectedConfirmation === 'CHR-010::CTA::001' ? 'CHR-010::CTA::002' : 'CHR-010::CTA::001'
          }"]`,
        ),
      ).toBeNull();
      expect(socket.sent).toHaveLength(sentBeforeRaceChoices);
    }
  });

  it.each([
    {
      base: chr010Base,
      confirmationLabel: 'Подтвердить Чистого',
      formId: 'CHR-010',
      hostConsequenceField: 'raceConsequencesPreview',
      optionSelector: '[data-race-consequence-option]',
      optionCount: 3,
      revision: 0,
      selectedConsequenceSelector: '[data-race-consequences="Чистый"]',
      selectors: ['Выбрать Единого', 'Выбрать Вольного', 'Выбрать Чистого'],
    },
    {
      base: chr016Base,
      confirmationLabel: 'Подтвердить способ получения симбионтов',
      formId: 'CHR-016',
      hostConsequenceField: 'modeConsequences',
      optionSelector: '[data-mode-consequence-option]',
      optionCount: 2,
      revision: 1,
      selectedConsequenceSelector:
        '[data-mode-consequences="UNITED"] [data-stat-modifier-kind="ADDITIVE_STAT_MODIFIERS"]',
      selectors: ['Выбрать ручное получение симбионтов', 'Выбрать случайное получение симбионтов'],
    },
    {
      base: chr002Base,
      confirmationLabel: 'Подтвердить метод характеристик',
      formId: 'CHR-002',
      hostConsequenceField: 'methodConsequences',
      optionSelector: '[data-method-consequence-option]',
      optionCount: 3,
      revision: 3,
      selectedConsequenceSelector: '[data-terminal-rule="MANDATORY_ACCEPT"]',
      selectors: [
        'Выбрать классический метод',
        'Выбрать авантюристский метод',
        'Выбрать «Всё или ничего»',
      ],
    },
  ] as const)(
    'renders every $formId consequence option before selection and keeps every selector local',
    async ({
      base,
      confirmationLabel,
      formId,
      hostConsequenceField,
      optionCount,
      optionSelector,
      revision,
      selectedConsequenceSelector,
      selectors,
    }) => {
      const { container, socket } = await connectToWizardBase(base(), revision);
      const options = requiredElement(
        container.querySelector(`[data-character-consequence-options="${formId}"]`),
        `${formId} consequence options`,
      );
      expect(options.querySelectorAll(optionSelector)).toHaveLength(optionCount);
      expect(container.querySelector('[data-character-creation-consequence]')).toBeNull();
      expect(
        container.querySelector(`[data-host-field="${hostConsequenceField}"]`)?.textContent,
      ).toContain('null');
      expect(container.querySelector('[data-host-field="draftRevision"]')?.textContent).toContain(
        String(revision),
      );

      const sentBeforeSelectors = socket.sent.length;
      for (const label of selectors) {
        act(() => {
          requiredElement(
            container.querySelector<HTMLButtonElement>(`[data-atlas-action="${label}"]`),
            `${formId} ${label} selector`,
          ).click();
        });
        expect(socket.sent).toHaveLength(sentBeforeSelectors);
        expect(
          container.querySelector(`[data-host-field="${hostConsequenceField}"]`)?.textContent,
        ).toContain('null');
        expect(container.querySelector('[data-host-field="draftRevision"]')?.textContent).toContain(
          String(revision),
        );
      }

      const selectedConsequences = requiredElement(
        container.querySelector('[data-character-creation-consequence]'),
        `${formId} selected consequences`,
      );
      expect(selectedConsequences.querySelector(selectedConsequenceSelector)).not.toBeNull();
      act(() => {
        requiredElement(
          container.querySelector<HTMLButtonElement>(`[data-atlas-action="${confirmationLabel}"]`),
          `${formId} confirmation`,
        ).click();
      });
      expect(decodedClientMessageV1(socket, socket.sent.length - 1)).toMatchObject({
        expectedRevisions: entityRevisions(revision),
        messageType: 'command.request',
      });
    },
  );

  it.each([
    ['UNITED', UNITED_MODE_OPTIONS],
    ['FREE', FREE_MODE_OPTIONS],
  ] as const)(
    'keeps %s mode alternatives identical between CHR-010 preview and CHR-016 options',
    async (raceChoice, modeOptions) => {
      const raceConnection = await connectToWizardBase(chr010Base(), 0);
      const modeProjection = {
        ...CHR_016_PROJECTION,
        modeConsequenceOptions: modeOptions,
        raceChoice,
      } as const;
      const modeConnection = await connectToWizardBase(chr016Base(modeProjection), 1);
      const raceOption = requiredElement(
        raceConnection.container.querySelector(`[data-race-consequence-option="${raceChoice}"]`),
        `${raceChoice} race consequence option`,
      );
      const modeOptionList = requiredElement(
        modeConnection.container.querySelector('[data-character-consequence-options="CHR-016"]'),
        `${raceChoice} mode consequence options`,
      );

      for (const mode of ['MANUAL', 'RANDOM'] as const) {
        const nested = requiredElement(
          raceOption.querySelector(
            `[data-mode-alternative="${mode}"] [data-mode-consequences="${raceChoice}"]`,
          ),
          `${raceChoice} ${mode} nested mode consequences`,
        );
        const direct = requiredElement(
          modeOptionList.querySelector(
            `[data-mode-consequence-option="${mode}"] [data-mode-consequences="${raceChoice}"]`,
          ),
          `${raceChoice} ${mode} direct mode consequences`,
        );
        expect(nested.textContent).toBe(direct.textContent);
      }

      if (raceChoice === 'FREE') {
        const random = requiredElement(
          raceOption.querySelector('[data-mode-alternative="RANDOM"]'),
          'FREE RANDOM mode alternative',
        );
        expect(
          random.querySelector('[data-stat-modifier-kind="NO_STAT_MODIFIERS"]')?.textContent,
        ).toContain('Нет');
      }
    },
  );

  it('scopes PURE NOT_APPLICABLE copy to race modifiers controlled by acquisition mode', async () => {
    const { container } = await connectToWizardBase(chr010Base(), 0);
    const pure = requiredElement(
      container.querySelector('[data-race-consequence-option="PURE"]'),
      'PURE race consequence option',
    );
    const conditional = requiredElement(
      pure.querySelector('[data-race-stat-modifiers-by-acquisition-mode="NOT_APPLICABLE"]'),
      'PURE race modifiers by acquisition mode',
    );
    expect(conditional.textContent).toContain(
      'Расовые поправки по способу получения симбионтов: не применяются',
    );
    expect(conditional.textContent).not.toContain('этапа навыков');
  });

  it('renders the race-owned granted skill and positive no-grant variants', async () => {
    const { container } = await connectToWizardBase(chr010Base(), 0);
    const united = requiredElement(
      container.querySelector('[data-race-consequence-option="UNITED"]'),
      'UNITED consequence option',
    );
    expect(united.querySelector('[data-granted-skills="GRANTED_SKILLS"]')?.textContent).toContain(
      'Идущий вслед за болью',
    );
    expect(united.querySelector('[data-granted-skill="FOLLOWING_PAIN"]')).not.toBeNull();

    for (const raceChoice of ['FREE', 'PURE'] as const) {
      const option = requiredElement(
        container.querySelector(`[data-race-consequence-option="${raceChoice}"]`),
        `${raceChoice} consequence option`,
      );
      expect(
        option.querySelector('[data-granted-skills="NO_GRANTED_SKILLS"]')?.textContent,
      ).toContain('Нет');
    }
  });

  it('walks CHR-010 through CHR-016 and CHR-036 to CHR-002 method selection', async () => {
    const { container, socket } = await connectToChr010();

    const sentBeforeRace = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Единого"]'),
        'CHR-010 UNITED selector',
      ).click();
    });
    expect(socket.sent).toHaveLength(sentBeforeRace);
    expect(container.querySelector('[data-character-creation-choice]')?.textContent).toContain(
      'UNITED',
    );
    const selectedRaceConsequences = requiredElement(
      container.querySelector('[data-character-creation-consequence]'),
      'selected UNITED consequences',
    );
    expect(
      selectedRaceConsequences.querySelector('[data-race-consequences="Единый"]'),
    ).not.toBeNull();
    expect(
      selectedRaceConsequences.querySelector('[data-mode-alternative="MANUAL"]')?.textContent,
    ).toContain('−7');
    expect(
      selectedRaceConsequences.querySelector('[data-mode-alternative="RANDOM"]')?.textContent,
    ).toContain('−3');
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить Единого или Вольного"]',
        ),
        'CHR-010 confirmation',
      ).click();
    });
    const raceRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(raceRequest).toEqual({
      commandId: raceRequest.messageType === 'command.request' ? raceRequest.commandId : '',
      commandKind: 'workflow-command',
      expectedRevisions: ENTITY_REVISIONS,
      messageType: 'command.request',
      payload: {
        characterDraftId: CHARACTER_DRAFT_ID,
        draftRevision: 0,
        raceChoice: 'UNITED',
        sourceFormId: 'CHR-010',
        stage: 'RACE_AND_METHOD',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      protocolVersion: WIRE_PROTOCOL_VERSION,
      role: 'player',
      workflowCommandId: SET_DECIDE_WORKFLOW_COMMAND_ID,
    });
    if (raceRequest.messageType !== 'command.request') throw new Error('missing race command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          raceRequest.commandId,
          { nextFormId: 'CHR-016', raceChoice: 'UNITED', sourceFormId: 'CHR-010' },
          1,
          1,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(setDecisionDestinationSnapshot(raceRequest.commandId, chr016Base(), 1)),
    );

    expect(container.querySelector('[data-atlas-form-id="CHR-016"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-016`,
    );
    const sentBeforeAcquisition = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Выбрать ручное получение симбионтов"]',
        ),
        'CHR-016 MANUAL selector',
      ).click();
    });
    expect(socket.sent).toHaveLength(sentBeforeAcquisition);
    const selectedModeConsequences = requiredElement(
      container.querySelector('[data-character-creation-consequence]'),
      'selected MANUAL consequences',
    );
    expect(
      selectedModeConsequences.querySelector('[data-mode-consequences="UNITED"]'),
    ).not.toBeNull();
    expect(
      selectedModeConsequences.querySelector('[data-stat-modifier="S"]')?.textContent,
    ).toContain('−7');
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить способ получения симбионтов"]',
        ),
        'CHR-016 confirmation',
      ).click();
    });
    const acquisitionRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(acquisitionRequest).toMatchObject({
      commandKind: 'workflow-command',
      expectedRevisions: entityRevisions(1),
      messageType: 'command.request',
      payload: {
        characterDraftId: CHARACTER_DRAFT_ID,
        draftRevision: 1,
        sourceFormId: 'CHR-016',
        stage: 'RACE_AND_METHOD',
        symbiontAcquisitionMode: 'MANUAL',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: SET_DECIDE_WORKFLOW_COMMAND_ID,
    });
    if (acquisitionRequest.messageType !== 'command.request') {
      throw new Error('missing acquisition command');
    }
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          acquisitionRequest.commandId,
          {
            nextFormId: 'CHR-036',
            sourceFormId: 'CHR-016',
            symbiontAcquisitionMode: 'MANUAL',
          },
          2,
          2,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(acquisitionRequest.commandId, chr036Base(), 2),
      ),
    );

    expect(container.querySelector('[data-atlas-form-id="CHR-036"]')).not.toBeNull();
    const sentBeforeDice = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Выбрать автоматические броски"]',
        ),
        'CHR-036 AUTO selector',
      ).click();
    });
    expect(socket.sent).toHaveLength(sentBeforeDice);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить режим дайсов создания"]',
        ),
        'CHR-036 confirmation',
      ).click();
    });
    const diceRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(diceRequest).toMatchObject({
      expectedRevisions: entityRevisions(2),
      messageType: 'command.request',
      payload: {
        characterDraftId: CHARACTER_DRAFT_ID,
        diceInputMode: 'AUTO',
        draftRevision: 2,
        sourceFormId: 'CHR-036',
        stage: 'RACE_AND_METHOD',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: SET_DECIDE_WORKFLOW_COMMAND_ID,
    });
    if (diceRequest.messageType !== 'command.request') throw new Error('missing dice command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          diceRequest.commandId,
          { diceInputMode: 'AUTO', nextFormId: 'CHR-002', sourceFormId: 'CHR-036' },
          3,
          3,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(setDecisionDestinationSnapshot(diceRequest.commandId, chr002Base(), 3)),
    );

    expect(container.querySelector('[data-atlas-form-id="CHR-002"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-002`,
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-002::CTA::001"]')).toBeNull();
    const sentAtMethodBoundary = socket.sent.length;
    for (const [label, value] of [
      ['Выбрать классический метод', 'CLASSIC'],
      ['Выбрать авантюристский метод', 'ADVENTUROUS'],
      ['Выбрать «Всё или ничего»', 'ALL_OR_NOTHING'],
    ] as const) {
      act(() => {
        requiredElement(
          container.querySelector<HTMLButtonElement>(`[data-atlas-action="${label}"]`),
          `CHR-002 ${value} selector`,
        ).click();
      });
      expect(container.querySelector('[data-character-creation-choice]')?.textContent).toContain(
        value,
      );
      expect(container.querySelector('[data-atlas-action-key="CHR-002::CTA::001"]')).not.toBeNull();
      expect(socket.sent).toHaveLength(sentAtMethodBoundary);
    }
  });

  it('bridges CHR-002 confirmation and keeps seven MANUAL faces local until submit', async () => {
    const { container, socket } = await connectToWizardBase(chr002Base(), 3);
    const sentBeforeMethod = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Выбрать классический метод"]',
        ),
        'CHR-002 CLASSIC selector',
      ).click();
    });
    expect(socket.sent).toHaveLength(sentBeforeMethod);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить метод характеристик"]',
        ),
        'CHR-002 confirmation',
      ).click();
    });
    const methodRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(methodRequest).toMatchObject({
      expectedRevisions: entityRevisions(3),
      messageType: 'command.request',
      payload: {
        characterDraftId: CHARACTER_DRAFT_ID,
        draftRevision: 3,
        sourceFormId: 'CHR-002',
        stage: 'RACE_AND_METHOD',
        statMethod: 'CLASSIC',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: SET_DECIDE_WORKFLOW_COMMAND_ID,
    });
    if (methodRequest.messageType !== 'command.request') throw new Error('missing method command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          methodRequest.commandId,
          {
            branchUuid: BRANCH_UUID,
            nextFormId: 'CHR-003',
            setRollRequestId: SET_ROLL_REQUEST_ID,
            sourceFormId: 'CHR-002',
            statMethod: 'CLASSIC',
          },
          4,
          4,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(setDecisionDestinationSnapshot(methodRequest.commandId, chr003Base(), 4)),
    );

    const inputs = [...container.querySelectorAll<HTMLInputElement>('[data-stat-roll-input]')];
    expect(inputs).toHaveLength(7);
    expect(container.querySelector('[data-atlas-action-key="CHR-003::CTA::002"]')).toBeNull();
    const sentBeforeFaces = socket.sent.length;
    const faces = [2, 3, 4, 5, 6, 7, 8];
    inputs.forEach((input, index) => {
      inputNumber(input, faces[index]!);
      expect(socket.sent).toHaveLength(sentBeforeFaces);
      const commit = container.querySelector('[data-atlas-action-key="CHR-003::CTA::002"]');
      if (index === 6) expect(commit).not.toBeNull();
      else expect(commit).toBeNull();
    });
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Зафиксировать текущий набор характеристик"]',
        ),
        'CHR-003 commit',
      ).click();
    });
    const rollRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(rollRequest).toMatchObject({
      expectedRevisions: entityRevisions(4),
      messageType: 'command.request',
      payload: {
        branchUuid: BRANCH_UUID,
        characterDraftId: CHARACTER_DRAFT_ID,
        draftRevision: 4,
        manualFacesOrNull: faces,
        setRollRequestId: SET_ROLL_REQUEST_ID,
        sourceFormId: 'CHR-003',
        stage: 'STAT_ROLLS',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: ROLL_COMMIT_WORKFLOW_COMMAND_ID,
    });
  });

  it('submits AUTO as null and restores the CLASSIC decision with the original set receipt after replay', async () => {
    const { container, socket } = await connectToWizardBase(chr003Base(CHR_003_AUTO_PROJECTION), 4);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Зафиксировать текущий набор характеристик"]',
        ),
        'CHR-003 AUTO commit',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(request).toMatchObject({
      messageType: 'command.request',
      payload: {
        branchUuid: BRANCH_UUID,
        characterDraftId: CHARACTER_DRAFT_ID,
        draftRevision: 4,
        manualFacesOrNull: null,
        setRollRequestId: SET_ROLL_REQUEST_ID,
        sourceFormId: 'CHR-003',
        stage: 'STAT_ROLLS',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: ROLL_COMMIT_WORKFLOW_COMMAND_ID,
    });
    if (request.messageType !== 'command.request') throw new Error('missing AUTO roll command');
    act(() => socket.serverClose(1006, 'transport lost'));
    act(() => {
      requiredElement(
        [...container.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent === 'Переподключиться',
        ) ?? null,
        'reconnect button',
      ).click();
    });
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect');
    expect(reconnect.unacknowledgedCommandIds).toEqual([request.commandId]);
    deliver(
      resumedSocket,
      checkedHostTextV1(
        rollCommitTerminal(
          request.commandId,
          SET_ROLL_RECEIPT_ID,
          CLASSIC_AUTO_SET_RESULT,
          5,
          true,
        ),
      ),
    );
    const decision = setDecisionBase('CHR-005', {
      ...setDecisionProjection('CHR-005', { draftRevision: 5 }),
      acceptedSetReceiptId: SET_ROLL_RECEIPT_ID,
    });
    deliverPair(
      resumedSocket,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: entityRevisions(5),
      }),
      reconnectWizardSnapshot(reconnect.reconnectRequestId, decision, 5),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-005"]')).not.toBeNull();
    expect(
      container.querySelector('[data-host-field="acceptedSetReceiptId"]')?.textContent,
    ).toContain(SET_ROLL_RECEIPT_ID);
    expect(container.querySelector('[data-atlas-action-key="CHR-005::CTA::001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-003::CTA::002"]')).toBeNull();
  });

  it.each([
    ['wrong decision form', '$.receipt.result.nextFormId'],
    ['different set receipt', '$.presentation.base.roleFilteredPayload'],
  ] as const)('rejects a CLASSIC roll with a %s', async (mismatch, path) => {
    const { container, socket } = await connectToWizardBase(chr003Base(CHR_003_AUTO_PROJECTION), 4);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-003::CTA::002"]'),
        'CHR-003 roll',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('Missing CLASSIC roll request');
    const result =
      mismatch === 'wrong decision form'
        ? { ...CLASSIC_AUTO_SET_RESULT, nextFormId: 'CHR-006' }
        : CLASSIC_AUTO_SET_RESULT;
    deliver(
      socket,
      checkedHostTextV1(rollCommitTerminal(request.commandId, SET_ROLL_RECEIPT_ID, result, 5)),
    );
    if (mismatch === 'different set receipt') {
      expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
      const decision = setDecisionBase('CHR-005', {
        ...setDecisionProjection('CHR-005', { draftRevision: 5 }),
        acceptedSetReceiptId: 'another-set-receipt',
      });
      deliver(
        socket,
        checkedHostTextV2(setDecisionDestinationSnapshot(request.commandId, decision, 5)),
      );
    }
    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(decodedClientMessageV1(socket, socket.sent.length - 1)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: { code: 'UNRECOGNIZED', path },
    });
    expect(container.querySelector('[data-atlas-action-key="CHR-005::CTA::001"]')).toBeNull();
  });

  it('keeps the AUTO roll CTA absent without the ROLL-COMMIT capability', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(
      socket,
      capabilities({
        executableWorkflowCommandIds: [
          IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
          SET_DECIDE_WORKFLOW_COMMAND_ID,
        ],
        revisions: entityRevisions(4),
      }),
      reconnectWizardSnapshot(
        REQUEST_ID,
        { ...chr003Base(CHR_003_AUTO_PROJECTION), availableActionKeys: [] },
        4,
      ),
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-003::CTA::002"]')).toBeNull();
    expect(socket.sent).toHaveLength(1);
  });

  it('keeps CHR-004 MANUAL confirmation local and returns the completed critical chain to its signed decision', async () => {
    const pendingProjection = {
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      commandId: null,
      confirmationFace: null,
      confirmationReceiptId: null,
      confirmationRollRequestId: CONFIRMATION_ROLL_REQUEST_ID,
      criticalQueueIndex: 0,
      diceInputModeSnapshot: 'MANUAL',
      draftRevision: 5,
      originFace: 20,
      returnDecisionFormId: 'CHR-005',
      setRollReceiptId: SET_ROLL_RECEIPT_ID,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    } as const;
    const { container, socket } = await connectToWizardBase(chr004Base(pendingProjection), 5);
    expect(container.querySelector('[data-atlas-action-key="CHR-004::CTA::001"]')).toBeNull();
    const sentBeforeInput = socket.sent.length;
    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-confirmation-roll-input]'),
        'CHR-004 MANUAL face',
      ),
      14,
    );
    expect(socket.sent).toHaveLength(sentBeforeInput);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Зафиксировать текущий подтверждающий бросок"]',
        ),
        'CHR-004 confirmation commit',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(request).toMatchObject({
      expectedRevisions: entityRevisions(5),
      messageType: 'command.request',
      payload: {
        branchUuid: BRANCH_UUID,
        characterDraftId: CHARACTER_DRAFT_ID,
        confirmationRollRequestId: CONFIRMATION_ROLL_REQUEST_ID,
        criticalQueueIndex: 0,
        draftRevision: 5,
        manualFaceOrNull: 14,
        setRollReceiptId: SET_ROLL_RECEIPT_ID,
        sourceFormId: 'CHR-004',
        stage: 'STAT_ROLLS',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      },
      workflowCommandId: ROLL_COMMIT_WORKFLOW_COMMAND_ID,
    });
    if (request.messageType !== 'command.request') throw new Error('missing confirmation command');
    const confirmationReceiptId = 'confirmation-receipt-1';
    const result = {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 6,
      confirmationFace: 14,
      confirmationReceiptId,
      confirmationRollRequestId: CONFIRMATION_ROLL_REQUEST_ID,
      criticalQueueIndex: 0,
      draftRevision: 6,
      nextConfirmationRollRequestIdOrNull: null,
      nextFormId: 'CHR-005',
      originFace: 20,
      outcomeOrNull: {
        creationCriticalPenaltyOrNull: null,
        criticalGrade: 0,
        criticalPolarity: 'NONE',
        setEntryIndex: 0,
        value: 20,
      },
      returnDecisionFormId: 'CHR-005',
      setRollReceiptId: SET_ROLL_RECEIPT_ID,
      sourceFormId: 'CHR-004',
      stage: 'STAT_ROLLS',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(rollCommitTerminal(request.commandId, confirmationReceiptId, result, 6)),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          request.commandId,
          setDecisionBase('CHR-005', {
            ...setDecisionProjection('CHR-005', { draftRevision: 6 }),
            acceptedSetReceiptId: SET_ROLL_RECEIPT_ID,
          }),
          6,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-character-set-decision="PENDING"]')).not.toBeNull();
    expect(
      container.querySelector('[data-host-field="acceptedSetReceiptId"]')?.textContent,
    ).toContain(SET_ROLL_RECEIPT_ID);
    expect(container.querySelector('[data-atlas-action-key="CHR-005::CTA::001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-004::CTA::001"]')).toBeNull();
  });

  it('routes PURE directly from CHR-010 to CHR-036 without a synthetic CHR-016 step', async () => {
    const { container, socket } = await connectToChr010();
    const sentBeforePure = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Чистого"]'),
        'CHR-010 PURE selector',
      ).click();
    });
    expect(socket.sent).toHaveLength(sentBeforePure);
    expect(container.querySelector('[data-atlas-action-key="CHR-010::CTA::001"]')).toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Подтвердить Чистого"]'),
        'CHR-010 PURE confirmation',
      ).click();
    });
    const raceRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (raceRequest.messageType !== 'command.request') throw new Error('missing PURE command');
    expect(raceRequest.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 0,
      raceChoice: 'PURE',
      sourceFormId: 'CHR-010',
      stage: 'RACE_AND_METHOD',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          raceRequest.commandId,
          { nextFormId: 'CHR-036', raceChoice: 'PURE', sourceFormId: 'CHR-010' },
          1,
          1,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          raceRequest.commandId,
          chr036Base({ ...CHR_036_PROJECTION, draftRevision: 1 }),
          1,
        ),
      ),
    );

    expect(container.querySelector('[data-atlas-form-id="CHR-016"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-036"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-036`,
    );
    expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(2);
  });

  it('replays SET-DECIDE after its receipt arrived but the signed destination was lost', async () => {
    const { container, socket } = await connectToChr010();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Единого"]'),
        'CHR-010 UNITED selector',
      ).click();
    });
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить Единого или Вольного"]',
        ),
        'CHR-010 confirmation',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing race command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          request.commandId,
          { nextFormId: 'CHR-016', raceChoice: 'UNITED', sourceFormId: 'CHR-010' },
          1,
          1,
        ),
      ),
    );
    act(() => socket.serverClose(1006, 'SET-DECIDE destination lost'));
    act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    expect(reconnect.unacknowledgedCommandIds).toEqual([request.commandId]);

    deliver(
      resumedSocket,
      checkedHostTextV1(
        setDecisionTerminal(
          request.commandId,
          { nextFormId: 'CHR-016', raceChoice: 'UNITED', sourceFormId: 'CHR-010' },
          1,
          1,
          true,
        ),
      ),
    );
    deliverPair(
      resumedSocket,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: entityRevisions(1),
      }),
      reconnectWizardSnapshot(reconnect.reconnectRequestId, chr016Base(), 1),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-016"]')).not.toBeNull();
  });

  it('keeps a historic SET-DECIDE receipt while accepting the latest forward destination', async () => {
    const { container, socket } = await connectToChr010();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Единого"]'),
        'CHR-010 UNITED selector',
      ).click();
    });
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить Единого или Вольного"]',
        ),
        'CHR-010 confirmation',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing race command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          request.commandId,
          { nextFormId: 'CHR-016', raceChoice: 'UNITED', sourceFormId: 'CHR-010' },
          1,
          1,
          true,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          request.commandId,
          chr002Base({ ...CHR_002_PROJECTION, draftRevision: 3 }),
          3,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-002"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-002`,
    );
  });

  it('refuses a historic SET-DECIDE replay that claims an impossible forward delta', async () => {
    const { container, socket } = await connectToChr010();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Единого"]'),
        'CHR-010 UNITED selector',
      ).click();
    });
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Подтвердить Единого или Вольного"]',
        ),
        'CHR-010 confirmation',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing race command');
    deliver(
      socket,
      checkedHostTextV1(
        setDecisionTerminal(
          request.commandId,
          { nextFormId: 'CHR-016', raceChoice: 'UNITED', sourceFormId: 'CHR-010' },
          1,
          1,
          true,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          request.commandId,
          chr002Base({ ...CHR_002_PROJECTION, draftRevision: 2 }),
          2,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-002"]')).toBeNull();
    expect(decodedClientMessageV1(socket, socket.sent.length - 1)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: { path: '$.presentation.base.roleFilteredPayload.draftRevision' },
    });
  });

  it('keeps confirmation absent when SET-DECIDE capability was not advertised', async () => {
    const { container, socket } = await connectToChr010(
      capabilities({ executableWorkflowCommandIds: [IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID] }),
    );
    const sentBeforeChoice = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Выбрать Единого"]'),
        'CHR-010 UNITED selector',
      ).click();
    });

    expect(container.querySelector('[data-character-creation-choice]')?.textContent).toContain(
      'UNITED',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-010::CTA::001"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-010::CTA::002"]')).toBeNull();
    expect(socket.sent).toHaveLength(sentBeforeChoice);
  });

  it.each([
    {
      label: 'missing choiceLockStatus',
      mutate: (message: ProjectionSnapshotV2Message): ProjectionSnapshotV2Message => {
        const { choiceLockStatus: _missing, ...projection } = CHR_010_PROJECTION;
        return {
          ...message,
          presentation: {
            ...message.presentation,
            base: { ...message.presentation.base, roleFilteredPayload: projection },
          },
        };
      },
      path: '$.presentation.base.roleFilteredPayload.choiceLockStatus',
    },
    {
      label: 'extra initial action',
      mutate: (message: ProjectionSnapshotV2Message): ProjectionSnapshotV2Message => ({
        ...message,
        presentation: {
          ...message.presentation,
          base: {
            ...message.presentation.base,
            availableActionKeys: [
              ...message.presentation.base.availableActionKeys,
              'CHR-010::CTA::003',
            ],
          },
        },
      }),
      path: '$.presentation.base.availableActionKeys',
    },
    {
      label: 'route binding mismatch',
      mutate: (message: ProjectionSnapshotV2Message): ProjectionSnapshotV2Message => ({
        ...message,
        presentation: {
          ...message.presentation,
          base: {
            ...message.presentation.base,
            routeBindings: [
              {
                parameterIndex: 0,
                source: 'inherited',
                value: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              },
            ],
          },
        },
      }),
      path: '$.presentation.base.roleFilteredPayload.characterDraftId',
    },
    {
      label: 'checkpoint receipt mismatch',
      mutate: (message: ProjectionSnapshotV2Message): ProjectionSnapshotV2Message => ({
        ...message,
        presentation: {
          ...message.presentation,
          base: {
            ...message.presentation.base,
            roleFilteredPayload: {
              ...CHR_010_PROJECTION,
              wizardCheckpointId: 'another-checkpoint',
            },
          },
        },
      }),
      path: '$.presentation.base.roleFilteredPayload.wizardCheckpointId',
    },
  ])('refuses a CHR-010 destination with $label', async ({ mutate, path }) => {
    const { container, socket } = await connectToValidChr001();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Сохранить идентичность и продолжить"]',
        ),
        'CHR-001 Continue action',
      ).click();
    });
    deliver(socket, checkedHostTextV1(checkpointTerminal(IDENTITY_CHECKPOINT_COMMAND_ID)));
    deliver(
      socket,
      checkedHostTextV2(mutate(commandDestinationSnapshot(IDENTITY_CHECKPOINT_COMMAND_ID))),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-010"]')).toBeNull();
    expect(decodedClientMessageV1(socket, 4)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: { path },
    });
  });

  it('replays a checkpoint after its receipt arrived but the CHR-010 snapshot was lost', async () => {
    const { container, socket } = await connectToValidChr001();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>(
          '[data-atlas-action="Сохранить идентичность и продолжить"]',
        ),
        'CHR-001 Continue action',
      ).click();
    });
    deliver(socket, checkedHostTextV1(checkpointTerminal(IDENTITY_CHECKPOINT_COMMAND_ID)));
    act(() => socket.serverClose(1006, 'destination snapshot lost'));
    act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    expect(reconnect.unacknowledgedCommandIds).toEqual([IDENTITY_CHECKPOINT_COMMAND_ID]);

    deliver(
      resumedSocket,
      checkedHostTextV1(checkpointTerminal(IDENTITY_CHECKPOINT_COMMAND_ID, true)),
    );
    deliverPair(
      resumedSocket,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: ENTITY_REVISIONS,
      }),
      reconnectChr010Snapshot(reconnect.reconnectRequestId),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-010"]')).not.toBeNull();
    expect(container.querySelector('[data-identity-field="sex"]')).toBeNull();
  });

  it('rejects a whitespace-only wizard checkpoint identity before caching CHR-001', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(socket);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Игрок"]'),
        'APP-001 player action',
      ).click();
    });
    deliver(
      socket,
      checkedHostTextV2(
        navigationSnapshot(
          {
            availableActionKeys: ['APP-002::CTA::007'],
            formId: 'APP-002',
            formType: 'screen',
            roleFilteredPayload: APP_002_PROJECTION,
            routeBindings: [],
            routeTemplate: '/player',
          },
          9,
          PLAYER_NAVIGATION_REQUEST_ID,
        ),
      ),
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Создать персонажа"]'),
        'APP-002 create-character action',
      ).click();
    });
    deliver(
      socket,
      checkedHostTextV2(
        navigationSnapshot(
          {
            availableActionKeys: [],
            formId: 'CHR-001',
            formType: 'screen',
            roleFilteredPayload: { ...CHR_001_PROJECTION, wizardCheckpointId: '   ' },
            routeBindings: [
              { parameterIndex: 0, source: 'executor-allocated', value: CHARACTER_DRAFT_ID },
            ],
            routeTemplate: '/player/characters/:localCharacterId/create/chr-001',
          },
          10,
          CHARACTER_NAVIGATION_REQUEST_ID,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-001"]')).toBeNull();
    expect(decodedClientMessageV1(socket, 3)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: {
        code: 'UNRECOGNIZED',
        path: '$.presentation.base.roleFilteredPayload.wizardCheckpointId',
        value: '   ',
      },
    });
  });

  it('keeps the prior presentation after a matching navigation refusal', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(socket);
    const confirmedUrl = window.location.href;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action="Игрок"]'),
        'APP-001 player action',
      ).click();
    });

    deliver(
      socket,
      checkedHostTextV2({
        messageType: 'navigation.form-action.refusal',
        navigationRequestId: PLAYER_NAVIGATION_REQUEST_ID,
        presentationUnchanged: true,
        protocolVersion: WIRE_PROTOCOL_V2_VERSION,
        refusal: { code: 'NAVIGATION_UNAVAILABLE' },
        revisions: REVISIONS,
      }),
    );

    expect(container.querySelector('[data-client-state="navigation-refusal"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-002"]')).toBeNull();
    expect(window.location.href).toBe(confirmedUrl);
    expect(container.textContent).toContain('NAVIGATION_UNAVAILABLE');
  });

  it('rejects missing or malformed host fields without rendering a fallback', async () => {
    const { bootState: _bootState, ...missingBootState } = HOST_PROJECTION;
    const scenarios = [
      {
        projection: missingBootState,
        refusalPath: '$.presentation.base.roleFilteredPayload.bootState',
      },
      {
        projection: { ...HOST_PROJECTION, baselineCompatibility: {} },
        refusalPath:
          '$.presentation.base.roleFilteredPayload.baselineCompatibility.builtAgainstTuple',
      },
      {
        projection: { ...HOST_PROJECTION, integrityStatus: {} },
        refusalPath: '$.presentation.base.roleFilteredPayload.integrityStatus.changed',
      },
    ] as const;

    for (const scenario of scenarios) {
      const { container, socket } = await connectClient();
      open(socket);
      deliver(socket, checkedHostTextV2(capabilities()));
      deliver(
        socket,
        checkedHostTextV2(
          snapshot({
            presentation: {
              ...snapshot().presentation,
              base: {
                ...snapshot().presentation.base,
                roleFilteredPayload: scenario.projection,
              },
            },
          }),
        ),
      );

      expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
      expect(container.querySelector('[data-host-field="bootState"]')).toBeNull();
      expect(container.querySelector('[data-atlas-form-id="APP-001"]')).toBeNull();
      expect(decodedClientMessageV1(socket, 1)).toMatchObject({
        messageType: 'protocol.refusal',
        refusal: {
          code: 'INVALID_SHAPE',
          path: scenario.refusalPath,
        },
      });
    }
  });

  it('shows a checked v1 host refusal as a state distinct from disconnect', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    const refusal = {
      messageType: 'protocol.refusal',
      protocolVersion: WIRE_PROTOCOL_VERSION,
      refusal: { code: 'UNRECOGNIZED', path: '$.projectionRole', value: 'gm' },
      relatedCommandId: null,
    } as const satisfies HostToClientMessage;

    deliver(socket, checkedHostTextV1(refusal));

    expect(container.querySelector('[data-client-state="host-refusal"]')).not.toBeNull();
    expect(container.querySelector('[data-client-state="disconnected"]')).toBeNull();
    expect(container.textContent).toContain('UNRECOGNIZED');
    expect(socket.sent).toHaveLength(1);
    expect(socket.closeCalls).toContainEqual({ code: 4002, reason: 'wire frame refused' });
  });

  it('keeps the confirmed snapshot read-only after a connection loss', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(socket);

    act(() => {
      socket.serverClose(1006, 'LAN link lost');
    });

    expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();
    expect(container.textContent).toContain('Последняя подтверждённая проекция');
    expect(container.querySelector('[data-host-field="buildVersion"]')?.textContent).toBe(
      'host-build-36',
    );
    const fieldset = requiredElement(container.querySelector('fieldset'), 'read-only fieldset');
    expect(fieldset.hasAttribute('disabled')).toBe(true);
    const buttons = [...fieldset.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.matches(':disabled'))).toBe(true);
  });

  it('refuses malformed text and preserves a prior snapshot read-only', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(socket);

    deliver(socket, '{');

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-host-field="buildVersion"]')?.textContent).toBe(
      'host-build-36',
    );
    expect(container.querySelector('fieldset')?.hasAttribute('disabled')).toBe(true);
    expect(decodedClientMessageV1(socket, 1)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: { code: 'MALFORMED_JSON', path: '$' },
    });
  });

  it('refuses a binary frame instead of coercing it to text', async () => {
    const { container, socket } = await connectClient();
    open(socket);

    deliver(socket, new Uint8Array([1, 2, 3]));

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(decodedClientMessageV1(socket, 1)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: {
        code: 'INVALID_SHAPE',
        expected: 'text application frame',
        path: '$',
      },
    });
  });

  it.each([
    {
      expectedPath: '$.messageType',
      label: 'extra capability frame',
      send: (socket: FakeWebSocket) => {
        deliver(socket, checkedHostTextV2(capabilities()));
        deliver(socket, checkedHostTextV2(capabilities()));
      },
    },
    {
      expectedPath: '$.messageType',
      label: 'intervening v1 frame',
      send: (socket: FakeWebSocket) => {
        deliver(socket, checkedHostTextV2(capabilities()));
        deliver(
          socket,
          checkedHostTextV1({
            messageType: 'protocol.refusal',
            protocolVersion: WIRE_PROTOCOL_VERSION,
            refusal: { code: 'UNRECOGNIZED', path: '$.deviceId', value: 'stale' },
            relatedCommandId: null,
          }),
        );
      },
    },
    {
      expectedPath: '$.messageType',
      label: 'v2 frame before capabilities',
      send: (socket: FakeWebSocket) => {
        deliver(
          socket,
          checkedHostTextV2({
            messageType: 'navigation.form-action.refusal',
            navigationRequestId: 'intervening-navigation',
            presentationUnchanged: true,
            protocolVersion: WIRE_PROTOCOL_V2_VERSION,
            refusal: { code: 'NAVIGATION_UNAVAILABLE' },
            revisions: REVISIONS,
          }),
        );
      },
    },
    {
      expectedPath: '$.messageType',
      label: 'v3 identity frame before capabilities',
      send: (socket: FakeWebSocket) => {
        deliver(
          socket,
          checkedHostTextV3({
            draftUpdateId: 'intervening-identity',
            messageType: 'character.identity-draft.refusal',
            presentationUnchanged: true,
            protocolVersion: WIRE_PROTOCOL_V3_VERSION,
            refusal: { code: 'DRAFT_UNAVAILABLE' },
            revisions: REVISIONS,
            scope: {
              characterDraftId: CHARACTER_DRAFT_ID,
              contextId: CONTEXT_ID,
              sourceFormId: 'CHR-001',
              wizardCheckpointId: WIZARD_CHECKPOINT_ID,
            },
          }),
        );
      },
    },
    {
      expectedPath: '$.presentation.assignment.correlationId',
      label: 'correlation mismatch',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            assignment: { correlationId: 'another-request', reason: 'RECONNECT' },
          },
        });
      },
    },
    {
      expectedPath: '$.presentation.assignment.reason',
      label: 'foreign assignment reason',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            assignment: { correlationId: REQUEST_ID, reason: 'FORM_ACTION' },
          },
        });
      },
    },
    {
      expectedPath: '$.revisions',
      label: 'revision mismatch',
      send: (socket: FakeWebSocket) => {
        deliverPair(socket, capabilities(), {
          ...snapshot(),
          revisions: { ...REVISIONS, projectionRevision: REVISIONS.projectionRevision + 1 },
        });
      },
    },
    {
      expectedPath: '$.messageType',
      label: 'missing capability frame',
      send: (socket: FakeWebSocket) => deliver(socket, checkedHostTextV2(snapshot())),
    },
    {
      expectedPath: '$.projectionRole',
      label: 'non-null bootstrap role',
      send: (socket: FakeWebSocket) =>
        deliverPair(socket, capabilities(), { ...snapshot(), projectionRole: 'gm' }),
    },
    {
      expectedPath: null,
      label: 'read-only CHR-001 without a retained player context',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            base: chr001Base(),
          },
          projectionRole: 'player',
        });
      },
    },
    {
      expectedCode: 'INVALID_SHAPE' as const,
      expectedPath: '$.presentation.base.roleFilteredPayload.sex',
      label: 'CHR-001 projection without sex',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        const projection = Object.fromEntries(
          Object.entries(CHR_001_PROJECTION).filter(([key]) => key !== 'sex'),
        );
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: { ...value.presentation, base: chr001Base(projection) },
          projectionRole: 'player',
        });
      },
    },
    {
      expectedPath: '$.presentation.base.roleFilteredPayload.sex',
      label: 'CHR-001 projection with unknown sex',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            base: chr001Base({ ...CHR_001_PROJECTION, sex: 'OTHER' }),
          },
          projectionRole: 'player',
        });
      },
    },
    {
      expectedPath: '$.presentation.base.availableActionKeys',
      label: 'arbitrary partial action set',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            base: { ...value.presentation.base, availableActionKeys: APP_001_ACTION_KEYS.slice(1) },
          },
        });
      },
    },
    {
      expectedPath: null,
      label: 'ordinary player shell without local GM launch',
      send: (socket: FakeWebSocket) => {
        const value = snapshot();
        deliverPair(socket, capabilities(), {
          ...value,
          presentation: {
            ...value.presentation,
            base: {
              ...value.presentation.base,
              availableActionKeys: APP_001_ACTION_KEYS.filter((key) => key !== 'APP-001::CTA::002'),
            },
          },
        });
      },
    },
  ])(
    'handles $label fail closed or as negative space',
    async ({ expectedCode, expectedPath, label, send }) => {
      const { container, socket } = await connectClient();
      open(socket);

      send(socket);

      if (expectedPath === null) {
        expect(container.querySelector('[data-client-state="ready"]')).not.toBeNull();
        expect(container.querySelectorAll('[data-atlas-action]')).toHaveLength(
          label.startsWith('read-only') ? 1 : 3,
        );
        return;
      }
      expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
      expect(container.querySelector('[data-atlas-form-id="APP-001"]')).toBeNull();
      expect(decodedClientMessageV1(socket, 1)).toMatchObject({
        messageType: 'protocol.refusal',
        refusal: { code: expectedCode ?? 'UNRECOGNIZED', path: expectedPath },
      });
    },
  );

  it.each([
    ['missing deviceId', Promise.resolve(identityResponse({}))],
    [
      'uppercase deviceId',
      Promise.resolve(identityResponse({ deviceId: DEVICE_ID.toUpperCase() })),
    ],
    ['malformed deviceId', Promise.resolve(identityResponse({ deviceId: 'not-a-uuid' }))],
    [
      'non-success HTTP response',
      Promise.resolve(
        identityResponse({ error: 'device identity unavailable: not initialized' }, 503),
      ),
    ],
    ['malformed JSON response', Promise.resolve(new Response('{', { status: 200 }))],
  ])('blocks the session on %s without generating a substitute', async (_label, response) => {
    const { container } = mountClient(response);
    await flushAsyncWork();

    expect(container.querySelector('[data-client-state="client-error"]')).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(container.textContent).toMatch(/device identity|JSON/u);
    if (_label === 'non-success HTTP response') {
      expect(container.textContent).toContain('device identity unavailable: not initialized');
    }
  });

  it('discards staged capabilities when the socket closes before the snapshot', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliver(socket, checkedHostTextV2(capabilities()));

    act(() => socket.serverClose(1006, 'pair interrupted'));

    expect(container.querySelector('[data-client-state="disconnected"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="APP-001"]')).toBeNull();
  });

  it('keeps a committed snapshot read-only when an extra capability arrives', async () => {
    const { container, socket } = await connectClient();
    open(socket);
    deliverPair(socket);
    deliver(socket, checkedHostTextV2(capabilities()));

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-host-field="buildVersion"]')?.textContent).toBe(
      'host-build-36',
    );
    expect(container.querySelector('fieldset')?.hasAttribute('disabled')).toBe(true);
  });

  it.each(['read.result', 'read.refusal'] as const)(
    'refuses a decoded v1 host message that the reconnect did not request (%s)',
    async (messageType) => {
      const { container, socket } = await connectClient();
      open(socket);
      const unexpected = {
        protocolVersion: WIRE_PROTOCOL_VERSION,
        requestId: 'unexpected-read',
        revisions: REVISIONS,
        ...(messageType === 'read.result'
          ? { messageType, result: {} }
          : { messageType, refusal: { code: 'UNRECOGNIZED', path: '$.transition', value: null } }),
      } as const satisfies HostToClientMessage;

      deliver(socket, checkedHostTextV1(unexpected));

      expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
      expect(decodedClientMessageV1(socket, 1)).toMatchObject({
        messageType: 'protocol.refusal',
        refusal: { code: 'UNRECOGNIZED', path: '$.messageType', value: messageType },
      });
    },
  );

  it.each(['CHR-005', 'CHR-006', 'CHR-007', 'CHR-008'] as const)(
    'sends the exact field-minimal ACCEPT_SET payload from %s',
    async (formId) => {
      const { container, socket } = await connectToWizardBase(setDecisionBase(formId), 6);
      expect(
        container.querySelector(
          `[data-host-field="${formId === 'CHR-005' ? 'acceptedSetReceiptId' : 'setReceiptId'}"]`,
        ),
      ).not.toBeNull();
      expect(
        container.querySelector(
          `[data-host-field="${formId === 'CHR-005' ? 'setReceiptId' : 'acceptedSetReceiptId'}"]`,
        ),
      ).toBeNull();

      act(() => {
        requiredElement(
          container.querySelector<HTMLButtonElement>(
            `[data-atlas-action-key="${formId}::CTA::001"]`,
          ),
          `${formId} accept action`,
        ).click();
      });
      const request = decodedClientMessageV1(socket, socket.sent.length - 1);
      expect(request).toMatchObject({
        messageType: 'command.request',
        workflowCommandId: SET_DECIDE_WORKFLOW_COMMAND_ID,
      });
      if (request.messageType !== 'command.request') throw new Error('missing accept command');
      expect(request.payload).toEqual({
        characterDraftId: CHARACTER_DRAFT_ID,
        decision: 'ACCEPT_SET',
        draftRevision: 6,
        sourceFormId: formId,
        stage: 'STAT_ROLLS',
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      });
      expect(container.querySelector(`[data-atlas-action-key^="${formId}::CTA::"]`)).toBeNull();
    },
  );

  it('accepts an immutable set through exact result, replay and initial CHR-009', async () => {
    const formId = 'CHR-005';
    const { container, socket } = await connectToWizardBase(setDecisionBase(formId), 6);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-005::CTA::001"]'),
        'CHR-005 accept action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing accept command');
    const receiptId = 'accepted-decision-receipt';
    const revisions = entityRevisions(7);
    const result = {
      acceptedSetReceiptId: DECISION_SET_RECEIPT_ID,
      assignmentMode: 'ROLLED_BIJECTION',
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 7,
      decision: 'ACCEPT_SET',
      draftRevision: 7,
      nextFormId: 'CHR-009',
      sourceFormId: formId,
      stage: 'STAT_ROLLS',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(statSetDecisionTerminal(request.commandId, receiptId, result, revisions)),
    );
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, receiptId, result, revisions, true),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.commandId,
          'COMMAND_DESTINATION',
          chr009Base(chr009Projection('ROLLED_BIJECTION', 'UNITED')),
          [],
          revisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-009"]')).not.toBeNull();
    expect(
      container.querySelector('[data-stat-assignment-validation="ASSIGNMENT_INVALID"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key^="CHR-009::CTA::"]')).toBeNull();
  });

  it('opens CHR-028 as an unbound semantic top layer and CANCEL restores the unchanged set', async () => {
    const formId = 'CHR-005';
    const base = setDecisionBase(formId);
    const { container, socket } = await connectToWizardBase(base, 6);
    const { openRevisions } = openSetAbandonmentDialog(container, socket, formId, base, 6);
    const dialog = requiredElement(
      container.querySelector<HTMLDialogElement>('dialog[open][data-atlas-form-id="CHR-028"]'),
      'CHR-028 dialog',
    );
    expect(dialog.getAttribute('aria-labelledby')).toBe('CHR-028-title');
    const underlay = requiredElement(
      container.querySelector<HTMLElement>('main[data-atlas-form-id="CHR-005"]'),
      'CHR-005 underlay',
    ).closest('fieldset');
    expect(underlay?.hasAttribute('disabled')).toBe(true);
    expect(
      requiredElement(
        dialog.querySelector('[data-chr-028-decision]'),
        'CHR-028 role-filtered details',
      ).textContent,
    ).not.toMatch(/branchUuid|random|seed|Rule ID/u);

    act(() => {
      requiredElement(
        dialog.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-028::CTA::002"]'),
        'CHR-028 cancel action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing cancel command');
    expect(request.expectedRevisions).toEqual(openRevisions);
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      decision: 'CANCEL',
      draftRevision: 6,
      sourceFormId: 'CHR-028',
      stage: 'STAT_ROLLS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receiptId = 'cancel-wire-receipt';
    const result = {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 6,
      decision: 'CANCEL',
      decisionReceiptIdOrNull: null,
      draftRevision: 6,
      nextFormId: formId,
      originDecisionFormId: formId,
      sourceFormId: 'CHR-028',
      stage: 'STAT_ROLLS',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, receiptId, result, openRevisions),
      ),
    );
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, receiptId, result, openRevisions, true),
      ),
    );
    const closedRevisions = { ...openRevisions, projectionRevision: 8 };
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.commandId,
          'COMMAND_DESTINATION',
          base,
          [],
          closedRevisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-028"]')).toBeNull();
    expect(container.querySelector('[data-character-set-decision="PENDING"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-005::CTA::002"]')).not.toBeNull();
  });

  it('refuses a CANCEL receipt whose branch ID collides with the current set receipt', async () => {
    const formId = 'CHR-005';
    const base = setDecisionBase(formId);
    const { container, socket } = await connectToWizardBase(base, 6);
    const { openRevisions } = openSetAbandonmentDialog(container, socket, formId, base, 6);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-028::CTA::002"]'),
        'CHR-028 cancel action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing cancel command');

    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(
          request.commandId,
          'cancel-collision-receipt',
          {
            branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
            branchUuid: DECISION_SET_RECEIPT_ID,
            characterDraftId: CHARACTER_DRAFT_ID,
            checkpointId: WIZARD_CHECKPOINT_ID,
            checkpointOwnerId: CHARACTER_DRAFT_ID,
            checkpointRevision: 6,
            decision: 'CANCEL',
            decisionReceiptIdOrNull: null,
            draftRevision: 6,
            nextFormId: formId,
            originDecisionFormId: formId,
            sourceFormId: 'CHR-028',
            stage: 'STAT_ROLLS',
          },
          openRevisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(decodedClientMessageV1(socket, socket.sent.length - 1)).toMatchObject({
      messageType: 'protocol.refusal',
      refusal: { path: '$.receipt.result.branchUuid' },
    });
  });

  it('reconciles a lost transient CANCEL when reconnect restores the exact durable origin', async () => {
    const formId = 'CHR-005';
    const base = setDecisionBase(formId);
    const { container, socket } = await connectToWizardBase(base, 6);
    openSetAbandonmentDialog(container, socket, formId, base, 6);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-028::CTA::002"]'),
        'CHR-028 cancel action',
      ).click();
    });
    const cancel = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (cancel.messageType !== 'command.request') throw new Error('missing cancel command');
    act(() => socket.serverClose(1006, 'host restarted before transient receipt'));
    act(() => {
      requiredElement(
        [...container.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent === 'Переподключиться',
        ) ?? null,
        'reconnect button',
      ).click();
    });
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    expect(reconnect.unacknowledgedCommandIds).toEqual([cancel.commandId]);
    const revisions = { actorVisibilityRevision: 0, projectionRevision: 8, stateRevision: 6 };
    deliverPair(
      resumedSocket,
      capabilities({ reconnectRequestId: reconnect.reconnectRequestId, revisions }),
      setDecisionPresentationSnapshot(
        reconnect.reconnectRequestId,
        'RECONNECT',
        base,
        [],
        revisions,
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-028"]')).toBeNull();
    expect(container.querySelector('[data-character-set-decision="PENDING"]')).not.toBeNull();
  });

  it('CONFIRM point-buy closes CHR-028 and publishes initial CHR-009', async () => {
    const formId = 'CHR-005';
    const base = setDecisionBase(formId);
    const { container, socket } = await connectToWizardBase(base, 6);
    const { openRevisions } = openSetAbandonmentDialog(container, socket, formId, base, 6);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-028::CTA::001"]'),
        'CHR-028 confirm action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing confirm command');
    expect(request.expectedRevisions).toEqual(openRevisions);
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      decision: 'CONFIRM',
      draftRevision: 6,
      sourceFormId: 'CHR-028',
      stage: 'STAT_ROLLS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receiptId = 'point-buy-decision-receipt';
    const consequences = abandonmentConsequences(formId, 1);
    const revisions = { actorVisibilityRevision: 0, projectionRevision: 8, stateRevision: 7 };
    const result = {
      abandonedSetReceiptIds: [DECISION_SET_RECEIPT_ID],
      alternateDecision: 'USE_POINT_BUY_90',
      assignmentModeOrNull: 'POINT_BUY_90',
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 7,
      decision: 'CONFIRM',
      draftRevision: 7,
      irreversibleConsequences: consequences,
      nextAttemptIndexOrNull: null,
      nextFormId: 'CHR-009',
      nextSetRollRequestIdOrNull: null,
      originDecisionFormId: formId,
      sourceFormId: 'CHR-028',
      sourceSetReceiptIdOrNull: null,
      stage: 'STAT_ROLLS',
      transitionKind: 'CLASSIC_TO_90',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(statSetDecisionTerminal(request.commandId, receiptId, result, revisions)),
    );
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, receiptId, result, revisions, true),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.commandId,
          'COMMAND_DESTINATION',
          chr009Base(chr009Projection('POINT_BUY_90', 'FREE')),
          [],
          revisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-028"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-009"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(0);
  });

  it('keeps point-buy local until exact 90 and checkpoints only the seven stat values', async () => {
    const projection = chr009Projection('POINT_BUY_90', 'FREE');
    const { container, socket } = await connectToWizardBase(chr009Base(projection), 7);
    expect(container.querySelector('[data-atlas-action-key="CHR-009::CTA::002"]')).toBeNull();
    const values = { C: 5, D: 20, I: 10, M: 20, S: 20, W: 5, Z: 10 } as const;
    for (const [statCode, value] of Object.entries(values)) {
      inputNumber(
        requiredElement(
          container.querySelector<HTMLInputElement>(`[data-stat-assignment="${statCode}"]`),
          `${statCode} point-buy input`,
        ),
        value,
      );
    }
    expect(
      container.querySelector('[data-stat-assignment-validation="READY_TO_CHECKPOINT"]'),
    ).not.toBeNull();
    const cInput = requiredElement(
      container.querySelector<HTMLInputElement>('[data-stat-assignment="C"]'),
      'C point-buy input',
    );
    inputNumber(cInput, 4);
    expect(
      container.querySelector('[data-stat-assignment-validation="ASSIGNMENT_INVALID"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-009::CTA::002"]')).toBeNull();
    inputNumber(cInput, 5);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-009::CTA::002"]'),
        'CHR-009 classless checkpoint',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing assignment command');
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 7,
      pointBuyStats: values,
      sourceFormId: 'CHR-009',
      stage: 'STAT_ASSIGNMENT',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receiptId = 'point-assignment-receipt';
    const revisions = entityRevisions(8);
    const result = {
      assignmentMode: 'POINT_BUY_90',
      baseStats: values,
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 8,
      draftRevision: 8,
      nextFormId: 'CHR-012',
      raceChoice: 'FREE',
      rolledAssignmentsOrNull: null,
      sourceFormId: 'CHR-009',
      sourceSetReceiptIdOrNull: null,
      stage: 'STAT_ASSIGNMENT',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(statSetDecisionTerminal(request.commandId, receiptId, result, revisions)),
    );
    act(() => socket.serverClose(1006, 'assignment destination lost'));
    act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    expect(reconnect.unacknowledgedCommandIds).toEqual([request.commandId]);
    deliver(
      resumedSocket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, receiptId, result, revisions, true),
      ),
    );
    deliverPair(
      resumedSocket,
      capabilities({ reconnectRequestId: reconnect.reconnectRequestId, revisions }),
      reconnectWizardSnapshot(reconnect.reconnectRequestId, chr012Base(values), 8),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).not.toBeNull();
    expect(container.querySelector('[data-stat-breakdown]')).not.toBeNull();
    expect(container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(1);
    expect(container.querySelector('[data-atlas-action-key="CHR-012::CTA::001"]')).not.toBeNull();
  });

  it('accepts a historic PURE assignment replay paired with the next signed class checkpoint', async () => {
    const { baseStats, container, reconnect, resumedSocket } =
      await beginPendingPureAssignmentReconnect();
    const option = PURE_CLASS_OPTIONS[1];
    const revisions = entityRevisions(9);
    deliverPair(
      resumedSocket,
      capabilities({ reconnectRequestId: reconnect.reconnectRequestId, revisions }),
      reconnectWizardSnapshot(
        reconnect.reconnectRequestId,
        chr012Base(baseStats, {
          classModifiersOrNull: option.classConsequences.statModifiers,
          draftRevision: 9,
          mandatoryClassSkillOrNull: option.mandatoryClassSkill,
          skillStageStats: { C: 1, D: 11, I: 3, M: 10, S: 9, W: 2, Z: 9 },
        }),
        9,
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).not.toBeNull();
    expect(container.querySelector('[data-mandatory-class-skill]')?.textContent).toContain(
      'PURE_STALKER',
    );
  });

  it.each([
    ['a two-checkpoint revision jump', 10, true],
    ['a CHR-012 projection without class facts', 9, false],
  ] as const)(
    'rejects a historic PURE assignment replay followed by %s',
    async (_, revision, withClass) => {
      const { baseStats, container, reconnect, resumedSocket } =
        await beginPendingPureAssignmentReconnect();
      const option = PURE_CLASS_OPTIONS[1];
      const revisions = entityRevisions(revision);
      deliverPair(
        resumedSocket,
        capabilities({ reconnectRequestId: reconnect.reconnectRequestId, revisions }),
        reconnectWizardSnapshot(
          reconnect.reconnectRequestId,
          chr012Base(baseStats, {
            classModifiersOrNull: withClass ? option.classConsequences.statModifiers : null,
            draftRevision: revision,
            mandatoryClassSkillOrNull: withClass ? option.mandatoryClassSkill : null,
            skillStageStats: withClass ? { C: 1, D: 11, I: 3, M: 10, S: 9, W: 2, Z: 9 } : baseStats,
          }),
          revision,
        ),
      );

      expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
      expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).toBeNull();
    },
  );

  it('drops an uncommitted CHR-009 assignment when reconnect restores the signed initial form', async () => {
    const base = chr009Base(chr009Projection('POINT_BUY_85', 'UNITED'));
    const { container, socket } = await connectToWizardBase(base, 7);
    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-stat-assignment="S"]'),
        'S point-buy input',
      ),
      20,
    );
    act(() => socket.serverClose(1006, 'local assignment lost'));
    act(() => requiredElement(container.querySelector('button'), 'reconnect action').click());
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect request');
    deliverPair(
      resumedSocket,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: entityRevisions(7),
      }),
      reconnectWizardSnapshot(reconnect.reconnectRequestId, base, 7),
    );

    expect(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-stat-assignment="S"]'),
        'restored S point-buy input',
      ).value,
    ).toBe('');
    expect(
      container.querySelector('[data-stat-assignment-validation="ASSIGNMENT_INVALID"]'),
    ).not.toBeNull();
  });

  it.each([false, true])(
    'checks CHR-012 controls against a read-only session (checkpoint action %s)',
    async (action) => {
      const { container, socket } = await connectClient();
      open(socket);
      const stats = { C: 10, D: 10, I: 10, M: 10, S: 10, W: 10, Z: 10 };
      const base = chr012Base(stats);
      deliverPair(
        socket,
        capabilities({ executableWorkflowCommandIds: [], revisions: entityRevisions(8) }),
        reconnectWizardSnapshot(
          REQUEST_ID,
          { ...base, availableActionKeys: action ? base.availableActionKeys : [] },
          8,
        ),
      );
      expect(container.querySelector('[data-atlas-action-key="CHR-012::CTA::001"]')).toBeNull();
      if (action) {
        expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
        expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).toBeNull();
      } else {
        expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
        expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).not.toBeNull();
      }
    },
  );

  it('refuses authority-only metadata in the CHR-012 player projection', async () => {
    const stats = { C: 10, D: 10, I: 10, M: 10, S: 10, W: 10, Z: 10 } as const;
    const base = chr012Base(stats);
    const { container } = await connectToWizardBase(
      { ...base, roleFilteredPayload: { ...base.roleFilteredPayload, rngSeed: 'leak' } },
      8,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-host-field="rngSeed"]')).toBeNull();
  });

  it('refuses a CHR-012 breakdown whose signed total does not match its modifier rows', async () => {
    const stats = { C: 10, D: 10, I: 10, M: 10, S: 10, W: 10, Z: 10 } as const;
    const { container } = await connectToWizardBase(
      chr012Base(stats, { skillStageStats: { ...stats, S: 11 } }),
      8,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).toBeNull();
  });

  it('refuses CHR-011 host options that reuse one mandatory skill across classes', async () => {
    const base = chr011Base();
    const options: {
      readonly classConsequences: {
        readonly statModifiers: readonly { readonly delta: number; readonly statCode: string }[];
      };
      readonly mandatoryClassSkill: {
        readonly bonus: number;
        readonly skillKey: string;
        readonly slotCost: number;
      };
      readonly pureClass: string;
    }[] = [...PURE_CLASS_OPTIONS];
    options[1] = {
      ...options[1]!,
      mandatoryClassSkill: {
        ...options[1]!.mandatoryClassSkill,
        skillKey: options[0]!.mandatoryClassSkill.skillKey,
      },
    };
    const { container } = await connectToWizardBase(
      { ...base, roleFilteredPayload: { ...base.roleFilteredPayload, classOptions: options } },
      8,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-011"]')).toBeNull();
  });

  it('preserves rolled index provenance, then confirms a host-owned PURE class into CHR-012', async () => {
    const projection = chr009Projection('ROLLED_BIJECTION', 'PURE');
    const { container, socket } = await connectToWizardBase(chr009Base(projection), 7);
    const indices = { C: 0, D: 5, I: 2, M: 4, S: 6, W: 1, Z: 3 } as const;
    for (const statCode of Object.keys(indices)) {
      select(
        requiredElement(
          container.querySelector<HTMLSelectElement>(`[data-stat-assignment="${statCode}"]`),
          `${statCode} duplicate assignment`,
        ),
        '0',
      );
    }
    expect(
      container.querySelector('[data-stat-assignment-validation="ASSIGNMENT_INVALID"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-009::CTA::001"]')).toBeNull();
    for (const [statCode, index] of Object.entries(indices)) {
      select(
        requiredElement(
          container.querySelector<HTMLSelectElement>(`[data-stat-assignment="${statCode}"]`),
          `${statCode} rolled assignment`,
        ),
        String(index),
      );
    }
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-009::CTA::001"]'),
        'CHR-009 PURE checkpoint',
      ).click();
    });
    const assignmentRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (assignmentRequest.messageType !== 'command.request') {
      throw new Error('missing rolled assignment command');
    }
    expect(assignmentRequest.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 7,
      setEntryIndexByStat: indices,
      sourceFormId: 'CHR-009',
      stage: 'STAT_ASSIGNMENT',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const baseStats = { C: 1, D: 6, I: 3, M: 5, S: 7, W: 2, Z: 4 } as const;
    const rolledAssignmentsOrNull = (['S', 'D', 'M', 'Z', 'I', 'W', 'C'] as const).map(
      (statCode) => ({ ...SOURCE_ENTRIES[indices[statCode]]!, statCode }),
    );
    const assignmentReceiptId = 'rolled-assignment-receipt';
    const assignmentRevisions = entityRevisions(8);
    const assignmentResult = {
      assignmentMode: 'ROLLED_BIJECTION',
      baseStats,
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 8,
      draftRevision: 8,
      nextFormId: 'CHR-011',
      raceChoice: 'PURE',
      rolledAssignmentsOrNull,
      sourceFormId: 'CHR-009',
      sourceSetReceiptIdOrNull: DECISION_SET_RECEIPT_ID,
      stage: 'STAT_ASSIGNMENT',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(
          assignmentRequest.commandId,
          assignmentReceiptId,
          assignmentResult,
          assignmentRevisions,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(
          assignmentRequest.commandId,
          assignmentReceiptId,
          assignmentResult,
          assignmentRevisions,
          true,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(assignmentRequest.commandId, chr011Base(), 8),
      ),
    );
    const selectorWireCount = socket.sent.length;
    const selectorRevisions = { ...assignmentRevisions };
    const selectorActionKeys: readonly string[] = [
      'CHR-011::CTA::003',
      'CHR-011::CTA::004',
      'CHR-011::CTA::005',
    ];
    for (const [actionKey, option] of [
      ['CHR-011::CTA::003', PURE_CLASS_OPTIONS[0]],
      ['CHR-011::CTA::005', PURE_CLASS_OPTIONS[2]],
      ['CHR-011::CTA::004', PURE_CLASS_OPTIONS[1]],
    ] as const) {
      act(() => {
        requiredElement(
          container.querySelector<HTMLButtonElement>(`[data-atlas-action-key="${actionKey}"]`),
          `${option.pureClass} selector`,
        ).click();
      });
      expect(socket.sent).toHaveLength(selectorWireCount);
      expect(container.querySelector('[data-selected-pure-class]')?.textContent).toBe(
        option.pureClass,
      );
      const selectedOption = requiredElement(
        container.querySelector(`[data-pure-class-option="${option.pureClass}"]`),
        `${option.pureClass} host option`,
      );
      const [consequences, mandatorySkill] = selectedOption.querySelectorAll('pre');
      expect(consequences?.textContent).toBe(JSON.stringify(option.classConsequences, null, 2));
      expect(mandatorySkill?.textContent).toBe(JSON.stringify(option.mandatoryClassSkill, null, 2));
      const visibleActionKeys = [
        ...container.querySelectorAll<HTMLElement>('[data-atlas-action-key]'),
      ].map((element) => element.dataset['atlasActionKey'] ?? '');
      expect(visibleActionKeys.filter((key) => !selectorActionKeys.includes(key))).toEqual([
        'CHR-011::CTA::001',
      ]);
    }
    const confirmWireCount = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-011::CTA::001"]'),
        'CHR-011 class confirm',
      ).click();
    });
    expect(socket.sent).toHaveLength(confirmWireCount + 1);
    const classRequest = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (classRequest.messageType !== 'command.request') throw new Error('missing class command');
    expect(classRequest.expectedRevisions).toEqual(selectorRevisions);
    expect(classRequest.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 8,
      pureClass: 'STALKER',
      sourceFormId: 'CHR-011',
      stage: 'STAT_ASSIGNMENT',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(container.querySelector('[data-atlas-action-key^="CHR-011::CTA::"]')).toBeNull();
    const option = PURE_CLASS_OPTIONS[1];
    const classReceiptId = 'pure-class-receipt';
    const classRevisions = entityRevisions(9);
    const classResult = {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 9,
      classConsequences: option.classConsequences,
      draftRevision: 9,
      mandatoryClassSkill: option.mandatoryClassSkill,
      nextFormId: 'CHR-012',
      pureClass: 'STALKER',
      sourceFormId: 'CHR-011',
      stage: 'STAT_ASSIGNMENT',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(
          classRequest.commandId,
          classReceiptId,
          classResult,
          classRevisions,
        ),
      ),
    );
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(
          classRequest.commandId,
          classReceiptId,
          classResult,
          classRevisions,
          true,
        ),
      ),
    );
    const skillStageStats = { C: 1, D: 11, I: 3, M: 10, S: 9, W: 2, Z: 9 } as const;
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          classRequest.commandId,
          chr012Base(baseStats, {
            classModifiersOrNull: option.classConsequences.statModifiers,
            draftRevision: 9,
            mandatoryClassSkillOrNull: option.mandatoryClassSkill,
            skillStageStats,
          }),
          9,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-012"]')).not.toBeNull();
    expect(container.querySelector('[data-mandatory-class-skill]')?.textContent).toContain(
      'PURE_STALKER',
    );
    expect(container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(1);
    act(() =>
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-012::CTA::001"]'),
        'CHR-012 skill eligibility checkpoint',
      ).click(),
    );
    const eligibility = decodedClientMessageV1(socket, socket.sent.length - 1);
    expect(eligibility).toMatchObject({
      messageType: 'command.request',
      workflowCommandId: IDENTITY_CHECKPOINT_WORKFLOW_COMMAND_ID,
      expectedRevisions: classRevisions,
    });
    if (eligibility.messageType !== 'command.request')
      throw Error('Missing skill eligibility checkpoint');
    expect(eligibility.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      draftRevision: 9,
      stage: 'SKILLS',
      sourceFormId: 'CHR-012',
    });
  });

  it('CONFIRM adventurous abandonment lands on the exact fresh CHR-003 attempt', async () => {
    const formId = 'CHR-006';
    const base = setDecisionBase(formId);
    const { container, socket } = await connectToWizardBase(base, 6);
    const { openRevisions } = openSetAbandonmentDialog(container, socket, formId, base, 6);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-028::CTA::001"]'),
        'CHR-028 confirm action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing confirm command');
    expect(request.expectedRevisions).toEqual(openRevisions);
    const receiptId = 'next-attempt-decision-receipt';
    const nextSetRollRequestId = 'set-roll-request-2';
    const consequences = abandonmentConsequences(formId, 1);
    const revisions = { actorVisibilityRevision: 0, projectionRevision: 8, stateRevision: 7 };
    const result = {
      abandonedSetReceiptIds: [DECISION_SET_RECEIPT_ID],
      alternateDecision: 'GO_ATTEMPT_2',
      assignmentModeOrNull: null,
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 7,
      decision: 'CONFIRM',
      draftRevision: 7,
      irreversibleConsequences: consequences,
      nextAttemptIndexOrNull: 2,
      nextFormId: 'CHR-003',
      nextSetRollRequestIdOrNull: nextSetRollRequestId,
      originDecisionFormId: formId,
      sourceFormId: 'CHR-028',
      sourceSetReceiptIdOrNull: null,
      stage: 'STAT_ROLLS',
      transitionKind: 'ADVENTUROUS_TO_SECOND',
    } as const;
    deliver(
      socket,
      checkedHostTextV1(statSetDecisionTerminal(request.commandId, receiptId, result, revisions)),
    );
    const nextProjection = {
      ...CHR_003_AUTO_PROJECTION,
      attemptIndex: 2,
      branchUuid: BRANCH_UUID,
      draftRevision: 7,
      setRollRequestId: nextSetRollRequestId,
      statMethod: 'ADVENTUROUS',
    } as const;
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.commandId,
          'COMMAND_DESTINATION',
          chr003Base(nextProjection),
          [],
          revisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-003"]')).not.toBeNull();
    expect(container.querySelector('[data-host-field="attemptIndex"]')?.textContent).toBe('2');
    expect(container.querySelector('[data-atlas-form-id="CHR-028"]')).toBeNull();
  });

  it('omits the CHR-008 warning capability and dialog path on mandatory attempt five', async () => {
    const formId = 'CHR-008';
    const projection = setDecisionProjection(formId, { attemptIndex: 5 });
    const { container } = await connectToWizardBase(setDecisionBase(formId, projection), 9);

    expect(container.querySelector('[data-fifth-attempt-mandatory-accept]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-008::CTA::001"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-008::CTA::002"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-028"]')).toBeNull();
  });

  it('renders the sanitized CHR-013 catalog and accepts only its exact transition to CHR-015', async () => {
    const { container, socket } = await connectToWizardBase(chr013Base(), 9);

    expect(container.querySelectorAll('[data-skill-card]')).toHaveLength(41);
    expect(
      container
        .querySelector('[data-skill-card="SKILL_02"]')
        ?.getAttribute('data-skill-eligibility'),
    ).toBe('REQUIREMENTS_NOT_MET');
    expect(
      container.querySelector('[data-skill-card="SKILL_02"] [data-skill-requirement="W"]')
        ?.textContent,
    ).toContain('20');
    expect(
      container.querySelector('[data-skill-card="SKILL_01"] [data-skill-bonus-domain-scope]')
        ?.textContent,
    ).toBe('Source-owned English scope stays unchanged.');
    expect(
      container.querySelector(
        '[data-skill-card="SKILL_01"] [data-missing-skill-penalty="MISSING_SKILL_PENALTY"]',
      )?.textContent,
    ).toBe('−5');
    expect(
      container.querySelector(
        '[data-skill-card="SKILL_16"] [data-missing-skill-penalty="NO_MISSING_SKILL_PENALTY"]',
      )?.textContent,
    ).toBe('Нет');
    expect(container.textContent).not.toContain('SKL-');
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-013::CTA::002"]'),
        'CHR-013 selection transition',
      ).click();
    });
    const request = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (request.messageType !== 'navigation.form-action') {
      throw new Error('missing CHR-013 form action');
    }
    expect(request).toMatchObject({
      actionKey: 'CHR-013::CTA::002',
      expectedProjectionRevision: 9,
      sourceFormId: 'CHR-013',
    });
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.navigationRequestId,
          'FORM_ACTION',
          chr015Base(),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 10, stateRevision: 9 },
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-015"]')).not.toBeNull();
    const candidate = requiredElement(
      container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
      'CHR-015 eligible skill selector',
    );
    expect([...candidate.options].map(({ value }) => value)).not.toContain('SKILL_02');
    select(candidate, 'SKILL_01');
    expect(
      container.querySelector('[data-skill-selection] [data-skill-bonus-domain-scope]')
        ?.textContent,
    ).toBe('Source-owned English scope stays unchanged.');
    expect(
      container.querySelector(
        '[data-skill-selection] [data-missing-skill-penalty="MISSING_SKILL_PENALTY"]',
      )?.textContent,
    ).toBe('−5');
    select(candidate, 'SKILL_16');
    expect(
      container.querySelector(
        '[data-skill-selection] [data-missing-skill-penalty="NO_MISSING_SKILL_PENALTY"]',
      )?.textContent,
    ).toBe('Нет');
  });

  it('refuses an internal registry id or an extra authority field in the CHR-013 projection', async () => {
    const base = chr013Base();
    const cards = [...SKILL_CARD_SUMMARIES];
    cards[0] = { ...cards[0]!, skillId: 'SKL-001' };
    const { container } = await connectToWizardBase(
      {
        ...base,
        roleFilteredPayload: {
          ...base.roleFilteredPayload,
          internalRuleTrace: 'CORE-167',
          skillCardSummaries: cards,
        },
      },
      9,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-skill-card="SKL-001"]')).toBeNull();
    expect(container.textContent).not.toContain('CORE-167');
  });

  it('refuses an otherwise valid CHR-013 projection with an extra authority field', async () => {
    const base = chr013Base();
    const { container } = await connectToWizardBase(
      {
        ...base,
        roleFilteredPayload: {
          ...base.roleFilteredPayload,
          internalRuleTrace: 'hidden',
        },
      },
      9,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-host-field="internalRuleTrace"]')).toBeNull();
  });

  it('refuses excluded CHR-015 safe-return actions instead of routing them generically', async () => {
    const base = chr015Base();
    const { container, socket } = await connectToWizardBase(
      { ...base, availableActionKeys: ['CHR-015::CTA::003', 'CHR-015::CTA::002'] },
      9,
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::002"]')).toBeNull();
    expect(socket.sent).toHaveLength(2);
    expect(decodedClientMessageV1(socket, 1).messageType).toBe('protocol.refusal');
  });

  it('keeps CHR-015 add/remove local, distinguishes under/exact/over, and sends a minimal checkpoint', async () => {
    const { container, socket } = await connectToWizardBase(chr015Base(), 9);
    expect(
      container.querySelector('[data-skill-selection-validation="UNDERFILLED"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::003"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::001"]')).toBeNull();
    const wireCount = socket.sent.length;

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
        'skill candidate',
      ),
      'SKILL_01',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-target-bonus]'),
        'skill target bonus',
      ),
      '2',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::003"]'),
        'local add action',
      ).click();
    });
    expect(socket.sent).toHaveLength(wireCount);
    expect(container.querySelector('[data-skill-selection-validation="EXACT"]')).not.toBeNull();
    expect(container.querySelector('[data-selected-skill="SKILL_01"]')?.textContent).toContain(
      '+2',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::001"]')).not.toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
        'second skill candidate',
      ),
      'SKILL_03',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-target-bonus]'),
        'second target bonus',
      ),
      '1',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::003"]'),
        'local overfill action',
      ).click();
    });
    expect(socket.sent).toHaveLength(wireCount);
    expect(
      container.querySelector('[data-skill-selection-validation="OVERFILLED"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::001"]')).toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
        'selected skill removal candidate',
      ),
      'SKILL_03',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::003"]'),
        'local remove action',
      ).click();
    });
    expect(socket.sent).toHaveLength(wireCount);
    expect(container.querySelector('[data-skill-selection-validation="EXACT"]')).not.toBeNull();

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::001"]'),
        'skill selection checkpoint',
      ).click();
    });
    expect(socket.sent).toHaveLength(wireCount + 1);
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') {
      throw new Error('missing CHR-015 checkpoint command');
    }
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      selectedSkills: [{ skillId: 'SKILL_01', targetBonus: 2 }],
      sourceFormId: 'CHR-015',
      stage: 'SKILLS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(JSON.stringify(request.payload)).not.toMatch(
      /bonusDomainScope|missingSkillPenalty|slotCost|eligibility|skillLabel|SKL-/u,
    );

    deliver(
      socket,
      checkedHostTextV1({
        commandId: request.commandId,
        lastLifecycleState: null,
        messageType: 'command.refusal',
        protocolVersion: WIRE_PROTOCOL_VERSION,
        refusal: { code: 'GUARD_REJECTED' },
        revisions: entityRevisions(9),
      }),
    );
    expect(container.querySelector('[data-client-state="command-refusal"]')).not.toBeNull();
    expect(container.querySelector('[data-selected-skill="SKILL_01"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-015::CTA::001"]')).not.toBeNull();
  });

  it('accepts a skill checkpoint receipt only with its actionless CHR-015 terminal projection', async () => {
    const { container, socket } = await connectToWizardBase(chr015Base(), 9);
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
        'terminal skill candidate',
      ),
      'SKILL_01',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-target-bonus]'),
        'terminal target bonus',
      ),
      '2',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::003"]'),
        'terminal local add',
      ).click();
    });
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::001"]'),
        'terminal checkpoint',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing skill checkpoint');
    const revisions = entityRevisions(10);
    const result = {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 10,
      draftRevision: 10,
      learnedSkills: [
        { bonus: 15, skillKey: 'FOLLOWING_PAIN', slotCost: 0, source: 'RACE_GRANTED' },
        { bonus: 2, skillKey: 'SKILL_01', slotCost: 2, source: 'SELECTED' },
      ],
      nextFormId: 'CHR-017',
      requiredSlotCount: 2,
      selectedSkills: [{ skillKey: 'SKILL_01', targetBonus: 2 }],
      sourceFormId: 'CHR-015',
      stage: 'SKILLS',
      usedSlotCount: 2,
    } as const;
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, 'skill-selection-receipt', result, revisions),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionDestinationSnapshot(
          request.commandId,
          chr015Base(
            chr015Projection({
              commandId: request.commandId,
              draftRevision: 10,
              selectedSkills: [{ skillId: 'SKILL_01', slotCost: 2, targetBonus: 2 }],
            }),
          ),
          10,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-skill-selection-checkpointed]')).not.toBeNull();
    expect(container.querySelector('[data-skill-selection-controls]')).toBeNull();
    expect(container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(0);
  });

  it('drops the uncommitted CHR-015 overlay on reconnect and supports class-only exact fill', async () => {
    const { container, socket } = await connectToWizardBase(chr015Base(), 9);
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-candidate]'),
        'reconnect skill candidate',
      ),
      'SKILL_01',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-skill-target-bonus]'),
        'reconnect target bonus',
      ),
      '1',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::003"]'),
        'reconnect local add',
      ).click();
      socket.serverClose(1006, 'local skill overlay lost');
    });
    act(() => {
      const reconnectButton = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Переподключиться',
      );
      requiredElement(reconnectButton ?? null, 'skill reconnect action').click();
    });
    const resumedSocket = FakeWebSocket.instances.at(-1)!;
    open(resumedSocket);
    const reconnect = decodedClientMessageV2(resumedSocket, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect');
    deliverPair(
      resumedSocket,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: entityRevisions(9),
      }),
      reconnectWizardSnapshot(reconnect.reconnectRequestId, chr015Base(), 9),
    );
    expect(container.querySelector('[data-selected-skill]')).toBeNull();
    expect(
      container.querySelector('[data-skill-selection-validation="UNDERFILLED"]'),
    ).not.toBeNull();

    const classOptions = SKILL_OPTIONS.map((option) => ({ ...option, levelOptions: [] }));
    const classProjection = chr015Projection({
      mandatoryClassSkillOrNull: {
        bonus: 4,
        skillId: 'PURE_STALKER',
        skillLabel: 'Навык чистого охотника',
        slotCost: 1,
      },
      racialFreeSkills: [],
      requiredSlotCount: 1,
      skillOptions: classOptions,
    });
    act(() => resumedSocket.serverClose(1006, 'switch class-only fixture'));
    act(() => {
      const reconnectButton = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Переподключиться',
      );
      requiredElement(reconnectButton ?? null, 'class-only reconnect action').click();
    });
    const classSocket = FakeWebSocket.instances.at(-1)!;
    open(classSocket);
    const classReconnect = decodedClientMessageV2(classSocket, 0);
    if (classReconnect.messageType !== 'session.reconnect') throw new Error('missing reconnect');
    deliverPair(
      classSocket,
      capabilities({
        reconnectRequestId: classReconnect.reconnectRequestId,
        revisions: entityRevisions(9),
      }),
      reconnectWizardSnapshot(classReconnect.reconnectRequestId, chr015Base(classProjection), 9),
    );
    expect(container.querySelector('[data-skill-selection-validation="EXACT"]')).not.toBeNull();
    expect(container.querySelector('[data-paid-slot-source="CLASS_MANDATORY"]')).not.toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-015::CTA::001"]'),
        'class-only checkpoint',
      ).click();
    });
    const request = decodedClientMessageV1(classSocket, classSocket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing class-only checkpoint');
    expect(request.payload).toMatchObject({ selectedSkills: [] });
  });
});

describe('CHR-014 addressable skill card UI', () => {
  it('opens only the explicitly selected addressable card', async () => {
    const { container, socket } = await connectToWizardBase(chr013Base(), 9);
    const open = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-skill-card-open="SKILL_03"]'),
      'CHR-013 per-card action',
    );
    expect(open.textContent).toBe('Открыть карточку выбранного навыка');
    expect(container.querySelector('[data-atlas-action-key="CHR-013::CTA::001"]')).toBeNull();
    window.history.replaceState(null, '', '/player/characters/forged/create/chr-014/SKILL_41');

    act(() => open.click());
    const route = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (route.messageType !== 'navigation.addressable-route') {
      throw new Error('missing CHR-014 addressable route');
    }
    expect(route).toEqual({
      bindings: [{ parameterIndex: 1, source: 'client-selected', value: 'SKILL_03' }],
      expectedProjectionRevision: 9,
      messageType: 'navigation.addressable-route',
      navigationRequestId: route.navigationRequestId,
      protocolVersion: WIRE_PROTOCOL_V2_VERSION,
      routeTemplate: '/player/characters/:localCharacterId/create/chr-014/:skillId',
    });
    const sentRouteCount = socket.sent.length;
    act(() => open.click());
    expect(socket.sent).toHaveLength(sentRouteCount);

    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          route.navigationRequestId,
          'ADDRESSABLE_ROUTE',
          chr014Base(chr014Projection('SKILL_03')),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 10, stateRevision: 9 },
        ),
      ),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-014"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-014/SKILL_03`,
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-014::CTA::001"]')).toBeNull();
  });

  it('reopens a card with prior selection and safely returns to the catalog', async () => {
    const { container, socket } = await connectToWizardBase(chr013Base(), 9);
    const open = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-skill-card-open="SKILL_03"]'),
      'CHR-013 next skill action',
    );
    act(() => open.click());
    const route = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (route.messageType !== 'navigation.addressable-route') {
      throw new Error('missing repeated CHR-014 addressable route');
    }
    const card = {
      ...chr014Projection('SKILL_03', [{ skillId: 'SKILL_01', slotCost: 2, targetBonus: 2 }], 2),
      levelsAndBonuses: [],
    };
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          route.navigationRequestId,
          'ADDRESSABLE_ROUTE',
          chr014Base(card),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 10, stateRevision: 9 },
        ),
      ),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-skill-card="SKILL_03"]')).not.toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-014::CTA::002"]'),
        'CHR-014 partial safe return',
      ).click();
    });
    const request = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (request.messageType !== 'navigation.form-action') {
      throw new Error('missing CHR-014 safe return');
    }
    expect(request).toMatchObject({ actionKey: 'CHR-014::CTA::002', sourceFormId: 'CHR-014' });
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.navigationRequestId,
          'FORM_ACTION',
          chr013Base(),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 11, stateRevision: 9 },
        ),
      ),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-013"]')).not.toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-013::CTA::002"]'),
        'CHR-013 partial continuation',
      ).click();
    });
    const continuation = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (continuation.messageType !== 'navigation.form-action') {
      throw new Error('missing CHR-013 partial continuation');
    }
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          continuation.navigationRequestId,
          'FORM_ACTION',
          chr015Base(
            chr015Projection({
              commandId: 'partial-card-add',
              selectionCheckpoint: 'PARTIAL',
              selectedSkills: [{ skillId: 'SKILL_01', slotCost: 2, targetBonus: 2 }],
            }),
          ),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 12, stateRevision: 9 },
        ),
      ),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-015"]')).not.toBeNull();
    expect(container.querySelector('[data-selection-checkpoint="PARTIAL"]')).not.toBeNull();
    expect(container.querySelector('[data-selected-skill="SKILL_01"]')).not.toBeNull();
  });

  it('requires a signed level and commits the full canonical current+new selection', async () => {
    const card = chr014Projection(
      'SKILL_03',
      [{ skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 }],
      3,
    );
    const { container, socket } = await connectToWizardBase(chr014Base(card), 9);
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-014"]')).not.toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-014/SKILL_03`,
    );
    expect(container.querySelector('[data-skill-card-slot-cost]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-014::CTA::001"]')).toBeNull();

    const level = requiredElement(
      container.querySelector<HTMLSelectElement>('#chr-014-target-bonus'),
      'CHR-014 explicit level selector',
    );
    expect(container.querySelector('label[for="chr-014-target-bonus"]')).not.toBeNull();
    expect(level.required).toBe(true);
    select(level, '2');
    expect(container.querySelector('[data-skill-card-slot-cost]')?.textContent).toBe('2');
    const add = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-014::CTA::001"]'),
      'CHR-014 signed level add',
    );
    expect(add.textContent).toBe('Добавить доступный навык');
    act(() => add.click());

    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing CHR-014 checkpoint');
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      selectedSkills: [
        { skillId: 'SKILL_01', targetBonus: 1 },
        { skillId: 'SKILL_03', targetBonus: 2 },
      ],
      sourceFormId: 'CHR-014',
      stage: 'SKILLS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(JSON.stringify(request.payload)).not.toContain('slotCost');
    const revisions = { actorVisibilityRevision: 0, projectionRevision: 10, stateRevision: 10 };
    const result = {
      branchCacheHash: EMPTY_BRANCH_CACHE_HASH,
      branchUuid: BRANCH_UUID,
      characterDraftId: CHARACTER_DRAFT_ID,
      checkpointId: WIZARD_CHECKPOINT_ID,
      checkpointOwnerId: CHARACTER_DRAFT_ID,
      checkpointRevision: 10,
      draftRevision: 10,
      learnedSkills: [
        { bonus: 15, skillKey: 'FOLLOWING_PAIN', slotCost: 0, source: 'RACE_GRANTED' },
        { bonus: 1, skillKey: 'SKILL_01', slotCost: 1, source: 'SELECTED' },
        { bonus: 2, skillKey: 'SKILL_03', slotCost: 2, source: 'SELECTED' },
      ],
      nextFormId: 'CHR-015',
      requiredSlotCount: 3,
      selectedSkills: [
        { skillKey: 'SKILL_01', targetBonus: 1 },
        { skillKey: 'SKILL_03', targetBonus: 2 },
      ],
      sourceFormId: 'CHR-014',
      stage: 'SKILLS',
      usedSlotCount: 3,
    } as const;
    deliver(
      socket,
      checkedHostTextV1(
        statSetDecisionTerminal(request.commandId, 'skill-card-receipt', result, revisions),
      ),
    );
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.commandId,
          'COMMAND_DESTINATION',
          chr015Base(
            chr015Projection({
              commandId: request.commandId,
              draftRevision: 10,
              requiredSlotCount: 3,
              selectionCheckpoint: 'PARTIAL',
              selectedSkills: [
                { skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 },
                { skillId: 'SKILL_03', slotCost: 2, targetBonus: 2 },
              ],
            }),
          ),
          [],
          revisions,
        ),
      ),
    );

    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-015"]')).not.toBeNull();
    expect(container.querySelector('[data-selection-checkpoint="PARTIAL"]')).not.toBeNull();
    expect(container.querySelector('[data-skill-selection-controls]')).not.toBeNull();
    expect(container.querySelector('[data-selected-skill="SKILL_01"]')).not.toBeNull();
    expect(container.querySelector('[data-selected-skill="SKILL_03"]')).not.toBeNull();
    expect(container.querySelector('[data-skill-selection-checkpointed]')).toBeNull();
    expect(container.textContent).not.toContain('CHR-017');
  });

  it('keeps an ineligible card read-only, restores its signed identity, and safely returns', async () => {
    const { container, socket } = await connectToWizardBase(
      chr014Base(chr014Projection('SKILL_02')),
      10,
    );
    expect(
      container.querySelector('[data-skill-card-eligibility="INELIGIBLE_READ_ONLY"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-skill-card-requirement="W"]')?.textContent).toContain(
      '20',
    );
    expect(container.querySelector('[data-skill-card-requirement="W"]')?.textContent).toContain(
      'Нет',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-014::CTA::001"]')).toBeNull();
    expect(container.textContent).not.toContain('Добавить доступный навык');

    act(() => socket.serverClose(1006, 'recover CHR-014'));
    act(() => {
      const reconnectButton = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Переподключиться',
      );
      requiredElement(reconnectButton ?? null, 'CHR-014 reconnect').click();
    });
    const resumed = FakeWebSocket.instances.at(-1)!;
    open(resumed);
    const reconnect = decodedClientMessageV2(resumed, 0);
    if (reconnect.messageType !== 'session.reconnect') throw new Error('missing CHR-014 reconnect');
    expect(reconnect.unacknowledgedCommandIds).toEqual([]);
    deliverPair(
      resumed,
      capabilities({
        reconnectRequestId: reconnect.reconnectRequestId,
        revisions: entityRevisions(10),
      }),
      reconnectWizardSnapshot(
        reconnect.reconnectRequestId,
        chr014Base(chr014Projection('SKILL_02')),
        10,
      ),
    );
    expect(container.querySelector('[data-skill-card="SKILL_02"]')).not.toBeNull();
    expect(window.location.pathname).toContain('/create/chr-014/SKILL_02');

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-014::CTA::002"]'),
        'CHR-014 safe return',
      ).click();
    });
    const request = decodedClientMessageV2(resumed, resumed.sent.length - 1);
    if (request.messageType !== 'navigation.form-action') {
      throw new Error('CHR-014 safe return must not be a checkpoint');
    }
    expect(request).toMatchObject({
      actionKey: 'CHR-014::CTA::002',
      expectedProjectionRevision: 10,
      sourceFormId: 'CHR-014',
    });
    deliver(
      resumed,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          request.navigationRequestId,
          'FORM_ACTION',
          chr013Base(),
          [],
          { actorVisibilityRevision: 0, projectionRevision: 11, stateRevision: 10 },
        ),
      ),
    );
    expect(container.querySelector('[data-atlas-form-id="CHR-013"]')).not.toBeNull();
    expect(resumed.sent.some((text) => text.includes('"command.request"'))).toBe(false);
  });

  it('preserves the confirmed catalog after an addressable-route refusal', async () => {
    const { container, socket } = await connectToWizardBase(chr013Base(), 9);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-skill-card-open="SKILL_02"]'),
        'ineligible catalog action',
      ).click();
    });
    const route = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (route.messageType !== 'navigation.addressable-route') throw new Error('missing route');
    deliver(
      socket,
      checkedHostTextV2({
        messageType: 'navigation.addressable-route.refusal',
        navigationRequestId: route.navigationRequestId,
        presentationUnchanged: true,
        protocolVersion: WIRE_PROTOCOL_V2_VERSION,
        refusal: { code: 'INVALID_BINDINGS' },
        revisions: entityRevisions(9),
      }),
    );
    expect(container.querySelector('[data-client-state="navigation-refusal"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-013"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-014"]')).toBeNull();
  });

  it.each([
    {
      base: () => {
        const card = chr014Projection();
        return chr014Base({ ...card, skillId: 'SKL-001' });
      },
      name: 'an internal skill id',
    },
    {
      base: () => {
        const base = chr014Base();
        return {
          ...base,
          roleFilteredPayload: { ...base.roleFilteredPayload, internalRuleTrace: 'CORE-167' },
        };
      },
      name: 'an extra authority field',
    },
    {
      base: () => {
        const card = chr014Projection();
        const roleFilteredPayload: JsonObject = {
          ...card,
          requirements: [{ ...card.requirements[0]!, requirementId: 'REQ-UNARMED-S' }],
        };
        return { ...chr014Base(), roleFilteredPayload };
      },
      name: 'requirement provenance',
    },
    {
      base: () => {
        const base = chr014Base();
        return {
          ...base,
          routeBindings: base.routeBindings.map((binding) =>
            binding.parameterIndex === 1 ? { ...binding, value: 'SKILL_02' } : binding,
          ),
        };
      },
      name: 'a foreign skill binding',
    },
    {
      base: () => ({ ...chr014Base(), routeBindings: chr014Base().routeBindings.slice(0, 1) }),
      name: 'a missing skill binding',
    },
  ])('refuses CHR-014 with $name', async ({ base }) => {
    const { container } = await connectToWizardBase(base(), 10, false);
    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-014"]')).toBeNull();
    expect(container.querySelector('[data-host-field="internalRuleTrace"]')).toBeNull();
    expect(container.querySelector('[data-host-field="requirementId"]')).toBeNull();
  });

  it.each([
    { checkpoint: 'NONE', mutable: true, projection: chr015Projection() },
    {
      checkpoint: 'PARTIAL',
      mutable: true,
      projection: chr015Projection({
        commandId: 'partial-card-add',
        selectionCheckpoint: 'PARTIAL',
        selectedSkills: [{ skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 }],
      }),
    },
    {
      checkpoint: 'EXACT',
      mutable: false,
      projection: chr015Projection({
        commandId: 'final-selection',
        selectionCheckpoint: 'EXACT',
        selectedSkills: [{ skillId: 'SKILL_01', slotCost: 2, targetBonus: 2 }],
      }),
    },
  ] as const)(
    'applies the $checkpoint CHR-015 checkpoint boundary',
    async ({ checkpoint, mutable, projection }) => {
      const { container } = await connectToWizardBase(chr015Base(projection), 9);
      expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
      expect(container.querySelector(`[data-selection-checkpoint="${checkpoint}"]`)).not.toBeNull();
      expect(container.querySelector('[data-skill-selection-controls]') !== null).toBe(mutable);
      expect(container.querySelector('[data-skill-selection-checkpointed]') !== null).toBe(
        !mutable,
      );
    },
  );

  it('refuses a CHR-015 projection whose checkpoint contradicts its selection', async () => {
    const { container } = await connectToWizardBase(
      chr015Base(chr015Projection({ selectionCheckpoint: 'PARTIAL' })),
      9,
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-form-id="CHR-015"]')).toBeNull();
  });

  it('substitutes and encodes every signed route binding in the confirmed path', async () => {
    const skillId = 'skill / Ü?';
    const { container } = await connectToWizardBase(
      chr014Base({ ...chr014Projection(), eligibleSkillIds: [skillId], skillId }),
      10,
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(window.location.pathname).toBe(
      `/player/characters/${CHARACTER_DRAFT_ID}/create/chr-014/${encodeURIComponent(skillId)}`,
    );
  });
});

describe('CHR-017 and CHR-020 symbiont UI', () => {
  it('renders the sanitized catalog and host RANDOM CTA, while PURE has no symbiont actions', async () => {
    const { container } = await connectToWizardBase(
      symbiontBase('CHR-017', chr017Projection(), ['CHR-017::CTA::003']),
      9,
    );
    expect(container.querySelector('[data-atlas-form-id="CHR-017"] h1')?.textContent).toBe(
      'Каталог симбионтов',
    );
    expect(container.querySelector('[data-symbiont-slot-capacity]')?.textContent).toBe('1');
    expect(container.querySelector('[data-symbiont-species="EEL"]')?.textContent).toContain(
      'Угорь',
    );
    expect(container.querySelector('[data-symbiont-species-slot-cost]')?.textContent).toBe('1');
    expect(
      container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-017::CTA::003"]')
        ?.textContent,
    ).toBe('Начать сохранённую случайную ветвь');
    expect(container.querySelector('[data-atlas-action-key="CHR-017::CTA::001"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-017::CTA::002"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-017::CTA::004"]')).toBeNull();
    expect(container.textContent).not.toMatch(/availabilityTrace|SourceType|SourceID|ruleId/u);

    const pure = await connectToWizardBase(symbiontBase('CHR-017', chr017Projection(true), []), 9);
    expect(pure.container.querySelector('[data-pure-no-symbiont-route]')).not.toBeNull();
    expect(pure.container.querySelector('[data-symbiont-slot-capacity]')?.textContent).toBe('0');
    expect(pure.container.querySelector('[data-eligible-symbionts="empty"]')).not.toBeNull();
    expect(pure.container.querySelector('[data-atlas-actions="available-empty"]')).not.toBeNull();
    expect(pure.container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(0);
  });

  it('keeps the MANUAL face local and exposes submit only after valid input', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-020', chr020Projection({ diceInputModeSnapshot: 'MANUAL' }), [
        'CHR-020::CTA::002',
      ]),
      9,
    );
    const screen = requiredElement(
      container.querySelector('[data-chr-020-random]'),
      'CHR-020 MANUAL screen',
    );
    const revisions = [
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ];
    const wireCount = socket.sent.length;
    expect(container.querySelector('[data-random-input-mode="MANUAL"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-020::CTA::002"]')).toBeNull();

    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-random-manual-face]'),
        'CHR-020 MANUAL face',
      ),
      15,
    );
    expect(socket.sent).toHaveLength(wireCount);
    expect([
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ]).toEqual(revisions);
    expect(container.querySelector('[data-atlas-action-key="CHR-020::CTA::002"]')).not.toBeNull();
  });

  it('changes Eel side locally and sends a binding-only payload without a new roll', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-020', chr020Projection({ randomStatus: 'BINDING' }), [
        'CHR-020::CTA::002',
        'CHR-020::CTA::003',
      ]),
      9,
    );
    const screen = requiredElement(
      container.querySelector('[data-chr-020-random]'),
      'CHR-020 BINDING screen',
    );
    const revisions = [
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ];
    const wireCount = socket.sent.length;
    expect(container.querySelector('[data-random-binding-only]')?.textContent).toContain(
      'без нового',
    );
    expect(container.querySelector('[data-random-accepted-species="EEL"]')).not.toBeNull();
    expect(container.querySelector('[data-random-duplicates="empty"]')).not.toBeNull();
    expect(
      container.querySelector('[data-random-side-value]')?.getAttribute('data-random-side-value'),
    ).toBe('RIGHT');

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-random-side]'),
        'CHR-020 Eel side selector',
      ),
      'LEFT',
    );
    expect(socket.sent).toHaveLength(wireCount);
    expect(
      container.querySelector('[data-random-side-value]')?.getAttribute('data-random-side-value'),
    ).toBe('LEFT');
    expect([
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ]).toEqual(revisions);

    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-020::CTA::002"]'),
        'CHR-020 binding action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing CHR-020 binding');
    expect(request.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      physicalRollReceiptIds: [EEL_ORIGIN.rollReceiptId],
      randomSequenceId: RANDOM_SEQUENCE_ID,
      selectedBindings: [{ side: 'LEFT', speciesKey: 'EEL' }],
      sourceFormId: 'CHR-020',
      stage: 'SYMBIONTS',
      variant: 'BINDING',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(request.payload).not.toHaveProperty('manualFaceOrNull');
    expect(request.payload).not.toHaveProperty('pendingRollRequestIdOrNull');
    expect(socket.sent).toHaveLength(wireCount + 1);
  });

  it('selects a monster locally without changing revisions or exposing early submit', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase(
        'CHR-020',
        chr020Projection({
          pendingRollRequestIdOrNull: 'united-monster-confirm-request',
          physicalRolls: [MONSTER_ORIGIN_ROLL],
          raceChoice: 'UNITED',
          randomSequenceId: 'united-monster-sequence',
          randomStatus: 'PENDING',
        }),
        ['CHR-020::CTA::002', 'CHR-020::CTA::004'],
      ),
      9,
    );
    const screen = requiredElement(
      container.querySelector('[data-chr-020-random]'),
      'CHR-020 monster screen',
    );
    const revisions = [
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ];
    const wireCount = socket.sent.length;
    expect(container.querySelector('[data-random-input-mode="AUTO"]')).not.toBeNull();
    expect(container.querySelector('[data-random-pending-request]')?.textContent).toBe(
      'united-monster-confirm-request',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-020::CTA::002"]')).toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-random-monster]'),
        'CHR-020 monster selector',
      ),
      'PUPPETEER',
    );
    expect(socket.sent).toHaveLength(wireCount);
    expect(container.querySelector('[data-random-monster-selection]')?.textContent).toContain(
      'PUPPETEER',
    );
    expect([
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ]).toEqual(revisions);
    expect(container.querySelector('[data-atlas-action-key="CHR-020::CTA::002"]')).not.toBeNull();
  });

  it('renders accepted, duplicates and critical history from the newer durable snapshot', async () => {
    const initial = chr020Projection({
      drawnSpeciesAndBindings: [TAIPAN_BINDING],
      duplicateRerollReceipts: [CRITICAL_DUPLICATE],
      pendingRollRequestIdOrNull: CRITICAL_CONFIRM_ROLL.rollRequestId,
      physicalRolls: [TAIPAN_FIRST_ROLL, TAIPAN_DUPLICATE_ROLL, CRITICAL_ORIGIN_ROLL],
      raceChoice: 'UNITED',
      randomSequenceId: 'united-critical-sequence',
      randomStatus: 'PENDING',
    });
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-020', initial, ['CHR-020::CTA::002']),
      9,
    );
    expect(container.querySelectorAll('[data-random-physical-roll]')).toHaveLength(3);
    expect(container.querySelector('[data-random-accepted-species="TAIPAN"]')).not.toBeNull();
    expect(
      container.querySelector(`[data-random-duplicate="${TAIPAN_DUPLICATE_ROLL.rollReceiptId}"]`),
    ).not.toBeNull();
    expect(container.querySelector('[data-current-roll="true"]')?.textContent).toContain('20');

    const durable = chr020Projection({
      commandId: 'united-critical-confirm-command',
      draftRevision: 10,
      drawnSpeciesAndBindings: [TAIPAN_BINDING, SKUNK_BINDING],
      duplicateRerollReceipts: [CRITICAL_DUPLICATE],
      pendingRollRequestIdOrNull: null,
      physicalRolls: [
        TAIPAN_FIRST_ROLL,
        TAIPAN_DUPLICATE_ROLL,
        CRITICAL_ORIGIN_ROLL,
        CRITICAL_CONFIRM_ROLL,
      ],
      raceChoice: 'UNITED',
      randomSequenceId: 'united-critical-sequence',
      randomStatus: 'BINDING',
    });
    reconnectToWizardBase(
      container,
      socket,
      symbiontBase('CHR-020', durable, ['CHR-020::CTA::002']),
      10,
    );
    expect(container.querySelectorAll('[data-random-physical-roll]')).toHaveLength(4);
    expect(container.querySelector('[data-random-critical-outcome]')?.textContent).toBe(
      'Чудовище не выбрано',
    );
    expect(container.querySelector('[data-random-accepted-species="SKUNK"]')).not.toBeNull();
    expect(
      container.querySelector(`[data-random-duplicate="${TAIPAN_DUPLICATE_ROLL.rollReceiptId}"]`),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-chr-020-random]')?.getAttribute('data-draft-revision'),
    ).toBe('10');
  });
});

describe('CHR-041 and CHR-019 symbiont UI', () => {
  it('supports Advisor add/remove and exact-fill locally, resets on reconnect, then checkpoints', async () => {
    const base = symbiontBase('CHR-041', chr041Projection(), [
      'CHR-041::CTA::001',
      'CHR-041::CTA::002',
    ]);
    const { container, socket } = await connectToWizardBase(base, 9);
    const screen = requiredElement(
      container.querySelector('[data-chr-041-advisor]'),
      'CHR-041 Advisor screen',
    );
    const revisions = [
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ];
    const wireCount = socket.sent.length;
    expect(container.querySelector('[data-atlas-form-id="CHR-041"] h1')?.textContent).toBe(
      'Карточка Советника при создании',
    );
    expect(container.querySelector('[data-advisor-i-value]')?.textContent).toBe('12');
    expect(container.querySelector('[data-advisor-w-value]')?.textContent).toBe('10');
    expect(container.querySelector('[data-advisor-iw-roll="0"]')?.textContent).toContain(
      'advisor-i-receipt',
    );
    expect(container.querySelector('[data-advisor-suppression="NOT_SUPPRESSED"]')).not.toBeNull();
    expect(container.querySelector('[data-advisor-requirement="D"]')?.textContent).toContain('14');
    expect(container.querySelector('[data-advisor-level-cost="5"]')?.textContent).toContain(
      '5 сл.',
    );
    expect(
      container.querySelector('[data-advisor-selection-validation="UNDERFILLED"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::001"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::002"]')).toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-skill-candidate]'),
        'Advisor candidate',
      ),
      'ACROBATICS',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-target-bonus]'),
        'Advisor target bonus',
      ),
      '5',
    );
    expect(socket.sent).toHaveLength(wireCount);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::002"]'),
        'Advisor local add',
      ).click();
    });
    expect(socket.sent).toHaveLength(wireCount);
    expect(container.querySelector('[data-advisor-slot-usage]')?.textContent).toContain('5 / 5');
    expect(container.querySelector('[data-advisor-selection-validation="EXACT"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::001"]')).not.toBeNull();
    expect([
      screen.getAttribute('data-state-revision'),
      screen.getAttribute('data-projection-revision'),
      screen.getAttribute('data-draft-revision'),
    ]).toEqual(revisions);

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-skill-candidate]'),
        'Advisor removal candidate',
      ),
      'ACROBATICS',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::002"]'),
        'Advisor local remove',
      ).click();
    });
    expect(container.querySelector('[data-advisor-selected-skills="empty"]')).not.toBeNull();
    expect(
      container.querySelector('[data-advisor-selection-validation="UNDERFILLED"]'),
    ).not.toBeNull();
    expect(socket.sent).toHaveLength(wireCount);

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-skill-candidate]'),
        'Advisor reconnect candidate',
      ),
      'ACROBATICS',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-target-bonus]'),
        'Advisor reconnect target',
      ),
      '5',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::002"]'),
        'Advisor reconnect local add',
      ).click();
    });
    const resumed = reconnectToWizardBase(container, socket, base, 9);
    expect(container.querySelector('[data-advisor-selected-skills="empty"]')).not.toBeNull();
    expect(
      container.querySelector('[data-advisor-selection-validation="UNDERFILLED"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::001"]')).toBeNull();

    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-skill-candidate]'),
        'Advisor checkpoint candidate',
      ),
      'ACROBATICS',
    );
    select(
      requiredElement(
        container.querySelector<HTMLSelectElement>('[data-advisor-target-bonus]'),
        'Advisor checkpoint target',
      ),
      '5',
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::002"]'),
        'Advisor checkpoint local add',
      ).click();
    });
    expect(resumed.sent).toHaveLength(1);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::001"]'),
        'Advisor host checkpoint',
      ).click();
    });
    const request = decodedClientMessageV1(resumed, resumed.sent.length - 1);
    if (request.messageType !== 'command.request') throw new Error('missing Advisor checkpoint');
    expect(request.payload).toMatchObject({
      selectedSkills: [{ skillId: 'ACROBATICS', targetBonus: 5 }],
      sourceFormId: 'CHR-041',
      stage: 'SYMBIONTS',
    });
    expect(JSON.stringify(request.payload)).not.toMatch(/slotCost|skillLabel|requirements/u);
    expect(resumed.sent).toHaveLength(2);
  });

  it('renders suppressed Advisor values and inactive status without unavailable roll actions', async () => {
    const { container } = await connectToWizardBase(
      symbiontBase('CHR-041', chr041Projection(true), ['CHR-041::CTA::001', 'CHR-041::CTA::002']),
      9,
    );
    expect(container.querySelector('[data-advisor-i-value]')?.textContent).toBe('16');
    expect(container.querySelector('[data-advisor-w-value]')?.textContent).toBe('16');
    expect(
      container
        .querySelector('[data-chr-041-advisor]')
        ?.getAttribute('data-advisor-effects-active'),
    ).toBe('false');
    expect(container.querySelector('[data-advisor-effects-status]')?.textContent).toContain(
      'неактивны',
    );
    expect(container.querySelector('[data-advisor-suppression="SUPPRESSED"]')).not.toBeNull();
    expect(container.querySelector('[data-advisor-suppression-minimum-i]')?.textContent).toBe('2');
    expect(container.querySelector('[data-advisor-suppression-b]')?.textContent).toBe('1');
    expect(container.querySelector('[data-advisor-suppression-purpose]')?.textContent).toContain(
      'Будущий неснижаемый остаток интеллекта носителя',
    );
    expect(container.querySelector('[data-advisor-suppression-roll]')?.textContent).toContain(
      'suppression-b-request',
    );
    expect(container.querySelector('[data-advisor-suppression-roll]')?.textContent).toContain(
      'suppression-b-receipt',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::004"]')).toBeNull();
    expect(container.querySelector('[data-advisor-level-cost="6"]')?.textContent).toContain(
      '7 сл.',
    );
    expect(container.querySelector('[data-advisor-slot-usage]')?.textContent).toContain('0 / 8');
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::003"]')).toBeNull();
  });

  it('commits MANUAL future intelligence floor with the exact addressed payload', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-041', manualAdvisorFloorProjection(), ['CHR-041::CTA::004']),
      9,
    );
    expect(container.querySelector('[data-advisor-suppression-purpose]')?.textContent).toContain(
      'Будущий неснижаемый остаток интеллекта носителя',
    );
    expect(container.querySelector('[data-advisor-suppression-minimum-i]')?.textContent).toBe(
      'Нет значения',
    );
    expect(container.querySelector('[data-advisor-suppression-b]')?.textContent).toBe(
      'Нет значения',
    );
    expect(container.querySelector('[data-advisor-suppression-roll]')?.textContent).toContain(
      'manual-floor-pending-b-request',
    );
    expect(container.querySelector('[data-advisor-iw-roll="0"]')?.textContent).toContain(
      'advisor-i-receipt',
    );
    expect(container.querySelector('[data-advisor-iw-roll="1"]')?.textContent).toContain(
      'advisor-w-receipt',
    );
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::001"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::002"]')).toBeNull();
    const face = requiredElement(
      container.querySelector<HTMLInputElement>('[data-advisor-suppression-manual-face]'),
      'MANUAL future intelligence floor face',
    );
    expect(face.required).toBe(true);
    expect(face.min).toBe('1');
    expect(face.max).toBe('20');
    const wireCount = socket.sent.length;
    inputNumber(face, 2);
    expect(socket.sent).toHaveLength(wireCount);
    const action = requiredElement(
      container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::004"]'),
      'MANUAL future intelligence floor action',
    );
    expect(action.textContent).toBe('Зафиксировать бросок неснижаемого остатка интеллекта');
    act(() => action.click());
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request' || request.commandKind !== 'workflow-command') {
      throw new Error('missing MANUAL B command');
    }
    expect(request.workflowCommandId).toBe('UI-CMD-CHAR-CREATION-ROLL-COMMIT');
    expect(request.payload).toEqual({
      advisorInstanceDraftId: 'united-suppression-instance',
      characterDraftId: CHARACTER_DRAFT_ID,
      compositionDraftRevision: 1,
      draftRevision: 9,
      manualFaceOrNull: 2,
      pendingRollRequestId: 'manual-floor-pending-b-request',
      sourceFormId: 'CHR-041',
      stage: 'SYMBIONTS',
      variant: 'TROGR_SUPPRESSION_B',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(request.payload).not.toHaveProperty('randomSequenceId');
  });

  it('does not reuse a manual B face after the pending request changes', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-041', manualAdvisorFloorProjection(), ['CHR-041::CTA::004']),
      9,
    );
    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-advisor-suppression-manual-face]'),
        'initial MANUAL B face',
      ),
      2,
    );
    const initialProjection = manualAdvisorFloorProjection();
    const nextProjection = {
      ...initialProjection,
      trogrSuppressionState: {
        ...(initialProjection['trogrSuppressionState'] as JsonObject),
        rollRequestIdOrNull: 'manual-floor-other-pending-b-request',
      },
    };
    const resumed = reconnectToWizardBase(
      container,
      socket,
      symbiontBase('CHR-041', nextProjection, ['CHR-041::CTA::004']),
      9,
    );
    const nextFace = requiredElement(
      container.querySelector<HTMLInputElement>('[data-advisor-suppression-manual-face]'),
      'restored MANUAL B face',
    );
    expect(nextFace.value).toBe('');
    expect(resumed.sent).toHaveLength(1);
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::004"]'),
        'restored MANUAL B action',
      ).click();
    });
    expect(resumed.sent).toHaveLength(1);
    expect(container.textContent).toContain(
      'CHR-041 requires one complete MANUAL intelligence floor face',
    );
  });

  it('restores committed MANUAL B, I/W and exact skills without another roll action', async () => {
    const { container } = await connectToWizardBase(
      symbiontBase(
        'CHR-041',
        manualAdvisorFloorProjection({ acknowledged: true, committed: true }),
        [],
      ),
      10,
    );
    expect(container.querySelector('[data-advisor-suppression-minimum-i]')?.textContent).toBe('2');
    expect(container.querySelector('[data-advisor-suppression-b]')?.textContent).toBe('1');
    expect(container.querySelector('[data-advisor-suppression-roll]')?.textContent).toContain(
      'manual-floor-pending-b-request',
    );
    expect(container.querySelector('[data-advisor-suppression-roll]')?.textContent).toContain(
      'manual-floor-b-receipt',
    );
    expect(
      container.querySelector('[data-advisor-selected-skill="ACROBATICS"]')?.textContent,
    ).toContain('+6');
    expect(
      container.querySelector('[data-advisor-selected-skill="THIEVERY"]')?.textContent,
    ).toContain('Вор');
    expect(container.querySelector('[data-advisor-iw-roll="0"]')?.textContent).toContain(
      'advisor-i-receipt',
    );
    expect(container.querySelector('[data-advisor-iw-roll="1"]')?.textContent).toContain(
      'advisor-w-receipt',
    );
    expect(container.querySelector('[data-advisor-suppression] dl')).not.toBeNull();
    expect(container.querySelector('[data-advisor-suppression] [role="status"]')).toBeNull();
    expect(container.querySelector('[data-advisor-suppression-manual-face]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::004"]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::001"]')).toBeNull();
  });

  it('commits AUTO future intelligence floor without a client-supplied face', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-041', manualAdvisorFloorProjection({ diceInputModeSnapshot: 'AUTO' }), [
        'CHR-041::CTA::004',
      ]),
      9,
    );
    expect(container.querySelector('[data-advisor-suppression-manual-face]')).toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-atlas-action-key="CHR-041::CTA::004"]'),
        'AUTO future intelligence floor action',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request' || request.commandKind !== 'workflow-command') {
      throw new Error('missing AUTO B command');
    }
    expect(request.payload).toMatchObject({
      manualFaceOrNull: null,
      pendingRollRequestId: 'manual-floor-pending-b-request',
      sourceFormId: 'CHR-041',
      variant: 'TROGR_SUPPRESSION_B',
    });
    expect(request.payload).not.toHaveProperty('randomSequenceId');
  });

  it('renders actionless CHR-019 composition, positive empty states and modifier breakdown', async () => {
    const { container } = await connectToWizardBase(
      symbiontBase('CHR-019', chr019Projection(), []),
      10,
    );
    expect(container.querySelector('[data-atlas-form-id="CHR-019"] h1')?.textContent).toBe(
      'Состав симбионтов и взаимодействия',
    );
    expect(
      container.querySelector('[data-chr-019-composition]')?.getAttribute('data-read-only'),
    ).toBe('true');
    expect(container.querySelector('[data-symbiont-instance="TAIPAN"]')?.textContent).toContain(
      '50',
    );
    expect(container.querySelector('[data-composition-slot-usage]')?.textContent).toBe('1 / 1');
    expect(container.querySelector('[data-composition-binding="TAIPAN"]')).not.toBeNull();
    expect(container.querySelector('[data-symbiont-interactions="empty"]')).not.toBeNull();
    expect(container.querySelector('[data-composition-duplicates="empty"]')).not.toBeNull();
    expect(container.querySelector('[data-composition-random-receipts="ready"]')).not.toBeNull();
    expect(
      container.querySelector('[data-symbiont-modifier-species="TAIPAN"] [data-stat-modifier="Z"]')
        ?.textContent,
    ).toContain('−5');
    expect(
      container.querySelector('[data-symbiont-modifier-total] [data-stat-modifier="Z"]')
        ?.textContent,
    ).toContain('−5');
    expect(container.querySelector('[data-atlas-actions="available-empty"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-atlas-action-key]')).toHaveLength(0);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.textContent).not.toContain('CHR-021');
  });
});

describe('manual symbiont composition UI', () => {
  it('opens the exact addressable card and keeps binding local without false CTA', async () => {
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-017', { ...chr017Projection(), symbiontAcquisitionModeOrNull: 'MANUAL' }, [
        'CHR-017::CTA::001',
      ]),
      9,
    );
    expect(container.querySelector('[data-manual-form="CHR-017"]')).not.toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-017::CTA::003"]')).toBeNull();
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-manual-open-species="EEL"]'),
        'manual EEL card opener',
      ).click();
    });
    const route = decodedClientMessageV2(socket, socket.sent.length - 1);
    if (route.messageType !== 'navigation.addressable-route') {
      throw new Error('missing manual species addressable route');
    }
    expect(route).toMatchObject({
      bindings: [{ parameterIndex: 1, source: 'client-selected', value: 'EEL' }],
      routeTemplate: '/player/characters/:localCharacterId/create/chr-018/:speciesKey',
    });
    const card: JsonObject = {
      artAndTreePreview: {
        artPath: '/generated/media/symbionts/EEL.png',
        developmentTreePath: '/generated/media/development-trees/EEL.png',
      },
      bindingChoiceOrReadOnly: {
        defaultSide: 'RIGHT',
        kind: 'CHOICE',
        options: ['LEFT', 'RIGHT'],
      },
      bindingKind: 'EEL_ARM',
      characterDraftId: CHARACTER_DRAFT_ID,
      compatibility: { kind: 'COMPATIBLE' },
      compositionDraftRevision: 9,
      slotCost: 1,
      speciesKey: 'EEL',
    };
    deliver(
      socket,
      checkedHostTextV2(
        setDecisionPresentationSnapshot(
          route.navigationRequestId,
          'ADDRESSABLE_ROUTE',
          symbiontBase('CHR-018', card, [
            'CHR-018::CTA::001',
            'CHR-018::CTA::002',
            'CHR-018::CTA::003',
          ]),
          [],
          { ...entityRevisions(10), stateRevision: 9 },
        ),
      ),
    );
    expect(container.querySelector('[data-client-state="protocol-error"]')).toBeNull();
    expect(container.querySelector('[data-manual-art]')?.getAttribute('alt')).toBe(
      'Арт симбионта EEL',
    );
    expect(container.querySelector<HTMLInputElement>('#manual-binding-right')?.checked).toBe(true);
    expect(container.querySelector('[data-atlas-action-key="CHR-018::CTA::003"]')).toBeNull();
    const wireCount = socket.sent.length;
    act(() => {
      requiredElement(
        container.querySelector<HTMLInputElement>('#manual-binding-left'),
        'manual binding LEFT',
      ).click();
    });
    expect(container.querySelector<HTMLInputElement>('#manual-binding-left')?.checked).toBe(true);
    expect(socket.sent).toHaveLength(wireCount);
  });

  it('submits exactly two pending MANUAL Advisor I/W faces without fabricated skills', async () => {
    const base = manualAdvisorFloorProjection({ suppressed: false });
    const card = base['advisorCard'] as JsonObject;
    const pending: JsonObject = {
      ...base,
      advisorCard: { ...card, advisorIPlus8: null, advisorWPlus8: null },
      advisorIPlus8OrNull: null,
      advisorSlotsAndSkills: { kind: 'IW_ROLLS_REQUIRED' },
      advisorWPlus8OrNull: null,
      commandId: 'manual-advisor-add',
      iwRollReceiptIds: [null, null],
      iwRollRequestIds: ['manual-i-request', 'manual-w-request'],
    };
    const { container, socket } = await connectToWizardBase(
      symbiontBase('CHR-041', pending, ['CHR-041::CTA::003']),
      10,
    );
    expect(container.querySelector('[data-advisor-iw-pending]')).not.toBeNull();
    expect(container.querySelector('[data-advisor-skill-options]')).toBeNull();
    expect(container.querySelector('[data-advisor-slot-usage]')).toBeNull();
    expect(container.querySelector('[data-atlas-action-key="CHR-041::CTA::003"]')).toBeNull();
    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-manual-iw-face="I"]'),
        'manual Advisor I',
      ),
      3,
    );
    inputNumber(
      requiredElement(
        container.querySelector<HTMLInputElement>('[data-manual-iw-face="W"]'),
        'manual Advisor W',
      ),
      5,
    );
    act(() => {
      requiredElement(
        container.querySelector<HTMLButtonElement>('[data-manual-iw-submit]'),
        'manual Advisor I/W submit',
      ).click();
    });
    const request = decodedClientMessageV1(socket, socket.sent.length - 1);
    if (request.messageType !== 'command.request' || request.commandKind !== 'workflow-command') {
      throw new Error('missing manual Advisor I/W command');
    }
    expect(request.payload).toMatchObject({
      manualFacesOrNull: [3, 5],
      pendingRollRequestIds: ['manual-i-request', 'manual-w-request'],
      variant: 'ADVISOR_IW',
    });
    expect(request.payload).not.toHaveProperty('randomSequenceId');
    expect(container.querySelector<HTMLButtonElement>('[data-manual-iw-submit]')?.disabled).toBe(
      true,
    );
  });
});
