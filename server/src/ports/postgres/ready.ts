import type { Database } from './database.ts';
import { countPending } from './migrate.ts';
import type { LogError } from './postgres-database.ts';

interface ReadyOptions {
  database: Database;
  migrations: readonly string[];
  log_error: LogError;
}

/** The part of Express's response this needs. */
interface ReadyResponse {
  set(header: string, value: string): unknown;
  status(code: number): { json(body: unknown): unknown };
}

/**
 * Answers `GET /ready`: 200 when the database answers and has had every migration this build lists,
 * and otherwise 503. A deploy waits for it, since a server can be up while its schema is behind.
 */
export function readyHandler({ database, migrations, log_error }: ReadyOptions) {
  return async (_request: unknown, response: ReadyResponse): Promise<void> => {
    response.set('Cache-Control', 'no-store');
    try {
      const pending = await countPending(database, migrations);
      if (pending === 0) response.status(200).json({ status: 'ready' });
      else response.status(503).json({ status: 'migration_pending' });
    } catch (error) {
      log_error(error);
      response.status(503).json({ status: 'database_unavailable' });
    }
  };
}
