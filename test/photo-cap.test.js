import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

// The cap on photo downloads per account per UTC day (issue #287).

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1000, 7)]);

async function start(limits = {}, db = openDb(":memory:")) {
  let clock = Date.parse("2026-12-02T12:00:00Z");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, limits,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function person(name, photos = 2) {
    const reg = await fetch(`${base}/api/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    const cookie = reg.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
    const id = (await reg.json()).user.id;
    const insert = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-12-01', 'm', 'photo', ?)");
    for (let i = 0; i < photos; i++) insert.run(id, JPEG);
    return { id, get: (url, method = "GET", headers = {}) => fetch(base + url, { method, headers: { cookie, ...headers } }) };
  }
  return { db, person, setClock: (ms) => (clock = ms), clock: () => clock, close: () => server.close() };
}

const zip = async (who) => who.get("/api/export/photos");

test("the figure is 3 a day", () => {
  assert.equal(LIMITS.photoDownloadsPerDay, 3);
});

test("a fourth photo download in a UTC day is refused with when to come back, and the next day allows it", async () => {
  const t = await start();
  try {
    const ann = await t.person("Ann");
    for (let i = 0; i < 3; i++) {
      const res = await zip(ann);
      assert.equal(res.status, 200);
      await res.arrayBuffer();
    }
    const refused = await zip(ann);
    assert.equal(refused.status, 429);
    // 12:00 UTC to the next midnight.
    assert.equal(refused.headers.get("retry-after"), String(12 * 3600));
    const body = await refused.json();
    assert.match(body.error, /3 times today/);
    assert.match(body.error, /after 00:00 UTC/);
    // The check the page makes first says the same, and takes no place.
    assert.equal((await ann.get("/api/export/photos", "HEAD")).status, 429);
    // The data export is never capped.
    for (let i = 0; i < 5; i++) {
      const res = await ann.get("/api/export");
      assert.equal(res.status, 200);
      await res.arrayBuffer();
    }
    // Midnight UTC: allowed again, and the old day's row is swept.
    t.setClock(Date.parse("2026-12-03T00:00:00Z"));
    assert.equal((await ann.get("/api/export/photos", "HEAD")).status, 200);
    const next = await zip(ann);
    assert.equal(next.status, 200);
    await next.arrayBuffer();
    assert.deepEqual(t.db.prepare("SELECT utc_day, n FROM export_days").all().map((r) => ({ ...r })), [{ utc_day: "2026-12-03", n: 1 }]);
  } finally {
    t.close();
  }
});

test("a HEAD costs no place, and one person's downloads never count against another's", async () => {
  const t = await start();
  try {
    const ann = await t.person("Ann");
    const ben = await t.person("Ben");
    for (let i = 0; i < 10; i++) assert.equal((await ann.get("/api/export/photos", "HEAD")).status, 200);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0);
    for (let i = 0; i < 3; i++) await (await zip(ann)).arrayBuffer();
    assert.equal((await zip(ann)).status, 429);
    const res = await zip(ben);
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    assert.equal(t.db.prepare("SELECT n FROM export_days WHERE user_id = ?").get(ben.id).n, 1);
  } finally {
    t.close();
  }
});

test("a download that is started and dropped still counts, and a person with no photo uses no place", async () => {
  const t = await start({ photoDownloadsPerDay: 1 });
  try {
    const ann = await t.person("Ann", 150);
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000, 5)]);
    t.db.prepare("UPDATE meals SET thumb = ? WHERE user_id = ?").run(big, ann.id);
    const res = await zip(ann);
    assert.equal(res.status, 200);
    await res.body.cancel();
    let again;
    for (let tries = 0; tries < 50; tries++) {
      again = await zip(ann);
      if (again.status !== 429 || (await again.json()).error.includes("times today") || tries === 49) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(again.status, 429);
    assert.equal(again.headers.get("retry-after"), String(12 * 3600));
    const none = await t.person("None", 0);
    for (let i = 0; i < 3; i++) {
      const r = await zip(none);
      assert.equal(r.status, 200);
      await r.arrayBuffer();
    }
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days WHERE user_id = ?").get(none.id).n, 0);
  } finally {
    t.close();
  }
});

test("the count goes with the account", async () => {
  const t = await start();
  try {
    const ann = await t.person("Ann");
    await (await zip(ann)).arrayBuffer();
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days WHERE user_id = ?").get(ann.id).n, 1);
    t.db.prepare("DELETE FROM users WHERE id = ?").run(ann.id);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0);
  } finally {
    t.close();
  }
});

test("a disk that is full does not stop the download: it is sent uncounted, and HEAD and GET agree", async () => {
  const real = openDb(":memory:");
  let full = false;
  // As test/dbsize.test.js does: writes to export_days fail with SQLITE_FULL (13), reads go through.
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql) => {
          const statement = target.prepare(sql);
          if (!full || !/export_days/.test(sql) || /^\s*SELECT/.test(sql)) return statement;
          const fail = () => {
            throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13, errstr: "database or disk is full" });
          };
          return { run: fail, get: fail, all: fail };
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const t = await start({}, db);
  const said = [];
  const log = console.error;
  console.error = (...a) => said.push(a.join(" "));
  try {
    const ann = await t.person("Ann", 3);
    full = true;
    assert.equal((await ann.get("/api/export/photos", "HEAD")).status, 200);
    const res = await zip(ann);
    assert.equal(res.status, 200);
    assert.ok((await res.arrayBuffer()).byteLength > 22);
    assert.match(said.join("\n"), /DATABASE FULL: the photo download count could not be written/);
    full = false;
    assert.equal(real.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0, "uncounted");
  } finally {
    console.error = log;
    t.close();
  }
});

test("a photo request the browser marks as from another site is refused before it is counted", async () => {
  const t = await start();
  try {
    const ann = await t.person("Ann");
    const cross = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
    for (const site of ["cross-site", "same-site"]) {
      for (let i = 0; i < 4; i++) assert.equal((await ann.get("/api/export/photos", "GET", { ...cross, "Sec-Fetch-Site": site })).status, 403);
    }
    assert.equal((await ann.get("/api/export/photos", "HEAD", { "Sec-Fetch-Site": "cross-site" })).status, 403);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0);
    // The page's own download (same-origin), an address typed or bookmarked (none), and a client
    // that sends no such header (curl, the iPhone app) all work and count.
    for (const headers of [{ "Sec-Fetch-Site": "same-origin" }, { "Sec-Fetch-Site": "none" }, {}]) {
      const res = await ann.get("/api/export/photos", "GET", headers);
      assert.equal(res.status, 200, JSON.stringify(headers));
      await res.arrayBuffer();
    }
    assert.equal(t.db.prepare("SELECT n FROM export_days").get().n, 3);
    assert.equal((await zip(ann)).status, 429);
  } finally {
    t.close();
  }
});

test("a download that fails before its first byte gives its place back", async () => {
  let t;
  t = await start({
    zip: { bytes: 5000 },
    // Between the list and the first read, the first photo grows past what the ZIP holds here.
    exportHook: async (number) => {
      if (number === 0) t.db.prepare("UPDATE meals SET thumb = ? WHERE id = (SELECT MIN(id) FROM meals)").run(Buffer.alloc(6000, 1));
    },
  });
  const log = console.error;
  console.error = () => {};
  try {
    const ann = await t.person("Ann", 2);
    const res = await zip(ann);
    assert.equal(res.status, 500);
    await res.text();
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0, "the place came back");
  } finally {
    console.error = log;
    t.close();
  }
});

test("ten at once from one account take at most 3 places", async () => {
  const t = await start();
  try {
    const ann = await t.person("Ann");
    const statuses = await Promise.all(Array.from({ length: 10 }, async () => {
      const res = await zip(ann);
      await res.arrayBuffer();
      return res.status;
    }));
    assert.ok(statuses.filter((s) => s === 200).length <= 3);
    assert.ok(t.db.prepare("SELECT n FROM export_days").get().n <= 3);
  } finally {
    t.close();
  }
});
