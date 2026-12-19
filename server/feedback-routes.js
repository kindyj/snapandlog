// The routes for feedback, the messages a person sends to the people who run the app (issue #101),
// and for the admin's count of sign-ups by ad tag (issue #58), all after the sign-in check.
// createApp adds them to its one router stack by calling registerFeedback where they were
// registered before, in server/app.js. Nothing at module level here keeps state: the module is
// evaluated once, and every app a process builds shares it.
import { z } from "zod";
import { Day, HttpError, many, parse } from "./app-helpers.js";

// A feedback message needs at least one visible character (#196): one that is none of white space,
// a control, a format character (U+200B to U+200D, U+2060, U+FEFF, the bidi controls), any other
// default-ignorable one (U+034F, the Hangul fillers, variation selectors), a separator, or unassigned,
// private-use or a lone surrogate. The message is still stored as sent, apart from the trim.
const VISIBLE = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}\p{Cn}\p{Co}\p{Cs}]/u;
// Where the admin's feedback paging stopped: `YYYY-MM-DD HH:MM:SS,<id>`.
const FEEDBACK_CURSOR = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{1,15}$/;

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerFeedback(app, { db, limits, now, refuseWhenFull }) {
  // Sign-ups per ad tag over a range of UTC days, for admins only (issue #58). Counts, no names or
  // ids. A deleted account is gone from the count.
  app.get("/api/admin/signups", (req, res) => {
    if (req.user.role !== "admin") throw new HttpError(403, "Only an admin can read that.");
    const { from, to } = parse(z.object({ from: Day, to: Day }), req.query);
    if (to < from) throw new HttpError(400, "'to' is before 'from'.");
    const rows = db
      .prepare(
        `SELECT signup_tag AS tag, COUNT(*) AS n FROM users
          WHERE substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY signup_tag ORDER BY n DESC, signup_tag`,
      )
      .all(from, to);
    res.json({
      from, to,
      tags: rows.filter((r) => r.tag !== null).map((r) => ({ tag: r.tag, signups: r.n })),
      untagged: rows.find((r) => r.tag === null)?.n ?? 0,
    });
  });

  // A person writes to the people who run the app (issue #101). Stored as text, with who and when;
  // no email is sent. On a full database it is refused with a 507, like every write that adds rows.
  // The body is read by the general 16 kb reader, after the sign-in check: 2,000 characters is at
  // most 12 kb even when JSON writes every one as a six-character escape.
  app.post("/api/feedback", (req, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message.replaceAll("\u0000", "").trim() : "";
    if (!VISIBLE.test(message)) throw new HttpError(400, "Write a message first.");
    if (message.length > limits.feedbackChars) {
      throw new HttpError(400, `A message can be at most ${many(limits.feedbackChars)} characters. Yours is ${many(message.length)}.`);
    }
    // The checks, the full-database guard and the insert are one synchronous step, so nothing comes between.
    const time = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const mine = db
      .prepare("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at > ?) AS recent FROM feedback WHERE user_id = ?")
      .get(time(now() - 24 * 60 * 60_000), req.user.id);
    if (mine.recent >= limits.feedbackPer24h) {
      throw new HttpError(429, `You have sent ${many(limits.feedbackPer24h)} messages in the last 24 hours, the most an account can. Please try again tomorrow.`);
    }
    if (mine.total >= limits.feedback) {
      throw new HttpError(429, `You have sent ${many(limits.feedback)} messages, the most an account can.`);
    }
    refuseWhenFull();
    db.prepare("INSERT INTO feedback (user_id, created_at, message) VALUES (?, ?, ?)").run(req.user.id, time(now()), message);
    res.status(201).json({ ok: true });
  });

  // What people have sent, newest first, 50 at a time, for admins only (issue #101). `before` is the
  // place of the last one already seen, `<created_at>,<id>` as `next_before` gave it: paging by id
  // alone could skip a message, because an id is given out again after the newest rows go with a
  // deleted account (#196). Text only: the page shows it as text nodes.
  app.get("/api/admin/feedback", (req, res) => {
    if (req.user.role !== "admin") throw new HttpError(403, "Only an admin can read that.");
    const { before } = parse(z.object({ before: z.string().regex(FEEDBACK_CURSOR).optional() }), req.query);
    const [beforeAt, beforeId] = before ? before.split(",") : ["9999-12-31 23:59:59", String(Number.MAX_SAFE_INTEGER)];
    const rows = db
      .prepare(
        `SELECT f.id, f.user_id, u.name, f.created_at, f.message FROM feedback f JOIN users u ON u.id = f.user_id
          WHERE (f.created_at, f.id) < (?, ?) ORDER BY f.created_at DESC, f.id DESC LIMIT 51`,
      )
      .all(beforeAt, Number(beforeId));
    const messages = rows.slice(0, 50).map((r) => ({ ...r }));
    const last = messages[49];
    res.json({ messages, next_before: rows.length > 50 ? `${last.created_at},${last.id}` : null });
  });
}
