// Proves the lint rules fire. `lint-allowances.test.js` proves what each file is let off.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { ESLint } from 'eslint';

import { GLOBAL, IMPORT, PROPERTY, SYNTAX, linter } from './lint-snippets.js';

const reportedRules = linter();

const FEATURE_FILE = 'server/src/jars/routes.ts';

const TS_COMMENT = '@typescript-eslint/ban-ts-comment';

const FORBIDDEN = [
  ['export const x: any = 1;', '@typescript-eslint/no-explicit-any'],
  ['// @ts-ignore\nexport {};', TS_COMMENT],
  ['// @ts-expect-error: a reason\nexport {};', TS_COMMENT],
  ['// @ts-nocheck\nexport {};', TS_COMMENT],

  ["import fs = require('node:fs');\nexport { fs };", '@typescript-eslint/no-require-imports'],
  ['const unused = 1;\nexport {};', '@typescript-eslint/no-unused-vars'],

  ["export const reply = fetch('/');", GLOBAL],
  ['export const request = new XMLHttpRequest();', GLOBAL],
  ["export const socket = new WebSocket('/');", GLOBAL],
  ["export const source = new EventSource('/');", GLOBAL],
  ["export const reply = globalThis.fetch('/');", PROPERTY],
  ["export const reply = window.fetch('/');", PROPERTY],
  ["export const reply = self.fetch('/');", PROPERTY],
  ["export const reply = global.fetch('/');", PROPERTY],
  ["export const socket = new globalThis.WebSocket('/');", PROPERTY],

  ['export const now = Date.now();', PROPERTY],
  ['export const now = new Date();', SYNTAX],
  ['export const now = Date();', SYNTAX],
  ['export const now = globalThis.Date.now();', PROPERTY],
  ['export const now = new globalThis.Date();', PROPERTY],
  ['export const now = performance.now();', GLOBAL],
  ['export const now = globalThis.performance.now();', PROPERTY],
  ['export const sqlite = import(`node:sqlite`);', SYNTAX],
  ["export const sqlite = process.getBuiltinModule('node:sqlite');", SYNTAX],
  ["import module from 'node:module';\nexport const load = module.createRequire('/');", SYNTAX],

  ["export const reply = globalThis!.fetch('/');", SYNTAX],
  ["export const reply = (window as Window).fetch('/');", SYNTAX],
  ["export const reply = (self satisfies Window).fetch('/');", SYNTAX],
  ["export const reply = (<Window>global).fetch('/');", SYNTAX],
  ["export const reply = (globalThis as unknown as Window).fetch('/');", SYNTAX],
  ["export const reply = (globalThis as unknown as object as Window).fetch('/');", SYNTAX],
  ['export const flag = (globalThis as Flags).FLAG;', SYNTAX],
  ['const { fetch: send } = globalThis!;\nexport const reply = send;', SYNTAX],
  ['export let send = null;\n({ fetch: send } = window as Window);', SYNTAX],
  ["export const sqlite = process['getBuiltinModule']('node:sqlite');", SYNTAX],
  ["export const load = module['createRequire']('/');", SYNTAX],
  ["export const sqlite = module.require('node:sqlite');", SYNTAX],
  ["export const sqlite = module['require']('node:sqlite');", SYNTAX],
  ['export class Instant extends Date {}', SYNTAX],
  ['export const Instant = class extends Date {};', SYNTAX],
  ['export const today = new Intl.DateTimeFormat().format();', SYNTAX],
  ["export const today = Intl.DateTimeFormat('en').formatToParts();", SYNTAX],
  ['export const seconds = process.uptime();', PROPERTY],
  ["export const seconds = process['uptime']();", PROPERTY],
];

for (const [code, rule] of FORBIDDEN) {
  test(`reports ${code.replaceAll('\n', ' ')}`, async () => {
    assert.deepEqual(await reportedRules(code, FEATURE_FILE), [rule]);
  });
}

// Every module and package the rules name, and a path in each package.
const KEPT_BEHIND_INTERFACES = [
  ...['expo/fetch', 'undici', 'http', 'https', 'http2', 'net', 'tls', 'dgram', 'perf_hooks'],
  ...['node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram'],
  ...['node:perf_hooks', 'node:sqlite', 'pg', 'pg/lib/client.js'],
  ...['@electric-sql/pglite', '@electric-sql/pglite/node-postgres'],
];
for (const name of KEPT_BEHIND_INTERFACES) {
  test(`reports an import of ${name}, but not of its types`, async () => {
    assert.deepEqual(await reportedRules(`export { a } from '${name}';`, FEATURE_FILE), [IMPORT]);
    const loaded = `export const loaded = import('${name}');`;
    assert.deepEqual(await reportedRules(loaded, FEATURE_FILE), [SYNTAX]);
    const type_import = `import type { A } from '${name}';\nexport type B = A;`;
    assert.deepEqual(await reportedRules(type_import, FEATURE_FILE), []);
  });
}

for (const object of ['globalThis', 'window', 'self', 'global']) {
  test(`reports what is kept behind an interface when taken from ${object}`, async () => {
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'performance']) {
      const code = `export const seen = ${object}.${name};`;
      assert.deepEqual(await reportedRules(code, FEATURE_FILE), [PROPERTY], name);
    }
    const now = `export const now = ${object}.Date;`;
    assert.deepEqual(await reportedRules(now, FEATURE_FILE), [PROPERTY]);
  });
}

const CONSOLE_CODE = [
  ["console.log('words');", GLOBAL],
  ["const { log } = console;\nlog('words');", GLOBAL],
  ["globalThis.console.log('words');", PROPERTY],
  ["window.console.log('words');", PROPERTY],
  ["self.console.log('words');", PROPERTY],
  ["global.console.log('words');", PROPERTY],
  ["const { console: written } = globalThis;\nwritten.log('words');", PROPERTY],
  ["export { log } from 'node:console';", IMPORT],
  ["export { log } from 'console';", IMPORT],
  ["export const log = import('node:console');", SYNTAX],
  ["export const log = import('console');", SYNTAX],
];
for (const [code, rule] of CONSOLE_CODE) {
  test(`the client may not write to the console by ${code.replaceAll('\n', ' ')}`, async () => {
    for (const path of ['home/home-screen.tsx', 'api/request.ts']) {
      assert.deepEqual(await reportedRules(code, `client/src/${path}`), [rule]);
    }
    assert.deepEqual(await reportedRules(code, FEATURE_FILE), []);
  });
}

const ORDINARY_CODE = [
  'export const href = (globalThis.location as Location).href;',
  'export const name = (value as Window).name;',
  'export const element = document.body!.firstChild;',
  'export const scope = self as unknown as Window;',
  'export const environment = process.env;',
  "export const seen = loader.require('name');",
  'export class Instant extends Calendar {}',
  "export const day = new Intl.DateTimeFormat('en').format(new Date(0));",
  'export const count = new Intl.NumberFormat().format();',
  'export const name = (find(window!) as Entry).name;',
  '(globalThis as { FLAG?: boolean }).FLAG = true;',
  "(self as unknown as ServiceWorkerGlobalScope).addEventListener('install', listener);",
];
for (const code of ORDINARY_CODE) {
  test(`allows ${code}`, async () => {
    assert.deepEqual(await reportedRules(code, FEATURE_FILE), []);
  });
}

test('reports a file over 400 lines', async () => {
  assert.deepEqual(await reportedRules('export {};\n'.repeat(400), FEATURE_FILE), []);
  assert.deepEqual(await reportedRules('export {};\n'.repeat(401), FEATURE_FILE), ['max-lines']);
});

for (const name of ['data', 'info', 'temp', 'result', 'utils', 'manager', 'process', 'handle']) {
  test(`reports the name ${name}`, async () => {
    assert.deepEqual(await reportedRules(`export function ${name}() {}`, FEATURE_FILE), [
      'id-denylist',
    ]);
  });
}

for (const extension of ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']) {
  test(`applies to a .${extension} file`, async () => {
    const code = "export const seen = [Date.now(), fetch('/')];";
    for (const folder of ['client/src/health', 'server/src/health', 'shared/src']) {
      assert.deepEqual(await reportedRules(code, `${folder}/a.${extension}`), [PROPERTY, GLOBAL]);
    }
  });
}

test('an eslint-disable comment does not silence a rule', async () => {
  const code = '/* eslint-disable */\nexport const now = Date.now();';
  const reported = await reportedRules(code, FEATURE_FILE);
  assert.ok(reported.includes(PROPERTY));
  assert.equal(reported.length, 2);
});

const SESSION_COOKIE_FILE = 'server/src/auth/session-cookie.ts';
// One file with no allowance, and one of each kind that has.
const BODY_PATHS = [
  ...[FEATURE_FILE, 'client/src/home/home-screen.tsx', 'client/src/api/request.ts'],
  ...['shared/src/jars.ts', 'tooling/jars.ts'],
  ...['server/src/ports/postgres/sign-in.ts', SESSION_COOKIE_FILE],
];
const UNPARSED_BODY_CODE = [
  'export const read = (request) => request.body.email;',
  "export const read = (request) => request['body'];",
  'export const read = (request) => parseBody(schema, request.body.email);',
  'export const read = (request) => {\n  const { body } = request;\n  return body;\n};',
  'export const read = (request, body) => {\n  ({ body } = request);\n  return body;\n};',
  'export const read = ({ body }, response) => response.json(body);',
  'export const read = (person, { body: sent }, response) => response.json(sent);',
  'export const read = (_request, { body }, next) => next(body);',
];

for (const code of UNPARSED_BODY_CODE) {
  test(`reports ${code.replaceAll('\n', ' ')}`, async () => {
    for (const path of BODY_PATHS) {
      assert.deepEqual(await reportedRules(code, path), [SYNTAX], path);
    }
  });
}

test('allows a request body given to parseBody', async () => {
  const code = 'export const read = (request) => parseBody(signUpRequestSchema, request.body);';
  for (const path of BODY_PATHS) {
    assert.deepEqual(await reportedRules(code, path), [], path);
  }
});

const REQUEST_READ_CODE = [
  'export const read = (request) => request.ip;',
  'export const read = (req) => req.ips;',
  "export const read = (_request) => _request['headers'];",
  'export const read = (request) => {\n  const { ip } = request;\n  return ip;\n};',
  'export const read = (request, ips) => {\n  ({ ips } = request);\n  return ips;\n};',
  'export const read = ({ headers }, response) => response.json(headers);',
  'export const read = (request) => request.header(name);',
  'export const read = (request) => request.rawHeaders;',
  'export const read = (request) => request.socket.remoteAddress;',
  "export const read = (req) => req['connection']['remoteAddress'];",
  'export const read = (request) => {\n  const { remoteAddress } = request.socket;\n  return remoteAddress;\n};',
  'export const read = (person, { headers }, response) => response.json(headers);',
];
const SERVER_PATHS = BODY_PATHS.filter((path) => path.startsWith('server/'));
const COOKIE_CODE = [
  "export const write = (response) => response.cookie('name', 'value');",
  "export const write = (res) => res['clearCookie']('name');",
  "export const write = (response) => response.status(201).cookie('name', 'value');",
  "export const write = (response) => response.status(201).type('text').clearCookie('name');",
  "export const write = (response) => response.status(201).type('text').vary('a').cookie('a', 'b');",
  "export const write = (res) => res.status(201).type('text').vary('a').links(b).cookie('a', 'b');",
  "export const write = (res) => res.a().b().c().d().e().cookie('name', 'value');",
  'export const write = (response) => {\n  const { cookie } = response;\n  return cookie;\n};',
  'export const write = (response, clearCookie) => {\n  ({ clearCookie } = response);\n  return clearCookie;\n};',
  "export const write = (response) => response.append('Set-Cookie', 'a=b');",
  "export const write = (response) => response.appendHeader('Set-Cookie', 'a=b');",
  "export const write = (res) => res.set('set-cookie', 'a=b');",
  "export const write = (res) => res['set']('set-cookie', 'a=b');",
  "export const write = (response) => response.status(201).setHeader('Set-Cookie', 'a=b');",
  "export const write = (response) => response.header('SET-COOKIE', 'a=b');",
  "export const write = (response) => response.set({ 'Set-Cookie': 'a=b' });",
  "export const write = (response) => response.writeHead(200, { 'Set-Cookie': 'a=b' });",
  "export const write = (request, { cookie }) => cookie('name', 'value');",
  "document.cookie = 'a=b';",
  "window.document['cookie'] = 'a=b';",
];

for (const [paths, rows] of [
  [SERVER_PATHS, REQUEST_READ_CODE],
  [BODY_PATHS.filter((path) => path !== SESSION_COOKIE_FILE), COOKIE_CODE],
]) {
  for (const code of rows) {
    test(`reports ${code.replaceAll('\n', ' ')}`, async () => {
      for (const path of paths) {
        assert.deepEqual(await reportedRules(code, path), [SYNTAX], path);
      }
    });
  }
}

test('the session code alone may set a cookie', async () => {
  for (const code of COOKIE_CODE) {
    assert.deepEqual(await reportedRules(code, SESSION_COOKIE_FILE), [], code);
  }
});

test('reads the types of a request and a response in TypeScript', async () => {
  for (const code of [
    'export const read = ({ body }: Request) => body;',
    'export const read = ({ ip }: Request) => ip;',
    "export const write = ({ clearCookie }: Response) => clearCookie('name');",
  ]) {
    assert.deepEqual(await reportedRules(code, FEATURE_FILE), [SYNTAX], code);
  }
});

test('allows code outside the server to read the headers of a request', async () => {
  const code = 'export const read = (request) => request.headers;';
  for (const path of BODY_PATHS.filter((path) => !path.startsWith('server/'))) {
    assert.deepEqual(await reportedRules(code, path), [], path);
  }
});

test('allows the rest of a request and a response', async () => {
  const code = [
    'export const read = (request) => request.get(header);',
    'export const answer = (response) => response.status(200).json(response.headers);',
    'export const jar = (store) => store.cookie;',
    'export const address = (visitor) => visitor.socket.remoteAddress;',
  ].join('\n');
  for (const path of BODY_PATHS) {
    assert.deepEqual(await reportedRules(code, path), [], path);
  }
});

const PASSING_READS = [
  'export const read = (response, { headers }) => response.json(headers);',
  "export const write = (response) => response.set('Cache-Control', 'no-store');",
  "export const write = (headers) => headers.append('Set-Cookie', 'a=b');",
  'export const seen = document.cookie;',
];
for (const code of PASSING_READS) {
  test(`allows ${code}`, async () => {
    assert.deepEqual(await reportedRules(code, FEATURE_FILE), []);
  });
}

test('reports an error thrown without its cause', async () => {
  const code = `export function send(go) {
  try {
    go();
  } catch (error) {
    throw new Error(String(error));
  }
}`;
  assert.deepEqual(await reportedRules(code, FEATURE_FILE), ['preserve-caught-error']);
});

test('allows the globals of Node that are declared, in a JavaScript file', async () => {
  const code = "console.log(Buffer.from('a'), process.env);";
  assert.deepEqual(await reportedRules(code, 'tooling/a.js'), []);
});

test('reports an undeclared name in a JavaScript file', async () => {
  assert.deepEqual(await reportedRules('export const seen = missing;', 'tooling/a.js'), [
    'no-undef',
  ]);
});

test('allows a date made from a given instant, and an argument named as unused', async () => {
  assert.deepEqual(await reportedRules('export const day = new Date(0);', FEATURE_FILE), []);
  assert.deepEqual(await reportedRules('export const a = (_b) => 1;', FEATURE_FILE), []);
});

test('allows a package whose name only begins like one that is kept behind an interface', async () => {
  for (const name of ['pg-other', '@electric-sql/pglite-other']) {
    assert.deepEqual(await reportedRules(`export { a } from '${name}';`, FEATURE_FILE), []);
  }
});

test('skips what is built, and code that is wrong on purpose, and nothing beside them', async () => {
  const root = join(import.meta.dirname, '..');
  const eslint = new ESLint({ cwd: root });
  const isSkipped = (path) => eslint.isPathIgnored(join(root, path));
  for (const path of [
    ...['client/dist/a.js', 'client/.expo/a.js', 'client/expo-env.d.ts', '.claude/a.js'],
    'tooling/fixtures/a.js',
  ]) {
    assert.equal(await isSkipped(path), true, path);
  }
  for (const path of ['eslint.config.js', 'tooling/a.js', 'server/src/fixtures/a.ts']) {
    assert.equal(await isSkipped(path), false, path);
  }
});
