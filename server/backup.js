// The only file that talks to Azure Blob Storage for the backups (server/photos.js does for the
// meal photos). It copies the database off the host, so a lost or damaged disk does not lose
// everyone's log, and records beside the backups each account deleted (issue #258), so a backup
// put back after the live database is lost can still have its deletions redone.

import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as sqlite from "node:sqlite";
import { Worker } from "node:worker_threads";

const HOUR_MS = 60 * 60 * 1000;
const EVERY_MS = 24 * HOUR_MS; // how long after a backup the next one is taken
const RETRY_MS = HOUR_MS; // how long after a failure it is tried again
const FIRST_MS = 60 * 1000; // how long after the server starts the first one is taken
const STALE_MS = 26 * HOUR_MS; // an admin is warned once the newest backup is older than this
const SIGN_IN_TIMEOUT_MS = 60 * 1000;

const STORAGE_VERSION = "2023-11-03";
// The most one Put Blob may carry at storage version 2019-12-12 and later (Put Blob reference).
export const PUT_BLOB_MAX_BYTES = 5000 * 1024 * 1024;
// The upload may take a minute plus a second for every 128 KiB, so it is given up on only
// once it has averaged below about 1 Mbit/s: 62 s for a 315 KB database, 11 hours at the most.
const BASE_TIMEOUT_MS = 60 * 1000;
const SLOWEST_BYTES_PER_SECOND = 128 * 1024;
export const uploadTimeoutMs = (bytes) => BASE_TIMEOUT_MS + Math.ceil((bytes / SLOWEST_BYTES_PER_SECOND) * 1000);
// A connection on which nothing moves for this long, sending or waiting for the answer, is
// given up on without waiting out the rest of the time allowed.
const STALL_MS = 60 * 1000;
// The request asks Blob Storage to say "100 Continue" before the body goes (Expect), so a
// refusal comes back before any of the file is sent. With no word in this long, the body
// goes anyway, as curl does after 1 s.
const CONTINUE_WAIT_MS = 2 * 1000;

// The copy is made 256 pages (1 MiB) at a time. Each step holds the app's connection, so a
// query from a request waits at most one step (issue #126).
const STEP_PAGES = 256;
// A copy whose first step lands inside one of the app's write transactions is refused by
// node:sqlite; it is tried again this many times, this long apart.
const COPY_TRIES = 3;
const COPY_RETRY_MS = 1000;
// The copy may take two minutes plus a second for every 256 KiB of the database (256 KiB/s,
// 2 Mbit/s, at the slowest): 2 min for today's, about 2.3 hours at 2 GB.
const COPY_BASE_MS = 2 * 60 * 1000;
const COPY_SLOWEST_BYTES_PER_SECOND = 256 * 1024;
export const copyTimeoutMs = (bytes) => COPY_BASE_MS + Math.ceil((bytes / COPY_SLOWEST_BYTES_PER_SECOND) * 1000);
// SQLite starts an online backup again whenever another connection writes the database (the
// app's own writes are carried into the copy instead), and Node tries a busy step again at
// once, for ever. Either way the copy would go on until the time limit, re-reading or
// retrying, on a host shared with two other apps. So it fails at once when the pages copied go down (it
// started again), or when they stay put this many reported steps in a row (it keeps starting again at
// its first step, or another connection holds the database). The app alone does neither: its
// transactions are synchronous, so a step that meets one is held up for that one step.
const STUCK_STEPS = 10;
// A step that finds the database busy is reported to the progress callback by some versions of Node
// (22.23.5) and tried again without a word by others (26.15.1; nodejs/node#66769). There no step
// can be counted and no limit checked in the callback, so a copy that reports no step in this long
// is given up as well. For a step of 1 MiB this is about 17 KiB/s. A copy of one or two steps is held
// to less time by this than by copyTimeoutMs, and this is the only limit on a copy made in one step,
// which never calls progress.
const COPY_STALL_MS = 60 * 1000;
// Copies given up that way which node:sqlite has not ended yet: it has no way to stop one, so the copy
// goes on until the database is free, and ends at the next step it reports, or when it is done. No
// backup starts another meanwhile.
const overdueCopies = new Set();
// What to do, said in every failure that another connection or process causes. "An hour" is
// RETRY_MS.
const CLOSE_THE_OTHER = "Close it (a sqlite3 shell open on the live database file, for example); the next backup is tried in an hour.";
// The check of the copy runs in a worker, which is given this long and this little memory.
const CHECK_TIMEOUT_MS = 15 * 60 * 1000;
const CHECK_LIMITS = { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4, stackSizeMb: 1 };
// Checks given up at their time limit whose worker has not ended yet. terminate() cannot stop
// SQLite partway through a call, so such a thread may keep running, and the host's cores are
// shared with two other apps; while one does, no backup starts another.
const overdueChecks = new Set();

/**
 * Writes a checked copy of the open database to `file`, without holding the server's one
 * thread for longer than a step (issue #126). Throws when the copy cannot be made or is
 * damaged.
 *
 * The copy is SQLite's online backup (`sqlite.backup`, Node 22.16 and later) of the app's own
 * connection: a step of pages at a time on libuv's threadpool, the app's queries and writes
 * going in between, and writes made meanwhile carried into the copy. There is no second
 * connection to the database, so nothing depends on file locking on the network share. Each
 * step's pages are synced to disk in the step's progress callback: the backup's last step
 * syncs whatever is left while holding the app's connection, and unpaced that was the whole
 * copy (4.3 s for 1 GB on Linux). Without `sqlite.backup` (older Node), the copy is VACUUM
 * INTO on the main thread with the sync of the copy skipped.
 *
 * The copy is then checked with PRAGMA integrity_check in a worker thread (checkCopy).
 * Resolves with what the copy took, for the log: how it was made, its time, and for a copy in
 * steps the steps taken, the longest sync and the longest step; and the check's time.
 * `backup`, `check`, `timeoutMs`, `retryMs` and `stallMs` are for tests; `backup: null` takes
 * the VACUUM INTO path. `log` is told of a given-up copy that could not be removed.
 */
export async function snapshot(db, file, { backup = sqlite.backup, check = checkCopy, timeoutMs = copyTimeoutMs, retryMs = COPY_RETRY_MS, stallMs = COPY_STALL_MS, log = console.log } = {}) {
  fs.rmSync(file, { force: true });
  const started = performance.now();
  const copied = typeof backup === "function" ? await copyInSteps(db, file, backup, { timeoutMs, retryMs, stallMs, log }) : copyAtOnce(db, file);
  const checking = performance.now();
  await check(file);
  return { ...copied, copyMs: checking - started, checkMs: performance.now() - checking };
}

/**
 * Whether `db` is an open DatabaseSync, asked of the object itself: a native method of
 * DatabaseSync throws "Illegal invocation" when called on anything else, and "database is not
 * open" on a closed one. `instanceof` is not enough: a Proxy around a real connection, or an
 * object made from its prototype, passes it, and sqlite.backup() then ends the whole process
 * (a segfault or a V8 fatal error; Node 22.23.5, tried). location() came in Node 22.16, with
 * sqlite.backup().
 */
function isOpenDatabaseSync(db) {
  try {
    sqlite.DatabaseSync.prototype.location.call(db);
    return true;
  } catch {
    return false;
  }
}

async function copyInSteps(db, file, backup, { timeoutMs, retryMs, stallMs, log }) {
  if (backup === sqlite.backup && !isOpenDatabaseSync(db)) throw new TypeError("The database to copy is not an open DatabaseSync.");
  const allowedMs = timeoutMs(copySize(db, { inSteps: true }));
  const started = performance.now();
  for (let attempt = 1; ; attempt += 1) {
    let fd = null;
    // The last step has no progress callback, so the count starts at one.
    const figures = { how: "steps", steps: 1, longestSyncMs: 0, longestStepMs: 0 };
    let stepStarted = performance.now();
    let copiedBefore = 0;
    let stuck = 0;
    let copying = null;
    let givenUp = false;
    let stallTimer = null;
    let giveUp;
    const stalled = new Promise((resolve, reject) => (giveUp = reject));
    const watchStep = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        givenUp = true;
        overdueCopies.add(copying);
        // However it ends, it has already been reported as failed; what it wrote goes once it has.
        const ended = () => {
          overdueCopies.delete(copying);
          removeCopy(file, log);
        };
        copying.then(ended, ended);
        giveUp(new Error(`it made no progress in ${seconds(stallMs)}: another connection or process may be holding the database. ${CLOSE_THE_OTHER}`));
      }, stallMs);
    };
    try {
      watchStep();
      copying = backup(db, file, {
        rate: STEP_PAGES,
        progress: ({ remainingPages, totalPages }) => {
          if (givenUp) throw new Error("This copy was given up.");
          const stepEnded = performance.now();
          figures.longestStepMs = Math.max(figures.longestStepMs, stepEnded - stepStarted);
          figures.steps += 1;
          // Each of these is thrown here, and node:sqlite ends the backup and rejects with it.
          // Pages copied, not pages remaining: the app's own writes can add pages to the
          // database meanwhile, and the remaining count then goes up with no restart.
          const copied = totalPages - remainingPages;
          if (copied < copiedBefore) {
            throw new Error(
              "another connection or process wrote the database while it was being copied, so the copy started over " +
                `(the app's own writes go into the copy). ${CLOSE_THE_OTHER}`,
            );
          }
          // In a row: a single step without progress is a step that met one of the app's own
          // transactions, and a long copy has many of those.
          stuck = copied === copiedBefore ? stuck + 1 : 0;
          if (stuck >= STUCK_STEPS) {
            throw new Error(`it made no progress in ${STUCK_STEPS} steps in a row: another connection or process is writing or holding the database. ${CLOSE_THE_OTHER}`);
          }
          copiedBefore = copied;
          if (stepEnded - started > allowedMs) {
            throw new Error(`it was not done in the ${seconds(allowedMs)} allowed (${figures.steps} steps)`);
          }
          fd ??= fs.openSync(file, "r+");
          fs.fdatasyncSync(fd);
          stepStarted = performance.now();
          figures.longestSyncMs = Math.max(figures.longestSyncMs, stepStarted - stepEnded);
          watchStep();
        },
      });
      await Promise.race([copying, stalled]);
      figures.longestStepMs = Math.max(figures.longestStepMs, performance.now() - stepStarted);
      return figures;
    } catch (err) {
      // node:sqlite says only "not an error" (errcode 0) when the first step met a write
      // transaction; SQLITE_BUSY (5) and SQLITE_LOCKED (6) mean the same kind of thing.
      const busy = err?.code === "ERR_SQLITE_ERROR" && [0, 5, 6].includes(err.errcode);
      if (!busy) throw new Error(`The copy could not be made: ${err?.message || err}`);
      if (attempt >= COPY_TRIES) throw new Error(`The copy could not be made: the database was busy with a write on ${COPY_TRIES} tries.`);
    } finally {
      clearTimeout(stallTimer);
      if (fd !== null) fs.closeSync(fd);
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    fs.rmSync(file, { force: true });
  }
}

// VACUUM INTO writes the copy with the connection's sync setting; syncing the copy was most
// of its cost (22.6 s with it, 0.7 s without, for 297 MiB on a hard disk), and the copy is
// deleted once sent.
// Nothing else runs on the connection while VACUUM INTO does, so the setting is off only for it.
function copyAtOnce(db, file) {
  const { synchronous } = db.prepare("PRAGMA synchronous").get();
  db.exec("PRAGMA synchronous = OFF");
  try {
    db.prepare("VACUUM INTO ?").run(file);
  } finally {
    db.exec(`PRAGMA synchronous = ${Number(synchronous)}`);
  }
  return { how: "VACUUM INTO" };
}

/** Removes a working copy and what SQLite may leave beside it. Logs what it cannot; never throws. */
function removeCopy(file, log) {
  // A working copy that cannot be removed is litter, not a reason to stop the server.
  for (const leftover of [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.rmSync(leftover, { force: true });
    } catch (err) {
      log(`Backup: could not remove ${leftover}: ${err?.message || err}`);
    }
  }
}

/** How many copies given up as stalled have not ended yet (see overdueCopies). */
export const copiesStillRunning = () => overdueCopies.size;

/** How many checks are still running past their time limit (see overdueChecks). */
export const checksStillRunning = () => overdueChecks.size;

/**
 * The `Backup copied` line: "in 63 steps in 2.1 s, longest sync 9 ms, longest step 12 ms;
 * checked in 0.1 s". On Azure this is how to see whether pacing keeps each hold short.
 */
function describeCopy({ how, steps, longestSyncMs, longestStepMs, copyMs, checkMs }) {
  const ms = (n) => `${Math.round(n)} ms`;
  const copy = how === "steps"
    ? `in ${steps} step${steps === 1 ? "" : "s"} in ${seconds(copyMs)}, longest sync ${ms(longestSyncMs)}, longest step ${ms(longestStepMs)}`
    : `with ${how} in ${seconds(copyMs)}`;
  return `${copy}; checked in ${seconds(checkMs)}`;
}

/**
 * Checks the copy at `file` with PRAGMA integrity_check in a worker thread (backup-check.js),
 * which opens only the copy. Resolves once the worker has said "ok" and ended; rejects when
 * the copy is damaged, when the worker fails or stops without an answer, or at `timeoutMs`,
 * ending the worker. `timeoutMs`, `onWorker` and `script` are for tests.
 */
export function checkCopy(file, { timeoutMs = CHECK_TIMEOUT_MS, onWorker, script = new URL("./backup-check.js", import.meta.url) } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: { file }, resourceLimits: CHECK_LIMITS });
    onWorker?.(worker);
    let found = null;
    let failure = null;
    let settled = false;
    // At the time limit the answer is a failure at once: terminate() cannot stop SQLite
    // partway through a call, and the backup (and the schedule after it) must not wait on one.
    const timer = setTimeout(() => {
      settled = true;
      overdueChecks.add(worker);
      worker.terminate();
      reject(new Error(`The check of the copy took longer than ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    worker.on("message", (lines) => (found = lines));
    worker.on("error", (err) => (failure ??= new Error(`The check of the copy failed: ${err?.message || err}`)));
    worker.on("exit", (code) => {
      clearTimeout(timer);
      overdueChecks.delete(worker);
      if (settled) return;
      // The worker answers with the first lines of integrity_check, as strings; anything else
      // is a broken check, never "ok" (and joining it could throw here, ending the server).
      const lines = Array.isArray(found) && found.length > 0 && found.every((line) => typeof line === "string") ? found : null;
      if (failure) reject(failure);
      else if (found === null) reject(new Error(`The check of the copy stopped without an answer (exit code ${code}).`));
      else if (!lines) reject(new Error("The check of the copy answered in a form it never should."));
      else if (lines.join() !== "ok") reject(new Error(`The copy failed its integrity check: ${lines.join("; ")}`));
      else resolve();
    });
  });
}

/**
 * The size of the copy `snapshot` would make, without making it: what the backup copies is
 * every page, and VACUUM INTO leaves out the free ones.
 */
export function copySize(db, { inSteps = typeof sqlite.backup === "function" } = {}) {
  const pragma = (name) => Number(db.prepare(`PRAGMA ${name}`).get()[name]);
  try {
    const pages = pragma("page_count") - (inSteps ? 0 : pragma("freelist_count"));
    return pages * pragma("page_size");
  } catch (err) {
    // A database that another connection or process holds is "database is locked" (SQLITE_BUSY)
    // here, after the connection's busy timeout, before any copy starts.
    if (err?.code !== "ERR_SQLITE_ERROR" || ![5, 6].includes(err.errcode)) throw err;
    throw new Error(`The database could not be read to size the copy (${err.message}): another connection or process holds it. ${CLOSE_THE_OTHER}`);
  }
}

/** The name a backup taken at this moment is stored under: calories-2026-12-01T02-25-32Z.db */
export const backupName = (at) => `calories-${at.toISOString().slice(0, 19).replaceAll(":", "-")}Z.db`;

/**
 * Makes `upload(name, file)`, which stores the file at `file` as one backup in the container
 * at `containerUrl` (https://ACCOUNT.blob.core.windows.net/CONTAINER). It signs in as the web
 * app's managed identity, so there is no storage key to keep: Azure App Service gives the
 * app the two IDENTITY_ values, and they are worth nothing outside it.
 *
 * The file goes up as one Put Blob, read from disk as the connection takes it, so memory
 * holds a few chunks of it whatever its size. The role this identity holds may create a blob
 * and not overwrite one (azure/backup-role.json), and the request also asks for that itself
 * (If-None-Match: *). A failed upload is not tried again here: the next backup, an hour
 * later, is a new copy under a new name, so it never meets the blob an unclear failure may
 * have left. `fetch` (the sign-in), `request`, `maxBytes`, `timeoutMs`, `stallMs` and
 * `continueWaitMs` are for tests.
 */
export function makeBlobUploader({
  containerUrl, identityEndpoint, identityHeader, fetch = globalThis.fetch, request = https.request,
  maxBytes = PUT_BLOB_MAX_BYTES, timeoutMs = uploadTimeoutMs, stallMs = STALL_MS, continueWaitMs = CONTINUE_WAIT_MS,
}) {
  const container = String(containerUrl ?? "").replace(/\/+$/, "");
  return async function upload(name, file) {
    // A wrong setting fails the backup, which an admin is warned of. It must not stop the
    // server from starting.
    if (!isContainerUrl(container)) {
      throw new Error("BACKUP_CONTAINER_URL must look like https://ACCOUNT.blob.core.windows.net/CONTAINER");
    }
    if (!identityEndpoint || !identityHeader) throw new Error("This host has no managed identity to sign in to storage with.");
    const { size } = await fs.promises.stat(file);
    if (size > maxBytes) {
      throw new Error(`The backup is ${size} bytes, more than the ${maxBytes} that one upload to Blob Storage can carry.`);
    }

    const { token } = await storageSignIn({ identityEndpoint, identityHeader, fetch });

    const answer = await putFile(request, `${container}/${encodeURIComponent(name)}`, {
      file,
      size,
      allowedMs: timeoutMs(size),
      stallMs,
      continueWaitMs,
      headers: {
        Authorization: `Bearer ${token}`,
        "x-ms-version": STORAGE_VERSION,
        "x-ms-blob-type": "BlockBlob",
        "Content-Type": "application/vnd.sqlite3",
        // Put Blob needs the exact length; with it set, the body is never sent chunked.
        "Content-Length": size,
        // Store it only if no blob has this name: a backup is never written over.
        "If-None-Match": "*",
        Expect: "100-continue",
      },
    });
    if (answer.status !== 201) {
      throw new Error(`Blob storage refused the backup (HTTP ${answer.status}${answer.code ? `, ${answer.code}` : ""}).`);
    }
    // Put Blob cannot store fewer bytes than Content-Length; a 201 before they are all sent is
    // something else answering, and is not a backup.
    if (!answer.sentAll) {
      throw new Error(`Blob storage answered 201 before all ${bytes(size)} had been sent, so the backup is not counted as stored.`);
    }
  };
}

/**
 * Asks the host for a token for Azure Storage, signed in as the web app's managed identity: Azure
 * App Service gives the app IDENTITY_ENDPOINT and IDENTITY_HEADER, which are worth nothing outside
 * it. Resolves { token, expiresAt }: expiresAt is when the token runs out, in milliseconds, from
 * the answer's `expires_on` (Unix seconds), or null when the answer does not say. The meal photos
 * (server/photos.js) sign in the same way.
 */
export async function storageSignIn({ identityEndpoint, identityHeader, fetch = globalThis.fetch, timeoutMs = SIGN_IN_TIMEOUT_MS }) {
  if (!identityEndpoint || !identityHeader) throw new Error("This host has no managed identity to sign in to storage with.");
  const asked = await fetch(`${identityEndpoint}?resource=${encodeURIComponent("https://storage.azure.com/")}&api-version=2019-08-01`, {
    headers: { "X-IDENTITY-HEADER": identityHeader },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!asked.ok) throw new Error(`The host refused a storage sign-in (HTTP ${asked.status}).`);
  const { access_token: token, expires_on: expiresOn } = await asked.json();
  if (!token) throw new Error("The host's storage sign-in came back empty.");
  const seconds = Number(expiresOn);
  return { token, expiresAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null };
}

/**
 * https://ACCOUNT.blob.core.windows.net/CONTAINER and nothing more: no port that is not a
 * port, no sign-in, query or fragment, one path segment. Checked with the URL parser too, so
 * that nothing passes here that https.request would then refuse.
 */
export function isContainerUrl(container) {
  if (!/^https:\/\/[^/?#@]+\/[^/?#]+$/.test(container)) return false;
  try {
    const url = new URL(container);
    return url.protocol === "https:" && !url.username && !url.password && /^\/[^/]+$/.test(url.pathname);
  } catch {
    return false;
  }
}

const seconds = (ms) => `${Number((ms / 1000).toFixed(1))} s`;
const bytes = (n) => `${n} byte${n === 1 ? "" : "s"}`;

/**
 * PUTs the file as the body of one request to `url`, read from disk no faster than the
 * connection takes it, and resolves with the answer's status and error code, and whether
 * every byte had been handed to the request (`sentAll`). The headers go first, and the body once the server
 * says "100 Continue" (or after `continueWaitMs` without a word). Rejects when the
 * connection fails, when it is not made within `stallMs`, when nothing moves on it for
 * `stallMs` (socket idle: no bytes sent or received), or when the whole has taken
 * `allowedMs`. Once every byte has been handed to the request, a failure says the backup may
 * have been stored all the same.
 */
function putFile(request, url, { file, size, allowedMs, stallMs, continueWaitMs, headers }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    // A body of no bytes is whole before it starts: a server may answer such a request without
    // asking for it ("100 Continue" is skippable when there is no body, RFC 9110).
    let sentAll = size === 0;
    // Whether the connection was ever made (for https, its TLS too). The body can start before
    // it is, into the socket's buffer, and then nothing has left the machine.
    let connected = false;
    // The copy is opened only when the body starts, so nothing is left open if it never does.
    let source = null;
    let req;
    try {
      // Node sends the headers at once when they carry Expect, and the body only when written.
      req = request(url, { method: "PUT", headers, agent: false }, (res) => {
        // The status is all that is needed. An answer can come before the body is all sent,
        // such as a refusal; settling stops the sending and closes the connection either way.
        settle(() => resolve({ status: res.statusCode, code: res.headers["x-ms-error-code"] ?? null, sentAll }));
      });
    } catch (err) {
      reject(new Error(`Blob storage did not take the backup: ${err.message}.`));
      return;
    }
    // A body longer or shorter than its Content-Length is an error, never a blob. Node then
    // throws from write() or end(), which is why the body is written by hand below: through
    // pipe(), that throw is uncaught and ends the whole server.
    req.strictContentLength = true;
    const fail = (reason) =>
      settle(() => reject(new Error(
        `Blob storage did not take the backup: ${reason}.` +
          (sentAll && connected ? ` All ${bytes(size)} had been sent, so it may have been stored anyway.` : ""),
      )));
    const timers = [];
    function settle(finish) {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      source?.destroy();
      req.destroy();
      finish();
    }
    function guarded(step) {
      try {
        step();
      } catch (err) {
        fail(`the copy did not match its Content-Length (${err.code ?? err.message})`);
      }
    }
    // The body starts once, on "100 Continue" or the wait, whichever comes first: a 100 that
    // comes after the wait must not send the file a second time.
    function send() {
      if (source || settled) return;
      // Read to the end of the file, not to the size measured: a copy that grew since then
      // must trip the length check, never be cut to fit and stored.
      source = fs.createReadStream(file);
      source.on("error", (err) => fail(`the copy could not be read: ${err.message}`));
      let written = 0;
      source.on("data", (chunk) => guarded(() => {
        const room = req.write(chunk);
        written += chunk.length;
        // The last byte has just been handed to the request, so a server can have the whole
        // body from here on, and not before (issue #156). Neither the request's "finish" nor
        // the read stream's "end" will do: both can come after the server's 201, and a stored
        // backup was then refused (seen on Windows and on Linux CI).
        if (written >= size) sentAll = true;
        if (!room) source.pause();
      }));
      source.on("end", () => guarded(() => req.end()));
    }
    timers.push(setTimeout(() => fail(`it was not done in the ${seconds(allowedMs)} allowed`), allowedMs));
    timers.push(setTimeout(send, continueWaitMs));
    // The socket's idle timer below starts only once it is connected, so finding the host and
    // connecting have a limit of their own.
    const connecting = setTimeout(() => fail(`no connection was made in ${seconds(stallMs)}`), stallMs);
    timers.push(connecting);
    req.on("socket", (socket) => {
      if (socket.connecting) socket.once("connect", () => clearTimeout(connecting));
      else clearTimeout(connecting);
      // A new socket each time (agent: false), so the event is still to come.
      socket.once(socket.encrypted ? "secureConnect" : "connect", () => (connected = true));
    });
    req.on("continue", send);
    req.on("drain", () => source?.resume());
    req.setTimeout(stallMs, () => fail(`nothing moved on the connection for ${seconds(stallMs)}`));
    req.on("error", (err) => fail(err.message));
  });
}

/**
 * The backups of one database. `runOnce` takes a backup now and never throws; it resolves
 * true when the backup was stored. `takeNow` does the same and resolves with the backup's name
 * and size, or the reason it failed (for a backup asked for, server/backup-requests.js). Backups
 * run one at a time, in the order asked. `warning` is what an admin should be told, or null while
 * backups are healthy: it speaks up when the newest backup is over 26 hours old, or when
 * none has worked since the server started and one has failed or two hours have passed.
 * The working copies live in `tmpDir`, a folder of their own; making the backups says where
 * that is and removes any copy there that a server killed partway through a backup left
 * behind, unless the folder is under `sharedDir` (/home on App Service, which every instance
 * shares, so another instance's copy there is not this server's to judge). A database whose
 * copy would be more than one upload can carry (`maxBytes`) is refused before any copy is
 * made, and no backup starts while an earlier check is still running past its time limit, or an
 * earlier copy given up as stalled has not ended.
 * Each copy logs a `Backup copied` line with its figures. `sharedDir`, `backup`, `check`,
 * `copyTimeout`, `retryMs` and `copyStallMs` are for tests (see `snapshot`).
 */
export function makeBackups({
  db, upload, now = Date.now, tmpDir = path.join(os.tmpdir(), "snapandlog-backups"), log = console.log, sharedDir = "/home",
  maxBytes = PUT_BLOB_MAX_BYTES, backup = sqlite.backup, check = checkCopy, copyTimeout = copyTimeoutMs, retryMs = COPY_RETRY_MS,
  copyStallMs = COPY_STALL_MS,
}) {
  const startedAt = now();
  let lastOkAt = null;
  let lastError = null;
  const inSteps = typeof backup === "function";
  makeFolder(tmpDir, log);
  const real = realPath(tmpDir);
  log(
    `Backup: working copies are made in ${real}, ` +
      (inSteps ? "in steps (sqlite.backup)." : `with VACUUM INTO on the main thread (Node ${process.version} has no sqlite.backup).`),
  );
  const shared = realPath(sharedDir);
  if (real === shared || real.startsWith(shared + path.sep)) {
    log(
      `WARNING: backup working copies are made in ${real}, inside ${shared}, which every instance of the app shares. ` +
        "Copies left there by a stopped server are not removed. Point TMPDIR at a folder of this instance's own.",
    );
  } else {
    removeLeftoverCopies(tmpDir, log);
  }

  // One backup at a time: one asked for by the deploy script (#129) waits for a scheduled one
  // under way, and the other way round. Two at once would copy the same connection twice over.
  let queue = Promise.resolve();
  /**
   * Takes a backup now, after any under way, and never throws. Resolves with what happened:
   * { stored: true, name, bytes } or { stored: false, error }.
   */
  function takeNow() {
    const run = queue.then(backupOnce);
    queue = run.then(() => {}, () => {});
    return run;
  }
  /** Takes a backup now; resolves true when it was stored. */
  async function runOnce() {
    return (await takeNow()).stored;
  }

  async function backupOnce() {
    const at = new Date(now());
    const file = path.join(tmpDir, `backup-${process.pid}-${at.getTime()}.db`);
    try {
      if (checksStillRunning() > 0) {
        throw new Error("The check of an earlier copy is still running past its time limit, so no copy was made.");
      }
      if (copiesStillRunning() > 0) {
        throw new Error(`An earlier copy, given up because it made no progress, has not ended, so no copy was made: another connection or process may be holding the database. ${CLOSE_THE_OTHER}`);
      }
      // A copy too big to upload is not worth making, and making it writes the whole database
      // to the host's disk again every hour.
      const coming = copySize(db, { inSteps });
      if (coming > maxBytes) {
        throw new Error(`The database's copy would be ${coming} bytes, more than the ${maxBytes} that one upload to Blob Storage can carry, so none was made.`);
      }
      // Again before every copy: a folder removed while the server runs would otherwise fail
      // every backup until a restart ("unable to open database").
      fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
      const copied = await snapshot(db, file, { backup, check, timeoutMs: copyTimeout, retryMs, stallMs: copyStallMs, log });
      log(`Backup copied ${describeCopy(copied)}`);
      const { size } = await fs.promises.stat(file);
      const name = backupName(at);
      const started = performance.now();
      // The copy is handed over as a file, never read whole into memory.
      await upload(name, file);
      lastOkAt = now();
      lastError = null;
      log(`Backup stored: ${name} (${size} bytes in ${((performance.now() - started) / 1000).toFixed(1)} s)`);
      return { stored: true, name, bytes: size };
    } catch (err) {
      // A network failure says only "fetch failed"; the reason is in its cause.
      lastError = [err?.message || String(err), err?.cause?.code].filter(Boolean).join(": ");
      log(`Backup FAILED: ${lastError}`);
      return { stored: false, error: lastError };
    } finally {
      removeCopy(file, log);
    }
  }

  function warning() {
    const t = now();
    if (lastOkAt !== null && t - lastOkAt < STALE_MS) return null;
    if (lastOkAt === null && !lastError && t - startedAt < 2 * HOUR_MS) return null;
    const last = lastOkAt === null
      ? `No backup has been stored since the server started on ${stamp(startedAt)}.`
      : `The last backup was stored on ${stamp(lastOkAt)}.`;
    return `The database is not being backed up. ${last}${lastError ? ` The latest try failed: ${lastError}` : ""}`;
  }

  return { runOnce, takeNow, warning };
}

const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// A working copy, as runOnce names it, and what SQLite may leave beside it.
const COPY_NAME = /^backup-(\d+)-(\d+)\.db(-journal|-wal|-shm)?$/;

/**
 * Removes working copies a server left in `dir` when it was killed partway through a backup:
 * the copy of a process that is no longer running, or of an earlier process that had this
 * one's id (a container restarts its server under the same id), named before this process
 * started. A copy of another process that is still running is left alone. Logs what it
 * removes and what it cannot, carries on past an entry it cannot remove, and never throws.
 */
function removeLeftoverCopies(dir, log) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    log(`Backup: could not look for old copies in ${dir}: ${err?.message || err}`);
    return;
  }
  for (const entry of entries) {
    const match = COPY_NAME.exec(entry);
    if (!match) continue;
    const pid = Number(match[1]);
    const madeAt = Number(match[2]);
    const leftover = pid === process.pid ? madeAt < performance.timeOrigin : !isRunning(pid);
    if (!leftover) continue;
    try {
      const file = path.join(dir, entry);
      const { size } = fs.statSync(file);
      fs.rmSync(file, { force: true });
      log(`Backup: removed ${entry} (${size} bytes), a copy left by a server that stopped partway through a backup.`);
    } catch (err) {
      log(`Backup: could not remove ${entry}, an old copy: ${err?.message || err}`);
    }
  }
}

/** Makes the copies' folder, readable by this user alone. Logs a failure; never throws. */
function makeFolder(dir, log) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    log(`Backup: could not make ${dir}: ${err?.message || err}`);
  }
}

/** The folder's real path, links followed, or its absolute path if that cannot be read. */
function realPath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, and belongs to someone else.
    return err?.code === "EPERM";
  }
}

/**
 * Takes a backup a minute after the server starts, then a day after each one that worked
 * and an hour after each one that failed. The timers do not keep the process alive.
 */
export function scheduleBackups(backups, setTimer = setTimeout) {
  const later = (ms) => setTimer(tick, ms).unref();
  // Nothing here may throw: a rejection nobody handles ends the process.
  async function tick() {
    const stored = await backups.runOnce().catch(() => false);
    later(stored ? EVERY_MS : RETRY_MS);
  }
  later(FIRST_MS);
}

// ---------- the list of deleted accounts (issue #258) ----------
//
// Each account deleted is recorded beside the backups, so that a backup put back after the live
// database is lost can still have its deletions redone (scripts/redo-deletions.mjs --list). A record
// is an empty blob in the backups' container, and its name is the record: the UTC time of the
// deletion, the account number, and 8 random hex digits, such as
// deleted-2026-12-18T10-00-00Z-id-7-3f9a0c1e. Nothing else is kept. The random part gives each try a
// name of its own, so a try never meets a blob that an earlier one, given up as failed, may have
// stored (what Azure answers the create-only role then has not been tried); a duplicate is harmless,
// as the script takes each number once. The lifecycle rule in azure/backup-lifecycle.json deletes a
// record 90 days after it is made, as it does a backup, and soft delete keeps it 30 days more.

/**
 * How long a deletion may wait in the database to be recorded before it is dropped unrecorded: by
 * then every backup from before it is gone (90 days, then 30 in soft delete).
 */
export const DELETION_RECORD_DAYS = 120;
const DAY_MS = 24 * HOUR_MS;
const RECORD_TIMEOUT_MS = 20 * 1000; // the sign-in, and then the request
const RECORD_EVERY_MS = 60 * 1000; // how often the records waiting are tried
const RECORD_NAME = /^deleted-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z-id-([1-9]\d{0,15})-[0-9a-f]{8}$/;
const UTC_SECOND = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/; // as the trigger users_deleted writes it
const utcSecond = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/**
 * The name of the record of account `accountId` deleted at `deletedAt` (2026-12-18T10:00:00Z), or
 * null when those are not an account number and a UTC time. `nonce` is for tests.
 */
export function deletionRecordName(accountId, deletedAt, nonce = crypto.randomBytes(4).toString("hex")) {
  if (!Number.isSafeInteger(accountId) || accountId < 1 || typeof deletedAt !== "string" || !UTC_SECOND.test(deletedAt)) return null;
  return `deleted-${deletedAt.replaceAll(":", "-")}-id-${accountId}-${nonce}`;
}

/** What a record's name says: { id, at }, at as 2026-12-18T10:00:00Z; or null when it is not a record's name. */
export function readDeletionRecordName(name) {
  const m = RECORD_NAME.exec(name);
  if (!m || !Number.isSafeInteger(Number(m[5]))) return null;
  return { id: Number(m[5]), at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z` };
}

/**
 * Makes `write(name)`, which stores one deletion's record: an empty blob named `name` in the
 * backups' container at `containerUrl`, signed in as the web app's managed identity as the backups
 * are, and only if no blob has the name (If-None-Match: *). The identity's role may create a blob
 * and do nothing else (azure/backup-role.json). Resolves on Blob Storage's 201; rejects with the
 * reason on anything else, never with the token. `fetch` (the sign-in and the request) and
 * `timeoutMs` are for tests.
 */
export function makeRecordWriter({ containerUrl, identityEndpoint, identityHeader, fetch = globalThis.fetch, timeoutMs = RECORD_TIMEOUT_MS }) {
  const container = String(containerUrl ?? "").replace(/\/+$/, "");
  return async function write(name) {
    if (!isContainerUrl(container)) {
      throw new Error("BACKUP_CONTAINER_URL must look like https://ACCOUNT.blob.core.windows.net/CONTAINER");
    }
    if (!readDeletionRecordName(name)) throw new Error(`${name} is not the name of a deletion record.`);
    const { token } = await storageSignIn({ identityEndpoint, identityHeader, fetch, timeoutMs });
    const res = await fetch(`${container}/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: "", // sent with Content-Length: 0, never chunked
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        "x-ms-version": STORAGE_VERSION,
        "x-ms-date": new Date().toUTCString(),
        "x-ms-blob-type": "BlockBlob",
        // Store it only if no blob has this name: a record is never written over.
        "If-None-Match": "*",
      },
    });
    // The answer's body is not wanted; reading no more of it lets its connection go.
    await res.body?.cancel().catch(() => {});
    if (res.status !== 201) {
      // Azure's codes are letters and digits; anything else in the header never reaches the log.
      const said = (res.headers.get("x-ms-error-code") || "").trim();
      throw new Error(`Blob storage refused the record (HTTP ${res.status}${/^[A-Za-z0-9]{1,64}$/.test(said) ? `, ${said}` : ""}).`);
    }
  };
}

/**
 * Stores the records of the deleted accounts waiting in deletion_records, where the trigger
 * users_deleted puts one in each deletion's own transaction: oldest first, each row deleted once
 * its record is stored (`write`, from makeRecordWriter). A failure stops the run and leaves the
 * rows; it is logged once (DELETION RECORD NOT STORED), and the next run, at the next deletion
 * (`kick`) or a minute later (`schedule`), tries again, after a restart too. So storage never holds
 * up or undoes a deletion, and a record waits until it is stored. A row that has waited
 * DELETION_RECORD_DAYS is dropped unstored, whether or not there is anywhere to store it (`write`
 * null: BACKUP_CONTAINER_URL is not set). `warning()` is what an admin should be told, or null:
 * it speaks once a record has waited more than an hour. Nothing here ever throws. `nonce` (the
 * names' random part) is for tests.
 */
export function makeDeletionRecords({ db, write = null, now = Date.now, log = console.log, nonce }) {
  const oldest = db.prepare("SELECT id, account_id, deleted_at FROM deletion_records ORDER BY id LIMIT 1");
  const done = db.prepare("DELETE FROM deletion_records WHERE id = ? AND account_id = ? AND deleted_at = ?");
  const expire = db.prepare("DELETE FROM deletion_records WHERE deleted_at < ?");
  const counts = db.prepare("SELECT COUNT(*) AS n, MIN(deleted_at) AS first FROM deletion_records");
  let failure = null; // why the latest run failed, while runs keep failing

  /** One run. Resolves { stored, failed }. */
  async function drain() {
    let stored = 0;
    try {
      const dropped = expire.run(utcSecond(now() - DELETION_RECORD_DAYS * DAY_MS)).changes;
      if (dropped) {
        log(`Deletion records: ${dropped} waited ${DELETION_RECORD_DAYS} days without being stored and were dropped; every backup from before them is gone.`);
      }
      if (write) {
        // A row at a time, read whole: no statement is open across the await.
        for (let row = oldest.get(); row; row = oldest.get()) {
          const name = deletionRecordName(row.account_id, row.deleted_at, nonce?.());
          if (!name) {
            done.run(row.id, row.account_id, row.deleted_at);
            log(`Deletion records: row ${row.id} is not an account number and a UTC time, so it was dropped and nothing was stored.`);
            continue;
          }
          await write(name);
          done.run(row.id, row.account_id, row.deleted_at);
          stored += 1;
          log(`Deletion recorded beside the backups: ${name}`);
        }
      }
      if (failure) log("Deletion records are stored again.");
      failure = null;
      return { stored, failed: false };
    } catch (err) {
      // A network failure says only "fetch failed"; the reason is in its cause.
      const reason = [err?.message || String(err), err?.cause?.code].filter(Boolean).join(": ");
      if (!failure) log(`DELETION RECORD NOT STORED: ${reason} The records wait in the database and are tried again every minute.`);
      failure = reason;
      return { stored, failed: true };
    }
  }

  let running = null;
  let again = false;
  /** Runs now, and again for a deletion made meanwhile, until a run fails or nothing is left. Resolves when it stops. */
  function kick() {
    again = true;
    running ??= (async () => {
      try {
        while (again) {
          again = false;
          if ((await drain()).failed) break;
        }
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Runs a minute after start and then every minute. The timers do not keep the process alive. */
  function schedule(setTimer = setTimeout) {
    const tick = async () => {
      await kick();
      setTimer(tick, RECORD_EVERY_MS).unref();
    };
    setTimer(tick, RECORD_EVERY_MS).unref();
  }

  /** Null unless a record has waited more than an hour to be stored; then how many wait, and why. */
  function warning() {
    if (!write) return null;
    const { n, first } = counts.get();
    if (!n || first > utcSecond(now() - HOUR_MS)) return null;
    return (
      `${n} deleted account${n === 1 ? " is" : "s are"} not yet recorded beside the backups (the oldest deleted at ${first}), ` +
      `so a backup put back after the database is lost could bring ${n === 1 ? "it" : "them"} back.` +
      (failure ? ` The latest try failed: ${failure}` : "")
    );
  }

  return { drain, kick, schedule, warning };
}
