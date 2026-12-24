// The page's side of open sign-up (issue #65), the 18-or-older box (#114) and the consent to the
// collection of health data (#260): which fields the sign-up screens draw, what they send, and which
// views "Before you go on" stands in front of. The page runs only in a browser, so its functions
// are cut out of public/app.js and run here as they are, with stand-ins for the DOM and the server.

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

/** An element as the stand-in for `h()` makes it: enough to find a field or form and use it. */
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat(), value: attrs?.value ?? "" });
/** Every element in a tree that `test` picks. */
function findAll(node, test, found = []) {
  if (!node || typeof node !== "object") return found;
  if (test(node)) found.push(node);
  for (const kid of node.kids ?? []) findAll(kid, test, found);
  return found;
}
const byId = (tree, id) => findAll(tree, (n) => n.attrs.id === id)[0] ?? null;

/** viewAuth, viewSignup and viewConsent, with what they send kept in `sent`. */
function page(state) {
  const sent = [];
  const make = new Function(
    "state", "h", "api", "run", "render", "loadDay", "loadWeights", "beginAccount", "heldAdTag", "forgetAdTag", "viewForgot", "googleButton", "startCheck",
    `${cut("function viewAuth() {", "\n/** Google's own mark")}\n${cut("const noEmailWarning = ", "\n/** Said where the AI would be")}\n` +
      `${cut("function viewSignup() {", "\n}\n")}\n}\nreturn { viewAuth, viewSignup, viewConsent };`,
  );
  const api = async (method, url, body) => {
    sent.push({ method, url, body });
    return { user: { id: 1, name: "Ann" } };
  };
  const fns = make(state, el, api, (text, fn) => fn(), () => {}, async () => {}, async () => {}, (user) => (state.user = user), () => null, () => {}, () => null, (tag, text) => el(tag, {}, text), Promise.resolve());
  return { ...fns, sent };
}
const signedOut = (signup, more = {}) => ({
  authMode: "register", authName: "Ann", authPassword: "longenough", authCode: "pancakes", authEmail: "", authBoxes: null,
  config: { google: true, mail: false, signup, consent: HEALTH_CONSENT }, signup: { email: "ann@example.com", name: "Ann", code: "pancakes" },
  error: "", goodbye: "", ...more,
});
const tick = (tree, id) => byId(tree, id).attrs.onchange({ target: { checked: true } });
const submit = async (tree) => {
  await findAll(tree, (n) => n.tag === "form")[0].attrs.onsubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
};

test("the invite code field is drawn only while sign-up is not open, on both sign-up screens, and sent only then", async () => {
  for (const signup of ["invite", "closed", "open"]) {
    const asked = signup !== "open";
    for (const screen of ["viewAuth", "viewSignup"]) {
      const p = page(signedOut(signup));
      const tree = p[screen]();
      assert.equal(Boolean(byId(tree, "family-code")), asked, `${screen}, ${signup}`);
      // Both boxes, each required, the consent with the server's own words.
      for (const id of ["adult", "health-consent"]) assert.equal(byId(tree, id)?.attrs.required, true, `${screen}, ${signup}: ${id}`);
      assert.ok(findAll(tree, (n) => n.kids.includes(HEALTH_CONSENT.text)).length, "the consent's words are the server's");
      tick(tree, "adult");
      tick(tree, "health-consent");
      await submit(p[screen]());
      const { body } = p.sent.at(-1);
      assert.deepEqual(
        [body.adult, body.health_consent, body.consent_version, "familyCode" in body],
        [true, true, HEALTH_CONSENT.version, asked],
        `${screen}, ${signup}`,
      );
    }
  }
});

test("an unticked box is sent as not ticked, for the server to refuse", async () => {
  const p = page(signedOut("open"));
  await submit(p.viewAuth());
  assert.deepEqual(p.sent.at(-1).body, { name: "Ann", password: "longenough", adult: false, health_consent: false, consent_version: HEALTH_CONSENT.version });
});

test("\"Before you go on\" asks both boxes and sends them to the consent route", async () => {
  const state = { user: { id: 1, needs_consent: true }, view: "today", consentForm: null, config: { consent: HEALTH_CONSENT }, error: "" };
  const p = page(state);
  const tree = p.viewConsent();
  for (const id of ["adult", "health-consent"]) assert.equal(byId(tree, id)?.attrs.required, true, id);
  tick(tree, "adult");
  tick(tree, "health-consent");
  await submit(p.viewConsent());
  assert.deepEqual(p.sent, [{ method: "POST", url: "/api/me/consent", body: { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version } }]);
  assert.equal(state.consentForm, null);
});

test("an account that has not agreed sees \"Before you go on\" in front of every view but Settings", () => {
  const views = ["Today", "Compose", "Meal", "Again", "Finish", "Scan", "Question", "Product", "Label", "Weight", "Settings"];
  const names = views.map((v) => `view${v}`);
  const root = { replaceChildren: (...kids) => (root.kids = kids) };
  const make = new Function(
    "state", "root", "h", "stopCamera", "tabs", "viewMailLink", "viewConsent", "viewSignup", "viewAuth", ...names,
    `${cut("function render() {", "\n}\n")}\n}\nreturn render;`,
  );
  const state = { user: null, view: "today", mailLink: null, signup: null, busy: "" };
  const render = make(state, root, el, () => {}, () => "tabs", () => "link", () => "consent", () => "signup", () => "auth", ...names.map((n) => () => n));
  // An account with no consent at all, and one that agreed to an older wording: both are asked.
  const older = { at: "2026-01-01 09:00:00", version: "2026-01-01" };
  for (const health_consent of [null, older]) {
    for (const view of ["today", "compose", "meal", "again", "finish", "scan", "question", "product", "label", "weight", "settings"]) {
      Object.assign(state, { view, user: { id: 1, needs_consent: true, health_consent } });
      render();
      const own = `view${view[0].toUpperCase()}${view.slice(1)}`;
      assert.equal(root.kids[0], view === "settings" ? own : "consent", `${view}, consent ${JSON.stringify(health_consent)}`);
      assert.equal(root.kids[1], "tabs", `${view}: the tabs stay, so Settings can be reached`);
      Object.assign(state.user, { needs_consent: false, health_consent: { at: "2026-12-06 12:00:00", version: HEALTH_CONSENT.version } });
      render();
      assert.equal(root.kids[0], own, `${view}, once agreed`);
    }
  }
});
