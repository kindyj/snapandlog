// The meal routes, all after the sign-in check: the day's view (GET /api/days/:day, the Today screen),
// the list for logging a meal again (GET /api/meals/recent), saving, editing and deleting a meal, and a
// meal photo's address (GET /api/meals/:id/thumb); and the typed food lookup of "Use up the N left"
// (POST /api/foods/lookup) with the person's saved recent lookups, which POST /api/meals marks as
// logged. With them go the helpers only they use: the request schemas, where a meal's photo is kept
// (the database or Blob Storage), the meal limits and the photo limit. createApp adds them to its one
// router stack by calling registerMeals where the lookup routes were registered, in server/app.js. The
// body readers for POST /api/meals and PUT /api/meals/:id, and the full-database check before the
// first, stay in server/app.js, in the ordered part before the general 16 kb reader. server/photos.js is
// still the only file that talks to Blob Storage: the routes reach the store only through ctx's
// photoStore. The AI call goes through aiCall, which stays in server/app.js and comes in ctx. Nothing
// at module level here keeps state: the module is evaluated once, and every app a process builds
// shares it; the saved lookups and the photo failures' log are made in registerMeals, once per app.
import { z } from "zod";
import { spendLimitWarning } from "./analyze.js";
import { Day, HttpError, PHOTO_CACHE_SECONDS, bytesMatchType, many, parse } from "./app-helpers.js";
import { PHOTO_TOTALS, photoTag } from "./db.js";
import { makeSavedLookups } from "./lookups.js";
import { PHOTO_NAME_BYTES, describe, newPhotoName } from "./photos.js";
import { planForDay, proteinGoal } from "./plan.js";

const Item = z.object({
  name: z.string().trim().min(1).max(120),
  portion: z.string().trim().max(120).default(""),
  // What the food weighed, when that is known. A meal logged again is scaled by it.
  grams: z.number().gt(0).max(20000).nullable().default(null),
  calories: z.number().min(0).max(20000),
  protein_g: z.number().min(0).max(2000),
  carbs_g: z.number().min(0).max(2000),
  fat_g: z.number().min(0).max(2000),
});

// The part of the day an entry belongs to. Chosen on the phone from its clock; the server never
// works it out, and never sends it to the AI.
const SLOTS = ["breakfast", "lunch", "dinner", "snack"];
const Meal = z.object({
  day: Day,
  title: z.string().trim().min(1).max(120),
  note: z.string().trim().max(2000).default(""),
  source: z.enum(["photo", "manual"]),
  // On a new entry, absent means none; on an edit, absent leaves the stored slot alone.
  slot: z.enum(SLOTS).optional(),
  items: z.array(Item).min(1).max(30),
  // undefined = leave the stored thumbnail alone (on edit); null = none.
  thumb: z
    .string()
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
    .max(300_000)
    .refine(bytesMatchType, "That is not a JPEG photo.")
    .nullable()
    .optional(),
  // On a new meal only: one of the person's own meals to copy the photo from, when the
  // meal is that one logged again. A thumb sent with it wins.
  thumb_from: z.number().int().positive().optional(),
  // On a new meal only: the model comparison this meal came out of, and the model whose
  // estimate the person started from. Only an admin's estimates have one.
  comparison_id: z.number().int().positive().optional(),
  picked_model: z.string().max(100).optional(),
  // On a new meal only: the saved food lookup ("Use up what's left", issue #251) it was made from,
  // which is then marked as logged. Another person's id matches nothing.
  lookup_id: z.number().int().positive().optional(),
});

/**
 * The person's (`user_id`) oldest photos but the one on meal `keep_id`, for makePhotoRoom: a few
 * at a time, oldest first, so the usual case of one or two reads no further. A photo is a thumb
 * with bytes, or else a blob; `length()` reads only a row's header, never the photo. Two reads,
 * each by its own index: one join walking meals by day took twice as long at 30,000 meals (7 ms
 * against 3.3 ms, measured 2026-12-07). Bound by an object of names, never by position
 * (PHOTO_TOTALS in server/db.js says why).
 */
export const OLDEST_PHOTOS = `SELECT id, bytes FROM (
         SELECT id, day, length(thumb) AS bytes FROM meals WHERE user_id = :user_id AND length(thumb) > 0 AND id != :keep_id
         UNION ALL
         SELECT m.id, m.day, b.bytes FROM photo_blobs b JOIN meals m ON m.id = b.meal_id
          WHERE b.user_id = :user_id AND m.id != :keep_id AND COALESCE(length(m.thumb), 0) = 0
       ) ORDER BY day, id LIMIT 20`;

/** Adds the routes to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerMeals(app, {
  aiCall, allWeights, backupWarning, budgetWarning, db, limits, lookupFood, markSaved, now, photoCleaner, photoStore, refuseWhenFull, storage,
  transaction,
}) {
  // The calories and macros in 100 g of a named food, for working out how much of it fits in
  // the calories left. It is a Claude call like an estimate, so it counts toward the same cap.
  // The person's AI lookups are saved (issue #251; server/lookups.js): text that matches a saved
  // one (lookupKey) is answered from it, with no call and nothing in ai_calls, so over the cap
  // too. `saved` is the entry as the list shows it, null when nothing was saved (not a food, or a
  // full database, which still gets the answer); `reused` says no AI was asked.
  const lookups = makeSavedLookups({ db, max: limits.lookups, now, transaction });
  const NOT_SAVED = "That lookup is no longer saved.";
  /** A saved lookup's id from the address; anything else, and anyone else's, is "not saved". */
  const lookupId = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(404, NOT_SAVED);
    return id;
  };
  app.post("/api/foods/lookup", async (req, res) => {
    const { food: asked } = parse(z.object({ food: z.string().trim().min(1, "Name a food.").max(200) }), req.body);
    const reused = lookups.reuse(req.user.id, asked);
    if (reused) {
      console.log(`food lookup reused: user=${req.user.id}`);
      return res.json({ food: reused.food, saved: reused.entry, reused: true });
    }
    const { food } = await aiCall(req, "food lookup", "Enter the calories from the label.", lookupFood, { food: asked });
    // A new row: not on a full database (the answer is still given), checked in the same step as the insert.
    const saved = food.is_food && !storage.full() ? lookups.save(req.user.id, asked, food) : null;
    res.json({ food, saved, reused: false });
  });
  // The person's saved lookups, newest first, and how many are kept.
  app.get("/api/foods/lookups", (req, res) => {
    res.json({ lookups: lookups.list(req.user.id), max: limits.lookups });
  });
  // A saved lookup tapped in the list: its answer, with no AI call.
  app.post("/api/foods/lookups/:id/use", (req, res) => {
    const used = lookups.use(req.user.id, lookupId(req));
    if (!used) throw new HttpError(404, NOT_SAVED);
    console.log(`food lookup reused: user=${req.user.id} from the list`);
    res.json({ food: used.food, saved: used.entry, reused: true });
  });
  // "Ask again": a real lookup of the saved text, held to the cap like any; a food it gives
  // replaces the saved answer (an update, so a full database takes it too).
  app.post("/api/foods/lookups/:id/ask", async (req, res) => {
    const id = lookupId(req);
    const text = lookups.text(req.user.id, id);
    if (text === null) throw new HttpError(404, NOT_SAVED);
    const { food } = await aiCall(req, "food lookup again", "Enter the calories from the label.", lookupFood, { food: text });
    const saved = food.is_food ? lookups.replace(req.user.id, id, food) : lookups.entry(req.user.id, id);
    res.json({ food, saved, reused: false });
  });
  app.delete("/api/foods/lookups/:id", (req, res) => {
    if (!lookups.remove(req.user.id, lookupId(req))) throw new HttpError(404, NOT_SAVED);
    res.json({ ok: true });
  });

  // A meal as the page gets it. thumb_v is its photo's tag (photo_tags), which the page puts in
  // the photo's address; null when it has no photo. has_thumb says the same, for a page from
  // before the tag. Neither reads the photo's bytes: `thumb IS NOT NULL` did, for every meal.
  const MEALS = "meals m LEFT JOIN photo_tags t ON t.meal_id = m.id";
  const MEAL_COLUMNS = "m.id, m.day, m.title, m.note, m.source, m.slot, t.v AS thumb_v";

  function withItems(meals) {
    const items = db.prepare(
      `SELECT name, portion, grams, calories, protein_g, carbs_g, fat_g
         FROM meal_items WHERE meal_id = ? ORDER BY position`,
    );
    return meals.map((m) => ({ ...m, has_thumb: m.thumb_v != null, items: items.all(m.id) }));
  }

  function loadMeals(userId, day) {
    return withItems(
      db.prepare(`SELECT ${MEAL_COLUMNS} FROM ${MEALS} WHERE m.user_id = ? AND m.day = ? ORDER BY m.id`).all(userId, day),
    );
  }

  // ---------- where a meal's photo is kept (issue #138) ----------
  //
  // A photo to save is { data, tag }, its bytes kept in meals.thumb, as every photo was before and
  // every new one still is with no photo store; or { blob, size, tag }, kept in Blob Storage under
  // a random name (photo_blobs), as every new one is with a store. A meal whose photo is in the
  // database is served from there either way, even when it has a blob too (see photo_blobs in
  // db.js). A blob is uploaded before the transaction that points the meal at it, and one let go
  // of is deleted after the commit that let go of it (photos.js).

  const PHOTO_NOT_STORED = "Your photo could not be stored just now, so the meal was not saved. Please try again in a minute.";
  const PHOTO_UNREACHABLE = "That photo could not be fetched just now. Please try again in a minute.";

  // A store that is down fails every photo on every screen, so each kind of failure is logged at
  // most once a minute, with how many were not.
  const photoFailures = new Map();
  function sayPhotoFailure(kind, err) {
    const seen = photoFailures.get(kind);
    if (seen && now() - seen.at < 60_000) {
      seen.unsaid += 1;
      return;
    }
    console.error(`${kind}: ${describe(err)}${seen?.unsaid ? ` (and ${seen.unsaid} more in the minute before)` : ""}`);
    photoFailures.set(kind, { at: now(), unsaid: 0 });
  }

  /** A new photo kept in the database, the only kind there is without a photo store. */
  const photoInDatabase = (bytes) => ({ data: bytes, tag: photoTag(bytes) });
  /**
   * A new photo uploaded to Blob Storage under a new random name, before anything points to it.
   * A store that fails is a 503 that says the meal was not saved: the page keeps the meal on
   * screen, so the person can try again. The photo is never put in the database instead.
   */
  async function uploadPhoto(bytes) {
    const blob = newPhotoName();
    try {
      await photoStore.put(blob, bytes);
    } catch (err) {
      sayPhotoFailure("PHOTO UPLOAD FAILED", err);
      throw new HttpError(503, PHOTO_NOT_STORED);
    }
    return { blob, size: bytes.length, tag: photoTag(bytes) };
  }
  /** An uploaded photo whose save did not commit: deleted now if it can be, else the sweep finds it. Never waited for. */
  function forgetUpload(photo) {
    if (!photo?.blob) return;
    photoStore.remove(photo.blob).catch((err) => sayPhotoFailure("PHOTO NOT DELETED after a save that failed (the sweep will delete it)", err));
  }
  /** What a photo takes in the database, for the rule on edits when it is full: its bytes, or its blob's name. */
  const photoPart = (photo) => (photo?.data ? photo.data.length : photo?.blob ? PHOTO_NAME_BYTES : 0);

  /** Records the tag of the photo a meal now has, or that it has none (null). */
  function tagPhoto(mealId, tag) {
    if (tag) {
      db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?) ON CONFLICT (meal_id) DO UPDATE SET v = excluded.v").run(mealId, tag);
    } else {
      db.prepare("DELETE FROM photo_tags WHERE meal_id = ?").run(mealId);
    }
  }
  /** Writes what is kept beside a meal's photo: its blob's row, if it is in Blob Storage, and its tag. After the photo itself. */
  function writePhotoParts(mealId, photo) {
    if (photo?.blob) {
      db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) SELECT id, user_id, ?, ? FROM meals WHERE id = ?")
        .run(photo.blob, photo.size, mealId);
    }
    tagPhoto(mealId, photo?.tag ?? null);
  }
  /**
   * Sets a meal's photo, or takes it off (null). Inside the save's transaction. Writing thumb takes
   * off the old tag and the old blob's row (the triggers photo_tags_follow and photo_blobs_follow;
   * a blob that no meal points to any more is queued for deletion), so the new ones go after it.
   */
  function setPhoto(mealId, photo) {
    db.prepare("UPDATE meals SET thumb = ? WHERE id = ?").run(photo?.data ?? null, mealId);
    writePhotoParts(mealId, photo);
  }

  /** A photo in Blob Storage, of meal `mealId`: its bytes, or an HttpError (404 when it is not there, 503 when the store cannot be reached). */
  async function readBlob(name, mealId) {
    if (!photoStore) {
      sayPhotoFailure("PHOTO NOT REACHABLE", new Error("a meal's photo is in Blob Storage, and PHOTOS_CONTAINER_URL is not set"));
      throw new HttpError(503, PHOTO_UNREACHABLE);
    }
    let bytes;
    try {
      bytes = await photoStore.get(name);
    } catch (err) {
      sayPhotoFailure("PHOTO READ FAILED", err);
      throw new HttpError(503, PHOTO_UNREACHABLE);
    }
    if (!bytes) {
      // Gone because the meal's photo was replaced or the meal deleted meanwhile, or else lost.
      if (db.prepare("SELECT 1 FROM photo_blobs WHERE meal_id = ? AND name = ?").get(mealId, name)) {
        console.error(`PHOTO MISSING: meal ${mealId}'s photo ${name} is not in Blob Storage.`);
      }
      throw new HttpError(404, "No photo.");
    }
    return bytes;
  }

  /** The id, when it is one of this person's meals. Anyone else's is "not found", like one that does not exist. */
  function ownMealId(req, value) {
    const id = Number(value);
    const meal = Number.isInteger(id)
      ? db.prepare("SELECT id FROM meals WHERE id = ? AND user_id = ?").get(id, req.user.id)
      : null;
    if (!meal) throw new HttpError(404, "Meal not found.");
    return id;
  }
  const ownMeal = (req) => ownMealId(req, req.params.id);

  function writeItems(mealId, items) {
    db.prepare("DELETE FROM meal_items WHERE meal_id = ?").run(mealId);
    const insert = db.prepare(
      `INSERT INTO meal_items (meal_id, position, name, portion, grams, calories, protein_g, carbs_g, fat_g)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    items.forEach((it, i) =>
      insert.run(mealId, i, it.name, it.portion, it.grams, it.calories, it.protein_g, it.carbs_g, it.fat_g),
    );
  }

  const thumbBytes = (dataUrl) => (dataUrl ? Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64") : null);

  // What an edit may not make bigger on a full database (issue #93), each part judged on its own
  // so none can be traded for another: the meal's title and note, its foods' names and portions,
  // how many foods it has, and its photo. Text counts in UTF-8 bytes, which SQLite stores, not the
  // UTF-16 units the routes count: "水" is one unit and three bytes. The foods' numbers are not
  // counted (docs/limits-and-storage.md, "An edit is refused if any part of the meal grows").
  const utf8 = (s) => Buffer.byteLength(s ?? "", "utf8");
  const mealParts = (m, items, photo) => [
    utf8(m.title) + utf8(m.note),
    items.reduce((sum, it) => sum + utf8(it.name) + utf8(it.portion), 0),
    items.length,
    photo,
  ];

  app.get("/api/days/:day", (req, res) => {
    const day = parse(Day, req.params.day);
    const plan = planForDay(req.user, allWeights(req.user.id), day);
    res.json({
      day,
      calorie_goal: plan?.calorie_goal ?? req.user.calorie_goal,
      // Null when the person has neither a goal weight nor a number of their own.
      protein_goal_g: proteinGoal(req.user).goal_g,
      protein_goal_own: proteinGoal(req.user).own,
      plan,
      meals: loadMeals(req.user.id, day),
      // Everyone is told the database is full before they photograph a meal it cannot save (issue
      // #93). Measured as for a write: far from the line at most once a minute, near it every time
      // (0.05 ms locally), so a deletion that made room shows at the next Today.
      storage_full: storage.full(),
      // Only an admin can do anything about the backups, so only an admin hears of them.
      ...(req.user.role === "admin"
        ? { backup_warning: backupWarning(), ai_warning: spendLimitWarning(), storage_warning: storage.warning(), budget_warning: budgetWarning() }
        : {}),
    });
  });

  // The person's latest meals, newest first, for picking one to log again. A meal logged several
  // times is listed once, as it was last time. `?q=` keeps the meals whose name or any food holds
  // every word, so a meal older than the latest 100 can be found; `more` says the list stopped
  // at its limit, so a search may find meals the list lacks (docs/meals-photos-export.md).
  const RECENT_MEALS = 100; // meals listed
  const RECENT_BATCH = 200; // meals examined at a time to find them
  const RECENT_SCAN = 2000; // rows returned at most, however many are repeats
  app.get("/api/meals/recent", (req, res) => {
    // No control character: a NUL in LIKE's pattern matches every meal.
    const q = req.query.q === undefined ? "" : parse(z.string().max(100).regex(/^[^\u0000-\u001f\u007f-\u009f]*$/, "q has a control character."), req.query.q);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    const word = "(LOWER(m.title) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM meal_items i WHERE i.meal_id = m.id AND LOWER(i.name) LIKE ? ESCAPE '\\'))";
    const like = words.flatMap((w) => Array(2).fill(`%${w.replace(/[\\%_]/g, "\\$&")}%`));
    // The cursor is (day, id), newest first. Each batch examines at most RECENT_BATCH meals: the
    // boundary finds the batch's last meal, and the search runs only between the cursor and it.
    // So the work of one request is bounded by limits.recentExamined meals (issue #195), not by
    // how many the person has: a search that matches nothing used to examine all 30,000.
    const before = "m.user_id = ? AND (m.day, m.id) < (?, ?)"; // row values, with the day alone beside them so the index on (user_id, day) bounds both ends
    const boundary = db.prepare(
      `SELECT day, id FROM meals m WHERE ${before} ORDER BY m.day DESC, m.id DESC LIMIT 1 OFFSET ${RECENT_BATCH - 1}`,
    );
    const older = db.prepare(`SELECT 1 FROM meals m WHERE ${before} LIMIT 1`);
    const page = db.prepare(
      `SELECT ${MEAL_COLUMNS} FROM ${MEALS}
        WHERE ${before} AND m.day >= ? AND (m.day, m.id) >= (?, ?) ${words.map(() => `AND ${word}`).join(" ")}
        ORDER BY m.day DESC, m.id DESC LIMIT ?`,
    );
    const seen = new Set();
    const meals = [];
    let more = false;
    let returned = 0;
    // Batches read with .all(): no statement is open, and none spans an await.
    let day = "9999-12-31";
    let id = Number.MAX_SAFE_INTEGER;
    for (let examined = 0; !more; examined += RECENT_BATCH) {
      const end = boundary.get(req.user.id, day, id); // undefined: fewer than a batch is left
      const rows = withItems(page.all(
        req.user.id, day, id, end?.day ?? "", end?.day ?? "", end?.id ?? 0, ...like, RECENT_BATCH,
      ));
      returned += rows.length;
      for (const m of rows) {
        const key = [m.title, ...m.items.map((it) => it.name)].join("\n").toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (meals.length >= RECENT_MEALS) more = true;
        else meals.push(m);
        if (more) break;
      }
      if (more || !end) break;
      if (returned >= RECENT_SCAN || examined + RECENT_BATCH >= limits.recentExamined) {
        more = !!older.get(req.user.id, end.day, end.id); // stopped at a bound: is anything left behind it?
        break;
      }
      ({ day, id } = end);
    }
    res.json({ meals, more });
  });

  const mealCount = (userId, where = "", ...args) =>
    db.prepare(`SELECT COUNT(*) AS n FROM meals WHERE user_id = ? ${where}`).get(userId, ...args).n;

  /** Refuses one more meal on `day` when the person already has as many as a day may hold. */
  function checkDayRoom(userId, day) {
    if (mealCount(userId, "AND day = ?", day) >= limits.mealsPerDay) {
      throw new HttpError(429, `A day can hold ${many(limits.mealsPerDay)} meals, and this day is full.`);
    }
  }

  /** Refuses a new meal past any of the meal limits. Deleting a meal is never refused; an edit only when it moves the meal to a full day. */
  function checkNewMeal(userId, day) {
    checkDayRoom(userId, day);
    // Counted by when each row was made, which the database sets and the phone cannot choose.
    // A meal made and deleted again within the 24 hours does not count.
    if (mealCount(userId, "AND created_at > datetime('now', '-1 day')") >= limits.mealsPer24h) {
      throw new HttpError(
        429,
        `You have logged ${many(limits.mealsPer24h)} meals in the last 24 hours, the most an account can. Try again later.`,
      );
    }
    if (mealCount(userId) >= limits.meals) {
      throw new HttpError(429, `Your account holds ${many(limits.meals)} meals, the most it can. Delete some old ones to log more.`);
    }
  }

  /**
   * Makes room after a photo was saved to meal `keepId`: while the person's photos come to more
   * than limits.photoBytes, the photo is taken off their oldest meal that has one (by day,
   * then by id), never off `keepId`. Only the photo goes: the meal, its foods and its numbers
   * stay. Returns how many photos were taken off. Run inside the save's transaction.
   *
   * Photos in the database and in Blob Storage count alike, each meal's once (PHOTO_TOTALS). A
   * photo taken off that was in Blob Storage is queued for deletion there, and deleted after the
   * commit (photos.js).
   */
  function makePhotoRoom(userId, keepId) {
    const stored = db.prepare(PHOTO_TOTALS).get({ user_id: userId }).bytes;
    let over = stored - limits.photoBytes;
    const oldest = db.prepare(OLDEST_PHOTOS);
    let removed = 0;
    while (over > 0) {
      const batch = oldest.all({ user_id: userId, keep_id: keepId });
      if (!batch.length) break; // only the meal just saved has a photo left
      for (const { id, bytes } of batch) {
        if (over <= 0) break;
        setPhoto(id, null);
        over -= bytes;
        removed += 1;
      }
    }
    return removed;
  }

  // A meal's reply says how many old photos were taken off to make room for its photo
  // (photos_removed), so the page can tell the person.
  //
  // With a photo store, a new photo is uploaded first and the transaction after (issue #138): the
  // limits the transaction checks are checked before the upload too, so a meal that will be
  // refused uploads nothing, and checked again inside it with nothing awaited before the write. A
  // blob whose transaction fails is deleted at once if it can be, else by the sweep. Photos let go
  // of (replaced, taken off for the limit) are deleted after the commit.
  app.post("/api/meals", async (req, res) => {
    const meal = parse(Meal, req.body);
    const copyFrom = meal.thumb == null && meal.thumb_from ? ownMealId(req, meal.thumb_from) : null;
    const bytes = thumbBytes(meal.thumb);
    let photo = null;
    if (bytes && photoStore) {
      refuseWhenFull();
      checkNewMeal(req.user.id, meal.day);
      photo = await uploadPhoto(bytes);
    } else if (bytes) {
      photo = photoInDatabase(bytes);
    }
    let saved;
    try {
      saved = transaction(() => {
        refuseWhenFull(); // again, now the body is read, with nothing awaited before the insert
        checkNewMeal(req.user.id, meal.day);
        // An account deleted while the photo was uploaded fails here, as one deleted while the body
        // was arriving does: the meal has no owner (FOREIGN KEY), and the answer is 401.
        const { lastInsertRowid } = db
          .prepare("INSERT INTO meals (user_id, day, title, note, source, slot, thumb) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(req.user.id, meal.day, meal.title, meal.note, meal.source, meal.slot ?? null, photo?.data ?? null);
        if (photo) writePhotoParts(lastInsertRowid, photo);
        if (copyFrom) {
          // The same photo, so the same tag, and the same blob if it is in Blob Storage: the blob is
          // shared, and deleted only once no meal points to it (photo_blobs_gone).
          db.prepare("UPDATE meals SET thumb = (SELECT thumb FROM meals WHERE id = ?) WHERE id = ?").run(copyFrom, lastInsertRowid);
          db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) SELECT ?, user_id, name, bytes FROM photo_blobs WHERE meal_id = ?")
            .run(lastInsertRowid, copyFrom);
          db.prepare("INSERT INTO photo_tags (meal_id, v) SELECT ?, v FROM photo_tags WHERE meal_id = ?").run(lastInsertRowid, copyFrom);
        }
        writeItems(lastInsertRowid, meal.items);
        if (meal.comparison_id) {
          // Someone else's comparison matches no row, so nothing happens.
          db.prepare("UPDATE comparisons SET meal_id = ?, picked_model = ? WHERE id = ? AND user_id = ?").run(
            lastInsertRowid, meal.picked_model ?? null, meal.comparison_id, req.user.id,
          );
        }
        if (meal.lookup_id) lookups.markLogged(req.user.id, meal.lookup_id);
        markSaved(req.user.id);
        // Only a photo adds to the person's photos, so only then can they come to too much.
        const photosRemoved = photo || copyFrom ? makePhotoRoom(req.user.id, lastInsertRowid) : 0;
        return { id: lastInsertRowid, photos_removed: photosRemoved };
      });
    } catch (err) {
      forgetUpload(photo);
      throw err;
    }
    if (saved.photos_removed) photoCleaner?.kick();
    res.status(201).json(saved);
  });

  /**
   * Refuses an edit of meal `id` that moves it to a full day, or that makes any part of it bigger
   * while the database is full (issue #93). `photo` is the database bytes its new photo takes
   * (photoPart), or undefined when the photo is left as it is.
   */
  function checkEdit(userId, id, meal, photo) {
    // Moved to another day, the meal must fit there. One that stays on its day always saves.
    const { day } = db.prepare("SELECT day FROM meals WHERE id = ?").get(id);
    if (meal.day !== day) checkDayRoom(userId, meal.day);
    // A full database takes an edit only if no part of the meal grows (issue #93). The photo's part
    // is what the database holds of it: its bytes, or for one in Blob Storage, its name.
    if (storage.full()) {
      const old = db.prepare(
        `SELECT m.title, m.note, COALESCE(length(m.thumb), 0) + COALESCE(length(b.name), 0) AS photo
           FROM meals m LEFT JOIN photo_blobs b ON b.meal_id = m.id WHERE m.id = ?`,
      ).get(id);
      const oldItems = db.prepare("SELECT name, portion FROM meal_items WHERE meal_id = ?").all(id);
      const was = mealParts(old, oldItems, old.photo);
      if (mealParts(meal, meal.items, photo === undefined ? old.photo : photo).some((part, i) => part > was[i])) {
        throw new HttpError(
          507,
          "Snap and Log has run out of storage space, and this change would make the meal bigger. " +
            "Save it with no more text, no more foods and no bigger photo than it had.",
        );
      }
    }
  }

  app.put("/api/meals/:id", async (req, res) => {
    const id = ownMeal(req);
    const meal = parse(Meal, req.body);
    // undefined: the photo is left as it is; null: taken off.
    const bytes = meal.thumb === undefined ? undefined : thumbBytes(meal.thumb);
    let photo = bytes === undefined ? undefined : null;
    if (bytes && photoStore) {
      checkEdit(req.user.id, id, meal, PHOTO_NAME_BYTES);
      photo = await uploadPhoto(bytes);
    } else if (bytes) {
      photo = photoInDatabase(bytes);
    }
    let photosRemoved;
    try {
      photosRemoved = transaction(() => {
        // While the photo was uploaded the meal may have been deleted, and its id even given to
        // someone else's new meal: it must still be this person's.
        if (photo?.blob) ownMealId(req, id);
        checkEdit(req.user.id, id, meal, photo === undefined ? undefined : photoPart(photo));
        db.prepare("UPDATE meals SET day = ?, title = ?, note = ?, source = ?, slot = COALESCE(?, slot) WHERE id = ?").run(
          meal.day,
          meal.title,
          meal.note,
          meal.source,
          meal.slot ?? null,
          id,
        );
        if (photo !== undefined) setPhoto(id, photo);
        writeItems(id, meal.items);
        markSaved(req.user.id);
        return photo ? makePhotoRoom(req.user.id, id) : 0;
      });
    } catch (err) {
      forgetUpload(photo);
      throw err;
    }
    // A photo replaced or taken off, here or by the limit, may have let go of a blob.
    if (photo !== undefined) photoCleaner?.kick();
    res.json({ id, photos_removed: photosRemoved });
  });

  app.delete("/api/meals/:id", (req, res) => {
    db.prepare("DELETE FROM meals WHERE id = ?").run(ownMeal(req));
    photoCleaner?.kick(); // its photo, if it was in Blob Storage and no other meal shares it
    res.json({ ok: true });
  });

  // A meal's id can be given out again once the meal (or its account) is deleted, and its photo
  // can be changed, so an address of the id alone may not name one photo for ever: a browser
  // reuses the image it has for an address it has seen, without asking, until the page is
  // reloaded. The page asks for /api/meals/<id>/thumb?v=<tag>, the tag of the photo's bytes:
  // that address names one photo, so it may be kept for a year, and when the meal's photo is no
  // longer that one it answers 404, never another photo. Without v (a page loaded before the
  // tag existed) it is asked about every time (no-cache). The ETag is the tag either way.
  //
  // A photo in Blob Storage (issue #138) is answered the same way, from its stored tag without
  // fetching it when the answer is a 404 for another tag or a 304, and otherwise fetched, for at
  // most PHOTO_TIMEOUTS.get. A store that fails or does not answer in time is a 503 that is not
  // kept (no-store), so the photo shows as broken until the page asks again; a blob that is not
  // there is a 404, as a meal with no photo is. Its bytes are checked against the stored tag, so
  // the address never names any photo but its own.
  app.get("/api/meals/:id/thumb", async (req, res) => {
    const id = ownMeal(req);
    const row = db.prepare(
      `SELECT m.thumb, b.name, t.v FROM meals m
         LEFT JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id
        WHERE m.id = ?`,
    ).get(id);
    const asked = req.query.v;
    const headers = (tag) => ({
      "Content-Type": "image/jpeg",
      "Cache-Control": asked === undefined ? "private, no-cache" : `private, max-age=${PHOTO_CACHE_SECONDS}, immutable`,
      ETag: `"${tag}"`,
    });
    const held = String(req.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
    let bytes;
    if (row.thumb?.length) {
      bytes = Buffer.from(row.thumb); // in the database, even when it is in Blob Storage too
    } else if (row.name) {
      if (row.v && asked !== undefined && asked !== row.v) throw new HttpError(404, "No photo.");
      if (row.v && held.includes(`"${row.v}"`)) return res.set(headers(row.v)).status(304).end();
      bytes = await readBlob(row.name, id);
    } else {
      throw new HttpError(404, "No photo.");
    }
    const tag = photoTag(bytes);
    if (!row.thumb?.length && row.v && tag !== row.v) {
      console.error(`PHOTO MISMATCH: meal ${id}'s photo ${row.name} in Blob Storage is not the photo the meal was saved with.`);
      throw new HttpError(404, "No photo.");
    }
    if (asked !== undefined && asked !== tag) throw new HttpError(404, "No photo.");
    res.set(headers(tag));
    if (held.includes(`"${tag}"`)) return res.status(304).end();
    res.send(bytes);
  });
}
