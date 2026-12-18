// The person's saved food lookups on "Use up what's left" (issue #251): the newest LIMITS.lookups
// (30) AI lookups they made, logged or not, so looking the same food up again needs no AI call.
// Each person's are their own: every query here names the user id, and nothing is shared.

import { LookupAnswer } from "./analyze.js";

// ---------- the key ----------
//
// Typed text matches a saved lookup when their keys are equal. The key of every stored row was made
// by lookupKey as it is now, so changing it (a joining or filler word added, another rule for
// punctuation) leaves stored rows under keys that no new text makes: work their keys out again at
// start in the same change. docs/meals-photos-export.md has the rule; test/lookups.test.js pins it.

/**
 * Words between two foods: "celery and ranch" is the foods "celery" and "ranch". "n" is one, so
 * "mac n cheese" is "mac and cheese" (Josh, 2026-12-06). "or" is not: "ham or turkey" is one food.
 */
export const JOINING_WORDS = new Set(["and", "with", "n"]);
/** Words left out inside a food: "a bowl of the rice" is "bowl of rice". "of" and "plus" count. */
export const FILLER_WORDS = new Set(["a", "the"]);
// The text is cut into tokens; anything that is not one (spaces and other punctuation) only
// separates words. A token is one of:
// - a word: letters, combining marks and digits. A point, comma or slash between two digits stays in
//   it (1.5, 1/2, 1,000), and so does a point before its first digit (.5), so "1.5 oz", ".5 oz",
//   "15 oz" and "1 5 oz" are four keys;
// - an emoji or other pictograph, with any skin tone or mark after it, as a word of its own, so
//   "🍎 juice" is not "🍊 juice", and "🍎juice" is "🍎 juice". Extended_Pictographic, not only the
//   symbols below, because it also holds the code points kept for emoji not yet in Node's tables;
// - "%", "#" or any other symbol ($, °, ×), as a word of its own, so "2% milk" is not "2 milk", nor
//   "$1 burger" "1 burger", nor "2×3 eggs" "2-3 eggs";
// - one of , ; & + which, like a joining word, is between two foods ("+" is a symbol).
const TOKEN = /(?:\.(?=\p{N}))?(?:\p{N}[.,/](?=\p{N})|[\p{L}\p{M}\p{N}])+|\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*|[%#\p{S}]|[,;&]/gu;
const BETWEEN_FOODS = /^[,;&+]$/;
// Taken out before the text is cut: apostrophes (and the accents typed for one), so "Jerry's" is
// "jerrys" and "fish 'n' chips" has the word "n"; the characters that show nothing (soft hyphens,
// zero-width spaces and joiners), so a word with one inside is still one word; and the selectors
// that only say whether an emoji is drawn in colour, so "☕\uFE0F" is "☕".
const DROPPED = /['‘’ʼ`´\p{Cf}\uFE0E\uFE0F]/gu;
// Between two foods in a key. No food holds it, since "+" is never in a word.
const FOOD_SEPARATOR = " + ";

/**
 * The text as a key. The text is cut into foods at the joining words and at , ; & +; inside a
 * food the words keep their order, and the filler words are left out; the foods are sorted. So
 * "Celery and ranch", "ranch with celery" and "ranch, celery" are one key, and "chocolate milk" and
 * "milk chocolate" two. Case does not count (Unicode's own lower case, the same in every locale),
 * nor spacing or other punctuation. Nothing fuzzier: every other word counts, numbers and "light",
 * "dry" or "cooked" included; no word is stemmed, folded to its singular, or stripped of its accents
 * (only composed, NFC, so "é" typed as one character or as two is one letter); a repeated word or
 * food stays repeated. A text with no word left gives "", which matches nothing.
 */
export function lookupKey(text) {
  const tokens = String(text).normalize("NFC").toLowerCase().replace(DROPPED, "").match(TOKEN) ?? [];
  const foods = [[]];
  for (const t of tokens) {
    if (JOINING_WORDS.has(t) || BETWEEN_FOODS.test(t)) foods.push([]);
    else if (!FILLER_WORDS.has(t)) foods.at(-1).push(t);
  }
  // sort() compares UTF-16 code units: the same order on every machine, whatever its locale.
  return foods.filter((f) => f.length).map((f) => f.join(" ")).sort().join(FOOD_SEPARATOR);
}

// ---------- the saved lookups ----------

// The shape of a stored answer. A row of another shape (written by a newer version, before a
// rollback) is not listed and not served, and is replaced when its text is looked up again (unless
// the database is full, when nothing is saved); it is never deleted on sight, so going forward
// again loses nothing.
export const LOOKUP_SHAPE = 1;

/** A stored answer as the route gives it, or null when it is not of this shape. */
function readAnswer(row) {
  if (row.shape !== LOOKUP_SHAPE) return null;
  let value;
  try {
    value = JSON.parse(row.answer);
  } catch {
    return null;
  }
  const parsed = LookupAnswer.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** An entry as the page lists it. */
const entryOut = (row) => ({ id: row.id, text: row.text, used_at: row.used_at, logged: row.logged === 1 });

/**
 * Reads and writes the food_lookups table for one app. `max` is how many each person keeps,
 * `now` the app's clock, `transaction` the app's own (each write is one synchronous call).
 */
export function makeSavedLookups({ db, max, now, transaction }) {
  const usedAt = () => new Date(now()).toISOString();
  // The next place at the top of this person's list.
  const TOP = "(SELECT COALESCE(MAX(used_order), 0) + 1 FROM food_lookups WHERE user_id = ?)";
  const row = (userId, id) =>
    db.prepare("SELECT id, text, answer, shape, used_at, logged FROM food_lookups WHERE id = ? AND user_id = ?").get(id, userId);

  /**
   * Moves a row to the top; returns it as listed. Its text stays the one the AI was asked, so the list
   * always says what the saved answer is for, whatever was typed to reach it.
   */
  function toTop(userId, id) {
    return entryOut(
      db.prepare(
        `UPDATE food_lookups SET used_order = ${TOP}, used_at = ? WHERE id = ? AND user_id = ?
         RETURNING id, text, used_at, logged`,
      ).get(userId, usedAt(), id, userId),
    );
  }

  return {
    /** The person's saved lookups, newest first, at most `max`; any not of this shape are left out. */
    list(userId) {
      return db
        .prepare("SELECT id, text, answer, shape, used_at, logged FROM food_lookups WHERE user_id = ? ORDER BY used_order DESC LIMIT ?")
        .all(userId, max)
        .filter((r) => readAnswer(r) !== null)
        .map(entryOut);
    },

    /**
     * The saved lookup whose key is the text's, moved to the top (its text as it was): { food, entry },
     * or null when there is none (or it is not of this shape).
     */
    reuse(userId, text) {
      const key = lookupKey(text);
      if (!key) return null;
      const found = db.prepare("SELECT id, answer, shape FROM food_lookups WHERE user_id = ? AND key = ?").get(userId, key);
      const food = found && readAnswer(found);
      return food ? { food, entry: toTop(userId, found.id) } : null;
    },

    /** The saved lookup with this id, moved to the top: { food, entry }, or null. */
    use(userId, id) {
      const found = row(userId, id);
      const food = found && readAnswer(found);
      return food ? { food, entry: toTop(userId, id) } : null;
    },

    /** The text of the saved lookup with this id, or null. */
    text(userId, id) {
      return row(userId, id)?.text ?? null;
    },

    /** The saved lookup with this id as listed, or null. */
    entry(userId, id) {
      const found = row(userId, id);
      return found ? entryOut(found) : null;
    },

    /**
     * Saves an AI lookup at the top, in place of one with the same key, and drops this person's
     * oldest past `max`. Returns the entry, or null when the text has no key or the answer is not
     * one that can be saved (not a food, or not of this shape).
     */
    save(userId, text, food) {
      const key = lookupKey(text);
      const answer = LookupAnswer.safeParse(food);
      if (!key || !answer.success) return null;
      return transaction(() => {
        const saved = db.prepare(
          `INSERT INTO food_lookups (user_id, key, text, answer, shape, used_order, used_at)
           VALUES (?, ?, ?, ?, ?, ${TOP}, ?)
           ON CONFLICT (user_id, key) DO UPDATE SET text = excluded.text, answer = excluded.answer,
             shape = excluded.shape, used_order = excluded.used_order, used_at = excluded.used_at
           RETURNING id, text, used_at, logged`,
        ).get(userId, key, text, JSON.stringify(answer.data), LOOKUP_SHAPE, userId, usedAt());
        db.prepare(
          `DELETE FROM food_lookups WHERE user_id = ? AND id NOT IN
             (SELECT id FROM food_lookups WHERE user_id = ? ORDER BY used_order DESC LIMIT ?)`,
        ).run(userId, userId, max);
        return entryOut(saved);
      });
    },

    /**
     * "Ask again": the new answer in place of the saved one, moved to the top. Returns the entry, or
     * null when it is gone (removed while the AI was asked) or the answer cannot be saved.
     */
    replace(userId, id, food) {
      const answer = LookupAnswer.safeParse(food);
      if (!answer.success) return null;
      const saved = db.prepare(
        `UPDATE food_lookups SET answer = ?, shape = ?, used_order = ${TOP}, used_at = ? WHERE id = ? AND user_id = ?
         RETURNING id, text, used_at, logged`,
      ).get(JSON.stringify(answer.data), LOOKUP_SHAPE, userId, usedAt(), id, userId);
      return saved ? entryOut(saved) : null;
    },

    /** Removes one of the person's saved lookups; false when they have none with this id. */
    remove(userId, id) {
      return db.prepare("DELETE FROM food_lookups WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
    },

    /** Marks a saved lookup as logged once a meal is saved from it. Another person's id matches nothing. */
    markLogged(userId, id) {
      db.prepare("UPDATE food_lookups SET logged = 1 WHERE id = ? AND user_id = ?").run(id, userId);
    },
  };
}
