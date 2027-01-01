import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { test } from 'node:test';
import { inspect } from 'node:util';

import { startPostgresStub } from '../../testing/postgres-stub.ts';
import { selfSignedCertificate } from '../../testing/self-signed-certificate.ts';
import { openPool, openPostgresDatabase, poolConfig } from './postgres-database.ts';

const CERTIFICATE = selfSignedCertificate('localhost');
const LOGIN = { host: 'localhost', database: 'example', user: 'example_app' };

test('nothing is sent to a server that has no TLS', async (t) => {
  const stub = await startPostgresStub();
  t.after(stub.stop);
  const database = openPostgresDatabase(
    { ...LOGIN, port: stub.port, password: 'example' },
    assert.ifError,
  );
  t.after(database.close);

  await assert.rejects(database.get('SELECT 1'), /does not support SSL/);
  assert.equal(stub.bytesInClear(), 0);
});

test('no password is sent to a server whose certificate no authority signed', async (t) => {
  const stub = await startPostgresStub(CERTIFICATE);
  t.after(stub.stop);
  let times_asked = 0;
  const password = async () => `token-${++times_asked}`;
  const database = openPostgresDatabase({ ...LOGIN, port: stub.port, password }, assert.ifError);
  t.after(database.close);

  await assert.rejects(database.get('SELECT 1'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  assert.deepEqual(stub.passwords, []);
  assert.equal(times_asked, 0);
});

test('each new connection signs in with a new password, and a lost one is logged', async (t) => {
  const stub = await startPostgresStub(CERTIFICATE);
  t.after(stub.stop);
  let times_asked = 0;
  const password = async () => `token-${++times_asked}`;
  const config = poolConfig({ ...LOGIN, port: stub.port, password });
  const lost = new EventEmitter();
  // The one change to what the server uses: this certificate is one the client knows.
  const database = openPool({ ...config, ssl: { ...config.ssl, ca: CERTIFICATE.cert } }, (error) =>
    lost.emit('logged', error),
  );
  t.after(database.close);

  await database.get('SELECT 1');
  await database.get('SELECT 1');
  assert.deepEqual(stub.passwords, ['token-1']);

  const logged = once(lost, 'logged');
  stub.dropConnections();
  const [error] = await logged;
  // The driver hands over its client with the error, and the client holds the password.
  assert.ok(!inspect(error, { depth: null, showHidden: true }).includes('token-1'));

  await database.get('SELECT 1');
  assert.deepEqual(stub.passwords, ['token-1', 'token-2']);
});

test('a password that cannot be had fails the statement that waited for it', async (t) => {
  const stub = await startPostgresStub(CERTIFICATE);
  t.after(stub.stop);
  const password = async () => {
    throw new Error('No database token.');
  };
  const config = poolConfig({ ...LOGIN, port: stub.port, password });
  const database = openPool(
    { ...config, ssl: { ...config.ssl, ca: CERTIFICATE.cert } },
    assert.ifError,
  );
  t.after(database.close);
  await assert.rejects(database.get('SELECT 1'), /No database token/);
});

test('a connection has the limits of the standard, and only the statement limit can be given', () => {
  const connection = { ...LOGIN, password: 'example' };
  const limits = {
    ssl: { rejectUnauthorized: true },
    max: 3,
    maxLifetimeSeconds: 1800,
    connectionTimeoutMillis: 10_000,
    idle_in_transaction_session_timeout: 15_000,
    statement_timeout: 15_000,
  };
  assert.deepEqual(poolConfig(connection), { ...connection, port: 5432, ...limits });
  assert.deepEqual(poolConfig({ ...connection, port: 6000, statement_timeout_ms: 60_000 }), {
    ...connection,
    port: 6000,
    ...limits,
    statement_timeout: 60_000,
  });
});

test('a server that does not finish the sign-in is given up at the limit', async (t) => {
  const stub = await startPostgresStub(CERTIFICATE);
  t.after(stub.stop);
  const password = () => new Promise<string>(() => {});
  const config = poolConfig({ ...LOGIN, port: stub.port, password });
  const database = openPool(
    {
      ...config,
      ssl: { ...config.ssl, ca: CERTIFICATE.cert },
      connectionTimeoutMillis: config.connectionTimeoutMillis / 50,
    },
    assert.ifError,
  );
  t.after(database.close);
  await assert.rejects(database.get('SELECT 1'), /connection timeout/);
});
