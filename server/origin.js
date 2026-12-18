// The origin check (issue #367): every request must prove it came through this site's own
// Cloudflare zone. Azure lets in only Cloudflare's addresses (azure/origin-access.json), but those
// addresses are shared by every Cloudflare customer, so an address says only that a request came
// from Cloudflare, not that it passed through this zone. A Transform Rule on the zone sets
// ORIGIN_HEADER to a secret on every request it sends here (replacing anything a visitor sent under
// that name), and the app setting ORIGIN_SECRET holds the same secret. With it set, a request that
// does not carry it is refused before anything else runs: no static file, no body read, no session,
// no throttle. With it unset, every request is let through, as before.
//
// ORIGIN_CHECK=report beside it refuses nothing: the check only marks the requests that carried a
// value, and /api/version tells each request which value it carried. That is how
// scripts/set-origin-secret.ps1 proves the rule reaches the app before any visitor can be refused.
// See "The origin check" in docs/hosting.md.

import crypto from "node:crypto";

/**
 * The header the zone's Transform Rule sets. Cloudflare's rules cannot set a name that starts
 * with `cf-` or `x-cf-`, so it is not one of Cloudflare's own.
 */
export const ORIGIN_HEADER = "X-Origin-Auth";

/** The header a refusal names its process in, as /api/version does in `process`. */
export const PROCESS_HEADER = "X-Process";

/** Shorter than this is not a secret: the server will not start with it. The script makes 43. */
export const MIN_SECRET_LENGTH = 32;

// Visible ASCII, no space and no comma: what a header carries unchanged. The comma is kept for
// the setting's own use, two values during a rotation; Node also joins two headers of one name
// with ", ", which so matches no secret.
const SECRET_CHARS = /^[\x21-\x2b\x2d-\x7e]+$/;

const BAD_SETTING =
  `ORIGIN_SECRET must be one value, or two separated by a comma while the secret is rotated, each at least ${MIN_SECRET_LENGTH} ` +
  "characters of letters, digits and punctuation, with no spaces (scripts/set-origin-secret.ps1 makes one). " +
  "Fix the setting or delete it. Its value is not printed.";
// A typo must stop the server, not quietly mean "refuse" or "check nothing".
const BAD_CHECK = "ORIGIN_CHECK may be report (nothing is refused; /api/version says what each request carried) or unset. Fix the setting or delete it.";
const NOTHING_TO_REPORT = "ORIGIN_CHECK=report needs ORIGIN_SECRET, the value to report on. Set both, or delete ORIGIN_CHECK.";

/** The values given, checked. Throws, naming no value, when they cannot be secrets. */
function checked(values) {
  if (!Array.isArray(values) || values.length > 2) throw new Error(BAD_SETTING);
  for (const v of values) {
    if (typeof v !== "string" || v.length < MIN_SECRET_LENGTH || !SECRET_CHARS.test(v)) throw new Error(BAD_SETTING);
  }
  return values;
}

/**
 * The check's settings: `secrets`, what ORIGIN_SECRET holds (none when it is unset or blank, which
 * leaves the check off; one value, or two separated by a comma during a rotation, either taken),
 * and `report`, true when ORIGIN_CHECK is `report`. Throws, naming no value, when ORIGIN_SECRET is
 * set to something that cannot be a secret, when ORIGIN_CHECK is anything else but blank, or when
 * it is `report` with no secret. So the server will not start on a weak, garbled or mistyped one.
 */
export function originFromEnv(env) {
  const raw = env.ORIGIN_SECRET;
  const secrets = raw === undefined || raw.trim() === "" ? [] : checked(raw.split(",").map((v) => v.trim()));
  const check = (env.ORIGIN_CHECK ?? "").trim();
  if (check !== "" && check !== "report") throw new Error(BAD_CHECK);
  if (check === "report" && !secrets.length) throw new Error(NOTHING_TO_REPORT);
  return { secrets, report: check === "report" };
}

/** What the log says at start about the check. Names how many values there are, never what they are. */
export function originSaid({ secrets, report }) {
  if (!secrets.length) {
    return `ORIGIN_SECRET is not set, so no request is asked for ${ORIGIN_HEADER} (docs/hosting.md, "The origin check").`;
  }
  const held = secrets.length === 1 ? "one value" : "two values (a rotation is under way)";
  if (report) {
    return `ORIGIN_SECRET holds ${held} and ORIGIN_CHECK=report: no request is refused, and /api/version says which value a request carried in ${ORIGIN_HEADER}.`;
  }
  return `ORIGIN_SECRET holds ${held}: a request without one of them in ${ORIGIN_HEADER} is refused with 403.`;
}

const digest = (value) => crypto.createHash("sha256").update(value).digest();

// The requests the check let through, each with the value it carried: 1 or 2 for ORIGIN_SECRET's
// first or second, 0 when the check is off. clientAddress (throttle.js) believes CF-Connecting-IP
// only on one of these, so a route mounted before the check can never be told a visitor's
// address, and in report mode neither can a request that carried no value.
const passed = new WeakMap();

/** True when the request went through the origin check and was let through on its own merits. */
export const passedOriginCheck = (req) => passed.has(req);

/** Which of ORIGIN_SECRET's values the request carried: 1 or 2, or 0 for neither (or the check off). */
export const originValueCarried = (req) => passed.get(req) ?? 0;

/**
 * The check, to be mounted before every other handler. `secrets` and `report` are what
 * originFromEnv gave; with no secrets every request is let through. Otherwise a request is let
 * through only when the header holds one of them exactly, and in report mode every request is let
 * through but only those are marked. The comparison is of SHA-256 digests, compared with
 * timingSafeEqual against every secret whatever the first answer, so the time it takes says
 * nothing about how much of a value was right, nor how long the secret is. `processId` is named
 * in a refusal, so a script can tell which process refused it.
 */
export function makeOriginCheck(secrets = [], { report = false, processId = "" } = {}) {
  const wanted = checked(secrets).map(digest);
  if (report && !wanted.length) throw new Error(NOTHING_TO_REPORT);
  const key = ORIGIN_HEADER.toLowerCase();
  return function originCheck(req, res, next) {
    if (!wanted.length) {
      passed.set(req, 0);
      return next();
    }
    const sent = req.headers[key];
    let carried = 0;
    if (typeof sent === "string") {
      const got = digest(sent);
      wanted.forEach((w, i) => {
        if (crypto.timingSafeEqual(got, w)) carried = i + 1;
      });
    }
    if (carried) passed.set(req, carried);
    else if (!report) return refuse(res, processId);
    next();
  };
}

/**
 * The same short answer whatever was wrong, and nothing about why. The connection is closed after
 * it, so the rest of a body sent with the request is not read off the wire to make way for another
 * request. `no-store`, so no cache in between keeps a refusal for a page once the cause is put
 * right. The process id says only which run of the server answered (docs/hosting.md).
 */
function refuse(res, processId) {
  res.status(403).set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  if (processId) res.set(PROCESS_HEADER, processId);
  res.end("Forbidden\n");
}
