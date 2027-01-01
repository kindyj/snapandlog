import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { openTestDatabase } from '../../testing/test-database.ts';
import type { Database } from './database.ts';
import { countPending, migrate } from './migrate.ts';

const JARS = 'CREATE TABLE jars (id TEXT PRIMARY KEY);';
const HOLDS = `
  CREATE TABLE holds (
    id TEXT PRIMARY KEY,
    jar_id TEXT NOT NULL REFERENCES jars (id) ON DELETE CASCADE
  );`;

async function emptyDatabase(t: TestContext): Promise<Database> {
  const database = await openTestDatabase();
  t.after(database.close);
  return database;
}

async function tableExists(database: Database, name: string) {
  return (await database.get('SELECT to_regclass($1) IS NOT NULL AS found', name))?.found;
}

test('each migration runs once, in order, and is recorded with its moment', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [JARS, HOLDS]);
  await database.exec("INSERT INTO jars VALUES ('j'); INSERT INTO holds VALUES ('h', 'j');");
  await migrate(database, [JARS, HOLDS]);

  assert.deepEqual(await database.all('SELECT id, jar_id FROM holds'), [{ id: 'h', jar_id: 'j' }]);
  const applied = await database.all(
    'SELECT version, applied_at_ms FROM schema_migrations ORDER BY version',
  );
  assert.deepEqual(
    applied.map(({ version }) => version),
    [1, 2],
  );
  const { applied_at_ms } = applied[0] ?? {};
  assert.ok(typeof applied_at_ms === 'number' && applied_at_ms > Date.UTC(2026, 0));
});

test('a migration added later is the only one that runs, and keeps the rows', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [JARS]);
  await database.run("INSERT INTO jars VALUES ('j')");
  await migrate(database, [JARS, 'ALTER TABLE jars ADD COLUMN opened_at_ms BIGINT']);
  assert.deepEqual(await database.all('SELECT id, opened_at_ms FROM jars'), [
    { id: 'j', opened_at_ms: null },
  ]);
});

test('a migration that fails is named, and nothing of that start is kept', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [JARS]);
  await assert.rejects(
    migrate(database, [JARS, HOLDS, 'CREATE TABLE packs (id TEXT); CREATE TABLE jars (id TEXT);']),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Migration 3 failed.');
      assert.match(String(error.cause), /already exists/);
      return true;
    },
  );
  assert.equal(await tableExists(database, 'packs'), false);
  assert.equal(await tableExists(database, 'holds'), false);
  assert.equal(await countPending(database, [JARS, HOLDS]), 1);
});

test('a migration changed after the database had it is refused, by both', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [JARS, HOLDS]);
  for (const edited of [
    [`${JARS} `, HOLDS],
    [HOLDS, JARS],
    [JARS, 'SELECT 1', HOLDS],
  ]) {
    await assert.rejects(migrate(database, edited), /was changed after this database had it/);
    await assert.rejects(countPending(database, edited), /was changed after this database had it/);
  }
});

test('a database with a gap in its record is refused', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [JARS, HOLDS]);
  await database.run('DELETE FROM schema_migrations WHERE version = 1');
  await assert.rejects(migrate(database, [JARS, HOLDS]), /no record of migration 1/);
});

test('counts what is pending, on a database that has had none, some or more', async (t) => {
  const database = await emptyDatabase(t);
  assert.equal(await countPending(database, [JARS, HOLDS]), 2);
  await migrate(database, [JARS]);
  assert.equal(await countPending(database, [JARS, HOLDS]), 1);
  await migrate(database, [JARS, HOLDS]);
  assert.equal(await countPending(database, [JARS, HOLDS]), 0);
  // An earlier build, put back after a deploy, starts on the newer schema.
  await migrate(database, [JARS]);
  assert.equal(await countPending(database, [JARS]), 0);
});

test('a column that is a TIMESTAMP without a time zone is refused by name', async (t) => {
  const database = await emptyDatabase(t);
  for (const type of ['TIMESTAMP', 'TIMESTAMP(3)', 'TIMESTAMP[]']) {
    await assert.rejects(
      migrate(database, [JARS, `ALTER TABLE jars ADD COLUMN opened_at ${type}`]),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(String(error.cause), /no time zone.*jars\.opened_at\./);
        return true;
      },
    );
  }
  await migrate(database, [JARS, 'ALTER TABLE jars ADD COLUMN opened_at TIMESTAMPTZ']);
});

test('the app login gets its rights whatever its name is', async (t) => {
  const database = await emptyDatabase(t);
  const name = `Example-App "${randomUUID()}"`;
  const quoted = `"${name.replaceAll('"', '""')}"`;
  await database.exec(`CREATE ROLE ${quoted}`);
  try {
    await migrate(database, [JARS], name);
    const rights = await database.get(
      `SELECT has_table_privilege($1, 'jars', 'INSERT') AS may_add,
         has_table_privilege($1, 'schema_migrations', 'SELECT') AS may_read_record,
         has_table_privilege($1, 'schema_migrations', 'INSERT') AS may_change_record`,
      name,
    );
    assert.deepEqual(rights, { may_add: true, may_read_record: true, may_change_record: false });
  } finally {
    await database.exec(`DROP OWNED BY ${quoted}; DROP ROLE ${quoted};`);
  }
});

test('a migration that would end its transaction is refused at each start, and keeps nothing', async (t) => {
  const database = await emptyDatabase(t);
  const NUMBERS = 'CREATE TABLE numbers (n BIGINT NOT NULL); INSERT INTO numbers VALUES (1);';
  await migrate(database, [NUMBERS]);
  const add = 'UPDATE numbers SET n = n + 1;';
  for (const ending of [
    `${add} COMMIT;`,
    `${add} COMMIT; BEGIN READ WRITE;`,
    `BEGIN; ${add} COMMIT;`,
    `${add} ROLLBACK;`,
    `${add} DO $$ BEGIN COMMIT; END $$;`,
  ]) {
    for (const start of ['first', 'second']) {
      await assert.rejects(
        migrate(database, [NUMBERS, ending]),
        /^Error: Migration 2 failed\. All migrations share one transaction, so none may hold COMMIT/,
        `${start} start of ${ending}`,
      );
      assert.deepEqual(await database.all('SELECT n FROM numbers'), [{ n: 1 }]);
      assert.deepEqual(await database.all('SELECT version FROM schema_migrations'), [
        { version: 1 },
      ]);
    }
  }
});

test('a migration refused for another reason is not said to have ended its transaction', async (t) => {
  const database = await emptyDatabase(t);
  const NUMBERS =
    'CREATE TABLE numbers (n INTEGER); CREATE VIEW all_numbers AS SELECT n FROM numbers;';
  for (const [sql = '', cause = /never/] of [
    ['ALTER TABLE numbers ALTER n TYPE BIGINT', /cannot alter type of a column used by a view/],
    ['SELECT n INTO others FROM numbers', /SELECT \.\.\. INTO is not implemented/],
  ] as const) {
    await assert.rejects(migrate(database, [NUMBERS, sql]), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Migration 2 failed.');
      assert.match(String(error.cause), cause);
      return true;
    });
  }
});

test('a migration may hold several statements, a function and any quotes', async (t) => {
  const database = await emptyDatabase(t);
  await migrate(database, [
    `-- Quotes: ' " $$ \\
     CREATE TABLE notes (text TEXT);
     CREATE FUNCTION say() RETURNS TEXT LANGUAGE plpgsql AS $$ BEGIN RETURN 'it''s \\ said'; END $$;
     INSERT INTO notes VALUES (say());
     ALTER TABLE notes ADD COLUMN is_kept BOOLEAN NOT NULL DEFAULT TRUE;`,
  ]);
  assert.deepEqual(await database.all('SELECT * FROM notes'), [
    { text: "it's \\ said", is_kept: true },
  ]);
});
