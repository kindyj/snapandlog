// The serving USDA lends a cached Open Food Facts product that has none (issue #212): when it is asked,
// what is remembered, what a failure does, and how many USDA requests one person can cause. The lookup
// is stubbed (its `borrowServing` says what USDA answered) and the app's clock is a variable.
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

let clock = Date.UTC(2026, 11, 2, 12, 0, 0);
let usdaCalls = 0;
let usdaSays = { status: "nothing" };
let usdaUp = true;
let newLookup = null; // what the lookup of a barcode nobody has cached returns
const lookupBarcode = async (gtin, outcome) => {
  if (!newLookup) return null;
  outcome.serving = newLookup.serving;
  return { ...newLookup.product };
};
lookupBarcode.available = () => true;
lookupBarcode.usdaAvailable = () => usdaUp;
lookupBarcode.borrowServing = async () => {
  usdaCalls++;
  return usdaSays;
};

const OFF = {
  name: "Chocolate Chip Sandwich Cookies", brand: "", kcal_100g: 600, protein_100g: 5, carbs_100g: 70, fat_100g: 30,
  serving_g: null, serving_text: "", unit: "g", source: "off",
};
const code = (n) => {
  const body = "5" + String(n).padStart(11, "0");
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + ((10 - (sum % 10)) % 10);
};
const gtinOf = (n) => code(n).padStart(14, "0");

let db, server, base, made = 0;
before(async () => {
  db = openDb(":memory:");
  // The real limits, as in production: 3 a minute and 60 a day for an account, 4 a minute for an address.
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, secureCookies: true,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function person(name) {
  const from = `10.2.${Math.floor(made / 250)}.${(made++ % 250) + 1}`;
  let cookie = "";
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { "X-Forwarded-For": from, ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sid = res.headers.getSetCookie().find((c) => c.startsWith("__Host-sid="));
    if (sid) cookie = sid.split(";")[0];
    return { status: res.status, body: await res.json() };
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    assert.equal((await call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  } finally {
    console.log = quiet;
  }
  return call;
}
/** Open Food Facts' shared row for a barcode, cached where the app keeps them (issue #120). */
const cache = (n, over = {}) => {
  const p = { ...OFF, ...over };
  db.prepare(
    `INSERT INTO off_products (barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(gtinOf(n), p.name, p.brand, p.kcal_100g, p.protein_100g, p.carbs_100g, p.fat_100g, p.serving_g, p.serving_text, p.unit);
};
const servingInDb = (n) => db.prepare("SELECT serving_g, serving_text FROM off_products WHERE barcode = ?").get(gtinOf(n));
const reset = () => {
  usdaCalls = 0;
  usdaSays = { status: "nothing" };
  usdaUp = true;
  newLookup = null;
};

test("a cached product with no serving gets USDA's, once, and keeps it for everyone", async () => {
  reset();
  cache(1);
  const me = await person("Ann");
  usdaSays = { status: "borrowed", serving_g: 35, serving_text: "3 cookies" };
  const first = await me("GET", `/api/foods/barcode/${code(1)}`);
  assert.equal(first.status, 200);
  assert.equal(first.body.product.serving_g, 35);
  assert.equal(first.body.product.serving_text, "3 cookies");
  assert.deepEqual({ ...servingInDb(1) }, { serving_g: 35, serving_text: "3 cookies" });
  await me("GET", `/api/foods/barcode/${code(1)}`);
  assert.equal(usdaCalls, 1, "the second scan finds the serving in the row");
  assert.equal((await (await person("Bea"))("GET", `/api/foods/barcode/${code(1)}`)).body.product.serving_g, 35);
  assert.equal(usdaCalls, 1);
});

test("USDA with nothing is remembered for the miss period; a second person does not ask again", async () => {
  reset();
  cache(2);
  const me = await person("Cy");
  const other = await person("Di");
  for (let i = 0; i < 5; i++) assert.equal((await me("GET", `/api/foods/barcode/${code(2)}`)).body.product.serving_g, null);
  assert.equal((await other("GET", `/api/foods/barcode/${code(2)}`)).status, 200);
  assert.equal(usdaCalls, 1);
  clock += 25 * 3_600_000; // past the memory
  await me("GET", `/api/foods/barcode/${code(2)}`);
  assert.equal(usdaCalls, 2, "asked again once the memory has gone");
});

test("a USDA failure is not remembered: the next scan asks again, within the limits", async () => {
  reset();
  cache(3);
  usdaSays = { status: "unreliable" };
  const me = await person("Ed");
  await me("GET", `/api/foods/barcode/${code(3)}`);
  await me("GET", `/api/foods/barcode/${code(3)}`);
  assert.equal(usdaCalls, 2);
  usdaSays = { status: "borrowed", serving_g: 40, serving_text: "40 g" };
  assert.equal((await me("GET", `/api/foods/barcode/${code(3)}`)).body.product.serving_g, 40);
  // While USDA is being left alone (back-off) it is not asked at all.
  cache(4);
  usdaUp = false;
  const before = usdaCalls;
  assert.equal((await me("GET", `/api/foods/barcode/${code(4)}`)).status, 200);
  assert.equal(usdaCalls, before);
});

test("it is never asked for a row that has a serving, a text, or is a person's own, and never changes those", async () => {
  reset();
  cache(5, { serving_g: 30 });
  cache(6, { serving_text: "2 cookies" });
  const ann = await person("Fay");
  usdaSays = { status: "borrowed", serving_g: 99, serving_text: "99 g" };
  for (const n of [5, 6]) await ann("GET", `/api/foods/barcode/${code(n)}`);
  assert.equal(usdaCalls, 0);
  assert.equal(servingInDb(5).serving_g, 30);
  assert.equal(servingInDb(6).serving_g, null);
  // A person's own row with no serving is theirs: the borrow fills only the shared row, and only where empty.
  cache(9);
  const mine = await person("Gus");
  const put = await mine("PUT", `/api/foods/barcode/${code(9)}`, { ...OFF, source: "edit", serving_g: null });
  assert.equal(put.status, 200);
  const before = usdaCalls;
  const got = await mine("GET", `/api/foods/barcode/${code(9)}`);
  assert.equal(got.body.product.mine, true);
  assert.equal(usdaCalls, before, "their own row is answered without USDA");
  assert.equal(servingInDb(9).serving_g, null, "the shared row was not touched by their own row's scan");
  // A borrow for the shared row never writes over a serving put there meanwhile.
  db.prepare("UPDATE off_products SET serving_g = 12 WHERE barcode = ?").run(gtinOf(9));
  assert.equal(servingInDb(9).serving_g, 12);
});

test("a limit leaves the product as it is, and the borrow counts as an outside lookup", async () => {
  reset();
  usdaSays = { status: "unreliable" };
  const me = await person("Hal");
  for (let n = 10; n < 16; n++) cache(n);
  const answers = [];
  for (let n = 10; n < 16; n++) answers.push((await me("GET", `/api/foods/barcode/${code(n)}`)).status);
  assert.deepEqual(answers, [200, 200, 200, 200, 200, 200], "a refusal by a limit is not an error for a product we have");
  assert.equal(usdaCalls, 3, "3 a minute for an account, and USDA is not asked past it");
});

test("the lookup that finds a new product asks once, and a nothing is remembered", async () => {
  reset();
  const me = await person("Ivy");
  newLookup = { serving: "nothing", product: OFF };
  const a = await me("GET", `/api/foods/barcode/${code(20)}`);
  assert.equal(a.status, 200);
  assert.equal(usdaCalls, 0, "that request's own lookup already asked USDA");
  await me("GET", `/api/foods/barcode/${code(20)}`);
  assert.equal(usdaCalls, 0, "remembered as nothing");
  // A failure in that first lookup: not remembered, not repeated in the same request, tried on the next scan.
  newLookup = { serving: "unreliable", product: OFF };
  await me("GET", `/api/foods/barcode/${code(21)}`);
  assert.equal(usdaCalls, 0);
  await me("GET", `/api/foods/barcode/${code(21)}`);
  assert.equal(usdaCalls, 1);
});

test("USDA requests one signed-in person can cause in an hour: none before; at most 1 per product per day when USDA has nothing, 60 a day when it fails", async () => {
  // Before this change a cached product with no serving never asked USDA at all (0 requests, however often scanned).
  reset();
  cache(30);
  const me = await person("Jo");
  for (let i = 0; i < 180; i++) {
    clock += 20_000; // a scan every 20 seconds for an hour
    await me("GET", `/api/foods/barcode/${code(30)}`);
  }
  assert.equal(usdaCalls, 1, "USDA had nothing: one request in the hour");
  reset();
  usdaSays = { status: "unreliable" };
  cache(31);
  const you = await person("Kim");
  for (let i = 0; i < 180; i++) {
    clock += 20_000;
    await you("GET", `/api/foods/barcode/${code(31)}`);
  }
  assert.equal(usdaCalls, 60, "USDA failing: the account's 60 outside lookups a day are the most");
});
