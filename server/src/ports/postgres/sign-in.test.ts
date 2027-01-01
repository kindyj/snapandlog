import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';

import { databasePassword } from './sign-in.ts';

const IDENTITY_HEADER = 'not-an-identity-header';
const TOKEN = 'not.a.token';

type SendRequest = (url: string, init: RequestInit) => Promise<Response>;

function identityAnswering(sendRequest: SendRequest, client_id?: string) {
  const password = databasePassword({
    password: undefined,
    identity_endpoint: 'http://127.0.0.1:4141/msi/token',
    identity_header: IDENTITY_HEADER,
    client_id,
    sendRequest,
  });
  assert.ok(typeof password === 'function');
  return password;
}

test("asks the host's own endpoint for a token as App Service documents it", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const sendRequest: SendRequest = async (url, init) => {
    requests.push({ url, init });
    return Response.json({ access_token: TOKEN, expires_on: '1586984735', token_type: 'Bearer' });
  };

  assert.equal(await identityAnswering(sendRequest)(), TOKEN);
  await identityAnswering(sendRequest, 'an-identity')();

  const [{ url, init } = assert.fail(), named] = requests;
  assert.equal(
    url,
    'http://127.0.0.1:4141/msi/token?resource=https%3A%2F%2Fossrdbms-aad.database.windows.net&api-version=2019-08-01',
  );
  assert.deepEqual(init.headers, { 'x-identity-header': IDENTITY_HEADER });
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(named?.url, `${url}&client_id=an-identity`);
});

test('asks again each time, since a token expires', async () => {
  let count = 0;
  const password = identityAnswering(async () => Response.json({ access_token: `t${++count}` }));
  assert.deepEqual([await password(), await password()], ['t1', 't2']);
});

const FAILURES: { name: string; answer: SendRequest; message: string }[] = [
  {
    name: 'a refusal',
    answer: async () => new Response(IDENTITY_HEADER, { status: 400 }),
    message: 'No database token: the managed identity endpoint answered 400.',
  },
  {
    name: 'an answer without a token',
    answer: async () => Response.json({ note: TOKEN }),
    message: 'No database token: the managed identity endpoint sent none.',
  },
  {
    name: 'an answer that is only a number',
    answer: async () => Response.json(7),
    message: 'No database token: the managed identity endpoint sent none.',
  },
  {
    name: 'an answer that is not JSON',
    answer: async () => new Response(TOKEN),
    message: 'No database token: the managed identity endpoint failed (SyntaxError).',
  },
  {
    name: 'a network error',
    answer: async () => {
      throw new TypeError(`fetch failed ${IDENTITY_HEADER}`);
    },
    message: 'No database token: the managed identity endpoint failed (TypeError).',
  },
];

for (const { name, answer, message } of FAILURES) {
  test(`${name} is thrown without a secret`, async () => {
    await assert.rejects(identityAnswering(answer)(), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, message);
      const shown = inspect(error, { depth: null, showHidden: true });
      assert.ok(!shown.includes(IDENTITY_HEADER) && !shown.includes(TOKEN));
      return true;
    });
  });
}

test("the login's own password is used when it is set, and one of the two is needed", () => {
  const identity = { identity_endpoint: 'http://127.0.0.1:4141', identity_header: IDENTITY_HEADER };
  assert.equal(databasePassword({ password: 'example', ...identity }), 'example');
  // A host's settings page may leave a setting as nothing.
  assert.equal(typeof databasePassword({ password: '', ...identity }), 'function');
  assert.throws(
    () =>
      databasePassword({
        password: undefined,
        identity_endpoint: undefined,
        identity_header: undefined,
      }),
    /no managed identity, and no password/,
  );
});
