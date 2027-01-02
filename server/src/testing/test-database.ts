import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { createPgConfig } from '@electric-sql/pglite/node-postgres';
import pg from 'pg';

import type { Database } from '../ports/postgres/database.ts';
import { migrate } from '../ports/postgres/migrate.ts';
import { openPool, type LogError } from '../ports/postgres/postgres-database.ts';

/** A statement that waits for a connection its own caller holds fails after this, not never. */
const CONNECTION_TIMEOUT_MS = 5000;

type Environment = Record<string, string | undefined>;

interface TestDatabaseOptions {
  migrations?: readonly string[];
  /** A lost connection fails the test, unless it is one the test expects. */
  log_error?: LogError;
  environment?: Environment;
}

/**
 * An empty database of a test's own, with the migrations given, which closing it removes.
 *
 * It is on the server TEST_DATABASE_URL names, and without one it is PGlite, a PostgreSQL inside
 * this process. PGlite has one connection, so a test of two requests racing passes on it whether or
 * not the code is right: such a test is a `*.race.ts` file and uses `createRealDatabase`.
 *
 * CI must name a server. It fails without one, since the tests would then never have met the
 * PostgreSQL the app runs on.
 */
export async function openTestDatabase({
  migrations = [],
  log_error = assert.ifError,
  environment = process.env,
}: TestDatabaseOptions = {}): Promise<Database> {
  if (environment.TEST_DATABASE_URL) {
    const real = await createRealDatabase(environment);
    const database = real.open({}, log_error);
    try {
      await migrate(database, migrations);
    } catch (error) {
      await real.remove();
      throw error;
    }
    return { ...database, close: real.remove };
  }
  if (environment.CI) {
    throw new Error('TEST_DATABASE_URL is not set. In CI the tests run on a real PostgreSQL.');
  }
  return await openPglite(migrations, log_error);
}

export type RealDatabase = Awaited<ReturnType<typeof createRealDatabase>>;

/** An empty database on the server TEST_DATABASE_URL names, for a test that needs several clients. */
export async function createRealDatabase(environment: Environment = process.env) {
  const address = environment.TEST_DATABASE_URL;
  if (!address) {
    throw new Error('TEST_DATABASE_URL is not set. This test needs a real PostgreSQL.');
  }
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  await runAsAdmin(address, `CREATE DATABASE ${name}`);
  const url = new URL(address);
  url.pathname = `/${name}`;
  const open_databases = new Set<Database>();
  const login = {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };

  return {
    /** The server's admin, which an app never signs in as. */
    login,
    /** A pool of its own, as a second server would have. */
    open(config: pg.PoolConfig = {}, log_error: LogError = assert.ifError): Database {
      const connection = { host: url.hostname, port: Number(url.port || 5432), database: name };
      const database = openPool(
        { ...connection, ...login, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS, ...config },
        log_error,
      );
      open_databases.add(database);
      return {
        ...database,
        async close() {
          open_databases.delete(database);
          await database.close();
        },
      };
    },
    /** Runs statements as the server's admin, in this database. */
    admin: (sql: string) => runAsAdmin(url.href, sql),
    /** Closes what is still open, then drops the database. */
    async remove() {
      await Promise.all([...open_databases].map((database) => database.close()));
      await runAsAdmin(address, `DROP DATABASE ${name} WITH (FORCE)`);
    },
  };
}

async function runAsAdmin(address: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: address });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Migrated databases to copy: making one takes about a second, and copying it a fifth of that. */
const templates = new Map<string, Promise<Blob>>();

async function openPglite(migrations: readonly string[], log_error: LogError): Promise<Database> {
  const key = JSON.stringify(migrations);
  const template = templates.get(key) ?? makeTemplate(migrations, log_error);
  templates.set(key, template);
  const instance = await PGlite.create({ loadDataDir: await template });
  return onPglite(instance, log_error);
}

async function makeTemplate(migrations: readonly string[], log_error: LogError): Promise<Blob> {
  const instance = await PGlite.create();
  const database = onPglite(instance, log_error);
  try {
    await migrate(database, migrations);
    return await instance.dumpDataDir('none');
  } finally {
    await database.close();
  }
}

function onPglite(instance: PGlite, log_error: LogError): Database {
  const config = {
    ...createPgConfig(instance),
    max: 1,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  };
  const database = openPool(config, log_error);
  return {
    ...database,
    async close() {
      // The driver reports a failed statement before PGlite is done with it. This waits its turn.
      await database.get('SELECT 1');
      await database.close();
      await instance.close();
    },
  };
}
