// One step of the iPhone check (issues #144 and #135) against the live site, in Safari on a real
// iPhone. testspec.yml runs it on the AWS Device Farm host, beside the Appium server that drives
// the phone. SNAP_STEP picks the step (see STEPS at the end); README.md says what each does.
//
// Secrets (the invite code, the throwaway account's password) come only from secrets/ inside the
// uploaded package. They are never printed, never written to a file, and never on screen when a
// screenshot is taken: a field that held one is emptied first. df.mjs records no video for a run
// whose package carries a secret (README.md, "Secrets").

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ELEMENT, Session } from "./webdriver.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = "https://snapandlog.com";
const STEP = process.env.SNAP_STEP || "smoke";
const OUT = process.env.DEVICEFARM_LOG_DIR || path.join(here, "out");
const SHOTS = process.env.DEVICEFARM_SCREENSHOT_PATH || OUT;
const APPIUM = process.env.APPIUM_URL || "http://127.0.0.1:4723";
const DEADLINE_MS = 6 * 60_000;

const started = Date.now();
const results = { step: STEP, started: new Date().toISOString(), checks: [] };
let secretInField = false; // true while the invite field may hold the invite code

function note(line) {
  const text = `[+${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`;
  console.log(text);
  fs.appendFileSync(path.join(OUT, "steps.log"), text + "\n");
}

function check(name, ok, detail = "") {
  results.checks.push({ name, ok: Boolean(ok), detail });
  note(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
  return Boolean(ok);
}

function readSecret(name) {
  const file = path.join(here, "secrets", name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null;
}

function account() {
  const text = readSecret("account.json");
  if (!text) throw new Error("the package has no secrets/account.json (pack.mjs --account)");
  return JSON.parse(text);
}

async function shot(s, name) {
  if (secretInField) throw new Error(`refusing screenshot ${name}: the invite field may hold the code`);
  const png = Buffer.from(await s.screenshot(), "base64");
  for (const dir of new Set([SHOTS, OUT])) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.png`), png);
  }
  note(`screenshot ${name}.png`);
}

/** What the page shows: "signin", "in" (signed in, the tabs are there) or "" while it loads. */
const pageState = (s) =>
  s.exec("return document.querySelector('nav.tabs') ? 'in' : document.querySelector('#username') ? 'signin' : ''");

/**
 * A fetch made by Safari itself (so with its cookies), started and then polled: { status, body }.
 * The page hands it back as a JSON string: Appium's remote debugger reads any returned object with
 * a `status` key as an old JSON Wire answer, and a status of 200 became "unknown error".
 */
async function pageFetch(s, url, method = "GET") {
  await s.exec(
    "window.__snapFetch = null;" +
      "fetch(arguments[0], { method: arguments[1], cache: 'no-store', credentials: 'same-origin' })" +
      ".then(async (r) => (window.__snapFetch = JSON.stringify({ status: r.status, body: await r.text() })))" +
      ".catch((e) => (window.__snapFetch = JSON.stringify({ status: 0, body: String(e) })))",
    [url, method],
  );
  return JSON.parse(await s.waitFor(`${method} ${url}`, () => s.exec("return window.__snapFetch"), { timeout: 20_000 }));
}

const byText = (s, tag, text) => s.xpath(`//${tag}[normalize-space()='${text}']`);
const ref = (id) => ({ [ELEMENT]: id });

async function tap(s, id) {
  await s.exec("arguments[0].scrollIntoView({ block: 'center' })", [ref(id)]);
  await s.click(id);
}

/**
 * Finds a button by its text and taps it. The page rebuilds a view when data arrives (Settings
 * does, once its usage loads), which leaves a found element stale, so a stale one is found again.
 */
async function tapText(s, text, tag = "button") {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await tap(s, await byText(s, tag, text));
    } catch (err) {
      if (err.code !== "stale element reference" || attempt === 3) throw err;
      note(`"${text}" was rebuilt under the tap; finding it again`);
    }
  }
}

/** Opens the site and waits for the sign-in screen. Stops if it came up signed in to anyone else. */
async function openSignedOut(s, ownName = null) {
  await s.url(SITE);
  let state = await s.waitFor("the sign-in screen", () => pageState(s));
  if (state === "in") {
    const me = await pageFetch(s, "/api/me");
    const name = me.status === 200 ? JSON.parse(me.body).user?.name : null;
    if (!ownName || name !== ownName) throw new Error("the page came up signed in to an account this test did not make; stopping");
    note("came up signed in to the throwaway account; signing out first");
    await pageFetch(s, "/api/logout", "POST");
    await s.url(SITE);
    state = await s.waitFor("the sign-in screen", () => pageState(s));
  }
  if (state !== "signin") throw new Error(`expected the sign-in screen, found ${state}`);
}

/**
 * Empties a field, types into it, and checks it holds just that (iOS AutoFill could swap a
 * password). The page keeps what was typed in its own state and puts it back on the next screen
 * (the name is still there after an account is deleted), so the field is emptied through an input
 * event, which empties that copy too.
 */
async function fill(s, id, value, secret = false) {
  await s.exec("const el = document.getElementById(arguments[0]); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }))", [id]);
  const el = await s.css(`#${id}`);
  await s.type(el, value, { secret });
  const length = await s.exec("return document.getElementById(arguments[0]).value.length", [id]);
  if (length !== value.length) throw new Error(`#${id} holds ${length} characters after typing ${value.length}`);
}

/** Empties the invite field (and the page's copy of it). Returns false if it still holds something. */
async function clearInviteField(s) {
  const left = await s.exec(
    "const el = document.getElementById('family-code');" +
      "if (!el) return 0;" +
      "el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); return el.value.length",
  );
  if (left === 0) secretInField = false;
  return left === 0;
}

/** Waits for the answer to a sign-in or sign-up: "SIGNED-IN", or the error the form shows. */
const answer = (s) =>
  s.waitFor("the answer", () => s.exec("return document.querySelector('nav.tabs') ? 'SIGNED-IN' : (document.querySelector('form .error')?.textContent || '')"), { timeout: 40_000 });

async function signIn(s, acct) {
  await fill(s, "username", acct.name);
  await fill(s, "password", acct.password, true);
  await tap(s, await s.css("form button[type=submit]"));
  return answer(s);
}

async function openSettings(s) {
  await tapText(s, "Settings");
  // Settings is drawn at once, and again when GET /api/usage answers (run() in public/app.js), which
  // replaces every element. Its "AI estimates this month" card is in the second drawing only.
  await s.waitFor("Settings with its usage", () =>
    s.exec("return [...document.querySelectorAll('strong')].some((e) => e.textContent.trim() === 'AI estimates this month') || !!document.querySelector('.error')"),
  );
}

/** Switches to the phone's own screen (Safari's buttons, sheets, other apps) and saves what is on it. */
async function nativeLook(s, name) {
  await s.context("NATIVE_APP");
  const xml = await s.source();
  fs.writeFileSync(path.join(OUT, `${name}.xml`), xml);
  const labels = [...new Set([...xml.matchAll(/<XCUIElementTypeButton[^>]*?\blabel="([^"]*)"/g)].map((m) => m[1]))];
  note(`native screen ${name}: buttons ${JSON.stringify(labels.slice(0, 50))}`);
  return { xml, labels };
}

async function backToWeb(s) {
  const web = (await s.contexts()).find((c) => c !== "NATIVE_APP");
  if (web) await s.context(web);
  return web;
}

// ---------- steps ----------

async function smoke(s) {
  await openSignedOut(s);
  const title = await s.title();
  check("the page title is Calorie Tracker", title === "Calorie Tracker", title);
  const h1 = await s.text(await s.css("h1"));
  check("the heading is Calorie Tracker", h1 === "Calorie Tracker", h1);
  const submit = await s.text(await s.css("form button[type=submit]"));
  check("the form's button says Sign in", submit === "Sign in", submit);
  check("the name and password fields are there", (await s.exec("return document.getElementById('username').type + ' ' + document.getElementById('password').type")) === "text password");
  check("Create a new account is offered", Boolean(await byText(s, "button", "Create a new account")));
  const google = await s.exec("return document.querySelector('a.google')?.textContent.trim() ?? null");
  check("Sign in with Google is offered", google === "Sign in with Google", String(google));
  const version = await pageFetch(s, "/api/version");
  check("GET /api/version answers from Safari", version.status === 200 && /"commit":"[0-9a-f]{7,40}"/.test(version.body), `${version.status} ${version.body}`);
  const env = await s.exec("return { userAgent: navigator.userAgent, width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio, standalone: navigator.standalone === true }");
  note(`Safari: ${JSON.stringify(env)}`);
  results.safari = env;
  await shot(s, "smoke-sign-in-screen");
}

/** Types the canary (a fake secret, packed as secrets/invite.txt) into sign-up and expects the refusal. */
async function canary(s) {
  const code = readSecret("invite.txt");
  if (!code) throw new Error("the package has no secrets/invite.txt (pack.mjs --invite)");
  const acct = account();
  await openSignedOut(s);
  await tapText(s, "Create a new account");
  await s.waitFor("the invite code field", () => s.css("#family-code"));
  const types = await s.exec("return ['username', 'password', 'family-code'].map((id) => id + '=' + document.getElementById(id).type).join(' ')");
  note(`field types: ${types}`);
  await fill(s, "username", acct.name);
  await fill(s, "password", acct.password, true);
  // A harmless marker first: the screenshot shows how the field displays what is in it, without the secret.
  await fill(s, "family-code", "MARKER-not-a-secret");
  await shot(s, "canary-1-marker-in-invite-field");
  secretInField = true;
  note("SECRET IN FIELD (the invite field holds the canary until SECRET CLEARED)");
  await fill(s, "family-code", code, true);
  await tap(s, await s.css("form button[type=submit]"));
  const said = await answer(s);
  if (!(await clearInviteField(s))) throw new Error("could not empty the invite field");
  note("SECRET CLEARED");
  check("a wrong invite code is refused with the app's message", said === "That invite code is not right.", said);
  await shot(s, "canary-2-refused");
}

/** Makes the throwaway account with the real invite code. Run with video off. */
async function signup(s) {
  const code = readSecret("invite.txt");
  if (!code) throw new Error("the package has no secrets/invite.txt (pack.mjs --invite)");
  const acct = account();
  await openSignedOut(s);
  await tapText(s, "Create a new account");
  await s.waitFor("the invite code field", () => s.css("#family-code"));
  await fill(s, "username", acct.name);
  await fill(s, "password", acct.password, true);
  secretInField = true;
  note("SECRET IN FIELD");
  await fill(s, "family-code", code, true);
  await tap(s, await s.css("form button[type=submit]"));
  const said = await answer(s);
  if (!(await clearInviteField(s))) throw new Error("could not empty the invite field");
  note("SECRET CLEARED");
  if (!check("signed up and reached Today", said === "SIGNED-IN", said === "SIGNED-IN" ? "" : said)) {
    await s.url(SITE); // nothing typed survives a fresh load
    return;
  }
  const me = await pageFetch(s, "/api/me");
  check("GET /api/me names the new account", me.status === 200 && JSON.parse(me.body).user?.name === acct.name, String(me.status));
  await shot(s, "signup-today");
}

/** Check 1 of #135: Settings, "Download my data", and what Safari does with it. */
async function download(s) {
  const acct = account();
  await openSignedOut(s, acct.name);
  const said = await signIn(s, acct);
  if (!check("signed in to the throwaway account", said === "SIGNED-IN", said === "SIGNED-IN" ? "" : said)) return;
  await openSettings(s);
  await s.exec("[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Download my data').scrollIntoView({ block: 'center' })");
  await shot(s, "download-1-before");
  await tapText(s, "Download my data");
  await new Promise((r) => setTimeout(r, 5000));
  await shot(s, "download-2-after-tap");
  // What the page says now (the address, a note under the button), from the web side.
  const page = await s.exec("return { href: location.href, title: document.title, note: [...document.querySelectorAll('.error, .notice')].map((e) => e.textContent.trim()).filter(Boolean), stillSettings: [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Download my data') }").catch((err) => ({ error: err.message }));
  note(`page after the tap: ${JSON.stringify(page)}`);
  results.downloadPage = page;
  // Safari's own screen: a download prompt, a downloads button, or the JSON shown as a page.
  const first = await nativeLook(s, "download-native-1");
  results.nativeButtons1 = first.labels;
  const confirm = first.labels.find((l) => /^download$/i.test(l));
  if (confirm) {
    await s.click(await s.find("-ios predicate string", `type == 'XCUIElementTypeButton' AND label == '${confirm}'`));
    note(`tapped Safari's "${confirm}"`);
    await new Promise((r) => setTimeout(r, 4000));
    await shot(s, "download-3-after-confirm");
    results.nativeButtons2 = (await nativeLook(s, "download-native-2")).labels;
  }
  const named = /snapandlog-export-\d{4}-\d{2}-\d{2}\.json/.exec(first.xml)?.[0] ?? null;
  note(`file name on Safari's screen: ${named}`);
  // Whether the file was saved cannot be seen from here: Device Farm's iPhones refuse to open the
  // Files app ("Unable to launch com.apple.DocumentsApp because it is restricted", 2026-12-06).
  await backToWeb(s).catch(() => {});
}

/** Check 4 of #135, password half: two steps, a wrong password, the right one, then signing in again. Deletes the account. */
async function deleteAccount(s) {
  const acct = account();
  await openSignedOut(s, acct.name);
  const said = await signIn(s, acct);
  if (!check("signed in to the throwaway account", said === "SIGNED-IN", said === "SIGNED-IN" ? "" : said)) return;
  await openSettings(s);
  // Every fetch the page makes from here is recorded, to show the first tap sends nothing.
  await s.exec("window.__snapCalls = []; const real = window.fetch; window.fetch = function (u, o) { window.__snapCalls.push(((o && o.method) || 'GET') + ' ' + String(u)); return real.apply(this, arguments); }");
  await tapText(s, "Delete my account…");
  await s.waitFor("the second step", () => s.css("#delete-password"));
  const calls = await s.exec("return window.__snapCalls");
  check("the first tap only opens the second step and sends nothing", calls.length === 0, JSON.stringify(calls));
  await shot(s, "delete-1-second-step");
  // A wrong password: random, so not a secret.
  await fill(s, "delete-password", `wrong-${Math.random().toString(36).slice(2, 12)}`);
  await tapText(s, "Delete everything for good");
  const wrong = await s.waitFor("the wrong-password answer", () => s.exec("return document.querySelector('#delete-password')?.closest('.card')?.querySelector('.error')?.textContent || ''"), { timeout: 30_000 });
  check("a wrong password says Wrong password.", wrong === "Wrong password.", wrong);
  const still = await pageFetch(s, "/api/me");
  check("after the wrong password the account is still there", still.status === 200 && JSON.parse(still.body).user?.name === acct.name, String(still.status));
  await shot(s, "delete-2-wrong-password");
  // The right password (fill empties the wrong one first).
  await fill(s, "delete-password", acct.password, true);
  await tapText(s, "Delete everything for good");
  await s.waitFor("the sign-in screen", async () => (await pageState(s)) === "signin", { timeout: 40_000 });
  const goodbye = await s.exec("return document.querySelector('.card.notice')?.textContent.trim() ?? ''");
  check("the right password signs out and says the account was deleted", goodbye === "Your account was deleted, with everything in it.", goodbye);
  const gone = await pageFetch(s, "/api/me");
  check("GET /api/me is 401 afterwards", gone.status === 401, String(gone.status));
  await shot(s, "delete-3-deleted");
  // Signing in again with the same name and password.
  const again = await signIn(s, acct);
  check("signing in again says Wrong name or password.", again === "Wrong name or password.", again);
  await shot(s, "delete-4-sign-in-again");
}

const STEPS = { smoke, canary, signup, download, delete: deleteAccount };

// SNAP_STEP may name several steps, comma-separated ("download,delete"), run in that order in one
// session, so they share one job's setup and teardown. A step that fails does not stop the next.
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const names = STEP.split(",").map((n) => n.trim());
  const unknown = names.filter((n) => !STEPS[n]);
  if (unknown.length) throw new Error(`unknown SNAP_STEP ${unknown.join(", ")}; one of ${Object.keys(STEPS).join(", ")}`);
  const deadline = setTimeout(() => {
    note(`deadline of ${DEADLINE_MS / 60_000} minutes reached; stopping`);
    finish(2);
  }, DEADLINE_MS);
  let s;
  try {
    s = await Session.start(APPIUM, { platformName: "iOS", "appium:newCommandTimeout": 120 });
    note(`session started; steps ${names.join(", ")}`);
    await s.timeouts({ pageLoad: 60_000, script: 30_000 }).catch((err) => note(`timeouts not set: ${err.message}`));
    for (const name of names) {
      note(`--- step ${name}`);
      try {
        await STEPS[name](s);
      } catch (err) {
        check(`step ${name} ran to its end`, false, String(err.message).slice(0, 500));
        await failureShot(s, name);
      }
    }
  } catch (err) {
    check("the Appium session started", false, String(err.message).slice(0, 500));
  } finally {
    if (s) await s.quit();
    clearTimeout(deadline);
  }
  finish();
}

/** A screenshot of where a failed step stopped, unless the invite field may still hold the code; then back to Safari. */
async function failureShot(s, name) {
  await s.context("NATIVE_APP").catch(() => {});
  await s.exec("mobile: activateApp", [{ bundleId: "com.apple.mobilesafari" }]).catch(() => {});
  await backToWeb(s).catch(() => {});
  if (secretInField && !(await clearInviteField(s).catch(() => false))) {
    note("no failure screenshot: the invite field may still hold the code");
    return;
  }
  await shot(s, `${name}-failure`).catch((err) => note(`no failure screenshot: ${err.message}`));
}

function finish(code) {
  results.finished = new Date().toISOString();
  results.passed = results.checks.length > 0 && results.checks.every((c) => c.ok);
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(results, null, 2));
  note(results.passed ? "ALL PASSED" : "SOME CHECKS FAILED");
  process.exit(code ?? (results.passed ? 0 : 1));
}

main().catch((err) => {
  console.log(`run.mjs failed: ${err.message}`);
  process.exit(1);
});
