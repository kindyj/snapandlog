import crypto from "node:crypto";

// Google's OpenID Connect endpoints, from https://accounts.google.com/.well-known/openid-configuration
// as read on 2026-11-30. Google's guide says to take them from that document.
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
/** Where the browser is sent to sign in, for the page's Content-Security-Policy (see app.js). */
export const GOOGLE_ORIGIN = new URL(AUTH_URL).origin;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

const TIMEOUT_MS = 8000;
const KEYS_REFETCH_MS = 60 * 1000;

/**
 * Why a Google sign-in could not be trusted. The message is for the log, not for the person.
 * `outage` is true when the fault is Google's (it could not be reached, was too slow, failed
 * on its side, or its signing keys could not be had), not anything the person's browser sent:
 * the app does not count those against the visitor (see the callback in provider-routes.js).
 */
export class GoogleError extends Error {
  constructor(message, { outage = false } = {}) {
    super(message);
    this.outage = outage;
  }
}
/** Google's own trouble, with the error's name only (a fetch error can carry the address it was sent to). */
const outage = (what, err) => new GoogleError(`${what}: ${err?.name ?? "error"}`, { outage: true });

const fromBase64Url = (text) => Buffer.from(text, "base64url");
function jsonPart(part) {
  try {
    return JSON.parse(fromBase64Url(part).toString("utf8"));
  } catch {
    throw new GoogleError("The ID token is not readable.");
  }
}

/** The PKCE challenge for a verifier (RFC 7636, method S256). */
export const pkceChallenge = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");

/**
 * Sign-in with Google by the server-side authorization code flow. `authUrl` is where the
 * person is sent; `identify` turns the code Google sends them back with into who they are.
 *
 * The person is known by `subject`, Google's own id for the account, which never changes
 * and is never reused. Google is not asked for the address, and the app keeps none.
 */
export function makeGoogle({ clientId, clientSecret, fetch = globalThis.fetch, now = Date.now }) {
  let keys = new Map();
  let keysAt = -Infinity;

  async function signingKey(kid) {
    // Google rotates its keys, so an unknown one means fetch them again, but not in a loop.
    if (!keys.has(kid) && now() - keysAt > KEYS_REFETCH_MS) {
      // Any failure here is Google's: the address is fixed, and nothing the visitor sent reaches it.
      let listed;
      try {
        const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) throw new GoogleError(`Google's signing keys answered ${res.status}.`, { outage: true });
        const body = await res.json();
        listed = new Map(
          (body?.keys ?? [])
            .filter((k) => k.kty === "RSA" && k.kid)
            .map((k) => [k.kid, crypto.createPublicKey({ key: k, format: "jwk" })]),
        );
      } catch (err) {
        throw err instanceof GoogleError ? err : outage("Google's signing keys could not be read", err);
      }
      keys = listed;
      keysAt = now();
    }
    const key = keys.get(kid);
    if (!key) throw new GoogleError("The ID token is signed with a key Google does not list.");
    return key;
  }

  /** Checks an ID token is Google's, for this app, for this sign-in, and still valid. Returns its claims. */
  async function verifyIdToken(idToken, nonce) {
    const parts = String(idToken ?? "").split(".");
    if (parts.length !== 3) throw new GoogleError("There is no ID token.");
    const [head, payload, signature] = parts;
    const header = jsonPart(head);
    // Only the one algorithm Google signs with. Reading it from the token would let the
    // token choose how it is checked.
    if (header.alg !== "RS256") throw new GoogleError(`The ID token uses ${header.alg}, not RS256.`);
    const key = await signingKey(String(header.kid ?? ""));
    if (!crypto.verify("RSA-SHA256", Buffer.from(`${head}.${payload}`), key, fromBase64Url(signature))) {
      throw new GoogleError("The ID token's signature is wrong.");
    }
    const claims = jsonPart(payload);
    if (!ISSUERS.includes(claims.iss)) throw new GoogleError("The ID token is not from Google.");
    if (claims.aud !== clientId) throw new GoogleError("The ID token is for another app.");
    if (!(Number(claims.exp) * 1000 > now())) throw new GoogleError("The ID token has expired.");
    if (!nonce || claims.nonce !== nonce) throw new GoogleError("The ID token is from another sign-in.");
    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) {
      throw new GoogleError("The ID token names nobody.");
    }
    return claims;
  }

  return {
    authUrl({ state, nonce, verifier, redirectUri }) {
      const query = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        // No "email": the app keeps no Google address, so it does not ask for one. Google takes "openid"
        // with "profile", "email" or both; "profile" gives the name the sign-up suggests.
        scope: "openid profile",
        redirect_uri: redirectUri,
        state,
        nonce,
        code_challenge: pkceChallenge(verifier),
        code_challenge_method: "S256",
        // Always ask which account, so a shared phone does not sign the wrong person in.
        prompt: "select_account",
      });
      return `${AUTH_URL}?${query}`;
    },

    /**
     * Who the person is, from the code Google sent them back with. Throws a GoogleError: with
     * `outage` when Google could not be reached, timed out, answered 5xx, sent a 2xx it could
     * not finish, or its signing keys could not be had; without it when Google refused what was
     * sent (any 4xx) or the ID token fails a check, which is what a made-up code comes to.
     */
    async identify({ code, verifier, nonce, redirectUri }) {
      let res;
      try {
        res = await fetch(TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
            code_verifier: verifier,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        throw outage("Google's token endpoint could not be reached", err);
      }
      const body = await res.json().catch(() => null);
      if (res.status >= 500) throw new GoogleError(`Google's token endpoint answered ${res.status}.`, { outage: true });
      // Only Google's short error code is kept: the rest of the reply can hold tokens.
      if (!res.ok) throw new GoogleError(`Google refused the code: ${res.status} ${String(body?.error ?? "").slice(0, 60)}`);
      if (body === null) throw new GoogleError("Google's answer to the code could not be read.", { outage: true });
      const claims = await verifyIdToken(body?.id_token, nonce);
      const text = (v) => (typeof v === "string" ? v.trim() : "");
      return { subject: claims.sub, name: text(claims.given_name) || text(claims.name) };
    },
  };
}

/**
 * For trying the app without a Google client (FAKE_GOOGLE=1), and for the tests. It sends
 * the person straight back as though Google had, and whatever code comes back is who they
 * are. Anyone can be anyone, so it must never run on a real site. It also gives an address, as
 * Google does when asked for one, so the tests show that none is kept.
 */
export const fakeGoogle = {
  authUrl: ({ state, redirectUri }) => `${redirectUri}?${new URLSearchParams({ code: "pat", state })}`,
  identify: async ({ code }) => {
    if (code === "broken") throw new GoogleError("The fake Google was asked to fail.");
    return { subject: `fake-${code}`, email: `${code}@example.com`, name: code[0].toUpperCase() + code.slice(1) };
  },
};

// ---------- Sign in with Google in the iPhone app (issue #351) ----------
//
// The app signs the person in at Google itself: Google's sign-in page in ASWebAuthenticationSession,
// the authorization code flow with PKCE against the app's own OAuth client of type iOS, which has no
// secret, and the code exchanged by the app. It sends the server only the ID token Google gave it.
// What is checked, from Google's pages read on 2026-12-09 ("Authenticate with a backend server" for
// iOS, and "OpenID Connect"): the signature against Google's keys, `iss` one of Google's two, `aud`
// "one of your app's client IDs" (here exactly the iOS client's, so a token Google made for the
// website's client is never taken here, nor one of the app's on the website), and `exp` not passed.
// Besides: `azp`, the client the token was issued to, when there is one, must be the iOS client too,
// and the token must carry the nonce the server handed out (Google: "A random value generated by your
// app that enables replay protection"), as its SHA-256 in lower-case hex, the same as for Apple.
const TOKEN_MAX = 8192; // no real ID token is near this; checked before anything is decoded
const KEYS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The nonce claim the app passes to Google for the raw nonce the server gave it: its SHA-256 in lower-case hex. */
const nonceHash = (raw) => crypto.createHash("sha256").update(String(raw)).digest("hex");
function sameText(a, b) {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Checks ID tokens the iPhone app got from Google. `clientId` is the app's iOS OAuth client
 * (GOOGLE_IOS_CLIENT_ID). `fetch` and `now` are for the tests.
 *
 * The website's flow (makeGoogle) only ever checks a token Google's own token endpoint has just
 * handed the server. Here the token comes from whoever sends it, so asking Google for its keys is
 * bounded as for Apple (apple.js): a token naming a key the list does not have makes the server ask
 * again at most once a minute, whatever is sent, failed asks included; many at once share one ask;
 * and the list is asked for again when it is a day old, so a key Google drops stops being trusted.
 */
export function makeGoogleApp({ clientId, fetch = globalThis.fetch, now = Date.now }) {
  let keys = new Map(); // kid -> public key
  let keysAt = -Infinity; // when the list in `keys` was fetched
  let triedAt = -Infinity; // when it was last asked for, whatever came of it
  let lastFailed = false; // whether that last ask failed
  let loading = null; // the ask under way, which every check that needs it waits on

  async function readKeys() {
    // Any failure here is Google's: the address is fixed, and nothing the app sent reaches it.
    let body;
    try {
      const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new GoogleError(`Google's signing keys answered ${res.status}.`, { outage: true });
      body = await res.json();
    } catch (err) {
      throw err instanceof GoogleError ? err : outage("Google's signing keys could not be read", err);
    }
    const listed = new Map();
    for (const k of Array.isArray(body?.keys) ? body.keys : []) {
      if (k?.kty !== "RSA" || typeof k.kid !== "string" || !k.kid) continue;
      if ((k.alg !== undefined && k.alg !== "RS256") || (k.use !== undefined && k.use !== "sig")) continue;
      try {
        listed.set(k.kid, crypto.createPublicKey({ key: k, format: "jwk" }));
      } catch {
        // a key that is not one is left out; the others still serve
      }
    }
    if (!listed.size) throw new GoogleError("Google's key list had no RSA signing key in it.", { outage: true });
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
    // Not on the list. If the list could not be had lately, that is Google's trouble, not the token's.
    if (lastFailed) throw new GoogleError("Google's keys could not be had lately, so the token's key is not known.", { outage: true });
    throw new GoogleError("The ID token is signed with a key Google does not list.");
  }

  return {
    /**
     * Checks an ID token is Google's, made for the iPhone app's client, still valid, and carries
     * `nonce` (the claim the server expects: the SHA-256 hex of the raw nonce it handed out).
     * Returns who it names: { subject, name }. Throws a GoogleError: with `outage` when
     * Google's keys could not be had, without it for anything a made-up token comes to.
     */
    async verifyIdToken(idToken, nonce) {
      if (typeof idToken !== "string" || !idToken || idToken.length > TOKEN_MAX) throw new GoogleError("There is no ID token.");
      const parts = idToken.split(".");
      if (parts.length !== 3) throw new GoogleError("There is no ID token.");
      const [head, payload, signature] = parts;
      const header = jsonPart(head);
      // Only the one algorithm Google signs with: "none", or an HMAC keyed with Google's public key,
      // would let the token choose how it is checked.
      if (header?.alg !== "RS256") throw new GoogleError(`The ID token uses ${JSON.stringify(header?.alg)?.slice(0, 20)}, not RS256.`);
      const key = await signingKey(typeof header.kid === "string" ? header.kid : "");
      if (!crypto.verify("RSA-SHA256", Buffer.from(`${head}.${payload}`), key, fromBase64Url(signature))) {
        throw new GoogleError("The ID token's signature is wrong.");
      }
      const claims = jsonPart(payload);
      if (!claims || typeof claims !== "object") throw new GoogleError("The ID token is not readable.");
      if (!ISSUERS.includes(claims.iss)) throw new GoogleError("The ID token is not from Google.");
      if (claims.aud !== clientId) throw new GoogleError("The ID token is for another app.");
      if (claims.azp !== undefined && claims.azp !== clientId) throw new GoogleError("The ID token was issued to another app.");
      if (!(Number(claims.exp) * 1000 > now())) throw new GoogleError("The ID token has expired.");
      if (typeof nonce !== "string" || !nonce || typeof claims.nonce !== "string" || !sameText(claims.nonce, nonce)) {
        throw new GoogleError("The ID token is from another sign-in.");
      }
      if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new GoogleError("The ID token names nobody.");
      const text = (v) => (typeof v === "string" ? v.trim() : "");
      // An app that still asks Google for the address gets it in the token; it is not read.
      return { subject: claims.sub, name: text(claims.given_name) || text(claims.name) };
    },
  };
}

/**
 * The iPhone app's Google sign-in for FAKE_GOOGLE=1, and for the tests: its ID token is the text
 * `fake:<who>:<nonce claim>` (fakeGoogleAppToken), and whoever it names is who the person is, the
 * Google account `fake-<who>`, the same one the website's fake Google signs in as with the code
 * `<who>`. It still wants the nonce claim the server expects. Never on a real site. Like the
 * website's fake it also gives an address, as Google does for an app that asks for one.
 */
export const fakeGoogleApp = {
  verifyIdToken: async (idToken, nonce) => {
    const m = /^fake:([a-z0-9-]{1,40}):([0-9a-f]{64})$/.exec(String(idToken ?? ""));
    if (!m || m[1] === "broken") throw new GoogleError("The fake Google was asked to fail.");
    if (m[2] !== nonce) throw new GoogleError("The ID token is from another sign-in.");
    return { subject: `fake-${m[1]}`, email: `${m[1]}@example.com`, name: m[1][0].toUpperCase() + m[1].slice(1) };
  },
};
/** A token fakeGoogleApp takes, for the Google account `who`, made for the raw nonce the server gave out. */
export const fakeGoogleAppToken = (who, rawNonce) => `fake:${who}:${nonceHash(rawNonce)}`;

/**
 * The iPhone app's Google sign-in as the environment sets it up: { googleApp, fake, off }. On with
 * GOOGLE_IOS_CLIENT_ID, the id of the app's OAuth client of type iOS (not a secret); `off` says why
 * not, for the log. FAKE_GOOGLE=1 stands in for Google here too, and the server will not start with
 * it on a real site. The website's client id is refused here: a token Google made for the website
 * would then be taken from the app.
 */
export function googleAppFromEnv(env, { realSite }) {
  if (env.FAKE_GOOGLE === "1") {
    if (realSite) throw new Error("FAKE_GOOGLE=1 signs anyone in with no Google at all. Remove it: this is a real site.");
    return { googleApp: fakeGoogleApp, fake: true, off: "" };
  }
  const clientId = String(env.GOOGLE_IOS_CLIENT_ID ?? "").trim();
  if (!clientId) return { googleApp: null, fake: false, off: "GOOGLE_IOS_CLIENT_ID is not set" };
  if (!/^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    return { googleApp: null, fake: false, off: "GOOGLE_IOS_CLIENT_ID is not a Google client id (one ending in .apps.googleusercontent.com)" };
  }
  if (clientId === String(env.GOOGLE_CLIENT_ID ?? "").trim()) {
    return { googleApp: null, fake: false, off: "GOOGLE_IOS_CLIENT_ID is the website's client id (GOOGLE_CLIENT_ID), not the iOS client's" };
  }
  return { googleApp: makeGoogleApp({ clientId }), fake: false, off: "" };
}
