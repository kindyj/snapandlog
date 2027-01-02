/**
 * The codes whose messages hold only PostgreSQL's own words and names of the schema or the login: a
 * broken constraint, a missing right, a thing that exists already, a lock, a limit, a shutdown.
 * https://www.postgresql.org/docs/17/errcodes-appendix.html
 */
const CODES_WITHOUT_VALUES = new Set(
  [
    ['08P01', '23001', '23502', '23503', '23505', '23514', '23P01', '25001', '25006', '25P02'],
    ['25P03', '28000', '28P01', '40001', '40P01', '42501', '42701', '42723', '42P06', '42P07'],
    ['53100', '53200', '53300', '55P03', '57014', '57P01', '57P02', '57P03', '57P05'],
  ].flat(),
);
/** Messages with nothing filled in, of codes that have others which do quote a value. */
const FIXED_MESSAGES = new Set([
  'cannot insert multiple commands into a prepared statement',
  'EXECUTE of transaction commands is not implemented',
  'EXECUTE of SELECT ... INTO is not implemented',
  'cannot alter type of a column used by a view or rule',
]);
const BETWEEN_NAMES = /" (?:of|for|in|on) (?:relation|table|type|view|sequence) "/;
const WORD = /[\p{L}\p{N}_]+/gu;
const FIELDS = ['schema', 'table', 'column', 'dataType', 'constraint'] as const;

/**
 * An error PostgreSQL answered with, holding nothing a row held. `code` is its SQLSTATE, and says
 * what went wrong: 23505 is a duplicate key. `constraint` and its like name the part of the schema.
 *
 * PostgreSQL quotes values in `detail`, `where`, `internalQuery` and `hint`, so those are left out.
 * It can quote one in the message too, as for text that is no number or no search query. So the
 * message is kept only for the codes and messages above, and for a fault PostgreSQL places in the
 * statement, when all that the message quotes stands in the statement's own text.
 *
 * Two cases are left. Do neither with what a person entered:
 * - a value written into the SQL text instead of being given as `$1`;
 * - a function in the schema that raises its own message under one of the codes above, or that uses a
 *   value as the name of a thing it makes.
 */
export class PostgresError extends Error {
  override readonly name = 'PostgresError';
  readonly code: string;
  readonly schema?: string;
  readonly table?: string;
  readonly column?: string;
  readonly dataType?: string;
  readonly constraint?: string;

  constructor(code: string, answer: Error, statement: string) {
    const is_kept =
      CODES_WITHOUT_VALUES.has(code) ||
      FIXED_MESSAGES.has(answer.message) ||
      isAboutText(code, answer, statement);
    super(is_kept ? answer.message : `PostgreSQL error ${code}. Its message may quote a value.`);
    this.code = code;
    for (const field of FIELDS) {
      const name: unknown = Reflect.get(answer, field);
      if (typeof name === 'string') this[field] = name;
    }
  }
}

/**
 * Whether the message is about the statement as it was written. A place in the text does not prove
 * that alone: a value read as the name of a type has one too, in the value.
 */
function isAboutText(code: string, answer: Error, statement: string): boolean {
  if (!code.startsWith('42')) return false;
  const text = withoutQuoting(statement);
  const inner_statement: unknown = Reflect.get(answer, 'internalQuery');
  if (typeof inner_statement === 'string') {
    // A migration is one, written in the text. One that a function put together is not.
    if (!text.includes(withoutQuoting(inner_statement))) return false;
  } else if (typeof Reflect.get(answer, 'position') !== 'string') {
    return false;
  }
  // After a colon PostgreSQL repeats what it read with no quotes around it.
  if (answer.message.includes(':')) return false;
  const quoted = /"(.*)"/s.exec(answer.message)?.[1] ?? '';
  return quoted.split(BETWEEN_NAMES).every((name) => holdsWhole(text, withoutQuoting(name)));
}

/** Whole words only, so that a short value is not taken for a part of a longer word. */
function holdsWhole(text: string, name: string): boolean {
  const words = new Set(text.match(WORD));
  return text.includes(name) && (name.match(WORD) ?? []).every((word) => words.has(word));
}

/** A statement inside a text of another has its quotes doubled, and names lose their capitals. */
function withoutQuoting(sql: string): string {
  return sql.replaceAll(/['\\]/g, '').toLowerCase();
}

/**
 * What may leave the layer in place of an error of the driver. PostgreSQL's answers have a severity,
 * which tells them from the errors of a connection, and those hold no row.
 */
export function withoutValues(error: unknown, statement = ''): unknown {
  if (!(error instanceof Error) || !('severity' in error) || !('code' in error)) return error;
  return typeof error.code === 'string' ? new PostgresError(error.code, error, statement) : error;
}
