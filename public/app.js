// ---------- dark or light ----------

const APPEARANCE_KEY = "appearance";
const APPEARANCES = [["dark", "Dark"], ["light", "Light"]];
/** The choice made in Settings on this device: dark, whatever the device is set to, until Light is chosen. */
function savedAppearance() {
  try {
    return localStorage.getItem(APPEARANCE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}
/** style.css draws the page by this attribute of the root element. */
function showAppearance(appearance) {
  document.documentElement.dataset.appearance = appearance;
}
// Before anything else, so the first screen is drawn in the look chosen.
showAppearance(savedAppearance());

const root = document.getElementById("app");
// The version of the front end this page was loaded as, written in by the server; every API answer
// carries the server's current one (X-Front-End-Version). When they differ, a deploy has happened
// since this tab opened, and it is running old code against a new server.
const metaContent = (name) => document.querySelector(`meta[name="${name}"]`)?.content ?? "";
const loadedVersion = metaContent("front-end-version");
// A vendored file's address carries its version too, so a browser keeps it for as long as it is the same file.
const vendorUrl = (file, meta) => `/vendor/${file}${/^[\w-]+$/.test(metaContent(meta)) ? `?v=${metaContent(meta)}` : ""}`;

/** Nothing open on the Weight screen: the passed rows, every row ahead, the weigh-in log, the editor. */
function closedWeightUi() {
  return { passedOpen: false, allOpen: false, logOpen: false, editing: false, editError: "" };
}

const state = {
  user: null,
  view: "today", // today | compose | meal | again | finish | scan | product | label | weight | settings
  day: localDay(new Date()),
  dayData: null,
  compose: null, // { image, thumb, text }: what is about to be sent to the AI
  slot: null, // the part of the day a new entry goes in: set when an entry is started, changed by the buttons on every screen that saves one
  draft: null, // the meal being reviewed or edited
  again: null, // { meals, q, picked }: logging a past meal again; `picked` is { meal, total, amount }
  // { kcal, food, found, lookupId, reused, lookups, lookupsMax, filter }: working out how much of a food uses up the
  // calories left. lookupId is the saved lookup `found` came from (a meal saved marks it logged), reused that entry
  // when no AI was asked; lookups the person's saved lookups (null while loading, false if they could not be).
  finish: null,
  scan: null, // { from, typed, camera, message, paused }: the barcode scanner; `from` is "compose" or "finish"
  question: null, // { from, product, offer }: a database's answer for a store's own barcode, asking whether it is theirs
  product: null, // { product, mode, amount, edit }: a scanned product and how much of it was eaten
  label: null, // { barcode, from, labelImage, frontImage, form, store }: photographing the label of an unknown barcode
  weights: [], // the newest 365 weigh-ins
  weighIns: 0, // how many weigh-ins there are in all
  weightSummary: null, // today's 7-day average and, with a plan, the goal weight
  road: null, // the road to the goal (issue #109): where the person stands, and the milestones as rows
  specialDates: [], // the person's special dates: { id, name, day, yearly }
  // What is open on the Weight screen: the passed rows, every row ahead, the weigh-in log, the editor.
  weightUi: closedWeightUi(),
  weightForm: null, // the top row of the Weight screen: { day, weight }
  dateForm: null, // the special date being added or changed: { id, name, day, yearly, error }
  waist: null, // the waist-size projection, once the person has given a waist size
  waistForm: null, // what is typed into the waist-size form, while it is open
  shirt: null, // the same pair for shirt sizes
  shirtForm: null,
  planForm: null, // what is typed on the settings screen
  proteinForm: null, // the protein goal field on the settings screen: { value, error }
  usage: null, // this month's AI estimates and what they cost
  authMode: "login",
  // What is typed on the sign-in screen, kept because the screen is rebuilt while signing in (viewAuth).
  // The name stays after signing out, as a browser keeps a form's user name; the password and code do not.
  authName: "",
  authPassword: "",
  authCode: "",
  authEmail: "", // the optional email address typed when making an account (issue #5)
  authBoxes: null, // { adult, consent }: the two boxes ticked when making an account (issues #114 and #260)
  consentForm: null, // { adult, consent, said }: the boxes on "Before you go on" and the view's own error, for an account that has not agreed (#260)
  behindConsent: "", // the view "Before you go on" stands in front of, kept while Settings is open past it (goTab())
  config: { google: false }, // what the server offers before anyone has signed in
  signup: null, // { email, name, code }: email is always "" (Google's address is not kept); signed in with Google, still owing a name and the invite code
  notice: null, // { text, bad }: what came of linking a Google account (Settings), or of saving a meal (Today)
  feedback: null, // { text, sent, error }: the message being written on the settings screen (issue #101)
  feedbackList: null, // an admin's read of the messages: { messages, next_before, error, deleting }, once asked for (deleting: the place of the one "Delete" was pressed on)
  deleting: null, // { password, error }: the second step of deleting the account, once it is asked for
  mailLink: null, // { kind: "verify" | "reset", token, ... }: a link from an email, opened (issue #5)
  forgot: null, // { email, sent }: the "Forgot password?" screen
  emailForm: null, // { email, password, error, note }: the email address card on the settings screen
  nameForm: null, // { name, password, error, note }: the card that changes the account's name, on the settings screen (#336)
  goodbye: "", // said on the sign-in screen once the account is deleted, or its password reset
  downloadNote: "", // why a download on the settings screen could not start
  error: "",
  busy: "", // non-empty text shows a blocking overlay
};

// ---------- helpers ----------

function localDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function shiftDay(day, n) {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return localDay(d);
}
function dayLabel(day) {
  const today = localDay(new Date());
  if (day === today) return "Today";
  if (day === shiftDay(today, -1)) return "Yesterday";
  return parseDay(day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
// ---------- the parts of the day (issue #204) ----------
// An entry belongs to breakfast, lunch, dinner or snacks, chosen on the phone and sent with it. The
// server never works it out and the AI is never told it. These are pure: no page, no clock of their own.

/** The four, in the order Today shows them: [name the server stores, name the page shows]. */
const SLOTS = [["breakfast", "Breakfast"], ["lunch", "Lunch"], ["dinner", "Dinner"], ["snack", "Snacks"]];
/** The minute of the local day each part of the day ends at: before 10:30 breakfast, to 15:00 lunch, to 21:00 dinner, then snack. The one place these times are. */
const SLOT_ENDS = [["breakfast", 10 * 60 + 30], ["lunch", 15 * 60], ["dinner", 21 * 60]];
/** The group an entry made at this local time starts in. `date` is read in the phone's own zone. */
function slotForTime(date) {
  const minute = date.getHours() * 60 + date.getMinutes();
  return (SLOT_ENDS.find(([, end]) => minute < end) ?? ["snack"])[0];
}
/**
 * The day's entries as groups for Today: Breakfast, Lunch, Dinner and Snacks in that order, each
 * with its calorie total, empty ones included (a heading that starts an entry in it); then, only when
 * there are some, "Earlier entries" for those saved with no group. Nothing is guessed from when an
 * entry was made. `calories` of a meal is worked out by `mealCalories`.
 */
function groupBySlot(meals, mealCalories) {
  const known = new Set(SLOTS.map(([slot]) => slot));
  const group = (slot, label, own) => ({ slot, label, meals: own, calories: own.reduce((sum, m) => sum + mealCalories(m), 0) });
  const groups = SLOTS.map(([slot, label]) => group(slot, label, meals.filter((m) => m.slot === slot)));
  // A group this page does not know (a newer server) is shown with the earlier ones, never lost.
  const earlier = group(null, "Earlier entries", meals.filter((m) => !known.has(m.slot)));
  return earlier.meals.length ? [...groups, earlier] : groups;
}

const round = (n) => Math.round(n);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

// The weight the person gives the AI with a photo: a number and a unit, sent as grams. This is the
// one place a unit is turned into grams; the server takes grams only (at most 20,000).
const WEIGHT_UNITS = [["g", "grams", 1], ["oz", "ounces", 28.349523125], ["lb", "pounds", 453.59237]];
const WEIGHT_MAX_G = 20000;
/** What the weight field holds as grams: null when empty, { grams } when good, { error } when not. */
function weightInGrams(value, unit) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  // Digits with at most one decimal separator, a point or a comma: no sign, exponent or hex.
  if (!/^(\d+[.,]?\d*|[.,]\d+)$/.test(text)) {
    return { error: "The weight must be a plain number like 350 or 12.5. Leave it empty if you did not weigh it." };
  }
  const factor = WEIGHT_UNITS.find((u) => u[0] === unit)?.[2];
  const grams = round2(Number(text.replace(",", ".")) * factor);
  // The same test as the server's, after the same rounding to two places.
  if (!factor || !Number.isFinite(grams) || grams <= 0 || grams > WEIGHT_MAX_G) {
    return { error: "The weight of the food must be more than 0 and at most 20,000 grams (about 705 oz or 44 lb). Leave it empty if you did not weigh it." };
  }
  return { grams };
}
/** A line saying so when the foods' weights are far from the weight given; "" when near or when there is none. */
function weightMismatch(weightG, items) {
  // Only when every food has a weight: a sum over some of them would be wrong.
  if (!items.length || !items.every((it) => num(it.grams) > 0)) return "";
  const sum = items.reduce((s, it) => s + num(it.grams), 0);
  if (!(weightG > 0) || Math.abs(sum - weightG) <= weightG * 0.1) return "";
  return `You gave ${round1(weightG)} g, and the foods below add up to ${round1(sum)} g. The AI's numbers are as it gave them; change the weights if they are off.`;
}
function totals(items) {
  const t = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
  for (const it of items) for (const k in t) t[k] += num(it[k]);
  return t;
}

/** Build a DOM element. Text always goes in as text nodes, never as HTML. */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    // Not a style attribute: the page's Content-Security-Policy blocks those (style-src has no
    // 'unsafe-inline'), and a blocked width would show the calorie bar full.
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

/**
 * A meal photo's address, or null when the meal has none. It always carries the photo's tag
 * (thumb_v): a meal's id can be given out again, and a browser shows the image it already has
 * for an address without asking, so an address of the id alone could show another photo.
 * Build no thumbnail address any other way (a test checks).
 */
const thumbUrl = (m) => (m.thumb_v ? `/api/meals/${m.id}/thumb?v=${encodeURIComponent(m.thumb_v)}` : null);

// ---------- the new-version notice (issues #137, #211) ----------

/**
 * Knows whether this page is out of date, and says so once. The server's version arrives two ways:
 * on every /api answer (`seen`, from api()) and from `check`, which asks GET /api/version when the
 * page comes back to the front, because a screen that makes no API call (the scanner) would never
 * hear of a deploy. It never reloads by itself: that could lose a meal being typed. The parts that
 * touch the browser are passed in, so test/stale-page.test.js runs this as it is.
 */
const VERSION_ASK_MS = 10 * 1000; // the longest a check may be out
function makeVersionWatch({ loaded, now, ask, show, interval = 5 * 60 * 1000, retry = 30 * 1000, bound = VERSION_ASK_MS }) {
  let stale = false;
  let out = null; // the ask in flight, { at }
  let last = now(); // when the last ask began (or failed), or the page loaded: it is the newest version there was
  let next = last + interval;
  const seen = (served) => {
    if (served && loaded && served !== loaded && !stale) {
      stale = true;
      show();
    }
  };
  // Asks at most once per `interval` (after a failed ask, once per `retry`), not while an ask is out,
  // and not at all once the notice is up. A failure of any kind is silent. Two things never block it
  // for good: an ask that has been out longer than `bound` by this clock is given up on (a phone
  // suspended mid-request, a half-open socket), and a clock set back counts the wait as over.
  async function check() {
    if (stale || !loaded) return;
    const t = now();
    if (out) {
      if (t >= out.at && t - out.at < bound) return;
    } else if (t >= last && t < next) {
      return;
    }
    const mine = (out = { at: t });
    last = t;
    next = t + interval;
    try {
      seen(await ask());
    } catch {
      if (out === mine) {
        last = now();
        next = last + retry;
      }
    } finally {
      if (out === mine) out = null;
    }
  }
  return { seen, check };
}

/** The server's front-end version from the cheapest answer that carries it, or null (offline, 401, 5xx). */
async function askServerVersion() {
  // Cut off after VERSION_ASK_MS, so a request that never answers ends as a failure. A timer from
  // AbortController, not AbortSignal.timeout, which older phones lack. It runs only while a request is out.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), VERSION_ASK_MS);
  try {
    // Same address for everyone, signed in or not: it needs no sign-in and is not part of any sign-in throttle.
    const res = await fetch("/api/version", { cache: "no-store", credentials: "omit", signal: stop.signal });
    return res.ok ? res.headers.get("X-Front-End-Version") : null;
  } finally {
    clearTimeout(timer);
  }
}

const versionWatch = makeVersionWatch({
  loaded: loadedVersion,
  now: () => Date.now(),
  ask: askServerVersion,
  // Beside the app, not in it: no re-render, so nothing being typed is touched.
  show: () => root.before(h("div", { class: "notice stale" }, "A new version is available. ", h("button", { class: "link", onclick: () => location.reload() }, "Reload"))),
});
// Coming back to the front: the app switched to again, the tab shown again, a page restored from the
// back-forward cache. Nothing runs while the page is hidden, and there is no timer.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") versionWatch.check();
});
window.addEventListener("pageshow", () => versionWatch.check());

// ---------- end of the new-version notice ----------

/**
 * Forget everything the page holds of the account signed in: what was loaded, what was being typed,
 * what is open. Called when a session ends (a 401, signing out, deleting the account) and when one
 * begins (signing in or up), so nothing of one account is ever drawn for the next in the same tab.
 * A new slot of `state` that holds anything of an account's is cleared here too. When an account
 * was held, an answer to a request sent before this is thrown away when it arrives (`accountEpoch`
 * in `api`). With none held (a page that was never signed in whose start-up check fails), nothing
 * is thrown away here: a request sent from the sign-in screen and still out (such as "Forgot
 * password?") keeps its answer. A sign-in or creating an account waits for the start-up check
 * (`startCheck`), so it is never out while that check fails, and either moves the generation in
 * any case (`beginAccount`). A link from an email (`mailLink`) is kept: it names its own account,
 * whoever is signed in.
 */
function forgetAccountData() {
  if (state.user) accountEpoch += 1;
  adminModule?.forget?.(); // what the admin screen loaded (issue #65)
  Object.assign(state, {
    user: null, view: "today", day: localDay(new Date()), dayData: null, compose: null, slot: null, draft: null, again: null,
    finish: null, scan: null, question: null, product: null, label: null,
    weights: [], weighIns: 0, weightSummary: null, road: null, specialDates: [], weightUi: closedWeightUi(), weightForm: null,
    dateForm: null, waist: null, waistForm: null, shirt: null, shirtForm: null, planForm: null, proteinForm: null, usage: null,
    notice: null, feedback: null, feedbackList: null, deleting: null, downloadNote: "", error: "",
    signup: null, authPassword: "", authCode: "", authEmail: "", authBoxes: null, consentForm: null, behindConsent: "", forgot: null, emailForm: null,
    nameForm: null,
  });
}
/**
 * The account that has just signed in or up takes the page, in place of whatever it held. The
 * generation moves even when no account was held: a request sent before this went with the session
 * the browser had then, so its answer is not this account's. The start-up's `/api/me` is answered
 * before a sign-in is sent (`startCheck`), but what the start-up asks next is not: once it says
 * Lou, Lou's day may still be out when Nia signs in (issue #272).
 */
function beginAccount(user) {
  forgetAccountData();
  accountEpoch += 1;
  state.user = user;
}
/**
 * Settles when the start-up's `GET /api/me` has been answered or has failed. A sign-in or creating
 * an account waits for it before it sends: that answer may be a 401 that carries the server's
 * removal of a dead cookie (`Set-Cookie: sid=; Max-Age=0`), which the browser applies whenever it
 * lands, so landing after the sign-in's own cookie it would wipe the new session. Already settled
 * when the start-up code has not run (the tests) or is over.
 */
let startCheck = Promise.resolve();
let accountEpoch = 0; // moves when the page forgets an account it held, when one signs in or up, and on a password reset
let adminModule = null; // the admin screen's module (adminModuleCard), once an admin has opened Settings

/** A request whose answer came after the page forgot the account it was sent for, or another signed in: nothing to show. */
class StaleAnswer extends Error {
  constructor() {
    super("");
    this.stale = true;
  }
}

/** The routes that may use one of the account's AI uses (issue #65); a saved lookup used again does not. */
const AI_USE = /^\/api\/(analyze|foods\/lookup|foods\/label|foods\/lookups\/\d+\/ask)$/;

/**
 * One request to the server. `anyAccount` marks one whose answer holds nothing of the account
 * signed in: the server's config, or a link from an email (whose account it is for, Confirm, Save
 * new password). It is kept even if the account is forgotten, or another signs in, while it is out.
 */
async function api(method, url, body, { anyAccount = false } = {}) {
  const epoch = accountEpoch;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new Error("No connection to the server.");
  }
  versionWatch.seen(res.headers.get("X-Front-End-Version"));
  const data = await res.json().catch(() => null);
  // Sent for an account the page has since forgotten (signed out, or another signed in): not this one's.
  if (!anyAccount && epoch !== accountEpoch) throw new StaleAnswer();
  // A call that may have used one of the account's AI uses (issue #65), answered or refused: the
  // account is asked for again before the screen is drawn, so what it says is left is the server's.
  if (method === "POST" && AI_USE.test(url) && state.user?.ai) {
    await api("GET", "/api/me").then(
      (me) => (state.user = me.user),
      () => {},
    );
    if (!anyAccount && epoch !== accountEpoch) throw new StaleAnswer(); // that ask found the session over
  }
  if (!res.ok) {
    // A 401 means the session has ended, except a wrong password when deleting the account or changing its email address.
    if (res.status === 401 && state.user && !data?.wrong_password) {
      forgetAccountData();
      render();
    }
    const err = new Error(data?.error || `Request failed (${res.status}).`);
    err.status = res.status;
    err.data = data; // what the server sent beside the message
    err.label = data?.label === true; // the server says the label photo still works
    throw err;
  }
  return data;
}

/** Run an action with the overlay up; show any failure on the current screen. */
async function run(busyText, fn) {
  state.error = "";
  state.busy = busyText;
  render();
  try {
    await fn();
  } catch (err) {
    if (!err.stale) state.error = err.message;
  }
  state.busy = "";
  render();
}

// ---------- which ad link the person came from (issue #58) ----------

const AD_TAG_KEY = "adTag";
const AD_TAG_DAYS = 30;
/**
 * The tag in an address's query string: utm_source, utm_campaign and utm_content joined by "|",
 * in that order, a part that is missing or not 1 to 40 of letters, digits, "_", "-" and "." left
 * empty, and "" when no part is left. The server checks it again and drops what it does not like.
 */
function adTagFrom(search) {
  const params = new URLSearchParams(search);
  const part = (name) => {
    // Checked before lower-casing, so only ASCII passes; a part starts with a letter or digit.
    const v = (params.get(name) ?? "").trim();
    return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(v) ? v.toLowerCase() : "";
  };
  const tag = ["utm_source", "utm_campaign", "utm_content"].map(part).join("|").replace(/\|+$/, "");
  return /[a-z0-9]/.test(tag) ? tag : "";
}
/**
 * Keeps the address's tag, if it has one, in localStorage (not sessionStorage: an ad is often
 * opened in an in-app browser and the account made on a later visit; a new tag replaces the old,
 * and one older than 30 days is not used). With no storage it is kept in memory, which lasts the
 * page's life and not a trip to Google. Cleared once an account is made.
 */
let adTagInMemory = "";
function keepAdTag(search) {
  const tag = adTagFrom(search);
  if (!tag) return;
  adTagInMemory = tag;
  try {
    localStorage.setItem(AD_TAG_KEY, JSON.stringify({ tag, at: Date.now() }));
  } catch {
    /* the page works without it */
  }
}
function heldAdTag() {
  try {
    const { tag, at } = JSON.parse(localStorage.getItem(AD_TAG_KEY) ?? "null") ?? {};
    // A time ahead of now (a phone clock that was set wrong) would never expire, so it is not trusted.
    const age = Date.now() - at;
    if (typeof tag === "string" && tag && age >= 0 && age < AD_TAG_DAYS * 86400e3) return tag;
  } catch {
    /* no storage, or a value that is not ours */
  }
  return adTagInMemory;
}
function forgetAdTag() {
  adTagInMemory = "";
  try {
    localStorage.removeItem(AD_TAG_KEY);
  } catch {
    /* nothing to forget */
  }
}

// ---------- the weight field ----------

const WEIGHT_UNIT_KEY = "weightUnit";
/** The unit this device used last, "g" when none or when storage is not there. */
function savedWeightUnit() {
  try {
    const unit = localStorage.getItem(WEIGHT_UNIT_KEY);
    return WEIGHT_UNITS.some((u) => u[0] === unit) ? unit : "g";
  } catch {
    return "g";
  }
}
function saveWeightUnit(unit) {
  try {
    localStorage.setItem(WEIGHT_UNIT_KEY, unit);
  } catch {
    /* the page works without it */
  }
}
/** The optional weight field and its unit chooser. `w` is { value, unit }, changed as the person types. */
function weightField(w) {
  // What will be sent, shown whenever the unit is not grams, or the text is not a number. Changing
  // the unit keeps the number as typed: the person is correcting the unit, not the amount.
  const shown = h("div", { class: "small", hidden: true });
  const update = () => {
    const r = weightInGrams(w.value, w.unit);
    shown.className = r?.error ? "error small" : "muted small";
    shown.textContent = r?.error ?? (r && w.unit !== "g" ? `= ${r.grams} g will be sent` : "");
    shown.hidden = !shown.textContent;
  };
  update();
  return h(
    "label",
    {},
    "Weight of the food, without the plate (optional)",
    h(
      "div",
      { class: "row" },
      // Text, not a number field: a number field drops a typed comma or empties itself, and the
      // weight would be wrong or silently left out.
      h("input", {
        class: "grow", type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "e.g. 350", value: w.value,
        oninput: (e) => {
          w.value = e.target.value;
          update();
        },
      }),
      h(
        "select",
        {
          class: "weightunit", "aria-label": "Unit of weight",
          onchange: (e) => {
            w.unit = e.target.value;
            saveWeightUnit(w.unit);
            update();
          },
        },
        WEIGHT_UNITS.map(([unit, name]) => h("option", { value: unit, selected: unit === w.unit }, `${unit} (${name})`)),
      ),
    ),
    shown,
  );
}

// ---------- photos ----------

async function loadBitmap(file) {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to <img> decoding */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error("This browser could not open that photo.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toJpeg(source, maxEdge, quality) {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

/** Ask for one photo and hand the file to `onFile`. */
function pickPhoto(onFile) {
  // No `capture` attribute, so the phone offers both the camera and the photo library.
  // The input has to be in the page for iOS to fire `change`.
  const input = h("input", { type: "file", accept: "image/*", hidden: true });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file) onFile(file);
  });
  input.addEventListener("cancel", () => input.remove());
  document.body.append(input);
  input.click();
}

function addPhoto(file) {
  return run("Preparing the photo…", async () => {
    const bitmap = await loadBitmap(file);
    state.compose.image = toJpeg(bitmap, 1568, 0.85); // sent to the AI
    state.compose.thumb = toJpeg(bitmap, 320, 0.7); // kept with the meal
  });
}

/** A photo of a package's label (`which` is "labelImage") or front ("frontImage"), for the AI only. */
function addLabelPhoto(which) {
  return (file) =>
    run("Preparing the photo…", async () => {
      state.label[which] = toJpeg(await loadBitmap(file), 1568, 0.85);
    });
}

function sendToAi() {
  const c = state.compose;
  return run("Estimating your meal…", async () => {
    const weight = weightInGrams(c.weight.value, c.weight.unit);
    if (weight?.error) throw new Error(weight.error);
    const { estimate, comparison } = await api("POST", "/api/analyze", { image: c.image, note: c.text, weight_g: weight?.grams });
    state.draft = draftFromEstimate(
      estimate, { image: c.image, thumb: c.thumb, note: c.text.trim(), weight: c.weight, weightG: weight?.grams }, comparison,
    );
    state.compose = null;
    state.view = "meal";
  });
}

/**
 * `comparison` comes only with an admin's estimate: the same meal as each model estimated
 * it. The draft starts from the first, which is the model everyone else gets.
 */
function draftFromEstimate(estimate, { image, thumb, note, weight, weightG }, comparison) {
  return {
    id: null,
    // What was given with the photo, for "Ask the AI again": the field as typed, and the grams sent.
    weight: weight ? { ...weight } : { value: "", unit: savedWeightUnit() },
    weightG: weightG ?? null,
    day: state.day,
    source: image ? "photo" : "manual",
    title: estimate.is_food ? estimate.title : "",
    note,
    items: estimate.is_food && estimate.items.length
      ? estimate.items.map((it) => ({ ...it, grams: it.grams > 0 ? it.grams : null }))
      : [blankItem()],
    image,
    thumb,
    ai: { is_food: estimate.is_food, confidence: estimate.confidence, notes: estimate.notes },
    compare: comparison ? { id: comparison.id, results: comparison.results, picked: comparison.results[0].model } : null,
  };
}

/** An admin's view of one meal as each model estimated it, with a way to start from any of them. */
function compareCard(d) {
  const short = (model) => model.replace(/^claude-/, "");
  const use = (r) => {
    state.draft = {
      ...draftFromEstimate(r.estimate, { image: d.image, thumb: d.thumb, note: d.note, weight: d.weight, weightG: d.weightG }),
      compare: { ...d.compare, picked: r.model },
    };
    render();
  };
  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, "The same meal on each model"),
    h(
      "p",
      { class: "muted small" },
      "Only admins see this. Start from whichever you like; all of them are kept beside the meal you save, for comparing later.",
    ),
    d.compare.results.map((r) => {
      if (r.error) {
        return h("div", { class: "item stack" }, h("strong", {}, short(r.model)), h("div", { class: "error" }, r.error));
      }
      const t = totals(r.estimate.items);
      const answered = r.answered_by !== r.model ? `answered by ${short(r.answered_by)} · ` : "";
      const cost = r.cost_usd == null ? "cost unknown" : `$${r.cost_usd.toFixed(4)}`;
      return h(
        "div",
        { class: "item stack" },
        h(
          "div",
          { class: "row" },
          h("strong", { class: "grow" }, short(r.model)),
          r.model === d.compare.picked
            ? h("span", { class: "badge" }, "In use below")
            : h("button", { onclick: () => use(r) }, "Use this one"),
        ),
        r.estimate.is_food
          ? h(
              "div",
              {},
              `${round(t.calories)} kcal · P ${round(t.protein_g)} g · C ${round(t.carbs_g)} g · F ${round(t.fat_g)} g`,
            )
          : h("div", {}, "Did not see food."),
        h(
          "div",
          { class: "muted small" },
          `${answered}confidence ${r.estimate.confidence} · ${(r.ms / 1000).toFixed(1)} s · ${cost}`,
        ),
        h(
          "details",
          {},
          h("summary", { class: "muted small" }, `${r.estimate.items.length} ${r.estimate.items.length === 1 ? "food" : "foods"}`),
          r.estimate.items.map((it) =>
            h("div", { class: "small" }, `${it.name}: ${round(it.grams)} g, ${round(it.calories)} kcal`),
          ),
          h("p", { class: "muted small" }, r.estimate.notes),
        ),
      );
    }),
  );
}

const blankItem = () => ({ name: "", portion: "", grams: null, calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });

// ---------- data loading ----------

async function loadDay() {
  state.dayData = await api("GET", `/api/days/${state.day}`);
}
/** What to tell the person when saving a meal's photo took the photos off their oldest meals to make room. */
function photosRemovedNotice({ photos_removed: n }) {
  if (!n) return null;
  const which = n === 1 ? "the photo from your oldest meal was" : `the photos from your ${n} oldest meals were`;
  return { text: `Your account's room for photos is full, so ${which} removed. The meals themselves are kept.` };
}

async function loadWeights() {
  const log = await api("GET", `/api/weights?today=${localDay(new Date())}`);
  state.weights = log.weights;
  state.weighIns = log.weigh_ins ?? log.weights.length;
  state.weightSummary = log.summary;
  state.waist = log.waist;
  state.shirt = log.shirt;
  state.road = log.road ?? null;
  state.specialDates = log.special_dates ?? [];
}

function go(view) {
  state.error = "";
  state.notice = null;
  state.deleting = null;
  state.view = view;
  if (view === "today") return run("", loadDay);
  if (view === "weight") {
    state.weightUi = closedWeightUi();
    // The top row starts again on today: a day picked, or a weigh-in being changed, is not kept.
    state.weightForm = state.dateForm = state.waistForm = state.shirtForm = null;
    return run("", loadWeights);
  }
  if (view === "settings") {
    state.planForm = null;
    state.proteinForm = null;
    state.emailForm = null;
    state.nameForm = null;
    state.feedback = null;
    state.feedbackList = null;
    return run("", async () => {
      state.usage = await api("GET", "/api/usage");
    });
  }
  render();
}

// ---------- views ----------

function viewAuth() {
  if (state.authMode === "forgot") return viewForgot();
  const register = state.authMode === "register";
  // The id, name, autocomplete and data-form-type attributes are how a password manager
  // tells these fields apart. data-form-type is Dashlane's own (dashlane.github.io/SAWF).
  // What is typed is kept in state, because the screen is rebuilt while signing in: an
  // emptied field makes a password manager lose track of what it filled or should save.
  const name = h("input", {
    id: "username", name: "username", type: "text", "data-form-type": "username",
    autocomplete: "username", autocapitalize: "none", autocorrect: "off", spellcheck: "false",
    required: true, value: state.authName ?? "",
    oninput: (e) => (state.authName = e.target.value),
  });
  const password = h("input", {
    id: "password", name: "password", type: "password",
    "data-form-type": register ? "password,new" : "password",
    autocomplete: register ? "new-password" : "current-password",
    required: true,
    value: state.authPassword ?? "",
    oninput: (e) => (state.authPassword = e.target.value),
  });
  // Not a credential: marked "other" so a password manager neither fills nor saves it. Not asked
  // while sign-up is open (issue #65).
  const askCode = state.config.signup !== "open";
  const code = h("input", {
    id: "family-code", name: "family-code", type: "text", "data-form-type": "other",
    autocomplete: "off", autocapitalize: "none", required: true, value: state.authCode ?? "",
    oninput: (e) => (state.authCode = e.target.value),
  });
  const boxes = (state.authBoxes ??= { adult: false, consent: false });
  // Optional (issue #5), and only offered while the server can send email.
  const email = h("input", {
    id: "email", name: "email", type: "email", "data-form-type": "email",
    autocomplete: "email", autocapitalize: "none", autocorrect: "off", spellcheck: "false", maxlength: "254",
    value: state.authEmail ?? "",
    oninput: (e) => (state.authEmail = e.target.value),
  });
  const withEmail = register && state.config.mail;

  const submit = (e) => {
    e.preventDefault();
    state.goodbye = "";
    const short = register ? shortPasswordError(password.value) : "";
    if (short) {
      state.error = short;
      return render();
    }
    run("Signing in…", async () => {
      await startCheck; // a late 401 to the start-up's check would clear this sign-in's cookie
      const body = { name: name.value, password: password.value };
      if (register) Object.assign(body, signupBoxesBody(boxes), askCode ? { familyCode: code.value } : {});
      if (register && heldAdTag()) body.tag = heldAdTag();
      if (withEmail && email.value.trim()) body.email = email.value.trim();
      const answer = await api("POST", register ? "/api/register" : "/api/login", body);
      if (register) forgetAdTag();
      beginAccount(answer.user);
      await loadDay();
      if (body.email) {
        state.notice = {
          text: answer.email_sent
            ? `A link is on its way to ${answer.user.email.address}; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder.`
            : 'Your email address is saved, but no link can be sent just now: too many emails have been asked for. Press "Send the link again" in Settings later.',
        };
      }
    });
  };

  return h(
    "div",
    {},
    h("h1", {}, "Calorie Tracker"),
    state.goodbye && h("div", { class: "card notice", role: "status" }, state.goodbye),
    h(
      "form",
      {
        class: "card stack", onsubmit: submit, method: "post",
        action: register ? "/api/register" : "/api/login",
        "data-form-type": register ? "register" : "login",
      },
      h("label", {}, "Name", name),
      register && h("p", { class: "muted small" }, NAME_NEED_NOT_BE_REAL),
      h("label", {}, register ? "Password (8 or more characters)" : "Password", password),
      withEmail && [
        h("label", {}, "Email address (optional)", email),
        h(
          "p",
          { class: "muted small" },
          noEmailWarning(!askCode),
          " It is used only to send links: one to confirm it, and one to reset your password if you ask.",
        ),
      ],
      register && askCode && h("label", {}, "Invite code", code),
      register && signupBoxes(boxes),
      register && legalLinks(),
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, register ? "Create account" : "Sign in"),
      !register && state.config.mail &&
        h(
          "button",
          { class: "link", type: "button", onclick: () => { state.authMode = "forgot"; state.error = ""; render(); } },
          "Forgot password?",
        ),
    ),
    state.config.google && [
      h("div", { class: "or" }, "or"),
      googleButton("a", register ? "Sign up with Google" : "Sign in with Google", { href: "/auth/google" }),
      register &&
        h(
          "p",
          { class: "muted small center" },
          askCode
            ? "After you pick your Google account, you will be asked for a name and the invite code, and to tick two boxes."
            : "After you pick your Google account, you will be asked for a name, and to tick two boxes.",
        ),
    ],
    h(
      "button",
      {
        class: "link", type: "button",
        onclick: () => {
          state.authMode = register ? "login" : "register";
          state.error = "";
          render();
        },
      },
      register ? "I already have an account" : "Create a new account",
    ),
    !register && legalLinks(),
    h("p", { class: "muted small center" }, h("a", { href: "/licenses.html", target: "_blank", rel: "noopener" }, "Acknowledgements and licences")),
  );
}

/**
 * What the page says of a new password that is too short, or "" when it is long enough. The length is
 * counted in Unicode code points, as the server counts it (`Credentials` in server/app-helpers.js). A
 * field's `minlength` counts UTF-16 units, so the two new-password fields carry none
 * (kindyj/snapandlog#55).
 */
function shortPasswordError(password) {
  return [...password].length < 8 ? "Use at least 8 characters." : "";
}

/** Said under the name on both sign-up forms, here and in viewSignup. */
const NAME_NEED_NOT_BE_REAL = "It does not have to be your real name.";

/** Google's own mark and wording, as its sign-in branding rules ask. `tag` is "a" or "button". */
function googleButton(tag, text, attrs) {
  return h(tag, { class: "google", ...attrs }, h("img", { src: "google-g.svg", alt: "", width: "20", height: "20" }), text);
}

// ---------- email: the address, and resetting a password (issue #5) ----------

/**
 * What an account goes without, with no confirmed address. `ai` is whether the AI needs one too:
 * an account made by open sign-up with no linked Google account (issue #65, `ai_needs_email`), or,
 * before there is an account, any account made while sign-up is open.
 */
const noEmailWarning = (ai) =>
  ai
    ? `Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used${state.config.google ? " unless a Google account is linked" : ""}.`
    : "Without a confirmed email address, a forgotten password cannot be reset.";

/**
 * The two boxes both sign-up paths require (issues #114 and #260); the server checks them too.
 * `s` keeps what is ticked (`adult`, `consent`), since the screen is rebuilt while signing up. The
 * consent's wording and its version come from the server (/api/config), and the version is sent
 * back with it, so what is recorded is what was shown.
 */
function signupBoxes(s) {
  return [
    checkBox(s, "adult", "adult", "I am 18 or older."),
    state.config.consent
      ? checkBox(s, "consent", "health-consent", state.config.consent.text)
      : h("div", { class: "error" }, "The page could not load the consent to agree to. Reload the page."),
  ];
}
const signupBoxesBody = (s) => ({ adult: Boolean(s.adult), health_consent: Boolean(s.consent), consent_version: state.config.consent?.version });

/** A required box with its words beside it, the whole line a tap target (style.css, label.agree). */
function checkBox(s, key, id, text) {
  return h(
    "label",
    { class: "agree" },
    h("input", { type: "checkbox", id, name: id, required: true, checked: Boolean(s[key]), onchange: (e) => (s[key] = e.target.checked) }),
    h("span", {}, text),
  );
}

/**
 * The privacy policy, the consumer health data privacy policy and the terms (#141), each its own
 * link: Washington's law wants the health policy as a separate, distinct link wherever personal
 * information is collected. The support page is beside them. A new tab, so nothing typed on the screen is lost.
 */
function legalLinks(attrs = { class: "muted small center" }) {
  const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
  return h(
    "p",
    attrs,
    link("/privacy", "Privacy policy"),
    " · ",
    link("/health-data", "Consumer health data privacy policy"),
    " · ",
    link("/terms", "Terms of use"),
    " · ",
    link("/support", "Support"),
  );
}

/**
 * Asked once of an account with no consent recorded to the wording in force (issue #260): one made
 * before sign-up asked for it, or one that agreed to an earlier wording. It asks both sign-up boxes,
 * the 18-or-older one too (Josh, 2026-12-06, #114), and the server checks both. Every view but
 * Settings waits for it; Settings is where the data can be downloaded or the account deleted
 * instead. Only the page waits: the server answers the account's other requests (Josh, #260).
 *
 * It can come up at any moment, as the account is asked for again after an AI use, so it stands in front of
 * the view and never takes its place: `state.view` and all that view holds stay as they were, and agreeing
 * shows them again.
 */
function viewConsent() {
  const f = (state.consentForm ??= { adult: false, consent: false });
  const submit = (e) => {
    e.preventDefault();
    // What the view behind said as this came up, such as the AI's refusal: run() clears it, agreeing gives it back.
    f.said ??= state.error;
    run("Saving…", async () => {
      try {
        state.user = (await api("POST", "/api/me/consent", signupBoxesBody(f))).user;
      } catch (err) {
        throw err.status === 409 ? new Error(await showNewConsent(f, err.message)) : err;
      }
      await showBehindConsent();
    });
  };
  return h(
    "div",
    {},
    h("h1", {}, "Before you go on"),
    h(
      "form",
      { class: "card stack", onsubmit: submit },
      h("p", {}, "Snap and Log now asks you to say that you are 18 or older, and for your consent to keep your health data. What you have logged is still here."),
      signupBoxes(f),
      legalLinks(),
      state.error && h("div", { class: "error", role: "alert" }, state.error),
      h("button", { class: "primary", type: "submit" }, "Agree and go on"),
      h("p", { class: "muted small" }, "If you do not agree, Settings is where you can download everything the app holds about you, or delete your account."),
    ),
  );
}

/**
 * What "Before you go on" stood in front of, once the consent is no longer asked: agreed to here, or elsewhere
 * and heard of from a later answer. Today and Weight load again, so what was said before (an earlier load's
 * failure, say) is not said over them. Any other view is as it was left, with what it said; the camera, which
 * render() stopped, starts.
 */
async function showBehindConsent() {
  const load = { today: loadDay, weight: loadWeights }[state.view];
  state.error = load ? "" : (state.consentForm?.said ?? "");
  state.consentForm = null;
  state.behindConsent = "";
  await load?.();
  if (state.view === "scan") startCamera();
}

/**
 * After a 409, which says the consent's wording changed since this page loaded it: the wording in force is
 * shown and its box unticked. Reloading the page, as the server's sentence (`said`) asks, would lose what
 * "Before you go on" stands in front of. Returns what to say, in the iPhone app's words (ConsentForm.swift).
 */
async function showNewConsent(f, said) {
  const config = await api("GET", "/api/config", undefined, { anyAccount: true }).catch(() => null);
  if (!config) return "The wording of the health data consent may have changed, and the page could not check it. Check your connection, then try again.";
  if (config.consent?.version === state.config.consent?.version) return said;
  state.config = config;
  f.consent = false;
  return "The wording of the health data consent has changed since this screen opened. Read it again, and tick the box if you agree.";
}

/** Said where the AI would be, while the account may not use it (issue #65; the server refuses too). */
function aiLockedNotice() {
  const { mail, google } = state.config;
  const need = mail && google ? "a confirmed email address or a linked Google account" : mail ? "a confirmed email address" : "a linked Google account";
  const how =
    mail && google
      ? "In Settings, add your email address and open the link we send to it, or link your Google account."
      : mail
        ? "In Settings, add your email address and open the link we send to it."
        : google
          ? "In Settings, link your Google account."
          : null;
  return h(
    "div",
    { class: "card notice stack", role: "status" },
    h("strong", {}, "The AI is not on for this account yet"),
    how
      ? h("div", {}, `It needs ${need} first. ${how}`)
      : h("div", {}, "It needs a confirmed email address or a linked Google account, and this server cannot confirm either yet."),
    h("div", { class: "muted small" }, "Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again."),
    how && h("button", { type: "button", class: "wide", onclick: () => go("settings") }, "Go to Settings"),
  );
}

// ---------- the account's AI uses (issue #65) ----------
// `state.user.ai` is null when only the daily cap applies, and then nothing is shown. Otherwise it
// is the server's count and its words, asked for again after every call that may use one (api()).
// The server refuses whatever the page shows.

/** A time as the phone shows it: "December 31, 7:00 PM". */
const localWhen = (iso) => new Date(iso).toLocaleString([], { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

/** True when the account has no AI use it can make now. */
const aiOut = (a) => Boolean(a && (a.left === 0 || a.shared_out || a.paused));

/** What is left, in the server's words: "2 of 3 free AI uses left this month." */
const aiLeftText = (a) => a.left_text;

/** Why the AI cannot be used now, and when it can again: the server's words, with {date} in the phone's time. */
const aiOutText = (a) => a.out_text.replace("{date}", localWhen(a.renews_at));

/** Said where the AI would be, while the account has no use left (the server refuses too). */
function aiOutNotice(a) {
  return h(
    "div",
    { class: "card notice stack", role: "status" },
    h("strong", {}, "No AI uses left for now"),
    h("div", {}, aiOutText(a)),
    h("div", { class: "muted small" }, "Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again."),
  );
}

/** The line under the AI's button: what is left, or nothing when only the daily cap applies. */
const aiLeftLine = (a) => a && !aiOut(a) && h("div", { class: "muted small center" }, aiLeftText(a));

/** A line the server wrote for this account, with `{date}` in the phone's own time. */
const aiNoteText = (note) => note.text.replace("{date}", localWhen(note.at));

/** A message the server has for this account, shown on Today until it is closed. */
function aiNoticeCard(notice) {
  const close = () =>
    run("", async () => {
      state.user = (await api("POST", "/api/me/ai-notice")).user;
    });
  return h(
    "div",
    { class: "card notice stack", role: "status" },
    h("div", {}, notice.text),
    h("button", { type: "button", class: "wide", onclick: close }, "OK"),
  );
}

/** "Forgot password?": asks for the address only. The answer is the same whether or not it is on an account. */
function viewForgot() {
  const f = (state.forgot ??= { email: "", sent: "" });
  const email = h("input", {
    id: "email", name: "email", type: "email", autocomplete: "email", autocapitalize: "none", autocorrect: "off",
    spellcheck: "false", maxlength: "254", required: true, value: f.email,
    oninput: (e) => (f.email = e.target.value),
  });
  const submit = (e) => {
    e.preventDefault();
    run("Sending…", async () => {
      await api("POST", "/api/password/forgot", { email: email.value.trim() });
      f.sent = email.value.trim();
    });
  };
  const back = () => {
    state.authMode = "login";
    state.forgot = null;
    state.error = "";
    render();
  };
  return h(
    "div",
    {},
    h("h1", {}, "Forgot password"),
    f.sent
      ? h(
          "div",
          { class: "card notice", role: "status" },
          `If ${f.sent} is confirmed on an account here, an email with a link to choose a new password is on its way. ` +
            "It can take a minute or two; look in your spam folder too. The link works once, for 1 hour. " +
            "If one came in the last hour and you have not used it, use the newest: while it works, a new one may not be sent. " +
            "Once it has run out, ask again.",
        )
      : h(
          "form",
          { class: "card stack", onsubmit: submit },
          h("p", { class: "muted" }, "Type the email address you confirmed on your account, and we will email it a link to choose a new password."),
          h("label", {}, "Email address", email),
          state.error && h("div", { class: "error" }, state.error),
          h("button", { class: "primary", type: "submit" }, "Email me a link"),
        ),
    h(
      "p",
      { class: "muted small" },
      "Only an account with a confirmed email address can be reset this way. An account made with Google has no password: sign in with Google.",
    ),
    h("button", { class: "link", type: "button", onclick: back }, "Back to sign-in"),
  );
}

/**
 * A link from an email, opened: confirm an address, or choose a new password. The token came in
 * the address's fragment, which the start-up code has already taken off the address bar. Confirming
 * waits for a press, so a mail scanner that opens links does not confirm an address by itself.
 */
function viewMailLink() {
  const m = state.mailLink;
  const leave = () => {
    state.mailLink = null;
    state.error = "";
    if (state.user) go("today");
    else render();
  };
  // Whose account the link is for is asked first (lookUpMailLink), and said before it can be used.
  if (!m.done && !m.about) {
    return h(
      "div",
      {},
      h("h1", {}, m.kind === "verify" ? "Confirm your email address" : "Choose a new password"),
      h(
        "div",
        { class: "card stack" },
        m.dead ? h("div", { class: "error", role: "alert" }, m.dead) : h("p", { role: "status" }, "Checking the link…"),
        m.dead && h("button", { class: "primary", onclick: leave }, "Continue"),
      ),
    );
  }
  // Signed in to another account than the link's: said plainly, since pressing on would act on
  // the link's account, not this one.
  const other = state.user && m.about && state.user.name !== m.about.name ? state.user.name : null;
  if (m.kind === "verify") {
    if (m.done) {
      return h(
        "div",
        {},
        h("h1", {}, "Address confirmed"),
        h(
          "div",
          { class: "card stack" },
          h("p", {}, `${m.email} is confirmed for the account named ${m.name}. If its password is forgotten, "Forgot password?" on the sign-in screen sends a link to this address.`),
          h("button", { class: "primary", onclick: leave }, "Continue"),
        ),
      );
    }
    const confirm = () =>
      run("Confirming…", async () => {
        const { email } = await api("POST", "/api/email/verify", { token: m.token }, { anyAccount: true });
        state.mailLink = { kind: "verify", done: true, email, name: m.about.name };
        if (state.user) state.user = (await api("GET", "/api/me")).user;
      });
    return h(
      "div",
      {},
      h("h1", {}, "Confirm your email address"),
      h(
        "div",
        { class: "card stack" },
        h("p", {}, `This confirms ${m.about.email} for the Snap and Log account named ${m.about.name}. Then that account's password can be reset through this address.`),
        h(
          "p",
          { class: other ? "error" : "muted small" },
          other
            ? `You are signed in as ${other}, a different account. If ${m.about.name} is not your account, do not press Confirm.`
            : "If that is not your account, do not press Confirm.",
        ),
        state.error && h("div", { class: "error" }, state.error),
        h("button", { class: "primary", onclick: confirm }, "Confirm"),
        h("button", { class: "link", type: "button", onclick: leave }, "Not now"),
      ),
    );
  }
  const password = h("input", {
    id: "new-password", name: "new-password", type: "password", "data-form-type": "password,new",
    autocomplete: "new-password", required: true, value: m.password ?? "",
    oninput: (e) => (m.password = e.target.value),
  });
  const submit = (e) => {
    e.preventDefault();
    const short = shortPasswordError(password.value);
    if (short) {
      state.error = short;
      return render();
    }
    run("Saving…", async () => {
      const { name } = await api("POST", "/api/password/reset", { token: m.token, password: password.value }, { anyAccount: true });
      // The server has ended every session of the account, and this browser's.
      forgetAccountData();
      // The generation moves even when no account was on the page: the start-up's `/api/me` may
      // still be out, sent with the session this browser held, and its answer is not to be kept.
      accountEpoch += 1;
      Object.assign(state, {
        mailLink: null, authMode: "login", authName: name,
        goodbye: "Your password is changed, and the account is signed out on every phone and browser. Sign in with your new password.",
      });
    });
  };
  return h(
    "div",
    {},
    h("h1", {}, "Choose a new password"),
    h(
      "form",
      { class: "card stack", onsubmit: submit },
      h("p", {}, `This sets a new password for the Snap and Log account named ${m.about.name}.`),
      h(
        "p",
        { class: other ? "error" : "muted small" },
        other
          ? `You are signed in as ${other}, a different account. If ${m.about.name} is not your account, press Cancel.`
          : "If that is not your account, press Cancel.",
      ),
      // Which account the new password is for, so a password manager saves it under that name.
      h("input", { type: "text", name: "username", autocomplete: "username", value: m.about.name, readonly: true, hidden: true }),
      h("label", {}, "New password (8 or more characters)", password),
      h("p", { class: "muted small" }, "Saving it signs the account out on every phone and browser, this one too."),
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, "Save new password"),
    ),
    h("button", { class: "link", type: "button", onclick: leave }, "Cancel"),
  );
}

/** Settings: the account's email address, for a password account. Giving, changing or removing it takes the password. */
function emailCard() {
  const u = state.user;
  if (!u.has_password || (!state.config.mail && !u.email)) return null;
  const f = (state.emailForm ??= { email: "", password: "", error: "", note: "" });
  const change = (remove) => (e) => {
    e?.preventDefault();
    run("Saving…", async () => {
      try {
        state.user = remove
          ? (await api("DELETE", "/api/me/email", { password: f.password })).user
          : (await api("PUT", "/api/me/email", { email: f.email.trim(), password: f.password })).user;
      } catch (err) {
        if (err.stale || !state.user) throw err; // the session had ended: said on the sign-in screen
        f.error = err.message;
        return;
      }
      state.emailForm = {
        email: "", password: "", error: "",
        note: remove
          ? "The address is removed."
          : `A link is on its way to ${state.user.email.address}; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder.`,
      };
    });
  };
  const resend = () =>
    run("Sending…", async () => {
      try {
        await api("POST", "/api/me/email/resend");
      } catch (err) {
        if (err.stale || !state.user) throw err;
        f.error = err.message;
        return;
      }
      Object.assign(f, { error: "", note: `A new link is on its way to ${u.email.address}; it can take a minute or two. At most 3 emails an hour go to one address.` });
    });
  const field = (key, attrs) => h("input", { value: f[key], oninput: (e) => (f[key] = e.target.value), ...attrs });
  return h(
    "form",
    { class: "card stack", onsubmit: change(false) },
    h("strong", {}, "Email address"),
    !u.email
      ? h("div", {}, "None.")
      : u.email.confirmed
        ? h(
            "div",
            {},
            u.role === "admin"
              ? `${u.email.address}: confirmed. Email reset is off for this account: if you forget your password, the host resets it.`
              : `${u.email.address}: confirmed. If you forget your password, "Forgot password?" on the sign-in screen emails it a link.`,
          )
        : h("div", {}, `${u.email.address}: not confirmed yet. Open the link we emailed to it; the link works for 24 hours.`),
    !u.email?.confirmed &&
      h(
        "div",
        { class: "muted small" },
        u.role === "admin"
          ? "Without a confirmed email address, the host cannot bring back a forgotten password for this account."
          : noEmailWarning(u.ai_needs_email),
      ),
    u.email && !u.email.confirmed && state.config.mail && h("button", { type: "button", class: "wide", onclick: resend }, "Send the link again"),
    !state.config.mail
      ? h("div", { class: "muted small" }, "Email is not set up on this server yet, so the address cannot be changed now.")
      : [
          // Which account the password is for, so a password manager can fill the right one.
          h("input", { type: "text", name: "username", autocomplete: "username", value: u.name, readonly: true, hidden: true }),
          h("label", {}, u.email ? "A new email address" : "Email address", field("email", {
            id: "account-email", name: "email", type: "email", autocomplete: "email", autocapitalize: "none",
            autocorrect: "off", spellcheck: "false", maxlength: "254", required: true,
          })),
          h("label", {}, "Your password, to confirm", field("password", {
            id: "email-password", name: "email-password", type: "password", autocomplete: "current-password", required: true,
          })),
          h("button", { type: "submit", class: "wide" }, u.email ? "Change the address" : "Add the address"),
          u.email && h("button", { type: "button", class: "wide", onclick: change(true) }, "Remove the address"),
        ],
    f.error && h("div", { class: "error", role: "alert" }, f.error),
    f.note && h("div", { class: "notice", role: "status" }, f.note),
  );
}

/**
 * Settings: the account's name, and changing it (#336). The server holds a new name to the rules a
 * name at sign-up is held to. An account with a password confirms with it, as for its email address:
 * the name is half of its sign-in, which takes the new name from then on.
 */
function nameCard() {
  const u = state.user;
  const f = (state.nameForm ??= { name: "", password: "", error: "", note: "" });
  const submit = (e) => {
    e.preventDefault();
    run("Saving…", async () => {
      try {
        state.user = (await api("PUT", "/api/me/name", { name: f.name, ...(u.has_password ? { password: f.password } : {}) })).user;
      } catch (err) {
        if (err.stale || !state.user) throw err; // the session had ended: said on the sign-in screen
        Object.assign(f, { error: err.message, note: "" });
        return;
      }
      const name = state.user.name;
      // The sign-in screen on this device offers the name to sign in with, as a browser keeps the one typed.
      if (state.user.has_password) state.authName = name;
      state.nameForm = {
        name: "", password: "", error: "",
        note: state.user.has_password ? `Your name is now ${name}. Sign in with it from now on.` : `Your name is now ${name}.`,
      };
    });
  };
  const field = (key, attrs) => h("input", { value: f[key], oninput: (e) => (f[key] = e.target.value), ...attrs });
  return h(
    "form",
    { class: "card stack", onsubmit: submit },
    h("strong", {}, "Your name"),
    h("div", {}, u.has_password ? `${u.name}: you sign in with it and your password.` : u.name),
    // Which account the password is for, so a password manager can fill the right one.
    u.has_password && h("input", { type: "text", name: "username", autocomplete: "username", value: u.name, readonly: true, hidden: true }),
    h("label", {}, "A new name", field("name", {
      id: "new-name", name: "new-name", type: "text", "data-form-type": "other", autocomplete: "off",
      autocapitalize: "none", autocorrect: "off", spellcheck: "false", required: true, maxlength: "30",
    })),
    u.has_password && h("label", {}, "Your password, to confirm", field("password", {
      id: "name-password", name: "name-password", type: "password", autocomplete: "current-password", required: true,
    })),
    h("button", { type: "submit", class: "wide" }, "Change the name"),
    f.error && h("div", { class: "error", role: "alert" }, f.error),
    f.note && h("div", { class: "notice", role: "status" }, f.note),
  );
}

// What the server says came of a trip to Google: the word it puts in ?auth= on the way back.
// Shown on Today to everyone but an admin (who gets the server's fuller warning) while the database is full (issue #93).
const STORAGE_FULL_NOTICE =
  "Snap and Log has run out of storage space, so new meals, weigh-ins and barcodes cannot be saved right now. " +
  "Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it.";

const AUTH_WORDS = {
  expired: "That sign-in took too long, or was started in another browser. Try again.",
  cancelled: "The Google sign-in was cancelled.",
  failed: "Google could not confirm who you are. Try again.",
  unavailable: "Sign-in with Google is not available just now. Sign in another way, or try again later.",
  signin: "Sign in first. You can then link your Google account from Settings.",
  linked: "Your Google account is linked. You can sign in with it from now on.",
  taken: "That Google account already opens a different account here, so it was not linked.",
  already: "A Google account is already linked. Unlink it first to link another.",
  linkothersite: "Nothing was linked, because the request did not come from this site's own page. Open the site at its usual address and try again.",
  toomany: "Too many tries from your network. Wait 15 minutes and try again.",
  // What came of deleting the account by confirming with Google (DELETE_WORDS are said on its card).
  deleted: "Your account was deleted, with everything in it.",
  // The same, when it had an Apple account linked that the server could not tell Apple about (apple_by_hand).
  deletedapple:
    "Your account was deleted, with everything in it. To take Snap and Log off your Apple Account too, open the Settings app " +
    "on your iPhone, tap your name, then Sign in with Apple, then Snap and Log, then Delete.",
  notdeleted: "Nothing was deleted: this browser is no longer signed in to the account that asked. Sign in and try again from Settings.",
  othersite: "Nothing was deleted, because the request did not come from this site's own page. Open the site at its usual address and try again.",
  wrongaccount: "That is not the Google account linked to this account, so nothing was deleted.",
  admin: "An admin account cannot be deleted here.",
  usepassword: "This account has a password. Delete it with the password instead.",
  toomanydelete: "Nothing was deleted: there have been too many tries from your network. Wait 15 minutes and try again.",
};
const DELETE_WORDS = ["notdeleted", "othersite", "wrongaccount", "admin", "usepassword", "toomanydelete"];

/** Google has said who this is, and they have no account yet: ask for a name, the two boxes and (unless sign-up is open) the invite code. */
function viewSignup() {
  const s = state.signup;
  const askCode = state.config.signup !== "open";
  const name = h("input", {
    id: "display-name", name: "display-name", type: "text", "data-form-type": "other", autocomplete: "nickname",
    autocapitalize: "none", autocorrect: "off", spellcheck: "false", required: true, maxlength: "30",
    value: s.name, oninput: (e) => (s.name = e.target.value),
  });
  const code = h("input", {
    id: "family-code", name: "family-code", type: "text", "data-form-type": "other",
    autocomplete: "off", autocapitalize: "none", required: true, value: s.code ?? "",
    oninput: (e) => (s.code = e.target.value),
  });
  const submit = (e) => {
    e.preventDefault();
    run("Creating your account…", async () => {
      const { user } = await api("POST", "/api/signup", {
        name: name.value,
        ...signupBoxesBody(s),
        ...(askCode ? { familyCode: code.value } : {}),
        ...(heldAdTag() ? { tag: heldAdTag() } : {}),
      });
      forgetAdTag();
      beginAccount(user);
      await loadDay();
    });
  };
  return h(
    "div",
    {},
    h("h1", {}, "Finish signing up"),
    h(
      "form",
      { class: "card stack", onsubmit: submit },
      h("p", { class: "muted" }, `You are signing up with your Google account${s.email ? ` (${s.email})` : ""}. A few more things and you are in.`),
      h("label", {}, "Name (what the app calls you)", name),
      h("p", { class: "muted small" }, NAME_NEED_NOT_BE_REAL),
      askCode && h("label", {}, "Invite code", code),
      signupBoxes(s),
      legalLinks(),
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, "Create account"),
    ),
    h(
      "button",
      {
        class: "link", type: "button",
        onclick: () => {
          state.signup = null;
          state.error = "";
          render();
        },
      },
      "Back to sign-in",
    ),
  );
}

/** Said beside a pace above 1% of body weight a week. */
const PACE_WARNING = "That is faster than usually advised.";

/** One line saying where a calculated goal came from. */
function planLine(plan) {
  const burn = `You burn about ${plan.tdee.toLocaleString()} a day at ${plan.weight_lb} lb`;
  if (plan.reached_goal) return `${burn}. You are at your goal weight, so the goal is to hold it.`;
  if (plan.deficit === 0) return `${burn}. The goal is to hold your weight.`;
  let pace = `${burn}; ${plan.deficit.toLocaleString()} under that loses ${round2(state.user.pace_pct)}% a week.`;
  if (state.user.pace_faster_than_advised) pace += ` ${PACE_WARNING}`;
  // Off the goal-weight line: calories are given back when under it, and cut when over it.
  if (plan.adjustment) {
    const off = Math.abs(round1(plan.goal_weight_lb - plan.weight_lb));
    const kcal = Math.abs(plan.adjustment).toLocaleString();
    pace += plan.adjustment > 0
      ? ` You are ${off} lb under your goal weight for today, so ${kcal} is added back.`
      : ` You are ${off} lb over your goal weight for today, so ${kcal} more is cut to catch up.`;
  }
  return plan.floored ? `${pace} The goal is held at the ${plan.calorie_goal.toLocaleString()} minimum.` : pace;
}

/** The day's protein against the goal, as a slim bar and one line (issue #85). */
function proteinLine(eaten, goal) {
  const left = goal - round(eaten);
  return h(
    "div",
    { class: "proteinline" },
    h("div", { class: `bar slim${left < 0 ? " over" : ""}` }, h("div", { style: `width:${Math.min(100, (eaten / goal) * 100)}%` })),
    left >= 0
      ? h("div", { class: "small muted" }, h("b", {}, `${left.toLocaleString()} g protein left`), ` of ${goal.toLocaleString()} g`)
      : h("div", { class: "small muted" }, h("b", { class: "warn" }, `${(-left).toLocaleString()} g protein over`), ` your ${goal.toLocaleString()} g goal`),
  );
}

function viewToday() {
  const data = state.dayData;
  const meals = data?.meals ?? [];
  const goal = data?.calorie_goal ?? state.user.calorie_goal;
  const t = totals(meals.flatMap((m) => m.items));
  const left = goal - t.calories;
  const isToday = state.day === localDay(new Date());

  const changeDay = (n) => {
    state.day = shiftDay(state.day, n);
    state.dayData = null;
    state.notice = null; // it was about the meal just saved
    run("", loadDay);
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "daynav" },
      h("button", { "aria-label": "Previous day", onclick: () => changeDay(-1) }, "‹"),
      h("strong", {}, dayLabel(state.day)),
      h("button", { "aria-label": "Next day", disabled: isToday, onclick: () => changeDay(1) }, "›"),
    ),
    // Sent to admins only, when the database backups have stopped.
    data?.backup_warning && h("div", { class: "card error", role: "alert" }, data.backup_warning),
    // Sent to admins only, when Anthropic has stopped the AI at a spend limit.
    data?.ai_warning && h("div", { class: "card error", role: "alert" }, data.ai_warning),
    // Sent to admins only, when the database is past its warning size or full (issue #93).
    data?.storage_warning && h("div", { class: "card error", role: "alert" }, data.storage_warning),
    // Sent to admins only, when the free AI uses' monthly budget is spent or cannot be read (issue #65).
    data?.budget_warning && h("div", { class: "card error", role: "alert" }, data.budget_warning),
    // Everyone else is told when the database is full, before they photograph a meal it cannot save.
    data?.storage_full && !data?.storage_warning && h("div", { class: "card error", role: "status" }, STORAGE_FULL_NOTICE),
    h(
      "div",
      { class: "card" },
      h("div", { class: "big" }, round(t.calories).toLocaleString(), h("span", { class: "unit" }, " kcal")),
      h(
        "div",
        { class: `bar${left < 0 ? " over" : ""}` },
        h("div", { style: `width:${Math.min(100, (t.calories / goal) * 100)}%` }),
      ),
      left >= 0
        ? h("div", { class: "left" }, h("b", {}, `${round(left).toLocaleString()} left`), ` of ${goal.toLocaleString()}`)
        : h("div", { class: "left over" }, h("b", {}, `${round(-left).toLocaleString()} over`), ` your ${goal.toLocaleString()} goal`),
      data?.plan && h("div", { class: "planline" }, planLine(data.plan)),
      data && !data.plan && state.user.plan_start_day &&
        h("div", { class: "planline" }, "Log a weight to get your calculated goal. Until then this is your fixed goal."),
      h(
        "div",
        { class: "macros" },
        h("div", {}, h("b", {}, `${round(t.protein_g)} g`), h("span", { class: "muted small" }, "Protein")),
        h("div", {}, h("b", {}, `${round(t.carbs_g)} g`), h("span", { class: "muted small" }, "Carbs")),
        h("div", {}, h("b", {}, `${round(t.fat_g)} g`), h("span", { class: "muted small" }, "Fat")),
      ),
      // The protein goal (issue #85) is only shown. With no goal weight and no number of the
      // person's own there is none, and protein is shown as it always was.
      data?.protein_goal_g != null && proteinLine(t.protein_g, data.protein_goal_g),
    ),
    state.error && h("div", { class: "error" }, state.error),
    state.notice && h("div", { class: "notice" }, state.notice.text),
    // A message from the server about the account's AI uses (issue #65), until it is closed.
    state.user.ai?.notice && aiNoticeCard(state.user.ai.notice),
    h(
      "div",
      { class: "stack" },
      h(
        "button",
        { class: "primary", onclick: () => startEntry() },
        "Log a food",
      ),
      data && round(left) > 0 &&
        h(
          "button",
          {
            onclick: () => {
              beginEntry();
              state.finish = { kcal: round(left), food: "", found: null, lookupId: null, reused: null, lookups: null, lookupsMax: 0, filter: "" };
              go("finish");
              loadLookups(state.finish);
            },
          },
          `Use up the ${round(left).toLocaleString()} left`,
        ),
    ),
    !data
      ? h("p", { class: "muted" }, "Loading…")
      : [
          meals.length === 0 && h("p", { class: "muted nothing" }, "Nothing logged for this day."),
          ...groupBySlot(meals, (m) => totals(m.items).calories).map((g) => slotGroup(g)),
        ],
  );
}

/** Starts a new entry on the Log screen, in `slot` or in the part of the day the clock says it is. */
function startEntry(slot) {
  beginEntry(slot);
  state.compose = { image: null, thumb: null, text: "", weight: { value: "", unit: savedWeightUnit() } };
  go("compose");
}

/**
 * One group of the day on Today: its heading with the group's calories, then its entries. The heading
 * of a group the person can add to starts an entry in it; "Earlier entries" is plain text. How the day
 * is divided is `groupBySlot`, apart from this markup, so the layout can be rebuilt (issue #105).
 */
function slotGroup(g) {
  const side = g.meals.length
    ? h("span", { class: "grouptotal" }, `${round(g.calories).toLocaleString()} kcal`)
    : h("span", { class: "groupadd" }, "+ Add");
  return h(
    "section",
    { class: "slotgroup" },
    g.slot
      ? h("button", { class: "grouphead", "aria-label": `${g.label}: log a food`, onclick: () => startEntry(g.slot) }, h("span", { class: "grow" }, g.label), side)
      : h("h2", { class: "grouphead earlier" }, h("span", { class: "grow" }, g.label), side),
    g.meals.map(mealCard),
  );
}

function mealCard(m) {
  return h(
    "button",
    {
      class: "card meal",
      onclick: () => {
        state.draft = {
          id: m.id, day: m.day, source: m.source, title: m.title, note: m.note,
          slot: m.slot ?? null, // none on an entry made before groups
          items: m.items.map((it) => ({ ...it })),
          image: thumbUrl(m),
          thumb_v: m.thumb_v, // the stored photo's tag
          thumb: undefined, // leave the stored photo alone
          ai: null,
        };
        go("meal");
      },
    },
    thumbUrl(m)
      ? h("img", { src: thumbUrl(m), alt: "", loading: "lazy" })
      : h("div", { class: "nothumb" }),
    h(
      "div",
      { class: "grow" },
      h("div", { class: "title" }, m.title),
      h("div", { class: "muted small ellipsis" }, m.items.map((it) => it.name).join(", ")),
    ),
    h("div", { class: "kcal" }, round(totals(m.items).calories)),
  );
}

/** The camera icon on the photo target: drawn as SVG so it follows the text colour in both palettes. */
function cameraIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const attrs = { viewBox: "0 0 24 24", width: "44", height: "44", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const body = document.createElementNS(ns, "path");
  body.setAttribute("d", "M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z");
  const lens = document.createElementNS(ns, "circle");
  for (const [k, v] of Object.entries({ cx: "12", cy: "13", r: "3.5" })) lens.setAttribute(k, v);
  svg.append(body, lens);
  return svg;
}

/** Starts a new entry in `slot`, or in the part of the day the phone's clock says it is. */
function beginEntry(slot) {
  state.slot = slot ?? slotForTime(new Date());
}
/** The part of the day the entry being made goes in; from the clock if no screen has chosen yet. */
function entrySlot() {
  return (state.slot ??= slotForTime(new Date()));
}

/**
 * One row of four buttons, one pressed. `holder.slot` is read and set: `state` for a new entry, the
 * draft for one being edited (an old entry may have none, and then none is pressed). A tap changes
 * the buttons in place, so a keyboard that is up stays up.
 */
function slotChooser(holder) {
  if (holder === state) entrySlot(); // what is saved is what is pressed
  const buttons = SLOTS.map(([slot, label]) =>
    h("button", { type: "button", class: "slotbutton", "data-slot": slot, onclick: () => { holder.slot = slot; paint(); } }, label),
  );
  const paint = () =>
    buttons.forEach((b) => {
      const on = b.dataset.slot === holder.slot;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  paint();
  return h("div", { class: "slots", role: "group", "aria-label": "Which part of the day" }, buttons);
}

function viewCompose() {
  const c = state.compose;
  entrySlot();
  const ready = () => Boolean(c.image || c.text.trim());
  const send = h("button", { class: "primary wide", onclick: sendToAi, disabled: !ready() }, "Estimate with AI");
  // An account the AI is not on for yet, or that has no AI use left (issue #65), is told why where
  // the photo and text would be.
  const ai = state.user.ai;
  const locked = state.user.ai_needs_email || aiOut(ai);

  return h(
    "div",
    { class: "compose" },
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { state.compose = null; go("today"); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Log a food"),
    ),
    // Which part of the day this goes in; one is pressed from the phone's clock. It carries to the
    // editor and to every route below, which save it with the entry.
    slotChooser(state),
    state.user.ai_needs_email ? aiLockedNotice() : locked && aiOutNotice(ai),
    // The photo takes the place of the target once there is one: whole, never cropped.
    locked
      ? null
      : c.image
      ? h(
          "div",
          { class: "stack photoset" },
          h("img", { class: "preview", style: "margin:0", src: c.image, alt: "Photo of the meal" }),
          h(
            "div",
            { class: "row" },
            h("button", { class: "grow", onclick: () => pickPhoto(addPhoto) }, "Change photo"),
            h("button", { class: "danger", onclick: () => { c.image = c.thumb = null; render(); } }, "Remove"),
          ),
        )
      : h(
          "div",
          { class: "photoset" },
          h(
            "button",
            { class: "phototarget", onclick: () => pickPhoto(addPhoto) },
            cameraIcon(),
            h("strong", {}, "Take or choose a photo"),
            h("span", { class: "muted small" }, "The whole plate, from above if you can"),
          ),
        ),
    !locked && h(
      "div",
      { class: "card stack" },
      h(
        "label",
        {},
        "Take a photo, describe the meal in words, or both",
        h(
          "textarea",
          {
            rows: "2",
            placeholder: "What it is, how much, how it was cooked, what you left on the plate…",
            oninput: (e) => {
              c.text = e.target.value;
              send.disabled = !ready();
            },
          },
          c.text,
        ),
      ),
      weightField(c.weight),
    ),
    // Routes that do not use the AI. A fifth button (Search, issue #106) goes in as one more child.
    h("div", { class: "small muted orlabel" }, "Or without the AI"),
    h(
      "div",
      { class: "routes" },
      h("button", { "aria-label": "Barcode: scan a packaged food", onclick: () => startScan("compose") }, "Barcode"),
      h(
        "button",
        { "aria-label": "Label: read a Nutrition Facts label from a photo", onclick: () => { showLabel(null, "compose"); render(); } },
        "Label",
      ),
      h("button", { "aria-label": "Again: log a past meal again", onclick: openAgainList }, "Again"),
      h(
        "button",
        {
          "aria-label": "Numbers: enter the numbers myself",
          onclick: () => {
            state.draft = {
              id: null, day: state.day, source: "manual", title: "", note: c.text.trim(),
              items: [blankItem()], image: null, thumb: null, ai: null,
            };
            state.compose = null;
            go("meal");
          },
        },
        "Numbers",
      ),
    ),
    // Rests at the bottom of the screen, with the error just above the button. It is sticky, not fixed,
    // so it takes up room in the page, hides nothing, and the page can always be scrolled to it.
    h("div", { class: "composebar" }, state.error && h("div", { class: "error", role: "alert" }, state.error), !locked && send, !locked && aiLeftLine(ai)),
  );
}

function viewMeal() {
  const d = state.draft;
  const totalsLine = h("strong", {});
  // Shown when the foods' weights are far from the weight given with the photo; nothing is changed.
  const weightNote = h("p", { class: "muted small", hidden: true });
  const refreshTotals = () => {
    const t = totals(d.items);
    totalsLine.textContent =
      `${round(t.calories)} kcal · P ${round(t.protein_g)} g · C ${round(t.carbs_g)} g · F ${round(t.fat_g)} g`;
    weightNote.textContent = weightMismatch(d.weightG, d.items);
    weightNote.hidden = !weightNote.textContent;
  };
  refreshTotals();

  const text = (obj, key, attrs = {}) =>
    h("input", { value: obj[key], oninput: (e) => (obj[key] = e.target.value), ...attrs });
  const number = (obj, key, label) =>
    h(
      "label",
      {},
      label,
      h("input", {
        type: "number", inputmode: "decimal", min: "0", step: "any", value: obj[key],
        onfocus: (e) => e.target.select(),
        oninput: (e) => {
          obj[key] = num(e.target.value);
          refreshTotals();
        },
      }),
    );

  const save = () => {
    const items = d.items
      .filter((it) => it.name.trim())
      .map((it) => ({
        name: it.name, portion: it.portion, grams: num(it.grams) > 0 ? num(it.grams) : null,
        calories: num(it.calories), protein_g: num(it.protein_g), carbs_g: num(it.carbs_g), fat_g: num(it.fat_g),
      }));
    if (!items.length) {
      state.error = "Add at least one food with a name.";
      return render();
    }
    const body = {
      day: d.day, source: d.source, note: d.note, items,
      // An entry being edited keeps its own part of the day (none, for an old one nobody chose for); a new one has the screen's.
      slot: (d.id ? d.slot : entrySlot()) ?? undefined,
      title: d.title.trim() || items[0].name,
      thumb: d.thumb,
      thumb_from: d.thumb_from, // set when this is a past meal being logged again
      // An admin's new meal says which model comparison it came from and which estimate was used.
      comparison_id: d.id ? undefined : d.compare?.id,
      picked_model: d.id ? undefined : d.compare?.picked,
    };
    run("Saving…", async () => {
      const saved = d.id ? await api("PUT", `/api/meals/${d.id}`, body) : await api("POST", "/api/meals", body);
      state.draft = null;
      state.view = "today";
      state.notice = photosRemovedNotice(saved);
      await loadDay();
    });
  };

  const remove = () =>
    run("Deleting…", async () => {
      await api("DELETE", `/api/meals/${d.id}`);
      state.draft = null;
      state.view = "today";
      await loadDay();
    });

  const askAgain = () =>
    run("Estimating again…", async () => {
      const weight = weightInGrams(d.weight.value, d.weight.unit);
      if (weight?.error) throw new Error(weight.error);
      const { estimate, comparison } = await api("POST", "/api/analyze", { image: d.image, note: d.note, weight_g: weight?.grams });
      state.draft = draftFromEstimate(
        estimate, { image: d.image, thumb: d.thumb, note: d.note, weight: d.weight, weightG: weight?.grams }, comparison,
      );
    });

  const canAskAgain = !d.id && d.ai;

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { state.draft = null; go("today"); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, d.id ? "Edit meal" : d.ai ? "Check the estimate" : "New meal"),
    ),
    d.image && h("img", { class: "preview", src: d.image, alt: "Photo of the meal" }),
    d.ai &&
      h(
        "div",
        { class: "card" },
        d.ai.is_food
          ? h("span", { class: "badge" }, `AI confidence: ${d.ai.confidence}`)
          : h("div", { class: "error" }, "The AI did not see food in this photo. You can type the meal in below."),
        h("p", { class: "muted small" }, d.ai.notes),
      ),
    d.compare && compareCard(d),
    slotChooser(d.id ? d : state),
    h(
      "div",
      { class: "card stack" },
      h("label", {}, "Meal name", text(d, "title", { placeholder: "e.g. Lunch" })),
      h(
        "label",
        {},
        canAskAgain ? "What you told the AI (change it and ask again if the estimate is off)" : "Note",
        h("textarea", { rows: "3", oninput: (e) => (d.note = e.target.value), placeholder: "e.g. large portion, cooked in butter" }, d.note),
      ),
      canAskAgain && weightField(d.weight),
      canAskAgain && h("button", { onclick: askAgain }, "Ask the AI again"),
    ),
    h(
      "div",
      { class: "card" },
      d.items.map((it, i) =>
        h(
          "div",
          { class: "item stack" },
          h(
            "div",
            { class: "row" },
            h("label", { class: "grow" }, "Food", text(it, "name")),
            h(
              "button",
              {
                class: "link danger", "aria-label": `Remove ${it.name || "food"}`,
                onclick: () => {
                  d.items.splice(i, 1);
                  if (!d.items.length) d.items.push(blankItem());
                  render();
                },
              },
              "Remove",
            ),
          ),
          h(
            "div",
            { class: "row" },
            h("label", { class: "grow" }, "Portion", text(it, "portion", { placeholder: "e.g. 1 cup" })),
            h(
              "label",
              { class: "gramsfield" },
              "Grams",
              h("input", { ...NUMBER_INPUT, value: it.grams ?? "", oninput: (e) => { it.grams = e.target.value; refreshTotals(); } }),
            ),
          ),
          h(
            "div",
            { class: "nums" },
            number(it, "calories", "kcal"),
            number(it, "protein_g", "Protein g"),
            number(it, "carbs_g", "Carbs g"),
            number(it, "fat_g", "Fat g"),
          ),
        ),
      ),
      h("button", { class: "link", onclick: () => { d.items.push(blankItem()); render(); } }, "+ Add a food"),
    ),
    d.id &&
      h(
        "button",
        {
          class: "wide", style: "margin-bottom:12px",
          onclick: () => {
            const items = d.items.filter((it) => it.name.trim());
            if (!items.length) return;
            state.again = { meals: null, more: false, found: null, q: "", picked: null };
            beginEntry(); // logged again, it takes the part of the day from the clock, not from the old entry
            // The saved meal's photo, which is what logging it again copies.
            pickAgain({ id: d.id, title: d.title.trim() || items[0].name, items, thumb_v: d.thumb_v });
            state.draft = null;
            go("again");
          },
        },
        "Log this again in a different amount",
      ),
    state.error && h("div", { class: "error" }, state.error),
    h(
      "div",
      { class: "card totals stack" },
      totalsLine,
      weightNote,
      h("button", { class: "primary wide", onclick: save }, d.id ? "Save changes" : "Save meal"),
      d.id && h("button", { class: "danger wide", onclick: remove }, "Delete meal"),
    ),
  );
}

// ---------- a past meal, logged again ----------

/**
 * What a food weighed. Meals saved before weights were kept have none, so a portion that
 * opens with a weight ("130 g (about 4.5 oz)") is read as one.
 */
function itemGrams(it) {
  if (num(it.grams) > 0) return num(it.grams);
  const portion = it.portion.trim();
  const m = /^(?:about\s+)?(\d+(?:\.\d+)?)\s*g(?:rams?)?\b/i.exec(portion);
  // Not when it is a count of something with its own weight: "2 g cookies (45 g each)".
  if (m && !/\((?:about\s+|~)?\d+(?:\.\d+)?\s*g(?:rams?)?\s+each\)/i.test(portion)) return Number(m[1]) > 0 ? Number(m[1]) : null;
  // "1 cup (240 g)" is the weight of the whole portion. "2 cookies (about 45 g each)" is the
  // weight of one, so it is counted. Anything less plain has no weight, because a wrong weight
  // scales the calories: "2 cookies (90 g)" (each or both?), "1 1/2 cookies (45 g each)", "8 oz
  // steak (113 g each)", two weights, two foods joined by "and", and a weight over 5,000 g.
  const found = [...portion.matchAll(/\((?:about\s+|~)?(\d+(?:\.\d+)?)\s*g(?:rams?)?(\s+each)?\)/gi)];
  if (found.length !== 1 || /\band\b|[&+,;]|\d\s+\d/i.test(portion)) return null;
  const [, grams, each] = found[0];
  const lead = /^(\d+(?:\.\d+)?)(?:\s+([a-z]+))?/i.exec(portion);
  const count = lead ? Number(lead[1]) : null;
  if (count === 0 || /^[-+]/.test(portion)) return null; // "0 cup (240 g)", "-1 cup (240 g)"
  let total;
  if (each) {
    // A plain count and then a food, not a unit of measure.
    const unit = /^(?:oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|litres?|liters?|cups?|tbsp|tsp|tablespoons?|teaspoons?|fl|pints?|quarts?|gallons?|in|inch|inches|cm|mm|ft|feet|foot|m|yd|yards?|metres?|meters?|miles?|x)$/i;
    if (!(count > 0) || !lead[2] || unit.test(lead[2])) return null;
    total = round1(count * Number(grams));
  } else {
    total = count > 1 ? null : Number(grams);
  }
  return total > 0 && total <= 5000 ? total : null;
}

function openAgainList() {
  return run("", async () => {
    // The server lists a meal logged several times once, as it was the last time.
    const { meals, more } = await api("GET", "/api/meals/recent");
    // `more`: the list stopped at its limit, so typing in the search box asks the server too.
    state.again = { meals, more: !!more, found: null, q: "", picked: null };
    state.view = "again";
  });
}

/** Pick the meal to log again. `total` is its weight when every food in it has one, else null. */
function pickAgain(meal) {
  const grams = meal.items.map(itemGrams);
  const total = grams.every(Boolean) ? round(grams.reduce((a, b) => a + b, 0)) || null : null;
  state.again.picked = { meal, total, amount: String(total ?? 1) };
  state.error = "";
}

/**
 * The picked meal's foods at the amount typed: a new total weight when the meal has one,
 * otherwise a share of last time (1 is the same, 0.5 is half). Null until the amount is a number.
 */
function scaledItems(p) {
  const n = num(p.amount);
  const f = p.total ? n / p.total : n;
  if (!(f > 0)) return null;
  return p.meal.items.map((it) => {
    const was = itemGrams(it);
    // Kept to a tenth of a gram, so the foods still add up to the weight typed.
    const grams = was ? Math.max(0.1, round1(was * f)) : null;
    const portion = f === 1 ? it.portion : grams ? `${round(grams) || grams} g` : `${round2(f)} × ${it.portion || "the amount last time"}`;
    return {
      name: it.name, portion: portion.slice(0, 120), grams,
      calories: round(it.calories * f),
      protein_g: round1(it.protein_g * f), carbs_g: round1(it.carbs_g * f), fat_g: round1(it.fat_g * f),
    };
  });
}

function viewAgain() {
  return state.again.picked ? viewAgainAmount() : viewAgainList();
}

function viewAgainList() {
  const a = state.again;
  const list = h("div", {});
  const refresh = () => {
    const words = a.q.toLowerCase().split(/\s+/).filter(Boolean);
    // What the server found for this very text, once it has answered; until then the loaded list, narrowed.
    const pool = words.length && a.found?.q === a.q ? a.found.meals : a.meals;
    const shown = pool.filter((m) => {
      const text = [m.title, ...m.items.map((it) => it.name)].join(" ").toLowerCase();
      return words.every((w) => text.includes(w));
    });
    list.replaceChildren(
      ...(shown.length
        ? shown.map((m) =>
            h(
              "button",
              { class: "card meal", onclick: () => { pickAgain(m); render(); } },
              thumbUrl(m)
                ? h("img", { src: thumbUrl(m), alt: "", loading: "lazy" })
                : h("div", { class: "nothumb" }),
              h(
                "div",
                { class: "grow" },
                h("div", { class: "title" }, m.title),
                h("div", { class: "muted small ellipsis" }, `${dayLabel(m.day)} · ${m.items.map((it) => it.name).join(", ")}`),
              ),
              h("div", { class: "kcal" }, round(totals(m.items).calories)),
            ),
          )
        : [h("p", { class: "muted" }, a.meals.length
            ? (a.failed === a.q ? "Could not search. Try again." : a.more && a.found?.q !== a.q ? "Looking…" : "No saved meal matches that.")
            : "You have not saved a meal yet.")]),
    );
    // A search that failed leaves the loaded meals narrowed by what was typed, which may be only some of the matches.
    if (shown.length && a.failed === a.q) list.prepend(h("p", { class: "muted small" }, "Could not search all your meals. Try again."));
  };
  refresh();
  // Only the latest 100 meals are loaded. When there are more, a search asks the server, which
  // looks through all of them; the answer is used only if the box still holds what was asked.
  const search = (q) => {
    clearTimeout(a.timer);
    a.failed = null;
    if (!a.more || !q.trim()) return;
    a.timer = setTimeout(async () => {
      try {
        const { meals } = await api("GET", `/api/meals/recent?q=${encodeURIComponent(q.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim())}`);
        if (state.again === a && a.q === q && !a.picked) {
          a.found = { q, meals };
          refresh();
        }
      } catch {
        // The screen says the search failed; any loaded meal that matches stays listed, and
        // typing again tries again.
        if (state.again === a && a.q === q && !a.picked) {
          a.failed = q;
          refresh();
        }
      }
    }, 300);
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { state.again = null; go("compose"); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Log a meal again"),
    ),
    h("p", { class: "muted" }, "Pick a meal you saved before. You can change how much of it you had."),
    (a.meals.length > 5 || a.more) &&
      h(
        "div",
        { class: "card" },
        h(
          "label",
          {},
          "Find a meal",
          h("input", {
            type: "search", value: a.q, placeholder: "e.g. chicken", autocapitalize: "none", maxlength: "100",
            oninput: (e) => {
              a.q = e.target.value;
              refresh();
              search(a.q);
            },
          }),
        ),
      ),
    state.error && h("div", { class: "error" }, state.error),
    list,
  );
}

function viewAgainAmount() {
  const a = state.again;
  const p = a.picked;
  const meal = p.meal;
  const before = totals(meal.items);

  // Redrawn in place as the amount is typed, so the keyboard stays up.
  const kcalLine = h("div", { class: "big" });
  const detail = h("div", { class: "planline" });
  const foods = h("div", {});
  const add = h("button", { class: "primary wide", type: "button" }, addToDayText());
  const change = h("button", { class: "link", type: "button" }, "Change the foods first");
  const refresh = () => {
    const items = scaledItems(p);
    add.disabled = change.disabled = !items;
    if (!items) {
      kcalLine.replaceChildren(h("span", { class: "unit" }, p.total ? "Enter the weight in grams." : "Enter how much you had."));
      detail.textContent = "";
      foods.replaceChildren();
      return;
    }
    const t = totals(items);
    kcalLine.replaceChildren(round(t.calories).toLocaleString(), h("span", { class: "unit" }, " kcal"));
    detail.textContent = `Protein ${round1(t.protein_g)} g, carbs ${round1(t.carbs_g)} g, fat ${round1(t.fat_g)} g.`;
    foods.replaceChildren(
      ...items.map((it) =>
        h(
          "div",
          { class: "weightrow foodrow" },
          h("span", { class: "grow" }, it.name, it.portion && h("span", { class: "muted small" }, ` · ${it.portion}`)),
          h("span", {}, `${it.calories.toLocaleString()} kcal`),
        ),
      ),
    );
  };
  refresh();

  const back = () => {
    if (a.meals) {
      a.picked = null;
      state.error = "";
      return render();
    }
    state.again = null;
    go("today");
  };
  const thumbFrom = meal.thumb_v ? meal.id : undefined;

  add.addEventListener("click", () => {
    const items = scaledItems(p);
    run("Saving…", async () => {
      const saved = await api("POST", "/api/meals", {
        day: state.day, source: "manual", slot: entrySlot(), title: meal.title, note: "", items, thumb_from: thumbFrom,
      });
      state.again = state.compose = null;
      state.view = "today";
      state.notice = photosRemovedNotice(saved);
      await loadDay();
    });
  });
  change.addEventListener("click", () => {
    state.draft = {
      id: null, day: state.day, source: "manual", title: meal.title, note: "", items: scaledItems(p),
      image: thumbUrl(meal),
      thumb: undefined, thumb_from: thumbFrom, ai: null,
    };
    state.again = state.compose = null;
    go("meal");
  });

  const lastTime = `${round(before.calories).toLocaleString()} kcal`;
  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: back }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Log it again"),
    ),
    h(
      "div",
      { class: "card stack" },
      h("div", { class: "productname" }, meal.title),
      h(
        "div",
        { class: "muted small" },
        p.total
          ? `Last time it weighed ${p.total.toLocaleString()} g and came to ${lastTime}.`
          : `Last time it came to ${lastTime}. Not every food in it has a weight saved, so say how much you had compared with then.`,
      ),
    ),
    h(
      "div",
      { class: "card stack" },
      h(
        "label",
        {},
        p.total ? "What it weighs this time, in grams" : "How much this time (1 is the same amount, 0.5 is half, 2 is double)",
        h("input", {
          ...NUMBER_INPUT, value: p.amount,
          oninput: (e) => {
            p.amount = e.target.value;
            refresh();
          },
        }),
      ),
      kcalLine,
      detail,
      foods,
      state.error && h("div", { class: "error" }, state.error),
      slotChooser(state),
      add,
      change,
    ),
  );
}

const G_PER_OZ = 28.3495;

/** "Add it to today", "Add it to yesterday" or "Add it to Fri, Nov 27", for the day on screen. */
function addToDayText() {
  const dayName = dayLabel(state.day);
  return `Add it to ${/^(Today|Yesterday)$/.test(dayName) ? dayName.toLowerCase() : dayName}`;
}

/**
 * How much of each food uses up the calories left, as whole grams, so the day never goes over.
 * `foods` are { perGram (kcal in a gram), protein, carbs, fat (grams per 100 g) }; `weights` say
 * how much of each in any scale (shares, or the grams last shown), all zero meaning equal;
 * `kcalToUse` is what the person typed. `pins` (null, one { index, grams }, or a list of them)
 * keep those foods at the grams given, and the others share the calories that remain in their
 * current proportions. A pin is cut to what fits in the calories alone; the one marked `typing`
 * is the food being typed now and is cut to what fits beside the other pins; if the pins still
 * do not fit (the calories were lowered after they were set), all of them are scaled down
 * together in proportion, each rounded down. A food that has no calories and is not pinned keeps
 * its weight, taken as grams, once any food is pinned. Returns null when no calories can be
 * counted, else { rows: [{ grams, calories, protein_g, carbs_g, fat_g }], grams, calories,
 * protein_g, carbs_g, fat_g, exact, unused, showUnused } where `exact` is each food's unrounded
 * grams, to use as the next weights, and `unused` is the calories left over; `showUnused` says
 * it is worth telling the person: 1 or more with no food left to refill, else more than rounding
 * down to whole grams of the refilled foods can explain.
 * What the rows hold is what is saved, and their calories add up to at most `kcalToUse`.
 */
function useUpSplit(foods, weights, kcalToUse, pins = null) {
  const budget = Math.min(num(kcalToUse), 20000); // no more than a meal saves with (Item in server/app.js)
  const perGram = foods.map((f) => num(f.perGram));
  let w = foods.map((_, i) => num(weights[i]));
  if (!w.some((x) => x > 0)) w = w.map(() => 1);
  const held = new Map(); // index -> grams
  let typing = -1;
  for (const p of pins ? (Array.isArray(pins) ? pins : [pins]) : []) {
    if (!(p.index >= 0 && p.index < foods.length)) continue;
    const g = Math.min(Math.floor(num(p.grams)), 20000);
    held.set(p.index, perGram[p.index] > 0 ? Math.min(g, Math.floor(budget / perGram[p.index])) : g);
    if (p.typing) typing = p.index;
  }
  const heldKcal = (skip = -1) => [...held].reduce((sum, [i, g]) => (i === skip ? sum : sum + g * perGram[i]), 0);
  if (typing >= 0 && perGram[typing] > 0) {
    held.set(typing, Math.min(held.get(typing), Math.floor(Math.max(0, budget - heldKcal(typing)) / perGram[typing])));
  }
  if (heldKcal() > budget) {
    const scale = budget / heldKcal();
    for (const [i, g] of held) held.set(i, Math.floor(g * scale));
  }
  let exact;
  if (held.size) {
    const free = foods.map((_, i) => i).filter((i) => !held.has(i) && perGram[i] > 0);
    const rest = Math.max(0, budget - heldKcal());
    let denom = free.reduce((sum, i) => sum + w[i] * perGram[i], 0);
    const equal = !(denom > 0); // the foods left to refill all weigh nothing: share equally
    if (equal) denom = free.reduce((sum, i) => sum + perGram[i], 0);
    exact = w.map((x, i) => (held.has(i) ? held.get(i) : perGram[i] > 0 ? (denom > 0 ? (rest * (equal ? 1 : x)) / denom : 0) : x));
  } else {
    const denom = w.reduce((sum, x, i) => sum + x * perGram[i], 0);
    if (!(denom > 0) || !Number.isFinite(denom)) return null;
    exact = w.map((x) => (budget * x) / denom);
  }
  const grams = exact.map((g) => (Number.isFinite(g) ? Math.min(Math.floor(g), 20000) : 0));
  const exactKcal = grams.map((g, i) => g * perGram[i]);
  const calories = exactKcal.map(round);
  // Rounding each food's calories to the nearest could add up to more than was left (two foods
  // at 100.5 give 202); take one back from the foods that rounded up until the sum fits.
  const limit = Math.floor(budget);
  let over = calories.reduce((a, b) => a + b, 0) - limit;
  while (over > 0) {
    let at = -1;
    for (let i = 0; i < calories.length; i++) {
      if (calories[i] > Math.floor(exactKcal[i]) && (at < 0 || calories[i] - exactKcal[i] > calories[at] - exactKcal[at])) at = i;
    }
    if (at < 0) break;
    calories[at]--;
    over--;
  }
  const most = (n, i) => Math.min(round1((n * grams[i]) / 100), 2000);
  const rows = grams.map((g, i) => ({
    grams: g, calories: calories[i],
    protein_g: most(foods[i].protein, i), carbs_g: most(foods[i].carbs, i), fat_g: most(foods[i].fat, i),
  }));
  const sum = (key) => rows.reduce((a, r) => a + r[key], 0);
  const total = sum("calories");
  const unused = Math.max(0, limit - total);
  const refilled = perGram.filter((x, i) => x > 0 && !held.has(i));
  const noise = refilled.length ? refilled.reduce((a, b) => a + b, 0) + 0.5 * refilled.length + 1 : 0;
  return {
    rows, exact,
    grams: sum("grams"), calories: total,
    protein_g: round1(sum("protein_g")), carbs_g: round1(sum("carbs_g")), fat_g: round1(sum("fat_g")),
    unused, showUnused: unused >= 1 && unused >= noise,
  };
}

// ---------- the pins of "Use up what's left" (two, three or four foods) ----------
//
// `found` is { foods: [{ kcal, protein, carbs, fat (per 100 g) }], weights, pins, typing }. A pin
// ({ [food index]: grams }) remembers the grams the person typed, or the grams shown when they
// tapped Keep; only the person changes it (typing, leaving the field, Keep), never a change of
// the calories, which only changes what is shown. `typing` is the food whose field has the
// cursor (-1 for none). The page draws, saves and acts on `useUpAnswer` and nothing else. Two
// foods hold their split the same way, and have a slider as well (`useUpSlide`, `useUpSliderAt`).

/** The grams a typed text means: a number of 0 or more, else null (empty, "-5", "abc"). */
function useUpTyped(text) {
  const t = String(text).trim();
  const n = t === "" ? NaN : Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The one answer for what is on screen now, which the display, Keep and Add all use. */
function useUpAnswer(found, kcalToUse) {
  const foods = found.foods.map((x) => ({ perGram: num(x.kcal) / 100, protein: x.protein, carbs: x.carbs, fat: x.fat }));
  const pins = Object.entries(found.pins).map(([i, grams]) => ({ index: Number(i), grams, typing: Number(i) === found.typing }));
  return useUpSplit(foods, found.weights, kcalToUse, pins);
}

/**
 * Make the weights what is shown, so a food kept now, or released later, starts from the grams on
 * screen and the foods left to share keep the proportions they have now.
 */
function useUpSettle(found, kcalToUse) {
  const r = useUpAnswer(found, kcalToUse);
  if (!r) return;
  const pinned = (j) => j in found.pins;
  const moved = r.exact.some((g, j) => !pinned(j) && num(found.foods[j].kcal) > 0 && g > 0);
  found.weights = found.weights.map((old, j) => (pinned(j) || num(found.foods[j].kcal) <= 0 || moved ? r.exact[j] : old));
}

/** The person typed `text` in food i's field: a number pins it; anything else lets it go. */
function useUpType(found, kcalToUse, i, text) {
  useUpSettle(found, kcalToUse);
  const grams = useUpTyped(text);
  if (grams === null) delete found.pins[i]; // the field stays as it is until the person leaves it
  else found.pins[i] = grams;
  found.typing = i;
}

/** The person left the field: the pin keeps what is shown, which is what fits beside the other pins. */
function useUpLeave(found, kcalToUse) {
  const i = found.typing;
  if (i < 0) return;
  const r = useUpAnswer(found, kcalToUse);
  if (r && i in found.pins) found.pins[i] = Math.min(Math.floor(found.pins[i]), r.rows[i].grams);
  found.typing = -1;
}

/** The person tapped Keep on food i: a kept food is let go, any other is kept at the grams it shows. */
function useUpKeep(found, kcalToUse, i) {
  useUpLeave(found, kcalToUse);
  useUpSettle(found, kcalToUse);
  if (i in found.pins) delete found.pins[i];
  else found.pins[i] = useUpAnswer(found, kcalToUse)?.rows[i].grams ?? 0;
}

/**
 * The person moved the slider of two foods to `v` (0 to 1000, the second food's part by weight):
 * every pin is let go and the weights are the split, so the same position gives the same grams as
 * ever. Anything that is not a number is the middle.
 */
function useUpSlide(found, v) {
  const n = Number(v);
  const at = Number.isFinite(n) ? Math.min(1000, Math.max(0, Math.round(n))) : 500;
  found.pins = {};
  found.typing = -1;
  found.weights = [1000 - at, at];
}

/**
 * Where the slider of two foods sits for what is on screen: the second food's share of the two
 * grams shown, 0 to 1000. `current` is kept when there is no split to show (both foods at 0 g, or
 * no calories to count).
 */
function useUpSliderAt(found, kcalToUse, current) {
  const r = useUpAnswer(found, kcalToUse);
  const total = r ? r.rows[0].grams + r.rows[1].grams : 0;
  return total > 0 ? Math.round((1000 * r.rows[1].grams) / total) : current;
}
// end of the pins of "Use up what's left"

// ---------- recent lookups (issue #251) ----------
// The person's newest AI lookups on "Use up what's left", kept on the server, so the same food
// again uses no AI. Whether typed text matches a saved one is the server's to say (lookupKey in
// server/lookups.js); the page lists them and narrows the list by what is typed in its box.

/** The list with `entry` first, as the server now has it: moved up or new, and any past `max` gone. */
function withLookupOnTop(list, entry, max) {
  return [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, max > 0 ? max : undefined);
}

/** The saved lookups whose text holds every word typed in the box, case ignored. */
function lookupsMatching(list, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => words.every((w) => e.text.toLowerCase().includes(w)));
}
// ---------- end of recent lookups ----------

/** When a saved lookup was last used, for its line in the list: "today", "yesterday", "on Mon, Dec 1". */
function usedWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "before";
  const label = dayLabel(localDay(d));
  return /^(Today|Yesterday)$/.test(label) ? label.toLowerCase() : `on ${label}`;
}

/** The screen's copy of a lookup's answer: one food as it always was, or several with their split. */
function foundFromLookup(food) {
  const found = {
    name: food.name, kcal: food.kcal_per_100g, grams: 100,
    protein: food.protein_per_100g, carbs: food.carbs_per_100g, fat: food.fat_per_100g,
    unit_plural: food.unit_plural, unit_g: food.unit_g, notes: food.notes,
  };
  if (Array.isArray(food.foods) && food.foods.length > 1) {
    const list = food.foods;
    found.foods = list.map((x) => ({
      name: x.name, kcal: x.kcal_per_100g, protein: x.protein_per_100g, carbs: x.carbs_per_100g, fat: x.fat_per_100g,
      unit_plural: x.unit_plural, unit_g: x.unit_g,
    }));
    found.name = food.title || food.name;
    found.weights = list.map((x) => num(x.share));
    found.pins = {};
    found.typing = -1;
  }
  return found;
}

/** Changes the screen's list of saved lookups, and says it changed, so a load still under way asks again. */
function changeLookups(f, change) {
  f.listChanges = (f.listChanges ?? 0) + 1;
  if (Array.isArray(f.lookups)) f.lookups = change(f.lookups);
}

/**
 * Fills the screen from what a lookup route sent: { food, saved (the entry, or null when nothing was
 * saved), reused (no AI was asked) }. An answer that is not a food is an error, and changes nothing.
 */
function applyLookup(f, r) {
  if (!r.food.is_food) throw new Error(r.food.notes || "The AI does not know that as a food.");
  f.found = foundFromLookup(r.food);
  f.lookupId = r.saved?.id ?? null; // a meal saved from it marks it logged
  f.reused = r.reused ? r.saved : null;
  if (r.saved) changeLookups(f, (list) => withLookupOnTop(list, r.saved, f.lookupsMax));
}

/** Loads the person's saved lookups into the screen, and shows them if it is still open. */
async function loadLookups(f) {
  const changes = f.listChanges;
  try {
    const { lookups, max } = await api("GET", "/api/foods/lookups");
    if (f.listChanges !== changes) return loadLookups(f); // changed while asking: ask again
    f.lookups = lookups;
    f.lookupsMax = max;
  } catch {
    if (!Array.isArray(f.lookups)) f.lookups = false; // could not load: the screen works without it
  }
  if (state.finish === f && state.view === "finish") f.paintLookups?.();
}

/**
 * How much of a food, or of a few foods eaten together, uses up the calories left. The person
 * names the food and the AI gives its calories per 100 g (for a combination, each food apart
 * with a starting split), or they type the calories and grams from a label themselves.
 */
function viewFinish() {
  const f = state.finish;
  // { name, kcal, grams, protein, carbs, fat (per 100 g), unit_plural, unit_g, notes }; for
  // foods eaten together also foods: [{ name, kcal, protein, carbs, fat (per 100 g), unit_plural,
  // unit_g }], weights (the split, summing to anything), pins ({ [food index]: grams } for each
  // food the person typed grams for or tapped Keep on; they stay at those grams and the others
  // share what is left) and typing (see the pins block above).
  const found = f.found;
  const many = found?.foods;

  // Text that matches a saved lookup is answered from it by the server, with no AI call.
  const lookUp = (e) => {
    e.preventDefault();
    run("Looking it up…", async () => applyLookup(f, await api("POST", "/api/foods/lookup", { food: f.food })));
  };
  const fromLabel = () => {
    f.found = { name: f.food.trim(), kcal: "", grams: "", protein: 0, carbs: 0, fat: 0, unit_plural: "", unit_g: 0, notes: "" };
    f.lookupId = null;
    f.reused = null;
    state.error = "";
    render();
  };

  // The saved lookups. A tap or Ask again fills the screen above the list, so it is brought into view.
  const reveal = () => root.querySelector(state.error ? ".error" : ".usefound")?.scrollIntoView({ block: "start" });
  // A lookup that is no longer saved (removed elsewhere, or pushed out) leaves the list.
  const gone = (e) => (err) => {
    if (err.status === 404) changeLookups(f, (list) => list.filter((x) => x.id !== e.id));
    throw err;
  };
  const useSaved = (e) =>
    run("Loading…", async () => {
      const r = await api("POST", `/api/foods/lookups/${e.id}/use`).catch(gone(e));
      applyLookup(f, r);
      f.food = r.saved.text;
    }).then(reveal);
  const askAgain = (e) =>
    run("Asking the AI again…", async () => {
      const r = await api("POST", `/api/foods/lookups/${e.id}/ask`).catch(gone(e));
      applyLookup(f, r);
      f.food = r.saved?.text ?? e.text;
    }).then(reveal);
  const removeSaved = (e) =>
    run("", async () => {
      await api("DELETE", `/api/foods/lookups/${e.id}`).catch((err) => {
        if (err.status !== 404) throw err; // already gone is removed
      });
      changeLookups(f, (list) => list.filter((x) => x.id !== e.id));
      if (f.lookupId === e.id) f.lookupId = null;
      if (f.reused?.id === e.id) f.reused = null;
    });
  const lookupRow = (e) =>
    h(
      "div",
      { class: "lookup" },
      h("button", { class: "lookupuse", type: "button", "aria-label": `Use ${e.text}`, onclick: () => useSaved(e) }, e.text),
      h(
        "div",
        { class: "lookupline" },
        h("span", { class: "muted small" }, `Used ${usedWhen(e.used_at)}`, e.logged && [" · ", h("span", { class: "lookuplogged" }, "✓ logged")]),
        h(
          "span",
          { class: "lookupacts" },
          h("button", { class: "link", type: "button", "aria-label": `Ask the AI again about ${e.text}`, onclick: () => askAgain(e) }, "Ask again"),
          h("button", { class: "link danger", type: "button", "aria-label": `Remove ${e.text}`, onclick: () => removeSaved(e) }, "Remove"),
        ),
      ),
    );
  // Redrawn in place: the rows as the box is typed in (so the keyboard stays up), the whole list when it loads.
  const lookupRows = h("div", { class: "lookups" });
  const filterBox = h("input", {
    type: "search", value: f.filter ?? "", placeholder: "Find a lookup", "aria-label": "Find a recent lookup",
    autocapitalize: "none", maxlength: "100",
    oninput: (e) => {
      f.filter = e.target.value;
      paintRows();
    },
  });
  const lookupBox = h("div", { class: "stack" });
  const note = (text) => h("p", { class: "muted small nothing" }, text);
  const paintRows = () => {
    const all = f.lookups;
    if (all === null || all === undefined) return lookupRows.replaceChildren(note("Loading…"));
    if (all === false) return lookupRows.replaceChildren(note("Could not load your recent lookups."));
    if (!all.length) return lookupRows.replaceChildren(note("Foods you look up with the AI are kept here, so the same food again uses no AI."));
    const shown = lookupsMatching(all, f.filter ?? "");
    lookupRows.replaceChildren(...(shown.length ? shown.map(lookupRow) : [note("No recent lookup matches that.")]));
  };
  // The box is there once the list is long enough to need it, as on "Log a meal again".
  f.paintLookups = () => {
    lookupBox.replaceChildren(...(Array.isArray(f.lookups) && f.lookups.length > 5 ? [filterBox] : []), lookupRows);
    paintRows();
  };
  f.paintLookups();

  // The answer is redrawn in place as numbers are typed, so the keyboard stays up.
  const amount = h("div", { class: "big" });
  const detail = h("div", { class: "planline" });
  const add = h("button", { class: "primary wide", type: "button" }, addToDayText());
  /** What the screen works out now: one food's answer as it always was, or the split of several. */
  const answer = () => {
    if (!many) {
      return useUpSplit([{ perGram: num(found.kcal) / num(found.grams), protein: found.protein, carbs: found.carbs, fat: found.fat }], [1], f.kcal);
    }
    return useUpAnswer(found, f.kcal);
  };
  // One row for each food of a combination, built once and filled in place.
  const rowCells = many
    ? many.map((x, i) => {
        const cells = {
          kcal: h("div", { class: "ukcal" }),
          measure: h("div", { class: "muted small" }),
        };
        {
          cells.grams = h("input", {
            ...NUMBER_INPUT, class: "ugrams", "aria-label": `Grams of ${x.name}`,
            oninput: (e) => {
              useUpType(found, f.kcal, i, e.target.value);
              refresh();
            },
            // A weight that did not fit shows what fits once the person has left the field.
            onblur: () => {
              useUpLeave(found, f.kcal);
              refresh();
            },
          });
          cells.keep = h("button", {
            class: "ukeep", type: "button", "aria-pressed": "false", "aria-label": `Keep ${x.name} at this weight`,
            onclick: () => {
              useUpKeep(found, f.kcal, i);
              refresh();
            },
          }, "Keep");
        }
        return cells;
      })
    : [];
  const totalGrams = h("div", { class: "ugrams" });
  const totalKcal = h("div", { class: "ukcal" });
  const noCalories = h("div", { class: "muted" }, "These foods have no calories to count.");
  const unused = h("div", { class: "muted small uunused", hidden: true });
  // Two foods: the slider, one node for good; the thumb follows the grams unless it is being dragged.
  const slideInput =
    many?.length === 2 &&
    h("input", {
      type: "range", min: "0", max: "1000", step: "1", value: 500, "aria-label": `Split between ${many[0].name} and ${many[1].name}`,
      oninput: (e) => {
        useUpSlide(found, e.target.value);
        refresh(true);
      },
    });
  const refresh = (sliding = false) => {
    if (!found) return;
    const a = answer();
    if (many) {
      add.disabled = !a || a.grams < 1;
      noCalories.hidden = Boolean(a);
      many.forEach((x, i) => {
        const r = a?.rows[i];
        const cells = rowCells[i];
        if (i !== found.typing) cells.grams.value = r ? r.grams : 0; // the field being typed in is left as typed
        const kept = i in found.pins;
        cells.keep.setAttribute("aria-pressed", String(kept));
        cells.keep.classList.toggle("on", kept);
        cells.keep.textContent = kept ? "✓ Keep" : "Keep";
        cells.kcal.textContent = `${(r ? r.calories : 0).toLocaleString()} kcal`;
        const count = r && x.unit_plural && x.unit_g > 0 ? round1(r.grams / x.unit_g) : 0;
        cells.measure.textContent = x.unit_plural && x.unit_g > 0 ? `about ${count} ${x.unit_plural}` : "";
      });
      totalGrams.textContent = `${(a ? a.grams : 0).toLocaleString()} g`;
      totalKcal.textContent = `${(a ? a.calories : 0).toLocaleString()} kcal`;
      unused.hidden = !a?.showUnused;
      unused.textContent = a?.showUnused ? `${a.unused.toLocaleString()} kcal still unused` : "";
      detail.textContent = a ? `Protein ${a.protein_g} g, carbs ${a.carbs_g} g, fat ${a.fat_g} g.` : "";
      if (slideInput && !sliding) slideInput.value = useUpSliderAt(found, f.kcal, Number(slideInput.value));
      return;
    }
    add.disabled = !a || a.grams < 1 || !found.name.trim();
    if (!a) {
      amount.replaceChildren(h("span", { class: "unit" }, "Enter the calories and the grams they are in."));
      detail.textContent = "";
      return;
    }
    amount.replaceChildren(`${a.grams.toLocaleString()} g`, h("span", { class: "unit" }, found.name ? ` of ${found.name}` : ""));
    const parts = [`That is ${a.calories.toLocaleString()} kcal, about ${round1(a.grams / G_PER_OZ)} oz`];
    if (found.unit_plural && found.unit_g > 0) {
      const count = round1(a.grams / found.unit_g);
      parts.push(`or ${count} ${count === 1 && found.unit_one ? found.unit_one : found.unit_plural} at ${round1(found.unit_g)} g each`);
    }
    const macros = found.protein || found.carbs || found.fat
      ? ` Protein ${a.protein_g} g, carbs ${a.carbs_g} g, fat ${a.fat_g} g.`
      : "";
    detail.textContent = `${parts.join(", ")}.${macros}`;
  };
  const field = (obj, key, attrs) =>
    h("input", {
      value: obj[key],
      oninput: (e) => {
        obj[key] = e.target.value;
        refresh();
      },
      ...attrs,
    });
  const number = { type: "number", inputmode: "decimal", min: "0", step: "any", onfocus: (e) => e.target.select() };

  add.addEventListener("click", () => {
    const a = answer();
    // A food at 0 g is left out. One food is named as it always was; a combination by its title.
    const items = (many ?? [found]).flatMap((x, i) =>
      a.rows[i].grams >= 1
        ? [{
            name: x.name.trim(), portion: `${a.rows[i].grams} g`, grams: a.rows[i].grams,
            calories: a.rows[i].calories, protein_g: a.rows[i].protein_g, carbs_g: a.rows[i].carbs_g, fat_g: a.rows[i].fat_g,
          }]
        : [],
    );
    run("Saving…", async () => {
      await api("POST", "/api/meals", {
        day: state.day, source: "manual", slot: entrySlot(), title: found.name.trim(), note: "", items, lookup_id: f.lookupId ?? undefined,
      });
      state.finish = null;
      state.view = "today";
      await loadDay();
    });
  });
  refresh();

  // Two foods: the slider is a quick way to shift the split; it lets go of every kept weight.
  const slider =
    slideInput &&
    h(
      "div",
      { class: "usesplit" },
      slideInput,
      h("div", { class: "usesplitends muted small" }, h("span", {}, `More ${many[0].name}`), h("span", {}, `More ${many[1].name}`)),
    );

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { state.finish = null; go("today"); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Use up what's left"),
    ),
    h("p", { class: "muted" }, "Name a food to see how many grams of it fit in the calories you have left."),
    h(
      "form",
      { class: "card stack", onsubmit: lookUp },
      h("label", {}, "Calories to use", field(f, "kcal", { ...number, required: true })),
      h(
        "label",
        {},
        "Food",
        h("input", {
          value: f.food, required: true, maxlength: "200", placeholder: "e.g. peanut butter, cooked rice, cheddar",
          oninput: (e) => (f.food = e.target.value),
        }),
      ),
      h(
        "div",
        { class: "row" },
        h("button", { class: `grow${found ? "" : " primary"}`, type: "submit" }, found ? "Look up another food" : "Look it up with AI"),
        h("button", { class: "grow", type: "button", onclick: () => startScan("finish") }, "Scan a barcode"),
      ),
      // What is left (issue #65). The button stays: a food looked up before is answered from the
      // recent lookups with no AI, whatever is left.
      state.user.ai &&
        h(
          "div",
          { class: "muted small" },
          aiOut(state.user.ai) ? `${aiOutText(state.user.ai)} A food you looked up before still needs no AI.` : aiLeftText(state.user.ai),
        ),
      !found && h("button", { class: "link", type: "button", onclick: fromLabel }, "I have the label, so I will enter its calories"),
    ),
    state.error && h("div", { class: "error" }, state.error),
    found &&
      h(
        "div",
        { class: "card stack usefound" },
        f.reused &&
          h(
            "div",
            { class: "muted small reusednote" },
            // The saved text, which may not be what was typed now, so a wrong match can be seen.
            h("span", {}, `From your recent lookup “${f.reused.text}”, so no AI was used.`),
            h("button", { class: "link", type: "button", onclick: () => askAgain(f.reused) }, "Ask the AI again"),
          ),
        many
          ? [
              h(
                "div",
                { class: "usefoods" },
                many.map((x, i) =>
                  h(
                    "div",
                    { class: "usefood withkeep" },
                    h("div", { class: "unameline" }, h("div", { class: "uname" }, x.name), rowCells[i].keep),
                    h("div", { class: "ufoodline" }, h("div", { class: "ugramsbox" }, rowCells[i].grams, " g"), rowCells[i].measure, rowCells[i].kcal),
                  ),
                ),
                h("div", { class: "usefood usetotal" }, totalGrams, h("div", { class: "uname" }, "Total"), totalKcal),
                unused,
              ),
              h(
                "div",
                { class: "muted small" },
                many.length > 2
                  ? "A weight you type is kept, and the other foods share what is left. Tap Keep to hold a food at the weight it shows."
                  : "A weight you type is kept, and the other food fills what is left. The slider below moves both foods and lets go of any weight you kept.",
              ),
              noCalories,
              slider,
              detail,
            ]
          : [
              amount,
              detail,
              h("label", {}, "Food name", field(found, "name", { maxlength: "120" })),
              h(
                "div",
                { class: "row" },
                h("label", { class: "grow" }, "Calories", field(found, "kcal", number)),
                h("label", { class: "grow" }, "in this many grams", field(found, "grams", number)),
              ),
              h("div", { class: "muted small" }, "If you have the package, put the calories and grams of one serving from its label here."),
            ],
        found.notes && h("div", { class: "muted small" }, found.notes),
        found.credit && h("div", { class: "muted small" }, found.credit),
        labelReport(found.product),
        slotChooser(state),
        add,
      ),
    h("div", { class: "card" }, h("h2", { class: "cardtitle" }, "Recent lookups"), lookupBox),
  );
}

// ---------- barcodes ----------

// ---------- what a scanned code holds (issue #100) ----------
//
// Text read from a code on a package was printed by a stranger, so it is hostile input here: it
// is cut to a length before anything reads it, walked a character at a time (no regular
// expression that could backtrack), and never opened, fetched, or shown, as a link or as text.
// Only digits leave this block, and only those go to the server.

// The grocery barcodes, read exactly as before #100. The vendored reader names a UPC-A "ean_13".
const BARCODE_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
// The codes read since #100: QR, Micro QR and Data Matrix (a GS1 Digital Link address or GS1
// element string can carry the product number), GS1 DataBar (loose produce, some packs), and ITF,
// read only to say that an ITF-14 is a case's barcode. The browser's own reader may lack some.
const MORE_FORMATS = ["qr_code", "micro_qr_code", "data_matrix", "databar", "databar_expanded", "databar_limited", "itf"];
const CODE_TEXT_MAX = 2048; // longer than any GS1 code needs; a longer one is not read at all
const GS = "\x1d"; // how a reader passes on GS1's FNC1 separator (General Specifications 26.0, 7.8.4)
// The symbology identifiers of GS1 Data Matrix, GS1 QR Code and GS1 DataBar (7.8), which a reader
// may put before an element string. Any other "]" start is not taken for one.
const GS1_SYMBOLOGY_IDS = new Set(["]d2", "]Q3", "]e0"]);
// Every GS1 Application Identifier, from GS1's Barcode Syntax Dictionary (github.com/gs1/
// gs1-syntax-dictionary, read 2026-12-02), which restates section 3 of the General Specifications.
// The Dictionary is under the Apache License 2.0 (public/vendor/gs1-syntax-dictionary.LICENSE.txt, linked
// from licenses.html). Its header names these copyright holders:
//   Copyright (c) 2020-2021 BWIPP project. https://bwipp.terryburton.co.uk/
//   Copyright (c) 2020-2021 Zint Project. https://zint.org.uk/
//   Copyright (c) 2021-2026 GS1 AISBL
// This table is changed from it: reformatted into a compact form (each entry one short code such as 10+=X..20, many to a line) and
// reduced to each identifier's
// number or range, whether its length is predefined, whether it goes with a GTIN, and the length and
// character set of its parts.
// Each entry: the AI or a range, "*" when its length is predefined so no separator follows it
// (table 7-6), "+" when GS1 says it goes with a GTIN (its "req" names 01), then its parts: N digits,
// X the 82 characters of GS1's set 82, Y set 39, Z base64url; "N6" exactly 6, "X..20" 1 to 20 (only
// a last part varies), "[...]" a part that may be left off at the end.
const GS1_AI_TABLE =
  "00*=N18 01*=N14 02*=N14 03*=N14 10+=X..20 11*+=N6 12*=N6 13*+=N6 15*+=N6 16*+=N6 17*+=N6 20*+=N2 " +
  "21+=X..20 22+=X..20 235+=X..28 240+=X..30 241+=X..30 242+=N..6 243+=X..20 250+=X..30 251+=X..30 " +
  "253=N13,[X..17] 254=X..20 255=N13,[N..12] 30+=N..8 3100-3105*+=N6 3110-3115*+=N6 3120-3125*+=N6 " +
  "3130-3135*+=N6 3140-3145*+=N6 3150-3155*+=N6 3160-3165*+=N6 3200-3205*+=N6 3210-3215*+=N6 " +
  "3220-3225*+=N6 3230-3235*+=N6 3240-3245*+=N6 3250-3255*+=N6 3260-3265*+=N6 3270-3275*+=N6 " +
  "3280-3285*+=N6 3290-3295*+=N6 3300-3305*+=N6 3310-3315*+=N6 3320-3325*+=N6 3330-3335*+=N6 " +
  "3340-3345*+=N6 3350-3355*+=N6 3360-3365*+=N6 3370-3375*+=N6 3400-3405*+=N6 3410-3415*+=N6 " +
  "3420-3425*+=N6 3430-3435*+=N6 3440-3445*+=N6 3450-3455*+=N6 3460-3465*+=N6 3470-3475*+=N6 " +
  "3480-3485*+=N6 3490-3495*+=N6 3500-3505*+=N6 3510-3515*+=N6 3520-3525*+=N6 3530-3535*+=N6 " +
  "3540-3545*+=N6 3550-3555*+=N6 3560-3565*+=N6 3570-3575*+=N6 3600-3605*+=N6 3610-3615*+=N6 " +
  "3620-3625*+=N6 3630-3635*+=N6 3640-3645*+=N6 3650-3655*+=N6 3660-3665*+=N6 3670-3675*+=N6 " +
  "3680-3685*+=N6 3690-3695*+=N6 37=N..8 3900-3909=N..15 3910-3919=N3,N..15 3920-3929+=N..15 " +
  "3930-3939=N3,N..15 3940-3943=N4 3950-3955=N6 400=X..30 401=X..30 402=N17 403=X..30 410*=N13 411*=N13 " +
  "412*=N13 413*=N13 414*=N13 415*=N13 416*=N13 417*=N13 420=X..20 421=N3,X..9 422+=N3 " +
  "423+=N3,[N3],[N3],[N3],[N3] 424+=N3 425+=N3,[N3],[N3],[N3],[N3] 426+=N3 427+=X..3 4300=X..35 4301=X..35 " +
  "4302=X..70 4303=X..70 4304=X..70 4305=X..70 4306=X..70 4307=X2 4308=X..30 4309=N10,N10 4310=X..35 " +
  "4311=X..35 4312=X..70 4313=X..70 4314=X..70 4315=X..70 4316=X..70 4317=X2 4318=X..20 4319=X..30 " +
  "4320=X..35 4321=N1 4322=N1 4323=N1 4324=N6,N4 4325=N6,N4 4326=N6 4330=N6,[X1] 4331=N6,[X1] 4332=N6,[X1] " +
  "4333=N6,[X1] 7001+=N13 7002+=X..30 7003+=N6,N4 7004+=N..4 7005+=X..12 7006+=N6 7007+=N6,[N6] 7008+=X..3 " +
  "7009+=X..10 7010+=X..2 7011+=N6,[N4] 7020+=X..20 7021+=X..20 7022+=X..20 7023=X..30 7030+=N3,X..27 " +
  "7031+=N3,X..27 7032+=N3,X..27 7033+=N3,X..27 7034+=N3,X..27 7035+=N3,X..27 7036+=N3,X..27 " +
  "7037+=N3,X..27 7038+=N3,X..27 7039+=N3,X..27 7040=N1,X1,X1,X1 7041=X..4 710+=X..20 711+=X..20 " +
  "712+=X..20 713+=X..20 714+=X..20 715+=X..20 716+=X..20 717+=X..20 7230+=X2,X..28 7231+=X2,X..28 " +
  "7232+=X2,X..28 7233+=X2,X..28 7234+=X2,X..28 7235+=X2,X..28 7236+=X2,X..28 7237+=X2,X..28 " +
  "7238+=X2,X..28 7239+=X2,X..28 7240+=X..20 7241=N2 7242=X..25 7250=N8 7251=N8,N4 7252=N1 7253=X..40 " +
  "7254=X..40 7255=X..10 7256=X..90 7257=X..70 7258=X3 7259=X..40 8001+=N4,N5,N3,N1,N1 8002=X..20 " +
  "8003=N1,N13,[X..16] 8004=X..30 8005+=N6 8006=N14,N4 8007=X..34 8008+=N6,N2,[N2],[N2] 8009+=X..50 " +
  "8010=Y..30 8011=N..12 8012+=X..20 8013=X..25 8014+=X..25 8017=N18 8018=N18 8019=N..10 8020=X..25 " +
  "8026=N14,N4 8030+=Z..90 8040+=N15 8041+=N15 8042+=N32 8043+=N18,[N..2] 8110=X..70 8111=N4 8112=X..70 " +
  "8200+=X..70 90=X..30 91-99=X..90 ";
// The characters each kind of part may hold (General Specifications 7.11; URI Syntax 4.2).
const GS1_CHARSETS = {
  N: "0123456789",
  X: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!\"%&'()*+,-./:;<=>?_",
  Y: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ#-/",
  Z: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_=",
};
/**
 * The table as a Map from each AI to { size, withGtin, parts }, where size is the data's whole
 * length when it is predefined, else 0; and each AI's own length, by its first two digits.
 */
const GS1_AIS = new Map();
const GS1_AI_LENGTH = new Map();
for (const entry of GS1_AI_TABLE.trim().split(" ")) {
  const [head, spec] = entry.split("=");
  const [from, to = from] = head.replaceAll("*", "").replaceAll("+", "").split("-");
  const parts = spec.split(",").map((p) => {
    const optional = p[0] === "[";
    const bare = optional ? p.slice(1, -1) : p;
    const variable = bare.includes("..");
    const max = Number(bare.slice(variable ? 3 : 1));
    return { set: GS1_CHARSETS[bare[0]], min: variable ? 1 : max, max, optional };
  });
  const size = head.includes("*") ? parts.reduce((n, p) => n + p.max, 0) : 0;
  for (let n = Number(from); n <= Number(to); n++) {
    const ai = String(n).padStart(from.length, "0");
    GS1_AIS.set(ai, { size, withGtin: head.includes("+"), parts });
    GS1_AI_LENGTH.set(ai.slice(0, 2), ai.length);
  }
}
// The key qualifiers that may follow a GTIN in a Digital Link address, in the only order allowed
// (URI Syntax 1.7.0, 4.5): 22, then 10, then 21, each at most once; or 235 alone.
const GTIN_QUALIFIERS = ["22", "10", "21", "235"];

const allDigits = (s) => {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) if (s[i] < "0" || s[i] > "9") return false;
  return true;
};

/** Whether an AI's data is what GS1 defines for it: each part's length and characters, in order. */
function gs1DataFits(ai, data) {
  let at = 0;
  for (const part of GS1_AIS.get(ai).parts) {
    if (at === data.length && part.optional) return true;
    const take = part.min === part.max ? part.max : data.length - at;
    if (take < part.min || take > part.max || at + take > data.length) return false;
    for (let i = at; i < at + take; i++) if (!part.set.includes(data[i])) return false;
    at += take;
  }
  return at === data.length;
}

/** Whether 8 to 14 digits end in the right GTIN check digit. */
function gtinCheckDigitOk(digits) {
  if (digits.length < 8 || digits.length > 14 || !allDigits(digits)) return false;
  const g = digits.padStart(14, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(g[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(g[13]);
}

/**
 * A GTIN-14 as what the lookup takes, or why it is not looked up. The first digit (GS1 calls it
 * the indicator) is 0 for a single item; 1 to 8 name a case or pack of identical items, and 9 an
 * item sold by weight that never crosses a till (General Specifications 26.0, 2.1.7.2 and 2.1.10).
 * A single item's number is sent as the server's `displayBarcode` writes it: 8 digits for an
 * EAN-8, else 13, so a UPC-A goes as the same 13 digits the vendored reader gives for one.
 */
function gtinOutcome(gtin14) {
  if (gtin14.length !== 14 || !gtinCheckDigitOk(gtin14)) return null;
  if (gtin14[0] === "9") return { kind: "weighed" };
  if (gtin14[0] !== "0") return { kind: "case" };
  let i = 0;
  while (i < 13 && gtin14[i] === "0") i++;
  if (i === 13) return { kind: "text" }; // all zeros: a placeholder, no product's number
  const bare = gtin14.slice(i);
  return { code: bare.length <= 8 ? bare.padStart(8, "0") : bare.padStart(13, "0") };
}

/**
 * The GTIN-14 in a GS1 element string, or null. Takes the string as a reader passes it on (each
 * AI's digits, then its data, then a GS unless the AI's length is predefined), with or without one
 * of the symbology identifiers above or a leading GS, or as printed under a barcode, with each AI
 * in parentheses. Nothing is taken unless every element passes `gtinOfElements`.
 */
function gtinFromElementString(text) {
  let s = text;
  if (GS1_SYMBOLOGY_IDS.has(s.slice(0, 3))) s = s.slice(3);
  if (s[0] === GS) s = s.slice(1);
  const bracketed = s[0] === "(";
  const elements = [];
  // Each pass takes one element and moves on at least one character, so there are never more
  // passes than characters. The bound holds it to that, should a change here stop the moving on.
  for (let i = 0; i < s.length; ) {
    if (elements.length === s.length) return null;
    let end;
    if (bracketed) {
      end = s.indexOf("(", i + 1);
      if (end < 0) end = s.length;
      const element = s.slice(i + 1, end); // "AI)data"
      const close = element.indexOf(")");
      elements.push(close < 0 ? ["", element] : [element.slice(0, close), element.slice(close + 1)]);
    } else {
      const ai = s.slice(i, i + (GS1_AI_LENGTH.get(s.slice(i, i + 2)) ?? 2));
      const size = GS1_AIS.get(ai)?.size ?? 0;
      end = i + ai.length + size;
      if (!size) {
        end = s.indexOf(GS, i);
        if (end < 0) end = s.length;
      }
      elements.push([ai, s.slice(i + ai.length, end)]);
      if (s[end] === GS) end++; // a GS may follow even a predefined length, though none is needed
    }
    i = end;
  }
  return gtinOfElements(elements);
}

/**
 * The GTIN-14 in a list of [AI, data] elements, or null. Each AI must be one GS1 defines, and its
 * data the length and characters GS1 defines for it. No AI may appear twice, one must be 01, and
 * every other must be one GS1 ties to a GTIN: so a code that is not GS1 at all, or GS1 about
 * something other than one product (a shipment, a coupon, a company's own data), gives none.
 */
function gtinOfElements(elements) {
  const seen = new Set();
  for (const [ai, data] of elements) {
    const known = GS1_AIS.get(ai);
    if (!known || seen.has(ai) || !gs1DataFits(ai, data)) return null;
    if (ai !== "01" && !known.withGtin) return null;
    seen.add(ai);
  }
  return seen.has("01") ? elements.find(([ai]) => ai === "01")[1] : null;
}

/**
 * The GTIN-14 in a GS1 Digital Link address, or null. The GTIN is the path segment after a
 * segment "01", and only key qualifiers may follow it, each with a value GS1 allows for it; any
 * path before it is the brand's own (URI Syntax 1.7.0, 4.5, 4.11 and 5.1), but may not hold another
 * "01". A GTIN anywhere else, such as in the query string, is not one. The standard writes it as
 * 14 digits; 8, 12 and 13 are its older forms.
 */
function gtinFromDigitalLink(text) {
  const head = text.slice(0, 8).toLowerCase();
  if (!head.startsWith("https://") && !head.startsWith("http://")) return null;
  // The URL parser drops a tab, a line break, and any space or control character at either end,
  // and reads "\" as "/", so text holding one could mean one thing to it and another to a person
  // or another reader. No address holds one, so such text is not taken for one.
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x20 || c === 0x5c) return null;
  }
  let segments;
  try {
    // The URL parser only splits the text; nothing is opened or fetched.
    segments = new URL(text).pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments.at(-1) === "") segments.pop();
  // Walk back over the qualifiers. Each must come before the one after it in GTIN_QUALIFIERS, and
  // 235 stands alone, so nothing but the GTIN may come before it.
  let end = segments.length;
  let below = GTIN_QUALIFIERS.length;
  while (end >= 4 && below > 0) {
    const rank = GTIN_QUALIFIERS.indexOf(segments[end - 2]);
    if (rank < 0 || rank >= below || !gs1DataFits(segments[end - 2], segments[end - 1])) break;
    end -= 2;
    below = segments[end] === "235" ? 0 : rank;
  }
  if (end < 2 || segments[end - 2] !== "01" || segments.slice(0, end - 2).includes("01")) return null;
  const value = segments[end - 1];
  if (![8, 12, 13, 14].includes(value.length) || !allDigits(value)) return null;
  return value.padStart(14, "0");
}

/**
 * What a code the camera read holds: `{ code }`, the digits to look up; `{ kind }` for a code
 * that holds no product number to look up ("link", "text", "case" or "weighed"); or null for a
 * read to pass over, as before #100. A grocery barcode is taken as before: 6 to 14 digits, a
 * UPC-E as its UPC-A, the check digit left to the server.
 */
function readScannedCode(format, rawValue) {
  const text = typeof rawValue === "string" ? rawValue : "";
  const name = typeof format === "string" ? format : "";
  if (BARCODE_FORMATS.includes(name)) {
    if (!/^\d{6,14}$/.test(text)) return null;
    return { code: name === "upc_e" ? upcEToUpcA(text) : text, retail: true };
  }
  if (!text) return null;
  if (name === "itf" || name === "itf_14") {
    // An ITF-14 is a case's barcode (2.1.7.2). Any other ITF is no GS1 code, and could be a misread.
    return text.length === 14 && gtinCheckDigitOk(text) ? { kind: "case" } : null;
  }
  if (!["qr_code", "micro_qr_code", "data_matrix"].includes(name) && !name.startsWith("databar")) return null;
  if (text.length > CODE_TEXT_MAX) return { kind: "text" };
  // The reader passes a GS1 QR Code's or Data Matrix's element string with nothing to mark it as
  // GS1. A Data Matrix's or DataBar's is taken as it comes; a QR Code's only when it says what it
  // is (its identifier ]Q3, a GS before it, or each AI in parentheses), because QR Codes on packages
  // hold all kinds of text, and plain digits of the right shape would be read as a product's number.
  const isQr = name === "qr_code" || name === "micro_qr_code";
  const saysGs1 = text.startsWith("]Q3") || text[0] === GS || text[0] === "(";
  const gtin = gtinFromDigitalLink(text) ?? (!isQr || saysGs1 ? gtinFromElementString(text) : null);
  const outcome = gtin && gtinOutcome(gtin);
  if (outcome) return outcome;
  const head = text.slice(0, 8).toLowerCase();
  return { kind: head.startsWith("https://") || head.startsWith("http://") || head.startsWith("www.") ? "link" : "text" };
}

// ---------- end of what a scanned code holds ----------

const SCAN_HINT = "Hold the barcode inside the box.";
const NOTE_CLEAR_MS = 2000; // how long a no-product note stays once its code is out of view

/** What the person is told when the camera sees a code with no product number in it. */
function noProductNote(kind) {
  const what = {
    link: "That code is a web link, not a product barcode.",
    case: "That barcode is for a case or a pack of several, not one item.",
    weighed: "That code is for food sold by weight, which no food database knows.",
  }[kind] ?? "That code holds no product number.";
  if (kind === "case") return `${what} Scan the barcode on one item instead.`;
  // The button under the line (scanLabel) takes the label route (#207).
  return `${what} Look for a barcode with numbers under it, or photograph its Nutrition Facts label.`;
}

let barcodeLibrary = null; // the vendored reader, loaded once and only when the browser has none

/** The browser's own barcode reader when it reads grocery barcodes, else the vendored one. */
async function makeBarcodeReader() {
  if ("BarcodeDetector" in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      if (supported.includes("ean_13") && supported.includes("upc_a")) {
        const formats = [...BARCODE_FORMATS, ...MORE_FORMATS].filter((f) => supported.includes(f));
        return new window.BarcodeDetector({ formats });
      }
    } catch {
      /* fall through to the vendored reader */
    }
  }
  barcodeLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = vendorUrl("barcode-detector.js", "vendor-barcode-v");
    script.addEventListener("load", () => {
      const lib = window.BarcodeDetectionAPI;
      // Its WebAssembly half comes from this server, not from the library's default CDN.
      lib.prepareZXingModule({
        overrides: { locateFile: (path, prefix) => (path.endsWith(".wasm") ? vendorUrl("zxing_reader.wasm", "vendor-wasm-v") : prefix + path) },
      });
      resolve(lib);
    });
    script.addEventListener("error", () => {
      barcodeLibrary = null;
      script.remove();
      reject(new Error("The barcode reader would not load."));
    });
    document.head.append(script);
  });
  // One reader for every format: asking it for the new ones costs a few milliseconds a frame (#100).
  return new (await barcodeLibrary).BarcodeDetector({ formats: [...BARCODE_FORMATS, ...MORE_FORMATS] });
}

/** A UPC-E is a UPC-A with zeros squeezed out, and the databases know products by the UPC-A. */
function upcEToUpcA(code) {
  if (!/^[01]\d{7}$/.test(code)) return code;
  const [system, a, b, c, d, e, last, check] = code;
  const middle =
    last <= "2" ? `${a}${b}${last}0000${c}${d}${e}`
    : last === "3" ? `${a}${b}${c}00000${d}${e}`
    : last === "4" ? `${a}${b}${c}${d}00000${e}`
    : `${a}${b}${c}${d}${e}0000${last}`;
  return system + middle + check;
}

// The camera preview and the line under it outlive a redraw of the screen, so the picture
// does not flicker and the line can change without taking the keyboard away.
const scanVideo = h("video", { playsinline: true, muted: true, autoplay: true });
scanVideo.muted = true;
scanVideo.playsInline = true;
const scanNote = h("p", { class: "planline" });
// For a food with no barcode: the label reader with no barcode (#207). Shown once a code with no product number has been in view.
const scanLabel = h(
  "button",
  { class: "wide", hidden: true, onclick: () => { stopCamera(); showLabel(null, state.scan.from); render(); } },
  "Photograph the label",
);
let scanSession = null; // { stream, timer, stopped } for the camera that is on or starting

function stopCamera() {
  const session = scanSession;
  scanSession = null;
  if (!session) return;
  session.stopped = true;
  clearTimeout(session.timer);
  for (const track of session.stream?.getTracks() ?? []) track.stop();
  scanVideo.srcObject = null;
}

function setScanNote(text) {
  if (state.scan) state.scan.message = text;
  scanNote.textContent = text;
}

function cameraProblem(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "The camera is blocked for this site. Allow it in the browser's settings, or type the number instead.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Type the number instead.";
    case "NotReadableError":
      return "Another app is using the camera. Close it and try again, or type the number instead.";
    default:
      return "The camera would not start. Type the number instead.";
  }
}

function startScan(from) {
  state.scan = { from, typed: "", camera: "starting", message: "", paused: false, labelOffer: false };
  go("scan");
  startCamera();
}

/** Turn the camera on and read a few frames a second until one holds a barcode. */
async function startCamera() {
  stopCamera();
  const s = state.scan;
  const session = { stream: null, timer: 0, stopped: false };
  scanSession = session;
  const giveUp = (message) => {
    if (session.stopped) return;
    stopCamera();
    s.camera = "off";
    setScanNote(message);
    if (state.view === "scan") render();
  };
  s.camera = "starting";
  setScanNote("Starting the camera…");
  if (!navigator.mediaDevices?.getUserMedia) {
    return giveUp("This browser cannot use the camera here. Type the number instead.");
  }
  // The reader loads while the person answers the browser's camera question.
  const reader = makeBarcodeReader();
  reader.catch(() => {});

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (err) {
    return giveUp(cameraProblem(err));
  }
  if (session.stopped) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  session.stream = stream;
  scanVideo.srcObject = stream;
  scanVideo.play().catch(() => {});
  s.camera = "on";
  setScanNote("Loading the barcode reader…");

  let detector;
  try {
    detector = await reader;
  } catch {
    return giveUp("The barcode reader would not load. Type the number instead.");
  }
  let failures = 0;
  let ready = false;
  let told = ""; // the kind of code with no product number the person was last told about
  let toldSeen = 0; // when such a code was last in view
  const tick = async () => {
    if (session.stopped) return;
    if (scanVideo.readyState >= 2 && scanVideo.videoWidth > 0) {
      try {
        const codes = await detector.detect(scanVideo);
        failures = 0;
        if (!ready && !session.stopped) {
          ready = true;
          setScanNote(SCAN_HINT);
        }
        // A grocery barcode first, as before #100; then a product number from any other code.
        const read = codes.map((c) => readScannedCode(c.format, c.rawValue)).filter(Boolean);
        const hit = read.find((r) => r.retail) ?? read.find((r) => r.code);
        if (hit && !session.stopped) {
          navigator.vibrate?.(60);
          return lookUpBarcode(hit.code);
        }
        // A code with no product number is said once, and the camera keeps looking. When none has
        // been in view for NOTE_CLEAR_MS, the hint comes back, and the next such code is told afresh.
        const none = read.find((r) => r.kind);
        if (none && !session.stopped) {
          toldSeen = Date.now();
          if (none.kind !== told) {
            told = none.kind;
            setScanNote(noProductNote(none.kind));
            if (none.kind !== "case") s.labelOffer = true; // it stays until the camera starts again, so the person can reach it
            scanLabel.hidden = !s.labelOffer;
          }
        } else if (told && Date.now() - toldSeen >= NOTE_CLEAR_MS && !session.stopped) {
          told = "";
          setScanNote(SCAN_HINT);
        }
      } catch {
        if (++failures >= 3) return giveUp("The barcode reader stopped working. Type the number instead.");
      }
    }
    if (!session.stopped) session.timer = setTimeout(tick, 250);
  };
  tick();
}

// A phone that locks or switches apps turns the camera off; coming back turns it on again.
document.addEventListener("visibilitychange", () => {
  if (document.hidden && scanSession) {
    stopCamera();
    if (state.scan) state.scan.paused = true;
  } else if (!document.hidden && state.view === "scan" && state.scan?.paused) {
    state.scan.paused = false;
    startCamera();
  }
});

/**
 * Find a scanned or typed barcode: the product screen on a hit, the label screen when nobody
 * knows it, and for a store's own number that a database knows, the question whether it is theirs.
 */
function lookUpBarcode(code) {
  stopCamera();
  const s = state.scan;
  s.camera = "off";
  return run("Looking up the barcode…", async () => {
    let found;
    try {
      found = await api("GET", `/api/foods/barcode/${encodeURIComponent(code)}`);
    } catch (err) {
      if (err.status !== 404 && !err.label) throw err;
      // A number the store made up for itself: why it cannot be looked up, in the server's words.
      const store = err.status === 404 && err.data?.store_barcode ? { kind: err.data.store_barcode, why: err.message } : null;
      // `notAsked`: the databases were not asked (a limit or an outage), so none can be said to not know it.
      showLabel(code, s.from, store, err.status !== 404);
      // A 404 is the usual "nobody knows it"; anything else is a reason the databases were not asked.
      if (err.status !== 404) state.error = err.message;
      return;
    }
    state.scan = null;
    if (found.question) {
      state.question = { from: s.from, product: found.question, offer: found.offer };
      state.view = "question";
      return;
    }
    showProduct(found.product, s.from);
  });
}

/**
 * The label screen for a barcode no database answered for. `store` says why, for a store's own
 * number; `notAsked` is true when the databases were not asked at all (a limit or an outage).
 */
function showLabel(barcode, from, store = null, notAsked = false, noServing = false) {
  state.scan = state.question = null;
  // `noServing`: a database knows the product but gives no serving size (#212); the label can say it.
  state.label = { barcode, from, labelImage: null, frontImage: null, form: null, store, notAsked, noServing };
  state.view = "label";
}

// ---------- serving sizes (issue #212) ----------

const ML_PER_FLOZ = 29.5735;
// The least a serving read from text can be and become the default amount: a drink-mix stick of 3 g
// is real; 1 g and 0.4 g are mistakes. The same floor is MIN_SERVING_G in server/barcode.js.
const MIN_SERVING_G = 2;
// Words that are not a thing to count: they are weights or the serving itself, or a package.
const NOT_A_UNIT = new Set([
  "serving", "servings", "serv", "portion", "portions", "size", "g", "gr", "gm", "gram", "grams", "ml", "oz", "ounce", "ounces",
  "fl", "fluid", "lb", "lbs", "pound", "pounds", "kg", "l", "about", "approx", "approximately",
  // Every other spelling of a weight or a volume is a measure too, never a thing to count (#215).
  "ozs", "gs", "grs", "gms", "mls", "mg", "mgs", "mcg", "milligram", "milligrams", "microgram", "micrograms", "kgs", "kilo", "kilos",
  "kilogram", "kilograms", "ltr", "ltrs", "liter", "liters", "litre", "litres", "milliliter", "milliliters", "millilitre", "millilitres",
  "dl", "cl", "floz", "pint", "pints", "pt", "quart", "quarts", "qt", "gallon", "gallons", "gal",
]);
// A weight beside one of these may be the package's, not the serving's.
const NOT_PACKAGE = new Set(["package", "packages", "pkg", "box", "carton", "case", "whole", "entire"]);
// Abbreviations that read the same for one and for many.
const SAME_PLURAL = new Set(["tbsp", "tsp", "tbs", "pc", "pcs", "pkt", "oz"]);
// Plurals in "ies" whose one is "ie", not "y".
const IE_WORDS = new Set(["cookies", "brownies", "pies", "smoothies", "veggies"]);
// Plurals in "ies" whose one is "y".
const Y_WORDS = new Set(["berries", "cherries", "fries", "candies", "patties", "pastries", "cherries"]);
// Things a label counts, whose plural is the regular one.
const COUNTABLE = new Set([
  "cookie", "cracker", "chip", "slice", "piece", "cup", "bar", "stick", "biscuit", "wafer", "pretzel", "nugget", "pancake", "waffle", "muffin",
  "cake", "roll", "bun", "bagel", "strip", "ball", "bite", "square", "packet", "pouch", "can", "bottle", "bowl", "spoon", "scoop", "link",
  "tablet", "capsule", "pill", "cube", "wedge", "egg", "olive", "taco", "sheet", "tray", "patty", "berry", "candy", "fry", "glass", "sandwich",
  "pie", "brownie", "chip", "pastry", "cherry",
]);
const VULGAR = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };

/** A count as printed: "3", "1.5", "1/2", "1 1/2" or "½". Null for anything else. */
function servingCount(s) {
  let m;
  let n = null;
  if (s in VULGAR) n = VULGAR[s];
  else if ((m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s))) n = Number(s);
  else if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s))) n = Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
  else if ((m = /^(\d{1,2}) (\d{1,2})\/(\d{1,2})$/.exec(s))) n = Number(m[3]) > 0 ? Number(m[1]) + Number(m[2]) / Number(m[3]) : null;
  return n !== null && n > 0 && n <= 200 ? n : null;
}

/**
 * What a printed serving size says about its weight, or null. Conservative on purpose: a wrong
 * weight logs wrong calories, so anything with two readings is null. The text is a stranger's.
 * Taken: one weight in g or ml, in parentheses or plain, with an optional count and unit name
 * before it ("3 cookies (34 g)", "2 tbsp (32g)", "1 bar 40 g", "30 g") or after it in
 * parentheses ("34 g (3 cookies)"). Gives { grams, unit: "g" | "ml", count, name }; count and name
 * are null when it names no countable thing. No regular expression here can run long: the text is
 * at most 120 characters and each pattern is a single pass.
 */
function readServingText(text) {
  if (typeof text !== "string") return null;
  const t = text.trim().toLowerCase();
  if (!t || t.length > 120) return null;
  if (!/^[a-z0-9 .()/½¼¾⅓⅔'-]+$/.test(t)) return null; // commas, "+", "&", ":" and the like mean more than one thing
  if (/\d\s*[-–]\s*\d|\b(?:each|per|or|and|to|x|net|total|makes|yield|serves)\b/.test(t)) return null; // ranges, "30 g each", "2 x 15 g"
  let depth = 0;
  for (const c of t) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (depth < 0 || depth > 1) return null;
  }
  if (depth !== 0) return null;
  const weights = [...t.matchAll(/(?<![\d.a-z])(\d+(?:\.\d+)?)\s*(g|gr|gm|grams?|ml|milliliters?|millilitres?)(?![a-z])/g)];
  if (weights.length !== 1) return null; // none (an ounce only), or two that might disagree
  const [hit, amount, unitName] = weights[0];
  // "1.000 g" is 1 g to some and 1,000 g to others (a dot as a thousands mark): a dot and three or more digits is not read.
  // Padded to three decimals after two whole digits ("34.500 g") it is not a thousands mark: 34,500 g is no serving.
  if (/\.\d{3,}$/.test(amount) && !/^\d{2,}\.\d{2}0$/.test(amount)) return null;
  const grams = round1(Number(amount));
  if (!(grams >= MIN_SERVING_G && grams <= 5000)) return null;
  const unit = unitName.startsWith("m") ? "ml" : "g";
  const before = t.slice(0, weights[0].index).replace(/\s*\(\s*$/, "").trim();
  let after = t.slice(weights[0].index + hit.length).replace(/^\s*\)/, "").trim();
  let phrase = before;
  if (after && !/^\([^()]*\)$/.test(after)) return null; // "34 g dry": more words than a count
  if (!before && after) {
    phrase = after.slice(1, -1).trim();
    after = "";
  }
  phrase = phrase.replace(/^(?:about|approx\.?|approximately)\s+/, "");
  if (!phrase) return { grams, unit, count: null, name: null };
  const letter = phrase.search(/[a-z]/);
  const countText = (letter < 0 ? phrase : phrase.slice(0, letter)).trim();
  const nameText = letter < 0 ? "" : phrase.slice(letter).trim();
  const count = countText ? servingCount(countText) : null;
  // "0.125 cup (30 g)": a count of three decimals has no reading, but the weight beside it is the serving's. Keep the weight, drop the unit.
  const longCount = !!countText && count === null && /^\d{0,3}\.\d{3,}$/.test(countText);
  if (countText && count === null && !longCount) return null; // a count that cannot be read: do not guess what the weight is for
  if (!countText && nameText) return null; // a word and no count ("1 box" with the count missing)
  if (!nameText) return { grams, unit, count, name: null };
  if (!/^[a-z]{2,14}(?: [a-z]{2,14})?$/.test(nameText) || nameText.length > 24) return null;
  if (nameText.split(" ").some((w) => NOT_PACKAGE.has(w))) return null; // a package's weight is not a serving's
  if (nameText.split(" ").some((w) => NOT_A_UNIT.has(w))) {
    // "1 serving (30 g)" is fine. "2 servings (60 g)" is not: whose weight is 60 g?
    return /^serv/.test(nameText) && count !== 1 ? null : { grams, unit, count, name: null };
  }
  return { grams, unit, count, name: longCount ? null : nameText };
}

/**
 * A household text with a count and a name and no weight ("3 cookies"), for a record whose own
 * serving_g gives the weight: { count, name } or null. Only that shape: no digit but the count, no
 * punctuation, no package, no "each" or "or". The text is the serving's, so the count is the serving's.
 */
function readCountText(text) {
  if (typeof text !== "string") return null;
  const t = text.trim().toLowerCase().replace(/^(?:about|approx\.?|approximately)\s+/, "");
  if (!t || t.length > 60 || !/^[a-z0-9 ./½¼¾⅓⅔]+$/.test(t)) return null;
  const letter = t.search(/[a-z]/);
  if (letter <= 0) return null;
  const count = servingCount(t.slice(0, letter).trim());
  const nameText = t.slice(letter).trim();
  if (count === null || !/^[a-z]{2,14}(?: [a-z]{2,14})?$/.test(nameText)) return null;
  const words = nameText.split(" ");
  if (words.some((w) => NOT_PACKAGE.has(w) || NOT_A_UNIT.has(w) || /^(?:each|per|or|and|to|net|total|makes|yield|serves)$/.test(w))) return null;
  return { count, name: nameText };
}

/**
 * "cookie" and "cookies" from the name as printed beside its count. Names are letters only. A form
 * that cannot be made safely is the name as printed, and where the one cannot be told from a plural
 * there is no unit at all (null): a wrong "Cup dries" or "1 cookies" is worse than a missing unit.
 */
function servingUnitNames(name, count) {
  const w = name.split(" ");
  const last = w.pop();
  const join = (x) => [...w, x].join(" ");
  if (SAME_PLURAL.has(last)) return { one: name, many: name };
  // "pieces cookies": a plural in front of the noun, so which word is the many is anyone's guess.
  if (w.some((x) => /s$/.test(x))) return null;
  if (/[^s]s$/.test(last) && !/(?:us|is|as)$/.test(last)) {
    // Printed as many ("3 cookies", or "1 cookies"): find the one, only where it is plain.
    let one;
    if (IE_WORDS.has(last)) one = last.slice(0, -1);
    else if (Y_WORDS.has(last)) one = `${last.slice(0, -3)}y`;
    else if (/(?:oes|ves|ies|ses)$/.test(last) && !/ss/.test(last)) return null; // potatoes, loaves, series, buses: not told from the word alone
    else if (/(?:ch|sh|x|ss|z)es$/.test(last)) one = last.slice(0, -2);
    else one = last.slice(0, -1);
    return { one: join(one), many: name };
  }
  // The last word is no plural. With another word before it ("cup dry") that word may be the noun: leave it as printed.
  if (w.length > 0) return count > 1 ? null : { one: name, many: name };
  // Printed as one ("1 cookie"): the regular many only for a thing known to be counted; any other word
  // (men, mice, pizza) is shown as printed, never one made up.
  if (!COUNTABLE.has(last)) return { one: name, many: name };
  const many = /[^aeiou]y$/.test(last) ? `${last.slice(0, -1)}ies` : /(?:ch|x|ss|z)$/.test(last) ? `${last}es` : `${last}s`;
  return { one: name, many };
}

/**
 * What one serving of a product is: { grams, derived, unit } or null when none can be known.
 * The record's own `serving_g` comes first and is never changed. Without it the printed text is
 * read (`derived`), and only when its weight is in the product's own unit (g or ml), because
 * the numbers per 100 g or 100 ml are for that unit. `unit` is the label's own measure, when the
 * text names a count of something and its weight agrees with the serving: { one, many, g }.
 * Only when none of those gives one, the AI's guess for this person (`serving_guess`, issue #213)
 * is used, and the result says so: `guess: true`.
 */
function productServing(p) {
  const known = productServingKnown(p);
  if (known || !p.serving_guess) return known;
  const guessed = productServingKnown({ ...p, serving_g: p.serving_guess.serving_g, serving_text: p.serving_guess.serving_text });
  return guessed && { ...guessed, derived: false, guess: true };
}

function productServingKnown(p) {
  const unitWord = p.unit === "ml" ? "ml" : "g";
  const read = readServingText(p.serving_text);
  const usable = read && read.unit === unitWord;
  let grams = null;
  let derived = false;
  if (p.serving_g > 0) grams = p.serving_g;
  else if (usable) {
    grams = read.grams;
    derived = true;
  }
  if (!grams) return null;
  let unit = null;
  if (usable && read.name && read.count && Math.abs(read.grams - grams) <= Math.max(0.5, grams * 0.02)) {
    const names = servingUnitNames(read.name, read.count);
    unit = names && { ...names, g: grams / read.count };
  } else if (!read && !derived) {
    // "3 cookies" with no weight beside a serving_g: the text is the serving, so one cookie is a third of it.
    const counted = readCountText(p.serving_text);
    const names = counted && servingUnitNames(counted.name, counted.count);
    if (names) unit = { ...names, g: grams / counted.count };
  }
  return { grams, derived, unit };
}

/**
 * What typing an amount does to the screen's state: the number typed is the amount again (no exact grams
 * behind it), and the explanation line of a serving change goes at once (`noteLine` is taken off the page,
 * so the keyboard stays up).
 */
function typeAmount(s, value, noteLine) {
  noteLine?.remove();
  return { amount: value, exact: null, note: "" };
}

/** A number for a line of text: up to two decimals, no trailing zeros. */
const lineNumber = (n) => String(Number(n.toFixed(2)));

/**
 * The words in the closed unit list: always short, so a phone never clips them. What a unit weighs
 * is `unitNote`'s line of text, which wraps. The label's own name is cut at 16 characters (the reader
 * allows 24), and the note has it whole.
 */
function unitChoices(p) {
  const sv = productServing(p);
  const named = sv?.unit && `${sv.unit.many[0].toUpperCase()}${sv.unit.many.slice(1)}`;
  return [
    sv && { value: "servings", label: "Servings" },
    named && { value: "unit", label: named.length > 16 ? `${named.slice(0, 15)}…` : named },
    { value: "grams", label: p.unit === "ml" ? "Millilitres" : "Grams" },
    { value: "oz", label: p.unit === "ml" ? "Fluid ounces" : "Ounces" },
  ].filter(Boolean);
}

/** What one of the chosen unit weighs, as a sentence: "1 serving is 28 g". Nothing for grams. */
function unitNote(p, mode) {
  const w = p.unit === "ml" ? "ml" : "g";
  const sv = productServing(p);
  if (mode === "servings" && sv) return `1 serving is ${lineNumber(sv.grams)} ${w}`;
  if (mode === "unit" && sv?.unit) return `1 ${sv.unit.one} is ${round1(sv.unit.g)} ${w}`;
  if (mode === "oz") return `1 ${p.unit === "ml" ? "fl oz" : "oz"} is ${round1(gramsPer(p, "oz"))} ${w}`;
  return "";
}

/**
 * The amount screen's state after the product's serving changed (typed in, or corrected) with an
 * amount already entered. The unit the person typed in decides: grams and ounces stay as typed;
 * servings or the label's unit stay as a count, so the grams follow the new serving and `note` says
 * so; an amount that was converted from grams keeps those grams. Where the unit no longer exists the
 * grams are kept. With nothing entered the screen starts where a new scan does.
 */
function afterServingChange(before, product, s) {
  const now = productServing(product);
  if (!(num(s.amount) > 0)) return { ...productStart(product), note: "" };
  const have = (mode) => mode === "grams" || mode === "oz" || (mode === "servings" && !!now) || (mode === "unit" && !!now?.unit);
  const w = product.unit === "ml" ? "ml" : "g";
  if (s.exact === null && have(s.mode)) {
    const was = amountGrams(before, s);
    const is = amountGrams(product, s);
    const counted = s.mode === "servings" || s.mode === "unit";
    if (!counted || Math.abs(is - was) < 0.05) return { mode: s.mode, amount: s.amount, exact: null, note: "" };
    const n = num(s.amount);
    const [thing, things] = s.mode === "servings" ? ["serving", "servings"] : [now.unit.one, now.unit.many];
    const per = gramsPer(product, s.mode);
    const first = s.mode === "servings" ? `The serving is now ${lineNumber(per)} ${w}` : `The ${thing} is now ${round1(per)} ${w}`;
    return { mode: s.mode, amount: s.amount, exact: null, note: `${first}, so ${s.amount} ${n === 1 ? thing : things} is ${round1(is)} ${w}.` };
  }
  const grams = amountGrams(before, s);
  const mode = have(s.mode) ? s.mode : now ? "servings" : "grams";
  return { ...switchUnit(product, { ...s, exact: grams }, mode), note: "" };
}

/** Where the label screen's Back goes: to the product it was opened from, else where the scan began. */
function labelBackView(l) {
  return l.product ? "product" : "from";
}

/** The mode and amount a product's amount screen starts at: one serving, else empty, never 100 g. */
function productStart(p) {
  // `exact` is the grams behind the amount typed, once it has been converted from another unit (see switchUnit).
  return productServing(p) ? { mode: "servings", amount: "1", exact: null } : { mode: "grams", amount: "", exact: null };
}

/** Grams (or ml) in one of the amount screen's units: "servings", "unit" (the label's), "grams" or "oz". */
function gramsPer(p, mode) {
  const sv = productServing(p);
  if (mode === "servings") return sv ? sv.grams : 0;
  if (mode === "unit") return sv?.unit ? sv.unit.g : 0;
  if (mode === "oz") return p.unit === "ml" ? ML_PER_FLOZ : G_PER_OZ;
  return 1;
}

/**
 * An amount in a unit, from exact grams, with as few digits as make it add up: the shown amount times
 * the unit's weight is within 0.05 g of the grams. 100 g in servings of 34 g is "2.94" (99.96 g).
 */
function amountText(grams, per) {
  for (let d = 0; d <= 4; d++) {
    const v = Number((grams / per).toFixed(d));
    if (Math.abs(v * per - grams) < 0.05) return String(v);
  }
  return String(Number((grams / per).toFixed(4)));
}

/** The grams on the amount screen: the exact ones kept from before a unit change, else what was typed times the unit. */
function amountGrams(p, s) {
  return s.exact > 0 ? s.exact : num(s.amount) * gramsPer(p, s.mode);
}

/**
 * The amount screen's state after the unit changes. The exact grams stay behind the field, so switching
 * to another unit and back gives the same number, and what is saved is the amount that was meant;
 * typing takes a new exact amount (the page sets `exact` to null then).
 */
function switchUnit(p, s, mode) {
  const g = amountGrams(p, s);
  const exact = g > 0 ? g : null;
  const per = gramsPer(p, mode);
  return { mode, exact, amount: exact && per > 0 ? amountText(exact, per) : s.amount };
}

/** What was entered, as the meal's portion text: "2 cookies (22.7 g)", "1 serving (34 g)", "4 oz (113 g)". */
function productPortion(p, mode, n, grams) {
  const unitWord = p.unit === "ml" ? "ml" : "g";
  const sv = productServing(p);
  // The amount as shown, to the digit: 2.94 servings is 100 g.
  const shown = String(Number(n.toFixed(4)));
  if (mode === "servings") return `${shown} ${n === 1 ? "serving" : "servings"} (${grams} ${unitWord})`;
  if (mode === "unit" && sv?.unit) return `${shown} ${n === 1 ? sv.unit.one : sv.unit.many} (${grams} ${unitWord})`;
  if (mode === "oz") return `${shown} ${p.unit === "ml" ? "fl oz" : "oz"} (${grams} ${unitWord})`;
  return `${grams} ${unitWord}`;
}

// ---------- end of serving sizes ----------

/** From the meal screen, the product screen; from "Use up what's left", that screen with the product filled in. */
function showProduct(product, from) {
  state.error = "";
  if (from === "finish") {
    const f = state.finish;
    const servingSv = productServing(product);
    const per = `100 ${product.unit}`;
    f.food = productName(product);
    f.found = {
      name: productName(product), kcal: product.kcal_100g, grams: 100,
      protein: product.protein_100g, carbs: product.carbs_100g, fat: product.fat_100g,
      // "or 3.2 cookies at 11.3 g each" when the label names a count, else servings.
      unit_plural: servingSv?.unit?.many ?? (servingSv ? "servings" : ""), unit_one: servingSv?.unit?.one ?? (servingSv ? "serving" : ""), unit_g: servingSv?.unit?.g ?? servingSv?.grams ?? 0,
      notes: [
        `Numbers per ${per} from ${sourceText(product)}.`,
        product.unit === "ml" && "It is measured in millilitres, so read grams as millilitres.",
        servingSv?.guess && "The serving size is the AI's guess, not what is printed.",
      ].filter(Boolean).join(" "),
      credit: foodCredit(product),
      product, // for "Report these numbers" on another person's label
    };
    f.lookupId = null; // a barcode or a label is not a saved lookup
    f.reused = null;
    state.view = "finish";
    return;
  }
  // One serving when one can be known, else nothing typed yet: never a silent 100 g (#212).
  state.product = { product, ...productStart(product), edit: null, asking: false };
  state.view = "product";
  askServingGuess(state.product);
}

/**
 * A product with no serving anywhere (the database's, its text, nor an earlier guess) gets the AI's
 * guess at one (issue #213), asked for after the screen is up so a scan is never slower for it. Any
 * failure, or no answer, leaves the screen as it was. A person who has already typed an amount keeps it.
 */
function askServingGuess(s) {
  const p = s.product;
  // Only a database's own product: what the person typed or photographed, they can type the serving for.
  if (!p.barcode || p.store_barcode || p.mine || !(p.source === "off" || p.source === "usda") || p.guess_asked || productServing(p)) return;
  s.asking = true;
  const done = (product) => {
    if (state.product !== s || s.product.barcode !== p.barcode) return; // another screen by now
    s.asking = false;
    if (product) {
      s.product = { ...s.product, guess_asked: true, serving_guess: product.serving_guess ?? null };
      if (s.product.serving_guess && s.mode === "grams" && !s.amount) Object.assign(s, productStart(s.product));
    }
    render();
  };
  api("POST", `/api/foods/barcode/${p.barcode}/serving-guess`).then((r) => done(r.product), () => done(null));
}

const productName = (p) => p.name || "Unnamed product";

/**
 * The credit a food database's licence asks for, as parts: a string is text, an object is a link.
 * Open Food Facts wants the licence named and a link to the product page; USDA asks to be listed
 * as the source. The barcode goes into an address as digits only. Null for any other source.
 */
function creditParts(source, barcode) {
  if (source === "off") {
    const digits = String(barcode ?? "").replace(/\D/g, "");
    return [
      "Contains information from ",
      { href: `https://world.openfoodfacts.org/${digits ? `product/${digits}` : ""}`, text: "Open Food Facts" },
      " contributors, which is made available here under the ",
      { href: "https://opendatacommons.org/licenses/odbl/1-0/", text: "Open Database License (ODbL)" },
      ".",
    ];
  }
  if (source === "usda") {
    return [
      "Source: U.S. Department of Agriculture, Agricultural Research Service. ",
      { href: "https://fdc.nal.usda.gov/", text: "FoodData Central" },
      ".",
    ];
  }
  return null;
}

/**
 * Whose credit a product carries: its own source's, or for a person's correction of a food database's
 * product, that database's, since most of its numbers may still be the database's (issue #120).
 */
function creditSource(p) {
  return p.origin ?? p.source;
}

/** creditParts for a product as nodes (text nodes and links, never markup), or null. */
function foodCredit(p) {
  const parts = creditParts(creditSource(p), p.barcode);
  return parts && parts.map((x) => (typeof x === "string" ? x : h("a", { href: x.href, target: "_blank", rel: "noopener" }, x.text)));
}

/**
 * On another person's label (the server sends its `label_id`), "Report these numbers", or that it has been
 * reported; null on anything else. `p` is kept as the screen's own, so a drawing after the report says so.
 */
function labelReport(p) {
  if (!p?.label_id) return null;
  if (p.reported) return h("div", { class: "muted small", role: "status" }, "You reported these numbers. We will look at them.");
  const report = () =>
    run("Sending…", async () => {
      await api("POST", `/api/foods/barcode/${p.barcode}/report`, { label_id: p.label_id });
      p.reported = true;
    });
  return h("div", {}, h("button", { class: "link tap", type: "button", onclick: report }, "Report these numbers"));
}

function sourceText(p) {
  if (p.source === "off") return "Open Food Facts";
  if (p.source === "usda") return "USDA FoodData Central";
  if (p.source === "label") return p.mine ? "a label you photographed" : "a label another person photographed";
  return p.origin ? `your own correction of ${sourceText({ source: p.origin })}` : "your own correction";
}

/** What is wrong with numbers per 100 g (or ml), in words, or "" when nothing is. */
function per100Problem(p) {
  if (p.kcal_100g > 900) {
    return `That is ${round(p.kcal_100g)} calories in 100 ${p.unit}, more than any food has. Check the calories and the serving size.`;
  }
  if (Math.max(p.protein_100g, p.carbs_100g, p.fat_100g) > 100) {
    return `That is more than 100 g of protein, carbs or fat in 100 ${p.unit}. Check the numbers and the serving size.`;
  }
  return "";
}

/**
 * What `ProductEdit` in server/app.js refuses besides what per100Problem says, in words, or "" when
 * nothing is. For a food with no barcode, whose numbers never reach that route (#207).
 * test/label-no-barcode.test.js holds these bounds to the server's.
 */
function productProblem(p) {
  if (!p.name.trim()) return "Name the product.";
  if (p.name.trim().length > 120 || p.brand.trim().length > 120 || p.serving_text.trim().length > 120) {
    return "The name, brand and serving size as printed can each be at most 120 characters.";
  }
  if (p.serving_g !== null && !(p.serving_g > 0 && p.serving_g <= 5000)) {
    return `One serving can be at most 5,000 ${p.unit === "ml" ? "ml" : "g"}. Check the serving size.`;
  }
  return "";
}

const NUMBER_INPUT = { type: "number", inputmode: "decimal", min: "0", step: "any", onfocus: (e) => e.target.select() };
/** An input that writes what is typed into obj[key]. */
const boundInput = (obj, key, attrs = {}) =>
  h("input", { value: obj[key] ?? "", oninput: (e) => (obj[key] = e.target.value), ...attrs });

function backFromBarcode(from) {
  state.scan = state.product = state.label = state.question = null;
  go(from === "finish" ? "finish" : state.compose ? "compose" : "today");
}

function viewScan() {
  const s = state.scan;
  scanNote.textContent = s.message;
  scanLabel.hidden = !s.labelOffer;
  const lookUpTyped = (e) => {
    e.preventDefault();
    const code = s.typed.replace(/\D/g, "");
    if (code.length < 8 || code.length > 14) {
      state.error = "A barcode number has 8 to 14 digits. Type all of them, including the small ones at each end.";
      return render();
    }
    lookUpBarcode(code);
  };
  const retry = () => {
    state.error = "";
    s.camera = "starting";
    render();
    startCamera();
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { stopCamera(); backFromBarcode(s.from); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Scan a barcode"),
    ),
    s.camera !== "off" && h("div", { class: "scanbox" }, scanVideo, h("div", { class: "scanaim" })),
    scanNote,
    scanLabel,
    s.camera === "off" && navigator.mediaDevices?.getUserMedia && h("button", { class: "wide", onclick: retry }, "Use the camera again"),
    h(
      "form",
      { class: "card stack", onsubmit: lookUpTyped },
      h(
        "label",
        {},
        "Or type the number under the barcode",
        boundInput(s, "typed", {
          inputmode: "numeric", autocomplete: "off", maxlength: "20", required: true, placeholder: "e.g. 051500255162",
        }),
      ),
      h("button", { type: "submit" }, "Look it up"),
    ),
    state.error && h("div", { class: "error" }, state.error),
  );
}

/**
 * A store's own barcode that a food database knows: another store can use the same number for
 * another food, so the answer is a question. Yes keeps it as the person's own; No is the label screen.
 */
function viewQuestion() {
  const q = state.question;
  const p = q.product;
  const unitWord = p.unit === "ml" ? "ml" : "g";
  const yes = () =>
    run("Saving…", async () => {
      // The answer's id, so that only the answer on this screen is kept.
      const { product } = await api("POST", `/api/foods/barcode/${encodeURIComponent(p.barcode)}/keep`, { offer: q.offer });
      state.question = null;
      showProduct(product, q.from);
    });
  const no = () => {
    state.error = "";
    showLabel(p.barcode, q.from, {
      kind: p.store_barcode,
      why: "This barcode is a store's own number, and another store can use the same number for a different food. " +
        "So the food database's answer is for someone else's food.",
    });
    render();
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => backFromBarcode(q.from) }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Is this your food?"),
    ),
    h(
      "p",
      { class: "planline checkline" },
      "This barcode is a store's own number, and another store can use the same number for a different food. " +
        "Check the name against your package.",
    ),
    h(
      "div",
      { class: "card stack" },
      h("div", { class: "small" }, `${sourceText(p)} lists barcode ${p.barcode} as:`),
      h("div", {}, h("div", { class: "productname" }, productName(p)), p.brand && h("div", { class: "muted" }, p.brand)),
      h(
        "div",
        { class: "muted small" },
        `Per 100 ${unitWord}: ${round(p.kcal_100g)} kcal, protein ${p.protein_100g} g, carbs ${p.carbs_100g} g, fat ${p.fat_100g} g.`,
        p.serving_text && ` Serving: ${p.serving_text}.`,
      ),
      foodCredit(p) && h("div", { class: "muted small" }, foodCredit(p)),
    ),
    state.error && h("div", { class: "error" }, state.error),
    h(
      "div",
      { class: "stack" },
      h("button", { class: "primary wide", onclick: yes }, "Yes, that is what I have"),
      h("button", { class: "wide", onclick: no }, "No, it is something else"),
      h("div", { class: "muted small" }, "Yes keeps these numbers for you alone, for the next time you scan this barcode."),
    ),
  );
}

/** A scanned product: how much was eaten, what that holds, and adding it to the day. */
function viewProduct() {
  const s = state.product;
  const p = s.product;
  if (s.edit) return viewProductEdit();
  const unitWord = p.unit === "ml" ? "ml" : "g";
  const sv = productServing(p);

  // Redrawn in place as the amount is typed, so the keyboard stays up.
  const kcalLine = h("div", { class: "big" });
  const detail = h("div", { class: "planline" });
  const add = h("button", { class: "primary wide", type: "button" }, addToDayText());
  const eaten = () => {
    const n = num(s.amount);
    const grams = amountGrams(p, s);
    if (!(grams > 0)) return null;
    const share = grams / 100;
    return {
      n, grams: round1(grams), calories: round(p.kcal_100g * share),
      protein_g: round1(p.protein_100g * share), carbs_g: round1(p.carbs_100g * share), fat_g: round1(p.fat_100g * share),
    };
  };
  const refresh = () => {
    const e = eaten();
    add.disabled = !e;
    if (!e) {
      kcalLine.replaceChildren(h("span", { class: "unit" }, "Enter how much you ate."));
      detail.textContent = "";
      return;
    }
    kcalLine.replaceChildren(e.calories.toLocaleString(), h("span", { class: "unit" }, " kcal"));
    detail.textContent = `${e.grams} ${unitWord}. Protein ${e.protein_g} g, carbs ${e.carbs_g} g, fat ${e.fat_g} g.`;
  };
  refresh();

  add.addEventListener("click", () => {
    const e = eaten();
    const portion = productPortion(p, s.mode, e.n, e.grams);
    const item = {
      name: productName(p), portion, grams: p.unit === "ml" ? null : e.grams,
      calories: e.calories, protein_g: e.protein_g, carbs_g: e.carbs_g, fat_g: e.fat_g,
    };
    run("Saving…", async () => {
      await api("POST", "/api/meals", { day: state.day, source: "manual", slot: entrySlot(), title: item.name, note: "", items: [item] });
      state.product =state.compose = state.label = null;
      state.view = "today";
      await loadDay();
    });
  });

  const noteLine = s.note ? h("div", { class: "small checkline" }, s.note) : null;
  const changeMode = (e) => {
    Object.assign(s, switchUnit(p, s, e.target.value), { note: "" });
    render();
  };
  const openEdit = () => {
    state.error = "";
    s.edit = {
      name: p.name, brand: p.brand, kcal_100g: p.kcal_100g, protein_100g: p.protein_100g, carbs_100g: p.carbs_100g,
      fat_100g: p.fat_100g, serving_g: p.serving_g ?? (sv && !sv.guess ? sv.grams : ""), serving_text: p.serving_text, unit: p.unit,
    };
    render();
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => (p.barcode ? backFromBarcode("compose") : backToLabel()) }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, p.barcode ? "Scanned food" : "Food from a label"),
    ),
    h(
      "div",
      { class: "card stack" },
      h("div", {}, h("div", { class: "productname" }, productName(p)), p.brand && h("div", { class: "muted" }, p.brand)),
      h("div", { class: "small" }, `Numbers from ${sourceText(p)}.`),
      p.source === "label" && !p.mine &&
        h("div", { class: "small checkline" }, "Nobody has checked these. Compare them with your package before you trust them."),
      labelReport(p),
      h(
        "div",
        { class: "muted small" },
        `Per 100 ${unitWord}: ${round(p.kcal_100g)} kcal, protein ${p.protein_100g} g, carbs ${p.carbs_100g} g, fat ${p.fat_100g} g.`,
        p.serving_text && ` Serving: ${p.serving_text}.`,
      ),
      foodCredit(p) && h("div", { class: "muted small" }, foodCredit(p)),
      h(
        "div",
        { class: "muted small" },
        p.barcode ? `Barcode ${p.barcode}` : "It has no barcode, so these numbers are used once and not kept.",
      ),
    ),
    h(
      "div",
      { class: "card stack" },
      h(
        "div",
        { class: "row amountrow" },
        h(
          "label",
          { class: "amountfield" },
          "How much you ate",
          h("input", {
            ...NUMBER_INPUT, value: s.amount,
            oninput: (e) => {
              Object.assign(s, typeAmount(s, e.target.value, noteLine));
              refresh();
            },
          }),
        ),
        h(
          "label",
          { class: "unitfield" },
          "Counted in",
          // Servings, the label's own measure, grams (or ml), then ounces, where each is known. Short words only:
          // what a unit weighs is the line below, which wraps where a closed list would clip (#215).
          h(
            "select",
            { onchange: changeMode },
            ...unitChoices(p).map((c) => h("option", { value: c.value, selected: s.mode === c.value }, c.label)),
          ),
        ),
      ),
      unitNote(p, s.mode) && h("div", { class: "muted small" }, unitNote(p, s.mode)),
      noteLine,
      sv?.guess &&
        h(
          "div",
          { class: "stack" },
          h(
            "div",
            { class: "small checkline" },
            `This serving size is the AI's guess, not what is printed: ${p.serving_guess.serving_text || `${sv.grams} ${unitWord}`}. ` +
              "Check it against the package, or give the real one.",
          ),
          h(
            "div",
            { class: "row wraprow" },
            h("button", { class: "grow", type: "button", onclick: openEdit }, "Type the serving size"),
            p.barcode &&
              h("button", { class: "grow", type: "button", onclick: () => { showLabel(p.barcode, "compose", null, false, true); state.label.product = s; render(); } }, "Photograph the label"),
          ),
        ),
      !sv &&
        h(
          "div",
          { class: "stack" },
          h(
            "div",
            { class: "small checkline" },
            s.asking
              ? "No serving size is known for this product. Asking the AI for the usual one…"
              : "No serving size is known for this product, so there is no amount to start from. Type how much you ate, " +
                  "or give the serving size from the package.",
          ),
          h(
            "div",
            { class: "row wraprow" },
            h("button", { class: "grow", type: "button", onclick: openEdit }, "Type the serving size"),
            p.barcode &&
              h("button", { class: "grow", type: "button", onclick: () => { showLabel(p.barcode, "compose", null, false, true); state.label.product = s; render(); } }, "Photograph the label"),
          ),
        ),
      kcalLine,
      detail,
      state.error && h("div", { class: "error" }, state.error),
      slotChooser(state),
      add,
    ),
    p.barcode
      ? h("button", { class: "link", onclick: openEdit }, "These numbers are wrong")
      : h("button", { class: "link", onclick: backToLabel }, "Check the numbers again"),
  );
}

/** From a food's amount back to its label form, for a food with no barcode (#207). */
function backToLabel() {
  state.product = null;
  state.error = "";
  state.view = "label";
  render();
}

/** Correcting a product's numbers per 100 g. The correction is this person's own; nobody else sees it. */
function viewProductEdit() {
  const s = state.product;
  const p = s.product;
  const f = s.edit;
  const save = (e) => {
    e.preventDefault();
    const body = {
      name: f.name.trim(), brand: f.brand.trim(),
      kcal_100g: num(f.kcal_100g), protein_100g: num(f.protein_100g), carbs_100g: num(f.carbs_100g), fat_100g: num(f.fat_100g),
      serving_g: num(f.serving_g) > 0 ? num(f.serving_g) : null,
      serving_text: f.serving_text.trim(),
      unit: f.unit,
      // A fix to a label this person photographed is still that label; anything else is a correction.
      source: p.mine && p.source === "label" ? "label" : "edit",
    };
    const problem = per100Problem(body);
    if (problem) {
      state.error = problem;
      return render();
    }
    run("Saving…", async () => {
      const { product } = await api("PUT", `/api/foods/barcode/${p.barcode}`, body);
      s.product = product;
      s.edit = null;
      // The serving may have changed: grams and ounces typed stay as typed, a count of servings stays and
      // its grams follow (the screen says so), and a serving just given starts an empty amount at one (#215).
      Object.assign(s, afterServingChange(p, product, s));
    });
  };
  const per = f.unit === "ml" ? "100 ml" : "100 g";

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { s.edit = null; state.error = ""; render(); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Fix the numbers"),
    ),
    h(
      "p",
      { class: "muted" },
      "Type the numbers from your package. They are saved for you alone: the next time you scan it you get these.",
    ),
    h(
      "form",
      { class: "card stack", onsubmit: save },
      h("label", {}, "Name", boundInput(f, "name", { required: true, maxlength: "120" })),
      h("label", {}, "Brand", boundInput(f, "brand", { maxlength: "120" })),
      h(
        "label",
        {},
        "Measured in",
        h(
          "select",
          { onchange: (e) => { f.unit = e.target.value; render(); } },
          h("option", { value: "g", selected: f.unit === "g" }, "Grams"),
          h("option", { value: "ml", selected: f.unit === "ml" }, "Millilitres"),
        ),
      ),
      h("div", { class: "small" }, `In ${per}:`),
      h(
        "div",
        { class: "nums" },
        h("label", {}, "kcal", boundInput(f, "kcal_100g", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Protein g", boundInput(f, "protein_100g", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Carbs g", boundInput(f, "carbs_100g", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Fat g", boundInput(f, "fat_100g", { ...NUMBER_INPUT, required: true })),
      ),
      h(
        "div",
        { class: "row" },
        h("label", { class: "grow" }, `One serving (${f.unit})`, boundInput(f, "serving_g", NUMBER_INPUT)),
        h("label", { class: "grow" }, "As printed", boundInput(f, "serving_text", { maxlength: "120", placeholder: "e.g. 2 tbsp (32g)" })),
      ),
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, "Save my numbers"),
    ),
  );
}

const blankLabelForm = () => ({
  name: "", brand: "", serving_text: "", serving_amount: "", serving_unit: "g",
  calories: "", protein_g: "", carbs_g: "", fat_g: "", notes: "",
});

/**
 * A barcode no database knows: photograph the nutrition label (and, if they like, the front),
 * the AI reads it, the person checks it, and it is saved as their own product. Or they type it.
 */
function viewLabel() {
  const l = state.label;
  if (l.form) return viewLabelForm();

  const read = () =>
    run("Reading the label…", async () => {
      const { label } = await api("POST", "/api/foods/label", {
        barcode: l.barcode ?? undefined, label: l.labelImage, front: l.frontImage,
      });
      if (!label.is_label) {
        throw new Error(label.notes || "The AI could not find a nutrition label in that photo. Try another, or type it in.");
      }
      l.form = {
        name: label.name, brand: label.brand, serving_text: label.serving_text,
        serving_amount: label.serving_amount > 0 ? label.serving_amount : "", serving_unit: label.serving_unit,
        calories: label.calories, protein_g: label.protein_g, carbs_g: label.carbs_g, fat_g: label.fat_g,
        notes: label.notes,
      };
    });
  const photoCard = (which, title, hint) =>
    h(
      "div",
      { class: "card stack" },
      h("strong", {}, title),
      hint && h("div", { class: "muted small" }, hint),
      l[which] && h("img", { class: "preview", style: "margin:0", src: l[which], alt: title }),
      l[which]
        ? h(
            "div",
            { class: "row" },
            h("button", { class: "grow", onclick: () => pickPhoto(addLabelPhoto(which)) }, "Change photo"),
            h("button", { class: "danger", onclick: () => { l[which] = null; render(); } }, "Remove"),
          )
        : h("button", { onclick: () => pickPhoto(addLabelPhoto(which)) }, "Add a photo"),
    );

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          class: "link",
          // Opened from a product's amount screen ("Photograph the label"): back to that product, not out to Log a meal (#215).
          onclick: () => {
            if (labelBackView(l) !== "product") return backFromBarcode(l.from);
            state.label = null;
            state.error = "";
            state.product = l.product;
            state.view = "product";
            render();
          },
        },
        "‹ Back",
      ),
      h("h1", { class: "grow", style: "margin:0" }, l.store ? "The store's own barcode" : l.barcode ? "New product" : "Nutrition label"),
    ),
    l.store
      ? [
          h("p", {}, l.store.why),
          h(
            "p",
            {},
            "If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. " +
              (l.store.kind === "weighed"
                ? "They are kept for you alone, under this barcode. A package with another price has another barcode."
                : "They are kept for you alone, for the next time you scan this barcode."),
          ),
        ]
      : !l.barcode
      ? h(
          "p",
          {},
          "Photograph the Nutrition Facts label and the AI will read the numbers. You check them, then say how much you ate. " +
            "This food has no barcode, so the numbers are not kept for next time.",
        )
      : l.noServing
      ? h(
          "p",
          {},
          "The food database has no serving size for this product. Photograph its nutrition label and the AI will read the numbers " +
            "and the serving size. You check them, and they are kept for you alone, for the next time you scan it.",
        )
      : h(
          "p",
          {},
          (l.notAsked ? `Barcode ${l.barcode} could not be looked up just now. ` : `No food database knows barcode ${l.barcode}. `) +
            "Photograph its nutrition label and the AI will read the numbers. " +
            "You check them, and they are kept for the next time you scan it.",
        ),
    // An account the AI is not on for yet, or that has no AI use left (issue #65), is told why in
    // place of the photos; typing the label in still works.
    state.user.ai_needs_email
      ? aiLockedNotice()
      : aiOut(state.user.ai)
      ? aiOutNotice(state.user.ai)
      : [
          photoCard("labelImage", "The nutrition label", "Fill the photo with the label, straight on, so the small print is sharp."),
          photoCard("frontImage", "The front of the package (optional)", "It tells the AI the product's name."),
        ],
    state.error && h("div", { class: "error" }, state.error),
    h(
      "div",
      { class: "stack" },
      !state.user.ai_needs_email && !aiOut(state.user.ai) && [
        h("button", { class: "primary wide", disabled: !l.labelImage, onclick: read }, "Read the label with AI"),
        aiLeftLine(state.user.ai),
      ],
      h(
        "button",
        { class: "link", onclick: () => { l.form = blankLabelForm(); state.error = ""; render(); } },
        "Skip the AI and type the label in myself",
      ),
      // No label on a store's own package, or the databases could not be asked: log it the way
      // one logs food with no barcode.
      (l.store || l.notAsked) &&
        h(
          "button",
          { class: "link", onclick: () => backFromBarcode(l.from) },
          l.from === "finish" ? "No label? Name the food instead" : "No label? Estimate it from a photo instead",
        ),
    ),
  );
}

/** The label's numbers for one serving, to check against the package and save. */
function viewLabelForm() {
  const l = state.label;
  const f = l.form;
  const save = (e) => {
    e.preventDefault();
    const amount = num(f.serving_amount);
    if (!(amount > 0)) {
      state.error =
        `Enter the ${f.serving_unit === "ml" ? "millilitres" : "grams"} in one serving. ` +
        "If the label gives none, divide the package's net weight by the number of servings.";
      return render();
    }
    const scale = 100 / amount;
    const body = {
      name: f.name.trim(), brand: f.brand.trim(),
      kcal_100g: round1(num(f.calories) * scale), protein_100g: round1(num(f.protein_g) * scale),
      carbs_100g: round1(num(f.carbs_g) * scale), fat_100g: round1(num(f.fat_g) * scale),
      serving_g: amount, serving_text: f.serving_text.trim(), unit: f.serving_unit, source: "label",
    };
    // With a barcode the server's PUT checks the rest; with none there is no PUT, so the page does (#207).
    const problem = (l.barcode ? "" : productProblem(body)) || per100Problem(body);
    if (problem) {
      state.error = problem;
      return render();
    }
    if (!l.barcode) {
      // No barcode to keep it under (#207): on to how much was eaten, with nothing saved as a product.
      // The label screen stays, so "Check the numbers again" comes back to this form.
      if (l.from === "finish") state.label = null;
      showProduct({ ...body, barcode: null, mine: true }, l.from);
      return render();
    }
    run("Saving…", async () => {
      const { product } = await api("PUT", `/api/foods/barcode/${encodeURIComponent(l.barcode)}`, body);
      state.label = null;
      showProduct(product, l.from);
    });
  };

  return h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("button", { class: "link", onclick: () => { l.form = null; state.error = ""; render(); } }, "‹ Back"),
      h("h1", { class: "grow", style: "margin:0" }, "Check the label"),
    ),
    h("p", { class: "planline checkline" }, "Check every number against the package before you save. The AI can misread small print."),
    f.notes && h("p", { class: "muted small" }, f.notes),
    h(
      "form",
      { class: "card stack", onsubmit: save },
      h("label", {}, "Product name", boundInput(f, "name", { required: true, maxlength: "120", placeholder: "e.g. Creamy peanut butter" })),
      h("label", {}, "Brand", boundInput(f, "brand", { maxlength: "120" })),
      h("label", {}, "Serving size as printed", boundInput(f, "serving_text", { maxlength: "120", placeholder: "e.g. 2 tbsp (32g)" })),
      h(
        "div",
        { class: "row" },
        h("label", { class: "grow" }, "One serving is", boundInput(f, "serving_amount", { ...NUMBER_INPUT, required: true })),
        h(
          "label",
          { class: "grow" },
          "measured in",
          h(
            "select",
            { onchange: (e) => (f.serving_unit = e.target.value) },
            h("option", { value: "g", selected: f.serving_unit === "g" }, "Grams"),
            h("option", { value: "ml", selected: f.serving_unit === "ml" }, "Millilitres"),
          ),
        ),
      ),
      h("div", { class: "small" }, "In one serving:"),
      h(
        "div",
        { class: "nums" },
        h("label", {}, "kcal", boundInput(f, "calories", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Protein g", boundInput(f, "protein_g", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Carbs g", boundInput(f, "carbs_g", { ...NUMBER_INPUT, required: true })),
        h("label", {}, "Fat g", boundInput(f, "fat_g", { ...NUMBER_INPUT, required: true })),
      ),
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, l.barcode ? "Save this product" : "Next: how much you ate"),
    ),
  );
}

function weightChart(weights, summary) {
  const pts = [...weights].reverse(); // oldest first
  if (pts.length < 2) return null;
  const goal = pts.filter((p) => p.goal_lb != null).map((p) => ({ day: p.day, v: p.goal_lb }));
  if (summary?.goal_lb != null && summary.day > pts.at(-1).day) goal.push({ day: summary.day, v: summary.goal_lb });
  const series = [
    ["raw", "Each weigh-in", pts.map((p) => ({ day: p.day, v: p.weight_lb }))],
    ["avg", "7-day average", pts.map((p) => ({ day: p.day, v: p.avg_lb }))],
    ["goal", "Goal", goal],
  ].filter(([, , line]) => line.length > 1);

  const all = series.flatMap(([, , line]) => line);
  const times = all.map((p) => parseDay(p.day).getTime());
  const t0 = Math.min(...times);
  const span = Math.max(...times) - t0 || 1;
  const lo = Math.min(...all.map((p) => p.v));
  const hi = Math.max(...all.map((p) => p.v));
  const range = hi - lo || 1;
  const W = 300, H = 120, pad = 8;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Weight from ${lo} to ${hi} pounds over ${pts.length} entries`);
  for (const [name, , line] of series) {
    const el = document.createElementNS(svg.namespaceURI, "polyline");
    el.setAttribute("class", name);
    el.setAttribute(
      "points",
      line
        .map((p) => {
          const x = pad + ((parseDay(p.day).getTime() - t0) / span) * (W - 2 * pad);
          const y = pad + (1 - (p.v - lo) / range) * (H - 2 * pad);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(" "),
    );
    svg.append(el);
  }
  return h(
    "div",
    {},
    svg,
    h("div", { class: "row muted small" }, h("span", { class: "grow" }, `Low ${lo} lb`), h("span", {}, `High ${hi} lb`)),
    h("div", { class: "legend muted small" }, series.map(([name, label]) => h("span", { class: name }, label))),
  );
}

// ---------- the Weight screen: design C, "Road to goal" (issue #109) ----------
// One row to log a weight, a lead card with what is left and a bar from the start to the goal, the
// road ("What comes next"), the chart, and the weigh-in log behind one row. The server works out the
// road (roadToGoal in server/plan.js) from the phone's day; the page only draws it.

/** A day as the road shows it: "Thu, Dec 25", with the year when it is not this year's. */
function roadDay(day, today) {
  return parseDay(day).toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  });
}
/** A yearly date's month and day alone: "Dec 25". */
const monthDay = (day) => parseDay(`2000${day.slice(4)}`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** Settings, with the calculated plan's form open at the goal weight field. */
async function openGoalWeight() {
  await go("settings");
  state.planForm = { ...planFormFrom(state.user), mode: "plan" };
  render();
  const field = document.getElementById("goal-weight");
  field?.scrollIntoView({ block: "center" });
  field?.focus();
}

const FIRST_DAY = "2000-01-01"; // the first day the server takes
/** The day a weigh-in is for, as the top row says it: "Today", "Yesterday", "Wed, Dec 2", and the year when it is not this year. */
const pickedDay = (day, today) => (day.slice(0, 4) === today.slice(0, 4) ? dayLabel(day) : roadDay(day, today));
/** The page's own words for a day the server would not take; null for a day it takes. */
function badLogDay(day, today) {
  if (day > today) return "That day has not come yet. Pick today or a day before it.";
  if (day < FIRST_DAY) return "Pick a day from Jan 1, 2000 on.";
  return null;
}

/** The top row: the day (a word that opens a date picker), the weight, Save. */
function logRow(today) {
  const form = (state.weightForm ??= { day: today, weight: "" });
  const save = (e) => {
    e.preventDefault();
    const bad = badLogDay(form.day, today);
    if (bad) {
      state.error = bad;
      return render();
    }
    run("Saving…", async () => {
      await api("PUT", `/api/weights/${form.day}`, { weight_lb: Number(form.weight) });
      state.weightForm = null;
      await loadWeights();
    });
  };
  // The date field lies unseen over the word (see .daypick), so tapping the word is tapping the field and a
  // phone opens its own picker. A desktop browser opens its picker only from its icon, so a click asks for it.
  // A day outside min and max is refused here, in the page's own words, and never kept: the field is
  // drawn again with the day there was, so the browser never finds a bad value in a field nobody sees.
  const picker = h("input", {
    type: "date", value: form.day, min: FIRST_DAY, max: today, "aria-label": "Day of this weigh-in",
    onclick: (e) => {
      try {
        e.target.showPicker?.();
      } catch {
        /* the field itself still takes the day */
      }
    },
    onchange: (e) => {
      const day = e.target.value;
      if (!day) return; // emptied: keep the day there was
      state.error = badLogDay(day, today) ?? "";
      if (!state.error) form.day = day;
      render();
    },
  });
  return h(
    "form",
    { class: "card logrow", onsubmit: save },
    h("label", { class: "daypick" }, h("span", { "aria-hidden": "true" }, pickedDay(form.day, today)), h("span", { class: "caret", "aria-hidden": "true" }, "▾"), picker),
    h("input", {
      id: "weigh-in-weight", class: "logweight", type: "number", inputmode: "decimal", min: "20", max: "1500", step: "0.1", required: true,
      placeholder: "Weight", "aria-label": "Weight in pounds", value: form.weight,
      oninput: (e) => (form.weight = e.target.value),
    }),
    h("span", { class: "logunit", "aria-hidden": "true" }, "lb"),
    h("button", { class: "primary", type: "submit" }, "Save"),
    state.error && h("div", { class: "error", role: "alert" }, state.error),
  );
}

/** "Your 7-day average is 247.8 lb, 15.2 lb above today's goal of 232.6 lb." Today's goal is the goal line's weight today. */
function averageSentence(s) {
  if (s.goal_lb == null) return `Your 7-day average is ${s.avg_lb} lb.`;
  const gap = round1(s.avg_lb - s.goal_lb);
  if (gap === 0) return `Your 7-day average is ${s.avg_lb} lb, right on today's goal.`;
  return `Your 7-day average is ${s.avg_lb} lb, ${Math.abs(gap)} lb ${gap > 0 ? "above" : "under"} today's goal of ${s.goal_lb} lb.`;
}

/** The lead card. Losing: what is left, the bar and one sentence. No goal weight, or gaining: the 7-day average leads. */
function leadCard(road, s) {
  if (road.state === "losing" || road.state === "reached") {
    return h(
      "div",
      { class: "card lead" },
      road.state === "losing"
        ? h("div", { class: "big" }, String(road.to_go_lb), h("span", { class: "unit" }, " lb to go"))
        : h("div", { class: "big reachedbig" }, "Goal reached"),
      road.bar && roadBar(road),
      h("div", { class: "planline" }, averageSentence(s)),
    );
  }
  // The average is the big number here, so the sentences under it do not say it again. With no goal
  // weight the goal line is not read (Josh: no dates and no weights from it), so neither is today's point on it.
  return h(
    "div",
    { class: "card lead" },
    h("div", { class: "big" }, String(road.avg_lb), h("span", { class: "unit" }, " lb")),
    h("div", { class: "leadlabel" }, "Your 7-day average"),
    road.state === "gaining" && h("div", { class: "planline" }, road.avg_lb >= road.goal_lb
      ? `You have reached your goal weight of ${road.goal_lb} lb.`
      : `Your goal weight is ${road.goal_lb} lb, ${round1(road.goal_lb - road.avg_lb)} lb above your average.`),
    s.lost_lb != null && s.days > 0 &&
      h("div", { class: "planline" }, `${s.lost_lb >= 0 ? "Down" : "Up"} ${Math.abs(s.lost_lb)} lb from ${s.start_lb} lb in ${s.days} ${s.days === 1 ? "day" : "days"}.`),
    road.state === "none" && h("button", { type: "button", class: "link tap", onclick: openGoalWeight }, "Set a goal weight"),
  );
}

/**
 * The bar from the start weight to the goal weight: filled to the 7-day average, with a tick at each
 * 10 lb mark and size between them. The words: "Start 268 lb" and "Goal 214 lb" under its two ends,
 * and the next milestone's weight over its tick. Widths and places go through el.style (h()), which
 * the page's policy allows.
 */
function roadBar(road) {
  const { bar } = road;
  const pct = (at) => `${round2(at * 100)}%`;
  const next = bar.ticks.find((t) => t.next);
  const said = `From ${road.start_lb} lb at the start to your goal of ${road.goal_lb} lb. Your 7-day average is ${road.avg_lb} lb` +
    (next ? `, and the next milestone is ${next.weight_lb} lb.` : ".");
  return h(
    "div",
    { class: "roadbar", role: "img", "aria-label": said },
    h(
      "div",
      { class: "ticklabels", "aria-hidden": "true" },
      next && h("span", { class: `ticklabel${next.at < 0.15 ? " atstart" : next.at > 0.85 ? " atend" : ""}`, style: `left:${pct(next.at)}` }, `${next.weight_lb} lb`),
    ),
    h(
      "div",
      { class: "bar roadtrack", "aria-hidden": "true" },
      h("div", { style: `width:${pct(bar.at)}` }),
      bar.ticks.map((t) => h("span", { class: `tick${t.reached ? " done" : ""}${t.next ? " next" : ""}`, style: `left:${pct(t.at)}` })),
    ),
    h("div", { class: "barends", "aria-hidden": "true" }, h("span", {}, `Start ${road.start_lb} lb`), h("span", {}, `Goal ${road.goal_lb} lb`)),
  );
}

const WEIGHT_KINDS = ["mark", "waist", "shirt", "goal"];

/** One row of the road: the thing and its weight, and under them its day. Names are text nodes, never HTML. */
function roadRow(r, today) {
  const thing = {
    start: "Start", now: "Now", mark: `${r.weight_lb} lb`, waist: `Pants size ${r.waist_in}`, shirt: `Shirt size ${r.size}`, date: r.name, goal: "Goal weight",
  }[r.kind];
  const weight = r.kind === "mark" || r.weight_lb == null ? null : `${r.weight_lb} lb`;
  let when = r.day ? roadDay(r.day, today) : "";
  if (r.kind === "now") when = "Today, your 7-day average";
  else if (r.kind === "start") when = `Started ${when}`;
  else if (r.kind === "date") when = `${r.day === today ? "Today" : when}${r.yearly ? ", every year" : ""}`;
  else if (r.reached) when = r.day ? `Reached ${when}` : "Reached";
  // Ahead of the person but behind the goal line: the line got there on a day already gone.
  else if (r.day && r.day < today) when = `Was due ${when}`;
  return h(
    "div",
    { class: `roadrow${r.next ? " next" : ""}${r.passed ? " passed" : ""}${r.kind === "now" ? " now" : ""}` },
    h(
      "div",
      { class: "roadline" },
      h("strong", { class: "roadthing" }, r.next && h("span", { class: "nextword" }, "Next "), thing),
      weight && h("span", { class: "roadweight" }, weight),
    ),
    when && h("div", { class: "roadwhen" }, when),
  );
}

/** A row that opens and closes what is under it. */
function foldButton(open, label, onclick) {
  return h(
    "button",
    { type: "button", class: "fold", "aria-expanded": String(open), onclick },
    h("span", { class: "grow" }, label),
    h("span", { "aria-hidden": "true" }, open ? "▴" : "▾"),
  );
}

const ROAD_SHOWN = 4; // rows ahead shown before "Show all" (Josh, 2026-12-06)

/** "What comes next": the rows passed folded into one line, now, the next four, "Show all", and the goal weight last. */
function roadCard(road, today) {
  const ui = state.weightUi;
  const toggle = (key) => () => {
    ui[key] = !ui[key];
    render();
  };
  const head = h(
    "div",
    { class: "roadhead" },
    h("h2", { class: "cardtitle grow" }, "What comes next"),
    h("button", { type: "button", class: "tap", "aria-label": "Edit your special dates and sizes", onclick: () => { ui.editing = true; ui.editError = ""; render(); } }, "Edit"),
  );
  if (!road) return h("div", { class: "card road" }, head, h("p", { class: "muted" }, "Log your weight above, and your milestones show here."));

  const passed = road.rows.filter((r) => r.passed);
  const ahead = road.rows.filter((r) => !r.passed && r.kind !== "now" && r.kind !== "goal");
  const goal = road.rows.find((r) => r.kind === "goal");
  const shown = ui.allOpen ? ahead : ahead.slice(0, ROAD_SHOWN);
  const reached = passed.filter((r) => WEIGHT_KINDS.includes(r.kind)).length;
  const gone = passed.filter((r) => r.kind === "date").length;
  const foldWords = [
    reached && `${reached} ${reached === 1 ? "milestone" : "milestones"} reached`,
    gone && `${gone} ${gone === 1 ? "date" : "dates"} passed`,
  ].filter(Boolean).join(", ") || "Where you started";
  const has = (kind) => road.rows.some((r) => r.kind === kind);
  const assumes = [
    has("waist") && SIZE_CARDS.waist.assumes,
    has("shirt") && SIZE_CARDS.shirt.assumes,
  ].filter(Boolean);
  const sizesDated = road.rows.some((r) => (r.kind === "waist" || r.kind === "shirt") && !r.reached && r.day);
  // Weights with no day: there is no goal line falling to read days from.
  const undated = road.rows.some((r) => !r.passed && WEIGHT_KINDS.includes(r.kind) && !r.reached && !r.day);

  return h(
    "div",
    { class: "card road" },
    head,
    passed.length > 0 && foldButton(ui.passedOpen, `✓ ${foldWords}`, toggle("passedOpen")),
    ui.passedOpen && passed.map((r) => roadRow(r, today)),
    road.rows.filter((r) => r.kind === "now").map((r) => roadRow(r, today)),
    shown.map((r) => roadRow(r, today)),
    ahead.length > ROAD_SHOWN &&
      h("button", { type: "button", class: "link tap showall", "aria-expanded": String(ui.allOpen), onclick: toggle("allOpen") },
        ui.allOpen ? "Show fewer" : `Show all (${ahead.length - ROAD_SHOWN} more)`),
    goal && roadRow(goal, today),
    undated && road.state !== "gaining" &&
      h("div", { class: "small muted roadnote" }, road.state === "none"
        ? "Set a goal weight to see when you should reach each one."
        : "Choose a weekly pace above zero in Settings to see dates."),
    assumes.length > 0 &&
      h("div", { class: "small muted roadnote" }, `Sizes are an estimate. They assume ${assumes.join(", and ")}${sizesDated ? ", and that you follow your goal line" : ""}.`),
    state.specialDates.length === 0 && !state.waist && !state.shirt &&
      h("div", { class: "small muted roadnote" }, "Add your own dates, such as a holiday or a trip, and your clothing sizes, with Edit."),
  );
}

// ---------- US holidays offered when adding a special date (issue #109) ----------
// Josh (2026-12-06): "Add a date" offers the next few US holidays, as shortcuts that only fill the form;
// what is saved is still a name and a day. Worked out here from the phone's own day. These are pure:
// no page, no clock of their own (test/road.test.js runs them as they are).

/** [name, the day it falls on in a year, whether that is the same date every year]. */
const US_HOLIDAYS = [
  ["New Year's Day", (y) => ymd(y, 1, 1), true],
  ["Martin Luther King Jr. Day", (y) => nthWeekday(y, 1, 1, 3), false], // the third Monday of January
  ["Valentine's Day", (y) => ymd(y, 2, 14), true],
  ["Presidents' Day", (y) => nthWeekday(y, 2, 1, 3), false], // the third Monday of February
  ["Easter", (y) => easter(y), false],
  ["Mother's Day", (y) => nthWeekday(y, 5, 0, 2), false], // the second Sunday of May
  ["Memorial Day", (y) => lastWeekday(y, 5, 1), false], // the last Monday of May
  ["Father's Day", (y) => nthWeekday(y, 6, 0, 3), false], // the third Sunday of June
  ["Independence Day", (y) => ymd(y, 7, 4), true],
  ["Labor Day", (y) => nthWeekday(y, 9, 1, 1), false], // the first Monday of September
  ["Halloween", (y) => ymd(y, 10, 31), true],
  ["Thanksgiving", (y) => nthWeekday(y, 11, 4, 4), false], // the fourth Thursday of November
  ["Christmas Day", (y) => ymd(y, 12, 25), true],
];
const ymd = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const weekdayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 is Sunday
/** The `n`th `weekday` (0 Sunday to 6 Saturday) of month `m`. */
const nthWeekday = (y, m, weekday, n) => ymd(y, m, 1 + ((weekday - weekdayOf(y, m, 1) + 7) % 7) + 7 * (n - 1));
/** The last `weekday` of month `m`. */
function lastWeekday(y, m, weekday) {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return ymd(y, m, last - ((weekdayOf(y, m, last) - weekday + 7) % 7));
}
/** Easter Sunday in the Gregorian calendar, by the anonymous algorithm (Meeus, Jones and Butcher). */
function easter(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const hh = (19 * a + b - d - g + 15) % 30; // not h: that is the page's element builder
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - hh - k) % 7;
  const m = Math.floor((a + 11 * hh + 22 * l) / 451);
  const month = Math.floor((hh + l - 7 * m + 114) / 31);
  return ymd(y, month, ((hh + l - 7 * m + 114) % 31) + 1);
}
/**
 * The next `count` holidays on or after `today`, soonest first, each with its day and whether to tick
 * "repeats every year" (only for one on the same date every year). A name the person already has
 * (case ignored) is left out.
 */
function holidaySuggestions(today, taken = [], count = 4) {
  const year = Number(today.slice(0, 4));
  const have = new Set(taken.map((name) => name.toLowerCase()));
  return US_HOLIDAYS.filter(([name]) => !have.has(name.toLowerCase()))
    .map(([name, dayIn, sameDate]) => ({ name, day: [dayIn(year), dayIn(year + 1)].find((d) => d >= today), yearly: sameDate }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    .slice(0, count);
}
// ---------- end of US holidays ----------

const DATE_NAME_CHARS = 60; // the server's specialDateChars; it checks again
// The first day the server takes: from 1900 for a date that repeats (a birth year), else from 2000.
const dayMin = (df) => (df.yearly ? "1900-01-01" : "2000-01-01");

/** The form for a special date: the holidays to pick from (a new one only), a name, a day, "repeats every year". */
function dateFormView(df, today) {
  const ui = state.weightUi;
  const save = (e) => {
    e.preventDefault();
    run("Saving…", async () => {
      const body = { name: df.name, day: df.day, yearly: df.yearly };
      try {
        await api(df.id ? "PUT" : "POST", df.id ? `/api/special-dates/${df.id}` : "/api/special-dates", body);
      } catch (err) {
        if (err.stale || !state.user) throw err; // the session had ended: said on the sign-in screen
        if (err.status !== 404) {
          df.error = err.message;
          return;
        }
        // Removed in another tab meanwhile: say so and show the list as it is now.
        state.dateForm = null;
        ui.editError = err.message;
      }
      if (state.dateForm === df) state.dateForm = null;
      await loadWeights();
    });
  };
  const suggestions = df.id ? [] : holidaySuggestions(today, state.specialDates.map((d) => d.name));
  const dayField = h("input", {
    type: "date", required: true, value: df.day, min: dayMin(df), max: "2100-12-31",
    oninput: (e) => (df.day = e.target.value),
  });
  return h(
    "form",
    { class: "stack dateform", onsubmit: save },
    h("strong", {}, df.id ? "Change this date" : "Add a date"),
    suggestions.length > 0 && [
      h("div", { class: "small" }, "Pick a holiday, or type your own below."),
      h(
        "div",
        { class: "holidays" },
        suggestions.map((s) =>
          h(
            "button",
            { type: "button", onclick: () => { Object.assign(df, { name: s.name, day: s.day, yearly: s.yearly, error: "" }); render(); } },
            h("span", {}, s.name),
            h("span", { class: "muted small" }, roadDay(s.day, today)),
          ),
        ),
      ),
    ],
    h("label", {}, "Name", h("input", {
      type: "text", required: true, maxlength: String(DATE_NAME_CHARS), autocomplete: "off", placeholder: "e.g. Beach trip", value: df.name,
      oninput: (e) => (df.name = e.target.value),
    })),
    h("label", {}, "Day", dayField),
    h("label", { class: "yearly" }, h("input", {
      type: "checkbox", checked: df.yearly,
      // A date that repeats may be a birthday with its real year, so the day field takes years from 1900 at once.
      onchange: (e) => {
        df.yearly = e.target.checked;
        dayField.min = dayMin(df);
      },
    }), "Repeats every year"),
    h("div", { class: "muted small" }, "A trip that lasts days: give its first day. A birthday or holiday: tick “Repeats every year”."),
    df.error && h("div", { class: "error", role: "alert" }, df.error),
    h(
      "div",
      { class: "row wraprow" },
      h("button", { class: "primary", type: "submit" }, df.id ? "Save changes" : "Save date"),
      h("button", { type: "button", onclick: () => { state.dateForm = null; render(); } }, "Cancel"),
    ),
  );
}

/** One special date in the editor, with Change and Remove. */
function dateEntry(d, today) {
  const ui = state.weightUi;
  const remove = () =>
    run("", async () => {
      try {
        await api("DELETE", `/api/special-dates/${d.id}`);
      } catch (err) {
        if (err.stale || !state.user) throw err;
        ui.editError = err.message;
      }
      await loadWeights();
    });
  const change = () => {
    state.dateForm = { id: d.id, name: d.name, day: d.day, yearly: d.yearly, error: "" };
    render();
  };
  return h(
    "div",
    { class: "entry" },
    h("div", { class: "grow" }, h("strong", { class: "entryname" }, d.name), h("div", { class: "muted small" }, d.yearly ? `${monthDay(d.day)}, every year` : roadDay(d.day, today))),
    h(
      "div",
      { class: "entryacts" },
      h("button", { type: "button", class: "tap", "aria-label": `Change ${d.name}`, onclick: change }, "Change"),
      h("button", { type: "button", class: "tap danger", "aria-label": `Remove ${d.name}`, onclick: remove }, "Remove"),
    ),
  );
}

/** The editor behind "Edit": the special dates, then the waist and shirt sizes the projections hang off. */
function editPanel(today) {
  const ui = state.weightUi;
  const done = () => {
    ui.editing = false;
    ui.editError = "";
    state.dateForm = state.waistForm = state.shirtForm = null;
    render();
  };
  const df = state.dateForm;
  return h(
    "div",
    { class: "card stack editroad" },
    h("div", { class: "roadhead" }, h("h2", { class: "cardtitle grow" }, "Your dates and sizes"), h("button", { type: "button", class: "primary tap", onclick: done }, "Done")),
    ui.editError && h("div", { class: "error", role: "alert" }, ui.editError),
    h("div", { class: "editsection" }, "Special dates"),
    state.specialDates.length === 0 &&
      h("div", { class: "muted small" }, "A holiday, a trip, a birthday. Each shows on your road with the weight your goal line has that day."),
    state.specialDates.map((d) => (df?.id === d.id ? null : dateEntry(d, today))),
    df ? dateFormView(df, today)
      : h("button", { type: "button", onclick: () => { state.dateForm = { id: null, name: "", day: "", yearly: false, error: "" }; render(); } }, "Add a date"),
    h("div", { class: "editsection" }, "Sizes"),
    sizeEntry("waist"),
    sizeEntry("shirt"),
  );
}

const SHIRT_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];

// The two size projections differ only in what a size is and the words. `key` names the state slot
// (`state.waist`, `state.waistForm`) and the API path (`/api/waist`). Since #109 their sizes are rows of
// the road, and the pair each hangs off is set in the editor behind "Edit".
const SIZE_CARDS = {
  waist: {
    title: "Pants",
    intro: "Give a waist size to see roughly when each smaller pants size should fit.",
    add: "Add your waist size",
    hint: "Enter the waist size on the pants that fit you, and what you weighed when they fitted.",
    save: "Save waist size",
    assumes: "your waist shrinks in step with your weight",
    current: (p) => String(p.waist_in),
    headline: (p) => [`Pants size ${p.waist_in} at ${p.weight_lb} lb.`, p.now_in != null && ` About ${p.now_in} in now.`],
    input: (form) =>
      h("label", { class: "grow" }, "Pants waist (in)", h("input", {
        type: "number", inputmode: "decimal", min: "20", max: "100", step: "0.5", required: true, value: form.size,
        oninput: (e) => (form.size = e.target.value),
      })),
    body: (form) => ({ waist_in: Number(form.size), weight_lb: Number(form.weight) }),
  },
  shirt: {
    title: "Shirt",
    intro: "Give a shirt size to see roughly when each smaller shirt size should fit.",
    add: "Add your shirt size",
    hint: "Enter the shirt size that fits you, and what you weighed when it fitted.",
    save: "Save shirt size",
    assumes: "each shirt size is an equal step in weight, counting up from XXS",
    current: (p) => p.size,
    headline: (p) => [`Shirt size ${p.size} at ${p.weight_lb} lb.`],
    input: (form) =>
      h("label", { class: "grow" }, "Shirt size", h(
        "select",
        { required: true, onchange: (e) => (form.size = e.target.value) },
        h("option", { value: "", selected: form.size === "" }, "Choose"),
        SHIRT_SIZES.map((size) => h("option", { value: size, selected: form.size === size }, size)),
      )),
    body: (form) => ({ size: form.size, weight_lb: Number(form.weight) }),
  },
};

/** In the editor: one size pair, with Change and Remove, or its form while that is open. */
function sizeEntry(key) {
  const card = SIZE_CARDS[key];
  const formKey = `${key}Form`;
  const p = state[key];
  const form = state[formKey];
  const ui = state.weightUi;

  if (form) {
    const save = (e) => {
      e.preventDefault();
      run("Saving…", async () => {
        try {
          await api("PUT", `/api/${key}`, card.body(form));
        } catch (err) {
          if (err.stale || !state.user) throw err;
          form.error = err.message;
          return;
        }
        state[formKey] = null;
        await loadWeights();
      });
    };
    return h(
      "form",
      { class: "stack sizeform", onsubmit: save },
      h("strong", {}, card.title),
      h("div", { class: "small" }, card.hint),
      h(
        "div",
        { class: "row" },
        card.input(form),
        h("label", { class: "grow" }, "Weight then (lb)", h("input", {
          type: "number", inputmode: "decimal", min: "20", max: "1500", step: "0.1", required: true, value: form.weight,
          oninput: (e) => (form.weight = e.target.value),
        })),
      ),
      form.error && h("div", { class: "error", role: "alert" }, form.error),
      h(
        "div",
        { class: "row wraprow" },
        h("button", { class: "primary", type: "submit" }, card.save),
        h("button", { type: "button", onclick: () => { state[formKey] = null; render(); } }, "Cancel"),
      ),
    );
  }

  const open = () => {
    state[formKey] = { size: p ? card.current(p) : "", weight: String(p ? p.weight_lb : state.weightSummary?.avg_lb ?? "") };
    render();
  };
  if (!p) {
    return h("div", { class: "entry" }, h("div", { class: "grow muted small" }, card.intro), h("button", { type: "button", class: "tap", onclick: open }, card.add));
  }
  const remove = () =>
    run("", async () => {
      try {
        await api("DELETE", `/api/${key}`);
      } catch (err) {
        if (err.stale || !state.user) throw err;
        ui.editError = err.message;
      }
      await loadWeights();
    });
  return h(
    "div",
    { class: "entry" },
    h(
      "div",
      { class: "grow" },
      h("div", {}, card.headline(p)),
      p.sizes.length === 0 && h("div", { class: "small muted" }, "No smaller size comes before your goal weight."),
    ),
    h(
      "div",
      { class: "entryacts" },
      h("button", { type: "button", class: "tap", "aria-label": `Change your ${key} size`, onclick: open }, "Change"),
      h("button", { type: "button", class: "tap danger", "aria-label": `Remove your ${key} size`, onclick: remove }, "Remove"),
    ),
  );
}

/** Every weigh-in, behind one row ("All 21 weigh-ins"): where a weigh-in is changed or deleted. */
function weighInLog() {
  const ui = state.weightUi;
  const n = state.weighIns;
  const change = (w) => {
    state.weightForm = { day: w.day, weight: String(w.weight_lb) };
    state.error = "";
    render();
    window.scrollTo({ top: 0 });
    document.getElementById("weigh-in-weight")?.focus();
  };
  return h(
    "div",
    { class: "card weighinlog" },
    foldButton(ui.logOpen, `All ${n.toLocaleString()} ${n === 1 ? "weigh-in" : "weigh-ins"}`, () => { ui.logOpen = !ui.logOpen; render(); }),
    ui.logOpen && [
      n > state.weights.length && h("div", { class: "muted small" }, `The newest ${state.weights.length} are shown.`),
      ...state.weights.map((w) =>
        h(
          "div",
          { class: "logentry" },
          h("div", { class: "grow" }, h("div", {}, dayLabel(w.day)), h("div", { class: "muted small" }, `avg ${w.avg_lb}`)),
          h("strong", {}, `${w.weight_lb} lb`),
          h(
            "div",
            { class: "entryacts" },
            h("button", { type: "button", class: "tap", "aria-label": `Change the weight for ${w.day}`, onclick: () => change(w) }, "Change"),
            h(
              "button",
              {
                type: "button", class: "tap danger", "aria-label": `Delete weight for ${w.day}`,
                onclick: () =>
                  run("", async () => {
                    await api("DELETE", `/api/weights/${w.day}`);
                    await loadWeights();
                  }),
              },
              "Delete",
            ),
          ),
        ),
      ),
    ],
  );
}

function viewWeight() {
  const today = localDay(new Date());
  const road = state.road;
  return h(
    "div",
    {},
    h("h1", {}, "Weight"),
    logRow(today),
    road && state.weightSummary && leadCard(road, state.weightSummary),
    state.weightUi.editing ? editPanel(today) : roadCard(road, today),
    state.weights.length > 1 && h("div", { class: "card" }, weightChart(state.weights, state.weightSummary)),
    state.weights.length > 0 ? weighInLog() : h("p", { class: "muted" }, "No weights logged yet."),
  );
}

const ACTIVITY_LEVELS = [
  [1.2, "Little or no exercise"],
  [1.375, "Light: 1 to 3 days a week"],
  [1.55, "Moderate: 3 to 5 days a week"],
  [1.725, "Hard: 6 or 7 days a week"],
  [1.9, "Very hard, or a physical job"],
];
const PACES = [
  [0, "Hold my weight"],
  [0.25, "Lose 0.25% a week (slow)"],
  [0.5, "Lose 0.5% a week"],
  [0.75, "Lose 0.75% a week"],
  [1, "Lose 1% a week (fast)"],
  // Not a pace: the server works the pace out from the goal weight and a date.
  ["date", "Reach my goal weight by a date"],
];

const LB_PER_KG = 2.20462;
// Body-fat levels to suggest a goal weight at, leanest first.
const LEAN_LEVELS = [5, 10, 15];

/**
 * Goal weights to suggest for a man's height, from Martin Berkhan's formula for the most
 * muscle a man can carry: height in cm less 100 is his weight in kg at 5% body fat. Each 5
 * points of body fat above that adds 5% of that weight. The formula says nothing for women,
 * so they get no suggestion.
 */
function suggestedGoalWeights(sex, heightIn) {
  if (sex !== "male" || !(heightIn >= 36 && heightIn <= 96)) return [];
  const leanestLb = (heightIn * 2.54 - 100) * LB_PER_KG;
  if (leanestLb < 20) return [];
  return LEAN_LEVELS.map((fat) => ({ fat, lb: Math.round(leanestLb * (1 + (fat - 5) / 100)) }));
}

function planFormFrom(u) {
  return {
    mode: u.plan_start_day ? "plan" : "fixed",
    calorie_goal: u.calorie_goal,
    sex: u.sex ?? "",
    birth_year: u.birth_year ?? "",
    feet: u.height_in ? Math.floor(u.height_in / 12) : "",
    inches: u.height_in ? round1(u.height_in % 12) : "",
    activity: u.activity ?? 1.375,
    pace_pct: u.goal_day ? "date" : (u.pace_pct ?? 0.5),
    goal_weight_lb: u.goal_weight_lb ?? "",
    goal_day: u.goal_day ?? "",
    start_day: u.plan_start_day ?? localDay(new Date()),
  };
}

// What a download already under way is called: the two are worded apart ("data is", "photos are").
const DOWNLOAD_BUSY = {
  data: "Your data is already being prepared. Wait for that download to finish.",
  photos: "Your photos are already being prepared. Wait for that download to finish.",
};

/**
 * Starts a download of the person's data. A link with `download` that gets an error saves a
 * file named export.json that holds the error and says nothing, so the page asks first with a
 * HEAD request (which reads nothing and holds no place) and starts the real download only
 * when the answer is 200. `what` is "data" or "photos".
 */
async function startDownload(url, what) {
  state.downloadNote = "";
  let status;
  let wait = 0; // Retry-After on a 429: the photo downloads for today are used up (issue #287)
  try {
    const head = await fetch(url, { method: "HEAD", credentials: "same-origin" });
    status = head.status;
    wait = Number(head.headers.get("Retry-After")) || 0;
  } catch {
    status = 0;
  }
  if (status === 401 && state.user) {
    forgetAccountData();
  } else if (status === 0) {
    state.downloadNote = "No connection to the server.";
  } else if (status === 429 && wait) {
    const when = new Date(Date.now() + wait * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
    state.downloadNote = `You have used today's photo downloads. You can download them again after ${when}. Your data download is not limited.`;
  } else if (status === 429) {
    state.downloadNote = DOWNLOAD_BUSY[what];
  } else if (status === 413) {
    state.downloadNote = "There are too many photos for one download.";
  } else if (status !== 200) {
    state.downloadNote = "Something went wrong on the server. Try again.";
  } else {
    const link = h("a", { href: url, download: true });
    document.body.append(link);
    link.click();
    link.remove();
  }
  render();
}

/**
 * The protein goal card (issue #85): the person's own number, or nothing to use the default of
 * 1 g per pound of goal weight, which is shown as the field's placeholder and in a line below.
 */
function proteinCard() {
  const u = state.user;
  const p = (state.proteinForm ??= { value: u.protein_goal_g ?? "", error: "" });
  const fallback = u.goal_weight_lb != null ? Math.round(u.goal_weight_lb) : null;
  const save = (e) => {
    e.preventDefault();
    const text = String(p.value).trim();
    const n = Number(text);
    if (text !== "" && !(Number.isInteger(n) && n >= 10 && n <= 2000)) {
      p.error = "Give a whole number of grams from 10 to 2,000, or leave it empty to use the default.";
      render();
      return;
    }
    p.error = "";
    run("Saving…", async () => {
      state.user = (await api("PUT", "/api/protein-goal", { protein_goal_g: text === "" ? null : n })).user;
      state.proteinForm = null;
      state.dayData = null;
    });
  };
  return h(
    "form",
    { class: "card stack", onsubmit: save },
    h(
      "label",
      {},
      "Daily protein goal (g)",
      h("input", {
        type: "number", inputmode: "numeric", min: "10", max: "2000", step: "1", value: p.value,
        placeholder: fallback == null ? "None" : String(fallback),
        oninput: (e) => { p.value = e.target.value; },
      }),
    ),
    h(
      "div",
      { class: "muted small" },
      fallback == null
        ? "You have no protein goal yet. Type a number, or set a goal weight above (choose \"Worked out from my weight\") and it will be 1 g per pound of it."
        : `Left empty, it is ${fallback.toLocaleString()} g: 1 g of protein per pound of your goal weight (${u.goal_weight_lb} lb). It follows your goal weight when you change it.`,
    ),
    p.error && h("div", { class: "error" }, p.error),
    h("button", { class: "primary", type: "submit" }, "Save protein goal"),
  );
}

function viewSettings() {
  // What is typed lives in state, because the screen is rebuilt whenever data arrives.
  const f = (state.planForm ??= planFormFrom(state.user));
  // The suggestions follow sex and height as they are typed. They are redrawn in place,
  // because rebuilding the screen would take the keyboard away mid-number.
  const suggestions = h("div", { class: "stack" });
  const drawSuggestions = () => {
    const weights = suggestedGoalWeights(f.sex, Number(f.feet) * 12 + Number(f.inches || 0));
    suggestions.hidden = weights.length === 0;
    suggestions.replaceChildren(
      ...(weights.length === 0
        ? []
        : [
            h("div", { class: "small" }, "Suggested goal weights for your height. Tap one to use it."),
            h(
              "div",
              { class: "row" },
              weights.map((w) =>
                h(
                  "button",
                  { type: "button", class: "grow", onclick: () => { f.goal_weight_lb = w.lb; render(); } },
                  h("b", {}, `${w.lb} lb`),
                  h("div", { class: "muted small" }, `${w.fat}% body fat`),
                ),
              ),
            ),
            h(
              "div",
              { class: "muted small" },
              "These are the most muscle a man of your height can carry (Martin Berkhan's formula), " +
                "at three levels of leanness. Without years of lifting, you would be lighter than this at the same leanness.",
            ),
          ]),
    );
  };
  drawSuggestions();

  const input = (key, attrs) =>
    h("input", {
      value: f[key],
      oninput: (e) => {
        f[key] = e.target.value;
        if (key === "feet" || key === "inches") drawSuggestions();
      },
      ...attrs,
    });
  const select = (key, options, onchange) =>
    h(
      "select",
      {
        required: true,
        onchange: (e) => {
          f[key] = e.target.value;
          onchange?.();
        },
      },
      options.map(([value, label]) => h("option", { value, selected: String(f[key]) === String(value) }, label)),
    );

  const byDate = f.pace_pct === "date";
  // The pace the server worked out, shown while the form still holds what was saved.
  const u = state.user;
  const savedByDate =
    byDate && u.plan_start_day && u.goal_day === f.goal_day && u.plan_start_day === f.start_day &&
    Number(f.goal_weight_lb) === u.goal_weight_lb;

  const save = (e) => {
    e.preventDefault();
    run("Saving…", async () => {
      if (f.mode === "plan") {
        state.user = (
          await api("PUT", "/api/plan", {
            sex: f.sex,
            birth_year: Number(f.birth_year),
            height_in: Number(f.feet) * 12 + Number(f.inches || 0),
            activity: Number(f.activity),
            ...(byDate ? { goal_day: f.goal_day } : { pace_pct: Number(f.pace_pct) }),
            goal_weight_lb: f.goal_weight_lb === "" ? null : Number(f.goal_weight_lb),
            start_day: f.start_day,
          })
        ).user;
      } else {
        state.user = (await api("PUT", "/api/me", { calorie_goal: Number(f.calorie_goal) })).user;
        if (state.user.plan_start_day) state.user = (await api("DELETE", "/api/plan")).user;
      }
      state.planForm = null;
      state.dayData = null;
    });
  };
  const signOut = (everywhere = false) =>
    run("", async () => {
      await api("POST", everywhere ? "/api/logout/all" : "/api/logout");
      forgetAccountData();
      state.authMode = "login";
    });

  return h(
    "div",
    {},
    h("h1", {}, "Settings"),
    h("p", { class: "muted" }, `Signed in as ${state.user.name}${state.user.role === "admin" ? " (admin)" : ""}`),
    h(
      "form",
      { class: "card stack", onsubmit: save },
      h(
        "label",
        {},
        "Daily calorie goal",
        select("mode", [["fixed", "A number I choose"], ["plan", "Worked out from my weight"]], render),
      ),
      f.mode === "fixed" &&
        h(
          "label",
          {},
          "Calories a day",
          input("calorie_goal", { type: "number", inputmode: "numeric", min: "500", max: "10000", step: "1", required: true }),
        ),
      f.mode === "plan" && [
        h(
          "p",
          { class: "muted small" },
          "The goal is what you burn in a day, less what it takes to lose weight at the pace you pick. " +
            "It follows your 7-day average weight, so log your weight on the Weight tab. For adults only.",
        ),
        // `tdee` in server/plan.js.
        h(
          "p",
          { class: "muted small" },
          "What you burn is estimated with the Mifflin-St Jeor equation, from your weight, height, age and sex, times a factor for your activity. ",
          h(
            "a",
            { href: "https://pubmed.ncbi.nlm.nih.gov/2305711/", target: "_blank", rel: "noopener" },
            "Source: Mifflin and others, American Journal of Clinical Nutrition, 1990",
          ),
        ),
        // From "The app is not medical advice" in the terms (docs/legal/terms-of-use.md).
        h(
          "p",
          { class: "muted small" },
          "This is not medical advice: talk to a doctor or dietitian before you change how you eat, above all if you are pregnant or breastfeeding, " +
            "have or have had an eating disorder, have diabetes or another condition that food affects, or take a medicine that diet affects.",
        ),
        h(
          "div",
          { class: "row" },
          h("label", { class: "grow" }, "Sex", select("sex", [["", "Choose…"], ["male", "Male"], ["female", "Female"]], drawSuggestions)),
          h("label", { class: "grow" }, "Birth year", input("birth_year", { type: "number", inputmode: "numeric", min: "1900", max: String(new Date().getFullYear()), step: "1", required: true })),
        ),
        h(
          "div",
          { class: "row" },
          h("label", { class: "grow" }, "Height (ft)", input("feet", { type: "number", inputmode: "numeric", min: "3", max: "7", step: "1", required: true })),
          h("label", { class: "grow" }, "and inches", input("inches", { type: "number", inputmode: "decimal", min: "0", max: "11.9", step: "0.1", required: true })),
        ),
        h("label", {}, "Activity", select("activity", ACTIVITY_LEVELS)),
        h("label", {}, "Pace", select("pace_pct", PACES, render)),
        ...(!byDate ? [] : [
          h("label", {}, "Reach my goal weight by", input("goal_day", { type: "date", min: f.start_day, required: true })),
          h(
            "div",
            { class: "muted small" },
            savedByDate
              ? `That works out to losing ${round2(u.pace_pct)}% of your weight a week.` +
                (u.pace_faster_than_advised ? ` ${PACE_WARNING}` : "")
              : "The pace is worked out when you save, from your weight when the plan starts. Above 1% a week, it says so.",
          ),
        ]),
        h(
          "div",
          { class: "row" },
          h("label", { class: "grow" }, byDate ? "Goal weight (lb)" : "Goal weight (lb, optional)", input("goal_weight_lb", { id: "goal-weight", type: "number", inputmode: "decimal", min: "20", max: "1500", step: "0.1", required: byDate })),
          h("label", { class: "grow" }, "Plan starts", input("start_day", { type: "date", required: true })),
        ),
        suggestions,
      ],
      state.error && h("div", { class: "error" }, state.error),
      h("button", { class: "primary", type: "submit" }, "Save goal"),
    ),
    proteinCard(),
    state.usage &&
      h(
        "div",
        { class: "card" },
        h("strong", {}, "AI estimates this month"),
        h(
          "p",
          {},
          state.usage.estimates === 0
            ? "None yet."
            : `${state.usage.estimates} ${state.usage.estimates === 1 ? "estimate" : "estimates"}, about $${state.usage.cost_usd.toFixed(2)}` +
                ` ($${(state.usage.cost_usd / state.usage.estimates).toFixed(3)} each on average)`,
        ),
        state.usage.unpriced > 0 &&
          h("p", { class: "muted small" }, `${state.usage.unpriced} of them used a model with no known price and are not in the total.`),
        // What is left (issue #65) under the server's own heading for it, and a line the server has for the account, if any.
        u.ai && h("strong", {}, u.ai.heading),
        u.ai && h("p", {}, aiOut(u.ai) ? aiOutText(u.ai) : aiLeftText(u.ai)),
        u.ai?.note && h("p", { class: "muted small" }, aiNoteText(u.ai.note)),
      ),
    appearanceCard(),
    nameCard(),
    signInCard(),
    emailCard(),
    h(
      "div",
      { class: "card stack" },
      h("strong", {}, "Your data"),
      h("button", { type: "button", class: "wide", onclick: () => startDownload("/api/export", "data") }, "Download my data"),
      h("div", { class: "muted small" }, "A file of your meals and foods, weigh-ins, goal settings, saved barcodes and AI use."),
      h("button", { type: "button", class: "wide", onclick: () => startDownload("/api/export/photos", "photos") }, "Download my photos"),
      h("div", { class: "muted small" }, "A ZIP file with each meal photo as a picture. It can be big, so use Wi-Fi."),
      state.downloadNote && h("div", { class: "error" }, state.downloadNote),
    ),
    h("button", { class: "wide", onclick: () => signOut() }, "Sign out"),
    h(
      "div",
      { class: "card stack" },
      h("strong", {}, "Signed in somewhere else?"),
      h("button", { type: "button", class: "wide", onclick: () => signOut(true) }, "Sign out everywhere"),
      h("div", { class: "muted small" }, "Signs this account out of every phone and browser, this one too. For a lost phone, or a sign-in left on someone else's computer."),
    ),
    feedbackCard(),
    supportCard(),
    state.user.role === "admin" && feedbackReadCard(),
    state.user.role === "admin" && adminModuleCard(),
    deleteAccountCard(),
    legalLinks({ class: "muted small" }),
    h("div", { class: "muted small" }, h("a", { href: "/licenses.html", target: "_blank", rel: "noopener" }, "Acknowledgements and licences")),
  );
}

/**
 * Settings, admins only: a screen the server sends to an admin's session alone (GET /admin.js;
 * issue #65), loaded once and drawn here. Everyone else's page never asks for it and holds none of it.
 * `adminModule` (declared beside accountEpoch) is the module, "loading", or the Error that stopped it.
 */
function adminModuleCard() {
  if (!adminModule) {
    adminModule = "loading";
    import("/admin.js").then(
      (m) => {
        adminModule = m;
        render();
      },
      (err) => {
        adminModule = err;
        render();
      },
    );
  }
  if (adminModule === "loading") return h("div", { class: "card muted" }, "Loading…");
  if (adminModule instanceof Error) return h("div", { class: "card error" }, "The admin screen could not be loaded. Reload the page to try again.");
  return [adminModule.labelsCard({ h, api, render }), adminModule.card({ h, api, render })];
}

/**
 * Settings: a message to the people who run the app (issue #101). Sent as text and shown to an
 * admin as text. Nobody is emailed and nobody answers, and the card says so. The limits are the
 * server's (`feedbackChars` and the rest of `LIMITS`), whose message is shown if one is hit.
 */
const FEEDBACK_CHARS = 2000; // the server's feedbackChars; it checks again
function feedbackCard() {
  const fb = (state.feedback ??= { text: "", sent: false, error: "" });
  const box = h("textarea", {
    id: "feedback-text", name: "feedback-text", rows: "4", maxlength: String(FEEDBACK_CHARS), value: fb.text,
    placeholder: "A bug, an idea, or something that annoyed you",
    "aria-label": "Your message",
    oninput: (e) => (fb.text = e.target.value),
  });
  const send = (e) => {
    e.preventDefault();
    if (!box.value.trim()) {
      fb.error = "Write a message first.";
      return render();
    }
    run("Sending…", async () => {
      try {
        await api("POST", "/api/feedback", { message: box.value });
      } catch (err) {
        if (err.stale || !state.user) throw err; // the session had ended: said on the sign-in screen
        fb.error = err.message;
        return;
      }
      state.feedback = { text: "", sent: true, error: "" };
    });
  };
  return h(
    "form",
    { class: "card stack", onsubmit: send },
    h("strong", {}, "Send feedback"),
    h("label", { for: "feedback-text" }, "Tell the people who make this app what to fix or add."),
    box,
    h(
      "div",
      { class: "muted small" },
      "We read these, but we cannot answer: the app sends no replies, by email or here, so do not wait for a reply. " +
        "Do not write anything you want kept private. Your message is saved with your name and the time for up to 90 days, or until you delete your account if that is sooner (backup copies keep it for up to about 120 days more).",
    ),
    fb.error && h("div", { class: "error", role: "alert" }, fb.error),
    fb.sent && h("div", { class: "notice", role: "status" }, "Thank you. Your message was sent."),
    h("button", { type: "submit", class: "wide" }, "Send"),
  );
}

/**
 * Settings: dark or light, kept on this device and never sent to the server. A tap changes the page and
 * the buttons in place, so nothing typed on the screen is touched. Without storage it lasts until a reload.
 */
function appearanceCard() {
  const buttons = APPEARANCES.map(([appearance, label]) =>
    h("button", { type: "button", "data-appearance": appearance, onclick: () => choose(appearance) }, label),
  );
  const paint = () =>
    buttons.forEach((b) => {
      const on = b.dataset.appearance === document.documentElement.dataset.appearance;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  const choose = (appearance) => {
    showAppearance(appearance);
    try {
      localStorage.setItem(APPEARANCE_KEY, appearance);
    } catch {
      /* the page works without it */
    }
    paint();
  };
  paint();
  return h(
    "div",
    { class: "card" },
    h("strong", {}, "Appearance"),
    h("div", { class: "slots", role: "group", "aria-label": "Appearance" }, buttons),
    h("div", { class: "muted small" }, "Your choice is kept on this device only."),
  );
}

/** Settings: where to write for help, since feedback gets no reply. Requests about a person's data go to the address in the privacy policy. */
const SUPPORT_EMAIL = "support@snapandlog.com";
function supportCard() {
  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, "Contact support"),
    h("div", {}, "For help with the app, send an email to this address:"),
    h("div", {}, h("a", { href: `mailto:${SUPPORT_EMAIL}` }, SUPPORT_EMAIL)),
  );
}

/**
 * Settings, admins only: what people have sent, newest first, 50 at a time, all as text nodes. Each can
 * be deleted, in two steps so one tap cannot do it.
 */
function feedbackReadCard() {
  const list = state.feedbackList;
  const load = (before) =>
    run("Loading…", async () => {
      try {
        const got = await api("GET", `/api/admin/feedback${before ? `?before=${encodeURIComponent(before)}` : ""}`);
        state.feedbackList = { messages: [...(before ? list.messages : []), ...got.messages], next_before: got.next_before, error: "" };
      } catch (err) {
        if (err.stale || !state.user) throw err;
        state.feedbackList = { messages: before ? list.messages : [], next_before: null, error: err.message };
      }
    });
  // A message's place, as the server names one: its id can be given out again once it is deleted.
  const placeOf = (m) => `${m.created_at},${m.id}`;
  const ask = (place) => {
    list.deleting = place;
    render();
  };
  const remove = (place) =>
    run("Deleting…", async () => {
      try {
        await api("DELETE", `/api/admin/feedback/${encodeURIComponent(place)}`);
      } catch (err) {
        if (err.stale || !state.user) throw err;
        // A 404: already gone, by its 90 days, its account or another tab. It leaves the list all the same.
        if (err.status !== 404) {
          list.error = err.message;
          return;
        }
      }
      state.feedbackList = { ...list, messages: list.messages.filter((m) => placeOf(m) !== place), deleting: null, error: "" };
    });
  if (!list) return h("div", { class: "card stack" }, h("strong", {}, "Messages from people"), h("button", { type: "button", class: "wide", onclick: () => load() }, "Show messages"));
  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, "Messages from people"),
    list.error && h("div", { class: "error", role: "alert" }, list.error),
    h("div", { class: "muted small" }, "Each message is deleted 90 days after it was sent."),
    list.messages.length === 0 && !list.next_before && !list.error && h("div", { class: "muted" }, "There are no messages."),
    list.messages.map((m) =>
      h(
        "div",
        { class: "stack" },
        h("div", { class: "muted small" }, `${m.name} (id ${m.user_id}), ${m.created_at} UTC`),
        // pre-wrap keeps the person's line breaks; it is still a text node.
        h("div", { style: "white-space:pre-wrap;overflow-wrap:anywhere" }, m.message),
        list.deleting === placeOf(m)
          ? h(
              "div",
              { class: "stack" },
              h("div", {}, "Delete this message? It cannot be undone."),
              h("button", { type: "button", onclick: () => ask(null) }, "Keep it"),
              h("button", { type: "button", class: "danger", onclick: () => remove(placeOf(m)) }, "Delete for good"),
            )
          : h("button", { type: "button", class: "danger", "aria-label": `Delete the message from ${m.name}, ${m.created_at} UTC`, onclick: () => ask(placeOf(m)) }, "Delete…"),
      ),
    ),
    list.next_before && h("button", { type: "button", class: "wide", onclick: () => load(list.next_before) }, "Show older"),
  );
}

/**
 * Settings: the ways into the account (a password, Google, Apple), and linking or unlinking Google.
 * Sign in with Apple is in the iPhone app only (#51), so an Apple account is shown, never offered.
 * Google can be unlinked while another way in works, as the server says (can_unlink_google): a
 * password, or Apple while Apple sign-in is on.
 */
function signInCard() {
  const u = state.user;
  if (!u.google && !u.apple && !state.config.google) return null;
  const unlinkGoogle = () =>
    run("Unlinking…", async () => {
      state.user = (await api("DELETE", "/api/me/google")).user;
      state.notice = { text: "Your Google account is unlinked." };
    });
  const ways = u.has_password
    ? "With your name and password."
    : u.google && u.apple
      ? "With Google, or with Apple in the iPhone app. This account has no password."
      : u.apple
        ? "With Apple only, in the iPhone app. This account has no password."
        : "With Google only. This account has no password.";
  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, "Signing in"),
    h("div", {}, ways),
    u.apple && h("div", {}, `Apple account linked${u.apple.email ? `: ${u.apple.email}` : "."}`),
    u.google
      ? h(
          "div",
          { class: "row" },
          h("span", { class: "grow" }, `Google account linked${u.google.email ? `: ${u.google.email}` : "."}`),
          u.can_unlink_google && h("button", { type: "button", onclick: unlinkGoogle }, "Unlink"),
        )
      : // A real form post, not a fetch: the browser itself has to go to Google.
        state.config.google &&
        h("form", { method: "post", action: "/auth/google/link" }, googleButton("button", "Link a Google account", { type: "submit" })),
    u.can_unlink_google && u.apple && !u.has_password &&
      h("div", { class: "muted small" }, "Once Google is unlinked, this account signs in only with Apple, in the iPhone app."),
    state.notice && !state.notice.del && h("div", { class: state.notice.bad ? "error" : "notice" }, state.notice.text),
  );
}

/** Settings' last card: deleting the account, in two deliberate steps, so one tap cannot do it. */
function deleteAccountCard() {
  const u = state.user;
  const d = state.deleting; // null until "Delete my account" is pressed
  const card = (...kids) =>
    h(
      "div",
      // Set apart from "Sign out" above it. Through el.style, which the page's policy allows.
      { class: "card stack", style: "margin-top:28px" },
      h("strong", {}, "Delete my account"),
      h(
        "p",
        {},
        "This deletes your account and everything in it: your meals and their photos, your weigh-ins, " +
          "your goal and sizes, and the barcode numbers you saved. It cannot be undone.",
      ),
      h("p", { class: "muted small" }, "Backup copies of the database still hold it for up to about 120 days. Then it is gone from those too."),
      // What came back from confirming with Google.
      state.notice?.del && h("div", { class: "error" }, state.notice.text),
      ...kids,
    );
  if (u.role === "admin") return card(h("p", {}, "An admin account cannot be deleted here."));
  if (!d) {
    const ask = () => {
      state.deleting = { password: "", error: "" };
      render();
    };
    return card(h("button", { type: "button", class: "danger", onclick: ask }, "Delete my account…"));
  }
  const keep = h("button", { type: "button", onclick: () => { state.deleting = null; render(); } }, "Keep my account");
  // An account with Apple and no Google confirms with Apple, which only the iPhone app can do (#51).
  if (!u.has_password && !u.google) {
    return card(h("p", {}, "This account signs in with Apple, so it is deleted in the iPhone app, where you confirm with Apple."), keep);
  }
  if (!u.has_password) {
    return card(
      h("p", {}, "To prove it is you, you go to Google and pick the Google account linked to this one. The account is deleted when you come back."),
      // A real form post, not a fetch: the browser itself has to go to Google.
      h("form", { method: "post", action: "/auth/google/delete" }, googleButton("button", "Confirm with Google and delete", { type: "submit" })),
      keep,
    );
  }
  const password = h("input", {
    id: "delete-password", name: "delete-password", type: "password", autocomplete: "current-password", required: true,
    value: d.password, oninput: (e) => (d.password = e.target.value),
  });
  const submit = (e) => {
    e.preventDefault();
    run("Deleting your account…", async () => {
      let answer;
      try {
        answer = await api("DELETE", "/api/me", { password: password.value });
      } catch (err) {
        if (err.stale || !state.user) throw err; // the session had ended: said on the sign-in screen
        d.error = err.message;
        return;
      }
      forgetAccountData();
      Object.assign(state, { authMode: "login", goodbye: answer.apple_by_hand ? AUTH_WORDS.deletedapple : AUTH_WORDS.deleted });
    });
  };
  return h(
    "form",
    { onsubmit: submit },
    card(
      // Which account the password is for, so a password manager can fill the right one.
      h("input", { type: "text", name: "username", autocomplete: "username", value: u.name, readonly: true, hidden: true }),
      h("label", {}, "Your password, to confirm", password),
      d.error && h("div", { class: "error" }, d.error),
      h("button", { type: "submit", class: "danger" }, "Delete everything for good"),
      keep,
    ),
  );
}

/** The views that are a tab's own. Every other one is reached from these, and holds something unsaved. */
const TAB_VIEWS = ["today", "weight", "settings"];

/**
 * A tab, tapped. While "Before you go on" is up, the view it stands in front of is held for as long as Settings
 * is open past it, and Today and Weight lead back to a meal or another entry not yet saved, not away from it,
 * and to their own view without starting its forms again. That holds too when the consent has been given by the
 * time a tab leads back, as when it was agreed to on another device and a save in Settings brought that answer.
 */
function goTab(view) {
  if (state.user?.needs_consent && state.view !== "settings") {
    state.behindConsent = state.view;
    if (state.consentForm) state.consentForm.said ??= state.error;
  }
  if (view !== "settings") {
    const held = state.behindConsent;
    state.behindConsent = "";
    if (held && (held === view || !TAB_VIEWS.includes(held))) {
      state.view = held;
      if (!state.user.needs_consent) return run("", showBehindConsent);
      state.error = "";
      return render();
    }
    // Another view: what the last one said is not its own.
    if (state.consentForm) state.consentForm.said = "";
  }
  go(view);
}

function tabs() {
  const tab = (view, label) =>
    h("button", { class: state.view === view ? "on" : "", onclick: () => goTab(view) }, label);
  return h("nav", { class: "tabs" }, h("div", {}, tab("today", "Today"), tab("weight", "Weight"), tab("settings", "Settings")));
}

function render() {
  // An account with no consent to the wording in force is asked for it before anything but Settings (issue #260).
  const askConsent = state.user?.needs_consent && state.view !== "settings";
  // However the scanner was left (back, a result, signing out), the camera goes off with it.
  if (state.view !== "scan" || !state.user || askConsent) stopCamera();
  const views = {
    today: viewToday, compose: viewCompose, meal: viewMeal, again: viewAgain, finish: viewFinish,
    scan: viewScan, question: viewQuestion, product: viewProduct, label: viewLabel, weight: viewWeight, settings: viewSettings,
  };
  root.replaceChildren(
    // A link from an email comes first, signed in or not.
    state.mailLink
      ? viewMailLink()
      : askConsent
        ? viewConsent()
        : state.user
          ? views[state.view]()
          : state.signup
            ? viewSignup()
            : viewAuth(),
    state.user && !state.mailLink && (askConsent || !["meal", "compose", "again", "finish", "scan", "question", "product", "label"].includes(state.view)) ? tabs() : "",
    state.busy ? h("div", { class: "overlay" }, h("div", {}, h("div", { class: "spinner" }), state.busy)) : "",
  );
}

// ---------- start ----------

/**
 * A link from an email (issue #5) carries its one-use token after #verify= or #reset=. A fragment
 * is never sent to a server, in a request or a Referer. It is read at start, and again whenever the
 * fragment changes (a link opened in a tab already on the app does not load the page again), and
 * taken off the address bar and the tab's history entry at once, so it is not left on screen, in
 * that entry, or for any script that reads the address later. Whether the browser's own history
 * list keeps the address as it was first opened has not been checked. True when there was one.
 */
function takeMailLink() {
  const link = /^#(verify|reset)=(.*)$/s.exec(location.hash);
  if (!link) return false;
  history.replaceState(null, "", location.pathname + location.search);
  const m = { kind: link[1], token: link[2] };
  Object.assign(state, { mailLink: m, error: "" });
  lookUpMailLink(m);
  return true;
}
// The shape of every link's token: 22 and 43 characters of base64url (server/app.js, newMailToken).
const MAIL_TOKEN = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const mailLookups = new Map(); // "kind=token" -> the server's answer, a promise
/**
 * Asks the server whose account a link is for, so the screen can say so before it is used. Any
 * other site can open this page with a fragment of its choosing, so a token of the wrong shape is
 * never sent, and one link is asked about at most once in this tab: the same fragment again reuses
 * the answer, unless that was no answer at all (no connection, or too many wrong links). Too many
 * wrong links (429) shows no form at all, not one without the account's name: a reset link shown
 * unnamed could be someone else's, and saving it would sign the person out and lead them into
 * that account (the review of PR #263, round four).
 */
function lookUpMailLink(m) {
  if (!MAIL_TOKEN.test(m.token)) {
    m.dead = `This link has run out or has been used already. Ask for a new one${m.kind === "verify" ? " in Settings" : ""}.`;
    return;
  }
  const key = `${m.kind}=${m.token}`;
  if (!mailLookups.has(key)) {
    const asked = api("POST", "/api/email/link", { kind: m.kind, token: m.token }, { anyAccount: true });
    mailLookups.set(key, asked);
    asked.catch((err) => {
      if (err.status !== 400) mailLookups.delete(key);
    });
  }
  mailLookups
    .get(key)
    .then((about) => (m.about = about))
    .catch((err) => (m.dead = err.status === 429 ? `This link could not be checked just now. ${err.message}` : err.message))
    .finally(() => {
      if (state.mailLink === m) render();
    });
}
addEventListener("hashchange", () => {
  if (takeMailLink()) render();
});

(async () => {
  takeMailLink();
  let checked; // set in the same synchronous run as the line above, before any screen can be used
  startCheck = new Promise((resolve) => (checked = resolve));
  // Back from Google, the address says what came of it. Read it once and take it off the
  // address, so a refresh does not say it again.
  const word = new URLSearchParams(location.search).get("auth");
  keepAdTag(location.search);
  if (word) history.replaceState(null, "", location.pathname);
  state.config = await api("GET", "/api/config", undefined, { anyAccount: true }).catch(() => state.config);
  // A signed-in person only goes to Google to link an account or to delete one, which they do
  // from Settings, so whatever came of it is said there. "deleted" and "deletedapple" are said only on the
  // sign-in screen: an address carrying one opened while someone is signed in deleted nothing.
  const deleted = word === "deleted" || word === "deletedapple";
  const said = Object.hasOwn(AUTH_WORDS, word ?? "") && !deleted;
  const me = api("GET", "/api/me");
  // First to hear, so the start-up's own handling below runs before a waiting sign-in goes on.
  me.then(checked, checked);
  try {
    state.user = (await me).user;
    if (said) {
      state.view = "settings";
      state.usage = await api("GET", "/api/usage");
    } else {
      await loadDay();
    }
  } catch (err) {
    // Someone signed in, or the account was let go, while Lou's day or usage was out (#272): the
    // page is not the start-up's.
    if (err.stale) return;
    forgetAccountData(); // whatever loaded before the failure goes too
  }
  if (state.user && said) {
    state.notice = { text: AUTH_WORDS[word], bad: word !== "linked", del: DELETE_WORDS.includes(word) };
  } else if (!state.user && deleted) {
    state.goodbye = AUTH_WORDS[word];
  } else if (!state.user && word === "signup") {
    try {
      state.signup = await api("GET", "/api/signup");
    } catch (err) {
      state.error = err.message;
    }
  } else if (said) {
    state.error = AUTH_WORDS[word];
  }
  render();
})();
