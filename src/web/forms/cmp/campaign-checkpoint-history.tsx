import { useState, type Ref } from 'react';
import { campaignCheckpointHistoryValue } from '@shared/campaign-checkpoint-history.js';
import type { JsonObject } from '@shared/wire-protocol.js';
import {
  CampaignLifecycleFields,
  type CampaignLifecycleEditor,
} from './campaign-lifecycle-fields.js';

const statuses = {
  PAUSED: 'На паузе',
  HOSTING: 'Игра идёт',
  IMMUTABLE_ARCHIVE: 'Завершена',
};

/** Like the lobby calendar, the first minute is day one at midnight. */
function calendar(minute: number, phase: 'DAY' | 'NIGHT') {
  const day = Math.floor(minute / 1440) + 1;
  const hour = String(Math.floor((minute % 1440) / 60)).padStart(2, '0');
  const minutes = String(minute % 60).padStart(2, '0');
  return `День ${day}, ${hour}:${minutes} — ${phase === 'DAY' ? 'день' : 'ночь'}.`;
}

/**
 * The owner, campaign and live settings revision key this visit. A read-only
 * round trip must not submit the form or retain its DOM behind the history.
 */
export function CampaignSettingsVisit({
  formId,
  projection,
  versionInput,
  onEditor,
}: {
  readonly formId: 'CMP-008' | 'CMP-010';
  readonly projection: JsonObject;
  readonly versionInput: Ref<HTMLSelectElement>;
  readonly onEditor?: (editor: CampaignLifecycleEditor | null) => void;
}) {
  const [draft, setDraft] = useState<Readonly<Record<string, string>>>({});
  if (formId === 'CMP-008')
    return (
      <div
        onInput={(event) => {
          const field = event.target;
          if (
            field instanceof HTMLInputElement ||
            field instanceof HTMLTextAreaElement ||
            field instanceof HTMLSelectElement
          ) {
            const { name, value } = field;
            setDraft((current) => ({ ...current, [name]: value }));
          }
        }}
      >
        <CampaignLifecycleFields
          formId={formId}
          projection={projection}
          settingsDraft={draft}
          {...(onEditor ? { onEditor } : {})}
        />
      </div>
    );
  const p = campaignCheckpointHistoryValue(projection);
  const selected = p.selectedVersionOrNull;
  const latest = p.versions.at(-1);
  return (
    <section aria-label="Снимки и синхронизация кампании" data-campaign-lifecycle={formId}>
      <h2>Снимки и синхронизация кампании</h2>
      <p>Кампания {p.campaignId}. Только чтение. Выбор снимка не меняет игру.</p>
      {selected === null ? (
        <>
          <p role="status">Полная версия ещё не сохранена. История снимков неполна.</p>
          <p>Текущее состояние кампании: {statuses[p.campaignStatus]}.</p>
        </>
      ) : (
        <>
          <label>
            Версия для просмотра
            <select
              key={p.visitRequestId}
              ref={versionInput}
              defaultValue={String(selected.versionIndex)}
              aria-describedby="checkpoint-selection"
            >
              {p.versions.map((row) => (
                <option key={row.versionHash} value={row.versionIndex}>
                  Версия {row.versionIndex} · полный снимок
                  {row.versionHash === latest?.versionHash ? ' · текущая' : ''}
                </option>
              ))}
            </select>
          </label>
          <p id="checkpoint-selection">Для просмотра нажмите «Выбрать версию снимка».</p>
          <h3 aria-live="polite">
            {selected.versionHash === latest?.versionHash ? 'Текущая' : 'Историческая'} версия{' '}
            {selected.versionIndex}
          </h3>
          <dl>
            <dt>Состояние кампании</dt>
            <dd>{statuses[selected.campaignStatus]}</dd>
            <dt>Полнота</dt>
            <dd>Полный снимок</dd>
            <dt>Ревизия состояния</dt>
            <dd>{selected.stateRevision}</dd>
            <dt>Ревизия представления</dt>
            <dd>{selected.projectionRevision}</dd>
            <dt>Ревизия видимости</dt>
            <dd>{selected.actorVisibilityRevision}</dd>
            <dt>SHA-256 версии</dt>
            <dd>
              <code style={{ overflowWrap: 'anywhere' }}>{selected.versionHash}</code>
            </dd>
            <dt>SHA-256 контрольной точки</dt>
            <dd>
              <code style={{ overflowWrap: 'anywhere' }}>{selected.checkpointHash}</code>
            </dd>
            <dt>SHA-256 границы принятых квитанций</dt>
            <dd>
              <code style={{ overflowWrap: 'anywhere' }}>
                {selected.acceptedReceiptFrontierHash}
              </code>
            </dd>
          </dl>
        </>
      )}
      {p.timeState === 'UNSET' ? (
        <p>Начальное время не задано.</p>
      ) : (
        <p>
          {p.timeState === 'INITIAL_TIME' ? 'Начальное время.' : 'Мирная сцена.'}{' '}
          {calendar(p.campaignTimestamp, p.dayPhase)}
          {p.timeState === 'STARTED' ? ' Часы остановлены.' : ''}
        </p>
      )}
      <h3>Реплики</h3>
      <p>Подтверждённых реплик нет. Время последнего подтверждения и актуальность неизвестны.</p>
    </section>
  );
}
