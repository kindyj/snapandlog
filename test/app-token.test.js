// The iPhone app's sign-in (issue #281): a token sent as `Authorization: Bearer`, the app's version
// sent on every request as `Snaplog-App-Version`, and the answer an app too old to use is given.
// The website's cookie is tested in session.test.js; here, that it stays as it was beside the app's.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { fakeApple, fakeAppleToken } from "../server/apple.js";
import { sha } from "../server/auth.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "longenough";
const DAYS_30 = 30 * 86400;
const VERSION = "1.0"; // what the app sends unless a test says otherwise
const LUNCH = {
  day: "2026-11-29", title: "Lunch", source: "manual",
  items: [{ name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
};
const TOO_OLD = "This version of the app is too old. Update Snap and Log to keep using it.";

/** A server of its own, set up as the live site is: https cookies, one trusted proxy. */
async function site(run, options = {}) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let made = 0;
  /**
   * One request, with exactly what is given: `version` as the app's version header, `bearer` as
   * `Authorization: Bearer <bearer>` (or `authorization` as the whole header), `cookie` as the
   * Cookie header. Each call comes from an address of its own unless `from` names one.
   */
  const ask = async (method, url, { cookie, bearer, authorization, version, body, type = "application/json", from } = {}) => {
    const headers = { "X-Forwarded-For": from ?? `10.2.${Math.floor(made / 250)}.${(made++ % 250) + 1}` };
    if (cookie) headers.cookie = cookie;
    if (version !== undefined) headers["Snaplog-App-Version"] = version;
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    if (authorization !== undefined) headers.authorization = authorization;
    if (body !== undefined) headers["Content-Type"] = type;
    const res = await fetch(base + url, { method, headers, body: body === undefined || typeof body === "string" ? body : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON (a photo, or nothing)
    }
    return {
      status: res.status, body: json, set: res.headers.getSetCookie(), csd: res.headers.get("clear-site-data"),
      cc: res.headers.get("cache-control"), retryAfter: res.headers.get("retry-after"),
    };
  };
  const signUpBody = (name) => ({ name, password: PASSWORD, familyCode: "pancakes", ...BOXES });
  /** Signs a new person up from the app. Answers their id and token. */
  const appSignUp = async (name) => {
    const res = await ask("POST", "/api/register", { version: VERSION, body: signUpBody(name) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return { id: res.body.user.id, token: res.body.token };
  };
  /** Signs a new person up from the page. Answers their id and session cookie as `name=value`. */
  const pageSignUp = async (name) => {
    const res = await ask("POST", "/api/register", { body: signUpBody(name) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return { id: res.body.user.id, cookie: res.set.find((c) => /^__Host-sid=[^;]/.test(c)).split(";")[0] };
  };
  /** Signs an existing person in from the app. Answers the token. */
  const appSignIn = async (name, extra = {}) => {
    const res = await ask("POST", "/api/login", { version: VERSION, body: { name, password: PASSWORD }, ...extra });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.token;
  };
  const sessions = (id) => db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(id).n;
  // Everything the server writes to its log, so a test can check no token is in it.
  const logged = [];
  const kept = { log: console.log, warn: console.warn, error: console.error };
  for (const name of Object.keys(kept)) console[name] = (...args) => logged.push(args.map(String).join(" "));
  try {
    await run({ db, ask, appSignUp, pageSignUp, appSignIn, sessions, logged });
  } finally {
    Object.assign(console, kept);
    server.close();
  }
}

test("the app signs up and in with a token, uses it on a meal route, and once signed out the token is refused", () =>
  site(async ({ db, ask, appSignIn, logged }) => {
    const before = Math.floor(Date.now() / 1000);
    const made = await ask("POST", "/api/register", { version: VERSION, body: { name: "Ann", password: PASSWORD, familyCode: "pancakes", ...BOXES } });
    assert.equal(made.status, 201);
    assert.match(made.body.token, /^[\w-]{43}$/);
    assert.deepEqual(made.set, [], "no cookie is set for the app");
    assert.equal(made.csd, null);
    const ann = made.body.user.id;

    const token = await appSignIn("Ann");
    assert.match(token, /^[\w-]{43}$/);
    assert.notEqual(token, made.body.token);

    // Kept as a session like any other: only its hash, ending 30 days after the sign-in.
    const rows = db.prepare("SELECT token_hash, expires_at FROM sessions WHERE user_id = ?").all(ann);
    assert.equal(rows.length, 2);
    const row = rows.find((r) => r.token_hash === sha(token));
    assert.ok(row, "the token's hash is the session's key");
    assert.ok(row.expires_at >= before + DAYS_30 && row.expires_at <= before + DAYS_30 + 60, String(row.expires_at - before));
    const stored = JSON.stringify(db.prepare("SELECT * FROM sessions").all());
    assert.ok(!stored.includes(token) && !stored.includes(made.body.token), "no token is stored as itself");

    // A meal route, with the token.
    const saved = await ask("POST", "/api/meals", { version: VERSION, bearer: token, body: LUNCH });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const day = await ask("GET", "/api/days/2026-11-29", { version: VERSION, bearer: token });
    assert.equal(day.status, 200);
    assert.deepEqual(day.body.meals.map((m) => m.title), ["Lunch"]);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: token })).body.user.name, "Ann");

    // Signing out ends that token's session, and only that one.
    const out = await ask("POST", "/api/logout", { version: VERSION, bearer: token });
    assert.equal(out.status, 200);
    assert.deepEqual(out.set, []);
    assert.equal(out.csd, null, "an app has no browser cache to clear");
    for (const [method, url] of [["GET", "/api/me"], ["GET", "/api/days/2026-11-29"], ["POST", "/api/meals"]]) {
      const res = await ask(method, url, { version: VERSION, bearer: token, body: method === "POST" ? LUNCH : undefined });
      assert.deepEqual([res.status, res.body], [401, { error: "Please sign in." }], url);
      assert.deepEqual(res.set, [], url);
      assert.equal(res.csd, null, url);
    }
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: made.body.token })).status, 200, "the sign-up's token is still on");

    // Neither token was ever written to the log.
    assert.ok(logged.length > 0, "the log was captured");
    assert.ok(!logged.some((line) => line.includes(token) || line.includes(made.body.token)), logged.join("\n"));
  }));

test("signing in again from the app ends the session of the token it presented, and nobody else's", () =>
  site(async ({ ask, appSignUp, pageSignUp, appSignIn, sessions }) => {
    const ann = await appSignUp("Ann");
    const page = await pageSignUp("Bob");
    const bob = await appSignIn("Bob");
    const again = await appSignIn("Ann", { bearer: ann.token });
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: ann.token })).status, 401, "the old token is gone");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: again })).status, 200);
    assert.equal(sessions(ann.id), 1, "an app never holds two");
    // A token that names no session ends nothing: a sign-in ends only the session whose token it
    // carried, so it can end none whose secret the sender did not already hold.
    await appSignIn("Ann", { bearer: "x".repeat(43) });
    assert.equal(sessions(page.id), 2);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: bob })).status, 200);
    assert.equal((await ask("GET", "/api/me", { cookie: page.cookie })).status, 200);
  }));

test("one person's token never reaches another's data", () =>
  site(async ({ db, ask, appSignUp, pageSignUp, appSignIn, sessions }) => {
    const ann = await appSignUp("Ann");
    const bob = await pageSignUp("Bob");
    const bobToken = await appSignIn("Bob");
    const meal = await ask("POST", "/api/meals", { cookie: bob.cookie, body: LUNCH });
    assert.equal(meal.status, 201);
    assert.equal((await ask("PUT", "/api/weights/2026-11-29", { version: VERSION, bearer: bobToken, body: { weight_lb: 180 } })).status, 200);
    const as = { version: VERSION, bearer: ann.token };

    assert.equal((await ask("GET", "/api/me", as)).body.user.name, "Ann");
    assert.deepEqual((await ask("GET", "/api/days/2026-11-29", as)).body.meals, []);
    assert.deepEqual((await ask("GET", "/api/meals/recent", as)).body.meals, []);
    assert.equal((await ask("GET", "/api/weights", as)).body.weigh_ins, 0);
    for (const [method, url, body] of [
      ["GET", `/api/meals/${meal.body.id}/thumb`],
      ["PUT", `/api/meals/${meal.body.id}`, { ...LUNCH, title: "Mine now" }],
      ["DELETE", `/api/meals/${meal.body.id}`],
    ]) {
      const res = await ask(method, url, { ...as, body });
      assert.deepEqual([res.status, res.body.error], [404, "Meal not found."], `${method} ${url}`);
    }
    assert.equal((await ask("DELETE", "/api/weights/2026-11-29", as)).status, 200);
    // Bob's meal and weigh-in are as he left them.
    assert.equal(db.prepare("SELECT title FROM meals WHERE id = ?").get(meal.body.id).title, "Lunch");
    assert.equal((await ask("GET", "/api/weights", { cookie: bob.cookie })).body.weigh_ins, 1);
    const bobsDay = await ask("GET", "/api/days/2026-11-29", { version: VERSION, bearer: bobToken });
    assert.deepEqual(bobsDay.body.meals.map((m) => m.title), ["Lunch"]);

    // "Sign out everywhere" from Ann's app ends Ann's sessions only.
    assert.deepEqual((await ask("POST", "/api/logout/all", as)).body, { ok: true, ended: 1 });
    assert.equal(sessions(bob.id), 2);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: bobToken })).status, 200);
  }));

test("a deleted account's token is refused, deleted from the app or from the page, and Sign out everywhere ends both kinds", () =>
  site(async ({ db, ask, appSignUp, pageSignUp, appSignIn, sessions }) => {
    // Deleted from the app, with the token and the password.
    const ann = await appSignUp("Ann");
    const gone = await ask("DELETE", "/api/me", { version: VERSION, bearer: ann.token, body: { password: PASSWORD } });
    assert.deepEqual([gone.status, gone.body], [200, { ok: true }]);
    assert.deepEqual(gone.set, []);
    assert.equal(gone.csd, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(ann.id).n, 0);
    assert.equal(sessions(ann.id), 0);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: ann.token })).status, 401);
    assert.equal((await ask("POST", "/api/meals", { version: VERSION, bearer: ann.token, body: LUNCH })).status, 401);

    // Deleted from the page: the app's token goes with it.
    const bob = await pageSignUp("Bob");
    const bobToken = await appSignIn("Bob");
    assert.equal((await ask("DELETE", "/api/me", { cookie: bob.cookie, body: { password: PASSWORD } })).status, 200);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: bobToken })).status, 401);

    // Sign out everywhere, from the page, ends the app's sign-in, and from the app ends the page's.
    const cy = await pageSignUp("Cy");
    const cyToken = await appSignIn("Cy");
    assert.deepEqual((await ask("POST", "/api/logout/all", { cookie: cy.cookie })).body, { ok: true, ended: 2 });
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: cyToken })).status, 401);
    const cyPage = (await ask("POST", "/api/login", { body: { name: "Cy", password: PASSWORD } })).set
      .find((c) => /^__Host-sid=[^;]/.test(c)).split(";")[0];
    const cyApp = await appSignIn("Cy");
    const all = await ask("POST", "/api/logout/all", { version: VERSION, bearer: cyApp });
    assert.deepEqual(all.body, { ok: true, ended: 2 });
    assert.deepEqual(all.set, []);
    assert.equal(all.csd, null);
    assert.equal((await ask("GET", "/api/me", { cookie: cyPage })).status, 401);
  }));

test("a token ends 30 days after its sign-in, as a cookie's session does", () =>
  site(async ({ db, ask, appSignUp }) => {
    const ann = await appSignUp("Ann");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: ann.token })).status, 200);
    db.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?").run(Math.floor(Date.now() / 1000), ann.id);
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: ann.token })).status, 401);
  }));

test("the session cap counts the app's sign-ins with the browser's", () =>
  site(async ({ ask, pageSignUp, appSignIn }) => {
    const ann = await pageSignUp("Ann");
    const first = await appSignIn("Ann");
    await appSignIn("Ann");
    // Three sessions under a cap of two: the browser's, the oldest, is gone.
    const page = await ask("GET", "/api/me", { cookie: ann.cookie });
    assert.equal(page.status, 401);
    assert.equal(page.csd, '"cache"', "the browser is told as it always is");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: first })).status, 200);
  }, { limits: { sessions: 2 } }));

test("an app too old gets 403 with app_too_old on every route but the ones that let it leave, before the sign-in check, the throttle and any body", () =>
  site(async ({ ask, pageSignUp, appSignIn }) => {
    const ann = await pageSignUp("Ann");
    const token = await appSignIn("Ann", { version: "2.1" });
    const big = JSON.stringify({ pad: "x".repeat(9 * 1024 * 1024) });
    for (const version of ["2.0.9", "2.0", "2", "1.99.99", "0"]) {
      for (const [method, url, extra] of [
        ["GET", "/api/config", {}],
        ["GET", "/api/version", {}],
        ["POST", "/api/login", { body: { name: "Ann", password: PASSWORD } }],
        ["POST", "/api/register", { body: { name: "New", password: PASSWORD, familyCode: "pancakes", ...BOXES } }],
        ["GET", "/api/me", { bearer: token }],
        ["GET", "/api/me", { bearer: "x".repeat(43) }],
        ["POST", "/api/meals", { bearer: token, body: LUNCH }],
        ["POST", "/api/analyze", { bearer: token, body: big }], // a 413 would mean it had been read
        ["GET", "/api/nowhere", {}],
      ]) {
        const res = await ask(method, url, { version, ...extra });
        assert.equal(res.status, 403, `${version} ${method} ${url}`);
        assert.deepEqual(res.body, { error: TOO_OLD, app_too_old: true, min_app_version: "2.1" }, `${version} ${method} ${url}`);
        assert.equal(res.cc, "no-store");
        assert.deepEqual(res.set, []);
      }
    }
    // Twelve wrong passwords from an old app at one address were never counted.
    for (let i = 0; i < 12; i++) {
      await ask("POST", "/api/login", { version: "2.0", from: "10.9.9.9", body: { name: "Ann", password: "wrong password" } });
    }
    assert.equal((await ask("POST", "/api/login", { from: "10.9.9.9", body: { name: "Ann", password: PASSWORD } })).status, 200);
    // New enough, compared as numbers part by part: 2.10 is after 2.9.
    for (const version of ["2.1", "2.1.0", "2.1.1", "2.10", "3", "10.0.0", "02.01"]) {
      assert.equal((await ask("GET", "/api/me", { version, bearer: token })).status, 200, version);
    }
    // The page sends no version, and is never refused for one.
    assert.equal((await ask("GET", "/api/config")).status, 200);
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 200);
  }, { minAppVersion: "2.1" }));

test("an app too old can still sign out, sign out everywhere and delete its account, and nothing else (#292)", () =>
  site(async ({ ask, appSignIn, pageSignUp, sessions }) => {
    const OLD = "2.0";
    const ann = await pageSignUp("Ann");
    const a = await appSignIn("Ann", { version: "2.1" });
    const b = await appSignIn("Ann", { version: "2.1" });
    // An ordinary route is refused for the old app.
    assert.equal((await ask("GET", "/api/me", { version: OLD, bearer: a })).status, 403);
    // Sign out ends this session only.
    const out = await ask("POST", "/api/logout", { version: OLD, bearer: a });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal((await ask("GET", "/api/me", { version: "2.1", bearer: a })).status, 401);
    assert.equal((await ask("GET", "/api/me", { version: "2.1", bearer: b })).status, 200);
    // Sign out everywhere ends the browser's too.
    const all = await ask("POST", "/api/logout/all", { version: OLD, bearer: b });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 401);
    // Only these routes: not a read, not another write, not a different method on the same path.
    const c = await appSignIn("Ann", { version: "2.1" });
    for (const [method, url, body] of [
      ["GET", "/api/logout", undefined], ["GET", "/api/logout/all", undefined], ["GET", "/api/me", undefined],
      ["PUT", "/api/me", { name: "Anne" }], ["POST", "/api/me", {}], ["POST", "/api/logout/other", {}],
    ]) {
      const res = await ask(method, url, { version: OLD, bearer: c, body });
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.body.app_too_old, true, `${method} ${url}`);
    }
    // The checks on these routes stay: the password on deletion, and a version that must be readable.
    const wrong = await ask("DELETE", "/api/me", { version: OLD, bearer: c, body: { password: "not the password" } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.wrong_password, true);
    assert.equal((await ask("POST", "/api/logout", { version: "v2", bearer: c })).status, 400);
    assert.equal((await ask("DELETE", "/api/me", { version: OLD, body: { password: PASSWORD } })).status, 401, "no token: the sign-in check still applies");
    assert.equal(sessions(1), 1);
    // Deletion works from the old app.
    const gone = await ask("DELETE", "/api/me", { version: OLD, bearer: c, body: { password: PASSWORD } });
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(sessions(1), 0);
    assert.equal((await ask("GET", "/api/me", { version: "2.1", bearer: c })).status, 401);
  }, { minAppVersion: "2.1" }));

test("an app too old can delete an account made with Apple, through the two Apple deletion routes, and nothing else of Apple's (#292)", () =>
  site(async ({ db, ask, sessions }) => {
    const OLD = "2.0";
    const nonce = async (version) => {
      const res = await ask("POST", "/api/apple/nonce", { version });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.nonce;
    };
    const n1 = await nonce("2.1");
    const first = await ask("POST", "/api/apple/signin", { version: "2.1", body: { identity_token: fakeAppleToken("pat", n1), nonce: n1 } });
    assert.equal(first.body?.needs_signup, true, JSON.stringify(first.body));
    const made = await ask("POST", "/api/apple/signup", { version: "2.1", body: { signup_token: first.body.signup_token, name: "Pat", familyCode: "pancakes", ...BOXES } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { id } = made.body.user;
    const bearer = made.body.token;
    // Apple's other routes are still shut to the old app.
    for (const [url, body] of [["/api/apple/nonce", undefined], ["/api/apple/signin", {}], ["/api/apple/signup", {}]]) {
      const res = await ask("POST", url, { version: OLD, body });
      assert.equal(res.status, 403, url);
      assert.equal(res.body.app_too_old, true, url);
    }
    assert.equal((await ask("GET", "/api/me", { version: OLD, bearer })).status, 403);
    // The account has no password, so DELETE /api/me cannot take it; Apple's two routes can.
    const refuse = await ask("DELETE", "/api/me", { version: OLD, bearer, body: { password: PASSWORD } });
    assert.equal(refuse.status, 409, JSON.stringify(refuse.body));
    // Still checked: Apple's proof, and a version that can be read.
    const n2 = (await ask("POST", "/api/me/delete/apple/nonce", { version: OLD, bearer }));
    assert.equal(n2.status, 200, JSON.stringify(n2.body));
    const wrong = await ask("POST", "/api/me/delete/apple", { version: OLD, bearer, body: { identity_token: fakeAppleToken("other", n2.body.nonce), nonce: n2.body.nonce } });
    assert.equal(wrong.status, 403, JSON.stringify(wrong.body));
    assert.equal(wrong.body.wrong_account, true);
    assert.equal(sessions(id), 1);
    assert.equal((await ask("POST", "/api/me/delete/apple/nonce", { version: "v2", bearer })).status, 400);
    assert.equal((await ask("POST", "/api/me/delete/apple/nonce", { version: OLD })).status, 401, "no token: the sign-in check still applies");
    assert.equal((await ask("GET", "/api/me/delete/apple/nonce", { version: OLD, bearer })).status, 403, "only the POST");
    const n3 = (await ask("POST", "/api/me/delete/apple/nonce", { version: OLD, bearer })).body.nonce;
    const gone = await ask("POST", "/api/me/delete/apple", { version: OLD, bearer, body: { identity_token: fakeAppleToken("pat", n3), nonce: n3 } });
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(id).n, 0);
    assert.equal(sessions(id), 0);
    assert.equal((await ask("GET", "/api/me", { version: "2.1", bearer })).status, 401);
  }, { minAppVersion: "2.1", apple: fakeApple }));

test("with no minimum set, no app version is refused", () =>
  site(async ({ ask }) => {
    for (const version of ["0", "0.0.1", "1", "1.0", "999999999.0.0"]) {
      assert.equal((await ask("GET", "/api/config", { version })).status, 200, version);
    }
    assert.equal((await ask("GET", "/api/config", { version: "v1" })).status, 400, "but a version that is not one still is");
    assert.equal((await ask("GET", "/api/config", { version: "" })).status, 400, "and so is an empty one");
  }));

test("a version the server cannot read, or a token sent with no version, is a 400 that does not say to update", () =>
  site(async ({ ask, appSignUp }) => {
    const ann = await appSignUp("Ann");
    for (const version of ["", "v2", "2.1-beta", "2.1.0.1", "2..1", ".2", "2.", "2,1", "1 2", "-1", "1234567890", "2.²"]) {
      const res = await ask("GET", "/api/me", { version, bearer: ann.token });
      assert.equal(res.status, 400, JSON.stringify(version));
      assert.equal(res.body.app_too_old, undefined, JSON.stringify(version));
      assert.match(res.body.error, /Snaplog-App-Version/);
    }
    // A token with no version: every app request says which app it is.
    for (const [method, url, body] of [["GET", "/api/me"], ["POST", "/api/login", { name: "Ann", password: PASSWORD }], ["POST", "/api/logout"]]) {
      const res = await ask(method, url, { bearer: ann.token, body });
      assert.equal(res.status, 400, url);
      assert.match(res.body.error, /Snaplog-App-Version/, url);
    }
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: ann.token })).status, 200, "the token is still good");
  }));

test("a request from the app never has a cookie read, set or cleared", () =>
  site(async ({ db, ask, appSignUp, pageSignUp, appSignIn, sessions }) => {
    const ann = await appSignUp("Ann");
    const bob = await pageSignUp("Bob");
    const bobIsIn = async (what) => assert.equal((await ask("GET", "/api/me", { cookie: bob.cookie })).body?.user?.name, "Bob", what);
    // A half-finished Google sign-up in the same jar (#51 is not in the app): the page reads its
    // cookie, the app never does.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', 's', 'pat@example.com', 'Pat', ?)")
      .run(sha("pending-token"), Math.floor(Date.now() / 1000) + 900);
    const pending = "__Host-signup=pending-token";
    // Its suggested name proves the row was found; the address in it is never sent (Google's is not kept).
    assert.deepEqual((await ask("GET", "/api/signup", { cookie: pending })).body, { provider: "google", email: "", name: "Pat" });
    assert.equal((await ask("GET", "/api/signup", { version: VERSION, cookie: pending })).status, 410);

    // Both: the token alone says who it is.
    const both = await ask("GET", "/api/me", { version: VERSION, bearer: ann.token, cookie: bob.cookie });
    assert.equal(both.body.user.name, "Ann");
    assert.deepEqual(both.set, []);

    // A dead token beside a live cookie: refused, and the cookie is neither used nor cleared.
    for (const extra of [{ bearer: "x".repeat(43) }, { bearer: "" }, {}]) {
      const res = await ask("GET", "/api/me", { version: VERSION, cookie: bob.cookie, ...extra });
      assert.equal(res.status, 401, JSON.stringify(extra));
      assert.deepEqual(res.set, [], JSON.stringify(extra));
      assert.equal(res.csd, null, JSON.stringify(extra));
    }
    await bobIsIn("after the refusals");

    // Signing in from the app with a cookie in its jar: a token, no cookie, and the cookie's session goes on.
    const signIn = await ask("POST", "/api/login", { version: VERSION, cookie: bob.cookie, body: { name: "Ann", password: PASSWORD } });
    assert.equal(signIn.status, 200);
    assert.match(signIn.body.token, /^[\w-]{43}$/);
    assert.deepEqual(signIn.set, []);
    assert.equal(sessions(bob.id), 1);
    await bobIsIn("after an app sign-in that carried his cookie");

    // Signing out from the app with that cookie: the token's session ends, the cookie's does not.
    const out = await ask("POST", "/api/logout", { version: VERSION, bearer: signIn.body.token, cookie: `${bob.cookie}; ${pending}` });
    assert.equal(out.status, 200);
    assert.deepEqual(out.set, []);
    assert.equal(out.csd, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n, 1, "the page's half-finished sign-up is not ended");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, bearer: signIn.body.token })).status, 401);
    const outNoToken = await ask("POST", "/api/logout", { version: VERSION, cookie: bob.cookie });
    assert.deepEqual([outNoToken.status, outNoToken.set, outNoToken.csd], [200, [], null]);
    await bobIsIn("after the app signed out with his cookie in its jar");

    // The scheme is matched in any case; another scheme is not the app's, and the page's request stays as it was.
    assert.equal((await ask("GET", "/api/me", { version: VERSION, authorization: `bearer ${ann.token}` })).body.user.name, "Ann");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, authorization: `BEARER  ${ann.token}` })).body.user.name, "Ann");
    assert.equal((await ask("GET", "/api/me", { authorization: "Basic Ym9iOnB3", cookie: bob.cookie })).body.user.name, "Bob");
    assert.equal((await ask("GET", "/api/me", { authorization: `Basic ${ann.token}` })).status, 401, "a token under another scheme is no token");
    assert.equal((await ask("GET", "/api/me", { version: VERSION, authorization: `Bearer${ann.token}` })).status, 401, "nor one with no space after the scheme");
    // The token is read only from that header: not as a query, not from a body.
    assert.equal((await ask("GET", `/api/me?access_token=${ann.token}`, { version: VERSION })).status, 401);
    assert.equal((await ask("PUT", "/api/me", { version: VERSION, body: { calorie_goal: 1800, access_token: ann.token } })).status, 401);
  }));

test("the page's sign-up, sign-in and sign-out are as before beside the app's: a cookie and no token, a token and no cookie", () =>
  site(async ({ ask }) => {
    const COOKIE = /^__Host-sid=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/;
    const MARKER = /^__Host-was-in=1; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34128000; Secure$/;
    const body = (name) => ({ name, password: PASSWORD, familyCode: "pancakes", ...BOXES });

    // The page is given the session cookie and the marker that it has been signed in (#241).
    const page = await ask("POST", "/api/register", { body: body("Ann") });
    assert.equal(page.status, 201);
    assert.deepEqual(Object.keys(page.body), ["user"], "no token in the page's body");
    assert.equal(page.set.length, 2);
    assert.match(page.set[0], COOKIE);
    assert.match(page.set[1], MARKER);
    const app = await ask("POST", "/api/register", { version: VERSION, body: body("Bob") });
    assert.equal(app.status, 201);
    assert.deepEqual(Object.keys(app.body).sort(), ["token", "user"]);
    assert.deepEqual(app.set, []);

    const pageIn = await ask("POST", "/api/login", { body: { name: "Ann", password: PASSWORD } });
    assert.deepEqual(Object.keys(pageIn.body), ["user"]);
    assert.equal(pageIn.set.length, 2);
    assert.match(pageIn.set[0], COOKIE);
    assert.match(pageIn.set[1], MARKER);
    const appIn = await ask("POST", "/api/login", { version: VERSION, body: { name: "Bob", password: PASSWORD } });
    assert.deepEqual(Object.keys(appIn.body).sort(), ["token", "user"]);
    assert.deepEqual(appIn.set, []);
    // The same person, signed in both ways, is told the same.
    assert.deepEqual(
      (await ask("GET", "/api/me", { cookie: pageIn.set[0].split(";")[0] })).body,
      (await ask("GET", "/api/me", { version: VERSION, bearer: (await ask("POST", "/api/login", { version: VERSION, body: { name: "Ann", password: PASSWORD } })).body.token })).body,
    );

    const pageOut = await ask("POST", "/api/logout", { cookie: pageIn.set[0].split(";")[0] });
    assert.equal(pageOut.csd, '"cache"');
    assert.ok(pageOut.set.includes("__Host-sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), pageOut.set.join(" | "));
    const appOut = await ask("POST", "/api/logout", { version: VERSION, bearer: appIn.body.token });
    assert.deepEqual([appOut.status, appOut.set, appOut.csd], [200, [], null]);
  }));

test("a token gets around neither the sign-in throttle, nor the waits for a name, nor the body limits, nor LIMITS", () => {
  const clock = Date.now(); // frozen, so a name's wait cannot run out mid-test
  return site(async ({ ask, appSignUp, pageSignUp, appSignIn }) => {
    const ann = await appSignUp("Ann");
    // Ten wrong sign-ins from the app shut its address out, of the app's sign-in and the page's alike.
    const from = "10.7.7.7";
    for (let i = 0; i < 10; i++) {
      const res = await ask("POST", "/api/login", { version: VERSION, from, body: { name: `Nobody${i}`, password: "wrong password" } });
      assert.equal(res.status, 401);
    }
    for (const version of [VERSION, undefined]) {
      const res = await ask("POST", "/api/login", { version, from, body: { name: "Ann", password: PASSWORD } });
      assert.deepEqual([res.status, res.body.error], [429, "Too many tries. Wait 15 minutes."], String(version));
    }
    // And the page's failures shut the app out the same way.
    const page = "10.7.7.8";
    for (let i = 0; i < 10; i++) await ask("POST", "/api/login", { from: page, body: { name: `Nobody${i}`, password: "wrong password" } });
    assert.equal((await ask("POST", "/api/login", { version: VERSION, from: page, body: { name: "Ann", password: PASSWORD } })).status, 429);
    assert.match(await appSignIn("Ann"), /^[\w-]{43}$/, "another address still gets in, with a token");

    // Six wrong passwords for a name from the page, each from an address of its own: the app waits too.
    await pageSignUp("Bob");
    for (let i = 0; i < 6; i++) await ask("POST", "/api/login", { body: { name: "Bob", password: "wrong password" } });
    const waits = await ask("POST", "/api/login", { version: VERSION, body: { name: "Bob", password: PASSWORD } });
    assert.equal(waits.status, 429);
    assert.equal(waits.retryAfter, "1");

    // The body rule: sign-in reads JSON only and at most 16 kb, from the app as from the page.
    assert.equal((await ask("POST", "/api/login", { version: VERSION, body: "name=Ann", type: "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await ask("POST", "/api/login", { version: VERSION, body: JSON.stringify({ pad: "x".repeat(17 * 1024) }) })).status, 413);
    // With no live token, nothing big is read: a 413 would mean it had been.
    const big = JSON.stringify({ pad: "x".repeat(9 * 1024 * 1024) });
    for (const bearer of ["x".repeat(43), undefined]) {
      assert.equal((await ask("POST", "/api/analyze", { version: VERSION, bearer, body: big })).status, 401, String(bearer));
    }
    // Signed in, each route reads what it always has.
    const as = { version: VERSION, bearer: ann.token };
    const plan = await ask("PUT", "/api/plan", { ...as, body: JSON.stringify({ pad: "x".repeat(17 * 1024) }) });
    assert.deepEqual([plan.status, plan.body.error], [413, "That request is too large."]);
    assert.equal((await ask("POST", "/api/meals", { ...as, body: { ...LUNCH, note: "x".repeat(450 * 1024) } })).status, 413);
    assert.deepEqual((await ask("POST", "/api/analyze", { ...as, body: big })).body, { error: "That photo is too large." });

    // LIMITS count per account, whichever way the session came: two weigh-ins in all.
    assert.equal((await ask("PUT", "/api/weights/2026-11-01", { ...as, body: { weight_lb: 180 } })).status, 200);
    const cookie = (await ask("POST", "/api/login", { body: { name: "Ann", password: PASSWORD } })).set
      .find((c) => /^__Host-sid=[^;]/.test(c)).split(";")[0];
    assert.equal((await ask("PUT", "/api/weights/2026-11-02", { cookie, body: { weight_lb: 179 } })).status, 200);
    const third = await ask("PUT", "/api/weights/2026-11-03", { ...as, body: { weight_lb: 178 } });
    assert.equal(third.status, 429);
    assert.match(third.body.error, /holds 2 weigh-ins/);
  }, { now: () => clock, limits: { weights: 2 } });
});
