// Proves that each file let off a lint rule is let off only the names listed for it: the standard's
// own files, this app's in `eslint.app.json`, and those of a made-up app.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { configFor, readAppList } from '../eslint.config.js';
import { linter } from './lint-snippets.js';

const byImport = (name) => [
  `export { a } from '${name}';`,
  `export const loaded = import('${name}');`,
];
const byGlobal = (name) => [
  `export const seen = ${name};`,
  `export const seen = globalThis.${name};`,
];
const everyPathIn = (name) => [...byImport(name), ...byImport(`${name}/lib/a.js`)];

const NETWORK = {
  ...Object.fromEntries(
    ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map((name) => [name, byGlobal(name)]),
  ),
  ...Object.fromEntries(
    [
      ...['expo/fetch', 'undici', 'http', 'https', 'http2', 'net', 'tls', 'dgram'],
      ...['node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram'],
    ].map((name) => [name, byImport(name)]),
  ),
};
/** Each name a file can be let off for, with the code it then may hold. */
const CODE = {
  ...NETWORK,
  'node:sqlite': byImport('node:sqlite'),
  pg: everyPathIn('pg'),
  '@electric-sql/pglite': everyPathIn('@electric-sql/pglite'),
  clock: [
    'export const now = Date.now();',
    'export const now = new Date();',
    ...[...byGlobal('performance'), ...byImport('node:perf_hooks')],
  ],
  console: [...byGlobal('console'), ...byImport('node:console')],
  'error-without-cause': [
    'export function send(go) {\n  try {\n    go();\n  } catch (error) {\n    throw new Error(String(error));\n  }\n}',
  ],
};

/** The names that are open to every file of a folder. */
function openTo(path) {
  if (!path.startsWith('client/src/')) return ['console'];
  return path.startsWith('client/src/api/') ? Object.keys(NETWORK) : [];
}

async function assertAllowsOnly(reportedRules, path, names, code_by_name = CODE) {
  for (const [name, snippets] of Object.entries(code_by_name)) {
    const is_allowed = names.includes(name) || openTo(path).includes(name);
    for (const code of snippets) {
      const reported = await reportedRules(code, path);
      assert.equal(reported.length === 0, is_allowed, `${path}: ${code}`);
    }
  }
}

const reportedHere = linter();
const app_list = readAppList(join(import.meta.dirname, '..'));
const codeWithBans = (bans) => ({
  ...CODE,
  ...Object.fromEntries(Object.keys(bans).map((name) => [name, everyPathIn(name)])),
});

const STANDARD_FILES = {
  'server/src/ports/postgres/column-types.ts': ['pg'],
  'server/src/ports/postgres/migrate.ts': ['pg'],
  'server/src/ports/postgres/postgres-database.ts': ['pg'],
  'server/src/ports/postgres/sign-in.ts': ['fetch'],
  'server/src/testing/postgres-stub.ts': ['node:net', 'node:tls'],
  'server/src/testing/test-database.ts': ['pg', '@electric-sql/pglite'],
  // Neighbours of those files and other places, which are let off nothing.
  'server/src/auth/session-cookie.ts': [],
  'server/src/ports/postgres/start-database.ts': [],
  'server/src/ports/postgres/sign-in.test.ts': [],
  'server/src/testing/self-signed-certificate.ts': [],
  'server/src/jars/routes.ts': [],
  'client/src/jars/jars-screen.tsx': [],
  'client/src/api/jars.ts': [],
  'shared/src/jars.ts': [],
  'tooling/check-standard.js': [],
};
for (const [path, names] of Object.entries({ ...STANDARD_FILES, ...app_list.allow })) {
  test(`${path} may use ${names.join(', ') || 'nothing more than its folder'}`, async () => {
    await assertAllowsOnly(reportedHere, path, names, codeWithBans(app_list.ban));
  });
}

const MADE_UP = {
  allow: {
    'server/src/ports/jar-mail.ts': ['fetch', 'error-without-cause'],
    'server/src/ports/jar-clock.ts': ['clock'],
    'server/src/ports/jar-store.ts': ['node:sqlite'],
    'client/src/testing/console-calls.ts': ['console'],
    'client/src/jars/jar-files.ts': ['jar-files'],
    'client/src/api/jar-upload.ts': ['@jars/scans.js'],
  },
  ban: { 'jar-files': 'Only jar-files.ts reaches them.', '@jars/scans.js': 'Ask jar-upload.ts.' },
};
test('an app lets its own files off, and bans packages of its own', async () => {
  const reportedRules = linter(configFor(MADE_UP));
  const code = codeWithBans(MADE_UP.ban);
  for (const [path, names] of Object.entries({
    ...MADE_UP.allow,
    'client/src/jars/jars-screen.tsx': [],
    'client/src/api/jars.ts': [],
    'server/src/jars/routes.ts': [],
  })) {
    await assertAllowsOnly(reportedRules, path, names, code);
  }
  const other = "export { a } from '@jars/scans-js';";
  assert.deepEqual(await reportedRules(other, 'client/src/jars/jars-screen.tsx'), []);
});

test('a file let off keeps every other rule of its folder', async () => {
  const reportedRules = linter(configFor(MADE_UP));
  const everywhere = [
    'export const x: any = 1;',
    "export const write = (response) => response.cookie('name', 'value');",
    'export const read = (request) => request.body;',
  ];
  const in_server = [...everywhere, 'export const read = (request) => request.ip;'];
  for (const path of Object.keys(MADE_UP.allow)) {
    for (const code of path.startsWith('server/') ? in_server : everywhere) {
      assert.equal((await reportedRules(code, path)).length, 1, `${path}: ${code}`);
    }
  }
});

const ROUTES = 'server/src/jars/routes.ts';
for (const [what, wrong, words] of [
  ['a list that is not an object', [], /two lists/],
  ['a list with one of the two missing', { allow: {} }, /two lists/],
  ['a third list', { allow: {}, ban: {}, rules: {} }, /two lists/],
  ['an allowance with no paths', { allow: [], ban: {} }, /each an object/],
  ['a name the config does not know', { allow: { [ROUTES]: ['max-lines'] }, ban: {} }, /max-lines/],
  ['a file let off setting a cookie', { allow: { [ROUTES]: ['cookie'] }, ban: {} }, /cookie/],
  ['a file with no names', { allow: { [ROUTES]: [] }, ban: {} }, /no list of names/],
  ['a name outside a list', { allow: { [ROUTES]: 'clock' }, ban: {} }, /no list of names/],
  ['a ban with no message', { allow: {}, ban: { 'jar-files': ' ' } }, /no message/],
  ['a ban that is not a package', { allow: {}, ban: { '.*': 'No.' } }, /not a package/],
  ['a ban the standard has', { allow: {}, ban: { pg: 'No.' } }, /pg, which the standard has/],
  ...[
    ...['server/src/**', 'server/src/*.ts', 'server/src', 'server/**/*.ts', '**', '!a.ts'],
    ...['server/src/{a,b}.ts', 'server/src/[ab].ts', 'server/src/@(a|b).ts', 'server/src/?.ts'],
    ...['/server/a.ts', './server/a.ts', 'server/../a.ts', 'server\\a.ts', 'server/a.ts\n', ''],
  ].map((path) => [
    `the path ${JSON.stringify(path)}`,
    { allow: { [path]: ['clock'] }, ban: {} },
    /not the path of one code file/,
  ]),
  ...['server/src/ports/postgres/migrate.ts', 'server/src/auth/session-cookie.ts'].map((path) => [
    `the standard's ${path}`,
    { allow: { [path]: ['clock'] }, ban: {} },
    /which the standard has/,
  ]),
]) {
  test(`refuses ${what}`, () => {
    assert.throws(() => configFor(wrong), words);
  });
}

test('says what is missing when an app has no list, or one that cannot be read', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lint-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.throws(
    () => readAppList(folder),
    /eslint\.app\.json could not be read.*Every app keeps one/,
  );
  writeFileSync(join(folder, 'eslint.app.json'), '{ "allow": ');
  assert.throws(() => readAppList(folder), /eslint\.app\.json could not be read/);
});
