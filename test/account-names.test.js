// An account's name must show something (issue #277): the rule special dates' names have (#269),
// on every path that makes an account, before any hash and counting nothing against the throttle.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, accountName, cleanDateName, cleanName, createApp } from "../server/app.js";
import { fakeApple, fakeAppleToken } from "../server/apple.js";
import { hashPassword } from "../server/auth.js";
import { openDb } from "../server/db.js";
import { fakeGoogle } from "../server/google.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "longenough";
const REFUSED = "That name shows as blank. Use at least one letter, number, symbol or emoji.";
const APP = { "Snaplog-App-Version": "1.0" };

// 22 names that draw nothing: zero-width and format characters, the soft hyphen, the braille blank,
// combining marks alone, Hangul fillers, tag characters, bidi controls, variation selectors, controls.
const INVISIBLE = [
  "​", "​‌‍", "⁠", "﻿", "­", "⠀", "⠀⠀", "́",
  "́̈", "ㅤ", "ㅤ ᅟ", "ᅠ", "ﾠ", "\u{E0054}\u{E0072}", "‮",
  "‏‎", "؜", "⁦⁩", "᠎", "͏", "️", "\u0000­",
];
const SHOWN = ["محمد", "דנה", "สมชาย", "🙂", "👩‍👩‍👧", "Café", "李"];

async function site(run, options = {}) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google: fakeGoogle, apple: fakeApple, publicUrl: "https://app.example",
    signupsPerDay: 1000, signupsPerVisitor: 1000,
    // Every request here comes from one address, so the limit on its password hashes (tested in auth.test.js) is lifted.
    limits: { hashVisitorPer15Min: 1e6 }, ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = new Map();
  const ask = async (method, url, body, headers = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(base + url, {
      method, redirect: "manual",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const i = pair.indexOf("=");
      if (attrs.includes("Max-Age=0")) jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
    return { status: res.status, location: res.headers.get("location"), retryAfter: res.headers.get("retry-after"), body: json };
  };
  try {
    await run({ db, ask, jar });
  } finally {
    server.close();
  }
}

const users = (db) => db.prepare("SELECT COUNT(*) AS n FROM users").get().n;

test("the shared rule: cleaned as a special date's name is, refused when nothing draws", () => {
  assert.equal(cleanDateName, cleanName);
  assert.equal(accountName("  Pat‮ ‏ "), "Pat");
  assert.equal(accountName("a\tb"), "a b");
  for (const name of SHOWN) assert.equal(accountName(name), name);
  for (const name of INVISIBLE) assert.throws(() => accountName(name), { status: 400, message: REFUSED }, JSON.stringify(name));
  assert.equal(INVISIBLE.length, 22);
});

test("POST /api/register refuses the 22 invisible names before any hash, and counts nothing", async () => {
  await site(async ({ db, ask }) => {
    for (const name of INVISIBLE) {
      const r = await ask("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES });
      assert.equal(r.status, 400, JSON.stringify(name));
      assert.equal(r.body.error, REFUSED);
    }
    assert.equal(users(db), 0);
    // 22 refusals from one visitor did not shut it out of signing up.
    for (const name of SHOWN) {
      const r = await ask("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES });
      assert.equal(r.status, 201, `${name}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.user.name, name);
    }
  });
});

test("a name is stored cleaned, and uniqueness and sign-in go by the stored name", async () => {
  await site(async ({ db, ask }) => {
    const made = await ask("POST", "/api/register", { name: "Pat‮‏", password: PASSWORD, familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201);
    assert.equal(made.body.user.name, "Pat");
    assert.equal(db.prepare("SELECT name FROM users").get().name, "Pat");
    // The same name with a direction mark is the same name: taken.
    const again = await ask("POST", "/api/register", { name: "‮pat", password: PASSWORD, familyCode: "pancakes", ...BOXES });
    assert.equal(again.status, 409);
    const login = await ask("POST", "/api/login", { name: "Pat", password: PASSWORD });
    assert.equal(login.status, 200);
  });
});

test("an account that already has an invisible name still signs in with it", async () => {
  await site(async ({ db, ask }) => {
    const pass = await hashPassword(PASSWORD);
    // Sign-in trims what is typed, as it always did, so a name that JavaScript's trim would cut
    // (U+FEFF) was never typeable; the rest sign in as typed.
    const odd = INVISIBLE.filter((name) => name.trim() === name && !name.includes("\u0000"));
    assert.ok(odd.length >= 18);
    for (const name of odd) db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(name, pass);
    for (const name of odd) {
      const r = await ask("POST", "/api/login", { name, password: PASSWORD });
      assert.equal(r.status, 200, JSON.stringify(name));
    }
  });
});

test("the second half of Google sign-up refuses the 22 invisible names and keeps the sign-up", async () => {
  await site(async ({ db, ask }) => {
    const start = await ask("GET", "/auth/google");
    const state = new URL(start.location).searchParams.get("state");
    const back = await ask("GET", `/auth/google/callback?${new URLSearchParams({ code: "pat", state })}`);
    assert.equal(back.location, "/?auth=signup");
    for (const name of INVISIBLE) {
      const r = await ask("POST", "/api/signup", { name, familyCode: "pancakes", ...BOXES });
      assert.equal(r.status, 400, JSON.stringify(name));
      assert.equal(r.body.error, REFUSED);
    }
    assert.equal(users(db), 0);
    const ok = await ask("POST", "/api/signup", { name: "อาทิตย์", familyCode: "pancakes", ...BOXES });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.user.name, "อาทิตย์");
  });
});

test("the second half of Sign in with Apple refuses the 22 invisible names and keeps the sign-up", async () => {
  await site(async ({ db, ask }) => {
    const nonce = (await ask("POST", "/api/apple/nonce", {}, APP)).body.nonce;
    const first = await ask("POST", "/api/apple/signin", { identity_token: fakeAppleToken("pat", nonce), nonce }, APP);
    assert.equal(first.body?.needs_signup, true, JSON.stringify(first.body));
    const signup_token = first.body.signup_token;
    // On this path a name that JavaScript's trim takes to nothing (U+FEFF) counts as left empty, and
    // the server makes one up (#336; test/apple.test.js), so it is not among those refused here.
    const shown = INVISIBLE.filter((name) => name.trim() !== "");
    assert.equal(shown.length, 21);
    for (const name of shown) {
      const r = await ask("POST", "/api/apple/signup", { signup_token, name, familyCode: "pancakes", ...BOXES }, APP);
      assert.equal(r.status, 400, JSON.stringify(name));
      assert.equal(r.body.error, REFUSED);
    }
    assert.equal(users(db), 0);
    const ok = await ask("POST", "/api/apple/signup", { signup_token, name: "דנה", familyCode: "pancakes", ...BOXES }, APP);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.user.name, "דנה");
  });
});

// What the review of #340 found: a name is signed in with as it was typed at sign-up.
const AS_TYPED = ["Pat  Smith", "Kim Lee", "山田　太郎", "Pat‎", "‏דנה", "Sam\tJones", " Anna Lee "];

test("a new account signs in with the name exactly as it was typed at sign-up", async () => {
  await site(async ({ ask }) => {
    for (const [i, name] of AS_TYPED.entries()) {
      const from = { "X-Forwarded-For": `10.8.0.${i}` };
      const made = await ask("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES }, from);
      assert.equal(made.status, 201, JSON.stringify(name));
      const login = await ask("POST", "/api/login", { name, password: PASSWORD }, from);
      assert.equal(login.status, 200, JSON.stringify(name));
      assert.equal(login.body.user.name, made.body.user.name);
    }
  });
});

test("wrong passwords under spellings of one account share one allowance", async () => {
  await site(async ({ ask }) => {
    await ask("POST", "/api/register", { name: "Pat Smith", password: PASSWORD, familyCode: "pancakes", ...BOXES });
    const spellings = ["Pat Smith", "Pat  Smith", "Pat Smith", "pat smith", "Pat\tSmith", "Pat‎ Smith"];
    let waited = 0;
    // Six wrong tries are free for one name. Spread over six spellings with their own allowances,
    // twelve tries would never wait; shared, the seventh does. Each from its own address.
    for (let i = 0; i < 12 && !waited; i++) {
      const r = await ask("POST", "/api/login", { name: spellings[i % 6], password: "wrongwrong" }, { "X-Forwarded-For": `10.9.0.${i}` });
      if (r.status === 429) waited = i + 1;
    }
    assert.ok(waited > 0 && waited <= 7, `first wait on try ${waited}`);
    const held = await ask("POST", "/api/login", { name: "Pat  Smith", password: PASSWORD }, { "X-Forwarded-For": "10.9.1.1" });
    assert.equal(held.status, 429);
  });
});

// The review of #340, follow-up 1: keyed on the account found, the wait told whether an account made
// before the rule has a name that cleaning changes. The clock stands still, so every wait is the same.
test("the wait tells nothing about an account whose old name cleaning would change", async () => {
  const tries = [...Array(7).fill("Zed Fox"), "Zed  Fox", "zed  fox", "Zed  Fox"];
  const answers = [];
  for (const old of [true, false]) {
    await site(async ({ db, ask }) => {
      // Made before the rule, so its name is as it was typed: two spaces. No account is "Zed Fox".
      if (old) db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run("Zed  Fox", await hashPassword(PASSWORD));
      const seen = [];
      for (const [i, name] of tries.entries()) {
        const r = await ask("POST", "/api/login", { name, password: "wrongwrong" }, { "X-Forwarded-For": `10.10.0.${i}` });
        seen.push([name, r.status, r.retryAfter, r.body.error]);
      }
      answers.push(seen);
    }, { now: () => Date.parse("2026-12-09T12:00:00Z") });
  }
  assert.equal(answers[1][6][1], 429, "the seventh wrong try for a name waits");
  assert.deepEqual(answers[0], answers[1], "the same answers, try for try, whether or not the old account exists");
});
