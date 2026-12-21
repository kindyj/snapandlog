// The saved food lookups of "Use up what's left" (issue #251): the key that matches typed text to a
// saved lookup, and the routes, through the real HTTP API with the AI stubbed. The stub counts what
// it is asked, so "no AI call" is checked twice: nothing reached the stub, and nothing was written
// to ai_calls.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fitLookup } from "../server/analyze.js";
import { HEALTH_CONSENT, LIMITS, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { FILLER_WORDS, JOINING_WORDS, LOOKUP_SHAPE, lookupKey } from "../server/lookups.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// ---------- the key ----------
//
// The rule is Josh's (2026-12-06, on #251): the text is cut into foods at "and", "with" and , ; & +;
// the words of each food keep their order, less "a" and "the"; the foods are sorted.

const same = (...texts) => {
  for (const t of texts) assert.equal(lookupKey(t), lookupKey(texts[0]), `${JSON.stringify(t)} and ${JSON.stringify(texts[0])}`);
};
const differ = (a, b) => assert.notEqual(lookupKey(a), lookupKey(b), `${JSON.stringify(a)} and ${JSON.stringify(b)}`);

test("the key: the foods in any order, case and spacing do not matter; the order of the words in a food does", () => {
  assert.equal(lookupKey("Cherry ice cream with Nutella"), "cherry ice cream + nutella");
  same("Cherry ice cream with Nutella", "cherry ICE cream   and nutella", "Nutella, cherry ice cream", "nutella + cherry ice-cream");
  same("Celery and ranch", "ranch with celery", "ranch, celery", "RANCH & Celery", "  ranch \t +  celery\n", "celery; ranch");
  // Words in another order are another food (the review of #265 found these served one answer).
  for (const [a, b] of [
    ["chocolate milk", "milk chocolate"],
    ["egg white", "white egg"],
    ["cane sugar", "sugar cane"],
    ["rice milk", "milk rice"],
  ]) differ(a, b);
  // So two words with no joining word between them are one food, not two.
  differ("celery ranch", "celery and ranch");
  differ("ranch celery", "celery ranch");
});

test("the key: the foods are cut at and, with, n and , ; & + only, whole words only", () => {
  assert.deepEqual([...JOINING_WORDS].sort(), ["and", "n", "with"]);
  same("Celery and ranch", "celery with ranch", "celery & ranch", "celery+ranch", "celery, ranch", "celery; ranch", "celery, and ranch", "celery n ranch");
  // One food and two foods differ.
  differ("cheese and crackers", "cheese crackers");
  differ("chicken with skin", "chicken skin");
  differ("baked potato with skin", "baked potato skin");
  differ("coffee with milk", "coffee milk");
  // "or" is a word like any other (Josh, 2026-12-06).
  differ("ham or turkey sandwich", "ham and turkey sandwich");
  differ("ranch or celery", "ranch celery");
  assert.equal(lookupKey("ham or turkey sandwich"), "ham or turkey sandwich");
  // A joining word inside a longer word is not one: "sandwich", "orange", "within", "nachos" are whole.
  assert.equal(lookupKey("ham sandwich with orange juice"), "ham sandwich + orange juice");
  assert.equal(lookupKey("Andouille within nachos"), "andouille within nachos");
  differ("orange juice", "juice");
  differ("ham sandwich", "ham");
  assert.equal(lookupKey("brandy"), "brandy");
  // The amounts stay with their food.
  differ("100 g chicken and 200 g rice", "200 g chicken and 100 g rice");
  differ("2 eggs and 3 toast", "3 eggs and 2 toast");
  differ("2% milk and 1% cottage cheese", "1% milk and 2% cottage cheese");
  same("100 g chicken and 200 g rice", "200 g rice with 100 g chicken");
});

test("the key: n joins foods, so mac n cheese is mac and cheese; a and the are left out inside a food", () => {
  same("mac and cheese", "mac n cheese", "Mac 'n' Cheese", "mac ’n’ cheese", "mac & cheese", "cheese with mac");
  same("fish n chips", "fish and chips", "chips, fish");
  same("a bowl of rice", "bowl of rice", "the bowl of the rice", "A Bowl Of Rice");
  assert.equal(lookupKey("a bowl of the rice"), "bowl of rice");
  assert.deepEqual([...FILLER_WORDS].sort(), ["a", "the"]);
  // "of" and "plus" are words like any other (Josh, 2026-12-06), as are "on", "in" and "no".
  for (const word of ["of", "plus", "on", "in", "no"]) differ(`bowl ${word} rice`, "bowl rice");
  // Only the whole word: "banana" and "theatre popcorn" keep their letters.
  assert.equal(lookupKey("a banana"), "banana");
  assert.equal(lookupKey("the theatre popcorn"), "theatre popcorn");
});

test("the key: punctuation only separates words, but a point, comma or slash in a number stays, and symbols are words", () => {
  same("peanut butter", "peanut-butter", "peanut_butter", "Peanut butter!", "(peanut) butter.", "peanut/butter");
  same("low-fat milk", "low fat milk");
  // Apostrophes join a word together.
  same("Ben & Jerry's", "ben and jerrys", "Ben & Jerry’s", "ben & jerryʼs", "Ben & Jerry`s");
  // What shows nothing (a soft hyphen, a zero-width space) does not cut a word.
  same("peanut butter", "pea\u00ADnut butter", "pea\u200Bnut butter");
  differ("1.5 oz cheese", "15 oz cheese");
  differ("1.5 oz cheese", "1 5 oz cheese");
  differ("1/2 cup rice", "12 cup rice");
  differ("1/2 cup rice", "1.2 cup rice");
  differ("1,5 oz cheese", "1.5 oz cheese");
  differ(".5 cup rice", "5 cup rice"); // a point before the first digit stays
  differ("½ cup rice", "cup rice");
  differ("1½ cup rice", "1 cup rice");
  assert.equal(lookupKey("1.5 oz cheese"), "1.5 oz cheese");
  assert.equal(lookupKey(".5 cup, rice."), ".5 cup + rice");
  same("2% milk", "2 % milk", "2%milk");
  differ("2% milk", "2 milk");
  differ("#2 combo", "2 combo");
  differ("$1 burger", "1 burger");
  differ("2×3 eggs", "2-3 eggs");
});

test("the key: an emoji is a word of its own, never dropped", () => {
  differ("🍎 juice", "🍊 juice");
  differ("🍫 milk", "milk");
  differ("🍫 milk", "🥥 milk");
  same("🍎 juice", "🍎juice", "🍎  JUICE");
  assert.equal(lookupKey("🍎"), "🍎");
  differ("👍🏽 toast", "👍 toast"); // a skin tone stays with its emoji
  same("☕ coffee", "☕\uFE0F coffee"); // drawn in colour or not, one emoji
  // An emoji newer than Node's Unicode tables (a code point kept for emoji) is a word too.
  differ("\u{1FC00} juice", "juice");
});

test("the key: every other word counts, numbers and words like light, dry and cooked included; nothing is folded", () => {
  differ("ranch", "light ranch");
  differ("ranch and celery", "light ranch and celery");
  differ("rice", "cooked rice");
  differ("cooked rice", "dry rice");
  differ("chicken breast", "chicken thigh");
  differ("2 eggs", "3 eggs");
  differ("2 eggs", "two eggs");
  differ("egg", "eggs"); // no plural folding
  differ("baked potato", "bake potato"); // no stemming
});

test("the key: a repeated word or food stays repeated", () => {
  assert.equal(lookupKey("rice rice"), "rice rice");
  differ("rice rice", "rice");
  same("rice and rice", "rice, rice", "rice with rice");
  differ("rice and rice", "rice");
  differ("rice and rice", "rice rice");
  differ("2 eggs and 2 toast", "2 eggs and toast");
});

test("the key: a text with no word left is the empty key", () => {
  for (const t of ["", "   ", "!!!", "& + , ;", "and with n", "and & with +", "a the", "the, and a"]) assert.equal(lookupKey(t), "", JSON.stringify(t));
});

test("the key: letters of every language and their accents are kept as typed, in one composed form", () => {
  assert.equal(lookupKey("Crème brûlée"), "crème brûlée");
  same("Crème brûlée", "CRÈME BRÛLÉE", "Cre\u0300me bru\u0302le\u0301e"); // the same letters typed as letter and accent
  differ("Crème brûlée", "creme brulee"); // accents are not stripped
  assert.equal(lookupKey("Smørrebrød"), "smørrebrød");
  assert.equal(lookupKey("味噌汁 と ご飯"), "味噌汁 と ご飯");
  assert.equal(lookupKey("ΨΩΜΊ"), "ψωμί");
  differ("Jalapeño poppers", "jalapeno poppers");
});

test("the key: what the rule makes equal on purpose, although the words differ (docs/meals-photos-export.md lists them)", () => {
  // Which food comes first does not count, even where it says which there is more of.
  same("coffee with milk", "milk with coffee");
  // A name with "and" or "with" in it is cut there, so another arrangement of its parts matches it.
  same("ham and turkey sandwich", "turkey sandwich and ham");
  same("bread and butter pickles", "bread with butter pickles");
  // An amount between commas, or at either end, goes with the food it is written in.
  same("chicken, 200 g, and rice", "chicken and rice, 200 g");
  same("rice and beans 300 g", "beans 300 g and rice");
  // "a", "n" and "the" left out even where they are letters, and a joining word at either end.
  same("vitamin a water", "vitamin water");
  same("N.Y. strip", "Y strip");
  same("with rice", "rice");
  // A range and a spaced fraction.
  same("1-2 eggs", "1 / 2 eggs");
  // The names that hold a joining word match only their own parts.
  assert.equal(lookupKey("half and half"), "half + half");
  differ("half and half", "half");
  differ("half and half", "half half");
  differ("surf and turf", "surf turf");
  differ("mac and cheese", "macaroni and cheese");
});

test("the keys of stored rows depend on lookupKey: these are pinned (change them only with the stored keys, see docs/meals-photos-export.md)", () => {
  const pinned = {
    "Cherry ice cream with Nutella": "cherry ice cream + nutella",
    "Ranch & celery": "celery + ranch",
    "2% milk, 1.5 cups": "1.5 cups + 2 % milk",
    "Ben & Jerry's Half Baked": "ben + jerrys half baked",
    "Crème brûlée": "crème brûlée",
    "Mac 'n' cheese": "cheese + mac",
    "A bowl of the rice": "bowl of rice",
    "🍎 juice, .5 cup": ".5 cup + 🍎 juice",
  };
  for (const [text, key] of Object.entries(pinned)) assert.equal(lookupKey(text), key, text);
});

test("an answer's texts are plain, so no character of a saved one takes more than three bytes", () => {
  const ugly = "\u0001\n\t \uD800";
  const food = (name) => ({ name, kcal_per_100g: 100, protein_per_100g: 1, carbs_per_100g: 1, fat_per_100g: 1, unit_plural: `cups${ugly}`, unit_g: 240, share: 1 });
  const a = fitLookup({ is_food: true, title: `Rice${ugly}and beans`, foods: [food(`rice${ugly}`), food(ugly.repeat(30))], notes: `A ${ugly.repeat(100)} note` });
  assert.deepEqual([a.title, a.foods[0].name, a.foods[1].name, a.foods[0].unit_plural, a.notes], ["Rice and beans", "rice", "Unnamed food", "cups", "A note"]);
  assert.doesNotMatch(JSON.stringify(a), /\\[nt]|\\u/, "JSON writes none of them as an escape");
});

// ---------- the page's list ----------

// public/app.js runs only in a browser, so its block for the list is cut out of the source and run here.
const APP_JS = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const BLOCK_START = "// ---------- recent lookups (issue #251) ----------";
const BLOCK_END = "// ---------- end of recent lookups ----------";
const page = new Function(`${APP_JS.slice(APP_JS.indexOf(BLOCK_START), APP_JS.indexOf(BLOCK_END))} return { withLookupOnTop, lookupsMatching };`)();

test("the page keeps its list as the server does: an entry used or saved goes first, once, and the list stops at the max", () => {
  const e = (id, text = `food ${id}`) => ({ id, text, used_at: "2026-12-06T00:00:00.000Z", logged: false });
  const list = [e(3), e(2), e(1)];
  assert.deepEqual(page.withLookupOnTop(list, e(1, "FOOD 1"), 30).map((x) => [x.id, x.text]), [[1, "FOOD 1"], [3, "food 3"], [2, "food 2"]]);
  assert.deepEqual(page.withLookupOnTop(list, e(4), 3).map((x) => x.id), [4, 3, 2], "the oldest goes");
  assert.deepEqual(page.withLookupOnTop(list, e(4), 0).map((x) => x.id), [4, 3, 2, 1], "no max known yet: nothing goes");
  assert.deepEqual(list.map((x) => x.id), [3, 2, 1], "the old list is not changed");
});

test("the page's filter keeps the lookups whose text holds every word typed, case ignored", () => {
  const list = ["Cherry ice cream with Nutella", "peanut butter", "Ice water"].map((text, id) => ({ id, text }));
  const find = (q) => page.lookupsMatching(list, q).map((x) => x.text);
  assert.deepEqual(find(""), ["Cherry ice cream with Nutella", "peanut butter", "Ice water"]);
  assert.deepEqual(find("ICE"), ["Cherry ice cream with Nutella", "Ice water"]);
  assert.deepEqual(find("  nutella   ice "), ["Cherry ice cream with Nutella"]);
  assert.deepEqual(find("butter jam"), []);
});

// ---------- the routes ----------

// What the AI was asked, in order; and a number added to every food's calories, so a new answer
// can be told from a saved one.
let asked = [];
let bump = 0;
async function lookupFood({ food }) {
  asked.push(food);
  if (/not a food/i.test(food)) {
    return { food: fitLookup({ is_food: false, title: "", foods: [], notes: "That is not a food." }), usage: { model: "claude-opus-5-5", input_tokens: 500, output_tokens: 50 } };
  }
  const { food: f, usage } = await fakeFoodLookup({ food });
  const up = (n) => n + bump;
  return { food: { ...f, kcal_per_100g: up(f.kcal_per_100g), foods: f.foods.map((x) => ({ ...x, kcal_per_100g: up(x.kcal_per_100g) })) }, usage };
}

const servers = [];
after(() => servers.forEach((s) => s.close()));

/** A server of its own; `db` is shared when given (a second server on the same database). */
async function site({ cap = 100, limits = {}, db = openDb(":memory:") } = {}) {
  const clock = { ms: Date.now() };
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood, readLabel: fakeLabelReader, lookupBarcode: async () => null,
    familyCode: "pancakes", dailyAiLimit: cap, signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock.ms, limits,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  /** One person's phone. `p.id` is their user id; `p.on(other)` is the same phone talking to another server. */
  const person = async (name) => {
    let cookie = "";
    const call = (root) => async (method, url, body) => {
      const res = await fetch(root + url, {
        method,
        headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
      if (set) cookie = set.split(";")[0];
      const text = await res.text();
      return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
    };
    const p = call(base);
    const made = await p("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
    assert.equal(made.status, 201);
    p.id = made.body.user.id;
    p.on = (other) => call(other.base);
    return p;
  };
  const aiCalls = (id) => db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ?").get(id).n;
  return { db, base, clock, person, aiCalls };
}

const look = (p, food) => p("POST", "/api/foods/lookup", { food });
const list = async (p) => (await p("GET", "/api/foods/lookups")).body.lookups;

test("a lookup is saved, and the same foods again in any case, spacing or order use no AI; the list keeps the text the AI was asked", async () => {
  const s = await site();
  const ann = await s.person("Ann");
  asked = [];
  const first = await look(ann, "Cherry ice cream with Nutella");
  assert.equal(first.status, 200);
  assert.equal(first.body.reused, false);
  assert.deepEqual(first.body.saved, { id: first.body.saved.id, text: "Cherry ice cream with Nutella", used_at: new Date(s.clock.ms).toISOString(), logged: false });
  assert.deepEqual(asked, ["Cherry ice cream with Nutella"]);
  assert.equal(s.aiCalls(ann.id), 1);

  for (const text of ["cherry ICE cream   and nutella", "Nutella, cherry ice cream", "nutella + cherry ice-cream"]) {
    s.clock.ms += 60_000;
    const again = await look(ann, text);
    assert.equal(again.status, 200, text);
    assert.equal(again.body.reused, true, text);
    assert.deepEqual(again.body.food, first.body.food, "the answer exactly as the AI gave it");
    assert.deepEqual(
      again.body.saved,
      { id: first.body.saved.id, text: "Cherry ice cream with Nutella", used_at: new Date(s.clock.ms).toISOString(), logged: false },
      "the text the AI answered, not the one typed now; used now",
    );
  }
  assert.deepEqual(asked, ["Cherry ice cream with Nutella"], "the AI was asked once");
  assert.equal(s.aiCalls(ann.id), 1, "nothing more in ai_calls");
  assert.deepEqual((await list(ann)).map((e) => e.text), ["Cherry ice cream with Nutella"]);

  // One more word is another food: "light" is asked about, and is the newest.
  const light = await look(ann, "Cherry ice cream with light Nutella");
  assert.equal(light.body.reused, false);
  assert.notEqual(light.body.saved.id, first.body.saved.id);
  assert.equal(asked.length, 2);
  // So are the same words in another order inside a food.
  assert.equal((await look(ann, "Nutella with ice cream cherry")).body.reused, false);
  assert.equal(asked.length, 3);
  assert.deepEqual((await list(ann)).map((e) => e.text), ["Nutella with ice cream cherry", "Cherry ice cream with light Nutella", "Cherry ice cream with Nutella"]);
  // The list's max is the decided 30.
  assert.equal((await ann("GET", "/api/foods/lookups")).body.max, 30);
  assert.equal(LIMITS.lookups, 30);
});

test("a saved lookup is served over the day's cap; a new one is not", async () => {
  const s = await site({ cap: 2 });
  const bo = await s.person("Bo");
  asked = [];
  const three = await look(bo, "the three of them");
  assert.equal(three.body.food.foods.length, 3);
  assert.equal((await look(bo, "rice")).status, 200);
  const capped = await look(bo, "beans");
  assert.equal(capped.status, 429, "the cap is reached");
  const again = await look(bo, "Three of them!");
  assert.equal(again.status, 200, "served from the saved lookup");
  assert.deepEqual(again.body.food, three.body.food);
  assert.equal(asked.length, 2);
  assert.equal(s.aiCalls(bo.id), 2);
});

test("the 31st lookup pushes out the oldest; a lookup used again is the newest and stays", async () => {
  const s = await site();
  const cy = await s.person("Cy");
  for (let i = 1; i <= 30; i++) assert.equal((await look(cy, `food ${i}`)).body.reused, false);
  let texts = (await list(cy)).map((e) => e.text);
  assert.equal(texts.length, 30);
  assert.deepEqual(texts.slice(0, 2), ["food 30", "food 29"], "newest first");
  // "food 1" used again moves to the top, so "food 2" is now the oldest.
  assert.equal((await look(cy, "FOOD 1")).body.reused, true);
  assert.equal((await look(cy, "food 31")).body.reused, false);
  texts = (await list(cy)).map((e) => e.text);
  assert.equal(texts.length, 30);
  assert.deepEqual(texts.slice(0, 3), ["food 31", "food 1", "food 30"]);
  assert.ok(!texts.includes("food 2"), "the oldest went");
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM food_lookups WHERE user_id = ?").get(cy.id).n, 30, "and is gone from the table");
  asked = [];
  assert.equal((await look(cy, "food 2")).body.reused, false, "so it is asked about again");
  assert.deepEqual(asked, ["food 2"]);
});

test("an entry is used by tapping it with no AI call, removed, and nobody else can see, use, ask about or remove it", async () => {
  const s = await site();
  const dee = await s.person("Dee");
  const eve = await s.person("Eve");
  const mine = (await look(dee, "peanut butter")).body;
  await look(dee, "rice");
  asked = [];

  // Eve sees nothing of Dee's, and every route answers her as if it did not exist.
  assert.deepEqual(await list(eve), []);
  for (const [method, url] of [["POST", "use"], ["POST", "ask"], ["DELETE", ""]]) {
    const res = await eve(method, `/api/foods/lookups/${mine.saved.id}${url ? `/${url}` : ""}`);
    assert.deepEqual([res.status, res.body.error], [404, "That lookup is no longer saved."], `${method} ${url}`);
  }
  assert.deepEqual(asked, [], "Eve's Ask again on Dee's entry asked nothing");
  assert.equal(s.aiCalls(eve.id), 0);
  // The same text from Eve is her own lookup.
  const hers = (await look(eve, "peanut butter")).body;
  assert.equal(hers.reused, false);
  assert.notEqual(hers.saved.id, mine.saved.id);
  assert.deepEqual((await list(eve)).map((e) => e.id), [hers.saved.id]);

  // Dee taps hers: the answer, no AI call, and it is the newest again.
  asked = [];
  const used = await dee("POST", `/api/foods/lookups/${mine.saved.id}/use`);
  assert.equal(used.status, 200);
  assert.equal(used.body.reused, true);
  assert.deepEqual(used.body.food, mine.food);
  assert.deepEqual(asked, []);
  assert.equal(s.aiCalls(dee.id), 2);
  assert.deepEqual((await list(dee)).map((e) => e.text), ["peanut butter", "rice"]);

  // Removed, it is gone for every route, and the same text is asked about again.
  assert.equal((await dee("DELETE", `/api/foods/lookups/${mine.saved.id}`)).status, 200);
  assert.deepEqual((await list(dee)).map((e) => e.text), ["rice"]);
  assert.equal((await dee("DELETE", `/api/foods/lookups/${mine.saved.id}`)).status, 404);
  assert.equal((await dee("POST", `/api/foods/lookups/${mine.saved.id}/use`)).status, 404);
  assert.equal((await look(dee, "peanut butter")).body.reused, false);
  assert.deepEqual(asked, ["peanut butter"]);
  assert.deepEqual((await list(eve)).map((e) => e.id), [hers.saved.id], "Eve's is untouched");

  for (const id of ["abc", "0", "-1", "1.5", "99999999999999999999"]) {
    assert.equal((await dee("POST", `/api/foods/lookups/${id}/use`)).status, 404, id);
  }
});

test("Ask again is a real lookup held to the cap, and a food it gives replaces the saved answer", async () => {
  const s = await site({ cap: 2 });
  const fay = await s.person("Fay");
  const first = (await look(fay, "granola")).body;
  await look(fay, "oats");
  assert.equal(first.food.kcal_per_100g, 588);
  // Over the cap, Ask again is refused, asks nothing, and leaves the saved answer as it was.
  asked = [];
  bump = 10;
  const capped = await fay("POST", `/api/foods/lookups/${first.saved.id}/ask`);
  assert.equal(capped.status, 429);
  assert.match(capped.body.error, /used all 2 AI estimates/);
  assert.deepEqual(asked, []);
  assert.equal((await look(fay, "granola")).body.food.kcal_per_100g, 588);
  bump = 0;

  const s2 = await site({ cap: 3 });
  const gus = await s2.person("Gus");
  const saved = (await look(gus, "granola")).body;
  await look(gus, "oats");
  assert.equal((await gus("POST", "/api/meals", useUpMeal(saved))).status, 201, "logged from the lookup");
  asked = [];
  bump = 10;
  const fresh = await gus("POST", `/api/foods/lookups/${saved.saved.id}/ask`);
  bump = 0;
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.reused, false);
  assert.equal(fresh.body.food.kcal_per_100g, 598, "the new answer");
  assert.deepEqual(asked, ["granola"], "the saved text, sent to the AI");
  assert.equal(s2.aiCalls(gus.id), 3, "and recorded like any lookup");
  assert.equal(fresh.body.saved.id, saved.saved.id, "the same entry");
  assert.equal(fresh.body.saved.logged, true, "still marked logged");
  assert.deepEqual((await list(gus)).map((e) => e.text), ["granola", "oats"], "at the top");
  const reused = await look(gus, "Granola");
  assert.equal(reused.body.reused, true);
  assert.deepEqual(reused.body.food, fresh.body.food, "the new answer replaced the old");
});

test("an AI answer that is not a food is not saved, and Ask again that gets one leaves the entry as it was", async () => {
  const s = await site();
  const hal = await s.person("Hal");
  const no = await look(hal, "not a food at all");
  assert.equal(no.status, 200);
  assert.equal(no.body.food.is_food, false);
  assert.equal(no.body.saved, null);
  assert.deepEqual(await list(hal), []);
  // A text with no word left is never saved, so never matched.
  asked = [];
  for (let i = 0; i < 2; i++) assert.equal((await look(hal, "& + &")).body.saved, null);
  assert.deepEqual(asked, ["& + &", "& + &"]);

  // An entry whose text the AI no longer takes for a food keeps its answer.
  const saved = (await look(hal, "Not A Food bar")).body;
  assert.equal(saved.saved, null, "the stub says it is not a food");
  const real = (await look(hal, "walnuts")).body;
  s.db.prepare("UPDATE food_lookups SET text = 'walnuts, not a food' WHERE id = ?").run(real.saved.id);
  const again = await hal("POST", `/api/foods/lookups/${real.saved.id}/ask`);
  assert.equal(again.status, 200);
  assert.equal(again.body.food.is_food, false);
  assert.deepEqual(again.body.saved, { ...real.saved, text: "walnuts, not a food" }, "unchanged");
  assert.deepEqual((await hal("POST", `/api/foods/lookups/${real.saved.id}/use`)).body.food, real.food);
});

/** A meal as "Use up the N left" saves it from a lookup: 100 g of each food, marked with the lookup. */
function useUpMeal({ food, saved }) {
  const items = food.foods.map((x) => ({
    name: x.name, portion: "100 g", grams: 100, calories: x.kcal_per_100g,
    protein_g: x.protein_per_100g, carbs_g: x.carbs_per_100g, fat_g: x.fat_per_100g,
  }));
  return { day: "2026-12-06", source: "manual", slot: "snack", title: food.title, note: "", items, lookup_id: saved?.id };
}

test("a meal saved from a lookup marks it logged, and only the person's own", async () => {
  const s = await site();
  const ida = await s.person("Ida");
  const jon = await s.person("Jon");
  const a = (await look(ida, "apple")).body;
  const b = (await look(ida, "banana")).body;
  assert.equal((await ida("POST", "/api/meals", useUpMeal(a))).status, 201);
  // Jon names Ida's other lookup: his meal saves, and hers stays not logged.
  assert.equal((await jon("POST", "/api/meals", useUpMeal(b))).status, 201);
  assert.deepEqual((await list(ida)).map((e) => [e.text, e.logged]), [["banana", false], ["apple", true]]);
  // A meal without one, as from a barcode or a label, marks nothing; a bad id is refused like any bad field.
  assert.equal((await ida("POST", "/api/meals", useUpMeal({ food: b.food }))).status, 201);
  assert.equal((await ida("POST", "/api/meals", { ...useUpMeal(b), lookup_id: "x" })).status, 400);
  assert.deepEqual((await list(ida)).map((e) => e.logged), [false, true]);
  // Used again, it is still marked: it was logged at some time.
  assert.equal((await look(ida, "Apple")).body.saved.logged, true);
});

test("a saved answer of another shape is neither listed nor served, and is replaced when its text is looked up again", async () => {
  const s = await site();
  const kim = await s.person("Kim");
  const good = (await look(kim, "pear")).body;
  const insert = s.db.prepare(
    "INSERT INTO food_lookups (user_id, key, text, answer, shape, used_order, used_at) VALUES (?, ?, ?, ?, ?, 100, '2026-12-06T00:00:00.000Z')",
  );
  insert.run(kim.id, "plum", "plum", JSON.stringify(good.food), LOOKUP_SHAPE + 1); // from a newer version
  insert.run(kim.id, "fig", "fig", "{not json", LOOKUP_SHAPE);
  insert.run(kim.id, "kiwi", "kiwi", JSON.stringify({ ...good.food, foods: [] }), LOOKUP_SHAPE);
  assert.deepEqual((await list(kim)).map((e) => e.text), ["pear"]);
  const plumId = s.db.prepare("SELECT id FROM food_lookups WHERE key = 'plum'").get().id;
  assert.equal((await kim("POST", `/api/foods/lookups/${plumId}/use`)).status, 404);
  asked = [];
  for (const text of ["Plum", "fig", "kiwi"]) {
    const res = (await look(kim, text)).body;
    assert.equal(res.reused, false, text);
    assert.equal(res.food.is_food, true);
  }
  assert.deepEqual(asked, ["Plum", "fig", "kiwi"]);
  assert.equal((await look(kim, "plum")).body.saved.id, plumId, "the row was replaced in place");
  assert.deepEqual((await list(kim)).map((e) => e.text), ["Plum", "kiwi", "fig", "pear"], "with the text the AI was asked");
});

test("the export holds a person's saved lookups and nobody else's; deleting the account takes them", async () => {
  const s = await site();
  const lou = await s.person("Lou");
  const max = await s.person("Max");
  const a = (await look(lou, "Cherry ice cream with Nutella")).body;
  await lou("POST", "/api/meals", useUpMeal(a));
  await look(max, "toast");
  const x = (await lou("GET", "/api/export")).body;
  assert.deepEqual(x.food_lookups, [{ text: "Cherry ice cream with Nutella", answer: a.food, last_used: a.saved.used_at, logged: true }]);

  assert.equal((await lou("DELETE", "/api/me", { password: "longenough" })).status, 200);
  const left = s.db.prepare("SELECT user_id, text FROM food_lookups ORDER BY id").all().map((r) => ({ ...r }));
  assert.deepEqual(left, [{ user_id: max.id, text: "toast" }]);
});

test("signed out, every route answers 401", async () => {
  const s = await site();
  for (const [method, url] of [["GET", "/api/foods/lookups"], ["POST", "/api/foods/lookups/1/use"], ["POST", "/api/foods/lookups/1/ask"], ["DELETE", "/api/foods/lookups/1"]]) {
    assert.equal((await fetch(s.base + url, { method })).status, 401, `${method} ${url}`);
  }
});

test("on a full database a lookup is answered and not saved; using, asking again, listing and removing still work", async () => {
  const s = await site();
  const ned = await s.person("Ned");
  const kept = (await look(ned, "lentils")).body;
  await look(ned, "barley");
  const full = await site({ db: s.db, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
  const onFull = ned.on(full);
  asked = [];
  const fresh = await look(onFull, "quinoa");
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.food.is_food, true);
  assert.equal(fresh.body.saved, null, "not saved");
  assert.deepEqual(asked, ["quinoa"]);
  assert.equal((await look(onFull, "LENTILS")).body.reused, true);
  assert.equal((await onFull("POST", `/api/foods/lookups/${kept.saved.id}/use`)).status, 200);
  bump = 3;
  const again = await onFull("POST", `/api/foods/lookups/${kept.saved.id}/ask`);
  bump = 0;
  assert.equal(again.status, 200);
  assert.equal(again.body.saved.id, kept.saved.id, "replaced in place");
  assert.equal(again.body.food.kcal_per_100g, 591);
  assert.deepEqual((await list(onFull)).map((e) => e.text), ["lentils", "barley"]);
  assert.equal((await onFull("DELETE", `/api/foods/lookups/${kept.saved.id}`)).status, 200);
  assert.deepEqual((await list(onFull)).map((e) => e.text), ["barley"]);
});
