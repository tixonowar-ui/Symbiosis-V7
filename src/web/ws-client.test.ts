import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  decodeClientMessage,
  decodeClientMessageV2,
  decodeClientMessageV3,
  decodeHostMessage,
  encodeClientMessage,
  encodeHostMessage,
  encodeHostMessageV2,
  WIRE_PROTOCOL_V2_VERSION,
  WIRE_PROTOCOL_VERSION,
} from '@shared/index.js';
import type {
  ClientToHostMessage,
  CommandReceipt,
  HostToClientMessage,
  HostToClientV2Message,
  JsonObject,
  JsonValue,
  ProjectionSnapshotV2Message,
  SessionReconnectCapabilitiesV2Message,
} from '@shared/index.js';

import { connectProjection, WEB_PROTOCOL_VOCABULARY } from './ws-client.js';
import {
  HOST_DELIVERY_STORAGE,
  readHostDelivery,
  writeHostDelivery,
} from './forms/ply/host-seat-client.js';
import { HOST_SEAT_ACK, hostSeatControlValue } from '@shared/host-seat.js';
import { GM_IMPORT_CHECKS } from '@shared/gm-import-report.js';
import { GM_CONTEXT_STORAGE_KEY } from './forms/cmp/campaign-create.js';
import type {
  AdvisorSkillSelectionDraft,
  CharacterSkillSelectionDraft,
  ProjectionConnection,
  RandomSymbiontDraft,
  WebClientState,
} from './ws-client.js';

const CHARACTER_DRAFT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WIZARD_CHECKPOINT_ID = 'opaque-wizard-checkpoint';
const REVISIONS = {
  actorVisibilityRevision: 0,
  projectionRevision: 0,
  stateRevision: 0,
} as const;
const ADDITIVE_S = {
  entries: [{ delta: -2, statCode: 'S', statLabel: 'Сила' }],
  kind: 'ADDITIVE_STAT_MODIFIERS',
} as const;
const NO_STAT_MODIFIERS = { kind: 'NO_STAT_MODIFIERS' } as const;
const NO_GRANTED_SKILLS = { kind: 'NO_GRANTED_SKILLS' } as const;
const UNITED_GRANTED_SKILLS = {
  entries: [{ skillId: 'FOLLOWING_PAIN', skillLabel: 'Идущий вслед за болью' }],
  kind: 'GRANTED_SKILLS',
} as const;
const UNITED_MODE_OPTIONS = [
  {
    modeConsequences: {
      baseSymbiontSlots: 4,
      raceChoice: 'UNITED',
      raceLabel: 'Единый',
      statModifiers: ADDITIVE_S,
    },
    symbiontAcquisitionMode: 'MANUAL',
  },
  {
    modeConsequences: {
      baseSymbiontSlots: 4,
      raceChoice: 'UNITED',
      raceLabel: 'Единый',
      statModifiers: ADDITIVE_S,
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
      statModifiers: ADDITIVE_S,
    },
    symbiontAcquisitionMode: 'MANUAL',
  },
  {
    modeConsequences: {
      baseSymbiontSlots: 1,
      raceChoice: 'FREE',
      raceLabel: 'Вольный',
      statModifiers: NO_STAT_MODIFIERS,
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
      grantedSkills: UNITED_GRANTED_SKILLS,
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
      grantedSkills: NO_GRANTED_SKILLS,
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
      grantedSkills: NO_GRANTED_SKILLS,
      raceLabel: 'Чистый',
      raceStatModifiersByAcquisitionMode: { kind: 'NOT_APPLICABLE' },
      symbiontXpPolicy: 'STANDARD_XP_AWARD',
      symbioticMonsterAllowed: false,
    },
  },
] as const;
const REJECTED_SET = {
  creationCriticalConsequencesDiscarded: true,
  irreversible: true,
  setValuesDiscarded: true,
} as const;
const METHOD_CONSEQUENCE_OPTIONS = [
  {
    methodConsequences: {
      maximumAttempts: 1,
      rejectedSet: REJECTED_SET,
      terminalRule: { afterAttempt: 1, exactTotal: 90, kind: 'POINT_BUY_AFTER_REJECTION' },
    },
    statMethod: 'CLASSIC',
  },
  {
    methodConsequences: {
      maximumAttempts: 2,
      rejectedSet: REJECTED_SET,
      terminalRule: { afterAttempt: 2, exactTotal: 85, kind: 'POINT_BUY_AFTER_REJECTION' },
    },
    statMethod: 'ADVENTUROUS',
  },
  {
    methodConsequences: {
      maximumAttempts: 5,
      rejectedSet: REJECTED_SET,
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
  raceChoice: null,
  raceConsequenceOptions: RACE_CONSEQUENCE_OPTIONS,
  raceConsequencesPreview: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_016_PROJECTION = {
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  draftRevision: 1,
  modeConsequenceOptions: UNITED_MODE_OPTIONS,
  modeConsequences: null,
  raceChoice: 'UNITED',
  symbiontAcquisitionMode: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;
const CHR_002_PROJECTION = {
  characterDraftId: CHARACTER_DRAFT_ID,
  choiceLockStatus: 'UNLOCKED',
  commandId: null,
  draftRevision: 3,
  methodConsequenceOptions: METHOD_CONSEQUENCE_OPTIONS,
  methodConsequences: null,
  statMethod: null,
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;

class DecoderFakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static readonly instances: DecoderFakeWebSocket[] = [];

  readonly sent: string[] = [];
  onclose: WebSocket['onclose'] = null;
  onerror: WebSocket['onerror'] = null;
  onmessage: WebSocket['onmessage'] = null;
  onopen: WebSocket['onopen'] = null;
  readyState = DecoderFakeWebSocket.CONNECTING;

  constructor(_url: string | URL) {
    DecoderFakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = DecoderFakeWebSocket.CLOSED;
  }

  open(): void {
    this.readyState = DecoderFakeWebSocket.OPEN;
    this.onopen?.call(this as unknown as WebSocket, new Event('open'));
  }

  message(data: string): void {
    this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data }));
  }

  serverClose(code: number, reason: string): void {
    this.readyState = DecoderFakeWebSocket.CLOSED;
    this.onclose?.call(this as unknown as WebSocket, new CloseEvent('close', { code, reason }));
  }
}

const decoderConnections: ProjectionConnection[] = [];

afterEach(() => {
  for (const connection of decoderConnections.splice(0)) connection.disconnect();
  DecoderFakeWebSocket.instances.splice(0);
  vi.unstubAllGlobals();
});

function checkedHostTextV2(message: HostToClientV2Message): string {
  const encoded = encodeHostMessageV2(message, WEB_PROTOCOL_VOCABULARY);
  if (!encoded.ok) throw new Error(`invalid host fixture: ${JSON.stringify(encoded.refusal)}`);
  return encoded.text;
}

describe('refused GM character import', () => {
  it.each([
    ['COMMIT', 'original picker'],
    ['COMMIT', 'another import'],
    ['FILE', 'original picker'],
    ['FILE', 'another import'],
    ['FILE', 'another authority'],
    ['FILE', 'another context'],
    ['FILE', 'reselected file refused'],
    ['FILE', 'reselected file after poll'],
    ['FILE', 'reselected file with wrong operation'],
    ['FILE', 'reselected file stale recovery'],
    ['FILE', 'reselected file stale reads'],
    ['ALIAS', 'live correlated delivery'],
    ['ALIAS', 'lost reply and original receipt lookup'],
    ['ALIAS', 'signed poll before the reply'],
    ['ALIAS', 'uncommitted picker after lost delivery'],
    ['ALIAS', 'ordinary result with a different command'],
    ['ALIAS', 'foreign destination authority'],
    ['ALIAS', 'changed document checksum'],
    ['ALIAS', 'destination correlated with the original command'],
    ['ALIAS', 'changed original receipt on lookup'],
    ['PANEL', 'live return'],
    ['PANEL', 'reconnected return'],
    ['PANEL', 'original lost'],
    ['PANEL', 'alias lost'],
    ['PANEL', 'alias lost after observation'],
    ['PANEL', 'panel before live receipt'],
    ['PANEL', 'idle result'],
    ['PANEL', 'idle verification'],
    ['PANEL', 'idle return'],
    ['PANEL', 'foreign campaign'],
    ['PANEL', 'foreign context'],
    ['PANEL', 'foreign authority'],
    ['PANEL', 'wrong import'],
    ['PANEL', 'wrong candidate'],
    ['PANEL', 'wrong receipt'],
    ['PANEL', 'wrong command'],
    ['PANEL', 'wrong source'],
    ['PANEL', 'wrong checksum'],
    ['PANEL', 'missing candidate'],
    ['PANEL', 'ambiguous import'],
    ['PANEL', 'old projection'],
    ['PANEL', 'old state'],
    ['PANEL', 'old actor'],
    ['PANEL', 'wrong poll'],
    ['PANEL', 'missing lookup reply'],
    ['PANEL', 'wrong refusal revisions'],
    ['PANEL', 'missing original replay'],
    ['PANEL', 'wrong original revisions'],
    ['PANEL', 'original changed on second lookup'],
    ['PANEL', 'dropped refusal'],
    ['PANEL', 'dropped replay'],
    ['PANEL', 'return interrupted'],
    ['PANEL', 'return interrupted with substituted row'],
    ['PANEL', 'old preview after observed commit'],
    ['PANEL', 'live refusal after observed commit'],
    ['PANEL', 'obsolete destination after preview refresh'],
    ['PANEL', 'obsolete poll after preview refresh'],
    ['PANEL', 'obsolete resume after preview refresh'],
    ['PANEL', 'omitted replay after previous delivery'],
  ] as const)(
    'resolves %s for %s using the pending browser request and the currently owned signed import view',
    async (operation, scenario) => {
      const uuid = (n: number) => '45fc2336-e879-4afa-a376-' + String(n).padStart(12, '0');
      const [contextId, campaignId, importId] = [uuid(1), uuid(2), uuid(3)] as const;
      const checksum = '1'.repeat(64);
      const report = {
        validationStatus: 'COMPATIBLE',
        declaredSchemaVersion: 1,
        declaredBaselineVersion: 'sha256:' + checksum,
        checksum,
        sourceUuid: 'source',
        sourceUuidCollision: false,
        checks: {
          schema: { ...GM_IMPORT_CHECKS.schema.valid },
          baseline: { ...GM_IMPORT_CHECKS.baseline.valid },
          checksum: { ...GM_IMPORT_CHECKS.checksum.valid },
          provenance: { ...GM_IMPORT_CHECKS.provenance.valid },
          sourceUuidCollision: { ...GM_IMPORT_CHECKS.sourceUuidCollision.clear },
        },
      };
      vi.stubGlobal('WebSocket', DecoderFakeWebSocket);
      vi.stubGlobal('fetch', () =>
        Promise.resolve(new Response(JSON.stringify({ deviceId: uuid(4) }))),
      );
      window.sessionStorage.setItem(GM_CONTEXT_STORAGE_KEY, contextId);
      const states: WebClientState[] = [];
      const connection = connectProjection((s) => states.push(s));
      decoderConnections.push(connection);
      try {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const currentSocket = () => DecoderFakeWebSocket.instances.at(-1)!;
        const open = () => {
          const ws = currentSocket();
          ws.open();
          const msg = decodeClientMessageV3(ws.sent[0]!, WEB_PROTOCOL_VOCABULARY);
          if (!msg.ok || msg.value.messageType !== 'campaign.local-context.resume')
            throw new Error('Expected native GM resume');
          return msg.value;
        };
        const show = (
          formId: 'CHR-043' | 'CHR-044' | 'CHR-045',
          projectionRevision: number,
          correlationId: string,
          reason: 'RECONNECT' | 'FORM_ACTION' | 'COMMAND_DESTINATION' | 'HOST_SYSTEM_EVENT',
          id: string = importId,
          context = contextId,
          authorityRevision = 1,
          committed: JsonObject | null = null,
          pickerRevision = formId === 'CHR-043' ? projectionRevision : 8,
        ) => {
          const revisions = {
            stateRevision: committed ? 5 : 4,
            actorVisibilityRevision: 3,
            projectionRevision,
          };
          const ws = currentSocket();
          if (reason === 'RECONNECT')
            ws.message(
              checkedHostTextV2({
                protocolVersion: 2,
                messageType: 'session.reconnect.capabilities',
                reconnectRequestId: correlationId,
                revisions,
                executableWorkflowCommandIds: ['UI-CMD-CHAR-IMPORT-COMMIT'],
              }),
            );
          ws.message(
            checkedHostTextV2({
              protocolVersion: 2,
              messageType: 'projection.snapshot',
              projectionRole: 'gm',
              revisions,
              presentation: {
                assignment: { reason, correlationId },
                layers: [],
                base: {
                  formId,
                  formType: 'screen',
                  routeTemplate:
                    formId === 'CHR-043'
                      ? '/characters/import'
                      : formId === 'CHR-044'
                        ? '/characters/import/verify/:importId'
                        : '/characters/import/result/:importId',
                  routeBindings:
                    formId === 'CHR-043'
                      ? []
                      : [{ parameterIndex: 0, source: 'inherited', value: id }],
                  availableActionKeys:
                    formId === 'CHR-043'
                      ? ['CHR-043::CTA::001', 'CHR-043::CTA::004']
                      : formId === 'CHR-044'
                        ? ['CHR-044::CTA::001', 'CHR-044::CTA::002']
                        : committed
                          ? ['CHR-045::CTA::003']
                          : ['CHR-045::CTA::004'],
                  roleFilteredPayload: {
                    formId,
                    contextId: context,
                    campaignId,
                    masterAuthorityRevision: authorityRevision,
                    importJournalRevision: committed ? 3 : 2,
                    safeBoundary: true,
                    ...revisions,
                    importId: id,
                    ownerContext: 'GM_IMPORT_CANDIDATE',
                    originFormId: 'GM-002',
                    selectedCampaignCharacterIdOrNull: null,
                    pickerProjectionRevision: pickerRevision,
                    returnFormId: 'GM-002',
                    activeLocalOwnerIdOrNull: null,
                    selectedFileOrNull:
                      formId === 'CHR-043' || committed
                        ? null
                        : { name: 'example.json', sizeBytes: 2 },
                    reportOrNull: formId === 'CHR-043' ? null : report,
                    committedReceiptOrNull: committed,
                  },
                },
              },
            }),
          );
        };
        show('CHR-043', 8, open().reconnectRequestId, 'RECONNECT');
        expect(
          connection.uploadGmImportFile({ name: 'example.json', importId, bytesBase64: 'e30=' }),
        ).toEqual({ ok: true });
        const ws = currentSocket(),
          lastSent = () => JSON.parse(ws.sent.at(-1)!) as Record<string, string>;
        if (operation === 'FILE') {
          const first = lastSent()['operationId']!;
          if (scenario.startsWith('reselected file')) {
            show('CHR-044', 9, first, 'FORM_ACTION');
            expect(connection.requestFormAction('CHR-044::CTA::002')).toEqual({ ok: true });
            show(
              'CHR-043',
              10,
              lastSent()['navigationRequestId']!,
              'FORM_ACTION',
              importId,
              contextId,
              1,
              null,
              8,
            );
            expect(
              connection.uploadGmImportFile({ name: 'second.json', importId, bytesBase64: 'e30=' }),
            ).toEqual({ ok: true });
            expect(lastSent()['operationId']).not.toBe(first);
            if (
              scenario === 'reselected file after poll' ||
              scenario === 'reselected file stale recovery'
            ) {
              show(
                'CHR-043',
                11,
                'network-gm-view:' + '4'.repeat(64),
                'HOST_SYSTEM_EVENT',
                importId,
                contextId,
                1,
                null,
                9,
              );
              expect(states.at(-1)).toMatchObject({
                kind: 'ready',
                snapshot: {
                  formId: 'CHR-043',
                  revisions: { projectionRevision: 11 },
                  availableActionKeys: [],
                },
              });
            }
          }
          ws.message(
            JSON.stringify({
              messageType: 'network.gm-import.refusal',
              protocolVersion: 3,
              operationId:
                scenario === 'reselected file with wrong operation'
                  ? first
                  : lastSent()['operationId'],
            }),
          );
          if (scenario === 'reselected file with wrong operation') {
            expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
            return;
          }
        } else {
          show('CHR-044', 9, lastSent()['operationId']!, 'FORM_ACTION');
          if (scenario !== 'idle verification') {
            expect(connection.requestFormAction('CHR-044::CTA::001')).toEqual({ ok: true });
            show('CHR-045', 10, lastSent()['navigationRequestId']!, 'FORM_ACTION');
          }
          const idle = scenario.startsWith('idle ');
          if (!idle)
            expect(connection.requestFormAction('CHR-045::CTA::004')).toEqual({ ok: true });
          const terminalId = lastSent()['commandId'];
          if (!idle) expect(terminalId).toBeTypeOf('string');
          if (operation === 'ALIAS' || operation === 'PANEL') {
            const originalId = scenario === 'original lost' ? terminalId! : uuid(21);
            if (scenario !== 'original lost') expect(terminalId).not.toBe(originalId);
            const result = {
              importId,
              candidateId: uuid(22),
              receiptId: uuid(23),
              commandId: originalId,
              sourceUuid: report.sourceUuid,
              documentChecksum: checksum,
              status: 'PENDING_OWNER_LINK',
            };
            const receipt = {
              commandId: originalId,
              receiptId: result.receiptId,
              result,
              revisions: { stateRevision: 5, projectionRevision: 11, actorVisibilityRevision: 3 },
            };
            const deliver = (
              messageType: 'command.replay' | 'command.result' = 'command.replay',
              value: CommandReceipt = receipt,
            ) =>
              currentSocket().message(
                JSON.stringify({
                  messageType,
                  protocolVersion: 1,
                  lifecycleState:
                    messageType === 'command.replay' ? 'IDEMPOTENT_REPLAY' : 'COMMITTED',
                  receipt: value,
                }),
              );
            if (operation === 'PANEL') {
              const poll = 'network-gm-view:' + '3'.repeat(64);
              const frame = {
                stateRevision: scenario === 'old state' ? 3 : 4,
                projectionRevision: scenario === 'old projection' ? 9 : 10,
                actorVisibilityRevision: scenario === 'old actor' ? 2 : 3,
              };
              const panel = (
                reason: 'HOST_SYSTEM_EVENT' | 'RECONNECT' | 'COMMAND_DESTINATION',
                correlationId: string,
                changed = false,
              ) => {
                const campaign = scenario === 'foreign campaign' ? uuid(31) : campaignId;
                const row = {
                  ...result,
                  name: 'Preview',
                  importId: scenario === 'wrong import' ? uuid(33) : importId,
                  commandId: scenario === 'wrong command' ? uuid(34) : originalId,
                  candidateId:
                    scenario === 'wrong candidate' || changed ? uuid(35) : result.candidateId,
                  receiptId: scenario === 'wrong receipt' ? uuid(36) : result.receiptId,
                  sourceUuid: scenario === 'wrong source' ? 'other' : report.sourceUuid,
                  documentChecksum: scenario === 'wrong checksum' ? '2'.repeat(64) : checksum,
                };
                const rows = scenario === 'missing candidate' ? [] : [row];
                if (scenario === 'ambiguous import')
                  rows.push({
                    ...row,
                    candidateId: uuid(37),
                    receiptId: uuid(38),
                    commandId: uuid(39),
                    sourceUuid: 'another',
                  });
                if (reason === 'RECONNECT')
                  currentSocket().message(
                    checkedHostTextV2({
                      protocolVersion: 2,
                      messageType: 'session.reconnect.capabilities',
                      reconnectRequestId: correlationId,
                      revisions: frame,
                      executableWorkflowCommandIds: ['UI-CMD-CHAR-IMPORT-COMMIT'],
                    }),
                  );
                currentSocket().message(
                  checkedHostTextV2({
                    protocolVersion: 2,
                    messageType: 'projection.snapshot',
                    projectionRole: 'gm',
                    revisions: frame,
                    presentation: {
                      assignment: { reason, correlationId },
                      layers: [],
                      base: {
                        formId: 'GM-002',
                        formType: 'screen',
                        routeTemplate: '/master/campaigns/:campaignId/gm-operations/gm-002',
                        routeBindings: [
                          { parameterIndex: 0, source: 'inherited', value: campaign },
                        ],
                        availableActionKeys: ['GM-002::CTA::005', 'GM-002::CTA::006'],
                        roleFilteredPayload: {
                          formId: 'GM-002',
                          importJournalRevision: 4,
                          ...frame,
                          safeBoundary: true,
                          campaignId: campaign,
                          contextId: scenario === 'foreign context' ? uuid(32) : contextId,
                          masterAuthorityRevision: scenario === 'foreign authority' ? 2 : 1,
                          campaignStatus: 'PAUSED',
                          characters: [],
                          characterPanelVariant: 'EMPTY_NO_CHARACTER',
                          selectedCampaignCharacterIdOrNull: null,
                          selectedCharacterOrNull: null,
                          pendingCandidates: rows,
                        },
                      },
                    },
                  }),
                );
              };
              const committed = (reason: 'HOST_SYSTEM_EVENT' | 'COMMAND_DESTINATION') =>
                show(
                  'CHR-045',
                  11,
                  reason === 'HOST_SYSTEM_EVENT' ? poll : terminalId!,
                  reason,
                  importId,
                  contextId,
                  1,
                  result,
                );
              const reject = () =>
                expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
              const lookup = (id: string) => {
                currentSocket().serverClose(1006, 'lost response');
                expect(connection.reconnect()).toEqual({ ok: true });
                const resume = open();
                expect(resume.unacknowledgedCommandIds).toEqual([id]);
                return resume.reconnectRequestId;
              };
              const missing = () =>
                currentSocket().message(
                  JSON.stringify({
                    messageType: 'command.refusal',
                    protocolVersion: 1,
                    commandId: terminalId,
                    revisions: scenario === 'wrong refusal revisions' ? receipt.revisions : frame,
                    lastLifecycleState: null,
                    refusal: { code: 'GUARD_REJECTED' },
                  }),
                );
              const sent = () =>
                DecoderFakeWebSocket.instances
                  .flatMap((s) => s.sent)
                  .filter(
                    (msg) => (JSON.parse(msg) as JsonObject)['messageType'] === 'command.request',
                  );
              const before = sent();
              if (idle) {
                if (scenario === 'idle return') panel('HOST_SYSTEM_EVENT', poll);
                else {
                  committed('HOST_SYSTEM_EVENT');
                  expect(sent()).toEqual(before);
                  expect(states.at(-1)).toMatchObject({
                    kind: 'ready',
                    snapshot: {
                      formId: 'CHR-045',
                      availableActionKeys: ['CHR-045::CTA::003'],
                      projection: { committedReceiptOrNull: result, selectedFileOrNull: null },
                    },
                  });
                  return;
                }
              } else if (scenario === 'live refusal after observed commit') {
                committed('HOST_SYSTEM_EVENT');
                expect(states.at(-1)?.kind).toBe('ready');
                missing();
                return reject();
              } else if (scenario.startsWith('obsolete ')) {
                show('CHR-045', 12, poll, 'HOST_SYSTEM_EVENT', importId, contextId, 1, null, 10);
                expect(states.at(-1)).toMatchObject({
                  kind: 'ready',
                  snapshot: {
                    formId: 'CHR-045',
                    availableActionKeys: [],
                    revisions: { projectionRevision: 12 },
                  },
                });
                if (scenario === 'obsolete poll after preview refresh')
                  committed('HOST_SYSTEM_EVENT');
                else if (scenario === 'obsolete resume after preview refresh') {
                  const resume = lookup(terminalId!);
                  missing();
                  panel('RECONNECT', resume);
                } else {
                  deliver();
                  committed('COMMAND_DESTINATION');
                }
                return reject();
              } else if (scenario === 'old preview after observed commit') {
                committed('HOST_SYSTEM_EVENT');
                expect(states.at(-1)?.kind).toBe('ready');
                show('CHR-045', 10, poll, 'HOST_SYSTEM_EVENT');
                return reject();
              } else if (scenario === 'omitted replay after previous delivery') {
                deliver();
                const resume = lookup(originalId);
                panel('RECONNECT', resume);
                expect(sent()).toEqual(before);
                return reject();
              } else if (scenario === 'panel before live receipt') {
                panel('HOST_SYSTEM_EVENT', poll);
                expect(states.at(-1)).toMatchObject({
                  kind: 'ready',
                  snapshot: { formId: 'CHR-045', availableActionKeys: [] },
                });
                deliver();
                panel('COMMAND_DESTINATION', terminalId!);
              } else if (scenario === 'original lost') {
                const id = lookup(originalId);
                deliver();
                panel('RECONNECT', id);
              } else if (
                [
                  'alias lost',
                  'alias lost after observation',
                  'missing lookup reply',
                  'wrong refusal revisions',
                  'missing original replay',
                  'wrong original revisions',
                  'original changed on second lookup',
                  'dropped refusal',
                  'dropped replay',
                ].includes(scenario)
              ) {
                if (scenario === 'alias lost after observation') committed('HOST_SYSTEM_EVENT');
                let id = lookup(terminalId!);
                if (scenario !== 'missing lookup reply') missing();
                if (scenario === 'dropped refusal') {
                  id = lookup(terminalId!);
                  missing();
                }
                const first = currentSocket();
                panel('RECONNECT', id);
                expect(sent()).toEqual(before);
                if (scenario === 'wrong refusal revisions' || scenario === 'missing lookup reply')
                  return reject();
                expect(states.at(-1)?.kind).not.toBe('protocol-error');
                expect(currentSocket()).not.toBe(first);
                const original = open();
                expect(original.unacknowledgedCommandIds).toEqual([originalId]);
                let requestId = original.reconnectRequestId;
                if (scenario === 'wrong original revisions') {
                  deliver('command.replay', { ...receipt, revisions: frame });
                  return reject();
                }
                if (scenario !== 'missing original replay') deliver();
                if (scenario === 'dropped replay') {
                  requestId = lookup(originalId);
                  deliver();
                }
                panel('RECONNECT', requestId, scenario === 'original changed on second lookup');
                if (
                  scenario === 'missing original replay' ||
                  scenario === 'original changed on second lookup'
                )
                  return reject();
              } else {
                deliver();
                committed('COMMAND_DESTINATION');
                expect(states.at(-1)?.kind).toBe('ready');
                if (
                  scenario === 'reconnected return' ||
                  scenario.startsWith('return interrupted')
                ) {
                  if (scenario !== 'reconnected return')
                    expect(connection.requestFormAction('CHR-045::CTA::003')).toEqual({ ok: true });
                  ws.serverClose(1006, 'panel changed while offline');
                  expect(connection.reconnect()).toEqual({ ok: true });
                  const resume = open();
                  expect(resume.unacknowledgedCommandIds).toEqual([]);
                  const substituted = scenario === 'return interrupted with substituted row';
                  panel('RECONNECT', resume.reconnectRequestId, substituted);
                  if (substituted) return reject();
                } else {
                  panel('HOST_SYSTEM_EVENT', scenario === 'wrong poll' ? uuid(40) : poll);
                  if (scenario !== 'live return') return reject();
                }
              }
              expect(sent()).toEqual(before);
              expect(states.at(-1)).toMatchObject({
                kind: 'ready',
                snapshot: {
                  formId: 'GM-002',
                  availableActionKeys: ['GM-002::CTA::005', 'GM-002::CTA::006'],
                  projection: { pendingCandidates: [{ ...result, name: 'Preview' }] },
                },
              });
              return;
            }
            if (
              scenario === 'ordinary result with a different command' ||
              scenario === 'changed document checksum'
            ) {
              if (scenario === 'ordinary result with a different command')
                deliver('command.result');
              else
                deliver('command.replay', {
                  ...receipt,
                  result: { ...result, documentChecksum: '2'.repeat(64) },
                });
              expect(states.at(-1)?.kind).toBe('protocol-error');
              return;
            }
            if (
              scenario === 'live correlated delivery' ||
              scenario === 'signed poll before the reply' ||
              scenario === 'foreign destination authority' ||
              scenario === 'destination correlated with the original command'
            ) {
              if (scenario === 'signed poll before the reply') {
                show(
                  'CHR-045',
                  11,
                  'network-gm-view:' + '3'.repeat(64),
                  'HOST_SYSTEM_EVENT',
                  importId,
                  contextId,
                  1,
                  result,
                );
                expect(states.at(-1)).toMatchObject({
                  kind: 'ready',
                  snapshot: {
                    projection: { committedReceiptOrNull: null },
                    availableActionKeys: [],
                  },
                });
              }
              deliver();
              expect(states.at(-1)?.kind).not.toBe('protocol-error');
              show(
                'CHR-045',
                11,
                scenario === 'destination correlated with the original command'
                  ? originalId
                  : terminalId!,
                'COMMAND_DESTINATION',
                importId,
                contextId,
                scenario === 'foreign destination authority' ? 2 : 1,
                result,
              );
              if (
                scenario === 'foreign destination authority' ||
                scenario === 'destination correlated with the original command'
              ) {
                expect(states.at(-1)?.kind).toBe('protocol-error');
                return;
              }
            } else {
              ws.serverClose(1006, 'alias acknowledgement lost');
              expect(connection.reconnect()).toEqual({ ok: true });
              const missing = open();
              expect(missing.unacknowledgedCommandIds).toEqual([terminalId]);
              currentSocket().message(
                JSON.stringify({
                  messageType: 'command.refusal',
                  protocolVersion: 1,
                  commandId: terminalId,
                  revisions:
                    scenario === 'uncommitted picker after lost delivery'
                      ? { stateRevision: 4, projectionRevision: 8, actorVisibilityRevision: 3 }
                      : receipt.revisions,
                  lastLifecycleState: null,
                  refusal: { code: 'GUARD_REJECTED' },
                }),
              );
              const firstLookup = currentSocket();
              if (scenario === 'uncommitted picker after lost delivery') {
                show('CHR-043', 8, missing.reconnectRequestId, 'RECONNECT');
                expect(currentSocket()).toBe(firstLookup);
                expect(states.at(-1)).toMatchObject({
                  kind: 'ready',
                  snapshot: { formId: 'CHR-043', projection: { importId, reportOrNull: null } },
                });
                expect(
                  firstLookup.sent.filter(
                    (text) => (JSON.parse(text) as JsonObject)['messageType'] === 'command.request',
                  ),
                ).toEqual([]);
                return;
              }
              show(
                'CHR-045',
                11,
                missing.reconnectRequestId,
                'RECONNECT',
                importId,
                contextId,
                1,
                result,
              );
              expect(states.at(-1)?.kind).not.toBe('protocol-error');
              expect(currentSocket()).not.toBe(firstLookup);
              const original = open();
              expect(original.unacknowledgedCommandIds).toEqual([originalId]);
              if (scenario === 'changed original receipt on lookup') {
                deliver('command.replay', {
                  ...receipt,
                  result: { ...result, candidateId: uuid(32) },
                });
                expect(states.at(-1)?.kind).toBe('protocol-error');
                return;
              }
              deliver();
              show(
                'CHR-045',
                11,
                original.reconnectRequestId,
                'RECONNECT',
                importId,
                contextId,
                1,
                result,
              );
            }
            expect(states.at(-1)).toMatchObject({
              kind: 'ready',
              snapshot: {
                formId: 'CHR-045',
                availableActionKeys: ['CHR-045::CTA::003'],
                projection: { committedReceiptOrNull: result },
              },
            });
            return;
          }
          ws.message(
            JSON.stringify({
              messageType: 'command.refusal',
              protocolVersion: 1,
              commandId: terminalId,
              revisions: { stateRevision: 4, projectionRevision: 10, actorVisibilityRevision: 3 },
              lastLifecycleState: null,
              refusal: { code: 'GUARD_REJECTED' },
            }),
          );
        }
        expect(currentSocket()).not.toBe(ws);
        const resume = open();
        expect(resume.unacknowledgedCommandIds).toEqual([]);
        show(
          'CHR-043',
          scenario.startsWith('reselected file')
            ? scenario === 'reselected file after poll'
              ? 9
              : scenario === 'reselected file stale reads'
                ? 10
                : 8
            : operation === 'FILE'
              ? 13
              : 8,
          resume.reconnectRequestId,
          'RECONNECT',
          scenario === 'another import' ? uuid(9) : importId,
          scenario === 'another context' ? uuid(10) : contextId,
          scenario === 'another authority' ? 2 : 1,
          null,
          scenario === 'reselected file stale reads' ? 8 : undefined,
        );
        if (
          scenario === 'original picker' ||
          scenario === 'reselected file refused' ||
          scenario === 'reselected file after poll'
        )
          expect(states.at(-1)).toMatchObject({
            kind: 'ready',
            snapshot: {
              formId: 'CHR-043',
              projection: { importId, reportOrNull: null },
              ...(operation === 'FILE' ? { gmImportFileRefused: true } : {}),
            },
          });
        else expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
      } finally {
        window.sessionStorage.removeItem(GM_CONTEXT_STORAGE_KEY);
      }
    },
  );
});

describe('host computer recipient bootstrap', () => {
  it.each([
    'confirmed',
    'forged recipient',
    'committed reply lost',
    'undelivered ACK',
    'different curtain',
    'changed original signature',
    'background revocation',
    'leaked GM applicant list',
    'identity edit',
    'identity foreign scope',
    'identity changed promotion',
    'identity coalesces edits while presentation is pending',
    'identity drops queued edits on foreign presentation receipt',
  ])('keeps a fresh projection private until the correct key resumes it (%s)', async (scenario) => {
    const forged = scenario === 'forged recipient';
    const owner = '00000000-0000-4000-8000-000000000001',
      handoff = '00000000-0000-4000-8000-000000000002',
      receiptId = '00000000-0000-4000-8000-000000000003';
    const actual = {
      kind: 'CANDIDATE',
      targetLocalOwnerId: owner,
      targetProfileLabel: 'Выбранный профиль',
    } as const;
    const revisions = (n: number) => ({
      stateRevision: n,
      actorVisibilityRevision: n,
      projectionRevision: n,
    });
    vi.stubGlobal('WebSocket', DecoderFakeWebSocket);
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response(JSON.stringify({ deviceId: '123e4567-e89b-42d3-a456-426614174000' })),
      ),
    );
    writeHostDelivery({ kind: 'NEUTRAL' });
    const states: WebClientState[] = [];
    const onIdentityDraft = vi.fn();
    const connection = connectProjection((s) => states.push(s), onIdentityDraft);
    decoderConnections.push(connection);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const socket = DecoderFakeWebSocket.instances.at(-1)!;
      socket.open();
      const resume = hostSeatControlValue(JSON.parse(socket.sent[0]!));
      if (resume.operation !== 'RESUME') throw new Error('expected bootstrap resume');
      expect(resume.deliveryKeyOrNull).toBeNull();
      const pair = (
        ws: DecoderFakeWebSocket,
        id: string,
        n: number,
        snapshot: Omit<
          ProjectionSnapshotV2Message,
          'revisions' | 'protocolVersion' | 'messageType'
        >,
      ) => {
        ws.message(
          checkedHostTextV2({
            protocolVersion: 2,
            messageType: 'session.reconnect.capabilities',
            reconnectRequestId: id,
            executableWorkflowCommandIds: [HOST_SEAT_ACK, 'UI-CMD-CHAR-WIZARD-CHECKPOINT'],
            revisions: revisions(n),
          }),
        );
        ws.message(
          checkedHostTextV2({
            protocolVersion: 2,
            messageType: 'projection.snapshot',
            revisions: revisions(n),
            ...snapshot,
          }),
        );
      };
      const showCurtain = (
        ws: DecoderFakeWebSocket,
        correlationId: string,
        signedReturnContext = 'signed-original',
        handoffId = handoff,
        revision = 3,
      ) =>
        pair(ws, correlationId, revision, {
          projectionRole: 'player',
          presentation: {
            assignment: { reason: 'RECONNECT', correlationId },
            base: {
              formId: 'APP-003',
              routeTemplate: '/local/app-003',
              formType: 'screen',
              routeBindings: [],
              availableActionKeys: [],
              roleFilteredPayload: { hostSeatView: 'WAITING', revision },
            },
            layers: [
              {
                formId: 'PLY-030',
                formType: 'component',
                routeTemplate: '@component/ply-030',
                routeBindings: [],
                availableActionKeys: ['PLY-030::CTA::004'],
                roleFilteredPayload: {
                  hostSeatView: 'CURTAIN',
                  revision,
                  handoffId,
                  target: actual,
                  decision: 'ACTIVATE_TARGET',
                  signedReturnContext,
                },
              },
            ],
          },
        });
      showCurtain(socket, resume.requestId);
      expect(states.at(-1)?.kind).toBe('ready');
      expect(socket.sent).toHaveLength(1);
      expect(connection.requestFormAction('PLY-030::CTA::004').ok).toBe(true);
      const pending = readHostDelivery();
      if (pending?.kind !== 'ACK') throw new Error('Pending ACK missing');
      const terminal = checkedHostText({
        protocolVersion: 1,
        lifecycleState: 'COMMITTED',
        messageType: 'command.result',
        receipt: {
          commandId: pending.request.commandId,
          receiptId,
          revisions: revisions(4),
          result: { receiptId, handoffId: handoff, decision: 'ACTIVATE_TARGET' },
        },
      });
      if (
        scenario === 'confirmed' ||
        scenario === 'background revocation' ||
        forged ||
        scenario.startsWith('identity')
      )
        socket.message(terminal);
      else {
        socket.serverClose(1006, 'ACK transmission interrupted');
        expect(connection.reconnect().ok).toBe(true);
      }
      const fresh = DecoderFakeWebSocket.instances.at(-1)!;
      expect(fresh).not.toBe(socket);
      fresh.open();
      const next = hostSeatControlValue(JSON.parse(fresh.sent[0]!));
      if (next.operation !== 'RESUME') throw new Error('expected new recipient bootstrap');
      expect(next.deliveryKeyOrNull).toBe(pending.key);
      expect(next.supportedWorkflowCommandIds).toContain('UI-CMD-CHAR-WIZARD-CHECKPOINT');
      const stateCount = states.length;
      socket.message(terminal);
      expect(states).toHaveLength(stateCount);
      if (scenario === 'changed original signature') {
        showCurtain(fresh, next.requestId, 'changed original binding');
        expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
        expect(fresh.sent.some((frame) => frame === socket.sent[1])).toBe(false);
        return;
      }
      if (scenario === 'undelivered ACK' || scenario === 'different curtain') {
        const changed = scenario === 'different curtain';
        showCurtain(
          fresh,
          next.requestId,
          changed ? 'new signed context' : 'signed-original',
          changed ? receiptId : handoff,
          changed ? 5 : 3,
        );
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { hostSeat: { hostSeatView: 'CURTAIN' } },
        });
        if (changed) expect(fresh.sent).toHaveLength(1);
        else expect(fresh.sent.slice(1)).toEqual([socket.sent[1]]);
        return;
      }
      const active = {
        hostSeatView: 'ACTIVE',
        selectedSourceUuids: [],
        ...(scenario === 'leaked GM applicant list'
          ? {
              applicants: [
                {
                  targetLocalOwnerId: owner,
                  targetProfileLabel: 'Другой кандидат',
                  requestId: handoff,
                },
              ],
            }
          : {}),
        revision: 4,
        target: forged ? { ...actual, targetLocalOwnerId: receiptId } : actual,
        receiptId,
        contextId: owner,
        networkScopeIdOrNull: null,
      };
      const library = {
        projectionRole: 'player',
        presentation: {
          assignment: { reason: 'RECONNECT', correlationId: next.requestId },
          base: {
            formId: 'APP-004',
            formType: 'screen',
            routeTemplate: '/player/characters',
            routeBindings: [],
            availableActionKeys: ['APP-004::CTA::001', 'APP-004::CTA::002'],
            roleFilteredPayload: {
              campaignAuthority: false,
              libraryEntries: [],
              draftCharacterIds: [],
              finalCharacterIds: [],
              localCharacterLibraryRevision: 0,
              stateRevision: 4,
              projectionRevision: 4,
              launchContext: 'HOST_LOCAL_CANDIDATE',
              returnContext: 'HOST_LOCAL_CANDIDATE',
              localOwnerIdOrNull: active.target.targetLocalOwnerId,
              handoffIdOrNull: handoff,
              handoffReceiptIdOrNull: receiptId,
            },
          },
          layers: [
            {
              formId: 'PLY-029',
              formType: 'component',
              routeTemplate: '@component/ply-029',
              routeBindings: [],
              availableActionKeys: [],
              roleFilteredPayload: active,
            },
          ],
        },
      } as const;
      pair(fresh, next.requestId, 4, library);
      if (scenario === 'committed reply lost') {
        expect(fresh.sent.slice(1)).toEqual([socket.sent[1]]);
        expect(states.at(-1)?.kind).not.toBe('ready');
        expect(
          states.slice(stateCount).some((s) => 'snapshot' in s && s.snapshot?.formId === 'APP-004'),
        ).toBe(false);
        const terminalMessage = decodeHostMessage(terminal, WEB_PROTOCOL_VOCABULARY);
        if (!terminalMessage.ok || terminalMessage.value.messageType !== 'command.result')
          throw new Error('missing source receipt');
        fresh.message(decoderTerminalText(terminalMessage.value.receipt, true));
        const confirmed = DecoderFakeWebSocket.instances.at(-1)!;
        expect(confirmed).not.toBe(fresh);
        confirmed.open();
        const resume = hostSeatControlValue(JSON.parse(confirmed.sent[0]!));
        if (resume.operation !== 'RESUME') throw new Error('expected confirmed holder bootstrap');
        expect(resume.deliveryKeyOrNull).toBe(pending.key);
        pair(confirmed, resume.requestId, 4, {
          ...library,
          presentation: {
            ...library.presentation,
            assignment: { reason: 'RECONNECT', correlationId: resume.requestId },
          },
        });
      }
      expect(states.at(-1)).toMatchObject(
        forged || scenario === 'leaked GM applicant list'
          ? { kind: 'protocol-error', snapshot: null }
          : {
              kind: 'ready',
              snapshot: { formId: 'APP-004', layers: [], hostSeat: { receiptId, target: actual } },
            },
      );
      expect(sessionStorage.getItem(HOST_DELIVERY_STORAGE)).not.toContain(
        actual.targetProfileLabel,
      );
      if (scenario.startsWith('identity')) {
        expect(connection.requestFormAction('APP-004::CTA::001').ok).toBe(true);
        const nav = decodeClientMessageV2(fresh.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY);
        if (!nav.ok || nav.value.messageType !== 'navigation.form-action')
          throw new Error('expected character creation');
        const initial = {
          characterDraftId: CHARACTER_DRAFT_ID,
          wizardCheckpointId: WIZARD_CHECKPOINT_ID,
          commandId: null,
          anatomyProfile: 'STANDARD_HUMANOID',
          massApprovalStatus: 'PENDING_GM',
          draftRevision: 0,
          name: null,
          sex: null,
          age: null,
          massKg: null,
          description: null,
          artAssetKeyOrLocalFile: null,
        };
        const badge = {
          formId: 'PLY-029',
          formType: 'component',
          routeTemplate: '@component/ply-029',
          routeBindings: [],
          availableActionKeys: [],
          roleFilteredPayload: {
            hostSeatView: 'ACTIVE',
            target: actual,
            contextId: owner,
            receiptId,
            revision: 4,
            networkScopeIdOrNull: null,
          },
        } as const;
        const initialRevisions = { ...revisions(4), projectionRevision: 5 };
        fresh.message(
          checkedHostTextV2({
            protocolVersion: 2,
            messageType: 'projection.snapshot',
            projectionRole: 'player',
            revisions: initialRevisions,
            presentation: {
              assignment: { reason: 'FORM_ACTION', correlationId: nav.value.navigationRequestId },
              base: projectionBase('CHR-001', initial, ['CHR-001::CTA::002']),
              layers: [badge],
            },
          }),
        );
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { formId: 'CHR-001', hostSeat: { contextId: owner, receiptId } },
        });
        const foreignReceipt =
          scenario === 'identity drops queued edits on foreign presentation receipt';
        const editDuringFollowup =
          scenario === 'identity coalesces edits while presentation is pending' || foreignReceipt;
        const values = {
          name: 'Имя кандидата',
          age: editDuringFollowup ? null : 29,
          sex: 'FEMALE',
          massKg: 62,
          description: null,
          artAssetKeyOrLocalFile: null,
        } as const;
        expect(connection.replaceIdentityDraft(values).ok).toBe(true);
        const parsed = decodeClientMessageV3(fresh.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY);
        if (!parsed.ok || parsed.value.messageType !== 'character.identity-draft.replace')
          throw new Error('expected native identity edit');
        const edit = parsed.value;
        expect(edit).toMatchObject({
          scope: {
            contextId: owner,
            characterDraftId: CHARACTER_DRAFT_ID,
            wizardCheckpointId: WIZARD_CHECKPOINT_ID,
          },
          values,
        });
        const edited = {
          ...initial,
          ...values,
          draftRevision: 1,
          identityDraftScope: {
            ...edit.scope,
            contextId: scenario === 'identity foreign scope' ? handoff : owner,
          },
        };
        const editedBase = projectionBase(
          'CHR-001',
          edited,
          values.age === null ? ['CHR-001::CTA::002'] : ['CHR-001::CTA::001', 'CHR-001::CTA::002'],
        );
        const editedRevisions = { ...initialRevisions, projectionRevision: 6 };
        const draftResult = {
          protocolVersion: 3,
          messageType: 'character.identity-draft.result',
          draftUpdateId: edit.draftUpdateId,
          scope: edit.scope,
          draftRevision: 1,
          revisions: editedRevisions,
          projectionRole: 'player',
          presentation: { base: editedBase, layers: [] },
        } as const;
        fresh.message(JSON.stringify(draftResult));
        if (scenario === 'identity foreign scope') {
          expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
          return;
        }
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { formId: 'CHR-001', hostSeat: { contextId: owner } },
        });
        expect(connection.requestFormAction('CHR-001::CTA::001').ok).toBe(false);
        const sentAfterResult = fresh.sent.length;
        const withAge = { ...values, age: 31 };
        const latest = { ...withAge, massKg: 75 };
        if (editDuringFollowup) {
          expect(connection.replaceIdentityDraft(withAge).ok).toBe(true);
          expect(connection.replaceIdentityDraft(latest).ok).toBe(true);
          expect(onIdentityDraft).toHaveBeenLastCalledWith(
            expect.objectContaining({ dirty: true, widgetValues: latest }),
          );
          expect(connection.requestFormAction('CHR-001::CTA::001').ok).toBe(false);
          expect(fresh.sent).toHaveLength(sentAfterResult);
        }
        const decorated = {
          protocolVersion: 2,
          messageType: 'projection.snapshot',
          projectionRole: 'player',
          revisions: editedRevisions,
          presentation: {
            assignment: { reason: 'FORM_ACTION', correlationId: edit.draftUpdateId },
            base:
              scenario === 'identity changed promotion'
                ? { ...editedBase, roleFilteredPayload: { ...edited, name: 'Другая запись' } }
                : editedBase,
            layers: [
              {
                ...badge,
                roleFilteredPayload: {
                  ...badge.roleFilteredPayload,
                  receiptId: foreignReceipt ? handoff : receiptId,
                },
              },
            ],
          },
        } as const;
        fresh.message(checkedHostTextV2(decorated));
        if (scenario === 'identity changed promotion' || foreignReceipt) {
          expect(states.at(-1)).toMatchObject({ kind: 'protocol-error', snapshot: null });
          expect(fresh.sent).toHaveLength(sentAfterResult + 1);
          expect(decodeClientMessage(fresh.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY)).toMatchObject({
            ok: true,
            value: {
              messageType: 'protocol.refusal',
              relatedCommandId: null,
              refusal: { code: 'UNRECOGNIZED', path: '$.ordinarySeat', value: null },
            },
          });
          return;
        }
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: {
            formId: 'CHR-001',
            revisions: editedRevisions,
            projection: { draftRevision: 1, name: values.name },
            hostSeat: { contextId: owner, receiptId },
          },
        });
        let checkpointRevisions = editedRevisions;
        if (editDuringFollowup) {
          expect(fresh.sent).toHaveLength(sentAfterResult + 1);
          const sent = decodeClientMessageV3(fresh.sent.at(-1)!, WEB_PROTOCOL_VOCABULARY);
          if (!sent.ok || sent.value.messageType !== 'character.identity-draft.replace')
            throw new Error('expected one coalesced identity edit');
          expect(sent.value).toMatchObject({
            scope: edit.scope,
            expectedDraftRevision: 1,
            expectedRevisions: editedRevisions,
            values: latest,
          });
          expect(sent.value.draftUpdateId).not.toBe(edit.draftUpdateId);
          const base = projectionBase('CHR-001', { ...edited, ...latest, draftRevision: 2 }, [
            'CHR-001::CTA::001',
            'CHR-001::CTA::002',
          ]);
          checkpointRevisions = { ...editedRevisions, projectionRevision: 7 };
          fresh.message(
            JSON.stringify({
              ...draftResult,
              draftUpdateId: sent.value.draftUpdateId,
              draftRevision: 2,
              revisions: checkpointRevisions,
              presentation: { base, layers: [] },
            }),
          );
          expect(connection.requestFormAction('CHR-001::CTA::001').ok).toBe(false);
          fresh.message(
            checkedHostTextV2({
              ...decorated,
              revisions: checkpointRevisions,
              presentation: {
                assignment: { reason: 'FORM_ACTION', correlationId: sent.value.draftUpdateId },
                base,
                layers: [badge],
              },
            }),
          );
          expect(onIdentityDraft).toHaveBeenLastCalledWith(
            expect.objectContaining({ dirty: false, outstanding: null, widgetValues: latest }),
          );
        }
        expect(connection.requestFormAction('CHR-001::CTA::001').ok).toBe(true);
        expect(decoderCommand(fresh)).toMatchObject({
          workflowCommandId: 'UI-CMD-CHAR-WIZARD-CHECKPOINT',
          expectedRevisions: checkpointRevisions,
        });
      }
      if (scenario === 'background revocation') {
        const blocked = {
          formId: 'APP-003',
          routeTemplate: '/local/app-003',
          formType: 'screen',
          routeBindings: [],
          availableActionKeys: [],
          roleFilteredPayload: { hostSeatView: 'WAITING', revision: 5 },
        } as const;
        fresh.message(
          checkedHostTextV2({
            messageType: 'projection.snapshot',
            protocolVersion: 2,
            revisions: revisions(5),
            projectionRole: 'player',
            presentation: {
              assignment: { reason: 'HOST_SYSTEM_EVENT', correlationId: 'host-takeover' },
              base: blocked,
              layers: [],
            },
          }),
        );
        expect(states.at(-1)).toMatchObject({ kind: 'awaiting-snapshot', localHandoff: true });
        expect(readHostDelivery()).toEqual({ kind: 'NEUTRAL' });
        const isolated = DecoderFakeWebSocket.instances.at(-1)!;
        expect(isolated).not.toBe(fresh);
        isolated.open();
        const neutral = hostSeatControlValue(JSON.parse(isolated.sent[0]!));
        if (neutral.operation !== 'RESUME') throw new Error('expected neutral bootstrap');
        expect(neutral.deliveryKeyOrNull).toBeNull();
        const statesBefore = states.length;
        fresh.message(terminal);
        expect(states).toHaveLength(statesBefore);
        pair(isolated, neutral.requestId, 5, {
          projectionRole: 'player',
          presentation: {
            assignment: { correlationId: neutral.requestId, reason: 'RECONNECT' },
            base: blocked,
            layers: [],
          },
        });
        expect(states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: { formId: 'APP-003', hostSeat: { hostSeatView: 'WAITING' } },
        });
        expect(JSON.stringify(states.at(-1))).not.toContain(actual.targetProfileLabel);
        expect(JSON.stringify(states.at(-1))).not.toContain(owner);
      }
    } finally {
      sessionStorage.removeItem(HOST_DELIVERY_STORAGE);
    }
  });
});

function checkedHostText(message: HostToClientMessage): string {
  const encoded = encodeHostMessage(message, WEB_PROTOCOL_VOCABULARY);
  if (!encoded.ok) throw new Error(`invalid host fixture: ${JSON.stringify(encoded.refusal)}`);
  return encoded.text;
}

type DecoderWorkflowCommand = Extract<
  ClientToHostMessage,
  { readonly commandKind: 'workflow-command'; readonly messageType: 'command.request' }
>;

function decoderCommand(socket: DecoderFakeWebSocket): DecoderWorkflowCommand {
  const text = socket.sent.at(-1);
  if (text === undefined) throw new Error('missing decoder command');
  const decoded = decodeClientMessage(text, WEB_PROTOCOL_VOCABULARY);
  if (
    !decoded.ok ||
    decoded.value.messageType !== 'command.request' ||
    decoded.value.commandKind !== 'workflow-command'
  ) {
    throw new Error('invalid decoder workflow command');
  }
  return decoded.value;
}

function decoderTerminalText(receipt: CommandReceipt, replay = false): string {
  const message: HostToClientMessage = replay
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
  return checkedHostText(message);
}

// skills.json owns the 41-card cardinality. The remaining values below are a synthetic,
// internally signed protocol fixture; host tests separately assert CORE-081/165/167 values.
const DECODER_SKILL_STATS = { C: 8, D: 8, I: 8, M: 8, S: 8, W: 4, Z: 8 } as const;
const DECODER_SKILL_CARDS = Array.from({ length: 41 }, (_, index) => {
  const ordinal = String(index + 1).padStart(2, '0');
  const ineligible = index === 1;
  return {
    bonusDomainScope:
      index === 0
        ? 'Source-owned English scope stays unchanged.'
        : `Область действия бонуса ${ordinal}`,
    eligibility: ineligible ? ('REQUIREMENTS_NOT_MET' as const) : ('ELIGIBLE' as const),
    levelOptions: [
      { slotCost: 1, targetBonus: 1 },
      { slotCost: 2, targetBonus: 2 },
    ],
    missingSkillPenalty:
      index < 15
        ? ({ kind: 'MISSING_SKILL_PENALTY', value: -5 } as const)
        : ({ kind: 'NO_MISSING_SKILL_PENALTY' } as const),
    requirements: [
      {
        currentValue: 4,
        minValue: ineligible ? 5 : 1,
        satisfied: !ineligible,
        statCode: 'W' as const,
        statLabel: 'Мудрость',
      },
    ],
    skillId: `SKILL_${ordinal}`,
    skillLabel: `Навык ${ordinal}`,
  };
});
const DECODER_ELIGIBLE_SKILL_IDS = DECODER_SKILL_CARDS.filter(
  ({ eligibility }) => eligibility === 'ELIGIBLE',
).map(({ skillId }) => skillId);
const DECODER_SKILL_OPTIONS = DECODER_SKILL_CARDS.filter(
  ({ eligibility }) => eligibility === 'ELIGIBLE',
).map(({ bonusDomainScope, levelOptions, missingSkillPenalty, skillId, skillLabel }) => ({
  bonusDomainScope,
  levelOptions,
  missingSkillPenalty,
  skillId,
  skillLabel,
}));
const DECODER_CHR_013_PROJECTION = {
  characterDraftId: CHARACTER_DRAFT_ID,
  commandId: null,
  draftRevision: 9,
  eligibleSkillIds: DECODER_ELIGIBLE_SKILL_IDS,
  selectedSkillIdOrNull: null,
  skillCardSummaries: DECODER_SKILL_CARDS,
  skillStageStats: DECODER_SKILL_STATS,
  slotSources: {
    mandatoryClassSkillOrNull: null,
    racialFreeSkills: [],
    requiredSlotCount: 2,
  },
  wizardCheckpointId: WIZARD_CHECKPOINT_ID,
} as const;

describe('skill eligibility checkpoint', () => {
  it.each(['confirmed', 'replay', 'foreign stats', 'changed eligibility', 'extra CTA'])(
    'binds CHR-012 to the authoritative skill catalog (%s)',
    async (mode) => {
      const source = {
        baseStats: DECODER_SKILL_STATS,
        characterDraftId: CHARACTER_DRAFT_ID,
        classModifiersOrNull: null,
        commandId: null,
        draftRevision: 8,
        mandatoryClassSkillOrNull: null,
        raceModifiers: [],
        skillStageStats: DECODER_SKILL_STATS,
        symbiontModifiersExcluded: true,
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      };
      const h = await connectDecoderFixture(
        'CHR-012',
        source,
        mode === 'extra CTA' ? ['CHR-012::CTA::001', 'CHR-012::CTA::002'] : undefined,
      );
      if (mode === 'extra CTA') {
        expect(h.states.at(-1)?.kind).toBe('protocol-error');
        return;
      }
      expect(h.connection.requestFormAction('CHR-012::CTA::001')).toEqual({ ok: true });
      const request = decoderCommand(h.socket);
      expect(request.payload).toEqual({
        stage: 'SKILLS',
        sourceFormId: 'CHR-012',
        draftRevision: 8,
        characterDraftId: CHARACTER_DRAFT_ID,
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      });
      const revisions = { ...REVISIONS, stateRevision: 1, projectionRevision: 1 };
      const receipt = {
        commandId: request.commandId,
        receiptId: 'eligibility-receipt',
        revisions,
        result: {
          stage: 'SKILLS',
          sourceFormId: 'CHR-012',
          nextFormId: 'CHR-013',
          raceCode: 'FREE',
          classCodeOrNull: null,
          characterDraftId: CHARACTER_DRAFT_ID,
          checkpointOwnerId: CHARACTER_DRAFT_ID,
          checkpointId: WIZARD_CHECKPOINT_ID,
          checkpointRevision: 8,
          draftRevision: 9,
          branchCacheHash: DECODER_EMPTY_BRANCH_CACHE_HASH,
          branchUuid: 'eligibility-branch',
          skillStageStats:
            mode === 'foreign stats' ? { ...DECODER_SKILL_STATS, I: 2 } : DECODER_SKILL_STATS,
          eligibleSkillIds:
            mode === 'changed eligibility'
              ? DECODER_ELIGIBLE_SKILL_IDS.slice(1)
              : DECODER_ELIGIBLE_SKILL_IDS,
          mandatoryClassSkillOrNull: null,
          requiredSlotCount: 2,
          racialFreeSkills: [],
        },
      };
      if (mode === 'replay')
        reconnectDecoderFixture(h, 'CHR-013', DECODER_CHR_013_PROJECTION, revisions, receipt);
      else {
        h.socket.message(decoderTerminalText(receipt));
        if (mode === 'foreign stats') {
          expect(h.states.at(-1)?.kind).toBe('protocol-error');
          return;
        }
        h.socket.message(
          decoderSnapshotText(
            'CHR-013',
            DECODER_CHR_013_PROJECTION,
            { reason: 'COMMAND_DESTINATION', correlationId: request.commandId },
            revisions,
          ),
        );
      }
      if (mode === 'changed eligibility') expect(h.states.at(-1)?.kind).toBe('protocol-error');
      else
        expect(h.states.at(-1)).toMatchObject({
          kind: 'ready',
          snapshot: {
            formId: 'CHR-013',
            projection: { eligibleSkillIds: DECODER_ELIGIBLE_SKILL_IDS },
          },
        });
    },
  );
});

function decoderSelectionValidation(requiredSlotCount: number, usedSlotCount: number) {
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

function decoderChr015Projection(
  selectedSkills: readonly {
    readonly skillId: string;
    readonly slotCost: number;
    readonly targetBonus: number;
  }[] = [],
  commandId: string | null = null,
) {
  const options = new Map(DECODER_SKILL_OPTIONS.map((option) => [option.skillId, option]));
  const entries = selectedSkills.map((selected) => ({
    bonus: selected.targetBonus,
    skillId: selected.skillId,
    skillLabel: options.get(selected.skillId)?.skillLabel ?? 'forged',
    slotCost: selected.slotCost,
    source: 'SELECTED' as const,
  }));
  const usedSlotCount = entries.reduce((sum, entry) => sum + entry.slotCost, 0);
  return {
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId,
    draftRevision: 9,
    eligibleSkillIds: DECODER_ELIGIBLE_SKILL_IDS,
    mandatoryClassSkillOrNull: null,
    paidSlotUsage: { entries, usedSlotCount },
    racialFreeSkillIds: [],
    racialFreeSkills: [],
    requiredSlotCount: 2,
    selectedSkillIds: selectedSkills.map(({ skillId }) => skillId),
    selectedSkills,
    selectionCheckpoint: commandId === null ? 'NONE' : 'EXACT',
    selectionValidation: decoderSelectionValidation(2, usedSlotCount),
    skillOptions: DECODER_SKILL_OPTIONS,
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  } as const;
}

// Source-backed values from creation-symbiont-server.test.ts, symbiont-stage catalog,
// and advisor.test.ts. Opaque ids only correlate this internally signed protocol fixture.
const DECODER_EMPTY_BRANCH_CACHE_HASH =
  '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const DECODER_RANDOM_SEQUENCE_ID = 'free-auto-random-sequence';
const DECODER_ADVISOR_SEQUENCE_ID = 'free-advisor-random-sequence';
const DECODER_BRANCH_UUID = 'free-auto-selection-command-live-branch';
const DECODER_EEL_SPECIES = {
  bindingPolicy: 'EEL_ARM',
  kind: 'ORDINARY',
  linkedStatCodes: ['D', 'I'],
  slotCost: 1,
  speciesKey: 'EEL',
  speciesLabel: 'Угорь',
  statModifiers: { kind: 'NO_STAT_MODIFIERS' },
} as const;
const DECODER_EEL_ORIGIN = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 15 },
  rollReceiptId: 'free-auto-selection-command-live-receipt-1',
  rollRequestId: 'free-auto-selection-command-live-roll-request-1',
} as const;
const DECODER_EEL_BINDING_RIGHT = {
  acceptedIndex: 0,
  binding: { kind: 'EEL_ARM', side: 'RIGHT' },
  speciesKey: 'EEL',
} as const;
const DECODER_EEL_BINDING_LEFT = {
  acceptedIndex: 0,
  binding: { kind: 'EEL_ARM', side: 'LEFT' },
  speciesKey: 'EEL',
} as const;
const DECODER_MONSTER_ORIGIN = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 20 },
  rollReceiptId: 'united-monster-selection-live-receipt-1',
  rollRequestId: 'united-monster-selection-live-roll-request-1',
} as const;
const DECODER_MONSTER_CONFIRM = {
  kind: 'CRITICAL_CONFIRMATION',
  mechanical: { dieSides: 20, rawFace: 14 },
  originRollRequestId: DECODER_MONSTER_ORIGIN.rollRequestId,
  rollReceiptId: 'united-monster-selection-live-receipt-2',
  rollRequestId: 'united-monster-selection-live-roll-request-2',
  selectedMonsterSpeciesKeyOrNull: 'CHIMERA',
} as const;
const DECODER_CHIMERA_BINDING = {
  acceptedIndex: 0,
  binding: { kind: 'NONE' },
  speciesKey: 'CHIMERA',
} as const;
const DECODER_ADVISOR_ORIGIN = {
  kind: 'SPECIES_ORIGIN',
  mechanical: { dieSides: 20, rawFace: 9 },
  rollReceiptId: 'free-advisor-origin-receipt',
  rollRequestId: 'free-advisor-origin-request',
} as const;
const DECODER_ADVISOR_I_ROLL = {
  advisorAcceptedIndex: 0,
  kind: 'ADVISOR_I',
  mechanical: { dieSides: 20, rawFace: 4 },
  rollReceiptId: 'free-advisor-i-receipt',
  rollRequestId: 'free-advisor-i-request',
} as const;
const DECODER_ADVISOR_W_ROLL = {
  advisorAcceptedIndex: 0,
  kind: 'ADVISOR_W',
  mechanical: { dieSides: 20, rawFace: 2 },
  rollReceiptId: 'free-advisor-w-receipt',
  rollRequestId: 'free-advisor-w-request',
} as const;
const DECODER_ADVISOR_BINDING = {
  acceptedIndex: 0,
  binding: { kind: 'NONE' },
  speciesKey: 'ADVISER',
} as const;
const DECODER_ACROBATICS_OPTION = {
  bonusDomainScope: 'Лазание, прыжки, кувырки, сложные маршруты, паркур',
  levelOptions: [
    { slotCost: 1, targetBonus: 1 },
    { slotCost: 2, targetBonus: 2 },
    { slotCost: 3, targetBonus: 3 },
    { slotCost: 4, targetBonus: 4 },
    { slotCost: 5, targetBonus: 5 },
  ],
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
} as const;

function decoderChr017Projection(): JsonObject {
  return {
    characterDraftId: CHARACTER_DRAFT_ID,
    draftRevision: 9,
    eligibleSymbiontSpecies: [DECODER_EEL_SPECIES],
    manualCompositionDraft: [],
    pureNoSymbiontRoute: false,
    raceChoice: 'FREE',
    selectedSpeciesOrNull: null,
    slotCapacity: 1,
    symbiontAcquisitionModeOrNull: 'RANDOM',
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

interface DecoderChr020Options {
  readonly advisorBranch?: boolean;
  readonly commandId?: string | null;
  readonly diceInputModeSnapshot?: 'AUTO' | 'MANUAL';
  readonly draftRevision?: number;
  readonly drawnSpeciesAndBindings?: readonly JsonObject[];
  readonly pendingRollRequestIdOrNull?: string | null;
  readonly physicalRolls?: readonly JsonObject[];
  readonly raceChoice?: 'FREE' | 'UNITED';
  readonly randomSequenceId?: string;
  readonly randomStatus?: 'NOT_STARTED' | 'PENDING' | 'BINDING' | 'COMMITTED';
}

function decoderChr020Projection(options: DecoderChr020Options = {}): JsonObject {
  const randomStatus = options.randomStatus ?? 'NOT_STARTED';
  return {
    advisorBranch: options.advisorBranch ?? false,
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: options.commandId ?? null,
    diceInputModeSnapshot: options.diceInputModeSnapshot ?? 'AUTO',
    draftRevision: options.draftRevision ?? 9,
    drawnSpeciesAndBindings:
      options.drawnSpeciesAndBindings ??
      (randomStatus === 'BINDING' ? [DECODER_EEL_BINDING_RIGHT] : []),
    duplicateRerollReceipts: [],
    pendingRollRequestIdOrNull:
      options.pendingRollRequestIdOrNull === undefined
        ? randomStatus === 'PENDING'
          ? 'pending-roll-request'
          : null
        : options.pendingRollRequestIdOrNull,
    raceChoice: options.raceChoice ?? 'FREE',
    randomSequenceId: options.randomSequenceId ?? DECODER_RANDOM_SEQUENCE_ID,
    randomStatus,
    seedOrManualFaces: {
      entries: options.physicalRolls ?? (randomStatus === 'BINDING' ? [DECODER_EEL_ORIGIN] : []),
      kind: 'D20_RESULTS',
    },
    symbiontAcquisitionMode: 'RANDOM',
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

function decoderChr041Projection(
  selectedSkills: readonly {
    readonly skillId: string;
    readonly slotCost: number;
    readonly targetBonus: number;
  }[] = [],
): JsonObject {
  const usedSlotCount = selectedSkills.reduce((sum, selected) => sum + selected.slotCost, 0);
  return {
    acknowledged: false,
    advisorCard: {
      advisorIPlus8: 12,
      advisorWPlus8: 10,
      effectsActive: true,
      speciesKey: 'ADVISER',
    },
    advisorIPlus8OrNull: 12,
    advisorInstanceDraftId: 'free-advisor-instance',
    advisorSlotsAndSkills: {
      requiredSlotCount: 5,
      selectedSkills,
      selectionValidation: decoderSelectionValidation(5, usedSlotCount),
      skillOptions: [DECODER_ACROBATICS_OPTION],
    },
    advisorWPlus8OrNull: 10,
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId: null,
    draftRevision: 9,
    iwRollReceiptIds: ['free-advisor-i-receipt', 'free-advisor-w-receipt'],
    iwRollRequestIds: ['free-advisor-i-request', 'free-advisor-w-request'],
    randomSequenceId: DECODER_ADVISOR_SEQUENCE_ID,
    trogrSuppressionState: { kind: 'NOT_SUPPRESSED' },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

const DECODER_THIEVERY_OPTION = {
  bonusDomainScope: 'Кражи, замки, обыск, городская маскировка; разрешение исключено',
  levelOptions: [{ slotCost: 1, targetBonus: 1 }],
  missingSkillPenalty: { kind: 'NO_MISSING_SKILL_PENALTY' },
  requirements: [],
  skillId: 'THIEVERY',
  skillLabel: 'Вор',
} as const;

function decoderManualFloorProjection(
  options: {
    readonly acknowledged?: boolean;
    readonly commandId?: string | null;
    readonly committed?: boolean;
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
  const base = mutableProjection(decoderChr041Projection(selectedSkills));
  delete base['randomSequenceId'];
  const advisorCard = base['advisorCard'] as JsonObject;
  const slots = base['advisorSlotsAndSkills'] as JsonObject;
  return {
    ...base,
    acknowledged,
    advisorCard: {
      ...advisorCard,
      advisorIPlus8: suppressed ? 16 : 12,
      advisorWPlus8: suppressed ? 16 : 10,
      effectsActive: !suppressed,
    },
    advisorIPlus8OrNull: suppressed ? 16 : 12,
    advisorSlotsAndSkills: {
      ...slots,
      requiredSlotCount,
      selectedSkills,
      selectionValidation: decoderSelectionValidation(requiredSlotCount, usedSlotCount),
      skillOptions: suppressed
        ? [
            {
              ...DECODER_ACROBATICS_OPTION,
              levelOptions: [
                ...DECODER_ACROBATICS_OPTION.levelOptions,
                { slotCost: 7, targetBonus: 6 },
              ],
            },
            DECODER_THIEVERY_OPTION,
          ]
        : [DECODER_ACROBATICS_OPTION],
    },
    advisorWPlus8OrNull: suppressed ? 16 : 10,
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

function decoderManualFloorReceipt(command: DecoderWorkflowCommand): CommandReceipt {
  const payload = command.payload as JsonObject;
  const characterDraftId = payload['characterDraftId'];
  const wizardCheckpointId = payload['wizardCheckpointId'];
  const advisorInstanceDraftId = payload['advisorInstanceDraftId'];
  const compositionDraftRevision = payload['compositionDraftRevision'];
  const draftRevision = payload['draftRevision'];
  const pendingRollRequestId = payload['pendingRollRequestId'];
  if (
    typeof characterDraftId !== 'string' ||
    typeof wizardCheckpointId !== 'string' ||
    typeof advisorInstanceDraftId !== 'string' ||
    typeof compositionDraftRevision !== 'number' ||
    typeof draftRevision !== 'number' ||
    typeof pendingRollRequestId !== 'string' ||
    payload['manualFaceOrNull'] !== 2
  ) {
    throw new Error('invalid MANUAL intelligence floor command fixture');
  }
  return {
    commandId: command.commandId,
    receiptId: 'manual-floor-b-receipt',
    result: {
      advisorInstanceDraftId,
      branchCacheHash: DECODER_EMPTY_BRANCH_CACHE_HASH,
      branchUuid: DECODER_BRANCH_UUID,
      characterDraftId,
      checkpointId: wizardCheckpointId,
      checkpointOwnerId: characterDraftId,
      checkpointRevision: 1,
      compositionDraftRevision,
      draftRevision: draftRevision + 1,
      minimumI: 2,
      nextFormId: 'CHR-041',
      physicalRoll: {
        kind: 'TROGR_SUPPRESSION_B',
        mechanical: { dieSides: 20, rawFace: 2 },
        rollReceiptId: 'manual-floor-b-receipt',
        rollRequestId: pendingRollRequestId,
      },
      rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
      sourceFormId: 'CHR-041',
      stage: 'SYMBIONTS',
      suppressionB: 1,
      teacherAbsorbed: false,
      variant: 'TROGR_SUPPRESSION_B',
    },
    revisions: {
      actorVisibilityRevision: command.expectedRevisions.actorVisibilityRevision,
      projectionRevision: command.expectedRevisions.projectionRevision + 1,
      stateRevision: command.expectedRevisions.stateRevision + 1,
    },
  };
}

function decoderChr019Projection(
  species: 'EEL' | 'ADVISER' = 'EEL',
  commandId = 'free-auto-eel-binding-command',
): JsonObject {
  const advisor = species === 'ADVISER';
  return {
    bindings: [
      advisor
        ? { acceptedIndex: 0, binding: { kind: 'NONE' }, speciesKey: 'ADVISER' }
        : DECODER_EEL_BINDING_LEFT,
    ],
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId,
    compositionValidation: 'VALID',
    draftRevision: 10,
    duplicatePolicy: { kind: 'REROLL_WITH_SEPARATE_RECEIPTS', receipts: [] },
    interactionGraph: { kind: 'NO_INTERACTIONS' },
    irreversibleBoundaryStatus: 'CROSSED',
    raceChoice: 'FREE',
    randomReceiptIds: advisor ? [] : [DECODER_EEL_ORIGIN.rollReceiptId],
    slotUsageAndCapacity: { capacity: 1, used: 1 },
    speciesKeys: [species],
    suppressionDestructionAbsorptionPreview: { kind: 'NONE' },
    symbiontInstancesDraft: [
      {
        absorbedSpeciesKeys: [],
        acceptedIndex: 0,
        currentOe: advisor ? 20 : 60,
        slotCost: 1,
        speciesKey: species,
        speciesLabel: advisor ? 'Советник' : 'Угорь',
        status: 'ACTIVE',
      },
    ],
    symbiontModifierBreakdown: {
      bySpecies: [
        {
          acceptedIndex: 0,
          effect: { kind: 'NO_STAT_MODIFIERS' },
          speciesKey: species,
          speciesLabel: advisor ? 'Советник' : 'Угорь',
          status: 'ACTIVE',
        },
      ],
      total: { kind: 'NO_STAT_MODIFIERS' },
    },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

function decoderChimeraChr019Projection(
  commandId = 'united-monster-binding-command',
  draftRevision = 12,
): JsonObject {
  const effect = {
    entries: [
      { delta: 5, statCode: 'S', statLabel: 'Сила' },
      { delta: 10, statCode: 'M', statLabel: 'Метаболизм' },
    ],
    kind: 'ADDITIVE_STAT_MODIFIERS',
  } as const;
  return {
    bindings: [DECODER_CHIMERA_BINDING],
    characterDraftId: CHARACTER_DRAFT_ID,
    commandId,
    compositionValidation: 'VALID',
    draftRevision,
    duplicatePolicy: { kind: 'REROLL_WITH_SEPARATE_RECEIPTS', receipts: [] },
    interactionGraph: { kind: 'NO_INTERACTIONS' },
    irreversibleBoundaryStatus: 'CROSSED',
    raceChoice: 'UNITED',
    randomReceiptIds: [DECODER_MONSTER_ORIGIN.rollReceiptId, DECODER_MONSTER_CONFIRM.rollReceiptId],
    slotUsageAndCapacity: { capacity: 4, used: 4 },
    speciesKeys: ['CHIMERA'],
    suppressionDestructionAbsorptionPreview: { kind: 'NONE' },
    symbiontInstancesDraft: [
      {
        absorbedSpeciesKeys: [],
        acceptedIndex: 0,
        currentOe: 400,
        slotCost: 4,
        speciesKey: 'CHIMERA',
        speciesLabel: 'Химера',
        status: 'ACTIVE',
      },
    ],
    symbiontModifierBreakdown: {
      bySpecies: [
        {
          acceptedIndex: 0,
          effect,
          speciesKey: 'CHIMERA',
          speciesLabel: 'Химера',
          status: 'ACTIVE',
        },
      ],
      total: effect,
    },
    wizardCheckpointId: WIZARD_CHECKPOINT_ID,
  };
}

function decoderSymbiontReceipt(
  command: DecoderWorkflowCommand,
  receiptId: string,
  result: JsonObject,
): CommandReceipt {
  const payload = command.payload as JsonObject;
  const characterDraftId = payload['characterDraftId'];
  const wizardCheckpointId = payload['wizardCheckpointId'];
  const randomSequenceId = payload['randomSequenceId'];
  const draftRevision = payload['draftRevision'];
  if (
    typeof characterDraftId !== 'string' ||
    typeof wizardCheckpointId !== 'string' ||
    typeof randomSequenceId !== 'string' ||
    typeof draftRevision !== 'number'
  ) {
    throw new Error('invalid symbiont command fixture');
  }
  return {
    commandId: command.commandId,
    receiptId,
    result: {
      branchCacheHash: DECODER_EMPTY_BRANCH_CACHE_HASH,
      branchUuid: DECODER_BRANCH_UUID,
      characterDraftId,
      checkpointId: wizardCheckpointId,
      checkpointOwnerId: characterDraftId,
      checkpointRevision: 1,
      draftRevision: draftRevision + 1,
      randomSequenceId,
      stage: 'SYMBIONTS',
      ...result,
    },
    revisions: {
      actorVisibilityRevision: command.expectedRevisions.actorVisibilityRevision,
      projectionRevision: command.expectedRevisions.projectionRevision + 1,
      stateRevision: command.expectedRevisions.stateRevision + 1,
    },
  };
}

type DecoderFormId =
  | 'APP-004'
  | 'APP-009'
  | 'APP-010'
  | 'CHR-026'
  | 'CHR-001'
  | 'CHR-002'
  | 'CHR-010'
  | 'CHR-012'
  | 'CHR-013'
  | 'CHR-015'
  | 'CHR-016'
  | 'CHR-017'
  | 'CHR-019'
  | 'CHR-020'
  | 'CHR-041';
type DecoderActionKeys = ProjectionSnapshotV2Message['presentation']['base']['availableActionKeys'];

function defaultDecoderActions(formId: DecoderFormId, projection: JsonObject): DecoderActionKeys {
  switch (formId) {
    case 'APP-004':
      return ['APP-004::CTA::001', 'APP-004::CTA::008'];
    case 'APP-009':
      return ['APP-009::CTA::003', 'APP-009::CTA::002'];
    case 'APP-010':
      return ['APP-010::CTA::004', 'APP-010::CTA::005', 'APP-010::CTA::002'];
    case 'CHR-026':
      return ['CHR-026::CTA::001', 'CHR-026::CTA::002'];
    case 'CHR-001':
      return ['CHR-001::CTA::001'];
    case 'CHR-010':
      return ['CHR-010::CTA::004', 'CHR-010::CTA::005', 'CHR-010::CTA::006'];
    case 'CHR-016':
      return ['CHR-016::CTA::003', 'CHR-016::CTA::004'];
    case 'CHR-013':
      return ['CHR-013::CTA::001', 'CHR-013::CTA::002'];
    case 'CHR-012':
      return ['CHR-012::CTA::001'];
    case 'CHR-015':
      return projection['selectionCheckpoint'] === 'EXACT'
        ? []
        : projection['selectionCheckpoint'] === 'PARTIAL'
          ? ['CHR-015::CTA::003', 'CHR-015::CTA::002']
          : ['CHR-015::CTA::003'];
    case 'CHR-002':
      return ['CHR-002::CTA::003', 'CHR-002::CTA::004', 'CHR-002::CTA::005'];
    case 'CHR-017':
      return projection['symbiontAcquisitionModeOrNull'] === 'RANDOM' ? ['CHR-017::CTA::003'] : [];
    case 'CHR-019':
      return [];
    case 'CHR-020': {
      if (projection['randomStatus'] === 'COMMITTED') return [];
      const actions: string[] = ['CHR-020::CTA::002'];
      const drawn = projection['drawnSpeciesAndBindings'];
      if (
        Array.isArray(drawn) &&
        (drawn as readonly JsonValue[]).some((entry) => {
          if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
          const speciesKey = (entry as JsonObject)['speciesKey'];
          return speciesKey === 'OWL' || speciesKey === 'EEL';
        })
      ) {
        actions.push('CHR-020::CTA::003');
      }
      return actions as DecoderActionKeys;
    }
    case 'CHR-041':
      return projection['acknowledged'] === true ? [] : ['CHR-041::CTA::001', 'CHR-041::CTA::002'];
  }
}

function projectionBase(
  formId: DecoderFormId,
  projection: JsonObject,
  availableActionKeys?: DecoderActionKeys,
): ProjectionSnapshotV2Message['presentation']['base'] {
  if (formId.startsWith('APP-'))
    return {
      availableActionKeys: availableActionKeys ?? defaultDecoderActions(formId, projection),
      formId,
      formType: 'screen',
      roleFilteredPayload: projection,
      routeBindings: [],
      routeTemplate: formId === 'APP-004' ? '/player/characters' : `/local/${formId.toLowerCase()}`,
    };
  return {
    availableActionKeys: availableActionKeys ?? defaultDecoderActions(formId, projection),
    formId,
    formType: 'screen',
    roleFilteredPayload: projection,
    routeBindings: [
      {
        parameterIndex: 0,
        source: formId === 'CHR-001' ? 'executor-allocated' : 'inherited',
        value: CHARACTER_DRAFT_ID,
      },
    ],
    routeTemplate: `/player/characters/:localCharacterId/create/${formId.toLowerCase()}`,
  };
}

function decoderSnapshotText(
  formId: DecoderFormId,
  projection: JsonObject,
  assignment: ProjectionSnapshotV2Message['presentation']['assignment'],
  revisions: ProjectionSnapshotV2Message['revisions'],
  availableActionKeys?: DecoderActionKeys,
): string {
  return checkedHostTextV2({
    messageType: 'projection.snapshot',
    presentation: {
      assignment,
      base: projectionBase(formId, projection, availableActionKeys),
      layers: [],
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions,
  });
}

interface DecoderHarness {
  readonly advisorDrafts: readonly (AdvisorSkillSelectionDraft | null)[];
  readonly connection: ProjectionConnection;
  readonly randomDrafts: readonly (RandomSymbiontDraft | null)[];
  readonly skillDrafts: readonly (CharacterSkillSelectionDraft | null)[];
  readonly socket: DecoderFakeWebSocket;
  readonly states: readonly WebClientState[];
}

async function connectDecoderFixture(
  formId: DecoderFormId,
  projection: JsonObject,
  availableActionKeys?: DecoderActionKeys,
  postSave?: {
    revisions?: ProjectionSnapshotV2Message['revisions'];
    onDownload?: Parameters<typeof connectProjection>[12];
  },
): Promise<DecoderHarness> {
  vi.stubGlobal('crypto', {
    getRandomValues: (values: Uint32Array) => {
      values.set([1, 2, 3, 4]);
      return values;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ deviceId: '123e4567-e89b-42d3-a456-426614174000' }), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        }),
      ),
    ),
  );
  vi.stubGlobal('WebSocket', DecoderFakeWebSocket);
  const states: WebClientState[] = [];
  const skillDrafts: (CharacterSkillSelectionDraft | null)[] = [];
  const randomDrafts: (RandomSymbiontDraft | null)[] = [];
  const advisorDrafts: (AdvisorSkillSelectionDraft | null)[] = [];
  const connection = connectProjection(
    (state) => states.push(state),
    undefined,
    undefined,
    undefined,
    undefined,
    (draft) => skillDrafts.push(draft),
    (draft) => randomDrafts.push(draft),
    (draft) => advisorDrafts.push(draft),
    undefined,
    undefined,
    undefined,
    undefined,
    postSave?.onDownload,
  );
  decoderConnections.push(connection);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const socket = DecoderFakeWebSocket.instances.at(-1);
  if (socket === undefined) throw new Error('decoder test socket was not created');
  socket.open();
  const reconnectText = socket.sent[0];
  if (reconnectText === undefined) throw new Error('decoder test reconnect was not sent');
  const reconnect = decodeClientMessageV2(reconnectText, WEB_PROTOCOL_VOCABULARY);
  if (!reconnect.ok || reconnect.value.messageType !== 'session.reconnect') {
    throw new Error('decoder test reconnect did not decode');
  }
  const capabilities: SessionReconnectCapabilitiesV2Message = {
    executableWorkflowCommandIds: [
      'UI-CMD-CHAR-WIZARD-CHECKPOINT',
      'UI-CMD-CHAR-CREATION-SET-DECIDE',
      'UI-CMD-CHAR-CREATION-ROLL-COMMIT',
      ...(postSave === undefined
        ? []
        : ([
            'UI-CMD-LOCAL-CHECKPOINT-RESTORE',
            'UI-CMD-CHAR-LOCAL-METADATA-PATCH',
            'UI-CMD-CHAR-VARIANT-CREATE',
            'UI-CMD-CHAR-EXPORT',
          ] as const)),
    ],
    messageType: 'session.reconnect.capabilities',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    reconnectRequestId: reconnect.value.reconnectRequestId,
    revisions: postSave?.revisions ?? REVISIONS,
  };
  const snapshot: ProjectionSnapshotV2Message = {
    messageType: 'projection.snapshot',
    presentation: {
      assignment: { correlationId: reconnect.value.reconnectRequestId, reason: 'RECONNECT' },
      base: projectionBase(formId, projection, availableActionKeys),
      layers: [],
    },
    projectionRole: 'player',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    revisions: postSave?.revisions ?? REVISIONS,
  };
  socket.message(checkedHostTextV2(capabilities));
  socket.message(checkedHostTextV2(snapshot));
  return { advisorDrafts, connection, randomDrafts, skillDrafts, socket, states };
}

async function decodeProjectionFixture(
  formId: DecoderFormId,
  projection: JsonObject,
  availableActionKeys?: DecoderActionKeys,
): Promise<WebClientState> {
  const { states } = await connectDecoderFixture(formId, projection, availableActionKeys);
  const finalState = states.at(-1);
  if (finalState === undefined) throw new Error('decoder test emitted no state');
  return finalState;
}

function reconnectDecoderFixture(
  harness: DecoderHarness,
  formId: DecoderFormId,
  projection: JsonObject,
  revisions: ProjectionSnapshotV2Message['revisions'],
  receipt?: CommandReceipt,
  availableActionKeys?: DecoderActionKeys,
): DecoderFakeWebSocket {
  harness.socket.serverClose(1006, 'decoder reconnect');
  expect(harness.connection.reconnect()).toEqual({ ok: true });
  const resumed = DecoderFakeWebSocket.instances.at(-1);
  if (resumed === undefined) throw new Error('missing resumed decoder socket');
  resumed.open();
  const reconnectText = resumed.sent[0];
  if (reconnectText === undefined) throw new Error('missing decoder reconnect');
  const reconnect = decodeClientMessageV2(reconnectText, WEB_PROTOCOL_VOCABULARY);
  if (!reconnect.ok || reconnect.value.messageType !== 'session.reconnect') {
    throw new Error('invalid decoder reconnect');
  }
  expect(reconnect.value.unacknowledgedCommandIds).toEqual(
    receipt === undefined ? [] : [receipt.commandId],
  );
  if (receipt !== undefined) resumed.message(decoderTerminalText(receipt, true));
  const capabilities: SessionReconnectCapabilitiesV2Message = {
    executableWorkflowCommandIds: [
      'UI-CMD-CHAR-WIZARD-CHECKPOINT',
      'UI-CMD-CHAR-CREATION-SET-DECIDE',
      'UI-CMD-CHAR-CREATION-ROLL-COMMIT',
    ],
    messageType: 'session.reconnect.capabilities',
    protocolVersion: WIRE_PROTOCOL_V2_VERSION,
    reconnectRequestId: reconnect.value.reconnectRequestId,
    revisions,
  };
  resumed.message(checkedHostTextV2(capabilities));
  resumed.message(
    decoderSnapshotText(
      formId,
      projection,
      { correlationId: reconnect.value.reconnectRequestId, reason: 'RECONNECT' },
      revisions,
      availableActionKeys,
    ),
  );
  return resumed;
}

function mutableProjection(source: JsonObject): Record<string, unknown> {
  return structuredClone(source);
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`fixture ${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function arrayValue(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`fixture ${label} is not an array`);
  return value;
}

type ConsequenceFormId = 'CHR-002' | 'CHR-010' | 'CHR-016';

function validProjection(formId: ConsequenceFormId): JsonObject {
  switch (formId) {
    case 'CHR-010':
      return CHR_010_PROJECTION;
    case 'CHR-016':
      return CHR_016_PROJECTION;
    case 'CHR-002':
      return CHR_002_PROJECTION;
  }
}

function optionAt(projection: Record<string, unknown>, key: string, index: number) {
  return objectValue(arrayValue(projection[key], key)[index], `${key}[${String(index)}]`);
}

function racePreviewAt(projection: Record<string, unknown>, index: number) {
  return objectValue(
    optionAt(projection, 'raceConsequenceOptions', index)['raceConsequencesPreview'],
    `raceConsequenceOptions[${String(index)}].raceConsequencesPreview`,
  );
}

function nestedModeAt(projection: Record<string, unknown>, raceIndex: number, modeIndex: number) {
  const conditional = objectValue(
    racePreviewAt(projection, raceIndex)['raceStatModifiersByAcquisitionMode'],
    'raceStatModifiersByAcquisitionMode',
  );
  return objectValue(
    arrayValue(conditional['alternatives'], 'alternatives')[modeIndex],
    `alternatives[${String(modeIndex)}]`,
  );
}

describe('signed identity correction', () => {
  it('permits exactly the source final-save operation and the bound CHR-040 destination', () => {
    const transition = {
      from: 'CHR-025',
      to: 'CHR-040',
      kind: 'operation-command',
      trigger: 'Сохранить финального персонажа',
    } as const;
    expect(
      encodeClientMessage(
        {
          messageType: 'command.request',
          protocolVersion: 1,
          commandId: 'final-save',
          commandKind: 'operation-command',
          role: 'player',
          expectedRevisions: REVISIONS,
          transition,
          payload: { stage: 'FINALIZATION', variant: 'FINAL_SAVE' },
        },
        WEB_PROTOCOL_VOCABULARY,
      ),
    ).toMatchObject({ ok: true });
    expect(
      WEB_PROTOCOL_VOCABULARY.isHostTransition({ ...transition, trigger: 'Другой переход' }),
    ).toBe(false);
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm(
        'CHR-040',
        'screen',
        '/player/characters/:localCharacterId/create/chr-040',
        [{ parameterIndex: 0, source: 'inherited', value: CHARACTER_DRAFT_ID }],
      ),
    ).toBe(true);
    expect(WEB_PROTOCOL_VOCABULARY.isHostTransition({ ...transition, to: 'CHR-025' })).toBe(false);
    expect(WEB_PROTOCOL_VOCABULARY.isHostTransition({ ...transition, from: 'CHR-032' })).toBe(
      false,
    );
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm(
        'CHR-040',
        'screen',
        '/player/characters/:localCharacterId/create/chr-040',
        [],
      ),
    ).toBe(false);
  });
  it('accepts the allocated route and sends the nested identity with the current correction head', async () => {
    const identity = {
      name: 'Ирина',
      age: 30,
      sex: 'FEMALE',
      massKg: 65,
      description: null,
      artAssetKeyOrLocalFile: null,
    };
    const projection: JsonObject = {
      characterDraftId: CHARACTER_DRAFT_ID,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      draftRevision: 8,
      commandId: 'summary-command',
      summaryReceiptIdOrNull: 'summary-receipt',
      correctionHeadHash: 'a'.repeat(64),
      branchCacheDigest: 'b'.repeat(64),
      finalSaveStatus: 'NOT_COMMITTED',
      correctionContext: {
        originFormId: 'CHR-025',
        returnFormId: 'CHR-025',
        sourceFormId: 'CHR-001',
        summaryReceiptId: 'summary-receipt',
        correctionHeadHash: 'a'.repeat(64),
      },
      identity,
      raceChoice: 'PURE',
      pureClassOrNull: 'SEEKER',
      lockedAcquisitionModeOrNull: null,
      creationMode: null,
      raceOptions: [
        { raceCode: 'PURE', label: 'Чистый' },
        { raceCode: 'UNITED', label: 'Единый' },
        { raceCode: 'FREE', label: 'Вольный' },
      ],
      raceConsequenceOptions: RACE_CONSEQUENCE_OPTIONS,
      classOptions: [
        {
          classCode: 'SEEKER',
          label: 'Искатель',
          bonus: 5,
          unitedDelta: -15,
          stats: { S: 2, D: 2, Z: 5, I: 7 },
        },
        {
          classCode: 'STALKER',
          label: 'Сталкер',
          bonus: 4,
          unitedDelta: -10,
          stats: { S: 2, D: 5, M: 5, Z: 5 },
        },
        {
          classCode: 'SOLDIER',
          label: 'Солдат',
          bonus: 3,
          unitedDelta: -20,
          stats: { S: 5, D: 2, M: 5, Z: 5 },
        },
      ].map(({ classCode, label, bonus, unitedDelta, stats }) => ({
        classCode,
        label,
        classConsequences: {
          statModifiers: Object.entries(stats).map(([statCode, delta]) => ({ statCode, delta })),
        },
        mandatoryClassSkill: {
          skillId: `PURE_${classCode}`,
          skillLabel: `${label} Последнего Рассвета`,
          bonus,
          slotCost: 1,
        },
        contextModifiers: [
          { statCode: 'C', delta: 5, socialTargetRace: 'PURE' },
          { statCode: 'C', delta: unitedDelta, socialTargetRace: 'UNITED' },
        ],
      })),
      baseStats: { S: 10, D: 10, M: 10, Z: 10, I: 10, W: 10, C: 10 },
      skillStageStatsOrNull: null,
      requiredSkillSlots: 0,
      grantedSkillSlots: 0,
      skillOptions: [],
      selectedSkills: [],
      eligibleSymbiontSpecies: [],
      acceptedSpecies: [],
      selectedBindings: [],
      slotCapacity: 0,
      lockedBindingSpecies: [],
      diceInputModeSnapshot: 'MANUAL',
      pendingRollRequestIds: [],
      nextRandomKindOrNull: null,
      monsterChoiceRequired: false,
      monsterChoiceEditable: false,
      monsterOptions: [],
      physicalRolls: [],
      advisorOrNull: null,
      compositionHashOrNull: null,
      interactionsConfirmed: true,
      compositionConsequencesOrNull: null,
      interactions: [],
      nextFormId: 'CHR-025',
    };
    const harness = await connectDecoderFixture('CHR-001', projection);
    expect(harness.states.at(-1)).toMatchObject({ kind: 'ready' });
    const changedIdentity = {
      ...identity,
      massKg: 70,
      artAssetKeyOrLocalFile: { kind: 'asset-key', assetKey: 'symbiosis_placeholder_free_female' },
    };
    expect(
      harness.connection.submitCreationCorrection('CORRECTION_IDENTITY', {
        identity: changedIdentity,
      }),
    ).toEqual({ ok: true });
    expect(decoderCommand(harness.socket)).toMatchObject({
      workflowCommandId: 'UI-CMD-CHAR-WIZARD-CHECKPOINT',
      payload: {
        stage: 'FINALIZATION',
        variant: 'CORRECTION_IDENTITY',
        sourceFormId: 'CHR-001',
        characterDraftId: CHARACTER_DRAFT_ID,
        wizardCheckpointId: WIZARD_CHECKPOINT_ID,
        draftRevision: 8,
        summaryReceiptId: 'summary-receipt',
        correctionHeadHash: 'a'.repeat(64),
        identity: changedIdentity,
      },
    });
  });
});

describe('decision consequence projection decoder', () => {
  it.each([
    ['CHR-010', 'raceConsequenceOptions'],
    ['CHR-016', 'modeConsequenceOptions'],
    ['CHR-002', 'methodConsequenceOptions'],
  ] as const)('rejects %s when %s is missing', async (formId, key) => {
    const projection = mutableProjection(validProjection(formId));
    delete projection[key];
    const state = await decodeProjectionFixture(formId, projection as JsonObject);
    expect(state).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        code: 'UNRECOGNIZED',
        path: `$.presentation.base.roleFilteredPayload.${key}`,
      },
    });
  });

  it.each([
    ['CHR-010', 'raceConsequenceOptions', 'raceChoice'],
    ['CHR-016', 'modeConsequenceOptions', 'symbiontAcquisitionMode'],
    ['CHR-002', 'methodConsequenceOptions', 'statMethod'],
  ] as const)('rejects non-canonical %s option order', async (formId, key, discriminator) => {
    const projection = mutableProjection(validProjection(formId));
    arrayValue(projection[key], key).reverse();
    const state = await decodeProjectionFixture(formId, projection as JsonObject);
    expect(state).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        code: 'UNRECOGNIZED',
        path: `$.presentation.base.roleFilteredPayload.${key}[0].${discriminator}`,
      },
    });
  });

  it.each(['ruleId', 'modifierId', 'sourceType', 'questionId'] as const)(
    'rejects private %s provenance nested in a player option',
    async (key) => {
      const projection = mutableProjection(CHR_010_PROJECTION);
      racePreviewAt(projection, 0)[key] = ['private', key].join('-');
      const state = await decodeProjectionFixture('CHR-010', projection as JsonObject);
      expect(state).toMatchObject({
        kind: 'protocol-error',
        refusal: {
          code: 'UNRECOGNIZED',
          path: `$.presentation.base.roleFilteredPayload.raceConsequenceOptions[0].raceConsequencesPreview.${key}`,
        },
      });
    },
  );

  it('requires the exact race-owned granted-skills variant', async () => {
    const missing = mutableProjection(CHR_010_PROJECTION);
    delete racePreviewAt(missing, 0)['grantedSkills'];
    expect(await decodeProjectionFixture('CHR-010', missing as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.raceConsequenceOptions[0].raceConsequencesPreview.grantedSkills',
      },
    });

    const unitedWithoutGrant = mutableProjection(CHR_010_PROJECTION);
    racePreviewAt(unitedWithoutGrant, 0)['grantedSkills'] = structuredClone(NO_GRANTED_SKILLS);
    expect(
      await decodeProjectionFixture('CHR-010', unitedWithoutGrant as JsonObject),
    ).toMatchObject({
      kind: 'protocol-error',
    });

    const freeWithGrant = mutableProjection(CHR_010_PROJECTION);
    racePreviewAt(freeWithGrant, 1)['grantedSkills'] = structuredClone(UNITED_GRANTED_SKILLS);
    expect(await decodeProjectionFixture('CHR-010', freeWithGrant as JsonObject)).toMatchObject({
      kind: 'protocol-error',
    });

    const pureWithGrant = mutableProjection(CHR_010_PROJECTION);
    racePreviewAt(pureWithGrant, 2)['grantedSkills'] = structuredClone(UNITED_GRANTED_SKILLS);
    expect(await decodeProjectionFixture('CHR-010', pureWithGrant as JsonObject)).toMatchObject({
      kind: 'protocol-error',
    });

    const sourceOwnedPublicIdentity = mutableProjection(CHR_010_PROJECTION);
    const granted = objectValue(
      racePreviewAt(sourceOwnedPublicIdentity, 0)['grantedSkills'],
      'UNITED grantedSkills',
    );
    objectValue(
      arrayValue(granted['entries'], 'UNITED grantedSkills entries')[0],
      'UNITED grantedSkills entry',
    )['skillId'] = 'SOURCE_OWNED_PUBLIC_SKILL';
    expect(
      await decodeProjectionFixture('CHR-010', sourceOwnedPublicIdentity as JsonObject),
    ).toMatchObject({ kind: 'ready' });
  });

  it('rejects malformed or private UNITED granted-skill entries', async () => {
    const multiple = mutableProjection(CHR_010_PROJECTION);
    const multipleGranted = objectValue(
      racePreviewAt(multiple, 0)['grantedSkills'],
      'UNITED grantedSkills',
    );
    multipleGranted['entries'] = [
      ...arrayValue(multipleGranted['entries'], 'UNITED grantedSkills entries'),
      { skillId: 'FOLLOWING_PAIN', skillLabel: 'Дубликат' },
    ];
    expect(await decodeProjectionFixture('CHR-010', multiple as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.raceConsequenceOptions[0].raceConsequencesPreview.grantedSkills.entries',
      },
    });

    for (const [key, value] of [
      ['skillId', 'SKL-042'],
      ['skillLabel', '   '],
    ] as const) {
      const projection = mutableProjection(CHR_010_PROJECTION);
      const granted = objectValue(
        racePreviewAt(projection, 0)['grantedSkills'],
        'UNITED grantedSkills',
      );
      const entry = objectValue(
        arrayValue(granted['entries'], 'UNITED grantedSkills entries')[0],
        'UNITED grantedSkills entry',
      );
      entry[key] = value;
      expect(await decodeProjectionFixture('CHR-010', projection as JsonObject)).toMatchObject({
        kind: 'protocol-error',
        refusal: {
          path: `$.presentation.base.roleFilteredPayload.raceConsequenceOptions[0].raceConsequencesPreview.grantedSkills.entries[0].${key}`,
        },
      });
    }

    const privateField = mutableProjection(CHR_010_PROJECTION);
    const granted = objectValue(
      racePreviewAt(privateField, 0)['grantedSkills'],
      'UNITED grantedSkills',
    );
    objectValue(
      arrayValue(granted['entries'], 'UNITED grantedSkills entries')[0],
      'UNITED grantedSkills entry',
    )['SkillID'] = 'SKL-042';
    expect(await decodeProjectionFixture('CHR-010', privateField as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.raceConsequenceOptions[0].raceConsequencesPreview.grantedSkills.entries[0].SkillID',
      },
    });
  });

  it('rejects a malformed player-visible modifier label', async () => {
    const projection = mutableProjection(CHR_010_PROJECTION);
    const modeConsequences = objectValue(
      nestedModeAt(projection, 0, 0)['modeConsequences'],
      'modeConsequences',
    );
    const statModifiers = objectValue(modeConsequences['statModifiers'], 'statModifiers');
    const firstEntry = objectValue(
      arrayValue(statModifiers['entries'], 'entries')[0],
      'entries[0]',
    );
    firstEntry['statLabel'] = '   ';
    const state = await decodeProjectionFixture('CHR-010', projection as JsonObject);
    expect(state.kind).toBe('protocol-error');
    if (state.kind !== 'protocol-error') throw new Error('expected malformed label refusal');
    expect(state.refusal).toMatchObject({ code: 'UNRECOGNIZED' });
    expect(state.refusal.path).toContain('.statModifiers.entries[0].statLabel');
  });

  it('accepts a source-backed zero additive modifier without a client-owned gameplay rule', async () => {
    const projection = mutableProjection(CHR_010_PROJECTION);
    const modeConsequences = objectValue(
      nestedModeAt(projection, 0, 0)['modeConsequences'],
      'modeConsequences',
    );
    const statModifiers = objectValue(modeConsequences['statModifiers'], 'statModifiers');
    const firstEntry = objectValue(
      arrayValue(statModifiers['entries'], 'entries')[0],
      'entries[0]',
    );
    firstEntry['delta'] = 0;

    const state = await decodeProjectionFixture('CHR-010', projection as JsonObject);
    expect(state.kind).toBe('ready');
  });

  it('rejects an invented FREE RANDOM additive branch', async () => {
    const projection = mutableProjection(CHR_010_PROJECTION);
    const modeConsequences = objectValue(
      nestedModeAt(projection, 1, 1)['modeConsequences'],
      'FREE RANDOM modeConsequences',
    );
    modeConsequences['statModifiers'] = structuredClone(ADDITIVE_S);
    const state = await decodeProjectionFixture('CHR-010', projection as JsonObject);
    expect(state.kind).toBe('protocol-error');
    if (state.kind !== 'protocol-error') throw new Error('expected FREE RANDOM branch refusal');
    expect(state.refusal).toMatchObject({
      code: 'UNRECOGNIZED',
      value: 'ADDITIVE_STAT_MODIFIERS',
    });
    expect(state.refusal.path).toContain('.modeConsequences.statModifiers.kind');
  });

  it.each([
    ['PURE', 2, 0],
    ['UNITED', 0, 2],
  ] as const)(
    'rejects %s with the other race kind of acquisition-mode conditional',
    async (_raceChoice, targetIndex, sourceIndex) => {
      const projection = mutableProjection(CHR_010_PROJECTION);
      racePreviewAt(projection, targetIndex)['raceStatModifiersByAcquisitionMode'] =
        structuredClone(
          racePreviewAt(projection, sourceIndex)['raceStatModifiersByAcquisitionMode'],
        );
      const state = await decodeProjectionFixture('CHR-010', projection as JsonObject);
      expect(state.kind).toBe('protocol-error');
      if (state.kind !== 'protocol-error') throw new Error('expected mixed race branch refusal');
      expect(state.refusal).toMatchObject({ code: 'UNRECOGNIZED' });
      expect(state.refusal.path).toContain(
        `.raceConsequenceOptions[${String(targetIndex)}].raceConsequencesPreview.raceStatModifiersByAcquisitionMode`,
      );
    },
  );

  it('rejects CHR-016 options for a different committed race branch', async () => {
    const projection = mutableProjection(CHR_016_PROJECTION);
    const modeConsequences = objectValue(
      optionAt(projection, 'modeConsequenceOptions', 0)['modeConsequences'],
      'modeConsequenceOptions[0].modeConsequences',
    );
    modeConsequences['raceChoice'] = 'FREE';
    const state = await decodeProjectionFixture('CHR-016', projection as JsonObject);
    expect(state).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        code: 'UNRECOGNIZED',
        path: '$.presentation.base.roleFilteredPayload.modeConsequenceOptions[0].modeConsequences.raceChoice',
      },
    });
  });

  it('rejects a method terminal rule that contradicts maximumAttempts', async () => {
    const projection = mutableProjection(CHR_002_PROJECTION);
    const methodConsequences = objectValue(
      optionAt(projection, 'methodConsequenceOptions', 0)['methodConsequences'],
      'methodConsequenceOptions[0].methodConsequences',
    );
    const terminalRule = objectValue(methodConsequences['terminalRule'], 'terminalRule');
    terminalRule['afterAttempt'] = 2;
    const state = await decodeProjectionFixture('CHR-002', projection as JsonObject);
    expect(state).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        code: 'UNRECOGNIZED',
        path: '$.presentation.base.roleFilteredPayload.methodConsequenceOptions[0].methodConsequences.terminalRule.afterAttempt',
      },
    });
  });
});

describe('SKILLS projection decoder and local draft', () => {
  it.each([
    ['CHR-013', DECODER_CHR_013_PROJECTION],
    ['CHR-015', decoderChr015Projection()],
  ] as const)('accepts the exact %s player projection', async (formId, projection) => {
    const state = await decodeProjectionFixture(formId, projection);
    expect(state.kind).toBe('ready');
  });

  it('rejects missing, extra, internal-id, and contradictory CHR-013 fields', async () => {
    const missing = mutableProjection(DECODER_CHR_013_PROJECTION);
    delete missing['selectedSkillIdOrNull'];
    expect(await decodeProjectionFixture('CHR-013', missing as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.selectedSkillIdOrNull' },
    });

    const extra = mutableProjection(DECODER_CHR_013_PROJECTION);
    extra['requirementId'] = 'REQ-001';
    expect(await decodeProjectionFixture('CHR-013', extra as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.requirementId' },
    });

    const internal = mutableProjection(DECODER_CHR_013_PROJECTION);
    optionAt(internal, 'skillCardSummaries', 0)['skillId'] = 'SKL-001';
    expect(await decodeProjectionFixture('CHR-013', internal as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.skillCardSummaries[0].skillId',
      },
    });

    const contradictory = mutableProjection(DECODER_CHR_013_PROJECTION);
    optionAt(contradictory, 'skillCardSummaries', 1)['eligibility'] = 'ELIGIBLE';
    expect(await decodeProjectionFixture('CHR-013', contradictory as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.skillCardSummaries[1].eligibility',
      },
    });
  });

  it('rejects malformed skill content and a non-source penalty population in CHR-013', async () => {
    const positivePenalty = mutableProjection(DECODER_CHR_013_PROJECTION);
    optionAt(positivePenalty, 'skillCardSummaries', 0)['missingSkillPenalty'] = {
      kind: 'MISSING_SKILL_PENALTY',
      value: 7,
    };
    expect(await decodeProjectionFixture('CHR-013', positivePenalty as JsonObject)).toMatchObject({
      kind: 'ready',
    });

    const blankScope = mutableProjection(DECODER_CHR_013_PROJECTION);
    optionAt(blankScope, 'skillCardSummaries', 0)['bonusDomainScope'] = '   ';
    expect(await decodeProjectionFixture('CHR-013', blankScope as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.skillCardSummaries[0].bonusDomainScope',
      },
    });

    const malformedPenalties: readonly unknown[] = [
      null,
      {},
      { kind: 'UNKNOWN' },
      { kind: 'NO_MISSING_SKILL_PENALTY', value: -5 },
      { kind: 'MISSING_SKILL_PENALTY' },
      { kind: 'MISSING_SKILL_PENALTY', value: -1.5 },
      { kind: 'MISSING_SKILL_PENALTY', value: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const malformedPenalty of malformedPenalties) {
      const projection = mutableProjection(DECODER_CHR_013_PROJECTION);
      optionAt(projection, 'skillCardSummaries', 0)['missingSkillPenalty'] = malformedPenalty;
      expect(await decodeProjectionFixture('CHR-013', projection as JsonObject)).toMatchObject({
        kind: 'protocol-error',
      });
    }

    const wrongPopulation = mutableProjection(DECODER_CHR_013_PROJECTION);
    optionAt(wrongPopulation, 'skillCardSummaries', 15)['missingSkillPenalty'] = {
      kind: 'MISSING_SKILL_PENALTY',
      value: -5,
    };
    expect(await decodeProjectionFixture('CHR-013', wrongPopulation as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.skillCardSummaries' },
    });
  });

  it('strictly decodes content on eligible CHR-015 options', async () => {
    const blankScope = mutableProjection(decoderChr015Projection());
    optionAt(blankScope, 'skillOptions', 0)['bonusDomainScope'] = '';
    expect(await decodeProjectionFixture('CHR-015', blankScope as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.skillOptions[0].bonusDomainScope',
      },
    });

    const positivePenalty = mutableProjection(decoderChr015Projection());
    optionAt(positivePenalty, 'skillOptions', 0)['missingSkillPenalty'] = {
      kind: 'MISSING_SKILL_PENALTY',
      value: 7,
    };
    expect(await decodeProjectionFixture('CHR-015', positivePenalty as JsonObject)).toMatchObject({
      kind: 'ready',
    });

    const fractionalPenalty = mutableProjection(decoderChr015Projection());
    optionAt(fractionalPenalty, 'skillOptions', 0)['missingSkillPenalty'] = {
      kind: 'MISSING_SKILL_PENALTY',
      value: 1.5,
    };
    expect(await decodeProjectionFixture('CHR-015', fractionalPenalty as JsonObject)).toMatchObject(
      {
        kind: 'protocol-error',
        refusal: {
          path: '$.presentation.base.roleFilteredPayload.skillOptions[0].missingSkillPenalty.value',
        },
      },
    );

    const privateSourceField = mutableProjection(decoderChr015Projection());
    optionAt(privateSourceField, 'skillOptions', 0)['SkillID'] = 'SKL-001';
    expect(
      await decodeProjectionFixture('CHR-015', privateSourceField as JsonObject),
    ).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.skillOptions[0].SkillID' },
    });
  });

  it('rejects non-canonical selections and values absent from signed levelOptions', async () => {
    const nonCanonical = decoderChr015Projection(
      [
        { skillId: 'SKILL_03', slotCost: 1, targetBonus: 1 },
        { skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 },
      ],
      'terminal-command',
    );
    expect(await decodeProjectionFixture('CHR-015', nonCanonical)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.selectedSkills[1].skillId' },
    });

    const forgedLevel = decoderChr015Projection(
      [{ skillId: 'SKILL_01', slotCost: 3, targetBonus: 3 }],
      'terminal-command',
    );
    expect(await decodeProjectionFixture('CHR-015', forgedLevel)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.selectedSkills[0].skillId' },
    });
  });

  it.each([
    ['skillLabel', 'Подменённая подпись'],
    ['bonusDomainScope', 'Substituted scope.'],
    ['missingSkillPenalty', { kind: 'MISSING_SKILL_PENALTY', value: -6 }],
  ] as const)(
    'cross-checks the CHR-013 to CHR-015 signed option join for %s',
    async (key, value) => {
      const { connection, socket, states } = await connectDecoderFixture(
        'CHR-013',
        DECODER_CHR_013_PROJECTION,
      );
      expect(connection.requestFormAction('CHR-013::CTA::002')).toEqual({ ok: true });
      const requestText = socket.sent.at(-1);
      if (requestText === undefined) throw new Error('missing CHR-013 form action');
      const request = decodeClientMessageV2(requestText, WEB_PROTOCOL_VOCABULARY);
      if (!request.ok || request.value.messageType !== 'navigation.form-action') {
        throw new Error('invalid CHR-013 form action');
      }
      const destination = mutableProjection(decoderChr015Projection());
      optionAt(destination, 'skillOptions', 0)[key] = value;
      socket.message(
        checkedHostTextV2({
          messageType: 'projection.snapshot',
          presentation: {
            assignment: {
              correlationId: request.value.navigationRequestId,
              reason: 'FORM_ACTION',
            },
            base: projectionBase('CHR-015', destination as JsonObject),
            layers: [],
          },
          projectionRole: 'player',
          protocolVersion: WIRE_PROTOCOL_V2_VERSION,
          revisions: { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
        }),
      );

      expect(states.at(-1)).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: '$.presentation.base.roleFilteredPayload.skillOptions' },
      });
    },
  );

  it('continues CHR-013 into an existing PARTIAL selection', async () => {
    const { connection, socket, states } = await connectDecoderFixture(
      'CHR-013',
      DECODER_CHR_013_PROJECTION,
    );
    expect(connection.requestFormAction('CHR-013::CTA::002')).toEqual({ ok: true });
    const requestText = socket.sent.at(-1);
    if (requestText === undefined) throw new Error('missing CHR-013 continuation');
    const request = decodeClientMessageV2(requestText, WEB_PROTOCOL_VOCABULARY);
    if (!request.ok || request.value.messageType !== 'navigation.form-action') {
      throw new Error('invalid CHR-013 continuation');
    }
    const destination = {
      ...decoderChr015Projection(
        [{ skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 }],
        'card-add',
      ),
      selectionCheckpoint: 'PARTIAL',
    } as const;
    socket.message(
      checkedHostTextV2({
        messageType: 'projection.snapshot',
        presentation: {
          assignment: {
            correlationId: request.value.navigationRequestId,
            reason: 'FORM_ACTION',
          },
          base: projectionBase('CHR-015', destination),
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V2_VERSION,
        revisions: { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
      }),
    );

    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-015',
        projection: {
          commandId: 'card-add',
          draftRevision: 9,
          selectedSkillIds: ['SKILL_01'],
          selectedSkills: [{ skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 }],
          selectionCheckpoint: 'PARTIAL',
        },
        revisions: { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
      },
    });
  });

  it('rejects EXACT or empty PARTIAL after CHR-013 continue', async () => {
    const destinations = [
      decoderChr015Projection(
        [
          { skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 },
          { skillId: 'SKILL_03', slotCost: 1, targetBonus: 1 },
        ],
        'final',
      ),
      {
        ...decoderChr015Projection([], 'card-add'),
        selectionCheckpoint: 'PARTIAL',
      },
    ] as const;
    for (const destination of destinations) {
      const { connection, socket, states } = await connectDecoderFixture(
        'CHR-013',
        DECODER_CHR_013_PROJECTION,
      );
      expect(connection.requestFormAction('CHR-013::CTA::002')).toEqual({ ok: true });
      const requestText = socket.sent.at(-1);
      if (requestText === undefined) throw new Error('missing CHR-013 continuation');
      const request = decodeClientMessageV2(requestText, WEB_PROTOCOL_VOCABULARY);
      if (!request.ok || request.value.messageType !== 'navigation.form-action') {
        throw new Error('invalid CHR-013 continuation');
      }
      socket.message(
        checkedHostTextV2({
          messageType: 'projection.snapshot',
          presentation: {
            assignment: {
              correlationId: request.value.navigationRequestId,
              reason: 'FORM_ACTION',
            },
            base: projectionBase('CHR-015', destination),
            layers: [],
          },
          projectionRole: 'player',
          protocolVersion: WIRE_PROTOCOL_V2_VERSION,
          revisions: { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
        }),
      );

      expect(states.at(-1)).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: '$.presentation.base.roleFilteredPayload.skillOptions' },
      });
    }
  });

  it('allows catalog return only for PARTIAL CHR-015 selections', async () => {
    const partial = {
      ...decoderChr015Projection(
        [{ skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 }],
        'card-add',
      ),
      selectionCheckpoint: 'PARTIAL',
    };
    const { connection, socket, states } = await connectDecoderFixture('CHR-015', partial, [
      'CHR-015::CTA::003',
      'CHR-015::CTA::002',
    ]);
    expect(connection.requestFormAction('CHR-015::CTA::002')).toEqual({ ok: true });
    const requestText = socket.sent.at(-1);
    if (requestText === undefined) throw new Error('missing partial catalog return');
    const request = decodeClientMessageV2(requestText, WEB_PROTOCOL_VOCABULARY);
    if (!request.ok || request.value.messageType !== 'navigation.form-action') {
      throw new Error('partial catalog return must use navigation.form-action');
    }
    expect(request.value).toMatchObject({
      actionKey: 'CHR-015::CTA::002',
      sourceFormId: 'CHR-015',
    });
    socket.message(
      checkedHostTextV2({
        messageType: 'projection.snapshot',
        presentation: {
          assignment: { correlationId: request.value.navigationRequestId, reason: 'FORM_ACTION' },
          base: projectionBase('CHR-013', DECODER_CHR_013_PROJECTION),
          layers: [],
        },
        projectionRole: 'player',
        protocolVersion: WIRE_PROTOCOL_V2_VERSION,
        revisions: { ...REVISIONS, projectionRevision: REVISIONS.projectionRevision + 1 },
      }),
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CHR-013' },
    });
    for (const projection of [
      decoderChr015Projection(),
      decoderChr015Projection(
        [
          { skillId: 'SKILL_01', slotCost: 1, targetBonus: 1 },
          { skillId: 'SKILL_03', slotCost: 1, targetBonus: 1 },
        ],
        'final',
      ),
    ]) {
      expect(
        await decodeProjectionFixture('CHR-015', projection, ['CHR-015::CTA::002']),
      ).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: '$.presentation.base.availableActionKeys' },
      });
    }
  });

  it('keeps toggles wire-free and canonical, rejects unsigned candidates, and checkpoints only EXACT', async () => {
    const { connection, skillDrafts, socket, states } = await connectDecoderFixture(
      'CHR-015',
      decoderChr015Projection(),
    );
    const wireCount = socket.sent.length;
    expect(connection.requestFormAction('CHR-015::CTA::001').ok).toBe(false);
    expect(connection.replaceSkillSelectionCandidate('SKILL_01', 3)).toEqual({
      detail: 'target bonus is absent from signed levelOptions',
      ok: false,
    });
    expect(connection.replaceSkillSelectionCandidate('SKILL_03', 1)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-015::CTA::003')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);
    expect(skillDrafts.at(-1)?.selectionValidation.kind).toBe('UNDERFILLED');

    expect(connection.replaceSkillSelectionCandidate('SKILL_01', 1)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-015::CTA::003')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);
    expect(skillDrafts.at(-1)?.selectedSkillIds).toEqual(['SKILL_01', 'SKILL_03']);
    expect(skillDrafts.at(-1)?.selectionValidation.kind).toBe('EXACT');
    const exactState = states.at(-1);
    expect(exactState?.kind).toBe('ready');
    if (exactState?.kind !== 'ready') throw new Error('missing exact local state');
    expect(exactState.snapshot.revisions).toEqual(REVISIONS);
    expect(exactState.snapshot.availableActionKeys).toContain('CHR-015::CTA::001');

    expect(connection.replaceSkillSelectionCandidate('SKILL_04', 1)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-015::CTA::003')).toEqual({ ok: true });
    expect(skillDrafts.at(-1)?.selectionValidation).toMatchObject({
      excessSlotCount: 1,
      kind: 'OVERFILLED',
    });
    expect(connection.requestFormAction('CHR-015::CTA::001').ok).toBe(false);
    expect(socket.sent).toHaveLength(wireCount);

    expect(connection.replaceSkillSelectionCandidate('SKILL_04', 1)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-015::CTA::003')).toEqual({ ok: true });
    expect(skillDrafts.at(-1)?.selectionValidation.kind).toBe('EXACT');
    expect(connection.requestFormAction('CHR-015::CTA::001')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount + 1);
    const commandText = socket.sent.at(-1);
    if (commandText === undefined) throw new Error('missing skill checkpoint');
    const command = decodeClientMessage(commandText, WEB_PROTOCOL_VOCABULARY);
    if (!command.ok || command.value.messageType !== 'command.request') {
      throw new Error('invalid skill checkpoint');
    }
    expect(command.value.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      selectedSkills: [
        { skillId: 'SKILL_01', targetBonus: 1 },
        { skillId: 'SKILL_03', targetBonus: 1 },
      ],
      sourceFormId: 'CHR-015',
      stage: 'SKILLS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(JSON.stringify(command.value.payload)).not.toMatch(
      /bonusDomainScope|missingSkillPenalty|skillLabel|slotCost/u,
    );
  });

  it('discards the local CHR-015 overlay when reconnect restores the durable snapshot', async () => {
    const { connection, skillDrafts, socket } = await connectDecoderFixture(
      'CHR-015',
      decoderChr015Projection(),
    );
    expect(connection.replaceSkillSelectionCandidate('SKILL_01', 1)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-015::CTA::003')).toEqual({ ok: true });
    expect(skillDrafts.at(-1)?.selectedSkillIds).toEqual(['SKILL_01']);
    socket.serverClose(1006, 'overlay lost');
    expect(connection.reconnect()).toEqual({ ok: true });
    const resumedSocket = DecoderFakeWebSocket.instances.at(-1);
    if (resumedSocket === undefined) throw new Error('missing resumed socket');
    resumedSocket.open();
    const reconnectText = resumedSocket.sent[0];
    if (reconnectText === undefined) throw new Error('missing reconnect request');
    const reconnect = decodeClientMessageV2(reconnectText, WEB_PROTOCOL_VOCABULARY);
    if (!reconnect.ok || reconnect.value.messageType !== 'session.reconnect') {
      throw new Error('invalid reconnect request');
    }
    const capabilities: SessionReconnectCapabilitiesV2Message = {
      executableWorkflowCommandIds: [
        'UI-CMD-CHAR-WIZARD-CHECKPOINT',
        'UI-CMD-CHAR-CREATION-SET-DECIDE',
        'UI-CMD-CHAR-CREATION-ROLL-COMMIT',
      ],
      messageType: 'session.reconnect.capabilities',
      protocolVersion: WIRE_PROTOCOL_V2_VERSION,
      reconnectRequestId: reconnect.value.reconnectRequestId,
      revisions: REVISIONS,
    };
    const snapshot: ProjectionSnapshotV2Message = {
      messageType: 'projection.snapshot',
      presentation: {
        assignment: {
          correlationId: reconnect.value.reconnectRequestId,
          reason: 'RECONNECT',
        },
        base: projectionBase('CHR-015', decoderChr015Projection()),
        layers: [],
      },
      projectionRole: 'player',
      protocolVersion: WIRE_PROTOCOL_V2_VERSION,
      revisions: REVISIONS,
    };
    resumedSocket.message(checkedHostTextV2(capabilities));
    resumedSocket.message(checkedHostTextV2(snapshot));

    expect(skillDrafts.at(-1)?.selectedSkillIds).toEqual([]);
    expect(skillDrafts.at(-1)?.selectionValidation.kind).toBe('UNDERFILLED');
  });
});

describe('RANDOM projection decoders and action keys', () => {
  const cases: readonly (readonly [DecoderFormId, JsonObject])[] = [
    ['CHR-017', decoderChr017Projection()],
    ['CHR-020', decoderChr020Projection()],
    ['CHR-041', decoderChr041Projection()],
    ['CHR-019', decoderChr019Projection()],
  ];

  it.each(cases)('accepts the exact %s player projection', async (formId, projection) => {
    expect(await decodeProjectionFixture(formId, projection)).toMatchObject({ kind: 'ready' });
  });

  it('accepts the future intelligence floor and rejects a substituted purpose', async () => {
    const projection = mutableProjection(decoderChr041Projection()) as Record<string, JsonValue>;
    projection['trogrSuppressionState'] = {
      kind: 'SUPPRESSED',
      minimumIOrNull: 2,
      suppressionBOrNull: 1,
      rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
      rollRequestIdOrNull: 'suppression-b-request',
      rollReceiptIdOrNull: 'suppression-b-receipt',
    };
    expect(await decodeProjectionFixture('CHR-041', projection)).toMatchObject({ kind: 'ready' });
    projection['trogrSuppressionState'] = {
      kind: 'SUPPRESSED',
      minimumIOrNull: 2,
      suppressionBOrNull: 1,
      rollPurpose: 'CURRENT_ADVISOR_I',
      rollRequestIdOrNull: 'suppression-b-request',
      rollReceiptIdOrNull: 'suppression-b-receipt',
    };
    expect(await decodeProjectionFixture('CHR-041', projection)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.trogrSuppressionState.rollPurpose',
      },
    });
  });

  it.each(cases)('rejects a missing required field in %s', async (formId, projection) => {
    const malformed = mutableProjection(projection);
    delete malformed['characterDraftId'];
    expect(await decodeProjectionFixture(formId, malformed as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.characterDraftId' },
    });
  });

  it.each(cases)('rejects an extra private field in %s', async (formId, projection) => {
    const malformed = mutableProjection(projection);
    malformed['ruleId'] = 'private provenance';
    expect(await decodeProjectionFixture(formId, malformed as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.ruleId' },
    });
  });

  it.each(cases)('rejects a malformed required value in %s', async (formId, projection) => {
    const malformed = mutableProjection(projection);
    malformed['draftRevision'] = -1;
    expect(await decodeProjectionFixture(formId, malformed as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.draftRevision' },
    });
  });

  it.each([
    ['CHR-017', decoderChr017Projection(), ['CHR-017::CTA::001']],
    ['CHR-020', decoderChr020Projection(), ['CHR-020::CTA::001', 'CHR-020::CTA::002']],
    ['CHR-041', decoderChr041Projection(), ['CHR-041::CTA::001']],
    ['CHR-019', decoderChr019Projection(), ['CHR-019::CTA::003']],
  ] as const)(
    'fails closed on unsupported or incomplete actions for %s',
    async (formId, projection, actions) => {
      expect(await decodeProjectionFixture(formId, projection, actions)).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: '$.presentation.base.availableActionKeys' },
      });
    },
  );

  it('navigates CHR-017 through navigation.form-action into a fresh CHR-020 sequence', async () => {
    const { connection, socket, states } = await connectDecoderFixture(
      'CHR-017',
      decoderChr017Projection(),
    );
    const wireCount = socket.sent.length;
    expect(connection.requestFormAction('CHR-017::CTA::003')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount + 1);
    const navigationText = socket.sent.at(-1);
    if (navigationText === undefined) throw new Error('missing CHR-017 navigation');
    const navigation = decodeClientMessageV2(navigationText, WEB_PROTOCOL_VOCABULARY);
    if (!navigation.ok || navigation.value.messageType !== 'navigation.form-action') {
      throw new Error('invalid CHR-017 navigation');
    }
    expect(navigation.value).toMatchObject({
      actionKey: 'CHR-017::CTA::003',
      expectedProjectionRevision: 0,
      sourceFormId: 'CHR-017',
    });
    socket.message(
      decoderSnapshotText(
        'CHR-020',
        decoderChr020Projection(),
        {
          correlationId: navigation.value.navigationRequestId,
          reason: 'FORM_ACTION',
        },
        { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
      ),
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-020',
        projection: { randomSequenceId: DECODER_RANDOM_SEQUENCE_ID, randomStatus: 'NOT_STARTED' },
        revisions: { actorVisibilityRevision: 0, projectionRevision: 1, stateRevision: 0 },
      },
    });
    expect(socket.sent).toHaveLength(wireCount + 1);
  });
});

describe('RANDOM local drafts, commands, and replay', () => {
  it('sends the exact AUTO payload and resumes an exact roll replay without rerolling', async () => {
    const harness = await connectDecoderFixture('CHR-020', decoderChr020Projection());
    const { connection, randomDrafts, socket, states } = harness;
    expect(connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(socket);
    expect(command.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      manualFaceOrNull: null,
      pendingRollRequestIdOrNull: null,
      randomSequenceId: DECODER_RANDOM_SEQUENCE_ID,
      selectedMonsterSpeciesKeyOrNull: null,
      sourceFormId: 'CHR-020',
      stage: 'SYMBIONTS',
      variant: 'ROLL',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receipt = decoderSymbiontReceipt(command, DECODER_EEL_ORIGIN.rollReceiptId, {
      advisorBranch: false,
      diceInputModeSnapshot: 'AUTO',
      nextFormId: 'CHR-020',
      nextPendingRollRequestIdOrNull: null,
      physicalRoll: DECODER_EEL_ORIGIN,
      randomReceiptIdOrNull: DECODER_EEL_ORIGIN.rollReceiptId,
      randomStatus: 'BINDING',
      sourceFormId: 'CHR-020',
      variant: 'ROLL',
    });
    const destination = decoderChr020Projection({
      commandId: command.commandId,
      draftRevision: 10,
      randomStatus: 'BINDING',
    });
    const resumed = reconnectDecoderFixture(
      harness,
      'CHR-020',
      destination,
      receipt.revisions,
      receipt,
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-020',
        projection: { commandId: command.commandId, randomStatus: 'BINDING' },
        revisions: receipt.revisions,
      },
    });
    expect(randomDrafts.at(-1)).toMatchObject({
      manualFaceOrNull: null,
      selectedMonsterSpeciesKeyOrNull: null,
      sideBySpecies: { EEL: 'RIGHT' },
    });
    expect(resumed.sent).toHaveLength(1);
  });

  it('rejects a changed pending roll replay instead of accepting a reroll', async () => {
    const { connection, socket, states } = await connectDecoderFixture(
      'CHR-020',
      decoderChr020Projection(),
    );
    expect(connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(socket);
    const receipt = decoderSymbiontReceipt(command, DECODER_EEL_ORIGIN.rollReceiptId, {
      advisorBranch: false,
      diceInputModeSnapshot: 'AUTO',
      nextFormId: 'CHR-020',
      nextPendingRollRequestIdOrNull: null,
      physicalRoll: DECODER_EEL_ORIGIN,
      randomReceiptIdOrNull: DECODER_EEL_ORIGIN.rollReceiptId,
      randomStatus: 'BINDING',
      sourceFormId: 'CHR-020',
      variant: 'ROLL',
    });
    socket.message(decoderTerminalText(receipt));
    expect(states.at(-1)?.kind).toBe('ready');
    const changed = structuredClone(receipt);
    const physical = objectValue(changed.result['physicalRoll'], 'physicalRoll');
    objectValue(physical['mechanical'], 'mechanical')['rawFace'] = 14;
    const wireCount = socket.sent.length;
    socket.message(decoderTerminalText(changed, true));
    expect(states.at(-1)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.receipt.receiptId' },
    });
    expect(socket.sent).toHaveLength(wireCount + 1);
  });

  it('gates MANUAL locally, resets the uncommitted face on refresh, then sends one face', async () => {
    const projection = decoderChr020Projection({ diceInputModeSnapshot: 'MANUAL' });
    const harness = await connectDecoderFixture('CHR-020', projection);
    const { connection, randomDrafts, socket, states } = harness;
    const wireCount = socket.sent.length;
    expect(connection.requestFormAction('CHR-020::CTA::002').ok).toBe(false);
    expect(connection.replaceRandomManualFace(9)).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);
    expect(randomDrafts.at(-1)?.manualFaceOrNull).toBe(9);
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { revisions: REVISIONS } });

    const resumed = reconnectDecoderFixture(harness, 'CHR-020', projection, REVISIONS);
    expect(randomDrafts.at(-1)?.manualFaceOrNull).toBeNull();
    expect(connection.requestFormAction('CHR-020::CTA::002').ok).toBe(false);
    expect(connection.replaceRandomManualFace(9)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(resumed);
    expect(command.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      manualFaceOrNull: 9,
      pendingRollRequestIdOrNull: null,
      randomSequenceId: DECODER_RANDOM_SEQUENCE_ID,
      selectedMonsterSpeciesKeyOrNull: null,
      sourceFormId: 'CHR-020',
      stage: 'SYMBIONTS',
      variant: 'ROLL',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    expect(resumed.sent).toHaveLength(2);
  });

  it('keeps SIDE wire-free and sends BINDING without another roll or revision overlay', async () => {
    const { connection, randomDrafts, socket, states } = await connectDecoderFixture(
      'CHR-020',
      decoderChr020Projection({
        commandId: 'free-auto-eel-roll-command',
        randomStatus: 'BINDING',
      }),
    );
    const wireCount = socket.sent.length;
    expect(randomDrafts.at(-1)?.sideBySpecies.EEL).toBe('RIGHT');
    expect(connection.requestFormAction('CHR-020::CTA::003')).toEqual({ ok: true });
    expect(connection.replaceRandomSideSpecies('OWL').ok).toBe(false);
    expect(socket.sent).toHaveLength(wireCount);
    expect(randomDrafts.at(-1)?.sideBySpecies.EEL).toBe('LEFT');
    expect(states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { revisions: REVISIONS } });

    expect(connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(socket);
    expect(command.payload).toEqual({
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      physicalRollReceiptIds: [DECODER_EEL_ORIGIN.rollReceiptId],
      randomSequenceId: DECODER_RANDOM_SEQUENCE_ID,
      selectedBindings: [{ side: 'LEFT', speciesKey: 'EEL' }],
      sourceFormId: 'CHR-020',
      stage: 'SYMBIONTS',
      variant: 'BINDING',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receipt = decoderSymbiontReceipt(command, 'free-auto-eel-binding-receipt', {
      advisorBranch: false,
      bindings: [DECODER_EEL_BINDING_LEFT],
      nextFormId: 'CHR-019',
      randomStatus: 'COMMITTED',
      sourceFormId: 'CHR-020',
      variant: 'BINDING',
    });
    socket.message(decoderTerminalText(receipt));
    socket.message(
      decoderSnapshotText(
        'CHR-019',
        decoderChr019Projection('EEL', command.commandId),
        { correlationId: command.commandId, reason: 'COMMAND_DESTINATION' },
        receipt.revisions,
      ),
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-019',
        projection: { bindings: [DECODER_EEL_BINDING_LEFT] },
        revisions: receipt.revisions,
      },
    });
    expect(randomDrafts.at(-1)).toBeNull();
    expect(socket.sent).toHaveLength(wireCount + 1);
  });

  it('requires a local monster choice but only projects it from the host terminal snapshot', async () => {
    const projection = decoderChr020Projection({
      pendingRollRequestIdOrNull: DECODER_MONSTER_CONFIRM.rollRequestId,
      physicalRolls: [DECODER_MONSTER_ORIGIN],
      raceChoice: 'UNITED',
      randomSequenceId: 'united-monster-random-sequence',
      randomStatus: 'PENDING',
    });
    const { connection, randomDrafts, socket, states } = await connectDecoderFixture(
      'CHR-020',
      projection,
      ['CHR-020::CTA::002', 'CHR-020::CTA::004'],
    );
    const wireCount = socket.sent.length;
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { availableActionKeys: ['CHR-020::CTA::004'] },
    });
    expect(connection.requestFormAction('CHR-020::CTA::002').ok).toBe(false);
    expect(connection.requestFormAction('CHR-020::CTA::004')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);
    expect(randomDrafts.at(-1)?.selectedMonsterSpeciesKeyOrNull).toBe('CHIMERA');
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        projection: { seedOrManualFaces: { entries: [DECODER_MONSTER_ORIGIN] } },
        revisions: REVISIONS,
      },
    });

    expect(connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(socket);
    expect(command.payload).toMatchObject({
      manualFaceOrNull: null,
      pendingRollRequestIdOrNull: DECODER_MONSTER_CONFIRM.rollRequestId,
      selectedMonsterSpeciesKeyOrNull: 'CHIMERA',
      variant: 'ROLL',
    });
    const receipt = decoderSymbiontReceipt(command, DECODER_MONSTER_CONFIRM.rollReceiptId, {
      advisorBranch: false,
      diceInputModeSnapshot: 'AUTO',
      nextFormId: 'CHR-020',
      nextPendingRollRequestIdOrNull: null,
      physicalRoll: DECODER_MONSTER_CONFIRM,
      randomReceiptIdOrNull: DECODER_MONSTER_CONFIRM.rollReceiptId,
      randomStatus: 'BINDING',
      sourceFormId: 'CHR-020',
      variant: 'ROLL',
    });
    socket.message(decoderTerminalText(receipt));
    socket.message(
      decoderSnapshotText(
        'CHR-020',
        decoderChr020Projection({
          commandId: command.commandId,
          draftRevision: 10,
          drawnSpeciesAndBindings: [DECODER_CHIMERA_BINDING],
          physicalRolls: [DECODER_MONSTER_ORIGIN, DECODER_MONSTER_CONFIRM],
          raceChoice: 'UNITED',
          randomSequenceId: 'united-monster-random-sequence',
          randomStatus: 'BINDING',
        }),
        { correlationId: command.commandId, reason: 'COMMAND_DESTINATION' },
        receipt.revisions,
      ),
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-020',
        projection: {
          drawnSpeciesAndBindings: [DECODER_CHIMERA_BINDING],
          seedOrManualFaces: { entries: [DECODER_MONSTER_ORIGIN, DECODER_MONSTER_CONFIRM] },
        },
      },
    });
    expect(randomDrafts.at(-1)?.selectedMonsterSpeciesKeyOrNull).toBeNull();
    expect(socket.sent).toHaveLength(wireCount + 1);
  });
});

describe('RANDOM historic replay recovery', () => {
  async function beginMonsterOriginRoll() {
    const harness = await connectDecoderFixture(
      'CHR-020',
      decoderChr020Projection({
        raceChoice: 'UNITED',
        randomSequenceId: 'united-monster-random-sequence',
      }),
    );
    expect(harness.connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(harness.socket);
    const receipt = decoderSymbiontReceipt(command, DECODER_MONSTER_ORIGIN.rollReceiptId, {
      advisorBranch: false,
      diceInputModeSnapshot: 'AUTO',
      nextFormId: 'CHR-020',
      nextPendingRollRequestIdOrNull: DECODER_MONSTER_CONFIRM.rollRequestId,
      physicalRoll: DECODER_MONSTER_ORIGIN,
      randomReceiptIdOrNull: DECODER_MONSTER_ORIGIN.rollReceiptId,
      randomStatus: 'PENDING',
      sourceFormId: 'CHR-020',
      variant: 'ROLL',
    });
    return { harness, receipt };
  }

  async function beginAdvisorBinding() {
    const harness = await connectDecoderFixture(
      'CHR-020',
      decoderChr020Projection({
        advisorBranch: true,
        diceInputModeSnapshot: 'MANUAL',
        drawnSpeciesAndBindings: [DECODER_ADVISOR_BINDING],
        physicalRolls: [DECODER_ADVISOR_ORIGIN, DECODER_ADVISOR_I_ROLL, DECODER_ADVISOR_W_ROLL],
        randomSequenceId: DECODER_ADVISOR_SEQUENCE_ID,
        randomStatus: 'BINDING',
      }),
    );
    expect(harness.connection.requestFormAction('CHR-020::CTA::002')).toEqual({ ok: true });
    const command = decoderCommand(harness.socket);
    expect(command.payload).toMatchObject({
      physicalRollReceiptIds: [
        DECODER_ADVISOR_ORIGIN.rollReceiptId,
        DECODER_ADVISOR_I_ROLL.rollReceiptId,
        DECODER_ADVISOR_W_ROLL.rollReceiptId,
      ],
      selectedBindings: [],
      variant: 'BINDING',
    });
    const receipt = decoderSymbiontReceipt(command, 'free-advisor-binding-receipt', {
      advisorBranch: true,
      bindings: [DECODER_ADVISOR_BINDING],
      nextFormId: 'CHR-041',
      randomStatus: 'COMMITTED',
      sourceFormId: 'CHR-020',
      variant: 'BINDING',
    });
    return { harness, receipt };
  }

  it('recovers roll A into newer B and C projections without requiring the old current state', async () => {
    const laterRollProjection = decoderChr020Projection({
      commandId: 'united-monster-confirm-command',
      draftRevision: 11,
      drawnSpeciesAndBindings: [DECODER_CHIMERA_BINDING],
      physicalRolls: [DECODER_MONSTER_ORIGIN, DECODER_MONSTER_CONFIRM],
      raceChoice: 'UNITED',
      randomSequenceId: 'united-monster-random-sequence',
      randomStatus: 'BINDING',
    });
    const destinations = [
      {
        formId: 'CHR-020' as const,
        projection: laterRollProjection,
        revisions: { actorVisibilityRevision: 0, projectionRevision: 2, stateRevision: 2 },
      },
      {
        formId: 'CHR-019' as const,
        projection: decoderChimeraChr019Projection(),
        revisions: { actorVisibilityRevision: 0, projectionRevision: 3, stateRevision: 3 },
      },
    ];
    for (const destination of destinations) {
      const { harness, receipt } = await beginMonsterOriginRoll();
      const resumed = reconnectDecoderFixture(
        harness,
        destination.formId,
        destination.projection,
        destination.revisions,
        receipt,
      );
      expect(harness.states.at(-1)).toMatchObject({
        kind: 'ready',
        snapshot: {
          formId: destination.formId,
          projection: { draftRevision: destination.projection['draftRevision'] },
          revisions: destination.revisions,
        },
      });
      expect(resumed.sent).toHaveLength(1);
    }

    const malformedDestinations = [
      {
        path: '$.presentation.base.roleFilteredPayload.seedOrManualFaces.entries',
        projection: {
          ...laterRollProjection,
          seedOrManualFaces: { entries: [DECODER_MONSTER_CONFIRM], kind: 'D20_RESULTS' },
        } as JsonObject,
      },
      {
        path: '$.presentation.base.roleFilteredPayload.randomSequenceId',
        projection: {
          ...laterRollProjection,
          randomSequenceId: 'different-random-sequence',
        } as JsonObject,
      },
      {
        path: '$.revisions',
        projection: { ...laterRollProjection, draftRevision: 9 } as JsonObject,
      },
    ];
    for (const destination of malformedDestinations) {
      const { harness, receipt } = await beginMonsterOriginRoll();
      reconnectDecoderFixture(
        harness,
        'CHR-020',
        destination.projection,
        { actorVisibilityRevision: 0, projectionRevision: 2, stateRevision: 2 },
        receipt,
      );
      expect(harness.states.at(-1)).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: destination.path },
      });
    }
  });

  it('recovers a binding replay after the later Advisor checkpoint and keeps bindings strict', async () => {
    const latest = {
      ...decoderChr019Projection('ADVISER', 'free-advisor-checkpoint-command'),
      draftRevision: 11,
    } as JsonObject;
    const { harness, receipt } = await beginAdvisorBinding();
    const resumed = reconnectDecoderFixture(
      harness,
      'CHR-019',
      latest,
      { actorVisibilityRevision: 0, projectionRevision: 2, stateRevision: 2 },
      receipt,
    );
    expect(harness.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-019',
        projection: {
          commandId: 'free-advisor-checkpoint-command',
          draftRevision: 11,
        },
      },
    });
    expect(resumed.sent).toHaveLength(1);

    const forged = { ...latest, bindings: [DECODER_EEL_BINDING_LEFT] } as JsonObject;
    const mismatch = await beginAdvisorBinding();
    reconnectDecoderFixture(
      mismatch.harness,
      'CHR-019',
      forged,
      { actorVisibilityRevision: 0, projectionRevision: 2, stateRevision: 2 },
      mismatch.receipt,
    );
    expect(mismatch.harness.states.at(-1)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.bindings' },
    });
  });
});

describe('MANUAL Advisor intelligence floor projection and transport', () => {
  it('accepts pending and committed projections without a RANDOM identity', async () => {
    expect(
      await decodeProjectionFixture('CHR-041', decoderManualFloorProjection(), [
        'CHR-041::CTA::004',
      ]),
    ).toMatchObject({
      kind: 'ready',
      snapshot: {
        projection: {
          compositionDraftRevision: 1,
          diceInputModeSnapshot: 'MANUAL',
          trogrSuppressionState: {
            minimumIOrNull: null,
            rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
            rollReceiptIdOrNull: null,
            rollRequestIdOrNull: 'manual-floor-pending-b-request',
            suppressionBOrNull: null,
          },
        },
      },
    });
    expect(
      await decodeProjectionFixture(
        'CHR-041',
        decoderManualFloorProjection({ acknowledged: true, committed: true }),
      ),
    ).toMatchObject({
      kind: 'ready',
      snapshot: {
        availableActionKeys: [],
        projection: {
          acknowledged: true,
          advisorSlotsAndSkills: {
            selectedSkills: [
              { skillId: 'ACROBATICS', slotCost: 7, targetBonus: 6 },
              { skillId: 'THIEVERY', slotCost: 1, targetBonus: 1 },
            ],
          },
          trogrSuppressionState: {
            minimumIOrNull: 2,
            rollReceiptIdOrNull: 'manual-floor-b-receipt',
            suppressionBOrNull: 1,
          },
        },
      },
    });
    expect(
      await decodeProjectionFixture(
        'CHR-041',
        decoderManualFloorProjection({ suppressed: false }),
        ['CHR-041::CTA::004'],
      ),
    ).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.availableActionKeys' },
    });
  });

  it('sends one MANUAL face and restores its B receipt without another roll', async () => {
    const harness = await connectDecoderFixture('CHR-041', decoderManualFloorProjection(), [
      'CHR-041::CTA::004',
    ]);
    const { advisorDrafts, connection, socket, states } = harness;
    expect(states.at(-1)).toMatchObject({ kind: 'ready' });
    expect(advisorDrafts.at(-1)).toBeNull();
    const wireCount = socket.sent.length;
    expect(connection.requestFormAction('CHR-041::CTA::004', null).ok).toBe(false);
    expect(socket.sent).toHaveLength(wireCount);
    expect(connection.requestFormAction('CHR-041::CTA::004', 2)).toEqual({ ok: true });
    const command = decoderCommand(socket);
    expect(command.workflowCommandId).toBe('UI-CMD-CHAR-CREATION-ROLL-COMMIT');
    expect(command.payload).toEqual({
      advisorInstanceDraftId: 'free-advisor-instance',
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
    expect(command.payload).not.toHaveProperty('randomSequenceId');

    const receipt = decoderManualFloorReceipt(command);
    const destination = decoderManualFloorProjection({
      commandId: command.commandId,
      committed: true,
    });
    const resumed = reconnectDecoderFixture(
      harness,
      'CHR-041',
      destination,
      receipt.revisions,
      receipt,
      ['CHR-041::CTA::001', 'CHR-041::CTA::002'],
    );
    const restored = states.at(-1);
    if (restored?.kind !== 'ready') throw new Error('MANUAL B destination was not restored');
    expect(restored.snapshot.projection).not.toHaveProperty('randomSequenceId');
    expect(restored.snapshot).toMatchObject({
      formId: 'CHR-041',
      projection: {
        commandId: command.commandId,
        compositionDraftRevision: 1,
        draftRevision: 10,
        trogrSuppressionState: {
          minimumIOrNull: 2,
          rollPurpose: 'FUTURE_MINIMUM_INTELLIGENCE',
          rollReceiptIdOrNull: 'manual-floor-b-receipt',
          rollRequestIdOrNull: 'manual-floor-pending-b-request',
          suppressionBOrNull: 1,
        },
      },
      revisions: receipt.revisions,
    });
    expect(restored.snapshot.availableActionKeys).not.toContain('CHR-041::CTA::004');
    expect(resumed.sent).toHaveLength(1);
  });

  it('rejects a forged RANDOM identity in the B receipt', async () => {
    const { connection, socket, states } = await connectDecoderFixture(
      'CHR-041',
      decoderManualFloorProjection(),
      ['CHR-041::CTA::004'],
    );
    expect(connection.requestFormAction('CHR-041::CTA::004', 2)).toEqual({ ok: true });
    const command = decoderCommand(socket);
    const receipt = decoderManualFloorReceipt(command);
    const forged = {
      ...receipt,
      result: { ...receipt.result, randomSequenceId: 'forged-random-sequence' },
    };
    socket.message(decoderTerminalText(forged));
    expect(states.at(-1)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.receipt.result.randomSequenceId' },
    });
  });

  it('rejects a changed B replay instead of replacing the durable result', async () => {
    const { connection, socket, states } = await connectDecoderFixture(
      'CHR-041',
      decoderManualFloorProjection(),
      ['CHR-041::CTA::004'],
    );
    expect(connection.requestFormAction('CHR-041::CTA::004', 2)).toEqual({ ok: true });
    const command = decoderCommand(socket);
    const receipt = decoderManualFloorReceipt(command);
    socket.message(decoderTerminalText(receipt));
    expect(states.at(-1)?.kind).toBe('ready');
    const changed = {
      ...structuredClone(receipt),
      result: { ...receipt.result, minimumI: 16 },
    };
    const wireCount = socket.sent.length;
    socket.message(decoderTerminalText(changed, true));
    expect(states.at(-1)).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.receipt.receiptId' },
    });
    expect(socket.sent).toHaveLength(wireCount + 1);
  });

  it('rejects mixed identities and malformed suppression fields', async () => {
    const cases: readonly (readonly [string, (projection: Record<string, unknown>) => void])[] = [
      [
        'randomSequenceId',
        (projection) => {
          projection['randomSequenceId'] = 'forged-random-sequence';
        },
      ],
      [
        'compositionDraftRevision',
        (projection) => {
          delete projection['compositionDraftRevision'];
        },
      ],
      [
        'trogrSuppressionState.rollPurpose',
        (projection) => {
          delete objectValue(projection['trogrSuppressionState'], 'suppression')['rollPurpose'];
        },
      ],
      [
        'trogrSuppressionState.availabilityTrace',
        (projection) => {
          objectValue(projection['trogrSuppressionState'], 'suppression')['availabilityTrace'] = [];
        },
      ],
      [
        'trogrSuppressionState.rollRequestIdOrNull',
        (projection) => {
          objectValue(projection['trogrSuppressionState'], 'suppression')['rollRequestIdOrNull'] =
            null;
        },
      ],
      [
        'trogrSuppressionState.suppressionBOrNull',
        (projection) => {
          objectValue(projection['trogrSuppressionState'], 'suppression')['rollReceiptIdOrNull'] =
            'early-receipt';
        },
      ],
      [
        'iwRollReceiptIds',
        (projection) => {
          const ids = projection['iwRollReceiptIds'];
          if (!Array.isArray(ids)) throw new Error('missing MANUAL I/W receipt IDs');
          ids[0] = null;
        },
      ],
    ];
    for (const [path, mutate] of cases) {
      const projection = mutableProjection(decoderManualFloorProjection());
      mutate(projection);
      expect(
        await decodeProjectionFixture('CHR-041', projection as JsonObject, ['CHR-041::CTA::004']),
        path,
      ).toMatchObject({
        kind: 'protocol-error',
        refusal: { path: `$.presentation.base.roleFilteredPayload.${path}` },
      });
    }
    const random = mutableProjection(decoderChr041Projection());
    random['compositionDraftRevision'] = 1;
    expect(await decodeProjectionFixture('CHR-041', random as JsonObject)).toMatchObject({
      kind: 'protocol-error',
      refusal: {
        path: '$.presentation.base.roleFilteredPayload.compositionDraftRevision',
      },
    });
  });

  it('rejects an I/W request that reuses its receipt ID', async () => {
    const projection = mutableProjection(decoderManualFloorProjection());
    const requests = projection['iwRollRequestIds'] as JsonValue[] | undefined;
    const receipts = projection['iwRollReceiptIds'] as JsonValue[] | undefined;
    if (!Array.isArray(requests) || !Array.isArray(receipts)) {
      throw new Error('missing MANUAL I/W identities');
    }
    const requestId = requests[0];
    if (typeof requestId !== 'string') throw new Error('missing first MANUAL I/W request ID');
    receipts[0] = requestId;
    expect(
      await decodeProjectionFixture('CHR-041', projection as JsonObject, ['CHR-041::CTA::004']),
    ).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.iwRollReceiptIds' },
    });
  });

  it('rejects duplicated MANUAL I/W receipt identities', async () => {
    const projection = mutableProjection(decoderManualFloorProjection());
    const ids = projection['iwRollReceiptIds'];
    if (!Array.isArray(ids) || typeof ids[0] !== 'string') {
      throw new Error('missing MANUAL I/W receipt IDs');
    }
    ids[1] = ids[0];
    expect(
      await decodeProjectionFixture('CHR-041', projection as JsonObject, ['CHR-041::CTA::004']),
    ).toMatchObject({
      kind: 'protocol-error',
      refusal: { path: '$.presentation.base.roleFilteredPayload.iwRollReceiptIds' },
    });
  });
});

describe('CHR-041 Advisor local selection and checkpoint replay', () => {
  it('adds and removes exact skills wire-free, checkpoints once, and resumes the host snapshot', async () => {
    const harness = await connectDecoderFixture('CHR-041', decoderChr041Projection());
    const { advisorDrafts, connection, socket, states } = harness;
    const wireCount = socket.sent.length;
    expect(connection.requestFormAction('CHR-041::CTA::001').ok).toBe(false);
    expect(connection.replaceAdvisorSkillCandidate('ACROBATICS', 6).ok).toBe(false);
    expect(connection.replaceAdvisorSkillCandidate('ACROBATICS', 5)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-041::CTA::002')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);
    expect(advisorDrafts.at(-1)).toMatchObject({
      selectedSkills: [{ skillId: 'ACROBATICS', slotCost: 5, targetBonus: 5 }],
      selectionValidation: { kind: 'EXACT', requiredSlotCount: 5, usedSlotCount: 5 },
    });
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { availableActionKeys: ['CHR-041::CTA::001'], revisions: REVISIONS },
    });

    expect(connection.replaceAdvisorSkillCandidate('ACROBATICS', 5)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-041::CTA::002')).toEqual({ ok: true });
    expect(advisorDrafts.at(-1)).toMatchObject({
      selectedSkills: [],
      selectionValidation: { kind: 'UNDERFILLED', missingSlotCount: 5 },
    });
    expect(connection.requestFormAction('CHR-041::CTA::001').ok).toBe(false);
    expect(connection.replaceAdvisorSkillCandidate('ACROBATICS', 5)).toEqual({ ok: true });
    expect(connection.requestFormAction('CHR-041::CTA::002')).toEqual({ ok: true });
    expect(socket.sent).toHaveLength(wireCount);

    expect(connection.requestFormAction('CHR-041::CTA::001')).toEqual({ ok: true });
    const command = decoderCommand(socket);
    expect(command.payload).toEqual({
      advisorInstanceDraftId: 'free-advisor-instance',
      characterDraftId: CHARACTER_DRAFT_ID,
      draftRevision: 9,
      randomSequenceId: DECODER_ADVISOR_SEQUENCE_ID,
      selectedSkills: [{ skillId: 'ACROBATICS', targetBonus: 5 }],
      sourceFormId: 'CHR-041',
      stage: 'SYMBIONTS',
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    });
    const receipt = decoderSymbiontReceipt(command, 'free-advisor-checkpoint-receipt', {
      advisorInstanceDraftId: 'free-advisor-instance',
      effectsActive: true,
      learnedSkills: [{ bonus: 5, skillKey: 'ACROBATICS', slotCost: 5 }],
      nextFormId: 'CHR-019',
      requiredSlotCount: 5,
      selectedSkills: [{ skillId: 'ACROBATICS', targetBonus: 5 }],
      sourceFormId: 'CHR-041',
      usedSlotCount: 5,
    });
    const resumed = reconnectDecoderFixture(
      harness,
      'CHR-019',
      decoderChr019Projection('ADVISER', command.commandId),
      receipt.revisions,
      receipt,
    );
    expect(states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: {
        formId: 'CHR-019',
        projection: { commandId: command.commandId, speciesKeys: ['ADVISER'] },
        revisions: receipt.revisions,
      },
    });
    expect(advisorDrafts.at(-1)).toBeNull();
    expect(resumed.sent).toHaveLength(1);
  });
});

describe('post-save command and navigation correlation', () => {
  it('edits cold provisional identity only with an exact host-signed identity scope', async () => {
    const scope = {
      contextId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sourceFormId: 'CHR-001',
      characterDraftId: CHARACTER_DRAFT_ID,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
    };
    const projection = {
      name: 'Вариант',
      age: null,
      sex: null,
      massKg: null,
      description: 'Описание',
      artAssetKeyOrLocalFile: null,
      anatomyProfile: 'STANDARD_HUMANOID',
      characterDraftId: CHARACTER_DRAFT_ID,
      wizardCheckpointId: WIZARD_CHECKPOINT_ID,
      commandId: null,
      draftRevision: 0,
      massApprovalStatus: 'PENDING_GM',
      identityDraftScope: scope,
    };
    const h = await connectDecoderFixture('CHR-001', projection, []);
    expect(h.states.at(-1)?.kind).toBe('ready');
    expect(
      h.connection.replaceIdentityDraft({
        name: 'Вариант',
        age: 30,
        sex: 'MALE',
        massKg: 70,
        description: 'Описание',
        artAssetKeyOrLocalFile: null,
      }),
    ).toEqual({ ok: true });
    expect(JSON.parse(h.socket.sent.at(-1)!) as unknown).toMatchObject({
      messageType: 'character.identity-draft.replace',
      scope,
      values: { name: 'Вариант', age: 30, sex: 'MALE', massKg: 70 },
    });
    for (const changed of [
      { ...scope, characterDraftId: 'foreign' },
      { ...scope, wizardCheckpointId: 'other' },
      { ...scope, contextId: null },
      { ...scope, privateRule: 'CORE-159' },
    ]) {
      const bad = await connectDecoderFixture(
        'CHR-001',
        { ...projection, identityDraftScope: changed },
        [],
      );
      expect(bad.states.at(-1)?.kind).toBe('protocol-error');
    }
  });
  const common = {
    postSaveScopeId: 'post-save-scope',
    sourceBindingHash: 'a'.repeat(64),
    sourceEntityId: CHARACTER_DRAFT_ID,
  };
  const postRevisions = { stateRevision: 10, projectionRevision: 15, actorVisibilityRevision: 0 };
  const restore = {
    ...common,
    checkpointOwnerId: CHARACTER_DRAFT_ID,
    checkpointEntityKind: 'CHARACTER_DRAFT',
    lastCompleteCheckpointId: WIZARD_CHECKPOINT_ID,
    checkpointRevision: 4,
    branchCacheHashOrNull: 'b'.repeat(64),
    randomReceiptIds: ['old-roll'],
    resumeFormId: 'CHR-010',
    restoreReceiptIdOrNull: null,
    corruptTailIgnored: false,
    restoreStatus: 'READY',
    commandId: 'old-command',
  } as const;
  function restored(command: DecoderWorkflowCommand): CommandReceipt {
    return {
      commandId: command.commandId,
      receiptId: 'restore-receipt',
      revisions: postRevisions,
      result: {
        ...common,
        stage: 'LOCAL_CHARACTER_POST_SAVE',
        variant: 'RESTORE',
        sourceFormId: 'APP-009',
        sourceRevisions: postRevisions,
        nextFormId: 'CHR-010',
        targetEntityId: CHARACTER_DRAFT_ID,
        targetRevisions: REVISIONS,
        localMetadataRevision: null,
        createdVariantUuidOrNull: null,
        downloadOrNull: null,
        restoredCheckpointOrNull: {
          ownerId: CHARACTER_DRAFT_ID,
          ownerDeviceId: '123e4567-e89b-42d3-a456-426614174000',
          corruptTailIgnored: true,
          restoreStatus: 'CORRUPT',
          checkpointId: WIZARD_CHECKPOINT_ID,
          checkpointRevision: 4,
          checkpointSha256: 'c'.repeat(64),
          layerFormIds: [],
          resumeFormId: 'CHR-010',
        },
      },
    };
  }
  it('adopts lower creation revisions only after the matching restore receipt and destination', async () => {
    const h = await connectDecoderFixture('APP-009', restore, undefined, {
      revisions: postRevisions,
    });
    expect(h.states.at(-1)?.kind).toBe('ready');
    expect(h.connection.requestFormAction('APP-009::CTA::003')).toEqual({ ok: true });
    const command = decoderCommand(h.socket);
    expect(command.payload).toEqual({
      ...common,
      stage: 'LOCAL_CHARACTER_POST_SAVE',
      variant: 'RESTORE',
      sourceFormId: 'APP-009',
      expectedMetadataRevisionOrNull: null,
    });
    expect(h.states.at(-1)).toMatchObject({ kind: 'ready', snapshot: { availableActionKeys: [] } });
    expect(h.connection.submitPostSave('RESTORE').ok).toBe(false);
    h.socket.message(decoderTerminalText(restored(command)));
    h.socket.message(
      decoderSnapshotText(
        'CHR-010',
        CHR_010_PROJECTION,
        { correlationId: command.commandId, reason: 'COMMAND_DESTINATION' },
        REVISIONS,
      ),
    );
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CHR-010', revisions: REVISIONS },
    });
  });
  it.each(['missing-receipt', 'wrong-correlation', 'wrong-device', 'wrong-checkpoint'] as const)(
    'rejects restored scope replacement with %s',
    async (mutation) => {
      const h = await connectDecoderFixture('APP-009', restore, undefined, {
        revisions: postRevisions,
      });
      h.connection.submitPostSave('RESTORE');
      const command = decoderCommand(h.socket),
        r = restored(command);
      if (mutation !== 'missing-receipt') {
        const result = r.result;
        h.socket.message(
          decoderTerminalText(
            mutation === 'wrong-device'
              ? {
                  ...r,
                  result: {
                    ...result,
                    restoredCheckpointOrNull: {
                      ...(result['restoredCheckpointOrNull'] as JsonObject),
                      ownerDeviceId: 'other-device',
                    },
                  },
                }
              : r,
          ),
        );
      }
      h.socket.message(
        decoderSnapshotText(
          'CHR-010',
          mutation === 'wrong-checkpoint'
            ? { ...CHR_010_PROJECTION, wizardCheckpointId: 'other' }
            : CHR_010_PROJECTION,
          {
            correlationId: mutation === 'wrong-correlation' ? 'other' : command.commandId,
            reason: 'COMMAND_DESTINATION',
          },
          REVISIONS,
        ),
      );
      expect(h.states.at(-1)?.kind).toBe('protocol-error');
    },
  );
  it('reconciles the same restore receipt after a lost destination without rolling again', async () => {
    const h = await connectDecoderFixture('APP-009', restore, undefined, {
      revisions: postRevisions,
    });
    expect(h.connection.submitPostSave('RESTORE')).toEqual({ ok: true });
    const r = restored(decoderCommand(h.socket));
    h.socket.message(decoderTerminalText(r));
    const resumed = reconnectDecoderFixture(h, 'CHR-010', CHR_010_PROJECTION, REVISIONS, r);
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CHR-010', revisions: REVISIONS },
    });
    expect(resumed.sent).toHaveLength(1);
  });
  const exporting = {
    ...common,
    ownerContext: 'PLAYER_LOCAL',
    sourceKind: 'LOCAL_FINAL',
    originFormId: 'CHR-040',
    returnFormId: 'CHR-040',
    activeLocalOwnerIdOrNull: '123e4567-e89b-42d3-a456-426614174000',
    masterAuthorityRevisionOrNull: null,
    sourceSnapshotId: 'final-receipt',
    sourceUuid: CHARACTER_DRAFT_ID,
    schemaVersion: 1,
    baselineVersion: 'sha256:baseline',
    checksum: 'd'.repeat(64),
    provenance: {
      registryVersion: '1.2',
      catalogVersion: '1.2',
      builtAgainstTuple: 'Rules v1.6',
      sourceUuid: CHARACTER_DRAFT_ID,
      sourceSnapshotId: 'final-receipt',
      metadataRevision: 0,
      sourceChecksum: 'e'.repeat(64),
      finalSaveReceiptId: 'final-receipt',
      finalSnapshotVersion: 30,
    },
    localMetadataRevision: 0,
    metadata: { name: 'Герой', description: null, artAssetKeyOrLocalFile: null },
    stateRevision: 10,
    projectionRevision: 15,
  } as const;
  it.each(['destination', 'reconnect'] as const)(
    'downloads exact receipt bytes once after %s, despite receipt replay',
    async (delivery) => {
      const onDownload = vi.fn();
      const h = await connectDecoderFixture('APP-010', exporting, undefined, {
        revisions: postRevisions,
        onDownload,
      });
      expect(h.states.at(-1)?.kind).toBe('ready');
      expect(h.connection.submitPostSave('EXPORT')).toEqual({ ok: true });
      const command = decoderCommand(h.socket);
      const download = {
        fileName: 'character.json',
        mediaType: 'application/json',
        contentText: '{"name":"Герой"}\n',
        bytesSha256: 'f'.repeat(64),
      };
      const r: CommandReceipt = {
        commandId: command.commandId,
        receiptId: 'export-receipt',
        revisions: postRevisions,
        result: {
          ...common,
          stage: 'LOCAL_CHARACTER_POST_SAVE',
          variant: 'EXPORT',
          sourceFormId: 'APP-010',
          sourceRevisions: postRevisions,
          nextFormId: 'APP-010',
          targetEntityId: CHARACTER_DRAFT_ID,
          targetRevisions: postRevisions,
          localMetadataRevision: 0,
          createdVariantUuidOrNull: null,
          restoredCheckpointOrNull: null,
          downloadOrNull: download,
        },
      };
      h.socket.message(decoderTerminalText(r));
      h.socket.message(decoderTerminalText(r, true));
      expect(onDownload).not.toHaveBeenCalled();
      const finalSocket =
        delivery === 'reconnect'
          ? reconnectDecoderFixture(h, 'APP-010', exporting, postRevisions, r, [
              'APP-010::CTA::002',
            ])
          : h.socket;
      if (delivery === 'destination')
        h.socket.message(
          decoderSnapshotText(
            'APP-010',
            exporting,
            { correlationId: command.commandId, reason: 'COMMAND_DESTINATION' },
            postRevisions,
          ),
        );
      expect(h.states.at(-1)?.kind).toBe('ready');
      expect(onDownload).toHaveBeenCalledExactlyOnceWith(download);
      finalSocket.message(decoderTerminalText(r, true));
      expect(h.states.at(-1)?.kind).toBe('protocol-error');
      expect(onDownload).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects changed replay and stale same-scope navigation', async () => {
    const h = await connectDecoderFixture('APP-009', restore, undefined, {
      revisions: postRevisions,
    });
    h.connection.submitPostSave('RESTORE');
    const r = restored(decoderCommand(h.socket));
    h.socket.message(decoderTerminalText(r));
    h.socket.message(decoderTerminalText({ ...r, receiptId: 'changed' }, true));
    expect(h.states.at(-1)?.kind).toBe('protocol-error');
    const saved = {
      ...common,
      characterDraftId: CHARACTER_DRAFT_ID,
      lastCompleteCheckpointId: WIZARD_CHECKPOINT_ID,
      lastCompleteCheckpointRevision: 4,
      resumeFormId: 'CHR-010',
      branchCacheHash: 'b'.repeat(64),
      randomReceiptIds: ['old-roll'],
      corruptTailIgnored: false,
      restoreStatus: 'READY',
      draftRevision: 10,
      commandId: 'old-command',
    };
    const n = await connectDecoderFixture('CHR-026', saved, undefined, {
      revisions: postRevisions,
    });
    expect(n.connection.requestFormAction('CHR-026::CTA::001')).toEqual({ ok: true });
    const intent = JSON.parse(n.socket.sent.at(-1)!) as { navigationRequestId: string };
    n.socket.message(
      decoderSnapshotText(
        'APP-009',
        restore,
        { correlationId: intent.navigationRequestId, reason: 'FORM_ACTION' },
        postRevisions,
      ),
    );
    expect(n.states.at(-1)?.kind).toBe('protocol-error');
  });
  it('opens only a signed owned library row with selected binding index zero', async () => {
    const library = {
      campaignAuthority: false,
      draftCharacterIds: [CHARACTER_DRAFT_ID],
      finalCharacterIds: [],
      libraryEntries: [
        {
          localCharacterId: CHARACTER_DRAFT_ID,
          lifecycleState: 'DRAFT',
          name: 'Черновик',
          selectionFormId: 'CHR-026',
        },
      ],
      handoffIdOrNull: null,
      handoffReceiptIdOrNull: null,
      launchContext: 'PLAYER_MENU',
      localCharacterLibraryRevision: 1,
      localOwnerIdOrNull: null,
      projectionRevision: 15,
      returnContext: 'PLAYER_MENU',
      stateRevision: 10,
    };
    const h = await connectDecoderFixture('APP-004', library, undefined, {
      revisions: postRevisions,
    });
    expect(h.states.at(-1)?.kind).toBe('ready');
    expect(h.connection.selectLibraryCharacter('foreign').ok).toBe(false);
    expect(h.connection.selectLibraryCharacter(CHARACTER_DRAFT_ID)).toEqual({ ok: true });
    const intent = JSON.parse(h.socket.sent.at(-1)!) as { navigationRequestId: string };
    expect(intent).toMatchObject({
      routeTemplate: '/player/characters/:localCharacterId/create/chr-026',
      bindings: [{ parameterIndex: 0, source: 'client-selected', value: CHARACTER_DRAFT_ID }],
    });
    const saved = {
      ...common,
      characterDraftId: CHARACTER_DRAFT_ID,
      lastCompleteCheckpointId: WIZARD_CHECKPOINT_ID,
      lastCompleteCheckpointRevision: 4,
      resumeFormId: 'CHR-010',
      branchCacheHash: 'b'.repeat(64),
      randomReceiptIds: [],
      corruptTailIgnored: false,
      restoreStatus: 'READY',
      draftRevision: 10,
      commandId: 'old-command',
    };
    h.socket.message(
      decoderSnapshotText(
        'CHR-026',
        saved,
        { correlationId: intent.navigationRequestId, reason: 'ADDRESSABLE_ROUTE' },
        REVISIONS,
      ),
    );
    expect(h.states.at(-1)).toMatchObject({
      kind: 'ready',
      snapshot: { formId: 'CHR-026', revisions: REVISIONS },
    });
  });
});

describe('APP-004 web protocol vocabulary', () => {
  it('accepts only the exact unbound APP-004 route shape', () => {
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm('APP-004', 'screen', '/player/characters', []),
    ).toBe(true);
    expect(WEB_PROTOCOL_VOCABULARY.isPresentedForm('APP-004', 'screen', '/player', [])).toBe(false);
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm('APP-004', 'screen', '/player/characters', [
        { parameterIndex: 0, source: 'executor-allocated', value: 'character' },
      ]),
    ).toBe(false);
  });

  it('recognizes source-declared APP-004 keys without inventing another key', () => {
    for (let index = 1; index <= 10; index += 1) {
      const actionKey = `APP-004::CTA::${String(index).padStart(3, '0')}`;
      expect(WEB_PROTOCOL_VOCABULARY.isFormActionKey('APP-004', actionKey), actionKey).toBe(true);
    }
    expect(WEB_PROTOCOL_VOCABULARY.isFormActionKey('APP-004', 'APP-004::CTA::011')).toBe(false);
  });
});

describe('CHR-010 web protocol vocabulary', () => {
  it('accepts only the inherited character binding and exact route', () => {
    const binding = [
      {
        parameterIndex: 0,
        source: 'inherited' as const,
        value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      },
    ];
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm(
        'CHR-010',
        'screen',
        '/player/characters/:localCharacterId/create/chr-010',
        binding,
      ),
    ).toBe(true);
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm(
        'CHR-010',
        'screen',
        '/player/characters/:localCharacterId/create/chr-010',
        [{ ...binding[0]!, source: 'executor-allocated' }],
      ),
    ).toBe(false);
  });

  it('recognizes six source actions and the implemented workflow vocabulary', () => {
    for (let index = 1; index <= 6; index += 1) {
      const actionKey = `CHR-010::CTA::${String(index).padStart(3, '0')}`;
      expect(WEB_PROTOCOL_VOCABULARY.isFormActionKey('CHR-010', actionKey), actionKey).toBe(true);
    }
    expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId('UI-CMD-CHAR-WIZARD-CHECKPOINT')).toBe(true);
    expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId('UI-CMD-CHAR-CREATION-SET-DECIDE')).toBe(
      true,
    );
    expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId('UI-CMD-CAMPAIGN-CREATE')).toBe(true);
    for (const workflow of [
      'UI-CMD-CAMPAIGN-READY-SET',
      'UI-CMD-CAMPAIGN-INITIAL-TIME-SET',
      'UI-CMD-CAMPAIGN-START',
    ])
      expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId(workflow)).toBe(true);
    for (const workflow of [
      'UI-CMD-CAMPAIGN-SETTINGS-SET',
      'UI-CMD-CAMPAIGN-CAPACITY-SET',
      'UI-CMD-MASTER-PASSWORD-CHANGE',
      'UI-CMD-CAMPAIGN-PAUSE-SET',
      'UI-CMD-CLIENT-DISCONNECT',
      'UI-CMD-CAMPAIGN-FINISH',
    ]) {
      expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId(workflow), workflow).toBe(true);
      expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId(`${workflow}-EXTRA`)).toBe(false);
    }
    expect(WEB_PROTOCOL_VOCABULARY.isWorkflowCommandId('unknown_command')).toBe(false);
  });
});

describe('SET-DECIDE web protocol vocabulary', () => {
  const binding = [
    {
      parameterIndex: 0,
      source: 'inherited' as const,
      value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    },
  ];

  it.each([
    ['CHR-016', '/player/characters/:localCharacterId/create/chr-016', 4],
    ['CHR-036', '/player/characters/:localCharacterId/create/chr-036', 5],
    ['CHR-002', '/player/characters/:localCharacterId/create/chr-002', 5],
  ] as const)(
    'accepts only the exact inherited %s route and source actions',
    (formId, route, count) => {
      expect(WEB_PROTOCOL_VOCABULARY.isPresentedForm(formId, 'screen', route, binding)).toBe(true);
      expect(
        WEB_PROTOCOL_VOCABULARY.isPresentedForm(formId, 'screen', route, [
          { ...binding[0]!, source: 'executor-allocated' },
        ]),
      ).toBe(false);
      for (let index = 1; index <= count; index += 1) {
        const actionKey = `${formId}::CTA::${String(index).padStart(3, '0')}`;
        expect(WEB_PROTOCOL_VOCABULARY.isFormActionKey(formId, actionKey), actionKey).toBe(true);
      }
      expect(
        WEB_PROTOCOL_VOCABULARY.isFormActionKey(
          formId,
          `${formId}::CTA::${String(count + 1).padStart(3, '0')}`,
        ),
      ).toBe(false);
    },
  );
});

describe('STAT_ROLLS set-decision web protocol vocabulary', () => {
  const binding = [
    {
      parameterIndex: 0,
      source: 'inherited' as const,
      value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    },
  ];

  it.each(['CHR-005', 'CHR-006', 'CHR-007', 'CHR-008'] as const)(
    'accepts only the inherited %s screen route',
    (formId) => {
      expect(
        WEB_PROTOCOL_VOCABULARY.isPresentedForm(
          formId,
          'screen',
          `/player/characters/:localCharacterId/create/${formId.toLowerCase()}`,
          binding,
        ),
      ).toBe(true);
      expect(
        WEB_PROTOCOL_VOCABULARY.isPresentedForm(
          formId,
          'screen',
          `/player/characters/:localCharacterId/create/${formId.toLowerCase()}`,
          [],
        ),
      ).toBe(false);
    },
  );

  it('accepts CHR-028 only as an unbound dialog', () => {
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm('CHR-028', 'dialog', '@dialog/chr-028', []),
    ).toBe(true);
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm('CHR-028', 'screen', '@dialog/chr-028', []),
    ).toBe(false);
    expect(
      WEB_PROTOCOL_VOCABULARY.isPresentedForm('CHR-028', 'dialog', '@dialog/chr-028', binding),
    ).toBe(false);
  });
});

describe('STAT_ASSIGNMENT web protocol vocabulary', () => {
  const binding = [
    {
      parameterIndex: 0,
      source: 'inherited' as const,
      value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    },
  ];

  it.each([
    ['CHR-009', 3],
    ['CHR-011', 5],
    ['CHR-012', 3],
  ] as const)('accepts only the inherited %s route and source actions', (formId, count) => {
    const route = `/player/characters/:localCharacterId/create/${formId.toLowerCase()}`;
    expect(WEB_PROTOCOL_VOCABULARY.isPresentedForm(formId, 'screen', route, binding)).toBe(true);
    expect(WEB_PROTOCOL_VOCABULARY.isPresentedForm(formId, 'screen', route, [])).toBe(false);
    for (let index = 1; index <= count; index += 1) {
      const actionKey = `${formId}::CTA::${String(index).padStart(3, '0')}`;
      expect(WEB_PROTOCOL_VOCABULARY.isFormActionKey(formId, actionKey), actionKey).toBe(true);
    }
  });
});
