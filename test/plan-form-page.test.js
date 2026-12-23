// The website's calorie goal form in Settings: its birth year field, and the plan it sends. The page
// runs only in a browser, so viewSettings is cut out of public/app.js and run here with stand-ins, as
// test/account-rename.test.js does with the name card. The iPhone app's form is GoalTests.swift.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return page.slice(start, end);
}
const el = (tag, attrs, ...kids) => ({
  tag, attrs: attrs ?? {}, kids: kids.flat(Infinity).filter((k) => k !== false && k != null), replaceChildren() {},
});
function find(node, pick) {
  if (!node || typeof node !== "object") return null;
  if (pick(node)) return node;
  for (const kid of node.kids) {
    const found = find(kid, pick);
    if (found) return found;
  }
  return null;
}
/** Settings for `user`, on the calculated plan, with what its form sends kept in `sent`. */
function settings(user) {
  const sent = [];
  const state = { user, planForm: null, usage: null, error: "" };
  const api = async (method, url, body) => {
    sent.push([method, url, body]);
    return { user };
  };
  let running = null;
  const nothing = ["proteinCard", "appearanceCard", "nameCard", "signInCard", "emailCard", "feedbackCard", "supportCard", "feedbackReadCard", "adminModuleCard", "deleteAccountCard", "legalLinks", "forgetAccountData", "startDownload"];
  const make = new Function(
    "state", "h", "api", "run", "render", "localDay", ...nothing,
    `${cut("const round1 = ", "\n")}\n${cut("const ACTIVITY_LEVELS = [", "\n// What a download already")}\n${cut("function viewSettings() {", "\n}\n")}\n}\nreturn viewSettings;`,
  );
  const view = make(state, el, api, (_busy, fn) => (running = fn()), () => {}, () => "2026-12-22", ...nothing.map(() => () => null));
  view();
  state.planForm.mode = "plan";
  const field = (tree, label) => find(tree, (n) => n.tag === "label" && n.kids[0] === label)?.kids[1];
  const save = async (tree) => {
    find(tree, (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
    await running;
  };
  return { view, field, save, sent, state };
}
const KIM = {
  name: "Kim", role: "user", calorie_goal: 2000, sex: "female", birth_year: 1985, height_in: 65.5, activity: 1.55, pace_pct: 0.5,
  goal_weight_lb: 150, goal_day: null, plan_start_day: "2026-12-01",
};

test("the plan's form asks for the year of birth, a number from 1900 to this year, and never for the date", async () => {
  const { view, field, save, sent } = settings(KIM);
  const tree = view();
  assert.equal(field(tree, "Birth date"), undefined);
  const { oninput, ...attrs } = field(tree, "Birth year").attrs;
  assert.deepEqual(attrs, {
    value: 1985, type: "number", inputmode: "numeric", min: "1900", max: String(new Date().getFullYear()), step: "1", required: true,
  });
  oninput({ target: { value: "1986" } });
  await save(tree);
  assert.deepEqual(sent, [["PUT", "/api/plan", {
    sex: "female", birth_year: 1986, height_in: 65.5, activity: 1.55, pace_pct: 0.5, goal_weight_lb: 150, start_day: "2026-12-01",
  }]]);
});

test("the birth year is empty for an account that has given none", () => {
  const { view, field } = settings({ ...KIM, birth_year: null, plan_start_day: null });
  assert.equal(field(view(), "Birth year").attrs.value, "");
});
