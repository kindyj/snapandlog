import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// Issue #179. CLAUDE.md is loaded into every session, and at 203 KB Claude Code warned it was too
// large. The detail moved to docs/, one file per area, and CLAUDE.md keeps an index that names
// each by its plain path. An @ import would load the file into every session again.
const root = new URL("../", import.meta.url);
const text = fs.readFileSync(new URL("CLAUDE.md", root), "utf8").replace(/\r\n/g, "\n");

test("CLAUDE.md stays under 40,000 characters", () => {
  const chars = [...text].length;
  assert.ok(chars <= 40_000, `CLAUDE.md is ${chars} characters; move the detail to the matching docs/ file`);
});

test("CLAUDE.md imports no file with @", () => {
  // Claude Code reads an @ at the start of a line, or after a space, as an import, except inside
  // code. Fenced blocks and `code spans` are taken out first, so `pat@example.com` is not one.
  const prose = text.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
  const imports = prose.split("\n").flatMap((line, i) => (/(^|\s)@\S/.test(line) ? [`line ${i + 1}: ${line.trim()}`] : []));
  assert.deepEqual(imports, [], "name a doc by its plain path, such as docs/deploy.md, not with @");
});

// A doc path as written: forward or back slashes, any subfolder, any case of docs/ and of .md.
const DOC_PATH = /docs[\\/][\w.\\/-]+\.md\b/gi;

/** The index: the lines of the table under "## Where the detail is", up to the next heading. */
function indexTable(source) {
  const at = source.indexOf("\n## Where the detail is");
  assert.ok(at >= 0, 'CLAUDE.md has no "## Where the detail is" section');
  const rest = source.slice(at + 1).split("\n").slice(1);
  const end = rest.findIndex((l) => /^#{1,6} /.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).filter((l) => l.trimStart().startsWith("|")).join("\n");
}

/** Every .md file under docs/, in any subfolder and any case of the extension, as a forward-slash path. */
function docFiles() {
  return fs.readdirSync(new URL("docs/", root), { recursive: true })
    .map((n) => String(n).replaceAll("\\", "/"))
    .filter((n) => /\.md$/i.test(n) && fs.statSync(new URL(`docs/${n}`, root)).isFile())
    .map((n) => `docs/${n}`);
}

test("every docs/ path CLAUDE.md names exists, with plain slashes", () => {
  const named = new Set(text.match(DOC_PATH) ?? []);
  // So a pattern that matched nothing could not pass by finding nothing to check.
  assert.ok(named.size >= 10, `found only ${named.size} docs/ paths in CLAUDE.md`);
  const backslashed = [...named].filter((p) => p.includes("\\"));
  assert.deepEqual(backslashed, [], "name a doc with forward slashes, such as docs/deploy.md");
  const missing = [...named].map((p) => p.replaceAll("\\", "/")).filter((p) => !fs.existsSync(new URL(p, root)));
  assert.deepEqual(missing, [], "CLAUDE.md names these, and they do not exist");
});

test("every docs/ file, in any subfolder, is named in the index table", () => {
  const indexed = new Set((indexTable(text).match(DOC_PATH) ?? []).map((p) => p.replaceAll("\\", "/")));
  assert.ok(indexed.size >= 10, `the index table names only ${indexed.size} docs/ files`);
  const docs = docFiles();
  assert.ok(docs.length >= 10, `found only ${docs.length} files in docs/`);
  const unnamed = docs.filter((p) => !indexed.has(p));
  assert.deepEqual(unnamed, [], "these are in docs/ but not in the index table at the end of CLAUDE.md, so no session will find them");
});
