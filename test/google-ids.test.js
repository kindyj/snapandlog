// Google's id kept as a keyed hash once GOOGLE_ID_KEY is set, and Google's address not kept at all
// (server/google-ids.js, forgetGoogleEmails in server/db.js). Each test starts from a database file
// holding rows as the code before this wrote them: Google's ids as Google gives them (digits) and
// Google's addresses beside them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { nonceClaim } from "../server/apple.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { sha } from "../server/auth.js";
import { openDb } from "../server/db.js";
import { GoogleError } from "../server/google.js";
import { googleIdKeyFromEnv, makeGoogleIds } from "../server/google-ids.js";

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const KEY = "k".repeat(43);
const OTHER_KEY = "o".repeat(43);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "google-ids-test-"));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

// Who "Google" says each person is, address included, as Google does when asked for one (an iPhone
// app already installed still asks).
const PEOPLE = {
  pat: { subject: "110169484474386276334", email: "pat.example@gmail.com", name: "Pat" },
  pam: { subject: "104312567890123456789", email: "pam.example@gmail.com", name: "Pam" },
  neo: { subject: "117000000000000000001", email: "neo.example@gmail.com", name: "Neo" },
  ola: { subject: "109999999999999999999", email: "ola.example@gmail.com", name: "Ola" },
};
const google = {
  authUrl: ({ state, redirectUri }) => `${redirectUri}?${new URLSearchParams({ code: "pat", state })}`,
  identify: async ({ code }) => ({ ...PEOPLE[code] }),
};
// The iPhone app's: the ID token is "<who>:<nonce claim>".
const googleApp = {
  verifyIdToken: async (idToken, nonce) => {
    const [who, claim] = String(idToken).split(":");
    if (!PEOPLE[who] || claim !== nonce) throw new GoogleError("Not a token for this test.");
    return { ...PEOPLE[who] };
  },
};

let files = 0;
/**
 * A database file with rows as the code before this wrote them: Pat (Google only, by open sign-up),
 * Pam (a password and Google), Ann (Apple only), and Pat's friend Neo half-way through a Google sign-up.
 */
function oldDatabase() {
  const file = path.join(tmpDir, `old-${++files}.db`);
  const db = openDb(file);
  const add = (name, pass) => Number(db.prepare("INSERT INTO users (name, pass_hash, open_signup) VALUES (?, ?, 1)").run(name, pass).lastInsertRowid);
  const ids = { pat: add("Pat", ""), pam: add("Pam", "x"), ann: add("Ann", "") };
  const link = db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)");
  link.run("google", PEOPLE.pat.subject, ids.pat, PEOPLE.pat.email);
  link.run("google", PEOPLE.pam.subject, ids.pam, PEOPLE.pam.email);
  link.run("apple", "001234.abcdef0123456789.0123", ids.ann, "ann@privaterelay.appleid.com");
  db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('t-neo', 'google', ?, ?, 'Neo', 9999999999)")
    .run(PEOPLE.neo.subject, PEOPLE.neo.email);
  db.close();
  return { file, ids };
}

/** POST /api/signup for the half-finished Google sign-up whose cookie holds `token`, as the page sends it. */
async function finishSignup(base, token, name) {
  const res = await fetch(`${base}/api/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: `signup=${token}` },
    body: JSON.stringify({ name, familyCode: "pancakes", ...BOXES }),
  });
  return { status: res.status, body: await res.json() };
}
const pendingRow = (db, token, subject, name) =>
  db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, name, expires_at) VALUES (?, 'google', ?, ?, 9999999999)").run(sha(token), subject, name);

const rows = (db, table) => db.prepare(`SELECT provider, subject, email FROM ${table} ORDER BY provider, subject`).all().map((r) => ({ ...r }));

/** An app on the database `file`, started as the server starts. Runs `run`, then closes both. */
async function withApp(file, options, run) {
  const db = openDb(file);
  let app;
  try {
    app = createApp({
      db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
      familyCode: "pancakes", google, googleApp, publicUrl: "https://app.example", signupsPerDay: 1000, signupsPerVisitor: 1000,
      ...options,
    });
  } catch (err) {
    db.close();
    throw err;
  }
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ db, base, browser: () => browser(base), phone: (body) => phone(base, body) });
  } finally {
    server.close();
    db.close();
  }
}

/** One browser: keeps its cookies, follows no redirect. `send.google(who)` signs in with Google. */
function browser(base) {
  const jar = new Map();
  const send = async (method, url, body) => {
    const cookie = [...jar.values()].map((c) => `${c.name}=${c.value}`).join("; ");
    const res = await fetch(base + url, {
      method, redirect: "manual",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const name = pair.slice(0, pair.indexOf("="));
      if (attrs.includes("Max-Age=0")) jar.delete(name);
      else jar.set(name, { name, value: pair.slice(pair.indexOf("=") + 1) });
    }
    const json = res.headers.get("content-type")?.includes("json");
    return { status: res.status, location: res.headers.get("location"), body: json ? await res.json() : null };
  };
  send.google = async (who, { link = false, del = false } = {}) => {
    const start = await (del ? send("POST", "/auth/google/delete") : link ? send("POST", "/auth/google/link") : send("GET", "/auth/google"));
    if (!start.location?.startsWith("https://app.example/auth/google/callback?")) return start.location;
    const state = new URL(start.location).searchParams.get("state");
    return (await send("GET", `/auth/google/callback?${new URLSearchParams({ code: who, state })}`)).location;
  };
  return send;
}

/** The iPhone app's Google sign-in as `who`: a nonce, then POST /api/google/signin. */
async function phone(base, who) {
  const ask = async (url, body) => {
    const res = await fetch(base + url, {
      method: "POST",
      headers: { "Snaplog-App-Version": "1.0", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  const n = await ask("/api/google/nonce");
  assert.equal(n.status, 200, JSON.stringify(n.body));
  return ask("/api/google/signin", { id_token: `${who}:${nonceClaim(n.body.nonce)}`, nonce: n.body.nonce });
}

test("with a key, Google's id is kept as a keyed hash that names the key; without one, as Google gave it", () => {
  const keyed = makeGoogleIds(KEY);
  const kept = keyed.stored(PEOPLE.pat.subject);
  assert.match(kept, /^hmac:[0-9a-f]{8}:[A-Za-z0-9_-]{43}$/);
  assert.equal(keyed.stored(PEOPLE.pat.subject), kept, "the same id, the same hash");
  assert.notEqual(keyed.stored(PEOPLE.pam.subject), kept);
  assert.equal(keyed.stored(kept), kept, "a kept hash is not hashed again");
  assert.ok(!kept.includes(PEOPLE.pat.subject));
  assert.notEqual(makeGoogleIds(OTHER_KEY).stored(PEOPLE.pat.subject).slice(0, 14), kept.slice(0, 14), "another key, another name");
  assert.equal(makeGoogleIds("").stored(PEOPLE.pat.subject), PEOPLE.pat.subject);
  assert.equal(keyed.unmatchable(kept), false);
  assert.equal(makeGoogleIds(OTHER_KEY).unmatchable(kept), true);
  assert.equal(makeGoogleIds("").unmatchable(kept), true);
  assert.equal(makeGoogleIds("").unmatchable(PEOPLE.pat.subject), false);
});

test("GOOGLE_ID_KEY is used only when it is 32 characters or more, and a short one stops nothing", () => {
  assert.equal(googleIdKeyFromEnv({}).key, "");
  assert.equal(googleIdKeyFromEnv({ GOOGLE_ID_KEY: "  " }).key, "");
  const short = googleIdKeyFromEnv({ GOOGLE_ID_KEY: "x".repeat(31) });
  assert.deepEqual([short.key, short.warn], ["", true]);
  assert.ok(!short.said.includes("x".repeat(31)), "the value is never said");
  assert.equal(googleIdKeyFromEnv({ GOOGLE_ID_KEY: ` ${KEY} ` }).key, KEY);
  assert.ok(!googleIdKeyFromEnv({ GOOGLE_ID_KEY: KEY }).said.includes(KEY));
});

test("the first start blanks every Google address, linked or half-way through a sign-up, and leaves Apple's", () => {
  const { file } = oldDatabase();
  const raw = openDb(file); // the start: openDb blanks them
  try {
    assert.deepEqual(rows(raw, "identities"), [
      { provider: "apple", subject: "001234.abcdef0123456789.0123", email: "ann@privaterelay.appleid.com" },
      { provider: "google", subject: PEOPLE.pam.subject, email: "" },
      { provider: "google", subject: PEOPLE.pat.subject, email: "" },
    ]);
    assert.deepEqual(rows(raw, "pending_signups"), [{ provider: "google", subject: PEOPLE.neo.subject, email: "" }]);
  } finally {
    raw.close();
  }
});

test("with no key, every Google account signs in as before, on the website and in the app, and no address is kept", async () => {
  const { file, ids } = oldDatabase();
  await withApp(file, {}, async ({ db, browser, phone }) => {
    const laptop = browser();
    assert.equal(await laptop.google("pat"), "/");
    const me = (await laptop("GET", "/api/me")).body.user;
    assert.deepEqual([me.id, me.google, me.ai_needs_email], [ids.pat, { email: "" }, false]);
    const app = await phone("pam");
    assert.deepEqual([app.status, app.body.user.id, app.body.user.google], [200, ids.pam, { email: "" }]);
    // Ola is new: a sign-up is offered, with no address, and the account is made without one.
    const ola = await phone("ola");
    assert.deepEqual([ola.status, ola.body.needs_signup, ola.body.email, ola.body.name], [200, true, "", "Ola"]);
    // Neo's half-finished sign-up from before still finishes, on the website, once the cookie is had.
    const neo = browser();
    assert.equal(await neo.google("neo"), "/?auth=signup");
    assert.deepEqual((await neo("GET", "/api/signup")).body, { provider: "google", email: "", name: "Neo" });
    assert.equal((await neo("POST", "/api/signup", { name: "Neo", familyCode: "pancakes", ...BOXES })).status, 201);
    // Ids are kept as Google gave them; no Google address anywhere.
    assert.deepEqual(db.prepare("SELECT subject FROM identities WHERE provider = 'google' ORDER BY subject").all().map((r) => r.subject),
      [PEOPLE.pam.subject, PEOPLE.pat.subject, PEOPLE.neo.subject].sort());
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE provider = 'google' AND email != ''").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups WHERE email != ''").get().n, 0);
  });
});

test("with the key, the first start hashes every Google id once, a second start changes nothing, and each sign-in finds its account", async () => {
  const { file, ids } = oldDatabase();
  let first;
  await withApp(file, { googleIdKey: KEY }, async ({ db }) => {
    first = rows(db, "identities").concat(rows(db, "pending_signups"));
    const google = first.filter((r) => r.provider === "google");
    assert.equal(google.length, 3);
    for (const r of google) assert.match(r.subject, /^hmac:/);
    assert.ok(!JSON.stringify(first).includes(PEOPLE.pat.subject) && !JSON.stringify(first).includes(PEOPLE.neo.subject));
    assert.ok(first.some((r) => r.subject === "001234.abcdef0123456789.0123"), "Apple's id is left as it was");
  });
  await withApp(file, { googleIdKey: KEY }, async ({ db, browser, phone }) => {
    assert.deepEqual(rows(db, "identities").concat(rows(db, "pending_signups")), first, "the second start changed nothing");
    const laptop = browser();
    assert.equal(await laptop.google("pat"), "/");
    assert.equal((await laptop("GET", "/api/me")).body.user.id, ids.pat);
    assert.equal((await phone("pam")).body.user.id, ids.pam);
    const neo = browser();
    assert.equal(await neo.google("neo"), "/?auth=signup");
    assert.equal((await neo("POST", "/api/signup", { name: "Neo", familyCode: "pancakes", ...BOXES })).status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE provider = 'google' AND substr(subject, 1, 5) != 'hmac:'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 4, "Pat, Pam, Ann and Neo: nobody was made twice");
  });
});

test("the start that hashes the Google ids leaves none as Google gave it anywhere in the database file, and writes the file over once", async () => {
  const file = path.join(tmpDir, `split-${++files}.db`);
  openDb(file, "DELETE").close();
  // 1,500 accounts whose addresses were given in turn, one in 18 then made much longer, which splits the
  // full pages they are on, and all blanked since, so openDb has nothing to do. The same rows in the same
  // order each time, so the pages split at the same places each time.
  const raw = new DatabaseSync(file);
  raw.exec("PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; BEGIN");
  const user = raw.prepare("INSERT INTO users (id, name, pass_hash) VALUES (?, ?, '')");
  const link = raw.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', ?, ?, ?)");
  const change = raw.prepare("UPDATE identities SET email = ? WHERE user_id = ?");
  const address = (i, length) => `p${i}.${"x".repeat(length)}@gmail.com`;
  const subjects = [];
  for (let i = 1; i <= 1500; i++) {
    user.run(i, `u${i}`);
    subjects.push(`1${String((i * 7919) % 1000003).padStart(20, "0")}${"7".repeat((i * 13) % 14)}`);
    link.run(subjects.at(-1), i, address(i, (i * 7) % 14));
  }
  for (let i = 1; i <= 1500; i += 18) change.run(address(i, 220), i);
  raw.exec("UPDATE identities SET email = ''; COMMIT");
  raw.close();
  const left = (name) => {
    const bytes = fs.readFileSync(name, "latin1");
    return subjects.filter((s) => bytes.includes(s)).length;
  };
  // On a copy, the rows hashed and the file not written over: the accounts above are a case where that matters.
  const copy = `${file}.copy`;
  fs.copyFileSync(file, copy);
  const only = new DatabaseSync(copy);
  only.exec("PRAGMA secure_delete = ON; BEGIN");
  makeGoogleIds(KEY).convertAll(only);
  only.exec("COMMIT");
  only.close();
  assert.ok(left(copy) > 0, "the pages were not split as this test needs");

  const starts = [];
  const { log } = console;
  for (let i = 0; i < 2; i++) {
    const said = [];
    console.log = (line) => said.push(line);
    try {
      const db = openDb(file, "DELETE");
      createApp({
        db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
        familyCode: "pancakes", google, publicUrl: "https://app.example", googleIdKey: KEY,
      });
      db.close();
    } finally {
      console.log = log;
    }
    starts.push(said.filter((line) => /VACUUM|GOOGLE_ID_KEY/.test(line)));
  }
  assert.equal(left(file), 0);
  assert.equal(starts[0].length, 2, starts[0].join("\n"));
  assert.match(starts[0][0], /^GOOGLE_ID_KEY: 1500 Google ids/);
  assert.match(starts[0][1], /^Wrote the database file over \(VACUUM\)/);
  assert.deepEqual(starts[1], [], "the next start writes nothing over");
});

test("a start stopped half-way through hashing leaves every id as it was, and the next start hashes them all", async () => {
  const { file } = oldDatabase();
  const raw = openDb(file);
  const before = rows(raw, "identities").concat(rows(raw, "pending_signups"));
  // The second row's update fails, as a stopped process or a full disk would leave it.
  raw.exec(`CREATE TRIGGER stop_half_way BEFORE UPDATE OF subject ON identities WHEN OLD.subject = '${PEOPLE.pat.subject}'
    BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
  raw.close();
  await assert.rejects(withApp(file, { googleIdKey: KEY }, async () => {}), /stopped/);
  const after = openDb(file);
  try {
    assert.deepEqual(rows(after, "identities").concat(rows(after, "pending_signups")), before, "nothing was hashed");
    after.exec("DROP TRIGGER stop_half_way");
  } finally {
    after.close();
  }
  await withApp(file, { googleIdKey: KEY }, async ({ db }) => {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE provider = 'google' AND substr(subject, 1, 5) = 'hmac:'").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups WHERE substr(subject, 1, 5) = 'hmac:'").get().n, 1);
  });
});

for (const [missing, options] of [["no key", {}], ["another key", { googleIdKey: OTHER_KEY }]]) {
  test(`with ids hashed under a key the server does not have (${missing}), Google sign-in is refused and nobody is offered a new account`, async () => {
    const { file } = oldDatabase();
    await withApp(file, { googleIdKey: KEY }, async () => {});
    await withApp(file, options, async ({ db, base, browser, phone }) => {
      const users = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
      const pending = db.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n;
      assert.equal(await browser().google("pat"), "/?auth=unavailable");
      assert.equal(await browser().google("ola"), "/?auth=unavailable", "a new Google account too: it cannot be told from Pat");
      const app = await phone("pat");
      assert.equal(app.status, 503);
      assert.equal(app.body.needs_signup, undefined);
      // A sign-up begun by a process without the key before the hashing, as Google gave the id, is not
      // finished either: it cannot be told from a person who has an account.
      pendingRow(db, "ola-token", PEOPLE.ola.subject, "Ola");
      assert.equal((await finishSignup(base, "ola-token", "Ola")).status, 503);
      db.prepare("DELETE FROM pending_signups WHERE token_hash = ?").run(sha("ola-token"));
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, users, "no account was made");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n, pending, "no sign-up was begun");
      // A password still signs in.
      const pw = browser();
      assert.equal((await pw("POST", "/api/register", { name: "Kim", password: "correct horse", familyCode: "pancakes", ...BOXES })).status, 201);
      assert.equal((await browser()("POST", "/api/login", { name: "Kim", password: "correct horse" })).status, 200);
    });
    // With the key back, Pat signs in to Pat's own account.
    await withApp(file, { googleIdKey: KEY }, async ({ browser }) => {
      const laptop = browser();
      assert.equal(await laptop.google("pat"), "/");
      assert.equal((await laptop("GET", "/api/me")).body.user.name, "Pat");
    });
  });
}

test("a half-finished sign-up kept under another key is not finished, and one kept as Google gave the id is finished under the key", async () => {
  const { file } = oldDatabase();
  await withApp(file, { googleIdKey: KEY }, async ({ db, base }) => {
    const users = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    pendingRow(db, "ola-token", makeGoogleIds(OTHER_KEY).stored(PEOPLE.ola.subject), "Ola");
    assert.equal((await finishSignup(base, "ola-token", "Ola")).status, 503);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, users, "no account was made");
    // One a process without the key wrote during the restart: finished, and its id kept hashed.
    pendingRow(db, "kim-token", "118888888888888888888", "Kim");
    const kim = await finishSignup(base, "kim-token", "Kim");
    assert.equal(kim.status, 201, JSON.stringify(kim.body));
    assert.equal(db.prepare("SELECT subject FROM identities WHERE user_id = ?").get(kim.body.user.id).subject, makeGoogleIds(KEY).stored("118888888888888888888"));
  });
});

test("a Google id written as Google gave it after the hashing, by a process without the key, is still found and is hashed then", async () => {
  const { file, ids } = oldDatabase();
  await withApp(file, { googleIdKey: KEY }, async ({ db, browser }) => {
    // As the process before a restart, still without the key, would link Ola to Ann's account.
    db.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', ?, ?)").run(PEOPLE.ola.subject, ids.ann);
    const laptop = browser();
    assert.equal(await laptop.google("ola"), "/");
    assert.equal((await laptop("GET", "/api/me")).body.user.id, ids.ann);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE subject = ?").get(PEOPLE.ola.subject).n, 0);
    assert.equal(db.prepare("SELECT subject FROM identities WHERE provider = 'google' AND user_id = ?").get(ids.ann).subject, makeGoogleIds(KEY).stored(PEOPLE.ola.subject));
  });
});

// Code from before the hashing, run after a rollback on a database the key has hashed, looks a Google id
// up as Google gives it and finds nobody. A returning person is offered a sign-up, and finishing it
// writes a second row for the same Google account, as Google gave the id, for a new account.
const googleRow = (db, subject) => ({ ...db.prepare("SELECT * FROM identities WHERE provider = 'google' AND subject = ?").get(subject) });
function patAgain(db) {
  const again = Number(db.prepare("INSERT INTO users (name, pass_hash, open_signup) VALUES ('Pat again', '', 1)").run().lastInsertRowid);
  db.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', ?, ?)").run(PEOPLE.pat.subject, again);
  return again;
}

test("a start that meets a Google account kept hashed for one account and as Google gave the id for another leaves that row as it is, hashes the rest, and names only account numbers", async () => {
  const { file, ids } = oldDatabase();
  await withApp(file, { googleIdKey: KEY }, async () => {});
  const raw = openDb(file);
  let again;
  let left;
  try {
    again = patAgain(raw);
    left = googleRow(raw, PEOPLE.pat.subject);
    // Written the same way, and not linked twice: Ann links Ola's Google account, and Neo begins a sign-up.
    raw.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', ?, ?)").run(PEOPLE.ola.subject, ids.ann);
    pendingRow(raw, "neo-again", PEOPLE.neo.subject, "Neo");
  } finally {
    raw.close();
  }
  const said = [];
  const { log, error } = console;
  console.log = (...line) => said.push(line.join(" "));
  console.error = (...line) => said.push(line.join(" "));
  try {
    await withApp(file, { googleIdKey: KEY }, async ({ db }) => {
      const kept = makeGoogleIds(KEY);
      assert.deepEqual(googleRow(db, PEOPLE.pat.subject), left, "the row linked twice is left exactly as it was");
      assert.equal(googleRow(db, kept.stored(PEOPLE.pat.subject)).user_id, ids.pat);
      assert.equal(db.prepare("SELECT subject FROM identities WHERE provider = 'google' AND user_id = ?").get(ids.ann).subject, kept.stored(PEOPLE.ola.subject));
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups WHERE substr(subject, 1, 5) != 'hmac:'").get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)").get(ids.pat, again).n, 2, "no account was deleted");
    });
  } finally {
    console.log = log;
    console.error = error;
  }
  const lines = said.filter((line) => line.includes(`account ${again}`));
  assert.equal(lines.length, 1, said.join("\n"));
  assert.ok(lines[0].includes(`account ${ids.pat}`), lines[0]);
  const hash = makeGoogleIds(KEY).stored(PEOPLE.pat.subject);
  for (const line of said) {
    assert.ok(!line.includes(PEOPLE.pat.subject) && !line.includes(hash) && !line.includes(hash.slice(0, 14)), `no Google id or hash is logged: ${line}`);
  }
});

test("a Google sign-in for an account kept hashed for one account and as Google gave the id for another signs in to the hashed row's account, and leaves the other row as it is", async () => {
  const { file, ids } = oldDatabase();
  await withApp(file, { googleIdKey: KEY }, async ({ db, browser, phone }) => {
    const again = patAgain(db);
    const left = googleRow(db, PEOPLE.pat.subject);
    const laptop = browser();
    assert.equal(await laptop.google("pat"), "/");
    assert.equal((await laptop("GET", "/api/me")).body.user.id, ids.pat);
    const app = await phone("pat");
    assert.deepEqual([app.status, app.body.user?.id], [200, ids.pat], JSON.stringify(app.body));
    assert.deepEqual(googleRow(db, PEOPLE.pat.subject), left, "the row linked twice is left exactly as it was");
    assert.equal(googleRow(db, makeGoogleIds(KEY).stored(PEOPLE.pat.subject)).user_id, ids.pat);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)").get(ids.pat, again).n, 2, "no account was deleted");
  });
});

for (const [state, options] of [["no key", {}], ["the key", { googleIdKey: KEY }]]) {
  test(`with ${state}, an account made before keeps Google linked: the AI rule counts it, it can be unlinked, and a Google-only account deletes itself with Google`, async () => {
    const { file, ids } = oldDatabase();
    await withApp(file, options, async ({ db, browser }) => {
      // Pam: a password and Google, linked before the change. Signed in with Google, then unlinked.
      const pam = browser();
      assert.equal(await pam.google("pam"), "/");
      const before = (await pam("GET", "/api/me")).body.user;
      assert.deepEqual([before.id, before.google, before.can_unlink_google, before.ai_needs_email], [ids.pam, { email: "" }, true, false]);
      const unlinked = await pam("DELETE", "/api/me/google");
      assert.equal(unlinked.status, 200);
      assert.deepEqual([unlinked.body.user.google, unlinked.body.user.ai_needs_email], [null, true], "unlinked, the AI rule no longer counts Google");
      // Pat: Google only. Cannot unlink; deletes the account by signing in with Google again.
      const pat = browser();
      assert.equal(await pat.google("pat"), "/");
      assert.equal((await pat("DELETE", "/api/me/google")).status, 409);
      assert.equal(await pat.google("pat", { del: true }), "/?auth=deleted");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(ids.pat).n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE user_id = ?").get(ids.pat).n, 0);
      // Pam links Google again, from Settings: linked, and still no address.
      assert.equal(await pam.google("pam", { link: true }), "/?auth=linked");
      assert.deepEqual((await pam("GET", "/api/me")).body.user.google, { email: "" });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE provider = 'google' AND email != ''").get().n, 0);
    });
  });
}
