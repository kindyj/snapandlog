import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRealDatabase, openTestDatabase } from './test-database.ts';

const JARS = 'CREATE TABLE jars (id TEXT PRIMARY KEY)';

test('CI without the address of a server fails, and does not fall back or skip', async () => {
  for (const TEST_DATABASE_URL of [undefined, '']) {
    await assert.rejects(
      openTestDatabase({ environment: { CI: 'true', TEST_DATABASE_URL } }),
      /TEST_DATABASE_URL is not set/,
    );
  }
});

test('a test of a race fails without a server anywhere', async () => {
  await assert.rejects(createRealDatabase({}), /needs a real PostgreSQL/);
});

test('two databases of the same migrations share no rows', async (t) => {
  const [one, other] = [
    await openTestDatabase({ migrations: [JARS] }),
    await openTestDatabase({ migrations: [JARS] }),
  ];
  t.after(one.close);
  t.after(other.close);
  await one.run("INSERT INTO jars VALUES ('j')");
  assert.equal((await one.all('SELECT id FROM jars')).length, 1);
  assert.equal((await other.all('SELECT id FROM jars')).length, 0);
});
