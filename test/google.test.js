import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { sha } from "../server/auth.js";
import { deleteAccountRows, openDb, setAdmins } from "../server/db.js";
import { GoogleError, fakeGoogle, makeGoogle, pkceChallenge } from "../server/google.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// ---------- the app, with Google stubbed ----------
//
// The stub is fakeGoogle: the code that comes back from "Google" is who the person is, so
// ?code=pat is the Google account fake-pat, pat@example.com. `asked` keeps what the app
// handed it, to check the secrets of one sign-in reach Google unchanged, and `sentTo` what
// it built the address to Google from, to count the trips to Google.

let server;
let base;
let db;
const asked = [];
const sentTo = [];
const google = {
  authUrl: (args) => {
    sentTo.push(args);
    return fakeGoogle.authUrl(args);
  },
  identify: async (args) => {
    asked.push(args);
    return fakeGoogle.identify(args);
  },
};

before(async () => {
  db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google, publicUrl: "https://app.example", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** One person's browser: it keeps every cookie by name and path, and does not follow redirects. */
function browser() {
  const jar = new Map();
  const send = async (method, url, body, headers = {}) => {
    const pathname = url.split("?")[0];
    const cookie = [...jar.values()]
      .filter((c) => pathname === c.path || pathname.startsWith(c.path === "/" ? "/" : `${c.path}/`))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const res = await fetch(base + url, {
      method,
      redirect: "manual",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split("; ");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      const path = attrs.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      if (attrs.includes("Max-Age=0")) jar.delete(`${name} ${path}`);
      else jar.set(`${name} ${path}`, { name, value, path });
    }
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, location: res.headers.get("location"), clearSiteData: res.headers.get("clear-site-data"), body: isJson ? await res.json() : null };
  };
  /** Goes to Google and comes back as the Google account `who`. Returns where the app sends the browser. */
  send.google = async (who, { link = false, del = false } = {}) => {
    const start = await (del ? send("POST", "/auth/google/delete") : link ? send("POST", "/auth/google/link") : send("GET", "/auth/google"));
    if (!start.location.startsWith("https://app.example/auth/google/callback?")) return start.location;
    const state = new URL(start.location).searchParams.get("state");
    const back = await send("GET", `/auth/google/callback?${new URLSearchParams({ code: who, state })}`);
    send.lastCallbackClearSiteData = back.clearSiteData;
    return back.location;
  };
  send.cookies = () => [...jar.values()].map((c) => c.name).sort();
  send.jar = jar;
  return send;
}

/**
 * Runs `run(db)` against an app of its own: its own database, and its own throttle. Every
 * request in this file comes from 127.0.0.1 and so counts against one visitor, so a test that
 * fails on purpose (a wrong password or invite code, a code Google refuses) runs here, and
 * cannot shut the shared app's address out for the tests after it.
 */
async function ownApp(options, run) {
  const own = openDb(":memory:");
  const app = createApp({
    db: own, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google, publicUrl: "https://app.example", signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
  const s = await new Promise((resolve) => {
    const x = app.listen(0, "127.0.0.1", () => resolve(x));
  });
  const realBase = base;
  base = `http://127.0.0.1:${s.address().port}`;
  const quiet = console.error;
  console.error = () => {}; // "Google sign-in failed: ..." for each one refused
  try {
    await run(own);
  } finally {
    console.error = quiet;
    base = realBase;
    s.close();
  }
}

const meal ={ day: "2026-11-30", title: "Lunch", source: "manual", items: [{ name: "Rice", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }] };

test("the sign-in screen is told whether Google sign-in is on", async () => {
  assert.deepEqual((await browser()("GET", "/api/config")).body, { google: true, google_app: false, apple: false, mail: false, signup: "invite", consent: HEALTH_CONSENT });
});

// "Link a Google account" is a form POST answered with a redirect to Google, and browsers
// hold that redirect to form-action. Without Google listed, the button silently does nothing.
test("with Google sign-in on, the page's policy lets the link form go on to Google", async () => {
  const csp = (await fetch(`${base}/`)).headers.get("content-security-policy");
  assert.match(csp, /(^|; )form-action 'self' https:\/\/accounts\.google\.com(;|$)/);
});

test("starting a sign-in sends the browser to Google with secrets only that browser holds", async () => {
  const phone = browser();
  const start = await phone("GET", "/auth/google");
  assert.equal(start.status, 303);
  assert.deepEqual(phone.cookies(), ["oauth"]);
  const state = new URL(start.location).searchParams.get("state");
  assert.ok(state.length >= 40);

  // Another browser cannot finish it: it has no cookie to match the state against.
  assert.equal((await browser()("GET", `/auth/google/callback?code=pat&state=${state}`)).location, "/?auth=expired");
  // Nor can this one with a state it did not make.
  assert.equal((await phone("GET", "/auth/google/callback?code=pat&state=" + "x".repeat(43))).location, "/?auth=expired");
  // The cookie is spent by the first reply, so the real state no longer works either.
  assert.equal((await phone("GET", `/auth/google/callback?code=pat&state=${state}`)).location, "/?auth=expired");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n, 0);
});

test("a new Google account still owes a name and the invite code before it is an account", async () => {
  const phone = browser();
  assert.equal(await phone.google("pat"), "/?auth=signup");
  assert.equal((await phone("GET", "/api/me")).status, 401, "not signed in yet");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0, "and no account exists");

  // What the app handed Google is what it gave the browser, and where Google is to send people back.
  const sent = asked.at(-1);
  assert.equal(sent.code, "pat");
  assert.equal(sent.redirectUri, "https://app.example/auth/google/callback");
  assert.ok(sent.nonce.length >= 40 && sent.verifier.length >= 40 && sent.nonce !== sent.verifier);

  assert.deepEqual((await phone("GET", "/api/signup")).body, { provider: "google", email: "pat@example.com", name: "Pat" });

  // (A wrong invite code is tried in an app of its own, below: it counts against the visitor.)
  assert.equal((await phone("POST", "/api/signup", { name: "  ", familyCode: "pancakes", ...BOXES })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);

  const ok = await phone("POST", "/api/signup", { name: "Pat", familyCode: "pancakes", ...BOXES });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.user.name, "Pat");
  assert.equal(ok.body.user.has_password, false);
  assert.deepEqual(ok.body.user.google, { email: "pat@example.com" });
  assert.deepEqual(phone.cookies(), ["sid", "was-in"], "the sign-up cookie is gone and a session has begun");
  assert.equal((await phone("GET", "/api/me")).body.user.name, "Pat");
  assert.equal((await phone("GET", "/api/signup")).status, 410, "the sign-up cannot be used twice");
});

test("the second half of a Google sign-up wants the invite code", () =>
  ownApp({}, async (own) => {
    const phone = browser();
    assert.equal(await phone.google("pat"), "/?auth=signup");
    const noCode = await phone("POST", "/api/signup", { name: "Pat", ...BOXES });
    assert.equal(noCode.status, 403);
    assert.equal(noCode.body.error, "That invite code is not right.");
    assert.equal((await phone("POST", "/api/signup", { name: "Pat", familyCode: "nope", ...BOXES })).status, 403);
    assert.equal(own.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
    assert.equal((await phone("POST", "/api/signup", { name: "Pat", familyCode: "pancakes", ...BOXES })).status, 201, "and is still there to finish");
  }));

test("someone without that browser's cookie cannot finish another person's sign-up", async () => {
  const phone = browser();
  assert.equal(await phone.google("sam"), "/?auth=signup");
  const stranger = browser();
  assert.equal((await stranger("GET", "/api/signup")).status, 410);
  assert.equal((await stranger("POST", "/api/signup", { name: "Sam", familyCode: "pancakes", ...BOXES })).status, 410);
  // A name someone else has is refused, and the sign-up is still there to try again.
  assert.equal((await phone("POST", "/api/signup", { name: "pat", familyCode: "pancakes", ...BOXES })).status, 409);
  assert.equal((await phone("POST", "/api/signup", { name: "Sam", familyCode: "pancakes", ...BOXES })).status, 201);
});

test("a sign-up left too long has to start again", async () => {
  const phone = browser();
  assert.equal(await phone.google("slow"), "/?auth=signup");
  db.prepare("UPDATE pending_signups SET expires_at = 1 WHERE subject = 'fake-slow'").run();
  const late = await phone("POST", "/api/signup", { name: "Slow", familyCode: "pancakes", ...BOXES });
  assert.equal(late.status, 410);
  assert.equal(late.body.error, "That took too long. Sign in with Google again.");
});

test("the same Google account signs in to the same account from any browser", async () => {
  const laptop = browser();
  assert.equal(await laptop.google("pat"), "/");
  assert.equal((await laptop("GET", "/api/me")).body.user.name, "Pat");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Pat'").get().n, 1);
});

test("an account made through Google has no password to guess", () =>
  ownApp({}, async (own) => {
    const phone = browser();
    assert.equal(await phone.google("pat"), "/?auth=signup");
    assert.equal((await phone("POST", "/api/signup", { name: "Pat", familyCode: "pancakes", ...BOXES })).status, 201);
    assert.equal(own.prepare("SELECT pass_hash FROM users WHERE name = 'Pat'").get().pass_hash, "");
    const guesser = browser();
    for (const password of ["", "password", ":", "00:00"]) {
      assert.equal((await guesser("POST", "/api/login", { name: "Pat", password })).status, 401);
    }
  }));

test("one person's Google account never reaches another person's data", async () => {
  const pat = browser();
  await pat.google("pat");
  const saved = await pat("POST", "/api/meals", meal);
  assert.equal(saved.status, 201);

  const sam = browser();
  await sam.google("sam");
  assert.equal((await sam("GET", "/api/me")).body.user.name, "Sam");
  assert.deepEqual((await sam("GET", "/api/days/2026-11-30")).body.meals, []);
  assert.equal((await sam("PUT", `/api/meals/${saved.body.id}`, meal)).status, 404);
});

test("a person with a password links a Google account from Settings and can then sign in with it", async () => {
  const phone = browser();
  const made = await phone("POST", "/api/register", { name: "Lou", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(made.body.user.has_password, true);
  assert.equal(made.body.user.google, null);

  assert.equal(await phone.google("lou", { link: true }), "/?auth=linked");
  assert.deepEqual((await phone("GET", "/api/me")).body.user.google, { email: "lou@example.com" });
  assert.equal(await phone.google("lou", { link: true }), "/?auth=linked", "linking it again changes nothing");
  assert.equal(await phone.google("other", { link: true }), "/?auth=already", "one Google account each");

  const tablet = browser();
  assert.equal(await tablet.google("lou"), "/");
  assert.equal((await tablet("GET", "/api/me")).body.user.name, "Lou");
});

test("linking needs a signed-in person, and a Google account opens only one account", async () => {
  // Nobody signed in: nothing starts.
  const nobody = browser();
  assert.equal(await nobody.google("eve", { link: true }), "/?auth=signin");
  assert.deepEqual(nobody.cookies(), []);

  // Pat's Google account cannot be linked to a second account.
  const eve = browser();
  await eve("POST", "/api/register", { name: "Eve", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(await eve.google("pat", { link: true }), "/?auth=taken");
  assert.equal((await eve("GET", "/api/me")).body.user.google, null);
  const pat = browser();
  await pat.google("pat");
  assert.equal((await pat("GET", "/api/me")).body.user.name, "Pat", "and Pat's still opens Pat's");

  // A sign-in that turns into a link half-way does not happen: the session ended in between.
  const start = await eve("POST", "/auth/google/link");
  const state = new URL(start.location).searchParams.get("state");
  await eve("POST", "/api/logout");
  assert.equal((await eve("GET", `/auth/google/callback?code=eve&state=${state}`)).location, "/?auth=signin");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE subject = 'fake-eve'").get().n, 0);
});

test("a sign-in planted on a signed-in person's browser, dressed as a link, links nothing", async () => {
  // The attacker starts a sign-in of their own and keeps the reply Google would send.
  const attacker = browser();
  const start = await attacker("GET", "/auth/google");
  const state = new URL(start.location).searchParams.get("state");
  const theirs = JSON.parse(Buffer.from(attacker.jar.get("oauth /auth/google").value, "base64url").toString());

  const victim = browser();
  await victim("POST", "/api/register", { name: "Vic", password: "longenough", familyCode: "pancakes", ...BOXES });
  // Whatever the attacker writes for `link`, they cannot write the mark of a session they do not hold.
  for (const link of [true, "x".repeat(64), 1, null]) {
    const forged = Buffer.from(JSON.stringify({ ...theirs, link })).toString("base64url");
    victim.jar.set("oauth /auth/google", { name: "oauth", value: forged, path: "/auth/google" });
    const back = await victim("GET", `/auth/google/callback?code=mallory&state=${state}`);
    // A link that is not theirs to make is refused. With no link asked for it is only a
    // sign-in as a Google account nobody has, which signs nobody in.
    assert.equal(back.location, link ? "/?auth=expired" : "/?auth=signup", JSON.stringify(link));
    const me = (await victim("GET", "/api/me")).body.user;
    assert.equal(me.name, "Vic", "still signed in as themselves");
    assert.equal(me.google, null);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE subject = 'fake-mallory'").get().n, 0);

  // A cookie that is not a sign-in at all is no sign-in.
  for (const junk of ["", "not-base64-json", Buffer.from("{}").toString("base64url"), Buffer.from("null").toString("base64url")]) {
    victim.jar.set("oauth /auth/google", { name: "oauth", value: junk, path: "/auth/google" });
    assert.equal((await victim("GET", `/auth/google/callback?code=mallory&state=${state}`)).location, "/?auth=expired");
  }
});

test("a link started in one session does not finish in another", async () => {
  const phone = browser();
  await phone("POST", "/api/login", { name: "Vic", password: "longenough" });
  const start = await phone("POST", "/auth/google/link");
  const state = new URL(start.location).searchParams.get("state");
  // The same browser signs out and someone else signs in before Google sends it back.
  await phone("POST", "/api/logout");
  await phone("POST", "/api/login", { name: "Eve", password: "longenough" });
  assert.equal((await phone("GET", `/auth/google/callback?code=vic&state=${state}`)).location, "/?auth=expired");
  assert.equal((await phone("GET", "/api/me")).body.user.google, null);
});

// Issue #111: the cookie rule is not the only thing that stops another site starting a link.
test("another site cannot start linking a Google account, whatever the cookie does", async () => {
  const pam = browser();
  await pam("POST", "/api/register", { name: "Pam", password: "longenough", familyCode: "pancakes", ...BOXES });
  const before = sentTo.length;
  for (const headers of [
    { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "https://evil.example" },
    { Origin: "null" }, { Origin: "http://app.example" }, { "Sec-Fetch-Site": "same-origin", Origin: "https://evil.example" },
    { "Sec-Fetch-Site": "none" },
  ]) {
    const refused = await pam("POST", "/auth/google/link", undefined, headers);
    assert.equal(refused.location, "/?auth=linkothersite", JSON.stringify(headers));
  }
  assert.equal(sentTo.length, before, "none of them went to Google");
  assert.deepEqual(pam.cookies(), ["sid", "was-in"], "nor began a sign-in");
  // From the site itself (PUBLIC_URL's origin here), it starts and links.
  const fromHere = await pam("POST", "/auth/google/link", undefined, { "Sec-Fetch-Site": "same-origin", Origin: "https://app.example" });
  const state = new URL(fromHere.location).searchParams.get("state");
  assert.equal((await pam("GET", `/auth/google/callback?code=pam&state=${state}`)).location, "/?auth=linked");
  assert.deepEqual((await pam("GET", "/api/me")).body.user.google, { email: "pam@example.com" });
});

test("a Google account linked while its sign-up form was open cannot also become a new account", async () => {
  const phone = browser();
  assert.equal(await phone.google("vic"), "/?auth=signup");
  const vic = browser();
  await vic("POST", "/api/login", { name: "Vic", password: "longenough" });
  assert.equal(await vic.google("vic", { link: true }), "/?auth=linked");
  const late = await phone("POST", "/api/signup", { name: "Vic2", familyCode: "pancakes", ...BOXES });
  assert.equal(late.status, 409);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Vic2'").get().n, 0);
});

test("signing out drops a half-finished Google sign-up", async () => {
  const phone = browser();
  assert.equal(await phone.google("walker"), "/?auth=signup");
  await phone("POST", "/api/logout");
  assert.deepEqual(phone.cookies(), []);
  assert.equal((await phone("POST", "/api/signup", { name: "Walker", familyCode: "pancakes", ...BOXES })).status, 410);
});

test("on an https site every sign-in cookie is Secure, HttpOnly and SameSite=Lax", async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes", google: fakeGoogle, publicUrl: "https://app.example", secureCookies: true,
  });
  const secure = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const at = `http://127.0.0.1:${secure.address().port}`;
    const start = await fetch(`${at}/auth/google`, { redirect: "manual" });
    const [flow] = start.headers.getSetCookie();
    assert.match(flow, /^__Host-oauth=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const back = await fetch(`${at}/auth/google/callback?code=pat&state=${state}`, { redirect: "manual", headers: { cookie: flow.split(";")[0] } });
    const set = back.headers.getSetCookie();
    assert.match(set[0], /^__Host-oauth=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    // The old bare name is cleared too, with the attributes it was set with.
    assert.match(set[1], /^oauth=; Path=\/auth\/google; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    assert.match(set[2], /^__Host-signup=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=900; Secure$/);
  } finally {
    secure.close();
  }
});

test("Google can be unlinked only while a password remains as a way in", async () => {
  const lou = browser();
  await lou("POST", "/api/login", { name: "Lou", password: "longenough" });
  const unlinked = await lou("DELETE", "/api/me/google");
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.user.google, null);
  // The Google account is free again: it is a stranger's now, owing a sign-up.
  assert.equal(await browser().google("lou"), "/?auth=signup");

  const pat = browser();
  await pat.google("pat");
  const refused = await pat("DELETE", "/api/me/google");
  assert.equal(refused.status, 409);
  assert.deepEqual((await pat("GET", "/api/me")).body.user.google, { email: "pat@example.com" });
});

test("a sign-in the person cancelled, or Google would not vouch for, signs nobody in", () =>
  ownApp({}, async () => {
    const phone = browser();
    const start = await phone("GET", "/auth/google");
    const state = new URL(start.location).searchParams.get("state");
    assert.equal((await phone("GET", `/auth/google/callback?error=access_denied&state=${state}`)).location, "/?auth=cancelled");
    assert.equal(await phone.google("broken"), "/?auth=failed");
    assert.deepEqual(phone.cookies(), []);
  }));

test("with no Google client there is no Google sign-in", async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes",
  });
  const plain = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const at = `http://127.0.0.1:${plain.address().port}`;
    assert.deepEqual(await (await fetch(`${at}/api/config`)).json(), { google: false, google_app: false, apple: false, mail: false, signup: "invite", consent: HEALTH_CONSENT });
    assert.equal((await fetch(`${at}/auth/google`, { redirect: "manual" })).status, 404);
  } finally {
    plain.close();
  }
});

// ---------- deleting an account that has only Google (issue #32 finding 12) ----------

const count = (sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;
const secondsNow = () => Math.floor(Date.now() / 1000);

/** A new account made through Google as `who`, with a meal and a weigh-in. Its id is on the returned browser. */
async function googleOnly(who, name) {
  const phone = browser();
  assert.equal(await phone.google(who), "/?auth=signup");
  const made = await phone("POST", "/api/signup", { name, familyCode: "pancakes", ...BOXES });
  assert.equal(made.status, 201);
  phone.id = made.body.user.id;
  assert.equal((await phone("POST", "/api/meals", meal)).status, 201);
  assert.equal((await phone("PUT", "/api/weights/2026-11-30", { weight_lb: 180 })).status, 200);
  return phone;
}

test("the password route turns away an account with only Google, and deletes nothing", async () => {
  const pat = browser();
  await pat.google("pat");
  const refused = await pat("DELETE", "/api/me", { password: "anything at all" });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "This account has no password. Confirm with Google instead.");
  assert.equal((await pat("GET", "/api/me")).body.user.name, "Pat");
});

test("an account with only Google is deleted by going to Google and back, and everything in it goes", async () => {
  const gail = await googleOnly("gail", "Gail");
  // A half-finished sign-up for the same Google account. It has no user id to cascade from.
  db.prepare(
    "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('t', 'google', 'fake-gail', 'gail@example.com', 'Gail', ?)",
  ).run(secondsNow() + 600);

  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  let back;
  try {
    back = await gail.google("gail", { del: true });
  } finally {
    console.log = log;
  }
  assert.equal(back, "/?auth=deleted");
  assert.equal(gail.lastCallbackClearSiteData, '"cache"', "the browser is told to empty its cache (#235)");
  assert.deepEqual(gail.cookies(), [], "and this browser is signed out");
  assert.equal((await gail("GET", "/api/me")).status, 401);
  for (const table of ["identities", "meals", "weights", "sessions"]) assert.equal(count(`${table} WHERE user_id = ?`, gail.id), 0, table);
  assert.equal(count("users WHERE id = ?", gail.id), 0);
  assert.equal(count("pending_signups WHERE subject = 'fake-gail'"), 0);
  // The log says who by id and when, and nothing else about them.
  assert.equal(said.length, 1);
  assert.match(said[0], new RegExp(`^Account deleted: id ${gail.id} at \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$`));

  // The Google account is a stranger's now: it owes a sign-up, and the new account has a new id.
  const again = browser();
  assert.equal(await again.google("gail"), "/?auth=signup");
  const made = await again("POST", "/api/signup", { name: "Gail", familyCode: "pancakes", ...BOXES });
  assert.ok(made.body.user.id > gail.id);
  assert.deepEqual((await again("GET", "/api/days/2026-11-30")).body.meals, []);
});

test("a deletion is not confirmed by another Google account, another session, another site, or for an admin", async () => {
  const hal = await googleOnly("hal", "Hal");
  const kept = () => count("users WHERE id = ?", hal.id) + count("meals WHERE user_id = ?", hal.id) + count("identities WHERE user_id = ?", hal.id);

  assert.equal(await hal.google("nobody-here", { del: true }), "/?auth=wrongaccount");
  assert.equal(await hal.google("pat", { del: true }), "/?auth=wrongaccount", "another account's Google");
  assert.equal((await hal("GET", "/api/me")).body.user.name, "Hal", "still signed in");

  // Another site cannot start it, whatever the cookie does: the browser's own word on where
  // the request came from is enough. Refused before going to Google.
  const before = sentTo.length;
  for (const headers of [
    { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "https://evil.example" },
    { Origin: "null" }, { Origin: "http://app.example" }, { "Sec-Fetch-Site": "same-origin", Origin: "https://evil.example" },
    { "Sec-Fetch-Site": "none" },
  ]) {
    const refused = await hal("POST", "/auth/google/delete", undefined, headers);
    assert.equal(refused.location, "/?auth=othersite", JSON.stringify(headers));
  }
  assert.equal(sentTo.length, before, "none of them went to Google");
  // From the site itself (PUBLIC_URL's origin here), it starts.
  const fromHere = await hal("POST", "/auth/google/delete", undefined, { "Sec-Fetch-Site": "same-origin", Origin: "https://app.example" });
  assert.ok(fromHere.location.startsWith("https://app.example/auth/google/callback?"), fromHere.location);
  assert.equal(kept(), 3);

  // The session that asked has ended by the time Google answers.
  const started = await hal("POST", "/auth/google/delete");
  const state = new URL(started.location).searchParams.get("state");
  const flow = hal.jar.get("oauth /auth/google");
  await hal("POST", "/api/logout");
  assert.equal((await hal("GET", `/auth/google/callback?code=hal&state=${state}`)).location, "/?auth=notdeleted");
  // Or the browser signed in again meanwhile: a new session is not the one that asked.
  assert.equal(await hal.google("hal"), "/");
  hal.jar.set("oauth /auth/google", flow);
  assert.equal((await hal("GET", `/auth/google/callback?code=hal&state=${state}`)).location, "/?auth=notdeleted");

  // A sign-in planted on the browser, dressed as a deletion, cannot carry the session's mark.
  const attacker = browser();
  const theirs = await attacker("GET", "/auth/google");
  const theirState = new URL(theirs.location).searchParams.get("state");
  const theirFlow = JSON.parse(Buffer.from(attacker.jar.get("oauth /auth/google").value, "base64url").toString());
  for (const del of [true, "x".repeat(64), 1]) {
    const forged = Buffer.from(JSON.stringify({ ...theirFlow, del })).toString("base64url");
    hal.jar.set("oauth /auth/google", { name: "oauth", value: forged, path: "/auth/google" });
    assert.equal((await hal("GET", `/auth/google/callback?code=hal&state=${theirState}`)).location, "/?auth=notdeleted", JSON.stringify(del));
  }

  // An admin cannot delete their own account: refused before Google, and again on the way back.
  setAdmins(db, [hal.id]);
  const trips = sentTo.length;
  assert.equal(await hal.google("hal", { del: true }), "/?auth=admin");
  assert.equal(sentTo.length, trips, "refused before going to Google");
  setAdmins(db, []);
  const asAdmin = await hal("POST", "/auth/google/delete");
  setAdmins(db, [hal.id]);
  const adminState = new URL(asAdmin.location).searchParams.get("state");
  assert.equal((await hal("GET", `/auth/google/callback?code=hal&state=${adminState}`)).location, "/?auth=admin");
  setAdmins(db, []);

  // A password account confirms with its password, and nobody signed in starts nothing.
  const lou = browser();
  await lou("POST", "/api/login", { name: "Lou", password: "longenough" });
  assert.equal(await lou.google("lou", { del: true }), "/?auth=usepassword");
  assert.equal(await browser().google("hal", { del: true }), "/?auth=notdeleted");
  assert.equal(sentTo.length, trips + 1, "only the admin's second try went to Google");

  assert.equal(kept(), 3, "Hal, the meal and the Google link are all still there");
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(await hal.google("hal", { del: true }), "/?auth=deleted");
    // With an Apple account linked too, and nothing here to tell Apple with, the page says how to do it by hand.
    const ivy = await googleOnly("ivy", "Ivy");
    db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('apple', 'apple-ivy', ?, 'ivy@example.com')").run(ivy.id);
    assert.equal(await ivy.google("ivy", { del: true }), "/?auth=deletedapple");
  } finally {
    console.log = log;
  }
  assert.equal(kept(), 0);
});

test("a Google sign-up is counted where deleting the account does not take it back", async () => {
  const own = openDb(":memory:");
  const app = createApp({
    db: own, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google, publicUrl: "https://app.example", signupsPerDay: 1, signupsPerVisitor: 5,
  });
  const s = await new Promise((resolve) => {
    const x = app.listen(0, "127.0.0.1", () => resolve(x));
  });
  const realBase = base;
  base = `http://127.0.0.1:${s.address().port}`;
  try {
    const ann = browser();
    assert.equal(await ann.google("ann"), "/?auth=signup");
    const made = await ann("POST", "/api/signup", { name: "Ann", familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201);
    assert.equal(deleteAccountRows(own, made.body.user.id), true);
    const bea = browser();
    assert.equal(await bea.google("bea"), "/?auth=signup");
    const refused = await bea("POST", "/api/signup", { name: "Bea", familyCode: "pancakes", ...BOXES });
    assert.deepEqual([refused.status, refused.body.error], [429, "Sign-ups are full for today. Try again tomorrow."]);
  } finally {
    base = realBase;
    s.close();
  }
});

test("with no PUBLIC_URL, a deletion starts only from the address the request came to", async () => {
  const own = openDb(":memory:");
  const app = createApp({
    db: own, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", google: fakeGoogle,
  });
  const s = await new Promise((resolve) => {
    const x = app.listen(0, "127.0.0.1", () => resolve(x));
  });
  try {
    const at = `http://127.0.0.1:${s.address().port}`;
    // A signed-in account with only Google, made straight in the database.
    const id = own.prepare("INSERT INTO users (name, pass_hash) VALUES ('Ida', '')").run().lastInsertRowid;
    own.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('google', 'fake-ida', ?)").run(id);
    own.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, 9999999999)").run(sha("ida-token"), id);
    const start = async (origin) =>
      (await fetch(`${at}/auth/google/delete`, { method: "POST", redirect: "manual", headers: { cookie: "sid=ida-token", Origin: origin } }))
        .headers.get("location");
    assert.equal(await start(`http://localhost:${s.address().port}`), "/?auth=othersite", "another host name");
    assert.equal(await start("http://127.0.0.1:1"), "/?auth=othersite", "another port");
    assert.match(await start(at), /^\/auth\/google\/callback\?/, "this address");
  } finally {
    s.close();
  }
});

// ---------- made-up codes carried to Google (issue #81) ----------

/** A way back from Google with a cookie and a state written by hand, as in issue #81. Returns where it sends the browser. */
async function forgedCallback({ code = "junk", del = false } = {}) {
  const state = "s".repeat(43);
  const flow = { state, nonce: "n".repeat(43), verifier: "v".repeat(43), link: false, del };
  const cookie = `oauth=${Buffer.from(JSON.stringify(flow)).toString("base64url")}`;
  const res = await fetch(`${base}/auth/google/callback?code=${code}&state=${state}`, { redirect: "manual", headers: { cookie } });
  return res.headers.get("location");
}

test("made-up codes reach Google's token endpoint at most ten times from one address, even sent at once", async () => {
  let time = Date.parse("2026-12-01T12:00:00Z");
  let tokenCalls = 0;
  // Google holds every call open until each of the eleven has either reached it or been
  // answered without it, so all that reach it are in flight together, whatever the timing.
  let seen = 0;
  let everyOneSeen;
  const allSeen = new Promise((resolve) => (everyOneSeen = resolve));
  const see = () => ++seen === 11 && everyOneSeen();
  let answer;
  const googleAnswers = new Promise((resolve) => (answer = resolve));
  const refusing = {
    authUrl: fakeGoogle.authUrl,
    identify: async () => {
      tokenCalls += 1;
      see();
      await googleAnswers;
      throw new GoogleError("Google refused the code: 400 invalid_grant");
    },
  };
  await ownApp({ google: refusing, now: () => time }, async () => {
    const forged = () => forgedCallback();
    const pending = Array.from({ length: 11 }, () => forged().finally(see));
    let atOnce;
    try {
      await allSeen;
      atOnce = tokenCalls;
    } finally {
      answer(); // Google answers from now on, so nothing is left hanging if the check failed
    }
    assert.equal(atOnce, 10, "ten held open at Google, and the eleventh refused without it");
    const answers = await Promise.all(pending);
    assert.deepEqual(answers.sort(), [...Array(10).fill("/?auth=failed"), "/?auth=toomany"]);
    // Refused before Google from then on. A new sign-in is not sent to Google to be refused on
    // the way back, and the address cannot try passwords either: it is the one count. A
    // deletion is told so on the delete card, by a word of its own.
    assert.equal(await forged(), "/?auth=toomany");
    assert.equal(await forgedCallback({ del: "x".repeat(43) }), "/?auth=toomanydelete");
    assert.equal((await browser()("GET", "/auth/google")).location, "/?auth=toomany");
    assert.equal((await browser()("POST", "/api/login", { name: "anyone", password: "anything" })).status, 429);
    assert.equal(tokenCalls, 10);

    // Fifteen minutes on, the address may try again.
    time += 15 * 60 * 1000 + 1000;
    assert.equal(await forged(), "/?auth=failed");
    assert.equal(tokenCalls, 11);
  });
});

test("Google sign-ins that work are not counted against the address, and do not wipe out failures", async () => {
  await ownApp({}, async () => {
    for (let i = 0; i < 9; i++) assert.equal(await browser().google("broken"), "/?auth=failed");
    // More sign-ins that work than the ten failures that shut an address out.
    for (let i = 0; i < 12; i++) assert.equal(await browser().google(`ok${i}`), "/?auth=signup");
    assert.equal(await browser().google("broken"), "/?auth=failed", "the tenth failure still reaches Google");
    assert.equal(await browser().google("ok12"), "/?auth=toomany", "and then the address waits, whoever it is");
  });
});

// ---------- half-finished sign-ups are swept (issue #84) ----------

test("a half-finished Google sign-up is deleted a minute after it runs out, with no other sign-up", async (t) => {
  // The app's timers run when this test says, by the app's clock, which this test moves.
  t.mock.timers.enable({ apis: ["setInterval"] });
  let time = Date.parse("2026-12-01T12:00:00Z");
  await ownApp({ now: () => time }, async (own) => {
    const left = () => own.prepare("SELECT subject FROM pending_signups ORDER BY subject").all().map((r) => r.subject);
    const lou = browser();
    assert.equal(await lou.google("lou"), "/?auth=signup");
    time += 10 * 60 * 1000;
    assert.equal(await browser().google("max"), "/?auth=signup");
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual(left(), ["fake-lou", "fake-max"], "both have time left");

    time += 5 * 60 * 1000; // Lou's 15 minutes are up; Max has 5 left
    assert.deepEqual(left(), ["fake-lou", "fake-max"], "nothing has swept it yet");
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual(left(), ["fake-max"]);
    assert.equal((await lou("GET", "/api/signup")).status, 410);
  });
});

test("another site making a browser load the way back from Google gets nothing counted", () =>
  ownApp({}, async () => {
    // An image or a frame carries no flow cookie (SameSite=Lax), and a page on another site
    // cannot know the state in a real one: whatever it sends does not match.
    const before = asked.length;
    const theirs = `oauth=${Buffer.from(JSON.stringify({ state: "t".repeat(43), nonce: "n".repeat(43), verifier: "v".repeat(43) })).toString("base64url")}`;
    for (let i = 0; i < 12; i++) {
      for (const headers of [{}, { cookie: theirs }]) {
        const res = await fetch(`${base}/auth/google/callback?code=junk&state=${"s".repeat(43)}`, { redirect: "manual", headers });
        assert.equal(res.headers.get("location"), "/?auth=expired");
      }
    }
    assert.equal(asked.length, before, "Google was never asked");
    assert.match((await browser()("GET", "/auth/google")).location, /^https:\/\/app\.example\/auth\/google\/callback\?/, "and the address is not shut out");
  }));

test("every word the server sends the browser back from Google with is one the page has words for", async () => {
  // Every file of the server, not only app.js, so the calls are found wherever the routes that
  // make them are kept.
  const serverDir = new URL("../server/", import.meta.url);
  const files = (await readdir(serverDir, { recursive: true })).map((n) => String(n).replaceAll("\\", "/")).filter((n) => /\.[cm]?js$/.test(n)).sort();
  const page = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  // Every call to backToApp, read up to its closing bracket. Each must name its word or words
  // as literals ("word", or a condition choosing between two), so none can pass unseen.
  const sent = new Set();
  for (const file of files) {
    const server = await readFile(new URL(file, serverDir), "utf8");
    for (let at = server.indexOf("backToApp("); at >= 0; at = server.indexOf("backToApp(", at + 1)) {
      let end = at + "backToApp(".length;
      for (let depth = 1; depth > 0; end++) depth += server[end] === "(" ? 1 : server[end] === ")" ? -1 : 0;
      const call = server.slice(at, end);
      const words = /^backToApp\(res, (?:[^"]+ \? )?"(\w*)"(?: : "(\w*)")?\)$/.exec(call);
      assert.ok(words, `server/${file}: ${call}: name the word as a literal, so this test can see it`);
      for (const word of words.slice(1)) if (word) sent.add(word);
    }
  }
  const start = page.indexOf("const AUTH_WORDS = {");
  assert.ok(start >= 0, "AUTH_WORDS is where this test looks for it in public/app.js");
  const known = new Set([...page.slice(start, page.indexOf("\n};", start)).matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]));
  sent.delete("signup"); // the page asks for a name instead
  for (const word of ["taken", "linked", "toomany", "toomanydelete", "linkothersite"]) assert.ok(sent.has(word), `${word} was found`);
  for (const word of sent) assert.ok(known.has(word), `the page has no words for ?auth=${word}`);
});

// ---------- google.js itself, with Google's two endpoints stubbed ----------

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const NOW = Date.parse("2026-11-30T12:00:00Z");
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(claims = {}, { key = privateKey, header = {} } = {}) {
  const head = b64({ alg: "RS256", kid: "key-1", typ: "JWT", ...header });
  const payload = b64({
    iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "1234567890", exp: NOW / 1000 + 3600,
    nonce: "the-nonce", email: "pat@example.com", email_verified: true, name: "Pat Example", given_name: "Pat",
    ...claims,
  });
  const signature = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${payload}`), key).toString("base64url");
  return `${head}.${payload}.${signature}`;
}

/** A Google that answers the token exchange with `token`, and keeps what it was sent. */
function googleWith(token, { status = 200 } = {}) {
  const calls = [];
  const fetchStub = async (url, options = {}) => {
    calls.push({ url, body: options.body ? Object.fromEntries(options.body) : null });
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" }] });
    }
    return Response.json(
      status === 200
        ? { id_token: token, access_token: "unused" }
        : { error: "invalid_grant", error_description: "Bad Request for the-code", access_token: "leaked-token" },
      { status },
    );
  };
  const g = makeGoogle({ clientId: CLIENT_ID, clientSecret: "the-secret", fetch: fetchStub, now: () => NOW });
  return { calls, identify: () => g.identify({ code: "the-code", verifier: "the-verifier", nonce: "the-nonce", redirectUri: "https://app.example/auth/google/callback" }) };
}

test("the address people are sent to asks Google for an ID token, bound to this sign-in", () => {
  const g = makeGoogle({ clientId: CLIENT_ID, clientSecret: "the-secret" });
  const url = new URL(g.authUrl({ state: "s", nonce: "n", verifier: "v", redirectUri: "https://app.example/auth/google/callback" }));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const q = Object.fromEntries(url.searchParams);
  assert.deepEqual(q, {
    client_id: CLIENT_ID, response_type: "code", scope: "openid email profile",
    redirect_uri: "https://app.example/auth/google/callback", state: "s", nonce: "n",
    code_challenge: pkceChallenge("v"), code_challenge_method: "S256", prompt: "select_account",
  });
  assert.ok(!url.href.includes("the-secret"), "the client secret never goes through the browser");
  // RFC 7636, appendix B.
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("a good ID token becomes the person's Google id, email and first name", async () => {
  const g = googleWith(idToken());
  assert.deepEqual(await g.identify(), { subject: "1234567890", email: "pat@example.com", name: "Pat" });
  const exchange = g.calls.find((c) => c.url === "https://oauth2.googleapis.com/token");
  assert.deepEqual(exchange.body, {
    code: "the-code", client_id: CLIENT_ID, client_secret: "the-secret",
    redirect_uri: "https://app.example/auth/google/callback", grant_type: "authorization_code", code_verifier: "the-verifier",
  });
  // Google's shorter issuer is accepted too, and a token without profile claims still names someone.
  const bare = googleWith(idToken({ iss: "accounts.google.com", email: undefined, name: undefined, given_name: undefined }));
  assert.deepEqual(await bare.identify(), { subject: "1234567890", email: "", name: "" });
});

test("an ID token that is forged, for another app, old, or from another sign-in is refused", async () => {
  const refused = async (token, why) => {
    await assert.rejects(googleWith(token).identify(), (err) => err instanceof GoogleError && why.test(err.message), String(why));
  };
  await refused(idToken({}, { key: stranger.privateKey }), /signature is wrong/);
  await refused(idToken({ iss: "https://accounts.example.com" }), /not from Google/);
  await refused(idToken({ aud: "someone-else.apps.googleusercontent.com" }), /another app/);
  await refused(idToken({ exp: NOW / 1000 - 1 }), /expired/);
  await refused(idToken({ nonce: "another-nonce" }), /another sign-in/);
  await refused(idToken({ nonce: undefined }), /another sign-in/);
  await refused(idToken({ sub: "" }), /names nobody/);
  await refused(idToken({}, { header: { kid: "key-2" } }), /does not list/);
  await refused("not-a-token", /no ID token/);

  // A token that picks its own algorithm: unsigned, or signed with the public key as an HMAC secret.
  const [, payload] = idToken().split(".");
  await refused(`${b64({ alg: "none", kid: "key-1" })}.${payload}.`, /not RS256/);
  const hsHead = b64({ alg: "HS256", kid: "key-1" });
  const hmac = crypto.createHmac("sha256", publicKey.export({ type: "spki", format: "pem" })).update(`${hsHead}.${payload}`).digest("base64url");
  await refused(`${hsHead}.${payload}.${hmac}`, /not RS256/);

  // A payload changed after signing.
  const [head, , signature] = idToken().split(".");
  const [, otherPayload] = idToken({ sub: "someone-else" }).split(".");
  await refused(`${head}.${otherPayload}.${signature}`, /signature is wrong/);
});

test("a code Google refuses fails, and the error keeps none of Google's reply but its short code", async () => {
  await assert.rejects(googleWith(idToken(), { status: 400 }).identify(), (err) => {
    assert.equal(err.message, "Google refused the code: 400 invalid_grant");
    assert.equal(err.outage, false, "what a made-up code comes to, so it counts against the visitor");
    return true;
  });
});

test("the second half of a Google sign-up is capped too, by the day and by the visitor", async () => {
  // A small app of its own. Every call here comes from one address, so the two caps are
  // tried one at a time.
  const realBase = base;
  const small = async (options, run) => {
    const own = createApp({
      db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
      readLabel: fakeLabelReader, familyCode: "pancakes", google, publicUrl: "https://app.example", ...options,
    });
    const s = await new Promise((resolve) => {
      const x = own.listen(0, "127.0.0.1", () => resolve(x));
    });
    base = `http://127.0.0.1:${s.address().port}`;
    try {
      await run();
    } finally {
      base = realBase;
      s.close();
    }
  };
  const join = async (who, name, code = "pancakes") => {
    const phone = browser();
    assert.equal(await phone.google(who), "/?auth=signup");
    return phone("POST", "/api/signup", { name, familyCode: code, ...BOXES });
  };

  await small({ signupsPerDay: 1, signupsPerVisitor: 5 }, async () => {
    assert.equal((await join("ann", "Ann")).status, 201);
    const full = await join("bea", "Bea");
    assert.equal(full.status, 429);
    assert.equal(full.body.error, "Sign-ups are full for today. Try again tomorrow.");
    assert.equal((await join("cy", "Cy", "nope")).status, 403, "a wrong code is told nothing about the cap");
  });
  await small({ signupsPerDay: 5, signupsPerVisitor: 1 }, async () => {
    assert.equal((await join("dee", "Dee")).status, 201);
    const same = await join("eve", "Eve");
    assert.equal(same.status, 429);
    assert.equal(same.body.error, "This network has made as many accounts as it can today. Try again tomorrow.");
  });
});

// ---------- Google's own trouble is not counted against the person ----------

test("a failure that is Google's own leaves the visitor's count where it was; a code Google refuses does not", () => {
  // The real google.js, with Google's two endpoints stubbed. `mode` says what Google does.
  let mode;
  const KEYS = "https://www.googleapis.com/oauth2/v3/certs";
  const fetchStub = async (url) => {
    if (mode === "unreachable" || (mode === "keys unreachable" && url === KEYS)) throw new TypeError("fetch failed");
    if (mode === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (url === KEYS) {
      if (mode === "keys down") return new Response("<html>busy</html>", { status: 503 });
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" }] });
    }
    if (mode === "refused") return Response.json({ error: "invalid_grant" }, { status: 400 });
    if (mode === "down") return new Response("<html>busy</html>", { status: 503 });
    if (mode === "unreadable") return new Response("not json", { status: 200 });
    // Google vouches with an ID token: one for another sign-in (its nonce is not the cookie's).
    return Response.json({ id_token: idToken() });
  };
  const real = makeGoogle({ clientId: CLIENT_ID, clientSecret: "the-secret", fetch: fetchStub, now: () => NOW });

  return ownApp({ google: real }, async () => {
    mode = "refused";
    for (let i = 0; i < 5; i++) assert.equal(await forgedCallback(), "/?auth=failed");
    // Google down, slow, failing, or its keys unreadable: 18 more failures, none counted.
    for (mode of ["unreachable", "timeout", "down", "unreadable", "keys down", "keys unreachable"]) {
      for (let i = 0; i < 3; i++) assert.equal(await forgedCallback(), "/?auth=failed", mode);
    }
    // An ID token that is not for this sign-in counts, like a refused code.
    mode = "wrong nonce";
    for (let i = 0; i < 4; i++) assert.equal(await forgedCallback(), "/?auth=failed");
    mode = "refused";
    assert.equal(await forgedCallback(), "/?auth=failed", "the tenth that counts still reaches Google");
    assert.equal(await forgedCallback(), "/?auth=toomany");
  });
});

// Issue #133: the two Google cookies are named and set like the session cookie.
test("on an https site the Google cookies are __Host- cookies; over plain http they keep their names and paths", async () => {
  await ownApp({ secureCookies: true }, async () => {
    const phone = browser();
    const raw = await fetch(`${base}/auth/google`, { redirect: "manual" });
    const [flow] = raw.headers.getSetCookie();
    assert.match(flow, /^__Host-oauth=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    assert.ok(!/Domain=/i.test(flow));
    assert.equal(await phone.google("flo"), "/?auth=signup");
    assert.deepEqual(phone.cookies(), ["__Host-signup"]);
    const signup = phone.jar.get("__Host-signup /");
    assert.ok(signup, "set on Path=/");
  });
  await ownApp({}, async () => {
    const phone = browser();
    assert.equal(await phone.google("flo"), "/?auth=signup");
    assert.deepEqual([...phone.jar.keys()], ["signup /api/signup"]);
  });
});

test("on an https site a plain-named Google cookie is not accepted, and the real flow still works", async () => {
  await ownApp({ secureCookies: true }, async (own) => {
    // A flow planted under the old, plantable name is no flow.
    const attacker = browser();
    await attacker("GET", "/auth/google");
    const theirs = attacker.jar.get("__Host-oauth /").value;
    const flow = JSON.parse(Buffer.from(theirs, "base64url").toString());
    const victim = browser();
    victim.jar.set("oauth /auth/google", { name: "oauth", value: theirs, path: "/auth/google" });
    const planted = await victim("GET", `/auth/google/callback?${new URLSearchParams({ code: "mallory", state: flow.state })}`);
    assert.equal(planted.location, "/?auth=expired");
    assert.equal(own.prepare("SELECT COUNT(*) AS n FROM pending_signups").get().n, 0);

    // A sign-up token planted under the old name is no pending sign-up.
    const owner = browser();
    assert.equal(await owner.google("olive"), "/?auth=signup");
    const token = owner.jar.get("__Host-signup /").value;
    const thief = browser();
    thief.jar.set("signup /api/signup", { name: "signup", value: token, path: "/api/signup" });
    assert.equal((await thief("GET", "/api/signup")).status, 410);
    // The same browser holding it under the real name is fine.
    assert.equal((await owner("GET", "/api/signup")).status, 200);

    // Sign-up, sign-out, sign-in and linking all work through the renamed cookies.
    assert.equal((await owner("POST", "/api/signup", { name: "Olive", familyCode: "pancakes", ...BOXES })).status, 201);
    assert.deepEqual(owner.cookies(), ["__Host-sid", "__Host-was-in"]);
    assert.equal(await owner.google("olive"), "/");
    const pw = browser();
    await pw("POST", "/api/register", { name: "Pw", password: "longenough", familyCode: "pancakes", ...BOXES });
    assert.equal(await pw.google("pwgoogle", { link: true }), "/?auth=linked");
    assert.deepEqual(pw.cookies(), ["__Host-sid", "__Host-was-in"], "the flow cookie is cleared again");
  });
});

test("a Google sign-in ends the session its browser already held", async () => {
  await ownApp({}, async (own) => {
    const phone = browser();
    await phone("POST", "/api/register", { name: "Gus", password: "longenough", familyCode: "pancakes", ...BOXES });
    const old = phone.jar.get("sid /").value;
    const other = browser();
    await other("POST", "/api/login", { name: "Gus", password: "longenough" });
    // Gus links Google, then signs in with it from the first browser: that browser's old session is replaced.
    assert.equal(await phone.google("gus", { link: true }), "/?auth=linked");
    assert.equal(await phone.google("gus"), "/");
    assert.notEqual(phone.jar.get("sid /").value, old);
    assert.equal(own.prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?").get(sha(old)).n, 0);
    assert.equal((await other("GET", "/api/me")).status, 200, "the other browser's session is untouched");
  });
});

test("the ad tag reaches a Google sign-up, and a bad one is dropped without failing it (issue #58)", async () => {
  const tagOf = (name) => db.prepare("SELECT signup_tag FROM users WHERE name = ?").get(name).signup_tag;
  const quinn = browser();
  assert.equal(await quinn.google("quinn"), "/?auth=signup");
  const ok = await quinn("POST", "/api/signup", { name: "Quinn Tagged", familyCode: "pancakes", ...BOXES, tag: "Reddit|spring|ad-a" });
  assert.equal(ok.status, 201);
  assert.equal(tagOf("Quinn Tagged"), "reddit|spring|ad-a", "stored lower-cased");

  const rae = browser();
  assert.equal(await rae.google("rae"), "/?auth=signup");
  const bad = await rae("POST", "/api/signup", { name: "Rae Hostile", familyCode: "pancakes", ...BOXES, tag: "<script>alert(1)</script>" });
  assert.equal(bad.status, 201, "a bad tag never fails the sign-up");
  assert.equal(tagOf("Rae Hostile"), null);

  const sol = browser();
  assert.equal(await sol.google("sol"), "/?auth=signup");
  assert.equal((await sol("POST", "/api/signup", { name: "Sol None", familyCode: "pancakes", ...BOXES })).status, 201);
  assert.equal(tagOf("Sol None"), null, "no tag, no value");
});
