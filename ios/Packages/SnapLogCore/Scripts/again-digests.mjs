// The digests the seeded tests in Tests/SnapLogCoreTests/AgainDigestTests.swift pin. It runs
// public/app.js's own code for logging a past meal again (#31, C1), cut out of the page as
// test/log-again.test.js cuts `itemGrams`: `itemGrams`, `pickAgain` and `scaledItems`, and the list's
// `refresh` and `search` from `viewAgainList`, with stand-ins for the screen. It builds the same seeded
// inputs as the Swift test, in the same order, and prints the FNV-1a digest of each block of lines. Run
// it with Node 22 after a change to that code, and paste its digests into the Swift test:
//   node ios/Packages/SnapLogCore/Scripts/again-digests.mjs
// To see one block's lines, to set beside what the Swift test prints when that block differs:
//   node ios/Packages/SnapLogCore/Scripts/again-digests.mjs <grams|picks|scaled|lists|lower> <block>
import { readFileSync } from "node:fs";

const APP_JS = readFileSync(new URL("../../../../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last, from = 0) {
  const start = APP_JS.indexOf(first, from);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  if (!(end > start)) throw new Error(`public/app.js no longer has ${JSON.stringify(first)}; update this script`);
  return APP_JS.slice(start, end + last.length);
}
function fromAppJsIn(fn, first, last) {
  const at = APP_JS.indexOf(fn);
  if (at < 0) throw new Error(`public/app.js no longer has ${JSON.stringify(fn)}; update this script`);
  return fromAppJs(first, last, at);
}

const NUMBERS = fromAppJs("const round = (n)", "\n};\n");
const TOTALS = fromAppJs("function totals(items) {", "\n}\n");
const ITEM_GRAMS = fromAppJs("function itemGrams(it) {", "\n}\n");
const PICK = fromAppJs("function pickAgain(meal) {", "\n}\n");
const SCALED = fromAppJs("function scaledItems(p) {", "\n}\n");
const REFRESH = fromAppJsIn("function viewAgainList() {", "  const refresh = () => {", "\n  };\n");
const SEARCH = fromAppJsIn("function viewAgainList() {", "  const search = (q) => {", "\n  };\n");

const P = new Function(
  `${NUMBERS}${TOTALS}${ITEM_GRAMS}
const state = { again: {}, error: "" };
${PICK}${SCALED}
/** pickAgain's choice for a meal. */
function picked(meal) {
  state.again = {};
  pickAgain(meal);
  return state.again.picked;
}
/**
 * What the list shows for the screen's state \`a\`: the meals' ids in order, then each line of text, as
 * refresh draws them. A shown meal is known by the one call refresh makes to thumbUrl for it, which says
 * it has no photo.
 */
function listed(a) {
  const shown = [];
  const thumbUrl = (m) => { shown.push(m.id); return null; };
  const dayLabel = (day) => day;
  const h = (tag, attrs, ...kids) => ({ tag, attrs, kids: kids.flat() });
  const list = { kids: [], replaceChildren(...kids) { this.kids = kids; }, prepend(kid) { this.kids.unshift(kid); } };
${REFRESH}
  refresh();
  const texts = list.kids.filter((k) => k.tag === "p").map((k) => k.kids.join(""));
  return { shown, texts };
}
/** The address the list asks the server for after \`q\` is typed, or null when it asks nothing. */
function asked(a, q) {
  let pending = null;
  let url = null;
  const clearTimeout = () => {};
  const setTimeout = (fn) => { pending = fn; return 1; };
  const api = (method, address) => { url = \`\${method} \${address}\`; return new Promise(() => {}); };
  const refresh = () => {};
${SEARCH}
  search(q);
  if (pending) pending();
  return url;
}
return { round, round1, round2, num, itemGrams, picked, scaledItems, listed, asked };`,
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

// The pieces of a portion. Each odd one is there for a rule of the page's patterns: JavaScript's \d is
// ASCII only, its \s takes U+2028 and U+FEFF and not U+180E or U+200B, its /i without /u matches no
// letter outside ASCII to one inside it (the long s, the Kelvin sign), and its \b knows ASCII words only.
const COUNTS = ["1", "2", "3", "0", "00", "1.5", "0.5", "12", "100", "-1", "+1", "1 1/2", "1/2", "007", "2.", ".5", "\u0661", "\uFF12", ""];
const WORDS = [
  "cookie", "cookies", "cup", "cups", "slice", "slices", "can", "cans", "medium eggs", "mini muffins", "minis", "inch cookie", "cm roll",
  "yd rolls", "metre subs", "meters", "oz steak", "g cookies", "x 3 inch brownies", "whole", "tbsp", "Cookies", "COOKIES", "m", "x", "X",
  "\u017Flices", "\u212Aiwis", "kg", "ML", "Lbs", "pieces", "egg and toast", "ANDy bars", "candy", "sandwich", "caf\u00E9 bars", "_bars", "bars2",
];
const WEIGHTS = ["30", "45", "240", "355", "5000", "5001", "0", "0.4", "4.5", "100.25", "1e2", "\u0661\u0662", "\uFF12\uFF10", "2500", "113", "60", "0.05", "007"];
const UNITS = ["g", "G", "gram", "grams", "Grams", "GRAMS", "gram\u017F", "gr", "gs", "ml", "kg", "oz", "g.", "gramsy", "g_", "g1", "rams"];
const EACHES = [" each", " Each", " EACH", "  each", "\u00A0each", "\u2028each", "\u180Eeach", " ea.", " each!", "", "", ""];
const PREFIXES = ["", "", "", "about ", "About ", "ABOUT\t", "about\u00A0", "about\uFEFF", "about\u200B", "~", "~ ", "approx. ", "abouts ", "about"];
const SPACES = ["", " ", "  ", "\u00A0", "\t", "\u2028", "\uFEFF", "\u180E", "\u200B", "\u3000"];
const TAILS = [
  "", "", "", " (about 4.5 oz)", " of chicken", ", 1 apple (100 g)", " and 1 apple (100 g)", " (200 g)", " & fries", " + sauce", "; more",
  " (2 servings)", "x", "_", " AND chips", " band", " (45 g each)", " 3 4", "\u{1F36A}",
];
const SOUP = ["(", ")", "~", "about ", "g", "grams", " ", "each", "and", "&", "+", ",", ";", "1", "2", "30", ".", "5", "x", "\u00A0", "-", "\u212A", "\u{1F36A}", "cookies"];

/** One portion: a shape the AI writes, bent, or a soup of pieces, with white space around it at times. */
function portionText(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const kind = Math.floor(rnd() * 7);
  const count = pick(COUNTS);
  const word = pick(WORDS);
  const weight = pick(WEIGHTS);
  const unit = pick(UNITS);
  const each = pick(EACHES);
  const pre = pick(PREFIXES);
  const sp = pick(SPACES);
  const tail = pick(TAILS);
  let text;
  switch (kind) {
    case 0: text = `${pre}${weight}${sp}${unit}${tail}`; break;
    case 1: text = `${count}${sp}${word} (${pre}${weight}${sp}${unit}${each})${tail}`; break;
    case 2: text = `${count} ${word} (${weight} ${unit})${tail}`; break;
    case 3: text = `${count}${sp}${word}${tail}`; break;
    case 4: {
      // Long, with emoji about the 120th unit, for the cut at 120.
      const n = 50 + Math.floor(rnd() * 20);
      text = `${"\u{1F36A}".repeat(Math.floor(n / 2))}${"a".repeat(n % 7)} (${weight} ${unit})`;
      break;
    }
    default: {
      text = "";
      const n = 1 + Math.floor(rnd() * 9);
      for (let i = 0; i < n; i++) text += pick(SOUP);
    }
  }
  const outside = rnd();
  return outside < 0.1 ? `${sp}${text}${pick(SPACES)}` : text;
}

const SAVED_GRAMS = [null, null, null, null, 0, -5, 0.05, 130, 240.04, 20000, 1e300];

/** 20,000 portions from seed 1854, each with and without a weight saved: what itemGrams makes of it. */
function gramLines() {
  const rnd = lcg(1854);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const portion = portionText(rnd);
    const grams = pick(SAVED_GRAMS);
    lines.push(`${P.itemGrams({ portion, grams: null })} ${P.itemGrams({ portion, grams })}`);
  }
  return lines;
}

const NAMES = ["Rice", "Chicken breast", "Oats", "Milk, 2%", "Apple", "Cookie"];
const KCALS = [0, 52, 130.5, 1000, 20000, 0.3];
const MACROS = [[0, 0, 0], [1.5, 20.25, 3.333], [100, 0, 0.05], [2000, 2000, 2000], [0.04, 0.05, 0.06]];
const THUMBS = [null, "", "qdrMrs1o5EbXYHDM"];
const MEAL_GRAMS = [null, null, 0, 0.1, 0.2, 40, 74.5, 122, 200, 5000, 20000];

/** One meal as GET /api/meals/recent lists it, of one to four foods. */
function randomMeal(rnd, id) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const n = 1 + Math.floor(rnd() * 4);
  const items = [];
  for (let i = 0; i < n; i++) {
    const [protein, carbs, fat] = pick(MACROS);
    items.push({
      name: pick(NAMES), portion: rnd() < 0.15 ? "" : portionText(rnd), grams: pick(MEAL_GRAMS), calories: pick(KCALS),
      protein_g: protein, carbs_g: carbs, fat_g: fat,
    });
  }
  return { id, title: `Meal ${id}`, items, thumb_v: pick(THUMBS) };
}

/** 4,000 meals from seed 1960: the weight pickAgain finds, the amount it starts at, and the photo it copies. */
function pickLines() {
  const rnd = lcg(1960);
  const lines = [];
  for (let i = 0; i < 4000; i++) {
    const meal = randomMeal(rnd, i + 1);
    const p = P.picked(meal);
    lines.push(`${p.total} ${JSON.stringify(p.amount)} ${meal.thumb_v ? meal.id : undefined}`);
  }
  return lines;
}

// Amounts as typed into the page's number field, which passes each of these to the page as it is. A
// comma is left out: the app reads one as the decimal point, on purpose (AgainTests.swift).
const AMOUNTS = ["", "0", "1", "2", "0.5", "1e2", "236", "abc", "-1", " 3 ", "0x10", "1.5", "100000", "0.001", "1.", ".5", "0.33", "7", "250.25", "1e-7"];

/** 3,000 meals from seed 1971, each at three amounts: the foods scaledItems makes, as Add saves them. */
function scaledLines() {
  const rnd = lcg(1971);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let i = 0; i < 3000; i++) {
    const meal = randomMeal(rnd, i + 1);
    const p = P.picked(meal);
    for (let k = 0; k < 3; k++) {
      const amount = k === 0 ? p.amount : pick(AMOUNTS);
      const items = P.scaledItems({ ...p, amount });
      const shown = items === null
        ? "null"
        : items.map((it) => `${it.name}/${it.portion.toWellFormed()}/${it.grams}/${it.calories}/${it.protein_g}/${it.carbs_g}/${it.fat_g}`).join(";");
      lines.push(`${JSON.stringify(amount)} ${shown}`);
    }
  }
  return lines;
}

// Titles, foods and searches for the list, with letters whose lower case JavaScript and Swift might write
// differently: the final sigma, the dotted capital I, the sharp s, the Kelvin sign, a decomposed accent.
const TITLE_WORDS = [
  "Chicken", "chicken", "CHICKEN", "Stew", "stew", "Oats", "Rice", "Beans", "\u039F\u0394\u039F\u03A3", "\u039F\u0394\u039F\u03A3 2", "\u0130stanbul",
  "STRA\u00DFE", "Stra\u00DFe", "\u212Aiwi", "Kiwi", "Caf\u00E9", "Cafe\u0301", "\u{1F355}", "Pizza", "half-and-half", "Mac & cheese", "\u01C4emal",
];
const QUERIES = [
  "", " ", "chicken", "CHICKEN", "chick", "Chicken stew", "stew  rice", "  oats ", "\u03BF\u03B4\u03BF\u03C2", "\u03BF\u03B4\u03BF\u03C3", "\u03A3", "i\u0307stanbul",
  "istanbul", "strasse", "stra\u00DFe", "kiwi", "caf\u00E9", "cafe\u0301", "\u{1F355}", "and", "&", "\u00A0rice\u2028", "nothing", "a\u0000b", "x\u0085y",
  "%_", "\u01C6", "piz",
];

/** One list on the screen: the meals loaded, whether there are more, the server's last answer and the search. */
function listState(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const mealList = (start) => {
    const n = Math.floor(rnd() * 9);
    return Array.from({ length: n }, (_, i) => {
      const words = 1 + Math.floor(rnd() * 3);
      const title = Array.from({ length: words }, () => pick(TITLE_WORDS)).join(" ");
      const foods = 1 + Math.floor(rnd() * 3);
      const items = Array.from({ length: foods }, () => ({ name: pick(TITLE_WORDS), portion: "", grams: null, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 }));
      return { id: start + i, day: "2026-12-08", title, items, thumb_v: null };
    });
  };
  const meals = mealList(1);
  const more = rnd() < 0.4;
  const q = pick(QUERIES);
  const foundKind = Math.floor(rnd() * 3);
  const found = foundKind === 0 ? null : { q: foundKind === 1 ? q : pick(QUERIES), meals: mealList(100) };
  const failedKind = Math.floor(rnd() * 4);
  const failed = failedKind === 0 ? q : failedKind === 1 ? pick(QUERIES) : null;
  return { meals, more, found, q, failed, picked: null };
}

/** 6,000 lists from seed 1992: what each shows, and what typing its search asks the server. */
function listLines() {
  const rnd = lcg(1992);
  const lines = [];
  for (let i = 0; i < 6000; i++) {
    const a = listState(rnd);
    const { shown, texts } = P.listed(a);
    const url = P.asked({ ...a }, a.q);
    lines.push(`${shown.join(",")} | ${texts.join(" / ")} | ${url}`);
  }
  return lines;
}

const CASE_PIECES = [
  "\u03A3", "\u0391\u03A3", "\u039F\u0394\u039F\u03A3", " ", "\u03A3.", "'\u03A3", "\u0391\u03A3'", "\u0391'\u03A3", "\u0130", "I", "\u1E9E", "\u00DF", "\u01C4",
  "\u01C5", "K", "\u212A", "\u00C9", "E\u0301", "\u0391\u03A3\u0301", "\u{1F355}", "\u03A9", "\u2126", "a", "A", "\u216B", "\u24B6", "\u1F88", "\u13A0",
  "\uAB70", "\u{10400}", "\u00AD", "-", "1", "\u0345", "\u03A3\u0345", "Z",
];

/** 5,000 texts from seed 2001, lower-cased as String.prototype.toLowerCase does. */
function lowerLines() {
  const rnd = lcg(2001);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let i = 0; i < 5000; i++) {
    const n = 1 + Math.floor(rnd() * 6);
    let text = "";
    for (let k = 0; k < n; k++) text += pick(CASE_PIECES);
    lines.push(JSON.stringify(text.toLowerCase()));
  }
  return lines;
}

const sets = {
  grams: [gramLines, 1000], picks: [pickLines, 1000], scaled: [scaledLines, 1000], lists: [listLines, 1000], lower: [lowerLines, 1000],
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
    console.log(`${name}: ${lines.length} lines, ${lines.filter((l) => l.includes("null")).length} with a null`);
    console.log(digests.map((d) => `0x${d.toString(16).toUpperCase().padStart(8, "0")}`).join(", "));
  }
}
