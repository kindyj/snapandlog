// Barcodes a store made up for itself (issue #99): which numbers `storeBarcode` in
// server/barcode.js counts as one, checked against the GS1 General Specifications, release 26.0
// (January 2026), and what the barcode routes do with one.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { FAKE_MISS_BARCODE, fakeBarcodeLookup, normalizeBarcode, storeBarcode, upcEToUpcA } from "../server/barcode.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

/** The digits given with their GS1 check digit added, so a test can make any number it needs. */
function withCheck(digits) {
  const padded = digits.padStart(13, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return digits + ((10 - (sum % 10)) % 10);
}

/** What storeBarcode says of a barcode as it is printed, after the route's own normalising. */
function kind(code) {
  const gtin = normalizeBarcode(code);
  assert.ok(gtin, `${code} has a good check digit`);
  return storeBarcode(gtin);
}

// A food weighed and priced in a US store: a 2, item 12345, a price check digit, $19.95.
const WEIGHED = withCheck("21234501995");

test("a UPC-A starting 2 is weighed in the store, in every form", () => {
  // The UPC-A as scanned, its EAN-13 form (GS1 Prefix 02) and the stored 14-digit form.
  for (const code of [WEIGHED, `0${WEIGHED}`, `00${WEIGHED}`]) assert.equal(kind(code), "weighed", code);
});

test("a company's own numbers are store numbers: EAN-13 20 to 29, UPC-A 4, EAN-8 0 and 2, and the UPC-Es GS1 keeps for stores", () => {
  // GS1 Prefixes 20 to 29 can be a company's fixed-weight packs as well as weighed food (2.1.11.4).
  for (let prefix = 20; prefix <= 29; prefix++) {
    const code = withCheck(`${prefix}1234500123`);
    assert.equal(code.length, 13);
    assert.equal(kind(code), "store", code);
  }
  const upc4 = withCheck("41234567890");
  for (const code of [upc4, `0${upc4}`]) assert.equal(kind(code), "store", code); // GS1 Prefix 04
  // RCN-8 Prefixes 0 and 2. 00125307 is a Trader Joe's food on Open Food Facts.
  for (const code of ["00125307", withCheck("0765432"), withCheck("2345678")]) assert.equal(kind(code), "store", code);
  // Figure 2-1: the first and last local assigned code, retailer zero-suppression code and
  // velocity code, as UPC-Es. The scanner sends a UPC-E as its UPC-A, as upcEToUpcA makes it.
  const figure = {
    "00100052": "001000000052", "00799997": "007999000097", // local assigned codes
    "00110004": "001000001004", "00599902": "005000009992", // retailer zero-suppression codes
    "00000000": "000000000000", "00099907": "000000009997", // velocity codes
  };
  for (const [upcE, upcA] of Object.entries(figure)) {
    assert.equal(upcEToUpcA(upcE), upcA);
    assert.equal(kind(upcA), "store", `UPC-E ${upcE}`);
  }
});

test("a product's own number is never taken for a store's", () => {
  const ordinary = [
    "051500255162", // a UPC-A (Jif)
    "012000002977", // the UPC-A of UPC-E 01229707
    "4006381333931", // an EAN-13 that starts with 4, but 400 is Germany, not 04
    "5901234123457",
    "9780201379624", // a book's ISBN
    "96385074", // an EAN-8
    withCheck("30045044410"), // a UPC-A starting 3, for medicines
    withCheck("12345678901"),
    withCheck("00800000005"), // beside the local assigned codes, which stop at 007999
    withCheck("1021234501995"), // a GTIN-14 for a case; RCNs have no 14-digit form
  ];
  for (const code of ordinary) assert.equal(kind(code), null, code);
});

test("FAKE_AI's always-miss barcode is an ordinary number, so it still shows the plain label path", async () => {
  // It was 00000000, an EAN-8 starting 0: a store's own number, which takes another path.
  assert.equal(kind(FAKE_MISS_BARCODE), null);
  assert.equal(await fakeBarcodeLookup(normalizeBarcode(FAKE_MISS_BARCODE)), null);
  assert.equal(kind("00000000"), "store");
});

// The routes, on a server of their own whose outside databases and clock are stubbed.
let server;
let base;
let db;
let app;
let clock = Date.now();
const outside = new Map(); // what the outside databases know, by 14-digit key
const asked = []; // every key they were asked for
// Every request here comes from one address; how store numbers meet the limits is in outside-lookups.test.js.
const NO_LOOKUP_LIMITS = { outsidePerMinute: 1000, outsidePerDay: 1000, outsideVisitorPerMinute: 1000, outsideAllPerMinute: 1000 };
before(async () => {
  db = openDb(":memory:");
  const lookupBarcode = async (gtin) => {
    asked.push(gtin);
    return outside.get(gtin) ?? null;
  };
  app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, limits: NO_LOOKUP_LIMITS,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A server of its own with some limits changed, whose databases know every barcode. */
async function siteWith(limits) {
  const own = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => BLUEBERRIES,
    readLabel: fakeLabelReader, familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock,
    limits: { ...NO_LOOKUP_LIMITS, ...limits },
  });
  const listening = await new Promise((resolve) => {
    const s = own.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { app: own, root: `http://127.0.0.1:${listening.address().port}`, close: () => listening.close() };
}

/** A new person, signed in, on this file's server or the one at `root`. Answers a function that makes their requests. */
async function person(name, root = base) {
  let cookie = "";
  const ask = async (method, url, body) => {
    const res = await fetch(root + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await ask("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  return ask;
}

const FOOD = {
  name: "Oven roasted turkey", brand: "", kcal_100g: 110, protein_100g: 18, carbs_100g: 3, fat_100g: 2,
  serving_g: 56, serving_text: "2 oz (56g)", unit: "g", source: "label",
};
const BLUEBERRIES = {
  name: "Blueberries", brand: "Trader Joe's", kcal_100g: 57, protein_100g: 0.7, carbs_100g: 14.5, fat_100g: 0.3,
  serving_g: 140, serving_text: "1 cup", unit: "g", source: "off",
};
// Shared rows: Open Food Facts' in off_products, USDA's in products (issue #120).
const catalogueRows = (gtin) =>
  db.prepare("SELECT COUNT(*) AS n FROM products WHERE barcode = ? AND user_id IS NULL").get(gtin).n +
  db.prepare("SELECT COUNT(*) AS n FROM off_products WHERE barcode = ?").get(gtin).n;
/** A catalogue row put straight in the table, as one cached before #99 would be. */
const oldCatalogueRow = (gtin) =>
  db.prepare("INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g) VALUES (?, 'Cached long ago', 1, 1, 1, 1)").run(gtin);

test("a weighed food's barcode is never looked up, and only the person who saved numbers for it gets them", async () => {
  const ann = await person("Ann");
  const bob = await person("Bob");
  const gtin = normalizeBarcode(WEIGHED);
  // Even an outside database or a cached catalogue row that holds it is not used.
  outside.set(gtin, BLUEBERRIES);
  oldCatalogueRow(gtin);
  const askedBefore = asked.length;

  for (const code of [WEIGHED, `0${WEIGHED}`, `00${WEIGHED}`]) {
    const res = await ann("GET", `/api/foods/barcode/${code}`);
    assert.equal(res.status, 404, code);
    assert.equal(res.body.store_barcode, "weighed");
    assert.match(res.body.error, /printed by the store/);
  }
  assert.equal(asked.length, askedBefore, "no outside database was asked");

  const saved = await ann("PUT", `/api/foods/barcode/${WEIGHED}`, FOOD);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.product, { barcode: `0${WEIGHED}`, ...FOOD, mine: true, store_barcode: "weighed" });
  // Ann scans the same package again for her next meal from it.
  assert.equal((await ann("GET", `/api/foods/barcode/${WEIGHED}`)).body.product.name, FOOD.name);
  // Another store can print the same number on another food, so Bob never gets Ann's numbers.
  const bobs = await bob("GET", `/api/foods/barcode/${WEIGHED}`);
  assert.equal(bobs.status, 404);
  assert.equal(bobs.body.store_barcode, "weighed");
  // Her next package of the same item has another price, so another number, which is not hers.
  assert.equal((await ann("GET", `/api/foods/barcode/${withCheck("21234502345")}`)).status, 404);
  assert.equal(asked.length, askedBefore);
});

test("a database's answer for a store's own number is a question to each person, and is never cached", async () => {
  const cat = await person("Cat");
  const dan = await person("Dan");
  const gtin = normalizeBarcode("00125307");
  outside.set(gtin, BLUEBERRIES);

  const question = { barcode: "00125307", ...BLUEBERRIES, mine: false, store_barcode: "store" };
  let res = await cat("GET", "/api/foods/barcode/00125307");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.question, question);
  const catsOffer = res.body.offer; // the answer's id, which Yes must name
  assert.equal(typeof catsOffer, "string");
  assert.equal(asked.at(-1), gtin);
  assert.equal(catalogueRows(gtin), 0, "the answer was not cached for everyone");

  // An answer is held for the person who was asked: Dan cannot keep Cat's, before or after his own scan.
  const keep = (who, offer, code = "00125307") => who("POST", `/api/foods/barcode/${code}/keep`, { offer });
  assert.equal((await keep(dan, catsOffer)).status, 409);
  const askedBefore = asked.length;
  res = await dan("GET", "/api/foods/barcode/00125307");
  assert.deepEqual(res.body.question, question, "Dan's scan asks the databases for him, and he gets the question");
  const dansOffer = res.body.offer;
  assert.notEqual(dansOffer, catsOffer);
  assert.equal(asked.length, askedBefore + 1);
  assert.equal((await keep(dan, catsOffer)).status, 409);

  // Cat says yes: it is saved as her own row, with the database's source so its credit stays,
  // and that database as where it began (issue #120).
  res = await keep(cat, catsOffer);
  assert.equal(res.status, 200, "Dan's scan did not replace the answer held for Cat");
  assert.deepEqual(res.body.product, { ...question, origin: "off", mine: true });
  res = await cat("GET", "/api/foods/barcode/00125307");
  assert.deepEqual(res.body, { product: { ...question, origin: "off", mine: true } });
  assert.equal(asked.length, askedBefore + 1, "her next scan is answered from her own row");
  res = await keep(cat, catsOffer);
  assert.equal(res.status, 409, "an answer is kept once");
  assert.match(res.body.error, /already have your own numbers/);
  assert.equal(catalogueRows(gtin), 0);

  // An answer waits half an hour for "yes"; after that, and for another barcode, there is nothing to keep.
  clock += 31 * 60_000;
  res = await keep(dan, dansOffer);
  assert.equal(res.status, 409);
  assert.match(res.body.error, /Scan the barcode again/);
  assert.equal((await keep(dan, dansOffer, withCheck("2345678"))).status, 409);
  assert.equal((await dan("GET", "/api/foods/barcode/00125307")).body.question.name, "Blueberries", "he can ask again");

  // "No" is the label path: his own numbers, which then answer him and nobody else.
  assert.equal((await dan("PUT", "/api/foods/barcode/00125307", FOOD)).status, 200);
  assert.equal((await dan("GET", "/api/foods/barcode/00125307")).body.product.name, FOOD.name);
  assert.equal((await cat("GET", "/api/foods/barcode/00125307")).body.product.name, "Blueberries");
});

test("Yes keeps only the answer on its own screen, and never replaces numbers the person saved", async () => {
  const hal = await person("Hal");
  const keep = (code, offer) => hal("POST", `/api/foods/barcode/${code}/keep`, { offer });

  // One tab shows an answer; a second tab's scan gets another (Open Food Facts resting, say, and USDA answering).
  const code = withCheck("2111111");
  outside.set(normalizeBarcode(code), BLUEBERRIES);
  const first = (await hal("GET", `/api/foods/barcode/${code}`)).body.offer;
  outside.set(normalizeBarcode(code), { ...BLUEBERRIES, name: "Something else", kcal_100g: 400, source: "usda" });
  const second = (await hal("GET", `/api/foods/barcode/${code}`)).body;
  assert.equal(second.question.kcal_100g, 400);
  let res = await keep(code, first);
  assert.equal(res.status, 409, "Yes on the first tab");
  assert.match(res.body.error, /changed since this screen was shown/);
  res = await keep(code, second.offer);
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.product.kcal_100g, res.body.product.source], [400, "usda"], "the answer the second tab showed");

  // One tab says No and saves a label; Yes on the other tab then changes nothing.
  const other = withCheck("2111112");
  outside.set(normalizeBarcode(other), BLUEBERRIES);
  const shown = (await hal("GET", `/api/foods/barcode/${other}`)).body.offer;
  const held = app.locals.pendingAnswers();
  assert.equal((await hal("PUT", `/api/foods/barcode/${other}`, FOOD)).status, 200);
  assert.equal(app.locals.pendingAnswers(), held - 1, "saving their own numbers dropped the answer held for Yes");
  res = await keep(other, shown);
  assert.equal(res.status, 409);
  assert.match(res.body.error, /already have your own numbers/);
  const mine = (await hal("GET", `/api/foods/barcode/${other}`)).body.product;
  assert.deepEqual([mine.name, mine.source], [FOOD.name, "label"]);
});

test("at most so many answers are held for Yes, the oldest going first, and expired ones are swept", async () => {
  const site = await siteWith({ pendingAnswers: 2 });
  try {
    const ivy = await person("Ivy", site.root);
    const codes = [withCheck("2200001"), withCheck("2200002"), withCheck("2200003")];
    const offers = [];
    for (const code of codes) offers.push((await ivy("GET", `/api/foods/barcode/${code}`)).body.offer);
    assert.equal(site.app.locals.pendingAnswers(), 2);
    assert.equal((await ivy("POST", `/api/foods/barcode/${codes[0]}/keep`, { offer: offers[0] })).status, 409, "the oldest went");
    assert.equal((await ivy("POST", `/api/foods/barcode/${codes[2]}/keep`, { offer: offers[2] })).status, 200);
    assert.equal(site.app.locals.pendingAnswers(), 1);
    clock += 31 * 60_000;
    await ivy("GET", `/api/foods/barcode/${withCheck("2200004")}`);
    assert.equal(site.app.locals.pendingAnswers(), 1, "the expired one was swept when a new one was added");
  } finally {
    site.close();
  }
});

test("Yes cannot keep more of a person's own numbers than an account may hold", async () => {
  const site = await siteWith({ products: 1 });
  try {
    const jo = await person("Jo", site.root);
    assert.equal((await jo("PUT", `/api/foods/barcode/${withCheck("07612345678")}`, FOOD)).status, 200);
    const code = withCheck("2300001");
    const { offer } = (await jo("GET", `/api/foods/barcode/${code}`)).body;
    const res = await jo("POST", `/api/foods/barcode/${code}/keep`, { offer });
    assert.equal(res.status, 429);
    assert.match(res.body.error, /the most an account can/);
  } finally {
    site.close();
  }
});

test("a catalogue row cached for a store's own number before is never served", async () => {
  const eve = await person("Eve");
  const known = normalizeBarcode(withCheck("2765432"));
  oldCatalogueRow(known);
  outside.set(known, BLUEBERRIES);
  // The databases are asked, and their answer is the question; the old row is not used.
  assert.equal((await eve("GET", `/api/foods/barcode/${withCheck("2765432")}`)).body.question.name, "Blueberries");
  assert.equal(asked.at(-1), known);
  // With no answer from them, a miss, not the old row.
  const unknown = withCheck("41234567812");
  oldCatalogueRow(normalizeBarcode(unknown));
  const miss = await eve("GET", `/api/foods/barcode/${unknown}`);
  assert.equal(miss.status, 404);
  assert.equal(miss.body.store_barcode, "store");
});

test("for a store's own number nobody knows, one person's numbers are never shown to another", async () => {
  const fay = await person("Fay");
  const gus = await person("Gus");
  for (const code of [withCheck("2345678"), withCheck("41234567890"), withCheck("251234500123")]) {
    const miss = await fay("GET", `/api/foods/barcode/${code}`);
    assert.equal(miss.status, 404, code);
    assert.equal(miss.body.store_barcode, "store");
    assert.match(miss.body.error, /store's own number/);
    assert.equal(asked.at(-1), normalizeBarcode(code), "the outside databases were asked");

    assert.equal((await fay("PUT", `/api/foods/barcode/${code}`, FOOD)).status, 200);
    assert.equal((await fay("GET", `/api/foods/barcode/${code}`)).body.product.mine, true);
    const his = await gus("GET", `/api/foods/barcode/${code}`);
    assert.equal(his.status, 404, `${code}: Fay's numbers are not shown to Gus`);
    assert.equal(his.body.store_barcode, "store");
  }

  // A product's own number still shares a label: what the store's numbers are kept from.
  const product = withCheck("07612345678");
  assert.equal((await fay("PUT", `/api/foods/barcode/${product}`, FOOD)).status, 200);
  const shared = await gus("GET", `/api/foods/barcode/${product}`);
  assert.equal(shared.body.product.name, FOOD.name);
  assert.equal("store_barcode" in shared.body.product, false, "nothing is said of a product's own number");
});
