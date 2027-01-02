import { AsyncLocalStorage } from 'node:async_hooks';

import pg from 'pg';

import { COLUMN_TYPES } from './column-types.ts';
import type { Database, Reader, Row, SqlValue, Transaction } from './database.ts';
import { withoutValues } from './postgres-error.ts';

/** Any number will do, since an advisory lock belongs to one database. */
const APP_LOCK = 1;
/** The pool's size. Writers take turns, so a few connections are enough. */
const MOST_CONNECTIONS = 3;
const CONNECTION_LIFETIME_SECS = 30 * 60;
const CONNECTION_TIMEOUT_MS = 10_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 15_000;
const STATEMENT_TIMEOUT_MS = 15_000;

export type LogError = (error: unknown) => void;
/** A function is called for each new connection, so that a password may expire. */
export type Password = string | (() => Promise<string>);

export interface PostgresConnection {
  host: string;
  port?: number | undefined;
  database: string;
  user: string;
  password: Password;
  /** How long one statement may take, its wait for other writers included. */
  statement_timeout_ms?: number | undefined;
}

/** Opens a pool on a server that proves who it is. Nothing is sent to one that does not. */
export function openPostgresDatabase(connection: PostgresConnection, log_error: LogError) {
  return openPool(poolConfig(connection), log_error);
}

/** The address goes in as fields: `pg` lets a connection string overrule `ssl`. */
export function poolConfig(connection: PostgresConnection) {
  const { host, port = 5432, database, user, password, statement_timeout_ms } = connection;
  return {
    host,
    port,
    database,
    user,
    password,
    ssl: { rejectUnauthorized: true },
    max: MOST_CONNECTIONS,
    maxLifetimeSeconds: CONNECTION_LIFETIME_SECS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    statement_timeout: statement_timeout_ms ?? STATEMENT_TIMEOUT_MS,
  } satisfies pg.PoolConfig;
}

/** The database on any pool. The server uses `openPostgresDatabase`; a test names its own pool. */
export function openPool(config: pg.PoolConfig, log_error: LogError): Database {
  const pool = new pg.Pool({
    ...config,
    types: COLUMN_TYPES,
    // So that a write outside a transaction, which would not hold the lock, is refused.
    onConnect: async (client) => {
      await client.query('SET default_transaction_read_only = on');
    },
  });
  // Without a listener, losing a connection ends the process. The pool hangs its client on the
  // error, and the client holds the password, which must not reach the log.
  const logLostConnection = (error: Error & { client?: unknown }) => {
    delete error.client;
    log_error(withoutValues(error));
  };
  pool.on('error', logLostConnection);

  /**
   * Lends one connection to `use`, which sends every statement through `send`, and may say that the
   * connection is broken and not to be used again.
   */
  async function withClient<T>(
    use: (send: Send, client: pg.PoolClient, discard: () => void) => Promise<T>,
  ) {
    const client = await pool.connect().catch(throwWithoutValues());
    const send: Send = (statement) =>
      client.query<Row>(statement).catch(throwWithoutValues(statement.text));
    let is_broken = false;
    // The pool listens only while a connection is idle.
    client.on('error', logLostConnection);
    try {
      return await use(send, client, () => (is_broken = true));
    } finally {
      client.release(is_broken);
      client.off('error', logLostConnection);
    }
  }

  const running = new AsyncLocalStorage<{ is_open: boolean }>();

  function refuseInsideTransaction() {
    if (running.getStore()?.is_open) {
      throw new Error('Inside a transaction, use the transaction and not the database.');
    }
  }

  async function transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    refuseInsideTransaction();
    return await withClient(async (send, client, discard) => {
      const state = { is_open: true };
      try {
        // Read committed, so that each statement sees what the writer before this one kept.
        await send({ text: 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE' });
        await send({ text: 'SELECT pg_advisory_xact_lock($1)', values: [APP_LOCK] });
        const writer = writerOn(send, () => {
          if (!state.is_open) throw new Error('This transaction has ended. Is an `await` missing?');
        });
        const returned = await running.run(state, () => work(writer));
        state.is_open = false;
        if (client.getTransactionStatus() === 'I') {
          throw new Error('The work ended its own transaction, so the lock did not cover it all.');
        }
        // PostgreSQL answers COMMIT with ROLLBACK, and no error, when a statement had failed.
        const { command } = await send({ text: 'COMMIT' });
        if (command !== 'COMMIT') {
          throw new Error('Nothing was kept: a statement failed, and the work went on without it.');
        }
        return returned;
      } catch (error) {
        state.is_open = false;
        await send({ text: 'ROLLBACK' }).catch(discard);
        throw error;
      }
    });
  }

  return {
    // Not `pool.query`, which gives up a good connection whenever a statement fails.
    ...readerOn((statement) => withClient((send) => send(statement)), refuseInsideTransaction),
    run: (sql, ...values) => transaction((writer) => writer.run(sql, ...values)),
    exec: (sql) => transaction((writer) => writer.exec(sql)),
    transaction,
    close: () => pool.end(),
  };
}

type Send = (statement: pg.QueryConfig) => Promise<pg.QueryResult<Row>>;

function throwWithoutValues(statement?: string) {
  return (error: unknown): never => {
    throw withoutValues(error, statement);
  };
}

/** One statement. PostgreSQL refuses a second one in the same text when asked this way. */
function statementOf(text: string, values: SqlValue[]) {
  return { text, values, queryMode: 'extended' };
}

function readerOn(send: Send, check: () => void): Reader {
  return {
    async get(sql, ...values) {
      check();
      return (await send(statementOf(sql, values))).rows[0];
    },
    async all(sql, ...values) {
      check();
      return (await send(statementOf(sql, values))).rows;
    },
  };
}

function writerOn(send: Send, check: () => void): Transaction {
  return {
    ...readerOn(send, check),
    async run(sql, ...values) {
      check();
      return { changed_rows: (await send(statementOf(sql, values))).rowCount ?? 0 };
    },
    async exec(sql) {
      check();
      await send({ text: sql });
    },
  };
}
