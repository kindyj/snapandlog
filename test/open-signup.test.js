// Open sign-up (issue #65), the "I am 18 or older" box (issue #114) and the consent to the
// collection of health data (issue #260), through the real HTTP API. Each test has an app of its
// own, since every request here comes from 127.0.0.1 and counts as one visitor. Google and email
// are stand-ins: nothing here reaches Google, Resend or Anthropic.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fakeServingGuesser } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp, openSignupOn } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { openDb, setAdmins } from "../server/db.js";
import { fakeGoogle } from "../server/google.js";
import { MAIL_REPLY_TO } from "../server/mail.js";

const PUBLIC_URL = "https://app.example";
const PASSWORD = "longenough";
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const NO_ADULT = "Tick the box to say you are 18 or older. Snap and Log is for adults only.";
const NO_CONSENT = "Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it.";
const OLD_WORDING = "The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box.";
const CLOSED = "Sign-up is closed: the server has no invite code set.";
const WRONG_CODE = "That invite code is not right.";
const WITHOUT_AI = "Until then you can log by barcode, by typing the numbers, or by logging a past meal again.";
const BOTH_WAYS =
  "The AI needs a confirmed email address or a linked Google account first. In Settings, add your email address and open the " +
  `link we send to it, or link your Google account. ${WITHOUT_AI}`;
const TOKEN = /#verify=([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})(?=\s|$)/;

/**
 * An app of its own over a database of its own (or `db`, to share one with another app).
 * `called` lists every AI stub that ran, so a refusal can be shown to have asked nothing.
 */
async function start(t, { openSignup = true, familyCode = "", mailOn = true, googleOn = true, google = fakeGoogle, db = openDb(":memory:") } = {}) {
  const called = [];
  const counted = (name, fn) => async (input) => {
    called.push(name);
    return fn(input);
  };
  const sent = [];
  let clock = Date.parse("2026-12-06T12:00:00Z");
  const app = createApp({
    db, openSignup, familyCode, publicUrl: PUBLIC_URL, now: () => clock, signupsPerDay: 1000, signupsPerVisitor: 1000,
    analyze: counted("estimate", fakeAnalyzer),
    lookupFood: counted("lookup", fakeFoodLookup),
    readLabel: counted("label", fakeLabelReader),
    guessServing: counted("serving", fakeServingGuesser),
    lookupBarcode: async () => null,
    google: googleOn ? google : null,
    mail: mailOn ? { send: async (m) => (sent.push(m), { id: `m${sent.length}` }) } : null,
    mailTickMs: 24 * 60 * 60 * 1000,
    seatTickMs: 24 * 60 * 60 * 1000,
    limits: { mailVisitorPerHour: 1000, mailNetworkPerHour: 1000 },
  });
  // Open sign-up starts the free AI program (issue #65), whose 3 free uses a month these tests of
  // the email rule would run out of; test/free-ai.test.js is where the uses are tested.
  db.prepare("UPDATE ai_program SET free_monthly = 100").run();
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
  const env = {
    db, called, base,
    tick: (ms) => void (clock += ms),
    browser: () => browserAt(base),
    users: () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n,
    aiCalls: () => db.prepare("SELECT COUNT(*) AS n FROM ai_calls").get().n,
    /** Signs `name` up with a password (and `email` if given) and returns that person's browser. */
    async register(name, more = {}) {
      const b = env.browser();
      const r = await b("POST", "/api/register", { name, password: PASSWORD, ...BOXES, ...more });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      b.id = r.body.user.id;
      b.user = r.body.user;
      return b;
    },
    /**
     * An account as one made before sign-up asked for consent was left: a users row and no
     * consent (`version` adds one to that older wording). Signed in; returns its browser.
     */
    async oldAccount(name, version = null) {
      const id = Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(name, await hashPassword(PASSWORD)).lastInsertRowid);
      if (version) db.prepare("INSERT INTO health_consents (user_id, version, agreed_at) VALUES (?, ?, '2026-01-01 09:00:00')").run(id, version);
      const b = env.browser();
      const r = await b("POST", "/api/login", { name, password: PASSWORD });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      b.id = id;
      return b;
    },
    /** Signs `who` up through Google and returns that person's browser. */
    async googleSignUp(who, more = {}) {
      const b = env.browser();
      assert.equal(await b.google(who), "/?auth=signup");
      const r = await b("POST", "/api/signup", { name: who, ...BOXES, ...more });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      b.id = r.body.user.id;
      b.user = r.body.user;
      return b;
    },
    /** Sends the queued emails, and opens the last link that confirms `address`. */
    async confirm(address) {
      await app.locals.mailFlush();
      const last = sent.filter((m) => m.to === address).at(-1);
      assert.ok(last, `an email went to ${address}`);
      const r = await env.browser()("POST", "/api/email/verify", { token: TOKEN.exec(last.text)[1] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    },
  };
  return env;
}

/** One person's browser: it keeps its cookies by name and path, and does not follow redirects. */
function browserAt(base) {
  const jar = new Map();
  const send = async (method, url, body) => {
    const pathname = url.split("?")[0];
    const cookie = [...jar.values()]
      .filter((c) => pathname === c.path || pathname.startsWith(c.path === "/" ? "/" : `${c.path}/`))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const res = await fetch(base + url, {
      method,
      redirect: "manual",
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const name = pair.slice(0, pair.indexOf("="));
      const path = attrs.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      if (attrs.includes("Max-Age=0")) jar.delete(`${name} ${path}`);
      else jar.set(`${name} ${path}`, { name, value: pair.slice(pair.indexOf("=") + 1), path });
    }
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, location: res.headers.get("location"), body: isJson ? await res.json() : await res.text() };
  };
  /** Goes to Google and comes back as the Google account `who`. Returns where the app sends the browser. */
  send.google = async (who, { link = false } = {}) => {
    const begin = await (link ? send("POST", "/auth/google/link") : send("GET", "/auth/google"));
    const state = new URL(begin.location).searchParams.get("state");
    return (await send("GET", `/auth/google/callback?${new URLSearchParams({ code: who, state })}`)).location;
  };
  return send;
}

/** Counts the password hashes `fn` starts. */
async function hashesDuring(fn) {
  const original = crypto.scrypt;
  let n = 0;
  crypto.scrypt = (...args) => {
    n++;
    return original(...args);
  };
  try {
    await fn();
  } finally {
    crypto.scrypt = original;
  }
  return n;
}

/** A valid UPC-A for a number. */
function upc(n) {
  const first = `007${String(n).padStart(10, "0")}`;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(first[i]) * (i % 2 === 0 ? 3 : 1);
  return `${first.slice(2)}${(10 - (sum % 10)) % 10}`;
}

/**
 * Every Claude call there is, as a person's browser asks for it. `lookupId` is a saved lookup of
 * theirs, if any. Each asks about something never asked before, since a saved lookup and a
 * remembered serving guess are answered with no AI: a lookup names a new food, and the serving
 * guess is for a new barcode, put in the food database's table here with no serving.
 */
let asked = 0;
function aiRoutes(db, lookupId) {
  const code = upc(++asked);
  db.prepare(
    `INSERT INTO off_products (barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text)
     VALUES (?, 'Cookies', 'Acme', 480, 5, 65, 22, NULL, '')`,
  ).run(code.padStart(14, "0"));
  return [
    ["POST", "/api/analyze", { note: "a bowl of rice" }],
    ["POST", "/api/foods/lookup", { food: `new food ${asked}` }],
    ["POST", "/api/foods/label", { label: PHOTO }],
    ["POST", `/api/foods/barcode/${code}/serving-guess`, {}],
    ...(lookupId ? [["POST", `/api/foods/lookups/${lookupId}/ask`, {}]] : []),
  ];
}

/** Each Claude call is refused with `message`, and nothing is asked of the AI or written to ai_calls. */
async function refusedEverywhere(env, who, message, lookupId) {
  const before = { calls: env.aiCalls(), asked: env.called.length };
  for (const [method, url, body] of aiRoutes(env.db, lookupId)) {
    const r = await who(method, url, body);
    assert.deepEqual([r.status, r.body], [403, { error: message, needs_email: true }], url);
  }
  assert.equal(env.aiCalls(), before.calls, "nothing was written to ai_calls");
  assert.equal(env.called.length, before.asked, "the AI was asked nothing");
  assert.equal((await who("GET", "/api/me")).body.user.ai_needs_email, true);
}

/** Each Claude call is made, and each is in ai_calls. */
async function allowedEverywhere(env, who) {
  const before = { calls: env.aiCalls(), asked: env.called.length };
  const routes = aiRoutes(env.db);
  const answers = [];
  for (const [method, url, body] of routes) answers.push([url, (await who(method, url, body)).status]);
  assert.deepEqual(answers, routes.map(([, url]) => [url, 200]));
  assert.deepEqual(env.called.slice(before.asked), ["estimate", "lookup", "label", "serving"]);
  assert.equal(env.aiCalls(), before.calls + 4);
  assert.equal((await who("GET", "/api/me")).body.user.ai_needs_email, false);
}

// ---------- the two boxes ----------

test("both sign-up paths refuse without the 18-or-older box, checked by the server", async (t) => {
  const env = await start(t);
  for (const adult of [undefined, false, "true", 1, null]) {
    const box = adult === undefined ? {} : { adult };
    const pw = env.browser();
    const hashed = await hashesDuring(async () => {
      const r = await pw("POST", "/api/register", { name: "Kid", password: PASSWORD, ...BOXES, adult: undefined, ...box });
      assert.deepEqual([r.status, r.body.error], [400, NO_ADULT], `register, adult ${JSON.stringify(adult)}`);
    });
    assert.equal(hashed, 0, "nothing was hashed");
    const g = env.browser();
    assert.equal(await g.google("kid"), "/?auth=signup");
    const r = await g("POST", "/api/signup", { name: "Kid", ...BOXES, adult: undefined, ...box });
    assert.deepEqual([r.status, r.body.error], [400, NO_ADULT], `signup, adult ${JSON.stringify(adult)}`);
    // The Google sign-up is still there to finish once the box is ticked.
    assert.equal((await g("GET", "/api/signup")).status, 200);
  }
  assert.equal(env.users(), 0);
});

test("both sign-up paths refuse without the health-data consent, or with consent to other wording", async (t) => {
  const env = await start(t);
  const refusals = [
    [{ health_consent: undefined }, 400, NO_CONSENT],
    [{ health_consent: false }, 400, NO_CONSENT],
    [{ health_consent: "true" }, 400, NO_CONSENT],
    [{ health_consent: 1 }, 400, NO_CONSENT],
    [{ consent_version: undefined }, 409, OLD_WORDING],
    [{ consent_version: "2026-01-01" }, 409, OLD_WORDING],
    [{ consent_version: [HEALTH_CONSENT.version] }, 409, OLD_WORDING],
  ];
  for (const [over, status, error] of refusals) {
    const pw = env.browser();
    const hashed = await hashesDuring(async () => {
      const r = await pw("POST", "/api/register", { name: "Ann", password: PASSWORD, ...BOXES, ...over });
      assert.deepEqual([r.status, r.body.error], [status, error], `register ${JSON.stringify(over)}`);
    });
    assert.equal(hashed, 0, "nothing was hashed");
    const g = env.browser();
    assert.equal(await g.google("ann"), "/?auth=signup");
    const r = await g("POST", "/api/signup", { name: "Ann", ...BOXES, ...over });
    assert.deepEqual([r.status, r.body.error], [status, error], `signup ${JSON.stringify(over)}`);
  }
  assert.equal(env.users(), 0);
});

test("the boxes are asked before the invite code, so a refusal for them is never counted as a guess", async (t) => {
  const env = await start(t, { openSignup: false, familyCode: "pancakes" });
  const pw = env.browser();
  // Far more than the throttle's failures allow, all with a wrong code and no boxes.
  for (let i = 0; i < 15; i++) {
    const r = await pw("POST", "/api/register", { name: `Guess${i}`, password: PASSWORD, familyCode: "nope" });
    assert.equal(r.status, 400);
  }
  assert.equal((await pw("POST", "/api/register", { name: "Ann", password: PASSWORD, familyCode: "pancakes", ...BOXES })).status, 201);
});

/** The person's consents, oldest first, as stored. */
const consents = (env, id) =>
  env.db.prepare("SELECT version, agreed_at FROM health_consents WHERE user_id = ? ORDER BY id").all(id).map((r) => ({ ...r }));

test("a new account records when consent was given and to which wording, and the export carries it", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann");
  const pat = await env.googleSignUp("pat");
  for (const who of [ann, pat]) {
    const row = env.db.prepare("SELECT created_at, open_signup FROM users WHERE id = ?").get(who.id);
    assert.deepEqual({ ...row }, { created_at: "2026-12-06 12:00:00", open_signup: 1 });
    assert.deepEqual(consents(env, who.id), [{ version: HEALTH_CONSENT.version, agreed_at: "2026-12-06 12:00:00" }]);
    assert.deepEqual(who.user.health_consent, { at: "2026-12-06 12:00:00", version: HEALTH_CONSENT.version });
    assert.equal(who.user.needs_consent, false);
    const { account, health_consents } = (await who("GET", "/api/export")).body;
    assert.deepEqual(health_consents, [{ version: HEALTH_CONSENT.version, agreed_at: "2026-12-06 12:00:00" }]);
    assert.equal(account.open_signup, true);
  }
  // Nothing is stored for the age box: no birth year is asked for it.
  assert.equal(env.db.prepare("SELECT birth_year FROM users WHERE id = ?").get(ann.id).birth_year, null);
});

test("a consent is only ever added to: no UPDATE, REPLACE or DELETE changes one, and only the account's deletion takes it", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann");
  const bo = await env.register("Bo");
  const rows = () => env.db.prepare("SELECT id, user_id, version, agreed_at FROM health_consents ORDER BY id").all().map((r) => ({ ...r }));
  const before = rows();
  const [a, b] = before;
  const refused = /health_consents is only ever added to/;
  for (const sql of [
    "UPDATE health_consents SET version = 'other'",
    "UPDATE health_consents SET agreed_at = '1999-01-01 00:00:00'",
    `UPDATE health_consents SET user_id = ${b.user_id} WHERE id = ${a.id}`,
    "UPDATE OR REPLACE health_consents SET version = 'other'",
    `INSERT OR REPLACE INTO health_consents (id, user_id, version, agreed_at) VALUES (${a.id}, ${a.user_id}, 'forged', '1999-01-01 00:00:00')`,
    `REPLACE INTO health_consents (id, user_id, version, agreed_at) VALUES (${a.id}, ${a.user_id}, 'forged', '1999-01-01 00:00:00')`,
    `INSERT INTO health_consents (id, user_id, version, agreed_at) VALUES (${a.id}, ${a.user_id}, 'forged', 'x') ON CONFLICT (id) DO UPDATE SET version = 'forged'`,
    `DELETE FROM health_consents WHERE id = ${a.id}`,
    "DELETE FROM health_consents",
  ]) {
    assert.throws(() => env.db.exec(sql), refused, sql);
  }
  assert.deepEqual(rows(), before);
  // A new row is still added, with a fresh id or one of its own choosing that no row has.
  env.db.prepare("INSERT INTO health_consents (user_id, version, agreed_at) VALUES (?, '2027-01-01', '2027-01-01 00:00:00')").run(ann.id);
  assert.equal(rows().length, 3);
  // Deleting the account takes its consents with it, through the route and directly, and nobody else's.
  assert.equal((await ann("DELETE", "/api/me", { password: PASSWORD })).status, 200);
  assert.deepEqual(rows(), [b]);
  env.db.prepare("DELETE FROM users WHERE id = ?").run(bo.id);
  assert.deepEqual(rows(), []);
});

test("agreeing on \"Before you go on\" records a consent for that account alone", async (t) => {
  const env = await start(t);
  const ann = await env.oldAccount("Ann");
  const bo = await env.oldAccount("Bo");
  const cy = await env.oldAccount("Cy", "2026-01-01");
  assert.equal((await ann("POST", "/api/me/consent", BOXES)).status, 200);
  assert.deepEqual(consents(env, ann.id).map((c) => c.version), [HEALTH_CONSENT.version]);
  // The others still have no consent to this wording, and are still asked.
  assert.deepEqual(consents(env, bo.id), []);
  assert.deepEqual(consents(env, cy.id).map((c) => c.version), ["2026-01-01"]);
  for (const who of [bo, cy]) assert.equal((await who("GET", "/api/me")).body.user.needs_consent, true);
  // Fields naming another account are not read.
  assert.equal((await bo("POST", "/api/me/consent", { ...BOXES, user_id: cy.id, id: cy.id, userId: cy.id })).status, 200);
  assert.deepEqual(consents(env, bo.id).map((c) => c.version), [HEALTH_CONSENT.version]);
  assert.deepEqual(consents(env, cy.id).map((c) => c.version), ["2026-01-01"]);
  assert.equal((await cy("GET", "/api/me")).body.user.needs_consent, true);
});

test("an account with no consent is asked both boxes once, and every consent it gives is kept", async (t) => {
  const env = await start(t);
  // As an account made before sign-up asked for consent.
  const ann = await env.oldAccount("Ann");
  const me = (await ann("GET", "/api/me")).body.user;
  assert.deepEqual([me.needs_consent, me.health_consent], [true, null]);
  // Both boxes, checked as at sign-up (Josh, 2026-12-06: the 18-or-older box is asked once too).
  for (const [over, status, error] of [
    [{ adult: undefined }, 400, NO_ADULT],
    [{ adult: "true" }, 400, NO_ADULT],
    [{ health_consent: undefined }, 400, NO_CONSENT],
    [{ health_consent: "true" }, 400, NO_CONSENT],
    [{ consent_version: "2026-01-01" }, 409, OLD_WORDING],
  ]) {
    const r = await ann("POST", "/api/me/consent", { ...BOXES, ...over });
    assert.deepEqual([r.status, r.body.error], [status, error], JSON.stringify(over));
  }
  assert.deepEqual(consents(env, ann.id), []);
  assert.equal((await ann("GET", "/api/me")).body.user.needs_consent, true);
  env.tick(60_000);
  const given = await ann("POST", "/api/me/consent", BOXES);
  assert.equal(given.status, 200);
  assert.deepEqual([given.body.user.needs_consent, given.body.user.health_consent], [false, { at: "2026-12-06 12:01:00", version: HEALTH_CONSENT.version }]);
  // Agreeing again to the same wording, however often and however many at once, adds nothing and keeps the first time.
  env.tick(60_000);
  const again = await Promise.all(Array.from({ length: 10 }, () => ann("POST", "/api/me/consent", BOXES)));
  for (const r of again) assert.deepEqual(r.body.user.health_consent, { at: "2026-12-06 12:01:00", version: HEALTH_CONSENT.version });
  assert.deepEqual(consents(env, ann.id), [{ version: HEALTH_CONSENT.version, agreed_at: "2026-12-06 12:01:00" }]);

  // Consent to an older wording: asked again, and both are kept, in the database and the export.
  const bo = await env.oldAccount("Bo", "2026-01-01");
  const old = (await bo("GET", "/api/me")).body.user;
  assert.deepEqual([old.needs_consent, old.health_consent], [true, { at: "2026-01-01 09:00:00", version: "2026-01-01" }]);
  assert.equal((await bo("POST", "/api/me/consent", BOXES)).body.user.needs_consent, false);
  const both = [{ version: "2026-01-01", agreed_at: "2026-01-01 09:00:00" }, { version: HEALTH_CONSENT.version, agreed_at: "2026-12-06 12:02:00" }];
  assert.deepEqual(consents(env, bo.id), both);
  assert.deepEqual((await bo("GET", "/api/export")).body.health_consents, both);
  // They go with the account.
  assert.equal((await bo("DELETE", "/api/me", { password: PASSWORD })).status, 200);
  assert.deepEqual(consents(env, bo.id), []);

  // Signed out, there is nobody to record it for.
  assert.equal((await env.browser()("POST", "/api/me/consent", BOXES)).status, 401);
});

// The wording of each version, as a hash: changing the words without a new version, or a version
// without pinning its words, fails here. Add a line for a new version; never change an old one.
const CONSENT_WORDING = {
  "2026-12-06": "7aca193deb92bdc9803e2873dac24c96af5287a9d3fa9335054c3d6c0ce15686",
  "2026-12-22": "0dfcc929624da548c9f271178a9eee06130cdf5b30891cedd340df7c53609ddf", // "birth year" for "birth date"
};

test("the consent of 2026-12-22 differs from the one before only in naming the birth year, and an account that agreed to that one is asked again", async (t) => {
  const before = HEALTH_CONSENT.text.replace("birth year", "birth date");
  assert.equal(crypto.createHash("sha256").update(before).digest("hex"), CONSENT_WORDING["2026-12-06"]);

  const env = await start(t);
  const ann = await env.oldAccount("Ann", "2026-12-06");
  assert.equal((await ann("GET", "/api/me")).body.user.needs_consent, true);
  const given = await ann("POST", "/api/me/consent", BOXES);
  assert.deepEqual([given.status, given.body.user.needs_consent], [200, false]);
  assert.deepEqual(consents(env, ann.id).map((c) => c.version), ["2026-12-06", HEALTH_CONSENT.version], "both are kept");
});

test("the consent's words are pinned to their version, and name the address to write to", () => {
  const hash = crypto.createHash("sha256").update(HEALTH_CONSENT.text).digest("hex");
  assert.equal(hash, CONSENT_WORDING[HEALTH_CONSENT.version], "the words changed: give them a new version and pin them here");
  // Josh, 2026-12-06 (#260): the address is written into the words, not taken from the mail settings.
  assert.ok(HEALTH_CONSENT.text.endsWith("or by emailing privacy@snapandlog.com."));
  assert.ok(!HEALTH_CONSENT.text.includes(MAIL_REPLY_TO), "nothing from the mail settings");
});

// ---------- open, invite-only and closed ----------

test("with open sign-up, both paths make an account with no invite code, whether or not one is set", async (t) => {
  for (const familyCode of ["", "pancakes"]) {
    const env = await start(t, { familyCode });
    assert.equal((await env.browser()("GET", "/api/config")).body.signup, "open");
    const ann = await env.register("Ann");
    const bo = await env.register("Bo", { familyCode: "a wrong code is not even looked at" });
    const pat = await env.googleSignUp("pat");
    for (const who of [ann, bo, pat]) {
      assert.equal(env.db.prepare("SELECT open_signup FROM users WHERE id = ?").get(who.id).open_signup, 1);
    }
  }
});

test("without open sign-up the invite code is still required, and with none set nobody can sign up", async (t) => {
  const invite = await start(t, { openSignup: false, familyCode: "pancakes" });
  assert.equal((await invite.browser()("GET", "/api/config")).body.signup, "invite");
  for (const code of [undefined, "", "nope"]) {
    const r = await invite.browser()("POST", "/api/register", { name: "Ann", password: PASSWORD, ...BOXES, familyCode: code });
    assert.deepEqual([r.status, r.body.error], [403, WRONG_CODE]);
    const g = invite.browser();
    await g.google("ann");
    const s = await g("POST", "/api/signup", { name: "Ann", ...BOXES, familyCode: code });
    assert.deepEqual([s.status, s.body.error], [403, WRONG_CODE]);
  }
  assert.equal(invite.users(), 0);
  const ann = await invite.register("Ann", { familyCode: "pancakes" });
  const pat = await invite.googleSignUp("pat", { familyCode: "pancakes" });
  for (const who of [ann, pat]) assert.equal(invite.db.prepare("SELECT open_signup FROM users WHERE id = ?").get(who.id).open_signup, null);

  const closed = await start(t, { openSignup: false, familyCode: "" });
  assert.equal((await closed.browser()("GET", "/api/config")).body.signup, "closed");
  const r = await closed.browser()("POST", "/api/register", { name: "Ann", password: PASSWORD, ...BOXES, familyCode: "" });
  assert.deepEqual([r.status, r.body.error], [403, CLOSED]);
  const g = closed.browser();
  await g.google("ann");
  assert.deepEqual((await g("POST", "/api/signup", { name: "Ann", ...BOXES })).body.error, CLOSED);
  assert.equal(closed.users(), 0);
});

test("the sign-in screen is told the mode and the consent wording", async (t) => {
  const env = await start(t);
  assert.deepEqual((await env.browser()("GET", "/api/config")).body, { google: true, google_app: false, apple: false, mail: true, signup: "open", consent: HEALTH_CONSENT });
  assert.match(HEALTH_CONSENT.version, /^\d{4}-\d\d-\d\d$/);
  for (const words of ["health data", "Anthropic", "withdraw", "deleting my account", "privacy@snapandlog.com"]) {
    assert.ok(HEALTH_CONSENT.text.includes(words), words);
  }
});

test("only OPEN_SIGNUP set to exactly 1 opens sign-up", () => {
  assert.equal(openSignupOn({ OPEN_SIGNUP: "1" }), true);
  for (const value of [undefined, "", "0", "true", " 1", "1 ", "yes", "01", "１", "1\n", "TRUE", "on"]) {
    assert.equal(openSignupOn(value === undefined ? {} : { OPEN_SIGNUP: value }), false, JSON.stringify(value));
  }
});

test("nothing in a request opens sign-up, or makes an open account anything but an ordinary one held to the rule", async (t) => {
  const invite = await start(t, { openSignup: false, familyCode: "pancakes" });
  const sneaky = { open_signup: true, openSignup: true, signup: "open", familyCode: "nope" };
  const r = await invite.browser()("POST", "/api/register", { name: "Eve", password: PASSWORD, ...BOXES, ...sneaky });
  assert.deepEqual([r.status, r.body.error], [403, WRONG_CODE]);
  const g = invite.browser();
  await g.google("eve");
  assert.deepEqual((await g("POST", "/api/signup", { name: "Eve", ...BOXES, ...sneaky })).body.error, WRONG_CODE);
  assert.equal(invite.users(), 0);

  const open = await start(t);
  const eve = await open.register("Eve", { open_signup: 0, role: "admin", familyCode: "anything" });
  assert.deepEqual({ ...open.db.prepare("SELECT role, open_signup FROM users WHERE id = ?").get(eve.id) }, { role: "user", open_signup: 1 });
  await refusedEverywhere(open, eve, BOTH_WAYS);
});

test("a Google account already linked gets the same answer at sign-up for a name that is taken and one that is free", async (t) => {
  const env = await start(t);
  await env.register("Ann");
  // Eve starts a Google sign-up, then links the same Google account to an account of her own.
  const pending = env.browser();
  assert.equal(await pending.google("eve"), "/?auth=signup");
  const eve = await env.register("Eve");
  assert.match(await eve.google("eve", { link: true }), /^\/\?auth=linked/);
  const before = env.users();
  for (const name of ["Ann", "Zed"]) {
    const r = await pending("POST", "/api/signup", { name, ...BOXES });
    assert.deepEqual([r.status, r.body.error], [409, "That Google account already has an account here. Sign in with Google."], name);
  }
  assert.equal(env.users(), before);
});

test("a taken name at the end of a Google sign-up counts as a failed try, so names cannot be asked about freely", async (t) => {
  const env = await start(t);
  for (const name of ["Ann", "Bo", "Cy", "Di", "Ed", "Flo", "Gus", "Hal", "Ivy", "Jo"]) await env.register(name);
  const g = env.browser();
  assert.equal(await g.google("eve"), "/?auth=signup");
  // Ten taken names: each answered as before, each counted against the visitor.
  for (const name of ["Ann", "Bo", "Cy", "Di", "Ed", "Flo", "Gus", "Hal", "Ivy", "Jo"]) {
    const r = await g("POST", "/api/signup", { name, ...BOXES });
    assert.deepEqual([r.status, r.body.error], [409, "That name is taken."], name);
  }
  // Then the visitor is refused, a free name included, and so is its password sign-in.
  const r = await g("POST", "/api/signup", { name: "Zed", ...BOXES });
  assert.deepEqual([r.status, r.body.error], [429, "Too many tries. Wait 15 minutes."]);
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 429);
  assert.equal(env.users(), 10);
  // After the 15 minutes (the half-finished sign-up's too), the free name makes the account.
  env.tick(15 * 60_000 + 1);
  assert.equal(await g.google("eve"), "/?auth=signup");
  assert.equal((await g("POST", "/api/signup", { name: "Zed", ...BOXES })).status, 201);
});

test("server/index.js reads OPEN_SIGNUP only through openSignupOn, and gives createApp what it answers", () => {
  // No test starts index.js (it listens on every interface), so its wiring is read from the source.
  const index = readFileSync(new URL("../server/index.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /\nconst openSignup = openSignupOn\(env\);\n/);
  assert.equal(index.match(/\bopenSignup\s*=[^=>]/g)?.length, 1, "openSignup is set once");
  assert.match(index, /createApp\(\{[\s\S]*\n {2}openSignup,\n[\s\S]*\}\);/);
  assert.doesNotMatch(index, /env\s*(\.\s*OPEN_SIGNUP|\[\s*["'`]OPEN_SIGNUP)/, "OPEN_SIGNUP is read only by openSignupOn");
});

// ---------- the AI needs a confirmed address or Google ----------

test("an account made by open sign-up with no address cannot use the AI, and nothing is spent", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann");
  assert.equal(ann.user.ai_needs_email, true);
  await refusedEverywhere(env, ann, BOTH_WAYS);
});

test("an unconfirmed address is not enough; confirming it lets the AI in", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann", { email: "ann@example.com" });
  await refusedEverywhere(env, ann, BOTH_WAYS);
  await env.confirm("ann@example.com");
  await allowedEverywhere(env, ann);
});

test("changing a confirmed address to a new one shuts the AI again until the new one is confirmed", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann", { email: "ann@example.com" });
  await env.confirm("ann@example.com");
  const saved = (await ann("POST", "/api/foods/lookup", { food: "oat milk" })).body.saved;
  assert.ok(saved?.id);
  assert.equal((await ann("PUT", "/api/me/email", { email: "ann@example.org", password: PASSWORD })).status, 200);
  await refusedEverywhere(env, ann, BOTH_WAYS, saved.id);
  // A saved lookup still answers with no AI.
  assert.equal((await ann("POST", `/api/foods/lookups/${saved.id}/use`, {})).status, 200);
  await env.confirm("ann@example.org");
  await allowedEverywhere(env, ann);
});

test("a linked Google account lets the AI in, and unlinking it shuts it again", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann");
  await refusedEverywhere(env, ann, BOTH_WAYS);
  assert.match(await ann.google("ann", { link: true }), /^\/\?/);
  assert.deepEqual((await ann("GET", "/api/me")).body.user.google, { email: "" }, "linked, and no address kept");
  await allowedEverywhere(env, ann);
  assert.equal((await ann("DELETE", "/api/me/google")).status, 200);
  await refusedEverywhere(env, ann, BOTH_WAYS);
});

test("removing a confirmed address shuts the AI again", async (t) => {
  const env = await start(t);
  const ann = await env.register("Ann", { email: "ann@example.com" });
  await env.confirm("ann@example.com");
  await allowedEverywhere(env, ann);
  assert.equal((await ann("DELETE", "/api/me/email", { password: PASSWORD })).status, 200);
  await refusedEverywhere(env, ann, BOTH_WAYS);
});

test("a linked Google account whose sign-in gives no email address counts as linked", async (t) => {
  // The website does not ask Google for the address; the link is kept with an empty one, and is still a link.
  const noEmail = { ...fakeGoogle, identify: async (asked) => ({ ...(await fakeGoogle.identify(asked)), email: "" }) };
  const env = await start(t, { google: noEmail });
  const ann = await env.register("Ann");
  await refusedEverywhere(env, ann, BOTH_WAYS);
  assert.match(await ann.google("ann", { link: true }), /^\/\?auth=linked/);
  assert.deepEqual((await ann("GET", "/api/me")).body.user.google, { email: "" });
  await allowedEverywhere(env, ann);
});

test("an account made through Google can use the AI from the start", async (t) => {
  const env = await start(t);
  const pat = await env.googleSignUp("pat");
  assert.equal(pat.user.ai_needs_email, false);
  await allowedEverywhere(env, pat);
});

test("an account made with the invite code, and an admin, are not held to the rule", async (t) => {
  const db = openDb(":memory:");
  const invite = await start(t, { openSignup: false, familyCode: "pancakes", db });
  const old = await invite.register("Old", { familyCode: "pancakes" });
  assert.equal(old.user.ai_needs_email, false);
  // The same database, after the site is opened.
  const open = await start(t, { db });
  const oldThere = open.browser();
  assert.equal((await oldThere("POST", "/api/login", { name: "Old", password: PASSWORD })).status, 200);
  await allowedEverywhere(open, oldThere);
  const boss = await open.register("Boss");
  await refusedEverywhere(open, boss, BOTH_WAYS);
  setAdmins(db, [boss.id]);
  await allowedEverywhere(open, boss);
});

test("the refusal says how to meet the rule with what this server offers", async (t) => {
  const cases = [
    [{ mailOn: true, googleOn: false }, `The AI needs a confirmed email address first. In Settings, add your email address and open the link we send to it. ${WITHOUT_AI}`],
    [{ mailOn: false, googleOn: true }, `The AI needs a linked Google account first. In Settings, link your Google account. ${WITHOUT_AI}`],
    [
      { mailOn: false, googleOn: false },
      "The AI needs a confirmed email address or a linked Google account, and this server cannot confirm either yet. " +
        "You can still log by barcode, by typing the numbers, or by logging a past meal again.",
    ],
  ];
  for (const [options, message] of cases) {
    const env = await start(t, options);
    const ann = await env.register("Ann");
    await refusedEverywhere(env, ann, message);
  }
});
