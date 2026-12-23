// The database itself: that ids are never handed out twice (issue #82), how a database made
// before that is rebuilt, that a deleted account's data is overwritten in the file, and that
// every table holding a person's data goes with their account (issue #32 finding 12).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { deletionRecordName, makeDeletionRecords, readDeletionRecordName } from "../server/backup.js";
import { deleteAccountRows, keepBirthYears, openDb, oweRewrite, photoTag, rewriteFile, setAdmins, tagPhotos, vacuum } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-test-"));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
let files = 0;
const newFile = () => path.join(tmpDir, `test-${++files}.db`);

/** Runs `fn` with console.log quiet, and returns what it said. */
function quietly(fn) {
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    fn();
  } finally {
    console.log = log;
  }
  return said;
}

// ---------- ids are never handed out twice (issue #82) ----------

test("a new database never hands an id out twice, not even id 1", () => {
  const db = openDb(":memory:");
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql, /id\s+INTEGER PRIMARY KEY AUTOINCREMENT,/);
  const add = (name) => Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name).lastInsertRowid);
  assert.equal(add("First"), 1);
  db.exec("DELETE FROM users");
  assert.equal(add("Second"), 2, "the only account, deleted, does not free id 1");
  assert.equal(add("Third"), 3);
  db.exec("DELETE FROM users WHERE id = 3");
  assert.equal(add("Fourth"), 4, "nor does the newest");
});

// The users table exactly as databases made before 2026-12-01 have it: the first version's text
// (unchanged since commit b1c5687), then the columns added since, in the order the code adds them.
const OLD_USERS = `CREATE TABLE IF NOT EXISTS users (
      id           INTEGER PRIMARY KEY,
      name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash    TEXT NOT NULL,
      calorie_goal INTEGER NOT NULL DEFAULT 2000,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );`;
const OLD_USER_COLUMNS = [
  ["sex", "TEXT"], ["birth_date", "TEXT"], ["height_in", "REAL"], ["activity", "REAL"], ["pace_pct", "REAL"],
  ["goal_weight_lb", "REAL"], ["plan_start_day", "TEXT"], ["waist_in", "REAL"], ["waist_weight_lb", "REAL"],
  ["shirt_size", "TEXT"], ["shirt_weight_lb", "REAL"], ["goal_day", "TEXT"], ["role", "TEXT NOT NULL DEFAULT 'user'"],
];

/**
 * A database file as the code before 2026-12-01 left it, with rows in every table: the old
 * users table, and every other table as it is now (none of them changed), less ai_spend,
 * serving_guesses, food_lookups, off_products and the others made since. `lineEnd` is "\r\n" for a copy of the code checked out on Windows, whose text
 * SQLite keeps as it was given.
 */
function oldDatabase(file, journalMode, { lineEnd = "\n", orphan = false } = {}) {
  const current = openDb(":memory:");
  const others = current
    .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND tbl_name NOT IN ('users', 'ai_spend', 'serving_guesses', 'food_lookups','signup_days', 'outside_misses', 'photo_tags', 'off_products', 'label_reports', 'special_dates', 'health_consents', 'ai_program', 'seats', 'photo_blobs', 'photo_deletes', 'deletion_records', 'sqlite_sequence') AND name NOT IN ('photo_tags_follow', 'photo_blobs_follow', 'products_label_no_origin') ORDER BY rowid")
    .all();
  current.close();
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = ${journalMode}; PRAGMA foreign_keys = ON;`);
  db.exec(OLD_USERS.replace(/\n/g, lineEnd));
  for (const [name, type] of OLD_USER_COLUMNS) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  for (const { sql } of others) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, name, pass_hash, calorie_goal, sex, waist_in, role, created_at)
      VALUES (1, 'Ann', 'h1', 1800, 'female', 34, 'admin', '2026-11-29 10:00:00'),
             (2, 'Bo', '', 2200, NULL, NULL, 'user', '2026-11-30 11:00:00'),
             (5, 'Cy', 'h5', 2000, 'male', NULL, 'user', '2026-12-01 12:00:00');
    INSERT INTO sessions VALUES ('s1', 1, 9999999999), ('s5', 5, 9999999999);
    INSERT INTO meals (id, user_id, day, title, source, thumb) VALUES
      (10, 1, '2026-11-29', 'Ann lunch', 'photo', x'ffd8ff01'), (11, 5, '2026-11-30', 'Cy dinner', 'manual', NULL);
    INSERT INTO meal_items (meal_id, position, name, calories, protein_g, carbs_g, fat_g, grams) VALUES
      (10, 0, 'Rice', 205, 4, 45, 0.5, 158), (11, 0, 'Soup', 120, 6, 15, 3, NULL);
    INSERT INTO weights VALUES (1, '2026-11-29', 150), (5, '2026-11-30', 210);
    INSERT INTO ai_calls (user_id, utc_day, model, input_tokens, output_tokens, extra) VALUES
      (1, '2026-11-29', 'claude-opus-5-5', 2000, 500, NULL), (5, '2026-11-30', 'claude-sonnet-5-5', 2000, 500, 1);
    INSERT INTO products (barcode, user_id, kcal_100g, protein_100g, carbs_100g, fat_100g, source) VALUES
      ('00051500255162', NULL, 575, 21, 24, 48, 'off'), ('00051500255162', 5, 600, 20, 20, 50, 'label');
    INSERT INTO comparisons (id, user_id, has_photo, meal_id) VALUES (20, 1, 1, 10);
    INSERT INTO comparison_results (comparison_id, model, ms) VALUES (20, 'claude-opus-5-5', 900);
    INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', 'g-bo', 2, 'bo@example.com');
    INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('p1', 'google', 'g-new', 'new@example.com', 'New', 9999999999);
  `);
  if (orphan) db.exec("PRAGMA foreign_keys = OFF; INSERT INTO weights VALUES (99, '2026-11-29', 1); PRAGMA foreign_keys = ON;");
  db.close();
}

// Columns the code has added since the old database fixture was made. The fixture must not have
// them (the upgrade of a database that lacks them is what is under test), so a dump leaves them
// out, and each is checked on its own by `addedColumnsAreNull`. Add a new column here, not to
// OLD_USER_COLUMNS.
const COLUMNS_ADDED_SINCE = { users: ["birth_year", "protein_goal_g", "signup_tag", "email", "email_verified_at", "open_signup", "last_saved_at"], meals: ["slot"], products: ["origin", "unshared_at"], ai_calls: ["free", "reserve_microusd", "held_at", "usage_unreadable"], identities: ["refresh_token"], pending_signups: ["refresh_token"] }; // birth_year: 2026-12-22, in place of birth_date (DROPPED_SINCE; its years carried over are tested on their own below); protein_goal_g: 2026-12-02, issue #85; signup_tag: 2026-12-02, issue #58; meals.slot: 2026-12-02, issue #204; products.origin: 2026-12-02, issue #120 (its carrying over is in off-products.test.js); products.unshared_at: 2026-12-23; users.email and email_verified_at: 2026-12-06, issue #5; users.open_signup: 2026-12-06, issue #65; users.last_saved_at and ai_calls.free: 2026-12-06, issue #65; ai_calls.reserve_microusd, held_at and usage_unreadable: 2026-12-07, issue #65; identities.refresh_token and pending_signups.refresh_token: 2026-12-23, kindyj/snapandlog#93

// Columns the fixture has that a start takes out: the fixture has nothing in them, so a dump leaves them out too.
const DROPPED_SINCE = { users: ["birth_date"] };
const notCompared = (table) => [...(COLUMNS_ADDED_SINCE[table] ?? []), ...(DROPPED_SINCE[table] ?? [])];

/** The upgraded database has each added column, and it is NULL on every row (nothing was there to copy). */
function addedColumnsAreNull(db) {
  for (const [table, columns] of Object.entries(COLUMNS_ADDED_SINCE)) {
    const have = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    for (const column of columns) {
      assert.ok(have.includes(column), `${table}.${column} was added`);
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" IS NOT NULL`).get().n, 0, `${table}.${column} is NULL`);
    }
  }
}

// Every row of every one of the app's tables but ai_spend, which is new; SQLite's own are left out.
// Columns in COLUMNS_ADDED_SINCE and DROPPED_SINCE are left out of the rows.
const dump = (db) =>
  Object.fromEntries([
    ...db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT IN ('ai_spend', 'serving_guesses', 'food_lookups','signup_days', 'outside_misses', 'photo_tags', 'products', 'off_products', 'label_reports', 'mail_tokens', 'mail_days', 'special_dates', 'health_consents', 'ai_program', 'seats', 'export_days', 'rename_days', 'photo_blobs', 'photo_deletes', 'deletion_records') ORDER BY name").all()
      .map(({ name }) => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(), (k, v) => (v instanceof Uint8Array ? [...v] : notCompared(name).includes(k) ? undefined : v))]),
    ["products", productRows(db)],
  ]);
// The first start blanks every Google address (forgetGoogleEmails, server/db.js), the one change it
// makes to the old rows on purpose; every other value stays exactly as it was.
const googleEmailsBlanked = (d) => ({
  ...d,
  identities: JSON.stringify(JSON.parse(d.identities).map((r) => (r.provider === "google" ? { ...r, email: "" } : r))),
  pending_signups: JSON.stringify(JSON.parse(d.pending_signups).map((r) => (r.provider === "google" ? { ...r, email: "" } : r))),
});
/**
 * The rows of products, with Open Food Facts' shared rows, which the first start moves to their
 * own table (issue #120), counted wherever they are, without the row id products gave them.
 */
function productRows(db) {
  const fields = "barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, created_at";
  const rows = db.prepare(`SELECT id, user_id, source, ${fields} FROM products ORDER BY id`).all()
    .map(({ id, ...row }) => (row.user_id === null && row.source === "off" ? row : { id, ...row }));
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'off_products'").get()) {
    rows.push(...db.prepare(`SELECT NULL AS user_id, 'off' AS source, ${fields} FROM off_products`).all());
  }
  return rows.map((row) => JSON.stringify(row)).sort();
}
const keysOf = (db) =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    .flatMap(({ name }) => db.prepare(`PRAGMA foreign_key_list("${name}")`).all().map((k) => `${name}.${k.from} -> ${k.table}.${k.to} ${k.on_delete}`));

for (const journalMode of ["WAL", "DELETE", "TRUNCATE"]) {
  for (const [lines, lineEnd] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
    test(`a database made before is rebuilt so ids are never reused, losing nothing (${journalMode}, ${lines})`, () => {
      const file = newFile();
      oldDatabase(file, journalMode, { lineEnd });
      const raw = new DatabaseSync(file);
      const before = dump(raw);
      const oldSql = raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql;
      const oldColumns = raw.prepare("PRAGMA table_info(users)").all();
      raw.close();
      assert.doesNotMatch(oldSql, /AUTOINCREMENT/);
      // Before: the newest account, deleted, hands its id to the next one. (On a copy.)
      const copy = `${file}.copy`;
      fs.copyFileSync(file, copy);
      const plain = new DatabaseSync(copy);
      try {
        const add = (name) => Number(plain.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name).lastInsertRowid);
        assert.equal(add("Newest"), 6);
        plain.exec("DELETE FROM users WHERE id = 6");
        assert.equal(add("Stranger"), 6, "the old table reuses an id");
      } finally {
        plain.close();
      }

      let db;
      const said = quietly(() => (db = openDb(file, journalMode)));
      assert.equal(said.length, 5, said.join("\n"));
      assert.equal(said[0], "Rebuilt the users table with AUTOINCREMENT, so no id is ever handed out twice (issue #82).");
      assert.match(said[1], /^Tagged 1 meal photos for their addresses in \d+ ms\.$/, "the one meal that has a photo");
      assert.equal(said[2], "Moved 1 Open Food Facts products from products to their own table, off_products (issue #120).");
      assert.equal(said[3], "Google addresses no longer kept: blanked on 1 linked accounts and 1 half-finished sign-ups.");
      assert.match(said[4], /^Wrote the database file over \(VACUUM\) in \d+ ms/);
      try {
        // Every row of every table is still there, exactly, after the rebuild and the VACUUM, but for
        // the Google addresses, which are blanked.
        assert.match(before.identities, /bo@example\.com/);
        assert.match(before.pending_signups, /new@example\.com/);
        assert.deepEqual(dump(db), googleEmailsBlanked(before));
        addedColumnsAreNull(db);
        assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, journalMode.toLowerCase(), "the journal mode is kept");
        // ai_spend was made beside them, from the two ai_calls rows that have tokens.
        assert.deepEqual({ ...db.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS i, SUM(output_tokens) AS o FROM ai_spend").get() }, { n: 2, i: 4000, o: 1000 });
        // The table is the same in every way but the id's AUTOINCREMENT: the text, the columns, the case-blind unique name.
        const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql;
        // Columns added since (COLUMNS_ADDED_SINCE) come after the old ones, in the text and in the list.
        const added = COLUMNS_ADDED_SINCE.users;
        const kept = (columns) => columns.filter((c) => !notCompared("users").includes(c.name)).map(({ cid, ...c }) => c);
        const addedSql = db.prepare("PRAGMA table_info(users)").all().filter((c) => added.includes(c.name)).map((c) => `, ${c.name} ${c.type}`).join("");
        assert.equal(sql, oldSql.replace(", birth_date TEXT", "").replace("CREATE TABLE users (", 'CREATE TABLE "users" (').replace("INTEGER PRIMARY KEY,", "INTEGER PRIMARY KEY AUTOINCREMENT,").replace(/\)$/, addedSql + ")"));
        assert.deepEqual(kept(db.prepare("PRAGMA table_info(users)").all()), kept(oldColumns));
        assert.throws(() => db.prepare("INSERT INTO users (name, pass_hash) VALUES ('ANN', 'x')").run(), /UNIQUE constraint failed: users.name/);
        assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get().seq, 5);
        // Nothing names the table the rebuild went through, and every other table still points at users.
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'users_new' OR sql LIKE '%users_new%'").get().n, 0);
        assert.deepEqual(keysOf(db).filter((k) => k.includes("-> users.")), [
          "ai_calls.user_id -> users.id CASCADE", "comparisons.user_id -> users.id CASCADE", "export_days.user_id -> users.id CASCADE", "feedback.user_id -> users.id CASCADE", "food_lookups.user_id -> users.id CASCADE", "health_consents.user_id -> users.id CASCADE", "identities.user_id -> users.id CASCADE", "label_reports.user_id -> users.id CASCADE",
          "mail_tokens.user_id -> users.id CASCADE", "meals.user_id -> users.id CASCADE", "photo_blobs.user_id -> users.id CASCADE", "products.user_id -> users.id CASCADE", "rename_days.user_id -> users.id CASCADE", "seats.user_id -> users.id CASCADE", "serving_guesses.user_id -> users.id CASCADE", "sessions.user_id -> users.id CASCADE",
          "special_dates.user_id -> users.id CASCADE", "weights.user_id -> users.id CASCADE",
        ]);
        assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1, "foreign keys are on again");

        // The references work: deleting the newest account takes its rows, by the cascades, and nobody else's.
        db.exec("DELETE FROM users WHERE id = 5");
        const left = (sql) => db.prepare(sql).get().n;
        assert.equal(left("SELECT COUNT(*) AS n FROM meals WHERE user_id = 5"), 0);
        assert.equal(left("SELECT COUNT(*) AS n FROM meal_items WHERE meal_id = 11"), 0);
        assert.equal(left("SELECT COUNT(*) AS n FROM products WHERE user_id = 5"), 0);
        assert.equal(left("SELECT COUNT(*) AS n FROM off_products"), 1, "the catalogue row stays");
        assert.equal(left("SELECT COUNT(*) AS n FROM meals"), 1);
        assert.equal(left("SELECT COUNT(*) AS n FROM comparison_results"), 1);
        assert.throws(() => db.exec("INSERT INTO meals (user_id, day, title, source) VALUES (5, '2026-12-01', 'x', 'manual')"), /FOREIGN KEY/);
        // And its id is not handed out again.
        assert.equal(Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Next', 'x')").run().lastInsertRowid), 6);
      } finally {
        db.close();
      }
      // The next start finds it done and changes nothing.
      const again = quietly(() => openDb(file, journalMode).close());
      assert.deepEqual(again, []);
    });
  }
}

test("a rebuild that finds something wrong leaves users and every row as they were, and the server does not start", () => {
  const file = newFile();
  oldDatabase(file, "DELETE", { orphan: true }); // a weigh-in whose account does not exist
  const raw = new DatabaseSync(file);
  const before = dump(raw);
  raw.close();
  assert.throws(
    () => quietly(() => openDb(file, "DELETE")),
    /The users table was not rebuilt, and no existing row was changed\. Rows whose owner is missing: \[\{"table":"weights"/,
  );
  const after = new DatabaseSync(file);
  assert.doesNotMatch(after.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql, /AUTOINCREMENT/);
  assert.deepEqual(dump(after), before);
  addedColumnsAreNull(after);
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'users_new'").get().n, 0);
  after.close();
});

test("a users table in a shape nobody expected is left alone, and the server does not start", () => {
  const file = newFile();
  const raw = new DatabaseSync(file);
  raw.exec("CREATE TABLE users (name TEXT, id INTEGER PRIMARY KEY, pass_hash TEXT NOT NULL)");
  raw.close();
  assert.throws(() => openDb(file, "DELETE"), /not in the shape expected/);
});

test("a database that has had ANALYZE run is rebuilt too: SQLite's own statistics are not the app's rows", () => {
  const file = newFile();
  oldDatabase(file, "DELETE");
  const raw = new DatabaseSync(file);
  raw.exec("ANALYZE");
  assert.ok(raw.prepare("SELECT COUNT(*) AS n FROM sqlite_stat1 WHERE tbl = 'users'").get().n > 0);
  const before = dump(raw);
  raw.close();
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  try {
    assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql, /AUTOINCREMENT/);
    assert.deepEqual(dump(db), googleEmailsBlanked(before));
    addedColumnsAreNull(db);
  } finally {
    db.close();
  }
});

test("space freed under the old code, before secure_delete, is written over the first time this code opens the file", () => {
  const file = newFile();
  oldDatabase(file, "DELETE");
  // As the old code left it: an old photo replaced, and a meal with its photo deleted.
  const big = (mark) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(mark.repeat(5000))]);
  const raw = new DatabaseSync(file);
  raw.exec("PRAGMA foreign_keys = ON; PRAGMA secure_delete = OFF;");
  // Both saved first, so neither freed photo's pages are taken again by the other.
  const kept = raw.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-11-30', 'a', 'photo', ?)").run(big("REPLACED-PHOTO-CCC")).lastInsertRowid;
  const gone = raw.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-11-30', 'b', 'photo', ?)").run(big("DELETED-MEAL-PHOTO-FFF")).lastInsertRowid;
  raw.prepare("UPDATE meals SET thumb = x'ffd8ff00' WHERE id = ?").run(kept);
  raw.prepare("DELETE FROM meals WHERE id = ?").run(gone);
  raw.close();
  const holds = (mark) => fs.readFileSync(file).includes(Buffer.from(mark));
  assert.ok(holds("REPLACED-PHOTO-CCC") && holds("DELETED-MEAL-PHOTO-FFF"), "the old code left them in the file");

  quietly(() => openDb(file, "DELETE").close());
  assert.equal(holds("REPLACED-PHOTO-CCC"), false);
  assert.equal(holds("DELETED-MEAL-PHOTO-FFF"), false);
});

test("a VACUUM that fails is logged, and the server starts anyway", () => {
  const said = [];
  vacuum({ exec: () => { throw new Error("database is locked"); } }, (line) => said.push(line));
  assert.deepEqual(said, ["VACUUM failed, so the file's unused space may still hold deleted data: database is locked"]);
});

// ---------- no Google address in the file ----------

/**
 * Fills `file`, already opened once by openDb, with 1,500 Google accounts whose addresses were given in
 * turn and one in 18 then made much longer, which splits the full pages they are on. The same rows in the
 * same order each time, so the pages split at the same places each time.
 */
function splitByAddresses(file) {
  openDb(file, "DELETE").close();
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; BEGIN");
  const user = db.prepare("INSERT INTO users (id, name, pass_hash) VALUES (?, ?, '')");
  const link = db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', ?, ?, ?)");
  const change = db.prepare("UPDATE identities SET email = ? WHERE user_id = ?");
  const address = (i, length) => `p${i}.${"x".repeat(length)}@gmail.com`;
  for (let i = 1; i <= 1500; i++) {
    user.run(i, `u${i}`);
    link.run(`1${String((i * 7919) % 1000003).padStart(20, "0")}${"7".repeat((i * 13) % 14)}`, i, address(i, (i * 7) % 14));
  }
  for (let i = 1; i <= 1500; i += 18) change.run(address(i, 220), i);
  db.exec("COMMIT");
  return db;
}
const addressesIn = (file) => new Set(fs.readFileSync(file, "latin1").match(/p\d+\.x*@gmail\.com/g)).size;
const BLANKED = "Google addresses no longer kept: blanked on 1500 linked accounts and 0 half-finished sign-ups.";

test("a start that blanks Google addresses leaves none anywhere in the database file, and writes the file over once", () => {
  const file = newFile();
  splitByAddresses(file).close();
  // On a copy, the rows blanked and the file not written over: the accounts above are a case where that matters.
  const copy = `${file}.copy`;
  fs.copyFileSync(file, copy);
  const only = new DatabaseSync(copy);
  only.exec("PRAGMA secure_delete = ON; UPDATE identities SET email = ''");
  only.close();
  assert.ok(addressesIn(copy) > 0, "the pages were not split as this test needs");

  const said = quietly(() => openDb(file, "DELETE").close());
  assert.equal(addressesIn(file), 0);
  assert.equal(said[0], BLANKED);
  assert.match(said[1], /^Wrote the database file over \(VACUUM\)/);
  assert.equal(said.length, 2, said.join("\n"));
  assert.deepEqual(quietly(() => openDb(file, "DELETE").close()), [], "the next start writes nothing over");
});

test("a start stopped after blanking the Google addresses and before writing the file over is finished by the next one", () => {
  const file = newFile();
  const old = splitByAddresses(file);
  // As that start leaves it: the rows blanked, and the file marked as owed a VACUUM in the same transaction.
  old.exec("BEGIN; UPDATE identities SET email = ''; PRAGMA user_version = 1; COMMIT");
  old.close();
  assert.ok(addressesIn(file) > 0);
  const said = quietly(() => openDb(file, "DELETE").close());
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0], /^Wrote the database file over \(VACUUM\)/);
  assert.equal(addressesIn(file), 0);
  assert.deepEqual(quietly(() => openDb(file, "DELETE").close()), []);
});

test("when the VACUUM fails, the file is still marked as owed one, and a VACUUM that works clears the mark", () => {
  const db = openDb(":memory:");
  const owed = () => db.prepare("PRAGMA user_version").get().user_version;
  oweRewrite(db);
  rewriteFile({ exec: (sql) => { if (sql === "VACUUM") throw new Error("disk full"); return db.exec(sql); } }, () => {});
  assert.equal(owed(), 1);
  rewriteFile(db, () => {});
  assert.equal(owed(), 0);
  db.close();
});

// ---------- the birth year in place of the birth date (2026-12-22) ----------

/** A database as the code before the birth year left it: `users` holds these birth dates, by name. */
function withBirthDates(file, dates, journalMode = "DELETE") {
  openDb(file, journalMode).close();
  const db = new DatabaseSync(file);
  db.exec("ALTER TABLE users DROP COLUMN birth_year; ALTER TABLE users ADD COLUMN birth_date TEXT");
  const add = db.prepare("INSERT INTO users (name, pass_hash, sex, birth_date) VALUES (?, 'x', 'female', ?)");
  db.exec("BEGIN");
  for (const [name, date] of Object.entries(dates)) add.run(name, date);
  db.exec("COMMIT");
  return db;
}
const columnsOf = (db) => db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
const birthYears = (db) => Object.fromEntries(db.prepare("SELECT name, birth_year FROM users ORDER BY id").all().map((u) => [u.name, u.birth_year]));
const DATES = { Ann: "1985-03-14", Bo: null, Cy: "1900-01-01", Di: "2008-12-31" };
const YEARS = { Ann: 1985, Bo: null, Cy: 1900, Di: 2008 };

for (const journalMode of ["WAL", "DELETE"]) {
  test(`a start keeps only the year of each birth date, and the next start changes nothing (${journalMode})`, () => {
    const file = newFile();
    withBirthDates(file, DATES, journalMode).close();
    let db;
    const said = quietly(() => (db = openDb(file, journalMode)));
    assert.equal(said[0], "Kept only the year of 3 birth dates.");
    assert.equal(said.length, 2, said.join("\n"));
    assert.ok(!columnsOf(db).includes("birth_date"), "no column is left behind");
    assert.deepEqual(birthYears(db), YEARS);
    assert.deepEqual(db.prepare("SELECT DISTINCT sex, pass_hash FROM users").all().map((u) => ({ ...u })), [{ sex: "female", pass_hash: "x" }], "nothing else changed");
    db.close();
    assert.deepEqual(quietly(() => (db = openDb(file, journalMode))), []);
    assert.deepEqual(birthYears(db), YEARS);
    db.close();
  });
}

test("one start of a database from before both takes out the Google addresses, then the birth dates, and the next start changes nothing", () => {
  const file = newFile();
  const old = withBirthDates(file, DATES);
  old.exec(`INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', 'g-ann', 1, 'ann@gmail.example'), ('apple', 'a-bo', 2, 'bo@apple.example')`);
  old.close();
  let db;
  const said = quietly(() => (db = openDb(file, "DELETE")));
  // The file is written over last, once both are out of the rows.
  assert.deepEqual(said.slice(0, 2), ["Google addresses no longer kept: blanked on 1 linked accounts and 0 half-finished sign-ups.", "Kept only the year of 3 birth dates."]);
  assert.match(said[2], /^Wrote the database file over \(VACUUM\)/);
  assert.equal(said.length, 3, said.join("\n"));
  const state = () => [birthYears(db), db.prepare("SELECT provider, subject, user_id, email FROM identities ORDER BY user_id").all().map((r) => ({ ...r }))];
  const after = [YEARS, [{ provider: "google", subject: "g-ann", user_id: 1, email: "" }, { provider: "apple", subject: "a-bo", user_id: 2, email: "bo@apple.example" }]];
  assert.deepEqual(state(), after);
  assert.ok(!columnsOf(db).includes("birth_date"));
  db.close();
  assert.ok(!fs.readFileSync(file, "latin1").includes("ann@gmail.example"));
  assert.deepEqual(quietly(() => (db = openDb(file, "DELETE"))), []);
  assert.deepEqual(state(), after);
  db.close();
});

test("no birth date is left anywhere in the database file, whatever a page kept of one", () => {
  // Enough accounts, of enough lengths, that SQLite splits pages; the date's own bytes are looked for.
  const dates = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => ["n".repeat(1 + (i % 40)) + i, `19${50 + (i % 49)}-0${1 + (i % 9)}-${10 + (i % 19)}`]));
  const file = newFile();
  withBirthDates(file, dates).close();
  const found = () => (fs.readFileSync(file, "latin1").match(/19\d\d-0\d-[12]\d/g) ?? []).length;
  assert.ok(found() >= 3000);
  quietly(() => openDb(file, "DELETE").close());
  assert.equal(found(), 0);
});

test("a birth date saved by older code after a rollback is changed to its year, over the year kept before", () => {
  const file = newFile();
  withBirthDates(file, DATES).close();
  quietly(() => openDb(file, "DELETE").close());
  // The older code's start adds its column again, empty, and Bo and Ann save their plans in it.
  const old = new DatabaseSync(file);
  old.exec("ALTER TABLE users ADD COLUMN birth_date TEXT; UPDATE users SET birth_date = '1971-07-08' WHERE name IN ('Ann', 'Bo')");
  old.close();
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  assert.deepEqual(birthYears(db), { ...YEARS, Ann: 1971, Bo: 1971 });
  assert.ok(!columnsOf(db).includes("birth_date"));
  db.close();
});

test("a start killed at any step of keeping the years loses none, and the next start finishes", () => {
  // Each run is a process of its own, killed in keepBirthYears just before the step named. A one-page
  // cache makes SQLite write changed pages to the file before the commit, so the first is killed
  // with the file half changed and its journal beside it.
  const script = path.join(tmpDir, "killed.mjs");
  fs.writeFileSync(script, `
    import { DatabaseSync } from "node:sqlite";
    import { keepBirthYears } from ${JSON.stringify(new URL("../server/db.js", import.meta.url).href)};
    const [file, step] = process.argv.slice(2);
    const db = new DatabaseSync(file);
    db.exec("PRAGMA secure_delete = ON; PRAGMA cache_size = 1; ALTER TABLE users ADD COLUMN birth_year INTEGER");
    const die = () => process.kill(process.pid, "SIGKILL");
    if (step === "in the update") {
      db.function("die_at_the_last", (id) => { if (id === 3000) die(); return id; });
      db.exec("CREATE TEMP TRIGGER die AFTER UPDATE ON main.users BEGIN SELECT die_at_the_last(NEW.id); END");
    }
    keepBirthYears({
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => { if (sql.startsWith(step)) die(); return db.exec(sql); },
    }, () => {});
    console.log("not killed");
  `);
  const dates = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`n${i}`, `${1950 + (i % 49)}-06-15`]));
  for (const step of ["in the update", "VACUUM", "ALTER TABLE users DROP"]) {
    const file = newFile();
    withBirthDates(file, dates).close();
    const run = spawnSync(process.execPath, [script, file, step], { encoding: "utf8" });
    assert.notEqual(run.status, 0, `${step}: ${run.stderr}`);
    assert.ok(!run.stdout.includes("not killed"), step);
    assert.equal(fs.existsSync(`${file}-journal`), step === "in the update", `${step}: ${run.stderr}`);
    let db;
    quietly(() => (db = openDb(file, "DELETE")));
    assert.deepEqual(birthYears(db), Object.fromEntries(Object.entries(dates).map(([name, d]) => [name, Number(d.slice(0, 4))])), step);
    assert.ok(!columnsOf(db).includes("birth_date"), step);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok", step);
    db.close();
  }
});

test("when the file cannot be written over, the emptied column waits for the next start", () => {
  const db = withBirthDates(newFile(), DATES);
  db.exec("ALTER TABLE users ADD COLUMN birth_year INTEGER");
  const said = [];
  const noVacuum = { prepare: (sql) => db.prepare(sql), exec: (sql) => { if (sql === "VACUUM") throw new Error("disk full"); return db.exec(sql); } };
  assert.equal(keepBirthYears(noVacuum, (line) => said.push(line)), false);
  assert.match(said[1], /^VACUUM failed, .*disk full$/);
  assert.equal(db.prepare("SELECT COUNT(birth_date) AS n FROM users").get().n, 0, "no date is left in it");
  assert.deepEqual(birthYears(db), YEARS);
  assert.equal(keepBirthYears(db, () => {}), true);
  assert.ok(!columnsOf(db).includes("birth_date"));
  assert.deepEqual(birthYears(db), YEARS);
  db.close();
});

test("a start waits for a lock another process holds, from its first statement on", async () => {
  const file = newFile();
  quietly(() => openDb(file, "DELETE").close());
  // Held by another thread, as this one stands still while it waits: 700 ms, of the 5 seconds a start waits.
  const holder = new Worker(`
    const { DatabaseSync } = require("node:sqlite");
    const { parentPort, workerData } = require("node:worker_threads");
    const db = new DatabaseSync(workerData);
    db.exec("BEGIN EXCLUSIVE");
    parentPort.postMessage("held");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, 700);
  `, { eval: true, workerData: file });
  const gone = new Promise((resolve) => holder.once("exit", resolve));
  await new Promise((resolve, reject) => holder.once("message", resolve).once("error", reject));
  const db = openDb(file, "DELETE");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
  db.close();
  await gone;
});

test("ai_spend starts with the spend already in ai_calls, copied once and never again", () => {
  const file = newFile();
  oldDatabase(file, "DELETE");
  const raw = new DatabaseSync(file);
  raw.exec("INSERT INTO ai_calls (user_id, utc_day) VALUES (1, '2026-11-28')"); // a call that has no tokens
  raw.close();
  const spent = (db) => db.prepare("SELECT utc_day, model, input_tokens, output_tokens, extra FROM ai_spend ORDER BY id").all().map((r) => ({ ...r }));
  const expected = [
    { utc_day: "2026-11-29", model: "claude-opus-5-5", input_tokens: 2000, output_tokens: 500, extra: null },
    { utc_day: "2026-11-30", model: "claude-sonnet-5-5", input_tokens: 2000, output_tokens: 500, extra: 1 },
  ];
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  assert.deepEqual(spent(db), expected);
  // Calls recorded since, in ai_calls alone, are never copied by a later start.
  db.exec("INSERT INTO ai_calls (user_id, utc_day, model, input_tokens, output_tokens) VALUES (1, '2026-12-01', 'claude-opus-5-5', 9, 9)");
  db.close();
  db = openDb(file, "DELETE");
  assert.deepEqual(spent(db), expected, "a second start adds nothing");
  db.close();
  const fresh = openDb(":memory:");
  assert.equal(fresh.prepare("SELECT COUNT(*) AS n FROM ai_spend").get().n, 0, "a new database starts with none");
});

test("the day's sign-up count starts from the accounts already made, the first time only", () => {
  const file = newFile();
  oldDatabase(file, "DELETE"); // accounts made on 2026-11-29, 2026-11-30 and 2026-12-01
  const days = (db) => db.prepare("SELECT day, n FROM signup_days ORDER BY day").all().map((r) => [r.day, r.n]);
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  assert.deepEqual(days(db), [["2026-11-29", 1], ["2026-11-30", 1], ["2026-12-01", 1]]);
  db.exec("DELETE FROM users WHERE id = 5"); // the account made on 2026-12-01
  db.close();
  db = openDb(file, "DELETE");
  assert.deepEqual(days(db), [["2026-11-29", 1], ["2026-11-30", 1], ["2026-12-01", 1]], "a later start counts nothing again, and a deletion takes nothing back");
  db.close();
});

test("a start raises a day's sign-up count to the accounts that exist for it, and never lowers or doubles it", () => {
  const file = newFile();
  oldDatabase(file, "DELETE"); // accounts made on 2026-11-29, 2026-11-30 and 2026-12-01
  const days = (db) => db.prepare("SELECT day, n FROM signup_days ORDER BY day").all().map((r) => [r.day, r.n]);
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  db.exec("DELETE FROM users WHERE id = 5"); // made 2026-12-01, deleted: its count stays
  // Three accounts made by code that knew nothing of signup_days (a rollback), one of them on a day with no row.
  db.exec("INSERT INTO users (name, pass_hash, created_at) VALUES ('Back1', '', '2026-12-01 10:00:00'), ('Back2', '', '2026-12-03 10:00:00'), ('Back3', '', '2026-12-01 11:00:00')");
  db.close();
  db = openDb(file, "DELETE");
  assert.deepEqual(days(db), [["2026-11-29", 1], ["2026-11-30", 1], ["2026-12-01", 2], ["2026-12-03", 1]], "raised to the two that exist for 12-01 (the one deleted had counted 1, so a deletion alone never lowers it)");
  db.close();
  db = openDb(file, "DELETE");
  assert.deepEqual(days(db), [["2026-11-29", 1], ["2026-11-30", 1], ["2026-12-01", 2], ["2026-12-03", 1]], "another start changes nothing");
  db.close();
});

test("photos saved before their tags existed are tagged at start, in batches, once", () => {
  const file = newFile();
  oldDatabase(file, "DELETE"); // meal 10 has a photo, meal 11 has none
  const raw = new DatabaseSync(file);
  const add = raw.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-11-30', 'p', 'photo', ?)");
  for (let i = 0; i < 5; i++) add.run(Buffer.from([0xff, 0xd8, 0xff, i]));
  raw.close();
  const tagsOf = (db) => db.prepare("SELECT m.id, m.thumb, t.v FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id ORDER BY m.id").all();
  let db;
  const said = quietly(() => (db = openDb(file, "DELETE")));
  try {
    assert.ok(said.some((l) => /^Tagged 6 meal photos for their addresses in \d+ ms\.$/.test(l)), said.join("\n"));
    for (const { id, thumb, v } of tagsOf(db)) assert.equal(v, thumb ? photoTag(thumb) : null, `meal ${id}`);
    assert.equal(tagPhotos(db), 0, "nothing is left to tag");
    // In batches: taken off again and tagged two at a time, every one is reached.
    db.exec("DELETE FROM photo_tags");
    const lines = [];
    assert.equal(tagPhotos(db, 2, (l) => lines.push(l)), 6);
    for (const { id, thumb, v } of tagsOf(db)) assert.equal(v, thumb ? photoTag(thumb) : null, `meal ${id}`);
    assert.equal(lines.length, 1);
  } finally {
    db.close();
  }
  assert.deepEqual(quietly(() => openDb(file, "DELETE").close()), [], "a later start tags nothing and says nothing");
});

test("a photo changed by code that knows no tags loses its tag, and the next start tags it again", () => {
  // The previous version of the code, run on this database after a rollback, writes meals.thumb
  // and nothing else. A wrong tag left behind would make the photo answer 404 for ever.
  const file = newFile();
  let db = openDb(file, "DELETE");
  const tagsOf = () => db.prepare("SELECT m.id, m.thumb, t.v FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id ORDER BY m.id").all();
  try {
    db.exec("INSERT INTO users (name, pass_hash) VALUES ('Ann', 'x')");
    const add = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-11-30', 'p', 'photo', ?)");
    for (let i = 0; i < 3; i++) add.run(Buffer.from([0xff, 0xd8, 0xff, i]));
    assert.equal(tagPhotos(db, 100, () => {}), 3);
    // What the old code does: replace one photo, take one off, and touch a title only.
    db.prepare("UPDATE meals SET thumb = ? WHERE id = 1").run(Buffer.from([0xff, 0xd8, 0xff, 9]));
    db.exec("UPDATE meals SET thumb = NULL WHERE id = 2");
    db.exec("UPDATE meals SET title = 'q' WHERE id = 3");
    const after = tagsOf();
    assert.equal(after[0].v, null, "the replaced photo has no tag, not the old one");
    assert.equal(after[1].v, null, "the photo taken off has no tag");
    assert.equal(after[2].v, photoTag(after[2].thumb), "a meal whose photo was not touched keeps its tag");
  } finally {
    db.close();
  }
  quietly(() => (db = openDb(file, "DELETE")));
  try {
    for (const { id, thumb, v } of tagsOf()) assert.equal(v, thumb ? photoTag(thumb) : null, `meal ${id}`);
  } finally {
    db.close();
  }
});

test("deleting a meal finds its comparisons by an index", () => {
  // What ON DELETE SET NULL runs for every meal deleted. Without the index it reads every comparison.
  const plan = openDb(":memory:").prepare("EXPLAIN QUERY PLAN UPDATE comparisons SET meal_id = NULL WHERE meal_id = ?").all(1);
  assert.match(plan.map((r) => r.detail).join(" "), /USING (COVERING )?INDEX comparisons_meal/);
});

test("the host is told about an admin id that no account has", () => {
  const db = openDb(":memory:");
  db.exec("INSERT INTO users (name, pass_hash) VALUES ('Ann', 'x'), ('Bo', 'x')");
  assert.deepEqual(setAdmins(db, [1, 7, 2]), [7]);
  assert.deepEqual(db.prepare("SELECT id, role FROM users ORDER BY id").all().map((r) => [r.id, r.role]), [[1, "admin"], [2, "admin"]]);
  assert.deepEqual(setAdmins(db, []), []);
});

// ---------- what is left behind when an account is deleted ----------

/**
 * The tables whose rows would outlive a deleted account. A table is taken with the account
 * when it has a cascading key to users, or to a table that is itself taken. A key to users
 * that does not cascade would leave rows behind (or stop the delete), so it is listed too.
 */
function leftBehind(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
  const keys = Object.fromEntries(tables.map((t) => [t, db.prepare(`PRAGMA foreign_key_list("${t}")`).all()]));
  const taken = new Set(["users"]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tables) {
      if (!taken.has(t) && keys[t].some((k) => k.on_delete === "CASCADE" && taken.has(k.table))) {
        taken.add(t);
        grew = true;
      }
    }
  }
  const loose = tables
    .flatMap((t) => keys[t].filter((k) => k.table === "users" && k.on_delete !== "CASCADE").map((k) => `${t}.${k.from} (${k.on_delete})`));
  return { kept: tables.filter((t) => !taken.has(t)), loose }; // users is the account itself, so never "kept"
}

// Tables that are not taken with an account (users aside), each with the reason it is safe.
const NOT_TAKEN = {
  pending_signups: "no user id: a Google or Apple sign-up not yet finished. Deleting an account removes the ones for its Google or Apple account (deleteAccountRows, server/db.js)",
  ai_spend: "no person on it, on purpose: what AI calls cost, kept after the account goes",
  sqlite_sequence: "SQLite's own: the highest id handed out, which is what stops ids being reused",
  signup_days: "no person on it, on purpose: how many accounts were made each day, which the sign-up cap must still count after an account goes",
  outside_misses: "no person on it, on purpose: a barcode the outside food databases did not know, and when they were asked",
  mail_days: "no person on it, on purpose: how many emails were sent each UTC day, which the daily cap on email reads (issue #5)",
  off_products: "no person on it, on purpose: Open Food Facts' products, cached for everyone (issue #120); a person's correction of one is their own row in products",
  ai_program: "no person on it, on purpose: the free AI program's numbers, one row, and when it started (issue #65)",
  photo_deletes: "no person on it, on purpose: the random names of photos in Blob Storage waiting to be deleted, which must outlive the deleted account that queued them (issue #138)",
  deletion_records: "on purpose: a deleted account's number and the UTC time of its deletion, and nothing else, waiting to be recorded beside the backups so that a backup put back can have the deletion redone (issue #258). A row goes once stored, normally within seconds, or after 120 days unstored",
};

test("every table that holds a person's data goes with their account, or is listed with the reason it need not", () => {
  const db = openDb(":memory:");
  const { kept, loose } = leftBehind(db);
  assert.deepEqual(loose, [], "a key to users that does not cascade");
  for (const t of kept) assert.ok(Object.hasOwn(NOT_TAKEN, t), `${t} would outlive a deleted account: give it a cascading key to users, or add it to NOT_TAKEN with the reason`);
  for (const t of Object.keys(NOT_TAKEN)) {
    assert.ok(kept.includes(t), `${t} is listed in NOT_TAKEN but is taken with the account (or no longer exists): take it off the list`);
  }
  // products.user_id may be empty: those are the catalogue rows from USDA, which belong to
  // nobody (Open Food Facts' are in off_products). The rows with a user_id cascade.
  assert.equal(db.prepare("PRAGMA table_info(products)").all().find((c) => c.name === "user_id").notnull, 0);

  // A new table of a person's data that is not taken with the account fails it.
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), text TEXT)");
  db.exec("CREATE TABLE photos (id INTEGER PRIMARY KEY, owner TEXT)");
  assert.deepEqual(leftBehind(db), { kept: ["ai_program", "ai_spend", "deletion_records", "mail_days", "notes", "off_products", "outside_misses", "pending_signups", "photo_deletes", "photos", "signup_days", "sqlite_sequence"], loose: ["notes.user_id (NO ACTION)"] });
});

test("ai_spend is only ever added to", () => {
  const db = openDb(":memory:");
  db.exec("INSERT INTO ai_spend (utc_day, model, input_tokens, output_tokens) VALUES ('2026-12-01', 'claude-opus-5-5', 2000, 500)");
  assert.throws(() => db.exec("UPDATE ai_spend SET input_tokens = 0"), /only ever added to/);
  assert.throws(() => db.exec("DELETE FROM ai_spend"), /only ever added to/);
  assert.equal(db.prepare("SELECT input_tokens FROM ai_spend").get().input_tokens, 2000);
});

// ---------- putting a backup back ----------

const script = fileURLToPath(new URL("../scripts/redo-deletions.mjs", import.meta.url));
/** Runs scripts/redo-deletions.mjs: its exit code, what it printed, and what it printed as an error. */
function redo(...args) {
  const run = spawnSync(process.execPath, ["--no-warnings", script, ...args.map(String)], { encoding: "utf8" });
  return { code: run.status, out: run.stdout, err: run.stderr };
}
/**
 * A backup and a copy of the live database. The backup was taken when ids 1 to 3 had been
 * handed out: Ann (1, an admin), Bo (2, with a meal) and Cy (3). Since then Di (4) and Ed (5)
 * signed up, and Bo and Ed deleted their accounts.
 */
function restoreFiles() {
  const backup = newFile();
  const live = newFile();
  const made = (file, names, then) => {
    const db = openDb(file, "DELETE");
    for (const name of names) db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name);
    db.exec(then);
    db.close();
  };
  made(backup, ["Ann", "Bo", "Cy"], "UPDATE users SET role = 'admin' WHERE id = 1; INSERT INTO meals (user_id, day, title, source) VALUES (2, '2026-12-01', 'Bo lunch', 'manual')");
  made(live, ["Ann", "Bo", "Cy", "Di", "Ed"], "UPDATE users SET role = 'admin' WHERE id = 1; DELETE FROM users WHERE id IN (2, 5)");
  return { backup, live };
}
// Whole words only: the script's messages carry paths, and mkdtemp ends this folder's name in six
// random letters and digits, which now and then spell "Ed" or "Bo" (about 1 run in 200).
const NAMES = /\b(?:Ann|Bo|Cy|Di|Ed)\b/;

test("redo-deletions deletes accounts again in a backup, and no id handed out since is handed out again", () => {
  const { backup, live } = restoreFiles();
  const done = redo(backup, live, 2, 5);
  assert.equal(done.code, 0, done.err);
  assert.equal(
    done.out,
    "Deleted again: 1 (id 2).\nWarning: id 5 was not in this backup, so there was nothing to delete.\n" +
      "Half-finished Google sign-ups removed: 0.\nThe next account made will be id 6.\n" +
      "Written over (VACUUM), so nothing deleted is left in the file.\n",
  );
  assert.doesNotMatch(done.out + done.err, NAMES, "ids and counts only, never a name");
  const db = openDb(backup, "DELETE");
  try {
    assert.deepEqual(db.prepare("SELECT id FROM users ORDER BY id").all().map((u) => u.id), [1, 3]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, 0, "Bo's meal went with Bo");
    assert.equal(Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES ('New', 'x')").run().lastInsertRowid), 6);
  } finally {
    db.close();
  }
  // With no copy of the live database, the counter goes only as far as the highest id named.
  const bare = newFile();
  openDb(bare, "DELETE").close();
  const alone = redo(bare, "-", 9);
  assert.equal(alone.code, 0, alone.err);
  assert.match(alone.out, /^Deleted again: 0\.\nWarning: id 9 was not in this backup, so there was nothing to delete\.\nHalf-finished Google sign-ups removed: 0\.\nThe next account made will be id 10\.\nWritten over \(VACUUM\), so nothing deleted is left in the file\.\n$/);
});

/**
 * A restore with no live database, from the list kept beside the backups (issue #258). The backup
 * was taken when ids 1 to 4 had been handed out: Ann (1, an admin), Bo (2, with a meal), Cy (3) and
 * Dee (4), who had already deleted her account. Since then Ed (5) and Fay (6) signed up, and Bo and
 * Fay deleted theirs. The live site's own queue is stored as the app stores it (makeDeletionRecords),
 * and the names it stored are the list, with a duplicate of Bo's, as a retry can leave.
 */
async function listedRestore() {
  const backup = newFile();
  const made = openDb(backup, "DELETE");
  for (const name of ["Ann", "Bo", "Cy", "Dee"]) made.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name);
  made.exec("UPDATE users SET role = 'admin' WHERE id = 1; INSERT INTO meals (user_id, day, title, source) VALUES (2, '2026-12-01', 'Bo lunch', 'manual')");
  deleteAccountRows(made, 4);
  made.exec("DELETE FROM deletion_records"); // Dee's record was stored before the backup was taken
  made.close();
  const live = openDb(":memory:");
  for (const name of ["Ann", "Bo", "Cy", "Dee", "Ed", "Fay"]) live.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name);
  for (const id of [4, 2, 6]) deleteAccountRows(live, id);
  const names = [];
  assert.deepEqual(await makeDeletionRecords({ db: live, write: async (name) => names.push(name), log: () => {} }).drain(), { stored: 3, failed: false });
  live.close();
  names.push(deletionRecordName(2, readDeletionRecordName(names[1]).at));
  return { backup, names, times: names.map((n) => readDeletionRecordName(n).at).sort() };
}

test("redo-deletions redoes the deletions on the list kept beside the backups, with no live database", async () => {
  // As az writes it in Git Bash or PowerShell 7 (UTF-8, here with Windows line ends), and as Windows
  // PowerShell 5.1's > writes it (UTF-16 with a byte order mark).
  const encodings = {
    "UTF-8": (text) => Buffer.from(text.replace(/\n/g, "\r\n")),
    "UTF-16": (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]),
  };
  for (const [encoding, encode] of Object.entries(encodings)) {
    const { backup, names, times } = await listedRestore();
    const list = path.join(tmpDir, `deleted-${encoding}.txt`);
    fs.writeFileSync(list, encode(`${names.join("\n")}\n\n`));
    const done = redo(backup, "-", "--list", list);
    assert.equal(done.code, 0, `${encoding}: ${done.err}`);
    assert.equal(
      done.out,
      `The list holds 4 records of 3 accounts, deleted from ${times[0]} to ${times.at(-1)}.\n` +
        "Deleted again: 1 (id 2).\nListed but not in this backup, so nothing to delete: 2.\n" +
        "Half-finished Google sign-ups removed: 0.\nThe next account made will be id 7.\n" +
        "Written over (VACUUM), so nothing deleted is left in the file.\n",
      encoding,
    );
    assert.doesNotMatch(done.out + done.err, NAMES, "ids, counts and times only, never a name");
    const db = openDb(backup, "DELETE");
    try {
      assert.deepEqual(db.prepare("SELECT id FROM users ORDER BY id").all().map((u) => u.id), [1, 3]);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, 0, "Bo's meal went with Bo");
      // The deletion redone is queued to be recorded again by the app started on this file.
      assert.deepEqual(db.prepare("SELECT account_id FROM deletion_records").all().map((r) => r.account_id), [2]);
      assert.equal(Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES ('New', 'x')").run().lastInsertRowid), 7, "no deleted id is handed out again");
    } finally {
      db.close();
    }
  }
});

test("redo-deletions refuses a list that is missing, empty or not a list of deletion records, or names an account it must not", async () => {
  const { backup, names } = await listedRestore();
  const untouched = fs.readFileSync(backup);
  const listOf = (text) => {
    const file = path.join(tmpDir, `list-${++files}.txt`);
    fs.writeFileSync(file, text);
    return file;
  };
  const refused = (result, why, what) => {
    assert.equal(result.code, 1, `${what}: ${result.out}${result.err}`);
    assert.match(result.err, /^Refused, nothing was changed: /, what);
    assert.match(result.err, why, what);
    assert.equal(result.out, "", what);
    assert.doesNotMatch(result.err, NAMES, `${what}: ids only, never a name`);
    assert.deepEqual(fs.readFileSync(backup), untouched, `${what}: the backup is as it was`);
  };
  refused(redo(backup, "-", "--list", path.join(tmpDir, "no-such-list.txt")), /the list .* does not exist, or is not a file/, "a mistyped list");
  refused(redo(backup, "-", "--list", listOf(" \n\r\n")), /the list names no deletion record\. An empty list most often means the listing failed/, "an empty list");
  refused(redo(backup, "-", "--list", listOf(`${names[0]}\ncalories-2026-12-01T02-25-32Z.db\n`)), /line 2 of the list is not the name of a deletion record/, "a backup's name in the list");
  refused(redo(backup, "-", "--list"), /usage/, "--list with no file");
  const good = listOf(names.join("\n"));
  refused(redo(backup, "-", "--list", good, "--list", good), /usage/, "--list twice");
  refused(redo(backup, "-", "--list", listOf(deletionRecordName(1, "2026-12-18T10:00:00Z"))), /id 1 is an admin in the backup/, "an admin on the list");
  // With a live copy, every listed account must be gone from it, as every named one must.
  const { live } = restoreFiles();
  refused(redo(backup, live, "--list", listOf(deletionRecordName(3, "2026-12-18T10:00:00Z"))), /id 3 is still in the live copy/, "a listed account still live");
});

test("a database made before 2026-12-01 gets the trigger that queues each deletion's record, after its users rebuild", () => {
  const file = newFile();
  oldDatabase(file, "DELETE");
  let db;
  quietly(() => (db = openDb(file, "DELETE")));
  try {
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'users'").all().map((t) => t.name), ["users_deleted"]);
    assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql, /AUTOINCREMENT/);
    assert.equal(deleteAccountRows(db, 5), true);
    assert.deepEqual(db.prepare("SELECT account_id FROM deletion_records").all().map((r) => r.account_id), [5]);
  } finally {
    db.close();
  }
});

test("redo-deletions refuses, changes nothing and exits with 1 when anything looks wrong", () => {
  const { backup, live } = restoreFiles();
  const untouched = fs.readFileSync(backup);
  const refused = (result, why, what) => {
    assert.equal(result.code, 1, what);
    assert.match(result.err, /^Refused, nothing was changed: /, what);
    assert.match(result.err, why, what);
    assert.equal(result.out, "", what);
    assert.doesNotMatch(result.err, NAMES, `${what}: ids only, never a name`);
    assert.deepEqual(fs.readFileSync(backup), untouched, `${what}: the backup is as it was`);
  };
  const nowhere = path.join(tmpDir, "no-such-backup.db");
  refused(redo(nowhere, live, 2, 5), /backup file .* does not exist/, "a mistyped backup");
  assert.equal(fs.existsSync(nowhere), false, "and no file was made in its place");
  const nolive = path.join(tmpDir, "no-such-live.db");
  refused(redo(backup, nolive, 2, 5), /live file .* does not exist/, "a mistyped live copy");
  assert.equal(fs.existsSync(nolive), false);
  refused(redo(backup, live, 1, 2, 5), /id 1 is an admin in the backup/, "an admin's id");
  refused(redo(live, backup, 2, 5), /handed out ids up to 5, the live copy only up to 3\. Are the two files the other way round\?/, "the files swapped");
  refused(redo(backup, live, 2, 3, 5), /id 3 is still in the live copy/, "an account that was not deleted");
  refused(redo(backup, live, 5), /id 2 is in the backup but not in the live copy.* Name it too/, "a deletion left off the list");
  refused(redo(backup, backup, 2), /the same file/, "one file given twice");
  refused(redo(tmpDir, live, 2, 5), /backup file .* is not a file \(a folder\?\)/, "a folder for the backup");
  const text = path.join(tmpDir, "notes.txt");
  fs.writeFileSync(text, "this is not a database ".repeat(100));
  refused(redo(backup, text, 2, 5), /live file is not this app's database/, "not a database");
  refused(redo(backup, live, "two"), /usage/, "an id that is not a number");
  refused(redo(backup), /usage/, "no live copy named");
});

// A copy of the live file made in the middle of a commit, with no journal beside it, can be torn:
// the users row gone and the person's meals still there. It can pass integrity_check (seen in the
// review of PR #238: 2 of 10 tears of an account deletion did), and the checks against the live
// copy look only at users, so before this the script accepted it and the meal went back live.
test("redo-deletions refuses a backup that is not a whole copy, and changes nothing", () => {
  const refusedAs = (backup, live, ids, why, what) => {
    const untouched = fs.readFileSync(backup);
    const result = redo(backup, live, ...ids);
    assert.equal(result.code, 1, `${what}: ${result.out}${result.err}`);
    assert.match(result.err, /^Refused, nothing was changed: the backup is not a whole copy/, what);
    assert.match(result.err, why, what);
    assert.equal(result.out, "", what);
    assert.doesNotMatch(result.err, NAMES, `${what}: ids only, never a name`);
    assert.deepEqual(fs.readFileSync(backup), untouched, `${what}: the backup is as it was`);
  };

  // Torn as in the review: Bo's users row is gone, his meal is not. With Bo absent from the
  // backup, nothing the live copy says about users is wrong, so only the orphan gives it away.
  const torn = restoreFiles();
  const raw = new DatabaseSync(torn.backup, { enableForeignKeyConstraints: false });
  raw.exec("DELETE FROM users WHERE id = 2");
  raw.close();
  refusedAs(torn.backup, torn.live, [5], /foreign_key_check finds 1 row whose owner is missing \(meals\)/, "an orphaned meal, the log's id named");
  refusedAs(torn.backup, torn.live, [2, 5], /foreign_key_check finds 1 row/, "an orphaned meal, its owner named too");
  refusedAs(torn.backup, "-", [2, 5], /foreign_key_check finds 1 row/, "an orphaned meal, no live copy");

  // A page of an index written over: the users table reads as before, integrity_check does not.
  const broken = restoreFiles();
  const plain = new DatabaseSync(broken.backup, { readOnly: true });
  const pageSize = plain.prepare("PRAGMA page_size").get().page_size;
  const { rootpage } = plain.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'meals_user_day'").get();
  plain.close();
  const fd = fs.openSync(broken.backup, "r+");
  fs.writeSync(fd, Buffer.alloc(pageSize), 0, pageSize, (rootpage - 1) * pageSize);
  fs.closeSync(fd);
  refusedAs(broken.backup, broken.live, [2, 5], /integrity_check says: /, "a damaged index");

  // A whole copy still passes.
  const whole = restoreFiles();
  assert.equal(redo(whole.backup, whole.live, 2, 5).code, 0);
});

// A torn copy can pass both checks above with a deleted person's meals and photos still in pages
// marked free, which neither check reads; the app's start and every later backup carry them on
// (review of PR #238, round 2). Bo deleted with secure_delete off leaves his meal's title in
// freed space too (here inside a page still in use), with no tear needed. A half-finished
// Google sign-up has no key to users at all, so a tear can leave one of a deleted account's.
test("redo-deletions writes the backup over, so nothing deleted is left in it, and clears half-finished sign-ups", () => {
  const { backup, live } = restoreFiles();
  const raw = new DatabaseSync(backup);
  raw.exec(`PRAGMA secure_delete = OFF; DELETE FROM users WHERE id = 2;
    INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at)
      VALUES ('h', 'google', 'sub-QXJ', 'qxj@example.com', 'Pending-QXJ', 1)`);
  raw.close();
  const holds = (text) => fs.readFileSync(backup).includes(Buffer.from(text));
  assert.ok(holds("Bo lunch") && holds("Pending-QXJ"), "the premise: both are in the file before");
  const read = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const one = (pragma) => Object.values(db.prepare(`PRAGMA ${pragma}`).get())[0];
      return {
        settings: ["page_size", "auto_vacuum", "encoding", "user_version", "application_id", "journal_mode"].map((p) => [p, one(p)]),
        free: one("freelist_count"),
        users: db.prepare("SELECT id FROM users ORDER BY id").all().map((u) => u.id),
        seq: db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get().seq,
        pending: db.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n,
      };
    } finally {
      db.close();
    }
  };
  const was = read(backup);

  const done = redo(backup, live, 2, 5);
  assert.equal(done.code, 0, done.err);
  assert.equal(holds("Bo lunch"), false, "Bo's meal is nowhere in the file's bytes");
  assert.equal(holds("Pending-QXJ"), false, "nor the half-finished sign-up");
  assert.match(done.out, /^Half-finished Google sign-ups removed: 1\.$/m);
  assert.doesNotMatch(done.out + done.err, NAMES);
  const now = read(backup);
  assert.deepEqual(now.settings, was.settings, "page size, auto_vacuum, encoding, versions and journal mode are kept");
  assert.equal(now.free, 0, "no free pages are left");
  assert.deepEqual(now.users, [1, 3]);
  assert.equal(now.seq, 5, "the id counter is the live copy's");
  assert.equal(now.pending, 0);
});

test("redo-deletions says loudly when it fails after it starts writing, and exits with 1", () => {
  const { backup, live } = restoreFiles();
  // Read-only: the checks read it, and the first write fails ("attempt to write a readonly database").
  fs.chmodSync(backup, 0o444);
  try {
    const failed = redo(backup, live, 2, 5);
    assert.equal(failed.code, 1, failed.out + failed.err);
    assert.match(failed.err, /^FAILED part-way \(before the final VACUUM\), so the backup may be part-changed: .*Do not put it back: download it again and start over\. .*check both before the next run\.\n$/);
    assert.equal(failed.out, "", "no line says it worked");
  } finally {
    fs.chmodSync(backup, 0o644);
  }
});

// A failure of the final VACUUM, after the deletions have committed. The backup holds about
// 4.4 MB of photos, past the default page cache (about 2 MB), so VACUUM's copy goes to a
// temporary file. Windows and Linux are made to fail in different ways:
// - Windows: SQLite takes its temp folder from TMP, else TEMP (GetTempPathW); both are pointed
//   at a folder that does not exist, and the temporary file cannot be made
//   ("unable to open database file").
// - Linux: SQLite takes the first writable folder among SQLITE_TMPDIR, TMPDIR, /var/tmp,
//   /usr/tmp, /tmp and the current folder, so /tmp is always found and no environment setting
//   fails the temporary file. Instead the child runs under `ulimit -f` set to the backup's own
//   size in 512-byte blocks (the unit of dash, Ubuntu's /bin/sh; Apple's bash 3.2 counts 1024,
//   so macOS is left out, and it is not known whether XNU enforces the limit). Node ignores
//   SIGXFSZ, so a write past the limit fails with EFBIG, which SQLite reports as "disk I/O
//   error". Every write before VACUUM lands inside the file and passes; VACUUM's rollback
//   journal beside the file goes past it, but only by about 10 KB: the journal holds the new
//   file's pages, so a fixture whose deletions freed more than two or three pages would fit
//   under the limit and the script would exit 0 (a loud failure of this test). The deleted
//   account here is tiny (one meal with no photo) on purpose, to keep the margin.
// The photos are tagged first, so openDb has nothing to rewrite and the failure can only be VACUUM's.
const vacuumFails = process.platform === "win32" || process.platform === "linux";
test("redo-deletions says loudly when VACUUM itself fails, after the deletions have committed", { skip: !vacuumFails && "VACUUM is made to fail with TMP and TEMP on Windows and with `ulimit -f` on Linux only: Apple's bash counts ulimit -f in 1024-byte blocks, and macOS has not been tried" }, () => {
  const { backup, live } = restoreFiles();
  const raw = new DatabaseSync(backup);
  const insert = raw.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (3, '2026-12-01', 'Cy photo', 'photo', ?)");
  for (let i = 0; i < 20; i++) insert.run(Buffer.alloc(220_000, i + 1)); // about 4.4 MB of photos
  tagPhotos(raw, 100, () => {});
  raw.close();
  const args = ["--no-warnings", script, backup, live, "2", "5"];
  let run;
  if (process.platform === "win32") {
    const nowhere = path.join(tmpDir, "no-such-temp-folder", "deeper");
    run = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, TMP: nowhere, TEMP: nowhere } });
  } else {
    // 512-byte blocks: dash's unit, which is what /bin/sh is on Ubuntu (CI).
    const blocks = Math.ceil(fs.statSync(backup).size / 512);
    run = spawnSync("/bin/sh", ["-c", `ulimit -f ${blocks} && exec "$@"`, "sh", process.execPath, ...args], { encoding: "utf8" });
  }
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const sqliteSays = process.platform === "win32" ? "unable to open database file" : "disk I/O error";
  assert.ok(
    run.stderr.startsWith(`FAILED part-way (during the final VACUUM), so the backup may be part-changed: ${sqliteSays}. Do not put it back`),
    run.stderr,
  );
  assert.match(run.stderr, /backup's own folder.*temp folder SQLite uses/);
  assert.doesNotMatch(run.stdout, /Written over/, "no line says it worked");
  // The failure is VACUUM's: the deletions had committed, and the file is whole.
  const after = new DatabaseSync(backup, { readOnly: true });
  try {
    assert.deepEqual(after.prepare("SELECT id FROM users ORDER BY id").all().map((u) => u.id), [1, 3]);
    assert.equal(after.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    after.close();
  }
  assert.deepEqual(fs.readdirSync(path.dirname(backup)).filter((f) => f.startsWith(path.basename(backup) + "-")), [], "no journal is left beside it");
});

// The journal is made beside the backup, so a folder where no file can be made fails the first
// write, long before VACUUM, and the message must not blame VACUUM's temporary copy. A folder
// that refuses new files is made with chmod; Windows ignores it (that would need icacls), and
// root ignores it, so the test skips on both. On macOS it is assumed to behave as on Linux (a
// folder without write permission takes no new file for a user who is not root); not run there.
test("redo-deletions says the failure came before the VACUUM when the backup's folder takes no new file", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "a folder that refuses new files cannot be made with chmod here (Windows, or root)" }, () => {
  const { backup, live } = restoreFiles();
  const folder = fs.mkdtempSync(path.join(tmpDir, "sealed-"));
  const inside = path.join(folder, "calories.db");
  fs.copyFileSync(backup, inside);
  fs.chmodSync(folder, 0o555);
  try {
    const run = redo(inside, live, 2, 5);
    assert.equal(run.code, 1, run.out + run.err);
    assert.match(run.err, /^FAILED part-way \(before the final VACUUM\), so the backup may be part-changed: /);
    assert.match(run.err, /backup's own folder \(its journal is made beside it\)/);
    assert.equal(run.out, "");
  } finally {
    fs.chmodSync(folder, 0o755);
  }
});

// ---------- deleted data is overwritten ----------

test("a deleted account's meal, photo and name are not left readable in the database file", async () => {
  const file = newFile();
  // DELETE, as on the live site: changes are written into the file itself, not a -wal file beside it.
  const db = openDb(file, "DELETE");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    let cookie = "";
    const send = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
      });
      cookie ||= res.headers.getSetCookie().find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
      return res.status;
    };
    const NAME = "Zebulon Quixote";
    const TITLE = "Marker-meal-title-QXZ";
    // A photo larger than a page, so it spills onto overflow pages, filled with its own marker.
    const PHOTO_MARK = "Marker-photo-bytes-JKV";
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(PHOTO_MARK.repeat(800))]);
    assert.equal(await send("POST", "/api/register", { name: NAME, password: "longenough", familyCode: "pancakes", ...BOXES }), 201);
    const item = { name: "Rice", portion: "", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 };
    const thumb = `data:image/jpeg;base64,${photo.toString("base64")}`;
    assert.equal(await send("POST", "/api/meals", { day: "2026-12-01", title: TITLE, source: "photo", items: [item], thumb }), 201);
    const holds = (text) => fs.readFileSync(file).includes(Buffer.from(text));
    assert.ok(holds(NAME) && holds(TITLE) && holds(PHOTO_MARK), "the markers are in the file to begin with");

    const log = console.log;
    console.log = () => {};
    try {
      assert.equal(await send("DELETE", "/api/me", { password: "longenough" }), 200);
    } finally {
      console.log = log;
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, 0);
    assert.equal(holds(TITLE), false, "the meal's title");
    assert.equal(holds(PHOTO_MARK), false, "the photo's bytes");
    assert.equal(holds(NAME), false, "the account's name");
  } finally {
    server.close();
    db.close();
  }
});
