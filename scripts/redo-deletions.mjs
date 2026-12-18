// For putting a backup back over the live database (docs/backups.md, "To put a backup back"). On the
// downloaded backup, before it is uploaded: deletes again the accounts deleted since the backup
// was taken, removes every half-finished Google sign-up, raises the id counter to the live
// database's, so that no id handed out since the backup is ever handed out again, and last
// writes the whole file over (VACUUM), so that nothing deleted is left in its free space. It
// touches only the backup file; nothing on Azure. A failure after it starts writing is said
// loudly ("FAILED part-way"), exits with 1, and means the file must not be put back.
//
//   node scripts/redo-deletions.mjs <backup.db> <live.db> [id ...] [--list <deleted.txt>]
//
// <live.db> is the copy of the live database kept before the backup is written over it. Give
// - when there is none: then nothing can be checked against it, and the counter is raised only
// as far as the highest id named or listed.
//
// --list names a file of the records of deleted accounts kept beside the backups (issue #258), one
// blob name a line, as `az storage blob list ... --prefix deleted- --query "[].name" -o tsv` prints
// them (docs/backups.md, "To put a backup back"). Every account it lists is deleted again, as if
// named: ids are never reused, so a listed account still in the backup was deleted after the
// backup was taken, and one deleted before it is not there.
//
// It changes nothing, and exits with 1, when anything looks wrong:
//   - either file is missing (it never makes one), is not this app's database, or both are one file;
//   - the list is missing, empty (most often a listing that failed), or has a line that is not the
//     name of a deletion record;
//   - the backup is not a whole copy: PRAGMA integrity_check finds damage, or PRAGMA
//     foreign_key_check finds a row whose owner is missing (or either cannot run). A copy of the
//     live file taken in the middle of a commit can be torn that way, a person's meals left with
//     their users row gone, and still pass integrity_check; the checks below look only at users,
//     so they cannot see it;
//   - a named id is an admin in the backup;
//   - the backup has handed out a higher id than the live copy. The live site's counter only
//     ever goes up and a backup is an earlier copy of it, so this means the two files are the
//     other way round. (The newest account's created_at is no such sign: the newest accounts
//     can be deleted, so it can go back.)
//   - a named id is still in the live copy: it was not deleted, so the id is wrong or the files
//     are the other way round;
//   - an account in the backup is gone from the live copy but not named: it was deleted after
//     the backup, and putting the backup back would bring it back.
// It prints ids, counts and times only, never a name. (A failed integrity_check is passed on in
// SQLite's own words, which can carry a row id.)
//
// Each deletion it makes in the backup is queued there to be recorded beside the backups again (the
// trigger users_deleted), so the app started on the file records it at the time it is redone.

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readDeletionRecordName } from "../server/backup.js";
import { deleteAccountRows, openDb, raiseIdCounter } from "../server/db.js";

function refuse(why) {
  console.error(`Refused, nothing was changed: ${why}`);
  process.exit(1);
}

const USAGE = "usage: node scripts/redo-deletions.mjs <backup.db> <live.db, or - for none> [id ...] [--list <deleted.txt>]";
const args = process.argv.slice(2);
const listAt = args.indexOf("--list");
const listFile = listAt === -1 ? null : args[listAt + 1];
if (listAt !== -1) args.splice(listAt, 2);
const [backup, live, ...rest] = args;
const named = rest.map(Number);
if (!backup || !live || (listAt !== -1 && !listFile) || args.includes("--list") || named.some((id) => !Number.isInteger(id) || id < 1)) {
  refuse(USAGE);
}

/** The ids the list of deletion records names, and the span of its times, read without changing anything. */
function listed(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse(`the list ${file} does not exist, or is not a file.`);
  const bytes = fs.readFileSync(file);
  // Windows PowerShell 5.1's > writes UTF-16 with a byte order mark; elsewhere it is UTF-8, perhaps with one.
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString("utf16le", 2) : bytes.toString("utf8").replace(/^\uFEFF/, "");
  const records = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const record = readDeletionRecordName(line.trim());
    if (!record) refuse(`line ${i + 1} of the list is not the name of a deletion record (deleted-<UTC time>-id-<number>-<8 hex digits>). List them with --prefix deleted-.`);
    records.push(record);
  }
  if (!records.length) {
    refuse("the list names no deletion record. An empty list most often means the listing failed; if no account has been deleted in the last 120 days, leave --list out.");
  }
  const times = records.map((r) => r.at).sort();
  return { ids: [...new Set(records.map((r) => r.id))], records: records.length, first: times[0], last: times.at(-1) };
}

const list = listFile ? listed(listFile) : null;
// Every id to delete again: those named, then those listed, each once.
const ids = [...new Set([...named, ...(list?.ids ?? [])])];

/** What a file says about its accounts, read without changing it. */
function accounts(file, what) {
  if (!fs.existsSync(file)) refuse(`the ${what} file ${file} does not exist.`);
  if (!fs.statSync(file).isFile()) refuse(`the ${what} file ${file} is not a file (a folder?).`);
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) throw new Error("it has no users table");
    const counted = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()
      ? db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get()?.seq ?? 0
      : 0;
    const rows = db.prepare("SELECT id, role FROM users").all();
    return {
      top: Math.max(counted, ...rows.map((r) => r.id), 0), // the highest id it has handed out
      ids: new Set(rows.map((r) => r.id)),
      admins: new Set(rows.filter((r) => r.role === "admin").map((r) => r.id)),
    };
  } catch (err) {
    return refuse(`the ${what} file is not this app's database (${err.message}).`);
  } finally {
    db?.close();
  }
}

/** What makes a file less than a whole copy, read without changing it: "" when nothing does. */
function damage(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  // A check can fail outright: a page damaged badly enough ("database disk image is malformed"),
  // or a schema that no longer matches its keys ("foreign key mismatch"). That is damage too.
  const ask = (pragma) => {
    try {
      return db.prepare(`PRAGMA ${pragma}`).all();
    } catch (err) {
      return err;
    }
  };
  try {
    const checked = ask("integrity_check(3)");
    // SQLite's own words, which can name a page, an index or a row id, on one line.
    const found = checked instanceof Error ? [checked.message] : checked.map((r) => r.integrity_check);
    if (found.join() !== "ok") return `PRAGMA integrity_check says: ${found.join("; ").replace(/\s*\n\s*/g, " ")}`;
    const orphans = ask("foreign_key_check");
    if (orphans instanceof Error) return `PRAGMA foreign_key_check failed: ${orphans.message}`;
    // Tables and a count only: the rows' ids say nothing a person would need here.
    if (orphans.length) {
      const tables = [...new Set(orphans.map((r) => r.table))].sort().join(", ");
      return `PRAGMA foreign_key_check finds ${orphans.length} row${orphans.length === 1 ? "" : "s"} whose owner is missing (${tables})`;
    }
    return "";
  } finally {
    db.close();
  }
}

const old = accounts(backup, "backup");
const torn = damage(backup);
if (torn) refuse(`the backup is not a whole copy: ${torn}. Take an earlier backup (docs/backups.md).`);
const admins = ids.filter((id) => old.admins.has(id));
if (admins.length) refuse(`id ${admins.join(", ")} is an admin in the backup.`);
let liveTop = 0;
if (live !== "-") {
  if (fs.existsSync(live) && fs.existsSync(backup) && fs.realpathSync(live) === fs.realpathSync(backup)) {
    refuse("the backup and the live copy are the same file.");
  }
  const now = accounts(live, "live");
  if (old.top > now.top) {
    refuse(`the backup has handed out ids up to ${old.top}, the live copy only up to ${now.top}. Are the two files the other way round?`);
  }
  const kept = ids.filter((id) => now.ids.has(id));
  if (kept.length) refuse(`id ${kept.join(", ")} is still in the live copy, so it was not deleted. Check the ids, the list, and the order of the files.`);
  const missed = [...old.ids].filter((id) => !now.ids.has(id) && !ids.includes(id)).sort((a, b) => a - b);
  if (missed.length) {
    refuse(`id ${missed.join(", ")} is in the backup but not in the live copy, so it was deleted after the backup was taken. Name it too.`);
  }
  liveTop = now.top;
}

// From here the backup is written to. A failure part-way can leave it part-changed, so it is
// said loudly and the file must not be put back.
let db;
let step = "before the final VACUUM";
try {
  // openDb brings a backup from before 2026-12-01 up to date first, as the server would.
  db = openDb(backup, "DELETE");
  const done = [];
  const absent = [];
  for (const id of ids) (deleteAccountRows(db, id) ? done : absent).push(id);
  // A half-finished Google sign-up holds a Google id, an email and a name, with no key to users,
  // so neither check above can tell one a deleted account left behind (deleteAccountRows finds it
  // through identities, which a torn copy may already have lost). Each lasts 15 minutes
  // (SIGNUP_SECONDS in server/app.js), so in a backup being put back none is worth keeping.
  const cleared = db.prepare("DELETE FROM pending_signups").run().changes;
  raiseIdCounter(db, Math.max(liveTop, ...ids, 0));
  // Last, on every path: writes the whole file over, leaving no free pages and no freed space in
  // a page. A copy torn mid-commit can pass both checks above with a deleted person's meals and
  // photos in pages marked free, which neither reads, and which the app's start and every later
  // backup would carry on (review of PR #238). Not vacuum() from server/db.js, which logs a
  // failure and carries on: here a failure must stop the file being put back.
  step = "during the final VACUUM";
  db.exec("VACUUM");
  step = "after the final VACUUM";
  const next = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get()?.seq ?? 0) + 1;
  // How far back the list reaches: it holds only deletions made since #258 was deployed, so for a
  // backup older than its first record, the deletions in between are not on it (docs/backups.md).
  if (list) console.log(`The list holds ${list.records} records of ${list.ids.length} accounts, deleted from ${list.first} to ${list.last}.`);
  console.log(`Deleted again: ${done.length}${done.length ? ` (id ${done.join(", ")})` : ""}.`);
  // An id named by hand that is not in the backup may be a mistake, so it is a warning. Most of a
  // list is accounts deleted before the backup was taken, or made after it, so they are counted.
  const absentNamed = absent.filter((id) => named.includes(id));
  if (absentNamed.length) console.log(`Warning: id ${absentNamed.join(", ")} was not in this backup, so there was nothing to delete.`);
  if (list) console.log(`Listed but not in this backup, so nothing to delete: ${absent.length - absentNamed.length}.`);
  console.log(`Half-finished Google sign-ups removed: ${cleared}.`);
  console.log(`The next account made will be id ${next}.`);
  console.log("Written over (VACUUM), so nothing deleted is left in the file.");
} catch (err) {
  // What it says is what it knows: SQLite's words, and which step was running. It cannot tell which
  // disk or folder is at fault: the rollback journal is made beside the backup, and VACUUM's
  // temporary copy goes in the temp folder SQLite picks (docs/backups.md, step 3).
  const temp = process.platform === "win32"
    ? "TMP, else TEMP"
    : "SQLITE_TMPDIR, TMPDIR, /var/tmp, /usr/tmp, /tmp, the current folder: the first that is a writable folder";
  console.error(`FAILED part-way (${step}), so the backup may be part-changed: ${err.message}. Do not put it back: download it again and start over. A message about the database file, a full disk or disk I/O can mean a folder that is missing, full or not writable: the backup's own folder (its journal is made beside it) or the temp folder SQLite uses for VACUUM's copy (${temp}); check both before the next run.`);
  process.exitCode = 1;
} finally {
  db?.close();
}
