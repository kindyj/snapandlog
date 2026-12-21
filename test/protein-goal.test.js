// The daily protein goal (issue #85): 1 g per pound of GOAL weight unless the person gave their own.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { proteinGoal } from "../server/plan.js";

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

/** One person's phone. `raw` sends a body exactly as given, for what JSON.stringify cannot write. */
function client() {
  let cookie = "";
  const call = async (method, url, body, raw) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined || raw ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, text, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
  };
  return call;
}
async function person(name) {
  const c = client();
  assert.equal((await c("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  return c;
}
const plan = (goal_weight_lb) => ({
  sex: "male", birth_date: "1980-01-01", height_in: 70, activity: 1.4, pace_pct: 0.5, start_day: "2026-12-01", goal_weight_lb,
});
const DAY = "/api/days/2026-12-01";
const stored = (name) => db.prepare("SELECT protein_goal_g AS g FROM users WHERE name = ?").get(name).g;

test("proteinGoal: a gram per pound of goal weight, rounded; an own number wins; neither means none", () => {
  assert.deepEqual(proteinGoal({ goal_weight_lb: 180 }), { goal_g: 180, default_g: 180, own: false });
  assert.deepEqual(proteinGoal({ goal_weight_lb: 180.6 }), { goal_g: 181, default_g: 181, own: false });
  assert.deepEqual(proteinGoal({ goal_weight_lb: 180, protein_goal_g: 150 }), { goal_g: 150, default_g: 180, own: true });
  assert.deepEqual(proteinGoal({ protein_goal_g: 120 }), { goal_g: 120, default_g: null, own: true });
  assert.deepEqual(proteinGoal({}), { goal_g: null, default_g: null, own: false });
  assert.deepEqual(proteinGoal({ goal_weight_lb: null, protein_goal_g: null }), { goal_g: null, default_g: null, own: false });
});

test("no goal weight and no number of their own: no protein goal", async () => {
  const ann = await person("PAnn");
  const day = (await ann("GET", DAY)).body;
  assert.equal(day.protein_goal_g, null);
  assert.equal(day.protein_goal_own, false);
  assert.equal((await ann("GET", "/api/me")).body.user.protein_goal_g, null);
});

test("the default follows the goal weight, an own number overwrites it, and clearing goes back", async () => {
  const bob = await person("PBob");
  assert.equal((await bob("PUT", "/api/plan", plan(180))).status, 200);
  let day = (await bob("GET", DAY)).body;
  assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [180, false]);
  assert.equal(stored("PBob"), null, "the default is worked out, not stored");

  const set = await bob("PUT", "/api/protein-goal", { protein_goal_g: 150 });
  assert.equal(set.status, 200);
  assert.equal(set.body.user.protein_goal_g, 150);
  day = (await bob("GET", DAY)).body;
  assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [150, true]);

  await bob("PUT", "/api/plan", plan(170)); // the goal weight moves; the person's own number does not
  assert.equal((await bob("GET", DAY)).body.protein_goal_g, 150);

  const cleared = await bob("PUT", "/api/protein-goal", { protein_goal_g: null });
  assert.equal(cleared.body.user.protein_goal_g, null);
  day = (await bob("GET", DAY)).body;
  assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [170, false], "back to the default, which followed the goal weight");
  assert.equal(stored("PBob"), null);
});

test("a number of their own with no goal weight is the goal", async () => {
  const cy = await person("PCy");
  await cy("PUT", "/api/protein-goal", { protein_goal_g: 120 });
  const day = (await cy("GET", DAY)).body;
  assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [120, true]);
});

test("hostile values are refused and change nothing", async () => {
  const dee = await person("PDee");
  await dee("PUT", "/api/protein-goal", { protein_goal_g: 100 });
  const bad = ["150", "", "abc", -5, 0, 9, 2001, 1e9, 1e308, 150.5, 99.999, true, false, [], [150], {}, { v: 1 }];
  for (const value of bad) {
    assert.equal((await dee("PUT", "/api/protein-goal", { protein_goal_g: value })).status, 400, `refused: ${JSON.stringify(value)}`);
  }
  assert.equal((await dee("PUT", "/api/protein-goal", {})).status, 400, "the field is required; clearing is an explicit null");
  assert.equal((await dee("PUT", "/api/protein-goal", { protein_goal_g: 100, calorie_goal: 5 })).status, 400, "no extra fields");
  assert.equal((await dee("PUT", "/api/protein-goal", [150])).status, 400);
  // NaN and Infinity cannot be written in JSON, so a client can only send them as bare words (not JSON at all).
  for (const raw of ['{"protein_goal_g":NaN}', '{"protein_goal_g":Infinity}', '{"protein_goal_g":1e999}', "null", '"x"']) {
    assert.equal((await dee("PUT", "/api/protein-goal", undefined, raw)).status, 400, raw);
  }
  assert.equal((await dee("GET", DAY)).body.protein_goal_g, 100, "unchanged");
  assert.equal((await dee("PUT", "/api/protein-goal", { protein_goal_g: 10 })).status, 200, "the lowest");
  assert.equal((await dee("PUT", "/api/protein-goal", { protein_goal_g: 2000 })).status, 200, "the highest");
});

test("the biggest goal weight still gives a default inside what a person may type", async () => {
  const big = await person("PBig");
  await big("PUT", "/api/plan", plan(1500));
  assert.equal((await big("GET", DAY)).body.protein_goal_g, 1500);
});

test("signed out it is refused, and one person's goal is never another's", async () => {
  assert.equal((await client()("PUT", "/api/protein-goal", { protein_goal_g: 100 })).status, 401);
  const eve = await person("PEve");
  const fay = await person("PFay");
  await eve("PUT", "/api/protein-goal", { protein_goal_g: 222 });
  assert.equal((await fay("GET", DAY)).body.protein_goal_g, null);
  assert.equal((await fay("GET", "/api/me")).body.user.protein_goal_g, null);
  await fay("PUT", "/api/protein-goal", { protein_goal_g: 111 });
  assert.equal((await eve("GET", DAY)).body.protein_goal_g, 222);
  assert.equal(stored("PEve"), 222);
});

test("proteinGoal: a worked-out goal below 1 g, or from something that is not a number, is no goal", () => {
  for (const goal_weight_lb of [0, -5, -0.4, 0.4, 0.49, null, undefined, "180", NaN, Infinity, -Infinity, {}, [], true]) {
    assert.deepEqual(proteinGoal({ goal_weight_lb }), { goal_g: null, default_g: null, own: false }, String(goal_weight_lb));
  }
  assert.equal(proteinGoal({ goal_weight_lb: 0.5 }).goal_g, 1, "0.5 rounds to 1 g, which is a goal");
});

test("an own number written straight into the database that is not an integer from 10 to 2000 is treated as absent", async () => {
  const ivy = await person("PIvy");
  await ivy("PUT", "/api/plan", plan(170));
  const set = db.prepare("UPDATE users SET protein_goal_g = ? WHERE name = 'PIvy'");
  for (const bad of [150.5, -20, 0, 9, 2001, 1e15, "abc", "", "1e3x"]) { // text that looks like a number becomes one in an INTEGER column, so it is not tried
    set.run(bad);
    const day = (await ivy("GET", DAY)).body;
    assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [170, false], `served as absent: ${JSON.stringify(bad)}`);
    assert.equal((await ivy("GET", "/api/me")).body.user.protein_goal_g, null, `${JSON.stringify(bad)} not shown as the own number`);
  }
  set.run(160);
  const day = (await ivy("GET", DAY)).body;
  assert.deepEqual([day.protein_goal_g, day.protein_goal_own], [160, true]);
});

test("the data export carries the person's own number, and only theirs", async () => {
  const gus = await person("PGus");
  const hal = await person("PHal");
  await gus("PUT", "/api/protein-goal", { protein_goal_g: 133 });
  await hal("PUT", "/api/protein-goal", { protein_goal_g: 144 });
  const out = JSON.parse((await gus("GET", "/api/export")).text);
  assert.equal(out.account.protein_goal_g, 133);
  assert.ok(!(await gus("GET", "/api/export")).text.includes("PHal"));
});
