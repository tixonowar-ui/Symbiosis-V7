import { createHash } from 'node:crypto';
import { bindLegacyCheckpointOrigins } from '../campaign-checkpoint-ledger.js';

import type Database from 'better-sqlite3';

import { migration0001 } from './0001-initial.js';
import { migration0002 } from './0002-local-character-checkpoint.js';
import { migration0003 } from './0003-device-identity.js';
import { migration0004 } from './0004-skill-presentation.js';
import { migration0005 } from './0005-symbiont-presentation.js';
import { migration0006 } from './0006-local-character-post-save.js';
import { migration0007 } from './0007-campaign-creation.js';
import { migration0008 } from './0008-network-installation-identity.js';
import { migration0009 } from './0009-device-admission.js';
import { migration0010 } from './0010-network-application.js';
import { migration0011 } from './0011-device-request-review.js';
import { migration0012 } from './0012-campaign-admission.js';
import { migration0013 } from './0013-campaign-lobby.js';
import { migration0014 } from './0014-campaign-lifecycle.js';
import { migration0015 } from './0015-persistent-npc.js';
import { migration0016 } from './0016-npc-wound-identities.js';
import { migration0017 } from './0017-npc-linked-sets.js';
import { migration0018 } from './0018-npc-custom-profile-identities.js';
import { migration0021 } from './0021-sentient-enemy-v1.js';
import { migration0022 } from './0022-custom-monster-v1.js';
import { migration0023 } from './0023-enemy-template-versions.js';
import { migration0025 } from './0025-enemy-art-upload.js';
import { migration0026 } from './0026-local-seat-handoff.js';
import { migration0027 } from './0027-gm-character-import.js';
import { migration0028 } from './0028-import-owner-link.js';
import { migration0029 } from './0029-master-import-admission.js';
import { migration0030 } from './0030-import-recipient.js';
import { migration0031 } from './0031-campaign-finish.js';
import { migration0032 } from './0032-campaign-checkpoint-history.js';
import { migration0033 } from './0033-campaign-replica.js';
import { migration0024 } from './0024-monster-stat-roll-once.js';
import { migration0020 } from './0020-enemy-library.js';
import { migration0019 } from './0019-npc-poison-coating-identities.js';

interface SchemaObjectRow {
  name: string;
  type: string;
}

interface AppliedMigrationRow {
  version: number;
  name: string;
  checksum_sha256: string;
}

export type Migration = Readonly<{ version: number; name: string; sql: string }>;

const MIGRATIONS: readonly Migration[] = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
  migration0005,
  migration0006,
  migration0007,
  migration0008,
  migration0009,
  migration0010,
  migration0011,
  migration0012,
  migration0013,
  migration0014,
  migration0015,
  migration0016,
  migration0017,
  migration0018,
  migration0019,
  migration0020,
  migration0021,
  migration0022,
  migration0023,
  migration0024,
  migration0025,
  migration0026,
  migration0027,
  migration0028,
  migration0029,
  migration0030,
  migration0031,
  migration0032,
  migration0033,
];

/** Reuse the canonical sequence rather than a second version-to-SQL table. */
export const knownMigration = (version: number) =>
  MIGRATIONS.find((migration) => migration.version === version);

const CREATE_MIGRATION_REGISTRY_SQL = `CREATE TABLE schema_migration (
  version INTEGER NOT NULL PRIMARY KEY CHECK (version > 0),
  name TEXT NOT NULL UNIQUE CHECK (length(name) > 0),
  checksum_sha256 TEXT NOT NULL
    CHECK (
      length(checksum_sha256) = 64
      AND checksum_sha256 = lower(checksum_sha256)
      AND checksum_sha256 NOT GLOB '*[^0-9a-f]*'
    )
) STRICT;`;

const checksum = (sql: string): string => createHash('sha256').update(sql, 'utf8').digest('hex');

const schemaObjects = (database: Database.Database): SchemaObjectRow[] =>
  database
    .prepare<[], SchemaObjectRow>(
      `SELECT type, name
       FROM sqlite_schema
       WHERE type IN ('table', 'view', 'trigger')
         AND name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all();

const insertMigration = (database: Database.Database, migration: Migration): void => {
  database.exec(migration.sql);
  database
    .prepare(
      `INSERT INTO schema_migration (version, name, checksum_sha256)
       VALUES (?, ?, ?)`,
    )
    .run(migration.version, migration.name, checksum(migration.sql));
  if (migration.version === migration0032.version && migration.sql === migration0032.sql)
    bindLegacyCheckpointOrigins(database);
};

const validateRegistry = (
  database: Database.Database,
  migrations: readonly Migration[],
): number => {
  const applied = database
    .prepare<[], AppliedMigrationRow>(
      `SELECT version, name, checksum_sha256
       FROM schema_migration
       ORDER BY version`,
    )
    .all();

  if (applied.length === 0) {
    throw new Error('schema_migration exists but contains no applied migration');
  }
  if (applied.length > migrations.length) {
    throw new Error(
      `database schema version ${applied.at(-1)?.version ?? 'unknown'} is newer than supported version ${migrations.length}`,
    );
  }

  for (const [index, row] of applied.entries()) {
    const expected = migrations[index];
    if (
      expected === undefined ||
      row.version !== expected.version ||
      row.name !== expected.name ||
      row.checksum_sha256 !== checksum(expected.sql)
    ) {
      throw new Error(
        `migration history mismatch at version ${row.version}: expected ${expected?.version ?? index + 1} ${JSON.stringify(expected?.name)}, got ${JSON.stringify(row.name)}`,
      );
    }
  }

  return applied.length;
};

export const applyMigrationSequence = (
  database: Database.Database,
  migrations: readonly Migration[],
): number => {
  if (migrations.length === 0) {
    throw new Error('migration sequence must contain at least one migration');
  }
  for (const [index, migration] of migrations.entries()) {
    if (migration.version !== index + 1) {
      throw new Error(
        `migration registry is not contiguous: expected ${index + 1}, got ${migration.version}`,
      );
    }
  }

  const objects = schemaObjects(database);
  const hasRegistry = objects.some(
    ({ type, name }) => type === 'table' && name === 'schema_migration',
  );

  if (!hasRegistry) {
    if (objects.length > 0) {
      throw new Error(
        `cannot bootstrap migrations over existing schema objects: ${objects.map(({ type, name }) => `${type} ${name}`).join(', ')}`,
      );
    }
  }

  const appliedCount = hasRegistry ? validateRegistry(database, migrations) : 0;
  for (const [index, migration] of migrations.slice(appliedCount).entries()) {
    database
      .transaction(() => {
        if (!hasRegistry && index === 0) {
          database.exec(CREATE_MIGRATION_REGISTRY_SQL);
        }
        insertMigration(database, migration);
      })
      .immediate();
  }
  return migrations.at(-1)?.version ?? 0;
};

export const applyMigrations = (database: Database.Database): number =>
  applyMigrationSequence(database, MIGRATIONS);

/** Read-only compatibility checks must prove the exact known migration prefix. */
export const readAppliedMigrationVersion = (database: Database.Database): number =>
  validateRegistry(database, MIGRATIONS);
