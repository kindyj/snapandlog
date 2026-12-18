// The real lookup code (`makeBarcodeLookup`) against a stubbed network that fails in every
// way an outside food database can (issues #35 and #83): Open Food Facts and USDA, timeouts,
// a 500, a body that is not JSON, a dropped connection, a redirect, a huge answer, the
// back-off after a 429 or 503, and that nothing logged holds the USDA key. `fetch` and the
// clock are injected; only the two timeout tests wait, 20 ms each.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { makeBarcodeLookup, normalizeBarcode } from "../server/barcode.js";

const UPC_A = "869759000149";
const GTIN = normalizeBarcode(UPC_A);
const KEY = "SECRET-usda-key-123";
const food = (extra = {}) => ({
  gtinUpc: UPC_A, description: "CREAMY PEANUT BUTTER", brandName: "NUTTY", publishedDate: "2024-01-01",
  servingSize: 32, servingSizeUnit: "g",
  foodNutrients: [{ nutrientId: 1008, value: 600 }, { nutrientId: 1003, value: 25 }, { nutrientId: 1005, value: 20 }, { nutrientId: 1004, value: 50 }],
  ...extra,
});
const OFF_PRODUCT = {
  status: 1,
  product: {
    code: "0869759000149", product_name: "Peanut Butter", brands: "Nutty", serving_quantity: 32, serving_size: "2 tbsp (32 g)",
    nutriments: { "energy-kcal_100g": 588, proteins_100g: 25, carbohydrates_100g: 20, fat_100g: 50 },
  },
};
const isOff = (url) => String(url).includes("openfoodfacts.org");
// Open Food Facts' documented "no such product": JSON with status 0 (a 404; its API also answers a code it calls invalid with a 200).
const offMisses = () => Response.json({ status: 0, status_verbose: "product not found" }, { status: 404 });
// USDA's documented "nothing found": a 200 whose list of foods is empty.
const usdaMisses = () => Response.json({ totalHits: 0, foods: [] });

/** Runs `lookup(GTIN)`: the product, the outcome, and everything logged with console.error. */
async function run(fetch, options = {}) {
  const logged = [];
  const spy = mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  // AbortSignal.timeout's timer does not keep the process alive, so a test waiting on one needs this.
  const keepAlive = setInterval(() => {}, 5);
  try {
    const outcome = {};
    const product = await makeBarcodeLookup({ fetch, ...options })(GTIN, outcome);
    return { product, outcome, logged };
  } finally {
    clearInterval(keepAlive);
    spy.mock.restore();
  }
}
/** A stream of `chunks`, then it ends, hangs or breaks. */
const streamOf = (chunks, then = "end") =>
  new ReadableStream({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
      if (then === "end") c.close();
      if (then === "error") c.error(new TypeError("terminated"));
    },
  });
/** A fetch that waits for its signal, as a real one does. */
const hangs = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

test("Open Food Facts: a product is read, and a 404 is a clean miss that may be remembered", async () => {
  const hit = await run(async (url) => (isOff(url) ? Response.json(OFF_PRODUCT) : offMisses()));
  assert.equal(hit.product.name, "Peanut Butter");
  assert.equal(hit.product.kcal_100g, 588);
  assert.equal(hit.product.source, "off");
  const miss = await run(async () => offMisses());
  assert.equal(miss.product, null);
  assert.equal(miss.outcome.unreliable, undefined);
  const noKcal = await run(async () => Response.json({ status: 1, product: { product_name: "x", nutriments: {} } }));
  assert.equal(noKcal.product, null);
  assert.equal(noKcal.outcome.unreliable, undefined);
  const asked = [];
  await run(async (url, init) => {
    asked.push([String(url), init.headers["User-Agent"]]);
    return offMisses();
  });
  assert.match(asked[0][0], /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/0869759000149\?fields=/);
  assert.match(asked[0][1], /^SnapAndLog\//);
});

test("an answer of an unexpected shape is a miss from either source, never a thrown error", async () => {
  for (const nutriments of ["lots", [], null, { "energy-kcal_100g": {} }]) {
    const r = await run(async () => Response.json({ status: 1, product: { product_name: "x", nutriments } }));
    assert.equal(r.product, null);
  }
  for (const product of ["a string", 7, []]) {
    assert.equal((await run(async () => Response.json({ status: 1, product }))).product, null);
  }
  for (const foodNutrients of ["none", {}, null, 5, [null, 7, "x"]]) {
    const r = await run(async (url) => (isOff(url) ? offMisses() : Response.json({ foods: [food({ foodNutrients })] })), { fdcApiKey: KEY });
    assert.equal(r.product, null, JSON.stringify(foodNutrients));
  }
  const odd = await run(
    async (url) => (isOff(url) ? offMisses() : Response.json({ foods: [food({ description: { x: 1 }, servingSize: "big", brandName: [] })] })),
    { fdcApiKey: KEY },
  );
  assert.ok(odd.product === null || typeof odd.product.name === "string");
});

test("a 500, a body that is not JSON and a dropped connection are failures, each logged as what it was", async () => {
  const five = await run(async () => new Response("oops", { status: 500 }));
  assert.equal(five.product, null);
  assert.equal(five.outcome.unreliable, true);
  assert.match(five.logged[0], /HTTP 500/);
  const html = await run(async () => new Response("<html>", { status: 200 }));
  assert.equal(html.outcome.unreliable, true);
  assert.match(html.logged[0], /not JSON/);
  const refused = await run(async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  });
  assert.equal(refused.outcome.unreliable, true);
  assert.match(refused.logged[0], /no answer \(TypeError ECONNREFUSED\)/);
  const cut = await run(async () => new Response(streamOf(['{"status":'], "error"), { status: 200 }));
  assert.equal(cut.outcome.unreliable, true);
  assert.match(cut.logged[0], /connection broke/);
  assert.doesNotMatch(cut.logged[0], /not JSON/);
});

test("a timeout is logged as one, before the headers and while reading the body", async () => {
  const early = await run(hangs, { timeoutMs: 20 });
  assert.equal(early.product, null);
  assert.equal(early.outcome.unreliable, true);
  assert.match(early.logged[0], /timed out$/);
  const slow = await run(async () => new Response(streamOf(['{"status":'], "hang"), { status: 200 }), { timeoutMs: 20 });
  assert.equal(slow.outcome.unreliable, true);
  assert.match(slow.logged[0], /timed out reading the answer/);
  assert.doesNotMatch(slow.logged[0], /not JSON/);
});

test("an answer over the size limit is not read, by its declared size or by what arrives", async () => {
  const declared = await run(async () => new Response("{}", { status: 200, headers: { "content-length": "5000000" } }));
  assert.equal(declared.product, null);
  assert.equal(declared.outcome.unreliable, true);
  assert.match(declared.logged[0], /over 1000000 bytes/);
  let pulled = 0;
  const endless = new ReadableStream({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(100_000).fill(32));
    },
  });
  const streamed = await run(async () => new Response(endless, { status: 200 }));
  assert.equal(streamed.outcome.unreliable, true);
  assert.match(streamed.logged[0], /over 1000000 bytes/);
  assert.ok(pulled < 30, `stopped reading after ${pulled} chunks`);
});

test("a redirect to another host is not followed; one within the host is, a few times", async () => {
  const urls = [];
  const away = await run(
    async (url, init) => {
      urls.push(String(url));
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: `https://evil.example/steal?api_key=${KEY}` } });
    },
    { fdcApiKey: KEY },
  );
  assert.equal(away.product, null);
  assert.equal(away.outcome.unreliable, true);
  assert.equal(urls.filter((u) => u.includes("evil.example")).length, 0, "never asked the other host");
  assert.match(away.logged[0], /another host, not followed/);
  assert.ok(away.logged.every((l) => !l.includes("evil.example") && !l.includes(KEY)));
  const plain = await run(async () => new Response(null, { status: 302, headers: { location: "http://world.openfoodfacts.org/x" } }));
  assert.match(plain.logged[0], /another host/, "a downgrade to http is not followed either");
  let n = 0;
  const same = await run(async (url) => {
    if (!isOff(url)) return offMisses();
    return n++ < 2 ? new Response(null, { status: 301, headers: { location: "/api/v2/product/again" } }) : Response.json(OFF_PRODUCT);
  });
  assert.equal(same.product.name, "Peanut Butter");
  const loop = await run(async () => new Response(null, { status: 301, headers: { location: "/again" } }));
  assert.match(loop.logged[0], /too many redirects/);
});

test("429 and 503 leave a source alone for a while, by the injected clock", async () => {
  let now = 1_000_000;
  let off = 0;
  let status = 429;
  const fetch = async (url) => {
    if (isOff(url)) {
      off++;
      return new Response("busy", { status, headers: status === 429 ? { "retry-after": "120" } : {} });
    }
    return Response.json({ foods: [food()] });
  };
  const logged = [];
  const spy = mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  try {
    const lookup = makeBarcodeLookup({ fetch, now: () => now, fdcApiKey: KEY });
    const first = {};
    assert.equal((await lookup(GTIN, first))?.source, "usda", "USDA still answers while Open Food Facts is refusing");
    assert.equal(first.unreliable, true);
    assert.match(logged[0], /HTTP 429/);
    now += 119_000;
    await lookup(GTIN, {});
    assert.equal(off, 1, "not asked again inside the Retry-After");
    now += 2_000;
    await lookup(GTIN, {});
    assert.equal(off, 2, "asked again after it");
    now += 121_000; // that second 429 asked for another 120 s
    status = 503; // no Retry-After: five minutes
    await lookup(GTIN, {});
    assert.equal(off, 3);
    now += 299_000;
    await lookup(GTIN, {});
    assert.equal(off, 3);
    now += 2_000;
    await lookup(GTIN, {});
    assert.equal(off, 4);
  } finally {
    spy.mock.restore();
  }
});

test("a source being left alone makes a null unreliable, and each source has its own back-off", async () => {
  let now = 0;
  let usdaAsked = 0;
  const fetch = async (url) => {
    if (isOff(url)) return offMisses();
    usdaAsked++;
    return new Response("slow down", { status: 429 });
  };
  const spy = mock.method(console, "error", () => {});
  try {
    const lookup = makeBarcodeLookup({ fetch, now: () => now, fdcApiKey: KEY });
    const a = {};
    assert.equal(await lookup(GTIN, a), null);
    assert.equal(a.unreliable, true);
    const b = {};
    await lookup(GTIN, b);
    assert.equal(b.unreliable, true);
    assert.equal(usdaAsked, 1, "USDA was left alone");
    now += 301_000;
    await lookup(GTIN, {});
    assert.equal(usdaAsked, 2);
  } finally {
    spy.mock.restore();
  }
});

test("nothing logged holds the USDA key, whatever goes wrong", async () => {
  const withKey = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${KEY}`;
  const failures = [
    async () => new Response("no", { status: 500 }),
    async () => new Response("no", { status: 429 }),
    async () => new Response("not json", { status: 200 }),
    async () => new Response(streamOf(["{"], "error"), { status: 200 }),
    async () => {
      throw Object.assign(new TypeError(`fetch failed ${withKey}`), { cause: { code: "ECONNRESET", message: withKey } });
    },
    async () => new Response(null, { status: 302, headers: { location: withKey } }),
    async () => new Response("{}", { status: 200, headers: { "content-length": "9999999" } }),
    hangs,
  ];
  for (const f of failures) {
    const r = await run((url, init) => (isOff(url) ? offMisses() : f(url, init)), { fdcApiKey: KEY, timeoutMs: 20 });
    assert.ok(r.logged.length > 0);
    for (const line of r.logged) assert.ok(!line.includes(KEY) && !line.includes("api_key"), line);
  }
  // The key does go to USDA, as the request's own query.
  const sent = [];
  await run(async (url) => {
    sent.push(String(url));
    return offMisses();
  }, { fdcApiKey: KEY });
  assert.ok(sent.some((u) => u.includes(`api_key=${KEY}`)));
});

// ---- What counts as "the database does not have it" (only that may be remembered) ----

const withUsda = (answer) => (url) => (isOff(url) ? offMisses() : answer(url));
const html = (status) => new Response("<html>maintenance</html>", { status, headers: { "content-type": "text/html" } });

test("only each service's documented not-found answer is a clean miss", async () => {
  const cleanRun = (fetch, options) => run(fetch, options).then((r) => r.outcome.unreliable === undefined && r.product === null);
  assert.ok(await cleanRun(async () => offMisses()), "OFF 404 with status 0");
  assert.ok(await cleanRun(async () => Response.json({ status: 0 })), "OFF 200 with status 0");
  assert.ok(await cleanRun(withUsda(usdaMisses), { fdcApiKey: KEY }), "USDA 200 with an empty list");
  assert.ok(await cleanRun(withUsda(() => Response.json({ totalHits: 1, foods: [food({ gtinUpc: "869759000156" })] })), { fdcApiKey: KEY }), "USDA, other products only");
  assert.ok(await cleanRun(async () => Response.json({ status: 1, product: { product_name: "x", nutriments: {} } })), "found, but no calories to log");
});

test("everything else is unreliable and so never remembered", async () => {
  const unreliable = async (what, fetch, options) => {
    const r = await run(fetch, options);
    assert.equal(r.product, null, what);
    assert.equal(r.outcome.unreliable, true, what);
  };
  await unreliable("OFF 200 {}", async () => Response.json({}));
  await unreliable("OFF 404 as HTML", async () => html(404));
  await unreliable("OFF 404 as JSON without status 0", async () => Response.json({ oops: 1 }, { status: 404 }));
  await unreliable("OFF 404 with status 0 sent as text", async () => new Response('{"status":0}', { status: 404, headers: { "content-type": "text/plain" } }));
  await unreliable("OFF 200 status 2", async () => Response.json({ status: 2 }));
  await unreliable("OFF 200 status 1 with no product", async () => Response.json({ status: 1 }));
  await unreliable("OFF product is a string", async () => Response.json({ status: 1, product: "x" }));
  const usda = (answer) => ({ fetch: withUsda(answer), options: { fdcApiKey: KEY } });
  for (const [what, answer] of [
    ["USDA 404 as HTML", () => html(404)],
    ["USDA 404 as JSON", () => Response.json({ foods: [] }, { status: 404 })],
    ["USDA 200 {}", () => Response.json({})],
    ["USDA 200 with an error object", () => Response.json({ error: { code: "API_KEY_INVALID" } })],
    ["USDA 200 foods not a list", () => Response.json({ foods: "none" })],
    ["USDA 200 empty list as text", () => new Response('{"foods":[],"totalHits":0}', { headers: { "content-type": "text/plain" } })],
    ["USDA empty list with an error field", () => Response.json({ foods: [], totalHits: 0, error: "something" })],
    ["USDA ten other products of thousands of hits", () => Response.json({ totalHits: 4000, foods: Array.from({ length: 10 }, () => food({ gtinUpc: "869759000156" })) })],
    ["USDA empty list with no totalHits", () => Response.json({ foods: [] })],
    ["USDA foodNutrients not a list", () => Response.json({ foods: [food({ foodNutrients: "none" })] })],
  ]) {
    // Open Food Facts misses cleanly in each, so any unreliability is USDA's.
    const { fetch, options } = usda(answer);
    await unreliable(what, fetch, options);
  }
});

test("a malformed USDA answer is caught by the guard, and a hostile one by the catch, each on its own", async () => {
  const guard = await run(withUsda(() => Response.json({ foods: [food({ foodNutrients: { find: "x" } })] })), { fdcApiKey: KEY });
  assert.equal(guard.product, null);
  assert.ok(guard.logged.some((l) => /foodNutrients is not a list/.test(l)), "the guard, not the catch, answered");
  // A value whose conversion to text throws: not something JSON.parse can make from a string, so it is an object with a `toString` that is not a function.
  const hostile = await run(withUsda(() => Response.json({ foods: [food({ gtinUpc: { toString: 1 } })] })), { fdcApiKey: KEY });
  assert.equal(hostile.product, null);
  assert.equal(hostile.outcome.unreliable, true);
  assert.ok(hostile.logged.some((l) => /unexpected shape/.test(l)), "the catch answered");
});

test("a redirect is followed no more than three times, and a different port is another host", async () => {
  let calls = 0;
  const loop = await run(async () => {
    calls++;
    return new Response(null, { status: 301, headers: { location: "/again" } });
  });
  assert.equal(loop.outcome.unreliable, true);
  assert.equal(calls, 4, "the first request and three redirects");
  const port = await run(async () => new Response(null, { status: 301, headers: { location: "https://world.openfoodfacts.org:8443/x" } }));
  assert.match(port.logged[0], /another host/);
});

test("Retry-After is read as seconds or as a date, and 0 still waits the minimum", async () => {
  const waits = async (header) => {
    const base = Date.now(); // a real date, because an HTTP date is compared with the clock
    let now = base;
    let asked = 0;
    const fetch = async () => {
      asked++;
      return new Response("busy", { status: 429, headers: header === null ? {} : { "retry-after": typeof header === "function" ? header(base) : header } });
    };
    const spy = mock.method(console, "error", () => {});
    try {
      const lookup = makeBarcodeLookup({ fetch, now: () => now });
      await lookup(GTIN, {});
      for (const s of [10, 29, 31, 119, 299, 301, 3599, 3601]) {
        const before = asked;
        now = base + s * 1000;
        await lookup(GTIN, {});
        if (asked > before) return s; // the first moment it was asked again
      }
      return Infinity;
    } finally {
      spy.mock.restore();
    }
  };
  assert.equal(await waits("0"), 31, "0 is the 30-second minimum");
  assert.equal(await waits("90"), 119);
  assert.equal(await waits(null), 301, "no header: five minutes");
  assert.equal(await waits("garbage"), 301);
  assert.equal(await waits("-5"), 301, "a negative number means nothing");
  assert.equal(await waits("999999"), 3601, "no longer than an hour");
  assert.equal(await waits((base) => new Date(base + 200_000).toUTCString()), 299, "a date 200 s on is read as a date, not as five minutes");
});

test("a first 403 is five minutes, a second on the first try after it an hour; each logged so it stands out", async () => {
  let now = 0;
  let asked = 0;
  let status = 403;
  const logged = [];
  const spy = mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  try {
    const lookup = makeBarcodeLookup({ fetch: async () => (asked++, new Response("no", { status })), now: () => now });
    const outcome = {};
    await lookup(GTIN, outcome);
    assert.equal(outcome.unreliable, true);
    assert.match(logged.join("\n"), /Outside food database refusing us: .*HTTP 403.*5 minutes/);
    assert.equal(lookup.available(), false);
    now = 4 * 60_000;
    await lookup(GTIN, {});
    assert.equal(asked, 1, "left alone for the five minutes");
    now = 6 * 60_000;
    assert.equal(lookup.available(), true);
    await lookup(GTIN, {}); // refused again on the first try after the wait
    assert.match(logged.join("\n"), /HTTP 403.*60 minutes/);
    now = (6 + 59) * 60_000;
    assert.equal(lookup.available(), false);
    now = (6 + 61) * 60_000;
    assert.equal(lookup.available(), true);
    // A real answer between two 403s starts the escalation over.
    status = 500;
    await lookup(GTIN, {});
    status = 403;
    logged.length = 0;
    await lookup(GTIN, {});
    assert.match(logged.join("\n"), /HTTP 403.*5 minutes/);
  } finally {
    spy.mock.restore();
  }
});

test("a shorter wait never cuts a longer one already in force", async () => {
  let now = 0;
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const spy = mock.method(console, "error", () => {});
  try {
    const fetch = async () => {
      if (++calls === 1) {
        await gate; // a request still in flight while the source is refusing us
        return new Response("busy", { status: 429, headers: { "retry-after": "30" } });
      }
      return new Response("no", { status: 403 });
    };
    const lookup = makeBarcodeLookup({ fetch, now: () => now });
    const slow = lookup(GTIN, {});
    await lookup(GTIN, {}); // 403: five minutes
    now = 6 * 60_000;
    await lookup(GTIN, {}); // 403 again: an hour, until minute 66
    release();
    await slow; // its 429 asks for 30 seconds
    now = 60 * 60_000;
    assert.equal(lookup.available(), false, "still the hour");
  } finally {
    spy.mock.restore();
  }
});

test("only refused, reset or unreachable connections count toward the breaker, not timeouts", async () => {
  let now = 0;
  let mode = "refused";
  const logged = [];
  const spy = mock.method(console, "error", (...a) => logged.push(a.join(" ")));
  const keepAlive = setInterval(() => {}, 5);
  try {
    const fetch = async (url, init) => {
      if (mode === "answer") return offMisses();
      if (mode === "timeout") return hangs(url, init);
      if (mode === "reset-after-timeout") { // the timeout fires, and the stack then reports the socket as reset
        await new Promise((resolve) => init.signal.addEventListener("abort", resolve));
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      }
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    };
    const lookup = makeBarcodeLookup({ fetch, now: () => now, timeoutMs: 10 });
    mode = "reset-after-timeout";
    for (let i = 0; i < 8; i++) await lookup(GTIN, {});
    assert.equal(lookup.available(), true, "eight timeouts in a row do not trip it");
    mode = "refused";
    for (let i = 0; i < 4; i++) await lookup(GTIN, {});
    mode = "timeout";
    await lookup(GTIN, {}); // a timeout between: it neither counts nor clears
    mode = "refused";
    assert.equal(lookup.available(), true, "four refused so far");
    await lookup(GTIN, {});
    assert.equal(lookup.available(), false);
    assert.match(logged.join("\n"), /Outside food database refusing us: .*5 connections in a row refused, reset or unreachable \(timeouts are not counted\).*10 minutes/);
    now = 11 * 60_000;
    assert.equal(lookup.available(), true);
    // An answer starts the count again.
    for (let i = 0; i < 4; i++) await lookup(GTIN, {});
    mode = "answer";
    await lookup(GTIN, {});
    mode = "refused";
    for (let i = 0; i < 4; i++) await lookup(GTIN, {});
    assert.equal(lookup.available(), true);
  } finally {
    clearInterval(keepAlive);
    spy.mock.restore();
  }
});

test("outcome.sent counts the requests really made, and none while a source is left alone", async () => {
  let now = 0;
  const spy = mock.method(console, "error", () => {});
  try {
    const lookup = makeBarcodeLookup({ fetch: async () => new Response("busy", { status: 429 }), now: () => now });
    const first = {};
    await lookup(GTIN, first);
    assert.equal(first.sent, 1);
    const second = {};
    await lookup(GTIN, second);
    assert.equal(second.sent ?? 0, 0);
    assert.equal(second.unreliable, true);
  } finally {
    spy.mock.restore();
  }
});
