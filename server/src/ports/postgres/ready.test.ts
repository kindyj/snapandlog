import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { openTestDatabase } from '../../testing/test-database.ts';
import type { Database } from './database.ts';
import { migrate } from './migrate.ts';
import { readyHandler } from './ready.ts';

const JARS = 'CREATE TABLE jars (id TEXT PRIMARY KEY)';
const HOLDS = 'CREATE TABLE holds (id TEXT PRIMARY KEY)';

async function ask(database: Database, migrations: readonly string[]) {
  const logged_errors: unknown[] = [];
  const log_error = (error: unknown) => void logged_errors.push(error);
  const headers = new Map<string, string>();
  let reply: { status: number; body: unknown } | undefined;
  await readyHandler({ database, migrations, log_error })(undefined, {
    set: (header, value) => headers.set(header, value),
    status: (status) => ({ json: (body) => (reply = { status, body }) }),
  });
  assert.equal(headers.get('Cache-Control'), 'no-store');
  return { ...reply, logged_errors };
}

async function databaseWithJars(t: TestContext) {
  const database = await openTestDatabase({ migrations: [JARS] });
  t.after(database.close);
  return database;
}

test('fails while a migration is pending, and answers once it has run', async (t) => {
  const database = await databaseWithJars(t);
  assert.deepEqual(await ask(database, [JARS, HOLDS]), {
    status: 503,
    body: { status: 'migration_pending' },
    logged_errors: [],
  });
  await migrate(database, [JARS, HOLDS]);
  assert.deepEqual(await ask(database, [JARS, HOLDS]), {
    status: 200,
    body: { status: 'ready' },
    logged_errors: [],
  });
});

test('fails when the schema is not the one this build lists', async (t) => {
  const { status, body, logged_errors } = await ask(await databaseWithJars(t), [HOLDS]);
  assert.equal(status, 503);
  assert.deepEqual(body, { status: 'database_unavailable' });
  assert.match(String(logged_errors[0]), /Migration 1 was changed/);
});

test('fails, and logs why, when the database does not answer', async () => {
  const database = await openTestDatabase();
  await database.close();
  const { status, body, logged_errors } = await ask(database, []);
  assert.equal(status, 503);
  assert.deepEqual(body, { status: 'database_unavailable' });
  assert.equal(logged_errors.length, 1);
});
