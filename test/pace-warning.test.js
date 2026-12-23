import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { ADVISED_PACE_PCT, goalWeightOn, paceAboveAdvised, paceToReach, planForDay } from "../server/plan.js";

// A pace worked out from a goal date is not capped at 1% a week; above it the app says it is faster than usually advised.
// A pace sent as a number is still held to 1% a week at most.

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

/** One person's phone: remembers its session cookie. */
function client() {
  let cookie = "";
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
  };
}

test("the warning applies above 1% a week and not at or below it", () => {
  assert.equal(ADVISED_PACE_PCT, 1);
  assert.equal(paceAboveAdvised(1), false, "exactly 1%");
  assert.equal(paceAboveAdvised(0.99), false);
  assert.equal(paceAboveAdvised(0), false);
  assert.equal(paceAboveAdvised(null), false, "no plan");
  assert.equal(paceAboveAdvised(1.01), true, "just above");
  assert.equal(paceAboveAdvised(3), true);
});

test("a pace worked out from a date is not held to 1%", () => {
  // 300 lb to 271.5 lb in 10 days is far above 1% a week.
  const pace = paceToReach(300, 271.5, 10);
  assert.ok(pace > 1, `pace ${pace}`);
  // The goal line lands on the goal weight on that day, as it does for any pace.
  const user = { plan_start_day: "2026-09-01", pace_pct: pace, goal_weight_lb: 271.5 };
  assert.ok(Math.abs(goalWeightOn(user, 300, "2026-09-11") - 271.5) < 1e-9);
  // Whatever the goal and the date, the pace stays under 700 (at 700 the goal line's daily factor is 0, so it would be at nothing after one day).
  assert.ok(paceToReach(500, 20, 1) < 700);
});

test("a pace above 1% takes a bigger deficit, and the calorie floor still holds", () => {
  const user = {
    sex: "male", birth_year: 1979, height_in: 66, activity: 1.55, goal_weight_lb: null,
    plan_start_day: "2026-09-01", pace_pct: 1,
  };
  const weights = [{ day: "2026-09-01", weight_lb: 236.4 }];
  const at1 = planForDay(user, weights, "2026-09-01");
  const at15 = planForDay({ ...user, pace_pct: 1.5 }, weights, "2026-09-01");
  assert.ok(Math.abs(at15.deficit / at1.deficit - 1.5) < 0.01, `${at1.deficit} then ${at15.deficit}`);
  const huge = planForDay({ ...user, pace_pct: 50 }, weights, "2026-09-01");
  assert.equal(huge.calorie_goal, 1500, "the male floor");
  assert.equal(huge.floored, true);
  const she = planForDay({ ...user, sex: "female", pace_pct: 50 }, weights, "2026-09-01");
  assert.equal(she.calorie_goal, 1200, "the female floor");
});

test("a pace sent as a number is still held to 1%; only a pace worked out from a date may be above it", async () => {
  const ann = client();
  await ann("POST", "/api/register", {
    name: "Ann", password: "longenough", familyCode: "pancakes", adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version,
  });
  assert.equal((await ann("PUT", "/api/weights/2026-09-01", { weight_lb: 300 })).status, 200);
  const plan = { sex: "male", birth_year: 1979, height_in: 66, activity: 1.55, goal_weight_lb: null, start_day: "2026-09-01" };

  const over = await ann("PUT", "/api/plan", { ...plan, pace_pct: 1.01 });
  assert.equal(over.status, 400, "a pace just above 1 sent as a number is refused");
  const exactly = await ann("PUT", "/api/plan", { ...plan, pace_pct: 1 });
  assert.equal(exactly.status, 200, "exactly 1 is saved");
  assert.equal(exactly.body.user.pace_pct, 1);
  assert.equal(exactly.body.user.pace_faster_than_advised, false);

  // 300 lb to 271.5 lb by 2026-09-11 needs far more than 1% a week; as a date it is saved at that pace.
  const { pace_pct, ...byDate } = { ...plan, pace_pct: 0, goal_weight_lb: 271.5, goal_day: "2026-09-11" };
  const dated = await ann("PUT", "/api/plan", byDate);
  assert.equal(dated.status, 200, "a date needing more than 1% a week is saved");
  assert.ok(dated.body.user.pace_pct > 1, `pace ${dated.body.user.pace_pct}`);
  assert.equal(dated.body.user.pace_faster_than_advised, true);
});

// The page: planLine is extracted from public/app.js, as the other page tests do.
const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(first)}; update test/pace-warning.test.js`);
  return APP_JS.slice(start, end + last.length);
}
const HELPERS = fromAppJs("const round = (n)", "\n};\n");
const WARNING = fromAppJs("const PACE_WARNING = ", ";\n");
const makePlanLine = new Function("state", `${HELPERS}${WARNING}${fromAppJs("function planLine(plan) {", "\n}\n")} return planLine;`);

test("the page's plan line carries the warning above 1% and not at or below it", () => {
  const plan = { tdee: 2800, weight_lb: 236.4, reached_goal: false, deficit: 1200, adjustment: 0, floored: false, calorie_goal: 1600 };
  const line = (user) => makePlanLine({ user })(plan);
  const warning = "That is faster than usually advised.";
  assert.ok(line({ pace_pct: 1.5, pace_faster_than_advised: true }).includes(warning));
  assert.ok(!line({ pace_pct: 1, pace_faster_than_advised: false }).includes(warning));
  assert.ok(!line({ pace_pct: 0.5, pace_faster_than_advised: false }).includes(warning));
});
