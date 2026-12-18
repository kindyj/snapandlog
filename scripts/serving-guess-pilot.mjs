// Pilot for issue #213: how good is Claude Haiku's guess at a packaged food's serving size?
//
//     node --no-warnings scripts/serving-guess-pilot.mjs <output folder> [--run] [--env <path to .env>]
//
// It takes US packaged products from Open Food Facts whose record DOES carry a serving
// (serving_quantity), gives the model only what the feature would have for a product that has
// none (name, brand, calories per 100 g, package size), and compares its guess with the real
// serving. Without --run it only fetches and lists the products and prints what it would ask.
//
//   - Products: a handful of category searches (under 60 requests in all), a generic User-Agent,
//     nothing sent but the search terms. A record whose serving looks like a typo is skipped.
//   - Model calls: one per product, never more than MAX_CALLS.
//   - ANTHROPIC_API_KEY comes from the environment or the .env file given by --env (default: the
//     repo's own .env); it is never printed.
// Writes <output folder>/products.json (what was fetched) and, with --run, results.json.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeServingGuesser } from "../server/analyze.js";
import { costUsd } from "../server/analyze.js";

const WANT = 40;
const MAX_CALLS = 80;
const PER_CATEGORY = 4;
const CATEGORIES = [
  "cookies", "breakfast-cereals", "salty-snacks", "yogurts", "crackers", "chocolates", "canned-soups",
  "granola-bars", "frozen-meals", "cheeses", "breads", "ice-creams", "peanut-butters", "pasta-sauces",
  "cereal-bars", "candies", "popcorn",
];
const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";

const args = process.argv.slice(2);
const run = args.includes("--run");
const envIdx = args.indexOf("--env");
const envFile = envIdx >= 0 ? args[envIdx + 1] : null;
const [outDir] = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--env");
if (args.includes("--from") && args.indexOf("--from") < args.indexOf(outDir)) { console.error("Put the output folder first"); process.exit(2); }
if (!outDir) {
  console.error("Usage: node scripts/serving-guess-pilot.mjs <output folder> [--run] [--env <path to .env>]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const dotenv = envFile ?? join(repoRoot, ".env");
if (run && !process.env.ANTHROPIC_API_KEY && existsSync(dotenv)) {
  for (const line of readFileSync(dotenv, "utf8").split(/\r?\n/)) {
    if (line.startsWith("ANTHROPIC_API_KEY=")) process.env.ANTHROPIC_API_KEY = line.slice(18).trim();
  }
}

const FIELDS = "code,product_name,brands,quantity,product_quantity,serving_size,serving_quantity,serving_quantity_unit,nutriments";
let requests = 0;

async function search(category) {
  if (++requests > 59) throw new Error("request budget used");
  const url =
    "https://world.openfoodfacts.org/api/v2/search?countries_tags=en%3Aunited-states" +
    `&categories_tags=en%3A${encodeURIComponent(category)}&sort_by=unique_scans_n&page_size=100&fields=${FIELDS}`;
  const res = await fetch(url, { headers: { "User-Agent": "serving-size-pilot/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) return [];
  return (await res.json()).products ?? [];
}

/** A record fit to test with: a gram serving that agrees with its own printed text and the package. */
function usable(p) {
  const serving = Number(p.serving_quantity);
  const pack = Number(p.product_quantity);
  const kcal = Number(p.nutriments?.["energy-kcal_100g"]);
  if (p.countries_tags && !p.countries_tags.includes("en:united-states")) return null;
  if (!p.product_name || !p.brands || !(kcal > 0) || !(pack > 0) || p.quantity == null) return null;
  if (!(serving >= 10 && serving <= 600) || (p.serving_quantity_unit && p.serving_quantity_unit !== "g")) return null;
  if (serving > pack || /\b(?:ml|l|fl|oz)\b/i.test(`${p.quantity} ${p.serving_size}`)) return null;
  // The printed text must carry the same number (skips a typo such as a cookie's 3 g).
  const printed = String(p.serving_size ?? "").match(/(\d+(?:\.\d+)?)\s*g\b/i);
  if (!printed || Math.abs(Number(printed[1]) - serving) > 0.5) return null;
  return { code: p.code, name: p.product_name, brand: p.brands.split(",")[0].trim(), kcalPer100g: kcal, quantity: p.quantity, packageG: pack, realServingG: serving, servingText: p.serving_size };
}

const file = join(outDir, "products.json");
let products;
const fromIdx = args.indexOf("--from");
if (fromIdx >= 0) {
  // Search replies already saved by hand: --from <file> [<file>...]
  products = [];
  const seen = new Set();
  const brandCount = {};
  for (const f of args.slice(fromIdx + 1).filter((a) => !a.startsWith("--"))) {
    for (const p of JSON.parse(readFileSync(f, "utf8")).products ?? []) {
      const u = usable(p);
      if (!u || seen.has(u.code) || (brandCount[u.brand] ?? 0) >= 5) continue;
      seen.add(u.code);
      brandCount[u.brand] = (brandCount[u.brand] ?? 0) + 1;
      products.push({ category: "popular", ...u });
    }
  }
  products = products.slice(0, WANT);
  writeFileSync(file, JSON.stringify(products, null, 2));
} else if (existsSync(file)) {
  products = JSON.parse(readFileSync(file, "utf8"));
} else {
  products = [];
  const seen = new Set();
  for (const category of CATEGORIES) {
    if (products.length >= WANT) break;
    let got = 0;
    for (const p of await search(category)) {
      const u = usable(p);
      if (!u || seen.has(u.code) || seen.has(u.brand + u.name)) continue;
      seen.add(u.code).add(u.brand + u.name);
      products.push({ category, ...u });
      if (++got >= PER_CATEGORY || products.length >= WANT) break;
    }
    console.error(`${category}: ${got} (${requests} requests)`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  writeFileSync(file, JSON.stringify(products, null, 2));
}
console.log(`${products.length} products`);
for (const p of products) console.log(`${p.code}  ${p.realServingG} g  ${p.brand} - ${p.name}`);
if (!run) process.exit(0);
if (products.length > MAX_CALLS) products = products.slice(0, MAX_CALLS);

const guess = makeServingGuesser({ model: MODEL });
const results = [];
let cost = 0;
for (const p of products) {
  const t0 = Date.now();
  try {
    // No packageG: the pilot measures the raw guess; the plausibility rule is checked after.
    const { guess: g, usage } = await guess({ name: p.name, brand: p.brand, kcalPer100g: p.kcalPer100g, quantity: args.includes("--no-quantity") ? "" : p.quantity, packageG: null });
    cost += costUsd(usage.model, usage.input_tokens, usage.output_tokens) ?? 0;
    results.push({ ...p, guessG: g?.serving_g ?? null, guessText: g?.serving_text ?? null, tokens: [usage.input_tokens, usage.output_tokens], ms: Date.now() - t0 });
  } catch (err) {
    results.push({ ...p, guessG: null, error: err.message, ms: Date.now() - t0 });
  }
}
writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));

const errs = results.map((r) => (r.guessG == null ? null : Math.abs(r.guessG - r.realServingG) / r.realServingG));
const answered = errs.filter((e) => e != null);
const n = (f) => answered.filter(f).length;
console.log(`\ncalls ${results.length}, answered ${answered.length}, no answer ${results.length - answered.length}, cost about $${cost.toFixed(4)}`);
console.log(`within 10%: ${n((e) => e <= 0.1)}  within 25%: ${n((e) => e <= 0.25)}  off by more than 50%: ${n((e) => e > 0.5)}`);
const worst = results
  .map((r, i) => ({ r, e: errs[i] }))
  .filter((x) => x.e != null)
  .sort((a, b) => b.e - a.e)
  .slice(0, 8);
const times = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(`latency ms: median ${times[Math.floor(times.length / 2)]}, slowest ${times.at(-1)}`);
console.log("\nworst:");
for (const { r, e } of worst) console.log(`  ${r.brand} - ${r.name}: real ${r.realServingG} g, guess ${r.guessG} g (${r.guessText}), off ${(e * 100).toFixed(0)}%`);
for (const r of results.filter((r) => r.guessG == null)) console.log(`  no answer: ${r.brand} - ${r.name} ${r.error ?? ""}`);
