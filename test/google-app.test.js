// Sign in with Google in the iPhone app (issue #351): makeGoogleApp in server/google.js against ID
// tokens signed with a key of the test's own, and the app's Google routes with Google stubbed by
// fakeGoogleApp (or by the real google.js with Google's key list stubbed, where Google's own trouble is
// what is tried). The website's Google sign-in is fakeGoogle beside it, as on the live site, where both
// are on: one Google account, two ways in.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { NONCE_SECONDS, fakeApple, fakeAppleToken, nonceClaim } from "../server/apple.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { sha } from "../server/auth.js";
import { openDb, setAdmins } from "../server/db.js";
import { GoogleError, fakeGoogle, fakeGoogleApp, fakeGoogleAppToken, googleAppFromEnv, makeGoogle, makeGoogleApp } from "../server/google.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const VERSION = "1.0";
const IOS_ID = "1234567890-ios0abc.apps.googleusercontent.com";
const WEB_ID = "1234567890-web0xyz.apps.googleusercontent.com";
const MINUTE = 60 * 1000;
const LUNCH = { day: "2026-12-09", title: "Lunch", source: "manual", items: [{ name: "Rice", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }] };
const NO_ACCOUNTS = "Snap and Log has run out of storage space, so it cannot take new accounts right now. Please try again later.";
const FAILED = { error: "That Google sign-in could not be checked. Sign in with Google again.", google_failed: true };

// ---------- google.js itself, with Google's key list stubbed ----------

const NOW = Date.parse("2026-12-09T12:00:00Z");
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const second = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const RAW = "the-raw-nonce-the-server-gave-out";
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const jwk = (key, kid, more = {}) => ({ ...key.export({ format: "jwk" }), kid, use: "sig", alg: "RS256", ...more });

/** An ID token as Google signs one for the iOS client (the claims of Google's OpenID Connect page), changed by `claims`. */
function idToken(claims = {}, { key = privateKey, header = {}, at = NOW } = {}) {
  const head = b64({ alg: "RS256", kid: "key-1", typ: "JWT", ...header });
  const payload = b64({
    iss: "https://accounts.google.com", azp: IOS_ID, aud: IOS_ID, sub: "110169484474386276334", exp: at / 1000 + 3600, iat: at / 1000,
    nonce: nonceClaim(RAW), email: "pat@gmail.com", email_verified: true, at_hash: "x", name: "Pat Example", given_name: "Pat",
    family_name: "Example", picture: "https://lh3.googleusercontent.com/a/x",
    ...claims,
  });
  const signature = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${payload}`), key).toString("base64url");
  return `${head}.${payload}.${signature}`;
}

/** The real makeGoogleApp, with Google's key list answered by `keys()` (or failing as `mode` says), at a clock the test moves. */
function googleAppWith({ keys = () => [jwk(publicKey, "key-1")] } = {}) {
  const env = { time: NOW, mode: "ok", asked: 0, keys, hold: null };
  const fetchStub = async (url) => {
    assert.equal(url, KEYS_URL);
    env.asked += 1;
    if (env.hold) await env.hold;
    if (env.mode === "unreachable") throw new TypeError("fetch failed");
    if (env.mode === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (env.mode === "down") return new Response("<html>busy</html>", { status: 503 });
    if (env.mode === "unreadable") return new Response("not json", { status: 200 });
    if (env.mode === "empty") return Response.json({ keys: [] });
    return Response.json({ keys: env.keys() });
  };
  const g = makeGoogleApp({ clientId: IOS_ID, fetch: fetchStub, now: () => env.time });
  // The nonce the server expects: the claim of RAW unless one is given, undefined included.
  env.verify = (token, ...nonce) => g.verifyIdToken(token, nonce.length ? nonce[0] : nonceClaim(RAW));
  return env;
}
const refusedWith = (why, outage = false) => (err) => {
  assert.ok(err instanceof GoogleError, err.message);
  assert.match(err.message, why);
  assert.equal(err.outage, outage, err.message);
  return true;
};

test("a good ID token from the iOS client becomes Google's id for the person, their email and first name", async () => {
  const g = googleAppWith();
  assert.deepEqual(await g.verify(idToken()), { subject: "110169484474386276334", email: "pat@gmail.com", name: "Pat" });
  assert.equal(g.asked, 1);
  // Google's shorter issuer; no azp; no first name; no address: still someone.
  assert.equal((await g.verify(idToken({ iss: "accounts.google.com" }))).subject, "110169484474386276334");
  assert.equal((await g.verify(idToken({ azp: undefined }))).subject, "110169484474386276334");
  assert.equal((await g.verify(idToken({ given_name: undefined }))).name, "Pat Example");
  assert.deepEqual(await g.verify(idToken({ email: undefined, name: undefined, given_name: undefined })), { subject: "110169484474386276334", email: "", name: "" });
  assert.equal(g.asked, 1, "the key list is kept, not fetched for each token");
});

test("an ID token that is forged, not Google's, made for the website's client or another, run out, or for another nonce is refused", async () => {
  const g = googleAppWith();
  const refused = (token, why, ...nonce) => assert.rejects(g.verify(token, ...nonce), refusedWith(why));
  await refused(idToken({}, { key: stranger.privateKey }), /signature is wrong/);
  for (const iss of ["https://accounts.google.com/", "https://appleid.apple.com", "google.com", undefined]) await refused(idToken({ iss }), /not from Google/);
  // The website's own client: a token Google made for the website is never taken from the app.
  await refused(idToken({ aud: WEB_ID, azp: WEB_ID }), /another app/);
  for (const aud of ["someone-else.apps.googleusercontent.com", [IOS_ID], `${IOS_ID} `, undefined]) await refused(idToken({ aud }), /another app/);
  // Made for the iOS client but issued to another (a server client asking on its behalf): refused.
  for (const azp of [WEB_ID, "", null]) await refused(idToken({ azp }), /issued to another app/);
  await refused(idToken({ exp: NOW / 1000 }), /expired/);
  await refused(idToken({ exp: NOW / 1000 - 3600 }), /expired/);
  await refused(idToken({ exp: "soon" }), /expired/);
  await refused(idToken({ nonce: nonceClaim("another nonce") }), /another sign-in/);
  await refused(idToken({ nonce: RAW }), /another sign-in/, nonceClaim(RAW)); // the app passed the raw value, not its hash
  await refused(idToken({ nonce: undefined }), /another sign-in/);
  await refused(idToken({ nonce: 42 }), /another sign-in/);
  await refused(idToken(), /another sign-in/, ""); // the server expects none: never taken
  await refused(idToken(), /another sign-in/, undefined);
  await refused(idToken({ sub: "" }), /names nobody/);
  await refused(idToken({ sub: 42 }), /names nobody/);
  await refused(idToken({ sub: "x".repeat(256) }), /names nobody/);
  for (const junk of ["not-a-token", "", "a.b", "a.b.c.d", null, 42, { id_token: "x" }, "x".repeat(9000)]) await refused(junk, /no ID token|not readable/);
  await refused(`${b64({ alg: "RS256", kid: "key-1" }).slice(0, 5)}!.e30.x`, /not readable/);
  assert.equal(g.asked, 1);
});

test("a token that picks its own algorithm is refused before any key is looked at", async () => {
  const g = googleAppWith();
  const [, payload] = idToken().split(".");
  const refused = (token) => assert.rejects(g.verify(token), refusedWith(/not RS256/));
  await refused(`${b64({ alg: "none", kid: "key-1" })}.${payload}.`);
  await refused(`${b64({ kid: "key-1" })}.${payload}.`);
  await refused(`${b64(null)}.${payload}.`);
  for (const alg of ["HS256", "HS512"]) {
    const head = b64({ alg, kid: "key-1" });
    const secret = publicKey.export({ type: "spki", format: "pem" });
    const hmac = crypto.createHmac(alg === "HS256" ? "sha256" : "sha512", secret).update(`${head}.${payload}`).digest("base64url");
    await refused(`${head}.${payload}.${hmac}`);
  }
  for (const alg of ["RS512", "PS256", "ES256", "rs256"]) await refused(idToken({}, { header: { alg } }));
  assert.equal(g.asked, 0, "Google was never asked for its keys");
  const [head, , signature] = idToken().split(".");
  const [, theirs] = idToken({ sub: "someone-else" }).split(".");
  await assert.rejects(g.verify(`${head}.${theirs}.${signature}`), refusedWith(/signature is wrong/));
});

test("a key Google does not list makes the server ask Google again at most once a minute, failed asks included", async () => {
  let list = [jwk(publicKey, "key-1")];
  const g = googleAppWith({ keys: () => list });
  await g.verify(idToken());
  for (let i = 0; i < 5; i++) await assert.rejects(g.verify(idToken({}, { header: { kid: `made-up-${i}` } })), refusedWith(/does not list/));
  assert.equal(g.asked, 1);
  g.time += MINUTE + 1;
  for (let i = 0; i < 20; i++) await assert.rejects(g.verify(idToken({}, { header: { kid: `made-up-${i}` } })), refusedWith(/does not list/));
  assert.equal(g.asked, 2);
  // Google rotates in a key: found at the next ask.
  list = [jwk(publicKey, "key-1"), jwk(second.publicKey, "key-2")];
  const rotated = idToken({}, { key: second.privateKey, header: { kid: "key-2" } });
  await assert.rejects(g.verify(rotated), refusedWith(/does not list/));
  g.time += MINUTE + 1;
  assert.equal((await g.verify(rotated)).subject, "110169484474386276334");
  assert.equal(g.asked, 3);
  // While Google cannot be reached, a flood of made-up key ids asks it once a minute, not once each.
  g.mode = "unreachable";
  g.time += MINUTE + 1;
  for (let i = 0; i < 20; i++) {
    await assert.rejects(g.verify(idToken({}, { header: { kid: `flood-${i}` } })), refusedWith(/could not be/, true));
  }
  assert.equal(g.asked, 4);
  // Many at once with no keys yet make one ask.
  const fresh = googleAppWith();
  let release;
  fresh.hold = new Promise((resolve) => (release = resolve));
  const all = Promise.all(Array.from({ length: 8 }, () => fresh.verify(idToken())));
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await all).length, 8);
  assert.equal(fresh.asked, 1);
});

test("Google's keys out of reach is Google's trouble, not the token's; a list a day old is asked for again and still serves", async () => {
  for (const mode of ["unreachable", "timeout", "down", "unreadable", "empty"]) {
    const g = googleAppWith();
    g.mode = mode;
    await assert.rejects(g.verify(idToken()), refusedWith(/key/, true), mode);
    await assert.rejects(g.verify(idToken()), refusedWith(/could not be had/, true), mode);
    assert.equal(g.asked, 1, mode);
    g.mode = "ok";
    g.time += MINUTE + 1;
    assert.ok(await g.verify(idToken({}, { at: g.time })), mode);
  }
  let list = [jwk(publicKey, "key-1")];
  const g = googleAppWith({ keys: () => list });
  await g.verify(idToken());
  g.time += 24 * 60 * MINUTE + 1;
  g.mode = "down";
  assert.ok(await g.verify(idToken({}, { at: g.time })), "the day-old list still serves the key it has");
  assert.equal(g.asked, 2);
  g.mode = "ok";
  list = [jwk(second.publicKey, "key-2")];
  g.time += MINUTE + 1;
  await assert.rejects(g.verify(idToken({}, { at: g.time })), refusedWith(/does not list/), "a key Google dropped stops being trusted");
});

test("the website's flow refuses a token made for the iPhone app's client", async () => {
  const fetchStub = async (url) =>
    url === KEYS_URL ? Response.json({ keys: [jwk(publicKey, "key-1")] }) : Response.json({ id_token: idToken({ nonce: "the-nonce" }) });
  const web = makeGoogle({ clientId: WEB_ID, clientSecret: "the-secret", fetch: fetchStub, now: () => NOW });
  await assert.rejects(
    web.identify({ code: "c", verifier: "v", nonce: "the-nonce", redirectUri: "https://app.example/auth/google/callback" }),
    (err) => err instanceof GoogleError && /another app/.test(err.message),
  );
});

test("the app's Google sign-in is on only with the iOS client's id, never the website's, and FAKE_GOOGLE is refused on a real site", async () => {
  assert.throws(() => googleAppFromEnv({ FAKE_GOOGLE: "1" }, { realSite: true }), /FAKE_GOOGLE=1 signs anyone in with no Google at all/);
  assert.deepEqual(googleAppFromEnv({ FAKE_GOOGLE: "1" }, { realSite: false }), { googleApp: fakeGoogleApp, fake: true, off: "" });
  assert.deepEqual(googleAppFromEnv({}, { realSite: true }), { googleApp: null, fake: false, off: "GOOGLE_IOS_CLIENT_ID is not set" });
  assert.deepEqual(googleAppFromEnv({ GOOGLE_CLIENT_ID: WEB_ID, GOOGLE_CLIENT_SECRET: "s" }, { realSite: true }).googleApp, null, "the website's client alone does not turn it on");
  assert.equal(googleAppFromEnv({ GOOGLE_IOS_CLIENT_ID: "  " }, { realSite: true }).googleApp, null);
  for (const bad of ["com.snapandlog.app", "com.googleusercontent.apps.1234567890-ios0abc", "https://accounts.google.com", "x.apps.googleusercontent.com.evil", "a b.apps.googleusercontent.com"]) {
    const { googleApp, off } = googleAppFromEnv({ GOOGLE_IOS_CLIENT_ID: bad }, { realSite: true });
    assert.equal(googleApp, null, bad);
    assert.match(off, /not a Google client id/, bad);
  }
  const same = googleAppFromEnv({ GOOGLE_IOS_CLIENT_ID: WEB_ID, GOOGLE_CLIENT_ID: ` ${WEB_ID}` }, { realSite: true });
  assert.deepEqual([same.googleApp, same.off], [null, "GOOGLE_IOS_CLIENT_ID is the website's client id (GOOGLE_CLIENT_ID), not the iOS client's"]);
  for (const value of ["true", "yes", " 1"]) assert.equal(googleAppFromEnv({ FAKE_GOOGLE: value }, { realSite: true }).googleApp, null, value);
  const { googleApp } = googleAppFromEnv({ GOOGLE_IOS_CLIENT_ID: ` ${IOS_ID} `, GOOGLE_CLIENT_ID: WEB_ID }, { realSite: true });
  assert.equal(typeof googleApp.verifyIdToken, "function");
  assert.notEqual(googleApp, fakeGoogleApp);
  // The fake still wants the nonce's claim, and can be told to fail.
  assert.deepEqual(await fakeGoogleApp.verifyIdToken(fakeGoogleAppToken("pat", RAW), nonceClaim(RAW)), { subject: "fake-pat", email: "pat@example.com", name: "Pat" });
  assert.equal(fakeGoogleAppToken("pat", "abc"), "fake:pat:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // FIPS 180-2's example
  await assert.rejects(fakeGoogleApp.verifyIdToken(fakeGoogleAppToken("pat", RAW), nonceClaim("other")), GoogleError);
  await assert.rejects(fakeGoogleApp.verifyIdToken(fakeGoogleAppToken("broken", RAW), nonceClaim(RAW)), GoogleError);
});

// ---------- the routes, with Google stubbed ----------

/**
 * A server of its own, set up as the live site is (https cookies, one trusted proxy, the website's
 * Google sign-in on beside the app's), with the app's Google stubbed by fakeGoogleApp unless
 * `options.googleApp` says otherwise. Every request comes from one address unless `from` names another,
 * so each test has its own throttle. The log is captured.
 */
async function site(run, options = {}) {
  let time = Date.now();
  const db = options.db ?? openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google: fakeGoogle, googleApp: fakeGoogleApp, publicUrl: "https://app.example", secureCookies: true,
    signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => time,
    ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  /** One request. `version` null sends no app version (a browser's request); `bearer` the app's token. */
  const ask = async (method, url, { bearer, version = VERSION, body, type = "application/json", from = "10.8.0.1", cookie } = {}) => {
    const headers = { "X-Forwarded-For": from };
    if (version !== null) headers["Snaplog-App-Version"] = version;
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = type;
    const res = await fetch(base + url, {
      method, headers, redirect: "manual", body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: json, text, set: res.headers.getSetCookie(), csd: res.headers.get("clear-site-data"), location: res.headers.get("location") };
  };
  const nonce = async (url = "/api/google/nonce", opts = {}) => {
    const res = await ask("POST", url, opts);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.expires_in, 600);
    return res.body.nonce;
  };
  /** Google's page in the app and the first request: the Google account `who`, with a fresh nonce. */
  const googleSignIn = async (who, opts = {}) => {
    const n = await nonce("/api/google/nonce", opts);
    return ask("POST", "/api/google/signin", { ...opts, body: { id_token: fakeGoogleAppToken(who, n), nonce: n } });
  };
  /** A new account made in the app with the Google account `who`. Answers its id and token. */
  const googleSignUp = async (who, name, more = {}) => {
    const first = await googleSignIn(who);
    assert.equal(first.body?.needs_signup, true, JSON.stringify(first.body));
    const made = await ask("POST", "/api/google/signup", { body: { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES, ...more } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return { id: made.body.user.id, token: made.body.token, user: made.body.user };
  };
  /** The website's Google sign-in, in a browser with no app headers: to Google (fakeGoogle) and back as `who`. */
  const pageGoogle = async (who, { cookie = "" } = {}) => {
    const start = await ask("GET", "/auth/google", { version: null, cookie });
    const flow = start.set.find((c) => c.startsWith("__Host-oauth="))?.split(";")[0];
    assert.ok(flow, JSON.stringify(start.set));
    const state = new URL(start.location).searchParams.get("state");
    const back = await ask("GET", `/auth/google/callback?${new URLSearchParams({ code: who, state })}`, { version: null, cookie: [flow, cookie].filter(Boolean).join("; ") });
    const cookieOf = (name) => back.set.find((c) => c.startsWith(`${name}=`) && !c.includes("Max-Age=0"))?.split(";")[0] ?? null;
    return { location: back.location, sid: cookieOf("__Host-sid"), signup: cookieOf("__Host-signup") };
  };
  const signedIn = (id, token) => db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha(token), id);
  const count = (sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;
  const logged = [];
  const kept = { log: console.log, warn: console.warn, error: console.error };
  for (const name of Object.keys(kept)) console[name] = (...args) => logged.push(args.map(String).join(" "));
  try {
    await run({ db, ask, nonce, googleSignIn, googleSignUp, pageGoogle, signedIn, count, logged, tick: (ms) => (time += ms), now: () => time });
  } finally {
    Object.assign(console, kept);
    server.close();
  }
}

test("the app's Google routes are the app's only; with no iOS client they do not exist, and the website's Google is untouched", async () => {
  await site(async ({ ask, signedIn, db }) => {
    assert.deepEqual((await ask("GET", "/api/config", { version: null })).body, {
      google: true, google_app: true, apple: false, mail: false, signup: "invite", consent: HEALTH_CONSENT,
    });
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ida', '')").run().lastInsertRowid;
    signedIn(id, "ida-browser");
    for (const url of ["/api/google/nonce", "/api/google/signin", "/api/google/signup", "/api/me/google/nonce", "/api/me/google", "/api/me/delete/google/nonce", "/api/me/delete/google"]) {
      // A browser's request (no app header), signed in or not: refused with 403 before anything is counted.
      // The signed-out routes refuse it before any body is read. The signed-in ones refuse it after the
      // sign-in check and the general 16 kb reader, so there a body over 16 kb is a 413 instead.
      for (const cookie of [undefined, "__Host-sid=ida-browser"]) {
        const res = await ask("POST", url, { version: null, cookie, body: { id_token: "x", nonce: "y" } });
        assert.deepEqual([res.status, res.body?.error], [url.startsWith("/api/me") && !cookie ? 401 : 403, url.startsWith("/api/me") && !cookie ? "Please sign in." : "This is for the iPhone app. On the website, use Sign in with Google."], `${url} ${cookie}`);
        // Only a signed-in browser without the marker is given it (#241); nothing else is set.
        assert.deepEqual(res.set, url.startsWith("/api/me") && cookie ? ["__Host-was-in=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=34128000; Secure"] : [], url);
      }
      const big = { id_token: "x".repeat(17 * 1024), nonce: "y" };
      const signedOut = !url.startsWith("/api/me");
      const res = await ask("POST", url, { version: null, cookie: signedOut ? undefined : "__Host-sid=ida-browser", body: big });
      assert.equal(res.status, signedOut ? 403 : 413, `${url} with a body over 16 kb`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1, "Ida is still there");
  });
  await site(async ({ ask, db, signedIn, pageGoogle }) => {
    assert.deepEqual((await ask("GET", "/api/config", { version: null })).body, {
      google: true, google_app: false, apple: false, mail: false, signup: "invite", consent: HEALTH_CONSENT,
    });
    // Signed out, an address the app does not have is a 401, like any other under /api.
    assert.equal((await ask("POST", "/api/google/nonce")).status, 401);
    assert.equal((await ask("POST", "/api/google/signin", { body: {} })).status, 401);
    assert.equal((await ask("POST", "/api/google/signup", { body: {} })).status, 401);
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ida', '')").run().lastInsertRowid;
    signedIn(id, "ida-token");
    for (const url of ["/api/me/google/nonce", "/api/me/google", "/api/me/delete/google/nonce", "/api/me/delete/google"]) {
      assert.equal((await ask("POST", url, { bearer: "ida-token", body: {} })).status, 404, url);
    }
    // The website's Google sign-in works as before.
    const page = await pageGoogle("pat");
    assert.equal(page.location, "/?auth=signup");
  }, { googleApp: null });
});

test("a new Google account in the app owes a name, both boxes and the invite code; then it signs in with Google", () =>
  site(async ({ db, ask, googleSignIn, count, logged }) => {
    const first = await googleSignIn("pat");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(Object.keys(first.body).sort(), ["email", "expires_in", "name", "needs_signup", "signup_token"]);
    assert.match(first.body.signup_token, /^[\w-]{43}$/);
    assert.deepEqual([first.body.email, first.body.name, first.body.expires_in], ["pat@example.com", "Pat", 900]);
    assert.deepEqual(first.set, [], "no cookie, ever");
    assert.equal(count("users"), 0, "no account yet");
    const pending = db.prepare("SELECT * FROM pending_signups").get();
    assert.deepEqual(
      { ...pending, expires_at: typeof pending.expires_at },
      { token_hash: sha(first.body.signup_token), provider: "google", subject: "fake-pat", email: "pat@example.com", name: "Pat", expires_at: "number", refresh_token: null },
    );

    const signUp = (more) =>
      ask("POST", "/api/google/signup", { body: { signup_token: first.body.signup_token, name: "Pat", familyCode: "pancakes", ...BOXES, ...more } });
    for (const [more, status, error] of [
      [{ adult: undefined }, 400, "Tick the box to say you are 18 or older. Snap and Log is for adults only."],
      [{ health_consent: "true" }, 400, "Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."],
      [{ consent_version: "2000-01-01" }, 409, "The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."],
      [{ familyCode: undefined }, 403, "That invite code is not right."],
      [{ familyCode: "waffles" }, 403, "That invite code is not right."],
      [{ name: "  " }, 400, undefined],
    ]) {
      const refused = await signUp(more);
      assert.equal(refused.status, status, JSON.stringify(more));
      if (error) assert.equal(refused.body.error, error);
    }
    assert.equal(count("users"), 0, "none of them made an account");

    const made = await signUp({ tag: "Reddit|spring|ad-a" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body.token, /^[\w-]{43}$/);
    assert.deepEqual(made.set, []);
    const user = made.body.user;
    assert.deepEqual(
      [user.name, user.has_password, user.google, user.apple, user.email, user.needs_consent],
      ["Pat", false, { email: "pat@example.com" }, null, null, false],
    );
    assert.deepEqual(
      db.prepare("SELECT provider, subject, user_id, email FROM identities").all().map((r) => ({ ...r })),
      [{ provider: "google", subject: "fake-pat", user_id: user.id, email: "pat@example.com" }],
    );
    assert.equal(db.prepare("SELECT signup_tag FROM users").get().signup_tag, "reddit|spring|ad-a");
    assert.equal(count("pending_signups"), 0);
    const twice = await signUp({});
    assert.deepEqual([twice.status, twice.body.error], [410, "That took too long. Sign in with Google again."]);

    // The same Google account signs in to the same account; the token the app presented ends.
    const again = await googleSignIn("pat", { bearer: made.body.token });
    assert.equal(again.status, 200);
    assert.deepEqual(Object.keys(again.body).sort(), ["token", "user"]);
    assert.equal(again.body.user.id, user.id);
    assert.equal((await ask("GET", "/api/me", { bearer: made.body.token })).status, 401);
    assert.equal((await ask("GET", "/api/me", { bearer: again.body.token })).status, 200);
    assert.equal(count("users"), 1);
    // It has no password to guess, and cannot hold an email address.
    for (const password of ["", "password"]) assert.equal((await ask("POST", "/api/login", { body: { name: "Pat", password } })).status, 401);
    const email = await ask("PUT", "/api/me/email", { bearer: again.body.token, body: { email: "pat@example.com", password: "x" } });
    assert.equal(email.status, 409);
    // Nothing secret reached the log.
    const secrets = [first.body.signup_token, made.body.token, again.body.token];
    assert.ok(!logged.some((line) => secrets.some((s) => line.includes(s))), logged.join("\n"));
  }));

test("one Google account, two ways in: an account made on the website signs in from the app, and one made in the app signs in on the website", () =>
  site(async ({ ask, googleSignIn, googleSignUp, pageGoogle, count }) => {
    // Made on the website.
    const page = await pageGoogle("web");
    assert.equal(page.location, "/?auth=signup");
    const made = await ask("POST", "/api/signup", { version: null, cookie: page.signup, body: { name: "Webb", familyCode: "pancakes", ...BOXES } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const fromApp = await googleSignIn("web");
    assert.equal(fromApp.status, 200, JSON.stringify(fromApp.body));
    assert.equal(fromApp.body.user.id, made.body.user.id, "the same account, by Google's id");
    assert.ok(fromApp.body.token);
    assert.equal((await ask("GET", "/api/me", { bearer: fromApp.body.token })).body.user.name, "Webb");

    // Made in the app.
    const app = await googleSignUp("appy", "Appy");
    const back = await pageGoogle("appy");
    assert.equal(back.location, "/");
    assert.ok(back.sid);
    assert.equal((await ask("GET", "/api/me", { version: null, cookie: back.sid })).body.user.id, app.id);
    assert.equal(count("users"), 2);
    assert.equal(count("identities WHERE provider = 'google'"), 2);
  }));

test("an account is never found by its email: a Google account whose address another account has confirmed gets a sign-up of its own", () =>
  site(async ({ db, ask, googleSignIn, count }) => {
    const pw = await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } });
    db.prepare("UPDATE users SET email = 'pam@example.com', email_verified_at = '2026-12-09 00:00:00' WHERE id = ?").run(pw.body.user.id);
    const g = await googleSignIn("pam");
    assert.equal(g.body.needs_signup, true, "pam@example.com from Google does not open the account that has it");
    assert.equal(g.body.email, "pam@example.com");
    const made = await ask("POST", "/api/google/signup", { body: { signup_token: g.body.signup_token, name: "Pam G", familyCode: "pancakes", ...BOXES } });
    assert.equal(made.status, 201);
    assert.notEqual(made.body.user.id, pw.body.user.id);
    assert.equal(count("identities WHERE user_id = ?", pw.body.user.id), 0, "nothing was joined to the account with the address");
  }));

test("a Google sign-up in the app is closed, by invite code or open, as any sign-up is; a Google account may use the AI", async () => {
  await site(async ({ ask, googleSignIn, count }) => {
    const first = await googleSignIn("cy");
    const closed = await ask("POST", "/api/google/signup", { body: { signup_token: first.body.signup_token, name: "Cy", ...BOXES } });
    assert.deepEqual([closed.status, closed.body.error], [403, "Sign-up is closed: the server has no invite code set."]);
    assert.equal(count("users"), 0);
  }, { familyCode: "" });

  await site(async ({ db, ask, googleSignUp }) => {
    const ola = await googleSignUp("ola", "Ola", { familyCode: undefined });
    assert.equal(db.prepare("SELECT open_signup FROM users WHERE id = ?").get(ola.id).open_signup, 1);
    assert.equal(ola.user.ai_needs_email, false, "a linked Google account meets the rule");
    const lookup = await ask("POST", "/api/foods/lookup", { bearer: ola.token, body: { food: "oat milk" } });
    assert.equal(lookup.status, 200, JSON.stringify(lookup.body));
  }, { familyCode: "", openSignup: true });
});

test("a Google sign-up in the app is refused a taken name, a second account for one Google account, a sign-up left too long, and full days", async () => {
  await site(async ({ db, ask, googleSignIn, pageGoogle, count }) => {
    assert.equal((await ask("POST", "/api/register", { body: { name: "Ann", password: "longenough", familyCode: "pancakes", ...BOXES } })).status, 201);
    const one = await googleSignIn("ann");
    const two = await googleSignIn("ann");
    const finish = (signup_token, name) => ask("POST", "/api/google/signup", { body: { signup_token, name, familyCode: "pancakes", ...BOXES } });
    const taken = await finish(one.body.signup_token, "ann");
    assert.deepEqual([taken.status, taken.body.error], [409, "That name is taken."]);
    assert.equal((await finish(one.body.signup_token, "Ann Google")).status, 201, "and the sign-up is still there to finish");
    const linked = await finish(two.body.signup_token, "Ann Again");
    assert.deepEqual([linked.status, linked.body.error], [410, "That took too long. Sign in with Google again."], "finishing one finished both");
    // A sign-up begun on the website for the same Google account meanwhile is refused before its name is looked at.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', 'fake-ann', '', '', ?)")
      .run(sha("kept-token"), Math.floor(Date.now() / 1000) + 600);
    const kept = await finish("kept-token", "Ann Third");
    assert.deepEqual([kept.status, kept.body.error], [409, "That Google account already has an account here. Sign in with Google."]);
    // And the website, signing in with it, finds the account the app made.
    assert.equal((await pageGoogle("ann")).location, "/");
    assert.equal(count("users WHERE name LIKE 'Ann%'"), 2);

    const slow = await googleSignIn("slow");
    db.prepare("UPDATE pending_signups SET expires_at = 1 WHERE subject = 'fake-slow'").run();
    assert.equal((await finish(slow.body.signup_token, "Slow")).status, 410);

    // A half-finished Apple sign-up cannot be finished as Google.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'apple', 'a-1', '', '', ?)")
      .run(sha("apple-token"), Math.floor(Date.now() / 1000) + 600);
    assert.equal((await finish("apple-token", "Apo")).status, 410);
    for (const junk of [undefined, "", 42, ["x"]]) assert.equal((await ask("POST", "/api/google/signup", { body: { signup_token: junk, name: "J", familyCode: "pancakes", ...BOXES } })).status, 410);
  });

  await site(async ({ googleSignIn, ask }) => {
    const finish = async (who, name) => {
      const first = await googleSignIn(who);
      return ask("POST", "/api/google/signup", { body: { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES } });
    };
    assert.equal((await finish("ann", "Ann")).status, 201);
    const full = await finish("bea", "Bea");
    assert.deepEqual([full.status, full.body.error], [429, "Sign-ups are full for today. Try again tomorrow."]);
  }, { signupsPerDay: 1, signupsPerVisitor: 5 });
});

test("a nonce signs in once, only as handed out by this server for Google and for a sign-in, and only for its ten minutes", () =>
  site(async ({ ask, nonce, tick, signedIn, db }) => {
    const signIn = (id_token, n) => ask("POST", "/api/google/signin", { body: { id_token, nonce: n } });
    const failed = (res, why) => assert.deepEqual([res.status, res.body], [401, FAILED], why);
    const n = await nonce();
    const token = fakeGoogleAppToken("pat", n);
    assert.equal((await signIn(token, n)).status, 200);
    failed(await signIn(token, n), "the same token and nonce again: a replay");
    failed(await signIn(fakeGoogleAppToken("pat", "made-up"), "made-up"), "a nonce not handed out");
    const a = await nonce();
    const b = await nonce();
    failed(await signIn(fakeGoogleAppToken("pat", a), b), "a token made for another nonce");
    failed(await signIn(fakeGoogleAppToken("pat", a), undefined), "no nonce");
    assert.equal((await signIn(fakeGoogleAppToken("pat", a), a)).status, 200, "a refused try spends nothing");
    // Apple's nonces are not Google's.
    const appleNonce = (await ask("POST", "/api/apple/nonce")).body.nonce;
    failed(await signIn(fakeGoogleAppToken("pat", appleNonce), appleNonce), "a nonce Apple's route handed out");
    const googleNonce = await nonce();
    const apple = await ask("POST", "/api/apple/signin", { body: { identity_token: fakeAppleToken("pat", googleNonce), nonce: googleNonce } });
    assert.deepEqual([apple.status, apple.body.apple_failed], [401, true], "and the other way round");
    // A nonce for linking or deleting does not sign in.
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Lin', 'x')").run().lastInsertRowid;
    signedIn(id, "lin-token");
    for (const url of ["/api/me/google/nonce", "/api/me/delete/google/nonce"]) {
      const other = await nonce(url, { bearer: "lin-token" });
      failed(await signIn(fakeGoogleAppToken("pat", other), other), url);
    }
    const old = await nonce();
    tick(NONCE_SECONDS * 1000);
    failed(await signIn(fakeGoogleAppToken("pat", old), old), "run out");
  }, { apple: fakeApple }));

test("tokens Google would not vouch for are counted by the sign-in throttle, the one count; sign-ins that work are not", () =>
  site(async ({ ask, nonce, googleSignIn, tick }) => {
    const broken = async () => {
      const n = await nonce();
      return ask("POST", "/api/google/signin", { body: { id_token: fakeGoogleAppToken("broken", n), nonce: n } });
    };
    for (let i = 0; i < 8; i++) assert.equal((await broken()).status, 401);
    assert.equal((await ask("POST", "/api/google/signin", { body: { id_token: "x", nonce: "y" } })).status, 401, "a made-up nonce counts too");
    for (let i = 0; i < 12; i++) assert.equal((await googleSignIn(`ok${i}`)).status, 200);
    assert.equal((await ask("POST", "/api/google/signin", { body: {} })).status, 401, "the tenth failure is still checked");
    for (const [method, url, body] of [
      ["POST", "/api/google/nonce"], ["POST", "/api/google/signin", {}], ["POST", "/api/google/signup", {}],
      ["POST", "/api/login", { name: "anyone", password: "anything" }],
    ]) {
      const res = await ask(method, url, { body });
      assert.deepEqual([res.status, res.body.error], [429, "Too many tries. Wait 15 minutes."], url);
    }
    assert.equal((await ask("GET", "/auth/google", { version: null })).location, "/?auth=toomany", "the website's Google too");
    assert.equal((await ask("POST", "/api/google/nonce", { from: "10.8.0.2" })).status, 200, "another address is not");
    tick(15 * MINUTE + 1000);
    assert.equal((await googleSignIn("later")).status, 200);
  }));

test("Google's own trouble is not counted against the visitor; a token for the website's client, or another app, is", async () => {
  let time = Date.now();
  let mode = "down";
  const keys = async () => (mode === "down" ? new Response("busy", { status: 503 }) : Response.json({ keys: [jwk(publicKey, "key-1")] }));
  const real = makeGoogleApp({ clientId: IOS_ID, fetch: keys, now: () => time });
  await site(async ({ ask, nonce, count }) => {
    const signIn = async (claims = {}) => {
      const n = await nonce();
      return ask("POST", "/api/google/signin", { body: { id_token: idToken({ nonce: nonceClaim(n), ...claims }, { at: time }), nonce: n } });
    };
    for (let i = 0; i < 15; i++) {
      const res = await signIn();
      assert.deepEqual([res.status, res.body.error], [503, "Google could not be reached just now. Try again in a minute."]);
      time += 61 * 1000;
    }
    mode = "ok";
    const ok = await signIn();
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.needs_signup, true);
    assert.equal(ok.body.email, "pat@gmail.com");
    for (let i = 0; i < 5; i++) assert.deepEqual((await signIn({ aud: WEB_ID, azp: WEB_ID })).body, FAILED, "the website's client");
    for (let i = 0; i < 4; i++) assert.equal((await signIn({ aud: "other.apps.googleusercontent.com" })).status, 401);
    assert.equal((await signIn({ exp: Math.floor(time / 1000) - 1 })).status, 401, "run out");
    assert.equal((await ask("POST", "/api/google/nonce")).status, 429);
    assert.equal(count("users"), 0);
  }, { googleApp: real, now: () => time });
});

test("the app's Google routes take a JSON body of at most 16 kb, refused before anything is counted", () =>
  site(async ({ ask, googleSignIn, googleSignUp }) => {
    const pat = await googleSignUp("pat", "Pat");
    for (let i = 0; i < 12; i++) {
      for (const [url, bearer] of [["/api/google/signin"], ["/api/google/signup"], ["/api/me/google", pat.token], ["/api/me/delete/google", pat.token]]) {
        for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
          const res = await ask("POST", url, { bearer, body: "id_token=x&nonce=y", type });
          assert.equal(res.status, 415, `${url} ${type}`);
        }
      }
    }
    for (const [url, bearer] of [["/api/google/signin"], ["/api/google/signup"], ["/api/me/google", pat.token], ["/api/me/delete/google", pat.token]]) {
      assert.equal((await ask("POST", url, { bearer, body: { id_token: "x".repeat(17 * 1024), nonce: "y" } })).status, 413, url);
    }
    // Signed out, the signed-in routes read no body at all.
    assert.equal((await ask("POST", "/api/me/google", { body: { id_token: "x".repeat(17 * 1024) } })).status, 401);
    assert.equal((await googleSignIn("pat")).status, 200, "none of them counted");
  }));

test("one person's Google account never reaches another person's data or account", () =>
  site(async ({ ask, nonce, googleSignUp, count }) => {
    const pat = await googleSignUp("pat", "Pat");
    const saved = await ask("POST", "/api/meals", { bearer: pat.token, body: LUNCH });
    assert.equal(saved.status, 201);
    const sam = await googleSignUp("sam", "Sam");
    assert.equal((await ask("GET", "/api/me", { bearer: sam.token })).body.user.name, "Sam");
    assert.deepEqual((await ask("GET", "/api/days/2026-12-09", { bearer: sam.token })).body.meals, []);
    assert.equal((await ask("PUT", `/api/meals/${saved.body.id}`, { bearer: sam.token, body: LUNCH })).status, 404);
    assert.equal((await ask("DELETE", `/api/meals/${saved.body.id}`, { bearer: sam.token })).status, 404);
    // Sam signing in again with Pat's Google account at Google does not delete Pat, nor Sam.
    const n = await nonce("/api/me/delete/google/nonce", { bearer: sam.token });
    const del = await ask("POST", "/api/me/delete/google", { bearer: sam.token, body: { id_token: fakeGoogleAppToken("pat", n), nonce: n } });
    assert.deepEqual([del.status, del.body.wrong_account], [403, true]);
    // Nor can Sam link Pat's Google account.
    const l = await nonce("/api/me/google/nonce", { bearer: sam.token });
    const link = await ask("POST", "/api/me/google", { bearer: sam.token, body: { id_token: fakeGoogleAppToken("pat", l), nonce: l } });
    assert.deepEqual([link.status, link.body.error], [409, "That Google account already opens a different account here, so it was not linked."]);
    assert.equal(count("users"), 2);
    assert.equal((await ask("GET", "/api/days/2026-12-09", { bearer: pat.token })).body.meals.length, 1);
  }));

test("a password account links Google from the app's Settings, signs in with it, and unlinks it; the website's rules hold", () =>
  site(async ({ db, ask, nonce, googleSignIn, googleSignUp, pageGoogle, count }) => {
    const pw = await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } });
    const bearer = pw.body.token;
    const link = (who, n, opts = {}) => ask("POST", "/api/me/google", { bearer, ...opts, body: { id_token: fakeGoogleAppToken(who, n), nonce: n } });
    assert.equal((await ask("POST", "/api/me/google/nonce")).status, 401, "signed out, no nonce");
    // A sign-in nonce, or a deletion nonce, does not link.
    assert.deepEqual((await link("pam", await nonce())).body, FAILED);
    assert.deepEqual((await link("pam", await nonce("/api/me/delete/google/nonce", { bearer }))).body, FAILED);
    // Nor one asked for by another session of the same account.
    const elsewhere = (await ask("POST", "/api/login", { body: { name: "Pam", password: "longenough" } })).body.token;
    assert.deepEqual((await link("pam", await nonce("/api/me/google/nonce", { bearer: elsewhere }))).body, FAILED);
    assert.equal(count("identities"), 0);

    const linked = await link("pam", await nonce("/api/me/google/nonce", { bearer }));
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.deepEqual([linked.body.user.google, linked.body.user.has_password], [{ email: "pam@example.com" }, true]);
    assert.deepEqual(linked.set, []);
    // Linking it again is no change; another Google account is refused while one is linked.
    assert.equal((await link("pam", await nonce("/api/me/google/nonce", { bearer }))).status, 200);
    const second = await link("pam2", await nonce("/api/me/google/nonce", { bearer }));
    assert.deepEqual([second.status, second.body.error], [409, "A Google account is already linked. Unlink it first to link another."]);
    // A Google account that opens another account is not linked.
    await googleSignUp("gus", "Gus");
    const taken = await link("gus", await nonce("/api/me/google/nonce", { bearer }));
    assert.deepEqual([taken.status, taken.body.error], [409, "That Google account already opens a different account here, so it was not linked."]);
    assert.equal(count("identities WHERE user_id = ?", pw.body.user.id), 1);

    // Now the account signs in with Google, in the app and on the website.
    assert.equal((await googleSignIn("pam")).body.user.id, pw.body.user.id);
    assert.equal((await pageGoogle("pam")).location, "/");
    // Unlinked from the app, as the website does: the password remains.
    const unlinked = await ask("DELETE", "/api/me/google", { bearer });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.user.google, null);
    assert.equal((await googleSignIn("pam")).body.needs_signup, true, "the Google account opens nothing now");
    // A Google-only account cannot unlink its only way in (nor, with Apple sign-in off here, an Apple link: #337).
    const gus = db.prepare("SELECT user_id FROM identities WHERE subject = 'fake-gus'").get().user_id;
    const gusToken = (await googleSignIn("gus")).body.token;
    const refused = await ask("DELETE", "/api/me/google", { bearer: gusToken });
    assert.deepEqual([refused.status, refused.body.error], [409, "Google is the only way into this account, so it cannot be unlinked."]);
    assert.equal(count("identities WHERE user_id = ?", gus), 1);
  }));

test("an account with only Google is deleted from the app by signing in with that Google account again, and everything in it goes", () =>
  site(async ({ db, ask, nonce, googleSignIn, googleSignUp, signedIn, count, logged }) => {
    const pat = await googleSignUp("pat", "Pat");
    assert.equal((await ask("POST", "/api/meals", { bearer: pat.token, body: LUNCH })).status, 201);
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('t', 'google', 'fake-pat', '', 'Pat', ?)")
      .run(Math.floor(Date.now() / 1000) + 600);
    const kept = () => [count("users WHERE id = ?", pat.id), count("identities WHERE user_id = ?", pat.id), count("meals WHERE user_id = ?", pat.id)];

    // The password route turns it away, and says how.
    const pw = await ask("DELETE", "/api/me", { bearer: pat.token, body: { password: "anything" } });
    assert.deepEqual([pw.status, pw.body.error], [409, "This account has no password. Confirm with Google instead."]);

    const delNonce = (bearer) => nonce("/api/me/delete/google/nonce", { bearer });
    const del = (bearer, who, n) => ask("POST", "/api/me/delete/google", { bearer, body: { id_token: fakeGoogleAppToken(who, n), nonce: n } });
    assert.equal((await ask("POST", "/api/me/delete/google/nonce")).status, 401, "signed out, no nonce");

    // Without a fresh proof: no token, a made-up nonce, a sign-in or link nonce, a run-out one.
    assert.deepEqual((await ask("POST", "/api/me/delete/google", { bearer: pat.token, body: {} })).body, FAILED);
    assert.deepEqual((await del(pat.token, "pat", "made-up")).body, FAILED);
    assert.deepEqual((await del(pat.token, "pat", await nonce())).body, FAILED);
    assert.deepEqual((await del(pat.token, "pat", await nonce("/api/me/google/nonce", { bearer: pat.token }))).body, FAILED);
    const forDelete = await delNonce(pat.token);
    assert.equal((await ask("POST", "/api/google/signin", { body: { id_token: fakeGoogleAppToken("pat", forDelete), nonce: forDelete } })).status, 401, "a deletion nonce does not sign in");
    // Another Google account that signs in fine does not delete it.
    const other = await del(pat.token, "sam", await delNonce(pat.token));
    assert.deepEqual([other.status, other.body], [403, { error: "That is not the Google account linked to this one. Nothing was deleted.", wrong_account: true }]);
    // A nonce asked for by another session of the same account does not delete from this one.
    const elsewhere = (await googleSignIn("pat")).body.token;
    assert.deepEqual((await del(pat.token, "pat", await delNonce(elsewhere))).body, FAILED);
    // An admin cannot delete their own account here.
    setAdmins(db, [pat.id]);
    const admin = await del(pat.token, "pat", await delNonce(pat.token));
    assert.deepEqual([admin.status, admin.body.error], [409, "An admin account cannot be deleted here. The host has to take it off ADMIN_USER_IDS first."]);
    setAdmins(db, []);
    // A browser signed in to it is refused here: the website deletes through /auth/google/delete.
    signedIn(pat.id, "pat-browser");
    const page = await ask("POST", "/api/me/delete/google", { version: null, cookie: "__Host-sid=pat-browser", body: {} });
    assert.equal(page.status, 403);
    assert.deepEqual(kept(), [1, 1, 1], "Pat, the Google link and the meal are all still there");

    const gone = await del(pat.token, "pat", await delNonce(pat.token));
    assert.deepEqual([gone.status, gone.body], [200, { ok: true }]);
    assert.deepEqual(gone.set, []);
    assert.equal(gone.csd, null, "an app has no browser cache to clear");
    assert.deepEqual(kept(), [0, 0, 0]);
    assert.equal(count("sessions WHERE user_id = ?", pat.id), 0);
    assert.equal(count("pending_signups WHERE subject = 'fake-pat'"), 0);
    for (const token of [pat.token, elsewhere]) assert.equal((await ask("GET", "/api/me", { bearer: token })).status, 401);
    assert.equal((await ask("GET", "/api/me", { version: null, cookie: "__Host-sid=pat-browser" })).status, 401);
    assert.ok(logged.some((line) => new RegExp(`^Account deleted: id ${pat.id} at \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$`).test(line)), logged.join("\n"));
    assert.equal((await googleSignIn("pat")).body.needs_signup, true, "the Google account is a stranger's again");
  }));

test("a password account, or one with no Google, is told how to delete itself instead", () =>
  site(async ({ ask, nonce, db, signedIn }) => {
    const made = await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } });
    const n = await nonce("/api/me/delete/google/nonce", { bearer: made.body.token });
    const res = await ask("POST", "/api/me/delete/google", { bearer: made.body.token, body: { id_token: fakeGoogleAppToken("pam", n), nonce: n } });
    assert.deepEqual([res.status, res.body.error], [409, "This account has a password. Confirm with your password instead."]);
    // An account with only Apple.
    const ape = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ape', '')").run().lastInsertRowid;
    db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', 'a-ape', ?, '')").run(ape);
    signedIn(ape, "ape-token");
    const m = await nonce("/api/me/delete/google/nonce", { bearer: "ape-token" });
    const apple = await ask("POST", "/api/me/delete/google", { bearer: "ape-token", body: { id_token: fakeGoogleAppToken("ape", m), nonce: m } });
    assert.deepEqual([apple.status, apple.body.error], [409, "This account has no Google account linked to it."]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 2);
  }));

/**
 * fakeGoogleApp, except that the next check after hold() waits until the test lets it go, as a check
 * does while Google's keys are fetched. hold() answers { entered, release }: `entered` settles once the
 * route is waiting.
 */
function slowGoogle() {
  let next = null;
  return {
    googleApp: {
      async verifyIdToken(token, nonce) {
        const wait = next;
        next = null;
        if (wait) {
          wait.enter();
          await wait.held;
        }
        return fakeGoogleApp.verifyIdToken(token, nonce);
      },
    },
    hold() {
      const wait = {};
      const entered = new Promise((resolve) => (wait.enter = resolve));
      wait.held = new Promise((resolve) => (wait.release = resolve));
      next = wait;
      return { entered, release: wait.release };
    },
  };
}

test("a session signed out while Google's keys are fetched links nothing: the session is asked again after the wait", async () => {
  const slow = slowGoogle();
  await site(async ({ ask, nonce, count }) => {
    const pw = await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } });
    const bearer = pw.body.token;
    const n = await nonce("/api/me/google/nonce", { bearer });
    const wait = slow.hold();
    const linking = ask("POST", "/api/me/google", { bearer, body: { id_token: fakeGoogleAppToken("pam", n), nonce: n } });
    await wait.entered;
    assert.equal((await ask("POST", "/api/logout", { bearer })).status, 200, "signed out while the link waits");
    wait.release();
    const linked = await linking;
    assert.deepEqual([linked.status, linked.body.error], [401, "Please sign in."]);
    assert.equal(count("identities"), 0, "nothing was linked");
    // The same link with the session kept is linked: the 401 above is the sign-out's doing.
    const again = (await ask("POST", "/api/login", { body: { name: "Pam", password: "longenough" } })).body.token;
    const m = await nonce("/api/me/google/nonce", { bearer: again });
    const kept = slow.hold();
    const ok = ask("POST", "/api/me/google", { bearer: again, body: { id_token: fakeGoogleAppToken("pam", m), nonce: m } });
    await kept.entered;
    kept.release();
    assert.equal((await ok).status, 200);
    assert.equal(count("identities"), 1);
  }, { googleApp: slow.googleApp });
});

test("an account signed out everywhere while Google's keys are fetched is not deleted: the session is asked again after the wait", async () => {
  const slow = slowGoogle();
  await site(async ({ ask, nonce, googleSignIn, googleSignUp, count }) => {
    const pat = await googleSignUp("pat", "Pat");
    assert.equal((await ask("POST", "/api/meals", { bearer: pat.token, body: LUNCH })).status, 201);
    const elsewhere = (await googleSignIn("pat")).body.token;
    const n = await nonce("/api/me/delete/google/nonce", { bearer: pat.token });
    const wait = slow.hold();
    const deleting = ask("POST", "/api/me/delete/google", { bearer: pat.token, body: { id_token: fakeGoogleAppToken("pat", n), nonce: n } });
    await wait.entered;
    // Signed out everywhere from another phone while the deletion waits: this session ends too.
    assert.equal((await ask("POST", "/api/logout/all", { bearer: elsewhere })).status, 200);
    wait.release();
    const gone = await deleting;
    assert.deepEqual([gone.status, gone.body.error], [401, "Please sign in."]);
    assert.deepEqual([count("users WHERE id = ?", pat.id), count("identities WHERE user_id = ?", pat.id), count("meals WHERE user_id = ?", pat.id)], [1, 1, 1], "nothing was deleted");
  }, { googleApp: slow.googleApp });
});

test("an app too old can delete an account made with Google through the two Google deletion routes, and nothing else of Google's (#292)", () =>
  site(async ({ db, ask }) => {
    const OLD = "2.0";
    const n1 = (await ask("POST", "/api/google/nonce", { version: "2.1" })).body.nonce;
    const first = await ask("POST", "/api/google/signin", { version: "2.1", body: { id_token: fakeGoogleAppToken("pat", n1), nonce: n1 } });
    const made = await ask("POST", "/api/google/signup", { version: "2.1", body: { signup_token: first.body.signup_token, name: "Pat", familyCode: "pancakes", ...BOXES } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { id } = made.body.user;
    const bearer = made.body.token;
    // The other Google routes stay shut to the old app, unlinking included.
    for (const [method, url, body] of [
      ["POST", "/api/google/nonce"], ["POST", "/api/google/signin", {}], ["POST", "/api/google/signup", {}],
      ["POST", "/api/me/google/nonce"], ["POST", "/api/me/google", {}], ["DELETE", "/api/me/google"],
    ]) {
      const res = await ask(method, url, { version: OLD, bearer, body });
      assert.deepEqual([res.status, res.body.app_too_old], [403, true], `${method} ${url}`);
    }
    // Still checked: Google's proof, the sign-in, and a version that can be read.
    const n2 = await ask("POST", "/api/me/delete/google/nonce", { version: OLD, bearer });
    assert.equal(n2.status, 200, JSON.stringify(n2.body));
    const wrong = await ask("POST", "/api/me/delete/google", { version: OLD, bearer, body: { id_token: fakeGoogleAppToken("other", n2.body.nonce), nonce: n2.body.nonce } });
    assert.deepEqual([wrong.status, wrong.body.wrong_account], [403, true]);
    assert.equal((await ask("POST", "/api/me/delete/google/nonce", { version: "v2", bearer })).status, 400);
    assert.equal((await ask("POST", "/api/me/delete/google/nonce", { version: OLD })).status, 401, "no token: the sign-in check still applies");
    assert.equal((await ask("GET", "/api/me/delete/google/nonce", { version: OLD, bearer })).body.app_too_old, true, "only the POST");
    assert.equal((await ask("POST", "/api/me/delete/google/", { version: OLD, bearer, body: {} })).body.app_too_old, true, "only that exact path");
    const n3 = (await ask("POST", "/api/me/delete/google/nonce", { version: OLD, bearer })).body.nonce;
    const gone = await ask("POST", "/api/me/delete/google", { version: OLD, bearer, body: { id_token: fakeGoogleAppToken("pat", n3), nonce: n3 } });
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(id).n, 0);
    assert.equal((await ask("GET", "/api/me", { version: "2.1", bearer })).status, 401);
  }, { minAppVersion: "2.1" }));

// ---------- unlinking Google never leaves an account with no way in (#337) ----------

const GOOGLE_ONLY = "Google is the only way into this account, so it cannot be unlinked.";
const APPLE_OFF = "Sign in with Apple is switched off, so Google is the only way into this account and it cannot be unlinked.";

/** One account per shape of ways in, made straight in the database, each with a session for the app (a bearer token) and the website (a cookie). */
function accountsWithWays(db) {
  const made = {};
  let n = 0;
  for (const [shape, { password, google, apple }] of Object.entries({
    password_google: { password: true, google: true, apple: false },
    google_only: { password: false, google: true, apple: false },
    apple_google: { password: false, google: true, apple: true },
    all_three: { password: true, google: true, apple: true },
  })) {
    n += 1;
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(`User${n}`, password ? "x" : "").lastInsertRowid;
    const link = (provider) => db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)").run(provider, `${provider}-${n}`, id, `${provider}${n}@example.com`);
    if (google) link("google");
    if (apple) link("apple");
    for (const way of ["app", "web"]) db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha(`${shape}-${way}`), id);
    made[shape] = { id, bearer: `${shape}-app`, cookie: `__Host-sid=${shape}-web` };
  }
  return made;
}

for (const [label, apple, expected] of [
  ["Apple sign-in on", fakeApple, { password_google: true, google_only: false, apple_google: true, all_three: true }],
  ["Apple sign-in off", null, { password_google: true, google_only: false, apple_google: false, all_three: true }],
]) {
  test(`unlinking Google, with ${label}: allowed only while another way in works, and the page and the app are told the same`, () =>
    Promise.all(["app", "web"].map((how) =>
      site(async ({ db, ask }) => {
        const accounts = accountsWithWays(db);
        const who = (shape) => (how === "app" ? { bearer: accounts[shape].bearer } : { cookie: accounts[shape].cookie, version: null });
        // What each is told before it presses anything.
        for (const [shape, allowed] of Object.entries(expected)) {
          const me = await ask("GET", "/api/me", who(shape));
          assert.equal(me.body.user.can_unlink_google, allowed, `${shape} is told ${allowed}`);
        }
        for (const [shape, allowed] of Object.entries(expected)) {
          const res = await ask("DELETE", "/api/me/google", who(shape));
          const links = db.prepare("SELECT COUNT(*) AS n FROM identities WHERE user_id = ? AND provider = 'google'").get(accounts[shape].id).n;
          if (allowed) {
            assert.equal(res.status, 200, `${shape}: ${res.text}`);
            assert.equal(res.body.user.google, null);
            assert.equal(res.body.user.can_unlink_google, false, "nothing left to unlink");
            assert.equal(links, 0);
          } else {
            const why = shape === "apple_google" ? APPLE_OFF : GOOGLE_ONLY;
            assert.deepEqual([res.status, res.body.error], [409, why], shape);
            assert.equal(links, 1, `${shape} keeps its Google account`);
          }
          // Whatever happened, the account still has a way in that works now.
          const left = db.prepare("SELECT (pass_hash != '') AS pw FROM users WHERE id = ?").get(accounts[shape].id).pw;
          const identities = db.prepare("SELECT provider FROM identities WHERE user_id = ?").all(accounts[shape].id).map((r) => r.provider);
          assert.ok(left || identities.includes("google") || (apple && identities.includes("apple")), `${shape} is not locked out`);
        }
      }, { apple }))));
}

test("an Apple-only account that links Google in the app, with Apple sign-in off, cannot then unlink it (#337)", () =>
  site(async ({ db, ask, nonce }) => {
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ann', '')").run().lastInsertRowid;
    db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', 'a-ann', ?, 'ann@example.com')").run(id);
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha("ann-token"), id);
    const bearer = "ann-token";
    const n = await nonce("/api/me/google/nonce", { bearer });
    const linked = await ask("POST", "/api/me/google", { bearer, body: { id_token: fakeGoogleAppToken("ann", n), nonce: n } });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.user.can_unlink_google, false);
    const refused = await ask("DELETE", "/api/me/google", { bearer });
    assert.deepEqual([refused.status, refused.body.error], [409, APPLE_OFF]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE user_id = ?").get(id).n, 2);
  }, { apple: null }));

// Unlinking asks first whether there is a Google account to unlink: an account with none is answered
// as it is, and is never told that Google is its only way in.
for (const [label, apple] of [["Apple sign-in on", fakeApple], ["Apple sign-in off", null]]) {
  test(`unlinking Google from an account with no Google account, with ${label}, changes nothing and says nothing false`, () =>
    Promise.all(["app", "web"].map((how) =>
      site(async ({ db, ask }) => {
        let n = 0;
        for (const [shape, password, appleLinked] of [["password", true, false], ["apple", false, true], ["password_apple", true, true]]) {
          n += 1;
          const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(`None${n}`, password ? "x" : "").lastInsertRowid;
          if (appleLinked) db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', ?, ?, ?)").run(`apple-none-${n}`, id, `none${n}@example.com`);
          db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha(`none-${shape}`), id);
          const who = how === "app" ? { bearer: `none-${shape}` } : { cookie: `__Host-sid=none-${shape}`, version: null };
          const before = await ask("GET", "/api/me", who);
          const res = await ask("DELETE", "/api/me/google", who);
          assert.equal(res.status, 200, `${shape}: ${res.text}`);
          assert.deepEqual(res.body.user, before.body.user, `${shape} is answered as it is`);
          assert.equal(res.body.user.google, null);
          assert.equal(res.body.user.can_unlink_google, false);
          assert.deepEqual(db.prepare("SELECT provider FROM identities WHERE user_id = ?").all(id).map((r) => r.provider), appleLinked ? ["apple"] : []);
          assert.equal(db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(id).pass_hash, password ? "x" : "");
        }
      }, { apple }))));
}

test("a full database still signs in with Google from the app, links and deletes with it, keeps a half-finished sign-up, and makes no account", async () => {
  const db = openDb(":memory:");
  let pat;
  let pam;
  await site(async ({ ask, googleSignUp }) => {
    pat = await googleSignUp("pat", "Pat");
    pam = (await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } })).body;
  }, { db });
  await site(async ({ ask, nonce, googleSignIn, count }) => {
    const known = await googleSignIn("pat");
    assert.equal(known.status, 200);
    assert.equal(known.body.user.id, pat.id);
    const unknown = await googleSignIn("new");
    assert.equal(unknown.body.needs_signup, true, "a half-finished sign-up is let through: it is swept after 15 minutes");
    const made = await ask("POST", "/api/google/signup", { body: { signup_token: unknown.body.signup_token, name: "New", familyCode: "pancakes", ...BOXES } });
    assert.deepEqual([made.status, made.body.error], [507, NO_ACCOUNTS]);
    const l = await nonce("/api/me/google/nonce", { bearer: pam.token });
    const linked = await ask("POST", "/api/me/google", { bearer: pam.token, body: { id_token: fakeGoogleAppToken("pam", l), nonce: l } });
    assert.equal(linked.status, 200, "linking is let through, as on the website");
    const n = await nonce("/api/me/delete/google/nonce", { bearer: known.body.token });
    const gone = await ask("POST", "/api/me/delete/google", { bearer: known.body.token, body: { id_token: fakeGoogleAppToken("pat", n), nonce: n } });
    assert.equal(gone.status, 200);
    assert.equal(count("users"), 1);
  }, { db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
});
