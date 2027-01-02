import type { Password } from './postgres-database.ts';

const API_VERSION = '2019-08-01';
/** What a token for Azure Database for PostgreSQL is asked for. */
const RESOURCE = 'https://ossrdbms-aad.database.windows.net';
/** Shorter than a new connection may take, so that this failure is the one that is named. */
const TIMEOUT_MS = 5000;

interface PasswordOptions {
  /** The login's own password, for a host with no managed identity. When set, it is used. */
  password: string | undefined;
  /** App Service sets both of these for a web app with a managed identity. The header is secret. */
  identity_endpoint: string | undefined;
  identity_header: string | undefined;
  /** Names one of the web app's user-assigned identities. The system-assigned one needs none. */
  client_id?: string | undefined;
  sendRequest?: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * What a login signs in with: a token of the web app's managed identity, or its own password.
 *
 * A token expires, so one is asked for with each new connection. App Service answers from a cache
 * of its own on this machine. What this throws reaches the server's log, so it repeats nothing that
 * was sent or answered.
 * https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity#rest-endpoint-reference
 */
export function databasePassword({
  password,
  identity_endpoint,
  identity_header,
  client_id,
  sendRequest = fetch,
}: PasswordOptions): Password {
  if (password) return password;
  if (!identity_endpoint || !identity_header) {
    throw new Error('No way to sign in to the database: no managed identity, and no password.');
  }
  const query = new URLSearchParams({ resource: RESOURCE, 'api-version': API_VERSION });
  if (client_id) query.set('client_id', client_id);
  const url = `${identity_endpoint}?${query}`;
  const headers = { 'x-identity-header': identity_header };

  return async () => {
    try {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      const response = await sendRequest(url, { headers, redirect: 'error', signal });
      if (response.ok) return tokenIn(await response.json());
      await response.body?.cancel();
      throw new TokenError(`the managed identity endpoint answered ${response.status}`);
    } catch (error) {
      if (error instanceof TokenError) throw error;
      const failure = error instanceof Error ? error.name : 'unknown';
      throw new TokenError(`the managed identity endpoint failed (${failure})`);
    }
  };
}

class TokenError extends Error {
  constructor(reason: string) {
    super(`No database token: ${reason}.`);
  }
}

function tokenIn(answer: unknown): string {
  if (typeof answer === 'object' && answer !== null && 'access_token' in answer) {
    const { access_token } = answer;
    if (typeof access_token === 'string' && access_token !== '') return access_token;
  }
  throw new TokenError('the managed identity endpoint sent none');
}
