import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { makeAnalyzer, makeFoodLookup, makeLabelReader } from "../server/analyze.js";
import { AI_COUNTS_SQL, HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";
import { listenOn } from "./serve.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Which Claude calls use one of a person's daily AI estimates, and how failing calls are held
// back (issue #125). Real analyzers, a real SDK client with no retries, and a fetch that answers
// from a queue: a Messages API response, an error reply, or a lost connection. The app's clock
// is injected, so the window for unanswered calls is moved, never waited for.

const SONNET = "claude-sonnet-5-6";
const HAIKU = "claude-haiku-5-5";
const ESTIMATE = {
  is_food: true, title: "Chicken burrito bowl", confidence: "medium", notes: "The rice is assumed white.",
  items: [{ name: "White rice", portion: "1 cup", grams: 158, calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
};
const text = (value) => JSON.stringify(value);

const good = (model = SONNET) => ({ status: 200, body: message(model, text(ESTIMATE), "end_turn") });
const unreadable = (model = SONNET) => ({ status: 200, body: message(model, "not json", "end_turn") });
const apiError = (status, type = "api_error", extra = {}) => ({ status, body: { type: "error", error: { type, message: "No.", ...extra } } });
const spendLimit = () => ({
  status: 400,
  body: { type: "error", error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." } },
});
const lost = { lost: "fetch failed" };
const timedOut = { lost: "Request timed out." };
function message(model, body, stop) {
  return {
    id: "msg_test", type: "message", role: "assistant", model,
    content: [{ type: "thinking", thinking: "", signature: "sig" }, ...(body === null ? [] : [{ type: "text", text: body }])],
    stop_reason: stop, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 300 },
  };
}

let queued = [];
let sent = [];
let gate = null;
let arrival = [];
async function stubFetch(url, init) {
  const model = JSON.parse(init.body).model;
  sent.push(model);
  for (const w of arrival.filter((a) => sent.length >= a.n)) w.resolve();
  arrival = arrival.filter((a) => sent.length < a.n);
  if (gate) await gate.promise;
  // The next reply meant for this model, or for any.
  const at = queued.findIndex((r) => !r.for || r.for === model);
  if (at < 0) throw new Error("No reply queued");
  const [next] = queued.splice(at, 1);
  if (next.lost) throw new TypeError(next.lost);
  return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
}
/** Holds every call at the API until release(). */
function hold() {
  let open;
  gate = { promise: new Promise((r) => (open = r)), open };
}
function release() {
  gate.open();
  gate = null;
}
/** Resolves once n calls have reached the API. */
const reached = (n) =>
  sent.length >= n ? Promise.resolve() : new Promise((resolve) => arrival.push({ n, resolve }));

/** Starts the requests and resolves each as it ends: `ended(k)` waits until k of them have. */
function burst(count, send) {
  const results = [];
  const waiters = [];
  const all = Array.from({ length: count }, () =>
    send().then((r) => {
      results.push(r);
      for (const w of waiters.filter((x) => results.length >= x.k)) w.resolve();
    }),
  );
  return {
    ended: (k) => (results.length >= k ? Promise.resolve() : new Promise((resolve) => waiters.push({ k, resolve }))),
    all: () => Promise.all(all).then(() => results),
  };
}

afterEach(() => {
  assert.deepEqual(queued, [], "replies were queued that nobody asked for");
  queued = [];
  sent = [];
  gate = null;
  arrival = [];
});

const quiet = async (fn) => {
  const original = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.error = original;
  }
};

async function site({ cap, max = 10, minutes = 15, compare = false, afterAnswer = false, noKey = false }) {
  const db = openDb(":memory:");
  const clock = { ms: Date.now() };
  const claude = noKey ? null : new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: stubFetch });
  const real = makeAnalyzer({ client: claude });
  const app = createApp({
    db, familyCode: "pancakes", dailyAiLimit: cap, signupsPerDay: 1000, signupsPerVisitor: 1000,
    now: () => clock.ms,
    limits: { aiUnanswered: max, aiUnansweredMinutes: minutes },
    // afterAnswer: the API answers, then the app's own code fails with nothing attached.
    analyze: afterAnswer ? async (input) => { await real(input); throw new TypeError("a bug after the answer"); } : real,
    compareAnalyzers: compare ? [{ model: HAIKU, analyze: makeAnalyzer({ model: HAIKU, client: claude }) }] : [],
    lookupFood: makeFoodLookup({ client: claude }),
    readLabel: makeLabelReader({ client: claude }),
    lookupBarcode: async () => null,
  });
  const server = await listenOn(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  let n = 0;
  async function person() {
    let cookie = "";
    const send = async (method, url, body) => {
      const res = await fetch(base + url, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
      if (set) cookie = set.split(";")[0];
      return { status: res.status, body: await res.json() };
    };
    const made = await send("POST", "/api/register", { name: `Person ${++n}`, password: "longenough", familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201);
    send.id = made.body.user.id;
    return send;
  }
  const counts = (id) => {
    const r = db.prepare(
      `SELECT COUNT(*) FILTER (WHERE extra IS NULL AND unanswered IS NULL) AS used,
              COUNT(*) FILTER (WHERE unanswered IS NOT NULL) AS unanswered FROM ai_calls WHERE user_id = ?`,
    ).get(id);
    return { used: r.used, unanswered: r.unanswered };
  };
  return { db, clock, person, counts, close: () => server.close() };
}
const estimate = (p) => p("POST", "/api/analyze", { note: "a burrito bowl" });
const MINUTE = 60_000;

test("each kind of failure before an answer gives its place back (#125)", async () => {
  const s = await site({ cap: 2, max: 50 });
  await quiet(async () => {
    const p = await s.person();
    // Branches flagged in `ask`: a 5xx (500, 504 and 529 are all the SDK's InternalServerError), a
    // lost connection, a rejected key, a busy 429, the tier cap's 429, the account's spend limit
    // (400), a billing error (402), and the statuses that turn a request away whatever was sent: a
    // model the account cannot use (404), a conflict (409) and one Anthropic does not list (422; #283).
    queued.push(
      apiError(500), apiError(504, "timeout_error"), apiError(529, "overloaded_error"), lost,
      apiError(401, "authentication_error"), apiError(403, "permission_error"), apiError(429, "rate_limit_error"),
      apiError(429, "rate_limit_error", { details: { error_code: "enforced_spend_limit_reached" } }),
      spendLimit(), apiError(402, "billing_error"),
      apiError(404, "not_found_error"), apiError(409, "conflict_error"), apiError(422, "unprocessable_entity_error"),
    );
    const statuses = [];
    for (let i = 0; i < 13; i++) statuses.push((await estimate(p)).status);
    assert.deepEqual(statuses, [502, 502, 502, 502, 503, 503, 429, 503, 503, 503, 502, 502, 502]);
    assert.deepEqual(s.counts(p.id), { used: 0, unanswered: 13 });
    // Both places of the cap (2) are still there.
    queued.push(good(), good());
    assert.equal((await estimate(p)).status, 200);
    assert.equal((await estimate(p)).status, 200);
    const third = await estimate(p);
    assert.equal(third.status, 429);
    assert.match(third.body.error, /used all 2 AI estimates/);
    assert.equal(sent.length, 15, "the refused call never reached the API");
    // Food lookups and label reads are the same.
    const q = await s.person();
    queued.push(apiError(500), apiError(500));
    assert.equal((await q("POST", "/api/foods/lookup", { food: "peanut butter" })).status, 502);
    assert.equal((await q("POST", "/api/foods/label", { label: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" })).status, 502);
    assert.deepEqual(s.counts(q.id), { used: 0, unanswered: 2 });
  });
  s.close();
});

test("a missing API key gives its place back (#125)", async () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const s = await site({ cap: 2, noKey: true });
  try {
    await quiet(async () => {
      const p = await s.person();
      const res = await estimate(p);
      assert.deepEqual([res.status, res.body.error], [503, "The AI is not set up yet: no API key on the server."]);
      assert.deepEqual(s.counts(p.id), { used: 0, unanswered: 1 });
    });
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    s.close();
  }
});

test("a timeout, the person's own bad request or one too large, an answered failure and a failure after the answer keep their place (#125, #283)", async () => {
  const s = await site({ cap: 4 });
  const afterwards = await site({ cap: 2, afterAnswer: true });
  await quiet(async () => {
    const p = await s.person();
    // The SDK throws APIConnectionTimeoutError for a timeout: the model may have run and been billed.
    // A 400 and a 413 refuse what the person sent: the terms count that as a use.
    queued.push(timedOut, apiError(400, "invalid_request_error"), unreadable(), apiError(413, "request_too_large"));
    assert.deepEqual(
      [(await estimate(p)).status, (await estimate(p)).status, (await estimate(p)).status, (await estimate(p)).status],
      [502, 400, 502, 502],
    );
    assert.deepEqual(s.counts(p.id), { used: 4, unanswered: 0 });
    const next = await estimate(p);
    assert.equal(next.status, 429);
    assert.match(next.body.error, /used all 4 AI estimates/);
    assert.equal(sent.length, 4);

    // The API answered, then the app's own code threw with no tokens attached: the place is kept.
    const q = await afterwards.person();
    queued.push(good(), good());
    assert.equal((await estimate(q)).status, 500);
    assert.equal((await estimate(q)).status, 500);
    assert.deepEqual(afterwards.counts(q.id), { used: 2, unanswered: 0 });
    assert.equal((await estimate(q)).status, 429);
  });
  s.close();
  afterwards.close();
});

test("a failure from the API's reply is billed and counted: refused, cut off, unreadable (#125)", async () => {
  const s = await site({ cap: 3 });
  await quiet(async () => {
    const p = await s.person();
    queued.push(unreadable(), { status: 200, body: message(SONNET, null, "refusal") }, { status: 200, body: message(SONNET, "{", "max_tokens") });
    assert.deepEqual([(await estimate(p)).status, (await estimate(p)).status, (await estimate(p)).status], [502, 422, 502]);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND input_tokens = 3000").get(p.id).n, 3);
    assert.deepEqual(s.counts(p.id), { used: 3, unanswered: 0 });
  });
  s.close();
});

test("the window: refused at N unanswered in M minutes with the true wait, admitted again once the clock passes it (#125)", async () => {
  const s = await site({ cap: 20, max: 3, minutes: 15 });
  await quiet(async () => {
    const p = await s.person();
    const start = s.clock.ms;
    queued.push(apiError(500));
    assert.equal((await estimate(p)).status, 502);
    s.clock.ms = start + 1 * MINUTE;
    queued.push(lost);
    assert.equal((await estimate(p)).status, 502);
    s.clock.ms = start + 2 * MINUTE;
    queued.push(spendLimit());
    assert.equal((await estimate(p)).status, 503, "a spend-limit failure counts in the window");
    // Three in the window: the next is refused before the API is asked. The oldest leaves the
    // window 15 minutes after it, 13 minutes from now.
    const refused = await estimate(p);
    assert.equal(refused.status, 429);
    assert.match(refused.body.error, /has not answered your last 3 requests\. Try again in 13 minutes\./);
    assert.equal(sent.length, 3);
    // Others are not held.
    const q = await s.person();
    queued.push(good());
    assert.equal((await estimate(q)).status, 200);
    // 14 minutes in, one more minute to wait, and it is said so (singular).
    s.clock.ms = start + 14 * MINUTE;
    assert.match((await estimate(p)).body.error, /Try again in 1 minute\./);
    // Just past 15 minutes the first has left the window: two remain, so one call gets through.
    s.clock.ms = start + 15 * MINUTE + 1000;
    queued.push(good());
    assert.equal((await estimate(p)).status, 200);
    assert.deepEqual(s.counts(p.id), { used: 1, unanswered: 3 });
    // The unanswered calls never used the cap, so it was not what held the person back.
  });
  s.close();
});

test("after a spend-limit run the person is back within the window, and the window query is served by the index (#125)", async () => {
  const s = await site({ cap: 20, max: 3, minutes: 15 });
  await quiet(async () => {
    const p = await s.person();
    const start = s.clock.ms;
    queued.push(spendLimit(), spendLimit(), spendLimit());
    for (let i = 0; i < 3; i++) assert.equal((await estimate(p)).status, 503);
    assert.equal((await estimate(p)).status, 429);
    // The owner raises the limit; fifteen minutes on, the call works.
    s.clock.ms = start + 16 * MINUTE;
    queued.push(good());
    assert.equal((await estimate(p)).status, 200);

    // A few thousand rows for this person across several days, and the plan of the query.
    const add = s.db.prepare("INSERT INTO ai_calls (user_id, utc_day, unanswered) VALUES (?, ?, ?)");
    for (let i = 0; i < 4000; i++) add.run(p.id, `2026-0${1 + (i % 9)}-1${i % 9}`, i % 2 ? 1_000_000 + i : null);
    const plan = s.db
      .prepare(`EXPLAIN QUERY PLAN ${AI_COUNTS_SQL}`) // the statement startAiCall runs
      .all("2026-12-01", 5, 5, p.id, "2026-11-30")
      .map((r) => r.detail)
      .join(" ");
    assert.match(plan, /ai_calls_user_day/);
    assert.doesNotMatch(plan, /SCAN ai_calls(?! USING)/);
  });
  s.close();
});

test("a burst in flight at once is bounded by the cap, whichever way each call ends (#125)", async () => {
  const s = await site({ cap: 3, max: 4 });
  await quiet(async () => {
    const p = await s.person();
    // Ten at once, held at the API: three get a place and reach it, seven are refused at the door.
    hold();
    queued.push(apiError(500), lost, good());
    const first = burst(10, () => estimate(p));
    await reached(3);
    await first.ended(7);
    assert.equal(sent.length, 3, "only three reached the API");
    release();
    const results = await first.all();
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 429, 429, 429, 429, 429, 429, 429, 502, 502]);
    assert.deepEqual(s.counts(p.id), { used: 1, unanswered: 2 });

    // Ten more, and everything that gets in fails. Two places are free (cap 3, one used), and
    // the unanswered count (2 of 4) is read as each starts, so exactly those two get in.
    hold();
    queued.push(apiError(500), apiError(500));
    const second = burst(10, () => estimate(p));
    await reached(5);
    await second.ended(8);
    assert.equal(sent.length, 5, "two more reached the API");
    release();
    const again = await second.all();
    assert.deepEqual(again.map((r) => r.status).sort(), [429, 429, 429, 429, 429, 429, 429, 429, 502, 502]);
    assert.deepEqual(s.counts(p.id), { used: 1, unanswered: 4 });
    // Four in the window: refused now, though the cap has places.
    const last = await estimate(p);
    assert.equal(last.status, 429);
    assert.match(last.body.error, /has not answered your last 4 requests/);
    assert.equal(sent.length, 5);
  });
  s.close();
});

test("an admin's comparison gives its place back only when the usual model failed before an answer (#125)", async () => {
  const s = await site({ cap: 3, max: 50, compare: true });
  await quiet(async () => {
    const p = await s.person();
    setAdmins(s.db, [p.id]);
    // The usual model's 5xx: the capped place comes back although the other model's answer was
    // billed and is kept as an extra row (left as it is).
    queued.push({ ...apiError(500), for: SONNET }, good(HAIKU));
    assert.equal((await estimate(p)).status, 502);
    assert.deepEqual(s.counts(p.id), { used: 0, unanswered: 1 });
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND extra = 1 AND input_tokens = 3000").get(p.id).n, 1);
    // The usual model's bad request (the person's own): the place is kept.
    queued.push({ ...apiError(400, "invalid_request_error"), for: SONNET }, { ...apiError(500), for: HAIKU });
    assert.equal((await estimate(p)).status, 400);
    assert.deepEqual(s.counts(p.id), { used: 1, unanswered: 1 });
    // Answered but unreadable: kept. Another model's 5xx changes nothing.
    queued.push({ ...unreadable(), for: SONNET }, { ...apiError(500), for: HAIKU });
    assert.equal((await estimate(p)).status, 502);
    // A comparison that works uses one place, however many models answered.
    queued.push(good(), good(HAIKU));
    assert.equal((await estimate(p)).status, 200);
    assert.deepEqual(s.counts(p.id), { used: 3, unanswered: 1 });
    assert.equal((await estimate(p)).status, 429);
    assert.equal(sent.length, 8);
  });
  s.close();
});

test("calls under way count with the unanswered ones: a burst at the cap sends at most N per window, across four windows (#125)", async () => {
  const s = await site({ cap: 20, max: 10, minutes: 15 });
  await quiet(async () => {
    const p = await s.person();
    for (let w = 0; w < 4; w++) {
      // Twenty (the cap) at once, held at the API: ten start, ten are told they have too many under way.
      hold();
      for (let i = 0; i < 10; i++) queued.push(apiError(500));
      const before = sent.length;
      const run = burst(20, () => estimate(p));
      await reached(before + 10);
      await run.ended(10);
      assert.equal(sent.length, before + 10, `window ${w}: ten reached the API`);
      release();
      const results = await run.all();
      const refused = results.filter((r) => r.status === 429);
      assert.equal(refused.length, 10);
      for (const r of refused) {
        assert.match(r.body.error, /too many AI requests under way/);
        assert.doesNotMatch(r.body.error, /has not answered/);
      }
      assert.deepEqual(s.counts(p.id), { used: 0, unanswered: 10 * (w + 1) });
      // They all age out together at the end of the window, and not before.
      s.clock.ms += 14 * MINUTE;
      const early = await estimate(p);
      assert.match(early.body.error, /has not answered your last 10 requests\. Try again in 1 minute\./);
      s.clock.ms += 1 * MINUTE + 2000;
    }
    assert.equal(sent.length, 40);
  });
  s.close();
});

test("a call under way that is answered, or ends kept, stops counting as pending; answered calls in flight are not told the AI failed (#125)", async () => {
  const s = await site({ cap: 20, max: 3 });
  await quiet(async () => {
    const p = await s.person();
    // Three answered calls in flight at once: all allowed (3 starts, none yet pending when each is checked).
    hold();
    queued.push(good(), good(), good());
    const run = burst(3, () => estimate(p));
    await reached(3);
    release();
    assert.deepEqual((await run.all()).map((r) => r.status), [200, 200, 200]);
    // Answered, so none is pending now: three more at once start, and a fourth is told why.
    hold();
    queued.push(good(), good(), good());
    const again = burst(4, () => estimate(p));
    await reached(3);
    await again.ended(1);
    release();
    const results = await again.all();
    assert.equal(results.filter((r) => r.status === 200).length, 3);
    assert.match(results.find((r) => r.status === 429).body.error, /too many AI requests under way/);
    // A timeout and the person's own bad request end kept, and are no longer pending either.
    queued.push(timedOut, apiError(400, "invalid_request_error"), timedOut, apiError(400, "invalid_request_error"));
    for (let i = 0; i < 4; i++) assert.ok([400, 502].includes((await estimate(p)).status));
    assert.deepEqual(s.counts(p.id), { used: 10, unanswered: 0 });
  });
  s.close();
});

test("a call left under way by a crash ages out with the window instead of blocking for ever (#125)", async () => {
  const s = await site({ cap: 20, max: 1, minutes: 15 });
  await quiet(async () => {
    const p = await s.person();
    s.db.prepare("INSERT INTO ai_calls (user_id, utc_day, started) VALUES (?, ?, ?)").run(
      p.id, new Date(s.clock.ms).toISOString().slice(0, 10), Math.floor(s.clock.ms / 1000),
    );
    const blocked = await estimate(p);
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.error, /too many AI requests under way/);
    s.clock.ms += 16 * MINUTE;
    queued.push(good());
    assert.equal((await estimate(p)).status, 200);
  });
  s.close();
});

test("a call stamped just after midnight is still counted when it started before it (#125)", async () => {
  const s = await site({ cap: 20, max: 1, minutes: 15 });
  await quiet(async () => {
    const p = await s.person();
    s.clock.ms = Date.UTC(2026, 5, 11, 0, 1, 0);
    const started = Math.floor(Date.UTC(2026, 5, 10, 23, 59, 50) / 1000);
    // Started on the 10th, failed 40 seconds later on the 11th: its day is the 10th.
    s.db.prepare("INSERT INTO ai_calls (user_id, utc_day, started, unanswered) VALUES (?, '2026-06-10', ?, ?)").run(p.id, started, started + 40);
    const refused = await estimate(p);
    assert.equal(refused.status, 429);
    assert.match(refused.body.error, /has not answered your last 1 requests/);
  });
  s.close();
});

test("the month's usage follows the app's clock: the month it names and the calls it counts (kindyj/snapandlog#28)", async () => {
  const s = await site({ cap: 20 });
  const p = await s.person();
  const usage = async () => {
    const { month, estimates, recent } = (await p("GET", "/api/usage")).body;
    return { month, estimates, days: recent.map((r) => r.utc_day) };
  };
  // Months gone by, so the real clock is in neither.
  s.clock.ms = Date.UTC(2026, 2, 31, 23, 59, 0);
  queued.push(good(), good());
  for (let i = 0; i < 2; i++) assert.equal((await estimate(p)).status, 200);
  const march = { month: "2026-03", estimates: 2, days: ["2026-03-31", "2026-03-31"] };
  assert.deepEqual(await usage(), march);

  s.clock.ms += 2 * MINUTE;
  assert.deepEqual(await usage(), { month: "2026-04", estimates: 0, days: [] }, "a new month starts with none");
  queued.push(good());
  assert.equal((await estimate(p)).status, 200);
  assert.deepEqual(await usage(), { month: "2026-04", estimates: 1, days: ["2026-04-01"] });

  s.clock.ms -= 2 * MINUTE;
  assert.deepEqual(await usage(), march, "April's call is not in March");
  s.close();
});
