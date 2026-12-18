// Slice 3 of issue #138: takes out of the database the copy (meals.thumb) of each meal photo that
// is also in Blob Storage, when PHOTOS_CONTAINER_URL is set. It is the one step of #138 that
// removes a copy of a photo, so it is built never to remove the last good one:
//
// - Each photo is proved at the moment it is cleared, never by the move's "finished" line, which
//   counts rows, not blobs (a backup put back can name a blob deleted since). Its blob is read
//   from the store and must be the same length and the same SHA-256 (all 256 bits) as the
//   database copy, and carry the stored tag; the database copy must carry it too.
// - Then one synchronous transaction checks again, with the bytes read again, that the meal is the
//   same person's, its photo and tag are unchanged and its row still names that blob, and clears
//   the thumb. Writing thumb fires the triggers photo_tags_follow and photo_blobs_follow, which
//   take off the tag and the blob's row, and photo_blobs_gone may queue the name for deletion: the
//   same transaction puts the row and the tag back and takes the name off the queue, and checks
//   all three before its COMMIT. Nothing else runs in between (the transaction is one synchronous
//   call, and another process sees only the commit), so the drain never sees the name queued.
//   What it leaves is exactly what a photo saved with the store has had since slice 1 (a row, a
//   tag, no thumb), which every version since slice 1 serves from the store; no trigger or table
//   changes, so code rolled back to runs the same triggers it always did.
// - A blob that is missing or is not the photo is never cleared over. Its row is dropped (which
//   queues the blob for deletion) so that the move copies the photo again from its good database
//   copy; that happens once per photo per start, and a second miss leaves the photo in the
//   database until the next start. A database copy that does not carry its own tag is left alone.
//
// Bounded runs on a timer, like the move; a failure of the store stops the run, and the next starts
// after the photo it failed on. Resumable: the work is in the database (a meal with both a thumb and
// a blob row). No VACUUM afterwards: secure_delete has already overwritten each cleared copy in its
// commit, the freed pages are used again for new data, and a VACUUM, which writes every page of the
// file, would run minutes after a start, when a deploy's second server may share the file on
// Azure's file share, whose locks are not known to hold ("Clearing the database copies" in
// docs/meals-photos-export.md).

import crypto from "node:crypto";
import { photoTag } from "./db.js";
import { HOUR_MS, nextInTurn, photoKey, scheduleRuns } from "./photo-move.js";
import { describe } from "./photos.js";

// A meal whose photo is in both places: a thumb with bytes and a blob row. length() reads only a
// row's header, never the photo.
const IN_BOTH = "length(m.thumb) > 0 AND EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)";

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest();

/**
 * The clearing. `run()` clears up to `clearsPerRun` photos' database copies, one at a time, and
 * resolves { cleared, recopied, cannot, changed, left, failed, idle }. `left` counts every photo
 * still in the database (every meals.thumb with bytes), those it cannot clear included, so
 * "finished" means none is. Never throws.
 */
export function makePhotoClearer({
  db, store, log = console.log, warn = console.error,
  clearsPerRun = 20, everyMs = 60_000, idleMs = HOUR_MS, firstMs = 3 * 60_000,
}) {
  const waiting = db.prepare(
    `SELECT m.id, t.v, length(m.thumb) AS bytes FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id
      WHERE m.id > ? AND ${IN_BOTH} ORDER BY m.id LIMIT ?`,
  );
  // Every photo still in the database: in both places, or only there (for the move to copy, or one
  // it cannot). "finished" waits for all of them.
  const countLeft = db.prepare("SELECT COUNT(*) AS n FROM meals WHERE length(thumb) > 0");
  const countInBoth = db.prepare(`SELECT COUNT(*) AS n FROM meals m WHERE ${IN_BOTH}`);
  const photoOf = db.prepare(
    `SELECT m.user_id, m.thumb, t.v, b.name, b.user_id AS blob_user, b.bytes AS blob_bytes
       FROM meals m JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id
      WHERE m.id = ? AND length(m.thumb) > 0`,
  );
  const queued = db.prepare("SELECT 1 FROM photo_deletes WHERE name = ?");
  const clearThumb = db.prepare("UPDATE meals SET thumb = NULL WHERE id = ?");
  const keepRow = db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, ?, ?, ?)");
  const keepTag = db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)");
  const unqueue = db.prepare("DELETE FROM photo_deletes WHERE name = ?");
  const nowAt = db.prepare(
    `SELECT m.thumb, t.v, b.name, b.user_id AS blob_user, b.bytes AS blob_bytes
       FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id WHERE m.id = ?`,
  );
  const dropRow = db.prepare("DELETE FROM photo_blobs WHERE meal_id = ? AND name = ?");
  const onlyInDatabase = db.prepare(
    "SELECT 1 FROM meals m WHERE m.id = ? AND length(m.thumb) > 0 AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)",
  );

  const cannot = new Set(); // photos (photoKey) left in the database until the next start
  const recopied = new Set(); // photos whose row was dropped once this start, for the move to copy again
  const awaitingMove = new Set(); // their meals, until the move has copied them (or they changed)
  let after = 0; // the meal tried last
  let failing = false; // said once per streak of failures, and again when it works
  let said = null; // "finished" or "stopped", once said
  let clearedSinceStart = 0;

  /** `fn` in one transaction, BEGIN IMMEDIATE to COMMIT in one synchronous call; rolled back if it throws. */
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // SQLite has already rolled back after some errors (a full disk is one); the first error is the one to tell.
      }
      throw err;
    }
  }

  /** Whether the meal still has, unchanged, what was read: the person, the photo (by its SHA-256), its tag and its blob's row. */
  function unchanged(id, row, hash) {
    const now = photoOf.get(id);
    return Boolean(
      now && now.user_id === row.user_id && now.v === row.v && now.name === row.name && now.blob_user === row.blob_user &&
        now.blob_bytes === row.blob_bytes && sha256(now.thumb).equals(hash),
    );
  }

  /** One meal: "cleared", "recopied", "cannot" or "changed". Throws when the store fails. */
  async function clearOne({ id }) {
    const row = photoOf.get(id);
    if (!row) return "changed";
    const mine = Buffer.from(row.thumb);
    const key = photoKey({ id, v: row.v, bytes: mine.length });
    const leave = (why) => {
      cannot.add(key);
      warn(`Photo copies cleared: meal ${id}'s photo keeps its database copy, because ${why}. It is tried again at the next start.`);
      return "cannot";
    };
    // Without a database copy that is the photo its tag names, nothing says which copy is right.
    if (!row.v || photoTag(mine) !== row.v) return leave("its database copy is not the photo its tag names");
    const hash = sha256(mine);
    const back = await store.get(row.name); // null when there is no such blob; throws when the store fails
    const same = Boolean(back) && back.length === mine.length && sha256(back).equals(hash) && photoTag(back) === row.v &&
      row.blob_bytes === mine.length && row.blob_user === row.user_id;
    if (!same) {
      const what = !back ? "is missing" : "is not the photo";
      if (recopied.has(key)) return leave(`its blob ${what} again after it was copied there again`);
      // Dropping the row queues the blob for deletion (photo_blobs_gone), and the move copies the
      // photo again from the database copy, which this keeps.
      const dropped = transaction(() => unchanged(id, row, hash) && dropRow.run(id, row.name).changes === 1);
      if (!dropped) return "changed";
      recopied.add(key);
      awaitingMove.add(id);
      warn(`Photo copies cleared: meal ${id}'s photo in Blob Storage (${row.name}) ${what}, so its database copy is kept and the move copies it there again.`);
      return "recopied";
    }
    const cleared = transaction(() => {
      if (!unchanged(id, row, hash)) return false;
      const wasQueued = Boolean(queued.get(row.name));
      clearThumb.run(id); // the triggers take off its tag and row, and may queue the name
      keepRow.run(id, row.user_id, row.name, back.length);
      keepTag.run(id, row.v);
      if (!wasQueued) unqueue.run(row.name);
      // Checked before the COMMIT; anything else rolls the whole change back.
      const now = nowAt.get(id);
      if (now.thumb !== null || now.v !== row.v || now.name !== row.name || now.blob_user !== row.user_id || now.blob_bytes !== back.length) {
        throw new Error(`meal ${id} was not left pointing at its blob with its tag, so nothing was changed`);
      }
      if (!wasQueued && queued.get(row.name)) throw new Error(`meal ${id}'s blob was left waiting to be deleted, so nothing was changed`);
      return true;
    });
    return cleared ? "cleared" : "changed";
  }

  async function runOnce() {
    const counts = { cleared: 0, recopied: 0, cannot: 0, changed: 0 };
    let tried = 0;
    let failure = null; // { err, id }
    let left = null;
    let inBoth = null;
    try {
      for (const photo of nextInTurn((from, limit) => waiting.all(from, limit), after, clearsPerRun, cannot)) {
        tried += 1;
        after = photo.id;
        let outcome;
        try {
          outcome = await clearOne(photo);
        } catch (err) {
          failure = { err, id: photo.id };
          break;
        }
        counts[outcome] += 1;
      }
      // A photo sent back to the move is not done until the move has copied it and it is cleared.
      for (const id of awaitingMove) if (!onlyInDatabase.get(id)) awaitingMove.delete(id);
      left = countLeft.get().n;
      inBoth = countInBoth.get().n;
    } catch (err) {
      failure ??= { err, id: null }; // the database itself
    }
    clearedSinceStart += counts.cleared;
    if (failure) {
      const which = failure.id === null ? "" : ` on meal ${failure.id}'s photo`;
      if (!failing) {
        warn(`PHOTO CLEARING FAILED${which}: ${describe(failure.err)} ${left ?? "Some"} meals' photos are not cleared yet; tried again in a minute, from the next one.`);
      }
      failing = true;
    } else if (failing) {
      log("Photo clearing works again.");
      failing = false;
    }
    if (tried) {
      log(
        `Photo copies cleared: ${counts.cleared} cleared, ${counts.recopied} to be copied again (blob missing or not the photo), ` +
          `${counts.cannot} kept, ${counts.changed} changed or deleted meanwhile, ${left ?? "?"} left.`,
      );
    }
    // Finished: no photo is left in the database at all. Stopped: photos are left that this cannot
    // clear now: those it keeps until the next start (each said above), and those with no copy in
    // Blob Storage, which the move copies or has said it cannot. A photo this sent back to the move
    // is still being worked on, so neither is said until the move has copied it.
    const now = failure ? null : left === 0 ? "finished" : tried === 0 && awaitingMove.size === 0 ? "stopped" : null;
    if (now && now !== said) {
      const why = [
        inBoth && `${inBoth} that ${inBoth === 1 ? "keeps its" : "keep their"} copy there until the next start (said above)`,
        left - inBoth && `${left - inBoth} with no copy in Blob Storage, which the move copies there (its own lines say which it cannot)`,
      ].filter(Boolean);
      log(
        now === "finished"
          ? `Photo copies cleared: finished, ${clearedSinceStart} cleared, 0 left.`
          : `Photo copies cleared: stopped, ${clearedSinceStart} cleared, ${left} ${left === 1 ? "photo" : "photos"} left in the database: ${why.join(", and ")}.`,
      );
    }
    said = now;
    return { ...counts, left, failed: Boolean(failure), idle: Boolean(now) };
  }

  let running = null;
  /** One run (one at a time). */
  function run() {
    running ??= runOnce().finally(() => (running = null));
    return running;
  }

  return { run, schedule: () => scheduleRuns(run, { firstMs, everyMs, idleMs }) };
}
