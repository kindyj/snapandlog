// The only file that talks to Azure Blob Storage for meal photos (issue #138; server/backup.js
// does for the backups). With PHOTOS_CONTAINER_URL set, a new meal photo is kept as one blob in
// that container, under a random name, and the database keeps the name and the size
// (photo_blobs in db.js). Without it nothing here runs and photos stay in the database, as before.
//
// It signs in as the web app's managed identity, as the backups do (storageSignIn), uses the
// token until five minutes before it runs out, and once keepSignedIn() is called renews it on a
// timer before then, so no request waits for a sign-in.
//
// The order of a save is: upload, then the transaction that points the meal at the blob. A
// network call cannot be inside a transaction, and no statement is ever open across an await.
// The order of a deletion is the other way: the transaction that lets go of a blob also queues
// it in photo_deletes (by a trigger), and the blob is deleted after the commit (makePhotoCleaner).
// What a failure between the two halves leaves is cleaned up here too: a queued deletion that
// failed is tried again, and a blob that no meal points to is found by the sweep.
//
// At start, checkPhotoStore sends one real round trip (upload, read back, list, delete, read
// again) on a blob of its own, through the same four requests the photos use, and logs each
// step: the only proof the live store works, since nobody can sign in to the live site to try a
// photo.

import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { isContainerUrl, storageSignIn } from "./backup.js";

const STORAGE_VERSION = "2023-11-03";

/** A photo's name: 24 random bytes in base64url, and ".jpg". No other name is ever sent for a photo, or deleted. */
export const PHOTO_NAME = /^[A-Za-z0-9_-]{32}\.jpg$/;
export const newPhotoName = () => `${crypto.randomBytes(24).toString("base64url")}.jpg`;
/** How many bytes a photo's row in the database holds of it: its name. */
export const PHOTO_NAME_BYTES = 36;
/**
 * The start check's own blob: never of a photo's form, so neither the deletes nor the sweep ever
 * touch it, and with no "/", so it makes no folder where the account has a hierarchical namespace.
 */
export const CHECK_NAME = /^probe-[A-Za-z0-9_-]{22}\.txt$/;
const newCheckName = () => `probe-${crypto.randomBytes(16).toString("base64url")}.txt`;

// How long each kind of call may take, in all, before it is given up. A thumbnail is at most
// 225,000 bytes, so these are generous; the person waits on the first three.
export const PHOTO_TIMEOUTS = { signIn: 10_000, put: 20_000, get: 10_000, remove: 20_000, list: 30_000 };
const TOKEN_MARGIN_MS = 5 * 60_000; // a token is not used in the last five minutes before it runs out
const TOKEN_UNSAID_MS = 10 * 60_000; // and is used this long when the host does not say when it does
// keepSignedIn(): a new token is asked for this long before the one in hand stops being used, so no
// request waits for a sign-in, and a failed renewal is tried again while the old token is still used.
export const RENEW_AHEAD_MS = 5 * 60_000;
// After 1, 2, 3, 4, and 5 or more failed renewals in a row.
export const RENEW_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
// A renewal never follows the last one sooner than this, whatever the host says of its token.
export const RENEW_LEAST_MS = 60_000;
// The renewal's timer is never set for longer than this, whatever the host says (a token that
// lasts weeks, or an expires_on in milliseconds): past setTimeout's limit of about 24.8 days Node
// fires it at once, every time. It just looks again then.
export const RENEW_MOST_MS = 60 * 60_000;
// A thumbnail is at most 225,000 bytes. A blob far bigger is not one of ours, and is not read.
export const MOST_BYTES = 1024 * 1024;

/**
 * Blob Storage did not do what was asked. `status` and `code` are its answer, when it gave one;
 * `detail` is the start of the answer's body, cleaned for the log (`excerpt`).
 */
export class PhotoStoreError extends Error {
  constructor(message, { status = null, code = null, detail = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Whether a failure is about one blob rather than the store: a 409 or 412 whose code is about
 * that blob, such as a lease, snapshots, a legal hold or an immutability policy on it
 * (Microsoft's "Blob Storage error codes"). Every other failure would fail for every name alike,
 * so it is the store's: no answer, a failed sign-in, a refusal of the identity (401, 403), a
 * missing container or a 404 with no code, throttling (429, 503), a fault (5xx), a 400 (every
 * request has the same form), a 409 or 412 with no code, and a 409 about the container
 * (ContainerBeingDeleted, ContainerDisabled and the like).
 */
export const aboutOneBlob = (err) =>
  err instanceof PhotoStoreError && (err.status === 409 || err.status === 412) && Boolean(err.code) && !err.code.startsWith("Container");

/**
 * An error as one sentence for the log: its message, and the network's reason when it has one
 * (a string such as ECONNRESET; a timeout's DOMException carries the number 23, which is not
 * one). Never a token.
 */
export const describe = (err) => {
  const reason = typeof err?.cause?.code === "string" ? err.cause.code : null;
  return `${[String(err?.message || err).replace(/\.$/, ""), reason].filter(Boolean).join(": ")}.`;
};

const seconds = (ms) => `${Number((ms / 1000).toFixed(1))} s`;
const minutes = (ms) => `${Math.max(0, Math.floor(ms / 60_000))} min`;
/** An answer as the log shows it: "HTTP 404, BlobNotFound", or "(unreadable code)" for a code not of Azure's form. */
const shown = (status, code, unreadable) => `HTTP ${status}${code ? `, ${code}` : unreadable ? ", (unreadable code)" : ""}`;
const why =(err, ms) => (err?.name === "TimeoutError" ? `no answer in ${seconds(ms)}` : describe(err).replace(/\.$/, ""));

/**
 * The photos' container at `containerUrl` (https://ACCOUNT.blob.core.windows.net/CONTAINER):
 * `put(name, bytes)`, `get(name)` (the bytes, or null when there is no such blob),
 * `remove(name)` (true when deleted, false when it was not there) and `list({ marker, max })`,
 * for photo names only; `checkCalls`, the same four for the start check's name only; and
 * `where`, the container as a log may show it. Every call fails with a PhotoStoreError, never
 * hangs past its time limit, and never puts the token in a message. A wrong address fails every
 * call rather than the server's start. `keepSignedIn()` renews the token ahead of time from then
 * on (index.js calls it at start, with the setting on). `fetch` (the sign-in and every call),
 * `now`, `timeouts`, `log`, `warn` and `setTimer` (the renewal's timer) are for tests.
 */
export function makePhotoStore({
  containerUrl, identityEndpoint, identityHeader, fetch = globalThis.fetch, now = Date.now, timeouts = {},
  log = console.log, warn = console.error, setTimer = (fn, ms) => setTimeout(fn, ms).unref(),
}) {
  const container = String(containerUrl ?? "").replace(/\/+$/, "");
  // Its origin and path, never a query string, which could carry a signature.
  const where = URL.canParse(container) ? `${new URL(container).origin}${new URL(container).pathname}` : "(PHOTOS_CONTAINER_URL is not a URL)";
  const ms = { ...PHOTO_TIMEOUTS, ...timeouts };
  let held = null; // { token, until }: the token, and when calls stop using it
  let asking = null; // the sign-in under way, which every call waiting for a token, and the renewal, share
  let kept = false; // keepSignedIn() has been called
  let failures = 0; // renewals failed in a row

  /** Signs in, or joins the sign-in under way, so only one is ever asked for at a time. */
  function signIn() {
    asking ??= (async () => {
      try {
        const { token: got, expiresAt } = await storageSignIn({ identityEndpoint, identityHeader, fetch, timeoutMs: ms.signIn });
        held = { token: got, until: expiresAt === null ? now() + TOKEN_UNSAID_MS : expiresAt - TOKEN_MARGIN_MS };
        return got;
      } catch (err) {
        throw new PhotoStoreError(`The sign-in to Blob Storage failed: ${why(err, ms.signIn)}.`, { cause: err });
      } finally {
        asking = null;
      }
    })();
    return asking;
  }

  async function token() {
    if (!isContainerUrl(container)) {
      throw new PhotoStoreError("PHOTOS_CONTAINER_URL must look like https://ACCOUNT.blob.core.windows.net/CONTAINER");
    }
    if (held && now() < held.until) return held.token;
    return signIn(); // only when there is no renewal, or it has failed for longer than RENEW_AHEAD_MS
  }

  /**
   * The renewal, on its one timer: when the token in hand is within RENEW_AHEAD_MS of its last use
   * (or there is none), signs in for a new one, and then sets the timer for the next. The old token
   * is used until then, and after a failure too, until its own time. Never throws. Its timer is
   * never set for less than 15 s or more than an hour: a wait the token decides is held between
   * RENEW_LEAST_MS and RENEW_MOST_MS, and a failed renewal's waits are RENEW_RETRY_MS.
   */
  async function renew() {
    let wait;
    const due = held ? held.until - RENEW_AHEAD_MS : -Infinity;
    // Until the token now in hand is due, held between the floor and the cap (an until of Infinity
    // gives the cap).
    const untilDue = () => Math.min(Math.max(held.until - RENEW_AHEAD_MS - now(), RENEW_LEAST_MS), RENEW_MOST_MS);
    const worksAgain = () => {
      if (failures) log(`Photo store: its sign-in to Blob Storage works again, after ${failures} failed ${failures === 1 ? "try" : "tries"}.`);
      failures = 0;
    };
    if (now() < due) {
      worksAgain(); // a call signed in meanwhile, so it works, or the timer fired before it was due
      wait = untilDue();
    } else {
      try {
        await signIn();
        worksAgain();
        wait = untilDue();
      } catch (err) {
        failures += 1;
        wait = RENEW_RETRY_MS[Math.min(failures, RENEW_RETRY_MS.length) - 1];
        if (failures === 1) {
          const inHand = held && now() < held.until
            ? `The token in hand is used for ${minutes(held.until - now())} more`
            : "There is no token in hand, so each photo request signs in for itself until this works";
          warn(`PHOTO STORE SIGN-IN FAILED, renewing its token ahead of time: ${describe(err)} ${inHand}; tried again in ${seconds(wait)}, then less often.`);
        }
      }
    }
    setTimer(renew, wait);
  }

  /** One request to the container. Resolves with the answer, whatever its status. */
  async function call(method, path, { what, timeoutMs, headers = {}, body }) {
    const signedIn = await token();
    try {
      // The time limit covers reading the answer's body too.
      return await fetch(`${container}${path}`, {
        method,
        body,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${signedIn}`,
          "x-ms-version": STORAGE_VERSION,
          "x-ms-date": new Date().toUTCString(),
          ...headers,
        },
      });
    } catch (err) {
      throw new PhotoStoreError(`Blob Storage did not answer ${what}: ${why(err, timeoutMs)}.`, { cause: err });
    }
  }

  /** Reads no more of an answer that is not wanted, so its connection is let go. */
  const discard = (res) => res.body?.cancel().catch(() => {});

  /**
   * What Blob Storage said when it did not do what was asked: { status, code, unreadable, text }.
   * Its error code comes in the x-ms-error-code header, and in the body's <Code> too (Microsoft's
   * "Status and error codes"), which is read when the header is missing. A code is taken only if
   * it looks like one of Azure's (letters and digits, at most 64): anything else is no code, and
   * `unreadable`, so whatever an answer puts there never reaches the log. Keeps at most 4 kB of
   * the body (Azure's are a few hundred bytes).
   */
  async function answer(res) {
    let text = "";
    try {
      text = (await res.text()).slice(0, 4096);
    } catch {
      // A body cut off or past the time limit: the status says enough, and the code may be in the header.
    }
    // Trimmed first: spaces around a real code would otherwise make a missing blob read as an outage.
    const said = (res.headers.get("x-ms-error-code") || /<Code>([^<]+)<\/Code>/.exec(text)?.[1] || "").trim() || null;
    const code = said && /^[A-Za-z0-9]{1,64}$/.test(said) ? said : null;
    return { status: res.status, code, unreadable: Boolean(said) && !code, text };
  }

  /**
   * The start of an answer's body for the log: one line, at most 200 characters, with anything
   * that could be a credential taken out first (the token held, a JWT, a "Bearer" value, a
   * signature in a query string).
   */
  function excerpt(text) {
    let clean = String(text);
    if (held?.token) clean = clean.split(held.token).join("[token]");
    clean = clean
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.?[A-Za-z0-9_-]*/g, "[token]")
      .replace(/Bearer\s+[^\s<"]+/gi, "Bearer [token]")
      .replace(/([?&;]sig=)[^&\s<"]+/gi, "$1[signature]");
    return clean.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  }

  const refused = ({ status, code, unreadable, text }, what) =>
    new PhotoStoreError(`Blob Storage refused ${what} (${shown(status, code, unreadable)}).`, { status, code, detail: excerpt(text) });
  /**
   * A 404 is "no such blob" only with the code BlobNotFound. Any other 404 (a missing container,
   * or one whose code cannot be read) is an error, so a wrong setting is never taken for "no photo".
   */
  const noSuchBlob = (said) => said.status === 404 && said.code === "BlobNotFound";

  // Every request the store sends is built by these four, for a photo and for the start check
  // alike: the check proves the photos' own requests work. Each resolves with the answer's status.

  async function putBlob(name, bytes, type, what) {
    const res = await call("PUT", `/${name}`, {
      what,
      timeoutMs: ms.put,
      body: bytes,
      // Stored only if no blob has the name: a blob is never written over.
      headers: { "x-ms-blob-type": "BlockBlob", "Content-Type": type, "If-None-Match": "*" },
    });
    if (res.status !== 201) throw refused(await answer(res), what);
    await discard(res);
    return { status: res.status };
  }

  /** { status, code, bytes }, bytes null when there is no such blob. */
  async function getBlob(name, what) {
    const res = await call("GET", `/${name}`, { what, timeoutMs: ms.get });
    if (res.status !== 200) {
      const said = await answer(res);
      if (noSuchBlob(said)) return { status: said.status, code: said.code, bytes: null };
      throw refused(said, what);
    }
    const length = Number(res.headers.get("content-length"));
    if (length > MOST_BYTES) {
      await discard(res);
      throw new PhotoStoreError(`Blob Storage has ${length} bytes under a photo's name, more than a photo can be, so it was not read.`);
    }
    let bytes;
    try {
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      throw new PhotoStoreError(`Blob Storage did not finish ${what}: ${why(err, ms.get)}.`, { cause: err });
    }
    if (bytes.length > MOST_BYTES) throw new PhotoStoreError("Blob Storage sent more than a photo can be.");
    return { status: res.status, code: null, bytes };
  }

  /** { status, code, deleted }, deleted false when there was no such blob. */
  async function deleteBlob(name, what) {
    const res = await call("DELETE", `/${name}`, { what, timeoutMs: ms.remove });
    if (res.status === 202) {
      await discard(res);
      return { status: res.status, code: null, deleted: true };
    }
    const said = await answer(res);
    if (noSuchBlob(said)) return { status: said.status, code: said.code, deleted: false };
    throw refused(said, what);
  }

  /** One page of the container's blobs: { status, blobs: [{ name, at }], next }, `next` the marker for the page after, or null at the end. */
  async function listBlobs({ prefix = null, marker = null, max = 1000 }, what) {
    const query =
      `?restype=container&comp=list&maxresults=${max}` +
      `${prefix ? `&prefix=${encodeURIComponent(prefix)}` : ""}${marker ? `&marker=${encodeURIComponent(marker)}` : ""}`;
    const res = await call("GET", query, { what, timeoutMs: ms.list });
    if (res.status !== 200) throw refused(await answer(res), what);
    let xml;
    try {
      xml = await res.text();
    } catch (err) {
      throw new PhotoStoreError(`Blob Storage did not finish sending ${what}: ${why(err, ms.list)}.`, { cause: err });
    }
    return { status: res.status, ...parseList(xml) };
  }

  const only = (form, name, kind) => {
    if (!form.test(String(name))) throw new PhotoStoreError(`That is not the name of ${kind}, so nothing was sent.`);
  };
  const photo = (name) => only(PHOTO_NAME, name, "a meal photo");
  const probe = (name) => only(CHECK_NAME, name, "the start check's blob");

  return {
    async put(name, bytes) {
      photo(name);
      await putBlob(name, bytes, "image/jpeg", "the photo's upload");
    },
    async get(name) {
      photo(name);
      return (await getBlob(name, "the photo's read")).bytes;
    },
    async remove(name) {
      photo(name);
      return (await deleteBlob(name, "the photo's deletion")).deleted;
    },
    async list({ marker = null, max = 1000 } = {}) {
      const { blobs, next } = await listBlobs({ marker, max }, "the listing of the photos");
      return { blobs, next };
    },
    // For checkPhotoStore: the same requests, for the check's own name, each resolving with its status.
    checkCalls: {
      put: async (name, bytes) => (probe(name), putBlob(name, bytes, "text/plain", "the check's upload")),
      get: async (name) => (probe(name), getBlob(name, "the check's read")),
      remove: async (name) => (probe(name), deleteBlob(name, "the check's deletion")),
      list: async (name) => (probe(name), listBlobs({ prefix: name, max: 10 }, "the check's listing")),
    },
    where,
    /** From now on, renews the token ahead of time on a timer, so no request waits for a sign-in. Once. */
    keepSignedIn() {
      if (kept || !isContainerUrl(container)) return;
      kept = true;
      renew(); // joins the start check's sign-in when it is under way
    },
  };
}

const XML_TEXT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const xmlText = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => XML_TEXT[e]);

/**
 * List Blobs' answer as { blobs: [{ name, at }], next }. `at` is the later of the blob's
 * Creation-Time and Last-Modified, in milliseconds, or Infinity when neither reads as a time, so
 * a blob whose age is not known is taken as new and kept.
 */
export function parseList(xml) {
  const blobs = [];
  for (const [, blob] of String(xml).matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
    const name = /<Name(?:\s[^>]*)?>([\s\S]*?)<\/Name>/.exec(blob)?.[1];
    if (name === undefined) continue;
    const times = ["Creation-Time", "Last-Modified"]
      .map((tag) => Date.parse(new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(blob)?.[1] ?? ""))
      .filter(Number.isFinite);
    blobs.push({ name: xmlText(name), at: times.length ? Math.max(...times) : Infinity });
  }
  const next = /<NextMarker>([^<]+)<\/NextMarker>/.exec(String(xml))?.[1];
  return { blobs, next: next ? xmlText(next) : null };
}

/**
 * The start check: a real round trip through the store's own requests (`checkCalls`), on a blob
 * named `probe-<random>.txt` that no photo path ever touches. Six steps, each logged with its
 * HTTP status: upload it, read it back and compare the bytes, list with its name as the prefix
 * and find it, delete it, read it again for a 404, and delete it a second time. The second
 * deletion passes only with the answer the deletes take as "already gone" (404 BlobNotFound):
 * with soft delete on, nothing documented says what it is, and any other answer would stop the
 * deletes on every name deleted twice. It stops at the first step that fails, then deletes its
 * blob if a step before the deletion failed (the upload too, which may have stored it before
 * its answer was lost). The last line is either "Photo store check: all 6 steps passed" or
 * "PHOTO STORE CHECK FAILED at step N of 6". A failure is logged with Azure's error code and
 * the start of its answer (`excerpt`), never a token. Never throws; resolves true when every step
 * passed. `name` and `bytes` are for tests.
 */
export async function checkPhotoStore(store, { log = console.log, warn = console.error, name = newCheckName(), bytes } = {}) {
  const sent = bytes ?? Buffer.from(`Snap and Log's start check of the photo store, ${new Date().toISOString()}.\n`);
  const calls = store.checkCalls;
  const got = (step) => shown(step.status, step.code, step.unreadable);
  // Each resolves { status, code, note } when the step passed, or { status, code, wrong } when the answer came but was not right.
  const steps = [
    [`upload ${name}`, async () => ({ ...(await calls.put(name, sent)), note: `${sent.length} bytes` })],
    ["read it back", async () => {
      const back = await calls.get(name);
      if (!back.bytes) return { ...back, wrong: "it is not there" };
      if (!back.bytes.equals(sent)) return { ...back, wrong: `${back.bytes.length} bytes came back, not the ${sent.length} sent` };
      return { ...back, note: `the same ${sent.length} bytes` };
    }],
    ["list with its name as the prefix", async () => {
      const listed = await calls.list(name);
      return listed.blobs.some((b) => b.name === name) ? { ...listed, note: "found" } : { ...listed, wrong: `not found among the ${listed.blobs.length} listed` };
    }],
    ["delete it", async () => {
      const gone = await calls.remove(name);
      return gone.deleted ? gone : { ...gone, wrong: "it was not there to delete" };
    }],
    ["read it again", async () => {
      const after = await calls.get(name);
      return after.bytes ? { ...after, wrong: "it is still there" } : { ...after, note: "gone, as it should be" };
    }],
    ["delete it a second time", async () => {
      const again = await calls.remove(name);
      return again.deleted
        ? { ...again, wrong: "it answered as if it deleted the blob again" }
        : { ...again, note: "which the deletes take as already gone" };
    }],
  ];
  // What a failed step means beyond the general warning.
  const meaning = {
    5: " The deletes would take that answer as the store failing, so a photo deleted twice (two servers during a deploy, or a restart between a deletion and its queue row) would stop every run of them.",
  };
  const started = performance.now();
  let failed = null; // { index, at, what, why }
  for (const [index, [what, run]] of steps.entries()) {
    const at = `${index + 1} of ${steps.length}`;
    try {
      const step = await run();
      if (step.wrong) {
        failed = { index, at, what, why: `${got(step)}, but ${step.wrong}` };
        warn(`Photo store check, step ${at} (${what}): FAILED, ${failed.why}.`);
        break;
      }
      log(`Photo store check, step ${at} (${what}): answered ${got(step)}${step.note ? `, ${step.note}` : ""}.`);
    } catch (err) {
      const said = err?.detail ? ` Azure's answer began: ${err.detail}` : "";
      failed = { index, at, what, why: describe(err).replace(/\.$/, "") };
      warn(`Photo store check, step ${at} (${what}): FAILED, ${failed.why}.${said}`);
      break;
    }
  }
  // Failed before the deletion took its blob (the upload too: its answer can be lost after the
  // blob was stored): delete it now. A 404 then just says it was never stored. After a failed
  // upload nobody knows whether it was stored, so a clean-up that fails says so rather than
  // name a leftover (it fails the same way as the upload when the sign-in or the store is down).
  if (failed && failed.index <= 3) {
    const upload = failed.index === 0;
    try {
      const { deleted } = await calls.remove(name);
      log(`Photo store check: its blob ${name} ${deleted ? "was deleted after the failure" : upload ? "was never stored" : "was not there to delete"}.`);
    } catch (err) {
      const reason = describe(err).replace(/\.$/, "");
      warn(
        upload
          ? `Photo store check: whether the failed upload stored ${name} is not known, and the clean-up could not find out (${reason}). Most likely it was never stored; if it was, it is ${sent.length} bytes, no meal points to it and nothing else deletes it.`
          : `Photo store check: its blob ${name} could not be deleted after the failure (${reason}). It is ${sent.length} bytes, no meal points to it and nothing else deletes it; delete it by hand if wished.`,
      );
    }
  }
  if (!failed) {
    log(`Photo store check: all ${steps.length} steps passed in ${Math.round(performance.now() - started)} ms, on ${store.where}. New meal photos are kept there.`);
    return true;
  }
  warn(
    `PHOTO STORE CHECK FAILED at step ${failed.at} (${failed.what}) on ${store.where}: ${failed.why}.${meaning[failed.index] ?? ""} ` +
      "Until it passes, take it that meal photos in Blob Storage may not save (such a save answers 503), show or be deleted; " +
      "meals without a photo, and photos still in the database, work as usual. The lines above say what Blob Storage answered.",
  );
  return false;
}

const HOUR_MS = 60 * 60_000;

/**
 * Deletes from Blob Storage what the database no longer points to (issue #138). Two parts:
 *
 * - The queue. A blob that no meal points to any more is put in photo_deletes by the trigger
 *   photo_blobs_gone, in the transaction that let go of it. `drain()` deletes up to
 *   `deletesPerRun` of them, `deleting` at a time, each checked again just before (a name pointed
 *   to again is dropped from the queue, never deleted). The rest wait in the queue, which
 *   outlives a restart. `kick()` drains now, run after run with a pause between, until the queue
 *   is empty, a run fails, or all that is left was refused this run. A deleted account's
 *   thousands go this way.
 *
 * - A failure. One about a single blob (`aboutOneBlob`: a 409 or 412 for a lease, snapshots or a
 *   hold on it) skips that name for the run and puts it at the back of the queue, and the run
 *   goes on, so one blob that cannot be deleted never holds up the rest. Its reason is logged
 *   once per name. Any other failure (no answer, the sign-in, the identity refused, throttling, a
 *   fault, the container) would fail for every name alike, so it stops the run, and the store is
 *   not asked again until the next. So do `skipsPerRun` refusals in one run, taken as the store
 *   refusing them all (an immutability policy on the container answers 409 for every blob).
 *
 * - The sweep, for blobs that no row names: an upload whose save did not commit, whose blob could
 *   not be deleted at once either. `sweep()` lists the container a page at a time (up to
 *   `sweepPages` of `sweepPageSize`), and deletes up to `sweepDeletes` blobs that no meal points
 *   to and that are at least `sweepAgeMs` old (by the store's own times). A blob is pointed to
 *   only by the transaction that follows its upload, with no await between the upload's answer
 *   and that transaction, and an upload is given up after PHOTO_TIMEOUTS.put; so a blob an hour
 *   old that no meal points to is never going to be, and the hour leaves room for the store's
 *   clock and this host's to differ. It goes on where the last sweep stopped (the marker is kept
 *   in memory), and starts at the beginning again after the end or a restart. Names that are not
 *   of the form the app gives are never deleted. A failure about one blob skips it, as above;
 *   any other ends the sweep, and the page is listed again next time.
 *
 * Neither ever throws: a failure is logged and tried again later. Each run that did anything
 * logs one line of counts. `schedule()` drains a minute after start and every minute, and
 * sweeps ten minutes after start and every hour.
 */
export function makePhotoCleaner({
  db, store, now = Date.now, log = console.log, warn = console.error,
  deletesPerRun = 200, deleting = 4, pauseMs = 1000, skipsPerRun = 10,
  sweepPages = 5, sweepPageSize = 1000, sweepDeletes = 200, sweepAgeMs = HOUR_MS,
}) {
  const pending = db.prepare("SELECT name FROM photo_deletes ORDER BY queued_at, name LIMIT ?");
  const toTheBack = db.prepare("UPDATE photo_deletes SET queued_at = datetime('now') WHERE name = ?");
  const inUse = db.prepare("SELECT 1 FROM photo_blobs WHERE name = ? LIMIT 1");
  const done = db.prepare("DELETE FROM photo_deletes WHERE name = ?");
  const waiting = () => db.prepare("SELECT COUNT(*) AS n FROM photo_deletes").get().n;
  let failing = false; // said once per run of failures, and again when it works
  let sweepFailing = false;
  const refusedBefore = new Set(); // names refused for a reason of their own, each said once

  /**
   * After a run's deletions: a failure that stops the run when there were `skipsPerRun`
   * refusals (taken as the store refusing them all), or null, having said each refusal not said
   * before.
   */
  function refusals(refused) {
    if (refused.size >= skipsPerRun) {
      const [first] = refused.values();
      return new PhotoStoreError(
        `Blob Storage refused ${refused.size} deletions in one run, each for a reason given for that blob (the first: ${describe(first).replace(/\.$/, "")}); so many is taken as the store refusing them all.`,
      );
    }
    for (const [name, err] of refused) {
      if (refusedBefore.has(name)) continue;
      refusedBefore.add(name);
      warn(`PHOTO DELETE REFUSED for ${name}: ${describe(err)} It is skipped and tried again later; the other deletions go on.`);
    }
    return null;
  }

  /** One run of the queue. Resolves { deleted, skipped, left, failed }. */
  async function drain() {
    let deleted = 0;
    let dropped = 0;
    const refused = new Map(); // name → its failure, for this run
    let failure = null;
    try {
      while (deleted < deletesPerRun && !failure) {
        const want = Math.min(deleting, deletesPerRun - deleted);
        // The names refused this run are left out; at most refused.size of the first rows are theirs.
        const names = pending.all(want + refused.size).map((r) => r.name).filter((n) => !refused.has(n)).slice(0, want);
        if (!names.length) break;
        const results = await Promise.allSettled(names.map(async (name) => {
          // Checked just before the deletion is sent. Once no meal points to a name, nothing can
          // point one at it again: a new photo has a new name, and a copy needs a meal to copy from.
          if (inUse.get(name)) {
            done.run(name);
            dropped += 1;
            return;
          }
          if (!PHOTO_NAME.test(name)) {
            warn(`Photo deletes: "${name}" is not the name of a meal photo, so it was dropped from the queue and nothing was deleted.`);
            done.run(name);
            dropped += 1;
            return;
          }
          await store.remove(name);
          done.run(name);
          refusedBefore.delete(name);
          deleted += 1;
        }));
        for (const [i, result] of results.entries()) {
          if (result.status === "fulfilled") continue;
          if (aboutOneBlob(result.reason)) {
            refused.set(names[i], result.reason);
            toTheBack.run(names[i]);
          } else {
            failure ??= result.reason;
          }
        }
        if (refused.size >= skipsPerRun) break;
      }
      failure ??= refusals(refused);
      const left = waiting();
      if (failure) {
        if (!failing) warn(`PHOTO DELETE FAILED: ${describe(failure)} ${left} photos wait to be deleted from Blob Storage; tried again in a minute.`);
        failing = true;
      } else if (failing) {
        log("Photo deletes work again.");
        failing = false;
      }
      if (deleted || dropped || refused.size) {
        log(`Photo deletes: ${deleted} deleted, ${refused.size} refused and skipped, ${dropped} dropped from the queue (pointed to again, or not a photo's name), ${left} left.`);
      }
      return { deleted, skipped: refused.size, left, failed: Boolean(failure) };
    } catch (err) {
      // The database itself (a read that failed): said, and tried again at the next tick.
      warn(`PHOTO DELETE FAILED: ${describe(err)}`);
      return { deleted, skipped: refused.size, left: null, failed: true };
    }
  }

  let running = null;
  let again = false;
  /**
   * Drains now, and again after each run that left names it did not try (or that were asked for
   * meanwhile), until the queue is empty, a run fails, or only names refused in the last run are
   * left: those wait for the next minute's run. Resolves when it stops.
   */
  function kick() {
    again = true;
    running ??= (async () => {
      try {
        while (again) {
          again = false;
          const run = await drain();
          if (run.failed) break;
          if (run.left > run.skipped) {
            again = true;
            await new Promise((resolve) => setTimeout(resolve, pauseMs).unref());
          }
        }
      } finally {
        running = null;
      }
    })();
    return running;
  }

  let marker = null;
  let sweeping = null;
  /** One sweep (one at a time). Resolves { listed, deleted, skipped, failed }. */
  function sweep() {
    sweeping ??= sweepOnce().finally(() => (sweeping = null));
    return sweeping;
  }
  async function sweepOnce() {
    let listed = 0;
    let deleted = 0;
    const refused = new Map(); // name → its failure, for this sweep
    let failure = null;
    try {
      for (let page = 0; page < sweepPages; page++) {
        const { blobs, next } = await store.list({ marker, max: sweepPageSize });
        listed += blobs.length;
        const old = blobs.filter((b) => PHOTO_NAME.test(b.name) && now() - b.at >= sweepAgeMs).map((b) => b.name);
        // Which of them some meal points to, a batch at a time, each read whole.
        const used = new Set();
        for (let at = 0; at < old.length; at += 500) {
          const chunk = old.slice(at, at + 500);
          const rows = db.prepare(`SELECT DISTINCT name FROM photo_blobs WHERE name IN (${chunk.map(() => "?").join(",")})`).all(...chunk);
          for (const { name } of rows) used.add(name);
        }
        let full = false;
        for (const name of old) {
          if (used.has(name)) continue;
          if (deleted >= sweepDeletes) {
            full = true;
            break;
          }
          if (inUse.get(name)) continue; // pointed to since the batch was read: never deleted
          try {
            await store.remove(name);
          } catch (err) {
            if (!aboutOneBlob(err)) throw err;
            refused.set(name, err); // skipped; tried again when the sweep comes round to it
            if (refused.size >= skipsPerRun) break;
            continue;
          }
          done.run(name); // if it was queued too, it is gone now
          refusedBefore.delete(name);
          deleted += 1;
        }
        // A page left part-done by the bound on deletions is listed again next time. Otherwise,
        // and after too many refusals, go on from the next page, so refusals never hold the
        // sweep on one page.
        if (full) break;
        marker = next;
        if (!next || refused.size >= skipsPerRun) break;
      }
      failure = refusals(refused);
    } catch (err) {
      failure = err;
    }
    if (failure) {
      if (!sweepFailing) warn(`PHOTO SWEEP FAILED: ${describe(failure)} Tried again in an hour.`);
      sweepFailing = true;
    } else if (sweepFailing) {
      log("The photo sweep works again.");
      sweepFailing = false;
    }
    if (listed || deleted) {
      log(`Photo sweep: ${listed} listed, ${deleted} deleted (old enough, and no meal points to them), ${refused.size} refused and skipped.`);
    }
    return { listed, deleted, skipped: refused.size, failed: Boolean(failure) };
  }

  /** Drains a minute after start and then every minute; sweeps ten minutes after start and then every hour. The timers do not keep the process alive. */
  function schedule() {
    const every = (first, ms, fn) => {
      const tick = async () => {
        await fn();
        setTimeout(tick, ms).unref();
      };
      setTimeout(tick, first).unref();
    };
    every(60_000, 60_000, kick);
    every(10 * 60_000, HOUR_MS, sweep);
  }

  return { drain, kick, sweep, schedule, waiting };
}
