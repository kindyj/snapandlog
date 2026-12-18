// The USDA half of the barcode lookup, with both food databases stubbed: `makeBarcodeLookup`
// is given a `fetch` that makes Open Food Facts miss and answers USDA's search from a list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeBarcodeLookup, normalizeBarcode, upcEToUpcA, usdaBarcodeForms } from "../server/barcode.js";

const food = (gtinUpc, extra = {}) => ({
  gtinUpc,
  description: "CREAMY PEANUT BUTTER",
  brandName: "NUTTY",
  publishedDate: "2024-01-01",
  servingSize: 32,
  servingSizeUnit: "g",
  foodNutrients: [
    { nutrientId: 1008, value: 600 },
    { nutrientId: 1003, value: 25 },
    { nutrientId: 1005, value: 20 },
    { nutrientId: 1004, value: 50 },
  ],
  ...extra,
});

/** A lookup whose USDA answers with `foods`; `asked` collects the USDA addresses requested. */
function lookupWith(foods, asked = []) {
  const fetch = async (url) => {
    if (String(url).includes("openfoodfacts.org")) return new Response("{}", { status: 404 });
    asked.push(new URL(url));
    return Response.json(typeof foods === "function" ? foods() : { foods });
  };
  return makeBarcodeLookup({ fdcApiKey: "test-key", fetch });
}

const UPC_A = "869759000149";
const GTIN = normalizeBarcode(UPC_A); // 00869759000149

test("USDA is searched with every form of the barcode in one request", async () => {
  const asked = [];
  await lookupWith([], asked)(GTIN);
  assert.equal(asked.length, 1);
  assert.deepEqual(
    asked[0].searchParams.get("query").split(" ").sort(),
    ["00869759000149", "0869759000149", "869759000149", "86975900014"].sort(),
  );
  assert.equal(asked[0].searchParams.get("api_key"), "test-key");
});

test("a product is found whichever form USDA wrote its barcode in", async () => {
  // 14, 13 and 12 digits, and the UPC-A without its check digit (11).
  for (const written of ["00869759000149", "0869759000149", "869759000149", "86975900014"]) {
    const found = await lookupWith([food(written)])(GTIN);
    assert.equal(found?.name, "Creamy Peanut Butter", `gtinUpc written as ${written}`);
    assert.equal(found.kcal_100g, 600);
    assert.equal(found.source, "usda");
  }
});

test("a product USDA wrote as a UPC-E is found by its UPC-A", async () => {
  // 01229707 is the UPC-E of 012000002977 (checked against USDA 2026-12-01).
  assert.equal(upcEToUpcA("01229707"), "012000002977");
  const gtin = normalizeBarcode("012000002977");
  assert.ok(usdaBarcodeForms(gtin).includes("01229707"));
  assert.equal((await lookupWith([food("01229707")])(gtin))?.source, "usda");
});

test("every UPC-E squeezes back out of its UPC-A", () => {
  // One of each rule: last digit 0-2, 3, 4, and 5-9.
  for (const upcE of ["01229707", "01234133", "01234741", "01234558"]) {
    const upcA = upcEToUpcA(upcE);
    assert.ok(usdaBarcodeForms("00" + upcA).includes(upcE), `${upcE} from ${upcA}`);
  }
  // A UPC-A with no short form gets none: only the four other forms.
  assert.equal(usdaBarcodeForms(GTIN).length, 4);
});

test("a search result with another barcode is never taken for the product", async () => {
  assert.equal(await lookupWith([food("869759000156")])(GTIN), null);
  assert.equal(await lookupWith([food("")])(GTIN), null);
  assert.equal(await lookupWith([food(undefined)])(GTIN), null);
  // Eleven digits that are not this barcode's first eleven.
  assert.equal(await lookupWith([food("69759000149")])(GTIN), null);
});

test("the product is found behind a near miss, and the newest record wins", async () => {
  const found = await lookupWith([
    food("869759000156", { description: "SOMETHING ELSE" }),
    food(UPC_A, { description: "OLD RECIPE", publishedDate: "2020-05-01" }),
    food(UPC_A, { description: "NEW RECIPE", publishedDate: "2023-09-01" }),
  ])(GTIN);
  assert.equal(found?.name, "New Recipe");
});

test("an answer with no list of foods is a miss, not an error", async () => {
  for (const answer of [{}, { foods: null }, { foods: "none" }, { foods: [null] }]) {
    assert.equal(await lookupWith(() => answer)(GTIN), null);
  }
});

test("USDA is not asked without a key", async () => {
  let asked = 0;
  const fetch = async (url) => {
    if (!String(url).includes("openfoodfacts.org")) asked++;
    return new Response("{}", { status: 404 });
  };
  assert.equal(await makeBarcodeLookup({ fetch })(GTIN), null);
  assert.equal(asked, 0);
});

// Issue #212: Open Food Facts knows the product but gives no serving, so USDA is asked for it.
function offThenUsda(offProduct, usdaFoods, asked = []) {
  const fetch = async (url) => {
    if (String(url).includes("openfoodfacts.org")) return Response.json({ status: 1, product: offProduct });
    asked.push(new URL(url));
    return Response.json({ totalHits: usdaFoods.length, foods: usdaFoods });
  };
  return makeBarcodeLookup({ fdcApiKey: "test-key", fetch });
}
const offCookies = (extra = {}) => ({
  code: GTIN, product_name: "Chocolate Chip Sandwich Cookies", brands: "Acme",
  nutriments: { "energy-kcal_100g": 600, proteins_100g: 5, carbohydrates_100g: 70, fat_100g: 30 }, ...extra,
});
const usdaCookies = (extra = {}) => food(UPC_A, {
  description: "SANDWICH COOKIES", servingSize: 35, servingSizeUnit: "g", householdServingFullText: "3 cookies",
  foodNutrients: [{ nutrientId: 1008, value: 580 }, { nutrientId: 1003, value: 4 }, { nutrientId: 1005, value: 68 }, { nutrientId: 1004, value: 28 }],
  ...extra,
});

test("a product with no serving takes USDA's serving when its calories agree, and keeps its own numbers and source", async () => {
  const found = await offThenUsda(offCookies(), [usdaCookies()])(GTIN);
  assert.equal(found.source, "off");
  assert.equal(found.kcal_100g, 600);
  assert.equal(found.name, "Chocolate Chip Sandwich Cookies");
  assert.equal(found.serving_g, 35);
  assert.equal(found.serving_text, "3 cookies");
});

test("a serving text Open Food Facts has is never overridden: USDA is not asked, the page reads the text", async () => {
  // "2 bars (80 g)" with no quantity: USDA's 40 g would sit beside a text that says 80.
  const asked = [];
  const bars = await offThenUsda(offCookies({ serving_size: "2 bars (80 g)" }), [usdaCookies({ servingSize: 40 })], asked)(GTIN);
  assert.equal(bars.serving_g, null);
  assert.equal(bars.serving_text, "2 bars (80 g)");
  assert.equal(asked.length, 0);
  // Nor for a text the reader cannot read: it stays as Open Food Facts printed it.
  const vague = await offThenUsda(offCookies({ serving_size: "about 3 cookies" }), [usdaCookies()], asked)(GTIN);
  assert.equal(vague.serving_g, null);
  assert.equal(asked.length, 0);
  const own = await offThenUsda(offCookies({ serving_quantity: 30, serving_size: "30 g" }), [usdaCookies()], asked)(GTIN);
  assert.equal(own.serving_g, 30);
  assert.equal(asked.length, 0, "USDA is not asked when there is a serving already");
});

test("a USDA serving under 2 g is not taken; 3 g, a drink-mix stick, is", async () => {
  for (const tiny of [0.1, 1, 1.9]) assert.equal((await offThenUsda(offCookies(), [usdaCookies({ servingSize: tiny })])(GTIN)).serving_g, null, String(tiny));
  assert.equal((await offThenUsda(offCookies(), [usdaCookies({ servingSize: 3 })])(GTIN)).serving_g, 3);
  assert.equal((await offThenUsda(offCookies(), [usdaCookies({ servingSize: 2 })])(GTIN)).serving_g, 2);
});

test("borrowServing says nothing (remember it) or unreliable (do not) and never changes the product", async () => {
  const product = { ...offCookies(), serving_g: null, serving_text: "", kcal_100g: 600, unit: "g", source: "off" };
  const copy = { ...product };
  const nothing = makeBarcodeLookup({ fdcApiKey: "k", fetch: async () => Response.json({ totalHits: 0, foods: [] }) });
  assert.deepEqual(await nothing.borrowServing(GTIN, product), { status: "nothing" });
  const wrongCals = makeBarcodeLookup({ fdcApiKey: "k", fetch: async () => Response.json({ totalHits: 1, foods: [usdaCookies({ foodNutrients: [{ nutrientId: 1008, value: 100 }] })] }) });
  assert.deepEqual(await wrongCals.borrowServing(GTIN, product), { status: "nothing" });
  const good = makeBarcodeLookup({ fdcApiKey: "k", fetch: async () => Response.json({ totalHits: 1, foods: [usdaCookies()] }) });
  assert.deepEqual(await good.borrowServing(GTIN, product), { status: "borrowed", serving_g: 35, serving_text: "3 cookies" });
  const failing = (make) => makeBarcodeLookup({ fdcApiKey: "k", fetch: make });
  for (const make of [
    async () => { throw new Error("down"); },
    async () => new Response("busy", { status: 503 }),
    async () => new Response("{}", { status: 403 }),
    async () => new Response("{}", { status: 429, headers: { "Retry-After": "60" } }),
    async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
  ]) assert.deepEqual(await failing(make).borrowServing(GTIN, product), { status: "unreliable" });
  // After a 429 USDA is left alone: usdaAvailable says so, and nothing more is sent.
  let sent = 0;
  const limited = makeBarcodeLookup({ fdcApiKey: "k", fetch: async () => { sent++; return new Response("{}", { status: 429 }); } });
  assert.equal(limited.usdaAvailable(), true);
  await limited.borrowServing(GTIN, product);
  assert.equal(limited.usdaAvailable(), false);
  assert.deepEqual(await limited.borrowServing(GTIN, product), { status: "unreliable" });
  assert.equal(sent, 1);
  assert.deepEqual(product, copy);
  assert.deepEqual(await makeBarcodeLookup({ fetch: async () => Response.json({}) }).borrowServing(GTIN, product), { status: "skipped" });
  assert.deepEqual(await good.borrowServing(GTIN, { ...product, serving_text: "2 bars (80 g)" }), { status: "skipped" });
});

test("a serving from a different product is not taken: calories too far apart, another unit, no serving, a miss", async () => {
  const none = (r) => assert.equal(r.serving_g, null);
  none(await offThenUsda(offCookies(), [usdaCookies({ foodNutrients: [{ nutrientId: 1008, value: 400 }] })])(GTIN));
  none(await offThenUsda(offCookies(), [usdaCookies({ servingSizeUnit: "ml" })])(GTIN));
  none(await offThenUsda(offCookies(), [usdaCookies({ servingSizeUnit: "oz" })])(GTIN));
  none(await offThenUsda(offCookies(), [usdaCookies({ servingSize: undefined })])(GTIN));
  none(await offThenUsda(offCookies(), [food("869759000156")])(GTIN));
  none(await offThenUsda(offCookies(), [])(GTIN));
  // Just inside the margin is taken.
  assert.equal((await offThenUsda(offCookies(), [usdaCookies({ foodNutrients: [{ nutrientId: 1008, value: 520 }] })])(GTIN)).serving_g, 35);
});

test("without a USDA key, or with USDA failing, the product is still found with no serving", async () => {
  const noKey = makeBarcodeLookup({ fetch: async () => Response.json({ status: 1, product: offCookies() }) });
  assert.equal((await noKey(GTIN)).serving_g, null);
  const failing = makeBarcodeLookup({
    fdcApiKey: "test-key",
    fetch: async (url) => {
      if (String(url).includes("openfoodfacts.org")) return Response.json({ status: 1, product: offCookies() });
      throw new Error("down");
    },
  });
  const outcome = {};
  const found = await failing(GTIN, outcome);
  assert.equal(found.serving_g, null);
  assert.equal(found.name, "Chocolate Chip Sandwich Cookies");
  assert.notEqual(outcome.unreliable, true, "the extra's trouble is not the lookup's");
});
