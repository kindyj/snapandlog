// What a route answers when a password, a sign-in name or an invite code is sent as something other
// than text: the same as for a wrong one, counted by the throttle the same way. Sign-up and the reset
// by email refuse such a password with the schema's 400, as they refuse other fields of the wrong type.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "12345678";
const CODE = "4321";
const PAST_THE_WINDOW = 16 * 60 * 1000;

const WRONG_SIGN_IN = [401, { error: "Wrong name or password." }];
const WRONG_PASSWORD = [401, { error: "Wrong password.", wrong_password: true }];
const WRONG_CODE = [403, { error: "That invite code is not right." }];

/** Values that are not text. `of(right)` puts the right one inside, where the shape can hold it. */
const NOT_TEXT = [
  ["an empty object", () => ({})],
  ["an object with one field", () => ({ toString: 1 })],
  ["an object with two fields", () => ({ toString: "a", valueOf: "b" })],
  ["a list holding the right one", (right) => [right]],
  ["a list holding an object", () => [{ toString: 1 }]],
  ["the right one as a number", (right) => Number(right)],
  ["true", () => true],
];

/**
 * A server of its own whose clock the test moves, `browser()` (its own cookies and address), and
 * what was written to console.error while it ran.
 */
async function site(t, run) {
  let clock = Date.parse("2026-12-20T12:00:00Z");
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: CODE, secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000,
    mail: { send: async () => {} }, publicUrl: "https://example.test", mailTickMs: 24 * 60 * 60 * 1000, now: () => clock,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let made = 0;
  const browser = () => {
    const from = `10.8.0.${++made}`;
    let cookie = "";
    return async (method, url, body) => {
      const headers = { "X-Forwarded-For": from, "Content-Type": "application/json" };
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const sid = res.headers.getSetCookie().find((c) => c.startsWith("__Host-sid="));
      if (sid) cookie = sid.split(";")[0];
      return [res.status, await res.json()];
    };
  };
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  t.mock.method(console, "log", () => {});
  try {
    await run({ browser, wait: () => void (clock += PAST_THE_WINDOW) });
    assert.deepEqual(errors, []);
  } finally {
    app.locals.stopMail();
    server.closeAllConnections();
    server.close();
  }
}

const signUp = (as, name, password, familyCode = CODE) => as("POST", "/api/register", { name, password, familyCode, ...BOXES });
const signIn = (as, name, password) => as("POST", "/api/login", { name, password });

test("a password that is not text is answered as a wrong password on sign-in and on every route that confirms with one", (t) =>
  site(t, async ({ browser, wait }) => {
    const ann = browser();
    assert.equal((await signUp(ann, "Ann", PASSWORD))[0], 201);
    const routes = [
      ["POST", "/api/login", (password) => ({ name: "Ann", password }), WRONG_SIGN_IN],
      ["DELETE", "/api/me", (password) => ({ password }), WRONG_PASSWORD],
      ["PUT", "/api/me/name", (password) => ({ name: "Annie", password }), WRONG_PASSWORD],
      ["PUT", "/api/me/email", (password) => ({ email: "ann@example.com", password }), WRONG_PASSWORD],
      ["DELETE", "/api/me/email", (password) => ({ password }), WRONG_PASSWORD],
    ];
    for (const [method, url, body, wrong] of routes) {
      for (const [label, of] of [["a wrong password", () => "not the password"], ...NOT_TEXT]) {
        wait();
        assert.deepEqual(await ann(method, url, body(of(PASSWORD))), wrong, `${method} ${url}: ${label}`);
      }
    }
    // Nothing above changed or deleted the account.
    wait();
    const [status, answer] = await signIn(browser(), "Ann", PASSWORD);
    assert.equal(status, 200);
    assert.equal(answer.user.email, null);
  }));

test("a password that is not text is counted by the throttle as a wrong password is, by visitor and by name", (t) =>
  site(t, async ({ browser, wait }) => {
    assert.equal((await signUp(browser(), "Bea", PASSWORD))[0], 201);
    /** The statuses of `tries` sign-ins, the i-th from `who(i)` with the name `name(i)`. */
    const statuses = async (password, tries, who, name) => {
      wait();
      const seen = [];
      for (let i = 0; i < tries; i++) seen.push((await signIn(who(i), name(i), password))[0]);
      return seen;
    };
    for (const password of ["not the password", { toString: 1 }]) {
      const one = browser();
      assert.deepEqual(await statuses(password, 11, () => one, (i) => `Nobody ${i}`), [...Array(10).fill(401), 429], "one visitor");
      assert.deepEqual(await statuses(password, 7, () => browser(), () => "Bea"), [...Array(6).fill(401), 429], "one name");
    }
  }));

test("a sign-in name that is not text is answered as a wrong name", (t) =>
  site(t, async ({ browser, wait }) => {
    assert.equal((await signUp(browser(), "1234", PASSWORD))[0], 201);
    for (const [label, of] of NOT_TEXT) {
      wait();
      assert.deepEqual(await signIn(browser(), of("1234"), PASSWORD), WRONG_SIGN_IN, label);
    }
    wait();
    const one = browser();
    // Five, which the empty name they are counted under takes with no wait, and five more under
    // other names: ten in all shut the visitor out.
    for (let i = 0; i < 5; i++) assert.equal((await signIn(one, { toString: 1 }, PASSWORD))[0], 401);
    for (let i = 0; i < 5; i++) assert.equal((await signIn(one, `Nobody ${i}`, PASSWORD))[0], 401);
    assert.equal((await signIn(one, "1234", PASSWORD))[0], 429, "counted against the visitor");
  }));

test("an invite code that is not text is answered as a wrong invite code", (t) =>
  site(t, async ({ browser, wait }) => {
    for (const [label, of] of NOT_TEXT) {
      wait();
      assert.deepEqual(await signUp(browser(), "Cy", PASSWORD, of(CODE)), WRONG_CODE, label);
    }
    wait();
    const one = browser();
    for (let i = 0; i < 10; i++) await signUp(one, "Cy", PASSWORD, { toString: 1 });
    assert.equal((await signUp(one, "Cy", PASSWORD))[0], 429, "counted against the visitor");
    wait();
    assert.equal((await signUp(browser(), "Cy", PASSWORD))[0], 201);
  }));

test("sign-up and the reset by email refuse a password that is not text with a 400", (t) =>
  site(t, async ({ browser }) => {
    for (const [label, of] of NOT_TEXT) {
      for (const [url, body] of [
        ["/api/register", { name: "Di", familyCode: CODE, ...BOXES }],
        ["/api/password/reset", { token: `${"a".repeat(22)}.${"b".repeat(43)}` }],
      ]) {
        const [status, answer] = await browser()("POST", url, { ...body, password: of(PASSWORD) });
        assert.equal(status, 400, `${url}: ${label}`);
        assert.match(answer.error, /^password: /, `${url}: ${label}`);
      }
    }
  }));
