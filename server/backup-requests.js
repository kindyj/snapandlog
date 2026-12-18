// Backups taken on request (#129). Before it deploys, scripts/deploy.mjs asks the running app
// for a backup: it puts a file named deploy-<UTC time>-<8 hex digits>.request in
// DATA_DIR/backup-requests through Kudu, the host's file API, which it reaches with its Azure
// sign-in. The server looks in that folder every 15 seconds, takes a backup the usual way (a
// consistent copy through SQLite, checked, and uploaded to the backups container; see backup.js),
// and writes the answer beside the request as <id>.json, which the script reads back through Kudu.
//
// Nothing here is reachable from the internet, and nothing new is trusted: whoever can write
// that folder can already replace the database itself, and the request's contents are never read.
// Only its name is, and only a name of exactly that form. The server makes the folder when it
// starts, and only when backups are on, so the folder's being there tells the script that the
// running app takes requests.
//
// A request moves through three names: <id>.request (asked), <id>.taken (the server took it and
// is backing up), <id>.json (the answer: { stored: true, name, bytes } or { stored: false, error }).

import fs from "node:fs";
import path from "node:path";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How often the folder is looked at. The script waits 2 minutes for a request to be taken. */
export const POLL_MS = 15 * SECOND;
// A request made longer ago than this, or this far ahead of the server's clock, is not acted on:
// nobody is waiting for it (the deploy script gives up after 2 minutes, and refuses when its clock
// is more than 30 s off Azure's). Its time is in its name, so no file time on the share is trusted.
const STALE_MS = 10 * MINUTE;
// At least this long between the starts of two backups taken on request: a flood of requests
// gives a backup a minute, not one per request.
const GAP_MS = MINUTE;
// Requests taken in one look: more than this at once is only ever a flood, and the rest go unanswered.
const MOST_AT_ONCE = 20;
// Answers, and anything a stopped server left, go after a day.
const KEEP_MS = 24 * HOUR;

/**
 * deploy-20261202T100332Z-1a2b3c4d.request, .taken or .json (and .json.writing, an answer being
 * written): the only names acted on.
 */
export const REQUEST_NAME = /^(deploy-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8})\.(request|taken|json|json\.writing)$/;

/**
 * When a request was made, from its name, or NaN when the name is not a request's or its time is
 * not a real one (month 13, or 30 February: a time must read back as written).
 */
export function requestTime(name) {
  const m = REQUEST_NAME.exec(name);
  if (!m) return NaN;
  const written = `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}`;
  const at = Date.parse(`${written}Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 19) === written ? at : NaN;
}

/**
 * The requests in `dir`, answered with `backups.takeNow()` (backup.js). `poll` looks once and
 * never throws. A problem with the folder is logged once until it changes; a problem with one
 * entry is logged once for that entry, and the look carries on with the rest, so one bad entry
 * (a directory named like a request, say) stops no other request. `now` and `log` are for tests.
 */
export function makeBackupRequests({ dir, backups, now = Date.now, log = console.log }) {
  const makeFolder = () => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    makeFolder();
  } catch (err) {
    log(`Backup requests: could not make ${dir}: ${err?.message || err}`);
  }
  let lastTakenAt = -Infinity;
  let busy = false;
  let lastProblem = "";
  // Each entry's problem is said once while it lasts (name and problem), as in the leftover-copy
  // sweep of backup.js.
  let reported = new Set();
  let seen = new Set();
  function entryProblem(name, text) {
    const key = `${name}\n${text}`;
    seen.add(key);
    if (!reported.has(key)) log(`Backup requests: ${name}: ${text}`);
  }

  // A directory, a link or anything else not a plain file is never removed: rm without recursive
  // refuses a directory, and the look leaves such entries alone before it gets here.
  const remove = (name) => fs.promises.rm(path.join(dir, name), { force: true });
  /**
   * Writes an answer whole or not at all: to a name no request has, then renamed into place. The
   * temporary file is made exclusively, so a name already there (a file, or a link planted to
   * point elsewhere, such as at the database) is never written through: the answer fails instead.
   */
  async function answer(id, result) {
    const file = path.join(dir, `${id}.json`);
    try {
      await fs.promises.writeFile(`${file}.writing`, JSON.stringify(result), { mode: 0o600, flag: "wx" });
    } catch (err) {
      if (err?.code === "EEXIST") throw new Error(`${id}.json.writing is already there, so no answer was written; it was left alone.`);
      throw err;
    }
    await fs.promises.rename(`${file}.writing`, file);
  }

  async function lookOnce() {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      // The folder was removed after the server started: it is made again, so requests work again.
      makeFolder();
      log(`Backup requests: ${dir} was gone; made it again.`);
      return;
    }
    const t = now();
    const asked = [];
    const stale = [];
    for (const entry of entries) {
      const name = entry.name;
      const m = REQUEST_NAME.exec(name);
      if (!m) continue;
      try {
        const at = requestTime(name);
        if (!Number.isFinite(at)) {
          entryProblem(name, "named like a request, but its time is not a real time; left alone.");
          continue;
        }
        if (!entry.isFile()) {
          entryProblem(name, "named like a request, but not a plain file; left alone.");
          continue;
        }
        const kind = m[8];
        if (kind === "request") {
          if (Math.abs(t - at) <= STALE_MS) asked.push(m[1]);
          else {
            await remove(name);
            stale.push(name);
          }
        } else if (t - at > KEEP_MS) {
          // An answer a day old, or a .taken a stopped server left: nobody is waiting for either.
          await remove(name);
        }
      } catch (err) {
        entryProblem(name, err?.message || String(err));
      }
    }
    // One line for any number: a flood of old requests is not a flood of log lines.
    if (stale.length) {
      log(`Backup requests: removed ${stale.length} request${stale.length === 1 ? "" : "s"} made more than 10 minutes from now, too far to act on (the first: ${stale.sort()[0]}).`);
    }
    await takeAsked(asked, t);
  }

  async function takeAsked(asked, t) {
    if (!asked.length || t - lastTakenAt < GAP_MS) return;
    asked.sort();
    for (const id of asked.slice(MOST_AT_ONCE)) {
      try {
        await remove(`${id}.request`);
      } catch (err) {
        entryProblem(`${id}.request`, err?.message || String(err));
      }
    }
    const taken = [];
    for (const id of asked.slice(0, MOST_AT_ONCE)) {
      try {
        await fs.promises.rename(path.join(dir, `${id}.request`), path.join(dir, `${id}.taken`));
        taken.push(id);
      } catch (err) {
        // ENOENT: gone meanwhile (taken back by the script, or by another instance).
        if (err?.code !== "ENOENT") entryProblem(`${id}.request`, err?.message || String(err));
      }
    }
    if (!taken.length) return;
    lastTakenAt = t;
    log(`Backup requested (${taken.join(", ")}): taking one now.`);
    const result = await backups.takeNow();
    const answered = [];
    for (const id of taken) {
      try {
        await answer(id, result.stored ? { stored: true, name: result.name, bytes: result.bytes } : { stored: false, error: String(result.error) });
        answered.push(id);
        await remove(`${id}.taken`);
      } catch (err) {
        entryProblem(`${id}.taken`, err?.message || String(err));
      }
    }
    const how = answered.length === taken.length ? "answered" : `answered ${answered.length} of ${taken.length}`;
    log(`Backup requested (${taken.join(", ")}): ${result.stored ? `stored as ${result.name}` : `failed (${String(result.error).replace(/\.$/, "")})`}; ${how}.`);
  }

  async function poll() {
    if (busy) return;
    busy = true;
    seen = new Set();
    try {
      await lookOnce();
      lastProblem = "";
    } catch (err) {
      const text = err?.message || String(err);
      if (text !== lastProblem) log(`Backup requests: ${text}`);
      lastProblem = text;
    } finally {
      // A problem not met in this look is forgotten, so it is said again if it comes back.
      reported = seen;
      busy = false;
    }
  }

  return { poll };
}

/** Looks for requests every POLL_MS. The timers do not keep the process alive. */
export function scheduleBackupRequests(requests, setTimer = setTimeout, every = POLL_MS) {
  const later = () => setTimer(tick, every).unref();
  async function tick() {
    await requests.poll().catch(() => {}); // poll never throws; nothing here may end the process
    later();
  }
  later();
}
