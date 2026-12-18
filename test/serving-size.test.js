// The amount screen's starting point (issue #212): `readServingText`, `productServing` and the
// helpers beside them in public/app.js, cut out of the page's source (it runs only in a browser)
// and run here as they are. The real serving texts are from Open Food Facts records read on
// 2026-12-02 (see the PR for #212); the rest are shapes USDA's household texts take, and hostile text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(first)}; update test/serving-size.test.js`);
  return APP_JS.slice(start, end + last.length);
}
const BLOCK = fromAppJs("// ---------- serving sizes (issue #212) ----------", "// ---------- end of serving sizes ----------");
const round = (n) => Math.round(n);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
const page = new Function(
  "round", "round1", "round2", "num", "G_PER_OZ",
  `${BLOCK}\nreturn { readServingText, readCountText, servingCount, servingUnitNames, productServing, productStart, gramsPer, productPortion, amountText, amountGrams, switchUnit, unitChoices, unitNote, afterServingChange, labelBackView, typeAmount };`,
)(round, round1, round2, num, 28.3495);
const { readServingText: read, readCountText, servingUnitNames, productServing, productStart, gramsPer, productPortion, amountText, amountGrams, switchUnit, unitChoices, unitNote, afterServingChange, labelBackView, typeAmount } = page;

const product = (over = {}) => ({
  name: "Cookies", kcal_100g: 480, protein_100g: 5, carbs_100g: 70, fat_100g: 20,
  serving_g: null, serving_text: "", unit: "g", ...over,
});

// Each: [serving_size as Open Food Facts printed it, serving_quantity it gave (null when absent), what the reader should say].
// The reader runs on the text alone, so the second column is also checked against it: where the
// record had a quantity, the reader must agree with it or say nothing.
const REAL = [
  ["3g", 3, { grams: 3, unit: "g", count: null, name: null }], // Oreo (US): a typo of the record, but the reader agrees with it
  ["1 serving (33 g)", 33, { grams: 33, unit: "g", count: 1, name: null }], // Jif (US)
  ["1 can (354.9 mL)", 354.9, { grams: 354.9, unit: "ml", count: 1, name: "can" }], // Diet Coke (US)
  ["1 portion (28.3 g)", 28.3, { grams: 28.3, unit: "g", count: 1, name: null }], // Lay's (US)
  ["150.0g", 150, { grams: 150, unit: "g", count: null, name: null }], // Chobani (US)
  ["20g", 20, { grams: 20, unit: "g", count: null, name: null }],
  ["1 biscuit (10 g)", 10, { grams: 10, unit: "g", count: 1, name: "biscuit" }],
  ["23g", 23, { grams: 23, unit: "g", count: null, name: null }],
  ["1 portion (13.8 g)", 13.8, { grams: 13.8, unit: "g", count: 1, name: null }],
  ["10 g (1 tranche)", 10, { grams: 10, unit: "g", count: 1, name: "tranche" }],
  ["100 g", 100, { grams: 100, unit: "g", count: null, name: null }],
  ["30 g", 30, { grams: 30, unit: "g", count: null, name: null }],
  ["1 oatcake (12.5 g)", 12.5, { grams: 12.5, unit: "g", count: 1, name: "oatcake" }],
  ["37.5 g (1 tranche (environ 37.5 g))", 37.5, null], // nested parentheses, two weights: not read
  ["1 slice (48 g)", 48, { grams: 48, unit: "g", count: 1, name: "slice" }],
  ["40 g", 40, { grams: 40, unit: "g", count: null, name: null }],
  ["", null, null], // Cocoa Puffs (US): no serving text and no quantity at all
];

test("the real Open Food Facts serving texts: the right weight, or none", () => {
  for (const [text, quantity, want] of REAL) {
    assert.deepEqual(read(text), want, JSON.stringify(text));
    if (quantity !== null && want) assert.equal(want.grams, quantity, `${text}: the record's own quantity`);
  }
});

test("the shapes a label or USDA's household text takes", () => {
  const cases = [
    ["3 cookies (34 g)", { grams: 34, unit: "g", count: 3, name: "cookies" }],
    ["3 COOKIES (34 g)", { grams: 34, unit: "g", count: 3, name: "cookies" }],
    ["34 g (3 cookies)", { grams: 34, unit: "g", count: 3, name: "cookies" }],
    ["2 tbsp (32g)", { grams: 32, unit: "g", count: 2, name: "tbsp" }],
    ["2 Tbsp (30 mL)", { grams: 30, unit: "ml", count: 2, name: "tbsp" }],
    ["1 bar 40 g", { grams: 40, unit: "g", count: 1, name: "bar" }],
    ["1 cup (240 ml)", { grams: 240, unit: "ml", count: 1, name: "cup" }],
    ["1/2 cup (120 g)", { grams: 120, unit: "g", count: 0.5, name: "cup" }],
    ["1 1/2 cups (360 g)", { grams: 360, unit: "g", count: 1.5, name: "cups" }],
    ["½ cup (120 g)", { grams: 120, unit: "g", count: 0.5, name: "cup" }],
    ["about 15 crackers (30 g)", { grams: 30, unit: "g", count: 15, name: "crackers" }],
    ["1 oz (28 g)", { grams: 28, unit: "g", count: 1, name: null }], // the ounce is the same weight, not a second one
    ["8 fl oz (240 ml)", { grams: 240, unit: "ml", count: 8, name: null }],
    ["30 g (1 oz)", { grams: 30, unit: "g", count: 1, name: null }],
    ["2 slices (56 g)", { grams: 56, unit: "g", count: 2, name: "slices" }],
    ["1 pouch (28 grams)", { grams: 28, unit: "g", count: 1, name: "pouch" }],
    ["1 pizza (350 g)", { grams: 350, unit: "g", count: 1, name: "pizza" }],
    ["1 Stick (3g)", { grams: 3, unit: "g", count: 1, name: "stick" }], // a drink mix: real, and above the floor
    ["2 g", { grams: 2, unit: "g", count: null, name: null }],
    ["1.5 g", null], ["150.5 g", { grams: 150.5, unit: "g", count: null, name: null }], ["1.25 g", null],
    ["1 serving 30g", { grams: 30, unit: "g", count: 1, name: null }],
  ];
  for (const [text, want] of cases) assert.deepEqual(read(text), want, text);
});

test("anything with two readings is null, never a guess", () => {
  const nulls = [
    "", "   ", "about", "about a handful", "1 cup", "2 tbsp", "1 oz", "4 oz (113 g", "4 oz 113 g)", // no weight, or broken
    "2 oz", "1 lb", "1 kg", "8 fl oz", "1.5 l", // a weight in another unit only
    "30 g (35 ml)", "1 cup (240 g) (250 ml)", "2 tbsp (30 mL) (32 g)", "30g / 35g", // two weights
    "1-2 cookies (30 g)", "1 to 2 cookies (30 g)", "30-35 g", "30 – 40 g", "1 or 2 cookies (30 g)", // ranges
    "2 cookies (30 g each)", "2 cookies (15 g each) 30 g", "2 x 15 g", "2 x 15g", // each, multiplied
    "2 servings (60 g)", "3 servings (90 g)", "0 cookies (30 g)", "0 g", "-30 g", "5001 g", "9999999 g", // a serving of 2 servings, zero, too big
    "1 cookie and 1 cracker (40 g)", "1 cookie, 30 g", "1 cookie + 1 cracker 30 g", "1 cookie; 30 g", // two foods
    "serving size: 30 g", "30 g dry", "30 g (1 oz) dry", "30 g (see back)", // more words than a count
    "1.000 g", "1.500 g", "0.125 g", "1,000 g", "2.000 g", "1 cup (1.000 g)", // a dot and three digits is a thousands mark to some
    "1 g", "0.4 g", "1.9 g", "0.1 g", "1 stick (1 g)", // under the floor of 2 g
    "1 package (454 g)", "1 box (300 g)", "net wt 454 g", "total 454 g", "2 servings per container (454 g)", // the package's weight
    "1,5 cups (360 g)", "1.2.3 g", "30 g g", "g30", "30gg", "30 gm2", "30 gal", // odd numbers and units
    "3 cookies ((34 g))", "(((30 g)))", "((30 g)", "30 g)(", // parentheses
    "<b>30 g</b>", "30 g <script>", "30\ng", "30 g\u0000", "٣٠ g", "３０ g", // not a plain text
    "one cookie (30 g)", "a cookie (30 g)", "3x cookies (34 g)", "1 chocolate chip cookie bar (30 g)", // a count or name the reader will not take
  ];
  for (const text of nulls) assert.equal(read(text), null, JSON.stringify(text));
  for (const bad of [null, undefined, 42, {}, [], true]) assert.equal(read(bad), null);
});

test("a name from the record is only ever letters, at most two short words", () => {
  const hit = read("3 cookies (34 g)");
  assert.match(hit.name, /^[a-z]+$/);
  for (const text of [
    "2 <img src=x onerror=1> (30 g)", "2 cookies's (30 g)", "2 a-b (30 g)", "2 cookies cookies cookies (30 g)",
    `2 ${"a".repeat(15)} (30 g)`, `2 ${"a".repeat(14)} ${"b".repeat(14)} (30 g)x`,
  ]) {
    const r = read(text);
    if (r) assert.ok(r.name === null || /^[a-z]{2,14}(?: [a-z]{2,14})?$/.test(r.name), text);
  }
  assert.equal(read(`2 ${"a".repeat(15)} (30 g)`), null);
  assert.deepEqual(read(`2 ${"a".repeat(14)} ${"b".repeat(9)} (30 g)`)?.name, `${"a".repeat(14)} ${"b".repeat(9)}`);
  assert.equal(read(`2 ${"a".repeat(14)} ${"b".repeat(10)} (30 g)`), null, "past 24 characters");
});

test("hostile text of 120 characters is read fast and gives a weight or nothing", () => {
  const nasty = [
    "1".repeat(120), `${"1.".repeat(60)}`, `${" ".repeat(60)}30 g${" ".repeat(57)}`, `${"(".repeat(120)}`, `${"1 ".repeat(60)}`,
    `${"1/".repeat(60)}`, `30${" ".repeat(110)}g`, `${"a ".repeat(59)}30 g`, `${"1 1/2 ".repeat(20)}30 g`, `${"0".repeat(100)}30 g`,
    `${"30 g ".repeat(24)}`, `${"3".repeat(60)}.${"3".repeat(59)} g`, `${"g".repeat(120)}`, `${"1g".repeat(60)}`, `${"1 g ".repeat(30)}`,
    `${"( ".repeat(60)}`, `${") ".repeat(60)}`, `${"½".repeat(120)}`, `${"1 ".repeat(30)}cookies (30 g)`, `${"x".repeat(120)}`,
    `${"about ".repeat(20)}30 g`, `1${"0".repeat(115)} g`, `${"1 ".repeat(20)}${"a".repeat(60)} (30 g)`,
  ];
  const t0 = performance.now();
  for (let i = 0; i < 300; i++) for (const text of nasty) {
    const r = read(text.slice(0, 120));
    assert.ok(r === null || (r.grams > 0 && r.grams <= 5000));
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `${nasty.length * 300} hostile reads took ${round(ms)} ms`);
});

test("text of any length over 120 is not read", () => {
  assert.equal(read(`${"x".repeat(121)} 30 g`), null);
  assert.equal(read(`30 g ${"1".repeat(120)}`), null);
  assert.ok(read(`30 g${" ".repeat(10)}`));
});

test("a fuzz of random printable text never gives a weight that is not in the text", () => {
  const alphabet = "0123456789 .()/-gmlGMLoz tbspcupcookiesabout,x½";
  let seed = 12345;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < 20000; i++) {
    let text = "";
    const len = 1 + Math.floor(rnd() * 30);
    for (let j = 0; j < len; j++) text += alphabet[Math.floor(rnd() * alphabet.length)];
    const r = read(text);
    if (!r) continue;
    // Whatever it read, that number followed by g or ml is in the text, and it is the only weight.
    const t = text.toLowerCase();
    const found = [...t.matchAll(/(?<![\d.a-z])(\d+(?:\.\d+)?)\s*(?:g|gr|gm|grams?|ml|milliliters?|millilitres?)(?![a-z])/g)];
    assert.equal(found.length, 1, text);
    assert.equal(r.grams, round1(Number(found[0][1])), text);
  }
});

test("unit names: the one and the many, from what is printed", () => {
  assert.deepEqual(servingUnitNames("cookies", 3), { one: "cookie", many: "cookies" });
  assert.deepEqual(servingUnitNames("cookie", 1), { one: "cookie", many: "cookies" });
  assert.deepEqual(servingUnitNames("slices", 2), { one: "slice", many: "slices" });
  assert.deepEqual(servingUnitNames("pieces", 2), { one: "piece", many: "pieces" });
  assert.deepEqual(servingUnitNames("cup", 1), { one: "cup", many: "cups" });
  assert.deepEqual(servingUnitNames("cups", 1.5), { one: "cup", many: "cups" });
  assert.deepEqual(servingUnitNames("tbsp", 2), { one: "tbsp", many: "tbsp" });
  assert.deepEqual(servingUnitNames("berries", 10), { one: "berry", many: "berries" });
  assert.deepEqual(servingUnitNames("berry", 1), { one: "berry", many: "berries" });
  assert.deepEqual(servingUnitNames("glasses", 2), { one: "glass", many: "glasses" });
  assert.deepEqual(servingUnitNames("pie", 1), { one: "pie", many: "pies" });
  assert.deepEqual(servingUnitNames("potato chips", 14), { one: "potato chip", many: "potato chips" });
  assert.deepEqual(servingUnitNames("chips", 1), { one: "chip", many: "chips" });
});

test("a product with serving_g is never changed by the text", () => {
  const withG = productServing(product({ serving_g: 34, serving_text: "3 cookies (34 g)" }));
  assert.equal(withG.grams, 34);
  assert.equal(withG.derived, false);
  assert.equal(withG.unit.many, "cookies");
  // A text that disagrees, or says nothing, leaves the record's number alone and offers no unit.
  assert.deepEqual(productServing(product({ serving_g: 34, serving_text: "3 cookies (50 g)" })), { grams: 34, derived: false, unit: null });
  assert.deepEqual(productServing(product({ serving_g: 34, serving_text: "" })), { grams: 34, derived: false, unit: null });
  assert.deepEqual(productServing(product({ serving_g: 34, serving_text: "30 g" })), { grams: 34, derived: false, unit: null });
  // A record's 33 against a text's 33 g, and the 2 percent the text may differ by.
  assert.ok(productServing(product({ serving_g: 33, serving_text: "1 serving (33 g)" })));
  assert.ok(productServing(product({ serving_g: 28.3, serving_text: "10 chips (28 g)" })).unit);
  assert.equal(productServing(product({ serving_g: 100, serving_text: "3 cookies (90 g)" })).unit, null);
});

test("the three cases: a serving_g, a serving text only, and neither", () => {
  // serving_g present: one serving, as before.
  assert.deepEqual(productStart(product({ serving_g: 32, serving_text: "2 tbsp (32 g)" })), { mode: "servings", amount: "1", exact: null });
  // text only: one serving, read from the text.
  const textOnly = product({ serving_text: "3 cookies (34 g)" });
  assert.deepEqual(productStart(textOnly), { mode: "servings", amount: "1", exact: null });
  assert.deepEqual(productServing(textOnly).grams, 34);
  assert.equal(productServing(textOnly).derived, true);
  // neither: nothing typed, never 100.
  for (const none of [product(), product({ serving_text: "about a handful" }), product({ serving_text: "2 oz" })]) {
    assert.deepEqual(productStart(none), { mode: "grams", amount: "", exact: null });
    assert.equal(productServing(none), null);
  }
});

test("the text's unit must be the product's own unit: ml numbers are not read as grams, nor the reverse", () => {
  assert.equal(productServing(product({ serving_text: "1 cup (240 ml)", unit: "g" })), null);
  assert.equal(productServing(product({ serving_text: "30 g", unit: "ml" })), null);
  assert.equal(productServing(product({ serving_text: "1 cup (240 ml)", unit: "ml" })).grams, 240);
  // A record's own serving_g is never second-guessed by the text's unit.
  assert.equal(productServing(product({ serving_g: 240, serving_text: "1 cup (240 ml)", unit: "g" })).grams, 240);
});

test("two cookies of 3 cookies (34 g) are 22.7 g, with the calories to match", () => {
  const p = product({ serving_text: "3 cookies (34 g)", kcal_100g: 480 });
  const sv = productServing(p);
  assert.equal(round1(sv.unit.g), 11.3);
  const grams = round1(2 * gramsPer(p, "unit"));
  assert.equal(grams, 22.7);
  assert.equal(round((480 * grams) / 100), 109);
  assert.equal(productPortion(p, "unit", 2, grams), "2 cookies (22.7 g)");
  assert.equal(productPortion(p, "unit", 1, 11.3), "1 cookie (11.3 g)");
  assert.equal(productPortion(p, "unit", 0.5, 5.7), "0.5 cookies (5.7 g)");
  assert.equal(productPortion(p, "servings", 1, 34), "1 serving (34 g)");
  assert.equal(productPortion(p, "servings", 2.5, 85), "2.5 servings (85 g)");
  assert.equal(productPortion(p, "grams", 0, 40), "40 g");
  assert.equal(productPortion(p, "oz", 4, 113.4), "4 oz (113.4 g)");
});

test("the units convert the amount shown: servings, the label's unit, grams, ounces", () => {
  const p = product({ serving_g: 34, serving_text: "3 cookies (34 g)" });
  assert.equal(gramsPer(p, "servings"), 34);
  assert.equal(round2(gramsPer(p, "unit")), 11.33);
  assert.equal(gramsPer(p, "grams"), 1);
  assert.equal(gramsPer(p, "oz"), 28.3495);
  // 2 servings is 68 g, 6 cookies, 2.4 oz.
  const g = 2 * gramsPer(p, "servings");
  assert.equal(round1(g / gramsPer(p, "unit")), 6);
  assert.equal(round2(g / gramsPer(p, "oz")), 2.4);
  // A drink is counted in fluid ounces.
  assert.equal(gramsPer(product({ unit: "ml", serving_g: 355 }), "oz"), 29.5735);
  assert.equal(productPortion(product({ unit: "ml", serving_g: 355 }), "oz", 12, 354.9), "12 fl oz (354.9 ml)");
  // No serving known: servings and the label's unit are zero, so the screen cannot compute with them.
  assert.equal(gramsPer(product(), "servings"), 0);
  assert.equal(gramsPer(product(), "unit"), 0);
});

// The log-again reader reads the portion this screen saves.
test("itemGrams reads the new portion shapes: with a weight saved it is that weight, without one it never guesses", () => {
  const start = APP_JS.indexOf("function itemGrams(it) {");
  const end = APP_JS.indexOf("\n}\n", start) + 3;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const itemGrams = new Function("num", "round1", `${APP_JS.slice(start, end)}\nreturn itemGrams;`)(num, round1);
  const g = (portion, grams = null) => itemGrams({ portion, grams });
  // What the screen saves has `grams`, and that is what log-again uses.
  assert.equal(g("2 cookies (22.7 g)", 22.7), 22.7);
  assert.equal(g("4 oz (113.4 g)", 113.4), 113.4);
  // An old row with only the portion text: one unit is its own weight; more than one is not guessed.
  assert.equal(g("1 cookie (11.3 g)"), 11.3);
  assert.equal(g("0.5 cookies (5.7 g)"), 5.7);
  assert.equal(g("1 serving (34 g)"), 34);
  assert.equal(g("2 cookies (22.7 g)"), null);
  assert.equal(g("2.5 servings (85 g)"), null);
  assert.equal(g("4 oz (113.4 g)"), null);
  assert.equal(g("1 oz (28.3 g)"), 28.3);
  assert.equal(g("12 fl oz (354.9 ml)"), null);
  assert.equal(g("1 can (354.9 ml)"), null, "millilitres have no weight");
});

test("switching the unit keeps the exact grams: there and back is the same number, and what is saved is what was meant", () => {
  const typed = (p, mode, amount) => ({ mode, amount, exact: null });
  // 100 g with a 34 g serving: 2.94 servings, not 2.9 (98.6 g).
  const p34 = product({ serving_g: 34, serving_text: "3 cookies (34 g)" });
  let s = typed(p34, "grams", "100");
  s = switchUnit(p34, s, "servings");
  assert.equal(s.amount, "2.94");
  assert.equal(amountGrams(p34, s), 100);
  assert.equal(productPortion(p34, "servings", num(s.amount), round1(amountGrams(p34, s))), "2.94 servings (100 g)");
  s = switchUnit(p34, s, "unit");
  assert.equal(amountGrams(p34, s), 100);
  s = switchUnit(p34, s, "oz");
  assert.equal(amountGrams(p34, s), 100);
  s = switchUnit(p34, s, "grams");
  assert.deepEqual(s, { mode: "grams", amount: "100", exact: 100 });
  // 120 g with a 500 g serving: 0.24 servings, not 0.2 (100 g).
  const p500 = product({ serving_g: 500 });
  s = switchUnit(p500, typed(p500, "grams", "120"), "servings");
  assert.equal(s.amount, "0.24");
  assert.equal(amountGrams(p500, s), 120);
  assert.equal(switchUnit(p500, s, "grams").amount, "120");
  // A serving of 5000 g needs three digits; the shown amount times the unit is the grams.
  assert.equal(amountText(120, 5000), "0.024");
  // Typing takes a new exact amount: the page sets exact to null, and the grams are the typed ones.
  s = { ...s, amount: "0.5", exact: null };
  assert.equal(amountGrams(p500, s), 250);
  // Ounces and back: 2 oz is 56.7 g, and 2 oz again.
  let o = switchUnit(p34, typed(p34, "oz", "2"), "grams");
  assert.equal(o.amount, "56.7");
  assert.equal(switchUnit(p34, o, "oz").amount, "2");
  // An empty field stays empty; a unit that is not known leaves the amount alone.
  assert.deepEqual(switchUnit(p34, typed(p34, "grams", ""), "servings"), { mode: "servings", exact: null, amount: "" });
});

test("the amount shown times the unit's weight is the grams shown, for any grams and any serving", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < 5000; i++) {
    const per = round1(2 + rnd() * 600);
    const grams = round1(1 + rnd() * 1500);
    const shown = Number(amountText(grams, per));
    assert.ok(Math.abs(shown * per - grams) < 0.05 + 1e-9, `${grams} g in ${per} g: shows ${shown}`);
    // And the saved weight (to a tenth) is the one the screen showed.
    assert.equal(round1(grams), grams);
  }
});

test("a serving of 4 g, 6 g, 7 g or 9 g: three round trips each come back to the grams", () => {
  for (const per of [4, 6, 7, 9, 13]) {
    const p = product({ serving_g: per });
    for (const grams of [100, 120, 33, 250.5]) {
      let s = { mode: "grams", amount: String(grams), exact: null };
      for (let i = 0; i < 3; i++) {
        s = switchUnit(p, s, "servings");
        s = switchUnit(p, s, "oz");
        s = switchUnit(p, s, "grams");
      }
      assert.equal(round1(amountGrams(p, s)), grams);
      assert.equal(s.amount, String(grams));
    }
  }
});

// ---------- issue #215 ----------

test("unit names: a plural that cannot be formed safely is shown as printed, and a count of 1 reads right", () => {
  // "1 cup dry (40 g)": the noun is not the last word, so nothing is inflected ("Cup dries" before).
  assert.deepEqual(servingUnitNames("cup dry", 1), { one: "cup dry", many: "cup dry" });
  assert.deepEqual(servingUnitNames("cup prepared", 1), { one: "cup prepared", many: "cup prepared" });
  // Printed as many with a last word that is no plural: no way to say one, so no unit at all.
  assert.equal(servingUnitNames("cups dry", 2), null);
  // Printed as a plural with a count of 1 ("1 cookies"): the one is made from it.
  assert.deepEqual(servingUnitNames("cookies", 1), { one: "cookie", many: "cookies" });
  // Words whose plural or one is irregular are not guessed.
  assert.deepEqual(servingUnitNames("loaf", 1), { one: "loaf", many: "loaf" });
  assert.deepEqual(servingUnitNames("potato", 1), { one: "potato", many: "potato" });
  assert.deepEqual(servingUnitNames("fish", 1), { one: "fish", many: "fish" });
  assert.equal(servingUnitNames("potatoes", 3), null);
  assert.equal(servingUnitNames("loaves", 3), null);
  // The regular ones still work.
  assert.deepEqual(servingUnitNames("candy", 1), { one: "candy", many: "candies" });
  assert.deepEqual(servingUnitNames("glass", 1), { one: "glass", many: "glasses" });
  assert.deepEqual(servingUnitNames("monkeys", 2), { one: "monkey", many: "monkeys" });
  const cookies = product({ serving_g: 11, serving_text: "1 cookies (11 g)" });
  assert.equal(productPortion(cookies, "unit", 1, 11), "1 cookie (11 g)");
  assert.equal(productPortion(cookies, "unit", 2, 22), "2 cookies (22 g)");
  const dry = product({ serving_g: 40, serving_text: "1 cup dry (40 g)" });
  assert.equal(unitChoices(dry)[1].label, "Cup dry");
  assert.equal(productPortion(dry, "unit", 1, 40), "1 cup dry (40 g)");
});

test("a household text with a count and a name but no weight uses the record's serving_g", () => {
  assert.deepEqual(readCountText("3 cookies"), { count: 3, name: "cookies" });
  assert.deepEqual(readCountText("about 15 crackers"), { count: 15, name: "crackers" });
  assert.deepEqual(readCountText("1/2 cup"), { count: 0.5, name: "cup" });
  const sv = productServing(product({ serving_g: 34, serving_text: "3 cookies" }));
  assert.equal(sv.grams, 34);
  assert.equal(sv.derived, false);
  assert.equal(sv.unit.many, "cookies");
  assert.equal(round1(sv.unit.g), 11.3);
  assert.equal(productServing(product({ serving_g: 240, serving_text: "1 cup" })).unit.one, "cup");
  // Without serving_g there is no weight at all: the text alone gives nothing.
  assert.equal(productServing(product({ serving_text: "3 cookies" })), null);
  // Ambiguous or not a count of a thing: no unit, and the serving is still the record's.
  const nulls = [
    "", "cookies", "3", "1 serving", "2 servings", "1 box", "1 package", "1 oz", "8 fl oz", "about", "3 cookies each", "3 or 4 cookies",
    "3-4 cookies", "3 cookies and 2 bars", "3x cookies", "one cookie", "3 cookies, 2 bars", "0 cookies",
    "250 cookies", "3 chocolate chip cookies", "<b>3 cookies</b>",
  ];
  for (const text of nulls) {
    assert.equal(readCountText(text), null, JSON.stringify(text));
    assert.equal(productServing(product({ serving_g: 34, serving_text: text }))?.unit ?? null, null, text);
  }
  // A text that has a weight is the weight reader's, and the count reader leaves it.
  assert.equal(readCountText("3 cookies (34 g)"), null);
  // A drink: millilitres.
  assert.equal(round1(productServing(product({ unit: "ml", serving_g: 355, serving_text: "1 can" })).unit.g), 355);
});

test("a count or weight with three decimals: the weight is kept when it is unambiguous", () => {
  // The count has no reading, the weight does: the serving is kept, the unit is not offered.
  assert.deepEqual(read("0.125 cup (30 g)"), { grams: 30, unit: "g", count: null, name: null });
  assert.deepEqual(read("3.500 cookies (34 g)"), { grams: 34, unit: "g", count: null, name: null });
  assert.deepEqual(read("34 g (0.125 cup)"), { grams: 34, unit: "g", count: null, name: null });
  assert.equal(productServing(product({ serving_text: "0.125 cup (30 g)" })).unit, null);
  // A package's weight is still a package's.
  assert.equal(read("0.125 box (30 g)"), null);
  assert.equal(read("0.125 servings (30 g)"), null);
  // A weight padded to three decimals after a whole part of two digits or more cannot be a thousands mark
  // (34,500 g is no serving, and 5,000 g is the most the reader takes), so it is the number it looks like.
  assert.deepEqual(read("3 cookies (34.500 g)"), { grams: 34.5, unit: "g", count: 3, name: "cookies" });
  assert.deepEqual(read("30.000 g"), { grams: 30, unit: "g", count: null, name: null });
  assert.deepEqual(read("125.250 g"), { grams: 125.3, unit: "g", count: null, name: null });
  // Still null: a whole part of one digit (1.500 g is 1.5 g or 1,500 g), three real decimals, and a count that is no number.
  for (const text of ["1.000 g", "1.500 g", "2.000 g", "5.000 g", "9.250 g", "34.123 g", "34.5000 g", "0.125 g", "one cup (30 g)", "3x cookies (34 g)"]) {
    assert.equal(read(text), null, text);
  }
});

test("the closed unit list holds only a short word, and the weight of a unit is a line of text", () => {
  const p = product({ serving_g: 28, serving_text: "28 g" });
  assert.deepEqual(unitChoices(p).map((c) => [c.value, c.label]), [["servings", "Servings"], ["grams", "Grams"], ["oz", "Ounces"]]);
  assert.equal(unitNote(p, "servings"), "1 serving is 28 g");
  assert.equal(unitNote(p, "grams"), "");
  assert.equal(unitNote(p, "oz"), "1 oz is 28.3 g");
  const cookies = product({ serving_g: 34, serving_text: "3 cookies (34 g)" });
  assert.deepEqual(unitChoices(cookies).map((c) => c.label), ["Servings", "Cookies", "Grams", "Ounces"]);
  assert.equal(unitNote(cookies, "unit"), "1 cookie is 11.3 g");
  assert.equal(unitNote(cookies, "servings"), "1 serving is 34 g");
  const drink = product({ unit: "ml", serving_g: 355, serving_text: "1 can (355 ml)" });
  assert.deepEqual(unitChoices(drink).map((c) => c.label), ["Servings", "Cans", "Millilitres", "Fluid ounces"]);
  assert.equal(unitNote(drink, "oz"), "1 fl oz is 29.6 ml");
  assert.equal(unitNote(drink, "unit"), "1 can is 355 ml");
  // No serving: no servings, no unit, and no line.
  assert.deepEqual(unitChoices(product()).map((c) => c.label), ["Grams", "Ounces"]);
  assert.equal(unitNote(product(), "grams"), "");
  // The longest name the reader allows (24 characters) is cut for the list; the line says it whole.
  const longName = `${"a".repeat(14)} ${"b".repeat(8)}s`;
  const long = product({ serving_g: 34, serving_text: `3 ${longName} (34 g)` });
  assert.equal(longName.length, 24);
  const labels = unitChoices(long).map((c) => c.label);
  assert.ok(labels.every((l) => l.length <= 16), JSON.stringify(labels));
  assert.match(labels[1], /…$/);
  assert.ok(unitNote(long, "unit").startsWith(`1 ${longName.slice(0, 20)}`), unitNote(long, "unit"));
});

test("a serving changed while an amount is entered: grams the person typed stay, a count of servings stays and the grams follow", () => {
  const before = product({ serving_g: 34, serving_text: "3 cookies (34 g)" });
  const after = product({ serving_g: 40, serving_text: "3 cookies (40 g)" });
  // Typed 100 g, shown as 2.94 servings after a unit switch: the grams were meant.
  const shown = switchUnit(before, { mode: "grams", amount: "100", exact: null }, "servings");
  let r = afterServingChange(before, after, shown);
  assert.equal(r.mode, "servings");
  assert.equal(amountGrams(after, r), 100);
  assert.equal(r.amount, "2.5");
  assert.equal(r.note, "");
  // Typed 2 servings: 2 servings stays, 80 g now, and the screen says so.
  r = afterServingChange(before, after, { mode: "servings", amount: "2", exact: null });
  assert.equal(r.amount, "2");
  assert.equal(amountGrams(after, r), 80);
  assert.equal(r.note, "The serving is now 40 g, so 2 servings is 80 g.");
  // The same with the label's unit: 3 cookies of 13.3 g.
  r = afterServingChange(before, after, { mode: "unit", amount: "3", exact: null });
  assert.equal(r.mode, "unit");
  assert.equal(r.note, "The cookie is now 13.3 g, so 3 cookies is 40 g.");
  // Typed grams and ounces never move.
  assert.deepEqual(afterServingChange(before, after, { mode: "grams", amount: "75", exact: null }), { mode: "grams", amount: "75", exact: null, note: "" });
  assert.equal(afterServingChange(before, after, { mode: "oz", amount: "2", exact: null }).amount, "2");
  // The serving taken away: servings that were typed become the grams they were.
  r = afterServingChange(before, product(), { mode: "servings", amount: "2", exact: null });
  assert.equal(r.mode, "grams");
  assert.equal(amountGrams(product(), r), 68);
  // The label's unit gone but the serving stays: the same grams, in servings.
  const noUnit = product({ serving_g: 34, serving_text: "" });
  r = afterServingChange(before, noUnit, { mode: "unit", amount: "3", exact: null });
  assert.equal(r.mode, "servings");
  assert.equal(amountGrams(noUnit, r), 34);
  // Nothing typed yet: the start of a new scan.
  assert.deepEqual(afterServingChange(product(), after, { mode: "grams", amount: "", exact: null }), { ...productStart(after), note: "" });
  // Grams typed, then a serving given: the grams stay.
  r = afterServingChange(product(), after, { mode: "grams", amount: "100", exact: null });
  assert.deepEqual([r.mode, r.amount], ["grams", "100"]);
});

test("typing an amount takes the explanation line away with it, and the typed number is the amount", () => {
  const removed = [];
  const line = { remove: () => removed.push("line") };
  const before = product({ serving_g: 34 });
  const after = product({ serving_g: 40 });
  let s = afterServingChange(before, after, { mode: "servings", amount: "2", exact: null });
  assert.match(s.note, /^The serving is now 40 g/);
  s = { ...s, ...typeAmount(s, "5", line) };
  assert.deepEqual([s.amount, s.exact, s.note], ["5", null, ""]);
  assert.deepEqual(removed, ["line"]);
  assert.equal(amountGrams(after, s), 200);
  // Typing again with no line on screen is fine.
  assert.deepEqual(typeAmount({ mode: "grams" }, "7", null), { amount: "7", exact: null, note: "" });
});

test("a measure is never a counted unit, in any singular, plural or short form", () => {
  const measures = [
    "oz", "ozs", "ounce", "ounces", "g", "gs", "gr", "grs", "gm", "gms", "gram", "grams", "mg", "mgs", "milligram", "milligrams", "mcg", "microgram",
    "ml", "mls", "milliliter", "milliliters", "millilitre", "millilitres", "floz", "dl", "cl", "l", "ltr", "ltrs", "liter", "liters", "litre", "litres",
    "pint", "pints", "pt", "quart", "quarts", "qt", "gallon", "gallons", "gal", "lb", "lbs", "pound", "pounds", "kg", "kgs", "kilo", "kilos", "kilogram", "kilograms",
  ];
  for (const m of measures) {
    const text = `2 ${m}`;
    assert.equal(readCountText(text), null, text);
    assert.equal(productServing(product({ serving_g: 30, serving_text: text }))?.unit ?? null, null, text);
    // The weighted reader agrees: a weight, and no unit.
    const weighted = read(`2 ${m} (57 g)`);
    if (weighted) assert.equal(weighted.name, null, `2 ${m} (57 g)`);
  }
  assert.deepEqual(read("2 ozs (57 g)"), { grams: 57, unit: "g", count: 2, name: null });
  // The household measures the label uses as its own unit stay.
  assert.deepEqual(readCountText("2 tbsp"), { count: 2, name: "tbsp" });
  assert.equal(productServing(product({ serving_g: 30, serving_text: "2 tsp" })).unit.g, 15);
  assert.equal(productServing(product({ serving_g: 30, serving_text: "1 cup" })).unit.one, "cup");
});

test("unit names never show a word that was not printed, unless it is a plain regular case", () => {
  const same = (name, count) => assert.deepEqual(servingUnitNames(name, count), { one: name, many: name }, name);
  // Irregular and unknown words are shown as printed, with whatever count was typed.
  for (const [name, count] of [["men", 2], ["children", 2], ["mice", 2], ["man", 1], ["child", 1], ["mouse", 1], ["gas", 1], ["bar bar", 1], ["pizza", 1]]) same(name, count);
  // A word whose one cannot be told from the word alone: no unit.
  for (const [name, count] of [["series", 1], ["series", 2], ["species", 2], ["movies", 2], ["pieces cookies", 3], ["cups dry", 2]]) {
    assert.equal(servingUnitNames(name, count), null, name);
  }
  // The regular ones.
  const pairs = [["cookies", 3, "cookie"], ["slices", 2, "slice"], ["pieces", 4, "piece"], ["chips", 14, "chip"], ["glasses", 2, "glass"], ["berries", 10, "berry"],
    ["boxes", 2, "box"], ["fries", 12, "fry"], ["crackers", 6, "cracker"], ["bars", 2, "bar"], ["potato chips", 14, "potato chip"]];
  for (const [name, count, one] of pairs) assert.deepEqual(servingUnitNames(name, count), { one, many: name }, name);
  // Printed as one: the regular many only for a known countable thing.
  for (const [one, many] of [["cookie", "cookies"], ["cup", "cups"], ["glass", "glasses"], ["candy", "candies"], ["sandwich", "sandwiches"], ["pie", "pies"]]) {
    assert.deepEqual(servingUnitNames(one, 1), { one, many }, one);
  }
  // The weight of one is untouched: 2 men in 30 g is 15 g each.
  const sv = productServing(product({ serving_g: 30, serving_text: "2 men" }));
  assert.equal(sv.unit.g, 15);
  assert.equal(sv.unit.many, "men");
});

test("the label screen's Back goes to the product it was opened from", () => {
  assert.equal(labelBackView({ product: { any: 1 }, from: "compose" }), "product");
  assert.equal(labelBackView({ product: null, from: "compose" }), "from");
  assert.equal(labelBackView({ from: "compose" }), "from");
});
