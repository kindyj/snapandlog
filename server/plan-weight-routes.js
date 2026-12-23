// The plan and weight routes, all after the sign-in check: the fixed calorie goal (PUT /api/me), the
// protein goal, the calculated plan, the weight log with its report and road to the goal, the waist and
// shirt sizes the projections hang off, and the Weight screen's special dates (issue #109). In
// server/app.js they sat in three places among the signed-in routes, whose order changes no answer
// (test/route-order.test.js compares them as a set); createApp now adds them to its one router stack
// together, by calling registerPlanWeight where the first of them was. The arithmetic is
// server/plan.js, which reads neither the clock nor the database. Nothing at module level here keeps
// state: the module is evaluated once, and every app a process builds shares it.
import { z } from "zod";
import { Day, HttpError, LooseDay, YearlyDay, cleanDateName, many, nameShows, parse } from "./app-helpers.js";
import { userById } from "./auth.js";
import {
  ADULT_AGE, MAX_PACE_PCT, PROTEIN_GOAL_MAX, PROTEIN_GOAL_MIN, SHIRT_SIZES, adultOn, dayAfter, dayNumber, fewestDaysToReach, paceToReach,
  roadToGoal, shirtProjection, waistProjection, weightOn, weightReport,
} from "./plan.js";

// The calculated calorie plan. Pace is the percent of body weight to lose each week. With a
// goal_day, the pace sent is ignored and worked out from the goal weight and that day.
const BIRTH_YEAR = "Give the year you were born, from 1900 to 2100.";
const Plan = z.object({
  sex: z.enum(["male", "female"]),
  birth_year: z.number({ error: BIRTH_YEAR }).int(BIRTH_YEAR).min(1900, BIRTH_YEAR).max(2100, BIRTH_YEAR),
  height_in: z.number().min(36).max(96),
  activity: z.number().min(1.2).max(1.9),
  pace_pct: z.number().min(0).max(MAX_PACE_PCT).default(0),
  goal_weight_lb: z.number().min(20).max(1500).nullable().default(null),
  goal_day: Day.nullable().default(null),
  start_day: Day,
});

/**
 * A plan's body as sent. A TestFlight build, or a page left open, from before 2026-12-22 sends the whole
 * `birth_date`: its year is read here and the date goes no further. It is answered with `birth_year`
 * alone, so its form shows no birth date and asks for one again. To be taken out once no such build is
 * in use (TestFlight ends a build after 90 days).
 */
function withBirthYear(body) {
  const { birth_date, ...plan } = body ?? {};
  if (plan.birth_year === undefined && YearlyDay.safeParse(birth_date).success) plan.birth_year = Number(birth_date.slice(0, 4));
  return plan;
}

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerPlanWeight(app, { allWeights, db, limits, markSaved, publicUser, refuseWhenFull, saveUser, transaction }) {
  app.put("/api/me", (req, res) => {
    const { calorie_goal } = parse(z.object({ calorie_goal: z.number().int().min(500).max(10000) }), req.body);
    saveUser(db.prepare("UPDATE users SET calorie_goal = ? WHERE id = ?").run(calorie_goal, req.user.id));
    res.json({ user: { ...publicUser(req.user), calorie_goal } });
  });

  // The person's own daily protein goal, or null to go back to the default (1 g per pound of goal
  // weight, worked out by proteinGoal). It only updates the users row, so it still works when the
  // database is full. 2000 is above the biggest default (a 1,500 lb goal weight).
  app.put("/api/protein-goal", (req, res) => {
    const { protein_goal_g } = parse(
      z.object({ protein_goal_g: z.number().int().min(PROTEIN_GOAL_MIN).max(PROTEIN_GOAL_MAX).nullable() }).strict(),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET protein_goal_g = ? WHERE id = ?").run(protein_goal_g, req.user.id));
    res.json({ user: publicUser({ ...req.user, protein_goal_g }) });
  });

  app.put("/api/plan", (req, res) => {
    const plan = parse(Plan, withBirthYear(req.body));
    if (!adultOn(plan.birth_year, plan.start_day)) {
      throw new HttpError(400, `The calculated goal is for adults (${ADULT_AGE} and over). Use a fixed goal instead.`);
    }
    if (plan.goal_day) plan.pace_pct = paceForGoalDay(plan, allWeights(req.user.id));
    saveUser(db.prepare(
      `UPDATE users SET sex = ?, birth_year = ?, height_in = ?, activity = ?, pace_pct = ?,
                        goal_weight_lb = ?, goal_day = ?, plan_start_day = ? WHERE id = ?`,
    ).run(
      plan.sex, plan.birth_year, plan.height_in, plan.activity, plan.pace_pct,
      plan.goal_weight_lb, plan.goal_day, plan.start_day, req.user.id,
    ));
    const { start_day, ...saved } = plan;
    res.json({ user: publicUser({ ...req.user, ...saved, plan_start_day: start_day }) });
  });

  // Back to the fixed goal. The other answers are kept, so turning the plan on again is quick.
  app.delete("/api/plan", (req, res) => {
    saveUser(db.prepare("UPDATE users SET plan_start_day = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, plan_start_day: null }) });
  });

  // The pace that takes the goal line from the weight the plan starts at to the goal weight
  // on goal_day. It is worked out once, here, from the weigh-ins as they are when the plan
  // is saved.
  function paceForGoalDay(plan, weights) {
    if (plan.goal_weight_lb == null) throw new HttpError(400, "Give a goal weight to reach by that date.");
    const days = dayNumber(plan.goal_day) - dayNumber(plan.start_day);
    if (days <= 0) throw new HttpError(400, "The date to reach your goal weight must be after the plan starts.");
    const startLb = weightOn(weights, plan.start_day);
    if (startLb == null) {
      throw new HttpError(400, "Log your weight on the Weight tab first, so the pace can be worked out.");
    }
    if (plan.goal_weight_lb >= startLb) {
      throw new HttpError(400, `Your goal weight must be below the ${Math.round(startLb * 10) / 10} lb the plan starts at.`);
    }
    const pace = paceToReach(startLb, plan.goal_weight_lb, days);
    if (pace > MAX_PACE_PCT + 1e-9) {
      const soonest = dayAfter(plan.start_day, fewestDaysToReach(startLb, plan.goal_weight_lb));
      throw new HttpError(
        400,
        `That date needs ${pace.toFixed(2)}% a week, and the fastest safe pace is ${MAX_PACE_PCT}%. The soonest date is ${soonest}.`,
      );
    }
    return Math.min(pace, MAX_PACE_PCT);
  }

  app.get("/api/weights", (req, res) => {
    // `today` is the phone's local day; with it the reply carries a summary for that day, and the
    // road to the goal (issue #109), which is the only place a special date's next day is worked out.
    const today = req.query.today === undefined ? null : parse(Day, req.query.today);
    const all = allWeights(req.user.id);
    const { weights, summary } = weightReport(req.user, all, today);
    const dates = specialDates(req.user.id);
    res.json({
      weights: weights.slice(0, 365),
      weigh_ins: all.length, // how many there are in all; the list above is the newest 365
      summary,
      waist: waistProjection(req.user, all, today),
      shirt: shirtProjection(req.user, all, today),
      special_dates: dates,
      road: roadToGoal(req.user, all, today, dates),
    });
  });

  // ---------- special dates (issue #109) ----------
  // A name and one day the person typed (a holiday, a vacation's first day, a birthday), which may
  // repeat every year. Every query names the signed-in person's id, so another person's date and a
  // date that is gone answer alike: 404, "That date is no longer saved." The name is stored as
  // cleanDateName leaves it and the page shows it only as text.

  function specialDates(userId) {
    return db
      .prepare("SELECT id, name, day, yearly FROM special_dates WHERE user_id = ? ORDER BY day, id")
      .all(userId)
      .map((d) => ({ id: d.id, name: d.name, day: d.day, yearly: d.yearly === 1 }));
  }
  const DATE_GONE = "That date is no longer saved.";
  /** No row matched: the date is not the person's, or the account was deleted while the body arrived (a session that has ended). */
  const dateGone = (userId) => (userById(db, userId) ? new HttpError(404, DATE_GONE) : new HttpError(401, "Please sign in."));
  /** A special date's id from the address; anything else, like anyone else's, is "no longer saved". */
  const specialDateId = (req) => {
    if (!/^[1-9]\d{0,14}$/.test(req.params.id)) throw new HttpError(404, DATE_GONE);
    return Number(req.params.id);
  };
  const SpecialDate = z
    .object({ name: z.string({ error: "Give the date a name." }), day: z.string(), yearly: z.boolean().default(false) })
    .strict();
  /** The date a body names, checked and cleaned: a yearly one may be from 1900. */
  function specialDateFrom(body) {
    const { name: typed, day, yearly } = parse(SpecialDate, body);
    parse(yearly ? YearlyDay : Day, day);
    const name = cleanDateName(typed);
    if (!nameShows(name)) throw new HttpError(400, "Give the date a name.");
    if (name.length > limits.specialDateChars) {
      throw new HttpError(400, `A date's name can be at most ${many(limits.specialDateChars)} characters.`);
    }
    return { name, day, yearly };
  }

  app.post("/api/special-dates", (req, res) => {
    const date = specialDateFrom(req.body);
    // Counted, checked and saved in one synchronous step, so two at once cannot both take the last place.
    const held = db.prepare("SELECT COUNT(*) AS n FROM special_dates WHERE user_id = ?").get(req.user.id).n;
    if (held >= limits.specialDates) {
      throw new HttpError(429, `You have ${many(limits.specialDates)} special dates, the most an account can hold. Remove one to add another.`);
    }
    refuseWhenFull();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO special_dates (user_id, name, day, yearly) VALUES (?, ?, ?, ?)")
      .run(req.user.id, date.name, date.day, date.yearly ? 1 : 0);
    res.status(201).json({ special_date: { id: Number(lastInsertRowid), ...date } });
  });

  // A change adds no row, so a full database takes it (the name can grow, by at most 60 characters).
  app.put("/api/special-dates/:id", (req, res) => {
    const id = specialDateId(req);
    const date = specialDateFrom(req.body);
    const { changes } = db
      .prepare("UPDATE special_dates SET name = ?, day = ?, yearly = ? WHERE id = ? AND user_id = ?")
      .run(date.name, date.day, date.yearly ? 1 : 0, id, req.user.id);
    if (!changes) throw dateGone(req.user.id);
    res.json({ special_date: { id, ...date } });
  });

  app.delete("/api/special-dates/:id", (req, res) => {
    if (!db.prepare("DELETE FROM special_dates WHERE id = ? AND user_id = ?").run(specialDateId(req), req.user.id).changes) {
      throw dateGone(req.user.id);
    }
    res.json({ ok: true });
  });

  // A waist size and the weight it fitted at. The projection on the weight log hangs off this pair.
  app.put("/api/waist", (req, res) => {
    const { waist_in, weight_lb } = parse(
      z.object({ waist_in: z.number().min(20).max(100), weight_lb: z.number().min(20).max(1500) }),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET waist_in = ?, waist_weight_lb = ? WHERE id = ?").run(waist_in, weight_lb, req.user.id));
    res.json({ user: publicUser({ ...req.user, waist_in, waist_weight_lb: weight_lb }) });
  });

  app.delete("/api/waist", (req, res) => {
    saveUser(db.prepare("UPDATE users SET waist_in = NULL, waist_weight_lb = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, waist_in: null, waist_weight_lb: null }) });
  });

  // The same for shirts: a size and the weight it fitted at.
  app.put("/api/shirt", (req, res) => {
    const { size, weight_lb } = parse(
      z.object({ size: z.enum(SHIRT_SIZES), weight_lb: z.number().min(20).max(1500) }),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET shirt_size = ?, shirt_weight_lb = ? WHERE id = ?").run(size, weight_lb, req.user.id));
    res.json({ user: publicUser({ ...req.user, shirt_size: size, shirt_weight_lb: weight_lb }) });
  });

  app.delete("/api/shirt", (req, res) => {
    saveUser(db.prepare("UPDATE users SET shirt_size = NULL, shirt_weight_lb = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, shirt_size: null, shirt_weight_lb: null }) });
  });

  app.put("/api/weights/:day", (req, res) => {
    const day = parse(Day, req.params.day);
    const { weight_lb } = parse(z.object({ weight_lb: z.number().min(20).max(1500) }), req.body);
    // A new day past the limit is refused; a day already logged can always be changed.
    if (!db.prepare("SELECT 1 FROM weights WHERE user_id = ? AND day = ?").get(req.user.id, day)) {
      refuseWhenFull();
      const logged = db.prepare("SELECT COUNT(*) AS n FROM weights WHERE user_id = ?").get(req.user.id).n;
      if (logged >= limits.weights) {
        throw new HttpError(429, `Your weight log holds ${many(limits.weights)} weigh-ins, the most it can. Delete an old one to add a day.`);
      }
    }
    transaction(() => {
      db.prepare(
        `INSERT INTO weights (user_id, day, weight_lb) VALUES (?, ?, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET weight_lb = excluded.weight_lb`,
      ).run(req.user.id, day, weight_lb);
      markSaved(req.user.id);
    });
    res.json({ day, weight_lb });
  });

  app.delete("/api/weights/:day", (req, res) => {
    // Any eight digits, so a weigh-in saved on an impossible day before #79 can still be removed.
    const day = parse(LooseDay, req.params.day);
    db.prepare("DELETE FROM weights WHERE user_id = ? AND day = ?").run(req.user.id, day);
    res.json({ ok: true });
  });
}
