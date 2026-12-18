// A food with no barcode (issue #207): its checked label numbers never reach `PUT /api/foods/barcode/:code`,
// so the page applies that route's rules itself (`productProblem` and `per100Problem` in public/app.js).
// This holds the page's bounds to the server's: every body below is sent to the real route, and the
// page's check must refuse exactly the ones the route refuses, so the two cannot drift apart silently.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(first)}; update test/label-no-barcode.test.js`);
  return APP_JS.slice(start, end + last.length);
}
const { productProblem, per100Problem } = new Function(
  `const round = (n) => Math.round(n);\n${fromAppJs("function per100Problem(p) {", "\n}\n")}\n${fromAppJs("function productProblem(p) {", "\n}\n")}\nreturn { productProblem, per100Problem };`,
)();
const pageRefuses = (body) => Boolean(productProblem(body) || per100Problem(body));

let server;
let base;
before(async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000,
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const OK = {
  name: "Chicken tray", brand: "", kcal_100g: 144, protein_100g: 10, carbs_100g: 8, fat_100g: 6,
  serving_g: 374, serving_text: "1 tray (374 g)", unit: "g", source: "label",
};

test("the page refuses exactly what the server refuses for a product's numbers", async () => {
  const res = await fetch(`${base}/api/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ned", password: "longenough", familyCode: "pancakes", ...BOXES }),
  });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const put = async (body) =>
    (await fetch(`${base}/api/foods/barcode/051500255162`, {
      method: "PUT", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body),
    })).status;

  const cases = {
    "a good one": {},
    "a name of spaces": { name: "" }, // the page trims before it checks, as the form does
    "a name of 120": { name: "n".repeat(120) },
    "a name of 121": { name: "n".repeat(121) },
    "a brand of 120": { brand: "b".repeat(120) },
    "a brand of 121": { brand: "b".repeat(121) },
    "a printed serving of 120": { serving_text: "s".repeat(120) },
    "a printed serving of 121": { serving_text: "s".repeat(121) },
    "a serving of 5000": { serving_g: 5000 },
    "a serving over 5000": { serving_g: 5000.1 },
    "a serving of 25000": { serving_g: 25000 },
    "a serving of 0": { serving_g: 0 },
    "no serving": { serving_g: null },
    "900 kcal": { kcal_100g: 900 },
    "over 900 kcal": { kcal_100g: 900.1 },
    "100 g of fat": { fat_100g: 100 },
    "over 100 g of fat": { fat_100g: 100.1 },
    "over 100 g of protein": { protein_100g: 101 },
    "over 100 g of carbs": { carbs_100g: 101 },
    "millilitres": { unit: "ml", serving_g: 5000 },
    "millilitres over": { unit: "ml", serving_g: 5001 },
  };
  for (const [what, over] of Object.entries(cases)) {
    const body = { ...OK, ...over };
    const sent = what === "a name of spaces" ? { ...body, name: "   " } : body; // the server trims it too
    const server = (await put(sent)) !== 200;
    assert.equal(pageRefuses({ ...body, name: body.name.trim() }), server, `${what}: the page and the server disagree`);
  }
  assert.equal(productProblem({ ...OK, name: "" }), "Name the product.");
});
