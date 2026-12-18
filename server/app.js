import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AnalyzeError, PRICE_CEILING, costAtMostUsd, costUsd, spendLimitWarning } from "./analyze.js";
import { AppleError, makeAppleNonces, nonceClaim } from "./apple.js";
import {
  APP_VERSION_HEADER, Busy, carriesSession, checkHashRoom, clearSessionCookie, currentUser, endAllSessions, endSession, fromApp, hashPassword, needsRehash,
  randomToken, readCookie, safeEqual, sessionMark, setCookie, sha, startSession, userById, verifyPassword,
} from "./auth.js";
import { displayBarcode, normalizeBarcode, per100FromServing, storeBarcode } from "./barcode.js";
import { PHOTO_TOTALS, deleteAccountRows, photoTag } from "./db.js";
import { makeSizeGuard } from "./dbsize.js";
import { createExporter } from "./export.js";
import { GOOGLE_ORIGIN, GoogleError } from "./google.js";
import { makeSavedLookups } from "./lookups.js";
import { mailFor, makeAskList, makeOutbox } from "./mail.js";
import { makeOriginCheck, originValueCarried } from "./origin.js";
import { makePhotoClearer } from "./photo-clear.js";
import { makePhotoMover } from "./photo-move.js";
import { PHOTO_NAME_BYTES, PhotoStoreError, describe, makePhotoCleaner, newPhotoName } from "./photos.js";
import {
  ADULT_AGE, MAX_PACE_PCT, PROTEIN_GOAL_MAX, PROTEIN_GOAL_MIN, SHIRT_SIZES, ageOn, dayAfter, dayNumber, fewestDaysToReach, paceToReach,
  planForDay, proteinGoal, roadToGoal, validProteinGoal, shirtProjection, waistProjection, weightOn, weightReport,
} from "./plan.js";

import { bareAddress, clientAddress, createThrottle } from "./throttle.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
// The free AI program's admin screen (issue #65), sent to admins only (GET /admin.js).
const adminScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "admin", "admin.js");

/**
 * Whether public/ is served from disk on every request (see `frontEndFromDisk` in createApp). Only
 * under `npm run dev` (npm sets npm_lifecycle_event) and never on a real site, whatever else is set.
 */
export const frontEndFromDiskOn = (env, realSite) => env.npm_lifecycle_event === "dev" && !realSite;

/**
 * Whether sign-up is open to anyone, with no invite code (issue #65; `openSignup` in createApp).
 * Only `OPEN_SIGNUP` set to exactly "1" opens it: unset, empty, "true", " 1" or anything else keeps
 * sign-up to the invite code (and closed with none). A setting of its own, because an empty
 * FAMILY_CODE has always meant that nobody can sign up.
 */
export const openSignupOn = (env) => env.OPEN_SIGNUP === "1";

/** The files whose address carries a version: a tag of the bytes, the same scheme as a meal photo's. */
const VERSIONED = ["app.js", "style.css", "vendor/barcode-detector.js", "vendor/zxing_reader.wasm"];

/**
 * Read once at start (no build step): the tag of each versioned file, and the page with those
 * tags written in. Only server-made tags go into the page (base64url), nothing from a request.
 * The bytes are kept in memory (about 1.1 MB for the four) and are what gets sent, so an answer
 * marked immutable always carries the bytes its tag names, whatever the disk holds later (a
 * deploy that lands new files under a running old process, a rollback, a hand edit).
 */
function frontEnd(dir = publicDir) {
  const files = new Map(VERSIONED.map((name) => [name, fs.readFileSync(path.join(dir, name))]));
  const tags = new Map(VERSIONED.map((name) => [name, photoTag(files.get(name))]));
  const version = photoTag(Buffer.from(VERSIONED.map((name) => tags.get(name)).join(",")));
  const page = fs
    .readFileSync(path.join(dir, "index.html"), "utf8")
    .replace('src="app.js"', `src="app.js?v=${tags.get("app.js")}"`)
    .replace('href="style.css"', `href="style.css?v=${tags.get("style.css")}"`)
    .replace("__FRONT_END_VERSION__", version)
    .replace("__VENDOR_BARCODE_V__", tags.get("vendor/barcode-detector.js"))
    .replace("__VENDOR_WASM_V__", tags.get("vendor/zxing_reader.wasm"));
  return { page, tags, files, version };
}

// Every response starts with a Content-Security-Policy that allows nothing, so a thumbnail,
// an API reply or a static file can never run as a page. Only the page route loosens it.
const DENY_ALL_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * The page's policy: the strictest the front end works under. 'wasm-unsafe-eval' is for the
 * vendored barcode reader's WebAssembly. data: is the photo previews (canvas.toDataURL), and
 * blob: is how a photo is decoded when createImageBitmap cannot. Google is in form-action
 * because the "Link a Google account" form is answered with a redirect to Google, and
 * browsers hold that redirect to form-action too. There is no 'unsafe-inline': the page has
 * no inline script, and public/app.js sets styles through el.style, which CSP allows.
 * static.cloudflareinsights.com is Cloudflare's Web Analytics script, which Cloudflare adds to
 * the page on its way to the browser; nothing here loads it. It is the host alone, because
 * the script's address is /beacon.min.js/v<version>, which a source ending in /beacon.min.js
 * does not match. Its reports go to /cdn-cgi/rum on this site, which connect-src 'self' covers.
 */
function pageCsp(googleOn) {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    googleOn ? `form-action 'self' ${GOOGLE_ORIGIN}` : "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Security headers on every response, errors and static files included. */
function securityHeaders(secureCookies) {
  return (req, res, next) => {
    res.set({
      "Content-Security-Policy": DENY_ALL_CSP,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY", // frame-ancestors, for browsers too old to read it
      "Referrer-Policy": "same-origin",
      "Permissions-Policy": "camera=(self), microphone=(), geolocation=()", // the barcode scanner
    });
    // Only the real site, which is https only. Not includeSubDomains: it binds this host alone.
    if (secureCookies) res.set("Strict-Transport-Security", "max-age=31536000");
    next();
  };
}

// A day is the phone's local date, YYYY-MM-DD. Until 2026-12-01 (issue #79) any eight digits
// were taken, so a database can hold a row on a day such as 9999-99-99; DELETE of a weigh-in
// still takes that shape (LooseDay), so such a row can be removed. The server never knows
// the phone's day, so nothing is checked against today.
const LooseDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A day that is on the calendar (no 2026-02-30), in a year from `from` to 2100. */
const calendarDay = (from) =>
  LooseDay.refine((v) => {
    const [y, m, d] = v.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return y >= from && y <= 2100 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, `That is not a real date from ${from} to 2100.`);
const Day = calendarDay(2000);
// Which ad link a new account came from (issue #58): up to three parts, source|campaign|content,
// each of letters, digits, "_", "-" or "."; at most 100 characters in all. Read by hand from the
// body, never through zod, so a bad one is dropped and the sign-up goes on. Lower-cased, so
// "Example" and "example" are one tag.
// Checked before lower-casing, so only ASCII is ever accepted (U+212A, the Kelvin sign, lower-cases
// to "k"). Each part starts with a letter or digit, so no part reads as an option ("-x") or a
// spreadsheet formula or hidden file name. The page's adTagFrom follows the same rules.
const TAG_PART = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export function signupTag(value) {
  if (typeof value !== "string" || value.length > 100) return null;
  const tag = value.replace(/\|+$/, "");
  const parts = tag.split("|");
  if (!tag || parts.length > 3 || !parts.every((p) => p === "" || TAG_PART.test(p))) return null;
  return tag.toLowerCase();
}
// An email address as the app takes one (issue #5): ASCII only, no space, and nothing that could
// add a recipient or a display name when it is handed to Resend (no comma, semicolon, angle
// bracket, quote or parenthesis); a local part of RFC 5322's plain characters, at most 64 long; a
// domain of letters, digits and hyphens in dotted labels, ending in a label of 2 or more letters;
// at most 254 characters in all (RFC 5321's limit on a path). Lower-cased whole, so one address is
// one address whatever its capitals (no mail service in common use treats the local part's case
// as meaningful, though RFC 5321 allows it). Anything else is null.
const EMAIL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
export function emailAddress(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length > 254 || v.indexOf("@") > 64 || !EMAIL.test(v)) return null;
  return v.toLowerCase();
}
// A birth date is the one day that can fall before 2000; the plan refuses an age of 120 or more.
const BirthDate = calendarDay(1900);
// Sign-up has refused longer names and passwords from the start, so no account has one.
const NAME_MAX = 30;
const PASSWORD_MAX = 200;
// Only a string here: accountName cleans it, refuses one that shows nothing, and holds it to NAME_MAX.
const Name = z.string();
const Credentials = z.object({
  name: Name,
  password: z.string().min(8).max(PASSWORD_MAX),
});
const Item = z.object({
  name: z.string().trim().min(1).max(120),
  portion: z.string().trim().max(120).default(""),
  // What the food weighed, when that is known. A meal logged again is scaled by it.
  grams: z.number().gt(0).max(20000).nullable().default(null),
  calories: z.number().min(0).max(20000),
  protein_g: z.number().min(0).max(2000),
  carbs_g: z.number().min(0).max(2000),
  fat_g: z.number().min(0).max(2000),
});

// The bytes each accepted photo type starts with, by the type its data URL names. A photo is
// judged by its bytes, not its label: a thumbnail is served back as image/jpeg, so it must be
// one, and junk sent to the AI is refused before it spends one of the day's calls.
const IMAGE_SIGNATURES = new Map([
  ["jpeg", [[0, "ffd8ff"]]],
  ["png", [[0, "89504e470d0a1a0a"]]],
  ["webp", [[0, "52494646"], [8, "57454250"]]], // "RIFF", then "WEBP"
]);
function bytesMatchType(dataUrl) {
  const signature = IMAGE_SIGNATURES.get(dataUrl.slice("data:image/".length, dataUrl.indexOf(";")));
  const start = dataUrl.indexOf(",") + 1;
  // The first 16 base64 characters are the first 12 bytes, enough for every signature.
  const head = Buffer.from(dataUrl.slice(start, start + 16), "base64");
  return Boolean(signature) && signature.every(([at, hex]) => head.subarray(at, at + hex.length / 2).toString("hex") === hex);
}

// The part of the day an entry belongs to. Chosen on the phone from its clock; the server never
// works it out, and never sends it to the AI.
const SLOTS = ["breakfast", "lunch", "dinner", "snack"];
const Meal = z.object({
  day: Day,
  title: z.string().trim().min(1).max(120),
  note: z.string().trim().max(2000).default(""),
  source: z.enum(["photo", "manual"]),
  // On a new entry, absent means none; on an edit, absent leaves the stored slot alone.
  slot: z.enum(SLOTS).optional(),
  items: z.array(Item).min(1).max(30),
  // undefined = leave the stored thumbnail alone (on edit); null = none.
  thumb: z
    .string()
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
    .max(300_000)
    .refine(bytesMatchType, "That is not a JPEG photo.")
    .nullable()
    .optional(),
  // On a new meal only: one of the person's own meals to copy the photo from, when the
  // meal is that one logged again. A thumb sent with it wins.
  thumb_from: z.number().int().positive().optional(),
  // On a new meal only: the model comparison this meal came out of, and the model whose
  // estimate the person started from. Only an admin's estimates have one.
  comparison_id: z.number().int().positive().optional(),
  picked_model: z.string().max(100).optional(),
  // On a new meal only: the saved food lookup ("Use up what's left", issue #251) it was made from,
  // which is then marked as logged. Another person's id matches nothing.
  lookup_id: z.number().int().positive().optional(),
});
const ImageDataUrl = z
  .string()
  .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, "That is not a photo.")
  .refine(bytesMatchType, "That is not a photo.");
// What a person sends to the AI: a photo, a free-text description, or both.
const WEIGHT_MSG = "The weight of the food must be more than 0 and at most 20,000 grams.";
const EstimateRequest = z
  .object({
    image: ImageDataUrl.nullish(),
    note: z.string().trim().max(2000).default(""),
    // Optional: what the person weighed the food at, in grams (the browser converts), the same
    // range as a food's grams. Anything else is refused here, before the call counts toward the cap.
    weight_g: z.number({ error: WEIGHT_MSG }).gt(0, WEIGHT_MSG).max(20000, WEIGHT_MSG)
      .refine((v) => Math.round(v * 100) > 0, WEIGHT_MSG)
      .nullish(),
  })
  .refine((v) => v.image || v.note, { message: "Add a photo or describe the meal." });

// Stored as the 14-digit GTIN, so a UPC-A and its EAN-13 form are the same product.
const Barcode = z
  .string()
  .refine((v) => normalizeBarcode(v) !== null, "That barcode number is not right. Check the digits.")
  .transform(normalizeBarcode);
const LabelRequest = z.object({
  barcode: Barcode.optional(),
  label: z.string({ error: "Add a photo of the nutrition label." }).pipe(ImageDataUrl),
  front: ImageDataUrl.nullish(),
});
// A person's own numbers for a product, per 100 g (or 100 ml).
const ProductEdit = z.object({
  name: z.string().trim().min(1, "Name the product.").max(120),
  brand: z.string().trim().max(120).default(""),
  kcal_100g: z.number().min(0).max(900),
  protein_100g: z.number().min(0).max(100),
  carbs_100g: z.number().min(0).max(100),
  fat_100g: z.number().min(0).max(100),
  serving_g: z.number().gt(0).max(5000).nullable().default(null),
  serving_text: z.string().trim().max(120).default(""),
  unit: z.enum(["g", "ml"]).default("g"),
  source: z.enum(["label", "edit"]),
});

// The calculated calorie plan. Pace is the percent of body weight to lose each week. With a
// goal_day, the pace sent is ignored and worked out from the goal weight and that day.
const Plan = z.object({
  sex: z.enum(["male", "female"]),
  birth_date: BirthDate,
  height_in: z.number().min(36).max(96),
  activity: z.number().min(1.2).max(1.9),
  pace_pct: z.number().min(0).max(MAX_PACE_PCT).default(0),
  goal_weight_lb: z.number().min(20).max(1500).nullable().default(null),
  goal_day: Day.nullable().default(null),
  start_day: Day,
});

const MAX_IMAGE_BASE64 = 5 * 1024 * 1024; // the API's per-image limit

// What one account may store (issue #32 finding 10), the same for everyone. Each is far
// above honest use: they are there so that one account cannot fill the disk the database
// shares with another app, or make a reply so big it stalls the server. They bound one
// account, not the whole database (issue #93).
// What startAiCall reads, in one pass: (today, window start, window start, user, first day).
// `pending` is a call still under way: no tokens, no stamp, started inside the window. One left
// by a crash is pending only until the window passes it.
export const AI_COUNTS_SQL = `SELECT COUNT(*) FILTER (WHERE utc_day = ? AND extra IS NULL AND unanswered IS NULL) AS used,
         COUNT(*) FILTER (WHERE unanswered >= ?) AS unanswered,
         COUNT(*) FILTER (WHERE input_tokens IS NULL AND unanswered IS NULL AND started >= ?) AS pending
    FROM ai_calls WHERE user_id = ? AND utc_day >= ?`;

// A feedback message needs at least one visible character (#196): one that is none of white space,
// a control, a format character (U+200B to U+200D, U+2060, U+FEFF, the bidi controls), any other
// default-ignorable one (U+034F, the Hangul fillers, variation selectors), a separator, or unassigned,
// private-use or a lone surrogate. The message is still stored as sent, apart from the trim.
const VISIBLE = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}\p{Cn}\p{Co}\p{Cs}]/u;
// Where the admin's feedback paging stopped: `YYYY-MM-DD HH:MM:SS,<id>`.
const FEEDBACK_CURSOR = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{1,15}$/;

// The bidi controls: each reorders the text around it, so a name holding one could make the rest of
// its row, or the next, read backwards (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069).
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
// A special date's name must show something: at least one letter, digit, punctuation mark or symbol
// that is not default-ignorable (tag characters, the Hangul fillers) and not the braille blank
// (U+2800). So a name of only combining marks, or of characters that draw nothing, is refused.
const SHOWS = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}]/u;
/**
 * A name as it is stored, for a special date (issue #109) and for an account (#277): one line of text. Bidi controls and lone
 * surrogates are taken out; controls (tab, line feed, NUL and the rest of Cc) and the line and
 * paragraph separators become spaces; runs of white space become one space; the ends are trimmed.
 * Nothing else is changed: a zero-width joiner stays, so an emoji made of several holds together.
 */
export function cleanName(text) {
  return text
    .replace(BIDI_CONTROLS, "")
    .replace(/\p{Cs}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
export const cleanDateName = cleanName;
/** True when the cleaned name draws something: the one rule for special dates and account names. */
export const nameShows = (name) => SHOWS.test(name);
const NO_NAME_SHOWN = "That name shows as blank. Use at least one letter, number, symbol or emoji.";
/**
 * An account's name as it is stored (#277): cleaned as a special date's name is, and refused with a
 * 400 when nothing of it draws. Checked before any password hash and counted against nothing. Sign-in
 * does not call this: an account made before the rule keeps its name and signs in with it as typed.
 */
export function accountName(text) {
  const name = cleanName(text);
  if (!nameShows(name)) throw new HttpError(400, NO_NAME_SHOWN);
  if (name.length > NAME_MAX) throw new HttpError(400, `A name can be at most ${NAME_MAX} characters.`);
  return name;
}
/** True when a name sent at an Apple sign-up counts as left empty (#336): missing, null, or only white space. */
export const nameLeftEmpty = (typed) => typed == null || (typeof typed === "string" && typed.trim() === "");
/**
 * The name the server makes for an Apple sign-up whose name was left empty (#336, Josh 2026-12-09:
 * "the server then makes a name (Apple's given name plus digits, or similar)"): "Member", a space and
 * random digits, such as "Member 4821". Never Apple's first name: the field starts filled with it, so
 * whoever leaves the name empty has cleared it, most likely because they did not want it used. The
 * digits are random, never the account's id (which would tell how many accounts there are).
 * `taken(name)` says whether a name has an account; it is asked in the same synchronous step as the
 * insert, so nothing can take the name in between in this process. Four digits first, then six, then
 * nine, twenty tries each. Passes every rule a typed name passes (accountName).
 */
export function madeUpName(taken, random = crypto.randomInt) {
  for (const digits of [4, 6, 9]) {
    for (let i = 0; i < 20; i++) {
      const name = accountName(`Member ${random(10 ** (digits - 1), 10 ** digits)}`);
      if (!taken(name)) return name;
    }
  }
  throw new HttpError(503, "A name could not be made just now. Type a name, or try again.");
}

export const LIMITS = {
  // The whole database (issue #93), in bytes in use (see dbsize.js): past the first an admin is
  // warned, and from the second nothing that adds data is taken. The plan's 10 GB is shared with
  // two other apps, and the daily backup copies the database on the server's one thread (#126).
  dbWarnBytes: 1_000_000_000,
  dbFullBytes: 2_000_000_000,
  // A measurement is trusted for dbCheckMs only while the database is more than dbNearBytes from
  // both sizes; nearer, every guarded write measures first. 200 MB is far more than a minute of
  // saves can add.
  dbCheckMs: 60_000,
  dbNearBytes: 200_000_000,
  mealsPerDay: 100, // meals with the same day, so the Today screen's reply stays small
  mealsPer24h: 300, // meals made in the last 24 hours, by when the row was made
  meals: 30_000,
  recentExamined: 10_000, // meals one search of the log-again list examines at most (a search past them says `more`)
  photoBytes: 250_000_000, // over this, the photos on the oldest meals go (see makePhotoRoom)
  weights: 10_000, // weigh-ins: 27 years of one a day
  products: 2_000, // the person's own numbers for barcodes
  sessions: 50, // signed-in browsers; the oldest is signed out by the 51st
  // Messages to the people who run the app (issue #101): characters in one (UTF-16 units, as every
  // text here), how many one person may send in 24 hours, and how many they may have stored in all.
  feedbackChars: 2000,
  feedbackPer24h: 5,
  feedback: 50,
  // Photo ZIPs a person may start in one UTC day (issue #287); the data export is not counted.
  photoDownloadsPerDay: 3,
  // Tries at a new account name one account may make in one UTC day (#336; the manager's figure, Josh
  // may overturn): free or taken, each counted, so an account cannot test which names have accounts
  // faster than sign-up lets one visitor. A name the rules refuse, or a wrong password, is not counted.
  renamesPerDay: 3,
  exportStallMs: 60_000, // a download whose client takes nothing for this long is cut off
  // Asking the outside food databases about a barcode (issue #35). Open Food Facts allows
  // 15 product reads a minute per IP address, and the server may be one address to it (not
  // verified), so the whole server is held to 12; USDA allows 1,000 an hour, which 12 a
  // minute cannot reach. Only a lookup really sent counts.
  outsidePerMinute: 3, // per account
  outsidePerDay: 60, // per account, over the last 24 hours
  outsideVisitorPerMinute: 4, // per visitor (the throttle's key), so several accounts on one network share it
  outsideAllPerMinute: 12, // everyone together
  outsideSweepAt: 1000, // past this many accounts or visitors counted, those with nothing in their window are forgotten
  outsideMissMs: 24 * 60 * 60_000, // how long "no database knows it" is remembered
  // A database's answer for a store's own barcode, held for the person's "Yes" (issue #99).
  pendingAnswerMs: 30 * 60_000, // how long one waits
  pendingAnswers: 2_000, // held at most, for everyone together; past it the oldest go
  aiUnanswered: 10, // calls the API never answered that one person may start within aiUnansweredMinutes
  aiUnansweredMinutes: 15,
  // The AI's guess at a serving size for a scanned product no database gives one for (issue
  // #213): not one of the daily estimates, so its own bound, per account.
  servingGuessesPerDay: 30, // asked, answered or not, in one UTC day
  servingGuesses: 2_000, // kept in all, those a real serving has since replaced not counted
  servingRefusalDays: 30, // how long "the AI would not, or could not sensibly, guess this" is remembered
  // Email (issue #5). Resend's free plan sends 100 a UTC day and 3,000 a month, and mail to its
  // test addresses counts too (its docs, read 2026-12-06).
  // Every limit that depends on the address asked about drops the email without saying so, as the
  // asker must not learn which addresses have accounts; only the asker's own asks are refused.
  // How the reset limits fit together, and why: "How much email goes out" in docs/accounts-and-sign-in.md.
  mailPerAddressPerHour: 3, // emails to one address in any hour (Josh, 2026-12-06), resets and the others each counted apart; silent
  mailResetsPerAddressPerDay: 5, // past this many in a UTC day, a reset email goes only while the account holds no working reset link; silent
  mailResetQuietMinutes: 10, // and before then, not while one sent this long ago or less is unused; silent
  mailsPerDay: 90, // every email sent in a UTC day, so 10 of Resend's 100 are left for a test sent by hand; silent
  mailResetReserve: 30, // other emails stop at 60 sent, and their asks are refused at 60 made, so 30 are always left for resets
  mailVisitorPerHour: 6, // asks for an email (forgot password, an address given, a link sent again) from one visitor in an hour
  mailNetworkPerHour: 60, // the same asks from one IPv6 /48 in an hour, however many /64s they come from
  // Confirming emails (issue #285) and reset links (issue #276) must not let a few accounts use up the
  // day's emails. Why each figure: "How much email goes out" in docs/accounts-and-sign-in.md.
  mailAccountPerDay: 2, // emails that confirm an address one account may ask for in 24 hours: the sign-up's (or the first address given) and one more, to send it again or to fix a typo
  mailVisitorConfirmPerDay: 8, // the same asks from one visitor in 24 hours, however many accounts: four accounts' two
  mailNetworkConfirmPerDay: 24, // the same asks from one IPv6 /48 in 24 hours, however many /64s they come from
  mailResetsUsedPerDay: 3, // reset links one account may use in 24 hours; past it no reset email goes to it (silent), whatever else it holds
  // Food lookups kept per person on "Use up what's left" (issue #251, Josh's decision), logged or
  // not, with no expiry: the newest are kept and a new one past this pushes out the oldest.
  lookups: 30,
  // Special dates on the Weight screen (issue #109): how many one person may hold, and the most
  // characters in a name (UTF-16 units, as every text here). A new one past the count is refused.
  specialDates: 50,
  specialDateChars: 60,
  // The free AI program (issue #65). Its own numbers (seats, uses, the budget) are in the database,
  // set on the admin screen (ai_program); these are fixed. A free call whose cost is not known is
  // held at the worst case its AI function gives (`worstUsd`, server/analyze.js); this is for one
  // that gives none, which only a stand-in in a test does.
  freeCallReserveCents: 15,
  lineShown: 100, // the accounts of the waiting line the admin screen lists by name; the rest are counted
  seatMailRetryMinutes: 360, // the email before a seat lapses, when it could not be sent, is tried again after this long
  // A held free call the admin may let go of began longer ago than this. A call is over well before:
  // the SDK sends a request at most 3 times, each cut off at 10 minutes (1.14.0's default timeout),
  // with at most 8 seconds between; and one still under way in this process is never let go.
  heldReleaseMinutes: 60,
  mailOutbox: 200, // emails waiting to be sent at most; past this one is dropped and logged (a seat's is tried again later)
};

// The consent to the collection of health data that both sign-up paths ask for with a box of its
// own (Josh, 2026-12-06, issues #70 and #260), separate from the terms, as Washington's RCW
// 19.373.030(1)(a) and .010(6) want: what is collected, why, who it is shared with and how to
// withdraw (.030(1)(c)). Every clause must stay true against the consumer health data policy
// (docs/legal). This is the one place the text and its version are: the page shows the text from
// /api/config, sends back the version it showed, and the server records that version with the
// time. The text is one literal, the address in it too (Josh, 2026-12-06, #260), so that nothing
// else can change words already agreed to. Change `version` whenever the text changes, and pin the
// new text in test/open-signup.test.js: every account whose recorded version differs is then asked
// again by the page (a typo fix can keep the version only by changing the pin too, on purpose). The
// consumer health data policy (issue #141) is not published yet, so the text cannot link to it; the
// link goes in when it is.
export const HEALTH_CONSENT = {
  version: "2026-12-06",
  text:
    "I agree that Snap and Log collects and keeps my health data: the meals and foods I log and their photos, " +
    "my weight and the special dates I add, my goals and the body details I give (such as height, sizes, sex, " +
    "birth date and activity), the packaged foods and food lookups I save, the feedback I send, and a record of " +
    "each AI request made for me. It is used to track my calories, weight and goals for me, to hold my AI use to " +
    "its limits and know what it costs, and to fix and improve the app. The numbers from a food label I save for " +
    "a barcode no food database knows can be shown to other people who scan that barcode, without my name. " +
    "When I ask the AI for something, what I photograph or type for it is sent to Anthropic, the company that " +
    "makes the AI, and so are the name, brand and calories of a packaged food I scan that has no serving size, " +
    "for the AI to guess one. I can withdraw this consent at any time by deleting my account in Settings, which " +
    "stops the collection and deletes my data from the app's database at once, or by emailing privacy@snapandlog.com.",
};

// The oldest version of the iPhone app (issue #281) this server still serves, compared with the
// version every request from the app sends in Snaplog-App-Version. An older app is answered 403
// with `app_too_old: true` on every request but the few that let it leave (#292, `mayLeave`), and shows "Update the app". Raise it in the same
// commit as the server change an older app cannot handle, so both go out in one deploy. It is not
// an app setting: a setting change restarts the app, and must not be followed by a deploy for 5
// minutes (docs/deploy.md). "0" refuses no version: no app has shipped yet (#31).
export const MIN_APP_VERSION = "0";

/**
 * A version of the app as three numbers, from one to three whole numbers joined by dots, as
 * Apple's CFBundleShortVersionString is ("1", "1.4", "1.4.2"), a missing part counting as 0.
 * Each part has at most 9 digits. Null for anything else, an empty or missing value included.
 */
function appVersion(text) {
  if (typeof text !== "string" || !/^\d{1,9}(\.\d{1,9}){0,2}$/.test(text)) return null;
  return [...text.split(".").map(Number), 0, 0].slice(0, 3);
}
/** True when version `a` comes before `b`, number by number: 2.9 before 2.10. */
function versionBefore(a, b) {
  const i = a.findIndex((n, k) => n !== b[k]);
  return i !== -1 && a[i] < b[i];
}

class HttpError extends Error {
  /** `more` is sent beside the error message in the reply. */
  constructor(status, message, more = {}) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new HttpError(400, issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message);
  }
  return result.data;
}

// When the share itself would not take a write (issue #93): unlike the guard's refusal, a change
// or a delete may fail too. SQLite's extended codes for a write that failed: IOERR_WRITE,
// IOERR_FSYNC, IOERR_DIR_FSYNC and IOERR_TRUNCATE.
const DISK_FULL =
  "The server's disk is full, so nothing can be saved, changed or deleted right now. " +
  "What is already saved is still there. Please try again later.";
const WRITE_FAILED =
  "The server could not write to its disk, so this was not saved. What is already saved is still there. Please try again later.";
const WRITE_FAILED_CODES = new Set([778, 1034, 1290, 1546]);

export function createApp({
  db, analyze, lookupFood, lookupBarcode, readLabel, guessServing = null, familyCode = "", dailyAiLimit = 20, secureCookies = false,
  // Open sign-up (issue #65; OPEN_SIGNUP=1 in index.js): anyone may make an account, with no invite
  // code, and familyCode is not asked for. Such an account needs a confirmed email address or a
  // linked Google account before it can use the AI. Off, sign-up needs familyCode, and with no
  // familyCode nobody can sign up.
  openSignup = false,
  // The model `analyze` asks, and the other models an admin's meal is estimated on beside
  // it: [{ model, analyze }]. With none, nobody gets a comparison.
  aiModel = "claude-opus-5-5", compareAnalyzers = [],
  // What an admin should be told about the database backups, or null while they are healthy.
  backupWarning = () => null,
  // What stores the record of each account deleted beside the backups (makeDeletionRecords in
  // backup.js, issue #258), or null. Kicked after each deletion; index.js schedules it.
  deletionRecords = null,
  // Only `npm run dev`: serve public/ from disk on every request, never kept (see the front-end handler).
  frontEndFromDisk = false,
  // Where public/ is; a test points it at a copy it can edit.
  publicRoot = publicDir,
  // Sign-in with Google: what talks to Google (see google.js), or null for no Google
  // sign-in at all. publicUrl is the site's own address, which Google sends people back to.
  google = null, publicUrl = "",
  // Sign in with Apple, for the iPhone app only (issue #51): what checks Apple's identity tokens
  // (see apple.js), or null for none, when its routes do not exist.
  apple = null,
  // Sign in with Google in the iPhone app (issue #351): what checks the ID tokens the app gets from
  // Google for its iOS client (makeGoogleApp in google.js), or null for none, when its routes do not
  // exist. Apart from `google`, the website's, which may be on or off beside it.
  googleApp = null,
  // The clock the sign-in throttle reads, so a test can move it.
  now = Date.now,
  // How many accounts may be made per UTC day: by everyone together, and by one visitor.
  signupsPerDay = 10, signupsPerVisitor = 3,
  // Any of LIMITS to change, so a test can use small ones.
  limits: limitsGiven = {},
  // The commit this copy was built from (7 hex digits, from server/version.js), or null.
  commit = null,
  // What sends email (mail.js: { send }), or null when email is not set up. The links in it are
  // built from publicUrl, so without that there is no email either.
  mail = null,
  // What asks DNS whether an address's domain takes mail (mail-domain.js, issue #288), or null to
  // ask nothing. index.js gives the real one whenever email is on; the tests give their own.
  checkMailDomain = null,
  // How often the email tick runs (see "The email tick" below). The tests make it long, never to
  // fire, and run a tick by hand with app.locals.mailFlush().
  mailTickMs = 20_000,
  // How often seats are lapsed and given from the waiting line (issue #65; "The free AI program"
  // below). The tests make it long and run it by hand with app.locals.seatTick().
  seatTickMs = 60_000,
  // The oldest app version served (MIN_APP_VERSION above); a test sets its own.
  minAppVersion = MIN_APP_VERSION,
  // Where new meal photos are kept (issue #138): the container that photos.js talks to, when
  // PHOTOS_CONTAINER_URL is set (index.js), or null to keep them in the database, as before.
  // `photoCleaner` is for tests: the settings of the clean-up of deleted photos (makePhotoCleaner).
  // `photoMover` too, for the move of the photos still in the database (makePhotoMover), and
  // `photoClearer` for the clearing of their database copies (makePhotoClearer).
  photoStore = null, photoCleaner: cleanerSettings = {}, photoMover: moverSettings = {}, photoClearer: clearerSettings = {},
  // Where the digits of a made-up name come from (madeUpName, #336): (min, max) => a whole number in
  // [min, max). A test gives its own, so that two sign-ups draw the same digits.
  randomInt = crypto.randomInt,
  // The origin check (#367; origin.js): the values of ORIGIN_SECRET, one or two. With none, every
  // request is let through; with any, a request without one of them in X-Origin-Auth gets a 403,
  // unless `originReport` (ORIGIN_CHECK=report), which refuses nothing and has /api/version say
  // which value each request carried.
  originSecrets = [],
  originReport = false,
}) {
  const oldestApp = appVersion(minAppVersion);
  if (!oldestApp) throw new Error(`minAppVersion is not a version: ${minAppVersion}`);
  const limits = { ...LIMITS, ...limitsGiven };
  const many = (n) => n.toLocaleString("en-US"); // 30000 as "30,000", in a limit's message
  // How big the whole database is (issue #93; see dbsize.js). From limits.dbFullBytes in use,
  // what would add data is refused with 507 Insufficient Storage (RFC 4918): the server cannot
  // store it. Not 503, which here means busy for a few seconds (the hash queue's Retry-After: 5)
  // or the AI stopped; this lasts until someone makes room. Reads, edits that add nothing,
  // deletes, sign-in, the export and deleting an account go on: the share itself still has room,
  // which the guard keeps there for them (in DELETE journal mode even a delete writes a journal).
  const storage = makeSizeGuard({
    db, warnBytes: limits.dbWarnBytes, fullBytes: limits.dbFullBytes, nearBytes: limits.dbNearBytes,
    everyMs: limits.dbCheckMs, now,
  });
  storage.size(); // once at start, so a database already past the warning size says so in the log
  const FULL =
    "Snap and Log has run out of storage space, so nothing new can be saved right now. " +
    "Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it.";
  /** Throws the 507 when the database is full. Call it in the same synchronous step as the write it guards. */
  function refuseWhenFull(message = FULL) {
    if (storage.full()) throw new HttpError(507, message);
  }
  // Deletes from Blob Storage the photos the database has let go of (issue #138; photos.js). Kicked
  // after every commit that may have let go of one, and scheduled by index.js. None without a store.
  const photoCleaner = photoStore ? makePhotoCleaner({ db, store: photoStore, now, ...cleanerSettings }) : null;
  const app = express();
  app.locals.photoCleaner = photoCleaner; // index.js schedules it; the tests run it by hand
  // Copies the photos still only in the database to Blob Storage, keeping the database copy
  // (slice 2 of #138; photo-move.js). Scheduled by index.js. None without a store.
  app.locals.photoMover = photoStore ? makePhotoMover({ db, store: photoStore, ...moverSettings }) : null;
  // Then takes each one's database copy out, once its blob is read back and found to be the same
  // photo (slice 3 of #138; photo-clear.js). Scheduled by index.js. None without a store.
  app.locals.photoClearer = photoStore ? makePhotoClearer({ db, store: photoStore, ...clearerSettings }) : null;
  // Made afresh at every start, and named by /api/version and by the origin check's refusal, so a
  // script can tell the process that answered after a settings change from the one before it.
  const processId = crypto.randomBytes(8).toString("hex");
  app.use(securityHeaders(secureCookies));
  // Before every other handler: a request that does not prove it came through this site's
  // Cloudflare zone is answered 403 here, no file sent, no session looked up, nothing counted, and
  // its body not read by the app (Node itself answers `Expect: 100-continue` before any handler;
  // the connection is closed after the 403). Mount nothing above it but headers set on every answer.
  app.use(makeOriginCheck(originSecrets, { report: originReport, processId }));
  app.disable("x-powered-by");
  if (secureCookies) app.set("trust proxy", 1);
  // A body is read only by a route that takes one, and no further than that route needs.
  // Someone who is not signed in can make the server read at most 16 kb: the sign-in and
  // sign-up routes take `smallBody` themselves, and the big readers run only after the
  // sign-in check (below). There is no reader for every request.
  const smallBody = express.json({ limit: "16kb" });
  // The routes that open an emailed link, or ask for one, take an address, a token or a new
  // password: a 200-character password written all in \uXXXX escapes is 1,200 bytes.
  const tinyBody = express.json({ limit: "2kb" });
  const photoRoutes = ["/api/analyze", "/api/foods/label"];
  const photoBody = express.json({ limit: "8mb" }); // one photo of up to 5 MiB of base64, or two
  const mealBody = express.json({ limit: "400kb" }); // a 300,000-character thumbnail and 30 foods
  // The page is never cached, and it asks for its script and stylesheet by a version that
  // changes whenever either file does. Without this, a CDN in front of the app (Cloudflare
  // tells browsers to keep .js and .css for hours) leaves phones running an old copy.
  const fixedFrontEnd = frontEnd(publicRoot);
  // Only for `npm run dev` (index.js): read from disk on every request, so a refresh shows an
  // edit, and answer everything no-cache. Off everywhere else, and index.js refuses it on a real site.
  const current = () => (frontEndFromDisk ? frontEnd(publicRoot) : fixedFrontEnd);
  const csp = pageCsp(Boolean(google));
  // Every API answer says which front end this server belongs to, so a tab left open across a
  // deploy can tell (api() in public/app.js) and offer a reload. Public: it is a hash of public files.
  app.use("/api", (req, res, next) => {
    // From disk the page is rebuilt on every request, so the header must be too, or an edit would show a false notice.
    res.set("X-Front-End-Version", current().version);
    // Nothing the API answers is kept by a browser (meals, weigh-ins, the person's details), so
    // the next person at a shared device finds none of it in the cache. A route that wants
    // otherwise sets its own header over this one (#235): a meal's photo (tagged, kept for a year;
    // untagged, `private, no-cache`, which a browser may store too), /api/version and the export
    // (both `no-store` as well).
    res.set("Cache-Control", "no-store");
    next();
  });
  // The iPhone app's version (issue #281). Every request from the app (one carrying the version
  // header or a bearer token; `fromApp` in auth.js) must say it, and one from an app older than
  // minAppVersion is refused here, before anything else: the sign-in check, the throttle, any body.
  // A version this server cannot read is a fault in the app, not an old app, so it is a 400 and
  // never says to update. A request from the page says no version and is never refused for one.
  // The one exception (#292): an app too old can still leave. Signing out, signing out everywhere
  // and deleting the account (with a password, or with Apple or Google for an account that has none)
  // must not be shut behind an update, or a person who will not update could not end their session or
  // take their data off. Matched on the method and the path as the router sees it, so a trailing
  // slash, a doubled slash or an escaped letter is refused as too old; the mount's own letters are
  // matched without regard to case (/API/logout reaches the same handler, which is harmless). Every
  // other check on these routes (sign-in, the password, Apple's or Google's proof, the body) still
  // runs after this.
  const LEAVING = ["/logout", "/logout/all", "/me/delete/apple/nonce", "/me/delete/apple", "/me/delete/google/nonce", "/me/delete/google"];
  const mayLeave = (req) => (req.method === "POST" && LEAVING.includes(req.path)) || (req.method === "DELETE" && req.path === "/me");
  app.use("/api", (req, res, next) => {
    if (!fromApp(req)) return next();
    const sent = appVersion(req.get(APP_VERSION_HEADER));
    if (!sent) {
      throw new HttpError(400, "A request from the app must say the app's version in Snaplog-App-Version, as one to three whole numbers such as 1.4.2.");
    }
    if (versionBefore(sent, oldestApp) && !mayLeave(req)) {
      throw new HttpError(403, "This version of the app is too old. Update Snap and Log to keep using it.", {
        app_too_old: true, min_app_version: minAppVersion,
      });
    }
    next();
  });
  // The four versioned files are sent from the bytes read at start, by this handler and not
  // express.static. At the address that names those bytes (`?v=<tag>`) they are kept for a year;
  // at any other (no version, or one that is not the file's: an old page after a deploy, a new
  // one reaching a rolled-back server) they are the same bytes, 200, `no-cache`, never a 404 and
  // never given a life. The ETag is the tag, strong, so a revalidation costs a 304. A Range
  // header is ignored: the answer is the whole file, 200, so no partial answer is marked immutable.
  // Another spelling of the address (an encoded letter, doubled slashes) is sent to the plain one,
  // as the licences page's is, so none falls through to express.static with its default headers.
  const mimeOf = (name) => (name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let p;
    try {
      // . and .. segments are resolved too (/./app.js, /vendor/%2e%2e/app.js). What is sent to is
      // always one of the four names (checked below), so the redirect can never point off this site.
      p = path.posix.normalize(decodeURIComponent(req.path).replace(/\/{2,}/g, "/"));
    } catch {
      return next();
    }
    const now = current();
    const name = p.slice(1);
    if (!now.files.has(name)) return next();
    if (req.path !== p) {
      const q = req.originalUrl.indexOf("?");
      return res.redirect(308, p + (q === -1 ? "" : req.originalUrl.slice(q)));
    }
    const tag = now.tags.get(name);
    const asked = typeof req.query.v === "string" ? req.query.v : null;
    const forAYear = asked === tag && !frontEndFromDisk;
    res.set({
      "Cache-Control": forAYear ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: `"${tag}"`,
      "Content-Type": mimeOf(name),
    });
    res.send(now.files.get(name));
  });
  app.get(["/", "/index.html"], (req, res) => {
    res.set("Cache-Control", "no-store").set("Content-Security-Policy", csp).type("html").send(current().page);
  });
  // The static pages: the acknowledgements, and the privacy policy, the consumer health data
  // privacy policy and the terms of use (#141, made from docs/legal/ by scripts/legal-pages.mjs).
  // They need their stylesheets and icon, which the deny-all policy would block, so they get those
  // two directives and nothing else (no script, no WebAssembly, no forms). Each has one address;
  // any other spelling of it (a trailing slash, an encoded letter, capitals, and for the legal
  // pages the file's own name) goes to that one, so there is one address to link to, and the
  // licences page's relative stylesheet loads. None of them falls through to express.static.
  const staticPageCsp = "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'";
  const STATIC_PAGES = [
    { path: "/licenses.html", file: "licenses.html", spellings: /^\/licenses\.html\/?$/i },
    { path: "/privacy", file: "privacy.html", spellings: /^\/privacy(\.html)?\/?$/i },
    { path: "/health-data", file: "health-data.html", spellings: /^\/health-data(\.html)?\/?$/i },
    { path: "/terms", file: "terms.html", spellings: /^\/terms(\.html)?\/?$/i },
  ];
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let p;
    try {
      p = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const page = STATIC_PAGES.find((s) => s.spellings.test(p));
    if (!page) return next();
    if (req.path !== page.path) return res.redirect(308, page.path);
    res.set("Content-Security-Policy", staticPageCsp).sendFile(page.file, { root: publicRoot });
  });
  app.use(express.static(publicRoot, { index: false }));
  // The admin screen of the free AI program (issue #65) is a module of its own, outside public/, so
  // the page everyone loads holds nothing of the program. It is sent to an
  // admin's session only, never kept by a browser; anyone else falls through to the same 404 as an
  // address the app does not have. The page loads it with import() (script-src 'self').
  const adminCode = () => fs.readFileSync(adminScript);
  const adminCodeAtStart = adminCode();
  app.get("/admin.js", (req, res, next) => {
    if (currentUser(db, req, secureCookies)?.role !== "admin") return next();
    res.set({ "Cache-Control": "no-store", "Content-Type": "text/javascript; charset=utf-8" });
    res.send(frontEndFromDisk ? adminCode() : adminCodeAtStart);
  });

  // Failed sign-ins and wrong invite codes, counted by who sent them and by the name tried
  // (see throttle.js).
  const throttle = createThrottle({ now });
  const saidVia = new Set();
  /** What this request's failures are counted against. Refuses an address that has failed too often. */
  function checkThrottle(req) {
    const { key, via } = clientAddress(req);
    // Said once per kind, so the log shows how visitors are really being told apart. Behind
    // the proxies that cannot be seen from outside, and a wrong guess about it fails silently.
    if (secureCookies && !saidVia.has(via)) {
      saidVia.add(via);
      const port = /:\d+$/.test(String(req.ip)) && bareAddress(req.ip) !== req.ip ? "with a port" : "with no port";
      console.log(`Sign-in throttle: a request counted as "${via}"; the forwarded address came ${port}.`);
    }
    if (throttle.addressBlocked(key)) throw new HttpError(429, "Too many tries. Wait 15 minutes.");
    return key;
  }

  // The routes that count failures against the visitor, or hash a password, take a JSON body
  // and nothing else, refused before anything is read, counted or hashed. A page on another
  // site can make a visitor's browser post here with no preflight only as text/plain, a form
  // or multipart; JSON needs a CORS preflight, and this server grants none. Without this, any
  // page a person had open could post empty sign-ins until their own address was shut out of
  // every way in, Google's included, for 15 minutes. The app's page always sends JSON.
  function jsonOnly(req, res, next) {
    if (!req.is("application/json")) throw new HttpError(415, "This has to be sent from the app's own page.");
    next();
  }

  // Sign-ins and sign-ups under way, by visitor (the key the throttle counts by). Each waits
  // in the one hash queue in auth.js, 9 places shared by everybody, and one that works does
  // not stay counted against the throttle. Without this, one visitor with the invite code or
  // a few accounts could keep every place taken while everyone else is told the server is
  // busy. A visitor may have two under way, each holding its place until it ends, the rehash
  // of an old password included. The second half of a Google sign-up hashes nothing.
  const UNDER_WAY_MAX = 2;
  const underWay = new Map(); // visitor key -> how many are under way
  /** Wraps a route that hashes a password. A third at once from one visitor is refused before anything is counted. */
  function twoAtATime(handler) {
    return async (req, res) => {
      const { key } = clientAddress(req);
      const held = underWay.get(key) ?? 0;
      if (held >= UNDER_WAY_MAX) {
        throw new HttpError(429, "Too many sign-ins or sign-ups at once from your network. Wait a moment and try again.");
      }
      underWay.set(key, held + 1);
      try {
        await handler(req, res);
      } finally {
        const left = underWay.get(key) - 1;
        if (left) underWay.set(key, left);
        else underWay.delete(key);
      }
    };
  }

  /**
   * True while the AI is refused to this account for want of a confirmed email address or a linked
   * Google account (issue #65, Josh: "Any AI use needs a verified email address or a Google sign-in").
   * Only an account made by open sign-up is held to it. One made with the invite code existed before
   * the site opened, and #65 starts each of those in a seat, which this rule is not for (the seats
   * are not built yet); an admin is outside the program altogether. `u` is a row of USER (auth.js).
   * A linked Apple account counts as a Google one does (decided 2026-12-08 on #51, Josh may overturn
   * it): either is an account at a big provider that the person had to sign in to.
   */
  const aiNeedsEmail = (u) =>
    Boolean(u.open_signup) && u.role !== "admin" && !u.email_verified_at && u.google_email == null && u.apple_email == null;

  /**
   * Whether the account has a way in besides its Google account, one that works on this server as it
   * is set up now: a password, or a linked Apple account while Apple sign-in is on (`apple`). An Apple
   * link with Apple sign-in off opens nothing (#337). Unlinking Google is allowed only when this holds,
   * and the page and the app are told the answer (`can_unlink_google`) so they offer only what works.
   */
  const hasWayInBesidesGoogle = (u) => Boolean(u.has_password) || (Boolean(apple) && u.apple_email != null);

  const publicUser = (u) => ({
    id: u.id,
    name: u.name,
    role: u.role ?? "user",
    calorie_goal: u.calorie_goal, // the fixed goal, used whenever there is no plan
    sex: u.sex ?? null,
    birth_date: u.birth_date ?? null,
    height_in: u.height_in ?? null,
    activity: u.activity ?? null,
    pace_pct: u.pace_pct ?? null,
    goal_weight_lb: u.goal_weight_lb ?? null,
    protein_goal_g: validProteinGoal(u.protein_goal_g), // the person own number only (null if not valid); the default is worked out
    goal_day: u.goal_day ?? null,
    plan_start_day: u.plan_start_day ?? null,
    waist_in: u.waist_in ?? null,
    waist_weight_lb: u.waist_weight_lb ?? null,
    shirt_size: u.shirt_size ?? null,
    shirt_weight_lb: u.shirt_weight_lb ?? null,
    // The ways into the account: a password, a linked Google account, a linked Apple account (#51).
    has_password: Boolean(u.has_password),
    google: u.google_email == null ? null : { email: u.google_email },
    apple: u.apple_email == null ? null : { email: u.apple_email },
    // Whether Google can be unlinked: only when another way in works now (hasWayInBesidesGoogle; #337).
    can_unlink_google: u.google_email != null && hasWayInBesidesGoogle(u),
    // The address the person gave, and whether its link has been opened (issue #5).
    email: u.email == null ? null : { address: u.email, confirmed: Boolean(u.email_verified_at) },
    // The newest of the person's consents to the collection of their health data (issue #260), and
    // whether the page must ask: none recorded (an account made before), or to another version.
    health_consent: u.health_consent_at == null ? null : { at: u.health_consent_at, version: u.health_consent_version },
    needs_consent: u.health_consent_version !== HEALTH_CONSENT.version,
    // The AI is refused until the account has a confirmed address or a linked Google account (#65).
    ai_needs_email: aiNeedsEmail(u),
    // The account's AI uses once the free AI program has started (#65; aiAllowance), else null.
    ai: aiAllowance(u),
  });

  /**
   * The two boxes both sign-up paths require, and "Before you go on" asks of an account that has
   * not agreed to the wording in force (POST /api/me/consent), checked here and not only by the
   * page: "I am 18 or older" (issue #114; no birth date is asked for it, and nothing is stored for
   * it) and the consent to the collection of health data (issue #260), which must name the version
   * of the text the page showed. Each box must be exactly `true`. On sign-up, asked before the
   * invite code and the hash, so a refusal costs neither. Returns the version agreed to.
   */
  function checkSignupBoxes(req) {
    if (req.body?.adult !== true) throw new HttpError(400, "Tick the box to say you are 18 or older. Snap and Log is for adults only.");
    if (req.body?.health_consent !== true) {
      throw new HttpError(400, "Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it.");
    }
    if (req.body?.consent_version !== HEALTH_CONSENT.version) {
      throw new HttpError(409, "The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box.");
    }
    return HEALTH_CONSENT.version;
  }

  /**
   * The invite code is what stands between the public and an account that spends the API key,
   * unless sign-up is open (openSignup), when it is not asked for at all.
   */
  function checkInviteCode(req, address) {
    if (openSignup) return;
    if (!familyCode) throw new HttpError(403, "Sign-up is closed: the server has no invite code set.");
    if (!safeEqual(req.body?.familyCode ?? "", familyCode)) {
      throttle.addressFailed(address);
      throw new HttpError(403, "That invite code is not right.");
    }
  }
  /** Refuses a name that has an account, and counts the refusal against the visitor (`address`) as a failed try. */
  function checkNameFree(name, address) {
    if (db.prepare("SELECT 1 FROM users WHERE name = ?").get(name)) {
      throttle.addressFailed(address);
      throw new HttpError(409, "That name is taken.");
    }
  }

  // Accounts made per UTC day (issue #32 finding 1). The invite code is the only gate on
  // sign-up and each account can spend AI calls, so the code's holders are slowed here.
  // Overall: counted in signup_days, which a deleted account does not take with it and a
  // restart does not forget (counting users let a deleted account free its place). Per visitor
  // (the throttle's key): counted in memory, so a restart forgets it; entries are kept only for
  // today, so the map cannot grow past a day's accounts. Checked after the invite code, so
  // someone without it learns nothing about these, and a refusal here is not a failed try.
  const madeByVisitor = new Map(); // visitor key -> { day, n }
  const signupDay = () => new Date(now()).toISOString().slice(0, 10);
  function checkSignupRoom(key) {
    // A full database takes no new accounts (issue #93). Asked after the invite code, and again
    // after the hash, with nothing awaited between that and the insert.
    refuseWhenFull("Snap and Log has run out of storage space, so it cannot take new accounts right now. Please try again later.");
    const day = signupDay();
    const made = db.prepare("SELECT COALESCE((SELECT n FROM signup_days WHERE day = ?), 0) AS n").get(day).n;
    if (made >= signupsPerDay) throw new HttpError(429, "Sign-ups are full for today. Try again tomorrow.");
    const mine = madeByVisitor.get(key);
    if (mine?.day === day && mine.n >= signupsPerVisitor) {
      throw new HttpError(429, "This network has made as many accounts as it can today. Try again tomorrow.");
    }
  }
  /**
   * Makes the users row, its first consent to the collection of health data, and counts it in
   * signup_days, in one transaction, with nothing awaited in between or since the checks. Both
   * sign-up paths make accounts only through this. `consentVersion` is what checkSignupBoxes
   * returned: the consent is recorded with the account's own creation time. An account made while
   * sign-up is open is marked so (open_signup), which holds it to the AI's email rule (aiNeedsEmail).
   * `more(id)` adds what else belongs in the same transaction. Returns the new id.
   */
  function makeAccount(name, passHash, tag, consentVersion, more = () => {}) {
    // The account's creation time and its day come from the same clock reading, in the database's own format.
    const time = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    return transaction(() => {
      const id = db
        .prepare("INSERT INTO users (name, pass_hash, created_at, signup_tag, open_signup) VALUES (?, ?, ?, ?, ?)")
        .run(name, passHash, time, tag, openSignup ? 1 : null).lastInsertRowid;
      db.prepare("INSERT INTO health_consents (user_id, version, agreed_at) VALUES (?, ?, ?)").run(id, consentVersion, time);
      db.prepare("INSERT INTO signup_days (day, n) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1").run(time.slice(0, 10));
      more(id);
      return id;
    });
  }
  /** Counts one account made by this visitor, and forgets every visitor's earlier days. */
  function countSignup(key) {
    const day = signupDay();
    for (const [k, v] of madeByVisitor) if (v.day !== day) madeByVisitor.delete(k);
    madeByVisitor.set(key, { day, n: (madeByVisitor.get(key)?.n ?? 0) + 1 });
  }

  // ---------- email: an address on a password account, and resetting a password (issue #5) ----------
  //
  // A password account may give one email address (optional). A link mailed to it confirms it,
  // and only a confirmed address can be sent a link that resets the password. A confirmed address
  // is on one account only. The links carry a one-use token in the address's fragment (#verify=
  // or #reset=), which no browser sends to any server, in a Referer or otherwise; the page reads
  // it, takes it off the address bar, and posts it.
  //
  // The email tick. A request that asks for an email does nothing that depends on the address it
  // names: it counts the asker's own asks and puts the ask on a list in memory. Every mailTickMs
  // (20 s), the tick takes the whole list and, in one write transaction, looks each ask up (is the
  // address on an account? confirmed on another?), makes its link and counts it; then the emails
  // go out over the network, one at a time. The tick writes every time, whether anything was asked
  // or not (mail_days.ticks; an UPSERT that changes nothing writes nothing, measured), so it costs
  // about the same whatever was asked, and neither a request's own time nor the next request's
  // shows which addresses have accounts. Before this, the lookup and three commits ran just after
  // the answer, and the next request waited about 15 ms longer after a confirmed address than after
  // an unknown one (the review of PR #263).
  const mailOn = Boolean(mail && publicUrl);
  const outbox = makeOutbox({ max: limits.mailOutbox }); // the sends, one at a time, after each tick
  const MAIL_OFF = "Email is not set up on this server yet, so no email can be sent.";
  const VERIFY_SECONDS = 24 * 60 * 60; // Josh, 2026-12-06
  const RESET_SECONDS = 60 * 60; // Josh, 2026-12-06: and usable once
  const HOUR_MS = 60 * 60_000;
  const DAY_MS = 24 * HOUR_MS;
  const nowSeconds = () => Math.floor(now() / 1000);
  const recent = (list, t, span) => (list ?? []).filter((at) => t - at < span);
  const mailDay = () => new Date(now()).toISOString().slice(0, 10);

  /** A new one-use token for a link: what goes in the email. Only two SHA-256 hashes of it are kept. */
  function newMailToken(userId, kind, address) {
    const selector = crypto.randomBytes(16).toString("base64url");
    const secret = crypto.randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO mail_tokens (id, secret, user_id, kind, email, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      sha(selector), sha(secret), userId, kind, address, nowSeconds() + (kind === "reset" ? RESET_SECONDS : VERIFY_SECONDS),
    );
    return `${selector}.${secret}`;
  }
  /**
   * The live row a link's token names, or null: found by the hash of its first part, and the hash
   * of its second compared with the stored one in constant time. Expired is the same as unknown.
   */
  function findMailToken(kind, token) {
    const m = typeof token === "string" ? /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token) : null;
    if (!m) return null;
    const row = db.prepare("SELECT * FROM mail_tokens WHERE id = ? AND kind = ? AND expires_at > ?").get(sha(m[1]), kind, nowSeconds());
    if (!row) return null;
    return crypto.timingSafeEqual(Buffer.from(sha(m[2]), "hex"), Buffer.from(row.secret, "hex")) ? row : null;
  }

  // How much email is asked for and sent. In memory, so a restart forgets them (as it forgets the
  // sign-in throttle): asks from each visitor and from each IPv6 /48 (the last hour), asks from
  // each account for an email that confirms an address (the last 24 hours), all such asks today,
  // and, for each address, the reset emails and the other emails sent to it (the last hour) and
  // its reset emails today. In the database, so a restart forgets nothing: the emails sent each
  // UTC day (mail_days), the day Resend counts by.
  const mailAsksByVisitor = new Map(); // visitor key, or IPv6 /48 -> [times]
  const mailAsksByAccount = new Map(); // user id -> [times] (the last 24 hours)
  const confirmAsksByVisitor = new Map(); // visitor key, or IPv6 /48 -> [times] of asks for a confirming email (the last 24 hours)
  const resetsUsedByAccount = new Map(); // user id -> [times] a reset link of the account was used (the last 24 hours)
  let confirmAsks = { day: "", n: 0 };
  const confirmAsksToday = () => (confirmAsks.day === mailDay() ? confirmAsks.n : 0);
  /**
   * "in about 5 hours": how long until the count of `times` (all within the last 24 hours) falls
   * below `most`, for a message. Rounded up, so the person is let in at the time they are told.
   */
  const comeBack = (times, t, most) => {
    const free = [...times].sort((a, b) => a - b)[times.length - most] + DAY_MS;
    const minutes = Math.max(1, Math.ceil((free - t) / 60_000));
    if (minutes < 60) return `in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
    const hours = Math.ceil(minutes / 60);
    return `in about ${hours} ${hours === 1 ? "hour" : "hours"}`;
  };
  const resetsToAddress = new Map(); // address -> [times] (the last hour)
  const othersToAddress = new Map(); // address -> [times] (the last hour)
  const resetsToday = new Map(); // address -> { day, n }
  const asked = makeAskList({ max: 200 }); // { kind: "reset", address } or { kind: "confirm", userId, address }

  /**
   * Why an ask for an email is refused, or null. It reads only the asker's own asks (by visitor,
   * by IPv6 /48 and by account) and, for an email that confirms an address, how many such asks the
   * day has had, which counts asks, not emails sent, so it does not depend on which addresses have
   * accounts. A reset is never refused for the day: past the day's emails it is dropped silently
   * in the tick.
   */
  function mailAskRefusal(req, kind, userId = null) {
    if (!mailOn) return new HttpError(503, MAIL_OFF);
    const t = now();
    const { key, wide } = clientAddress(req);
    if (
      recent(mailAsksByVisitor.get(key), t, HOUR_MS).length >= limits.mailVisitorPerHour ||
      (wide && recent(mailAsksByVisitor.get(wide), t, HOUR_MS).length >= limits.mailNetworkPerHour)
    ) {
      return new HttpError(429, "A lot of emails have been asked for from your network in the last hour. Try again in an hour.");
    }
    if (kind === "reset") return null;
    // Only the asker's own asks are counted, so no refusal tells anything about an address. The
    // network's caps come first and give no time: other people share that count, so a time would
    // date their asks, and "24 hours" is a time the asker is surely let in by, whatever else refuses.
    for (const [k, most] of [[key, limits.mailVisitorConfirmPerDay], [wide, limits.mailNetworkConfirmPerDay]]) {
      if (k && recent(confirmAsksByVisitor.get(k), t, DAY_MS).length >= most) {
        return new HttpError(429, "A lot of confirming emails have been asked for from your network in the last 24 hours. Try again in 24 hours.");
      }
    }
    const own = userId === null ? [] : recent(mailAsksByAccount.get(userId), t, DAY_MS);
    if (own.length >= limits.mailAccountPerDay) {
      return new HttpError(429, `This account has asked for ${many(limits.mailAccountPerDay)} emails in the last 24 hours, the most it can. Try again ${comeBack(own, t, limits.mailAccountPerDay)}.`);
    }
    if (confirmAsksToday() >= limits.mailsPerDay - limits.mailResetReserve) {
      return new HttpError(503, "Snap and Log cannot send any more of these emails today. Try again tomorrow.");
    }
    return null;
  }
  function checkMailAsk(req, kind, userId = null) {
    const refusal = mailAskRefusal(req, kind, userId);
    if (refusal) throw refusal;
  }
  /**
   * Refuses, with a 400, an address whose domain takes no mail (issue #288), so the email is never
   * asked for and cannot bounce. A lookup that fails or times out lets the address through: a DNS
   * fault must not stop sign-up, and one bad address is one bounce. Only the domain is asked about.
   * It awaits the network, so a count checked before it is checked again after it.
   */
  async function refuseDomainWithoutMail(address, then) {
    if (!checkMailDomain) return;
    const domain = address.slice(address.lastIndexOf("@") + 1);
    let takes = null;
    try {
      ({ mail: takes } = await checkMailDomain(domain));
    } catch {
      // Not known (mail-domain.js never throws, but a stand-in may): let it through.
    }
    if (takes === false) throw new HttpError(400, `Email cannot be delivered to ${domain}, so the link would never arrive. ${then}`);
  }
  /** Counts an ask that is going ahead, and puts it on the list for the next tick. */
  function askMail(req, job) {
    const t = now();
    const { key, wide } = clientAddress(req);
    for (const k of wide ? [key, wide] : [key]) mailAsksByVisitor.set(k, [...recent(mailAsksByVisitor.get(k), t, HOUR_MS), t]);
    if (job.kind === "confirm") {
      mailAsksByAccount.set(job.userId, [...recent(mailAsksByAccount.get(job.userId), t, DAY_MS), t]);
      for (const k of wide ? [key, wide] : [key]) confirmAsksByVisitor.set(k, [...recent(confirmAsksByVisitor.get(k), t, DAY_MS), t]);
      confirmAsks = { day: mailDay(), n: confirmAsksToday() + 1 };
    }
    asked.add(job);
  }

  /**
   * Sends one email. A failure is logged, with the kind and the account's id, never the address or
   * link. `settled(sent)`, when given, is called after: true once it was sent.
   */
  async function deliver({ address, kind, content, userId, settled }) {
    let sent = false;
    try {
      await mail.send({ to: address, ...content, idempotencyKey: `${kind}/${crypto.randomUUID()}` });
      console.log(`Mail: the ${kind} email for account ${userId} was sent.`);
      sent = true;
    } catch (err) {
      console.error(`Mail: the ${kind} email for account ${userId} was not sent: ${err.message}`);
    }
    settled?.(sent);
  }

  /**
   * One tick: everything asked since the last, in one write transaction (BEGIN, statements and
   * COMMIT in one synchronous call), then the sends. The limits that depend on the address are
   * applied here and drop an email without telling anyone but the log, which names no address and
   * has one line a tick at most, with counts: a flood of asks cannot fill the log. The in-memory
   * counts change only once the transaction has committed; if it fails, the asks go back on the
   * list for the next tick, once: an ask in a second failed tick is dropped.
   */
  function mailTick() {
    const { jobs, dropped } = asked.take();
    const t = now();
    const day = mailDay();
    // The in-memory counts forget what is past their window, whether or not this tick succeeds.
    for (const [map, span] of [[resetsToAddress, HOUR_MS], [othersToAddress, HOUR_MS], [mailAsksByVisitor, HOUR_MS], [mailAsksByAccount, DAY_MS], [confirmAsksByVisitor, DAY_MS], [resetsUsedByAccount, DAY_MS]]) {
      for (const [k, list] of map) if (!recent(list, t, span).length) map.delete(k);
    }
    for (const [k, held] of resetsToday) if (held.day !== day) resetsToday.delete(k);
    const sends = [];
    const taken = []; // { reset, address } placed in this tick, applied to the in-memory counts after
    const skipped = { quiet: 0, address: 0, day: 0 };
    try {
      transaction(() => {
        db.prepare("DELETE FROM mail_tokens WHERE expires_at <= ?").run(nowSeconds());
        if (!mailOn) return; // nothing can be asked, so nothing to hide
        db.prepare("DELETE FROM mail_days WHERE day < ?").run(day);
        const before = db.prepare("SELECT reset, verify FROM mail_days WHERE day = ?").get(day) ?? { reset: 0, verify: 0 };
        const sent = { reset: before.reset, verify: before.verify };
        const inHour = (map, address, reset) =>
          recent(map.get(address), t, HOUR_MS).length + taken.filter((x) => x.address === address && x.reset === reset).length;
        /**
         * Why no email of this kind may go to `address` now ("quiet", "address" or "day"), or null
         * and its place is taken. Resets and the other emails are counted apart, so that notes
         * typed in by other accounts cannot hold back a reset, nor resets a confirming email.
         *
         * A reset: at most mailPerAddressPerHour an hour, and the day's emails must have room.
         * While the account holds a reset link that works (unused, and under an hour old), another
         * goes only among the address's first mailResetsPerAddressPerDay of the UTC day, and not
         * within mailResetQuietMinutes of the newest. With no working link, one goes whatever the
         * day's count. So whoever asks either holds a link that works or is sent one (unless they
         * used three in the hour), and past the first five an address gets about one an hour.
         */
        const place = (kind, address, userId) => {
          const reset = kind === "reset";
          if (reset) {
            if (inHour(resetsToAddress, address, true) >= limits.mailPerAddressPerHour) return "address";
            // An account that keeps using its own links gets no more today (issue #276), however
            // few it holds: counted as "the address's limits" in the log. Links asked for by
            // someone else and never used do not count, so a victim is still served.
            if (recent(resetsUsedByAccount.get(userId), t, DAY_MS).length >= limits.mailResetsUsedPerDay) return "address";
            // A link is in mail_tokens until it is used (all of an account's go then) or runs out.
            const newest = db.prepare("SELECT MAX(expires_at) AS at FROM mail_tokens WHERE user_id = ? AND kind = 'reset' AND expires_at > ?").get(userId, nowSeconds()).at;
            if (newest !== null) {
              const held = resetsToday.get(address);
              const today = (held?.day === day ? held.n : 0) + taken.filter((x) => x.address === address && x.reset).length;
              if (today >= limits.mailResetsPerAddressPerDay) return "address";
              if (newest > nowSeconds() + RESET_SECONDS - limits.mailResetQuietMinutes * 60) return "quiet";
            }
            if (sent.reset + sent.verify >= limits.mailsPerDay) return "day";
          } else {
            if (inHour(othersToAddress, address, false) >= limits.mailPerAddressPerHour) return "address";
            // Other emails stop at their own 60, a count that does not depend on which addresses
            // have accounts (every ask that reaches here sends one, a note or a link), and at the
            // day's last email. Before, they stopped at 60 emails of either kind, so whether one
            // came told whether a reset had just gone (the review of PR #263, B4).
            if (sent.verify >= limits.mailsPerDay - limits.mailResetReserve || sent.reset + sent.verify >= limits.mailsPerDay) return "day";
          }
          sent[reset ? "reset" : "verify"] += 1;
          taken.push({ reset, address });
          return null;
        };
        for (const job of jobs) {
          const send = job.kind === "reset" ? resetMail(job.address, place, skipped) : confirmMail(job.userId, job.address, place, skipped);
          if (send) sends.push(send);
        }
        for (const send of seatWarnings(place, t)) sends.push(send);
        // The write every tick makes, whatever was asked: ticks changes, so the row is written.
        db.prepare(
          "INSERT INTO mail_days (day, reset, verify, ticks) VALUES (?, ?, ?, 1) ON CONFLICT (day) DO UPDATE SET reset = reset + excluded.reset, verify = verify + excluded.verify, ticks = ticks + 1",
        ).run(day, sent.reset - before.reset, sent.verify - before.verify);
      });
    } catch (err) {
      for (const send of sends) if (send.kind === "seat") seatMailOut.delete(send.userId); // not sent: due again at the next tick
      const back = asked.putBack(jobs.filter((job) => !job.failed).map((job) => ({ ...job, failed: true })));
      console.error(`Mail: the email tick failed (${err.message}); ${back} of its ${jobs.length} asks wait for the next.`);
      return;
    }
    for (const { reset, address } of taken) {
      const map = reset ? resetsToAddress : othersToAddress;
      map.set(address, [...recent(map.get(address), t, HOUR_MS), t]);
      if (reset) {
        const held = resetsToday.get(address);
        resetsToday.set(address, { day, n: (held?.day === day ? held.n : 0) + 1 });
      }
    }
    for (const send of sends) if (!outbox.add(() => deliver(send))) send.settled?.(false); // dropped: not sent
    if (dropped || skipped.quiet || skipped.address || skipped.day) {
      console.log(
        `Mail: this tick, ${dropped} asks were dropped (more than 200 waited), and no email went for ${skipped.quiet} ` +
          `(a reset link from the last ${limits.mailResetQuietMinutes} minutes unused), ${skipped.address} (the address's limits) ` +
          `and ${skipped.day} (the day's emails).`,
      );
    }
  }
  const ticker = setInterval(mailTick, mailTickMs);
  ticker.unref(); // never what keeps the process, or a test, running
  app.locals.stopMail = () => clearInterval(ticker);
  // For the tests: run a tick now, and wait for its sends.
  app.locals.mailFlush = async () => {
    mailTick();
    await outbox.idle();
  };

  /** In the tick: a reset link, if the address is confirmed on an account that has a password. Else null. */
  function resetMail(address, place, skipped) {
    // An account with no password (Google only) is never sent one: a reset would give it a
    // password it never had. No such account can hold an address today.
    // An admin account is sent none either: its password is reset from the host (docs/accounts-and-sign-in.md),
    // and the ask is dropped here as an unknown address's is.
    const user = db
      .prepare("SELECT id, name FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND pass_hash != '' AND role != 'admin'")
      .get(address);
    if (!user) return null;
    const refused = place("reset", address, user.id);
    if (refused) {
      skipped[refused] += 1;
      return null;
    }
    const token = newMailToken(user.id, "reset", address);
    return { address, kind: "reset", userId: user.id, content: mailFor("reset", { link: `${publicUrl}/#reset=${token}`, name: user.name }) };
  }
  /**
   * In the tick: the link that confirms `address` on this account, or, when another account has it
   * confirmed already, a note to the address saying so (its owner is the only one told). Nothing
   * goes if the account's address has changed or been confirmed since it was asked for.
   */
  function confirmMail(userId, address, place, skipped) {
    const user = db.prepare("SELECT email, email_verified_at FROM users WHERE id = ?").get(userId);
    if (!user || user.email !== address || user.email_verified_at) return null;
    const owner = db.prepare("SELECT name FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND id != ?").get(address, userId);
    const refused = place("verify", address, userId);
    if (refused) {
      skipped[refused] += 1;
      return null;
    }
    if (owner) return { address, kind: "inuse", userId, content: mailFor("inuse", { name: owner.name }) };
    const token = newMailToken(userId, "verify", address);
    return { address, kind: "verify", userId, content: mailFor("verify", { link: `${publicUrl}/#verify=${token}` }) };
  }
  // The holders whose email before the seat lapses is out now, and when one that failed may be
  // tried again (seatWarnings). In memory: a restart tries a failed one again once more at most.
  const seatMailOut = new Set();
  const seatMailRetry = new Map();
  /**
   * In the tick: the email to each seat holder whose seat lapses in 7 days or less (issue #65: one,
   * at 23 days of 30), once for each stretch without a meal or weight saved. Only to the holder's
   * own confirmed address (a Google-only holder has none, and gets none). No request asks for it:
   * the server's clock does, so it cannot be sent to an address of anyone's choosing, nor more
   * often. Counted with the other emails (`place`); with no room now it is tried at a later tick,
   * and is not in the tick's log line. The seat is marked warned (at this tick's time) only once the
   * email is sent; one that failed is tried again no sooner than seatMailRetryMinutes later, so an
   * address that always fails cannot use up the day's emails.
   */
  function seatWarnings(place, t) {
    const p = program();
    if (!p.launched_at) return [];
    const toLapse = p.lapse_days * DAY_MS;
    const due = db
      .prepare(
        `SELECT * FROM (
           SELECT s.user_id, s.warned_at, u.email, MAX(s.since, COALESCE(u.last_saved_at, s.since)) AS last
             FROM seats s JOIN users u ON u.id = s.user_id
            WHERE s.lost_at IS NULL AND u.role != 'admin' AND u.email IS NOT NULL AND u.email_verified_at IS NOT NULL)
          WHERE last <= ? AND last > ? AND (warned_at IS NULL OR warned_at <= last)`,
      )
      .all(stamp(t - toLapse + 7 * DAY_MS), stamp(t - toLapse));
    const sends = [];
    for (const w of due) {
      if (seatMailOut.has(w.user_id) || seatMailRetry.get(w.user_id) > t) continue;
      if (place("seat", w.email, w.user_id)) continue;
      seatMailOut.add(w.user_id);
      const ends = new Date(Date.parse(isoOf(w.last)) + toLapse);
      sends.push({
        address: w.email, kind: "seat", userId: w.user_id,
        content: mailFor("seat", {
          link: publicUrl, perDay: p.seat_daily, lapseDays: p.lapse_days, perMonth: p.free_monthly,
          endsAt: `${onDate(ends.toISOString())} at ${ends.toISOString().slice(11, 16)} UTC`,
        }),
        settled: (sent) => {
          seatMailOut.delete(w.user_id);
          if (sent) {
            seatMailRetry.delete(w.user_id);
            db.prepare("UPDATE seats SET warned_at = ? WHERE user_id = ? AND lost_at IS NULL").run(stamp(t), w.user_id);
          } else {
            seatMailRetry.set(w.user_id, now() + limits.seatMailRetryMinutes * 60_000);
          }
        },
      });
    }
    return sends;
  }
  const DEAD_LINK = "This link has run out or has been used already. Ask for a new one.";
  const TAKEN_ADDRESS = "This address is already confirmed on another account, and an address can be on only one.";
  /** What an account with no password signs in with, for its messages: Google, or else Apple (#51). */
  const providerOf = (u) => (u.google_email != null || u.apple_email == null ? "Google" : "Apple");
  const noPasswordEmail = (u) =>
    `Only an account with a password can have an email address, which is for resetting the password. This one signs in with ${providerOf(u)}.`;

  // What the sign-in screen needs to know before anyone has signed in: whether sign-up is open, asks
  // for the invite code, or is closed (no code set, and not open), and the consent it asks for.
  // `apple` is for the iPhone app, which shows Sign in with Apple only when it is true (#51), and
  // `google_app` likewise for its Sign in with Google (#351); `google` is the website's.
  const signupMode = openSignup ? "open" : familyCode ? "invite" : "closed";
  app.get("/api/config", (req, res) =>
    res.json({
      google: Boolean(google), google_app: Boolean(googleApp), apple: Boolean(apple), mail: mailOn, signup: signupMode, consent: HEALTH_CONSENT,
    }));

  // Which commit is running, so scripts/deploy.mjs can tell the new code from the old after a
  // deploy. Anyone may ask: it names the commit that is live and holds nothing secret. Where that
  // commit is in a public repository, anyone can read what it holds, as with any open-source service.
  // `process` is random, made at start: it says only whether two answers came from the same run of
  // the server. `origin`, only while ORIGIN_CHECK=report, is which of ORIGIN_SECRET's values this
  // request carried (1 or 2, 0 for neither): it answers only about a value the asker sent, as a
  // refusal would once the check is on (docs/hosting.md).
  app.get("/api/version", (req, res) => {
    const said = { commit, process: processId };
    if (originReport) said.origin = originValueCarried(req);
    res.set("Cache-Control", "no-store").json(said);
  });

  app.post("/api/register", jsonOnly, smallBody, twoAtATime(async (req, res) => {
    const address = checkThrottle(req);
    const { name: typed, password } = parse(Credentials, req.body);
    const name = accountName(typed);
    // An email address is optional (Josh, 2026-12-06); one that is given must be one.
    const given = req.body?.email;
    const email = given == null || given === "" ? null : emailAddress(given);
    if (given != null && given !== "" && !email) throw new HttpError(400, "That is not an email address. Fix it, or leave it out.");
    if (email && !mailOn) throw new HttpError(503, `${MAIL_OFF} Leave the email address out for now; you can add it in Settings later.`);
    const consentVersion = checkSignupBoxes(req);
    checkInviteCode(req, address);
    // Asked before the hash too, so a refused sign-up costs no hash; asked again after it
    // because the hash is awaited and others may have been made meanwhile.
    checkSignupRoom(address);
    // An address whose domain takes no mail (issue #288): after the boxes, the code and the caps,
    // so nobody without them can have the server ask DNS, and before the hash room and the name,
    // so nothing is awaited from there to the hash. It tells only what DNS tells anyone. The caps
    // are asked again after it, since the day may have filled meanwhile, and the name below must be
    // told only where a free one would go on to its hash (the review of #342).
    if (email) {
      await refuseDomainWithoutMail(email, "Check the address for a typo, or leave it out for now; you can add it in Settings later.");
      checkSignupRoom(address);
    }
    // A taken name is refused before the hash (issue #286), and is a failed try against the
    // visitor, as at the end of a Google sign-up. Hashed first, it held a place in the queue that
    // sign-ins wait in and was counted nowhere, so a few addresses could keep the queue full and
    // real sign-ins got 503. It is told only where a free name would go on to its hash: after the
    // caps, and once the queue has room, since with it full a free name gets the hash's uncounted
    // 503, and a 409 beside that told which names were free (the review of #295). Nothing is
    // awaited from here to the hash, so a free name that passes keeps its place.
    checkHashRoom();
    checkNameFree(name, address);
    // Asked again after the hash, with nothing awaited between that check and the insert, so two
    // sign-ups for one name at once cannot both pass it. The same goes for the caps, so a burst
    // cannot all pass them before any account exists.
    const passHash = await hashPassword(password);
    checkSignupRoom(address);
    checkNameFree(name, address);
    const id = makeAccount(name, passHash, signupTag(req.body?.tag), consentVersion, (newId) => {
      if (email) db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, newId);
    });
    countSignup(address);
    // The address is kept even when the ask is refused (this visitor's asks this hour, or the
    // day's): "Send the link again" in Settings sends it later. The ask counts like any other, as
    // one of the visitor's hour and of the account's 24 hours. Asked here, not before the account
    // is made, so a refused ask never refuses the sign-up.
    const emailSent = Boolean(email) && !mailAskRefusal(req, "confirm", id);
    if (emailSent) askMail(req, { kind: "confirm", userId: id, address: email });
    // The app (#281) is given its token in the body; a browser, its cookie and no token.
    const token = startSession(db, res, id, secureCookies, limits.sessions);
    res.status(201).json({ user: publicUser(userById(db, id)), ...(email ? { email_sent: emailSent } : {}), ...(token ? { token } : {}) });
  }));

  /**
   * Checks a password the way sign-in does, for signing in and for deleting an account, so a
   * stolen session cannot be used to guess the password faster than signing in could. `stored`
   * is the hash to check against ('' for a name with no account). A wrong one throws `wrong`,
   * and is counted against the visitor and the name like a wrong sign-in. The name is counted
   * cleaned, as sign-in types it, so an account made before the name rule (#277) whose stored name
   * cleaning changes is held to the one allowance sign-in counts it by.
   */
  async function checkPassword(req, res, typedOrStored, password, stored, wrong) {
    const address = checkThrottle(req);
    const name = cleanName(typedOrStored);
    // Asked before the password is looked at, and of any name whether or not it has an
    // account, so the wait neither costs a password hash nor tells which names exist.
    const wait = throttle.nameWait(name);
    if (wait) {
      res.set("Retry-After", String(wait));
      throw new HttpError(429, `Too many wrong tries for that name. Wait ${wait} second${wait === 1 ? "" : "s"} and try again.`);
    }
    // Refused while too many hashes are queued, before it is counted: it tests no password.
    checkHashRoom();
    // Counted as a failure before the hash and taken back if the password is right. The hash
    // is awaited, so counting after it would let a burst sent at once all pass the checks
    // above before any of them was counted.
    throttle.addressFailed(address);
    throttle.nameFailed(name);
    // A name with no account, or with only Google, is checked against a dummy hash, so it
    // takes as long to refuse as a wrong password.
    if (!(await verifyPassword(password, stored))) throw wrong;
    throttle.addressForgiven(address);
    throttle.nameCleared(name);
  }

  app.post("/api/login", jsonOnly, smallBody, twoAtATime(async (req, res) => {
    const name = String(req.body?.name ?? "").trim();
    const password = String(req.body?.password ?? "");
    // A name is stored cleaned (accountName, #277), and a person types it as they did at sign-up,
    // so the cleaned form is tried too. The name as typed comes first: an account made before the
    // rule keeps a name that cleaning would change.
    const cleaned = cleanName(name);
    // No account has a longer name or password, so these are refused before they are counted
    // or hashed, and the throttle never holds on to a long name.
    if (cleaned.length > NAME_MAX || password.length > PASSWORD_MAX) throw new HttpError(401, "Wrong name or password.");
    const byName = db.prepare("SELECT id, name, pass_hash FROM users WHERE name = ?");
    const row = (name.length <= NAME_MAX ? byName.get(name) : undefined) ?? (cleaned !== name ? byName.get(cleaned) : undefined);
    // The wait is counted by the cleaned name as typed, never by the account found, so it depends on
    // nothing in the database and tells nothing about which names exist (keyed on a stored name, an
    // account made before the rule as `Zed  Fox` answered 401 where no account answered 429: the
    // review of #340). Every spelling that reaches an account cleans to the same name, so they share
    // one allowance; an old `Zed  Fox` shares it with a `Zed Fox`.
    await checkPassword(req, res, cleaned, password, row?.pass_hash ?? "", new HttpError(401, "Wrong name or password."));
    if (needsRehash(row.pass_hash)) {
      // Made again at today's cost, now the password is known. Only if nothing changed the
      // hash meanwhile, and a failure here never fails the sign-in.
      try {
        db.prepare("UPDATE users SET pass_hash = ? WHERE id = ? AND pass_hash = ?").run(
          await hashPassword(password), row.id, row.pass_hash,
        );
      } catch (err) {
        console.error(`Password rehash for user ${row.id} failed: ${err.message}`);
      }
    }
    // The account may have been deleted while the password was being checked.
    if (!userById(db, row.id)) throw new HttpError(401, "Wrong name or password.");
    // The app (#281) is given its token in the body; a browser, its cookie and no token.
    const token = startSession(db, res, row.id, secureCookies, limits.sessions);
    res.json({ user: publicUser(userById(db, row.id)), ...(token ? { token } : {}) });
  }));

  /**
   * Asks this browser to empty its cache for the site: the meal photos it kept for a year.
   * Sent by every response that signs this browser out or deletes the account (#235). Only the
   * "cache" type: cookies are ended by their own Set-Cookie, and the front end's files are
   * fetched again at the next visit. Not to the app (#281), which has no browser cache: it empties
   * its own when it signs out.
   */
  function clearBrowserCache(res) {
    if (!fromApp(res.req)) res.set("Clear-Site-Data", '"cache"');
  }

  /** Signs this browser out: its session, and any half-finished Google sign-up it holds. */
  function signOutBrowser(req, res) {
    clearBrowserCache(res);
    endSession(db, req, res, secureCookies);
    // A half-finished Google sign-up goes too, so the next person at this phone cannot finish
    // it. Over https its cookie is `__Host-signup` on Path=/, so it is sent here and its row is
    // deleted at once; over plain http its path is /api/signup, it is not sent here, and the
    // row, which cannot be reached without it, is swept when it expires.
    const pending = readCookie(req, SIGNUP_COOKIE);
    if (pending) db.prepare("DELETE FROM pending_signups WHERE token_hash = ?").run(sha(pending));
    clearSignupCookie(res);
  }

  app.post("/api/logout", (req, res) => {
    signOutBrowser(req, res);
    res.json({ ok: true });
  });

  // ---------- deleting an account (issue #32 finding 12) ----------
  //
  // At once and for good. A password account confirms with its password (DELETE /api/me); an
  // account with only Google confirms by going to Google and back (POST /auth/google/delete). An
  // admin cannot delete their own account here. Every row the person has goes by the foreign
  // keys' cascades; test/db.test.js fails if a table would be left out.

  /**
   * Deletes the account and everything in it (deleteAccountRows in db.js), and logs it by id
   * and time alone. After a backup is put back, the deletion is repeated from the record stored
   * beside the backups (issue #258), or from that log line, which is kept 3 days.
   */
  function deleteAccount(userId) {
    if (!deleteAccountRows(db, userId)) return; // deleted already
    // Its photos in Blob Storage were queued in the same transaction (photo_blobs_gone); they go
    // now, a run at a time (issue #138).
    photoCleaner?.kick();
    mailAsksByAccount.delete(userId); // frees the memory; nothing can ask for the account again
    resetsUsedByAccount.delete(userId);
    console.log(`Account deleted: id ${userId} at ${new Date(now()).toISOString().slice(0, 19)}Z`);
    // So was its record (users_deleted), which is stored beside the backups now. A failure leaves
    // it queued, and never undoes the deletion.
    deletionRecords?.kick();
  }
  const ADMIN_STAYS = "An admin account cannot be deleted here. The host has to take it off ADMIN_USER_IDS first.";

  // ---------- sign-in with Google ----------
  //
  // The person is sent to Google and comes back to /auth/google/callback with a code, which
  // google.identify turns into who they are. What happens next depends on who that is:
  //   - a Google account already linked to one of ours: they are signed in to it;
  //   - a Google account nobody has linked: they still owe a name and the invite code, so
  //     they are kept in pending_signups and the page asks for both (POST /api/signup);
  //   - a signed-in person who asked to link it (from Settings): it is linked to them.
  // An account is found by Google's own id for the person, never by an email address. An
  // existing account is never joined to a Google account because the two share an email.
  //
  // These are pages the browser visits, not API calls, so each ends by sending the browser
  // back to the app with a short word (?auth=...) that the page turns into a message.

  // The two Google cookies are named like the session cookie (issue #133): over https with the
  // `__Host-` prefix, which a browser takes only from this exact host, over https, with Path=/
  // and no Domain, so nothing else under the domain can plant one. That needs Path=/ (they are
  // then sent on every request; they live 10 and 15 minutes). Plain http keeps the bare names
  // and their narrow paths. SameSite stays Lax (`setCookie`): the flow cookie must come back
  // with Google's redirect to the callback, a cross-site top-level GET, which Strict would drop.
  // A flow or sign-up begun before the rename is not read under its old name: that name is the
  // plantable one, and the person only sees "expired" and tries again.
  const FLOW_COOKIE = secureCookies ? "__Host-oauth" : "oauth";
  const FLOW_PATH = secureCookies ? "/" : "/auth/google";
  const FLOW_SECONDS = 10 * 60;
  const SIGNUP_COOKIE = secureCookies ? "__Host-signup" : "signup";
  const SIGNUP_PATH = secureCookies ? "/" : "/api/signup";
  const SIGNUP_SECONDS = 15 * 60;
  const redirectUri = `${publicUrl}/auth/google/callback`;
  // Clearing sends the attributes the cookie was set with; over https the old bare names go
  // too, so a cookie from before the rename does not sit in the browser until it runs out.
  function clearFlowCookie(res) {
    setCookie(res, FLOW_COOKIE, "", { maxAge: 0, path: FLOW_PATH, secure: secureCookies });
    if (secureCookies) setCookie(res, "oauth", "", { maxAge: 0, path: "/auth/google", secure: true });
  }
  function clearSignupCookie(res) {
    setCookie(res, SIGNUP_COOKIE, "", { maxAge: 0, path: SIGNUP_PATH, secure: secureCookies });
    if (secureCookies) setCookie(res, "signup", "", { maxAge: 0, path: "/api/signup", secure: true });
  }
  const seconds = () => Math.floor(now() / 1000);
  const backToApp = (res, word) => res.redirect(303, word ? `/?auth=${word}` : "/");

  // A half-finished Google sign-up holds the person's Google id, email and name for 15
  // minutes, and they have no account yet that deleting could reach. Those that ran out are
  // deleted every minute (issue #84; before, only when someone else started a sign-up, so a
  // row could sit for days and go into every backup). This runs with Google sign-in off too,
  // for rows left from when it was on. Unref'd like the throttle's sweep, so it never keeps
  // the process alive, and a failure is logged rather than thrown out of the timer. Nothing
  // clears it, as an app has no way to be closed; that matters only in the tests.
  function sweepPendingSignups() {
    try {
      db.prepare("DELETE FROM pending_signups WHERE expires_at <= ?").run(seconds());
    } catch (err) {
      console.error(`pending_signups: could not sweep: ${err.message}`);
    }
  }
  setInterval(sweepPendingSignups, 60 * 1000).unref();

  /**
   * The visitor's throttle key, or null when their address has failed too often lately (see
   * checkThrottle). These routes are pages, so a refusal is a word on the way back, not a 429.
   */
  function googleVisitor(req) {
    const { key } = clientAddress(req);
    return throttle.addressBlocked(key) ? null : key;
  }

  // One sign-in in progress is three secrets kept in a cookie on the person's own browser.
  // `state` proves the reply from Google belongs to the browser that asked; `nonce` ties
  // Google's ID token to this one sign-in; `verifier` is the PKCE secret.
  //
  // `link` is false for a sign-in. For a link it is the mark of the session that asked for
  // it, and the link happens only if the browser still holds that session when it comes
  // back. The cookie is not signed, so without the mark anyone able to plant a cookie on a
  // signed-in person's browser (on open Wi-Fi, say) could plant a sign-in of their own
  // marked as a link, and their Google account would be linked to that person's account.
  // They cannot know the mark, because they do not have the person's session.
  //
  // `del` is the same kind of mark, for a deletion confirmed with Google: the account is
  // deleted only if the browser still holds the session that asked.
  function beginGoogle(req, res, link, del = false) {
    // A visitor the throttle has already shut out is told now, not after choosing an account at
    // Google. A deletion has a word of its own, so the page says it on the delete card.
    if (!googleVisitor(req)) return backToApp(res, del ? "toomanydelete" : "toomany");
    const flow = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), link, del };
    setCookie(res, FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString("base64url"), {
      maxAge: FLOW_SECONDS, path: FLOW_PATH, secure: secureCookies,
    });
    res.set("Cache-Control", "no-store").redirect(303, google.authUrl({ ...flow, redirectUri }));
  }
  /**
   * False when the browser says this request came from another site: a Sec-Fetch-Site that is
   * not same-origin, or an Origin that is not this site's own (PUBLIC_URL's, or with none, the
   * address the request came to). A request with neither header, from an old browser or a
   * test, is let through; SameSite=Lax still keeps the session cookie off a cross-site POST.
   * With `typed`, a Sec-Fetch-Site of "none" (an address typed or bookmarked) is let through too.
   */
  function fromThisSite(req, { typed = false } = {}) {
    const site = req.get("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && !(typed && site === "none")) return false;
    const origin = req.get("origin");
    return origin === undefined || origin === (publicUrl ? new URL(publicUrl).origin : `${req.protocol}://${req.get("host")}`);
  }
  function readFlow(req) {
    try {
      const flow = JSON.parse(Buffer.from(readCookie(req, FLOW_COOKIE) ?? "", "base64url").toString("utf8"));
      const ok = ["state", "nonce", "verifier"].every((k) => typeof flow[k] === "string" && flow[k].length >= 20);
      return ok ? flow : null;
    } catch {
      return null;
    }
  }

  if (google) {
    app.get("/auth/google", (req, res) => beginGoogle(req, res, false));

    // Linking starts from a form on the Settings screen. It is a POST so that another site
    // cannot start it: the session cookie is SameSite=Lax, which a cross-site POST does not
    // carry. A request the browser marks as cross-site is refused besides (issue #111), as
    // for deleting, so the cookie rule is not the only thing in the way.
    app.post("/auth/google/link", (req, res) => {
      if (!fromThisSite(req)) return backToApp(res, "linkothersite");
      if (!currentUser(db, req, secureCookies)) return backToApp(res, "signin");
      beginGoogle(req, res, sessionMark(req, secureCookies));
    });

    // Deleting an account that has only Google, from a form on the Settings screen: a POST for
    // the same reason as linking. A password account confirms with its password instead. Going
    // to Google and back is the whole confirmation, so another site must not be able to start
    // it: besides SameSite=Lax, a request the browser marks as cross-site is refused here.
    app.post("/auth/google/delete", (req, res) => {
      if (!fromThisSite(req)) return backToApp(res, "othersite");
      const user = currentUser(db, req, secureCookies);
      if (!user) return backToApp(res, "notdeleted");
      if (user.role === "admin") return backToApp(res, "admin");
      if (user.has_password) return backToApp(res, "usepassword");
      beginGoogle(req, res, false, sessionMark(req, secureCookies));
    });

    app.get("/auth/google/callback", async (req, res) => {
      res.set("Cache-Control", "no-store");
      const flow = readFlow(req);
      clearFlowCookie(res);
      // Anyone can hold a cookie and a state that match (written by hand, or handed out by
      // /auth/google, which signing the cookie would not change), and have the server carry
      // any code they like to Google's token endpoint with the client secret. So a code Google
      // does not vouch for counts against the visitor like a wrong password (issue #81), and
      // one address gets at most ten in 15 minutes. A state that does not match is not
      // counted: it never reaches Google, and only a real person with an old tab sends one.
      // So another site cannot get its visitors counted by making their browsers load this
      // address: an image or a frame carries no flow cookie (SameSite=Lax), and a page cannot
      // know the state of a real one, which lives in an HttpOnly cookie and the address to Google.
      const visitor = googleVisitor(req);
      if (!visitor) return backToApp(res, flow?.del ? "toomanydelete" : "toomany");
      const { state, code } = req.query;
      if (!flow || typeof state !== "string" || !safeEqual(state, flow.state)) return backToApp(res, "expired");
      if (typeof code !== "string" || !code) return backToApp(res, "cancelled");

      let who;
      // Counted before Google is asked, so a burst sent at once cannot all pass the check above
      // before any of it is counted. Taken back once Google vouches for the person, or when the
      // failure was Google's own (down, too slow, its keys unreadable): no made-up code causes
      // one, and a Google outage must not also shut people out of signing in with a password.
      throttle.addressFailed(visitor);
      try {
        who = await google.identify({ code, verifier: flow.verifier, nonce: flow.nonce, redirectUri });
      } catch (err) {
        if (err instanceof GoogleError && err.outage) throttle.addressForgiven(visitor);
        console.error(`Google sign-in failed: ${err.message}`);
        return backToApp(res, "failed");
      }
      throttle.addressForgiven(visitor);
      const owner = db
        .prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?")
        .get(who.subject);

      if (flow.del) {
        // Deleted only for the account this browser is signed in to, still in the session that
        // asked, and only when the Google account that came back is the one linked to it.
        const user = currentUser(db, req, secureCookies);
        if (!user || typeof flow.del !== "string" || !safeEqual(flow.del, sessionMark(req, secureCookies))) return backToApp(res, "notdeleted");
        if (user.role === "admin") return backToApp(res, "admin");
        if (user.has_password) return backToApp(res, "usepassword");
        if (owner?.user_id !== user.id) return backToApp(res, "wrongaccount");
        // No test of how recently the person signed in to Google: Google cannot be asked to
        // make them sign in again, and says when they last did only for a verified app with
        // "Session age claims" on. So this proves the browser is signed in to the linked Google
        // account, which is as strong as signing in to this app with it.
        deleteAccount(user.id);
        signOutBrowser(req, res);
        return backToApp(res, "deleted");
      }

      if (flow.link) {
        // Linked to whoever this browser is signed in as, and nobody the cookie could name.
        const user = currentUser(db, req, secureCookies);
        if (!user) return backToApp(res, "signin");
        if (typeof flow.link !== "string" || !safeEqual(flow.link, sessionMark(req, secureCookies))) return backToApp(res, "expired");
        if (owner) return backToApp(res, owner.user_id === user.id ? "linked" : "taken");
        if (user.google_email != null) return backToApp(res, "already");
        db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', ?, ?, ?)").run(
          who.subject, user.id, who.email,
        );
        return backToApp(res, "linked");
      }

      if (owner) {
        db.prepare("UPDATE identities SET email = ? WHERE provider = 'google' AND subject = ?").run(who.email, who.subject);
        startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return backToApp(res, "");
      }

      const token = randomToken();
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', ?, ?, ?, ?)",
      ).run(sha(token), who.subject, who.email, who.name.slice(0, 30), seconds() + SIGNUP_SECONDS);
      setCookie(res, SIGNUP_COOKIE, token, { maxAge: SIGNUP_SECONDS, path: SIGNUP_PATH, secure: secureCookies });
      backToApp(res, "signup");
    });
  }

  /** A half-finished sign-up through `provider`, found by its token, or null when there is none or it ran out. */
  function findPending(token, provider) {
    return token
      ? db.prepare("SELECT * FROM pending_signups WHERE token_hash = ? AND provider = ? AND expires_at > ?").get(sha(token), provider, seconds()) ?? null
      : null;
  }
  function pendingSignup(req) {
    const row = findPending(readCookie(req, SIGNUP_COOKIE), "google");
    if (!row) throw new HttpError(410, "That took too long. Sign in with Google again.");
    return row;
  }

  // Who is part-way through signing up, so the page can show their email and suggest a name.
  app.get("/api/signup", (req, res) => {
    const { provider, email, name } = pendingSignup(req);
    res.json({ provider, email, name });
  });

  const PROVIDER_NAMES = { google: "Google", apple: "Apple" };
  /**
   * The second half of signing up through a provider (Google on the page, Apple in the app): the
   * name, the two boxes and (unless sign-up is open) the invite code, for the half-finished sign-up
   * `pending`. The same checks, in the same order, for both, and the account is made with the
   * provider's identity in one transaction. Answers 201 with the user, and the app's token for an
   * app request (startSession). With `nameOptional` (Apple's, #336), a name left empty is made up
   * (madeUpName) where a typed one would be checked free, in the same synchronous step as the insert,
   * and counts nothing against the visitor; a typed one is held to everything, as before.
   */
  function finishSignup(req, res, pending, address, { nameOptional = false } = {}) {
    const typed = parse(z.object({ name: nameOptional ? Name.nullish() : Name }), req.body).name;
    const makeName = nameOptional && nameLeftEmpty(typed);
    const name = makeName ? null : accountName(typed);
    const consentVersion = checkSignupBoxes(req);
    checkInviteCode(req, address);
    checkSignupRoom(address);
    // Before the name, so an account at the provider already linked elsewhere gets the same answer
    // for a name that is taken and one that is free, and cannot be used to learn which names have
    // accounts (the review of #271, N4).
    const linked = db
      .prepare("SELECT 1 FROM identities WHERE provider = ? AND subject = ?")
      .get(pending.provider, pending.subject);
    const provider = PROVIDER_NAMES[pending.provider];
    if (linked) throw new HttpError(409, `That ${provider} account already has an account here. Sign in with ${provider}.`);
    // A taken name is a failed try against the visitor, as a wrong invite code is: this path hashes
    // nothing, so with sign-up open anyone holding a half-finished sign-up could otherwise ask about
    // some 670 names a second, free (the second review of #271). Ten in 15 minutes and the visitor
    // is refused here and at sign-in for the rest of the 15 minutes.
    if (!makeName) checkNameFree(name, address);
    // Nothing is awaited in this function, so no other request runs between the check and the insert.
    const made = makeName ? madeUpName((n) => Boolean(db.prepare("SELECT 1 FROM users WHERE name = ?").get(n)), randomInt) : name;
    const id = makeAccount(made, "", signupTag(req.body?.tag), consentVersion, (newId) => {
      db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)").run(
        pending.provider, pending.subject, newId, pending.email,
      );
      db.prepare("DELETE FROM pending_signups WHERE provider = ? AND subject = ?").run(pending.provider, pending.subject);
    });
    countSignup(address);
    clearSignupCookie(res);
    const token = startSession(db, res, id, secureCookies, limits.sessions);
    res.status(201).json({ user: publicUser(userById(db, id)), ...(token ? { token } : {}) });
  }

  // The second half of signing up through Google, on the page.
  app.post("/api/signup", jsonOnly, smallBody, (req, res) => {
    const address = checkThrottle(req);
    finishSignup(req, res, pendingSignup(req), address);
  });

  // ---------- Sign in with Apple, for the iPhone app (issue #51) ----------
  //
  // The app asks for a nonce, shows Apple's sheet with nonceClaim(nonce) as the request's nonce, and
  // sends the identity token Apple gives it, with the raw nonce, to POST /api/apple/signin. The token
  // is checked by apple.js; the nonce here (makeAppleNonces): handed out by this server for this
  // purpose, not run out, and spent by the first token taken with it. Then, as for Google:
  //   - an Apple account already linked to one of ours: signed in, answered as a password sign-in
  //     from the app is ({user, token});
  //   - one nobody has linked: kept in pending_signups (15 minutes, found by a token given back in
  //     the body, since the app has no cookies here), and POST /api/apple/signup makes the account,
  //     held to everything a Google sign-up is.
  // An account is found by Apple's own id for the person (`sub`), never by an email address, and
  // never joined to another because the emails match. These routes are the app's only: a request
  // that is not the app's (fromApp) is refused, so no cookie is ever read or set by them, and a page
  // on another site cannot reach them (the app's headers need a CORS preflight, never granted).
  // Deleting an account with Apple is after the sign-in check, below.

  /** Refuses a request that is not the iPhone app's. */
  function appOnly(req, res, next) {
    if (!fromApp(req)) throw new HttpError(403, "Sign in with Apple is only in the iPhone app.");
    next();
  }
  const appleNonces = apple ? makeAppleNonces({ now }) : null;
  const APPLE_FAILED = "That Apple sign-in could not be checked. Sign in with Apple again.";

  /**
   * Who the identity token in the body names, once it is Apple's, for this app, and carries the
   * claim of a nonce this server handed out for `purpose` and `bind` that has not run out; the nonce
   * is then spent. Counted as a failed try against the visitor (`address`) before anything is
   * checked, and taken back when it passes, or when the failure is Apple's own (its keys could not
   * be had): only what a made-up token or nonce can cause stays counted, as at the end of a Google
   * sign-in. So ten in 15 minutes shut the visitor out of this, of Google and of password sign-in.
   */
  async function appleIdentity(req, address, purpose, bind) {
    throttle.addressFailed(address);
    const nonce = req.body?.nonce;
    let who;
    try {
      if (!appleNonces.fresh(nonce, purpose, bind)) throw new AppleError("The nonce was not handed out here for this, has run out, or has been used.");
      who = await apple.verifyIdentityToken(req.body?.identity_token, nonceClaim(nonce));
      if (!appleNonces.spend(nonce)) throw new AppleError("The nonce has been used.");
    } catch (err) {
      const outage = err instanceof AppleError && err.outage;
      if (outage) throttle.addressForgiven(address);
      console.error(`Apple sign-in failed: ${err.message}`);
      if (outage) throw new HttpError(503, "Apple could not be reached just now. Try again in a minute.");
      throw new HttpError(401, APPLE_FAILED, { apple_failed: true });
    }
    throttle.addressForgiven(address);
    return who;
  }

  if (apple) {
    // A nonce for a sign-in. Nothing is stored and no body is read. A visitor the throttle has shut
    // out is told now, before Apple's sheet, as /auth/google does.
    app.post("/api/apple/nonce", appOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: appleNonces.issue("signin"), expires_in: appleNonces.seconds });
    });

    // { identity_token, nonce, name? }. `name` is the given name Apple handed the app at the first
    // authorization (it is not in the token); it is kept only as the suggestion for the sign-up's name.
    app.post("/api/apple/signin", appOnly, jsonOnly, smallBody, async (req, res) => {
      const address = checkThrottle(req);
      const who = await appleIdentity(req, address, "signin", "");
      // Nothing is awaited from here.
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'apple' AND subject = ?").get(who.subject);
      if (owner) {
        // Kept to show which Apple account is linked. A token with no address leaves the one kept.
        if (who.email) db.prepare("UPDATE identities SET email = ? WHERE provider = 'apple' AND subject = ?").run(who.email, who.subject);
        const token = startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return res.json({ user: publicUser(userById(db, owner.user_id)), token });
      }
      const signupToken = randomToken();
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 30) : "";
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'apple', ?, ?, ?, ?)",
      ).run(sha(signupToken), who.subject, who.email, name, seconds() + SIGNUP_SECONDS);
      res.json({ needs_signup: true, signup_token: signupToken, email: who.email, name, expires_in: SIGNUP_SECONDS });
    });

    // The second half: { signup_token, name?, adult, health_consent, consent_version, familyCode?, tag? }.
    // The name may be left out or empty, and is then made up (#336): Apple gives the app a name only
    // at its first sign-in to this app, so asking for one would block anyone who signed in before.
    app.post("/api/apple/signup", appOnly, jsonOnly, smallBody, (req, res) => {
      const address = checkThrottle(req);
      const pending = findPending(typeof req.body?.signup_token === "string" ? req.body.signup_token : "", "apple");
      if (!pending) throw new HttpError(410, "That took too long. Sign in with Apple again.");
      finishSignup(req, res, pending, address, { nameOptional: true });
    });
  }

  // ---------- Sign in with Google in the iPhone app (issue #351) ----------
  //
  // Shaped as Sign in with Apple is, above. The app asks for a nonce, has Google's sign-in page sign
  // the person in (ASWebAuthenticationSession and PKCE against the app's own iOS OAuth client, with
  // nonceClaim(nonce) as the request's nonce), exchanges the code with Google itself, and sends the ID
  // token Google gave it, with the raw nonce, to POST /api/google/signin. google.js checks the token
  // (its audience is the iOS client, never the website's); the nonce is checked and spent here. Then,
  // as on the website:
  //   - a Google account already linked to one of ours, by the website or the app: signed in;
  //   - one nobody has linked: a half-finished sign-up in pending_signups, found by a token given back
  //     in the body, and POST /api/google/signup makes the account, held to everything a sign-up is.
  // An account is found by Google's own id for the person (`sub`, the same whichever of the two
  // clients asked), never by an email address. These routes are the app's only; the website signs in
  // with Google through /auth/google, which is unchanged. Linking and deleting are after the sign-in check.

  /** Refuses a request that is not the iPhone app's, on the app's Google routes. */
  function googleAppOnly(req, res, next) {
    if (!fromApp(req)) throw new HttpError(403, "This is for the iPhone app. On the website, use Sign in with Google.");
    next();
  }
  // The same kind of nonce as Apple's (makeAppleNonces), under a key of its own, so a nonce handed out
  // for Apple is never taken for Google, nor the other way round.
  const googleNonces = googleApp ? makeAppleNonces({ now }) : null;
  const GOOGLE_FAILED = "That Google sign-in could not be checked. Sign in with Google again.";

  /**
   * Who the ID token in the body (`id_token`) names, once it is Google's, for the app's iOS client,
   * and carries the claim of a nonce this server handed out for `purpose` and `bind` that has not run
   * out; the nonce is then spent. Counted as appleIdentity counts: a failed try against the visitor
   * before anything is checked, taken back when it passes or when the failure is Google's own.
   */
  async function googleAppIdentity(req, address, purpose, bind) {
    throttle.addressFailed(address);
    const nonce = req.body?.nonce;
    let who;
    try {
      if (!googleNonces.fresh(nonce, purpose, bind)) throw new GoogleError("The nonce was not handed out here for this, has run out, or has been used.");
      who = await googleApp.verifyIdToken(req.body?.id_token, nonceClaim(nonce));
      if (!googleNonces.spend(nonce)) throw new GoogleError("The nonce has been used.");
    } catch (err) {
      const outage = err instanceof GoogleError && err.outage;
      if (outage) throttle.addressForgiven(address);
      console.error(`Google sign-in from the app failed: ${err.message}`);
      if (outage) throw new HttpError(503, "Google could not be reached just now. Try again in a minute.");
      throw new HttpError(401, GOOGLE_FAILED, { google_failed: true });
    }
    throttle.addressForgiven(address);
    return who;
  }

  if (googleApp) {
    // A nonce for a sign-in. Nothing is stored and no body is read. A visitor the throttle has shut
    // out is told now, before Google's page, as /auth/google does.
    app.post("/api/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("signin"), expires_in: googleNonces.seconds });
    });

    // { id_token, nonce }. The suggested name and the address come from the token, as on the website.
    app.post("/api/google/signin", googleAppOnly, jsonOnly, smallBody, async (req, res) => {
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "signin", "");
      // Nothing is awaited from here.
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?").get(who.subject);
      if (owner) {
        // Kept to show which Google account is linked, as the website keeps it at each sign-in.
        db.prepare("UPDATE identities SET email = ? WHERE provider = 'google' AND subject = ?").run(who.email, who.subject);
        const token = startSession(db, res, owner.user_id, secureCookies, limits.sessions);
        return res.json({ user: publicUser(userById(db, owner.user_id)), token });
      }
      const signupToken = randomToken();
      const name = who.name.slice(0, 30);
      db.prepare(
        "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES (?, 'google', ?, ?, ?, ?)",
      ).run(sha(signupToken), who.subject, who.email, name, seconds() + SIGNUP_SECONDS);
      res.json({ needs_signup: true, signup_token: signupToken, email: who.email, name, expires_in: SIGNUP_SECONDS });
    });

    // The second half: { signup_token, name, adult, health_consent, consent_version, familyCode?, tag? }.
    app.post("/api/google/signup", googleAppOnly, jsonOnly, smallBody, (req, res) => {
      const address = checkThrottle(req);
      const pending = findPending(typeof req.body?.signup_token === "string" ? req.body.signup_token : "", "google");
      if (!pending) throw new HttpError(410, "That took too long. Sign in with Google again.");
      finishSignup(req, res, pending, address);
    });
  }

  // ---------- email links, before the sign-in check (issue #5) ----------
  //
  // Each takes a JSON body of at most 2 kb (tinyBody) and nothing else, and asks the sign-in
  // throttle first: a visitor shut out for wrong passwords is shut out of these too, and a token
  // that is wrong, run out or used counts against the visitor like a wrong password.

  // "Forgot password": { email }. The answer is the same whether or not the address is on an
  // account, confirmed or not: the request only counts the ask and lists it, and the next email
  // tick looks the address up (see "The email tick" above). It is never refused because of the
  // address or the day's emails; only the asker's own asks can refuse it. Its domain is not asked
  // of DNS (issue #288): a reset goes only to a confirmed address, which has taken mail already.
  app.post("/api/password/forgot", jsonOnly, tinyBody, (req, res) => {
    checkThrottle(req);
    checkMailAsk(req, "reset");
    const address = emailAddress(req.body?.email);
    if (!address) throw new HttpError(400, "That is not an email address.");
    askMail(req, { kind: "reset", address });
    res.json({ ok: true });
  });

  /**
   * The name of the account a reset token is for, while it still has that address confirmed and a
   * password and is not an admin (read now, so a link made before the account became one is dead); else null.
   */
  function resettable(row) {
    return (
      db.prepare("SELECT name FROM users WHERE id = ? AND email = ? AND email_verified_at IS NOT NULL AND pass_hash != '' AND role != 'admin'")
        .get(row.user_id, row.email)?.name ?? null
    );
  }

  // A new password from a reset link: { token, password }. It hashes a password, so it waits in
  // the hash queue and is held to two at once per visitor, like sign-in.
  app.post("/api/password/reset", jsonOnly, tinyBody, twoAtATime(async (req, res) => {
    const visitor = checkThrottle(req);
    const { password } = parse(z.object({ password: Credentials.shape.password }), req.body);
    const token = req.body?.token;
    const found = findMailToken("reset", token);
    if (!found || resettable(found) === null) {
      throttle.addressFailed(visitor);
      throw new HttpError(400, DEAD_LINK);
    }
    checkHashRoom();
    const passHash = await hashPassword(password);
    // Nothing is awaited from here. The token is looked up again, since another request may have
    // used it during the hash, and is used up in the same transaction as the change: the account's
    // reset links all go, and every session of the account ends, this browser's included.
    const row = findMailToken("reset", token);
    const name = row && resettable(row);
    if (!name) throw new HttpError(400, DEAD_LINK);
    transaction(() => {
      db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(passHash, row.user_id);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ? AND kind = 'reset'").run(row.user_id);
      // This browser is signed out of whatever account it held, and asked to empty its cache.
      signOutBrowser(req, res);
      endAllSessions(db, res, row.user_id, secureCookies);
    });
    resetsUsedByAccount.set(row.user_id, [...recent(resetsUsedByAccount.get(row.user_id), now(), DAY_MS), now()]);
    // The wrong passwords counted against the name are forgotten, so the new one works at once.
    // They are counted by the cleaned name (checkPassword).
    throttle.nameCleared(cleanName(name));
    console.log(`Password reset by email for account ${row.user_id}; every session of it ended.`);
    res.json({ ok: true, name });
  }));

  // A link that confirms an address: { token }. Anyone holding the link may open it, signed in or
  // not: it was sent to the address, so whoever has it reads that mailbox.
  app.post("/api/email/verify", jsonOnly, tinyBody, (req, res) => {
    const visitor = checkThrottle(req);
    const row = findMailToken("verify", req.body?.token);
    if (!row) {
      throttle.addressFailed(visitor);
      throw new HttpError(400, `${DEAD_LINK.slice(0, -1)} in Settings.`);
    }
    // Every token goes when an account's address changes, so this is only a guard.
    const user = db.prepare("SELECT email FROM users WHERE id = ?").get(row.user_id);
    if (!user || user.email !== row.email) throw new HttpError(400, `${DEAD_LINK.slice(0, -1)} in Settings.`);
    // Told only to whoever holds the link, who reads the address's mailbox.
    if (db.prepare("SELECT 1 FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND id != ?").get(row.email, row.user_id)) {
      db.prepare("DELETE FROM mail_tokens WHERE id = ?").run(row.id);
      throw new HttpError(409, TAKEN_ADDRESS);
    }
    const time = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    transaction(() => {
      db.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ?").run(time, row.user_id, row.email);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ? AND kind = 'verify'").run(row.user_id);
    });
    res.json({ ok: true, email: row.email });
  });

  // What a link is for, before it is used: { kind, token } answers the name of the account it acts
  // on, and for a confirming link the address. The page shows them before Confirm or Save, so
  // that someone handed a link for another account (one that typed in their address, or one whose
  // reset link was forwarded to them) can see whose it is. It uses nothing up, and tells only
  // whoever holds the link, who could use it anyway.
  //
  // The page asks this as soon as a link's fragment appears, with no press, and any other site can
  // open the page with a fragment of its choosing. So a wrong link counts in a throttle of its own,
  // which refuses only more lookups, and never counts against sign-in (the review of PR #263, B3).
  // Guessing is not what it stops: a link's selector is 128 random bits and its secret 256.
  const linkThrottle = createThrottle({ now });
  app.post("/api/email/link", jsonOnly, tinyBody, (req, res) => {
    const { key: visitor } = clientAddress(req);
    if (linkThrottle.addressBlocked(visitor)) throw new HttpError(429, "Too many links that do not work have been opened from your network. Wait 15 minutes, then open the link again.");
    const kind = req.body?.kind === "reset" ? "reset" : "verify";
    const row = findMailToken(kind, req.body?.token);
    const user = row && db.prepare("SELECT name, email FROM users WHERE id = ?").get(row.user_id);
    const name = kind === "reset" ? row && resettable(row) : user?.email === row?.email ? user?.name : null;
    if (!name) {
      linkThrottle.addressFailed(visitor);
      throw new HttpError(400, kind === "reset" ? DEAD_LINK : `${DEAD_LINK.slice(0, -1)} in Settings.`);
    }
    res.json(kind === "reset" ? { kind, name } : { kind, name, email: row.email });
  });

  // Everything below needs a signed-in person.
  app.use("/api", (req, res, next) => {
    req.user = currentUser(db, req, secureCookies);
    if (!req.user) {
      // A browser holding a session cookie that names no live session (signed out everywhere
      // from another device, account deleted, evicted) empties its cache and drops the dead
      // cookie, so the next request carries none and gets neither (#239). A visitor with no
      // cookie is told nothing: a cross-site request cannot make a browser send one. A sign-in
      // that simply ran out is not covered: its cookie has the session's own Max-Age, so the
      // browser has stopped sending it (#241). The app (#281) gets the 401 alone: it holds no
      // cookie the server reads, and no browser cache.
      if (carriesSession(req, secureCookies)) {
        clearBrowserCache(res);
        clearSessionCookie(res, secureCookies);
      }
      throw new HttpError(401, "Please sign in.");
    }
    next();
  });
  // A full database takes no new meal (issue #93): refused here before its body is read, and
  // asked again inside the save. AI calls are not refused: each adds a row of a few dozen bytes
  // (an admin's comparison a few KB), held to the daily cap and to aiUnanswered, and "Estimate again"
  // serves an edit.
  app.post("/api/meals", (req, res, next) => {
    refuseWhenFull();
    next();
  });
  // The big readers before the small one: a reader skips a body another has already read.
  app.post(photoRoutes, photoBody);
  app.post("/api/meals", mealBody);
  app.put("/api/meals/:id", mealBody);
  app.use("/api", smallBody);

  app.get("/api/me", (req, res) => res.json({ user: publicUser(req.user) }));

  // "Before you go on" (issues #260 and #114): the 18-or-older box and the consent to the
  // collection of health data, from an account whose newest consent is not to the wording in force:
  // one made before sign-up asked for it, which is asked once, or one that agreed to an earlier
  // version. { adult: true, health_consent: true, consent_version }. Only the page waits for it
  // (Josh, #260): the server answers the account's other requests either way. A row is added only
  // when the newest is to another version, in the same statement that looks, and only for the
  // signed-in account's id, so however often this is called an account adds one row per change of
  // version agreed to (a rollback or a deploy's overlap can ask again for a version already agreed
  // to); earlier rows are kept. Let through on a full database for that reason (docs/limits-and-storage.md).
  app.post("/api/me/consent", (req, res) => {
    const version = checkSignupBoxes(req);
    const time = new Date(now()).toISOString().slice(0, 19).replace("T", " ");
    db.prepare(
      `INSERT INTO health_consents (user_id, version, agreed_at)
       SELECT id, ?, ? FROM users
        WHERE id = ? AND (SELECT version FROM health_consents WHERE user_id = users.id ORDER BY id DESC LIMIT 1) IS NOT ?`,
    ).run(version, time, req.user.id, version);
    const user = userById(db, req.user.id);
    if (!user) throw new HttpError(401, "Please sign in.");
    res.json({ user: publicUser(user) });
  });

  // The person closed the message in `ai.notice` (issue #65): it is not shown again. Only their own
  // row, and only one held now; anyone else's request changes nothing. An update, so let through on a
  // full database. A name that says nothing of what the message is about.
  app.post("/api/me/ai-notice", (req, res) => {
    db.prepare("UPDATE seats SET told = 1 WHERE user_id = ? AND lost_at IS NULL").run(req.user.id);
    res.json({ user: publicUser(req.user) });
  });

  // "Sign out everywhere": every browser signed in to this account, this one included. For a
  // phone that is lost, or a sign-in left on someone else's computer.
  app.post("/api/logout/all", (req, res) => {
    const ended = endAllSessions(db, res, req.user.id, secureCookies);
    clearSignupCookie(res);
    clearBrowserCache(res);
    res.json({ ok: true, ended });
  });

  // Everything the app holds about the person, as downloads: the text as JSON, the photos as
  // a ZIP. Both stream from queries read one row at a time (see export.js), and a person may
  // have one of each running at once. They are plain GETs that change nothing.
  const exporter = createExporter({
    db, now, siteUrl: publicUrl, zipLimits: limits.zip, stallMs: limits.exportStallMs, photosPerDay: limits.photoDownloadsPerDay, photoStore,
    batchRows: limits.exportBatch, hook: limits.exportHook, // the last two are for tests
  });
  app.get("/api/export", async (req, res) => {
    if ((await exporter.sendData(req, res, req.user)) === "busy") {
      throw new HttpError(429, "Your data is already being prepared. Wait for that download to finish.");
    }
  });
  app.get("/api/export/photos", async (req, res) => {
    // Another site could otherwise send a signed-in visitor here (the cookie is SameSite=Lax) and
    // use up their downloads for the day (issue #287).
    if (!fromThisSite(req, { typed: true })) throw new HttpError(403, "Photos can only be downloaded from Snap and Log itself.");
    const outcome = await exporter.sendPhotos(req, res, req.user);
    if (outcome === "busy") throw new HttpError(429, "Your photos are already being prepared. Wait for that download to finish.");
    if (outcome === "toobig") throw new HttpError(413, "There are too many photos for one download.");
    if (outcome === "unreachable") throw new HttpError(503, PHOTOS_UNREACHABLE);
    if (outcome?.capped) {
      res.set("Retry-After", String(outcome.capped));
      const at = new Date(now() + outcome.capped * 1000).toISOString().slice(11, 16);
      throw new HttpError(429, `You have downloaded your photos ${limits.photoDownloadsPerDay} times today, which is the most for one day. You can download them again after ${at} UTC. Your data download is not limited.`);
    }
  });

  // Unlinks the person's Google account. Refused when that would leave no way in that works now: no
  // password, and no Apple account while Apple sign-in is on (#51, #337; an account with Apple then
  // signs in only in the iPhone app).
  app.delete("/api/me/google", (req, res) => {
    if (!hasWayInBesidesGoogle(req.user)) {
      throw new HttpError(
        409,
        req.user.apple_email == null
          ? "Google is the only way into this account, so it cannot be unlinked."
          : "Sign in with Apple is switched off, so Google is the only way into this account and it cannot be unlinked.",
      );
    }
    db.prepare("DELETE FROM identities WHERE user_id = ? AND provider = 'google'").run(req.user.id);
    res.json({ user: publicUser(userById(db, req.user.id)) });
  });

  // An UPDATE of the signed-in person's own users row that matched no row means the account was
  // deleted while the body was still arriving: a session that has ended, as for a meal.
  function saveUser(result) {
    if (result.changes === 0) throw new HttpError(401, "Please sign in.");
  }

  // ---------- the account's email address (issue #5) ----------
  //
  // Giving, changing or removing it takes the account's password, checked as sign-in checks it,
  // because the address is how the password is reset: a session left open on someone else's
  // phone must not be enough to point it elsewhere. A new address replaces the old one at once,
  // unconfirmed, and every link sent before (to confirm, or to reset) stops working. JSON only,
  // like deleting the account, since a wrong password counts.

  /** The signed-in person's password hash and address, refusing an account with no password. */
  function emailOwner(req) {
    const stored = db.prepare("SELECT pass_hash, email, email_verified_at FROM users WHERE id = ?").get(req.user.id);
    if (!stored) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (stored.pass_hash === "") throw new HttpError(409, noPasswordEmail(req.user));
    return stored;
  }
  /** Checks the password sent with an address change, counted like a wrong sign-in. */
  async function confirmWithPassword(req, res, stored) {
    const password = String(req.body?.password ?? "");
    const wrong = new HttpError(401, "Wrong password.", { wrong_password: true });
    if (password.length > PASSWORD_MAX) throw wrong; // no account has one longer
    await checkPassword(req, res, req.user.name, password, stored.pass_hash, wrong);
  }

  // Gives or changes the address: { email, password }. The answer is the same whether or not
  // another account has the address confirmed: that is found out after the answer, and then its
  // owner is told by email instead of a link being sent.
  app.put("/api/me/email", jsonOnly, twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    const address = emailAddress(req.body?.email);
    if (!address) throw new HttpError(400, "That is not an email address.");
    if (address === stored.email && stored.email_verified_at) throw new HttpError(409, "That is already this account's confirmed address.");
    checkMailAsk(req, "confirm", req.user.id);
    // Before the password, so a typo in the domain costs no hash (issue #288).
    await refuseDomainWithoutMail(address, "Check the address for a typo.");
    await confirmWithPassword(req, res, stored);
    // Nothing is awaited from here. The caps are asked again, since the hash was awaited and
    // requests sent together all read the count before any of them was counted.
    checkMailAsk(req, "confirm", req.user.id);
    const changed = transaction(() => {
      const result = db.prepare("UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?").run(address, req.user.id);
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ?").run(req.user.id);
      return result.changes;
    });
    if (!changed) throw new HttpError(401, "Please sign in.");
    askMail(req, { kind: "confirm", userId: req.user.id, address });
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));

  // Removes the address: { password }. Every link sent to it stops working.
  app.delete("/api/me/email", jsonOnly, twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    await confirmWithPassword(req, res, stored);
    transaction(() => {
      saveUser(db.prepare("UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = ?").run(req.user.id));
      db.prepare("DELETE FROM mail_tokens WHERE user_id = ?").run(req.user.id);
    });
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));

  // Sends the link for the address waiting to be confirmed again. Takes no password: it can only
  // send to the address already on the account. Links sent before still work until they run out.
  // It awaits a DNS lookup, so it takes two at once per visitor, as the other routes that ask do.
  app.post("/api/me/email/resend", twoAtATime(async (req, res) => {
    const stored = emailOwner(req);
    if (!stored.email || stored.email_verified_at) throw new HttpError(409, "There is no address waiting to be confirmed.");
    checkMailAsk(req, "confirm", req.user.id);
    // An address kept before domains were checked, or whose domain has since stopped taking mail
    // (issue #288). Should the address change meanwhile, the tick sends nothing for this ask.
    await refuseDomainWithoutMail(stored.email, "Change the address in Settings.");
    checkMailAsk(req, "confirm", req.user.id); // again: the lookup was awaited, and nothing is from here
    askMail(req, { kind: "confirm", userId: req.user.id, address: stored.email });
    res.json({ ok: true });
  }));

  // Changes the account's name (#336): { name, password }, the password only for an account that has
  // one. Held to what a name at sign-up is held to: accountName (400), free (409), and a taken name is
  // a failed try against the visitor. An account with a password confirms with it, as for its email
  // address: the name is half of its sign-in, and a session left open on someone else's phone must not
  // be enough to change it. The password is checked before the name is looked up, so without it the
  // answers tell nothing about other accounts. Then each try that reaches the name, free or taken, takes
  // one of the account's renamesPerDay places for the UTC day: without it, a free name cost nothing, so
  // one account could test thousands of names a minute for the few that have accounts, where sign-up
  // lets one visitor test 3 a day (the review of #354). The count is the account's alone, in
  // rename_days, as the photo downloads' is in export_days, and never touches the throttle.
  // Sessions are untouched (they are the account's, not the name's); sign-in takes the new name from
  // now on, and the old one is free for anyone. Let through on a full database
  // (docs/limits-and-storage.md). JSON only, as a wrong password counts.
  app.put("/api/me/name", jsonOnly, twoAtATime(async (req, res) => {
    const address = checkThrottle(req);
    const name = accountName(parse(z.object({ name: Name }), req.body).name);
    const stored = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(req.user.id);
    if (!stored) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (stored.pass_hash !== "") await confirmWithPassword(req, res, stored);
    // Nothing is awaited from here to the update, so two requests cannot both take the last place, or
    // both pass for one name.
    const day = utcToday();
    db.prepare("DELETE FROM rename_days WHERE user_id = ? AND utc_day < ?").run(req.user.id, day);
    const counted = db.prepare(
      `INSERT INTO rename_days (user_id, utc_day, n) VALUES (?, ?, 1)
       ON CONFLICT (user_id, utc_day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
    ).get(req.user.id, day, limits.renamesPerDay);
    if (!counted) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((Date.parse(`${day}T00:00:00Z`) + 86_400_000 - now()) / 1000))));
      throw new HttpError(429, `You have tried to change your name ${many(limits.renamesPerDay)} times today, which is the most for one day. You can try again after 00:00 UTC.`);
    }
    // The account's own name, in other capitals, is not taken.
    if (db.prepare("SELECT 1 FROM users WHERE name = ? AND id != ?").get(name, req.user.id)) {
      throttle.addressFailed(address);
      throw new HttpError(409, "That name is taken.");
    }
    saveUser(db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name, req.user.id));
    res.json({ user: publicUser(userById(db, req.user.id)) });
  }));

  app.put("/api/me", (req, res) => {
    const { calorie_goal } = parse(z.object({ calorie_goal: z.number().int().min(500).max(10000) }), req.body);
    saveUser(db.prepare("UPDATE users SET calorie_goal = ? WHERE id = ?").run(calorie_goal, req.user.id));
    res.json({ user: { ...publicUser(req.user), calorie_goal } });
  });

  // The person's own daily protein goal, or null to go back to the default (1 g per pound of goal
  // weight, worked out by proteinGoal). It only updates the users row, so it still works when the
  // database is full. 2000 is above the biggest default (a 1,500 lb goal weight).
  app.put("/api/protein-goal", (req, res) => {
    const { protein_goal_g } = parse(
      z.object({ protein_goal_g: z.number().int().min(PROTEIN_GOAL_MIN).max(PROTEIN_GOAL_MAX).nullable() }).strict(),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET protein_goal_g = ? WHERE id = ?").run(protein_goal_g, req.user.id));
    res.json({ user: publicUser({ ...req.user, protein_goal_g }) });
  });

  // Deletes the signed-in person's account, confirmed with their password: { password }. JSON
  // only, like sign-in, since a wrong password here is counted the same way.
  app.delete("/api/me", jsonOnly, twoAtATime(async (req, res) => {
    if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
    const { pass_hash } = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(req.user.id) ?? {};
    if (pass_hash == null) throw new HttpError(401, "Please sign in."); // deleted a moment ago
    if (pass_hash === "") throw new HttpError(409, `This account has no password. Confirm with ${providerOf(req.user)} instead.`);
    const password = String(req.body?.password ?? "");
    // The page tells this 401 from one for a session that has ended by wrong_password.
    const wrong = new HttpError(401, "Wrong password.", { wrong_password: true });
    // No account has a longer password, so it is refused before it is counted or hashed.
    if (password.length > PASSWORD_MAX) throw wrong;
    await checkPassword(req, res, req.user.name, password, pass_hash, wrong);
    // Nothing is awaited from here to the delete. The role is asked again, after the hash.
    if (userById(db, req.user.id)?.role === "admin") throw new HttpError(409, ADMIN_STAYS);
    deleteAccount(req.user.id);
    signOutBrowser(req, res);
    res.json({ ok: true });
  }));

  // Deleting an account that has no password and a linked Apple account, from the iPhone app (#51):
  // confirmed by a fresh Apple sign-in to that same Apple account. What the Google deletion proves
  // (the person can sign in to the linked account at the provider now, in the session that asked),
  // with a nonce bound to the session's mark in place of the flow cookie's `del`. The app asks for
  // the nonce, has Apple's sheet sign the person in again with nonceClaim(nonce), and sends
  // { identity_token, nonce }. A password account confirms with its password (DELETE /api/me).
  if (apple) {
    app.post("/api/me/delete/apple/nonce", appOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: appleNonces.issue("delete", sessionMark(req, secureCookies)), expires_in: appleNonces.seconds });
    });
    app.post("/api/me/delete/apple", appOnly, jsonOnly, async (req, res) => {
      if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      if (req.user.has_password) throw new HttpError(409, "This account has a password. Confirm with your password instead.");
      const linked = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'apple'").get(req.user.id);
      if (!linked) throw new HttpError(409, "This account has no Apple account linked to it.");
      const address = checkThrottle(req);
      const who = await appleIdentity(req, address, "delete", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the delete. The session, the role and the link are asked
      // again, after Apple's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      if (user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      const still = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'apple'").get(user.id);
      // Another Apple account that signed in fine is not a made-up token: not counted, as for Google.
      if (!still || !safeEqual(still.subject, who.subject)) {
        throw new HttpError(403, "That is not the Apple account linked to this one. Nothing was deleted.", { wrong_account: true });
      }
      deleteAccount(user.id);
      signOutBrowser(req, res);
      res.json({ ok: true });
    });
  }

  // Google from the iPhone app's Settings (#351): linking, and deleting an account that has no
  // password. Each takes a fresh Google sign-in with a nonce bound to the session that asked, as
  // Apple's deletion does; the website does the same through /auth/google/link and /auth/google/delete
  // with its flow cookie. Unlinking is DELETE /api/me/google, above, for the page and the app alike.
  if (googleApp) {
    // A nonce for linking, bound to this session; nothing is stored and no body is read.
    app.post("/api/me/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("link", sessionMark(req, secureCookies)), expires_in: googleNonces.seconds });
    });
    // { id_token, nonce }: links that Google account to this one, with the website's rules: a Google
    // account opens at most one account, and an account has at most one Google account.
    app.post("/api/me/google", googleAppOnly, jsonOnly, async (req, res) => {
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "link", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the insert. The session is asked again, after Google's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      const owner = db.prepare("SELECT user_id FROM identities WHERE provider = 'google' AND subject = ?").get(who.subject);
      // A good sign-in to a Google account that cannot be linked is not a made-up token: not counted.
      if (owner && owner.user_id !== user.id) {
        throw new HttpError(409, "That Google account already opens a different account here, so it was not linked.");
      }
      if (!owner) {
        if (user.google_email != null) throw new HttpError(409, "A Google account is already linked. Unlink it first to link another.");
        db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', ?, ?, ?)").run(who.subject, user.id, who.email);
      }
      res.json({ user: publicUser(userById(db, user.id)) });
    });

    app.post("/api/me/delete/google/nonce", googleAppOnly, (req, res) => {
      checkThrottle(req);
      res.json({ nonce: googleNonces.issue("delete", sessionMark(req, secureCookies)), expires_in: googleNonces.seconds });
    });
    // { id_token, nonce }: deletes an account that has no password and a linked Google account, once
    // the person has signed in again to that same Google account. What /auth/google/delete proves on
    // the website, no more: Google cannot be made to ask for the password again (#112).
    app.post("/api/me/delete/google", googleAppOnly, jsonOnly, async (req, res) => {
      if (req.user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      if (req.user.has_password) throw new HttpError(409, "This account has a password. Confirm with your password instead.");
      const linked = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'google'").get(req.user.id);
      if (!linked) throw new HttpError(409, "This account has no Google account linked to it.");
      const address = checkThrottle(req);
      const who = await googleAppIdentity(req, address, "delete", sessionMark(req, secureCookies));
      // Nothing is awaited from here to the delete. The session, the role and the link are asked
      // again, after Google's keys may have been fetched.
      const user = currentUser(db, req, secureCookies);
      if (user?.id !== req.user.id) throw new HttpError(401, "Please sign in.");
      if (user.role === "admin") throw new HttpError(409, ADMIN_STAYS);
      const still = db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'google'").get(user.id);
      // Another Google account that signed in fine is not a made-up token: not counted, as on the website.
      if (!still || !safeEqual(still.subject, who.subject)) {
        throw new HttpError(403, "That is not the Google account linked to this one. Nothing was deleted.", { wrong_account: true });
      }
      deleteAccount(user.id);
      signOutBrowser(req, res);
      res.json({ ok: true });
    });
  }

  app.put("/api/plan", (req, res) => {
    const plan = parse(Plan, req.body);
    const age = ageOn(plan.birth_date, plan.start_day);
    if (!(age >= ADULT_AGE && age < 120)) {
      throw new HttpError(400, `The calculated goal is for adults (${ADULT_AGE} and over). Use a fixed goal instead.`);
    }
    if (plan.goal_day) plan.pace_pct = paceForGoalDay(plan, allWeights(req.user.id));
    saveUser(db.prepare(
      `UPDATE users SET sex = ?, birth_date = ?, height_in = ?, activity = ?, pace_pct = ?,
                        goal_weight_lb = ?, goal_day = ?, plan_start_day = ? WHERE id = ?`,
    ).run(
      plan.sex, plan.birth_date, plan.height_in, plan.activity, plan.pace_pct,
      plan.goal_weight_lb, plan.goal_day, plan.start_day, req.user.id,
    ));
    const { start_day, ...saved } = plan;
    res.json({ user: publicUser({ ...req.user, ...saved, plan_start_day: start_day }) });
  });

  // Back to the fixed goal. The other answers are kept, so turning the plan on again is quick.
  app.delete("/api/plan", (req, res) => {
    saveUser(db.prepare("UPDATE users SET plan_start_day = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, plan_start_day: null }) });
  });

  function allWeights(userId) {
    return db.prepare("SELECT day, weight_lb FROM weights WHERE user_id = ? ORDER BY day DESC").all(userId);
  }

  // The pace that takes the goal line from the weight the plan starts at to the goal weight
  // on goal_day. It is worked out once, here, from the weigh-ins as they are when the plan
  // is saved.
  function paceForGoalDay(plan, weights) {
    if (plan.goal_weight_lb == null) throw new HttpError(400, "Give a goal weight to reach by that date.");
    const days = dayNumber(plan.goal_day) - dayNumber(plan.start_day);
    if (days <= 0) throw new HttpError(400, "The date to reach your goal weight must be after the plan starts.");
    const startLb = weightOn(weights, plan.start_day);
    if (startLb == null) {
      throw new HttpError(400, "Log your weight on the Weight tab first, so the pace can be worked out.");
    }
    if (plan.goal_weight_lb >= startLb) {
      throw new HttpError(400, `Your goal weight must be below the ${Math.round(startLb * 10) / 10} lb the plan starts at.`);
    }
    const pace = paceToReach(startLb, plan.goal_weight_lb, days);
    if (pace > MAX_PACE_PCT + 1e-9) {
      const soonest = dayAfter(plan.start_day, fewestDaysToReach(startLb, plan.goal_weight_lb));
      throw new HttpError(
        400,
        `That date needs ${pace.toFixed(2)}% a week, and the fastest safe pace is ${MAX_PACE_PCT}%. The soonest date is ${soonest}.`,
      );
    }
    return Math.min(pace, MAX_PACE_PCT);
  }

  app.post("/api/analyze", async (req, res) => {
    const { image, note, weight_g } = parse(EstimateRequest, req.body);
    const mediaType = image ? image.slice(5, image.indexOf(";")) : null;
    const base64 = image ? image.slice(image.indexOf(",") + 1) : null;
    if (base64 && base64.length > MAX_IMAGE_BASE64) throw new HttpError(413, "That photo is too large.");

    const input = { mediaType, base64, note, weightG: weight_g == null ? null : Math.round(weight_g * 100) / 100 };
    const what = `estimate photo=${Boolean(base64)}`;
    const others = req.user.role === "admin" ? compareAnalyzers : [];
    if (!others.length) {
      const { estimate } = await aiCall(req, what, "Enter the meal by hand.", analyze, input);
      return res.json({ estimate });
    }

    // An admin's meal goes to every model at once. It counts as one call toward the cap; the
    // other models' calls are recorded for what they cost. The usual model's answer is the
    // estimate, exactly as for anyone else, and its failure is the request's failure.
    const call = startAiCall(req, "Enter the meal by hand.");
    let main, rest;
    try {
      [main, ...rest] = await Promise.all(
        [{ model: aiModel, analyze }, ...others].map((m) => timedEstimate(m, input)),
      );
      // A model whose answer failed but was paid for is recorded too.
      const failed = (r) => (r.error ? " failed" : "");
      if (main.usage) recordUsage(req, `${what}${failed(main)}`, main.usage, call);
      for (const r of rest) {
        if (r.usage) recordUsage(req, `${what} compare=${r.model}${failed(r)}`, r.usage, extraAiCall(req));
      }
      // Gives the capped place back even if another model's answer was billed (kept as an extra row).
      if (main.thrown?.unanswered && !main.usage) giveBack(call);
      else if (main.thrown && !main.usage) finish(call);
    } finally {
      ended(call);
    }
    if (main.thrown) throw main.thrown;
    res.json({ estimate: main.estimate, comparison: saveComparison(req.user.id, input, [main, ...rest]) });
  });

  /** One model's estimate with how long it took. A failure is a result too, never a throw. */
  async function timedEstimate({ model, analyze: ask }, input) {
    const started = Date.now();
    try {
      const { estimate, usage } = await ask(input);
      return { model, ms: Date.now() - started, estimate, usage };
    } catch (err) {
      if (!(err instanceof AnalyzeError)) console.error(`compare ${model}:`, err);
      const error = err instanceof AnalyzeError ? err.message : "The AI had a problem.";
      // usage is there when the API answered: the call was billed although it failed.
      return { model, ms: Date.now() - started, error, thrown: err, usage: err?.usage };
    }
  }

  /** Keeps every model's answer, and returns them as the person is shown them. */
  function saveComparison(userId, { base64, note, weightG }, results) {
    return transaction(() => {
      const id = db
        .prepare("INSERT INTO comparisons (user_id, has_photo, note, weight_g) VALUES (?, ?, ?, ?)")
        .run(userId, base64 ? 1 : 0, note, weightG).lastInsertRowid;
      const insert = db.prepare(
        `INSERT INTO comparison_results (comparison_id, model, answered_by, ms, input_tokens, output_tokens, estimate, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of results) {
        insert.run(
          id, r.model, r.usage?.model ?? null, r.ms, r.usage?.input_tokens ?? null, r.usage?.output_tokens ?? null,
          r.estimate ? JSON.stringify(r.estimate) : null, r.error ?? null,
        );
      }
      return {
        id,
        results: results.map((r) =>
          r.error
            ? { model: r.model, ms: r.ms, error: r.error }
            : {
                model: r.model, answered_by: r.usage.model, ms: r.ms,
                input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens,
                cost_usd: costUsd(r.usage.model, r.usage.input_tokens, r.usage.output_tokens),
                estimate: r.estimate,
              },
        ),
      };
    });
  }

  // The calories and macros in 100 g of a named food, for working out how much of it fits in
  // the calories left. It is a Claude call like an estimate, so it counts toward the same cap.
  // The person's AI lookups are saved (issue #251; server/lookups.js): text that matches a saved
  // one (lookupKey) is answered from it, with no call and nothing in ai_calls, so over the cap
  // too. `saved` is the entry as the list shows it, null when nothing was saved (not a food, or a
  // full database, which still gets the answer); `reused` says no AI was asked.
  const lookups = makeSavedLookups({ db, max: limits.lookups, now, transaction });
  const NOT_SAVED = "That lookup is no longer saved.";
  /** A saved lookup's id from the address; anything else, and anyone else's, is "not saved". */
  const lookupId = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(404, NOT_SAVED);
    return id;
  };
  app.post("/api/foods/lookup", async (req, res) => {
    const { food: asked } = parse(z.object({ food: z.string().trim().min(1, "Name a food.").max(200) }), req.body);
    const reused = lookups.reuse(req.user.id, asked);
    if (reused) {
      console.log(`food lookup reused: user=${req.user.id}`);
      return res.json({ food: reused.food, saved: reused.entry, reused: true });
    }
    const { food } = await aiCall(req, "food lookup", "Enter the calories from the label.", lookupFood, { food: asked });
    // A new row: not on a full database (the answer is still given), checked in the same step as the insert.
    const saved = food.is_food && !storage.full() ? lookups.save(req.user.id, asked, food) : null;
    res.json({ food, saved, reused: false });
  });
  // The person's saved lookups, newest first, and how many are kept.
  app.get("/api/foods/lookups", (req, res) => {
    res.json({ lookups: lookups.list(req.user.id), max: limits.lookups });
  });
  // A saved lookup tapped in the list: its answer, with no AI call.
  app.post("/api/foods/lookups/:id/use", (req, res) => {
    const used = lookups.use(req.user.id, lookupId(req));
    if (!used) throw new HttpError(404, NOT_SAVED);
    console.log(`food lookup reused: user=${req.user.id} from the list`);
    res.json({ food: used.food, saved: used.entry, reused: true });
  });
  // "Ask again": a real lookup of the saved text, held to the cap like any; a food it gives
  // replaces the saved answer (an update, so a full database takes it too).
  app.post("/api/foods/lookups/:id/ask", async (req, res) => {
    const id = lookupId(req);
    const text = lookups.text(req.user.id, id);
    if (text === null) throw new HttpError(404, NOT_SAVED);
    const { food } = await aiCall(req, "food lookup again", "Enter the calories from the label.", lookupFood, { food: text });
    const saved = food.is_food ? lookups.replace(req.user.id, id, food) : lookups.entry(req.user.id, id);
    res.json({ food, saved, reused: false });
  });
  app.delete("/api/foods/lookups/:id", (req, res) => {
    if (!lookups.remove(req.user.id, lookupId(req))) throw new HttpError(404, NOT_SAVED);
    res.json({ ok: true });
  });

  // Packaged foods by barcode. Whose numbers are used, in order: this person's own row; the
  // catalogue row cached from an outside database; the outside databases themselves (a hit
  // is cached as a catalogue row); and only then the newest row another person read from a
  // label. So one account's entry can never override an outside database's or another
  // person's own, and a stranger's label entry is only used when nothing else exists.
  // Another person's corrections ('edit') are never shown to anyone else. A number a store
  // made up for itself (storeBarcode, issue #99) can be another food in another store, so for
  // one only the person's own row is used: a weighed one is never looked up, and for any other
  // the outside databases' answer is only put to the person as a question (see `offers`).
  // Open Food Facts' products are cached in off_products, apart from people's own entries, and
  // USDA's as catalogue rows of products; a person's own row records in `origin` the food database
  // its numbers began as (issue #120, Josh's decision; see keepOffApart in db.js).
  const PRODUCT_COLUMNS =
    "barcode, user_id, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, source, origin";
  const productValues = (gtin, userId, p, origin = null) => [
    gtin, userId, p.name, p.brand, p.kcal_100g, p.protein_100g, p.carbs_100g, p.fat_100g,
    p.serving_g, p.serving_text, p.unit, p.source, origin,
  ];
  const OFF_COLUMNS = "barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit";
  // This person's guess at the serving size of a product that has none (issue #213): undefined
  // when it has one, or the guess was never asked for; null when the AI was asked and had no
  // answer. Never another person's: the table is read by user id only.
  // A guess is kept; a refusal (the model declined, or its answer was out of range) is remembered
  // for `refusalDays`, then asked again.
  const guessFor = (row, userId) => {
    if (row.serving_g !== null || !userId) return undefined;
    const g = db.prepare("SELECT serving_g, serving_text, utc_day FROM serving_guesses WHERE user_id = ? AND barcode = ?").get(userId, row.barcode);
    if (!g) return undefined;
    if (g.serving_g === null) {
      const oldest = new Date(now() - limits.servingRefusalDays * 86_400_000).toISOString().slice(0, 10);
      return g.utc_day >= oldest ? null : undefined;
    }
    return { serving_g: g.serving_g, serving_text: g.serving_text };
  };
  const productOut = (row, userId) => {
    const guess = guessFor(row, userId);
    return {
      ...productFields(row, userId),
      // `serving_guess` is the guess; `guess_asked` says the AI has been asked, so the page does not ask again.
      ...(guess === undefined ? {} : { guess_asked: true, serving_guess: guess }),
    };
  };
  const productFields = (row, userId) => ({
    barcode: displayBarcode(row.barcode),
    name: row.name,
    brand: row.brand,
    kcal_100g: row.kcal_100g,
    protein_100g: row.protein_100g,
    carbs_100g: row.carbs_100g,
    fat_100g: row.fat_100g,
    serving_g: row.serving_g,
    serving_text: row.serving_text,
    unit: row.unit,
    source: row.source,
    origin: row.origin ?? undefined, // the database a person's own numbers began as (issue #120); left out when none
    mine: row.user_id === userId,
    store_barcode: storeBarcode(row.barcode) ?? undefined, // undefined is left out of the JSON
  });
  const ownProduct = (gtin, userId) =>
    db.prepare("SELECT * FROM products WHERE barcode = ? AND user_id = ?").get(gtin, userId);
  // The shared row for a barcode: Open Food Facts' (off_products), else the one in products, which
  // is USDA's. The code before issue #120 cannot see off_products and caches Open Food Facts' answers
  // in products; it runs beside this during a deploy, and alone after a rollback. Its row is read
  // too, until the next start moves it (keepOffApart). The GET caches a row only where neither
  // table has the barcode; should both have it, off_products is read, as Open Food Facts is asked first.
  const catalogueProduct = (gtin) =>
    db.prepare(`SELECT ${OFF_COLUMNS}, NULL AS user_id, 'off' AS source FROM off_products WHERE barcode = ?`).get(gtin) ??
    db.prepare("SELECT * FROM products WHERE barcode = ? AND user_id IS NULL").get(gtin);

  /**
   * Where a correction's numbers began (issue #120): the food database whose product the person
   * corrected, or null. The product screen shows their own row first, so a correction of it began
   * where that row did; else the shared row (never shown for a store's own number), so a correction
   * began at its database; else another person's label, which is no database.
   */
  const correctionOrigin = (gtin, userId) => {
    const own = ownProduct(gtin, userId);
    if (own) return own.origin;
    return storeBarcode(gtin) ? null : (catalogueProduct(gtin)?.source ?? null);
  };

  /**
   * Saves numbers per 100 g as this person's own row for a barcode, replacing theirs; a new
   * barcode past the limit is refused. The one place an own row is saved. A database answer
   * still waiting for their "Yes" goes with it, so an old screen can never replace what they saved.
   * `origin` is the food database the numbers began as, or null (issue #120).
   */
  function saveOwnProduct(gtin, userId, product, origin) {
    if (!ownProduct(gtin, userId)) {
      refuseWhenFull(); // a new row, on a full database (issue #93); one's own numbers can still be changed
      const saved = db.prepare("SELECT COUNT(*) AS n FROM products WHERE user_id = ?").get(userId).n;
      if (saved >= limits.products) {
        throw new HttpError(429, `You have saved your own numbers for ${many(limits.products)} products, the most an account can.`);
      }
    }
    db.prepare(
      `INSERT INTO products (${PRODUCT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (barcode, COALESCE(user_id, 0)) DO UPDATE SET
         name = excluded.name, brand = excluded.brand, kcal_100g = excluded.kcal_100g,
         protein_100g = excluded.protein_100g, carbs_100g = excluded.carbs_100g, fat_100g = excluded.fat_100g,
         serving_g = excluded.serving_g, serving_text = excluded.serving_text, unit = excluded.unit,
         source = excluded.source, origin = excluded.origin`,
    ).run(...productValues(gtin, userId, product, origin));
    offers.delete(`${userId} ${gtin}`);
    // Their own serving replaces the AI's guess at it (issue #213).
    if (product.serving_g > 0) db.prepare("DELETE FROM serving_guesses WHERE user_id = ? AND barcode = ?").run(userId, gtin);
  }

  // Why a barcode a store made up for itself (storeBarcode) was not found, by its kind.
  const storeMiss = (store) =>
    new HttpError(
      404,
      store === "weighed"
        ? "In the US and Canada, a barcode that starts with 2 is printed by the store on food it weighs and labels " +
          "itself. It holds the store's own number for the food and the price of this one package, so no food " +
          "database can know it."
        : "No food database knows this barcode. It looks like a store's own number for the food rather than the " +
          "maker's, and another store can use the same number for something else.",
      { store_barcode: store },
    );

  // An outside database's answer for a store's own number, waiting for the person to say it is
  // their food (POST .../keep). It is held here, by person and barcode, with an id the question
  // carries, and never cached as a catalogue row, because another store can use the same number
  // for another food. A new scan of the barcode replaces it with a new id, so "Yes" on an older
  // screen cannot save an answer the person never saw. In memory, so a restart forgets them.
  // Each one is made only by a lookup that really went out and was counted against the limits,
  // so there are at most `outsidePerDay` per person and `outsideAllPerMinute` a minute in all
  // (360 in half an hour, at 12); expired ones are swept, oldest first, whenever one is added,
  // and past `limits.pendingAnswers` (reachable only by a lookup exempt from the limits, the
  // FAKE_AI one) the oldest go first.
  const offers = new Map(); // `${userId} ${gtin}` -> { id, product, at }, oldest first
  app.locals.pendingAnswers = () => offers.size; // for the tests
  /** Holds a database's answer for this person's "Yes", and answers its id. */
  function offer(userId, gtin, product) {
    const t = now();
    for (const [key, o] of offers) {
      if (t - o.at < limits.pendingAnswerMs && offers.size < limits.pendingAnswers) break;
      offers.delete(key);
    }
    const key = `${userId} ${gtin}`;
    const id = crypto.randomUUID();
    offers.delete(key); // so that the map stays oldest first
    offers.set(key, { id, product, at: t });
    return id;
  }

  // Barcodes the outside databases do not know are remembered for `limits.outsideMissMs`, by
  // the app's clock, so the same unknown barcode is not asked about again. Only a miss both
  // sources really answered is kept: a failure or a source being left alone is not one.
  const rememberedMiss = (gtin) => {
    const at = db.prepare("SELECT checked_at FROM outside_misses WHERE barcode = ?").get(gtin)?.checked_at;
    return at !== undefined && now() - at < limits.outsideMissMs;
  };
  const rememberMiss = (gtin) => {
    db.prepare("DELETE FROM outside_misses WHERE checked_at <= ?").run(now() - limits.outsideMissMs);
    db.prepare("INSERT INTO outside_misses (barcode, checked_at) VALUES (?, ?) ON CONFLICT (barcode) DO UPDATE SET checked_at = excluded.checked_at").run(gtin, now());
  };

  // Outside lookups sent, by when, in memory (so a restart forgets them): one list per account
  // (24 hours), one per visitor (the key sign-in counts failures by; a minute), and one for the
  // whole server (a minute). First come, first served (see "Limits on lookups sent" in
  // docs/barcodes-and-food-data.md).
  const outsideByUser = new Map();
  const outsideByVisitor = new Map();
  let outsideAll = [];
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const within = (list, t, span) => list.filter((at) => t - at < span);
  app.locals.outsideCounters = () => ({ accounts: outsideByUser.size, visitors: outsideByVisitor.size }); // for the tests
  const notAnswering = () =>
    new HttpError(503, "The food databases are not answering right now. Photograph the nutrition label instead, or try again in a few minutes.", { label: true });
  /** The error to refuse with if this account and visitor may not make an outside lookup now, else null. Counts nothing. */
  const outsideRefusal = (userId, visitor) => {
    if (lookupBarcode.free) return null;
    const t = now();
    const mine = within(outsideByUser.get(userId) ?? [], t, DAY);
    if (mine.length >= limits.outsidePerDay) {
      return new HttpError(429, `You have used all ${many(limits.outsidePerDay)} barcode lookups for the last 24 hours. Photograph the nutrition label instead.`, { label: true });
    }
    if (within(mine, t, MINUTE).length >= limits.outsidePerMinute) {
      return new HttpError(429, "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.", { label: true });
    }
    if (within(outsideByVisitor.get(visitor) ?? [], t, MINUTE).length >= limits.outsideVisitorPerMinute) {
      return new HttpError(429, "A lot of barcodes have been looked up from your network this minute. Wait a minute, or photograph the nutrition label instead.", { label: true });
    }
    outsideAll = within(outsideAll, t, MINUTE);
    if (outsideAll.length >= limits.outsideAllPerMinute) {
      return new HttpError(503, "Everyone is looking up barcodes right now. Try again in a minute, or photograph the nutrition label instead.", { label: true });
    }
    return null;
  };
  /** Counts a lookup that is about to be sent, and forgets every account and visitor with nothing left in its window. */
  const outsideReserve = (userId, visitor) => {
    if (lookupBarcode.free) return;
    const t = now();
    outsideByUser.set(userId, [...within(outsideByUser.get(userId) ?? [], t, DAY), t]);
    outsideByVisitor.set(visitor, [...within(outsideByVisitor.get(visitor) ?? [], t, MINUTE), t]);
    outsideAll.push(t);
    for (const [map, span] of [[outsideByUser, DAY], [outsideByVisitor, MINUTE]]) {
      if (map.size > limits.outsideSweepAt) for (const [id, list] of map) if (!list.some((at) => t - at < span)) map.delete(id);
    }
  };

  app.get("/api/foods/barcode/:code", async (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    // A weighed number is never looked up, so it never meets the limits or the miss memory.
    const store = storeBarcode(gtin);
    if (store === "weighed") {
      const own = ownProduct(gtin, req.user.id);
      if (!own) throw storeMiss(store);
      return res.json({ product: productOut(own, req.user.id) });
    }
    // A catalogue row for a store's own number is never used, even one cached before #99.
    let row = ownProduct(gtin, req.user.id) ?? (store ? undefined : catalogueProduct(gtin));
    // The outside step. A limit is answered first, a remembered miss or not, so that a person
    // at a limit cannot use the miss memory to ask other people's questions for free. Why the
    // databases could not settle it is kept in `outsideProblem`. Another person's label read is
    // returned only once the databases clearly said "not here" (`settled`), never in place of
    // an answer they were not asked for, could not give or were not allowed to be asked.
    let outsideProblem = null;
    let settled = false;
    let justLookedUp = false; // this very request already asked the databases, USDA for a serving included
    if (!row) {
      const visitor = clientAddress(req).key;
      outsideProblem = outsideRefusal(req.user.id, visitor);
      if (!outsideProblem && rememberedMiss(gtin)) settled = true;
      else if (!outsideProblem && lookupBarcode.available?.() === false) outsideProblem = notAnswering();
      else if (!outsideProblem) {
        const outcome = {};
        outsideReserve(req.user.id, visitor); // nothing awaited between the check and this; the lookup sends at least one request, as `available()` was true
        const found = await lookupBarcode(gtin, outcome);
        if (found && store) {
          // Never cached or remembered: each person's first scan of it is a lookup of their own.
          const id = offer(req.user.id, gtin, found);
          return res.json({ question: productOut({ ...found, barcode: gtin, user_id: null }, req.user.id), offer: id });
        }
        if (found) {
          // Another request may have cached it while this one waited, perhaps from the other
          // database; theirs stands. Nothing is awaited between this read and the insert, but
          // another process (two overlap during a deploy) can write between them, so the insert
          // gives way to a row already there, and the row read after it is the one that stands.
          row = catalogueProduct(gtin);
          if (!row && found.source === "off") {
            db.prepare(`INSERT INTO off_products (${OFF_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
              gtin, found.name, found.brand, found.kcal_100g, found.protein_100g, found.carbs_100g, found.fat_100g,
              found.serving_g, found.serving_text, found.unit,
            );
          } else if (!row) {
            db.prepare(`INSERT INTO products (${PRODUCT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
              ...productValues(gtin, null, found),
            );
          }
          row ??= catalogueProduct(gtin);
          justLookedUp = true;
          // USDA was asked for the serving Open Food Facts lacks and had none that fits: not again today.
          if (outcome.serving === "nothing") rememberMiss(gtin);
        } else if (outcome.unreliable) {
          outsideProblem = notAnswering();
        } else {
          rememberMiss(gtin);
          settled = true;
        }
      }
    }
    // A catalogue row from Open Food Facts with no serving at all: USDA may have one (issue #212).
    // One more outside lookup, counted against the same limits and held to the same back-off; a
    // limit just leaves the row as it is. A USDA that had nothing is remembered like a miss
    // (`outside_misses`, for `outsideMissMs`); a failure is not, so the next scan tries again.
    // Only the shared row, and only where its serving is still empty, is filled in.
    if (
      row && !justLookedUp && row.user_id === null && !store && row.source === "off" && row.serving_g === null && !row.serving_text &&
      lookupBarcode.borrowServing && lookupBarcode.usdaAvailable?.() && !rememberedMiss(gtin)
    ) {
      const visitor = clientAddress(req).key;
      if (!outsideRefusal(req.user.id, visitor)) {
        outsideReserve(req.user.id, visitor);
        const got = await lookupBarcode.borrowServing(gtin, row);
        if (got.status === "borrowed") {
          // The row is in off_products, or, cached by the code before issue #120, still in products.
          const fill = "SET serving_g = ?, serving_text = CASE WHEN serving_text = '' THEN ? ELSE serving_text END WHERE barcode = ? AND serving_g IS NULL";
          db.prepare(`UPDATE off_products ${fill}`).run(got.serving_g, got.serving_text, gtin);
          db.prepare(`UPDATE products ${fill} AND user_id IS NULL AND source = 'off'`).run(got.serving_g, got.serving_text, gtin);
          row = catalogueProduct(gtin) ?? row;
        } else if (got.status === "nothing") {
          rememberMiss(gtin);
        }
      }
    }
    // A store's own number: never another person's label, and a refusal or failure is said as such.
    if (!row && store) throw outsideProblem ?? storeMiss(store);
    if (!row && settled) {
      row = db
        .prepare(
          `SELECT * FROM products WHERE barcode = ? AND user_id IS NOT NULL AND user_id != ? AND source = 'label'
            ORDER BY id DESC LIMIT 1`,
        )
        .get(gtin, req.user.id);
    }
    if (!row && outsideProblem) throw outsideProblem;
    if (!row) throw new HttpError(404, "No food database knows this barcode. Photograph the nutrition label instead.");
    res.json({ product: productOut(row, req.user.id) });
  });

  // Saves this person's own numbers for a product: what the AI read from a label after they
  // checked it, or their correction of numbers they think are wrong.
  app.put("/api/foods/barcode/:code", (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const product = parse(ProductEdit, req.body);
    // A label is the person's own package; a correction began where the numbers corrected did.
    saveOwnProduct(gtin, req.user.id, product, product.source === "edit" ? correctionOrigin(gtin, req.user.id) : null);
    res.json({ product: productOut(ownProduct(gtin, req.user.id), req.user.id) });
  });

  // "Yes, that is my food": a database's answer for a store's own number, put to this person
  // by the GET above, is saved as their own row. It keeps the database's source, so the
  // product screen still credits it, and nobody else ever sees it. The numbers come from the
  // server's own copy of the answer, never from the request, which names only the answer's id.
  // It never replaces a row the person already has (saved from another screen, say).
  app.post("/api/foods/barcode/:code/keep", (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const { offer: id } = parse(z.object({ offer: z.string().max(100) }), req.body ?? {});
    if (ownProduct(gtin, req.user.id)) {
      throw new HttpError(409, "You already have your own numbers for this barcode, so nothing was changed. Scan it again to use them.");
    }
    const o = offers.get(`${req.user.id} ${gtin}`);
    if (!o || now() - o.at >= limits.pendingAnswerMs) throw new HttpError(409, "That answer is no longer here. Scan the barcode again.");
    if (o.id !== id) throw new HttpError(409, "The food database's answer for this barcode has changed since this screen was shown. Scan it again.");
    saveOwnProduct(gtin, req.user.id, o.product, o.product.source);
    res.json({ product: productOut(ownProduct(gtin, req.user.id), req.user.id) });
  });

  // The AI's guess at the serving size of a scanned product that no food database gives one for
  // (issue #213). The page asks for it once, after it has shown the product, so a scan is never
  // slower for it and a failure leaves the screen as it was. It is a Claude call, refused over the
  // person's daily cap and held to the window for unanswered calls like any other, and recorded
  // in ai_calls, but it is not one of their daily estimates: its row is `extra = 2`. It has its own
  // bound instead, counted from those rows, which are written before the call and never deleted,
  // so every attempt that gets as far as the model counts, answered or not, and nothing the person
  // saves afterwards gives an attempt back (`servingGuessesPerDay`). It is asked only for a product
  // whose facts came from a food database (the shared Open Food Facts or USDA row): a product the
  // person typed or photographed is theirs, and so is its serving. A person with their own row over
  // the shared one is not asked about it. A store's own number is never guessed about. The guess is
  // kept for this person only, in `serving_guesses`; a real serving, or one the person types,
  // takes its place, and nobody else is shown it. The model is given the product's name, brand and
  // calories, which anyone can edit in the databases, as data (`analyze.js`).
  const guessing = new Set(); // "user barcode" while its call is under way: one call at a time for each
  app.post("/api/foods/barcode/:code/serving-guess", async (req, res) => {
    const gtin = parse(Barcode, req.params.code);
    const userId = req.user.id;
    if (storeBarcode(gtin)) {
      throw new HttpError(409, "A store's own barcode number can be another food in another store, so the AI is not asked about it.");
    }
    const own = ownProduct(gtin, userId);
    const row = own ?? catalogueProduct(gtin);
    if (!row) throw new HttpError(404, "No food database knows this barcode.");
    const out = () => res.json({ product: productOut(row, userId) });
    if (!guessServing || own || row.serving_g !== null) return out();
    if (guessFor(row, userId) !== undefined) return out();
    const key = `${userId} ${gtin}`;
    if (guessing.has(key)) return out(); // already being asked: this screen asks again, or shows the answer, later
    const day = utcToday();
    const asked = db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND utc_day = ? AND extra = 2").get(userId, day).n;
    if (asked >= limits.servingGuessesPerDay) {
      throw new HttpError(429, `You have asked the AI for ${many(limits.servingGuessesPerDay)} serving sizes today, the most for one day.`);
    }
    const kept = db
      .prepare(
        `SELECT COUNT(*) AS n FROM serving_guesses g WHERE g.user_id = ? AND NOT EXISTS
           (SELECT 1 FROM products p WHERE p.barcode = g.barcode AND (p.user_id IS NULL OR p.user_id = g.user_id) AND p.serving_g IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM off_products o WHERE o.barcode = g.barcode AND o.serving_g IS NOT NULL)`,
      )
      .get(userId).n;
    if (kept >= limits.servingGuesses) throw new HttpError(429, "You have as many guessed serving sizes saved as an account can have.");
    refuseWhenFull();
    // Nothing is awaited between the checks above and the row startAiCall writes, so a burst of
    // requests cannot pass the count together, and `guessing` makes one barcode one call.
    guessing.add(key);
    const remember = (guess) =>
      db
        .prepare(
          `INSERT INTO serving_guesses (user_id, barcode, serving_g, serving_text, utc_day) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (user_id, barcode) DO UPDATE SET serving_g = excluded.serving_g,
             serving_text = excluded.serving_text, utc_day = excluded.utc_day, created_at = datetime('now')`,
        )
        .run(userId, row.barcode, guess?.serving_g ?? null, guess?.serving_text ?? "", day);
    try {
      const product = { name: row.name, brand: row.brand, kcalPer100g: row.kcal_100g };
      const call = startAiCall(req, "You can type the serving size instead.", 2, guessServing.worstUsd?.(product));
      const { guess } = await runAiCall(req, "serving guess", call, () => guessServing(product));
      remember(guess); // a number out of range is no guess, and is not asked again for a while
    } catch (err) {
      // The model declining is remembered like an out-of-range answer. A reply that was cut off or
      // could not be read, an error and a timeout are not an answer: a later scan asks again.
      if (err?.status === 422 && err.usage) remember(null);
      throw err;
    } finally {
      guessing.delete(key);
    }
    out();
  });

  // Reads a package's nutrition label from a photo, with an optional photo of the front for
  // the name. It saves nothing: the person checks the numbers, then saves them with the PUT.
  // It is a Claude call, so it counts toward the same daily cap as an estimate.
  app.post("/api/foods/label", async (req, res) => {
    const body = parse(LabelRequest, req.body);
    const split = (dataUrl) => ({
      mediaType: dataUrl.slice(5, dataUrl.indexOf(";")),
      base64: dataUrl.slice(dataUrl.indexOf(",") + 1),
    });
    const label = split(body.label);
    const front = body.front ? split(body.front) : null;
    if ([label, front].some((img) => img && img.base64.length > MAX_IMAGE_BASE64)) {
      throw new HttpError(413, "That photo is too large.");
    }
    const { label: read } = await aiCall(req, `label read front=${Boolean(front)}`, "Enter the label's numbers by hand.", readLabel, { label, front });
    // Per 100 g (or ml) as well, when the label gives the serving's weight to divide by.
    res.json({ label: read, per_100: read.is_label ? per100FromServing(read) : null });
  });

  const utcToday = () => new Date(now()).toISOString().slice(0, 10);

  // ---------- the free AI program (issue #65) ----------
  //
  // Before open sign-up first runs on a database, nothing here applies: everyone has the daily cap
  // (dailyAiLimit), as before. The first start with it on is the launch (ai_program.launched_at):
  // every account but an admin's is given a seat, and from then on, whether sign-up stays open or
  // not, an account without a seat has `free_monthly` free AI uses a UTC month, drawn on a shared
  // monthly budget, and a seat holder has `seat_daily` a UTC day, outside the budget. An admin keeps
  // the daily cap and the comparison and is never in the program. The numbers are ai_program's,
  // read at every use. What counts as a use, and why: docs/ai-calls.md, "The free AI program".
  //
  // Nothing a person without a seat is sent names the seats or the line (#65: they are not
  // advertised): the words a holder is shown come from here, in `ai.note` and `ai.notice` of
  // /api/me, and the admin screen is a module the server sends to an admin only (GET /admin.js).

  /** UTC in the database's own format ("2026-12-06 12:00:00"), from the server's clock. */
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  /** A stamp back to an ISO time, for the page, which shows it in the phone's own time. */
  const isoOf = (s) => new Date(`${s.replace(" ", "T")}Z`).toISOString();
  const monthStart = (ms) => `${new Date(ms).toISOString().slice(0, 7)}-01`;
  /** 00:00 UTC on the 1st of the next month, and the next UTC midnight: when uses come back. */
  const nextMonth = (ms) => {
    const d = new Date(ms);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
  };
  const nextDay = (ms) => new Date((Math.floor(ms / DAY_MS) + 1) * DAY_MS).toISOString();
  const onDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const uses = (n) => `${n} free AI ${n === 1 ? "use" : "uses"}`;

  const program = () => db.prepare("SELECT seat_count, seat_daily, free_monthly, lapse_days, budget_cents, launched_at FROM ai_program WHERE id = 1").get();

  /**
   * The seat this account holds now, or null: its row is not lost, and a meal or weigh-in has been
   * saved within `lapse_days` of now (or the seat is that new). `last` is the later of the two.
   * Exact at every use; seatTick marks a lapsed seat lost within a minute.
   */
  function heldSeat(userId, p, t = now()) {
    const s = db
      .prepare(
        `SELECT s.since, s.how, s.told, MAX(s.since, COALESCE(u.last_saved_at, s.since)) AS last
           FROM seats s JOIN users u ON u.id = s.user_id WHERE s.user_id = ? AND s.lost_at IS NULL`,
      )
      .get(userId);
    return s && s.last > stamp(t - p.lapse_days * DAY_MS) ? s : null;
  }

  // True when the users row `u` may use the AI as far as its email rule goes (aiNeedsEmail): it was
  // not made by open sign-up, or it has a confirmed address or a linked Google or Apple account. A
  // seat goes only to such an account, at the launch, from the line or by hand: one that cannot use
  // the AI would sit unused.
  const MAY_USE_AI = `NOT (u.open_signup IS 1 AND u.email_verified_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.user_id = u.id AND i.provider IN ('google', 'apple')))`;

  // The waiting line (#65): every account but an admin's that holds no seat, has saved a meal or a
  // weigh-in within `lapse_days`, and may use the AI, longest waiting first: from sign-up, or from
  // when it let a seat lapse, so a lapsed holder goes to the back. An account whose seat an admin
  // took is not in it until an admin gives it one again; otherwise the next tick would hand the
  // seat straight back. Parameters: (the lapse cut-off).
  const LINE = `
    SELECT u.id, u.name, COALESCE(s.lost_at, u.created_at) AS waiting_since
      FROM users u LEFT JOIN seats s ON s.user_id = u.id
     WHERE u.role != 'admin' AND (s.user_id IS NULL OR s.lost_how = 'lapsed') AND u.last_saved_at > ? AND ${MAY_USE_AI}
     ORDER BY waiting_since, u.id`;

  /** Gives this account a seat now (`how`: 'launch', 'line' or 'admin'), starting its row over. */
  function giveSeat(userId, how, at) {
    db.prepare(
      `INSERT INTO seats (user_id, since, how, told, warned_at, lost_at, lost_how) VALUES (?, ?, ?, 0, NULL, NULL, NULL)
       ON CONFLICT (user_id) DO UPDATE SET since = excluded.since, how = excluded.how, told = 0, warned_at = NULL, lost_at = NULL, lost_how = NULL`,
    ).run(userId, at, how);
  }

  /**
   * The seats' clock, inside a write transaction its caller holds: an admin's seat is let go (an
   * admin is outside the program), a seat with no meal or weigh-in saved for `lapse_days` is marked
   * lost, and while fewer are held than `seat_count`, the line's first accounts are given one, with
   * no claim step. More may be held than the count (the launch, an admin's hand, a lowered count):
   * nobody is put out. Returns how many seats it marked lapsed and how many it gave: { lapsed, given }.
   * The admin's save of the numbers runs it too, and its `lapsed` is the count that save asks about.
   */
  function tickSeats(t) {
    const at = stamp(t);
    const p = program();
    const cutoff = stamp(t - p.lapse_days * DAY_MS);
    db.prepare("DELETE FROM seats WHERE user_id IN (SELECT id FROM users WHERE role = 'admin')").run();
    const lapsed = db
      .prepare(
        `UPDATE seats SET lost_at = ?, lost_how = 'lapsed' WHERE lost_at IS NULL
            AND MAX(since, COALESCE((SELECT last_saved_at FROM users WHERE id = seats.user_id), since)) <= ?`,
      )
      .run(at, cutoff).changes;
    const held = db.prepare("SELECT COUNT(*) AS n FROM seats WHERE lost_at IS NULL").get().n;
    const next = held < p.seat_count ? db.prepare(`${LINE} LIMIT ?`).all(cutoff, p.seat_count - held) : [];
    for (const { id } of next) giveSeat(id, "line", at);
    return { lapsed, given: next.length };
  }
  /** The log line for a tick that changed anything, written once its transaction is committed. */
  const tickSaid = ({ lapsed, given }) => {
    if (lapsed || given) console.log(`Free AI program: ${lapsed} seats lapsed, ${given} given from the waiting line.`);
  };

  /**
   * tickSeats in a transaction of its own. Runs at start, every seatTickMs, and after a seat is
   * taken by hand (the save of the numbers runs tickSeats in its own). BEGIN IMMEDIATE, so two
   * processes on the database (a deploy's overlap) cannot both fill the same free seat.
   */
  function seatTick() {
    if (!program().launched_at) return;
    const t = now();
    tickSaid(transaction(() => tickSeats(t), "BEGIN IMMEDIATE"));
  }
  app.locals.seatTick = seatTick;

  /** Counted uses (as the daily cap counts them) that were free uses, this UTC month. */
  const monthUses = (userId, t = now()) =>
    db
      .prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND utc_day >= ? AND free = 1 AND extra IS NULL AND unanswered IS NULL")
      .get(userId, monthStart(t)).n;

  // The cost of free uses that could not be added to ai_spend (recordUsage), counted until the
  // process ends, so the budget still holds them; the admin is told. { month, usd, calls }.
  let unrecorded = { month: "", usd: 0, calls: 0 };
  let lastFault = null; // the last reason the budget could not be counted, so the log says it once

  // The models the app is set to call (each AI function's `models`: CLAUDE_MODEL or the default, the
  // serving guess's Haiku, and the fallbacks the app names for them) that have no price in PRICES.
  // The budget could not count what their calls cost, so free uses stop while there is one (#65). It
  // is known at start and only a change to the app or its settings ends it, so no one answer can
  // stop them. An answer from a model nobody set is counted at the highest prices known instead.
  const unpricedModels = [...new Set([analyze, lookupFood, readLabel, guessServing].flatMap((fn) => fn?.models ?? []))].filter(
    (m) => costUsd(m, 0, 0) === null,
  );
  const one = unpricedModels.length === 1;
  const priceFault = unpricedModels.length
    ? {
        fault:
          `the app is set to call ${unpricedModels.join(", ")}, which ${one ? "has" : "have"} no price in PRICES in server/analyze.js, ` +
          `so what ${one ? "its" : "their"} calls cost cannot be counted`,
        remedy: `Add ${one ? "its price" : "their prices"} there, or set CLAUDE_MODEL to a model that has one, and restart the app.`,
      }
    : null;

  // This process's AI calls still under way: id -> { micro, month }, what each holds of the budget (0
  // for a call that is not free) and the month it holds it in. A free call's cost is known within
  // minutes (or that there is none), so when they are what fills the budget the person is asked to
  // try again shortly, not told the month is spent. When the host stops the process, it waits for
  // them (stopAiCalls, below; #283).
  const inFlight = new Map();

  /**
   * This UTC month's spend on free uses (docs/ai-calls.md, "The free AI program"):
   * - `usd`, from ai_spend (which outlives the account): each model at its price, or at the highest
   *   prices known for one with none (`unpriced` names those, for the admin), 1.1 times that where
   *   the answer did not say it ran under global routing (ai_spend.geo; costAtMostUsd);
   * - `heldCalls` and `heldMicro`, the free calls whose cost is not known, each held at its own worst
   *   case (`reserve_microusd`, in millionths of a dollar): under way, ended with no answer that
   *   came back (a timeout or a connection lost once made, which may have been billed; a process
   *   that stopped mid-call), or answered with counts that cannot be believed (usage_unreadable). A
   *   call none of whose requests left the server, or that the API answered with an error status,
   *   holds nothing (release). A held call is held until the month ends, or until an admin lets it
   *   go (POST /api/admin/held/release): the app never learns what it cost.
   * - `flightMicro`, what the calls still under way in this process hold of `heldMicro`.
   * Or { fault, remedy } when the budget cannot be counted: ai_spend cannot be read, or the app is set
   * to call a model with no price. Free uses stop (fail closed).
   */
  function freeSpend(t = now()) {
    const month = monthStart(t);
    let fault = priceFault;
    let result = null;
    if (!fault) {
      try {
        let usd = unrecorded.month === month ? unrecorded.usd : 0;
        const unpriced = new Set();
        const rows = db
          .prepare(
            "SELECT model, geo, SUM(input_tokens) AS i, SUM(output_tokens) AS o FROM ai_spend WHERE free = 1 AND utc_day >= ? GROUP BY model, geo ORDER BY model, geo",
          )
          .all(month);
        for (const r of rows) {
          if (costUsd(r.model, 0, 0) === null) unpriced.add(r.model ?? "a model the API did not name");
          usd += costAtMostUsd(r.model, r.i ?? 0, r.o ?? 0, r.geo);
        }
        const held = db
          .prepare(
            "SELECT COUNT(*) AS calls, COALESCE(SUM(reserve_microusd), 0) AS micro FROM ai_calls WHERE free = 1 AND input_tokens IS NULL AND reserve_microusd > 0 AND utc_day >= ?",
          )
          .get(month);
        let flightMicro = 0;
        for (const c of inFlight.values()) if (c.month === month) flightMicro += c.micro;
        result = { usd, unpriced: [...unpriced], heldCalls: held.calls, heldMicro: held.micro, flightMicro };
      } catch (err) {
        fault = { fault: `ai_spend could not be read (${err.message})`, remedy: "They start again by themselves once it can be read." };
      }
    }
    if (fault?.fault !== lastFault) {
      // Before the program starts no use is free (only the admin screen reads this then), so nothing is stopped yet.
      if (fault) {
        console.error(
          program().launched_at
            ? `Free AI program: free uses are stopped, because ${fault.fault}.`
            : `Free AI program: not started, so nothing is stopped; once it starts, free uses stop for as long as this lasts: ${fault.fault}.`,
        );
      } else if (lastFault) console.log("Free AI program: the budget can be counted again.");
      lastFault = fault?.fault ?? null;
    }
    return fault ?? result;
  }
  // In millionths of a dollar, so that reserves add up exactly. Out: what was spent and what is held
  // by calls no longer under way reach the budget, until the 1st or an admin lets the holds go. Full:
  // with the calls still under way too, which will soon be counted at what they cost.
  const budgetOut = (spend, p) => spend.usd * 1_000_000 + spend.heldMicro - spend.flightMicro >= p.budget_cents * 10_000;
  const budgetFull = (spend, p) => spend.usd * 1_000_000 + spend.heldMicro >= p.budget_cents * 10_000;

  const FREE_PAUSED = "Free AI uses are stopped for now: the app cannot count what they have cost this month. Try again later.";
  const FREE_BUSY = "Too many free AI requests are under way right now. Try again in a minute.";
  const NO_FREE_USES = "There are no free AI uses right now.";
  const sharedOut = (t) =>
    `This month's free AI uses have run out. They are shared by everyone who uses Snap and Log, and they come back on ${onDate(nextMonth(t))} (midnight UTC).`;
  const monthOut = (p, t) =>
    p.free_monthly === 0
      ? "There are no free AI uses this month."
      : `You have used all ${uses(p.free_monthly)} for this month. They come back on ${onDate(nextMonth(t))} (midnight UTC).`;

  // What a holder is told (#65, #290: an "early-adopter seat", with the terms, never "lifetime"). {date}
  // is put in by the page from `at`, in the phone's own time.
  const seatNotice = (p) =>
    `Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you ${p.seat_daily} AI uses a day, free. ` +
    `You keep it for as long as you save a meal or a weight at least once every ${p.lapse_days} days. After ${p.lapse_days} days ` +
    `with neither, the seat ends and you have ${uses(p.free_monthly)} a month. You keep everything you have logged. Settings shows the date.`;
  const seatNote = (p) =>
    `You hold an early-adopter seat, with ${p.seat_daily} AI uses a day, free. Save a meal or a weight by {date} to keep it.`;
  const seatEndedNote = (p) =>
    `Your early-adopter seat, with ${p.seat_daily} free AI uses a day, ended on {date}. You now have ${uses(p.free_monthly)} a month, and everything you logged is still here.`;

  /**
   * The account's AI uses as the page shows them (issue #65), or null: an admin, and everyone
   * before the program starts, has the daily cap alone, as before. per is "day" for a seat holder
   * and "month" for everyone else; `shared_out` is the budget spent, `paused` the budget unreadable.
   * The page shows `left_text`, or `out_text` once none can be used now, with {date} as
   * `renews_at` in the phone's own time, under `heading` in Settings: the words are the server's,
   * so the page everyone loads says nothing of the seats' uses a day. `note` ({ text, at }) is a
   * line for Settings and `notice` ({ text }) a message to show once.
   */
  function aiAllowance(u) {
    if (u.role === "admin") return null;
    const p = program();
    if (!p.launched_at) return null;
    const t = now();
    const seat = heldSeat(u.id, p, t);
    if (seat) {
      const used = db
        .prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ? AND utc_day = ? AND extra IS NULL AND unanswered IS NULL")
        .get(u.id, utcToday()).n;
      const left = Math.max(0, p.seat_daily - used);
      return {
        per: "day", allowed: p.seat_daily, used, left, renews_at: nextDay(t), shared_out: false, paused: false,
        heading: "AI uses today",
        left_text: `${left} of ${p.seat_daily} AI uses left today.`,
        out_text: p.seat_daily === 0 ? NO_FREE_USES : `You have used all ${p.seat_daily} of today's AI uses. More come on {date}.`,
        note: { text: seatNote(p), at: new Date(Date.parse(isoOf(seat.last)) + p.lapse_days * DAY_MS).toISOString() },
        notice: seat.told ? null : { text: seatNotice(p) },
      };
    }
    const used = monthUses(u.id, t);
    const left = Math.max(0, p.free_monthly - used);
    const spend = freeSpend(t);
    const sharedOut = !spend.fault && budgetOut(spend, p);
    const ended = db.prepare("SELECT lost_at FROM seats WHERE user_id = ? AND lost_at IS NOT NULL").get(u.id);
    return {
      per: "month", allowed: p.free_monthly, used, left, renews_at: nextMonth(t), shared_out: sharedOut, paused: Boolean(spend.fault),
      heading: "Free AI uses this month",
      left_text: `${left} of ${p.free_monthly} free AI uses left this month.`,
      out_text: spend.fault
        ? FREE_PAUSED
        : sharedOut
          ? "This month's free AI uses have run out. They are shared by everyone who uses Snap and Log, and they come back on {date}."
          : p.free_monthly === 0
            ? NO_FREE_USES
            : `You have used all ${p.free_monthly} of this month's free AI uses. They come back on {date}.`,
      note: ended ? { text: seatEndedNote(p), at: isoOf(ended.lost_at) } : null,
      notice: null,
    };
  }

  /** What an admin is told on Today about the free uses' budget, or null: stopped, spent, a model with no price, or not all recorded. */
  function budgetWarning() {
    const p = program();
    if (!p.launched_at) return null;
    const t = now();
    const spend = freeSpend(t);
    if (spend.fault) return `Free AI uses are stopped for every account without a seat, because ${spend.fault}. ${spend.remedy}`;
    const lines = [];
    if (budgetOut(spend, p)) {
      lines.push(`This month's free AI budget is spent ($${spend.usd.toFixed(2)} of $${(p.budget_cents / 100).toFixed(2)}): free uses are stopped for every account without a seat until the 1st (UTC).`);
    }
    if (spend.unpriced.length) {
      lines.push(
        `This month's free uses include calls answered by a model the app has no price for (${spend.unpriced.join(", ")}). They are counted at the highest prices it knows, ` +
          `$${PRICE_CEILING[0].toFixed(2)} a million input tokens and $${PRICE_CEILING[1].toFixed(2)} a million output tokens (1.1 times those unless the answer ran under global routing); ` +
          "add the model's price to PRICES in server/analyze.js.",
      );
    }
    const unread = db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(reserve_microusd), 0) AS micro FROM ai_calls
          WHERE free = 1 AND usage_unreadable = 1 AND input_tokens IS NULL AND reserve_microusd > 0 AND utc_day >= ?`,
      )
      .get(monthStart(t));
    if (unread.calls) {
      const one = unread.calls === 1;
      lines.push(
        `${one ? "1 free AI call this month was" : `${unread.calls} free AI calls this month were`} answered with token counts the app could not read or believe. ` +
          `${one ? "It is" : "Each is"} counted at the most it could have cost ($${(unread.micro / 1_000_000).toFixed(2)} in all) until the month ends or you let go of it; ` +
          "the log names the counts.",
      );
    }
    if (unrecorded.month === monthStart(t) && unrecorded.calls) {
      lines.push(
        `${unrecorded.calls} free AI uses this month (about $${unrecorded.usd.toFixed(2)}) could not be written to ai_spend. ` +
          "The budget counts them only until the app restarts.",
      );
    }
    return lines.length ? lines.join(" ") : null;
  }

  /**
   * The first start with open sign-up on this database: the program starts, and every account but
   * an admin's gets a seat, if it may use the AI (MAY_USE_AI): an account made by open sign-up on a
   * server from before this code, with no confirmed address, waits in the line once it has one.
   */
  if (openSignup) {
    transaction(() => {
      const at = stamp(now());
      if (!db.prepare("UPDATE ai_program SET launched_at = ? WHERE id = 1 AND launched_at IS NULL").run(at).changes) return;
      const seated = db
        .prepare(`INSERT INTO seats (user_id, since, how) SELECT u.id, ?, 'launch' FROM users u WHERE u.role != 'admin' AND ${MAY_USE_AI} ON CONFLICT (user_id) DO NOTHING`)
        .run(at).changes;
      console.log(`Free AI program: started, as sign-up is open; ${seated === 1 ? "the 1 account" : `the ${seated} accounts`} there that may use the AI (admins aside) given a seat each.`);
    }, "BEGIN IMMEDIATE");
  }
  seatTick();
  // Before the program starts, a tick reads only that it has not.
  const seatTimer = setInterval(() => {
    try {
      seatTick();
    } catch (err) {
      console.error(`Free AI program: the seat tick failed: ${err.message}`);
    }
  }, seatTickMs);
  seatTimer.unref();
  app.locals.stopSeats = () => clearInterval(seatTimer);

  // What an account held to the AI's email rule (aiNeedsEmail, issue #65) is told: how to meet it
  // with what this server offers, and what works without the AI meanwhile.
  const WITHOUT_AI = "Until then you can log by barcode, by typing the numbers, or by logging a past meal again.";
  const AI_NEEDS_EMAIL =
    mailOn && google
      ? `The AI needs a confirmed email address or a linked Google account first. In Settings, add your email address and open the link we send to it, or link your Google account. ${WITHOUT_AI}`
      : mailOn
        ? `The AI needs a confirmed email address first. In Settings, add your email address and open the link we send to it. ${WITHOUT_AI}`
        : google
          ? `The AI needs a linked Google account first. In Settings, link your Google account. ${WITHOUT_AI}`
          : "The AI needs a confirmed email address or a linked Google account, and this server cannot confirm either yet. " +
            "You can still log by barcode, by typing the numbers, or by logging a past meal again.";

  /**
   * Refuse a Claude call to an account held to the AI's email rule that has neither a confirmed
   * address nor a linked Google account (issue #65); once the free AI program has started, to an
   * account without a seat when the month's shared budget is spent or cannot be read, or its free
   * uses for the month are used; over the person's daily cap (a seat holder's is `seat_daily`); or
   * when too many of their recent calls went unanswered. Otherwise count it. Returns its row:
   * { id, utcDay, extra, free, reserve }. The row is written before the call, in one write
   * transaction with every check (BEGIN IMMEDIATE), so a burst of requests at once cannot all pass
   * them, whether they reach this process or another on the same database: 20 at the last free use
   * make one call. Every Claude call starts here (aiCall, the admin's comparison and the serving
   * guess), so a refusal comes before any row is written and before anything is sent to Anthropic.
   * A free call holds `worstUsd` of the budget (the AI function's own worst case for this input)
   * until its cost is known (freeSpend).
   */
  function startAiCall(req, otherwise, extra = null, worstUsd = undefined) {
    if (stopping) throw new HttpError(503, `The server is restarting. Try again in a minute. ${otherwise}`);
    if (aiNeedsEmail(req.user)) throw new HttpError(403, AI_NEEDS_EMAIL, { needs_email: true });
    const t = now();
    let call;
    try {
      call = transaction(() => checkAndCount(req, otherwise, extra, worstUsd, t), "BEGIN IMMEDIATE");
    } catch (err) {
      // SQLITE_BUSY: another process (the other one of a deploy's overlap) held the write lock past
      // busy_timeout (openDb). Nothing was written or sent, so the person may simply try again (#283).
      if (err?.code !== "ERR_SQLITE_ERROR" || (err.errcode & 0xff) !== 5) throw err;
      console.error(`AI call refused: the database stayed locked past busy_timeout (${err.message}); answered 503.`);
      throw new HttpError(503, `The server is busy. Try again in a few seconds. ${otherwise}`);
    }
    inFlight.set(call.id, { micro: call.free ? call.reserve : 0, month: monthStart(t) }); // until the call ends (ended)
    return call;
  }

  /** A call `startAiCall` started is no longer under way. */
  function ended(call) {
    inFlight.delete(call.id);
    if (!inFlight.size) lastEnded?.();
  }

  // Once the host stops the process (SIGTERM, server/shutdown.js; #283), no AI call is started, and
  // `lastEnded` is called when the last one under way ends.
  let stopping = false;
  let lastEnded = null;
  /**
   * From now on every AI call is refused with a 503 before anything is written or sent. Returns the
   * ids of the calls under way, and `ended`, which resolves with those still under way once none is
   * or `ms` have passed, whichever comes first. A call that ends is recorded as always, so a free
   * one is counted at what it cost; one still under way when the process stops stays held at its
   * worst case until the month ends or an admin lets it go.
   */
  app.locals.stopAiCalls = (ms) => {
    stopping = true;
    const underWay = [...inFlight.keys()];
    const ended = new Promise((resolve) => {
      if (!inFlight.size) return resolve([]);
      const timer = setTimeout(() => {
        lastEnded = null;
        resolve([...inFlight.keys()]);
      }, ms);
      lastEnded = () => {
        clearTimeout(timer);
        lastEnded = null;
        resolve([]);
      };
    });
    return { underWay, ended };
  };

  /** startAiCall's checks and its row, inside its transaction. */
  function checkAndCount(req, otherwise, extra, worstUsd, t) {
    const utcDay = utcToday();
    const windowSec = limits.aiUnansweredMinutes * 60;
    const since = Math.floor(t / 1000) - windowSec;
    // A row started before the window may be stamped inside it, so the day filter reaches a day
    // back (a call never lasts that long); utc_day >= lets the (user_id, utc_day) index serve it.
    const firstDay = new Date((since - 86400) * 1000).toISOString().slice(0, 10);
    const counts = db.prepare(AI_COUNTS_SQL).get(utcDay, since, since, req.user.id, firstDay);
    // The program (#65). The serving guess (extra 2) is not a use, but it is refused with the uses,
    // as it is at the daily cap, and draws on the budget; an admin's comparison (extra 1) is an admin's.
    const p = req.user.role === "admin" ? null : program();
    let free = null;
    // The daily cap: everyone's before the program, an admin's always, and under the monthly uses a
    // backstop; a seat holder's is the seat's.
    let cap = dailyAiLimit;
    let capped = `You have used all ${dailyAiLimit} AI estimates for today. ${otherwise}`;
    if (p?.launched_at) {
      if (heldSeat(req.user.id, p, t)) {
        cap = p.seat_daily;
        capped = `You have used all ${p.seat_daily} of today's AI uses. More come at midnight UTC. ${otherwise}`;
      } else {
        free = 1;
        const spend = freeSpend(t);
        if (spend.fault) throw new HttpError(503, `${FREE_PAUSED} ${otherwise}`);
        if (budgetOut(spend, p)) throw new HttpError(429, `${sharedOut(t)} ${otherwise}`);
        if (monthUses(req.user.id, t) >= p.free_monthly) throw new HttpError(429, `${monthOut(p, t)} ${otherwise}`);
        if (budgetFull(spend, p)) throw new HttpError(429, `${FREE_BUSY} ${otherwise}`);
      }
    }
    if (counts.used >= cap) throw new HttpError(429, capped);
    if (counts.unanswered + counts.pending >= limits.aiUnanswered) {
      if (counts.unanswered < limits.aiUnanswered) {
        // Not that the AI has failed so many: this many are under way, and any may yet fail.
        throw new HttpError(429, `You have too many AI requests under way. Wait a moment and try again. ${otherwise}`);
      }
      // Free again when enough of those calls are older than the window: the oldest ones to go.
      const times = db
        .prepare("SELECT unanswered FROM ai_calls WHERE user_id = ? AND utc_day >= ? AND unanswered >= ? ORDER BY unanswered LIMIT 1 OFFSET ?")
        .get(req.user.id, firstDay, since, counts.unanswered - limits.aiUnanswered);
      const minutes = Math.max(1, Math.ceil((times.unanswered + windowSec - Math.floor(now() / 1000)) / 60));
      throw new HttpError(
        429,
        `The AI has not answered your last ${limits.aiUnanswered} requests. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}. ${otherwise}`,
      );
    }
    const reserve = free ? Math.ceil((worstUsd ?? limits.freeCallReserveCents / 100) * 1_000_000) : null;
    const startedAt = Math.floor(t / 1000);
    const id = db
      .prepare("INSERT INTO ai_calls (user_id, utc_day, started, extra, free, reserve_microusd, held_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(req.user.id, utcDay, startedAt, extra, free, reserve, free ? startedAt : null).lastInsertRowid;
    return { id, utcDay, extra, free, reserve };
  }

  /**
   * A call that ended with no answer and is not given back (a timeout, the person's own bad
   * request) is no longer under way: it stops counting as pending, and keeps its place.
   */
  function finish(call) {
    db.prepare("UPDATE ai_calls SET started = NULL WHERE id = ? AND input_tokens IS NULL AND unanswered IS NULL").run(call.id);
  }

  /**
   * A call that failed before Anthropic produced an answer (`AnalyzeError.unanswered`, set in
   * `ask` for a 5xx, a lost connection that is not a timeout, a call none of whose requests left
   * the server, a 429, a spend limit, a missing or rejected key, and any other error status but
   * those that refuse what the person sent: a 400, a 413, another 4xx marked invalid_request_error)
   * gives back its place in the daily
   * cap; a free one only when it has no tokens to bill by (runAiCall). The row stays, marked with the time
   * from the app's clock, and such rows are counted in a short window (`startAiCall`): failing
   * calls are not free retries. A row with tokens was answered and keeps its place.
   */
  function giveBack(call) {
    db.prepare("UPDATE ai_calls SET unanswered = ? WHERE id = ? AND input_tokens IS NULL").run(Math.floor(now() / 1000), call.id);
  }

  /**
   * A free call with no tokens to bill by (`AnalyzeError.noTokens`: each of its requests either
   * never left the server or was answered by the API with an error status, whose reply has no
   * usage) holds nothing more of the budget. Whether the API bills such an answered request is not
   * in Anthropic's docs (docs/ai-calls.md).
   */
  function release(call) {
    if (call.free) db.prepare("UPDATE ai_calls SET reserve_microusd = 0, held_at = NULL WHERE id = ? AND input_tokens IS NULL").run(call.id);
  }

  /** A row for one of a comparison's other calls: paid for, but not counted toward the cap. */
  function extraAiCall(req) {
    const utcDay = utcToday();
    const id = db.prepare("INSERT INTO ai_calls (user_id, utc_day, extra) VALUES (?, ?, 1)").run(req.user.id, utcDay).lastInsertRowid;
    return { id, utcDay, extra: 1 };
  }

  /**
   * What a call used, on its ai_calls row (the answer's tokens) and in ai_spend, which has no person
   * on it and so outlives the account: a row for every attempt reported (`usage.attempts`, after a
   * fallback: the declined attempts, marked `declined`, then the answer), else the answer's, each
   * with where the answer ran (`usage.geo`). Every call the API answered comes through here, failed
   * ones too. ai_calls is written first and on its own: a failure to add to ai_spend is logged and
   * never fails the person's request, which was paid for and may have worked.
   *
   * An answer whose counts cannot be believed (`usage.unreadable`, from analyze.js) is recorded by
   * none of them: its row is marked, its tokens stay NULL, and a free call keeps its hold, its own
   * worst case, until the month ends or an admin lets it go (#65). A count no request could use thus
   * never becomes spend that only the 1st can clear.
   */
  function recordUsage(req, what, usage, call) {
    if (usage.unreadable) {
      db.prepare("UPDATE ai_calls SET model = ?, started = NULL, usage_unreadable = 1 WHERE id = ?").run(usage.model, call.id);
      console.error(
        `${what}: user=${req.user.id} model=${usage.model} geo=${usage.geo ?? "none"} the answer's token counts could not be read (${usage.unreadable}); ` +
          (call.free ? `counted at the call's worst case, $${(call.reserve / 1_000_000).toFixed(4)}, until the month ends or an admin lets it go` : "nothing added to ai_spend"),
      );
      return;
    }
    db.prepare("UPDATE ai_calls SET model = ?, input_tokens = ?, output_tokens = ?, held_at = NULL WHERE id = ?").run(
      usage.model, usage.input_tokens, usage.output_tokens, call.id,
    );
    const attempts = usage.attempts ?? [usage];
    // As the budget counts it (freeSpend): at the rate for where it ran, and at the highest prices known for a model with none.
    const cost = attempts.reduce((usd, a) => usd + costAtMostUsd(a.model, a.input_tokens, a.output_tokens, usage.geo), 0);
    const unpriced = attempts.filter((a) => costUsd(a.model, 0, 0) === null).map((a) => a.model ?? "none named");
    try {
      transaction(() => {
        const add = db.prepare("INSERT INTO ai_spend (utc_day, model, input_tokens, output_tokens, extra, free, declined, geo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        attempts.forEach((a, i) =>
          add.run(call.utcDay, a.model, a.input_tokens, a.output_tokens, call.extra, call.free ?? null, i < attempts.length - 1 ? 1 : null, usage.geo ?? null),
        );
      });
    } catch (err) {
      console.error(`ai_spend: could not record ${what} (model=${usage.model} in=${usage.input_tokens} out=${usage.output_tokens}): ${err.message}`);
      // A free use the budget would not see (#65): counted in memory until the process ends, and the
      // admin is told (budgetWarning).
      if (call.free) {
        const month = monthStart(Date.parse(`${call.utcDay}T00:00:00Z`));
        if (unrecorded.month !== month) unrecorded = { month, usd: 0, calls: 0 };
        unrecorded.usd += cost;
        unrecorded.calls += 1;
      }
    }
    console.log(
      `${what}: user=${req.user.id} model=${usage.model} in=${usage.input_tokens} out=${usage.output_tokens} geo=${usage.geo ?? "none"}` +
        (attempts.length > 1 ? ` attempts=${attempts.length}` : "") +
        ` cost=$${cost.toFixed(4)}${unpriced.length ? ` (no price known for ${unpriced.join(", ")}: counted at the highest known)` : ""}`,
    );
  }

  /** Run one Claude call for this person, `fn(input)`: refuse it over the daily cap, record what it used. */
  async function aiCall(req, what, otherwise, fn, input) {
    return runAiCall(req, what, startAiCall(req, otherwise, null, fn.worstUsd?.(input)), () => fn(input));
  }

  /**
   * The call itself, for a row `startAiCall` made: record what it used, or give its place back.
   * A call with no answer holds its worst case of the budget unless it is known to have no tokens.
   * A free call that keeps that hold (a timeout, a connection lost once made) may have been billed,
   * so it is not given back: it stays one of the account's uses, and one account can hold at most
   * its month's uses' worth (#65). A free call gives its use back only when it is unanswered and its
   * hold is let go here (no tokens): none of it left the server, or the API turned it away whatever
   * the person sent (a 5xx, a 429, a 404, a 409: every error status but those that refuse what was
   * sent, a 400, a 413 and another 4xx marked invalid_request_error; #283).
   */
  async function runAiCall(req, what, call, fn) {
    try {
      let result;
      try {
        result = await fn();
      } catch (err) {
        // An answer that could not be used was still paid for.
        if (err?.usage) recordUsage(req, `${what} failed`, err.usage, call);
        else {
          if (err?.noTokens) release(call);
          if (err?.unanswered && (!call.free || err.noTokens)) giveBack(call);
          else finish(call);
        }
        throw err;
      }
      recordUsage(req, what, result.usage, call);
      return result;
    } finally {
      ended(call);
    }
  }

  // A meal as the page gets it. thumb_v is its photo's tag (photo_tags), which the page puts in
  // the photo's address; null when it has no photo. has_thumb says the same, for a page from
  // before the tag. Neither reads the photo's bytes: `thumb IS NOT NULL` did, for every meal.
  const MEALS = "meals m LEFT JOIN photo_tags t ON t.meal_id = m.id";
  const MEAL_COLUMNS = "m.id, m.day, m.title, m.note, m.source, m.slot, t.v AS thumb_v";

  function withItems(meals) {
    const items = db.prepare(
      `SELECT name, portion, grams, calories, protein_g, carbs_g, fat_g
         FROM meal_items WHERE meal_id = ? ORDER BY position`,
    );
    return meals.map((m) => ({ ...m, has_thumb: m.thumb_v != null, items: items.all(m.id) }));
  }

  function loadMeals(userId, day) {
    return withItems(
      db.prepare(`SELECT ${MEAL_COLUMNS} FROM ${MEALS} WHERE m.user_id = ? AND m.day = ? ORDER BY m.id`).all(userId, day),
    );
  }

  // ---------- where a meal's photo is kept (issue #138) ----------
  //
  // A photo to save is { data, tag }, its bytes kept in meals.thumb, as every photo was before and
  // every new one still is with no photo store; or { blob, size, tag }, kept in Blob Storage under
  // a random name (photo_blobs), as every new one is with a store. A meal whose photo is in the
  // database is served from there either way, even when it has a blob too (see photo_blobs in
  // db.js). A blob is uploaded before the transaction that points the meal at it, and one let go
  // of is deleted after the commit that let go of it (photos.js).

  const PHOTO_NOT_STORED = "Your photo could not be stored just now, so the meal was not saved. Please try again in a minute.";
  const PHOTO_UNREACHABLE = "That photo could not be fetched just now. Please try again in a minute.";
  const PHOTOS_UNREACHABLE = "Your photos could not be fetched just now. Please try again in a few minutes.";

  // A store that is down fails every photo on every screen, so each kind of failure is logged at
  // most once a minute, with how many were not.
  const photoFailures = new Map();
  function sayPhotoFailure(kind, err) {
    const seen = photoFailures.get(kind);
    if (seen && now() - seen.at < 60_000) {
      seen.unsaid += 1;
      return;
    }
    console.error(`${kind}: ${describe(err)}${seen?.unsaid ? ` (and ${seen.unsaid} more in the minute before)` : ""}`);
    photoFailures.set(kind, { at: now(), unsaid: 0 });
  }

  /** A new photo kept in the database, the only kind there is without a photo store. */
  const photoInDatabase = (bytes) => ({ data: bytes, tag: photoTag(bytes) });
  /**
   * A new photo uploaded to Blob Storage under a new random name, before anything points to it.
   * A store that fails is a 503 that says the meal was not saved: the page keeps the meal on
   * screen, so the person can try again. The photo is never put in the database instead.
   */
  async function uploadPhoto(bytes) {
    const blob = newPhotoName();
    try {
      await photoStore.put(blob, bytes);
    } catch (err) {
      sayPhotoFailure("PHOTO UPLOAD FAILED", err);
      throw new HttpError(503, PHOTO_NOT_STORED);
    }
    return { blob, size: bytes.length, tag: photoTag(bytes) };
  }
  /** An uploaded photo whose save did not commit: deleted now if it can be, else the sweep finds it. Never waited for. */
  function forgetUpload(photo) {
    if (!photo?.blob) return;
    photoStore.remove(photo.blob).catch((err) => sayPhotoFailure("PHOTO NOT DELETED after a save that failed (the sweep will delete it)", err));
  }
  /** What a photo takes in the database, for the rule on edits when it is full: its bytes, or its blob's name. */
  const photoPart = (photo) => (photo?.data ? photo.data.length : photo?.blob ? PHOTO_NAME_BYTES : 0);

  /** Records the tag of the photo a meal now has, or that it has none (null). */
  function tagPhoto(mealId, tag) {
    if (tag) {
      db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?) ON CONFLICT (meal_id) DO UPDATE SET v = excluded.v").run(mealId, tag);
    } else {
      db.prepare("DELETE FROM photo_tags WHERE meal_id = ?").run(mealId);
    }
  }
  /** Writes what is kept beside a meal's photo: its blob's row, if it is in Blob Storage, and its tag. After the photo itself. */
  function writePhotoParts(mealId, photo) {
    if (photo?.blob) {
      db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) SELECT id, user_id, ?, ? FROM meals WHERE id = ?")
        .run(photo.blob, photo.size, mealId);
    }
    tagPhoto(mealId, photo?.tag ?? null);
  }
  /**
   * Sets a meal's photo, or takes it off (null). Inside the save's transaction. Writing thumb takes
   * off the old tag and the old blob's row (the triggers photo_tags_follow and photo_blobs_follow;
   * a blob that no meal points to any more is queued for deletion), so the new ones go after it.
   */
  function setPhoto(mealId, photo) {
    db.prepare("UPDATE meals SET thumb = ? WHERE id = ?").run(photo?.data ?? null, mealId);
    writePhotoParts(mealId, photo);
  }

  /** A photo in Blob Storage, of meal `mealId`: its bytes, or an HttpError (404 when it is not there, 503 when the store cannot be reached). */
  async function readBlob(name, mealId) {
    if (!photoStore) {
      sayPhotoFailure("PHOTO NOT REACHABLE", new Error("a meal's photo is in Blob Storage, and PHOTOS_CONTAINER_URL is not set"));
      throw new HttpError(503, PHOTO_UNREACHABLE);
    }
    let bytes;
    try {
      bytes = await photoStore.get(name);
    } catch (err) {
      sayPhotoFailure("PHOTO READ FAILED", err);
      throw new HttpError(503, PHOTO_UNREACHABLE);
    }
    if (!bytes) {
      // Gone because the meal's photo was replaced or the meal deleted meanwhile, or else lost.
      if (db.prepare("SELECT 1 FROM photo_blobs WHERE meal_id = ? AND name = ?").get(mealId, name)) {
        console.error(`PHOTO MISSING: meal ${mealId}'s photo ${name} is not in Blob Storage.`);
      }
      throw new HttpError(404, "No photo.");
    }
    return bytes;
  }

  /** The id, when it is one of this person's meals. Anyone else's is "not found", like one that does not exist. */
  function ownMealId(req, value) {
    const id = Number(value);
    const meal = Number.isInteger(id)
      ? db.prepare("SELECT id FROM meals WHERE id = ? AND user_id = ?").get(id, req.user.id)
      : null;
    if (!meal) throw new HttpError(404, "Meal not found.");
    return id;
  }
  const ownMeal = (req) => ownMealId(req, req.params.id);

  function writeItems(mealId, items) {
    db.prepare("DELETE FROM meal_items WHERE meal_id = ?").run(mealId);
    const insert = db.prepare(
      `INSERT INTO meal_items (meal_id, position, name, portion, grams, calories, protein_g, carbs_g, fat_g)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    items.forEach((it, i) =>
      insert.run(mealId, i, it.name, it.portion, it.grams, it.calories, it.protein_g, it.carbs_g, it.fat_g),
    );
  }

  /**
   * A meal (new or changed) or a weigh-in was saved: what keeps a seat and puts an account in the
   * waiting line (issue #65, "saves a meal or a weight, by any method"). In the save's own
   * transaction. An update of one column, so a full database takes it with an edit it takes.
   */
  function markSaved(userId) {
    db.prepare("UPDATE users SET last_saved_at = ? WHERE id = ?").run(stamp(now()), userId);
  }

  /**
   * `fn` in one transaction: BEGIN, its statements and COMMIT in one synchronous call. `begin` is
   * "BEGIN IMMEDIATE" for checks and the write they allow (#65): it takes the database's write lock
   * before the first read (waiting up to busy_timeout, in openDb), so another process on the same
   * file, as in a deploy's overlap, cannot pass the same checks in between.
   */
  function transaction(fn, begin = "BEGIN") {
    db.exec(begin);
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch (rollback) {
        // SQLite has already rolled back after some errors (a full disk, SQLITE_FULL, is one), and
        // then ROLLBACK fails with "no transaction is active". The first error is the one to tell.
        if (!/no transaction is active/.test(rollback.message)) console.error(`ROLLBACK failed after "${err.message}": ${rollback.message}`);
      }
      throw err;
    }
  }

  const thumbBytes = (dataUrl) => (dataUrl ? Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64") : null);

  // What an edit may not make bigger on a full database (issue #93), each part judged on its own
  // so none can be traded for another: the meal's title and note, its foods' names and portions,
  // how many foods it has, and its photo. Text counts in UTF-8 bytes, which SQLite stores, not the
  // UTF-16 units the routes count: "水" is one unit and three bytes. The foods' numbers are not
  // counted (docs/limits-and-storage.md, "An edit is refused if any part of the meal grows").
  const utf8 = (s) => Buffer.byteLength(s ?? "", "utf8");
  const mealParts = (m, items, photo) => [
    utf8(m.title) + utf8(m.note),
    items.reduce((sum, it) => sum + utf8(it.name) + utf8(it.portion), 0),
    items.length,
    photo,
  ];

  app.get("/api/days/:day", (req, res) => {
    const day = parse(Day, req.params.day);
    const plan = planForDay(req.user, allWeights(req.user.id), day);
    res.json({
      day,
      calorie_goal: plan?.calorie_goal ?? req.user.calorie_goal,
      // Null when the person has neither a goal weight nor a number of their own.
      protein_goal_g: proteinGoal(req.user).goal_g,
      protein_goal_own: proteinGoal(req.user).own,
      plan,
      meals: loadMeals(req.user.id, day),
      // Everyone is told the database is full before they photograph a meal it cannot save (issue
      // #93). Measured as for a write: far from the line at most once a minute, near it every time
      // (0.05 ms locally), so a deletion that made room shows at the next Today.
      storage_full: storage.full(),
      // Only an admin can do anything about the backups, so only an admin hears of them.
      ...(req.user.role === "admin"
        ? { backup_warning: backupWarning(), ai_warning: spendLimitWarning(), storage_warning: storage.warning(), budget_warning: budgetWarning() }
        : {}),
    });
  });

  // The person's latest meals, newest first, for picking one to log again. A meal logged several
  // times is listed once, as it was last time. `?q=` keeps the meals whose name or any food holds
  // every word, so a meal older than the latest 100 can be found; `more` says the list stopped
  // at its limit, so a search may find meals the list lacks (docs/meals-photos-export.md).
  const RECENT_MEALS = 100; // meals listed
  const RECENT_BATCH = 200; // meals examined at a time to find them
  const RECENT_SCAN = 2000; // rows returned at most, however many are repeats
  app.get("/api/meals/recent", (req, res) => {
    // No control character: a NUL in LIKE's pattern matches every meal.
    const q = req.query.q === undefined ? "" : parse(z.string().max(100).regex(/^[^\u0000-\u001f\u007f-\u009f]*$/, "q has a control character."), req.query.q);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    const word = "(LOWER(m.title) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM meal_items i WHERE i.meal_id = m.id AND LOWER(i.name) LIKE ? ESCAPE '\\'))";
    const like = words.flatMap((w) => Array(2).fill(`%${w.replace(/[\\%_]/g, "\\$&")}%`));
    // The cursor is (day, id), newest first. Each batch examines at most RECENT_BATCH meals: the
    // boundary finds the batch's last meal, and the search runs only between the cursor and it.
    // So the work of one request is bounded by limits.recentExamined meals (issue #195), not by
    // how many the person has: a search that matches nothing used to examine all 30,000.
    const before = "m.user_id = ? AND (m.day, m.id) < (?, ?)"; // row values, with the day alone beside them so the index on (user_id, day) bounds both ends
    const boundary = db.prepare(
      `SELECT day, id FROM meals m WHERE ${before} ORDER BY m.day DESC, m.id DESC LIMIT 1 OFFSET ${RECENT_BATCH - 1}`,
    );
    const older = db.prepare(`SELECT 1 FROM meals m WHERE ${before} LIMIT 1`);
    const page = db.prepare(
      `SELECT ${MEAL_COLUMNS} FROM ${MEALS}
        WHERE ${before} AND m.day >= ? AND (m.day, m.id) >= (?, ?) ${words.map(() => `AND ${word}`).join(" ")}
        ORDER BY m.day DESC, m.id DESC LIMIT ?`,
    );
    const seen = new Set();
    const meals = [];
    let more = false;
    let returned = 0;
    // Batches read with .all(): no statement is open, and none spans an await.
    let day = "9999-12-31";
    let id = Number.MAX_SAFE_INTEGER;
    for (let examined = 0; !more; examined += RECENT_BATCH) {
      const end = boundary.get(req.user.id, day, id); // undefined: fewer than a batch is left
      const rows = withItems(page.all(
        req.user.id, day, id, end?.day ?? "", end?.day ?? "", end?.id ?? 0, ...like, RECENT_BATCH,
      ));
      returned += rows.length;
      for (const m of rows) {
        const key = [m.title, ...m.items.map((it) => it.name)].join("\n").toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (meals.length >= RECENT_MEALS) more = true;
        else meals.push(m);
        if (more) break;
      }
      if (more || !end) break;
      if (returned >= RECENT_SCAN || examined + RECENT_BATCH >= limits.recentExamined) {
        more = !!older.get(req.user.id, end.day, end.id); // stopped at a bound: is anything left behind it?
        break;
      }
      ({ day, id } = end);
    }
    res.json({ meals, more });
  });

  const mealCount = (userId, where = "", ...args) =>
    db.prepare(`SELECT COUNT(*) AS n FROM meals WHERE user_id = ? ${where}`).get(userId, ...args).n;

  /** Refuses one more meal on `day` when the person already has as many as a day may hold. */
  function checkDayRoom(userId, day) {
    if (mealCount(userId, "AND day = ?", day) >= limits.mealsPerDay) {
      throw new HttpError(429, `A day can hold ${many(limits.mealsPerDay)} meals, and this day is full.`);
    }
  }

  /** Refuses a new meal past any of the meal limits. Deleting a meal is never refused; an edit only when it moves the meal to a full day. */
  function checkNewMeal(userId, day) {
    checkDayRoom(userId, day);
    // Counted by when each row was made, which the database sets and the phone cannot choose.
    // A meal made and deleted again within the 24 hours does not count.
    if (mealCount(userId, "AND created_at > datetime('now', '-1 day')") >= limits.mealsPer24h) {
      throw new HttpError(
        429,
        `You have logged ${many(limits.mealsPer24h)} meals in the last 24 hours, the most an account can. Try again later.`,
      );
    }
    if (mealCount(userId) >= limits.meals) {
      throw new HttpError(429, `Your account holds ${many(limits.meals)} meals, the most it can. Delete some old ones to log more.`);
    }
  }

  /**
   * Makes room after a photo was saved to meal `keepId`: while the person's photos come to more
   * than limits.photoBytes, the photo is taken off their oldest meal that has one (by day,
   * then by id), never off `keepId`. Only the photo goes: the meal, its foods and its numbers
   * stay. Returns how many photos were taken off. Run inside the save's transaction.
   *
   * Photos in the database and in Blob Storage count alike, each meal's once (PHOTO_TOTALS). A
   * photo taken off that was in Blob Storage is queued for deletion there, and deleted after the
   * commit (photos.js).
   */
  function makePhotoRoom(userId, keepId) {
    const stored = db.prepare(PHOTO_TOTALS).get(userId).bytes;
    let over = stored - limits.photoBytes;
    // A few at a time, oldest first, so the usual case of one or two reads no further. A photo is
    // a thumb with bytes, or else a blob; `length()` reads only a row's header, never the photo.
    // Two reads, each by its own index: one join walking meals by day took twice as long at
    // 30,000 meals (7 ms against 3.3 ms, measured 2026-12-07).
    const oldest = db.prepare(
      `SELECT id, bytes FROM (
         SELECT id, day, length(thumb) AS bytes FROM meals WHERE user_id = ?1 AND length(thumb) > 0 AND id != ?2
         UNION ALL
         SELECT m.id, m.day, b.bytes FROM photo_blobs b JOIN meals m ON m.id = b.meal_id
          WHERE b.user_id = ?1 AND m.id != ?2 AND COALESCE(length(m.thumb), 0) = 0
       ) ORDER BY day, id LIMIT 20`,
    );
    let removed = 0;
    while (over > 0) {
      const batch = oldest.all(userId, keepId);
      if (!batch.length) break; // only the meal just saved has a photo left
      for (const { id, bytes } of batch) {
        if (over <= 0) break;
        setPhoto(id, null);
        over -= bytes;
        removed += 1;
      }
    }
    return removed;
  }

  // A meal's reply says how many old photos were taken off to make room for its photo
  // (photos_removed), so the page can tell the person.
  //
  // With a photo store, a new photo is uploaded first and the transaction after (issue #138): the
  // limits the transaction checks are checked before the upload too, so a meal that will be
  // refused uploads nothing, and checked again inside it with nothing awaited before the write. A
  // blob whose transaction fails is deleted at once if it can be, else by the sweep. Photos let go
  // of (replaced, taken off for the limit) are deleted after the commit.
  app.post("/api/meals", async (req, res) => {
    const meal = parse(Meal, req.body);
    const copyFrom = meal.thumb == null && meal.thumb_from ? ownMealId(req, meal.thumb_from) : null;
    const bytes = thumbBytes(meal.thumb);
    let photo = null;
    if (bytes && photoStore) {
      refuseWhenFull();
      checkNewMeal(req.user.id, meal.day);
      photo = await uploadPhoto(bytes);
    } else if (bytes) {
      photo = photoInDatabase(bytes);
    }
    let saved;
    try {
      saved = transaction(() => {
        refuseWhenFull(); // again, now the body is read, with nothing awaited before the insert
        checkNewMeal(req.user.id, meal.day);
        // An account deleted while the photo was uploaded fails here, as one deleted while the body
        // was arriving does: the meal has no owner (FOREIGN KEY), and the answer is 401.
        const { lastInsertRowid } = db
          .prepare("INSERT INTO meals (user_id, day, title, note, source, slot, thumb) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(req.user.id, meal.day, meal.title, meal.note, meal.source, meal.slot ?? null, photo?.data ?? null);
        if (photo) writePhotoParts(lastInsertRowid, photo);
        if (copyFrom) {
          // The same photo, so the same tag, and the same blob if it is in Blob Storage: the blob is
          // shared, and deleted only once no meal points to it (photo_blobs_gone).
          db.prepare("UPDATE meals SET thumb = (SELECT thumb FROM meals WHERE id = ?) WHERE id = ?").run(copyFrom, lastInsertRowid);
          db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) SELECT ?, user_id, name, bytes FROM photo_blobs WHERE meal_id = ?")
            .run(lastInsertRowid, copyFrom);
          db.prepare("INSERT INTO photo_tags (meal_id, v) SELECT ?, v FROM photo_tags WHERE meal_id = ?").run(lastInsertRowid, copyFrom);
        }
        writeItems(lastInsertRowid, meal.items);
        if (meal.comparison_id) {
          // Someone else's comparison matches no row, so nothing happens.
          db.prepare("UPDATE comparisons SET meal_id = ?, picked_model = ? WHERE id = ? AND user_id = ?").run(
            lastInsertRowid, meal.picked_model ?? null, meal.comparison_id, req.user.id,
          );
        }
        if (meal.lookup_id) lookups.markLogged(req.user.id, meal.lookup_id);
        markSaved(req.user.id);
        // Only a photo adds to the person's photos, so only then can they come to too much.
        const photosRemoved = photo || copyFrom ? makePhotoRoom(req.user.id, lastInsertRowid) : 0;
        return { id: lastInsertRowid, photos_removed: photosRemoved };
      });
    } catch (err) {
      forgetUpload(photo);
      throw err;
    }
    if (saved.photos_removed) photoCleaner?.kick();
    res.status(201).json(saved);
  });

  /**
   * Refuses an edit of meal `id` that moves it to a full day, or that makes any part of it bigger
   * while the database is full (issue #93). `photo` is the database bytes its new photo takes
   * (photoPart), or undefined when the photo is left as it is.
   */
  function checkEdit(userId, id, meal, photo) {
    // Moved to another day, the meal must fit there. One that stays on its day always saves.
    const { day } = db.prepare("SELECT day FROM meals WHERE id = ?").get(id);
    if (meal.day !== day) checkDayRoom(userId, meal.day);
    // A full database takes an edit only if no part of the meal grows (issue #93). The photo's part
    // is what the database holds of it: its bytes, or for one in Blob Storage, its name.
    if (storage.full()) {
      const old = db.prepare(
        `SELECT m.title, m.note, COALESCE(length(m.thumb), 0) + COALESCE(length(b.name), 0) AS photo
           FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id WHERE m.id = ?`,
      ).get(id);
      const oldItems = db.prepare("SELECT name, portion FROM meal_items WHERE meal_id = ?").all(id);
      const was = mealParts(old, oldItems, old.photo);
      if (mealParts(meal, meal.items, photo === undefined ? old.photo : photo).some((part, i) => part > was[i])) {
        throw new HttpError(
          507,
          "Snap and Log has run out of storage space, and this change would make the meal bigger. " +
            "Save it with no more text, no more foods and no bigger photo than it had.",
        );
      }
    }
  }

  app.put("/api/meals/:id", async (req, res) => {
    const id = ownMeal(req);
    const meal = parse(Meal, req.body);
    // undefined: the photo is left as it is; null: taken off.
    const bytes = meal.thumb === undefined ? undefined : thumbBytes(meal.thumb);
    let photo = bytes === undefined ? undefined : null;
    if (bytes && photoStore) {
      checkEdit(req.user.id, id, meal, PHOTO_NAME_BYTES);
      photo = await uploadPhoto(bytes);
    } else if (bytes) {
      photo = photoInDatabase(bytes);
    }
    let photosRemoved;
    try {
      photosRemoved = transaction(() => {
        // While the photo was uploaded the meal may have been deleted, and its id even given to
        // someone else's new meal: it must still be this person's.
        if (photo?.blob) ownMealId(req, id);
        checkEdit(req.user.id, id, meal, photo === undefined ? undefined : photoPart(photo));
        db.prepare("UPDATE meals SET day = ?, title = ?, note = ?, source = ?, slot = COALESCE(?, slot) WHERE id = ?").run(
          meal.day,
          meal.title,
          meal.note,
          meal.source,
          meal.slot ?? null,
          id,
        );
        if (photo !== undefined) setPhoto(id, photo);
        writeItems(id, meal.items);
        markSaved(req.user.id);
        return photo ? makePhotoRoom(req.user.id, id) : 0;
      });
    } catch (err) {
      forgetUpload(photo);
      throw err;
    }
    // A photo replaced or taken off, here or by the limit, may have let go of a blob.
    if (photo !== undefined) photoCleaner?.kick();
    res.json({ id, photos_removed: photosRemoved });
  });

  app.delete("/api/meals/:id", (req, res) => {
    db.prepare("DELETE FROM meals WHERE id = ?").run(ownMeal(req));
    photoCleaner?.kick(); // its photo, if it was in Blob Storage and no other meal shares it
    res.json({ ok: true });
  });

  // A meal's id can be given out again once the meal (or its account) is deleted, and its photo
  // can be changed, so an address of the id alone may not name one photo for ever: a browser
  // reuses the image it has for an address it has seen, without asking, until the page is
  // reloaded. The page asks for /api/meals/<id>/thumb?v=<tag>, the tag of the photo's bytes:
  // that address names one photo, so it may be kept for a year, and when the meal's photo is no
  // longer that one it answers 404, never another photo. Without v (a page loaded before the
  // tag existed) it is asked about every time (no-cache). The ETag is the tag either way.
  //
  // A photo in Blob Storage (issue #138) is answered the same way, from its stored tag without
  // fetching it when the answer is a 404 for another tag or a 304, and otherwise fetched, for at
  // most PHOTO_TIMEOUTS.get. A store that fails or does not answer in time is a 503 that is not
  // kept (no-store), so the photo shows as broken until the page asks again; a blob that is not
  // there is a 404, as a meal with no photo is. Its bytes are checked against the stored tag, so
  // the address never names any photo but its own.
  app.get("/api/meals/:id/thumb", async (req, res) => {
    const id = ownMeal(req);
    const row = db.prepare(
      `SELECT m.thumb, b.name, t.v FROM meals m
         LEFT JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id
        WHERE m.id = ?`,
    ).get(id);
    const asked = req.query.v;
    const headers = (tag) => ({
      "Content-Type": "image/jpeg",
      "Cache-Control": asked === undefined ? "private, no-cache" : "private, max-age=31536000, immutable",
      ETag: `"${tag}"`,
    });
    const held = String(req.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
    let bytes;
    if (row.thumb?.length) {
      bytes = Buffer.from(row.thumb); // in the database, even when it is in Blob Storage too
    } else if (row.name) {
      if (row.v && asked !== undefined && asked !== row.v) throw new HttpError(404, "No photo.");
      if (row.v && held.includes(`"${row.v}"`)) return res.set(headers(row.v)).status(304).end();
      bytes = await readBlob(row.name, id);
    } else {
      throw new HttpError(404, "No photo.");
    }
    const tag = photoTag(bytes);
    if (!row.thumb?.length && row.v && tag !== row.v) {
      console.error(`PHOTO MISMATCH: meal ${id}'s photo ${row.name} in Blob Storage is not the photo the meal was saved with.`);
      throw new HttpError(404, "No photo.");
    }
    if (asked !== undefined && asked !== tag) throw new HttpError(404, "No photo.");
    res.set(headers(tag));
    if (held.includes(`"${tag}"`)) return res.status(304).end();
    res.send(bytes);
  });

  // Sign-ups per ad tag over a range of UTC days, for admins only (issue #58). Counts, no names or
  // ids. A deleted account is gone from the count.
  app.get("/api/admin/signups", (req, res) => {
    if (req.user.role !== "admin") throw new HttpError(403, "Only an admin can read that.");
    const { from, to } = parse(z.object({ from: Day, to: Day }), req.query);
    if (to < from) throw new HttpError(400, "'to' is before 'from'.");
    const rows = db
      .prepare(
        `SELECT signup_tag AS tag, COUNT(*) AS n FROM users
          WHERE substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY signup_tag ORDER BY n DESC, signup_tag`,
      )
      .all(from, to);
    res.json({
      from, to,
      tags: rows.filter((r) => r.tag !== null).map((r) => ({ tag: r.tag, signups: r.n })),
      untagged: rows.find((r) => r.tag === null)?.n ?? 0,
    });
  });

  // A person writes to the people who run the app (issue #101). Stored as text, with who and when;
  // no email is sent. On a full database it is refused with a 507, like every write that adds rows.
  // The body is read by the general 16 kb reader, after the sign-in check: 2,000 characters is at
  // most 12 kb even when JSON writes every one as a six-character escape.
  app.post("/api/feedback", (req, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message.replaceAll("\u0000", "").trim() : "";
    if (!VISIBLE.test(message)) throw new HttpError(400, "Write a message first.");
    if (message.length > limits.feedbackChars) {
      throw new HttpError(400, `A message can be at most ${many(limits.feedbackChars)} characters. Yours is ${many(message.length)}.`);
    }
    // The checks, the full-database guard and the insert are one synchronous step, so nothing comes between.
    const time = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const mine = db
      .prepare("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at > ?) AS recent FROM feedback WHERE user_id = ?")
      .get(time(now() - 24 * 60 * 60_000), req.user.id);
    if (mine.recent >= limits.feedbackPer24h) {
      throw new HttpError(429, `You have sent ${many(limits.feedbackPer24h)} messages in the last 24 hours, the most an account can. Please try again tomorrow.`);
    }
    if (mine.total >= limits.feedback) {
      throw new HttpError(429, `You have sent ${many(limits.feedback)} messages, the most an account can.`);
    }
    refuseWhenFull();
    db.prepare("INSERT INTO feedback (user_id, created_at, message) VALUES (?, ?, ?)").run(req.user.id, time(now()), message);
    res.status(201).json({ ok: true });
  });

  // What people have sent, newest first, 50 at a time, for admins only (issue #101). `before` is the
  // place of the last one already seen, `<created_at>,<id>` as `next_before` gave it: paging by id
  // alone could skip a message, because an id is given out again after the newest rows go with a
  // deleted account (#196). Text only: the page shows it as text nodes.
  app.get("/api/admin/feedback", (req, res) => {
    if (req.user.role !== "admin") throw new HttpError(403, "Only an admin can read that.");
    const { before } = parse(z.object({ before: z.string().regex(FEEDBACK_CURSOR).optional() }), req.query);
    const [beforeAt, beforeId] = before ? before.split(",") : ["9999-12-31 23:59:59", String(Number.MAX_SAFE_INTEGER)];
    const rows = db
      .prepare(
        `SELECT f.id, f.user_id, u.name, f.created_at, f.message FROM feedback f JOIN users u ON u.id = f.user_id
          WHERE (f.created_at, f.id) < (?, ?) ORDER BY f.created_at DESC, f.id DESC LIMIT 51`,
      )
      .all(beforeAt, Number(beforeId));
    const messages = rows.slice(0, 50).map((r) => ({ ...r }));
    const last = messages[49];
    res.json({ messages, next_before: rows.length > 50 ? `${last.created_at},${last.id}` : null });
  });

  // ---------- the free AI program's admin screen (issue #65) ----------
  // An admin's only, checked here on the server. Anyone else signed in is answered exactly as an
  // address the app does not have (the catch-all below), so nothing tells them the program is there.
  // It shows names and ids, because #65 asks who holds each seat and who waits, and nothing else of
  // anyone: no address, meal, photo or weight.
  const programAdmin = (req) => {
    if (req.user.role !== "admin") throw new HttpError(404, "Not found.");
  };
  const ProgramSettings = z
    .object({
      seat_count: z.number().int().min(0).max(1000),
      seat_daily: z.number().int().min(0).max(100),
      free_monthly: z.number().int().min(0).max(100),
      // From 8, so the warning email, 7 days before, comes at least a day into the seat.
      lapse_days: z.number().int().min(8).max(365),
      budget_cents: z.number().int().min(0).max(10_000_000),
      // The seats a lower lapse_days ends at once, as the admin was told and agreed to (#291).
      ends_seats: z.number().int().min(1).optional(),
    })
    .strict();
  /** An account's id from the address; anything else is no account. */
  const accountId = (req) => {
    if (!/^[1-9]\d{0,14}$/.test(req.params.id)) throw new HttpError(404, "No account has that id.");
    return Number(req.params.id);
  };

  /** What the admin screen shows: the numbers, this month's free spend, who holds a seat and who waits. */
  function programReport() {
    const p = program();
    const t = now();
    const cutoff = stamp(t - p.lapse_days * DAY_MS);
    const holders = db
      .prepare(
        `SELECT u.id, u.name, s.since, s.how, s.told, s.warned_at, MAX(s.since, COALESCE(u.last_saved_at, s.since)) AS last
           FROM seats s JOIN users u ON u.id = s.user_id WHERE s.lost_at IS NULL ORDER BY s.since, u.id`,
      )
      .all()
      .map((h) => ({
        id: h.id, name: h.name, since: isoOf(h.since), how: h.how, told: Boolean(h.told),
        // Warned in this stretch: a warning goes 7 days before the end, after the last save, and a
        // save at or after it starts a new stretch (seatWarnings).
        warned: h.warned_at !== null && h.warned_at > h.last,
        lapses_at: new Date(Date.parse(isoOf(h.last)) + p.lapse_days * DAY_MS).toISOString(),
      }));
    const launched = Boolean(p.launched_at);
    const line = launched
      ? db.prepare(`${LINE} LIMIT ?`).all(cutoff, limits.lineShown).map((w) => ({ id: w.id, name: w.name, waiting_since: isoOf(w.waiting_since) }))
      : [];
    const spend = freeSpend(t);
    const month = monthStart(t);
    const over = heldOver(t);
    return {
      settings: { seat_count: p.seat_count, seat_daily: p.seat_daily, free_monthly: p.free_monthly, lapse_days: p.lapse_days, budget_cents: p.budget_cents },
      launched_at: launched ? isoOf(p.launched_at) : null,
      month: month.slice(0, 7),
      spend: spend.fault
        ? { fault: spend.fault }
        : {
            usd: spend.usd, held_calls: spend.heldCalls, held_usd: spend.heldMicro / 1_000_000, budget_usd: p.budget_cents / 100, unpriced: spend.unpriced,
            // Calls, not attempts: a declined attempt before a fallback's answer is part of its call.
            calls: db.prepare("SELECT COUNT(*) AS n FROM ai_spend WHERE free = 1 AND declined IS NULL AND utc_day >= ?").get(month).n,
            // The held calls the admin may let go of (POST /api/admin/held/release).
            releasable_calls: over.length,
            releasable_usd: over.reduce((micro, c) => micro + c.micro, 0) / 1_000_000,
            release_minutes: limits.heldReleaseMinutes,
          },
      warning: budgetWarning(),
      holders,
      line,
      line_total: launched ? db.prepare(`SELECT COUNT(*) AS n FROM (${LINE})`).get(cutoff).n : 0,
    };
  }

  app.get("/api/admin/program", (req, res) => {
    programAdmin(req);
    res.json(programReport());
  });

  // The numbers, all five at once, and the seat tick under them, in one write transaction. Lowering
  // the seat count puts nobody out: seats are given from the line only while fewer are held than the
  // count (#65). Lowering lapse_days ends at once, with no email, every seat already that long
  // without a save (#291). So when it would, the save is rolled back and answered 409 with how many
  // (`ends_seats`, the tick's own count, so the question and the save cannot disagree), and it is
  // saved only when sent with that same count. Should the count change before then (a holder
  // saves, or the clock passes another seat's day), the save is refused again with the new count.
  app.put("/api/admin/program", (req, res) => {
    programAdmin(req);
    const { ends_seats: agreed, ...s } = parse(ProgramSettings, req.body);
    const t = now();
    const ticked = transaction(() => {
      const was = program();
      db.prepare("UPDATE ai_program SET seat_count = ?, seat_daily = ?, free_monthly = ?, lapse_days = ?, budget_cents = ? WHERE id = 1").run(
        s.seat_count, s.seat_daily, s.free_monthly, s.lapse_days, s.budget_cents,
      );
      if (!was.launched_at) return { lapsed: 0, given: 0 };
      const done = tickSeats(t);
      if (s.lapse_days < was.lapse_days && done.lapsed > 0 && done.lapsed !== agreed) {
        const n = done.lapsed;
        throw new HttpError(
          409,
          `Saving ${s.lapse_days} days ends ${n === 1 ? "1 seat" : `${n} seats`} at once: ${n === 1 ? "it has" : "each has"} gone ` +
            `${s.lapse_days} days or more without a meal or weight. ${n === 1 ? "Its holder is" : "Their holders are"} not emailed first.`,
          { ends_seats: n },
        );
      }
      return done;
    }, "BEGIN IMMEDIATE");
    console.log(`Free AI program: admin ${req.user.id} set ${JSON.stringify(s)}.`);
    tickSaid(ticked);
    res.json({ ...programReport(), ended_seats: ticked.lapsed });
  });

  // A seat given by hand. It follows the same rule as any (#65): it lapses after `lapse_days` with no
  // meal or weight saved, and goes only to an account that may use the AI (MAY_USE_AI). It may take
  // the seats held past the count; the line then waits.
  app.post("/api/admin/seats/:id", (req, res) => {
    programAdmin(req);
    const id = accountId(req);
    // The checks and the seat in one write transaction, as for the tick.
    transaction(() => {
      const p = program();
      if (!p.launched_at) throw new HttpError(409, "The program has not started yet: it starts the first time the app runs with open sign-up.");
      const u = db.prepare(`SELECT u.role, ${MAY_USE_AI} AS may_use_ai FROM users u WHERE u.id = ?`).get(id);
      if (!u) throw new HttpError(404, "No account has that id.");
      if (u.role === "admin") throw new HttpError(409, "An admin is outside the program, so cannot hold a seat.");
      if (!u.may_use_ai) {
        throw new HttpError(409, "That account cannot use the AI until it confirms an email address or links a Google account, so a seat would go unused.");
      }
      if (heldSeat(id, p)) throw new HttpError(409, "That account holds a seat already.");
      giveSeat(id, "admin", stamp(now()));
    }, "BEGIN IMMEDIATE");
    console.log(`Free AI program: admin ${req.user.id} gave account ${id} a seat.`);
    res.status(201).json(programReport());
  });

  /**
   * This month's held free calls that are certainly over: begun more than heldReleaseMinutes ago,
   * and not under way in this process (one left by a process before it ended with it). [{ id, micro }]
   */
  function heldOver(t) {
    return db
      .prepare(
        `SELECT id, reserve_microusd AS micro FROM ai_calls
          WHERE free = 1 AND input_tokens IS NULL AND reserve_microusd > 0 AND utc_day >= ? AND held_at < ? ORDER BY id`,
      )
      .all(monthStart(t), Math.floor(t / 1000) - limits.heldReleaseMinutes * 60)
      .filter((c) => !inFlight.has(c.id));
  }

  // The admin lets go of the held free calls that are over (#65): for a month whose budget calls an
  // outage held, rather than a higher budget. The admin screen asks them to look at the real spend in
  // the Anthropic Console first: a call let go of may have been billed, and the budget no longer
  // counts it. Each stays the account's use (its row and its count are untouched); only its hold goes.
  app.post("/api/admin/held/release", (req, res) => {
    programAdmin(req);
    // Which calls, and letting them go, in one write transaction: what is let go of, and told, is
    // what was held, though another process on the database finishes a call meanwhile.
    const over = transaction(() => {
      const found = heldOver(now());
      const letGo = db.prepare("UPDATE ai_calls SET reserve_microusd = 0, held_at = NULL WHERE id = ? AND input_tokens IS NULL");
      for (const c of found) letGo.run(c.id);
      return found;
    }, "BEGIN IMMEDIATE");
    const usd = over.reduce((micro, c) => micro + c.micro, 0) / 1_000_000;
    if (over.length) {
      console.log(
        `Free AI program: admin ${req.user.id} let go of ${over.length} held free calls ($${usd.toFixed(2)}) that began over ${limits.heldReleaseMinutes} minutes ago.`,
      );
    }
    res.json({ ...programReport(), released: { calls: over.length, usd } });
  });

  // A seat taken by hand. The account is not put back in the line until an admin gives it a seat
  // again; the seat goes to the line at once.
  app.delete("/api/admin/seats/:id", (req, res) => {
    programAdmin(req);
    const id = accountId(req);
    if (!db.prepare("UPDATE seats SET lost_at = ?, lost_how = 'admin' WHERE user_id = ? AND lost_at IS NULL").run(stamp(now()), id).changes) {
      throw new HttpError(404, "That account holds no seat.");
    }
    console.log(`Free AI program: admin ${req.user.id} took the seat of account ${id}.`);
    seatTick();
    res.json(programReport());
  });

  // What this person's AI estimates have cost, this calendar month (UTC) and the latest few.
  app.get("/api/usage", (req, res) => {
    const month = new Date().toISOString().slice(0, 7);
    const rows = db
      .prepare(
        `SELECT utc_day, model, input_tokens, output_tokens FROM ai_calls
          WHERE user_id = ? AND utc_day LIKE ? AND model IS NOT NULL ORDER BY id DESC`,
      )
      .all(req.user.id, `${month}-%`);
    const priced = rows.map((r) => ({ ...r, cost_usd: costUsd(r.model, r.input_tokens, r.output_tokens) }));
    res.json({
      month,
      estimates: priced.length,
      cost_usd: priced.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0),
      unpriced: priced.filter((r) => r.cost_usd === null).length,
      recent: priced.slice(0, 5),
    });
  });

  app.get("/api/weights", (req, res) => {
    // `today` is the phone's local day; with it the reply carries a summary for that day, and the
    // road to the goal (issue #109), which is the only place a special date's next day is worked out.
    const today = req.query.today === undefined ? null : parse(Day, req.query.today);
    const all = allWeights(req.user.id);
    const { weights, summary } = weightReport(req.user, all, today);
    const dates = specialDates(req.user.id);
    res.json({
      weights: weights.slice(0, 365),
      weigh_ins: all.length, // how many there are in all; the list above is the newest 365
      summary,
      waist: waistProjection(req.user, all, today),
      shirt: shirtProjection(req.user, all, today),
      special_dates: dates,
      road: roadToGoal(req.user, all, today, dates),
    });
  });

  // ---------- special dates (issue #109) ----------
  // A name and one day the person typed (a holiday, a vacation's first day, a birthday), which may
  // repeat every year. Every query names the signed-in person's id, so another person's date and a
  // date that is gone answer alike: 404, "That date is no longer saved." The name is stored as
  // cleanDateName leaves it and the page shows it only as text.

  function specialDates(userId) {
    return db
      .prepare("SELECT id, name, day, yearly FROM special_dates WHERE user_id = ? ORDER BY day, id")
      .all(userId)
      .map((d) => ({ id: d.id, name: d.name, day: d.day, yearly: d.yearly === 1 }));
  }
  const DATE_GONE = "That date is no longer saved.";
  /** No row matched: the date is not the person's, or the account was deleted while the body arrived (a session that has ended). */
  const dateGone = (userId) => (userById(db, userId) ? new HttpError(404, DATE_GONE) : new HttpError(401, "Please sign in."));
  /** A special date's id from the address; anything else, like anyone else's, is "no longer saved". */
  const specialDateId = (req) => {
    if (!/^[1-9]\d{0,14}$/.test(req.params.id)) throw new HttpError(404, DATE_GONE);
    return Number(req.params.id);
  };
  const SpecialDate = z
    .object({ name: z.string({ error: "Give the date a name." }), day: z.string(), yearly: z.boolean().default(false) })
    .strict();
  /** The date a body names, checked and cleaned: a yearly one may be from 1900, as a birth date may. */
  function specialDateFrom(body) {
    const { name: typed, day, yearly } = parse(SpecialDate, body);
    parse(yearly ? BirthDate : Day, day);
    const name = cleanDateName(typed);
    if (!nameShows(name)) throw new HttpError(400, "Give the date a name.");
    if (name.length > limits.specialDateChars) {
      throw new HttpError(400, `A date's name can be at most ${many(limits.specialDateChars)} characters.`);
    }
    return { name, day, yearly };
  }

  app.post("/api/special-dates", (req, res) => {
    const date = specialDateFrom(req.body);
    // Counted, checked and saved in one synchronous step, so two at once cannot both take the last place.
    const held = db.prepare("SELECT COUNT(*) AS n FROM special_dates WHERE user_id = ?").get(req.user.id).n;
    if (held >= limits.specialDates) {
      throw new HttpError(429, `You have ${many(limits.specialDates)} special dates, the most an account can hold. Remove one to add another.`);
    }
    refuseWhenFull();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO special_dates (user_id, name, day, yearly) VALUES (?, ?, ?, ?)")
      .run(req.user.id, date.name, date.day, date.yearly ? 1 : 0);
    res.status(201).json({ special_date: { id: Number(lastInsertRowid), ...date } });
  });

  // A change adds no row, so a full database takes it (the name can grow, by at most 60 characters).
  app.put("/api/special-dates/:id", (req, res) => {
    const id = specialDateId(req);
    const date = specialDateFrom(req.body);
    const { changes } = db
      .prepare("UPDATE special_dates SET name = ?, day = ?, yearly = ? WHERE id = ? AND user_id = ?")
      .run(date.name, date.day, date.yearly ? 1 : 0, id, req.user.id);
    if (!changes) throw dateGone(req.user.id);
    res.json({ special_date: { id, ...date } });
  });

  app.delete("/api/special-dates/:id", (req, res) => {
    if (!db.prepare("DELETE FROM special_dates WHERE id = ? AND user_id = ?").run(specialDateId(req), req.user.id).changes) {
      throw dateGone(req.user.id);
    }
    res.json({ ok: true });
  });

  // A waist size and the weight it fitted at. The projection on the weight log hangs off this pair.
  app.put("/api/waist", (req, res) => {
    const { waist_in, weight_lb } = parse(
      z.object({ waist_in: z.number().min(20).max(100), weight_lb: z.number().min(20).max(1500) }),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET waist_in = ?, waist_weight_lb = ? WHERE id = ?").run(waist_in, weight_lb, req.user.id));
    res.json({ user: publicUser({ ...req.user, waist_in, waist_weight_lb: weight_lb }) });
  });

  app.delete("/api/waist", (req, res) => {
    saveUser(db.prepare("UPDATE users SET waist_in = NULL, waist_weight_lb = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, waist_in: null, waist_weight_lb: null }) });
  });

  // The same for shirts: a size and the weight it fitted at.
  app.put("/api/shirt", (req, res) => {
    const { size, weight_lb } = parse(
      z.object({ size: z.enum(SHIRT_SIZES), weight_lb: z.number().min(20).max(1500) }),
      req.body,
    );
    saveUser(db.prepare("UPDATE users SET shirt_size = ?, shirt_weight_lb = ? WHERE id = ?").run(size, weight_lb, req.user.id));
    res.json({ user: publicUser({ ...req.user, shirt_size: size, shirt_weight_lb: weight_lb }) });
  });

  app.delete("/api/shirt", (req, res) => {
    saveUser(db.prepare("UPDATE users SET shirt_size = NULL, shirt_weight_lb = NULL WHERE id = ?").run(req.user.id));
    res.json({ user: publicUser({ ...req.user, shirt_size: null, shirt_weight_lb: null }) });
  });

  app.put("/api/weights/:day", (req, res) => {
    const day = parse(Day, req.params.day);
    const { weight_lb } = parse(z.object({ weight_lb: z.number().min(20).max(1500) }), req.body);
    // A new day past the limit is refused; a day already logged can always be changed.
    if (!db.prepare("SELECT 1 FROM weights WHERE user_id = ? AND day = ?").get(req.user.id, day)) {
      refuseWhenFull();
      const logged = db.prepare("SELECT COUNT(*) AS n FROM weights WHERE user_id = ?").get(req.user.id).n;
      if (logged >= limits.weights) {
        throw new HttpError(429, `Your weight log holds ${many(limits.weights)} weigh-ins, the most it can. Delete an old one to add a day.`);
      }
    }
    transaction(() => {
      db.prepare(
        `INSERT INTO weights (user_id, day, weight_lb) VALUES (?, ?, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET weight_lb = excluded.weight_lb`,
      ).run(req.user.id, day, weight_lb);
      markSaved(req.user.id);
    });
    res.json({ day, weight_lb });
  });

  app.delete("/api/weights/:day", (req, res) => {
    // Any eight digits, so a weigh-in saved on an impossible day before #79 can still be removed.
    const day = parse(LooseDay, req.params.day);
    db.prepare("DELETE FROM weights WHERE user_id = ? AND day = ?").run(req.user.id, day);
    res.json({ ok: true });
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError || err instanceof AnalyzeError) {
      return res.status(err.status).json({ error: err.message, ...err.more });
    }
    // A write that finished after its account was deleted (a slow body, say) finds no owner
    // for its row. That is a session that has ended, not a fault.
    if (err?.code === "ERR_SQLITE_ERROR" && /FOREIGN KEY constraint failed/.test(err.message) && req.user && !userById(db, req.user.id)) {
      return res.status(401).json({ error: "Please sign in." });
    }
    if (err instanceof Busy) return res.set("Retry-After", "5").status(503).json({ error: err.message });
    // The share itself would not take a write: not the guard's refusal, so its promise does not
    // hold. In DELETE journal mode every write, a delete included, needs room for its journal.
    // SQLITE_FULL (13) is a write the disk said it had no room for. SQLITE_IOERR_WRITE, _FSYNC,
    // _DIR_FSYNC and _TRUNCATE are writes that failed for a reason SQLite does not pass on: on a
    // network share a full quota may come back as one of these, and so may a fault, and
    // node:sqlite gives no errno to tell them apart. Neither was seen on Azure's share (issue #93).
    if (err?.code === "ERR_SQLITE_ERROR" && (err.errcode & 0xff) === 13) {
      console.error(`DATABASE FULL: SQLite could not write (${err.message}) for ${req.method} ${req.path} (issue #93).`);
      return res.status(507).json({ error: DISK_FULL });
    }
    if (err?.code === "ERR_SQLITE_ERROR" && WRITE_FAILED_CODES.has(err.errcode)) {
      console.error(
        `DATABASE WRITE FAILED: ${err.message} (SQLite error ${err.errcode}) for ${req.method} ${req.path}. ` +
          "On the share this may be a full quota (issue #93).",
      );
      return res.status(503).json({ error: WRITE_FAILED });
    }
    if (err?.type === "entity.too.large") {
      const photo = photoRoutes.includes(req.path);
      return res.status(413).json({ error: photo ? "That photo is too large." : "That request is too large." });
    }
    // Two requests for one new name: the one that got there second.
    if (err?.code === "ERR_SQLITE_ERROR" && err.message === "UNIQUE constraint failed: users.name") {
      return res.status(409).json({ error: "That name is taken." });
    }
    // Two accounts confirming one address at once (two copies of the server, during a deploy):
    // the one that got there second. Only ever said to whoever holds the address's link.
    if (err?.code === "ERR_SQLITE_ERROR" && err.message === "UNIQUE constraint failed: users.email") {
      return res.status(409).json({ error: TAKEN_ADDRESS });
    }
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Bad request." });
    // A malformed percent-encoding in the address (/api/meals/%ZZ/thumb): Express's router throws
    // a URIError decoding it. The caller's mistake, not a fault; the message is not sent.
    if (err instanceof URIError) return res.status(400).json({ error: "Bad request." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  return app;
}
