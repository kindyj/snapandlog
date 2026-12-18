import crypto from "node:crypto";

// Sign in with Apple, for the iPhone app (issue #51). This is the only file that talks to Apple:
// it fetches Apple's public keys and checks an identity token against them. The app gets the token
// from Apple's own sheet on the phone and sends it to the server, which never sees the person's
// Apple password and holds no Apple secret for this.
//
// What an identity token is, and how to check one, is from Apple's pages read on 2026-12-08:
// "id_token" (Sign in with Apple JS) for the claims, and "Verifying a user" for the checks: the
// signature against Apple's public key, the nonce, `iss` is https://appleid.apple.com, `aud` is the
// app's client id (its bundle id), and the time is before `exp`. That page says "JWS E256"; Apple's
// keys at KEYS_URL, read the same day, were three RSA keys of 2048 bits, each `alg: RS256`, so RS256
// is the one algorithm taken.
const KEYS_URL = "https://appleid.apple.com/auth/keys";
export const APPLE_ISSUER = "https://appleid.apple.com";
const ALG = "RS256";

const TIMEOUT_MS = 8000;
// Apple's key list answers `Cache-Control: no-store` and says nothing of how long a key lasts. The
// list is fetched again when a token names a key it does not have, at most once a minute whatever
// is sent (a made-up key id must not make the server ask Apple each time), and when it is a day old,
// so a key Apple has taken off its list stops being trusted within a day.
const KEYS_REFETCH_MS = 60 * 1000;
const KEYS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// No real identity token is near this; it is checked before anything is decoded.
const TOKEN_MAX = 8192;

/**
 * Why an Apple sign-in could not be trusted. The message is for the log, not for the person.
 * `outage` is true when the fault is Apple's (its keys could not be had), not anything the app
 * sent: the server does not count those against the visitor (see the Apple routes in app.js).
 */
export class AppleError extends Error {
  constructor(message, { outage = false } = {}) {
    super(message);
    this.outage = outage;
  }
}

const fromBase64Url = (text) => Buffer.from(text, "base64url");
function jsonPart(part) {
  try {
    const value = JSON.parse(fromBase64Url(part).toString("utf8"));
    if (value && typeof value === "object") return value;
  } catch {
    // below
  }
  throw new AppleError("The identity token is not readable.");
}
/** A claim Apple sends as a string or a Boolean ("true" or true; Apple's "id_token" page). */
const flag = (value) => value === true || value === "true";
const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * The nonce claim the token must carry for the raw nonce the app was given: its SHA-256, in
 * lower-case hex. The app passes this to Apple as the request's nonce, and Apple puts it into the
 * identity token unchanged (Firebase's guide to Sign in with Apple on iOS: "You will send the SHA256
 * hash of the nonce with your sign-in request, which Apple will pass unchanged in the response").
 * So the token alone, if it leaked, does not carry the value the server wants sent beside it.
 */
export const nonceClaim = (raw) => crypto.createHash("sha256").update(String(raw)).digest("hex");

/**
 * Checks identity tokens from Sign in with Apple. `clientId` is the iPhone app's bundle id, which
 * Apple puts in `aud`. `fetch` and `now` are for the tests.
 *
 * The person is known by `subject`, Apple's own id for them, which Apple says is stable and the
 * same for every app of one developer team. The email can change, can be Apple's relay address,
 * and must never be what an account is found by.
 */
export function makeApple({ clientId, fetch = globalThis.fetch, now = Date.now }) {
  let keys = new Map(); // kid -> public key
  let keysAt = -Infinity; // when the list in `keys` was fetched
  let triedAt = -Infinity; // when it was last asked for, whatever came of it
  let lastFailed = false; // whether that last ask failed
  let loading = null; // the ask under way, which every check that needs it waits on

  async function readKeys() {
    // Any failure here is Apple's: the address is fixed, and nothing the visitor sent reaches it.
    let body;
    try {
      const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new AppleError(`Apple's keys answered ${res.status}.`, { outage: true });
      body = await res.json();
    } catch (err) {
      throw err instanceof AppleError ? err : new AppleError(`Apple's keys could not be read: ${err?.name ?? "error"}`, { outage: true });
    }
    const listed = new Map();
    for (const k of Array.isArray(body?.keys) ? body.keys : []) {
      if (k?.kty !== "RSA" || typeof k.kid !== "string" || !k.kid) continue;
      if ((k.alg !== undefined && k.alg !== ALG) || (k.use !== undefined && k.use !== "sig")) continue;
      try {
        listed.set(k.kid, crypto.createPublicKey({ key: k, format: "jwk" }));
      } catch {
        // a key that is not one is left out; the others still serve
      }
    }
    if (!listed.size) throw new AppleError("Apple's key list had no RSA signing key in it.", { outage: true });
    return listed;
  }

  async function signingKey(kid) {
    const wanted = !keys.has(kid) || now() - keysAt > KEYS_MAX_AGE_MS;
    if (wanted && !loading && now() - triedAt > KEYS_REFETCH_MS) {
      triedAt = now();
      loading = readKeys()
        .then(
          (listed) => {
            keys = listed;
            keysAt = now();
            lastFailed = false;
          },
          (err) => {
            lastFailed = true;
            throw err;
          },
        )
        .finally(() => {
          loading = null;
        });
    }
    if (wanted && loading) {
      try {
        await loading;
      } catch (err) {
        if (!keys.has(kid)) throw err; // a day-old list still serves a key it has
      }
    }
    const key = keys.get(kid);
    if (key) return key;
    // Not on the list. If the list could not be had lately, that is Apple's trouble, not the token's.
    if (lastFailed) throw new AppleError("Apple's keys could not be had lately, so the token's key is not known.", { outage: true });
    throw new AppleError("The identity token is signed with a key Apple does not list.");
  }

  return {
    /**
     * Checks an identity token is Apple's, for this app, still valid, and carries `nonce` (the
     * claim the server expects, nonceClaim of the raw nonce it handed out). Returns who it names:
     * { subject, email, emailVerified, privateEmail }. Throws an AppleError: with `outage` when
     * Apple's keys could not be had, without it for anything a made-up token comes to.
     */
    async verifyIdentityToken(identityToken, nonce) {
      if (typeof identityToken !== "string" || !identityToken || identityToken.length > TOKEN_MAX) {
        throw new AppleError("There is no identity token.");
      }
      const parts = identityToken.split(".");
      if (parts.length !== 3) throw new AppleError("There is no identity token.");
      const [head, payload, signature] = parts;
      const header = jsonPart(head);
      // Only the one algorithm Apple signs with. Reading it from the token would let the token
      // choose how it is checked: "none", or an HMAC keyed with Apple's public key.
      if (header.alg !== ALG) throw new AppleError(`The identity token uses ${JSON.stringify(header.alg)?.slice(0, 20)}, not ${ALG}.`);
      const key = await signingKey(typeof header.kid === "string" ? header.kid : "");
      if (!crypto.verify("RSA-SHA256", Buffer.from(`${head}.${payload}`), key, fromBase64Url(signature))) {
        throw new AppleError("The identity token's signature is wrong.");
      }
      const claims = jsonPart(payload);
      if (claims.iss !== APPLE_ISSUER) throw new AppleError("The identity token is not from Apple.");
      if (claims.aud !== clientId) throw new AppleError("The identity token is for another app.");
      if (!(Number(claims.exp) * 1000 > now())) throw new AppleError("The identity token has expired.");
      // Always required: every iPhone the app runs on supports it (nonce_supported is for platforms
      // that do not, and Apple's page says to fail when it is true and the nonce is missing).
      if (typeof nonce !== "string" || !nonce || typeof claims.nonce !== "string" || !safeSame(claims.nonce, nonce)) {
        throw new AppleError("The identity token is from another sign-in.");
      }
      if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) {
        throw new AppleError("The identity token names nobody.");
      }
      return {
        subject: claims.sub,
        email: text(claims.email).slice(0, 254),
        emailVerified: flag(claims.email_verified),
        privateEmail: flag(claims.is_private_email),
      };
    },
  };
}

function safeSame(a, b) {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * For trying the app without Apple (FAKE_APPLE=1), and for the tests. Its identity token is the
 * text `fake:<who>:<nonce claim>` (fakeAppleToken), and whoever it names is who the person is,
 * Apple id `fake-<who>`. It still wants the nonce claim the server expects. Anyone can be anyone,
 * so it must never run on a real site.
 */
export const fakeApple = {
  verifyIdentityToken: async (identityToken, nonce) => {
    const m = /^fake:([a-z0-9-]{1,40}):([0-9a-f]{64})$/.exec(String(identityToken ?? ""));
    if (!m || m[1] === "broken") throw new AppleError("The fake Apple was asked to fail.");
    if (m[2] !== nonce) throw new AppleError("The identity token is from another sign-in.");
    return { subject: `fake-${m[1]}`, email: `${m[1]}@privaterelay.example`, emailVerified: true, privateEmail: true };
  },
};
/** A token fakeApple takes, for the Apple account `who`, made for the raw nonce the server gave out. */
export const fakeAppleToken = (who, rawNonce) => `fake:${who}:${nonceClaim(rawNonce)}`;

/**
 * Sign in with Apple as the environment sets it up: { apple, fake, off }. On with APPLE_CLIENT_ID
 * (the app's bundle id); `off` says why not, for the log. FAKE_APPLE=1 stands in for Apple, and the
 * server will not start with it on a real site (COOKIE_SECURE=1 or an https PUBLIC_URL), as with
 * FAKE_GOOGLE.
 */
export function appleFromEnv(env, { realSite }) {
  if (env.FAKE_APPLE === "1") {
    if (realSite) throw new Error("FAKE_APPLE=1 signs anyone in with no Apple at all. Remove it: this is a real site.");
    return { apple: fakeApple, fake: true, off: "" };
  }
  const clientId = String(env.APPLE_CLIENT_ID ?? "").trim();
  if (!clientId) return { apple: null, fake: false, off: "APPLE_CLIENT_ID is not set" };
  // A bundle id: letters, digits, hyphens and dots (Apple's CFBundleIdentifier).
  if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(clientId)) {
    return { apple: null, fake: false, off: "APPLE_CLIENT_ID is not an app's bundle id (such as com.snapandlog.app)" };
  }
  return { apple: makeApple({ clientId }), fake: false, off: "" };
}

// ---------- the nonce ----------
//
// A nonce is what tells a fresh Apple sign-in from a replayed identity token. The app asks the
// server for one, passes nonceClaim(nonce) to Apple as the request's nonce, and sends the token and
// the raw nonce back. The server takes it only if it handed it out, for this purpose, less than
// NONCE_SECONDS ago, and it has not been used: once a token has been taken with it, it is spent.
//
// Handing one out stores nothing. A nonce is `<expiry>.<random>.<mac>`: when it runs out (whole
// seconds since 1970), 32 random bytes, and an HMAC-SHA-256 of both, of its purpose ("signin" or
// "delete") and of what it is bound to (for a deletion, the mark of the session that asked), under
// a key made at start and never stored. So a nonce cannot be made up, nor used for another purpose
// or another session, and a flood of asks costs no memory. Only spent nonces are kept, until they
// run out: one for each identity token that passed every check of Apple's, so they are bounded by
// real Apple sign-ins in NONCE_SECONDS, not by anything a visitor can send. A restart makes a new
// key, so every nonce handed out before it stops working, and a spent one cannot come back.
export const NONCE_SECONDS = 10 * 60;
const NONCE = /^(\d{1,12})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

export function makeAppleNonces({ now = Date.now, key = crypto.randomBytes(32) } = {}) {
  const spent = new Map(); // nonce claim -> when its nonce runs out (ms)
  const mac = (purpose, bind, body) => crypto.createHmac("sha256", key).update(`${purpose}\n${bind}\n${body}`).digest("base64url");
  const parse = (nonce) => (typeof nonce === "string" ? NONCE.exec(nonce) : null);

  return {
    seconds: NONCE_SECONDS,
    /** A new nonce for `purpose`, bound to `bind` ('' for a sign-in). */
    issue(purpose, bind = "") {
      const body = `${Math.floor(now() / 1000) + NONCE_SECONDS}.${crypto.randomBytes(32).toString("base64url")}`;
      return `${body}.${mac(purpose, bind, body)}`;
    },
    /** True for a nonce handed out here for `purpose` and `bind`, not run out and not spent. */
    fresh(nonce, purpose, bind = "") {
      const m = parse(nonce);
      if (!m || Number(m[1]) * 1000 <= now()) return false;
      const want = Buffer.from(mac(purpose, bind, `${m[1]}.${m[2]}`));
      const got = Buffer.from(m[3]);
      return got.length === want.length && crypto.timingSafeEqual(got, want) && !spent.has(nonceClaim(nonce));
    },
    /**
     * Spends a fresh nonce. False if it was spent already (two requests with one token at once:
     * the first to get here has it). Nothing is awaited in it, so check-and-spend is one step.
     */
    spend(nonce) {
      const t = now();
      for (const [claim, until] of spent) if (until <= t) spent.delete(claim);
      const claim = nonceClaim(nonce);
      if (spent.has(claim)) return false;
      spent.set(claim, Number(parse(nonce)?.[1] ?? 0) * 1000);
      return true;
    },
    size: () => spent.size,
  };
}
