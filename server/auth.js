import crypto from "node:crypto";
import { PHOTO_CACHE_SECONDS } from "./app-helpers.js";

// A session ends this long after the sign-in that made it, however much it is used, and the
// server is what ends it (`sessions.expires_at`); the cookie's own age only tidies the browser.
// 30 days is NIST SP 800-63B-4's limit for a sign-in of this strength (AAL1, section 2.1.3:
// an overall timeout "SHOULD be no more than 30 days"; an inactivity timeout is optional).
export const SESSION_DAYS = 30;
// The session cookie. Over https it carries the `__Host-` prefix (NIST SP 800-63B-4 section
// 5.1.1; OWASP's session cheat sheet): a browser then takes it only from this exact host, over
// https, with Path=/ and no Domain, so no other host under the domain can plant or replace it.
// Plain http (local development) cannot use the prefix and keeps the bare name.
const OLD_COOKIE = "sid";
const HOST_COOKIE = "__Host-sid";
export const sessionCookieName = (secure) => (secure ? HOST_COOKIE : OLD_COOKIE);
// The marker of a browser that has been signed in. Its value is always "1": it says nothing of who,
// and signs nobody in (`currentUser` never reads it). It outlives the session so that the server
// can tell a sign-in that ran out from a browser that never signed in, and ask the browser to empty
// its cache then (`hadSession`). It lasts the session's days plus the year a browser may keep a meal
// photo (`PHOTO_CACHE_SECONDS`, server/app-helpers.js, the photo route's `max-age`), so it is still there for as long
// as a copy kept during the last day of a session can be. The same rules as the session cookie:
// `__Host-` over https, the bare name over plain http, and no cookie for the app.
const SEEN_COOKIE = "was-in";
const HOST_SEEN_COOKIE = "__Host-was-in";
const seenCookieName = (secure) => (secure ? HOST_SEEN_COOKIE : SEEN_COOKIE);
export const SEEN_SECONDS = SESSION_DAYS * 86400 + PHOTO_CACHE_SECONDS;
// Until 2026-12-01 the live site named the cookie `sid`. Over https the bare `sid` is no longer
// read to sign anyone in (issue #148): it is the plantable name, so honouring it, for any
// session, let whoever planted `sid=<their own token>` sign a signed-out visitor in to their
// account. A browser that held only `sid` signs in once more. `sid` is still read in
// `startSession`, only to end a session the browser presented, and cleared on sign-out.

// ---------- the iPhone app (issue #281) ----------
//
// The app is not a browser. Its session is the same kind of row as a browser's, but its token
// travels as `Authorization: Bearer <token>`, and every request it makes says the app's version
// in this header (checked in app.js). A request carrying either one is the app's, and a request
// from the app is never a cookie request: no cookie it carries is read (`readCookie`), and no
// cookie is set or cleared on its answer (`setCookie`). So a cookie in the app's cookie jar can
// neither sign it in nor be ended by it, and a page's request is handled exactly as before.
export const APP_VERSION_HEADER = "snaplog-app-version";

/**
 * The token of `Authorization: Bearer <token>`: '' when the scheme is Bearer and no token
 * follows, null when the request has no such header. The scheme is matched in any case (RFC 9110
 * section 11.1); another scheme, such as a browser's cached Basic, is not a bearer token.
 */
export function bearerToken(req) {
  const m = /^bearer(?:[ \t]+(.*))?$/i.exec(req.headers.authorization ?? "");
  return m ? (m[1] ?? "").trim() : null;
}

/** True for a request from the app: one that says the app's version, or carries a bearer token. */
export function fromApp(req) {
  return req.headers[APP_VERSION_HEADER] !== undefined || bearerToken(req) !== null;
}

// ---------- passwords ----------
//
// A password is kept as an scrypt hash written "$scrypt$ln=14,r=8,p=5$<salt>$<hash>" (salt and
// hash in base64), so each hash says what it cost to make and the cost can be raised later
// without breaking the hashes already stored. Hashes made before 2026-12-01 are "<salt>:<hash>"
// in hex, made at Node's defaults: N=2^14, r=8, p=1.

/** What a new hash costs: N = 2^ln, r and p. 16 MiB and five times Node's default work; OWASP lists it. */
export const HASH_COST = { ln: 14, r: 8, p: 5 };
// Node's own ceiling on scrypt's memory. No stored hash may ask for more, so a bad row can
// only ever be a wrong password, never an error. A HASH_COST that needs more must raise it.
const MAX_MEM = 32 * 1024 * 1024;
const PHC = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const LEGACY = /^([0-9a-f]{32}):([0-9a-f]{64})$/;

/** A stored hash taken apart, or null for anything that is not a well-formed hash ('' included). */
function readHash(stored) {
  const text = String(stored ?? "");
  const legacy = LEGACY.exec(text);
  if (legacy) return { ln: 14, r: 8, p: 1, salt: Buffer.from(legacy[1], "hex"), hash: Buffer.from(legacy[2], "hex") };
  const m = PHC.exec(text);
  if (!m) return null;
  const [ln, r, p] = [m[1], m[2], m[3]].map(Number);
  if (ln < 1 || r < 1 || r > 32 || p < 1 || p > 16 || 128 * r * (2 ** ln + p + 2) > MAX_MEM) return null;
  return { ln, r, p, salt: Buffer.from(m[4], "base64"), hash: Buffer.from(m[5], "base64") };
}

const base64 = (bytes) => bytes.toString("base64").replace(/=+$/, "");

function derive(password, salt, { ln, r, p }, length) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, length, { N: 2 ** ln, r, p, maxmem: MAX_MEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

// Hashing runs on libuv's pool of 4 threads, which the server's file reads share. One hash runs
// at a time and 8 more wait their turn; past that a sign-in is refused as busy, so a burst
// queues instead of taking the CPU, and the queue cannot grow without bound.
//
// Sized on 2026-12-02 (issue #161) for a MEASURED 983 ms per hash on the live host as it was
// then, a B1 with ONE core shared with two other apps: two hashes at once cannot overlap on one
// core (each takes twice as long, the throughput is the same, and more of the core goes to this
// app), and 9 places are about 9 seconds of work, the longest a person should be made to wait.
// The plan has had 2 cores since 2026-12-03 and these numbers are still the one-core sizing. If
// HASH_COST or the host changes, measure again (the "Hash timings" log lines) and size these
// again: about 8 to 10 seconds of work in all.
const MAX_HASHING = 1;
const MAX_WAITING = 8;
let hashing = 0;
const waiting = [];
// True while the start-up measurement holds the running place, which then costs a real request
// nothing: one more may wait, so the measurement never makes a real sign-in a 503.
let probing = false;

export class Busy extends Error {
  constructor() {
    super("The server is busy. Try again in a few seconds.");
  }
}

/**
 * Throws Busy when a hash could neither start nor wait just now. A hash or check asked for
 * straight after this, with nothing awaited in between, is sure of its place.
 */
export function checkHashRoom() {
  if (hashing >= MAX_HASHING && waiting.length >= MAX_WAITING + (probing ? 1 : 0)) throw new Busy();
}

// ---------- how long hashes take here (issue #161) ----------
//
// The log gets one line a minute at most, while hashes are being made: for each kind of work
// and cost, how many ran, and the least, median and most milliseconds one took once it had its
// place, and the longest anyone waited for a place. Bare numbers: nothing that names a person,
// an address or a request, and the same numbers whether the password was right or not. Nothing
// here is ever sent to a client, so it gives away nothing a visitor could time.
const TIMING_WINDOW_MS = 60_000;
const TIMING_KEEP = 1000; // readings kept per kind for the median; n, min and max stay exact
let timingLog = (line) => console.log(line);
const timings = new Map();
let timingTimer = null;

/** Where the timing line goes (tests); no argument puts it back on the console. */
export function setHashTimingLog(fn) {
  timingLog = fn ?? ((line) => console.log(line));
}

function recordTiming(op, cost, ranMs, waitedMs) {
  try {
    const key = `${op} ln=${cost.ln},r=${cost.r},p=${cost.p}`;
    let t = timings.get(key);
    if (!t) timings.set(key, (t = { n: 0, ran: [], min: Infinity, max: 0, waitMax: 0 }));
    t.n += 1;
    if (t.ran.length < TIMING_KEEP) t.ran.push(ranMs);
    t.min = Math.min(t.min, ranMs);
    t.max = Math.max(t.max, ranMs);
    t.waitMax = Math.max(t.waitMax, waitedMs);
    if (!timingTimer) {
      timingTimer = setTimeout(flushHashTimings, TIMING_WINDOW_MS);
      timingTimer.unref();
    }
  } catch {
    // measuring must never fail a sign-in
  }
}

/** Writes the timing line now, for what was recorded since the last one. Does nothing with nothing recorded. */
export function flushHashTimings() {
  clearTimeout(timingTimer);
  timingTimer = null;
  if (!timings.size) return;
  const parts = [...timings].map(([key, t]) => {
    const sorted = [...t.ran].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    return `${key} n=${t.n} min=${Math.round(t.min)} median=${Math.round(median)} max=${Math.round(t.max)} waited-max=${Math.round(t.waitMax)}`;
  });
  timings.clear();
  timingLog(`Hash timings (ms, since the last line): ${parts.join("; ")}.`);
}

async function gated(op, cost, fn) {
  checkHashRoom(); // the place is taken before anything is awaited
  const asked = performance.now();
  if (hashing < MAX_HASHING) hashing += 1;
  else await new Promise((resolve) => waiting.push(resolve)); // handed the slot of a hash that finished
  const started = performance.now();
  try {
    return await fn();
  } finally {
    recordTiming(op, cost, performance.now() - started, started - asked);
    const next = waiting.shift();
    if (next) next();
    else hashing -= 1;
  }
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await gated("hash", HASH_COST, () => derive(password, salt, HASH_COST, 32));
  const { ln, r, p } = HASH_COST;
  return `$scrypt$ln=${ln},r=${r},p=${p}$${base64(salt)}$${base64(hash)}`;
}

// What a password is checked against when there is nothing to check it against: no such name,
// an account made through Google, or a stored value that is not a hash. Every wrong sign-in
// then costs the same, so the time taken does not tell which names have a password.
const DUMMY = { ...HASH_COST, salt: crypto.randomBytes(16), hash: crypto.randomBytes(32) };

/**
 * Whether the password matches the stored hash. An account made with Google stores '', and
 * that, like anything else that is not a well-formed hash, matches nothing.
 */
export async function verifyPassword(password, stored) {
  const found = readHash(stored);
  const against = found ?? DUMMY;
  const same = await gated("verify", against, async () => {
    const key = await derive(password, against.salt, against, against.hash.length);
    // An old hash costs a fifth of a new one. The rest is spent here, so that accounts nobody
    // has signed in to since the cost went up do not fail faster than the others. This lines
    // up only while the old and new costs share N and r.
    if (against.ln === HASH_COST.ln && against.r === HASH_COST.r && against.p < HASH_COST.p) {
      await derive(password, against.salt, { ...against, p: HASH_COST.p - against.p }, against.hash.length);
    }
    return crypto.timingSafeEqual(key, against.hash);
  });
  return found !== null && same;
}

/** True for a well-formed hash made at another cost than a new one would be. */
export function needsRehash(stored) {
  const found = readHash(stored);
  return found !== null && (found.ln !== HASH_COST.ln || found.r !== HASH_COST.r || found.p !== HASH_COST.p);
}

/**
 * How many milliseconds one new hash takes on this machine, or null when a real hash is running
 * or waiting (then the figure would be the host's busyness, and the real timings are logged
 * anyway). It runs only on an idle gate, and a real request that arrives meanwhile waits behind
 * it, at most one hash, and is never refused because of it (see `probing`).
 */
export async function timeOneHash() {
  if (hashing > 0 || waiting.length > 0) return null;
  probing = true; // hashPassword takes the running place before anything is awaited
  try {
    const started = performance.now();
    await hashPassword("timing");
    return Math.round(performance.now() - started);
  } finally {
    probing = false;
  }
}

export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export const randomToken = () => crypto.randomBytes(32).toString("base64url");
export const sha = (token) => crypto.createHash("sha256").update(token).digest("hex");

/** A cookie the request carries, or null. Always null for a request from the app (#281). */
export function readCookie(req, name) {
  if (fromApp(req)) return null;
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/**
 * Sets a cookie the page's script cannot read. A `maxAge` of 0 removes it. Several can be set on
 * one reply. Nothing is set on an answer to the app (#281), which keeps its session as a token.
 */
export function setCookie(res, name, value, { maxAge, path = "/", secure = false }) {
  if (fromApp(res.req)) return;
  res.append(
    "Set-Cookie",
    `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`,
  );
}

/**
 * A mark of the session this browser holds, or null with none. It can be handed back to the
 * browser and compared later: it says "the same session" without giving the session away.
 */
export function sessionMark(req, secure) {
  const token = sessionToken(req, secure);
  return token ? sha(`mark:${token}`) : null;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * The session token this request sent, or null: the app's bearer token, or else the cookie under
 * the one name this site uses. A request from the app is never signed in by a cookie.
 */
function sessionToken(req, secure) {
  if (fromApp(req)) return bearerToken(req) || null;
  return readCookie(req, sessionCookieName(secure));
}

/** True when this browser sent a session cookie, under the one name this site uses, live or not. Never for the app. */
export function carriesSession(req, secure) {
  return Boolean(readCookie(req, sessionCookieName(secure)));
}

/**
 * True when this browser sent the marker that it has been signed in, whether or not it still
 * holds a session cookie. Used only to tell a sign-in that ran out from a browser that never
 * signed in; it signs nobody in. Never for the app.
 */
export function hadSession(req, secure) {
  return Boolean(readCookie(req, seenCookieName(secure)));
}

/** Gives this browser the marker, with its full life. Nothing for the app. */
export function setSeenCookie(res, secure) {
  setCookie(res, seenCookieName(secure), "1", { maxAge: SEEN_SECONDS, secure });
}

/** Removes the marker from this browser. */
export function clearSeenCookie(res, secure) {
  setCookie(res, seenCookieName(secure), "", { maxAge: 0, secure });
}

/** Removes the session cookie and the marker from this browser, under the old name too over https. */
export function clearSessionCookie(res, secure) {
  setCookie(res, sessionCookieName(secure), "", { maxAge: 0, secure });
  clearSeenCookie(res, secure);
  if (secure) setCookie(res, OLD_COOKIE, "", { maxAge: 0, secure });
}

/**
 * Signs this browser, or the app, in. Every sign-in also tidies the table: expired sessions,
 * anyone's, are deleted, and the person keeps only their newest `keep` sessions, so signing in
 * over and over cannot grow it without end. The one just made is always the newest.
 *
 * A browser is given the session as its cookie, and this answers null. The app (#281) is given
 * no cookie, and this answers the token, for the caller to send back in the body: so a token is
 * only ever in an answer to a request that said it was the app, and never reaches a page's script.
 */
export function startSession(db, res, userId, secure, keep) {
  const token = randomToken();
  const maxAge = SESSION_DAYS * 86400;
  const now = nowSeconds();
  const app = fromApp(res.req);
  // A browser never holds two sessions, nor does the app: whatever this one presented (the app's
  // bearer token, or a browser's cookie under either name) ends now. It is found only by the token
  // the request carried, so a sign-in can end no session whose secret its sender did not already hold.
  const presented = app ? [bearerToken(res.req)] : [readCookie(res.req, OLD_COOKIE), readCookie(res.req, HOST_COOKIE)];
  for (const held of presented) {
    if (held) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(held));
  }
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha(token), userId, now + maxAge);
  // A new row's rowid is above every other row's, so the highest rowids are the newest sessions.
  db.prepare(
    `DELETE FROM sessions WHERE user_id = ? AND rowid NOT IN
       (SELECT rowid FROM sessions WHERE user_id = ? ORDER BY rowid DESC LIMIT ?)`,
  ).run(userId, userId, keep);
  if (app) return token;
  setCookie(res, sessionCookieName(secure), token, { maxAge, secure });
  setSeenCookie(res, secure);
  // A browser signing in again from before the rename: its old cookie is of no more use.
  if (secure && readCookie(res.req, OLD_COOKIE)) setCookie(res, OLD_COOKIE, "", { maxAge: 0, secure });
  return null;
}

export function endSession(db, req, res, secure) {
  const token = sessionToken(req, secure);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
  clearSessionCookie(res, secure);
}

/** Signs the person out of every browser, this one included. Answers how many sessions ended. */
export function endAllSessions(db, res, userId, secure) {
  const { changes } = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  clearSessionCookie(res, secure);
  return Number(changes);
}

// What the app knows about a person. has_password is 0 for an account that can only be
// reached through Google or Apple; google_email is NULL unless a Google account is linked, and then
// '' (Google's address is not kept), and apple_email is NULL unless an Apple account is linked, and
// then its address, or '' when Apple gave none (issue #51).
// email is the address the person gave (issue #5), and
// email_verified_at when its link was opened; both NULL until then. health_consent_version and
// health_consent_at are the newest of the person's consents to the collection of their health data
// (issue #260, table health_consents), NULL with none; open_signup is 1 on an account made with no
// invite code (issue #65).
const USER = `
  SELECT u.id, u.name, u.role, u.calorie_goal, u.sex, u.birth_year, u.height_in, u.activity,
         u.pace_pct, u.goal_weight_lb, u.protein_goal_g, u.goal_day, u.plan_start_day, u.waist_in, u.waist_weight_lb,
         u.shirt_size, u.shirt_weight_lb, u.email, u.email_verified_at, u.open_signup,
         (SELECT c.version FROM health_consents c WHERE c.user_id = u.id ORDER BY c.id DESC LIMIT 1) AS health_consent_version,
         (SELECT c.agreed_at FROM health_consents c WHERE c.user_id = u.id ORDER BY c.id DESC LIMIT 1) AS health_consent_at,
         (u.pass_hash != '') AS has_password,
         (SELECT i.email FROM identities i WHERE i.user_id = u.id AND i.provider = 'google') AS google_email,
         (SELECT i.email FROM identities i WHERE i.user_id = u.id AND i.provider = 'apple') AS apple_email
    FROM users u`;

export function userById(db, id) {
  return db.prepare(`${USER} WHERE u.id = ?`).get(id) || null;
}

export function currentUser(db, req, secure) {
  const token = sessionToken(req, secure);
  if (!token) return null;
  return (
    db
      .prepare(`${USER} JOIN sessions s ON s.user_id = u.id WHERE s.token_hash = ? AND s.expires_at > ?`)
      .get(sha(token), nowSeconds()) || null
  );
}
