import pg from 'pg';

const { BIGINT, DATE, TIMESTAMP } = { BIGINT: 20, DATE: 1082, TIMESTAMP: 1114 };
const { BIGINTS, DATES, TIMESTAMPS } = { BIGINTS: 1016, DATES: 1182, TIMESTAMPS: 1115 };
const TEXTS: number = 1009;

type Parser = (text: string) => unknown;

const parseTexts: Parser = pg.types.getTypeParser(TEXTS);

/** As a number only when that is exact. Any other stays text, so that no digit is lost unseen. */
function parseBigint(text: string): number | string {
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : text;
}

/** An array of BIGINT, which may hold nulls and further arrays. */
function parseBigints(text: string): unknown {
  const convert = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(convert);
    return typeof entry === 'string' ? parseBigint(entry) : entry;
  };
  return convert(parseTexts(text));
}

function refuseTimestamp(): never {
  throw new Error('A TIMESTAMP has no time zone, so it names no moment. Use TIMESTAMPTZ.');
}

const PARSERS = new Map<number, Parser>([
  [BIGINT, parseBigint],
  [BIGINTS, parseBigints],
  // `pg` would make a DATE midnight in the machine's own time zone, which is another day elsewhere.
  [DATE, (text) => text],
  [DATES, parseTexts],
  [TIMESTAMP, refuseTimestamp],
  [TIMESTAMPS, refuseTimestamp],
]);

/** How a column's text becomes a value: `pg`'s own way, but for the types above. */
export const COLUMN_TYPES: pg.CustomTypesConfig = {
  getTypeParser: (type_id: number) => PARSERS.get(type_id) ?? pg.types.getTypeParser(type_id),
};
