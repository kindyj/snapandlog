// A phone left on an old page (issue #211): `makeVersionWatch` and `askServerVersion` in
// public/app.js, cut out of the page's source (it runs only in a browser) and run here as they are,
// with the clock, the request and the notice passed in. Plus the request the page makes, against
// the real server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const START = "const VERSION_ASK_MS";
const END = "// ---------- end of the new-version notice ----------";
const from = APP_JS.indexOf(START);
assert.ok(from > 0 && APP_JS.indexOf(END) > from, "public/app.js no longer has the new-version block; update test/stale-page.test.js");
const { makeVersionWatch, askServerVersion } = new Function(
  `${APP_JS.slice(from, APP_JS.indexOf("const versionWatch = makeVersionWatch("))}\nreturn { makeVersionWatch, askServerVersion };`,
)();

const MIN = 60 * 1000;
function rig(served, opts = {}) {
  const t = { now: 1_000_000, asked: 0, shown: 0, answer: served };
  const watch = makeVersionWatch({
    loaded: "old", now: () => t.now, show: () => t.shown++, ...opts,
    ask: async () => {
      t.asked++;
      if (t.answer instanceof Error) throw t.answer;
      return t.answer;
    },
  });
  return { t, watch };
}

test("a different version on return shows the notice once", async () => {
  const { t, watch } = rig("new");
  t.now += 6 * MIN;
  await watch.check();
  assert.equal(t.shown, 1);
  t.now += 60 * MIN;
  await watch.check();
  assert.equal(t.asked, 1, "no more asking once the notice is up");
  assert.equal(t.shown, 1);
});

test("the same version shows nothing", async () => {
  const { t, watch } = rig("old");
  t.now += 6 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [1, 0]);
});

test("no second request inside the interval, and none just after loading", async () => {
  const { t, watch } = rig("old");
  await watch.check();
  t.now += 4 * MIN;
  await watch.check();
  assert.equal(t.asked, 0, "the page has just loaded");
  t.now += 2 * MIN;
  await watch.check();
  await watch.check();
  t.now += 4 * MIN;
  await watch.check();
  assert.equal(t.asked, 1);
  t.now += 2 * MIN;
  await watch.check();
  assert.equal(t.asked, 2);
});

test("two returns while a request is out make one request", async () => {
  const { t, watch } = rig("old");
  t.now += 6 * MIN;
  await Promise.all([watch.check(), watch.check()]);
  assert.equal(t.asked, 1);
});

test("a failed request shows nothing and is tried again after 30 seconds", async () => {
  const { t, watch } = rig(new Error("offline"));
  t.now += 6 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [1, 0]);
  await watch.check();
  assert.equal(t.asked, 1, "not again at once");
  t.answer = "new";
  t.now += 31 * 1000;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [2, 1]);
});

test("an answer with no version (401, 403, 5xx) shows nothing and is asked again after the interval", async () => {
  const { t, watch } = rig(null);
  t.now += 6 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [1, 0]);
  t.answer = "new";
  t.now += 31 * 1000;
  await watch.check();
  assert.equal(t.asked, 1);
  t.now += 5 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [2, 1]);
});

test("an ask that never settles does not block later checks", async () => {
  const t = { now: 1_000_000, asked: 0, shown: 0 };
  const watch = makeVersionWatch({
    loaded: "old", now: () => t.now, show: () => t.shown++, bound: 10 * 1000,
    ask: () => {
      t.asked++;
      return t.asked === 1 ? new Promise(() => {}) : Promise.resolve("new");
    },
  });
  t.now += 6 * MIN;
  watch.check(); // never completes
  assert.equal(t.asked, 1);
  t.now += 5 * 1000;
  await watch.check();
  assert.equal(t.asked, 1, "still inside the bound: no second request alongside it");
  t.now += 6 * 1000; // 11 s since it started, 11 s into the 5-minute wait
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [2, 1], "past the bound a later return starts a new one");
});

test("a hung ask finishing late cannot clear a newer ask", async () => {
  const t = { now: 1_000_000, asked: 0, shown: 0 };
  let release;
  const watch = makeVersionWatch({
    loaded: "old", now: () => t.now, show: () => t.shown++, bound: 10 * 1000, interval: 60 * 1000,
    ask: () => {
      t.asked++;
      return t.asked === 1 ? new Promise((r) => (release = r)) : new Promise(() => {});
    },
  });
  t.now += 2 * MIN;
  const first = watch.check();
  t.now += 11 * 1000;
  watch.check(); // second, also hangs
  release("old");
  await first;
  t.now += 1000;
  await watch.check();
  assert.equal(t.asked, 2, "the second ask is still out");
});

test("a clock set back does not stop the checks", async () => {
  const { t, watch } = rig("old");
  t.now += 6 * MIN;
  await watch.check();
  assert.equal(t.asked, 1);
  t.now -= 24 * 60 * MIN; // set back a day
  await watch.check();
  assert.equal(t.asked, 2, "now is before the last ask: the interval counts as elapsed");
  await watch.check();
  assert.equal(t.asked, 2, "and then the interval runs from the new time");
});

test("a clock set back before the page loaded does not stop the checks", async () => {
  const { t, watch } = rig("new");
  t.now -= 24 * 60 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [1, 1]);
});

test("the notice is not shown twice when an API answer has already shown it", async () => {
  const { t, watch } = rig("new");
  watch.seen("new"); // api() saw the header
  watch.seen("new");
  assert.equal(t.shown, 1);
  t.now += 6 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [0, 1]);
  // and the other way round
  const b = rig("new");
  b.t.now += 6 * MIN;
  await b.watch.check();
  b.watch.seen("new");
  assert.equal(b.t.shown, 1);
});

test("an answer without a version, or the page's own, shows nothing", () => {
  const { t, watch } = rig("old");
  for (const v of [null, undefined, "", "old"]) watch.seen(v);
  assert.equal(t.shown, 0);
});

test("a page with no version of its own never asks", async () => {
  const { t, watch } = rig("new", { loaded: "" });
  t.now += 60 * MIN;
  await watch.check();
  assert.deepEqual([t.asked, t.shown], [0, 0]);
});

test("wired to the page's events, with no recurring timer", () => {
  assert.match(APP_JS, /addEventListener\("visibilitychange"[\s\S]{0,120}versionWatch\.check\(\)/);
  assert.match(APP_JS, /addEventListener\("pageshow", \(\) => versionWatch\.check\(\)\)/);
  assert.doesNotMatch(APP_JS.slice(from - 200, APP_JS.indexOf(END)), /setInterval/);
});

let server;
let base;
before(async () => {
  const app = createApp({ db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, readLabel: fakeLabelReader, lookupBarcode: async () => null });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("GET /api/version, signed out, answers 200 with the front-end version, uncached, and askServerVersion reads it", async () => {
  const loaded = (await (await fetch(`${base}/`)).text()).match(/<meta name="front-end-version" content="([^"]+)"/)[1];
  const res = await fetch(`${base}/api/version`, { cache: "no-store", credentials: "omit" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-front-end-version"), loaded);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("set-cookie"), null);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => realFetch(base + url, init);
  try {
    assert.equal(await askServerVersion(), loaded);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("many asks signed out are never throttled", async () => {
  for (let i = 0; i < 60; i++) assert.equal((await fetch(`${base}/api/version`)).status, 200);
});

test("a request that never answers is cut off and counts as a failure", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  try {
    await assert.rejects(askServerVersion(), /aborted/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(APP_JS, /const VERSION_ASK_MS = 10 \* 1000;/, "the bound is 10 seconds in the page");
});
