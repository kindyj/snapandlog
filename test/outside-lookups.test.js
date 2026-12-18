// What the barcode route does about the outside food databases (issue #35): remembering
// misses, the limits on asking, who is let through when the server's share runs short, and
// what the person is told. The lookup is stubbed and the app's clock is a variable, so
// nothing here waits. The server is set up as in production (behind one trusted proxy), so
// each phone calls from an address of its own, which is what the visitor limit counts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { createApp, HEALTH_CONSENT, LIMITS as DEFAULT_LIMITS } from "../server/app.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

let clock = Date.UTC(2026, 11, 2, 12, 0, 0);
const asked = [];
// What the stubbed lookup does: return a product, null (a clean miss), or null with
// `outcome.unreliable` set. `outcome.sent` is how many requests it says it sent.
let answer = () => null;
let backedOff = false;
const lookupBarcode = async (gtin, outcome) => {
  asked.push(gtin);
  outcome.sent = 1;
  return answer(gtin, outcome);
};
lookupBarcode.available = () => !backedOff;
const PRODUCT = {
  name: "Peanut butter", brand: "Jif", kcal_100g: 588, protein_100g: 25, carbs_100g: 20, fat_100g: 50,
  serving_g: 33, serving_text: "1 serving (33 g)", unit: "g", source: "off",
};
const LIMITS = {
  outsidePerMinute: 3, outsidePerDay: 6, outsideVisitorPerMinute: 4, outsideAllPerMinute: 12,
  outsideSweepAt: 2, outsideMissMs: 60 * 60_000,
};

let db, server, base, app, made = 0;
before(async () => {
  db = openDb(":memory:");
  app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, limits: LIMITS, secureCookies: true,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A new account, calling from `from` (an address of its own unless named). */
async function person(name, from = `10.1.${Math.floor(made / 250)}.${(made++ % 250) + 1}`) {
  let cookie = "";
  const quiet = console.log;
  console.log = () => {};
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
  try {
    assert.equal((await call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
  } finally {
    console.log = quiet;
  }
  call.from = from;
  return call;
}

// Valid barcodes, each with a good check digit: EAN-13s starting 5, a product's own number,
// never a store's (a key starting 000000 is an EAN-8, and one starting 0 a store's; issue #99).
const code = (n) => {
  const body = "5" + String(n).padStart(11, "0");
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + ((10 - (sum % 10)) % 10);
};
const ownNumbers = { name: "Mine", brand: "", kcal_100g: 5, protein_100g: 1, carbs_100g: 1, fat_100g: 0, serving_g: 30, serving_text: "", unit: "g", source: "label" };
const minutes = (n) => (clock += n * 60_000);
const get = (who, n) => who("GET", `/api/foods/barcode/${code(n)}`);
const down = (gtin, outcome) => {
  outcome.unreliable = true;
  return null;
};

test("the real limits are the ones in docs/barcodes-and-food-data.md", () => {
  const { outsidePerMinute, outsidePerDay, outsideVisitorPerMinute, outsideAllPerMinute } = DEFAULT_LIMITS;
  assert.deepEqual([outsidePerMinute, outsidePerDay, outsideVisitorPerMinute, outsideAllPerMinute], [3, 60, 4, 12]);
  assert.equal(DEFAULT_LIMITS.outsideVisitorPerDay, undefined, "an address has no daily limit: two accounts could lock out a shared network");
});

test("a barcode no database knows is asked about once, then remembered until it expires", async () => {
  const ann = await person("Ann");
  const c = 100001;
  asked.length = 0;
  assert.equal((await get(ann, c)).status, 404);
  assert.equal((await get(ann, c)).status, 404);
  assert.equal(asked.length, 1, "the second time came from memory");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outside_misses").get().n >= 1, true);
  minutes(61);
  assert.equal((await get(ann, c)).status, 404);
  assert.equal(asked.length, 2, "asked again after the hour");
});

test("a remembered miss never hides the person's own row, or a catalogue row", async () => {
  const bo = await person("Bo");
  const cy = await person("Cy");
  const c = 100002;
  assert.equal((await get(bo, c)).status, 404); // remembered
  assert.equal((await bo("PUT", `/api/foods/barcode/${code(c)}`, ownNumbers)).status, 200);
  assert.equal((await get(bo, c)).body.product.mine, true);
  const before = asked.length;
  assert.equal((await get(cy, c)).body.product.name, "Mine", "once the databases have said no, Bo's label read answers Cy");
  assert.equal(asked.length, before, "and the databases were not asked");
  const d = 100003;
  assert.equal((await get(cy, d)).status, 404);
  db.prepare("INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g) VALUES (?, 'Cat', 1, 1, 1, 1)")
    .run(code(d).padStart(14, "0"));
  assert.equal((await get(cy, d)).body.product.name, "Cat");
});

test("a miss is not remembered when a source failed, and the person is told to use the label", async () => {
  const di = await person("Di");
  const c = 100004;
  answer = down;
  const first = await get(di, c);
  assert.equal(first.status, 503);
  assert.equal(first.body.label, true);
  assert.match(first.body.error, /label/);
  answer = () => null;
  asked.length = 0;
  assert.equal((await get(di, c)).status, 404, "asked again, since nothing was remembered");
  assert.equal(asked.length, 1);
});

test("a stranger's label is used only after the databases clearly said no, never in place of their answer", async () => {
  const stranger = await person("Stranger");
  const victim = await person("Victim");
  const c = 110001;
  assert.equal((await stranger("PUT", `/api/foods/barcode/${code(c)}`, ownNumbers)).status, 200);
  // The databases are failing: the person is told so, and the stranger's 5 kcal is not served.
  answer = down;
  const failing = await get(victim, c);
  assert.equal(failing.status, 503);
  assert.match(failing.body.error, /not answering/);
  // The databases are being left alone (back-off): the same, and nothing is asked or counted.
  answer = () => PRODUCT;
  backedOff = true;
  asked.length = 0;
  for (let i = 0; i < 10; i++) assert.equal((await get(victim, c)).status, 503);
  assert.equal(asked.length, 0);
  backedOff = false;
  // The databases know it: their numbers win over the stranger's.
  assert.equal((await get(victim, c)).body.product.kcal_100g, 588);
  answer = () => null;
  // The databases clearly said no: now the stranger's label stands.
  const d = 110002;
  assert.equal((await stranger("PUT", `/api/foods/barcode/${code(d)}`, ownNumbers)).status, 200);
  const stands = await get(victim, d);
  assert.equal(stands.status, 200);
  assert.equal(stands.body.product.kcal_100g, 5);
  // Over a limit, the databases are not asked, so the stranger's label is not served either.
  const e = 110003;
  assert.equal((await stranger("PUT", `/api/foods/barcode/${code(e)}`, ownNumbers)).status, 200);
  const busy = await person("Busy");
  for (const n of [110010, 110011, 110012]) assert.equal((await get(busy, n)).status, 404);
  const refused = await get(busy, e);
  assert.equal(refused.status, 429);
  assert.equal(refused.body.label, true);
  minutes(1);
  assert.equal((await get(busy, e)).body.product.kcal_100g, 5, "a minute later it was asked, and said no");
});

test("one account is held to its per-minute and per-day limits, and the clock gives places back", async () => {
  const fay = await person("Fay");
  minutes(10);
  asked.length = 0;
  for (const n of [200001, 200002, 200003]) assert.equal((await get(fay, n)).status, 404);
  const refused = await get(fay, 200004);
  assert.equal(refused.status, 429);
  assert.equal(refused.body.label, true);
  assert.match(refused.body.error, /minute/);
  assert.equal(asked.length, 3, "a refusal asks nobody");
  minutes(1);
  assert.equal((await get(fay, 200004)).status, 404);
  assert.equal((await get(fay, 200005)).status, 404);
  assert.equal((await get(fay, 200006)).status, 404);
  minutes(1);
  const daily = await get(fay, 200007);
  assert.equal(daily.status, 429);
  assert.match(daily.body.error, /24 hours/);
  // A barcode already in the person's own numbers needs no outside lookup at all.
  assert.equal((await fay("PUT", `/api/foods/barcode/${code(200008)}`, ownNumbers)).status, 200);
  assert.equal((await get(fay, 200008)).status, 200);
  minutes(24 * 60);
  assert.equal((await get(fay, 200007)).status, 404, "a day later");
});

test("accounts on one address share one allowance", async () => {
  const home = "10.9.9.9";
  const [a, b, c] = [await person("Home A", home), await person("Home B", home), await person("Home C", home)];
  minutes(10);
  asked.length = 0;
  for (const n of [300001, 300002, 300003]) assert.equal((await get(a, n)).status, 404);
  assert.equal((await get(b, 300004)).status, 404, "the fourth place of the network's four");
  for (const who of [a, b, c]) {
    const refused = await get(who, 300005);
    assert.equal(refused.status, 429, "every account on the address is refused");
    if (who !== a) assert.match(refused.body.error, /your network/); // a is also at its own limit
  }
  assert.equal(asked.length, 4);
  minutes(1);
  assert.equal((await get(c, 300005)).status, 404);
  // There is no limit by the day on an address: three accounts using all of theirs (6 each) do not
  // lock a fourth out of the same network.
  let k = 310000;
  for (const round of [[b, c, b, c], [b, c, b, c], [b, c, a, a]]) {
    minutes(1);
    for (const who of round) assert.equal((await get(who, k++)).status, 404);
  }
  assert.equal(asked.length, 4 + 1 + 12, "seventeen from one address in all, more than any daily limit on it would allow");
  minutes(2);
  const d = await person("Home D", home);
  assert.equal((await get(d, 399999)).status, 404);
});

test("at a limit the answer does not depend on whether someone missed that barcode", async () => {
  const gil = await person("Gil");
  const other = await person("Other");
  minutes(10);
  assert.equal((await get(other, 400001)).status, 404); // 400001 is now a remembered miss
  for (const n of [400002, 400003, 400004]) assert.equal((await get(gil, n)).status, 404);
  const remembered = await get(gil, 400001);
  const unknown = await get(gil, 400005);
  assert.equal(remembered.status, 429);
  assert.equal(unknown.status, 429);
  assert.deepEqual(remembered.body, unknown.body);
});

test("while a source is being left alone nothing is counted", async () => {
  const hal = await person("Hal");
  minutes(10);
  backedOff = true;
  for (let i = 0; i < 10; i++) assert.equal((await get(hal, 500000 + i)).status, 503);
  backedOff = false;
  for (const n of [500101, 500102, 500103]) assert.equal((await get(hal, n)).status, 404, "none of the ten counted");
});

test("everyone together is held below Open Food Facts' limit, and answered with the label path", async () => {
  const people = [await person("Gus"), await person("Ida"), await person("Kit"), await person("Lou")];
  minutes(10);
  asked.length = 0;
  let n = 800000;
  for (const who of people) for (let i = 0; i < 3; i++) assert.equal((await get(who, n++)).status, 404);
  assert.equal(asked.length, 12);
  const full = await get(await person("Mel"), n++);
  assert.equal(full.status, 503);
  assert.equal(full.body.label, true);
  assert.match(full.body.error, /Everyone/);
  assert.equal(asked.length, 12, "the 13th was not asked");
  minutes(1);
  assert.equal((await get(people[0], n++)).status, 404);
});

test("accounts on one address cannot take more than four a minute, so others on other addresses still get in", async () => {
  const loop = [await person("Loop A", "10.8.8.8"), await person("Loop B", "10.8.8.8"), await person("Loop C", "10.8.8.8")];
  const honest = await person("Honest");
  minutes(10);
  asked.length = 0;
  let n = 810000;
  for (let r = 0; r < 4; r++) for (const who of loop) await get(who, n++);
  assert.equal(asked.length, 4, "twelve tries from one address, four sent");
  for (const k of [0, 1, 2]) assert.equal((await get(honest, n++)).status, 404, `the honest visitor's lookup ${k}`);
});

test("a found product is cached for everyone and costs one lookup", async () => {
  const ivy = await person("Ivy");
  minutes(10);
  answer = () => PRODUCT;
  asked.length = 0;
  assert.equal((await get(ivy, 400101)).body.product.kcal_100g, 588);
  assert.equal((await get(ivy, 400101)).status, 200);
  assert.equal(asked.length, 1);
  answer = () => null;
});

test("the misses table is swept of expired rows when a new one is written", async () => {
  const jo = await person("Jo");
  minutes(10 * 60);
  assert.equal((await get(jo, 500001)).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outside_misses WHERE checked_at < ?").get(clock - LIMITS.outsideMissMs).n, 0);
});

test("the in-memory counts of accounts and visitors with nothing left in their window are forgotten", async () => {
  // Several accounts have been counted by now, and the sweep runs once there are more than outsideSweepAt (2).
  assert.ok(server.listening);
  const before = app.locals.outsideCounters();
  assert.ok(before.accounts > 2, JSON.stringify(before));
  const kay = await person("Kay");
  minutes(25 * 60);
  assert.equal((await get(kay, 600001)).status, 404);
  assert.deepEqual(app.locals.outsideCounters(), { accounts: 1, visitors: 1 });
});

test("a store's own number meets the same limits, and only its misses are kept for everyone (issue #99)", async () => {
  /** The digits with their GS1 check digit added. */
  const withCheck = (digits) => {
    const padded = digits.padStart(13, "0");
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
    return digits + ((10 - (sum % 10)) % 10);
  };
  const store = (n) => withCheck(`2${String(n).padStart(6, "0")}`); // an EAN-8 starting 2
  const look = (who, barcode) => who("GET", `/api/foods/barcode/${barcode}`);
  const ned = await person("Ned");
  const ola = await person("Ola");
  minutes(10);
  asked.length = 0;

  // A clean miss is remembered for everyone, and said to be a store's own number.
  for (const who of [ned, ola]) {
    const miss = await look(who, store(1));
    assert.equal(miss.status, 404);
    assert.equal(miss.body.store_barcode, "store");
  }
  assert.equal(asked.length, 1, "Ola's scan came from the miss memory");

  // A hit is a question for each person, never cached, so Ola's scan is a lookup of her own.
  answer = () => PRODUCT;
  const offers = [];
  for (const who of [ned, ola]) {
    const { body } = await look(who, store(2));
    assert.equal(body.question.name, PRODUCT.name);
    offers.push(body.offer);
  }
  assert.equal(asked.length, 3);
  for (const table of ["products", "off_products"]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE barcode = ?`).get(store(2).padStart(14, "0")).n, 0, table);
  }
  // Ned's yes asks nobody and is counted against nothing.
  assert.equal((await ned("POST", `/api/foods/barcode/${store(2)}/keep`, { offer: offers[0] })).status, 200);
  assert.equal(asked.length, 3);

  // Ned's third lookup this minute, then the limit: its refusal, not "no database knows".
  assert.ok((await look(ned, store(3))).body.question);
  const refused = await look(ned, store(4));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.label, true);
  assert.equal(refused.body.store_barcode, undefined);
  // A remembered miss gets the same refusal, so the miss memory cannot be read past the limit.
  assert.deepEqual((await look(ned, store(1))).body, refused.body);
  // Yes is no way round the limit: with no question asked, there is nothing to keep.
  assert.equal((await ned("POST", `/api/foods/barcode/${store(4)}/keep`, { offer: offers[0] })).status, 409);
  // A weighed number is never looked up, so never refused or counted.
  const weighed = await look(ned, withCheck("21234501995"));
  assert.equal(weighed.status, 404);
  assert.equal(weighed.body.store_barcode, "weighed");
  assert.equal(asked.length, 4);

  // Back-off and a failing source are said as such, and a failure is not remembered.
  minutes(1);
  backedOff = true;
  const resting = await look(ola, store(5));
  assert.equal(resting.status, 503);
  assert.match(resting.body.error, /not answering/);
  backedOff = false;
  answer = down;
  const failing = await look(ola, store(6));
  assert.equal(failing.status, 503);
  assert.equal(failing.body.label, true);
  answer = () => null;
  const later = await look(ola, store(6));
  assert.equal(later.status, 404, "asked again, since the failure was not remembered");
  assert.equal(later.body.store_barcode, "store");
});
