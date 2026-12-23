import type Database from 'better-sqlite3';
import { expect } from 'vitest';
import { readAppliedMigrationVersion } from '../../src/persistence/migrations/index.js';

/** Recreate the actual schema before GM import. Deleting only registry rows leaves
 * later tables and the new candidate index behind in historical guard tests. */
export function removeEmptyImportSchema(db: Database.Database) {
  expect(readAppliedMigrationVersion(db)).toBe(31);
  const versions = [
    [31, ['campaign_finish']],
    [
      30,
      ['local_import_recipient_head', 'local_import_recipient_event', 'hosted_import_recipient'],
    ],
    [
      29,
      [
        'master_admission_controller',
        'master_admission_identity',
        'master_admission_head',
        'master_admission_event',
      ],
    ],
    [28, ['import_source_consent', 'import_source_pin', 'gm_import_link_event', 'gm_import_link']],
    [27, ['gm_import_candidate', 'gm_import_head', 'gm_import_event']],
  ] as const;
  db.transaction(() => {
    for (const [version, tables] of versions) {
      for (const table of tables) {
        expect(db.prepare('SELECT * FROM ' + table).all()).toEqual([]);
        db.exec('DROP TABLE ' + table);
      }
      expect(db.prepare('DELETE FROM schema_migration WHERE version=?').run(version).changes).toBe(
        1,
      );
    }
    expect(readAppliedMigrationVersion(db)).toBe(26);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }).immediate();
}
