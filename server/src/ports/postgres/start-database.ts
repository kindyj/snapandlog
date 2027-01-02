import type { Database } from './database.ts';
import { migrate } from './migrate.ts';
import { openPostgresDatabase, type LogError, type Password } from './postgres-database.ts';

/** A migration may rewrite a table, which takes longer than any statement of a request may. */
const MIGRATION_TIMEOUT_MS = 5 * 60 * 1000;

interface Login {
  user: string;
  password: Password;
}

interface StartOptions {
  host: string;
  port?: number | undefined;
  database: string;
  /** Owns the schema. Used here to migrate, and then signed out. */
  owner: Login;
  /** What the app serves people with. It reads and writes rows, and cannot change the schema. */
  app: Login;
  migrations: readonly string[];
  log_error: LogError;
  /** A test opens a database on this machine, which has no certificate. */
  open?: typeof openPostgresDatabase;
}

/** Migrates the app's database as its owner, then opens it as the app. */
export async function startDatabase({
  owner,
  app,
  migrations,
  log_error,
  open = openPostgresDatabase,
  ...address
}: StartOptions): Promise<Database> {
  if (owner.user === app.user) {
    throw new Error('The database needs two logins: its owner, and one for the app.');
  }
  const owned = open(
    { ...address, ...owner, statement_timeout_ms: MIGRATION_TIMEOUT_MS },
    log_error,
  );
  try {
    await refuseAdminLogin(owned, owner.user);
    await migrate(owned, migrations, app.user);
  } finally {
    await owned.close();
  }

  const database = open({ ...address, ...app }, log_error);
  try {
    await refuseAdminLogin(database, app.user);
  } catch (error) {
    await database.close();
    throw error;
  }
  return database;
}

/** The rule: an app signs in with logins of its own, and an admin login is refused at the start. */
async function refuseAdminLogin(database: Database, user: string) {
  const login = await database.get(
    `SELECT rolsuper OR rolcreaterole OR rolcreatedb OR EXISTS (
       SELECT 1 FROM pg_roles AS admins
       WHERE admins.rolname = 'azure_pg_admin' AND pg_has_role(current_user, admins.oid, 'MEMBER')
     ) AS is_admin
     FROM pg_roles WHERE rolname = current_user`,
  );
  if (login?.is_admin !== false) {
    throw new Error(`${user} is an admin login of the database server. Give the app its own.`);
  }
}
