// Pilot for the accuracy testing program: how much does telling the AI more move its estimate?
//
//     node --no-warnings scripts/accuracy-pilot.mjs <database copy> <output folder> [--run]
//
// It takes one account's photo meals whose note gives the weighed total ("337 grams"),
// and asks the app's own analyzer (server/analyze.js, same prompt and model) about each
// photo several times under each condition:
//
//     photo            the photo alone
//     photo+foods      the photo and the list of foods from the note
//     photo+weight     the photo and the weighed total
//     photo+both       the photo, the foods and the weighed total (what was sent originally)
//     ...+plate        each of the above with the dish's diameter, for meals listed in
//                      <output folder>/plates.json as { "<meal id>": "9 inch bowl" }
//
// Without --run it only prints what it would ask and what that should cost.
// ANTHROPIC_API_KEY comes from the environment or the repo's .env; it is never printed.
// The database copy holds every password hash: keep it out of the repo and delete it after.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_MODEL, makeAnalyzer, costUsd } from "../server/analyze.js";

const USER_ID = 1;
const REPEATS = 3;
const AT_ONCE = 4;
const MODEL = process.env.CLAUDE_MODEL || DEFAULT_MODEL;

const args = process.argv.slice(2);
const run = args.includes("--run");
const [dbFile, outDir] = args.filter((a) => !a.startsWith("--"));
if (!dbFile || !outDir) {
  console.error("Usage: node scripts/accuracy-pilot.mjs <database copy> <output folder> [--run]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
if (!process.env.ANTHROPIC_API_KEY && existsSync(join(repoRoot, ".env"))) {
  for (const line of readFileSync(join(repoRoot, ".env"), "utf8").split(/\r?\n/)) {
    if (line.startsWith("ANTHROPIC_API_KEY=")) process.env.ANTHROPIC_API_KEY = line.slice(18).trim();
  }
}

const db = new DatabaseSync(dbFile, { readOnly: true });
const meals = db
  .prepare("SELECT id, title, note, thumb FROM meals WHERE user_id = ? AND source = 'photo' AND thumb IS NOT NULL ORDER BY id")
  .all(USER_ID)
  .map((m) => {
    const weight = /(\d+(?:\.\d+)?)\s*(?:g|grams)\b/i.exec(m.note);
    const foods = m.note
      .split(/\r?\n/)
      .filter((line) => line.trim() && !/\d\s*(?:g|grams)\b/i.test(line))
      .join("\n");
    const saved = db.prepare("SELECT SUM(calories) kcal FROM meal_items WHERE meal_id = ?").get(m.id);
    return { id: m.id, title: m.title, foods, grams: weight ? Number(weight[1]) : null, savedKcal: Math.round(saved.kcal), thumb: Buffer.from(m.thumb) };
  })
  .filter((m) => m.grams != null);

const platesFile = join(outDir, "plates.json");
const plates = existsSync(platesFile) ? JSON.parse(readFileSync(platesFile, "utf8")) : {};

function conditions(meal) {
  const weight = `Total weight is ${meal.grams} grams.`;
  const base = [
    ["photo", ""],
    ["photo+foods", meal.foods],
    ["photo+weight", weight],
    ["photo+both", [meal.foods, weight].filter(Boolean).join("\n\n")],
  ];
  const plate = plates[meal.id];
  if (!plate) return base;
  const dish = `The food is in a ${plate}.`;
  return [...base, ...base.map(([name, note]) => [`${name}+plate`, [note, dish].filter(Boolean).join("\n\n")])];
}

const jobs = meals.flatMap((meal) =>
  conditions(meal).flatMap(([condition, note]) => Array.from({ length: REPEATS }, (_, rep) => ({ meal, condition, note, rep }))),
);

console.log(`${meals.length} meals with a weighed total, ${jobs.length} questions to ${MODEL}.`);
for (const m of meals) console.log(`  meal ${m.id}: ${m.grams} g, saved as ${m.savedKcal} kcal, ${m.title}${plates[m.id] ? `, in a ${plates[m.id]}` : ""}`);
if (!run) {
  console.log("Nothing was sent. Add --run to ask. On Opus 5.5 a question cost roughly 3 to 5 cents; Sonnet 5.6 has half its price per token, and its cost here is not measured.");
  process.exit(0);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("No ANTHROPIC_API_KEY in the environment or in the repo's .env.");
  process.exit(2);
}

const analyze = makeAnalyzer({ model: MODEL });
const results = [];
let cost = 0;
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const row = { meal: job.meal.id, condition: job.condition, rep: job.rep };
    try {
      const { estimate, usage } = await analyze({ mediaType: "image/jpeg", base64: job.meal.thumb.toString("base64"), note: job.note });
      const sum = (key) => estimate.items.reduce((total, item) => total + (item[key] || 0), 0);
      Object.assign(row, {
        kcal: Math.round(sum("calories")), grams: Math.round(sum("grams")),
        protein: Math.round(sum("protein_g")), carbs: Math.round(sum("carbs_g")), fat: Math.round(sum("fat_g")),
        confidence: estimate.confidence, items: estimate.items.map((i) => `${i.name} ${Math.round(i.grams)}g ${Math.round(i.calories)}kcal`),
      });
      cost += costUsd(usage.model, usage.input_tokens, usage.output_tokens) ?? 0;
    } catch (err) {
      row.error = err.message;
    }
    results.push(row);
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, worker));
writeFileSync(join(outDir, "pilot-results.json"), JSON.stringify(results, null, 1), "utf8");

const pad = (text, width) => String(text).padEnd(width);
for (const meal of meals) {
  console.log(`\nMeal ${meal.id}: ${meal.title} (weighed ${meal.grams} g, saved as ${meal.savedKcal} kcal)`);
  console.log(`  ${pad("condition", 20)}${pad("kcal each run", 22)}${pad("mean", 7)}${pad("grams each run", 20)}errors`);
  for (const [condition] of conditions(meal)) {
    const rows = results.filter((r) => r.meal === meal.id && r.condition === condition);
    const ok = rows.filter((r) => !r.error);
    const mean = ok.length ? Math.round(ok.reduce((t, r) => t + r.kcal, 0) / ok.length) : "-";
    console.log(`  ${pad(condition, 20)}${pad(ok.map((r) => r.kcal).join(", "), 22)}${pad(mean, 7)}${pad(ok.map((r) => r.grams).join(", "), 20)}${rows.length - ok.length || ""}`);
  }
}
console.log(`\nSpent about $${cost.toFixed(2)}. Every answer is in ${join(outDir, "pilot-results.json")}`);
