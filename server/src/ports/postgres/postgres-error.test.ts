import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { openTestDatabase } from '../../testing/test-database.ts';
import type { Transaction } from './database.ts';
import { migrate } from './migrate.ts';
import { PostgresError } from './postgres-error.ts';

const EMAIL = 'person@example.com';
const NOTE = 'a-private-note';
const PEOPLE = `
  CREATE TABLE people (
    email TEXT CONSTRAINT one_each UNIQUE,
    note TEXT NOT NULL,
    credits BIGINT CONSTRAINT not_in_debt CHECK (credits >= 0),
    partner TEXT CONSTRAINT known_partner REFERENCES people (email) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'refused %', NEW.note USING HINT = NEW.note; END $$;
  CREATE TRIGGER no_refusals BEFORE INSERT ON people
    FOR EACH ROW WHEN (NEW.credits = 13) EXECUTE FUNCTION refuse();
  CREATE FUNCTION misspell() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN EXECUTE format('SELLECT %L', NEW.note); END $$;
  CREATE TRIGGER misspelled BEFORE INSERT ON people
    FOR EACH ROW WHEN (NEW.credits = 14) EXECUTE FUNCTION misspell();
  CREATE FUNCTION call_note() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN EXECUTE format('SELECT %I()', NEW.note); END $$;
  CREATE TRIGGER called BEFORE INSERT ON people
    FOR EACH ROW WHEN (NEW.credits = 15) EXECUTE FUNCTION call_note();`;
const ADD = 'INSERT INTO people (email, note, credits, partner) VALUES ($1, $2, $3, $4)';

async function databaseWithPerson(t: TestContext) {
  const database = await openTestDatabase({ migrations: [PEOPLE] });
  t.after(database.close);
  await database.run(ADD, EMAIL, NOTE, 1, null);
  return database;
}

/** Every text in an error: each property, hidden or not, its stack and all its causes included. */
function textsIn(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value !== 'object' || value === null) return [String(value)];
  if (seen.has(value)) return [];
  seen.add(value);
  return Reflect.ownKeys(value).flatMap((key) => [
    String(key),
    ...textsIn(Reflect.get(value, key), seen),
  ]);
}

/** Awaits the refusal, and checks that nothing in it quotes a value. */
async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  const error: unknown = await work.then(
    () => assert.fail('It was not refused.'),
    (thrown: unknown) => thrown,
  );
  for (const text of textsIn(error)) {
    for (const value of [EMAIL, NOTE, '-987654']) {
      assert.ok(!text.includes(value), `the error quotes a value: ${text}`);
    }
  }
  return error;
}

/** Texts that fail for the reason meant, where the usual one would fail for another. */
const UNREADABLE: Record<string, string> = {
  'a search document': `'${NOTE}`,
  'the name of a table': `"${NOTE}"`,
  'the name of a type': `text "${NOTE}"`,
};

const REFUSALS: { name: string; act: (on: Transaction) => Promise<unknown>; fields: object }[] = [
  {
    name: 'a duplicate key',
    act: (on) => on.run(ADD, EMAIL, NOTE, 1, null),
    fields: { code: '23505', table: 'people', constraint: 'one_each', message: /one_each/ },
  },
  {
    name: 'a failed CHECK',
    act: (on) => on.run(ADD, 'other@example.com', NOTE, -987654, null),
    fields: { code: '23514', table: 'people', constraint: 'not_in_debt', message: /not_in_debt/ },
  },
  {
    name: 'a missing value',
    act: (on) => on.run('INSERT INTO people (email) VALUES ($1)', NOTE),
    fields: { code: '23502', table: 'people', column: 'note' },
  },
  {
    name: 'a text that is no number',
    act: (on) => on.run('UPDATE people SET credits = $1', NOTE),
    fields: { code: '22P02', message: 'PostgreSQL error 22P02. Its message may quote a value.' },
  },
  {
    name: 'a stored text that is no number, read through exec',
    act: (on) => on.exec('UPDATE people SET credits = note::BIGINT'),
    fields: { code: '22P02' },
  },
  {
    name: 'a text that is no JSON',
    act: (on) => on.run(`UPDATE people SET note = ('"' || $1::TEXT || '" more')::JSON::TEXT`, NOTE),
    fields: { code: '22P02' },
  },
  {
    name: "an error the schema's own function raises",
    act: (on) => on.run(ADD, 'other@example.com', NOTE, 13, null),
    fields: { code: 'P0001' },
  },
  {
    name: 'a value used as a name by a function of the schema',
    act: (on) => on.run(ADD, 'other@example.com', NOTE, 15, null),
    fields: { code: '42883', message: 'PostgreSQL error 42883. Its message may quote a value.' },
  },
  {
    name: "a statement the schema's own function gets wrong",
    act: (on) => on.run(ADD, 'other@example.com', NOTE, 14, null),
    fields: { code: '42601', message: 'PostgreSQL error 42601. Its message may quote a value.' },
  },
  ...[
    ['a search query', "to_tsquery('english', $1) IS NULL", '42601'],
    ['a search document', '$1::TSVECTOR IS NULL', '42601'],
    ['a path into JSON', '$1::JSONPATH IS NULL', '42601'],
    ['the name of a table', '$1::REGCLASS IS NULL', '42P01'],
    ['the name of a type', '$1::REGTYPE IS NULL', '42601'],
    ['the name of a setting', "set_config($1, '', TRUE) IS NULL", '42602'],
    ['the name of a database', "has_database_privilege($1, 'connect')", '3D000'],
  ].map(([what, condition, code]) => ({
    name: `a value that cannot be read as ${what}`,
    act: (on: Transaction) =>
      on.run(
        `UPDATE people SET credits = 2 WHERE ${condition}`,
        UNREADABLE[what ?? ''] ?? `${NOTE} (${EMAIL}`,
      ),
    fields: { code, message: `PostgreSQL error ${code}. Its message may quote a value.` },
  })),
  {
    name: 'a stored text that is no search query',
    act: (on) =>
      on.run(
        "UPDATE people SET credits = 2 WHERE to_tsquery('english', note || ' (' || email) IS NULL",
      ),
    fields: { code: '42601', message: 'PostgreSQL error 42601. Its message may quote a value.' },
  },
];

for (const { name, act, fields } of REFUSALS) {
  test(`${name} is told by its code and quotes no value`, async (t) => {
    const database = await databaseWithPerson(t);
    const alone = await refusalOf(act(database));
    assert.ok(alone instanceof PostgresError);
    // Inside a transaction the work itself can catch and log the error, before the layer sees it.
    let caught: Promise<unknown> = Promise.resolve();
    const passed_on = await refusalOf(
      database.transaction((transaction) => (caught = act(transaction))),
    );
    for (const error of [alone, passed_on, await refusalOf(caught)]) {
      await assert.rejects(Promise.reject(error), fields);
    }
  });
}

test('a read quotes no value either', async (t) => {
  const database = await databaseWithPerson(t);
  for (const read of [database.get, database.all]) {
    const error = await refusalOf(read('SELECT note::BIGINT FROM people'));
    assert.ok(error instanceof PostgresError && error.code === '22P02');
  }
});

test('a rule that is checked at the commit quotes no value', async (t) => {
  const database = await databaseWithPerson(t);
  const error = await refusalOf(database.run(ADD, 'other@example.com', NOTE, 1, NOTE));
  assert.ok(error instanceof PostgresError);
  assert.deepEqual([error.code, error.constraint], ['23503', 'known_partner']);
});

test('the cause of a failed migration quotes no value', async (t) => {
  const database = await databaseWithPerson(t);
  const migrations = [
    ['23505', `INSERT INTO people (email, note) VALUES ('${EMAIL}', 'another')`],
    ['23514', 'ALTER TABLE people ADD CHECK (credits > 1)'],
    ['22P02', 'ALTER TABLE people ALTER COLUMN note TYPE BIGINT USING note::BIGINT'],
    ['42601', "ALTER TABLE people ALTER note TYPE TSQUERY USING to_tsquery(note || ' (' || email)"],
  ];
  for (const [code, sql = ''] of migrations) {
    const error = await refusalOf(migrate(database, [PEOPLE, sql]));
    assert.ok(error instanceof Error && error.cause instanceof PostgresError);
    assert.equal(error.message, 'Migration 2 failed.');
    assert.equal(error.cause.code, code);
  }
});

test('a name read as a type gives a place in the value, which is not a place in the text', async (t) => {
  const database = await databaseWithPerson(t);
  for (const value of [`${NOTE}.b.c.d`, `text "${NOTE}"`, `text ${NOTE}`, `"${NOTE}" "x"`]) {
    const error = await refusalOf(database.get('SELECT $1::REGTYPE AS type', value));
    assert.ok(error instanceof PostgresError);
    assert.match(error.message, /Its message may quote a value/);
  }
});

test('a fault in the statement itself keeps its message, in a migration too', async (t) => {
  const database = await databaseWithPerson(t);
  const faults = [
    ['SELECTT 1', /syntax error at or near "SELECTT"/],
    ['SELECT nothing FROM people', /column "nothing" does not exist/],
    ['SELECT * FROM Nowhere', /relation "nowhere" does not exist/],
    ["SELECT 'it''s' FROM people WHERE", /syntax error at end of input|syntax error at or near/],
  ] as const;
  for (const [sql, message] of faults) {
    await assert.rejects(database.get(sql), { name: 'PostgresError', message });
    await assert.rejects(migrate(database, [PEOPLE, sql]), (error) => {
      assert.ok(error instanceof Error && error.cause instanceof PostgresError);
      assert.match(error.cause.message, message);
      return true;
    });
  }
});

test('what follows a colon is left out, since PostgreSQL puts no quotes around it', async (t) => {
  const database = await databaseWithPerson(t);
  await assert.rejects(database.get('SELECT note + 1 FROM people'), {
    code: '42883',
    message: 'PostgreSQL error 42883. Its message may quote a value.',
  });
});
