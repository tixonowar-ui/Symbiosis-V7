import { useState } from 'react';
import type { ActionKey } from '@generated/types/atlas.js';
import type { HostSeatView, HostSeatProfile, HostSeatRecipient } from '@shared/host-seat.js';
import { AtlasForm } from '../../renderer/atlas-form.js';
import type { App004Projection, ProjectionConnection } from '../../ws-client.js';

const profileName = (p: HostSeatProfile) =>
  p.targetProfileLabel + ' (' + p.targetLocalOwnerId + ')';
const recipientName = (r: HostSeatRecipient) => (r.kind === 'GM' ? 'Мастер' : profileName(r));

export function HostSeatPanel({
  formId,
  view,
  actions,
  enabled,
  getConnection,
}: {
  formId: string;
  view: HostSeatView;
  actions: readonly ActionKey[];
  enabled: boolean;
  getConnection: () => ProjectionConnection | null;
}) {
  const [label, setLabel] = useState('');
  const [id, setId] = useState('');
  const [continuationId, setContinuationId] = useState('');
  const [selected, setSelected] = useState<readonly string[]>(
    view.hostSeatView === 'BIND_SELECTOR' ? view.selectedSourceUuids : [],
  );
  const [error, setError] = useState(false);
  const continuations =
    view.hostSeatView === 'MANAGE' || view.hostSeatView === 'DEFERRED'
      ? view.continuations
      : undefined;
  const continuation = continuations?.find((c) => c.pendingContinuationId === continuationId);
  const options =
    view.hostSeatView === 'ROSTER'
      ? view.seats.filter((s) => s.localControllerSeatId !== view.activeSeatIdOrNull)
      : [];
  const available = actions.filter((key) => {
    switch (key) {
      case 'APP-003::CTA::011':
        return label.trim().length > 0;
      case 'APP-003::CTA::012':
        return (
          view.hostSeatView === 'SETUP' && view.profiles.some((p) => p.targetLocalOwnerId === id)
        );
      case 'CMP-009::CTA::004':
        return (
          view.hostSeatView === 'MANAGE' &&
          view.returnedProfiles?.some((p) => p.targetLocalOwnerId === id)
        );
      case 'PLY-028::CTA::003':
        return options.some((s) => s.localControllerSeatId === id);
      case 'APP-004::CTA::009':
        return selected.length > 0 && selected.length <= 3;
      case 'CMP-009::CTA::006':
      case 'PLY-030::CTA::007':
        return continuation !== undefined;
      default:
        return true;
    }
  });
  return (
    <fieldset disabled={!enabled}>
      <AtlasForm
        playerContentOnly
        formId={formId}
        availableActionKeys={available}
        actionLabel={({ actionKey, label }) =>
          continuation && (actionKey === 'CMP-009::CTA::006' || actionKey === 'PLY-030::CTA::007')
            ? label.replace('[метка + идентификатор]', profileName(continuation))
            : label
        }
        projectionContent={
          <>
            {view.hostSeatView === 'WAITING' ? <p>Ожидание передачи устройства.</p> : null}
            {view.hostSeatView === 'GM_ONLY' ? (
              <p>На этом компьютере играет только мастер. Допущенных игроков нет.</p>
            ) : null}
            {view.hostSeatView === 'CURTAIN' ? (
              <p>
                {view.target.kind === 'SELECTOR' ? (
                  <>
                    Передайте устройство тому, кто распоряжается общей библиотекой. Выбор листов для
                    профиля {profileName(view.target)}.
                  </>
                ) : (
                  <>
                    Получатель устройства: {recipientName(view.target)}. Получив устройство,
                    подтвердите передачу.
                  </>
                )}
              </p>
            ) : null}
            {continuations &&
            (actions.includes('CMP-009::CTA::006') || actions.includes('PLY-030::CTA::007')) ? (
              <label>
                Отложенная передача
                <select value={continuationId} onChange={(e) => setContinuationId(e.target.value)}>
                  <option value="">Выберите передачу</option>
                  {continuations.map((c) => (
                    <option key={c.pendingContinuationId} value={c.pendingContinuationId}>
                      {profileName(c)} · {c.pendingContinuationId}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {view.hostSeatView === 'BIND_SELECTOR' ? (
              <fieldset>
                <legend>Неназначенные персонажи для профиля {profileName(view.profile)}</legend>
                {view.rows.length === 0 ? (
                  <p>На устройстве нет неназначенных готовых персонажей.</p>
                ) : null}
                {view.rows.map((row) => (
                  <label key={row.sourceUuid}>
                    <input
                      type="checkbox"
                      checked={selected.includes(row.sourceUuid)}
                      disabled={!selected.includes(row.sourceUuid) && selected.length >= 3}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, row.sourceUuid]
                            : selected.filter((x) => x !== row.sourceUuid),
                        )
                      }
                    />
                    {row.name} ({row.sourceUuid})
                  </label>
                ))}
              </fieldset>
            ) : null}
            {view.hostSeatView === 'BIND_CONFIRM' ? (
              <>
                <p>Получатель оригиналов: {profileName(view.profile)}.</p>
                <ul aria-label="Выбранные оригиналы">
                  {view.rows.map((row) => (
                    <li key={row.sourceUuid}>
                      {row.name} ({row.sourceUuid})
                    </li>
                  ))}
                </ul>
                <p>
                  После привязки оригиналы будут доступны только этому профилю и исчезнут из общей
                  библиотеки устройства. Отменить привязку или передать их другому профилю здесь
                  нельзя. Для допуска в кампанию потребуется отдельная заявка.
                </p>
              </>
            ) : null}
            {view.hostSeatView === 'ACTIVE' ? (
              <p role="status">Устройство передано: {recipientName(view.target)}.</p>
            ) : null}
            {view.hostSeatView === 'MANAGE' || view.hostSeatView === 'ROSTER' ? (
              <>
                {view.seats.length === 0 ? (
                  <p>На этом компьютере нет допущенных игроков.</p>
                ) : (
                  <ul aria-label="Допущенные игроки">
                    {view.seats.map((s) => (
                      <li key={s.localControllerSeatId}>
                        Игрок {s.ordinal}: {profileName(s)}
                      </li>
                    ))}
                  </ul>
                )}
                {view.hostSeatView === 'ROSTER' && actions.includes('PLY-028::CTA::003') ? (
                  <label>
                    Место для передачи
                    <select value={id} onChange={(e) => setId(e.target.value)}>
                      <option value="">Выберите место</option>
                      {options.map((s) => (
                        <option key={s.localControllerSeatId} value={s.localControllerSeatId}>
                          Игрок {s.ordinal}: {profileName(s)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {view.hostSeatView === 'MANAGE' && actions.includes('CMP-009::CTA::004') ? (
                  <label>
                    Профиль для повторной передачи
                    <select value={id} onChange={(e) => setId(e.target.value)}>
                      <option value="">Выберите профиль</option>
                      {view.returnedProfiles?.map((p) => (
                        <option key={p.targetLocalOwnerId} value={p.targetLocalOwnerId}>
                          {profileName(p)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </>
            ) : null}
            {view.hostSeatView === 'SETUP' ? (
              <>
                {actions.includes('APP-003::CTA::011') ? (
                  <label>
                    Метка нового профиля
                    <input value={label} onChange={(e) => setLabel(e.target.value)} />
                  </label>
                ) : null}
                {actions.includes('APP-003::CTA::012') ? (
                  <label>
                    Существующий профиль
                    <select value={id} onChange={(e) => setId(e.target.value)}>
                      <option value="">Выберите профиль</option>
                      {view.profiles.map((p) => (
                        <option key={p.targetLocalOwnerId} value={p.targetLocalOwnerId}>
                          {profileName(p)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {view.selectedProfileOrNull ? (
                  <p>Выбран профиль: {profileName(view.selectedProfileOrNull)}.</p>
                ) : null}
              </>
            ) : null}
            {view.hostSeatView === 'ADMISSION' ? (
              <p>
                {profileName(view.profile)}. Выбрано персонажей: {view.selectedSourceUuids.length}.
              </p>
            ) : null}
            {error ? <p role="alert">Действие недоступно. Проверьте соединение с хостом.</p> : null}
          </>
        }
        onAction={({ actionKey }) => {
          const c = getConnection();
          const dispatch = () => {
            switch (actionKey) {
              case 'APP-003::CTA::011':
                return c?.submitHostSeatInput({ kind: 'CREATE_PROFILE', label });
              case 'APP-003::CTA::012':
                return c?.submitHostSeatInput({ kind: 'SELECT_PROFILE', id });
              case 'CMP-009::CTA::004':
                return c?.submitHostSeatInput({ kind: 'RESUME_PROFILE', id });
              case 'PLY-028::CTA::003':
                return c?.submitHostSeatInput({ kind: 'SELECT_SEAT', id });
              case 'APP-004::CTA::009':
                return c?.submitHostSeatInput({ kind: 'SELECT_BIND_FINALS', ids: selected });
              case 'CMP-009::CTA::006':
              case 'PLY-030::CTA::007':
                return c?.submitHostSeatInput({ kind: 'RESUME_BINDING', id: continuationId });
              default:
                return c?.requestFormAction(actionKey);
            }
          };
          const res = dispatch();
          setError(!res?.ok);
        }}
      />
    </fieldset>
  );
}

export function OwnedFinalSelection({
  library,
  enabled,
  onChange,
  selectedSourceUuids,
}: {
  library: App004Projection;
  enabled: boolean;
  selectedSourceUuids: readonly string[];
  onChange: (ids: readonly string[]) => void;
}) {
  const [selection, setSelection] = useState<readonly string[]>(selectedSourceUuids);
  const entries = library.libraryEntries.filter((e) => e.lifecycleState === 'FINAL');
  if (!entries.length) return null;
  return (
    <fieldset disabled={!enabled}>
      <legend>Персонажи для подключения</legend>
      {entries.map((e) => (
        <label key={e.localCharacterId}>
          <input
            type="checkbox"
            checked={selection.includes(e.localCharacterId)}
            disabled={!selection.includes(e.localCharacterId) && selection.length >= 3}
            onChange={(event) => {
              const ids = event.target.checked
                ? [...selection, e.localCharacterId]
                : selection.filter((id) => id !== e.localCharacterId);
              setSelection(ids);
              onChange(ids);
            }}
          />
          {e.name ?? e.localCharacterId}
        </label>
      ))}
    </fieldset>
  );
}
