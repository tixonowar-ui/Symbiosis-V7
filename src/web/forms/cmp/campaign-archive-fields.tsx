import type { ActionKey } from '@generated/types/atlas.js';
import {
  campaignArchiveRowsValue,
  campaignArchiveViewValue,
  type CampaignArchiveView,
} from '@shared/campaign-archive.js';
import type { JsonObject } from '@shared/wire-protocol.js';

export function isArchiveSelectionAction(key: ActionKey): boolean {
  return key === 'APP-011::CTA::003' || key === 'APP-011::CTA::008' || key === 'CMP-012::CTA::003';
}

export function isCampaignArchiveScreen(formId: string, projection: JsonObject): boolean {
  if (formId === 'CMP-012') return projection['mode'] === 'BROWSE';
  if (formId !== 'APP-011') return false;
  const library = projection['campaignLibraryState'] as JsonObject;
  return library['status'] === 'ARCHIVE_ONLY' || library['status'] === 'ARCHIVE_UNAVAILABLE';
}

const eventLabels = {
  SETTINGS: 'Изменены настройки кампании',
  CAPACITY: 'Изменена вместимость кампании',
  PASSWORD: 'Изменён пароль мастера',
  PAUSE: 'Кампания поставлена на паузу',
  RESUME: 'Кампания продолжена',
  DISCONNECT: 'Устройство отключено',
} as const;

function ArchiveSummary({ archive }: { readonly archive: CampaignArchiveView }) {
  return (
    <>
      <section aria-label="Сведения об архиве" style={{ overflowWrap: 'anywhere' }}>
        <h2>{archive.title}</h2>
        <p>Кампания завершена. Архив доступен только для чтения.</p>
        <dl>
          <dt>Время завершения</dt>
          <dd>
            <time dateTime={archive.completedAt}>{archive.completedAt}</time>
          </dd>
          <dt>Копий в архиве</dt>
          <dd>
            {archive.archivedCopyCount} из {archive.totalCopyCount}
          </dd>
          <dt>Версия кампании</dt>
          <dd>{archive.campaignRevision}</dd>
          <dt>Идентификатор кампании</dt>
          <dd>{archive.campaignId}</dd>
          <dt>Идентификатор архива</dt>
          <dd>{archive.archiveId}</dd>
          <dt>SHA-256 снимка</dt>
          <dd>
            <code>{archive.finalCheckpointHash}</code>
          </dd>
        </dl>
      </section>
      <section aria-label="История кампании">
        <h2>История кампании</h2>
        {archive.history.length === 0 ? (
          <p>Изменений настроек, состояния и подключений в журнале нет.</p>
        ) : (
          <ol>
            {archive.history.map((entry) => (
              <li key={entry.campaignRevision}>
                Версия {entry.campaignRevision} — {eventLabels[entry.kind]}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

export function CampaignArchiveFields({
  formId,
  projection,
  archiveId,
  onSelect,
  characterId,
  onSelectCharacter,
}: {
  readonly formId: string;
  readonly projection: JsonObject;
  readonly archiveId: string;
  readonly onSelect: (archiveId: string) => void;
  readonly characterId: string;
  readonly onSelectCharacter: (id: string) => void;
}) {
  const archive = formId === 'CMP-012' ? campaignArchiveViewValue(projection) : null;
  const library = projection['campaignLibraryState'] as JsonObject;
  if (archive === null && library['status'] === 'ARCHIVE_UNAVAILABLE')
    return <p role="alert">Не удалось проверить архив кампаний. Просмотр недоступен.</p>;
  const rows = archive?.archives ?? campaignArchiveRowsValue(library['archives']);
  return (
    <>
      <label>
        Архив кампании
        <select
          aria-label="Архив кампании"
          style={{ display: 'block', maxWidth: '100%' }}
          value={archiveId}
          onChange={(event) => {
            const id = event.currentTarget.value;
            onSelect(rows.some((row) => row.archiveId === id) ? id : '');
          }}
        >
          <option value="">Выберите завершённую кампанию</option>
          {rows.map((row) => (
            <option key={row.archiveId} value={row.archiveId}>
              {row.title} · {row.completedAt} · {row.archiveId}
            </option>
          ))}
        </select>
      </label>
      {archive && <ArchiveSummary archive={archive} />}
      {archive?.characters && (
        <label>
          Копия персонажа
          <select
            aria-label="Копия персонажа"
            style={{ display: 'block', maxWidth: '100%' }}
            value={characterId}
            onChange={(event) => {
              const id = event.currentTarget.value;
              onSelectCharacter(
                archive.characters?.some((row) => row.campaignCharacterId === id) ? id : '',
              );
            }}
          >
            <option value="">Выберите копию для экспорта</option>
            {archive.characters.map((row) => (
              <option key={row.campaignCharacterId} value={row.campaignCharacterId}>
                {row.name} · {row.campaignCharacterId}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
