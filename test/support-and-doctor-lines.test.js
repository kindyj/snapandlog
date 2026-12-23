// Settings' "Contact support" card, and the lines beside the calculated goal that name its equation and
// say to ask a doctor: on the website, and in the same words in the iPhone app.
//
// The page runs only in a browser, so viewSettings and supportCard are cut out of public/app.js and run
// with stand-ins, as test/account-rename.test.js does with the name card.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const page = read("public/app.js");
function cut(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return page.slice(start, end);
}
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat().filter((k) => k !== false && k != null), replaceChildren() {} });
function findAll(node, pick, found = []) {
  if (!node || typeof node !== "object") return found;
  if (pick(node)) found.push(node);
  for (const kid of node.kids) findAll(kid, pick, found);
  return found;
}
/** The texts of a tree, in the order they are read. */
const texts = (node) => (typeof node === "string" ? [node] : node.kids.flatMap(texts));

const OTHER_CARDS = ["proteinCard", "appearanceCard", "nameCard", "signInCard", "emailCard", "feedbackCard", "deleteAccountCard", "legalLinks"];
function settings(mode) {
  const state = { user: { name: "Ann" }, planForm: { mode, feet: "", inches: "", pace_pct: 0.5 } };
  const make = new Function(
    "state", "h", "suggestedGoalWeights", "localDay", "render", "ACTIVITY_LEVELS", "PACES", ...OTHER_CARDS,
    `${cut("function viewSettings() {", "\n}\n")}\n}\n${cut("const SUPPORT_EMAIL = ", "\n}\n")}\n}\nreturn viewSettings;`,
  );
  return make(state, el, () => [], () => "2026-12-23", () => {}, [], [], ...OTHER_CARDS.map((name) => () => el(name, {})))();
}

const SUPPORT = ["Contact support", "For help with the app, send an email to this address:", "support@snapandlog.com"];
const DOCTOR =
  "This is not medical advice: talk to a doctor or dietitian before you change how you eat, above all if you are pregnant or breastfeeding, " +
  "have or have had an eating disorder, have diabetes or another condition that food affects, or take a medicine that diet affects.";
const EQUATION = "What you burn is estimated with the Mifflin-St Jeor equation, from your weight, height, age and sex, times a factor for your activity.";
const SOURCE = "Source: Mifflin and others, American Journal of Clinical Nutrition, 1990";
const PAPER = "https://pubmed.ncbi.nlm.nih.gov/2305711/";

test("Settings shows the support address as a mail link, under the feedback card", () => {
  const tree = settings("fixed");
  const after = tree.kids[tree.kids.findIndex((kid) => kid.tag === "feedbackCard") + 1];
  assert.deepEqual(texts(after), SUPPORT);
  assert.deepEqual(findAll(after, (n) => n.tag === "a").map((a) => a.attrs.href), ["mailto:support@snapandlog.com"]);
});

test("the calculated goal's form says to ask a doctor, and a number I choose does not", () => {
  assert.equal(texts(settings("plan")).filter((t) => t === DOCTOR).length, 1);
  assert.ok(!texts(settings("fixed")).includes(DOCTOR));
});

test("the calculated goal's form names its equation and links the paper in a new tab, and a number I choose does not", () => {
  const plan = settings("plan");
  const line = findAll(plan, (n) => n.tag === "p" && texts(n).join("") === `${EQUATION} ${SOURCE}`);
  assert.equal(line.length, 1);
  assert.deepEqual(findAll(line[0], (n) => n.tag === "a").map((a) => a.attrs), [{ href: PAPER, target: "_blank", rel: "noopener" }]);
  assert.doesNotMatch(texts(settings("fixed")).join(" "), /Mifflin/);
});

test("the iPhone app says them all in the page's words", () => {
  const core = "ios/Packages/SnapLogCore/Sources/SnapLogCore";
  const contact = read(`${core}/SupportContact.swift`);
  for (const words of SUPPORT) assert.ok(contact.includes(`"${words}"`), `SupportContact.swift lacks: ${words}`);
  const line = /doctorLine = "([^"]*)"\n\s*\+ "([^"]*)"/.exec(read(`${core}/CalorieGoal.swift`));
  assert.equal(line && line[1] + line[2], DOCTOR);
  const goal = read(`${core}/CalorieGoal.swift`);
  for (const words of [`equationLine = "${EQUATION}"`, `equationSource = "${SOURCE}"`, `equationLink = URL(string: "${PAPER}")!`]) {
    assert.ok(goal.includes(words), `CalorieGoal.swift lacks: ${words}`);
  }
});
