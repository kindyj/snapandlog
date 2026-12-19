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
// The server's SQL therefore uses `?` for a value used once and a named parameter (":user_id"),
// bound by an object, for a value used more than once. Named parameters bind alike on both.

// A numbered parameter as SQL writes one: "?" and digits, after a space or an operator or
// separator, and not followed by a letter, digit or "=". So a URL's query ("/?01=..."), a ternary
// ("a ? 1 : 2"), "??" and a regular expression's "\d?1" are not one.
const NUMBERED = /(?<=[\s(,=<>!+\-*|])\?\d+(?![\w=])/g;
// A line that is all comment is prose, not SQL.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;

function numberedIn(source) {
  const found = [];
  source.split("\n").forEach((line, i) => {
    if (COMMENT_LINE.test(line)) return;
    for (const m of line.matchAll(NUMBERED)) found.push({ line: i + 1, text: m[0] });
  });
  return found;
}

test("the numbered-parameter check finds them in SQL and nowhere else", () => {
  const sql = [
    "SELECT COUNT(*) FROM photo_blobs WHERE user_id = ?1) + d.n AS n,",
    "SELECT m.id, m.user_id, ?1, ?2 FROM meals m",
    "WHERE m.id = ?3 AND length(m.thumb) = ?2",
    "WHERE id=?12",
    "VALUES (?1, ?2)",
  ];
  assert.deepEqual(
    sql.map((s) => numberedIn(s).map((f) => f.text)),
    [["?1"], ["?1", "?2"], ["?3", "?2"], ["?12"], ["?1", "?2"]],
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
    "   * with ?1 the person's id",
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
  assert.deepEqual(found, [], "use a named parameter bound by an object, or a plain ?, instead");
});

// The statements that had numbered parameters, back in that form: each name, in the order it first
// appears, becomes ?1, ?2 and so on, as they were.
function numbered(sql) {
  const names = [...new Set(sql.match(/:[a-z_]+\b/g))];
  return names.reduce((s, name, i) => s.replace(new RegExp(`${name}\\b`, "g"), `?${i + 1}`), sql);
}

test("each statement that had numbered parameters compiles to the same program with named ones", () => {
  // The same program, opcode by opcode and operand by operand, reads the same parameter numbers,
  // so it returns the same rows for the same values. Comparing programs needs no value bound, so
  // this runs on every Node.
  const db = openDb(":memory:");
  try {
    for (const [what, sql] of Object.entries({ PHOTO_TOTALS, OLDEST_PHOTOS, POINT_AT })) {
      const before = numbered(sql);
      assert.match(before, /\?1\b/, what);
      assert.doesNotMatch(before, /:[a-z_]+\b/, what);
      const program = (text) => db.prepare(`EXPLAIN ${text}`).all().map((row) => ({ ...row }));
      const named = program(sql);
      assert.ok(named.some((row) => row.opcode === "Variable"), `${what} reads no parameter`);
      assert.deepEqual(named, program(before), what);
    }
  } finally {
    db.close();
  }
});
