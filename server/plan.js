// The calculated calorie plan: what a person burns in a day, how far under that to eat to
// lose a chosen percent of body weight a week, and where their weight should be by now.
// Everything here is plain arithmetic on what is passed in. Nothing reads the clock or the
// database.

const LB_TO_KG = 0.453592;
const IN_TO_CM = 2.54;
const KCAL_PER_LB = 3500;
const MIN_GOAL = { female: 1200, male: 1500 };

export const ADULT_AGE = 18;

/** Days since 1970 for a `YYYY-MM-DD` day, so two days can be subtracted. */
export function dayNumber(day) {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * The age, in years, to work a day's calories out with. Only the year of birth is kept, so the birthday
 * is taken as 2 July, the middle of the year: at most 183 days from the real one, which is under 5 kcal
 * a day either way before the goal is rounded to 100.
 */
export function ageOn(birthYear, day) {
  return (dayNumber(day) - dayNumber(`${birthYear}-07-02`)) / 365.25;
}

/**
 * Whether someone born in that year can be 18 or more, and under 120, on a day. The year alone cannot
 * say whether this year's birthday has passed, so only an age the year rules out is refused.
 */
export function adultOn(birthYear, day) {
  const turns = Number(day.slice(0, 4)) - birthYear;
  return turns >= ADULT_AGE && turns <= 120;
}

/**
 * The weight to use for a day: the mean of the weigh-ins in the 7 days ending on it. With
 * none in that week, the latest weigh-in before it; with none before it, the first one
 * after. A day without a weigh-in must never count as zero.
 */
export function weightOn(weights, day) {
  const n = dayNumber(day);
  let sum = 0;
  let count = 0;
  let before = null;
  let after = null;
  for (const w of weights) {
    const age = n - dayNumber(w.day);
    if (age >= 0 && age < 7) {
      sum += w.weight_lb;
      count += 1;
    } else if (age >= 7 && (!before || w.day > before.day)) before = w;
    else if (age < 0 && (!after || w.day < after.day)) after = w;
  }
  if (count) return sum / count;
  return (before ?? after)?.weight_lb ?? null;
}

/** Calories burned in a day: Mifflin-St Jeor resting burn times an activity factor. */
export function tdee(user, weightLb, day) {
  const resting =
    10 * weightLb * LB_TO_KG +
    6.25 * user.height_in * IN_TO_CM -
    5 * ageOn(user.birth_year, day) +
    (user.sex === "female" ? -161 : 5);
  return resting * user.activity;
}

/** Where the weight should be on a day: it drops by pace/7 percent a day from the start. */
export function goalWeightOn(user, startLb, day) {
  const days = dayNumber(day) - dayNumber(user.plan_start_day);
  if (days < 0) return null;
  const onPace = startLb * (1 - user.pace_pct / 100 / 7) ** days;
  return user.goal_weight_lb == null ? onPace : Math.max(onPace, user.goal_weight_lb);
}

/** The most a pace picked from the list, or sent as a number, may be. A pace worked out from a date is not held to it. */
export const MAX_CHOSEN_PACE_PCT = 1;

/** The pace, in percent of body weight a week, above which the app says it is faster than usually advised. */
export const ADVISED_PACE_PCT = 1;

/** Whether a pace is above ADVISED_PACE_PCT (the same 1e-9 slack the old refusal had, for a pace solved from a date). */
export const paceAboveAdvised = (pacePct) => pacePct != null && pacePct > ADVISED_PACE_PCT + 1e-9;

/**
 * The weekly pace, in percent, whose goal line falls from `startLb` to `goalLb` in exactly
 * `days` days. It is the goal line's own formula solved for the pace, so the line lands on
 * the goal weight on that day. It is never 700 or more, whatever the goal and the date.
 */
export function paceToReach(startLb, goalLb, days) {
  return 700 * (1 - (goalLb / startLb) ** (1 / days));
}

const round1 = (n) => Math.round(n * 10) / 10;
const round100 = (n) => Math.round(n / 100) * 100;

/**
 * The plan for one day, or null when the person has no plan or has never logged a weight.
 * `weights` is every weigh-in the person has, in any order.
 */
export function planForDay(user, weights, day) {
  if (!user.plan_start_day) return null;
  const weight = weightOn(weights, day);
  if (weight == null) return null;

  const burned = tdee(user, weight, day);
  const reachedGoal = user.goal_weight_lb != null && weight <= user.goal_weight_lb;
  const deficit = reachedGoal ? 0 : (weight * (user.pace_pct / 100) * KCAL_PER_LB) / 7;
  const goalWeight = goalWeightOn(user, weightOn(weights, user.plan_start_day), day);
  const adjustment = weighedInWeek(weights, day) ? missAdjustment(goalWeight, weight, deficit) : 0;
  // Never below the floor, except for someone who burns less than the floor to begin with.
  const floor = Math.min(MIN_GOAL[user.sex], round100(burned));
  const wanted = round100(burned - deficit + adjustment);

  return {
    calorie_goal: Math.max(wanted, floor),
    floored: wanted < floor,
    tdee: Math.round(burned),
    deficit: Math.round(deficit),
    adjustment: Math.round(adjustment),
    weight_lb: round1(weight),
    goal_weight_lb: roundOrNull(goalWeight),
    reached_goal: reachedGoal,
  };
}

const MISS_CATCH_UP_DAYS = 14;

/**
 * Calories to add to the day's goal for being off the goal-weight line (the sheet's "Goal
 * Miss Adjustment"): the miss, spread over 14 days. Under the line it gives calories back;
 * over the line it cuts more. Either way it is at most half the deficit. The sheet capped
 * only the giving back, so 5 lb over the line cut another 1,250 a day.
 */
export function missAdjustment(goalLb, weightLb, deficit) {
  if (goalLb == null) return 0;
  const catchUp = ((goalLb - weightLb) * KCAL_PER_LB) / MISS_CATCH_UP_DAYS;
  return Math.max(-deficit / 2, Math.min(deficit / 2, catchUp));
}

/**
 * Whether there is a weigh-in in the 7 days ending on `day`. Without one, the weight is an
 * old one while the goal line has kept falling, so the gap between them says nothing; a
 * person who stops weighing in must not have their goal cut for it.
 */
function weighedInWeek(weights, day) {
  const n = dayNumber(day);
  return weights.some((w) => n - dayNumber(w.day) >= 0 && n - dayNumber(w.day) < 7);
}

const roundOrNull = (n) => (n == null ? null : round1(n));

/**
 * The weight log with each entry's 7-day average and goal weight beside it, and a summary
 * for `today` (the phone's local day). Works without a plan; the goal parts are then null.
 */
export function weightReport(user, weights, today) {
  const hasPlan = Boolean(user.plan_start_day) && weights.length > 0;
  const startLb = hasPlan ? weightOn(weights, user.plan_start_day) : null;
  const goalOn = (day) => (hasPlan ? roundOrNull(goalWeightOn(user, startLb, day)) : null);

  const averages = weekAverages(weights);
  const rows = weights.map((w, i) => ({
    day: w.day,
    weight_lb: w.weight_lb,
    avg_lb: round1(averages[i]),
    goal_lb: goalOn(w.day),
  }));

  let summary = null;
  if (today && weights.length) {
    const avg = weightOn(weights, today);
    summary = { day: today, avg_lb: round1(avg), goal_lb: goalOn(today), start_lb: null, lost_lb: null, days: null };
    const days = hasPlan ? dayNumber(today) - dayNumber(user.plan_start_day) : -1;
    if (days >= 0) {
      summary.start_lb = round1(startLb);
      summary.lost_lb = round1(startLb - avg);
      summary.days = days;
    }
  }
  return { weights: rows, summary };
}

/**
 * Each weigh-in's 7-day average: exactly what weightOn gives for that weigh-in's own day, but
 * worked out in one pass over the weigh-ins in date order. Calling weightOn for each one went
 * over every weigh-in once per weigh-in, which took 12 seconds for ten years of daily
 * weigh-ins and held up every other request meanwhile (issue #78). The weigh-ins in a week
 * are added up in the order they were passed in, as weightOn adds them, so every sum
 * rounds exactly as it did.
 */
function weekAverages(weights) {
  const n = weights.map((w) => dayNumber(w.day));
  const byDay = n.map((_, i) => i).sort((a, b) => n[a] - n[b] || a - b);
  const averages = new Array(weights.length);
  let first = 0; // in date order: the first weigh-in no more than 6 days before this one
  let end = 0; // and one past the last weigh-in on or before this one's day
  for (const i of byDay) {
    while (n[byDay[first]] < n[i] - 6) first += 1;
    while (end < byDay.length && n[byDay[end]] <= n[i]) end += 1;
    let sum = 0;
    const week = byDay.slice(first, end).sort((a, b) => a - b);
    for (const k of week) sum += weights[k].weight_lb;
    averages[i] = sum / week.length;
  }
  return averages;
}

function dayFromNumber(n) {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * What both size projections need from the plan: the 7-day average for `today`, the goal
 * weight to stop at, and the first day the goal-weight line is at or below a weight. Without
 * a plan that loses weight there is no goal line, so that day is null.
 */
function goalLine(user, weights, today) {
  const hasPlan = Boolean(user.plan_start_day) && weights.length > 0;
  const startLb = hasPlan ? weightOn(weights, user.plan_start_day) : null;
  const dailyLog = hasPlan && user.pace_pct > 0 ? Math.log(1 - user.pace_pct / 100 / 7) : null;
  return {
    avg: today ? weightOn(weights, today) : null,
    stopLb: hasPlan ? user.goal_weight_lb : null,
    dayFor(weight) {
      if (dailyLog == null) return null;
      // The goal line is start * (1 - pace/7)^days, so solve for days. The small nudge keeps
      // a weight that lands exactly on a day from being pushed to the next by rounding.
      const days = Math.max(0, Math.ceil(Math.log(weight / startLb) / dailyLog - 1e-9));
      return dayFromNumber(dayNumber(user.plan_start_day) + days);
    },
  };
}

const WAIST_STEP_IN = 2;
const MIN_WAIST_IN = 20;
const MAX_WAIST_SIZES = 10;

/**
 * When each smaller waist size should fit, or null when the person has not given a waist
 * size. It assumes waist shrinks in proportion to weight, from one known pair: a waist size
 * and the weight it fitted at. Each size two inches down then has a weight, and its day is
 * the first day the goal-weight line is at or below that weight. With a goal weight, the
 * sizes stop there.
 */
export function waistProjection(user, weights, today) {
  if (user.waist_in == null || user.waist_weight_lb == null) return null;
  const line = goalLine(user, weights, today);
  return {
    waist_in: user.waist_in,
    weight_lb: user.waist_weight_lb,
    now_in: line.avg == null ? null : round1(line.avg / (user.waist_weight_lb / user.waist_in)),
    sizes: waistSteps(user, line).map(({ waist_in, weight }) => ({ waist_in, ...sizeOnLine(line, weight) })),
  };
}

/** Each smaller waist size and the weight it should fit at, not rounded; [] with no waist size given. */
function waistSteps(user, line) {
  if (user.waist_in == null || user.waist_weight_lb == null) return [];
  const lbPerInch = user.waist_weight_lb / user.waist_in;
  const sizes = [];
  for (let waist = user.waist_in - WAIST_STEP_IN; waist >= MIN_WAIST_IN && sizes.length < MAX_WAIST_SIZES; waist -= WAIST_STEP_IN) {
    const weight = waist * lbPerInch;
    if (line.stopLb != null && weight < line.stopLb) break;
    sizes.push({ waist_in: waist, weight });
  }
  return sizes;
}

/** A size's weight, rounded, with the day the goal line reaches it and whether the 7-day average has. */
const sizeOnLine = (line, weight) => ({
  weight_lb: round1(weight),
  day: line.dayFor(weight),
  reached: line.avg != null && line.avg <= weight,
});

export const SHIRT_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];
// With no goal weight to stop at, the list would run down to XXS at a weight nobody is aiming for.
const SHIRT_SIZES_WITHOUT_GOAL = 3;

/**
 * When each smaller shirt size should fit, or null when the person has not given a shirt
 * size. Josh's rule (2026-11-30): count the sizes up from XXS as equal steps in weight, so
 * an XL (6 steps) at 222 lb makes each step 37 lb and an L fits by 185 lb. It is a rule
 * of thumb with no study behind it. Days and the stopping point work as for waist sizes.
 */
export function shirtProjection(user, weights, today) {
  if (!SHIRT_SIZES.includes(user.shirt_size) || user.shirt_weight_lb == null) return null;
  const line = goalLine(user, weights, today);
  return {
    size: user.shirt_size,
    weight_lb: user.shirt_weight_lb,
    sizes: shirtSteps(user, line).map(({ size, weight }) => ({ size, ...sizeOnLine(line, weight) })),
  };
}

/** Each smaller shirt size and the weight it should fit at, not rounded; [] with no shirt size given. */
function shirtSteps(user, line) {
  const steps = SHIRT_SIZES.indexOf(user.shirt_size) + 1;
  if (steps === 0 || user.shirt_weight_lb == null) return [];
  const lbPerStep = user.shirt_weight_lb / steps;
  const sizes = [];
  for (let step = steps - 1; step >= 1; step -= 1) {
    const weight = step * lbPerStep;
    if (line.stopLb != null ? weight < line.stopLb : sizes.length >= SHIRT_SIZES_WITHOUT_GOAL) break;
    sizes.push({ size: SHIRT_SIZES[step - 1], weight });
  }
  return sizes;
}

// ---------- the road to the goal (issue #109) ----------

const MARK_STEP_LB = 10;
// With no goal weight the road has no end, so only the next two marks down are shown (Josh, 2026-12-06).
const MARKS_WITHOUT_GOAL = 2;

/**
 * The 10 lb marks on the round numbers (290, 280, 270), not ten below the start: every multiple
 * of 10 strictly below `belowLb` and strictly above `aboveLb`, heaviest first, at most `most`.
 */
export function tenPoundMarks(belowLb, aboveLb, most = Infinity) {
  const marks = [];
  for (let w = (Math.ceil(belowLb / MARK_STEP_LB) - 1) * MARK_STEP_LB; w > aboveLb && w > 0 && marks.length < most; w -= MARK_STEP_LB) {
    marks.push(w);
  }
  return marks;
}

const leapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/**
 * The day a date that repeats every year next falls on, on or after `today`: this year's if it
 * has not passed, today if it is today, else next year's. A 29 February falls on the 28th in a
 * year without one. Only the month and day of `day` count, so a birthday can be typed as one.
 */
export function nextYearly(day, today) {
  const [, month, date] = day.split("-");
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const on = `${String(y).padStart(4, "0")}-${month}-${month === "02" && date === "29" && !leapYear(y) ? "28" : date}`;
    if (on >= today) return on;
  }
  return null; // not reached: next year's is always after today
}

/**
 * For each weight in `targets`, the day the person got to it this time: the first weigh-in day
 * after the last one whose 7-day average, to a tenth of a pound as it is shown, was above it. So a
 * weight they were under once, climbed back over and are under again counts from the second time
 * (the review of #269), whether that was before the plan began or after; one they were never above
 * counts from their first weigh-in. Null when the last weigh-in day's average is still above it
 * (only days with a weigh-in are looked at, and the average can dip on a day without one, as an old
 * weigh-in leaves the week). One pass for the averages (weekAverages), then one walk per target.
 */
function firstDaysAtOrUnder(weights, targets) {
  if (targets.length === 0) return new Map();
  const averages = weekAverages(weights);
  const days = weights
    .map((w, i) => ({ day: w.day, avg: round1(averages[i]) }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return new Map(targets.map((t) => {
    let i = days.length;
    while (i > 0 && days[i - 1].avg <= t) i -= 1; // back over the last run at or under it
    return [t, days[i]?.day ?? null];
  }));
}

// The order rows of one day are shown in when nothing else tells them apart.
const ROW_KINDS = ["start", "now", "mark", "waist", "shirt", "date", "goal"];
const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
const heaviestFirst = (a, b) => (b.weight_lb ?? -1) - (a.weight_lb ?? -1);
const byKind = (a, b) => ROW_KINDS.indexOf(a.kind) - ROW_KINDS.indexOf(b.kind);

/**
 * The Weight screen's road to the goal (issue #109, design C): where the person stands against
 * their goal weight, and every milestone on the way as rows, in the order the screen shows them.
 * `dates` are the person's special dates ({ name, day, yearly }); `today` is the phone's local day,
 * the only "today" used. Null with no day or no weigh-in.
 *
 * Josh's decisions (2026-12-06, on the issue) are built in. It is for losing only: `state` is
 * "losing", "reached" (the 7-day average at or under the goal weight), "none" (no plan, or no
 * goal weight; the 10 lb marks are then only the next two down, with no days), or "gaining" (a
 * goal weight above the weight the plan started at; no 10 lb marks, no line to read). Rows:
 *   start  the plan's first day and its 7-day average, passed once that day has come;
 *   now    today's 7-day average;
 *   mark   a 10 lb mark between the start and the goal weight;
 *   waist, shirt  a smaller size, as the size projections give them;
 *   date   a special date: a yearly one on its next day, the weight the goal line has that day;
 *   goal   the goal weight, always the last row.
 * Every weight is compared as the screen shows it, to a tenth of a pound (the average, the start,
 * each size), so no two rows can disagree: a "Now 190 lb" is never beside a "Next 190 lb".
 * `day` is what the row shows: for a weight not reached yet, the first day the goal line is at or
 * under it; for one reached, the weigh-in day its 7-day average last got there and has stayed
 * (firstDaysAtOrUnder; null when no weigh-in day shows it). The goal line is read only when it ends at the goal weight: a plan, a pace
 * above zero, a goal weight not above the start (Josh: with no goal weight, no dates). Otherwise no
 * weight has a day and no date a weight. A date's weight is read only from the plan's first day to
 * the goal's, so it is never under the goal weight. The goal's day is the one the person picked
 * (`goal_day`) when they picked one. Rows reached or gone by are `passed` (the screen folds them),
 * in the order they were reached, any with no day last; then now; then the rest, by day on a line,
 * and with no line the weights heaviest first and then the dates by day; then the goal. With no goal
 * weight, only the next two marks and the next two sizes of each kind are rows. One row is `next`:
 * the first weight after now. `bar` is the start-to-goal bar, as fractions of the way: where the
 * average is, and a tick at each 10 lb mark and size between the two.
 */
export function roadToGoal(user, weights, today, dates = []) {
  if (!today || weights.length === 0) return null;
  const line = goalLine(user, weights, today);
  const avg = round1(line.avg);
  const hasPlan = Boolean(user.plan_start_day);
  const startRaw = hasPlan ? weightOn(weights, user.plan_start_day) : null; // the goal line starts here
  const startLb = hasPlan ? round1(startRaw) : null;
  const goalLb = hasPlan ? user.goal_weight_lb ?? null : null;
  const gaining = goalLb != null && goalLb > startLb;
  const state = goalLb == null ? "none" : gaining ? "gaining" : avg <= goalLb ? "reached" : "losing";
  const onLine = goalLb != null && !gaining && user.pace_pct > 0;
  const goalDay = onLine ? user.goal_day ?? line.dayFor(goalLb) : null;
  const lineOn = (day) => (onLine && day >= user.plan_start_day && day <= goalDay ? round1(goalWeightOn(user, startRaw, day)) : null);

  // The weights to reach: 10 lb marks (none while gaining) and smaller sizes. With no goal weight
  // the sizes, like the marks, are cut to the next two of each not yet reached.
  const marks = gaining ? [] : goalLb == null ? tenPoundMarks(avg, -Infinity, MARKS_WITHOUT_GOAL) : tenPoundMarks(startLb, goalLb);
  const nextFew = (steps) => {
    if (goalLb != null) return steps;
    let ahead = 0; // steps come heaviest first, so the first not reached are the nearest
    return steps.filter((s) => avg <= s.weight || ahead++ < MARKS_WITHOUT_GOAL);
  };
  const sizes = (steps) => nextFew(steps.map((s) => ({ ...s, weight: round1(s.weight) })));
  const milestones = [
    ...marks.map((weight) => ({ kind: "mark", weight })),
    ...sizes(waistSteps(user, line)).map(({ waist_in, weight }) => ({ kind: "waist", waist_in, weight })),
    ...sizes(shirtSteps(user, line)).map(({ size, weight }) => ({ kind: "shirt", size, weight })),
  ];
  const goalReached = goalLb != null && (gaining ? avg >= goalLb : avg <= goalLb);
  const reachedWeights = [...milestones.filter((m) => avg <= m.weight).map((m) => m.weight), ...(goalReached && !gaining ? [goalLb] : [])];
  const firstDay = firstDaysAtOrUnder(weights, reachedWeights);

  const passed = [];
  const ahead = [];
  if (hasPlan && user.plan_start_day <= today) {
    passed.push({ kind: "start", weight_lb: startLb, day: user.plan_start_day, reached: true });
  }
  for (const { kind, weight, ...what } of milestones) {
    const reached = avg <= weight;
    const row = { kind, ...what, weight_lb: weight, day: reached ? firstDay.get(weight) : onLine ? line.dayFor(weight) : null, reached };
    (reached ? passed : ahead).push(row);
  }
  for (const d of dates) {
    const gone = !d.yearly && d.day < today;
    const day = d.yearly ? nextYearly(d.day, today) : d.day;
    const row = { kind: "date", name: d.name, day, yearly: Boolean(d.yearly), weight_lb: gone ? null : lineOn(day), reached: gone };
    (gone ? passed : ahead).push(row);
  }

  // Reached in the order they were reached; one with no day (none found) after, heaviest first.
  passed.sort((a, b) => (a.day == null) - (b.day == null) || byDay(a, b) || heaviestFirst(a, b) || byKind(a, b));
  // On a line every row has a day. With none, the weights have no day and the dates no weight.
  ahead.sort(onLine
    ? (a, b) => byDay(a, b) || heaviestFirst(a, b) || byKind(a, b)
    : (a, b) => (a.weight_lb == null) - (b.weight_lb == null) || heaviestFirst(a, b) || byDay(a, b) || byKind(a, b));
  const goal = goalLb == null ? [] : [{
    kind: "goal", weight_lb: goalLb, day: goalReached && !gaining ? firstDay.get(goalLb) : goalDay, reached: goalReached,
  }];
  const rows = [
    ...passed.map((r) => ({ ...r, passed: true })),
    { kind: "now", weight_lb: avg, day: today, reached: false, passed: false },
    ...[...ahead, ...goal].map((r) => ({ ...r, passed: false })),
  ];
  // The short-term goal is a weight, never a date.
  const next = rows.find((r) => !r.passed && r.kind !== "now" && r.kind !== "date" && !r.reached);
  if (next) next.next = true;

  let bar = null;
  if ((state === "losing" || state === "reached") && startLb > goalLb) {
    const at = (w) => Math.round(Math.min(1, Math.max(0, (startLb - w) / (startLb - goalLb))) * 10_000) / 10_000;
    const between = milestones.filter((m) => m.weight < startLb && m.weight > goalLb).sort((a, b) => b.weight - a.weight);
    const nextTick = between.find((m) => avg > m.weight);
    bar = {
      at: at(avg),
      ticks: between.map((m) => ({ weight_lb: m.weight, at: at(m.weight), reached: avg <= m.weight, next: m === nextTick })),
    };
  }

  return {
    state,
    avg_lb: avg,
    start_lb: startLb,
    start_day: hasPlan ? user.plan_start_day : null,
    goal_lb: goalLb,
    goal_day: goalDay,
    to_go_lb: state === "losing" ? round1(avg - goalLb) : null,
    bar,
    rows,
  };
}

/**
 * The daily protein goal (issue #85). The person's own number when they gave one; otherwise 1 g
 * of protein per pound of their GOAL weight, rounded to a whole gram. With neither there is no
 * goal at all (`goal_g` is null): nothing is made up from the current weight. `default_g` is what
 * the goal would be with no number of their own, or null when there is no goal weight.
 */
export function proteinGoal(user) {
  const own = validProteinGoal(user.protein_goal_g);
  const goalWeight = user.goal_weight_lb;
  // A goal worked out below 1 g (no weight, zero, negative, a fraction that rounds to 0, not a
  // number at all) is no goal, never 0 or NaN.
  const rounded = typeof goalWeight === "number" && Number.isFinite(goalWeight) ? Math.round(goalWeight) : 0;
  const default_g = rounded >= 1 ? rounded : null;
  return { goal_g: own ?? default_g, default_g, own: own != null };
}

/** The range of a person's own protein goal, in grams. The route and `proteinGoal` share it. */
export const PROTEIN_GOAL_MIN = 10;
export const PROTEIN_GOAL_MAX = 2000;

/**
 * The person's own number if it is an integer in range, otherwise null. The route only writes
 * such numbers, but a value put in the database by hand (a fraction, a negative, text) is
 * treated as absent rather than served as the goal.
 */
export function validProteinGoal(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= PROTEIN_GOAL_MIN && value <= PROTEIN_GOAL_MAX
    ? value
    : null;
}
