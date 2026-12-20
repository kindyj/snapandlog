// The size of the whole database (issue #93): how it is measured, what a full database refuses,
// and everything it still does.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";
import { dbSize, makeSizeGuard } from "../server/dbsize.js";
import { fakeGoogle } from "../server/google.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const FULL =
  "Snap and Log has run out of storage space, so nothing new can be saved right now. " +
  "Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it.";
const NO_ACCOUNTS = "Snap and Log has run out of storage space, so it cannot take new accounts right now. Please try again later.";
const BIGGER_MEAL =
  "Snap and Log has run out of storage space, and this change would make the meal bigger. " +
  "Save it with no more text, no more foods and no bigger photo than it had.";
const DISK_FULL =
  "The server's disk is full, so nothing can be saved, changed or deleted right now. " +
  "What is already saved is still there. Please try again later.";
const WRITE_FAILED =
  "The server could not write to its disk, so this was not saved. What is already saved is still there. Please try again later.";

/** A JPEG thumbnail of exactly `bytes` bytes, as the page sends it. Only its first bytes are checked. */
const photo = (bytes) =>
  "data:image/jpeg;base64," + Buffer.concat([Buffer.from("ffd8ff", "hex"), crypto.randomBytes(bytes - 3)]).toString("base64");
const rice = { name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 };
const meal = (over = {}) => ({ day: "2026-12-01", title: "Lunch", source: "photo", items: [rice], ...over });
const numbers = (over = {}) => ({
  name: "Peanut butter", kcal_100g: 588, protein_100g: 25, carbs_100g: 20, fat_100g: 50, source: "label", ...over,
});
const OWN_BARCODE = "051500255162";
const NEW_BARCODE = "036000291452";
const STORE_BARCODE = "41234567890" + (() => { // a store's own number (a UPC-A starting 4), with its check digit
  const padded = "41234567890".padStart(13, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
})();
/** An outside food database that knows every barcode, and is not held to the lookup limits. */
const knowsEverything = Object.assign(
  async () => ({ name: "Store bread", brand: "", kcal_100g: 250, protein_100g: 8, carbs_100g: 50, fat_100g: 3, serving_g: null, serving_text: "", unit: "g", source: "off" }),
  { free: true },
);
const password = "longenough";
/** Exactly what hashPassword wrote before 2026-12-01, which sign-in replaces with a new hash. */
const oldHash = (pw) => {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.scryptSync(pw, salt, 32).toString("hex")}`;
};

/** Runs `fn` with the server's log lines kept rather than printed. Answers what was said. */
async function quietly(fn) {
  const said = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...parts) => said.push(parts.join(" "));
  try {
    await fn(said);
  } finally {
    Object.assign(console, keep);
  }
  return said;
}

/** A server on `db`. Several can share one database, as one site before and after it fills. */
async function serve(db, limits = {}, more = {}) {
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
    google: fakeGoogle, publicUrl: "https://app.example", limits, ...more,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** One person's browser: it keeps its cookies by name and path, and can talk to any of the servers. */
function browser() {
  const jar = new Map();
  const send = async (base, method, url, body) => {
    const pathname = url.split("?")[0];
    const cookie = [...jar.values()]
      .filter((c) => pathname === c.path || pathname.startsWith(c.path === "/" ? "/" : `${c.path}/`))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const res = await fetch(base + url, {
      method,
      redirect: "manual",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const name = pair.slice(0, pair.indexOf("="));
      const path = attrs.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      if (attrs.includes("Max-Age=0")) jar.delete(`${name} ${path}`);
      else jar.set(`${name} ${path}`, { name, value: pair.slice(pair.indexOf("=") + 1), path });
    }
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, location: res.headers.get("location"), body: type.includes("json") ? await res.json() : null };
  };
  /** Goes to "Google" and comes back as the Google account `who`. Answers where the app sends the browser. */
  /** The Cookie header this browser would send to `pathname`. */
  send.cookieFor = (pathname) => [...jar.values()].filter((c) => c.path === "/" || pathname.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join("; ");
  send.google = async (base, who, { link = false, del = false } = {}) => {
    const start = await send(base, del || link ? "POST" : "GET", del ? "/auth/google/delete" : link ? "/auth/google/link" : "/auth/google");
    if (!start.location?.startsWith("https://app.example/auth/google/callback?")) return start.location;
    const state = new URL(start.location).searchParams.get("state");
    return (await send(base, "GET", `/auth/google/callback?${new URLSearchParams({ code: who, state })}`)).location;
  };
  return send;
}

/**
 * A POST whose headers go now and whose body goes only at `send()`, as from a slow phone: the
 * server has run every check made before the body is read by the time the body arrives.
 */
function heldPost(base, cookie, pathname, body) {
  const data = Buffer.from(JSON.stringify(body));
  let req;
  const status = new Promise((resolve, reject) => {
    req = http.request(new URL(pathname, base), {
      method: "POST", headers: { "Content-Type": "application/json", "Content-Length": data.length, cookie },
    }, (res) => res.resume().on("end", () => resolve(res.statusCode)));
    req.on("error", reject);
  });
  req.flushHeaders();
  return { send: () => req.end(data), status };
}

const signUp = async (who, base, name) => {
  const res = await who(base, "POST", "/api/register", { name, password, familyCode: "pancakes", ...BOXES });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.user.id;
};
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
/** Gives a meal these foods, straight in the database, as an earlier edit could have. */
function writeItems(db, mealId, items) {
  db.prepare("DELETE FROM meal_items WHERE meal_id = ?").run(mealId);
  const insert = db.prepare(
    "INSERT INTO meal_items (meal_id, position, name, portion, calories, protein_g, carbs_g, fat_g) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  items.forEach((it, i) => insert.run(mealId, i, it.name, it.portion, it.calories, it.protein_g, it.carbs_g, it.fat_g));
}

/** A stand-in database for the guard alone: `used` bytes in use, and how often it was read. */
function fakeDb() {
  const db = {
    used: 0,
    reads: 0,
    broken: false,
    prepare: () => ({
      get: () => {
        if (db.broken) throw new Error("database is locked");
        db.reads += 1;
        return { page_count: db.used + 10, freelist_count: 10, page_size: 1 };
      },
    }),
  };
  return db;
}

test("the size is the pages in use; a delete makes room but never shrinks the file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsize-"));
  const file = path.join(dir, "calories.db");
  const db = openDb(file, "DELETE"); // as on the live site, where the file is the whole database
  try {
    db.prepare("INSERT INTO users (name, pass_hash) VALUES ('ann', '')").run();
    const add = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-12-01', 'x', 'photo', ?)");
    for (let i = 0; i < 10; i++) add.run(crypto.randomBytes(50_000));
    const full = dbSize(db);
    assert.equal(full.fileBytes, fs.statSync(file).size, "page_count x page_size is the file's size");
    assert.ok(full.usedBytes <= full.fileBytes);

    db.exec("DELETE FROM meals");
    const after = dbSize(db);
    assert.equal(after.fileBytes, full.fileBytes, "SQLite keeps the freed pages in the file");
    assert.equal(fs.statSync(file).size, full.fileBytes);
    assert.ok(full.usedBytes - after.usedBytes >= 500_000, `${full.usedBytes} -> ${after.usedBytes}: the photos' pages are free`);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a measurement is trusted for a while only far from both sizes; near one, and when full, every ask measures", () => {
  const db = fakeDb();
  let t = 0;
  const said = [];
  const guard = makeSizeGuard({
    db, warnBytes: 1_000, fullBytes: 2_000, nearBytes: 100, everyMs: 60_000, now: () => t, log: (line) => said.push(line),
  });
  db.used = 500; // far from both
  guard.full();
  const reads = db.reads;
  for (let i = 0; i < 5; i++) guard.full();
  assert.equal(db.reads, reads, "trusted for the minute");
  t += 60_000;
  guard.full();
  assert.equal(db.reads, reads + 1, "measured again after it");

  db.used = 950; // near the warning size, but trusted until the minute is out
  t += 60_000;
  guard.full();
  const nearReads = db.reads;
  for (let i = 0; i < 5; i++) guard.full();
  assert.equal(db.reads, nearReads + 5, "near the warning size, measured at every ask");

  db.used = 1_500; // far again: trusted
  t += 60_000;
  guard.full();
  db.used = 1_999; // a minute of writes that took it to the edge is not seen ...
  assert.equal(guard.full(), false);
  t += 60_000;
  assert.equal(guard.full(), false, "... until the minute is out, then measured: 1 byte under");
  const edge = db.reads;
  db.used = 2_000; // ... and from here at every ask, so the next write sees the line
  assert.equal(guard.full(), true);
  assert.equal(db.reads, edge + 1);

  // Full: measured at every ask, so a deletion makes room at once, clock or no clock.
  db.used = 1_990;
  assert.equal(guard.full(), false);
  db.used = 2_100;
  assert.equal(guard.full(), true);
  assert.deepEqual(said.map((l) => l.split(":")[0]), ["DATABASE SIZE WARNING", "DATABASE FULL"]);
});

test("the level comes down only 1% under a size, so near the line the log and the card do not flap", () => {
  const db = fakeDb();
  let t = 0;
  const said = [];
  const guard = makeSizeGuard({
    db, warnBytes: 1_000, fullBytes: 2_000, nearBytes: 100, everyMs: 60_000, now: () => t, log: (line) => said.push(line),
  });
  db.used = 2_000;
  assert.match(guard.warning(), /^The database is at its limit: /);
  for (const used of [1_995, 2_001, 1_985, 2_000, 1_981]) {
    db.used = used;
    assert.equal(guard.full(), used >= 2_000, `refusing is exact at ${used}`);
    assert.match(guard.warning(), /^The database is at its limit: /, `still said to be at the limit at ${used}`);
  }
  assert.equal(said.length, 1, said.join("\n"));
  db.used = 1_979; // more than 1% under
  assert.match(guard.warning(), /^The database is getting big: /);
  db.used = 995;
  assert.match(guard.warning(), /^The database is getting big: /, "within 1% of the warning size");
  db.used = 989;
  assert.equal(guard.warning(), null);
  assert.deepEqual(said.map((l) => l.split(":")[0]), ["DATABASE FULL", "DATABASE SIZE WARNING", "Database size back under the 0 MB warning size"]);

  // Past the warning size it is said again a day later, so a log read now and then still shows it.
  db.used = 1_500;
  t += 60_000;
  guard.full();
  t += 23 * 3_600_000;
  guard.full();
  assert.equal(said.length, 4);
  t += 3_600_000;
  guard.full();
  assert.equal(said.length, 5);
  assert.match(said[4], /^DATABASE SIZE WARNING: /);
});

test("a size that cannot be read keeps the last one and fails no request", () => {
  const db = fakeDb();
  let t = 0;
  const said = [];
  const guard = makeSizeGuard({ db, warnBytes: 1, fullBytes: 2, nearBytes: 0, everyMs: 0, now: () => t, log: (line) => said.push(line) });
  db.used = 5;
  assert.equal(guard.full(), true);
  db.broken = true;
  t += 1;
  assert.equal(guard.full(), true, "the last measurement stands");
  t += 1;
  guard.full();
  assert.equal(said.filter((l) => l.includes("could not be read")).length, 1, "said once, not at every ask");
  assert.throws(() => makeSizeGuard({ db, warnBytes: 2, fullBytes: 1, nearBytes: 0, everyMs: 0 }), /must not be below/);
});

test("the production sizes leave a band where a measurement is trusted", () => {
  // 10 GB shared by three apps (read from Azure 2026-12-01). See docs/limits-and-storage.md for why these.
  assert.ok(LIMITS.dbWarnBytes < LIMITS.dbFullBytes);
  assert.ok(LIMITS.dbFullBytes - LIMITS.dbWarnBytes > 2 * LIMITS.dbNearBytes, "somewhere between the two, a minute's trust");
  assert.ok(LIMITS.dbCheckMs >= 10_000, "not a measurement at every request far from the line");
});

test("a full database refuses with 507 what adds data, and nothing of it is saved", async () => {
  await quietly(async (said) => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const ann = browser();
    let saved;
    try {
      await signUp(ann, before.base, "Ann");
      saved = await ann(before.base, "POST", "/api/meals", meal({ thumb: photo(20_000) }));
      assert.equal(saved.status, 201);
      assert.equal((await ann(before.base, "PUT", "/api/weights/2026-12-01", { weight_lb: 200 })).status, 200);
    } finally {
      before.close();
    }

    // The same database, now full: one byte in use is past the limit.
    const full = await serve(db, { dbWarnBytes: 1, dbFullBytes: 1 }, { lookupBarcode: knowsEverything });
    assert.ok(said.some((l) => l.startsWith("DATABASE FULL: ")), "the log says so at start");
    const tables = ["users", "health_consents", "meals", "meal_items", "weights", "special_dates", "products", "off_products", "pending_signups", "identities"];
    const rows = () => Object.fromEntries(tables.map((t) => [t, count(db, t)]));
    const was = rows();
    try {
      const refused = [
        ["POST", "/api/meals", meal({ source: "manual" })],
        ["POST", "/api/meals", meal({ source: "manual", thumb_from: saved.body.id })],
        ["PUT", "/api/weights/2026-12-02", { weight_lb: 199 }],
        ["POST", "/api/special-dates", { name: "Beach trip", day: "2027-06-01" }],
        ["PUT", `/api/foods/barcode/${NEW_BARCODE}`, numbers()],
      ];
      for (const [method, url, body] of refused) {
        const res = await ann(full.base, method, url, body);
        assert.equal(res.status, 507, `${method} ${url}`);
        assert.equal(res.body.error, FULL, `${method} ${url}`);
      }
      // "Yes, that is my food" for a store's own number makes a row of the person's own, so it is refused too.
      const asked = await ann(full.base, "GET", `/api/foods/barcode/${STORE_BARCODE}`);
      assert.equal(asked.status, 200, JSON.stringify(asked.body));
      assert.ok(asked.body.offer, "the database's answer is put to the person, which stores nothing");
      const kept = await ann(full.base, "POST", `/api/foods/barcode/${STORE_BARCODE}/keep`, { offer: asked.body.offer });
      assert.equal(kept.status, 507);
      assert.equal(kept.body.error, FULL);
      // Refused before its body is read: a body over the 400 kb a meal may send would otherwise be a 413.
      const tooBig = await ann(full.base, "POST", "/api/meals", meal({ note: "x".repeat(500_000) }));
      assert.equal(tooBig.status, 507);

      // Sign-up, both ways, but only for someone with the invite code: anyone else learns nothing.
      const carl = browser();
      const wrong = await carl(full.base, "POST", "/api/register", { name: "Carl", password, familyCode: "waffles", ...BOXES });
      assert.equal(wrong.status, 403);
      const right = await carl(full.base, "POST", "/api/register", { name: "Carl", password, familyCode: "pancakes", ...BOXES });
      assert.equal(right.status, 507);
      assert.equal(right.body.error, NO_ACCOUNTS);
      const pat = browser();
      assert.equal(await pat.google(full.base, "pat"), "/?auth=signup");
      const google = await pat(full.base, "POST", "/api/signup", { name: "Pat", familyCode: "pancakes", ...BOXES });
      assert.equal(google.status, 507);
      assert.equal(google.body.error, NO_ACCOUNTS);

      // A half-finished Google sign-up is let through: it is swept after 15 minutes.
      assert.deepEqual(rows(), { ...was, pending_signups: was.pending_signups + 1 }, "no other row was added");
    } finally {
      full.close();
      db.close();
    }
  });
});

test("a full database still reads, edits in place, deletes, signs in, asks the AI, exports and deletes accounts", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const ann = browser(); // an admin with a password
    const bob = browser(); // a password account
    const pat = browser(); // an account with only Google
    const ola = { name: "Ola", hash: oldHash(password) }; // a password hash from before 2026-12-01
    let mealId;
    let annId;
    let dateId;
    try {
      annId = await signUp(ann, before.base, "Ann");
      await signUp(bob, before.base, "Bob");
      assert.equal(await pat.google(before.base, "pat"), "/?auth=signup");
      assert.equal((await pat(before.base, "POST", "/api/signup", { name: "Pat", familyCode: "pancakes", ...BOXES })).status, 201);
      mealId = (await ann(before.base, "POST", "/api/meals", meal({ thumb: photo(20_000) }))).body.id;
      await ann(before.base, "POST", "/api/meals", meal({ title: "Dinner" }));
      await ann(before.base, "PUT", "/api/weights/2026-12-01", { weight_lb: 200 });
      dateId = (await ann(before.base, "POST", "/api/special-dates", { name: "Beach trip", day: "2027-06-01" })).body.special_date.id;
      await ann(before.base, "PUT", `/api/foods/barcode/${OWN_BARCODE}`, numbers());
    } finally {
      before.close();
    }
    setAdmins(db, [annId]);
    db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(ola.name, ola.hash);

    const full = await serve(db, { dbWarnBytes: 1, dbFullBytes: 1 });
    const ok = async (who, method, url, body, status = 200) => {
      const res = await who(full.base, method, url, body);
      assert.equal(res.status, status, `${method} ${url}: ${JSON.stringify(res.body)}`);
      return res;
    };
    try {
      // Reading. The admin gets the warning; everyone else is told the database is full.
      const day = await ok(ann, "GET", "/api/days/2026-12-01");
      assert.match(day.body.storage_warning, /^The database is at its limit: /);
      assert.equal(day.body.storage_full, true);
      const bobs = (await ok(bob, "GET", "/api/days/2026-12-01")).body;
      assert.equal("storage_warning" in bobs, false);
      assert.equal(bobs.storage_full, true);
      const shown = day.body.meals.find((m) => m.id === mealId);
      await ok(ann, "GET", `/api/meals/${mealId}/thumb?v=${shown.thumb_v}`);
      await ok(ann, "GET", "/api/meals/recent");
      await ok(ann, "GET", "/api/weights");
      await ok(ann, "GET", `/api/foods/barcode/${OWN_BARCODE}`);
      await ok(ann, "GET", "/api/usage");

      // The AI: a few hundred bytes each, held to the daily cap, and "Estimate again" serves an edit.
      await ok(bob, "POST", "/api/analyze", { note: "two slices of toast" });
      // A lookup is answered, and not saved to the person's recent lookups (issue #251; the rest in lookups.test.js).
      assert.equal((await ok(bob, "POST", "/api/foods/lookup", { food: "apple" })).body.saved, null);
      await ok(bob, "GET", "/api/foods/lookups");
      await ok(bob, "POST", "/api/foods/label", { label: photo(5_000) });

      // Changing what is there, when it takes no more room.
      await ok(ann, "PUT", `/api/meals/${mealId}`, meal({ title: "Lunc" }));
      await ok(ann, "PUT", `/api/meals/${mealId}`, meal({ title: "Lunc", thumb: photo(19_000) }));
      await ok(ann, "PUT", `/api/meals/${mealId}`, meal({ title: "Lunc", thumb: null }));
      await ok(ann, "PUT", "/api/weights/2026-12-01", { weight_lb: 198 });
      await ok(ann, "PUT", `/api/foods/barcode/${OWN_BARCODE}`, numbers({ kcal_100g: 590, source: "edit" }));
      await ok(ann, "PUT", "/api/me", { calorie_goal: 1900 });
      await ok(ann, "PUT", "/api/me/name", { name: "Annie", password }); // #336: a name of at most 30 characters, in place
      await ok(pat, "PUT", "/api/me/name", { name: "Patricia" }); // and with only Google, no password
      await ok(pat, "PUT", "/api/me/name", { name: "Pat" });
      await ok(ann, "PUT", "/api/protein-goal", { protein_goal_g: 150 }); // issue #85: only updates users
      await ok(ann, "PUT", "/api/protein-goal", { protein_goal_g: null });
      await ok(ann, "PUT", "/api/waist", { waist_in: 40, weight_lb: 200 });
      await ok(ann, "PUT", "/api/shirt", { size: "XL", weight_lb: 200 });
      await ok(ann, "PUT", `/api/special-dates/${dateId}`, { name: "Beach trip to Maui", day: "2027-06-02", yearly: false });
      await ok(ann, "PUT", "/api/plan", {
        sex: "female", birth_date: "1980-01-01", height_in: 66, activity: 1.4, pace_pct: 0.5, start_day: "2026-12-01",
      });
      await ok(ann, "DELETE", "/api/plan");

      // Downloading it all.
      await ok(ann, "GET", "/api/export");
      await ok(ann, "GET", "/api/export/photos");

      // Deleting.
      await ok(ann, "DELETE", `/api/meals/${mealId}`);
      await ok(ann, "DELETE", "/api/weights/2026-12-01");
      await ok(ann, "DELETE", `/api/special-dates/${dateId}`);

      // Signing out and in again, and an old password hash made again at sign-in.
      await ok(bob, "POST", "/api/logout");
      await ok(bob, "POST", "/api/login", { name: "Bob", password });
      await ok(bob, "POST", "/api/logout/all");
      await ok(bob, "POST", "/api/login", { name: "Bob", password });
      const olaHere = browser();
      await ok(olaHere, "POST", "/api/login", { name: ola.name, password });
      assert.match(db.prepare("SELECT pass_hash FROM users WHERE name = ?").get(ola.name).pass_hash, /^\$scrypt\$/);
      // Ola's account has no consent to the collection of health data (it was made before), and
      // agreeing still works: one row per change of version agreed to (issue #260).
      assert.equal((await ok(olaHere, "GET", "/api/me")).body.user.needs_consent, true);
      assert.equal((await ok(olaHere, "POST", "/api/me/consent", BOXES)).body.user.needs_consent, false);

      // Google: signing in to an account that has it, linking it, and unlinking it.
      const pat2 = browser();
      assert.equal(await pat2.google(full.base, "pat"), "/");
      assert.equal((await ok(pat2, "GET", "/api/me")).body.user.name, "Pat");
      assert.equal(await bob.google(full.base, "bobby", { link: true }), "/?auth=linked");
      assert.deepEqual((await ok(bob, "GET", "/api/me")).body.user.google, { email: "" }, "linked, and no address kept");
      await ok(bob, "DELETE", "/api/me/google");

      // Deleting an account, with a password and with Google.
      await ok(bob, "DELETE", "/api/me", { password });
      assert.equal(await pat2.google(full.base, "pat", { del: true }), "/?auth=deleted");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name IN ('Bob', 'Pat')").get().n, 0);
    } finally {
      full.close();
      db.close();
    }
  });
});

test("a full database takes an edit only if no part of the meal grows, counting bytes, not characters", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const ann = browser();
    const ids = [];
    let pictured;
    try {
      await signUp(ann, before.base, "Ann");
      for (let i = 0; i < 20; i++) ids.push((await ann(before.base, "POST", "/api/meals", meal({ source: "manual" }))).body.id);
      pictured = (await ann(before.base, "POST", "/api/meals", meal({ thumb: photo(20_000) }))).body.id;
    } finally {
      before.close();
    }
    const full = await serve(db, { dbWarnBytes: 1, dbFullBytes: 1 });
    const edit = (id, over) => ann(full.base, "PUT", `/api/meals/${id}`, meal({ source: "manual", ...over }));
    try {
      // The same number of characters, three times the bytes: "水" is one UTF-16 unit and three in UTF-8.
      const wide = await edit(ids[0], { title: "水水水水水" });
      assert.equal(wide.status, 507);
      assert.equal(wide.body.error, BIGGER_MEAL);
      assert.equal((await edit(ids[0], { items: [rice, rice] })).status, 507, "a food more");
      assert.equal((await edit(ids[0], { items: [{ ...rice, name: "Rice水" }] })).status, 507, "a longer food name");
      assert.equal((await edit(ids[0], { note: "x" })).status, 507, "a note where there was none");
      assert.equal((await edit(ids[0], {})).status, 200, "the same");
      assert.equal((await edit(ids[0], { title: "Lun", items: [{ ...rice, name: "Ric" }] })).status, 200, "shorter");
      assert.equal((await edit(ids[0], { title: "Lunch" })).status, 507, "and not back again while full");

      // No part pays for another: each is judged on its own.
      const many = [rice, { ...rice, name: "Beans" }, { ...rice, name: "Corn" }];
      db.prepare("UPDATE meals SET title = 'Lunch and a long title to trade in' WHERE id = ?").run(ids[1]);
      assert.equal((await edit(ids[1], { title: "L", items: [rice, { ...rice, name: "a", portion: "" }] })).status, 507, "a food for title");
      assert.equal((await edit(ids[1], { title: "L", items: [{ ...rice, name: "Rice and more rice" }] })).status, 507, "title for food text");
      writeItems(db, ids[2], many);
      assert.equal((await edit(ids[2], { title: "Lunch with a longer title", items: [rice] })).status, 507, "foods for title");
      assert.equal((await edit(ids[2], { items: [rice] })).status, 200, "fewer foods, nothing grown");
      // One food split in two: less text, but a food more.
      writeItems(db, ids[2], [{ ...rice, name: "Rice and beans" }]);
      const split = [rice, { ...rice, name: "beans", portion: "" }];
      assert.equal((await edit(ids[2], { items: split })).status, 507, "a food more, for less text");
      const photoMeal = (bytes, title) => ann(full.base, "PUT", `/api/meals/${pictured}`, meal({ title, thumb: photo(bytes) }));
      assert.equal((await photoMeal(20_001, "Lunch")).status, 507, "a bigger photo");
      assert.equal((await photoMeal(20_001, "L")).status, 507, "a bigger photo for shorter text");
      assert.equal((await photoMeal(19_000, "Lunch")).status, 200, "a smaller photo");

      // The longest text the routes take, in three-byte characters, on every meal: none of it is saved.
      const used = dbSize(db).usedBytes;
      const wideText = (n) => "水".repeat(n);
      const fat = {
        title: wideText(120), note: wideText(2000),
        items: Array.from({ length: 30 }, () => ({ ...rice, name: wideText(120), portion: wideText(120), grams: 1 })),
      };
      for (const id of ids.slice(3)) assert.equal((await edit(id, fat)).status, 507);
      assert.ok(dbSize(db).usedBytes <= used, "nothing grew");
    } finally {
      full.close();
      db.close();
    }
  });
});

test("near the full size every new meal measures first, so at most one gets past the line", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const people = Array.from({ length: 4 }, () => browser());
    let room; // a meal with the biggest photo the route takes, more than one meal can pass the line by
    try {
      for (const [i, who] of people.entries()) await signUp(who, before.base, `P${i}`);
      room = (await people[0](before.base, "POST", "/api/meals", meal({ thumb: photo(224_000) }))).body.id;
    } finally {
      before.close();
    }
    const BIG = photo(200_000);
    let dayN = 0;
    const post = (who) => who(site.base, "POST", "/api/meals", meal({ day: `2026-0${1 + (dayN % 9)}-${String(1 + ((dayN++ / 9) | 0) % 28).padStart(2, "0")}`, thumb: BIG }));
    const used = dbSize(db).usedBytes;
    const line = used + 2_000_000;
    // A minute's trust, as in production; 2 MB from the line is near it.
    const site = await serve(db, { dbWarnBytes: used, dbFullBytes: line, dbNearBytes: 50_000_000, dbCheckMs: 60_000 });
    try {
      // Eight at once, until every one is refused.
      const answers = {};
      await Promise.all(Array.from({ length: 8 }, async (_, k) => {
        for (;;) {
          const res = await post(people[k % people.length]);
          answers[res.status] = (answers[res.status] ?? 0) + 1;
          if (res.status !== 201) break;
        }
      }));
      assert.deepEqual(Object.keys(answers).sort(), ["201", "507"], JSON.stringify(answers));
      const past = dbSize(db).usedBytes - line;
      assert.ok(past >= 0 && past < 240_000, `${past} bytes past the line: at most one meal's photo and rows`);

      // Past the line, one photo deleted takes it back under: that makes room for what fits in it,
      // a meal or two, and not for the minute of meals a trusted measurement would let in.
      assert.equal((await people[0](site.base, "DELETE", `/api/meals/${room}`)).status, 200);
      assert.ok(dbSize(db).usedBytes < line, "back under the line");
      const after = [];
      for (let i = 0; i < 6; i++) after.push((await post(people[2])).status);
      const taken = after.indexOf(507);
      assert.ok(taken >= 1 && taken <= 2 && after.slice(taken).every((s) => s === 507), JSON.stringify(after));
      const pastAgain = dbSize(db).usedBytes - line;
      assert.ok(pastAgain >= 0 && pastAgain < 240_000, `${pastAgain} bytes past the line`);
    } finally {
      site.close();
      db.close();
    }
  });
});

test("a meal whose body comes late is checked again when it is saved", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const ann = browser();
    try {
      await signUp(ann, before.base, "Ann");
    } finally {
      before.close();
    }
    const used = dbSize(db).usedBytes;
    const line = used + 300_000; // room for one meal with a 200 KB photo, not two
    const site = await serve(db, { dbWarnBytes: used, dbFullBytes: line, dbNearBytes: 50_000_000 });
    try {
      // Four phones send their headers while there is room, so all four pass the check made before the body.
      const cookie = ann.cookieFor("/api/meals");
      const held = [1, 2, 3, 4].map((d) => heldPost(site.base, cookie, "/api/meals", meal({ day: `2026-11-0${d}`, thumb: photo(200_000) })));
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (const h of held) h.send();
      const statuses = await Promise.all(held.map((h) => h.status));
      const saved = statuses.filter((s) => s === 201).length;
      assert.ok(saved >= 1 && saved <= 2 && statuses.every((s) => s === 201 || s === 507), JSON.stringify(statuses));
      const past = dbSize(db).usedBytes - line;
      assert.ok(past < 240_000, `${past} bytes past the line`);
    } finally {
      site.close();
      db.close();
    }
  });
});

test("an account deleted from a full database makes room at once", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const carl = browser();
    const dee = browser();
    try {
      await signUp(carl, before.base, "Carl");
      await signUp(dee, before.base, "Dee");
      for (let i = 0; i < 6; i++) {
        assert.equal((await carl(before.base, "POST", "/api/meals", meal({ thumb: photo(200_000) }))).status, 201);
      }
    } finally {
      before.close();
    }
    // Full at exactly what is in use now, with a minute's trust in a measurement as in production.
    const used = dbSize(db).usedBytes;
    const full = await serve(db, { dbWarnBytes: used, dbFullBytes: used, dbCheckMs: 60_000 });
    try {
      assert.equal((await dee(full.base, "POST", "/api/meals", meal())).status, 507);
      assert.equal((await carl(full.base, "DELETE", "/api/me", { password })).status, 200);
      assert.ok(dbSize(db).usedBytes < used - 1_000_000, "his photos' pages are free");
      assert.ok(dbSize(db).fileBytes >= used, "though the file is as big as before");
      assert.equal((await dee(full.base, "POST", "/api/meals", meal())).status, 201, "room at once, not a minute later");
    } finally {
      full.close();
      db.close();
    }
  });
});

test("a disk that fills anyway answers 507 with its own message, and nothing is half saved", async () => {
  await quietly(async (said) => {
    const db = openDb(":memory:");
    const site = await serve(db);
    const ann = browser();
    try {
      await signUp(ann, site.base, "Ann");
      // SQLite's own ceiling stands in for a full disk: the same error, SQLITE_FULL.
      const pages = db.prepare("PRAGMA page_count").get().page_count;
      db.exec(`PRAGMA max_page_count = ${pages}`);
      const res = await ann(site.base, "POST", "/api/meals", meal({ thumb: photo(150_000) }));
      assert.equal(res.status, 507);
      assert.equal(res.body.error, DISK_FULL, "not the guard's promise that deletes still work");
      assert.ok(said.some((l) => l.startsWith("DATABASE FULL: SQLite could not write")), said.join("\n"));
      assert.equal(count(db, "meals"), 0);
      assert.equal(count(db, "meal_items"), 0);
      db.exec("PRAGMA max_page_count = 1073741823");
      assert.equal((await ann(site.base, "POST", "/api/meals", meal({ thumb: photo(150_000) }))).status, 201);
    } finally {
      site.close();
      db.close();
    }
  });
});

test("a write the share fails is a 503 that says it was not saved, for the codes a full share may give", async () => {
  await quietly(async (said) => {
    const real = openDb(":memory:");
    let failWith = null;
    // The database as the app sees it, except that saving a weigh-in fails with failWith's code.
    const db = new Proxy(real, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql) => {
            const statement = target.prepare(sql);
            if (!failWith || !/INSERT INTO weights/.test(sql)) return statement;
            return { run: () => { throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: failWith, errstr: "disk I/O error" }); } };
          };
        }
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const site = await serve(db);
    const ann = browser();
    try {
      await signUp(ann, site.base, "Ann");
      for (const code of [778, 1034, 1290, 1546]) {
        failWith = code;
        const res = await ann(site.base, "PUT", "/api/weights/2026-12-01", { weight_lb: 200 });
        assert.equal(res.status, 503, String(code));
        assert.equal(res.body.error, WRITE_FAILED, String(code));
      }
      assert.equal(said.filter((l) => l.startsWith("DATABASE WRITE FAILED: ")).length, 4);
      failWith = 266; // SQLITE_IOERR_READ is not a write that failed
      assert.equal((await ann(site.base, "PUT", "/api/weights/2026-12-01", { weight_lb: 200 })).status, 500);
    } finally {
      site.close();
      real.close();
    }
  });
});

test("a ROLLBACK that fails for another reason is logged, and the first error is the one answered", async () => {
  await quietly(async (said) => {
    const real = openDb(":memory:");
    let failing = false;
    // Saving a meal's foods fails; then the ROLLBACK itself fails, after really rolling back.
    const db = new Proxy(real, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql) => {
            const statement = target.prepare(sql);
            if (!failing || !/INSERT INTO meal_items/.test(sql)) return statement;
            return { run: () => { throw Object.assign(new Error("the first error"), { code: "ERR_SQLITE_ERROR", errcode: 1 }); } };
          };
        }
        if (prop === "exec") {
          return (sql) => {
            target.exec(sql);
            if (failing && sql === "ROLLBACK") throw new Error("disk I/O error during rollback");
          };
        }
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const site = await serve(db);
    const ann = browser();
    try {
      await signUp(ann, site.base, "Ann");
      failing = true;
      assert.equal((await ann(site.base, "POST", "/api/meals", meal())).status, 500);
      failing = false;
      assert.ok(said.includes('ROLLBACK failed after "the first error": disk I/O error during rollback'), said.join("\n"));
      assert.equal(count(real, "meals"), 0, "rolled back");
      assert.equal((await ann(site.base, "POST", "/api/meals", meal())).status, 201);
    } finally {
      site.close();
      real.close();
    }
  });
});

test("everyone's notice is measured afresh near the line, so a deletion that made room clears it, exactly at the line", async () => {
  await quietly(async () => {
    const db = openDb(":memory:");
    const before = await serve(db);
    const ann = browser(); // the admin
    const bob = browser();
    let small;
    let annId;
    try {
      annId = await signUp(ann, before.base, "Ann");
      await signUp(bob, before.base, "Bob");
      for (let i = 0; i < 20; i++) {
        await ann(before.base, "POST", "/api/meals", meal({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, thumb: photo(224_000) }));
      }
      small = (await ann(before.base, "POST", "/api/meals", meal({ thumb: photo(20_000) }))).body.id;
    } finally {
      before.close();
    }
    setAdmins(db, [annId]);
    const used = dbSize(db).usedBytes; // about 4.6 MB, so 1% of it is more than the small photo
    const site = await serve(db, { dbWarnBytes: Math.floor(used / 2), dbFullBytes: used, dbCheckMs: 60_000 });
    try {
      assert.equal((await bob(site.base, "GET", "/api/days/2026-12-01")).body.storage_full, true);
      assert.equal((await ann(site.base, "DELETE", `/api/meals/${small}`)).status, 200);
      assert.ok(dbSize(db).usedBytes > used * 0.99, "still within 1% of the line");
      // No admin has looked, and no write was tried: Bob's own Today measures.
      assert.equal((await bob(site.base, "GET", "/api/days/2026-12-01")).body.storage_full, false, "room was made");
      // The admin's card steps down only 1% under the line; the notice and refusing do not.
      assert.match((await ann(site.base, "GET", "/api/days/2026-12-01")).body.storage_warning, /^The database is at its limit: /);
      assert.equal((await bob(site.base, "POST", "/api/meals", meal({ source: "manual" }))).status, 201);
    } finally {
      site.close();
      db.close();
    }
  });
});
