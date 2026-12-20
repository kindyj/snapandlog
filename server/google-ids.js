// Google's id for a person (the ID token's `sub`) as the database keeps it, in identities.subject and
// pending_signups.subject on the rows whose provider is 'google'. With GOOGLE_ID_KEY set it is kept
// only as a keyed hash, HMAC-SHA256 under that key; without it, as Google gives it, as before. Every
// Google route turns the id it is given into the kept form here (`stored`), so the rest of the code
// finds and compares ids as it always has.
//
// A kept hash is "hmac:", then 8 characters that name the key (worked out from it, and not the key),
// then ":" and the hash. Google's ids are digits and FAKE_GOOGLE's are "fake-<who>", so no id as given
// starts "hmac:". A hash under another key, or any hash while the key is not set, cannot be matched to
// anyone: while one is kept, Google sign-in is refused (`unmatched`), never answered with a sign-up,
// which would make a second, empty account for a person who has one. So the key must never change or
// be removed once set (docs/accounts-and-sign-in.md).
//
// Nothing here keeps state at module level; createApp makes one with the key it is given.
import crypto from "node:crypto";

const PREFIX = "hmac:";
const MIN_KEY_LENGTH = 32;

/**
 * GOOGLE_ID_KEY from the environment: the key, or "" when it is not set. A value shorter than 32
 * characters (after trimming) is not used, and the server runs as without it, saying so at start
 * (`said`), so a bad value never stops the server or anyone signing in. Never says the value.
 */
export function googleIdKeyFromEnv(env) {
  const raw = (env.GOOGLE_ID_KEY ?? "").trim();
  if (!raw) return { key: "", said: "GOOGLE_ID_KEY is not set, so Google's ids are kept as Google gives them." };
  if (raw.length < MIN_KEY_LENGTH) {
    return {
      key: "",
      warn: true,
      said: `GOOGLE_ID_KEY IS SHORTER THAN ${MIN_KEY_LENGTH} CHARACTERS AND IS NOT USED: Google's ids are kept as Google gives them.`,
    };
  }
  return { key: raw, said: "GOOGLE_ID_KEY is set, so Google's ids are kept only as keyed hashes." };
}

/** What createApp uses to keep Google's ids under `key` ("" for none). */
export function makeGoogleIds(key) {
  const ours = key ? `${PREFIX}${crypto.createHmac("sha256", key).update("key name").digest("hex").slice(0, 8)}:` : null;
  const hashed = (subject) => subject.startsWith(PREFIX);

  /** The kept form of `subject`: hashed under the key when there is one and it is not hashed already. */
  function stored(subject) {
    if (!ours || hashed(subject)) return subject;
    return ours + crypto.createHmac("sha256", key).update(subject).digest("base64url");
  }

  /** True for a kept id that this key cannot match: a hash under another key, or any hash with no key. */
  const unmatchable = (subject) => hashed(subject) && !(ours && subject.startsWith(ours));

  /**
   * True while any linked Google account is kept as a hash this key cannot match. Google sign-in,
   * linking and deleting with Google are then refused for everyone, since nobody's own id can be told
   * apart from a new one. Asked at every such request, not once at start: while the app restarts with
   * the key newly set, the process before it, without the key, can see the ids the new one has hashed.
   */
  function unmatched(db) {
    const row = db
      .prepare(
        `SELECT 1 FROM identities WHERE provider = 'google' AND substr(subject, 1, ?) = ?
           AND (? IS NULL OR substr(subject, 1, ?) != ?) LIMIT 1`,
      )
      .get(PREFIX.length, PREFIX, ours, ours?.length ?? 0, ours);
    return Boolean(row);
  }

  /**
   * With the key, turns any row still holding `raw` as Google gave it into its hash, and returns the
   * kept form. Such a row is written after the conversion at start only by a process without the key
   * that was still running, before it saw a hash. Synchronous: call it in the step that then reads.
   */
  function adopt(db, raw) {
    const kept = stored(raw);
    if (kept !== raw) {
      db.prepare("UPDATE identities SET subject = ? WHERE provider = 'google' AND subject = ?").run(kept, raw);
      db.prepare("UPDATE pending_signups SET subject = ? WHERE provider = 'google' AND subject = ?").run(kept, raw);
    }
    return kept;
  }

  /**
   * With the key, every Google id still kept as Google gave it, in identities and pending_signups, is
   * replaced by its hash. Run inside one transaction (createApp's), so it is all done or none of it;
   * a second run finds nothing to do. Returns how many rows it changed.
   */
  function convertAll(db) {
    if (!ours) return 0;
    let changed = 0;
    for (const table of ["identities", "pending_signups"]) {
      const key = table === "identities" ? "subject" : "token_hash";
      const rows = db.prepare(`SELECT ${key} AS k, subject FROM ${table} WHERE provider = 'google' AND substr(subject, 1, ?) != ?`).all(PREFIX.length, PREFIX);
      const update = db.prepare(`UPDATE ${table} SET subject = ? WHERE provider = 'google' AND ${key} = ?`);
      for (const r of rows) changed += Number(update.run(stored(r.subject), r.k).changes);
    }
    return changed;
  }

  return { keyed: Boolean(ours), stored, unmatchable, unmatched, adopt, convertAll };
}
