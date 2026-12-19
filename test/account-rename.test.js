// Changing an account's name (#336): PUT /api/me/name, held to what a name at sign-up is held to,
// and the card on the website's Settings that sends it.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { fakeApple, fakeAppleToken } from "../server/apple.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const PASSWORD = "longenough";
const APP = { "Snaplog-App-Version": "1.0" };
const BLANK = "That name shows as blank. Use at least one letter, number, symbol or emoji.";

/**
 * A server of its own. `person()` is one browser, with its own cookies, or with `{ app: true }` the
 * iPhone app, which keeps the token it is given. Every request comes from `from`, 10.9.0.1 unless
 * the person was made with another, so each test has its own throttle.
 */
async function site(run, options = {}) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    // secureCookies, as the live site has, so X-Forwarded-For is read as one proxy's and names the visitor.
    familyCode: "pancakes", apple: fakeApple, secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const person = ({ app: isApp = false, from = "10.9.0.1" } = {}) => {
    const jar = new Map();
    let token = null;
    const ask = async (method, url, body, { type = "application/json" } = {}) => {
      const headers = { "X-Forwarded-For": from };
      if (isApp) Object.assign(headers, APP);
      if (token) headers.authorization = `Bearer ${token}`;
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      if (cookie) headers.cookie = cookie;
      if (body !== undefined) headers["Content-Type"] = type;
      const res = await fetch(base + url, { method, headers, body: body === undefined || typeof body === "string" ? body : JSON.stringify(body) });
      for (const line of res.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split("; ");
        const i = pair.indexOf("=");
        if (attrs.includes("Max-Age=0")) jar.delete(pair.slice(0, i));
        else jar.set(pair.slice(0, i), pair.slice(i + 1));
      }
      const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
      if (json?.token) token = json.token;
      return { status: res.status, body: json, retryAfter: res.headers.get("retry-after") };
    };
    return ask;
  };
  /** A password account named `name`, signed in on a browser of its own. */
  const withPassword = async (name, opts) => {
    const who = person(opts);
    const made = await who("POST", "/api/register", { name, password: PASSWORD, familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return who;
  };
  /** An account that has only Apple, signed in on the app. */
  const withApple = async (subject, name, opts) => {
    const who = person({ app: true, ...opts });
    const nonce = (await who("POST", "/api/apple/nonce", {})).body.nonce;
    const first = await who("POST", "/api/apple/signin", { identity_token: fakeAppleToken(subject, nonce), nonce });
    const made = await who("POST", "/api/apple/signup", { signup_token: first.body.signup_token, name, familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return who;
  };
  const names = () => db.prepare("SELECT name FROM users ORDER BY id").all().map((r) => r.name);
  try {
    await run({ db, person, withPassword, withApple, names });
  } finally {
    server.close();
  }
}

test("a password account changes its name with its password; it signs in with the new name, and the old one is free", () =>
  site(async ({ person, withPassword, names }) => {
    const ann = await withPassword("Ann");
    const renamed = await ann("PUT", "/api/me/name", { name: "  Annie\u202E ", password: PASSWORD });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.user.name, "Annie", "cleaned as a name at sign-up is");
    assert.deepEqual(names(), ["Annie"]);
    // The session goes on: it is the account's, not the name's.
    assert.equal((await ann("GET", "/api/me")).body.user.name, "Annie");
    // Sign-in takes the new name, in any capitals, and not the old one.
    assert.equal((await person()("POST", "/api/login", { name: "annie", password: PASSWORD })).status, 200);
    assert.equal((await person()("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 401);
    // The old name is free for anyone.
    await withPassword("Ann", { from: "10.9.0.2" });
    assert.deepEqual(names(), ["Annie", "Ann"]);
    // The account's own name in other capitals is not taken.
    const capitals = await ann("PUT", "/api/me/name", { name: "ANNIE", password: PASSWORD });
    assert.equal(capitals.status, 200, JSON.stringify(capitals.body));
    assert.deepEqual(names(), ["ANNIE", "Ann"]);
  }));

test("a password account must give its password: a wrong one changes nothing and counts as a wrong password", () =>
  site(async ({ withPassword, names }) => {
    const ann = await withPassword("Ann");
    for (const password of [undefined, "", "wrong-password", "x".repeat(201)]) {
      const res = await ann("PUT", "/api/me/name", { name: "Annie", ...(password === undefined ? {} : { password }) });
      assert.deepEqual([res.status, res.body.error, res.body.wrong_password], [401, "Wrong password.", true], String(password).slice(0, 20));
    }
    assert.deepEqual(names(), ["Ann"]);
    // Without the password, a taken name is not told apart from a free one.
    await withPassword("Bob", { from: "10.9.0.2" });
    assert.equal((await ann("PUT", "/api/me/name", { name: "Bob", password: "wrong-password" })).status, 401);
    assert.deepEqual(names(), ["Ann", "Bob"]);
  }));

test("an account with only Apple changes its name with no password", () =>
  site(async ({ withApple, names }) => {
    const pat = await withApple("pat", "");
    assert.match(names()[0], /^Member \d{4}$/);
    const res = await pat("PUT", "/api/me/name", { name: "Pat" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.user.name, "Pat");
    assert.deepEqual(names(), ["Pat"]);
  }));

test("a new name is held to the rules of a name at sign-up: shown, at most 30, text, and free", () =>
  site(async ({ withPassword, withApple, names }) => {
    await withPassword("Bob", { from: "10.9.0.2" });
    const pat = await withApple("pat", "Pat");
    for (const [body, status, error] of [
      [{ name: "\u200B" }, 400, BLANK],
      [{ name: "   " }, 400, BLANK],
      [{ name: "x".repeat(31) }, 400, "A name can be at most 30 characters."],
      [{ name: 7 }, 400, undefined],
      [{}, 400, undefined],
      [{ name: "bob" }, 409, "That name is taken."],
      [{ name: "\u202EBOB" }, 409, "That name is taken."],
    ]) {
      const res = await pat("PUT", "/api/me/name", body);
      assert.equal(res.status, status, JSON.stringify(body));
      if (error) assert.equal(res.body.error, error, JSON.stringify(body));
    }
    assert.deepEqual(names(), ["Bob", "Pat"]);
    // JSON only.
    assert.equal((await pat("PUT", "/api/me/name", "name=Pam", { type: "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await pat("PUT", "/api/me/name", { name: "x".repeat(30) })).status, 200, "30 is allowed");
  }));

// The account's daily cap would stop these tries at the fourth, so it is raised here to see the
// visitor's throttle on its own.
test("taken names count against the visitor, as at sign-up: the eleventh try in 15 minutes is refused", () =>
  site(async ({ withPassword, withApple, names }) => {
    await withPassword("Bob", { from: "10.9.0.2" });
    const pat = await withApple("pat", "Pat");
    for (let i = 0; i < 10; i++) assert.equal((await pat("PUT", "/api/me/name", { name: "Bob" })).status, 409);
    const shut = await pat("PUT", "/api/me/name", { name: "Pam" });
    assert.deepEqual([shut.status, shut.body.error], [429, "Too many tries. Wait 15 minutes."]);
    assert.deepEqual(names(), ["Bob", "Pat"]);
    // A name that breaks a rule counts nothing.
    const pam = await withApple("pam", "Pam", { from: "10.9.0.3" });
    for (let i = 0; i < 12; i++) assert.equal((await pam("PUT", "/api/me/name", { name: "\u200B" })).status, 400);
    assert.equal((await pam("PUT", "/api/me/name", { name: "Pamela" })).status, 200);
  }, { limits: { renamesPerDay: 100 } }));

test("a rename changes only the account of the session that sent it, and signed out there is none", () =>
  site(async ({ person, withPassword, withApple, names }) => {
    const ann = await withPassword("Ann");
    const pat = await withApple("pat", "Pat", { from: "10.9.0.2" });
    // Pat cannot take Ann's name, nor change Ann's account.
    assert.equal((await pat("PUT", "/api/me/name", { name: "Ann" })).status, 409);
    assert.equal((await pat("PUT", "/api/me/name", { name: "Patricia", id: 1, user_id: 1 })).status, 200);
    assert.deepEqual(names(), ["Ann", "Patricia"]);
    assert.equal((await ann("GET", "/api/me")).body.user.name, "Ann");
    // Signed out: 401, on the website and in the app.
    assert.equal((await person()("PUT", "/api/me/name", { name: "Zed", password: PASSWORD })).status, 401);
    assert.equal((await person({ app: true })("PUT", "/api/me/name", { name: "Zed" })).status, 401);
    // After signing out, the old session cannot rename.
    await ann("POST", "/api/logout");
    assert.equal((await ann("PUT", "/api/me/name", { name: "Zed", password: PASSWORD })).status, 401);
    assert.deepEqual(names(), ["Ann", "Patricia"]);
  }));

test("two accounts asking for one name at once: one gets it, the other is told it is taken", () =>
  site(async ({ withApple, names }) => {
    const pat = await withApple("pat", "Pat");
    const kim = await withApple("kim", "Kim", { from: "10.9.0.2" });
    const both = await Promise.all([pat("PUT", "/api/me/name", { name: "Sam" }), kim("PUT", "/api/me/name", { name: "sam" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(names().filter((n) => n.toLowerCase() === "sam").length, 1);
  }));

// ---------- the daily cap on renames (the review of #354) ----------
//
// Without it a free name cost nothing, so one account could test thousands of names a minute for the
// few that have accounts. Every try that reaches the name, free or taken, takes one of the account's
// renamesPerDay (3) places for the UTC day.

const CAPPED = "You have tried to change your name 3 times today, which is the most for one day. You can try again after 00:00 UTC.";

test("the fourth try at a new name in a UTC day is refused, free names counted as taken ones are", () => {
  let clock = Date.parse("2026-12-09T22:00:00Z");
  return site(async ({ db, withPassword, withApple, names }) => {
    await withPassword("Bob", { from: "10.9.0.2" });
    // Three free names, each taken.
    const pat = await withApple("pat", "Pat");
    for (const name of ["Pat A", "Pat B", "Pat C"]) assert.equal((await pat("PUT", "/api/me/name", { name })).status, 200);
    const fourth = await pat("PUT", "/api/me/name", { name: "Pat D" });
    assert.deepEqual([fourth.status, fourth.body.error, fourth.retryAfter], [429, CAPPED, String(2 * 60 * 60)]);
    assert.equal(names()[1], "Pat C", "nothing changed");
    // A taken name counts as a free one does; a name the rules refuse, and a wrong password, do not.
    const ann = await withPassword("Ann", { from: "10.9.0.3" });
    for (let i = 0; i < 3; i++) {
      assert.equal((await ann("PUT", "/api/me/name", { name: "\u200B", password: PASSWORD })).status, 400);
      assert.equal((await ann("PUT", "/api/me/name", { name: "Annie", password: "wrong-password" })).status, 401);
    }
    assert.equal((await ann("PUT", "/api/me/name", { name: "Bob", password: PASSWORD })).status, 409);
    assert.equal((await ann("PUT", "/api/me/name", { name: "bob", password: PASSWORD })).status, 409);
    assert.equal((await ann("PUT", "/api/me/name", { name: "Annie", password: PASSWORD })).status, 200);
    const capped = await ann("PUT", "/api/me/name", { name: "Anna", password: PASSWORD });
    assert.deepEqual([capped.status, capped.body.error], [429, CAPPED]);
    // A wrong password is still told as one, capped or not, so the cap says nothing without it.
    assert.equal((await ann("PUT", "/api/me/name", { name: "Anna", password: "wrong-password" })).status, 401);
    assert.deepEqual(names(), ["Bob", "Pat C", "Annie"]);
    // Kept in the database, so a restart does not give the places back: one row per account and day.
    assert.deepEqual(db.prepare("SELECT user_id, utc_day, n FROM rename_days ORDER BY user_id").all().map((r) => ({ ...r })), [
      { user_id: 2, utc_day: "2026-12-09", n: 3 },
      { user_id: 3, utc_day: "2026-12-09", n: 3 },
    ]);
    // The next UTC day, three more; the earlier day's row goes at the first.
    clock = Date.parse("2026-12-10T00:00:01Z");
    assert.equal((await pat("PUT", "/api/me/name", { name: "Pat D" })).status, 200);
    assert.deepEqual(db.prepare("SELECT utc_day, n FROM rename_days WHERE user_id = 2").all().map((r) => ({ ...r })), [{ utc_day: "2026-12-10", n: 1 }]);
    // Deleting the account takes its count.
    db.prepare("DELETE FROM users WHERE id = 3").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM rename_days WHERE user_id = 3").get().n, 0);
  }, { now: () => clock });
});

test("the cap is the account's: another account on the same network renames, and ten at once take three places", () =>
  site(async ({ withApple, names }) => {
    const pat = await withApple("pat", "Pat");
    const kim = await withApple("kim", "Kim");
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => pat("PUT", "/api/me/name", { name: `Pat ${i}` })));
    assert.deepEqual(all.map((r) => `${r.status} ${r.body.error ?? ""}`).sort(), [...Array(3).fill("200 "), ...Array(7).fill(`429 ${CAPPED}`)]);
    for (const name of ["Kim A", "Kim B", "Kim C"]) assert.equal((await kim("PUT", "/api/me/name", { name })).status, 200);
    assert.equal(names()[1], "Kim C");
  }));

test("one account testing many names for those with accounts is stopped at the third", () =>
  site(async ({ withPassword, withApple }) => {
    // The review's probe: a list of candidate names, the real ones hidden among them.
    for (const [name, from] of [["alice", "10.9.0.2"], ["BOB", "10.9.0.3"], ["carol", "10.9.0.4"]]) await withPassword(name, { from });
    const probe = await withApple("probe", "Probe");
    const candidates = Array.from({ length: 200 }, (_, i) => `guess${i}`);
    candidates.splice(50, 0, "alice");
    candidates.splice(120, 0, "bob");
    candidates.push("Carol");
    const answers = [];
    for (const name of candidates) {
      const res = await probe("PUT", "/api/me/name", { name });
      answers.push([res.status, res.body.error]);
    }
    assert.deepEqual(answers.slice(0, 3).map(([status]) => status), [200, 200, 200]);
    // After the third, every name is answered the same, taken or free: nothing is learned.
    assert.ok(answers.slice(3).every(([status, error]) => status === 429 && error === CAPPED), JSON.stringify(answers.slice(3).find(([s]) => s !== 429)));
  }));

test("the cap shuts nobody out of signing in or signing up, on that network or anywhere", () =>
  site(async ({ person, withPassword, withApple, names }) => {
    await withPassword("Bob", { from: "10.9.0.2" });
    const pat = await withApple("pat", "Pat");
    // Three tries, all taken, then forty refused by the cap, all from 10.9.0.1.
    for (let i = 0; i < 3; i++) assert.equal((await pat("PUT", "/api/me/name", { name: "Bob" })).status, 409);
    for (let i = 0; i < 40; i++) assert.equal((await pat("PUT", "/api/me/name", { name: `Pat ${i}` })).status, 429);
    // The same visitor still signs in with a password, signs up, and signs in with Apple.
    await withPassword("Ann");
    assert.equal((await person()("POST", "/api/login", { name: "Ann", password: PASSWORD })).status, 200);
    await withApple("kim", "Kim");
    assert.equal((await person()("POST", "/api/login", { name: "Bob", password: PASSWORD })).status, 200);
    assert.deepEqual(names(), ["Bob", "Pat", "Ann", "Kim"]);
  }));

// ---------- two at once per visitor, as for sign-in ----------

const TOO_MANY = "Too many sign-ins or sign-ups at once from your network. Wait a moment and try again.";

/**
 * Sends `send()` three times at once with every password hash held: two get places, one hashing and
 * one waiting its turn, and the third is refused at once. Then the hashes run, and the three answers
 * are returned. As auth.test.js does for sign-in.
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

test("a third rename at once from one visitor is refused before its password is checked, and takes none of the day's renames", () =>
  site(async ({ withPassword, names }) => {
    const ann = await withPassword("Ann");
    const three = await threeAtOnce(() => ann("PUT", "/api/me/name", { name: "Annie", password: PASSWORD }));
    assert.deepEqual(three.map((r) => r.status).sort(), [200, 200, 429]);
    assert.deepEqual(names(), ["Annie"]);
    // The places came back, and the third of the day's renames is still there.
    assert.equal((await ann("PUT", "/api/me/name", { name: "Anne", password: PASSWORD })).status, 200);
    assert.deepEqual(names(), ["Anne"]);
  }));

// ---------- the card on the website's Settings ----------
//
// The page runs only in a browser, so the card is cut out of public/app.js and run with stand-ins,
// as test/apple.test.js does with Settings' other cards.

const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return page.slice(start, end);
}
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k !== false && k != null) });
const words = (node) => (typeof node === "string" ? node : node && typeof node === "object" ? node.kids.map(words).join(" ") : "");
function find(node, pick) {
  if (!node || typeof node !== "object") return null;
  if (pick(node)) return node;
  for (const kid of node.kids) {
    const found = find(kid, pick);
    if (found) return found;
  }
  return null;
}
/** The name card for `user`, with an `api` that answers as `answer(method, url, body)` does. */
function nameCard(user, answer) {
  const state = { user, nameForm: null, authName: "" };
  const sent = [];
  const api = async (method, url, body) => {
    sent.push([method, url, body]);
    return answer(method, url, body);
  };
  let running = null;
  const run = (_busy, fn) => (running = fn());
  const make = new Function("state", "h", "api", "run", `${cut("function nameCard() {", "\n}\n")}\n}\nreturn nameCard;`);
  /** Presses the card's button and waits for what it runs. */
  const submit = async (tree) => {
    find(tree, (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
    await running;
  };
  return { card: make(state, el, api, run), state, sent, submit };
}
const type = (tree, id, value) => find(tree, (n) => n.attrs.id === id).attrs.oninput({ target: { value } });

test("the website's name card: a password account confirms with its password; the sign-in screen gets the new name", async () => {
  const ann = { name: "Ann", has_password: true };
  const { card, state, sent, submit } = nameCard(ann, async (_m, _u, body) => ({ user: { ...ann, name: body.name.trim() } }));
  let tree = card();
  assert.match(words(tree), /Your name/);
  assert.match(words(tree), /Ann: you sign in with it and your password\./);
  const hidden = find(tree, (n) => n.attrs.autocomplete === "username");
  assert.deepEqual([hidden.attrs.value, hidden.attrs.hidden], ["Ann", true], "a password manager knows whose password it is");
  type(tree, "new-name", "Annie");
  type(tree, "name-password", PASSWORD);
  await submit(tree);
  assert.deepEqual(sent, [["PUT", "/api/me/name", { name: "Annie", password: PASSWORD }]]);
  assert.equal(state.user.name, "Annie");
  assert.equal(state.authName, "Annie");
  tree = card();
  assert.match(words(tree), /Your name is now Annie\. Sign in with it from now on\./);
  assert.equal(find(tree, (n) => n.attrs.id === "new-name").attrs.value, "", "the form starts again");
});

test("the website's name card: no password field for an account with none, and the server's refusals are shown", async () => {
  const member = { name: "Member 4821", has_password: false };
  const refusals = [[409, "That name is taken."], [429, CAPPED]];
  const { card, state, sent, submit } = nameCard(member, async () => {
    const [status, message] = refusals.shift();
    throw Object.assign(new Error(message), { status });
  });
  let tree = card();
  assert.match(words(tree), /Member 4821/);
  assert.equal(find(tree, (n) => n.attrs.id === "new-name").attrs.maxlength, "30", "as the sign-up's name field");
  assert.equal(find(tree, (n) => n.attrs.type === "password"), null);
  assert.equal(find(tree, (n) => n.attrs.autocomplete === "username"), null);
  type(tree, "new-name", "Ann");
  await submit(tree);
  assert.deepEqual(sent, [["PUT", "/api/me/name", { name: "Ann" }]], "no password is sent");
  assert.equal(state.user.name, "Member 4821");
  tree = card();
  assert.match(words(tree), /That name is taken\./);
  assert.equal(find(tree, (n) => n.attrs.id === "new-name").attrs.value, "Ann", "what was typed stays to be changed");
  assert.equal(state.authName, "", "nothing told to the sign-in screen");
  // The day's cap, said in the server's words in place of the last refusal.
  type(tree, "new-name", "Annie");
  await submit(tree);
  tree = card();
  assert.ok(words(tree).includes(CAPPED));
  assert.doesNotMatch(words(tree), /That name is taken\./);
});
