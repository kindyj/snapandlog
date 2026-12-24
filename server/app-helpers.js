// The module-level helpers that server/app.js and the area modules share, needing nothing of createApp (no app, database,
// setting or clock): HttpError and parse, the day schemas, the rules for an account's name, a
// sign-up's ad tag and an email address, the check of a photo's first bytes and the photo the estimate
// and the label read take (ImageDataUrl, with the API's limit on one, MAX_IMAGE_BASE64), the app's
// version numbers, `many` (a number as a limit's message writes it), the messages for a write the disk
// refused, and `strictContext`, which makes a name createApp's ctx does not hold throw. Nothing here
// keeps state either: a module is evaluated once, so every app a process builds would share it.
// This file imports nothing from server/app.js; server/app.js imports from it, and still exports
// every name it exported before these moved here.
import crypto from "node:crypto";
import { z } from "zod";

// How long a browser may keep a meal photo, in seconds: the photo route sends it as `max-age`, and
// the marker of a browser that has been signed in (`server/auth.js`) lasts this long beyond the
// session, so the two cannot drift apart.
export const PHOTO_CACHE_SECONDS = 31536000;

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
// A special date that repeats every year may be a birthday with its real year: the one day that can fall
// before 2000.
const YearlyDay = calendarDay(1900);
// Sign-up has refused longer names and passwords from the start, so no account has one.
const NAME_MAX = 30;
const PASSWORD_MAX = 200;
// The one count of a password's length. The longest password is PASSWORD_MAX characters, counted in
// Unicode code points by zod's own `max`: a character outside the basic plane, such as U+1F600, is one
// code point and two UTF-16 units, and an emoji made of several code points counts each one. Sign-up
// and the reset by email get it through `Credentials`; sign-in and every route that confirms with a
// password ask `passwordTooLong`, which is this same schema, never `.length` (UTF-16 units), which
// refused a password that sign-up had accepted (kindyj/snapandlog#44). The hash takes the password's
// bytes whatever their number (`crypto.scrypt`), so the count limits what is accepted, not what can
// be hashed.
const PasswordMax = z.string().max(PASSWORD_MAX);
const passwordTooLong = (password) => !PasswordMax.safeParse(password).success;
/**
 * A field of a request's body that has to be text, such as a password: the string as sent, or "" for
 * anything else. A password is at least 8 characters, sign-up takes no empty name and an empty invite
 * code closes sign-up, so where one of those is checked, a value that is not text is answered and
 * counted as a wrong one.
 */
const textSent = (value) => (typeof value === "string" ? value : "");
// Only a string here: accountName cleans it, refuses one that shows nothing, and holds it to NAME_MAX.
const Name = z.string();
const Credentials = z.object({
  name: Name,
  password: PasswordMax.min(8),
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

const ImageDataUrl = z
  .string()
  .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, "That is not a photo.")
  .refine(bytesMatchType, "That is not a photo.");
const MAX_IMAGE_BASE64 = 5 * 1024 * 1024; // the API's per-image limit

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

const many = (n) => n.toLocaleString("en-US"); // 30000 as "30,000", in a limit's message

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

// The names an `await` and JSON.stringify look up on any object, to ask whether it is a promise or
// has a JSON form of its own. On ctx they read as on a plain object, undefined, rather than throw; no
// area has a value by either name.
const ASKED_OF_ANY_OBJECT = new Set(["then", "toJSON"]);
/**
 * createApp's ctx (server/app.js), made so that reading a name it does not hold throws, naming it. A
 * module's register function destructures ctx in its parameter list, so a name missing from ctx, or
 * misspelt, throws when createApp calls it, instead of being undefined until a request reaches the
 * line that uses it (where an option whose default is off would pass every test as off). A name ctx
 * holds reads as on the object itself, whatever its value (undefined too), a getter included, whose
 * own ReferenceError for a const not yet declared is thrown as before. Only string keys are checked:
 * a symbol (Symbol.toPrimitive, Symbol.iterator, util.inspect's) reads as on the object. `in`,
 * Object.keys, util.inspect and a debugger see the object without asking the check; a spread or a
 * rest pattern (`{ ...ctx }`) asks it once for each name the object holds, which passes, and so runs
 * each getter.
 */
function strictContext(values) {
  return new Proxy(values, {
    get(target, key, receiver) {
      if (typeof key === "string" && !(key in target) && !ASKED_OF_ANY_OBJECT.has(key)) {
        throw new Error(`createApp's ctx holds no "${key}": add it where ctx is built in server/app.js, or correct the name.`);
      }
      return Reflect.get(target, key, receiver);
    },
  });
}

export {
  Credentials, DISK_FULL, Day, HttpError, ImageDataUrl, LooseDay, MAX_IMAGE_BASE64, NAME_MAX, Name, PASSWORD_MAX, WRITE_FAILED, WRITE_FAILED_CODES, YearlyDay,
  appVersion, bytesMatchType, many, parse, passwordTooLong, strictContext, textSent, versionBefore,
};
