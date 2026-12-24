// The shortest new password (kindyj/snapandlog#55): the page counts it as the server does, in Unicode
// code points, on sign-up and on the new password from a reset link, and says so before anything is
// sent. The page runs only in a browser, so its two screens are cut out of public/app.js and run here,
// with stand-ins for the DOM and the server. The last test holds the reset route's 2 kb body to the
// figures in docs/limits-and-storage.md.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { createApp } from "../server/app.js";
import { Credentials } from "../server/app-helpers.js";
import { openDb } from "../server/db.js";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return source.slice(start, end);
}
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat(), value: attrs?.value ?? "" });
function find(node, pick) {
  if (!node || typeof node !== "object") return null;
  if (pick(node)) return node;
  for (const kid of node.kids ?? []) {
    const found = find(kid, pick);
    if (found) return found;
  }
  return null;
}

const SENTENCE = "Use at least 8 characters.";

/**
 * One of the two screens with `password` typed into it and its form sent: what reached the server,
 * the password field, and the screen as drawn afterwards.
 */
async function send(screen, password) {
  const sent = [];
  const state = screen === "sign-up"
    ? { authMode: "register", authName: "Ann", authPassword: password, config: { signup: "open", consent: { version: "v", text: "t" } }, error: "" }
    : { mailLink: { kind: "reset", token: "t", password, about: { name: "Ann" } }, user: null, config: {}, error: "" };
  const make = new Function(
    "state", "h", "api", "run", "render", "startCheck", "signupBoxesBody", "signupBoxes", "heldAdTag", "forgetAdTag", "legalLinks",
    "beginAccount", "loadDay", "forgetAccountData", "noEmailWarning", "viewForgot", "googleButton", "go", "accountEpoch",
    `${cut("function viewAuth() {", "\n/** Google's own mark")}\n${cut("function viewMailLink() {", "\n/** Settings: the account's email address")}\n` +
      "return { viewAuth, viewMailLink };",
  );
  const api = async (method, url, body) => {
    sent.push({ method, url, body });
    return { user: { id: 1, name: "Ann" }, name: "Ann" };
  };
  let running = null;
  const nothing = () => null;
  const views = make(
    state, el, api, (_busy, fn) => (running = fn()), nothing, Promise.resolve(), () => ({}), nothing, nothing, nothing, nothing,
    nothing, async () => {}, nothing, nothing, nothing, nothing, nothing, 0,
  );
  const view = screen === "sign-up" ? views.viewAuth : views.viewMailLink;
  const tree = view();
  find(tree, (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  await running;
  const field = find(tree, (n) => n.attrs.type === "password");
  return { sent, field, state, drawn: view };
}

// Six code points and eight UTF-16 units: a field's `minlength="8"` lets it through.
const SHORT = "abcd😀😀";

for (const screen of ["sign-up", "reset link"]) {
  test(`${screen}: six code points in eight UTF-16 units get the page's sentence, and nothing is sent`, async () => {
    assert.deepEqual([[...SHORT].length, SHORT.length], [6, 8]);
    const { sent, state, drawn } = await send(screen, SHORT);
    assert.deepEqual(sent, []);
    assert.equal(state.error, SENTENCE);
    const shown = drawn();
    assert.ok(find(shown, (n) => n.attrs.class === "error" && n.kids.includes(SENTENCE)), "the sentence is on the screen");
    assert.equal(find(shown, (n) => n.attrs.type === "password").value, SHORT, "what was typed stays in the field");
  });

  test(`${screen}: the page sends a password exactly when the server's minimum takes it`, async () => {
    const passwords = [
      "a".repeat(7), "a".repeat(8), SHORT, "a".repeat(6) + "😀", "a".repeat(7) + "😀", "😀".repeat(7), "😀".repeat(8),
      "e\u0301".repeat(3), "e\u0301".repeat(4), "\ud83d".repeat(7), "\ud83d".repeat(8), " ".repeat(7), " ".repeat(8),
    ];
    for (const password of passwords) {
      const taken = Credentials.shape.password.safeParse(password).success;
      const { sent, field } = await send(screen, password);
      assert.equal(sent.length, taken ? 1 : 0, JSON.stringify(password));
      // The browser's own minimum counts UTF-16 units, so the field must not carry one.
      assert.equal(field.attrs.minlength, undefined);
    }
  });
}

test("signing in holds no password back for its length", async () => {
  const sent = [];
  const state = { authMode: "login", authName: "Ann", authPassword: "abc", config: { signup: "open" }, error: "" };
  const viewAuth = new Function(
    "state", "h", "api", "run", "render", "startCheck", "heldAdTag", "beginAccount", "loadDay", "legalLinks",
    `${cut("function viewAuth() {", "\n/** Google's own mark")}\nreturn viewAuth;`,
  )(state, el, async (...call) => (sent.push(call), { user: {} }), (_busy, fn) => fn(), () => {}, Promise.resolve(), () => null, () => {}, async () => {}, () => null);
  find(viewAuth(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 1);
});

test("the reset route's 2 kb body: the sizes of the longest password, sent as a browser sends it and all in escapes", async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes",
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  // A link's token has this shape and length.
  const token = "a".repeat(22) + "." + "b".repeat(43);
  const asSent = (password) => JSON.stringify({ token, password });
  const inEscapes = (password) =>
    `{"token":"${token}","password":"${password.split("").map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join("")}"}`;
  try {
    for (const [what, body, bytes, status] of [
      ["200 emoji, as sent", asSent("😀".repeat(200)), 892, 400],
      ["200 control characters, as sent", asSent("\u0001".repeat(200)), 1292, 400],
      ["200 lone surrogates, as sent", asSent("\ud83d".repeat(200)), 1292, 400],
      ["200 letters, in escapes", inEscapes("a".repeat(200)), 1292, 400],
      ["200 emoji, in escapes", inEscapes("😀".repeat(200)), 2492, 413],
    ]) {
      assert.equal(Buffer.byteLength(body), bytes, what);
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/password/reset`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
      });
      // 400 is the answer to a dead link: the body was read and the password's length taken.
      assert.equal(res.status, status, what);
      if (status === 400) assert.doesNotMatch((await res.json()).error, /^password:/, what);
    }
  } finally {
    server.close();
  }
});
