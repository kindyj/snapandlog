// The digests the seeded tests at the end of Tests/SnapLogCoreTests/ServingTests.swift pin. It runs
// public/app.js's own serving functions, cut out of the page as test/serving-size.test.js cuts them,
// on the same seeded inputs the Swift test builds, in the same order, and prints the FNV-1a digest of
// each block of lines. Run it with Node 22 after a change to the page's serving code, and paste its
// digests into the Swift test:
//   node ios/Packages/SnapLogCore/Scripts/serving-digests.mjs
// To see one block's lines, to set beside what the Swift test prints when that block differs:
//   node ios/Packages/SnapLogCore/Scripts/serving-digests.mjs <readers|products|numbers|edits|labels> <block>
import { readFileSync } from "node:fs";

const APP_JS = readFileSync(new URL("../../../../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  if (!(end > start)) throw new Error(`public/app.js no longer has ${JSON.stringify(first)}; update this script`);
  return APP_JS.slice(start, end + last.length);
}
const BLOCK = fromAppJs("// ---------- serving sizes (issue #212) ----------", "// ---------- end of serving sizes ----------");
// viewProduct's `eaten`, as it is, run on a product and an amount state.
const EATEN = fromAppJs("  const eaten = () => {", "\n  };\n");
const round = (n) => Math.round(n);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
const P = new Function(
  "round", "round1", "round2", "num", "G_PER_OZ",
  `${BLOCK}\nfunction eatenOf(p, s) {\n${EATEN}\n  return eaten();\n}\n` +
    "return { readServingText, readCountText, productServing, productStart, gramsPer, productPortion, amountText, amountGrams, switchUnit, unitChoices, unitNote, afterServingChange, lineNumber, eatenOf };",
)(round, round1, round2, num, 28.3495);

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

const MODES = ["servings", "unit", "grams", "oz"];
const COUNTS = ["1", "2", "3", "0", "15", "200", "201", "1.5", "0.125", "1/2", "1 1/2", "10/3", "5/0", "½", "⅓", "1½", "one", "2-3", "3x", "007", "1.", ".5"];
const NAMES = [
  "cookie", "cookies", "cup", "cups", "tbsp", "slice", "slices", "bar", "bars", "can", "cans", "piece", "pieces", "berries", "berry",
  "potatoes", "loaves", "glass", "glasses", "boxes", "fries", "pies", "series", "cup dry", "cups dry", "potato chips", "potato chip",
  "serving", "servings", "serv", "box", "package", "fl oz", "oz", "men", "pizza", "chocolate chip cookies", "COOKIES", "Cookies",
  "Kiwis", "kiwis", "x", "aaaaaaaaaaaaaa bbbbbbbbb", "aaaaaaaaaaaaaaa", "tortillas", "classes", "buses", "dishes", "sandwich",
  "candy", "tray", "key",
];
const WEIGHTS = [
  "30", "34", "2", "1.9", "1.95", "2.05", "1.000", "34.500", "30.000", "125.250", "0.4", "5000", "5000.04", "5000.05", "5001", "354.9",
  "28.3", "1e3", "0x1e", "١٢", "３０", "34.123", "100.000",
];
const UNITS = ["g", "gr", "gm", "gram", "grams", "gramm", "ml", "mL", "millilitres", "milliliter", "G", "GRAMS", "oz", "kg", "gs"];
const SPACES = ["", " ", "  ", " ", "\t"];
const PREFIXES = ["", "", "about ", "approx. ", "approx.", "approximately ", "About ", "about"];
const SOUP = ["0", "3", "30", "34.5", "½", " ", "(", ")", "/", "-", "g", "ml", "oz", "cookies", "cup", "about ", "each", "x", "and", ",", " ", "K", "serving", "box"];

/** One serving text: a shape a label prints, bent, or a soup of pieces. */
function servingText(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const kind = Math.floor(rnd() * 6);
  const count = pick(COUNTS);
  const name = pick(NAMES);
  const weight = pick(WEIGHTS);
  const unit = pick(UNITS);
  const sp = pick(SPACES);
  const pre = pick(PREFIXES);
  switch (kind) {
    case 0: return `${pre}${count}${sp}${name} (${weight}${sp}${unit})`;
    case 1: return `${weight}${sp}${unit} (${pre}${count} ${name})`;
    case 2: return `${pre}${weight}${sp}${unit}`;
    case 3: return `${pre}${count}${sp}${name}`;
    case 4: return `${count} ${name}${sp}${weight} ${unit}`;
    default: {
      let t = "";
      const n = 1 + Math.floor(rnd() * 8);
      for (let i = 0; i < n; i++) t += pick(SOUP);
      return t;
    }
  }
}

/** 20,000 texts from seed 2026: what both readers make of each. */
function readerLines() {
  const rnd = lcg(2026);
  const reading = (r) => (r === null ? "null" : `${r.grams}/${r.unit}/${r.count}/${r.name}`);
  const counted = (r) => (r === null ? "null" : `${r.count}/${r.name}`);
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const text = servingText(rnd);
    lines.push(`${reading(P.readServingText(text))} ${counted(P.readCountText(text))}`);
  }
  return lines;
}

/** 3,000 products from seed 99: everything the amount screen works out for each. */
function productLines() {
  const SERVING_G = [null, 0, 2.125, 28.3, 30, 34, 40, 240, 355, 5000];
  const AMOUNTS = ["", "0", "1", "2", "2.94", "0.5", " 1 ", "1e2", "0x10", "-1", "abc", "100", "1.00001", "0.99999", "120"];
  const GUESSES = [null, { serving_g: 40, serving_text: "1 bar (40 g)" }, { serving_g: 35, serving_text: "" }, { serving_g: 30, serving_text: "2 cookies" }];
  const EXACTS = [null, null, 100, 34.5];
  const KCALS = [480, 0, 33.3, 899.95];
  const MACROS = [[5, 70, 20], [0.05, 0.15, 0.25], [12.345, 67.89, 1.005]];
  const size = (sv) => (sv === null ? "null" : `${sv.grams}/${sv.derived}/${sv.unit ? `${sv.unit.one},${sv.unit.many},${sv.unit.g}` : "null"}/${!!sv.guess}`);
  const state = (s) => `${s.mode}/${s.amount}/${s.exact}/${s.note ?? ""}`;
  const eaten = (e) => (e === null ? "null" : `${e.n}/${e.grams}/${e.calories}/${e.protein_g}/${e.carbs_g}/${e.fat_g}`);
  const rnd = lcg(99);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const plain = { name: "Cookies", kcal_100g: 480, protein_100g: 5, carbs_100g: 70, fat_100g: 20, serving_g: null, serving_text: "", unit: "g" };
  const forty = { ...plain, serving_g: 40, serving_text: "3 cookies (40 g)" };
  const lines = [];
  for (let i = 0; i < 3000; i++) {
    const servingG = pick(SERVING_G);
    const text = servingText(rnd);
    const unit = rnd() < 0.3 ? "ml" : "g";
    const guess = pick(GUESSES);
    const amount = pick(AMOUNTS);
    const mode = pick(MODES);
    const exact = pick(EXACTS);
    const kcal = pick(KCALS);
    const [protein, carbs, fat] = pick(MACROS);
    const p = {
      name: "Cookies", kcal_100g: kcal, protein_100g: protein, carbs_100g: carbs, fat_100g: fat,
      serving_g: servingG, serving_text: text, unit, ...(guess ? { serving_guess: guess } : {}),
    };
    const s = { mode, amount, exact };
    const grams = P.amountGrams(p, s);
    lines.push([
      size(P.productServing(p)),
      P.unitChoices(p).map((c) => `${c.value}:${c.label}`).join(","),
      MODES.map((m) => P.unitNote(p, m)).join(";"),
      MODES.map((m) => String(P.gramsPer(p, m))).join(";"),
      state(P.productStart(p)),
      String(grams),
      MODES.map((m) => state(P.switchUnit(p, s, m))).join(";"),
      P.productPortion(p, mode, num(amount), round1(grams)),
      eaten(P.eatenOf(p, s)),
      state(P.afterServingChange(plain, p, s)),
      state(P.afterServingChange(p, forty, s)),
    ].join(" | "));
  }
  return lines;
}

/** 20,000 numbers from seed 4242: toFixed to 0 to 4 places, lineNumber, and amountText. */
function numberLines() {
  const SCALES = [1e-20, 1e-12, 1e-7, 1e-5, 0.001, 0.1, 1, 10, 1000, 1e6, 1e12, 1e17, 1e19, 1e20, 1e21, 1e22];
  const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 1024, 4096];
  const PERS = [34, 28.3495, 29.5735, 11.333333333333334, 500, 5000, 0.1, 3];
  const rnd = lcg(4242);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const lines = [];
  for (let i = 0; i < 20000; i++) {
    const kind = Math.floor(rnd() * 4);
    let x;
    if (kind === 0) x = (rnd() * 2 - 1) * pick(SCALES);
    else if (kind === 1) x = Math.floor(rnd() * 100000) / pick(POW2);
    else if (kind === 2) x = Math.floor(rnd() * 1e6) / 1000;
    else x = (rnd() - 0.5) * 1e22;
    const grams = round1(1 + rnd() * 1500);
    const per = pick(PERS);
    lines.push(`${[0, 1, 2, 3, 4].map((d) => x.toFixed(d)).join(",")} ${P.lineNumber(x)} ${P.amountText(grams, per)} ${P.amountText(Math.abs(x), per)}`);
  }
  return lines;
}

// "Fix the numbers" (#31, C4): viewProduct's `openEdit` and viewProductEdit's `save`, as they are, with
// per100Problem, run with a stand-in for the screen's state, render, run and api.
function fromAppJsIn(fn, first, last) {
  const at = APP_JS.indexOf(fn);
  if (at < 0) throw new Error(`public/app.js no longer has ${JSON.stringify(fn)}; update this script`);
  const start = APP_JS.indexOf(first, at);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  if (!(end > start)) throw new Error(`public/app.js no longer has ${JSON.stringify(first)} in ${fn}; update this script`);
  return APP_JS.slice(start, end + last.length);
}
const OPEN_EDIT = fromAppJsIn("function viewProduct() {", "  const openEdit = () => {", "\n  };\n");
const SAVE = fromAppJsIn("function viewProductEdit() {", "  const save = (e) => {", "\n  };\n");
const PER100 = fromAppJs("function per100Problem(p) {", "\n}\n");
const E = new Function(
  "round", "num", "productServing", "afterServingChange",
  `${PER100}\n` +
    `function openEditOf(p) {\n  const state = { error: "" };\n  const s = { product: p };\n  const sv = productServing(p);\n  const render = () => {};\n${OPEN_EDIT}  openEdit();\n  return s.edit;\n}\n` +
    `function saveOf(p, f) {\n  const state = { error: "" };\n  const s = { product: p, edit: f };\n  const render = () => {};\n  let sent = null;\n` +
    `  const run = (busyText, fn) => { fn(); };\n  const api = (method, url, body) => { sent = body; return new Promise(() => {}); };\n${SAVE}` +
    `  save({ preventDefault() {} });\n  return { body: sent, error: state.error };\n}\n` +
    "return { openEditOf, saveOf };",
)(round, num, P.productServing, P.afterServingChange);

/**
 * 2,000 products from seed 213: the form "Fix the numbers" opens with, and what Save does with it as it
 * opened and with fields changed. A number typed is one Safari's field passes to the page unchanged.
 */
function editLines() {
  const SERVING_G = [null, 0, 2.125, 28.3, 30, 34, 40, 240, 355, 5000];
  const GUESSES = [null, { serving_g: 40, serving_text: "1 bar (40 g)" }, { serving_g: 35, serving_text: "" }];
  const KCALS = [480, 0, 33.3, 120, 899.95, 900, 900.4, 900.5, 950];
  const MACROS = [[5, 70, 20], [0.05, 0.15, 0.25], [12.345, 67.89, 1.005], [100, 0, 0], [22, 22, 50], [0, 100.01, 0], [0, 0, 101]];
  const WHOSE = [["off", false], ["usda", false], ["label", true], ["label", false], ["edit", true]];
  const KEEP = null;
  const NAMES = [KEEP, KEEP, "  Oats  ", "   ", "Granola bar", "Ünïcödé 🥜"];
  const BRANDS = [KEEP, KEEP, "", "  Acme  "];
  const UNITS = [KEEP, KEEP, "g", "ml"];
  const KCALS_TYPED = [KEEP, KEEP, KEEP, KEEP, KEEP, "0", "-0", "0.5", ".5", "12.345", "100", "899.95", "900", "1e2", "1.0", "007", "900.4", "900.5", "950", "1e3"];
  const MACROS_TYPED = [KEEP, KEEP, KEEP, KEEP, KEEP, "0", "-0", "0.5", ".5", "12.345", "100", "1e2", "1.0", "007", "99.99", "100.01", "101"];
  const SERVINGS = [KEEP, KEEP, "", "0", "-0", "30", "0.5", "5000", "5001", "1e2"];
  const PRINTED = [KEEP, KEEP, "", "  2 tbsp  "];
  const FIELDS = ["name", "brand", "kcal_100g", "protein_100g", "carbs_100g", "fat_100g", "serving_g", "serving_text", "unit"];
  const BODY = [...FIELDS, "source"];
  const rnd = lcg(213);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const saved = (p, f) => {
    const { body, error } = E.saveOf(p, f);
    return error ? `refused ${error}` : BODY.map((k) => (body[k] === null ? "null" : String(body[k]))).join("/");
  };
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    const servingG = pick(SERVING_G);
    const text = servingText(rnd);
    const unit = rnd() < 0.3 ? "ml" : "g";
    const guess = pick(GUESSES);
    const kcal = pick(KCALS);
    const [protein, carbs, fat] = pick(MACROS);
    const [source, mine] = pick(WHOSE);
    const p = {
      barcode: "0051500255162", name: "Cookies", brand: "", kcal_100g: kcal, protein_100g: protein, carbs_100g: carbs, fat_100g: fat,
      serving_g: servingG, serving_text: text, unit, source, mine, ...(guess ? { serving_guess: guess } : {}),
    };
    const opened = E.openEditOf(p);
    const asOpened = Object.fromEntries(FIELDS.map((k) => [k, String(opened[k])]));
    const changes = [NAMES, BRANDS, KCALS_TYPED, MACROS_TYPED, MACROS_TYPED, MACROS_TYPED, SERVINGS, PRINTED, UNITS].map(pick);
    const changed = Object.fromEntries(FIELDS.map((k, j) => [k, changes[j] ?? asOpened[k]]));
    lines.push([FIELDS.map((k) => asOpened[k]).join("/"), saved(p, { ...asOpened }), saved(p, changed)].join(" | "));
  }
  return lines;
}

// The nutrition label (#31, C3): viewLabel's `read`, which turns the AI's read into the form, and
// viewLabelForm's `save`, as they are, with blankLabelForm, productProblem and per100Problem, run with a
// stand-in for the screen's state, render, run, api and showProduct.
const LABEL_READ = fromAppJsIn("function viewLabel() {", "  const read = () =>", "\n    });\n");
const LABEL_SAVE = fromAppJsIn("function viewLabelForm() {", "  const save = (e) => {", "\n  };\n");
const BLANK_LABEL = fromAppJs("const blankLabelForm = () => ({", "});\n");
const PRODUCT_PROBLEM = fromAppJs("function productProblem(p) {", "\n}\n");
const L = new Function(
  "round", "round1", "num",
  `${PER100}\n${PRODUCT_PROBLEM}\n${BLANK_LABEL}\n` +
    `async function readOf(answer) {\n  const state = { error: "" };\n  const l = { barcode: null, labelImage: "data:image/jpeg;base64,AA==", frontImage: null, form: null };\n` +
    `  const run = async (busyText, fn) => { try { await fn(); } catch (err) { state.error = err.message; } };\n` +
    `  const api = async () => ({ label: answer, per_100: null });\n${LABEL_READ}  await read();\n  return { form: l.form, error: state.error };\n}\n` +
    `function saveOf(barcode, f) {\n  const state = { error: "" };\n  const l = { barcode, form: f, from: "compose" };\n  state.label = l;\n  const render = () => {};\n` +
    `  let sent = null;\n  let shown = null;\n  const run = (busyText, fn) => { fn(); };\n` +
    `  const api = (method, url, body) => { sent = { method, url, body }; return new Promise(() => {}); };\n` +
    `  const showProduct = (p) => { shown = p; };\n${LABEL_SAVE}  save({ preventDefault() {} });\n  return { sent, shown, error: state.error };\n}\n` +
    "return { readOf, saveOf, blankLabelForm };",
)(round, round1, num);

/**
 * 2,000 reads from seed 316: the form each opens (or what the screen says instead), and what the form's
 * button does with it as it opened and with fields changed, with a barcode and with none. Safari's
 * `required` stops an empty field first; every number typed is one Safari's field passes to the page.
 */
async function labelLines() {
  const KEEP = null;
  const NAMES_READ = ["", "Crunchy granola", "  Oats  ", "Sample peanut butter (fake AI)", "x".repeat(120)];
  const BRANDS_READ = ["", "Hill Farm", " Acme "];
  const AMOUNTS_READ = [0, 0, 0.5, 2.125, 28.3, 32, 40, 55, 240, 355, 5000];
  const KCALS_READ = [0, 190, 260, 0.5, 33.3, 899.95, 1234, 100000];
  const MACROS_READ = [[7, 8, 16], [0, 0, 0], [2.5, 27, 2.5], [50, 50, 50], [0.05, 0.15, 0.25], [10000, 0, 0], [12.345, 67.89, 1.005]];
  const NOTES = ["", "The fat line is blurred."];
  const NAMES = [KEEP, KEEP, KEEP, "", "  Oats  ", "   ", "Granola bar", "Ünïcödé 🥜", "y".repeat(120)];
  const BRANDS = [KEEP, KEEP, "", "  Acme  "];
  const PRINTED = [KEEP, KEEP, "", "  2 tbsp (32g)  "];
  const AMOUNTS = [KEEP, KEEP, KEEP, KEEP, "", "0", "-0", "0.5", "32", "1e2", "5000", "5000.01", "5001", "007", ".5"];
  const UNITS = [KEEP, KEEP, "g", "ml"];
  const KCALS = [KEEP, KEEP, KEEP, KEEP, "", "0", "-0", "190", "0.5", "12.345", "1e3", "900", "100000"];
  const MACROS = [KEEP, KEEP, KEEP, KEEP, "", "0", "-0", "7", "2.5", "50", "100", "101", "10000"];
  const FIELDS = ["name", "brand", "serving_text", "serving_amount", "serving_unit", "calories", "protein_g", "carbs_g", "fat_g", "notes"];
  const TYPED = ["name", "brand", "serving_text", "serving_amount", "serving_unit", "calories", "protein_g", "carbs_g", "fat_g"];
  const REQUIRED = ["name", "serving_amount", "calories", "protein_g", "carbs_g", "fat_g"];
  const BODY = ["name", "brand", "kcal_100g", "protein_100g", "carbs_100g", "fat_100g", "serving_g", "serving_text", "unit", "source"];
  const rnd = lcg(316);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const saved = (barcode, f) => {
    const empty = REQUIRED.find((k) => f[k] === "");
    if (empty) return `safari ${empty}`;
    const { sent, shown, error } = L.saveOf(barcode, f);
    if (error) return `refused ${error}`;
    if (sent) return `${sent.method} ${sent.url} ${BODY.map((k) => String(sent.body[k])).join("/")}`;
    return `food ${[...BODY, "barcode", "mine"].map((k) => String(shown[k])).join("/")}`;
  };
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    const isLabel = rnd() < 0.85;
    const name = pick(NAMES_READ);
    const brand = pick(BRANDS_READ);
    const text = servingText(rnd);
    const amount = pick(AMOUNTS_READ);
    const unit = rnd() < 0.3 ? "ml" : "g";
    const kcal = pick(KCALS_READ);
    const [protein, carbs, fat] = pick(MACROS_READ);
    const notes = pick(NOTES);
    const answer = {
      is_label: isLabel, name, brand, serving_text: text, serving_amount: amount, serving_unit: unit,
      calories: kcal, protein_g: protein, carbs_g: carbs, fat_g: fat, notes,
    };
    const { form, error } = await L.readOf(answer);
    // Refused, the person types the label in from an empty form.
    const opened = form ?? L.blankLabelForm();
    const changes = [NAMES, BRANDS, PRINTED, AMOUNTS, UNITS, KCALS, MACROS, MACROS, MACROS].map(pick);
    const changed = { ...opened, ...Object.fromEntries(TYPED.flatMap((k, j) => (changes[j] === null ? [] : [[k, changes[j]]]))) };
    lines.push([
      form ? FIELDS.map((k) => String(form[k])).join("/") : `refused ${error}`,
      saved("4006381333931", opened), saved("4006381333931", changed), saved(null, opened), saved(null, changed),
    ].join(" | "));
  }
  return lines;
}

const sets = {
  readers: [readerLines, 1000], products: [productLines, 500], numbers: [numberLines, 1000], edits: [editLines, 500], labels: [labelLines, 500],
};
const [which, block] = process.argv.slice(2);
if (which) {
  const [make, size] = sets[which];
  console.log((await make()).slice(Number(block) * size, (Number(block) + 1) * size).join("\n"));
} else {
  for (const [name, [make, size]] of Object.entries(sets)) {
    const lines = await make();
    const digests = [];
    for (let i = 0; i < lines.length; i += size) digests.push(fnv(lines.slice(i, i + size).join("\n")));
    console.log(`${name}: ${lines.length} lines, ${lines.filter((l) => !l.startsWith("null null")).length} not both null`);
    console.log(digests.map((d) => `0x${d.toString(16).toUpperCase().padStart(8, "0")}`).join(", "));
  }
}
