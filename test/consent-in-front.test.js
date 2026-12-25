// "Before you go on" stands in front of what is on the page and never takes its place: a person asked
// again for their consent in the middle of something agrees and is back in it, with nothing lost. The
// page runs only in a browser, so its functions are cut out of public/app.js and run here as they are,
// with stand-ins for the DOM and a server the test answers for. The iPhone app's is ConsentTests.swift.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HEALTH_CONSENT } from "../server/app.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return source.slice(start, end);
}
const fn = (from) => `${cut(from, "\n}\n")}\n}\n`;
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat(Infinity).filter((k) => k !== false && k != null && k !== "") });
function find(node, pick) {
  if (!node || typeof node !== "object") return null;
  if (pick(node)) return node;
  for (const kid of node.kids) {
    const found = find(kid, pick);
    if (found) return found;
  }
  return null;
}
const words = (node) => (typeof node === "string" ? node : (node?.kids ?? []).map(words).join(" "));
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const VIEWS = ["Today", "Compose", "Again", "Finish", "Scan", "Question", "Product", "Label", "Weight", "Settings"];

/** The page signed in as Ann, whose account `server` answers for; `sent` keeps what was asked. */
function page(state, server) {
  const sent = [];
  const cameras = [];
  const root = { replaceChildren: (...kids) => (root.kids = kids) };
  const fetch = async (url, { method, body }) => {
    sent.push([method, url, body && JSON.parse(body)]);
    const [status, answer] = server(method, url, body && JSON.parse(body));
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => answer };
  };
  const stand = VIEWS.map((v) => `view${v}`);
  const make = new Function(
    "state", "root", "fetch", "h", "versionWatch", "stopCamera", "startCamera", "viewMailLink", "viewSignup", "viewAuth", "localDay",
    "closedWeightUi", "legalLinks", "forgetAccountData", "weightInGrams", "savedWeightUnit", "weightField", "slotChooser", "entrySlot",
    "photosRemovedNotice", "weightMismatch", "totals", "num", "round", "NUMBER_INPUT", ...stand,
    `let accountEpoch = 0;\n${cut("class StaleAnswer", "\n/** The routes")}\n${cut("const AI_USE = ", "\n")}\n${fn("async function api(")}` +
      `${fn("async function run(")}${fn("async function loadDay() {")}${fn("async function loadWeights() {")}` +
      `${source.includes("const TAB_VIEWS") ? cut("const TAB_VIEWS", "\n") : ""}\n${fn("function go(view) {")}` +
      `${fn("function signupBoxes(s) {")}${cut("const signupBoxesBody = ", "\n")}\n${fn("function checkBox(")}${fn("function viewConsent() {")}` +
      `${source.includes("function showNewConsent") ? fn("async function showNewConsent(") : ""}` +
      `${source.includes("function showBehindConsent") ? fn("async function showBehindConsent(") : ""}` +
      `${cut("const blankItem = ", "\n")}\n${fn("function sendToAi() {")}${fn("function draftFromEstimate(")}${fn("function viewMeal() {")}` +
      `${source.includes("function goTab(") ? fn("function goTab(") : ""}${fn("function tabs() {")}${fn("function render() {")}\nreturn { render, sendToAi, go };`,
  );
  const none = () => null;
  const fns = make(
    state, root, fetch, el, { seen() {} }, () => cameras.push("off"), () => cameras.push("on"), none, none, none, () => "2026-12-22",
    () => ({}), none, none, () => null, () => "g", none, none, () => "lunch",
    none, () => "", () => ({ calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }), Number, Math.round, {},
    ...VIEWS.map((v) => () => el("main", { id: v.toLowerCase() }, v)),
  );
  const shown = () => root.kids[0];
  const press = async (label) => {
    const button = find({ kids: root.kids }, (n) => n.tag === "button" && words(n) === label);
    assert.ok(button, `no button "${label}" in: ${root.kids.map(words).join(" | ")}`);
    if (button.attrs.type === "submit") find(shown(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
    else button.attrs.onclick();
    await settle();
  };
  const type = (label, value) => find(find(shown(), (n) => n.tag === "label" && n.kids[0] === label), (n) => n.attrs.oninput).attrs.oninput({ target: { value } });
  const tick = (id) => find(shown(), (n) => n.attrs.id === id).attrs.onchange({ target: { checked: true } });
  return { ...fns, sent, cameras, shown, press, type, tick, state };
}

const ANN = { id: 1, name: "Ann", role: "user", needs_consent: false, ai: { left: 3 } };
const ASKED = { ...ANN, needs_consent: true, ai: { left: 2 } };
const ESTIMATE = { is_food: true, title: "Eggs on toast", items: [{ name: "Eggs", portion: "2", grams: 122, calories: 182, protein_g: 12, carbs_g: 2, fat_g: 14 }], confidence: "high", notes: "" };
const signedIn = (more = {}) => ({
  user: ANN, view: "today", day: "2026-12-22", dayData: null, compose: null, draft: null, slot: "lunch", error: "", busy: "", notice: null, deleting: null, mailLink: null,
  consentForm: null, behindConsent: "", weightForm: null, usage: null, config: { consent: { version: HEALTH_CONSENT.version, text: HEALTH_CONSENT.text } }, ...more,
});
/** The server from the moment the consent's wording changed: every account is asked again until it agrees. */
function changedConsent() {
  let user = ASKED;
  return (method, url, body) => {
    if (url === "/api/analyze") return [200, { estimate: ESTIMATE }];
    if (url === "/api/me") return [200, { user }];
    if (url === "/api/me/consent") return [200, { user: (user = { ...user, needs_consent: false }) }];
    if (url === "/api/meals") return [201, { id: 1, photos_removed: 0 }];
    if (url === "/api/config") return [200, { consent: { version: HEALTH_CONSENT.version, text: HEALTH_CONSENT.text } }];
    return [200, { weights: [], meals: [] }];
  };
}
async function agree(p) {
  assert.match(words(p.shown()), /^Before you go on/);
  p.tick("adult");
  p.tick("health-consent");
  await p.press("Agree and go on");
}

test("an estimate that comes back to \"Before you go on\" is there once the person agrees, and saves with their edits", async () => {
  const p = page(signedIn({ view: "compose", compose: { image: "data:photo", thumb: "data:thumb", text: "with butter", weight: { value: "", unit: "g" } } }), changedConsent());
  await p.sendToAi();
  // Asked, and nothing of the meal can be saved from here.
  assert.match(words(p.shown()), /^Before you go on/);
  assert.equal(find(p.shown(), (n) => words(n) === "Save meal"), null);
  // To Settings and back by the tabs, as a person who wants to look first may go: still asked, nothing lost.
  await p.press("Settings");
  assert.equal(p.shown().attrs.id, "settings");
  await p.press("Today");
  await agree(p);

  assert.match(words(p.shown()), /Check the estimate/);
  assert.equal(p.state.draft.image, "data:photo");
  p.type("Meal name", "Eggs, no toast");
  await p.press("Save meal");
  const [method, url, meal] = p.sent.at(-2);
  assert.deepEqual([method, url, meal.title, meal.note, meal.thumb, meal.slot], ["POST", "/api/meals", "Eggs, no toast", "with butter", "data:thumb", "lunch"]);
  assert.equal(p.shown().attrs.id, "today");
});

test("asking the AI again about an edited meal and then agreeing keeps the words and the photo", async () => {
  const p = page(signedIn({ view: "compose", compose: { image: "data:photo", thumb: "data:thumb", text: "", weight: { value: "", unit: "g" } } }), changedConsent());
  p.state.user = { ...ANN, ai: null }; // not asked again after the first
  await p.sendToAi();
  p.state.user = ANN;
  find(p.shown(), (n) => n.tag === "textarea").attrs.oninput({ target: { value: "no butter" } });
  await p.press("Ask the AI again");
  await agree(p);
  assert.match(words(p.shown()), /Check the estimate/);
  assert.equal(p.state.draft.note, "no butter");
  assert.equal(p.state.draft.image, "data:photo");
});

test("an AI refusal said as the consent comes up is still said once the person agrees, by whatever way", async () => {
  const no = "The AI declined to estimate that. You can enter the meal by hand.";
  for (const way of [[], ["Settings", "Today"], ["refused"]]) {
    const now = changedConsent();
    let refusals = way[0] === "refused" ? 1 : 0;
    const p = page(
      signedIn({ view: "compose", compose: { image: "data:photo", thumb: "data:thumb", text: "", weight: { value: "", unit: "g" } } }),
      (method, url, body) =>
        url === "/api/analyze" ? [422, { error: no }] : url === "/api/me/consent" && refusals-- > 0 ? [400, { error: "Tick the box." }] : now(method, url, body),
    );
    await p.sendToAi();
    assert.match(words(p.shown()), /^Before you go on/);
    if (way[0] === "refused") {
      await agree(p);
      assert.equal(p.state.error, "Tick the box.");
    } else {
      for (const tab of way) await p.press(tab);
    }
    await agree(p);
    assert.equal(p.shown().attrs.id, "compose", way.join());
    assert.equal(p.state.error, no, way.join());
  }
});

test("whatever view the consent stands in front of is the one agreeing goes back to, with what it holds", async () => {
  for (const view of ["today", "compose", "again", "finish", "scan", "question", "product", "label", "weight"]) {
    for (const way of [[], ["Today"], ["Weight"], ["Settings", "Today"], ["Settings", "Weight"]]) {
      // From Today, Weight's tab goes to Weight, as from Weight Today's does.
      const ends = ["today", "weight"].includes(view) && way.length ? way.at(-1).toLowerCase() : view;
      const typed = { day: "2026-12-21", weight: "181.5" };
      const p = page(signedIn({ view, user: ASKED, weightForm: typed }), changedConsent());
      p.render();
      for (const tab of way) await p.press(tab);
      await agree(p);
      const where = `${view}, by ${way.join(" and ") || "agreeing at once"}`;
      assert.equal(p.shown().attrs.id, ends, where);
      if (view === "weight" && ends === "weight") assert.equal(p.state.weightForm, typed, `${where}: the weight typed`);
      assert.equal(p.cameras.at(-1), ends === "scan" ? "on" : "off", `${where}: the camera`);
      assert.equal(p.state.behindConsent, "", where);
    }
  }
});

test("a wording changed since the page loaded is shown in place, not by a reload that would lose the meal", async () => {
  const now = changedConsent();
  let config = [200, { consent: { version: HEALTH_CONSENT.version, text: HEALTH_CONSENT.text } }];
  const refusal = "The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box.";
  const p = page(
    signedIn({ view: "meal", user: ASKED, draft: { id: 7, title: "Soup", items: [], note: "" }, config: { consent: { version: "2026-12-06", text: "Older words." } } }),
    (method, url, body) =>
      url === "/api/me/consent" && body.consent_version !== HEALTH_CONSENT.version ? [409, { error: refusal }] : url === "/api/config" ? config : now(method, url, body),
  );
  p.render();
  const good = config;
  config = [503, { error: "busy" }];
  await agree(p);
  assert.match(words(p.shown()), /the page could not check it\. Check your connection, then try again\./);
  config = good;
  await p.press("Agree and go on");
  assert.match(words(p.shown()), /has changed since this screen opened\. Read it again, and tick the box if you agree\./);
  assert.ok(words(p.shown()).includes(HEALTH_CONSENT.text), "the words in force are shown");
  assert.equal(p.state.consentForm.consent, false);
  assert.equal(p.state.consentForm.adult, true);
  await agree(p);
  assert.match(words(p.shown()), /Edit meal/);
  assert.equal(p.state.draft.title, "Soup");
});

test("a load that failed before the consent was asked is not said over the page that loads after agreeing", async () => {
  for (const [view, url] of [["today", "/api/days/"], ["weight", "/api/weights"]]) {
    const now = changedConsent();
    let failures = 1;
    const p = page(signedIn({ view, user: ASKED }), (method, path, body) =>
      path.startsWith(url) && failures-- > 0 ? [503, { error: "The server is busy." }] : now(method, path, body),
    );
    p.go(view);
    await settle();
    assert.equal(p.state.error, "The server is busy.", view);
    await agree(p);
    assert.equal(p.shown().attrs.id, view);
    assert.equal(p.state.error, "", view);
  }
});

test("a consent agreed to on another device, heard of while Settings is open, still leaves the way back", async () => {
  for (const view of ["compose", "meal", "again", "finish", "scan", "question", "product", "label", "weight"]) {
    for (const tab of view === "weight" ? ["Weight"] : ["Today", "Weight"]) {
      const typed = { day: "2026-12-21", weight: "181.5" };
      const draft = { id: 7, title: "Soup", items: [], note: "" };
      const p = page(signedIn({ view, user: ASKED, weightForm: typed, draft, error: "The AI declined." }), changedConsent());
      p.render();
      await p.press("Settings");
      // A save in Settings answers with the account as it now stands, agreed to elsewhere.
      p.state.user = ANN;
      p.render();
      await p.press(tab);
      const where = `${view}, by Settings and ${tab}`;
      assert.equal(p.state.view, view, where);
      if (view === "meal") assert.match(words(p.shown()), /Edit meal/, where);
      else assert.equal(p.shown().attrs.id, view, where);
      assert.equal(p.state.weightForm, typed, `${where}: the weight typed`);
      assert.equal(p.state.draft, draft, `${where}: the meal`);
      assert.equal(p.state.error, view === "weight" ? "" : "The AI declined.", where);
      assert.equal(p.cameras.at(-1), view === "scan" ? "on" : "off", `${where}: the camera`);
      assert.equal(p.state.behindConsent, "", where);
    }
  }
});

test("a view held past the consent is given back once, not again after the person has left it", async () => {
  const p = page(signedIn({ view: "compose", user: ASKED }), changedConsent());
  p.render();
  await p.press("Settings");
  await p.press("Today");
  await agree(p);
  p.go("today");
  await settle();
  await p.press("Weight");
  await p.press("Today");
  assert.equal(p.shown().attrs.id, "today");
});
