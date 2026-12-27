// An account's email address, the link that confirms it, and resetting a forgotten password by
// email (issue #5), through the real HTTP API. The mailer is a stand-in that keeps what it is
// given; nothing here reaches Resend. Each test has an app of its own, with its own clock,
// throttle and counts, since every request here comes from 127.0.0.1 and counts as one visitor.
// The email tick never fires by itself here (mailTickMs is a day): a test runs it with flush().

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { hashPassword, setHashTimingLog, sha } from "../server/auth.js";
import { openDb, setAdmins } from "../server/db.js";
import { MailError } from "../server/mail.js";
import { listenOn } from "./serve.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const PUBLIC_URL = "https://app.example";
const PASSWORD = "longenough";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DEAD_LINK = "This link has run out or has been used already. Ask for a new one.";
const DEAD_CONFIRM = "This link has run out or has been used already. Ask for a new one in Settings.";
const TAKEN = "This address is already confirmed on another account, and an address can be on only one.";
const TOKEN = /#(verify|reset)=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})(?=\s|$)/;
const TICK_SAID =
  /^Mail: this tick, (\d+) asks were dropped \(more than 200 waited\), and no email went for (\d+) \(a reset link from the last \d+ minutes unused\), (\d+) \(the address's limits\) and (\d+) \(the day's emails\)\.$/;

/** What the email ticks' log lines say they did not send, added up. */
function skipped(said) {
  const lines = said.filter((line) => line.startsWith("Mail: this tick"));
  const total = { dropped: 0, quiet: 0, address: 0, day: 0 };
  for (const line of lines) {
    const m = TICK_SAID.exec(line);
    assert.ok(m, line);
    for (const [i, k] of ["dropped", "quiet", "address", "day"].entries()) total[k] += Number(m[i + 1]);
  }
  return total;
}

/** Keeps every email it is given. `fail()` makes sends throw as Resend's errors do. */
function mailbox() {
  const sent = [];
  let failing = false;
  const box = {
    sent,
    async send(message) {
      if (failing) throw new MailError("Resend answered 422 validation_error.");
      sent.push(message);
      return { id: `m${sent.length}` };
    },
    fail: (on = true) => void (failing = on),
    to: (address) => sent.filter((m) => m.to === address),
    /** The token in the last email to `address`, checking its link is built from PUBLIC_URL. */
    token(address, kind) {
      const last = box.to(address).at(-1);
      assert.ok(last, `an email went to ${address}`);
      const m = TOKEN.exec(last.text);
      assert.ok(m, `the last email to ${address} has a link`);
      assert.equal(m[1], kind);
      assert.ok(last.text.includes(`\n${PUBLIC_URL}/#${kind}=${m[2]}.${m[3]}\n`), "the link is PUBLIC_URL's");
      assert.ok(last.html.includes(`href="${PUBLIC_URL}/#${kind}=${m[2]}.${m[3]}"`));
      return `${m[2]}.${m[3]}`;
    },
  };
  return box;
}

/** A browser: keeps its cookies by name and path, as google.test.js's does. */
function browserAt(base) {
  const jar = new Map();
  return async (method, url, body, headers = {}) => {
    const pathname = url.split("?")[0];
    const cookie = [...jar.values()]
      .filter((c) => pathname === c.path || pathname.startsWith(c.path === "/" ? "/" : `${c.path}/`))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const name = pair.slice(0, pair.indexOf("="));
      const path = attrs.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      if (attrs.includes("Max-Age=0")) jar.delete(`${name} ${path}`);
      else jar.set(`${name} ${path}`, { name, value: pair.slice(pair.indexOf("=") + 1), path });
    }
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, headers: res.headers, body: isJson ? await res.json() : await res.text() };
  };
}

/**
 * An app of its own, with a clock the test moves. `sql`, while `sql.on` is true, keeps every
 * statement the app prepares or runs, so a test can see what was looked up and written.
 */
async function start(t, { mail = mailbox(), limits = {}, publicUrl = PUBLIC_URL, db: given = null, mailTickMs = 24 * HOUR, secureCookies = false } = {}) {
  const real = given ?? openDb(":memory:");
  const sql = { on: false, seen: [] };
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare" || prop === "exec") {
        return (text) => {
          if (sql.on) sql.seen.push(text);
          return target[prop](text);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let clock = Date.parse("2026-12-06T12:00:00Z");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", publicUrl, signupsPerDay: 1000, signupsPerVisitor: 1000, mail, limits, now: () => clock, mailTickMs, secureCookies,
  });
  const server = await listenOn(app);
  t.after(() => {
    app.locals.stopMail();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = {
    db: real, sql, mail, base,
    tick: (ms) => void (clock += ms),
    /** Runs the email tick now, and waits for its emails to be sent. */
    flush: () => app.locals.mailFlush(),
    browser: () => browserAt(base),
    /** Signs up `name`, with `email` if given, and returns that person's browser. */
    async signUp(name, email) {
      const b = env.browser();
      const r = await b("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES, ...(email === undefined ? {} : { email }) });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      b.id = r.body.user.id;
      b.answer = r.body;
      return b;
    },
    /** Opens the last confirming link sent to `address`, from a browser signed in to nothing. */
    async confirm(address) {
      await env.flush();
      const r = await env.browser()("POST", "/api/email/verify", { token: mail.token(address, "verify") });
      assert.deepEqual([r.status, r.body], [200, { ok: true, email: address }]);
    },
    forgot: (email) => env.browser()("POST", "/api/password/forgot", { email }),
    reset: (token, password = "a brand new password") => env.browser()("POST", "/api/password/reset", { token, password }),
    verify: (token) => env.browser()("POST", "/api/email/verify", { token }),
    link: (kind, token) => env.browser()("POST", "/api/email/link", { kind, token }),
  };
  return env;
}

/** Everything console.log and console.error say while `fn` runs. */
async function logged(fn) {
  const said = [];
  const { log, error } = console;
  console.log = (...a) => said.push(a.join(" "));
  console.error = (...a) => said.push(a.join(" "));
  try {
    await fn();
  } finally {
    Object.assign(console, { log, error });
  }
  return said;
}

const WRITES = /^\s*(INSERT|UPDATE|DELETE|REPLACE|BEGIN|COMMIT|SAVEPOINT|RELEASE)\b/i;
const MAIL_TABLES = /\b(users|mail_tokens|mail_days|identities|sessions)\b/;

test("an address given at sign-up is confirmed by its link, and a forgotten password is then reset by email", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", " Ann@Example.COM ");
  assert.equal(ann.answer.email_sent, true);
  assert.deepEqual(ann.answer.user.email, { address: "ann@example.com", confirmed: false }, "kept trimmed and in lower case");
  assert.equal(env.mail.sent.length, 0, "nothing is sent before the email tick");
  await env.flush();
  assert.equal(env.mail.sent.length, 1);
  assert.equal(env.mail.sent[0].subject, "Confirm your email address for Snap and Log");
  assert.match(env.mail.sent[0].text, /to a Snap and Log account\. To confirm it/);
  assert.ok(!env.mail.sent[0].text.includes("Ann") && !env.mail.sent[0].html.includes("Ann"), "a confirming email names no account");
  await env.confirm("ann@example.com");
  assert.deepEqual((await ann("GET", "/api/me")).body.user.email, { address: "ann@example.com", confirmed: true });
  // Giving the same address again is refused before the password is looked at.
  const same = await ann("PUT", "/api/me/email", { email: "ANN@example.com", password: "not looked at" });
  assert.deepEqual([same.status, same.body.error], [409, "That is already this account's confirmed address."]);

  // Ann signs in on a second phone too; then forgets the password.
  const phone = env.browser();
  assert.equal((await phone("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 200);
  assert.deepEqual((await env.forgot("ANN@example.com")).body, { ok: true });
  await env.flush();
  const mail = env.mail.to("ann@example.com").at(-1);
  assert.equal(mail.subject, "Reset your Snap and Log password");
  assert.match(mail.text, /The account's name, which you sign in with, is: Ann\n/);
  const token = env.mail.token("ann@example.com", "reset");

  const reset = await env.reset(token);
  assert.deepEqual([reset.status, reset.body], [200, { ok: true, name: "Ann" }]);
  assert.equal(reset.headers.get("clear-site-data"), '"cache"');
  // Every session of the account has ended.
  assert.equal((await ann("GET", "/api/me")).status, 401);
  assert.equal((await phone("GET", "/api/me")).status, 401);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(ann.id).n, 0);
  // The old password no longer works, the new one does, and the link works once.
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 401);
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: "a brand new password" })).status, 200);
  assert.deepEqual([(await env.reset(token, "yet another one")).status, (await env.reset(token, "yet another one")).body.error], [400, DEAD_LINK]);
  // The export holds the address and when it was confirmed.
  const signedIn = env.browser();
  await signedIn("POST", "/api/login", { name: "Ann", password: "a brand new password" });
  const exported = (await signedIn("GET", "/api/export")).body;
  const { account } = typeof exported === "string" ? JSON.parse(exported) : exported;
  assert.equal(account.email, "ann@example.com");
  assert.match(account.email_verified_at, /^2026-12-06 12:00:00$/);
});

// Sign-in counts wrong passwords by the cleaned name (the review of #340), so the routes signed in
// to an account made before the name rule must count by its cleaned name too, and a reset clear it.
test("an old name that cleaning changes has one allowance on every route that checks its password, and a reset ends its wait", async (t) => {
  const env = await start(t);
  env.db.prepare("INSERT INTO users (name, pass_hash, email, email_verified_at) VALUES (?, ?, ?, ?)")
    .run("Zed  Fox", await hashPassword(PASSWORD), "zed@example.com", "2026-12-01 00:00:00");
  const zed = env.browser();
  assert.equal((await zed("POST", "/api/login", { name: "Zed  Fox", password: PASSWORD })).status, 200);
  const from = (i) => ({ "X-Forwarded-For": `10.11.0.${i}` });
  const wrong = [
    (i) => env.browser()("POST", "/api/login", { name: "Zed  Fox", password: "wrongwrong" }, from(i)),
    (i) => zed("PUT", "/api/me/email", { email: "zed@example.org", password: "wrongwrong" }, from(i)),
    (i) => zed("DELETE", "/api/me", { password: "wrongwrong" }, from(i)),
  ];
  // Two wrong tries on each: six, one name's allowance, so the next on any of them waits. The clock
  // does not move, so the wait does not run out by itself.
  for (let i = 0; i < 6; i++) assert.equal((await wrong[i % 3](i)).status, 401, `try ${i + 1}`);
  for (let i = 6; i < 9; i++) assert.equal((await wrong[i % 3](i)).status, 429, `try ${i + 1} waits`);
  await env.forgot("zed@example.com");
  await env.flush();
  const reset = await env.reset(env.mail.token("zed@example.com", "reset"));
  assert.deepEqual([reset.status, reset.body], [200, { ok: true, name: "Zed  Fox" }]);
  const after = await env.browser()("POST", "/api/login", { name: "Zed  Fox", password: "a brand new password" }, from(9));
  assert.equal(after.status, 200, "the reset ended the name's wait");
});

test("\"Forgot password\" answers the same whatever the address, and neither looks it up nor writes until the email tick", async (t) => {
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.signUp("Carl", "carl@example.com"); // given, never confirmed
  await env.flush();
  const before = env.mail.sent.length;
  const ticks = () => env.db.prepare("SELECT ticks FROM mail_days").get().ticks;
  const ticksBefore = ticks();

  const answers = [];
  for (const address of ["ann@example.com", "carl@example.com", "nobody@example.com"]) {
    env.sql.seen = [];
    env.sql.on = true;
    const r = await env.forgot(address);
    // Whatever the request set going runs in this time; the tick does not, its timer being a day.
    await wait(30);
    env.sql.on = false;
    const headers = [...r.headers].filter(([k]) => k !== "date");
    answers.push({ status: r.status, body: r.body, headers });
    assert.deepEqual(env.sql.seen.filter((s) => MAIL_TABLES.test(s)), [], `nothing about ${address} is looked up`);
    assert.deepEqual(env.sql.seen.filter((s) => WRITES.test(s)), [], `nothing is written for ${address}`);
  }
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.deepEqual(answers[0].body, { ok: true });
  assert.equal(env.mail.sent.length, before, "nothing sent yet");

  // The tick does it all, in one transaction; and it writes every time, asked or not.
  env.sql.seen = [];
  env.sql.on = true;
  await env.flush();
  env.sql.on = false;
  assert.deepEqual(env.sql.seen.filter((s) => /^(BEGIN|COMMIT)$/.test(s)), ["BEGIN", "COMMIT"]);
  assert.deepEqual(env.mail.sent.slice(before).map((m) => m.to), ["ann@example.com"], "only the confirmed address is sent a link");
  assert.equal(ticks(), ticksBefore + 1);
  await env.flush();
  assert.equal(ticks(), ticksBefore + 2, "a tick with nothing asked writes too");
});

test("the email tick runs by itself on its cadence", async (t) => {
  const env = await start(t, { mailTickMs: 20 });
  await env.signUp("Ann", "ann@example.com");
  for (let waited = 0; !env.mail.sent.length && waited < 2000; waited += 10) await wait(10);
  assert.equal(env.mail.to("ann@example.com").length, 1);
});

test("a link's token is random, only its hashes are kept, and it runs out", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  const bea = await env.signUp("Bea", "bea@example.com");
  await env.flush();
  const first = env.mail.token("ann@example.com", "verify");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  await env.flush();
  const second = env.mail.token("ann@example.com", "verify");
  assert.notEqual(first, second);

  // Two SHA-256 hashes of each token are kept, and nothing of the token itself anywhere.
  const rows = env.db.prepare("SELECT * FROM mail_tokens WHERE user_id = ? ORDER BY rowid").all(ann.id);
  assert.deepEqual(
    rows.map(({ id, secret, kind, email, expires_at }) => ({ id, secret, kind, email, expires_at })),
    [first, second].map((token) => ({
      id: sha(token.split(".")[0]), secret: sha(token.split(".")[1]), kind: "verify", email: "ann@example.com",
      expires_at: Date.parse("2026-12-06T12:00:00Z") / 1000 + 24 * 60 * 60,
    })),
  );
  const everything = JSON.stringify(
    env.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => env.db.prepare(`SELECT * FROM "${name}"`).all()),
  );
  for (const token of [first, second]) for (const part of token.split(".")) assert.ok(!everything.includes(part));

  // The right first half with a wrong second half is no link.
  assert.equal((await env.verify(`${first.split(".")[0]}.${"A".repeat(43)}`)).status, 400);
  // A link works until its 24 hours are up, and not after.
  env.tick(24 * HOUR - 1000);
  assert.equal((await env.verify(second)).status, 200);
  assert.equal((await env.verify(first)).status, 400, "the account's other confirming links went with it");
  env.tick(2000);
  assert.deepEqual([(await env.verify(env.mail.token("bea@example.com", "verify"))).status], [400]);
  assert.equal((await bea("GET", "/api/me")).body.user.email.confirmed, false);

  // A reset link lasts 1 hour.
  await env.forgot("ann@example.com");
  await env.flush();
  const reset = env.mail.token("ann@example.com", "reset");
  assert.equal(env.db.prepare("SELECT expires_at FROM mail_tokens WHERE kind = 'reset'").get().expires_at * 1000, Date.parse("2026-12-07T13:00:01Z"));
  env.tick(HOUR + 1000);
  assert.deepEqual([(await env.reset(reset)).status, (await env.reset(reset)).body.error], [400, DEAD_LINK]);
});

test("two resets sent at once with one link: exactly one wins", async (t) => {
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  const token = env.mail.token("ann@example.com", "reset");
  const [a, b] = await Promise.all([env.reset(token, "first new password"), env.reset(token, "second new password")]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  const won = a.status === 200 ? "first new password" : "second new password";
  const lost = a.status === 200 ? "second new password" : "first new password";
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: won })).status, 200);
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: lost })).status, 401);
});

// ---------- two at once per visitor, as for sign-in ----------
//
// The routes here that hash a password, or check one, hold a visitor to two requests under way at
// once, as sign-in does (auth.test.js), so one visitor cannot keep the hash queue full.

const TOO_MANY = "Too many sign-ins or sign-ups at once from your network. Wait a moment and try again.";

/**
 * Sends `send()` three times at once with every password hash held: two get places, one hashing and
 * one waiting its turn, and the third is refused at once. Then the hashes run, and the three answers
 * are returned. Every request here comes from one visitor.
 */
async function threeAtOnce(send) {
  const original = crypto.scrypt;
  const held = [];
  crypto.scrypt = (...args) => void held.push(() => original(...args));
  const release = () => {
    crypto.scrypt = original;
    for (const run of held.splice(0)) run();
  };
  try {
    const done = [];
    const three = [1, 2, 3].map(() => send().then((r) => (done.push(r), r)));
    for (let i = 0; i < 1000 && !done.length; i++) await wait(5);
    assert.equal(done.length, 1, "one of the three is answered while the hashes are held");
    assert.deepEqual([done[0].status, done[0].body.error], [429, TOO_MANY]);
    assert.equal(held.length, 1, "one is hashing, and the other waits its turn");
    release();
    return await Promise.all(three);
  } finally {
    release();
  }
}

test("a third reset at once from one visitor is refused before its password is hashed", async (t) => {
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  const token = env.mail.token("ann@example.com", "reset");
  const three = await threeAtOnce(() => env.reset(token, "a brand new password"));
  // Of the two that went on, the first used the link up.
  assert.deepEqual(three.map((r) => r.status).sort(), [200, 400, 429]);
  // The places came back: the next is answered, not refused, and the new password works.
  assert.deepEqual([(await env.reset(token)).status, (await env.reset(token)).body.error], [400, DEAD_LINK]);
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: "a brand new password" })).status, 200);
});

test("a third change of address at once from one visitor is refused before its password is checked", async (t) => {
  const env = await start(t, { limits: { mailAccountPerDay: 10 } });
  const ann = await env.signUp("Ann");
  const three = await threeAtOnce(() => ann("PUT", "/api/me/email", { email: "ann@example.com", password: PASSWORD }));
  assert.deepEqual(three.map((r) => r.status).sort(), [200, 200, 429]);
  assert.deepEqual((await ann("GET", "/api/me")).body.user.email, { address: "ann@example.com", confirmed: false });
  assert.equal((await ann("PUT", "/api/me/email", { email: "ann@example.org", password: PASSWORD })).status, 200, "the places came back");
});

test("a change of address to something that is not an address is refused, and the address and its link stay as they were", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  for (const email of ["not an address", "ann@", "", 7, undefined]) {
    const res = await ann("PUT", "/api/me/email", { email, password: PASSWORD });
    assert.deepEqual([res.status, res.body], [400, { error: "That is not an email address." }], String(email));
  }
  assert.deepEqual((await ann("GET", "/api/me")).body.user.email, { address: "ann@example.com", confirmed: false });
  await env.confirm("ann@example.com");
  assert.equal(env.mail.sent.length, 1, "only sign-up's own email was sent");
});

test("a third removal of the address at once from one visitor is refused before its password is checked", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  const three = await threeAtOnce(() => ann("DELETE", "/api/me/email", { password: PASSWORD }));
  assert.deepEqual(three.map((r) => r.status).sort(), [200, 200, 429]);
  assert.equal((await ann("GET", "/api/me")).body.user.email, null);
  assert.equal((await ann("DELETE", "/api/me/email", { password: PASSWORD })).status, 200, "the places came back");
});

test("a reset past the visitor's password hashes for the 15 minutes is refused, and its link still works after them", async (t) => {
  const env = await start(t, { limits: { hashVisitorPer15Min: 2 } });
  await env.signUp("Pat", "pat@example.com");
  await env.confirm("pat@example.com");
  await env.forgot("pat@example.com");
  await env.flush();
  const token = env.mail.token("pat@example.com", "reset");
  assert.equal((await env.browser()("POST", "/api/login", { name: "Pat", password: PASSWORD })).status, 200);
  const refused = await env.reset(token);
  assert.deepEqual([refused.status, refused.body.error], [429, "Too many sign-ins or sign-ups from your network. Wait 15 minutes and try again."]);
  env.tick(15 * 60 * 1000 + 1);
  assert.equal((await env.reset(token)).status, 200);
});

test("a password reset counts as one of the visitor's password hashes", async (t) => {
  const env = await start(t, { limits: { hashVisitorPer15Min: 2 } });
  await env.signUp("Pat", "pat@example.com");
  await env.confirm("pat@example.com");
  await env.forgot("pat@example.com");
  await env.flush();
  assert.equal((await env.reset(env.mail.token("pat@example.com", "reset"), "a brand new password")).status, 200);
  const r = await env.browser()("POST", "/api/login", { name: "Pat", password: "a brand new password" });
  assert.deepEqual(
    [r.status, r.body.error],
    [429, "Too many sign-ins or sign-ups from your network. Wait 15 minutes and try again."],
    "the sign-up and the reset were the two",
  );
});

test("a confirming link is no reset link, and a reset link is no confirming link", async (t) => {
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  const carl = await env.signUp("Carl", "carl@example.com");
  await env.flush();
  const resetLink = env.mail.token("ann@example.com", "reset");
  const confirmLink = env.mail.token("carl@example.com", "verify");
  // Ann's account is confirmed and her reset link live, with the address unchanged.
  assert.deepEqual([(await env.verify(resetLink)).status, (await env.link("verify", resetLink)).status], [400, 400]);
  assert.deepEqual([(await env.reset(confirmLink)).status, (await env.link("reset", confirmLink)).status], [400, 400]);
  // Neither was used up by the wrong try.
  assert.equal((await env.verify(confirmLink)).status, 200);
  assert.equal((await carl("GET", "/api/me")).body.user.email.confirmed, true);
  assert.equal((await env.reset(resetLink)).status, 200);
});

test("a link says whose account it is for before it is used, and uses nothing up", async (t) => {
  const env = await start(t);
  // Mal types Vic's address into her own account; Vic gets the confirming email.
  await env.signUp("Mal", "vic@example.com");
  await env.flush();
  const squat = env.mail.token("vic@example.com", "verify");
  assert.ok(!env.mail.to("vic@example.com")[0].text.includes("Mal"), "the email does not name Mal's account: the link's page does");
  assert.deepEqual((await env.link("verify", squat)).body, { kind: "verify", name: "Mal", email: "vic@example.com" });
  assert.deepEqual((await env.link("verify", squat)).body.name, "Mal", "asking again works: nothing was used up");
  // A reset link names the account, and only the account.
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  const reset = env.mail.token("ann@example.com", "reset");
  assert.deepEqual((await env.link("reset", reset)).body, { kind: "reset", name: "Ann" });
  assert.equal((await env.reset(reset)).status, 200, "still works after it was looked at");
  assert.deepEqual([(await env.link("reset", reset)).status, (await env.link("reset", reset)).body.error], [400, DEAD_LINK]);
  // A wrong link counts in the lookups' own throttle: the used one above made two.
  const wrong = `${"A".repeat(22)}.${"B".repeat(43)}`;
  for (let i = 0; i < 7; i++) assert.equal((await env.link("verify", wrong)).status, 400);
  assert.deepEqual((await env.link("verify", wrong)).body, { error: DEAD_CONFIRM });
  const shut = await env.link("verify", squat);
  assert.deepEqual([shut.status, shut.body.error], [429, "Too many links that do not work have been opened from your network. Wait 15 minutes, then open the link again."], "shut out of lookups after ten wrong ones");
  env.tick(15 * MINUTE + 1000);
  assert.equal((await env.link("verify", squat)).status, 200, "and let back in 15 minutes later");
});

test("wrong links looked up, as any other site can make the page do, shut nobody out of signing in", async (t) => {
  // Wrong links looked up count only in the lookups' own throttle (the review of PR #263, B3).
  // Here the lookups are sent as the page would send them.
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  for (let i = 0; i < 13; i++) {
    const r = await env.link(i % 2 ? "reset" : "verify", `${String(i).padStart(22, "x")}.${"y".repeat(43)}`);
    assert.equal(r.status, i < 10 ? 400 : 429);
  }
  const login = await env.browser()("POST", "/api/login", { name: "Ann", password: PASSWORD });
  assert.equal(login.status, 200, "sign-in answers as before");
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: "wrong one" })).status, 401);
  assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true }, "and so does Forgot password");
  await env.flush();
  const token = env.mail.token("ann@example.com", "reset");
  assert.equal((await env.reset(token)).status, 200, "and a reset link still works");
  // Pressing Confirm does not go through the lookups' throttle.
  const ann = env.browser();
  assert.equal((await ann("POST", "/api/login", { name: "Ann", password: "a brand new password" })).status, 200);
  assert.equal((await ann("PUT", "/api/me/email", { email: "ann2@example.com", password: "a brand new password" })).status, 200);
  await env.flush();
  assert.equal((await env.link("verify", env.mail.token("ann2@example.com", "verify"))).status, 429);
  assert.equal((await env.verify(env.mail.token("ann2@example.com", "verify"))).status, 200, "pressing Confirm is not held up");
});

test("a reset ends the account's other reset links, and a new or removed address ends every link", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  env.tick(11 * MINUTE); // past the ten minutes in which a new reset link waits for the last
  await env.forgot("ann@example.com");
  await env.flush();
  const [one, two] = env.mail.to("ann@example.com").slice(-2).map((m) => `${TOKEN.exec(m.text)[2]}.${TOKEN.exec(m.text)[3]}`);
  assert.equal((await env.reset(two)).status, 200);
  assert.equal((await env.reset(one)).status, 400, "the other reset link went with the change");

  // Ann signs in again, asks for a reset link, and then changes her address: the link is dead.
  const again = env.browser();
  assert.equal((await again("POST", "/api/login", { name: "Ann", password: "a brand new password" })).status, 200);
  env.tick(HOUR + 1000); // a new hour for the address
  await env.forgot("ann@example.com");
  await env.flush();
  const stale = env.mail.token("ann@example.com", "reset");
  const wrong = await again("PUT", "/api/me/email", { email: "ann@new.example", password: "not it at all" });
  assert.deepEqual([wrong.status, wrong.body], [401, { error: "Wrong password.", wrong_password: true }]);
  assert.equal((await again("GET", "/api/me")).body.user.email.address, "ann@example.com", "a wrong password changes nothing");
  const changed = await again("PUT", "/api/me/email", { email: "Ann@New.example", password: "a brand new password" });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.user.email, { address: "ann@new.example", confirmed: false });
  assert.equal((await env.reset(stale)).status, 400);
  await env.flush();
  const pending = env.mail.token("ann@new.example", "verify");
  // Forgot for the old address sends nothing now, nor for the new one until it is confirmed.
  const count = env.mail.sent.length;
  await env.forgot("ann@example.com");
  await env.forgot("ann@new.example");
  await env.flush();
  assert.equal(env.mail.sent.length, count);

  // Removing it takes the password too, and ends the link waiting to confirm it.
  assert.equal((await again("DELETE", "/api/me/email", { password: "nope nope nope" })).status, 401);
  const removed = await again("DELETE", "/api/me/email", { password: "a brand new password" });
  assert.deepEqual([removed.status, removed.body.user.email], [200, null]);
  assert.equal((await env.verify(pending)).status, 400);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM mail_tokens").get().n, 0);
  assert.equal((await again("POST", "/api/me/email/resend")).status, 409, "no address waits to be confirmed");
  assert.equal((await ann("GET", "/api/me")).status, 401, "the first browser was signed out by the reset");
});

test("an address confirmed on one account is not given away by adding it to another, and is confirmed on only one", async (t) => {
  const env = await start(t, { limits: { mailVisitorPerHour: 100 } });
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  const bob = await env.signUp("Bob");
  const carl = await env.signUp("Carl");
  // The answer for an address another account has confirmed is the answer for a free one.
  const taken = await bob("PUT", "/api/me/email", { email: "ann@example.com", password: PASSWORD });
  const free = await carl("PUT", "/api/me/email", { email: "carl@example.com", password: PASSWORD });
  assert.deepEqual([taken.status, Object.keys(taken.body.user)], [free.status, Object.keys(free.body.user)]);
  assert.deepEqual(taken.body.user.email, { address: "ann@example.com", confirmed: false });
  const dora = await env.signUp("Dora", "ann@example.com");
  assert.deepEqual([dora.answer.email_sent, dora.answer.user.email.confirmed], [true, false]);
  await env.flush();
  // Ann's mailbox is told, with no link in it; Bob and Dora were given none.
  const toAnn = env.mail.to("ann@example.com");
  assert.deepEqual(toAnn.map((m) => m.subject), [
    "Confirm your email address for Snap and Log",
    "This email address is already on a Snap and Log account",
    "This email address is already on a Snap and Log account",
  ]);
  assert.match(toAnn[1].text, /confirmed on your account named Ann,/);
  assert.ok(!TOKEN.test(toAnn[1].text));
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM mail_tokens WHERE user_id IN (?, ?)").get(bob.id, dora.id).n, 0);

  // Two accounts given one address: whichever confirms first has it.
  const eve = await env.signUp("Eve", "x@example.com");
  await env.flush();
  const eveLink = env.mail.token("x@example.com", "verify");
  const finn = await env.signUp("Finn", "x@example.com");
  await env.flush();
  const finnLink = env.mail.token("x@example.com", "verify");
  assert.equal((await env.verify(eveLink)).status, 200);
  const late = await env.verify(finnLink);
  assert.deepEqual([late.status, late.body], [409, { error: TAKEN }]);
  assert.deepEqual((await finn("GET", "/api/me")).body.user.email, { address: "x@example.com", confirmed: false });
  assert.equal((await eve("GET", "/api/me")).body.user.email.confirmed, true);
  // The database holds to it too, whatever the code above it does.
  assert.throws(
    () => env.db.prepare("UPDATE users SET email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(finn.id),
    /UNIQUE constraint failed: users\.email/,
  );
  // And a forgotten password for that address is Eve's.
  await env.forgot("x@example.com");
  await env.flush();
  assert.match(env.mail.to("x@example.com").at(-1).text, /is: Eve\n/);
});

test("an account with no password cannot hold an address, and is never sent a reset link", async (t) => {
  const env = await start(t);
  // An account made with Google: no password. A session for it, as Google sign-in would make.
  const gina = env.db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Gina', '')").run().lastInsertRowid;
  env.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha("gina-session"), gina, Math.floor(Date.now() / 1000) + 3600);
  const b = (method, url, body) => env.browser()(method, url, body, { cookie: "sid=gina-session" });
  assert.equal((await b("GET", "/api/me")).body.user.has_password, false);
  const NO_PASSWORD = "Only an account with a password can have an email address, which is for resetting the password. This one signs in with Google.";
  for (const [method, url, body] of [["PUT", "/api/me/email", { email: "gina@example.com", password: "whatever it is" }], ["DELETE", "/api/me/email", { password: "x" }], ["POST", "/api/me/email/resend"]]) {
    const r = await b(method, url, body);
    assert.deepEqual([r.status, r.body], [409, { error: NO_PASSWORD }], `${method} ${url}`);
  }
  // Even with an address put on it some other way, and a link made for it, there is no reset.
  env.db.prepare("UPDATE users SET email = 'gina@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE id = ?").run(gina);
  await env.forgot("gina@example.com");
  await env.flush();
  assert.equal(env.mail.sent.length, 0);
  const selector = "S".repeat(22);
  const secret = "s".repeat(43);
  env.db.prepare("INSERT INTO mail_tokens (id, secret, user_id, kind, email, expires_at) VALUES (?, ?, ?, 'reset', 'gina@example.com', ?)").run(
    sha(selector), sha(secret), gina, Math.floor(Date.parse("2026-12-06T12:00:00Z") / 1000) + 600,
  );
  assert.deepEqual([(await env.reset(`${selector}.${secret}`)).status, (await env.link("reset", `${selector}.${secret}`)).status], [400, 400]);
  assert.equal(env.db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(gina).pass_hash, "", "no password was made");
});

test("three reset emails an hour go to one address, and no new one while one from the last ten minutes is unused; other emails are counted apart, and nothing is said", async (t) => {
  const env = await start(t, { limits: { mailVisitorPerHour: 100 } });
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com"); // the first other email of the hour, at 12:00
  // Two accounts type Ann's address in, and she is sent a note for each; a third is past the hour's three.
  for (const name of ["Mal", "Max", "Moe"]) await env.signUp(name, "ann@example.com");
  const notes = await logged(() => env.flush());
  assert.equal(env.mail.to("ann@example.com").length, 3);
  assert.deepEqual(skipped(notes), { dropped: 0, quiet: 0, address: 1, day: 0 });
  const resets = () => env.mail.to("ann@example.com").filter((m) => /reset/i.test(m.subject)).length;

  const said = await logged(async () => {
    assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true });
    assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true }, "the same answer");
    await env.flush(); // the first reset, at 12:00, though three other emails went this hour; the second ask waits for it
    env.tick(9 * MINUTE);
    await env.forgot("ann@example.com");
    await env.flush(); // 12:09: still within ten minutes of the last
  });
  assert.equal(resets(), 1);
  assert.deepEqual(skipped(said), { dropped: 0, quiet: 2, address: 0, day: 0 });

  for (const minutes of [2, 11]) {
    env.tick(minutes * MINUTE);
    await env.forgot("ann@example.com");
    await env.flush(); // 12:11 and 12:22: the second and third of the hour
  }
  assert.equal(resets(), 3);
  env.tick(11 * MINUTE);
  const full = await logged(async () => {
    assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true });
    await env.flush(); // 12:33: the hour is used up
  });
  assert.equal(resets(), 3);
  assert.deepEqual(skipped(full), { dropped: 0, quiet: 0, address: 1, day: 0 });
  // Once a link is used, the account holds none, and a new one goes as soon as the hour moves on.
  assert.equal((await env.reset(env.mail.token("ann@example.com", "reset"))).status, 200);
  env.tick(28 * MINUTE); // 13:01: the one sent at 12:00 is out of the hour
  await env.forgot("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  assert.equal(resets(), 4, "one: the second ask found the first's link unused");
});

test("past five reset links in a UTC day, one goes whenever the account holds no working link, and never while it does", async (t) => {
  // The review of PR #263, B1: one visitor with no account asks for Vic's reset at 00:00, 00:11,
  // 00:22, 01:01 and 01:12 UTC. The fifth link runs out at 02:12. Vic, who has forgotten the
  // password, asks at 09:00. With a plain five a day, nothing came until the next UTC day.
  const env = await start(t); // the limits as they are in production
  await env.signUp("Vic", "vic@example.com");
  await env.confirm("vic@example.com");
  env.tick(12 * HOUR); // 2026-12-07T00:00Z
  let at = 0; // minutes past 00:00 UTC
  const ask = async (minute) => {
    env.tick((minute - at) * MINUTE);
    at = minute;
    assert.deepEqual((await env.forgot("vic@example.com")).body, { ok: true }, "the same answer every time");
    await env.flush();
  };
  const resets = () => env.mail.to("vic@example.com").filter((m) => /reset/i.test(m.subject)).length;
  for (const minute of [0, 11, 22, 61, 72]) await ask(minute);
  assert.equal(resets(), 5);
  await ask(90); // 01:30: Vic holds the link of 01:12, which works until 02:12, so none goes
  assert.equal(resets(), 5);
  await ask(133); // 02:13: every link Vic holds has run out
  assert.equal(resets(), 6);
  await ask(150);
  assert.equal(resets(), 6, "and none while that one works");
  await ask(9 * 60); // Vic, at 09:00
  assert.equal(resets(), 7, "Vic's ask at 09:00 is sent a link");
  assert.equal((await env.reset(env.mail.token("vic@example.com", "reset"))).status, 200, "and it works");
  await ask(9 * 60 + 5);
  assert.equal(resets(), 8, "a link used is no link held: another goes");

  // The most one address can be sent in a UTC day.
  const flood = await start(t);
  await flood.signUp("Ann", "ann@example.com");
  await flood.confirm("ann@example.com");
  flood.tick(12 * HOUR); // 2026-12-07T00:00Z
  const said = await logged(async () => {
    for (let minute = 0; minute < 24 * 60; minute += 10) {
      assert.equal((await flood.forgot("ann@example.com")).status, 200);
      await flood.flush();
      flood.tick(10 * MINUTE);
    }
  });
  const sent = flood.mail.to("ann@example.com").filter((m) => /reset/i.test(m.subject)).length;
  assert.equal(sent, 27);
  const { quiet, address } = skipped(said);
  assert.equal(quiet + address, 144 - 27, "every other ask dropped without a word to the asker");
});

test("one visitor may ask for six emails an hour, an address given at sign-up among them, and one account for two confirming emails a day", async (t) => {
  const env = await start(t);
  for (let i = 0; i < 6; i++) assert.equal((await env.forgot(`someone${i}@example.com`)).status, 200);
  const seventh = await env.forgot("someone7@example.com");
  assert.deepEqual([seventh.status, seventh.body.error], [429, "A lot of emails have been asked for from your network in the last hour. Try again in an hour."]);
  // A sign-up with an address goes ahead, keeps the address, and sends nothing.
  const late = await env.signUp("Late", "late@example.com");
  assert.deepEqual([late.answer.email_sent, late.answer.user.email.address], [false, "late@example.com"]);
  await env.flush();
  assert.equal(env.mail.to("late@example.com").length, 0);
  env.tick(HOUR + 1000);
  assert.equal((await env.forgot("someone8@example.com")).status, 200);

  // A sign-up's address counts as one of the visitor's six.
  const other = await start(t);
  for (let i = 0; i < 5; i++) await other.signUp(`Person${i}`, `p${i}@example.com`);
  assert.equal((await other.forgot("someone@example.com")).status, 200);
  assert.equal((await other.forgot("someone@example.com")).status, 429);

  const third = await start(t);
  const ann = await third.signUp("Ann", "ann@example.com"); // the first of the account's two
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  const sixth = await ann("PUT", "/api/me/email", { email: "ann@other.example", password: PASSWORD });
  assert.deepEqual([sixth.status, sixth.body.error], [429, "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours."]);
  assert.equal((await ann("GET", "/api/me")).body.user.email.address, "ann@example.com", "refused before anything changed");
  third.tick(24 * HOUR + 1000);
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
});

test("the day's last emails are kept for resets: other asks are refused once the day has had 60, and a reset past the day's 90 is dropped without saying so", async (t) => {
  const limits = { mailsPerDay: 4, mailResetReserve: 2, mailPerAddressPerHour: 100, mailResetQuietMinutes: 0 };
  const env = await start(t, { limits });
  await env.signUp("Ann", "ann@example.com"); // confirming ask 1
  await env.confirm("ann@example.com"); // sent 1
  await env.signUp("Bob", "bob@example.com"); // confirming ask 2
  await env.flush(); // sent 2
  const carl = await env.signUp("Carl", "carl@example.com");
  assert.deepEqual([carl.answer.email_sent, carl.answer.user.email.address], [false, "carl@example.com"], "kept, to send later");
  const resend = await carl("POST", "/api/me/email/resend");
  assert.deepEqual([resend.status, resend.body.error], [503, "Snap and Log cannot send any more of these emails today. Try again tomorrow."]);
  const said = await logged(async () => {
    for (let i = 0; i < 3; i++) assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true });
    await env.flush(); // sent 3 and 4; the third reset is dropped
  });
  assert.deepEqual(skipped(said), { dropped: 0, quiet: 0, address: 0, day: 1 });
  assert.deepEqual(env.mail.sent.map((m) => m.to), ["ann@example.com", "bob@example.com", "ann@example.com", "ann@example.com"]);
  const day = () => env.db.prepare("SELECT day, reset, verify FROM mail_days").all().map((r) => ({ ...r }));
  assert.deepEqual(day(), [{ day: "2026-12-06", reset: 2, verify: 2 }]);

  // The day's count is in the database, so a restart does not forget it. The restart forgets the
  // day's asks, so Carl's is taken; but the tick holds other emails to their own count sent.
  const restarted = await start(t, { db: env.db, limits });
  assert.equal((await restarted.forgot("ann@example.com")).status, 200);
  const carlAgain = restarted.browser();
  assert.equal((await carlAgain("POST", "/api/login", { name: "Carl", password: PASSWORD })).status, 200);
  assert.equal((await carlAgain("POST", "/api/me/email/resend")).status, 200);
  const after = await logged(() => restarted.flush());
  assert.equal(restarted.mail.sent.length, 0);
  assert.deepEqual(skipped(after), { dropped: 0, quiet: 0, address: 0, day: 2 });

  // A new UTC day: room again, and the earlier days are forgotten.
  env.tick(24 * HOUR);
  assert.equal((await carl("POST", "/api/me/email/resend")).status, 200);
  await env.flush();
  assert.equal(env.mail.to("carl@example.com").length, 1);
  assert.deepEqual(day(), [{ day: "2026-12-07", reset: 0, verify: 1 }]);
});

test("a first reset on a day whose emails are all sent does not go: the day's cap holds whether or not the account holds a working link", async (t) => {
  const env = await start(t, { limits: { mailsPerDay: 2, mailResetReserve: 0 } });
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com"); // the day's first email
  await env.signUp("Bob", "bob@example.com");
  await env.flush(); // and its last
  const said = await logged(async () => {
    assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true });
    await env.flush();
  });
  assert.deepEqual(skipped(said), { dropped: 0, quiet: 0, address: 0, day: 1 });
  assert.equal(env.mail.to("ann@example.com").length, 1, "only the confirming email");
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM mail_tokens WHERE kind = 'reset'").get().n, 0, "and no reset link made");
  env.tick(24 * HOUR); // the next UTC day
  await env.forgot("ann@example.com");
  await env.flush();
  assert.equal(env.mail.token("ann@example.com", "reset").length, 66, "then it goes");
});

test("no answer depends on how many emails were sent, so a full day tells nobody which addresses have accounts", async (t) => {
  // The same asks on two apps, but for an address confirmed on an account in one and on nothing in
  // the other. In the first the day's emails run out; every answer after is the same in both.
  const limits = { mailsPerDay: 3, mailResetReserve: 0, mailResetQuietMinutes: 0, mailVisitorPerHour: 100 };
  const answers = [];
  for (const asked of ["ann@example.com", "nobody@example.com"]) {
    const env = await start(t, { limits });
    await env.signUp("Ann", "ann@example.com");
    await env.confirm("ann@example.com"); // 1 sent
    const carl = await env.signUp("Carl", "carl@example.com");
    await env.flush(); // 2 sent
    await env.forgot(asked);
    await env.flush(); // 3 sent if `asked` is Ann's, and the day is full
    const dora = await env.signUp("Dora", "dora@example.com");
    answers.push([
      (await env.forgot("someone@example.com")).status,
      (await env.forgot("ann@example.com")).status,
      (await carl("POST", "/api/me/email/resend")).status,
      dora.answer.email_sent,
    ]);
  }
  assert.deepEqual(answers[0], answers[1]);
  // Dora's is the day's third ask for a confirming email, and Carl's again the fourth: refused.
  assert.deepEqual(answers[0], [200, 200, 503, true]);
});

test("whether a confirming email comes does not depend on whether a reset just went", async (t) => {
  // The review of PR #263, B4: confirming emails stopped at 60 emails of either kind, so with the
  // day at 59, the asker's own confirming email came only if the address asked about just before
  // had no account. Here at small limits: confirming emails stop at 2 of their own.
  const outcome = {};
  for (const target of ["ann@example.com", "nobody@example.com"]) {
    const env = await start(t, { limits: { mailsPerDay: 4, mailResetReserve: 2 } });
    await env.signUp("Ann", "ann@example.com");
    await env.confirm("ann@example.com"); // 1 sent
    const kim = await env.signUp("Kim"); // the asker, with an address of their own not yet given
    await env.forgot(target); // a reset to Ann makes 2 sent
    assert.equal((await kim("PUT", "/api/me/email", { email: "kim@example.com", password: PASSWORD })).status, 200);
    await env.flush();
    outcome[target] = env.mail.to("kim@example.com").length;
  }
  assert.deepEqual(outcome, { "ann@example.com": 1, "nobody@example.com": 1 });
});

test("with no mailer, or no PUBLIC_URL, no address can be given and the routes say email is not set up", async (t) => {
  const OFF = "Email is not set up on this server yet, so no email can be sent.";
  for (const options of [{ mail: null }, { publicUrl: "" }]) {
    const env = await start(t, options);
    assert.deepEqual((await env.browser()("GET", "/api/config")).body, { google: false, google_app: false, apple: false, mail: false, signup: "invite", consent: HEALTH_CONSENT });
    const refused = await env.browser()("POST", "/api/register", { name: "Ann", password: PASSWORD, familyCode: "pancakes", ...BOXES, email: "ann@example.com" });
    assert.deepEqual([refused.status, refused.body.error], [503, `${OFF} Leave the email address out for now; you can add it in Settings later.`]);
    const ann = await env.signUp("Ann", "");
    assert.equal(ann.answer.user.email, null);
    assert.equal("email_sent" in ann.answer, false);
    assert.deepEqual([(await env.forgot("ann@example.com")).status], [503]);
    assert.deepEqual((await ann("PUT", "/api/me/email", { email: "ann@example.com", password: PASSWORD })).body, { error: OFF });
    await env.flush(); // nothing to do, and nothing written
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM mail_days").get().n, 0);
  }
});

test("a full database still takes an address, confirms it, and resets a password", async (t) => {
  const before = await start(t);
  await before.signUp("Ann", "ann@example.com");
  await before.confirm("ann@example.com");
  await before.signUp("Bob");
  // The same database, now past its full size.
  const env = await start(t, { db: before.db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
  const refused = await env.browser()("POST", "/api/register", { name: "Cy", password: PASSWORD, familyCode: "pancakes", ...BOXES });
  assert.equal(refused.status, 507, "it is full");
  assert.equal((await env.forgot("ann@example.com")).status, 200);
  await env.flush();
  assert.equal((await env.reset(env.mail.token("ann@example.com", "reset"))).status, 200);
  const bob = env.browser();
  assert.equal((await bob("POST", "/api/login", { name: "Bob", password: PASSWORD })).status, 200);
  assert.equal((await bob("PUT", "/api/me/email", { email: "bob@example.com", password: PASSWORD })).status, 200);
  await env.confirm("bob@example.com");
  assert.equal((await bob("DELETE", "/api/me/email", { password: PASSWORD })).status, 200);
});

test("a tick that fails keeps its asks for the next, once", async (t) => {
  const env = await start(t);
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  // A trigger that refuses every new link, as a full disk would refuse the write.
  env.db.exec("CREATE TEMP TRIGGER no_links BEFORE INSERT ON mail_tokens BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const said = await logged(async () => {
    await env.flush();
    await env.flush();
    await env.flush();
  });
  assert.deepEqual(said.filter((line) => line.startsWith("Mail: the email tick failed")), [
    "Mail: the email tick failed (disk full); 1 of its 1 asks wait for the next.",
    "Mail: the email tick failed (disk full); 0 of its 1 asks wait for the next.",
  ]);
  assert.equal(env.mail.to("ann@example.com").length, 1, "only the confirming email");
  // Nothing of a failed tick was kept: no count, and no link.
  assert.equal(env.db.prepare("SELECT reset FROM mail_days").get().reset, 0);
  env.db.exec("DROP TRIGGER no_links");
  await env.forgot("ann@example.com");
  await env.flush();
  assert.equal(env.mail.to("ann@example.com").length, 2, "the address's hour was not used up by the failed ones");
});

test("the routes a signed-out visitor uses take only a small JSON body, and a wrong link pressed counts as a wrong try", async (t) => {
  const env = await start(t);
  for (const url of ["/api/password/forgot", "/api/password/reset", "/api/email/verify", "/api/email/link"]) {
    const b = env.browser();
    assert.equal((await b("POST", url, "email=a@b.example", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415, url);
    assert.equal((await b("POST", url, "{}", { "Content-Type": "text/plain" })).status, 415, url);
    assert.equal((await b("POST", url, { email: "a@b.example", token: "x", password: "p".repeat(2100) })).status, 413, url);
  }
  assert.deepEqual((await env.forgot("not an address")).body, { error: "That is not an email address." });
  assert.equal((await env.reset("abc.def", "short")).status, 400, "too short a password");
  // Ten wrong links pressed (Confirm, or Save), and this visitor is shut out of every way in for 15
  // minutes. Looking a link up is counted apart, and is not shut out by these.
  const wrong = `${"A".repeat(22)}.${"B".repeat(43)}`;
  for (let i = 0; i < 5; i++) {
    assert.equal((await env.verify(wrong)).status, 400);
    assert.deepEqual((await env.reset(wrong)).body, { error: DEAD_LINK });
  }
  for (const r of [await env.verify(wrong), await env.reset(wrong), await env.forgot("ann@example.com")]) {
    assert.deepEqual([r.status, r.body.error], [429, "Too many tries. Wait 15 minutes."]);
  }
  assert.equal((await env.browser()("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 429);
  assert.deepEqual((await env.link("reset", wrong)).body, { error: DEAD_LINK });
});

test("email asks are counted by IPv6 /48 as well as by visitor, so many /64s of one network are held to 60 an hour", async (t) => {
  // Behind Cloudflare, as in production: the request comes from an edge server's address, and
  // CF-Connecting-IP names the visitor.
  const env = await start(t, { secureCookies: true });
  const from = (net, host) => ({ "X-Forwarded-For": "2606:4700::1111", "CF-Connecting-IP": `2001:db8:${net}:${host}::1` });
  const ask = (headers) => env.browser()("POST", "/api/password/forgot", { email: "someone@example.com" }, headers);
  for (let i = 0; i < 6; i++) assert.equal((await ask(from(1, 0))).status, 200);
  assert.equal((await ask(from(1, 0))).status, 429, "one /64: six an hour");
  for (let host = 1; host < 10; host++) for (let i = 0; i < 6; i++) assert.equal((await ask(from(1, host))).status, 200);
  const refused = await ask(from(1, 10));
  assert.deepEqual([refused.status, refused.body.error], [429, "A lot of emails have been asked for from your network in the last hour. Try again in an hour."]);
  assert.equal((await ask(from(2, 0))).status, 200, "another /48 is not held up");
  env.tick(HOUR + 1000);
  assert.equal((await ask(from(1, 10))).status, 200, "and the hour moves on");
});

// The confirming-email caps (issue #285) and the cap on the reset links an account uses (issue
// #276). Behind Cloudflare, as in production, so a test can be two visitors: an edge server's
// address, and CF-Connecting-IP naming the visitor.
const EDGE = "2606:4700::1111";
const via = (ip) => ({ "X-Forwarded-For": EDGE, "CF-Connecting-IP": ip });

test("twelve accounts asking five times each cannot use up the day's confirming emails: a real person still gets one", async (t) => {
  // The review of PR #271: 12 accounts, 5 asks each, used all 60 and a real person got a 503.
  const env = await start(t, { secureCookies: true, limits: { mailVisitorPerHour: 1e6 } });
  const attacker = via("198.51.100.7");
  let made = 0;
  const said = [];
  for (let i = 0; i < 12; i++) {
    const b = env.browser();
    const r = await b("POST", "/api/register", { name: `Mal${i}`, password: PASSWORD, familyCode: "pancakes", ...BOXES, email: `mal${i}@example.com` }, attacker);
    assert.equal(r.status, 201);
    if (r.body.email_sent) made++;
    for (let j = 0; j < 4; j++) {
      const again = await b("POST", "/api/me/email/resend", undefined, attacker);
      if (again.status === 200) made++;
      else {
        assert.equal(again.status, 429, "a plain refusal, never a 503");
        said.push(again.body.error);
      }
    }
  }
  assert.equal(made, 8, "the visitor's eight, however many accounts it made");
  assert.equal(said.length, 48 - 4, "48 asks to send it again, four let through, and no sign-up past the eighth ask kept its email");
  assert.ok(said.every((e) => /^(This account has asked for 2 emails in the last 24 hours, the most it can\. Try again in about \d+ (hours|minutes)|A lot of confirming emails have been asked for from your network in the last 24 hours\. Try again in 24 hours)\.$/.test(e)), said[0]);
  // Dana, from another address, signs up and is sent her link.
  const r = await env.browser()("POST", "/api/register", { name: "Dana", password: PASSWORD, familyCode: "pancakes", ...BOXES, email: "dana@example.com" }, via("203.0.113.9"));
  assert.equal(r.body.email_sent, true);
  await env.flush();
  assert.equal(env.mail.to("dana@example.com").length, 1);
  assert.equal(env.mail.sent.length, 9, "the attacker's eight and Dana's one");
});

test("one account may ask for two confirming emails in 24 hours, and is told when it may ask again", async (t) => {
  const env = await start(t, { limits: { mailVisitorPerHour: 1e6, mailVisitorConfirmPerDay: 1e6, mailNetworkConfirmPerDay: 1e6 } });
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  env.tick(5 * HOUR);
  const third = await ann("POST", "/api/me/email/resend");
  assert.deepEqual([third.status, third.body.error], [429, "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 19 hours."]);
  env.tick(18 * HOUR + 59 * MINUTE + 30_000);
  assert.match((await ann("POST", "/api/me/email/resend")).body.error, /Try again in about 1 minute\.$/);
  env.tick(MINUTE);
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200, "the first ask has aged out");
});

test("one visitor, or one IPv6 /48, may ask for only so many confirming emails a day, whatever accounts it makes", async (t) => {
  const env = await start(t, { secureCookies: true, limits: { mailVisitorPerHour: 1e6, mailNetworkPerHour: 1e6, mailVisitorConfirmPerDay: 3, mailNetworkConfirmPerDay: 5 } });
  const signUp = async (name, headers) => {
    const r = await env.browser()("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES, email: `${name}@example.com` }, headers);
    assert.equal(r.status, 201);
    return r.body.email_sent;
  };
  const home = via("198.51.100.20");
  assert.deepEqual([await signUp("a1", home), await signUp("a2", home), await signUp("a3", home), await signUp("a4", home)], [true, true, true, false]);
  assert.equal(await signUp("b1", via("198.51.100.21")), true, "another visitor is not held");
  // Three /64s of one /48: each is under its own three, the /48 holds them to five.
  const net = (host) => via(`2001:db8:7:${host}::1`);
  assert.deepEqual(
    [await signUp("c1", net(1)), await signUp("c2", net(1)), await signUp("c3", net(2)), await signUp("c4", net(2)), await signUp("c5", net(3)), await signUp("c6", net(3))],
    [true, true, true, true, true, false],
  );
  assert.equal((await env.browser()("POST", "/api/password/forgot", { email: "x@example.com" }, home)).status, 200, "a forgotten password is not held by this");
  env.tick(24 * HOUR + 1000);
  assert.equal(await signUp("a5", home), true, "a day on");
  assert.equal(await signUp("c7", net(3)), true);
});

test("requests to change the address sent at once cannot all pass the confirming caps, and the time a person is told is a time they are let in", async (t) => {
  // The review of PR #293: PUT /api/me/email checked the caps, then waited for the password's
  // hash, then counted, so every request that arrived together read the same old count.
  const env = await start(t, {
    secureCookies: true,
    limits: { mailVisitorPerHour: 1e6, mailNetworkPerHour: 1e6, mailVisitorConfirmPerDay: 3, mailNetworkConfirmPerDay: 5 },
  });
  const signUp = async (name, headers, email) => {
    const b = env.browser();
    const r = await b("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES, ...(email ? { email } : {}) }, headers);
    assert.equal(r.status, 201);
    return b;
  };
  const put = (b, address, headers) => b("PUT", "/api/me/email", { email: address, password: PASSWORD }, headers);
  const taken = (results) => results.filter((r) => r.status === 200).length;

  // One account, one ask made at sign-up and a cap of two: of two at once, one passes.
  const ann = await signUp("ann", via("198.51.100.30"), "ann@example.com");
  env.tick(HOUR);
  const both = await Promise.all([put(ann, "ann1@example.com", via("198.51.100.30")), put(ann, "ann2@example.com", via("198.51.100.30"))]);
  assert.equal(taken(both), 1);
  assert.match(both.find((r) => r.status === 429).body.error, /^This account has asked for 2 emails/);
  env.tick(HOUR);
  const told = await ann("POST", "/api/me/email/resend", undefined, via("198.51.100.30"));
  assert.equal(told.body.error, "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 22 hours.");
  env.tick(22 * HOUR - 1000);
  assert.equal((await ann("POST", "/api/me/email/resend", undefined, via("198.51.100.30"))).status, 429, "not before");
  env.tick(2000);
  assert.equal((await ann("POST", "/api/me/email/resend", undefined, via("198.51.100.30"))).status, 200, "and then, at the time told, it goes");

  // One visitor at two of its three: two accounts of its own, asking at once, get one.
  const home = via("198.51.100.31");
  await signUp("v1", home, "v1@example.com");
  await signUp("v2", home, "v2@example.com");
  const x = await signUp("vx", home);
  const y = await signUp("vy", home);
  const pair = await Promise.all([put(x, "x@example.com", home), put(y, "y@example.com", home)]);
  assert.equal(taken(pair), 1);

  // One /48 at four of its five, from different /64s: two at once get one.
  const net = (host) => via(`2001:db8:9:${host}::1`);
  for (let i = 1; i <= 4; i++) await signUp(`n${i}`, net(i), `n${i}@example.com`);
  const p = await signUp("np", net(5));
  const q = await signUp("nq", net(6));
  const wide = await Promise.all([put(p, "p@example.com", net(5)), put(q, "q@example.com", net(6))]);
  assert.equal(taken(wide), 1);
});

test("a cap's message says one hour, not 1 hours, and a network's names no time that dates someone else's ask", async (t) => {
  const env = await start(t, { secureCookies: true, limits: { mailVisitorPerHour: 1e6, mailVisitorConfirmPerDay: 1e6, mailNetworkConfirmPerDay: 1e6 } });
  const home = via("198.51.100.40");
  const b = env.browser();
  assert.equal((await b("POST", "/api/register", { name: "hr", password: PASSWORD, familyCode: "pancakes", ...BOXES, email: "hr@example.com" }, home)).status, 201);
  assert.equal((await b("POST", "/api/me/email/resend", undefined, home)).status, 200);
  env.tick(23 * HOUR);
  assert.match((await b("POST", "/api/me/email/resend", undefined, home)).body.error, /Try again in about 1 hour\.$/);

  // When the account's cap and the network's both refuse, the network's answer is given: it
  // names no time, and the account's sooner time would be followed by a second refusal.
  const both = await start(t, { secureCookies: true, limits: { mailVisitorPerHour: 1e6, mailVisitorConfirmPerDay: 2 } });
  const c = both.browser();
  await c("POST", "/api/register", { name: "cc", password: PASSWORD, familyCode: "pancakes", ...BOXES, email: "cc@example.com" }, home);
  await c("POST", "/api/me/email/resend", undefined, home);
  const refused = await c("POST", "/api/me/email/resend", undefined, home);
  assert.equal(refused.body.error, "A lot of confirming emails have been asked for from your network in the last 24 hours. Try again in 24 hours.");
});

test("an account may use three reset links a day; two accounts using every link at once no longer empty the day, and a victim is still served", async (t) => {
  // The third and fourth reviews of PR #263: two accounts, each using its link at once so it
  // never holds a working one, were sent a reset after reset until the day's 90 were gone.
  const env = await start(t, { limits: { mailVisitorPerHour: 1e6, mailPerAddressPerHour: 1e6, mailResetQuietMinutes: 0, mailVisitorConfirmPerDay: 1e6, mailAccountPerDay: 1e6 } });
  for (const name of ["Mal1", "Mal2", "Vic"]) {
    await env.signUp(name, `${name.toLowerCase()}@example.com`);
    await env.confirm(`${name.toLowerCase()}@example.com`);
  }
  const resets = (address) => env.mail.to(address).filter((m) => /reset/i.test(m.subject)).length;
  const said = await logged(async () => {
    for (let round = 0; round < 10; round++) {
      for (const address of ["mal1@example.com", "mal2@example.com"]) {
        const before = resets(address);
        assert.deepEqual((await env.forgot(address)).body, { ok: true }, "the same answer every time");
        await env.flush();
        if (resets(address) > before) assert.equal((await env.reset(env.mail.token(address, "reset"))).status, 200);
      }
    }
  });
  assert.deepEqual([resets("mal1@example.com"), resets("mal2@example.com")], [3, 3]);
  assert.equal(env.db.prepare("SELECT reset FROM mail_days").get().reset, 6, "six of the day's emails, where twenty went before");
  assert.equal(skipped(said).address, 14, "the rest dropped without a word to the asker");
  // Vic's links are asked for by others and never used: Vic is served past the cap.
  for (let i = 0; i < 4; i++) {
    env.tick(2 * HOUR); // each link has run out by the next ask
    await env.forgot("vic@example.com");
    await env.flush();
  }
  assert.equal(resets("vic@example.com"), 4);
  assert.equal((await env.reset(env.mail.token("vic@example.com", "reset"))).status, 200, "and Vic uses one");
  // A day on, the account that used its three may be sent more.
  env.tick(24 * HOUR);
  await env.forgot("mal1@example.com");
  await env.flush();
  assert.equal(resets("mal1@example.com"), 4);
});

test("past 200 asks waiting for one tick, each new ask takes a random one's place, and the tick says so in one line", async (t) => {
  // server/auth.js writes a line of hash timings on the real clock, up to a minute after a sign-up,
  // so it could fall among the tick's lines, which are read in order below.
  setHashTimingLog(() => {});
  t.after(() => setHashTimingLog());
  const env = await start(t, { limits: { mailVisitorPerHour: 1e6 } });
  await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  // The log is read from the first ask: a line per ask dropped could fill the log (the review's B2).
  const said = await logged(async () => {
    for (let i = 0; i < 400; i++) assert.deepEqual((await env.forgot(`junk${i}@nowhere.example`)).body, { ok: true });
    assert.deepEqual((await env.forgot("ann@example.com")).body, { ok: true }, "the same answer");
    await env.flush();
  });
  const [tick, ...rest] = said;
  assert.ok(tick.startsWith("Mail: this tick") && rest.every((line) => /^Mail: the reset email for account \d+ was sent\.$/.test(line)), said.join("\n"));
  assert.deepEqual(skipped(said), { dropped: 201, quiet: 0, address: 0, day: 0 });
  // Whether Ann's was kept is chance: 200 in 401. test/mail.test.js checks the chances.
  assert.ok(env.mail.to("ann@example.com").length <= 2);
});

test("no link reaches the log, and every link is built from PUBLIC_URL whatever host the request names", async (t) => {
  const env = await start(t);
  let tokens = [];
  const said = await logged(async () => {
    await env.signUp("Ann", "ann@example.com");
    await env.confirm("ann@example.com");
    // Asked for with a forged Host and X-Forwarded-Host; fetch would not send a Host of our choosing.
    const forged = await new Promise((resolve, reject) => {
      const req = http.request(`${env.base}/api/password/forgot`, {
        method: "POST", headers: { "Content-Type": "application/json", Host: "evil.example", "X-Forwarded-Host": "evil.example" },
      }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ email: "ann@example.com" }));
    });
    assert.equal(forged, 200);
    await env.flush();
    const reset = env.mail.token("ann@example.com", "reset"); // checks the link is PUBLIC_URL's
    assert.ok(!env.mail.to("ann@example.com").some((m) => (m.text + m.html).includes("evil.example")));
    assert.equal((await env.reset(reset)).status, 200);
    // A send that fails is logged, by kind and account.
    env.mail.fail();
    await env.forgot("ann@example.com");
    await env.flush();
    tokens = env.db.prepare("SELECT 1 FROM mail_tokens").all(); // made, though not sent
  });
  assert.equal(tokens.length, 1);
  assert.ok(said.some((line) => /^Mail: the reset email for account \d+ was not sent: Resend answered 422 validation_error\.$/.test(line)), said.join("\n"));
  const links = env.mail.sent.map((m) => TOKEN.exec(m.text)).filter(Boolean);
  assert.equal(links.length, 2);
  for (const line of said) {
    assert.ok(!/(verify|reset)=/.test(line), line);
    for (const m of links) assert.ok(!line.includes(m[2]) && !line.includes(m[3]), line);
    assert.ok(!line.includes("ann@example.com"), line);
  }
  // The page keeps a link's token out of what it sends to other sites.
  assert.equal((await env.browser()("GET", "/")).headers.get("referrer-policy"), "same-origin");
});

test("the page takes a link's token off the address bar, at start and when only the fragment changes", () => {
  // No test here runs a browser; this checks the wiring that was walked by hand. A link opened in a
  // tab already on the app changes only the fragment and does not load the page again.
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const take = /function takeMailLink\(\) \{[\s\S]*?\n\}/.exec(source)?.[0] ?? "";
  assert.match(take, /location\.hash/);
  assert.match(take, /history\.replaceState\(null, "", location\.pathname \+ location\.search\)/);
  assert.match(take, /lookUpMailLink\(m\)/, "whose account it is for is asked at once");
  assert.match(source, /addEventListener\("hashchange", \(\) => \{\s*if \(takeMailLink\(\)\) render\(\);/);
  assert.match(source, /\(async \(\) => \{\s*takeMailLink\(\);/, "read before anything else at start");
});

test("a link's screen shows no form until the lookup names its account, a 429 included, and warns a person signed in to another", () => {
  // viewMailLink is cut from public/app.js and run with a stand-in for h() that builds plain objects.
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const code = /function viewMailLink\(\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(code, "found in public/app.js");
  const h = (tag, attrs, ...kids) => ({ tag, attrs, kids: kids.flat().filter((k) => k != null && k !== false) });
  const text = (n) => (typeof n === "string" ? n : n.kids.map(text).join(" "));
  const find = (n, f) => (typeof n === "string" ? [] : [...(f(n) ? [n] : []), ...n.kids.flatMap((k) => find(k, f))]);
  const button = (n, label) => find(n, (x) => x.tag === "button" && text(x) === label).length;
  const state = { error: "" };
  const view = new Function("h", "state", "go", "render", "run", "api", `${code}\nreturn viewMailLink;`)(h, state, () => {}, () => {}, () => {}, async () => {});
  const show = (mailLink, user = null) => {
    Object.assign(state, { mailLink, user });
    return view();
  };
  const bob = { name: "Bob" };
  const warning = (n, words) => find(n, (x) => x.tag === "p" && text(x).includes(words));

  // Not yet known, or dead: nothing to press but Continue.
  for (const m of [{ kind: "reset", token: "t" }, { kind: "verify", token: "t" }]) {
    const page = show(m);
    assert.match(text(page), /Checking the link…/);
    assert.equal(button(page, "Save new password") + button(page, "Confirm"), 0);
  }
  const dead = show({ kind: "reset", token: "t", dead: "This link has run out." });
  assert.match(text(dead), /This link has run out\./);
  assert.equal(button(dead, "Save new password"), 0);
  // A 429 from the lookup is no form either: a reset link shown unnamed could be someone else's
  // (round four).
  for (const kind of ["reset", "verify"]) {
    const page = show({ kind, token: "t", dead: "This link could not be checked just now. Wait 15 minutes, then open the link again." }, bob);
    assert.match(text(page), /could not be checked just now/);
    assert.equal(button(page, "Save new password") + button(page, "Confirm"), 0);
    assert.equal(find(page, (x) => x.tag === "input" || x.tag === "form").length, 0);
  }

  // Known: named, and a person signed in to another account is warned in red.
  const reset = { kind: "reset", token: "t", about: { kind: "reset", name: "Ann" } };
  let page = show(reset);
  assert.match(text(page), /This sets a new password for the Snap and Log account named Ann\./);
  assert.equal(warning(page, "If that is not your account, press Cancel.")[0].attrs.class, "muted small");
  assert.equal(find(page, (x) => x.tag === "input" && x.attrs.name === "username")[0].attrs.value, "Ann");
  page = show(reset, bob);
  assert.equal(warning(page, "You are signed in as Bob, a different account. If Ann is not your account, press Cancel.")[0].attrs.class, "error");
  page = show(reset, { name: "Ann" });
  assert.equal(warning(page, "If that is not your account, press Cancel.")[0].attrs.class, "muted small");
  const verify = { kind: "verify", token: "t", about: { kind: "verify", name: "Ann", email: "ann@example.com" } };
  page = show(verify, bob);
  assert.match(text(page), /This confirms ann@example\.com for the Snap and Log account named Ann\./);
  assert.equal(warning(page, "You are signed in as Bob, a different account. If Ann is not your account, do not press Confirm.")[0].attrs.class, "error");
  assert.match(text(show({ kind: "verify", done: true, email: "ann@example.com", name: "Ann" })), /ann@example\.com is confirmed for the account named Ann\./);
});

test("the page looks a link up at most once, and never one of the wrong shape", async () => {
  // Any other site can open the page with a fragment of its choosing (the review of PR #263, B3).
  // lookUpMailLink is cut from public/app.js and run here with a stand-in for its api().
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const code = /\/\/ The shape of every link's token[\s\S]*?\nfunction lookUpMailLink\(m\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(code, "found in public/app.js");
  assert.match(code, /const MAIL_TOKEN = \/\^\[A-Za-z0-9_-\]\{22\}\\\.\[A-Za-z0-9_-\]\{43\}\$\/;/, "the shape of newMailToken's tokens");
  const asked = [];
  const api = async (method, url, body) => {
    asked.push(body.token);
    const fail = { b: 400, c: 429, d: 503 }[body.token[0]];
    if (fail) throw Object.assign(new Error(`answered ${fail}`), { status: fail });
    return { kind: body.kind, name: "Ann" };
  };
  const state = {};
  const lookUp = new Function("api", "state", "render", `${code}\nreturn lookUpMailLink;`)(api, state, () => {});
  const token = (c) => `${c.repeat(22)}.${c.repeat(43)}`;
  const open = async (kind, value) => {
    const m = { kind, token: value };
    state.mailLink = m;
    lookUp(m);
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    return m;
  };
  for (const bad of ["", "x0", `${token("a")}x`, token("a").replace(".", "-"), `${"a".repeat(22)}.${"a".repeat(42)}=`]) {
    assert.deepEqual(await open("verify", bad), { kind: "verify", token: bad, dead: "This link has run out or has been used already. Ask for a new one in Settings." });
  }
  assert.equal((await open("reset", "x0")).dead, "This link has run out or has been used already. Ask for a new one.");
  assert.deepEqual(asked, [], "none of the wrong shape was sent");
  assert.deepEqual((await open("reset", token("a"))).about, { kind: "reset", name: "Ann" });
  assert.deepEqual((await open("reset", token("a"))).about, { kind: "reset", name: "Ann" }, "the same link again: the same answer");
  assert.equal((await open("verify", token("a"))).about.kind, "verify", "a link of the other kind is another link");
  assert.equal((await open("reset", token("b"))).dead, "answered 400");
  assert.equal((await open("reset", token("b"))).dead, "answered 400");
  assert.deepEqual(asked, [token("a"), token("a"), token("b")]);
  // No answer (too many wrong links, or no connection) is not kept: the same link may be asked again.
  // Too many wrong links: said plainly, with no account, so no form is shown.
  for (let i = 0; i < 2; i++) {
    const m = await open("reset", token("c"));
    assert.equal(m.dead, "This link could not be checked just now. answered 429");
    assert.equal(m.about, undefined);
  }
  assert.deepEqual(asked.slice(3), [token("c"), token("c")]);
  assert.equal((await open("reset", token("d"))).dead, "answered 503", "any other failure is said as it is");
  assert.equal(asked.length, 6);
});

test("an admin account's address is sent no reset email, and the ask is answered and handled as an unknown address's is", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.signUp("Bea", "bea@example.com");
  await env.confirm("bea@example.com");
  assert.deepEqual(setAdmins(env.db, [ann.id]), []);
  await env.flush();
  const before = env.mail.sent.length;

  const answers = [];
  for (const address of ["ann@example.com", "nobody@example.com"]) {
    env.sql.seen = [];
    env.sql.on = true;
    const r = await env.forgot(address);
    await wait(30);
    env.sql.on = false;
    answers.push({ status: r.status, body: r.body, headers: [...r.headers].filter(([k]) => k !== "date") });
    assert.deepEqual(env.sql.seen.filter((s) => MAIL_TABLES.test(s)), [], `nothing about ${address} is looked up`);
    assert.deepEqual(env.sql.seen.filter((s) => WRITES.test(s)), [], `nothing is written for ${address}`);
  }
  assert.deepEqual(answers[0], answers[1]);
  assert.deepEqual(answers[0].body, { ok: true });

  // The tick drops it: no email, no link made, and the tick's one transaction runs as it does for any ask.
  env.sql.seen = [];
  env.sql.on = true;
  await env.flush();
  env.sql.on = false;
  assert.deepEqual(env.sql.seen.filter((s) => /^(BEGIN|COMMIT)$/.test(s)), ["BEGIN", "COMMIT"]);
  assert.equal(env.mail.sent.length, before);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM mail_tokens WHERE kind = 'reset'").get().n, 0);

  // An account that is not an admin is still sent one.
  await env.forgot("bea@example.com");
  await env.flush();
  assert.equal(env.mail.to("bea@example.com").at(-1).subject, "Reset your Snap and Log password");
});

test("a reset link made before its account became an admin is refused, and changes nothing", async (t) => {
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  await env.confirm("ann@example.com");
  await env.forgot("ann@example.com");
  await env.flush();
  const token = env.mail.token("ann@example.com", "reset");
  const hashBefore = env.db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(ann.id).pass_hash;
  assert.equal((await env.link("reset", token)).status, 200, "the link works while the account is no admin's");

  setAdmins(env.db, [ann.id]); // what a start does with ADMIN_USER_IDS
  const looked = await env.link("reset", token);
  assert.deepEqual([looked.status, looked.body.error], [400, DEAD_LINK]);
  const reset = await env.reset(token);
  assert.deepEqual([reset.status, reset.body.error], [400, DEAD_LINK]);
  assert.equal(env.db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(ann.id).pass_hash, hashBefore, "the password is as it was");
  assert.equal((await ann("GET", "/api/me")).status, 200, "and her sessions go on");

  // Off the list at the next start, the same link works again until it runs out.
  setAdmins(env.db, []);
  assert.equal((await env.reset(token)).status, 200);
});

test("Settings tells an admin whether email reset is off, and warns an admin with no confirmed address", () => {
  // emailCard is cut from public/app.js and run with a stand-in for h() that builds plain objects.
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const code = /function emailCard\(\) \{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(code, "found in public/app.js");
  const h = (tag, attrs, ...kids) => ({ tag, attrs, kids: kids.flat(Infinity).filter((k) => k != null && k !== false) });
  const text = (n) => (typeof n === "string" ? n : n.kids.map(text).join(" "));
  const state = { config: { mail: true, google: false }, user: null };
  const card = new Function("h", "state", "run", "api", "noEmailWarning", `${code}\nreturn emailCard;`)(h, state, () => {}, async () => {}, () => "NO-ADMIN-WARNING");
  const shown = (role, email) => {
    state.user = { name: "Ann", has_password: true, role, email };
    state.emailForm = undefined;
    return text(card());
  };
  const confirmed = { address: "ann@example.com", confirmed: true };
  assert.match(shown("admin", confirmed), /Email reset is off for this account: if you forget your password, the host resets it\./);
  assert.doesNotMatch(shown("admin", confirmed), /Forgot password\?/);
  assert.match(shown("user", confirmed), /"Forgot password\?" on the sign-in screen emails it a link/);
  assert.match(shown("admin", null), /Without a confirmed email address, the host cannot bring back a forgotten password for this account\./);
  assert.match(shown("admin", { address: "ann@example.com", confirmed: false }), /the host cannot bring back a forgotten password/);
  assert.match(shown("user", null), /NO-ADMIN-WARNING/);
});

test("when the hour's cap and a daily cap both refuse a confirming ask, the answer gives the later time", async (t) => {
  // Ann's account has asked for its two confirming emails, then four forgotten-password asks from
  // the same visitor fill the hour. With the real limits, the hour's cap used to answer "in an
  // hour" and the account's cap, an hour later, "in about 23 hours".
  const env = await start(t);
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  for (let i = 0; i < 4; i++) assert.deepEqual((await env.forgot(`someone${i}@example.com`)).body, { ok: true });
  env.tick(10 * MINUTE);
  const refused = await ann("POST", "/api/me/email/resend");
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours.");
  // The same answer from the route that changes the address.
  const changed = await ann("PUT", "/api/me/email", { email: "ann2@example.com", password: PASSWORD });
  assert.equal(changed.status, 429);
  assert.equal(changed.body.error, refused.body.error);
  // And the person is let in at the time they were told.
  env.tick(24 * HOUR - 10 * MINUTE);
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
});

test("when the hour's cap and the network's daily cap both refuse, the answer is the network's 24 hours", async (t) => {
  const env = await start(t, { limits: { mailVisitorPerHour: 3, mailVisitorConfirmPerDay: 2 } });
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  assert.deepEqual((await env.forgot("someone@example.com")).body, { ok: true });
  const refused = await ann("POST", "/api/me/email/resend");
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "A lot of confirming emails have been asked for from your network in the last 24 hours. Try again in 24 hours.");
});

test("when the hour's cap and the day's total of confirming asks both refuse, the answer is tomorrow's", async (t) => {
  // The clock starts at noon UTC, twelve hours before the day ends.
  const env = await start(t, { limits: { mailVisitorPerHour: 3, mailAccountPerDay: 1e6, mailsPerDay: 4, mailResetReserve: 2 } });
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  assert.deepEqual((await env.forgot("someone@example.com")).body, { ok: true });
  const refused = await ann("POST", "/api/me/email/resend");
  assert.deepEqual([refused.status, refused.body.error], [503, "Snap and Log cannot send any more of these emails today. Try again tomorrow."]);
});

test("when the account's cap and the day's total both refuse, the later of the two is given", async (t) => {
  const env = await start(t, { limits: { mailsPerDay: 4, mailResetReserve: 2 } });
  env.tick(11 * HOUR); // 23:00 UTC
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  env.tick(2 * HOUR); // 01:00 UTC the next day: Ann's asks leave at 23:00, the day ends at midnight
  const bob = await env.signUp("Bob", "bob@example.com");
  assert.equal((await bob("POST", "/api/me/email/resend")).status, 200);
  const later = await ann("POST", "/api/me/email/resend");
  assert.deepEqual([later.status, later.body.error], [503, "Snap and Log cannot send any more of these emails today. Try again tomorrow."]);

  // Ann's asks made at noon leave at noon the next day, after midnight: her time is the later.
  const noon = await start(t, { limits: { mailsPerDay: 4, mailResetReserve: 2 } });
  const cat = await noon.signUp("Cat", "cat@example.com");
  assert.equal((await cat("POST", "/api/me/email/resend")).status, 200);
  const dan = await noon.signUp("Dan", "dan@example.com");
  assert.equal((await dan("POST", "/api/me/email/resend")).status, 503, "the day's total is reached");
  const own = await cat("POST", "/api/me/email/resend");
  assert.deepEqual([own.status, own.body.error], [429, "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours."]);
});

test("when the account's cap would let the person in sooner than the hour's cap, the hour's time is given", async (t) => {
  const env = await start(t, { limits: { mailVisitorPerHour: 3 } });
  const ann = await env.signUp("Ann", "ann@example.com");
  assert.equal((await ann("POST", "/api/me/email/resend")).status, 200);
  env.tick(23 * HOUR + 30 * MINUTE);
  for (let i = 0; i < 3; i++) assert.deepEqual((await env.forgot(`someone${i}@example.com`)).body, { ok: true });
  const refused = await ann("POST", "/api/me/email/resend");
  assert.equal(refused.body.error, "A lot of emails have been asked for from your network in the last hour. Try again in an hour.");
});
