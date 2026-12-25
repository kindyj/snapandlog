import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// WAL is the right mode on a local disk. It does not work on a network share (Azure App
// Service's /home is one), so the host can pick another mode with SQLITE_JOURNAL.
export function openDb(path, journalMode = "WAL") {
  if (!/^(WAL|DELETE|TRUNCATE)$/.test(journalMode)) throw new Error(`Unknown journal mode: ${journalMode}`);
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000; -- first: setting the journal mode waits for a lock too
    PRAGMA journal_mode = ${journalMode};
    PRAGMA foreign_keys = ON;
    -- Added 2026-12-01 (issue #32 finding 12): what is deleted is overwritten with zeros, so a
    -- deleted account's meals, photos and weigh-ins are not left readable in the file's free space.
    PRAGMA secure_delete = ON;

    -- AUTOINCREMENT (since 2026-12-01, issue #82): an id is never handed out twice, even after
    -- its account is deleted. A database made before is rebuilt this way at start (useAutoincrementIds).
    CREATE TABLE IF NOT EXISTS users (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash    TEXT NOT NULL,
      calorie_goal INTEGER NOT NULL DEFAULT 2000,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meals (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day        TEXT NOT NULL,
      title      TEXT NOT NULL,
      note       TEXT NOT NULL DEFAULT '',
      source     TEXT NOT NULL CHECK (source IN ('photo', 'manual')),
      thumb      BLOB,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS meals_user_day ON meals (user_id, day);
    -- Added 2026-12-01 (issue #32 finding 10): for the per-account limits, which count a
    -- person's meals made in the last 24 hours and add up their photos' bytes on each save.
    -- Without these, each count read every one of the person's meals: 70 ms at 30,000.
    CREATE INDEX IF NOT EXISTS meals_user_created ON meals (user_id, created_at);
    CREATE INDEX IF NOT EXISTS meals_user_photo ON meals (user_id, length(thumb));

    -- Added 2026-12-01: a short tag of each meal photo's bytes (photoTag), one row per meal
    -- that has a photo, set whenever a photo is saved, copied, replaced or taken off. The page
    -- puts it in the photo's address, so a browser never shows an old photo for a meal id that
    -- was given out again, or for a photo since replaced. A table of its own, not a column of
    -- meals: a column added to meals sits after the photo in each row, and reading it reads the
    -- photo's bytes (15 ms against 0.3 ms for a day of 100 large photos, measured locally).
    CREATE TABLE IF NOT EXISTS photo_tags (
      meal_id INTEGER PRIMARY KEY REFERENCES meals(id) ON DELETE CASCADE,
      v       TEXT NOT NULL
    );

    -- A photo changed by anything that does not also write its tag loses the tag, and the next
    -- start tags it again (tagPhotos). That is the previous version of the code, run on this
    -- database after a rollback: it knows nothing of photo_tags, and a wrong tag left behind
    -- would make that photo's address answer 404 for ever. The trigger lives in the database,
    -- so the old code fires it too. The app writes the tag after it writes the photo.
    CREATE TRIGGER IF NOT EXISTS photo_tags_follow AFTER UPDATE OF thumb ON meals
    BEGIN DELETE FROM photo_tags WHERE meal_id = NEW.id; END;

    -- Added 2026-12-07 (issue #138): a meal photo kept in Blob Storage (server/photos.js) rather
    -- than in meals.thumb, one row per meal whose photo is there: the blob's name, random and never
    -- made from the meal's id (ids are given out again), and its size in bytes. A table of its
    -- own, not columns of meals, for the reason photo_tags is one. A meal whose thumb has bytes is
    -- served from the database even when it has a row here too: a photo copied to Blob Storage
    -- keeps its database copy until a later deploy clears it, so a rollback still has it. Two
    -- meals share a name when one was logged again with the other's photo (thumb_from). user_id
    -- is the meal's, for the per-account photo limit.
    CREATE TABLE IF NOT EXISTS photo_blobs (
      meal_id INTEGER PRIMARY KEY REFERENCES meals(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name    TEXT NOT NULL,
      bytes   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photo_blobs_name ON photo_blobs (name);
    CREATE INDEX IF NOT EXISTS photo_blobs_user ON photo_blobs (user_id, bytes);

    -- Blobs no meal points to any more, waiting to be deleted from Blob Storage after the commit
    -- that let go of them (drainDeletes in photos.js). No person on it: it must outlive the
    -- account whose deletion filled it, and the names are random. Rows go once the blob does.
    CREATE TABLE IF NOT EXISTS photo_deletes (
      name      TEXT NOT NULL PRIMARY KEY, -- NOT NULL: SQLite lets a TEXT PRIMARY KEY hold NULL
      queued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Added 2026-12-18 (issue #258): each account deleted, by its number and the UTC time of the
    -- deletion (2026-12-18T10:00:00Z), until its record is stored beside the backups
    -- (makeDeletionRecords in backup.js), normally within seconds. Filled by the trigger
    -- users_deleted, in the deletion's own transaction, so a record is never lost and storage never
    -- holds a deletion up. It holds the numbers of deleted accounts on purpose: it must outlive the
    -- account whose deletion filled it. A row goes once its record is stored, or unstored after 120
    -- days, when every backup from before the deletion is gone. account_id is no key to users: that
    -- row is gone.
    CREATE TABLE IF NOT EXISTS deletion_records (
      id         INTEGER PRIMARY KEY,
      account_id INTEGER NOT NULL,
      deleted_at TEXT NOT NULL
    );

    -- As photo_tags_follow: a photo changed by code that knows nothing of photo_blobs (the code
    -- before #138, after a rollback) loses its blob, so the blob can never come back as the photo
    -- of a meal whose photo was replaced or taken off. The app writes the blob's row after it
    -- writes the photo.
    CREATE TRIGGER IF NOT EXISTS photo_blobs_follow AFTER UPDATE OF thumb ON meals
    BEGIN DELETE FROM photo_blobs WHERE meal_id = NEW.id; END;

    -- Whatever takes a row away (a meal or an account deleted, by the cascades; a photo replaced or
    -- taken off), the blob is queued for deletion once no meal points to it, in the same
    -- transaction. In the database, so the code before #138 queues it too.
    CREATE TRIGGER IF NOT EXISTS photo_blobs_gone AFTER DELETE ON photo_blobs
      WHEN NOT EXISTS (SELECT 1 FROM photo_blobs WHERE name = OLD.name)
    BEGIN INSERT OR IGNORE INTO photo_deletes (name) VALUES (OLD.name); END;

    CREATE TABLE IF NOT EXISTS meal_items (
      id        INTEGER PRIMARY KEY,
      meal_id   INTEGER NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
      position  INTEGER NOT NULL,
      name      TEXT NOT NULL,
      portion   TEXT NOT NULL DEFAULT '',
      calories  REAL NOT NULL,
      protein_g REAL NOT NULL,
      carbs_g   REAL NOT NULL,
      fat_g     REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS meal_items_meal ON meal_items (meal_id);

    CREATE TABLE IF NOT EXISTS weights (
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day       TEXT NOT NULL,
      weight_lb REAL NOT NULL,
      PRIMARY KEY (user_id, day)
    );

    -- Added 2026-12-06 (issue #109): the person's own special dates on the Weight screen's road to
    -- the goal (a holiday, a vacation's first day, a birthday): a name they typed and one day, shown
    -- to nobody else. yearly is 1 for a date that repeats every year; the screen then shows its next
    -- day, and day may then be from 1900. AUTOINCREMENT, so a page holding an old id
    -- can never name a newer date.
    CREATE TABLE IF NOT EXISTS special_dates (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name    TEXT NOT NULL,
      day     TEXT NOT NULL,
      yearly  INTEGER NOT NULL DEFAULT 0 CHECK (yearly IN (0, 1))
    );
    CREATE INDEX IF NOT EXISTS special_dates_user ON special_dates (user_id);

    -- Added 2026-12-06 (issue #260; Josh: keep every consent, not only the latest): each time the
    -- person agreed to the collection of their health data, the version of the wording they agreed
    -- to (HEALTH_CONSENT in app.js) and the UTC time, in the database's own format, from the
    -- server's clock. The newest row is the one in force. Only ever added to: a row is added when
    -- the account's newest is to another version (POST /api/me/consent), so one per change of version
    -- agreed to; the rows go with the account, and only with it. No UPDATE changes a row, and no
    -- INSERT OR REPLACE or REPLACE INTO writes over one (a REPLACE deletes the old row without firing a
    -- delete trigger, since recursive_triggers is off, so it is stopped at the insert). The trigger
    -- that refuses a DELETE while the account is there is made after the users rebuild, below.
    CREATE TABLE IF NOT EXISTS health_consents (
      id        INTEGER PRIMARY KEY,
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version   TEXT NOT NULL,
      agreed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS health_consents_user ON health_consents (user_id, id);
    CREATE TRIGGER IF NOT EXISTS health_consents_no_update BEFORE UPDATE ON health_consents
      BEGIN SELECT RAISE(ABORT, 'health_consents is only ever added to'); END;
    CREATE TRIGGER IF NOT EXISTS health_consents_no_replace BEFORE INSERT ON health_consents
      WHEN EXISTS (SELECT 1 FROM health_consents WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'health_consents is only ever added to'); END;

    -- Added 2026-12-02 (issue #101): what a signed-in person wrote to the people who run the app.
    -- Plain text, read back only by an admin (GET /api/admin/feedback) and in the person's own export.
    -- Deleted 90 days after it was sent, or sooner by an admin (server/feedback-routes.js).
    CREATE TABLE IF NOT EXISTS feedback (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      message    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS feedback_user_created ON feedback (user_id, created_at);
    -- For the admin's pages, newest first, and for finding the messages past their 90 days.
    CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at, id);

    -- One row per photo sent to the AI, so a per-person daily cap can bound spend.
    CREATE TABLE IF NOT EXISTS ai_calls (
      id      INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      utc_day TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_calls_user_day ON ai_calls (user_id, utc_day);

    -- Added 2026-11-30: packaged foods by barcode, with their nutrition per 100 g (or 100 ml
    -- when unit is 'ml'; serving_g is then millilitres too). barcode is the 14-digit GTIN.
    -- user_id NULL is a catalogue row cached from USDA ('usda'); Open Food Facts' are in
    -- off_products since 2026-12-02 (issue #120). A user_id is that person's own row, read from
    -- a label or corrected ('label', 'edit'), or since 2026-12-01 an outside database's answer
    -- for a store's own barcode that they said was their food ('off', 'usda'; issue #99), which
    -- is never shown to anyone else. Since issue #120 a person's row records in origin the food
    -- database its numbers began as (keepOffApart).
    CREATE TABLE IF NOT EXISTS products (
      id           INTEGER PRIMARY KEY,
      barcode      TEXT NOT NULL,
      user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name         TEXT NOT NULL DEFAULT '',
      brand        TEXT NOT NULL DEFAULT '',
      kcal_100g    REAL NOT NULL,
      protein_100g REAL NOT NULL,
      carbs_100g   REAL NOT NULL,
      fat_100g     REAL NOT NULL,
      serving_g    REAL,
      serving_text TEXT NOT NULL DEFAULT '',
      unit         TEXT NOT NULL DEFAULT 'g' CHECK (unit IN ('g', 'ml')),
      source       TEXT NOT NULL CHECK (source IN ('off', 'usda', 'label', 'edit')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_user ON products (barcode, COALESCE(user_id, 0));

    -- Added 2026-12-23: who reported the numbers of a label another person saved, once for each
    -- person and label. A report goes with the reporter's account, with the label's row (so with
    -- its saver's account), and when an admin removes the label.
    CREATE TABLE IF NOT EXISTS label_reports (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS label_reports_product ON label_reports (product_id);

    -- Added 2026-12-02 (issue #120): the Open Food Facts products the app has cached, one per
    -- barcode, in a table of their own, apart from people's own entries in products. Open Food
    -- Facts' data is under a share-alike licence (the ODbL), so what came from it is kept where it
    -- can be told apart: these rows, and a person's row whose origin is 'off'. The same numbers
    -- per 100 g (or 100 ml) as products. No person on it.
    CREATE TABLE IF NOT EXISTS off_products (
      barcode      TEXT NOT NULL PRIMARY KEY, -- NOT NULL: SQLite lets a TEXT PRIMARY KEY hold NULL
      name         TEXT NOT NULL DEFAULT '',
      brand        TEXT NOT NULL DEFAULT '',
      kcal_100g    REAL NOT NULL,
      protein_100g REAL NOT NULL,
      carbs_100g   REAL NOT NULL,
      fat_100g     REAL NOT NULL,
      serving_g    REAL,
      serving_text TEXT NOT NULL DEFAULT '',
      unit         TEXT NOT NULL DEFAULT 'g' CHECK (unit IN ('g', 'ml')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Added 2026-12-02 (issue #213): the AI's guess at a serving size for a barcode whose
    -- databases give none, kept for the person who asked and shown to nobody else. A row with
    -- no serving_g is a question the AI could not answer, kept so it is not asked again.
    CREATE TABLE IF NOT EXISTS serving_guesses (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      barcode      TEXT NOT NULL,
      serving_g    REAL,
      serving_text TEXT NOT NULL DEFAULT '',
      utc_day      TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, barcode)
    );

    -- Added 2026-12-06 (issue #251): the person's newest food lookups on "Use up what's left"
    -- (LIMITS.lookups), logged or not, so the same food again needs no AI call (server/lookups.js).
    -- key is lookupKey(text): a stored key is right only while that function is unchanged. text is
    -- as last typed; answer is the lookup as the route gave it, as JSON, in the shape numbered
    -- shape; used_order is the order last used in (the highest is the newest), used_at when (UTC,
    -- ISO); logged is 1 once a meal was saved from it. AUTOINCREMENT, so a page holding an old id
    -- can never name a newer entry.
    CREATE TABLE IF NOT EXISTS food_lookups (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key        TEXT NOT NULL,
      text       TEXT NOT NULL,
      answer     TEXT NOT NULL,
      shape      INTEGER NOT NULL,
      used_order INTEGER NOT NULL,
      used_at    TEXT NOT NULL,
      logged     INTEGER NOT NULL DEFAULT 0,
      UNIQUE (user_id, key)
    );
    CREATE INDEX IF NOT EXISTS food_lookups_user_order ON food_lookups (user_id, used_order);

    -- Added 2026-12-02 (issue #35): barcodes the outside databases were asked about and both
    -- answered "never heard of it", with when (the app's clock, milliseconds). No person on it.
    CREATE TABLE IF NOT EXISTS outside_misses (
      barcode    TEXT PRIMARY KEY,
      checked_at INTEGER NOT NULL
    );

    -- Added 2026-11-30: one row each time an admin's meal was estimated by several models at
    -- once, and one result row per model. meal_id and picked_model are filled in when the
    -- meal is saved: the saved meal is what the person corrected the estimate to, and
    -- picked_model is the estimate they started from.
    CREATE TABLE IF NOT EXISTS comparisons (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      has_photo    INTEGER NOT NULL,
      note         TEXT NOT NULL DEFAULT '',
      meal_id      INTEGER REFERENCES meals(id) ON DELETE SET NULL,
      picked_model TEXT
    );
    -- Added 2026-12-01: deleting a meal sets meal_id to NULL here, which without this read
    -- every comparison for each meal deleted (seconds, for an account with thousands of each).
    CREATE INDEX IF NOT EXISTS comparisons_meal ON comparisons (meal_id);
    -- model is the one asked; answered_by differs from it when the API fell back to another.
    -- estimate is the model's answer as JSON; error is set instead when the call failed.
    CREATE TABLE IF NOT EXISTS comparison_results (
      comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
      model         TEXT NOT NULL,
      answered_by   TEXT,
      ms            INTEGER NOT NULL,
      input_tokens  INTEGER,
      output_tokens INTEGER,
      estimate      TEXT,
      error         TEXT,
      PRIMARY KEY (comparison_id, model)
    );

    -- Added 2026-11-30: an account at a sign-in provider ('google', or since 2026-12-08 'apple',
    -- issue #51) that opens one of ours, at most one per provider per account.
    -- subject is the provider's own id for the account, which never changes (Google's is kept as a
    -- keyed hash once GOOGLE_ID_KEY is set: server/google-ids.js). The email is Apple's, kept only to
    -- show the person which account is linked, never to find them by; Google's is '', as the app
    -- keeps no Google address (forgetGoogleEmails).
    -- A person made by a provider sign-in has no password: users.pass_hash is ''.
    CREATE TABLE IF NOT EXISTS identities (
      provider   TEXT NOT NULL,
      subject    TEXT NOT NULL,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (provider, subject)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS identities_user_provider ON identities (user_id, provider);

    -- Someone a provider has vouched for who has no account yet. They still owe a name and
    -- the invite code; the row waits a few minutes for those, found by a cookie's token.
    CREATE TABLE IF NOT EXISTS pending_signups (
      token_hash TEXT PRIMARY KEY,
      provider   TEXT NOT NULL,
      subject    TEXT NOT NULL,
      email      TEXT NOT NULL DEFAULT '',
      name       TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL
    );

    -- Added 2026-12-06 (issue #5): the links emailed to confirm an address (kind 'verify', good
    -- for 24 hours) and to reset a password ('reset', 1 hour). A link's token is two random parts,
    -- "<selector>.<secret>", and neither is kept: id is the SHA-256 of the selector, which finds
    -- the row, and secret the SHA-256 of the secret, compared in constant time. A row is deleted
    -- when it is used, when the account's address changes, and once it has expired. email is the
    -- address the link was sent to.
    CREATE TABLE IF NOT EXISTS mail_tokens (
      id         TEXT PRIMARY KEY,
      secret     TEXT NOT NULL,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
      email      TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mail_tokens_user ON mail_tokens (user_id);

    -- Added 2026-12-07 (issue #287): how many photo ZIPs a person has started on a UTC day, which
    -- the daily cap reads. Their earlier days' rows are deleted at their next download. It goes
    -- with the account.
    CREATE TABLE IF NOT EXISTS export_days (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      utc_day TEXT NOT NULL,
      n       INTEGER NOT NULL,
      PRIMARY KEY (user_id, utc_day)
    );

    -- Added 2026-12-09 (issue #336): how many new names a person has tried in Settings on a UTC day,
    -- free or taken, which the daily cap on renames reads. Their earlier days' rows are deleted at
    -- their next try. It goes with the account.
    CREATE TABLE IF NOT EXISTS rename_days (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      utc_day TEXT NOT NULL,
      n       INTEGER NOT NULL,
      PRIMARY KEY (user_id, utc_day)
    );

    -- Added 2026-12-06 (issue #5): one row per UTC day, the day Resend counts its free allowance
    -- by: the reset emails and the other emails sent that day, which the daily cap reads, and how
    -- many times the email tick ran. The tick adds 1 to ticks every time, so it always writes
    -- (see "The email tick" in server/app.js). No person on it; earlier days are deleted.
    CREATE TABLE IF NOT EXISTS mail_days (
      day    TEXT PRIMARY KEY,
      reset  INTEGER NOT NULL DEFAULT 0,
      verify INTEGER NOT NULL DEFAULT 0,
      ticks  INTEGER NOT NULL DEFAULT 0
    );

    -- Added 2026-12-06 (issue #65): the free AI program's numbers, one row, edited on the admin
    -- screen and read at every use, so a change takes effect with no restart. The defaults are
    -- #65's: 10 seats of 10 AI uses a day, 3 free uses a UTC month for everyone else, a seat lapses
    -- after 30 days with no meal or weight saved, and a $100 monthly budget for the free uses.
    -- launched_at is when open sign-up first ran on this database (createApp): the program starts
    -- then, and every account but an admin's is given a seat. No person on it.
    CREATE TABLE IF NOT EXISTS ai_program (
      id           INTEGER PRIMARY KEY CHECK (id = 1),
      seat_count   INTEGER NOT NULL DEFAULT 10,
      seat_daily   INTEGER NOT NULL DEFAULT 10,
      free_monthly INTEGER NOT NULL DEFAULT 3,
      lapse_days   INTEGER NOT NULL DEFAULT 30,
      budget_cents INTEGER NOT NULL DEFAULT 10000,
      launched_at  TEXT
    );
    INSERT OR IGNORE INTO ai_program (id) VALUES (1);

    -- Added 2026-12-06 (issue #65): a seat in the free AI program, one row for each account that
    -- has ever held one. Times are UTC in the database's own format, from the server's clock. since
    -- is when it was given ('launch', from the 'line', or by an 'admin'); told is 1 once the person
    -- has closed the message that told them; warned_at is when the email that it is about to lapse
    -- was sent; lost_at is set once it is lost ('lapsed', or taken by an 'admin'), NULL while held.
    -- Given again, the row starts over. It goes with the account.
    CREATE TABLE IF NOT EXISTS seats (
      user_id   INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      since     TEXT NOT NULL,
      how       TEXT NOT NULL CHECK (how IN ('launch', 'line', 'admin')),
      told      INTEGER NOT NULL DEFAULT 0,
      warned_at TEXT,
      lost_at   TEXT,
      lost_how  TEXT CHECK (lost_how IN ('lapsed', 'admin'))
    );
  `);
  // Added 2026-11-29: what each AI call used. Older rows have none.
  addColumns(db, "ai_calls", [["model", "TEXT"], ["input_tokens", "INTEGER"], ["output_tokens", "INTEGER"]]);
  // Added 2026-11-30: what the calculated calorie plan needs. All empty until a person sets
  // a plan up; plan_start_day is what marks the plan as on.
  addColumns(db, "users", [
    ["sex", "TEXT"],
    ["birth_year", "INTEGER"], // a birth date until 2026-12-22 (keepBirthYears)
    ["height_in", "REAL"],
    ["activity", "REAL"],
    ["pace_pct", "REAL"],
    ["goal_weight_lb", "REAL"],
    ["plan_start_day", "TEXT"],
  ]);
  // Added 2026-12-02 (issue #85): the person's own daily protein goal, in grams. NULL means none was
  // chosen, and the goal is then worked out from the goal weight (proteinGoal in plan.js).
  addColumns(db, "users", [["protein_goal_g", "INTEGER"]]);
  // Added 2026-11-30: a waist size and the weight it fitted at, for the waist-size projection.
  addColumns(db, "users", [["waist_in", "REAL"], ["waist_weight_lb", "REAL"]]);
  // Added 2026-11-30: a shirt size and the weight it fitted at, for the shirt-size projection.
  addColumns(db, "users", [["shirt_size", "TEXT"], ["shirt_weight_lb", "REAL"]]);
  // Added 2026-11-30: the day to reach the goal weight by, when the person picked their pace
  // that way. pace_pct then holds the pace that was worked out from it.
  addColumns(db, "users", [["goal_day", "TEXT"]]);
  // Added 2026-11-30: what a food weighed, so a meal logged again can be scaled to a new
  // weight. Empty when nobody gave a weight, and on every row older than this.
  addColumns(db, "meal_items", [["grams", "REAL"]]);
  // Added 2026-11-30: roles. Everyone is a 'user' unless the host names them an admin.
  addColumns(db, "users", [["role", "TEXT NOT NULL DEFAULT 'user'"]]);
  // Added 2026-11-30: 1 on the extra calls a model comparison makes. They are recorded for
  // what they cost but do not count toward the person's daily cap.
  addColumns(db, "ai_calls", [["extra", "INTEGER"]]);
  // Added 2026-12-01: on a call that failed before the API answered, the Unix time (seconds, the
  // app's clock) it was given back at. Such a call does not count toward the daily cap.
  addColumns(db, "ai_calls", [["unanswered", "INTEGER"]]);
  // Added 2026-12-01: the Unix time (seconds, the app's clock) a call started, until it ends
  // without being answered or given back; NULL after. A call under way is counted with the
  // unanswered ones, because it may turn out to be one.
  addColumns(db, "ai_calls", [["started", "INTEGER"]]);
  // Added 2026-12-02: the weight in grams the person gave with the photo, NULL when none.
  addColumns(db, "comparisons", [["weight_g", "REAL"]]);
  // Added 2026-12-02 (issue #58): which ad link a new account came from ("example|spring|ad-a"),
  // NULL when it came with none. Set once, at sign-up (see signupTag in app-helpers.js).
  addColumns(db, "users", [["signup_tag", "TEXT"]]);
  // Added 2026-12-02 (issue #204): which part of the day an entry belongs to: breakfast, lunch,
  // dinner or snack, chosen on the phone (the server does not know the phone's local time). NULL
  // on every entry made before this, which Today shows as "Earlier entries".
  addColumns(db, "meals", [["slot", "TEXT CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack'))"]]);
  // Added 2026-12-06 (issue #5): an email address a password account gave, lower-cased, and the
  // UTC time it was confirmed by the link mailed to it; NULL until then. Optional: NULL on most rows.
  addColumns(db, "users", [["email", "TEXT"], ["email_verified_at", "TEXT"]]);
  // Added 2026-12-06 (issue #65): 1 on an account made by open sign-up, with no invite code, which
  // needs a confirmed email address or a linked Google account before it can use the AI; NULL on
  // one made with the invite code. (The consent to collect health data is in health_consents.)
  addColumns(db, "users", [["open_signup", "INTEGER"]]);
  // Added 2026-12-06 (issue #65): when the account last saved a meal (new or changed) or a weigh-in,
  // UTC in the database's own format, from the server's clock; NULL until it does. A seat lapses
  // after 30 days with none, and only an account that has saved one in 30 days joins the line.
  addColumns(db, "users", [["last_saved_at", "TEXT"]]);
  // Added 2026-12-23 (kindyj/snapandlog#93): Apple's refresh token for an Apple account, kept only to
  // revoke it when the account is deleted; it waits with a sign-up not finished yet. A credential: it
  // is never exported or logged, and it works only with the key in the app's settings
  // (makeAppleTokens in apple.js). NULL for Google, and for an Apple sign-in that brought no code.
  addColumns(db, "identities", [["refresh_token", "TEXT"]]);
  addColumns(db, "pending_signups", [["refresh_token", "TEXT"]]);
  // Added 2026-12-06 (issue #65): 1 on a call that is one of the free uses of an account without a
  // seat, once the program has started, and so draws on the monthly budget; NULL on every other.
  addColumns(db, "ai_calls", [["free", "INTEGER"]]);
  // Added 2026-12-07 (issue #65): on a free call, what it holds of the budget while its cost is not
  // known, in millionths of a US dollar: the most it could cost, from its AI function; 0 once known
  // to have no tokens (never sent, or answered with an error status). NULL on every other call.
  addColumns(db, "ai_calls", [["reserve_microusd", "INTEGER"]]);
  // Added 2026-12-07 (issue #65): on a free call that holds some of the budget, the Unix time
  // (seconds, the app's clock) it began; NULL once it holds nothing (its cost known, or its hold let
  // go) and on every other call. An admin may let go of a hold this old enough to be certainly over.
  addColumns(db, "ai_calls", [["held_at", "INTEGER"]]);
  // Added 2026-12-07 (issue #65): 1 on a call the API answered with token counts that cannot be
  // believed (not whole numbers from 0, or more than the call could cost at its most), so its
  // tokens stay NULL and a free one keeps its hold; NULL on every other call.
  addColumns(db, "ai_calls", [["usage_unreadable", "INTEGER"]]);
  // Added 2026-12-23: when an admin removed a person's label from what others are shown (UTC, the app's
  // clock); NULL on every other row. The row stays its person's own, and a later save of theirs over it
  // leaves this as it is, so the label is not shown to others again.
  addColumns(db, "products", [["unshared_at", "TEXT"]]);
  // After every column is added: the spend history is copied from them, and the rebuilt users
  // table has them all.
  let rebuilt;
  let writtenOver;
  try {
    makeAiSpend(db);
    // Added 2026-12-06 (issue #65): ai_spend.free, copied from the call's ai_calls.free with its
    // tokens, so the budget is counted from rows that outlive the account. Added 2026-12-07:
    // ai_spend.declined, 1 on a row for an attempt a model declined before a fallback model
    // answered the same call (usage.iterations), which has a row of its own; NULL on every other.
    // Added 2026-12-07: ai_spend.geo, where the answer said it ran (usage.inference_geo: "us" or
    // "global"), or NULL when it did not say; US-only inference costs 1.1 times as much.
    // The indexes serve the budget's two reads: what free uses cost, and the free calls that hold
    // some of it while their cost is not known.
    addColumns(db, "ai_spend", [["free", "INTEGER"], ["declined", "INTEGER"], ["geo", "TEXT"]]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS ai_spend_free_day ON ai_spend (utc_day) WHERE free = 1;
      CREATE INDEX IF NOT EXISTS ai_calls_free_held ON ai_calls (utc_day) WHERE free = 1 AND input_tokens IS NULL AND reserve_microusd > 0;
    `);
    rebuilt = useAutoincrementIds(db);
    // After the rebuild, so it is made once on the users table that stays. A confirmed address is
    // on one account only (Josh, 2026-12-06); an address waiting for its link may be on several.
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_email_confirmed ON users (email) WHERE email_verified_at IS NOT NULL");
    // A consent goes only with its account (the cascade runs after the users row is gone, so the
    // trigger lets it through), never on its own. After the rebuild, because a trigger that names
    // users makes the rebuild's RENAME fail ("error in trigger ...: no such table: main.users").
    db.exec(`CREATE TRIGGER IF NOT EXISTS health_consents_no_delete BEFORE DELETE ON health_consents
      WHEN EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id)
      BEGIN SELECT RAISE(ABORT, 'health_consents is only ever added to'); END`);
    // Every account deleted is queued to be recorded beside the backups (issue #258), whatever
    // deletes it: in the database, so the code before this queues it too after a rollback, and so
    // does scripts/redo-deletions.mjs in a backup being put back. After the rebuild, which keeps a
    // trigger on users but checks that users is in the shape it expects first.
    db.exec(`CREATE TRIGGER IF NOT EXISTS users_deleted AFTER DELETE ON users
      BEGIN INSERT INTO deletion_records (account_id, deleted_at) VALUES (OLD.id, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')); END`);
    // After the rebuild, which first makes sure users is in the shape expected.
    makeSignupDays(db);
    tagPhotos(db);
    keepOffApart(db);
    forgetGoogleEmails(db);
    writtenOver = keepBirthYears(db);
  } catch (err) {
    db.close();
    throw err;
  }
  // Once, after the rebuild: write the file over, so space freed before secure_delete was on
  // (an old photo replaced or deleted) is not left readable. Never stops the server. The same after
  // Google's addresses were blanked, by this start or by one stopped before it wrote the file over.
  if (writtenOver) db.exec("PRAGMA user_version = 0");
  else if (rebuilt || rewriteOwed(db)) rewriteFile(db);
  return db;
}

/**
 * Added 2026-12-01 (issue #32 finding 12): what each AI call cost, with no person on it, so the
 * totals survive an account being deleted (ai_calls goes with the account). One row per call
 * whose usage is known, written beside ai_calls; rows are only ever added. When the table is
 * first made, and only then, so nothing is ever counted twice, it is filled from the ai_calls
 * rows that have tokens, in the same transaction.
 */
function makeAiSpend(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_spend'").get()) return;
  db.exec("BEGIN");
  try {
    db.exec(`
    CREATE TABLE ai_spend (
      id            INTEGER PRIMARY KEY,
      utc_day       TEXT NOT NULL,
      model         TEXT,
      input_tokens  INTEGER,
      output_tokens INTEGER,
      extra         INTEGER
    );
    CREATE TRIGGER ai_spend_no_update BEFORE UPDATE ON ai_spend
      BEGIN SELECT RAISE(ABORT, 'ai_spend is only ever added to'); END;
    CREATE TRIGGER ai_spend_no_delete BEFORE DELETE ON ai_spend
      BEGIN SELECT RAISE(ABORT, 'ai_spend is only ever added to'); END;
    INSERT INTO ai_spend (utc_day, model, input_tokens, output_tokens, extra)
      SELECT utc_day, model, input_tokens, output_tokens, extra FROM ai_calls
       WHERE input_tokens IS NOT NULL OR output_tokens IS NOT NULL ORDER BY id;
    `);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Added 2026-12-01: how many accounts were made each UTC day, which the daily sign-up cap
 * reads. Not users.created_at: a deleted account's row is gone, so counting users would let
 * someone make an account, use it and delete it, again and again (seen in review: six accounts
 * in a day under a cap of two). A count per day, with no person on it. When the table is first
 * made, it is filled from users.created_at, so the day of the deploy is right. At every later
 * start a day's count is raised to the number of accounts that exist and were made that day, if
 * that is more (a rollback to code that knew nothing of the table made accounts it did not
 * count). It is only ever raised, so it counts nothing twice and a deletion takes nothing back.
 * Old days are kept: nothing reads them, and a row a day is about 365 small rows a year.
 */
function makeSignupDays(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'signup_days'").get()) {
    db.exec(`
      INSERT INTO signup_days (day, n) SELECT substr(created_at, 1, 10), COUNT(*) FROM users GROUP BY 1
      ON CONFLICT (day) DO UPDATE SET n = MAX(n, excluded.n)`);
    return;
  }
  db.exec("BEGIN");
  try {
    db.exec(`
    CREATE TABLE signup_days (
      day TEXT PRIMARY KEY,
      n   INTEGER NOT NULL
    );
    INSERT INTO signup_days (day, n) SELECT substr(created_at, 1, 10), COUNT(*) FROM users GROUP BY 1;
    `);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Added 2026-12-02 (issue #120, Josh's decision): Open Food Facts rows are kept in their own table,
 * apart from people's own entries, and a corrected row records where it began. In one transaction,
 * at every start:
 * - Every Open Food Facts catalogue row still in products is moved to off_products. The first time
 *   that is all of them. After that it finds only rows cached by code from before this, run on the
 *   database after a rollback, which knows nothing of off_products; where off_products already has
 *   the barcode, its row stands.
 * - The first time only, products gains `origin`: the food database ('off' or 'usda') a person's
 *   numbers began as, or NULL when they began with no database (a label, or another person's label
 *   corrected). A correction saved before this kept no record, so it is given the database of the
 *   shared row its barcode has, the row the product screen showed before anything else, or NULL
 *   when there is none (then it began as another person's label, or as a kept answer below).
 * - A person's row kept from a database's answer (issue #99, source 'off' or 'usda') with no origin
 *   gets its source: all of them the first time, after that only ones saved after a rollback.
 * - The trigger products_label_no_origin is made if it is not there: a label read is the person's
 *   own package, so a row a label is saved over loses its origin. The code before this saves a
 *   label over a correction or a kept answer without knowing origin is there, after a rollback or
 *   beside this during a deploy; the trigger lives in the database, so that code fires it too, as
 *   photo_tags_follow does for photos. A start could not put it right afterwards: once that code
 *   has corrected the label too, the row cannot be told from a correction of the database's numbers.
 */
function keepOffApart(db, log = console.log) {
  const addOrigin = !db.prepare("PRAGMA table_info(products)").all().some((c) => c.name === "origin");
  let moved;
  let marked = 0;
  db.exec("BEGIN");
  try {
    db.exec(`
      INSERT INTO off_products (barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, created_at)
        SELECT barcode, name, brand, kcal_100g, protein_100g, carbs_100g, fat_100g, serving_g, serving_text, unit, created_at
          FROM products WHERE user_id IS NULL AND source = 'off'
        ON CONFLICT (barcode) DO NOTHING`);
    moved = db.prepare("DELETE FROM products WHERE user_id IS NULL AND source = 'off'").run().changes;
    if (addOrigin) {
      db.exec(`
        ALTER TABLE products ADD COLUMN origin TEXT CHECK (origin IN ('off', 'usda'));
        UPDATE products SET origin = COALESCE(
            (SELECT 'off' FROM off_products o WHERE o.barcode = products.barcode),
            (SELECT c.source FROM products c WHERE c.barcode = products.barcode AND c.user_id IS NULL AND c.source = 'usda'))
          WHERE user_id IS NOT NULL AND source = 'edit';`);
      marked = db.prepare("SELECT COUNT(*) AS n FROM products WHERE source = 'edit' AND origin IS NOT NULL").get().n;
    }
    db.exec("UPDATE products SET origin = source WHERE user_id IS NOT NULL AND source IN ('off', 'usda') AND origin IS NULL");
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS products_label_no_origin AFTER UPDATE OF source ON products
        WHEN NEW.source = 'label' AND NEW.origin IS NOT NULL
      BEGIN UPDATE products SET origin = NULL WHERE id = NEW.id; END`);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite has already rolled back after some errors; the first error is the one to tell.
    }
    throw err;
  }
  if (moved) log(`Moved ${moved} Open Food Facts products from products to their own table, off_products (issue #120).`);
  if (marked) log(`Recorded that ${marked} corrections saved before began as a food database's product, the one their barcode has (issue #120).`);
}

/**
 * The app keeps no Google address: every linked Google account's identities.email,
 * and every half-finished Google sign-up's pending_signups.email, is blanked to ''. In one transaction;
 * a later start finds nothing to blank, unless the code before this wrote one during a deploy's
 * overlap. Apple's rows are left as they are. When a row was changed, the same start then writes the file
 * over once (VACUUM): in keepBirthYears, which is why this runs before it, or else at the end of openDb.
 */
function forgetGoogleEmails(db, log = console.log) {
  db.exec("BEGIN");
  try {
    const linked = db.prepare("UPDATE identities SET email = '' WHERE provider = 'google' AND email != ''").run().changes;
    const pending = db.prepare("UPDATE pending_signups SET email = '' WHERE provider = 'google' AND email != ''").run().changes;
    if (linked || pending) oweRewrite(db);
    db.exec("COMMIT");
    if (linked || pending) log(`Google addresses no longer kept: blanked on ${linked} linked accounts and ${pending} half-finished sign-ups.`);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Added 2026-12-22: the app keeps the year a person was born and never the date. A database that still
 * has users.birth_date (one made before, a backup of one put back, or one the code before this ran on
 * after a rollback, which adds the column again) is changed over in three steps, and the column goes
 * last, so that a start stopped between any two leaves it there and the next start carries on:
 * 1. In one transaction, each date's year is put in birth_year and the date is taken out. A date there
 *    was given after any birth_year beside it, so its year wins; a row with no date keeps its year.
 * 2. The file is written over (VACUUM): secure_delete zeroes the space a changed row frees, but a page
 *    SQLite has split can keep an old copy of a row in its unused part (seen with 3,000 accounts).
 *    When it fails, the empty column stays, and the next start tries again.
 * 3. The column is dropped.
 * With no such column nothing is done. Returns true when the file was written over.
 */
export function keepBirthYears(db, log = console.log) {
  if (!db.prepare("PRAGMA table_info(users)").all().some((c) => c.name === "birth_date")) return false;
  const { changes } = db
    .prepare("UPDATE users SET birth_year = CAST(substr(birth_date, 1, 4) AS INTEGER), birth_date = NULL WHERE birth_date IS NOT NULL")
    .run();
  if (changes) log(`Kept only the year of ${changes} birth dates.`);
  if (!vacuum(db, log)) return false;
  db.exec("ALTER TABLE users DROP COLUMN birth_date");
  return true;
}

/** The tag a photo is known by in its address: the first 16 characters of its SHA-256, in base64url. */
export const photoTag = (bytes) => crypto.createHash("sha256").update(bytes).digest("base64url").slice(0, 16);

/**
 * One person's photos, `n` and their `bytes`, whichever store holds each (issue #138), bound as
 * `{ user_id }`. A meal is counted once: by its blob's row when it has one, else by the bytes
 * of its thumb. A meal with both (a photo copied to Blob Storage that keeps its database copy) is
 * the same photo twice. Index-only reads: photo_blobs_user, and meals_user_photo with one probe
 * of photo_blobs per photo still in the database.
 *
 * A value used more than once is a named parameter bound by an object, never a numbered one:
 * node:sqlite before Node 22.20 skips a numbered parameter when binding by position, and
 * `engines` allows 22.13 (test/sql-parameters.test.js).
 */
export const PHOTO_TOTALS = `
  SELECT (SELECT COUNT(*) FROM photo_blobs WHERE user_id = :user_id) + d.n AS n,
         (SELECT COALESCE(SUM(bytes), 0) FROM photo_blobs WHERE user_id = :user_id) + d.bytes AS bytes
    FROM (SELECT COUNT(*) AS n, COALESCE(SUM(length(m.thumb)), 0) AS bytes FROM meals m
           WHERE m.user_id = :user_id AND length(m.thumb) > 0 AND NOT EXISTS (SELECT 1 FROM photo_blobs b WHERE b.meal_id = m.id)) d`;

/**
 * Tags every photo that has no tag yet: all of them the first time, none after. In batches of
 * `batchRows` meals, each read whole (no statement is left open) and written in one transaction,
 * so an account's 250 MB of photos is never all in memory at once.
 */
export function tagPhotos(db, batchRows = 100, log = console.log) {
  const started = Date.now();
  const untagged = db.prepare(
    `SELECT m.id, m.thumb FROM meals m
      WHERE m.id > ? AND length(m.thumb) > 0 AND NOT EXISTS (SELECT 1 FROM photo_tags t WHERE t.meal_id = m.id)
      ORDER BY m.id LIMIT ?`,
  );
  const tag = db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)");
  let after = 0;
  let done = 0;
  for (;;) {
    const rows = untagged.all(after, batchRows);
    if (!rows.length) break;
    db.exec("BEGIN");
    try {
      for (const { id, thumb } of rows) tag.run(id, photoTag(thumb));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    done += rows.length;
    after = rows[rows.length - 1].id;
  }
  if (done) log(`Tagged ${done} meal photos for their addresses in ${Date.now() - started} ms.`);
  return done;
}

/**
 * Writes the whole file over (VACUUM), so no deleted data is left in its free space. It keeps
 * the journal mode and the id counter. A failure is logged and the server starts anyway: the
 * file is as good as it was, only not scrubbed. Returns whether it was written over.
 */
export function vacuum(db, log = console.log) {
  try {
    const started = Date.now();
    db.exec("VACUUM");
    log(`Wrote the database file over (VACUUM) in ${Date.now() - started} ms, so nothing deleted before is left in it.`);
    return true;
  } catch (err) {
    log(`VACUUM failed, so the file's unused space may still hold deleted data: ${err.message}`);
    return false;
  }
}

// The file is owed a VACUUM while its user_version is 1. It is set in the transaction that takes the old
// values out of the rows, and cleared once the file has been written over, so a start stopped between the
// two, or a VACUUM that failed, leaves it set and the next start writes the file over. Nothing else in
// the app uses user_version.
export const oweRewrite = (db) => db.exec("PRAGMA user_version = 1");
const rewriteOwed = (db) => db.prepare("PRAGMA user_version").get().user_version === 1;

/** Writes the file over, and clears what was owed (oweRewrite) once that is done. */
export function rewriteFile(db, log = console.log) {
  if (vacuum(db, log)) db.exec("PRAGMA user_version = 0");
}

/**
 * Makes the accounts with these ids the admins, and everyone else an ordinary user. The
 * host's list is the whole truth: there is no way to become an admin from inside the app.
 * Ids, not names, because an id is never handed out twice (users is AUTOINCREMENT), so a
 * stranger signing up can never be given the id of an admin whose account was deleted.
 * Returns the ids that no account has, so the host can be warned.
 */
export function setAdmins(db, ids) {
  db.exec("UPDATE users SET role = 'user' WHERE role != 'user'");
  const promote = db.prepare("UPDATE users SET role = 'admin' WHERE id = ?");
  return ids.filter((id) => promote.run(id).changes === 0);
}

/**
 * Deletes an account and everything in it, in one transaction. Every table that holds the
 * person's rows follows the users row by its ON DELETE CASCADE (test/db.test.js checks that
 * no table is left out), except a half-finished Google or Apple sign-up, which has no user id and
 * is found by the person's account at that provider. Returns false when there was no such account. The app
 * uses it, and so does scripts/redo-deletions.mjs after a backup is put back. The trigger users_deleted
 * queues the deletion's record in deletion_records, in the same transaction (issue #258).
 */
export function deleteAccountRows(db, userId) {
  db.exec("BEGIN");
  try {
    db.prepare(
      `DELETE FROM pending_signups WHERE EXISTS (SELECT 1 FROM identities i
         WHERE i.user_id = ? AND i.provider = pending_signups.provider AND i.subject = pending_signups.subject)`,
    ).run(userId);
    const deleted = db.prepare("DELETE FROM users WHERE id = ?").run(userId).changes > 0;
    db.exec("COMMIT");
    return deleted;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite has already rolled back after some errors; the first error is the one to tell.
    }
    throw err;
  }
}

/** Makes sure no id up to `top` is handed out again: raises the users id counter to it if it is lower. */
export function raiseIdCounter(db, top) {
  if (!(top > 0)) return;
  if (!db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'users'").run(top).changes) {
    db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('users', ?)").run(top);
  }
}

// The users table as every database before 2026-12-01 has it: the first version's text, with
// the columns added since appended by ALTER TABLE. Only the id's definition is changed.
const PLAIN_ID = /^CREATE TABLE "?users"?(\s*\(\s*id\s+INTEGER\s+PRIMARY\s+KEY)(\s*,)/i;

/** The columns, indexes and triggers of `users`, to check that a rebuild kept every one of them. */
function usersShape(db) {
  const columns = db.prepare("PRAGMA table_info(users)").all();
  // By content, not name or order: an index made again can come back in another place in the list.
  const indexes = db.prepare("PRAGMA index_list(users)").all().map((i) => JSON.stringify({
    unique: i.unique, origin: i.origin, partial: i.partial,
    columns: db.prepare(`PRAGMA index_xinfo("${i.name}")`).all().map(({ name, desc, coll, key }) => ({ name, desc, coll, key })),
  })).sort();
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'users' ORDER BY name").all();
  return JSON.stringify({ columns, indexes, triggers });
}

/** Every foreign key in the database that points at users. */
function keysToUsers(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'users' ORDER BY name").all();
  return JSON.stringify(
    tables.flatMap(({ name }) =>
      db.prepare(`PRAGMA foreign_key_list("${name}")`).all()
        .filter((k) => k.table === "users")
        .map((k) => ({ child: name, from: k.from, to: k.to, on_delete: k.on_delete, on_update: k.on_update })),
    ),
  );
}

/**
 * How many rows each of the app's tables holds. SQLite's own tables are left out: the id
 * counter is checked on its own, and sqlite_stat1 (made by ANALYZE) loses the rows about users
 * when the old table is dropped, which is as it should be.
 */
function rowCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all();
  return JSON.stringify(tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]));
}

/**
 * Rebuilds users with AUTOINCREMENT, once, on a database made before 2026-12-01 (issue #82).
 * Without it SQLite gives the highest id out again once its account is deleted, and the next
 * person to sign up would inherit it, and with it anything keyed by id, such as ADMIN_USER_IDS.
 *
 * It follows SQLite's own procedure for changing a table (sqlite.org/lang_altertable.html,
 * section 8): foreign keys off, outside the transaction, because inside one the pragma does
 * nothing, and with them on DROP TABLE would first delete every user and so, by the cascades,
 * every meal, weigh-in and session; the new table made under another name, filled, the old one
 * dropped and the new one renamed into its place (never the old one renamed away, which would
 * point the other tables at it); then checked. Any check that fails rolls the rebuild back and
 * throws, so the server does not start on a database it could not rebuild. Returns true when
 * it rebuilt the table, false when there was nothing to do.
 */
function useAutoincrementIds(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (/\bAUTOINCREMENT\b/i.test(sql)) return false;
  // Not "nothing was changed": what openDb made before this (ai_spend, say) stays made.
  const leftAsIs = "The users table was not rebuilt, and no existing row was changed.";
  if (!PLAIN_ID.test(sql)) throw new Error(`The users table is not in the shape expected, so it was not rebuilt. ${leftAsIs} It is: ${sql}`);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'view'").get()) {
    throw new Error(`The database has a view, which the users rebuild does not expect. ${leftAsIs}`);
  }
  const shape = usersShape(db);
  const keys = keysToUsers(db);
  const counts = rowCounts(db);
  const columns = db.prepare("PRAGMA table_info(users)").all().map((c) => `"${c.name}"`).join(", ");
  // The indexes and triggers made on users by hand, which DROP TABLE takes with it. The one
  // on name comes from its UNIQUE and is made again by the new table's own text.
  const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'users' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all();

  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    try {
      db.exec(sql.replace(PLAIN_ID, "CREATE TABLE users_new$1 AUTOINCREMENT$2"));
      db.exec(`INSERT INTO users_new (${columns}) SELECT ${columns} FROM users`);
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users_new RENAME TO users");
      for (const extra of extras) db.exec(extra.sql);
      // SQLite raises the counter as rows are copied in; this is only in case it did not.
      const { top } = db.prepare("SELECT COALESCE(MAX(id), 0) AS top FROM users").get();
      raiseIdCounter(db, top);

      const broken = db.prepare("PRAGMA foreign_key_check").all();
      if (broken.length) throw new Error(`Rows whose owner is missing: ${JSON.stringify(broken.slice(0, 5))}`);
      if (usersShape(db) !== shape) throw new Error("The rebuilt users table lost a column, an index or a trigger.");
      if (keysToUsers(db) !== keys) throw new Error("The other tables' references to users changed.");
      if (rowCounts(db) !== counts) throw new Error("A table's row count changed.");
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users_new' OR sql LIKE '%users_new%'").get()) {
        throw new Error("Something still names users_new.");
      }
      const sequence = db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('users', 'users_new')").all();
      if (top > 0 && !(sequence.length === 1 && sequence[0].name === "users" && sequence[0].seq >= top)) {
        throw new Error(`The id counter is wrong: ${JSON.stringify(sequence)}`);
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // SQLite has already rolled back after some errors; the first error is the one to tell.
      }
      throw new Error(`Could not rebuild users so ids are never reused. ${leftAsIs} ${err.message}`);
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  console.log("Rebuilt the users table with AUTOINCREMENT, so no id is ever handed out twice (issue #82).");
  return true;
}

function addColumns(db, table, wanted) {
  const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  for (const [name, type] of wanted) {
    if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}
