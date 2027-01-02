import { createHash } from 'node:crypto';

import pg from 'pg';

import type { Database, Reader, Transaction } from './database.ts';
import { PostgresError } from './postgres-error.ts';

/** What PostgreSQL answers to a migration that would end or divide the transaction it runs in. */
const ENDING_MESSAGE = 'EXECUTE of transaction commands is not implemented';
const ENDING_CODE = '2D000';

/**
 * Brings the database to the newest schema: runs, in order, each migration it has not had. The list
 * is only added to at its end. The database keeps a fingerprint of each one it has had, and this
 * throws when one was changed since.
 *
 * All of it is one transaction. So it is kept whole or not at all, and of two servers that start
 * together the second waits, then finds nothing left to do. A migration may hold several statements,
 * but not COMMIT, ROLLBACK, BEGIN or SAVEPOINT, nor what PostgreSQL runs only outside a transaction,
 * such as CREATE INDEX CONCURRENTLY. SELECT INTO is refused as well: write CREATE TABLE AS.
 *
 * It runs as the login that owns the schema. `app_user` is the login the app serves people with: it
 * may read and write rows, and not change the schema.
 */
export async function migrate(
  database: Database,
  migrations: readonly string[],
  app_user?: string,
): Promise<void> {
  await database.transaction(async (transaction) => {
    await transaction.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      applied_at_ms BIGINT NOT NULL
    )`);
    const had = await countApplied(transaction, migrations);
    for (const [index, sql] of [...migrations.entries()].slice(had)) {
      await runMigration(transaction, index + 1, sql);
    }
    if (app_user !== undefined) await allowRows(transaction, app_user);
  });
}

/** How many of the migrations this database has not had. */
export async function countPending(
  database: Reader,
  migrations: readonly string[],
): Promise<number> {
  return Math.max(0, migrations.length - (await countApplied(database, migrations)));
}

/** A database may have had more than are listed: a server goes back to an earlier build that way. */
async function countApplied(reader: Reader, migrations: readonly string[]): Promise<number> {
  const table = await reader.get("SELECT to_regclass('schema_migrations') IS NOT NULL AS exists");
  if (table?.exists !== true) return 0;
  const applied = await reader.all(
    'SELECT version, fingerprint FROM schema_migrations ORDER BY version',
  );
  for (const [index, { version, fingerprint }] of applied.entries()) {
    if (version !== index + 1)
      throw new Error(`The database has no record of migration ${index + 1}.`);
    const sql = migrations[index];
    if (sql !== undefined && fingerprintOf(sql) !== fingerprint) {
      throw new Error(`Migration ${version} was changed after this database had it.`);
    }
  }
  return applied.length;
}

async function runMigration(transaction: Transaction, version: number, sql: string) {
  try {
    // As a statement of a function, which PostgreSQL does not let end the transaction it is in.
    const body = `BEGIN EXECUTE ${pg.escapeLiteral(sql)}; END`;
    await transaction.exec(`DO ${pg.escapeLiteral(body)}`);
    await refuseTimestamps(transaction);
  } catch (error) {
    const is_ending =
      error instanceof PostgresError &&
      (error.code === ENDING_CODE || error.message === ENDING_MESSAGE);
    const reason = is_ending
      ? ' All migrations share one transaction, so none may hold COMMIT, ROLLBACK, BEGIN or SAVEPOINT.'
      : '';
    throw new Error(`Migration ${version} failed.${reason}`, { cause: error });
  }
  await transaction.run(
    `INSERT INTO schema_migrations (version, fingerprint, applied_at_ms)
     VALUES ($1, $2, (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT)`,
    version,
    fingerprintOf(sql),
  );
}

async function refuseTimestamps(reader: Reader) {
  const columns = await reader.all(
    `SELECT format('%s.%s', attrelid::regclass, attname) AS name
     FROM pg_attribute
     JOIN pg_class ON pg_class.oid = attrelid
     JOIN pg_namespace ON pg_namespace.oid = relnamespace
     WHERE atttypid IN ('timestamp'::regtype, 'timestamp[]'::regtype)
       AND NOT attisdropped
       AND relkind IN ('r', 'p', 'v', 'm', 'f')
       AND nspname !~ '^pg_' AND nspname <> 'information_schema'
     ORDER BY name`,
  );
  if (columns.length === 0) return;
  const names = columns.map(({ name }) => name).join(', ');
  throw new Error(`A TIMESTAMP has no time zone. Keep milliseconds in a BIGINT instead: ${names}.`);
}

/** Said again at each start, so that it holds for new tables and for a login that has changed. */
async function allowRows(transaction: Transaction, app_user: string) {
  const login = pg.escapeIdentifier(app_user);
  await transaction.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${login};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${login};
    REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM ${login};`);
}

function fingerprintOf(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}
