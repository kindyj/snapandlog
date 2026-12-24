// The part of the day an entry belongs to (issue #204): the column, the API that stores it, the data
// export, and the page's two pure functions, which pick the default from the phone's clock and group
// the day for Today.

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
let db;

before(async () => {
  db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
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
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
  };
}
async function person(name) {
  const c = client();
  assert.equal((await c("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  return c;
}
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const food = (name) => ({ name, portion: "100 g", grams: 100, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 });
const meal = (over = {}) => ({ day: "2026-12-02", title: "Rice", source: "manual", items: [food("Rice")], ...over });
const slotOf = (id) => db.prepare("SELECT slot FROM meals WHERE id = ?").get(id).slot;

test("a new database has meals.slot, and the database refuses a value that is not one of the four", () => {
  const fresh = openDb(":memory:");
  assert.ok(fresh.prepare("PRAGMA table_info(meals)").all().some((c) => c.name === "slot"));
  fresh.exec("INSERT INTO users (name, pass_hash) VALUES ('Ann', 'x')");
  for (const slot of ["breakfast", "lunch", "dinner", "snack", null]) {
    fresh.prepare("INSERT INTO meals (user_id, day, title, source, slot) VALUES (1, '2026-12-02', 'x', 'manual', ?)").run(slot);
  }
  assert.throws(() => fresh.prepare("INSERT INTO meals (user_id, day, title, source, slot) VALUES (1, '2026-12-02', 'x', 'manual', 'brunch')").run(), /CHECK/);
});

test("the API takes the four, and refuses anything else with 400 (nothing saved)", async () => {
  const ann = await person("Slotty");
  for (const slot of ["breakfast", "lunch", "dinner", "snack"]) {
    const res = await ann("POST", "/api/meals", meal({ slot }));
    assert.equal(res.status, 201, slot);
    assert.equal(slotOf(res.body.id), slot);
  }
  const before = db.prepare("SELECT COUNT(*) AS n FROM meals").get().n;
  for (const slot of ["brunch", "Breakfast", "", "snacks", null, 1, ["lunch"], {}]) {
    const res = await ann("POST", "/api/meals", meal({ slot }));
    assert.equal(res.status, 400, JSON.stringify(slot));
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, before);
  const none = await ann("POST", "/api/meals", meal());
  assert.equal(none.status, 201, "no slot is still accepted (a page from before)");
  assert.equal(slotOf(none.body.id), null);
  const bad = await ann("PUT", `/api/meals/${none.body.id}`, meal({ slot: "elevenses" }));
  assert.equal(bad.status, 400);
});

test("every way the page saves an entry stores the slot it sent, and the day lists it", async () => {
  const ann = await person("Allroutes");
  const day = "2026-12-03";
  const first = await ann("POST", "/api/meals", meal({ day, title: "Plate", source: "photo", thumb: PHOTO, slot: "dinner" }));
  // Typed numbers, barcode, label and "use up": a manual entry with one food.
  const typed = await ann("POST", "/api/meals", meal({ day, title: "Typed", slot: "snack" }));
  const barcode = await ann("POST", "/api/meals", meal({ day, title: "Barcode", slot: "breakfast", items: [{ ...food("Bar"), portion: "1 bar (45 g)" }] }));
  const label = await ann("POST", "/api/meals", meal({ day, title: "Label", slot: "lunch" }));
  const useUp = await ann("POST", "/api/meals", meal({ day, title: "Use up", slot: "snack" }));
  // Logged again: copies the photo, and takes the slot it is sent, not the old entry's.
  const again = await ann("POST", "/api/meals", meal({ day, title: "Plate", thumb_from: first.body.id, slot: "lunch" }));
  const againNoSlot = await ann("POST", "/api/meals", meal({ day, title: "Plate", thumb_from: first.body.id }));
  assert.deepEqual([first, typed, barcode, label, useUp, again, againNoSlot].map((r) => r.status), Array(7).fill(201));
  assert.equal(slotOf(first.body.id), "dinner");
  assert.equal(slotOf(again.body.id), "lunch", "not the old entry's dinner");
  assert.equal(slotOf(againNoSlot.body.id), null, "the old entry's slot is never copied by the server");
  const listed = (await ann("GET", `/api/days/${day}`)).body.meals;
  assert.equal(listed.length, 7);
  assert.deepEqual(listed.map((m) => m.slot), ["dinner", "snack", "breakfast", "lunch", "snack", "lunch", null]);
  const recent = (await ann("GET", "/api/meals/recent")).body.meals;
  assert.ok(recent.every((m) => "slot" in m), "the log-again list returns it too");
});

test("an edit changes the slot; one with none sent leaves it alone", async () => {
  const ann = await person("Editor");
  const { body: { id } } = await ann("POST", "/api/meals", meal({ slot: "lunch" }));
  assert.equal((await ann("PUT", `/api/meals/${id}`, meal({ title: "Rice again", slot: "dinner" }))).status, 200);
  assert.equal(slotOf(id), "dinner");
  assert.equal((await ann("PUT", `/api/meals/${id}`, meal({ title: "Rice once more" }))).status, 200);
  assert.equal(slotOf(id), "dinner", "a page from before sends none");
  // An old entry (none) can be given one.
  db.prepare("UPDATE meals SET slot = NULL WHERE id = ?").run(id);
  assert.equal((await ann("PUT", `/api/meals/${id}`, meal({ slot: "snack" }))).status, 200);
  assert.equal(slotOf(id), "snack");
});

test("one person cannot set or read another's slot", async () => {
  const ann = await person("Ann204");
  const bob = await person("Bob204");
  const mine = (await ann("POST", "/api/meals", meal({ day: "2026-12-04", title: "Ann's", slot: "lunch" }))).body.id;
  assert.equal((await bob("PUT", `/api/meals/${mine}`, meal({ slot: "dinner" }))).status, 404);
  assert.equal(slotOf(mine), "lunch");
  assert.deepEqual((await bob("GET", "/api/days/2026-12-04")).body.meals, []);
  assert.deepEqual((await bob("GET", "/api/meals/recent")).body.meals, []);
  // Bob logging "again" from Ann's meal copies nothing of hers, slot included.
  const stolen = await bob("POST", "/api/meals", meal({ day: "2026-12-04", thumb_from: mine, slot: "snack" }));
  assert.equal(stolen.status, 404);
  assert.equal((await client()("POST", "/api/meals", meal({ slot: "lunch" }))).status, 401);
});

test("the data export has the slot, null for an older entry", async () => {
  const ann = await person("Exporter204");
  await ann("POST", "/api/meals", meal({ title: "Toast", slot: "breakfast" }));
  const old = (await ann("POST", "/api/meals", meal({ title: "Old" }))).body.id;
  assert.equal(slotOf(old), null);
  const x = (await ann("GET", "/api/export")).body;
  assert.deepEqual(x.meals.map((m) => [m.title, m.slot]), [["Toast", "breakfast"], ["Old", null]]);
});

// ---- the page's pure functions, read out of public/app.js ----

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf("const SLOTS = ");
const block = source.slice(start, source.indexOf("\nconst round = ", start));
const { slotForTime, groupBySlot, SLOTS, SLOT_ENDS } = new Function(`${block}\nreturn { slotForTime, groupBySlot, SLOTS, SLOT_ENDS };`)();
const at = (h, m) => new Date(2026, 11, 2, h, m); // the phone's own zone: local time

test("the default part of the day comes from the local clock, at the boundaries", () => {
  assert.deepEqual(SLOT_ENDS.map(([slot]) => slot), ["breakfast", "lunch", "dinner"], "the times are in one place");
  const cases = [
    [0, 0, "breakfast"], [5, 0, "breakfast"], [10, 29, "breakfast"], [10, 30, "lunch"], [12, 0, "lunch"], [14, 59, "lunch"],
    [15, 0, "dinner"], [18, 30, "dinner"], [20, 59, "dinner"], [21, 0, "snack"], [23, 59, "snack"],
  ];
  for (const [h, m, want] of cases) assert.equal(slotForTime(at(h, m)), want, `${h}:${m}`);
  assert.ok(SLOTS.every(([slot]) => ["breakfast", "lunch", "dinner", "snack"].includes(slot)));
});

test("Today's groups are in order with totals, empty ones kept, and Earlier entries only when there are some", () => {
  const kcal = (m) => m.kcal;
  const empty = groupBySlot([], kcal);
  assert.deepEqual(empty.map((g) => [g.slot, g.label, g.calories, g.meals.length]), [
    ["breakfast", "Breakfast", 0, 0], ["lunch", "Lunch", 0, 0], ["dinner", "Dinner", 0, 0], ["snack", "Snacks", 0, 0],
  ]);
  const meals = [
    { id: 1, slot: "snack", kcal: 100 }, { id: 2, slot: "breakfast", kcal: 300 }, { id: 3, slot: "snack", kcal: 50 },
    { id: 4, slot: null, kcal: 700 }, { id: 5, kcal: 20 }, { id: 6, slot: "dinner", kcal: 600 }, { id: 7, slot: "from-a-newer-server", kcal: 5 },
  ];
  const groups = groupBySlot(meals, kcal);
  assert.deepEqual(groups.map((g) => [g.label, g.calories, g.meals.map((m) => m.id)]), [
    ["Breakfast", 300, [2]], ["Lunch", 0, []], ["Dinner", 600, [6]], ["Snacks", 150, [1, 3]], ["Earlier entries", 725, [4, 5, 7]],
  ]);
  assert.equal(groups.reduce((sum, g) => sum + g.calories, 0), meals.reduce((sum, m) => sum + m.kcal, 0), "nothing is lost or counted twice");
  assert.equal(groups.reduce((sum, g) => sum + g.meals.length, 0), meals.length);
  assert.equal(groupBySlot([{ id: 1, slot: "lunch", kcal: 1 }], kcal).some((g) => g.label === "Earlier entries"), false);
});

test("nothing about the part of the day or the time goes to the AI", () => {
  const analyze = readFileSync(new URL("../server/analyze.js", import.meta.url), "utf8");
  assert.doesNotMatch(analyze, /\bslot\b|breakfast|time of day/i);
});
