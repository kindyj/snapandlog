// Sign in with Apple, for the iPhone app (issue #51): server/apple.js against identity tokens signed
// with a key of the test's own, the nonce, and the routes with Apple stubbed by fakeApple (or by the
// real apple.js with Apple's key list stubbed, where Apple's own trouble is what is tried).

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import {
  APPLE_ISSUER, AppleError, NONCE_SECONDS, appleFromEnv, appleSigninKey, appleTokensFromEnv, fakeApple, fakeAppleToken, makeApple,
  makeAppleNonces, makeAppleTokens, nonceClaim,
} from "../server/apple.js";
import { HEALTH_CONSENT, accountName, createApp, madeUpName } from "../server/app.js";
import { hashPassword, sha } from "../server/auth.js";
import { openDb, setAdmins } from "../server/db.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const VERSION = "1.0";
// A deletion's answer when the account had an Apple account and there was nothing to tell Apple with.
const BY_HAND = { ok: true, apple_by_hand: true };
const CLIENT_ID = "com.snapandlog.app";
const MINUTE = 60 * 1000;
const LUNCH = { day: "2026-12-08", title: "Lunch", source: "manual", items: [{ name: "Rice", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }] };
const NO_ACCOUNTS = "Snap and Log has run out of storage space, so it cannot take new accounts right now. Please try again later.";

// ---------- apple.js itself, with Apple's key list stubbed ----------

const NOW = Date.parse("2026-12-08T12:00:00Z");
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const second = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const RAW = "the-raw-nonce-the-server-gave-out";
const jwk = (key, kid, more = {}) => ({ ...key.export({ format: "jwk" }), kid, use: "sig", alg: "RS256", ...more });

/** An identity token as Apple signs one (the claims of Apple's "id_token" page), changed by `claims`. */
function identityToken(claims = {}, { key = privateKey, header = {}, at = NOW } = {}) {
  const head = b64({ kid: "key-1", alg: "RS256", ...header });
  const payload = b64({
    iss: APPLE_ISSUER, aud: CLIENT_ID, exp: at / 1000 + 600, iat: at / 1000, sub: "001234.0a1b2c3d4e5f.1234",
    nonce: nonceClaim(RAW), c_hash: "x", email: "pat@privaterelay.appleid.com", email_verified: "true",
    is_private_email: "true", auth_time: at / 1000, nonce_supported: true, real_user_status: 2,
    ...claims,
  });
  const signature = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${payload}`), key).toString("base64url");
  return `${head}.${payload}.${signature}`;
}

/**
 * The real apple.js, with Apple's key list answered by `keys()` (or failing as `mode` says), at a
 * clock the test moves. `asked` counts the asks for the list.
 */
function appleWith({ keys = () => [jwk(publicKey, "key-1")] } = {}) {
  const env = { time: NOW, mode: "ok", asked: 0, keys, hold: null };
  const fetchStub = async (url) => {
    assert.equal(url, "https://appleid.apple.com/auth/keys");
    env.asked += 1;
    if (env.hold) await env.hold;
    if (env.mode === "unreachable") throw new TypeError("fetch failed");
    if (env.mode === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (env.mode === "down") return new Response("<html>busy</html>", { status: 503 });
    if (env.mode === "unreadable") return new Response("not json", { status: 200 });
    if (env.mode === "empty") return Response.json({ keys: [] });
    return Response.json({ keys: env.keys() });
  };
  const apple = makeApple({ clientId: CLIENT_ID, fetch: fetchStub, now: () => env.time });
  // The nonce the server expects: the claim of RAW unless one is given, undefined included.
  env.verify = (token, ...nonce) => apple.verifyIdentityToken(token, nonce.length ? nonce[0] : nonceClaim(RAW));
  return env;
}
const refusedWith = (why, outage = false) => (err) => {
  assert.ok(err instanceof AppleError, err.message);
  assert.match(err.message, why);
  assert.equal(err.outage, outage, err.message);
  return true;
};

test("a good identity token becomes Apple's id for the person and their email; the flags come as strings or Booleans", async () => {
  const a = appleWith();
  assert.deepEqual(await a.verify(identityToken()), {
    subject: "001234.0a1b2c3d4e5f.1234", email: "pat@privaterelay.appleid.com", emailVerified: true, privateEmail: true,
  });
  assert.equal(a.asked, 1);
  for (const [given, read] of [[true, true], ["true", true], [false, false], ["false", false], [undefined, false], ["yes", false], [1, false]]) {
    const who = await a.verify(identityToken({ email_verified: given, is_private_email: given }));
    assert.deepEqual([who.emailVerified, who.privateEmail], [read, read], String(given));
  }
  // A Work & School account may have no address (Apple's page); the person is still named.
  assert.deepEqual(await a.verify(identityToken({ email: undefined })), { subject: "001234.0a1b2c3d4e5f.1234", email: "", emailVerified: true, privateEmail: true });
  assert.equal(a.asked, 1, "the key list is kept, not fetched for each token");
});

test("an identity token that is forged, not Apple's, for another app, run out, or for another nonce is refused", async () => {
  const a = appleWith();
  const refused = (token, why, ...nonce) => assert.rejects(a.verify(token, ...nonce), refusedWith(why));
  await refused(identityToken({}, { key: stranger.privateKey }), /signature is wrong/);
  for (const iss of ["https://appleid.apple.com/", "appleid.apple.com", "https://accounts.google.com", undefined]) {
    await refused(identityToken({ iss }), /not from Apple/);
  }
  for (const aud of ["com.snapandlog.app.tests", "com.example.other", [CLIENT_ID], undefined]) await refused(identityToken({ aud }), /another app/);
  await refused(identityToken({ exp: NOW / 1000 }), /expired/);
  await refused(identityToken({ exp: NOW / 1000 - 3600 }), /expired/);
  await refused(identityToken({ exp: "soon" }), /expired/);
  await refused(identityToken({ nonce: nonceClaim("another nonce") }), /another sign-in/);
  await refused(identityToken({ nonce: RAW }), /another sign-in/, nonceClaim(RAW)); // the app passed the raw value, not its hash
  await refused(identityToken({ nonce: undefined, nonce_supported: false }), /another sign-in/);
  await refused(identityToken(), /another sign-in/, ""); // the server expects none: never taken
  await refused(identityToken(), /another sign-in/, undefined);
  await refused(identityToken({ sub: "" }), /names nobody/);
  await refused(identityToken({ sub: 42 }), /names nobody/);
  await refused(identityToken({ sub: "x".repeat(256) }), /names nobody/);
  for (const junk of ["not-a-token", "", "a.b", "a.b.c.d", null, 42, "x".repeat(9000)]) await refused(junk, /no identity token|not readable/);
  await refused(`${b64({ alg: "RS256", kid: "key-1" }).slice(0, 5)}!.e30.x`, /not readable/);
  assert.equal(a.asked, 1);
});

test("a token that picks its own algorithm is refused before any key is looked at", async () => {
  const a = appleWith();
  const [, payload] = identityToken().split(".");
  const refused = (token) => assert.rejects(a.verify(token), refusedWith(/not RS256/));
  // Unsigned.
  await refused(`${b64({ alg: "none", kid: "key-1" })}.${payload}.`);
  await refused(`${b64({ kid: "key-1" })}.${payload}.`);
  // Signed with Apple's public key as an HMAC secret: anyone has that key.
  for (const alg of ["HS256", "HS512"]) {
    const head = b64({ alg, kid: "key-1" });
    const secret = publicKey.export({ type: "spki", format: "pem" });
    const hmac = crypto.createHmac(alg === "HS256" ? "sha256" : "sha512", secret).update(`${head}.${payload}`).digest("base64url");
    await refused(`${head}.${payload}.${hmac}`);
  }
  // Another RSA algorithm, and ES256, which Apple's page names but its keys are not.
  for (const alg of ["RS512", "PS256", "ES256", "rs256"]) await refused(identityToken({}, { header: { alg } }));
  assert.equal(a.asked, 0, "Apple was never asked for its keys");
  // A payload changed after signing.
  const [head, , signature] = identityToken().split(".");
  const [, theirs] = identityToken({ sub: "someone-else" }).split(".");
  await assert.rejects(a.verify(`${head}.${theirs}.${signature}`), refusedWith(/signature is wrong/));
});

test("a key Apple does not list makes the server ask Apple again, at most once a minute, and a new key is found that way", async () => {
  let list = [jwk(publicKey, "key-1")];
  const a = appleWith({ keys: () => list });
  await a.verify(identityToken());
  assert.equal(a.asked, 1);
  // Made-up key ids within a minute of the last ask: none.
  for (let i = 0; i < 5; i++) await assert.rejects(a.verify(identityToken({}, { header: { kid: `made-up-${i}` } })), refusedWith(/does not list/));
  assert.equal(a.asked, 1);
  // A minute on: one ask, then none for the rest of the minute, however many come.
  a.time += MINUTE + 1;
  for (let i = 0; i < 20; i++) await assert.rejects(a.verify(identityToken({}, { header: { kid: `made-up-${i}` } })), refusedWith(/does not list/));
  assert.equal(a.asked, 2);
  await assert.rejects(a.verify(identityToken({}, { header: { kid: undefined } })), refusedWith(/does not list/));
  // Apple adds a key. Within the minute it is not asked for yet.
  list = [jwk(publicKey, "key-1"), jwk(second.publicKey, "key-2")];
  const rotated = identityToken({}, { key: second.privateKey, header: { kid: "key-2" } });
  await assert.rejects(a.verify(rotated), refusedWith(/does not list/));
  a.time += MINUTE + 1;
  assert.equal((await a.verify(rotated)).subject, "001234.0a1b2c3d4e5f.1234");
  assert.equal(a.asked, 3);
  // A key listed for another algorithm, or not for signing, is not taken.
  list = [jwk(publicKey, "key-1"), jwk(second.publicKey, "key-3", { alg: "RS512" }), jwk(second.publicKey, "key-4", { use: "enc" })];
  a.time += MINUTE + 1;
  for (const kid of ["key-3", "key-4"]) {
    a.time += MINUTE + 1;
    await assert.rejects(a.verify(identityToken({}, { key: second.privateKey, header: { kid } })), refusedWith(/does not list/));
  }
});

test("many tokens at once with no keys yet make one ask of Apple", async () => {
  const a = appleWith();
  let release;
  a.hold = new Promise((resolve) => (release = resolve));
  const all = Promise.all(Array.from({ length: 8 }, () => a.verify(identityToken())));
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await all).length, 8);
  assert.equal(a.asked, 1);
});

test("Apple's keys out of reach is Apple's trouble, not the token's; a list a day old is asked for again, and still serves while Apple is down", async () => {
  for (const mode of ["unreachable", "timeout", "down", "unreadable", "empty"]) {
    const a = appleWith();
    a.mode = mode;
    await assert.rejects(a.verify(identityToken()), refusedWith(/Apple's key/, true), mode);
    // Within the minute it is not asked again, and a token is still not blamed for it.
    await assert.rejects(a.verify(identityToken()), refusedWith(/could not be had/, true), mode);
    assert.equal(a.asked, 1, mode);
    a.mode = "ok";
    a.time += MINUTE + 1;
    assert.ok(await a.verify(identityToken({}, { at: a.time })), mode);
  }

  let list = [jwk(publicKey, "key-1")];
  const a = appleWith({ keys: () => list });
  await a.verify(identityToken());
  // A day on, Apple is down: the day-old list still serves the key it has, and is asked for again
  // at most once a minute; a key it does not have is Apple's trouble.
  a.time += 24 * 60 * MINUTE + 1;
  a.mode = "down";
  assert.ok(await a.verify(identityToken({}, { at: a.time })));
  assert.equal(a.asked, 2);
  assert.ok(await a.verify(identityToken({}, { at: a.time })));
  assert.equal(a.asked, 2);
  await assert.rejects(a.verify(identityToken({}, { at: a.time, key: second.privateKey, header: { kid: "key-2" } })), refusedWith(/could not be had/, true));
  // Apple is back and has taken key-1 off its list: a token signed with it is refused.
  a.mode = "ok";
  list = [jwk(second.publicKey, "key-2")];
  a.time += MINUTE + 1;
  await assert.rejects(a.verify(identityToken({}, { at: a.time })), refusedWith(/does not list/));
  assert.ok(await a.verify(identityToken({}, { at: a.time, key: second.privateKey, header: { kid: "key-2" } })));
});

test("a nonce is taken only if this server gave it out, for this purpose and session, within its ten minutes, and only once", () => {
  let time = NOW;
  const nonces = makeAppleNonces({ now: () => time });
  const n = nonces.issue("signin");
  assert.match(n, /^\d+\.[\w-]{43}\.[\w-]{43}$/);
  assert.equal(nonces.seconds, NONCE_SECONDS);
  assert.equal(NONCE_SECONDS, 600);
  assert.equal(nonces.fresh(n, "signin"), true);
  assert.equal(nonces.fresh(n, "delete"), false, "another purpose");
  assert.equal(nonces.fresh(n, "signin", "a-session-mark"), false, "bound to something else");
  const forDelete = nonces.issue("delete", "mark-1");
  assert.equal(nonces.fresh(forDelete, "delete", "mark-1"), true);
  assert.equal(nonces.fresh(forDelete, "delete", "mark-2"), false, "another session");
  assert.equal(nonces.fresh(forDelete, "signin"), false);

  // Made up, changed, or from another server (another key).
  const [when, random, mac] = n.split(".");
  const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  for (const made of [
    `${when}.${flip(random)}.${mac}`, `${Number(when) + 600}.${random}.${mac}`, `${when}.${random}.${flip(mac)}`,
    makeAppleNonces({ now: () => time }).issue("signin"), "", "x", `${n}.`, ` ${n}`, null, 42, { n },
  ]) {
    assert.equal(nonces.fresh(made, "signin"), false, String(made));
  }

  // Once spent, it is not fresh, and cannot be spent again.
  assert.equal(nonces.spend(n), true);
  assert.equal(nonces.fresh(n, "signin"), false);
  assert.equal(nonces.spend(n), false);
  assert.equal(nonces.size(), 1);

  // Ten minutes on, a nonce has run out, and what was spent is forgotten at the next spend.
  const late = nonces.issue("signin");
  time += NONCE_SECONDS * 1000 - 1000;
  assert.equal(nonces.fresh(late, "signin"), true, "a second before it runs out");
  time += 1000;
  assert.equal(nonces.fresh(late, "signin"), false, "run out");
  const next = nonces.issue("signin");
  assert.equal(nonces.spend(next), true);
  assert.equal(nonces.size(), 1, "the one spent ten minutes ago is gone");
});

test("the claim the app passes to Apple is the nonce's SHA-256 in lower-case hex", () => {
  assert.equal(nonceClaim("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // FIPS 180-2's example
  assert.equal(fakeAppleToken("pat", "abc"), "fake:pat:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("Apple is on only with the app's bundle id, and FAKE_APPLE is refused on a real site", async () => {
  assert.throws(() => appleFromEnv({ FAKE_APPLE: "1" }, { realSite: true }), /FAKE_APPLE=1 signs anyone in with no Apple at all/);
  assert.deepEqual(appleFromEnv({ FAKE_APPLE: "1", APPLE_CLIENT_ID: CLIENT_ID }, { realSite: false }), { apple: fakeApple, fake: true, off: "" });
  assert.deepEqual(appleFromEnv({}, { realSite: true }), { apple: null, fake: false, off: "APPLE_CLIENT_ID is not set" });
  assert.deepEqual(appleFromEnv({ APPLE_CLIENT_ID: "  " }, { realSite: true }).apple, null);
  for (const bad of ["snapandlog", "com.snapandlog.app/", "https://snapandlog.com", "com..app"]) {
    const { apple, off } = appleFromEnv({ APPLE_CLIENT_ID: bad }, { realSite: true });
    assert.equal(apple, null, bad);
    assert.match(off, /not an app's bundle id/);
  }
  for (const value of ["true", "yes", " 1"]) assert.equal(appleFromEnv({ FAKE_APPLE: value }, { realSite: true }).apple, null, value);
  const { apple } = appleFromEnv({ APPLE_CLIENT_ID: ` ${CLIENT_ID} ` }, { realSite: true });
  assert.equal(typeof apple.verifyIdentityToken, "function");
  assert.notEqual(apple, fakeApple);
  // The fake still wants the nonce's claim, and can be told to fail.
  assert.equal((await fakeApple.verifyIdentityToken(fakeAppleToken("pat", RAW), nonceClaim(RAW))).subject, "fake-pat");
  await assert.rejects(fakeApple.verifyIdentityToken(fakeAppleToken("pat", RAW), nonceClaim("other")), AppleError);
  await assert.rejects(fakeApple.verifyIdentityToken(fakeAppleToken("broken", RAW), nonceClaim(RAW)), AppleError);
  await assert.rejects(fakeApple.verifyIdentityToken(`fake:pat:${RAW}`, RAW), AppleError);
});

// ---------- the routes, with Apple stubbed ----------

/**
 * A server of its own, set up as the live site is (https cookies, one trusted proxy), with Apple
 * stubbed by fakeApple unless `options.apple` says otherwise. Every request comes from one address
 * unless `from` names another, so each test has its own throttle. The log is captured.
 */
async function site(run, options = {}) {
  let time = Date.now();
  const db = options.db ?? openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", apple: fakeApple, secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => time,
    ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  /** One request. `version` null sends no app version (a browser's request); `bearer` the app's token. */
  const ask = async (method, url, { bearer, version = VERSION, body, type = "application/json", from = "10.7.0.1", cookie } = {}) => {
    const headers = { "X-Forwarded-For": from };
    if (version !== null) headers["Snaplog-App-Version"] = version;
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = type;
    const res = await fetch(base + url, { method, headers, body: body === undefined || typeof body === "string" ? body : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: json, text, set: res.headers.getSetCookie(), csd: res.headers.get("clear-site-data") };
  };
  const nonce = async (opts = {}) => {
    const res = await ask("POST", "/api/apple/nonce", opts);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.nonce;
  };
  /** Apple's sheet and the first request: the Apple account `who`, with a fresh nonce. */
  const appleSignIn = async (who, { name, ...opts } = {}) => {
    const n = await nonce(opts);
    return ask("POST", "/api/apple/signin", { ...opts, body: { identity_token: fakeAppleToken(who, n), nonce: n, ...(name ? { name } : {}) } });
  };
  /** A new account made with the Apple account `who`. Answers its id and token. */
  const appleSignUp = async (who, name, more = {}) => {
    const first = await appleSignIn(who);
    assert.equal(first.body?.needs_signup, true, JSON.stringify(first.body));
    const made = await ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES, ...more } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return { id: made.body.user.id, token: made.body.token, user: made.body.user };
  };
  const count = (sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;
  const logged = [];
  const kept = { log: console.log, warn: console.warn, error: console.error };
  for (const name of Object.keys(kept)) console[name] = (...args) => logged.push(args.map(String).join(" "));
  try {
    await run({ db, ask, nonce, appleSignIn, appleSignUp, count, logged, tick: (ms) => (time += ms), now: () => time });
  } finally {
    Object.assign(console, kept);
    server.close();
  }
}

test("the Apple routes are the app's only, and with no Apple they do not exist", async () => {
  await site(async ({ ask }) => {
    assert.equal((await ask("GET", "/api/config", { version: null })).body.apple, true);
    for (const url of ["/api/apple/nonce", "/api/apple/signin", "/api/apple/signup"]) {
      // A browser's request (no app header): refused before any body is read or anything counted.
      const res = await ask("POST", url, { version: null, body: { identity_token: "x", nonce: "y" } });
      assert.deepEqual([res.status, res.body.error], [403, "Sign in with Apple is only in the iPhone app."], url);
      assert.deepEqual(res.set, [], url);
    }
  });
  await site(async ({ ask, db }) => {
    assert.equal((await ask("GET", "/api/config", { version: null })).body.apple, false);
    // Signed out, an address the app does not have is a 401, like any other under /api.
    assert.equal((await ask("POST", "/api/apple/nonce")).status, 401);
    assert.equal((await ask("POST", "/api/apple/signin", { body: {} })).status, 401);
    const id = db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ida', '')").run().lastInsertRowid;
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha("ida-token"), id);
    assert.equal((await ask("POST", "/api/me/delete/apple/nonce", { bearer: "ida-token" })).status, 404);
    assert.equal((await ask("POST", "/api/me/delete/apple", { bearer: "ida-token", body: {} })).status, 404);
  }, { apple: null });
});

test("a new Apple account owes a name, both boxes and the invite code; then it is an account that signs in with Apple", () =>
  site(async ({ db, ask, appleSignIn, count, logged }) => {
    const first = await appleSignIn("pat", { name: "  Pat  " });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(Object.keys(first.body).sort(), ["email", "expires_in", "name", "needs_signup", "signup_token"]);
    assert.equal(first.body.needs_signup, true);
    assert.match(first.body.signup_token, /^[\w-]{43}$/);
    assert.deepEqual([first.body.email, first.body.name, first.body.expires_in], ["pat@privaterelay.example", "Pat", 900]);
    assert.deepEqual(first.set, [], "no cookie, ever");
    assert.equal(count("users"), 0, "no account yet");
    const pending = db.prepare("SELECT * FROM pending_signups").get();
    assert.deepEqual(
      { ...pending, expires_at: typeof pending.expires_at },
      { token_hash: sha(first.body.signup_token), provider: "apple", subject: "fake-pat", email: "pat@privaterelay.example", name: "Pat", expires_at: "number", refresh_token: null },
    );

    const signUp = (more) =>
      ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name: "Pat", familyCode: "pancakes", ...BOXES, ...more } });
    for (const [more, status, error] of [
      [{ adult: undefined }, 400, "Tick the box to say you are 18 or older. Snap and Log is for adults only."],
      [{ adult: "true" }, 400, "Tick the box to say you are 18 or older. Snap and Log is for adults only."],
      [{ health_consent: false }, 400, "Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."],
      [{ consent_version: "2000-01-01" }, 409, "The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."],
      [{ familyCode: undefined }, 403, "That invite code is not right."],
      [{ familyCode: "waffles" }, 403, "That invite code is not right."],
      // A name left empty is made up (#336, below); one that shows nothing is still refused.
      [{ name: "\u200B" }, 400, "That name shows as blank. Use at least one letter, number, symbol or emoji."],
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
      [user.name, user.has_password, user.google, user.apple, user.email, user.needs_consent, user.ai_needs_email],
      ["Pat", false, null, { email: "pat@privaterelay.example" }, null, false, false],
    );
    assert.equal((await ask("GET", "/api/me", { bearer: made.body.token })).body.user.name, "Pat");
    assert.deepEqual(
      db.prepare("SELECT provider, subject, user_id, email FROM identities").all().map((r) => ({ ...r })),
      [{ provider: "apple", subject: "fake-pat", user_id: user.id, email: "pat@privaterelay.example" }],
    );
    assert.equal(db.prepare("SELECT signup_tag FROM users").get().signup_tag, "reddit|spring|ad-a");
    assert.equal(db.prepare("SELECT version FROM health_consents WHERE user_id = ?").get(user.id).version, HEALTH_CONSENT.version);
    assert.equal(count("pending_signups"), 0);
    const twice = await signUp({});
    assert.deepEqual([twice.status, twice.body.error], [410, "That took too long. Sign in with Apple again."]);

    // The same Apple account signs in to the same account, answered as a password sign-in from the
    // app is. Signing in ends the session of the token the app presented, as a password sign-in does.
    const again = await appleSignIn("pat", { bearer: made.body.token });
    assert.equal(again.status, 200);
    assert.deepEqual(Object.keys(again.body).sort(), ["token", "user"]);
    assert.equal(again.body.user.id, user.id);
    assert.notEqual(again.body.token, made.body.token);
    assert.equal((await ask("GET", "/api/me", { bearer: made.body.token })).status, 401);
    assert.equal((await ask("GET", "/api/me", { bearer: again.body.token })).status, 200);
    assert.equal(count("users"), 1);

    // It has no password to guess.
    for (const password of ["", "password"]) assert.equal((await ask("POST", "/api/login", { body: { name: "Pat", password } })).status, 401);
    // Nothing secret reached the log.
    const secrets = [first.body.signup_token, made.body.token, again.body.token];
    assert.ok(!logged.some((line) => secrets.some((s) => line.includes(s))), logged.join("\n"));
  }));

// ---------- a name left empty (#336) ----------
//
// Apple gives the app a name only the first time a person signs in to it, so an Apple sign-up is not
// held up by an empty name field (App Review guideline 4.0): the server makes one up.

test("madeUpName: \"Member\", a space and random digits, within every rule a typed name meets", () => {
  const free = () => false;
  assert.equal(madeUpName(free, () => 4821), "Member 4821");
  for (let i = 0; i < 20; i++) {
    const made = madeUpName(free);
    assert.equal(accountName(made), made, "accountName takes it as it is");
    assert.match(made, /^Member \d{4}$/);
  }
  // The digits are asked of `random` in [1000, 10000), then more digits once twenty tries are taken.
  const asked = [];
  const taken = (name) => name.length < "Member 100000".length; // every four-digit name is taken
  const made = madeUpName(taken, (min, max) => (asked.push([min, max]), min));
  assert.equal(made, "Member 100000");
  assert.deepEqual(asked.slice(0, 2), [[1000, 10000], [1000, 10000]]);
  assert.equal(asked.length, 21);
  assert.deepEqual(asked[20], [100000, 1000000]);
  // Every try taken: a 503 that says what to do, and nothing made.
  assert.throws(() => madeUpName(() => true), { status: 503, message: "A name could not be made just now. Type a name, or try again." });
});

test("an Apple sign-up with the name left empty, null or out gets a made-up name, and is an account like any other", () =>
  site(async ({ db, ask, appleSignIn, count }) => {
    const made = [];
    for (const [who, given, name] of [["pat", "Pat", ""], ["kim", "Kim", "   "], ["lou", undefined, null], ["sam", "Sam", undefined]]) {
      const first = await appleSignIn(who, { name: given });
      const body = { signup_token: first.body.signup_token, familyCode: "pancakes", ...BOXES };
      if (name !== undefined) body.name = name;
      const res = await ask("POST", "/api/apple/signup", { body });
      assert.equal(res.status, 201, JSON.stringify([who, res.body]));
      made.push(res.body.user.name);
      // It signs in with Apple, and has the made-up name as its own.
      assert.equal((await ask("GET", "/api/me", { bearer: res.body.token })).body.user.name, res.body.user.name);
    }
    // Never the first name Apple gave: the field starts filled with it, so whoever left the name empty
    // cleared it. An older app still sends it at the sign-in and signs up; it is only not used.
    for (const name of made) assert.match(name, /^Member \d{4}$/);
    assert.equal(count("users"), 4);
    assert.equal(count("pending_signups"), 0);
    // Nothing of the Apple account's id or address is in a name.
    for (const name of made) assert.doesNotMatch(name, /fake|privaterelay|@/);
    // A made-up name counted nothing against the visitor: ten more sign-ups from it go through.
    for (let i = 0; i < 10; i++) {
      const first = await appleSignIn(`more${i}`, { name: "Pat" });
      const res = await ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name: "", familyCode: "pancakes", ...BOXES } });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    }
    assert.equal(new Set(db.prepare("SELECT name FROM users").all().map((r) => r.name.toLowerCase())).size, 14, "all different");
  }));

test("an Apple sign-up with an empty name still owes the boxes and the invite code; a typed name is held to every rule", () =>
  site(async ({ ask, appleSignIn, appleSignUp, count }) => {
    await appleSignUp("ann", "Ann");
    const first = await appleSignIn("pat", { name: "Pat" });
    const signUp = (more) => ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name: "", familyCode: "pancakes", ...BOXES, ...more } });
    assert.equal((await signUp({ adult: undefined })).status, 400);
    assert.equal((await signUp({ familyCode: "waffles" })).status, 403);
    assert.equal((await signUp({ name: 7 })).status, 400, "not text");
    assert.deepEqual([(await signUp({ name: "x".repeat(31) })).body.error], ["A name can be at most 30 characters."]);
    assert.deepEqual([(await signUp({ name: "ann" })).status, (await signUp({ name: "ann" })).body.error], [409, "That name is taken."]);
    assert.equal(count("users"), 1);
    assert.equal((await signUp({})).status, 201);
  }));

test("two Apple sign-ups at once that draw the same digits get two names", async () => {
  // Every sign-up draws 1234 first, then 5678, then 9012: without the check in the same synchronous
  // step as the insert, the second would fail on the database's unique name.
  let draws = [];
  const randomInt = () => (draws.length ? draws.shift() : 1234);
  await site(async ({ ask, appleSignIn, count }) => {
    const firsts = await Promise.all(["pat", "pam", "pia"].map((who) => appleSignIn(who, { name: "Pat" })));
    draws = [1234, 1234, 5678, 1234, 5678, 9012];
    const made = await Promise.all(firsts.map((first, i) =>
      ask("POST", "/api/apple/signup", { from: `10.7.1.${i}`, body: { signup_token: first.body.signup_token, name: "", familyCode: "pancakes", ...BOXES } })));
    assert.deepEqual(made.map((r) => r.status), [201, 201, 201], JSON.stringify(made.map((r) => r.body)));
    assert.deepEqual(made.map((r) => r.body.user.name).sort(), ["Member 1234", "Member 5678", "Member 9012"]);
    assert.equal(count("users"), 3);
  }, { randomInt: (...args) => randomInt(...args) });
});

test("a sign-up with Apple is closed, by invite code or open, as a password sign-up is; an Apple account may use the AI", async () => {
  await site(async ({ ask, appleSignIn, count }) => {
    const first = await appleSignIn("cy");
    const closed = await ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name: "Cy", ...BOXES } });
    assert.deepEqual([closed.status, closed.body.error], [403, "Sign-up is closed: the server has no invite code set."]);
    assert.equal(count("users"), 0);
  }, { familyCode: "" });

  await site(async ({ db, ask, appleSignUp }) => {
    const ola = await appleSignUp("ola", "Ola", { familyCode: undefined });
    assert.equal(db.prepare("SELECT open_signup FROM users WHERE id = ?").get(ola.id).open_signup, 1, "marked as made by open sign-up");
    // Held to "the AI needs a confirmed address or Google", which an Apple account meets (#51).
    assert.equal(ola.user.ai_needs_email, false);
    const lookup = await ask("POST", "/api/foods/lookup", { bearer: ola.token, body: { food: "oat milk" } });
    assert.equal(lookup.status, 200, JSON.stringify(lookup.body));
    // A password account made beside it is held, as before.
    const pw = await ask("POST", "/api/register", { body: { name: "Pip", password: "longenough", ...BOXES } });
    assert.equal(pw.body.user.ai_needs_email, true);
  }, { familyCode: "", openSignup: true });
});

test("an Apple sign-up is refused a taken name, a second account for one Apple account, a sign-up left too long, and full days", async () => {
  await site(async ({ db, ask, appleSignIn, count }) => {
    assert.equal((await ask("POST", "/api/register", { body: { name: "Ann", password: "longenough", familyCode: "pancakes", ...BOXES } })).status, 201);
    const one = await appleSignIn("ann");
    const two = await appleSignIn("ann");
    const finish = (signup_token, name) => ask("POST", "/api/apple/signup", { body: { signup_token, name, familyCode: "pancakes", ...BOXES } });
    const taken = await finish(one.body.signup_token, "ann");
    assert.deepEqual([taken.status, taken.body.error], [409, "That name is taken."]);
    assert.equal((await finish(one.body.signup_token, "Ann Apple")).status, 201, "and the sign-up is still there to finish");
    const linked = await finish(two.body.signup_token, "Ann Again");
    assert.deepEqual([linked.status, linked.body.error], [410, "That took too long. Sign in with Apple again."], "finishing one finished both");
    // One started after the first was finished signs in instead; one made before and kept (a row
    // put back by hand here) is refused before its name is looked at.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'apple', 'fake-ann', '', '', ?)")
      .run(sha("kept-token"), Math.floor(Date.now() / 1000) + 600);
    const kept = await finish("kept-token", "Ann Third");
    assert.deepEqual([kept.status, kept.body.error], [409, "That Apple account already has an account here. Sign in with Apple."]);
    assert.equal(count("users WHERE name LIKE 'Ann%'"), 2);

    // Left too long.
    const slow = await appleSignIn("slow");
    db.prepare("UPDATE pending_signups SET expires_at = 1 WHERE subject = 'fake-slow'").run();
    const late = await finish(slow.body.signup_token, "Slow");
    assert.deepEqual([late.status, late.body.error], [410, "That took too long. Sign in with Apple again."]);

    // A half-finished Google sign-up cannot be finished as Apple, nor an Apple one through the page's route.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', 'g-1', '', '', ?)")
      .run(sha("google-token"), Math.floor(Date.now() / 1000) + 600);
    assert.equal((await finish("google-token", "Gee")).status, 410);
    const apple = await appleSignIn("ivy");
    const page = await ask("POST", "/api/signup", { version: null, cookie: `__Host-signup=${apple.body.signup_token}`, body: { name: "Ivy", familyCode: "pancakes", ...BOXES } });
    assert.equal(page.status, 410);
    for (const junk of [undefined, "", 42, ["x"]]) assert.equal((await ask("POST", "/api/apple/signup", { body: { signup_token: junk, name: "J", familyCode: "pancakes", ...BOXES } })).status, 410);
  });

  await site(async ({ appleSignIn, ask }) => {
    const finish = async (who, name) => {
      const first = await appleSignIn(who);
      return ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES } });
    };
    assert.equal((await finish("ann", "Ann")).status, 201);
    const full = await finish("bea", "Bea");
    assert.deepEqual([full.status, full.body.error], [429, "Sign-ups are full for today. Try again tomorrow."]);
  }, { signupsPerDay: 1, signupsPerVisitor: 5 });

  await site(async ({ appleSignIn, ask }) => {
    const first = await appleSignIn("dee");
    assert.equal((await ask("POST", "/api/register", { body: { name: "Dee", password: "longenough", familyCode: "pancakes", ...BOXES } })).status, 201);
    const same = await ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name: "Dee Apple", familyCode: "pancakes", ...BOXES } });
    assert.deepEqual([same.status, same.body.error], [429, "This network has made as many accounts as it can today. Try again tomorrow."]);
  }, { signupsPerDay: 5, signupsPerVisitor: 1 });
});

test("a nonce signs in once, only as handed out, and only for its ten minutes", () =>
  site(async ({ ask, nonce, tick }) => {
    const signIn = (identity_token, n) => ask("POST", "/api/apple/signin", { body: { identity_token, nonce: n } });
    const failed = (res, why) => assert.deepEqual([res.status, res.body], [401, { error: "That Apple sign-in could not be checked. Sign in with Apple again.", apple_failed: true }], why);
    const n = await nonce();
    const token = fakeAppleToken("pat", n);
    assert.equal((await signIn(token, n)).status, 200);
    failed(await signIn(token, n), "the same token and nonce again");
    failed(await signIn(fakeAppleToken("pat", "made-up"), "made-up"), "a nonce not handed out");
    const a = await nonce();
    const b = await nonce();
    failed(await signIn(fakeAppleToken("pat", a), b), "a token made for another nonce");
    failed(await signIn(fakeAppleToken("pat", a), undefined), "no nonce");
    assert.equal((await signIn(fakeAppleToken("pat", a), a)).status, 200, "a refused try spends nothing");
    const old = await nonce();
    tick(NONCE_SECONDS * 1000);
    failed(await signIn(fakeAppleToken("pat", old), old), "run out");
  }));

test("tokens Apple would not vouch for are counted by the sign-in throttle; sign-ins that work are not", () =>
  site(async ({ ask, nonce, appleSignIn, tick }) => {
    const broken = async () => {
      const n = await nonce();
      return ask("POST", "/api/apple/signin", { body: { identity_token: fakeAppleToken("broken", n), nonce: n } });
    };
    for (let i = 0; i < 8; i++) assert.equal((await broken()).status, 401);
    // A made-up nonce, and a body with no token, count too.
    assert.equal((await ask("POST", "/api/apple/signin", { body: { identity_token: "x", nonce: "y" } })).status, 401);
    // More sign-ins that work than the ten failures that shut an address out.
    for (let i = 0; i < 12; i++) assert.equal((await appleSignIn(`ok${i}`)).status, 200);
    assert.equal((await ask("POST", "/api/apple/signin", { body: {} })).status, 401, "the tenth failure is still checked");
    // The address is shut out: of the nonce, of Apple, and of password sign-in, it is the one count.
    for (const [method, url, body] of [
      ["POST", "/api/apple/nonce"], ["POST", "/api/apple/signin", {}], ["POST", "/api/apple/signup", {}],
      ["POST", "/api/login", { name: "anyone", password: "anything" }],
    ]) {
      const res = await ask(method, url, { body });
      assert.deepEqual([res.status, res.body.error], [429, "Too many tries. Wait 15 minutes."], url);
    }
    assert.equal((await ask("POST", "/api/apple/nonce", { from: "10.7.0.2" })).status, 200, "another address is not");
    tick(15 * MINUTE + 1000);
    assert.equal((await appleSignIn("later")).status, 200, "fifteen minutes on, the address may try again");
  }));

test("Apple's own trouble is not counted against the visitor, and is told as such", async () => {
  let time = Date.now();
  let mode = "down";
  const keys = async () => (mode === "down" ? new Response("busy", { status: 503 }) : Response.json({ keys: [jwk(publicKey, "key-1")] }));
  const real = makeApple({ clientId: CLIENT_ID, fetch: keys, now: () => time });
  await site(async ({ ask, nonce }) => {
    const signIn = async (claims = {}) => {
      const n = await nonce();
      const token = identityToken({ nonce: nonceClaim(n), ...claims }, { at: time });
      return ask("POST", "/api/apple/signin", { body: { identity_token: token, nonce: n } });
    };
    // More than the ten failures that shut an address out, a minute apart, each asking Apple again.
    for (let i = 0; i < 15; i++) {
      const res = await signIn();
      assert.deepEqual([res.status, res.body.error], [503, "Apple could not be reached just now. Try again in a minute."]);
      time += 61 * 1000;
    }
    mode = "ok";
    const ok = await signIn();
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.needs_signup, true);
    // A token for another app is counted, as a made-up one is.
    for (let i = 0; i < 10; i++) assert.equal((await signIn({ aud: "com.example.other" })).status, 401);
    assert.equal((await ask("POST", "/api/apple/nonce")).status, 429);
  }, { apple: real, now: () => time });
});

test("the Apple routes take a JSON body of at most 16 kb, refused before anything is counted", () =>
  site(async ({ ask, appleSignIn }) => {
    for (let i = 0; i < 12; i++) {
      for (const url of ["/api/apple/signin", "/api/apple/signup"]) {
        for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
          const res = await ask("POST", url, { body: "identity_token=x&nonce=y", type });
          assert.equal(res.status, 415, `${url} ${type}`);
        }
      }
    }
    const big = await ask("POST", "/api/apple/signin", { body: { identity_token: "x".repeat(17 * 1024), nonce: "y" } });
    assert.equal(big.status, 413);
    assert.equal((await appleSignIn("pat")).status, 200, "none of them counted");
  }));

test("one person's Apple account never reaches another person's data", () =>
  site(async ({ ask, appleSignUp }) => {
    const pat = await appleSignUp("pat", "Pat");
    const saved = await ask("POST", "/api/meals", { bearer: pat.token, body: LUNCH });
    assert.equal(saved.status, 201);
    const sam = await appleSignUp("sam", "Sam");
    assert.equal((await ask("GET", "/api/me", { bearer: sam.token })).body.user.name, "Sam");
    assert.deepEqual((await ask("GET", "/api/days/2026-12-08", { bearer: sam.token })).body.meals, []);
    assert.equal((await ask("PUT", `/api/meals/${saved.body.id}`, { bearer: sam.token, body: LUNCH })).status, 404);
    assert.equal((await ask("DELETE", `/api/meals/${saved.body.id}`, { bearer: sam.token })).status, 404);
    assert.equal((await ask("GET", "/api/days/2026-12-08", { bearer: pat.token })).body.meals.length, 1);
  }));

test("an account with only Apple is deleted from the app by signing in with that Apple account again, and everything in it goes", () =>
  site(async ({ db, ask, nonce, appleSignIn, appleSignUp, count, logged }) => {
    const pat = await appleSignUp("pat", "Pat");
    assert.equal((await ask("POST", "/api/meals", { bearer: pat.token, body: LUNCH })).status, 201);
    // A half-finished sign-up for the same Apple account, which has no user id to cascade from.
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('t', 'apple', 'fake-pat', '', 'Pat', ?)")
      .run(Math.floor(Date.now() / 1000) + 600);
    const kept = () => [count("users WHERE id = ?", pat.id), count("identities WHERE user_id = ?", pat.id), count("meals WHERE user_id = ?", pat.id)];

    // The password route turns it away, and says how.
    const pw = await ask("DELETE", "/api/me", { bearer: pat.token, body: { password: "anything" } });
    assert.deepEqual([pw.status, pw.body.error], [409, "This account has no password. Confirm with Apple instead."]);

    const delNonce = async (bearer) => {
      const res = await ask("POST", "/api/me/delete/apple/nonce", { bearer });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.expires_in, 600);
      return res.body.nonce;
    };
    const del = (bearer, who, n) => ask("POST", "/api/me/delete/apple", { bearer, body: { identity_token: fakeAppleToken(who, n), nonce: n } });
    assert.equal((await ask("POST", "/api/me/delete/apple/nonce")).status, 401, "signed out, no nonce");
    // A browser signed in to the account (a session row made here: the website has no Apple sign-in).
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha("pat-browser"), pat.id);
    for (const url of ["/api/me/delete/apple/nonce", "/api/me/delete/apple"]) {
      const res = await ask("POST", url, { version: null, cookie: "__Host-sid=pat-browser", body: {} });
      assert.deepEqual([res.status, res.body.error], [403, "Sign in with Apple is only in the iPhone app."], url);
    }

    // A sign-in nonce does not delete, nor a deletion nonce sign in.
    assert.equal((await del(pat.token, "pat", await nonce())).status, 401);
    const forDelete = await delNonce(pat.token);
    assert.equal((await ask("POST", "/api/apple/signin", { body: { identity_token: fakeAppleToken("pat", forDelete), nonce: forDelete } })).status, 401);
    // Another Apple account that signs in fine does not delete it.
    const other = await del(pat.token, "sam", await delNonce(pat.token));
    assert.deepEqual([other.status, other.body], [403, { error: "That is not the Apple account linked to this one. Nothing was deleted.", wrong_account: true }]);
    // A nonce asked for by another session of the same account does not delete from this one.
    const elsewhere = (await appleSignIn("pat")).body.token;
    assert.equal((await del(pat.token, "pat", await delNonce(elsewhere))).status, 401);
    // An admin cannot delete their own account here.
    setAdmins(db, [pat.id]);
    const admin = await del(pat.token, "pat", await delNonce(pat.token));
    assert.deepEqual([admin.status, admin.body.error], [409, "An admin account cannot be deleted here. The host has to take it off ADMIN_USER_IDS first."]);
    setAdmins(db, []);
    assert.deepEqual(kept(), [1, 1, 1], "Pat, the Apple link and the meal are all still there");

    const gone = await del(pat.token, "pat", await delNonce(pat.token));
    assert.deepEqual([gone.status, gone.body], [200, BY_HAND]);
    assert.deepEqual(gone.set, []);
    assert.equal(gone.csd, null, "an app has no browser cache to clear");
    assert.deepEqual(kept(), [0, 0, 0]);
    assert.equal(count("sessions WHERE user_id = ?", pat.id), 0);
    assert.equal(count("pending_signups WHERE subject = 'fake-pat'"), 0);
    for (const token of [pat.token, elsewhere]) assert.equal((await ask("GET", "/api/me", { bearer: token })).status, 401);
    assert.ok(logged.some((line) => new RegExp(`^Account deleted: id ${pat.id} at \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$`).test(line)), logged.join("\n"));
    // The Apple account is a stranger's again: it owes a sign-up, and gets a new id.
    const again = await appleSignIn("pat");
    assert.equal(again.body.needs_signup, true);
  }));

test("a password account deletes with its password; the Apple route says so", () =>
  site(async ({ ask }) => {
    const made = await ask("POST", "/api/register", { body: { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES } });
    const n = (await ask("POST", "/api/me/delete/apple/nonce", { bearer: made.body.token })).body.nonce;
    const res = await ask("POST", "/api/me/delete/apple", { bearer: made.body.token, body: { identity_token: fakeAppleToken("pam", n), nonce: n } });
    assert.deepEqual([res.status, res.body.error], [409, "This account has a password. Confirm with your password instead."]);
    assert.equal((await ask("GET", "/api/me", { bearer: made.body.token })).status, 200);
  }));

test("an account asked for the consent in force reads it, agrees and deletes itself from the app, as on the page (#335)", () =>
  site(async ({ db, ask, count }) => {
    // Newest consent to an earlier wording, as every account's is once HEALTH_CONSENT's version is raised.
    // Pat and Sam sign in only with Apple, which the website cannot do: the app is their only way to agree.
    const make = async (name, apple) => {
      const pass = apple ? "" : await hashPassword("longenough");
      const id = Number(db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(name, pass).lastInsertRowid);
      if (apple) db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', ?, ?, ?)").run(`fake-${apple}`, id, `${apple}@privaterelay.example`);
      db.prepare("INSERT INTO health_consents (user_id, version, agreed_at) VALUES (?, '2026-01-01', '2026-01-01 09:00:00')").run(id);
      db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha(`${name}-token`), id);
      return { id, token: `${name}-token` };
    };
    const pat = await make("Pat", "pat");
    const sam = await make("Sam", "sam");
    const pam = await make("Pam", null);
    for (const who of [pat, sam, pam]) assert.equal((await ask("GET", "/api/me", { bearer: who.token })).body.user.needs_consent, true);

    // The words and their version, asked as the app asks once signed in: with its token.
    const config = await ask("GET", "/api/config", { bearer: pat.token });
    assert.equal(config.status, 200);
    assert.deepEqual(config.body.consent, HEALTH_CONSENT);

    // Agreed from the app: kept beside the earlier one, and asked no more.
    const agreed = await ask("POST", "/api/me/consent", { bearer: pat.token, body: BOXES });
    assert.equal(agreed.status, 200, JSON.stringify(agreed.body));
    assert.deepEqual(agreed.set, []);
    assert.equal(agreed.body.user.needs_consent, false);
    assert.deepEqual(
      db.prepare("SELECT version FROM health_consents WHERE user_id = ? ORDER BY id").all(pat.id).map((r) => r.version),
      ["2026-01-01", HEALTH_CONSENT.version],
    );
    // The earlier wording's version is refused, as on the page.
    assert.equal((await ask("POST", "/api/me/consent", { bearer: sam.token, body: { ...BOXES, consent_version: "2026-01-01" } })).status, 409);

    // Not agreeing, each deletes the account from the app instead: Sam with Apple, Pam with the password.
    const n = (await ask("POST", "/api/me/delete/apple/nonce", { bearer: sam.token })).body.nonce;
    const samGone = await ask("POST", "/api/me/delete/apple", { bearer: sam.token, body: { identity_token: fakeAppleToken("sam", n), nonce: n } });
    assert.deepEqual([samGone.status, samGone.body], [200, BY_HAND]);
    const pamGone = await ask("DELETE", "/api/me", { bearer: pam.token, body: { password: "longenough" } });
    assert.deepEqual([pamGone.status, pamGone.body], [200, { ok: true }]);
    assert.equal(count("users WHERE id IN (?, ?)", sam.id, pam.id), 0);
  }));

test("the data download names the linked Apple account as it names Google's, without Apple's id for it", () =>
  site(async ({ ask, appleSignUp }) => {
    const pat = await appleSignUp("pat", "Pat");
    const res = await ask("GET", "/api/export", { bearer: pat.token });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.sign_ins.map(({ provider, email }) => ({ provider, email })), [{ provider: "apple", email: "pat@privaterelay.example" }]);
    assert.match(res.body.sign_ins[0].created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    assert.ok(!res.text.includes("fake-pat"), "Apple's id for the person is left out");
  }));

test("an account has at most one Apple account and an Apple account opens one account; Google unlinks while Apple remains", () =>
  site(async ({ db, ask }) => {
    const make = (name) => db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, '')").run(name).lastInsertRowid;
    const link = (provider, subject, id) =>
      db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)").run(provider, subject, id, `${subject}@example.com`);
    const signedIn = (id, token) => db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha(token), id);
    const both = make("Both");
    link("google", "g-both", both);
    link("apple", "a-both", both);
    assert.throws(() => link("apple", "a-second", both), /UNIQUE/, "a second Apple account for one account");
    assert.throws(() => link("apple", "a-both", make("Other")), /UNIQUE/, "one Apple account for a second account");
    signedIn(both, "both-token");
    const me = (await ask("GET", "/api/me", { bearer: "both-token" })).body.user;
    assert.deepEqual([me.google, me.apple, me.has_password], [{ email: "g-both@example.com" }, { email: "a-both@example.com" }, false]);
    // Apple is still a way in, so Google can go.
    const unlinked = await ask("DELETE", "/api/me/google", { bearer: "both-token" });
    assert.equal(unlinked.status, 200);
    assert.deepEqual([unlinked.body.user.google, unlinked.body.user.apple], [null, { email: "a-both@example.com" }]);
    // With Google the only way in, it cannot.
    const onlyGoogle = make("Gil");
    link("google", "g-gil", onlyGoogle);
    signedIn(onlyGoogle, "gil-token");
    const refused = await ask("DELETE", "/api/me/google", { bearer: "gil-token" });
    assert.deepEqual([refused.status, refused.body.error], [409, "Google is the only way into this account, so it cannot be unlinked."]);
    // An account with only Apple cannot hold an email address, and is told why in Apple's name.
    const ape = make("Ape");
    link("apple", "a-ape", ape);
    signedIn(ape, "ape-token");
    const email = await ask("PUT", "/api/me/email", { bearer: "ape-token", body: { email: "ape@example.com", password: "x" } });
    assert.deepEqual(
      [email.status, email.body.error],
      [409, "Only an account with a password can have an email address, which is for resetting the password. This one signs in with Apple."],
    );
  }));

test("a full database still signs in with Apple and deletes with it, keeps a half-finished sign-up, and makes no account", async () => {
  const db = openDb(":memory:");
  let pat;
  await site(async ({ appleSignUp }) => {
    pat = await appleSignUp("pat", "Pat");
  }, { db });
  await site(async ({ ask, appleSignIn, count }) => {
    const known = await appleSignIn("pat");
    assert.equal(known.status, 200);
    assert.equal(known.body.user.id, pat.id);
    const unknown = await appleSignIn("new");
    assert.equal(unknown.body.needs_signup, true, "a half-finished sign-up is let through: it is swept after 15 minutes");
    const made = await ask("POST", "/api/apple/signup", { body: { signup_token: unknown.body.signup_token, name: "New", familyCode: "pancakes", ...BOXES } });
    assert.deepEqual([made.status, made.body.error], [507, NO_ACCOUNTS]);
    assert.equal(count("users"), 1);
    const n = (await ask("POST", "/api/me/delete/apple/nonce", { bearer: known.body.token })).body.nonce;
    const gone = await ask("POST", "/api/me/delete/apple", { bearer: known.body.token, body: { identity_token: fakeAppleToken("pat", n), nonce: n } });
    assert.equal(gone.status, 200);
    assert.equal(count("users"), 0);
  }, { db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
});

// ---------- the website's Settings, for an account with Apple ----------
//
// The page has no Apple button (#51 builds it in the app first), but an account with Apple seen on
// the website must show it and not offer what cannot work. The two cards are cut out of
// public/app.js and run with stand-ins, as test/open-signup-page.test.js does.

const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return page.slice(start, end);
}
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k !== false && k != null) });
const words = (node) => (typeof node === "string" ? node : node && typeof node === "object" ? node.kids.map(words).join(" ") : "");
function cards(user, config = { google: true }) {
  const state = { user, config, notice: null, deleting: { password: "", error: "" } };
  const make = new Function(
    "state", "h", "api", "run", "render", "googleButton", "forgetAccountData", "AUTH_WORDS",
    `${cut("function signInCard() {", "\n}\n")}\n}\n${cut("function deleteAccountCard() {", "\n}\n")}\n}\nreturn { signInCard, deleteAccountCard };`,
  );
  return make(state, el, async () => ({}), () => {}, () => {}, (tag, text, attrs) => el(tag, attrs, text), () => {}, {});
}
const forms = (tree) => {
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.tag === "form") found.push(n.attrs.action ?? "(the page's own)");
    n.kids.forEach(walk);
  };
  walk(tree);
  return found;
};

test("deleting with the password on the website says how to take the app off an Apple Account when Apple was not told", async () => {
  for (const [answer, goodbye] of [[BY_HAND, "by hand"], [{ ok: true }, "gone"]]) {
    const state = { user: { role: "user", name: "Pat", has_password: true }, config: {}, notice: null, deleting: { password: "longenough", error: "" } };
    let done;
    const make = new Function(
      "state", "h", "api", "run", "render", "googleButton", "forgetAccountData", "AUTH_WORDS",
      `${cut("function deleteAccountCard() {", "\n}\n")}\n}\nreturn deleteAccountCard;`,
    );
    const card = make(state, el, async () => answer, (_, work) => (done = work()), () => {}, null, () => {}, { deleted: "gone", deletedapple: "by hand" })();
    card.attrs.onsubmit({ preventDefault() {} });
    await done;
    assert.equal(state.goodbye, goodbye);
  }
});

test("the website's Settings show a linked Apple account, and offer nothing that needs Apple on the website", () => {
  const base = { role: "user", has_password: false, google: null, apple: null, name: "Pat" };
  const apple = { email: "pat@privaterelay.appleid.com" };
  const google = { email: "pat@example.com" };

  const onlyApple = cards({ ...base, apple });
  const signIn = onlyApple.signInCard();
  assert.match(words(signIn), /With Apple only, in the iPhone app\. This account has no password\./);
  assert.match(words(signIn), /Apple account linked: pat@privaterelay\.appleid\.com/);
  assert.deepEqual(forms(signIn), ["/auth/google/link"], "Google can still be linked");
  const del = onlyApple.deleteAccountCard();
  assert.match(words(del), /deleted in the iPhone app, where you confirm with Apple/);
  assert.deepEqual(forms(del), [], "no Google form, no password form");

  // With Apple sign-in off the server says Google cannot go, and the page offers no button (#337).
  const appleOff = cards({ ...base, apple, google, can_unlink_google: false }).signInCard();
  assert.doesNotMatch(words(appleOff), /Unlink|signs in only with Apple/);

  const appleAndGoogle = cards({ ...base, apple, google, can_unlink_google: true });
  const card = appleAndGoogle.signInCard();
  assert.match(words(card), /With Google, or with Apple in the iPhone app\./);
  assert.match(words(card), /Unlink/, "Google can be unlinked while Apple remains");
  assert.match(words(card), /signs in only with Apple, in the iPhone app/);
  assert.deepEqual(forms(appleAndGoogle.deleteAccountCard()), ["/auth/google/delete"]);

  const onlyGoogle = cards({ ...base, google });
  assert.match(words(onlyGoogle.signInCard()), /With Google only\. This account has no password\./);
  assert.doesNotMatch(words(onlyGoogle.signInCard()), /Unlink|Apple/);
  assert.deepEqual(forms(onlyGoogle.deleteAccountCard()), ["/auth/google/delete"]);

  const password = cards({ ...base, has_password: true, apple }, { google: false });
  assert.match(words(password.signInCard()), /With your name and password\./);
  assert.deepEqual(forms(password.deleteAccountCard()), ["(the page's own)"]);
  assert.equal(cards({ ...base, has_password: true }, { google: false }).signInCard(), null, "nothing to show");
});

// ---------- telling Apple that an account was deleted (kindyj/snapandlog#93) ----------

const signin = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const P8 = signin.privateKey.export({ type: "pkcs8", format: "pem" });
const KEY_ID = "ABC123DEFG";
const TEAM_ID = "DEF123GHIJ";

/**
 * makeAppleTokens with Apple's two addresses answered here: a code `code:<subject>:<n>` becomes the
 * refresh token `refresh:<subject>:<n>`, once. `asked` lists every request, and each one's client
 * secret is checked as Apple's "Creating a client secret" page describes it. `mode` makes Apple fail
 * at "token", at "revoke" or at both ("all"), in the way `how` names.
 */
function appleTokensWith({ timeoutMs } = {}) {
  const env = { asked: [], mode: "", how: "down", used: new Set() };
  const fail = (signal) => {
    if (env.how === "unreachable") throw new TypeError("fetch failed");
    if (env.how === "hangs") {
      // AbortSignal.timeout's timer does not keep Node alive on its own; a real request's socket would.
      const alive = setInterval(() => {}, 1000);
      return new Promise((_, reject) => signal.addEventListener("abort", () => (clearInterval(alive), reject(signal.reason))));
    }
    if (env.how === "refuses") return Response.json({ error: "invalid_client" }, { status: 400 });
    return new Response("<html>busy</html>", { status: 503 });
  };
  const fetchStub = async (url, { method, body, signal }) => {
    assert.equal(method, "POST");
    assert.ok(body instanceof URLSearchParams, "sent as application/x-www-form-urlencoded");
    const { client_id, client_secret, ...fields } = Object.fromEntries(body);
    assert.equal(client_id, CLIENT_ID);
    const [head, claims, signature] = client_secret.split(".");
    const read = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    assert.deepEqual(read(head), { alg: "ES256", kid: KEY_ID });
    const { iat, exp, ...who } = read(claims);
    assert.deepEqual(who, { iss: TEAM_ID, aud: "https://appleid.apple.com", sub: CLIENT_ID });
    assert.ok(exp > iat && exp - iat <= 15777000, "lasts no longer than Apple allows");
    assert.ok(crypto.verify("sha256", Buffer.from(`${head}.${claims}`), { key: signin.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
    if (url === "https://appleid.apple.com/auth/token") {
      env.asked.push(["token", fields]);
      if (env.mode === "token" || env.mode === "all") return fail(signal);
      const m = /^code:(.+):(\w+)$/.exec(fields.code);
      if (!m || env.used.has(fields.code)) return Response.json({ error: "invalid_grant", error_description: `no ${fields.code}` }, { status: 400 });
      env.used.add(fields.code);
      const id_token = `${b64({ alg: "RS256" })}.${b64({ sub: m[1] })}.x`;
      return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: `refresh:${m[1]}:${m[2]}`, id_token });
    }
    assert.equal(url, "https://appleid.apple.com/auth/revoke");
    env.asked.push(["revoke", fields]);
    if (env.mode === "revoke" || env.mode === "all") return fail(signal);
    return new Response(null, { status: 200 });
  };
  env.tokens = makeAppleTokens({ clientId: CLIENT_ID, teamId: TEAM_ID, keyId: KEY_ID, privateKey: signin.privateKey, fetch: fetchStub, timeoutMs });
  env.revoked = () => env.asked.filter(([what]) => what === "revoke").map(([, fields]) => fields);
  return env;
}
/** Waits for a line of the log, which says how telling Apple ended: the deletion's answer does not wait for it. */
async function said(logged, pattern) {
  for (let i = 0; i < 500; i++) {
    if (logged.some((line) => pattern.test(line))) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`never logged ${pattern}:\n${logged.join("\n")}`);
}
/** The Apple account `who` signs in (or, with `bearer`, deletes the account it is signed in to), sending `code` if given. */
async function withCode({ ask }, who, code, { bearer } = {}) {
  const asked = await ask("POST", bearer ? "/api/me/delete/apple/nonce" : "/api/apple/nonce", { bearer });
  const { nonce } = asked.body;
  return ask("POST", bearer ? "/api/me/delete/apple" : "/api/apple/signin", {
    bearer, body: { identity_token: fakeAppleToken(who, nonce), nonce, ...(code === undefined ? {} : { authorization_code: code }) },
  });
}
async function signUpWithCode(env, who, name, code) {
  const first = await withCode(env, who, code);
  assert.equal(first.body?.needs_signup, true, JSON.stringify(first.body));
  assert.ok(!first.text.includes("refresh:"), "the app is never given the refresh token");
  const made = await env.ask("POST", "/api/apple/signup", { body: { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return { id: made.body.user.id, token: made.body.token };
}
const keptToken = (db, id) => db.prepare("SELECT refresh_token FROM identities WHERE user_id = ? AND provider = 'apple'").get(id)?.refresh_token;

test("a code becomes a refresh token and a token is revoked, as Apple's pages say; a failure names no code, token or secret", async () => {
  const a = appleTokensWith({ timeoutMs: 50 });
  assert.equal(await a.tokens.exchange("code:pat:1", "pat"), "refresh:pat:1");
  await a.tokens.revoke("refresh:pat:1");
  assert.deepEqual(a.asked, [
    ["token", { grant_type: "authorization_code", code: "code:pat:1" }],
    ["revoke", { token: "refresh:pat:1", token_type_hint: "refresh_token" }],
  ]);
  const fails = (run, why, outage = false) => assert.rejects(run, (err) => {
    assert.ok(err instanceof AppleError, err.message);
    assert.match(err.message, why);
    assert.doesNotMatch(err.message, /code:|refresh:|eyJ/);
    assert.equal(err.outage, outage);
    return true;
  });
  await fails(a.tokens.exchange("code:pat:1", "pat"), /answered 400 invalid_grant\.$/); // used already
  await fails(a.tokens.exchange("code:sam:1", "pat"), /another Apple account's/);
  const before = a.asked.length;
  for (const junk of ["", null, undefined, 42, {}, "x".repeat(3000)]) await fails(a.tokens.exchange(junk, "pat"), /no authorization code/);
  assert.equal(a.asked.length, before, "nothing that cannot be a code is sent to Apple");
  a.mode = "all";
  for (const [how, why, outage] of [["down", /answered 503\.$/, true], ["unreachable", /could not be reached: TypeError/, true], ["hangs", /could not be reached: TimeoutError/, true], ["refuses", /answered 400 invalid_client\.$/, false]]) {
    a.how = how;
    await fails(a.tokens.exchange("code:pat:2", "pat"), why, outage);
    await fails(a.tokens.revoke("refresh:pat:1"), why, outage);
  }
  for (const answer of ["not json", "null", "{}", JSON.stringify({ refresh_token: "" }), JSON.stringify({ refresh_token: "refresh:pat:1" }), JSON.stringify({ refresh_token: "refresh:pat:1", id_token: "x.y.z" })]) {
    const odd = makeAppleTokens({ clientId: CLIENT_ID, teamId: TEAM_ID, keyId: KEY_ID, privateKey: signin.privateKey, fetch: async () => new Response(answer) });
    await assert.rejects(odd.exchange("code:pat:1", "pat"), AppleError, answer);
  }
});

/** Collects garbage now, as Node may at any moment while a request waits. */
const collectGarbage = (() => {
  v8.setFlagsFromString("--expose-gc");
  return vm.runInNewContext("gc");
})();

/**
 * An Apple on this machine that stops in the middle: `how` is "silent" (no answer at all), "stalls" (the
 * headers and the start of the body, then nothing) or "drips" (a byte now and then, for ever). `fetch` is
 * the real one, sent here instead. `closed` resolves once the caller has let go of the connection.
 */
async function stuckApple(t, how) {
  let closed;
  const env = { closed: new Promise((resolve) => (closed = resolve)) };
  const server = http.createServer((req, res) => {
    res.once("close", closed);
    if (how === "silent") return;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write("{");
    if (how === "drips") {
      const drip = setInterval(() => res.write(" "), 20);
      res.once("close", () => clearInterval(drip));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  env.fetch = (url, init) => fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, init);
  return env;
}

const LIMIT = 400;
const ASKS = [
  ["Apple's token calls", /could not be reached: TimeoutError$/, (fetch) =>
    makeAppleTokens({ clientId: CLIENT_ID, teamId: TEAM_ID, keyId: KEY_ID, privateKey: signin.privateKey, fetch, timeoutMs: LIMIT }).revoke("refresh:pat:1")],
  ["Apple's key list", /keys could not be read: TimeoutError$/, (fetch) =>
    makeApple({ clientId: CLIENT_ID, fetch, timeoutMs: LIMIT }).verifyIdentityToken(identityToken(), nonceClaim(RAW))],
];
for (const [what, why, ask] of ASKS) {
  for (const [how, does] of [["silent", "never answers"], ["stalls", "sends its headers and then stalls"], ["drips", "sends its headers and then drips"]]) {
    test(`${what} end at their limit when Apple ${does}, whatever is garbage collected meanwhile`, async (t) => {
      const apple = await stuckApple(t, how);
      const collecting = setInterval(collectGarbage, 50);
      let giveUp;
      try {
        const ended = ask(apple.fetch).then(() => assert.fail("it cannot succeed"), (err) => err);
        const err = await Promise.race([ended, new Promise((resolve) => (giveUp = setTimeout(resolve, LIMIT * 10, null)))]);
        assert.ok(err, "still waiting at ten times the limit");
        assert.ok(err instanceof AppleError && err.outage, String(err));
        assert.match(err.message, why);
        await apple.closed; // the connection is let go of too, not left open behind the error
      } finally {
        clearInterval(collecting);
        clearTimeout(giveUp);
      }
    });
  }
}

test("telling Apple is on only with the team, the key's id and the key; what is wrong is said without any value", () => {
  const apple = {};
  const all = { APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_SIGNIN_KEY_ID: KEY_ID, APPLE_SIGNIN_KEY: P8.replace(/-----.*?-----|\s/g, "") };
  const on = appleTokensFromEnv(all, { apple, fake: false });
  assert.deepEqual([typeof on.appleTokens.exchange, typeof on.appleTokens.revoke, on.off], ["function", "function", ""]);
  // The file as Apple gives it reads the same as the one line the script saves.
  for (const text of [P8, all.APPLE_SIGNIN_KEY, P8.replaceAll("\n", "\r\n")]) {
    assert.ok(appleSigninKey(text).equals(signin.privateKey));
  }
  const off = (env, given = { apple, fake: false }) => {
    const answer = appleTokensFromEnv(env, given);
    assert.equal(answer.appleTokens, null);
    return answer.off;
  };
  assert.equal(off(all, { apple: null, fake: false }), "Sign in with Apple is off");
  assert.equal(off(all, { apple: fakeApple, fake: true }), "FAKE_APPLE=1 has no Apple to tell");
  assert.equal(off({ APPLE_CLIENT_ID: CLIENT_ID }), "APPLE_TEAM_ID, APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_KEY not set");
  assert.equal(off({ ...all, APPLE_SIGNIN_KEY: " " }), "APPLE_SIGNIN_KEY not set");
  assert.equal(off({ ...all, APPLE_TEAM_ID: "abc" }), "APPLE_TEAM_ID is not 10 capital letters and digits");
  assert.equal(off({ ...all, APPLE_SIGNIN_KEY_ID: "ABC123DEFGH" }), "APPLE_SIGNIN_KEY_ID is not 10 capital letters and digits");
  const rsa = privateKey.export({ type: "pkcs8", format: "pem" });
  const p384 = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({ type: "pkcs8", format: "pem" });
  for (const bad of ["hunter2", rsa, p384, signin.publicKey.export({ type: "spki", format: "pem" })]) {
    assert.equal(off({ ...all, APPLE_SIGNIN_KEY: bad }), "APPLE_SIGNIN_KEY is not the private key of a .p8 file");
  }
});

test("an account deleted with Apple has its token revoked: the deletion's own sign-in's, else the one kept, which the newest sign-in replaces", async () => {
  const a = appleTokensWith();
  await site(async (env) => {
    const { db, ask, logged, count } = env;
    // Kept from the sign-up; a later sign-in's takes its place, and one without a code leaves it.
    const pat = await signUpWithCode(env, "pat", "Pat", "code:fake-pat:1");
    assert.equal(keptToken(db, pat.id), "refresh:fake-pat:1");
    assert.equal(count("pending_signups"), 0);
    assert.equal((await withCode(env, "pat", "code:fake-pat:2")).status, 200);
    assert.equal(keptToken(db, pat.id), "refresh:fake-pat:2");
    assert.equal((await withCode(env, "pat")).status, 200);
    assert.equal(keptToken(db, pat.id), "refresh:fake-pat:2");
    // Never in the data download.
    const file = await ask("GET", "/api/export", { bearer: pat.token });
    assert.equal(file.status, 200);
    assert.ok(!file.text.includes("refresh"), "the download holds no refresh token");
    // Another Apple account's sign-in deletes nothing, and Apple is told nothing.
    assert.equal((await withCode(env, "sam", "code:fake-sam:1", { bearer: pat.token })).status, 403);
    assert.deepEqual(a.revoked(), []);

    assert.deepEqual((await withCode(env, "pat", "code:fake-pat:3", { bearer: pat.token })).body, { ok: true });
    await said(logged, new RegExp(`^Apple was told that account id ${pat.id} was deleted\\.$`));
    assert.deepEqual(a.revoked(), [{ token: "refresh:fake-pat:3", token_type_hint: "refresh_token" }]);
    assert.equal(count("identities"), 0);

    // An app that sends no code at the deletion, or one Apple will not take: the token kept.
    for (const [who, code] of [["kim", undefined], ["lee", "made-up"]]) {
      const { id, token } = await signUpWithCode(env, who, who, `code:fake-${who}:1`);
      assert.deepEqual((await withCode(env, who, code, { bearer: token })).body, { ok: true });
      await said(logged, new RegExp(`^Apple was told that account id ${id} was deleted\\.$`));
      assert.equal(a.revoked().at(-1).token, `refresh:fake-${who}:1`);
    }
    // The account's password confirms it as well as Apple does: the token kept is revoked.
    const joe = await signUpWithCode(env, "joe", "Joe", "code:fake-joe:1");
    db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(await hashPassword("correct horse"), joe.id);
    assert.deepEqual((await ask("DELETE", "/api/me", { bearer: joe.token, body: { password: "correct horse" } })).body, { ok: true });
    await said(logged, new RegExp(`^Apple was told that account id ${joe.id} was deleted\\.$`));
    assert.equal(a.revoked().at(-1).token, "refresh:fake-joe:1");
    assert.doesNotMatch(logged.join("\n"), /refresh:|code:/, "no code or token is logged");
  }, { appleTokens: a.tokens });
});

test("an account is deleted whatever Apple does, and the deletion does not wait for it", async () => {
  for (const how of ["down", "unreachable", "hangs", "refuses"]) {
    const a = appleTokensWith({ timeoutMs: 1500 });
    await site(async (env) => {
      const { count, logged } = env;
      const pat = await signUpWithCode(env, "pat", "Pat", "code:fake-pat:1");
      a.mode = "all";
      a.how = how;
      const gone = await withCode(env, "pat", "code:fake-pat:2", { bearer: pat.token });
      assert.deepEqual([gone.status, gone.body], [200, { ok: true }], how);
      assert.equal(count("users WHERE id = ?", pat.id), 0, how);
      const failure = new RegExp(`^Apple was not told that account id ${pat.id} was deleted: Apple `);
      if (how === "hangs") assert.ok(!logged.some((line) => failure.test(line)), "answered while Apple was still being asked");
      await said(logged, failure);
      assert.deepEqual(a.revoked().map(({ token }) => token), ["refresh:fake-pat:1"], how);
      assert.doesNotMatch(logged.join("\n"), /refresh:|code:/, how);
    }, { appleTokens: a.tokens });
  }
});

test("a sign-in works when Apple gives no refresh token, and when the app is an older one that sends no code", async () => {
  const a = appleTokensWith({ timeoutMs: 50 });
  await site(async (env) => {
    const { db, logged } = env;
    a.mode = "token";
    for (const how of ["down", "unreachable", "hangs", "refuses"]) {
      a.how = how;
      const { id } = await signUpWithCode(env, `new-${how}`, how, `code:fake-new-${how}:1`);
      assert.equal(keptToken(db, id), null, how);
      const again = await withCode(env, `new-${how}`, `code:fake-new-${how}:2`);
      assert.equal(typeof again.body.token, "string", how);
    }
    a.mode = "";
    // Somebody else's code is not kept.
    const { id: maxId } = await signUpWithCode(env, "max", "Max", "code:fake-sam:1");
    assert.equal(keptToken(db, maxId), null);

    // An older app: no code is sent, and Apple is asked nothing at the sign-up.
    const before = a.asked.length;
    const old = await signUpWithCode(env, "old", "Old", undefined);
    for (const junk of [null, 42, "", { code: "x" }]) assert.equal((await withCode(env, "old", junk)).status, 200);
    assert.equal(a.asked.length, before);
    // Its deletion cannot be told to Apple, which the log says, and the answer has the person told.
    assert.deepEqual((await withCode(env, "old", undefined, { bearer: old.token })).body, BY_HAND);
    await said(logged, new RegExp(`^Apple was not told that account id ${old.id} was deleted: no refresh token was kept for it\\.$`));
    assert.equal(a.asked.length, before);
    // The same with the password; with no Apple account there is nothing to take off one.
    const ann = await signUpWithCode(env, "ann", "Ann", undefined);
    db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(await hashPassword("correct horse"), ann.id);
    const pam = await env.ask("POST", "/api/register", { body: { name: "Pam", password: "correct horse", familyCode: "pancakes", ...BOXES } });
    for (const [bearer, answer] of [[ann.token, BY_HAND], [pam.body.token, { ok: true }]]) {
      assert.deepEqual((await env.ask("DELETE", "/api/me", { bearer, body: { password: "correct horse" } })).body, answer);
    }
  }, { appleTokens: a.tokens });
});

test("with no Sign in with Apple key set, a code is not used, nothing is kept, and a deletion says nothing of Apple", () =>
  site(async (env) => {
    const { db, logged, count } = env;
    const pat = await signUpWithCode(env, "pat", "Pat", "code:fake-pat:1");
    assert.equal((await withCode(env, "pat", "code:fake-pat:2")).status, 200);
    assert.equal(keptToken(db, pat.id), null);
    assert.deepEqual((await withCode(env, "pat", "code:fake-pat:3", { bearer: pat.token })).body, BY_HAND);
    assert.equal(count("users WHERE id = ?", pat.id), 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!logged.some((line) => /Apple/.test(line)), logged.join("\n"));
  }));

test("every column of identities is exported, or left out on purpose", async () => {
  // As for users in api.test.js: a new column is not in the data download until someone decides so.
  const LEFT_OUT = ["user_id", "subject", "refresh_token"];
  await site(async ({ db, ask, appleSignUp }) => {
    const pat = await appleSignUp("pat", "Pat");
    const [row] = (await ask("GET", "/api/export", { bearer: pat.token })).body.sign_ins;
    const columns = db.prepare("PRAGMA table_info(identities)").all().map((c) => c.name);
    assert.deepEqual(columns.filter((name) => !(name in row)).sort(), [...LEFT_OUT].sort());
  });
});

test("a database from before has the refresh token's columns added at start, and its Apple account works on with none", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "apple-upgrade-")), "calories.db");
  const before = openDb(file);
  for (const table of ["identities", "pending_signups"]) before.exec(`ALTER TABLE ${table} DROP COLUMN refresh_token`);
  before.exec("INSERT INTO users (id, name, pass_hash) VALUES (7, 'Pat', ''); INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', 'fake-pat', 7, 'p@x.example')");
  before.close();
  const db = openDb(file);
  assert.deepEqual({ ...db.prepare("SELECT subject, email, refresh_token FROM identities").get() }, { subject: "fake-pat", email: "p@x.example", refresh_token: null });
  assert.equal(db.prepare("SELECT COUNT(refresh_token) AS n FROM pending_signups").get().n, 0);
  db.close();
  rmSync(path.dirname(file), { recursive: true, force: true });
});
