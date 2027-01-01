import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { openTestDatabase } from '../../testing/test-database.ts';

const NUMBERS = 'CREATE TABLE numbers (n BIGINT NOT NULL)';

async function databaseWithNumbers(t: TestContext) {
  const database = await openTestDatabase({ migrations: [NUMBERS] });
  t.after(database.close);
  const count = async () => (await database.all('SELECT n FROM numbers')).length;
  return { database, count };
}

test('a statement takes values and says how many rows it changed', async (t) => {
  const { database } = await databaseWithNumbers(t);
  assert.deepEqual(await database.run('INSERT INTO numbers VALUES ($1), ($2)', 1, 2), {
    changed_rows: 2,
  });
  assert.deepEqual(await database.get('SELECT n FROM numbers WHERE n = $1', 2), { n: 2 });
  assert.equal(await database.get('SELECT n FROM numbers WHERE n = $1', 3), undefined);
  assert.deepEqual(await database.all('SELECT n FROM numbers ORDER BY n'), [{ n: 1 }, { n: 2 }]);
});

test('a value can be text, a number, a boolean or null, and is never read as SQL', async (t) => {
  const { database } = await databaseWithNumbers(t);
  const row = await database.get(
    'SELECT $1::TEXT AS text, $2::BIGINT AS number, $3::BOOLEAN AS is_on, $4::TEXT AS nothing',
    "'; DROP TABLE numbers; --",
    -5,
    true,
    null,
  );
  assert.deepEqual(row, {
    text: "'; DROP TABLE numbers; --",
    number: -5,
    is_on: true,
    nothing: null,
  });
});

test('a BIGINT and a count are numbers', async (t) => {
  const { database } = await databaseWithNumbers(t);
  const row = await database.get(
    `SELECT count(*) AS how_many, 1767323045000::BIGINT AS at_ms, NULL::BIGINT AS nothing,
       ARRAY[1, NULL, 3]::BIGINT[] AS list, ARRAY[[1, 2], [3, 4]]::BIGINT[] AS grid
     FROM numbers`,
  );
  assert.deepEqual(row, {
    how_many: 0,
    at_ms: 1767323045000,
    nothing: null,
    list: [1, null, 3],
    grid: [
      [1, 2],
      [3, 4],
    ],
  });
});

test('a BIGINT past the safe integers stays text, with every digit', async (t) => {
  const { database } = await databaseWithNumbers(t);
  const row = await database.get(
    `SELECT 9007199254740991::BIGINT AS last_safe, 9007199254740993::BIGINT AS above,
       (-9007199254740993)::BIGINT AS below, ARRAY[1, 9007199254740993]::BIGINT[] AS list`,
  );
  assert.deepEqual(row, {
    last_safe: 9007199254740991,
    above: '9007199254740993',
    below: '-9007199254740993',
    list: [1, '9007199254740993'],
  });
});

test('a DATE is the text of that day, whatever the time zone of the machine', async (t) => {
  const { database } = await databaseWithNumbers(t);
  const time_zone = process.env.TZ;
  t.after(() => {
    if (time_zone === undefined) delete process.env.TZ;
    else process.env.TZ = time_zone;
  });
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    process.env.TZ = zone;
    assert.deepEqual(
      await database.get("SELECT DATE '2026-01-02' AS day, ARRAY[DATE '2026-01-02', NULL] AS days"),
      { day: '2026-01-02', days: ['2026-01-02', null] },
    );
  }
});

test('a TIMESTAMP is refused, one with a time zone is a moment', async (t) => {
  const { database } = await databaseWithNumbers(t);
  await assert.rejects(
    database.get("SELECT TIMESTAMP '2026-01-02 03:04:05' AS at"),
    /no time zone/,
  );
  await assert.rejects(
    database.get("SELECT ARRAY[TIMESTAMP '2026-01-02 03:04:05'] AS at"),
    /no time zone/,
  );
  assert.deepEqual(await database.get("SELECT TIMESTAMPTZ '2026-01-02 03:04:05Z' AS at"), {
    at: new Date('2026-01-02T03:04:05Z'),
  });
});

test('a transaction keeps every write and returns what the work returned', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  const returned = await database.transaction(async (transaction) => {
    await transaction.run('INSERT INTO numbers VALUES (1)');
    await transaction.exec('INSERT INTO numbers VALUES (2); INSERT INTO numbers VALUES (3);');
    return 'done';
  });
  assert.equal(returned, 'done');
  assert.equal(await count(), 3);
});

test('a transaction that throws keeps nothing, and the next one works', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  await assert.rejects(
    database.transaction(async (transaction) => {
      await transaction.run('INSERT INTO numbers VALUES (1)');
      throw new Error('stop');
    }),
    /stop/,
  );
  assert.equal(await count(), 0);
  await database.transaction((transaction) => transaction.run('INSERT INTO numbers VALUES (3)'));
  assert.equal(await count(), 1);
});

test('a transaction whose failed statement was ignored says that it kept nothing', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  await assert.rejects(
    database.transaction(async (transaction) => {
      await transaction.run('INSERT INTO numbers VALUES (1)');
      await transaction.run('INSERT INTO numbers VALUES (NULL)').catch(() => {});
    }),
    /Nothing was kept/,
  );
  assert.equal(await count(), 0);
});

test('a transaction whose work ends it is an error', async (t) => {
  const { database } = await databaseWithNumbers(t);
  await assert.rejects(
    database.transaction((transaction) => transaction.exec('COMMIT')),
    /ended its own transaction/,
  );
});

test('the database is refused inside its own transaction, and works again after it', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  const calls = [
    () => database.get('SELECT 1'),
    () => database.all('SELECT 1'),
    () => database.run('INSERT INTO numbers VALUES (1)'),
    () => database.exec('INSERT INTO numbers VALUES (1)'),
    () => database.transaction(async () => {}),
  ];
  for (const call of calls) {
    await assert.rejects(
      database.transaction<unknown>(call),
      /use the transaction and not the database/,
    );
  }
  assert.equal(await count(), 0);
});

test('a transaction cannot be used after it has ended', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  const ended = await database.transaction(async (transaction) => transaction);
  for (const call of [
    () => ended.get('SELECT 1'),
    () => ended.all('SELECT 1'),
    () => ended.run('INSERT INTO numbers VALUES (1)'),
    () => ended.exec('INSERT INTO numbers VALUES (1)'),
  ]) {
    await assert.rejects(call(), /has ended/);
  }
  assert.equal(await count(), 0);
});

test('a write outside a transaction is kept by run and exec, and refused by get and all', async (t) => {
  const { database, count } = await databaseWithNumbers(t);
  await database.run('INSERT INTO numbers VALUES (1)');
  await database.exec('INSERT INTO numbers VALUES (2); INSERT INTO numbers VALUES (3);');
  const read_only = { code: '25006' };
  await assert.rejects(database.get('INSERT INTO numbers VALUES (4) RETURNING n'), read_only);
  await assert.rejects(database.all('DELETE FROM numbers RETURNING n'), read_only);
  assert.equal(await count(), 3);
});

test('a write in a transaction can return its rows', async (t) => {
  const { database } = await databaseWithNumbers(t);
  const row = await database.transaction((transaction) =>
    transaction.get('INSERT INTO numbers VALUES ($1) RETURNING n', 4),
  );
  assert.deepEqual(row, { n: 4 });
});

test('a closed database answers with an error', async () => {
  const database = await openTestDatabase();
  await database.close();
  await assert.rejects(database.get('SELECT 1'));
  await assert.rejects(database.run('SELECT 1'));
});
