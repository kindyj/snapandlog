import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import {
  DEFAULT_MODEL, PRICE_CEILING, SERVING_MODEL, chainFor, costAtMostUsd, costUsd, fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fakeServingGuesser, fitLookup,
  makeAnalyzer, makeFoodLookup, makeLabelReader, makeServingGuesser, noRetryAtSpendLimit, normalizeShares, spendLimitWarning, worstCaseUsd,
} from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb, setAdmins } from "../server/db.js";
import { listenOn } from "./serve.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// ---------- Claude, stubbed at the HTTP layer ----------
//
// The analyzers here are the real ones, given a real SDK client whose fetch is a stub. Every
// request the SDK would send is kept in `sent`, and the reply is the next one queued for that
// model: a Messages API response as the API sends it. So these tests check the request as it
// goes out, and put every reply through the same reading and cutting as a live one.

// The app's usual model (DEFAULT_MODEL), and another for the price arithmetic.
const SONNET = "claude-sonnet-5-6";
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
const sent = [];
const queued = new Map();

function queue(model, ...replies) {
  queued.set(model, [...(queued.get(model) ?? []), ...replies]);
}

/** The API's answer: `text` is the reply's JSON as text, or null for no text at all. */
function answer(model, text, { stop = "end_turn", input = 3000, output = 700 } = {}) {
  return {
    status: 200,
    body: {
      id: "msg_test", type: "message", role: "assistant", model,
      // The thinking comes first, its text left out, as these models send it by default.
      content: [{ type: "thinking", thinking: "", signature: "sig" }, ...(text === null ? [] : [{ type: "text", text }])],
      stop_reason: stop, stop_sequence: null,
      usage: { input_tokens: input, output_tokens: output },
    },
  };
}
const apiFailure = (status) => ({ status, body: { type: "error", error: { type: "api_error", message: "Internal server error" } } });

async function stubFetch(url, init) {
  const body = JSON.parse(init.body);
  sent.push({ body, beta: new Headers(init.headers).get("anthropic-beta") });
  const next = queued.get(body.model)?.shift();
  if (!next) throw new Error(`No reply queued for ${body.model}`);
  return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
}

let server;
let base;
let db;

before(async () => {
  db = openDb(":memory:");
  const claude = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: stubFetch });
  const app = createApp({
    db, familyCode: "pancakes", dailyAiLimit: 50, signupsPerDay: 1000, signupsPerVisitor: 1000,
    // Every request here comes from one address, so the limit on its password hashes (tested in auth.test.js) is lifted.
    limits: { hashVisitorPer15Min: 1e6 },
    analyze: makeAnalyzer({ client: claude }),
    compareAnalyzers: [{ model: HAIKU, analyze: makeAnalyzer({ model: HAIKU, client: claude }) }],
    lookupFood: makeFoodLookup({ client: claude }),
    readLabel: makeLabelReader({ client: claude }),
    lookupBarcode: async () => null,
  });
  server = await listenOn(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
// Each test asks for exactly the replies it queued, and the next one starts clean.
afterEach(() => {
  const left = [...queued].filter(([, replies]) => replies.length).map(([model]) => model);
  queued.clear();
  sent.length = 0;
  assert.deepEqual(left, [], "replies were queued that nobody asked for");
});

/** A new account, signed in on its own phone. */
async function person(name) {
  let cookie = "";
  const send = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: await res.json() };
  };
  const made = await send("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(made.status, 201);
  send.id = made.body.user.id;
  return send;
}

/** How many of this person's calls the API never answered: they gave their place back (#125) and are left out of calls(). */
const unanswered = (userId) => db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND unanswered IS NOT NULL").get(userId).n;

/** What this person's Claude calls recorded, oldest first, the unanswered ones apart. */
const calls = (userId) =>
  db
    .prepare("SELECT model, input_tokens, output_tokens, extra FROM ai_calls WHERE user_id = ? AND unanswered IS NULL ORDER BY id")
    .all(userId)
    .map((r) => ({ ...r }));
const row = (model, input_tokens, output_tokens, extra = null) => ({ model, input_tokens, output_tokens, extra });

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const DAY = "2026-12-01";
const BARCODE = "051500255162";

const ESTIMATE = {
  is_food: true,
  title: "Chicken burrito bowl",
  items: [
    { name: "Chicken", portion: "4 oz", grams: 113, calories: 187, protein_g: 35, carbs_g: 0, fat_g: 4 },
    { name: "White rice", portion: "1 cup", grams: 158, calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 },
  ],
  confidence: "medium",
  notes: "The rice is assumed white.",
};
const FOOD_ITEM = {
  name: "Peanut butter", kcal_per_100g: 588, protein_per_100g: 25, carbs_per_100g: 20, fat_per_100g: 50,
  unit_plural: "tablespoons", unit_g: 16, share: 1,
};
/** A lookup reply for these foods, as the schema has it. */
const lookupOf = (foods, extra = {}) => ({ is_food: true, title: "", foods, notes: "A typical smooth peanut butter.", ...extra });
const FOOD = lookupOf([FOOD_ITEM], { title: "Peanut butter" });
const LABEL = {
  is_label: true, name: "Crunchy peanut butter", brand: "Acme", serving_text: "2 tbsp (32g)", serving_amount: 32,
  serving_unit: "g", calories: 190, protein_g: 7, carbs_g: 8, fat_g: 16, notes: "Per serving as packaged.",
};
const text = (value) => JSON.stringify(value);

/** A meal saved from an estimate the way the editor saves it. */
const mealFrom = (estimate) => ({
  day: DAY, title: estimate.title, source: "manual",
  items: estimate.items.map((it) => ({ ...it, grams: it.grams > 0 ? it.grams : null })),
});

const CUT_OFF = "The AI's answer was cut off. Try again.";
const UNREADABLE = "The AI gave an answer the app could not read. Try again.";

// ---------- the browser's own arithmetic ----------
//
// public/app.js runs only in a browser, so the pieces of it these tests need are cut out of
// its source and run here as they are: the number helpers, the label form's check, and the
// sum "Use up the N left" does.
const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function fromAppJs(first, last) {
  const start = APP_JS.indexOf(first);
  const end = start < 0 ? -1 : APP_JS.indexOf(last, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(first)}; update test/analyze.test.js`);
  return APP_JS.slice(start, end + last.length);
}
const HELPERS = fromAppJs("const round = (n)", "\n};\n"); // round, round1, round2, num
/** What the label form says is wrong with numbers per 100 g, or "" when nothing is. */
const per100Problem = new Function(`${HELPERS}${fromAppJs("function per100Problem(p) {", "\n}\n")} return per100Problem;`)();
const useUpSplit = new Function(`${HELPERS}${fromAppJs("function useUpSplit(", "\n}\n")} return useUpSplit;`)();

/** The meal "Use up the N left" saves for `kcal` calories of a looked-up food, built as viewFinish builds it. */
function useUp(food, kcal) {
  const found = {
    name: food.name, kcal: food.kcal_per_100g, grams: 100,
    protein: food.protein_per_100g, carbs: food.carbs_per_100g, fat: food.fat_per_100g,
  };
  const a = useUpSplit([{ perGram: found.kcal / found.grams, protein: found.protein, carbs: found.carbs, fat: found.fat }], [1], String(kcal));
  const item = {
    name: found.name.trim(), portion: `${a.grams} g`, grams: a.grams,
    calories: a.calories, protein_g: a.protein_g, carbs_g: a.carbs_g, fat_g: a.fat_g,
  };
  return { day: DAY, source: "manual", title: item.name, note: "", items: [item] };
}

test("each kind of call asks for its own max_tokens, and the length limits reach the model as words", async () => {
  const p = await person("Limits");
  queue(SONNET, answer(SONNET, text(ESTIMATE)), answer(SONNET, text(FOOD)), answer(SONNET, text(LABEL)));
  assert.equal((await p("POST", "/api/analyze", { note: "a burrito bowl" })).status, 200);
  assert.equal((await p("POST", "/api/foods/lookup", { food: "peanut butter" })).status, 200);
  assert.equal((await p("POST", "/api/foods/label", { label: PHOTO })).status, 200);

  assert.deepEqual(
    sent.map((s) => [s.body.model, s.body.max_tokens, s.body.output_config.effort]),
    [[SONNET, 4000, "medium"], [SONNET, 3000, "low"], [SONNET, 2000, "medium"]],
  );
  // The request is the one the SDK's own parse sends: structured output, with the fallback.
  for (const s of sent) {
    assert.equal(s.body.output_config.format.type, "json_schema");
    assert.deepEqual(s.beta.split(","), ["server-side-fallback-2026-07-01", "structured-outputs-2025-12-15"]);
    assert.equal(s.body.fallbacks, "default");
  }
  assert.match(sent[0].body.system, /List at most 30 items\./);
  const schema = sent[0].body.output_config.format.schema;
  assert.equal(schema.$defs, undefined, "every field is sent inline, as before");
  const estimate = schema.properties;
  assert.match(estimate.title.description, /^Short name for the whole meal.* At most 120 characters\.$/);
  assert.match(estimate.items.items.properties.name.description, /At most 120 characters\./);
  assert.match(estimate.items.items.properties.portion.description, /^Estimated amount.* At most 120 characters\.$/);
  assert.match(estimate.items.items.properties.grams.description, /^The weight of that whole portion/, "untouched");
  assert.match(estimate.notes.description, /^One or two sentences.* At most 500 characters\.$/);
  const food = sent[1].body.output_config.format.schema.properties;
  assert.match(food.title.description, /At most 120 characters\./);
  assert.match(food.notes.description, /At most 500 characters\./);
  const item = food.foods.items.properties;
  assert.match(item.name.description, /At most 120 characters\./);
  assert.match(item.unit_plural.description, /At most 60 characters\./);
  assert.match(sent[1].body.system, /List at most 4 foods/);
  const label = sent[2].body.output_config.format.schema.properties;
  for (const key of ["name", "brand", "serving_text"]) assert.match(label[key].description, /At most 120 characters\./, key);
  assert.match(label.notes.description, /At most 500 characters\./);
});

test("a reply that fits comes through unchanged, is recorded, and saves", async () => {
  const p = await person("Fits");
  queue(SONNET, answer(SONNET, text(ESTIMATE), { input: 3600, output: 900 }));
  const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.estimate, ESTIMATE);
  assert.deepEqual(calls(p.id), [row(SONNET, 3600, 900)]);
  assert.equal((await p("POST", "/api/meals", mealFrom(res.body.estimate))).status, 201);
});

test("an over-long estimate is cut to what a meal accepts, and saves", async () => {
  const p = await person("Feast");
  const huge = {
    is_food: true,
    title: `  ${"Very big feast ".repeat(30)}`,
    items: Array.from({ length: 34 }, (_, i) => ({
      name: i === 0 ? "🍔".repeat(100) : i === 1 ? "   " : `Food ${i} ${"x".repeat(200)}`,
      portion: "a lot ".repeat(50),
      grams: i === 2 ? -5 : 99999,
      calories: 50000,
      protein_g: i === 2 ? -3 : 3000,
      carbs_g: 2500,
      fat_g: i === 2 ? 12.5 : 2000.5,
    })),
    confidence: "low",
    notes: "Long. ".repeat(400),
  };
  queue(SONNET, answer(SONNET, text(huge), { output: 3900 }));
  const res = await p("POST", "/api/analyze", { note: "everything" });
  assert.equal(res.status, 200);
  const e = res.body.estimate;

  assert.equal(e.title.length, 120);
  assert.match(e.title, /^Very big feast .*…$/);
  assert.equal(e.items.length, 30, "foods past the 30th are left out");
  assert.match(e.notes, /^Only the first 30 of the 34 foods the AI listed are here\. Long\. /, "and the person is told");
  assert.ok(e.notes.length <= 500);
  assert.equal(e.items[0].name, `${"🍔".repeat(59)}…`, "an emoji is never cut in half");
  assert.equal(e.items[1].name, "Unnamed food", "a food with no name keeps its calories");
  assert.deepEqual([e.items[2].grams, e.items[2].protein_g, e.items[2].fat_g], [0, 0, 12.5], "below 0 is 0; in range is kept");
  // Every limit a meal is saved with, reached, so lowering one in meal-routes.js alone fails the save below.
  assert.deepEqual(
    { ...e.items[3], name: e.items[3].name.length, portion: e.items[3].portion.length },
    { name: 120, portion: 120, grams: 20000, calories: 20000, protein_g: 2000, carbs_g: 2000, fat_g: 2000 },
  );
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 3900)]);

  const saved = await p("POST", "/api/meals", mealFrom(e));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const [meal] = (await p("GET", `/api/days/${DAY}`)).body.meals;
  assert.equal(meal.items.length, 30);
  assert.equal(meal.title, e.title);
});

test("a reply cut off by max_tokens is recorded and answered with a clear 502, not a 500", async () => {
  const p = await person("Cut off");
  queue(
    SONNET,
    answer(SONNET, text(ESTIMATE).slice(0, 60), { stop: "max_tokens", input: 3600, output: 4000 }),
    // Stopped while still thinking: no text at all.
    answer(SONNET, null, { stop: "max_tokens", input: 3600, output: 4000 }),
    // Cut off just after the JSON closed: it reads, but the stop reason says it is not whole.
    answer(SONNET, text(ESTIMATE), { stop: "max_tokens", input: 3600, output: 4000 }),
  );
  for (let i = 0; i < 3; i++) {
    const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.deepEqual([res.status, res.body.error], [502, CUT_OFF], `reply ${i}`);
  }
  assert.deepEqual(calls(p.id), [row(SONNET, 3600, 4000), row(SONNET, 3600, 4000), row(SONNET, 3600, 4000)]);
  const usage = (await p("GET", "/api/usage")).body;
  assert.equal(usage.estimates, 3, "billed calls are in the month's usage");
  assert.ok(Math.abs(usage.cost_usd - 3 * (3600 * 2 + 4000 * 10) / 1e6) < 1e-9);
});

test("a reply that cannot be read is recorded and answered with a clear 502, not a 500", async () => {
  const p = await person("Unreadable");
  queue(
    SONNET,
    answer(SONNET, "Here is my estimate: about 800 calories.", { output: 300 }),
    answer(SONNET, text({ ...ESTIMATE, items: "chicken and rice" }), { output: 400 }),
  );
  for (let i = 0; i < 2; i++) {
    const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.deepEqual([res.status, res.body.error], [502, UNREADABLE], `reply ${i}`);
  }
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 300), row(SONNET, 3000, 400)]);
});

test("a reply that stopped because it does not match the schema is never used, even when it reads; and the answer is the last text block", async () => {
  const p = await person("Mismatch");
  // Sonnet 5.6 may stop with schema_enforcement_failed (HTTP 200, billed): Anthropic's structured
  // outputs troubleshooting page says to parse JSON only at end_turn and discard anything else.
  queue(
    SONNET,
    answer(SONNET, null, { stop: "schema_enforcement_failed", output: 300 }),
    answer(SONNET, text(ESTIMATE), { stop: "schema_enforcement_failed", output: 400 }),
  );
  for (let i = 0; i < 2; i++) {
    const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.deepEqual([res.status, res.body.error], [502, UNREADABLE], `reply ${i}`);
  }
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 300), row(SONNET, 3000, 400)], "billed, so recorded");

  // Its migration guide: "Read JSON from the last text block: An earlier block can hold unfinished JSON."
  const twice = answer(SONNET, text(ESTIMATE));
  twice.body.content.splice(1, 0, { type: "text", text: text(ESTIMATE).slice(0, 60) });
  queue(SONNET, twice);
  const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.deepEqual([res.status, res.body.estimate], [200, ESTIMATE]);
});

test("a refusal is recorded too; a call the API never answered records no tokens and gives its place back", async () => {
  const p = await person("Refused");
  queue(SONNET, answer(SONNET, null, { stop: "refusal", output: 50 }), apiFailure(500));
  const refused = await p("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.deepEqual([refused.status, refused.body.error], [422, "The AI declined to estimate that. You can enter the meal by hand."]);
  const failed = await p("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.deepEqual([failed.status, failed.body.error], [502, "The AI had a problem. Try again."]);
  // #125: a call the API never answered gives its place back; only the refusal, which was billed, counts.
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 50)]);
  assert.equal(unanswered(p.id), 1, "the failed call is kept, marked, against its own allowance");
});

test("an answer a fallback model gave after Sonnet 5.6 declined: every attempt in usage.iterations goes in ai_spend, at its own model", async () => {
  const p = await person("Fallback");
  // As the API sends it (Anthropic's model-migration guide, "Billing", and SDK 1.14.0's types
  // BetaMessageIterationUsage and BetaFallbackMessageIterationUsage): the declined attempt is a
  // `message` entry, the attempt that answered a `fallback_message` entry, and the top-level usage
  // covers only that answer.
  const entry = (type, model, input_tokens, output_tokens) => ({
    type, model, input_tokens, output_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null,
  });
  const reply = answer("claude-sonnet-5-5", text(ESTIMATE), { input: 3100, output: 700 });
  reply.body.usage.iterations = [entry("message", SONNET, 3000, 120), entry("fallback_message", "claude-sonnet-5-5", 3100, 700)];
  queue(SONNET, reply);
  const last = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ai_spend").get().id;
  const res = await p("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.equal(res.status, 200);
  assert.deepEqual(calls(p.id), [row("claude-sonnet-5-5", 3100, 700)], "the call's own row is the answer's");
  assert.deepEqual(
    db.prepare("SELECT model, input_tokens, output_tokens, declined FROM ai_spend WHERE id > ? ORDER BY id").all(last).map((r) => ({ ...r })),
    [
      { model: SONNET, input_tokens: 3000, output_tokens: 120, declined: 1 },
      { model: "claude-sonnet-5-5", input_tokens: 3100, output_tokens: 700, declined: null },
    ],
  );
  // With no iterations, as before: one row, the answer's.
  queue(SONNET, answer(SONNET, text(ESTIMATE), { input: 3600, output: 900 }));
  assert.equal((await p("POST", "/api/analyze", { note: "a burrito bowl" })).status, 200);
  assert.deepEqual(
    { ...db.prepare("SELECT model, input_tokens, output_tokens, declined FROM ai_spend ORDER BY id DESC LIMIT 1").get() },
    { model: SONNET, input_tokens: 3600, output_tokens: 900, declined: null },
  );
});

test("each call's worst case: its own request at the most it can be, at its model's price and every model it may fall back to, on every try", () => {
  const ceiling = (inputTokens, outputTokens) => (inputTokens * 2 + outputTokens * 10) / 1e6; // Sonnet 5.6's, 5.5's and 5's prices
  // An estimate: Sonnet 5.6, then Sonnet 5.5 and Sonnet 5, up to 4,000 tokens out each, and the SDK's
  // two retries after a timeout or a lost connection: three requests.
  const usual = makeAnalyzer();
  const plain = usual.worstUsd({ note: "rice" });
  assert.ok(plain > 3 * 3 * ceiling(0, 4000), String(plain));
  // A photo is counted at 5,000 tokens, above the 4,784 a photo can be on these models.
  const photo = usual.worstUsd({ mediaType: "image/jpeg", base64: "/9j/", note: "rice" });
  assert.ok(photo - plain >= 3 * (5000 * (2 + 2 + 2)) / 1e6 - 1e-9, `${photo} ${plain}`);
  // A longer note can only hold more: three bytes a character is the most UTF-8 takes for one.
  assert.ok(usual.worstUsd({ note: "é".repeat(2000) }) > plain);
  // The serving guess: Haiku, which has no fallback, with no retry: well under a cent.
  const serving = makeServingGuesser().worstUsd({ name: "Cookies", brand: "Acme", kcalPer100g: 480 });
  assert.ok(serving < 0.002 && serving > (1000 * 0.5) / 1e6, String(serving));
  // A client given by a test is asked how often it retries.
  const once = makeAnalyzer({ client: new Anthropic({ apiKey: "test-key", maxRetries: 0 }) }).worstUsd({ note: "rice" });
  assert.ok(Math.abs(once * 3 - plain) < 1e-9);
  // The stand-ins for FAKE_AI hold what the real calls would.
  assert.equal(fakeAnalyzer.worstUsd({ note: "rice" }), plain);
  assert.equal(fakeFoodLookup.worstUsd({ food: "rice" }), makeFoodLookup().worstUsd({ food: "rice" }));
});

// The claude-api reference's current models (SKILL.md, "Current Models", cached 2026-11-03; Mythos 5
// and Haiku 4.5's full id from shared/models.md), read 2026-12-07 (issue #65), and Sonnet 5.6's from Anthropic's
// pricing page, read 2026-12-24: US dollars a million tokens, [input, output]. Copied here, not read from server/analyze.js, so a price changed there
// alone fails this.
const REFERENCE_PRICES = {
  "claude-fable-5-2": [8, 40], "claude-mythos-5-2": [8, 40], "claude-fable-5-1": [10, 50], "claude-mythos-5-1": [10, 50],
  "claude-fable-5": [10, 50], "claude-mythos-5": [10, 50], "claude-opus-5-5": [4, 20], "claude-opus-5": [5, 25], "claude-opus-4-8": [5, 25],
  "claude-opus-4-7": [5, 25], "claude-opus-4-6": [5, 25], "claude-sonnet-5-6": [2, 10], "claude-sonnet-5-5": [2, 10], "claude-sonnet-5": [2, 10], "claude-sonnet-4-6": [3, 15],
  "claude-haiku-5-5": [0.1, 0.5], "claude-haiku-4-5": [1, 5], "claude-haiku-4-5-20251001": [1, 5],
};

test("every current model has its price, as the claude-api reference gives it, and so does every model the app is set to call", () => {
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} is not ${b}`);
  for (const [model, [input, output]] of Object.entries(REFERENCE_PRICES)) {
    near(costUsd(model, 1_000_000, 0), input, `${model} input`);
    near(costUsd(model, 0, 1_000_000), output, `${model} output`);
  }
  assert.deepEqual(PRICE_CEILING, [10, 50], "Fable 5.1's and Fable 5's, the dearest");
  // The models the app calls unless CLAUDE_MODEL says otherwise, and the ones it names as their fallbacks.
  assert.equal(DEFAULT_MODEL, "claude-sonnet-5-6");
  assert.equal(SERVING_MODEL, "claude-haiku-5-5");
  assert.deepEqual(makeAnalyzer().models, [DEFAULT_MODEL, "claude-sonnet-5-5", "claude-sonnet-5"]);
  assert.deepEqual(makeServingGuesser().models, [SERVING_MODEL]);
  for (const fn of [makeAnalyzer(), makeFoodLookup(), makeLabelReader(), makeServingGuesser(), fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fakeServingGuesser]) {
    assert.ok(fn.models.length > 0);
    for (const model of fn.models) assert.notEqual(costUsd(model, 1, 1), null, `${model} has no price`);
  }
  // index.js calls the default when CLAUDE_MODEL is not set.
  assert.match(readFileSync(new URL("../server/index.js", import.meta.url), "utf8"), /env\.CLAUDE_MODEL \|\| DEFAULT_MODEL/);
});

test("the models one call may be billed at: its own, then each fallback the reference names, or two at the highest prices known", () => {
  assert.deepEqual(chainFor("claude-opus-5-5"), ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]);
  assert.deepEqual(chainFor("claude-sonnet-5-6"), ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5"]);
  assert.deepEqual(chainFor("claude-sonnet-5-5"), ["claude-sonnet-5-5", "claude-sonnet-5"]);
  assert.deepEqual(chainFor("claude-fable-5-2"), ["claude-fable-5-2", "claude-opus-5", "claude-opus-4-8"]);
  assert.deepEqual(chainFor("claude-haiku-5-5"), ["claude-haiku-5-5"], "Haiku has no fallback");
  // A model whose fallbacks the reference does not list: two of them, of no known model.
  assert.deepEqual(chainFor("claude-fable-5"), ["claude-fable-5", null, null]);
  assert.deepEqual(chainFor("claude-mystery-1"), ["claude-mystery-1", null, null]);
  // What the app is set to call is the model and its named fallbacks only.
  assert.deepEqual(makeAnalyzer({ model: "claude-mystery-1" }).models, ["claude-mystery-1"]);
  assert.deepEqual(makeAnalyzer({ model: "claude-fable-5-2" }).models, ["claude-fable-5-2", "claude-opus-5", "claude-opus-4-8"]);
});

test("the worst case of one request, worked out by hand: every byte of the system prompt, the schema and the text, 5,000 a photo and 2,000 more, at 1.1 times the price", () => {
  const schema = z.object({ grams: z.number().describe("Grams.") });
  const schemaBytes = Buffer.byteLength(JSON.stringify(betaZodOutputFormat(schema)), "utf8");
  const request = { system: "s".repeat(1000), schema, content: [{ type: "image" }, { type: "text", text: "é".repeat(10) }], maxTokens: 300 };
  const inputTokens = 1000 + schemaBytes + 5000 + 20 + 2000;
  // Where the call will run, and so whether it costs 1.1 times as much (US-only inference), is not known before the answer.
  const at = ([i, o]) => (1.1 * (inputTokens * i + 300 * o)) / 1e6;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} is not ${b}`);
  near(worstCaseUsd({ ...request, chain: ["claude-opus-5-5"], requests: 1 }), at([4, 20]));
  // Each model of the chain, a fallback with no known model at the highest prices, on each request.
  near(worstCaseUsd({ ...request, chain: ["claude-opus-5-5", "claude-opus-4-8", null], requests: 3 }), 3 * (at([4, 20]) + at([5, 25]) + at([10, 50])));
  // Haiku 4.5 is never billed at the US-only rate, but the worst case is 1.1 times every price all the same.
  near(worstCaseUsd({ ...request, chain: ["claude-haiku-4-5"], requests: 1 }), at([1, 5]));
  // Each part counts: one byte more of the system prompt, or of the schema, is one token more.
  near(worstCaseUsd({ ...request, system: "s".repeat(1001), chain: ["claude-opus-5-5"], requests: 1 }) - at([4, 20]), (1.1 * 4) / 1e6);
  const wider = z.object({ grams: z.number().describe("Grams, as weighed.") });
  const more = Buffer.byteLength(JSON.stringify(betaZodOutputFormat(wider)), "utf8") - schemaBytes;
  assert.ok(more > 0);
  near(worstCaseUsd({ ...request, schema: wider, chain: ["claude-opus-5-5"], requests: 1 }) - at([4, 20]), (1.1 * more * 4) / 1e6);
});

test("token counts sent as strings of a whole number are read as the number, and an attempt with no model named is not taken for any model", async () => {
  const p = await person("Counts");
  const reply = answer("claude-opus-4-8", text(ESTIMATE), { input: "3100", output: 700 });
  reply.body.usage.iterations = [
    { type: "message", input_tokens: 2000, output_tokens: "5" }, // no model named
    { type: "fallback_message", model: "claude-opus-4-8", input_tokens: "3100", output_tokens: 700 },
  ];
  queue(SONNET, reply);
  const last = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ai_spend").get().id;
  assert.equal((await p("POST", "/api/analyze", { note: "a burrito bowl" })).status, 200);
  assert.deepEqual(calls(p.id), [row("claude-opus-4-8", 3100, 700)]);
  assert.deepEqual(
    db.prepare("SELECT model, input_tokens, output_tokens, declined FROM ai_spend WHERE id > ? ORDER BY id").all(last).map((r) => ({ ...r })),
    [
      { model: null, input_tokens: 2000, output_tokens: 5, declined: 1 },
      { model: "claude-opus-4-8", input_tokens: 3100, output_tokens: 700, declined: null },
    ],
  );
});

test("an answer with a token count no API sends, or that would cost more than its call could at its most, is not counted by its counts: its row says so, ai_spend gets nothing, the log names it", async () => {
  const p = await person("Unbelievable");
  const cases = [
    { input_tokens: -3100 }, { output_tokens: 700.6 }, { output_tokens: null }, { input_tokens: "1e3" }, { input_tokens: "12.0" },
    { input_tokens: 2 ** 53 }, { input_tokens: 1e300 },
    { output_tokens: 3_000_000 }, // a whole number, but $30 at Sonnet 5.6's price: more than the call's worst case
    { iterations: [null] }, { iterations: [{ type: "message", model: SONNET, input_tokens: 2000, output_tokens: -5 }] }, { iterations: "two" },
  ];
  const last = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ai_spend").get().id;
  const said = [];
  const error = console.error;
  console.error = (...line) => said.push(line.join(" "));
  try {
    for (const counts of cases) {
      const reply = answer(SONNET, text(ESTIMATE));
      Object.assign(reply.body.usage, counts);
      queue(SONNET, reply);
      assert.equal((await p("POST", "/api/analyze", { note: "a burrito bowl" })).status, 200, `${JSON.stringify(counts)}: the estimate is still the person's`);
    }
  } finally {
    console.error = error;
  }
  assert.deepEqual(calls(p.id), cases.map(() => row(SONNET, null, null)));
  assert.deepEqual(
    db.prepare("SELECT usage_unreadable AS u FROM ai_calls WHERE user_id = ?").all(p.id).map((r) => r.u),
    cases.map(() => 1),
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_spend WHERE id > ?").get(last).n, 0);
  assert.equal(said.filter((l) => l.includes(" the answer's token counts could not be read ")).length, cases.length, said.join("\n"));
});

test("the client the app makes for itself notes how each request ended: a call whose three requests were each refused before a byte left is unanswered and has no tokens; one reset once made does not", async () => {
  const realFetch = globalThis.fetch;
  const savedKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-key";
  const failure = { code: "ECONNREFUSED", syscall: "connect" };
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(`${failure.syscall} ${failure.code}`), failure) });
  };
  const error = console.error;
  console.error = () => {};
  try {
    // makeAnalyzer() with no client: the one server/index.js uses, with the SDK's two retries.
    await assert.rejects(makeAnalyzer()({ note: "rice" }), (err) => err.unanswered === true && err.noTokens === true);
    assert.equal(requests, 3);
    Object.assign(failure, { code: "ECONNRESET", syscall: "read" });
    await assert.rejects(makeAnalyzer()({ note: "rice" }), (err) => err.unanswered === true && err.noTokens === undefined);
  } finally {
    console.error = error;
    globalThis.fetch = realFetch;
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  }
});

test("US-only inference is 1.1 times the price on Claude 4.6 and later, as is a geo the app does not know or none; global routing is the list price, and so is Haiku 4.5 anywhere", () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} is not ${b}`);
  near(costAtMostUsd(OPUS, 1_000_000, 0, "us"), 4.4);
  near(costAtMostUsd(OPUS, 0, 1_000_000, "us"), 22);
  near(costAtMostUsd(OPUS, 1_000_000, 0, "global"), 4);
  for (const geo of ["eu", "US", "", null, undefined]) near(costAtMostUsd(OPUS, 1_000_000, 0, geo), 4.4);
  near(costAtMostUsd("claude-sonnet-4-6", 1_000_000, 0, "us"), 3.3);
  near(costAtMostUsd("claude-haiku-4-5", 1_000_000, 0, "us"), 1);
  near(costAtMostUsd("claude-haiku-4-5-20251001", 1_000_000, 0, null), 1);
  // A model with no price: the highest prices known, 1.1 times them unless it ran under global routing.
  near(costAtMostUsd("claude-mystery-1", 1_000_000, 0, "us"), 11);
  near(costAtMostUsd(null, 1_000_000, 0, "global"), 10);
});

test("a food lookup is cut to a product's limits and saves; a cut-off lookup is recorded", async () => {
  const p = await person("Lookup");
  queue(
    SONNET,
    answer(SONNET, text({
      ...FOOD, notes: "n".repeat(900),
      foods: [{
        ...FOOD_ITEM, name: "Peanut butter ".repeat(20), kcal_per_100g: 1200, protein_per_100g: 130, carbs_per_100g: 250,
        fat_per_100g: 150, unit_plural: "heaped tablespoons ".repeat(10), unit_g: 9000,
      }],
    })),
    answer(SONNET, text(FOOD).slice(0, 30), { stop: "max_tokens", output: 2000 }),
  );
  const res = await p("POST", "/api/foods/lookup", { food: "peanut butter" });
  assert.equal(res.status, 200);
  const f = res.body.food;
  // Every limit a product's numbers are saved with, reached.
  assert.deepEqual(
    [f.kcal_per_100g, f.protein_per_100g, f.carbs_per_100g, f.fat_per_100g, f.unit_g, f.notes.length],
    [900, 100, 100, 100, 5000, 500],
  );
  // Cut at a space, which is trimmed off before the "…".
  assert.equal(f.name, `${"Peanut butter ".repeat(20).slice(0, 118)}…`);
  assert.ok(f.unit_plural.length <= 60 && f.unit_plural.endsWith("…"));

  // Added to the day the way "Use up the N left" adds it: one food, by its weight.
  const meal = useUp(f, 450);
  assert.deepEqual(meal.items[0], { name: f.name, portion: "50 g", grams: 50, calories: 450, protein_g: 50, carbs_g: 50, fat_g: 50 });
  assert.equal((await p("POST", "/api/meals", meal)).status, 201);
  // And its numbers per 100 g are ones a product can be saved with.
  const product = {
    name: f.name, kcal_100g: f.kcal_per_100g, protein_100g: f.protein_per_100g, carbs_100g: f.carbs_per_100g,
    fat_100g: f.fat_per_100g, source: "edit",
  };
  assert.equal((await p("PUT", `/api/foods/barcode/${BARCODE}`, product)).status, 200);

  // Other text: "peanut butter" again would be answered from the saved lookup (issue #251).
  const cut = await p("POST", "/api/foods/lookup", { food: "crunchy peanut butter" });
  assert.deepEqual([cut.status, cut.body.error], [502, CUT_OFF]);
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 700), row(SONNET, 3000, 2000)]);
});

/** A product saved the way the label form saves it, from a label read and its numbers per 100 g. */
const labelProduct = (l, per100) => ({
  name: l.name, brand: l.brand, ...per100, serving_g: l.serving_amount, serving_text: l.serving_text,
  unit: l.serving_unit, source: "label",
});

test("a label read as printed comes through unchanged, passes the label form's check, and saves", async () => {
  const p = await person("Label");
  queue(SONNET, answer(SONNET, text(LABEL)));
  const res = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.label, LABEL);
  assert.deepEqual(res.body.per_100, { kcal_100g: 593.8, protein_100g: 21.9, carbs_100g: 25, fat_100g: 50 });
  assert.equal(per100Problem({ ...res.body.per_100, unit: "g" }), "");
  const saved = await p("PUT", `/api/foods/barcode/${BARCODE}`, labelProduct(res.body.label, res.body.per_100));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
});

test("a photo read as no label has no numbers per 100 g, whatever numbers came with the answer", async () => {
  const p = await person("No label");
  const read = { ...LABEL, is_label: false, notes: "The photo shows the front of the jar." };
  queue(SONNET, answer(SONNET, text(read)));
  const res = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.deepEqual([res.status, res.body], [200, { label: read, per_100: null }]);
});

test("a misread label is not cut into one that looks right: the label form still refuses it", async () => {
  const p = await person("Misread");
  queue(
    SONNET,
    // The serving read as 3.2 g, not 32 g.
    answer(SONNET, text({ ...LABEL, serving_text: "2 tbsp (3.2g)", serving_amount: 3.2 })),
    // The calories read as 1900, not 190.
    answer(SONNET, text({ ...LABEL, calories: 1900 })),
  );
  const serving = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.equal(serving.status, 200);
  // Cut in proportion to the serving, 190 kcal became 28.8: 900 per 100 g, which the form let through.
  assert.deepEqual(
    [serving.body.label.serving_amount, serving.body.label.calories, serving.body.label.protein_g, serving.body.label.fat_g],
    [3.2, 190, 7, 16],
  );
  assert.deepEqual(serving.body.per_100, { kcal_100g: 5937.5, protein_100g: 218.8, carbs_100g: 250, fat_100g: 500 });
  assert.equal(
    per100Problem({ ...serving.body.per_100, unit: "g" }),
    "That is 5938 calories in 100 g, more than any food has. Check the calories and the serving size.",
  );

  const calories = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.equal(calories.body.label.calories, 1900, "was cut to 288, which is 900 per 100 g");
  assert.match(per100Problem({ ...calories.body.per_100, unit: "g" }), /^That is 5938 calories in 100 g/);

  // And should the form's check be skipped, the route refuses them too.
  for (const res of [serving, calories]) {
    const saved = await p("PUT", `/api/foods/barcode/${BARCODE}`, labelProduct(res.body.label, res.body.per_100));
    assert.equal(saved.status, 400, JSON.stringify(saved.body));
  }
});

test("an over-long label read is cut to what a product accepts, and an absurd number to a ceiling that is still refused", async () => {
  const p = await person("Long label");
  queue(
    SONNET,
    answer(SONNET, text({
      ...LABEL, name: "Crunchy ".repeat(30), brand: "Acme ".repeat(40), serving_text: "2 tablespoons (32g) ".repeat(20),
      serving_amount: 9000, calories: 1e9, protein_g: 250000, carbs_g: -4, fat_g: 16, notes: "x".repeat(2000),
    })),
    answer(SONNET, null, { stop: "max_tokens", output: 2000 }),
  );
  const res = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.equal(res.status, 200);
  const l = res.body.label;
  // Every limit a product's texts and serving are saved with, reached.
  for (const [key, most] of [["name", 120], ["brand", 120], ["serving_text", 120], ["notes", 500]]) {
    assert.ok(l[key].length === most && l[key].endsWith("…"), key);
  }
  // The ceilings are above what the largest serving, 5,000 g, could hold (45,000 kcal and 5,000 g).
  assert.deepEqual([l.serving_amount, l.calories, l.protein_g, l.carbs_g, l.fat_g], [5000, 100000, 10000, 0, 16]);
  // So a number cut to one is still impossible per 100 g, whatever the serving, and is refused.
  assert.deepEqual(res.body.per_100, { kcal_100g: 2000, protein_100g: 200, carbs_100g: 0, fat_100g: 0.3 });
  assert.match(per100Problem({ ...res.body.per_100, unit: "g" }), /^That is 2000 calories in 100 g/);
  const refused = await p("PUT", `/api/foods/barcode/${BARCODE}`, labelProduct(l, res.body.per_100));
  assert.equal(refused.status, 400, JSON.stringify(refused.body));

  // Corrected by the person, it saves with the texts and serving as they were cut.
  const corrected = { kcal_100g: 900, protein_100g: 100, carbs_100g: 0, fat_100g: 0.3 };
  const saved = await p("PUT", `/api/foods/barcode/${BARCODE}`, labelProduct(l, corrected));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const cut = await p("POST", "/api/foods/label", { barcode: BARCODE, label: PHOTO });
  assert.deepEqual([cut.status, cut.body.error], [502, CUT_OFF]);
  assert.deepEqual(calls(p.id), [row(SONNET, 3000, 700), row(SONNET, 3000, 2000)]);
});

test("'Use up the N left' saves even a food with almost no calories, by capping what it adds", async () => {
  const p = await person("Use up");
  const COLA = lookupOf([{ ...FOOD_ITEM, name: "Diet cola", kcal_per_100g: 0.4, protein_per_100g: 0, carbs_per_100g: 0.1, fat_per_100g: 0 }]);
  const OIL = lookupOf([{ ...FOOD_ITEM, name: "Olive oil", kcal_per_100g: 884, protein_per_100g: 0, carbs_per_100g: 0, fat_per_100g: 100 }]);
  queue(SONNET, answer(SONNET, text(FOOD)), answer(SONNET, text(COLA)), answer(SONNET, text(OIL)));
  const lookUp = async (food) => (await p("POST", "/api/foods/lookup", { food })).body.food;

  // An ordinary food, well inside the limits, comes out as it always did.
  const pb = useUp(await lookUp("peanut butter"), 500);
  assert.deepEqual(pb.items[0], {
    name: "Peanut butter", portion: "85 g", grams: 85, calories: 500, protein_g: 21.3, carbs_g: 17, fat_g: 42.5,
  });
  assert.equal((await p("POST", "/api/meals", pb)).status, 201);

  // 1,500 kcal of diet cola is 375,000 g, which no meal saves with: it is capped at 20,000 g.
  const cola = useUp(await lookUp("diet cola"), 1500);
  assert.deepEqual(cola.items[0], {
    name: "Diet cola", portion: "20000 g", grams: 20000, calories: 80, protein_g: 0, carbs_g: 20, fat_g: 0,
  });
  assert.equal((await p("POST", "/api/meals", cola)).status, 201);

  // 30,000 kcal typed for olive oil: the calories are capped at 20,000, and the fat at 2,000 g.
  const oil = useUp(await lookUp("olive oil"), 30000);
  assert.deepEqual(oil.items[0], {
    name: "Olive oil", portion: "2262 g", grams: 2262, calories: 19996, protein_g: 0, carbs_g: 0, fat_g: 2000,
  });
  assert.equal((await p("POST", "/api/meals", oil)).status, 201);

  // Uncapped, as before, the same foods are refused: the caps are what the route accepts.
  const uncapped = [
    { ...cola.items[0], grams: 375000, calories: 1500, carbs_g: 375 },
    { ...oil.items[0], grams: 3393, calories: 29994, fat_g: 3393 },
  ];
  for (const item of uncapped) {
    const res = await p("POST", "/api/meals", { ...cola, items: [item] });
    assert.equal(res.status, 400, JSON.stringify(res.body));
  }
});

test("an admin's comparison records a failed model's tokens, whichever model failed", async () => {
  const ann = await person("Compare Ann");
  setAdmins(db, [ann.id]);

  // The other model is cut off: the estimate still comes back, with that model's failure beside it.
  queue(SONNET, answer(SONNET, text(ESTIMATE), { input: 3600, output: 800 }));
  queue(HAIKU, answer(HAIKU, text(ESTIMATE).slice(0, 80), { stop: "max_tokens", input: 3600, output: 4000 }));
  const first = await ann("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.estimate, ESTIMATE);
  assert.deepEqual(first.body.comparison.results[1], { model: HAIKU, ms: first.body.comparison.results[1].ms, error: CUT_OFF });
  const haikuAsked = sent.find((s) => s.body.model === HAIKU);
  assert.equal(haikuAsked.body.max_tokens, 4000, "a comparison model gets the estimate's limit");
  assert.equal(haikuAsked.body.fallbacks, undefined, "Haiku has no fallback");
  const kept = db
    .prepare("SELECT model, input_tokens, output_tokens, error FROM comparison_results WHERE comparison_id = ? ORDER BY rowid")
    .all(first.body.comparison.id)
    .map((r) => ({ ...r }));
  assert.deepEqual(kept, [
    { model: SONNET, input_tokens: 3600, output_tokens: 800, error: null },
    { model: HAIKU, input_tokens: 3600, output_tokens: 4000, error: CUT_OFF },
  ]);

  // The usual model's reply cannot be read: the request fails, and both calls are recorded.
  queue(SONNET, answer(SONNET, "Not JSON.", { input: 3600, output: 500 }));
  queue(HAIKU, answer(HAIKU, text(ESTIMATE), { input: 3600, output: 600 }));
  const second = await ann("POST", "/api/analyze", { note: "a burrito bowl" });
  assert.deepEqual([second.status, second.body.error], [502, UNREADABLE]);

  assert.deepEqual(calls(ann.id), [
    row(SONNET, 3600, 800), row(HAIKU, 3600, 4000, 1),
    row(SONNET, 3600, 500), row(HAIKU, 3600, 600, 1),
  ]);
  setAdmins(db, []);
});

test("with no COMPARE_MODELS an admin gets the usual model's one estimate, and no comparison", async (t) => {
  // No test starts index.js (it listens on every interface), so its default is read from the source.
  const index = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(index, /const compareModels = list\(env\.COMPARE_MODELS \|\| ""\)/, "unset is no other model");

  const own = openDb(":memory:");
  const claude = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: stubFetch });
  const app = createApp({ db: own, familyCode: "pancakes", analyze: makeAnalyzer({ client: claude }), compareAnalyzers: [] });
  const s = await listenOn(app);
  t.after(() => s.close());
  const post = (url, body, cookie = "") =>
    fetch(`http://127.0.0.1:${s.address().port}${url}`, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });
  const made = await post("/api/register", { name: "Only Admin", password: "longenough", familyCode: "pancakes", ...BOXES });
  setAdmins(own, [(await made.json()).user.id]);
  const cookie = made.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
  queue(SONNET, answer(SONNET, text(ESTIMATE)));
  const res = await post("/api/analyze", { note: "a burrito bowl" }, cookie);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { estimate: ESTIMATE });
  assert.deepEqual(sent.map((r) => r.body.model), [SONNET], "one call, to the usual model");
  assert.equal(own.prepare("SELECT COUNT(*) AS n FROM comparisons").get().n, 0);
});

// ---------- the weight of the food, given with a photo (issue #157) ----------
const { weightInGrams, weightMismatch } = new Function(
  `${HELPERS}${fromAppJs("const WEIGHT_UNITS = ", "\n}\n")}${fromAppJs("function weightMismatch(", "\n}\n")} return { weightInGrams, weightMismatch, WEIGHT_UNITS };`,
)();
const userText = (s) => s.body.messages[0].content.find((c) => c.type === "text").text;
const WEIGHT_TEXT = (g) =>
  `Weight: the person weighed the food on a scale, without the plate, and it came to ${g} g (for a drink, count a gram as a millilitre). Unless the person's description says it covers only part of the meal, that is everything in the photo. The foods' weights in your reply should add up to about ${g} g.\n\n`;

test("with no weight the request sent to the model is exactly what it was before the field existed", async () => {
  const p = await person("No weight");
  queue(SONNET, answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)));
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO, note: "extra butter" })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO, note: "extra butter", weight_g: null })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { note: "two eggs" })).status, 200);
  assert.deepEqual(sent[1].body, sent[0].body, "an explicit null is the same as none");
  assert.equal(userText(sent[0]), "Photo attached. The person's description:\n\nextra butter");
  assert.equal(userText(sent[2]), "Estimate the meal in this photo.");
  assert.equal(userText(sent[3]), "No photo. The person's description:\n\ntwo eggs");
  for (const s of sent) assert.ok(!/weight:/i.test(userText(s)) && !/Weight:/.test(s.body.system));
});

test("a weight goes to the model as its own labelled line, after the description, and the system prompt is unchanged", async () => {
  const p = await person("Weighs food");
  queue(SONNET, answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)));
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO, note: "extra butter" })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO, note: "extra butter", weight_g: 350.246 })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { image: PHOTO, weight_g: 20000 })).status, 200);
  assert.equal((await p("POST", "/api/analyze", { note: "two eggs", weight_g: 0.01 })).status, 200);
  assert.equal(userText(sent[1]), `${WEIGHT_TEXT(350.25)}Photo attached. The person's description:\n\nextra butter`, "rounded to two places, before the description");
  assert.equal(userText(sent[2]), `${WEIGHT_TEXT(20000)}Estimate the meal in this photo.`);
  assert.equal(userText(sent[3]), `${WEIGHT_TEXT(0.01)}No photo. The person's description:\n\ntwo eggs`);
  assert.equal(sent[1].body.system, sent[0].body.system, "the shared system prompt is not touched");
  assert.deepEqual({ ...sent[1].body, messages: null }, { ...sent[0].body, messages: null }, "nothing else in the request differs");
});

test("a weight that is not more than 0 and at most 20,000 g is refused before the call counts toward the cap", async () => {
  const p = await person("Bad weight");
  for (const bad of [0, -5, 20000.01, 1e9, 1e-7, 0.004, "350", "abc", true, [], {}]) {
    const res = await p("POST", "/api/analyze", { image: PHOTO, weight_g: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match(res.body.error, /weight of the food must be more than 0 and at most 20,000 grams/, JSON.stringify(bad));
  }
  assert.equal(sent.length, 0, "the model was never asked");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ?").get(p.id).n, 0, "no call was counted");
  assert.equal((await p("GET", "/api/usage")).body.estimates, 0);
});

test("an admin's comparison sends the weight to every model and keeps it", async () => {
  const ann = await person("Weighing Admin");
  setAdmins(db, [ann.id]);
  queue(SONNET, answer(SONNET, text(ESTIMATE)), answer(SONNET, text(ESTIMATE)));
  queue(HAIKU, answer(HAIKU, text(ESTIMATE)), answer(HAIKU, text(ESTIMATE)));
  const withWeight = await ann("POST", "/api/analyze", { image: PHOTO, note: "extra butter", weight_g: 453.59 });
  const without = await ann("POST", "/api/analyze", { image: PHOTO, note: "extra butter" });
  assert.deepEqual([withWeight.status, without.status], [200, 200]);
  const asked = (model) => sent.filter((s) => s.body.model === model).map(userText);
  for (const model of [SONNET, HAIKU]) {
    assert.deepEqual(asked(model).map((t) => t.includes(WEIGHT_TEXT(453.59))).sort(), [false, true], model);
  }
  const weights = (id) => db.prepare("SELECT weight_g FROM comparisons WHERE id = ?").get(id).weight_g;
  assert.equal(weights(withWeight.body.comparison.id), 453.59);
  assert.equal(weights(without.body.comparison.id), null);
  const exported = await ann("GET", "/api/export");
  assert.deepEqual(exported.body.comparisons.map((c) => c.weight_g), [453.59, null], "the person's own data export has it");
  setAdmins(db, []);
});

test("the weight field's unit becomes grams in one place, with the exact factors", () => {
  assert.equal(weightInGrams("", "g"), null);
  assert.equal(weightInGrams("   ", "oz"), null);
  assert.deepEqual(weightInGrams("350", "g"), { grams: 350 });
  assert.deepEqual(weightInGrams("350,5", "g"), { grams: 350.5 }, "a comma for the decimal point");
  assert.deepEqual(weightInGrams(" 12 ", "g"), { grams: 12 });
  assert.deepEqual(weightInGrams("12.5", "g"), { grams: 12.5 });
  assert.deepEqual(weightInGrams("12,5", "g"), { grams: 12.5 });
  assert.deepEqual(weightInGrams("1.", "g"), { grams: 1 });
  assert.deepEqual(weightInGrams(".5", "g"), { grams: 0.5 });
  for (const bad of ["abc", "1e3", "0x10", "-1", "+1", "1.2.3", "1,2,3", "1 000", "12g", ".", ",", "٣"]) {
    assert.match(weightInGrams(bad, "g").error, /plain number/, bad);
  }
  assert.match(weightInGrams("0.001", "g").error, /more than 0/, "rounds to 0.00, which the server refuses too");
  assert.deepEqual(weightInGrams("0.01", "g"), { grams: 0.01 });
  assert.deepEqual(weightInGrams("1", "oz"), { grams: 28.35 }, "28.349523125 g, to two places");
  assert.deepEqual(weightInGrams("12", "oz"), { grams: 340.19 });
  assert.deepEqual(weightInGrams("1", "lb"), { grams: 453.59 }, "453.59237 g, to two places");
  assert.deepEqual(weightInGrams("44.092", "lb"), { grams: 19999.79 });
  assert.deepEqual(weightInGrams("20000", "g"), { grams: 20000 });
  for (const [value, unit] of [["0", "g"], ["20001", "g"], ["705.5", "oz"], ["44.1", "lb"], ["1", "stone"]]) {
    assert.match(weightInGrams(value, unit).error, /more than 0 and at most 20,000 grams/, `${value} ${unit}`);
  }
});

test("a reply far from the weight given is shown beside it and never rescaled", () => {
  const items = (...g) => g.map((grams) => ({ grams }));
  assert.equal(weightMismatch(null, items(100)), "", "no weight, nothing to say");
  assert.equal(weightMismatch(350, items(170, 158, 22)), "", "exactly 350");
  assert.equal(weightMismatch(350, items(170, 158, 50)), "", "within a tenth");
  assert.equal(weightMismatch(350, items(null, null)), "", "foods with no weights say nothing");
  assert.equal(weightMismatch(350, items(1000, 158, null)), "", "one food with no weight: a sum over the rest would be wrong");
  assert.equal(weightMismatch(350, items(1000, 158, 0)), "");
  assert.match(weightMismatch(350, items(170, 158, 156)), /^You gave 350 g, and the foods below add up to 484 g\./);
  assert.match(weightMismatch(350, items(100)), /add up to 100 g\./);
});

test("the fake AI adds its foods up to the weight given, and is as before without one", async () => {
  const plain = await fakeAnalyzer({ note: "" });
  assert.deepEqual(plain.estimate.items.map((i) => i.grams), [170, 158, 156]);
  const weighed = await fakeAnalyzer({ note: "", weightG: 242 });
  assert.deepEqual(weighed.estimate.items.map((i) => i.grams), [85, 79, 78]);
  assert.match(weighed.estimate.notes, /Weight given: 242 g\./);
});

// ---------- the credit the food databases' licences ask for (issue #37) ----------
const creditParts = new Function(`${fromAppJs("function creditParts(source, barcode) {", "\n}\n")} return creditParts;`)();

test("an Open Food Facts product is credited with its licence named and links to the product and the licence", () => {
  const parts = creditParts("off", "00012345678905");
  assert.equal(
    parts.map((x) => (typeof x === "string" ? x : x.text)).join(""),
    "Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL).",
  );
  assert.deepEqual(parts.filter((x) => typeof x !== "string").map((x) => x.href), [
    "https://world.openfoodfacts.org/product/00012345678905",
    "https://opendatacommons.org/licenses/odbl/1-0/",
  ]);
});

test("a USDA product lists FoodData Central as its source, and other sources carry no credit", () => {
  const parts = creditParts("usda", "00012345678905");
  assert.match(parts.map((x) => (typeof x === "string" ? x : x.text)).join(""), /^Source: U\.S\. Department of Agriculture, Agricultural Research Service\. FoodData Central\.$/);
  assert.equal(parts.find((x) => typeof x !== "string").href, "https://fdc.nal.usda.gov/");
  for (const source of ["label", "edit", undefined]) assert.equal(creditParts(source, "00012345678905"), null);
});

test("a hostile barcode reaches the address as digits only", () => {
  for (const bad of ['1"><script>alert(1)</script>', "../../x?y=1#z", "javascript:alert(1)", "12 34\n56", null, undefined, {}]) {
    const href = creditParts("off", bad)[1].href;
    assert.match(href, /^https:\/\/world\.openfoodfacts\.org\/(product\/\d+)?$/, String(bad));
  }
});

test("an Anthropic spend limit is told apart from a bad photo and a busy moment, logged, and shown to the admin (#115)", async () => {
  const UNAVAILABLE = "The AI is unavailable right now. You can still enter the meal by hand.";
  // Both replies are as Anthropic's rate-limits page gives them (read 2026-12-01).
  const setByCustomer = (scope) => ({
    status: 400,
    body: { type: "error", error: { type: "invalid_request_error", message: `You have reached your specified ${scope}API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.` } },
  });
  const tierCap = {
    status: 429,
    body: { type: "error", error: { type: "rate_limit_error", message: "You have reached your API usage limits: your organization has crossed its monthly API usage threshold.", details: { error_code: "enforced_spend_limit_reached" } } },
  };
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    const p = await person("Over the limit");
    // A photo estimate, a food lookup and a label read all say the same thing, for both replies.
    queue(SONNET, setByCustomer(""), setByCustomer("workspace "), tierCap, tierCap, setByCustomer(""));
    const asks = [
      () => p("POST", "/api/analyze", { note: "a burrito bowl" }),
      () => p("POST", "/api/analyze", { note: "a burrito bowl" }),
      () => p("POST", "/api/analyze", { note: "a burrito bowl" }),
      () => p("POST", "/api/foods/lookup", { food: "peanut butter" }),
      () => p("POST", "/api/foods/label", { label: PHOTO }),
    ];
    for (const [i, ask] of asks.entries()) {
      const res = await ask();
      assert.deepEqual([res.status, res.body.error], [503, UNAVAILABLE], `call ${i}`);
    }
    assert.equal(errors.filter((e) => e.startsWith("AI spend limit reached:")).length, 5);
    // None of them used one of the person's daily estimates: the places are given back.
    assert.deepEqual(calls(p.id), []);
    assert.equal(unanswered(p.id), 5, "kept, marked, against the allowance for unanswered calls");
    // Anthropic's 402 billing_error is treated the same way (status and type are from the errors page).
    queue(SONNET, { status: 402, body: { type: "error", error: { type: "billing_error", message: "Billing problem" } } });
    const billing = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.deepEqual([billing.status, billing.body.error], [503, UNAVAILABLE]);
    assert.deepEqual(calls(p.id), []);
    // A 5xx is what it was, and gives its place back too (#125).
    queue(SONNET, apiFailure(500));
    assert.equal((await p("POST", "/api/analyze", { note: "a burrito bowl" })).status, 502);
    assert.deepEqual(calls(p.id), []);
    assert.equal(errors.filter((e) => e.includes("bad request")).length, 0, "not logged as a bad photo");

    // A 429 with another code, and any other 400, are still what they were.
    queue(
      SONNET,
      { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "Rate limited", details: { error_code: "ramp_limit_exceeded" } } } },
      { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "Could not process image" } } },
    );
    const busy = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.deepEqual([busy.status, busy.body.error], [429, "The AI is busy right now. Try again in a minute."]);
    const bad = await p("POST", "/api/analyze", { note: "a burrito bowl" });
    assert.equal(bad.status, 400);
    assert.notEqual(bad.body.error, UNAVAILABLE);

    // The admin's Today screen says so, until a call is answered; nobody else is told.
    const ann = await person("Limit Ann");
    setAdmins(db, [ann.id]);
    queue(SONNET, tierCap);
    queue(HAIKU, tierCap);
    assert.equal((await ann("POST", "/api/analyze", { note: "a burrito bowl" })).status, 503);
    const warned = (await ann("GET", `/api/days/${DAY}`)).body;
    assert.match(warned.ai_warning, /spend limit or a billing problem/);
    assert.equal("ai_warning" in (await p("GET", `/api/days/${DAY}`)).body, false);
    queue(SONNET, answer(SONNET, text(ESTIMATE)));
    queue(HAIKU, answer(HAIKU, text(ESTIMATE)));
    assert.equal((await ann("POST", "/api/analyze", { note: "a burrito bowl" })).status, 200);
    assert.equal((await ann("GET", `/api/days/${DAY}`)).body.ai_warning, null, "an answered call clears it");
    setAdmins(db, []);
  } finally {
    console.error = original;
  }
});

test("the SDK does not retry the tier cap's 429, though it retries every other 429 (#115)", async () => {
  const tierCap = () => ({
    status: 429,
    body: { type: "error", error: { type: "rate_limit_error", message: "capped", details: { error_code: "enforced_spend_limit_reached" } } },
  });
  const asked = async (fetchFn, expectFailure = true) => {
    const before = sent.length;
    const client = new Anthropic({ apiKey: "test-key", maxRetries: 2, fetch: fetchFn });
    const started = Date.now();
    const result = makeAnalyzer({ client })({ note: "a burrito bowl" });
    if (expectFailure) await assert.rejects(result, /unavailable/);
    else await result;
    return { requests: sent.length - before, ms: Date.now() - started };
  };
  // Without the wrapper: the SDK's default of two retries, three requests, about 1.5 s of waiting.
  queue(SONNET, tierCap(), tierCap(), tierCap());
  const plain = await asked(stubFetch);
  assert.equal(plain.requests, 3);
  assert.ok(plain.ms >= 900, `waited ${plain.ms} ms`);
  // With it, as the server builds its client: one request, no waiting.
  queue(SONNET, tierCap());
  const wrapped = await asked(noRetryAtSpendLimit(stubFetch));
  assert.equal(wrapped.requests, 1);
  assert.ok(wrapped.ms < 500, `waited ${wrapped.ms} ms`);
  // Another 429 is still retried.
  queue(SONNET, { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "slow down" } } }, answer(SONNET, text(ESTIMATE)));
  const busy = await asked(noRetryAtSpendLimit(stubFetch), false);
  assert.equal(busy.requests, 2);
});

test("a call that began before the limit was seen cannot clear its warning (#115)", async () => {
  const open = Promise.withResolvers();
  const slow = new Anthropic({
    apiKey: "test-key", maxRetries: 0,
    fetch: async (url, init) => { await open.promise; return stubFetch(url, init); },
  });
  const fast = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: stubFetch });
  const tierCap = {
    status: 429,
    body: { type: "error", error: { type: "rate_limit_error", message: "capped", details: { error_code: "enforced_spend_limit_reached" } } },
  };
  // A call goes out first, and waits.
  // (The stub hands replies out in the order calls reach it: the later call asks first.)
  queue(SONNET, tierCap, answer(SONNET, text(ESTIMATE)));
  const early = makeAnalyzer({ client: slow })({ note: "a burrito bowl" });
  await new Promise((r) => setTimeout(r, 20));
  // A later call is stopped by the limit.
  await assert.rejects(makeAnalyzer({ client: fast })({ note: "a burrito bowl" }), /unavailable/);
  assert.match(spendLimitWarning(), /last seen/);
  // The early call is answered after that: the warning stays.
  open.resolve();
  await early;
  assert.match(spendLimitWarning(), /last seen/);
  // One that began after it is answered: the warning goes.
  queue(SONNET, answer(SONNET, text(ESTIMATE)));
  await makeAnalyzer({ client: fast })({ note: "a burrito bowl" });
  assert.equal(spendLimitWarning(), null);
});

// ---------- a lookup is a list of foods (a combination is the foods apart) ----------

const ICE = { ...FOOD_ITEM, name: "Cherry ice cream", kcal_per_100g: 200, protein_per_100g: 3, carbs_per_100g: 25, fat_per_100g: 10, unit_plural: "scoops", unit_g: 66, share: 0.8 };
const SPREAD = { ...FOOD_ITEM, name: "Nutella", kcal_per_100g: 540, protein_per_100g: 6, carbs_per_100g: 58, fat_per_100g: 31, unit_plural: "tablespoons", unit_g: 37, share: 0.2 };

test("a combination comes back as its foods apart, each cut as one food is, with shares that add up to 1", async () => {
  const p = await person("Combo");
  queue(
    SONNET,
    answer(SONNET, text(lookupOf([ICE, SPREAD], { title: "Cherry ice cream with Nutella", notes: "Assumed 80% ice cream." }))),
    // Shares as the model may give them (4 and 1 do not add up to 1), and numbers past every limit.
    answer(SONNET, text(lookupOf(
      [{ ...ICE, share: 4, kcal_per_100g: 1200, protein_per_100g: 130, unit_g: 9000 }, { ...SPREAD, share: 1 }],
      { title: "T".repeat(300) },
    ))),
  );
  const res = await p("POST", "/api/foods/lookup", { food: "Cherry ice cream topped with Nutella" });
  assert.equal(res.status, 200);
  const f = res.body.food;
  assert.deepEqual(f.foods, [
    { name: "Cherry ice cream", kcal_per_100g: 200, protein_per_100g: 3, carbs_per_100g: 25, fat_per_100g: 10, unit_plural: "scoops", unit_g: 66, share: 0.8 },
    { name: "Nutella", kcal_per_100g: 540, protein_per_100g: 6, carbs_per_100g: 58, fat_per_100g: 31, unit_plural: "tablespoons", unit_g: 37, share: 0.2 },
  ]);
  // The fields a page from before the list reads are the blend at the starting shares.
  assert.deepEqual(
    [f.is_food, f.name, f.title, f.kcal_per_100g, f.protein_per_100g, f.carbs_per_100g, f.fat_per_100g, f.unit_plural, f.unit_g, f.notes],
    [true, "Cherry ice cream with Nutella", "Cherry ice cream with Nutella", 268, 3.6, 31.6, 14.2, "", 0, "Assumed 80% ice cream."],
  );

  // Other text: the same again would be answered from the saved lookup (issue #251).
  const cut = (await p("POST", "/api/foods/lookup", { food: "Nutella on cherry ice cream" })).body.food;
  assert.deepEqual(cut.foods.map((x) => [x.share, x.kcal_per_100g, x.protein_per_100g, x.unit_g]), [[0.8, 900, 100, 5000], [0.2, 540, 6, 37]]);
  assert.equal(cut.title.length, 120);
  assert.ok(cut.title.endsWith("…"));
  assert.equal(cut.name, cut.title);
});

test("one food is a list of one, and its old fields are the food itself", async () => {
  const p = await person("One");
  queue(SONNET, answer(SONNET, text(lookupOf([{ ...FOOD_ITEM, share: 0.3 }], { title: "Something else" }))));
  const f = (await p("POST", "/api/foods/lookup", { food: "peanut butter" })).body.food;
  assert.deepEqual(f.foods, [{ ...FOOD_ITEM, share: 1 }]);
  assert.deepEqual(
    [f.name, f.title, f.kcal_per_100g, f.protein_per_100g, f.carbs_per_100g, f.fat_per_100g, f.unit_plural, f.unit_g],
    ["Peanut butter", "Peanut butter", 588, 25, 20, 50, "tablespoons", 16],
  );
});

test("more than 4 foods are cut to 4 and the notes say so; a reply with no food is not a food", () => {
  const five = ["A", "B", "C", "D", "E"].map((name, i) => ({ ...FOOD_ITEM, name, share: i + 1 }));
  const f = fitLookup(lookupOf(five, { title: "Five", notes: "Split by weight." }));
  assert.deepEqual(f.foods.map((x) => x.name), ["A", "B", "C", "D"]);
  assert.ok(Math.abs(f.foods.reduce((sum, x) => sum + x.share, 0) - 1) < 1e-12, "the shares of the four that stay add up to 1");
  assert.match(f.notes, /^Only the first 4 of the 5 foods the AI listed are here\. Split by weight\.$/);

  const none = fitLookup(lookupOf([], { notes: "That is a rock." }));
  assert.deepEqual([none.is_food, none.foods, none.kcal_per_100g, none.notes], [false, [], 0, "That is a rock."]);
  // A nameless food still has a name, and a title is made of the names when the reply has none.
  const bare = fitLookup(lookupOf([{ ...ICE, name: " " }, SPREAD], { title: "" }));
  assert.deepEqual([bare.foods[0].name, bare.title], ["Unnamed food", "Unnamed food with Nutella"]);
});

test("shares that are missing, zero, negative or not finite never give NaN: the foods share equally", () => {
  const sums = (a) => Math.abs(a.reduce((x, y) => x + y, 0) - 1) < 1e-12;
  for (const shares of [[3, 1], [0.8, 0.2], [1], [0.2, 0.2, 0.2, 0.2], [5, 0, 0], [1e-300, 1e-300], [1e308, 1e308]]) {
    const out = normalizeShares(shares);
    assert.ok(out.every((x) => Number.isFinite(x) && x >= 0) && sums(out), JSON.stringify(shares));
  }
  assert.deepEqual(normalizeShares([3, 1]), [0.75, 0.25]);
  for (const shares of [[0, 0], [-1, -2], [NaN, NaN], [undefined, undefined], [Infinity, -Infinity], ["a", null], [0, 0, 0, 0]]) {
    assert.deepEqual(normalizeShares(shares), shares.map(() => 1 / shares.length), JSON.stringify(shares));
  }
  // One bad share does not spoil the others: it counts as 0.
  assert.deepEqual(normalizeShares([NaN, 1, -5, 3]), [0, 0.25, 0, 0.75]);
  const f = fitLookup(lookupOf([{ ...ICE, share: Infinity }, { ...SPREAD, share: 2 }]));
  assert.deepEqual(f.foods.map((x) => x.share), [0, 1]);
  assert.ok(Object.values(f).every((v) => typeof v !== "number" || Number.isFinite(v)));
});

test("FAKE_AI: 'with' gives two foods, 'three' three, anything else the one peanut butter", async () => {
  const names = async (text) => (await fakeFoodLookup({ food: text })).food.foods.map((x) => x.name);
  assert.equal((await names("peanut butter")).length, 1);
  assert.equal((await fakeFoodLookup({ food: "peanut butter" })).food.name, "peanut butter");
  assert.equal((await fakeFoodLookup({ food: "peanut butter" })).food.kcal_per_100g, 588);
  assert.equal((await names("Ice cream with fudge")).length, 2);
  assert.equal((await names("three things")).length, 3);
  assert.equal((await names("without it")).length, 1, "only the word with");
  assert.equal((await names("three with")).length, 3);
  for (const text of ["x with y", "three"]) {
    const { food } = await fakeFoodLookup({ food: text });
    assert.ok(Math.abs(food.foods.reduce((sum, x) => sum + x.share, 0) - 1) < 1e-12);
  }
});

// ---------- the arithmetic behind the screen ----------

const KCALS = [0, 0.4, 3, 52, 207, 539, 588, 884];
/** Random foods (calories per gram, macros per 100 g) and weights. */
function randomFoods(rnd, n) {
  return Array.from({ length: n }, () => ({
    perGram: KCALS[Math.floor(rnd() * KCALS.length)] / 100 * (rnd() < 0.2 ? 1 + rnd() : 1),
    protein: rnd() * 100, carbs: rnd() * 100, fat: rnd() * 100,
  }));
}
function seeded(seed) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}
/** What POST /api/meals needs of each saved item, and what the day's total must obey. */
function checkAnswer(a, kcalToUse, why) {
  const budget = Math.min(Number(kcalToUse), 20000);
  assert.ok(a.calories <= budget, `${why}: ${a.calories} kcal over ${budget}`);
  assert.equal(a.rows.reduce((x, r) => x + r.calories, 0), a.calories, why);
  for (const r of a.rows) {
    assert.ok(Number.isInteger(r.grams) && r.grams >= 0 && r.grams <= 20000, `${why}: grams ${r.grams}`);
    assert.ok(Number.isInteger(r.calories) && r.calories >= 0 && r.calories <= 20000, `${why}: calories ${r.calories}`);
    for (const m of [r.protein_g, r.carbs_g, r.fat_g]) assert.ok(Number.isFinite(m) && m >= 0 && m <= 2000, `${why}: macro ${m}`);
  }
}

test("split of calories across foods never goes over what is left, over many random inputs", () => {
  const rnd = seeded(7);
  let answered = 0;
  for (let i = 0; i < 20000; i++) {
    const n = 1 + Math.floor(rnd() * 4);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => (rnd() < 0.15 ? 0 : rnd() * 1000));
    const kcal = [0, 0.5, 1, 7.5, 100.5, 250, 612.7, 2000, 19999.5, 30000][Math.floor(rnd() * 10)] + (rnd() < 0.5 ? 0 : rnd() * 100);
    const free = useUpSplit(foods, weights, String(kcal));
    if (free) {
      answered++;
      checkAnswer(free, kcal, `free ${JSON.stringify({ foods, weights, kcal })}`);
    }
    // And with one food held at the grams typed, even more than fits.
    const pin = { index: Math.floor(rnd() * n), grams: [0, 1, 37.9, 120, 5000, 1e6][Math.floor(rnd() * 6)] };
    const pinned = useUpSplit(foods, weights, String(kcal), pin);
    checkAnswer(pinned, kcal, `pinned ${JSON.stringify({ foods, weights, kcal, pin })}`);
    assert.ok(pinned.rows[pin.index].grams <= Math.floor(pin.grams));
  }
  assert.ok(answered > 10000, "most of the random inputs had calories to count");
});

test("rounding each food's calories cannot push the total over what is left", () => {
  // Two foods at 100.5 kcal each round to 101 and 101: 202 of 201.
  const foods = [{ perGram: 1.005, protein: 0, carbs: 0, fat: 0 }, { perGram: 1.005, protein: 0, carbs: 0, fat: 0 }];
  const a = useUpSplit(foods, [1, 1], "201");
  assert.deepEqual(a.rows.map((r) => r.grams), [100, 100]);
  assert.ok(a.calories <= 201 && a.calories >= 200, String(a.calories));
  // Three at x.5 each, and a limit that is not a whole number.
  const three = [1, 2, 3].map(() => ({ perGram: 0.505, protein: 0, carbs: 0, fat: 0 }));
  const b = useUpSplit(three, [1, 1, 1], "150.5");
  assert.ok(b.calories <= 150, String(b.calories));
});

test("one food gives exactly what 'Use up the N left' always gave", () => {
  const rnd = seeded(11);
  for (let i = 0; i < 2000; i++) {
    const kcal = Math.floor(rnd() * 3000);
    const perGram = KCALS[1 + Math.floor(rnd() * 7)] / 100;
    const food = { perGram, protein: rnd() * 100, carbs: rnd() * 100, fat: rnd() * 100 };
    const a = useUpSplit([food], [1], String(kcal));
    // The sum as it was written before foods could be several.
    const grams = Math.min(Math.floor(Math.min(kcal, 20000) / perGram), 20000);
    const most = (n) => Math.min(Math.round((n * (grams / 100)) * 10) / 10, 2000);
    assert.deepEqual(
      [a.grams, a.calories, a.protein_g, a.carbs_g, a.fat_g],
      [grams, Math.round(grams * perGram), most(food.protein), most(food.carbs), most(food.fat)],
      JSON.stringify({ kcal, food }),
    );
    assert.deepEqual(a.rows, [{ grams: a.grams, calories: a.calories, protein_g: a.protein_g, carbs_g: a.carbs_g, fat_g: a.fat_g }]);
  }
  // No calories to count: no answer, as before.
  assert.equal(useUpSplit([{ perGram: 0, protein: 0, carbs: 0, fat: 0 }], [1], "500"), null);
  assert.equal(useUpSplit([{ perGram: NaN, protein: 0, carbs: 0, fat: 0 }], [1], "500"), null);
  assert.equal(useUpSplit([{ perGram: Infinity, protein: 0, carbs: 0, fat: 0 }], [1], "500"), null);
});

test("two foods at the slider's ends, tiny calories left, and foods that weigh nothing", () => {
  const ice = { perGram: 2, protein: 3, carbs: 25, fat: 10 };
  const spread = { perGram: 5.4, protein: 6, carbs: 58, fat: 31 };
  // All the way to one food: the other is 0 g, and the whole day's calories are the one's.
  const left = useUpSplit([ice, spread], [1000, 0], "500");
  assert.deepEqual(left.rows.map((r) => r.grams), [250, 0]);
  const right = useUpSplit([ice, spread], [0, 1000], "500");
  assert.deepEqual(right.rows.map((r) => r.grams), [0, 92]);
  assert.ok(right.calories <= 500);
  // The middle: the same grams of each.
  const mid = useUpSplit([ice, spread], [500, 500], "740");
  assert.deepEqual(mid.rows.map((r) => r.grams), [100, 100]);
  assert.equal(mid.grams, 200);
  // Less than one gram of anything fits: every row is 0 g and the add button stays off.
  for (const kcal of ["0", "0.4", "1", "1.9"]) {
    const tiny = useUpSplit([ice, spread], [800, 200], kcal);
    assert.equal(tiny.grams, 0, kcal);
    assert.ok(tiny.calories <= Number(kcal));
  }
  // A food with no calories (water) still gets its share of the weight; all no calories gives no answer.
  const water = { perGram: 0, protein: 0, carbs: 0, fat: 0 };
  const half = useUpSplit([ice, water], [500, 500], "200");
  assert.deepEqual(half.rows.map((r) => r.grams), [100, 100]);
  assert.equal(useUpSplit([water, water], [1, 1], "200"), null);
  // Weights that are all 0 are shared equally.
  assert.deepEqual(useUpSplit([ice, ice], [0, 0], "400").rows.map((r) => r.grams), [100, 100]);
  // More calories than a meal holds, and 20,000 g of a food that has almost none.
  const cola = { perGram: 0.004, protein: 0, carbs: 0.1, fat: 0 };
  const big = useUpSplit([cola, cola], [1, 1], "30000");
  checkAnswer(big, 30000, "cola");
  assert.deepEqual(big.rows.map((r) => r.grams), [20000, 20000]);
});

test("three foods: typing one food's grams holds it and refills the others in their proportions", () => {
  const foods = [{ perGram: 1, protein: 0, carbs: 0, fat: 0 }, { perGram: 2, protein: 0, carbs: 0, fat: 0 }, { perGram: 4, protein: 0, carbs: 0, fat: 0 }];
  const weights = [60, 30, 10];
  const free = useUpSplit(foods, weights, "1000");
  assert.deepEqual(free.rows.map((r) => r.grams), [375, 187, 62]);
  // 100 g of the first (100 kcal): 900 kcal remain for the other two, 3 : 1 by weight.
  const pinned = useUpSplit(foods, weights, "1000", { index: 0, grams: 100 });
  assert.equal(pinned.rows[0].grams, 100);
  assert.deepEqual(pinned.rows.slice(1).map((r) => r.grams), [Math.floor(900 * 30 / (30 * 2 + 10 * 4)), Math.floor(900 * 10 / (30 * 2 + 10 * 4))]);
  // The others are refilled in the proportions they had.
  assert.ok(Math.abs(pinned.exact[1] / pinned.exact[2] - 3) < 1e-9);
  // More than fits is cut to what fits, and the others are left with nothing.
  const capped = useUpSplit(foods, weights, "1000", { index: 0, grams: 5000 });
  assert.deepEqual(capped.rows.map((r) => r.grams), [1000, 0, 0]);
  const dear = useUpSplit(foods, weights, "1000", { index: 2, grams: 5000 });
  assert.deepEqual(dear.rows.map((r) => r.grams), [0, 0, 250]);
  // A typed 0 leaves the others to use the whole day.
  assert.equal(useUpSplit(foods, weights, "1000", { index: 0, grams: 0 }).calories, 1000);
});

// ---- several foods held at once (three or four foods on "Use up what's left") ----
const PIN_FOODS = [1, 2, 4].map((perGram) => ({ perGram, protein: 0, carbs: 0, fat: 0 })); // 1, 2 and 4 kcal a gram
const gramsOf = (a) => a.rows.map((r) => r.grams);

test("several pins: each food held holds exactly, and the rest share what is left", () => {
  const two = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [{ index: 0, grams: 100 }, { index: 1, grams: 150 }]);
  // 100 + 300 kcal held, 600 left for the 4 kcal food.
  assert.deepEqual(gramsOf(two), [100, 150, 150]);
  assert.equal(two.calories, 1000);
  // Four foods, two held, the other two share in their proportions (weights 30 : 10).
  const four = [...PIN_FOODS, { perGram: 8, protein: 0, carbs: 0, fat: 0 }];
  const a = useUpSplit(four, [60, 30, 10, 20], "1000", [{ index: 0, grams: 100 }, { index: 3, grams: 25 }]);
  assert.equal(a.rows[0].grams, 100);
  assert.equal(a.rows[3].grams, 25);
  assert.ok(a.exact[1] > 0 && a.exact[2] > 0);
  assert.ok(Math.abs(a.exact[1] / a.exact[2] - 3) < 1e-9);
  assert.ok(a.calories <= 1000 && a.calories >= 1000 - 12, String(a.calories));
});

test("typing a second food keeps the first one typed", () => {
  const first = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [{ index: 0, grams: 100, typing: true }]);
  assert.equal(first.rows[0].grams, 100);
  const second = useUpSplit(PIN_FOODS, first.exact, "1000", [{ index: 0, grams: 100 }, { index: 1, grams: 50, typing: true }]);
  assert.deepEqual(gramsOf(second).slice(0, 2), [100, 50]);
  assert.equal(second.rows[2].grams, Math.floor((1000 - 100 - 100) / 4)); // all that is left goes to the last
  // Released, the first food starts from the grams it shows and shares in what changes after.
  const released = useUpSplit(PIN_FOODS, second.exact, "1000", [{ index: 1, grams: 50 }]);
  assert.deepEqual(gramsOf(released), gramsOf(second));
  const more = useUpSplit(PIN_FOODS, second.exact, "1300", [{ index: 1, grams: 50 }]);
  assert.equal(more.rows[1].grams, 50);
  assert.ok(more.rows[0].grams > 100 && more.rows[2].grams > second.rows[2].grams);
  assert.ok(more.calories <= 1300 && more.calories >= 1290);
});

test("keeping a food at the grams it shows changes nothing, and a lone pin works as before", () => {
  const free = useUpSplit(PIN_FOODS, [60, 30, 10], "1000");
  for (let k = 0; k < 3; k++) {
    const kept = useUpSplit(PIN_FOODS, free.exact, "1000", [{ index: k, grams: free.rows[k].grams }]);
    // Held at the whole grams shown, the others may differ by the part of a gram that was cut off.
    assert.equal(kept.rows[k].grams, free.rows[k].grams);
    kept.rows.forEach((r, j) => assert.ok(Math.abs(r.grams - free.rows[j].grams) <= 1, `pin ${k}, food ${j}`));
  }
  // An object (as before) and a one-item list are the same pin.
  const one = { index: 0, grams: 100 };
  assert.deepEqual(useUpSplit(PIN_FOODS, [60, 30, 10], "1000", one), useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [one]));
});

test("the food being typed is cut to what fits beside the other pins; the others are not touched", () => {
  // 500 kcal held by the first food; the second may take 250 g (500 kcal) and no more.
  const a = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [{ index: 0, grams: 500 }, { index: 1, grams: 9999, typing: true }]);
  assert.deepEqual(gramsOf(a), [500, 250, 0]);
  assert.equal(a.calories, 1000);
  // The same two pins with neither being typed are scaled together instead.
  const b = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [{ index: 0, grams: 500 }, { index: 1, grams: 9999 }]);
  assert.ok(b.calories <= 1000);
  // Pins that already use the whole budget leave nothing for the one typed.
  const c = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", [{ index: 0, grams: 1000 }, { index: 2, grams: 40, typing: true }]);
  assert.deepEqual(gramsOf(c), [1000, 0, 0]);
});

test("lowering the calories under the pins scales the pins down together, rounded down", () => {
  const pins = [{ index: 0, grams: 600 }, { index: 1, grams: 300 }]; // 1200 kcal held
  const a = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", pins);
  assert.deepEqual(gramsOf(a), [500, 250, 0]); // times 1000/1200
  assert.equal(a.calories, 1000);
  // A pin alone over the budget is cut to what fits, before the others are scaled.
  const b = useUpSplit(PIN_FOODS, [60, 30, 10], "100", [{ index: 2, grams: 100 }, { index: 0, grams: 10 }]);
  assert.ok(b.calories <= 100);
  assert.ok(b.rows[2].grams <= 25);
  // The pinned grams the screen keeps are the scaled ones: asking again with them changes nothing.
  const again = useUpSplit(PIN_FOODS, a.exact, "1000", [{ index: 0, grams: a.rows[0].grams }, { index: 1, grams: a.rows[1].grams }]);
  assert.deepEqual(gramsOf(again), gramsOf(a));
});

test("everything held: nothing is refilled, and the calories still unused are told", () => {
  const all = [{ index: 0, grams: 100 }, { index: 1, grams: 100 }, { index: 2, grams: 100 }];
  const a = useUpSplit(PIN_FOODS, [60, 30, 10], "1000", all);
  assert.deepEqual(gramsOf(a), [100, 100, 100]);
  assert.equal(a.calories, 700);
  assert.equal(a.unused, 300);
  assert.equal(a.showUnused, true);
  // Under 1 kcal is not worth saying.
  const b = useUpSplit(PIN_FOODS, [60, 30, 10], "700.5", all);
  assert.equal(b.unused, 0);
  assert.equal(b.showUnused, false);
  // One kcal is.
  assert.equal(useUpSplit(PIN_FOODS, [1, 1, 1], "701", all).showUnused, true);
  // Foods left to refill that have no calories are not refilled either.
  const water = { perGram: 0, protein: 0, carbs: 0, fat: 0 };
  const w = useUpSplit([PIN_FOODS[0], water], [1, 40], "500", [{ index: 0, grams: 100 }]);
  assert.deepEqual(gramsOf(w), [100, 40]);
  assert.equal(w.unused, 400);
  assert.equal(w.showUnused, true);
});

test("a leftover of rounding is not told when foods are being refilled", () => {
  const rnd = seeded(5);
  let seen = 0;
  for (let i = 0; i < 20000; i++) {
    const n = 2 + Math.floor(rnd() * 3);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => 1 + rnd() * 1000);
    const kcal = String(Math.floor(rnd() * 4000) + rnd());
    const pins = foods.flatMap((_, k) => (rnd() < 0.3 ? [{ index: k, grams: Math.floor(rnd() * 300) }] : []));
    const a = useUpSplit(foods, weights, kcal, pins);
    if (!a || a.grams === 0) continue;
    const refilled = foods.filter((f, k) => f.perGram > 0 && !pins.some((p) => p.index === k));
    // Only where the pins fit as given and no food hit the 20,000 g ceiling.
    const held = pins.reduce((s, p) => s + p.grams * foods[p.index].perGram, 0);
    if (!refilled.length || held > Number(kcal) || a.rows.some((r) => r.grams >= 20000)) continue;
    seen++;
    assert.equal(a.showUnused, false, JSON.stringify({ foods, weights, kcal, pins, unused: a.unused }));
  }
  assert.ok(seen > 5000, String(seen));
});

test("a food with no calories keeps its grams when others are pinned, and costs nothing", () => {
  const water = { perGram: 0, protein: 0, carbs: 0, fat: 0 };
  const foods = [water, PIN_FOODS[1], { perGram: 5, protein: 0, carbs: 0, fat: 0 }];
  // The grams on screen are the weights once the screen has settled.
  const a = useUpSplit(foods, [300, 100, 100], "600", [{ index: 1, grams: 100 }]);
  assert.deepEqual(gramsOf(a), [300, 100, 80]); // 400 kcal left for the 5 kcal food
  const b = useUpSplit(foods, [300, 100, 100], "1000", [{ index: 1, grams: 100 }, { index: 2, grams: 100 }]);
  assert.equal(b.rows[0].grams, 300);
  assert.equal(b.calories, 700);
  // Pinned, it holds too, and a pin of it is not cut to what the calories allow.
  const c = useUpSplit(foods, [300, 100, 100], "1000", [{ index: 0, grams: 5000 }]);
  assert.equal(c.rows[0].grams, 5000);
  assert.equal(c.rows[0].calories, 0);
  assert.ok(c.calories <= 1000 && c.rows[1].grams > 0);
  // A food left to refill whose weight is 0 still gets its share when the others are held.
  const d = useUpSplit(PIN_FOODS, [60, 0, 0], "1000", [{ index: 0, grams: 100 }]);
  assert.ok(d.calories <= 1000 && d.calories >= 990);
  assert.ok(d.rows[1].grams > 0 && d.rows[2].grams > 0);
});

// ---- the page's pin handling (useUpType, useUpLeave, useUpKeep, useUpAnswer), cut out of public/app.js ----
const pinState = new Function(
  `${HELPERS}${fromAppJs("function useUpSplit(", "\n}\n")}${fromAppJs("function useUpTyped(", "// end of the pins")}
return { useUpTyped, useUpAnswer, useUpType, useUpLeave, useUpKeep, useUpSlide, useUpSliderAt };`,
)();
/** Three foods at 1, 2 and 4 kcal a gram, nothing pinned, as a fresh lookup. */
function freshFound() {
  return { foods: [100, 200, 400].map((kcal) => ({ kcal, protein: 0, carbs: 0, fat: 0 })), weights: [60, 30, 10], pins: {}, typing: -1 };
}

test("a typed weight over what fits is what Keep and Add act on while the field is still focused", () => {
  const { useUpAnswer, useUpType, useUpKeep } = pinState;
  const found = freshFound();
  pinState.useUpType(found, "1000", 0, "100");
  useUpType(found, "1000", 1, "5000"); // cursor stays in this field: no leave, no blur
  const screen = useUpAnswer(found, "1000");
  assert.deepEqual(gramsOf(screen).slice(0, 2), [100, 450]); // 100 + 900 kcal; the second is cut to fit
  useUpKeep(found, "1000", 2); // a tap on another row's Keep
  const after = useUpAnswer(found, "1000");
  assert.deepEqual(gramsOf(after), gramsOf(screen)); // nothing moved, so what Add saves is what was shown
  assert.deepEqual(found.pins, { 0: 100, 1: 450, 2: 0 });
  assert.equal(found.typing, -1);
});

test("leaving a field stores what fits beside the other pins", () => {
  const found = freshFound();
  pinState.useUpType(found, "1000", 0, "100");
  pinState.useUpType(found, "1000", 1, "5000");
  assert.equal(found.pins[1], 5000); // while typing, the pin is what was typed
  pinState.useUpLeave(found, "1000");
  assert.deepEqual(found.pins, { 0: 100, 1: 450 });
  assert.equal(found.typing, -1);
  // The first food is still exactly what was typed.
  assert.equal(pinState.useUpAnswer(found, "1000").rows[0].grams, 100);
});

test("changing the calories never changes a pin, and the pins come back when they fit again", () => {
  const found = freshFound();
  pinState.useUpType(found, "2000", 0, "100");
  pinState.useUpLeave(found, "2000");
  pinState.useUpType(found, "2000", 1, "50");
  pinState.useUpLeave(found, "2000");
  const pins = { ...found.pins };
  const straight = pinState.useUpAnswer(found, "2500");
  const typed = [];
  for (const kcal of ["2", "25", "250", "2500"]) {
    const a = pinState.useUpAnswer(found, kcal); // the page redraws at every key
    assert.ok(a.calories <= Number(kcal), `${kcal}: ${a.calories}`);
    typed.push(a);
    assert.deepEqual(found.pins, pins, `after ${kcal}`);
  }
  assert.deepEqual(typed[3], straight);
  assert.deepEqual(gramsOf(straight).slice(0, 2), [100, 50]);
  // Lowered, the pins are scaled down together (200 kcal held, 100 to use: half).
  assert.deepEqual(gramsOf(pinState.useUpAnswer(found, "100")).slice(0, 2), [50, 25]);
});

test("an empty field lets the food go; a typed 0 keeps it at 0 g; what is not a number of 0 or more is empty", () => {
  const { useUpTyped, useUpType, useUpAnswer, useUpKeep } = pinState;
  for (const t of ["", "  ", "-5", "abc", "1e999", "NaN"]) assert.equal(useUpTyped(t), null, JSON.stringify(t));
  assert.equal(useUpTyped("0"), 0);
  assert.equal(useUpTyped("12.5"), 12.5);
  const found = freshFound();
  useUpType(found, "1000", 1, "50");
  assert.deepEqual(found.pins, { 1: 50 });
  useUpType(found, "1000", 1, "");
  assert.deepEqual(found.pins, {}); // back in the pool
  assert.equal(found.typing, 1); // the empty field is left alone until the person leaves it
  pinState.useUpLeave(found, "1000");
  assert.equal(found.typing, -1);
  assert.deepEqual(found.pins, {});
  // Let go, it stays at the grams it showed and shares in what changes from here on.
  const freed = useUpAnswer(found, "1000");
  assert.equal(freed.rows[1].grams, 50);
  assert.ok(freed.calories >= 990 && freed.calories <= 1000);
  useUpType(found, "1000", 1, "0");
  assert.deepEqual(found.pins, { 1: 0 });
  assert.equal(useUpAnswer(found, "1000").rows[1].grams, 0);
  useUpType(found, "1000", 1, "-5");
  assert.deepEqual(found.pins, {});
  // Keep toggles: kept at the grams shown, then let go.
  const shown = useUpAnswer(found, "1000").rows[2].grams;
  useUpKeep(found, "1000", 2);
  assert.deepEqual(found.pins, { 2: shown });
  useUpKeep(found, "1000", 2);
  assert.deepEqual(found.pins, {});
});

test("random sets of pins never go over the calories, over many random inputs", () => {
  const rnd = seeded(23);
  for (let i = 0; i < 25000; i++) {
    const n = 3 + Math.floor(rnd() * 2);
    const foods = randomFoods(rnd, n);
    const weights = foods.map(() => (rnd() < 0.2 ? 0 : rnd() * 1000));
    const kcal = [0, 0.5, 1, 7.5, 100.5, 250, 612.7, 2000, 19999.5, 30000][Math.floor(rnd() * 10)] + (rnd() < 0.5 ? 0 : rnd() * 100);
    const typed = rnd() < 0.6 ? Math.floor(rnd() * n) : -1;
    const pins = foods.flatMap((_, k) =>
      rnd() < 0.5 || k === typed
        ? [{ index: k, grams: [0, 1, 37.9, 120, 5000, 1e6, rnd() * 800][Math.floor(rnd() * 7)], typing: k === typed }]
        : [],
    );
    const a = useUpSplit(foods, weights, String(kcal), pins);
    const why = JSON.stringify({ foods, weights, kcal, pins });
    if (!a) {
      assert.equal(pins.length, 0, why); // only a free split with no calories to count has no answer
      continue;
    }
    checkAnswer(a, kcal, why);
    for (const v of [a.unused, ...a.exact]) assert.ok(Number.isFinite(v) && v >= 0, `${why}: ${v}`);
    for (const p of pins) assert.ok(a.rows[p.index].grams <= Math.floor(p.grams), why);
  }
});

// ---- two foods: the same pins as three and four, plus a slider that moves both (useUpSlide, useUpSliderAt) ----
const twoFound = (foods, weights = [60, 40]) => ({
  foods: foods.map((kcal) => ({ kcal, protein: 10, carbs: 20, fat: 5 })), weights, pins: {}, typing: -1,
});

test("two foods: typing, Keep and clearing work as they do for three", () => {
  const { useUpAnswer, useUpType, useUpLeave, useUpKeep } = pinState;
  const found = twoFound([200, 540], [1, 1]);
  assert.deepEqual(gramsOf(useUpAnswer(found, "740")), [100, 100]);
  useUpType(found, "740", 1, "50"); // the second held; the first refills
  assert.deepEqual(found.pins, { 1: 50 });
  assert.deepEqual(gramsOf(useUpAnswer(found, "740")), [235, 50]); // 740 - 270 = 470 kcal at 2 a gram
  useUpType(found, "740", 1, "5000"); // more than fits, still focused: cut to what fits
  assert.deepEqual(gramsOf(useUpAnswer(found, "740")), [0, 137]);
  useUpLeave(found, "740");
  assert.equal(found.pins[1], 137);
  useUpKeep(found, "740", 1); // let it go
  assert.deepEqual(found.pins, {});
  useUpType(found, "740", 0, "10");
  useUpLeave(found, "740");
  useUpType(found, "740", 1, "10");
  useUpLeave(found, "740"); // both held, far below the calories: the unused line shows
  const both = useUpAnswer(found, "740");
  assert.deepEqual(gramsOf(both), [10, 10]);
  assert.equal(both.showUnused, true);
  assert.equal(both.unused, 740 - 20 - 54);
  useUpKeep(found, "740", 1);
  useUpKeep(found, "740", 0);
  assert.deepEqual(found.pins, {});
  useUpType(found, "740", 0, "");
  assert.deepEqual(found.pins, {});
});

test("two foods: a slider drag releases every pin and gives the grams the slider always gave", () => {
  const { useUpAnswer, useUpType, useUpLeave, useUpKeep, useUpSlide } = pinState;
  const kcals = [200, 540];
  const foods = kcals.map((kcal) => ({ perGram: kcal / 100, protein: 10, carbs: 20, fat: 5 }));
  const found = twoFound(kcals, [1, 1]);
  useUpType(found, "740", 0, "30");
  useUpLeave(found, "740");
  useUpKeep(found, "740", 1);
  assert.equal(Object.keys(found.pins).length, 2);
  useUpType(found, "740", 0, "20"); // and the cursor is in a field when the slider moves
  for (const v of [0, 1, 250, 500, 999, 1000]) {
    useUpSlide(found, v);
    assert.deepEqual(found.pins, {}, `at ${v}`);
    assert.equal(found.typing, -1);
    // The same position gives the same grams as the page gave before the pins existed for two foods.
    assert.deepEqual(useUpAnswer(found, "740"), useUpSplit(foods, [1000 - v, v], "740"), `at ${v}`);
  }
  useUpSlide(found, 1000); // one food at 0 g: left out of the saved meal
  assert.equal(useUpAnswer(found, "740").rows[0].grams, 0);
  useUpSlide(found, 0);
  assert.equal(useUpAnswer(found, "740").rows[1].grams, 0);
  // Not a number the slider could give is held to its range.
  useUpSlide(found, 5000);
  assert.deepEqual(found.weights, [0, 1000]);
  useUpSlide(found, "abc");
  assert.deepEqual(found.weights, [500, 500]);
});

test("two foods: type one food, drag, type again", () => {
  const { useUpAnswer, useUpType, useUpLeave, useUpSlide, useUpSliderAt } = pinState;
  const found = twoFound([200, 540], [1, 1]);
  useUpType(found, "740", 0, "150");
  useUpLeave(found, "740");
  assert.deepEqual(gramsOf(useUpAnswer(found, "740")), [150, 81]); // 300 kcal held, 440 left at 5.4 a gram
  useUpSlide(found, 800);
  assert.deepEqual(gramsOf(useUpAnswer(found, "740")), gramsOf(useUpSplit([{ perGram: 2 }, { perGram: 5.4 }], [200, 800], "740")));
  const dragged = gramsOf(useUpAnswer(found, "740"));
  useUpType(found, "740", 1, "40"); // typing starts from the grams the slider gave
  const typed = useUpAnswer(found, "740");
  assert.equal(typed.rows[1].grams, 40);
  assert.ok(typed.calories <= 740);
  assert.notDeepEqual(gramsOf(typed), dragged);
  // The thumb follows what the fields show, whatever moved them.
  const at = useUpSliderAt(found, "740", 123);
  const g = gramsOf(typed);
  assert.equal(at, Math.round((1000 * g[1]) / (g[0] + g[1])));
});

test("two foods: the slider value after any change matches the shown grams; both at 0 g leaves it where it was", () => {
  const { useUpAnswer, useUpType, useUpSliderAt } = pinState;
  const found = twoFound([200, 540], [1, 1]);
  assert.equal(useUpSliderAt(found, "740", 77), 500); // 100 g and 100 g
  useUpType(found, "740", 0, "300"); // 600 kcal held, 140 left: 25 g of the second
  const g = gramsOf(useUpAnswer(found, "740"));
  assert.deepEqual(g, [300, 25]);
  assert.equal(useUpSliderAt(found, "740", 77), Math.round((1000 * 25) / 325));
  // Under a gram's worth of calories: both 0 g, the thumb stays.
  assert.deepEqual(gramsOf(useUpAnswer(found, "1")), [0, 0]);
  assert.equal(useUpSliderAt(found, "1", 321), 321);
  // No calories to count at all: no answer, the thumb stays.
  assert.equal(useUpSliderAt(twoFound([0, 0]), "500", 654), 654);
  // A zero-calorie food as one of the two: it keeps its weight as grams once the other is held.
  const water = twoFound([0, 540], [200, 100]);
  assert.deepEqual(gramsOf(useUpAnswer(water, "540")), [200, 100]); // 200 g of water costs nothing
  useUpType(water, "540", 1, "50");
  assert.deepEqual(gramsOf(useUpAnswer(water, "540")), [200, 50]);
  assert.equal(useUpSliderAt(water, "540", 0), 200);
});

test("two foods: the slider reads back what it was set to, to within the whole grams the screen shows", () => {
  const { useUpAnswer, useUpSlide, useUpSliderAt } = pinState;
  const pairs = [[200, 540], [588, 207], [52, 884], [3, 539], [100, 100]];
  for (const kcal of ["100", "740", "2000", "19999", "30000"]) {
    for (const pair of pairs) {
      const found = twoFound(pair);
      for (let v = 0; v <= 1000; v++) {
        useUpSlide(found, v);
        const a = useUpAnswer(found, kcal);
        const back = useUpSliderAt(found, kcal, -1);
        if (!a || a.grams === 0) { assert.equal(back, -1); continue; }
        // A food cut at the 20,000 g cap no longer has the share asked for (the other food gets
        // what the cap leaves), so the thumb reads what is shown, not what was set.
        if (a.rows.some((r) => r.grams === 20000)) { assert.ok(back >= 0 && back <= 1000); continue; }
        // The screen shows whole grams, rounded down (so the day never goes over), and the thumb
        // is set from those: a food's grams are off by under 1 g, which moves the share by up to
        // about 1000 / (total grams) steps. At the budgets here with thousands of grams that is one
        // step; for a few grams it is more, and the test allows exactly that and no more.
        const tolerance = 1 + Math.ceil(1000 / a.grams);
        assert.ok(Number.isInteger(back) && Math.abs(back - v) <= tolerance, `${kcal} ${pair} v=${v} back=${back} tol=${tolerance}`);
        if (a.grams >= 2000) assert.ok(Math.abs(back - v) <= 1, `${kcal} ${pair} v=${v} back=${back}`);
      }
    }
  }
});

test("two foods: a fuzz of typing, leaving, Keep, clearing, the budget and the slider never breaks the answer", () => {
  const { useUpAnswer, useUpType, useUpLeave, useUpKeep, useUpSlide, useUpSliderAt } = pinState;
  const rnd = seeded(41);
  const kcals = [0, 0.4, 3, 52, 207, 540, 588, 884, 3000];
  const budgets = ["0", "0.5", "1", "7.5", "100", "250.5", "740", "2000", "19999.5", "30000", "", "abc"];
  const texts = ["0", "1", "37.9", "120", "500", "5000", "1e6", "", "-5", "abc", "  "];
  let steps = 0;
  let thumb = 500;
  for (let run = 0; run < 20000; run++) {
    const found = twoFound([kcals[Math.floor(rnd() * 9)], kcals[Math.floor(rnd() * 9)]], [rnd() * 100, rnd() < 0.2 ? 0 : rnd() * 100]);
    let budget = budgets[Math.floor(rnd() * 10)];
    for (let s = 0; s < 10; s++) {
      const op = Math.floor(rnd() * 7);
      const i = Math.floor(rnd() * 2);
      if (op === 0 || op === 1) useUpType(found, budget, i, texts[Math.floor(rnd() * texts.length)]);
      else if (op === 2) useUpLeave(found, budget);
      else if (op === 3) useUpKeep(found, budget, i);
      else if (op === 4) useUpType(found, budget, i, "");
      else if (op === 5) budget = budgets[Math.floor(rnd() * budgets.length)];
      else useUpSlide(found, Math.floor(rnd() * 1001));
      const why = JSON.stringify({ found, budget, op });
      const a = useUpAnswer(found, budget);
      if (a) {
        checkAnswer(a, Math.floor(Number(budget)) || 0, why);
        assert.ok(a.calories <= Math.floor(Math.min(Number(budget) || 0, 20000)), why);
        for (const v of [a.unused, a.protein_g, a.carbs_g, a.fat_g, ...a.exact]) assert.ok(Number.isFinite(v) && v >= 0, `${why}: ${v}`);
        assert.deepEqual(useUpAnswer(found, budget), a, why); // asking again changes nothing
      }
      thumb = useUpSliderAt(found, budget, thumb);
      assert.ok(Number.isFinite(thumb) && thumb >= 0 && thumb <= 1000, `${why}: thumb ${thumb}`);
      steps++;
    }
  }
  assert.equal(steps, 200000); // 20,000 sequences of 10 steps
});
