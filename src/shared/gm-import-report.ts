import { wireCodecPrimitives } from './wire-codec.js';

export const GM_IMPORT_CHECK_KEYS = [
  'schema',
  'baseline',
  'checksum',
  'provenance',
  'sourceUuidCollision',
] as const;
export type GmImportCheckKey = (typeof GM_IMPORT_CHECK_KEYS)[number];
export type GmImportValidationStatus = 'COMPATIBLE' | 'INCOMPATIBLE';
export interface GmImportCheck {
  readonly status: 'PASS' | 'FAIL' | 'NOT_CHECKED';
  readonly reason: string;
}
export interface GmImportReport {
  readonly validationStatus: GmImportValidationStatus;
  readonly declaredSchemaVersion: number | null;
  readonly declaredBaselineVersion: string | null;
  readonly checksum: string | null;
  readonly sourceUuid: string | null;
  readonly sourceUuidCollision: boolean | null;
  readonly checks: Readonly<Record<GmImportCheckKey, GmImportCheck>>;
}

const passed = (reason: string): GmImportCheck => ({ status: 'PASS', reason });
const failed = (reason: string): GmImportCheck => ({ status: 'FAIL', reason });
const skipped = (reason: string): GmImportCheck => ({ status: 'NOT_CHECKED', reason });

/** Only these explanations can cross the GM projection boundary, without reflecting uploaded data. */
export const GM_IMPORT_CHECKS = {
  schema: {
    valid: passed('Структура файла и данные персонажа соответствуют версии 1.'),
    encoding: failed('Файл содержит недопустимую последовательность байтов UTF-8.'),
    json: failed('Требуется объект JSON с однозначными именами полей.'),
    format: failed('Формат, версия или вид экспортированного персонажа не поддерживаются.'),
    projection: failed(
      'Набор полей, данные персонажа или квитанции не соответствуют схеме экспорта.',
    ),
    noBaseline: skipped('Для проверки данных персонажа требуется совместимая версия поставки.'),
  },
  baseline: {
    valid: passed('Версия исходной поставки подтверждена.'),
    invalid: failed('Версия поставки отсутствует или несовместима с текущей поставкой.'),
    unavailable: skipped('Прочитать объявленную версию поставки не удалось.'),
  },
  checksum: {
    valid: passed('Контрольная сумма содержимого совпадает.'),
    invalid: failed('Контрольная сумма отсутствует, имеет недопустимый формат или не совпадает.'),
    unavailable: skipped('Прочитать содержимое для вычисления контрольной суммы не удалось.'),
  },
  provenance: {
    valid: passed('Происхождение, идентификаторы снимка и версии согласованы.'),
    invalid: failed(
      'Поля происхождения не согласуются с видом источника, снимком или версией поставки.',
    ),
    unavailable: skipped('Для проверки происхождения требуется документ с совместимой поставкой.'),
  },
  sourceUuidCollision: {
    clear: passed('Исходный идентификатор свободен в этой кампании.'),
    conflict: failed('Персонаж с этим исходным идентификатором уже добавлен в эту кампанию.'),
    unavailable: skipped('Исходный идентификатор для проверки отсутствует.'),
  },
} as const;

const { exact, abortInvalid, string: readString, revision } = wireCodecPrimitives;

function readCheck(key: GmImportCheckKey, value: unknown, path: string): GmImportCheck {
  const row = exact(value, 'status reason', path);
  const match = Object.values<GmImportCheck>(GM_IMPORT_CHECKS[key]).find(
    (check) => check.status === row['status'] && check.reason === row['reason'],
  );
  return match ?? abortInvalid(path, 'known compatibility check result', null);
}

export function gmImportReportValue(value: unknown, path = '$'): GmImportReport {
  const row = exact(
    value,
    'validationStatus declaredSchemaVersion declaredBaselineVersion checksum sourceUuid sourceUuidCollision checks',
    path,
  );
  const values = exact(row['checks'], GM_IMPORT_CHECK_KEYS.join(' '), `${path}.checks`);
  const check = (key: GmImportCheckKey) => readCheck(key, values[key], `${path}.checks.${key}`);
  const checks = {
    schema: check('schema'),
    baseline: check('baseline'),
    checksum: check('checksum'),
    provenance: check('provenance'),
    sourceUuidCollision: check('sourceUuidCollision'),
  };
  const validationStatus = GM_IMPORT_CHECK_KEYS.every((key) => checks[key].status === 'PASS')
    ? 'COMPATIBLE'
    : 'INCOMPATIBLE';
  const sourceUuidCollision = { PASS: false, FAIL: true, NOT_CHECKED: null }[
    checks.sourceUuidCollision.status
  ];
  if (
    row['validationStatus'] !== validationStatus ||
    row['sourceUuidCollision'] !== sourceUuidCollision
  )
    return abortInvalid(path, 'consistent compatibility decision', null);
  const optionalText = (key: string) =>
    row[key] === null ? null : readString(row[key], `${path}.${key}`);
  const declaredSchemaVersion =
    row['declaredSchemaVersion'] === null
      ? null
      : revision(row['declaredSchemaVersion'], `${path}.declaredSchemaVersion`);
  const declaredBaselineVersion = optionalText('declaredBaselineVersion');
  const checksum = optionalText('checksum');
  const sourceUuid = optionalText('sourceUuid');
  if (
    (checks.schema.status === 'PASS' && declaredSchemaVersion !== 1) ||
    (checks.baseline.status === 'PASS' &&
      !/^sha256:[0-9a-f]{64}$/u.test(declaredBaselineVersion ?? '')) ||
    (checks.checksum.status === 'PASS' && !/^[0-9a-f]{64}$/u.test(checksum ?? '')) ||
    (sourceUuid === null) !== (sourceUuidCollision === null)
  )
    return abortInvalid(path, 'declared values consistent with compatibility checks', null);
  return {
    validationStatus,
    declaredSchemaVersion,
    declaredBaselineVersion,
    checksum,
    sourceUuid,
    sourceUuidCollision,
    checks,
  };
}
