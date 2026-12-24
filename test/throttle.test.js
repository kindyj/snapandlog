import assert from "node:assert/strict";
import { test } from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { makeOriginCheck } from "../server/origin.js";
import { bareAddress, clientAddress, createHashCount, createThrottle } from "../server/throttle.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Addresses used below. EDGE and EDGE6 are inside Cloudflare's published ranges; the rest
// are not (they are the ranges set aside for documentation).
const EDGE = "172.64.1.1";
const EDGE6 = "2606:4700::1111";
const ANN = "203.0.113.7";
const BOB = "198.51.100.9";

/**
 * A server set up as in production (behind one trusted proxy), with its own database and a
 * clock the test moves. `send` posts JSON as a request that reached Azure's front end from
 * `peer`, which is what the front end appends to X-Forwarded-For.
 */
async function site(run) {
  let time = Date.parse("2026-12-01T12:00:00Z");
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes", secureCookies: true, now: () => time, signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const send = async (url, body, { peer, visitor, forwardedFirst } = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (peer) headers["X-Forwarded-For"] = forwardedFirst ? `${forwardedFirst}, ${peer}` : peer;
    if (visitor) headers["CF-Connecting-IP"] = visitor;
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, retryAfter: res.headers.get("retry-after"), body: await res.json() };
  };
  const quiet = console.log;
  console.log = () => {}; // the server says once how it told visitors apart
  try {
    await run({
      send,
      wait: (seconds) => (time += seconds * 1000),
      login: (name, password, from) => send("/api/login", { name, password }, from),
      register: (name, from) => send("/api/register", { name, password: "correct horse", familyCode: "pancakes", ...BOXES }, from),
    });
  } finally {
    console.log = quiet;
    server.close();
  }
}

/** Wrong passwords, each for a different name, so only the address count is in play. */
async function failTimes(login, n, from, tag) {
  for (let i = 0; i < n; i++) assert.equal((await login(`nobody-${tag}-${i}`, "wrong password", from)).status, 401);
}

test("a forwarded address is read with or without a port", () => {
  assert.equal(bareAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(bareAddress("203.0.113.7:51234"), "203.0.113.7");
  assert.equal(bareAddress("[2001:db8::1]:51234"), "2001:db8::1");
  assert.equal(bareAddress("[2001:db8::1]"), "2001:db8::1");
  assert.equal(bareAddress("2001:db8::1"), "2001:db8::1");
  assert.equal(bareAddress("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(bareAddress("not an address"), null);
  assert.equal(bareAddress("203.0.113.7x"), null);
  assert.equal(bareAddress(undefined), null);
});

test("the visitor is taken from Cloudflare's header only when Cloudflare sent the request", () => {
  // Each request goes through the origin check first, as in the app; with no ORIGIN_SECRET it lets
  // every request through (origin.test.js has the check itself).
  const check = makeOriginCheck([]);
  const req = (ip, header) => {
    const r = { ip, headers: {}, get: (name) => (name === "cf-connecting-ip" ? header : undefined) };
    check(r, null, () => {});
    return r;
  };
  assert.deepEqual(clientAddress(req(`${EDGE}:4000`, ANN)), { key: ANN, via: "cloudflare", wide: null });
  assert.deepEqual(clientAddress(req(`[${EDGE6}]:4000`, ANN)), { key: ANN, via: "cloudflare", wide: null });
  // Straight to the server: the header is whatever the visitor typed, so it is ignored.
  assert.deepEqual(clientAddress(req(`${BOB}:4000`, ANN)), { key: BOB, via: "direct", wide: null });
  // Cloudflare without a usable header falls back to the edge server's own address.
  assert.deepEqual(clientAddress(req(EDGE, "nonsense")), { key: EDGE, via: "direct", wide: null });
  // IPv6 visitors are counted by /64, however the address is written, and by /48 as well.
  assert.deepEqual(clientAddress(req(EDGE, "2001:db8:1:2:aaaa::1")), { key: "2001:db8:1:2::/64", via: "cloudflare", wide: "2001:db8:1::/48" });
  assert.equal(clientAddress(req(EDGE, "2001:DB8:1:2::ffff")).key, "2001:db8:1:2::/64");
  assert.deepEqual(clientAddress(req(EDGE, "2001:db8:1:3::1")), { key: "2001:db8:1:3::/64", via: "cloudflare", wide: "2001:db8:1::/48" });
  assert.equal(clientAddress(req(EDGE, "2001:db8::1")).wide, "2001:db8:0::/48");
  assert.equal(clientAddress(req(EDGE, "2001:db8:2:3::1")).wide, "2001:db8:2::/48");
  assert.equal(clientAddress(req("garbage", ANN)).via, "unknown");
});

test("ten failures shut out one visitor behind Cloudflare, and nobody else on the same edge server", () =>
  site(async ({ login, register, wait }) => {
    assert.equal((await register("Ann", { peer: EDGE, visitor: ANN })).status, 201);
    // Every request arrives on a new connection from the same edge server: a new port each time.
    for (let i = 0; i < 10; i++) {
      assert.equal((await login(`nobody-${i}`, "wrong password", { peer: `${EDGE}:${40000 + i}`, visitor: BOB })).status, 401);
    }
    assert.equal((await login("nobody-10", "wrong password", { peer: `${EDGE}:50000`, visitor: BOB })).status, 429);
    assert.equal((await login("Ann", "correct horse", { peer: `${EDGE}:50001`, visitor: BOB })).status, 429);
    // Ann shares the edge server with the guesser and is not held up.
    assert.equal((await login("Ann", "correct horse", { peer: `${EDGE}:50002`, visitor: ANN })).status, 200);
    wait(15 * 60 + 1);
    assert.equal((await login("Ann", "correct horse", { peer: `${EDGE}:50003`, visitor: BOB })).status, 200);
  }));

test("a visitor who skips Cloudflare cannot pick the address they are counted under", () =>
  site(async ({ login }) => {
    // Each try claims to be a new visitor, in the header and at the front of X-Forwarded-For.
    for (let i = 0; i < 10; i++) {
      const from = { peer: `${BOB}:${40000 + i}`, visitor: `192.0.2.${i}`, forwardedFirst: `192.0.2.${i}` };
      assert.equal((await login(`nobody-${i}`, "wrong password", from)).status, 401);
    }
    const from = { peer: `${BOB}:50000`, visitor: "192.0.2.200", forwardedFirst: "192.0.2.200" };
    assert.equal((await login("nobody-10", "wrong password", from)).status, 429);
  }));

test("wrong invite codes count against the visitor too", () =>
  site(async ({ send, register }) => {
    const from = (i) => ({ peer: `${EDGE}:${40000 + i}`, visitor: BOB });
    for (let i = 0; i < 10; i++) {
      const res = await send("/api/register", { name: `Guess${i}`, password: "correct horse", familyCode: `guess-${i}`, ...BOXES }, from(i));
      assert.equal(res.status, 403);
    }
    assert.equal((await register("Bob", from(10))).status, 429);
    assert.equal((await register("Ann", { peer: EDGE, visitor: ANN })).status, 201);
  }));

test("wrong passwords for one name from many addresses make the next try wait", () =>
  site(async ({ login, register, wait }) => {
    assert.equal((await register("Ann", { peer: EDGE, visitor: ANN })).status, 201);
    const from = (i) => ({ peer: EDGE, visitor: `192.0.2.${i}` }); // a new address for every guess
    for (let i = 0; i < 5; i++) assert.equal((await login("Ann", "wrong password", from(i))).status, 401);
    // The sixth wrong password starts the waits. The name is matched whatever its case.
    assert.equal((await login("ANN", "wrong password", from(5))).status, 401);
    const held = await login("ann", "wrong password", from(6));
    assert.equal(held.status, 429);
    assert.equal(held.retryAfter, "1");
    // The right password waits as well, and gets in when the wait is over.
    assert.equal((await login("Ann", "correct horse", { peer: EDGE, visitor: ANN })).status, 429);
    wait(1);
    assert.equal((await login("Ann", "wrong password", from(7))).status, 401);
    assert.equal((await login("Ann", "wrong password", from(8))).retryAfter, "2");
    wait(2);
    assert.equal((await login("Ann", "correct horse", { peer: EDGE, visitor: ANN })).status, 200);
    // Signing in wiped the count: five more wrong tries pass before any wait.
    for (let i = 10; i < 15; i++) assert.equal((await login("Ann", "wrong password", from(i))).status, 401);
    assert.equal((await login("Ann", "correct horse", { peer: EDGE, visitor: ANN })).status, 200);
  }));

test("the wait for a name never passes a minute, and a name with no account waits the same", () =>
  site(async ({ login, wait }) => {
    let longest = 0;
    let wrong = 0;
    for (let i = 0; wrong < 20; i++) {
      const res = await login("Ghost", "wrong password", { peer: EDGE, visitor: `192.0.2.${i}` });
      if (res.status === 401) wrong += 1;
      else {
        assert.equal(res.status, 429);
        longest = Math.max(longest, Number(res.retryAfter));
        wait(Number(res.retryAfter));
      }
    }
    assert.equal(longest, 60);
    // Quiet for 15 minutes and the count is forgotten.
    wait(15 * 60 + 1);
    assert.equal((await login("Ghost", "wrong password", { peer: EDGE, visitor: ANN })).retryAfter, null);
  }));

test("a long name tried at sign-in is not kept whole by the throttle", () => {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc");
  const throttle = createThrottle();
  gc();
  const before = process.memoryUsage().heapUsed;
  // Forty names of a megabyte each. Only the first 64 characters of each are the key.
  for (let i = 0; i < 40; i++) throttle.nameFailed(String(i).padStart(3, "0") + "x".repeat(1024 * 1024));
  gc();
  const kept = process.memoryUsage().heapUsed - before;
  assert.equal(throttle.size(), 40);
  assert.ok(kept < 8 * 1024 * 1024, `${Math.round(kept / 1024)} kB kept for 40 keys`);
});

test("old counts are swept out of memory", () => {
  let time = 0;
  const throttle = createThrottle({ now: () => time });
  throttle.addressFailed(ANN);
  throttle.nameFailed("Ann");
  assert.equal(throttle.size(), 2);
  time += 15 * 60 * 1000 + 1;
  throttle.sweep();
  assert.equal(throttle.size(), 0);
});

test("hashes are counted by visitor and by /48, for 15 minutes from the first, and then swept out of memory", () => {
  let time = 0;
  const count = createHashCount({ perVisitor: 2, perNetwork: 3, now: () => time });
  const ann = { key: ANN, wide: null };
  const home = { key: "2001:db8:1:1::/64", wide: "2001:db8:1::/48" };
  const nextDoor = { key: "2001:db8:1:2::/64", wide: "2001:db8:1::/48" };
  count.add(ann);
  assert.equal(count.full(ann), false);
  time += 60 * 1000;
  count.add(ann);
  assert.equal(count.full(ann), true);
  assert.equal(count.full({ key: BOB, wide: null }), false);
  count.add(home);
  count.add(home);
  assert.deepEqual([count.full(home), count.full(nextDoor)], [true, false]);
  count.add(nextDoor);
  assert.equal(count.full(nextDoor), true, "the /48 has had its three");
  assert.equal(count.size(), 4);
  time = 15 * 60 * 1000;
  assert.equal(count.full(ann), true);
  time += 1;
  assert.equal(count.full(ann), false, "15 minutes from the first of them");
  count.sweep();
  assert.equal(count.size(), 3);
  time += 60 * 1000;
  count.sweep();
  assert.equal(count.size(), 0);
});

test("a visitor may start more hashes than the ten failures that shut an address out", () => {
  assert.ok(LIMITS.hashVisitorPer15Min > 10);
  assert.ok(LIMITS.hashNetworkPer15Min > LIMITS.hashVisitorPer15Min);
});
