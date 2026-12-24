import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Messages to the people who run the app (issue #101): who may send and read them, the limits,
// that they are only ever text, that they go with the account, after 90 days or when an admin deletes
// one, and that the export carries them.

let clock = Date.parse("2026-12-02T12:00:00Z");

/** An app on its own in-memory database, with `limits` changed. */
async function start(limits = {}, db = openDb(":memory:")) {
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, limits,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, url, body, cookie = "") {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const isJson = res.headers.get("content-type")?.includes("json");
    const sid = res.headers.getSetCookie().find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    return { status: res.status, body: isJson ? await res.json() : await res.text(), cookie: sid };
  }
  const register = (name) => call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
  return { db, call, register, close: () => server.close() };
}

const send = (t, cookie, message) => t.call("POST", "/api/feedback", { message }, cookie);

test("only a signed-in person can send, and a message is stored with who and when", async () => {
  const t = await start();
  try {
    assert.equal((await t.call("POST", "/api/feedback", { message: "hello" })).status, 401);
    const ann = await t.register("Ann");
    const res = await send(t, ann.cookie, "  The scanner is great  ");
    assert.equal(res.status, 201);
    assert.deepEqual(t.db.prepare("SELECT user_id, created_at, message FROM feedback").all().map((r) => ({ ...r })), [
      { user_id: ann.body.user.id, created_at: "2026-12-02 12:00:00", message: "The scanner is great" },
    ]);
    // Not a message: nothing, spaces only, not a string, a NUL only.
    for (const bad of ["", "   ", "\u0000", 5, null, ["a"], { a: 1 }]) {
      assert.equal((await send(t, ann.cookie, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.call("POST", "/api/feedback", {}, ann.cookie)).status, 400);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 1);
    // A NUL inside is taken out, not stored.
    assert.equal((await send(t, ann.cookie, "a\u0000b")).status, 201);
    assert.equal(t.db.prepare("SELECT message FROM feedback ORDER BY id DESC").get().message, "ab");
  } finally {
    t.close();
  }
});

test("a message is at most feedbackChars long, and a body over 16 kb is refused unread", async () => {
  const t = await start();
  try {
    const ann = await t.register("Ann");
    assert.equal((await send(t, ann.cookie, "x".repeat(2000))).status, 201);
    const long = await send(t, ann.cookie, "x".repeat(2001));
    assert.equal(long.status, 400);
    assert.match(long.body.error, /at most 2,000 characters/);
    // The worst case the limit allows, every character written as a JSON escape, is under 16 kb.
    const escaped = JSON.stringify({ message: "\u0001".repeat(1999) + "x" });
    assert.ok(escaped.length < 16 * 1024, String(escaped.length));
    assert.equal((await t.call("POST", "/api/feedback", escaped, ann.cookie)).status, 201);
    const huge = await t.call("POST", "/api/feedback", JSON.stringify({ message: "x".repeat(20_000) }), ann.cookie);
    assert.equal(huge.status, 413);
    // Signed out, a big body is a 401 and is not read.
    assert.equal((await t.call("POST", "/api/feedback", JSON.stringify({ message: "x".repeat(20_000) }))).status, 401);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 2);
  } finally {
    t.close();
  }
});

test("a person may send feedbackPer24h messages in 24 hours and feedback in all, the same for everyone", async () => {
  const t = await start({ feedbackPer24h: 2, feedback: 3 });
  try {
    const ann = await t.register("Ann");
    const bo = await t.register("Bo");
    assert.equal((await send(t, ann.cookie, "one")).status, 201);
    assert.equal((await send(t, ann.cookie, "two")).status, 201);
    const third = await send(t, ann.cookie, "three");
    assert.equal(third.status, 429);
    assert.match(third.body.error, /2 messages in the last 24 hours/);
    // Another person is not held by Ann's count.
    assert.equal((await send(t, bo.cookie, "Bo one")).status, 201);
    // 24 hours on, Ann may send again, up to 3 in all.
    clock += 24 * 60 * 60_000 + 1000;
    assert.equal((await send(t, ann.cookie, "three")).status, 201);
    clock += 24 * 60 * 60_000 + 1000;
    const fourth = await send(t, ann.cookie, "four");
    assert.equal(fourth.status, 429);
    assert.match(fourth.body.error, /3 messages, the most an account can have stored\. Each is deleted 90 days after you sent it/);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id = ?").get(ann.body.user.id).n, 3);
    // The stored ones are kept, not rolled off: the oldest is still there.
    assert.equal(t.db.prepare("SELECT message FROM feedback WHERE user_id = ? ORDER BY id").get(ann.body.user.id).message, "one");
  } finally {
    t.close();
  }
});

test("on a full database a message is refused with 507, and reading and the export still work", async () => {
  // The person signs in on an app with room; a second app on the same database counts it as full.
  const first = await start();
  const ann = await first.register("Ann");
  const admin = await first.register("Al");
  setAdmins(first.db, [admin.body.user.id]);
  assert.equal((await send(first, ann.cookie, "fits")).status, 201);
  const full = await start({ dbWarnBytes: 1, dbFullBytes: 2, dbNearBytes: 0, dbCheckMs: 0 }, first.db);
  try {
    const refused = await send(full, ann.cookie, "does not fit");
    assert.equal(refused.status, 507);
    assert.match(refused.body.error, /run out of storage space/);
    assert.equal(first.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 1);
    assert.equal((await full.call("GET", "/api/admin/feedback", undefined, admin.cookie)).body.messages.length, 1);
    assert.equal((await full.call("GET", "/api/export", undefined, ann.cookie)).body.feedback.length, 1);
  } finally {
    full.close();
    first.close();
  }
});

test("a message is only ever text: stored and read back exactly, never changed", async () => {
  const t = await start();
  try {
    const ann = await t.register("Ann");
    const admin = await t.register("Al");
    setAdmins(t.db, [admin.body.user.id]);
    const nasty = "<script>alert(1)</script><img src=x onerror=alert(2)> & \"quotes\" 'single' {{x}}\nsecond line";
    assert.equal((await send(t, ann.cookie, nasty)).status, 201);
    const read = await t.call("GET", "/api/admin/feedback", undefined, admin.cookie);
    assert.equal(read.status, 200);
    assert.equal(read.body.messages[0].message, nasty);
    assert.match(read.body.messages[0].created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  } finally {
    t.close();
  }
});

test("a message of only invisible characters is refused, and one with visible text is stored as sent", async () => {
  const t = await start({ feedbackPer24h: 1000 });
  try {
    const ann = await t.register("Ann");
    const blank = ["​", "​‌‍", "   \t\n", "⁠﻿", "‮‬‎", "\u0007\u001b", "͏᠎ㅤ", "️", "  ", "\ud800"];
    for (const m of blank) {
      const res = await send(t, ann.cookie, m);
      assert.equal(res.status, 400, JSON.stringify(m));
      assert.match(res.body.error, /Write a message first/);
    }
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 0, "none stored, so none counted");
    const kept = "​hi​ there‮";
    assert.equal((await send(t, ann.cookie, kept)).status, 201);
    assert.equal((await send(t, ann.cookie, "​é‍")).status, 201, "one accented letter is visible");
    assert.equal(t.db.prepare("SELECT message FROM feedback ORDER BY id").all()[0].message, kept, "nothing is stripped from a message with text");
  } finally {
    t.close();
  }
});

test("only an admin reads messages: 401 signed out, 403 for anyone else, 400 for a bad cursor", async () => {
  const t = await start();
  try {
    const ann = await t.register("Ann");
    const bo = await t.register("Bo");
    const admin = await t.register("Al");
    await send(t, ann.cookie, "Ann's private note");
    assert.equal((await t.call("GET", "/api/admin/feedback")).status, 401);
    for (const who of [ann, bo, admin]) {
      const res = await t.call("GET", "/api/admin/feedback", undefined, who.cookie);
      assert.equal(res.status, 403, "not an admin (yet)");
      assert.doesNotMatch(JSON.stringify(res.body), /private/);
    }
    setAdmins(t.db, [admin.body.user.id]);
    const ok = await t.call("GET", "/api/admin/feedback", undefined, admin.cookie);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.messages.map((m) => [m.name, m.user_id, m.message]), [["Ann", ann.body.user.id, "Ann's private note"]]);
    assert.equal(ok.body.next_before, null);
    for (const q of ["?before=x", "?before=0", "?before=1.5", "?before=5", "?before=2026-12-02%2012:00:00", "?before=2026-12-02%2012:00:00,x", "?before=a&before=b", "?before=%27%3B--"]) {
      assert.equal((await t.call("GET", `/api/admin/feedback${q}`, undefined, admin.cookie)).status, 400, q);
    }
    // Ann cannot reach another person's messages by any route: the export holds only her own.
    await send(t, bo.cookie, "Bo's note");
    const ex = await t.call("GET", "/api/export", undefined, ann.cookie);
    assert.deepEqual(ex.body.feedback.map((m) => m.message), ["Ann's private note"]);
    setAdmins(t.db, []);
    assert.equal((await t.call("GET", "/api/admin/feedback", undefined, admin.cookie)).status, 403, "a demoted admin is refused");
  } finally {
    t.close();
  }
});

test("an admin reads newest first, 50 at a time, and pages with before", async () => {
  const t = await start({ feedback: 1000, feedbackPer24h: 1000 });
  try {
    const ann = await t.register("Ann");
    const admin = await t.register("Al");
    setAdmins(t.db, [admin.body.user.id]);
    for (let i = 1; i <= 120; i++) assert.equal((await send(t, ann.cookie, `m${i}`)).status, 201);
    const first = (await t.call("GET", "/api/admin/feedback", undefined, admin.cookie)).body;
    assert.equal(first.messages.length, 50);
    assert.equal(first.messages[0].message, "m120");
    assert.equal(first.messages[49].message, "m71");
    const second = (await t.call("GET", `/api/admin/feedback?before=${first.next_before}`, undefined, admin.cookie)).body;
    assert.equal(second.messages[0].message, "m70");
    const third = (await t.call("GET", `/api/admin/feedback?before=${second.next_before}`, undefined, admin.cookie)).body;
    assert.equal(third.messages.length, 20);
    assert.equal(third.next_before, null);
  } finally {
    t.close();
  }
});

test("paging stays right when an id is given out again, and when messages share a second", async () => {
  const t = await start({ feedback: 1000, feedbackPer24h: 1000 });
  try {
    const ann = await t.register("Ann");
    const bo = await t.register("Bo");
    const admin = await t.register("Al");
    setAdmins(t.db, [admin.body.user.id]);
    const page = async (q = "") => (await t.call("GET", `/api/admin/feedback${q}`, undefined, admin.cookie)).body;
    for (let i = 1; i <= 60; i++) { clock += 1000; await send(t, ann.cookie, `a${i}`); }
    clock += 1000;
    for (let i = 1; i <= 10; i++) await send(t, bo.cookie, `b${i}`);
    const first = await page();
    assert.equal(first.messages.length, 50);
    assert.equal(first.messages[0].message, "b10", "same second: the later id first");
    const seen = first.messages.map((m) => m.message);
    // Bo's account goes, so the newest ids are free again; Ann's next message takes a lower id than any seen.
    assert.equal((await t.call("DELETE", "/api/me", { password: "longenough" }, bo.cookie)).status, 200);
    clock += 1000;
    await send(t, ann.cookie, "late");
    const lateId = t.db.prepare("SELECT id FROM feedback WHERE message = 'late'").get().id;
    assert.ok(lateId < first.messages[0].id, "the id was given out again");
    const rest = await page(`?before=${encodeURIComponent(first.next_before)}`);
    const all = [...seen, ...rest.messages.map((m) => m.message)];
    assert.equal(new Set(all).size, all.length, "no repeats");
    assert.equal(rest.messages.at(-1).message, "a1", "nothing older is skipped");
    assert.equal((await page()).messages[0].message, "late", "a new message is first, though its id is lower");
    // Two messages in one second, the cursor between them: the other is neither skipped nor repeated.
    clock += 1000;
    await send(t, ann.cookie, "x1");
    await send(t, ann.cookie, "x2");
    const p = await page();
    assert.deepEqual(p.messages.slice(0, 3).map((m) => m.message), ["x2", "x1", "late"]);
    const at = `${p.messages[0].created_at},${p.messages[0].id}`;
    assert.deepEqual((await page(`?before=${encodeURIComponent(at)}`)).messages.slice(0, 2).map((m) => m.message), ["x1", "late"]);
  } finally {
    t.close();
  }
});

test("messages go with the account, and the export carries only the person's own", async () => {
  const t = await start();
  try {
    const ann = await t.register("Ann");
    const bo = await t.register("Bo");
    await send(t, ann.cookie, "from Ann");
    await send(t, bo.cookie, "from Bo");
    const ex = await t.call("GET", "/api/export", undefined, bo.cookie);
    assert.deepEqual(ex.body.feedback.map((m) => m.message), ["from Bo"]);
    assert.deepEqual(Object.keys(ex.body.feedback[0]).sort(), ["created_at", "message"]);
    assert.equal((await t.call("DELETE", "/api/me", { password: "longenough" }, ann.cookie)).status, 200);
    assert.deepEqual(t.db.prepare("SELECT message FROM feedback").all().map((r) => r.message), ["from Bo"], "Ann's is gone, Bo's stays");
  } finally {
    t.close();
  }
});

// ---------- 90 days, and an admin's delete ----------

const DAY = 24 * 60 * 60_000;
const messagesIn = (db) => db.prepare("SELECT message FROM feedback ORDER BY id").all().map((r) => r.message);
/** Waits for `done()`, for at most 5 seconds. */
async function until(done, what) {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) assert.fail(`waited 5 seconds for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a message is deleted 90 days after it was sent, to the second, when the app starts", async () => {
  const t = await start();
  let again;
  try {
    const ann = await t.register("Ann");
    const sentAt = clock;
    await send(t, ann.cookie, "first");
    clock += 1000;
    await send(t, ann.cookie, "a second later");
    clock = sentAt + 90 * DAY - 1000;
    again = await start({}, t.db);
    assert.deepEqual(messagesIn(t.db), ["first", "a second later"], "a second before its 90 days it is kept");
    again.close();
    clock = sentAt + 90 * DAY;
    again = await start({}, t.db);
    assert.deepEqual(messagesIn(t.db), ["a second later"], "at 90 days it is gone, and the one sent after it is kept");
    const ex = await again.call("POST", "/api/login", { name: "Ann", password: "longenough" });
    assert.deepEqual((await again.call("GET", "/api/export", undefined, ex.cookie)).body.feedback.map((m) => m.message), ["a second later"]);
  } finally {
    again?.close();
    t.close();
  }
});

test("an app that keeps running deletes them too, every feedbackSweepMs, and one stored no longer counts", async () => {
  const t = await start({ feedbackSweepMs: 20, feedback: 1 });
  try {
    const ann = await t.register("Ann");
    await send(t, ann.cookie, "old");
    clock += 90 * DAY - 1000;
    const session = (await t.call("POST", "/api/login", { name: "Ann", password: "longenough" })).cookie;
    assert.equal((await send(t, session, "no room")).status, 429);
    await new Promise((resolve) => setTimeout(resolve, 200)); // several sweeps
    assert.deepEqual(messagesIn(t.db), ["old"], "kept until its 90 days");
    clock += 1000;
    await until(() => messagesIn(t.db).length === 0, "the sweep");
    assert.equal((await send(t, session, "new")).status, 201);
  } finally {
    t.close();
  }
  assert.equal(LIMITS.feedbackSweepMs, 60_000, "every minute on the real site");
});

test("only an admin deletes a message: 401 signed out, 403 for anyone else, its sender too", async () => {
  const t = await start();
  try {
    const ann = await t.register("Ann");
    const bo = await t.register("Bo");
    const admin = await t.register("Al");
    await send(t, ann.cookie, "one");
    await send(t, ann.cookie, "two");
    setAdmins(t.db, [admin.body.user.id]);
    const { messages } = (await t.call("GET", "/api/admin/feedback", undefined, admin.cookie)).body;
    const url = (m) => `/api/admin/feedback/${encodeURIComponent(`${m.created_at},${m.id}`)}`;
    const two = messages.find((m) => m.message === "two");
    assert.equal((await t.call("DELETE", url(two))).status, 401);
    for (const who of [ann, bo]) assert.equal((await t.call("DELETE", url(two), undefined, who.cookie)).status, 403);
    assert.deepEqual(messagesIn(t.db), ["one", "two"], "nothing deleted by those refused");
    for (const bad of [String(two.id), "x", `${two.created_at},x`, "2026-12-02,1"]) {
      assert.equal((await t.call("DELETE", `/api/admin/feedback/${encodeURIComponent(bad)}`, undefined, admin.cookie)).status, 400, bad);
    }
    assert.equal((await t.call("DELETE", url(two), undefined, admin.cookie)).status, 200);
    assert.deepEqual(messagesIn(t.db), ["one"], "that one, and no other");
    assert.equal((await t.call("DELETE", url(two), undefined, admin.cookie)).status, 404);
    // The deleted message's id is given out again: the old place does not reach the message that has it now.
    clock += 1000;
    await send(t, bo.cookie, "Bo's");
    assert.equal(t.db.prepare("SELECT id FROM feedback WHERE message = ?").get("Bo's").id, two.id);
    assert.equal((await t.call("DELETE", url(two), undefined, admin.cookie)).status, 404);
    assert.deepEqual(messagesIn(t.db), ["one", "Bo's"]);
  } finally {
    t.close();
  }
});

test("the index on (created_at, id) is made on a new database and an existing one, and the admin's page reads by it", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "feedback-index-"));
  const columns = (db) => db.prepare("PRAGMA index_info(feedback_created)").all().map((c) => c.name);
  let db;
  try {
    db = openDb(path.join(dir, "test.db"));
    assert.deepEqual(columns(db), ["created_at", "id"], "a new database");
    db.exec("DROP INDEX feedback_created"); // as a database made before it
    db.close();
    db = openDb(path.join(dir, "test.db"));
    assert.deepEqual(columns(db), ["created_at", "id"], "an existing one, at its next start");
    // The route's own statement, as it prepared it.
    const t = await start({}, db);
    try {
      const admin = await t.register("Al");
      setAdmins(db, [admin.body.user.id]);
      const prepare = db.prepare;
      let sql;
      db.prepare = (text) => {
        if (/FROM feedback f/.test(text)) sql = text;
        return prepare.call(db, text);
      };
      assert.equal((await t.call("GET", "/api/admin/feedback", undefined, admin.cookie)).status, 200);
      delete db.prepare;
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("9999-12-31 23:59:59", 1).map((r) => r.detail).join("; ");
      assert.match(plan, /feedback_created/);
      assert.doesNotMatch(plan, /TEMP B-TREE/, "nothing is sorted");
    } finally {
      t.close();
    }
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("every text that says how long a message is kept says feedbackDays", () => {
  const days = `up to ${LIMITS.feedbackDays} days`;
  const note = /"(Do not write anything you want kept private\. Your message is saved [^"]*)"/.exec(read("public/app.js"))?.[1];
  assert.ok(note?.includes(days), "the website's card");
  assert.ok(read("ios/Packages/SnapLogCore/Sources/SnapLogCore/Feedback.swift").includes(note), "the iPhone app's card, in the same words");
  assert.ok(read("docs/legal/privacy-policy.md").includes(`Each message is stored with your name for ${days}.`));
  assert.ok(read("docs/legal/consumer-health-data-policy.md").includes(`A feedback message is stored with your name for ${days}`));
  assert.ok(read("public/app.js").includes(`Each message is deleted ${LIMITS.feedbackDays} days after it was sent.`), "the admin's card");
});

// The page runs only in a browser, so the admin's card is cut out of public/app.js and run with stand-ins.
test("the admin's card deletes a message in two steps, and drops one that is already gone", async () => {
  const source = read("public/app.js");
  const from = source.indexOf("function feedbackReadCard() {");
  const code = source.slice(from, source.indexOf("\n}\n", from) + 2);
  assert.ok(from >= 0);
  const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k !== false && k != null) });
  const buttons = (node, found = []) => {
    if (node.tag === "button") found.push(node);
    for (const kid of node.kids ?? []) buttons(kid, found);
    return found;
  };
  const m = (id, message) => ({ id, user_id: 2, name: "Ann", created_at: "2026-12-02 12:00:00", message });
  const state = { user: { role: "admin" }, feedbackList: { messages: [m(3, "c"), m(2, "b"), m(1, "a")], next_before: null, error: "" } };
  const sent = [];
  let answer = null;
  const api = async (method, url) => {
    sent.push([method, decodeURIComponent(url)]);
    if (answer) throw answer;
    return { ok: true };
  };
  const card = new Function("state", "h", "api", "run", "render", `${code}\nreturn feedbackReadCard;`)(state, el, api, (text, fn) => fn(), () => {});
  const press = async (label, nth = 0) => {
    buttons(card()).filter((b) => b.kids[0] === label)[nth].attrs.onclick();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const left = () => state.feedbackList.messages.map((x) => x.message).join("");

  await press("Delete…", 1);
  assert.equal(sent.length, 0, "the first press only asks");
  await press("Keep it");
  assert.equal(buttons(card()).filter((b) => b.kids[0] === "Delete…").length, 3, "kept, and nothing asked");
  await press("Delete…", 1);
  await press("Delete for good");
  assert.deepEqual(sent, [["DELETE", "/api/admin/feedback/2026-12-02 12:00:00,2"]]);
  assert.equal(left(), "ca");

  answer = Object.assign(new Error("The server had a problem."), { status: 500 });
  await press("Delete…");
  await press("Delete for good");
  assert.equal(left(), "ca", "a failure keeps it");
  assert.equal(state.feedbackList.error, "The server had a problem.");
  answer = Object.assign(new Error("That message has already been deleted."), { status: 404 });
  await press("Delete for good");
  assert.equal(left(), "a", "already gone: off the list, with no error");
  assert.equal(state.feedbackList.error, "");
});
