// A password's length is counted the same way everywhere (kindyj/snapandlog#44): in Unicode code
// points, as sign-up counts it, so a password sign-up accepted is one every other route accepts.
// Counted in UTF-16 units, as the checks at sign-in and on the routes that confirm with a password
// once were, a character such as U+1F600 is two, and a password of 101 of them could be set and
// then never used.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { PASSWORD_MAX, passwordTooLong } from "../server/app-helpers.js";
import { openDb } from "../server/db.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const TOO_BIG = "password: Too big: expected string to have <=200 characters";
const TOO_SMALL = "password: Too small: expected string to have >=8 characters";
const WRONG_NAME_OR_PASSWORD = "Wrong name or password.";

/** `n` emoji, each one code point and two UTF-16 units. */
const emoji = (n) => "😀".repeat(n);

/** A server of its own, and `person()`: a browser with its own cookies, from an address of its own. */
async function site(run) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let made = 0;
  const person = () => {
    const from = `10.7.0.${++made}`;
    let cookie = "";
    return async (method, url, body) => {
      const headers = { "X-Forwarded-For": from, "Content-Type": "application/json" };
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const sid = res.headers.getSetCookie().find((c) => c.startsWith("__Host-sid="));
      if (sid) cookie = sid.split(";")[0];
      return { status: res.status, body: await res.json() };
    };
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    await run({ db, person });
  } finally {
    console.log = quiet;
    server.close();
  }
}

const signUp = (as, name, password) => as("POST", "/api/register", { name, password, familyCode: "pancakes", ...BOXES });
const signIn = (as, name, password) => as("POST", "/api/login", { name, password });

test("passwordTooLong counts code points, and only counts when the units could be over the limit", () => {
  assert.equal(PASSWORD_MAX, 200);
  assert.equal(passwordTooLong("x".repeat(200)), false);
  assert.equal(passwordTooLong("x".repeat(201)), true);
  assert.equal(passwordTooLong(emoji(100)), false);
  assert.equal(passwordTooLong(emoji(200)), false, "400 units, 200 code points");
  assert.equal(passwordTooLong(emoji(201)), true);
  assert.equal(passwordTooLong("x".repeat(199) + "😀"), false, "200 code points, 201 units");
  assert.equal(passwordTooLong("x".repeat(200) + "😀"), true);
  assert.equal(passwordTooLong("\ud83d".repeat(200)), false, "a lone surrogate is one, as sign-up counts it");
  assert.equal(passwordTooLong("\ud83d".repeat(201)), true);
});

test("a password of the longest length sign-up allows, in emoji, signs up, signs in, confirms and deletes the account", () =>
  site(async ({ person }) => {
    const password = emoji(200);
    const ann = person();
    const made = await signUp(ann, "Ann", password);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const again = await signIn(person(), "Ann", password);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    // Confirming with the password (here, changing the name) takes it.
    const renamed = await ann("PUT", "/api/me/name", { name: "Annie", password });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    // So does deleting the account.
    const deleted = await ann("DELETE", "/api/me", { password });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal((await signIn(person(), "Annie", password)).status, 401);
  }));

test("one code point over is refused at sign-up in the server's words, and answered as any wrong password elsewhere", () =>
  site(async ({ person }) => {
    const over = emoji(201);
    const refused = await signUp(person(), "Bea", over);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error, TOO_BIG);
    // The answer for a wrong or over-long password at sign-in is one and the same.
    const bea = person();
    assert.equal((await signUp(bea, "Bea", "longenough")).status, 201);
    const wrong = await signIn(person(), "Bea", "not the password");
    const long = await signIn(person(), "Bea", over);
    assert.deepEqual([wrong.status, wrong.body], [401, { error: WRONG_NAME_OR_PASSWORD }]);
    assert.deepEqual([long.status, long.body], [wrong.status, wrong.body]);
    // Confirming and deleting: the same answer as for a wrong password.
    const wrongDelete = await bea("DELETE", "/api/me", { password: "not the password" });
    const longDelete = await bea("DELETE", "/api/me", { password: over });
    assert.deepEqual([wrongDelete.status, wrongDelete.body], [401, { error: "Wrong password.", wrong_password: true }]);
    assert.deepEqual([longDelete.status, longDelete.body], [wrongDelete.status, wrongDelete.body]);
    const longRename = await bea("PUT", "/api/me/name", { name: "Bee", password: over });
    assert.deepEqual([longRename.status, longRename.body], [wrongDelete.status, wrongDelete.body]);
  }));

test("passwords at the old boundary and across it (200 units, 230 units, 200 ASCII) work on every route", () =>
  site(async ({ person }) => {
    // 200 UTF-16 units (100 emoji), the longest that the old check let through at sign-in.
    // And a mix of 190 code points that is 230 units, which the old check refused at sign-in.
    for (const [name, password] of [["Cy", emoji(100)], ["Di", "x".repeat(150) + emoji(40)], ["Ed", "x".repeat(200)]]) {
      const who = person();
      assert.equal((await signUp(who, name, password)).status, 201, name);
      assert.equal((await signIn(person(), name, password)).status, 200, name);
      assert.equal((await who("PUT", "/api/me/name", { name: `${name}2`, password })).status, 200, name);
      assert.equal((await who("DELETE", "/api/me", { password })).status, 200, name);
    }
  }));

// The count is one schema, so these boundary strings must give the same answer at sign-up (which is
// `Credentials`) and at sign-in (which is `passwordTooLong`): 200 sign up and sign in, 201 are
// refused at sign-up in the one sentence and are a plain wrong password at sign-in.
test("sign-up and sign-in count a lone surrogate, a combining mark and U+1F600 alike at the boundary", () =>
  site(async ({ person }) => {
    const kinds = {
      lone: (n) => "\ud83d".repeat(n),
      combining: (n) => "a" + "\u0301".repeat(n - 1),
      astral: (n) => emoji(n),
    };
    for (const [kind, make] of Object.entries(kinds)) {
      const name = `Gus ${kind}`;
      const at = make(200);
      assert.equal((await signUp(person(), name, at)).status, 201, kind);
      assert.equal((await signIn(person(), name, at)).status, 200, kind);
      const over = make(201);
      const refused = await signUp(person(), `${name} over`, over);
      assert.deepEqual([refused.status, refused.body.error], [400, TOO_BIG], kind);
      const long = await signIn(person(), name, over);
      assert.deepEqual([long.status, long.body], [401, { error: WRONG_NAME_OR_PASSWORD }], kind);
      // Short passwords keep their own refusal.
      const short = await signUp(person(), `${name} short`, "a".repeat(7));
      assert.deepEqual([short.status, short.body.error], [400, TOO_SMALL], kind);
    }
  }));

test("a new password from a reset link is held to the same count: 200 emoji reach the link check, 201 are refused first", () =>
  site(async ({ person }) => {
    const browser = person();
    const over = await browser("POST", "/api/password/reset", { token: "a".repeat(22) + "." + "b".repeat(43), password: emoji(201) });
    assert.deepEqual([over.status, over.body.error], [400, TOO_BIG]);
    const ok = await browser("POST", "/api/password/reset", { token: "a".repeat(22) + "." + "b".repeat(43), password: emoji(200) });
    assert.equal(ok.status, 400);
    assert.notEqual(ok.body.error, TOO_BIG, "past the length check, to the dead link");
    const short = await browser("POST", "/api/password/reset", { token: "a".repeat(22) + "." + "b".repeat(43), password: "a".repeat(7) });
    assert.deepEqual([short.status, short.body.error], [400, TOO_SMALL]);
  }));
