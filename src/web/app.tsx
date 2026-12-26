import type { JsonObject } from '@shared/wire-protocol.js';
import { EnemyAuthoringContent } from './forms/enm/enemy-authoring-content.js';
import { ENEMY_STAGE_FORMS, isEnemyAuthoringForm } from '@shared/enemy-authoring.js';
import { MONSTER_STAT_DRAFT_ACTIONS } from '@shared/monster-stat-roll.js';
import { EnemyLibraryContent } from './forms/enm/enemy-library-content.js';
import { isEnemyLibraryForm } from '@shared/enemy-library.js';
import {
  isNpcControlForm,
  type NpcControlPresentation,
  type NpcInputBufferState,
} from './forms/npc/npc-application.js';
import {
  NpcIdentityFields,
  NpcSchemaFields,
  NpcStatsFields,
  NpcSymbiontsFields,
  NpcSkillsFields,
  NpcInventoryFields,
  NpcInitialStateFields,
} from './forms/npc/npc-editor-fields.js';
import type { NpcContinuationDraft } from './forms/npc/npc-presentation.js';
import { NpcEffectPreparationFields } from './forms/npc/npc-effect-preparation-fields.js';
import { NpcPoisonModeFields, NpcPoisonCoatingFields } from './forms/npc/npc-poison-fields.js';
import {
  NpcLibraryContent,
  NpcSheetContent,
  NpcHistoryContent,
  NpcFinalReviewContent,
} from './forms/npc/npc-library-content.js';
import { CampaignPeerConnection } from './forms/net/campaign-peer-connection.js';
import type { CampaignPeerStateV3Message } from '@shared/campaign-lifecycle.js';
import { isCampaignLifecycleForm } from '@shared/campaign-lifecycle.js';
import { CampaignSettingsVisit } from './forms/cmp/campaign-checkpoint-history.js';
import {
  CampaignArchiveConfirmationFields,
  CampaignFinishFields,
  CampaignLifecycleFields,
  type CampaignLifecycleEditor,
} from './forms/cmp/campaign-lifecycle-fields.js';
import { isCampaignOwnerProjection } from '@shared/campaign-lobby-presentation.js';
import { isCampaignLobbyGmForm, type InitialCampaignTimeInput } from '@shared/campaign-lobby.js';
import { gmImportProjectionValue, isGmImportForm, GM_LINK_COMMANDS } from '@shared/gm-import.js';
import { GmImportFields } from './forms/chr/gm-import-fields.js';
import type { NetworkGmRequestDraftClientState } from './ws-client.js';
import {
  CampaignLobbyFields,
  CampaignOwnerFields,
  AdmissionGmFields,
  ImportedReviewQueue,
  AdmissionOwnerFields,
  ImportedOwnerFields,
} from './forms/net/admission-fields.js';
import { importPeerCurrentValue, localImportDeliveryValue } from '@shared/import-recipient.js';
import {
  isAdmissionGmForm,
  isAdmissionOwnerForm,
} from '@shared/campaign-admission-presentation.js';
import { CreationValidationFields } from './forms/chr/creation-validation-fields.js';
import {
  CampaignCreationFields,
  type CampaignDraftClientState,
} from './forms/cmp/campaign-create-fields.js';
import { isCampaignCreationForm } from './forms/cmp/campaign-create.js';
import {
  CampaignArchiveFields,
  isArchiveSelectionAction,
  isCampaignArchiveScreen,
} from './forms/cmp/campaign-archive-fields.js';
import {
  NetworkFields,
  NetworkGmRequestFields,
  type NetworkDraftClientState,
} from './forms/net/network-fields.js';
import { isNetworkApplicationForm } from './forms/net/network-application.js';
import { PostSaveFields, downloadPostSaveFile } from './forms/chr/post-save-fields.js';
import { isPostSaveForm } from './forms/chr/post-save.js';
import { CreationCorrectionFields } from './forms/chr/creation-correction-fields.js';
import { CORRECTION_COMMANDS } from './forms/chr/creation-correction.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS } from '@generated/types/local-character-portraits.js';

import { CHARACTER_ART_ACCEPT, characterArtFromFile } from './character-art.js';
import { availableFormActions } from './forms/index.js';
import {
  CHR_041_INTELLIGENCE_FLOOR_ACTION_KEY,
  isAdvisorSkillSlots,
} from './forms/chr/random-symbionts.js';
import {
  CHR_017_MANUAL_CARD_ACTION_KEY,
  CHR_018_MANUAL_BINDING_ACTION_KEY,
  CHR_041_MANUAL_IW_ACTION_KEY,
  isManualChr017Projection,
} from './forms/chr/manual-symbionts.js';
import { ManualAdvisorIwFields, ManualSymbiontFields } from './forms/chr/manual-symbiont-fields.js';
import { ArmorBundleFields } from './forms/chr/armor-bundle-fields.js';
import { CHR_021_ROLL_ACTION_KEY } from './forms/chr/armor-bundle.js';
import type { ArmorBundleDraft } from './forms/chr/armor-bundle.js';
import { StartingWeaponFields } from './forms/chr/starting-weapon-fields.js';
import { StartingMoneyFields } from './forms/chr/starting-money-fields.js';
import { FiveStartingPositionsFields } from './forms/chr/five-starting-positions-fields.js';
import {
  CHR_037_EDIT_ACTION_KEY,
  CHR_037_ROLL_ACTION_KEY,
} from './forms/chr/five-starting-positions.js';
import { CHR_038_ROLL_ACTION_KEY } from './forms/chr/starting-money.js';
import {
  InvalidWeaponProfileFields,
  WeaponProfileFields,
} from './forms/chr/weapon-profile-fields.js';
import { CHR_023_SUBMIT_ACTION_KEY } from './forms/chr/weapon-profile.js';
import { CHR_022_ROLL_ACTION_KEY } from './forms/chr/starting-weapon.js';
import type { StartingWeaponDraft } from './forms/chr/starting-weapon.js';
import { flushSync } from 'react-dom';
import { ordinarySeatViewValue } from '@shared/ordinary-seat.js';
import { OrdinarySeatPanel } from './forms/ply/ordinary-seat-panel.js';
import { HostSeatPanel, OwnedFinalSelection } from './forms/ply/host-seat-panel.js';
import type { App004Projection } from './ws-client.js';
import { AtlasForm } from './renderer/atlas-form.js';
import { campaignPeerScope, connectProjection, LOCAL_ROLE_CHOICE_DETAIL } from './ws-client.js';
import type {
  AdvisorSkillSelectionDraft,
  App001Projection,
  CharacterCreationChoiceDraft,
  CharacterCreationRollDraft,
  CharacterSkillCardDraft,
  CharacterSkillSelectionDraft,
  CharacterStatAssignmentDraft,
  CharacterSetDecisionProjection,
  Chr002Projection,
  Chr019Projection,
  Chr003Projection,
  Chr004Projection,
  Chr009Projection,
  Chr010Projection,
  Chr011Projection,
  Chr012Projection,
  Chr013Projection,
  Chr014Projection,
  Chr015Projection,
  Chr016Projection,
  ConfirmedPresentationLayer,
  ConfirmedProjectionSnapshot,
  FormActionRequestResult,
  IdentityDraftClientState,
  IdentityDraftValues,
  ManualCompositionDraft,
  MethodConsequencesProjection,
  MissingSkillPenaltyProjection,
  ModeConsequencesProjection,
  RaceConsequencesPreviewProjection,
  ProjectionConnection,
  RandomSymbiontDraft,
  StatCode,
  StatModifierEffectProjection,
  SymbiontSide,
  SymbioticMonsterSpeciesKey,
  WebClientState,
} from './ws-client.js';

const STAT_CODES = ['S', 'D', 'M', 'Z', 'I', 'W', 'C'] as const satisfies readonly StatCode[];

const LOCAL_CHARACTER_PORTRAIT_ASSET_KEY_SET: ReadonlySet<string> = new Set(
  LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS,
);
const CHR_001_CHECKPOINT_ACTION_KEY = 'CHR-001::CTA::001';
const CHR_020_SIDE_DRAFT_ACTION_KEY = 'CHR-020::CTA::003' as const;
const CHR_020_MONSTER_DRAFT_ACTION_KEY = 'CHR-020::CTA::004' as const;
const SYMBIOTIC_MONSTER_SPECIES = [
  'CHIMERA',
  'PUPPETEER',
  'PLAGUE_DOCTOR',
] as const satisfies readonly SymbioticMonsterSpeciesKey[];

const ART_REFUSAL_MESSAGES = {
  ASSET_NOT_FOUND: 'Выбранная заглушка отсутствует в каталоге хоста.',
  EMPTY_ASSET_KEY: 'Выберите непустой ключ заглушки.',
  FILE_TOO_LARGE: 'Файл превышает допустимый размер 12 МБ.',
  MEDIA_SIGNATURE_MISMATCH: 'Сигнатура файла не совпала с подтверждённым типом PNG или JPEG.',
  NON_CANONICAL_BASE64: 'Хост не смог подтвердить каноническое содержимое файла.',
} as const;

function ConnectionBanner({ state }: { readonly state: WebClientState }): ReactElement {
  switch (state.kind) {
    case 'connecting':
      return (
        <section role="status" data-client-state={state.kind}>
          <h1>Подключение к хосту</h1>
          <p>Снимок APP-001 ещё не получен; обязательные поля не подставляются.</p>
        </section>
      );
    case 'awaiting-snapshot':
      if (state.localHandoff)
        return (
          <section role="status" data-client-state={state.kind}>
            <h1>Передача устройства</h1>
            <p>Ожидание подтверждения хоста.</p>
          </section>
        );
      return (
        <section role="status" data-client-state={state.kind}>
          <h1>Ожидание APP-001</h1>
          <p>session.reconnect отправлен; клиент ждёт проверенную пару хоста.</p>
        </section>
      );
    case 'ready':
      return (
        <section role="status" data-client-state={state.kind}>
          <h1>{state.snapshot.formId} получена от хоста</h1>
          <p>Показана последняя подтверждённая проекция.</p>
        </section>
      );
    case 'navigation-refusal':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>Переход отклонён хостом</h1>
          <pre>{JSON.stringify(state.refusal, null, 2)}</pre>
        </section>
      );
    case 'command-refusal':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>Шаг создания отклонён хостом</h1>
          <pre>{JSON.stringify(state.refusal, null, 2)}</pre>
        </section>
      );
    case 'host-refusal':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>
            {state.checkpointWithdrawn
              ? 'Просмотр снимков недоступен'
              : 'Хост отказал в подключении'}
          </h1>
          {state.checkpointWithdrawn && (
            <p>
              Не удалось подтвердить права мастера или целостность снимков. Обновите страницу для
              повторного входа.
            </p>
          )}
          {state.archiveWithdrawn && (
            <p>Не удалось подтвердить права мастера или целостность архива. Данные скрыты.</p>
          )}
          {state.checkpointWithdrawn ? null : <pre>{JSON.stringify(state.refusal, null, 2)}</pre>}
        </section>
      );
    case 'protocol-error':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>Ошибка wire-протокола</h1>
          <p>{state.detail}</p>
          <pre>{JSON.stringify(state.refusal, null, 2)}</pre>
        </section>
      );
    case 'disconnected':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>Связь с хостом оборвана</h1>
          <p>{state.detail}</p>
          <p>
            {state.checkpointWithdrawn
              ? 'Для просмотра снимков переподключитесь и откройте историю заново.'
              : state.archiveWithdrawn ||
                  (state.snapshot &&
                    isCampaignArchiveScreen(state.snapshot.formId, state.snapshot.projection))
                ? 'Для доступа к архиву переподключитесь и заново выберите кампанию.'
                : state.snapshot === null
                  ? 'Подтверждённые данные APP-001 не были получены.'
                  : 'Последняя подтверждённая проекция оставлена только для чтения.'}
          </p>
        </section>
      );
    case 'client-error':
      return (
        <section role="alert" data-client-state={state.kind}>
          <h1>Веб-клиент не запустился</h1>
          <p>{state.detail}</p>
          <p>Данные APP-001 отсутствуют и не заменены значениями по умолчанию.</p>
        </section>
      );
  }
}

function confirmedSnapshot(state: WebClientState): ConfirmedProjectionSnapshot | null {
  switch (state.kind) {
    case 'ready':
    case 'command-refusal':
    case 'navigation-refusal':
      return state.snapshot;
    case 'disconnected':
    case 'host-refusal':
    case 'protocol-error':
      // The offline reader is bound to the verified local connection, even in the same tab.
      return state.snapshot &&
        isCampaignArchiveScreen(state.snapshot.formId, state.snapshot.projection)
        ? null
        : state.snapshot;
    case 'awaiting-snapshot':
    case 'client-error':
    case 'connecting':
      return null;
  }
}

function displayValue(key: string, value: unknown): string {
  if (
    key === 'artAssetKeyOrLocalFile' &&
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['kind'] === 'local-file'
  ) {
    const localFile = value as Record<string, unknown>;
    return JSON.stringify(
      {
        bytesBase64: '[omitted from presentation]',
        kind: localFile['kind'],
        mediaType: localFile['mediaType'],
      },
      null,
      2,
    );
  }
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function HostProjection({ snapshot }: { readonly snapshot: ConfirmedProjectionSnapshot }) {
  if (
    snapshot.formId === 'CMP-010' ||
    snapshot.projection['localImport'] ||
    snapshot.formId === 'CMP-012' ||
    isGmImportForm(snapshot.formId) ||
    snapshot.formId === 'APP-004' ||
    (snapshot.formId === 'CHR-001' &&
      (Object.hasOwn(snapshot.projection, 'identityDraftScope') ||
        (snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
          snapshot.hostSeat.target.kind === 'CANDIDATE'))) ||
    isPostSaveForm(snapshot.formId) ||
    isCampaignCreationForm(snapshot.formId) ||
    isNpcControlForm(snapshot.formId) ||
    isEnemyLibraryForm(snapshot.formId) ||
    isEnemyAuthoringForm(snapshot.formId) ||
    snapshot.formId === 'NET-017' ||
    isCampaignLobbyGmForm(snapshot.formId) ||
    isCampaignLifecycleForm(snapshot.formId) ||
    isCampaignOwnerProjection(snapshot.projection) ||
    isAdmissionGmForm(snapshot.formId) ||
    isAdmissionOwnerForm(snapshot.formId) ||
    snapshot.formId === 'NET-028' ||
    isNetworkApplicationForm(snapshot.formId) ||
    snapshot.formId === 'CHR-032' ||
    snapshot.formId === 'CHR-025' ||
    Object.hasOwn(snapshot.projection, 'correctionContext')
  )
    return null;
  if (snapshot.formId === 'APP-001') {
    const projection = snapshot.projection as App001Projection;
    return (
      <section aria-labelledby="app-001-host-data" data-app-001-host-data>
        <h2 id="app-001-host-data">Обязательные поля из projection.snapshot</h2>
        <dl>
          <dt>buildVersion</dt>
          <dd data-host-field="buildVersion">{projection.buildVersion}</dd>
          <dt>baselineCompatibility</dt>
          <dd data-host-field="baselineCompatibility">
            <pre>{JSON.stringify(projection.baselineCompatibility, null, 2)}</pre>
          </dd>
          <dt>integrityStatus</dt>
          <dd data-host-field="integrityStatus">
            <pre>{JSON.stringify(projection.integrityStatus, null, 2)}</pre>
          </dd>
          <dt>bootState</dt>
          <dd data-host-field="bootState">{projection.bootState}</dd>
        </dl>
      </section>
    );
  }
  return (
    <section aria-labelledby="host-projection-data" data-host-projection={snapshot.formId}>
      <h2 id="host-projection-data">Поля из projection.snapshot</h2>
      <dl>
        {Object.entries(snapshot.projection).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd data-host-field={key}>
              <pre>{displayValue(key, value)}</pre>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function IdentityRefusalAlert({
  refusal,
}: {
  readonly refusal: NonNullable<IdentityDraftClientState['lastRefusal']>;
}): ReactElement {
  if (refusal.code === 'INVALID_FIELD' && refusal.error.field === 'artAssetKeyOrLocalFile') {
    return (
      <section role="alert" data-identity-refusal-field="artAssetKeyOrLocalFile">
        <strong>Поле «Арт персонажа» отклонено хостом.</strong>
        <p>{ART_REFUSAL_MESSAGES[refusal.error.reason]}</p>
      </section>
    );
  }
  return <pre role="alert">{JSON.stringify(refusal, null, 2)}</pre>;
}

function IdentityFields({
  draft,
  fileReadPending,
  onChange,
  onFileReadPendingChange,
}: {
  readonly draft: IdentityDraftClientState;
  readonly fileReadPending: boolean;
  readonly onChange: (values: IdentityDraftValues) => FormActionRequestResult;
  readonly onFileReadPendingChange: (pending: boolean) => void;
}) {
  const values = draft.widgetValues;
  const valuesRef = useRef(values);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFileReadRef = useRef<object | null>(null);
  const [localArtError, setLocalArtError] = useState<string | null>(null);
  const [localArtStatus, setLocalArtStatus] = useState<string | null>(null);
  const replace = (patch: Partial<IdentityDraftValues>) => {
    const next = { ...valuesRef.current, ...patch };
    valuesRef.current = next;
    return onChange(next);
  };
  const number = (raw: string): number | null => (raw === '' ? null : Number(raw));
  const art = values.artAssetKeyOrLocalFile;
  const invalidatePendingFileRead = () => {
    pendingFileReadRef.current = null;
    onFileReadPendingChange(false);
    setLocalArtStatus(null);
    if (fileInputRef.current !== null) fileInputRef.current.value = '';
  };
  const artRefusal =
    draft.lastRefusal?.code === 'INVALID_FIELD' &&
    draft.lastRefusal.error.field === 'artAssetKeyOrLocalFile'
      ? draft.lastRefusal
      : null;
  const artFeedbackId =
    localArtError === null && artRefusal === null ? undefined : 'chr-001-character-art-feedback';
  useLayoutEffect(() => {
    valuesRef.current = values;
  }, [values]);
  useEffect(() => {
    return () => {
      pendingFileReadRef.current = null;
      onFileReadPendingChange(false);
    };
  }, [onFileReadPendingChange]);
  return (
    <section aria-label="Черновик идентичности" data-identity-dirty={draft.dirty}>
      {(
        [
          ['Имя', 'name', 'text', undefined],
          ['Возраст', 'age', 'number', 'any'],
          ['Масса, кг', 'massKg', 'number', '0.1'],
          ['Описание', 'description', 'text', undefined],
        ] as const
      ).map(([label, key, type, step]) => {
        const value = values[key] ?? '';
        return (
          <label key={key}>
            {label}{' '}
            <input
              data-identity-field={key}
              type={type}
              step={step}
              value={value}
              onChange={(event) => {
                const raw = event.target.value;
                replace(
                  type === 'number'
                    ? { [key]: number(raw) }
                    : {
                        [key]: raw || null,
                      },
                );
              }}
            />
          </label>
        );
      })}
      <fieldset aria-busy={fileReadPending}>
        <legend>Арт персонажа</legend>
        <label>
          Заглушка из каталога{' '}
          <select
            aria-describedby={artFeedbackId}
            aria-invalid={artFeedbackId === undefined ? undefined : true}
            data-character-art-placeholder
            value={art?.kind === 'asset-key' ? art.assetKey : ''}
            onChange={(event) => {
              const assetKey = event.target.value;
              if (assetKey !== '' && !LOCAL_CHARACTER_PORTRAIT_ASSET_KEY_SET.has(assetKey)) {
                throw new Error(
                  `unrecognized CHR-001 portrait asset key ${JSON.stringify(assetKey)}`,
                );
              }
              invalidatePendingFileRead();
              setLocalArtError(null);
              replace({
                artAssetKeyOrLocalFile: assetKey === '' ? null : { assetKey, kind: 'asset-key' },
              });
            }}
          >
            <option value="">—</option>
            {LOCAL_CHARACTER_PORTRAIT_ASSET_KEYS.map((assetKey) => (
              <option key={assetKey} value={assetKey}>
                {assetKey}
              </option>
            ))}
          </select>
        </label>
        <label>
          Файл PNG или JPEG{' '}
          <input
            ref={fileInputRef}
            accept={CHARACTER_ART_ACCEPT}
            aria-describedby={artFeedbackId}
            aria-invalid={artFeedbackId === undefined ? undefined : true}
            data-character-art-file
            type="file"
            onChange={(event) => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              input.value = '';
              if (file === undefined) return;
              const readToken = {};
              pendingFileReadRef.current = readToken;
              onFileReadPendingChange(true);
              setLocalArtError(null);
              setLocalArtStatus('Чтение файла…');
              void characterArtFromFile(file)
                .then((result) => {
                  if (pendingFileReadRef.current !== readToken) return;
                  pendingFileReadRef.current = null;
                  if (!result.ok) {
                    onFileReadPendingChange(false);
                    setLocalArtStatus(null);
                    setLocalArtError(
                      result.reason === 'FILE_TOO_LARGE'
                        ? 'Поле «Арт персонажа»: файл превышает допустимый размер 12 МБ.'
                        : 'Поле «Арт персонажа»: содержимое файла не является PNG или JPEG.',
                    );
                    return;
                  }
                  const update = replace({ artAssetKeyOrLocalFile: result.value });
                  onFileReadPendingChange(false);
                  if (!update.ok) {
                    setLocalArtStatus(null);
                    setLocalArtError(
                      'Поле «Арт персонажа»: изменение не отправлено; черновик недоступен.',
                    );
                  } else {
                    setLocalArtStatus('Файл прочитан и отправлен хосту.');
                  }
                })
                .catch(() => {
                  if (pendingFileReadRef.current !== readToken) return;
                  pendingFileReadRef.current = null;
                  onFileReadPendingChange(false);
                  setLocalArtStatus(null);
                  setLocalArtError('Поле «Арт персонажа»: файл не удалось прочитать.');
                });
            }}
          />
        </label>
        <p data-character-art-current>
          {art === null
            ? 'Арт не выбран.'
            : art.kind === 'asset-key'
              ? `Заглушка: ${art.assetKey}`
              : `Локальный файл: ${art.mediaType}`}
        </p>
        <button
          data-character-art-clear
          type="button"
          onClick={() => {
            invalidatePendingFileRead();
            setLocalArtError(null);
            replace({ artAssetKeyOrLocalFile: null });
          }}
        >
          Снять арт
        </button>
        {localArtStatus === null ? null : (
          <p aria-live="polite" data-character-art-status role="status">
            {localArtStatus}
          </p>
        )}
        {artFeedbackId === undefined ? null : (
          <div id={artFeedbackId}>
            {localArtError === null ? null : (
              <p role="alert" data-character-art-local-error>
                {localArtError}
              </p>
            )}
            {artRefusal === null ? null : <IdentityRefusalAlert refusal={artRefusal} />}
          </div>
        )}
      </fieldset>
      <label>
        Пол{' '}
        <select
          data-identity-field="sex"
          value={values.sex ?? ''}
          onChange={(event) => {
            const raw = event.target.value;
            if (raw !== '' && raw !== 'MALE' && raw !== 'FEMALE') {
              throw new Error(`unrecognized CHR-001 sex value ${JSON.stringify(raw)}`);
            }
            replace({ sex: raw === '' ? null : raw });
          }}
        >
          <option value="">—</option>
          <option value="MALE">MALE</option>
          <option value="FEMALE">FEMALE</option>
        </select>
      </label>
      {draft.lastRefusal === null || artRefusal !== null ? null : (
        <IdentityRefusalAlert refusal={draft.lastRefusal} />
      )}
    </section>
  );
}

function CharacterCreationRollFields({
  draft,
  onConfirmationFaceChange,
  onSetFaceChange,
  snapshot,
}: {
  readonly draft: CharacterCreationRollDraft | null;
  readonly onConfirmationFaceChange: (value: number | null) => void;
  readonly onSetFaceChange: (index: number, value: number | null) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  const number = (raw: string): number | null => (raw === '' ? null : Number(raw));
  if (snapshot.formId === 'CHR-003') {
    const projection = snapshot.projection as Chr003Projection;
    if (projection.setRollReceiptId !== null) {
      return (
        <section data-stat-roll-committed data-shown-result-locked={projection.shownResultLocked}>
          <h2>Зафиксированный набор характеристик</h2>
          <ol>
            {projection.facesOrManualInputs.map((face, index) => (
              <li key={index} data-stat-roll-face={index}>
                {face}
              </li>
            ))}
          </ol>
          <pre data-natural-critical-queue>
            {JSON.stringify(projection.naturalCriticalQueue, null, 2)}
          </pre>
        </section>
      );
    }
    if (projection.diceInputModeSnapshot === 'AUTO') {
      return <p data-roll-input-mode="AUTO">Семь граней создаст хост при фиксации.</p>;
    }
    const faces = draft?.formId === 'CHR-003' ? draft.faces : [];
    return (
      <fieldset data-roll-input-mode="MANUAL">
        <legend>Семь граней D20</legend>
        {Array.from({ length: 7 }, (_, index) => (
          <label key={index}>
            Грань {index + 1}{' '}
            <input
              data-stat-roll-input={index}
              max={20}
              min={1}
              step={1}
              type="number"
              value={faces[index] ?? ''}
              onChange={(event) => onSetFaceChange(index, number(event.target.value))}
            />
          </label>
        ))}
      </fieldset>
    );
  }
  if (snapshot.formId !== 'CHR-004') return null;
  const projection = snapshot.projection as Chr004Projection;
  const complete = projection.confirmationReceiptId !== null;
  return (
    <section data-critical-chain-status={complete ? 'CHAIN_COMPLETE' : 'CRITICALS_PENDING'}>
      <h2>Подтверждение натуральной грани</h2>
      <p>
        Очередь {projection.criticalQueueIndex}, исходная грань {projection.originFace}
      </p>
      {complete ? (
        <p data-confirmation-face>{projection.confirmationFace}</p>
      ) : projection.diceInputModeSnapshot === 'AUTO' ? (
        <p data-roll-input-mode="AUTO">Подтверждающую грань создаст хост при фиксации.</p>
      ) : (
        <label>
          Подтверждающая грань{' '}
          <input
            data-confirmation-roll-input
            max={20}
            min={1}
            step={1}
            type="number"
            value={draft?.formId === 'CHR-004' ? (draft.face ?? '') : ''}
            onChange={(event) => onConfirmationFaceChange(number(event.target.value))}
          />
        </label>
      )}
    </section>
  );
}

function signedInteger(value: number): string {
  return value < 0 ? `−${String(Math.abs(value))}` : `+${String(value)}`;
}

function StatModifierEffectFields({
  effect,
}: {
  readonly effect: StatModifierEffectProjection;
}): ReactElement {
  if (effect.kind === 'NO_STAT_MODIFIERS') {
    return (
      <p data-stat-modifier-kind={effect.kind}>
        Поправки характеристик: <strong>Нет</strong>
      </p>
    );
  }
  return (
    <table data-stat-modifier-kind={effect.kind}>
      <thead>
        <tr>
          <th>Характеристика</th>
          <th>Код</th>
          <th>Изменение</th>
        </tr>
      </thead>
      <tbody>
        {effect.entries.map((entry) => (
          <tr key={entry.statCode} data-stat-modifier={entry.statCode}>
            <th>{entry.statLabel}</th>
            <td>{entry.statCode}</td>
            <td>{signedInteger(entry.delta)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ModeConsequencesFields({
  consequences,
}: {
  readonly consequences: ModeConsequencesProjection;
}): ReactElement {
  return (
    <section data-mode-consequences={consequences.raceChoice}>
      <dl>
        <dt>Раса</dt>
        <dd>{consequences.raceLabel}</dd>
        <dt>Слоты симбионтов</dt>
        <dd>{consequences.baseSymbiontSlots}</dd>
      </dl>
      <StatModifierEffectFields effect={consequences.statModifiers} />
    </section>
  );
}

function RaceConsequencesFields({
  consequences,
}: {
  readonly consequences: RaceConsequencesPreviewProjection;
}): ReactElement {
  return (
    <section data-race-consequences={consequences.raceLabel}>
      <dl>
        <dt>Раса</dt>
        <dd>{consequences.raceLabel}</dd>
        <dt>Слоты симбионтов</dt>
        <dd>{consequences.baseSymbiontSlots}</dd>
        <dt>Политика класса</dt>
        <dd>{consequences.classPolicy}</dd>
        <dt>Множитель распределения опыта</dt>
        <dd>×{consequences.allocationXpMultiplier}</dd>
        <dt>Множитель прямого опыта</dt>
        <dd>×{consequences.directXpMultiplier}</dd>
        <dt>Политика опыта симбионтов</dt>
        <dd>{consequences.symbiontXpPolicy}</dd>
        <dt>Симбионтный монстр</dt>
        <dd>{consequences.symbioticMonsterAllowed ? 'Да' : 'Нет'}</dd>
      </dl>
      {consequences.grantedSkills.kind === 'NO_GRANTED_SKILLS' ? (
        <p data-granted-skills="NO_GRANTED_SKILLS">
          Бесплатные расовые навыки: <strong>Нет</strong>
        </p>
      ) : (
        <section data-granted-skills="GRANTED_SKILLS">
          <h3>Бесплатные расовые навыки</h3>
          <ul>
            {consequences.grantedSkills.entries.map((skill) => (
              <li key={skill.skillId} data-granted-skill={skill.skillId}>
                {skill.skillLabel}
              </li>
            ))}
          </ul>
        </section>
      )}
      {consequences.raceStatModifiersByAcquisitionMode.kind === 'NOT_APPLICABLE' ? (
        <p data-race-stat-modifiers-by-acquisition-mode="NOT_APPLICABLE">
          Расовые поправки по способу получения симбионтов: не применяются
        </p>
      ) : (
        <section data-race-stat-modifiers-by-acquisition-mode="DEPENDS_ON_SYMBIONT_ACQUISITION_MODE">
          <h3>Зависит от способа получения симбионтов</h3>
          {consequences.raceStatModifiersByAcquisitionMode.alternatives.map((option) => (
            <article
              key={option.symbiontAcquisitionMode}
              data-mode-alternative={option.symbiontAcquisitionMode}
            >
              <h4>{option.symbiontAcquisitionMode}</h4>
              <ModeConsequencesFields consequences={option.modeConsequences} />
            </article>
          ))}
        </section>
      )}
    </section>
  );
}

function MethodConsequencesFields({
  consequences,
}: {
  readonly consequences: MethodConsequencesProjection;
}): ReactElement {
  return (
    <section data-method-consequences>
      <dl>
        <dt>Максимум попыток</dt>
        <dd>{consequences.maximumAttempts}</dd>
        <dt>Отказ необратим</dt>
        <dd>{consequences.rejectedSet.irreversible ? 'Да' : 'Нет'}</dd>
        <dt>Значения набора отбрасываются</dt>
        <dd>{consequences.rejectedSet.setValuesDiscarded ? 'Да' : 'Нет'}</dd>
        <dt>Критические последствия отбрасываются</dt>
        <dd>{consequences.rejectedSet.creationCriticalConsequencesDiscarded ? 'Да' : 'Нет'}</dd>
      </dl>
      {consequences.terminalRule.kind === 'POINT_BUY_AFTER_REJECTION' ? (
        <dl data-terminal-rule={consequences.terminalRule.kind}>
          <dt>После попытки</dt>
          <dd>{consequences.terminalRule.afterAttempt}</dd>
          <dt>Точная сумма</dt>
          <dd>{consequences.terminalRule.exactTotal}</dd>
        </dl>
      ) : (
        <dl data-terminal-rule={consequences.terminalRule.kind}>
          <dt>Обязательное принятие попытки</dt>
          <dd>{consequences.terminalRule.attemptIndex}</dd>
        </dl>
      )}
    </section>
  );
}

function DecisionConsequenceOptions({
  snapshot,
}: {
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId === 'CHR-010') {
    const projection = snapshot.projection as Chr010Projection;
    return (
      <section data-character-consequence-options={snapshot.formId}>
        <h2>Последствия выбора расы</h2>
        {projection.raceConsequenceOptions.map((option) => (
          <article key={option.raceChoice} data-race-consequence-option={option.raceChoice}>
            <h3>{option.raceConsequencesPreview.raceLabel}</h3>
            <RaceConsequencesFields consequences={option.raceConsequencesPreview} />
          </article>
        ))}
      </section>
    );
  }
  if (snapshot.formId === 'CHR-016') {
    const projection = snapshot.projection as Chr016Projection;
    return (
      <section data-character-consequence-options={snapshot.formId}>
        <h2>Последствия способа получения симбионтов</h2>
        {projection.modeConsequenceOptions.map((option) => (
          <article
            key={option.symbiontAcquisitionMode}
            data-mode-consequence-option={option.symbiontAcquisitionMode}
          >
            <h3>{option.symbiontAcquisitionMode}</h3>
            <ModeConsequencesFields consequences={option.modeConsequences} />
          </article>
        ))}
      </section>
    );
  }
  if (snapshot.formId === 'CHR-002') {
    const projection = snapshot.projection as Chr002Projection;
    return (
      <section data-character-consequence-options={snapshot.formId}>
        <h2>Последствия метода характеристик</h2>
        {projection.methodConsequenceOptions.map((option) => (
          <article key={option.statMethod} data-method-consequence-option={option.statMethod}>
            <h3>{option.statMethod}</h3>
            <MethodConsequencesFields consequences={option.methodConsequences} />
          </article>
        ))}
      </section>
    );
  }
  return null;
}

function SelectedDecisionConsequences({
  choice,
}: {
  readonly choice: CharacterCreationChoiceDraft;
}): ReactElement | null {
  switch (choice.formId) {
    case 'CHR-010':
      return <RaceConsequencesFields consequences={choice.consequence} />;
    case 'CHR-016':
      return <ModeConsequencesFields consequences={choice.consequence} />;
    case 'CHR-002':
      return <MethodConsequencesFields consequences={choice.consequence} />;
    case 'CHR-036':
    case 'CHR-011':
      return null;
  }
}

function CharacterSetDecisionFields({
  snapshot,
}: {
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (
    snapshot.formId !== 'CHR-005' &&
    snapshot.formId !== 'CHR-006' &&
    snapshot.formId !== 'CHR-007' &&
    snapshot.formId !== 'CHR-008'
  ) {
    return null;
  }
  const projection = snapshot.projection as CharacterSetDecisionProjection;
  const setReceiptId = projection.acceptedSetReceiptId ?? projection.setReceiptId;
  return (
    <section
      aria-labelledby="character-set-decision-title"
      data-character-set-decision={projection.decision}
      data-character-set-decision-form={snapshot.formId}
    >
      <h2 id="character-set-decision-title">Зафиксированный набор</h2>
      <dl>
        <dt>statMethod</dt>
        <dd>{projection.statMethod}</dd>
        {projection.attemptIndex === undefined ? null : (
          <>
            <dt>attemptIndex</dt>
            <dd>{projection.attemptIndex}</dd>
          </>
        )}
        <dt>setReceiptId</dt>
        <dd data-character-set-receipt>{setReceiptId}</dd>
        <dt>decision</dt>
        <dd>{projection.decision}</dd>
      </dl>
      {projection.fifthAttemptMandatoryAccept === true ? (
        <p data-fifth-attempt-mandatory-accept>Пятая попытка допускает только принятие.</p>
      ) : null}
    </section>
  );
}

function StatAssignmentFields({
  draft,
  onChange,
  snapshot,
}: {
  readonly draft: CharacterStatAssignmentDraft | null;
  readonly onChange: (statCode: StatCode, value: number | null) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-009') return null;
  const projection = snapshot.projection as Chr009Projection;
  const values = draft?.valuesByStat;
  const rolled = projection.assignmentMode === 'ROLLED_BIJECTION';
  const sourceEntries =
    projection.bijectionProofOrExactSum.kind === 'ROLLED_BIJECTION'
      ? projection.bijectionProofOrExactSum.sourceEntries
      : [];
  const total = rolled
    ? null
    : STAT_CODES.reduce((sum, statCode) => sum + (values?.[statCode] ?? 0), 0);
  return (
    <section
      aria-labelledby="chr-009-assignment-title"
      data-stat-assignment-mode={projection.assignmentMode}
    >
      <h2 id="chr-009-assignment-title">Распределение характеристик</h2>
      {STAT_CODES.map((statCode) => (
        <label key={statCode}>
          {statCode}{' '}
          {rolled ? (
            <select
              data-stat-assignment={statCode}
              value={values?.[statCode] ?? ''}
              onChange={(event) =>
                onChange(statCode, event.target.value === '' ? null : Number(event.target.value))
              }
            >
              <option value="">—</option>
              {sourceEntries.map((entry) => (
                <option key={entry.setEntryIndex} value={entry.setEntryIndex}>
                  #{entry.setEntryIndex + 1}: {entry.value}
                  {entry.creationCriticalPenaltyOrNull === null
                    ? ''
                    : ` (${entry.creationCriticalPenaltyOrNull})`}
                </option>
              ))}
            </select>
          ) : (
            <input
              data-stat-assignment={statCode}
              max={20}
              min={1}
              step={1}
              type="number"
              value={values?.[statCode] ?? ''}
              onChange={(event) =>
                onChange(statCode, event.target.value === '' ? null : Number(event.target.value))
              }
            />
          )}
        </label>
      ))}
      {total === null ? null : (
        <p data-stat-assignment-total>
          Сумма: {total} /{' '}
          {projection.bijectionProofOrExactSum.kind === 'EXACT_SUM'
            ? projection.bijectionProofOrExactSum.requiredTotal
            : ''}
        </p>
      )}
      <p data-stat-assignment-validation={draft?.validation ?? 'ASSIGNMENT_INVALID'}>
        {draft?.validation ?? 'ASSIGNMENT_INVALID'}
      </p>
    </section>
  );
}

function PureClassFields({
  choice,
  snapshot,
}: {
  readonly choice: CharacterCreationChoiceDraft | null;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-011') return null;
  const projection = snapshot.projection as Chr011Projection;
  return (
    <section aria-labelledby="chr-011-class-title" data-pure-class={choice?.value ?? 'null'}>
      <h2 id="chr-011-class-title">Класс Чистого</h2>
      {projection.classOptions.map((option) => (
        <article key={option.pureClass} data-pure-class-option={option.pureClass}>
          <h3>{option.pureClass}</h3>
          <pre>{JSON.stringify(option.classConsequences, null, 2)}</pre>
          <pre>{JSON.stringify(option.mandatoryClassSkill, null, 2)}</pre>
        </article>
      ))}
      {choice?.formId === 'CHR-011' ? (
        <output data-selected-pure-class>{choice.value}</output>
      ) : null}
    </section>
  );
}

function StatBreakdownFields({
  snapshot,
}: {
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-012') return null;
  const projection = snapshot.projection as Chr012Projection;
  const delta = (rows: Chr012Projection['raceModifiers'], statCode: StatCode) =>
    rows.find((row) => row.statCode === statCode)?.delta ?? 0;
  return (
    <section aria-labelledby="chr-012-summary-title" data-stat-breakdown>
      <h2 id="chr-012-summary-title">Характеристики на этапе навыков</h2>
      <table>
        <thead>
          <tr>
            <th>Код</th>
            <th>База</th>
            <th>Раса</th>
            <th>Класс</th>
            <th>Итого</th>
          </tr>
        </thead>
        <tbody>
          {STAT_CODES.map((statCode) => (
            <tr key={statCode}>
              <th>{statCode}</th>
              <td>{projection.baseStats[statCode]}</td>
              <td>{delta(projection.raceModifiers, statCode)}</td>
              <td>{delta(projection.classModifiersOrNull ?? [], statCode)}</td>
              <td>{projection.skillStageStats[statCode]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {projection.mandatoryClassSkillOrNull === null ? null : (
        <pre data-mandatory-class-skill>
          {JSON.stringify(projection.mandatoryClassSkillOrNull, null, 2)}
        </pre>
      )}
    </section>
  );
}

function SkillCatalogFields({
  onOpenSkill,
  snapshot,
}: {
  readonly onOpenSkill: (skillId: string) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-013') return null;
  const projection = snapshot.projection as Chr013Projection;
  const openLabel = availableFormActions('CHR-013', ['CHR-013::CTA::001'])[0]!.label;
  return (
    <section aria-labelledby="chr-013-catalog-title" data-skill-catalog>
      <h2 id="chr-013-catalog-title">Каталог стартовых навыков</h2>
      <p data-required-skill-slots>
        Требуется платных слотов: {projection.slotSources.requiredSlotCount}
      </p>
      {projection.slotSources.mandatoryClassSkillOrNull === null ? null : (
        <p data-catalog-mandatory-class-skill>
          Классовый навык: {projection.slotSources.mandatoryClassSkillOrNull.skillLabel} +
          {projection.slotSources.mandatoryClassSkillOrNull.bonus}
        </p>
      )}
      {projection.slotSources.racialFreeSkills.map((skill) => (
        <p key={skill.skillId} data-catalog-racial-free-skill={skill.skillId}>
          Бесплатный расовый навык: {skill.skillLabel} +{skill.bonus}
        </p>
      ))}
      <div data-skill-card-count={projection.skillCardSummaries.length}>
        {projection.skillCardSummaries.map((card) => (
          <article
            key={card.skillId}
            data-skill-card={card.skillId}
            data-skill-eligibility={card.eligibility}
          >
            <h3>{card.skillLabel}</h3>
            <p>{card.eligibility}</p>
            <SkillContentFields
              bonusDomainScope={card.bonusDomainScope}
              missingSkillPenalty={card.missingSkillPenalty}
            />
            {card.requirements.length === 0 ? (
              <p>Требования отсутствуют.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Характеристика</th>
                    <th>Текущее</th>
                    <th>Требуется</th>
                    <th>Выполнено</th>
                  </tr>
                </thead>
                <tbody>
                  {card.requirements.map((requirement) => (
                    <tr
                      key={requirement.statCode}
                      data-skill-requirement={requirement.statCode}
                      data-skill-requirement-satisfied={requirement.satisfied}
                    >
                      <th>{requirement.statLabel}</th>
                      <td>{requirement.currentValue}</td>
                      <td>{requirement.minValue}</td>
                      <td>{requirement.satisfied ? 'Да' : 'Нет'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <ul data-skill-level-options>
              {card.levelOptions.map((level) => (
                <li key={level.targetBonus}>
                  +{level.targetBonus}: {level.slotCost} сл.
                </li>
              ))}
            </ul>
            <button
              type="button"
              data-skill-card-open={card.skillId}
              onClick={() => onOpenSkill(card.skillId)}
            >
              {openLabel}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

function SkillCardFields({
  draft,
  onLevelChange,
  snapshot,
}: {
  readonly draft: CharacterSkillCardDraft | null;
  readonly onLevelChange: (targetBonus: number | null) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-014') return null;
  const projection = snapshot.projection as Chr014Projection;
  const signedLevel = projection.levelsAndBonuses.find(
    ({ targetBonus }) => targetBonus === draft?.targetBonus,
  );
  const selectable =
    projection.eligibility === 'ELIGIBLE' && projection.levelsAndBonuses.length > 0;
  return (
    <section
      aria-labelledby="chr-014-card-title"
      data-skill-card={projection.skillId}
      data-skill-card-eligibility={projection.eligibility}
    >
      <h2 id="chr-014-card-title">Карточка навыка</h2>
      <h3>{projection.skillLabel}</h3>
      <p data-skill-card-eligibility={projection.eligibility}>{projection.eligibility}</p>
      <p data-skill-card-selection-revision>selectionRevision: {projection.selectionRevision}</p>
      <SkillContentFields
        bonusDomainScope={projection.bonusDomainScope}
        missingSkillPenalty={projection.missingSkillPenalty}
      />
      <table>
        <caption>Требования навыка</caption>
        <thead>
          <tr>
            <th>Характеристика</th>
            <th>Текущее</th>
            <th>Требуется</th>
            <th>Выполнено</th>
          </tr>
        </thead>
        <tbody>
          {projection.requirements.map((requirement) => (
            <tr
              key={requirement.statCode}
              data-skill-card-requirement={requirement.statCode}
              data-skill-card-requirement-satisfied={requirement.satisfied}
            >
              <th>{requirement.statLabel}</th>
              <td>{requirement.currentValue}</td>
              <td>{requirement.minValue}</td>
              <td>{requirement.satisfied ? 'Да' : 'Нет'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl data-skill-card-stage-values>
        {STAT_CODES.map((statCode) => (
          <div key={statCode}>
            <dt>{statCode}</dt>
            <dd>{projection.skillStageValues[statCode]}</dd>
          </div>
        ))}
      </dl>
      <p data-skill-card-required-slots>
        Требуется платных слотов: {projection.slotSources.requiredSlotCount}
      </p>
      {projection.slotSources.mandatoryClassSkillOrNull === null ? null : (
        <p>
          Классовый навык: {projection.slotSources.mandatoryClassSkillOrNull.skillLabel} +
          {projection.slotSources.mandatoryClassSkillOrNull.bonus}
        </p>
      )}
      {projection.slotSources.racialFreeSkills.map((skill) => (
        <p key={skill.skillId}>
          Бесплатный расовый навык: {skill.skillLabel} +{skill.bonus}
        </p>
      ))}
      <p data-skill-card-free-sources={projection.freeSources.kind}>
        Бесплатный источник для этого навыка отсутствует.
      </p>
      {projection.selectedSkills.length === 0 ? null : (
        <ul data-skill-card-selected-skills>
          {projection.selectedSkills.map((skill) => (
            <li key={skill.skillId} data-skill-card-selected-skill={skill.skillId}>
              {skill.skillId} +{skill.targetBonus} ({skill.slotCost} сл.)
            </li>
          ))}
        </ul>
      )}
      {selectable ? (
        <fieldset data-skill-card-level-controls>
          <legend>Явный выбор уровня</legend>
          <label htmlFor="chr-014-target-bonus">Целевой бонус</label>
          <select
            id="chr-014-target-bonus"
            name="targetBonus"
            required
            value={draft?.targetBonus ?? ''}
            onChange={(event) =>
              onLevelChange(event.target.value === '' ? null : Number(event.target.value))
            }
          >
            <option value="" disabled>
              Выберите уровень
            </option>
            {projection.levelsAndBonuses.map((level) => (
              <option key={level.targetBonus} value={level.targetBonus}>
                +{level.targetBonus} — {level.slotCost} сл.
              </option>
            ))}
          </select>
          {signedLevel === undefined ? (
            <p data-skill-card-slot-cost-pending>Стоимость будет показана после выбора уровня.</p>
          ) : (
            <p>
              Стоимость: <output data-skill-card-slot-cost>{signedLevel.slotCost}</output> сл.
            </p>
          )}
        </fieldset>
      ) : (
        <p data-skill-card-read-only>
          Навык доступен только для просмотра: требования не выполнены.
        </p>
      )}
    </section>
  );
}

function SkillContentFields({
  bonusDomainScope,
  missingSkillPenalty,
}: {
  readonly bonusDomainScope: string;
  readonly missingSkillPenalty: MissingSkillPenaltyProjection;
}): ReactElement {
  return (
    <dl data-skill-content>
      <dt>Область действия бонуса</dt>
      <dd data-skill-bonus-domain-scope>{bonusDomainScope}</dd>
      <dt>Штраф без навыка</dt>
      <dd data-missing-skill-penalty={missingSkillPenalty.kind}>
        {missingSkillPenalty.kind === 'NO_MISSING_SKILL_PENALTY'
          ? 'Нет'
          : signedInteger(missingSkillPenalty.value)}
      </dd>
    </dl>
  );
}

function SkillSelectionFields({
  draft,
  onCandidateChange,
  snapshot,
}: {
  readonly draft: CharacterSkillSelectionDraft | null;
  readonly onCandidateChange: (skillId: string | null, targetBonus: number | null) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-015') return null;
  const projection = snapshot.projection as Chr015Projection;
  const selectedSkills = draft?.selectedSkills ?? projection.selectedSkills;
  const paidSlotUsage = draft?.paidSlotUsage ?? projection.paidSlotUsage;
  const validation = draft?.selectionValidation ?? projection.selectionValidation;
  const candidateSkillId = draft?.candidateSkillIdOrNull ?? null;
  const candidateTargetBonus = draft?.candidateTargetBonusOrNull ?? null;
  const candidateOption = projection.skillOptions.find(
    ({ skillId }) => skillId === candidateSkillId,
  );
  const selectedCandidate = selectedSkills.find(({ skillId }) => skillId === candidateSkillId);
  const mutable = draft !== null && projection.selectionCheckpoint !== 'EXACT';
  return (
    <section
      aria-labelledby="chr-015-selection-title"
      data-skill-selection
      data-selection-checkpoint={projection.selectionCheckpoint}
    >
      <h2 id="chr-015-selection-title">Стартовые навыки</h2>
      <p data-skill-slot-usage>
        Платные слоты: {paidSlotUsage.usedSlotCount} / {projection.requiredSlotCount}
      </p>
      <p data-skill-selection-validation={validation.kind}>
        {validation.kind}
        {validation.kind === 'UNDERFILLED'
          ? `: не хватает ${String(validation.missingSlotCount)}`
          : validation.kind === 'OVERFILLED'
            ? `: превышение ${String(validation.excessSlotCount)}`
            : ''}
      </p>
      {projection.mandatoryClassSkillOrNull === null ? null : (
        <p data-selection-mandatory-class-skill>
          Классовый: {projection.mandatoryClassSkillOrNull.skillLabel} +
          {projection.mandatoryClassSkillOrNull.bonus} (
          {projection.mandatoryClassSkillOrNull.slotCost} сл.)
        </p>
      )}
      {projection.racialFreeSkills.map((skill) => (
        <p key={skill.skillId} data-selection-racial-free-skill={skill.skillId}>
          Расовый бесплатный: {skill.skillLabel} +{skill.bonus}
        </p>
      ))}
      <ul data-selected-skills>
        {selectedSkills.map((skill) => {
          const option = projection.skillOptions.find(({ skillId }) => skillId === skill.skillId)!;
          return (
            <li key={skill.skillId} data-selected-skill={skill.skillId}>
              {option.skillLabel} +{skill.targetBonus} ({skill.slotCost} сл.)
            </li>
          );
        })}
      </ul>
      <ol data-paid-slot-usage>
        {paidSlotUsage.entries.map((entry) => (
          <li key={`${entry.source}:${entry.skillId}`} data-paid-slot-source={entry.source}>
            {entry.skillLabel} +{entry.bonus}: {entry.slotCost} сл.
          </li>
        ))}
      </ol>
      {mutable ? (
        <fieldset data-skill-selection-controls>
          <legend>Локальное добавление или удаление</legend>
          <label>
            Навык{' '}
            <select
              data-skill-candidate
              value={candidateSkillId ?? ''}
              onChange={(event) => {
                const skillId = event.target.value || null;
                const selected = selectedSkills.find((entry) => entry.skillId === skillId);
                onCandidateChange(skillId, selected?.targetBonus ?? null);
              }}
            >
              <option value="">—</option>
              {projection.skillOptions.map((option) => (
                <option key={option.skillId} value={option.skillId}>
                  {option.skillLabel}
                  {selectedSkills.some(({ skillId }) => skillId === option.skillId)
                    ? ' — удалить'
                    : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            Целевой бонус{' '}
            <select
              data-skill-target-bonus
              disabled={candidateOption === undefined || selectedCandidate !== undefined}
              value={candidateTargetBonus ?? ''}
              onChange={(event) =>
                onCandidateChange(
                  candidateSkillId,
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            >
              <option value="">—</option>
              {(candidateOption?.levelOptions ?? []).map((level) => (
                <option key={level.targetBonus} value={level.targetBonus}>
                  +{level.targetBonus} — {level.slotCost} сл.
                </option>
              ))}
            </select>
          </label>
          {candidateOption === undefined ? null : (
            <SkillContentFields
              bonusDomainScope={candidateOption.bonusDomainScope}
              missingSkillPenalty={candidateOption.missingSkillPenalty}
            />
          )}
        </fieldset>
      ) : (
        <p data-skill-selection-checkpointed>Выбор зафиксирован.</p>
      )}
    </section>
  );
}

const RANDOM_PHYSICAL_ROLL_LABELS = {
  ADVISOR_I: 'Бросок I Советника',
  ADVISOR_W: 'Бросок W Советника',
  CRITICAL_CONFIRMATION: 'Подтверждение критической грани',
  SPECIES_ORIGIN: 'Исходный бросок вида',
  TROGR_SUPPRESSION_B: 'Бросок подавления Трогра',
} as const;

function SymbiontCatalogFields({
  snapshot,
}: {
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-017') return null;
  const projection = snapshot.projection;
  return (
    <section
      aria-labelledby="chr-017-catalog-title"
      data-chr-017-catalog
      data-draft-revision={projection.draftRevision}
      data-projection-revision={snapshot.revisions.projectionRevision}
      data-race-choice={projection.raceChoice}
      data-state-revision={snapshot.revisions.stateRevision}
    >
      <h2 id="chr-017-catalog-title">Допустимые симбионты</h2>
      <dl>
        <dt>Раса</dt>
        <dd data-symbiont-race-choice>{projection.raceChoice}</dd>
        <dt>Способ получения</dt>
        <dd data-symbiont-acquisition-mode>{projection.symbiontAcquisitionModeOrNull ?? 'PURE'}</dd>
        <dt>Вместимость состава</dt>
        <dd data-symbiont-slot-capacity>{projection.slotCapacity}</dd>
      </dl>
      {projection.pureNoSymbiontRoute ? (
        <p data-pure-no-symbiont-route>
          Маршрут Чистого: симбионты и действия с ними не используются.
        </p>
      ) : null}
      {projection.eligibleSymbiontSpecies.length === 0 ? (
        <p data-eligible-symbionts="empty">Допустимых для этой ветви симбионтов нет.</p>
      ) : (
        <div data-eligible-symbionts="ready">
          {projection.eligibleSymbiontSpecies.map((species) => (
            <article key={species.speciesKey} data-symbiont-species={species.speciesKey}>
              <h3>{species.speciesLabel}</h3>
              <dl>
                <dt>Ключ вида</dt>
                <dd>{species.speciesKey}</dd>
                <dt>Тип</dt>
                <dd>{species.kind}</dd>
                <dt>Стоимость слотов</dt>
                <dd data-symbiont-species-slot-cost>{species.slotCost}</dd>
                <dt>Связанные характеристики</dt>
                <dd>{species.linkedStatCodes.join(', ')}</dd>
                <dt>Привязка</dt>
                <dd>{species.bindingPolicy}</dd>
              </dl>
              <StatModifierEffectFields effect={species.statModifiers} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function nextSymbioticMonster(
  current: SymbioticMonsterSpeciesKey | null,
): SymbioticMonsterSpeciesKey {
  if (current === null) return SYMBIOTIC_MONSTER_SPECIES[0];
  const index = SYMBIOTIC_MONSTER_SPECIES.indexOf(current);
  return SYMBIOTIC_MONSTER_SPECIES[(index + 1) % SYMBIOTIC_MONSTER_SPECIES.length]!;
}

function RandomSymbiontFields({
  draft,
  onLocalAction,
  onManualFaceChange,
  onSideSpeciesChange,
  snapshot,
}: {
  readonly draft: RandomSymbiontDraft | null;
  readonly onLocalAction: (
    actionKey: typeof CHR_020_SIDE_DRAFT_ACTION_KEY | typeof CHR_020_MONSTER_DRAFT_ACTION_KEY,
  ) => FormActionRequestResult;
  readonly onManualFaceChange: (value: number | null) => void;
  readonly onSideSpeciesChange: (species: 'OWL' | 'EEL') => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-020') return null;
  const projection = snapshot.projection;
  const entries = projection.seedOrManualFaces.entries;
  const sideSpecies = projection.drawnSpeciesAndBindings.flatMap((entry) =>
    entry.speciesKey === 'OWL' || entry.speciesKey === 'EEL' ? [entry.speciesKey] : [],
  );
  const selectedSideSpecies = draft?.sideSpeciesKeyOrNull ?? null;
  const selectedSide =
    selectedSideSpecies === null ? null : draft?.sideBySpecies[selectedSideSpecies];
  const sideControlsAvailable =
    draft !== null && snapshot.availableActionKeys.includes(CHR_020_SIDE_DRAFT_ACTION_KEY);
  const monsterControlsAvailable =
    draft !== null && snapshot.availableActionKeys.includes(CHR_020_MONSTER_DRAFT_ACTION_KEY);
  return (
    <section
      aria-labelledby="chr-020-random-title"
      data-chr-020-random
      data-draft-revision={projection.draftRevision}
      data-projection-revision={snapshot.revisions.projectionRevision}
      data-random-commit-kind={projection.randomStatus}
      data-random-status={projection.randomStatus}
      data-state-revision={snapshot.revisions.stateRevision}
    >
      <h2 id="chr-020-random-title">Сохранённая случайная последовательность</h2>
      <dl>
        <dt>Последовательность</dt>
        <dd data-random-sequence-id>{projection.randomSequenceId}</dd>
        <dt>Раса</dt>
        <dd>{projection.raceChoice}</dd>
        <dt>Статус</dt>
        <dd data-random-current-status>{projection.randomStatus}</dd>
        <dt>Ветвь Советника</dt>
        <dd data-random-advisor-branch={projection.advisorBranch}>
          {projection.advisorBranch ? 'Да' : 'Нет'}
        </dd>
        <dt>Ожидаемый roll request</dt>
        <dd data-random-pending-request>
          {projection.pendingRollRequestIdOrNull ?? 'Нет ожидаемого запроса'}
        </dd>
      </dl>
      <p data-random-input-mode={projection.diceInputModeSnapshot}>
        {projection.diceInputModeSnapshot === 'AUTO'
          ? 'Режим AUTO: физические грани предоставляет хост.'
          : 'Режим MANUAL: до фиксации нужна одна грань D20 от игрока.'}
      </p>
      {projection.diceInputModeSnapshot === 'MANUAL' &&
      draft !== null &&
      (projection.randomStatus === 'NOT_STARTED' || projection.randomStatus === 'PENDING') ? (
        <label>
          Текущая грань D20{' '}
          <input
            data-random-manual-face
            max={20}
            min={1}
            step={1}
            type="number"
            value={draft.manualFaceOrNull ?? ''}
            onChange={(event) =>
              onManualFaceChange(event.target.value === '' ? null : Number(event.target.value))
            }
          />
        </label>
      ) : null}
      {projection.randomStatus === 'BINDING' ? (
        <p data-random-binding-only>
          Броски завершены и неизменны. Следующая команда выполняет только привязку, без нового
          броска.
        </p>
      ) : null}
      {projection.randomStatus === 'COMMITTED' ? (
        <p data-random-committed>Виды, броски и привязки зафиксированы хостом.</p>
      ) : null}

      <section aria-label="История физических бросков">
        <h3>Физические броски</h3>
        {entries.length === 0 ? (
          <p data-random-physical-history="empty">Физических бросков ещё нет.</p>
        ) : (
          <ol data-random-physical-history="ready">
            {entries.map((roll, index) => (
              <li
                key={roll.rollReceiptId}
                data-current-roll={index === entries.length - 1 ? 'true' : 'false'}
                data-random-physical-kind={roll.kind}
                data-random-physical-roll={roll.rollReceiptId}
              >
                <strong>{RANDOM_PHYSICAL_ROLL_LABELS[roll.kind]}</strong>
                <dl>
                  <dt>Грань</dt>
                  <dd data-random-raw-face>D20: {roll.mechanical.rawFace}</dd>
                  <dt>Roll request</dt>
                  <dd>{roll.rollRequestId}</dd>
                  <dt>Receipt</dt>
                  <dd>{roll.rollReceiptId}</dd>
                  {roll.kind === 'CRITICAL_CONFIRMATION' ? (
                    <>
                      <dt>Исходный roll request</dt>
                      <dd>{roll.originRollRequestId}</dd>
                      <dt>Выбор чудовища в snapshot</dt>
                      <dd data-random-critical-outcome>
                        {roll.selectedMonsterSpeciesKeyOrNull ?? 'Чудовище не выбрано'}
                      </dd>
                    </>
                  ) : null}
                  {'advisorAcceptedIndex' in roll ? (
                    <>
                      <dt>Accepted index Советника</dt>
                      <dd>{roll.advisorAcceptedIndex}</dd>
                    </>
                  ) : null}
                </dl>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-label="Принятые виды и привязки">
        <h3>Принятые виды</h3>
        {projection.drawnSpeciesAndBindings.length === 0 ? (
          <p data-random-accepted="empty">Принятых видов пока нет.</p>
        ) : (
          <ul data-random-accepted="ready">
            {projection.drawnSpeciesAndBindings.map((entry) => (
              <li
                key={entry.acceptedIndex}
                data-random-accepted-index={entry.acceptedIndex}
                data-random-accepted-species={entry.speciesKey}
              >
                #{entry.acceptedIndex}: {entry.speciesKey}; {entry.binding.kind}
                {'side' in entry.binding ? `; ${entry.binding.side}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Дубликаты и повторные броски">
        <h3>Дубликаты</h3>
        {projection.duplicateRerollReceipts.length === 0 ? (
          <p data-random-duplicates="empty">Дубликатов и повторных бросков нет.</p>
        ) : (
          <ul data-random-duplicates="ready">
            {projection.duplicateRerollReceipts.map((duplicate) => (
              <li key={duplicate.rollReceiptId} data-random-duplicate={duplicate.rollReceiptId}>
                {duplicate.speciesKey}; дубликат #{duplicate.duplicateOfAcceptedIndex}; request{' '}
                {duplicate.rollRequestId}; receipt {duplicate.rollReceiptId}
              </li>
            ))}
          </ul>
        )}
      </section>

      {sideControlsAvailable ? (
        <fieldset data-random-side-controls data-random-side-value={selectedSide ?? 'RIGHT'}>
          <legend>Привязка Совы или Угря</legend>
          <label>
            Вид{' '}
            <select
              data-random-side-species
              value={selectedSideSpecies ?? ''}
              onChange={(event) => {
                const species = event.target.value;
                if (species !== 'OWL' && species !== 'EEL') {
                  throw new Error(`unrecognized CHR-020 side species ${JSON.stringify(species)}`);
                }
                onSideSpeciesChange(species);
              }}
            >
              {selectedSideSpecies === null ? <option value="">—</option> : null}
              {sideSpecies.map((species) => (
                <option key={species} value={species}>
                  {species}
                </option>
              ))}
            </select>
          </label>
          <label>
            Сторона{' '}
            <select
              data-random-side
              value={selectedSide ?? 'RIGHT'}
              onChange={(event) => {
                const side = event.target.value as SymbiontSide;
                if (side !== 'LEFT' && side !== 'RIGHT') {
                  throw new Error(`unrecognized CHR-020 side ${JSON.stringify(side)}`);
                }
                if (side !== selectedSide) onLocalAction(CHR_020_SIDE_DRAFT_ACTION_KEY);
              }}
            >
              <option value="RIGHT">Правая</option>
              <option value="LEFT">Левая</option>
            </select>
          </label>
        </fieldset>
      ) : null}

      {monsterControlsAvailable ? (
        <fieldset data-random-monster-controls>
          <legend>Симбиотическое чудовище</legend>
          <label>
            Вид для критического подтверждения{' '}
            <select
              data-random-monster
              value={draft.selectedMonsterSpeciesKeyOrNull ?? ''}
              onChange={(event) => {
                const target = event.target.value as SymbioticMonsterSpeciesKey;
                if (!SYMBIOTIC_MONSTER_SPECIES.includes(target)) {
                  throw new Error(`unrecognized CHR-020 monster ${JSON.stringify(target)}`);
                }
                let current = draft.selectedMonsterSpeciesKeyOrNull;
                for (
                  let attempts = 0;
                  attempts < SYMBIOTIC_MONSTER_SPECIES.length && current !== target;
                  attempts += 1
                ) {
                  const result = onLocalAction(CHR_020_MONSTER_DRAFT_ACTION_KEY);
                  if (!result.ok) break;
                  current = nextSymbioticMonster(current);
                }
              }}
            >
              <option value="">—</option>
              {SYMBIOTIC_MONSTER_SPECIES.map((species) => (
                <option key={species} value={species}>
                  {species}
                </option>
              ))}
            </select>
          </label>
          <p data-random-monster-selection>
            {draft.selectedMonsterSpeciesKeyOrNull === null
              ? 'Вид ещё не выбран.'
              : `Локально выбран: ${draft.selectedMonsterSpeciesKeyOrNull}`}
          </p>
        </fieldset>
      ) : null}
    </section>
  );
}

function AdvisorSkillSelectionFields({
  draft,
  onAdvisorIw,
  onCandidateChange,
  onIntelligenceFloorManualFaceChange,
  snapshot,
}: {
  readonly draft: AdvisorSkillSelectionDraft | null;
  readonly onAdvisorIw: (faces: readonly [number, number] | null) => FormActionRequestResult;
  readonly onCandidateChange: (skillId: string | null, targetBonus: number | null) => void;
  readonly onIntelligenceFloorManualFaceChange: (value: number | null) => void;
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  const [intelligenceFloorManualFaceOrNull, setIntelligenceFloorManualFaceOrNull] = useState<
    number | null
  >(null);
  if (snapshot.formId !== 'CHR-041') return null;
  const projection = snapshot.projection;
  const pendingIntelligenceFloor =
    'compositionDraftRevision' in projection &&
    projection.trogrSuppressionState.kind === 'SUPPRESSED' &&
    projection.trogrSuppressionState.rollReceiptIdOrNull === null;
  const slots = projection.advisorSlotsAndSkills;
  if (!isAdvisorSkillSlots(slots)) {
    return <ManualAdvisorIwFields onRoll={onAdvisorIw} snapshot={snapshot} />;
  }
  const selectedSkills = draft?.selectedSkills ?? slots.selectedSkills;
  const validation = draft?.selectionValidation ?? slots.selectionValidation;
  const candidateSkillId = draft?.candidateSkillIdOrNull ?? null;
  const candidateTargetBonus = draft?.candidateTargetBonusOrNull ?? null;
  const candidateOption = slots.skillOptions.find(({ skillId }) => skillId === candidateSkillId);
  const selectedCandidate = selectedSkills.find(({ skillId }) => skillId === candidateSkillId);
  const mutable = draft !== null && !projection.acknowledged;
  return (
    <section
      aria-labelledby="chr-041-advisor-title"
      data-advisor-effects-active={projection.advisorCard.effectsActive}
      data-chr-041-advisor
      data-draft-revision={projection.draftRevision}
      data-projection-revision={snapshot.revisions.projectionRevision}
      data-state-revision={snapshot.revisions.stateRevision}
    >
      <h2 id="chr-041-advisor-title">Карточка Советника</h2>
      <dl>
        <dt>Instance draft</dt>
        <dd>{projection.advisorInstanceDraftId}</dd>
        <dt>Вид</dt>
        <dd>{projection.advisorCard.speciesKey}</dd>
        <dt>I + 8</dt>
        <dd data-advisor-i-value>{projection.advisorIPlus8OrNull ?? 'Нет значения'}</dd>
        <dt>W + 8</dt>
        <dd data-advisor-w-value>{projection.advisorWPlus8OrNull ?? 'Нет значения'}</dd>
      </dl>
      <p data-advisor-effects-status>
        {projection.advisorCard.effectsActive
          ? 'Эффекты Советника активны.'
          : 'Эффекты Советника неактивны.'}
      </p>
      <section
        aria-label="Подавление Трогра"
        data-advisor-suppression={projection.trogrSuppressionState.kind}
      >
        <h3>Подавление Трогра</h3>
        {projection.trogrSuppressionState.kind === 'NOT_SUPPRESSED' ? (
          <p>Подавление отсутствует.</p>
        ) : (
          <>
            <p data-advisor-suppression-purpose>
              Будущий неснижаемый остаток интеллекта носителя определяется отдельным броском
              B=round(R20/4), а не бросками I/W Советника.
            </p>
            <dl>
              <dt>Будущий минимум I</dt>
              <dd data-advisor-suppression-minimum-i>
                {projection.trogrSuppressionState.minimumIOrNull ?? 'Нет значения'}
              </dd>
              <dt>Бонус подавления B</dt>
              <dd data-advisor-suppression-b>
                {projection.trogrSuppressionState.suppressionBOrNull ?? 'Нет значения'}
              </dd>
            </dl>
            {pendingIntelligenceFloor ? (
              <fieldset data-advisor-suppression-roll-draft>
                <legend>Отдельный бросок B</legend>
                {projection.diceInputModeSnapshot === 'MANUAL' ? (
                  <>
                    <label htmlFor="chr-041-intelligence-floor-face">
                      Грань D20 для неснижаемого остатка интеллекта
                    </label>
                    <input
                      autoComplete="off"
                      data-advisor-suppression-manual-face
                      id="chr-041-intelligence-floor-face"
                      inputMode="numeric"
                      max={20}
                      min={1}
                      name="advisorIntelligenceFloorFace"
                      onChange={(event) => {
                        const nextFace =
                          event.currentTarget.value === ''
                            ? null
                            : Number(event.currentTarget.value);
                        setIntelligenceFloorManualFaceOrNull(nextFace);
                        onIntelligenceFloorManualFaceChange(nextFace);
                      }}
                      required
                      step={1}
                      type="number"
                      value={intelligenceFloorManualFaceOrNull ?? ''}
                    />
                  </>
                ) : (
                  <p>Хост выполнит один бросок D20 автоматически.</p>
                )}
              </fieldset>
            ) : null}
            <ol data-advisor-suppression-roll>
              <li>
                request {projection.trogrSuppressionState.rollRequestIdOrNull ?? 'Нет значения'};
                receipt {projection.trogrSuppressionState.rollReceiptIdOrNull ?? 'Нет receipt'}
              </li>
            </ol>
          </>
        )}
      </section>
      <section aria-label="Неизменные броски Советника">
        <h3>I/W requests и receipts</h3>
        <ol data-advisor-iw-history>
          {projection.iwRollRequestIds.map((requestId, index) => (
            <li key={requestId ?? `missing-${String(index)}`} data-advisor-iw-roll={index}>
              <strong>{index === 0 ? 'I' : 'W'}</strong>: request {requestId ?? 'Нет значения'};
              receipt {projection.iwRollReceiptIds[index] ?? 'Нет receipt'}
            </li>
          ))}
        </ol>
      </section>

      <section aria-label="Навыки Советника" data-advisor-skill-selection>
        <h3>Навыки и слоты</h3>
        <p data-advisor-slot-usage>
          Использовано слотов: {validation.usedSlotCount} / {validation.requiredSlotCount}
        </p>
        <p data-advisor-selection-validation={validation.kind} role="status">
          {validation.kind === 'EXACT'
            ? `Точное заполнение: ${String(validation.usedSlotCount)} / ${String(validation.requiredSlotCount)}. Можно запросить подтверждение хоста.`
            : validation.kind === 'UNDERFILLED'
              ? `Недозаполнение: не хватает ${String(validation.missingSlotCount)} слотов.`
              : `Переполнение: лишних ${String(validation.excessSlotCount)} слотов.`}
        </p>
        {selectedSkills.length === 0 ? (
          <p data-advisor-selected-skills="empty">Навыки ещё не выбраны.</p>
        ) : (
          <ul data-advisor-selected-skills="ready">
            {selectedSkills.map((selected) => {
              const option = slots.skillOptions.find(({ skillId }) => skillId === selected.skillId);
              return (
                <li key={selected.skillId} data-advisor-selected-skill={selected.skillId}>
                  {option?.skillLabel ?? selected.skillId} +{selected.targetBonus} (
                  {selected.slotCost} сл.)
                </li>
              );
            })}
          </ul>
        )}
        {mutable ? (
          <fieldset data-advisor-selection-controls>
            <legend>Локальное добавление или удаление</legend>
            <label htmlFor="chr-041-advisor-skill">
              Навык{' '}
              <select
                data-advisor-skill-candidate
                id="chr-041-advisor-skill"
                value={candidateSkillId ?? ''}
                onChange={(event) => {
                  const skillId = event.target.value || null;
                  const selected = selectedSkills.find((entry) => entry.skillId === skillId);
                  onCandidateChange(skillId, selected?.targetBonus ?? null);
                }}
              >
                <option value="">—</option>
                {slots.skillOptions.map((option) => (
                  <option key={option.skillId} value={option.skillId}>
                    {option.skillLabel}
                    {selectedSkills.some(({ skillId }) => skillId === option.skillId)
                      ? ' — удалить'
                      : ''}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="chr-041-advisor-target">
              Целевой бонус{' '}
              <select
                data-advisor-target-bonus
                id="chr-041-advisor-target"
                disabled={candidateOption === undefined || selectedCandidate !== undefined}
                value={candidateTargetBonus ?? ''}
                onChange={(event) =>
                  onCandidateChange(
                    candidateSkillId,
                    event.target.value === '' ? null : Number(event.target.value),
                  )
                }
              >
                <option value="">—</option>
                {(candidateOption?.levelOptions ?? []).map((level) => (
                  <option key={level.targetBonus} value={level.targetBonus}>
                    +{level.targetBonus} — {level.slotCost} сл.
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
        ) : pendingIntelligenceFloor && !projection.acknowledged ? (
          <p data-advisor-skill-awaiting-floor>
            Сначала зафиксируйте отдельный бросок неснижаемого остатка интеллекта.
          </p>
        ) : (
          <p data-advisor-selection-checkpointed>Выбор Советника зафиксирован хостом.</p>
        )}
        <div data-advisor-skill-options>
          {slots.skillOptions.map((option) => (
            <article key={option.skillId} data-advisor-skill-option={option.skillId}>
              <h4>{option.skillLabel}</h4>
              <SkillContentFields
                bonusDomainScope={option.bonusDomainScope}
                missingSkillPenalty={option.missingSkillPenalty}
              />
              {option.requirements.length === 0 ? (
                <p>Требования отсутствуют.</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Характеристика</th>
                      <th>Текущее</th>
                      <th>Требуется</th>
                      <th>Выполнено</th>
                    </tr>
                  </thead>
                  <tbody>
                    {option.requirements.map((requirement) => (
                      <tr
                        key={requirement.statCode}
                        data-advisor-requirement={requirement.statCode}
                        data-advisor-requirement-satisfied={requirement.satisfied}
                      >
                        <th>{requirement.statLabel}</th>
                        <td>{requirement.currentValue}</td>
                        <td>{requirement.minValue}</td>
                        <td>{requirement.satisfied ? 'Да' : 'Нет'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <ul data-advisor-level-options>
                {option.levelOptions.map((level) => (
                  <li key={level.targetBonus} data-advisor-level-cost={level.targetBonus}>
                    +{level.targetBonus}: {level.slotCost} сл.
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>
    </section>
  );
}

function SymbiontInteractionFields({
  emptyText,
  value,
}: {
  readonly emptyText: string;
  readonly value:
    | Chr019Projection['interactionGraph']
    | Chr019Projection['suppressionDestructionAbsorptionPreview'];
}): ReactElement {
  if (value.kind === 'NO_INTERACTIONS' || value.kind === 'NONE') {
    return <p data-symbiont-interactions="empty">{emptyText}</p>;
  }
  return (
    <ul data-symbiont-interactions="ready">
      {value.entries.map((entry, index) => (
        <li key={`${entry.kind}:${String(index)}`} data-symbiont-interaction={entry.kind}>
          <strong>{entry.kind}</strong>
          <dl>
            {Object.entries(entry)
              .filter(([key]) => key !== 'kind')
              .map(([key, field]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{displayValue(key, field)}</dd>
                </div>
              ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function SymbiontCompositionFields({
  snapshot,
}: {
  readonly snapshot: ConfirmedProjectionSnapshot;
}): ReactElement | null {
  if (snapshot.formId !== 'CHR-019') return null;
  const projection = snapshot.projection;
  return (
    <section
      aria-labelledby="chr-019-composition-title"
      aria-readonly="true"
      data-chr-019-composition
      data-draft-revision={projection.draftRevision}
      data-projection-revision={snapshot.revisions.projectionRevision}
      data-read-only="true"
      data-state-revision={snapshot.revisions.stateRevision}
    >
      <h2 id="chr-019-composition-title">Состав симбионтов только для чтения</h2>
      <dl>
        <dt>Проверка состава</dt>
        <dd data-composition-validation>{projection.compositionValidation}</dd>
        <dt>Необратимая граница</dt>
        <dd>{projection.irreversibleBoundaryStatus}</dd>
        <dt>Использовано слотов</dt>
        <dd data-composition-slot-usage>
          {projection.slotUsageAndCapacity.used} / {projection.slotUsageAndCapacity.capacity}
        </dd>
      </dl>

      <section aria-label="Экземпляры симбионтов">
        <h3>Экземпляры</h3>
        {projection.symbiontInstancesDraft.length === 0 ? (
          <p data-symbiont-instances="empty">Экземпляров симбионтов нет.</p>
        ) : (
          <ul data-symbiont-instances="ready">
            {projection.symbiontInstancesDraft.map((instance) => (
              <li
                key={instance.acceptedIndex}
                data-symbiont-instance={instance.speciesKey}
                data-symbiont-instance-status={instance.status}
              >
                <strong>{instance.speciesLabel}</strong> ({instance.speciesKey}) #
                {instance.acceptedIndex}
                <dl>
                  <dt>Статус</dt>
                  <dd>{instance.status}</dd>
                  <dt>Текущее OE</dt>
                  <dd>{instance.currentOe}</dd>
                  <dt>Стоимость слотов</dt>
                  <dd>{instance.slotCost}</dd>
                  <dt>Поглощённые виды</dt>
                  <dd>
                    {instance.absorbedSpeciesKeys.length === 0
                      ? 'Нет'
                      : instance.absorbedSpeciesKeys.join(', ')}
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Привязки состава">
        <h3>Привязки</h3>
        {projection.bindings.length === 0 ? (
          <p data-composition-bindings="empty">Привязок нет.</p>
        ) : (
          <ul data-composition-bindings="ready">
            {projection.bindings.map((entry) => (
              <li key={entry.acceptedIndex} data-composition-binding={entry.speciesKey}>
                #{entry.acceptedIndex}: {entry.speciesKey}; {entry.binding.kind}
                {'side' in entry.binding ? `; ${entry.binding.side}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Взаимодействия состава">
        <h3>Взаимодействия</h3>
        <SymbiontInteractionFields
          emptyText="Взаимодействий между видами нет."
          value={projection.interactionGraph}
        />
      </section>
      <section aria-label="Последствия подавления, разрушения и поглощения">
        <h3>Последствия</h3>
        <SymbiontInteractionFields
          emptyText="Последствий подавления, разрушения и поглощения нет."
          value={projection.suppressionDestructionAbsorptionPreview}
        />
      </section>

      <section aria-label="Политика дубликатов">
        <h3>Дубликаты и receipts</h3>
        <p data-duplicate-policy={projection.duplicatePolicy.kind}>
          Политика: {projection.duplicatePolicy.kind}
        </p>
        {projection.duplicatePolicy.kind === 'FORBIDDEN' ? (
          <p data-composition-duplicates="empty">Дубликаты запрещены ручным составом.</p>
        ) : projection.duplicatePolicy.kind === 'NOT_APPLICABLE' ? (
          <p data-composition-duplicates="empty">Чистый не имеет симбионтов.</p>
        ) : projection.duplicatePolicy.receipts.length === 0 ? (
          <p data-composition-duplicates="empty">Дубликатов и отдельных reroll receipts нет.</p>
        ) : (
          <ul data-composition-duplicates="ready">
            {projection.duplicatePolicy.receipts.map((receipt) => (
              <li key={receipt.rollReceiptId} data-composition-duplicate={receipt.rollReceiptId}>
                {receipt.speciesKey}; дубликат #{receipt.duplicateOfAcceptedIndex}; request{' '}
                {receipt.rollRequestId}; receipt {receipt.rollReceiptId}
              </li>
            ))}
          </ul>
        )}
        {projection.randomReceiptIds.length === 0 ? (
          <p data-composition-random-receipts="empty">AUTO random receipts отсутствуют.</p>
        ) : (
          <ul data-composition-random-receipts="ready">
            {projection.randomReceiptIds.map((receiptId) => (
              <li key={receiptId}>{receiptId}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Поправки характеристик симбионтов">
        <h3>Поправки по видам</h3>
        {projection.symbiontModifierBreakdown.bySpecies.length === 0 ? (
          <p data-symbiont-modifiers="empty">Поправок по видам нет.</p>
        ) : (
          projection.symbiontModifierBreakdown.bySpecies.map((entry) => (
            <article
              key={entry.acceptedIndex}
              data-symbiont-modifier-species={entry.speciesKey}
              data-symbiont-modifier-status={entry.status}
            >
              <h4>{entry.speciesLabel}</h4>
              <p>{entry.status}</p>
              {entry.effect.kind === 'INACTIVE' ? (
                <p data-symbiont-modifier-effect="INACTIVE">Поправки этого вида неактивны.</p>
              ) : (
                <StatModifierEffectFields effect={entry.effect} />
              )}
            </article>
          ))
        )}
        <h3>Итоговые поправки</h3>
        <div data-symbiont-modifier-total>
          <StatModifierEffectFields effect={projection.symbiontModifierBreakdown.total} />
        </div>
      </section>
    </section>
  );
}

function AbandonmentDialogFields({
  layer,
}: {
  readonly layer: ConfirmedPresentationLayer;
}): ReactElement | null {
  if (layer.formId !== 'CHR-028') return null;
  const projection = layer.projection;
  return (
    <section
      aria-labelledby="chr-028-warning-title"
      data-chr-028-decision={projection.decision ?? 'WARNING'}
    >
      <h2 id="chr-028-warning-title">
        {projection.decision === null ? 'Необратимый отказ от набора' : 'Отказ подтверждён'}
      </h2>
      <dl>
        <dt>originDecisionFormId</dt>
        <dd>{projection.originDecisionFormId}</dd>
        <dt>transitionKind</dt>
        <dd>{projection.transitionKind}</dd>
        <dt>abandonedSetReceiptIds</dt>
        <dd>
          <pre>{JSON.stringify(projection.abandonedSetReceiptIds, null, 2)}</pre>
        </dd>
        <dt>irreversibleConsequences</dt>
        <dd>
          <pre>{JSON.stringify(projection.irreversibleConsequences, null, 2)}</pre>
        </dd>
      </dl>
    </section>
  );
}

function NpcInputBufferControls(props: {
  readonly buffer: NpcInputBufferState | null;
  readonly connection: () => ProjectionConnection | null;
  readonly notice: (value: string | null) => void;
}) {
  const buffer = props.buffer;
  const report = (value: ReturnType<ProjectionConnection['applyNpcInput']> | undefined) =>
    props.notice(value?.ok ? null : (value?.detail ?? 'Соединение НПС недоступно.'));
  return (
    <>
      {buffer !== null && (
        <section aria-label="Локальный ввод НПС">
          <p role={buffer.conflict ? 'alert' : 'status'}>
            {buffer.conflict
              ? 'Хост изменил форму или попытку. Локальный ввод сохранён, но не переносится на новое состояние. Отмените ввод, чтобы продолжить.'
              : 'Изменения пока находятся в этом окне. Подтвердите ввод перед переходом к следующему этапу.'}
          </p>
          <button
            type="button"
            disabled={!buffer.canApply}
            onClick={() => report(props.connection()?.applyNpcInput())}
          >
            Подтвердить ввод
          </button>
          <button
            type="button"
            disabled={!buffer.canDiscard}
            onClick={() => report(props.connection()?.discardNpcInput())}
          >
            Отменить ввод
          </button>
        </section>
      )}
    </>
  );
}
function NpcContent({
  control,
  connection,
  notice,
}: {
  readonly control: NpcControlPresentation;
  readonly connection: () => ProjectionConnection | null;
  readonly notice: (value: string | null) => void;
}) {
  type DiseaseInput = NonNullable<
    Extract<
      NpcControlPresentation,
      { formId: 'NPC-016' }
    >['presentation']['diseasePreparationOrNull']
  >['input'];
  const [diseaseChoice, setDiseaseChoice] = useState<{
    capabilityKey: string;
    input: DiseaseInput;
  } | null>(null);
  const [continuationDraft, setContinuationDraft] = useState<NpcContinuationDraft | null>(null);
  type WoundInput = NonNullable<
    Extract<NpcControlPresentation, { formId: 'NPC-016' }>['presentation']['woundPreparationOrNull']
  >['input'];
  const [woundChoice, setWoundChoice] = useState<{
    capabilityKey: string;
    input: WoundInput;
  } | null>(null);
  const result = (value: ReturnType<ProjectionConnection['replaceNpcStage']> | undefined) =>
    notice(value?.ok ? null : (value?.detail ?? 'Соединение НПС недоступно.'));
  switch (control.formId) {
    case 'NPC-001':
      return (
        <NpcLibraryContent
          presentation={control.presentation}
          onSelect={(id) => result(connection()?.selectNpc(id))}
        />
      );
    case 'NPC-002':
      return (
        <NpcIdentityFields
          presentation={control.presentation}
          onChange={(values) => result(connection()?.stageNpcInput({ formId: 'NPC-002', values }))}
          onArtBusy={(key, busy) => connection()?.setNpcInputPending(key, busy)}
          onArtEdit={(key, edit) => result(connection()?.replaceNpcArt(key, edit))}
        />
      );
    case 'NPC-003':
      return <NpcSheetContent sheet={control.presentation} />;
    case 'NPC-007':
      return (
        <NpcHistoryContent
          presentation={control.presentation}
          onSelect={(version) => result(connection()?.selectNpcHistory(version))}
        />
      );
    case 'NPC-011':
      return (
        <NpcSchemaFields
          presentation={control.presentation}
          onChange={(values) => result(connection()?.stageNpcInput({ formId: 'NPC-011', values }))}
        />
      );
    case 'NPC-012':
      return (
        <NpcStatsFields
          presentation={control.presentation}
          onChange={(values) => result(connection()?.stageNpcInput({ formId: 'NPC-012', values }))}
        />
      );
    case 'NPC-013':
      return (
        <NpcSymbiontsFields
          presentation={control.presentation}
          onChange={(values) => result(connection()?.stageNpcInput({ formId: 'NPC-013', values }))}
          onAdd={() => result(connection()?.reserveNpcSymbiont())}
          continuationDraft={continuationDraft}
          onContinuation={(intent) => {
            const capability = control.presentation.continuations.find(
              (entry) => entry.capabilityKey === intent.capabilityKey,
            );
            if (capability === undefined) {
              notice('Продолжение состава изменилось. Используйте текущую форму.');
              return;
            }
            if (intent.kind !== 'SUBMIT') {
              setContinuationDraft((previous) => {
                const current: NpcContinuationDraft =
                  previous?.capabilityKey === intent.capabilityKey
                    ? previous
                    : {
                        capabilityKey: intent.capabilityKey,
                        manualFaces: {},
                        selectedSkills: null,
                      };
                return intent.kind === 'SET_MANUAL_FACE'
                  ? {
                      ...current,
                      manualFaces: { ...current.manualFaces, [intent.rollKey]: intent.input },
                    }
                  : { ...current, selectedSkills: intent.input };
              });
              notice(null);
              return;
            }
            const local =
              continuationDraft?.capabilityKey === capability.capabilityKey
                ? continuationDraft
                : null;
            if (capability.kind === 'CONFIRM_COMPOSITION') {
              result(connection()?.confirmNpcComposition(capability.capabilityKey));
              return;
            }
            if (capability.kind === 'ADVISER_SKILLS') {
              const selected =
                local?.selectedSkills ??
                capability.skills.selected.map((entry) => ({
                  skillKey: { kind: 'ENTERED' as const, value: entry.skillKey },
                  targetBonus: { kind: 'ENTERED' as const, value: entry.targetBonus },
                }));
              const selectedSkills: { skillKey: string; targetBonus: number }[] = [];
              for (const row of selected) {
                if (row.skillKey.kind !== 'ENTERED' || row.targetBonus.kind !== 'ENTERED') {
                  notice('Выберите навык и его бонус в каждой строке Советника.');
                  return;
                }
                selectedSkills.push({
                  skillKey: row.skillKey.value,
                  targetBonus: row.targetBonus.value,
                });
              }
              result(
                connection()?.resolveNpcComposition(capability.capabilityKey, {
                  kind: 'ADVISER_SKILLS',
                  selectedSkills,
                }),
              );
              return;
            }
            if (
              capability.kind === 'GROSS_SKILL_GRANT' ||
              capability.kind === 'TROGR_STAT_CLOSURE'
            ) {
              result(
                connection()?.resolveNpcComposition(capability.capabilityKey, {
                  kind: capability.kind,
                }),
              );
              return;
            }
            const manualFaces: number[] = [];
            if (capability.diceMode === 'MANUAL') {
              for (const roll of capability.rolls) {
                const input = local?.manualFaces[roll.key] ?? roll.input;
                if (
                  input.kind !== 'ENTERED' ||
                  !Number.isInteger(input.value) ||
                  input.value < 1 ||
                  input.value > roll.dieSides
                ) {
                  notice(`Введите результат для «${roll.label}» от 1 до ${roll.dieSides}.`);
                  return;
                }
                manualFaces.push(input.value);
              }
            } else if (capability.diceMode !== 'AUTO') {
              notice('Хост не предоставил режим броска для этого продолжения.');
              return;
            }
            result(
              connection()?.resolveNpcComposition(capability.capabilityKey, {
                kind: capability.kind,
                manualFaces: capability.diceMode === 'MANUAL' ? manualFaces : null,
              }),
            );
          }}
        />
      );
    case 'NPC-014':
      return (
        <NpcSkillsFields
          presentation={control.presentation}
          onChange={(values) => result(connection()?.stageNpcInput({ formId: 'NPC-014', values }))}
        />
      );
    case 'NPC-015':
      return (
        <>
          <NpcInventoryFields
            presentation={control.presentation}
            onChange={(values) =>
              result(connection()?.stageNpcInput({ formId: 'NPC-015', values }))
            }
            onAdd={() => result(connection()?.reserveNpcItem())}
            onRestore={(key, itemInstanceId) =>
              result(connection()?.restoreNpcItem(key, itemInstanceId))
            }
            onReserveCustomItem={(key) => result(connection()?.reserveNpcCustomItem(key))}
            onReserveCustomModifier={(key, itemInstanceId) =>
              result(connection()?.reserveNpcCustomModifier(key, itemInstanceId))
            }
            onReserveCustomProfileVersion={(key, itemInstanceId, profileId, profileVersionId) =>
              result(
                connection()?.reserveNpcCustomProfileVersion(
                  key,
                  itemInstanceId,
                  profileId,
                  profileVersionId,
                ),
              )
            }
            onReserveComposite={(itemTypeId) =>
              result(connection()?.reserveNpcCompositeItem(itemTypeId))
            }
            onConfirmCompatibility={(key, reason) =>
              result(connection()?.confirmNpcEquipmentCompatibility(key, reason))
            }
          />
          <NpcPoisonCoatingFields
            presentation={control.presentation}
            onSubmit={(input) => result(connection()?.prepareNpcPoisonCoating(input))}
            onRemove={(input) => result(connection()?.removeNpcPoisonCoating(input))}
          />
        </>
      );
    case 'NPC-016': {
      const preparation = control.presentation.diseasePreparationOrNull;
      const woundPreparation = control.presentation.woundPreparationOrNull;
      const woundInput =
        woundPreparation !== null && woundChoice?.capabilityKey === woundPreparation.capabilityKey
          ? woundChoice.input
          : woundPreparation?.input;
      const woundComplete =
        woundInput !== undefined &&
        woundInput.woundType.kind === 'ENTERED' &&
        woundInput.regionId.kind === 'ENTERED' &&
        (woundInput.woundType.value === 'GENERIC' ||
          (woundInput.damagePerTick.kind === 'ENTERED' &&
            Number.isFinite(woundInput.damagePerTick.value) &&
            woundInput.damagePerTick.value >= 0));
      const selected =
        preparation !== null && diseaseChoice?.capabilityKey === preparation.capabilityKey
          ? diseaseChoice.input
          : (preparation?.input ?? { kind: 'UNSET' as const });
      return (
        <>
          <NpcInitialStateFields
            presentation={{
              ...control.presentation,
              woundPreparationOrNull:
                woundPreparation === null || woundInput === undefined
                  ? null
                  : {
                      ...woundPreparation,
                      input: woundInput,
                      canSubmit: woundPreparation.canSubmit && woundComplete,
                    },
              diseasePreparationOrNull:
                preparation === null
                  ? null
                  : {
                      ...preparation,
                      input: selected,
                      canSubmit: preparation.canSubmit && selected.kind === 'ENTERED',
                    },
            }}
            onChange={(values) =>
              result(connection()?.stageNpcInput({ formId: 'NPC-016', values }))
            }
            onPreparation={(intent) => {
              const state = control.presentation.state;
              if (
                preparation === null ||
                intent.capabilityKey !== preparation.capabilityKey ||
                state.readOnly ||
                state.pending ||
                state.dirty ||
                state.localEditDirty === true
              ) {
                notice('Подготовка болезни недоступна для текущей формы.');
                return;
              }
              if (intent.kind === 'SET_DISEASE') {
                const input = intent.input;
                if (
                  input.kind === 'ENTERED' &&
                  !preparation.choices.some((choice) => choice.value === input.value)
                ) {
                  notice('Неизвестная болезнь.');
                  return;
                }
                setDiseaseChoice({ capabilityKey: preparation.capabilityKey, input: intent.input });
                notice(null);
                return;
              }
              if (selected.kind !== 'ENTERED') {
                notice('Выберите болезнь для подготовки.');
                return;
              }
              result(connection()?.reserveNpcDisease(preparation.capabilityKey, selected.value));
            }}
            onTraumaPreparation={(capabilityKey) =>
              result(connection()?.reserveNpcTrauma(capabilityKey))
            }
            onWoundPreparation={(intent) => {
              const state = control.presentation.state;
              if (
                woundPreparation === null ||
                intent.capabilityKey !== woundPreparation.capabilityKey ||
                !woundPreparation.canSubmit ||
                state.readOnly ||
                state.pending ||
                state.dirty ||
                state.localEditDirty === true
              ) {
                notice('Назначение раны недоступно для текущей формы.');
                return;
              }
              if (intent.kind === 'SET_INPUT') {
                setWoundChoice({ capabilityKey: intent.capabilityKey, input: intent.input });
                notice(null);
                return;
              }
              if (
                woundInput === undefined ||
                !woundComplete ||
                woundInput.woundType.kind !== 'ENTERED' ||
                woundInput.regionId.kind !== 'ENTERED'
              ) {
                notice('Выберите вид и область раны, а для кровотечения введите урон за тик.');
                return;
              }
              if (woundInput.woundType.value === 'GENERIC')
                result(
                  connection()?.prepareNpcWound(woundPreparation.capabilityKey, {
                    woundType: 'GENERIC',
                    regionId: woundInput.regionId.value,
                  }),
                );
              else if (woundInput.damagePerTick.kind === 'ENTERED')
                result(
                  connection()?.prepareNpcWound(woundPreparation.capabilityKey, {
                    woundType: 'BLEEDING',
                    regionId: woundInput.regionId.value,
                    damagePerTick: woundInput.damagePerTick.value,
                  }),
                );
            }}
          />
          <NpcEffectPreparationFields
            presentation={control.presentation}
            onAlcohol={(key, input) => result(connection()?.prepareNpcAlcohol(key, input))}
            onHpMode={(input) => result(connection()?.prepareNpcHpMode(input))}
            onFormalControl={(input) => result(connection()?.prepareNpcFormalControl(input))}
            onLifeRoll={(input) => result(connection()?.prepareNpcLifeRoll(input))}
            onLifeState={(input) => result(connection()?.prepareNpcLifeState(input))}
            onWeaverState={(input) => result(connection()?.prepareNpcWeaverState(input))}
            onWeaverRemove={(input) => result(connection()?.removeNpcWeaverState(input))}
          />
          <NpcPoisonModeFields
            presentation={control.presentation}
            onSubmit={(input) => result(connection()?.setNpcPoisonMode(input))}
          />
        </>
      );
    }
    case 'NPC-017':
      return <NpcFinalReviewContent presentation={control.presentation} />;
  }
}
export function App(): ReactElement {
  const [state, setState] = useState<WebClientState>({ kind: 'connecting' });
  const [archiveId, setArchiveId] = useState('');
  const [archiveCharacterId, setArchiveCharacterId] = useState('');
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [npcControls, setNpcControls] = useState<NpcControlPresentation | null>(null);
  const [npcInputBuffer, setNpcInputBuffer] = useState<NpcInputBufferState | null>(null);
  const [identityDraft, setIdentityDraft] = useState<IdentityDraftClientState | null>(null);
  const [campaignDraft, setCampaignDraft] = useState<CampaignDraftClientState | null>(null);
  const [networkDraft, setNetworkDraft] = useState<NetworkDraftClientState | null>(null);
  const [gmRequestDraft, setGmRequestDraft] = useState<NetworkGmRequestDraftClientState | null>(
    null,
  );
  const [campaignPeerState, setCampaignPeerState] = useState<CampaignPeerStateV3Message | null>(
    null,
  );
  const [networkQrScanSequence, setNetworkQrScanSequence] = useState(0);
  const [networkImageReadPending, setNetworkImageReadPending] = useState(false);
  const [enemyArtReadPending, setEnemyArtReadPending] = useState(false);
  const [creationChoiceDraft, setCreationChoiceDraft] =
    useState<CharacterCreationChoiceDraft | null>(null);
  const [creationRollDraft, setCreationRollDraft] = useState<CharacterCreationRollDraft | null>(
    null,
  );
  const [statAssignmentDraft, setStatAssignmentDraft] =
    useState<CharacterStatAssignmentDraft | null>(null);
  const [skillSelectionDraft, setSkillSelectionDraft] =
    useState<CharacterSkillSelectionDraft | null>(null);
  const [randomSymbiontDraft, setRandomSymbiontDraft] = useState<RandomSymbiontDraft | null>(null);
  const [advisorSkillSelectionDraft, setAdvisorSkillSelectionDraft] =
    useState<AdvisorSkillSelectionDraft | null>(null);
  const intelligenceFloorManualFaceRef = useRef<{
    readonly rollScope: string | null;
    readonly face: number | null;
  } | null>(null);
  const [skillCardDraft, setSkillCardDraft] = useState<CharacterSkillCardDraft | null>(null);
  const [manualCompositionDraft, setManualCompositionDraft] =
    useState<ManualCompositionDraft | null>(null);
  const [armorBundleDraft, setArmorBundleDraft] = useState<ArmorBundleDraft | null>(null);
  const [startingWeaponDraft, setStartingWeaponDraft] = useState<StartingWeaponDraft | null>(null);
  const [characterArtReadPending, setCharacterArtReadPending] = useState(false);
  const lifecycleEditorRef = useRef<CampaignLifecycleEditor | null>(null);
  const checkpointVersionRef = useRef<HTMLSelectElement>(null);
  const setLifecycleEditor = useCallback((editor: CampaignLifecycleEditor | null) => {
    lifecycleEditorRef.current = editor;
  }, []);
  const takeLifecycleInputs = () => {
    const editor = lifecycleEditorRef.current;
    if (editor === null) return {};
    try {
      return editor.readInputs();
    } finally {
      editor.clearSecrets();
    }
  };
  const lobbyTimeRef = useRef<InitialCampaignTimeInput | null>(null);
  const changeLobbyTime = useCallback((value: InitialCampaignTimeInput | null) => {
    lobbyTimeRef.current = value;
  }, []);
  const selectedHostFinals = useRef<{ scope: string; ids: readonly string[] } | null>(null);
  const targetHostSeat = useRef<{ scope: string; id: string } | null>(null);
  const importTarget = useRef<{ scope: string; id: string } | null>(null);
  const connectionRef = useRef<ProjectionConnection | null>(null);
  const recipientLabel = useRef<HTMLInputElement | null>(null);
  const fetchNativeArtwork = useCallback(
    (url: URL, signal: AbortSignal) =>
      connectionRef.current?.fetchNativeGmArtwork(url, signal) ?? null,
    [],
  );
  const enemyInputRef = useRef<JsonObject | null>({});
  const enemyStatsDraftRef = useRef<JsonObject | null>(null);

  useEffect(() => {
    let projectionVisible = false;
    const connection = connectProjection(
      (next) => {
        if (next.kind === 'awaiting-snapshot' && next.localHandoff && projectionVisible) {
          // Remove the sheet before sending the navigation intent or freezing the page for back/forward cache.
          projectionVisible = false;
          flushSync(() => {
            enemyInputRef.current = null;
            enemyStatsDraftRef.current = null;
            intelligenceFloorManualFaceRef.current = null;
            lifecycleEditorRef.current?.clearSecrets();
            lifecycleEditorRef.current = null;
            lobbyTimeRef.current = null;
            targetHostSeat.current = null;
            importTarget.current = null;
            selectedHostFinals.current = null;
            setArchiveId('');
            setArchiveCharacterId('');
            setCampaignDraft(null);
            setNetworkDraft(null);
            setGmRequestDraft(null);
            setCampaignPeerState(null);
            setNpcControls(null);
            setNpcInputBuffer(null);
            setEnemyArtReadPending(false);
            setCharacterArtReadPending(false);
            setNetworkImageReadPending(false);
            setActionNotice(null);
            setState(next);
          });
          return;
        }
        projectionVisible = confirmedSnapshot(next) !== null;
        // Even equal revisions in two archives do not identify the same visit.
        setArchiveId('');
        setArchiveCharacterId('');
        if (
          next.kind === 'awaiting-snapshot' ||
          (next.kind === 'ready' && next.snapshot.formId === 'APP-003')
        )
          setActionNotice(null);
        setState(next);
      },
      setIdentityDraft,
      setCreationChoiceDraft,
      setCreationRollDraft,
      setStatAssignmentDraft,
      setSkillSelectionDraft,
      setRandomSymbiontDraft,
      setAdvisorSkillSelectionDraft,
      setSkillCardDraft,
      setManualCompositionDraft,
      setArmorBundleDraft,
      setStartingWeaponDraft,
      (file) => {
        void downloadPostSaveFile(file)
          .then(() => setActionNotice('Экспортированный файл передан браузеру.'))
          .catch(() => setActionNotice('Не удалось сохранить экспортированный файл.'));
      },
      (result) => {
        if (result.variant === 'VARIANT_CREATE')
          setActionNotice('Новый вариант сохранён в локальной библиотеке.');
        else if (result.variant === 'METADATA_PATCH')
          setActionNotice('Локальные имя, описание и арт сохранены.');
        else if (result.variant === 'RESTORE')
          setActionNotice(
            result.restoredCheckpointOrNull?.corruptTailIgnored === true
              ? 'Восстановлен полный checkpoint; повреждённый незавершённый хвост отброшен.'
              : 'Подтверждённый checkpoint восстановлен.',
          );
      },
      setCampaignDraft,
      setNetworkDraft,
      setGmRequestDraft,
      setCampaignPeerState,
      (controls, buffer) => {
        setNpcControls(controls);
        setNpcInputBuffer(buffer);
      },
    );
    connectionRef.current = connection;
    return () => {
      connectionRef.current = null;
      connection.disconnect();
    };
  }, []);

  const snapshot = confirmedSnapshot(state);
  const gmImportView =
    snapshot && isGmImportForm(snapshot.formId)
      ? gmImportProjectionValue(snapshot.projection)
      : null;
  const peerBlocked =
    campaignPeerScope(snapshot) !== null &&
    (campaignPeerState === null ||
      campaignPeerState.connectionState !== 'CONNECTED' ||
      campaignPeerState.formOrNull !== null);
  const recipient = snapshot?.projection['importedRecipient']
    ? importPeerCurrentValue(snapshot.projection['importedRecipient'])
    : null;
  const localImport = snapshot?.projection['localImport']
    ? localImportDeliveryValue(snapshot.projection['localImport'])
    : null;
  const recipientAddress = localImport?.address ?? recipient?.registration.address;
  const recipientOffer = localImport?.offer ?? recipient?.offerOrNull;
  const admission = localImport?.admissionOrNull ?? recipient?.admissionOrNull;
  const intelligenceFloorRollScope =
    snapshot?.formId === 'CHR-041' &&
    'compositionDraftRevision' in snapshot.projection &&
    snapshot.projection.trogrSuppressionState.kind === 'SUPPRESSED'
      ? `${JSON.stringify(snapshot.projection.compositionDraftRevision)}:${snapshot.projection.trogrSuppressionState.rollRequestIdOrNull ?? ''}:${snapshot.projection.trogrSuppressionState.rollReceiptIdOrNull ?? ''}`
      : null;
  const interactive =
    state.kind === 'ready' ||
    state.kind === 'command-refusal' ||
    state.kind === 'navigation-refusal';
  useEffect(() => {
    if (state.kind !== 'ready') return;
    window.history.replaceState(null, '', state.snapshot.path);
  }, [state]);
  const availableActionKeys = (
    characterArtReadPending && snapshot?.formId === 'CHR-001'
      ? snapshot.availableActionKeys.filter(
          (actionKey) => actionKey !== CHR_001_CHECKPOINT_ACTION_KEY,
        )
      : snapshot?.availableActionKeys
  )?.filter(
    (actionKey) =>
      (!isArchiveSelectionAction(actionKey) || archiveId !== '') &&
      (actionKey !== 'CMP-012::CTA::001' || archiveCharacterId !== '') &&
      actionKey !== 'CHR-043::CTA::001' &&
      actionKey !== 'GM-002::CTA::007' &&
      !Object.hasOwn(GM_LINK_COMMANDS, actionKey) &&
      actionKey !== CHR_017_MANUAL_CARD_ACTION_KEY &&
      actionKey !== CHR_018_MANUAL_BINDING_ACTION_KEY &&
      actionKey !== CHR_041_MANUAL_IW_ACTION_KEY &&
      actionKey !== CHR_021_ROLL_ACTION_KEY &&
      actionKey !== CHR_022_ROLL_ACTION_KEY &&
      actionKey !== CHR_038_ROLL_ACTION_KEY &&
      actionKey !== CHR_037_EDIT_ACTION_KEY &&
      actionKey !== CHR_037_ROLL_ACTION_KEY &&
      actionKey !== 'CHR-040::CTA::004' &&
      actionKey !== 'APP-010::CTA::004' &&
      actionKey !== 'APP-010::CTA::005' &&
      actionKey !== 'APP-010::CTA::006' &&
      (actionKey !== CHR_023_SUBMIT_ACTION_KEY ||
        snapshot?.projection['requestStatus'] !== 'DRAFT'),
  );
  const correction = snapshot !== null && Object.hasOwn(snapshot.projection, 'correctionContext');
  const correctionCommandActions = new Set<string>(
    Object.values(CORRECTION_COMMANDS).map((v) => v[1]),
  );
  const layers = snapshot?.layers ?? [];
  const lobbyActive =
    snapshot?.formId === 'NET-016' &&
    snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
    snapshot.hostSeat.target.kind === 'GM' &&
    snapshot.availableActionKeys.includes('NET-016::CTA::006')
      ? snapshot.hostSeat
      : null;
  const lobbyScope =
    lobbyActive && snapshot
      ? lobbyActive.receiptId + ':' + snapshot.revisions.projectionRevision
      : null;
  const applicantActive =
    snapshot?.formId === 'NET-017' &&
    snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
    snapshot.hostSeat.target.kind === 'GM' &&
    snapshot.availableActionKeys.includes('NET-017::CTA::011')
      ? snapshot.hostSeat
      : null;
  const applicantScope =
    applicantActive && snapshot && applicantActive.applicants?.length
      ? 'request:' + applicantActive.receiptId + ':' + snapshot.revisions.projectionRevision
      : null;
  const imports =
    snapshot?.formId === 'NET-017' &&
    snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
    snapshot.availableActionKeys.includes('NET-017::CTA::012')
      ? snapshot.hostSeat.imports
      : undefined;
  const importScope =
    imports && snapshot
      ? JSON.stringify([snapshot.revisions, imports.map((entry) => entry.ownerClaimReceiptId)])
      : null;
  const libraryScope =
    snapshot?.formId === 'APP-004' && snapshot.hostSeat?.hostSeatView === 'ACTIVE'
      ? snapshot.hostSeat.receiptId + ':' + snapshot.revisions.projectionRevision
      : null;
  const hostSelection =
    snapshot?.hostSeat?.hostSeatView === 'ACTIVE'
      ? snapshot.hostSeat.selectedSourceUuids
      : undefined;
  useEffect(() => {
    if (targetHostSeat.current?.scope !== (lobbyScope ?? applicantScope))
      targetHostSeat.current = null;
    if (selectedHostFinals.current?.scope !== libraryScope) selectedHostFinals.current = null;
    if (importTarget.current?.scope !== importScope) importTarget.current = null;
  }, [lobbyScope, applicantScope, libraryScope, importScope]);
  if (
    snapshot?.hostSeat &&
    (snapshot.formId === 'APP-003' ||
      snapshot.formId === 'CMP-009' ||
      snapshot.hostSeat.hostSeatView === 'BIND_SELECTOR')
  ) {
    const form = snapshot.hostSeat.hostSeatView === 'MANAGE' ? snapshot : (layers[0] ?? snapshot);
    return (
      <>
        <ConnectionBanner state={state} />
        <HostSeatPanel
          key={form.formId + ':' + snapshot.hostSeat.revision}
          view={snapshot.hostSeat}
          formId={form.formId}
          actions={form.availableActionKeys}
          enabled={interactive}
          getConnection={() => connectionRef.current}
        />
        {snapshot.hostActive ? (
          <HostSeatPanel
            formId="PLY-029"
            view={snapshot.hostActive}
            actions={[]}
            enabled={true}
            getConnection={() => null}
          />
        ) : null}
      </>
    );
  }
  if (
    snapshot?.formId === 'APP-003' ||
    (snapshot?.formId === 'APP-004' && snapshot.projection['ordinarySeatView'] === 'LIBRARY')
  ) {
    const form = layers[0] ?? snapshot;
    const view = ordinarySeatViewValue(form.projection);
    return (
      <>
        <ConnectionBanner state={state} />
        {state.kind === 'disconnected' ? (
          <button onClick={() => connectionRef.current?.reconnect()}>Переподключиться</button>
        ) : snapshot.canResumeOrdinarySeat && interactive ? (
          <button onClick={() => connectionRef.current?.resumeOrdinarySeat()}>
            Переподключиться
          </button>
        ) : null}
        <OrdinarySeatPanel
          key={form.formId + ':' + view.revision}
          formId={form.formId}
          view={view}
          enabled={interactive}
          actions={form.availableActionKeys}
          getConnection={() => connectionRef.current}
        />
      </>
    );
  }
  const activeCreationChoice =
    creationChoiceDraft?.formId === snapshot?.formId ? creationChoiceDraft : null;
  return (
    <>
      <ConnectionBanner state={state} />
      {state.kind === 'client-error' && state.detail === LOCAL_ROLE_CHOICE_DETAIL ? (
        <section aria-label="Выбор локальной роли">
          <button onClick={() => connectionRef.current?.chooseLocalRole('player')}>
            Продолжить как игрок
          </button>
          <button onClick={() => connectionRef.current?.chooseLocalRole('gm')}>
            Продолжить как мастер
          </button>
        </section>
      ) : null}
      {state.kind === 'disconnected' ? (
        <button onClick={() => connectionRef.current?.reconnect()}>Переподключиться</button>
      ) : null}
      {state.kind === 'awaiting-snapshot' && state.localHandoff ? null : snapshot === null ? (
        <section data-app-001-data="missing">
          <h2>Данные APP-001 отсутствуют</h2>
          <p>Клиент не вычисляет и не кэширует обязательные поля вместо хоста.</p>
        </section>
      ) : (
        <>
          <HostProjection snapshot={snapshot} />
          {campaignPeerState === null ? null : (
            <CampaignPeerConnection
              state={campaignPeerState}
              enabled={interactive}
              onAction={(key, endpoint) =>
                connectionRef.current?.requestCampaignPeerAction(key, endpoint) ?? {
                  ok: false,
                  detail: 'connection unavailable',
                }
              }
            />
          )}
          <fieldset
            disabled={
              !interactive ||
              peerBlocked ||
              (layers.some(
                (l) => !(l.formId === 'PLY-029' && snapshot.hostSeat?.hostSeatView === 'ACTIVE'),
              ) &&
                snapshot.formId !== 'PLY-001') ||
              networkImageReadPending ||
              enemyArtReadPending
            }
          >
            <legend>AtlasForm {snapshot.formId}</legend>
            {applicantScope !== null && applicantActive?.applicants ? (
              <label key={applicantScope}>
                Локальная заявка для передачи
                <select
                  defaultValue={
                    applicantActive.applicants.find(
                      (a) => a.requestId === snapshot.projection['selectedRequestIdOrNull'],
                    )?.requestId ?? ''
                  }
                  onChange={(e) => {
                    targetHostSeat.current = { scope: applicantScope, id: e.target.value };
                  }}
                >
                  <option value="">Выберите заявку</option>
                  {applicantActive.applicants.map((a) => (
                    <option key={a.requestId} value={a.requestId}>
                      {a.targetProfileLabel} ({a.targetLocalOwnerId}) · {a.requestId}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {importScope !== null && imports ? (
              <label key={importScope}>
                Получатель импорта на этом компьютере
                <select
                  defaultValue=""
                  onChange={(e) => {
                    importTarget.current = { scope: importScope, id: e.target.value };
                  }}
                >
                  <option value="">Выберите профиль и кандидата</option>
                  {imports.map((entry) => (
                    <option key={entry.ownerClaimReceiptId} value={entry.ownerClaimReceiptId}>
                      {entry.targetProfileLabel} ({entry.targetLocalOwnerId}) · {entry.candidateId}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {lobbyScope !== null && lobbyActive?.seats ? (
              <label key={lobbyScope}>
                Место для передачи
                <select
                  defaultValue=""
                  onChange={(e) => {
                    targetHostSeat.current = { scope: lobbyScope, id: e.target.value };
                  }}
                >
                  <option value="">Выберите место</option>
                  {lobbyActive.seats.map((s) => (
                    <option key={s.localControllerSeatId} value={s.localControllerSeatId}>
                      Игрок {s.ordinal}: {s.targetProfileLabel} ({s.targetLocalOwnerId})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {libraryScope !== null && hostSelection !== undefined ? (
              <OwnedFinalSelection
                key={libraryScope}
                library={snapshot.projection as App004Projection}
                selectedSourceUuids={hostSelection}
                enabled={interactive && snapshot.availableActionKeys.includes('APP-004::CTA::002')}
                onChange={(ids) => {
                  selectedHostFinals.current = { scope: libraryScope, ids };
                }}
              />
            ) : null}
            <NpcInputBufferControls
              buffer={npcInputBuffer}
              connection={() => connectionRef.current}
              notice={setActionNotice}
            />
            {isEnemyAuthoringForm(snapshot.formId) ? (
              <EnemyAuthoringContent
                key={
                  snapshot.formId +
                  String(snapshot.enemyEditorRevision ?? snapshot.revisions.projectionRevision)
                }
                projection={snapshot.projection}
                artEditingEnabled={
                  interactive &&
                  snapshot.availableActionKeys.length > 0 &&
                  snapshot.executableWorkflowCommandIds.includes('UI-CMD-ENEMY-DRAFT-PATCH')
                }
                onArtReadPending={setEnemyArtReadPending}
                onStage={(stage, data) => {
                  const result = connectionRef.current?.submitEnemyStage(
                    stage,
                    data,
                    snapshot.projection,
                  ) ?? {
                    ok: false,
                    detail: 'Редактирование недоступно.',
                  };
                  setActionNotice(result.ok ? null : result.detail);
                  return result;
                }}
                onSelectVersion={(identity) => {
                  const result = connectionRef.current?.selectEnemyLibrary(
                    identity.kind === 'SENTIENT' ? 'SENTIENT_ENEMIES' : 'MONSTERS',
                    null,
                    identity,
                  );
                  setActionNotice(result?.ok ? null : (result?.detail ?? 'История недоступна.'));
                }}
                onValue={(data) => {
                  enemyInputRef.current = data;
                }}
                onMonsterDraft={(data) => {
                  enemyStatsDraftRef.current = data;
                }}
                onPrepare={(data) => {
                  const result = connectionRef.current?.submitEnemyStage(
                    snapshot.formId === 'ENM-015'
                      ? 'MONSTER_SYMBIONT'
                      : snapshot.formId === 'ENM-007'
                        ? 'SENTIENT_BUILD'
                        : 'SENTIENT_SYMBIONTS',
                    data,
                  ) ?? { ok: false, detail: 'Подготовка этапа недоступна.' };
                  setActionNotice(result.ok ? null : result.detail);
                  return result;
                }}
              />
            ) : null}
            {isEnemyLibraryForm(snapshot.formId) ? (
              <EnemyLibraryContent
                projection={snapshot.projection}
                onSelect={(tab, selection, userSelection) => {
                  const result = connectionRef.current?.selectEnemyLibrary(
                    tab,
                    selection,
                    userSelection,
                  );
                  setActionNotice(result?.ok ? null : (result?.detail ?? 'Каталог недоступен.'));
                }}
              />
            ) : null}
            {isNpcControlForm(snapshot.formId) && npcControls?.formId === snapshot.formId ? (
              <NpcContent
                key={
                  npcControls.formId === 'NPC-013' ? npcControls.presentation.bindingKey : undefined
                }
                control={npcControls}
                connection={() => connectionRef.current}
                notice={setActionNotice}
              />
            ) : null}
            {snapshot.formId === 'CMP-008' || snapshot.formId === 'CMP-010' ? (
              <CampaignSettingsVisit
                key={JSON.stringify([
                  snapshot.projection['contextId'],
                  snapshot.projection['campaignId'],
                  snapshot.revisions.stateRevision,
                  snapshot.currentCampaignLifecycle?.settingsRevision,
                  snapshot.hostSeat?.hostSeatView === 'ACTIVE' ? snapshot.hostSeat.receiptId : '',
                ])}
                formId={snapshot.formId}
                projection={snapshot.projection}
                versionInput={checkpointVersionRef}
                {...(layers.length === 0 ? { onEditor: setLifecycleEditor } : {})}
              />
            ) : isCampaignLifecycleForm(snapshot.formId) ? (
              <CampaignLifecycleFields
                key={
                  snapshot.formId +
                  ':' +
                  (snapshot.projection['contextId'] as string) +
                  ':' +
                  snapshot.revisions.stateRevision
                }
                formId={snapshot.formId}
                projection={snapshot.projection}
                {...(layers.length === 0 ? { onEditor: setLifecycleEditor } : {})}
              />
            ) : null}
            {isCampaignLobbyGmForm(snapshot.formId) ? (
              <CampaignLobbyFields
                fetchNativeArtwork={fetchNativeArtwork}
                managedReceiptId={
                  snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
                  snapshot.hostSeat.target.kind === 'GM'
                    ? snapshot.hostSeat.receiptId
                    : null
                }
                setupGm={snapshot.hostSetupGm === true}
                key={
                  snapshot.formId +
                  ':' +
                  (snapshot.projection['contextId'] as string) +
                  ':' +
                  String(
                    snapshot.projection['initialCampaignTimeOrNull'] === null
                      ? 'unset'
                      : JSON.stringify(snapshot.projection['initialCampaignTimeOrNull']),
                  )
                }
                formId={snapshot.formId}
                projection={snapshot.projection}
                onTimeChange={changeLobbyTime}
              />
            ) : null}
            {snapshot.formId === 'NET-003' &&
            snapshot.availableActionKeys.includes('NET-003::CTA::006') ? (
              <section aria-label="Получение персонажа от мастера">
                <h2>Получить персонажа от мастера</h2>
                <label>
                  Метка места для сверки с мастером
                  <input
                    key={snapshot.projection['networkScopeId'] as string}
                    ref={recipientLabel}
                    autoComplete="off"
                  />
                </label>
                <p>
                  Выберите «Предложить место для импорта». Выбор своего персонажа не требуется.
                  Игровое место появится только после полного допуска.
                </p>
              </section>
            ) : null}
            {recipientAddress ? (
              <section aria-label="Импорт персонажа мастером">
                <h2>{recipientOffer ? 'Ваш персонаж от мастера' : 'Место предложено мастеру'}</h2>
                <dl>
                  <dt>Метка места</dt>
                  <dd>{recipientAddress.label}</dd>
                  <dt>Игрок</dt>
                  <dd>{recipientAddress.claimingPlayerId}</dd>
                  <dt>Устройство</dt>
                  <dd>{recipientAddress.controllingDeviceId}</dd>
                  <dt>Место ввода</dt>
                  <dd>{recipientAddress.controllerSeat}</dd>
                  {recipient ? (
                    <>
                      <dt>Ревизия регистрации</dt>
                      <dd>{recipient.registration.address.registrationRevision}</dd>
                    </>
                  ) : null}
                </dl>
                {admission ? (
                  <ImportedOwnerFields
                    current={admission}
                    local={!!localImport}
                    showReview={snapshot.formId === 'NET-027'}
                  />
                ) : recipientOffer ? (
                  <>
                    <h3>{recipientOffer.name}</h3>
                    <dl>
                      <dt>Кандидат</dt>
                      <dd>{recipientOffer.candidateId}</dd>
                      <dt>Предложение</dt>
                      <dd>{recipientOffer.offerId}</dd>
                      <dt>Ревизия предложения</dt>
                      <dd>{recipientOffer.offerRevision}</dd>
                      <dt>Идентификатор источника</dt>
                      <dd>{recipientOffer.sourceUuid}</dd>
                      <dt>Контрольная сумма</dt>
                      <dd>{recipientOffer.documentChecksum}</dd>
                    </dl>
                    {recipientOffer.receiptOrNull ? (
                      <p role="status">
                        Владение подтверждено. Квитанция{' '}
                        {recipientOffer.receiptOrNull.ownerClaimReceiptId}. Дождитесь решения
                        мастера. Игровое место ещё не занято.
                      </p>
                    ) : (
                      <p>
                        При подтверждении мастер получит одну копию для проверки. Перед допуском вы
                        сможете сравнить обе версии и принять решение. При отказе предложение
                        завершится без копии.{' '}
                        {localImport
                          ? 'После любого ответа передайте устройство мастеру через экран приватности.'
                          : 'Вы вернётесь в меню игрока.'}
                      </p>
                    )}
                  </>
                ) : (
                  <p role="status">
                    Сверьте с мастером метку и идентификаторы. Ожидается предложение персонажа.
                  </p>
                )}
              </section>
            ) : isCampaignOwnerProjection(snapshot.projection) ? (
              <CampaignOwnerFields formId={snapshot.formId} projection={snapshot.projection} />
            ) : isAdmissionOwnerForm(snapshot.formId) ? (
              <AdmissionOwnerFields formId={snapshot.formId} projection={snapshot.projection} />
            ) : null}
            {isAdmissionGmForm(snapshot.formId) ? (
              <AdmissionGmFields
                key={`admission:${snapshot.formId}:${snapshot.projection['admissionBatchId'] as string}:${snapshot.projection['selectedReviewCopyId'] as string}:${snapshot.revisions.stateRevision}`}
                formId={snapshot.formId}
                projection={snapshot.projection}
                onEdit={(edit) => {
                  const result = connectionRef.current?.replaceAdmissionDraft(edit);
                  setActionNotice(
                    result?.ok ? null : 'Правки допуска не сохранены. Проверьте поля и соединение.',
                  );
                }}
              />
            ) : null}
            {snapshot.formId === 'NET-017' ? (
              <>
                <ImportedReviewQueue
                  projection={snapshot.projection}
                  onEdit={(edit) => {
                    const result = connectionRef.current?.replaceAdmissionDraft(edit);
                    setActionNotice(
                      result?.ok
                        ? null
                        : 'Не удалось открыть импортированную копию. Проверьте соединение.',
                    );
                  }}
                />
                <NetworkGmRequestFields
                  projection={snapshot.projection}
                  state={gmRequestDraft}
                  onChange={(values) => {
                    const result = connectionRef.current?.replaceNetworkGmRequestDraft(values);
                    if (result?.ok === false) setActionNotice(result.detail);
                    else setActionNotice(null);
                  }}
                />
              </>
            ) : null}
            {recipientAddress ? null : (snapshot.formId === 'NET-003' ||
                snapshot.formId === 'NET-004') &&
              snapshot.projection['campaignStatus'] === 'HOSTING' ? (
              <p role="status">
                Кампания уже началась. Новые заявки на персонажей сейчас недоступны.
              </p>
            ) : (
              <NetworkFields
                key={`network:${snapshot.formId}:${typeof snapshot.projection['networkScopeId'] === 'string' ? snapshot.projection['networkScopeId'] : ''}`}
                formId={snapshot.formId}
                projection={snapshot.projection}
                state={networkDraft}
                onChange={(edit) => {
                  const result = connectionRef.current?.replaceNetworkDraft(edit);
                  setActionNotice(result?.ok ? null : 'Выбор не сохранён: соединение не готово.');
                }}
                cancelReason={
                  networkDraft?.values?.variant === 'CANCEL_REASON'
                    ? networkDraft.values.values.cancelReason
                    : snapshot.formId === 'NET-005'
                      ? (snapshot.projection['cancelReason'] as string)
                      : ''
                }
                onCancelReasonChange={(cancelReason) => {
                  const result = connectionRef.current?.replaceNetworkDraft({
                    variant: 'CANCEL_REASON',
                    values: { cancelReason },
                  });
                  setActionNotice(
                    result?.ok ? null : 'Причина отмены не сохранена: соединение не готово.',
                  );
                }}
                onBusy={(pending) => {
                  setNetworkImageReadPending(pending);
                  connectionRef.current?.setNetworkInputPending(pending);
                }}
                qrScanSequence={networkQrScanSequence}
              />
            )}
            <CampaignCreationFields
              key={`campaign:${snapshot.formId}:${typeof snapshot.projection['campaignDraftId'] === 'string' ? snapshot.projection['campaignDraftId'] : ''}`}
              formId={snapshot.formId}
              projection={snapshot.projection}
              state={campaignDraft}
              onChange={(edit) => {
                const result = connectionRef.current?.replaceCampaignDraft(edit);
                setActionNotice(
                  result?.ok === true
                    ? null
                    : 'Черновик кампании не отправлен: соединение не готово.',
                );
              }}
              onBusy={(pending) => connectionRef.current?.setCampaignInputPending(pending)}
            />
            <PostSaveFields
              formId={snapshot.formId}
              onSourceConfirmation={(input) =>
                connectionRef.current?.confirmImportSource?.(input) ?? Promise.resolve(null)
              }
              projection={snapshot.projection}
              availableActionKeys={snapshot.availableActionKeys}
              onMetadata={(values) => {
                const result = connectionRef.current?.submitPostSave('METADATA_PATCH', values);
                setActionNotice(
                  result?.ok === true
                    ? null
                    : `Изменения не отправлены: ${result?.detail ?? 'соединение не готово'}`,
                );
              }}
              onVariant={() => {
                const result = connectionRef.current?.submitPostSave('VARIANT_CREATE');
                setActionNotice(
                  result?.ok === true
                    ? null
                    : `Вариант не создан: ${result?.detail ?? 'соединение не готово'}`,
                );
              }}
              onExport={() => {
                const result = connectionRef.current?.submitPostSave('EXPORT');
                setActionNotice(
                  result?.ok === true
                    ? null
                    : `Экспорт не отправлен: ${result?.detail ?? 'соединение не готово'}`,
                );
              }}
              onSelectLibrary={(id) => {
                const result = connectionRef.current?.selectLibraryCharacter(id);
                setActionNotice(
                  result?.ok === true
                    ? null
                    : `Персонаж не открыт: ${result?.detail ?? 'соединение не готово'}`,
                );
              }}
            />
            <CreationValidationFields snapshot={snapshot} />
            <CreationCorrectionFields
              snapshot={snapshot}
              renderRaceConsequences={(consequences) => (
                <RaceConsequencesFields consequences={consequences} />
              )}
              onSubmit={(variant, values) => {
                const result = connectionRef.current?.submitCreationCorrection(variant, values);
                setActionNotice(
                  result === undefined
                    ? 'Соединение не готово.'
                    : result.ok
                      ? null
                      : `Исправление не сохранено: ${result.detail}.`,
                );
              }}
              onOpenSpecies={(species) => {
                const result = connectionRef.current?.requestSymbiontCard(
                  species as Parameters<ProjectionConnection['requestSymbiontCard']>[0],
                );
                setActionNotice(
                  result === undefined
                    ? 'Соединение не готово.'
                    : result.ok
                      ? null
                      : `Карточка не открыта: ${result.detail}.`,
                );
              }}
            />
            {!correction ? (
              <>
                {snapshot.formId === 'CHR-001' && identityDraft !== null ? (
                  <IdentityFields
                    draft={identityDraft}
                    fileReadPending={characterArtReadPending}
                    onChange={(values) =>
                      connectionRef.current?.replaceIdentityDraft(values) ?? {
                        detail: 'projection connection is not ready',
                        ok: false,
                      }
                    }
                    onFileReadPendingChange={setCharacterArtReadPending}
                  />
                ) : null}
                <DecisionConsequenceOptions snapshot={snapshot} />
                {snapshot.formId === 'CHR-010' ||
                snapshot.formId === 'CHR-016' ||
                snapshot.formId === 'CHR-036' ||
                snapshot.formId === 'CHR-002' ||
                snapshot.formId === 'CHR-011' ? (
                  <section
                    aria-label={
                      snapshot.formId === 'CHR-010'
                        ? 'Локальный выбор расы'
                        : 'Локальный выбор этапа создания'
                    }
                    data-character-creation-choice={activeCreationChoice?.value ?? 'null'}
                    data-character-creation-choice-form={snapshot.formId}
                    data-race-choice-draft={
                      snapshot.formId === 'CHR-010'
                        ? (activeCreationChoice?.value ?? 'null')
                        : undefined
                    }
                  >
                    <h2>
                      {snapshot.formId === 'CHR-010'
                        ? 'Локальный выбор расы'
                        : 'Локальный выбор этапа создания'}
                    </h2>
                    <output>{activeCreationChoice?.value ?? 'null'}</output>
                    {activeCreationChoice?.consequence === null ||
                    activeCreationChoice?.consequence === undefined ? null : (
                      <div data-character-creation-consequence>
                        <SelectedDecisionConsequences choice={activeCreationChoice} />
                      </div>
                    )}
                  </section>
                ) : null}
                <CharacterCreationRollFields
                  draft={creationRollDraft}
                  snapshot={snapshot}
                  onConfirmationFaceChange={(value) => {
                    const result = connectionRef.current?.replaceConfirmationManualFace(value);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                  onSetFaceChange={(index, value) => {
                    const result = connectionRef.current?.replaceSetManualFace(index, value);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <CharacterSetDecisionFields snapshot={snapshot} />
                <StatAssignmentFields
                  draft={statAssignmentDraft}
                  snapshot={snapshot}
                  onChange={(statCode, value) => {
                    const result = connectionRef.current?.replaceStatAssignmentValue(
                      statCode,
                      value,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <PureClassFields choice={activeCreationChoice} snapshot={snapshot} />
                <StatBreakdownFields snapshot={snapshot} />
                <SkillCatalogFields
                  snapshot={snapshot}
                  onOpenSkill={(skillId) => {
                    const result = connectionRef.current?.requestSkillCard(skillId);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Переход не отправлен: ${result.detail}.`,
                    );
                  }}
                />
                <SkillCardFields
                  draft={skillCardDraft}
                  snapshot={snapshot}
                  onLevelChange={(targetBonus) => {
                    const result = connectionRef.current?.replaceSkillCardLevel(targetBonus);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <SkillSelectionFields
                  draft={skillSelectionDraft}
                  snapshot={snapshot}
                  onCandidateChange={(skillId, targetBonus) => {
                    const result = connectionRef.current?.replaceSkillSelectionCandidate(
                      skillId,
                      targetBonus,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <ManualSymbiontFields
                  draft={manualCompositionDraft}
                  onBindingSide={(side) => {
                    const result = connectionRef.current?.replaceManualBindingSide(side);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Привязка не сохранена: ${result.detail}.`,
                    );
                  }}
                  onOpenSpecies={(speciesKey) => {
                    const result = connectionRef.current?.requestSymbiontCard(speciesKey);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Карточка не открыта: ${result.detail}.`,
                    );
                  }}
                  onToggleSpecies={(speciesKey, included) => {
                    const result = connectionRef.current?.toggleManualCompositionSpecies(
                      speciesKey,
                      included,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Состав не изменён: ${result.detail}.`,
                    );
                  }}
                  snapshot={snapshot}
                />
                {snapshot.formId !== 'CHR-017' || !isManualChr017Projection(snapshot.projection) ? (
                  <SymbiontCatalogFields snapshot={snapshot} />
                ) : null}
                <RandomSymbiontFields
                  draft={randomSymbiontDraft}
                  snapshot={snapshot}
                  onLocalAction={(actionKey) => {
                    const connection = connectionRef.current;
                    if (connection === null) {
                      const result = {
                        detail: 'projection connection is not ready',
                        ok: false,
                      } as const;
                      setActionNotice(`Локальное действие не выполнено: ${result.detail}.`);
                      return result;
                    }
                    const result = connection.requestFormAction(actionKey);
                    setActionNotice(
                      result.ok ? null : `Локальное действие не выполнено: ${result.detail}.`,
                    );
                    return result;
                  }}
                  onManualFaceChange={(value) => {
                    const result = connectionRef.current?.replaceRandomManualFace(value);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                  onSideSpeciesChange={(species) => {
                    const result = connectionRef.current?.replaceRandomSideSpecies(species);
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <AdvisorSkillSelectionFields
                  key={intelligenceFloorRollScope ?? 'no-advisor-floor'}
                  draft={advisorSkillSelectionDraft}
                  onAdvisorIw={(faces) => {
                    const connection = connectionRef.current;
                    if (connection === null) {
                      const result = {
                        detail: 'projection connection is not ready',
                        ok: false,
                      } as const;
                      setActionNotice(`Броски не отправлены: ${result.detail}.`);
                      return result;
                    }
                    const result = connection.requestFormAction(
                      CHR_041_MANUAL_IW_ACTION_KEY,
                      faces,
                    );
                    setActionNotice(result.ok ? null : `Броски не отправлены: ${result.detail}.`);
                    return result;
                  }}
                  onIntelligenceFloorManualFaceChange={(value) => {
                    intelligenceFloorManualFaceRef.current = {
                      rollScope: intelligenceFloorRollScope,
                      face: value,
                    };
                  }}
                  snapshot={snapshot}
                  onCandidateChange={(skillId, targetBonus) => {
                    const result = connectionRef.current?.replaceAdvisorSkillCandidate(
                      skillId,
                      targetBonus,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Ввод не сохранён: ${result.detail}.`,
                    );
                  }}
                />
                <SymbiontCompositionFields snapshot={snapshot} />
                <ArmorBundleFields
                  draft={armorBundleDraft}
                  snapshot={snapshot}
                  onAddPiece={(itemId, bodyZoneOrNull) => {
                    const result = connectionRef.current?.addArmorBundleSelection(
                      itemId,
                      bodyZoneOrNull as
                        'HEAD' | 'TORSO' | 'ARM_L' | 'ARM_R' | 'LEG_L' | 'LEG_R' | null,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Выбор не сохранён: ${result.detail}.`,
                    );
                  }}
                  onRemovePiece={(bodyZoneOrNull) => {
                    const result = connectionRef.current?.removeArmorBundleSelection(
                      bodyZoneOrNull as
                        'HEAD' | 'TORSO' | 'ARM_L' | 'ARM_R' | 'LEG_L' | 'LEG_R' | null,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Выбор не сохранён: ${result.detail}.`,
                    );
                  }}
                  onRoll={(manualFaceOrNull) => {
                    const connection = connectionRef.current;
                    if (connection === null) {
                      setActionNotice('Бросок не отправлен: соединение ещё не готово.');
                      return;
                    }
                    const result = connection.requestFormAction(
                      CHR_021_ROLL_ACTION_KEY,
                      manualFaceOrNull,
                    );
                    setActionNotice(result.ok ? null : `Бросок не отправлен: ${result.detail}.`);
                  }}
                />
                <StartingWeaponFields
                  key={`weapon:${snapshot.formId}:${typeof snapshot.projection['weaponQualityRollRequestId'] === 'string' ? snapshot.projection['weaponQualityRollRequestId'] : ''}`}
                  snapshot={snapshot}
                  draft={startingWeaponDraft}
                  onSelect={(weaponTypeId, weaponVariant) => {
                    const result = connectionRef.current?.replaceStartingWeaponSelection(
                      weaponTypeId,
                      weaponVariant,
                    );
                    setActionNotice(
                      result === undefined || result.ok
                        ? null
                        : `Выбор не сохранён: ${result.detail}.`,
                    );
                  }}
                  onRoll={(manualFaceOrNull) => {
                    const connection = connectionRef.current;
                    if (connection === null) {
                      setActionNotice('Бросок не отправлен: соединение ещё не готово.');
                      return;
                    }
                    const result = connection.requestFormAction(
                      CHR_022_ROLL_ACTION_KEY,
                      manualFaceOrNull,
                    );
                    setActionNotice(result.ok ? null : `Бросок не отправлен: ${result.detail}.`);
                  }}
                />
                <WeaponProfileFields
                  snapshot={snapshot}
                  onSubmit={(inputs) => {
                    const result = connectionRef.current?.submitWeaponProfile(inputs);
                    setActionNotice(
                      result === undefined
                        ? 'Заявка не отправлена: соединение ещё не готово.'
                        : result.ok
                          ? null
                          : `Заявка не отправлена: ${result.detail}.`,
                    );
                  }}
                />
                <FiveStartingPositionsFields
                  snapshot={snapshot}
                  onRoll={(positions, positionId, manualFaceOrNull) => {
                    const result = connectionRef.current?.rollFiveStartingPosition(
                      positions,
                      positionId,
                      manualFaceOrNull,
                    );
                    setActionNotice(
                      result === undefined
                        ? 'Бросок не отправлен: соединение ещё не готово.'
                        : result.ok
                          ? null
                          : `Бросок не отправлен: ${result.detail}.`,
                    );
                  }}
                />
                <StartingMoneyFields
                  snapshot={snapshot}
                  onRoll={(manualFaceOrNull) => {
                    const result = connectionRef.current?.requestFormAction(
                      CHR_038_ROLL_ACTION_KEY,
                      manualFaceOrNull,
                    );
                    setActionNotice(
                      result === undefined
                        ? 'Бросок не отправлен: соединение ещё не готово.'
                        : result.ok
                          ? null
                          : `Бросок не отправлен: ${result.detail}.`,
                    );
                  }}
                />
              </>
            ) : null}
            <AtlasForm
              projectionContent={
                gmImportView ? (
                  <GmImportFields
                    key={[
                      gmImportView.formId,
                      gmImportView.contextId,
                      gmImportView.campaignId,
                      gmImportView.masterAuthorityRevision,
                      gmImportView.formId === 'GM-002' ? null : gmImportView.importId,
                      gmImportView.projectionRevision,
                    ].join(':')}
                    projection={gmImportView}
                    manage={(key, selection) => {
                      const result = connectionRef.current?.requestFormAction(key, null, null, {
                        selection,
                      });
                      setActionNotice(
                        result?.ok ? null : (result?.detail ?? 'Нет соединения с мастером.'),
                      );
                    }}
                    blocked={peerBlocked || layers.length !== 0}
                    fileRefused={snapshot.gmImportFileRefused === true}
                    uploadEnabled={
                      !peerBlocked && snapshot.availableActionKeys.includes('CHR-043::CTA::001')
                    }
                    upload={(input) => {
                      const result = connectionRef.current?.uploadGmImportFile(input);
                      setActionNotice(
                        result?.ok ? null : (result?.detail ?? 'Нет соединения с мастером.'),
                      );
                    }}
                    cancel={() => {
                      const result = connectionRef.current?.requestFormAction('CHR-043::CTA::004');
                      setActionNotice(
                        result?.ok ? null : (result?.detail ?? 'Нет соединения с мастером.'),
                      );
                    }}
                  />
                ) : isCampaignArchiveScreen(snapshot.formId, snapshot.projection) ? (
                  <CampaignArchiveFields
                    formId={snapshot.formId}
                    projection={snapshot.projection}
                    archiveId={archiveId}
                    onSelect={setArchiveId}
                    characterId={archiveCharacterId}
                    onSelectCharacter={setArchiveCharacterId}
                  />
                ) : snapshot.formId === 'CMP-012' ? (
                  <CampaignArchiveConfirmationFields projection={snapshot.projection} />
                ) : null
              }
              playerContentOnly={
                !!localImport ||
                snapshot.formId === 'CMP-010' ||
                snapshot.formId === 'CMP-012' ||
                isGmImportForm(snapshot.formId) ||
                correction ||
                snapshot.formId === 'CHR-032' ||
                snapshot.formId === 'CHR-025' ||
                snapshot.formId === 'APP-004' ||
                (snapshot.formId === 'CHR-001' &&
                  (Object.hasOwn(snapshot.projection, 'identityDraftScope') ||
                    (snapshot.hostSeat?.hostSeatView === 'ACTIVE' &&
                      snapshot.hostSeat.target.kind === 'CANDIDATE'))) ||
                isPostSaveForm(snapshot.formId) ||
                isCampaignCreationForm(snapshot.formId) ||
                isEnemyLibraryForm(snapshot.formId) ||
                isEnemyAuthoringForm(snapshot.formId) ||
                isNpcControlForm(snapshot.formId) ||
                snapshot.formId === 'NET-017' ||
                isCampaignLobbyGmForm(snapshot.formId) ||
                isCampaignLifecycleForm(snapshot.formId) ||
                isCampaignOwnerProjection(snapshot.projection) ||
                isAdmissionGmForm(snapshot.formId) ||
                isAdmissionOwnerForm(snapshot.formId) ||
                snapshot.formId === 'NET-028' ||
                isNetworkApplicationForm(snapshot.formId)
              }
              availableActionKeys={
                peerBlocked
                  ? []
                  : correction
                    ? snapshot.availableActionKeys.filter(
                        (key) =>
                          !correctionCommandActions.has(key) &&
                          ![
                            'CHR-010::CTA::002',
                            'CHR-015::CTA::003',
                            'CHR-018::CTA::003',
                            'CHR-020::CTA::003',
                            'CHR-041::CTA::002',
                            'CHR-017::CTA::001',
                          ].includes(key),
                      )
                    : (availableActionKeys ?? [])
              }
              formId={snapshot.formId}
              onAction={(selection) => {
                if (Object.hasOwn(MONSTER_STAT_DRAFT_ACTIONS, selection.actionKey)) {
                  const draft = enemyStatsDraftRef.current;
                  if (draft === null) {
                    setActionNotice(
                      'Проверьте введённые характеристики и сохраните или отмените остальные несохранённые изменения.',
                    );
                    return;
                  }
                  const result = connectionRef.current?.submitEnemyStage('MONSTER_STAT_DRAFT', {
                    sourceActionKey: selection.actionKey,
                    draftOrNull: draft,
                  });
                  setActionNotice(
                    result?.ok ? null : (result?.detail ?? 'Переход к генерации недоступен.'),
                  );
                  return;
                }
                const enemyVersionCommit =
                  snapshot.formId === 'ENM-017' && selection.actionKey === 'ENM-017::CTA::004';
                if (enemyVersionCommit && enemyInputRef.current === null) {
                  setActionNotice(
                    'Сохраните изменения или вернитесь к подтверждённому вводу новой версии.',
                  );
                  return;
                }
                const enemyStage = enemyVersionCommit
                  ? undefined
                  : Object.entries(ENEMY_STAGE_FORMS).find(
                      ([, forms]) =>
                        forms[0] === snapshot.formId && forms[2] === selection.actionKey,
                    )?.[0];
                if (enemyStage !== undefined) {
                  if (enemyInputRef.current === null) {
                    setActionNotice(
                      snapshot.formId === 'ENM-007'
                        ? 'Рассчитайте последствия пересборки и явно подтвердите полный начальный выбор.'
                        : 'Сначала подтвердите пустой состав либо рассчитайте и подтвердите выбранные взаимодействия.',
                    );
                    return;
                  }
                  const result = connectionRef.current?.submitEnemyStage(
                    enemyStage as keyof typeof ENEMY_STAGE_FORMS,
                    enemyInputRef.current,
                  );
                  setActionNotice(result?.ok ? null : (result?.detail ?? 'Этап недоступен.'));
                  return;
                }
                if (networkImageReadPending) {
                  setActionNotice('Дождитесь чтения изображения QR.');
                  return;
                }
                if (snapshot.formId === 'NET-002' && selection.actionKey === 'NET-002::CTA::005') {
                  setNetworkQrScanSequence((value) => value + 1);
                  setActionNotice(null);
                  return;
                }
                if (
                  characterArtReadPending &&
                  selection.actionKey === CHR_001_CHECKPOINT_ACTION_KEY
                ) {
                  setActionNotice('Переход не отправлен: дождитесь чтения файла арта.');
                  return;
                }
                const connection = connectionRef.current;
                if (connection === null) {
                  setActionNotice('Переход не отправлен: соединение ещё не готово.');
                  return;
                }
                const finals = selectedHostFinals.current;
                if (selection.actionKey === 'NET-017::CTA::012' && importScope !== null) {
                  const id =
                    importTarget.current?.scope === importScope ? importTarget.current.id : '';
                  if (!id) {
                    setActionNotice('Выберите профиль и кандидата для передачи.');
                    return;
                  }
                  const result = connection.submitHostSeatInput({ kind: 'SELECT_IMPORT', id });
                  setActionNotice(result.ok ? null : result.detail);
                  return;
                }
                if (
                  selection.actionKey === 'NET-017::CTA::011' &&
                  applicantScope !== null &&
                  targetHostSeat.current?.scope === applicantScope
                ) {
                  const result = connection.submitHostSeatInput({
                    kind: 'SELECT_APPLICANT',
                    id: targetHostSeat.current.id,
                  });
                  setActionNotice(result.ok ? null : result.detail);
                  return;
                }
                if (selection.actionKey === 'NET-016::CTA::006' && lobbyScope !== null) {
                  const id =
                    targetHostSeat.current?.scope === lobbyScope ? targetHostSeat.current.id : '';
                  const result = connection.submitHostSeatInput({ kind: 'SELECT_SEAT', id });
                  setActionNotice(result.ok ? null : result.detail);
                  return;
                }
                if (selection.actionKey === 'APP-004::CTA::002' && libraryScope !== null) {
                  const result = connection.submitHostSeatInput({
                    kind: 'SELECT_FINALS',
                    ids: finals?.scope === libraryScope ? finals.ids : (hostSelection ?? []),
                  });
                  setActionNotice(result.ok ? null : result.detail);
                  return;
                }
                const result = connection.requestFormAction(
                  selection.actionKey,
                  selection.actionKey === CHR_041_INTELLIGENCE_FLOOR_ACTION_KEY
                    ? intelligenceFloorManualFaceRef.current?.rollScope ===
                      intelligenceFloorRollScope
                      ? intelligenceFloorManualFaceRef.current.face
                      : null
                    : undefined,
                  selection.actionKey === 'NET-016::CTA::004' ? lobbyTimeRef.current : null,
                  selection.actionKey === 'NET-003::CTA::006'
                    ? { recipientLabel: recipientLabel.current?.value.trim() }
                    : selection.actionKey === 'CMP-010::CTA::005'
                      ? { versionIndex: checkpointVersionRef.current?.value }
                      : isCampaignLifecycleForm(snapshot.formId) &&
                          selection.actionKey !== 'CMP-008::CTA::002'
                        ? takeLifecycleInputs()
                        : selection.actionKey === 'CMP-012::CTA::001'
                          ? { archiveCharacterId }
                          : isArchiveSelectionAction(selection.actionKey)
                            ? { archiveId }
                            : undefined,
                );
                setActionNotice(result.ok ? null : `Переход не отправлен: ${result.detail}.`);
              }}
            />
          </fieldset>
          {snapshot.hostSeat?.hostSeatView === 'ACTIVE' ? (
            <HostSeatPanel
              key={snapshot.hostSeat.receiptId}
              formId="PLY-029"
              view={snapshot.hostSeat}
              actions={[]}
              enabled={true}
              getConnection={() => null}
            />
          ) : null}
          {layers.map((layer) =>
            snapshot.formId === 'PLY-001' &&
            (layer.formId === 'PLY-029' || layer.formId === 'PLY-027') ? (
              <OrdinarySeatPanel
                key={layer.formId}
                formId={layer.formId}
                view={ordinarySeatViewValue(layer.projection)}
                actions={[]}
                enabled={false}
                getConnection={() => null}
              />
            ) : (
              <fieldset
                key={layer.formId}
                disabled={!interactive || layer !== layers.at(-1)}
                data-presentation-layer
              >
                <legend>AtlasForm {layer.formId}</legend>
                <AtlasForm
                  playerContentOnly={
                    isAdmissionGmForm(layer.formId) ||
                    isCampaignLifecycleForm(layer.formId) ||
                    layer.formId === 'CMP-013'
                  }
                  availableActionKeys={layer.availableActionKeys}
                  formId={layer.formId}
                  projectionContent={
                    layer.formId === 'CMP-013' ? (
                      <CampaignFinishFields
                        key={snapshot.revisions.projectionRevision}
                        projection={layer.projection}
                        refused={snapshot.finishRefused === true}
                        onEditor={setLifecycleEditor}
                      />
                    ) : isCampaignLifecycleForm(layer.formId) ? (
                      <CampaignLifecycleFields
                        key={
                          layer.formId +
                          ':' +
                          (layer.projection['contextId'] as string) +
                          ':' +
                          snapshot.revisions.stateRevision
                        }
                        formId={layer.formId}
                        projection={layer.projection}
                        onEditor={setLifecycleEditor}
                      />
                    ) : isAdmissionGmForm(layer.formId) ? (
                      <AdmissionGmFields
                        key={`admission:${layer.formId}:${layer.projection['admissionBatchId'] as string}:${layer.projection['selectedReviewCopyId'] as string}:${snapshot.revisions.stateRevision}`}
                        formId={layer.formId}
                        projection={layer.projection}
                        onEdit={(edit) => {
                          const result = connectionRef.current?.replaceAdmissionDraft(edit);
                          setActionNotice(
                            result?.ok
                              ? null
                              : 'Правки допуска не сохранены. Проверьте поля и соединение.',
                          );
                        }}
                      />
                    ) : layer.formId === 'CHR-031' ? (
                      <InvalidWeaponProfileFields layer={layer} />
                    ) : (
                      <AbandonmentDialogFields layer={layer} />
                    )
                  }
                  onAction={(selection) => {
                    const connection = connectionRef.current;
                    if (connection === null) {
                      setActionNotice('Переход не отправлен: соединение ещё не готово.');
                      return;
                    }
                    const result = connection.requestFormAction(
                      selection.actionKey,
                      undefined,
                      null,
                      isCampaignLifecycleForm(layer.formId) || layer.formId === 'CMP-013'
                        ? takeLifecycleInputs()
                        : undefined,
                    );
                    setActionNotice(result.ok ? null : `Переход не отправлен: ${result.detail}.`);
                  }}
                />
              </fieldset>
            ),
          )}
          {actionNotice === null ? null : <p role="status">{actionNotice}</p>}
        </>
      )}
    </>
  );
}
