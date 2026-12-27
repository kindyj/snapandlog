// The photo estimate and the free AI program's routes, all after the sign-in check: the photo estimate
// (POST /api/analyze), with the admin's comparison of models; closing the program's message to a seat
// holder (POST /api/me/ai-notice); the routes of the program's admin screen, an admin's only (GET and
// PUT /api/admin/program, POST and DELETE /api/admin/seats/:id, POST /api/admin/held/release); and what
// a person's AI estimates have cost (GET /api/usage). With them go the helpers only they use: the
// estimate's request schema, the comparison's timing and its rows, and the admin screen's check, settings
// and report. createApp adds them to its one router stack by calling registerAi where the admin screen's
// routes were registered, in server/app.js. The photo reader that POST /api/analyze shares with the label
// read stays in server/app.js, in the ordered part before the general 16 kb reader. What every Claude
// call goes through (startAiCall, runAiCall and aiCall, the record of what a call used, the calls under
// way and the stop on SIGTERM) and the free AI program itself (its seats, uses, budget, start-up work and
// seat tick) stay in server/app.js and come in ctx; server/analyze.js is still the only file that talks
// to Claude, which these routes reach only through ctx's analyze and compareAnalyzers. Nothing at module
// level here keeps state: the module is evaluated once, and every app a process builds shares it; the
// admin screen's settings schema is made in registerAi, once per app.
import { z } from "zod";
import { AnalyzeError, costUsd } from "./analyze.js";
import { HttpError, ImageDataUrl, MAX_IMAGE_BASE64, parse } from "./app-helpers.js";

// What a person sends to the AI: a photo, a free-text description, or both.
const WEIGHT_MSG = "The weight of the food must be more than 0 and at most 20,000 grams.";
const EstimateRequest = z
  .object({
    image: ImageDataUrl.nullish(),
    note: z.string().trim().max(2000).default(""),
    // Optional: what the person weighed the food at, in grams (the browser converts), the same
    // range as a food's grams. Anything else is refused here, before the call counts toward the cap.
    weight_g: z.number({ error: WEIGHT_MSG }).gt(0, WEIGHT_MSG).max(20000, WEIGHT_MSG)
      .refine((v) => Math.round(v * 100) > 0, WEIGHT_MSG)
      .nullish(),
  })
  .refine((v) => v.image || v.note, { message: "Add a photo or describe the meal." });

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerAi(app, {
  DAY_MS, LINE, MAY_USE_AI, aiCall, aiModel, analyze, budgetWarning, compareAnalyzers, db, ended, extraAiCall, finish, freeSpend, giveBack,
  giveSeat, heldSeat, inFlight, isoOf, limits, monthStart, now, program, publicUser, recordUsage, seatTick, stamp, startAiCall, tickSaid,
  tickSeats, transaction,
}) {
  // The person closed the message in `ai.notice` (issue #65): it is not shown again. Only their own
  // row, and only one held now; anyone else's request changes nothing. An update, so let through on a
  // full database. A name that says nothing of what the message is about.
  app.post("/api/me/ai-notice", (req, res) => {
    db.prepare("UPDATE seats SET told = 1 WHERE user_id = ? AND lost_at IS NULL").run(req.user.id);
    res.json({ user: publicUser(req.user) });
  });

  app.post("/api/analyze", async (req, res) => {
    const { image, note, weight_g } = parse(EstimateRequest, req.body);
    const mediaType = image ? image.slice(5, image.indexOf(";")) : null;
    const base64 = image ? image.slice(image.indexOf(",") + 1) : null;
    if (base64 && base64.length > MAX_IMAGE_BASE64) throw new HttpError(413, "That photo is too large.");

    const input = { mediaType, base64, note, weightG: weight_g == null ? null : Math.round(weight_g * 100) / 100 };
    const what = `estimate photo=${Boolean(base64)}`;
    const others = req.user.role === "admin" ? compareAnalyzers : [];
    if (!others.length) {
      const { estimate } = await aiCall(req, what, "Enter the meal by hand.", analyze, input);
      return res.json({ estimate });
    }

    // An admin's meal goes to every model at once. It counts as one call toward the cap; the
    // other models' calls are recorded for what they cost. The usual model's answer is the
    // estimate, exactly as for anyone else, and its failure is the request's failure.
    const call = startAiCall(req, "Enter the meal by hand.");
    let main, rest;
    try {
      [main, ...rest] = await Promise.all(
        [{ model: aiModel, analyze }, ...others].map((m) => timedEstimate(m, input)),
      );
      // A model whose answer failed but was paid for is recorded too.
      const failed = (r) => (r.error ? " failed" : "");
      if (main.usage) recordUsage(req, `${what}${failed(main)}`, main.usage, call);
      for (const r of rest) {
        if (r.usage) recordUsage(req, `${what} compare=${r.model}${failed(r)}`, r.usage, extraAiCall(req));
      }
      // Gives the capped place back even if another model's answer was billed (kept as an extra row).
      if (main.thrown?.unanswered && !main.usage) giveBack(call);
      else if (main.thrown && !main.usage) finish(call);
    } finally {
      ended(call);
    }
    if (main.thrown) throw main.thrown;
    res.json({ estimate: main.estimate, comparison: saveComparison(req.user.id, input, [main, ...rest]) });
  });

  /** One model's estimate with how long it took. A failure is a result too, never a throw. */
  async function timedEstimate({ model, analyze: ask }, input) {
    const started = Date.now();
    try {
      const { estimate, usage } = await ask(input);
      return { model, ms: Date.now() - started, estimate, usage };
    } catch (err) {
      if (!(err instanceof AnalyzeError)) console.error(`compare ${model}:`, err);
      const error = err instanceof AnalyzeError ? err.message : "The AI had a problem.";
      // usage is there when the API answered: the call was billed although it failed.
      return { model, ms: Date.now() - started, error, thrown: err, usage: err?.usage };
    }
  }

  /** Keeps every model's answer, and returns them as the person is shown them. */
  function saveComparison(userId, { base64, note, weightG }, results) {
    return transaction(() => {
      const id = db
        .prepare("INSERT INTO comparisons (user_id, has_photo, note, weight_g) VALUES (?, ?, ?, ?)")
        .run(userId, base64 ? 1 : 0, note, weightG).lastInsertRowid;
      const insert = db.prepare(
        `INSERT INTO comparison_results (comparison_id, model, answered_by, ms, input_tokens, output_tokens, estimate, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of results) {
        insert.run(
          id, r.model, r.usage?.model ?? null, r.ms, r.usage?.input_tokens ?? null, r.usage?.output_tokens ?? null,
          r.estimate ? JSON.stringify(r.estimate) : null, r.error ?? null,
        );
      }
      return {
        id,
        results: results.map((r) =>
          r.error
            ? { model: r.model, ms: r.ms, error: r.error }
            : {
                model: r.model, answered_by: r.usage.model, ms: r.ms,
                input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens,
                cost_usd: costUsd(r.usage.model, r.usage.input_tokens, r.usage.output_tokens),
                estimate: r.estimate,
              },
        ),
      };
    });
  }

  // ---------- the free AI program's admin screen (issue #65) ----------
  // An admin's only, checked here on the server. Anyone else signed in is answered exactly as an
  // address the app does not have (the catch-all in server/app.js), so nothing tells them the program is there.
  // It shows names and ids, because #65 asks who holds each seat and who waits, and nothing else of
  // anyone: no address, meal, photo or weight.
  const programAdmin = (req) => {
    if (req.user.role !== "admin") throw new HttpError(404, "Not found.");
  };
  const ProgramSettings = z
    .object({
      seat_count: z.number().int().min(0).max(1000),
      seat_daily: z.number().int().min(0).max(100),
      free_monthly: z.number().int().min(0).max(100),
      // From 8, so the warning email, 7 days before, comes at least a day into the seat.
      lapse_days: z.number().int().min(8).max(365),
      budget_cents: z.number().int().min(0).max(10_000_000),
      // The seats a lower lapse_days ends at once, as the admin was told and agreed to (#291).
      ends_seats: z.number().int().min(1).optional(),
    })
    .strict();
  /** An account's id from the address; anything else is no account. */
  const accountId = (req) => {
    if (!/^[1-9]\d{0,14}$/.test(req.params.id)) throw new HttpError(404, "No account has that id.");
    return Number(req.params.id);
  };

  /** What the admin screen shows: the numbers, this month's free spend, who holds a seat and who waits. */
  function programReport() {
    const p = program();
    const t = now();
    const cutoff = stamp(t - p.lapse_days * DAY_MS);
    const holders = db
      .prepare(
        `SELECT u.id, u.name, s.since, s.how, s.told, s.warned_at, MAX(s.since, COALESCE(u.last_saved_at, s.since)) AS last
           FROM seats s JOIN users u ON u.id = s.user_id WHERE s.lost_at IS NULL ORDER BY s.since, u.id`,
      )
      .all()
      .map((h) => ({
        id: h.id, name: h.name, since: isoOf(h.since), how: h.how, told: Boolean(h.told),
        // Warned in this stretch: a warning goes 7 days before the end, after the last save, and a
        // save at or after it starts a new stretch (seatWarnings).
        warned: h.warned_at !== null && h.warned_at > h.last,
        lapses_at: new Date(Date.parse(isoOf(h.last)) + p.lapse_days * DAY_MS).toISOString(),
      }));
    const launched = Boolean(p.launched_at);
    const line = launched
      ? db.prepare(`${LINE} LIMIT ?`).all(cutoff, limits.lineShown).map((w) => ({ id: w.id, name: w.name, waiting_since: isoOf(w.waiting_since) }))
      : [];
    const spend = freeSpend(t);
    const month = monthStart(t);
    const over = heldOver(t);
    return {
      settings: { seat_count: p.seat_count, seat_daily: p.seat_daily, free_monthly: p.free_monthly, lapse_days: p.lapse_days, budget_cents: p.budget_cents },
      launched_at: launched ? isoOf(p.launched_at) : null,
      month: month.slice(0, 7),
      spend: spend.fault
        ? { fault: spend.fault }
        : {
            usd: spend.usd, held_calls: spend.heldCalls, held_usd: spend.heldMicro / 1_000_000, budget_usd: p.budget_cents / 100, unpriced: spend.unpriced,
            // Calls, not attempts: a declined attempt before a fallback's answer is part of its call.
            calls: db.prepare("SELECT COUNT(*) AS n FROM ai_spend WHERE free = 1 AND declined IS NULL AND utc_day >= ?").get(month).n,
            // The held calls the admin may let go of (POST /api/admin/held/release).
            releasable_calls: over.length,
            releasable_usd: over.reduce((micro, c) => micro + c.micro, 0) / 1_000_000,
            release_minutes: limits.heldReleaseMinutes,
          },
      warning: budgetWarning(),
      holders,
      line,
      line_total: launched ? db.prepare(`SELECT COUNT(*) AS n FROM (${LINE})`).get(cutoff).n : 0,
    };
  }

  app.get("/api/admin/program", (req, res) => {
    programAdmin(req);
    res.json(programReport());
  });

  // The numbers, all five at once, and the seat tick under them, in one write transaction. Lowering
  // the seat count puts nobody out: seats are given from the line only while fewer are held than the
  // count (#65). Lowering lapse_days ends at once, with no email, every seat already that long
  // without a save (#291). So when it would, the save is rolled back and answered 409 with how many
  // (`ends_seats`, the tick's own count, so the question and the save cannot disagree), and it is
  // saved only when sent with that same count. Should the count change before then (a holder
  // saves, or the clock passes another seat's day), the save is refused again with the new count.
  app.put("/api/admin/program", (req, res) => {
    programAdmin(req);
    const { ends_seats: agreed, ...s } = parse(ProgramSettings, req.body);
    const t = now();
    const ticked = transaction(() => {
      const was = program();
      db.prepare("UPDATE ai_program SET seat_count = ?, seat_daily = ?, free_monthly = ?, lapse_days = ?, budget_cents = ? WHERE id = 1").run(
        s.seat_count, s.seat_daily, s.free_monthly, s.lapse_days, s.budget_cents,
      );
      if (!was.launched_at) return { lapsed: 0, given: 0 };
      const done = tickSeats(t);
      if (s.lapse_days < was.lapse_days && done.lapsed > 0 && done.lapsed !== agreed) {
        const n = done.lapsed;
        throw new HttpError(
          409,
          `Saving ${s.lapse_days} days ends ${n === 1 ? "1 seat" : `${n} seats`} at once: ${n === 1 ? "it has" : "each has"} gone ` +
            `${s.lapse_days} days or more without a meal or weight. ${n === 1 ? "Its holder is" : "Their holders are"} not emailed first.`,
          { ends_seats: n },
        );
      }
      return done;
    }, "BEGIN IMMEDIATE");
    console.log(`Free AI program: admin ${req.user.id} set ${JSON.stringify(s)}.`);
    tickSaid(ticked);
    res.json({ ...programReport(), ended_seats: ticked.lapsed });
  });

  // A seat given by hand. It follows the same rule as any (#65): it lapses after `lapse_days` with no
  // meal or weight saved, and goes only to an account that may use the AI (MAY_USE_AI). It may take
  // the seats held past the count; the line then waits.
  app.post("/api/admin/seats/:id", (req, res) => {
    programAdmin(req);
    const id = accountId(req);
    // The checks and the seat in one write transaction, as for the tick.
    transaction(() => {
      const p = program();
      if (!p.launched_at) throw new HttpError(409, "The program has not started yet: it starts the first time the app runs with open sign-up.");
      const u = db.prepare(`SELECT u.role, ${MAY_USE_AI} AS may_use_ai FROM users u WHERE u.id = ?`).get(id);
      if (!u) throw new HttpError(404, "No account has that id.");
      if (u.role === "admin") throw new HttpError(409, "An admin is outside the program, so cannot hold a seat.");
      if (!u.may_use_ai) {
        throw new HttpError(409, "That account cannot use the AI until it confirms an email address or links a Google account, so a seat would go unused.");
      }
      if (heldSeat(id, p)) throw new HttpError(409, "That account holds a seat already.");
      giveSeat(id, "admin", stamp(now()));
    }, "BEGIN IMMEDIATE");
    console.log(`Free AI program: admin ${req.user.id} gave account ${id} a seat.`);
    res.status(201).json(programReport());
  });

  /**
   * This month's held free calls that are certainly over: begun more than heldReleaseMinutes ago,
   * and not under way in this process (one left by a process before it ended with it). [{ id, micro }]
   */
  function heldOver(t) {
    return db
      .prepare(
        `SELECT id, reserve_microusd AS micro FROM ai_calls
          WHERE free = 1 AND input_tokens IS NULL AND reserve_microusd > 0 AND utc_day >= ? AND held_at < ? ORDER BY id`,
      )
      .all(monthStart(t), Math.floor(t / 1000) - limits.heldReleaseMinutes * 60)
      .filter((c) => !inFlight.has(c.id));
  }

  // The admin lets go of the held free calls that are over (#65): for a month whose budget calls an
  // outage held, rather than a higher budget. The admin screen asks them to look at the real spend in
  // the Anthropic Console first: a call let go of may have been billed, and the budget no longer
  // counts it. Each stays the account's use (its row and its count are untouched); only its hold goes.
  app.post("/api/admin/held/release", (req, res) => {
    programAdmin(req);
    // Which calls, and letting them go, in one write transaction: what is let go of, and told, is
    // what was held, though another process on the database finishes a call meanwhile.
    const over = transaction(() => {
      const found = heldOver(now());
      const letGo = db.prepare("UPDATE ai_calls SET reserve_microusd = 0, held_at = NULL WHERE id = ? AND input_tokens IS NULL");
      for (const c of found) letGo.run(c.id);
      return found;
    }, "BEGIN IMMEDIATE");
    const usd = over.reduce((micro, c) => micro + c.micro, 0) / 1_000_000;
    if (over.length) {
      console.log(
        `Free AI program: admin ${req.user.id} let go of ${over.length} held free calls ($${usd.toFixed(2)}) that began over ${limits.heldReleaseMinutes} minutes ago.`,
      );
    }
    res.json({ ...programReport(), released: { calls: over.length, usd } });
  });

  // A seat taken by hand. The account is not put back in the line until an admin gives it a seat
  // again; the seat goes to the line at once.
  app.delete("/api/admin/seats/:id", (req, res) => {
    programAdmin(req);
    const id = accountId(req);
    if (!db.prepare("UPDATE seats SET lost_at = ?, lost_how = 'admin' WHERE user_id = ? AND lost_at IS NULL").run(stamp(now()), id).changes) {
      throw new HttpError(404, "That account holds no seat.");
    }
    console.log(`Free AI program: admin ${req.user.id} took the seat of account ${id}.`);
    seatTick();
    res.json(programReport());
  });

  // What this person's AI estimates have cost, this calendar month (UTC) and the latest few.
  app.get("/api/usage", (req, res) => {
    const month = new Date(now()).toISOString().slice(0, 7);
    const rows = db
      .prepare(
        `SELECT utc_day, model, input_tokens, output_tokens FROM ai_calls
          WHERE user_id = ? AND utc_day LIKE ? AND model IS NOT NULL ORDER BY id DESC`,
      )
      .all(req.user.id, `${month}-%`);
    const priced = rows.map((r) => ({ ...r, cost_usd: costUsd(r.model, r.input_tokens, r.output_tokens) }));
    res.json({
      month,
      estimates: priced.length,
      cost_usd: priced.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0),
      unpriced: priced.filter((r) => r.cost_usd === null).length,
      recent: priced.slice(0, 5),
    });
  });
}
