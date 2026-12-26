// The Weight screen's road to the goal (issue #109): the arithmetic in server/plan.js, the special
// dates' API, and the page's US holiday suggestions, which are pure and run here as they are.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, cleanDateName, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { goalWeightOn, nextYearly, paceToReach, roadToGoal, tenPoundMarks, weightOn } from "../server/plan.js";
import { listenOn } from "./serve.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// ---------- the arithmetic ----------

test("10 lb marks fall on round numbers, strictly between the two weights, heaviest first", () => {
  assert.deepEqual(tenPoundMarks(268, 214), [260, 250, 240, 230, 220]);
  assert.deepEqual(tenPoundMarks(250, 200), [240, 230, 220, 210], "neither end is a mark");
  assert.deepEqual(tenPoundMarks(250.4, 199.9), [250, 240, 230, 220, 210, 200]);
  assert.deepEqual(tenPoundMarks(268, -Infinity, 2), [260, 250], "at most two");
  assert.deepEqual(tenPoundMarks(25, -Infinity), [20, 10], "never 0 or below");
  assert.deepEqual(tenPoundMarks(200, 198), [], "none between");
});

test("a yearly date falls next on or after today, and 29 February on the 28th in a year without one", () => {
  assert.equal(nextYearly("1985-03-14", "2026-12-06"), "2027-03-14", "a birthday: the year typed does not count");
  assert.equal(nextYearly("2026-12-25", "2026-12-06"), "2026-12-25");
  assert.equal(nextYearly("2026-12-06", "2026-12-06"), "2026-12-06", "today is today, not next year");
  assert.equal(nextYearly("2026-12-05", "2026-12-06"), "2027-12-05", "yesterday's is a year off");
  assert.equal(nextYearly("2024-02-29", "2026-12-06"), "2027-02-28");
  assert.equal(nextYearly("2024-02-29", "2027-03-01"), "2028-02-29");
  assert.equal(nextYearly("2024-02-29", "2028-02-29"), "2028-02-29");
  assert.equal(nextYearly("2001-01-01", "2026-12-31"), "2027-01-01");
});

// Lou: a plan from 268 lb to 214 lb at 1% a week, started 2026-09-01; today is 2026-12-06.
const lou = {
  plan_start_day: "2026-09-01", pace_pct: 1, goal_weight_lb: 214,
  waist_in: 48, waist_weight_lb: 270, shirt_size: "XL", shirt_weight_lb: 277,
};
const louWeights = [
  { day: "2026-09-01", weight_lb: 268 },
  { day: "2026-10-01", weight_lb: 260 },
  { day: "2026-11-01", weight_lb: 251.6 },
  { day: "2026-12-05", weight_lb: 247.8 },
];
const TODAY = "2026-12-06";
const louDates = [
  { name: "Christmas", day: "2026-12-25", yearly: true },
  { name: "Old trip", day: "2026-10-27", yearly: false },
  { name: "Birthday", day: "1985-03-14", yearly: true }, // after the goal date
];
const kinds = (road) => road.rows.map((r) => `${r.kind}${r.passed ? "*" : ""}`);
const row = (road, kind, test = () => true) => road.rows.find((r) => r.kind === kind && test(r));

test("the road needs a day and a weigh-in", () => {
  assert.equal(roadToGoal(lou, louWeights, null, louDates), null);
  assert.equal(roadToGoal(lou, [], TODAY, louDates), null);
});

test("a losing plan: what is left, the rows passed, now, the rows ahead by day, and the goal last", () => {
  const road = roadToGoal(lou, louWeights, TODAY, louDates);
  assert.equal(road.state, "losing");
  assert.equal(road.avg_lb, 247.8);
  assert.equal(road.start_lb, 268);
  assert.equal(road.goal_lb, 214);
  assert.equal(road.to_go_lb, 33.8);
  assert.equal(road.goal_day, "2027-02-06");

  // Passed: in the order they were reached. Then now, then by day, the goal last.
  const passed = road.rows.filter((r) => r.passed);
  assert.deepEqual(passed.map((r) => [r.kind, r.weight_lb, r.day]), [
    ["start", 268, "2026-09-01"], ["mark", 260, "2026-10-01"], ["date", null, "2026-10-27"], ["waist", 258.8, "2026-11-01"], ["mark", 250, "2026-12-05"],
  ]);
  const nowAt = road.rows.findIndex((r) => r.kind === "now");
  assert.ok(road.rows.slice(0, nowAt).every((r) => r.passed) && road.rows.slice(nowAt + 1).every((r) => !r.passed), "passed rows before now, the rest after");
  assert.equal(road.rows.at(-1).kind, "goal", "the goal weight is always the last row");
  assert.equal(road.rows.at(-1).day, "2027-02-06");
  const ahead = road.rows.slice(nowAt + 1, -1);
  for (let i = 1; i < ahead.length; i++) assert.ok(ahead[i - 1].day <= ahead[i].day, `ahead by day: ${ahead[i - 1].day} then ${ahead[i].day}`);

  // The marks are the round numbers from the start down to the goal, none at either end.
  assert.deepEqual(road.rows.filter((r) => r.kind === "mark").map((r) => r.weight_lb), [260, 250, 240, 230, 220]);
  // A mark reached carries the first day the 7-day average got there; one ahead the goal line's day.
  assert.deepEqual(row(road, "mark", (r) => r.weight_lb === 260), { kind: "mark", weight_lb: 260, day: "2026-10-01", reached: true, passed: true });
  const mark230 = row(road, "mark", (r) => r.weight_lb === 230);
  assert.equal(mark230.reached, false);
  assert.ok(goalWeightOn(lou, 268, mark230.day) <= 230 + 1e-9, "the line is at 230 on its day");
  assert.ok(goalWeightOn(lou, 268, shift(mark230.day, -1)) > 230, "and not the day before");
});

test("a special date: the goal line's weight that day, its next day when it repeats, and none past the goal date", () => {
  const road = roadToGoal(lou, louWeights, TODAY, louDates);
  const christmas = row(road, "date", (r) => r.name === "Christmas");
  assert.deepEqual(christmas, {
    kind: "date", name: "Christmas", day: "2026-12-25", yearly: true, weight_lb: Math.round(goalWeightOn(lou, 268, "2026-12-25") * 10) / 10, reached: false, passed: false,
  });
  assert.equal(christmas.weight_lb, 227.4);
  const birthday = row(road, "date", (r) => r.name === "Birthday");
  assert.equal(birthday.day, "2027-03-14", "a yearly date on its next day");
  assert.equal(birthday.weight_lb, null, "after the goal date there is no line to read");
  const old = row(road, "date", (r) => r.name === "Old trip");
  assert.equal(old.passed, true, "a date gone by is folded with the rest");
  assert.equal(old.weight_lb, null);
  // A date that is today has not gone by: it is ahead, with today's weight on the line.
  const today = row(roadToGoal(lou, louWeights, TODAY, [{ name: "Weigh day", day: TODAY, yearly: false }]), "date");
  assert.deepEqual([today.passed, today.day, today.weight_lb], [false, TODAY, Math.round(goalWeightOn(lou, 268, TODAY) * 10) / 10]);
  assert.ok(road.rows.indexOf(birthday) < road.rows.length - 1, "the goal still comes last");
});

test("one row is next: the first weight after now, never a date", () => {
  let next = roadToGoal(lou, louWeights, TODAY, louDates).rows.filter((r) => r.next);
  assert.deepEqual(next.map((r) => [r.kind, r.weight_lb]), [["waist", 247.5]]);
  // The day after the plan began: a date comes before the first mark, and is not next.
  const road = roadToGoal(lou, louWeights.slice(0, 1), "2026-09-02", [{ name: "Soon", day: "2026-09-10", yearly: false }]);
  const nowAt = road.rows.findIndex((r) => r.kind === "now");
  assert.deepEqual(road.rows.slice(nowAt + 1, nowAt + 3).map((r) => [r.kind, r.next ?? false]), [["date", false], ["mark", true]]);
  next = road.rows.filter((r) => r.next);
  assert.equal(next.length, 1);
});

test("the bar runs from the start to the goal: filled to the average, a tick at each mark and size between", () => {
  const { bar } = roadToGoal(lou, louWeights, TODAY, []);
  assert.equal(bar.at, Math.round(((268 - 247.8) / (268 - 214)) * 10_000) / 10_000);
  assert.deepEqual(bar.ticks.map((t) => t.weight_lb), [260, 258.8, 250, 247.5, 240, 236.3, 230.8, 230, 225, 220]);
  for (const t of bar.ticks) {
    // Placed by its weight before rounding to a tenth: within 0.05 lb of where the shown weight is.
    assert.ok(Math.abs(t.at - (268 - t.weight_lb) / (268 - 214)) <= 0.05 / 54 + 1e-4, `${t.weight_lb} sits where it weighs: ${t.at}`);
    assert.equal(t.reached, t.weight_lb >= 247.8);
  }
  assert.deepEqual(bar.ticks.filter((t) => t.next).map((t) => t.weight_lb), [247.5]);
});

test("the goal reached: no pounds to go, the goal row reached on its day, the bar full", () => {
  const late = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-06"].map((day) => ({ day, weight_lb: 200 }));
  const road = roadToGoal(lou, [...louWeights, ...late], TODAY, []);
  assert.equal(road.state, "reached");
  assert.equal(road.to_go_lb, null);
  assert.equal(road.bar.at, 1);
  assert.ok(road.avg_lb <= 214);
  const goal = road.rows.at(-1);
  assert.equal(goal.kind, "goal");
  assert.equal(goal.reached, true);
  assert.equal(goal.day, "2026-12-02", "the first day the 7-day average was at or under it");
  assert.equal(road.rows.filter((r) => r.next).length, 0, "nothing left to be next");
});

test("no plan: the average leads, the next two marks down, the next two sizes, no days, and dates with no weight", () => {
  const nora = { waist_in: 40, waist_weight_lb: 245 };
  const weights = [{ day: "2026-12-01", weight_lb: 245.9 }, { day: "2026-12-06", weight_lb: 244.6 }];
  const road = roadToGoal(nora, weights, TODAY, [{ name: "Beach", day: "2027-02-04", yearly: false }]);
  assert.equal(road.state, "none");
  assert.equal(road.bar, null);
  assert.equal(road.to_go_lb, null);
  assert.deepEqual(road.rows.map((r) => [r.kind, r.weight_lb, r.day]), [
    ["now", 245.3, TODAY], ["mark", 240, null], ["waist", 232.8, null], ["mark", 230, null], ["waist", 220.5, null], ["date", null, "2027-02-04"],
  ]);
  assert.equal(row(road, "mark").next, true);
});

test("a plan with no goal weight: two marks with no days, and dates with no weight however far off (Josh: no dates)", () => {
  const gwen = { plan_start_day: "2026-09-01", pace_pct: 1, goal_weight_lb: null };
  const weights = [{ day: "2026-09-01", weight_lb: 250 }, { day: "2026-12-06", weight_lb: 205.6 }];
  const dates = [
    { name: "Wedding", day: "2028-06-01", yearly: false },
    { name: "Far", day: "2100-12-31", yearly: false },
    { name: "Bday", day: "1985-03-01", yearly: true },
  ];
  const road = roadToGoal(gwen, weights, TODAY, dates);
  assert.equal(road.state, "none");
  assert.equal(road.goal_day, null);
  // After now: the weights heaviest first, then the dates by day, as there is no line to order them by.
  assert.deepEqual(road.rows.map((r) => [r.kind, r.weight_lb, r.day]), [
    ["start", 250, "2026-09-01"], ["now", 205.6, TODAY], ["mark", 200, null], ["mark", 190, null],
    ["date", null, "2027-03-01"], ["date", null, "2028-06-01"], ["date", null, "2100-12-31"],
  ]);
  assert.equal(row(road, "mark").next, true);
});

test("the goal line is never read under the goal weight, at or under 0 lb, or before the plan began", () => {
  // A plan that starts after today: a date before its first day reads nothing (it would read 0 lb).
  const later = { plan_start_day: "2027-01-01", pace_pct: 1, goal_weight_lb: 214 };
  const road = roadToGoal(later, louWeights, TODAY, [{ name: "Before", day: "2026-12-20", yearly: false }, { name: "After", day: "2027-01-10", yearly: false }]);
  assert.equal(row(road, "date", (r) => r.name === "Before").weight_lb, null);
  assert.ok(row(road, "date", (r) => r.name === "After").weight_lb > 214);
  assert.equal(row(road, "start"), undefined, "the start row waits for its day");

  // Many plans, weigh-ins and dates: every weight read from the line is between the goal and the
  // start, on a day from the plan's first to the goal's.
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
  let read = 0;
  for (let i = 0; i < 2000; i++) {
    const startDay = day(Math.floor(rand() * 900));
    const today = day(Math.floor(rand() * 1200));
    const start = 120 + rand() * 300;
    const goal = rand() < 0.2 ? null : Math.round(start * (0.5 + rand() * 0.6));
    const user = { plan_start_day: startDay, pace_pct: [0, 0.25, 0.5, 1][Math.floor(rand() * 4)], goal_weight_lb: goal };
    const weights = [{ day: startDay, weight_lb: Math.round(start * 10) / 10 }, { day: today, weight_lb: Math.round(start * (0.7 + rand() * 0.4) * 10) / 10 }];
    const dates = Array.from({ length: 6 }, (_, k) => ({ name: `d${k}`, day: day(Math.floor(rand() * 2000) - 400), yearly: rand() < 0.3 }));
    const r = roadToGoal(user, weights, today, dates);
    for (const d of r.rows.filter((x) => x.kind === "date" && x.weight_lb != null)) {
      read += 1;
      const where = JSON.stringify({ user, today, d });
      assert.ok(goal != null && r.state !== "gaining", `a line is read only with a goal weight it falls to: ${where}`);
      assert.ok(d.weight_lb >= goal && d.weight_lb > 0 && d.weight_lb <= r.start_lb + 0.1, `between the goal and the start: ${where}`);
      assert.ok(d.day >= startDay && d.day <= r.goal_day, `from the plan's first day to the goal's: ${where}`);
    }
  }
  assert.ok(read > 500, `enough dates read the line to mean something (${read})`);
});

test("everything is compared as it is shown, to a tenth of a pound, so no two rows disagree", () => {
  // A start week averaging 230.033, and a current week whose averages are 190.2, 190.1 and 190.033.
  const user = { plan_start_day: "2026-11-01", pace_pct: 1, goal_weight_lb: 150 };
  const week = (end, lbs) => lbs.map((lb, k) => ({ day: shift(end, -k), weight_lb: lb }));
  const weights = [...week("2026-11-01", [230.1, 230.0, 230.0]), ...week("2026-12-06", [189.9, 190.0, 190.2])];
  const road = roadToGoal(user, weights, TODAY, []);
  assert.equal(road.start_lb, 230);
  assert.equal(road.avg_lb, 190);
  assert.ok(!road.rows.some((r) => r.kind === "mark" && r.weight_lb >= 230), "no mark at or above the start");
  const m190 = row(road, "mark", (r) => r.weight_lb === 190);
  assert.equal(m190.reached, true, "the average shows 190, so 190 is reached");
  assert.equal(m190.passed, true);
  assert.equal(m190.day, "2026-12-06", "the first weigh-in day whose average shows 190");
  assert.equal(row(road, "mark", (r) => r.next).weight_lb, 180);

  // Averages on the edge of a tenth (x9.95), and sums that come out a hair off (190.00000000000003):
  // whatever the average shows, a weight not reached is lighter, one reached is not.
  for (const lbs of [[219.9, 220.0], [229.9, 230], [210.1, 210.0, 209.9], [210.3, 209.9, 209.8], [220.05], [219.95], [249.95, 249.95]]) {
    const w = [{ day: "2026-11-01", weight_lb: 268 }, ...week(TODAY, lbs)];
    const r = roadToGoal({ ...lou, plan_start_day: "2026-11-01" }, w, TODAY, []);
    const now = row(r, "now").weight_lb;
    for (const m of r.rows.filter((x) => ["mark", "waist", "shirt", "goal"].includes(x.kind))) {
      if (m.reached) assert.ok(now <= m.weight_lb, `${lbs}: ${m.kind} ${m.weight_lb} reached at ${now}`);
      else assert.ok(now > m.weight_lb, `${lbs}: ${m.kind} ${m.weight_lb} not reached at ${now}`);
    }
    for (const t of r.bar.ticks) assert.equal(t.reached, now <= t.weight_lb, `${lbs}: tick ${t.weight_lb}`);
  }
});

test("a size that falls on the goal weight is a row, but no tick: the end of the bar is the goal", () => {
  const road = roadToGoal({ ...lou, waist_weight_lb: 269.8, goal_weight_lb: 247.3 }, louWeights, TODAY, []);
  assert.ok(row(road, "waist", (r) => r.waist_in === 44 && r.weight_lb === 247.3), "the size is on the road");
  assert.ok(road.bar.ticks.every((t) => t.at > 0 && t.at < 1), "no tick on either end");
  assert.ok(!road.bar.ticks.some((t) => t.weight_lb === 247.3));
});

test("an average exactly at a mark reaches it, and exactly at the goal weight reaches the goal", () => {
  const atMark = roadToGoal(lou, [...louWeights.slice(0, 3), { day: "2026-12-05", weight_lb: 250 }, { day: TODAY, weight_lb: 250 }], TODAY, []);
  assert.equal(atMark.avg_lb, 250);
  assert.equal(row(atMark, "mark", (r) => r.weight_lb === 250).reached, true);
  const atGoal = roadToGoal(lou, [...louWeights.slice(0, 3), { day: "2026-12-05", weight_lb: 214 }, { day: TODAY, weight_lb: 214 }], TODAY, []);
  assert.equal(atGoal.avg_lb, 214);
  assert.equal(atGoal.state, "reached");
  assert.equal(atGoal.rows.at(-1).reached, true);
});

test("Reached: the day the person last got under the weight and stayed, before the plan or after it", () => {
  // Under 250 lb long before this plan, back up to 268 when it began, under 250 again in December.
  const again = roadToGoal(lou, [{ day: "2025-01-01", weight_lb: 245 }, ...louWeights], TODAY, []);
  assert.equal(row(again, "mark", (r) => r.weight_lb === 250).day, "2026-12-05", "not 2025: they climbed back over it since");
  // The review's regain case: 220 lb in January, up to 281 by August, 268 when the plan began. A
  // waist of 48 at 279.8 lb puts size 46 at 268.1 lb: they got back into it on the plan's first day,
  // not in January, when they weighed 220 and were gaining.
  const regain = roadToGoal(
    { plan_start_day: "2026-09-01", pace_pct: 1, goal_weight_lb: 214, waist_in: 48, waist_weight_lb: 279.8 },
    [
      { day: "2026-01-05", weight_lb: 220 },
      { day: "2026-04-01", weight_lb: 252 },
      { day: "2026-08-01", weight_lb: 281 },
      { day: "2026-09-01", weight_lb: 268 },
      { day: "2026-12-05", weight_lb: 256 },
    ],
    TODAY, [],
  );
  const size46 = row(regain, "waist", (r) => r.waist_in === 46);
  assert.deepEqual([size46.weight_lb, size46.reached, size46.day], [268.1, true, "2026-09-01"]);
  // A smaller waist that fits at a weight above the start: the 7-day average first got under it in
  // June, before the plan began, and that is the day shown, not the plan's first day.
  const user = { plan_start_day: "2026-09-01", pace_pct: 1, goal_weight_lb: 214, waist_in: 48, waist_weight_lb: 289 };
  const weights = [
    { day: "2026-05-01", weight_lb: 281 },
    { day: "2026-06-01", weight_lb: 274 },
    { day: "2026-09-01", weight_lb: 268 },
    { day: "2026-12-05", weight_lb: 247.8 },
  ];
  const road = roadToGoal(user, weights, TODAY, []);
  const above = road.rows.filter((r) => r.kind === "waist" && r.reached && r.weight_lb >= 268);
  assert.ok(above.length > 0, "a size above the start");
  for (const r of above) assert.equal(r.day, r.weight_lb >= 274 ? "2026-06-01" : "2026-09-01", `${r.waist_in} in at ${r.weight_lb} lb`);
  assert.ok(above.some((r) => r.day === "2026-06-01"), "one reached before the plan began");
  assert.equal(road.rows[0].kind, "waist", "reached before the plan began, so before the start row");
});

test("a row reached with no weigh-in day to show comes after the passed rows that have one", () => {
  // The average falls to 180 only today, as 1 December leaves the week; no weigh-in day's average was 180.
  const user = { plan_start_day: "2026-12-01", pace_pct: 1, goal_weight_lb: 150 };
  const weights = [{ day: "2026-12-01", weight_lb: 200 }, { day: "2026-12-05", weight_lb: 180 }];
  const road = roadToGoal(user, weights, "2026-12-09", [{ name: "Party", day: "2026-12-07", yearly: false }]);
  assert.equal(road.avg_lb, 180);
  assert.deepEqual(road.rows.filter((r) => r.passed).map((r) => [r.kind, r.weight_lb, r.day]), [
    ["start", 200, "2026-12-01"], ["mark", 190, "2026-12-05"], ["date", null, "2026-12-07"], ["mark", 180, null],
  ]);
});

test("the goal row shows the goal date the person picked", () => {
  // 245.7 to 244.1 lb over 365 days: worked out again from the pace, the day comes out one late.
  const start = "2026-01-01";
  const pace = paceToReach(245.7, 244.1, 365);
  const user = { plan_start_day: start, pace_pct: pace, goal_weight_lb: 244.1 };
  const weights = [{ day: start, weight_lb: 245.7 }];
  assert.equal(roadToGoal(user, weights, "2026-06-01", []).goal_day, "2027-01-02", "the pace alone gives the day after");
  const picked = roadToGoal({ ...user, goal_day: "2027-01-01" }, weights, "2026-06-01", [{ name: "Late", day: "2027-01-02", yearly: false }]);
  assert.equal(picked.goal_day, "2027-01-01");
  assert.equal(picked.rows.at(-1).day, "2027-01-01");
  assert.equal(row(picked, "date").weight_lb, null, "past the goal date the line is not read");
});

test("a pace of zero: no days on weights and no weights on dates", () => {
  const road = roadToGoal({ ...lou, pace_pct: 0 }, louWeights, TODAY, louDates);
  assert.equal(road.state, "losing");
  assert.equal(road.goal_day, null);
  for (const r of road.rows.filter((r) => !r.passed && r.kind !== "now")) {
    if (r.kind === "date") assert.equal(r.weight_lb, null, r.name);
    else assert.equal(r.day, null, `${r.kind} ${r.weight_lb}`);
  }
  // With no line, the weights come heaviest first, then the dates by day, then the goal.
  const ahead = road.rows.filter((r) => !r.passed && r.kind !== "now");
  assert.deepEqual(ahead.map((r) => r.kind).slice(-3), ["date", "date", "goal"]);
});

test("gaining: no 10 lb marks, no bar, dates with no weight, the goal last", () => {
  const gus = { plan_start_day: "2026-11-06", pace_pct: 0.5, goal_weight_lb: 200, waist_in: 34, waist_weight_lb: 190 };
  const weights = [{ day: "2026-11-06", weight_lb: 180 }, { day: "2026-12-06", weight_lb: 183.9 }];
  const road = roadToGoal(gus, weights, TODAY, [{ name: "Wedding", day: "2027-01-20", yearly: false }]);
  assert.equal(road.state, "gaining");
  assert.equal(road.bar, null);
  assert.equal(road.to_go_lb, null);
  assert.deepEqual(kinds(road), ["start*", "now", "date", "goal"]);
  assert.equal(row(road, "date").weight_lb, null);
  assert.deepEqual(road.rows.at(-1), { kind: "goal", weight_lb: 200, day: null, reached: false, passed: false, next: true });
});

test("the road reads no clock: the same weigh-ins on another day give that day's road", () => {
  const a = roadToGoal(lou, louWeights, "2026-12-06", louDates);
  const b = roadToGoal(lou, louWeights, "2026-12-26", louDates);
  assert.equal(row(a, "date", (r) => r.name === "Christmas").day, "2026-12-25");
  assert.equal(row(b, "date", (r) => r.name === "Christmas").day, "2027-12-25", "Christmas has passed by the 26th");
  assert.equal(row(b, "now").day, "2026-12-26");
  assert.equal(weightOn(louWeights, "2026-12-26"), 247.8, "the average is the same; only the day moved");
});

function shift(day, days) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------- the special dates' API ----------

let server;
let base;
let db;

before(async () => {
  db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  server = await listenOn(app);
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
  const phone = client();
  const res = await phone("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return phone;
}
const GONE = { status: 404, body: { error: "That date is no longer saved." } };

test("special dates need a signed-in person", async () => {
  const nobody = client();
  assert.equal((await nobody("POST", "/api/special-dates", { name: "Trip", day: "2027-01-01" })).status, 401);
  assert.equal((await nobody("PUT", "/api/special-dates/1", { name: "Trip", day: "2027-01-01" })).status, 401);
  assert.equal((await nobody("DELETE", "/api/special-dates/1")).status, 401);
});

test("a special date is added, changed and removed, and shows on the road with the goal line's weight that day", async () => {
  const ray = await person("RoadRay");
  assert.equal((await ray("PUT", "/api/weights/2026-09-01", { weight_lb: 268 })).status, 200);
  assert.equal((await ray("PUT", "/api/weights/2026-12-05", { weight_lb: 247.8 })).status, 200);
  const plan = { sex: "male", birth_year: 1985, height_in: 70, activity: 1.375, pace_pct: 1, goal_weight_lb: 214, start_day: "2026-09-01" };
  assert.equal((await ray("PUT", "/api/plan", plan)).status, 200, "a plan");

  const added = await ray("POST", "/api/special-dates", { name: "  Christmas  ", day: "2026-12-25", yearly: true });
  assert.equal(added.status, 201);
  assert.deepEqual(added.body.special_date, { id: added.body.special_date.id, name: "Christmas", day: "2026-12-25", yearly: true });
  const trip = (await ray("POST", "/api/special-dates", { name: "Trip", day: "2027-01-10" })).body.special_date;
  assert.equal(trip.yearly, false, "one day only unless it says it repeats");

  let log = (await ray("GET", `/api/weights?today=${TODAY}`)).body;
  assert.deepEqual(log.special_dates.map((d) => d.name), ["Christmas", "Trip"]);
  assert.equal(log.weigh_ins, 2);
  const shown = log.road.rows.find((r) => r.name === "Christmas");
  assert.equal(shown.day, "2026-12-25");
  assert.equal(shown.weight_lb, 227.4);

  const changed = await ray("PUT", `/api/special-dates/${trip.id}`, { name: "Beach trip", day: "2027-01-11", yearly: false });
  assert.deepEqual(changed, { status: 200, body: { special_date: { id: trip.id, name: "Beach trip", day: "2027-01-11", yearly: false } } });
  assert.deepEqual((await ray("DELETE", `/api/special-dates/${trip.id}`)).body, { ok: true });
  assert.deepEqual(await ray("DELETE", `/api/special-dates/${trip.id}`), GONE, "deleted once");
  assert.deepEqual(await ray("PUT", `/api/special-dates/${trip.id}`, { name: "Again", day: "2027-01-11" }), GONE);

  log = (await ray("GET", "/api/weights")).body;
  assert.deepEqual(log.special_dates.map((d) => d.name), ["Christmas"]);
  assert.equal(log.road, null, "no day from the phone, no road");
});

test("a special date changed to repeat every year is kept so, and the road shows its next day", async () => {
  const uri = await person("RoadUri");
  assert.equal((await uri("PUT", "/api/weights/2026-12-05", { weight_lb: 180 })).status, 200);
  const { id } = (await uri("POST", "/api/special-dates", { name: "Birthday", day: "2027-06-01" })).body.special_date;

  // A birthday typed with its real year, which only a date that repeats may have.
  const birthday = { name: "Birthday", day: "1950-06-01", yearly: true };
  const changed = await uri("PUT", `/api/special-dates/${id}`, birthday);
  assert.deepEqual(changed, { status: 200, body: { special_date: { id, ...birthday } } });

  const log = (await uri("GET", `/api/weights?today=${TODAY}`)).body;
  assert.deepEqual(log.special_dates, [{ id, ...birthday }], "saved, not only answered");
  assert.equal(log.road.rows.find((r) => r.name === "Birthday").day, "2027-06-01");
});

test("one person never reaches another's special dates, and hears what they would for one that is not there", async () => {
  const amy = await person("RoadAmy");
  const bo = await person("RoadBo");
  const amys = (await amy("POST", "/api/special-dates", { name: "Amy's surgery", day: "2027-02-01" })).body.special_date;
  const nothing = amys.id + 1000;

  for (const id of [amys.id, nothing]) {
    assert.deepEqual(await bo("PUT", `/api/special-dates/${id}`, { name: "Mine now", day: "2027-02-02" }), GONE, `PUT ${id}`);
    assert.deepEqual(await bo("DELETE", `/api/special-dates/${id}`), GONE, `DELETE ${id}`);
  }
  for (const id of ["0", "01", "abc", "1e3", "-1", "9999999999999999"]) {
    assert.deepEqual(await bo("DELETE", `/api/special-dates/${id}`), GONE, `DELETE ${id}`);
  }
  assert.deepEqual((await bo("GET", `/api/weights?today=${TODAY}`)).body.special_dates, []);
  assert.deepEqual((await amy("GET", `/api/weights?today=${TODAY}`)).body.special_dates, [{ id: amys.id, name: "Amy's surgery", day: "2027-02-01", yearly: false }]);
});

test("a special date's name is checked and cleaned, and its day must be real", async () => {
  const cy = await person("RoadCy");
  const add = (body) => cy("POST", "/api/special-dates", body);
  const named = async (name) => (await add({ name, day: "2027-05-01" })).body;

  // Bidi controls are taken out; line breaks and tabs become one space; markup is just text.
  assert.equal((await named("‮gnirps‏⁦ break⁩")).special_date.name, "gnirps break");
  assert.equal((await named("Beach\n\ttrip \u0000now")).special_date.name, "Beach trip now");
  assert.equal((await named("<img src=x onerror=alert(1)>")).special_date.name, "<img src=x onerror=alert(1)>");
  assert.equal((await named("Family 👨‍👩‍👧 trip")).special_date.name, "Family 👨‍👩‍👧 trip", "a joined emoji holds together");
  assert.equal((await named("a\uD800b")).special_date.name, "ab", "a lone surrogate is dropped");
  assert.equal((await named("x".repeat(LIMITS.specialDateChars))).special_date.name.length, LIMITS.specialDateChars);
  // The limit counts the name as kept: controls taken out and spaces run together do not count.
  const padded = `‮  ${"x".repeat(30)}   ⁦${"y".repeat(LIMITS.specialDateChars - 31)}⁩ ‏`;
  assert.equal((await named(padded)).special_date.name, `${"x".repeat(30)} ${"y".repeat(LIMITS.specialDateChars - 31)}`);
  assert.equal((await named("Café")).special_date.name, "Café", "a letter with a combining accent shows");
  assert.equal((await named("❤")).special_date.name, "❤", "a symbol alone shows");

  for (const [body, error] of [
    [{ name: "", day: "2027-05-01" }, "Give the date a name."],
    [{ name: " ‮​\t", day: "2027-05-01" }, "Give the date a name."],
    [{ day: "2027-05-01" }, "name: Give the date a name."],
    // Names that draw nothing: only combining marks, the braille blank, tag characters, a Hangul filler.
    [{ name: "́̈", day: "2027-05-01" }, "Give the date a name."],
    [{ name: "⠀⠀", day: "2027-05-01" }, "Give the date a name."],
    [{ name: "\u{E0054}\u{E0072}\u{E0069}\u{E0070}", day: "2027-05-01" }, "Give the date a name."],
    [{ name: "ㅤ ᅟ", day: "2027-05-01" }, "Give the date a name."],
    [{ name: "x".repeat(LIMITS.specialDateChars + 1), day: "2027-05-01" }, `A date's name can be at most ${LIMITS.specialDateChars} characters.`],
    [{ name: "Trip", day: "2027-02-30" }, null],
    [{ name: "Trip", day: "1999-12-31" }, null],
    [{ name: "Trip", day: "2101-01-01", yearly: true }, null],
    [{ name: "Birthday", day: "1899-12-31", yearly: true }, null],
    [{ name: "Trip", day: "27-1-1" }, null],
    [{ name: "Trip", day: "2027-05-01", yearly: "yes" }, null],
    [{ name: "Trip", day: "2027-05-01", user_id: 1 }, null],
  ]) {
    const res = await add(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    if (error) assert.equal(res.body.error, error, JSON.stringify(body));
  }
  // A date that repeats may be a birthday, from 1900.
  assert.equal((await add({ name: "Birthday", day: "1950-06-01", yearly: true })).status, 201);
  // A change is checked the same way.
  const id = (await add({ name: "Trip", day: "2027-05-01" })).body.special_date.id;
  assert.equal((await cy("PUT", `/api/special-dates/${id}`, { name: "‮", day: "2027-05-01" })).status, 400);
  assert.equal((await cy("PUT", `/api/special-dates/${id}`, { name: "Trip", day: "1999-05-01" })).status, 400);
});

test("cleaning a name leaves nothing that reorders or breaks the line", () => {
  for (const c of ["؜", "‎", "‏", "‪", "‫", "‬", "‭", "‮", "⁦", "⁧", "⁨", "⁩"]) {
    assert.equal(cleanDateName(`a${c}b`), "ab", `U+${c.codePointAt(0).toString(16)}`);
  }
  assert.equal(cleanDateName("a\r\nb c\u0085d"), "a b c d");
  assert.equal(cleanDateName("  a   b  "), "a b");
});

test(`an account holds at most ${LIMITS.specialDates} special dates`, async () => {
  const dee = await person("RoadDee");
  const ids = [];
  for (let i = 0; i < LIMITS.specialDates; i++) {
    const res = await dee("POST", "/api/special-dates", { name: `Date ${i}`, day: "2027-01-01" });
    assert.equal(res.status, 201, `date ${i}`);
    ids.push(res.body.special_date.id);
  }
  const over = await dee("POST", "/api/special-dates", { name: "One more", day: "2027-01-01" });
  assert.deepEqual(over, { status: 429, body: { error: `You have ${LIMITS.specialDates} special dates, the most an account can hold. Remove one to add another.` } });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM special_dates WHERE user_id = (SELECT id FROM users WHERE name = 'RoadDee')").get().n, LIMITS.specialDates);
  // A change is not a new one, and a place freed is taken again.
  assert.equal((await dee("PUT", `/api/special-dates/${ids[0]}`, { name: "Changed", day: "2027-01-02" })).status, 200);
  assert.equal((await dee("DELETE", `/api/special-dates/${ids[1]}`)).status, 200);
  assert.equal((await dee("POST", "/api/special-dates", { name: "One more", day: "2027-01-01" })).status, 201);
  // Someone else's count is their own.
  assert.equal((await (await person("RoadEd"))("POST", "/api/special-dates", { name: "Mine", day: "2027-01-01" })).status, 201);
});

// ---------- the page's US holiday suggestions ----------

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf("const US_HOLIDAYS = [");
const block = source.slice(start, source.indexOf("// ---------- end of US holidays ----------", start));
const { holidaySuggestions, US_HOLIDAYS } = new Function(`${block}\nreturn { holidaySuggestions, US_HOLIDAYS };`)();

/** The `n`th (or with n = -1 the last) `weekday` of a month, found by walking its days: a second way to the same answer. */
function walk(y, m, weekday, n) {
  const days = [];
  for (let d = 1; d <= 31; d++) {
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() === m - 1 && date.getUTCDay() === weekday) days.push(date.toISOString().slice(0, 10));
  }
  return n === -1 ? days.at(-1) : days[n - 1];
}

/** Easter Sunday by Gauss's method, with its two exceptions: a second way to the same answer. */
function gaussEaster(y) {
  const a = y % 19;
  const k = Math.floor(y / 100);
  const p = Math.floor((13 + 8 * k) / 25);
  const q = Math.floor(k / 4);
  const M = (15 - p + k - q) % 30;
  const N = (4 + k - q) % 7;
  const d = (19 * a + M) % 30;
  const e = (2 * (y % 4) + 4 * (y % 7) + 6 * d + N) % 7;
  if (d === 29 && e === 6) return `${y}-04-19`;
  if (d === 28 && e === 6 && (11 * M + 11) % 30 < 19) return `${y}-04-18`;
  const day = 22 + d + e;
  return day > 31 ? `${y}-04-${String(day - 31).padStart(2, "0")}` : `${y}-03-${String(day).padStart(2, "0")}`;
}

test("the holidays that move fall on the right day in every year from 2000 to 2100", () => {
  const dayIn = Object.fromEntries(US_HOLIDAYS.map(([name, f]) => [name, f]));
  for (let y = 2000; y <= 2100; y++) {
    assert.equal(dayIn["Martin Luther King Jr. Day"](y), walk(y, 1, 1, 3), `Martin Luther King Jr. Day ${y}`);
    assert.equal(dayIn["Presidents' Day"](y), walk(y, 2, 1, 3), `Presidents' Day ${y}`);
    assert.equal(dayIn.Easter(y), gaussEaster(y), `Easter ${y}`);
    assert.equal(dayIn["Mother's Day"](y), walk(y, 5, 0, 2), `Mother's Day ${y}`);
    assert.equal(dayIn["Memorial Day"](y), walk(y, 5, 1, -1), `Memorial Day ${y}`);
    assert.equal(dayIn["Father's Day"](y), walk(y, 6, 0, 3), `Father's Day ${y}`);
    assert.equal(dayIn["Labor Day"](y), walk(y, 9, 1, 1), `Labor Day ${y}`);
    assert.equal(dayIn.Thanksgiving(y), walk(y, 11, 4, 4), `Thanksgiving ${y}`);
  }
  // And as the calendar has them.
  assert.equal(dayIn.Thanksgiving(2026), "2026-11-26");
  assert.equal(dayIn["Memorial Day"](2026), "2026-05-25");
  assert.equal(dayIn["Labor Day"](2026), "2026-09-07");
  assert.equal(dayIn["Memorial Day"](2027), "2027-05-31");
  assert.equal(dayIn["Martin Luther King Jr. Day"](2027), "2027-01-18");
  assert.equal(dayIn["Presidents' Day"](2027), "2027-02-15");
  assert.equal(dayIn["Mother's Day"](2027), "2027-05-09");
  assert.equal(dayIn["Father's Day"](2027), "2027-06-20");
  // Easter from 2026 to 2035, as published.
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => dayIn.Easter(2026 + i)), [
    "2026-04-05", "2027-03-28", "2028-04-16", "2029-04-01", "2030-04-21",
    "2031-04-13", "2032-03-28", "2033-04-17", "2034-04-09", "2035-03-25",
  ]);
  // Every one that moves is said to move, so "repeats every year" is not ticked for it.
  const moves = US_HOLIDAYS.filter(([, , sameDate]) => !sameDate).map(([name]) => name);
  assert.deepEqual(moves, ["Martin Luther King Jr. Day", "Presidents' Day", "Easter", "Mother's Day", "Memorial Day", "Father's Day", "Labor Day", "Thanksgiving"]);
});

test("the date form's day field takes 1900 for a date that repeats, 2000 for one that does not, and follows the tick", () => {
  const line = /^const dayMin = .*$/m.exec(source)?.[0];
  assert.ok(line, "dayMin is in public/app.js");
  const dayMin = new Function(`${line}\nreturn dayMin;`)();
  assert.equal(dayMin({ yearly: true }), "1900-01-01", "a birthday with its real year");
  assert.equal(dayMin({ yearly: false }), "2000-01-01");
  // The field is made with it, and ticking or unticking "Repeats every year" sets it again at once.
  const form = source.slice(source.indexOf("function dateFormView("), source.indexOf("\n}\n", source.indexOf("function dateFormView(")));
  assert.match(form, /type: "date", required: true, value: df\.day, min: dayMin\(df\)/);
  assert.match(form, /type: "checkbox", checked: df\.yearly,[\s\S]*?onchange: \(e\) => \{\s*df\.yearly = e\.target\.checked;\s*dayField\.min = dayMin\(df\);/);
});

test("Add a date offers the next few holidays from the phone's day, soonest first, and none the person has", () => {
  assert.deepEqual(holidaySuggestions("2026-12-06"), [
    { name: "Christmas Day", day: "2026-12-25", yearly: true },
    { name: "New Year's Day", day: "2027-01-01", yearly: true },
    { name: "Martin Luther King Jr. Day", day: "2027-01-18", yearly: false },
    { name: "Valentine's Day", day: "2027-02-14", yearly: true },
  ]);
  assert.deepEqual(holidaySuggestions("2026-11-26", [], 2), [
    { name: "Thanksgiving", day: "2026-11-26", yearly: false },
    { name: "Christmas Day", day: "2026-12-25", yearly: true },
  ], "a holiday today is still offered");
  assert.deepEqual(holidaySuggestions("2026-12-06", ["christmas day", "Valentine's Day"]).map((s) => s.name), [
    "New Year's Day", "Martin Luther King Jr. Day", "Presidents' Day", "Easter",
  ]);
  const all = holidaySuggestions("2026-12-31", [], US_HOLIDAYS.length);
  assert.equal(all.length, US_HOLIDAYS.length, "every one of them is within the year ahead");
  assert.ok(all.every((s) => s.day >= "2026-12-31" && s.day <= "2027-12-31"));
});
