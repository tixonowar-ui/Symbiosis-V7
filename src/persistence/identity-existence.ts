import type Database from 'better-sqlite3';

// 0028–0031 add 8 + 3 + 4 + 4 probes to the 66 distinct queries in assertUnusedOutsideNpc.
// Evicting even the first one before the next ID makes a sequential scan recompile every SQL.
// The full-schema regression in network-local-application.test.ts guards this bound.
// #271 adds one indexed command/receipt probe for signed archive exports.
const MAX_IDENTITY_QUERIES = 86;
const caches = new WeakMap<
  Database.Database,
  {
    prepareIdentity: unknown;
    statements: Map<string, WeakRef<Database.Statement>>;
  }
>();

/** Internal table/column names come from the existing closed identity lists. */
export function hasStoredIdentity(
  database: Database.Database,
  table: string,
  column: string,
  id: string,
): boolean {
  const sql = `SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`;
  return identityQuery(database, sql).get(id) !== undefined;
}

/** Both keys are indexed by migration 0006. Keep legacy PLAYER_LOCAL and #156
 * commands out of the campaign namespace, even on a shared installation. */
export function hasFinishedExportIdentity(database: Database.Database, id: string): boolean {
  const sql = `SELECT 1 FROM local_character_post_save_command c
    JOIN local_character_post_save_head h ON h.scope_id=c.scope_id
    WHERE (c.command_id=? OR c.receipt_id=?)
      AND (json_type(c.effects_json,'$.archiveSeal') IS NOT NULL
        OR (h.owner_context='GM_ARCHIVE_EXPORT' AND json_type(h.scope_json,'$.sourceBinding.archiveId') IS NOT NULL))
    LIMIT 1`;
  return identityQuery(database, sql).get(id, id) !== undefined;
}

function identityQuery(database: Database.Database, sql: string): Database.Statement {
  const prepareIdentity: unknown = Reflect.get(database, 'prepare');
  let cache = caches.get(database);
  if (cache === undefined || cache.prepareIdentity !== prepareIdentity) {
    cache = { prepareIdentity, statements: new Map() };
    caches.set(database, cache);
  }
  let statement = cache.statements.get(sql)?.deref();
  if (statement === undefined || !database.open) {
    statement = database.prepare(sql);
    if (cache.statements.size >= MAX_IDENTITY_QUERIES && !cache.statements.has(sql)) {
      const oldest = cache.statements.keys().next().value;
      if (oldest !== undefined) cache.statements.delete(oldest);
    }
    cache.statements.set(sql, new WeakRef(statement));
  }
  // No scalar escapes: changing defaultSafeIntegers cannot change row presence.
  // Every call executes SQLite again, including after a write or transaction rollback.
  return statement;
}
