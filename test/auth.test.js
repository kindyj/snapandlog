// How much of a request is read before and after signing in, and how passwords are hashed and
// checked: the cost a stranger can make the server pay, and what the time taken gives away.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { timeOneHash } from "../server/auth.js";
import { openDb } from "../server/db.js";
import { fakeGoogle } from "../server/google.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

/**
 * A server of its own, so every test starts with no failures counted. It is set up as in
 * production (behind one trusted proxy), so each phone can call from an address of its own.
 */
async function site(run, options = {}) {
  const db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", dailyAiLimit: 50, secureCookies: true, google: fakeGoogle, publicUrl: "https://app.example",
    signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let made = 0;

  /** One phone: it keeps its session, and calls from one address (a new one unless named). */
  const phone = (from = `10.0.${Math.floor(made / 250)}.${(made++ % 250) + 1}`) => {
    let cookie = "";
    return async (method, url, body, type = "application/json") => {
      const headers = { "X-Forwarded-For": from };
      if (body !== undefined) headers["Content-Type"] = type;
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + url, {
        method, headers, redirect: "manual",
        body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
      });
      const sid = res.headers.getSetCookie().find((c) => c.startsWith("__Host-sid="));
      if (sid) cookie = sid.split(";")[0];
      const isJson = res.headers.get("content-type")?.includes("json");
      return {
        status: res.status, retryAfter: res.headers.get("retry-after"), location: res.headers.get("location"),
        body: isJson ? await res.json() : await res.text(),
      };
    };
  };
  const quiet = console.log;
  console.log = () => {}; // the server says once how it told visitors apart
  try {
    await run({ db, phone });
  } finally {
    console.log = quiet;
    server.close();
  }
}

const signUp = (as, name, password = "longenough") => as("POST", "/api/register", { name, password, familyCode: "pancakes", ...BOXES });
const signIn = (as, name, password) => as("POST", "/api/login", { name, password });
/** A JSON body of about `bytes` bytes, padded out after `fields`. */
const padded = (bytes, fields = {}) => JSON.stringify({ ...fields, pad: "x".repeat(bytes) });

/** A JPEG-shaped data URL of about `bytes` bytes: start and end markers, comment segments of padding between. */
function jpeg(bytes) {
  const parts = [Buffer.from([0xff, 0xd8])];
  for (let left = bytes; left > 0; left -= 65533) {
    const n = Math.min(left, 65533);
    parts.push(Buffer.from([0xff, 0xfe, (n + 2) >> 8, (n + 2) & 0xff]), Buffer.alloc(n, 0x20));
  }
  parts.push(Buffer.from([0xff, 0xd9]));
  return `data:image/jpeg;base64,${Buffer.concat(parts).toString("base64")}`;
}

/** Exactly what hashPassword wrote before 2026-12-01: Node's default scrypt, salt and hash in hex. */
function oldHash(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.scryptSync(password, salt, 32).toString("hex")}`;
}
const NEW_HASH = /^\$scrypt\$ln=14,r=8,p=5\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;
const passHash = (db, name) => db.prepare("SELECT pass_hash FROM users WHERE name = ?").get(name).pass_hash;

/** Runs `fn` with every scrypt call recorded as { N, r, p }; `hold` keeps the calls from running until released. */
async function watchScrypt(fn, { hold = false } = {}) {
  const original = crypto.scrypt;
  const calls = [];
  const held = [];
  crypto.scrypt = (password, salt, length, options, done) => {
    calls.push({ N: options.N, r: options.r, p: options.p });
    if (hold) held.push(() => original(password, salt, length, options, done));
    else original(password, salt, length, options, done);
  };
  const release = () => {
    crypto.scrypt = original;
    for (const run of held.splice(0)) run();
  };
  try {
    return await fn({ calls, held, release });
  } finally {
    release();
  }
}

async function until(check) {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check(), "timed out waiting");
}

// ---------- how much is read ----------

test("someone who is not signed in is refused before a big body is read", () =>
  site(async ({ phone }) => {
    const stranger = phone();
    const big = padded(9 * 1024 * 1024, { calorie_goal: 2000 });
    // Over even the photo limit: a 413 would mean it had been read.
    assert.equal((await stranger("PUT", "/api/me", big)).status, 401);
    assert.equal((await stranger("POST", "/api/analyze", big)).status, 401);
    assert.equal((await stranger("POST", "/api/meals", big)).status, 401);
  }));

test("sign-in and sign-up read no more than 16 kb", () =>
  site(async ({ phone }) => {
    const stranger = phone();
    for (const url of ["/api/login", "/api/register", "/api/signup"]) {
      const res = await stranger("POST", url, padded(17 * 1024));
      assert.equal(res.status, 413, url);
      assert.equal(res.body.error, "That request is too large.");
    }
    // Just under the limit is read as usual.
    assert.equal((await stranger("POST", "/api/login", padded(15 * 1024, { name: "Nobody", password: "wrong password" }))).status, 401);
    const made = await stranger("POST", "/api/register", padded(15 * 1024, { name: "Padded", password: "longenough", familyCode: "pancakes", ...BOXES }));
    assert.equal(made.status, 201);
  }));

// What a page on another site can make a visitor's browser post with no preflight: a body
// typed as text (JSON-looking or not), a form, multipart, or no body at all. JSON itself would
// need a CORS preflight, which this server never grants.
const BLIND = [
  ["x", "text/plain;charset=UTF-8"],
  ['{"name":"Patsy","password":"wrong password","familyCode":"nope"}', "text/plain"],
  ["name=Patsy&password=wrong+password", "application/x-www-form-urlencoded"],
  ['--b\r\nContent-Disposition: form-data; name="name"\r\n\r\nPatsy\r\n--b--\r\n', "multipart/form-data; boundary=b"],
  [undefined, undefined],
];

test("a page on another site cannot sign in, sign up or delete as its visitors, nor shut their address out", () =>
  site(async ({ db, phone }) => {
    const pat = phone("203.0.113.50");
    assert.equal((await signUp(pat, "Patsy")).status, 201);
    const hashed = await watchScrypt(async ({ calls }) => {
      for (let round = 0; round < 3; round++) {
        for (const url of ["/api/login", "/api/register", "/api/signup"]) {
          for (const [body, type] of BLIND) {
            const res = await pat("POST", url, body, type);
            assert.deepEqual([res.status, res.body.error], [415, "This has to be sent from the app's own page."], `${url} ${type}`);
          }
        }
        for (const [body, type] of BLIND) assert.equal((await pat("DELETE", "/api/me", body, type)).status, 415, `delete ${type}`);
      }
      return calls.length;
    });
    assert.equal(hashed, 0, "none of the 60 hashed a password");
    // Sixty refused, and none counted: the address and the name may still sign in, and Google is not shut to them.
    assert.equal((await signIn(pat, "Patsy", "longenough")).status, 200);
    assert.match((await pat("GET", "/auth/google")).location, /^https:\/\/app\.example\/auth\/google\/callback\?/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1, "no account was made, and none deleted");
  }));

test("once signed in, each route reads as much as it needs and no more", () =>
  site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Big")).status, 201);

    const plan = await me("PUT", "/api/plan", padded(17 * 1024));
    assert.equal(plan.status, 413);
    assert.equal(plan.body.error, "That request is too large.");
    assert.equal((await me("PUT", "/api/weights/2026-11-29", { weight_lb: 180 })).status, 200, "a small body still works");

    // A photo of 4 MiB of base64, and two of over 3 MiB each for a label.
    assert.equal((await me("POST", "/api/analyze", { image: jpeg(3 * 1024 * 1024), note: "" })).status, 200);
    const label = await me("POST", "/api/foods/label", { label: jpeg(2.5 * 1024 * 1024), front: jpeg(2.5 * 1024 * 1024) });
    assert.equal(label.status, 200);
    const huge = await me("POST", "/api/analyze", padded(9 * 1024 * 1024));
    assert.equal(huge.status, 413);
    assert.equal(huge.body.error, "That photo is too large.");

    // A meal with the largest thumbnail there can be, saved and then edited.
    const meal = {
      day: "2026-11-29", title: "Lunch", source: "photo", thumb: jpeg(220_000),
      items: [{ name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
    };
    assert.ok(meal.thumb.length > 290_000 && meal.thumb.length <= 300_000);
    const saved = await me("POST", "/api/meals", meal);
    assert.equal(saved.status, 201);
    assert.equal((await me("PUT", `/api/meals/${saved.body.id}`, meal)).status, 200);
    assert.equal((await me("POST", "/api/meals", { ...meal, note: "x".repeat(450 * 1024) })).status, 413);
  }));

test("the Settings form that links a Google account still posts", () =>
  site(async ({ phone }) => {
    const me = phone();
    await signUp(me, "Linker");
    // A form POST: urlencoded, with nothing in it.
    const start = await me("POST", "/auth/google/link", "", "application/x-www-form-urlencoded");
    assert.equal(start.status, 303);
    assert.ok(start.location.startsWith("https://app.example/auth/google/callback?"), start.location);
  }));

// ---------- how passwords are kept ----------

test("a new password is kept with the cost it was hashed at", () =>
  site(async ({ db, phone }) => {
    assert.equal((await signUp(phone(), "Fresh", "a new password")).status, 201);
    assert.match(passHash(db, "Fresh"), NEW_HASH);
    assert.equal((await signIn(phone(), "Fresh", "a new password")).status, 200);
    assert.ok((await timeOneHash()) > 0);
  }));

test("a password kept the old way still signs in, and is kept again at today's cost", () =>
  site(async ({ db, phone }) => {
    const old = oldHash("old password");
    db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Old', ?)").run(old);

    assert.equal((await signIn(phone(), "Old", "wrong password")).status, 401);
    assert.equal(passHash(db, "Old"), old, "a wrong password changes nothing");

    assert.equal((await signIn(phone(), "Old", "old password")).status, 200);
    const renewed = passHash(db, "Old");
    assert.match(renewed, NEW_HASH);
    assert.equal((await signIn(phone(), "Old", "old password")).status, 200, "and the new hash opens it");
    assert.equal(passHash(db, "Old"), renewed, "a hash already at today's cost is not made again");
  }));

test("a stored value that is not a hash matches no password", () =>
  site(async ({ db, phone }) => {
    const good = oldHash("whatever");
    const bad = [
      "", ":", "00:", "zz:yy", "x", good.toUpperCase(), good.slice(0, -2),
      `$scrypt$ln=30,r=8,p=1$${"A".repeat(22)}$${"A".repeat(43)}`, // more memory than allowed
      `$scrypt$ln=14,r=8,p=5$${"A".repeat(22)}$${"A".repeat(42)}`, // a hash cut short
    ];
    for (const [i, stored] of bad.entries()) {
      db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, ?)").run(`Bad${i}`, stored);
      for (const password of ["", "whatever", "anything at all"]) {
        const res = await signIn(phone(), `Bad${i}`, password);
        assert.equal(res.status, 401, JSON.stringify({ stored, password }));
      }
    }
  }));

test("every wrong sign-in costs the same work: no such name, Google only, an old hash, a new one", () =>
  site(async ({ db, phone }) => {
    await signUp(phone(), "Fresh");
    db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Old', ?), ('Gus', ''), ('Odd', 'zz:yy')").run(oldHash("longenough"));
    await watchScrypt(async ({ calls }) => {
      for (const name of ["Fresh", "Old", "Gus", "Odd", "Nobody"]) {
        calls.length = 0;
        const res = await signIn(phone(), name, "wrong password");
        assert.equal(res.status, 401, name);
        assert.deepEqual(res.body, { error: "Wrong name or password." }, name);
        // scrypt's work is N x r x p; every call here shares N and r, so p adds up.
        assert.ok(calls.length && calls.every((c) => c.N === 2 ** 14 && c.r === 8), `${name}: ${JSON.stringify(calls)}`);
        assert.equal(calls.reduce((sum, c) => sum + c.p, 0), 5, `${name}: ${JSON.stringify(calls)}`);
      }
    });
    assert.equal((await signIn(phone(), "Fresh", "longenough")).status, 200, "the right password still works");
  }));

// ---------- the throttle, now that the hash is awaited ----------

test("a burst of wrong passwords is counted as it arrives, not after the hashes finish", () =>
  site(async ({ phone }) => {
    await signUp(phone(), "Burst");
    // Each from an address of its own: one visitor may have only two under way (below).
    const all = await Promise.all(Array.from({ length: 30 }, () => signIn(phone(), "Burst", "wrong password")));
    const wrong = all.filter((r) => r.status === 401).length;
    assert.ok(wrong <= 6, `only the five free tries and the one that starts the wait reach the hash, got ${wrong}`);
    assert.equal(all.filter((r) => r.status === 429).length, 30 - wrong);
  }));

test("a right password takes back the try counted against the address", () =>
  site(async ({ phone }) => {
    await signUp(phone(), "Ann", "correct horse");
    const me = phone();
    for (let i = 0; i < 9; i++) assert.equal((await signIn(me, `nobody-${i}`, "wrong password")).status, 401);
    // Counted when each starts, and each taken back: they do not use up the tenth try.
    for (let i = 0; i < 3; i++) assert.equal((await signIn(me, "Ann", "correct horse")).status, 200);
    assert.equal((await signIn(me, "nobody-9", "wrong password")).status, 401);
    assert.equal((await signIn(me, "Ann", "correct horse")).status, 429, "ten real failures still shut the address out");
  }));

test("two sign-ups for one name at once make one account and a 409, never a server error", () =>
  site(async ({ db, phone }) => {
    const both = await Promise.all([0, 1].map(() => signUp(phone(), "Twin")));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Twin'").get().n, 1);

    // The name taken between the check and the insert (a trigger plays the other request).
    db.exec("CREATE TRIGGER race BEFORE INSERT ON users WHEN NEW.name = 'Racer' BEGIN INSERT INTO users (name, pass_hash) VALUES ('racer', ''); END");
    const late = await signUp(phone(), "Racer");
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "That name is taken.");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Racer'").get().n, 0);
    assert.equal((await signUp(phone(), "Racer Two")).status, 201);
  }));

test("with too many hashes waiting, sign-in says the server is busy, and that try is not counted", () =>
  site(async ({ phone }) => {
    await signUp(phone(), "Held", "correct horse");
    const guesser = phone();
    await watchScrypt(
      async ({ held, release }) => {
        const done = [];
        const queued = Array.from({ length: 10 }, (_, i) => signUp(phone(), `Queue${i}`).then((r) => done.push(r) && r));
        // One hash runs and eight wait; the tenth is turned away at once.
        await until(() => done.length === 1);
        assert.equal(held.length, 1);
        assert.equal(done[0].status, 503);
        assert.equal(done[0].retryAfter, "5");
        assert.equal(done[0].body.error, "The server is busy. Try again in a few seconds.");
        for (let i = 0; i < 12; i++) assert.equal((await signIn(guesser, "Held", "wrong password")).status, 503);

        release();
        const all = await Promise.all(queued);
        assert.equal(all.filter((r) => r.status === 201).length, 9);
        assert.equal(all.filter((r) => r.status === 503).length, 1);
      },
      { hold: true },
    );
    // Twelve counted failures would have shut this address out and made the name wait.
    assert.equal((await signIn(guesser, "Held", "correct horse")).status, 200);
  }));

// ---------- one visitor's share of the hash queue ----------

const TOO_MANY = "Too many sign-ins or sign-ups at once from your network. Wait a moment and try again.";

test("a third sign-in at once from one visitor is refused before it is counted, and another visitor still gets in", () =>
  site(async ({ phone }) => {
    await signUp(phone(), "Own", "correct horse");
    const greedy = phone();
    await watchScrypt(
      async ({ held, release }) => {
        const done = [];
        const three = Array.from({ length: 3 }, () => signIn(greedy, "Own", "correct horse").then((r) => done.push(r) && r));
        await until(() => done.length === 1);
        assert.equal(held.length, 1, "one is hashing, and the other waits its turn");
        assert.equal(done[0].status, 429);
        assert.equal(done[0].body.error, TOO_MANY);
        // Refused at once, of either kind, and not counted: ten counted would shut the visitor out.
        for (let i = 0; i < 12; i++) assert.equal((await signIn(greedy, "Own", "wrong password")).status, 429);
        assert.equal((await signUp(greedy, "Greedy")).status, 429);
        const theirs = signIn(phone(), "Own", "correct horse");
        release();
        assert.deepEqual((await Promise.all(three)).map((r) => r.status).sort(), [200, 200, 429]);
        assert.equal((await theirs).status, 200);
      },
      { hold: true },
    );
    // Its places came back when its sign-ins ended, and nothing refused was counted.
    assert.equal((await signIn(greedy, "Own", "correct horse")).status, 200);
  }));

test("one visitor with the invite code holds two of the queue's 9 places, and the other 7 are left for everyone else", () =>
  site(async ({ phone }) => {
    const greedy = phone();
    await watchScrypt(
      async ({ held, release }) => {
        const done = [];
        const flood = Array.from({ length: 30 }, (_, i) => signUp(greedy, `Flood${i}`).then((r) => done.push(r) && r));
        await until(() => done.length === 28);
        assert.equal(held.length, 1);
        assert.ok(done.every((r) => r.status === 429), JSON.stringify(done.map((r) => r.status)));

        // Seven other visitors fit in the queue; only the eighth finds it full.
        const others = [];
        const theirs = Array.from({ length: 8 }, (_, i) => signUp(phone(), `Other${i}`).then((r) => others.push(r) && r));
        await until(() => others.length === 1);
        assert.equal(others[0].status, 503);

        release();
        assert.equal((await Promise.all(flood)).filter((r) => r.status === 201).length, 2);
        const statuses = (await Promise.all(theirs)).map((r) => r.status);
        assert.equal(statuses.filter((s) => s === 201).length, 7);
      },
      { hold: true },
    );
  }));

test("one at a time, or two at once, a visitor's sign-ups and sign-ins go through as before", () =>
  site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Solo", "correct horse")).status, 201);
    assert.equal((await signIn(me, "Solo", "correct horse")).status, 200);
    const both = await Promise.all([signIn(me, "Solo", "correct horse"), signUp(me, "Solo Two")]);
    assert.deepEqual(both.map((r) => r.status), [200, 201]);
    // A place is given back however the request ends.
    for (let i = 0; i < 3; i++) {
      assert.equal((await signIn(me, "Solo", "wrong password")).status, 401);
      assert.equal((await signUp(me, "Solo")).status, 409);
      assert.equal((await signUp(me, "x", "short")).status, 400);
    }
    assert.equal((await signIn(me, "Solo", "correct horse")).status, 200);
  }));

test("sign-in refuses a name or password longer than any account has, before counting or hashing it", () =>
  site(async ({ phone }) => {
    const name = "N".repeat(30);
    const password = "p".repeat(200);
    assert.equal((await signUp(phone(), name, password)).status, 201);
    assert.equal((await signUp(phone(), "Longer", "p".repeat(201))).status, 400, "sign-up's own limit");

    const guesser = phone();
    await watchScrypt(async ({ calls }) => {
      for (let i = 0; i < 6; i++) {
        assert.equal((await signIn(guesser, `${name}${i}`, "wrong password")).status, 401);
        assert.equal((await signIn(guesser, name, `${password}${i}`)).status, 401);
      }
      assert.equal(calls.length, 0, "nothing was hashed");
    });
    // Twelve counted failures would have shut this address out.
    assert.equal((await signIn(guesser, ` ${name} `, password)).status, 200, "the longest real name and password still work");
  }));

// ---------- deleting an account checks the password as sign-in does ----------
//
// Deleting needs a signed-in session, and a session can be stolen. Its password is checked
// with the same counts and the same queue as a sign-in, so a stolen session is no faster a way
// to guess the password than the sign-in screen.

const deleteMe = (as, password) => as("DELETE", "/api/me", { password });

test("wrong passwords at deletion count like wrong sign-ins: the name waits, whoever asks", () => {
  const c = clock();
  return site(async ({ db, phone }) => {
    const thief = phone();
    await signUp(thief, "Dee", "correct horse");
    for (let i = 0; i < 6; i++) assert.equal((await deleteMe(thief, `guess ${i}`)).status, 401, `guess ${i}`);
    // Five free tries, and the sixth started the wait. It holds for sign-in from anywhere, the
    // right password included, and for deleting.
    const signIn6 = await signIn(phone(), "Dee", "correct horse");
    assert.deepEqual([signIn6.status, signIn6.retryAfter], [429, "1"]);
    assert.equal((await deleteMe(thief, "correct horse")).status, 429);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Dee'").get().n, 1, "nothing was deleted");
    // Once the wait is over the right password works, and it clears the count.
    c.t += 1000;
    assert.equal((await signIn(phone(), "Dee", "correct horse")).status, 200);
  }, { now: c.now });
});

test("wrong passwords at deletion count against the visitor like wrong sign-ins", () =>
  site(async ({ phone }) => {
    // Two accounts' sessions, both used from one address: five wrong tries on each name is not
    // enough to make either name wait, but ten from the address shut the address out.
    const from = "10.8.8.8";
    const a = phone(from);
    const b = phone(from);
    await signUp(a, "Ann Del", "correct horse");
    await signUp(b, "Bo Del", "correct horse");
    for (let i = 0; i < 5; i++) {
      assert.equal((await deleteMe(a, `guess ${i}`)).status, 401);
      assert.equal((await deleteMe(b, `guess ${i}`)).status, 401);
    }
    const shut = await signIn(phone(from), "Ann Del", "correct horse");
    assert.deepEqual([shut.status, shut.body.error], [429, "Too many tries. Wait 15 minutes."]);
    assert.equal((await deleteMe(a, "correct horse")).status, 429);
    assert.equal((await signIn(phone(), "Ann Del", "correct horse")).status, 200, "another address still gets in");
  }));

test("deleting waits for a hash like signing in: a third at once, or a full queue, is refused and not counted", () =>
  site(async ({ db, phone }) => {
    const from = "10.7.7.7";
    const owner = phone(from);
    await signUp(owner, "Queued", "correct horse");
    const elsewhere = phone();
    assert.equal((await signIn(elsewhere, "Queued", "correct horse")).status, 200);
    await watchScrypt(
      async ({ held, release }) => {
        // Two of this visitor's sign-ins are under way (one hashing, one waiting), so its delete is a third at once.
        const two = [signIn(phone(from), "Queued", "correct horse"), signIn(phone(from), "Queued", "correct horse")];
        await until(() => held.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 300)); // the second has reached the server too
        // Raced with a timer: a delete let through would wait behind the held hashes for ever.
        const third = await Promise.race([
          deleteMe(owner, "correct horse"),
          new Promise((resolve) => setTimeout(() => resolve({ status: "still waiting", body: {} }), 5000).unref()),
        ]);
        assert.deepEqual([third.status, third.body.error], [429, TOO_MANY]);
        // Seven others wait behind them, and the queue is full.
        const done = [];
        const others = Array.from({ length: 8 }, (_, i) => signUp(phone(), `Waiting ${i}`).then((r) => done.push(r) && r));
        await until(() => done.length === 1);
        assert.equal(done[0].status, 503);
        for (let i = 0; i < 12; i++) {
          const busy = await deleteMe(elsewhere, "wrong password");
          assert.deepEqual([busy.status, busy.retryAfter], [503, "5"]);
        }
        release();
        await Promise.all([...two, ...others]);
      },
      { hold: true },
    );
    // Twelve counted failures would have shut this address out and made the name wait.
    const quiet = console.log;
    console.log = () => {};
    try {
      assert.deepEqual((await deleteMe(elsewhere, "correct horse")).body, { ok: true });
    } finally {
      console.log = quiet;
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Queued'").get().n, 0);
  }));

test("a sign-in whose account is deleted while its password is checked signs nobody in, and is no server error", () =>
  site(async ({ db, phone }) => {
    await signUp(phone(), "Going", "correct horse");
    const late = phone();
    await watchScrypt(
      async ({ held, release }) => {
        const signingIn = signIn(late, "Going", "correct horse");
        await until(() => held.length === 1);
        db.prepare("DELETE FROM users WHERE name = 'Going'").run();
        release();
        const res = await signingIn;
        assert.deepEqual([res.status, res.body.error], [401, "Wrong name or password."]);
      },
      { hold: true },
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0);
  }));

test("deleting refuses a password longer than any account has, before counting or hashing it", () =>
  site(async ({ db, phone }) => {
    const me = phone();
    await signUp(me, "Long Del", "correct horse");
    await watchScrypt(async ({ calls }) => {
      for (let i = 0; i < 12; i++) assert.equal((await deleteMe(me, "p".repeat(201))).status, 401);
      assert.equal(calls.length, 0, "nothing was hashed");
    });
    assert.equal((await signIn(me, "Long Del", "correct horse")).status, 200, "and nothing was counted");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Long Del'").get().n, 1);
  }));

// ---------- how many accounts can be made in a day ----------

const FULL = "Sign-ups are full for today. Try again tomorrow.";
const SAME_NETWORK = "This network has made as many accounts as it can today. Try again tomorrow.";
/** A clock a test can move. It starts at noon UTC on 1 December. */
const clock = () => {
  const c = { t: Date.parse("2026-12-01T12:00:00Z") };
  c.now = () => c.t;
  return c;
};

test("everyone together may make only so many accounts a UTC day, and the next day starts afresh", () => {
  const c = clock();
  return site(async ({ db, phone }) => {
    assert.equal((await signUp(phone(), "One")).status, 201);
    assert.equal((await signUp(phone(), "Two")).status, 201);
    const full = await signUp(phone(), "Three");
    assert.equal(full.status, 429);
    assert.equal(full.body.error, FULL);
    // Someone without the invite code is told nothing about the cap.
    const noCode = await phone()("POST", "/api/register", { name: "Four", password: "longenough", familyCode: "nope", ...BOXES });
    assert.equal(noCode.status, 403);
    // Counted from the database, with the creation time taken from the app's clock.
    assert.equal(db.prepare("SELECT created_at FROM users WHERE name = 'One'").get().created_at, "2026-12-01 12:00:00");
    c.t = Date.parse("2026-12-01T23:59:59Z");
    assert.equal((await signUp(phone(), "Late")).status, 429);
    c.t = Date.parse("2026-12-02T00:00:00Z");
    assert.equal((await signUp(phone(), "Morning")).status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 3);
  }, { signupsPerDay: 2, now: c.now });
});

test("one visitor may make only so many accounts a UTC day, and another visitor still gets in", () => {
  const c = clock();
  return site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Mine One")).status, 201);
    assert.equal((await signUp(me, "Mine Two")).status, 201);
    const refused = await signUp(me, "Mine Three");
    assert.equal(refused.status, 429);
    assert.equal(refused.body.error, SAME_NETWORK);
    assert.equal((await signUp(phone(), "Someone Else")).status, 201);
    c.t = Date.parse("2026-12-02T00:00:01Z");
    assert.equal((await signUp(me, "Mine Next Day")).status, 201);
  }, { signupsPerVisitor: 2, now: c.now });
});

test("a deleted account does not give its place in the day's sign-ups back, and the next UTC day starts afresh", () => {
  const c = clock();
  return site(async ({ db, phone }) => {
    assert.equal((await signUp(phone(), "Kept")).status, 201);
    const gone = phone();
    assert.equal((await signUp(gone, "Gone")).status, 201);
    assert.equal((await gone("DELETE", "/api/me", { password: "longenough" })).status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1, "one account is left today");
    const third = await signUp(phone(), "Third");
    assert.deepEqual([third.status, third.body.error], [429, FULL], "but two were made, and that is the cap");
    c.t = Date.parse("2026-12-02T00:00:00Z");
    assert.equal((await signUp(phone(), "Tomorrow")).status, 201);
    assert.deepEqual(db.prepare("SELECT day, n FROM signup_days ORDER BY day").all().map((r) => [r.day, r.n]), [["2026-12-01", 2], ["2026-12-02", 1]]);
  }, { signupsPerDay: 2, now: c.now });
});

test("a burst of sign-ups at the limit makes exactly the allowed number of accounts", () =>
  site(async ({ db, phone }) => {
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => signUp(phone(), `Burst ${i}`)));
    assert.equal(all.filter((r) => r.status === 201).length, 3);
    const refused = all.filter((r) => r.status === 429);
    assert.equal(refused.length, 5);
    assert.ok(refused.every((r) => r.body.error === FULL));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 3);
  }, { signupsPerDay: 3 }));

test("a sign-up refused for the cap is not a failed try at the sign-in throttle", () =>
  site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Only")).status, 201);
    // Twelve refusals would shut this address out of signing in if they were counted.
    for (let i = 0; i < 12; i++) assert.equal((await signUp(me, `Extra ${i}`)).status, 429);
    assert.equal((await signIn(me, "Only", "longenough")).status, 200);
  }, { signupsPerDay: 1 }));

// ---------- the timing line (issue #161) ----------

test("the log gets one line of bare timings, the same for a right and a wrong password, and none for nothing", async () => {
  const { flushHashTimings, setHashTimingLog, hashPassword, verifyPassword } = await import("../server/auth.js");
  const lines = [];
  setHashTimingLog((line) => lines.push(line));
  try {
    flushHashTimings();
    lines.length = 0;
    flushHashTimings();
    assert.equal(lines.length, 0, "nothing recorded, nothing said");

    const stored = await hashPassword("a secret password");
    assert.equal(await verifyPassword("a secret password", stored), true);
    assert.equal(await verifyPassword("not the password", stored), false);
    assert.equal(await verifyPassword("anything", ""), false);
    flushHashTimings();
    assert.equal(lines.length, 1, "one line for everything since the last");
    const line = lines[0];
    assert.match(line, /hash ln=14,r=8,p=5 n=1 min=\d+ median=\d+ max=\d+ waited-max=\d+/);
    assert.match(line, /verify ln=14,r=8,p=5 n=3 min=\d+ median=\d+ max=\d+ waited-max=\d+/, "a right, a wrong and a nameless one count alike");
    assert.ok(!line.includes("secret") && !line.includes(stored) && !line.includes("scrypt$"), "no password or hash");
    flushHashTimings();
    assert.equal(lines.length, 1, "a second flush has nothing new");
  } finally {
    setHashTimingLog();
  }
});

// ---------- the gate: one hash at a time, 8 waiting (issue #161) ----------

test("the gate runs one hash at a time, and the next starts when it ends", () =>
  site(async ({ phone }) => {
    await watchScrypt(
      async ({ held, calls, release }) => {
        const four = Array.from({ length: 4 }, (_, i) => signUp(phone(), `Line${i}`));
        await until(() => held.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 300)); // all four have reached the gate
        assert.equal(held.length, 1, "one is hashing");
        assert.equal(calls.length, 1, "and the other three have not started");
        release();
        assert.deepEqual((await Promise.all(four)).map((r) => r.status), [201, 201, 201, 201]);
      },
      { hold: true },
    );
  }));

test("four visitors with two sign-ups each leave a place, and the fifth fills the queue", () =>
  site(async ({ phone }) => {
    const visitors = Array.from({ length: 5 }, () => phone());
    await watchScrypt(
      async ({ held, release }) => {
        const done = [];
        const all = visitors.flatMap((me, v) =>
          [0, 1].map((i) => signUp(me, `V${v}n${i}`).then((r) => done.push(r) && r)),
        );
        await until(() => done.length === 1);
        assert.equal(held.length, 1);
        assert.deepEqual([done[0].status, done[0].retryAfter], [503, "5"], "the tenth try, the ninth place taken");
        release();
        const statuses = (await Promise.all(all)).map((r) => r.status);
        assert.equal(statuses.filter((s) => s === 201).length, 9);
        assert.equal(statuses.filter((s) => s === 503).length, 1);
      },
      { hold: true },
    );
  }));

test("the start-up measurement takes the gate only when it is idle, and never costs a real sign-in a place", () =>
  site(async ({ phone }) => {
    await watchScrypt(
      async ({ held, release }) => {
        // Busy: no reading, and nothing taken.
        const real = signUp(phone(), "Real0");
        await until(() => held.length === 1);
        assert.equal(await timeOneHash(), null);
        release();
        assert.equal((await real).status, 201);
      },
      { hold: true },
    );
    await watchScrypt(
      async ({ held, release }) => {
        // Idle: the measurement runs, and nine real sign-ups still fit behind it; only the tenth is refused.
        const probe = timeOneHash();
        await until(() => held.length === 1);
        const done = [];
        const nine = Array.from({ length: 10 }, (_, i) => signUp(phone(), `Real${i + 1}`).then((r) => done.push(r) && r));
        await until(() => done.length === 1);
        assert.equal(done[0].status, 503, "the tenth is refused, as it would be with no measurement");
        release();
        assert.ok((await probe) > 0);
        assert.equal((await Promise.all(nine)).filter((r) => r.status === 201).length, 9);
      },
      { hold: true },
    );
  }));

// ---------- a sign-up for a name that is taken (issue #286) ----------

const TAKEN = "That name is taken.";
const SHUT_OUT = "Too many tries. Wait 15 minutes.";

test("sign-ups for a taken name, two at once from each of five addresses and kept up, hash nothing and are counted, and a real person signs in meanwhile", () => {
  const c = clock();
  return site(async ({ phone }) => {
    assert.equal((await signUp(phone(), "Pat", "correct horse")).status, 201);
    // The review of #271: five addresses, each sending two sign-ups at once for a name that is
    // taken, again as soon as they are answered. With sign-up open, that needs no code and no account.
    const attackers = Array.from({ length: 5 }, () => phone());
    const sent = []; // every request made while hashes are held
    const attack = () => {
      const answers = [];
      const round = attackers.flatMap((from) => [0, 1].map(() => signUp(from, "Pat", "any password").then((r) => answers.push(r) && r)));
      sent.push(...round);
      return { answers, round };
    };
    await watchScrypt(
      async ({ held, calls, release }) => {
        try {
          // No hash ends until it is released, so a request that took a place in the queue keeps it.
          const first = attack();
          // Every one answered, or the queue full: nine places taken and the tenth turned away.
          await until(() => first.answers.length === 10 || (first.answers.length === 1 && held.length === 1));

          // A real person signs in from an address of their own, while the attack holds what it holds.
          const hashesSoFar = calls.length;
          let patAnswer = null;
          const pat = signIn(phone(), "Pat", "correct horse").then((r) => (patAnswer = r));
          sent.push(pat);
          await until(() => patAnswer !== null || calls.length > hashesSoFar);
          assert.equal(patAnswer, null, `the real person waits for their own hash, and is not turned away: ${JSON.stringify(patAnswer)}`);
          assert.deepEqual(first.answers.map((r) => [r.status, r.body.error]), Array(10).fill([409, TAKEN]));

          // The attack goes on while that password is checked. Every try is a failed one against its
          // address: ten in all from each, and then the address is refused before anything is looked at.
          for (let round = 2; round <= 5; round++) {
            const more = await Promise.all(attack().round);
            assert.deepEqual(more.map((r) => [r.status, r.body.error]), Array(10).fill([409, TAKEN]), `round ${round}`);
          }
          const shut = await Promise.all(attack().round);
          assert.deepEqual(shut.map((r) => [r.status, r.body.error]), Array(10).fill([429, SHUT_OUT]));
          assert.deepEqual([calls.length, held.length], [1, 1], "the one hash of all of it is the real person's");

          release();
          assert.equal((await pat).status, 200);
        } finally {
          // On a failure too: the hash queue is the whole process's, so whatever this test put in it
          // must be out before the next test starts.
          release();
          await Promise.allSettled(sent);
        }
      },
      { hold: true },
    );
    // Counted as failures, so the attackers' addresses are shut out of signing in as well.
    for (const from of attackers) assert.deepEqual((await signIn(from, "Pat", "correct horse")).body, { error: SHUT_OUT });
    c.t += 15 * 60 * 1000 + 1;
    assert.deepEqual((await signUp(attackers[0], "Pat")).body, { error: TAKEN }, "and let back in once the 15 minutes are up");
  }, { openSignup: true, now: c.now });
});

test("a taken name is told only where a free one would go on to its hash: after the boxes, the invite code and the day's caps", () => {
  const c = clock();
  return site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Kim")).status, 201);
    const stranger = phone();
    const noBoxes = await stranger("POST", "/api/register", { name: "Kim", password: "longenough", familyCode: "pancakes" });
    assert.equal(noBoxes.status, 400);
    const noCode = await stranger("POST", "/api/register", { name: "Kim", password: "longenough", familyCode: "nope", ...BOXES });
    assert.deepEqual([noCode.status, noCode.body.error], [403, "That invite code is not right."]);
    // This visitor has made its one account today: a taken name gets the same answer as a free one.
    assert.deepEqual((await signUp(me, "Kim")).body, { error: SAME_NETWORK });
    assert.deepEqual((await signUp(me, "Free Name")).body, { error: SAME_NETWORK });
    assert.equal((await signUp(phone(), "Lee")).status, 201);
    // The day's two are made: the same again, for everyone.
    assert.deepEqual((await signUp(phone(), "Kim")).body, { error: FULL });
    assert.deepEqual((await signUp(phone(), "Other Free")).body, { error: FULL });
    c.t = Date.parse("2026-12-02T00:00:00Z");
    await watchScrypt(async ({ calls }) => {
      assert.deepEqual((await signUp(phone(), "Kim")).body, { error: TAKEN });
      assert.equal(calls.length, 0, "and then without a hash");
    });
  }, { signupsPerDay: 2, signupsPerVisitor: 1, now: c.now });
});

test("with the hash queue full, a taken name gets the same 503 as a free one, and neither is counted (the review of #295)", () =>
  site(async ({ db, phone }) => {
    assert.equal((await signUp(phone(), "Pat", "correct horse")).status, 201);
    for (let i = 0; i < 5; i++) assert.equal((await signUp(phone(), `Own ${i}`, "correct horse")).status, 201);
    const users = () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    await watchScrypt(async ({ held, calls, release }) => {
      // Fill the hash queue: nine take its places and the tenth gets 503.
      const answers = [];
      const sent = [0, 1, 2, 3, 4].flatMap((i) => {
        const from = phone();
        return [0, 1].map(() => signIn(from, `Own ${i}`, "correct horse").then((r) => answers.push(r)));
      });
      try {
        await until(() => answers.length === 1 && held.length === 1);
        // Meanwhile, one address asks about a taken name and then 500 free ones. A free name would
        // go on to its hash, and the hash finds no room; so must the taken one, or a full queue
        // tells which names are free, with no account made and nothing counted.
        const probe = phone();
        const [accounts, hashes] = [users(), calls.length];
        const taken = await signUp(probe, "Pat");
        const free = [];
        for (let i = 0; i < 500; i++) free.push((await signUp(probe, `Free ${i}`)).status);
        assert.deepEqual([users() - accounts, calls.length - hashes], [0, 0], "no account and no hash from the probe");
        assert.deepEqual({ taken: taken.status, free: [...new Set(free)] }, { taken: 503, free: [503] });
      } finally {
        release();
        await Promise.allSettled(sent);
      }
    }, { hold: true });
  }, { openSignup: true }));

test("a name taken while the password is hashed is refused after the hash, and that refusal is counted too", () =>
  site(async ({ db, phone }) => {
    const me = phone();
    await watchScrypt(async ({ held, release }) => {
      const late = signUp(me, "Twin");
      try {
        // Its hash has started, so it passed the check before the hash: the name was free then.
        await until(() => held.length === 1);
        // Another sign-up makes the name meanwhile, played here by the database itself.
        db.prepare("INSERT INTO users (name, pass_hash) VALUES ('Twin', '')").run();
      } finally {
        release();
        await Promise.allSettled([late]);
      }
      assert.deepEqual((await late).body, { error: TAKEN });
    }, { hold: true });
    // Counted against the address: nine more tries make ten, and the next is refused.
    for (let i = 0; i < 9; i++) assert.deepEqual((await signUp(me, "Twin")).body, { error: TAKEN }, `try ${i + 2}`);
    assert.deepEqual((await signUp(me, "Twin")).body, { error: SHUT_OUT });
  }));

// ---------- the limit on password hashes per visitor ----------

const TOO_MANY_HASHES = "Too many sign-ins or sign-ups from your network. Wait 15 minutes and try again.";

test("visitors past their limit on password hashes are refused, and someone else signs in meanwhile", () => {
  const PER_VISITOR = 3;
  const c = clock();
  return site(async ({ phone }) => {
    assert.equal((await signUp(phone(), "Pat", "correct horse")).status, 201);
    // An account for each visitor: this test is of the limit by visitor, not of the wait on a name.
    const visitors = Array.from({ length: 5 }, () => phone());
    for (const v of visitors.keys()) assert.equal((await signUp(phone(), `Busy${v}`, "correct horse")).status, 201);
    let stop = false;
    let refused = 0; // of the ten below, how many have been told of the limit
    let busy = 0; // answers that said the queue was full
    const unexpected = [];
    const signedIn = visitors.map(() => 0);
    const keepSigningIn = async (as, v) => {
      let told = false;
      while (!stop) {
        const r = await signIn(as, `Busy${v}`, "correct horse");
        if (r.status === 200) signedIn[v] += 1;
        else if (r.status === 503) busy += 1;
        else if (r.status === 429 && r.body.error === TOO_MANY_HASHES) {
          if (!told) refused += 1;
          told = true;
        } else unexpected.push([r.status, r.body]);
        if (r.status !== 200) await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    await watchScrypt(
      async ({ held, calls, release }) => {
        const all = visitors.flatMap((as, v) => [0, 1].map(() => keepSigningIn(as, v)));
        let pat = null;
        try {
          // The hashes end one at a time, when they are let: as many as the limit allows the five in all.
          for (let i = 0; i < 5 * PER_VISITOR; i++) {
            await until(() => held.length === 1);
            held.shift()();
          }
          // Waits until all ten loops have been told of the limit. The other conditions end the wait
          // when they are not, so that an assertion below fails and says what was wrong.
          await until(() => refused === 10 || held.length === 1);
          const busyBefore = busy;
          await until(() => refused === 10 || busy > busyBefore + 1);

          const hashesSoFar = calls.length;
          let patAnswer = null;
          pat = signIn(phone(), "Pat", "correct horse").then((r) => (patAnswer = r));
          await until(() => patAnswer !== null || calls.length > hashesSoFar);
          assert.equal(patAnswer, null, `Pat waits for a hash of their own, and is not turned away: ${JSON.stringify(patAnswer)}`);
          assert.equal(refused, 10);
          assert.equal(calls.length, 5 * PER_VISITOR + 1, "the five started what they may, and the one more is Pat's");
          held.shift()();
          assert.equal((await pat).status, 200);
          assert.deepEqual(unexpected, []);
          assert.deepEqual(signedIn, Array(5).fill(PER_VISITOR), "each signed in as often as the limit allows");
        } finally {
          // On a failure too: the hash queue is the whole process's, so it must be empty for the next test.
          stop = true;
          release();
          await Promise.allSettled([...all, pat]);
        }
      },
      { hold: true },
    );
    c.t += 15 * 60 * 1000 + 1;
    assert.equal((await signIn(visitors[0], "Busy0", "correct horse")).status, 200, "let back in once the 15 minutes are up");
  }, { now: c.now, limits: { hashVisitorPer15Min: PER_VISITOR } });
});

test("a visitor's hashes for sign-up, sign-in, deleting the account and removing its email address are counted together, and past the limit sign-in, sign-up, deleting and a name change are refused, with nothing hashed or counted as a failed try", () => {
  return site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Solo", "correct horse")).status, 201);
    assert.equal((await signIn(me, "Solo", "correct horse")).status, 200);
    assert.equal((await signIn(me, "Nobody", "wrong password")).status, 401);
    assert.equal((await deleteMe(me, "wrong password")).status, 401);
    // A taken name is refused before its hash, so it is not one of them.
    assert.equal((await signUp(me, "Solo")).status, 409);
    assert.equal((await me("DELETE", "/api/me/email", { password: "wrong password" })).status, 401);
    const refusal = [429, TOO_MANY_HASHES];
    await watchScrypt(async ({ calls }) => {
      // More refusals than the failed tries that shut an address out, and the answer stays this one.
      for (let i = 0; i < 3; i++) {
        for (const r of [
          await signIn(me, "Solo", "correct horse"),
          await signIn(me, "Solo", "wrong password"),
          await signUp(me, "Solo"), // taken and free are answered alike
          await signUp(me, "Free Name"),
          await deleteMe(me, "correct horse"),
          await me("PUT", "/api/me/name", { name: "Solo Two", password: "correct horse" }),
        ]) assert.deepEqual([r.status, r.body.error], refusal);
      }
      assert.equal(calls.length, 0);
    });
    assert.equal((await me("GET", "/api/me")).status, 200, "whoever is signed in stays signed in");
    assert.equal((await signIn(phone(), "Solo", "correct horse")).status, 200, "another visitor is not held to it");
  }, { limits: { hashVisitorPer15Min: 5 } });
});

test("a name change confirmed with the password counts as one of the visitor's password hashes", () =>
  site(async ({ phone }) => {
    const me = phone();
    assert.equal((await signUp(me, "Solo", "correct horse")).status, 201);
    assert.equal((await me("PUT", "/api/me/name", { name: "Solo Two", password: "correct horse" })).status, 200);
    const r = await signIn(me, "Solo Two", "correct horse");
    assert.deepEqual([r.status, r.body.error], [429, TOO_MANY_HASHES], "the sign-up and the name change were the two");
  }, { limits: { hashVisitorPer15Min: 2 } }));

test("one IPv6 /48 may start only so many hashes, however many /64s they come from, and another /48 still signs in", () =>
  site(async ({ phone }) => {
    assert.equal((await signUp(phone(), "Pat", "correct horse")).status, 201);
    for (let i = 1; i <= 3; i++) assert.equal((await signIn(phone(`2001:db8:1:${i}::1`), "Pat", "correct horse")).status, 200);
    const r = await signIn(phone("2001:db8:1:4::1"), "Pat", "correct horse");
    assert.deepEqual([r.status, r.body.error], [429, TOO_MANY_HASHES]);
    assert.equal((await signIn(phone("2001:db8:2:1::1"), "Pat", "correct horse")).status, 200);
  }, { limits: { hashNetworkPer15Min: 3 } }));
