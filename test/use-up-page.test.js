// "Use up what's left" driven through its own handlers (issue #253). test/analyze.test.js runs the
// pure functions the screen calls (useUpSplit, useUpType, useUpLeave, useUpKeep, useUpSlide,
// useUpSliderAt); this runs viewFinish itself, so a grams field, Keep, the slider, "Calories to
// use" or Add that stops calling them fails here.
//
// The page runs only in a browser, so viewFinish, the page's own h() and run(), the code between
// them and the barcodes (useUpSplit, the pins block, the lookups' helpers, addToDayText), and the
// number and day helpers and NUMBER_INPUT are cut out of public/app.js and run as they are, over
// a stand-in for the few DOM calls they make. The rest of the page the screen touches is a
// stand-in (listed below), and so is the server, which answers the lookup with fitLookup's answer,
// as the real route does, and keeps the meal Add sends. A person's actions are events fired at
// the elements the page made: a key at a time into a field, clearing it, leaving it, a tap, a
// drag. After each step the test reads the screen back from those elements, and Add, tapped at
// every point of each walk, must send the foods, grams, calories and macros the screen shows, on
// the day it is for, under the AI's title (or, for one food, the name in Food name).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fitLookup } from "../server/analyze.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = source.indexOf(from);
  const end = start < 0 ? -1 : source.indexOf(to, start);
  assert.ok(end > start, `public/app.js no longer has ${JSON.stringify(from)}; update test/use-up-page.test.js`);
  return source.slice(start, end);
}
const PAGE = [
  cut("const round = (n)", "\n// The weight the person gives"), // round, round1, round2, num
  cut("function localDay(d) {", "\n// ---------- the parts of the day"), // localDay to dayLabel, for "Add it to ..."
  cut("function h(tag, attrs = {}, ...kids) {", "\n/**\n * A meal photo's address"),
  cut("async function run(busyText, fn) {", "\n// ---------- which ad link"),
  cut("const NUMBER_INPUT = ", "\n"),
  cut("function labelReport(p) {", "\nfunction sourceText"),
  // addToDayText, useUpSplit, the pins block, the lookups' helpers and viewFinish, in one piece.
  cut("const G_PER_OZ = ", "// ---------- barcodes ----------"),
].join("\n");
// The rest of the page the screen touches is a stand-in: render, api, go, loadDay, startScan and
// root (the overlay, the server, Today, the scanner, the page's element); entrySlot and
// slotChooser (the row of day parts, which no test runs: test/slots.test.js covers only SLOTS,
// SLOT_ENDS, slotForTime and groupBySlot, and docs/meals-photos-export.md records the row as tried
// by hand in Chromium); and aiOut, aiOutText and aiLeftText (the AI uses line, tested in
// test/free-ai.test.js).
const makeViewFinish = new Function(
  "document", "state", "root", "render", "api", "go", "loadDay", "startScan", "entrySlot", "slotChooser", "aiOut", "aiOutText", "aiLeftText",
  `"use strict";\n${PAGE}\nreturn viewFinish;`,
);

// ---------- the stand-in DOM ----------
//
// Just what h() and the screen do to elements: make them, add listeners and children, set a value,
// textContent, a style, hidden or disabled, an attribute or a class, replace the children, or
// select a field's text. A value is a string, as in a browser.

class Text {
  nodeType = 3;
  constructor(data) {
    this.data = String(data);
  }
  get textContent() {
    return this.data;
  }
}
const asNode = (kid) => (kid instanceof Element || kid instanceof Text ? kid : new Text(kid));
class Element {
  nodeType = 1;
  kids = [];
  attrs = {};
  listeners = {};
  style = {};
  className = "";
  selected = false; // true: the person's next key replaces what the field holds
  #value = "";
  constructor(tag) {
    this.tag = tag;
  }
  get value() {
    return this.#value;
  }
  set value(v) {
    this.#value = String(v);
  }
  setAttribute(name, v) {
    this.attrs[name] = String(v);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  #flag(name, on) {
    if (on) this.attrs[name] = "";
    else delete this.attrs[name];
  }
  get hidden() {
    return "hidden" in this.attrs;
  }
  set hidden(on) {
    this.#flag("hidden", on);
  }
  get disabled() {
    return "disabled" in this.attrs;
  }
  set disabled(on) {
    this.#flag("disabled", on);
  }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (name) => names().includes(name),
      toggle: (name, on = !names().includes(name)) => {
        this.className = [...names().filter((n) => n !== name), ...(on ? [name] : [])].join(" ");
        return on;
      },
    };
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  append(...kids) {
    this.kids.push(...kids.map(asNode));
  }
  replaceChildren(...kids) {
    this.kids = kids.map(asNode);
  }
  get textContent() {
    return this.kids.map((k) => k.textContent).join("");
  }
  set textContent(text) {
    this.kids = text === "" ? [] : [new Text(text)];
  }
  select() {
    this.selected = true;
  }
  scrollIntoView() {}
}
const document = { createElement: (tag) => new Element(tag), createTextNode: (text) => new Text(text) };

/** Every element under `node` that `pick` chooses, in the order the screen shows them. */
function findAll(node, pick, found = []) {
  if (!(node instanceof Element)) return found;
  if (pick(node)) found.push(node);
  for (const kid of node.kids) findAll(kid, pick, found);
  return found;
}
function only(node, pick, what) {
  const found = findAll(node, pick);
  assert.equal(found.length, 1, `one ${what} on the screen`);
  return found[0];
}
const withClass = (node, name) => only(node, (e) => e.classList.contains(name), `.${name}`);
const named = (s, label) => only(s.tree, (e) => e.attrs["aria-label"] === label, `"${label}"`);
/** The field inside the label whose words are `words`: "Calories to use", "Food", "Food name"... */
const field = (s, words) =>
  only(only(s.tree, (e) => e.tag === "label" && e.kids[0]?.textContent === words, `label "${words}"`), (e) => e.tag === "input", `field "${words}"`);
const addButton = (s) => only(s.tree, (e) => e.tag === "button" && e.textContent.startsWith("Add it to "), "Add button");

// ---------- the person ----------

/** An event at an element, as a browser sends it: each listener gets it, with the element as its target. */
function fire(el, type) {
  for (const fn of el.listeners[type] ?? []) fn({ type, target: el, preventDefault() {} });
}
const settled = () => new Promise((resolve) => setImmediate(resolve));
/** Puts the cursor in a field. The field that had it is left first (blur), as a browser does. */
function focus(s, el) {
  if (s.focused === el) return;
  leave(s);
  s.focused = el;
  fire(el, "focus");
}
/** The cursor leaves the field it is in: the field's blur. */
function leave(s) {
  const el = s.focused;
  s.focused = null;
  if (el) fire(el, "blur");
}
/** Types `text` over what the field holds, a key at a time. */
function type(s, el, text) {
  focus(s, el);
  el.selected = true;
  for (const key of text) {
    el.value = el.selected ? key : el.value + key;
    el.selected = false;
    fire(el, "input");
  }
}
/** Selects what the field holds and deletes it: one input event, the field empty. */
function clear(s, el) {
  focus(s, el);
  el.value = "";
  fire(el, "input");
}
/**
 * A tap on a button. The cursor stays where it was: a phone may not blur a field before a tap
 * (docs/meals-photos-export.md), so a walk that wants the blur first has its own "leave" step.
 */
function tap(button) {
  assert.equal(button.disabled, false, `${button.textContent} can be tapped`);
  fire(button, "click");
}
/** The slider dragged to `v`. */
function drag(s, v) {
  const slider = only(s.tree, (e) => e.attrs.type === "range", "slider");
  slider.value = v;
  fire(slider, "input");
}

// ---------- the screen and the stand-in server ----------

const food = (name, kcal, protein, carbs, fat, unit_plural, unit_g, share) => ({
  name, kcal_per_100g: kcal, protein_per_100g: protein, carbs_per_100g: carbs, fat_per_100g: fat, unit_plural, unit_g, share,
});
const LOOKUP_ID = 7;
// The day on screen: a day already past, so never the day the test runs on, and an Add that saves
// to the phone's own date instead of the day on screen fails.
const DAY = "2026-01-05";
const phoneToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * The day's "Use up the N left" with `left` calories, then `asked` typed in Food and looked up;
 * the server answers with the AI's `reply` as the lookup route sends it.
 */
async function openScreen(left, asked, reply) {
  assert.notEqual(DAY, phoneToday(), "the day on screen is not the phone's today, so saving to the wrong one is seen");
  const s = { tree: null, focused: null, sent: [], aiTitle: fitLookup(reply).title };
  const state = {
    user: { id: 1, ai: null }, view: "finish", day: DAY, slot: "dinner", error: "", busy: "",
    finish: { kcal: left, food: "", found: null, lookupId: null, reused: null, lookups: null, lookupsMax: 0, filter: "" },
  };
  s.state = state;
  const render = () => {
    s.tree = state.view === "finish" ? viewFinish() : null;
  };
  const api = async (method, url, body) => {
    s.sent.push({ method, url, body });
    if (method === "POST" && url === "/api/foods/lookup") {
      return { food: fitLookup(reply), saved: { id: LOOKUP_ID, text: body.food, used_at: `${DAY}T18:00:00.000Z`, logged: false }, reused: false };
    }
    if (method === "POST" && url === "/api/meals") return { id: 1 };
    throw new Error(`no stand-in for ${method} ${url}`);
  };
  const viewFinish = makeViewFinish(
    document, state, { querySelector: () => null }, render, api, (view) => ((state.view = view), render()), async () => {}, () => {},
    () => state.slot, () => new Element("div"), () => false, () => "", () => "",
  );
  render();
  type(s, field(s, "Food"), asked);
  fire(only(s.tree, (e) => e.tag === "form", "form"), "submit");
  await settled();
  assert.equal(state.error, "");
  s.focused = null; // the lookup drew the screen again, so the field that had the cursor is gone
  return s;
}

const grams = (n) => `${n.toLocaleString()} g`;
const kcal = (n) => `${n.toLocaleString()} kcal`;
const round1 = (n) => Math.round(n * 10) / 10;

/** What the screen shows now, read from its elements. */
function readScreen(s) {
  const rows = findAll(s.tree, (e) => e.classList.contains("withkeep"));
  if (!rows.length) {
    return { amount: withClass(s.tree, "big").textContent, detail: withClass(s.tree, "planline").textContent, name: field(s, "Food name").value };
  }
  const total = withClass(s.tree, "usetotal");
  const unused = withClass(s.tree, "uunused");
  const slider = findAll(s.tree, (e) => e.attrs.type === "range")[0];
  const fields = rows.map((r) => only(r, (e) => e.tag === "input", "grams field"));
  return {
    names: rows.map((r) => withClass(r, "uname").textContent),
    grams: fields.map((f) => f.value),
    kcal: rows.map((r) => withClass(r, "ukcal").textContent),
    keep: rows.map((r) => withClass(r, "ukeep").getAttribute("aria-pressed") === "true"),
    keepWords: rows.map((r) => withClass(r, "ukeep").textContent),
    total: [withClass(total, "ugrams").textContent, withClass(total, "ukcal").textContent],
    unused: unused.hidden ? null : unused.textContent,
    macros: withClass(s.tree, "planline").textContent,
    thumb: slider ? slider.value : null,
    typing: fields.indexOf(s.focused), // the field with the cursor, -1 for none
  };
}

/**
 * What a step should leave on the screen of two or more foods: each food's grams field (as typed,
 * for the one with the cursor) and calories, which foods are kept and the Keep buttons' words, the
 * total row, the unused line, and the slider.
 */
const shows = (want) => (screen, why) => {
  assert.deepEqual(screen.grams, want.grams.map(String), `${why}: each food's grams`);
  assert.deepEqual(screen.kcal, want.kcal.map(kcal), `${why}: each food's calories`);
  assert.deepEqual(screen.keep, want.keep, `${why}: which foods are kept`);
  assert.deepEqual(screen.keepWords, want.keep.map((k) => (k ? "✓ Keep" : "Keep")), `${why}: the Keep buttons' words`);
  assert.deepEqual(screen.total, [grams(want.total[0]), kcal(want.total[1])], `${why}: the total row`);
  assert.equal(screen.unused, want.unused ?? null, `${why}: the unused line`);
  assert.equal(screen.thumb, want.thumb === undefined ? null : String(want.thumb), `${why}: the slider`);
};
/** What a step should leave on the screen of one food: the grams and name, and the calories. */
const showsOne = (want) => (screen, why) => {
  assert.equal(screen.amount, `${grams(want.grams)} of ${want.name}`, `${why}: the grams`);
  assert.ok(screen.detail.startsWith(`That is ${kcal(want.kcal)}, `), `${why}: the calories, in ${JSON.stringify(screen.detail)}`);
};

/** Taps Add and checks that the meal it sends is the one the screen showed just before. */
async function addSavesWhatIsShown(s, why) {
  const screen = readScreen(s);
  const before = s.sent.length;
  tap(addButton(s));
  await settled();
  const saves = s.sent.slice(before).filter((r) => r.method === "POST" && r.url === "/api/meals");
  assert.equal(saves.length, 1, `${why}: Add sends one meal`);
  assert.equal(s.state.view, "today", `${why}: and goes back to Today`);
  const meal = saves[0].body;
  assert.deepEqual(
    [meal.day, meal.source, meal.slot, meal.note, meal.lookup_id],
    [s.state.day, "manual", s.state.slot, "", LOOKUP_ID],
    `${why}: the meal's day, source, part of the day and lookup`,
  );
  for (const it of meal.items) {
    assert.ok(Number.isInteger(it.grams) && it.grams >= 1, `${why}: ${it.name} at ${it.grams} g`);
    assert.equal(it.portion, `${it.grams} g`, why);
  }
  if (!screen.names) {
    const [it, ...more] = meal.items;
    assert.equal(more.length, 0, `${why}: one food`);
    assert.equal(it.name, screen.name.trim(), `${why}: the name in Food name`);
    assert.equal(meal.title, it.name, `${why}: the title`);
    assert.equal(screen.amount, `${grams(it.grams)} of ${screen.name}`, `${why}: the grams shown`);
    assert.ok(screen.detail.startsWith(`That is ${kcal(it.calories)}, `), `${why}: the calories shown, in ${JSON.stringify(screen.detail)}`);
    assert.ok(screen.detail.endsWith(` Protein ${it.protein_g} g, carbs ${it.carbs_g} g, fat ${it.fat_g} g.`), `${why}: the macros shown`);
    return;
  }
  // A combination's title is not on its screen; the meal is titled with the AI's title
  // (docs/meals-photos-export.md), not the text typed in Food or a food's name.
  assert.equal(meal.title, s.aiTitle, `${why}: the AI's title`);
  // A food at 0 g is left out; the others are saved in the order shown.
  const saved = new Map(meal.items.map((it) => [it.name, it]));
  assert.deepEqual(meal.items.map((it) => it.name), screen.names.filter((n) => saved.has(n)), `${why}: the foods, in order`);
  screen.names.forEach((name, i) => {
    const it = saved.get(name);
    // The field with the cursor shows what was typed, which may be more than fits; the total row
    // below shows what it comes to.
    if (i !== screen.typing) assert.equal(screen.grams[i], String(it?.grams ?? 0), `${why}: the grams of ${name}`);
    assert.equal(screen.kcal[i], kcal(it?.calories ?? 0), `${why}: the calories of ${name}`);
  });
  const sum = (key) => meal.items.reduce((a, it) => a + it[key], 0);
  assert.deepEqual(screen.total, [grams(sum("grams")), kcal(sum("calories"))], `${why}: the total row`);
  assert.equal(screen.macros, `Protein ${round1(sum("protein_g"))} g, carbs ${round1(sum("carbs_g"))} g, fat ${round1(sum("fat_g"))} g.`, `${why}: the macros`);
}

/**
 * Opens the screen and does the steps, checking what each leaves on screen. Then, for every point
 * of the walk (before the first step, and after each), opens it again, does the steps up to that
 * point and taps Add, which must send what the screen shows there.
 */
async function walk(open, opened, steps) {
  for (let upTo = 0; upTo <= steps.length; upTo++) {
    const s = await open();
    opened(readScreen(s), "opened");
    for (const [i, [what, act, want]] of steps.slice(0, upTo).entries()) {
      act(s);
      want(readScreen(s), `step ${i + 1}, ${what}`);
    }
    await addSavesWhatIsShown(s, upTo ? `Add after step ${upTo}, ${steps[upTo - 1][0]}` : "Add as opened");
  }
}

// What a person does, each a step of a walk: [what, act].
const typeGrams = (name, text) => [`type ${text} g of ${name}`, (s) => type(s, named(s, `Grams of ${name}`), text)];
const leaveField = () => ["leave the field", (s) => leave(s)];
const keep = (name) => [`tap Keep on ${name}`, (s) => tap(named(s, `Keep ${name} at this weight`))];
const dragTo = (v) => [`drag the slider to ${v}`, (s) => drag(s, v)];
const typeIn = (words, text) => [`type ${text} in ${words}`, (s) => type(s, field(s, words), text)];
const clearGrams = (name) => [`clear the grams of ${name}`, (s) => clear(s, named(s, `Grams of ${name}`))];

test("one food: Calories to use, the label's calories and grams, and the name, and Add saves what the screen shows", async () => {
  const reply = { is_food: true, title: "Peanut butter", foods: [food("Peanut butter", 588, 25, 20, 50, "tablespoons", 16, 1)], notes: "" };
  const opened = (screen, why) => {
    showsOne({ grams: 85, name: "Peanut butter", kcal: 500 })(screen, why); // 85 g at 5.88 kcal a gram
    assert.equal(screen.detail, "That is 500 kcal, about 3 oz, or 5.3 tablespoons at 16 g each. Protein 21.3 g, carbs 17 g, fat 42.5 g.");
  };
  await walk(() => openScreen(500, "peanut butter", reply), opened, [
    [...typeIn("Calories to use", "300"), showsOne({ grams: 51, name: "Peanut butter", kcal: 300 })],
    // A label's numbers over the AI's: 190 kcal in 32 g.
    [...typeIn("Calories", "190"), showsOne({ grams: 157, name: "Peanut butter", kcal: 298 })],
    [...typeIn("in this many grams", "32"), showsOne({ grams: 50, name: "Peanut butter", kcal: 297 })],
    [...typeIn("Food name", "Crunchy peanut butter "), showsOne({ grams: 50, name: "Crunchy peanut butter ", kcal: 297 })],
  ]);
});

test("two foods: the slider, typing, leaving, Calories to use and Keep, a scaled-down weight let go, and Add saves what the screen shows", async () => {
  const reply = {
    is_food: true, title: "Cherry ice cream with Nutella", notes: "",
    foods: [food("Cherry ice cream", 200, 3.5, 24, 11, "scoops", 66, 0.7), food("Nutella", 540, 6, 58, 31, "tablespoons", 18.5, 0.3)],
  };
  const ice = "Cherry ice cream";
  // 2 and 5.4 kcal a gram. The thumb is the second food's share of the grams shown, out of 1000.
  await walk(() => openScreen(740, "cherry ice cream with nutella", reply), shows({ grams: [171, 73], kcal: [342, 394], keep: [false, false], total: [244, 736], thumb: 299 }), [
    // The thumb stays where it was dragged; the grams are the split at that position.
    [...dragTo(800), shows({ grams: [31, 125], kcal: [62, 675], keep: [false, false], total: [156, 737], thumb: 800 })],
    // A typed weight is kept, and the other food fills what is left (740 - 270 = 470 kcal).
    [...typeGrams("Nutella", "50"), shows({ grams: [235, 50], kcal: [470, 270], keep: [false, true], total: [285, 740], thumb: 175 })],
    [...leaveField(), shows({ grams: [235, 50], kcal: [470, 270], keep: [false, true], total: [285, 740], thumb: 175 })],
    [...typeIn("Calories to use", "1000"), shows({ grams: [365, 50], kcal: [730, 270], keep: [false, true], total: [415, 1000], thumb: 120 })],
    [...keep("Nutella"), shows({ grams: [365, 50], kcal: [730, 270], keep: [false, false], total: [415, 1000], thumb: 120 })],
    [...keep(ice), shows({ grams: [365, 50], kcal: [730, 270], keep: [true, false], total: [415, 1000], thumb: 120 })],
    [...typeGrams(ice, "400"), shows({ grams: [400, 37], kcal: [800, 200], keep: [true, false], total: [437, 1000], thumb: 85 })],
    // More than fits, with the cursor still in the field: the field keeps what was typed, the
    // rest of the screen shows the 500 g that fit, and Nutella at 0 g is left out of the meal.
    [...typeGrams(ice, "5000"), shows({ grams: [5000, 0], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0 })],
    [...leaveField(), shows({ grams: [500, 0], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0 })],
    // The slider lets go of every kept weight.
    [...dragTo(250), shows({ grams: [263, 87], kcal: [526, 470], keep: [false, false], total: [350, 996], thumb: 250 })],
    [...typeIn("Calories to use", "2000"), shows({ grams: [526, 175], kcal: [1052, 945], keep: [false, false], total: [701, 1997], thumb: 250 })],
    [...typeGrams(ice, "600"), shows({ grams: [600, 148], kcal: [1200, 799], keep: [true, false], total: [748, 1999], thumb: 198 })],
    // Both kept (moving to the Nutella field leaves the other at 600 g), and 260 kcal no food can take.
    [...typeGrams("Nutella", "100"), shows({ grams: [600, 100], kcal: [1200, 540], keep: [true, true], total: [700, 1740], thumb: 143, unused: "260 kcal still unused" })],
    // Fewer calories: each kept weight is cut to what 1000 kcal alone allows (the ice cream to
    // 500 g), then both are scaled down together (1000 / 1540).
    [...typeIn("Calories to use", "1000"), shows({ grams: [324, 64], kcal: [648, 346], keep: [true, true], total: [388, 994], thumb: 165, unused: "6 kcal still unused" })],
    // Let go, Nutella starts from the 64 g it showed and shares in what is left, while the ice
    // cream goes back to its 600 g, cut to the 500 g that 1000 kcal allows: nothing is left. The
    // thumb follows the grams Keep changed.
    [...keep("Nutella"), shows({ grams: [500, 0], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0 })],
  ]);
});

test("three foods: typing over what fits, leaving, Keep, Calories to use and clearing a field, and Add saves what the screen shows, the field left or not", async () => {
  const reply = {
    is_food: true, title: "Banana with Greek yogurt and granola", notes: "",
    foods: [food("Banana", 100, 1.1, 23, 0.3, "", 0, 0.5), food("Greek yogurt", 200, 9, 4, 10, "cups", 245, 0.3), food("Granola", 400, 10, 64, 15, "", 0, 0.2)],
  };
  const [banana, yogurt, granola] = ["Banana", "Greek yogurt", "Granola"];
  // 1, 2 and 4 kcal a gram.
  await walk(() => openScreen(1000, "banana, greek yogurt and granola", reply), shows({ grams: [263, 157, 105], kcal: [263, 314, 420], keep: [false, false, false], total: [525, 997] }), [
    // The other two share the 900 kcal left in the proportions they had.
    [...typeGrams(banana, "100"), shows({ grams: [100, 192, 128], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996] })],
    [...leaveField(), shows({ grams: [100, 192, 128], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996] })],
    // More than fits beside the banana, the cursor still in the field: 450 g is what fits, and
    // Add tapped now must save 450 g, not 5000 g and not the two typed weights scaled down together.
    [...typeGrams(yogurt, "5000"), shows({ grams: [100, 5000, 0], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000] })],
    [...leaveField(), shows({ grams: [100, 450, 0], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000] })],
    [...keep(granola), shows({ grams: [100, 450, 0], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000] })],
    // Fewer calories: each kept weight is cut to what 500 kcal alone allows (the yogurt to 250 g),
    // then all are scaled down together (500 / 600); more calories bring back what was kept.
    [...typeIn("Calories to use", "500"), shows({ grams: [83, 208, 0], kcal: [83, 416, 0], keep: [true, true, true], total: [291, 499], unused: "1 kcal still unused" })],
    [...typeIn("Calories to use", "1200"), shows({ grams: [100, 450, 0], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000], unused: "200 kcal still unused" })],
    [...keep(granola), shows({ grams: [100, 450, 50], kcal: [100, 900, 200], keep: [true, true, false], total: [600, 1200] })],
    [...keep(banana), shows({ grams: [100, 450, 50], kcal: [100, 900, 200], keep: [false, true, false], total: [600, 1200] })],
    [...typeGrams(granola, "60"), shows({ grams: [60, 450, 60], kcal: [60, 900, 240], keep: [false, true, true], total: [570, 1200] })],
    // Emptied, the field lets the granola go and is left empty while the cursor is in it. Let go,
    // it starts from the 60 g it showed and shares in what changes after; nothing has, so the
    // grams stay. The calories are 1200 now, not the 1000 the screen was drawn with.
    [...clearGrams(granola), shows({ grams: [60, 450, ""], kcal: [60, 900, 240], keep: [false, true, false], total: [570, 1200] })],
    [...leaveField(), shows({ grams: [60, 450, 60], kcal: [60, 900, 240], keep: [false, true, false], total: [570, 1200] })],
  ]);
});

test("three foods: Keep tapped with the cursor still in a grams field keeps the weight that fit", async () => {
  const reply = {
    is_food: true, title: "Banana with Greek yogurt and granola", notes: "",
    foods: [food("Banana", 100, 1.1, 23, 0.3, "", 0, 0.5), food("Greek yogurt", 200, 9, 4, 10, "cups", 245, 0.3), food("Granola", 400, 10, 64, 15, "", 0, 0.2)],
  };
  const [banana, yogurt, granola] = ["Banana", "Greek yogurt", "Granola"];
  await walk(() => openScreen(1000, "banana, greek yogurt and granola", reply), shows({ grams: [263, 157, 105], kcal: [263, 314, 420], keep: [false, false, false], total: [525, 997] }), [
    [...typeGrams(banana, "100"), shows({ grams: [100, 192, 128], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996] })],
    [...leaveField(), shows({ grams: [100, 192, 128], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996] })],
    [...typeGrams(yogurt, "5000"), shows({ grams: [100, 5000, 0], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000] })],
    // No leave step: the cursor is still in the yogurt field, as on a phone that does not blur
    // before a tap. Tapping Keep leaves the field ("once the person leaves it (blur, or tapping
    // Keep) the pin stores the cut number and the field shows it"), so the yogurt is kept at the
    // 450 g that fit, the banana stays at its 100 g, and the granola is kept at the 0 g it shows.
    [...keep(granola), shows({ grams: [100, 450, 0], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000] })],
  ]);
});

test("two foods whose calories, each rounded, would go over: Add saves the calories the screen shows, one taken back", async () => {
  const reply = {
    is_food: true, title: "Rice pudding with cheese pizza", notes: "",
    foods: [food("Rice pudding", 150, 3.5, 22, 5, "", 0, 0.5), food("Cheese pizza", 250, 11, 30, 10, "slices", 107, 0.5)],
  };
  // 1.5 and 2.5 kcal a gram in equal shares, and 404 kcal: 101 g of each, exactly 151.5 + 252.5
  // kcal. Each rounded to the nearest, 152 + 253 is 405, over the 404, so the docs take one back
  // from a food that rounded up (docs/meals-photos-export.md, which does not say which). The
  // screen shows 151 + 253 or 152 + 252, and Add must save the same, not each food rounded again.
  const opened = (screen, why) => {
    assert.deepEqual(screen.grams, ["101", "101"], `${why}: each food's grams`);
    assert.ok([[151, 253], [152, 252]].some((pair) => pair.map(kcal).join() === screen.kcal.join()), `${why}: each food's calories, ${screen.kcal}`);
    assert.deepEqual(screen.total, [grams(202), kcal(404)], `${why}: the total row`);
    assert.equal(screen.unused, null, `${why}: the unused line`);
    assert.equal(screen.thumb, "500", `${why}: the slider`);
  };
  await walk(() => openScreen(404, "rice pudding and cheese pizza", reply), opened, []);
});
