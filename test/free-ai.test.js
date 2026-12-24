// The free AI program (issue #65), through the real HTTP API: the seats and their daily uses, the
// free uses a UTC month of every other account, the shared monthly budget, the waiting line, the
// email before a seat lapses, and the admin screen's routes. Each test has an app of its own on a
// clock of its own; the AI, Google and email are stand-ins, so nothing here reaches Anthropic,
// Google or Resend. What counts as a use, and why: docs/ai-calls.md, "The free AI program".

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import Anthropic from "@anthropic-ai/sdk";
import {
  AnalyzeError, costUsd, fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fakeServingGuesser, makeAnalyzer, makeFoodLookup, makeLabelReader,
  makeServingGuesser,
} from "../server/analyze.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { openDb, setAdmins } from "../server/db.js";
import { fakeGoogle } from "../server/google.js";
import { makeShutdown, stopWaitMs } from "../server/shutdown.js";

const PASSWORD = "longenough";
const HASH = await hashPassword(PASSWORD); // one hash for every account here: signing in still checks it
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const START = Date.parse("2026-12-06T12:00:00Z");
const SECOND = 1000;
const DAY = 86_400_000;
const BY_HAND = "Enter the meal by hand.";
const ESTIMATE_COST = costUsd("claude-sonnet-5-6", 2000, 500); // what fakeAnalyzer says each estimate used
const NOTICE =
  "Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you 10 AI uses a day, free. You keep it " +
  "for as long as you save a meal or a weight at least once every 30 days. After 30 days with neither, the seat ends and you " +
  "have 3 free AI uses a month. You keep everything you have logged. Settings shows the date.";
const monthOut = (when) => `You have used all 3 free AI uses for this month. They come back on ${when} (midnight UTC).`;
const sharedOut = (when) =>
  `This month's free AI uses have run out. They are shared by everyone who uses Snap and Log, and they come back on ${when} (midnight UTC).`;
const PAUSED = "Free AI uses are stopped for now: the app cannot count what they have cost this month. Try again later.";
const BUSY = "Too many free AI requests are under way right now. Try again in a minute.";
const MONTH_HEADING = "Free AI uses this month";
const DAY_HEADING = "AI uses today";

/**
 * An app of its own over a database of its own (or `db`, to share one with another app), whose
 * clock starts at `at`. `called` lists every AI stand-in that ran, so a refusal can be shown to
 * have asked nothing. `analyze`, `lookupFood` and `guessServing` replace the stand-ins for those
 * calls. While `env.mailFails` is above 0, each email sent fails, and counts it down.
 */
async function start(
  t,
  { openSignup = true, db = openDb(":memory:"), at = START, analyze = fakeAnalyzer, lookupFood = fakeFoodLookup, guessServing = fakeServingGuesser, limits = {} } = {},
) {
  const called = [];
  // The worst case an AI function gives for one call (`worstUsd`) and the models it is set to call go with it.
  const counted = (name, fn) =>
    Object.assign(
      async (input) => {
        called.push(name);
        return fn(input);
      },
      { worstUsd: fn.worstUsd, models: fn.models },
    );
  const sent = [];
  let clock = at;
  const app = createApp({
    db, openSignup, familyCode: "pancakes", publicUrl: "https://app.example", now: () => clock, signupsPerDay: 1000, signupsPerVisitor: 1000,
    analyze: counted("estimate", analyze),
    lookupFood: counted("lookup", lookupFood),
    readLabel: counted("label", fakeLabelReader),
    guessServing: counted("serving", guessServing),
    lookupBarcode: async () => null,
    google: fakeGoogle,
    mail: {
      send: async (m) => {
        if (env.mailFails > 0) {
          env.mailFails -= 1;
          throw new Error("Resend said no.");
        }
        sent.push(m);
        return { id: `m${sent.length}` };
      },
    },
    mailTickMs: DAY,
    seatTickMs: DAY,
    limits: { mailVisitorPerHour: 1000, mailNetworkPerHour: 1000, hashVisitorPer15Min: 1e6, ...limits },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    app.locals.stopMail();
    app.locals.stopSeats();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const admins = [];
  const env = {
    db, called, sent, base, app, server, mailFails: 0,
    now: () => clock,
    tick: (ms) => void (clock += ms),
    setClock: (iso) => void (clock = Date.parse(iso)),
    browser: () => browserAt(base),
    aiCalls: () => db.prepare("SELECT COUNT(*) AS n FROM ai_calls").get().n,
    seat: (id) => row(db.prepare("SELECT since, how, told, warned_at, lost_at, lost_how FROM seats WHERE user_id = ?").get(id)),
    numbers: () => row(db.prepare("SELECT seat_count, seat_daily, free_monthly, lapse_days, budget_cents FROM ai_program").get()),
    set: (numbers) => {
      for (const [k, v] of Object.entries(numbers)) db.prepare(`UPDATE ai_program SET ${k} = ? WHERE id = 1`).run(v);
    },
    /** Signs an account in, on this app; returns its browser. */
    async login(name) {
      const b = env.browser();
      const r = await b("POST", "/api/login", { name, password: PASSWORD });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      b.id = r.body.user.id;
      return b;
    },
    /** An account made now (see `invited`), signed in. `admin` puts it in ADMIN_USER_IDS. */
    async account(name, { admin = false, ...more } = {}) {
      const id = invited(db, name, more);
      if (admin) {
        admins.push(id);
        setAdmins(db, admins);
      }
      return env.login(name);
    },
    async ai(b) {
      const r = await b("GET", "/api/me");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.user.ai;
    },
    seatTick: () => app.locals.seatTick(),
    mailFlush: () => app.locals.mailFlush(),
  };
  return env;
}

/**
 * An account as an invite code makes it (not held to the AI's email rule, unless `openSignup` is
 * 1): a users row. Made before the first start with open sign-up, it is there at the launch.
 * `created` is when it was made, in SQLite's format. Returns its id.
 */
function invited(db, name, { created = null, openSignup = null } = {}) {
  return Number(
    db
      .prepare("INSERT INTO users (name, pass_hash, open_signup, created_at) VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))")
      .run(name, HASH, openSignup, created).lastInsertRowid,
  );
}
/** A row as a plain object (node:sqlite's have no prototype), or null. */
const row = (r) => (r ? { ...r } : null);

/** One person's browser: it keeps its cookies, and does not follow redirects. */
function browserAt(base) {
  const jar = new Map();
  return async (method, url, body) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(base + url, {
      method,
      redirect: "manual",
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split("; ")[0];
      const name = pair.slice(0, pair.indexOf("="));
      if (line.includes("Max-Age=0")) jar.delete(name);
      else jar.set(name, pair.slice(pair.indexOf("=") + 1));
    }
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, type, cache: res.headers.get("cache-control"), body: type.includes("json") ? await res.json() : await res.text() };
  };
}

/** A valid UPC-A for a number, for a product put in the food database's table with no serving. */
let products = 0;
function servingGuessUrl(db) {
  const first = `007${String(++products).padStart(10, "0")}`;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(first[i]) * (i % 2 === 0 ? 3 : 1);
  const code = `${first.slice(2)}${(10 - (sum % 10)) % 10}`;
  db.prepare(
    `INSERT INTO off_products (barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text)
     VALUES (?, 'Cookies', 'Acme', 480, 5, 65, 22, NULL, '')`,
  ).run(code.padStart(14, "0"));
  return `/api/foods/barcode/${code}/serving-guess`;
}

let foods = 0;
const estimate = (b, note = "a bowl of rice") => b("POST", "/api/analyze", { note });
/** Every kind of call that may use one of the account's AI uses, each about something new. */
const useKinds = (b) => [
  () => estimate(b),
  () => b("POST", "/api/foods/lookup", { food: `new food ${++foods}` }),
  () => b("POST", "/api/foods/label", { label: PHOTO }),
];
const meal = (day = "2026-12-06") => ({
  day, title: "Lunch", source: "manual", items: [{ name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
});
const saveMeal = async (b, day) => assert.equal((await b("POST", "/api/meals", meal(day))).status, 201);
/** A row in ai_spend, as a free use (or not) that cost `usd` on Opus 5.5 under global routing. */
const spend = (db, utcDay, usd, free = 1, model = "claude-opus-5-5") =>
  db
    .prepare("INSERT INTO ai_spend (utc_day, model, input_tokens, output_tokens, extra, free, geo) VALUES (?, ?, ?, 0, NULL, ?, 'global')")
    .run(utcDay, model, Math.round((usd * 1_000_000) / 4), free);

/** Each kind of call is refused with `message` (and the serving guess too), and nothing is asked or written. */
async function refusedEverywhere(env, b, status, message) {
  const before = { calls: env.aiCalls(), asked: env.called.length };
  const otherwise = [BY_HAND, "Enter the calories from the label.", "Enter the label's numbers by hand."];
  const kinds = useKinds(b);
  for (let i = 0; i < kinds.length; i++) {
    const r = await kinds[i]();
    assert.deepEqual([r.status, r.body], [status, { error: `${message} ${otherwise[i]}` }]);
  }
  assert.equal((await b("POST", servingGuessUrl(env.db))).status, status, "the serving guess is refused with the uses");
  assert.equal(env.aiCalls(), before.calls, "nothing was written to ai_calls");
  assert.equal(env.called.length, before.asked, "the AI was asked nothing");
}

/** Runs `fn` with console.error silent: the failures it makes on purpose are logged. */
async function quiet(fn) {
  const error = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = error;
  }
}
/** A real SDK client whose every request is answered by `reply` (a Response, or throws). No retries. */
const claudeAnswering = (reply) => new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: async () => reply() });
const apiError = (status, type, message) =>
  new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json" } });
/**
 * The API's answer to an estimate, from `model`, 2,000 tokens in and 500 out, run under global
 * routing; `usage` changes or adds to that.
 */
const estimateReply = (model = "claude-sonnet-5-6", usage = {}) =>
  new Response(
    JSON.stringify({
      id: "msg_test", type: "message", role: "assistant", model, stop_reason: "end_turn", stop_sequence: null,
      content: [{
        type: "text",
        text: JSON.stringify({
          is_food: true, title: "Rice", confidence: "medium", notes: "",
          items: [{ name: "Rice", portion: "1 cup", grams: 158, calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
        }),
      }],
      usage: { input_tokens: 2000, output_tokens: 500, inference_geo: "global", ...usage },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
/** A lost connection, as fetch throws it: not a timeout. */
const lostConnection = () => Promise.reject(new TypeError("fetch failed"));
/**
 * fetch's error, as Node's fetch (undici) throws it, when its connection failed with `code`, from the
 * system call `syscall` ("connect", "getaddrinfo"), or with undici's own code and none.
 */
const failedWith = (code, syscall) =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(`${syscall ?? "undici"} ${code}`), { code, ...(syscall ? { syscall } : {}) }) });
/** A port on 127.0.0.1 that nothing listens on: a connection to it is refused. */
const closedPort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
/** The lines console.error is given while `fn` runs, which are not printed. */
async function errorsOf(fn) {
  const said = [];
  const error = console.error;
  console.error = (...line) => said.push(line.join(" "));
  try {
    await fn();
  } finally {
    console.error = error;
  }
  return said;
}
/** The admin screen's spend line. */
const spendNow = async (admin) => (await admin("GET", "/api/admin/program")).body.spend;

test("before the program starts nothing changes: no allowance, the daily cap, no seats, and an admin cannot give one", async (t) => {
  const env = await start(t, { openSignup: false });
  const ivy = await env.account("Ivy");
  const ada = await env.account("Ada", { admin: true });
  assert.equal(await env.ai(ivy), null);
  assert.equal((await estimate(ivy)).status, 200);
  assert.equal(env.db.prepare("SELECT free FROM ai_calls WHERE user_id = ?").get(ivy.id).free, null, "not a free use: there are none yet");
  env.seatTick();
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM seats").get().n, 0);
  const report = (await ada("GET", "/api/admin/program")).body;
  assert.deepEqual([report.launched_at, report.holders, report.line, report.line_total], [null, [], [], 0]);
  const given = await ada("POST", `/api/admin/seats/${ivy.id}`);
  assert.deepEqual([given.status, given.body.error], [409, "The program has not started yet: it starts the first time the app runs with open sign-up."]);
  assert.equal(env.seat(ivy.id), null);
});

test("the first start with open sign-up gives every account there a seat, admins aside, once", async (t) => {
  const db = openDb(":memory:");
  const before = await start(t, { openSignup: false, db });
  await before.account("Ivy");
  await before.account("Jo");
  await before.account("Ada", { admin: true });

  const launch = await start(t, { db, at: START + DAY });
  const [ivy, jo, ada] = [await launch.login("Ivy"), await launch.login("Jo"), await launch.login("Ada")];
  assert.equal(db.prepare("SELECT launched_at FROM ai_program").get().launched_at, "2026-12-07 12:00:00");
  for (const b of [ivy, jo]) assert.deepEqual(launch.seat(b.id), { since: "2026-12-07 12:00:00", how: "launch", told: 0, warned_at: null, lost_at: null, lost_how: null });
  assert.equal(launch.seat(ada.id), null, "an admin is outside the program");
  assert.equal(await launch.ai(ada), null);
  assert.deepEqual(await launch.ai(ivy), {
    per: "day", allowed: 10, used: 0, left: 10, renews_at: "2026-12-08T00:00:00.000Z", shared_out: false, paused: false, heading: DAY_HEADING,
    left_text: "10 of 10 AI uses left today.", out_text: "You have used all 10 of today's AI uses. More come on {date}.",
    note: { text: "You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by {date} to keep it.", at: "2027-01-06T12:00:00.000Z" },
    notice: { text: NOTICE },
  });

  // An account made after the launch has no seat, and a later start, with sign-up open or not, gives none.
  const kim = await launch.account("Kim");
  for (const openSignup of [true, false]) {
    const again = await start(t, { db, openSignup, at: START + 2 * DAY });
    assert.equal(again.seat(kim.id), null);
    assert.equal((await again.ai(await again.login("Kim"))).per, "month", "the program stays on");
    assert.equal(again.seat(ivy.id).since, "2026-12-07 12:00:00", "the launch's seats are not given again");
  }
  assert.equal(db.prepare("SELECT launched_at FROM ai_program").get().launched_at, "2026-12-07 12:00:00");
});

test("without a seat: 3 free AI uses a month, shown at 0, 1 and the last, then a plain refusal that asks and records nothing", async (t) => {
  const env = await start(t);
  const fay = await env.account("Fay");
  const fresh = {
    per: "month", allowed: 3, used: 0, left: 3, renews_at: "2027-01-01T00:00:00.000Z", shared_out: false, paused: false, note: null, notice: null,
    heading: MONTH_HEADING,
    left_text: "3 of 3 free AI uses left this month.", out_text: "You have used all 3 of this month's free AI uses. They come back on {date}.",
  };
  assert.deepEqual(await env.ai(fay), fresh);
  const kinds = useKinds(fay);
  for (let i = 0; i < 3; i++) {
    assert.equal((await kinds[i]()).status, 200);
    assert.deepEqual(await env.ai(fay), { ...fresh, used: i + 1, left: 2 - i, left_text: `${2 - i} of 3 free AI uses left this month.` });
  }
  assert.deepEqual(env.db.prepare("SELECT free FROM ai_calls WHERE user_id = ?").all(fay.id).map((r) => r.free), [1, 1, 1]);
  await refusedEverywhere(env, fay, 429, monthOut("January 1"));
  // Nothing an account without a seat is sent names the seats.
  const me = await fay("GET", "/api/me");
  assert.doesNotMatch(JSON.stringify(me.body), /seat/i);

  // None a month: every call is refused, with words of its own.
  const gus = await env.account("Gus");
  env.set({ free_monthly: 0 });
  assert.deepEqual(await env.ai(gus), { ...fresh, allowed: 0, left: 0, left_text: "0 of 0 free AI uses left this month.", out_text: "There are no free AI uses right now." });
  assert.deepEqual((await estimate(gus)).body, { error: `There are no free AI uses this month. ${BY_HAND}` });

  // Its own uses gone and the shared budget spent too: it is told of the budget, as everyone is.
  spend(env.db, "2026-12-06", 100);
  await refusedEverywhere(env, fay, 429, sharedOut("January 1"));
});

test("the month is the UTC calendar month: the uses come back at 00:00 UTC on the 1st, and not a second before", async (t) => {
  const env = await start(t, { at: Date.parse("2026-12-31T23:59:58Z") });
  const fay = await env.account("Fay");
  for (const go of useKinds(fay)) assert.equal((await go()).status, 200);
  env.tick(SECOND); // 23:59:59 UTC on the 31st
  assert.deepEqual((await estimate(fay)).body, { error: `${monthOut("January 1")} ${BY_HAND}` });
  env.tick(SECOND); // 00:00:00 UTC on January 1
  assert.deepEqual(await env.ai(fay), {
    per: "month", allowed: 3, used: 0, left: 3, renews_at: "2027-02-01T00:00:00.000Z", shared_out: false, paused: false, note: null, notice: null,
    heading: MONTH_HEADING,
    left_text: "3 of 3 free AI uses left this month.", out_text: "You have used all 3 of this month's free AI uses. They come back on {date}.",
  });
  assert.equal((await estimate(fay)).status, 200);
  assert.equal((await env.ai(fay)).used, 1, "December's uses are not January's");
});

test("what counts as a use: a paid failure, a not-food answer and Ask again do; an unanswered call and the serving guess do not; a saved lookup stays free", async (t) => {
  const analyze = async (input) => {
    if (input.note === "paid failure") throw new AnalyzeError(502, "The AI's answer could not be read.", { model: "claude-opus-5-5", input_tokens: 2000, output_tokens: 500 });
    // As ask() marks an error status from the API: never answered, and no tokens to bill by.
    if (input.note === "no answer") throw Object.assign(new AnalyzeError(503, "The AI is busy. Try again in a minute."), { unanswered: true, noTokens: true });
    return fakeAnalyzer(input);
  };
  const lookupFood = async ({ food }) =>
    food === "a shoe"
      ? { food: { is_food: false, title: "", foods: [], notes: "That is not a food." }, usage: { model: "claude-opus-5-5", input_tokens: 500, output_tokens: 200 } }
      : fakeFoodLookup({ food });
  const env = await start(t, { analyze, lookupFood });
  env.set({ free_monthly: 4 });
  const fay = await env.account("Fay");
  const used = async () => (await env.ai(fay)).used;

  assert.equal((await estimate(fay, "no answer")).status, 503);
  assert.equal(await used(), 0, "a call the AI never answered is given back");
  assert.equal((await estimate(fay, "paid failure")).status, 502);
  assert.equal(await used(), 1, "a failure that was paid for counts");
  const shoe = await fay("POST", "/api/foods/lookup", { food: "a shoe" });
  assert.deepEqual([shoe.status, shoe.body.food.is_food], [200, false]);
  assert.equal(await used(), 2, "an answer that it is not a food counts");
  const guess = await fay("POST", servingGuessUrl(env.db));
  assert.equal(guess.status, 200);
  assert.equal(await used(), 2, "the serving guess is not a use");
  assert.deepEqual(
    row(env.db.prepare("SELECT extra, free FROM ai_spend ORDER BY id DESC LIMIT 1").get()),
    { extra: 2, free: 1 },
    "but it is paid from the free uses' budget",
  );
  const butter = await fay("POST", "/api/foods/lookup", { food: "peanut butter" });
  assert.equal(await used(), 3);
  const again = await fay("POST", `/api/foods/lookups/${butter.body.saved.id}/ask`);
  assert.equal(again.status, 200);
  assert.equal(await used(), 4, "Ask again counts");

  // None left: a saved lookup is still answered, with no AI, whichever way it is asked for.
  const asked = env.called.length;
  const reused = await fay("POST", "/api/foods/lookup", { food: "peanut butter" });
  assert.deepEqual([reused.status, reused.body.reused], [200, true]);
  const fromList = await fay("POST", `/api/foods/lookups/${butter.body.saved.id}/use`);
  assert.deepEqual([fromList.status, fromList.body.reused], [200, true]);
  assert.equal(env.called.length, asked);
  assert.equal((await fay("POST", `/api/foods/lookups/${butter.body.saved.id}/ask`)).status, 429);
  assert.equal((await fay("POST", servingGuessUrl(env.db))).status, 429);
});

test("a seat holder has 10 AI uses a UTC day, outside the monthly uses, the budget and the daily cap of 20", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  // The shared budget is spent: a holder goes on.
  spend(db, "2026-12-06", 100);
  for (let i = 0; i < 10; i++) assert.equal((await useKinds(ivy)[i % 3]()).status, 200);
  assert.deepEqual(db.prepare("SELECT DISTINCT free FROM ai_calls WHERE user_id = ?").all(ivy.id).map(row), [{ free: null }], "not free uses");
  const asked = env.called.length;
  const r = await estimate(ivy);
  assert.deepEqual([r.status, r.body], [429, { error: `You have used all 10 of today's AI uses. More come at midnight UTC. ${BY_HAND}` }]);
  assert.equal(env.called.length, asked);
  assert.deepEqual(await env.ai(ivy), {
    per: "day", allowed: 10, used: 10, left: 0, renews_at: "2026-12-07T00:00:00.000Z", shared_out: false, paused: false, heading: DAY_HEADING,
    left_text: "0 of 10 AI uses left today.", out_text: "You have used all 10 of today's AI uses. More come on {date}.",
    note: { text: "You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by {date} to keep it.", at: "2027-01-05T12:00:00.000Z" },
    notice: { text: NOTICE },
  });
  env.setClock("2026-12-07T00:00:00Z");
  assert.equal((await estimate(ivy)).status, 200, "a new UTC day");
  assert.equal((await env.ai(ivy)).used, 1);
  // The serving guess is not one of a holder's uses either.
  assert.equal((await ivy("POST", servingGuessUrl(db))).status, 200);
  assert.deepEqual([(await env.ai(ivy)).used, (await env.ai(ivy)).left], [1, 9]);
  // A call the AI never answered gives its place back, and the count shown says so.
  db.prepare("INSERT INTO ai_calls (user_id, utc_day, unanswered) VALUES (?, '2026-12-07', ?)").run(ivy.id, Math.floor(env.now() / 1000));
  assert.deepEqual([(await env.ai(ivy)).used, (await env.ai(ivy)).left], [1, 9]);
  // More than the daily cap everyone had before, when the admin says so.
  env.set({ seat_daily: 22 });
  for (let i = 0; i < 21; i++) assert.equal((await estimate(ivy)).status, 200, `use ${i + 2}`);
  assert.equal((await estimate(ivy)).status, 429);
});

test("the message to a holder is shown until it is closed; closing it does nothing for anyone else", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const fay = await env.account("Fay");
  assert.deepEqual((await env.ai(ivy)).notice, { text: NOTICE });
  assert.doesNotMatch(NOTICE, /lifetime|forever|always/i);
  const closed = await ivy("POST", "/api/me/ai-notice");
  assert.deepEqual([closed.status, closed.body.user.ai.notice], [200, null]);
  assert.equal(env.seat(ivy.id).told, 1);
  assert.equal((await env.ai(ivy)).notice, null);
  const other = await fay("POST", "/api/me/ai-notice");
  assert.equal(other.status, 200);
  assert.equal(env.seat(fay.id), null, "no row for an account with no seat");
  assert.doesNotMatch(JSON.stringify(other.body), /seat/i);
});

test("a seat lapses 30 days after the last meal or weight saved, to the second; the account then has the monthly uses, and its seat's are not counted in them", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  invited(db, "Jo");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const jo = await env.login("Jo");
  for (let i = 0; i < 4; i++) assert.equal((await estimate(ivy)).status, 200);
  env.tick(10 * DAY);
  await saveMeal(ivy, "2026-12-16");
  env.tick(10 * DAY);
  assert.equal((await jo("PUT", "/api/weights/2026-12-26", { weight_lb: 180 })).status, 200, "a weigh-in keeps a seat too");
  // Ivy saved on December 16 at 12:00 UTC, so her seat goes at 12:00 UTC on January 15.
  env.setClock("2027-01-15T11:59:59Z");
  assert.equal((await env.ai(ivy)).per, "day");
  // Two uses in the seat's last second, in the same month as the lapse: not free uses.
  for (let i = 0; i < 2; i++) assert.equal((await estimate(ivy)).status, 200);
  env.tick(SECOND);
  const after = await env.ai(ivy);
  assert.deepEqual([after.per, after.used, after.left], ["month", 0, 3], "before the tick, and the seat's uses are not free uses");
  assert.equal((await estimate(ivy)).status, 200);
  assert.equal(db.prepare("SELECT free FROM ai_calls WHERE user_id = ? ORDER BY id DESC").get(ivy.id).free, 1);
  env.seatTick();
  assert.deepEqual(env.seat(ivy.id), { since: "2026-12-06 12:00:00", how: "launch", told: 0, warned_at: null, lost_at: "2027-01-15 12:00:00", lost_how: "lapsed" });
  assert.deepEqual((await env.ai(ivy)).note, {
    text: "Your early-adopter seat, with 10 free AI uses a day, ended on {date}. You now have 3 free AI uses a month, and everything you logged is still here.",
    at: "2027-01-15T12:00:00.000Z",
  });
  assert.equal(env.seat(jo.id).lost_at, null, "Jo weighed in on December 26");
  assert.equal((await env.ai(jo)).per, "day");
  // Closing the message after the seat ended changes nothing of the ended seat's record, which
  // the export shows as "message_closed".
  assert.equal((await ivy("POST", "/api/me/ai-notice")).status, 200);
  assert.equal(env.seat(ivy.id).told, 0);
});

test("the seat tick counts every save: a new meal and an edited one each keep a seat for 30 days from then", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  invited(db, "Jo");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const jo = await env.login("Jo");
  const made = await jo("POST", "/api/meals", meal());
  assert.equal(made.status, 201);
  env.tick(20 * DAY);
  await saveMeal(ivy, "2026-12-26");
  assert.equal((await jo("PUT", `/api/meals/${made.body.id}`, { ...meal(), title: "Dinner" })).status, 200);
  env.tick(11 * DAY); // 31 days from the launch, 11 from the saves
  env.seatTick();
  assert.deepEqual([env.seat(ivy.id).lost_at, env.seat(jo.id).lost_at], [null, null]);
  env.tick(19 * DAY); // 30 days from the saves
  env.seatTick();
  assert.deepEqual([env.seat(ivy.id).lost_how, env.seat(jo.id).lost_how], ["lapsed", "lapsed"]);
});

test("the waiting line: a free seat goes to whoever has waited longest of those who saved within 30 days and may use the AI; a lapsed holder goes to the back", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy", { created: "2026-11-01 00:00:00" });
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  env.set({ seat_count: 1 });
  const bea = await env.account("Bea", { created: "2026-12-06 13:00:00" });
  const cal = await env.account("Cal", { created: "2026-12-06 14:00:00" });
  const dee = await env.account("Dee", { created: "2026-12-06 10:00:00" }); // never saves anything
  const eve = await env.account("Eve", { created: "2026-12-06 09:00:00", openSignup: 1 }); // held to the email rule
  const ada = await env.account("Ada", { created: "2026-12-06 08:00:00", admin: true });
  env.tick(DAY);
  for (const b of [cal, bea, ada]) await saveMeal(b, "2026-12-07");
  db.prepare("UPDATE users SET last_saved_at = '2026-12-07 12:00:00' WHERE id = ?").run(eve.id);
  const line = async () => (await ada("GET", "/api/admin/program")).body.line.map((w) => w.name);
  assert.deepEqual(await line(), ["Bea", "Cal"]);
  db.prepare("UPDATE users SET email = 'eve@example.com', email_verified_at = '2026-12-07 12:00:00' WHERE id = ?").run(eve.id);
  assert.deepEqual(await line(), ["Eve", "Bea", "Cal"], "a confirmed address lets Eve in");
  env.seatTick();
  assert.equal(env.seat(eve.id), null, "the one seat is held");

  // Ivy never saved: her seat lapses 30 days from the launch, and Eve has waited longest.
  env.setClock("2027-01-05T12:00:00Z");
  env.seatTick();
  assert.equal(env.seat(ivy.id).lost_how, "lapsed");
  assert.equal(env.seat(eve.id).how, "line");
  assert.deepEqual((await env.ai(eve)).notice, { text: NOTICE });
  assert.equal(env.seat(dee.id), null);
  // Ivy saves again and waits from when her seat lapsed: behind everyone who waited before.
  await saveMeal(ivy, "2027-01-05");
  const report = (await ada("GET", "/api/admin/program")).body;
  assert.deepEqual(report.line.map((w) => [w.name, w.waiting_since]), [
    ["Bea", "2026-12-06T13:00:00.000Z"], ["Cal", "2026-12-06T14:00:00.000Z"], ["Ivy", "2027-01-05T12:00:00.000Z"],
  ]);
  assert.equal(report.line_total, 3);
  // Bea and Cal saved on December 7; on January 6 at 12:00 they have not saved for 30 days.
  env.setClock("2027-01-06T12:00:00Z");
  assert.deepEqual(await line(), ["Ivy"]);
});

test("an admin gives and takes a seat by hand; the account taken is not given one again by itself", async (t) => {
  const env = await start(t);
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  await saveMeal(fay);
  env.set({ seat_count: 0 }); // so the line gives nothing while this is tried
  const given = await ada("POST", `/api/admin/seats/${fay.id}`);
  assert.equal(given.status, 201);
  assert.deepEqual(given.body.holders.map((h) => [h.id, h.name, h.how, h.told]), [[fay.id, "Fay", "admin", false]]);
  assert.equal((await env.ai(fay)).per, "day");
  assert.deepEqual([(await ada("POST", `/api/admin/seats/${fay.id}`)).status, (await ada("POST", `/api/admin/seats/${fay.id}`)).body.error], [409, "That account holds a seat already."]);
  assert.deepEqual((await ada("POST", `/api/admin/seats/${ada.id}`)).body, { error: "An admin is outside the program, so cannot hold a seat." });
  for (const id of ["999999", "abc", "0", "1e3", "-1"]) assert.equal((await ada("POST", `/api/admin/seats/${id}`)).status, 404, id);

  env.set({ seat_count: 5 });
  const taken = await ada("DELETE", `/api/admin/seats/${fay.id}`);
  assert.deepEqual([taken.status, taken.body.holders, taken.body.line], [200, [], []], "not back in the line");
  assert.equal(env.seat(fay.id).lost_how, "admin");
  const after = await env.ai(fay);
  assert.deepEqual([after.per, after.note.text.startsWith("Your early-adopter seat, with 10 free AI uses a day, ended on {date}.")], ["month", true]);
  env.seatTick();
  assert.equal(env.seat(fay.id).lost_how, "admin", "a tick does not hand it back");
  assert.deepEqual((await ada("DELETE", `/api/admin/seats/${fay.id}`)).body, { error: "That account holds no seat." });
  assert.equal((await ada("POST", `/api/admin/seats/${fay.id}`)).status, 201, "an admin may give it again");
  assert.deepEqual(env.seat(fay.id), { since: "2026-12-06 12:00:00", how: "admin", told: 0, warned_at: null, lost_at: null, lost_how: null });
});

test("the launch and an admin's hand give no seat to an account the email rule holds from the AI, as the line gives none", async (t) => {
  // Accounts made by open sign-up before the launch: OPEN_SIGNUP set on a server without this code.
  const db = openDb(":memory:");
  const ivy = invited(db, "Ivy");
  const ole = invited(db, "Ole", { openSignup: 1 }); // no confirmed address, no Google
  const gia = invited(db, "Gia", { openSignup: 1 });
  db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', 'g-1', ?, 'gia@example.com')").run(gia);
  const cy = invited(db, "Cy", { openSignup: 1 });
  db.prepare("UPDATE users SET email = 'cy@example.com', email_verified_at = '2026-12-01 00:00:00' WHERE id = ?").run(cy);
  const una = invited(db, "Una", { openSignup: 1 });
  db.prepare("UPDATE users SET email = 'una@example.com' WHERE id = ?").run(una); // given, never confirmed
  const env = await start(t, { db });
  assert.deepEqual([ivy, ole, gia, cy, una].map((id) => env.seat(id)?.how ?? null), ["launch", null, "launch", "launch", null]);
  const ada = await env.account("Ada", { admin: true });
  for (const id of [ole, una]) {
    const given = await ada("POST", `/api/admin/seats/${id}`);
    assert.deepEqual(
      [given.status, given.body.error],
      [409, "That account cannot use the AI until it confirms an email address or links a Google account, so a seat would go unused."],
    );
    assert.equal(env.seat(id), null);
  }
  db.prepare("UPDATE users SET email = 'ole@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(ole);
  assert.equal((await ada("POST", `/api/admin/seats/${ole}`)).status, 201, "once it can use the AI");
});

test("lowering the seat count puts nobody out, and the line waits until fewer are held than the count", async (t) => {
  const db = openDb(":memory:");
  const holders = ["Ivy", "Jo", "Kim"].map((name) => invited(db, name));
  const env = await start(t, { db });
  const ada = await env.account("Ada", { admin: true });
  const bea = await env.account("Bea");
  await saveMeal(bea);
  const settings = { seat_count: 1, seat_daily: 10, free_monthly: 3, lapse_days: 30, budget_cents: 10000 };
  const put = await ada("PUT", "/api/admin/program", settings);
  assert.equal(put.status, 200);
  assert.deepEqual(put.body.settings, settings);
  assert.deepEqual(put.body.holders.map((h) => h.name), ["Ivy", "Jo", "Kim"]);
  assert.deepEqual(put.body.line.map((w) => w.name), ["Bea"]);
  await ada("DELETE", `/api/admin/seats/${holders[0]}`);
  assert.equal(env.seat(bea.id), null, "two held, one seat");
  await ada("DELETE", `/api/admin/seats/${holders[1]}`);
  assert.equal(env.seat(bea.id), null, "one held, one seat");
  await ada("DELETE", `/api/admin/seats/${holders[2]}`);
  assert.equal(env.seat(bea.id).how, "line", "none held: Bea is given the seat at once");
});

test("raising the seat count fills the new seats from the line at once, with no wait for the tick", async (t) => {
  const env = await start(t);
  const ada = await env.account("Ada", { admin: true });
  const bea = await env.account("Bea");
  await saveMeal(bea);
  env.set({ seat_count: 0 });
  env.seatTick();
  assert.equal(env.seat(bea.id), null);
  const put = await ada("PUT", "/api/admin/program", { seat_count: 1, seat_daily: 10, free_monthly: 3, lapse_days: 30, budget_cents: 10000 });
  assert.deepEqual(put.body.holders.map((h) => h.name), ["Bea"]);
  assert.equal(env.seat(bea.id).how, "line");
});

test("the admin's numbers are checked: whole numbers in range, all five, nothing else", async (t) => {
  const env = await start(t);
  const ada = await env.account("Ada", { admin: true });
  const good = { seat_count: 10, seat_daily: 10, free_monthly: 3, lapse_days: 30, budget_cents: 10000 };
  for (const bad of [
    { ...good, lapse_days: 7 }, { ...good, seat_count: -1 }, { ...good, free_monthly: 1.5 }, { ...good, budget_cents: "100" },
    { ...good, seat_daily: 101 }, { ...good, extra: 1 }, { seat_count: 5 },
    // The top of each range: 1,000 seats, 100 uses a month, a year without a save, $100,000.
    { ...good, seat_count: 1001 }, { ...good, free_monthly: 101 }, { ...good, lapse_days: 366 }, { ...good, budget_cents: 10_000_001 },
  ]) {
    assert.equal((await ada("PUT", "/api/admin/program", bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(env.numbers(), good);
});

// Fewer lapse days end at once every seat already that long without a save, with no email (#291).
const numbersWith = (lapse_days, more = {}) => ({ seat_count: 10, seat_daily: 10, free_monthly: 3, lapse_days, budget_cents: 10000, ...more });
const endsText = (days, n) =>
  n === 1
    ? `Saving ${days} days ends 1 seat at once: it has gone ${days} days or more without a meal or weight. Its holder is not emailed first.`
    : `Saving ${days} days ends ${n} seats at once: each has gone ${days} days or more without a meal or weight. Their holders are not emailed first.`;
/** Each seat's holder and how it ended (null while held), by name. */
const seatsByName = (db) =>
  Object.fromEntries(db.prepare("SELECT u.name, s.lost_how FROM seats s JOIN users u ON u.id = s.user_id ORDER BY u.name").all().map((r) => [r.name, r.lost_how]));
/**
 * Four launch seats on December 6 at 12:00 UTC, and the clock at December 26, 12:00: Kim has saved
 * nothing since, Lu saved on December 8, Ivy on the 11th and Jo on the 16th, all at 12:00.
 */
async function idleSeats(t) {
  const db = openDb(":memory:");
  for (const name of ["Ivy", "Jo", "Kim", "Lu"]) invited(db, name);
  const env = await start(t, { db });
  const ada = await env.account("Ada", { admin: true });
  const who = { ivy: await env.login("Ivy"), jo: await env.login("Jo"), lu: await env.login("Lu") };
  env.tick(2 * DAY);
  await saveMeal(who.lu, "2026-12-08");
  env.tick(3 * DAY);
  await saveMeal(who.ivy, "2026-12-11");
  env.tick(5 * DAY);
  await saveMeal(who.jo, "2026-12-16");
  env.tick(10 * DAY);
  return { env, db, ada, ...who };
}

test("fewer lapse days: the save is refused with how many seats it ends, the count the seat tick then ends; more days, or fewer that end none, ask nothing (#291)", async (t) => {
  const { env, db, ada } = await idleSeats(t);
  const put = (days, more) => ada("PUT", "/api/admin/program", numbersWith(days, more));
  const held = { Ivy: null, Jo: null, Kim: null, Lu: null };

  // 25 days ends none (the oldest went without a save for 20), so it is saved with no question; 60 is more.
  for (const days of [25, 60]) {
    const r = await put(days);
    assert.deepEqual([r.status, r.body.settings.lapse_days, r.body.ended_seats], [200, days, 0], `${days} days`);
  }
  // 20 days ends Kim's seat, given 20 days ago to the second and never saved in: lapsed at that
  // second, as the tick has it.
  const one = await put(20);
  assert.deepEqual([one.status, one.body], [409, { error: endsText(20, 1), ends_seats: 1 }]);
  // 14 days ends Kim's, Lu's and Ivy's; Jo saved 10 days ago. Refused without that count, or with another.
  for (const more of [{}, { ends_seats: 2 }, { ends_seats: 4 }]) {
    const r = await put(14, more);
    assert.deepEqual([r.status, r.body], [409, { error: endsText(14, 3), ends_seats: 3 }], JSON.stringify(more));
  }
  for (const bad of [0, -1, 1.5, "3", null]) assert.equal((await put(14, { ends_seats: bad })).status, 400, String(bad));
  assert.equal(env.numbers().lapse_days, 60, "nothing saved");
  assert.deepEqual(seatsByName(db), held, "no seat ended");

  // The seat tick, run by itself with 14 days, ends those three and no other.
  env.set({ lapse_days: 14 });
  env.seatTick();
  assert.deepEqual(seatsByName(db), { ...held, Ivy: "lapsed", Kim: "lapsed", Lu: "lapsed" });

  // More days ask nothing, though the tick that runs with the save ends a seat: one already past
  // the old figure that no tick had marked yet (Jo, 10 days without a save, at 8 days).
  env.set({ lapse_days: 8 });
  const more = await put(9);
  assert.deepEqual([more.status, more.body.ended_seats, more.body.settings.lapse_days], [200, 1, 9]);
  assert.equal(seatsByName(db).Jo, "lapsed");
});

test("fewer lapse days: once the count is sent back the save ends exactly those seats; if the count changed meanwhile, it is refused again with the new one (#291)", async (t) => {
  const { env, db, ada, ivy } = await idleSeats(t);
  const put = (more) => ada("PUT", "/api/admin/program", numbersWith(14, more));
  assert.deepEqual((await put()).body, { error: endsText(14, 3), ends_seats: 3 });
  // Ivy saves before the admin says yes: two now.
  await saveMeal(ivy, "2026-12-26");
  assert.deepEqual((await put({ ends_seats: 3 })).body, { error: endsText(14, 2), ends_seats: 2 });
  // Four days on, Jo's seat too has gone 14 days without a save: three again, not the same three.
  env.tick(4 * DAY);
  assert.deepEqual((await put({ ends_seats: 2 })).body, { error: endsText(14, 3), ends_seats: 3 });
  assert.equal(env.numbers().lapse_days, 30, "nothing saved");
  const saved = await put({ ends_seats: 3 });
  assert.deepEqual([saved.status, saved.body.settings.lapse_days, saved.body.ended_seats], [200, 14, 3]);
  assert.deepEqual(saved.body.holders.map((h) => h.name), ["Ivy"]);
  assert.deepEqual(seatsByName(db), { Ivy: null, Jo: "lapsed", Kim: "lapsed", Lu: "lapsed" });
});

test("fewer lapse days: anyone but an admin is answered as for an address the app does not have, and told no count (#291)", async (t) => {
  const { env, db, ada, ivy } = await idleSeats(t);
  const body = numbersWith(14);
  const state = () => JSON.stringify([db.prepare("SELECT * FROM ai_program").all(), db.prepare("SELECT * FROM seats").all()]);
  const unchanged = state();
  for (const who of [env.browser(), ivy]) {
    for (const b of [body, { ...body, ends_seats: 3 }]) {
      const r = await who("PUT", "/api/admin/program", b);
      const unknown = await who("PUT", "/api/admin/nothing-here", b);
      assert.deepEqual([r.status, r.body], [unknown.status, unknown.body]);
    }
  }
  assert.equal(state(), unchanged, "nothing changed");
  assert.equal((await ada("PUT", "/api/admin/program", body)).body.ends_seats, 3, "an admin is asked");
});

test("the admin screen asks before a save that ends seats, in the server's words, asks again if the count changed, and Cancel saves nothing (#291)", async (t) => {
  const screen = await import("../admin/admin.js");
  const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k != null && k !== false) });
  const find = (node, test) => (typeof node !== "object" ? null : test(node) ? node : node.kids.reduce((got, k) => got ?? find(k, test), null));
  const text = (node) => (typeof node === "object" ? node.kids.map(text).join("") : String(node));
  const settings = { seat_count: 10, seat_daily: 10, free_monthly: 3, lapse_days: 30, budget_cents: 10000 };
  const report = (more = {}) => ({
    settings, launched_at: "2026-12-06T12:00:00.000Z", month: "2026-12", warning: null, holders: [], line: [], line_total: 0,
    spend: { usd: 0, held_calls: 0, held_usd: 0, budget_usd: 100, unpriced: [], calls: 0, releasable_calls: 0, releasable_usd: 0, release_minutes: 60 },
    ...more,
  });
  const refused = (n) => Object.assign(new Error(endsText(14, n)), { status: 409, data: { error: endsText(14, n), ends_seats: n } });
  // The server's answers to each PUT, in order, and what the admin says to each question.
  let answers = [];
  let says = [];
  const sent = [];
  const asked = [];
  const api = async (method, url, body) => {
    if (method === "GET") return report();
    sent.push(body.ends_seats ?? null);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const real = globalThis.confirm;
  globalThis.confirm = (q) => (asked.push(q), says.shift());
  t.after(() => {
    globalThis.confirm = real;
    screen.forget();
  });
  let drawn;
  let settled = () => {};
  const render = () => {
    drawn = screen.card({ h: el, api, render });
    settled();
  };
  const until = () => new Promise((resolve) => (settled = resolve));
  screen.forget();
  let loaded = until();
  drawn = screen.card({ h: el, api, render });
  await loaded;
  const save = async (days) => {
    const input = find(drawn, (n) => n.tag === "label" && n.kids[0] === "Days without a meal or weight before a seat lapses").kids[1];
    input.attrs.oninput({ target: { value: String(days) } });
    const done = new Promise((resolve) => {
      settled = () => !find(drawn, (n) => n.tag === "button" && n.attrs.type === "submit").attrs.disabled && resolve();
    });
    find(drawn, (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
    await done;
  };

  // Refused with 3, the admin says yes, refused again with 2 (the count changed), yes again: saved.
  answers = [refused(3), refused(2), report({ settings: { ...settings, lapse_days: 14 }, ended_seats: 2 })];
  says = [true, true];
  await save(14);
  assert.deepEqual(sent, [null, 3, 2]);
  assert.deepEqual(asked, [`${endsText(14, 3)} Save anyway?`, `The number has changed since you were asked. ${endsText(14, 2)} Save anyway?`]);
  assert.ok(find(drawn, (n) => n.attrs.role === "status" && text(n) === "Saved. 2 seats ended."), "says what the save ended");
  assert.equal(find(drawn, (n) => n.attrs.class === "error"), null);

  // Cancel: nothing more is sent, nothing is shown as an error, and the number stays as typed.
  sent.length = 0;
  asked.length = 0;
  answers = [refused(1)];
  says = [false];
  await save(14);
  assert.deepEqual([sent, asked.length], [[null], 1]);
  assert.equal(find(drawn, (n) => n.attrs.class === "error"), null);
  assert.equal(find(drawn, (n) => n.tag === "label" && n.kids[0] === "Days without a meal or weight before a seat lapses").kids[1].attrs.value, "14");
});

test("the budget: once the month's free spend reaches it, free uses stop for every account without a seat until the 1st; holders and admins go on", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  env.set({ budget_cents: 1000 });
  // Last month's free spend and this month's spend by holders are not this month's free spend.
  spend(db, "2026-11-30", 50);
  spend(db, "2026-12-06", 50, null);
  spend(db, "2026-12-01", 9.995);
  assert.equal((await estimate(fay)).status, 200, `$9.995 and one estimate's $${ESTIMATE_COST} is under $10`);
  assert.equal((await env.ai(fay)).shared_out, true, "$10.004 is not");
  await refusedEverywhere(env, fay, 429, sharedOut("January 1"));
  const gus = await env.account("Gus");
  assert.deepEqual(await env.ai(gus), {
    per: "month", allowed: 3, used: 0, left: 3, renews_at: "2027-01-01T00:00:00.000Z", shared_out: true, paused: false, note: null, notice: null,
    heading: MONTH_HEADING,
    left_text: "3 of 3 free AI uses left this month.",
    out_text: "This month's free AI uses have run out. They are shared by everyone who uses Snap and Log, and they come back on {date}.",
  });
  assert.equal((await estimate(ivy)).status, 200, "a holder goes on");
  assert.equal((await estimate(ada)).status, 200, "an admin goes on");
  const day = (await ada("GET", "/api/days/2026-12-06")).body;
  assert.equal(day.budget_warning, "This month's free AI budget is spent ($10.00 of $10.00): free uses are stopped for every account without a seat until the 1st (UTC).");
  assert.equal((await fay("GET", "/api/days/2026-12-06")).body.budget_warning, undefined, "only an admin is told");
  const report = (await ada("GET", "/api/admin/program")).body.spend;
  assert.deepEqual([report.calls, report.held_calls, report.held_usd, report.budget_usd, report.unpriced], [2, 0, 0, 10, []]);
  assert.ok(Math.abs(report.usd - (9.995 + ESTIMATE_COST)) < 1e-9);
  // A higher budget lets them in again at once; so does the 1st.
  env.set({ budget_cents: 2000 });
  assert.equal((await estimate(fay)).status, 200);
  env.set({ budget_cents: 1000 });
  env.setClock("2027-01-01T00:00:00Z");
  assert.equal((await estimate(gus)).status, 200);
});

test("the race at the last free use: 20 requests at once make exactly one call, for an account without a seat and for a holder", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const fay = await env.account("Fay");
  for (const go of useKinds(fay).slice(0, 2)) assert.equal((await go()).status, 200);
  env.set({ seat_daily: 3 });
  for (const go of useKinds(ivy).slice(0, 2)) assert.equal((await go()).status, 200);
  for (const b of [fay, ivy]) {
    const calls = env.aiCalls();
    const asked = env.called.length;
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => useKinds(b)[i % 3]()));
    const statuses = answers.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, ...Array(19).fill(429)]);
    assert.equal(env.aiCalls(), calls + 1);
    assert.equal(env.called.length, asked + 1);
  }
});

test("the budget race: 20 accounts at once, with room for 3 calls held at the reserve, start exactly 3, and the rest are told to try again shortly", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const analyze = async (input) => {
    await gate;
    return fakeAnalyzer(input);
  };
  const env = await start(t, { analyze });
  env.set({ budget_cents: 45 }); // 3 calls at $0.15 each while their cost is not known
  const people = [];
  for (let i = 0; i < 20; i++) people.push(await env.account(`P${i}`));
  const settled = [];
  const all = people.map((b) => estimate(b).then((r) => (settled.push(r), r)));
  // Every request has either been refused or reached the AI, which holds it until released.
  const deadline = Date.now() + 10_000;
  while (settled.length + env.called.length < 20 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.called.length, 3);
  // What fills the budget is calls still under way, which will soon be counted at what they cost:
  // not "come back on the 1st".
  assert.deepEqual(settled.map((r) => [r.status, r.body]), Array(17).fill([429, { error: `${BUSY} ${BY_HAND}` }]));
  assert.equal((await env.ai(people[19])).shared_out, false);
  const ada = await env.account("Ada", { admin: true });
  // A stand-in that gives no worst case of its own is held at freeCallReserveCents, 15 cents.
  const held = (await ada("GET", "/api/admin/program")).body.spend;
  assert.deepEqual([held.usd, held.held_calls, held.held_usd], [0, 3, 0.45]);
  assert.equal((await ada("GET", "/api/admin/program")).body.warning, null, "not spent: under way");
  release();
  const answers = await Promise.all(all);
  assert.equal(answers.filter((r) => r.status === 200).length, 3);
  // Their real cost is far under the reserve, so there is room again.
  assert.equal((await estimate(people[19])).status, 200);
});

test("the budget cannot be counted: free uses stop with a 503, the admin is told why, holders go on, and they start again by themselves", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  const said = [];
  const error = console.error;
  console.error = (line) => said.push(line);
  try {
    db.exec("ALTER TABLE ai_spend RENAME TO ai_spend_away");
    assert.equal((await env.ai(fay)).paused, true);
    await refusedEverywhere(env, fay, 503, PAUSED);
    assert.equal((await estimate(ivy)).status, 200, "a holder's uses do not read the budget");
    const warning = (await ada("GET", "/api/days/2026-12-06")).body.budget_warning;
    assert.match(warning, /^Free AI uses are stopped for every account without a seat, because ai_spend could not be read \(no such table: ai_spend\)\./);
    assert.match((await ada("GET", "/api/admin/program")).body.spend.fault, /^ai_spend could not be read/);
    db.exec("ALTER TABLE ai_spend_away RENAME TO ai_spend");
    assert.equal((await estimate(fay)).status, 200, "back by itself");
  } finally {
    console.error = error;
  }
  // Said once when it stopped, not at every request.
  assert.equal(said.filter((l) => l.startsWith("Free AI program: free uses are stopped")).length, 1);
});

test("a free call that a fallback model answered is priced, so free uses go on for everyone (Sonnet 5.6 may fall back to Sonnet 5.5 or Sonnet 5)", async (t) => {
  // The note names the model the stand-in says answered, as response.model does after a fallback.
  // "declined" is a call Sonnet 5.6 declined before Sonnet 5.5 answered it, with both attempts, as
  // ask() reads them from usage.iterations.
  const fallbacks = ["claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-4-8"];
  const declined = [
    { model: "claude-sonnet-5-6", input_tokens: 2000, output_tokens: 40 },
    { model: "claude-sonnet-5-5", input_tokens: 2100, output_tokens: 500 },
  ];
  const analyze = async (input) => {
    const answer = await fakeAnalyzer(input);
    if (input.note === "declined") return { ...answer, usage: { ...declined[1], geo: "global", attempts: declined } };
    return fallbacks.includes(input.note) ? { ...answer, usage: { ...answer.usage, model: input.note } } : answer;
  };
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  const gus = await env.account("Gus");
  for (const model of fallbacks) assert.equal((await estimate(eve, model)).status, 200, model);
  assert.equal((await estimate(fay)).status, 200, "the month goes on");
  assert.equal((await estimate(gus, "declined")).status, 200);
  const spent = await spendNow(ada);
  assert.equal(spent.fault, undefined);
  assert.deepEqual(spent.unpriced, []);
  assert.equal(spent.calls, 5, "a declined attempt is spend, not another call");
  const expected = [...fallbacks.map((m) => costUsd(m, 2000, 500)), ...declined.map((a) => costUsd(a.model, a.input_tokens, a.output_tokens))]
    .reduce((sum, usd) => sum + usd, ESTIMATE_COST);
  assert.ok(Math.abs(spent.usd - expected) < 1e-9, `${spent.usd} is ${expected}`);
  assert.equal((await ada("GET", "/api/admin/program")).body.warning, null);
});

test("a model the app is set to call with no price stops free uses before anything is asked: a 503, the admin told which and why; holders and the time before the program go on", async (t) => {
  // As CLAUDE_MODEL=claude-mystery-1 makes it: index.js gives the estimate's model to makeAnalyzer.
  const analyze = makeAnalyzer({ model: "claude-mystery-1", client: claudeAnswering(() => estimateReply("claude-mystery-1")) });
  const before = await start(t, { openSignup: false, analyze });
  assert.equal((await estimate(await before.account("Kim"))).status, 200, "before the program nothing is free, so nothing stops");

  const db = openDb(":memory:");
  invited(db, "Ivy");
  const why = "the app is set to call claude-mystery-1, which has no price in PRICES in server/analyze.js, so what its calls cost cannot be counted";
  const said = await errorsOf(async () => {
    const env = await start(t, { db, analyze });
    const ivy = await env.login("Ivy");
    const ada = await env.account("Ada", { admin: true });
    const fay = await env.account("Fay");
    assert.deepEqual([(await env.ai(fay)).paused, (await env.ai(fay)).out_text], [true, PAUSED]);
    await refusedEverywhere(env, fay, 503, PAUSED);
    assert.equal((await estimate(ivy)).status, 200, "a holder's uses do not read the budget");
    assert.equal((await estimate(ada)).status, 200, "nor do an admin's");
    assert.equal(
      (await ada("GET", "/api/days/2026-12-06")).body.budget_warning,
      `Free AI uses are stopped for every account without a seat, because ${why}. Add its price there, or set CLAUDE_MODEL to a model that has one, and restart the app.`,
    );
    assert.equal((await ada("GET", "/api/admin/program")).body.spend.fault, why);
  });
  assert.deepEqual(said.filter((l) => l.startsWith("Free AI program: free uses are stopped")), [`Free AI program: free uses are stopped, because ${why}.`], "said once");
});

test("a free call answered by a model nobody set the app to call, with no known price, is counted at the highest prices known; free uses go on, and the admin is told", async (t) => {
  // The app is set to call Sonnet 5.6 (and names Sonnet 5.5 and Sonnet 5 as its fallbacks), all priced.
  const analyze = Object.assign(
    async (input) => ({ ...(await fakeAnalyzer(input)), usage: { model: "claude-mystery-1", input_tokens: 2000, output_tokens: 500, geo: "global" } }),
    { worstUsd: fakeAnalyzer.worstUsd, models: fakeAnalyzer.models },
  );
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  env.set({ budget_cents: 4 });
  assert.equal((await estimate(eve)).status, 200);
  const report = (await ada("GET", "/api/admin/program")).body;
  assert.equal(report.spend.fault, undefined, "the month does not stop for want of a price");
  assert.deepEqual(report.spend.unpriced, ["claude-mystery-1"]);
  // The highest prices known are Fable 5.1's and Fable 5's, $10 and $50 a million tokens: 4.5 cents,
  // which reaches the 4-cent budget where Sonnet 5.6's own price, 0.9 cents, would not.
  assert.ok(Math.abs(report.spend.usd - costUsd("claude-fable-5", 2000, 500)) < 1e-9, String(report.spend.usd));
  assert.match(report.warning, /^This month's free AI budget is spent/);
  assert.match(
    report.warning,
    / This month's free uses include calls answered by a model the app has no price for \(claude-mystery-1\)\. They are counted at the highest prices it knows, \$10\.00 a million input tokens and \$50\.00 a million output tokens \(1\.1 times those unless the answer ran under global routing\); add the model's price to PRICES in server\/analyze\.js\.$/,
  );
  assert.equal((await ada("GET", "/api/days/2026-12-06")).body.budget_warning, report.warning);
  assert.deepEqual((await estimate(fay)).body, { error: `${sharedOut("January 1")} ${BY_HAND}` });
  env.set({ budget_cents: 10000 });
  assert.equal((await estimate(fay)).status, 200, "an admin can raise the budget past it");
});

test("a request the API rejected with a 4xx holds nothing of the budget: three photos it could not read leave a 45-cent budget open", async (t) => {
  const claude = claudeAnswering(() => apiError(400, "invalid_request_error", "Could not process image"));
  const env = await start(t, { analyze: makeAnalyzer({ client: claude }) });
  env.set({ budget_cents: 45 });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  await quiet(async () => {
    for (let i = 0; i < 3; i++) assert.equal((await eve("POST", "/api/analyze", { image: PHOTO })).status, 400);
    assert.equal((await env.ai(fay)).shared_out, false);
    assert.equal((await estimate(fay)).status, 400, "Fay is let through to the AI, not refused at the budget");
    const spent = await spendNow(ada);
    assert.deepEqual([spent.usd, spent.held_calls, spent.held_usd], [0, 0, 0]);
  });
  assert.equal((await env.ai(eve)).left, 0, "each was still one of Eve's uses");
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE held_at IS NOT NULL").get().n, 0, "no hold, so no start of one kept");
});

test("a request the API answered with a 5xx holds nothing of the budget and is not a use: the API's own failure costs nobody one", async (t) => {
  const claude = claudeAnswering(() => apiError(529, "overloaded_error", "Overloaded"));
  const env = await start(t, { analyze: makeAnalyzer({ client: claude }) });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  await quiet(async () => {
    for (let i = 0; i < 4; i++) assert.deepEqual((await estimate(eve)).body, { error: "The AI had a problem. Try again." });
  });
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls, spent.held_usd], [0, 0, 0]);
  assert.deepEqual([(await env.ai(eve)).used, (await env.ai(eve)).left], [0, 3]);
});

test("as the terms say, a request the API cannot use is a use (a 400, a 413, another 4xx marked invalid_request_error), and one it turns away whatever was sent is not (a 404, a 409, a 422): none holds anything (#283)", async (t) => {
  let reply;
  const env = await start(t, { analyze: makeAnalyzer({ client: claudeAnswering(() => reply) }) });
  env.set({ free_monthly: 10 });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const cases = [
    // What was sent, refused: "a request the AI service refuses because it cannot use what was sent".
    // Anthropic's errors page says invalid_request_error may come with a 4xx it does not list.
    [apiError(400, "invalid_request_error", "Could not process image"), 400, true],
    [apiError(413, "request_too_large", "Request exceeds the maximum size"), 502, true],
    [apiError(422, "invalid_request_error", "Unprocessable"), 502, true],
    // Refused whatever was sent: the model is not available to the account, a conflict, and a status
    // Anthropic's errors page does not list ("will not take the app's requests", "a fault of its own").
    [apiError(404, "not_found_error", "model: claude-sonnet-5-6"), 502, false],
    [apiError(409, "conflict_error", "Conflict"), 502, false],
    [apiError(422, "unprocessable_entity_error", "Unprocessable"), 502, false],
  ];
  let used = 0;
  await quiet(async () => {
    for (const [answer, status, counts] of cases) {
      reply = answer;
      assert.equal((await estimate(eve)).status, status, String(answer.status));
      if (counts) used += 1;
      assert.equal((await env.ai(eve)).used, used, `${answer.status} ${counts ? "is" : "is not"} a use`);
    }
  });
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls, spent.held_usd], [0, 0, 0], "an error status carries no usage, so none holds");
});

test("serving guesses that time out hold only their own worst case: 300 of them hold well under a dollar", async (t) => {
  const guessServing = makeServingGuesser({ client: claudeAnswering(() => Promise.reject(new TypeError("Request timed out."))) });
  const env = await start(t, { guessServing });
  env.set({ budget_cents: 100 }); // $1, which 300 calls held at 15 cents each would hold 45 times over
  const ada = await env.account("Ada", { admin: true });
  await quiet(async () => {
    for (let a = 0; a < 10; a++) {
      const b = await env.account(`G${a}`);
      for (let i = 0; i < 30; i++) assert.equal((await b("POST", servingGuessUrl(env.db))).status, 502);
    }
  });
  const each = guessServing.worstUsd({ name: "Cookies", brand: "Acme", kcalPer100g: 480 });
  assert.ok(each < 0.002, `Haiku, no fallback, no retry, 1,000 tokens out at most: ${each}`);
  const spent = await spendNow(ada);
  assert.equal(spent.held_calls, 300);
  assert.ok(Math.abs(spent.held_usd - 300 * each) < 300e-6, `${spent.held_usd}`);
  assert.ok(spent.held_usd < 0.6);
  assert.equal((await estimate(await env.account("Fay"))).status, 200, "the budget is open");
});

test("an estimate that timed out, or lost its connection, is held at its own worst case until the month ends, and is one of the account's uses", async (t) => {
  let failure = new TypeError("Request timed out.");
  const analyze = makeAnalyzer({ client: claudeAnswering(() => Promise.reject(failure)) });
  const env = await start(t, { analyze, at: Date.parse("2026-12-31T12:00:00Z") });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  const each = analyze.worstUsd({ mediaType: null, base64: null, note: "a bowl of rice", weightG: null });
  // Sonnet 5.6, then Sonnet 5.5 and Sonnet 5 (the models it may fall back to), each up to 4,000 tokens out.
  assert.ok(each > (4000 * (10 + 10 + 10)) / 1e6, String(each));
  await quiet(async () => {
    assert.deepEqual((await estimate(eve)).body, { error: "Could not reach the AI. Check the connection and try again." });
    failure = new TypeError("fetch failed"); // not a timeout: the connection was lost
    assert.equal((await estimate(eve)).status, 502);
  });
  assert.equal((await env.ai(eve)).used, 2, "each holds its worst case, so each is a use: one account can hold at most 3 calls' worth");
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls], [0, 2], "neither is known not to have been billed");
  assert.ok(Math.abs(spent.held_usd - 2 * each) < 2e-6, `${spent.held_usd} is twice ${each}`);
  env.set({ budget_cents: Math.floor(2 * each * 100) });
  assert.deepEqual((await estimate(fay)).body, { error: `${sharedOut("January 1")} ${BY_HAND}` });
  env.setClock("2027-01-01T00:00:00Z");
  assert.equal((await spendNow(ada)).held_calls, 0, "December's are not January's");
  assert.equal((await quiet(() => estimate(fay))).status, 502, "Fay is let through to the AI");
});

test("a total outage: one account is refused after its 3 free uses and holds about $2.15 at most; another is still let through, and answered once the AI is back", async (t) => {
  let down = true;
  const analyze = makeAnalyzer({ client: claudeAnswering(() => (down ? lostConnection() : estimateReply())) });
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const answers = [];
  await quiet(async () => {
    for (let i = 0; i < 6; i++) answers.push(await estimate(eve));
  });
  assert.deepEqual(answers.map((r) => r.status), [502, 502, 502, 429, 429, 429]);
  assert.deepEqual(answers[3].body, { error: `${monthOut("January 1")} ${BY_HAND}` });
  const spent = await spendNow(ada);
  assert.equal(spent.held_calls, 3);
  assert.ok(spent.held_usd < 2.2, String(spent.held_usd));
  // With the app's own client, which may send each request 3 times, the dearest 3 calls one account
  // can make hold about $2.15, at the US-only rate: a photo with the longest note (3 bytes a
  // character, the most one UTF-16 unit takes), the longest food, a label with its front.
  const photo = { mediaType: "image/jpeg", base64: "/9j/" };
  const dearest = Math.max(
    makeAnalyzer().worstUsd({ ...photo, note: "€".repeat(2000), weightG: 500 }),
    makeFoodLookup().worstUsd({ food: "€".repeat(200) }),
    makeLabelReader().worstUsd({ label: photo, front: photo }),
  );
  assert.ok(3 * dearest < 2.2, `3 x ${dearest}`);
  down = false;
  const fay = await env.account("Fay");
  assert.equal((await estimate(fay)).status, 200, "the budget is still open to everyone else");
});

test("the admin lets go of held calls that began over an hour ago and are over; they stay the accounts' uses, and a call still under way is kept", async (t) => {
  let finish;
  const gate = new Promise((resolve) => (finish = resolve));
  const lost = makeAnalyzer({ client: claudeAnswering(lostConnection) });
  // "wait" stays under way until the test lets it answer.
  const analyze = Object.assign(async (input) => (input.note === "wait" ? (await gate, fakeAnalyzer(input)) : lost(input)), {
    worstUsd: lost.worstUsd, models: lost.models,
  });
  const db = openDb(":memory:");
  const env = await start(t, { db, analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  const each = lost.worstUsd({ mediaType: null, base64: null, note: "rice", weightG: null });
  await quiet(async () => {
    for (let i = 0; i < 2; i++) assert.equal((await estimate(eve, "rice")).status, 502);
  });
  const waiting = estimate(fay, "wait");
  while (env.called.length < 3) await new Promise((r) => setTimeout(r, 5)); // Fay's has reached the AI
  // One a process before this one left under way when it stopped: it holds, and its start is kept.
  db.prepare("INSERT INTO ai_calls (user_id, utc_day, started, free, reserve_microusd, held_at) VALUES (?, '2026-12-06', ?, 1, 250000, ?)").run(
    fay.id, Math.floor(env.now() / 1000), Math.floor(env.now() / 1000),
  );
  const held = (r) => [r.spend.held_calls, Math.round(r.spend.held_usd * 1e6), r.spend.releasable_calls, Math.round(r.spend.releasable_usd * 1e6)];
  const micro = Math.ceil(each * 1e6);
  let r = (await ada("GET", "/api/admin/program")).body;
  assert.deepEqual(held(r), [4, 3 * micro + 250000, 0, 0]);
  assert.equal(r.spend.release_minutes, 60);

  env.tick(60 * 60 * SECOND); // an hour to the second: not over an hour
  r = (await ada("POST", "/api/admin/held/release")).body;
  assert.deepEqual([...held(r), r.released], [4, 3 * micro + 250000, 0, 0, { calls: 0, usd: 0 }]);

  env.tick(SECOND);
  assert.deepEqual(held((await ada("GET", "/api/admin/program")).body), [4, 3 * micro + 250000, 3, 2 * micro + 250000]);
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    r = (await ada("POST", "/api/admin/held/release")).body;
  } finally {
    console.log = log;
  }
  assert.deepEqual(r.released, { calls: 3, usd: (2 * micro + 250000) / 1e6 });
  assert.deepEqual(held(r), [1, micro, 0, 0], "the call still under way in this process is kept, however old");
  assert.ok(said.some((l) => l.startsWith(`Free AI program: admin ${ada.id} let go of 3 held free calls ($`)), said.join("\n"));
  assert.deepEqual([r.spend.usd, (await env.ai(eve)).used, (await env.ai(fay)).used], [0, 2, 2], "nothing spent, and every one still a use");

  finish();
  assert.equal((await waiting).status, 200);
  assert.deepEqual(held((await ada("GET", "/api/admin/program")).body), [0, 0, 0, 0]);
  assert.ok((await spendNow(ada)).usd > 0, "its cost, once known, is counted");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE held_at IS NOT NULL").get().n, 0, "a hold's start is kept only while it holds");
});

test("a free use whose cost could not be added to ai_spend is still counted against the budget, and the admin is told", async (t) => {
  const env = await start(t);
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  env.set({ budget_cents: 1 });
  spend(env.db, "2026-12-06", 0.005); // the first estimate is let through on half a cent spent; its 0.9 cents spend the budget
  env.db.exec("CREATE TRIGGER no_room BEFORE INSERT ON ai_spend BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  const error = console.error;
  console.error = () => {};
  try {
    assert.equal((await estimate(fay)).status, 200, "the person's answer is not lost");
  } finally {
    console.error = error;
  }
  assert.equal((await env.ai(fay)).shared_out, true);
  assert.equal((await estimate(fay)).status, 429);
  assert.match(
    (await ada("GET", "/api/days/2026-12-06")).body.budget_warning,
    /1 free AI uses this month \(about \$0\.01\) could not be written to ai_spend\. The budget counts them only until the app restarts\.$/,
  );
});

test("spend that reaches the budget exactly has spent it: the month's refusal, not 'try again shortly'", async (t) => {
  const env = await start(t);
  const fay = await env.account("Fay");
  env.set({ budget_cents: 100 });
  spend(env.db, "2026-12-06", 1); // 250,000 Opus 5.5 input tokens: $1.00 to the cent
  assert.equal((await env.ai(fay)).shared_out, true);
  assert.deepEqual((await estimate(fay)).body, { error: `${sharedOut("January 1")} ${BY_HAND}` });
});

test("at the turn of a month a free call still under way from the last is not this month's: with this month's budget spent, the refusal says so", async (t) => {
  let finish;
  const gate = new Promise((resolve) => (finish = resolve));
  const analyze = Object.assign(async (input) => (await gate, fakeAnalyzer(input)), { worstUsd: fakeAnalyzer.worstUsd, models: fakeAnalyzer.models });
  const env = await start(t, { analyze, at: Date.parse("2026-12-31T23:59:50Z") });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  const waiting = estimate(eve);
  while (env.called.length < 1) await new Promise((r) => setTimeout(r, 5)); // Eve's call has reached the AI
  env.setClock("2027-01-01T00:00:10Z");
  env.set({ budget_cents: 100 });
  spend(env.db, "2027-01-01", 1.5); // January's spend is past January's budget
  assert.deepEqual((await estimate(fay)).body, { error: `${sharedOut("February 1")} ${BY_HAND}` });
  finish();
  assert.equal((await waiting).status, 200);
});

test("an answer that ran in the US only costs 1.1 times as much, and the budget counts it so, as it does one that names a geo the app does not know or none; global routing, and Haiku 4.5 anywhere, are the list price", async (t) => {
  let reply = {};
  const analyze = makeAnalyzer({ client: claudeAnswering(() => estimateReply(reply.model, { input_tokens: 10_000, output_tokens: 1000, inference_geo: reply.geo })) });
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  // 10,000 tokens in and 1,000 out: Opus 5.5 at $4 and $20 a million, Opus 4.6 at $5 and $25, Haiku 4.5 at $1 and $5.
  const cases = [
    ["claude-opus-5-5", "us", 1.1 * 0.06],
    ["claude-opus-5-5", "global", 0.06],
    ["claude-opus-5-5", "eu", 1.1 * 0.06],
    ["claude-opus-5-5", undefined, 1.1 * 0.06],
    ["claude-opus-5-5", null, 1.1 * 0.06],
    ["claude-opus-4-6", "us", 1.1 * 0.075],
    ["claude-haiku-4-5", "us", 0.015],
    ["claude-haiku-4-5-20251001", "eu", 0.015],
  ];
  let before = 0;
  for (const [i, [model, geo, usd]] of cases.entries()) {
    reply = { model, geo };
    assert.equal((await estimate(await env.account(`P${i}`))).status, 200);
    const now = (await spendNow(ada)).usd;
    assert.ok(Math.abs(now - before - usd) < 1e-9, `${model} in ${geo}: ${now - before} is not ${usd}`);
    before = now;
  }
  assert.deepEqual(
    env.db.prepare("SELECT geo FROM ai_spend ORDER BY id").all().map((r) => r.geo),
    ["us", "global", "eu", null, null, "us", "us", "eu"],
    "ai_spend keeps where each said it ran",
  );
  // An answer whose ai_spend rows cannot be written is counted in memory at the rate for where it ran.
  env.db.exec("CREATE TRIGGER no_room BEFORE INSERT ON ai_spend BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  for (const [geo, usd] of [["global", 0.06], ["us", 1.1 * 0.06]]) {
    reply = { model: "claude-opus-5-5", geo };
    await quiet(async () => assert.equal((await estimate(await env.account(`Unwritten ${geo}`))).status, 200));
    const now = (await spendNow(ada)).usd;
    assert.ok(Math.abs(now - before - usd) < 1e-9, `not written, in ${geo}: ${now - before} is not ${usd}`);
    before = now;
  }
  // The worst case a call holds is 1.1 times the list price, since where it will run is not known before the answer.
  const listed = makeAnalyzer({ client: claudeAnswering(() => estimateReply()) });
  assert.ok(Math.abs(analyze.worstUsd({ note: "rice" }) - listed.worstUsd({ note: "rice" })) < 1e-12);
});

test("a call that never left the server holds nothing and is not a use: in an outage where the API's address is refused or not found, nobody loses a use and the budget stays open", async (t) => {
  // Refused for real, on each of two tries: nothing listens on this port.
  const port = await closedPort();
  const refused = makeAnalyzer({ client: new Anthropic({ apiKey: "test-key", baseURL: `http://127.0.0.1:${port}`, maxRetries: 1 }) });
  const env = await start(t, { analyze: refused });
  env.set({ budget_cents: 100 }); // under one estimate's worst case: one held call would spend it
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  await quiet(async () => {
    for (let i = 0; i < 4; i++) assert.deepEqual((await estimate(eve)).body, { error: "Could not reach the AI. Check the connection and try again." });
    assert.equal((await estimate(fay)).status, 502, "Fay is let through to the AI, not told the month's uses have run out");
  });
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls, spent.held_usd], [0, 0, 0]);
  assert.deepEqual([(await env.ai(eve)).used, (await env.ai(eve)).left], [0, 3]);
});

test("a call is let go of only when every try of it failed before a byte was sent: a host not found, a connect that timed out; a try that may have reached the API keeps it held and a use", async (t) => {
  let tries = [];
  const sent = [];
  const client = new Anthropic({
    apiKey: "test-key", maxRetries: 1, timeout: 300,
    fetch: async (url, init) => {
      const next = tries.shift();
      sent.push(next);
      return next(init);
    },
  });
  // A try that waits for an answer until the SDK stops waiting (its own timeout, 300 ms here).
  const untilTheSdkGivesUp = (init) =>
    new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError"))));
  const env = await start(t, { analyze: makeAnalyzer({ client }) });
  const ada = await env.account("Ada", { admin: true });
  const refusedHere = () => failedWith("ECONNREFUSED", "connect");
  const cases = [
    // Never sent: no address for the host; undici's connect timeout, which covers the TLS handshake
    // (the SDK calls this a timeout); a host with two addresses, both refused (an AggregateError).
    ["not found", [() => Promise.reject(failedWith("ENOTFOUND", "getaddrinfo")), () => Promise.reject(failedWith("EAI_AGAIN", "getaddrinfo"))], false],
    ["connect timed out", [() => Promise.reject(failedWith("UND_ERR_CONNECT_TIMEOUT")), () => Promise.reject(failedWith("ETIMEDOUT", "connect"))], false],
    [
      "both addresses refused",
      Array(2).fill(() => Promise.reject(new TypeError("fetch failed", { cause: new AggregateError([refusedHere().cause, refusedHere().cause]) }))),
      false,
    ],
    // May have reached the API: the connection closed after it was made, on either try.
    ["refused, then closed", [() => Promise.reject(refusedHere()), () => Promise.reject(failedWith("UND_ERR_SOCKET"))], true],
    ["closed, then a 529", [() => Promise.reject(failedWith("UND_ERR_SOCKET")), () => apiError(529, "overloaded_error", "Overloaded")], true],
    ["reset while reading", [() => Promise.reject(refusedHere()), () => Promise.reject(failedWith("ECONNRESET", "read"))], true],
    // A host with two addresses, one refused and one whose failure says nothing of where it happened.
    [
      "one address refused, one unknown",
      Array(2).fill(() => Promise.reject(new TypeError("fetch failed", { cause: new AggregateError([refusedHere().cause, new Error("other side closed")]) }))),
      true,
    ],
    // The SDK stopped waiting (the model may have run), then the API was overloaded.
    ["the SDK's own timeout, then a 529", [untilTheSdkGivesUp, () => apiError(529, "overloaded_error", "Overloaded")], true],
  ];
  let held = 0;
  for (const [i, [what, list, kept]] of cases.entries()) {
    tries = [...list];
    const b = await env.account(`Try${i}`);
    assert.equal((await quiet(() => estimate(b))).status, 502, what);
    assert.equal(tries.length, 0, `${what}: both tries were made`);
    if (kept) held += 1;
    assert.equal((await spendNow(ada)).held_calls, held, what);
    assert.equal((await env.ai(b)).used, kept ? 1 : 0, what);
  }
});

test("an answer whose token counts cannot be believed is counted at its call's own worst case, which the admin is told of and may let go of: it never locks the month", async (t) => {
  let usage = {};
  const analyze = makeAnalyzer({ client: claudeAnswering(() => estimateReply(undefined, usage)) });
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const each = Math.ceil(analyze.worstUsd({ mediaType: null, base64: null, note: "a bowl of rice", weightG: null }) * 1e6) / 1e6;
  // Counts no API sends, and one more than the call could cost at its most.
  const bad = [
    { input_tokens: 1e300 }, { input_tokens: -3 }, { output_tokens: 12.5 }, { output_tokens: null }, { input_tokens: "1e3" },
    { output_tokens: 3_000_000 }, { iterations: [null] }, { iterations: "two" },
  ];
  const said = await errorsOf(async () => {
    for (const [i, counts] of bad.entries()) {
      usage = counts;
      assert.equal((await estimate(await env.account(`P${i}`))).status, 200, `${JSON.stringify(counts)}: the person has the answer`);
    }
  });
  assert.equal(said.filter((l) => / the answer's token counts could not be read /.test(l)).length, bad.length, said.join("\n"));
  let r = (await ada("GET", "/api/admin/program")).body;
  assert.deepEqual([r.spend.usd, r.spend.held_calls], [0, bad.length], "none is spend; each holds");
  assert.ok(Math.abs(r.spend.held_usd - bad.length * each) < 1e-9, `${r.spend.held_usd}`);
  assert.equal(
    r.warning,
    `${bad.length} free AI calls this month were answered with token counts the app could not read or believe. Each is counted at the most it could have cost ` +
      `($${(bad.length * each).toFixed(2)} in all) until the month ends or you let go of it; the log names the counts.`,
  );
  // Whole numbers sent as strings are read as the numbers.
  usage = { input_tokens: "2000", output_tokens: "500" };
  assert.equal((await estimate(await env.account("Strings"))).status, 200);
  assert.ok(Math.abs((await spendNow(ada)).usd - ESTIMATE_COST) < 1e-9);
  // The admin may let them go, as any held call, once they are over an hour old.
  env.tick(61 * 60 * SECOND);
  r = (await ada("POST", "/api/admin/held/release")).body;
  assert.deepEqual([r.released.calls, r.spend.held_calls, r.warning], [bad.length, 0, null]);
});

test("an answer after a fallback whose attempts' counts cannot be believed is held at the call's worst case, never spend: the month stays open (#283)", async (t) => {
  let usage = {};
  const analyze = makeAnalyzer({ model: "claude-opus-5-5", client: claudeAnswering(() => estimateReply("claude-opus-5", usage)) });
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const each = Math.ceil(analyze.worstUsd({ mediaType: null, base64: null, note: "a bowl of rice", weightG: null }) * 1e6) / 1e6;
  // Opus 5.5 declined and Opus 5 answered. The top-level counts are the answer's own and believable;
  // the first attempt's input would cost millions of dollars.
  usage = {
    iterations: [
      { model: "claude-opus-5-5", input_tokens: 9e12, output_tokens: 10 },
      { model: "claude-opus-5", input_tokens: 2000, output_tokens: 500 },
    ],
  };
  const said = await errorsOf(async () => assert.equal((await estimate(eve)).status, 200, "the person has the answer"));
  assert.equal(said.filter((l) => / the answer's token counts could not be read /.test(l)).length, 1, said.join("\n"));
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls], [0, 1], "not spend: held");
  assert.ok(Math.abs(spent.held_usd - each) < 1e-9, `${spent.held_usd} is the call's worst case, ${each}`);
  // The same attempts with believable counts are spend, at each attempt's own model's price.
  usage = {
    iterations: [
      { model: "claude-opus-5-5", input_tokens: 2000, output_tokens: 10 },
      { model: "claude-opus-5", input_tokens: 2000, output_tokens: 500 },
    ],
  };
  const fay = await env.account("Fay");
  assert.equal((await estimate(fay)).status, 200, "the month is still open to everyone else");
  const usd = costUsd("claude-opus-5-5", 2000, 10) + costUsd("claude-opus-5", 2000, 500);
  assert.ok(Math.abs((await spendNow(ada)).usd - usd) < 1e-6, `${(await spendNow(ada)).usd} is ${usd}`);
});

test("a call answered 200 whose body was cut off on the way was billed: it stays held at its worst case and is a use (#283)", async (t) => {
  // The API's 200 and its headers arrive, then the connection ends partway through the body.
  const cutOff = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":"msg_test","type":"message","role":"assis'));
          controller.error(new TypeError("terminated"));
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const analyze = makeAnalyzer({ client: claudeAnswering(cutOff) });
  const env = await start(t, { analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const each = Math.ceil(analyze.worstUsd({ mediaType: null, base64: null, note: "a bowl of rice", weightG: null }) * 1e6) / 1e6;
  assert.notEqual((await quiet(() => estimate(eve))).status, 200);
  assert.equal((await env.ai(eve)).used, 1, "a use");
  const spent = await spendNow(ada);
  assert.deepEqual([spent.usd, spent.held_calls], [0, 1], "held, not let go");
  assert.ok(Math.abs(spent.held_usd - each) < 1e-6, `${spent.held_usd} is the call's worst case, ${each}`);
});

test("before the program starts, a set model with no price is logged as what will happen once it starts, not as free uses stopped", async (t) => {
  const analyze = makeAnalyzer({ model: "claude-mystery-1", client: claudeAnswering(() => estimateReply("claude-mystery-1")) });
  const said = await errorsOf(async () => {
    const env = await start(t, { openSignup: false, analyze });
    const ada = await env.account("Ada", { admin: true });
    const kim = await env.account("Kim");
    assert.equal((await ada("GET", "/api/admin/program")).status, 200);
    assert.equal((await estimate(kim)).status, 200);
  });
  assert.deepEqual(said.filter((l) => l.startsWith("Free AI program:")), [
    "Free AI program: not started, so nothing is stopped; once it starts, free uses stop for as long as this lasts: the app is set to call claude-mystery-1, " +
      "which has no price in PRICES in server/analyze.js, so what its calls cost cannot be counted.",
  ]);
});

// An app of its own in a thread of its own, over the database file workerData.file, as the second
// process of a deploy's overlap is (docs/accounts-and-sign-in.md): the stand-in AI, the real clock.
// It posts its port, and stops when it is sent anything.
const APP_THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const [{ createApp }, { openDb }, ai] = await Promise.all(workerData.modules.map((m) => import(m)));
  const db = openDb(workerData.file);
  const app = createApp({
    db, openSignup: true, familyCode: "pancakes", publicUrl: "https://app.example", signupsPerDay: 1000, signupsPerVisitor: 1000,
    analyze: ai.fakeAnalyzer, lookupFood: ai.fakeFoodLookup, readLabel: ai.fakeLabelReader, guessServing: ai.fakeServingGuesser,
    lookupBarcode: async () => null, mail: { send: async () => ({ id: "m" }) }, mailTickMs: 86400000, seatTickMs: 86400000,
  });
  console.log = () => {};
  const server = app.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
  parentPort.once("message", () => {
    app.locals.stopMail();
    app.locals.stopSeats();
    server.closeAllConnections();
    server.close(() => {
      db.close();
      parentPort.close();
    });
  });
})();
`;
/** The 1st of the next UTC month by the real clock, as the app's messages write it ("January 1"). */
function onFirst() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}
async function appThread(file) {
  const modules = ["../server/app.js", "../server/db.js", "../server/analyze.js"].map((m) => new URL(m, import.meta.url).href);
  const worker = new Worker(APP_THREAD, { eval: true, workerData: { file, modules } });
  const port = await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise((resolve) => (worker.once("exit", resolve), worker.postMessage("stop"))),
  };
}

test("two app processes on one database, as in a deploy's overlap: estimates sent to both at once give each account its 3 free uses and no more", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "free-ai-overlap-"));
  const file = join(dir, "calories.db");
  const db = openDb(file);
  const apps = [await appThread(file), await appThread(file)]; // the first start launches the program
  t.after(async () => {
    for (const a of apps) await a.stop();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const answered = [];
  const refusals = new Set();
  for (let n = 0; n < 6; n++) {
    invited(db, `P${n}`); // made after the launch: no seat
    const [a, b] = apps.map((x) => browserAt(x.base));
    for (const x of [a, b]) assert.equal((await x("POST", "/api/login", { name: `P${n}`, password: PASSWORD })).status, 200);
    const answers = await Promise.all(Array.from({ length: 16 }, (_, i) => estimate(i % 2 ? a : b)));
    answered.push(answers.filter((r) => r.status === 200).length);
    for (const r of answers.filter((r) => r.status !== 200)) refusals.add(`${r.status} ${JSON.stringify(r.body)}`);
  }
  assert.deepEqual(answered, Array(6).fill(3));
  // Each other request is refused as it would be by one process, never failed by the other's lock.
  assert.deepEqual([...refusals], [`429 ${JSON.stringify({ error: `${monthOut(onFirst())} ${BY_HAND}` })}`]);
  assert.deepEqual(
    db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE free = 1 AND unanswered IS NULL GROUP BY user_id").all().map((r) => r.n),
    Array(6).fill(3),
  );
});

test("another process holding the database's write lock past busy_timeout: an AI call is told to try again (503), and nothing is written or asked (#283)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "free-ai-locked-"));
  const file = join(dir, "calories.db");
  const db = openDb(file);
  const other = openDb(file); // the other process of a deploy's overlap
  const env = await start(t, { db });
  t.after(() => {
    other.close();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const eve = await env.account("Eve");
  const guess = servingGuessUrl(env.db);
  // openDb waits 5 s for the lock (busy_timeout); a fifth of a second here, so the test does not.
  db.exec("PRAGMA busy_timeout = 200");
  other.exec("BEGIN IMMEDIATE");
  const otherwise = [BY_HAND, "Enter the calories from the label.", "Enter the label's numbers by hand."];
  const said = await errorsOf(async () => {
    const kinds = useKinds(eve);
    for (let i = 0; i < kinds.length; i++) {
      const r = await kinds[i]();
      assert.deepEqual([r.status, r.body], [503, { error: `The server is busy. Try again in a few seconds. ${otherwise[i]}` }]);
    }
    assert.equal((await eve("POST", guess)).status, 503, "the serving guess too");
  });
  other.exec("ROLLBACK");
  assert.deepEqual([env.aiCalls(), env.called.length], [0, 0], "nothing was written, and the AI was asked nothing");
  assert.equal(said.filter((l) => l.startsWith("AI call refused: the database stayed locked")).length, 4, said.join("\n"));
  assert.deepEqual([(await estimate(eve)).status, (await env.ai(eve)).used], [200, 1], "once the lock is let go, the next is answered");
});

// ---------- when the host stops the process (SIGTERM; #283) ----------

/** An estimate stand-in that waits at the AI until `finish()`; `arrived` resolves once it is there. */
function heldAtTheAi() {
  let arrive, finish;
  const arrived = new Promise((resolve) => (arrive = resolve));
  const gate = new Promise((resolve) => (finish = resolve));
  const analyze = Object.assign(
    async (input) => {
      arrive();
      await gate;
      return fakeAnalyzer(input);
    },
    { worstUsd: fakeAnalyzer.worstUsd, models: fakeAnalyzer.models },
  );
  return { analyze, arrived, finish };
}
/** makeShutdown for `env`'s server, with its exit and its log kept for the test. */
function shutdownOf(env, waitMs) {
  const out = { exits: [], lines: [] };
  out.stop = makeShutdown({
    server: env.server, stopAiCalls: env.app.locals.stopAiCalls, waitMs,
    exit: (code) => out.exits.push(code),
    log: { log: (line) => out.lines.push(line), error: (line) => out.lines.push(`error: ${line}`) },
  });
  return out;
}

test("once the process is stopping, every AI call is refused with a 503 before anything is written or asked; the one under way ends as always and is counted at its cost (#283)", async (t) => {
  const ai = heldAtTheAi();
  const env = await start(t, { analyze: ai.analyze });
  const ada = await env.account("Ada", { admin: true });
  const eve = await env.account("Eve");
  const fay = await env.account("Fay");
  const guess = servingGuessUrl(env.db);
  const answer = estimate(eve);
  await ai.arrived;
  const { underWay, ended } = env.app.locals.stopAiCalls(60_000);
  assert.deepEqual(underWay, [env.db.prepare("SELECT id FROM ai_calls").get().id]);
  const before = { calls: env.aiCalls(), asked: env.called.length };
  const otherwise = [BY_HAND, "Enter the calories from the label.", "Enter the label's numbers by hand."];
  const kinds = useKinds(fay);
  for (let i = 0; i < kinds.length; i++) {
    const r = await kinds[i]();
    assert.deepEqual([r.status, r.body], [503, { error: `The server is restarting. Try again in a minute. ${otherwise[i]}` }]);
  }
  assert.equal((await fay("POST", guess)).status, 503, "the serving guess too");
  assert.deepEqual({ calls: env.aiCalls(), asked: env.called.length }, before, "nothing was written, and the AI was asked nothing");
  ai.finish();
  assert.equal((await answer).status, 200, "the call under way is answered");
  assert.deepEqual(await ended, [], "none is left under way");
  const spent = await spendNow(ada);
  assert.deepEqual([spent.held_calls, spent.held_usd], [0, 0], "nothing is held");
  assert.ok(Math.abs(spent.usd - ESTIMATE_COST) < 1e-9, `${spent.usd} is what the call cost`);
});

test("on SIGTERM the server waits for the AI call under way, lets its answer reach the person, then exits; a second SIGTERM changes nothing (#283)", async (t) => {
  const ai = heldAtTheAi();
  const env = await start(t, { analyze: ai.analyze });
  const eve = await env.account("Eve");
  const down = shutdownOf(env, 60_000);
  const answer = estimate(eve);
  await ai.arrived;
  const stopped = down.stop("SIGTERM");
  assert.equal(down.stop("SIGTERM"), stopped, "the second waits on the first");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(down.exits, [], "not while the call is under way");
  assert.equal(env.server.listening, false, "no new connection is taken");
  ai.finish();
  const r = await answer;
  await stopped;
  assert.equal(r.status, 200, "the answer reached the person");
  assert.deepEqual(down.exits, [0]);
  assert.deepEqual(down.lines, [
    "SIGTERM: stopping. No new AI call is taken; waiting up to 60 s for the 1 under way.",
    "Stopped: every AI call under way ended.",
  ]);
});

test("on SIGTERM with no AI call under way the server exits at once; with one that outlasts the wait, it exits when the wait is over and logs the call left held (#283)", async (t) => {
  const ai = heldAtTheAi();
  const env = await start(t, { analyze: ai.analyze });
  const eve = await env.account("Eve");
  const idle = shutdownOf(env, 60_000);
  await idle.stop("SIGTERM");
  assert.deepEqual(idle.exits, [0]);
  assert.deepEqual(idle.lines, ["SIGTERM: stopping. No new AI call is taken; none is under way.", "Stopped: no AI call was under way."]);

  const other = await start(t, { analyze: ai.analyze });
  const fay = await other.account("Fay");
  const late = shutdownOf(other, 300);
  const answer = estimate(fay);
  await ai.arrived;
  const id = other.db.prepare("SELECT id FROM ai_calls").get().id;
  const began = Date.now();
  await late.stop("SIGTERM");
  assert.ok(Date.now() - began >= 290, `waited ${Date.now() - began} ms`);
  assert.deepEqual(late.exits, [0]);
  assert.deepEqual(late.lines, [
    "SIGTERM: stopping. No new AI call is taken; waiting up to 0.3 s for the 1 under way.",
    `error: Stopping with 1 AI call still under way after 0.3 s (ai_calls ${id}): a free one stays held at its worst case, ` +
      "and one of its account's uses, until the month ends or an admin lets it go.",
  ]);
  ai.finish();
  assert.equal((await answer).status, 200, "were the process still there, the call would end as always");
});

test("how long the server waits on SIGTERM: a second less than the host's stop time limit, which is 5 s unless set, at most 120 (#283)", () => {
  assert.equal(stopWaitMs({}), 4000);
  assert.equal(stopWaitMs({ WEBSITES_CONTAINER_STOP_TIME_LIMIT: "30" }), 29_000);
  assert.equal(stopWaitMs({ WEBSITES_CONTAINER_STOP_TIME_LIMIT: " 20 " }), 19_000);
  assert.equal(stopWaitMs({ WEBSITES_CONTAINER_STOP_TIME_LIMIT: "500" }), 119_000);
  assert.equal(stopWaitMs({ WEBSITES_CONTAINER_STOP_TIME_LIMIT: "1" }), 0);
  for (const unset of ["", "abc", "-5", "2.5", "1e2", "00009999"]) assert.equal(stopWaitMs({ WEBSITES_CONTAINER_STOP_TIME_LIMIT: unset }), 4000, unset);
});

test("server/index.js stops on SIGTERM through makeShutdown, with the app's stopAiCalls and stopWaitMs's wait", () => {
  // No test starts index.js (it listens on every interface), so its wiring is read from the source.
  const index = readFileSync(new URL("../server/index.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /\nconst server = app\.listen\(port, /);
  assert.match(index, /\nconst shutdown = makeShutdown\(\{ server, stopAiCalls: app\.locals\.stopAiCalls, waitMs: stopWaitMs\(env\) \}\);\n/);
  assert.match(index, /\nprocess\.on\("SIGTERM", \(\) => shutdown\("SIGTERM"\)\);\n/);
});

test("the email before a seat lapses: once a stretch, 7 days before, to the holder's own confirmed address only, within the email limits", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  invited(db, "Jo"); // no address
  invited(db, "Kim"); // an address not confirmed
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const jo = await env.login("Jo");
  const kim = await env.login("Kim");
  db.prepare("UPDATE users SET email = 'ivy@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(ivy.id);
  db.prepare("UPDATE users SET email = 'kim@example.com' WHERE id = ?").run(kim.id);
  const seatMail = () => env.sent.filter((m) => m.subject === "Your early-adopter seat on Snap and Log is about to end");

  env.setClock("2026-12-29T11:59:59Z"); // 23 days less a second since the launch
  await env.mailFlush();
  assert.equal(seatMail().length, 0);
  // No room for another email today: it waits for a tick with room, and the seat is not marked.
  const day = "2026-12-29";
  db.prepare("INSERT INTO mail_days (day, reset, verify, ticks) VALUES (?, 0, 60, 1) ON CONFLICT (day) DO UPDATE SET verify = 60").run(day); // the others' 60
  env.tick(SECOND);
  await env.mailFlush();
  assert.equal(seatMail().length, 0);
  assert.equal(env.seat(ivy.id).warned_at, null);
  env.setClock("2026-12-30T00:00:00Z");
  await env.mailFlush();
  assert.equal(seatMail().length, 1);
  const [mail] = seatMail();
  assert.equal(mail.to, "ivy@example.com");
  assert.match(mail.text, /The seat ends on January 5 at 12:00 UTC unless you save a meal or a weight before then\./);
  assert.doesNotMatch(mail.text, /Ivy|#verify|#reset/, "no name and no link that does anything");
  assert.equal(env.seat(ivy.id).warned_at, "2026-12-30 00:00:00");
  assert.equal(db.prepare("SELECT verify FROM mail_days WHERE day = '2026-12-30'").get().verify, 1, "counted with the other emails");
  await env.mailFlush();
  assert.equal(seatMail().length, 1, "once");
  assert.equal(jo.id && kim.id && env.sent.filter((m) => m.to !== "ivy@example.com").length, 0, "no address, or one not confirmed, gets nothing");

  // A meal saved starts a new stretch, with an email of its own 23 days on.
  await saveMeal(ivy, "2026-12-30");
  env.setClock("2027-01-22T00:00:00Z");
  await env.mailFlush();
  assert.equal(seatMail().length, 2);
  assert.match(seatMail()[1].text, /The seat ends on January 29 at 00:00 UTC/);
});

const SEAT_MAIL = "Your early-adopter seat on Snap and Log is about to end";

test("the email before a seat lapses is marked sent only once it is sent: a failed one is tried again, at most every 6 hours", async (t) => {
  const db = openDb(":memory:");
  const ivy = invited(db, "Ivy");
  db.prepare("UPDATE users SET email = 'ivy@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(ivy);
  const env = await start(t, { db });
  const seatMail = () => env.sent.filter((m) => m.subject === SEAT_MAIL);
  env.setClock("2026-12-30T00:00:00Z");
  env.mailFails = 1;
  await quiet(() => env.mailFlush());
  assert.deepEqual([seatMail().length, env.seat(ivy).warned_at], [0, null], "not sent, so not marked");
  env.tick(6 * 3600 * SECOND - SECOND);
  await env.mailFlush();
  assert.equal(seatMail().length, 0, "not tried again at every tick");
  env.tick(SECOND);
  await env.mailFlush();
  assert.deepEqual([seatMail().length, env.seat(ivy).warned_at], [1, "2026-12-30 06:00:00"]);
  await env.mailFlush();
  assert.equal(seatMail().length, 1, "once");
});

test("the email before a seat lapses is not lost to an email tick that failed, nor to one whose emails could not all wait to be sent", async (t) => {
  const holder = () => {
    const db = openDb(":memory:");
    const ivy = invited(db, "Ivy");
    db.prepare("UPDATE users SET email = 'ivy@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(ivy);
    return db;
  };
  // The tick's own write fails: nothing of it happened, so the email is due at the next tick.
  const db = holder();
  const env = await start(t, { db });
  env.setClock("2026-12-30T00:00:00Z");
  db.exec("CREATE TRIGGER no_tick BEFORE INSERT ON mail_days BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
  const failed = await errorsOf(() => env.mailFlush());
  assert.ok(failed.some((l) => l.startsWith("Mail: the email tick failed (disk I/O error)")), failed.join("\n"));
  db.exec("DROP TRIGGER no_tick");
  env.tick(SECOND);
  await env.mailFlush();
  assert.equal(env.sent.filter((m) => m.subject === SEAT_MAIL).length, 1);

  // Too many emails already waiting: this one is dropped, so not sent, and tried again 6 hours on.
  // Each try takes a place among the day's emails (mail_days), sent or not.
  const fullDb = holder();
  const full = await start(t, { db: fullDb, limits: { mailOutbox: 0 } });
  full.setClock("2026-12-30T00:00:00Z");
  const tries = async () => {
    await quiet(() => full.mailFlush());
    return fullDb.prepare("SELECT verify FROM mail_days WHERE day = '2026-12-30'").get().verify;
  };
  assert.equal(await tries(), 1);
  assert.equal(full.seat(1).warned_at, null, "dropped, so not sent");
  full.tick(6 * 3600 * SECOND - SECOND);
  assert.equal(await tries(), 1, "not at every tick");
  full.tick(SECOND);
  assert.equal(await tries(), 2, "tried again");
  assert.equal(full.sent.length, 0);
});

test("no email that a seat is about to lapse goes once it has lapsed, though the seat tick has not yet marked it", async (t) => {
  const db = openDb(":memory:");
  const ivy = invited(db, "Ivy");
  db.prepare("UPDATE users SET email = 'ivy@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(ivy);
  const env = await start(t, { db });
  env.setClock("2027-01-05T12:00:00Z"); // 30 days from the launch, with nothing saved: lapsed
  await env.mailFlush();
  assert.equal(env.sent.filter((m) => m.subject === SEAT_MAIL).length, 0);
  assert.equal(env.seat(ivy).lost_at, null, "the tick has not run");
});

test("the admin routes and the admin screen are an admin's alone; anyone else is answered as for an address the app does not have", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  const out = env.browser();
  const settings = { seat_count: 0, seat_daily: 1, free_monthly: 0, lapse_days: 8, budget_cents: 0 };
  const routes = [
    ["GET", "/api/admin/program"],
    ["PUT", "/api/admin/program", settings],
    ["POST", `/api/admin/seats/${fay.id}`],
    ["DELETE", `/api/admin/seats/${ivy.id}`],
    ["POST", "/api/admin/held/release"],
  ];
  // A held call over an hour old, which only an admin may let go of.
  db.prepare("INSERT INTO ai_calls (user_id, utc_day, free, reserve_microusd, held_at) VALUES (?, '2026-12-06', 1, 100000, ?)").run(
    fay.id, Math.floor(env.now() / 1000) - 7200,
  );
  const state = () =>
    JSON.stringify([db.prepare("SELECT * FROM ai_program").all(), db.prepare("SELECT * FROM seats").all(), db.prepare("SELECT * FROM ai_calls").all()]);
  const unchanged = state();
  for (const who of [out, fay, ivy]) {
    for (const [method, url, body] of routes) {
      const r = await who(method, url, body);
      const unknown = await who(method, "/api/admin/nothing-here", body);
      assert.deepEqual([r.status, r.body], [unknown.status, unknown.body], `${method} ${url}`);
      assert.ok([401, 404].includes(r.status));
    }
    // Express's own answer for a file it does not have, which names the path asked for.
    const code = await who("GET", "/admin.js");
    const none = await who("GET", "/nothing-here.js");
    assert.deepEqual([code.status, code.type, code.body.replace("/admin.js", "/nothing-here.js")], [none.status, none.type, none.body], "/admin.js");
  }
  assert.equal(state(), unchanged, "nothing changed");
  // The page everyone loads says nothing of the seats, nor does what it is sent.
  const page = (await fay("GET", "/")).body;
  const files = [...page.matchAll(/(?:src|href)="\/?([^"]+\.(?:js|css)[^"]*)"/g)].map((m) => `/${m[1]}`);
  assert.ok(files.some((f) => f.includes(".js")) && files.some((f) => f.includes(".css")), page);
  for (const [file, text] of [["/", page], ...(await Promise.all(files.map(async (f) => [f, (await fay("GET", f)).body])))]) {
    assert.doesNotMatch(text, /seat/i, file);
  }

  const code = await ada("GET", "/admin.js");
  assert.equal(code.status, 200);
  assert.match(code.type, /^text\/javascript/);
  assert.equal(code.cache, "no-store", "never kept, so a session that is no longer an admin's cannot load it from the cache");
  assert.equal(code.body.replace(/\r\n/g, "\n"), readFileSync(new URL("../admin/admin.js", import.meta.url), "utf8").replace(/\r\n/g, "\n"));
  const answers = [];
  for (const [method, url, body] of routes) answers.push((await ada(method, url, body)).status);
  assert.deepEqual(answers, [200, 200, 201, 200, 200]);
  assert.deepEqual(env.numbers(), settings);
  assert.equal(db.prepare("SELECT reserve_microusd FROM ai_calls WHERE user_id = ?").get(fay.id).reserve_microusd, 0, "let go of by the admin");
});

test("one account never sees another's counts", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const fay = await env.account("Fay");
  const gus = await env.account("Gus");
  for (const go of useKinds(fay).slice(0, 2)) assert.equal((await go()).status, 200);
  for (const go of useKinds(ivy)) assert.equal((await go()).status, 200);
  assert.deepEqual([(await env.ai(fay)).used, (await env.ai(gus)).used, (await env.ai(ivy)).used], [2, 0, 3]);
  assert.equal((await estimate(gus)).status, 200);
  assert.equal((await env.ai(fay)).left, 1);
  // The admin screen is the only place one account's seat is shown with another's.
  assert.doesNotMatch(JSON.stringify((await fay("GET", "/api/me")).body), new RegExp(`Ivy|Gus`));
});

test("an admin is outside the program: no allowance, the daily cap, and a seat held before is let go", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  assert.equal(env.seat(ivy.id).how, "launch");
  setAdmins(db, [ivy.id]); // as a start with ADMIN_USER_IDS does
  env.seatTick();
  assert.equal(env.seat(ivy.id), null);
  assert.equal(await env.ai(ivy), null);
  assert.equal((await estimate(ivy)).status, 200);
  assert.equal(db.prepare("SELECT free FROM ai_calls WHERE user_id = ?").get(ivy.id).free, null);
});

test("on a full database the program goes on: seats are given and closed, the numbers change, and free uses are still counted", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
  const ivy = await env.login("Ivy");
  const ada = await env.account("Ada", { admin: true });
  const fay = await env.account("Fay");
  assert.equal((await fay("POST", "/api/meals", meal())).status, 507, "the database is full");
  assert.equal((await ivy("POST", "/api/me/ai-notice")).status, 200);
  assert.equal(env.seat(ivy.id).told, 1);
  const numbers = { seat_count: 5, seat_daily: 10, free_monthly: 3, lapse_days: 30, budget_cents: 10000 };
  assert.equal((await ada("PUT", "/api/admin/program", numbers)).status, 200);
  assert.equal((await ada("POST", `/api/admin/seats/${fay.id}`)).status, 201);
  assert.equal((await ada("DELETE", `/api/admin/seats/${fay.id}`)).status, 200);
  assert.equal((await estimate(fay)).status, 200);
  assert.equal((await env.ai(fay)).used, 1);
});

test("the page: what it says is left, when it locks the AI, and the date in a holder's line", () => {
  // Cut out of public/app.js, which runs only in a browser, and run as it is.
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const from = source.indexOf("// ---------- the account's AI uses (issue #65) ----------");
  const to = source.indexOf('/** "Forgot password?"', from);
  assert.ok(from >= 0 && to > from, "the AI uses' helpers are in public/app.js");
  const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat() });
  const page = new Function("h", "run", "api", "state", `${source.slice(from, to)}\nreturn { aiOut, aiLeftText, aiOutText, aiLeftLine, aiNoteText, localWhen };`)(
    el, () => {}, () => {}, {},
  );
  // Its words are the server's (`left_text`, `out_text`), with {date} in the phone's own time.
  const month = {
    per: "month", allowed: 3, used: 1, left: 2, renews_at: "2027-01-01T00:00:00.000Z", shared_out: false, paused: false,
    left_text: "Words for what is left.", out_text: "Words for none left, until {date}.",
  };
  assert.equal(page.aiOut(null), false, "an admin, or before the program: never locked by it");
  assert.equal(page.aiOut(month), false);
  assert.equal(page.aiLeftText(month), "Words for what is left.");
  assert.equal(page.aiLeftLine(null), null);
  for (const out of [{ left: 0 }, { shared_out: true }, { paused: true }]) {
    assert.equal(page.aiOut({ ...month, ...out }), true, JSON.stringify(out));
    assert.equal(page.aiLeftLine({ ...month, ...out }), false, "no line under a button that is not there");
  }
  const when = page.localWhen(month.renews_at);
  assert.equal(page.aiOutText({ ...month, left: 0 }), `Words for none left, until ${when}.`);
  assert.equal(page.aiNoteText({ text: "Save one by {date} to keep them.", at: month.renews_at }), `Save one by ${when} to keep them.`);
  // The page everyone loads says nothing of the seats, nor of a number of uses a day: even the
  // heading over them in Settings is the server's.
  assert.doesNotMatch(source, /seat/i);
  assert.doesNotMatch(source, /today's AI uses|uses left today|AI uses today|per === "day"|free AI program/i);
  assert.match(source, /h\("strong", \{\}, u\.ai\.heading\)/);
});

test("the page asks for the account again after every call that may use one of its AI uses, and only then", async () => {
  // api() as it is in public/app.js, with stand-ins for the browser and the rest of the page.
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const from = source.indexOf("/** A request whose answer came after the page forgot the account");
  const to = source.indexOf("/** Run an action with the overlay up", from);
  assert.ok(from >= 0 && to > from, "api() is in public/app.js");
  const asked = [];
  const fetch = async (url, init) => {
    asked.push(`${init.method} ${url}`);
    const body = url === "/api/me" ? { user: { id: 1, ai: { left: 2 } } } : { estimate: {} };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const state = { user: { id: 1, ai: { left: 3 } } };
  const api = new Function("fetch", "state", "versionWatch", "accountEpoch", "forgetAccountData", "render", `${source.slice(from, to)}\nreturn api;`)(
    fetch, state, { seen() {} }, 0, () => {}, () => {},
  );
  await api("POST", "/api/analyze", { note: "rice" });
  assert.deepEqual(asked, ["POST /api/analyze", "GET /api/me"]);
  assert.deepEqual(state.user.ai, { left: 2 }, "what is left is the server's");
  asked.length = 0;
  await api("POST", "/api/foods/label", { label: "data:image/jpeg;base64,AA==" });
  await api("POST", "/api/foods/lookups/7/ask");
  assert.deepEqual(asked, ["POST /api/foods/label", "GET /api/me", "POST /api/foods/lookups/7/ask", "GET /api/me"]);
  asked.length = 0;
  await api("POST", "/api/meals", {});
  await api("POST", "/api/foods/lookups/7/use");
  assert.deepEqual(asked, ["POST /api/meals", "POST /api/foods/lookups/7/use"], "no AI use, no ask");
  state.user.ai = null; // an admin, or before the program
  await api("POST", "/api/foods/lookup", { food: "rice" });
  assert.deepEqual(asked.slice(2), ["POST /api/foods/lookup"]);
});

test("the export has the seat only for an account that has held one, and marks the free uses", async (t) => {
  const db = openDb(":memory:");
  invited(db, "Ivy");
  const env = await start(t, { db });
  const ivy = await env.login("Ivy");
  const fay = await env.account("Fay");
  assert.equal((await estimate(fay)).status, 200);
  await saveMeal(ivy);
  const fays = (await fay("GET", "/api/export")).body;
  assert.equal("ai_seat" in fays, false);
  assert.doesNotMatch(JSON.stringify(fays), /seat/i);
  assert.deepEqual(fays.ai_calls.map((c) => c.free_use), [true]);
  const ivys = (await ivy("GET", "/api/export")).body;
  assert.deepEqual(ivys.ai_seat, [
    { given_at: "2026-12-06 12:00:00", given_by: "launch", message_closed: false, warned_at: null, lost_at: null, lost_how: null },
  ]);
  assert.equal(ivys.account.last_saved_at, "2026-12-06 12:00:00");
});
