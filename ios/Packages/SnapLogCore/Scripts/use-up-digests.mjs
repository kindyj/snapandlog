// The digests the seeded tests in Tests/SnapLogCoreTests/UseUpDigestTests.swift pin. It runs
// public/app.js's own useUpSplit and pins block ("Use up the N left"), cut out of the page as
// test/analyze.test.js cuts them, on the same seeded inputs the Swift test builds, in the same order,
// and prints the FNV-1a digest of each block of lines. The first six sets are the seeded inputs of
// test/analyze.test.js's own tests of the split, which check only that each answer keeps the rules;
// here every answer is written out, Doubles and all, so the port must give the same numbers. The last
// two are this script's own: odd inputs, and walks over two to four foods. Run it with Node 22 after a
// change to the page's split or pins, and paste its digests into the Swift test:
//   node ios/Packages/SnapLogCore/Scripts/use-up-digests.mjs
// To see one block's lines, to set beside what the Swift test prints when that block differs:
//   node ios/Packages/SnapLogCore/Scripts/use-up-digests.mjs <free|one|rounding|pins|slider|twoFoods|odd|several> <block>
import { readFileSync } from "node:fs";

const APP_JS = readFileSync(new URL("../../../../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  if (!(end > start)) throw new Error(`public/app.js no longer has ${JSON.stringify(first)}; update this script`);
  return APP_JS.slice(start, end + last.length);
}
const P = new Function(
  `${fromAppJs("const round = (n)", "\n};\n")}${fromAppJs("function useUpSplit(", "\n}\n")}${fromAppJs("function useUpTyped(", "// end of the pins")}
return { useUpSplit, useUpAnswer, useUpType, useUpLeave, useUpKeep, useUpSlide, useUpSliderAt };`,
)();

/** FNV-1a, 32 bits, over the UTF-8 of the text. */
function fnv(text) {
  let h = 2166136261;
  for (const b of Buffer.from(text, "utf8")) h = Math.imul(h ^ b, 16777619) >>> 0;
  return h;
}

/** The JavaScript tests' generator: the next number in [0, 1). */
function lcg(seed) {
  return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
}

/** An answer written out: each row, the exact grams, the totals, what is unused and whether it is said. */
function answer(a) {
  if (a === null) return "null";
  const rows = a.rows.map((r) => `${r.grams}/${r.calories}/${r.protein_g}/${r.carbs_g}/${r.fat_g}`).join(",");
  return `${rows} [${a.exact.join(",")}] ${a.grams} ${a.calories} ${a.protein_g} ${a.carbs_g} ${a.fat_g} ${a.unused} ${a.showUnused}`;
}
/** The screen's state of several foods: the weights, the pins and the food being typed. */
const state = (found) => `${found.weights.join(",")} {${Object.entries(found.pins).map(([k, v]) => `${k}:${v}`).join(",")}} ${found.typing}`;

// test/analyze.test.js's random foods: calories per gram, macros per 100 g.
const KCALS = [0, 0.4, 3, 52, 207, 539, 588, 884];
function randomFoods(rnd, n) {
  return Array.from({ length: n }, () => ({
    perGram: KCALS[Math.floor(rnd() * KCALS.length)] / 100 * (rnd() < 0.2 ? 1 + rnd() : 1),
    protein: rnd() * 100, carbs: rnd() * 100, fat: rnd() * 100,
  }));
}
const BUDGETS = [0, 0.5, 1, 7.5, 100.5, 250, 612.7, 2000, 19999.5, 30000];

/** "split of calories across foods never goes over what is left": seed 7, free and with one pin. */
function freeLines() {
  const rnd = lcg(7);
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const n = 1 + Math.floor(rnd() * 4);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => (rnd() < 0.15 ? 0 : rnd() * 1000));
    const kcal = BUDGETS[Math.floor(rnd() * 10)] + (rnd() < 0.5 ? 0 : rnd() * 100);
    const free = P.useUpSplit(foods, weights, String(kcal));
    const pin = { index: Math.floor(rnd() * n), grams: [0, 1, 37.9, 120, 5000, 1e6][Math.floor(rnd() * 6)] };
    lines.push(`${answer(free)} | ${answer(P.useUpSplit(foods, weights, String(kcal), pin))}`);
  }
  return lines;
}

/** "one food gives exactly what 'Use up the N left' always gave": seed 11. */
function oneLines() {
  const rnd = lcg(11);
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    const kcal = Math.floor(rnd() * 3000);
    const perGram = KCALS[1 + Math.floor(rnd() * 7)] / 100;
    const food = { perGram, protein: rnd() * 100, carbs: rnd() * 100, fat: rnd() * 100 };
    lines.push(answer(P.useUpSplit([food], [1], String(kcal))));
  }
  return lines;
}

/** "a leftover of rounding is not told when foods are being refilled": seed 5. */
function roundingLines() {
  const rnd = lcg(5);
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const n = 2 + Math.floor(rnd() * 3);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => 1 + rnd() * 1000);
    const kcal = String(Math.floor(rnd() * 4000) + rnd());
    const pins = foods.flatMap((_, k) => (rnd() < 0.3 ? [{ index: k, grams: Math.floor(rnd() * 300) }] : []));
    lines.push(answer(P.useUpSplit(foods, weights, kcal, pins)));
  }
  return lines;
}

/** "random sets of pins never go over the calories": seed 23, a pin being typed in most. */
function pinLines() {
  const rnd = lcg(23);
  const lines = [];
  for (let i = 0; i < 25000; i++) {
    const n = 3 + Math.floor(rnd() * 2);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => (rnd() < 0.2 ? 0 : rnd() * 1000));
    const kcal = BUDGETS[Math.floor(rnd() * 10)] + (rnd() < 0.5 ? 0 : rnd() * 100);
    const typed = rnd() < 0.6 ? Math.floor(rnd() * n) : -1;
    const pins = foods.flatMap((_, k) =>
      rnd() < 0.5 || k === typed
        ? [{ index: k, grams: [0, 1, 37.9, 120, 5000, 1e6, rnd() * 800][Math.floor(rnd() * 7)], typing: k === typed }]
        : [],
    );
    lines.push(answer(P.useUpSplit(foods, weights, String(kcal), pins)));
  }
  return lines;
}

// test/analyze.test.js's two foods: calories per 100 g, the same macros.
const twoFound = (foods, weights = [60, 40]) => ({
  foods: foods.map((kcal) => ({ kcal, protein: 10, carbs: 20, fat: 5 })), weights, pins: {}, typing: -1,
});

/** "two foods: the slider reads back what it was set to": every position, at five budgets, for five pairs. */
function sliderLines() {
  const lines = [];
  for (const kcal of ["100", "740", "2000", "19999", "30000"]) {
    for (const pair of [[200, 540], [588, 207], [52, 884], [3, 539], [100, 100]]) {
      const found = twoFound(pair);
      for (let v = 0; v <= 1000; v++) {
        P.useUpSlide(found, v);
        lines.push(`${answer(P.useUpAnswer(found, kcal))} ${P.useUpSliderAt(found, kcal, -1)}`);
      }
    }
  }
  return lines;
}

/** "two foods: a fuzz of typing, leaving, Keep, clearing, the budget and the slider": seed 41, the state after each step. */
function twoFoodLines() {
  const rnd = lcg(41);
  const kcals = [0, 0.4, 3, 52, 207, 540, 588, 884, 3000];
  const budgets = ["0", "0.5", "1", "7.5", "100", "250.5", "740", "2000", "19999.5", "30000", "", "abc"];
  const texts = ["0", "1", "37.9", "120", "500", "5000", "1e6", "", "-5", "abc", "  "];
  const lines = [];
  let thumb = 500;
  for (let run = 0; run < 20000; run++) {
    const found = twoFound([kcals[Math.floor(rnd() * 9)], kcals[Math.floor(rnd() * 9)]], [rnd() * 100, rnd() < 0.2 ? 0 : rnd() * 100]);
    let budget = budgets[Math.floor(rnd() * 10)];
    for (let s = 0; s < 10; s++) {
      const op = Math.floor(rnd() * 7);
      const i = Math.floor(rnd() * 2);
      if (op === 0 || op === 1) P.useUpType(found, budget, i, texts[Math.floor(rnd() * texts.length)]);
      else if (op === 2) P.useUpLeave(found, budget);
      else if (op === 3) P.useUpKeep(found, budget, i);
      else if (op === 4) P.useUpType(found, budget, i, "");
      else if (op === 5) budget = budgets[Math.floor(rnd() * budgets.length)];
      else P.useUpSlide(found, Math.floor(rnd() * 1001));
      thumb = P.useUpSliderAt(found, budget, thumb);
      lines.push(`${state(found)} ${answer(P.useUpAnswer(found, budget))} ${thumb}`);
    }
  }
  return lines;
}

/** Odd inputs: zeros of both signs, NaN, infinities, the smallest and largest Doubles, fewer weights than foods, pins out of range and twice. Seed 2027. */
function oddLines() {
  const PER_GRAM = [0, -0, 0.004, 0.52, 1, 2, 5.4, 8.84, 9, NaN, Infinity, -1, 1e-300, 1e300, 5e-324];
  const MACROS = [0, 3.5, 25, 99.9, 100, -5, 1e6, NaN];
  const WEIGHTS = [0, -0, 1, 0.3, 60, 1000, -5, NaN, Infinity, 1e300, 1e-300];
  const KCAL = ["", "abc", "0", "-0", "-5", "0.4", "1", "1.9", "201", "404", "740", "1000", "150.5", "19999.5", "20000", "20000.5", "30000",
    "1e3", "0x1F4", " 500 ", "Infinity", "1e400", "5e-324", "1e-7"];
  const GRAMS = [0, -0, 0.5, 1, 37.9, 100, 450, 5000, 20000, 20001, 1e6, -5, NaN, Infinity, 1e300];
  const rnd = lcg(2027);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const n = 1 + Math.floor(rnd() * 4);
    const foods = Array.from({ length: n }, () => ({ perGram: pick(PER_GRAM), protein: pick(MACROS), carbs: pick(MACROS), fat: pick(MACROS) }));
    const count = rnd() < 0.1 ? Math.floor(rnd() * n) : n;
    const weights = Array.from({ length: count }, () => pick(WEIGHTS));
    const kcal = pick(KCAL);
    const pins = Array.from({ length: Math.floor(rnd() * 4) }, () => ({ index: Math.floor(rnd() * (n + 2)) - 1, grams: pick(GRAMS), typing: rnd() < 0.3 }));
    lines.push(answer(P.useUpSplit(foods, weights, kcal, pins)));
  }
  return lines;
}

/**
 * The app's own reading of a number typed (`Numbers.withPoint` in Sources/SnapLogCore/Numbers.swift, not
 * the page's): a lone comma, with no point, is the decimal point. `UseUp.Several` reads every text through
 * it before the page's functions see it, so the walks below do the same. The other sets' texts hold no
 * comma, which it leaves as they are.
 */
function withPoint(text) {
  return text.split(",").length === 2 && !text.includes(".") ? text.replace(",", ".") : text;
}

/** Walks over two, three and four foods: typing, leaving, Keep, clearing, the budget, and the slider for two. Seed 4343. */
function severalLines() {
  const KCALS100 = [0, 52, 100, 200, 400, 540, 588, 884];
  const TEXTS = ["0", "1", "10", "37.9", "50", "100", "450", "5000", "1e6", "", "-5", "abc", "  ", "-0", "0x20", " 60 ", "12,5", "1e-7", "Infinity"];
  const BUDGET_TEXTS = ["0", "1", "100", "500", "1000", "1200", "2000", "19999.5", "30000", "", "abc", "-0", " 740 "];
  const rnd = lcg(4343);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let run = 0; run < 5000; run++) {
    const n = 2 + Math.floor(rnd() * 3);
    const foods = Array.from({ length: n }, () => ({
      kcal: pick(KCALS100), protein: Math.floor(rnd() * 300) / 10, carbs: Math.floor(rnd() * 300) / 10, fat: Math.floor(rnd() * 300) / 10,
    }));
    const found = { foods, weights: Array.from({ length: n }, () => (rnd() < 0.2 ? 0 : rnd())), pins: {}, typing: -1 };
    let budget = withPoint(pick(BUDGET_TEXTS));
    let thumb = 500;
    for (let s = 0; s < 12; s++) {
      const op = Math.floor(rnd() * 8);
      const i = Math.floor(rnd() * n);
      if (op === 0 || op === 1) P.useUpType(found, budget, i, withPoint(pick(TEXTS)));
      else if (op === 2) P.useUpLeave(found, budget);
      else if (op === 3 || op === 4) P.useUpKeep(found, budget, i);
      else if (op === 5) P.useUpType(found, budget, i, "");
      else if (op === 6) budget = withPoint(pick(BUDGET_TEXTS));
      else if (n === 2) P.useUpSlide(found, Math.floor(rnd() * 1001));
      else P.useUpLeave(found, budget);
      thumb = n === 2 ? P.useUpSliderAt(found, budget, thumb) : -1;
      lines.push(`${state(found)} ${answer(P.useUpAnswer(found, budget))} ${thumb}`);
    }
  }
  return lines;
}

const sets = {
  free: [freeLines, 1000], one: [oneLines, 1000], rounding: [roundingLines, 1000], pins: [pinLines, 1000],
  slider: [sliderLines, 1001], twoFoods: [twoFoodLines, 10000], odd: [oddLines, 1000], several: [severalLines, 5000],
};
const [which, block] = process.argv.slice(2);
if (which) {
  const [make, size] = sets[which];
  console.log(make().slice(Number(block) * size, (Number(block) + 1) * size).join("\n"));
} else {
  for (const [name, [make, size]] of Object.entries(sets)) {
    const lines = make();
    const digests = [];
    for (let i = 0; i < lines.length; i += size) digests.push(fnv(lines.slice(i, i + size).join("\n")));
    console.log(`${name}: ${lines.length} lines, ${lines.filter((l) => l.includes("null")).length} with a null answer`);
    console.log(digests.map((d) => `0x${d.toString(16).toUpperCase().padStart(8, "0")}`).join(", "));
  }
}
