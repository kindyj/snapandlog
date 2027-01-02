// The lint rules of every app. Standard-owned: an app never edits this file. What is particular to
// one app is in `eslint.app.json` beside it, which has two lists and can do nothing else:
//   "allow": a path to the names that one file may use, each of them a name in ALLOWABLE below;
//   "ban":   a package only the files that "allow" names it for may use, to the message for others.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const APP_LIST = 'eslint.app.json';
const EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'];

const PLACEHOLDER_NAMES = [
  'data',
  'info',
  'temp',
  'result',
  'utils',
  'manager',
  'process',
  'handle',
];

/**
 * What only an implementation behind an interface may touch: by global name, by module, by package
 * (its name and every path in it), by syntax. A `word` lets a file off all of it at once.
 */
const NETWORK = {
  message: 'Call the server through client/src/api/.',
  globals: ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'],
  modules: [
    'expo/fetch',
    'undici',
    ...bothSpellings('http', 'https', 'http2', 'net', 'tls', 'dgram'),
  ],
};
const CLOCK = {
  word: 'clock',
  message: 'Take the time from the Clock port.',
  globals: ['performance'],
  modules: bothSpellings('perf_hooks'),
  // `Date` itself is allowed, to make a date from a given instant.
  properties: [
    { object: 'Date', property: 'now' },
    ...onGlobalObjects('Date'),
    { object: 'process', property: 'uptime' },
  ],
  syntax: [
    "NewExpression[callee.name='Date'][arguments.length=0]",
    "CallExpression[callee.name='Date']",
    ":matches(ClassDeclaration, ClassExpression)[superClass.name='Date']",
    // With no argument it formats the current time.
    "CallExpression[arguments.length=0][callee.property.name=/^(format|formatToParts)$/][callee.object.callee.object.name='Intl'][callee.object.callee.property.name='DateTimeFormat']",
  ],
};
const CONSOLE = {
  word: 'console',
  message: 'The client writes nothing to the console.',
  globals: ['console'],
  modules: bothSpellings('console'),
};
const DATABASE = {
  message: 'Take the Database port instead.',
  modules: ['node:sqlite'],
  // The driver, and the database inside this process.
  packages: ['pg', '@electric-sql/pglite'],
};
const ERROR_WITHOUT_CAUSE = 'error-without-cause';
/** What an app may let one of its files use. Setting a cookie is not among them. */
const ALLOWABLE = [
  ...[CLOCK.word, CONSOLE.word, ERROR_WITHOUT_CAUSE],
  ...[...NETWORK.globals, ...NETWORK.modules],
  ...[...DATABASE.modules, ...DATABASE.packages],
];

/** What is kept out of each folder. The last that holds a file is the one that counts for it. */
const FOLDERS = [
  { folder: '', kinds: [NETWORK, CLOCK, DATABASE], in_server: true },
  // Outside the server a request's headers are no visitor's.
  { folder: 'shared/', kinds: [NETWORK, CLOCK, DATABASE] },
  { folder: 'tooling/', kinds: [NETWORK, CLOCK, DATABASE] },
  { folder: 'client/src/', kinds: [NETWORK, CLOCK, DATABASE, CONSOLE] },
  { folder: 'client/src/api/', kinds: [CLOCK, DATABASE, CONSOLE] },
];

/** The one file that may set a cookie. */
const SESSION_COOKIE_FILE = 'server/src/auth/session-cookie.ts';

/** The standard's own files that do such work, each with the names it uses. */
const STANDARD_FILES = {
  'server/src/ports/postgres/column-types.ts': ['pg'],
  'server/src/ports/postgres/migrate.ts': ['pg'],
  'server/src/ports/postgres/postgres-database.ts': ['pg'],
  'server/src/ports/postgres/sign-in.ts': ['fetch'],
  'server/src/testing/postgres-stub.ts': ['node:net', 'node:tls'],
  'server/src/testing/test-database.ts': ['pg', '@electric-sql/pglite'],
  [SESSION_COOKIE_FILE]: [],
};

const UNTRACEABLE_IMPORTS = [
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: 'Write the path as a plain string, so that the import rules can read it.',
  },
  {
    selector: 'Identifier[name=/^(createRequire|getBuiltinModule)$/]',
    message: 'Use import, so that the import rules can read the path.',
  },
  ...[
    'MemberExpression[property.value=/^(createRequire|getBuiltinModule)$/]',
    "MemberExpression[object.name='module']:matches([property.name='require'], [property.value='require'])",
  ].map((selector) => ({
    selector,
    message: 'Use import, so that the import rules can read the path.',
  })),
];

// A non-null mark or a cast hides a global object's name from the rules on what is taken from it.
const WRAPPER =
  ':matches(TSNonNullExpression, TSAsExpression, TSSatisfiesExpression, TSTypeAssertion)';
const GLOBAL_NAMES = '/^(globalThis|window|self|global)$/';
// What is cast, through up to two casts around it. A global passed to a call inside one is not it.
const OF_GLOBAL = `:matches(${[
  'expression',
  'expression.expression',
  'expression.expression.expression',
]
  .map((path) => `[${path}.name=${GLOBAL_NAMES}]`)
  .join(', ')})`;
// Setting a flag named in capitals, and listening for events, take nothing that a rule reads.
const NOT_A_READ =
  ":not(AssignmentExpression > MemberExpression.left[property.name=/^[A-Z0-9_]+$/]):not([property.name='addEventListener'])";
const WRAPPED_GLOBALS = [
  `MemberExpression${NOT_A_READ} > ${WRAPPER}.object${OF_GLOBAL}`,
  `VariableDeclarator[id.type='ObjectPattern'] > ${WRAPPER}.init${OF_GLOBAL}`,
  `AssignmentExpression[left.type='ObjectPattern'] > ${WRAPPER}.right${OF_GLOBAL}`,
].map((selector) => ({
  selector,
  message: 'Name a global object bare, so that the rules can read what is taken from it.',
}));

// Express types `request.body` as `any`, so nothing else makes a route check what was sent.
const REQUEST = '/^_?req(uest)?$/';
const BODY = "'body'";
const UNPARSED_BODY = [
  `:not(CallExpression[callee.name='parseBody']) > MemberExpression[object.name=${REQUEST}]:matches([property.name=${BODY}], [property.value=${BODY}])`,
  ...takenFrom(REQUEST, BODY),
  ...takenFromParameters(BODY),
].map((selector) => ({ selector, message: 'Read the body with parseBody(schema, request.body).' }));

// Express's types declare these, so nothing else keeps a route from reading the visitor's address
// and headers itself.
const ADDRESS_OR_HEADERS = '/^(ip|ips|header|headers|rawHeaders)$/';
const SOCKET = '/^(socket|connection)$/';
const SOCKET_ADDRESS = "'remoteAddress'";
const RESPONSE_PARAMETER = 'Identifier.params[name=/^_?res(ponse)?$/]';
const DIRECT_REQUEST_READS = [
  `MemberExpression[object.name=${REQUEST}]:matches([property.name=${ADDRESS_OR_HEADERS}], [property.value=${ADDRESS_OR_HEADERS}])`,
  ...takenFrom(REQUEST, ADDRESS_OR_HEADERS),
  // A parameter that follows the response is not the request.
  ...takenFromParameters(ADDRESS_OR_HEADERS, `:not(${RESPONSE_PARAMETER} ~ ObjectPattern)`),
  `MemberExpression[object.object.name=${REQUEST}]:matches([object.property.name=${SOCKET}], [object.property.value=${SOCKET}]):matches([property.name=${SOCKET_ADDRESS}], [property.value=${SOCKET_ADDRESS}])`,
  `VariableDeclarator[init.object.name=${REQUEST}][init.property.name=${SOCKET}] > ObjectPattern > Property[key.name=${SOCKET_ADDRESS}]`,
].map((selector) => ({
  selector,
  message: 'Read a header with request.get(name). The address here is the proxy, not the visitor.',
}));

// The website's session is carried in a cookie, and the session code alone sets it.
const RESPONSE = '/^_?res(ponse)?$/';
const COOKIE = '/^(cookie|clearCookie)$/';
// The response itself, or what a chain such as `response.status(201)` hands back, up to five calls.
const ON_RESPONSE = `:matches(${[0, 1, 2, 3, 4, 5]
  .map((calls) => `[object.${'callee.object.'.repeat(calls)}name=${RESPONSE}]`)
  .join(', ')})`;
const SET_COOKIE = '/^set-cookie$/i';
const WRITER = '/^(append|appendHeader|set|setHeader|header|writeHead)$/';
const HEADER_WRITER = `MemberExpression.callee${ON_RESPONSE}:matches([property.name=${WRITER}], [property.value=${WRITER}])`;
const COOKIES = [
  `MemberExpression${ON_RESPONSE}:matches([property.name=${COOKIE}], [property.value=${COOKIE}])`,
  ...takenFrom(RESPONSE, COOKIE),
  `CallExpression[arguments.0.value=${SET_COOKIE}] > ${HEADER_WRITER}`,
  `CallExpression:has(ObjectExpression > Property[key.value=${SET_COOKIE}]) > ${HEADER_WRITER}`,
  `:function:has(> Identifier.params[name=${REQUEST}]) > ObjectPattern.params > Property[key.name=${COOKIE}]`,
  `ObjectPattern[typeAnnotation.typeAnnotation.typeName.name='Response'] > Property[key.name=${COOKIE}]`,
  "AssignmentExpression > MemberExpression.left:matches([object.name='document'], [object.property.name='document']):matches([property.name='cookie'], [property.value='cookie'])",
].map((selector) => ({ selector, message: `Only ${SESSION_COOKIE_FILE} sets a cookie.` }));

/** Destructuring a key out of a variable of the given name. */
function takenFrom(object, key) {
  return [
    `VariableDeclarator[init.name=${object}] > ObjectPattern > Property[key.name=${key}]`,
    `AssignmentExpression[right.name=${object}] > ObjectPattern > Property[key.name=${key}]`,
  ];
}

/** Destructuring a key out of the request in a function's parameters. */
function takenFromParameters(key, position = '') {
  return [
    // A handler's request comes with a response or `next`.
    `:function:has(> Identifier.params[name=/^_?(res|response|next)$/]) > ObjectPattern.params${position} > Property[key.name=${key}]`,
    `ObjectPattern[typeAnnotation.typeAnnotation.typeName.name='Request'] > Property[key.name=${key}]`,
  ];
}

function bothSpellings(...names) {
  return names.flatMap((name) => [name, `node:${name}`]);
}

/** What is left of a kind of I/O for a file that may use the given names. */
function without(kind, names) {
  if (names.includes(kind.word)) return {};
  const left = { ...kind };
  for (const list of ['globals', 'modules', 'packages']) {
    left[list] = (kind[list] ?? []).filter((name) => !names.includes(name));
  }
  return left;
}

/** A package's name and every path in it, as the text of a regular expression. */
function anyPathIn(name) {
  return `^${name.replaceAll('.', '\\.')}(?:/|$)`;
}

function onGlobalObjects(property) {
  return ['globalThis', 'window', 'self', 'global'].map((object) => ({ object, property }));
}

/** The rules that keep the given kinds of I/O, and the given syntax, out of a file. */
function forbid(kinds, banned_syntax) {
  const list = (entries) =>
    kinds.flatMap((kind) => entries(kind).map((entry) => ({ ...entry, message: kind.message })));

  return {
    'no-restricted-globals': [
      'error',
      ...list(({ globals = [] }) => globals.map((name) => ({ name }))),
    ],
    'no-restricted-properties': [
      'error',
      ...list(({ globals = [], properties = [] }) => [
        ...globals.flatMap(onGlobalObjects),
        ...properties,
      ]),
    ],
    // A type is erased, so importing one reaches nothing.
    '@typescript-eslint/no-restricted-imports': [
      'error',
      {
        paths: list(({ modules = [] }) =>
          modules.map((name) => ({ name, allowTypeImports: true })),
        ),
        patterns: list(({ packages = [] }) =>
          packages.map((name) => ({ regex: anyPathIn(name), allowTypeImports: true })),
        ),
      },
    ],
    'no-restricted-syntax': [
      'error',
      ...UNTRACEABLE_IMPORTS,
      ...WRAPPED_GLOBALS,
      ...UNPARSED_BODY,
      ...banned_syntax,
      ...list(({ modules = [], packages = [], syntax = [] }) => [
        ...modules.map((name) => ({ selector: `ImportExpression[source.value='${name}']` })),
        ...packages.map((name) => ({
          selector: `ImportExpression[source.value=/${anyPathIn(name).replaceAll('/', '\\/')}/]`,
        })),
        ...syntax.map((selector) => ({ selector })),
      ]),
    ],
  };
}

/** The rules for the files of one folder, or for one file in it that may use the given names. */
function rulesIn({ kinds, in_server }, bans, path, names = []) {
  return forbid(
    [...kinds, ...bans].map((kind) => without(kind, names)),
    [...(in_server ? DIRECT_REQUEST_READS : []), ...(path === SESSION_COOKIE_FILE ? [] : COOKIES)],
  );
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The app's list in `folder`, as it is written. */
export function readAppList(folder) {
  const file = join(folder, APP_LIST);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (cause) {
    const needs = 'Every app keeps one beside eslint.config.js, if only { "allow": {}, "ban": {} }';
    throw new Error(`${file} could not be read: ${cause.message}. ${needs}.`, { cause });
  }
}

// One file by its own path: a pattern would let off files that nobody named.
const FILE_PATH = new RegExp(
  `^(?:[\\w@+-][\\w@+.-]*/)*[\\w@+-][\\w@+.-]*\\.(?:${EXTENSIONS.join('|')})$`,
);
const PACKAGE_NAME = /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/;

/** What is wrong with an app's list, one sentence each. */
function problemsIn(app_list) {
  if (!isObject(app_list) || Object.keys(app_list).sort().join() !== 'allow,ban') {
    return ['it needs the two lists "allow" and "ban", and nothing else.'];
  }
  const { allow, ban } = app_list;
  if (!isObject(allow) || !isObject(ban)) return ['"allow" and "ban" are each an object.'];
  const known = [...ALLOWABLE, ...Object.keys(ban)];
  return [
    ...Object.entries(ban).flatMap(([name, message]) => [
      !PACKAGE_NAME.test(name) && `"ban" names ${name}, which is not a package.`,
      ALLOWABLE.includes(name) && `"ban" names ${name}, which the standard has.`,
      !(typeof message === 'string' && message.trim()) && `"ban" gives no message for ${name}.`,
    ]),
    ...Object.entries(allow).flatMap(([path, names]) => [
      !FILE_PATH.test(path) && `"allow" names ${path}, which is not the path of one code file.`,
      Object.hasOwn(STANDARD_FILES, path) && `"allow" names ${path}, which the standard has.`,
      !(Array.isArray(names) && names.length) && `"allow" gives no list of names for ${path}.`,
      ...[names]
        .flat()
        .filter((name) => !known.includes(name))
        .map((name) => `"allow" gives ${path} the name ${name}. Known: ${known.join(', ')}.`),
    ]),
  ].filter(Boolean);
}

/** The whole config, for an app with the given list. */
export function configFor(app_list) {
  const problems = problemsIn(app_list);
  if (problems.length > 0) throw new Error(`${APP_LIST}: ${problems.join('\n')}`);

  const bans = Object.entries(app_list.ban).map(([name, message]) => ({
    message,
    packages: [name],
  }));
  const files = Object.entries({ ...app_list.allow, ...STANDARD_FILES });

  return defineConfig(
    globalIgnores(['**/dist/', '**/.expo/', '**/expo-env.d.ts', '.claude/', 'tooling/fixtures/']),
    js.configs.recommended,
    // After the line above: it turns off the core rules that the type checker covers in TypeScript.
    tseslint.configs.recommended,
    {
      // Named in full: eslint skips a file whose extension no entry names, without saying so.
      files: [`**/*.{${EXTENSIONS.join()}}`],
      // An eslint-disable comment has no effect, and is itself reported.
      linterOptions: { noInlineConfig: true },
      // For JavaScript, where no type checker says what exists: `no-undef` reports what is not here.
      // `process` also so that reading process.env is not taken for a variable of that name.
      languageOptions: {
        globals: {
          Buffer: 'readonly',
          console: 'readonly',
          fetch: 'readonly',
          ['process']: 'readonly',
        },
      },
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/ban-ts-comment': [
          'error',
          { 'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true },
        ],
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
        'id-denylist': ['error', ...PLACEHOLDER_NAMES],
        'max-lines': ['error', { max: 400 }],
      },
    },
    ...FOLDERS.map((folder) => ({
      files: [`${folder.folder}**/*.{${EXTENSIONS.join()}}`],
      rules: rulesIn(folder, bans),
    })),
    ...files.map(([path, names]) => ({
      files: [path],
      rules: {
        ...rulesIn(
          FOLDERS.findLast(({ folder }) => path.startsWith(folder)),
          bans,
          path,
          names,
        ),
        ...(names.includes(ERROR_WITHOUT_CAUSE) && { 'preserve-caught-error': 'off' }),
      },
    })),
  );
}

export default configFor(readAppList(import.meta.dirname));
