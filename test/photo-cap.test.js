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

/** `real`, with each export_days statement that matches `match` failing with SQLite's `errcode` while `on()` is true. */
function failingDb(real, match, errcode, on) {
  return new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql) => {
          const statement = target.prepare(sql);
          if (!on() || !match.test(sql)) return statement;
          const fail = () => {
            throw Object.assign(new Error(`refused with ${errcode}`), { code: "ERR_SQLITE_ERROR", errcode, errstr: "refused" });
          };
          return { run: fail, get: fail, all: fail };
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Runs `fn` with console.error kept, and gives `fn` what was said so far. */
async function quietly(fn) {
  const said = [];
  const log = console.error;
  console.error = (...a) => said.push(a.join(" "));
  try {
    await fn(() => said.join("\n"));
  } finally {
    console.error = log;
  }
}

test("an I/O error on the count's write sends the ZIP uncounted", async () => {
  // SQLITE_IOERR, and two of its extended codes: IOERR_WRITE and IOERR_FSYNC.
  for (const errcode of [10, 778, 1034]) {
    const real = openDb(":memory:");
    let failing = false;
    const t = await start({}, failingDb(real, /^\s*(INSERT INTO|DELETE FROM) export_days/, errcode, () => failing));
    try {
      await quietly(async (said) => {
        const ann = await t.person("Ann", 3);
        failing = true;
        const res = await zip(ann);
        assert.equal(res.status, 200, String(errcode));
        assert.ok((await res.arrayBuffer()).byteLength > 22);
        assert.match(said(), /the photo download count could not be written/);
        assert.equal(real.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0, "uncounted");
      });
    } finally {
      t.close();
    }
  }
});

test("a failed download whose place cannot be given back still answers a plain error, and the log says so", async () => {
  // SQLITE_BUSY and SQLITE_FULL on the statement that takes one off the day's count.
  for (const errcode of [5, 13]) {
    const real = openDb(":memory:");
    const t = await start({
      zip: { bytes: 5000 },
      // Between the list and the first read, the first photo grows past what the ZIP holds here.
      exportHook: async (number) => {
        if (number === 0) real.prepare("UPDATE meals SET thumb = ? WHERE id = (SELECT MIN(id) FROM meals)").run(Buffer.alloc(6000, 1));
      },
    }, failingDb(real, /^UPDATE export_days SET n = n - 1/, errcode, () => true));
    try {
      await quietly(async (said) => {
        const ann = await t.person("Ann", 2);
        const res = await zip(ann);
        assert.equal(res.status, 500);
        assert.match(res.headers.get("content-type"), /^application\/json/, String(errcode));
        assert.equal(res.headers.get("content-disposition"), null);
        assert.equal(typeof (await res.json()).error, "string");
        assert.equal(real.prepare("SELECT n FROM export_days WHERE user_id = ?").get(ann.id).n, 1, "the place stays used");
        assert.match(said(), new RegExp(`PHOTO DOWNLOAD PLACE KEPT: user ${ann.id}\\b.*refused with ${errcode}`));
        assert.match(said(), /outgrew a plain ZIP/, "the download's own failure is logged too");
      });
    } finally {
      t.close();
    }
  }
});

test("places taken by another server between this one's statements still count against the 3", async () => {
  const real = openDb(":memory:");
  let other = null; // the id whose places "another server" takes
  let theirs = 0;
  // What a second process on the same database could do between two of this one's statements: take
  // a place, if one is left, after any statement here that reads or writes the day's count.
  const takeOne = () => {
    theirs += Number(real.prepare("UPDATE export_days SET n = n + 1 WHERE user_id = ? AND n < 3").run(other).changes);
  };
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql) => {
          const statement = target.prepare(sql);
          if (other === null || !/export_days/.test(sql) || /^\s*DELETE/.test(sql)) return statement;
          const then = (method) => (...args) => {
            const result = statement[method](...args);
            takeOne();
            return result;
          };
          return { run: then("run"), get: then("get"), all: then("all") };
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const t = await start({}, db);
  try {
    const ann = await t.person("Ann");
    // One place left.
    for (let i = 0; i < 2; i++) await (await zip(ann)).arrayBuffer();
    other = ann.id;
    const res = await zip(ann);
    await res.arrayBuffer();
    const ours = res.status === 200 ? 1 : 0;
    takeOne(); // the other server asks once more
    assert.equal(ours + theirs, 1, "the last place went to one download only");
    assert.equal(real.prepare("SELECT n FROM export_days WHERE user_id = ?").get(ann.id).n, 3);
  } finally {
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
