// Slice 2 of issue #138: copies the meal photos still kept only in the database (meals.thumb) to
// Blob Storage, a few at a time, when PHOTOS_CONTAINER_URL is set. The database copy is kept: a
// meal whose thumb has bytes is shown, downloaded and counted from the database even when it also
// has a blob ("Both kinds at once" in docs/meals-photos-export.md), so nothing a person sees
// changes. Slice 3 (photo-clear.js) clears the database copies, each only once its blob is read
// back and found to be the same photo.
//
// One photo at a time: read its bytes (one row, read whole), upload them under a new name, read
// them back and compare their tag with the stored one, then one INSERT that points the meal at the
// blob only if the meal is still there, still the same person's, still has that tag and those
// bytes, and has no blob yet. Nothing is awaited between the read-back's answer and that INSERT,
// and the upload and the read-back are each given up at their time limits (PHOTO_TIMEOUTS, 20 s
// and 10 s), so a moved blob is named by its row within about half a minute of its upload. The
// sweep deletes only blobs an hour old that no row names, so it never takes one being moved. A
// blob that ends up pointed to by nothing is deleted at once if it can be, and else by the sweep.
//
// The work is in the database itself (which meals have a thumb and no blob row), so the move goes
// on after a restart where it stopped.

import { photoTag } from "./db.js";
import { MOST_BYTES, PhotoStoreError, describe, newPhotoName } from "./photos.js";

export const HOUR_MS = 60 * 60_000;
// A meal whose photo is only in the database: it has a thumb with bytes and no blob row.
// length() reads only a row's header, never the photo.
const ONLY_IN_DATABASE = "length(m.thumb) > 0 AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)";

// Points meal `meal_id` at blob `name` of `bytes`. One statement, so one transaction: the meal is
// pointed at the blob only if it is still there, still the same person's (`user_id`), still has
// the photo whose tag (`v`) was checked, and has no blob yet. Bound by an object of names, never
// by position (PHOTO_TOTALS in server/db.js says why).
export const POINT_AT = `INSERT INTO photo_blobs (meal_id, user_id, name, bytes)
     SELECT m.id, m.user_id, :name, :bytes FROM meals m JOIN photo_tags t ON t.meal_id = m.id
      WHERE m.id = :meal_id AND m.user_id = :user_id AND t.v = :v AND length(m.thumb) = :bytes
        AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)`;

/**
 * One photo, as the moves and the clearing tell photos apart: its meal's id, its tag and its size.
 * Ids are given out again and photos are replaced, so an id alone may name another photo later.
 */
export const photoKey = ({ id, v, bytes }) => `${id}:${v ?? "no tag"}:${bytes}`;

/**
 * The next `n` rows of `listAfter(after, limit)` (rows in order of meal id, each { id, v, bytes })
 * after meal `after`, going round to the start when the end comes first, leaving out the photos in
 * `skip` (keys, photoKey). Each run starts after the meal the last run tried last, so a photo that
 * fails every time is tried once in a round and never holds up the ones after it.
 */
export function nextInTurn(listAfter, after, n, skip) {
  const want = n + skip.size; // at most skip.size of the rows are skipped ones
  let rows = listAfter(after, want);
  if (rows.length < want && after > 0) rows = rows.concat(listAfter(0, want - rows.length).filter((r) => r.id <= after));
  return rows.filter((r) => !skip.has(photoKey(r))).slice(0, n);
}

/**
 * `run()` the first time `firstMs` after start, then every `everyMs`, or every `idleMs` after a
 * run that resolved `idle`. The timers do not keep the process alive; `run` never throws.
 */
export function scheduleRuns(run, { firstMs, everyMs, idleMs }) {
  const tick = async () => {
    const { idle } = await run();
    setTimeout(tick, idle ? idleMs : everyMs).unref();
  };
  setTimeout(tick, firstMs).unref();
}

/**
 * The move. `run()` moves up to `movesPerRun` photos, one at a time, and resolves { moved,
 * cannot, changed, left, failed, idle }. A failure of the store stops the run (the rest wait for
 * the next, which starts after the photo that failed), and is logged once per streak, naming the
 * meal. A photo that cannot be moved (no tag, a tag that is not its photo's, or too big for the
 * store) is said once and left in the database until the next start. `schedule()` runs it
 * `firstMs` after start, then every `everyMs` while there is work, and every `idleMs` once none is
 * left, in case a photo is added to the database later (by a server without the store, during a
 * deploy, or by the clearing when a meal's blob is missing). Never throws.
 */
export function makePhotoMover({
  db, store, log = console.log, warn = console.error,
  movesPerRun = 20, everyMs = 60_000, idleMs = HOUR_MS, firstMs = 2 * 60_000,
}) {
  const waiting = db.prepare(
    `SELECT m.id, t.v, length(m.thumb) AS bytes FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id
      WHERE m.id > ? AND ${ONLY_IN_DATABASE} ORDER BY m.id LIMIT ?`,
  );
  const countLeft = db.prepare(`SELECT COUNT(*) AS n FROM meals m WHERE ${ONLY_IN_DATABASE}`);
  const countThere = db.prepare("SELECT COUNT(*) AS n FROM photo_blobs");
  const photoOf = db.prepare(
    `SELECT m.user_id, m.thumb, t.v FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id WHERE m.id = ? AND ${ONLY_IN_DATABASE}`,
  );
  const pointAt = db.prepare(POINT_AT);
  const cannot = new Set(); // the photos (photoKey) that cannot be moved, until the next start
  let after = 0; // the meal tried last
  let failing = false; // said once per streak of failures, and again when it works
  let said = null; // "finished" or "stopped", once said, so each is said once

  /** Deletes a blob no meal points to. A failure is left to the sweep, which deletes it after an hour. */
  const forget = (name) => store.remove(name).catch(() => {});

  /** Moves one meal's photo: "moved", "cannot", or "changed" (gone or changed since it was listed). Throws when the store fails. */
  async function moveOne({ id }) {
    const row = photoOf.get(id);
    if (!row) return "changed";
    const bytes = Buffer.from(row.thumb);
    const why = !row.v
      ? "it has no tag yet, which it is given at the next start"
      : photoTag(bytes) !== row.v
        ? "its stored tag is not its photo's"
        : bytes.length > MOST_BYTES
          ? `it is ${bytes.length} bytes, more than a photo in Blob Storage is read back`
          : null;
    if (why) {
      cannot.add(photoKey({ id, v: row.v, bytes: bytes.length }));
      warn(`Photo move: meal ${id}'s photo cannot be moved, because ${why}. It stays in the database.`);
      return "cannot";
    }
    const name = newPhotoName();
    await store.put(name, bytes);
    let back;
    try {
      back = await store.get(name);
    } catch (err) {
      await forget(name);
      throw err;
    }
    if (!back || photoTag(back) !== row.v) {
      await forget(name);
      throw new PhotoStoreError(`Blob Storage gave back ${back ? "other bytes than" : "nothing for"} a photo just uploaded, so no meal was pointed to it.`);
    }
    if (pointAt.run({ name, bytes: bytes.length, meal_id: id, user_id: row.user_id, v: row.v }).changes === 1) return "moved";
    await forget(name);
    return "changed";
  }

  async function runOnce() {
    let moved = 0;
    let changed = 0;
    let refused = 0;
    let tried = 0;
    let failure = null; // { err, id }
    let left = null;
    try {
      for (const photo of nextInTurn((from, limit) => waiting.all(from, limit), after, movesPerRun, cannot)) {
        tried += 1;
        after = photo.id;
        let outcome;
        try {
          outcome = await moveOne(photo);
        } catch (err) {
          failure = { err, id: photo.id };
          break;
        }
        if (outcome === "moved") moved += 1;
        else if (outcome === "changed") changed += 1;
        else refused += 1;
      }
      left = countLeft.get().n;
    } catch (err) {
      failure ??= { err, id: null }; // the database itself
    }
    if (failure) {
      const which = failure.id === null ? "" : ` on meal ${failure.id}'s photo`;
      if (!failing) {
        warn(`PHOTO MOVE FAILED${which}: ${describe(failure.err)} ${left ?? "Some"} photos are still only in the database; tried again in a minute, from the next one.`);
      }
      failing = true;
    } else if (failing) {
      log("Photo moves work again.");
      failing = false;
    }
    if (moved || changed || refused) {
      log(`Photo move: ${moved} moved, ${refused} cannot be moved, ${changed} changed or deleted meanwhile, ${left ?? "?"} left.`);
    }
    // Idle: nothing left, or nothing left that can be moved.
    const now = failure ? null : left === 0 ? "finished" : tried === 0 ? "stopped" : null;
    // The count is of rows, not of blobs read back, so it proves nothing about any blob being
    // there (a backup put back can name a blob deleted since); photo-clear.js reads each one.
    if (now && now !== said) {
      try {
        const there = countThere.get().n;
        log(
          now === "finished"
            ? `Photo move: finished, 0 left; ${there} meals' photos are in Blob Storage.`
            : `Photo move: stopped, ${left} left that cannot be moved (said above), which stay in the database; ${there} meals' photos are in Blob Storage.`,
        );
      } catch (err) {
        warn(`PHOTO MOVE FAILED: ${describe(err)}`);
      }
    }
    said = now;
    return { moved, cannot: refused, changed, left, failed: Boolean(failure), idle: Boolean(now) };
  }

  let running = null;
  /** One run (one at a time). */
  function run() {
    running ??= runOnce().finally(() => (running = null));
    return running;
  }

  return { run, schedule: () => scheduleRuns(run, { firstMs, everyMs, idleMs }) };
}
