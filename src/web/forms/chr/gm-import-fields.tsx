import { useEffect, useRef, useState } from 'react';
import type { GmImportProjection, GmCandidateLink, LinkAction } from '@shared/gm-import.js';
import { GM_IMPORT_CHECK_KEYS } from '@shared/gm-import-report.js';
import { isLocalImportAddress } from '@shared/import-recipient.js';
import { implementedFormActions } from '../index.js';

type FileInput = { name: string; bytesBase64: string; importId: string };
const uploadKey = 'CHR-043::CTA::001';
const action = implementedFormActions('CHR-043').find((entry) => entry.actionKey === uploadKey);
if (!action) throw Error('Missing Atlas file selection action for CHR-043');
const uploadLabel = action.label;

const checkLabels = {
  schema: 'Формат файла',
  baseline: 'Версия поставки',
  checksum: 'Контрольная сумма',
  provenance: 'Происхождение персонажа',
  sourceUuidCollision: 'Исходный персонаж в кампании',
} as const;

function FilePicker({
  importId,
  enabled,
  upload,
  cancel,
}: {
  importId: string;
  enabled: boolean;
  upload: (selection: FileInput) => void;
  cancel: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeReader = useRef<FileReader | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const input = inputRef.current;
    input?.addEventListener('cancel', cancel);
    return () => input?.removeEventListener('cancel', cancel);
  }, [cancel]);
  useEffect(
    () => () => {
      const reader = activeReader.current;
      activeReader.current = null;
      if (reader?.readyState === FileReader.LOADING) reader.abort();
    },
    [],
  );

  function submit() {
    if (!enabled || !file || activeReader.current) return;
    const selectedFile = file;
    const reader = new FileReader();
    activeReader.current = reader;
    setReading(true);
    setError(null);
    reader.onload = () => {
      if (activeReader.current !== reader) return;
      const data = reader.result;
      const marker = ';base64,';
      const offset = typeof data === 'string' ? data.indexOf(marker) : -1;
      if (typeof data !== 'string' || offset < 0) setError('Не удалось прочитать файл.');
      else
        upload({
          name: selectedFile.name,
          bytesBase64: data.slice(offset + marker.length),
          importId,
        });
    };
    reader.onerror = () => {
      if (activeReader.current === reader) setError('Не удалось прочитать файл.');
    };
    reader.onloadend = () => {
      if (activeReader.current === reader) {
        activeReader.current = null;
        setReading(false);
      }
    };
    reader.readAsDataURL(selectedFile);
  }

  return (
    <fieldset disabled={!enabled || reading}>
      <legend>Импорт кандидата мастером</legend>
      <label>
        Файл персонажа
        <input
          type="file"
          accept=".json,application/json"
          ref={inputRef}
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null);
            setError(null);
          }}
        />
      </label>
      {file && (
        <p>
          {file.name} · {file.size} байт
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        data-atlas-action-key={uploadKey}
        data-atlas-action={uploadLabel}
        disabled={!file}
        onClick={submit}
      >
        {uploadLabel}
      </button>
    </fieldset>
  );
}

type ManageCandidate = (key: LinkAction | 'GM-002::CTA::007', selection: unknown) => void;
function CandidateControls({
  link,
  candidateId,
  manage,
  blocked,
}: {
  link: GmCandidateLink;
  candidateId: string;
  manage: ManageCandidate;
  blocked: boolean;
}) {
  const [id, setId] = useState(link.source?.ownerDeviceId ?? '');
  const [fingerprint, setFingerprint] = useState(link.source?.keyFingerprintSha256 ?? '');
  const [selected, setSelected] = useState('');
  const [confirmed, confirm] = useState(false);
  const [close, setClose] = useState(false);
  const selection = link.recipients.find((r) => JSON.stringify(r) === selected);
  function action(key: LinkAction, value: unknown, enabled = true) {
    const label = implementedFormActions('CHR-045').find((a) => a.actionKey === key)?.label;
    if (!label) throw new Error('Unrecognized candidate control');
    return (
      <button
        type="button"
        disabled={!enabled}
        data-atlas-action-key={key}
        data-atlas-action={label}
        onClick={() => manage(key, value)}
      >
        {label}
      </button>
    );
  }
  if (link.status === 'CLOSED')
    return <p role="status">Ожидание завершено. Исходный файл можно импортировать снова.</p>;
  if (link.status === 'DECLINE')
    return <p role="status">Игрок отказался от персонажа. Копия не создана, резерв снят.</p>;
  if (link.status === 'CLAIM')
    return (
      <p role="status">Игрок подтвердил владение. Откройте входящие запросы для проверки копии.</p>
    );
  const offer = link.offer;
  return (
    <fieldset disabled={blocked}>
      <legend>Привязка владельца</legend>
      <label>
        Идентификатор кандидата
        <input readOnly value={candidateId} />
      </label>
      {link.sourceKind === 'LOCAL_FINAL' && (
        <>
          <label>
            Идентификатор хоста
            <input readOnly value={link.host.ownerDeviceId} />
          </label>
          <label>
            Отпечаток хоста
            <input readOnly value={link.host.keyFingerprintSha256} />
          </label>
        </>
      )}
      {link.verified ? (
        <p role="status">История создания подтверждена исходной установкой.</p>
      ) : (
        <>
          {link.sourceKind === 'LOCAL_FINAL' ? (
            <>
              <p>
                Сверьте с автором идентификаторы и отпечатки обеих установок. Автор подтверждает эту
                версию в окне экспорта.
              </p>
              {link.challengeId && (
                <p role="status">
                  Ожидается подтверждение автора. Новый запрос отменит предыдущий.
                </p>
              )}
              <label>
                Идентификатор источника
                <input
                  value={id}
                  onChange={(e) => {
                    setId(e.target.value.trim());
                    confirm(false);
                  }}
                />
              </label>
              <label>
                Отпечаток источника
                <input
                  value={fingerprint}
                  onChange={(e) => {
                    setFingerprint(e.target.value.trim().toLowerCase());
                    confirm(false);
                  }}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirm(e.target.checked)}
                />
                Я сверил обе установки и отпечатки ключей
              </label>
              {action(
                'CHR-045::CTA::008',
                { ownerDeviceId: id, keyFingerprintSha256: fingerprint },
                confirmed && !!id && !!fingerprint,
              )}
            </>
          ) : (
            <p>
              Для архивной копии требуется подтверждение завершённой кампании. Проверка архива пока
              недоступна.
            </p>
          )}
          <label>
            <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} />
            Завершить ожидание без копии и освободить исходный UUID для нового импорта
          </label>
          {action('CHR-045::CTA::007', true, close)}
        </>
      )}
      {offer ? (
        <>
          <p>
            Предложение ожидает ответа. Получатель — {offer.address.label}, игрок{' '}
            {offer.address.claimingPlayerId}, устройство {offer.address.controllingDeviceId}, место{' '}
            {offer.address.controllerSeat}.
          </p>
          {action('CHR-045::CTA::006', offer.offerId)}
        </>
      ) : link.verified ? (
        link.recipients.length ? (
          <>
            <label>
              Получатель
              <select
                value={selection ? selected : ''}
                onChange={(e) => setSelected(e.currentTarget.value)}
              >
                <option value="">Выберите игрока после сверки метки</option>
                {link.recipients.map((r) => (
                  <option key={JSON.stringify(r)} value={JSON.stringify(r)}>
                    {isLocalImportAddress(r) ? 'На этом компьютере · ' : ''}
                    {r.label} · игрок {r.claimingPlayerId} · устройство {r.controllingDeviceId} ·
                    место {r.controllerSeat}
                  </option>
                ))}
              </select>
            </label>
            {selection && isLocalImportAddress(selection) ? (
              <p>
                После отправки экран мастера закроется. Передайте устройство выбранному игроку.
                Чтобы отменить передачу до подтверждения, вернитесь к мастеру через экран
                приватности и отзовите предложение.
              </p>
            ) : null}
            {action('CHR-045::CTA::005', selection, !!selection)}
          </>
        ) : (
          <p>Попросите игрока предложить свободное место ввода на экране подключения.</p>
        )
      ) : null}
    </fieldset>
  );
}

export function GmImportFields({
  projection: p,
  manage,
  blocked = false,
  uploadEnabled,
  fileRefused = false,
  upload,
  cancel,
}: {
  projection: GmImportProjection;
  manage?: ManageCandidate;
  blocked?: boolean;
  uploadEnabled: boolean;
  fileRefused?: boolean;
  upload: (selection: FileInput) => void;
  cancel: () => void;
}) {
  if (p.formId === 'GM-002') {
    const selected = p.selectedCharacterOrNull;
    return (
      <>
        {p.characters.length ? (
          <ul aria-label="Персонажи кампании">
            {p.characters.map((c) => (
              <li key={c.campaignCharacterId}>{c.name}</li>
            ))}
          </ul>
        ) : (
          <p>В кампании пока нет допущенных персонажей.</p>
        )}
        {selected ? (
          <dl>
            <dt>Выбранный персонаж</dt>
            <dd>
              {
                p.characters.find(
                  (c) => c.campaignCharacterId === p.selectedCampaignCharacterIdOrNull,
                )?.name
              }
            </dd>
            <dt>Здоровье</dt>
            <dd>
              {selected.currentHP} / {selected.maxHP} HP
            </dd>
            <dt>Состояние</dt>
            <dd>
              {[
                selected.derivedCondition.alive ? 'Жив' : 'Мёртв',
                selected.derivedCondition.conscious ? 'в сознании' : 'без сознания',
                selected.derivedCondition.stunned && 'оглушён',
                selected.derivedCondition.bound && 'связан',
                selected.derivedCondition.burning && 'горит',
                selected.derivedCondition.poisoned && 'отравлен',
                selected.derivedCondition.diseased && 'болен',
              ]
                .filter(Boolean)
                .join(', ')}
            </dd>
            <dt>Экземпляр симбионта</dt>
            <dd>{selected.symbiontInstanceId}</dd>
            <dt>Органическая энергия</dt>
            <dd>
              {selected.currentOE} / {selected.maxOE} OE
            </dd>
            <dt>Местоположение</dt>
            <dd>{[selected.location, selected.subLocationOrNull].filter(Boolean).join(' · ')}</dd>
            <dt>Группа</dt>
            <dd>{selected.groupId}</dd>
            <dt>Ревизия маркера</dt>
            <dd>{selected.markerRevision}</dd>
            <dt>Устройство</dt>
            <dd>{selected.deviceId}</dd>
            <dt>Место контроллера</dt>
            <dd>{selected.controllerSeat}</dd>
            <dt>Подключение</dt>
            <dd>{selected.connectionState}</dd>
          </dl>
        ) : (
          p.characters.length > 0 && <p>Персонаж не выбран.</p>
        )}
        {p.pendingCandidates.length > 0 && (
          <section aria-label="Кандидаты, ожидающие владельца">
            <h2>Ожидают привязки владельца</h2>
            <ul>
              {p.pendingCandidates.map((candidate) => (
                <li key={candidate.candidateId}>
                  {candidate.name}
                  {manage && p.candidateRevision !== undefined && (
                    <>
                      <span> · {candidate.sourceUuid}</span>{' '}
                      <button
                        type="button"
                        disabled={blocked || !p.safeBoundary}
                        data-atlas-action-key="GM-002::CTA::007"
                        data-atlas-action="Выбрать получателя"
                        onClick={() => manage('GM-002::CTA::007', candidate.candidateId)}
                      >
                        Выбрать получателя
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </>
    );
  }
  if (p.formId === 'CHR-043') {
    return (
      <>
        {fileRefused && <p role="alert">Хост отклонил файл. Выберите файл персонажа ещё раз.</p>}
        <FilePicker importId={p.importId} enabled={uploadEnabled} upload={upload} cancel={cancel} />
      </>
    );
  }
  const report = p.reportOrNull;
  if (!report) throw Error('Missing compatibility report for ' + p.formId);
  return (
    <section aria-label="Отчёт совместимости">
      {p.committedReceiptOrNull ? (
        <>
          {(!p.ownerLink ||
            p.ownerLink.status === 'WAITING' ||
            p.ownerLink.status === 'OFFERED') && (
            <p>Кандидат сохранён и ожидает привязки владельца.</p>
          )}
          {p.ownerLink && manage && (
            <CandidateControls
              link={p.ownerLink}
              candidateId={p.committedReceiptOrNull.candidateId}
              blocked={blocked || !p.safeBoundary}
              manage={manage}
            />
          )}
        </>
      ) : (
        <p>{report.validationStatus === 'COMPATIBLE' ? 'Файл совместим.' : 'Файл несовместим.'}</p>
      )}
      {p.selectedFileOrNull && (
        <p>
          {p.selectedFileOrNull.name} · {p.selectedFileOrNull.sizeBytes} байт
        </p>
      )}
      <dl>
        {GM_IMPORT_CHECK_KEYS.map((key) => (
          <div key={key}>
            <dt>{checkLabels[key]}</dt>
            <dd>{report.checks[key].reason}</dd>
          </div>
        ))}
      </dl>
      <dl>
        {report.declaredSchemaVersion !== null && (
          <>
            <dt>Версия формата</dt>
            <dd>{report.declaredSchemaVersion}</dd>
          </>
        )}
        {report.declaredBaselineVersion && (
          <>
            <dt>Поставка</dt>
            <dd>{report.declaredBaselineVersion}</dd>
          </>
        )}
        {report.sourceUuid && (
          <>
            <dt>Исходный идентификатор</dt>
            <dd>{report.sourceUuid}</dd>
          </>
        )}
        {report.checksum && (
          <>
            <dt>SHA-256 документа</dt>
            <dd>{report.checksum}</dd>
          </>
        )}
        {p.committedReceiptOrNull && (
          <>
            <dt>Квитанция импорта</dt>
            <dd>{p.committedReceiptOrNull.receiptId}</dd>
            <dt>Кандидат</dt>
            <dd>{p.committedReceiptOrNull.candidateId}</dd>
          </>
        )}
      </dl>
    </section>
  );
}
