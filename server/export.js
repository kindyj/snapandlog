import zlib from "node:zlib";
import { PHOTO_TOTALS, photoTag } from "./db.js";
import { PhotoStoreError, describe } from "./photos.js";

// Data export (issue #32 finding 12): everything the app holds about one person, as a JSON
// file of text and a separate ZIP of their photos. Every query is filtered by the signed-in
// person's id, and nothing else is read: no sessions, no password hash, no sign-in provider
// ids, no other person's row.
//
// Both are written in pieces from small batches. A batch is read whole with `.all()` and no
// statement is ever left open across an `await`: an open statement stops the backup's
// VACUUM INTO and blocks writers, and a client that stops reading would hold it for ever.
// The set of meals is fixed first, by id, so a meal edited or moved while the download runs is
// listed once, in whatever state it is read, and never skipped. Writing waits for the client
// (`drain`), gives the event loop back every 128 KB, and a client that takes nothing for
// `stallMs` is cut off.
//
// A photo is in the database (meals.thumb) or in Blob Storage (photo_blobs, issue #138), and
// counts the same either way; one with both is read from the database. A batch's photos in Blob
// Storage are fetched after its rows are read, PHOTO_FETCHES at a time.

const FORMAT_VERSION = 1;
const PIECE_CHARS = 64 * 1024; // text is sent in pieces about this big
const BATCH_BYTES = 256 * 1024; // photos are read and sent in batches of about this size
const SLICE_BYTES = 64 * 1024; // one write, and one wait for the client, is at most this big
const YIELD_BYTES = 128 * 1024; // after this much sent, give the event loop back
const BATCH_ROWS = 200; // meals (and photos) per batch
const PAGE_ROWS = 500; // rows per page of the smaller sections
// A plain ZIP names at most 65,535 files and is at most 4 GB. An account's limits sit far
// under both (30,000 meals, 250 MB); a database from before the limits might not.
const ZIP_MAX_FILES = 65_000;
const ZIP_MAX_BYTES = 4_000_000_000;
const PHOTO_FETCHES = 8; // photos fetched from Blob Storage at once, for one ZIP

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const marks = (n) => Array(n).fill("?").join(",");

// node:sqlite throws when it reads an integer outside +/-2^53 as a number, which would fail a
// person's export for good over one row (only possible by writing the database directly). So
// every query here reads integers as BigInt, and a value is written as a number when that is
// exact and as a string of its digits when it is not.
const readsBig = (stmt) => (stmt.setReadBigInts(true), stmt);
const plain = (v) => (typeof v === "bigint" ? (v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()) : v);
const plainRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, plain(v)]));
/** JSON stored as text, parsed; the text itself when it does not parse, so nothing is lost or fails the export. */
const jsonOrText = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** A photo's name in the ZIP, and in the JSON beside the meal it belongs to. */
export const photoName = (day, id) => `${String(day).replace(/[^0-9-]/g, "_")}-meal-${id}.jpg`;

/** Writes to a response in pieces, waits when the client is slow, and cuts off one that stalls. Exported for its tests. */
export class Sink {
  constructor(res, stallMs, onStall) {
    this.res = res;
    this.stallMs = stallMs;
    this.onStall = onStall;
    // A client can leave before the export starts listening for it: its "close" has then been
    // and gone, and would never come again. So a response already destroyed is gone now.
    this.gone = Boolean(res.destroyed || res.writableEnded || res.socket?.destroyed);
    this.sent = 0;
    res.once("close", () => {
      this.gone = true;
      this.wake?.();
    });
  }

  /** Sends a piece. Resolves false once the client has gone: the caller must stop. */
  async write(chunk) {
    if (this.gone || this.res.destroyed) {
      this.gone = true;
      return false;
    }
    // Written in slices, each waited for, so the stall limit means "no slice of SLICE_BYTES went
    // out in stallMs" (a client must read about 1 KB a second), not "no whole 256 KB batch did".
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    for (let at = 0; at < bytes.length; at += SLICE_BYTES) {
      if (!(await this.writeSlice(bytes.subarray(at, at + SLICE_BYTES)))) return false;
    }
    // Give the event loop back to other requests every so often. This is needed even after a
    // drain: when the socket takes data at once, "drain" is announced on the next tick, which
    // never lets other connections be served (one large export held /api/config for 1.4 s).
    if (this.sent >= YIELD_BYTES && !this.gone) {
      await new Promise((resolve) => setImmediate(resolve));
      this.sent = 0;
    }
    return !this.gone;
  }

  /** Writes one slice and waits until the client has taken it. Resolves false once the client has gone. */
  async writeSlice(chunk) {
    if (this.gone || this.res.destroyed) {
      this.gone = true;
      return false;
    }
    const ok = this.res.write(chunk);
    this.sent += chunk.length;
    if (!ok) {
      // The client is slower than we are: wait until what is queued has gone out, but not for
      // ever. A client that takes nothing for stallMs is dropped, and that gives back its place.
      // The timer ends the wait itself: it does not count on a "close" event to do it, because
      // an event that has already happened, or never comes, would leave this wait (and the
      // person's place) held for ever.
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.res.off("drain", done);
          this.wake = null;
          resolve();
        };
        const timer = setTimeout(() => {
          this.onStall?.();
          this.gone = true;
          this.res.destroy();
          done();
        }, this.stallMs);
        this.wake = done;
        this.res.once("drain", done);
      });
    }
    return !this.gone;
  }
}

/** Collects small strings into pieces of about PIECE_CHARS before sending them. */
class Text {
  constructor(sink) {
    this.sink = sink;
    this.parts = [];
    this.length = 0;
  }

  add(s) {
    this.parts.push(s);
    this.length += s.length;
  }

  async flush(force = false) {
    if (!force && this.length < PIECE_CHARS) return !this.sink.gone;
    const piece = this.parts.join("");
    this.parts = [];
    this.length = 0;
    return piece ? this.sink.write(piece) : !this.sink.gone;
  }
}

/**
 * `stallMs`: how long a client may take nothing before it is cut off. `batchRows` and `hook`
 * are for tests: the batch size, and an async function called before each batch of meals or
 * photos is read, with the batch's number, so a test can change things mid-download.
 */
export function createExporter({
  db, now = Date.now, siteUrl = "", zipLimits = {}, stallMs = 60_000, batchRows = BATCH_ROWS, hook = null,
  photosPerDay = Infinity, photoStore = null,
}) {
  const maxFiles = zipLimits.files ?? ZIP_MAX_FILES;
  const maxBytes = zipLimits.bytes ?? ZIP_MAX_BYTES;
  // "data:12" while person 12 has a data export running, "photos:12" for the photos. One of
  // each kind at a time per person, so a person cannot start many heavy reads at once.
  const running = new Set();

  /** Takes the place for this kind of export, or returns null when the person already has one running. */
  function claim(kind, userId) {
    const key = `${kind}:${userId}`;
    if (running.has(key)) return null;
    running.add(key);
    return () => running.delete(key);
  }

  /** Pages of a section, by a key that only grows: `sql` must end in `AND <key> > ? ORDER BY <key> LIMIT ?` and select the key as `_k`. */
  async function* paged(sql, userId, start, shape = (r) => r) {
    let after = start;
    for (;;) {
      const page = readsBig(db.prepare(sql)).all(userId, after, PAGE_ROWS);
      if (page.length === 0) return;
      after = page[page.length - 1]._k; // as read, so the next page's comparison is exact
      yield page.map(({ _k, ...row }) => shape(plainRow(row)));
      if (page.length < PAGE_ROWS) return;
    }
  }

  /**
   * The person's meals as [{ id, n }] (n is the photo's size in bytes, wherever it is kept, or
   * null), in day-then-id order, read in pages of 2,000 with the event loop given back between
   * them, so listing 30,000 meals never holds up another request for more than a few milliseconds.
   */
  async function mealList(userId) {
    const out = [];
    let day = "";
    let id = 0;
    for (;;) {
      const page = readsBig(
        db.prepare(
          `SELECT m.id, m.day, CASE WHEN length(m.thumb) > 0 THEN length(m.thumb) ELSE b.bytes END AS n
             FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id
            WHERE m.user_id = ? AND (m.day, m.id) > (?, ?) ORDER BY m.day, m.id LIMIT 2000`,
        ),
      ).all(userId, day, id);
      // The id stays as read (it is bound again below); a size is a count of bytes, always safe.
      for (const m of page) out.push({ id: m.id, n: m.n == null ? m.n : Number(m.n) });
      if (page.length < 2000) return out;
      ({ day, id } = page[page.length - 1]);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Meals with their foods. The person's meal ids are read once, in day-then-id order, and
   * the meals are then fetched by id in batches (two queries a batch, not one per meal). A meal
   * deleted since is simply absent; one moved to another day keeps its place in the list and
   * shows its new day.
   */
  async function* mealBatches(userId) {
    const ids = (await mealList(userId)).map((m) => m.id);
    for (let at = 0, n = 0; at < ids.length; at += batchRows, n++) {
      const chunk = ids.slice(at, at + batchRows);
      await hook?.(n);
      const found = new Map(
        readsBig(
          db.prepare(
            `SELECT m.id, m.day, m.title, m.note, m.source, m.slot, m.created_at,
                    (length(m.thumb) > 0 OR b.meal_id IS NOT NULL) AS has_photo
               FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id
              WHERE m.user_id = ? AND m.id IN (${marks(chunk.length)})`,
          ),
        )
          .all(userId, ...chunk)
          .map((m) => [m.id, m]),
      );
      const foods = new Map();
      if (found.size) {
        const own = [...found.keys()];
        const items = readsBig(
          db.prepare(
            `SELECT meal_id, name, portion, grams, calories, protein_g, carbs_g, fat_g
               FROM meal_items WHERE meal_id IN (${marks(own.length)}) ORDER BY meal_id, position`,
          ),
        ).all(...own);
        for (const { meal_id, ...food } of items) (foods.get(meal_id) ?? foods.set(meal_id, []).get(meal_id)).push(plainRow(food));
      }
      yield chunk.filter((id) => found.has(id)).map((id) => {
        const m = found.get(id);
        return {
          id: plain(id), day: m.day, title: m.title, note: m.note, source: m.source, slot: m.slot, created_at: m.created_at,
          photo: m.has_photo ? photoName(m.day, id) : null,
          foods: foods.get(id) ?? [],
        };
      });
    }
  }

  /** The JSON's sections, each an async iterable of batches of objects. */
  function sections(userId) {
    return [
      ["sign_ins", (async function* () {
        yield readsBig(db.prepare("SELECT provider, email, created_at FROM identities WHERE user_id = ? ORDER BY provider")).all(userId).map(plainRow);
      })()],
      // Each consent to the collection of health data (issue #260), oldest first: the version of the
      // wording (HEALTH_CONSENT in app.js) and when, from the server's clock.
      ["health_consents", paged(
        "SELECT id AS _k, version, agreed_at FROM health_consents WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
      )],
      ["weigh_ins", paged("SELECT day AS _k, day, weight_lb FROM weights WHERE user_id = ? AND day > ? ORDER BY day LIMIT ?", userId, "")],
      // The person's special dates on the Weight screen (issue #109): the name as stored, the day as
      // typed, and whether it repeats every year. The id is the app's own.
      ["special_dates", paged(
        "SELECT id AS _k, name, day, yearly FROM special_dates WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
        (r) => ({ name: r.name, day: r.day, every_year: Boolean(r.yearly) }),
      )],
      ["products", paged(
        `SELECT id AS _k, barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text,
                unit, source, origin, created_at, unshared_at FROM products WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?`,
        userId, 0,
      )],
      // The labels of other people this person has reported. Only the barcode names one: the rest is the other person's.
      ["label_reports", paged(
        `SELECT r.id AS _k, p.barcode, r.created_at FROM label_reports r JOIN products p ON p.id = r.product_id
          WHERE r.user_id = ? AND r.id > ? ORDER BY r.id LIMIT ?`,
        userId, 0,
      )],
      // The AI's guesses at serving sizes (issue #213); a row with no serving_g is a question it could not answer.
      ["serving_guesses", paged(
        "SELECT id AS _k, barcode, serving_g, serving_text, created_at FROM serving_guesses WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
      )],
      ["ai_calls", paged(
        "SELECT id AS _k, utc_day, model, input_tokens, output_tokens, extra, free FROM ai_calls WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
        (r) => ({
          day: r.utc_day, model: r.model, input_tokens: r.input_tokens, output_tokens: r.output_tokens, extra_call: Boolean(r.extra),
          // One of the free AI uses a month of an account without a seat (issue #65).
          free_use: Boolean(r.free),
        }),
      )],
      // The account's seat in the free AI program (issue #65), only when it has held one, so the
      // export of an account that never held one shows nothing of the seats.
      ...(db.prepare("SELECT 1 FROM seats WHERE user_id = ?").get(userId)
        ? [["ai_seat", (async function* () {
            yield db
              .prepare("SELECT since AS given_at, how AS given_by, told AS message_closed, warned_at, lost_at, lost_how FROM seats WHERE user_id = ?")
              .all(userId)
              .map((r) => ({ ...plainRow(r), message_closed: Boolean(r.message_closed) }));
          })()]]
        : []),
      ["comparisons", paged(
        "SELECT id AS _k, id, created_at, has_photo, note, weight_g, meal_id, picked_model FROM comparisons WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
        (r) => ({ ...r, has_photo: Boolean(r.has_photo) }),
      )],
      ["comparison_results", paged(
        `SELECT r.rowid AS _k, r.comparison_id, r.model, r.answered_by, r.ms, r.input_tokens, r.output_tokens, r.estimate, r.error
           FROM comparison_results r JOIN comparisons c ON c.id = r.comparison_id
          WHERE c.user_id = ? AND r.rowid > ? ORDER BY r.rowid LIMIT ?`,
        userId, 0,
      )],
      ["feedback", paged("SELECT id AS _k, created_at, message FROM feedback WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?", userId, 0)],
      // The saved food lookups of "Use up what's left" (issue #251): the text as last typed and the
      // AI's answer. The key (made from the text) and the list's order are the app's own.
      ["food_lookups", paged(
        "SELECT id AS _k, text, answer, used_at, logged FROM food_lookups WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?",
        userId, 0,
        (r) => ({ text: r.text, answer: jsonOrText(r.answer), last_used: r.used_at, logged: Boolean(r.logged) }),
      )],
      ["meals", mealBatches(userId)],
    ];
  }

  function account(userId) {
    // A named list, not SELECT *: a column added to users later is not exported until someone
    // has decided it belongs to the person. pass_hash never is; the person is told only
    // whether they have a password.
    const u = readsBig(
      db.prepare(
        `SELECT id, name, role, created_at, calorie_goal, sex, birth_year, height_in, activity, pace_pct,
                goal_weight_lb, protein_goal_g, goal_day, plan_start_day, waist_in, waist_weight_lb, shirt_size, shirt_weight_lb, signup_tag,
                email, email_verified_at, open_signup, last_saved_at, (pass_hash != '') AS has_password
           FROM users WHERE id = ?`,
      ),
    ).get(userId);
    return u ? { ...plainRow(u), has_password: Boolean(u.has_password), open_signup: Boolean(u.open_signup) } : null;
  }

  function start(res, type, filename) {
    res.set({
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    });
  }

  /** Undoes `start`, so an error answered before the first byte is an ordinary JSON error. */
  function unstart(res) {
    res.removeHeader("Content-Type");
    res.removeHeader("Content-Disposition");
  }

  /** Ends a response that broke part-way: the download then fails, rather than looking finished. */
  function abandon(res, err, what) {
    console.error(`${what} export failed: ${err.stack ?? err}`);
    res.destroy();
  }

  const stalled = (what, userId) => () => console.error(`${what} export for user ${userId} dropped: the client took nothing for ${stallMs} ms.`);

  /**
   * Sends the JSON file. Resolves "busy" (nothing sent) when the person already has one
   * running. A HEAD request answers what a GET would, takes no place and reads nothing.
   */
  async function sendData(req, res, user) {
    if (req.method === "HEAD") {
      if (running.has(`data:${user.id}`)) return "busy";
      start(res, "application/json; charset=utf-8", `snapandlog-export-${utcDay(now())}.json`);
      return void res.end();
    }
    const release = claim("data", user.id);
    if (!release) return "busy";
    try {
      const head = {
        format: "snapandlog-export",
        format_version: FORMAT_VERSION,
        exported_at: new Date(now()).toISOString(),
        site: siteUrl || "snapandlog.com",
        photos: "Photos are a separate download. Each meal's photo field is its file name in that ZIP.",
        account: account(user.id),
      };
      start(res, "application/json; charset=utf-8", `snapandlog-export-${utcDay(now())}.json`);
      const text = new Text(new Sink(res, stallMs, stalled("Data", user.id)));
      try {
        text.add(`{${Object.entries(head).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")}`);
        for (const [key, source] of sections(user.id)) {
          text.add(`,${JSON.stringify(key)}:[`);
          let first = true;
          for await (const batch of source) {
            for (const row of batch) {
              text.add((first ? "" : ",") + JSON.stringify(row));
              first = false;
            }
            if (!(await text.flush())) return;
          }
          text.add("]");
        }
        text.add("}\n");
        if (await text.flush(true)) res.end();
      } catch (err) {
        if (!res.headersSent) {
          unstart(res);
          throw err;
        }
        abandon(res, err, "Data");
      }
    } finally {
      release();
    }
  }

  // ---------- the photos: a ZIP with nothing compressed, written by hand ----------
  //
  // JPEGs do not shrink, so every file is stored as it is (method 0). Each file is a local
  // header, then its bytes; a central directory at the end lists them all. The CRC-32 is
  // known before the header goes out because the photo is already read. Times are UTC: the
  // MS-DOS fields hold the meal's creation time in UTC, and an extended timestamp field
  // (0x5455) holds the same moment as a Unix time, which tools prefer.

  const FALLBACK_TIME = { time: 0, date: 0x21, unix: 315532800 }; // 1980-01-01 00:00 UTC
  function zipTimes(createdAt) {
    const ms = Date.parse(`${String(createdAt ?? "").replace(" ", "T")}Z`);
    const d = new Date(ms);
    if (!Number.isFinite(ms) || d.getUTCFullYear() < 1980 || d.getUTCFullYear() > 2107) return FALLBACK_TIME;
    return {
      time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
      date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
      unix: Math.floor(ms / 1000),
    };
  }

  const EXTRA = 9; // 0x5455, size 5, flags 1 (modified time present), the Unix time
  function writeExtra(b, at, unix) {
    b.writeUInt16LE(0x5455, at);
    b.writeUInt16LE(5, at + 2);
    b.writeUInt8(1, at + 4);
    b.writeUInt32LE(unix, at + 5);
  }

  function localHeader(name, crc, size, t) {
    const b = Buffer.alloc(30 + name.length + EXTRA);
    b.writeUInt32LE(0x04034b50, 0);
    b.writeUInt16LE(20, 4); // version needed
    b.writeUInt16LE(0, 6); // flags
    b.writeUInt16LE(0, 8); // method: stored
    b.writeUInt16LE(t.time, 10);
    b.writeUInt16LE(t.date, 12);
    b.writeUInt32LE(crc, 14);
    b.writeUInt32LE(size, 18); // compressed size
    b.writeUInt32LE(size, 22); // uncompressed size
    b.writeUInt16LE(name.length, 26);
    b.writeUInt16LE(EXTRA, 28);
    b.write(name, 30, "latin1");
    writeExtra(b, 30 + name.length, t.unix);
    return b;
  }

  function centralEntry(name, crc, size, t, offset) {
    const b = Buffer.alloc(46 + name.length + EXTRA);
    b.writeUInt32LE(0x02014b50, 0);
    b.writeUInt16LE(20, 4); // made by
    b.writeUInt16LE(20, 6); // version needed
    b.writeUInt16LE(t.time, 12);
    b.writeUInt16LE(t.date, 14);
    b.writeUInt32LE(crc, 16);
    b.writeUInt32LE(size, 20);
    b.writeUInt32LE(size, 24);
    b.writeUInt16LE(name.length, 28);
    b.writeUInt16LE(EXTRA, 30);
    // comment, disk number, internal and external attributes: all zero
    b.writeUInt32LE(offset, 42);
    b.write(name, 46, "latin1");
    writeExtra(b, 46 + name.length, t.unix);
    return b;
  }

  function endRecord(entries, directorySize, directoryOffset) {
    const b = Buffer.alloc(22);
    b.writeUInt32LE(0x06054b50, 0);
    b.writeUInt16LE(entries, 8); // entries on this disk
    b.writeUInt16LE(entries, 10); // entries in all
    b.writeUInt32LE(directorySize, 12);
    b.writeUInt32LE(directoryOffset, 16);
    return b;
  }

  // What counts as a photo, for the ZIP and for the JSON's `photo` field alike: a thumb with
  // at least one byte, or a photo in Blob Storage. `length(thumb) > 0` is also what the
  // meals_user_photo index answers (3 ms at 30,000 meals; `thumb IS NOT NULL` read every row,
  // 110 ms). PHOTO_TOTALS counts a meal with both once.
  const photoTotals = (userId) => plainRow(readsBig(db.prepare(PHOTO_TOTALS)).get({ user_id: userId }));

  /**
   * The bytes of a batch's photos that are only in Blob Storage, as a Map of meal id to bytes,
   * PHOTO_FETCHES at a time. A photo not there, or not the one the meal was saved with, is left
   * out and logged, as one deleted during the download is. A store that fails throws.
   */
  async function fetchBlobs(rows) {
    const wanted = rows.filter((row) => !row.thumb?.byteLength && row.name);
    const got = new Map();
    if (wanted.length && !photoStore) throw new PhotoStoreError("A meal's photo is in Blob Storage, and PHOTOS_CONTAINER_URL is not set.");
    for (let at = 0; at < wanted.length; at += PHOTO_FETCHES) {
      await Promise.all(wanted.slice(at, at + PHOTO_FETCHES).map(async (row) => {
        const bytes = await photoStore.get(row.name);
        // Read after the fetch, with nothing awaited between: is the meal still pointing at it?
        const still = () => db.prepare("SELECT 1 FROM photo_blobs WHERE meal_id = ? AND name = ?").get(row.id, row.name);
        if (!bytes) {
          if (still()) console.error(`PHOTO MISSING: meal ${row.id}'s photo ${row.name} is not in Blob Storage; left out of a download.`);
          return;
        }
        if (row.v && photoTag(bytes) !== row.v) {
          console.error(`PHOTO MISMATCH: meal ${row.id}'s photo ${row.name} in Blob Storage is not the photo the meal was saved with; left out of a download.`);
          return;
        }
        got.set(row.id, bytes);
      }));
    }
    return got;
  }
  const tooBig = ({ n, bytes }) => n > maxFiles || bytes > maxBytes;

  // Photo downloads are capped per account per UTC day (issue #287): the ZIP is the one download
  // that costs real outbound bytes, the JSON is text and is never capped. The count is one row per
  // person per day in export_days, written in one statement so two requests cannot both take the
  // last place. Every GET that starts sending a ZIP of at least one photo counts, finished or not,
  // because the bytes go out either way. A HEAD only reads it.
  const dayStart = () => Date.parse(`${utcDay(now())}T00:00:00Z`);
  /** Seconds until the next UTC midnight, when the count starts again. */
  const secondsToReset = () => Math.max(1, Math.ceil((dayStart() + 86_400_000 - now()) / 1000));
  const usedToday = (userId) =>
    db.prepare("SELECT n FROM export_days WHERE user_id = ? AND utc_day = ?").get(userId, utcDay(now()))?.n ?? 0;
  // A write the disk refuses (SQLITE_FULL 13, or an I/O error 10 and its extended codes): the
  // count is let through uncounted rather than keeping a person from their own data, which is why
  // the write is on the "let through on purpose" list in docs/limits-and-storage.md.
  const diskRefused = (err) => err?.code === "ERR_SQLITE_ERROR" && [13, 10].includes(err.errcode & 0xff);
  /**
   * Takes one of today's places and returns the day it was taken on, or null when none is left.
   * Older days' rows are swept. When the disk will not take the write the download goes ahead
   * uncounted (logged), and the day is returned as "" (nothing to give back).
   */
  function takeDownload(userId) {
    const day = utcDay(now());
    try {
      db.prepare("DELETE FROM export_days WHERE user_id = ? AND utc_day < ?").run(userId, day);
      const row = db.prepare(
        `INSERT INTO export_days (user_id, utc_day, n) VALUES (?, ?, 1)
         ON CONFLICT (user_id, utc_day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
      ).get(userId, day, photosPerDay);
      return row === undefined ? null : day;
    } catch (err) {
      if (!diskRefused(err)) throw err;
      console.error(`DATABASE FULL: the photo download count could not be written (${err.message}); sent uncounted (issue #287).`);
      return "";
    }
  }
  /**
   * Gives back a place taken on `day` by a download that failed before sending a byte. It never
   * throws: it runs while that failure is being answered, which must stay the answer, so what
   * the database refused here is logged.
   */
  function giveBackDownload(userId, day) {
    if (!day) return;
    let back = false;
    try {
      db.prepare("UPDATE export_days SET n = n - 1 WHERE user_id = ? AND utc_day = ? AND n > 0").run(userId, day);
      back = true;
      db.prepare("DELETE FROM export_days WHERE user_id = ? AND utc_day = ? AND n <= 0").run(userId, day);
    } catch (err) {
      const what = back ? "PHOTO DOWNLOAD ROW LEFT" : "PHOTO DOWNLOAD PLACE KEPT";
      const then = back ? "the place was given back, but its empty row was not removed" : "a download that sent nothing still counts against today's limit";
      console.error(`${what}: user ${userId}, ${day}: ${then} (${err.message}).`);
    }
  }

  /**
   * Sends the ZIP of the person's photos. Resolves "busy" when one is already running, "toobig"
   * (nothing sent) when the photos would not fit a plain ZIP, { capped: seconds } (nothing
   * sent) when the person has had today's downloads, seconds being the wait, and "unreachable"
   * (nothing sent) when Blob Storage failed before the first byte. A failure before the first byte
   * gives the place back, or logs that it could not. A failure after it cuts the download off, so
   * it fails rather than looking finished, and the place stays used.
   * A HEAD request answers what a GET would, takes no place and reads no photo.
   */
  async function sendPhotos(req, res, user) {
    if (req.method === "HEAD") {
      if (running.has(`photos:${user.id}`)) return "busy";
      if (tooBig(photoTotals(user.id))) return "toobig";
      if (usedToday(user.id) >= photosPerDay && photoTotals(user.id).n > 0) return { capped: secondsToReset() };
      start(res, "application/zip", `snapandlog-photos-${utcDay(now())}.zip`);
      return void res.end();
    }
    const release = claim("photos", user.id);
    if (!release) return "busy";
    let taken = ""; // the day a place was taken on, "" for none
    try {
      if (tooBig(photoTotals(user.id))) return "toobig";
      // Fixed now, by id and size, so a photo added or moved during the download is neither
      // listed twice nor makes a batch bigger than planned.
      const photos = (await mealList(user.id)).filter((m) => m.n > 0);
      // A person with no photo is sent an empty ZIP and uses no place. Every other request that
      // gets this far counts, even one whose client leaves at once (whether it had read a byte is
      // down to timing); a failure before the first byte gives the place back, below.
      if (photos.length) {
        taken = takeDownload(user.id);
        if (taken === null) return { capped: secondsToReset() };
      }
      start(res, "application/zip", `snapandlog-photos-${utcDay(now())}.zip`);
      const sink = new Sink(res, stallMs, stalled("Photos", user.id));
      try {
        const directory = [];
        let offset = 0;
        for (let at = 0, number = 0; at < photos.length; number++) {
          // A batch is up to batchRows photos and about BATCH_BYTES, and always at least one.
          let end = at;
          let bytes = 0;
          while (end < photos.length && end - at < batchRows && (end === at || bytes + photos[end].n <= BATCH_BYTES)) {
            bytes += photos[end].n;
            end++;
          }
          const chunk = photos.slice(at, end).map((p) => p.id);
          at = end;
          await hook?.(number);
          const rows = readsBig(
            db.prepare(
              `SELECT m.id, m.day, m.created_at, m.thumb, b.name, t.v
                 FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id
                WHERE m.user_id = ? AND m.id IN (${marks(chunk.length)})`,
            ),
          ).all(user.id, ...chunk);
          const found = new Map(rows.map((m) => [m.id, m]));
          const fetched = await fetchBlobs(rows);
          const out = [];
          for (const id of chunk) {
            const row = found.get(id);
            // Deleted, or its photo taken off, since the list was made; or not in Blob Storage.
            const data = row?.thumb?.byteLength
              ? Buffer.from(row.thumb.buffer, row.thumb.byteOffset, row.thumb.byteLength)
              : fetched.get(id);
            if (!data) continue;
            const name = photoName(row.day, id);
            const t = zipTimes(row.created_at);
            const crc = zlib.crc32(data);
            // The photos can grow since the count; stop rather than write a ZIP that is wrong.
            if (directory.length >= maxFiles || offset + data.length > maxBytes) throw new Error("The photos outgrew a plain ZIP.");
            directory.push(centralEntry(name, crc, data.length, t, offset));
            const header = localHeader(name, crc, data.length, t);
            offset += header.length + data.length;
            out.push(header, data);
          }
          // One write a batch: a pause for the client about every 256 KB, not after every
          // photo (30,000 small photos, one write each, took 208 s on loopback).
          if (out.length && !(await sink.write(Buffer.concat(out)))) return;
        }
        const central = Buffer.concat(directory);
        if (!(await sink.write(central)) || !(await sink.write(endRecord(directory.length, central.length, offset)))) return;
        res.end();
      } catch (err) {
        if (!res.headersSent) {
          unstart(res);
          giveBackDownload(user.id, taken);
          // Blob Storage could not be reached before anything was sent: an answer the person can
          // act on (try again later).
          if (err instanceof PhotoStoreError) {
            console.error(`PHOTO READ FAILED: ${describe(err)} A photo download was refused before its first byte.`);
            return "unreachable";
          }
          throw err;
        }
        abandon(res, err, "Photos");
      }
    } finally {
      release();
    }
  }

  return { sendData, sendPhotos, running };
}
