export type SqlValue = string | number | boolean | null;
export type Row = Record<string, unknown>;

/**
 * Reads. A statement names its values `$1`, `$2` and so on, and is one statement. Rows come back
 * untyped: the query that asked for them parses them.
 *
 * A BIGINT, as `count(*)` is, comes back as a number when it is a safe integer, and otherwise as
 * text, which a schema for a number refuses. NUMERIC, as the SUM of a BIGINT is, is always text:
 * write `SUM(n)::BIGINT`. A DATE comes back as text such as 2026-01-02. A TIMESTAMP without a time
 * zone is refused.
 *
 * What PostgreSQL refuses is thrown as a `PostgresError`, told apart by its `code`. It leaves out the
 * values of rows, but for the cases `postgres-error.ts` names.
 */
export interface Reader {
  get(sql: string, ...values: SqlValue[]): Promise<Row | undefined>;
  all(sql: string, ...values: SqlValue[]): Promise<Row[]>;
}

/** Reads and writes. */
export interface Transaction extends Reader {
  run(sql: string, ...values: SqlValue[]): Promise<{ changed_rows: number }>;
  /** Runs several statements, which take no values. For the schema. */
  exec(sql: string): Promise<void>;
}

/**
 * One writer at a time: whatever writes waits for the transaction before it to end.
 *
 * Outside a transaction, `run` and `exec` are each a transaction of their own, and PostgreSQL
 * refuses a write through `get` or `all`, `RETURNING` included.
 */
export interface Database extends Transaction {
  /**
   * Keeps every write in `work`, or none if it throws. `work` uses only the transaction it is
   * given: this database refuses a call made from inside it. All other writers wait meanwhile, so
   * `work` never waits for anything but the database.
   */
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
