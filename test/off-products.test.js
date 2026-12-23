// Open Food Facts rows apart from people's own entries (issue #120, Josh's decision of 2026-12-02):
// "Open Food Facts rows go in their own table, apart from people's own entries, and a corrected
// row records where it began." How a database made before is carried over, what the barcode routes
// write, and what the page credits.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { normalizeBarcode } from "../server/barcode.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "off-products-test-"));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
let files = 0;
const newFile = () => path.join(tmpDir, `test-${++files}.db`);

/** Opens the file as the server does at start, and returns the database and what it logged. */
function start(file) {
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    return { db: openDb(file, "DELETE"), said };
  } finally {
    console.log = log;
  }
}

// ---------- a database made before ----------

// The products table exactly as every database before issue #120 has it (server/db.js at aff34a6).
const PRODUCTS_BEFORE = `CREATE TABLE products (
      id           INTEGER PRIMARY KEY,
      barcode      TEXT NOT NULL,
      user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name         TEXT NOT NULL DEFAULT '',
      brand        TEXT NOT NULL DEFAULT '',
      kcal_100g    REAL NOT NULL,
      protein_100g REAL NOT NULL,
      carbs_100g   REAL NOT NULL,
      fat_100g     REAL NOT NULL,
      serving_g    REAL,
      serving_text TEXT NOT NULL DEFAULT '',
      unit         TEXT NOT NULL DEFAULT 'g' CHECK (unit IN ('g', 'ml')),
      source       TEXT NOT NULL CHECK (source IN ('off', 'usda', 'label', 'edit')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`;

const JIF = "00051500255162"; // Open Food Facts' row, and Ann's own label for it
const COLA = "05449000000996"; // Open Food Facts' row, in millilitres with no serving, and Ann's correction of it
const BAR = "04006381333931"; // USDA's row, and Bo's correction of it
const BERRIES = "00000000125307"; // a store's EAN-8: Open Food Facts' row cached before #99, Bo's kept answer, Ann's correction
const NOBODY = "05901234123457"; // no database's row: Ann's label, and Bo's correction of it
const STORE_USDA = "00000007654321"; // a store's number: Ann's kept answer from USDA

/**
 * A database file as the code before issue #120 leaves it: every table as it is now, but products
 * as it was and no off_products, with a row of each kind the old code wrote.
 */
function databaseBefore(file) {
  const current = openDb(":memory:");
  const schema = current
    .prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT IN ('sqlite_sequence', 'products_label_no_origin') AND tbl_name != 'off_products' ORDER BY rowid")
    .all();
  current.close();
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = ON;");
  for (const { name, sql } of schema) db.exec(name === "products" ? PRODUCTS_BEFORE : sql);
  db.exec(`
    INSERT INTO users (id, name, pass_hash) VALUES (1, 'Ann', 'h1'), (2, 'Bo', 'h2');
    INSERT INTO products (id, barcode, user_id, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, source, created_at) VALUES
      (1, '${JIF}', NULL, 'Creamy Peanut Butter', 'Jif', 575.8, 21.2, 24.2, 48.5, 33, '1 serving (33 g)', 'g', 'off', '2026-11-30 10:00:00'),
      (2, '${COLA}', NULL, 'Cola', 'Coca-Cola', 42, 0, 10.6, 0, NULL, '', 'ml', 'off', '2026-11-30 11:00:00'),
      (3, '${BAR}', NULL, 'Granola bar', '', 400, 5, 60, 15, 40, '1 bar (40 g)', 'g', 'usda', '2026-12-01 09:00:00'),
      (4, '${BERRIES}', NULL, 'Blueberries', 'Trader Joe''s', 57, 0.7, 14.5, 0.3, 140, '1 cup', 'g', 'off', '2026-11-30 12:00:00'),
      (5, '${JIF}', 1, 'My peanut butter', 'Jif', 600, 20, 20, 50, 32, '2 tbsp (32g)', 'g', 'label', '2026-12-01 10:00:00'),
      (6, '${COLA}', 1, 'Cola', 'Coca-Cola', 42, 0, 10.6, 0, 330, '1 can', 'ml', 'edit', '2026-12-01 11:00:00'),
      (7, '${BAR}', 2, 'Granola bar', '', 410, 5, 60, 16, 40, '1 bar (40 g)', 'g', 'edit', '2026-12-01 12:00:00'),
      (8, '${NOBODY}', 1, 'Oat crackers', '', 430, 9, 70, 12, 30, '6 crackers', 'g', 'label', '2026-12-01 13:00:00'),
      (9, '${NOBODY}', 2, 'Oat crackers', '', 440, 9, 70, 13, 30, '6 crackers', 'g', 'edit', '2026-12-01 14:00:00'),
      (10, '${BERRIES}', 2, 'Blueberries', 'Trader Joe''s', 57, 0.7, 14.5, 0.3, 140, '1 cup', 'g', 'off', '2026-12-01 15:00:00'),
      (11, '${STORE_USDA}', 1, 'Store bread', '', 250, 8, 50, 3, NULL, '', 'g', 'usda', '2026-12-01 16:00:00'),
      (12, '${BERRIES}', 1, 'Blueberries', 'Trader Joe''s', 50, 0.7, 14.5, 0.3, 140, '1 cup', 'g', 'edit', '2026-12-01 17:00:00');
  `);
  db.close();
}

const PRODUCT_FIELDS = "barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, created_at";
const plain = (rows) => rows.map((r) => ({ ...r }));

test("a database made before is carried over: Open Food Facts' rows move to their own table, and each person's row records where it began", () => {
  const file = newFile();
  databaseBefore(file);
  const raw = new DatabaseSync(file);
  const offBefore = plain(raw.prepare(`SELECT ${PRODUCT_FIELDS} FROM products WHERE user_id IS NULL AND source = 'off' ORDER BY barcode`).all());
  const keptBefore = plain(raw.prepare("SELECT * FROM products WHERE user_id IS NOT NULL OR source != 'off' ORDER BY id").all());
  raw.close();
  assert.equal(offBefore.length, 3);

  const { db, said } = start(file);
  try {
    assert.deepEqual(said, [
      "Moved 3 Open Food Facts products from products to their own table, off_products (issue #120).",
      "Recorded that 3 corrections saved before began as a food database's product, the one their barcode has (issue #120).",
    ]);
    // Open Food Facts' rows are in their own table, every field as it was, and gone from products.
    assert.deepEqual(plain(db.prepare(`SELECT ${PRODUCT_FIELDS} FROM off_products ORDER BY barcode`).all()), offBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE source = 'off' AND user_id IS NULL").get().n, 0);
    // Every other row is still in products, exactly as it was, with where it began beside it.
    const after = plain(db.prepare("SELECT * FROM products ORDER BY id").all());
    assert.deepEqual(after.map(({ origin, unshared_at, ...row }) => row), keptBefore);
    assert.deepEqual(after.map((r) => [r.id, r.user_id, r.source, r.origin]), [
      [3, null, "usda", null], // USDA's shared row: public domain, so it stays, and it is nobody's
      [5, 1, "label", null], // Ann's label read: her own package
      [6, 1, "edit", "off"], // Ann's correction of Open Food Facts' cola
      [7, 2, "edit", "usda"], // Bo's correction of USDA's bar
      [8, 1, "label", null],
      [9, 2, "edit", null], // Bo's correction of Ann's label: no database's
      [10, 2, "off", "off"], // Bo's "Yes, that is my food" to Open Food Facts' answer (#99)
      [11, 1, "usda", "usda"], // Ann's, to USDA's
      [12, 1, "edit", "off"], // Ann's correction on a store's number whose Open Food Facts row was cached before #99
    ]);
    assert.throws(() => db.exec(`UPDATE products SET origin = 'label' WHERE id = 5`), /CHECK constraint failed/);
    // The people's rows still go with their accounts; Open Food Facts' rows belong to nobody and stay.
    db.exec("DELETE FROM users WHERE id = 1");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE user_id = 1").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM off_products").get().n, 3);
  } finally {
    db.close();
  }
  // The next start finds it done, changes nothing and says nothing.
  const raw2 = new DatabaseSync(file);
  const done = [raw2.prepare("SELECT * FROM products ORDER BY id").all(), raw2.prepare("SELECT * FROM off_products ORDER BY barcode").all()].map(plain);
  raw2.close();
  const again = start(file);
  assert.deepEqual(again.said, []);
  assert.deepEqual([again.db.prepare("SELECT * FROM products ORDER BY id").all(), again.db.prepare("SELECT * FROM off_products ORDER BY barcode").all()].map(plain), done);
  again.db.close();
});

test("rows the code before this writes after a rollback are put right at the next start", () => {
  const file = newFile();
  databaseBefore(file);
  start(file).db.close();
  // What the old code does on this database: it knows nothing of off_products or origin, so it
  // caches Open Food Facts' answers in products again (Jif a second time, as it cannot see the
  // first), and saves a kept answer and a correction with no origin.
  const old = new DatabaseSync(file);
  try {
    old.exec(`
      INSERT INTO products (barcode, user_id, name, kcal_100g, protein_100g, carbs_100g, fat_100g, source) VALUES
        ('${JIF}', NULL, 'Jif again', 1, 1, 1, 1, 'off'),
        ('00012000002977', NULL, 'Crackers', 450, 8, 70, 15, 'off'),
        ('00000000200004', 1, 'Store bread, kept', 250, 8, 50, 3, 'off');
      INSERT INTO users (id, name, pass_hash) VALUES (3, 'Cy', 'h3');
      INSERT INTO products (barcode, user_id, name, kcal_100g, protein_100g, carbs_100g, fat_100g, source) VALUES
        ('${COLA}', 3, 'Cola, corrected by the old code', 40, 0, 10, 0, 'edit');
    `);
  } finally {
    old.close();
  }
  const { db, said } = start(file);
  try {
    assert.deepEqual(said, ["Moved 2 Open Food Facts products from products to their own table, off_products (issue #120)."]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE user_id IS NULL AND source = 'off'").get().n, 0);
    assert.equal(db.prepare("SELECT name FROM off_products WHERE barcode = ?").get(JIF).name, "Creamy Peanut Butter", "the row off_products had stands");
    assert.equal(db.prepare("SELECT name FROM off_products WHERE barcode = '00012000002977'").get().name, "Crackers");
    // A kept answer's origin is its source, so it is filled in; a correction's cannot be known, and is left empty.
    assert.equal(db.prepare("SELECT origin FROM products WHERE barcode = '00000000200004' AND user_id = 1").get().origin, "off");
    assert.equal(db.prepare("SELECT origin FROM products WHERE user_id = 3").get().origin, null);
  } finally {
    db.close();
  }
});

// How the code before this saves a person's label or correction (server/app.js at aff34a6): it
// knows nothing of origin, so it leaves the one already on the row.
const OLD_SAVE = `INSERT INTO products (barcode, user_id, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, source)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (barcode, COALESCE(user_id, 0)) DO UPDATE SET
    name = excluded.name, brand = excluded.brand, kcal_100g = excluded.kcal_100g,
    protein_100g = excluded.protein_100g, carbs_100g = excluded.carbs_100g, fat_100g = excluded.fat_100g,
    serving_g = excluded.serving_g, serving_text = excluded.serving_text, unit = excluded.unit,
    source = excluded.source`;

test("a label the code before this saves over a row that began at a database leaves no origin, as it writes and after", () => {
  const file = newFile();
  databaseBefore(file);
  start(file).db.close();
  const origins = (db) => db.prepare("SELECT id, source, origin FROM products WHERE id IN (6, 7, 10) ORDER BY id").all().map((r) => [r.id, r.source, r.origin]);
  // After a rollback, or beside this during a deploy: Ann saves her label over her correction of
  // Open Food Facts' cola, and Bo his over the berries he kept from Open Food Facts' answer.
  const old = new DatabaseSync(file);
  try {
    const save = old.prepare(OLD_SAVE);
    const mine = (gtin, userId, source) => save.run(gtin, userId, "From my package", "", 400, 1, 1, 1, 30, "", "g", source);
    mine(COLA, 1, "label");
    mine(BERRIES, 2, "label");
    assert.deepEqual(origins(old), [[6, "label", null], [7, "edit", "usda"], [10, "label", null]], "as the label is written");
    // Ann then corrects her label, still under that code: a correction of her own package, no database's.
    mine(COLA, 1, "edit");
  } finally {
    old.close();
  }
  const { db } = start(file);
  try {
    assert.deepEqual(origins(db), [[6, "edit", null], [7, "edit", "usda"], [10, "label", null]]);
  } finally {
    db.close();
  }
});

test("a new database has the table and the column, and starts saying nothing about them", () => {
  const { db, said } = start(newFile());
  try {
    assert.deepEqual(said, []);
    assert.ok(db.prepare("PRAGMA table_info(products)").all().some((c) => c.name === "origin"));
    assert.deepEqual(db.prepare("PRAGMA table_info(off_products)").all().map((c) => c.name), PRODUCT_FIELDS.split(", "));
    assert.deepEqual(db.prepare("PRAGMA foreign_key_list(off_products)").all(), [], "no person on it");
  } finally {
    db.close();
  }
});

// ---------- the barcode routes ----------

let server;
let base;
let db;
const outside = new Map(); // what the outside databases know, by 14-digit key
const asked = [];
before(async () => {
  db = openDb(":memory:");
  const lookupBarcode = async (gtin) => {
    asked.push(gtin);
    return outside.get(gtin) ?? null;
  };
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
    limits: { outsidePerMinute: 1000, outsidePerDay: 1000, outsideVisitorPerMinute: 1000, outsideAllPerMinute: 1000 },
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A new person, signed in (to the server at `at`). Answers a function that makes their requests. */
async function person(name, at = base) {
  let cookie = "";
  const ask = async (method, url, body) => {
    const res = await fetch(at + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await ask("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  return ask;
}

const OFF_ANSWER = {
  name: "Creamy Peanut Butter", brand: "Jif", kcal_100g: 575.8, protein_100g: 21.2, carbs_100g: 24.2, fat_100g: 48.5,
  serving_g: 33, serving_text: "1 serving (33 g)", unit: "g", source: "off",
};
const USDA_ANSWER = { ...OFF_ANSWER, name: "Granola bar", brand: "", kcal_100g: 400, serving_g: 40, serving_text: "1 bar (40 g)", source: "usda" };
const numbers = (over = {}) => ({
  name: "Mine", brand: "", kcal_100g: 500, protein_100g: 10, carbs_100g: 50, fat_100g: 20,
  serving_g: 30, serving_text: "", unit: "g", source: "edit", ...over,
});
const productRows = (gtin) => db.prepare("SELECT user_id, source, origin FROM products WHERE barcode = ? ORDER BY id").all(gtin).map((r) => ({ ...r }));
const offRows = (gtin) => db.prepare("SELECT COUNT(*) AS n FROM off_products WHERE barcode = ?").get(gtin).n;

test("Open Food Facts' answer is cached in its own table and USDA's in products, and both are served from there", async () => {
  const ann = await person("Ann");
  const bo = await person("Bo");
  outside.set(normalizeBarcode("051500255162"), OFF_ANSWER);
  outside.set(normalizeBarcode("5901234123457"), USDA_ANSWER);

  const jif = await ann("GET", "/api/foods/barcode/051500255162");
  assert.deepEqual(jif.body.product, { barcode: "0051500255162", ...OFF_ANSWER, mine: false }, "no origin on a database's own product");
  assert.equal(offRows(normalizeBarcode("051500255162")), 1);
  assert.deepEqual(productRows(normalizeBarcode("051500255162")), [], "no Open Food Facts row among people's entries");

  const bar = await ann("GET", "/api/foods/barcode/5901234123457");
  assert.deepEqual(bar.body.product, { barcode: "5901234123457", ...USDA_ANSWER, mine: false });
  assert.deepEqual(productRows(normalizeBarcode("5901234123457")), [{ user_id: null, source: "usda", origin: null }]);
  assert.equal(offRows(normalizeBarcode("5901234123457")), 0);

  const before = asked.length;
  assert.equal((await bo("GET", "/api/foods/barcode/051500255162")).body.product.name, "Creamy Peanut Butter");
  assert.equal((await bo("GET", "/api/foods/barcode/5901234123457")).body.product.name, "Granola bar");
  assert.equal(asked.length, before, "both came from the cache");
});

test("a correction records the database it began as, keeps it when corrected again, and a label read does not", async () => {
  const cy = await person("Cy");
  const gtin = normalizeBarcode("051500255162"); // Open Food Facts' Jif, cached above
  const corrected = await cy("PUT", "/api/foods/barcode/051500255162", numbers({ kcal_100g: 580 }));
  assert.equal(corrected.status, 200);
  assert.deepEqual([corrected.body.product.source, corrected.body.product.origin, corrected.body.product.mine], ["edit", "off", true]);
  assert.equal((await cy("GET", "/api/foods/barcode/051500255162")).body.product.origin, "off");
  // Corrected again: their own row is what the screen showed, and it began at Open Food Facts.
  assert.equal((await cy("PUT", "/api/foods/barcode/051500255162", numbers({ kcal_100g: 590 }))).body.product.origin, "off");
  assert.deepEqual(productRows(gtin).filter((r) => r.user_id !== null).map((r) => [r.source, r.origin]), [["edit", "off"]]);
  // Their label read over it is their own package's numbers: no database's.
  const label = await cy("PUT", "/api/foods/barcode/051500255162", numbers({ source: "label" }));
  assert.equal(label.body.product.source, "label");
  assert.equal("origin" in label.body.product, false);
  assert.equal(db.prepare("SELECT origin FROM products WHERE barcode = ? AND source = 'label'").get(gtin).origin, null);

  // A correction of USDA's product began at USDA.
  assert.equal((await cy("PUT", "/api/foods/barcode/5901234123457", numbers())).body.product.origin, "usda");
});

test("a correction of another person's label began at no database", async () => {
  const di = await person("Di");
  const ed = await person("Ed");
  const code = "4006381333931"; // no database knows it
  assert.equal((await di("GET", `/api/foods/barcode/${code}`)).status, 404);
  assert.equal((await di("PUT", `/api/foods/barcode/${code}`, numbers({ source: "label", name: "Di's label" }))).status, 200);
  assert.equal((await ed("GET", `/api/foods/barcode/${code}`)).body.product.name, "Di's label");
  const fixed = await ed("PUT", `/api/foods/barcode/${code}`, numbers({ name: "Ed's fix" }));
  assert.deepEqual([fixed.body.product.source, "origin" in fixed.body.product], ["edit", false]);
});

test("a store's own number: a kept answer records its database, and so does its correction; an old shared row is not its origin", async () => {
  const fay = await person("Fay");
  const code = "00125307"; // a store's EAN-8
  outside.set(normalizeBarcode(code), { ...OFF_ANSWER, name: "Blueberries", brand: "Trader Joe's" });
  const { body } = await fay("GET", `/api/foods/barcode/${code}`);
  assert.equal(body.question.name, "Blueberries");
  assert.equal(offRows(normalizeBarcode(code)), 0, "never cached");
  const kept = await fay("POST", `/api/foods/barcode/${code}/keep`, { offer: body.offer });
  assert.deepEqual([kept.body.product.source, kept.body.product.origin], ["off", "off"]);
  const fixed = await fay("PUT", `/api/foods/barcode/${code}`, numbers());
  assert.deepEqual([fixed.body.product.source, fixed.body.product.origin], ["edit", "off"]);

  // A shared row cached for a store's number before #99 is never shown, so nothing begins at it.
  const gus = await person("Gus");
  const other = "20000004"; // another store's EAN-8 (GS1 RCN-8 prefix 2)
  db.prepare(`INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g) VALUES (?, 'Cached long ago', 1, 1, 1, 1)`)
    .run(normalizeBarcode(other));
  const typed = await gus("PUT", `/api/foods/barcode/${other}`, numbers());
  assert.deepEqual([typed.body.product.source, "origin" in typed.body.product], ["edit", false]);
});

test("a shared Open Food Facts row the code before this caches in products, running beside it during a deploy, is read like one in off_products", async () => {
  // A server of its own, whose outside lookup is set for each scan.
  const shared = openDb(":memory:");
  let lookup = async () => null;
  const lookupBarcode = (gtin, outcome) => lookup(gtin, outcome);
  lookupBarcode.available = () => true;
  lookupBarcode.usdaAvailable = () => true;
  let lent = 0;
  lookupBarcode.borrowServing = async () => {
    lent++;
    return { status: "borrowed", serving_g: 35, serving_text: "1 glass" };
  };
  const app = createApp({
    db: shared, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
    limits: { outsidePerMinute: 1000, outsidePerDay: 1000, outsideVisitorPerMinute: 1000, outsideAllPerMinute: 1000 },
  });
  let own;
  await new Promise((resolve) => (own = app.listen(0, "127.0.0.1", resolve)));
  // What the code before this writes when it caches Open Food Facts' answer.
  const oldCache = (gtin, servingG = null) =>
    shared
      .prepare("INSERT INTO products (barcode, user_id, name, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, source) VALUES (?, NULL, 'Cached by the old process', 1, 1, 1, 1, ?, 'off')")
      .run(gtin, servingG);
  const shown = (r) => [r.status, r.body.product?.name, r.body.product?.source];
  try {
    const ida = await person("Ida", `http://127.0.0.1:${own.address().port}`);

    // The old process caches it while this scan waits; Open Food Facts is resting, and USDA answers.
    lookup = async (gtin) => {
      oldCache(gtin, 33);
      return USDA_ANSWER;
    };
    assert.deepEqual(shown(await ida("GET", "/api/foods/barcode/051500255162")), [200, "Cached by the old process", "off"]);
    // Scanned again, it comes from that row, and the databases are not asked.
    lookup = async () => assert.fail("a cached product was looked up again");
    assert.deepEqual(shown(await ida("GET", "/api/foods/barcode/051500255162")), [200, "Cached by the old process", "off"]);

    // One with no serving: USDA's is filled in where the row is, so it is not asked for again.
    oldCache(normalizeBarcode("5449000000996"));
    const cola = (await ida("GET", "/api/foods/barcode/5449000000996")).body.product;
    assert.deepEqual([cola.serving_g, cola.serving_text], [35, "1 glass"]);
    assert.equal((await ida("GET", "/api/foods/barcode/5449000000996")).body.product.serving_g, 35);
    assert.equal(lent, 1);

    // Another process caches it between this one's read and its write: theirs stands, whichever
    // database answered here. (Recursive triggers are off, so each trigger's own insert is let be.)
    shared.exec(`
      CREATE TRIGGER other_process_off BEFORE INSERT ON off_products BEGIN
        INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g)
          VALUES (NEW.barcode, 'Cached by the other process', 1, 1, 1, 1);
      END;
      CREATE TRIGGER other_process_products BEFORE INSERT ON products WHEN NEW.user_id IS NULL BEGIN
        INSERT INTO products (barcode, user_id, name, kcal_100g, protein_100g, carbs_100g, fat_100g, source)
          VALUES (NEW.barcode, NULL, 'Cached by the other process', 1, 1, 1, 1, 'off');
      END;`);
    lookup = async () => OFF_ANSWER;
    assert.deepEqual(shown(await ida("GET", "/api/foods/barcode/5901234123457")), [200, "Cached by the other process", "off"]);
    lookup = async () => USDA_ANSWER;
    assert.deepEqual(shown(await ida("GET", "/api/foods/barcode/4006381333931")), [200, "Cached by the other process", "off"]);
  } finally {
    own.close();
    shared.close();
  }
});

test("the export carries where each of the person's own rows began", async () => {
  const hal = await person("Hal");
  await hal("PUT", "/api/foods/barcode/051500255162", numbers());
  await hal("PUT", "/api/foods/barcode/4006381333931", numbers({ source: "label" }));
  const x = (await hal("GET", "/api/export")).body;
  assert.deepEqual(x.products.map((p) => [p.barcode, p.source, p.origin]), [
    ["00051500255162", "edit", "off"],
    ["04006381333931", "label", null],
  ]);
});

// ---------- the page's credit ----------

const APP_JS = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const begin = APP_JS.indexOf(first);
  const end = begin < 0 ? -1 : APP_JS.indexOf(last, begin);
  assert.ok(end > begin, `public/app.js no longer has ${JSON.stringify(first)}; update test/off-products.test.js`);
  return APP_JS.slice(begin, end + last.length);
}
test("a correction of a database's product keeps that database's credit, and says what it corrected", () => {
  const page = new Function(
    `${fromAppJs("function creditParts(source, barcode) {", "\n}\n")}${fromAppJs("function creditSource(p) {", "\n}\n")}` +
      `${fromAppJs("function sourceText(p) {", "\n}\n")} return { creditParts, creditSource, sourceText };`,
  )();
  const text = (parts) => parts && parts.map((x) => (typeof x === "string" ? x : x.text)).join("");
  const credit = (p) => text(page.creditParts(page.creditSource(p), "00051500255162"));
  assert.match(credit({ source: "edit", origin: "off", mine: true }), /^Contains information from Open Food Facts contributors/);
  assert.match(credit({ source: "edit", origin: "usda", mine: true }), /^Source: U\.S\. Department of Agriculture/);
  assert.match(credit({ source: "off", origin: "off", mine: true }), /^Contains information from Open Food Facts/, "a kept answer");
  assert.match(credit({ source: "off", mine: false }), /^Contains information from Open Food Facts/, "the shared product");
  for (const p of [{ source: "edit", mine: true }, { source: "label", mine: true }, { source: "label", mine: false }]) {
    assert.equal(credit(p), null, JSON.stringify(p));
  }
  assert.equal(page.sourceText({ source: "edit", origin: "off", mine: true }), "your own correction of Open Food Facts");
  assert.equal(page.sourceText({ source: "edit", origin: "usda", mine: true }), "your own correction of USDA FoodData Central");
  assert.equal(page.sourceText({ source: "edit", mine: true }), "your own correction");
});
