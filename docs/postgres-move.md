# Moving the database to PostgreSQL

The plan for kindyj/snapandlog#155: where the code reaches the database, the pull requests in order, what changes in each SQL statement, and what must stay true while it happens. It was read from the code at commit `3d1b197`. Where the code has moved since, the code is right: run the searches below again before starting a slice.

This file is a plan, not a description of the running app. The last slice deletes it.

## What is settled, and what waits outside this repository

Settled on the issue:

- PostgreSQL 17 in Azure. This app has a database of its own and its own login. It never uses an administrator's login.
- Plain SQL with parameters, no ORM. Every row read back is parsed with zod. Every query is tested against a real database. Every transaction runs on one client and takes the app's advisory lock first.
- The interface becomes async one area at a time while the app still runs on SQLite, with every test passing at each step. Then PostgreSQL is switched in behind the same interface.
- PostgreSQL gets its own numbered migrations, starting at 1, and entry 1 is the whole current schema. The SQLite schema code stays as it is until it is deleted. Until then one test proves the two schemas match.
- With the database setting absent, the app uses SQLite. The setting is added only at the switch, after the data is copied and compared.
- A deploy that changes the PostgreSQL schema waits for no backup. The server's 35 days of point-in-time restore is the backup, and there is no nightly dump for now.
- Tests run on PGlite on a developer's machine and on the deploying PC, and on a real PostgreSQL in CI. A missing test database fails the run. No test is skipped or weakened.
- Existing tables keep their integer ids. Meal photos stay where they are.

Waiting, and not designed here:

| What | Needed by |
| --- | --- |
| The app standard's database layer: the interface, its PostgreSQL implementation, the migrations runner and the test database. It is here since kindyj/snapandlog#156, in `server/src/ports/postgres/` and `server/src/testing/` ("The app standard" in `docs/dependencies.md`). | Slice 1 needs the interface. Slices 18 and 19 need the rest. |
| Sign-in to the app's database from the app's own container. The database `snapandlog` and its two logins were made on 2026-12-30; only Top Up Jar's sign-in has been proved. | Slice 22 |

## 1. Where the code reaches the database

### The searches

Run from the repository's root. The counts below are of matching lines, comments included, at `3d1b197`.

```sh
# Statements, by file
grep -rcE "\.prepare\(" server scripts --include=*.js --include=*.mjs | grep -v ":0"
# Whole scripts of SQL, BEGIN and PRAGMA
grep -rnE "\.exec\(" server scripts --include=*.js --include=*.mjs
# Transactions
grep -rnE "transaction\(" server --include=*.js
# Who opens a database
grep -rnE "openDb\(|new DatabaseSync\(" server scripts
# Who is handed one (finds the modules with no statement of their own)
grep -rnwE "db" server --include=*.js
# Tests that open one
grep -rlE "openDb\(|new DatabaseSync\(" test
```

`.exec(` also finds regular expressions; read each line.

### Server modules

| File | `.prepare(` lines | What it does with the database |
| --- | --- | --- |
| `server/db.js` | 31 | `openDb` opens the file, sets the PRAGMAs, makes the schema and runs the start-time repairs. Also `setAdmins`, `deleteAccountRows`, `raiseIdCounter`, and the shared SQL text `PHOTO_TOTALS`. |
| `server/index.js` | 2 | Opens the database with `openDb`, then hands it to `setAdmins`, `makeBackups`, `makeDeletionRecords`, `dbSize` and `createApp`. Its own two statements, run when no photo store is set, count the photos kept only in Blob Storage and those waiting to be deleted from there. |
| `server/app.js` | 52 | `transaction()`, `publicUser` and `aiAllowance`, sign-up's checks and `makeAccount`, `deleteAccount`, link tokens, the email tick, seat warnings, half-finished sign-ups, the free AI program (seats, budget, launch, seat tick), `startAiCall` and `recordUsage`, `markSaved`, `saveUser`, `allWeights`, the error handler. Shared SQL text: `LINE`, `MAY_USE_AI`, `AI_COUNTS_SQL`. |
| `server/auth.js` | 8 | Sessions and the signed-in user: `startSession`, `endSession`, `endAllSessions`, `userById`, `currentUser`. Shared SQL text: `USER`. |
| `server/dbsize.js` | 1 | `dbSize`, and `makeSizeGuard`, which decides when the database is big or full. |
| `server/lookups.js` | 9 | `makeSavedLookups`: a person's recent food lookups. |
| `server/export.js` | 16 | `createExporter`: the data export, the photos ZIP and its daily count. |
| `server/photos.js` | 6 | `makePhotoCleaner`: the queue of photos to delete, and the sweep. |
| `server/photo-move.js` | 5 | `makePhotoMover`. Shared SQL text: `POINT_AT`. |
| `server/photo-clear.js` | 12 | `makePhotoClearer`, with a `transaction` of its own. |
| `server/backup.js` | 7 | `makeBackups` (the copy, SQLite only) and `makeDeletionRecords` (plain SQL). |
| `server/backup-check.js` | 1 | A worker thread. Opens the finished copy, never the live file, and checks it. |
| `server/account-routes.js` | 10 | Sign-up, sign-in, consent, name, account deletion. |
| `server/ai-routes.js` | 13 | Comparisons, the free AI program's admin routes, `GET /api/usage`. |
| `server/barcode-routes.js` | 26 | Products, the Open Food Facts cache, misses, reports, serving guesses. |
| `server/email-routes.js` | 14 | Password reset, confirming an address, the account's address. |
| `server/feedback-routes.js` | 6 | Feedback, its sweep, the sign-ups report. |
| `server/meal-routes.js` | 27 | The day's view, recent meals, saving, editing and deleting meals, photos. Shared SQL text: `OLDEST_PHOTOS`. |
| `server/plan-weight-routes.js` | 17 | Goals, the plan, weights, sizes, special dates. |
| `server/provider-routes.js` | 18 | Google and Apple sign-in, linking, unlinking. |
| `server/front-end-routes.js` | 0 | Calls `currentUser(db, …)` for `GET /admin.js`. |
| `server/export-routes.js` | 0 | Hands `db` to `createExporter`. |

Two more modules touch the edges and hold no `db`:

- `server/app-helpers.js` holds `WRITE_FAILED_CODES`, which are SQLite error numbers.
- `server/backup-requests.js` asks for a backup through the object `makeBackups` returns.

These server modules use no database at all: `analyze.js`, `apple.js`, `barcode.js`, `google.js`, `mail.js`, `mail-domain.js`, `origin.js`, `plan.js`, `shutdown.js`, `throttle.js`, `version.js`.

### Scripts

| File | `.prepare(` lines | What it does with the database |
| --- | --- | --- |
| `scripts/deploy.mjs` | 3 | Opens the downloaded copy read-only: the `users` table, `integrity_check`, `page_count`. It also asks the running app for a backup and reads `data/calories.db` through Kudu. |
| `scripts/deploy-rules.mjs` | 0 | `NO_GOING_BACK_PAST` names a word in `server/db.js`. |
| `scripts/redo-deletions.mjs` | 7 | Deletes accounts again in a backup before it is put back. Uses `openDb`, `deleteAccountRows` and `raiseIdCounter`. |
| `scripts/accuracy-pilot.mjs` | 2 | Reads a copy of the database, read-only. |

### How `db` travels

1. `server/index.js` calls `openDb` and passes the handle to `createApp({ db, … })`.
2. `createApp` puts it in `ctx`, and each `register<Area>(app, ctx)` takes it from there by name.
3. `createApp` also passes it to `makeSizeGuard`, `makePhotoCleaner`, `makePhotoMover` and `makePhotoClearer`, and to `deleteAccountRows` in `server/db.js`. `registerMeals` passes it to `makeSavedLookups`, and `registerExport` to `createExporter`.
4. Five functions in `server/auth.js` take it as an argument: `startSession`, `endSession`, `endAllSessions`, `userById` and `currentUser`. `createApp` and the routes call them. The file's other functions do not take it.
5. Other names in `ctx` run statements too, themselves or through what they call:
   - shared: `transaction`, `publicUser`, `markSaved`, `allWeights`, `refuseWhenFull`, `storage`, `photoCleaner`, `backupWarning`;
   - accounts: `checkSignupRoom`, `checkNameFree`, `makeAccount`, `finishSignup`, `findPending`, `findMailToken`, `signOutBrowser`, `deleteAccount`;
   - AI calls: `startAiCall`, `runAiCall`, `aiCall`, `extraAiCall`, `finish`, `giveBack`, `recordUsage`;
   - the free AI program: `program`, `heldSeat`, `giveSeat`, `tickSeats`, `seatTick`, `freeSpend`, `budgetWarning`.
6. `saveUser` in `ctx` runs nothing. It reads the row count of an update its caller ran. `LINE` and `MAY_USE_AI` are SQL text.

`createApp` does database work while it is being built: it measures the size, runs the launch transaction, runs `seatTick()` and `sweepFeedback()`, and prepares the statements of the photo cleaner, mover and clearer. That work cannot stay in a synchronous constructor.

### Tests and helpers

`grep -rlE "openDb\(|new DatabaseSync\(" test | wc -l` prints 52. In groups:

| Group | What it will need |
| --- | --- |
| The API tests (`api`, `auth`, `session`, `account-*`, `open-signup`, `signup-tag`, `google*`, `apple`, `app-token`, `email*`, `feedback`, `free-ai`, `aicap`, `lookups`, `log-again`, `slots`, `photo-cap`, `serving-*`, `off-products`, `store-barcode`, `label-report`, `outside-lookups`, `analyze`, `export-app`, `route-order`, `strict-context` and others). Most open `openDb(":memory:")` and seed or inspect rows with `db.prepare` directly. | One helper that gives a fresh, empty database on whichever engine the run uses, and async seeding through the interface. |
| `test/db.test.js` | Most of it tests SQLite itself (rebuilds, added columns, PRAGMAs, repairs) and goes with SQLite. What it says about data (a table is deleted with its account, the triggers) is written again for PostgreSQL in slice 18. |
| `test/dbsize.test.js`, `test/deletion-records.test.js`, `test/photo-store.test.js` | The measuring query and the `VACUUM INTO` parts are SQLite only. The `redo-deletions` tests are SQLite only until slice 22, which writes them for PostgreSQL. The rest runs on both. |
| `test/backup.test.js`, `test/backup-requests.test.js`, the copy checks in `test/deploy-flow.test.js` | SQLite only. They go in the removal slice. |
| `test/sql-parameters.test.js` | It checks SQLite parameter rules in the source. Slice 1 changes it to the new rule (section 3, "Parameters"). |
| `test/serve.js` | Holds `listenOn(app)`, which every test server goes through. It is where the async start is awaited. |

CI is `.github/workflows/test.yml`: `npm ci` and `npm test` on each Node version it lists, with a PostgreSQL 17 beside them, a job for lint, types and the race tests, and a job named `test` that passes only when all of them did.

## 2. The slices, in order

**The owner's answers of 2027-01-01,** in full on the issue:

- The building session runs the live copy and the switch unattended, at a quiet hour, only if a full rehearsal passed and every row matches. Otherwise the site stays on SQLite.
- After the switch a fault is repaired on PostgreSQL. Going back to SQLite is a last resort that needs the owner's word at the time and loses what was saved since. No copy back is built.
- The list of deleted accounts stays in its separate storage, and the step that deletes them again after a restore is rebuilt for PostgreSQL before the switch. The privacy policy's backup passages change with the switch to what is then true.

**Review bar for every slice.** Every slice from 1 to 23 touches the database or how it is reached. None is routine. Each gets an independent review of the whole diff by a reviewer who did not write it, the whole suite green in CI, and the suite run on Node 22.13 and 22.23 while SQLite is in use. A slice that changes a line of CLAUDE.md or a decision record gets two independent reviews. Each pull request names the read-then-write places it moved (section 4), and says for each that both halves are in one transaction.

What every feature slice (3 to 17) does, so it is said once:

- Every statement goes through the async interface and is awaited. The SQL is rewritten once, into the form that means the same on both engines (section 3).
- Every row is parsed with a zod schema kept beside the query.
- Each read-then-write place in section 4 for that area goes in one transaction.
- A value PostgreSQL does not accept is refused before it reaches the database, with a test, even when it is only looked up (section 3, "Values that are only looked up").
- The area's tests move to the async helper in the same pull request. No test is dropped.
- `test/route-order.json` does not change: no route is added, moved or removed.
- The area's doc and any line of CLAUDE.md the slice makes untrue change with it.

### Step A: the interface, still on SQLite

| # | Title | Files | What changes | Depends on |
| --- | --- | --- | --- | --- |
| 1 | The async interface over SQLite | new `server/db-sqlite.js` and its test, `server/index.js`, `server/app.js` (`ctx`), a new test helper, `test/sql-parameters.test.js` | The standard's interface, implemented over `node:sqlite`: query, transaction, named error kinds, `$1` parameters. It has the transaction rules of section 6, choice 1. `ctx` gains it beside `db`. No existing caller moves. | The standard's interface |
| 2 | Start-time work in an async start | `server/app.js`, `server/index.js`, `server/feedback-routes.js` (the sweep at start), `test/serve.js`, tests that build an app and send no request | The work `createApp` does on the database while it is built moves to one async start function. `index.js` and `listenOn` await it before listening. The layers of the router are still built synchronously. | 1 |
| 3 | Sessions, the signed-in user and the size guard | `server/auth.js`, `server/dbsize.js`, `server/app.js` (`publicUser`, `aiAllowance`, the sign-in check, `refuseWhenFull`, `storage`, the error handler), `server/app-helpers.js` (the error numbers the handler reads), `server/front-end-routes.js`, and the one-word `await` at each caller in the `*-routes.js` files | `currentUser`, `userById`, `startSession`, `endSession`, `endAllSessions`, `publicUser` and the guard become async. The error handler reads the interface's error kinds beside SQLite's codes. Helpers that synchronous transactions still call keep both forms (choice 3). | 2 |

Slice 3 is the widest, because every answer that carries a user goes through `publicUser`. If its diff is too big to review whole, split it: sessions and `currentUser` first, then `publicUser` and `aiAllowance`, then the size guard.

### Step B: the areas, one at a time, still on SQLite

| # | Title | Files | What changes | Depends on |
| --- | --- | --- | --- | --- |
| 4 | Feedback and the sign-ups report | `server/feedback-routes.js` | The four routes and the sweep. Small on purpose: it proves the pattern. | 3 |
| 5 | Plan, weights and special dates | `server/plan-weight-routes.js`, `server/app.js` (`allWeights`, `saveUser`, `markSaved`) | All its routes. `markSaved` gains its async form. | 4 |
| 6 | Recent food lookups | `server/lookups.js`, the lookup routes in `server/meal-routes.js` | The saved lookups. `markLogged` keeps both forms until slice 9. | 4 |
| 7 | Counting and recording AI calls | `server/app.js` (`startAiCall`, `checkAndCount`, `extraAiCall`, `finish`, `giveBack`, `release`, `recordUsage`, `runAiCall`), `server/ai-routes.js` (`saveComparison`, `GET /api/usage`) | A call is counted, then run, then recorded, each awaited. `startAiCall` asks `stopping` again inside its transaction, after the lock is held. | 4 |
| 8 | Reading meals | `server/meal-routes.js` (`loadMeals`, `withItems`, `GET /api/days/:day`, `GET /api/meals/recent`, the photo route) | The reads. A meal's items are read for the whole batch in one query. | 5, 6 |
| 9 | Saving, editing and deleting meals | `server/meal-routes.js` (the writes, `setPhoto`, `makePhotoRoom`, `checkNewMeal`, `checkEdit`) | The writes. The synchronous forms of `markSaved` and `markLogged` go. | 8 |
| 10 | The two downloads | `server/export.js`, `server/export-routes.js` | The paged reads, the photo list and the daily count. | 8 |
| 11 | Barcodes, labels and serving guesses | `server/barcode-routes.js` | Products, the caches, reports, guesses and the admin's labels. | 7, because the serving guess calls `startAiCall` itself |
| 12 | The free AI program | `server/app.js` (seats, budget, launch, `tickSeats`, `seatTick`), `server/ai-routes.js` (the admin routes) | The clock and the admin's routes. | 7 |
| 13 | Email: links, resets and the tick | `server/email-routes.js`, `server/app.js` (`mailTick`, `seatWarnings`, link tokens) | The routes and the tick, which gets a guard so that one run never overlaps the next. | 12 |
| 14 | Accounts | `server/account-routes.js`, `server/app.js` (`checkSignupRoom`, `checkNameFree`, `makeAccount`, `deleteAccount`), `server/db.js` (`deleteAccountRows`) and `scripts/redo-deletions.mjs`, which calls it | Sign-up, sign-in, consent, name and deletion. Every match on a name goes through one shared piece of SQL. | 13 |
| 15 | Google and Apple sign-in | `server/provider-routes.js`, `server/app.js` (`finishSignup`, `findPending`, `sweepPendingSignups`) | The callback, the app's routes, linking and unlinking. | 14 |
| 16 | Photo cleaner, mover and clearer | `server/photos.js`, `server/photo-move.js`, `server/photo-clear.js` | The three background workers. | 9 |
| 17 | The last callers, and the end of the synchronous handle | `server/backup.js` (`makeDeletionRecords`), `server/db.js` (`setAdmins`), `server/index.js` (its two photo counts too), `server/app-helpers.js`, `server/app.js` (`transaction()`, `ctx`) | The remaining callers move. `WRITE_FAILED_CODES` moves from `server/app-helpers.js` into `server/db-sqlite.js`. `transaction()` and the second forms of shared helpers are deleted. `db` leaves `ctx`. A test fails if a file other than the SQLite ones names `node:sqlite` or calls `.prepare(`. | 5 to 16 |

Slices 5, 6 and 7 do not depend on one another's code. They are still done one at a time, because all of them edit `server/app.js` or its tests.

### Step C: PostgreSQL behind the same interface

| # | Title | Files | What changes | Depends on |
| --- | --- | --- | --- | --- |
| 18 | The PostgreSQL schema, and a test that it matches | migration 1, the schema-match test, the data tests of `test/db.test.js` written again for PostgreSQL, `package.json`, `.github/workflows/test.yml` | The whole current schema as entry 1, with its triggers and indexes. The test reads both catalogs and compares tables, columns, nullability, keys, checks, unique indexes and delete rules. The differences it allows are a named list in the test. CI has its PostgreSQL 17 service already. | 1, and the standard's PostgreSQL implementation, migrations runner and test database |
| 19 | The app runs on PostgreSQL when the setting is there | `server/index.js`, `server/app.js` (the health route), `server/dbsize.js`, `server/shutdown.js`, the test helper, `test/route-order.json`, `.env.example`, CI | The setting picks the engine; absent means SQLite. The whole suite runs on PostgreSQL in CI, and on SQLite as well until the removal. On PostgreSQL the file backup, its warning and backup requests are off, while the deletion records and their own warning stay on (`server/index.js` joins the two warnings today), the size comes from PostgreSQL, and the pool is closed last at shutdown. The slice also adds a small health route, `GET /api/health`: it runs one statement and answers whether the database answered, and which engine it is. Today `/api/version` says which commit runs and reads no database. The new route changes `test/route-order.json`. The slice settles and tests what clears "full" on PostgreSQL (choice 11), and checks whether the test job's time limit in `.github/workflows/test.yml` (`timeout-minutes`) must be raised for two engines. | 17, 18 |
| 20 | Deploying an app that is on PostgreSQL | `scripts/deploy.mjs`, `scripts/deploy-rules.mjs`, their tests, `docs/deploy.md` | The script learns from the running app's health route which engine it is on. On PostgreSQL it asks for no backup and downloads no database file. On SQLite nothing changes. | 19 |
| 21 | The copy script | new `scripts/copy-to-postgres.mjs` and its test, `docs/postgres-move.md` | Copies a SQLite file into PostgreSQL and proves it. See "What the copy must do" below. Built and proved on made-up data only. | 18 |
| 22 | The live copy and the switch | a runbook in `docs/`, `scripts/redo-deletions.mjs` and its test, `docs/legal/` and the pages made from it | The exact commands, the rehearsal, what to check before and after, and how to go back. `redo-deletions.mjs` learns to delete accounts again in a restored PostgreSQL database, and to set the `users` sequence past every number in the list of deletions, as `raiseIdCounter` does today. The legal texts change in the same release as the switch. The building session runs the commands, under the owner's answers above. | 19, 20, 21, and sign-in proved from the app's container |

### Step D: the end of SQLite

| # | Title | Files | What changes | Depends on |
| --- | --- | --- | --- | --- |
| 23 | Remove SQLite | `server/db.js`, `server/db-sqlite.js`, the copy half of `server/backup.js`, `server/backup-check.js`, `server/backup-requests.js`, the SQLite half of `scripts/redo-deletions.mjs`, `scripts/copy-to-postgres.mjs`, the SQLite parts of `scripts/deploy.mjs` and `scripts/accuracy-pilot.mjs`, in `azure/backup-lifecycle.json` the prefix `backups/calories-` only, once the last database backup has expired (the role, the container, `BACKUP_CONTAINER_URL` and the prefix `backups/deleted-` stay, for the deletion records), their tests, `docs/backups.md`, `docs/limits-and-storage.md`, `docs/deploy.md`, `docs/hosting.md`, `README.md`, `.env.example`, CLAUDE.md, this file | SQLite, its file backup and their docs go, in a pull request of their own. If it is too big to review whole, code and tests go first and docs second. | 22, then 7 days live on PostgreSQL with no return to SQLite, and with the health route of slice 19 answering ok |

Before slice 23, search again for `sqlite`, `calories.db`, `SQLITE_JOURNAL` and `backup` across the whole repository.

### What the copy must do

- Open the SQLite file read-only, and never write to it. Refuse a file whose schema is not the one this commit's `openDb` makes, so the start-time repairs have already run on it.
- Copy every table in one PostgreSQL transaction, parents before children. Either all of it is there or none is.
- Run twice with the same result. It empties the tables it fills with one `TRUNCATE` in that same transaction. A `DELETE` would fire the row triggers: two tables refuse it, and `users_deleted` would write new records. `TRUNCATE` does not fire `ON DELETE` triggers.
- Refuse to empty a database that the app has already served from. The slice settles what it goes by.
- Check the stored type of every value before sending it, because SQLite columns do not enforce one (section 3, "Loose typing"). A value that does not fit stops the copy and names the table, column and row id. It is never rounded or dropped.
- Set each identity sequence. For `users`, `special_dates` and `food_lookups` the next id is taken from `sqlite_sequence`, not only from the highest id present, so that an id of something deleted is never given again. For the other tables it is past the highest id present.
- Prove itself, reading back from PostgreSQL: a count of every table, and a comparison of every row by its key, with photo bytes compared whole. It prints counts and keys, never a person's data.
- End with a non-zero exit if anything differs.

## 3. SQL that is SQLite's own, and the PostgreSQL form

"Both" means one text runs on either engine. It is written that way in the feature slice, so the statement is not touched again at the switch. The forms marked "both" for parameters, upserts, casts, `NULLS FIRST` and `IS DISTINCT FROM` were run on the SQLite inside Node 22.13.1 and 22.23.5.

### Inserts, upserts and ids

| SQLite today | Where | Form to use |
| --- | --- | --- |
| `INSERT OR IGNORE` | `server/db.js`: the `ai_program` row, and the trigger `photo_blobs_gone` | PostgreSQL schema only: `ON CONFLICT DO NOTHING`. |
| `INSERT OR REPLACE`, `REPLACE INTO` | Not used. Only comments name them, and the trigger `health_consents_no_replace` refuses them. | PostgreSQL has neither. The primary key refuses the second insert, so the trigger is a named difference in the schema-match test. |
| A bare column in an upsert's `DO UPDATE` (`n = n + 1 WHERE n < ?`, `reset = reset + excluded.reset`) | `makeAccount` (`signup_days`), `mailTick` (`mail_days`), `PUT /api/me/name` (`rename_days`), `takeDownload` (`export_days`), `makeSignupDays` | Both: name the table (`rename_days.n + 1`). Bare, PostgreSQL calls it ambiguous. |
| `ON CONFLICT (barcode, COALESCE(user_id, 0))` | `saveOwnProduct` in `server/barcode-routes.js` | Both: `ON CONFLICT (barcode, (COALESCE(user_id, 0)))`, with the unique index `products_barcode_user` on the same expression. |
| `lastInsertRowid` | `makeAccount`, `checkAndCount`, `extraAiCall` (`server/app.js`), `saveComparison`, `POST /api/meals`, `POST /api/special-dates` | Both: `RETURNING id`. |
| `.changes` | Throughout | The interface's row count. |
| `RETURNING` | `rename_days`, `export_days`, three statements in `server/lookups.js` | Both, unchanged. |
| `INTEGER PRIMARY KEY AUTOINCREMENT` | `users`, `special_dates`, `food_lookups` | `GENERATED BY DEFAULT AS IDENTITY`, which never gives an id again. "By default", because the copy brings its own ids. |
| `INTEGER PRIMARY KEY` as a row's own id | The other tables with an `id` | The same identity. SQLite could give the highest id again after a deletion; an identity does not. Nothing relies on an id coming back. |
| `INTEGER PRIMARY KEY` that is another table's id, or fixed | `photo_tags`, `photo_blobs`, `seats`, `ai_program` (`id` is 1) | A plain primary key, no identity. |
| `sqlite_sequence` | `raiseIdCounter` and the `users` rebuild in `server/db.js`, `scripts/redo-deletions.mjs` | `setval`, in the copy, and in the rebuilt `redo-deletions.mjs`: a restored database must never give a deleted account's number out again, because the list of deletions goes by number. The rest goes with SQLite. |
| `rowid` in `startSession` (keep the newest sessions) | `server/auth.js` | Both: keep the session just made by its hash, and of the others those with the latest `expires_at`. Every session gets the same length of life and none is extended, so that is the newest first. No new column. |
| `rowid` as the page cursor over `comparison_results` | `server/export.js` | Both: page by `(comparison_id, model)`, the table's key. |

### Dates and times

Times are stored as UTC text, mostly `YYYY-MM-DD HH:MM:SS`. They keep that form (choice 5).

| SQLite today | Where | Form to use |
| --- | --- | --- |
| `DEFAULT (datetime('now'))` | `users`, `meals`, `photo_deletes.queued_at`, `products`, `off_products`, `serving_guesses`, `comparisons`, `identities` | PostgreSQL schema: `to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')`. |
| `created_at > datetime('now', '-1 day')` | `checkNewMeal` in `server/meal-routes.js` | Both: the cut-off is worked out from the app's clock and passed as text. |
| `created_at = datetime('now')`, `queued_at = datetime('now')` | `remember` in `server/barcode-routes.js`, `toTheBack` in `server/photos.js` | Both: the time is passed as text. |
| `strftime('%Y-%m-%dT%H:%M:%SZ', 'now')` | Trigger `users_deleted` | `to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`. |
| `substr(created_at, 1, 10)`, `GROUP BY 1`, `utc_day LIKE '2026-12-%'` | The sign-ups report, `makeSignupDays`, `GET /api/usage` | Both, unchanged, because the times stay text. |

In PostgreSQL `now()` is the time the transaction started, not the time of the statement. No code reads two `now()` values and expects them to differ. New code takes its time from the app's clock.

### Text: case, order and matching

| SQLite today | Where | Form to use |
| --- | --- | --- |
| `name TEXT UNIQUE COLLATE NOCASE` | `users` in `server/db.js` | A unique index on `lower(name)`. The column is `COLLATE "C"`, where `lower()` changes only A to Z, as NOCASE does. |
| `WHERE name = ?` on `users`, which relies on NOCASE | `checkNameFree`, the made-up name check in `finishSignup`, `byName` at sign-in, the taken check in `PUT /api/me/name` | Not shared: `lower(name) = lower($1::text COLLATE "C")`, which uses the unique index. SQLite keeps `name = $1`, which uses its own. All four take the condition from one constant that the engine's file gives. |
| `LOWER(title) LIKE ? ESCAPE '\'` | `GET /api/meals/recent` | Both, unchanged, once the columns are `COLLATE "C"`. SQLite's `LIKE` ignores the case of A to Z and PostgreSQL's does not; both sides are already lower case here. |
| Text compared and ordered by its bytes | Every `ORDER BY` and cursor on a day, a time or a name | `COLLATE "C"` on every text column of the PostgreSQL schema. |
| NULL sorts first going up and last going down | `ORDER BY n DESC, signup_tag` in the sign-ups report | Both: `NULLS FIRST` written out. PostgreSQL's default is the other way round. Any other `ORDER BY` on a column that can be NULL gets the same. |

### Expressions and types

| SQLite today | Where | Form to use |
| --- | --- | --- |
| `MAX(a, b)` with two arguments | `programReport` (`server/ai-routes.js`), `seatWarnings`, `heldSeat`, `tickSeats` (`server/app.js`); `makeSignupDays`, `raiseIdCounter` (`server/db.js`, SQLite only) | Both: `CASE WHEN a >= b THEN a ELSE b END`. PostgreSQL's `GREATEST` is not in SQLite, and it treats NULL differently. The arguments here are never NULL. |
| `x IS 1` | `MAY_USE_AI` in `server/app.js` | Both: `x IS NOT DISTINCT FROM 1`. |
| `x IS NOT ?` | The consent insert in `server/account-routes.js` | Both: `x IS DISTINCT FROM $n`. |
| A comparison as a column (`has_password`, `has_photo`, `may_use_ai`) | `USER` (`server/auth.js`), `server/export.js`, `server/ai-routes.js` | Both. SQLite answers 0 or 1 and PostgreSQL true or false; the row's zod schema turns either into a boolean. `has_photo` can also be NULL on both engines, for a meal with no photo of either kind. Its schema allows that and reads it as no photo. |
| A parameter in the select list of `INSERT … SELECT` | `writePhotoParts` and the copy of a photo in `POST /api/meals`, `POINT_AT`, the launch's seats, the consent | Both: `CAST($1 AS BIGINT)` or `CAST($1 AS TEXT)`. PostgreSQL cannot always work out the type. |
| `INTEGER` | Ids, counts, times in seconds and in milliseconds (`outside_misses.checked_at`) | `BIGINT`. SQLite integers have 64 bits, and two cursors start at `Number.MAX_SAFE_INTEGER`. |
| `TEXT PRIMARY KEY` with no `NOT NULL`, which SQLite lets hold NULL | `sessions`, `outside_misses`, `pending_signups`, `mail_tokens`, `mail_days`, `signup_days` | A PostgreSQL primary key is never NULL. A named difference in the schema-match test. |
| Flags kept as 0 and 1 | `special_dates.yearly`, `food_lookups.logged`, `seats.told`, `ai_calls.free`, `users.open_signup` and others | They stay integers (choice 6). |
| `REAL` | Weights, nutrition numbers, plan numbers | `DOUBLE PRECISION`. PostgreSQL's own `REAL` keeps half the precision. |
| `BLOB`, and `length()` of one | `meals.thumb`, `PHOTO_TOTALS`, `OLDEST_PHOTOS`, `server/export.js`, the index `meals_user_photo` | `BYTEA`. `length()` counts bytes on both. The driver may return a `Buffer` where `node:sqlite` returns a `Uint8Array`; the interface settles on one. |
| `COUNT` and `SUM` | Throughout | PostgreSQL answers `bigint` or `numeric`, which drivers often return as text. The interface or the row's schema makes them numbers, and refuses one past the safe range. |
| `setReadBigInts` | `readsBig` in `server/export.js` | Goes in slice 10. The safe-range rule above replaces it. |

**Loose typing.** SQLite stores what it is given: an `INTEGER` column keeps 1.5 as it is, and a `TEXT` column turns the number 5 into `'5'`. PostgreSQL refuses or converts. So each write passes a value already of the column's type, which the request's zod schema checks, and the copy checks every stored value. PostgreSQL text also cannot hold the character with code zero; each slice makes sure the free text its area saves cannot hold one.

**Values that are only looked up.** SQLite finds nothing for a value no row could hold. PostgreSQL answers the same value with an error. So each slice checks such a value first and gives the answer it gives today for "not found". The cases known now:

- An id from an address must fit in 64 bits, and the check is `Number.isSafeInteger`. `ownMealId` in `server/meal-routes.js` checks `Number.isInteger` today (slices 8 and 9), and so does `lookupId` there (slice 6).
- A name that is looked up at sign-in must not hold the character with code zero (slice 14).

**JSON.** No SQL uses `json_extract` or any other JSON function. `food_lookups.answer` and `comparison_results.estimate` are text that JavaScript parses. They stay text.

**Already the same on both:** `COUNT(*) FILTER (WHERE …)`, row comparisons such as `(m.day, m.id) < ($1, $2)`, partial indexes, `ON DELETE CASCADE`, `GROUP BY` a primary key, `CASE`, `COALESCE`, `LIMIT … OFFSET`.

### Parameters

- Today: `?` by position, and names (`:user_id`, `:keep_id`, `:name`, `:bytes`, `:meal_id`, `:v`) in `PHOTO_TOTALS`, `OLDEST_PHOTOS` and `POINT_AT`.
- To use: `$1`, `$2` everywhere, and the same number again for a value used twice. PostgreSQL takes it as it is. SQLite reads `$1` as a parameter's name, so `server/db-sqlite.js` binds an object of names. That works on Node 22.13, where numbered `?1` parameters do not bind by position.
- Lists built from question marks (`marks()` in `server/export.js`, the sweep in `server/photos.js`, the words in `GET /api/meals/recent`) are built from numbers instead, by one helper.
- `test/sql-parameters.test.js` changes in slice 1 to allow `$n`. Its ban on `?1` stays until SQLite goes.

### Statements about the database itself

| SQLite today | Where | On PostgreSQL |
| --- | --- | --- |
| `PRAGMA busy_timeout`, `journal_mode` | `openDb` | Nothing. The interface's lock and time limits take their place. |
| `PRAGMA foreign_keys` | `openDb`, the `users` rebuild | Always on. |
| `PRAGMA secure_delete`, `VACUUM` | `openDb`, `vacuum` in `server/db.js`, `scripts/redo-deletions.mjs` | No equivalent in the app. The docs that describe it change in slice 23. |
| `PRAGMA table_info`, `index_list`, `index_xinfo`, `foreign_key_list`, `foreign_key_check`, and `sqlite_master` | `server/db.js`, `scripts/redo-deletions.mjs` | Goes. The schema-match test reads PostgreSQL's catalogs. |
| `pragma_page_count()`, `pragma_freelist_count()`, `pragma_page_size()` | `dbSize` in `server/dbsize.js` | `pg_database_size(current_database())`. It does not fall as soon as rows are deleted, as the count of used pages does. |
| `PRAGMA integrity_check`, `page_count` | `server/backup-check.js`, `scripts/deploy.mjs`, `scripts/redo-deletions.mjs` | Goes with the file backup. |
| `sqlite.backup()`, `VACUUM INTO`, `PRAGMA synchronous` | `server/backup.js` | Goes. Point-in-time restore is the backup. |
| `BEGIN IMMEDIATE` | `seatTick`, the launch, `startAiCall`, three admin routes in `server/ai-routes.js`, `server/photo-clear.js` | `BEGIN`, then the app's advisory lock as the first statement. Every transaction does this, not only these. |
| `ALTER TABLE` through `addColumns`, and the start-time repairs | `server/db.js` | Numbered migrations. The repairs are not carried over (choice 9). |

### Triggers

Each becomes a function in PostgreSQL's own language and a trigger that calls it.

| Trigger | What changes |
| --- | --- |
| `photo_tags_follow`, `photo_blobs_follow` | `AFTER UPDATE OF thumb` means the same: it fires when the statement names the column. |
| `photo_blobs_gone` | PostgreSQL does not allow a subquery in `WHEN`, so the `NOT EXISTS` moves into the function. |
| `health_consents_no_update`, `health_consents_no_delete`, `ai_spend_no_update`, `ai_spend_no_delete` | `RAISE(ABORT, …)` becomes `RAISE EXCEPTION`. `health_consents_no_delete` must still let the account's own cascade through; a test proves it. |
| `health_consents_no_replace` | Not carried over (see "Inserts, upserts and ids"). |
| `users_deleted` | The time's format, above. |
| `products_label_no_origin` | A `BEFORE UPDATE OF source` trigger that sets `NEW.origin` to NULL, in place of a second update. |

### Errors

The interface gives each error a kind, so no route reads an engine's code.

| SQLite today | Where | PostgreSQL's code |
| --- | --- | --- |
| `UNIQUE constraint failed: users.name`, `users.email` | The error handler in `server/app.js` | `23505`, with the constraint's name |
| `FOREIGN KEY constraint failed` | The error handler | `23503` |
| Error 5, busy | `startAiCall`; `server/backup.js` | `55P03`, a lock not granted in time, or `57014`, a time limit on the statement |
| Error 13, disk full | The error handler; `diskRefused` in `server/export.js` | `53100` |
| `WRITE_FAILED_CODES`, error 10 | The error handler; `diskRefused` | `58030`, or a lost connection (class `08`) |

**One rule comes with PostgreSQL:** after a statement fails, the rest of its transaction fails too. So no code catches a database error inside a transaction and carries on. It lets the error out and the whole transaction is rolled back.

## 4. What must stay true: reads and writes that belong together

Today a handler's statements run in one synchronous stretch, and nothing else runs in between. Once each statement is awaited, that is no longer given. It has to be written down as a transaction. In every row below, **this read and this write go inside one transaction**, which takes the app's lock first. Every check named is made inside it, not only before it.

A lone statement that reads a condition and writes on it runs inside a locked transaction too. On PostgreSQL its read sees only what was committed when the statement began. A lone write runs in one as well, even when it depends on nothing it reads: the lock holds back only those who also take it, so a write outside it could commit between two reads of a locked transaction (choice 8).

### Accounts and sessions

| File and function | Read | Written |
| --- | --- | --- |
| `server/app.js` `checkSignupRoom`, `checkNameFree`, `makeAccount`; `POST /api/register` | The day's sign-ups, the size, whether the name is free | The account, its day's count, its consent, its address |
| `server/app.js` `finishSignup` | The half-finished sign-up, whether the Google or Apple identity is known, whether the name is free | The account, its identity; the half-finished sign-up is deleted |
| `server/auth.js` `startSession` | Which sessions are the newest | The old session, the expired ones and the surplus are deleted; the new one is added |
| `POST /api/login` | The account is still there and its password is the one checked | The session. The new hash is written only where the old one still stands, as now: one statement, in a locked transaction of its own. |
| `PUT /api/me/name` | The day's count of tries, whether the name is taken | The count, the name |
| `POST /api/me/consent` | The newest consent's version | The new consent. It stays one statement, run inside a locked transaction. |
| `DELETE /api/me`, `deleteAccount`, `deleteAccountRows` | The role, the Apple link | The account and everything that goes with it |

Two answers must not undo what was written before them. The count of tries at a name is kept when the name turns out to be taken, and `POST /api/email/verify` deletes the link when the address is already confirmed elsewhere. In both, "taken" is an answer the transaction returns, not an error thrown inside it.

`deleteAccountRows` opens a transaction of its own today. It takes its caller's client instead, so that the role is read in the same one.

### Email

| File and function | Read | Written |
| --- | --- | --- |
| `POST /api/password/reset` | The link's token, whether the account can be reset | The password; the account's reset links and sessions are deleted |
| `POST /api/email/verify` | The token, the account, whether another account has confirmed the address | The confirmation, the tokens |
| `PUT /api/me/email`, `DELETE /api/me/email` | The account and its present address | The address, the tokens |
| `server/app.js` `mailTick` | The day's counts, each ask's account, its newest token | The tokens, the counts. The emails are sent after the commit, as now. |
| `server/app.js` `seatWarnings` | Which seats are due a warning | `warned_at`, later, once the email is sent. The network call stays outside, and the later update still asks that the seat is held, as now: one statement, in a locked transaction of its own. |

### Google and Apple

| File and function | Read | Written |
| --- | --- | --- |
| `GET /auth/google/callback` | Who owns the identity, whether the signed-in account has a link | The link, or the identity's address and a session, or a half-finished sign-up |
| `POST /api/apple/signin`, `POST /api/google/signin` | Who owns the identity | Its address and a session, or a half-finished sign-up |
| `POST /api/me/google` | Who owns the identity, the account's present link | The link |
| `DELETE /api/me/google` | Whether the account has another way to sign in | The link is deleted |
| The delete routes and the delete half of the callback | Who owns the identity, the role | The account is deleted |

The call to Google or Apple comes first, outside. The account is read inside the transaction, after it.

### Meals, photos and lookups

| File and function | Read | Written |
| --- | --- | --- |
| `POST /api/meals` | `checkNewMeal`'s counts, the size, the meal whose photo is used again, the comparison, the photo totals | The meal, its photo, its items, the comparison's choice, the lookup's mark, `last_saved_at`; the oldest photos are taken off |
| `PUT /api/meals/:id` | The meal is this person's, `checkEdit`'s counts, the size | The meal, its photo, its items, `last_saved_at` |
| `DELETE /api/meals/:id` | The meal is this person's | The meal is deleted. The person's id is in the `DELETE` too. |
| `server/lookups.js` `reuse`, `use` | The saved lookup | It goes to the top |
| `server/lookups.js` `save` | The size, the lookups past the limit | The lookup; the oldest are deleted |
| `server/lookups.js` `text`, then `replace` | The lookup's text, before the AI is asked; then the next place at the top | The new answer at that place, only if the lookup is still there: one statement, in a locked transaction. The AI call stays outside. |
| `server/export.js` `takeDownload` | The day's count | The count, and older days are deleted |
| `server/export.js` `giveBackDownload` | The day's count | One taken off it; the row is deleted once it is at none |

### Plan, weights and dates

| File and function | Read | Written |
| --- | --- | --- |
| `PUT /api/weights/:day` | Whether the day has one, the count, the size | The weigh-in, `last_saved_at` |
| `POST /api/special-dates` | The count, the size | The date |
| `PUT /api/plan` | The weights the plan starts from | The plan |
| `PUT` and `DELETE /api/special-dates/:id` | After no row changed: whether the account is still there | Nothing. The read only picks the answer. |

### Barcodes

| File and function | Read | Written |
| --- | --- | --- |
| `saveOwnProduct`, with `correctionOrigin` and `ownProduct` before it | The person's own row, the shared row it corrects, the count, the size | The person's row; its serving guess is deleted |
| `POST …/report` | The label, whether it was reported already, the counts, the size | The report |
| `GET /api/foods/barcode/:code` | The shared row, after the outside answer has come | The cache row, or a serving size filled in where there is none |
| `rememberMiss` | Nothing | The misses past their time are deleted and the new one is added, together |
| `POST …/serving-guess` | The person's guesses today, the guesses kept, the size | The AI call's row, in `startAiCall`'s own transaction. The AI call stays outside, and the guess is written after it. |
| `DELETE /api/admin/labels/:id` | The label | The label's mark, its reports. One transaction already. |

### AI calls and the free AI program

| File and function | Read | Written |
| --- | --- | --- |
| `startAiCall`, `checkAndCount` | Whether the server is stopping (`stopping`, in memory), asked again once the lock is held, since a stop can begin during the wait; the day's calls, the program, the seat, the month's uses, the budget held and spent | The call's row |
| `extraAiCall` | Nothing | The row of a comparison's other call |
| `finish`, `giveBack`, `release` | Whether the call's row has tokens or was given back already | The call's end, its place given back, or its hold let go: one statement each, in a locked transaction |
| `recordUsage` | Nothing | The tokens on the call's row are one statement. Its rows in `ai_spend` are one transaction after it, and stay apart from it: when they fail, that is logged, and a free call is also counted in memory, as now. |
| `tickSeats`, `seatTick`, the launch | The program, the seats held, the line | Seats lapsed and given |
| `PUT /api/admin/program`, `POST /api/admin/seats/:id`, `POST /api/admin/held/release` | The program, the account, what is held | The numbers, the seat, the release. One transaction each already. |
| `DELETE /api/admin/seats/:id` | The seat | The seat is taken, then the seat tick runs in the same transaction |
| `saveComparison` | Nothing | The comparison and its results together |

### Feedback, background work and start

| File and function | Read | Written |
| --- | --- | --- |
| `POST /api/feedback` | The counts, the size | The message |
| `server/photo-clear.js` | The photo is unchanged since its blob was compared | The database's copy is cleared, or the row dropped |
| `server/photo-move.js` `POINT_AT` | The meal still has the photo that was copied | The blob's row. It stays one statement, run inside a locked transaction. |
| `server/photos.js` `drain`, `sweep` | No meal points to the name | Where a meal does point to it, `drain` deletes the queue's row in the same transaction as the read, and `sweep` skips the name and deletes nothing. Where none does, the row is deleted after the blob is removed, and that network call stays outside. It holds because a name no meal points to is never pointed to again. |
| `makeDeletionRecords` in `server/backup.js` | The oldest record | After it is stored: that exact row is deleted, in a locked transaction. The network call stays outside. |
| `setAdmins` in `server/db.js` | Nothing | Both updates together |

### Code that relies on synchronous calls in other ways

- **"Never a database statement open across an `await`."** Kept, with a wider meaning: never a transaction open across anything but its own statements. No network call, no hashing, no timer and no file inside one. The export's reads stay whole batches.
- **`transaction(fn)` in `server/app.js`** runs one synchronous function on the shared handle. The async form passes the transaction's client to its callback, and every helper called inside takes that client: `markSaved`, `lookups.markLogged`, the size guard, the session functions, `setPhoto`, `makePhotoRoom`, `resetMail`, `confirmMail` and `seatWarnings` in the email tick, and `makeAccount`'s `more(id)`. A helper that used the pool instead would wait for a second connection and see none of the transaction's changes.
- **Cookies, answers, log lines and emails come after the commit.** `startSession`, `endAllSessions` and `signOutBrowser` set cookies beside their statements today. Their database half runs inside the transaction and their cookie half after it, so a rolled-back transaction leaves no trace in the answer.
- **Counts and places kept in memory** are checked and changed with no `await` in between today. A database read that sits between the check and the change moves to before the check or after the change, so the two stay one synchronous step. The places are: the visitor's sign-ups in `POST /api/register` and `finishSignup`; the turn to hash a password, with `checkNameFree` in the middle; the asks for email; `outsideRefusal`, `rememberedMiss` and `outsideReserve` in the barcode route; the set of guesses under way; the exports under way.
- **AI calls under way.** `inFlight` is filled straight after `startAiCall` commits, and `heldOver` and the budget read it. The entry is made inside the transaction, once the row's id is known, and taken out if the transaction fails.
- **`runAiCall` ends a call in `finally`.** The end comes after the awaited writes, so that a stop waits for the record too (`server/shutdown.js`, `stopAiCalls`). The pool closes after that.
- **`publicUser` reads the database** through `aiAllowance`. So does `backupWarning`, through the deletion records. Every answer that carries them is built with `await`.
- **Answers made of several reads** (`GET /api/days/:day`, `GET /api/admin/program`) see one moment today. Where the parts must agree, they are read in one statement, or in one transaction, which holds the lock like every other (choice 8).
- **Timers.** The email tick, the seat tick, the feedback sweep and the sweep of half-finished sign-ups are each one synchronous call today. Each gets a guard: if a run is still going, the next is skipped. The email tick's own counts in memory are changed in one step after its commit, as now. `stopMail` and `stopSeats` also wait for a run under way.
- **The backup** copies in steps on the app's own connection, with requests served in between. A transaction left open would hold it up. The rule in choice 1 keeps each one inside a single turn while SQLite is in use.
- **The copy-check worker** opens only the finished copy, on its own thread. Nothing changes until it is removed.
- **The size guard** measures and answers in the same step as the write it guards. Once async, it measures through the transaction's client.
- **A deploy's overlap.** Two copies of the app can run for a short time. `BEGIN IMMEDIATE` covers that today and the advisory lock covers it on PostgreSQL. A guard in memory covers one process only and never stands in for the lock.

## 5. PostgreSQL or TypeScript first, by area

kindyj/snapandlog#152 converts the server to TypeScript, one area at a time. An area is never open in both moves at once.

| Area | First | Reason |
| --- | --- | --- |
| Sessions, the signed-in user, `server/app.js`'s shared parts | PostgreSQL | Every signature here becomes async; types written before that would be written twice. |
| Feedback and sign-ups report | PostgreSQL | It is the first area to prove the pattern, and must not wait for the TypeScript tooling. |
| Plan, weights, special dates | PostgreSQL | Each query and its row type are rewritten once, and the zod row schemas then give TypeScript its types. |
| Food lookups | PostgreSQL | `makeSavedLookups` changes its whole interface to async. |
| Barcodes | PostgreSQL | It has among the most statements of any area, and all of them change. |
| Meals and photos | PostgreSQL | The transaction's client becomes an argument of most of its helpers. |
| Export | PostgreSQL | Its paging and number handling are SQLite's own today and are replaced. |
| AI calls and the free AI program | PostgreSQL | The order of count, call and record is settled by the async change. |
| Email | PostgreSQL | The tick is restructured around one transaction. |
| Accounts | PostgreSQL | Name matching and the sign-up transaction both change. |
| Google and Apple routes | PostgreSQL | They call the account and session functions, so they follow them. |
| `server/db.js`, `server/backup.js`'s copy, `server/backup-check.js`, `server/backup-requests.js` | PostgreSQL, and never TypeScript | They are deleted. The PostgreSQL migrations take the place of the numbered list that kindyj/snapandlog#152 plans for `server/db.js`. |
| `server/dbsize.js`, `server/photos.js`, `server/photo-move.js`, `server/photo-clear.js` | PostgreSQL | Their statements and their timing change in slices 3 and 16. |
| `analyze.js`, `apple.js`, `barcode.js`, `google.js`, `mail.js`, `mail-domain.js`, `origin.js`, `plan.js`, `throttle.js`, `version.js` in `server/` | Either | They use no database, so neither move touches the other's lines. |
| `server/front-end-routes.js`, `server/export-routes.js`, `server/shutdown.js`, `server/index.js`, `server/app-helpers.js` | PostgreSQL | Small, but slices 2, 3, 10, 17 and 19 edit them. |
| Workspaces and tooling (step 2 of kindyj/snapandlog#152) | Either, between two slices | It moves files without changing them; landing it while a slice is open would make that slice conflict everywhere. |

An area may go to TypeScript once its slice has merged and no open slice edits its file. It need not wait for the switch. `server/app.js` is edited until slice 17, so it goes last.

## 6. Choices this plan makes

1. **While SQLite is in use, a transaction gets a turn of the event loop to itself.** `server/db-sqlite.js` queues transactions and starts each one from `setImmediate`. Its callback awaits nothing but the transaction's own statements, so it runs from BEGIN to COMMIT before anything else can. There is only one SQLite connection, and otherwise a statement from another request could land inside an open transaction. If the old synchronous handle or the plain query function is used while a transaction is open, the adapter throws. If a transaction is still open at the next turn, it is rolled back and fails, so a callback that awaits something else is caught by its first test.
2. **The transaction's client is passed as an argument, never found through hidden context.** A reviewer can then see in the code which statements are inside.
3. **A shared helper that synchronous code still calls keeps both forms for a time.** The last slice that needs the old form deletes it. This lets one area move without all of them moving.
4. **SQL is written once, in the form both engines run.** The switch then changes no feature code, and each statement is reviewed once, with its area's tests. What cannot be shared is the schema, the size measurement and the match on a name. Those come from the engine's own file.
5. **Days and times stay text in their present formats.** Cursors, exports and the apps read these strings. Changing the type would be a second change inside the move, and the comparison after the copy is exact when the text is the same.
6. **Flags stay 0 and 1.** One SQL text then works on both engines, and the copy compares like with like. A later migration can change them.
7. **Every text column is `COLLATE "C"`, and names are unique by `lower(name)`.** That keeps today's order and today's idea of "the same name" exactly, whatever locale the server was made with.
8. **One advisory lock for the whole app, taken first in every transaction, read-only ones too, and every write runs in a transaction, a lone one too.** This is settled on the issue. It keeps one writer at a time, which is what the code relies on today. At PostgreSQL's default level two `SELECT`s in one transaction can see different data (its version 17 manual, section 13.2.1), so several reads see one moment only while the transaction holds the lock. Finer locks can come later, where a measurement asks for them. The lock is for the length of the transaction, so it goes with a lost connection. Transactions run at PostgreSQL's default level, where each statement after the lock sees what the last writer committed.
9. **The start-time repairs in `server/db.js` are not carried over.** The copy takes only a database that has already been through them.
10. **The choice of engine is one setting, read once at start.** If it is set and PostgreSQL cannot be reached, the app does not start. It never falls back to SQLite, which would split the data between two databases.
11. **The full-database guard stays, measured by `pg_database_size`.** The guard protects against more than the file share. Its sizes stay as they are until the owner decides otherwise. `pg_database_size` does not fall promptly after rows are deleted, so deleting alone may not clear "full" as it does today. Slice 19 settles what does, and tests it.
12. **The deletion records stay, after SQLite is gone too.** The owner decided on 2027-01-01 that an account deleted since a restore point is deleted again before a restored database is used. So the trigger, the queue and the writer that stores each record beside the backups move to PostgreSQL, and slice 23 keeps them.
13. **The suite runs on both engines in CI from slice 19 to slice 23.** The live site is on SQLite until the switch and may return to it for 7 days after.
14. **Reads that loop over a query become one query when their slice moves them.** Each statement is a network call on PostgreSQL. `withItems` in `server/meal-routes.js` is the main one.
15. **`scripts/accuracy-pilot.mjs` keeps reading a SQLite copy until slice 23.** It is run by hand and never by the server. That slice changes it to the interface, or deletes it if the pilot is over.
