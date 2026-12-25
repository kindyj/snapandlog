import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { PHOTO_TOTALS, openDb } from "../server/db.js";
import { OLDEST_PHOTOS } from "../server/meal-routes.js";
import { POINT_AT } from "../server/photo-move.js";

// node:sqlite before Node 22.20 binds arguments given by position only to parameters SQLite gives
// no name, and SQLite names a numbered parameter ("?1") by its text. So on Node 22.13, the lowest
// `engines` allows, a numbered parameter bound by position is skipped, the bind runs past the last
// parameter, and the statement throws "column index out of range"; on 22.20 and later it binds.
// The server's SQL therefore binds by position only plain `?`, and a statement that uses a value
// more than once names its parameters (":user_id") and is bound by an object, which binds alike on
// both Nodes.

// A numbered parameter as SQL writes one: "?" and digits, not followed by a letter, a digit or "_",
// at the start of a line, or after a space, an operator, a separator or the quote that opens a
// string or template. After "/" it counts only when "=" does not follow, so a URL's query
// ("/?01=...") is not one; nor is "?" after a letter or digit ("ABC?17="), a ternary
// ("a ? 1 : 2"), "??", or a regular expression's "\d?1".
// What this does not catch:
// - a numbered parameter built in pieces (`?${i}`, "?" + i);
// - one after a character not listed here (such as ")" or "]", or the "n" of a "\n" written in a
//   string);
// - one followed straight by a letter or "_", which SQLite still reads as a numbered parameter
//   ("SELECT ?1_x" is "?1" named "_x");
// - anything from a line inside a template or a continued string that starts with "/*" up to the
//   next "*/", because the check takes that line for a block comment;
// - anything on a line inside a template or a continued string that starts with "//", because the
//   check takes it for a line comment.
// A "?1" inside a comment that opens mid-line is flagged, which can be a false alarm and never
// hides one.
const NUMBERED = /(?<=^|[\s(,=<>!+\-*|%&~;'"`])\?\d+(?!\w)|(?<=\/)\?\d+(?![\w=])/g;

/**
 * The numbered parameters in `source`, as { line, text }. Comments are not SQL: a line that starts
 * with "//" is skipped, and so is a block comment that starts a line ("/*", "/**"), up to its
 * close; what follows the close on that line is read.
 */
function numberedIn(source) {
  const found = [];
  let inBlock = false;
  source.split("\n").forEach((raw, i) => {
    let line = raw;
    if (!inBlock && /^\s*\/\*/.test(line)) inBlock = true;
    if (inBlock) {
      const close = line.indexOf("*/");
      if (close === -1) return;
      inBlock = false;
      line = line.slice(close + 2);
    }
    if (/^\s*\/\//.test(line)) return;
    for (const m of line.matchAll(NUMBERED)) found.push({ line: i + 1, text: m[0] });
  });
  return found;
}

test("the numbered-parameter check finds them in SQL and not in text that is not SQL", () => {
  const sql = [
    "SELECT COUNT(*) FROM photo_blobs WHERE user_id = ?1) + d.n AS n,",
    "SELECT m.id, m.user_id, ?1, ?2 FROM meals m",
    "WHERE m.id = ?3 AND length(m.thumb) = ?2",
    "WHERE id=?12",
    "WHERE ?3=a",
    "VALUES (?1, ?2)",
    "SELECT a/?1, a %?2, a&?3",
    'db.prepare("?1")',
    "`?1 AS a`",
    "/* a note */ db.prepare(\"SELECT ?1\")",
    "const S = `SELECT a,\n?1, 2`",
    "/* a note */?1",
  ];
  assert.deepEqual(
    sql.map((s) => numberedIn(s).map((f) => f.text)),
    [["?1"], ["?1", "?2"], ["?3", "?2"], ["?12"], ["?3"], ["?1", "?2"], ["?1", "?2", "?3"], ["?1"], ["?1"], ["?1"], ["?1"], ["?1"]],
  );
  const notSql = [
    "[`https://example.com/01/${GTIN}/10/ABC?17=261231`, \"9506000134352\"],",
    "`https://example.com/?01=${GTIN}`,",
    "const n = ready ? 1 : 2;",
    "const n = count ?? 0;",
    "const re = /^\\d?1$/;",
    "WHERE user_id = ? AND day = ?",
    "WHERE user_id = :user_id AND id != :keep_id",
    "  // with ?1 the person's id",
    "/* with ?1 the person's id */",
    "/**\n * with ?1 the person's id\n */",
  ];
  for (const s of notSql) assert.deepEqual(numberedIn(s), [], s);
});

test("the server's SQL has no numbered parameter, which Node 22.13 cannot bind by position", () => {
  const found = [];
  let files = 0;
  for (const dir of ["server", "scripts"]) {
    const root = new URL(`../${dir}/`, import.meta.url);
    for (const name of fs.readdirSync(root, { recursive: true })) {
      if (!/\.(js|mjs|cjs)$/.test(name) || name.includes("node_modules")) continue;
      files += 1;
      for (const f of numberedIn(fs.readFileSync(new URL(name.replaceAll("\\", "/"), root), "utf8"))) {
        found.push(`${dir}/${name.replaceAll("\\", "/")}:${f.line} ${f.text}`);
      }
    }
  }
  // So a walk that read nothing could not pass by finding nothing.
  assert.ok(files >= 40, `read only ${files} files`);
  assert.deepEqual(found, [], "bind these by position with a plain ?, or name them and bind an object");
});

// The three statements as they were with numbered parameters, bound by position. Each named one
// must compile to the same SQLite program, opcode by opcode and operand by operand: the same
// program reads the same parameter numbers, so it returns the same rows for the same values.
// Comparing programs binds nothing, so this runs on every Node. A change to one of these
// statements that changes what it does fails here; write its new numbered form here with it.
const AS_THEY_WERE = {
  PHOTO_TOTALS: `
  SELECT (SELECT COUNT(*) FROM photo_blobs WHERE user_id = ?1) + d.n AS n,
         (SELECT COALESCE(SUM(bytes), 0) FROM photo_blobs WHERE user_id = ?1) + d.bytes AS bytes
    FROM (SELECT COUNT(*) AS n, COALESCE(SUM(length(m.thumb)), 0) AS bytes FROM meals m
           WHERE m.user_id = ?1 AND length(m.thumb) > 0 AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)) d`,
  OLDEST_PHOTOS: `SELECT id, bytes FROM (
         SELECT id, day, length(thumb) AS bytes FROM meals WHERE user_id = ?1 AND length(thumb) > 0 AND id != ?2
         UNION ALL
         SELECT m.id, m.day, b.bytes FROM photo_blobs b JOIN meals m ON m.id = b.meal_id
          WHERE b.user_id = ?1 AND m.id != ?2 AND COALESCE(length(m.thumb), 0) = 0
       ) ORDER BY day, id LIMIT 20`,
  POINT_AT: `INSERT INTO photo_blobs (meal_id, user_id, name, bytes)
     SELECT m.id, m.user_id, ?1, ?2 FROM meals m JOIN photo_tags t ON t.meal_id = m.id
      WHERE m.id = ?3 AND m.user_id = ?4 AND t.v = ?5 AND length(m.thumb) = ?2
        AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)`,
};

test("the statements that had numbered parameters compile to the same programs as they did with them", () => {
  const db = openDb(":memory:");
  try {
    const program = (text) => db.prepare(`EXPLAIN ${text}`).all().map((row) => ({ ...row }));
    for (const [what, now] of Object.entries({ PHOTO_TOTALS, OLDEST_PHOTOS, POINT_AT })) {
      const named = program(now);
      assert.ok(named.some((row) => row.opcode === "Variable"), `${what} reads no parameter`);
      assert.deepEqual(named, program(AS_THEY_WERE[what]), what);
    }
  } finally {
    db.close();
  }
});
