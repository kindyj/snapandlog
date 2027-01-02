// What only a real PostgreSQL shows: several clients at once, lost connections and other logins.
// `npm run test:race` runs it. It is no `*.test.ts`, so that `npm test` never passes over it on
// PGlite, and it is in this folder because the build of the server leaves this folder out.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';

import type { Database, Reader, Transaction } from '../ports/postgres/database.ts';
import { countPending, migrate } from '../ports/postgres/migrate.ts';
import { poolConfig } from '../ports/postgres/postgres-database.ts';
import { startDatabase } from '../ports/postgres/start-database.ts';
import { createRealDatabase, type RealDatabase } from './test-database.ts';

/** Long enough for a statement of another client to arrive, had nothing held it back. */
const A_WHILE_MS = 300;

async function realDatabase(t: TestContext): Promise<RealDatabase> {
  const real = await createRealDatabase();
  t.after(real.remove);
  return real;
}

/** One database as two servers have it, each with a pool of its own. */
async function twoServers(t: TestContext) {
  const real = await realDatabase(t);
  const [first, second] = [real.open(), real.open()];
  await first.exec('CREATE TABLE jars (credits BIGINT NOT NULL); INSERT INTO jars VALUES (0);');
  return { first, second };
}

async function creditsIn(reader: Reader) {
  return Number((await reader.get('SELECT credits FROM jars'))?.credits);
}

/** Reads, waits and then writes what it read and one more, as a purchase does. */
async function addOne(transaction: Transaction) {
  const credits = await creditsIn(transaction);
  await wait(A_WHILE_MS);
  await transaction.run('UPDATE jars SET credits = $1', credits + 1);
}

test('two transactions that read and then write do not lose a write', async (t) => {
  const { first, second } = await twoServers(t);
  await Promise.all([
    first.transaction(addOne),
    first.transaction(addOne),
    second.transaction(addOne),
  ]);
  assert.equal(await creditsIn(first), 3);
});

test('a lone write waits for the transaction before it', async (t) => {
  const { first, second } = await twoServers(t);
  let lone_write: Promise<unknown> = Promise.resolve();
  await first.transaction(async (transaction) => {
    const credits = await creditsIn(transaction);
    lone_write = second.run('UPDATE jars SET credits = credits + 10');
    await wait(A_WHILE_MS);
    await transaction.run('UPDATE jars SET credits = $1', credits + 1);
  });
  await lone_write;
  assert.equal(await creditsIn(first), 11);
});

test('a read does not wait, and sees only what was kept', async (t) => {
  const { first, second } = await twoServers(t);
  await first.transaction(async (transaction) => {
    await transaction.run('UPDATE jars SET credits = 5');
    assert.equal(await creditsIn(second), 0);
  });
  assert.equal(await creditsIn(second), 5);
});

test('of two servers that start together, one migrates', async (t) => {
  const { first, second } = await twoServers(t);
  // Would fail the second time, and takes long enough for both to have looked.
  const migrations = ['SELECT pg_sleep(0.3); CREATE TABLE holds (id TEXT PRIMARY KEY);'];
  await Promise.all([migrate(first, migrations), migrate(second, migrations)]);
  assert.equal(await countPending(second, migrations), 0);
  assert.equal((await first.all('SELECT version FROM schema_migrations')).length, 1);
});

test('a connection lost in a transaction fails that one, is logged, and the next works', async (t) => {
  const real = await realDatabase(t);
  const logged_errors: unknown[] = [];
  const database = real.open({ max: 1 }, (error) => logged_errors.push(error));

  const work = async (transaction: Transaction) => {
    const session = await transaction.get('SELECT pg_backend_pid() AS id');
    await real.admin(`SELECT pg_terminate_backend(${Number(session?.id)})`);
    await wait(A_WHILE_MS);
    await transaction.get('SELECT 1');
  };
  await assert.rejects(database.transaction(work));
  assert.ok(logged_errors.length > 0);
  assert.deepEqual(await database.get('SELECT 1 AS one'), { one: 1 });
});

test('a connection lost while idle is logged, and the next statement works', async (t) => {
  const real = await realDatabase(t);
  const logged_errors: unknown[] = [];
  const database = real.open({ max: 1 }, (error) => logged_errors.push(error));

  const session = await database.get('SELECT pg_backend_pid() AS id');
  await real.admin(`SELECT pg_terminate_backend(${Number(session?.id)})`);
  await wait(A_WHILE_MS);
  assert.ok(logged_errors.length > 0);
  assert.deepEqual(await database.get('SELECT 1 AS one'), { one: 1 });
});

/** What the server's own pool has, less the address, the login and the certificate check. */
function serverLimits(statement_timeout_ms?: number) {
  const address = { host: 'unused', database: 'unused', user: 'unused', password: 'unused' };
  const { max, maxLifetimeSeconds, idle_in_transaction_session_timeout, statement_timeout } =
    poolConfig({ ...address, statement_timeout_ms });
  return { max, maxLifetimeSeconds, idle_in_transaction_session_timeout, statement_timeout };
}

test('the server opens three connections at most, and more readers wait their turn', async (t) => {
  const database = (await realDatabase(t)).open(serverLimits());
  const read = () => database.get('SELECT pg_backend_pid() AS id, pg_sleep(0.2)');
  const rows = await Promise.all(Array.from({ length: 9 }, read));
  assert.equal(new Set(rows.map((row) => row?.id)).size, 3);
});

test('a statement that runs too long is ended', async (t) => {
  const database = (await realDatabase(t)).open(serverLimits(100));
  await assert.rejects(database.get('SELECT pg_sleep(5)'), { code: '57014' });
});

test('a transaction left idle too long is ended, and keeps nothing', async (t) => {
  const { idle_in_transaction_session_timeout, ...limits } = serverLimits();
  const real = await realDatabase(t);
  const logged_errors: unknown[] = [];
  const database = real.open(
    { ...limits, idle_in_transaction_session_timeout: idle_in_transaction_session_timeout / 150 },
    (error) => logged_errors.push(error),
  );
  await database.exec('CREATE TABLE jars (credits BIGINT); INSERT INTO jars VALUES (0);');
  await assert.rejects(
    database.transaction(async (transaction) => {
      await transaction.run('UPDATE jars SET credits = 1');
      await wait(A_WHILE_MS * 2);
      await transaction.get('SELECT 1');
    }),
  );
  assert.ok(logged_errors.length > 0);
  assert.equal(await creditsIn(database), 0);
});

test('a connection is replaced when its lifetime is over', async (t) => {
  const { maxLifetimeSeconds, ...limits } = serverLimits();
  const database = (await realDatabase(t)).open({
    ...limits,
    maxLifetimeSeconds: maxLifetimeSeconds / 9000,
  });
  const session = async () => (await database.get('SELECT pg_backend_pid() AS id'))?.id;
  const first = await session();
  assert.equal(await session(), first);
  await wait(A_WHILE_MS * 2);
  assert.notEqual(await session(), first);
});

test('a text of two statements is refused, and neither runs', async (t) => {
  // Here, because PGlite answers this by dropping the connection and not with an error.
  const { first } = await twoServers(t);
  const two = 'UPDATE jars SET credits = 1; UPDATE jars SET credits = 2';
  const refused = { code: '42601', message: /multiple commands/ };
  await assert.rejects(first.get('SELECT 1; SELECT 2'), refused);
  await assert.rejects(first.all('SELECT 1; SELECT 2'), refused);
  await assert.rejects(first.run(two), refused);
  for (const read of ['get', 'all', 'run'] as const) {
    await assert.rejects(
      first.transaction<unknown>((transaction) => transaction[read](two)),
      refused,
    );
  }
  assert.equal(await creditsIn(first), 0);
});

const MIGRATIONS = [
  'CREATE TABLE jars (id BIGINT GENERATED BY DEFAULT AS IDENTITY, credits BIGINT)',
];

interface Login {
  user: string;
  password: string;
}

/** The two logins an app has, and a way to start as they do on this server. */
async function appLogins(t: TestContext) {
  const real = await createRealDatabase();
  const id = randomUUID().replaceAll('-', '');
  const [owner, app]: Login[] = [`owner_${id}`, `app_${id}`].map((user) => ({
    user,
    password: `${randomUUID()}`,
  }));
  assert.ok(owner && app);
  await real.admin(`
    CREATE ROLE ${owner.user} LOGIN PASSWORD '${owner.password}';
    CREATE ROLE ${app.user} LOGIN PASSWORD '${app.password}';
    DO $$ BEGIN EXECUTE format('ALTER DATABASE %I OWNER TO ${owner.user}', current_database()); END $$;`);
  t.after(async () => {
    await real.admin(`
      REASSIGN OWNED BY ${owner.user} TO CURRENT_USER;
      DROP OWNED BY ${app.user}, ${owner.user};
      DROP ROLE ${app.user}, ${owner.user};`);
    await real.remove();
  });
  /** `times_faster` divides the time a statement may take, so that a test need not wait it out. */
  const start = (
    options: { owner?: Login; app?: Login; migrations?: string[] } = {},
    times_faster = 1,
  ) =>
    startDatabase({
      host: 'unused',
      database: 'unused',
      migrations: MIGRATIONS,
      log_error: assert.ifError,
      owner,
      app,
      ...options,
      open: (connection, log_error) => {
        const { user, password } = connection;
        const statement_timeout = poolConfig(connection).statement_timeout / times_faster;
        return real.open({ user, password, statement_timeout }, log_error);
      },
    });
  return { real, owner, app, start };
}

const NOT_ALLOWED = { code: '42501' };

test('starting migrates as the owner, and serves as a login that cannot change the schema', async (t) => {
  const { start, app } = await appLogins(t);
  const database: Database = await start();
  try {
    assert.equal((await database.get('SELECT current_user AS name'))?.name, app.user);
    await database.run('INSERT INTO jars (credits) VALUES (1)');
    await database.run('UPDATE jars SET credits = 2');
    assert.deepEqual(await database.all('SELECT credits FROM jars'), [{ credits: 2 }]);
    await database.run('DELETE FROM jars');
    assert.equal(await countPending(database, MIGRATIONS), 0);

    await assert.rejects(database.exec('CREATE TABLE others (id TEXT)'), NOT_ALLOWED);
    await assert.rejects(database.exec('DROP TABLE jars'), NOT_ALLOWED);
    await assert.rejects(database.run('DELETE FROM schema_migrations'), NOT_ALLOWED);
  } finally {
    await database.close();
  }
});

test("starting refuses the server's admin login, for either part", async (t) => {
  const { start, real, owner, app } = await appLogins(t);
  const admin = real.login;
  await assert.rejects(start({ owner: admin }), /is an admin login/);
  await assert.rejects(start({ app: admin }), /is an admin login/);
  for (const right of ['CREATEROLE', 'CREATEDB']) {
    await real.admin(`ALTER ROLE ${app.user} ${right}`);
    await assert.rejects(start(), /is an admin login/);
    await real.admin(`ALTER ROLE ${app.user} NO${right}`);
  }
  await assert.rejects(start({ app: owner }), /needs two logins/);
  await (await start()).close();
});

test("starting refuses a member of the host's admin role, for either part", async (t) => {
  const { start, real, owner, app } = await appLogins(t);
  await real.admin('CREATE ROLE azure_pg_admin');
  try {
    await (await start()).close();
    for (const { user } of [owner, app]) {
      await real.admin(`GRANT azure_pg_admin TO ${user}`);
      await assert.rejects(start(), new RegExp(`${user} is an admin login`));
      await real.admin(`REVOKE azure_pg_admin FROM ${user}`);
    }
    await (await start()).close();
  } finally {
    await real.admin('DROP ROLE azure_pg_admin');
  }
});

test('a migration may take longer than a statement of the app', async (t) => {
  const { start } = await appLogins(t);
  // Limits of 3 seconds for the owner and 150 milliseconds for the app.
  const database = await start({ migrations: ['SELECT pg_sleep(0.5)'] }, 100);
  await assert.rejects(database.get('SELECT pg_sleep(0.5)'), { code: '57014' });
  await database.close();
});
