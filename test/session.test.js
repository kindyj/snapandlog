// Sessions (issue #32 finding 11): how long a sign-in lasts, the name and attributes of its
// cookie, the move from the old cookie name, and signing out everywhere.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { sha } from "../server/auth.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const DAYS_30 = 30 * 86400;

/** A server of its own. `secure` sets it up as the live site is: https cookies, one trusted proxy. */
async function site(secure, run, limits = {}) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", secureCookies: secure, signupsPerDay: 1000, signupsPerVisitor: 1000, limits,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let made = 0;
  /** One request, with exactly the cookies given. Answers the status, the body and every Set-Cookie line. */
  const ask = async (method, url, { cookie = "", body } = {}) => {
    const headers = { "X-Forwarded-For": `10.1.0.${(made++ % 250) + 1}` };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json(), set: res.headers.getSetCookie(), csd: res.headers.get("clear-site-data"), cc: res.headers.get("cache-control") };
  };
  /** Signs a new person up. Answers their id and their session cookie as `name=value`. */
  const signUp = async (name) => {
    const res = await ask("POST", "/api/register", { body: { name, password: "longenough", familyCode: "pancakes", ...BOXES } });
    assert.equal(res.status, 201);
    return { id: res.body.user.id, set: res.set, cookie: res.set.find((c) => /^(__Host-)?sid=[^;]/.test(c)).split(";")[0] };
  };
  /** A session put straight in the database, as one made before the cookie was renamed. */
  const oldSession = (userId, token, secondsLeft) =>
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(sha(token), userId, Math.floor(Date.now() / 1000) + secondsLeft);
  const quiet = console.log;
  console.log = () => {}; // the server says once how it told visitors apart
  try {
    await run({ db, ask, signUp, oldSession, base });
  } finally {
    console.log = quiet;
    server.close();
  }
}

const maxAge = (line) => Number(/Max-Age=(\d+)/.exec(line)[1]);

test("over https the session cookie is __Host-sid, for this host only, and lasts 30 days", async () => {
  await site(true, async ({ db, signUp }) => {
    const before = Math.floor(Date.now() / 1000);
    const ann = await signUp("Ann");
    const line = ann.set.find((c) => c.startsWith("__Host-sid="));
    assert.ok(line, ann.set.join(" | "));
    // What a browser demands of the prefix: Secure, Path=/ and no Domain. Without all three it drops the cookie.
    assert.match(line, /^__Host-sid=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
    assert.ok(!ann.set.some((c) => c.startsWith("sid=")), "no cookie under the old name");
    // The server ends it, not the cookie: the row says when.
    const { expires_at: expires } = db.prepare("SELECT expires_at FROM sessions WHERE user_id = ?").get(ann.id);
    assert.ok(expires >= before + DAYS_30 && expires <= before + DAYS_30 + 60, String(expires - before));
  });
});

test("over plain http the cookie keeps the bare name, and the prefixed name is not a session", async () => {
  await site(false, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    assert.match(ann.cookie, /^sid=/);
    assert.ok(!ann.set.some((c) => /Secure/.test(c)));
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 200);
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie.replace("sid=", "__Host-sid=") })).status, 401);
  });
});

test("a session ends when its time is up, whatever cookie the browser still sends", async () => {
  await site(true, async ({ db, ask, signUp }) => {
    const ann = await signUp("Ann");
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 200);
    db.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?").run(Math.floor(Date.now() / 1000), ann.id);
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 401);
  });
});

test("over https a bare sid is no session, even for a real one, and nothing is moved or set (issue #148)", async () => {
  await site(true, async ({ db, ask, signUp, oldSession }) => {
    const ann = await signUp("Ann");
    oldSession(ann.id, "planted", 5 * 86400);
    // Someone able to plant a cookie plants a session of their own as `sid`.
    const signedOut = await ask("GET", "/api/me", { cookie: "sid=planted" });
    assert.equal(signedOut.status, 401);
    assert.deepEqual(signedOut.set, [], "no __Host-sid is made from it");
    assert.equal((await ask("GET", "/api/days/2026-11-30", { cookie: "sid=planted" })).status, 401);
    assert.equal((await ask("GET", "/api/me", { cookie: "__Host-sid=planted" })).status, 200, "the same token under the real name is a session");
    // The marks used by linking and deleting come from the same name.
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?").get(sha("planted")).n, 1, "reading it ends nothing");
  });
});

test("over plain http the bare name is the session, and the prefixed name is not", async () => {
  await site(false, async ({ ask, signUp, oldSession }) => {
    const ann = await signUp("Ann");
    oldSession(ann.id, "plain", 86400);
    assert.equal((await ask("GET", "/api/me", { cookie: "sid=plain" })).status, 200);
    assert.equal((await ask("GET", "/api/me", { cookie: "__Host-sid=plain" })).status, 401);
  });
});

test("the new cookie decides who is signed in when a browser sends both", async () => {
  await site(true, async ({ ask, signUp, oldSession }) => {
    const ann = await signUp("Ann");
    const bob = await signUp("Bob");
    oldSession(bob.id, "bobs-old", 86400);
    const both = await ask("GET", "/api/me", { cookie: `sid=bobs-old; ${ann.cookie}` });
    assert.equal(both.body.user.name, "Ann");
    assert.equal((await ask("GET", "/api/me", { cookie: "sid=bobs-old; __Host-sid=made-up" })).status, 401);
  });
});

test("a planted sid cannot sign a visitor back in after they sign out", async () => {
  await site(true, async ({ ask, signUp, oldSession }) => {
    const mallory = await signUp("Mallory");
    oldSession(mallory.id, "malloryplant", 20 * 86400);
    const visitor = await signUp("Vic");
    const planted = `sid=malloryplant; ${visitor.cookie}`;
    assert.equal((await ask("GET", "/api/me", { cookie: planted })).body.user.name, "Vic");
    await ask("POST", "/api/logout", { cookie: planted });
    // Signed out, with the planted cookie still in the browser: nobody.
    assert.equal((await ask("GET", "/api/me", { cookie: "sid=malloryplant" })).status, 401);
  });
});

test("signing out or in over https also removes the old cookie", async () => {
  await site(true, async ({ db, ask, signUp, oldSession }) => {
    const ann = await signUp("Ann");
    oldSession(ann.id, "from-before", 86400);
    const again = await ask("POST", "/api/login", { cookie: "sid=from-before", body: { name: "Ann", password: "longenough" } });
    assert.equal(again.status, 200);
    assert.ok(again.set.some((c) => /^sid=; .*Max-Age=0; Secure$/.test(c)), again.set.join(" | "));

    const out = await ask("POST", "/api/logout", { cookie: "sid=from-before" });
    assert.ok(out.set.some((c) => /^__Host-sid=; Path=\/; .*Max-Age=0; Secure$/.test(c)), out.set.join(" | "));
    assert.ok(out.set.some((c) => /^sid=; Path=\/; .*Max-Age=0; Secure$/.test(c)), out.set.join(" | "));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?").get(sha("from-before")).n, 0);
    assert.equal((await ask("GET", "/api/me", { cookie: "sid=from-before" })).status, 401);
  });
});

test("Sign out everywhere ends every session of the person, and nobody else's", async () => {
  await site(true, async ({ db, ask, signUp }) => {
    const phone = await signUp("Ann");
    const laptopSignIn = await ask("POST", "/api/login", { body: { name: "Ann", password: "longenough" } });
    const laptop = laptopSignIn.set.find((c) => c.startsWith("__Host-sid=")).split(";")[0];
    const bob = await signUp("Bob");
    assert.notEqual(phone.cookie, laptop);

    assert.equal((await ask("POST", "/api/logout/all")).status, 401, "it needs a sign-in");

    const out = await ask("POST", "/api/logout/all", { cookie: phone.cookie });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { ok: true, ended: 2 });
    assert.ok(out.set.some((c) => /^__Host-sid=; Path=\/; .*Max-Age=0; Secure$/.test(c)), out.set.join(" | "));

    assert.equal((await ask("GET", "/api/me", { cookie: phone.cookie })).status, 401, "this browser");
    assert.equal((await ask("GET", "/api/me", { cookie: laptop })).status, 401, "the other browser");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(phone.id).n, 0);
    assert.equal((await ask("GET", "/api/me", { cookie: bob.cookie })).status, 200, "another person stays signed in");

    // And the person can sign straight back in.
    assert.equal((await ask("POST", "/api/login", { body: { name: "Ann", password: "longenough" } })).status, 200);
  });
});

// Issue #6: a browser never holds two sessions, and sign-out clears with the attributes it set with.
test("signing in again ends the session the browser presented, and nobody else's", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ db, ask, signUp }) => {
      const sessions = (id) => db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(id).n;
      const ann = await signUp("Ann");
      const bob = await signUp("Bob");
      const again = await ask("POST", "/api/login", { cookie: ann.cookie, body: { name: "Ann", password: "longenough" } });
      assert.equal(again.status, 200);
      assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 401, "the old session is gone");
      assert.equal(sessions(ann.id), 1, "the new one only");
      assert.equal(sessions(bob.id), 1);
      // Bob signing in while holding Ann's old cookie (now no session) ends nothing of Ann's new one.
      const fresh = again.set.find((c) => /^(__Host-)?sid=[^;]/.test(c)).split(";")[0];
      const bobAgain = await ask("POST", "/api/login", { cookie: "sid=made-up", body: { name: "Bob", password: "longenough" } });
      assert.equal(bobAgain.status, 200);
      assert.equal((await ask("GET", "/api/me", { cookie: fresh })).status, 200);
      // A cookie in the other mode's name is no session here, so it ends nothing.
      assert.equal(sessions(bob.id), 2);
      // Signing up from a browser that holds a session ends that one too.
      const third = await ask("POST", "/api/register", { cookie: fresh, body: { name: "Cy", password: "longenough", familyCode: "pancakes", ...BOXES } });
      assert.equal(third.status, 201);
      assert.equal((await ask("GET", "/api/me", { cookie: fresh })).status, 401);
    });
  }
});

test("over https signing in ends the sessions held under both cookie names", async () => {
  await site(true, async ({ db, ask, signUp, oldSession }) => {
    const ann = await signUp("Ann");
    oldSession(ann.id, "from-before", 86400);
    const again = await ask("POST", "/api/login", { cookie: `${ann.cookie}; sid=from-before`, body: { name: "Ann", password: "longenough" } });
    assert.equal(again.status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(ann.id).n, 1);
  });
});

test("every clear of the session cookie carries the attributes it was set with, in both modes", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    const out = await ask("POST", "/api/logout", { cookie: ann.cookie });
    assert.ok(out.set.includes("__Host-sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), out.set.join(" | "));
    assert.ok(out.set.includes("sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), out.set.join(" | "));
    assert.ok(out.set.includes("__Host-signup=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), out.set.join(" | "));
    // The old bare name goes with the attributes it was set with: its own path, not Path=/.
    assert.ok(out.set.includes("signup=; Path=/api/signup; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), out.set.join(" | "));
    const bob = await signUp("Bob");
    const all = await ask("POST", "/api/logout/all", { cookie: bob.cookie });
    assert.ok(all.set.includes("__Host-sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), all.set.join(" | "));
    assert.ok(all.set.includes("__Host-signup=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), all.set.join(" | "));
  });
  await site(false, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    const out = await ask("POST", "/api/logout", { cookie: ann.cookie });
    assert.ok(out.set.includes("sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"), out.set.join(" | "));
    assert.ok(out.set.includes("signup=; Path=/api/signup; HttpOnly; SameSite=Lax; Max-Age=0"), out.set.join(" | "));
    assert.ok(!out.set.some((c) => /Secure|__Host/.test(c)), out.set.join(" | "));
  });
});

test("a wrong password leaves the browser's own session working", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    const wrong = await ask("POST", "/api/login", { cookie: ann.cookie, body: { name: "Ann", password: "not-the-password" } });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.set, []);
    assert.equal((await ask("GET", "/api/me", { cookie: ann.cookie })).status, 200);
  });
});

test("signing out deletes the half-finished Google sign-up the browser holds, at once", async () => {
  await site(true, async ({ db, ask, signUp }) => {
    const ann = await signUp("Ann");
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', 's', 'e@x', 'n', ?)")
      .run(sha("pending-token"), Math.floor(Date.now() / 1000) + 900);
    db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', 't', 'f@x', 'n', ?)")
      .run(sha("someone-elses"), Math.floor(Date.now() / 1000) + 900);
    await ask("POST", "/api/logout", { cookie: `${ann.cookie}; __Host-signup=pending-token` });
    const left = db.prepare("SELECT token_hash FROM pending_signups").all().map((r) => r.token_hash);
    assert.deepEqual(left, [sha("someone-elses")]);
  });
});

test("a visitor carrying a planted sid who signs in or signs up gets their own session and ends only the planter's", async () => {
  await site(true, async ({ db, ask, signUp, oldSession }) => {
    const mallory = await signUp("Mallory");
    const vic = await signUp("Vic");
    const rows = (id) => db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(id).n;
    const malloryRows = rows(mallory.id);
    oldSession(mallory.id, "malloryplant", 20 * 86400);
    assert.equal(rows(mallory.id), malloryRows + 1);

    const login = await ask("POST", "/api/login", { cookie: "sid=malloryplant", body: { name: "Vic", password: "longenough" } });
    assert.equal(login.status, 200);
    const mine = login.set.find((c) => /^__Host-sid=[^;]/.test(c)).split(";")[0];
    assert.equal((await ask("GET", "/api/me", { cookie: mine })).body.user.name, "Vic");
    assert.equal((await ask("GET", "/api/me", { cookie: `sid=malloryplant; ${mine}` })).body.user.name, "Vic");
    assert.equal(rows(mallory.id), malloryRows, "only the planted row of the planter is ended");
    assert.equal((await ask("GET", "/api/me", { cookie: mallory.cookie })).status, 200, "the planter's own browser stays signed in");
    assert.equal((await ask("GET", "/api/me", { cookie: vic.cookie })).status, 200, "the visitor's other browser stays signed in");

    oldSession(mallory.id, "malloryplant2", 20 * 86400);
    const joined = await ask("POST", "/api/register", { cookie: "sid=malloryplant2", body: { name: "Newcomer", password: "longenough", familyCode: "pancakes", ...BOXES } });
    assert.equal(joined.status, 201);
    assert.equal(joined.body.user.name, "Newcomer");
    const theirs = joined.set.find((c) => /^__Host-sid=[^;]/.test(c)).split(";")[0];
    assert.equal((await ask("GET", "/api/me", { cookie: theirs })).body.user.name, "Newcomer");
    assert.equal(rows(mallory.id), malloryRows);
  });
});

// Issue #239: a browser signed out from somewhere else is told to empty its cache on its next call.
test("a session cookie that names no live session gets Clear-Site-Data and the cookie cleared, once", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ db, ask, signUp }) => {
      const name = secure ? "__Host-sid" : "sid";
      const gone = new RegExp(`^${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}$`);
      const ann = await signUp("Ann");
      const live = await ask("GET", "/api/me", { cookie: ann.cookie });
      assert.equal(live.status, 200);
      assert.equal(live.csd, null, "a live session is not asked to empty anything");

      const dead = async (what, cookie) => {
        for (const [method, url] of [["GET", "/api/me"], ["GET", "/api/meals/1/thumb?v=x"], ["POST", "/api/meals"]]) {
          const res = await ask(method, url, { cookie, body: method === "POST" ? {} : undefined });
          assert.equal(res.status, 401, `${what} ${url}`);
          assert.equal(res.csd, '"cache"', `${what} ${url}`);
          assert.ok(res.set.some((c) => gone.test(c)), `${what} ${url}: ${res.set.join(" | ")}`);
        }
      };

      // Signed out everywhere from another device.
      const laptop = (await ask("POST", "/api/login", { body: { name: "Ann", password: "longenough" } })).set
        .find((c) => c.startsWith(`${name}=`)).split(";")[0];
      assert.equal((await ask("POST", "/api/logout/all", { cookie: laptop })).status, 200);
      await dead("signed out everywhere", ann.cookie);

      // Expired on the server while the cookie is still sent (a real browser's cookie runs out
      // with the session and is not sent; see #241).
      const bob = await signUp("Bob");
      db.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?").run(Math.floor(Date.now() / 1000) - 1, bob.id);
      await dead("expired", bob.cookie);

      // Account deleted elsewhere.
      const cy = await signUp("Cy");
      db.prepare("DELETE FROM users WHERE id = ?").run(cy.id);
      await dead("deleted", cy.cookie);

      // Evicted by the session cap (the oldest row removed, as startSession does).
      const di = await signUp("Di");
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(di.id);
      await dead("evicted", di.cookie);

      // A forged or malformed value names no session either, and the cookie is cleared too.
      await dead("forged", `${name}=${"a".repeat(43)}`);
      await dead("malformed", `${name}=%%not-a-token`);
    });
  }
});

test("no Clear-Site-Data without a session cookie, on a 401 or a wrong password", async () => {
  await site(true, async ({ ask, signUp }) => {
    await signUp("Ann");
    for (const cookie of ["", "theme=dark", "sid=" + "a".repeat(43)]) {
      const res = await ask("GET", "/api/me", { cookie });
      assert.equal(res.status, 401);
      assert.equal(res.csd, null, `cookie "${cookie}"`);
      assert.deepEqual(res.set, [], `cookie "${cookie}"`);
    }
    const wrong = await ask("POST", "/api/login", { body: { name: "Ann", password: "not the password" } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.csd, null);
    assert.deepEqual(wrong.set, []);
  });
});

test("a browser that was told to clear carries no cookie next, so it is not told again", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    await ask("POST", "/api/logout/all", { cookie: ann.cookie });
    const first = await ask("GET", "/api/me", { cookie: ann.cookie });
    assert.equal(first.csd, '"cache"');
    // The browser now drops the cookie (Max-Age=0), so the next call has none.
    assert.equal((await ask("GET", "/api/me")).csd, null);
  });
});

// Issue #239, review of PR #240: what sits before the check, what the 401 looks like, the real cap.
test("routes before the session check send no Clear-Site-Data and clear nothing for a dead cookie, and sign-in and sign-up still land", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ ask }) => {
      const name = secure ? "__Host-sid" : "sid";
      const dead = `${name}=${"d".repeat(43)}`;
      for (const url of ["/api/version", "/api/config"]) {
        const res = await ask("GET", url, { cookie: dead });
        assert.equal(res.status, 200, url);
        assert.equal(res.csd, null, url);
        assert.deepEqual(res.set, [], url);
      }
      const reg = await ask("POST", "/api/register", { cookie: dead, body: { name: "Ann", password: "longenough", familyCode: "pancakes", ...BOXES } });
      assert.equal(reg.status, 201);
      assert.equal(reg.csd, null);
      const fresh = reg.set.find((c) => c.startsWith(`${name}=`) && !/Max-Age=0/.test(c)).split(";")[0];
      assert.equal((await ask("GET", "/api/me", { cookie: fresh })).status, 200, "signed in after sign-up");
      const login = await ask("POST", "/api/login", { cookie: dead, body: { name: "Ann", password: "longenough" } });
      assert.equal(login.status, 200);
      assert.equal(login.csd, null);
      assert.ok(!login.set.some((c) => c.startsWith(`${name}=;`)), login.set.join(" | "));
    });
  }
});

test("a forged and an expired cookie get the same answer, and the 401 is never kept by a browser", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ db, ask, signUp }) => {
      const name = secure ? "__Host-sid" : "sid";
      const ann = await signUp("Ann");
      db.prepare("UPDATE sessions SET expires_at = 1").run();
      const expired = await ask("GET", "/api/me", { cookie: ann.cookie });
      const forged = await ask("GET", "/api/me", { cookie: `${name}=${"z".repeat(43)}` });
      assert.deepEqual(expired, forged);
      assert.equal(expired.status, 401);
      assert.equal(expired.cc, "no-store");
      const thumb = await ask("GET", "/api/meals/1/thumb?v=x", { cookie: ann.cookie });
      assert.equal(thumb.status, 401);
      assert.equal(thumb.cc, "no-store");
    });
  }
});

test("over http a __Host-sid, and over either an empty session value, get neither the header nor a clear", async () => {
  await site(false, async ({ ask }) => {
    for (const cookie of ["", `__Host-sid=${"a".repeat(43)}`, "sid="]) {
      const res = await ask("GET", "/api/me", { cookie });
      assert.equal(res.status, 401);
      assert.equal(res.csd, null, cookie);
      assert.deepEqual(res.set, [], cookie);
    }
  });
  await site(true, async ({ ask }) => {
    const res = await ask("GET", "/api/me", { cookie: "__Host-sid=" });
    assert.equal(res.status, 401);
    assert.equal(res.csd, null);
    assert.deepEqual(res.set, []);
  });
});

test("a live __Host-sid with a bare sid beside it is not touched", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    for (const cookie of [`sid=garbage; ${ann.cookie}; __Host-was-in=1`, `${ann.cookie}; sid=garbage; __Host-was-in=1`]) {
      const res = await ask("GET", "/api/me", { cookie });
      assert.equal(res.status, 200, cookie);
      assert.equal(res.csd, null);
      assert.deepEqual(res.set, []);
    }
  });
});

test("the session cap really evicts, and the evicted browser is told once", async () => {
  await site(true, async ({ ask, signUp }) => {
    const first = await signUp("Ann");
    for (let i = 0; i < 2; i++) {
      assert.equal((await ask("POST", "/api/login", { body: { name: "Ann", password: "longenough" } })).status, 200);
    }
    const res = await ask("GET", "/api/me", { cookie: first.cookie });
    assert.equal(res.status, 401);
    assert.equal(res.csd, '"cache"');
    assert.equal((await ask("GET", "/api/me")).csd, null, "and with the cookie gone, not again");
  }, { sessions: 2 });
});

// A sign-in that simply ran out (#241): the marker that outlives the session.
const seenOf = (set, name) => set.find((c) => c.startsWith(`${name}=`));

test("over https the marker is __Host-was-in=1, for this host only, and outlives the session by a year", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    const marker = seenOf(ann.set, "__Host-was-in");
    assert.equal(marker, "__Host-was-in=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=34128000; Secure");
    assert.equal(maxAge(marker), (30 + 365) * 86400);
    const bob = await signUp("Bob");
    assert.equal(seenOf(bob.set, "__Host-was-in"), marker, "the same value for everyone");
    const login = await ask("POST", "/api/login", { body: { name: "Ann", password: "longenough" } });
    assert.equal(seenOf(login.set, "__Host-was-in"), marker);
    assert.ok(!ann.set.some((c) => /^was-in=/.test(c)), "no bare name over https");
  });
});

test("over plain http the marker keeps the bare name and is no session", async () => {
  await site(false, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    assert.equal(seenOf(ann.set, "was-in"), "was-in=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=34128000");
    assert.ok(!ann.set.some((c) => /^__Host-was-in=/.test(c)));
    // The prefixed name is not read over http: nothing to act on.
    const res = await ask("GET", "/api/me", { cookie: "__Host-was-in=1" });
    assert.deepEqual([res.status, res.csd, res.set], [401, null, []]);
  });
});

test("a sign-in that ran out: the browser sends only the marker, is told to clear once, and loses the marker", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ db, ask, signUp }) => {
      const mark = secure ? "__Host-was-in" : "was-in";
      const ann = await signUp("Ann");
      // The session cookie has run out in the browser, so only the marker is sent; the row has run out too.
      db.prepare("UPDATE sessions SET expires_at = 1 WHERE user_id = ?").run(ann.id);
      const first = await ask("GET", "/api/me", { cookie: `${mark}=1` });
      assert.equal(first.status, 401);
      assert.equal(first.csd, '"cache"');
      const gone = new RegExp(`^${mark}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}$`);
      assert.ok(first.set.some((c) => gone.test(c)), first.set.join(" | "));
      // With the marker dropped, the next call is a plain 401.
      const next = await ask("GET", "/api/me");
      assert.deepEqual([next.status, next.csd, next.set], [401, null, []]);
    });
  }
});

test("a browser that never signed in gets a plain 401, and a live session is untouched", async () => {
  await site(true, async ({ ask, signUp }) => {
    const ann = await signUp("Ann");
    for (const cookie of ["", "__Host-was-in=", "was-in=1"]) {
      const res = await ask("GET", "/api/me", { cookie });
      assert.deepEqual([res.status, res.csd, res.set], [401, null, []], cookie);
    }
    const live = await ask("GET", "/api/me", { cookie: `${ann.cookie}; __Host-was-in=1` });
    assert.deepEqual([live.status, live.csd, live.set], [200, null, []]);
  });
});

test("the marker signs nobody in", async () => {
  await site(true, async ({ ask, signUp }) => {
    await signUp("Ann");
    const res = await ask("POST", "/api/meals", { cookie: "__Host-was-in=1", body: {} });
    assert.equal(res.status, 401);
  });
});

test("signing out and Sign out everywhere remove the marker, and so do the cases that were already covered", async () => {
  await site(true, async ({ db, ask, signUp }) => {
    const gone = (set) => set.includes("__Host-was-in=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure");
    const ann = await signUp("Ann");
    assert.ok(gone((await ask("POST", "/api/logout", { cookie: ann.cookie })).set));
    const bob = await signUp("Bob");
    assert.ok(gone((await ask("POST", "/api/logout/all", { cookie: bob.cookie })).set));
    // Signed out elsewhere, deleted elsewhere: told to clear, marker removed with the session cookie.
    const cy = await signUp("Cy");
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(cy.id);
    const dead = await ask("GET", "/api/me", { cookie: `${cy.cookie}; __Host-was-in=1` });
    assert.equal(dead.csd, '"cache"');
    assert.ok(gone(dead.set));
    const di = await signUp("Di");
    const deleted = await ask("DELETE", "/api/me", { cookie: di.cookie, body: { password: "longenough" } });
    assert.equal(deleted.status, 200);
    assert.ok(gone(deleted.set), deleted.set.join(" | "));
  });
});

test("the app never gets or loses the marker, and one sent with its request is ignored", async () => {
  await site(true, async ({ base, ask, signUp }) => {
    const call = async (path, { method = "GET", body, token, cookie } = {}) => {
      const headers = { "X-Forwarded-For": "10.9.9.9", "Snaplog-App-Version": "99.0" };
      if (token) headers.authorization = `Bearer ${token}`;
      if (cookie) headers.cookie = cookie;
      if (body) headers["Content-Type"] = "application/json";
      const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, set: res.headers.getSetCookie(), csd: res.headers.get("clear-site-data"), json: text ? JSON.parse(text) : null };
    };
    const up = await call("/api/register", { method: "POST", body: { name: "App", password: "longenough", familyCode: "pancakes", ...BOXES } });
    assert.equal(up.status, 201);
    assert.deepEqual(up.set, []);
    const dead = await call("/api/me", { cookie: "__Host-was-in=1" });
    assert.deepEqual([dead.status, dead.csd, dead.set], [401, null, []]);
    // A live app session is given no marker on its signed-in calls either.
    const login = await call("/api/login", { method: "POST", body: { name: "App", password: "longenough" } });
    assert.deepEqual([login.status, login.set], [200, []]);
    const me = await call("/api/me", { token: login.json.token });
    assert.deepEqual([me.status, me.set], [200, []], "a live app session is given no marker");
  });
});

const MARKER_LINE = "__Host-was-in=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=34128000; Secure";

test("a live session without the marker is given it on its next signed-in call, once", async () => {
  for (const secure of [true, false]) {
    await site(secure, async ({ ask, signUp }) => {
      const mark = secure ? "__Host-was-in" : "was-in";
      const ann = await signUp("Ann");
      // A browser signed in before the marker existed holds the session cookie alone.
      const first = await ask("GET", "/api/me", { cookie: ann.cookie });
      assert.equal(first.status, 200);
      assert.equal(first.set.length, 1, first.set.join(" | "));
      assert.equal(first.set[0], secure ? MARKER_LINE : `${mark}=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=34128000`);
      const again = await ask("GET", "/api/me", { cookie: `${ann.cookie}; ${mark}=1` });
      assert.deepEqual([again.status, again.set], [200, []]);
    });
  }
});

test("a session made before the marker existed is noticed when it runs out", async () => {
  await site(true, async ({ db, ask, signUp }) => {
    const ann = await signUp("Ann");
    // Made the old way: the session cookie alone.
    assert.ok((await ask("GET", "/api/me", { cookie: ann.cookie })).set.includes(MARKER_LINE));
    // The browser keeps the marker; its session cookie runs out, so only the marker is sent.
    db.prepare("UPDATE sessions SET expires_at = 1 WHERE user_id = ?").run(ann.id);
    const next = await ask("GET", "/api/me", { cookie: "__Host-was-in=1" });
    assert.deepEqual([next.status, next.csd], [401, '"cache"']);
  });
});

test("a 401 for a request that sent only the marker clears only the marker; one that sent a session cookie clears both", async () => {
  await site(true, async ({ ask }) => {
    const only = await ask("GET", "/api/me", { cookie: "__Host-was-in=1" });
    assert.equal(only.csd, '"cache"');
    assert.deepEqual(only.set, ["__Host-was-in=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"]);
    const both = await ask("GET", "/api/me", { cookie: `__Host-sid=${"a".repeat(43)}; __Host-was-in=1` });
    assert.equal(both.csd, '"cache"');
    assert.ok(both.set.includes("__Host-sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), both.set.join(" | "));
    assert.ok(both.set.includes("__Host-was-in=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"), both.set.join(" | "));
  });
});

// Sign-out everywhere and account deletion are behind the sign-in check, which gives a browser
// without the marker one on its way in; the route then clears it, and the clear has to come last.
test("signing out everywhere, or deleting the account, from a browser that had no marker leaves it cleared", async () => {
  await site(true, async ({ ask, signUp }) => {
    const markerLines = (set) => set.filter((c) => c.startsWith("__Host-was-in="));
    const ann = await signUp("Ann");
    const out = await ask("POST", "/api/logout/all", { cookie: ann.cookie });
    assert.equal(out.status, 200);
    const di = await signUp("Di");
    const deleted = await ask("DELETE", "/api/me", { cookie: di.cookie, body: { password: "longenough" } });
    assert.equal(deleted.status, 200);
    for (const res of [out, deleted]) {
      assert.deepEqual(
        markerLines(res.set),
        [MARKER_LINE, "__Host-was-in=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"],
        res.set.join(" | "),
      );
    }
  });
});

test("the marker lasts the session plus the year a photo may be kept, and the photo route shares that year", async () => {
  const { SESSION_DAYS, SEEN_SECONDS } = await import("../server/auth.js");
  const { PHOTO_CACHE_SECONDS } = await import("../server/app-helpers.js");
  assert.equal(SEEN_SECONDS, SESSION_DAYS * 86400 + PHOTO_CACHE_SECONDS);
  const { readFileSync } = await import("node:fs");
  const routes = readFileSync(new URL("../server/meal-routes.js", import.meta.url), "utf8");
  assert.ok(routes.includes("max-age=${PHOTO_CACHE_SECONDS}"), "the photo's max-age is the shared figure");
  assert.ok(!/max-age=\d/.test(routes), "no figure of its own beside it");
});
