// The page forgets an account when a session ends or another begins in the same tab (review of
// #269): `forgetAccountData` in public/app.js clears every slot of `state` that holds anything of an
// account's, and an answer to a request sent before it is thrown away when it arrives. The page
// runs only in a browser, so its functions are cut out of its source and run here as they are.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function cut(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in public/app.js`);
  return source.slice(start, end);
}

// The slots kept when the page forgets an account, each for its reason. Any other slot is cleared.
const KEPT = {
  authMode: "whether the sign-in screen offers Sign in or Create account",
  authName: "the user name typed on this device's sign-in screen, kept as a browser keeps a form's user name",
  config: "what the server offers before anyone has signed in",
  goodbye: "said on the sign-in screen once an account is deleted or its password reset, set just after forgetting it",
  mailLink: "a link from an email, opened: it names its own account, whoever is signed in, and the start-up code may forget an account while it is looked up",
  busy: "the overlay, which run() puts up and takes down around whatever it runs",
};

test("every slot of the page's state is forgotten with the account, or kept for a reason", () => {
  const slots = [...cut("const state = {", "\n};\n").matchAll(/^ {2}([a-zA-Z]+):/gm)].map((m) => m[1]);
  const forget = cut("function forgetAccountData() {", "\n}\n");
  const cleared = [...forget.slice(forget.indexOf("Object.assign")).matchAll(/\b([a-zA-Z]+):/g)].map((m) => m[1]);
  // Every slot the page uses is in the state object, so the list below is the whole of it.
  for (const used of new Set([...source.matchAll(/\bstate\.([a-zA-Z]+)/g)].map((m) => m[1]))) {
    assert.ok(slots.includes(used), `state.${used} is used, so it is listed in the state object`);
  }
  for (const slot of slots) {
    assert.ok(cleared.includes(slot) !== Object.hasOwn(KEPT, slot), `${slot}: either forgotten or kept for a reason, not both`);
  }
  for (const slot of cleared) assert.ok(slots.includes(slot), `${slot} is a slot of the state object`);
});

test("the page lets go of a person only by forgetting the account, and forgets it again before the next signs in", () => {
  // No other place sets the user to nobody.
  assert.equal([...source.matchAll(/state\.user = null|\buser: null/g)].length, 2, "only the state object and forgetAccountData");
  // Signing in or up sets the new person through beginAccount, which forgets whatever was there first.
  assert.match(cut("function beginAccount(user) {", "\n}\n"), /forgetAccountData\(\);[^]*state\.user = user;/);
  for (const from of ['await api("POST", register ? "/api/register" : "/api/login", body);', 'await api("POST", "/api/signup",']) {
    const at = source.indexOf(from);
    assert.ok(at >= 0, from);
    assert.match(source.slice(at, at + 400), /beginAccount\((answer\.)?user\);/, from);
  }
  // A 401, a download's 401, signing out, deleting the account, a password reset and a failed start each forget it.
  for (const from of [
    "if (res.status === 401 && state.user", "if (status === 401 && state.user)", 'everywhere ? "/api/logout/all" : "/api/logout"',
    'await api("DELETE", "/api/me"', 'await api("POST", "/api/password/reset"', 'state.user = (await api("GET", "/api/me")).user;\n    if (said)',
  ]) {
    const at = source.indexOf(from);
    assert.ok(at >= 0, from);
    assert.match(source.slice(at, at + 400), /forgetAccountData\(\);/, from);
  }
});

/** An element as the stand-in for `h()` makes it: enough to find a button or form and press it. */
const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs ?? {}, kids: kids.flat(), value: attrs?.value });
/** The first element in a tree that `test` picks. */
function find(node, test) {
  if (!node || typeof node !== "object") return null;
  if (test(node)) return node;
  for (const kid of node.kids ?? []) {
    const found = find(kid, test);
    if (found) return found;
  }
  return null;
}

/**
 * The page's forgetAccountData, api, run, lookUpMailLink, viewMailLink, the sign-in screen
 * (viewAuth), the Google sign-up's second half (viewSignup) and the start-up code (`start`, run
 * when called), with a fetch the test answers by hand. Lou is signed in, unless `user` says otherwise.
 */
function page({ user = { id: 1, name: "Lou" } } = {}) {
  const state = {
    user, view: "weight", day: "2026-12-06", road: { avg_lb: 229.5 }, weights: [{ day: "2026-12-05", weight_lb: 229.5 }],
    specialDates: [{ id: 1, name: "Wedding" }], error: "", busy: "", config: { google: false }, authMode: "login",
  };
  const asked = [];
  const fetch = (url) => new Promise((resolve) => asked.push({ url, answer: (status, body) => resolve({
    ok: status < 400, status, headers: { get: () => null }, json: async () => body,
  }) }));
  const make = new Function(
    "state", "fetch", "render", "versionWatch", "localDay", "closedWeightUi", "h", "go",
    "location", "history", "takeMailLink", "keepAdTag", "heldAdTag", "forgetAdTag",
    "noEmailWarning", "signupBoxes", "legalLinks", "googleButton", "viewForgot",
    `${cut("function forgetAccountData() {", "\n/** Run an action")}\n${cut("async function run(", "\n// ----------")}\n` +
      `${cut("const MAIL_TOKEN = ", 'addEventListener("hashchange"')}\n${cut("function viewMailLink() {", "\n/** Settings: the account's email address")}\n` +
      `${cut("async function loadDay() {", "\n/** What to tell")}\n${cut("function viewAuth() {", "\n/** Google's own mark")}\n` +
      `${cut("const signupBoxesBody = ", "\n")}\n${cut("const AUTH_WORDS = {", "\n\n/** Google has said")}\n` +
      `${cut("function viewSignup() {", "\n/** One line saying")}\n` +
      `const start = ${cut("(async () => {\n  takeMailLink();", "\n})();").slice(1)}\n};\n` +
      "return { forgetAccountData, api, run, lookUpMailLink, viewMailLink, viewAuth, viewSignup, start };",
  );
  const none = () => null;
  const fns = make(
    state, fetch, () => {}, { seen() {} }, () => "2026-12-06", () => ({ passedOpen: false }), el, () => {},
    { search: "", pathname: "/" }, { replaceState() {} }, () => false, () => {}, () => "", () => {},
    none, none, none, none, none,
  );
  return { state, asked, ...fns };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Long enough for every answer already given to be acted on, however many awaits it passes through. */
const settled = async () => {
  for (let i = 0; i < 10; i++) await settle();
};

test("an answer for the account the page has forgotten is thrown away when it arrives", async () => {
  // Lou's road is asked for; Lou signs out and Ana signs in before it comes.
  const p = page();
  const load = p.run("", async () => {
    const d = await p.api("GET", "/api/weights");
    p.state.road = d.road;
    p.state.specialDates = d.special_dates;
  });
  await settle();
  p.forgetAccountData();
  p.state.user = { id: 2, name: "Ana" };
  p.asked[0].answer(200, { road: { avg_lb: 229.5 }, special_dates: [{ id: 1, name: "Wedding" }] });
  await load;
  assert.equal(p.state.road, null, "Lou's road is not drawn for Ana");
  assert.deepEqual(p.state.specialDates, []);
  assert.equal(p.state.error, "", "and nothing is said about it");
  assert.equal(p.state.user.name, "Ana");
});

test("a 401 forgets the account, and an answer still on its way for it is thrown away", async () => {
  const p = page();
  const first = p.run("", async () => {
    p.state.weights = (await p.api("GET", "/api/weights")).weights;
  });
  const second = p.run("", async () => {
    await p.api("PUT", "/api/weights/2026-12-06", { weight_lb: 229 });
  });
  await settle();
  p.asked[1].answer(401, { error: "Please sign in." });
  await second;
  assert.equal(p.state.user, null);
  assert.equal(p.state.road, null);
  assert.deepEqual(p.state.specialDates, []);
  assert.equal(p.state.view, "today");
  assert.equal(p.state.error, "Please sign in.", "the sign-in screen says why");
  p.asked[0].answer(200, { weights: [{ day: "2026-12-05", weight_lb: 229.5 }] });
  await first;
  assert.deepEqual(p.state.weights, [], "the weigh-ins that came after it are not kept");
  assert.equal(p.state.error, "Please sign in.");
});

test("a link from an email still being looked up survives the account being forgotten", async () => {
  // Opened signed out: the start-up code's /api/me fails and it forgets the account while the link
  // is being looked up. The lookup names the link's own account, so its answer is kept.
  const p = page();
  const m = { kind: "reset", token: `${"a".repeat(22)}.${"b".repeat(43)}` };
  p.state.mailLink = m;
  p.lookUpMailLink(m);
  await settle();
  p.forgetAccountData();
  assert.equal(p.state.mailLink, m, "the link is kept");
  p.asked[0].answer(200, { name: "Lou", email: "lou@example.com" });
  await settle();
  await settle();
  assert.deepEqual(m.about, { name: "Lou", email: "lou@example.com" }, "whose account it is, as the server said");
  assert.equal(m.dead, undefined, "not stuck on Checking the link");
});

test("with no account held, forgetting throws nothing away: the sign-in screen's requests keep their answers", async () => {
  // A page never signed in: its start-up check fails and forgets the account while a request is out.
  for (const [method, url] of [["POST", "/api/login"], ["POST", "/api/register"], ["POST", "/api/password/forgot"], ["POST", "/api/signup"], ["GET", "/api/config"]]) {
    const p = page({ user: null });
    const out = p.api(method, url, {});
    await settle();
    p.forgetAccountData();
    p.asked[0].answer(200, { ok: url });
    assert.deepEqual(await out, { ok: url }, `${method} ${url}`);
  }
});

const TOKEN = `${"a".repeat(22)}.${"b".repeat(43)}`;
for (const [held, user] of [["never signed in, the start-up check failing", null], ["signed in, a 401 elsewhere", { id: 1, name: "Lou" }]]) {
  test(`Confirm on a link keeps its answer when the account is forgotten while it is out (${held})`, async () => {
    const p = page({ user });
    const m = { kind: "verify", token: TOKEN, about: { name: "Ana", email: "ana@example.com" } };
    p.state.mailLink = m;
    const confirm = find(p.viewMailLink(), (n) => n.tag === "button" && n.kids.includes("Confirm"));
    const pressed = confirm.attrs.onclick();
    await settle();
    assert.equal(p.asked[0].url, "/api/email/verify");
    p.forgetAccountData(); // the start-up check's 401, or another request's, arrives first
    p.asked[0].answer(200, { email: "ana@example.com" });
    await pressed;
    assert.deepEqual(p.state.mailLink, { kind: "verify", done: true, email: "ana@example.com", name: "Ana" }, "Address confirmed is shown");
    assert.equal(p.state.error, "");
  });

  test(`Save new password on a link keeps its answer when the account is forgotten while it is out (${held})`, async () => {
    const p = page({ user });
    const m = { kind: "reset", token: TOKEN, about: { name: "Ana" }, password: "a new password" };
    p.state.mailLink = m;
    const form = find(p.viewMailLink(), (n) => n.tag === "form");
    form.attrs.onsubmit({ preventDefault() {} }); // starts run() and returns nothing to wait on
    await settle();
    assert.equal(p.asked[0].url, "/api/password/reset");
    p.forgetAccountData();
    p.asked[0].answer(200, { name: "Ana" });
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(p.state.mailLink, null, "the link screen is closed");
    assert.equal(p.state.authName, "Ana", "the sign-in screen is ready for the new password");
    assert.match(p.state.goodbye, /^Your password is changed/);
    assert.equal(p.state.user, null);
  });
}

// A sign-in can overtake the start-up check (issue #272): a link's Continue, Not now or Cancel draws
// the sign-in screen while the start-up's /api/me is still out, sent with whatever session the
// browser held before. Its answer, landing after someone else has signed in, is not theirs.
const LOU = { id: 1, name: "Lou" };
const NIA = { id: 2, name: "Nia" };
const NIA_DAY = { day: "2026-12-06", meals: [{ id: 7, name: "Nia's toast" }] };

/** Signs Nia in from the sign-in screen as it is drawn now, answering the sign-in and her day. */
async function signInNia(p) {
  Object.assign(p.state, { authName: "Nia", authPassword: "nia's password" });
  find(p.viewAuth(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  await settle();
  const login = p.asked.at(-1);
  assert.equal(login.url, "/api/login");
  login.answer(200, { user: NIA });
  await settled();
  const day = p.asked.at(-1);
  assert.equal(day.url, "/api/days/2026-12-06");
  day.answer(200, NIA_DAY);
  await settled();
  assert.equal(p.state.user, NIA);
}

for (const [held, lands] of [
  ["its /api/me answers with Lou's account (a 200)", (p) => p.asked[1].answer(200, { user: LOU })],
  ["its /api/me answers that Lou's session is over (a 401)", (p) => p.asked[1].answer(401, { error: "Please sign in." })],
  ["Lou's day, asked for once its /api/me said Lou", (p) => p.asked[2].answer(200, { day: "2026-12-06", meals: [{ id: 3, name: "Lou's soup" }] })],
]) {
  test(`the start-up check landing after Nia has signed in leaves Nia signed in: ${held} (#272)`, async () => {
    const p = page({ user: null }); // the page just loaded; the browser holds Lou's session
    let started = false;
    p.start().then(() => (started = true));
    await settle();
    assert.equal(p.asked[0].url, "/api/config");
    p.asked[0].answer(200, { google: false });
    await settled();
    assert.equal(p.asked[1].url, "/api/me");
    if (held.startsWith("Lou's day")) {
      p.asked[1].answer(200, { user: LOU });
      await settled();
      assert.equal(p.asked[2].url, "/api/days/2026-12-06");
    }
    const sent = p.asked.length;
    await signInNia(p);
    lands(p);
    await settled();
    assert.equal(p.state.user, NIA, "Nia is still the one signed in");
    assert.equal(p.state.dayData, NIA_DAY, "with her own day");
    assert.equal(p.asked.length, sent + 2, "nothing more is asked after Nia's sign-in and her day");
    assert.equal(p.state.error, "");
    assert.equal(p.state.notice ?? null, null);
    assert.equal(started, true, "the start-up is over");
  });
}

for (const [path, url, submit] of [
  ["signing in", "/api/login", (p) => {
    Object.assign(p.state, { authMode: "login", authName: "Nia", authPassword: "nia's password" });
    find(p.viewAuth(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  }],
  ["creating an account", "/api/register", (p) => {
    Object.assign(p.state, { authMode: "register", authName: "Nia", authPassword: "nia's password", authCode: "the code" });
    find(p.viewAuth(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  }],
  ["the Google sign-up's second half", "/api/signup", (p) => {
    p.state.signup = { name: "Nia", email: "nia@example.com", code: "the code" };
    find(p.viewSignup(), (n) => n.tag === "form").attrs.onsubmit({ preventDefault() {} });
  }],
]) {
  test(`${path} throws away an answer to any request sent before it, though no account was held (#272)`, async () => {
    const p = page({ user: null });
    let before;
    p.api("GET", "/api/me").then((v) => (before = v), (err) => (before = err));
    submit(p);
    await settle();
    assert.equal(p.asked[1].url, url);
    p.asked[1].answer(200, { user: NIA });
    await settled();
    p.asked[2].answer(200, NIA_DAY);
    await settled();
    p.asked[0].answer(200, { user: LOU });
    await settled();
    assert.equal(before?.stale, true, "the answer sent before is stale");
    assert.equal(p.state.user, NIA);
  });
}

test("the start-up's config answering after a sign-in is kept: it holds nothing of an account", async () => {
  const p = page({ user: null });
  p.start();
  await settle();
  assert.equal(p.asked[0].url, "/api/config");
  await signInNia(p);
  p.asked[0].answer(200, { google: true, mail: true });
  await settled();
  assert.deepEqual(p.state.config, { google: true, mail: true });
  // The start-up goes on to its /api/me, sent now with Nia's session.
  assert.equal(p.asked[3].url, "/api/me");
  p.asked[3].answer(200, { user: NIA });
  await settled();
  p.asked[4].answer(200, NIA_DAY);
  await settled();
  assert.deepEqual(p.state.user, NIA);
  assert.equal(p.state.dayData, NIA_DAY);
});
