import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Messages to the people who run the app (issue #101): who may send and read them, the limits,
// that they are only ever text, that they go with the account, and that the export carries them.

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
    assert.match(fourth.body.error, /3 messages, the most an account can/);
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
