// Logging a meal again, the gaps of issue #42: the list is searched on the server, a dish logged
// several times is listed once, and an old portion with a weight inside it has a weight.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

let server;
let base;

before(async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = "";
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
  };
}
async function person(name) {
  const c = client();
  assert.equal((await c("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  return c;
}
const food = (name) => ({ name, portion: "100 g", grams: 100, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 });
const save = (c, day, title, names = ["Rice"]) =>
  c("POST", "/api/meals", { day, title, source: "photo", items: names.map(food) });
/** Day number n counted back from 2026-11-30, a real date, so no day holds more than a few meals. */
const dayBack = (n) => new Date(Date.UTC(2026, 10, 30) - n * 86400000).toISOString().slice(0, 10);

test("the list is capped at 100 dishes and says when there is more; a search finds an older meal", async () => {
  const me = await person("Searcher");
  // The oldest meal is the only one with a distinctive name.
  assert.equal((await save(me, dayBack(200), "Old stew", ["Lentils", "Carrot"])).status, 201);
  for (let i = 0; i < 110; i++) assert.equal((await save(me, dayBack(i), `Dish ${i}`)).status, 201);

  const list = (await me("GET", "/api/meals/recent")).body;
  assert.equal(list.meals.length, 100);
  assert.equal(list.more, true);
  assert.equal(list.meals[0].title, "Dish 0", "newest first");
  assert.ok(!list.meals.some((m) => m.title === "Old stew"), "the oldest is past the limit");

  for (const q of ["lentils", "OLD", "stew carrot", "  old   lentils  "]) {
    const found = (await me("GET", `/api/meals/recent?q=${encodeURIComponent(q)}`)).body;
    assert.deepEqual(found.meals.map((m) => m.title), ["Old stew"], q);
    assert.equal(found.more, false, "a search that found everything");
    assert.deepEqual(found.meals[0].items.map((it) => it.name), ["Lentils", "Carrot"]);
  }
  assert.deepEqual((await me("GET", "/api/meals/recent?q=lentils%20beef")).body.meals, [], "every word must match");
  // LIKE's own characters are only characters.
  assert.deepEqual((await me("GET", "/api/meals/recent?q=%25")).body.meals, []);
  assert.deepEqual((await me("GET", "/api/meals/recent?q=_")).body.meals, []);
  assert.equal((await me("GET", `/api/meals/recent?q=${"x".repeat(101)}`)).status, 400);
  // A control character is refused: a NUL in the pattern matched every meal.
  for (const bad of ["%00", "a%00", "%09", "%0A", "%7F", "%C2%85"]) {
    assert.equal((await me("GET", `/api/meals/recent?q=${bad}`)).status, 400, bad);
  }
});

test("a dish logged several times is listed once, as it was last time, and the 100 are 100 dishes", async () => {
  const me = await person("Repeater");
  for (let i = 0; i < 30; i++) await save(me, dayBack(i), "Oats", ["Oats", "Milk"]);
  await save(me, dayBack(40), "Toast");
  const { meals } = (await me("GET", "/api/meals/recent")).body;
  assert.deepEqual(meals.map((m) => m.title), ["Oats", "Toast"]);
  assert.equal(meals[0].day, dayBack(0), "the newest of them");
  // The same name with other foods is another dish; the key ignores case.
  await save(me, dayBack(41), "oats", ["oats", "milk"]);
  await save(me, dayBack(42), "Oats", ["Oats"]);
  assert.equal((await me("GET", "/api/meals/recent")).body.meals.length, 3);
});

test("nobody's search reaches another person's meals", async () => {
  const ann = await person("Ann");
  const bob = await person("Bob");
  await save(ann, dayBack(1), "Ann's secret pie");
  assert.equal((await ann("GET", "/api/meals/recent?q=secret")).body.meals.length, 1);
  assert.deepEqual((await bob("GET", "/api/meals/recent?q=secret")).body.meals, []);
  assert.equal((await client()("GET", "/api/meals/recent?q=secret")).status, 401);
});

test("itemGrams reads a weight from the old portions that have one inside them", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const start = source.indexOf("function itemGrams(it) {");
  const body = source.slice(start, source.indexOf("\n}\n", start) + 2);
  const round1 = (n) => Math.round(n * 10) / 10;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const itemGrams = new Function("num", "round1", `${body}\nreturn itemGrams;`)(num, round1);
  const g = (portion, grams = null) => itemGrams({ portion, grams });

  assert.equal(g("130 g (about 4.5 oz)"), 130, "opens with a weight, as before");
  assert.equal(g("about 90 grams"), 90);
  assert.equal(g("2 cookies (about 45 g each)"), 90, "each, counted");
  assert.equal(g("1.5 slices (30 g each)"), 45);
  assert.equal(g("1/2 cup (120 g)"), 120, "a whole portion's weight");
  assert.equal(g("1 cup (240 g)"), 240);
  assert.equal(g("1 slice (~30 g)"), 30);
  assert.equal(g("2 cans (355 g each)"), 710);
  assert.equal(g("100g (2 servings)"), 100);
  assert.equal(g("1 1/2 cookies (45 g each)"), null, "a mixed fraction is not guessed");
  assert.equal(g("2 1/2 cookies (45 g each)"), null);
  assert.equal(g("1/2 cookie (45 g each)"), null);
  assert.equal(g("8 oz steak (113 g each)"), null, "a count followed by a unit");
  assert.equal(g("2 cups (240 g each)"), null);
  assert.equal(g("2 cookies (45 g each) and 1 apple (100 g)"), null, "two foods");
  assert.equal(g("2 cookies (45 g each), 1 apple (100 g)"), null);
  assert.equal(g("1 cup (240 g) (about 8 oz) (200 g)"), null, "two weights");
  assert.equal(g("2 x 100 g"), null);
  assert.equal(g("1.5 kg"), null);
  assert.equal(g("3 oz (85 g)"), null);
  assert.equal(g("2 cookies (45 g ea.)"), null);
  assert.equal(g("100 cookies (60 g each)"), null, "over 5,000 g");
  assert.equal(g("1 whole (5001 g)"), null);
  assert.equal(g("1 whole (5000 g)"), 5000);
  assert.equal(g("2 cookies (90 g)"), null, "two of them in 90 g, or each? not guessed");
  assert.equal(g("some (45 g each)"), null, "each of how many");
  assert.equal(g("1 cup"), null);
  assert.equal(g("1 cup (240 ml)"), null, "millilitres are not read");
  assert.equal(g("1 cup (5 kg)"), null);
  assert.equal(g("1 cup (0 g)"), null);
  assert.equal(g("1 cup (240 g)", 200), 200, "a saved weight wins");
  // Issue #198: a size before a food, a zero or negative count, and "2 g" that is a count of cookies.
  assert.equal(g("3 inch cookie (30 g each)"), null);
  assert.equal(g("12 inch pizza (100 g each)"), null);
  assert.equal(g("6 cm roll (40 g each)"), null);
  assert.equal(g("0 cup (240 g)"), null);
  assert.equal(g("-1 cup (240 g)"), null);
  assert.equal(g("0 cookies (45 g each)"), null);
  assert.equal(g("2 g cookies (45 g each)"), null);
  assert.equal(g("2 x 3 inch brownies (40 g each)"), null);
  assert.equal(g("2 yd rolls (50 g each)"), null);
  assert.equal(g("2 metre subs (300 g each)"), null);
  assert.equal(g("2 meters (5 g each)"), null);
  assert.equal(g("2 medium eggs (50 g each)"), 100);
  assert.equal(g("2 mini muffins (30 g each)"), 60);
  assert.equal(g("2 minis (20 g each)"), 40);
  assert.equal(g("2 x 100 g"), null);
  assert.equal(g("130 g of chicken"), 130, "a leading weight with no weight each after it is as before");
});

test("a search that matches nothing examines a bounded number of meals, however many the person has (#195)", async () => {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, limits: { recentExamined: 1000 },
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const reg = await fetch(`${url}/api/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Heavy", password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.get("set-cookie").split(";")[0];
    const get = async (q) => (await fetch(`${url}/api/meals/recent?q=${q}`, { headers: { cookie } })).json();
    const userId = db.prepare("SELECT id FROM users WHERE name = 'Heavy'").get().id;
    // A person at the limit of 30,000 meals, ten a day, each of one food. The oldest is a zebra pie.
    const meals = 30_000;
    const insertMeal = db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (?, ?, ?, 'manual')");
    const insertItem = db.prepare("INSERT INTO meal_items (meal_id, position, name, calories, protein_g, carbs_g, fat_g) VALUES (?, 0, ?, 1, 1, 1, 1)");
    db.exec("BEGIN");
    for (let i = 0; i < meals; i++) {
      const day = new Date(Date.UTC(2026, 10, 30) - Math.floor((meals - 1 - i) / 10) * 86400000).toISOString().slice(0, 10);
      const title = i === 0 ? "Zebra pie" : `Dish ${i}`;
      insertItem.run(insertMeal.run(userId, day, title).lastInsertRowid, title);
    }
    db.exec("COMMIT");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").get(userId).n, meals);

    // Nothing matches: the answer says it stopped, and a meal further back than the bound is not reached.
    assert.deepEqual(await get("nothingmatchesthis"), { meals: [], more: true });
    assert.deepEqual(await get("zebra"), { meals: [], more: true }, "the oldest of 30,000 is past the bound");
    assert.equal((await get("dish%2029999")).meals.length, 1, "a recent meal is found");
    assert.equal((await get("dish%2029500")).meals.length, 1);
    const far = await get("dish%2028000");
    assert.deepEqual(far, { meals: [], more: true }, "2,000 meals back is past the bound of 1,000");
    assert.equal((await get("dish")).meals.length, 100);
  } finally {
    srv.close();
  }
  // The real default, 10,000, against the same 30,000 meals: one within the newest 10,000 is found,
  // one further back is not, and the answer says more.
  const real = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  const srv2 = await new Promise((resolve) => { const s = real.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const login = await fetch(`http://127.0.0.1:${srv2.address().port}/api/login`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Heavy", password: "longenough" }),
    });
    assert.equal(login.status, 200);
    const cookie2 = login.headers.get("set-cookie").split(";")[0];
    const get2 = async (q) => (await fetch(`http://127.0.0.1:${srv2.address().port}/api/meals/recent?q=${q}`, { headers: { cookie: cookie2 } })).json();
    assert.equal((await get2("dish%2020500")).meals.length, 1, "within the newest 10,000");
    assert.deepEqual(await get2("dish%2015000"), { meals: [], more: true });
    assert.deepEqual(await get2("zebra"), { meals: [], more: true });
  } finally {
    srv2.close();
  }
});

test("a person with fewer meals than the bound is searched through, and nothing says more", async () => {
  const me = await person("Light");
  for (let i = 0; i < 5; i++) await save(me, dayBack(i), `Meal ${i}`);
  assert.deepEqual((await me("GET", "/api/meals/recent?q=nothing")).body, { meals: [], more: false });
});

test("more is exact at the bound: a person with one less, exactly, and one more than the bound (#195)", async () => {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, limits: { recentExamined: 400 },
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    for (const [count, more] of [[399, false], [400, false], [401, true]]) {
      const reg = await fetch(`${url}/api/register`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `Edge${count}`, password: "longenough", familyCode: "pancakes", ...BOXES }),
      });
      assert.equal(reg.status, 201);
      const cookie = reg.headers.get("set-cookie").split(";")[0];
      const userId = db.prepare("SELECT id FROM users WHERE name = ?").get(`Edge${count}`).id;
      const insert = db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (?, '2026-11-01', ?, 'manual')");
      for (let i = 0; i < count; i++) insert.run(userId, `Dish ${i}`);
      const res = await (await fetch(`${url}/api/meals/recent?q=nothingmatches`, { headers: { cookie } })).json();
      assert.deepEqual(res, { meals: [], more }, `${count} meals`);
    }
  } finally {
    srv.close();
  }
});
